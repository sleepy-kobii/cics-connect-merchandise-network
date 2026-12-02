#!/usr/bin/env node
/**
 * Isolated management regression suite.
 * Uses a temporary SQLite database; never uses the developer or production DB.
 * Run: node tests/management.test.js
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SEED = join(ROOT, 'database', 'seed-catalog.js');
const SETUP_TOKEN = 'management-isolated-test-token-0123456789';
const SETUP_EMAIL = 'management.superadmin@g.batstate-u.edu.ph';
const PASSWORD = 'MgmtTestPassphrase!';
const suffix = `${process.pid}${Date.now().toString().slice(-5)}`;
const port = 32000 + (process.pid % 10000);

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

function section(name) {
  console.log(`\n${name}`);
}

function runNode(args, env, timeoutMs = 120000) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, {
      cwd: ROOT,
      env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    child.on('error', (e) => { out += String(e); });
    child.on('exit', (code) => {
      clearTimeout(timer);
      resolve({ code, out });
    });
  });
}

async function sql(dbEnv, statement, params = [], { all = false } = {}) {
  const writes = /^\s*(UPDATE|DELETE|INSERT)\b/i.test(statement);
  const method = writes ? 'run' : (all ? 'all' : 'get');
  const dbUrl = new URL(`file://${join(ROOT, 'server', 'db', 'index.js').replace(/\\/g, '/')}`);
  const script = `
    const { initDatabase, db, closeDatabase } = await import(${JSON.stringify(dbUrl.href)});
    await initDatabase();
    try {
      const result = await db()[${JSON.stringify(method)}](
        ${JSON.stringify(statement)}, ${JSON.stringify(params)}
      );
      process.stdout.write('@@' + JSON.stringify(result ?? null) + '\\n');
    } finally {
      await closeDatabase();
    }
  `;
  const result = await runNode(['--input-type=module', '-e', script], dbEnv);
  if (result.code !== 0) throw new Error(`SQL helper failed:\n${result.out}`);
  const line = result.out.split('\n').find((item) => item.startsWith('@@'));
  if (!line) throw new Error(`SQL helper returned no result:\n${result.out}`);
  return JSON.parse(line.slice(2));
}

async function api(base, path, { method = 'GET', body, token } = {}) {
  const response = await fetch(`${base}${path}`, {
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

async function binary(base, path, { token, contentType, body }) {
  const response = await fetch(`${base}${path}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': contentType,
    },
    body,
  });
  return {
    status: response.status,
    json: await response.json().catch(() => null),
  };
}

async function waitForServer(base, timeoutMs = 40000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${base}/api/health`);
      if (response.ok) return true;
    } catch { /* server is starting */ }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return false;
}

async function startServer(dbEnv) {
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [join(ROOT, 'server', 'index.js')], {
    cwd: ROOT,
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      ...dbEnv,
      PORT: String(port),
      HOST: '127.0.0.1',
      NODE_ENV: 'test',
      SETUP_TOKEN,
      SETUP_EMAIL,
      DB_AUTO_MIGRATE: 'true',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let log = '';
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });

  const up = await waitForServer(base);
  return {
    base,
    up,
    log: () => log,
    stop: () => new Promise((resolve) => {
      if (child.exitCode !== null) return resolve();
      child.on('exit', resolve);
      child.kill('SIGTERM');
      setTimeout(() => {
        try { child.kill('SIGKILL'); } catch { /* already stopped */ }
      }, 4000).unref();
    }),
  };
}

