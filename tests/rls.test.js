#!/usr/bin/env node
/**
 * Row Level Security on `incident_events` (PostgreSQL only; LOCAL scratch DB only).
 *
 * The application is the only accessor of incident timelines: it authenticates
 * with its own sessions table, authorises each request in Express middleware
 * (every /api/admin/incidents route is superOnly) and connects as the table
 * owner. The Supabase data API roles (anon / authenticated) must therefore have
 * NO access — not even reads. `database/schema.postgres.sql` enables RLS with no
 * policies (default deny) AND revokes the privileges Supabase grants those roles
 * on new public tables, because RLS alone is not relied upon.
 *
 * Proves, in this order:
 *   1. the schema (as applied by every cold start) enables RLS on the table and
 *      defines no policies;
 *   2. with Supabase-like grants in place, anon / authenticated can neither read
 *      (0 rows), insert (42501), update (0 rows) nor delete (0 rows) — the RLS layer;
 *   3. after the schema's guarded REVOKE, the roles have no privileges at all and
 *      even SELECT is denied — the privilege layer;
 *   4. the application's own service layer (owner role) still writes and reads the
 *      timeline: acknowledge → note → resolve all land in incident_events;
 *   5. service-role review: a role with BYPASSRLS plus granted privileges (what
 *      Supabase's service_role is) is NOT stopped by RLS or REVOKE — expected, and
 *      the reason the service key must never leave the server. The suite asserts
 *      statically that the key is referenced only by the Storage service (never by
 *      the database layer) and never by any client file.
 *
 * Refuses to run unless PG_ADMIN_URL points at localhost/127.0.0.1. Creates and
 * drops its own scratch database; creates anon/authenticated roles only if the
 * local cluster lacks them and drops them again at the end.
 */
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { readFileSync } from 'node:fs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ADMIN_URL = process.env.PG_ADMIN_URL
  || 'postgresql://postgres:postgres@localhost:5432/postgres';
const isLocal = /^postgresql:\/\/[^@]*@(localhost|127\.0\.0\.1)(:|\/)/.test(ADMIN_URL);

let passed = 0;
let failed = 0;
const failures = [];
const check = (name, cond, detail = '') => {
  if (cond) { passed++; console.log(`  PASS  ${name}`); }
  else { failed++; failures.push(name); console.log(`  FAIL  ${name}${detail ? ` ${detail}` : ''}`); }
};

console.log('\nCICS Connect — incident_events Row Level Security');
if (!isLocal) {
  console.log('  SKIP  PG_ADMIN_URL is not a local server; this suite never touches a remote database.');
  console.log('\nRESULT: skipped');
  process.exit(0);
}

const { default: pg } = await import('pg');
const SCRATCH = `cics_rls_test_${Date.now()}`;
const SCRATCH_URL = ADMIN_URL.replace(/\/postgres(\?|$)/, `/${SCRATCH}$1`);

// Cluster-wide statements (CREATE/DROP DATABASE, CREATE/DROP ROLE) go to the
// maintenance database; grants and privilege checks are per database and must
// run on the scratch database itself.
const withClient = async (url, sql) => {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try { return await c.query(sql); } finally { await c.end(); }
};
const withAdmin = (sql) => withClient(ADMIN_URL, sql);
const withScratch = (sql) => withClient(SCRATCH_URL, sql);

