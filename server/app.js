/**
 * Express application factory.
 *
 * Builds and returns the app WITHOUT binding a port. This split is what lets
 * the same code run as a long-lived server locally and as a serverless
 * function on Vercel — the platform imports `app`, it never calls `listen()`.
 */
import express from 'express';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { config } from './config/env.js';
import { pingDatabase } from './db/index.js';
import { attachUser } from './middleware/auth.js';
import { errorHandler, notFoundHandler } from './middleware/error.js';

import authRoutes from './routes/auth.routes.js';
import setupRoutes from './routes/setup.routes.js';
import catalogRoutes from './routes/catalog.routes.js';
import cartRoutes from './routes/cart.routes.js';
import orderRoutes from './routes/order.routes.js';
import adminRoutes from './routes/admin.routes.js';
import { assetVersion, withAssetVersion } from './utils/assetVersion.js';

export function buildApp() {
  const app = express();

  app.disable('x-powered-by');
  app.set('trust proxy', 1); // Vercel terminates TLS in front of the function

  // Cross-origin access is OFF unless the origin is listed in CORS_ORIGINS.
  // CORS_ORIGINS was documented before but never wired: the API was (and with
  // an empty list still is) same-origin only, which is the secure default.
  // Authentication uses a Bearer token held by the client, not cookies, so
  // credentials are never enabled here — a listed origin may call the API,
  // it can never ride on a visitor's cookie.
  const allowedOrigins = new Set(config.corsOrigins);
  app.use((req, res, next) => {
    const origin = req.get('origin');
    if (origin && allowedOrigins.has(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,DELETE,OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
      res.setHeader('Access-Control-Max-Age', '600');
    }
    if (req.method === 'OPTIONS') return res.status(204).end();
    return next();
  });

  app.use(express.json({ limit: '256kb' }));
  app.use(attachUser);

  // Conservative security headers. The app serves no third-party script, so a
  // strict CSP is safe and blocks injected script execution.
  //
  // img-src is the one exception: product photos live in Supabase Storage and
  // are rendered from its public URL. Without that origin every uploaded image
  // would be blocked by the browser even though the upload itself succeeded.
  const imageOrigins = ["'self'", 'data:', 'blob:'];
  if (config.supabaseUrl) {
    try {
      imageOrigins.push(new URL(config.supabaseUrl).origin);
    } catch {
      // A malformed SUPABASE_URL must not take the whole app down; the upload
      // service already reports it as unconfigured.
    }
  }
  // Supabase serves storage through both the project host and the regional
  // CDN host, so allow the project domain and its subdomains explicitly.
  const imgSrc = [...imageOrigins, 'https://*.supabase.co', 'https://*.supabase.in'].join(' ');

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (config.isProduction) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    res.setHeader(
      'Content-Security-Policy',
      `default-src 'self'; img-src ${imgSrc}; style-src 'self' 'unsafe-inline'; script-src 'self'; font-src 'self'; connect-src 'self'`,
    );
    next();
  });

  /**
   * Liveness + readiness. Reports that the process is up and whether the
   * database answers; never leaks connection strings or driver errors beyond
   * a boolean and a latency.
   */
  app.get('/api/health', async (_req, res) => {
    const db = await pingDatabase();
    res.status(db.ok ? 200 : 503).json({
      success: db.ok,
      data: {
        status: db.ok ? 'ok' : 'degraded',
        env: config.env,
        database: { driver: db.driver, reachable: db.ok, latencyMs: db.latencyMs },
        uptimeSeconds: Math.round(process.uptime()),
      },
    });
  });

  app.use('/api/setup', setupRoutes);
  app.use('/api/auth', authRoutes);
  app.use('/api', catalogRoutes);
  app.use('/api/cart', cartRoutes);
  app.use('/api/orders', orderRoutes);
  app.use('/api/admin', adminRoutes);

  // Unknown /api routes must answer with the JSON envelope, never index.html.
  app.use('/api', notFoundHandler);

  // Static client.
  //
  // `must-revalidate` + no-cache is deliberate: this app ships plain ES modules
  // and one stylesheet with no build step, so filenames never change between
  // deploys. Without it a browser can keep serving yesterday's CSS/JS after an
  // edit — the page looks unchanged even though the server has the new files.
  // The ETag still makes the common case a cheap 304.
  const clientDir = join(config.root, 'client');
  app.use(express.static(clientDir, {
    extensions: ['html'],
    index: 'index.html',
    etag: true,
    lastModified: true,
    setHeaders(res) {
      res.setHeader('Cache-Control', 'no-cache, must-revalidate');
    },
  }));

  // Every HTML entry point is served through the same injector, so the
  // ?v=<hash> on the stylesheet and entry module always matches the bytes on
  // disk. This is what makes a redesign actually reach a browser that already
  // has the old files cached.
  const version = assetVersion(clientDir);
  const sendIndex = (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache, must-revalidate');
    let html;
    try {
      html = readFileSync(join(clientDir, 'index.html'), 'utf8');
    } catch {
      return res.status(500).type('text/plain').send('index.html is missing');
    }
    res.type('html').send(withAssetVersion(html, version));
  };

  app.get('/', sendIndex);

  // SPA fallback — client-rendered routes return index.html so a deep link works.
  //
  // But a missing *asset* must 404, not hand back HTML with a 200. The old
  // catch-all did exactly that, so a deleted image or a typo in a module path
  // looked like a successful request whose body happened to be markup: the
  // browser reported no failed request, and the breakage only showed up as a
  // silently blank area. Anything with a file extension, and anything under a
  // static directory, is treated as an asset and allowed to fall through to the
  // 404 handler below.
  const ASSET_PATH = /^\/(?:assets|js|styles|images|fonts)\/|\.[a-z0-9]{2,5}$/i;
  app.get(/^\/(?!api\/).*/, (req, res, next) => {
    if (ASSET_PATH.test(req.path)) return next();
    return sendIndex(req, res);
  });

  // Nothing matched: a missing asset asked for a file that is not there, so say
  // so with a real status. The API has its own JSON 404 inside the router.
  app.use((req, res) => {
    res.status(404).type('text/plain').send(`Not found: ${req.path}`);
  });

  app.use(errorHandler);

  return app;
}
