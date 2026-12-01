#!/usr/bin/env node
/**
 * Schema migration runner.
 *
 * Applies `database/schema.postgres.sql` (or `schema.sql` on SQLite) to the
 * configured database. Both scripts are written to be idempotent — every
 * object uses IF NOT EXISTS — so running this repeatedly is safe.
 *
 * On Postgres the whole thing runs inside an advisory lock so two cold-starting
 * serverless instances cannot race each other through the DDL.
 *
 * Usage (PowerShell):
 *   $env:DATABASE_URL = "postgresql://..."
 *   npm run db:migrate
 *   npm run db:migrate -- --check     # report only, apply nothing
 */
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { initDatabase, db, closeDatabase } from '../server/db/index.js';
import { pendingColumnMigrations, describeColumnMigrations } from '../server/db/migrations.js';
import { config } from '../server/config/env.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CHECK_ONLY = process.argv.includes('--check');

async function main() {
  const file = config.databaseUrl
    ? join(ROOT, 'database', 'schema.postgres.sql')
    : join(ROOT, 'database', 'schema.sql');

  const sql = readFileSync(file, 'utf8');
  console.log(`\n  Schema file : ${file.replace(ROOT, '.')}`);
  console.log(`  Target      : ${config.databaseUrl ? new URL(config.databaseUrl).host : config.dbPath}`);
  console.log(`  Mode        : ${CHECK_ONLY ? 'check only (applies nothing)' : 'apply'}\n`);

  if (CHECK_ONLY) {
    const statements = sql.split(/;\s*(?:\n|$)/).filter((s) => s.trim() && !s.trim().startsWith('--'));
    console.log(`  ${statements.length} CREATE TABLE/INDEX statements would be ensured (IF NOT EXISTS).`);
    // Read-only: list the additive column migrations this database still needs,
    // with the exact statements that `apply` mode (or the next app start-up)
    // would run. Nothing is written.
    await initDatabase();
    const pending = await pendingColumnMigrations(db());
    const dialect = db().driver === 'postgres' ? 'postgres' : 'sqlite';
    const plan = describeColumnMigrations();
    console.log(`\n  Additive column migrations (${plan.length} known, ${pending.length} pending on this database):`);
    for (const m of plan) {
      const isPending = pending.some((p) => p.table === m.table && p.column === m.column);
      console.log(`    [${isPending ? 'PENDING    ' : 'already set'}] ${m.table}.${m.column}`);
    }
    if (pending.length) {
      console.log('\n  Exact statements that WOULD run (nothing has been applied):');
      for (const m of plan) {
        if (!pending.some((p) => p.table === m.table && p.column === m.column)) continue;
        console.log(`    ${m[dialect]}`);
      }
      console.log('\n  Rollback (if ever needed):');
      for (const m of plan) {
        if (!pending.some((p) => p.table === m.table && p.column === m.column)) continue;
        console.log(`    ${m.rollback}`);
      }
    }
    console.log('\n  (Use the database itself as the source of truth for row counts: npm run db:check)\n');
    await closeDatabase();
    return;
  }

  await initDatabase();
  console.log('  Applying schema…');

  if (config.databaseUrl) {
    // Advisory lock key is arbitrary but must be stable across instances.
    await db().exec('SELECT pg_advisory_lock(918273645)');
    try {
      await db().exec(sql);
    } finally {
      await db().exec('SELECT pg_advisory_unlock(918273645)');
    }
  } else {
    await db().exec(sql);
  }

  const tables = await db().all(
    config.databaseUrl
      ? "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name"
      : "SELECT name AS table_name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    [],
  );
  console.log(`  Done. ${tables.length} tables present:`);
  console.log(`    ${tables.map((t) => t.table_name).join(', ')}\n`);
  await closeDatabase();
}

main().catch((err) => {
  console.error('\n  Migration failed:', err.message);
  process.exitCode = 1;
});
