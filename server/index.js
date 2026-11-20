/**
 * Local development entry point.
 *
 * Initialises the database, validates configuration, then binds a port.
 * On Vercel this file is never used — `api/index.js` exports the app instead.
 */
import { config, validateEnv } from './config/env.js';
import { initDatabase, closeDatabase } from './db/index.js';
import { buildApp } from './app.js';

validateEnv();

const app = buildApp();

const server = await (async () => {
  // Awaiting the database before listening means a misconfigured deployment
  // fails at boot with a clear error instead of on the first request.
  await initDatabase();
  return app.listen(config.port, config.host, () => {
    const driver = config.databaseUrl ? 'PostgreSQL' : 'SQLite';
    console.log(`CICS Connect running on http://localhost:${config.port}  (${driver}, ${config.env})`);
  });
})();

// Graceful shutdown so SQLite flushes its WAL and Postgres closes cleanly.
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.close(async () => {
      await closeDatabase().catch(() => {});
      process.exit(0);
    });
  });
}

export default app;
