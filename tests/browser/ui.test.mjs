/**
 * Browser-level UI smoke test. Visits every page as student and admin,
 * captures console errors and failed requests, and screenshots each screen.
 */
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { PROJECT_ROOT } from './_support.mjs';

const BASE = process.env.BASE_URL || 'http://localhost:3000';
// Resolved from the project root, not an absolute machine path: this file used
// to point at one developer's home directory, so the suite only worked there.
const OUT = join(PROJECT_ROOT, 'tests', 'screenshots');
mkdirSync(OUT, { recursive: true });

const PASSWORD = 'CicsConnect2024!';
const problems = [];

function watch(page, label) {
  page.on('console', (msg) => {
    if (msg.type() === 'error') problems.push(`[console:${label}] ${msg.text().slice(0, 200)}`);
  });
  page.on('pageerror', (err) => problems.push(`[pageerror:${label}] ${err.message.slice(0, 200)}`));
  page.on('response', (res) => {
    if (res.url().includes('/api/') && res.status() >= 400) {
      problems.push(`[http:${label}] ${res.status()} ${res.url().replace(BASE, '')}`);
    }
  });
}

// The login page separates portals (Student is the default tab) and the server
// rejects a credentials/portal mismatch with 403 ROLE_MISMATCH.
async function login(page, email, role = 'student') {
  await page.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
  if (role !== 'student') await page.click(`[data-role-tab="${role}"]`);
  await page.fill('#identifier', email);
  await page.fill('#password', PASSWORD);
  await Promise.all([
    page.waitForURL((url) => !url.pathname.startsWith('/login'), { timeout: 15000 }),
    page.click('#login-submit'),
  ]);
  await page.waitForLoadState('networkidle');
}

async function shoot(page, name) {
  await page.waitForTimeout(700);
  await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: false });
}

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await context.newPage();

const STUDENT_PAGES = [
  ['/', 'student-home'],
  ['/catalog', 'student-catalog'],
  ['/product/cics-essential-hoodie', 'student-product'],
  ['/organizations', 'student-organizations'],
  ['/orders', 'student-orders'],
  ['/orders/CC-1024', 'student-tracking'],
  ['/cart', 'student-cart'],
  ['/account', 'student-account'],
];

watch(page, 'student');
await login(page, 'jamie.mendoza@cics.edu.ph');
for (const [path, name] of STUDENT_PAGES) {
  await page.goto(`${BASE}${path}`, { waitUntil: 'networkidle' });
  await shoot(page, name);
  const bodyText = await page.textContent('body');
  // A page must never present a raw error alert as its content. Regression
  // guard: an uncaught exception inside a page module is caught and rendered
  // by the router, so text-matching is what surfaces it.
  for (const marker of ['is not a function', 'Cannot read properties', 'Something went wrong',
                        'Cannot reach the server', 'of undefined', 'of null']) {
    if (bodyText.includes(marker)) problems.push(`[render] ${path} shows "${marker}"`);
  }
  const errorAlerts = await page.locator('.alert--error').count();
  if (errorAlerts > 0) problems.push(`[render] ${path} has ${errorAlerts} error alert(s)`);
  console.log(`student ${path} -> ${page.url().replace(BASE, '')}`);
}
await shoot(page, 'student-home', '');
await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
await shoot(page, 'student-home');

// Mobile viewport check
await page.setViewportSize({ width: 390, height: 844 });
await page.goto(`${BASE}/catalog`, { waitUntil: 'networkidle' });
await shoot(page, 'mobile-catalog');
const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
if (overflow) problems.push('[responsive] horizontal overflow on mobile catalog');
await page.setViewportSize({ width: 1440, height: 900 });

// Admin
const ADMIN_PAGES = [
  ['/admin', 'admin-dashboard'],
  ['/admin/merchandise', 'admin-merchandise'],
  ['/admin/orders', 'admin-orders'],
  ['/admin/inventory', 'admin-inventory'],
  ['/admin/organizations', 'admin-organizations'],
  ['/admin/users', 'admin-users'],
  ['/admin/reports', 'admin-reports'],
  ['/admin/settings', 'admin-settings'],
  ['/admin/network/monitoring', 'admin-monitoring'],
  ['/admin/network/devices', 'admin-devices'],
  ['/admin/network/devices/4', 'admin-device-detail'],
  ['/admin/network/ip-addresses', 'admin-ip'],
  ['/admin/network/topology', 'admin-topology'],
  ['/admin/network/incidents', 'admin-incidents'],
  ['/admin/network/vlans', 'admin-vlans'],
  ['/admin/activity', 'admin-activity'],
];

watch(page, 'admin');
await context.clearCookies();
await page.evaluate(() => localStorage.clear());
// The admin console now has two tiers. This sweep covers every admin page, so
// it signs in as the super admin; the regular-admin boundary is asserted
// separately in tests/api.test.js.
await login(page, 'ana.delacruz@cics.edu.ph', 'super_admin');
for (const [path, name] of ADMIN_PAGES) {
  await page.goto(`${BASE}${path}`, { waitUntil: 'networkidle' });
  await shoot(page, name);
  const bodyText = await page.textContent('body');
  for (const marker of ['is not a function', 'Cannot read properties', 'Something went wrong',
                        'Cannot reach the server', 'of undefined', 'of null']) {
    if (bodyText.includes(marker)) problems.push(`[render] ${path} shows "${marker}"`);
  }
  const errorAlerts = await page.locator('.alert--error').count();
  if (errorAlerts > 0) problems.push(`[render] ${path} has ${errorAlerts} error alert(s)`);
  console.log(`admin ${path} -> ${page.url().replace(BASE, '')}`);
}

// Mobile admin (sidebar drawer)
await page.setViewportSize({ width: 390, height: 844 });
await page.goto(`${BASE}/admin`, { waitUntil: 'networkidle' });
await shoot(page, 'mobile-admin');
if (await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)) {
  problems.push('[responsive] horizontal overflow on mobile admin');
}

await browser.close();

console.log(`\n${'='.repeat(50)}`);
if (problems.length) {
  console.log(`PROBLEMS (${problems.length}):`);
  [...new Set(problems)].forEach((p) => console.log(' -', p));
  process.exit(1);
}
console.log('UI SMOKE TEST: no console errors, no failed requests, no render failures.');
