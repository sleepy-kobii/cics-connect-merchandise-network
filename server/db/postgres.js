/**
 * PostgreSQL adapter.
 *
 * Exposes the same four methods the SQLite adapter does, so the services do
 * not care which database is behind them:
 *
 *   get(sql, params) -> row | undefined
 *   all(sql, params) -> row[]
 *   run(sql, params) -> { changes, id }
 *   tx(fn)           -> fn receives a scoped query handle; commits or rolls back
 *
 * Two details matter for correctness:
 *
 * 1. **Numbers, not strings.** node-postgres returns `int8` (COUNT, SUM) and
 *    `numeric` as strings to avoid precision loss. Every KPI, pagination
 *    count, and chart in this app assumes a number — and SQLite returned a
 *    number — so both OIDs get a parser that yields a JS number. The values in
 *    this schema are far below 2^53 (row counts, centavo totals).
 *
 * 2. **`run()` must report the inserted id.** Services use `lastInsertRowid`
 *    and `.changes`. Postgres has no equivalent, so inserts are given
 *    `RETURNING id` and updates return a row count.
 */
import pg from 'pg';
import { toPostgres } from './dialect.js';

// int8 and numeric -> JS number (see note 1 above).
pg.types.setTypeParser(20, (value) => (value === null ? null : Number(value)));
pg.types.setTypeParser(1700, (value) => (value === null ? null : Number(value)));
// COUNT(*) comes back as int8; SUM(integer) comes back as numeric.

/**
 * 3. **Timestamps keep the API's existing shape.**
 * SQLite stored `YYYY-MM-DD HH:MM:SS` (UTC) text. node-postgres would hand
 * back a JS Date, which serialises as `2026-11-18T16:00:00.000Z`. Both parse
 * the same in the browser, but keeping one shape means the API contract is
 * byte-identical across dialects — which is what makes "run the suite against
 * both" a meaningful test.
 */
const utcText = (value) => (value === null ? null : new Date(value).toISOString().slice(0, 19).replace('T', ' '));
pg.types.setTypeParser(1184, utcText); // timestamptz
pg.types.setTypeParser(1114, utcText); // timestamp without time zone

/** Statements that can produce an inserted id. */
const INSERT = /^\s*INSERT\s+INTO\s+([a-z_]+)/i;

let pool = null;

/**
 * A single pool per process. On Vercel each warm lambda keeps its pool, and
 * Supabase's transaction pooler multiplexes the rest. `max` stays small so a
 * burst of cold starts cannot exhaust the database's connection limit.
 */
export function createPool(connectionString, { max = 3, ssl } = {}) {
  if (pool) return pool;
  pool = new pg.Pool({
    connectionString,
    max,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 10_000,
    ssl: ssl ?? (needsSsl(connectionString) ? { rejectUnauthorized: false } : undefined),
  });
  // A pool error must not take down the process; the next query will retry.
  pool.on('error', (err) => console.error('[pg pool]', err.message));
  return pool;
}

/** Supabase and most managed providers require TLS; localhost does not. */
function needsSsl(connectionString) {
  if (!connectionString) return false;
  return !/@(localhost|127\.0\.0\.1|\[::1\])/.test(connectionString);
}

export function getPool() {
  if (!pool) throw new Error('PostgreSQL pool has not been initialised.');
  return pool;
}

/**
 * Dedicated read-only connection for schema inspections (`db:migrate --check`).
 * Not the shared pool. `default_transaction_read_only` makes the SERVER reject
 * every write and every DDL statement ("cannot execute … in a read-only
 * transaction"), so the caller cannot change the database even by mistake.
 */
export async function openPostgresReadonly(connectionString) {
  const client = new pg.Client({
    connectionString,
    ssl: needsSsl(connectionString) ? { rejectUnauthorized: false } : undefined,
  });
  await client.connect();
  await client.query('SET default_transaction_read_only = on');
  const handle = makeHandle(client);
  return {
    driver: 'postgres',
    all: handle.all,
    get: handle.get,
    /** Present only to prove the guarantee in tests; it always throws. */
    run: handle.run,
    close: async () => { await client.end(); },
  };
}

