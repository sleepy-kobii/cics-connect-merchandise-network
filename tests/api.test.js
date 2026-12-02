#!/usr/bin/env node
/**
 * End-to-end API test. Exercises the real HTTP surface against a running
 * server (default http://localhost:3000). Run with the server up:
 *   node tests/api.test.js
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
  try { json = JSON.parse(text); } catch { /* non-JSON (csv/receipt) */ }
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
  if (r.status !== 200) throw new Error(`login failed for ${identifier}: ${r.text.slice(0, 120)}`);
  return r.json.data.token;
}

const section = (title) => console.log(`\n${title}`);

async function main() {
  section('1. Public catalog');
  const products = await api('/api/products?limit=5');
  check('GET /api/products 200', products.status === 200);
  check('returns 5 items', products.json?.data?.length === 5);
  check('meta.total > 5', products.json?.meta?.total > 5);

  const filtered = await api('/api/products?org=JPCS');
  check('org filter returns only JPCS',
    filtered.json?.data?.every((p) => p.organization.code === 'JPCS'));

  const search = await api('/api/products?q=hoodie');
  // Search must ignore case on BOTH dialects (PostgreSQL LIKE is case-sensitive;
  // the services use ILIKE and the SQLite shim maps it back to LIKE).
  const upper = await api('/api/products?q=HOODIE');
  const mixed = await api('/api/products?q=HoOdIe');
  check('catalog search ignores case (uppercase query)', upper.status === 200 && upper.json?.data?.length === search.json?.data?.length && search.json.data.length > 0, `${search.json?.data?.length} vs ${upper.json?.data?.length}`);
  check('catalog search ignores case (mixed-case query)', mixed.json?.data?.length === search.json?.data?.length);
  check('search finds the hoodie',
    search.json?.data?.some((p) => /hoodie/i.test(p.name)));

  const cats = await api('/api/products/categories');
  check('categories list non-empty', cats.json?.data?.length > 0);

  const detail = await api('/api/products/cics-essential-hoodie');
  check('product detail 200', detail.status === 200);
  check('detail has variants', detail.json?.data?.variants?.length > 0);

  const related = await api('/api/products/cics-essential-hoodie/related');
  check('related products returned', related.json?.data?.length > 0);

  const missing = await api('/api/products/does-not-exist');
  check('unknown product returns 404', missing.status === 404);

  section('2. Authentication');
  const badLogin = await api('/api/auth/login', { method: 'POST', body: { identifier: 'jamie.mendoza@cics.edu.ph', password: 'wrong', expectedRole: 'student' } });
  check('wrong password returns 401', badLogin.status === 401);

  const suspended = await api('/api/auth/login', { method: 'POST', body: { identifier: 'ferdinand.cruz@cics.edu.ph', password: PASSWORD, expectedRole: 'student' } });
  check('suspended account blocked (403)', suspended.status === 403);

  const studentToken = await login('jamie.mendoza@cics.edu.ph');
  check('student login returns token', Boolean(studentToken));

  // Portal separation (server-enforced): the selected login type must match the
  // account's role, and a direct API call cannot skip the check by omitting it.
  const wrongPortal1 = await api('/api/auth/login', { method: 'POST', body: { identifier: 'ana.delacruz@cics.edu.ph', password: PASSWORD, expectedRole: 'student' } });
  check('superadmin via Student portal rejected (403 ROLE_MISMATCH)', wrongPortal1.status === 403 && wrongPortal1.json?.error?.code === 'ROLE_MISMATCH', `${wrongPortal1.status} ${wrongPortal1.json?.error?.code}`);
  check('role mismatch issues no token', wrongPortal1.json?.data?.token === undefined);
  const wrongPortal2 = await api('/api/auth/login', { method: 'POST', body: { identifier: 'jamie.mendoza@cics.edu.ph', password: PASSWORD, expectedRole: 'admin' } });
  check('student via Admin portal rejected (403 ROLE_MISMATCH)', wrongPortal2.status === 403 && wrongPortal2.json?.error?.code === 'ROLE_MISMATCH', String(wrongPortal2.status));
  const wrongPortal3 = await api('/api/auth/login', { method: 'POST', body: { identifier: 'carlos.mendez@cics.edu.ph', password: PASSWORD, expectedRole: 'super_admin' } });
  check('admin via Superadmin portal rejected (403 ROLE_MISMATCH)', wrongPortal3.status === 403 && wrongPortal3.json?.error?.code === 'ROLE_MISMATCH', String(wrongPortal3.status));
  const noPortal = await api('/api/auth/login', { method: 'POST', body: { identifier: 'jamie.mendoza@cics.edu.ph', password: PASSWORD } });
  check('login without expectedRole rejected (422) — no API bypass', noPortal.status === 422 && Boolean(noPortal.json?.error?.fields?.expectedRole), String(noPortal.status));
  const rightPortal = await api('/api/auth/login', { method: 'POST', body: { identifier: 'ana.delacruz@cics.edu.ph', password: PASSWORD, expectedRole: 'super_admin' } });
  check('superadmin via Superadmin portal accepted (200)', rightPortal.status === 200 && rightPortal.json?.data?.user?.role === 'super_admin', String(rightPortal.status));
  // A cart left over from a previous run would make the checkout section fail
  // with a cross-organization conflict, so start from a known-empty cart.
  await clearCart(studentToken);

  // Registers a throwaway account: this checks the student-ID login path
  // without colliding with a real demo account, and keeps the suite repeatable.
  const unique = Date.now().toString().slice(-6);
  const signup = await api('/api/auth/register', {
    method: 'POST',
    body: {
      firstName: 'Test', lastName: 'Student', studentId: `2025-${unique}`,
      email: `test.student.${unique}@cics.edu.ph`, password: PASSWORD,
    },
  });
  check('student self-registration works (201)', signup.status === 201, JSON.stringify(signup.json?.error ?? ''));
  const byStudentId = await api('/api/auth/login', { method: 'POST', body: { identifier: `2025-${unique}`, password: PASSWORD, expectedRole: 'student' } });
  check('login with student ID works', byStudentId.status === 200, JSON.stringify(byStudentId.json?.error ?? ''));

  const me = await api('/api/auth/me', { token: studentToken });
  check('GET /api/auth/me returns role', me.json?.data?.role === 'student', JSON.stringify(me.json?.error ?? me.json?.data?.role));

  const noToken = await api('/api/auth/me');
  check('unauthenticated /me returns 401', noToken.status === 401);

  section('3. Authorization (server-side, not UI-only)');
  const adminAsStudent = await api('/api/admin/dashboard/summary', { token: studentToken });
  check('student blocked from admin API (403)', adminAsStudent.status === 403);

  // --- three-tier role model ---------------------------------------------
  // Network management and account administration are superadmin-only; a
  // regular admin keeps merchandise, orders and reports.
  const superTokenEarly = await login('ana.delacruz@cics.edu.ph');
  const adminTokenEarly = await login('carlos.mendez@cics.edu.ph');

  const studentNet = await api('/api/admin/network/summary', { token: studentToken });
  check('student blocked from network (403)', studentNet.status === 403);

  const adminNet = await api('/api/admin/network/summary', { token: adminTokenEarly });
  check('regular admin blocked from network (403)', adminNet.status === 403);

  const superNet = await api('/api/admin/network/summary', { token: superTokenEarly });
  check('superadmin reaches network (200)', superNet.status === 200);

  const adminDevices = await api('/api/admin/devices', { token: adminTokenEarly });
  check('regular admin blocked from device list (403)', adminDevices.status === 403);

  const adminTopology = await api('/api/admin/network/topology', { token: adminTokenEarly });
  check('regular admin blocked from topology (403)', adminTopology.status === 403);

  const adminUsers = await api('/api/admin/users', { token: adminTokenEarly });
  check('regular admin blocked from user management (403)', adminUsers.status === 403);

  const superUsers = await api('/api/admin/users', { token: superTokenEarly });
  check('superadmin reaches user management (200)', superUsers.status === 200);

  const adminProducts = await api('/api/admin/products', { token: adminTokenEarly });
  check('regular admin keeps merchandise access (200)', adminProducts.status === 200);

  const adminOrdersPeek = await api('/api/admin/orders', { token: adminTokenEarly });
  check('regular admin keeps order access (200)', adminOrdersPeek.status === 200);

  const adminReports = await api('/api/admin/reports/orders', { token: adminTokenEarly });
  check('regular admin keeps reports access (200)', adminReports.status === 200);

  const adminOrgs = await api('/api/admin/organizations', { token: adminTokenEarly });
  check('regular admin blocked from organization management (403)', adminOrgs.status === 403,
    `got ${adminOrgs.status}`);

  const superOrgs = await api('/api/admin/organizations', { token: superTokenEarly });
  check('superadmin reaches organization management (200)', superOrgs.status === 200);

  const adminDeviceStatus = await api('/api/admin/devices/1/status', {
    method: 'POST', token: adminTokenEarly, body: { status: 'maintenance' },
  });
  check('regular admin blocked from changing device status (403)', adminDeviceStatus.status === 403,
    `got ${adminDeviceStatus.status}`);

  // A regular admin must not be able to create a super administrator.
  const escalate = await api('/api/admin/users', {
    method: 'POST', token: adminTokenEarly,
    body: { firstName: 'Eve', lastName: 'Test', email: `eve.${Date.now()}@cics.edu.ph`, password: PASSWORD, role: 'super_admin' },
  });
  // 403, not 422: user management is behind the superadmin guard, so a regular
  // admin never reaches the role validator at all.
  check('admin cannot create a super_admin (403)', escalate.status === 403,
    JSON.stringify(escalate.json?.error?.code));

  // Organization-scoped admin is confined to its own catalogue.
  const orgAdminToken = await login('marco.alvarez@cics.edu.ph'); // INTESS-scoped
  const jpcsProduct = (await api('/api/products?org=JPCS&limit=1')).json.data[0];
  const crossOrg = await api(`/api/admin/products/${jpcsProduct.id}`, {
    method: 'PATCH', token: orgAdminToken, body: { category: 'Hijacked' },
  });
  check('org-scoped admin cannot edit another org product (403)', crossOrg.status === 403);

  const ownProduct = (await api('/api/products?org=INTESS&limit=1')).json.data[0];
  const ownEdit = await api(`/api/admin/products/${ownProduct.id}`, {
    method: 'PATCH', token: orgAdminToken, body: { category: ownProduct.category },
  });
  check('org-scoped admin can edit its own product (200)', ownEdit.status === 200);

  section('4. Student home');
  const home = await api('/api/home', { token: studentToken });
  check('home 200', home.status === 200);
  check('home has greeting', typeof home.json?.data?.firstName === 'string');
  check('home has featured products', (home.json?.data?.featured?.length ?? 0) > 0);
  check('home has status summary', typeof home.json?.data?.summary?.processing === 'number');

  const notifications = await api('/api/notifications', { token: studentToken });
  check('notifications 200', notifications.status === 200);

  section('5. Cart + checkout transaction');
  // Repeating the suite consumes stock, so top the hoodie back up before the
  // checkout section. This keeps the suite idempotent instead of eventually
  // failing on an empty shelf.
  const adminForRestock = await login('ana.delacruz@cics.edu.ph');
  for (const v of detail.json.data.variants) {
    if (v.stock < 6) {
      await api(`/api/admin/variants/${v.id}`, { method: 'PATCH', token: adminForRestock, body: { stock: 25 } });
    }
  }
  const rested = await api('/api/products/cics-essential-hoodie');
  const hoodieVariant = rested.json.data.variants
    .slice()
    .sort((a, b) => b.stock - a.stock)
    .find((v) => v.stock >= 3);
  check('a sellable hoodie variant exists', Boolean(hoodieVariant), 'all variants low on stock');
  const detailAfterRestock = { json: rested };
  const stockBefore = hoodieVariant.stock;
  const unitPrice = detail.json.data.price;

  const add = await api('/api/cart/items', { method: 'POST', token: studentToken, body: { variantId: hoodieVariant.id, quantity: 2 } });
  check('add to cart 200', add.status === 200);
  check('cart subtotal correct', add.json?.data?.subtotal === unitPrice * 2,
    `expected=${unitPrice * 2} got=${add.json?.data?.subtotal}`);

  const overStock = await api('/api/cart/items', { method: 'POST', token: studentToken, body: { variantId: hoodieVariant.id, quantity: 99 } });
  check('over-stock add rejected (409)', overStock.status === 409);

  const badQty = await api('/api/cart/items', { method: 'POST', token: studentToken, body: { variantId: hoodieVariant.id, quantity: 0 } });
  check('zero quantity rejected (422)', badQty.status === 422);

  const cart = await api('/api/cart', { token: studentToken });
  const cartItem = cart.json.data.items[0];
  const updated = await api(`/api/cart/items/${cartItem.id}`, { method: 'PATCH', token: studentToken, body: { quantity: 1 } });
  check('update quantity works', updated.json?.data?.items?.[0]?.quantity === 1);

  const locations = await api('/api/pickup-locations');
  check('pickup locations available', locations.json?.data?.length > 0);

  const placeOrder = await api('/api/orders', {
    method: 'POST', token: studentToken,
    body: {
      pickupLocationId: locations.json.data[0].id,
      contactName: 'Jamie Mendoza',
      contactEmail: 'jamie.mendoza@cics.edu.ph',
      contactMobile: '+63 917 555 0142',
    },
  });
  check('checkout creates order (201)', placeOrder.status === 201, JSON.stringify(placeOrder.json?.error ?? ''));
  const newOrderCode = placeOrder.json?.data?.orderCode;
  check('order has a CC- code', /^CC-\d+$/.test(newOrderCode ?? ''));

  const stockAfter = (await api('/api/products/cics-essential-hoodie')).json.data.variants
    .find((v) => v.id === hoodieVariant.id).stock;
  check('stock decremented by 1', stockAfter === stockBefore - 1, `before=${stockBefore} after=${stockAfter}`);

  const emptyCart = await api('/api/cart', { token: studentToken });
  check('cart cleared after checkout', emptyCart.json?.data?.items?.length === 0);

  const emptyCheckout = await api('/api/orders', {
    method: 'POST', token: studentToken,
    body: { pickupLocationId: locations.json.data[0].id, contactName: 'X', contactEmail: 'x@cics.edu.ph', contactMobile: '1' },
  });
  check('empty cart checkout rejected (400)', emptyCheckout.status === 400);

  section('6. Order tracking');
  const tracking = await api(`/api/orders/${newOrderCode}`, { token: studentToken });
  check('track order 200', tracking.status === 200);
  check('order has timeline', (tracking.json?.data?.history?.length ?? 0) > 0);
  check('order has pickup info', Boolean(tracking.json?.data?.pickup?.name));

  const myOrders = await api('/api/orders', { token: studentToken });
  check('my orders list contains new order',
    myOrders.json?.data?.some((o) => o.orderCode === newOrderCode));

  const receipt = await api(`/api/orders/${newOrderCode}/receipt`, { token: studentToken });
  check('receipt downloads', receipt.status === 200 && receipt.text.includes('OFFICIAL RECEIPT'));

  const otherStudentsOrder = await api('/api/orders/CC-1024', { token: await login('grace.lim@cics.edu.ph') });
  check("cannot read another student's order (404)", otherStudentsOrder.status === 404,
    `got ${otherStudentsOrder.status}`);

  section('7. Admin dashboard reflects real data');
  const adminToken = await login('carlos.mendez@cics.edu.ph'); // regular admin
  const superToken = await login('ana.delacruz@cics.edu.ph');  // super administrator
  check('admin login works', Boolean(adminToken));

  const summary = await api('/api/admin/dashboard/summary', { token: adminToken });
  check('dashboard summary 200', summary.status === 200);
  check('totalOrders is a positive number', summary.json?.data?.totalOrders > 0);
  check('totalSales is a number', typeof summary.json?.data?.totalSales === 'number');

  const sales = await api('/api/admin/dashboard/sales-over-time', { token: adminToken });
  check('sales series non-empty', (sales.json?.data?.length ?? 0) > 0);

  const byOrg = await api('/api/admin/dashboard/orders-by-organization', { token: adminToken });
  // Assert on the active organizations the seed defines rather than a bare
  // constant, so a temporary organization from another suite cannot mask a
  // regression here.
  const activeOrgCodes = (await api('/api/admin/organizations', { token: superToken })).json.data
    .filter((o) => o.status === 'active').map((o) => o.code).sort();
  check('orders by org covers every active organization',
    byOrg.json?.data?.length === activeOrgCodes.length,
    `series=${byOrg.json?.data?.length} active=${activeOrgCodes.length}`);
  check('the four seeded organizations are active',
    ['ACCESS', 'INTESS', 'JPCS', 'SC'].every((c) => activeOrgCodes.includes(c)), activeOrgCodes.join(','));

  const recent = await api('/api/admin/dashboard/recent-orders', { token: adminToken });
  check('recent orders include the new order',
    recent.json?.data?.some((o) => o.orderCode === newOrderCode));

  section('8. Order status state machine');
  const adminOrders = await api(`/api/admin/orders?q=${newOrderCode}`, { token: adminToken });
  const orderId = adminOrders.json.data[0].id;

  const illegal = await api(`/api/admin/orders/${orderId}/status`, { method: 'PATCH', token: adminToken, body: { status: 'completed' } });
  check('illegal transition processing->completed rejected (409)', illegal.status === 409);

  const toReady = await api(`/api/admin/orders/${orderId}/status`, { method: 'PATCH', token: adminToken, body: { status: 'ready_for_pickup' } });
  check('processing -> ready_for_pickup allowed', toReady.status === 200);

  const toDone = await api(`/api/admin/orders/${orderId}/status`, { method: 'PATCH', token: adminToken, body: { status: 'completed' } });
  check('ready -> completed allowed', toDone.status === 200);
  check('completed_at set', Boolean(toDone.json?.data?.completedAt));

  const studentSeesStatus = await api(`/api/orders/${newOrderCode}`, { token: studentToken });
  check('student sees updated status', studentSeesStatus.json?.data?.status === 'completed');

  section('9. Admin CRUD');
  const newProduct = await api('/api/admin/products', {
    method: 'POST', token: adminToken,
    body: {
      name: 'Test Merch Item', organization: 'SC', category: 'Accessories',
      basePrice: 199.5, description: 'Created by the automated test.',
      variants: [{ size: 'One Size', color: 'Black', stock: 25 }],
    },
  });
  check('create product 201', newProduct.status === 201, JSON.stringify(newProduct.json?.error ?? ''));
  const productId = newProduct.json?.data?.id;
  check('price stored as centavos', newProduct.json?.data?.price === 199.5);

  const patched = await api(`/api/admin/products/${productId}`, { method: 'PATCH', token: adminToken, body: { basePrice: 250 } });
  check('update product price', patched.json?.data?.price === 250);

  const variantId = patched.json.data.variants[0].id;
  const stockUpdate = await api(`/api/admin/variants/${variantId}`, { method: 'PATCH', token: adminToken, body: { stock: 40 } });
  check('update variant stock', stockUpdate.json?.data?.stock_qty === 40);

  const archived = await api(`/api/admin/products/${productId}`, { method: 'DELETE', token: adminToken });
  check('archive product 200', archived.status === 200);

  const invalidProduct = await api('/api/admin/products', { method: 'POST', token: adminToken, body: { name: '' } });
  check('invalid product rejected (422)', invalidProduct.status === 422);

  section('10. Users & organizations');
  const users = await api('/api/admin/users?role=student', { token: superToken });
  const usersUpper = await api('/api/admin/users?q=JAMIE', { token: superToken });
  check('admin user search ignores case', usersUpper.status === 200 && usersUpper.json?.data?.items?.length >= 1 && /jamie/i.test(usersUpper.json.data.items[0].first_name + usersUpper.json.data.items[0].email));
  const ordersLower = await api('/api/admin/orders?q=cc-10', { token: superToken });
  check('admin order search ignores case (lowercase order code)', ordersLower.status === 200 && (ordersLower.json?.data?.items ?? ordersLower.json?.data ?? []).length > 0);
  check('user list filtered by role', users.json?.data?.items?.every((u) => u.role === 'student'));
  check('user stats present', typeof users.json?.data?.stats?.students === 'number');

  const searchUser = await api('/api/admin/users?q=jamie', { token: superToken });
  check('user search works', searchUser.json?.data?.items?.some((u) => /Jamie/i.test(u.firstName)));

  const suspendTarget = (await api(`/api/admin/users?q=test.student.${unique}`, { token: superToken })).json.data.items[0];
  const suspended2 = await api(`/api/admin/users/${suspendTarget.id}`, { method: 'PATCH', token: superToken, body: { status: 'suspended' } });
  check('suspend user 200', suspended2.status === 200);
  const blockedAfterSuspend = await api('/api/auth/login', { method: 'POST', body: { identifier: suspendTarget.email, password: PASSWORD, expectedRole: 'student' } });
  check('suspended user cannot log in (403)', blockedAfterSuspend.status === 403);

  const suspendSuperAdmin = await api('/api/admin/users/12', { method: 'PATCH', token: superToken, body: { status: 'suspended' } });
  check('super admin cannot be suspended (403)', suspendSuperAdmin.status === 403);

  const orgs = await api('/api/admin/organizations', { token: superToken });
  const active = orgs.json.data.filter((o) => o.status === 'active');
  check('the four seeded organizations are returned', active.length === 4,
    `active=${active.map((o) => o.code).join(',')}`);

  section('11. Network module');
  // Network management is superadmin-only under the 3-tier model.
  const netSummary = await api('/api/admin/network/summary', { token: superToken });
  check('network summary 200', netSummary.status === 200);
  check('device counts add up',
    netSummary.json.data.online + netSummary.json.data.offline + netSummary.json.data.maintenance === netSummary.json.data.total);

  const devices = await api('/api/admin/devices', { token: superToken });
  check('device list 200', devices.status === 200);
  check('devices have IPs', devices.json.data.some((d) => d.ipAddress));

  const offlineOnly = await api('/api/admin/devices?status=offline', { token: superToken });
  check('device status filter works', offlineOnly.json.data.every((d) => d.status === 'offline'));

  const deviceDetail = await api(`/api/admin/devices/${devices.json.data[0].id}`, { token: superToken });
  check('device detail has telemetry', Boolean(deviceDetail.json?.data?.telemetry));
  check('device detail has maintenance history', Array.isArray(deviceDetail.json?.data?.maintenance));

  const maint = await api(`/api/admin/devices/${devices.json.data[0].id}/status`, { method: 'POST', token: superToken, body: { status: 'maintenance' } });
  check('mark device under maintenance', maint.json?.data?.status === 'maintenance');

  const incidents = await api('/api/admin/incidents', { token: superToken });
  check('incidents 200', incidents.status === 200);
  check('incident stats present', typeof incidents.json?.data?.stats?.total === 'number');

  const ackTarget = incidents.json.data.items.find((i) => i.status === 'open');
  if (ackTarget) {
    const ack = await api(`/api/admin/incidents/${ackTarget.id}/status`, { method: 'PATCH', token: superToken, body: { status: 'acknowledged' } });
    check('acknowledge incident', ack.status === 200);
    const resolve = await api(`/api/admin/incidents/${ackTarget.id}/status`, { method: 'PATCH', token: superToken, body: { status: 'resolved' } });
    check('resolve incident', resolve.status === 200);
    const reopen = await api(`/api/admin/incidents/${ackTarget.id}/status`, { method: 'PATCH', token: superToken, body: { status: 'acknowledged' } });
    check('resolved incident cannot be reopened (409)', reopen.status === 409);
  }

  const newIncident = await api('/api/admin/incidents', {
    method: 'POST', token: superToken,
    body: { title: 'Test incident from suite', severity: 'low', deviceId: devices.json.data[0].id },
  });
  check('report incident 201', newIncident.status === 201);

  const ips = await api('/api/admin/ip-addresses', { token: superToken });
  check('IP list 200', ips.status === 200);
  check('IP stats present', typeof ips.json?.data?.stats?.assigned === 'number');
  const ipStats = ips.json.data.stats;
  check('assigned + available + reserved = total',
    ipStats.assigned + ipStats.available + ipStats.reserved === ipStats.total, JSON.stringify(ipStats));

  // A per-run address keeps the suite repeatable against a database that is
  // not reset between runs.
  const testIp = `10.99.${Math.floor(Math.random() * 250) + 1}.${Math.floor(Math.random() * 250) + 1}`;
  const reserved = await api('/api/admin/ip-addresses', { method: 'POST', token: superToken, body: { ipAddress: testIp, vlanId: 10 } });
  check('reserve IP 201', reserved.status === 201);

  const dupIp = await api('/api/admin/ip-addresses', { method: 'POST', token: superToken, body: { ipAddress: testIp, vlanId: 10 } });
  check('duplicate IP rejected (409)', dupIp.status === 409);

  const badIp = await api('/api/admin/ip-addresses', { method: 'POST', token: superToken, body: { ipAddress: 'not-an-ip' } });
  check('invalid IP rejected (422)', badIp.status === 422);

  const topology = await api('/api/admin/network/topology', { token: superToken });
  check('topology has nodes and links',
    topology.json?.data?.nodes?.length > 0 && topology.json?.data?.links?.length > 0);
  check('every link references an existing node', topology.json.data.links.every((l) =>
    topology.json.data.nodes.some((n) => n.id === l.parent) && topology.json.data.nodes.some((n) => n.id === l.child)));

  section('12. Reports & exports');
  const rOrders = await api('/api/admin/reports/orders', { token: superToken });
  check('orders report 200', rOrders.status === 200);
  check('report totals match dashboard',
    rOrders.json.data.totals.orders === summary.json.data.totalOrders);

  const rMerch = await api('/api/admin/reports/merchandise', { token: superToken });
  check('merchandise report 200', rMerch.status === 200);
  check('best sellers computed', rMerch.json.data.bestSellers.length > 0);

  const rNet = await api('/api/admin/reports/network', { token: superToken });
  check('network report 200', rNet.status === 200);

  const csv = await api('/api/admin/reports/export?report=merchandise', { token: superToken });
  check('CSV export returns csv', csv.headers.get('content-type')?.includes('text/csv'));
  check('CSV has header row', csv.text.startsWith('"Organization","Orders","Revenue"'));

  section('13. Input validation & error handling');
  const badJson = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{bad json',
  });
  check('malformed JSON returns 400', badJson.status === 400);

  const badRoute = await api('/api/does-not-exist');
  check('unknown API route returns 404 JSON', badRoute.status === 404 && badRoute.json?.success === false);

  const unknownUser = await api('/api/auth/login', { method: 'POST', body: { identifier: 'nobody@cics.edu.ph', password: 'whatever', expectedRole: 'student' } });
  check('unknown user returns 401 (no enumeration)', unknownUser.status === 401);

  section('14. Logout invalidates the session');
  const tempToken = await login('grace.lim@cics.edu.ph');
  const beforeLogout = await api('/api/auth/me', { token: tempToken });
  check('temp session valid', beforeLogout.status === 200);
  await api('/api/auth/logout', { method: 'POST', token: tempToken });
  const afterLogout = await api('/api/auth/me', { token: tempToken });
  check('session invalid after logout', afterLogout.status === 401);

  // A body past the parser limit must be reported as 413 "too large", not as a
  // generic 500. The old handler only mapped malformed JSON, so an oversized
  // upload looked like a server crash.
  {
    const adminToken = await login('carlos.mendez@cics.edu.ph');
    const huge = Buffer.alloc(6 * 1024 * 1024, 1);
    const res = await fetch(`${BASE}/api/admin/product-images`, {
      method: 'POST',
      headers: { 'Content-Type': 'image/png', Authorization: `Bearer ${adminToken}` },
      body: huge,
    });
    const json = await res.json().catch(() => null);
    check('oversized upload returns 413, not 500', res.status === 413, `got ${res.status}`);
    check('oversized upload says the limit', /5 MB|too large/i.test(json?.error?.message ?? ''),
      json?.error?.message ?? '');
  }

  console.log(`\n${'='.repeat(50)}`);
  console.log(`RESULT: ${passed} passed, ${failed} failed`);
  if (failed) {
    console.log('\nFailures:');
    failures.forEach((f) => console.log('  -', f));
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('Test run crashed:', err);
  process.exit(1);
});
