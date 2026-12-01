#!/usr/bin/env node
/**
 * Management regression suite. Run against a disposable seeded server:
 *   BASE_URL=http://localhost:3212 node tests/management.test.js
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

async function binary(path, { token, contentType, body }) {
  const response = await fetch(`${BASE}${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': contentType },
    body,
  });
  return { status: response.status, json: await response.json().catch(() => null) };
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
  const result = await api('/api/auth/login', {
    method: 'POST', body: { identifier, password: PASSWORD, expectedRole },
  });
  if (result.status !== 200) throw new Error(`login failed for ${identifier}`);
  return result.json.data.token;
}

async function main() {
  const superToken = await login('ana.delacruz@cics.edu.ph');
  const scopedToken = await login('marco.alvarez@cics.edu.ph');
  const organizations = (await api('/api/admin/organizations', { token: superToken })).json.data;
  const target = organizations.find((o) => o.code === 'INTESS');
  const other = organizations.find((o) => o.code !== 'INTESS');

  check('organization cards use assigned accounts', organizations.every((o) => o.leader !== 'Ana Dela Cruz'));
  check('organization cards expose administrator email', organizations.filter((o) => o.leader).every((o) => Boolean(o.leaderEmail)));

  const originalCode = target.code;
  const temporaryCode = `${originalCode}X`;
  const edited = await api(`/api/admin/organizations/${target.id}`, {
    method: 'PATCH', token: superToken,
    body: { code: temporaryCode, status: 'inactive', name: target.name },
  });
  check('organization code and inactive status can be saved', edited.status === 200
    && edited.json?.data?.code === temporaryCode && edited.json?.data?.status === 'inactive');
  const hiddenCatalog = await api(`/api/products?org=${encodeURIComponent(temporaryCode)}`);
  check('inactive organizations are hidden from the public catalog', hiddenCatalog.status === 200
    && hiddenCatalog.json?.data?.length === 0);

  const invalidStatus = await api(`/api/admin/organizations/${target.id}`, {
    method: 'PATCH', token: superToken, body: { status: 'invalid' },
  });
  check('invalid organization status is rejected', invalidStatus.status === 422);

  const duplicateCode = await api(`/api/admin/organizations/${target.id}`, {
    method: 'PATCH', token: superToken, body: { code: other.code },
  });
  check('duplicate organization code is rejected', duplicateCode.status === 409);

  const restored = await api(`/api/admin/organizations/${target.id}`, {
    method: 'PATCH', token: superToken,
    body: { code: originalCode, status: 'active' },
  });
  check('organization code and status restore cleanly', restored.status === 200
    && restored.json?.data?.code === originalCode && restored.json?.data?.status === 'active');

  const suffix = Date.now().toString().slice(-6);
  const adminEmail = `management.admin.${suffix}@cics.edu.ph`;
  const created = await api('/api/admin/users', {
    method: 'POST', token: superToken,
    body: {
      firstName: 'Management', lastName: 'Admin', email: adminEmail,
      password: PASSWORD, role: 'admin', organizationCode: originalCode, status: 'active',
    },
  });
  check('superadmin can create an organization administrator', created.status === 201);

  const users = await api(`/api/admin/users?q=${encodeURIComponent(adminEmail)}`, { token: superToken });
  const createdUser = users.json?.data?.items?.[0];
  check('created administrator has the selected organization', createdUser?.organization === originalCode);

  const reassigned = await api(`/api/admin/users/${createdUser?.id}`, {
    method: 'PATCH', token: superToken,
    body: { role: 'admin', organizationId: other.id, status: 'suspended' },
  });
  check('administrator assignment and status can be changed', reassigned.status === 200);

  const foreignProduct = (await api(`/api/products?org=${encodeURIComponent(other.code)}&limit=1`)).json.data[0];
  const foreignProductDetail = await api(`/api/admin/products/${foreignProduct.id}`, { token: scopedToken });
  check('scoped admin cannot read another organization product', foreignProductDetail.status === 404);

  const foreignProductList = await api(`/api/admin/products?org=${encodeURIComponent(other.code)}`, { token: scopedToken });
  check('scoped admin cannot list another organization products', foreignProductList.status === 200
    && foreignProductList.json?.data?.length === 0);

  const crossOrgCreate = await api('/api/admin/products', {
    method: 'POST', token: scopedToken,
    body: {
      name: `Blocked product ${suffix}`, organization: other.code, category: 'Accessories',
      basePrice: 100, variants: [{ size: 'One Size', color: 'Black', stock: 1 }],
    },
  });
  check('scoped admin cannot create another organization product', crossOrgCreate.status === 403);

  const foreignOrders = await api(`/api/admin/orders?org=${encodeURIComponent(other.code)}&limit=1`, { token: superToken });
  const foreignOrderId = foreignOrders.json?.data?.[0]?.id;
  const foreignOrder = await api(`/api/admin/orders/${foreignOrderId}`, { token: scopedToken });
  check('scoped admin cannot read another organization order', foreignOrder.status === 403);

  const scopedNetworkReport = await api('/api/admin/reports/network', { token: scopedToken });
  check('network reports remain Superadmin-only', scopedNetworkReport.status === 403);

  const invalidImage = await binary('/api/admin/product-images', {
    token: superToken, contentType: 'image/png', body: Buffer.from('not an image'),
  });
  check('invalid image bytes are rejected before storage configuration', invalidImage.status === 422);

  const unconfiguredImage = await binary('/api/admin/product-images', {
    token: superToken,
    contentType: 'image/png',
    body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'),
  });
  check('valid image reports missing storage configuration clearly', unconfiguredImage.status === 503);

  console.log(`\nRESULT: ${passed} passed, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
}

main().catch((err) => {
  console.error('Test run crashed:', err);
  process.exitCode = 1;
});
