#!/usr/bin/env node
/**
 * Isolated regression suite. It provisions a temporary SQLite database,
 * installs only the catalogue, and starts a disposable local server.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:net';
import Database from 'better-sqlite3';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
let BASE;
const PASSWORD = 'CicsConnect2024!';
const SETUP_PASSWORD = 'RegressionSetup#2026!';
const SETUP_TOKEN = 'regression-test-token-0123456789';
const unique = `${Date.now().toString().slice(-6)}${String(Math.floor(Math.random() * 1000)).padStart(3, '0')}`;

let passed = 0, failed = 0;
const check = (name, cond, detail = '') => {
  if (cond) { passed++; console.log(`  PASS  ${name}`); }
  else { failed++; console.log(`  FAIL  ${name} ${detail}`); }
};
const section = (t) => console.log(`\n${t}`);

function childEnv(extra = {}) {
  return {
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    TEMP: process.env.TEMP,
    TMP: process.env.TMP,
    NODE_ENV: 'test',
    DATABASE_URL: '',
    DB_AUTO_MIGRATE: 'true',
    ...extra,
  };
}

function runNode(args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, {
      cwd: ROOT,
      env: childEnv(env),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', (data) => { output += data; });
    child.stderr.on('data', (data) => { output += data; });
    child.on('error', reject);
    child.on('exit', (code) => resolve({ code, output }));
  });
}

async function availablePort() {
  const listener = createServer();
  await new Promise((resolve, reject) => {
    listener.once('error', reject);
    listener.listen(0, '127.0.0.1', resolve);
  });
  const { port } = listener.address();
  await new Promise((resolve, reject) => listener.close((err) => err ? reject(err) : resolve()));
  return port;
}

async function waitForServer(base, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${base}/api/health`);
      if (response.ok) return true;
    } catch { /* server is still starting */ }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return false;
}

