import { chromium } from 'playwright';
import { BASE, DB_PATH, shot } from './_support.mjs';
let pass = 0, fail = 0;
const check = (n, c, d='') => { c ? (pass++, console.log(`  PASS  ${n}`)) : (fail++, console.log(`  FAIL  ${n} ${d}`)); };
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
await page.waitForTimeout(500);

// transition is declared on the thumb
const t = await page.evaluate(() => {
  const cs = getComputedStyle(document.querySelector('[data-role-thumb]'));
  return { prop: cs.transitionProperty, dur: cs.transitionDuration, ease: cs.transitionTimingFunction };
});
check('thumb animates transform', /transform/.test(t.prop), t.prop);
check('transition duration is perceptible but brief', parseFloat(t.dur) > 0.1 && parseFloat(t.dur) < 0.5, t.dur);

// sample mid-flight: the thumb should be between the two positions, not jump
const mid = await page.evaluate(async () => {
  const sw = document.querySelector('[data-role-switch]');
  const thumb = document.querySelector('[data-role-thumb]');
  const sr = sw.getBoundingClientRect();
  const start = thumb.getBoundingClientRect().left - sr.left;
  document.querySelector('[data-role-tab="super_admin"]').click();
  await new Promise(r => setTimeout(r, 90));           // ~1/3 through
  const during = thumb.getBoundingClientRect().left - sr.left;
  await new Promise(r => setTimeout(r, 400));
  const end = thumb.getBoundingClientRect().left - sr.left;
  return { start: +start.toFixed(1), during: +during.toFixed(1), end: +end.toFixed(1) };
});
check('thumb is mid-transition partway through', mid.during < mid.start && mid.during > mid.end,
  JSON.stringify(mid));
check('thumb reaches the target', Math.abs(mid.end - mid.start) > 100, `${mid.start} -> ${mid.end}`);

// hover on an inactive option changes its background; active does not
const hover = await page.evaluate(async () => {
  const sel = '[data-role-tab="admin"]';
  const el = document.querySelector(sel);
  const before = getComputedStyle(el).backgroundColor;
  el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
  return { before };
});
check('inactive option has no fill at rest', hover.before === 'rgba(0, 0, 0, 0)' || hover.before === 'transparent', hover.before);

await page.hover('[data-role-tab="admin"]');
await page.waitForTimeout(220);
const hov = await page.evaluate(() => getComputedStyle(document.querySelector('[data-role-tab="admin"]')).backgroundColor);
check('hover gives the inactive option a subtle tint', hov !== 'rgba(0, 0, 0, 0)', hov);

// reduced motion is honoured
const page2 = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
await page2.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
await page2.waitForTimeout(300);
const rm = await page2.evaluate(() => getComputedStyle(document.querySelector('[data-role-thumb]')).transitionDuration);
check('prefers-reduced-motion disables the slide', parseFloat(rm) <= 0.05, rm);

await page.screenshot({ path: shot('login-hover.png') });
await browser.close();
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
