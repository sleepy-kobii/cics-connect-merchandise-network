import { chromium } from 'playwright';
import { BASE, DB_PATH, shot } from './_support.mjs';
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 3 });
await page.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
await page.waitForTimeout(600);
await page.locator('[data-role-switch]').screenshot({ path: shot('role-ref-match.png') });

const m = await page.evaluate(() => {
  const sw = document.querySelector('[data-role-switch]');
  const th = document.querySelector('[data-role-thumb]');
  const opt = document.querySelector('[data-role-tab].is-active');
  const sr = sw.getBoundingClientRect(), tr = th.getBoundingClientRect(), or_ = opt.getBoundingClientRect();
  const cs = getComputedStyle(sw), ct = getComputedStyle(th);
  return {
    trackH: +sr.height.toFixed(1),
    pillH: +tr.height.toFixed(1),
    pillW: +tr.width.toFixed(1),
    cellW: +or_.width.toFixed(1),
    heightRatio: +(tr.height / sr.height).toFixed(3),
    widthRatio: +(tr.width / or_.width).toFixed(3),
    inset: +((tr.left - or_.left)).toFixed(1),
    trackBg: cs.backgroundColor, trackRadius: cs.borderRadius,
    pillBg: ct.backgroundColor, pillRadius: ct.borderRadius,
    inactiveColor: getComputedStyle(document.querySelector('[data-role-tab]:not(.is-active)')).color,
  };
});
console.log('                       reference    mine');
console.log('  pill height / track   0.744      ' + m.heightRatio);
console.log('  pill width  / cell    0.915      ' + m.widthRatio);
console.log('  pill inset in cell    5.9px      ' + m.inset + 'px');
// Measured corner arcs, expressed at the reference's own scale (43px track):
//   track arc 9px  -> 9/43 = 0.21 of height
//   pill  arc 4px  -> 4/32 = 0.125 of height
console.log('  track radius          0.21*h     ' + m.trackRadius + '  (h=' + m.trackH + ')');
console.log('  pill radius           0.125*h    ' + m.pillRadius);
console.log('  track fill            #F1F4F9    ' + m.trackBg);
console.log('  pill fill             rgb(46,99,232)  ' + m.pillBg);
console.log('  inactive ink          #666F7C    ' + m.inactiveColor);
console.log('  (track' + m.trackH + 'px tall, cell ' + m.cellW + 'px)');
await browser.close();
