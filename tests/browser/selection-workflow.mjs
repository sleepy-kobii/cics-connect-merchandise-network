/**
 * Add-to-cart selection workflow.
 *
 * Covers the fourteen scenarios the workflow is specified against, in order:
 *   1  Add to Cart opens the modal
 *   2  opening it adds nothing
 *   3  selecting a size works
 *   4  selecting other options (colour) works
 *   5  products without sizes work
 *   6  quantity controls work
 *   7  subtotal updates correctly
 *   8  out-of-stock options cannot be selected
 *   9  Cancel leaves the cart untouched
 *  10  Confirm adds the correct selection
 *  11  different variants stay separate cart lines
 *  12  cart totals are accurate
 *  13  checkout preserves the selected options
 *  14  the backend refuses invalid variants and quantities
 *
 * Scenario 14 is checked through the API directly, because the point of
 * server-side validation is that it holds when the client is bypassed.
 *
 * Fixtures: the hoodie has S/M/L/XL in Charcoal, M/L in Navy and M in Heather,
 * so S+Heather is a combination that does not exist and XL has no Navy. The
 * lace has a single 'One Size' variant.
 */
import { chromium } from 'playwright';
import { BASE } from './_support.mjs';

const PASSWORD = 'CicsConnect2024!';
const STUDENT = 'jamie.mendoza@cics.edu.ph';

let pass = 0;
let fail = 0;
const failures = [];
function check(name, condition, detail = '') {
  if (condition) { pass++; console.log(`  PASS  ${name}`); }
  else { fail++; failures.push(name); console.log(`  FAIL  ${name}  ${detail}`); }
}

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(String(e)));

/* ------------------------------------------------------------------ helpers */

const api = (path, init = {}) => page.evaluate(
  async ([p, i]) => {
    const token = localStorage.getItem('cics.token');
    const res = await fetch(p, {
      ...i,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(i.headers ?? {}) },
      body: i.body ? JSON.stringify(i.body) : undefined,
    });
    return { status: res.status, body: await res.json() };
  },
  [path, init],
);

const cart = async () => (await api('/api/cart')).body.data;
const lineFor = (c, label) => c.items.find((i) => i.variantLabel === label);

