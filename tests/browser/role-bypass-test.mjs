import { chromium } from 'playwright';
const BASE = process.env.BASE_URL || 'http://localhost:3000';
let pass = 0, fail = 0;
const check = (n, c, d = '') => { c ? (pass++, console.log(`  PASS  ${n}`)) : (fail++, console.log(`  FAIL  ${n} ${d}`)); };
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });

// Log in as a STUDENT while the Superadmin tab is selected. The tab must not
// elevate the session, and the app must send them to the student area.
await page.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
await page.waitForTimeout(400);
await page.click('[data-role-tab="super_admin"]');
await page.waitForTimeout(250);
await page.fill('#identifier', 'jamie.mendoza@cics.edu.ph');
await page.fill('#password', 'CicsConnect2024!');
await page.click('#login-submit');
await page.waitForTimeout(2500);

const landing = page.url();
check('student logging in via the Superadmin tab is not sent to /admin',
  !landing.includes('/admin'), landing);

const role = await page.evaluate(() => JSON.parse(localStorage.getItem('cics.user') || '{}').role);
check('session role is the account role, not the selected tab', role === 'student', String(role));

// Direct API probe with that student's token: every admin group must 403.
const token = await page.evaluate(() => localStorage.getItem('cics.token'));
const probes = [
  ['/api/admin/products', 'products'],
  ['/api/admin/orders', 'orders'],
  ['/api/admin/users', 'users'],
  ['/api/admin/organizations', 'organizations'],
  ['/api/admin/network/summary', 'network'],
  ['/api/admin/reports/orders', 'reports'],
];
for (const [url, name] of probes) {
  const r = await fetch(`${BASE}${url}`, { headers: { Authorization: `Bearer ${token}` } });
  check(`student token blocked from ${name}`, r.status === 403, `got ${r.status}`);
}

// And a superadmin really does get in, so the check above is not vacuous.
await page.evaluate(() => localStorage.clear());
await page.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
await page.waitForTimeout(400);
await page.click('[data-role-tab="student"]');      // deliberately wrong tab
await page.waitForTimeout(250);
await page.fill('#identifier', 'ana.delacruz@cics.edu.ph');
await page.fill('#password', 'CicsConnect2024!');
await page.click('#login-submit');
await page.waitForTimeout(2500);
const sRole = await page.evaluate(() => JSON.parse(localStorage.getItem('cics.user') || '{}').role);
check('superadmin logging in via the Student tab still gets super_admin', sRole === 'super_admin', String(sRole));
check('and lands in the admin console', page.url().includes('/admin'), page.url());

const sToken = await page.evaluate(() => localStorage.getItem('cics.token'));
const ok = await fetch(`${BASE}/api/admin/organizations`, { headers: { Authorization: `Bearer ${sToken}` } });
check('superadmin token is accepted by a privileged endpoint', ok.status === 200, `got ${ok.status}`);

console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
await browser.close();
process.exit(fail ? 1 : 0);