async function startServer(dbPath, port) {
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [join(ROOT, 'server', 'index.js')], {
    cwd: ROOT,
    env: childEnv({
      DB_PATH: dbPath,
      PORT: String(port),
      HOST: '127.0.0.1',
      SETUP_TOKEN,
      SETUP_EMAIL: `regression.superadmin.${unique}@cics.edu.ph`,
    }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (data) => { output += data; });
  child.stderr.on('data', (data) => { output += data; });
  const up = await waitForServer(base);
  return {
    base,
    up,
    output: () => output,
    stop: () => new Promise((resolve) => {
      if (child.exitCode !== null) return resolve();
      child.once('exit', resolve);
      child.kill('SIGTERM');
      setTimeout(() => {
        if (child.exitCode === null) child.kill('SIGKILL');
      }, 4000).unref();
    }),
  };
}

async function api(path, { method = 'GET', body, token } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch { /* non-JSON */ }
  return { status: res.status, json, text };
}

async function login(identifier, expectedRole) {
  const r = await api('/api/auth/login', { method: 'POST', body: { identifier, password: PASSWORD, expectedRole } });
  if (r.status !== 200) throw new Error(`login failed for ${identifier}: ${r.text.slice(0, 120)}`);
  return r.json.data.token;
}

function createNetworkFixtures(dbPath) {
  const database = new Database(dbPath);
  database.pragma('foreign_keys = ON');
  try {
    const insertVlan = database.prepare(
      'INSERT INTO vlans (vlan_id, name, subnet, location) VALUES (?, ?, ?, ?)',
    );
    for (const vlanId of [10, 20, 30, 40]) {
      insertVlan.run(vlanId, `Regression VLAN ${vlanId}`, `10.${vlanId}.0.0/24`, 'Regression Lab');
    }

    const vlanDbId = (vlanId) => database.prepare('SELECT id FROM vlans WHERE vlan_id = ?').get(vlanId).id;
    const vlanIds = [10, 20, 30, 40].map(vlanDbId);
    const deviceNames = [
      ['RTR-REG-CORE', 'Regression Core Router', 'router', 'online', vlanIds[0]],
      ['SW-REG-DIST', 'Regression Distribution Switch', 'switch', 'online', vlanIds[0]],
      ['SW-REG-LAB', 'Regression Lab Switch', 'switch', 'online', vlanIds[1]],
      ['AP-REG-LAB', 'Regression Lab Access Point', 'access_point', 'online', vlanIds[2]],
      ['SRV-REG-01', 'Regression Server', 'server', 'online', vlanIds[3]],
      ['SW-REG-OFFLINE', 'Regression Offline Switch', 'switch', 'offline', vlanIds[1]],
    ].map(([hostname, deviceName, type, status, vlanId]) => [
      `${hostname}-${unique.slice(-6)}`, deviceName, type, status, vlanId,
    ]);
    const insertDevice = database.prepare(`
      INSERT INTO devices (hostname, device_name, device_type, vlan_id, location, status)
      VALUES (?, ?, ?, ?, 'Regression Lab', ?)
    `);
    for (const [hostname, deviceName, type, status, vlanId] of deviceNames) {
      insertDevice.run(hostname, deviceName, type, vlanId, status);
    }

    const deviceId = (hostname) => database.prepare('SELECT id FROM devices WHERE hostname = ?').get(hostname).id;
    const deviceIds = deviceNames.map(([hostname]) => deviceId(hostname));
    const insertLink = database.prepare(
      "INSERT INTO network_links (parent_device_id, child_device_id, source) VALUES (?, ?, 'manual')",
    );
    for (let index = 1; index < deviceIds.length; index += 1) {
      insertLink.run(deviceIds[index - 1], deviceIds[index]);
    }

    const insertIp = database.prepare(`
      INSERT INTO ip_addresses (ip_address, vlan_id, mac_address, location, status)
      VALUES (?, ?, ?, 'Regression Lab', 'available')
    `);
    for (const [index, vlanId] of vlanIds.entries()) {
      insertIp.run(`10.77.${index}.10`, vlanId, `02:77:00:00:00:${String(index + 1).padStart(2, '0')}`);
    }

    return {
      devices: deviceNames.map(([hostname]) => ({ hostname, id: deviceId(hostname) })),
      offlineHostname: deviceNames[5][0],
    };
  } finally {
    database.close();
  }
}

async function main() {
  const scratchDir = mkdtempSync(join(tmpdir(), 'cics-regression-'));
  const dbPath = join(scratchDir, 'regression.sqlite');
  const dbEnv = { DB_PATH: dbPath };
  const setupEmail = `regression.superadmin.${unique}@cics.edu.ph`;
  let server = null;
  try {
    const migrated = await runNode(['database/migrate.js'], dbEnv);
    if (migrated.code !== 0) throw new Error(`SQLite migration failed:\n${migrated.output.slice(-1000)}`);

    const seeded = await runNode(['database/seed-catalog.js'], dbEnv);
    if (seeded.code !== 0) throw new Error(`Catalogue seed failed:\n${seeded.output.slice(-1000)}`);

    const port = await availablePort();
    server = await startServer(dbPath, port);
    if (!server.up) throw new Error(`Temporary server did not become healthy:\n${server.output().slice(-1000)}`);
    BASE = server.base;

    const setup = await api('/api/setup/superadmin', {
      method: 'POST',
      body: {
        firstName: 'Regression',
        lastName: 'Superadmin',
        email: setupEmail,
        password: SETUP_PASSWORD,
        token: SETUP_TOKEN,
      },
    });
    if (setup.status !== 201) throw new Error(`Temporary superadmin setup failed: ${setup.status} ${setup.text.slice(0, 160)}`);
    const superToken = setup.json.data.token;

    const scopedAdminEmail = `regression.scoped.${unique}@cics.edu.ph`;
    const scopedAdmin = await api('/api/admin/users', {
      method: 'POST', token: superToken,
      body: {
        firstName: 'Regression', lastName: 'Scoped Admin', email: scopedAdminEmail,
        password: PASSWORD, role: 'admin', organizationCode: 'INTESS', status: 'active',
      },
    });
    if (scopedAdmin.status !== 201) throw new Error(`Temporary scoped administrator creation failed: ${scopedAdmin.status} ${scopedAdmin.text.slice(0, 160)}`);
    const scopedAdminToken = await login(scopedAdminEmail, 'admin');

    const technicianEmail = `regression.technician.${unique}@cics.edu.ph`;
    const technician = await api('/api/admin/users', {
      method: 'POST', token: superToken,
      body: {
        firstName: 'Regression', lastName: 'Technician', email: technicianEmail,
        password: PASSWORD, role: 'admin', organizationCode: 'INTESS', status: 'active',
      },
    });
    if (technician.status !== 201) throw new Error(`Temporary technician creation failed: ${technician.status} ${technician.text.slice(0, 160)}`);

    const student = {
      firstName: 'Reg', lastName: 'Ression', studentId: `2099-${unique.slice(-10)}`,
      email: `regression.${unique}@cics.edu.ph`, password: PASSWORD,
    };
    const signup = await api('/api/auth/register', { method: 'POST', body: student });
    check('student registered for the suite', signup.status === 201, String(signup.status));
    const studentToken = await login(student.email, 'student');

    const networkFixture = createNetworkFixtures(dbPath);
    const networkDevices = (await api('/api/admin/devices?limit=50', { token: superToken })).json.data;
    const basePickup = await api('/api/admin/pickup-locations', {
      method: 'POST', token: superToken,
      body: { name: `Regression Pickup ${unique}`, building: 'CICS', status: 'active' },
    });
    if (basePickup.status !== 201) throw new Error(`Temporary pickup location creation failed: ${basePickup.status} ${basePickup.text.slice(0, 160)}`);

/* -------------------------------------------------------------------------- */
section('1. Mixed-organization checkout -> one order per organization, atomically');

const prods = (await api('/api/products?limit=100')).json.data;
const byOrg = new Map();
for (const p of prods) if (!byOrg.has(p.organization.code)) byOrg.set(p.organization.code, p);
const orgCodes = [...byOrg.keys()];
check('catalogue spans several organizations', orgCodes.length >= 2, orgCodes.join(','));
// INTESS is the scoped admin's organization; make sure one of the orders is theirs.
const chosen = orgCodes.includes('INTESS') ? ['INTESS', orgCodes.find((c) => c !== 'INTESS')] : orgCodes.slice(0, 2);

const picks = [];
for (const code of chosen) {
  const detail = (await api(`/api/products/${byOrg.get(code).slug}`)).json.data;
  const variant = detail.variants.find((v) => v.stock >= 2);
  check(`${code}: a variant with stock >= 2 exists`, Boolean(variant), detail.variants.map((v) => v.stock).join(','));
  picks.push({ code, variantId: variant.id, name: detail.name, stockBefore: variant.stock });
}
if (picks.every((p) => p.variantId)) {
  for (const p of picks) {
    const add = await api('/api/cart/items', { method: 'POST', token: studentToken, body: { variantId: p.variantId, quantity: 2 } });
    check(`${p.code}: added to cart`, add.status === 200, String(add.status));
  }
  const locs = (await api('/api/pickup-locations')).json.data;
  check('an active pickup location exists', locs.length > 0);
  const co = await api('/api/orders', { method: 'POST', token: studentToken, body: {
    pickupLocationId: locs[0].id, contactName: `${student.firstName} ${student.lastName}`,
    contactEmail: student.email, contactMobile: '+63 900 000 0000',
  } });
  check('checkout with a mixed cart succeeds (201)', co.status === 201, `${co.status} ${co.text.slice(0, 120)}`);
  const data = co.json?.data ?? {};
  check('one order per organization', data.orderCount === 2, String(data.orderCount));
  check('two order codes returned', Array.isArray(data.orderCodes) && data.orderCodes.length === 2 && data.orderCodes.every((c) => /^CC-\d+$/.test(c)), JSON.stringify(data.orderCodes));
  check('top-level orderCode kept for compatibility', /^CC-\d+$/.test(data.orderCode ?? ''));
  const orgsOfOrders = (data.orders ?? []).map((o) => o.organization?.code).sort();
  check('each order belongs to a different organization', JSON.stringify(orgsOfOrders) === JSON.stringify([...chosen].sort()), orgsOfOrders.join(','));
  check('no third organization leaked in', (data.orders ?? []).length === 2);

  // Per-order totals must be exactly that organization's lines.
  for (const o of data.orders ?? []) {
    const full = (await api(`/api/orders/${o.orderCode}`, { token: studentToken })).json.data;
    const own = picks.find((p) => p.code === o.organization.code);
    check(`${o.orderCode}: contains only its organization's items`, full.items.length === 1 && full.items[0].name === own.name, JSON.stringify(full.items.map((i) => i.name)));
    check(`${o.orderCode}: quantity and total are right`, full.items[0].quantity === 2 && full.total === full.subtotal && full.total > 0);
    check(`${o.orderCode}: status starts as processing`, full.status === 'processing');
  }

  // Stock: decremented by exactly 2 for each variant.
  for (const p of picks) {
    const detail = (await api(`/api/products/${byOrg.get(p.code).slug}`)).json.data;
    const v = detail.variants.find((x) => x.id === p.variantId);
    check(`${p.code}: stock decremented by 2 (${p.stockBefore} -> ${v.stock})`, v.stock === p.stockBefore - 2, String(v.stock));
  }

  // Cart cleared only after success.
  const cart = (await api('/api/cart', { token: studentToken })).json.data;
  check('cart cleared after checkout', cart.items.length === 0, String(cart.items.length));

  // Organization scoping is preserved per order: the INTESS admin sees the
  // INTESS order and not the other one.
  const scoped = (await api('/api/admin/orders?limit=100', { token: scopedAdminToken })).json.data;
  const scopedCodes = scoped.map((o) => o.orderCode);
  const inteOrder = data.orders ?? [];
  const inteCode = inteOrder.find((o) => o.organization.code === 'INTESS')?.orderCode;
  const otherCode = inteOrder.find((o) => o.organization.code !== 'INTESS')?.orderCode;
  if (inteCode && otherCode) {
    check('INTESS-scoped admin sees the INTESS order', scopedCodes.includes(inteCode), scopedCodes.join(','));
    check('INTESS-scoped admin does NOT see the other organization\'s order', !scopedCodes.includes(otherCode), scopedCodes.join(','));
    const otherId = (await api(`/api/orders/${otherCode}`, { token: studentToken })).json.data.id;
    const direct = await api(`/api/admin/orders/${otherId}`, { token: scopedAdminToken });
    check('INTESS-scoped admin cannot open the other order directly (403)', direct.status === 403, String(direct.status));
    const inteId = (await api(`/api/orders/${inteCode}`, { token: studentToken })).json.data.id;
    const own = await api(`/api/admin/orders/${inteId}`, { token: scopedAdminToken });
    check('INTESS-scoped admin CAN open the INTESS order (200)', own.status === 200, String(own.status));
  } else {
    check('INTESS order present for scoping checks', false, 'no INTESS order created');
  }

  // The unscoped super admin sees both.
  const all = (await api('/api/admin/orders?limit=100', { token: superToken })).json.data.map((o) => o.orderCode);
  check('super admin sees both orders', (data.orderCodes ?? []).every((c) => all.includes(c)));

  // An empty cart cannot create anything.
  const again = await api('/api/orders', { method: 'POST', token: studentToken, body: { pickupLocationId: locs[0].id, contactName: 'x', contactEmail: student.email, contactMobile: '+63 900 000 0000' } });
  check('re-submitting with an empty cart is rejected (400) and creates nothing', again.status === 400, String(again.status));
  const mine = (await api('/api/orders', { token: studentToken })).json.data;
  check('student now has exactly 2 orders', mine.length === 2, String(mine.length));
}

/* -------------------------------------------------------------------------- */
section('2. Pickup location administration and scheduling');

const campusToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const plusDays = (d, n) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };

// RBAC: students cannot manage locations; administrators (incl. org-scoped) can.
const studentManage = await api('/api/admin/pickup-locations', { method: 'POST', token: studentToken, body: { name: 'Nope' } });
check('student cannot create a pickup location (403)', studentManage.status === 403, String(studentManage.status));
const scopedList = await api('/api/admin/pickup-locations', { token: scopedAdminToken });
check('org-scoped admin can list pickup locations (200)', scopedList.status === 200 && Array.isArray(scopedList.json?.data), String(scopedList.status));

const slotLoc = {
  name: `Regression Desk ${unique}`, building: 'CICS Building', room: 'Room 1', openHours: 'Mon-Fri, 8:00 AM - 5:00 PM',
  instructions: 'Bring your student ID and order code.', timeSlots: '09:00-10:00, 10:00-11:00', leadDays: 1, maxAdvanceDays: 7, slotCapacity: 1, status: 'active',
};
const created = await api('/api/admin/pickup-locations', { method: 'POST', token: superToken, body: slotLoc });
check('admin creates a pickup location (201)', created.status === 201, `${created.status} ${created.text.slice(0, 120)}`);
const loc = created.json?.data ?? {};
check('location comes back shaped (slots parsed, scheduling on)', Array.isArray(loc.timeSlots) && loc.timeSlots.join(',') === '09:00-10:00,10:00-11:00' && loc.schedulingEnabled === true, JSON.stringify(loc.timeSlots));
check('instructions / lead / window / capacity stored', loc.instructions === slotLoc.instructions && loc.leadDays === 1 && loc.maxAdvanceDays === 7 && loc.slotCapacity === 1);

for (const [bad, label] of [['9am-10am', 'malformed slot'], ['10:00-09:00', 'end before start'], ['09:00-10:00, 09:00-10:00', 'duplicate slot']]) {
  const r = await api('/api/admin/pickup-locations', { method: 'POST', token: superToken, body: { ...slotLoc, name: `Bad ${label}`, timeSlots: bad } });
  check(`rejects ${label} (422 with field)`, r.status === 422 && Boolean(r.json?.error?.fields?.timeSlots), `${r.status} ${r.text.slice(0, 80)}`);
}
const noName = await api('/api/admin/pickup-locations', { method: 'POST', token: superToken, body: { ...slotLoc, name: '' } });
check('rejects an empty name (422)', noName.status === 422 && Boolean(noName.json?.error?.fields?.name), String(noName.status));

// Public side: listed with instructions; availability window derived from the rules.
const pub = (await api('/api/pickup-locations')).json.data;
const pubLoc = pub.find((l) => l.id === loc.id);
check('public list includes the new active location', Boolean(pubLoc), pub.map((l) => l.id).join(','));
check('public payload carries instructions and slots', pubLoc?.instructions === slotLoc.instructions && Array.isArray(pubLoc?.timeSlots));
const avail = (await api(`/api/pickup-locations/${loc.id}/availability`)).json.data;
const today = campusToday();
check('availability: earliest date = today + lead (1)', avail.minDate === plusDays(today, 1), `${avail.minDate} vs ${plusDays(today, 1)}`);
check('availability: latest date = today + window (7)', avail.maxDate === plusDays(today, 7), `${avail.maxDate}`);
check('availability: slots listed', Array.isArray(avail.timeSlots) && avail.timeSlots.length === 2);
const badAvail = await api(`/api/pickup-locations/${loc.id}/availability?date=not-a-date`);
check('availability rejects a malformed date (422)', badAvail.status === 422, String(badAvail.status));

// Checkout against the scheduled location.
async function fillCart() {
  for (const p of picks) {
    const d = (await api(`/api/products/${byOrg.get(p.code).slug}`)).json.data;
    const v = d.variants.find((x) => x.id === p.variantId && x.stock >= 1) ?? d.variants.find((x) => x.stock >= 1);
    if (v) { await api('/api/cart/items', { method: 'POST', token: studentToken, body: { variantId: v.id, quantity: 1 } }); return; }
  }
  throw new Error('nothing in stock to fill the cart');
}
const contact = { contactName: 'Reg Ression', contactEmail: student.email, contactMobile: '+63 900 000 0000' };

await fillCart();
const noDate = await api('/api/orders', { method: 'POST', token: studentToken, body: { pickupLocationId: loc.id, ...contact } });
check('checkout without a schedule at a slot location -> 422 naming both fields', noDate.status === 422 && Boolean(noDate.json?.error?.fields?.pickupDate) && Boolean(noDate.json?.error?.fields?.pickupTimeSlot), `${noDate.status} ${noDate.text.slice(0, 100)}`);

const tooEarly = await api('/api/orders', { method: 'POST', token: studentToken, body: { pickupLocationId: loc.id, ...contact, pickupDate: today, pickupTimeSlot: '09:00-10:00' } });
check('checkout before the lead time -> 422', tooEarly.status === 422 && tooEarly.json?.error?.fields?.pickupDate, String(tooEarly.status));

const badSlot = await api('/api/orders', { method: 'POST', token: studentToken, body: { pickupLocationId: loc.id, ...contact, pickupDate: plusDays(today, 1), pickupTimeSlot: '23:00-23:30' } });
check('checkout with a slot the location does not offer -> 422', badSlot.status === 422 && badSlot.json?.error?.fields?.pickupTimeSlot, String(badSlot.status));

const tooFar = await api('/api/orders', { method: 'POST', token: studentToken, body: { pickupLocationId: loc.id, ...contact, pickupDate: plusDays(today, 8), pickupTimeSlot: '09:00-10:00' } });
check('checkout beyond the booking window -> 422', tooFar.status === 422 && tooFar.json?.error?.fields?.pickupDate, String(tooFar.status));

const cartStill = (await api('/api/cart', { token: studentToken })).json.data;
check('failed checkouts left the cart intact', cartStill.items.length === 1, String(cartStill.items.length));

const good = await api('/api/orders', { method: 'POST', token: studentToken, body: { pickupLocationId: loc.id, ...contact, pickupDate: plusDays(today, 1), pickupTimeSlot: '09:00-10:00' } });
check('valid scheduled checkout -> 201', good.status === 201, `${good.status} ${good.text.slice(0, 120)}`);
check('order stores the pickup date and slot', good.json?.data?.pickupDate === plusDays(today, 1) && good.json?.data?.pickupTimeSlot === '09:00-10:00', JSON.stringify([good.json?.data?.pickupDate, good.json?.data?.pickupTimeSlot]));
check('order carries the location instructions', good.json?.data?.pickup?.instructions === slotLoc.instructions);

// Capacity 1 per slot: the same slot is now full for that date.
const after = (await api(`/api/pickup-locations/${loc.id}/availability?date=${plusDays(today, 1)}`)).json.data;
const first = after.slots.find((s) => s.slot === '09:00-10:00');
const second = after.slots.find((s) => s.slot === '10:00-11:00');
check('availability marks the booked slot as full (capacity 1)', first.available === false && first.remaining === 0, JSON.stringify(first));
check('availability keeps the other slot open', second.available === true, JSON.stringify(second));

const student2 = { firstName: 'Second', lastName: 'Student', studentId: `2098-${unique}`, email: `second.${unique}@cics.edu.ph`, password: PASSWORD };
await api('/api/auth/register', { method: 'POST', body: student2 });
const student2Token = await login(student2.email, 'student');
await fillCartFor(student2Token);
const full = await api('/api/orders', { method: 'POST', token: student2Token, body: { pickupLocationId: loc.id, ...contact, contactEmail: student2.email, pickupDate: plusDays(today, 1), pickupTimeSlot: '09:00-10:00' } });
check('checkout into a full slot -> 409', full.status === 409 && full.json?.error?.fields?.pickupTimeSlot, `${full.status} ${full.text.slice(0, 100)}`);

// Partial update keeps what was not sent; deactivate hides the location.
const renamed = await api(`/api/admin/pickup-locations/${loc.id}`, { method: 'PATCH', token: superToken, body: { name: `${slotLoc.name} Renamed` } });
check('partial PATCH renames and keeps slots/lead/capacity', renamed.status === 200 && renamed.json.data.name.endsWith('Renamed') && renamed.json.data.timeSlots.length === 2 && renamed.json.data.leadDays === 1 && renamed.json.data.slotCapacity === 1, renamed.text.slice(0, 120));
const off = await api(`/api/admin/pickup-locations/${loc.id}`, { method: 'PATCH', token: scopedAdminToken, body: { status: 'inactive' } });
check('admin can deactivate a location (200)', off.status === 200 && off.json.data.status === 'inactive', String(off.status));
check('deactivated location disappears from the public list', !(await api('/api/pickup-locations')).json.data.some((l) => l.id === loc.id));
await fillCart();
const inactive = await api('/api/orders', { method: 'POST', token: studentToken, body: { pickupLocationId: loc.id, ...contact } });
check('checkout at a deactivated location -> 422', inactive.status === 422, String(inactive.status));
const adminAll = (await api('/api/admin/pickup-locations', { token: superToken })).json.data;
check('admin list still shows the inactive location with its order count', adminAll.some((l) => l.id === loc.id && l.status === 'inactive' && l.orderCount >= 1), JSON.stringify(adminAll.find((l) => l.id === loc.id)));
const on = await api(`/api/admin/pickup-locations/${loc.id}`, { method: 'PATCH', token: superToken, body: { status: 'active' } });
check('location can be reactivated (200)', on.status === 200 && on.json.data.status === 'active');
const noDelete = await api(`/api/admin/pickup-locations/${loc.id}`, { method: 'DELETE', token: superToken });
check('locations cannot be deleted (404/405) — orders keep their reference', noDelete.status === 404 || noDelete.status === 405, String(noDelete.status));

// A location without slots needs no schedule and stores none.
const plain = await api('/api/admin/pickup-locations', { method: 'POST', token: superToken, body: { name: `Plain Counter ${unique}`, building: 'CICS', status: 'active' } });
check('location without slots is created as unscheduled', plain.status === 201 && plain.json.data.schedulingEnabled === false && plain.json.data.timeSlots === null, plain.text.slice(0, 100));
await fillCart();
const plainCo = await api('/api/orders', { method: 'POST', token: studentToken, body: { pickupLocationId: plain.json.data.id, ...contact, pickupDate: plusDays(today, 2), pickupTimeSlot: '09:00-10:00' } });
check('unscheduled location: checkout succeeds without requiring a schedule', plainCo.status === 201, `${plainCo.status} ${plainCo.text.slice(0, 100)}`);
check('unscheduled location: no schedule is stored on the order', plainCo.json?.data?.pickupDate === null && plainCo.json?.data?.pickupTimeSlot === null);

async function fillCartFor(token) {
  for (const p of picks) {
    const d = (await api(`/api/products/${byOrg.get(p.code).slug}`)).json.data;
    const v = d.variants.find((x) => x.stock >= 1);
    if (v) { await api('/api/cart/items', { method: 'POST', token, body: { variantId: v.id, quantity: 1 } }); return; }
  }
}

/* -------------------------------------------------------------------------- */
section('3. Product variants: one option per option type (Size / Color / Material / Custom)');

// A product whose options are not sizes or colours at all.
const optProduct = await api('/api/admin/products', { method: 'POST', token: superToken, body: {
  name: `Option Test Tee ${unique}`, organization: 'JPCS', category: 'Apparel', basePrice: '199',
  description: 'Regression fixture', imageUrl: '',
  variants: [
    { optionType: 'material', optionValue: 'Cotton', stock: 5 },
    { optionType: 'material', optionValue: 'Polyester', stock: 3 },
    { optionType: 'custom', optionValue: 'Embroidered name', stock: 2 },
  ],
} });
check('option-typed product is created (201)', optProduct.status === 201, optProduct.text.slice(0, 160));
const optId = optProduct.json?.data?.id;
const optVariants = optProduct.json?.data?.variants ?? [];
check('each variant carries its option type and value', optVariants.length === 3
  && optVariants.every((v) => ['material', 'custom'].includes(v.optionType) && v.optionValue)
  && optVariants.some((v) => v.optionType === 'custom' && v.optionValue === 'Embroidered name'), JSON.stringify(optVariants.map((v) => [v.optionType, v.optionValue])));
check('variant labels are "Type: Value" for option-typed rows', optVariants.every((v) => /^(Material|Custom): /.test(v.label)), JSON.stringify(optVariants.map((v) => v.label)));

const dupVariant = await api(`/api/admin/products/${optId}/variants`, { method: 'POST', token: superToken, body: { optionType: 'material', optionValue: 'cotton', stock: 1 } });
check('duplicate option (case-insensitive) is rejected with 422', dupVariant.status === 422 && dupVariant.json?.error?.fields?.optionValue, `${dupVariant.status} ${dupVariant.text.slice(0, 120)}`);
const badType = await api(`/api/admin/products/${optId}/variants`, { method: 'POST', token: superToken, body: { optionType: 'shape', optionValue: 'Round', stock: 1 } });
check('unknown option type is rejected with 422', badType.status === 422, `${badType.status}`);
const noValue = await api(`/api/admin/products/${optId}/variants`, { method: 'POST', token: superToken, body: { optionType: 'material', optionValue: '  ', stock: 1 } });
check('empty option value is rejected with 422', noValue.status === 422, `${noValue.status}`);
const dupOnCreate = await api('/api/admin/products', { method: 'POST', token: superToken, body: {
  name: `Dup Options ${unique}`, organization: 'JPCS', basePrice: '100', variants: [{ optionType: 'size', optionValue: 'M', stock: 1 }, { optionType: 'size', optionValue: 'm', stock: 1 }] } });
check('duplicate options in the create payload are rejected with 422 (nothing created)', dupOnCreate.status === 422, `${dupOnCreate.status}`);
check('rejected create left no product behind', !(await api('/api/products?q=Dup%20Options')).json.data.some((p) => p.name.includes(unique)));

const optDetail = (await api(`/api/products/${optProduct.json.data.slug}`)).json.data;
const pickerKeys = (optDetail.pickers ?? []).map((g) => g.key);
check('public product exposes picker groups per option type', pickerKeys.includes('material') && pickerKeys.includes('custom') && !pickerKeys.includes('size'), JSON.stringify(pickerKeys));
check('material group lists both materials in order', JSON.stringify(optDetail.pickers.find((g) => g.key === 'material')?.values) === JSON.stringify(['Cotton', 'Polyester']));
check('option-typed product has no sizes and is not treated as one-size', optDetail.sizes.length === 0 && optDetail.isOneSize === false);
check('public variants expose optionType/optionValue', optDetail.variants.every((v) => v.optionType && v.optionValue && v.label));

// Legacy size × colour products keep their historical picker and label.
const legacy = (await api('/api/products/cics-essential-hoodie')).json.data;
check('legacy product still exposes size and color groups', ['size', 'color'].every((k) => (legacy.pickers ?? []).some((g) => g.key === k)), JSON.stringify((legacy.pickers ?? []).map((g) => g.key)));
check('legacy product keeps the "L / Navy" style label', legacy.variants.some((v) => v.size === 'L' && v.color === 'Navy' && v.label === 'L / Navy'), JSON.stringify(legacy.variants.map((v) => v.label)));
check('legacy product: one-size-only products have no pickers', (await api('/api/products')).json.data.every((p) => (p.sizes.length > 0 || p.colors.length > 0) ? (p.pickers ?? []).length > 0 : (p.pickers ?? []).length === 0));

// Adding an option-typed variant to the legacy shape still works (older clients).
const newSize = ['XS', 'XXL', '2XL', '3XL', '4XL', '5XL'].find((sz) => !legacy.variants.some((v) => v.size === sz));
const legacyAdd = await api(`/api/admin/products/${legacy.id}/variants`, { method: 'POST', token: superToken, body: { size: newSize, color: 'Navy', stock: 4 } });
check(`legacy {size,color} add still accepted and keeps both dimensions (200, ${newSize})`, legacyAdd.status === 200 && legacyAdd.json.data.variants.some((v) => v.size === newSize && v.color === 'Navy' && v.optionType === 'size' && v.optionValue === newSize && v.label === `${newSize} / Navy`), legacyAdd.text.slice(0, 120));
const xsId = legacyAdd.json?.data?.variants?.find((v) => v.size === newSize)?.id;

// Cart / order lines use the option label.
const cotton = optVariants.find((v) => v.optionValue === 'Cotton');
await api('/api/cart/items', { method: 'POST', token: studentToken, body: { variantId: cotton.id, quantity: 1 } });
const cartLine = (await api('/api/cart', { token: studentToken })).json.data.items.find((i) => i.variantId === cotton.id);
check('cart line label reads "Material: Cotton"', cartLine?.variantLabel === 'Material: Cotton' && cartLine?.optionType === 'material', JSON.stringify(cartLine));

// Removing options: refused while referenced, refused for the last one, allowed otherwise.
const used = await api(`/api/admin/products/${optId}/variants/${cotton.id}`, { method: 'DELETE', token: superToken });
check('removing an unreferenced option succeeds and cascades its cart line (200)', used.status === 200, `${used.status} ${used.text.slice(0, 100)}`);
check('cascaded cart line is gone', !(await api('/api/cart', { token: studentToken })).json.data.items.some((i) => i.variantId === cotton.id));
const afterOneResp = await api(`/api/admin/products/${optId}`, { token: superToken });
const afterOne = afterOneResp.json?.data;
check('product now has two options', afterOne?.variants?.length === 2, afterOneResp.text.slice(0, 160));
const forbiddenStudent = await api(`/api/admin/products/${optId}/variants/${afterOne.variants[0].id}`, { method: 'DELETE', token: studentToken });
check('students cannot remove options (403)', forbiddenStudent.status === 403, String(forbiddenStudent.status));
const scoped = await api(`/api/admin/products/${optId}/variants/${afterOne.variants[0].id}`, { method: 'DELETE', token: scopedAdminToken });
check('INTESS-scoped admin cannot touch a JPCS product (403)', scoped.status === 403, String(scoped.status));
await api(`/api/admin/products/${optId}/variants/${afterOne.variants[1].id}`, { method: 'DELETE', token: superToken });
const lastOne = await api(`/api/admin/products/${optId}/variants/${afterOne.variants[0].id}`, { method: 'DELETE', token: superToken });
check('last remaining option cannot be removed (409)', lastOne.status === 409, `${lastOne.status}`);
const ghost = await api(`/api/admin/products/${optId}/variants/999999`, { method: 'DELETE', token: superToken });
check('unknown option -> 404', ghost.status === 404, String(ghost.status));

// Referenced by an order: order a legacy variant, then try to remove it.
await api('/api/cart/items', { method: 'POST', token: studentToken, body: { variantId: xsId, quantity: 1 } });
await api('/api/cart/items', { method: 'POST', token: studentToken, body: { variantId: legacy.variants.find((v) => v.size === 'L' && v.color === 'Navy').id, quantity: 1 } });
const ord = await api('/api/orders', { method: 'POST', token: studentToken, body: { pickupLocationId: plain.json.data.id, ...contact } });
check('order with legacy + new option placed (201)', ord.status === 201, `${ord.status} ${ord.text.slice(0, 120)}`);
const orderedLabels = (ord.json?.data?.items ?? []).map((i) => i.variantLabel).sort();
check('order lines keep legacy label format', orderedLabels.includes('L / Navy') && orderedLabels.includes(`${newSize} / Navy`), JSON.stringify(orderedLabels));
const inOrder = await api(`/api/admin/products/${legacy.id}/variants/${xsId}`, { method: 'DELETE', token: superToken });
check('option referenced by an order cannot be removed (409)', inOrder.status === 409, `${inOrder.status} ${inOrder.text.slice(0, 100)}`);
check('option still exists after the refused removal', (await api(`/api/admin/products/${legacy.id}`, { token: superToken })).json.data.variants.some((v) => v.id === xsId));

/* -------------------------------------------------------------------------- */
section('4. Recommended merchandise data: organization-scoped public product lists');
for (const code of ['JPCS', 'INTESS', 'ACCESS', 'SC']) {
  const list = (await api(`/api/products?org=${code}&availability=in_stock&limit=100`)).json.data;
  check(`GET /api/products?org=${code} returns only ${code} products, all in stock (archived products are not listed)`,
    list.length > 0 && list.every((p) => p.organization.code === code && p.stockStatus !== 'out_of_stock'), `${list.length} products`);
}
const archived = await api(`/api/admin/products/${optId}`, { method: 'PATCH', token: superToken, body: { status: 'archived' } });
check('option-typed product can be archived', archived.status === 200 && archived.json.data.status === 'archived', archived.text.slice(0, 100));
check('archived product disappears from the org-scoped public list', !(await api('/api/products?org=JPCS&availability=in_stock&limit=100')).json.data.some((p) => p.id === optId));
const orgs = (await api('/api/organizations')).json.data;
check('organizations endpoint exposes code, name and accentColor for the section headers',
  ['JPCS', 'INTESS', 'ACCESS', 'SC'].every((c) => { const o = orgs.find((x) => x.code === c); return o && o.name && o.accentColor; }), JSON.stringify(orgs.map((o) => [o.code, o.name, o.accentColor])));

/* -------------------------------------------------------------------------- */
section('5. Network registry: VLAN preservation, VLANs, topology links, IP addresses');
{ // block scope: section-local names must not clash with earlier sections
const vlans = (await api('/api/admin/network/vlans', { token: superToken })).json.data;
check('VLAN registry lists the temporary VLANs with usage counts', vlans.length >= 4 && [10, 20, 30, 40].every((id) => vlans.some((v) => v.vlanId === id)) && vlans.every((v) => Number.isInteger(v.vlanId) && Number.isInteger(v.deviceCount)), JSON.stringify(vlans.map((v) => [v.vlanId, v.deviceCount, v.ipCount])));
check('students cannot read the VLAN registry (403)', (await api('/api/admin/network/vlans', { token: studentToken })).status === 403);

const vlanNumber = 50 + (Number(unique.slice(-2)) % 50);
const vlan50 = await api('/api/admin/network/vlans', { method: 'POST', token: superToken, body: { vlanId: vlanNumber, name: `Regression ${unique}`, subnet: `192.168.${vlanNumber}.0/24`, location: 'Test' } });
check(`VLAN ${vlanNumber} is created (201)`, vlan50.status === 201 && vlan50.json.data.vlanId === vlanNumber, vlan50.text.slice(0, 120));
check('duplicate VLAN number -> 409', (await api('/api/admin/network/vlans', { method: 'POST', token: superToken, body: { vlanId: vlanNumber, name: 'Dup' } })).status === 409);
check('out-of-range VLAN id -> 422', (await api('/api/admin/network/vlans', { method: 'POST', token: superToken, body: { vlanId: 5000, name: 'Bad' } })).status === 422);
const renamed = await api(`/api/admin/network/vlans/${vlan50.json.data.id}`, { method: 'PATCH', token: superToken, body: { name: `Renamed ${unique}` } });
check('VLAN can be renamed (200)', renamed.status === 200 && renamed.json.data.name.startsWith('Renamed') && renamed.json.data.vlanId === vlanNumber);

// Device edit must preserve the VLAN unless it is explicitly changed (audit B3).
const devices = (await api('/api/admin/devices?limit=50', { token: superToken })).json.data;
const withVlan = devices.find((d) => d.vlanId !== null);
check('a temporary device has a VLAN to test with', Boolean(withVlan), JSON.stringify(devices.map((d) => [d.hostname, d.vlanId])));
const nameOnly = await api(`/api/admin/devices/${withVlan.id}`, { method: 'PATCH', token: superToken, body: { deviceName: `${withVlan.deviceName} (checked)` } });
check('editing only the name keeps the VLAN', nameOnly.status === 200 && nameOnly.json.data.vlanId === withVlan.vlanId, JSON.stringify({ before: withVlan.vlanId, after: nameOnly.json?.data?.vlanId }));
const cleared = await api(`/api/admin/devices/${withVlan.id}`, { method: 'PATCH', token: superToken, body: { vlanId: null } });
check('explicit null detaches the VLAN', cleared.status === 200 && cleared.json.data.vlanId === null, JSON.stringify(cleared.json?.data?.vlanId));
const restored = await api(`/api/admin/devices/${withVlan.id}`, { method: 'PATCH', token: superToken, body: { vlanId: withVlan.vlanId } });
check('VLAN can be set again (200)', restored.status === 200 && restored.json.data.vlanId === withVlan.vlanId);
check('unknown VLAN on edit -> 422 (not silently detached)', (await api(`/api/admin/devices/${withVlan.id}`, { method: 'PATCH', token: superToken, body: { vlanId: 9999 } })).status === 422);
check('VLAN still intact after the rejected edit', (await api(`/api/admin/devices/${withVlan.id}`, { token: superToken })).json.data.vlanId === withVlan.vlanId);
await api(`/api/admin/devices/${withVlan.id}`, { method: 'PATCH', token: superToken, body: { deviceName: withVlan.deviceName } });
const badCreate = await api('/api/admin/devices', { method: 'POST', token: superToken, body: { hostname: `RT-TEST-${unique}`, deviceName: 'Test', deviceType: 'router', vlanId: 9999 } });
check('creating a device with an unknown VLAN -> 422', badCreate.status === 422, String(badCreate.status));
const tempDevice = await api('/api/admin/devices', { method: 'POST', token: superToken, body: { hostname: `RT-T${unique.slice(-4)}`, deviceName: `Regression router ${unique}`, deviceType: 'router', vlanId: vlanNumber, status: 'offline' } });
check('device created on the new VLAN (201)', tempDevice.status === 201 && tempDevice.json.data.vlanId === vlanNumber, tempDevice.text.slice(0, 120));
check('the new VLAN reports one device', (await api('/api/admin/network/vlans', { token: superToken })).json.data.find((v) => v.vlanId === vlanNumber).deviceCount === 1);
check('deleting a VLAN in use -> 409', (await api(`/api/admin/network/vlans/${vlan50.json.data.id}`, { method: 'DELETE', token: superToken })).status === 409);
check('deleting VLAN 10 (in use by temporary devices) -> 409', (await api(`/api/admin/network/vlans/${vlans.find((v) => v.vlanId === 10).id}`, { method: 'DELETE', token: superToken })).status === 409);

// Topology links
const links0 = (await api('/api/admin/network/links', { token: superToken })).json.data;
check('temporary topology links are listed with hostnames and source', links0.length >= 5 && links0.every((l) => l.parentHostname && l.source === 'manual'), `${links0.length} links`);
const tempId = tempDevice.json.data.id;
const selfLink = await api('/api/admin/network/links', { method: 'POST', token: superToken, body: { parentDeviceId: tempId, childDeviceId: tempId } });
check('self-link -> 422', selfLink.status === 422, String(selfLink.status));
const existingChild = links0[0];
const dupUplink = await api('/api/admin/network/links', { method: 'POST', token: superToken, body: { parentDeviceId: tempId, childDeviceId: existingChild.child } });
check('second uplink for a device -> 409', dupUplink.status === 409, `${dupUplink.status} ${dupUplink.text.slice(0, 100)}`);
const firstLink = await api('/api/admin/network/links', { method: 'POST', token: superToken, body: { parentDeviceId: existingChild.parent, childDeviceId: tempId, source: 'manual' } });
check('new device linked under a core device (201)', firstLink.status === 201 && firstLink.json.data.child === tempId && firstLink.json.data.source === 'manual', firstLink.text.slice(0, 120));
const selfUplink = await api(`/api/admin/network/links/${firstLink.json.data.id}`, { method: 'PATCH', token: superToken, body: { parentDeviceId: tempId } });
check('reparenting a link onto its own child -> 422', selfUplink.status === 422, String(selfUplink.status));
// Loop: with a temporary chain X -> Y -> Z (A: parent X child Y; B: parent Y child Z),
// pointing A's parent at Z would make X hang under its own grandchild.
const linkA = links0.find((a) => links0.some((b) => b.parent === a.child && b.child !== a.parent));
check('a two-hop chain exists in the fixture to test loop detection', Boolean(linkA));
const linkB = links0.find((b) => b.parent === linkA.child);
const loop = await api(`/api/admin/network/links/${linkA.id}`, { method: 'PATCH', token: superToken, body: { parentDeviceId: linkB.child } });
check('reparenting a node under its own descendant -> 409 (loop)', loop.status === 409, `${loop.status} ${loop.text.slice(0, 100)}`);
check('the rejected repoint left the link untouched', (await api('/api/admin/network/links', { token: superToken })).json.data.find((l) => l.id === linkA.id).parent === linkA.parent);
const reparent = await api(`/api/admin/network/links/${firstLink.json.data.id}`, { method: 'PATCH', token: superToken, body: { parentDeviceId: existingChild.child } });
check('a valid repoint works (200)', reparent.status === 200 && reparent.json.data.parent === existingChild.child, reparent.text.slice(0, 100));
const topo = (await api('/api/admin/network/topology', { token: superToken })).json.data;
check('topology exposes link ids and sources', topo.links.every((l) => l.id && l.source) && topo.links.some((l) => l.child === tempId));
check('students cannot create links (403)', (await api('/api/admin/network/links', { method: 'POST', token: studentToken, body: { parentDeviceId: 1, childDeviceId: 2 } })).status === 403);
check('link can be removed (200)', (await api(`/api/admin/network/links/${firstLink.json.data.id}`, { method: 'DELETE', token: superToken })).status === 200);
check('removing an unknown link -> 404', (await api('/api/admin/network/links/999999', { method: 'DELETE', token: superToken })).status === 404);
check('temp device removed', (await api(`/api/admin/devices/${tempId}`, { method: 'DELETE', token: superToken })).status === 200);
check('the now-unused VLAN can be deleted (200)', (await api(`/api/admin/network/vlans/${vlan50.json.data.id}`, { method: 'DELETE', token: superToken })).status === 200);

// IP addresses: edit / assign / release / delete
const ips = (await api('/api/admin/ip-addresses?limit=50', { token: superToken })).json.data;
check('IP registry lists addresses', ips.items.length > 0, `${ips.items.length} addresses`);
const freeIp = ips.items.find((i) => i.status !== 'assigned') ?? ips.items[0];
const reserved = await api('/api/admin/ip-addresses', { method: 'POST', token: superToken, body: { ipAddress: `10.99.${unique.slice(-3) % 250 + 1}.${unique.slice(-2) % 250 + 1}`, vlanId: 10, note: 'regression' } });
check('new address can be reserved (201)', reserved.status === 201, reserved.text.slice(0, 100));
const ipId = reserved.json?.data?.id ?? freeIp.id;
const target = devices.find((d) => !ips.items.some((i) => i.device === d.hostname));
const assigned = await api(`/api/admin/ip-addresses/${ipId}`, { method: 'PATCH', token: superToken, body: { deviceId: target.id } });
check('address can be assigned to a device (200, status assigned)', assigned.status === 200 && assigned.json.data.status === 'assigned' && assigned.json.data.deviceId === target.id, assigned.text.slice(0, 140));
check('device list now shows the assigned address', (await api(`/api/admin/devices/${target.id}`, { token: superToken })).json.data.ipAddress === (assigned.json.data.ipAddress ?? assigned.json.data.ip_address));
const otherIp = ips.items.find((i) => i.id !== ipId);
const doubleAssign = await api(`/api/admin/ip-addresses/${otherIp.id}`, { method: 'PATCH', token: superToken, body: { deviceId: target.id } });
check('a second address for the same device -> 409', doubleAssign.status === 409, String(doubleAssign.status));
const released = await api(`/api/admin/ip-addresses/${ipId}`, { method: 'PATCH', token: superToken, body: { status: 'available' } });
check('address can be released (200, device cleared)', released.status === 200 && released.json.data.status === 'available' && released.json.data.deviceId === null);
check('"assigned" without a device -> 422', (await api(`/api/admin/ip-addresses/${ipId}`, { method: 'PATCH', token: superToken, body: { status: 'assigned' } })).status === 422);
check('unknown device -> 422', (await api(`/api/admin/ip-addresses/${ipId}`, { method: 'PATCH', token: superToken, body: { deviceId: 999999 } })).status === 422);
check('students cannot edit addresses (403)', (await api(`/api/admin/ip-addresses/${ipId}`, { method: 'PATCH', token: studentToken, body: { status: 'reserved' } })).status === 403);
check('address can be removed (200)', (await api(`/api/admin/ip-addresses/${ipId}`, { method: 'DELETE', token: superToken })).status === 200);
check('removed address is gone (404 on second delete)', (await api(`/api/admin/ip-addresses/${ipId}`, { method: 'DELETE', token: superToken })).status === 404);

/* -------------------------------------------------------------------------- */
section('6. Incidents: timeline, technician assignment, resolution notes, alert-sourced incidents, exports');
const offlineDevice = networkDevices.find((d) => d.hostname === networkFixture.offlineHostname && d.status === 'offline');
const inc = await api('/api/admin/incidents', { method: 'POST', token: superToken, body: { title: `Regression incident ${unique}`, description: 'Created by the regression suite', deviceId: offlineDevice.id, severity: 'high' } });
check('incident created (201)', inc.status === 201, inc.text.slice(0, 120));
const incDetail0 = (await api(`/api/admin/incidents/${inc.json.data.id}`, { token: superToken })).json.data;
check('detail exposes description, device, assignee and a created event', incDetail0.description.startsWith('Created by') && incDetail0.device === offlineDevice.hostname && incDetail0.events.length === 1 && incDetail0.events[0].type === 'created', JSON.stringify(incDetail0.events));
const technician = (await api(`/api/admin/users?q=${encodeURIComponent(technicianEmail)}&role=admin&limit=50`, { token: superToken })).json.data.items.find((u) => u.email === technicianEmail);
const edited = await api(`/api/admin/incidents/${inc.json.data.id}`, { method: 'PATCH', token: superToken, body: { severity: 'critical', title: `Regression incident ${unique} (escalated)` } });
check('open incident details can be edited (200) and logged as a note', edited.status === 200 && edited.json.data.severity === 'critical' && edited.json.data.events.some((e) => e.type === 'note' && /severity/.test(e.note)), JSON.stringify(edited.json?.data?.events?.map((e) => e.type)));
const ack = await api(`/api/admin/incidents/${inc.json.data.id}/status`, { method: 'PATCH', token: superToken, body: { status: 'acknowledged', assigneeId: technician.id } });
check('acknowledge with an explicit technician (200)', ack.status === 200 && ack.json.data.assigneeId === technician.id, ack.text.slice(0, 120));
const incDetail1 = (await api(`/api/admin/incidents/${inc.json.data.id}`, { token: superToken })).json.data;
check('assignee recorded and timeline shows reassignment + acknowledgement', incDetail1.assignee === technician.fullName && incDetail1.events.map((e) => e.type).join(',') === 'created,note,assignee_changed,acknowledged', JSON.stringify(incDetail1.events.map((e) => e.type)));
const badTech = await api(`/api/admin/incidents/${inc.json.data.id}/status`, { method: 'PATCH', token: superToken, body: { status: 'resolved', assigneeId: student.json?.id ?? 0 } });
check('a student cannot be assigned as technician (422)', badTech.status === 422 || badTech.status === 409, `${badTech.status}`);
const resolved = await api(`/api/admin/incidents/${inc.json.data.id}/status`, { method: 'PATCH', token: superToken, body: { status: 'resolved', notes: 'Power cable reseated; device back online.' } });
check('resolve with notes (200)', resolved.status === 200, resolved.text.slice(0, 120));
const incDetail2 = (await api(`/api/admin/incidents/${inc.json.data.id}`, { token: superToken })).json.data;
check('resolution notes stored and present in the timeline', incDetail2.resolutionNotes.startsWith('Power cable') && incDetail2.events.at(-1).type === 'resolved' && incDetail2.events.at(-1).note.startsWith('Power cable') && incDetail2.resolvedAt, JSON.stringify(incDetail2.events.at(-1)));
check('list rows carry the resolution notes', (await api('/api/admin/incidents?limit=50', { token: superToken })).json.data.items.find((i) => i.id === inc.json.data.id)?.resolutionNotes?.startsWith('Power cable'));
check('resolved incident cannot transition further (409)', (await api(`/api/admin/incidents/${inc.json.data.id}/status`, { method: 'PATCH', token: superToken, body: { status: 'acknowledged' } })).status === 409);
check('resolved incident cannot be edited (409)', (await api(`/api/admin/incidents/${inc.json.data.id}`, { method: 'PATCH', token: superToken, body: { title: 'x' } })).status === 409);
check('unknown incident -> 404', (await api('/api/admin/incidents/999999', { token: superToken })).status === 404);

// Alerts -> incidents (manual, from stored state)
const alerts = (await api('/api/admin/network/alerts', { token: superToken })).json.data;
check('alerts carry device ids and a kind', alerts.length > 0 && alerts.every((a) => a.kind && a.deviceId), JSON.stringify(alerts.map((a) => [a.kind, a.deviceId])));
check('the offline device raises a critical status alert', alerts.some((a) => a.kind === 'status' && a.severity === 'critical' && a.deviceId === offlineDevice.id));
const fromAlert = alerts.find((a) => a.kind === 'status');
const alertInc = await api('/api/admin/incidents', { method: 'POST', token: superToken, body: { title: fromAlert.title, description: fromAlert.detail, deviceId: fromAlert.deviceId, location: fromAlert.location ?? '', severity: fromAlert.severity, source: 'alert' } });
const alertIncDetail = (await api(`/api/admin/incidents/${alertInc.json.data.id}`, { token: superToken })).json.data;
check('incident can be raised from an alert and is marked as alert-sourced in its timeline', alertInc.status === 201 && /monitoring alert/.test(alertIncDetail.events[0].note), alertIncDetail.events[0]?.note);

// Exports
const devCsv = await api('/api/admin/reports/export?report=devices', { token: superToken });
check('devices export is a CSV of device rows (not the summary report)', devCsv.status === 200 && devCsv.text.startsWith('"Hostname","Device"') && devCsv.text.includes(offlineDevice.hostname) && devCsv.text.includes('"VLAN"'), devCsv.text.slice(0, 80));
const incCsv = await api('/api/admin/reports/export?report=incidents', { token: superToken });
check('incidents export is a CSV of incident rows with resolution notes', incCsv.status === 200 && incCsv.text.startsWith('"Code"') && incCsv.text.includes('Power cable reseated'), incCsv.text.slice(0, 80));
check('students cannot export devices (403)', (await api('/api/admin/reports/export?report=devices', { token: studentToken })).status === 403);
check('org-scoped admins cannot export incidents (403)', (await api('/api/admin/reports/export?report=incidents', { token: scopedAdminToken })).status === 403);
// Incident endpoints (and therefore the incident_events timeline behind them) are super-admin only.
check('students cannot list incidents (403)', (await api('/api/admin/incidents', { token: studentToken })).status === 403);
check('org-scoped admins cannot list incidents (403)', (await api('/api/admin/incidents', { token: scopedAdminToken })).status === 403);
check('org-scoped admins cannot read an incident timeline (403)', (await api('/api/admin/incidents/1', { token: scopedAdminToken })).status === 403);
check('org-scoped admins cannot create incidents (403)', (await api('/api/admin/incidents', { method: 'POST', token: scopedAdminToken, body: { title: 'Nope', severity: 'low' } })).status === 403);
check('students cannot acknowledge incidents (403)', (await api('/api/admin/incidents/1/status', { method: 'PATCH', token: studentToken, body: { status: 'acknowledged' } })).status === 403);

/* -------------------------------------------------------------------------- */
section('7. User management: temporary passwords, forced change, sorting, created date');
const tempUser = { firstName: 'Temp', lastName: `User ${unique.slice(-4)}`, email: `temp.${unique}@cics.edu.ph`, password: 'Temp#Pass2026!', role: 'student', status: 'active' };
const created = await api('/api/admin/users', { method: 'POST', token: superToken, body: tempUser });
check('admin creates a user (201)', created.status === 201, created.text.slice(0, 120));
const firstLogin = await api('/api/auth/login', { method: 'POST', body: { identifier: tempUser.email, password: tempUser.password, expectedRole: 'student' } });
check('first login succeeds and flags mustChangePassword', firstLogin.status === 200 && firstLogin.json.data.user.mustChangePassword === true, JSON.stringify(firstLogin.json?.data?.user));
const meBefore = (await api('/api/auth/me', { token: firstLogin.json.data.token })).json.data;
check('/auth/me reports the temporary-password flag', meBefore.mustChangePassword === true);
const wrongCurrent = await api('/api/auth/change-password', { method: 'POST', token: firstLogin.json.data.token, body: { currentPassword: 'wrong-password', newPassword: 'Another#Pass2026' } });
check('change-password rejects a wrong current password (422)', wrongCurrent.status === 422, String(wrongCurrent.status));
const changed = await api('/api/auth/change-password', { method: 'POST', token: firstLogin.json.data.token, body: { currentPassword: tempUser.password, newPassword: 'Another#Pass2026' } });
check('change-password accepts the temporary password (200)', changed.status === 200, changed.text.slice(0, 120));
const secondLogin = await api('/api/auth/login', { method: 'POST', body: { identifier: tempUser.email, password: 'Another#Pass2026', expectedRole: 'student' } });
check('after the change the flag is cleared', secondLogin.status === 200 && secondLogin.json.data.user.mustChangePassword === false);
check('the old temporary password no longer works', (await api('/api/auth/login', { method: 'POST', body: { identifier: tempUser.email, password: tempUser.password, expectedRole: 'student' } })).status === 401);
// Admin reset re-arms the flag.
const tempUserId = created.json.data.id ?? (await api(`/api/admin/users?q=${encodeURIComponent(tempUser.email)}`, { token: superToken })).json.data.items[0].id;
await api(`/api/admin/users/${tempUserId}/reset-password`, { method: 'POST', token: superToken, body: { newPassword: 'Reset#Pass2026!' } });
const afterReset = await api('/api/auth/login', { method: 'POST', body: { identifier: tempUser.email, password: 'Reset#Pass2026!', expectedRole: 'student' } });
check('an administrator reset re-arms mustChangePassword', afterReset.status === 200 && afterReset.json.data.user.mustChangePassword === true);
await api('/api/auth/change-password', { method: 'POST', token: afterReset.json.data.token, body: { currentPassword: 'Reset#Pass2026!', newPassword: 'Final#Pass2026' } });

const byCreated = (await api('/api/admin/users?limit=100&sort=created&dir=desc', { token: superToken })).json.data;
const createdDesc = byCreated.items.map((u) => u.createdAt);
check('users carry createdAt and sort newest-first by creation (second precision)',
  byCreated.items.length > 5 && byCreated.items.every((u) => u.createdAt)
  && createdDesc.every((d, i) => i === 0 || createdDesc[i - 1] >= d)
  && byCreated.items.slice(0, 3).some((u) => u.email === tempUser.email),
  JSON.stringify(byCreated.items.slice(0, 3).map((u) => [u.email, u.createdAt])));
const byName = (await api('/api/admin/users?limit=100&sort=name&dir=asc', { token: superToken })).json.data;
const names = byName.items.map((u) => u.fullName.toLowerCase());
check('users sort alphabetically by name', JSON.stringify(names) === JSON.stringify([...names].sort()), names.slice(0, 4).join(', '));
const supers = (await api('/api/admin/users?role=super_admin&limit=50', { token: superToken })).json.data;
check('role filter can list super admins only', supers.items.length >= 1 && supers.items.every((u) => u.role === 'super_admin'));
check('invalid sort falls back to id ordering without error', (await api('/api/admin/users?sort=evil;drop&limit=5', { token: superToken })).status === 200);
check('the users table shows the temporary-password flag for reset accounts', (await api(`/api/admin/users?q=${encodeURIComponent('temp.')}&limit=50`, { token: superToken })).json.data.items.some((u) => u.email === tempUser.email && u.mustChangePassword === false));

/* -------------------------------------------------------------------------- */
section('8. Activity log (audit trail) and upload limit');
const logs = (await api('/api/admin/activity-logs?limit=100', { token: superToken })).json;
check('administrative actions are recorded', logs.data.length >= 10 && logs.meta.total >= 10, `${logs.data.length} rows`);
const actions = new Set(logs.data.map((l) => l.action));
check('recorded actions include users, incidents, VLANs, links, devices and IPs', ['user.create', 'user.reset_password', 'incident.create', 'incident.resolved', 'vlan.create', 'vlan.delete', 'link.create', 'link.delete', 'device.create', 'device.delete', 'ip.update', 'ip.delete'].every((a) => actions.has(a)), JSON.stringify([...actions]));
check('entries name the acting administrator', logs.data.every((l) => l.actor || l.actorEmail) && logs.data.some((l) => l.actorEmail === setupEmail), JSON.stringify([...new Set(logs.data.map((l) => l.actor))]));
check('entries never contain password material', !logs.data.some((l) => /pass|hash|token/i.test(JSON.stringify(l.meta))));
const filtered = (await api('/api/admin/activity-logs?action=incident.create&limit=50', { token: superToken })).json;
check('filtering by action returns only that action', filtered.data.length >= 2 && filtered.data.every((l) => l.action === 'incident.create'));
check('org admins cannot read the activity log (403)', (await api('/api/admin/activity-logs', { token: scopedAdminToken })).status === 403);
check('students cannot read the activity log (403)', (await api('/api/admin/activity-logs', { token: studentToken })).status === 403);
const storage = (await api('/api/admin/product-images/limits', { token: superToken })).json?.data;
check('upload limit is advertised as 4.5 MB (Vercel body limit)', storage && Math.round(storage.maxBytes / 1024 / 1024 * 10) / 10 === 4.5, JSON.stringify(storage));

} // end network/users/activity block

    console.log(`\nRESULT: ${passed} passed, ${failed} failed`);
    process.exitCode = failed ? 1 : 0;
  } catch (error) {
    console.error('Test run crashed:', error);
    process.exitCode = 1;
  } finally {
    if (server) await server.stop();
    rmSync(scratchDir, { recursive: true, force: true });
  }
}

main();
