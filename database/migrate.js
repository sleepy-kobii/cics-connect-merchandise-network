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
 *   npm run db:migrate -- --check     # READ-ONLY plan: never initialises the
 *                                     # app database, never applies anything
 *   npm run db:migrate                # apply (same DDL a cold start applies)
 *
 * `--check` opens its own read-only connection (SQLite readonly file handle /
 * PostgreSQL default_transaction_read_only = on) and inspects the catalog. It
 * deliberately does NOT call initDatabase(): that function applies the schema
 * and the additive column migrations, which is correct for a server start but
 * would turn a "check" into a migration.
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
  console.log(`  Mode        : ${CHECK_ONLY ? 'check only — read-only connection, applies nothing' : 'apply'}\n`);

  if (CHECK_ONLY) {
    const dialect = config.databaseUrl ? 'postgres' : 'sqlite';
    const ro = dialect === 'postgres'
      ? await (await import('../server/db/postgres.js')).openPostgresReadonly(config.databaseUrl)
      : (await import('../server/db/sqlite.js')).openSqliteReadonly(config.dbPath);
    console.log(`  Connection : ${dialect === 'postgres'
      ? 'read-only PostgreSQL session (default_transaction_read_only = on)'
      : 'read-only SQLite file handle (SQLITE_READONLY on any write)'}\n`);
    try {
      // Objects the schema file declares, read from the file itself.
      const declared = [...sql.matchAll(/CREATE TABLE IF NOT EXISTS\s+([a-z_]+)/g)].map((m) => m[1]);
      const existing = (await ro.all(dialect === 'postgres'
        ? "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = 'public'"
        : "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'", []))
        .map((r) => r.name);
      const missingTables = declared.filter((t) => !existing.includes(t));

      const pending = await pendingColumnMigrations(ro);
      const plan = describeColumnMigrations();
      const isPending = (m) => pending.some((p) => p.table === m.table && p.column === m.column);

      console.log(`  Tables declared in schema : ${declared.length}`);
      console.log(`  Tables present            : ${existing.length}`);
      console.log(`  Tables missing            : ${missingTables.length}${missingTables.length ? ` -> ${missingTables.join(', ')}` : ''}\n`);
      console.log(`  Additive column migrations (${plan.length} known, ${pending.length} pending on this database):`);
      for (const m of plan) {
        const viaTable = isPending(m) && missingTables.includes(m.table);
        console.log(`    [${isPending(m) ? 'PENDING    ' : 'already set'}] ${m.table}.${m.column}${viaTable ? '  (table missing: created with the table)' : ''}`);
      }

      const statementFor = (table) => {
        const re = new RegExp(`CREATE TABLE IF NOT EXISTS ${table} \\([\\s\\S]*?\\n\\);`);
        return sql.match(re)?.[0] ?? `CREATE TABLE IF NOT EXISTS ${table} (...)`;
      };
      if (missingTables.length) {
        console.log('\n  CREATE TABLE statements that WOULD run (nothing has been applied):');
        for (const t of missingTables) console.log(`\n${statementFor(t).split('\n').map((l) => `    ${l}`).join('\n')}`);
        console.log('\n    (+ the indexes and, for incident_events, the Row Level Security statements that follow it in the schema file)');
      }
      const pendingColumns = plan.filter((m) => isPending(m) && !missingTables.includes(m.table));
      if (pendingColumns.length) {
        console.log(`\n  Exact statements that WOULD run on ${dialect} (nothing has been applied):`);
        for (const m of pendingColumns) console.log(`    ${m[dialect]}`);
        console.log('\n  Rollback (if ever needed):');
        for (const m of pendingColumns) console.log(`    ${m.rollback}`);
      }

      let rlsSummary = '';
      if (dialect === 'postgres') {
        const rls = await ro.get(
          "SELECT relrowsecurity AS enabled FROM pg_class WHERE relname = ? AND relnamespace = 'public'::regnamespace",
          ['incident_events'],
        );
        const grants = await ro.all(
          "SELECT grantee, privilege_type FROM information_schema.role_table_grants WHERE table_schema = 'public' AND table_name = ? AND grantee IN ('anon', 'authenticated') ORDER BY grantee, privilege_type",
          ['incident_events'],
        );
        const rlsText = !rls
          ? 'table missing (the schema creates it with RLS enabled and no anon/authenticated privileges)'
          : rls.enabled
            ? 'enabled'
            : 'DISABLED -> the schema would run: ALTER TABLE incident_events ENABLE ROW LEVEL SECURITY';
        const grantsText = grants.length
          ? `${grants.map((g) => `${g.grantee}:${g.privilege_type}`).join(', ')} -> the schema revokes them (REVOKE ALL ... FROM anon, authenticated)`
          : 'none (or roles absent)';
        console.log(`\n  Row Level Security on incident_events : ${rlsText}`);
        console.log(`  anon/authenticated privileges          : ${grantsText}`);
        rlsSummary = !rls ? ', RLS: table missing' : rls.enabled ? ', RLS: enabled' : ', RLS: DISABLED';
      }

      console.log(`\n  Nothing has been written. \`npm run db:migrate\` (or the next application start-up) applies the items above.`);
      console.log(`\n  SUMMARY: ${missingTables.length} table(s) missing, ${pending.length} column(s) pending${rlsSummary}\n`);
    } finally {
      await ro.close();
    }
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
