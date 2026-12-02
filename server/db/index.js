/**
 * Database selection and initialisation.
 *
 *   DATABASE_URL set   -> PostgreSQL  (production, Vercel, Supabase)
 *   DATABASE_URL absent -> SQLite     (zero-setup local development)
 *
 * Services call `db()` and use four async methods regardless of the driver.
 * The schema is applied once per process, guarded so concurrent cold starts
 * cannot race (Postgres uses an advisory lock; SQLite is a single file).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { config } from '../config/env.js';

let adapter = null;
let initialised = null;

/**
 * Thrown by start-up when `DB_AUTO_MIGRATE=false` and the database does not
 * match this build. Carries the detail for the operator (server log); the
 * HTTP layer only reports that a migration is pending.
 */
export class SchemaBehindError extends Error {
  constructor({ missingTables, pendingColumns, rls }) {
    const gap = [
      `${missingTables.length} table(s) missing${missingTables.length ? ` (${missingTables.join(', ')})` : ''}`,
      `${pendingColumns.length} column(s) pending${pendingColumns.length ? ` (${pendingColumns.map((c) => `${c.table}.${c.column}`).join(', ')})` : ''}`,
      ...(rls ? [rls] : []),
    ].join(', ');
    super(`Database schema is behind this build: ${gap}. Automatic migration is disabled on this deployment (DB_AUTO_MIGRATE=false). Run \`npm run db:migrate\` against this database, then restart / redeploy.`);
    this.name = 'SchemaBehindError';
    this.code = 'SCHEMA_BEHIND';
    this.missingTables = missingTables;
    this.pendingColumns = pendingColumns;
    this.rls = rls ?? null;
  }
}

/** The query interface the services use. */
export function db() {
  if (!adapter) throw new Error('Database has not been initialised. Call initDatabase() first.');
  return adapter;
}

/**
 * Chooses and prepares the driver. Safe to call repeatedly — the work happens
 * once per process.
 */
export function initDatabase() {
  if (!initialised) {
    initialised = bootstrap().catch((err) => {
      // A transient database failure must not poison every later request in a
      // warm serverless instance. The next request gets one clean retry.
      adapter = null;
      initialised = null;
      throw err;
    });
  }
  return initialised;
}

async function bootstrap() {
  if (config.databaseUrl) {
    const { createPool, postgresAdapter } = await import('./postgres.js');
    createPool(config.databaseUrl, { max: config.pgPoolMax });
    adapter = postgresAdapter;
    if (config.autoMigrate) await ensureSchema('postgres');
    else await verifySchema('postgres');
    return adapter;
  }

  // Imported lazily: better-sqlite3 is a native module, and a Postgres-only
  // deployment (Vercel) must never load it. Keeping the require out of the
  // top-level import graph is what makes that possible.
  const { createSqliteAdapter } = await import('./sqlite.js');
  const { applyColumnMigrations } = await import('./migrations.js');
  if (config.autoMigrate) {
    adapter = createSqliteAdapter(config.dbPath);
    // SQLite applied its CREATE TABLE schema when the file was opened; columns
    // added to existing tables after the first release are brought up here.
    await applyColumnMigrations(adapter);
  } else {
    // Verify only: the file is opened without its schema, nothing is created.
    adapter = createSqliteAdapter(config.dbPath, { applySchema: false });
    await verifySchema('sqlite');
  }
  return adapter;
}

/** Table names declared in a schema file (CREATE TABLE IF NOT EXISTS …). */
function declaredTables(sql) {
  return [...sql.matchAll(/CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+(\w+)/gi)].map((m) => m[1]);
}

/**
 * Read-only start-up check used when DB_AUTO_MIGRATE=false. Issues SELECTs
 * only. Throws SchemaBehindError when anything the build expects is absent:
 * the instance then refuses to serve instead of migrating the database.
 */
async function verifySchema(dialect) {
  const file = dialect === 'postgres' ? 'schema.postgres.sql' : 'schema.sql';
  const expected = declaredTables(readFileSync(join(config.root, 'database', file), 'utf8'));
  const present = dialect === 'postgres'
    ? (await adapter.all(`SELECT table_name AS name FROM information_schema.tables WHERE table_schema = 'public'`, [])).map((r) => r.name)
    : (await adapter.all(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`, [])).map((r) => r.name);
  const missingTables = expected.filter((t) => !present.includes(t));

  const { pendingColumnMigrations } = await import('./migrations.js');
  // A column on a table that does not exist yet is implied by the table gap.
  const pendingColumns = (await pendingColumnMigrations(adapter))
    .filter((c) => !missingTables.includes(c.table));

  let rls = null;
  if (dialect === 'postgres' && !missingTables.includes('incident_events')) {
    const row = await adapter.get(`SELECT relrowsecurity AS enabled FROM pg_class WHERE relname = 'incident_events'`, []);
    if (!row?.enabled) rls = 'Row Level Security is not enabled on incident_events';
  }

  if (missingTables.length || pendingColumns.length || rls) {
    throw new SchemaBehindError({ missingTables, pendingColumns, rls });
  }
}

/**
 * Applies the schema for the active dialect. Both schema files are written
 * with IF NOT EXISTS throughout, so this is safe on every cold start.
 */
async function ensureSchema(dialect) {
  const file = dialect === 'postgres' ? 'schema.postgres.sql' : 'schema.sql';
  const sql = readFileSync(join(config.root, 'database', file), 'utf8');

  if (dialect === 'postgres') {
    const { getPool } = await import('./postgres.js');
    const { applyColumnMigrations } = await import('./migrations.js');
    // Advisory lock: two lambdas starting at once must not both run DDL.
    const client = await getPool().connect();
    try {
      await client.query('SELECT pg_advisory_lock(918273645)');
      await client.query(sql);
    } finally {
      await client.query('SELECT pg_advisory_unlock(918273645)').catch(() => {});
      client.release();
    }
    // Additive column migrations for tables that pre-date them. Each statement
    // is ADD COLUMN IF NOT EXISTS, so it is idempotent even outside the lock.
    await applyColumnMigrations(adapter);
    return;
  }

  // SQLite already applied its schema when the file was opened.
}

/** True when the configured database answers a trivial query. */
export async function pingDatabase() {
  const started = Date.now();
  try {
    await db().get('SELECT 1 AS ok');
    return { ok: true, driver: adapter.driver, latencyMs: Date.now() - started };
  } catch (err) {
    return { ok: false, driver: adapter?.driver ?? 'none', error: err.message, latencyMs: Date.now() - started };
  }
}

export async function closeDatabase() {
  if (adapter?.close) adapter.close();
  if (config.databaseUrl) {
    const { closePool } = await import('./postgres.js');
    await closePool();
  }
  adapter = null;
  initialised = null;
}
