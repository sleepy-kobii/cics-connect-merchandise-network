#!/usr/bin/env node
/**
 * HTTP security posture — run against a disposable local server (SQLite).
 *
 *   node tests/security.test.js            (starts its own servers on :3111 / :3112)
 *   BASE_URL=... node tests/security.test.js (uses an existing server for the header checks)
 *
 * Covers the review items that are properties of the HTTP layer rather than of
 * a feature: CORS (off by default, allow-list when configured, never
 * credentialed), security headers and CSP, body-size limits, JSON error
 * envelope for unknown API routes, real 404s for missing assets, authentication
 * required on admin routes, and the login rate limit.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(fileURLToPath(import.meta.url), '..', '..');
const SERVER = join(ROOT, 'server', 'index.js');
let passed = 0, failed = 0;
const check = (name, cond, detail = '') => {
  if (cond) { passed++; console.log(`  PASS  ${name}`); }
  else { failed++; console.log(`  FAIL  ${name}${detail ? ` ${detail}` : ''}`); }
};
const section = (t) => console.log(`\n== ${t}`);

const children = [];
const tmp = mkdtempSync(join(tmpdir(), 'cics-sec-'));
async function startServer(port, extraEnv) {
  const child = spawn(process.execPath, ['-r', 'dotenv/config', SERVER], {
    cwd: ROOT,
    env: { ...process.env, DATABASE_URL: '', DB_PATH: join(tmp, `s${port}.db`), PORT: String(port), HOST: '127.0.0.1', ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  children.push(child);
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(`http://127.0.0.1:${port}/api/health`); if (r.status === 200) return `http://127.0.0.1:${port}`; } catch { /* not yet */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`server on :${port} did not become healthy`);
}
const req = (base, path, init = {}) => fetch(base + path, { redirect: 'manual', ...init });

try {
  const A = process.env.BASE_URL || await startServer(3111, { CORS_ORIGINS: 'https://app.example.com, https://admin.example.com' });
  const B = await startServer(3112, {});

  section('CORS — same-origin only unless the origin is allow-listed');
  const pre = await req(A, '/api/products', { method: 'OPTIONS', headers: { Origin: 'https://app.example.com', 'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': 'authorization' } });
  check('preflight from an allow-listed origin → 204 with Access-Control-Allow-Origin', pre.status === 204 && pre.headers.get('access-control-allow-origin') === 'https://app.example.com', `${pre.status} ${pre.headers.get('access-control-allow-origin')}`);
  check('preflight allows the methods/headers the client uses', /PATCH/.test(pre.headers.get('access-control-allow-methods') ?? '') && /authorization/i.test(pre.headers.get('access-control-allow-headers') ?? ''));
  check('credentials are never enabled (Bearer tokens, not cookies)', pre.headers.get('access-control-allow-credentials') === null);
  const preBad = await req(A, '/api/products', { method: 'OPTIONS', headers: { Origin: 'https://evil.example.net', 'Access-Control-Request-Method': 'GET' } });
  check('preflight from any other origin → no CORS headers (browser blocks it)', preBad.headers.get('access-control-allow-origin') === null);
  const preB = await req(B, '/api/products', { method: 'OPTIONS', headers: { Origin: 'https://app.example.com', 'Access-Control-Request-Method': 'GET' } });
  check('with CORS_ORIGINS unset nothing is allowed cross-origin', preB.headers.get('access-control-allow-origin') === null);
  const getOk = await req(A, '/api/products', { headers: { Origin: 'https://admin.example.com' } });
  check('actual request from an allow-listed origin carries the header', getOk.headers.get('access-control-allow-origin') === 'https://admin.example.com' && /Origin/.test(getOk.headers.get('vary') ?? ''));
  const getBad = await req(A, '/api/products', { headers: { Origin: 'https://evil.example.net' } });
  check('actual request from any other origin carries no CORS header', getBad.headers.get('access-control-allow-origin') === null);

  section('Security headers');
  const home = await req(A, '/');
  check('index served with CSP default-src \'self\' and script-src \'self\'', /default-src 'self'/.test(home.headers.get('content-security-policy') ?? '') && /script-src 'self'/.test(home.headers.get('content-security-policy') ?? ''));
  check('CSP does not allow inline scripts', !/script-src[^;]*'unsafe-inline'/.test(home.headers.get('content-security-policy') ?? ''));
  check('X-Content-Type-Options: nosniff', home.headers.get('x-content-type-options') === 'nosniff');
  check('X-Frame-Options: SAMEORIGIN (clickjacking)', home.headers.get('x-frame-options') === 'SAMEORIGIN');
  check('Referrer-Policy set', Boolean(home.headers.get('referrer-policy')));
  check('Permissions-Policy disables camera/microphone/geolocation', /camera=\(\)/.test(home.headers.get('permissions-policy') ?? ''));
  check('X-Powered-By is not disclosed', home.headers.get('x-powered-by') === null);
  const asset = await req(A, '/js/does-not-exist.js');
  check('missing asset → real 404, not HTML with 200', asset.status === 404 && !/^\s*<!doctype html/i.test(await asset.text()));
  const api404 = await req(A, '/api/nope');
  const api404json = await api404.json().catch(() => null);
  check('unknown API route → JSON 404 envelope', api404.status === 404 && api404json?.success === false && api404json?.error?.code === 'NOT_FOUND');

  section('Request limits and authentication');
  const big = await req(A, '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ identifier: 'x'.repeat(300 * 1024), password: 'y', expectedRole: 'student' }) });
  const bigJson = await big.json().catch(() => null);
  check('JSON body over 256 KB → 413 PAYLOAD_TOO_LARGE', big.status === 413 && bigJson?.error?.code === 'PAYLOAD_TOO_LARGE', `${big.status} ${bigJson?.error?.code}`);
  const admin = await req(A, '/api/admin/organizations');
  check('admin routes require authentication (401 JSON)', admin.status === 401 && (await admin.json())?.error?.code === 'UNAUTHORIZED');
  const upload = await req(A, '/api/admin/product-images', { method: 'POST', headers: { 'Content-Type': 'image/png' }, body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64') });
  check('upload route requires authentication (401), nothing is stored', upload.status === 401);

  section('Login rate limit (8 failed attempts per IP per 15 min)');
  const statuses = [];
  for (let i = 0; i < 9; i++) {
    const r = await req(A, '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ identifier: `nobody${i}@cics.edu.ph`, password: 'wrong-password', expectedRole: 'student' }) });
    statuses.push(r.status);
  }
  check('first attempts are refused with 401 (unknown account)', statuses.slice(0, 7).every((s) => s === 401), statuses.join(','));
  check('after the limit the login endpoint answers 429 with Retry-After', statuses[8] === 429, statuses.join(','));
  const retry = await req(A, '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ identifier: 'again@cics.edu.ph', password: 'x', expectedRole: 'student' }) });
  check('429 carries a Retry-After header', retry.status === 429 && Boolean(retry.headers.get('retry-after')));

  console.log(`\nRESULT: ${passed} passed, ${failed} failed`);
} catch (err) {
  failed++;
  console.log(`  FAIL  suite crashed: ${err.message}`);
  console.log(`\nRESULT: ${passed} passed, ${failed} failed`);
} finally {
  for (const c of children) { try { c.kill('SIGTERM'); } catch { /* gone */ } }
  await new Promise((r) => setTimeout(r, 300));
  rmSync(tmp, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
