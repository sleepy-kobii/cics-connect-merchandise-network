import { chromium } from 'playwright';
const BASE = process.env.BASE_URL || 'http://localhost:3000';
let pass = 0, fail = 0;
const check = (n, c, d='') => { c ? (pass++, console.log(`  PASS  ${n}`)) : (fail++, console.log(`  FAIL  ${n} ${d}`)); };
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.goto(`${BASE}/login`);
const auth = await (await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ identifier: 'jamie.mendoza@cics.edu.ph', password: 'CicsConnect2024!', expectedRole: 'student' }) })).json();
const token = auth.data.token;
// Provision the rows this check needs, then restore afterwards. Skipping when
// nothing was unread used to make a green run meaningless.
import { snapshot, setUnread, restore } from '../notif-fixture.mjs';
const snap = snapshot();
setUnread(6);

const before = await (await fetch(`${BASE}/api/notifications`, { headers: { Authorization: `Bearer ${token}` } })).json();
console.log(`  unread before: ${before.meta.unread} of ${before.data.length}`);
check('user starts with unread notifications', before.meta.unread > 0, `${before.meta.unread}`);

await page.evaluate(([t, u]) => { localStorage.setItem('cics.token', t); localStorage.setItem('cics.user', JSON.stringify(u)); }, [token, auth.data.user]);
await page.goto(`${BASE}/`);
await page.waitForTimeout(1200);
await page.click('#notif-toggle').catch(() => {});
await page.waitForTimeout(1200);
check('Mark all read button is offered', await page.locator('[data-mark-all]').count() === 1);
await page.click('[data-mark-all]');
await page.waitForTimeout(1800);

// the database must agree, not just the DOM
const after = await (await fetch(`${BASE}/api/notifications`, { headers: { Authorization: `Bearer ${token}` } })).json();
check('database reports zero unread', after.meta.unread === 0, `${after.meta.unread}`);
check('no unread rows remain in the payload', after.data.every((n) => n.isRead), after.data.filter(n=>!n.isRead).length + ' unread');
const dbBadge = await page.locator('#notif-badge').evaluate(el => el.classList.contains('hidden')).catch(() => null);
check('bell badge is cleared', dbBadge === true, String(dbBadge));

// reopening shows the empty-ish state with no unread dots
await page.reload();
await page.waitForTimeout(1200);
await page.click('#notif-toggle').catch(() => {});
await page.waitForTimeout(1200);
check('no unread styling after reload', await page.locator('.notif-item--unread').count() === 0);
check('no "Mark all read" after everything is read', await page.locator('[data-mark-all]').count() === 0);

restore(snap);
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
await browser.close();
process.exit(fail ? 1 : 0);
