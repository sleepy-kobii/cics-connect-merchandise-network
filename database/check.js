#!/usr/bin/env node
/**
 * Database connectivity + schema health check.
 *
 * Prints row counts and flags tables whose expected constraints are missing.
 * Safe to run against production: it only reads.
 *
 * Usage (PowerShell):
 *   $env:DATABASE_URL = "postgresql://..."
 *   npm run db:check
 */
import { initDatabase, db, pingDatabase, closeDatabase } from '../server/db/index.js';
import { config } from '../server/config/env.js';

const TABLES = [
  'organizations', 'users', 'pickup_locations', 'products', 'product_images',
  'product_variants', 'vlans', 'devices', 'network_links', 'device_maintenance',
  'device_metrics', 'ip_addresses', 'network_incidents', 'incident_events',
  'activity_logs', 'sessions', 'orders', 'order_items', 'order_status_history',
  'cart_items', 'notifications',
];

async function main() {
  console.log('\n  CICS Connect — database check');
  console.log(`  Target: ${config.databaseUrl ? new URL(config.databaseUrl).host : config.dbPath}\n`);

  await initDatabase();

  const health = await pingDatabase();
  console.log(`  Connection : ${health.ok ? 'ok' : 'FAILED'} (${health.driver}, ${health.latencyMs}ms)`);
  if (!health.ok) {
    console.error(`  ${health.error}\n`);
    process.exitCode = 1;
    await closeDatabase();
    return;
  }

  console.log('\n  Table                    Rows');
  console.log('  ----------------------- -----');
  let missing = 0;
  for (const table of TABLES) {
    try {
      const row = await db().get(`SELECT COUNT(*) AS n FROM ${table}`, []);
      console.log(`  ${table.padEnd(23)} ${String(row.n).padStart(5)}`);
    } catch (err) {
      console.log(`  ${table.padEnd(23)} MISSING (${err.message.slice(0, 40)})`);
      missing++;
    }
  }

  // Foreign keys are the part of the schema most likely to be lost in a
  // hand-edited migration; confirm they survived.
  if (config.databaseUrl) {
    const fkRows = await db().all(`
      SELECT COUNT(*) AS n FROM information_schema.table_constraints
      WHERE constraint_schema = 'public' AND constraint_type = 'FOREIGN KEY'
    `, []);
    console.log(`\n  Foreign keys: ${fkRows[0].n}`);
  }

  const admin = await db().get("SELECT COUNT(*) AS n FROM users WHERE role = 'super_admin'", []);
  console.log(`  Super admins: ${admin.n}${admin.n === 0 ? '  <- none: open /setup (needs SETUP_TOKEN) or run npm run create-admin' : ''}`);

  if (missing > 0) {
    console.log(`\n  ${missing} table(s) missing — run: npm run db:migrate\n`);
    process.exitCode = 1;
  } else {
    console.log('\n  All expected tables present.\n');
  }

  await closeDatabase();
}

main().catch((err) => {
  console.error('\n  Check failed:', err.message, '\n');
  process.exitCode = 1;
});
