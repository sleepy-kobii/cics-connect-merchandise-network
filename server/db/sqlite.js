/**
 * SQLite adapter (better-sqlite3).
 *
 * Kept so the project still runs locally with zero setup and so the test suite
 * can prove both dialects behave identically. `better-sqlite3` is synchronous;
 * the adapter exposes async methods so callers are identical either way.
 */
import Database from 'better-sqlite3';
import { toSqlite } from './dialect.js';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { config } from '../config/env.js';

let instance = null;

function open(dbPath, { applySchema = true } = {}) {
  if (instance) return instance;
  mkdirSync(dirname(dbPath), { recursive: true });
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  // With DB_AUTO_MIGRATE=false the file is opened WITHOUT creating tables:
  // start-up verifies the schema instead (see verifySchema in db/index.js).
  if (applySchema) db.exec(readFileSync(join(config.root, 'database', 'schema.sql'), 'utf8'));
  instance = db;
  return db;
}

/**
 * better-sqlite3's own message ("can only bind numbers, strings…") does not
 * say which parameter was bad. A forgotten `await` is the usual cause, and the
 * offending value is a Promise — so name it.
 */
function assertBindable(params, sql) {
  for (let i = 0; i < params.length; i++) {
    const v = params[i];
    if (v === undefined) {
      throw new Error(`Query parameter ${i + 1} is undefined. SQL: ${String(sql).trim().slice(0, 90)}`);
    }
    if (v instanceof Promise || (typeof v === 'object' && v !== null && !Buffer.isBuffer(v) && !(v instanceof Date))) {
      throw new Error(`Query parameter ${i + 1} is ${v instanceof Promise ? 'an unresolved Promise (missing await)' : 'an object'}. SQL: ${String(sql).trim().slice(0, 90)}`);
    }
  }
}

function makeHandle(db) {
  return {
    async all(sql, params = []) {
      assertBindable(params, sql);
      return db.prepare(toSqlite(sql)).all(...params);
    },
    async get(sql, params = []) {
      assertBindable(params, sql);
      return db.prepare(toSqlite(sql)).get(...params);
    },
    async run(sql, params = []) {
      assertBindable(params, sql);
      // Services may write Postgres-flavoured SQL (e.g. `SUM(x)::numeric`);
      // toSqlite normalises it so both drivers accept the same statement.
      const info = db.prepare(toSqlite(sql)).run(...params);
      const id = Number(info.lastInsertRowid);
      return { changes: info.changes, id, lastInsertRowid: id };
    },
    async exec(sql) {
      db.exec(sql);
    },
  };
}

/**
 * Read-only connection for inspections that must never change the database
 * (`npm run db:migrate -- --check`). Unlike `open()` it executes no schema and
 * no pragmas, does not register the shared instance, and opens SQLite in
 * readonly mode, so the driver itself rejects every write (SQLITE_READONLY)
 * even if a caller has a bug. The file must already exist.
 */
export function openSqliteReadonly(dbPath) {
  const db = new Database(dbPath, { readonly: true, fileMustExist: true });
  const handle = makeHandle(db);
  return {
    driver: 'sqlite',
    all: handle.all,
    get: handle.get,
    /** Present only to prove the guarantee in tests; it always throws. */
    run: handle.run,
    close() { db.close(); },
  };
}

export function createSqliteAdapter(dbPath, { applySchema = true } = {}) {
  const db = open(dbPath, { applySchema });
  const handle = makeHandle(db);

  return {
    driver: 'sqlite',
    all: handle.all,
    get: handle.get,
    run: handle.run,
    exec: handle.exec,

    /**
     * Async-capable transaction.
     *
     * better-sqlite3 is synchronous, so its `db.transaction()` helper cannot
     * span awaits. Using explicit BEGIN/COMMIT/ROLLBACK instead keeps this
     * adapter callable with `await` in the same shape the Postgres adapter
     * exposes. Because the driver is synchronous, no other statement can run
     * between our awaits within this process, so the transaction window is
     * effectively atomic in single-node deployments (which is all SQLite
     * supports anyway).
     */
    async tx(fn) {
      const handle = makeHandle(db);
      db.exec('BEGIN IMMEDIATE');
      try {
        const result = await fn(handle);
        db.exec('COMMIT');
        return result;
      } catch (err) {
        try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
        throw err;
      }
    },

    close() {
      if (instance === db) instance = null;
      db.close();
    },
  };
}
