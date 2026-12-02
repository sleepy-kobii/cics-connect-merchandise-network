#!/usr/bin/env node
/**
 * Schema management at start-up — the DB_AUTO_MIGRATE switch.
 *
 * Default (unset / true): every cold start applies the idempotent schema and the
 * additive column migrations, exactly as every earlier release did. This suite
 * proves that default is preserved AND that the opt-out works:
 *
 *   DB_AUTO_MIGRATE=false → start-up NEVER issues DDL. It verifies the schema
 *   read-only and refuses to serve with SCHEMA_BEHIND until an operator has run
 *   `npm run db:migrate`. This is how a production deployment can separate
 *   migration execution from ordinary application start-up.
 *
 * Checks, per dialect, against fixtures that are `main` @ 4e5d62f verbatim:
 *   1. guard on, old schema  → rejected with SCHEMA_BEHIND naming the gap;
 *      database fingerprint byte-identical before/after;
 *   2. guard off (default)   → start-up migrates (table + columns appear);
 *   3. guard on, up to date  → start-up succeeds, nothing changes;
 *   4. guard on, empty file  → rejected naming every table; nothing is created;
 *   5. the Vercel handler (api/index.js) answers 503 SCHEMA_BEHIND instead of a
 *      misleading "database not reachable";
 *   6. server/index.js exits at boot with the operator message.
 *
 * The PostgreSQL part runs only against a LOCAL server (PG_ADMIN_URL) and uses
 * its own scratch database. Production is never touched.
 */
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { readFileSync, mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import Database from 'better-sqlite3';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CHILD = join(ROOT, 'tests', 'helpers', 'startup-guard-child.mjs');
const SERVER = join(ROOT, 'server', 'index.js');
const OLD_SQLITE = join(ROOT, 'tests', 'fixtures', 'schema.main-4e5d62f.sql');
const OLD_PG = join(ROOT, 'tests', 'fixtures', 'schema.postgres.main-4e5d62f.sql');
const EXPECTED_TABLES = 21;
const PENDING = 12;

let passed = 0;
let failed = 0;
const failures = [];
const check = (name, cond, detail = '') => {
  if (cond) { passed++; console.log(`  PASS  ${name}`); }
  else { failed++; failures.push(name); console.log(`  FAIL  ${name}${detail ? ` ${detail}` : ''}`); }
};
const section = (title) => console.log(`\n${title}`);
const baseEnv = { ...process.env, DATABASE_URL: '' };
delete baseEnv.DB_AUTO_MIGRATE;

const runChild = (env) => {
  const r = spawnSync(process.execPath, [CHILD], { cwd: ROOT, encoding: 'utf8', env: { ...baseEnv, ...env } });
  try { return JSON.parse(r.stdout.trim().split('\n').pop()); }
  catch { return { outcome: 'unparseable', stdout: r.stdout, stderr: r.stderr, status: r.status }; }
};
const isReject = (o) => o?.outcome === 'rejected' && o?.code === 'SCHEMA_BEHIND' && o?.name === 'SchemaBehindError';

/* ----------------------------------------------------------------- SQLite */
function fingerprintSqlite(path) {
  if (!existsSync(path)) return 'missing';
  const db = new Database(path, { readonly: true });
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((r) => r.name);
  const fp = {
    schema_version: db.pragma('schema_version', { simple: true }),
    master: db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").all(),
    columns: Object.fromEntries(tables.map((t) => [t, db.prepare(`PRAGMA table_info(${t})`).all()])),
  };
  db.close();
  return JSON.stringify(fp);
}
const tableCount = (path) => {
  if (!existsSync(path)) return 0;
  const db = new Database(path, { readonly: true });
  const n = db.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").get().c;
  db.close();
  return n;
};

const tmp = mkdtempSync(join(tmpdir(), 'cics-guard-'));
const OLD_DB = join(tmp, 'old.db');

console.log('\nCICS Connect — DB_AUTO_MIGRATE start-up guard');
section('SQLite');
{
  const db = new Database(OLD_DB);
  db.exec(readFileSync(OLD_SQLITE, 'utf8'));
  db.close();
  check('fixture is the old schema (20 tables)', tableCount(OLD_DB) === EXPECTED_TABLES - 1);

  const before = fingerprintSqlite(OLD_DB);
  const r1 = runChild({ GUARD_MODE: 'init', DB_AUTO_MIGRATE: 'false', DB_PATH: OLD_DB });
  check('guard on + old schema → start-up is refused with SCHEMA_BEHIND', isReject(r1), JSON.stringify(r1).slice(0, 200));
  check('rejection names the missing table and the pending columns',
    /1 table\(s\) missing \(incident_events\)/.test(r1?.message ?? '') && new RegExp(`${PENDING} column\\(s\\) pending`).test(r1?.message ?? '')
    && /users\.must_change_password/.test(r1?.message ?? ''), String(r1?.message));
  check('rejection tells the operator what to do', /DB_AUTO_MIGRATE=false/.test(r1?.message ?? '') && /npm run db:migrate/.test(r1?.message ?? ''));
  check('refused start-up changed nothing (fingerprint identical)', fingerprintSqlite(OLD_DB) === before);

  const r5 = runChild({ GUARD_MODE: 'handler', DB_AUTO_MIGRATE: 'false', DB_PATH: OLD_DB });
  check('Vercel handler answers 503 SCHEMA_BEHIND (not "database not reachable")', r5?.status === 503 && r5?.body?.error?.code === 'SCHEMA_BEHIND', JSON.stringify(r5).slice(0, 200));
  check('handler response does not leak schema details', !/incident_events|must_change_password/.test(r5?.body?.error?.message ?? ''));
  check('handler refusal changed nothing (fingerprint identical)', fingerprintSqlite(OLD_DB) === before);

  const boot = spawnSync(process.execPath, ['-r', 'dotenv/config', SERVER], { cwd: ROOT, encoding: 'utf8', env: { ...baseEnv, DB_AUTO_MIGRATE: 'false', DB_PATH: OLD_DB, PORT: '0' }, timeout: 20000 });
  check('server/index.js fails at boot with the operator message', boot.status !== 0 && /SCHEMA_BEHIND|schema is behind this build/.test(boot.stderr + boot.stdout), (boot.stderr + boot.stdout).slice(-160));
  check('failed boot changed nothing (fingerprint identical)', fingerprintSqlite(OLD_DB) === before);

  const r2 = runChild({ GUARD_MODE: 'init', DB_PATH: OLD_DB });
  check('default (unset) still migrates on start-up — existing behaviour preserved', r2?.outcome === 'ok', JSON.stringify(r2).slice(0, 200));
  const migrated = fingerprintSqlite(OLD_DB);
  check('default start-up created the table and added the columns', tableCount(OLD_DB) === EXPECTED_TABLES && migrated !== before);

  const r3 = runChild({ GUARD_MODE: 'init', DB_AUTO_MIGRATE: 'false', DB_PATH: OLD_DB });
  check('guard on + up-to-date schema → start-up succeeds', r3?.outcome === 'ok', JSON.stringify(r3).slice(0, 200));
  check('successful guarded start-up changed nothing', fingerprintSqlite(OLD_DB) === migrated);

  const EMPTY_DB = join(tmp, 'empty.db');
  const r4 = runChild({ GUARD_MODE: 'init', DB_AUTO_MIGRATE: 'false', DB_PATH: EMPTY_DB });
  check('guard on + empty database → refused, naming every missing table', isReject(r4) && new RegExp(`${EXPECTED_TABLES} table\\(s\\) missing`).test(r4?.message ?? ''), String(r4?.message).slice(0, 120));
  check('refused start-up created no tables in the empty database', tableCount(EMPTY_DB) === 0);
}
rmSync(tmp, { recursive: true, force: true });

/* -------------------------------------------------------------- PostgreSQL */
const ADMIN_URL = process.env.PG_ADMIN_URL
  || 'postgresql://postgres:postgres@localhost:5432/postgres';
const isLocal = /^postgresql:\/\/[^@]*@(localhost|127\.0\.0\.1)(:|\/)/.test(ADMIN_URL);

section('PostgreSQL');
if (!isLocal) {
  console.log('  SKIP  PG_ADMIN_URL is not a local server; this suite never touches a remote database.');
} else {
  const { default: pg } = await import('pg');
  const SCRATCH = `cics_guard_test_${Date.now()}`;
  const SCRATCH_URL = ADMIN_URL.replace(/\/postgres(\?|$)/, `/${SCRATCH}$1`);
  const withAdmin = async (sql) => {
    const c = new pg.Client({ connectionString: ADMIN_URL });
    await c.connect();
    try { return await c.query(sql); } finally { await c.end(); }
  };
  const fingerprintPg = async () => {
    const c = new pg.Client({ connectionString: SCRATCH_URL });
    await c.connect();
    try {
      const columns = (await c.query("SELECT table_name, column_name, data_type FROM information_schema.columns WHERE table_schema = 'public' ORDER BY 1, 2")).rows;
      const tables = (await c.query("SELECT c.relname, c.relrowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r' ORDER BY 1")).rows;
      return JSON.stringify({ columns, tables });
    } finally { await c.end(); }
  };
  try {
    await withAdmin(`DROP DATABASE IF EXISTS ${SCRATCH}`);
    await withAdmin(`CREATE DATABASE ${SCRATCH}`);
    const c = new pg.Client({ connectionString: SCRATCH_URL });
    await c.connect();
    await c.query(readFileSync(OLD_PG, 'utf8'));
    await c.end();
    check('scratch database created with the old (main @ 4e5d62f) schema', true, SCRATCH);

    const before = await fingerprintPg();
    const r1 = runChild({ GUARD_MODE: 'init', DB_AUTO_MIGRATE: 'false', DATABASE_URL: SCRATCH_URL });
    check('guard on + old schema → start-up refused with SCHEMA_BEHIND', isReject(r1), JSON.stringify(r1).slice(0, 200));
    check('rejection names the gap', /1 table\(s\) missing \(incident_events\)/.test(r1?.message ?? '') && new RegExp(`${PENDING} column\\(s\\) pending`).test(r1?.message ?? ''));
    check('refused start-up issued no DDL (fingerprint identical)', await fingerprintPg() === before);

    const r2 = runChild({ GUARD_MODE: 'init', DATABASE_URL: SCRATCH_URL });
    check('default (unset) still migrates on start-up — existing behaviour preserved', r2?.outcome === 'ok', JSON.stringify(r2).slice(0, 200));
    const migrated = await fingerprintPg();
    const tables = JSON.parse(migrated).tables;
    check('default start-up created incident_events with RLS enabled', tables.length === EXPECTED_TABLES && tables.some((t) => t.relname === 'incident_events' && t.relrowsecurity === true));

    // Drop RLS to prove the guarded start-up also notices a protection gap.
    await withScratchDropRls();
    async function withScratchDropRls() {
      const k = new pg.Client({ connectionString: SCRATCH_URL });
      await k.connect();
      try { await k.query('ALTER TABLE incident_events DISABLE ROW LEVEL SECURITY'); } finally { await k.end(); }
    }
    const r3 = runChild({ GUARD_MODE: 'init', DB_AUTO_MIGRATE: 'false', DATABASE_URL: SCRATCH_URL });
    check('guard on + RLS disabled on incident_events → refused (schema protection gap)', isReject(r3) && /Row Level Security is not enabled/.test(r3?.message ?? ''), String(r3?.message).slice(0, 140));
    const r2b = runChild({ GUARD_MODE: 'init', DATABASE_URL: SCRATCH_URL });
    const r4 = runChild({ GUARD_MODE: 'init', DB_AUTO_MIGRATE: 'false', DATABASE_URL: SCRATCH_URL });
    check('after the default start-up re-enables RLS, the guarded start-up succeeds', r2b?.outcome === 'ok' && r4?.outcome === 'ok', JSON.stringify(r4).slice(0, 160));
  } catch (err) {
    check('PostgreSQL part ran without errors', false, err.message);
  } finally {
    try { await withAdmin(`DROP DATABASE IF EXISTS ${SCRATCH}`); console.log(`  (scratch database ${SCRATCH} dropped)`); } catch { /* best effort */ }
  }
}

console.log(`\nRESULT: ${passed} passed, ${failed} failed${failures.length ? ` — ${failures.join('; ')}` : ''}`);
process.exit(failed ? 1 : 0);
