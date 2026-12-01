import { chromium } from 'playwright';
import { BASE, DB_PATH, shot } from './_support.mjs';
let pass = 0, fail = 0;
const check = (n, c, d='') => { c ? (pass++, console.log(`  PASS  ${n}`)) : (fail++, console.log(`  FAIL  ${n} ${d}`)); };
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
await page.goto(`${BASE}/login`);
const auth = await (await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ identifier: 'ana.delacruz@cics.edu.ph', password: 'CicsConnect2024!', expectedRole: 'super_admin' }) })).json();
await page.evaluate(([t, u]) => { localStorage.setItem('cics.token', t); localStorage.setItem('cics.user', JSON.stringify(u)); }, [auth.data.token, auth.data.user]);
// This test needs a device with no uplink. There is no API for editing links, so
// remove AP-001's link directly and put it back afterwards — the fixture belongs
// to the test, not to whoever happened to run a manual step beforehand.
import Database from 'better-sqlite3';
const AP = 9;
const db = new Database(DB_PATH);
db.pragma('busy_timeout = 5000');
const savedLink = db.prepare('SELECT * FROM network_links WHERE child_device_id = ?').get(AP);
db.prepare('DELETE FROM network_links WHERE child_device_id = ?').run(AP);
const restoreLink = () => {
  if (savedLink) {
    db.prepare('INSERT INTO network_links (id, parent_device_id, child_device_id) VALUES (?,?,?)')
      .run(savedLink.id, savedLink.parent_device_id, savedLink.child_device_id);
  }
  db.close();
};

try {
await page.goto(`${BASE}/admin/network/topology`);
await page.waitForSelector('.topo-node', { timeout: 15000 });
await page.waitForTimeout(1000);
check('unlinked panel appears', await page.locator('.topo-orphans').count() === 1);
check('unlinked panel names the device', (await page.locator('.topo-orphans').innerText()).includes('AP-001'));
const inStage = await page.evaluate(() => !!document.querySelector('.topo-stage .topo-orphans'));
check('unlinked panel sits outside the zoom stage', inStage === false);
const nodeCount = await page.locator('.topo-node').count();
check('all 15 devices still rendered', nodeCount === 15, `${nodeCount}`);
await page.screenshot({ path: shot('topology-orphan.png'), fullPage: true });
} finally {
  restoreLink();
}
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
await browser.close();
process.exit(fail ? 1 : 0);
