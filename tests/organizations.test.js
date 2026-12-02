#!/usr/bin/env node
/**
 * Organization management — complete CRUD with deletion safeguards.
 *
 * Runs against a disposable seeded server on either dialect:
 *   BASE_URL=http://localhost:3100 node tests/organizations.test.js
 *
 * Covers the Super Admin organization feature end to end:
 *   A. Create (all fields, duplicate/invalid code, role gate)
 *   B. Read   (list with record counts, details with members/products, 404, role gate)
 *   C. Update (every editable field, unique code, relationships preserved)
 *   D. Delete (empty organization deleted; organizations with users, products or
 *      orders refused with 409 + the blocking counts + "deactivate"; history
 *      untouched; activity log records the administrator; 404 / 400 / 403)
 *
 * Temporary organizations that end up with records cannot be deleted by design
 * (that is the feature); they stay in the disposable database.
 */
const BASE = process.env.BASE_URL || 'http://localhost:3000';
const PASSWORD = process.env.SEED_PASSWORD || 'CicsConnect2024!';

let passed = 0;
let failed = 0;

function check(name, condition, detail = '') {
  if (condition) {
    passed++;
    console.log(`  PASS  ${name}`);
  } else {
    failed++;
    console.log(`  FAIL  ${name} ${detail}`);
  }
}

function section(title) {
  console.log(`\n== ${title}`);
}

async function api(path, { method = 'GET', body, token } = {}) {
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-JSON */ }
  return { status: response.status, json, text };
}

const ROLE_OF = {
  'ana.delacruz@cics.edu.ph': 'super_admin',
  'carlos.mendez@cics.edu.ph': 'admin',
  'marco.alvarez@cics.edu.ph': 'admin',
};
const roleFor = (identifier) => ROLE_OF[identifier] ?? 'student';

async function login(identifier) {
  const result = await api('/api/auth/login', {
    method: 'POST', body: { identifier, password: PASSWORD, expectedRole: roleFor(identifier) },
  });
  if (result.status !== 200) throw new Error(`login failed for ${identifier}`);
  return result.json.data.token;
}

const unique = Date.now().toString(36).toUpperCase().slice(-5);
const suffix = Date.now().toString().slice(-6);