const createdRoles = [];
let closeDatabase = null;
try {
  await withAdmin(`DROP DATABASE IF EXISTS ${SCRATCH}`);
  await withAdmin(`CREATE DATABASE ${SCRATCH}`);

  // The application must see the scratch database BEFORE its config module loads.
  process.env.DATABASE_URL = SCRATCH_URL;
  delete process.env.DB_PATH;
  const app = await import('../server/db/index.js');
  const { initDatabase, db } = app;
  closeDatabase = app.closeDatabase;
  await initDatabase(); // what every cold start does: schema + column migrations + RLS statements
  const seed = spawnSync(process.execPath, [join(ROOT, 'database', 'seed.js'), '--fresh'], {
    cwd: ROOT, encoding: 'utf8', env: { ...process.env, DATABASE_URL: SCRATCH_URL },
  });
  check('scratch database initialised and seeded through the application path', seed.status === 0, (seed.stdout + seed.stderr).slice(-200));

  /* ------------------------------------------------------------ 1. schema */
  console.log('\n  Schema');
  {
    const r = await db().get(`SELECT c.relrowsecurity AS rls FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname = ?`, ['incident_events']);
    check('schema enables Row Level Security on incident_events', r?.rls === true, JSON.stringify(r));
    const p = await db().all(`SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = ?`, ['incident_events']);
    check('no policies are defined (default deny for every non-owner role)', p.length === 0, `${p.length} policies`);
    const forced = await db().get(`SELECT c.relforcerowsecurity AS forced FROM pg_class c WHERE c.relname = ?`, ['incident_events']);
    check('RLS is not FORCED (the owner-role application must keep working)', forced?.forced === false);
  }

  /* ------------------------------------------- 2. RLS layer: anon/authenticated */
  console.log('\n  RLS layer (roles hold Supabase-like grants)');
  for (const role of ['anon', 'authenticated']) {
    const exists = await withAdmin(`SELECT 1 FROM pg_roles WHERE rolname = '${role}'`);
    if (exists.rowCount === 0) { await withAdmin(`CREATE ROLE ${role} NOLOGIN`); createdRoles.push(role); }
  }
  // Supabase grants anon/authenticated full privileges on new public tables by default.
  await withScratch('GRANT SELECT, INSERT, UPDATE, DELETE ON public.incident_events TO anon, authenticated');
  check('precondition: roles hold SELECT/INSERT/UPDATE/DELETE before the revoke',
    (await withScratch(`SELECT has_table_privilege('anon', 'public.incident_events', 'INSERT') AS ok`)).rows[0].ok === true);

  const superadmin = await db().get(`SELECT id FROM users WHERE role = 'super_admin' ORDER BY id LIMIT 1`, []);
  const openIncident = await db().get(`SELECT id FROM network_incidents WHERE status = 'open' ORDER BY id LIMIT 1`, []);
  check('precondition: a super admin and an open incident exist (seeded)', Boolean(superadmin?.id) && Boolean(openIncident?.id));

  for (const role of ['anon', 'authenticated']) {
    const c = new pg.Client({ connectionString: SCRATCH_URL });
    await c.connect();
    try {
      await c.query('BEGIN');
      await c.query(`SET LOCAL ROLE ${role}`);
      const visible = (await c.query('SELECT COUNT(*)::int AS c FROM incident_events')).rows[0].c;
      // A rejected statement aborts its transaction; a savepoint keeps the
      // probe going so UPDATE and DELETE can be measured in the same session.
      await c.query('SAVEPOINT before_insert');
      let insertError = null;
      try { await c.query("INSERT INTO incident_events (incident_id, event_type, note) VALUES ($1, 'note', 'probe')", [openIncident.id]); }
      catch (err) { insertError = `${err.code} ${err.message}`; await c.query('ROLLBACK TO SAVEPOINT before_insert'); }
      const updated = await c.query("UPDATE incident_events SET note = 'probe'");
      const deleted = await c.query('DELETE FROM incident_events');
      await c.query('ROLLBACK');
      check(`${role} cannot READ incident events (0 rows under RLS)`, visible === 0, `visible=${visible}`);
      check(`${role} cannot INSERT an incident event (row-level security violation)`, /42501/.test(insertError ?? '') && /row-level security/i.test(insertError ?? ''), String(insertError));
      check(`${role} cannot UPDATE incident events (0 rows affected)`, updated.rowCount === 0, `rowCount=${updated.rowCount}`);
      check(`${role} cannot DELETE incident events (0 rows affected)`, deleted.rowCount === 0, `rowCount=${deleted.rowCount}`);
    } finally { await c.end(); }
  }

  /* ------------------------------------------- 3. privilege layer: guarded REVOKE */
  console.log('\n  Privilege layer (schema re-applied as a cold start would)');
  {
    await db().exec(readFileSync(join(ROOT, 'database', 'schema.postgres.sql'), 'utf8'));
    for (const role of ['anon', 'authenticated']) {
      const privs = await withScratch(`SELECT has_table_privilege('${role}', 'public.incident_events', 'SELECT') AS s, has_table_privilege('${role}', 'public.incident_events', 'INSERT') AS i, has_table_privilege('${role}', 'public.incident_events', 'UPDATE') AS u, has_table_privilege('${role}', 'public.incident_events', 'DELETE') AS d`);
      const p = privs.rows[0];
      check(`${role} has no SELECT/INSERT/UPDATE/DELETE privilege left`, !p.s && !p.i && !p.u && !p.d, JSON.stringify(p));
    }
    const c = new pg.Client({ connectionString: SCRATCH_URL });
    await c.connect();
    try {
      let denied = null;
      try { await c.query('BEGIN'); await c.query('SET LOCAL ROLE anon'); await c.query('SELECT * FROM incident_events'); await c.query('ROLLBACK'); }
      catch (err) { denied = `${err.code} ${err.message}`; try { await c.query('ROLLBACK'); } catch { /* already rolled back */ } }
      check('anon SELECT is now denied before RLS is even consulted', /42501/.test(denied ?? '') && /permission denied/i.test(denied ?? ''), String(denied));
    } finally { await c.end(); }
    const stillRls = await db().get(`SELECT relrowsecurity AS rls FROM pg_class WHERE relname = ?`, ['incident_events']);
    check('RLS remains enabled after re-applying the schema (idempotent)', stillRls?.rls === true);
  }

  /* ------------------------------------------------- 4. the application keeps working */
  console.log('\n  Application path (owner role through the service layer)');
  {
    const network = await import('../server/services/network.service.js');
    const before = (await db().get(`SELECT COUNT(*)::int AS c FROM incident_events WHERE incident_id = ?`, [openIncident.id]))?.c ?? 0;
    await network.updateIncidentStatus(openIncident.id, 'acknowledged', { actorId: superadmin.id, assigneeId: superadmin.id });
    await network.updateIncidentStatus(openIncident.id, 'resolved', { actorId: superadmin.id, notes: 'RLS test resolution' });
    const after = (await db().get(`SELECT COUNT(*)::int AS c FROM incident_events WHERE incident_id = ?`, [openIncident.id]))?.c ?? 0;
    check('service writes land in incident_events (acknowledge + resolve)', after >= before + 2, `${before} -> ${after}`);
    const detail = await network.getIncident(openIncident.id);
    check('service reads the timeline back with actor and notes', Array.isArray(detail.events) && detail.events.some((e) => e.type === 'resolved') && detail.resolutionNotes === 'RLS test resolution', JSON.stringify(detail.events?.map((e) => e.type)));
    const created = await network.createIncident({ title: 'RLS probe incident', severity: 'low', description: 'created by tests/rls.test.js' }, superadmin.id);
    const createdEvents = await db().get(`SELECT COUNT(*)::int AS c FROM incident_events WHERE incident_id = ?`, [created.id]);
    check('a new incident gets its "created" timeline row', createdEvents?.c === 1, JSON.stringify(createdEvents));
    // restore the incident the suite acknowledged/resolved so later suites see seed state
    await db().run(`UPDATE network_incidents SET status = 'open', assignee_id = NULL, acknowledged_at = NULL, resolved_at = NULL, resolution_notes = '' WHERE id = ?`, [openIncident.id]);
    await db().run('DELETE FROM network_incidents WHERE id = ?', [created.id]);
  }

  /* ------------------------------------------- 5. service-role review (BYPASSRLS) */
  console.log('\n  Service-role review (BYPASSRLS role with granted privileges)');
  {
    const SVC = 'cics_svc_like';
    await withAdmin(`DROP ROLE IF EXISTS ${SVC}`);
    await withAdmin(`CREATE ROLE ${SVC} NOLOGIN BYPASSRLS`);
    createdRoles.push(SVC);
    // Supabase's default privileges grant service_role ALL on public tables.
    await withScratch(`GRANT ALL ON public.incident_events TO ${SVC}`);
    const c = new pg.Client({ connectionString: SCRATCH_URL });
    await c.connect();
    try {
      await c.query('BEGIN');
      await c.query(`SET LOCAL ROLE ${SVC}`);
      const visible = (await c.query('SELECT COUNT(*)::int AS c FROM incident_events')).rows[0].c;
      let inserted = null;
      try {
        const r = await c.query("INSERT INTO incident_events (incident_id, event_type, note) VALUES ($1, 'note', 'svc probe')", [openIncident.id]);
        inserted = r.rowCount;
      } catch (err) { inserted = `rejected: ${err.code}`; }
      await c.query('ROLLBACK');
      check('a BYPASSRLS role with grants reads incident events (documented: RLS cannot stop the service role)', visible >= 1, `visible=${visible}`);
      check('a BYPASSRLS role with grants can insert (rolled back) — the service key must stay server-side', inserted === 1, String(inserted));
    } finally { await c.end(); }

    // Static review: where the service key is referenced.
    const { readdirSync, statSync } = await import('node:fs');
    const walk = (dir) => readdirSync(dir).flatMap((n) => {
      const p = join(dir, n);
      return statSync(p).isDirectory() ? walk(p) : [p];
    });
    const usesKey = (files) => files.filter((f) => /supabaseServiceKey|SERVICE_ROLE_KEY/.test(readFileSync(f, 'utf8')));
    const clientFiles = walk(join(ROOT, 'client'));
    const serverFiles = walk(join(ROOT, 'server'));
    const apiFiles = walk(join(ROOT, 'api'));
    const keyInClient = usesKey(clientFiles).filter((f) => !/Image storage is not configured/.test(readFileSync(f, 'utf8')));
    check('no client file reads the service key (only a UI message names the variable)', keyInClient.length === 0, keyInClient.join(', '));
    const keyInServer = usesKey(serverFiles).map((f) => f.slice(ROOT.length + 1)).sort();
    check('server references the key only in config/env.js and services/storage.service.js',
      JSON.stringify(keyInServer) === JSON.stringify(['server/config/env.js', 'server/services/storage.service.js']), keyInServer.join(', '));
    check('api/ handler never references the key', usesKey(apiFiles).length === 0);
    const storageSrc = readFileSync(join(ROOT, 'server', 'services', 'storage.service.js'), 'utf8');
    check('storage service calls only the Storage API (/storage/v1/), never the data API (/rest/v1/)', /\/storage\/v1\//.test(storageSrc) && !/\/rest\/v1\//.test(storageSrc));
    const dbSrc = ['server/db/index.js', 'server/db/postgres.js', 'server/db/sqlite.js', 'server/db/migrations.js'].map((f) => readFileSync(join(ROOT, f), 'utf8')).join('\n');
    check('database layer never references the service key (connects with DATABASE_URL only)', !/supabaseServiceKey|SERVICE_ROLE_KEY/.test(dbSrc));
  }

  await closeDatabase();
} catch (err) {
  check('suite ran without errors', false, err.message);
} finally {
  try { await closeDatabase?.(); } catch { /* already closed */ }
  try {
    await withAdmin(`DROP DATABASE IF EXISTS ${SCRATCH}`);
    for (const role of createdRoles.reverse()) await withAdmin(`DROP ROLE ${role}`);
    console.log(`\n  (scratch database dropped${createdRoles.length ? `; roles removed: ${createdRoles.join(', ')}` : ''})`);
  } catch (err) { console.log(`  (cleanup: ${err.message})`); }
}

console.log(`\nRESULT: ${passed} passed, ${failed} failed${failures.length ? ` — ${failures.join('; ')}` : ''}`);
process.exit(failed ? 1 : 0);
