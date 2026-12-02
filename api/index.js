
import { validateEnv } from '../server/config/env.js';
import { initDatabase } from '../server/db/index.js';
import { buildApp } from '../server/app.js';

// Validate production environment variables.
validateEnv();

// Build the Express application.
const app = buildApp();

// Initialize the database once per function instance.
let databaseReady;

export default async function handler(req, res) {
  databaseReady ??= initDatabase();

  try {
    await databaseReady;
  } catch (err) {
    databaseReady = null;
    console.error('[startup]', err.message);
    res.statusCode = 503;
    res.setHeader('Content-Type', 'application/json');
    // DB_AUTO_MIGRATE=false: say what is wrong without listing schema details.
    const schemaBehind = err?.code === 'SCHEMA_BEHIND';
    res.end(JSON.stringify({
      success: false,
      error: schemaBehind
        ? { code: 'SCHEMA_BEHIND', message: 'The database schema is behind this deployment. Run the pending migration, then retry.' }
        : { code: 'DATABASE_UNAVAILABLE', message: 'The database is not reachable.' },
    }));
    return;
  }

  return app(req, res);
}
