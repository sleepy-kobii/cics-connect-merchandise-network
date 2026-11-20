#!/usr/bin/env node
/**
 * Reset the LOCAL development database.
 *
 * With no DATABASE_URL this deletes data/cics-connect.db and reseeds it — the
 * original behaviour of `npm run reset`, now cross-platform (no `rm -f`, no
 * shell-specific syntax, so it works in Windows PowerShell).
 *
 * With DATABASE_URL set it refuses to run. Resetting a shared or production
 * database is destructive and must be an explicit, separate decision — use
 * `npm run db:migrate` and `npm run create-admin` for those targets.
 *
 * Usage:
 *   npm run reset          # SQLite only
 *   npm run reset -- --pg  # allow wiping a Postgres database (asks nothing)
 */
import { rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { config } from '../server/config/env.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ALLOW_PG = process.argv.includes('--pg');

function step(label, args) {
  console.log(`\n  ${label}`);
  const result = spawnSync(process.execPath, args, { cwd: ROOT, stdio: 'inherit' });
  if (result.status !== 0) {
    console.error(`\n  Step failed: ${label}\n`);
    process.exit(result.status ?? 1);
  }
}

if (config.databaseUrl) {
  if (!ALLOW_PG) {
    console.error(`
  Refusing to reset a non-SQLite database.

  DATABASE_URL is set, so this would wipe the shared database at
  ${new URL(config.databaseUrl).host}. If that is genuinely what you want:

      npm run reset -- --pg

  For a first-time setup you almost certainly want instead:

      npm run db:migrate
      npm run create-admin
`);
    process.exit(1);
  }
  console.log('\n  Resetting the PostgreSQL database (--pg).');
  step('Applying schema (truncates nothing; tables are recreated idempotently)', ['database/migrate.js']);
  step('Seeding demo data', ['database/seed.js', '--force']);
} else {
  const file = join(ROOT, 'data', 'cics-connect.db');
  for (const suffix of ['', '-wal', '-shm']) {
    rmSync(`${file}${suffix}`, { force: true });
  }
  console.log('  Removed local SQLite database.');
  step('Creating schema', ['database/migrate.js']);
  step('Seeding demo data', ['database/seed.js', '--force']);
}

console.log('\n  Reset complete.\n');
