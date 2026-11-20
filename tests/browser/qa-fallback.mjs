/**
 * Verifies the image fallback in `mediaMarkup()`.
 *
 * Products carry an `imageUrl` that may point at a Supabase Storage object which
 * has since been deleted, so the client records a generated SVG as
 * `data-fallback-src` and a delegated capture-phase listener swaps it in when
 * the real image fails. The app ships a strict CSP (`script-src 'self'`), so an
 * inline `onerror=` handler would be blocked — this is why the listener exists,
 * and why it is worth testing directly.
 *
 * The test injects a card whose image is guaranteed to 404 rather than relying
 * on the catalogue happening to contain a broken image.
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE_URL || 'http://localhost:3000';
let pass = 0, fail = 0;
const errs = [];
const check = (n, c, d = '') => {
  if (c) { pass++; console.log(`  PASS  ${n}`); }
  else { fail++; console.log(`  FAIL  ${n} ${d}`); }
};

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
page.on('pageerror', (e) => errs.push(String(e)));

await page.goto(`${BASE}/login`);
await page.fill('input[type=text]', 'jamie.mendoza@cics.edu.ph');
await page.fill('input[type=password]', 'CicsConnect2024!');
await page.click('button[type=submit]');
await page.waitForTimeout(1400);

// A real catalogue page, so the client modules are loaded and the delegated
// listener is registered.
await page.goto(`${BASE}/catalog`);
await page.waitForSelector('.product-card img', { timeout: 10000 });

// Render one card through the same helper with an unreachable image URL.
await page.evaluate(async () => {
  const { mediaMarkup } = await import('/js/dom.js');
  const holder = document.createElement('div');
  holder.id = 'fallback-probe';
  holder.className = 'product-card';
  holder.innerHTML = mediaMarkup({
    name: 'Fallback Probe Tee',
    id: 999,
    imageUrl: 'https://broken.invalid/does-not-exist.png',
  });
  const media = document.createElement('div');
  media.className = 'product-card__media';
  media.appendChild(holder.firstElementChild);
  holder.innerHTML = '';
  holder.appendChild(media);
  document.body.appendChild(holder);
});

await page.waitForTimeout(1500);

const state = await page.locator('#fallback-probe img').evaluate((img) => ({
  src: img.currentSrc || img.src,
  w: img.naturalWidth,
  h: img.naturalHeight,
}));

check('broken image swapped for generated artwork',
  state.src.startsWith('data:image/svg+xml'), state.src.slice(0, 60));
check('fallback artwork renders (non-zero size)', state.w > 0 && state.h > 0, `${state.w}x${state.h}`);
check('no broken-image reference left behind',
  !(state.src.includes('broken.invalid')), state.src.slice(0, 60));

console.log(`\nRESULT: ${pass} passed, ${fail} failed  (errors: ${errs.length})`);
await browser.close();
process.exit(fail ? 1 : 0);
