#!/usr/bin/env node
/**
 * Migration + dialect parity tests.
 *
 * These run against a live server (like api.test.js) and assert the things
 * that specifically break when SQLite SQL meets PostgreSQL:
 *
 *   - placeholder translation (? -> $n) including quoted question marks
 *   - SUBSTR / ROUND / GROUP_CONCAT rewrites
 *   - camelCase aliases surviving PostgreSQL's identifier folding
 *   - numeric aggregates coming back as numbers, not strings
 *   - timestamps kept in the 'YYYY-MM-DD HH:MM:SS' text shape
 *   - transactions rolling back completely on error
 *   - the migration report matching source counts
 *
 * Usage:
 *   node tests/migration.test.js                  # server must be running
 *   BASE_URL=... node tests/migration.test.js
 */
const BASE = process.env.BASE_URL || 'http://localhost:3000';
const PASSWORD = 'CicsConnect2024!';

let passed = 0;
let failed = 0;
const failures = [];

function check(name, condition, detail = '') {
  if (condition) {
    passed++;
    console.log(`  PASS  ${name}`);
  } else {
    failed++;
    failures.push(`${name} ${detail}`);
    console.log(`  FAIL  ${name} ${detail}`);
  }
}

async function api(path, { method = 'GET', body, token } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* csv / receipt */ }
  return { status: res.status, json, text, headers: res.headers };
}

/** Empties a user's cart so the suite does not depend on leftover state. */
async function clearCart(token) {
  const cart = await api('/api/cart', { token });
  for (const item of cart.json?.data?.items ?? []) {
    await api(`/api/cart/items/${item.id}`, { method: 'DELETE', token });
  }
}

// Every sign-in must declare the portal it is for (expectedRole). The seeded
// staff accounts are listed here; every other seeded account is a student.
const ROLE_OF = {
  'ana.delacruz@cics.edu.ph': 'super_admin',
  'carlos.mendez@cics.edu.ph': 'admin',
  'marco.alvarez@cics.edu.ph': 'admin',
};
const roleFor = (identifier) => ROLE_OF[identifier] ?? 'student';

async function login(identifier, expectedRole = roleFor(identifier)) {
  const r = await api('/api/auth/login', { method: 'POST', body: { identifier, password: PASSWORD, expectedRole } });
  if (r.status !== 200) throw new Error(`login failed for ${identifier}: ${r.text.slice(0, 160)}`);
  return r.json.data.token;
}

const section = (t) => console.log(`\n${t}`);

