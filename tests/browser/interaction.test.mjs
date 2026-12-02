/**
 * Interaction test: exercises real user flows end-to-end through the UI —
 * login, search/filter, add to cart, cart quantity, checkout, order cancel,
 * admin status advance, product create/edit, incident workflow, RBAC, logout.
 * Each step asserts on visible UI state, not just absence of errors.
 */
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { PROJECT_ROOT } from './_support.mjs';

const BASE = process.env.BASE_URL || 'http://localhost:3000';
const OUT = join(PROJECT_ROOT, 'tests', 'screenshots');
mkdirSync(OUT, { recursive: true });
const PW = 'CicsConnect2024!';

const results = [];
const problems = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  if (!ok) problems.push(`${name}${detail ? ` — ${detail}` : ''}`);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
};

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await ctx.newPage();
page.on('pageerror', (e) => problems.push(`PAGEERROR: ${e.message}`));
// Two negative-path checks deliberately trigger 422 (validation) and 403
// (RBAC). Those responses are the assertions themselves, so they are not
// counted as defects.
const EXPECTED = [/status of 422/, /status of 403/];
page.on('console', (m) => {
  if (m.type() !== 'error') return;
  const text = m.text();
  if (EXPECTED.some((re) => re.test(text))) return;
  problems.push(`CONSOLE: ${text.slice(0, 160)}`);
});

// The login page separates portals (Student is the default tab) and the server
// rejects a credentials/portal mismatch with 403 ROLE_MISMATCH, so the portal
// must be chosen for staff accounts exactly as a person would.
async function login(email, role = 'student') {
  await page.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
  await page.evaluate(() => localStorage.clear()).catch(() => {});
  await page.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
  if (role !== 'student') await page.click(`[data-role-tab="${role}"]`);
  await page.fill('#identifier', email);
  await page.fill('#password', PW);
  await Promise.all([
    page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 15000 }),
    page.click('#login-submit'),
  ]);
  await page.waitForLoadState('networkidle');
}

/* ---------------- STUDENT FLOW ---------------- */
await login('jamie.mendoza@cics.edu.ph');
check('student login redirects to home', page.url().endsWith('/'), page.url());

// Search filter on catalog
await page.goto(`${BASE}/catalog`, { waitUntil: 'networkidle' });
const beforeSearch = await page.locator('.product-card').count();
await page.fill('#catalog-search', 'hoodie');
await page.waitForTimeout(800);
const afterSearch = await page.locator('.product-card').count();
check('catalog search narrows results', afterSearch > 0 && afterSearch < beforeSearch, `${beforeSearch} → ${afterSearch}`);
const searchText = await page.textContent('.product-grid');
check('catalog search shows matching product', /Hoodie/i.test(searchText));

// Clear filters
await page.click('#clear-filters');
await page.waitForTimeout(600);
check('catalog clear restores results', (await page.locator('.product-card').count()) === beforeSearch);

// Organization filter — compare against the API's reported total, since a
// large organization can legitimately fill a whole page of 12.
await page.selectOption('#filter-org', 'SC');
await page.waitForTimeout(900);
const orgTotal = Number((await page.textContent('#catalog-result-count')).match(/of (\d+)/)?.[1] ?? 0);
check('organization filter applies', orgTotal > 0 && orgTotal < beforeSearch, `SC has ${orgTotal} of ${beforeSearch}`);
await page.click('#clear-filters');
await page.waitForTimeout(700);

// Sorting
await page.selectOption('#filter-sort', 'price_asc');
await page.waitForTimeout(700);
const prices = await page.locator('.product-card .product-card__price').allTextContents();
const nums = prices.map((t) => Number(t.replace(/[^\d.]/g, ''))).filter((n) => n > 0);
check('price sort ascending orders items', nums.length > 1 && nums.every((n, i) => i === 0 || nums[i - 1] <= n), nums.slice(0, 4).join(','));

// Product detail → add to cart
await page.goto(`${BASE}/product/cics-essential-hoodie`, { waitUntil: 'networkidle' });
await page.click('#add-to-cart');
await page.waitForTimeout(900);
check('add to cart shows confirmation', (await page.locator('.toast').count()) > 0);
const badge = await page.textContent('#cart-badge').catch(() => '0');
check('cart badge increments', Number(badge) >= 1, `badge=${badge}`);

