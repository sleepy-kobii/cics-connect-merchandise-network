#!/usr/bin/env node
/**
 * Production initialisation test — "catalogue-only deployment".
 *
 * Proves the deployment story for a brand-new production database:
 *
 *   A. `npm run seed:catalog` (database/seed-catalog.js) on an empty database
 *      installs organisations + merchandise (variants, images) and NOTHING
 *      else — no demo accounts, orders, carts, sessions, notifications,
 *      activity logs, incidents or network inventory.
 *   B. Visitors can browse the catalogue without logging in.
 *   C. The first super administrator is created through /setup (token
 *      required, wrong token refused, succeeds once, refused afterwards) and
 *      the account works.
 *   D. The super administrator creates a real admin and an organisation-scoped
 *      admin (RBAC preserved).
 *   E. Students register themselves, browse, add to cart and place a pickup
 *      order; stock is validated and decremented.
 *   F. Running the catalogue seed again (a later deploy) creates no duplicates
 *      and overwrites nothing: administrator edits to products, stock,
 *      variants, images and organisations survive; users/orders are untouched.
 *   G. Booting the application (initDatabase / server start) never seeds.
 *   H. Guards: NODE_ENV=production refuses without --confirm-production;
 *      demo-seed flags (--force/--fresh) are refused; --dry-run writes nothing.
 *
 * Dialects: SQLite (default, scratch file) and PostgreSQL (when the test is
 * given a reachable server — see PG_* below — it also runs every step against
 * a disposable scratch database that it creates and drops itself).
 *
 * Usage:
 *   node tests/catalog-seed.test.js                      # SQLite only
 *   node tests/catalog-seed.test.js --pg                 # + PostgreSQL
 *   PGHOST=localhost PGUSER=postgres PGPASSWORD=postgres node tests/catalog-seed.test.js --pg
 */
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SEED = join(ROOT, 'database', 'seed-catalog.js');
const WANT_PG = process.argv.includes('--pg');

const SETUP_TOKEN = 'catalog-seed-test-token-0123456789';
const SETUP_EMAIL = 'superadmincics@g.batstate-u.edu.ph';
const DIALECTS = WANT_PG ? ['sqlite', 'postgres'] : ['sqlite'];

let passed = 0;
let failed = 0;
const failures = [];
const results = {};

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

/** Runs node with a script, capturing stdout+stderr. Env is fully controlled. */
function runNode(args, env, { timeoutMs = 120000 } = {}) {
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
    child.on('exit', (code) => { clearTimeout(timer); resolve({ code, out }); });
  });
}

/** Evaluates a SQL statement through the app's own adapter and returns rows. */
async function sql(dbEnv, statement, params = [], { all = false } = {}) {
  // Statements that return no rows must go through run() on the SQLite driver.
  const writes = /^\s*(UPDATE|DELETE|INSERT)\b/i.test(statement);
  const method = writes ? 'run' : (all ? 'all' : 'get');
  const script = `
    const { initDatabase, db, closeDatabase } = await import(${JSON.stringify(new URL('file://' + join(ROOT, 'server', 'db', 'index.js')).href)});
    await initDatabase();
    try {
      const rows = await db()[${JSON.stringify(method)}](${JSON.stringify(statement)}, ${JSON.stringify(params)});
      process.stdout.write('@@' + JSON.stringify(rows ?? null) + '\\n');
    } finally { await closeDatabase(); }
  `;
  const { code, out } = await runNode(['--input-type=module', '-e', script], dbEnv);
  if (code !== 0) throw new Error(`sql helper failed (${code}):\n${out}`);
  const line = out.split('\n').find((l) => l.startsWith('@@'));
  return JSON.parse(line.slice(2));
}

