import { chromium } from 'playwright';
const BASE = process.env.BASE_URL || 'http://localhost:3000';
let pass = 0, fail = 0; const errs = [];
const check = (n, c, d='') => { c ? (pass++, console.log(`  PASS  ${n}`)) : (fail++, console.log(`  FAIL  ${n} ${d}`)); };

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
page.on('pageerror', e => errs.push(String(e)));
page.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });

await page.goto(`${BASE}/login`);
await page.fill('input[type=text]', 'jamie.mendoza@cics.edu.ph');
await page.fill('input[type=password]', 'CicsConnect2024!');
await page.click('button[type=submit]');
await page.waitForTimeout(1400);

// --- product detail page for a sizes-less product
await page.goto(`${BASE}/product/official-id-lace`);
await page.waitForSelector('.pdp', { timeout: 10000 });
check('PDP renders for a sizes-less product', await page.locator('.pdp').count() === 1);
check('no size picker shown', await page.locator('[data-size]').count() === 0, `${await page.locator('[data-size]').count()} buttons`);
check('add-to-cart button present', await page.locator('#add-to-cart').count() === 1);
await page.click('#add-to-cart');
await page.waitForTimeout(1200);
check('adds to cart from PDP without a size', await page.locator('.toast--success').count() > 0);

// --- quick-add modal for the same sizes-less product via catalog search
await page.goto(`${BASE}/catalog?q=lace`);
await page.waitForSelector('.product-card', { timeout: 10000 });
await page.locator('[data-add]').first().click();
await page.waitForSelector('.quick-add', { timeout: 5000 });
check('modal opens for sizes-less product', await page.locator('.quick-add').count() === 1);
check('modal hides the size picker', await page.locator('#qa-sizes').count() === 0);
check('modal still shows quantity', await page.locator('.qty-stepper').count() === 1);
check('modal still shows subtotal', await page.locator('#qa-subtotal').count() === 1);
await page.click('[data-act="cancel"]');

// --- responsiveness: no horizontal overflow at several widths
for (const [label, w, h] of [['mobile', 390, 844], ['tablet', 820, 1180], ['laptop', 1280, 800]]) {
  await page.setViewportSize({ width: w, height: h });
  await page.goto(`${BASE}/catalog`);
  await page.waitForSelector('.product-card', { timeout: 10000 });
  await page.locator('[data-add]').first().click();
  await page.waitForSelector('.quick-add', { timeout: 5000 });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check(`no horizontal scroll at ${label} (${w}px)`, overflow <= 1, `overflow=${overflow}px`);
  const modalFits = await page.evaluate(() => {
    const m = document.querySelector('.modal');
    const r = m.getBoundingClientRect();
    return r.left >= 0 && r.right <= window.innerWidth + 1 && r.height <= window.innerHeight + 1;
  });
  check(`modal fits the viewport at ${label}`, modalFits);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
}

console.log(`\n  page errors: ${errs.length ? errs.slice(0,3).join(' | ') : 'none'}`);
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
await browser.close();
process.exit(fail ? 1 : 0);
