#!/usr/bin/env node
/**
 * PostgreSQL integration test.
 *
 * SQLite serialises writers, so it can hide races that PostgreSQL exposes:
 * two concurrent checkouts once computed the same order code and one of them
 * failed with a misleading "That record already exists". This suite pins the
 * behaviour that SQLite cannot demonstrate.
 *
 * Skipped unless a PostgreSQL server is reachable. Point it at a scratch
 * database — the suite writes to it:
 *
 *   DATABASE_URL=postgresql://postgres@127.0.0.1:5433/cics_test?sslmode=disable \
 *     node tests/postgres.test.js
 *
 * Never point this at a production database.
 */
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import pg from 'pg';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DB_URL = process.env.DATABASE_URL || '';
const PORT = Number(process.env.PG_TEST_PORT || 4961);
const BASE = `http://localhost:${PORT}`;
const PASSWORD = 'CicsConnect2024!';

let passed = 0;
let failed = 0;
const check = (name, cond, detail = '') => {
  if (cond) { passed++; console.log(`  PASS  ${name}`); }
  else { failed++; console.log(`  FAIL  ${name} ${detail}`); }
};

if (!DB_URL.startsWith('postgres')) {
  console.log('\nSKIP: no PostgreSQL DATABASE_URL set.');
  console.log('This suite requires a real PostgreSQL server; SQLite cannot show these races.');
  process.exit(0);
}

const pool = new pg.Pool({ connectionString: DB_URL, max: 4 });
const q = async (sql, params = []) => (await pool.query(sql, params)).rows;

// Every sign-in must declare the portal it is for (expectedRole). The seeded
// staff accounts are listed here; every other seeded account is a student.
const ROLE_OF = {
  'ana.delacruz@cics.edu.ph': 'super_admin',
  'carlos.mendez@cics.edu.ph': 'admin',
  'marco.alvarez@cics.edu.ph': 'admin',
};
const roleFor = (identifier) => ROLE_OF[identifier] ?? 'student';

async function login(identifier) {
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identifier, password: PASSWORD, expectedRole: roleFor(identifier) }),
  });
  const json = await res.json();
  if (!json.success) throw new Error(`login failed for ${identifier}: ${JSON.stringify(json.error)}`);
  return json.data.token;
}

async function addToCart(token, variantId, quantity) {
  return fetch(`${BASE}/api/cart/items`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ variantId, quantity }),
  });
}

// Resolve an active pickup location instead of assuming id 1 — identity
// sequences survive a re-seed, so a hard-coded id is not stable.
let pickupLocationId = null;
async function resolvePickupLocation() {
  if (pickupLocationId) return pickupLocationId;
  const rows = await q("SELECT id FROM pickup_locations WHERE status = 'active' ORDER BY id LIMIT 1");
  pickupLocationId = rows[0]?.id ?? null;
  return pickupLocationId;
}

async function checkout(token, label) {
  const locationId = await resolvePickupLocation();
  const res = await fetch(`${BASE}/api/orders`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({
      pickupLocationId: locationId,
      contactName: label,
      contactEmail: `${label.toLowerCase()}@cics.edu.ph`,
      contactMobile: '09171234567',
    }),
  });
  return { status: res.status, json: await res.json().catch(() => null) };
}

async function waitForServer(timeoutMs = 30000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const res = await fetch(`${BASE}/api/health`);
      if (res.ok) return true;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  return false;
}