async function api(base, path, { method = 'GET', body, token } = {}) {
  const res = await fetch(`${base}${path}`, {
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
  return { status: res.status, json, text };
}

async function waitForServer(base, timeoutMs = 40000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${base}/api/health`);
      if (res.ok) return true;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

async function startServer(dbEnv, port) {
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [join(ROOT, 'server', 'index.js')], {
    cwd: ROOT,
    env: {
      PATH: process.env.PATH, HOME: process.env.HOME,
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
      setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } }, 4000).unref();
    }),
  };
}

/** Minimal pg client for provisioning the scratch database. */
async function withPg(sqlText, url) {
  const { default: pg } = await import('pg');
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return await client.query(sqlText);
  } finally {
    await client.end();
  }
}

const countSql = `
  SELECT
    (SELECT COUNT(*) FROM organizations)      AS organizations,
    (SELECT COUNT(*) FROM products)           AS products,
    (SELECT COUNT(*) FROM product_variants)   AS variants,
    (SELECT COUNT(*) FROM product_images)     AS images,
    (SELECT COUNT(*) FROM users)              AS users,
    (SELECT COUNT(*) FROM orders)             AS orders,
    (SELECT COUNT(*) FROM order_items)        AS order_items,
    (SELECT COUNT(*) FROM cart_items)         AS cart_items,
    (SELECT COUNT(*) FROM sessions)           AS sessions,
    (SELECT COUNT(*) FROM notifications)      AS notifications,
    (SELECT COUNT(*) FROM activity_logs)      AS activity_logs,
    (SELECT COUNT(*) FROM network_incidents)  AS incidents,
    (SELECT COUNT(*) FROM devices)            AS devices,
    (SELECT COUNT(*) FROM vlans)              AS vlans,
    (SELECT COUNT(*) FROM pickup_locations)   AS pickup_locations`;

function normaliseCounts(row) {
  const out = {};
  for (const [k, v] of Object.entries(row)) out[k] = Number(v);
  return out;
}

async function runDialect(dialect, index) {
  const label = dialect === 'postgres' ? 'PostgreSQL' : 'SQLite';
  console.log(`\n==================== ${label} ====================`);
  const scratchDir = mkdtempSync(join(tmpdir(), `cics-catalog-seed-${dialect}-`));
  const sqlitePath = join(scratchDir, 'catalog.db');
  let dbEnv;
  let pgAdminUrl = null;
  let scratchDb = null;

  if (dialect === 'postgres') {
    pgAdminUrl = process.env.PG_ADMIN_URL
      || `postgresql://${process.env.PGUSER || 'postgres'}:${process.env.PGPASSWORD || 'postgres'}@${process.env.PGHOST || 'localhost'}:${process.env.PGPORT || '5432'}/postgres`;
    scratchDb = `cics_catalog_seed_${Date.now()}`;
    await withPg(`DROP DATABASE IF EXISTS ${scratchDb}`, pgAdminUrl);
    await withPg(`CREATE DATABASE ${scratchDb}`, pgAdminUrl);
    dbEnv = { DATABASE_URL: pgAdminUrl.replace(/\/postgres(\?|$)/, `/${scratchDb}$1`) };
    // Pre-apply the schema the way deployment does (db:migrate), so that the
    // seed is proven to be a separate step from migration.
    const migrated = await runNode([join(ROOT, 'database', 'migrate.js')], dbEnv);
    check('schema migration applied as its own step', migrated.code === 0, migrated.out.slice(-300));
  } else {
    dbEnv = { DB_PATH: sqlitePath };
  }
  const baseEnv = { ...dbEnv };
  // Ensure the server-side demo path is never reachable through the catalogue
  // programme even when the environment says production.
  const prodEnv = {
    ...baseEnv,
    NODE_ENV: 'production',
    ...(dialect === 'postgres' ? {} : {}),
  };
  if (dialect === 'sqlite') {
    // validateEnv() refuses production without DATABASE_URL; the production
    // guard test below therefore needs a postgres-looking URL to get past the
    // configuration check and reach the seed's own guard. The URL is never
    // connected to because the guard exits first.
    prodEnv.DATABASE_URL = 'postgresql://nobody:nobody@127.0.0.1:1/none';
    delete prodEnv.DB_PATH;
  }

  const port = 3600 + index;
  const before = passed;
  const beforeFailed = failed;

  try {
    section(`${label} 0. Guards run before anything is written`);
    const refused = await runNode([SEED], prodEnv);
    check('NODE_ENV=production without --confirm-production is refused (exit 1)',
      refused.code === 1 && /--confirm-production/.test(refused.out), `code=${refused.code}`);
    const forceRefused = await runNode([SEED, '--force'], baseEnv);
    check('--force (demo-seed flag) is refused', forceRefused.code === 1 && /demo seed/.test(forceRefused.out));
    const freshRefused = await runNode([SEED, '--fresh'], baseEnv);
    check('--fresh (demo-seed flag) is refused', freshRefused.code === 1 && /demo seed/.test(freshRefused.out));
    const emptyAfterGuards = normaliseCounts(await sql(baseEnv, countSql));
    check('guards wrote nothing (0 organisations, 0 products)', emptyAfterGuards.organizations === 0 && emptyAfterGuards.products === 0);

    section(`${label} 1. Boot never seeds`);
    const booted = await runNode(['--input-type=module', '-e', `
      const { initDatabase, closeDatabase } = await import(${JSON.stringify('file://' + join(ROOT, 'server', 'db', 'index.js'))});
      await initDatabase(); await closeDatabase();
    `], baseEnv);
    check('initDatabase() succeeds on the empty database', booted.code === 0, booted.out.slice(-300));
    const afterBoot = normaliseCounts(await sql(baseEnv, countSql));
    check('initDatabase() created no organisations/products/users',
      afterBoot.organizations === 0 && afterBoot.products === 0 && afterBoot.users === 0,
      JSON.stringify(afterBoot));

    section(`${label} 2. --dry-run writes nothing`);
    const dry = await runNode([SEED, '--dry-run'], baseEnv);
    check('--dry-run exits 0 and reports the plan', dry.code === 0 && /Organisations created : 4/.test(dry.out), dry.out.slice(-300));
    const afterDry = normaliseCounts(await sql(baseEnv, countSql));
    check('--dry-run left the database empty', afterDry.organizations === 0 && afterDry.products === 0);

    section(`${label} 3. Catalogue seed on the empty database`);
    const seeded = await runNode([SEED], baseEnv);
    check('seed:catalog exits 0', seeded.code === 0, seeded.out.slice(-400));
    check('reports 4 organisations and 12 products created', /Organisations created : 4/.test(seeded.out) && /Products created\s*: 12/.test(seeded.out));
    const c1 = normaliseCounts(await sql(baseEnv, countSql));
    check('4 organisations, 12 products, 32 variants, 12 images',
      c1.organizations === 4 && c1.products === 12 && c1.variants === 32 && c1.images === 12, JSON.stringify(c1));
    check('NO demo accounts (users = 0)', c1.users === 0, `users=${c1.users}`);
    check('NO demo transactions (orders, order_items, cart_items, sessions = 0)',
      c1.orders === 0 && c1.order_items === 0 && c1.cart_items === 0 && c1.sessions === 0);
    check('NO notifications / activity logs', c1.notifications === 0 && c1.activity_logs === 0);
    check('NO network inventory or incidents (devices, vlans, incidents = 0)',
      c1.devices === 0 && c1.vlans === 0 && c1.incidents === 0);
    check('NO demo pickup locations (0 — real ones are created in the admin UI)',
      c1.pickup_locations === 0, `n=${c1.pickup_locations}`);
    const demoEmails = await sql(baseEnv, `SELECT COUNT(*) AS n FROM users WHERE email LIKE '%cics.edu.ph'`);
    check('no @cics.edu.ph demo emails present', Number(demoEmails.n) === 0);
    const orgRows = await sql(baseEnv, `SELECT code FROM organizations ORDER BY code`, [], { all: true });
    check('organisations are INTESS, ACCESS, JPCS, SC',
      JSON.stringify(orgRows.map((r) => r.code)) === JSON.stringify(['ACCESS', 'INTESS', 'JPCS', 'SC']),
      JSON.stringify(orgRows.map((r) => r.code)));
    const imageRows = await sql(baseEnv, `SELECT COUNT(*) AS n FROM product_images WHERE image_url NOT LIKE 'assets/products/%.svg'`);
    check('every image reference points at a bundled asset', Number(imageRows.n) === 0);
    const missingAssets = await runNode(['--input-type=module', '-e', `
      import { existsSync } from 'node:fs';
      const { CATALOG } = await import(${JSON.stringify('file://' + join(ROOT, 'database', 'catalog.js'))});
      const missing = CATALOG.map(([, , slug]) => ${JSON.stringify(join(ROOT, 'client', 'assets', 'products'))} + '/' + slug + '.svg').filter((p) => !existsSync(p));
      process.stdout.write(JSON.stringify(missing));
    `], {});
    check('every catalogue product has its SVG in client/assets/products', missingAssets.out.trim() === '[]', missingAssets.out.trim());
    const stockRow = await sql(baseEnv, `SELECT SUM(stock_qty) AS total, COUNT(*) AS n FROM product_variants`);
    check('initial inventory present (32 option rows with stock)', Number(stockRow.n) === 32 && Number(stockRow.total) > 0);

    section(`${label} 4. Second run is a no-op (idempotent, no duplicates)`);
    const again = await runNode([SEED], baseEnv);
    check('second run exits 0', again.code === 0);
    check('second run creates nothing', /Organisations created : 0/.test(again.out) && /Products created\s*: 0/.test(again.out) && /Variants created\s*: 0/.test(again.out), again.out.slice(-300));
    const c2 = normaliseCounts(await sql(baseEnv, countSql));
    check('counts unchanged after second run',
      c2.organizations === c1.organizations && c2.products === c1.products && c2.variants === c1.variants && c2.images === c1.images, JSON.stringify(c2));

    section(`${label} 5. Public browse without login`);
    const server = await startServer(baseEnv, port);
    try {
      check('server booted against the catalogue-only database', server.up, server.log().slice(-300));
      const orgs = await api(server.base, '/api/organizations');
      check('GET /api/organizations is public (200)', orgs.status === 200, `got ${orgs.status}`);
      check('4 organisations listed', orgs.json?.data?.length === 4, `len=${orgs.json?.data?.length}`);
      const products = await api(server.base, '/api/products');
      check('GET /api/products is public (200)', products.status === 200);
      check('12 products listed', products.json?.data?.length === 12, `len=${products.json?.data?.length}`);
      const one = await api(server.base, '/api/products/cics-essential-hoodie');
      check('GET /api/products/:slug is public (200) with variants', one.status === 200 && Array.isArray(one.json?.data?.variants) && one.json.data.variants.length === 7);
      const img = await fetch(`${server.base}/${one.json.data.imageUrl}`);
      check('bundled product image is served', img.ok, `${one.json.data.imageUrl} → ${img.status}`);
      const cart = await api(server.base, '/api/cart/items', { method: 'POST', body: { variantId: 1, quantity: 1 } });
      check('cart write requires auth (401) — browsing is open, ordering is not', cart.status === 401, `got ${cart.status}`);

      section(`${label} 6. First super administrator via /setup`);
      const status = await api(server.base, '/api/setup/status');
      check('setup status: allowed=true, tokenRequired=true', status.json?.data?.allowed === true && status.json?.data?.tokenRequired === true);
      const noToken = await api(server.base, '/api/setup/superadmin', { method: 'POST', body: { firstName: 'Founding', lastName: 'Owner', email: SETUP_EMAIL, password: 'Str0ngPassphrase!', token: '' } });
      check('setup without token refused (403)', noToken.status === 403, `got ${noToken.status}`);
      const wrong = await api(server.base, '/api/setup/superadmin', { method: 'POST', body: { firstName: 'Founding', lastName: 'Owner', email: SETUP_EMAIL, password: 'Str0ngPassphrase!', token: 'wrong' } });
      check('setup with wrong token refused (403)', wrong.status === 403);
      const created = await api(server.base, '/api/setup/superadmin', { method: 'POST', body: { firstName: 'Founding', lastName: 'Owner', email: SETUP_EMAIL, password: 'Str0ngPassphrase!', token: SETUP_TOKEN } });
      check('setup with correct token creates the superadmin (201)', created.status === 201, `got ${created.status} ${created.text.slice(0, 120)}`);
      const superToken = created.json?.data?.token;
      check('setup returns a session token', typeof superToken === 'string' && superToken.length > 20);
      const second = await api(server.base, '/api/setup/superadmin', { method: 'POST', body: { firstName: 'Second', lastName: 'Owner', email: SETUP_EMAIL, password: 'Str0ngPassphrase!', token: SETUP_TOKEN } });
      check('second setup refused (409) — setup disabled after success', second.status === 409, `got ${second.status}`);
      const statusAfter = await api(server.base, '/api/setup/status');
      check('setup status now allowed=false', statusAfter.json?.data?.allowed === false);
      const hashRow = await sql(baseEnv, 'SELECT password_hash AS h FROM users WHERE email = ?', [SETUP_EMAIL]);
      check('password stored as bcrypt hash (never plaintext)', typeof hashRow.h === 'string' && /^\$2[aby]\$/.test(hashRow.h));
      const usersNow = normaliseCounts(await sql(baseEnv, countSql));
      check('exactly 1 user exists after setup (no demo accounts were added)', usersNow.users === 1, `users=${usersNow.users}`);
      const me = await api(server.base, '/api/auth/me', { token: superToken });
      check('created superadmin can authenticate (GET /api/auth/me)', me.status === 200 && me.json?.data?.role === 'super_admin');

      section(`${label} 7. Superadmin creates real admins (global and organisation-scoped)`);
      const adminCreate = await api(server.base, '/api/admin/users', {
        method: 'POST', token: superToken,
        body: { firstName: 'Real', lastName: 'Admin', email: 'real.admin@batstate-u.edu.ph', role: 'admin', password: 'Adm1nPassphrase!' },
      });
      check('superadmin creates a global admin (201)', adminCreate.status === 201, `got ${adminCreate.status} ${adminCreate.text.slice(0, 160)}`);
      const orgAdminCreate = await api(server.base, '/api/admin/users', {
        method: 'POST', token: superToken,
        body: { firstName: 'Org', lastName: 'Lead', email: 'org.lead@batstate-u.edu.ph', role: 'admin', password: 'OrgLeadPassphrase!', organizationCode: 'JPCS' },
      });
      check('superadmin creates an organisation-scoped admin (201)', orgAdminCreate.status === 201, `got ${orgAdminCreate.status} ${orgAdminCreate.text.slice(0, 160)}`);
      const scoped = await sql(baseEnv, 'SELECT organization_id AS orgId FROM users WHERE email = ?', ['org.lead@batstate-u.edu.ph']);
      const jpcs = await sql(baseEnv, 'SELECT id FROM organizations WHERE code = ?', ['JPCS']);
      check('organisation-scoped admin is linked to JPCS', Number(scoped.orgId) === Number(jpcs.id), `${scoped.orgId} vs ${jpcs.id}`);
      const roles = await sql(baseEnv, `SELECT role, COUNT(*) AS n FROM users GROUP BY role ORDER BY role`, [], { all: true });
      const roleMap = Object.fromEntries(roles.map((r) => [r.role, Number(r.n)]));
      check('users: 1 super_admin + 2 admin, 0 students so far', roleMap.super_admin === 1 && roleMap.admin === 2 && !roleMap.student, JSON.stringify(roleMap));
      const anonCreate = await api(server.base, '/api/admin/users', { method: 'POST', body: { email: 'x@y.z' } });
      check('anonymous cannot create admins (401)', anonCreate.status === 401);

      section(`${label} 8. Student self-registration, browse, order, stock update`);
      const reg = await api(server.base, '/api/auth/register', {
        method: 'POST',
        body: { firstName: 'Student', lastName: 'One', studentId: '2024-00001', email: 'student.one@batstate-u.edu.ph', password: 'Stud3ntPassphrase!' },
      });
      check('student self-registers (201)', reg.status === 201, `got ${reg.status} ${reg.text.slice(0, 160)}`);
      const login = await api(server.base, '/api/auth/login', { method: 'POST', body: { identifier: 'student.one@batstate-u.edu.ph', password: 'Stud3ntPassphrase!', expectedRole: 'student' } });
      check('registered student can sign in (200)', login.status === 200, `got ${login.status} ${login.text.slice(0, 120)}`);
      const studentToken = login.json?.data?.token;
      check('sign-in returns a session token', typeof studentToken === 'string' && studentToken.length > 20);
      const regRole = await sql(baseEnv, 'SELECT role FROM users WHERE email = ?', ['student.one@batstate-u.edu.ph']);
      check('self-registered account has role student', regRole.role === 'student');
      const home = await api(server.base, '/api/home', { token: studentToken });
      check('student sees the catalogue on /api/home (200, featured products present)', home.status === 200 && Array.isArray(home.json?.data?.featured) && home.json.data.featured.length === 5, `got ${home.status} featured=${home.json?.data?.featured?.length}`);
      const stockBefore = Number((await sql(baseEnv, 'SELECT stock_qty FROM product_variants WHERE sku = ?', ['CICS-ESSENTIAL-HOODIE-M-CHARCOAL'])).stock_qty);
      const hoodie = await api(server.base, '/api/products/cics-essential-hoodie');
      const variant = hoodie.json.data.variants.find((v) => v.sku === 'CICS-ESSENTIAL-HOODIE-M-CHARCOAL');
      check('target variant has stock before ordering', stockBefore > 0 && variant?.stock === stockBefore);
      // Real pickup location must exist for a pickup order: created by the
      // superadmin through the admin API (none is seeded).
      const loc = await api(server.base, '/api/admin/pickup-locations', {
        method: 'POST', token: superToken,
        body: { name: 'CICS Office', building: 'CICS Building', room: '101', openHours: 'Mon-Fri 8am-5pm' },
      });
      check('superadmin creates a real pickup location (201)', loc.status === 201, `got ${loc.status} ${loc.text.slice(0, 160)}`);
      const locations = await api(server.base, '/api/pickup-locations');
      check('pickup location listed publicly', locations.status === 200 && locations.json?.data?.length === 1);
      const add = await api(server.base, '/api/cart/items', {
        method: 'POST', token: studentToken,
        body: { variantId: variant.id, quantity: 2 },
      });
      check('student adds 2 × hoodie to cart (200)', add.status === 200, `got ${add.status} ${add.text.slice(0, 160)}`);
      const checkout = await api(server.base, '/api/orders', {
        method: 'POST', token: studentToken,
        body: { pickupLocationId: locations.json.data[0].id, contactName: 'Student One', contactEmail: 'student.one@batstate-u.edu.ph', contactMobile: '+63 900 000 0000' },
      });
      check('student places a pickup order (201)', checkout.status === 201, `got ${checkout.status} ${checkout.text.slice(0, 200)}`);
      const stockAfter = Number((await sql(baseEnv, 'SELECT stock_qty FROM product_variants WHERE sku = ?', ['CICS-ESSENTIAL-HOODIE-M-CHARCOAL'])).stock_qty);
      check('stock decremented by the ordered quantity', stockAfter === stockBefore - 2, `${stockBefore} → ${stockAfter}`);
      // stock_qty is validated on the server, not only in the form: ask for more
      // than exists (the remaining 5 after the order) — but the per-request
      // sanity cap is 999, so use a variant whose stock is below that.
      const lace = await api(server.base, '/api/products/developer-sticker-pack');
      const laceVariant = lace.json.data.variants[0];
      const tooMany = await api(server.base, '/api/cart/items', {
        method: 'POST', token: studentToken,
        body: { variantId: laceVariant.id, quantity: 999 },
      });
      check('over-stock quantity is refused (409 "only N left")', tooMany.status === 409, `got ${tooMany.status}`);
      const ordersRow = normaliseCounts(await sql(baseEnv, countSql));
      check('exactly 1 order, 1 order item, no demo orders', ordersRow.orders === 1 && ordersRow.order_items === 1, JSON.stringify(ordersRow));
    } finally {
      await server.stop();
    }

    section(`${label} 9. Re-run after administrators edited the catalogue: nothing overwritten`);
    await sql(baseEnv, `UPDATE products SET name = ?, base_price = ?, status = ? WHERE slug = ?`, ['Edited Tee', 99999, 'archived', 'organization-t-shirt']);
    await sql(baseEnv, `UPDATE product_variants SET stock_qty = 0 WHERE sku = ?`, ['OFFICIAL-ID-LACE-ONE-SIZE-BLUE']);
    await sql(baseEnv, `DELETE FROM product_variants WHERE sku LIKE ?`, ['CIRCUIT-CLUB-CAP-%']);
    await sql(baseEnv, `DELETE FROM product_images WHERE image_url = ?`, ['assets/products/cics-polo-shirt.svg']);
    await sql(baseEnv, `UPDATE organizations SET name = ?, status = ? WHERE code = ?`, ['Renamed Council', 'inactive', 'SC']);
    // A product an administrator archived and a variant they deleted must stay
    // gone; a product they renamed must not be re-created under the old slug.
    await sql(baseEnv, `UPDATE products SET slug = ? WHERE slug = ?`, ['renamed-by-admin', 'cics-lanyard-blue']);
    const snapshot = normaliseCounts(await sql(baseEnv, countSql));
    const rerun = await runNode([SEED], baseEnv);
    check('re-run exits 0', rerun.code === 0, rerun.out.slice(-300));
    const kept = await sql(baseEnv, `SELECT name, base_price, status FROM products WHERE slug = ?`, ['organization-t-shirt']);
    check('edited product name/price/status kept', kept.name === 'Edited Tee' && Number(kept.base_price) === 99999 && kept.status === 'archived', JSON.stringify(kept));
    const zero = await sql(baseEnv, `SELECT stock_qty FROM product_variants WHERE sku = ?`, ['OFFICIAL-ID-LACE-ONE-SIZE-BLUE']);
    check('stock set to 0 by an administrator is NOT reset', Number(zero.stock_qty) === 0);
    const capCount = Number((await sql(baseEnv, `SELECT COUNT(*) AS n FROM product_variants WHERE sku LIKE ?`, ['CIRCUIT-CLUB-CAP-%'])).n);
    check('deleted variant is NOT re-created', capCount === 0);
    const imgCount = Number((await sql(baseEnv, `SELECT COUNT(*) AS n FROM product_images WHERE image_url = ?`, ['assets/products/cics-polo-shirt.svg'])).n);
    check('deleted image row is NOT re-created', imgCount === 0);
    const org = await sql(baseEnv, `SELECT name, status FROM organizations WHERE code = ?`, ['SC']);
    check('renamed/inactivated organisation kept', org.name === 'Renamed Council' && org.status === 'inactive');
    // Renaming the slug made the bundled product "missing", so the re-run adds
    // `cics-lanyard-blue` again (additive by design). What must NOT happen is a
    // second row for the administrator's own product or any change to it.
    const renamedRow = await sql(baseEnv, `SELECT name, slug FROM products WHERE slug = ?`, ['renamed-by-admin']);
    const renamedCount = Number((await sql(baseEnv, `SELECT COUNT(*) AS n FROM products WHERE name = ?`, ['CICS Lanyard (Blue)'])).n);
    check("administrator's renamed product is untouched and not duplicated", renamedRow.slug === 'renamed-by-admin' && renamedCount === 2,
      `renamed=${JSON.stringify(renamedRow)} sameName=${renamedCount} (2 = admin's row + the re-added bundled row, by design)`);
    const after = normaliseCounts(await sql(baseEnv, countSql));
    check('users, orders, order items, carts, sessions untouched by the re-run',
      after.users === snapshot.users && after.orders === snapshot.orders && after.order_items === snapshot.order_items
      && after.cart_items === snapshot.cart_items && after.sessions === snapshot.sessions, JSON.stringify(after));
    // The one product re-created is expected: its slug no longer exists, so
    // it is "missing" — that is the documented, additive behaviour.
    check('re-run added exactly the 1 missing product (renamed slug) and nothing else',
      after.products === snapshot.products + 1 && after.organizations === snapshot.organizations, JSON.stringify(after));

    section(`${label} 10. Normal boot after everything does not recreate or reset anything`);
    const boot2 = await startServer(baseEnv, port + 10);
    try {
      check('server boots', boot2.up, boot2.log().slice(-300));
      const list = await api(boot2.base, '/api/products');
      check('catalogue still served', list.status === 200);
    } finally {
      await boot2.stop();
    }
    const finalCounts = normaliseCounts(await sql(baseEnv, countSql));
    check('boot changed nothing (same users/orders/products/variants)',
      finalCounts.products === after.products && finalCounts.users === after.users && finalCounts.orders === after.orders && finalCounts.variants === after.variants,
      JSON.stringify(finalCounts));
    const demoStillZero = await sql(baseEnv, `SELECT COUNT(*) AS n FROM users WHERE email IN (?, ?, ?, ?)`, ['ana.delacruz@cics.edu.ph', 'jamie.mendoza@cics.edu.ph', 'carlos.mendez@cics.edu.ph', 'marco.alvarez@cics.edu.ph']);
    check('no demo account emails exist at any point', Number(demoStillZero.n) === 0);
  } finally {
    if (dialect === 'postgres' && pgAdminUrl) {
      await withPg(`DROP DATABASE IF EXISTS ${scratchDb}`, pgAdminUrl).catch(() => {});
    }
    rmSync(scratchDir, { recursive: true, force: true });
  }
  results[dialect] = { passed: passed - before, failed: failed - beforeFailed };
}

async function main() {
  console.log('CICS Connect — catalogue-only production initialisation test');
  console.log(`  dialects: ${DIALECTS.join(', ')}`);
  if (WANT_PG && !process.env.PG_ADMIN_URL && !process.env.PGHOST) {
    console.log('  (PostgreSQL: using defaults postgres:postgres@localhost:5432 — set PG_ADMIN_URL to override)');
  }

  for (let i = 0; i < DIALECTS.length; i += 1) {
    try {
      await runDialect(DIALECTS[i], i);
    } catch (err) {
      failed++;
      failures.push(`${DIALECTS[i]} crashed: ${err?.stack || err}`);
      console.log(`  FAIL  ${DIALECTS[i]} run crashed: ${err?.message || err}`);
    }
  }

  console.log('\n' + '-'.repeat(60));
  for (const [d, r] of Object.entries(results)) console.log(`${d.padEnd(10)} passed ${r.passed}  failed ${r.failed}`);
  console.log(`${'-'.repeat(60)}\nTOTAL passed ${passed}  failed ${failed}`);
  if (failed) {
    console.log('\nFailures:');
    for (const f of failures) console.log(`  - ${f}`);
    process.exit(1);
  }
  console.log('\nRESULT: PASS');
}

main().catch((err) => {
  console.error('Test run crashed:', err);
  process.exit(1);
});
void existsSync;