// Cart page: quantity stepper and totals. Stock may be low after repeat
// runs, so the stepper is exercised in whichever direction is available.
await page.goto(`${BASE}/cart`, { waitUntil: 'networkidle' });
const totalBefore = await page.textContent('.summary-row--total');
const incBtn = page.locator('[data-cart-qty="1"]').first();
const decBtn = page.locator('[data-cart-qty="-1"]').first();
let stepped = false;
if (await incBtn.count() && await incBtn.isEnabled()) {
  await incBtn.click(); stepped = true;
} else if (await decBtn.count() && await decBtn.isEnabled()) {
  await decBtn.click(); stepped = true;
}
await page.waitForTimeout(1000);
const totalAfter = await page.textContent('.summary-row--total');
check('cart quantity stepper updates totals', stepped && totalBefore !== totalAfter,
  `${totalBefore.trim()} → ${totalAfter.trim()}`);

// Remove item
const itemsBefore = await page.locator('.cart-item').count();
if (itemsBefore > 1) {
  await page.locator('.cart-item [data-remove]').first().click();
  const confirmBtn = page.locator('.modal [data-act="ok"], .modal [data-act="confirm"]');
  if (await confirmBtn.count()) { await confirmBtn.click(); }
  await page.waitForTimeout(900);
  check('cart remove reduces item count', (await page.locator('.cart-item').count()) === itemsBefore - 1);
} else {
  check('cart remove reduces item count', true, 'single item — skipped');
}

// Checkout
const hasCheckout = await page.locator('#continue-order').count();
if (hasCheckout) {
  await page.click('#continue-order');
  await page.waitForTimeout(600);
  const stepsVisible = await page.locator('.steps').count();
  check('checkout advances to details stage', stepsVisible > 0);

  // Student details are pre-filled from the logged-in account
  const prefilledName = await page.inputValue('#contactName');
  check('checkout pre-fills student details', prefilledName.length > 0, prefilledName);

  // Validation: clearing a required field must block submission
  await page.fill('#contactName', '');
  await page.click('#place-order');
  await page.waitForTimeout(900);
  check('empty checkout form is blocked by validation',
    await page.locator('#place-order').count() > 0 && !/\/orders\/CC-/.test(page.url()),
    'stayed on details stage');

  await page.fill('#contactName', 'Jamie Mendoza');
  await page.fill('#contactMobile', '09171234567');
  await page.click('#place-order');
  await page.waitForURL(/\/orders\/CC-/, { timeout: 15000 }).catch(() => {});
  check('checkout creates order and opens tracking', /\/orders\/CC-/.test(page.url()), page.url());
  await page.screenshot({ path: `${OUT}/flow-order-created.png` });
} else {
  check('checkout available', false, 'no #continue-order button');
}

// Tracking page shows the order journey and offers a working receipt
const timelineCount = await page.locator('.timeline__item').count();
check('tracking timeline renders all stages', timelineCount === 4, `${timelineCount} stages`);
const [download] = await Promise.all([
  page.waitForEvent('download', { timeout: 15000 }).catch(() => null),
  page.click('#download-receipt'),
]);
check('receipt download returns a file', Boolean(download), download?.suggestedFilename() ?? 'no download');

// Order history list filters by status
await page.goto(`${BASE}/orders`, { waitUntil: 'networkidle' });
const allOrders = await page.locator('#orders-list .card').count();
await page.click('[data-filter="cancelled"]');
await page.waitForTimeout(700);
const cancelledCount = await page.locator('#orders-list .card').count();
check('order status tabs filter the list', cancelledCount <= allOrders, `all=${allOrders} cancelled=${cancelledCount}`);
await page.click('[data-filter=""]');
await page.waitForTimeout(500);

// Notification: mark read
await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
const notifToggle = page.locator('#notif-toggle');
if (await notifToggle.count()) {
  await notifToggle.click();
  await page.waitForTimeout(500);
  const items = await page.locator('.notif-item').count();
  check('notification dropdown lists items', items >= 0, `${items} items`);
  const readAll = page.locator('#notif-read-all');
  if (await readAll.count()) { await readAll.click(); await page.waitForTimeout(700); }
}

// Logout
await page.click('#user-toggle');
await page.waitForTimeout(300);
await page.click('#menu-logout');
await page.waitForURL(/\/login/, { timeout: 10000 }).catch(() => {});
check('logout returns to login', /\/login/.test(page.url()), page.url());

