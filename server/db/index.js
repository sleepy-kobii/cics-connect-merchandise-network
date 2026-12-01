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
    await ensureSchema('postgres');
    return adapter;
  }

  // Imported lazily: better-sqlite3 is a native module, and a Postgres-only
  // deployment (Vercel) must never load it. Keeping the require out of the
  // top-level import graph is what makes that possible.
  const { createSqliteAdapter } = await import('./sqlite.js');
  adapter = createSqliteAdapter(config.dbPath);
  // SQLite applied its CREATE TABLE schema when the file was opened; columns
  // added to existing tables after the first release are brought up here.
  const { applyColumnMigrations } = await import('./migrations.js');
  await applyColumnMigrations(adapter);
  return adapter;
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
