import { chromium } from 'playwright';

const BASE = process.env.BASE_URL || 'http://localhost:3000';
const errors = [];
let pass = 0, fail = 0;
const check = (n, c, d='') => { if (c) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} ${d}`); } };

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
const page = await ctx.newPage();
page.on('pageerror', e => errors.push(String(e)));
page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });

// sign in as a student
await page.goto(`${BASE}/login`);
await page.waitForSelector('#login-identifier, input[name=identifier], input[type=text]', { timeout: 10000 });
await page.fill('input[type=text]', 'jamie.mendoza@cics.edu.ph');
await page.fill('input[type=password]', 'CicsConnect2024!');
await page.click('button[type=submit]');
await page.waitForTimeout(1500);

// Reset the student's cart over the API so re-runs start from a known state.
const token = await page.evaluate(() => localStorage.getItem('cics.token') || localStorage.getItem('token') || '');
const cart = await (await fetch(`${BASE}/api/cart`, { headers: { Authorization: `Bearer ${token}` } })).json().catch(() => null);
for (const item of cart?.data?.items ?? []) {
  await fetch(`${BASE}/api/cart/items/${item.id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } });
}

// go to the catalog
await page.goto(`${BASE}/catalog`);
await page.waitForSelector('.product-card', { timeout: 10000 });
check('catalog rendered cards', await page.locator('.product-card').count() > 0);

const addBtn = page.locator('[data-add]').first();
const cardName = await page.locator('.product-card__name').first().textContent();
await addBtn.click();
await page.waitForSelector('.quick-add', { timeout: 5000 });
check('quick-add modal opened', await page.locator('.quick-add').count() === 1);
check('modal shows product image', await page.locator('.quick-add__media img').count() === 1);
check('modal shows price', /\d/.test(await page.locator('.quick-add__price').textContent()));
check('modal shows stock', /stock|left/i.test(await page.locator('.quick-add__stock').textContent()));
check('modal shows size options', await page.locator('#qa-sizes .size-option').count() > 0, `${await page.locator('#qa-sizes .size-option').count()} sizes`);

const qtyStart = await page.locator('#qa-qty').textContent();
check('default quantity is 1', qtyStart.trim() === '1', qtyStart);

const subtotalStart = await page.locator('#qa-subtotal').textContent();
await page.click('[data-qty="1"]');
await page.waitForTimeout(200);
const qtyTwo = await page.locator('#qa-qty').textContent();
const subtotalTwo = await page.locator('#qa-subtotal').textContent();
check('quantity increments', qtyTwo.trim() === '2', qtyTwo);
check('subtotal updates with quantity', subtotalTwo !== subtotalStart, `${subtotalStart} -> ${subtotalTwo}`);

// cap at stock: click + many times
for (let i = 0; i < 15; i++) { const b = page.locator('[data-qty="1"]'); if (await b.isDisabled()) break; await b.click(); }
await page.waitForTimeout(200);
const maxLabel = await page.locator('#qa-max').textContent();
const qtyCapped = Number((await page.locator('#qa-qty').textContent()).trim());
const maxAllowed = Number(maxLabel.replace(/\D/g, ''));
check('quantity capped at stock', qtyCapped === maxAllowed, `qty=${qtyCapped} max=${maxAllowed}`);
check('+ button disabled at cap', await page.locator('[data-qty="1"]').isDisabled());

await page.click('[data-qty="-1"]');
await page.waitForTimeout(150);
check('quantity decrements', Number((await page.locator('#qa-qty').textContent()).trim()) === Math.max(1, qtyCapped - 1));

// choose a different size -> subtotal/qty sanity, separate cart line later
const sizes = page.locator('#qa-sizes .size-option:not([disabled])');
const sizeCount = await sizes.count();
if (sizeCount > 1) {
  await sizes.nth(1).click();
  await page.waitForTimeout(200);
  check('switching size marks the new one active', await sizes.nth(1).evaluate(el => el.classList.contains('is-active')));
}

await page.click('[data-act="add"]');
await page.waitForTimeout(1200);
check('modal closes after add', await page.locator('.quick-add').count() === 0);

const badge = await page.locator("#cart-badge").first().textContent().catch(() => "");
check('cart badge updated', /\d/.test(badge || ''), `badge=${badge}`);

// cancel path
await page.locator('[data-add]').nth(1).click();
await page.waitForSelector('.quick-add', { timeout: 5000 });
await page.click('[data-act="cancel"]');
await page.waitForTimeout(400);
check('cancel closes the modal', await page.locator('.quick-add').count() === 0);

// cart page shows the line with an image and size
await page.goto(`${BASE}/cart`);
await page.waitForTimeout(1200);
check('cart page lists the added item', await page.locator('.cart-item, .cart-line, tbody tr').count() > 0);

console.log(`\n  page errors: ${errors.length ? errors.slice(0,5).join(' | ') : 'none'}`);
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
await browser.close();
process.exit(fail ? 1 : 0);
