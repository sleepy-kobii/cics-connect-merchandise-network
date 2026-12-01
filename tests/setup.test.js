#!/usr/bin/env node
/**
 * Brand-new-instance test.
 *
 * Proves the "zero data, first-run superadmin" requirement end to end against
 * a genuinely empty PostgreSQL database:
 *
 *   1. a freshly migrated database contains no users, products, orders,
 *      notifications, devices, incidents or statistics,
 *   2. the public API still answers on such a database (empty, not broken),
 *   3. /api/setup/status reports that setup is allowed,
 *   4. setup rejects a missing token, a wrong token and a weak password,
 *   5. setup accepts a valid payload exactly once and returns a usable token,
 *   6. a second attempt is refused and no second superadmin appears,
 *   7. the created account can log in and reach superadmin-only endpoints,
 *   8. the created account's password is stored as a bcrypt hash, not plaintext.
 *
 * It creates and drops its own scratch database, so it never touches real data.
 *
 * Usage (PostgreSQL must be reachable):
 *   node tests/setup.test.js
 *   PGHOST=localhost PGUSER=postgres PGPASSWORD=... node tests/setup.test.js
 */
import { spawn } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ADMIN_URL = process.env.PG_ADMIN_URL
  || `postgresql://${process.env.PGUSER || 'postgres'}:${process.env.PGPASSWORD || 'postgres'}@${process.env.PGHOST || 'localhost'}:${process.env.PGPORT || '5432'}/postgres`;

const SCRATCH_DB = `cics_setup_test_${Date.now()}`;
const PORT = Number(process.env.SETUP_TEST_PORT || 3500);
const BASE = `http://localhost:${PORT}`;
const SETUP_TOKEN = 'setup-test-token-0123456789';
// The founding account has one fixed address; the server rejects anything else.
const SETUP_EMAIL = 'superadmincics@g.batstate-u.edu.ph';
const ADMIN = {
  firstName: 'First',
  lastName: 'Superadmin',
  email: SETUP_EMAIL,
  username: `founder${Date.now()}`,
  password: 'Str0ngPassphrase!',
};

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

function section(title) {
  console.log(`\n${title}`);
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
  try { json = JSON.parse(text); } catch { /* non-JSON */ }
  return { status: res.status, json, text, headers: res.headers };
}

/** Minimal pg client without importing the app's pool (which caches config). */
async function withPg(sql, url = ADMIN_URL) {
  const { default: pg } = await import('pg');
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return await client.query(sql);
  } finally {
    await client.end();
  }
}

function runNode(args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, {
      cwd: ROOT,
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    child.on('error', reject);
    child.on('exit', (code) => resolve({ code, out }));
  });
}