export async function closePool() {
  if (pool) {
    await pool.end();
    pool = null;
  }
}

/* ------------------------------------------------------------------ queries */

async function query(client, sql, params = []) {
  const text = toPostgres(sql);
  const result = await client.query(text, params);
  // PostgreSQL folds unquoted identifiers to lower case, so `AS accentColor`
  // arrives as `accentcolor`. The service layer reads camelCase keys, and
  // rewriting 60+ aliases into quoted identifiers would be far more invasive
  // than normalising here. The scan reads the SELECT list of the *translated*
  // statement, so both sides agree on which names to restore.
  if (result.rows?.length) result.rows = result.rows.map((row) => restoreAliasCase(row, text));
  return result;
}

/** All-lowercase keys whose source SQL spelled them with capitals. */
const aliasCaseCache = new Map();

function camelAliases(sql) {
  if (aliasCaseCache.has(sql)) return aliasCaseCache.get(sql);
  const found = new Map();
  const ALIAS = /\bAS\s+([A-Za-z_][\w]*)/gi;
  let match;
  while ((match = ALIAS.exec(sql)) !== null) {
    const alias = match[1];
    if (alias !== alias.toLowerCase()) found.set(alias.toLowerCase(), alias);
  }
  aliasCaseCache.set(sql, found);
  return found;
}

function restoreAliasCase(row, sql) {
  const aliases = camelAliases(sql);
  if (aliases.size === 0) return row;
  const out = {};
  for (const [key, value] of Object.entries(row)) {
    out[aliases.has(key) ? aliases.get(key) : key] = value;
  }
  return out;
}

function makeHandle(client) {
  return {
    async all(sql, params = []) {
      const result = await query(client, sql, params);
      return result.rows;
    },

    async get(sql, params = []) {
      const result = await query(client, sql, params);
      return result.rows[0];
    },

    /**
     * Returns { changes, id }.
     * Inserts are rewritten to append `RETURNING id` when they do not already
     * ask for it, so services keep using the SQLite-shaped contract.
     */
    async run(sql, params = []) {
      let statement = sql;
      const isInsert = INSERT.test(statement);
      // `sessions` is keyed by its token, so it has no id to return. Every
      // other table in the schema uses an identity `id`.
      const hasIdColumn = !/INSERT\s+INTO\s+sessions\b/i.test(statement);

      if (isInsert && hasIdColumn && !/\bRETURNING\b/i.test(statement)) {
        statement = `${statement.replace(/;\s*$/, '')} RETURNING id`;
      }

      // An INSERT into a table without an id column returns no rows.
      if (isInsert && !hasIdColumn) {
        const plain = await query(client, statement, params);
        return { changes: plain.rowCount, id: undefined, lastInsertRowid: undefined };
      }

      const result = await query(client, statement, params);
      const id = result.rows[0]?.id;

      return {
        // rowCount is the number of rows the statement touched.
        changes: isInsert ? result.rowCount : result.rowCount,
        id: id === undefined ? undefined : Number(id),
        // Alias kept for service code that still reads `.lastInsertRowid`.
        lastInsertRowid: id === undefined ? undefined : Number(id),
      };
    },

    /** Execute several statements in order (used by the schema bootstrap). */
    async exec(sql) {
      await client.query(sql);
    },
  };
}

/** Query handle backed by the pool — each call may use a different connection. */
const poolHandle = {
  all: (sql, params) => makeHandle(getPool()).all(sql, params),
  get: (sql, params) => makeHandle(getPool()).get(sql, params),
  run: (sql, params) => makeHandle(getPool()).run(sql, params),
  exec: (sql) => makeHandle(getPool()).exec(sql),
};

/**
 * Runs `fn` inside a transaction on a single dedicated connection.
 * Any thrown error rolls everything back, matching better-sqlite3 semantics.
 */
export async function transaction(fn) {
  const client = await getPool().connect();
  const handle = makeHandle(client);
  try {
    await client.query('BEGIN');
    const result = await fn(handle);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { /* connection already dead */ }
    throw err;
  } finally {
    client.release();
  }
}

export const postgresAdapter = {
  driver: 'postgres',
  ...poolHandle,
  tx: transaction,
};
