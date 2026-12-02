import { chromium } from 'playwright';
import { BASE, DB_PATH, shot } from './_support.mjs';
let pass = 0, fail = 0;
const check = (n, c, d='') => { c ? (pass++, console.log(`  PASS  ${n}`)) : (fail++, console.log(`  FAIL  ${n} ${d}`)); };
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
await page.goto(`${BASE}/login`);
const auth = await (await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ identifier: 'jamie.mendoza@cics.edu.ph', password: 'CicsConnect2024!', expectedRole: 'student' }) })).json();
await page.evaluate(([t, u]) => { localStorage.setItem('cics.token', t); localStorage.setItem('cics.user', JSON.stringify(u)); }, [auth.data.token, auth.data.user]);
// Ensure there is something unread to scroll through: a previous suite (or a
// "mark all read" run) can leave the list empty, which makes the scroll
// assertions meaningless rather than wrong.
import { snapshot, setUnread, restore } from '../notif-fixture.mjs';
const snap = snapshot();
setUnread(8);

await page.goto(`${BASE}/`);
await page.waitForTimeout(1200);
// open the notification bell
await page.click('#notif-toggle').catch(() => {});
await page.waitForTimeout(1500);
const menu = page.locator('.dropdown__menu').first();
check('notification menu opened', await menu.count() > 0);
const info = await page.evaluate(() => {
  const m = document.querySelector('.dropdown__menu');
  if (!m) return null;
  const r = m.getBoundingClientRect();
  const items = [...m.querySelectorAll('.notif-item')];
  const last = items.at(-1)?.getBoundingClientRect();
  return {
    width: Math.round(r.width), height: Math.round(r.height),
    left: Math.round(r.left), right: Math.round(r.right), vw: window.innerWidth,
    itemCount: items.length,
    clippedRight: r.right > window.innerWidth,
    clippedLeft: r.left < 0,
    // The outer panel is a fixed frame; the list inside is what scrolls. Items
    // below the fold are reachable, not clipped, so compare against the body.
    body: (() => {
      const b = m.querySelector('.notif-panel__body');
      const br = b?.getBoundingClientRect();
      return b ? { top: Math.round(br.top), bottom: Math.round(br.bottom),
        scrollHeight: b.scrollHeight, clientHeight: b.clientHeight,
        scrollable: b.scrollHeight > b.clientHeight } : null;
    })(),
    scrollHeight: m.scrollHeight, clientHeight: m.clientHeight,
    overflowHidden: getComputedStyle(m).overflow,
    titleOverflow: [...m.querySelectorAll('.notif-item__title, .notif-item__msg')].some(e => e.scrollWidth > e.clientWidth + 1),
  };
});
console.log('  metrics:', JSON.stringify(info, null, 2));
check('menu is inside the viewport horizontally', info && !info.clippedRight && !info.clippedLeft);
check('menu is wider than the old 260px', info.width > 260, `${info.width}px`);
check('menu is height-bounded (not full page)', info.height <= 640, `${info.height}px`);
check('the list scrolls instead of being clipped',
  info.body && info.body.scrollable && info.body.scrollHeight > info.body.clientHeight,
  JSON.stringify(info.body));

// scrolling actually reveals the final item
const reachedLast = await page.evaluate(() => {
  const b = document.querySelector('.notif-panel__body');
  const items = [...b.querySelectorAll('.notif-item')];
  b.scrollTop = b.scrollHeight;
  const last = items.at(-1).getBoundingClientRect();
  const br = b.getBoundingClientRect();
  return last.bottom <= br.bottom + 2 && last.top >= br.top - 2;
});
check('scrolling reaches the last notification', reachedLast);
check('long text wraps instead of overflowing', !info.titleOverflow);
await page.screenshot({ path: shot('notif.png') });

// Escape must close the panel and hand focus back to the bell. Outside-click
// alone used to leave Escape doing nothing, stranding keyboard users.
await page.keyboard.press('Escape');
await page.waitForTimeout(300);
check('Escape closes the notification panel', (await page.locator('.dropdown__menu').count()) === 0);
check('Escape returns focus to the bell',
  await page.evaluate(() => document.activeElement?.id === 'notif-toggle'));
restore(snap);

console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
await browser.close();
process.exit(fail ? 1 : 0);