async function waitForServer(timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${BASE}/api/health`);
      if (res.ok) return true;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

async function main() {
  console.log('\nCICS Connect — brand-new instance test');
  console.log(`  scratch db : ${SCRATCH_DB}`);
  console.log(`  port       : ${PORT}\n`);

  const dbUrl = ADMIN_URL.replace(/\/postgres(\?|$)/, `/${SCRATCH_DB}$1`);

  section('0. Provision an empty database');
  await withPg(`DROP DATABASE IF EXISTS ${SCRATCH_DB}`);
  await withPg(`CREATE DATABASE ${SCRATCH_DB}`);
  check('scratch database created', true);

  const migrated = await runNode(['database/migrate.js'], { DATABASE_URL: dbUrl });
  check('schema migration applied', migrated.code === 0, migrated.out.slice(-300));

  section('1. The database really is empty');
  const tables = [
    ['users', 'SELECT COUNT(*)::int AS n FROM users'],
    ['products', 'SELECT COUNT(*)::int AS n FROM products'],
    ['product_variants', 'SELECT COUNT(*)::int AS n FROM product_variants'],
    ['orders', 'SELECT COUNT(*)::int AS n FROM orders'],
    ['order_items', 'SELECT COUNT(*)::int AS n FROM order_items'],
    ['notifications', 'SELECT COUNT(*)::int AS n FROM notifications'],
    ['devices', 'SELECT COUNT(*)::int AS n FROM devices'],
    ['network_incidents', 'SELECT COUNT(*)::int AS n FROM network_incidents'],
    ['cart_items', 'SELECT COUNT(*)::int AS n FROM cart_items'],
    ['organizations', 'SELECT COUNT(*)::int AS n FROM organizations WHERE name IS NOT NULL AND name NOT IN (\'\')'],
  ];
  for (const [label, sql] of tables) {
    const { rows } = await withPg(sql, dbUrl);
    check(`${label} table is empty`, rows[0].n === 0, `n=${rows[0].n}`);
  }
  const superCount = await withPg("SELECT COUNT(*)::int AS n FROM users WHERE role = 'super_admin'", dbUrl);
  check('zero superadmins at start', superCount.rows[0].n === 0);

  section('2. Start the server against the empty database');
  const child = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      DATABASE_URL: dbUrl,
      PORT: String(PORT),
      NODE_ENV: 'test',
      SETUP_TOKEN,
      // The server's founding-address default and this suite's constant had
      // drifted apart; pass the address explicitly so the test is self-contained.
      SETUP_EMAIL,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverLog = '';
  child.stdout.on('data', (d) => { serverLog += d; });
  child.stderr.on('data', (d) => { serverLog += d; });

  try {
    const up = await waitForServer();
    check('server booted on an empty database', up, serverLog.slice(-300));
    if (!up) throw new Error('server did not start');

    section('3. Public surface works while empty (no crashes, no fake data)');
    const products = await api('/api/products');
    check('GET /api/products 200', products.status === 200);
    check('catalogue is empty', products.json?.data?.length === 0, `len=${products.json?.data?.length}`);

    // /api/home is auth-gated, so anonymous access is 401 by design; the real
    // check is that it renders for a signed-in student on an empty catalogue,
    // which section 8 covers after setup creates the first account.
    const homepageAnon = await api('/api/home');
    check('GET /api/home requires auth (401)', homepageAnon.status === 401, `got ${homepageAnon.status}`);

    const loginEmpty = await api('/api/auth/login', {
      method: 'POST', body: { identifier: 'nobody@cics.edu.ph', password: 'whatever123', expectedRole: 'student' },
    });
    check('login on empty database fails cleanly (401)', loginEmpty.status === 401);

    section('4. Setup status is open exactly once');
    const status0 = await api('/api/setup/status');
    check('setup status 200', status0.status === 200);
    check('setup allowed = true', status0.json?.data?.allowed === true);
    check('setup reports token required', status0.json?.data?.tokenRequired === true);

    section('5. Setup guards');
    const noToken = await api('/api/setup/superadmin', {
      method: 'POST', body: { ...ADMIN, token: '' },
    });
    // 403 rather than 422: the token gate runs before field validation so the
    // validator cannot be probed without the token.
    check('missing token rejected (403)', noToken.status === 403, `got ${noToken.status}`);

    const badToken = await api('/api/setup/superadmin', {
      method: 'POST', body: { ...ADMIN, token: 'not-the-right-token' },
    });
    check('wrong token rejected (403)', badToken.status === 403, `got ${badToken.status}`);

    const weak = await api('/api/setup/superadmin', {
      method: 'POST', body: { ...ADMIN, token: SETUP_TOKEN, password: 'abc' },
    });
    check('weak password rejected (422)', weak.status === 422, `got ${weak.status}`);
    check('weak password response names the field',
      Boolean(weak.json?.error?.fields?.password), JSON.stringify(weak.json?.error ?? {}));

    const noEmail = await api('/api/setup/superadmin', {
      method: 'POST', body: { ...ADMIN, token: SETUP_TOKEN, email: '' },
    });
    check('missing email rejected (422)', noEmail.status === 422, `got ${noEmail.status}`);

    // The founding account is bound to one address. A valid-looking but wrong
    // address must be refused, otherwise anyone who guesses the token could
    // install themselves as super admin under their own identity.
    const wrongEmail = await api('/api/setup/superadmin', {
      method: 'POST', body: { ...ADMIN, token: SETUP_TOKEN, email: 'attacker@example.com' },
    });
    check('non-authorised email rejected (400)', wrongEmail.status === 400, `got ${wrongEmail.status}`);
    check('rejection names the required address',
      String(wrongEmail.json?.error?.message ?? '').includes(SETUP_EMAIL),
      JSON.stringify(wrongEmail.json?.error ?? {}));

    const stillEmpty = await withPg('SELECT COUNT(*)::int AS n FROM users', dbUrl);
    check('rejected attempts created no users', stillEmpty.rows[0].n === 0, `n=${stillEmpty.rows[0].n}`);

    section('6. Successful setup');
    const created = await api('/api/setup/superadmin', {
      method: 'POST', body: { ...ADMIN, token: SETUP_TOKEN },
    });
    check('valid setup accepted (201)', created.status === 201, JSON.stringify(created.json?.error ?? ''));
    check('setup returns a session token', typeof created.json?.data?.token === 'string');
    check('setup returns the created user', created.json?.data?.user?.email === ADMIN.email);
    check('created user is a super_admin', created.json?.data?.user?.role === 'super_admin');

    const rows = await withPg(`SELECT password_hash, role, email FROM users WHERE email = '${ADMIN.email}'`, dbUrl);
    check('exactly one user row created', rows.rowCount === 1);
    check('password stored as bcrypt hash, never plaintext',
      /^\$2[aby]\$/.test(rows.rows[0]?.password_hash ?? '')
      && rows.rows[0]?.password_hash !== ADMIN.password);
    check('hash cost factor is 12', /^\$2[aby]\$12\$/.test(rows.rows[0]?.password_hash ?? ''));

    section('7. Setup closes itself');
    const status1 = await api('/api/setup/status');
    check('setup allowed = false afterwards', status1.json?.data?.allowed === false);

    const second = await api('/api/setup/superadmin', {
      method: 'POST', body: { ...ADMIN, token: SETUP_TOKEN },
    });
    check('second setup attempt refused (409)', second.status === 409, `got ${second.status}`);

    const count = await withPg("SELECT COUNT(*)::int AS n FROM users WHERE role = 'super_admin'", dbUrl);
    check('still exactly one superadmin', count.rows[0].n === 1, `n=${count.rows[0].n}`);

    section('8. The created account actually works');
    const login = await api('/api/auth/login', {
      method: 'POST', body: { identifier: ADMIN.email, password: ADMIN.password, expectedRole: 'super_admin' },
    });
    check('created superadmin can log in (200)', login.status === 200, `got ${login.status}`);
    const token = login.json?.data?.token;
    check('login returned a token', typeof token === 'string' && token.length === 64);

    const me = await api('/api/auth/me', { token });
    check('GET /api/auth/me 200', me.status === 200);
    check('me reports super_admin', me.json?.data?.role === 'super_admin');

    const home = await api('/api/home', { token });
    check('student home renders on an empty catalogue (200)', home.status === 200, `got ${home.status}`);
    check('student home reports zero featured products',
      (home.json?.data?.featured?.length ?? -1) === 0, JSON.stringify(home.json?.data ?? {}).slice(0, 160));

    const users = await api('/api/admin/users', { token });
    check('superadmin reaches user management (200)', users.status === 200);

    const network = await api('/api/admin/network/summary', { token });
    check('superadmin reaches network module (200)', network.status === 200);

    const dash = await api('/api/admin/dashboard/summary', { token });
    check('dashboard renders on a brand-new instance (200)', dash.status === 200);
    check('dashboard order total starts at 0', dash.json?.data?.totalOrders === 0,
      JSON.stringify(dash.json?.data ?? {}));
    check('dashboard sales start at 0', dash.json?.data?.totalSales === 0);
    check('dashboard product count starts at 0', dash.json?.data?.products === 0);
  } finally {
    section('9. Clean up');
    child.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 600));
    try {
      await withPg(`DROP DATABASE IF EXISTS ${SCRATCH_DB}`);
      check('scratch database dropped', true);
    } catch (err) {
      check('scratch database dropped', false, err.message);
    }
  }

  console.log('\n' + '─'.repeat(56));
  console.log(`RESULT: ${passed} passed, ${failed} failed`);
  if (failed) {
    console.log('\nFailures:');
    failures.forEach((f) => console.log(`  • ${f}`));
  }
  console.log('─'.repeat(56) + '\n');
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error('Test run crashed:', err);
  process.exit(1);
});
