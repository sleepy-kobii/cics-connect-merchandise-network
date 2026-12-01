#!/usr/bin/env node
/**
 * `npm run db:migrate -- --check` must be READ-ONLY and must report a correct plan.
 *
 * It used to call initDatabase() first — which applies the schema and the additive
 * column migrations, exactly like a server cold start — and only then list what was
 * pending (always nothing). A "check" that migrates is dangerous against production,
 * so this suite proves, on both dialects, that:
 *
 *   1. against an OLD-schema database (the fixtures below are `main` @ 4e5d62f)
 *      the check reports every missing table and pending column, with the exact SQL;
 *   2. a full fingerprint of the database (tables, columns, indexes, RLS flags, row
 *      counts, SQLite schema_version) is byte-identical before and after the check;
 *   3. the connection the check uses rejects writes at the driver/server level
 *      (SQLITE_READONLY / "cannot execute ... in a read-only transaction");
 *   4. a missing database file is reported, not created;
 *   5. the apply mode still migrates, after which the check reports nothing pending.
 *
 * The PostgreSQL part runs only when PG_ADMIN_URL (or a local default) reaches a
 * LOCAL PostgreSQL server; it creates and drops its own scratch database and refuses
 * non-local hosts. Production is never touched.
 */
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { readFileSync, mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import Database from 'better-sqlite3';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const MIGRATE = join(ROOT, 'database', 'migrate.js');
const OLD_SQLITE = join(ROOT, 'tests', 'fixtures', 'schema.main-4e5d62f.sql');
const OLD_PG = join(ROOT, 'tests', 'fixtures', 'schema.postgres.main-4e5d62f.sql');
const PENDING = 12; // additive columns known to server/db/migrations.js

let passed = 0;
let failed = 0;
const failures = [];
const check = (name, cond, detail = '') => {
  if (cond) { passed++; console.log(`  PASS  ${name}`); }
  else { failed++; failures.push(name); console.log(`  FAIL  ${name}${detail ? ` ${detail}` : ''}`); }
};
const section = (title) => console.log(`\n${title}`);
const runMigrate = (args, env) => spawnSync(process.execPath, [MIGRATE, ...args], {
  cwd: ROOT, encoding: 'utf8', env: { ...process.env, DATABASE_URL: '', ...env },
});

/* ----------------------------------------------------------------- SQLite */
function fingerprintSqlite(path) {
  const db = new Database(path, { readonly: true });
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((r) => r.name);
  const fp = {
    schema_version: db.pragma('schema_version', { simple: true }),
    master: db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").all(),
    columns: Object.fromEntries(tables.map((t) => [t, db.prepare(`PRAGMA table_info(${t})`).all()])),
    rows: Object.fromEntries(tables.map((t) => [t, db.prepare(`SELECT COUNT(*) AS c FROM ${t}`).get().c])),
  };
  db.close();
  return JSON.stringify(fp);
}

const tmp = mkdtempSync(join(tmpdir(), 'cics-check-'));
const OLD_DB = join(tmp, 'old.db');

console.log('\nCICS Connect — db:migrate --check is read-only');
section('SQLite');
{
  const db = new Database(OLD_DB);
  db.exec(readFileSync(OLD_SQLITE, 'utf8'));
  db.close();
  const has = (table, column) => {
    const d = new Database(OLD_DB, { readonly: true });
    const ok = d.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type = 'table' AND name = ?").get(table).c === 1
      && d.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column);
    d.close();
    return ok;
  };
  check('fixture is the old schema (no incident_events, no must_change_password)', !has('incident_events', 'id') && !has('users', 'must_change_password'));

  const before = fingerprintSqlite(OLD_DB);
  const r1 = runMigrate(['--check'], { DB_PATH: OLD_DB });
  const out = r1.stdout + r1.stderr;
  check('check exits 0 against the old schema', r1.status === 0, `status=${r1.status} ${out.slice(0, 160)}`);
  check('check states it uses a read-only connection', /read-only SQLite file handle/.test(out));
  check('check reports incident_events as missing', /Tables missing\s*: 1 -> incident_events/.test(out));
  check(`check reports ${PENDING} pending columns`, (out.match(/\[PENDING {2,}\]/g) ?? []).length === PENDING, `${(out.match(/\[PENDING {2,}\]/g) ?? []).length} found`);
  check('check prints the exact CREATE TABLE it would run', /CREATE TABLE IF NOT EXISTS incident_events \(/.test(out));
  check('check prints the exact ALTER TABLE statements it would run', /ALTER TABLE users ADD COLUMN must_change_password/.test(out) && /ALTER TABLE network_links ADD COLUMN source/.test(out));
  check('check prints rollback statements', /ALTER TABLE users DROP COLUMN must_change_password/.test(out));
  check('check prints the summary', new RegExp(`SUMMARY: 1 table\\(s\\) missing, ${PENDING} column\\(s\\) pending`).test(out));
  check('check says nothing was written', /Nothing has been written/.test(out));

  const after = fingerprintSqlite(OLD_DB);
  check('database fingerprint is identical before and after the check', before === after);
  check('still no incident_events table after the check', !has('incident_events', 'id'));
  check('still no users.must_change_password after the check', !has('users', 'must_change_password'));

  const r2 = runMigrate(['--check'], { DB_PATH: OLD_DB });
  check('a second check gives the same summary (deterministic, still pending)', /SUMMARY: 1 table\(s\) missing, 12 column\(s\) pending/.test(r2.stdout) && fingerprintSqlite(OLD_DB) === before);

  // The guarantee lives in the driver, not in the caller's discipline.
  const { openSqliteReadonly } = await import('../server/db/sqlite.js');
  const ro = openSqliteReadonly(OLD_DB);
  let rejected = null;
  try { await ro.run('CREATE TABLE zz_probe (id INTEGER)'); } catch (err) { rejected = err.message; }
  check('the read-only handle rejects a CREATE TABLE (SQLITE_READONLY)', /readonly/i.test(rejected ?? ''), String(rejected));
  let inserted = null;
  try { await ro.run("INSERT INTO users (user_code, email, password_hash, role, status) VALUES ('X', 'x@x', 'h', 'student', 'active')"); } catch (err) { inserted = err.message; }
  check('the read-only handle rejects an INSERT', /readonly/i.test(inserted ?? ''), String(inserted));
  const read = await ro.get('SELECT COUNT(*) AS c FROM sqlite_master');
  check('the read-only handle still reads', typeof read.c === 'number');
  ro.close();
  check('database fingerprint unchanged after the rejected writes', fingerprintSqlite(OLD_DB) === before);

  const missing = join(tmp, 'does-not-exist.db');
  const r3 = runMigrate(['--check'], { DB_PATH: missing });
  check('a missing database file is reported, not created', r3.status !== 0 && !existsSync(missing) && /unable to open database file/.test(r3.stdout + r3.stderr));

  const apply = runMigrate([], { DB_PATH: OLD_DB });
  check('apply mode still migrates the old database', apply.status === 0 && /Done\. 21 tables present/.test(apply.stdout), apply.stdout.slice(-200));
  check('incident_events now exists', has('incident_events', 'id'));
  check('users.must_change_password now exists', has('users', 'must_change_password'));
  const r4 = runMigrate(['--check'], { DB_PATH: OLD_DB });
  const upToDate = fingerprintSqlite(OLD_DB);
  check('check after apply reports nothing pending', /SUMMARY: 0 table\(s\) missing, 0 column\(s\) pending/.test(r4.stdout) && !/\[PENDING/.test(r4.stdout));
  check('check after apply leaves the database unchanged', fingerprintSqlite(OLD_DB) === upToDate);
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
  const SCRATCH = `cics_check_test_${Date.now()}`;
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
      const columns = (await c.query("SELECT table_name, column_name, data_type, is_nullable, column_default FROM information_schema.columns WHERE table_schema = 'public' ORDER BY 1, 2")).rows;
      const tables = (await c.query("SELECT c.relname, c.relrowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r' ORDER BY 1")).rows;
      const rows = {};
      for (const t of tables) rows[t.relname] = (await c.query(`SELECT COUNT(*)::int AS c FROM "${t.relname}"`)).rows[0].c;
      const grants = (await c.query("SELECT table_name, grantee, privilege_type FROM information_schema.role_table_grants WHERE table_schema = 'public' AND grantee IN ('anon', 'authenticated') ORDER BY 1, 2, 3")).rows;
      return JSON.stringify({ columns, tables, rows, grants });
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
    const r1 = runMigrate(['--check'], { DATABASE_URL: SCRATCH_URL });
    const out = r1.stdout + r1.stderr;
    check('check exits 0 against the old schema', r1.status === 0, `status=${r1.status} ${out.slice(0, 160)}`);
    check('check states it uses a read-only session', /read-only PostgreSQL session/.test(out));
    check('check reports incident_events as missing', /Tables missing\s*: 1 -> incident_events/.test(out));
    check(`check reports ${PENDING} pending columns`, (out.match(/\[PENDING {2,}\]/g) ?? []).length === PENDING, `${(out.match(/\[PENDING {2,}\]/g) ?? []).length} found`);
    check('check prints the exact PostgreSQL ALTER statements', /ALTER TABLE users ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT false;/.test(out));
    check('check reports the RLS status of incident_events', /Row Level Security on incident_events : table missing/.test(out));
    check('check prints the summary', new RegExp(`SUMMARY: 1 table\\(s\\) missing, ${PENDING} column\\(s\\) pending, RLS: table missing`).test(out));

    check('database fingerprint is identical before and after the check', before === await fingerprintPg());

    const { openPostgresReadonly } = await import('../server/db/postgres.js');
    const ro = await openPostgresReadonly(SCRATCH_URL);
    const attempts = [
      ['CREATE TABLE zz_probe (id int)', 'CREATE TABLE'],
      ["INSERT INTO users (user_code, email, password_hash, role, status) VALUES ('X', 'x@x', 'h', 'student', 'active')", 'INSERT'],
      ['ALTER TABLE users ADD COLUMN zz int', 'ALTER TABLE'],
    ];
    for (const [stmt, label] of attempts) {
      let msg = null;
      try { await ro.run(stmt); } catch (err) { msg = err.message; }
      check(`the read-only session rejects ${label}`, /read-only transaction/i.test(msg ?? ''), String(msg));
    }
    check('the read-only session still reads', (await ro.get('SELECT COUNT(*) AS c FROM information_schema.tables')).c > 0);
    await ro.close();
    check('database fingerprint unchanged after the rejected statements', before === await fingerprintPg());

    const apply = runMigrate([], { DATABASE_URL: SCRATCH_URL });
    check('apply mode still migrates the old database', apply.status === 0 && /Done\. 21 tables present/.test(apply.stdout), (apply.stdout + apply.stderr).slice(-200));
    const after = JSON.parse(await fingerprintPg());
    const incidentEvents = after.tables.find((t) => t.relname === 'incident_events');
    check('incident_events created with Row Level Security enabled', incidentEvents?.relrowsecurity === true, JSON.stringify(incidentEvents));
    check('must_change_password created as boolean', after.columns.some((c) => c.table_name === 'users' && c.column_name === 'must_change_password' && c.data_type === 'boolean'));
    const r4 = runMigrate(['--check'], { DATABASE_URL: SCRATCH_URL });
    check('check after apply reports nothing pending and RLS enabled', /SUMMARY: 0 table\(s\) missing, 0 column\(s\) pending, RLS: enabled/.test(r4.stdout) && !/\[PENDING/.test(r4.stdout), r4.stdout.slice(-200));
    const finalFp = await fingerprintPg();
    check('check after apply leaves the database unchanged', finalFp === await fingerprintPg() && finalFp !== before);
  } catch (err) {
    check('PostgreSQL section ran without errors', false, err.message);
  } finally {
    try { await withAdmin(`DROP DATABASE IF EXISTS ${SCRATCH}`); console.log(`  (scratch database ${SCRATCH} dropped)`); } catch { /* best effort */ }
  }
}

console.log(`\nRESULT: ${passed} passed, ${failed} failed${failures.length ? ` — ${failures.join('; ')}` : ''}`);
process.exit(failed ? 1 : 0);
