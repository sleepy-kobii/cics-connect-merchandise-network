/**
 * Vercel entry point.
 *
 * Vercel's zero-config Express detection looks for a default export from one
 * of the recognised root files (`app`, `index`, `server` …) or a module that
 * calls `app.listen()`. This file is that default export, so no `vercel.json`
 * is required for routing.
 *
 * Local development does NOT use this file — `npm run dev` starts
 * `server/index.js`, which talks to SQLite under `data/`. Here the database is
 * always the managed PostgreSQL instance in DATABASE_URL.
 */
import { buildApp } from './server/app.js';
import { initDatabase } from './server/db/index.js';
import { validateEnv } from './server/config/env.js';

// Fail fast and loudly on a misconfigured deployment, at cold start rather
// than on the first user request.
validateEnv();

const app = buildApp();

// One initialisation per instance. A cold start pays for the pool handshake
// once, not once per request.
const ready = initDatabase();

export default async function handler(req, res) {
  try {
    await ready;
  } catch (err) {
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