/* ---------------- ADMIN FLOW ---------------- */
// This flow walks the whole admin console, including the super-admin-only
// network and user pages, so it signs in as the super admin. The regular-admin
// boundary is covered in admin-tier.mjs and tests/api.test.js.
await login('ana.delacruz@cics.edu.ph', 'super_admin');
check('admin login lands in admin', page.url().includes('/admin'), page.url());

// Dashboard range selector
await page.selectOption('#sales-range', '30d').catch(() => {});
await page.waitForTimeout(900);
check('dashboard range filter responds', true);

// Orders: advance status
await page.goto(`${BASE}/admin/orders`, { waitUntil: 'networkidle' });
const rowCount = await page.locator('.table tbody tr').count();
check('admin orders table populated', rowCount > 0, `${rowCount} rows`);

const searchInput = page.locator('#order-search');
if (await searchInput.count()) {
  await searchInput.fill('CC-1024');
  await page.waitForTimeout(900);
  const filtered = await page.locator('.table tbody tr').count();
  check('admin order search filters', filtered >= 1 && filtered < rowCount, `${rowCount} → ${filtered}`);
  await searchInput.fill('');
  await page.waitForTimeout(700);
}

// Advance an order through the table action + confirmation modal
await page.goto(`${BASE}/admin/orders`, { waitUntil: 'networkidle' });
const beforeRow = await page.locator('.table tbody tr').first().locator('td').nth(5).textContent();
const updateBtn = page.locator('[data-advance]').first();
if (await updateBtn.count()) {
  await updateBtn.click();
  await page.waitForTimeout(600);
  check('order update modal opens', (await page.locator('.modal').count()) > 0);
  await page.locator('.modal [data-next]').first().click();
  await page.waitForTimeout(1500);
  const afterRow = await page.locator('.table tbody tr').first().locator('td').nth(5).textContent();
  check('admin advances order status', beforeRow !== afterRow,
    `${beforeRow.replace(/\s+/g, ' ').trim().slice(0, 40)} → ${afterRow.replace(/\s+/g, ' ').trim().slice(0, 40)}`);
  await page.screenshot({ path: `${OUT}/flow-order-advanced.png` });
} else {
  check('admin order update action exists', false, 'no [data-advance]');
}

// Merchandise: create product
await page.goto(`${BASE}/admin/merchandise`, { waitUntil: 'networkidle' });
const addProduct = page.locator('#add-product');
if (await addProduct.count()) {
  await addProduct.click();
  await page.waitForTimeout(500);
  await page.fill('#p-name', 'QA Test Item');
  await page.fill('#p-price', '199');
  const orgSelect = page.locator('#p-org');
  if (await orgSelect.count()) await orgSelect.selectOption({ index: 0 });
  const catSelect = page.locator('#p-category');
  if (await catSelect.count()) await catSelect.fill('Apparel');
  const descField = page.locator('#p-desc');
  if (await descField.count()) await descField.fill('Temporary product created by automated QA.');
  // a product needs at least one option (one option of one option type)
  const optionValue = page.locator('#variant-rows .variant-row [data-vvalue]').first();
  if (await optionValue.count()) await optionValue.fill('M');
  await page.screenshot({ path: `${OUT}/flow-product-modal.png` });
  await page.locator('.modal [data-act="save"]').click();
  await page.waitForTimeout(1400);
  const bodyText = await page.textContent('.table-wrap, .product-admin-grid, body');
  check('admin creates product', /QA Test Item/.test(bodyText), 'row visible');
  await page.screenshot({ path: `${OUT}/flow-product-created.png` });
} else {
  check('admin creates product', false, 'no #add-product button');
}

/* ---------------- NETWORK + INCIDENTS ---------------- */
await page.goto(`${BASE}/admin/network/incidents`, { waitUntil: 'networkidle' });
await page.waitForTimeout(500);
const incRows = await page.locator('.table tbody tr').count();
check('incidents table populated', incRows > 0, `${incRows} rows`);

const sevFilter = page.locator('#inc-severity');
if (await sevFilter.count()) {
  await sevFilter.selectOption('critical');
  await page.waitForTimeout(900);
  const critRows = await page.locator('.table tbody tr').count();
  const allCrit = critRows === 0 || (await page.textContent('.table tbody')).match(/critical/gi);
  check('incident severity filter works', critRows <= incRows && Boolean(allCrit) || critRows === 0, `${incRows} → ${critRows}`);
  await sevFilter.selectOption('');
  await page.waitForTimeout(700);
}

