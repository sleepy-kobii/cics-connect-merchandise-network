import { chromium } from 'playwright';
const BASE = process.env.BASE_URL || 'http://localhost:3000';
let pass = 0, fail = 0; const errs = [];
const check = (n, c, d='') => { c ? (pass++, console.log(`  PASS  ${n}`)) : (fail++, console.log(`  FAIL  ${n} ${d}`)); };
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 950 } });
page.on('pageerror', e => errs.push(String(e)));
page.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });

await page.goto(`${BASE}/login`);
const auth = await (await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ identifier: 'carlos.mendez@cics.edu.ph', password: 'CicsConnect2024!', expectedRole: 'admin' }) })).json();
await page.evaluate(([t, u]) => { localStorage.setItem('cics.token', t); localStorage.setItem('cics.user', JSON.stringify(u)); }, [auth.data.token, auth.data.user]);

// --- sidebar must not offer superadmin-only pages
await page.goto(`${BASE}/admin`);
await page.waitForTimeout(1500);
const sidebar = await page.locator('.sidebar').innerText().catch(() => '');
check('sidebar hides Organizations', !/Organizations/.test(sidebar), sidebar.slice(0,80));
check('sidebar hides Network Topology', !/Network Topology/.test(sidebar));
check('sidebar hides Users', !/\bUsers\b/.test(sidebar));
check('sidebar still shows Merchandise', /Merchandise/.test(sidebar));
check('sidebar still shows Orders', /Orders/.test(sidebar));

// --- add-product form must have org options
await page.goto(`${BASE}/admin/merchandise`);
await page.waitForSelector('table', { timeout: 10000 });
await page.click('#add-product');
await page.waitForSelector('#product-form', { timeout: 5000 });
const optCount = await page.locator('#p-org option').count();
check('add-product form has organization options', optCount >= 4, `${optCount} options`);

// --- orders page org filter works
await page.goto(`${BASE}/admin/orders`);
await page.waitForTimeout(1500);
const orderOpts = await page.locator('#order-org option').count();
check('orders page org filter is populated', orderOpts >= 5, `${orderOpts} options`);

// --- direct navigation to a superadmin page is refused
await page.goto(`${BASE}/admin/users`);
await page.waitForTimeout(1200);
check('regular admin redirected away from /admin/users', !page.url().endsWith('/admin/users'), page.url());
await page.goto(`${BASE}/admin/organizations`);
await page.waitForTimeout(1200);
check('regular admin redirected away from /admin/organizations', !page.url().endsWith('/admin/organizations'), page.url());

// --- superadmin still sees everything
const sAuth = await (await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ identifier: 'ana.delacruz@cics.edu.ph', password: 'CicsConnect2024!', expectedRole: 'super_admin' }) })).json();
await page.evaluate(([t, u]) => { localStorage.setItem('cics.token', t); localStorage.setItem('cics.user', JSON.stringify(u)); }, [sAuth.data.token, sAuth.data.user]);
await page.goto(`${BASE}/admin`);
await page.waitForTimeout(1400);
const sSidebar = await page.locator('.sidebar').innerText();
check('superadmin sees Organizations', /Organizations/.test(sSidebar));
check('superadmin sees Users', /\bUsers\b/.test(sSidebar));
check('superadmin sees Network Topology', /Network Topology/.test(sSidebar));

console.log(`  page errors: ${errs.filter(e => !/403/.test(e)).slice(0,3).join(' | ') || 'none'}`);
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
await browser.close();
process.exit(fail ? 1 : 0);