const main = async () => {
  console.log(`\nPostgreSQL integration test → ${BASE}`);

  // 1) The driver really is PostgreSQL, not a SQLite fallback.
  const health = await (await fetch(`${BASE}/api/health`)).json();
  check('server reports the postgres driver', health.data?.database?.driver === 'postgres',
    JSON.stringify(health.data?.database));

  // 2) Schema initialised by the app itself.
  const tables = await q(`SELECT table_name FROM information_schema.tables
                          WHERE table_schema='public' ORDER BY table_name`);
  const names = tables.map((t) => t.table_name);
  for (const t of ['users', 'orders', 'order_items', 'products', 'product_variants', 'cart_items', 'notifications']) {
    check(`schema has ${t}`, names.includes(t));
  }

  const tokens = {
    jamie: await login('jamie.mendoza@cics.edu.ph'),
    bianca: await login('bianca.reyes@cics.edu.ph'),
  };
  // A variant that exists in the seeded catalogue and can be restocked freely.
  const [variant] = await q(`SELECT v.id FROM product_variants v
                             JOIN products p ON p.id = v.product_id
                             WHERE p.slug = 'cics-essential-hoodie'
                             ORDER BY v.id LIMIT 1`);
  const variantId = variant.id;

  // 3) Concurrent checkouts with ample stock must BOTH succeed with distinct
  //    codes. Before the retry fix, one aborted with a unique violation.
  await q('UPDATE product_variants SET stock_qty = 50 WHERE id = $1', [variantId]);
  await q('DELETE FROM cart_items');
  await addToCart(tokens.jamie, variantId, 1);
  await addToCart(tokens.bianca, variantId, 1);
  const [a, b] = await Promise.all([checkout(tokens.jamie, 'Alpha'), checkout(tokens.bianca, 'Beta')]);
  check('both concurrent checkouts succeed', a.status === 201 && b.status === 201, `${a.status}/${b.status}`);
  const codes = [a.json?.data?.orderCode, b.json?.data?.orderCode].filter(Boolean);
  check('concurrent checkouts get distinct order codes', codes.length === 2 && codes[0] !== codes[1], codes.join(','));

  const dupes = await q('SELECT order_code FROM orders GROUP BY order_code HAVING COUNT(*) > 1');
  check('no duplicate order codes in the table', dupes.length === 0, JSON.stringify(dupes));

  // 4) The genuine stock race must still be rejected, and with a stock message
  //    rather than a raw unique-violation.
  await q('UPDATE product_variants SET stock_qty = 3 WHERE id = $1', [variantId]);
  await q('DELETE FROM cart_items');
  await addToCart(tokens.jamie, variantId, 3);
  await addToCart(tokens.bianca, variantId, 3);
  const [c, d] = await Promise.all([checkout(tokens.jamie, 'Gamma'), checkout(tokens.bianca, 'Delta')]);
  const statuses = [c.status, d.status].sort();
  check('stock race yields exactly one success and one rejection', statuses[0] === 201 && statuses[1] === 409, statuses.join('/'));
  const loser = c.status === 409 ? c.json : d.json;
  check('loser is told about stock, not about a duplicate record',
    /stock/i.test(loser?.error?.message ?? ''), loser?.error?.message ?? '');

  const [stock] = await q('SELECT stock_qty FROM product_variants WHERE id = $1', [variantId]);
  check('stock never goes negative', Number(stock.stock_qty) >= 0, String(stock.stock_qty));

  // 5) A checkout that fails mid-transaction must roll back completely: stock
  //    restored, cart intact, no half-written order.
  //
  //    Stock is dropped to 0 *after* the item is in the cart, because the cart
  //    itself refuses to hold more than is available — adding first is the only
  //    way to reach the checkout-time stock guard.
  await q('DELETE FROM cart_items');
  await q('UPDATE product_variants SET stock_qty = 5 WHERE id = $1', [variantId]);
  const addRes = await addToCart(tokens.jamie, variantId, 2);
  check('item enters the cart while stock is available', addRes.status < 300, String(addRes.status));

  const ordersBefore = (await q('SELECT COUNT(*)::int AS n FROM orders'))[0].n;
  await q('UPDATE product_variants SET stock_qty = 0 WHERE id = $1', [variantId]);

  const failedCheckout = await checkout(tokens.jamie, 'Epsilon');
  check('checkout is refused once stock runs out underneath the cart',
    failedCheckout.status === 409, String(failedCheckout.status));

  const cartAfter = await q(
    'SELECT COUNT(*)::int AS n FROM cart_items ci JOIN users u ON u.id = ci.user_id WHERE u.email = $1',
    ['jamie.mendoza@cics.edu.ph'],
  );
  check('a refused checkout does not empty the cart', cartAfter[0].n === 1, String(cartAfter[0].n));

  const ordersAfter = (await q('SELECT COUNT(*)::int AS n FROM orders'))[0].n;
  check('a refused checkout writes no order row', ordersBefore === ordersAfter,
    `${ordersBefore} -> ${ordersAfter}`);

  const [stockNow] = await q('SELECT stock_qty FROM product_variants WHERE id = $1', [variantId]);
  check('a refused checkout does not decrement stock', Number(stockNow.stock_qty) === 0,
    String(stockNow.stock_qty));

  console.log(`\nRESULT: ${passed} passed, ${failed} failed`);
  await pool.end();
  process.exit(failed ? 1 : 0);
};

// Start the app against PostgreSQL, run, then stop it.
const child = spawn(process.execPath, ['server/index.js'], {
  cwd: ROOT,
  env: { ...process.env, DATABASE_URL: DB_URL, PORT: String(PORT), NODE_ENV: 'development', DISABLE_RATE_LIMIT: '1' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let log = '';
child.stdout.on('data', (c) => { log += c; });
child.stderr.on('data', (c) => { log += c; });

const shutdown = () => { try { child.kill('SIGTERM'); } catch { /* already gone */ } };
process.on('exit', shutdown);

if (!(await waitForServer())) {
  console.error('server did not start against PostgreSQL:\n', log.slice(-800));
  shutdown();
  process.exit(1);
}

main().catch(async (err) => {
  console.error('Test run crashed:', err.message);
  console.error(log.slice(-600));
  shutdown();
  process.exit(1);
});
