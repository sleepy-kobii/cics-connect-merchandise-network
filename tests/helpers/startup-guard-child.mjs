/**
 * Child process for tests/startup-guard.test.js.
 *
 * Boots the real application database layer with the environment the parent
 * chose (DB_AUTO_MIGRATE / DB_PATH / DATABASE_URL) and reports what happened:
 *   GUARD_MODE=init     → initDatabase() only
 *   GUARD_MODE=handler  → the Vercel handler from api/index.js with a mock req/res
 * Prints one JSON line; never throws.
 */
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..', '..');
const mode = process.env.GUARD_MODE || 'init';
const out = { mode, autoMigrate: process.env.DB_AUTO_MIGRATE ?? '(unset)' };
try {
  if (mode === 'handler') {
    const { default: handler } = await import(pathToFileURL(resolve(root, 'api', 'index.js')).href);
    const res = {
      statusCode: 200, headers: {}, body: null,
      setHeader(k, v) { this.headers[k] = v; },
      end(chunk) { this.body = chunk; },
    };
    await handler({ method: 'GET', url: '/api/health', headers: {} }, res);
    out.status = res.statusCode;
    try { out.body = JSON.parse(res.body); } catch { out.body = res.body; }
  } else {
    const { initDatabase, closeDatabase } = await import(pathToFileURL(resolve(root, 'server', 'db', 'index.js')).href);
    try {
      await initDatabase();
      out.outcome = 'ok';
    } catch (err) {
      out.outcome = 'rejected';
      out.code = err.code ?? null;
      out.name = err.name ?? null;
      out.message = err.message;
    } finally {
      await closeDatabase().catch(() => {});
    }
  }
} catch (err) {
  out.outcome = 'crashed';
  out.message = err.message;
}
console.log(JSON.stringify(out));
