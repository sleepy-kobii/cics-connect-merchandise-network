/**
 * Additive schema migrations.
 *
 * The schema files (`database/schema.sql`, `database/schema.postgres.sql`) are
 * written with CREATE TABLE IF NOT EXISTS, which creates missing tables but can
 * never add a column to a table that already exists. Every column that was
 * added to an existing table after the first release is listed here and applied
 * idempotently on start-up, for BOTH dialects:
 *
 *   PostgreSQL : ALTER TABLE t ADD COLUMN IF NOT EXISTS c <def>
 *   SQLite     : PRAGMA table_info(t) → ALTER TABLE t ADD COLUMN c <def>
 *                (SQLite has no IF NOT EXISTS for columns, so the check is ours)
 *
 * Rules this list must obey — it runs against the production database on the
 * first cold start after a deploy:
 *   • ADD COLUMN only. Never DROP, RENAME, or rewrite existing data.
 *   • Every column is NULLable or carries a constant DEFAULT, so the statement
 *     is metadata-only on PostgreSQL 11+ (no table rewrite, no long lock).
 *   • Both dialect definitions must describe the same column.
 *   • Reversible: each entry can be undone with ALTER TABLE t DROP COLUMN c.
 *
 * New tables are NOT listed here; they belong in the schema files, where
 * CREATE TABLE IF NOT EXISTS already makes them idempotent.
 */
export const COLUMN_MIGRATIONS = [
  // ---- Phase 9: forced password change on first sign-in -------------------
  { table: 'users', column: 'must_change_password',
    sqlite: 'INTEGER NOT NULL DEFAULT 0 CHECK (must_change_password IN (0, 1))',
    postgres: 'BOOLEAN NOT NULL DEFAULT false' },

  // ---- Phase 5: product variant option types ------------------------------
  // NULLable on purpose: legacy rows keep their meaning (derived on read from
  // `size`/`color`); new rows always populate both.
  { table: 'product_variants', column: 'option_type',
    sqlite: 'TEXT CHECK (option_type IS NULL OR option_type IN (\'size\', \'color\', \'material\', \'custom\'))',
    postgres: 'TEXT CHECK (option_type IS NULL OR option_type IN (\'size\', \'color\', \'material\', \'custom\'))' },
  { table: 'product_variants', column: 'option_value',
    sqlite: 'TEXT', postgres: 'TEXT' },

  // ---- Phase 4: pickup scheduling -----------------------------------------
  { table: 'pickup_locations', column: 'instructions',
    sqlite: "TEXT NOT NULL DEFAULT ''", postgres: "TEXT NOT NULL DEFAULT ''" },
  // JSON array of "HH:MM-HH:MM" strings; NULL = no slot booking for this location.
  { table: 'pickup_locations', column: 'time_slots',
    sqlite: 'TEXT', postgres: 'TEXT' },
  { table: 'pickup_locations', column: 'lead_days',
    sqlite: 'INTEGER NOT NULL DEFAULT 0 CHECK (lead_days >= 0)',
    postgres: 'INTEGER NOT NULL DEFAULT 0 CHECK (lead_days >= 0)' },
  { table: 'pickup_locations', column: 'max_advance_days',
    sqlite: 'INTEGER NOT NULL DEFAULT 14 CHECK (max_advance_days >= 1)',
    postgres: 'INTEGER NOT NULL DEFAULT 14 CHECK (max_advance_days >= 1)' },
  // 0 = unlimited; otherwise at most N active orders per (location, date, slot).
  { table: 'pickup_locations', column: 'slot_capacity',
    sqlite: 'INTEGER NOT NULL DEFAULT 0 CHECK (slot_capacity >= 0)',
    postgres: 'INTEGER NOT NULL DEFAULT 0 CHECK (slot_capacity >= 0)' },
  { table: 'orders', column: 'pickup_date',
    sqlite: 'TEXT', postgres: 'TEXT' },          // ISO 'YYYY-MM-DD'; TEXT on both to keep one shape
  { table: 'orders', column: 'pickup_time_slot',
    sqlite: 'TEXT', postgres: 'TEXT' },

  // ---- Phase 10: incident management --------------------------------------
  { table: 'network_incidents', column: 'resolution_notes',
    sqlite: "TEXT NOT NULL DEFAULT ''", postgres: "TEXT NOT NULL DEFAULT ''" },
  // How the topology edge was established. Everything created before this
  // column existed was entered by an administrator, hence 'manual'.
  { table: 'network_links', column: 'source',
    sqlite: 'TEXT NOT NULL DEFAULT \'manual\' CHECK (source IN (\'manual\', \'discovered\'))',
    postgres: 'TEXT NOT NULL DEFAULT \'manual\' CHECK (source IN (\'manual\', \'discovered\'))' },
];

/** Columns that still have to be added, as [{ table, column }]. Read-only. */
export async function pendingColumnMigrations(adapter) {
  const pending = [];
  for (const m of COLUMN_MIGRATIONS) {
    const exists = adapter.driver === 'postgres'
      ? await pgColumnExists(adapter, m.table, m.column)
      : await sqliteColumnExists(adapter, m.table, m.column);
    if (!exists) pending.push({ table: m.table, column: m.column });
  }
  return pending;
}

async function pgColumnExists(adapter, table, column) {
  const row = await adapter.get(
    `SELECT 1 AS present FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = ? AND column_name = ?`,
    [table, column],
  );
  return Boolean(row);
}

async function sqliteColumnExists(adapter, table, column) {
  const rows = await adapter.all(`PRAGMA table_info(${table})`, []);
  return rows.some((r) => r.name === column);
}

/**
 * Applies every missing column. Returns the list of columns it added (empty
 * when the database was already up to date). Safe to call on every start-up.
 */
export async function applyColumnMigrations(adapter) {
  const pending = await pendingColumnMigrations(adapter);
  for (const m of COLUMN_MIGRATIONS) {
    if (!pending.some((p) => p.table === m.table && p.column === m.column)) continue;
    if (adapter.driver === 'postgres') {
      // IF NOT EXISTS keeps the statement itself idempotent even if another
      // instance raced us between the check above and this statement.
      // `exec` bypasses the INSERT→RETURNING rewrite that `run` applies.
      await adapter.exec(`ALTER TABLE ${m.table} ADD COLUMN IF NOT EXISTS ${m.column} ${m.postgres}`);
    } else {
      await adapter.exec(`ALTER TABLE ${m.table} ADD COLUMN ${m.column} ${m.sqlite}`);
    }
  }
  return pending;
}

/** Human-readable plan, used by `npm run db:migrate -- --check`. */
export function describeColumnMigrations() {
  return COLUMN_MIGRATIONS.map((m) => ({
    table: m.table,
    column: m.column,
    postgres: `ALTER TABLE ${m.table} ADD COLUMN IF NOT EXISTS ${m.column} ${m.postgres};`,
    sqlite: `ALTER TABLE ${m.table} ADD COLUMN ${m.column} ${m.sqlite};`,
    rollback: `ALTER TABLE ${m.table} DROP COLUMN ${m.column};`,
  }));
}
