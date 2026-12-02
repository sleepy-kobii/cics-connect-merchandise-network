import { chromium } from 'playwright';
import { BASE, DB_PATH, shot } from './_support.mjs';
let pass = 0, fail = 0;
const check = (n, c, d='') => { c ? (pass++, console.log(`  PASS  ${n}`)) : (fail++, console.log(`  FAIL  ${n} ${d}`)); };
const browser = await chromium.launch();

// ---- empty state: a user whose notifications have all been read/deleted
// The fixture belongs to this test: clear the rows, then put back whatever was
// there, so the run neither depends on nor disturbs other suites.
import { snapshot, clearAll, restore } from '../notif-fixture.mjs';
const snap = snapshot();
clearAll();

const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.goto(`${BASE}/login`);
const auth = await (await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ identifier: 'jamie.mendoza@cics.edu.ph', password: 'CicsConnect2024!', expectedRole: 'student' }) })).json();
await page.evaluate(([t, u]) => { localStorage.setItem('cics.token', t); localStorage.setItem('cics.user', JSON.stringify(u)); }, [auth.data.token, auth.data.user]);
await page.goto(`${BASE}/`);
await page.waitForTimeout(1200);
await page.click('#notif-toggle').catch(() => {});
await page.waitForTimeout(1200);
const itemCount = await page.locator('.notif-item').count();
console.log(`  (user has ${itemCount} notifications)`);
check('user starts with no notifications', itemCount === 0, `${itemCount} items`);
check('empty state shows a friendly message', /caught up|no notifications/i.test(await page.locator('.notif-panel__empty').innerText()));
await page.screenshot({ path: shot('notif-desktop.png') });

// ---- mobile
await page.setViewportSize({ width: 390, height: 844 });
await page.waitForTimeout(400);
await page.reload();
await page.waitForTimeout(1200);
await page.click('#notif-toggle').catch(() => {});
await page.waitForTimeout(1200);
const mob = await page.evaluate(() => {
  const m = document.querySelector('.dropdown__menu');
  if (!m) return null;
  const r = m.getBoundingClientRect();
  return { left: Math.round(r.left), right: Math.round(r.right), w: Math.round(r.width),
    vw: window.innerWidth, insideViewport: r.left >= 0 && r.right <= window.innerWidth + 1,
    pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth };
});
console.log('  mobile:', JSON.stringify(mob));
check('panel fits the mobile viewport', mob && mob.insideViewport, JSON.stringify(mob));
check('no horizontal page scroll on mobile', mob && mob.pageOverflow <= 1, `${mob?.pageOverflow}px`);
await page.screenshot({ path: shot('notif-mobile.png') });
restore(snap);

console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
await browser.close();
process.exit(fail ? 1 : 0);
