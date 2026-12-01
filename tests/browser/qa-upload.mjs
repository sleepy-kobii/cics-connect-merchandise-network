import { chromium } from 'playwright';
import { writeFileSync, mkdirSync } from 'node:fs';
const BASE = process.env.BASE_URL || 'http://localhost:3000';
let pass = 0, fail = 0; const errs = [];
const check = (n, c, d='') => { c ? (pass++, console.log(`  PASS  ${n}`)) : (fail++, console.log(`  FAIL  ${n} ${d}`)); };

// small valid PNG + an oversized file + a text file for the negative cases
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
mkdirSync('/tmp/uploadtest', { recursive: true });
writeFileSync('/tmp/uploadtest/good.png', png);
writeFileSync('/tmp/uploadtest/notes.txt', 'not an image');
const big = Buffer.concat([png, Buffer.alloc(6 * 1024 * 1024)]);
writeFileSync('/tmp/uploadtest/big.png', big);

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 950 } });
page.on('pageerror', e => errs.push(String(e)));
page.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });

await page.goto(`${BASE}/login`);
await page.click('text=Superadmin');
await page.fill('input[type=text]', 'ana.delacruz@cics.edu.ph');
await page.fill('input[type=password]', 'CicsConnect2024!');
await page.click('button[type=submit]');
await page.waitForTimeout(1600);

await page.goto(`${BASE}/admin/merchandise`);
await page.waitForSelector('table', { timeout: 10000 });
await page.click('#add-product');
await page.waitForSelector('.image-field', { timeout: 5000 });
check('image field renders in the create form', await page.locator('.image-field').count() === 1);
check('placeholder shown when there is no image', await page.locator('.image-field__placeholder').count() === 1);

// negative: wrong file type is rejected client-side, no upload starts
await page.setInputFiles('.image-field input[type=file]', '/tmp/uploadtest/notes.txt');
await page.waitForTimeout(500);
check('text file rejected before upload', /not supported|Unsupported/i.test(await page.locator('.image-field__note').textContent()));

// negative: oversized file
await page.setInputFiles('.image-field input[type=file]', '/tmp/uploadtest/big.png');
await page.waitForTimeout(600);
check('oversized file rejected', /4.5 MB|too large/i.test(await page.locator('.image-field__note').textContent()));

// positive: valid PNG uploads, progress shows, preview appears
await page.setInputFiles('.image-field input[type=file]', '/tmp/uploadtest/good.png');
await page.waitForTimeout(2500);
const src = await page.locator('.image-field__preview img').getAttribute('src').catch(() => null);
check('preview shows the uploaded image', Boolean(src && src.includes('/storage/v1/object/public/')), String(src));
check('replace + remove buttons appear after upload', await page.locator('[data-remove]').isVisible());

// save the product and confirm the URL persisted
await page.fill('#p-name', 'QA Upload Product');
await page.fill('#p-price', '199');
await page.fill('#v-stock', '5');
await page.click('[data-act="save"]');
await page.waitForTimeout(1800);
const saved = await (await fetch(`${BASE}/api/products?q=QA Upload Product`)).json();
const created = saved.data?.find(p => p.name === 'QA Upload Product');
check('product created with the uploaded image URL', Boolean(created?.imageUrl?.includes('/storage/v1/object/public/')), JSON.stringify(created?.imageUrl));

// the image is actually servable
if (created?.imageUrl) {
  const res = await fetch(created.imageUrl);
  check('uploaded object is retrievable', res.ok, `status=${res.status}`);
}

// remove the image and confirm it clears
await page.goto(`${BASE}/admin/merchandise`);
await page.waitForSelector('table', { timeout: 10000 });
const row = page.locator('tr', { hasText: 'QA Upload Product' }).first();
await row.locator('[data-edit]').click();
await page.waitForSelector('.image-field', { timeout: 5000 });
await page.click('[data-remove]');
await page.waitForTimeout(1200);
check('remove clears the preview', await page.locator('.image-field__placeholder').count() === 1);
await page.click('[data-act="save"]');
await page.waitForTimeout(1500);
const after = await (await fetch(`${BASE}/api/products?q=QA Upload Product`)).json();
const cleared = after.data?.find(p => p.name === 'QA Upload Product');
check('saved product no longer has an image URL', !cleared?.imageUrl, JSON.stringify(cleared?.imageUrl));

// clean up the test product
if (cleared?.id) {
  const t = await (await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ identifier: 'ana.delacruz@cics.edu.ph', password: 'CicsConnect2024!', expectedRole: 'super_admin' }) })).json();
  await fetch(`${BASE}/api/admin/products/${cleared.id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${t.data.token}` } });
  console.log('  cleaned up the QA product (archived)');
}

console.log(`\n  page errors: ${errs.length ? errs.slice(0,3).join(' | ') : 'none'}`);
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
await browser.close();
process.exit(fail ? 1 : 0);
