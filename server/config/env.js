import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

function read(processEnv, key, fallback) {
  const value = processEnv[key];
  return value === undefined || value === '' ? fallback : value;
}

function bool(value, fallback = false) {
  if (value === undefined) return fallback;
  return /^(1|true|yes|on)$/i.test(String(value));
}

const nodeEnv = read(process.env, 'NODE_ENV', 'development');
const isProduction = nodeEnv === 'production';

export const config = {
  root: ROOT,
  port: Number(read(process.env, 'PORT', 3000)),
  host: read(process.env, 'HOST', '0.0.0.0'),
  env: nodeEnv,
  isProduction,
  isVercel: Boolean(process.env.VERCEL),

  /** When present, PostgreSQL is used. Absent means SQLite. */
  databaseUrl: read(process.env, 'DATABASE_URL', ''),
  dbPath: read(process.env, 'DB_PATH', join(ROOT, 'data', 'cics-connect.db')),
  pgPoolMax: Number(read(process.env, 'PG_POOL_MAX', 3)),

  /**
   * Who applies schema changes. `true` (default, the behaviour every earlier
   * release had): every cold start brings the database up to date with the
   * idempotent schema file and the additive column migrations. `false`: the
   * application never issues DDL — start-up only VERIFIES the schema (read-
   * only) and refuses to serve until an operator has run `npm run db:migrate`.
   * Set it to false to separate production migrations from ordinary start-up.
   */
  autoMigrate: bool(process.env.DB_AUTO_MIGRATE, true),

  sessionTtlHours: Number(read(process.env, 'SESSION_TTL_HOURS', 24 * 7)),

  /** Seed data password. Only the seeder reads this; never used at runtime. */
  seedPassword: read(process.env, 'SEED_PASSWORD', 'CicsConnect2024!'),

  /** Supabase Storage — product images. Server-side only. */
  supabaseUrl: read(process.env, 'SUPABASE_URL', ''),
  supabaseServiceKey: read(process.env, 'SUPABASE_SERVICE_ROLE_KEY', ''),
  supabaseStorageBucket: read(process.env, 'SUPABASE_STORAGE_BUCKET', 'product-images'),

  /**
   * One-time first-run setup token. While unset, the /setup endpoint refuses
   * every request. Remove it from the host after the first super admin exists.
   */
  setupToken: read(process.env, 'SETUP_TOKEN', ''),

  /**
   * The only address the first super administrator may be created with. Fixed
   * in code rather than configurable: it is an identity decision, not a
   * deployment setting, and a typo in an env var should not be able to mint a
   * second privileged account.
   */
  setupEmail: read(process.env, 'SETUP_EMAIL', 'superadmin@cics.edu.ph').toLowerCase(),

  /**
   * Extra origins allowed to call the API from a browser. Empty by default:
   * the frontend is served from the same origin, so CORS is not needed.
   */
  corsOrigins: read(process.env, 'CORS_ORIGINS', '').split(',').map((s) => s.trim()).filter(Boolean),
};

/**
 * Fails fast on a misconfigured deployment instead of surfacing the problem as
 * a confusing 500 later. Errors are collected so the operator sees every
 * problem at once.
 */
export function validateEnv() {
  const errors = [];

  if (config.isProduction) {
    if (!config.databaseUrl) {
      errors.push('DATABASE_URL is required when NODE_ENV=production (SQLite files do not persist on serverless hosts).');
    }
    if (config.databaseUrl && !/^postgres(ql)?:\/\//i.test(config.databaseUrl)) {
      errors.push('DATABASE_URL must be a postgres:// connection string.');
    }
    // The seed password is only read by database/seed.js, which already
    // refuses to run when NODE_ENV=production, so it needs no runtime check.
  }

  if (config.isVercel && !config.databaseUrl) {
    // On Vercel the filesystem is read-only and ephemeral; a SQLite file would
    // silently lose every write.
    errors.push('DATABASE_URL must be set on Vercel — the local filesystem is not persistent.');
  }

  if (!Number.isFinite(config.sessionTtlHours) || config.sessionTtlHours <= 0) {
    errors.push('SESSION_TTL_HOURS must be a positive number.');
  }
  if (!Number.isFinite(config.pgPoolMax) || config.pgPoolMax < 1) {
    errors.push('PG_POOL_MAX must be at least 1.');
  }

  if (errors.length) {
    const message = `Invalid environment configuration:\n  - ${errors.join('\n  - ')}`;
    if (config.isProduction) throw new Error(message);
    console.warn(`[config] ${message}`);
  }
  return errors;
}

export { ROOT, bool };
