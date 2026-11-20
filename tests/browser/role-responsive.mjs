import { chromium } from 'playwright';
import { BASE, DB_PATH, shot } from './_support.mjs';
let pass = 0, fail = 0;
const check = (n, c, d = '') => { c ? (pass++, console.log(`  PASS  ${n}`)) : (fail++, console.log(`  FAIL  ${n} ${d}`)); };
const browser = await chromium.launch();

for (const w of [1440, 1200, 1024, 900, 820, 768, 600, 540, 521, 520, 500, 480, 470, 461, 460, 440, 431, 430, 415, 400, 390, 376, 375, 360, 350, 341, 340, 330, 320]) {
  const page = await browser.newPage({ viewport: { width: w, height: 800 } });
  await page.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(500);
  const m = await page.evaluate(() => {
    const sw = document.querySelector('[data-role-switch]');
    const opts = [...document.querySelectorAll('[data-role-tab]')];
    const card = document.querySelector('.auth-card');
    const sr = sw.getBoundingClientRect(), cr = card.getBoundingClientRect();
    return {
      docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      switchOverflow: sw.scrollWidth - sw.clientWidth,
      withinCard: sr.left >= cr.left - 1 && sr.right <= cr.right + 1,
      rows: new Set(opts.map(o => Math.round(o.getBoundingClientRect().top))).size,
      clipped: opts.some(o => {
        const sp = o.querySelector('span');
        return sp.scrollWidth > sp.clientWidth + 1;
      }),
      widths: opts.map(o => Math.round(o.getBoundingClientRect().width)),
    };
  });
  const equal = new Set(m.widths).size === 1;
  check(`${w}px: all three stay on one row`, m.rows === 1, `${m.rows} rows`);
  check(`${w}px: no horizontal page scroll`, m.docOverflow <= 0, `${m.docOverflow}px`);
  check(`${w}px: selector does not overflow its track`, m.switchOverflow <= 0, `${m.switchOverflow}px`);
  check(`${w}px: sits inside the login card`, m.withinCard);
  check(`${w}px: no label is clipped`, !m.clipped, JSON.stringify(m.widths));
  check(`${w}px: options are equal width`, equal, JSON.stringify(m.widths));
  await page.close();
}

// Mobile screenshot for the record
const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
await page.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
await page.waitForTimeout(600);
await page.locator('[data-role-switch]').screenshot({ path: shot('role-mobile.png') });
await browser.close();
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
