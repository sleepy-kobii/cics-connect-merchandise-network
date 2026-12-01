import { chromium } from 'playwright';
import { BASE, DB_PATH, shot } from './_support.mjs';
let pass = 0, fail = 0;
const check = (n, c, d='') => { c ? (pass++, console.log(`  PASS  ${n}`)) : (fail++, console.log(`  FAIL  ${n} ${d}`)); };

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const errs = [];
page.on('pageerror', e => errs.push(String(e)));
page.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
await page.goto(`${BASE}/login`);
const auth = await (await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ identifier: 'ana.delacruz@cics.edu.ph', password: 'CicsConnect2024!', expectedRole: 'super_admin' }) })).json();
await page.evaluate(([t, u]) => { localStorage.setItem('cics.token', t); localStorage.setItem('cics.user', JSON.stringify(u)); }, [auth.data.token, auth.data.user]);
await page.goto(`${BASE}/admin/network/topology`);
await page.waitForSelector('.topo-node', { timeout: 15000 });
await page.waitForTimeout(1200);

// compare against the real link count instead of a hardcoded number
const topo = await (await fetch(`${BASE}/api/admin/network/topology`, {
  headers: { Authorization: `Bearer ${auth.data.token}` },
})).json();
const expectedLinks = topo.data.links.length;

const audit = await page.evaluate(() => {
  const stage = document.getElementById('topo-stage');
  const sr = stage.getBoundingClientRect();
  const scale = parseFloat((stage.style.transform.match(/scale\(([\d.]+)\)/) || [])[1] || '1');
  const nodes = [...document.querySelectorAll('.topo-node')].map(n => {
    const r = n.getBoundingClientRect();
    return { id: n.dataset.nodeId, name: n.querySelector('.topo-node__name').textContent,
      left: (r.left - sr.left)/scale, top: (r.top - sr.top)/scale,
      right: (r.right - sr.left)/scale, bottom: (r.bottom - sr.top)/scale,
      cx: (r.left - sr.left)/scale + r.width/scale/2 };
  });
  const paths = [...document.querySelectorAll('.topo-link')].map(p => p.getAttribute('d'));
  // every path must start at some node's bottom edge and end at another's top edge
  let badEnds = 0;
  for (const d of paths) {
    // Paths come in two shapes: a straight drop (M x y L x y) and an elbow
    // (M x y L x y L x y L x y). Parse the first and last coordinate pairs.
    const nums = d.match(/-?[\d.]+/g)?.map(Number) ?? [];
    if (nums.length < 4) { badEnds++; continue; }
    const [sx, sy] = nums;
    const [ex, ey] = nums.slice(-2);
    const startOk = nodes.some(n => Math.abs(n.cx - sx) < 1.5 && Math.abs(n.bottom - sy) < 1.5);
    const endOk = nodes.some(n => Math.abs(n.cx - ex) < 1.5 && Math.abs(n.top - ey) < 1.5);
    if (!startOk || !endOk) badEnds++;
  }
  // minimum vertical gap between stacked single-child nodes
  let minVGap = Infinity;
  for (const a of nodes) for (const b of nodes) {
    if (Math.abs(a.cx - b.cx) < 2 && b.top > a.bottom) minVGap = Math.min(minVGap, b.top - a.bottom);
  }
  return { pathCount: paths.length, badEnds, minVGap: Math.round(minVGap), nodeCount: nodes.length,
    overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth };
});

check('connectors drawn for every link', audit.pathCount === expectedLinks, `${audit.pathCount} vs ${expectedLinks}`);
check('every connector meets both node edges', audit.badEnds === 0, `${audit.badEnds} bad`);
check('no vertical node collision', audit.minVGap >= 40, `minVGap=${audit.minVGap}`);
check('no page-level horizontal overflow', audit.overflow <= 1, `${audit.overflow}px`);
console.log('  metrics:', JSON.stringify(audit));

await page.screenshot({ path: shot('topology-after.png'), fullPage: true });

// zoom / pan / fit
const before = await page.locator('#topo-zoom-label').textContent();
await page.click('[data-zoom="in"]');
await page.waitForTimeout(250);
const zoomedIn = await page.locator('#topo-zoom-label').textContent();
check('zoom in changes the scale', zoomedIn !== before, `${before} -> ${zoomedIn}`);
await page.click('[data-zoom="fit"]');
await page.waitForTimeout(250);
const fitted = await page.locator('#topo-zoom-label').textContent();
check('fit restores the fitted scale', fitted === before, `${fitted} vs ${before}`);

// wheel zoom over the map
await page.mouse.move(900, 600);
await page.mouse.wheel(0, -240);
await page.waitForTimeout(300);
const wheeled = await page.locator('#topo-zoom-label').textContent();
check('wheel zoom works', wheeled !== fitted, `${fitted} -> ${wheeled}`);

// drag to pan moves the stage
const t0 = await page.locator('#topo-stage').evaluate(el => el.style.transform);
await page.mouse.move(700, 700);
await page.mouse.down();
await page.mouse.move(840, 760, { steps: 8 });
await page.mouse.up();
const t1 = await page.locator('#topo-stage').evaluate(el => el.style.transform);
check('drag pans the map', t0 !== t1, `${t0} -> ${t1}`);

// mobile: no horizontal page scroll
await page.setViewportSize({ width: 390, height: 844 });
await page.waitForTimeout(600);
const mob = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
check('no horizontal scroll on mobile', mob <= 1, `${mob}px`);

console.log(`  page errors: ${errs.length ? errs.slice(0,3).join(' | ') : 'none'}`);
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
await browser.close();
process.exit(fail ? 1 : 0);
