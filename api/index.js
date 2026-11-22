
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
    res.end(JSON.stringify({
      success: false,
      error: { code: 'DATABASE_UNAVAILABLE', message: 'The database is not reachable.' },
    }));
    return;
  }

  return app(req, res);
}
