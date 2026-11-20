#!/usr/bin/env node
/**
 * One-way data migration: SQLite -> PostgreSQL.
 *
 * Usage (PowerShell):
 *   $env:DATABASE_URL = "postgresql://..."      # target
 *   $env:SQLITE_PATH  = "data\cics-connect.db"  # source (default: data/cics-connect.db)
 *   npm run migrate:sqlite-to-pg -- --dry-run   # report only, writes nothing
 *   npm run migrate:sqlite-to-pg
 *
 * Design notes:
 *  - Never drops or truncates anything in the target until --force is passed,
 *    and even then only the tables it is about to fill, inside one transaction.
 *  - Copies rows in foreign-key order, preserving primary keys so existing
 *    order codes, user codes and references stay valid.
 *  - Sequences are realigned afterwards, otherwise the first inserted order on
 *    the new database would collide with a copied id.
 *  - Verification step re-counts every table on both sides and reports drift.
 */
import { existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import pg from 'pg';
import { config } from '../server/config/env.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

// Parent tables first: the copy order must satisfy every foreign key.
const TABLES = [
  'organizations',
  'users',
  'pickup_locations',
  'products',
  'product_images',
  'product_variants',
  'vlans',
  'devices',
  'network_links',
  'device_maintenance',
  'device_metrics',
  'ip_addresses',
  'network_incidents',
  'activity_logs',
  'sessions',
  'orders',
  'order_items',
  'order_status_history',
  'cart_items',
  'notifications',
];

const args = process.argv.slice(2);
const DRY_RUN = args.includes('--dry-run');
const FORCE = args.includes('--force');
const VERIFY_ONLY = args.includes('--verify-only');

function fail(message) {
  console.error(`\n  ERROR  ${message}\n`);
  process.exit(1);
}

async function main() {
  const sqlitePath = process.env.SQLITE_PATH
    ? join(process.cwd(), process.env.SQLITE_PATH)
    : join(ROOT, 'data', 'cics-connect.db');

  if (!existsSync(sqlitePath)) fail(`SQLite source not found: ${sqlitePath}`);

  const target = process.env.DATABASE_URL || config.databaseUrl;
  if (!target) fail('DATABASE_URL is not set. Point it at the Supabase/Postgres database.');
  if (!/^postgres(ql)?:\/\//.test(target)) fail('DATABASE_URL must be a postgres:// connection string.');

  console.log(`\n  Source : ${sqlitePath}`);
  console.log(`  Target : ${describe(target)}`);
  console.log(`  Mode   : ${VERIFY_ONLY ? 'verify only' : DRY_RUN ? 'dry run' : FORCE ? 'MIGRATE (--force)' : 'migrate'}\n`);

  const sqlite = new Database(sqlitePath, { readonly: true, fileMustExist: true });
  const client = new pg.Client({ connectionString: target, ssl: needsSsl(target) ? { rejectUnauthorized: false } : false });
  await client.connect();

  try {
    // ---- 1. Target must be empty (or --force) -----------------------------
    const counts = {};
    for (const table of TABLES) {
      const { rows } = await client.query(`SELECT COUNT(*)::int AS n FROM ${table}`);
      counts[table] = rows[0].n;
    }
    const populated = Object.entries(counts).filter(([, n]) => n > 0).map(([t]) => t);

    if (VERIFY_ONLY) {
      await verify();
      return;
    }

    if (populated.length > 0 && !FORCE) {
      console.log('  Target already contains data in:', populated.join(', '));
      console.log('  Refusing to overwrite. Re-run with --force if you are sure this data is disposable.\n');
      process.exit(2);
    }

    // ---- 2. Count the source --------------------------------------------
    const sourceCounts = {};
    for (const table of TABLES) {
      sourceCounts[table] = sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
    }
    console.log('  Rows to copy:');
    for (const [table, n] of Object.entries(sourceCounts)) {
      if (n > 0) console.log(`    ${table.padEnd(22)} ${String(n).padStart(6)}`);
    }
    console.log('');

    if (DRY_RUN) {
      console.log('  Dry run — nothing was written.\n');
      return;
    }

    // ---- 3. Copy inside one transaction ---------------------------------
    await client.query('BEGIN');
    try {
      if (populated.length > 0) {
        // Single statement so the order is explicit and observable in logs.
        await client.query(`TRUNCATE ${TABLES.slice().reverse().join(', ')} RESTART IDENTITY CASCADE`);
        console.log('  Truncated target tables (--force).');
      }

      for (const table of TABLES) {
        const rows = sqlite.prepare(`SELECT * FROM ${table}`).all();
        if (rows.length === 0) continue;

        const columns = Object.keys(rows[0]);
        const placeholders = columns.map((_, i) => `$${i + 1}`).join(', ');
        const sql = `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${placeholders})`;

        let copied = 0;
        for (const row of rows) {
          const values = columns.map((c) => normalize(row[c]));
          await client.query(sql, values);
          copied++;
        }
        console.log(`    copied ${String(copied).padStart(5)} -> ${table}`);
      }

      // Realign identity sequences with the copied ids. Tables whose primary
      // key is not `id` (sessions) have no sequence to realign.
      const { rows: idTables } = await client.query(`
        SELECT table_name FROM information_schema.columns
        WHERE table_schema = 'public' AND column_name = 'id'
      `);
      const hasId = new Set(idTables.map((r) => r.table_name));
      for (const table of TABLES) {
        if (!hasId.has(table)) continue;
        await client.query(`
          SELECT setval(
            pg_get_serial_sequence($1, 'id'),
            GREATEST(COALESCE((SELECT MAX(id) FROM ${table}), 0), 1),
            COALESCE((SELECT MAX(id) FROM ${table}), 0) > 0
          )
        `, [table]);
      }
      console.log('  Sequences realigned.');

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    }

    // ---- 4. Verify -------------------------------------------------------
    await verify(sourceCounts);
  } finally {
    await client.end().catch(() => {});
    sqlite.close();
  }

  async function verify(sourceCounts = null) {
    console.log('\n  Verifying…');
    let drift = 0;
    for (const table of TABLES) {
      const source = sourceCounts
        ? sourceCounts[table]
        : sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
      const { rows } = await client.query(`SELECT COUNT(*)::int AS n FROM ${table}`);
      const target = rows[0].n;
      const ok = source === target;
      if (!ok) drift++;
      if (source > 0 || target > 0) {
        console.log(`    ${ok ? 'ok  ' : 'DRIFT'} ${table.padEnd(22)} sqlite=${String(source).padStart(6)}  postgres=${String(target).padStart(6)}`);
      }
    }

    // Spot-check that money and relations survived the trip.
    const { rows: [spot] } = await client.query(`
      SELECT
        (SELECT COUNT(*)::int FROM order_items oi JOIN orders o ON o.id = oi.order_id) AS items_with_orders,
        (SELECT COUNT(*)::int FROM product_variants v JOIN products p ON p.id = v.product_id) AS variants_with_products,
        (SELECT COALESCE(SUM(total), 0) FROM orders) AS gross
    `);
    console.log(`    referential spot check: ${spot.items_with_orders} order items, ${spot.variants_with_products} variants, gross ${spot.gross}`);

    if (drift > 0) {
      console.log(`\n  ${drift} table(s) differ. Migration is NOT clean.\n`);
      process.exitCode = 3;
    } else {
      console.log('\n  All tables match.\n');
    }
  }
}

function normalize(value) {
  if (value === undefined) return null;
  // better-sqlite3 returns 0/1 for booleans; every boolean column here is a
  // SMALLINT flag, so pass integers through untouched.
  return value;
}

function describe(url) {
  try {
    const u = new URL(url);
    return `${u.host}${u.pathname}`;
  } catch {
    return '(unparseable URL)';
  }
}

function needsSsl(url) {
  try {
    const host = new URL(url).hostname;
    return !['localhost', '127.0.0.1', '::1'].includes(host);
  } catch {
    return true;
  }
}

main().catch((err) => {
  console.error('\n  Migration failed:', err.message);
  if (err.detail) console.error('  Detail:', err.detail);
  process.exitCode = 1;
});
