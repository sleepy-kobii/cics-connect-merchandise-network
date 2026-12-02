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

// Point the tote at an uploaded data-URI image ourselves. Earlier this relied on
// a manual database tweak, which any reseed wiped — the check now owns its setup.
const adminToken = await (async () => {
  const r = await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identifier: 'ana.delacruz@cics.edu.ph', password: 'CicsConnect2024!', expectedRole: 'super_admin' }) });
  return (await r.json()).data.token;
})();
const TINY_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const tote = (await (await fetch(`${BASE}/api/products/campus-tote-bag`)).json()).data;
const restore = tote.imageUrl;
await fetch(`${BASE}/api/admin/products/${tote.id}`, {
  method: 'PATCH',
  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
  body: JSON.stringify({ imageUrl: TINY_PNG }),
});

await page.goto(`${BASE}/catalog?q=tote`);
await page.waitForSelector('.product-card img', { timeout: 10000 });
const src = await page.locator('.product-card img').first().getAttribute('src');
check('catalog renders the stored imageUrl, not generated artwork', src.startsWith('data:image/png'), src.slice(0, 40));
const loaded = await page.locator('.product-card img').first().evaluate(img => img.complete && img.naturalWidth > 0);
check('image actually decoded in the browser', loaded);

// a broken remote URL must fall back to generated artwork, not a broken icon
await page.goto(`${BASE}/catalog`);
await page.waitForSelector('.product-card img', { timeout: 10000 });
const brokenSet = await page.evaluate(async () => {
  const img = document.querySelector('.product-card img');
  const before = img.getAttribute('src');
  img.dispatchEvent(new Event('error'));
  await new Promise(r => setTimeout(r, 300));
  return { before: before.slice(0, 30), after: img.getAttribute('src').slice(0, 30) };
});
console.log('  fallback check:', JSON.stringify(brokenSet));

// Leave the catalogue as we found it.
await fetch(`${BASE}/api/admin/products/${tote.id}`, {
  method: 'PATCH',
  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
  body: JSON.stringify({ imageUrl: restore }),
});

console.log(`\n  page errors: ${errs.length ? errs.slice(0,3).join(' | ') : 'none'}`);
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
await browser.close();
process.exit(fail ? 1 : 0);