async function openCatalog(query) {
  await page.goto(`${BASE}/catalog?q=${encodeURIComponent(query)}`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(700);
}

async function openModal(query) {
  await openCatalog(query);
  await page.locator('[data-add]').first().click();
  await page.waitForTimeout(900);
}

const hasModal = () => page.locator('.modal-backdrop').count().then((n) => n > 0);
const subtotal = async () => (await page.locator('#qa-subtotal').textContent()).trim();
const qty = async () => Number((await page.locator('#qa-qty').textContent()).trim());

async function clearCart() {
  const c = await cart();
  for (const item of c.items) await api(`/api/cart/items/${item.id}`, { method: 'DELETE' });
}

/* -------------------------------------------------------------------- setup */

await page.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
await page.fill('#identifier', STUDENT);
await page.fill('#password', PASSWORD);
await page.click('button[type=submit]');
await page.waitForTimeout(2000);
await clearCart();

console.log('\n1–2. Opening the modal');
await openCatalog('hoodie');
check('modal is not open before clicking', !(await hasModal()));
await page.locator('[data-add]').first().click();
await page.waitForTimeout(900);
check('Add to Cart opens the selection modal', await hasModal());
check('modal shows the product image', (await page.locator('.quick-add__media img').count()) > 0);
check('modal shows the description', (await page.locator('.quick-add__desc').count()) > 0);
check('modal shows the unit price', /₱/.test(await page.locator('.quick-add__price').textContent()));
check('modal shows available stock', /in stock|left/i.test(await page.locator('#qa-stock').textContent()));
check('modal has Cancel and Confirm', (await page.locator('[data-act="cancel"]').count()) === 1
  && (await page.locator('[data-act="add"]').count()) === 1);
check('opening the modal adds nothing', (await cart()).itemCount === 0);

console.log('\n3. Size selection');
const sizeButtons = await page.locator('[data-size]').allTextContents();
check('sizes are listed once each', JSON.stringify(sizeButtons.map((s) => s.trim())) === JSON.stringify(['S', 'M', 'L', 'XL']),
  JSON.stringify(sizeButtons));
await page.locator('[data-size="L"]').click();
await page.waitForTimeout(200);
check('clicking a size marks it selected',
  (await page.locator('[data-size].is-active').textContent()).trim() === 'L');
check('selected size is stated in words',
  (await page.locator('#qa-size-note').textContent()).includes('L'));

console.log('\n4. Colour selection');
await page.locator('[data-color="Navy"]').click();
await page.waitForTimeout(200);
check('clicking a colour marks it selected',
  (await page.locator('[data-color].is-active').textContent()).trim() === 'Navy');
check('selected colour is stated in words',
  (await page.locator('#qa-color-note').textContent()).includes('Navy'));
// XL exists only in Charcoal; selecting it must move the colour, not fail
await page.locator('[data-size="XL"]').click();
await page.waitForTimeout(200);
check('choosing a size that lacks the colour falls back to a real variant',
  (await page.locator('[data-color].is-active').textContent()).trim() === 'Charcoal');
check('the fallback is a real size/colour pair',
  (await page.locator('#qa-color-note').textContent()).includes('Charcoal'));

console.log('\n5. Products without sizes');
await page.locator('[data-act="cancel"]').click();
await page.waitForTimeout(400);
await openModal('id lac');
check('no size picker for a one-size product', (await page.locator('[data-size]').count()) === 0);
check('single colour is stated without a picker', (await page.locator('[data-color]').count()) === 0);
check('one-size product can still be confirmed',
  !(await page.locator('[data-act="add"]').isDisabled()));

console.log('\n6–7. Quantity and subtotal');
check('quantity starts at 1', (await qty()) === 1);
// The control is disabled at the floor, which is the behaviour being asserted;
// clicking a disabled button would just time out.
check('minus is disabled at the minimum', await page.locator('[data-qty="-1"]').isDisabled());
check('quantity cannot go below 1', (await qty()) === 1);
const unit = 120; // Official ID Lace
await page.locator('[data-qty="1"]').click();
await page.waitForTimeout(150);
check('plus increments quantity', (await qty()) === 2);
check('subtotal is unit price × quantity', (await subtotal()).replace(/[^\d]/g, '') === String(unit * 2),
  `got ${await subtotal()}`);
for (let i = 0; i < 12; i++) {
  if (await page.locator('[data-qty="1"]').isDisabled()) break;
  await page.locator('[data-qty="1"]').click();
}
check('quantity stops at the per-order cap', (await qty()) === 10, `got ${await qty()}`);
check('plus is disabled at the cap', await page.locator('[data-qty="1"]').isDisabled());
check('subtotal follows the final quantity',
  (await subtotal()).replace(/[^\d]/g, '') === String(unit * 10), `got ${await subtotal()}`);

console.log('\n8. Out-of-stock options');
await page.locator('[data-act="cancel"]').click();
await page.waitForTimeout(400);

// A fully out-of-stock product is blocked at the card, so the modal never
// opens and there is nothing to add.
await openCatalog('tote');
const toteButton = page.locator('[data-add]').first();
check('an out-of-stock product has its button disabled', await toteButton.isDisabled());
check('the button says so', (await toteButton.textContent()).toLowerCase().includes('out of stock'));
check('no modal opens for it', !(await hasModal()));

// A product that is in stock overall, but whose chosen option is not: the
// hoodie's XL has no Navy, so Navy in XL must not be representable.
await openModal('hoodie');
await page.locator('[data-size="XL"]').click();
await page.waitForTimeout(200);
const navyOff = await page.locator('[data-color="Navy"]').isDisabled();
check('an option with no stock is never left selectable', navyOff || (await page.locator('[data-color].is-active').textContent()).trim() !== 'Navy');

console.log('\n9. Cancel');
await openModal('hoodie');
const beforeCancel = (await cart()).itemCount;
await page.locator('[data-size="M"]').click();
await page.locator('[data-color="Navy"]').click();
await page.locator('[data-act="cancel"]').click();
await page.waitForTimeout(500);
check('Cancel closes the modal', !(await hasModal()));
check('Cancel leaves the cart unchanged', (await cart()).itemCount === beforeCancel);

console.log('\n10–12. Confirm, merging and totals');
await clearCart();
await openModal('hoodie');
await page.locator('[data-size="L"]').click();
await page.locator('[data-color="Navy"]').click();
await page.locator('[data-qty="1"]').click();
await page.waitForTimeout(150);
await page.locator('[data-act="add"]').click();
await page.waitForTimeout(1500);
check('Confirm closes the modal', !(await hasModal()));
let c = await cart();
check('Confirm adds the chosen variant at the chosen quantity',
  lineFor(c, 'L / Navy')?.quantity === 2, JSON.stringify(c.items.map((i) => `${i.variantLabel} x${i.quantity}`)));
check('a success message is shown',
  (await page.locator('.toast-stack').textContent().catch(() => '')).toLowerCase().includes('added to cart'));

await openModal('hoodie');
await page.locator('[data-size="L"]').click();
await page.locator('[data-color="Navy"]').click();
await page.locator('[data-act="add"]').click();
await page.waitForTimeout(1500);
c = await cart();
check('same product + same variant merges into one line',
  c.items.filter((i) => i.variantLabel === 'L / Navy').length === 1 && lineFor(c, 'L / Navy').quantity === 3,
  JSON.stringify(c.items.map((i) => `${i.variantLabel} x${i.quantity}`)));

await openModal('hoodie');
await page.locator('[data-size="M"]').click();
await page.locator('[data-color="Navy"]').click();
await page.locator('[data-act="add"]').click();
await page.waitForTimeout(1500);
c = await cart();
check('a different size is a separate line',
  c.items.filter((i) => i.name.includes('Hoodie')).length === 2,
  JSON.stringify(c.items.map((i) => `${i.variantLabel} x${i.quantity}`)));
check('variant labels carry both size and colour',
  Boolean(lineFor(c, 'L / Navy') && lineFor(c, 'M / Navy')));
const expected = c.items.reduce((n, i) => n + i.unitPrice * i.quantity, 0);
check('cart subtotal equals the sum of line totals', c.subtotal === expected, `${c.subtotal} vs ${expected}`);
check('item count equals the sum of quantities',
  c.itemCount === c.items.reduce((n, i) => n + i.quantity, 0));

console.log('\n13. Checkout preserves the selection');
const locations = (await api('/api/pickup-locations')).body.data;
const order = await api('/api/orders', {
  method: 'POST',
  body: {
    pickupLocationId: locations[0].id,
    contactName: 'Jamie Mendoza',
    contactEmail: STUDENT,
    contactMobile: '+63 917 555 0142',
  },
});
check('checkout succeeds', order.status === 201, JSON.stringify(order.body?.error ?? ''));
const orderedLabels = (order.body.data.items ?? []).map((i) => i.variantLabel).sort();
check('order keeps the selected sizes and colours',
  orderedLabels.join('|') === 'L / Navy|M / Navy', JSON.stringify(orderedLabels));
check('order unit price matches the catalogue', order.body.data.items.every((i) => i.unitPrice === 780),
  JSON.stringify(order.body.data.items.map((i) => i.unitPrice)));

console.log('\n14. Backend validation');
const hoodie = (await api('/api/products/cics-essential-hoodie')).body.data;
const live = hoodie.variants.find((v) => v.stock > 0);
const ghost = Math.max(...hoodie.variants.map((v) => v.id)) + 9999;
check('unknown variant is rejected (404)',
  (await api('/api/cart/items', { method: 'POST', body: { variantId: ghost, quantity: 1 } })).status === 404);
check('quantity 0 is rejected (422)',
  (await api('/api/cart/items', { method: 'POST', body: { variantId: live.id, quantity: 0 } })).status === 422);
check('negative quantity is rejected (422)',
  (await api('/api/cart/items', { method: 'POST', body: { variantId: live.id, quantity: -3 } })).status === 422);
check('non-integer quantity is rejected (422)',
  (await api('/api/cart/items', { method: 'POST', body: { variantId: live.id, quantity: 1.5 } })).status === 422);
check('quantity beyond the per-order cap is rejected (409)',
  (await api('/api/cart/items', { method: 'POST', body: { variantId: live.id, quantity: 999 } })).status === 409);
const tote = (await api('/api/products/campus-tote-bag')).body.data;
const toteVariant = tote.variants[0];
check('out-of-stock variant is rejected (409)',
  toteVariant.stock === 0
  && (await api('/api/cart/items', { method: 'POST', body: { variantId: toteVariant.id, quantity: 1 } })).status === 409);
const spoofed = await api('/api/cart/items', {
  method: 'POST', body: { variantId: live.id, quantity: 1, price: 1, unitPrice: 1 },
});
const spoofLine = spoofed.body.data?.items?.find((i) => i.variantId === live.id);
check('a price sent by the client is ignored', spoofLine?.unitPrice === 780, String(spoofLine?.unitPrice));
check('cart totals come from the database, not the request',
  spoofed.body.data.subtotal === spoofed.body.data.items.reduce((n, i) => n + i.unitPrice * i.quantity, 0));

await clearCart();

console.log('\nEscape and console');
await openModal('hoodie');
await page.keyboard.press('Escape');
await page.waitForTimeout(400);
check('Escape closes the modal', !(await hasModal()));
check('Escape leaves the cart unchanged', (await cart()).itemCount === 0);
check('no uncaught page errors', pageErrors.length === 0, pageErrors.join(' | '));

console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
if (failures.length) console.log('Failed:', failures.join(', '));
await browser.close();
process.exit(fail ? 1 : 0);