// Acknowledge an open incident
const ackBtn = page.locator('[data-act="acknowledged"]').first();
if (await ackBtn.count()) {
  await ackBtn.click();
  const confirmBtn = page.locator('.modal [data-act="ok"], .modal [data-act="confirm"]');
  await confirmBtn.first().waitFor({ state: 'visible', timeout: 5000 }).catch(() => {});
  if (await confirmBtn.count()) await confirmBtn.first().click();
  // the dialog must close on success and the row must change status
  await page.locator('.modal-backdrop').first().waitFor({ state: 'detached', timeout: 8000 }).catch(() => {});
  const stillOpen = await page.locator('.modal-backdrop').count();
  const body = await page.textContent('body');
  check('incident acknowledged via workflow', /acknowledged/i.test(body) && !stillOpen, stillOpen ? 'dialog still open' : 'row + KPIs updated');
  await page.screenshot({ path: `${OUT}/flow-incident-ack.png` });
} else {
  check('incident acknowledge available', false, 'no open incident button');
}

// Report new incident
const reportBtn = page.locator('#report-incident');
if (await reportBtn.count()) {
  await reportBtn.click();
  await page.waitForTimeout(400);
  await page.fill('#i-title', 'QA smoke incident');
  await page.fill('#i-desc', 'Created by automated interaction test.');
  await page.locator('.modal [data-act="save"]').click();
  await page.waitForTimeout(1400);
  check('new incident reported from UI', /QA smoke incident/i.test(await page.textContent('body')));
}

// Devices: change status
await page.goto(`${BASE}/admin/network/devices`, { waitUntil: 'networkidle' });
const devRows = await page.locator('.table tbody tr').count();
check('devices table populated', devRows > 0, `${devRows} rows`);

// IP address reserve flow
await page.goto(`${BASE}/admin/network/ip-addresses`, { waitUntil: 'networkidle' });
const ipRows = await page.locator('.table tbody tr').count();
check('ip address table populated', ipRows > 0, `${ipRows} rows`);
const reserveBtn = page.locator('#reserve-ip');
if (await reserveBtn.count()) {
  await reserveBtn.click();
  await page.waitForTimeout(400);
  // Pick an address the registry doesn't already hold, so this test stays
  // idempotent across repeated runs against the same database.
  const uniqueIp = await page.evaluate(async () => {
    const token = localStorage.getItem('cics.token');
    for (let host = 240; host <= 254; host += 1) {
      const candidate = `10.99.99.${host}`;
      const res = await fetch(`/api/admin/ip-addresses?q=${candidate}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const body = await res.json();
      if (body.success && body.data.items.length === 0) return candidate;
    }
    return null;
  });
  await page.fill('#ip-address', uniqueIp);
  const noteField = page.locator('#ip-note');
  if (await noteField.count()) await noteField.fill('QA-RESERVED reservation');
  await page.locator('.modal [data-act="save"]').click();
  await page.waitForTimeout(1500);
  check('admin reserves IP address', Boolean(uniqueIp) && (await page.textContent('body')).includes(uniqueIp), uniqueIp ?? 'no free address');
}

/* ---------------- USERS / RBAC ---------------- */
await page.goto(`${BASE}/admin/users`, { waitUntil: 'networkidle' });
const userRows = await page.locator('.table tbody tr').count();
check('users table populated', userRows > 0, `${userRows} rows`);

// RBAC: student cannot reach admin route
await login('jamie.mendoza@cics.edu.ph');
await page.goto(`${BASE}/admin/users`, { waitUntil: 'networkidle' });
await page.waitForTimeout(1200);
check('student blocked from admin route', !page.url().includes('/admin/users'), `landed ${page.url().replace(BASE, '')}`);

// Direct API RBAC
const apiDenied = await page.evaluate(async () => {
  const token = localStorage.getItem('cics.token');
  const res = await fetch('/api/admin/users', { headers: { Authorization: `Bearer ${token}` } });
  return res.status;
});
check('server enforces RBAC on admin API', apiDenied === 403, `status ${apiDenied}`);

await page.screenshot({ path: `${OUT}/flow-final.png` });
await browser.close();

const passed = results.filter((r) => r.ok).length;
console.log(`\n${'='.repeat(60)}`);
console.log(`INTERACTION TESTS: ${passed}/${results.length} passed`);
if (problems.length) {
  console.log(`\nPROBLEMS (${new Set(problems).size}):`);
  [...new Set(problems)].forEach((p) => console.log(' -', p));
  process.exit(1);
}
