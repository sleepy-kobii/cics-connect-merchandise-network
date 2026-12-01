#!/usr/bin/env node
/**
 * Regression suite for the final-production fixes.
 *
 * Runs against a live server like api.test.js (BASE_URL), on a SEEDED database.
 * It registers its own student so it does not depend on — or disturb — other
 * suites' accounts, and every section asserts a behaviour that was broken or
 * missing before this release.
 *
 *   BASE_URL=http://localhost:3000 node tests/regression.test.js
 */
const BASE = process.env.BASE_URL || 'http://localhost:3000';
const PASSWORD = 'CicsConnect2024!';
const unique = Date.now().toString().slice(-6);

let passed = 0, failed = 0;
const check = (name, cond, detail = '') => {
  if (cond) { passed++; console.log(`  PASS  ${name}`); }
  else { failed++; console.log(`  FAIL  ${name} ${detail}`); }
};
const section = (t) => console.log(`\n${t}`);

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

const superToken = await login('ana.delacruz@cics.edu.ph', 'super_admin');
const scopedAdminToken = await login('marco.alvarez@cics.edu.ph', 'admin'); // INTESS-scoped

// A dedicated student keeps this suite independent of the others.
const student = { firstName: 'Reg', lastName: 'Ression', studentId: `2099-${unique}`, email: `regression.${unique}@cics.edu.ph`, password: PASSWORD };
const signup = await api('/api/auth/register', { method: 'POST', body: student });
check('student registered for the suite', signup.status === 201, String(signup.status));
const studentToken = await login(student.email, 'student');

/* -------------------------------------------------------------------------- */
section('1. Mixed-organization checkout -> one order per organization, atomically');

const prods = (await api('/api/products?limit=100')).json.data;
const byOrg = new Map();
for (const p of prods) if (!byOrg.has(p.organization.code)) byOrg.set(p.organization.code, p);
const orgCodes = [...byOrg.keys()];
check('seeded catalogue spans several organizations', orgCodes.length >= 2, orgCodes.join(','));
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

console.log(`\nRESULT: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