async function main() {
  console.log(`Organization CRUD suite against ${BASE}`);
  const superToken = await login('ana.delacruz@cics.edu.ph');
  const adminToken = await login('carlos.mendez@cics.edu.ph');
  const studentToken = await login('jamie.mendoza@cics.edu.ph');

  // A seeded organization with real history — must never be deletable.
  const seeded = (await api('/api/admin/organizations', { token: superToken })).json.data;
  const historical = seeded.find((o) => o.ordersTotal > 0 && o.productsTotal > 0);
  check('seeded data has an organization with products and orders', Boolean(historical));
  const historyBefore = historical ? (await api(`/api/admin/organizations/${historical.id}`, { token: superToken })).json.data : null;
  const ordersBefore = historyBefore?.dependencies?.orders;

  // ---------------------------------------------------------------- A. Create
  section('A. Create');
  const code = `T${unique}`;
  const created = await api('/api/admin/organizations', {
    method: 'POST', token: superToken,
    body: {
      code: code.toLowerCase(), name: `Temporary Organization ${suffix}`, category: 'Office',
      description: 'Created by tests/organizations.test.js', accentColor: '#0E7490', status: 'active',
    },
  });
  check('super admin creates an organization with every field (201)', created.status === 201, `status ${created.status}`);
  check('code is upper-cased and stored', created.json?.data?.code === code);
  check('name/category/description/accent color/status are stored', created.json?.data?.name === `Temporary Organization ${suffix}`
    && created.json?.data?.category === 'Office' && created.json?.data?.description === 'Created by tests/organizations.test.js'
    && created.json?.data?.accentColor === '#0E7490' && created.json?.data?.status === 'active');
  check('new organization reports no records', created.json?.data?.hasRecords === false
    && created.json?.data?.members === 0 && created.json?.data?.productsTotal === 0 && created.json?.data?.ordersTotal === 0);
  const orgId = created.json?.data?.id;

  const duplicate = await api('/api/admin/organizations', { method: 'POST', token: superToken, body: { code, name: 'Duplicate' } });
  check('duplicate code is refused (409 CONFLICT)', duplicate.status === 409 && duplicate.json?.error?.code === 'CONFLICT');
  check('duplicate error names the field', duplicate.json?.error?.fields?.code !== undefined);
  const invalid = await api('/api/admin/organizations', { method: 'POST', token: superToken, body: { code: 'x', name: 'Too short' } });
  check('invalid code is refused (422)', invalid.status === 422);
  const adminCreate = await api('/api/admin/organizations', { method: 'POST', token: adminToken, body: { code: `A${unique}`, name: 'Nope' } });
  const studentCreate = await api('/api/admin/organizations', { method: 'POST', token: studentToken, body: { code: `S${unique}`, name: 'Nope' } });
  check('organization admins and students cannot create (403)', adminCreate.status === 403 && studentCreate.status === 403);
  const publicOrgs = await api('/api/organizations');
  check('active organization is visible in the public organization list', publicOrgs.json?.data?.some((o) => o.code === code));

  // ------------------------------------------------------------------ B. Read
  section('B. Read');
  const list = await api('/api/admin/organizations', { token: superToken });
  const listed = list.json?.data?.find((o) => o.id === orgId);
  check('list contains the new organization', Boolean(listed));
  check('list rows carry total (any-status) counts and createdAt', list.json.data.every(
    (o) => typeof o.productsTotal === 'number' && typeof o.ordersTotal === 'number' && typeof o.hasRecords === 'boolean' && Boolean(o.createdAt)));
  check('historical organization is flagged as having records', historical?.hasRecords === true && historical?.ordersTotal > 0);

  const details = await api(`/api/admin/organizations/${orgId}`, { token: superToken });
  check('details endpoint answers for the super admin (200)', details.status === 200);
  check('empty organization: canDelete true, every dependency zero', details.json?.data?.canDelete === true
    && Object.values(details.json.data.dependencies).every((n) => n === 0));
  check('empty organization: no members and no products listed', details.json?.data?.users?.length === 0 && details.json?.data?.products?.length === 0);
  const unknown = await api('/api/admin/organizations/999999', { token: superToken });
  check('unknown organization → 404', unknown.status === 404 && unknown.json?.error?.code === 'NOT_FOUND');
  const adminDetails = await api(`/api/admin/organizations/${orgId}`, { token: adminToken });
  const studentDetails = await api(`/api/admin/organizations/${orgId}`, { token: studentToken });
  check('organization admins and students cannot read details (403)', adminDetails.status === 403 && studentDetails.status === 403);
  const anon = await api(`/api/admin/organizations/${orgId}`);
  check('anonymous details request → 401', anon.status === 401);

  // ---------------------------------------------------------------- C. Update
  section('C. Update');
  const updated = await api(`/api/admin/organizations/${orgId}`, {
    method: 'PATCH', token: superToken,
    body: { code: `U${unique}`, name: `Renamed Organization ${suffix}`, description: 'Edited', category: 'Program / Committee', accentColor: '#B45309', status: 'inactive' },
  });
  check('every editable field can be saved (200)', updated.status === 200 && updated.json?.data?.code === `U${unique}`
    && updated.json?.data?.name === `Renamed Organization ${suffix}` && updated.json?.data?.description === 'Edited'
    && updated.json?.data?.category === 'Program / Committee' && updated.json?.data?.accentColor === '#B45309' && updated.json?.data?.status === 'inactive');
  const hidden = await api('/api/organizations');
  check('inactive organization is hidden from the public list', !hidden.json?.data?.some((o) => o.code === `U${unique}`));
  const codeClash = await api(`/api/admin/organizations/${orgId}`, { method: 'PATCH', token: superToken, body: { code: historical.code } });
  check('changing the code to an existing one is refused (409)', codeClash.status === 409);
  const stillOriginal = (await api(`/api/admin/organizations/${orgId}`, { token: superToken })).json.data;
  check('refused code change leaves the organization untouched', stillOriginal.code === `U${unique}`);
  const unknownPatch = await api('/api/admin/organizations/999999', { method: 'PATCH', token: superToken, body: { name: 'x' } });
  check('updating an unknown organization → 404', unknownPatch.status === 404);

  // A member is assigned, then the code is changed: relationships must survive.
  const memberEmail = `orgtest.member.${suffix}@cics.edu.ph`;
  const member = await api('/api/admin/users', {
    method: 'POST', token: superToken,
    body: { firstName: 'Org', lastName: 'Member', email: memberEmail, password: PASSWORD, role: 'admin', organizationCode: `U${unique}`, status: 'active' },
  });
  check('an organization administrator can be created for the organization (201)', member.status === 201, `status ${member.status}`);
  const afterMember = (await api(`/api/admin/organizations/${orgId}`, { token: superToken })).json.data;
  check('details list the assigned member', afterMember.users.some((u) => u.email === memberEmail && u.role === 'admin'));
  check('member is counted as a dependency', afterMember.dependencies.users === 1);
  check('organization with a member is no longer deletable', afterMember.canDelete === false);
  const recoded = await api(`/api/admin/organizations/${orgId}`, { method: 'PATCH', token: superToken, body: { code: `V${unique}`, status: 'active' } });
  const afterRecode = (await api(`/api/admin/organizations/${orgId}`, { token: superToken })).json.data;
  check('code change keeps the member assigned', recoded.status === 200 && afterRecode.members === 1 && afterRecode.dependencies.users === 1);
  const memberAfter = (await api(`/api/admin/users?q=${encodeURIComponent(memberEmail)}`, { token: superToken })).json.data.items[0];
  check('member record points at the renamed code', memberAfter?.organization === `V${unique}` || memberAfter?.organizationCode === `V${unique}`
    || JSON.stringify(memberAfter ?? {}).includes(`V${unique}`), JSON.stringify(memberAfter ?? null).slice(0, 120));

  // ---------------------------------------------------------------- D. Delete
  section('D. Delete');
  const blockedByUser = await api(`/api/admin/organizations/${orgId}`, { method: 'DELETE', token: superToken });
  check('organization with a member cannot be deleted (409)', blockedByUser.status === 409 && blockedByUser.json?.error?.code === 'CONFLICT');
  check('409 names the blocking records', Array.isArray(blockedByUser.json?.error?.fields?.blockers)
    && blockedByUser.json.error.fields.blockers.some((b) => b.key === 'users' && b.count === 1));
  check('409 offers deactivation as the alternative', blockedByUser.json?.error?.fields?.alternative === 'deactivate');
  check('409 message explains why', /deactivate/i.test(blockedByUser.json?.error?.message ?? ''));
  const survivesUser = await api(`/api/admin/organizations/${orgId}`, { token: superToken });
  check('blocked delete leaves the organization in place', survivesUser.status === 200);

  // Add a product with a variant → the products blocker appears as well.
  const product = await api('/api/admin/products', {
    method: 'POST', token: superToken,
    body: { name: `Org test product ${suffix}`, organization: `V${unique}`, category: 'Test', basePrice: 99, variants: [{ size: 'M', color: 'Black', stock: 2 }] },
  });
  check('a product can be published for the organization (201)', product.status === 201, `status ${product.status}`);
  const blockedByProduct = await api(`/api/admin/organizations/${orgId}`, { method: 'DELETE', token: superToken });
  const blockers = blockedByProduct.json?.error?.fields?.blockers ?? [];
  check('organization with a product cannot be deleted; products and users both reported',
    blockedByProduct.status === 409 && blockers.some((b) => b.key === 'products' && b.count === 1) && blockers.some((b) => b.key === 'users'));
  check('variant count is reported as an indirect dependency', blockedByProduct.json?.error?.fields?.counts?.variants === 1);
  const productStill = await api(`/api/products?org=${encodeURIComponent(`V${unique}`)}`);
  check('product survives the refused delete', productStill.json?.data?.some((p) => p.name === `Org test product ${suffix}`));

  // Seeded organization with orders: refused, and history is untouched.
  if (historical) {
    const blockedByHistory = await api(`/api/admin/organizations/${historical.id}`, { method: 'DELETE', token: superToken });
    check('organization with historical orders cannot be deleted (409)', blockedByHistory.status === 409
      && blockedByHistory.json?.error?.fields?.blockers?.some((b) => b.key === 'orders' && b.count > 0));
    const historyAfter = (await api(`/api/admin/organizations/${historical.id}`, { token: superToken })).json.data;
    check('historical orders are untouched by the refused delete', historyAfter.dependencies.orders === ordersBefore && historyAfter.products.length === historyBefore.products.length);
    const seededOrders = await api(`/api/admin/orders?limit=5`, { token: superToken });
    check('order history still lists orders', seededOrders.status === 200 && seededOrders.json?.data?.length > 0);
  }

  // Deactivation is the supported alternative for organizations with records.
  const deactivated = await api(`/api/admin/organizations/${orgId}`, { method: 'PATCH', token: superToken, body: { status: 'inactive' } });
  check('organization with records can be deactivated instead (200)', deactivated.status === 200 && deactivated.json?.data?.status === 'inactive');
  check('deactivation keeps member and product', deactivated.json?.data?.members === 1 && deactivated.json?.data?.productsTotal === 1);

  // An EMPTY organization is deleted permanently.
  const empty = await api('/api/admin/organizations', { method: 'POST', token: superToken, body: { code: `D${unique}`, name: `Disposable ${suffix}`, category: 'Office', status: 'active' } });
  const emptyId = empty.json?.data?.id;
  check('a second, empty organization can be created', empty.status === 201 && empty.json?.data?.hasRecords === false);
  const adminDelete = await api(`/api/admin/organizations/${emptyId}`, { method: 'DELETE', token: adminToken });
  const studentDelete = await api(`/api/admin/organizations/${emptyId}`, { method: 'DELETE', token: studentToken });
  check('organization admins and students cannot delete (403)', adminDelete.status === 403 && studentDelete.status === 403);
  const deleted = await api(`/api/admin/organizations/${emptyId}`, { method: 'DELETE', token: superToken });
  check('empty organization is deleted (200) with its identity in the response', deleted.status === 200
    && deleted.json?.data?.deleted === true && deleted.json?.data?.id === emptyId && deleted.json?.data?.code === `D${unique}`
    && deleted.json?.data?.name === `Disposable ${suffix}`, JSON.stringify(deleted.json).slice(0, 160));
  const gone = await api(`/api/admin/organizations/${emptyId}`, { token: superToken });
  check('deleted organization is gone (404)', gone.status === 404);
  check('deleted organization is no longer listed', !(await api('/api/admin/organizations', { token: superToken })).json.data.some((o) => o.id === emptyId));
  const again = await api(`/api/admin/organizations/${emptyId}`, { method: 'DELETE', token: superToken });
  check('deleting it again → 404', again.status === 404 && again.json?.error?.code === 'NOT_FOUND');
  const badId = await api('/api/admin/organizations/not-a-number', { method: 'DELETE', token: superToken });
  check('malformed id → 400', badId.status === 400 && badId.json?.error?.code === 'BAD_REQUEST');
  const anonDelete = await api(`/api/admin/organizations/${orgId}`, { method: 'DELETE' });
  check('anonymous delete → 401', anonDelete.status === 401);

  // Activity log records the deletion and who did it.
  const logs = await api('/api/admin/activity-logs?action=organization.delete&limit=10', { token: superToken });
  const entry = (logs.json?.data ?? []).find((l) => l.entityId === emptyId);
  check('deletion is recorded in the activity log', logs.status === 200 && Boolean(entry), JSON.stringify(logs.json?.data?.slice(0, 2)));
  check('log entry names the deleted code and the administrator', entry?.meta?.code === `D${unique}` && /ana/i.test(entry?.actor ?? '') && entry?.actorEmail === 'ana.delacruz@cics.edu.ph');
  const adminLogs = await api('/api/admin/activity-logs?action=organization.delete', { token: adminToken });
  check('activity log stays super-admin only (403 for organization admins)', adminLogs.status === 403);

  console.log(`\nRESULT: ${passed} passed, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
}

main().catch((err) => {
  console.error('Test run crashed:', err);
  process.exitCode = 1;
});
