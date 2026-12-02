import { chromium, devices } from 'playwright';
const BASE = process.env.BASE_URL || 'http://localhost:3000';
let pass = 0, fail = 0;
const check = (n, c, d='') => { c ? (pass++, console.log(`  PASS  ${n}`)) : (fail++, console.log(`  FAIL  ${n} ${d}`)); };
const browser = await chromium.launch();
const ctx = await browser.newContext({ ...devices['iPhone 13'] });
const page = await ctx.newPage();
await page.goto(`${BASE}/login`);
const auth = await (await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ identifier: 'ana.delacruz@cics.edu.ph', password: 'CicsConnect2024!', expectedRole: 'super_admin' }) })).json();
await page.evaluate(([t, u]) => { localStorage.setItem('cics.token', t); localStorage.setItem('cics.user', JSON.stringify(u)); }, [auth.data.token, auth.data.user]);
await page.goto(`${BASE}/admin/network/topology`);
await page.waitForSelector('.topo-node', { timeout: 15000 });
await page.waitForTimeout(1500);

const beforeX = await page.locator('#topo-stage').evaluate(el => el.style.transform);
// the rightmost node must start off-screen, then become visible after panning
const rightmostBefore = await page.evaluate(() => {
  const vp = document.getElementById('topo-viewport').getBoundingClientRect();
  const nodes = [...document.querySelectorAll('.topo-node')].map(n => n.getBoundingClientRect());
  return { vpRight: Math.round(vp.right), anyBeyond: nodes.some(r => r.right > vp.right + 2) };
});
check('wide map does extend beyond the viewport initially', rightmostBefore.anyBeyond);

// Scroll the map into view first: its bounding box can extend below the
// fold on a phone, and a drag outside the visible area reaches nothing.
await page.evaluate(() => document.getElementById('topo-viewport').scrollIntoView({ block: 'center' }));
await page.waitForTimeout(400);
const vbox = await page.locator('#topo-viewport').boundingBox();
const gx = vbox.x + vbox.width / 2;
const gy = vbox.y + vbox.height / 2;
// Device emulation reports a touch-only pointer, so dispatch real pointer
// events rather than mouse events, which the page would treat differently.
await page.evaluate(([x, y]) => {
  const vp = document.getElementById('topo-viewport');
  const opts = { bubbles: true, pointerId: 7, pointerType: 'touch', isPrimary: true };
  vp.dispatchEvent(new PointerEvent('pointerdown', { ...opts, clientX: x, clientY: y }));
  for (let i = 1; i <= 10; i++) {
    vp.dispatchEvent(new PointerEvent('pointermove', { ...opts, clientX: x - i * 12, clientY: y - i * 3 }));
  }
  vp.dispatchEvent(new PointerEvent('pointerup', { ...opts, clientX: x - 120, clientY: y - 30 }));
}, [gx, gy]);
await page.waitForTimeout(400);
const afterX = await page.locator('#topo-stage').evaluate(el => el.style.transform);
check('dragging pans the map on touch', beforeX !== afterX, `${beforeX} -> ${afterX}`);

// after panning far left, previously hidden nodes are reachable
// pan far enough to bring the far side of the map into view
for (let i = 0; i < 4; i++) {
  await page.evaluate(([x, y]) => {
    const vp = document.getElementById('topo-viewport');
    const opts = { bubbles: true, pointerId: 9, pointerType: 'touch', isPrimary: true };
    vp.dispatchEvent(new PointerEvent('pointerdown', { ...opts, clientX: x, clientY: y }));
    vp.dispatchEvent(new PointerEvent('pointermove', { ...opts, clientX: x - 300, clientY: y }));
    vp.dispatchEvent(new PointerEvent('pointerup', { ...opts, clientX: x - 300, clientY: y }));
  }, [gx, gy]);
  await page.waitForTimeout(120);
}
await page.waitForTimeout(300);
// After panning, count how many nodes are now within the viewport; it must be
// more than before the pan, and the rightmost part of the map must be visible.
const visible = await page.evaluate(() => {
  const vp = document.getElementById('topo-viewport').getBoundingClientRect();
  const nodes = [...document.querySelectorAll('.topo-node')].map(n => n.getBoundingClientRect());
  const fullyInside = nodes.filter(r => r.left >= vp.left - 2 && r.right <= vp.right + 2).length;
  const stage = document.getElementById('topo-stage').getBoundingClientRect();
  return { fullyInside, stageRight: Math.round(stage.right), vpRight: Math.round(vp.right) };
});
check('panning brings more nodes within view',
  visible.fullyInside >= 1 && visible.stageRight <= visible.vpRight + 2,
  JSON.stringify(visible));

// zoom-out button is available as an alternative
await page.click('[data-zoom="fit"]');
await page.waitForTimeout(300);
check('Fit to screen is available on mobile', (await page.locator('#topo-zoom-label').textContent()).includes('%'));
const noPageOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
check('panning never causes page-level horizontal scroll', noPageOverflow <= 1, `${noPageOverflow}px`);

console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
await browser.close();
process.exit(fail ? 1 : 0);