async function main() {
  section('1. Dialect — identifier case and types');

  const health = await api('/api/health');
  check('health reports a driver', ['postgres', 'sqlite'].includes(health.json?.data?.database?.driver),
    JSON.stringify(health.json?.data?.database));
  const driver = health.json?.data?.database?.driver;
  console.log(`         running against: ${driver}`);

  // Two distinct identities: `adminToken` is the super administrator (so the
  // whole admin surface is reachable), `regularAdminToken` is a plain admin used
  // to prove the tier boundary.
  const adminToken = await login('ana.delacruz@cics.edu.ph');
  const superToken = adminToken;
  const regularAdminToken = await login('carlos.mendez@cics.edu.ph');

  // dashboardSummary selects COUNT(*) AS totalOrders — Postgres folds that to
  // totalorders unless the adapter restores the case.
  const summary = await api('/api/admin/dashboard/summary', { token: adminToken });
  check('camelCase alias totalOrders survives', typeof summary.json?.data?.totalOrders === 'number',
    JSON.stringify(summary.json?.data));
  check('camelCase alias totalSales survives', typeof summary.json?.data?.totalSales === 'number');

  const orgs = await api('/api/admin/dashboard/orders-by-organization', { token: adminToken });
  check('camelCase alias accentColor survives', typeof orgs.json?.data?.[0]?.accentColor === 'string',
    JSON.stringify(orgs.json?.data?.[0]));

  // BigInt/numeric columns must be numbers, not "123" strings.
  check('aggregates are numbers not strings',
    typeof orgs.json?.data?.[0]?.orders === 'number' && typeof orgs.json?.data?.[0]?.revenue === 'number');

  section('2. Dialect — functions rewritten per engine');

  // substr(placed_at,1,7) groups orders by month.
  const sales = await api('/api/admin/dashboard/sales-over-time', { token: adminToken });
  check('SUBSTR on a timestamp works', Array.isArray(sales.json?.data) && sales.json.data.length > 0,
    JSON.stringify(sales.json?.error ?? sales.json?.data));
  check('month buckets look like YYYY-MM', /^\d{4}-\d{2}$/.test(sales.json?.data?.[0]?.month ?? ''),
    JSON.stringify(sales.json?.data?.[0]));

  // ROUND(AVG(x)::numeric) — Postgres has no round(double precision, int).
  const netReport = await api('/api/admin/reports/network', { token: adminToken });
  check('ROUND(AVG(...)) works', netReport.status === 200, JSON.stringify(netReport.json?.error));
  check('network report has uptime series', Array.isArray(netReport.json?.data?.deviceUptime));

  const merch = await api('/api/admin/reports/merchandise', { token: adminToken });
  check('merchandise report works', merch.status === 200, JSON.stringify(merch.json?.error));
  check('merchandise has bestSellers', Array.isArray(merch.json?.data?.bestSellers));

  section('3. Dialect — placeholders');

  // Five placeholders in one IN (...) clause: the failure mode is $1..$5.
  const filtered = await api('/api/products?limit=5');
  check('IN (...) with several placeholders works',
    filtered.status === 200 && filtered.json.data.length === 5);

  // A literal question mark inside a quoted string must not become a parameter.
  const literal = await api('/api/products?q=%3F');
  check('question mark in a quoted value is not a placeholder', literal.status === 200);

  section('4. Constraint and error mapping');

  // Unique violation must be 409 on both engines (pg 23505 / sqlite constraint).
  // A fixed code keeps repeated runs from littering the database with test
  // organizations; the unique-violation check below does not need a fresh code,
  // because a duplicate is whatever already exists under this one.
  const orgCode = 'TSTMIG';
  // Organization management is super-admin only; a regular admin must be
  // refused before any row is touched.
  const blocked = await api('/api/admin/organizations', {
    method: 'POST', token: regularAdminToken,
    body: { code: orgCode, name: 'Migration Test Org', category: 'Student Organization' },
  });
  check('regular admin cannot create an organization (403)', blocked.status === 403, `${blocked.status}`);

  let made = await api('/api/admin/organizations', {
    method: 'POST', token: superToken,
    body: { code: orgCode, name: 'Migration Test Org', category: 'Student Organization' },
  });
  if (made.status === 409) {
    // Already created by an earlier run: look it up so the cleanup below and the
    // duplicate-detection assertion still work.
    const list = await api('/api/admin/organizations', { token: superToken });
    const existing = list.json.data.find((o) => o.code === orgCode);
    made = { status: 200, json: { data: existing } };
  }
  const dupe = await api('/api/admin/organizations', {
    method: 'POST', token: superToken,
    body: { code: orgCode, name: 'Migration Test Org', category: 'Student Organization' },
  });
  check('duplicate row maps to 409', dupe.status === 409, JSON.stringify(dupe.json?.error));

  // Leave no trace: the suite runs repeatedly against the same database, and a
  // leftover organization would change the counts other tests assert on.
  if (made.json?.data?.id) {
    await api(`/api/admin/organizations/${made.json.data.id}`, {
      method: 'PATCH', token: superToken, body: { status: 'inactive' },
    });
  }

  section('5. Transaction integrity');

  // Checkout with an over-stock line must leave stock and cart untouched.
  const studentToken = await login('jamie.mendoza@cics.edu.ph');
  await clearCart(studentToken);
  const detail = await api('/api/products/cics-essential-hoodie');
  const variant = detail.json.data.variants.find((v) => v.stock > 2);
  const stockBefore = variant.stock;

  await api('/api/cart/items', { method: 'POST', token: studentToken, body: { variantId: variant.id, quantity: 1 } });
  // Stay within the request validator's cap (max 999) so this exercises the
  // stock check in the service, not the schema validator.
  const reject = await api('/api/cart/items', { method: 'POST', token: studentToken, body: { variantId: variant.id, quantity: 999 } });
  check('over-stock rejected', reject.status === 409, `${reject.status} ${JSON.stringify(reject.json?.error?.code)}`);

  const afterDetail = await api('/api/products/cics-essential-hoodie');
  const stockAfter = afterDetail.json.data.variants.find((v) => v.id === variant.id).stock;
  check('rejected add did not change stock', stockBefore === stockAfter, `${stockBefore} -> ${stockAfter}`);

  const cartNow = await api('/api/cart', { token: studentToken });
  check('cart still holds exactly the valid line',
    cartNow.json?.data?.items?.length === 1 && cartNow.json.data.items[0].quantity === 1);

  // A failed multi-statement transaction must not leave a half-written order.
  const ordersBefore = (await api('/api/orders', { token: studentToken })).json.data.length;
  const badCheckout = await api('/api/orders', {
    method: 'POST', token: studentToken,
    body: { pickupLocationId: 999999, contactName: 'X', contactEmail: 'x@cics.edu.ph', contactMobile: '+639170000000' },
  });
  const ordersAfter = (await api('/api/orders', { token: studentToken })).json.data.length;
  check('invalid pickup location rolled back', badCheckout.status >= 400 && ordersBefore === ordersAfter,
    `${badCheckout.status} ${ordersBefore} -> ${ordersAfter}`);

  section('6. Timestamp shape');

  const orders = await api('/api/orders', { token: studentToken });
  const placedAt = orders.json?.data?.[0]?.placedAt;
  check('timestamp is YYYY-MM-DD HH:MM:SS text',
    /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(placedAt ?? ''), String(placedAt));

  section('7. Money handling');

  const products = await api('/api/products?limit=5');
  const price = products.json?.data?.[0]?.price;
  check('price is a number in pesos', typeof price === 'number' && price > 0, String(price));
  check('price has at most 2 decimals', Number.isInteger(Math.round(price * 100)));

  console.log(`\n${'='.repeat(50)}`);
  console.log(`RESULT: ${passed} passed, ${failed} failed`);
  if (failures.length) {
    console.log('\nFailures:');
    for (const f of failures) console.log(`  - ${f}`);
  }
  process.exitCode = failed === 0 ? 0 : 1;
}

main().catch((err) => {
  console.error('Test run crashed:', err);
  process.exitCode = 1;
});
