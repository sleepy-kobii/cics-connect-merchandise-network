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
  console.log(`  Mode        : ${CHECK_ONLY ? 'check only' : 'apply'}\n`);

  if (CHECK_ONLY) {
    const statements = sql.split(/;\s*(?:\n|$)/).filter((s) => s.trim() && !s.trim().startsWith('--'));
    console.log(`  ${statements.length} statements would be checked.`);
    console.log('  (Use the database itself as the source of truth: npm run db:check)\n');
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