async function main() {
  const scratchDir = mkdtempSync(join(tmpdir(), 'cics-management-test-'));
  const dbEnv = {
    DB_PATH: join(scratchDir, 'management.sqlite'),
    NODE_ENV: 'test',
    DB_AUTO_MIGRATE: 'true',
  };
  let server;

  try {
    section('1. Create isolated catalogue database');
    const seeded = await runNode([SEED], dbEnv);
    check('catalogue seed succeeds on temporary SQLite database',
      seeded.code === 0, seeded.out.slice(-500));

    server = await startServer(dbEnv);
    check('isolated test server starts', server.up, server.log().slice(-500));
    if (!server.up) throw new Error('Test server did not start; see startup output above.');

    const BASE = server.base;

    section('2. Create temporary superadmin');
    const setup = await api(BASE, '/api/setup/superadmin', {
      method: 'POST',
      body: {
        firstName: 'Management',
        lastName: 'Test Owner',
        email: SETUP_EMAIL,
        password: PASSWORD,
        token: SETUP_TOKEN,
      },
    });
    check('temporary superadmin is created', setup.status === 201,
      `${setup.status} ${setup.text.slice(0, 180)}`);

    const superToken = setup.json?.data?.token;
    check('superadmin setup returns a session token',
      typeof superToken === 'string' && superToken.length > 20);

    if (!superToken) throw new Error('Cannot continue without the isolated superadmin token.');

    const organizationsResponse = await api(BASE, '/api/admin/organizations', {
      token: superToken,
    });
    const organizations = organizationsResponse.json?.data ?? [];
    const target = organizations.find((org) => org.code === 'INTESS');
    const other = organizations.find((org) => org.code === 'JPCS');

    check('INTESS and JPCS test organizations exist', Boolean(target && other));
    if (!target || !other) throw new Error('Required catalogue organizations are missing.');

    section('3. Create an INTESS administrator');
    const adminEmail = `management.admin.${suffix}@batstate-u.edu.ph`;
    const created = await api(BASE, '/api/admin/users', {
      method: 'POST',
      token: superToken,
      body: {
        firstName: 'Management',
        lastName: 'Admin',
        email: adminEmail,
        password: PASSWORD,
        role: 'admin',
        organizationCode: 'INTESS',
        status: 'active',
      },
    });
    check('superadmin can create an organization administrator',
      created.status === 201, `${created.status} ${created.text.slice(0, 180)}`);

    const users = await api(BASE, `/api/admin/users?q=${encodeURIComponent(adminEmail)}`, {
      token: superToken,
    });
    const createdUser = users.json?.data?.items?.[0];
    check('created administrator has the selected organization',
      createdUser?.organization === 'INTESS', JSON.stringify(createdUser ?? null));

    const login = await api(BASE, '/api/auth/login', {
      method: 'POST',
      body: {
        identifier: adminEmail,
        password: PASSWORD,
        expectedRole: 'admin',
      },
    });
    check('new INTESS administrator can sign in', login.status === 200,
      `${login.status} ${login.text.slice(0, 160)}`);
    const scopedToken = login.json?.data?.token;
    if (!scopedToken) throw new Error('Cannot continue without the scoped admin token.');

    section('4. Organization management');
    check('organization cards use assigned accounts',
      organizations.every((org) => org.leader !== 'Ana Dela Cruz'));
    check('organization cards expose administrator email',
      organizations.filter((org) => org.leader).every((org) => Boolean(org.leaderEmail)));

    const originalCode = target.code;
    const temporaryCode = `${originalCode}X`;
    const edited = await api(BASE, `/api/admin/organizations/${target.id}`, {
      method: 'PATCH',
      token: superToken,
      body: { code: temporaryCode, status: 'inactive', name: target.name },
    });
    check('organization code and inactive status can be saved',
      edited.status === 200
        && edited.json?.data?.code === temporaryCode
        && edited.json?.data?.status === 'inactive');

    const hiddenCatalog = await api(BASE,
      `/api/products?org=${encodeURIComponent(temporaryCode)}`);
    check('inactive organizations are hidden from the public catalog',
      hiddenCatalog.status === 200 && hiddenCatalog.json?.data?.length === 0);

    const invalidStatus = await api(BASE, `/api/admin/organizations/${target.id}`, {
      method: 'PATCH',
      token: superToken,
      body: { status: 'invalid' },
    });
    check('invalid organization status is rejected', invalidStatus.status === 422);

    const duplicateCode = await api(BASE, `/api/admin/organizations/${target.id}`, {
      method: 'PATCH',
      token: superToken,
      body: { code: other.code },
    });
    check('duplicate organization code is rejected', duplicateCode.status === 409);

    const restored = await api(BASE, `/api/admin/organizations/${target.id}`, {
      method: 'PATCH',
      token: superToken,
      body: { code: originalCode, status: 'active' },
    });
    check('organization code and status restore cleanly',
      restored.status === 200
        && restored.json?.data?.code === originalCode
        && restored.json?.data?.status === 'active');


    section('6. Cross-organization product restrictions');
    const foreignProducts = await api(BASE,
      `/api/products?org=${encodeURIComponent(other.code)}&limit=1`);
    const foreignProduct = foreignProducts.json?.data?.[0];

    check('foreign organization has a catalogue product', Boolean(foreignProduct));
    if (!foreignProduct) throw new Error('No foreign product available for access-control checks.');

    const foreignProductDetail = await api(BASE,
      `/api/admin/products/${foreignProduct.id}`, { token: scopedToken });
    check('scoped admin cannot read another organization product',
      foreignProductDetail.status === 404);

    const foreignProductList = await api(BASE,
      `/api/admin/products?org=${encodeURIComponent(other.code)}`, { token: scopedToken });
    check('scoped admin cannot list another organization products',
      foreignProductList.status === 200
        && foreignProductList.json?.data?.length === 0);

    const crossOrgCreate = await api(BASE, '/api/admin/products', {
      method: 'POST',
      token: scopedToken,
      body: {
        name: `Blocked product ${suffix}`,
        organization: other.code,
        category: 'Accessories',
        basePrice: 100,
        variants: [{ size: 'One Size', color: 'Black', stock: 1 }],
      },
    });
    check('scoped admin cannot create another organization product',
      crossOrgCreate.status === 403);

    section('7. Create a real JPCS order for cross-organization access test');
    const studentEmail = `management.student.${suffix}@batstate-u.edu.ph`;
    const studentId = `26-${suffix.slice(-5).padStart(5, '0')}`;
    const registration = await api(BASE, '/api/auth/register', {
      method: 'POST',
      body: {
        firstName: 'Management',
        lastName: 'Student',
        studentId,
        email: studentEmail,
        password: PASSWORD,
      },
    });
    check('temporary student registers successfully',
      registration.status === 201,
      `${registration.status} ${registration.text.slice(0, 180)}`);

    const studentLogin = await api(BASE, '/api/auth/login', {
      method: 'POST',
      body: {
        identifier: studentEmail,
        password: PASSWORD,
        expectedRole: 'student',
      },
    });
    check('temporary student can sign in', studentLogin.status === 200,
      `${studentLogin.status} ${studentLogin.text.slice(0, 180)}`);
    const studentToken = studentLogin.json?.data?.token;
    if (!studentToken) throw new Error('Cannot create order without student session.');

    const foreignDetail = await api(BASE, `/api/products/${foreignProduct.slug}`);
    const variants = foreignDetail.json?.data?.variants ?? [];
    const orderVariant = variants.find((variant) => Number(variant.stock) > 0);
    check('foreign product has an in-stock variant', Boolean(orderVariant));
    if (!orderVariant) throw new Error('No in-stock variant available for foreign order fixture.');

    const pickup = await api(BASE, '/api/admin/pickup-locations', {
      method: 'POST',
      token: superToken,
      body: {
        name: 'Management Test Pickup',
        building: 'CICS Building',
        room: '101',
        openHours: 'Mon-Fri 8am-5pm',
      },
    });
    check('superadmin creates a temporary pickup location', pickup.status === 201,
      `${pickup.status} ${pickup.text.slice(0, 180)}`);

    const pickupLocations = await api(BASE, '/api/pickup-locations');
    const pickupId = pickupLocations.json?.data?.[0]?.id;
    check('temporary pickup location is publicly available', Boolean(pickupId));

    const cart = await api(BASE, '/api/cart/items', {
      method: 'POST',
      token: studentToken,
      body: { variantId: orderVariant.id, quantity: 1 },
    });
    check('student adds foreign organization product to cart', cart.status === 200,
      `${cart.status} ${cart.text.slice(0, 180)}`);

    const checkout = await api(BASE, '/api/orders', {
      method: 'POST',
      token: studentToken,
      body: {
        pickupLocationId: pickupId,
        contactName: 'Management Student',
        contactEmail: studentEmail,
        contactMobile: '+63 900 000 0000',
      },
    });
    check('student places a JPCS pickup order', checkout.status === 201,
      `${checkout.status} ${checkout.text.slice(0, 180)}`);

    const foreignOrders = await api(BASE,
      `/api/admin/orders?org=${encodeURIComponent(other.code)}&limit=10`,
      { token: superToken });
    const orderRows = foreignOrders.json?.data ?? [];
    const foreignOrder = orderRows.find((order) => order.id);
    check('superadmin can find the foreign organization order', Boolean(foreignOrder));

    if (foreignOrder) {
      const forbiddenOrder = await api(BASE,
        `/api/admin/orders/${foreignOrder.id}`, { token: scopedToken });
      check('scoped admin cannot read another organization order',
        forbiddenOrder.status === 403,
        `${forbiddenOrder.status} ${forbiddenOrder.text.slice(0, 160)}`);
    } else {
      check('scoped admin cannot read another organization order', false,
        'No JPCS order was returned by the admin order list.');
    }

    section('8. Superadmin-only network reports');
    const scopedNetworkReport = await api(BASE, '/api/admin/reports/network', {
      token: scopedToken,
    });
    check('network reports remain Superadmin-only', scopedNetworkReport.status === 403);

    section('9. Administrator reassignment and suspension');
    const reassigned = await api(BASE, `/api/admin/users/${createdUser?.id}`, {
      method: 'PATCH',
      token: superToken,
      body: { role: 'admin', organizationId: other.id, status: 'suspended' },
    });
    check('administrator assignment and status can be changed',
      reassigned.status === 200, `${reassigned.status} ${reassigned.text.slice(0, 180)}`);

    section('9. Product image validation');
    const invalidImage = await binary(BASE, '/api/admin/product-images', {
      token: superToken,
      contentType: 'image/png',
      body: Buffer.from('not an image'),
    });
    check('invalid image bytes are rejected before storage configuration',
      invalidImage.status === 422);

    const unconfiguredImage = await binary(BASE, '/api/admin/product-images', {
      token: superToken,
      contentType: 'image/png',
      body: Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
        'base64',
      ),
    });
    check('valid image reports missing storage configuration clearly',
      unconfiguredImage.status === 503);

    section('10. Isolated database integrity');
    const counts = await sql(dbEnv, `
      SELECT
        (SELECT COUNT(*) FROM users) AS users,
        (SELECT COUNT(*) FROM orders) AS orders
    `);
    check('only temporary test users and the test order exist',
      Number(counts.users) === 3 && Number(counts.orders) === 1,
      JSON.stringify(counts));

  } finally {
    if (server) await server.stop();
    rmSync(scratchDir, { recursive: true, force: true });
  }

  console.log(`\nRESULT: ${passed} passed, ${failed} failed`);
  if (failures.length) {
    console.log('\nFailures:');
    for (const failure of failures) console.log(`  - ${failure}`);
  }
  process.exitCode = failed ? 1 : 0;
}

main().catch((error) => {
  console.error('\nManagement test crashed:', error);
  process.exitCode = 1;
});
