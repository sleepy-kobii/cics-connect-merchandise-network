import { chromium } from 'playwright';
// Portal separation, end to end. The login page's Student / Admin / Superadmin
// selector decides which account type is expected; the SERVER enforces it.
// This suite used to assert the opposite (a superadmin could sign in through the
// Student tab); it now asserts the required behaviour, through the UI and the API.
const BASE = process.env.BASE_URL || 'http://localhost:3000';
let pass = 0, fail = 0;
const check = (n, c, d = '') => { c ? (pass++, console.log(`  PASS  ${n}`)) : (fail++, console.log(`  FAIL  ${n} ${d}`)); };
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });

async function attemptLogin(tab, identifier) {
  await page.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(400);
  await page.click(`[data-role-tab="${tab}"]`);
  await page.waitForTimeout(250);
  await page.fill('#identifier', identifier);
  await page.fill('#password', 'CicsConnect2024!');
  await page.click('#login-submit');
  await page.waitForTimeout(1800);
  const alertText = await page.locator('#login-alert').innerText().catch(() => '');
  const state = await page.evaluate(() => ({
    url: location.pathname,
    token: localStorage.getItem('cics.token'),
    role: JSON.parse(localStorage.getItem('cics.user') || 'null')?.role ?? null,
  }));
  return { ...state, alertText };
}

// 1) Student credentials through the Superadmin portal must be REJECTED.
let r = await attemptLogin('super_admin', 'jamie.mendoza@cics.edu.ph');
check('student via Superadmin portal stays on /login', r.url === '/login', r.url);
check('student via Superadmin portal gets no session token', r.token === null, String(r.token));
check('a clear role-mismatch message is shown', /Student account/i.test(r.alertText), r.alertText.slice(0, 80));

// 2) Superadmin credentials through the Student portal must be REJECTED.
r = await attemptLogin('student', 'ana.delacruz@cics.edu.ph');
check('superadmin via Student portal stays on /login', r.url === '/login', r.url);
check('superadmin via Student portal gets no session token', r.token === null, String(r.token));
check('mismatch message names the Superadmin portal', /Superadmin/i.test(r.alertText), r.alertText.slice(0, 80));

// 3) Admin credentials through the Superadmin portal must be REJECTED.
r = await attemptLogin('super_admin', 'carlos.mendez@cics.edu.ph');
check('admin via Superadmin portal gets no session token', r.token === null, String(r.token));

// 4) The right portal lets each account in, and lands them in the right place.
r = await attemptLogin('super_admin', 'ana.delacruz@cics.edu.ph');
check('superadmin via Superadmin portal is signed in', r.token !== null && r.role === 'super_admin', `${r.role}`);
check('and lands in the admin console', r.url.startsWith('/admin'), r.url);
const ok = await fetch(`${BASE}/api/admin/organizations`, { headers: { Authorization: `Bearer ${r.token}` } });
check('superadmin token is accepted by a privileged endpoint', ok.status === 200, `got ${ok.status}`);

// 5) Direct API attempts cannot bypass the portal check.
const direct = async (body) => {
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, code: json?.error?.code, token: json?.data?.token };
};
let d = await direct({ identifier: 'ana.delacruz@cics.edu.ph', password: 'CicsConnect2024!', expectedRole: 'student' });
check('API: superadmin creds with expectedRole=student -> 403 ROLE_MISMATCH', d.status === 403 && d.code === 'ROLE_MISMATCH', `${d.status} ${d.code}`);
check('API: ...and no token is issued', d.token === undefined);
d = await direct({ identifier: 'ana.delacruz@cics.edu.ph', password: 'CicsConnect2024!' });
check('API: omitting expectedRole -> 422 (cannot skip the check)', d.status === 422, String(d.status));
d = await direct({ identifier: 'jamie.mendoza@cics.edu.ph', password: 'CicsConnect2024!', expectedRole: 'student' });
check('API: student via Student portal -> 200 student', d.status === 200, String(d.status));

// 6) A student's token is still blocked from every admin group (RBAC unchanged).
await page.evaluate(() => localStorage.clear());
r = await attemptLogin('student', 'jamie.mendoza@cics.edu.ph');
check('student via Student portal lands on the storefront', r.url === '/' && r.role === 'student', `${r.url} ${r.role}`);
const probes = [
  ['/api/admin/products', 'products'],
  ['/api/admin/orders', 'orders'],
  ['/api/admin/users', 'users'],
  ['/api/admin/organizations', 'organizations'],
  ['/api/admin/network/summary', 'network'],
  ['/api/admin/reports/orders', 'reports'],
];
for (const [url, name] of probes) {
  const res = await fetch(`${BASE}${url}`, { headers: { Authorization: `Bearer ${r.token}` } });
  check(`student token blocked from ${name}`, res.status === 403, `got ${res.status}`);
}

console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
await browser.close();
process.exit(fail ? 1 : 0);
