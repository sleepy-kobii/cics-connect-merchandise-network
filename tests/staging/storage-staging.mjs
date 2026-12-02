#!/usr/bin/env node
/**
 * Supabase Storage — STAGING verification of the real upload path.
 *
 *   npm run test:storage:staging
 *
 * Drives the application's own storage service (server/services/storage.service.js)
 * — the exact code behind POST /api/admin/product-images — against a NON-PRODUCTION
 * Supabase project and a dedicated bucket, and checks: supported formats, the
 * size limit, magic-byte validation, authorization, UUID object naming, upload,
 * retrieval, replacement, deletion and cleanup.
 *
 * Refuses to run unless ALL of these hold (exit code 2 = NOT PERFORMED):
 *   STAGING_SUPABASE_URL              https://<ref>.supabase.co   (host must be *.supabase.co)
 *   STAGING_SUPABASE_SERVICE_ROLE_KEY  the STAGING project's service key — never production's
 *   STAGING_STORAGE_BUCKET             bucket name containing "staging" or "test" (default product-images-staging)
 *   STAGING_CONFIRM                    must be exactly: this-is-not-production
 *   PRODUCTION_SUPABASE_PROJECT_REF    optional; when set, a URL with that ref is refused
 *
 * Everything it uploads is deleted again at the end (also on failure). Nothing is
 * written to the production project or bucket. Exit codes: 0 all passed, 1 a check
 * failed, 2 not performed (preconditions missing).
 */
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { randomBytes } from 'node:crypto';

const URL_ = process.env.STAGING_SUPABASE_URL ?? '';
const KEY = process.env.STAGING_SUPABASE_SERVICE_ROLE_KEY ?? '';
const BUCKET = process.env.STAGING_STORAGE_BUCKET ?? 'product-images-staging';
const CONFIRM = process.env.STAGING_CONFIRM ?? '';
const PROD_REF = process.env.PRODUCTION_SUPABASE_PROJECT_REF ?? '';
const ROOT = resolve(import.meta.dirname, '..', '..');

let pass = 0, fail = 0;
const check = (name, ok, detail = '') => {
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
};
// The local checks (upload policy + magic bytes) need no credentials and always run.
// The network section runs only when every precondition below holds.
let networkEnabled = Boolean(URL_ && KEY);
let why = '';
let host = '';
try { host = networkEnabled ? new URL(URL_).hostname : ''; } catch { networkEnabled = false; why = 'STAGING_SUPABASE_URL is not a valid URL.'; }
const ref = host.split('.')[0];
if (networkEnabled && !/(^|\.)supabase\.(co|in)$/.test(host)) { networkEnabled = false; why = `refusing host "${host}" — only *.supabase.co / *.supabase.in projects are accepted.`; }
if (networkEnabled && PROD_REF && ref === PROD_REF) { networkEnabled = false; why = `refusing project ${ref} — it is PRODUCTION_SUPABASE_PROJECT_REF.`; }
if (networkEnabled && CONFIRM !== 'this-is-not-production') { networkEnabled = false; why = 'STAGING_CONFIRM must be exactly "this-is-not-production".'; }
if (networkEnabled && !/staging|test/i.test(BUCKET)) { networkEnabled = false; why = `refusing bucket "${BUCKET}" — its name must contain "staging" or "test".`; }
if (!networkEnabled && !why) why = 'STAGING_SUPABASE_URL / STAGING_SUPABASE_SERVICE_ROLE_KEY are not set (no staging credentials in this environment).';

// Point the application's config at STAGING before the service module loads.
process.env.SUPABASE_URL = URL_ || 'https://staging-placeholder.invalid';
process.env.SUPABASE_SERVICE_ROLE_KEY = KEY || 'placeholder';
process.env.SUPABASE_STORAGE_BUCKET = BUCKET;
delete process.env.DATABASE_URL;
const storage = await import(pathToFileURL(resolve(ROOT, 'server', 'services', 'storage.service.js')).href);
const base = (URL_ || '').replace(/\/+$/, '');
const authed = { Authorization: `Bearer ${KEY}`, apikey: KEY };
const created = [];

/* ------------------------------------------------------------ fixtures */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00]), randomBytes(64)]);
const WEBP = Buffer.concat([Buffer.from('RIFF', 'ascii'), Buffer.from([0x40, 0x00, 0x00, 0x00]), Buffer.from('WEBP', 'ascii'), randomBytes(64)]);
const TEXT = Buffer.from('<?php echo "not an image"; ?>\n', 'utf8');
const expectedError = (fn, status, re) => {
  try { fn(); return false; } catch (err) { return err.status === status && re.test(err.message ?? ''); }
};

console.log(`\nSupabase Storage staging verification — ${networkEnabled ? `project ${ref}, bucket ${BUCKET}` : 'LOCAL CHECKS ONLY (no staging credentials)'}`);
/* ------------------------------------------------------ 1. policy (local) */
console.log('\n== Upload policy (no network)');
const limits = storage.describeLimits();
check('size limit is 4.5 MB (Vercel function body limit)', limits.maxBytes === 4.5 * 1024 * 1024, `${limits.maxBytes}`);
check('supported formats are jpg, png, webp', JSON.stringify(limits.formats) === JSON.stringify(['jpg', 'png', 'webp']));
if (networkEnabled) check('storage reports itself configured for the staging project', storage.isStorageConfigured() === true);
/* ------------------------------------------------- 2. magic bytes (local) */
console.log('\n== Magic-byte validation (no network)');
check('real PNG with image/png → accepted, extension png', storage.assertValidImage(PNG, 'image/png')?.extension === 'png');
check('real JPEG with image/jpeg → accepted, extension jpg', storage.assertValidImage(JPEG, 'image/jpeg; charset=binary')?.extension === 'jpg');
check('real WebP with image/webp → accepted, extension webp', storage.assertValidImage(WEBP, 'image/webp')?.extension === 'webp');
check('PNG with no declared type → accepted (sniffed)', storage.assertValidImage(PNG)?.mimeType === 'image/png');
check('script text declared image/png → rejected (422, unsupported type)', expectedError(() => storage.assertValidImage(TEXT, 'image/png'), 422, /Only JPG, PNG and WebP/));
check('PNG declared image/jpeg → rejected (422, type mismatch)', expectedError(() => storage.assertValidImage(PNG, 'image/jpeg'), 422, /do not match/));
check('empty body → rejected (422)', expectedError(() => storage.assertValidImage(Buffer.alloc(0), 'image/png'), 422, /empty/i));
check('file over 4.5 MB → rejected before upload (422)', expectedError(() => storage.assertValidImage(Buffer.concat([PNG, randomBytes(storage.MAX_BYTES)]), 'image/png'), 422, /smaller/));
check('truncated header (< 12 bytes) → rejected (422)', expectedError(() => storage.assertValidImage(PNG.subarray(0, 6), 'image/png'), 422, /Only JPG, PNG and WebP/));

if (!networkEnabled) {
  console.log(`\n== Network section: NOT PERFORMED — ${why}`);
  console.log('   Procedure: docs/STORAGE-STAGING-PROCEDURE.md');
  console.log(`   Required environment:\n  STAGING_SUPABASE_URL=https://<staging-ref>.supabase.co\n  STAGING_SUPABASE_SERVICE_ROLE_KEY=<staging service key>\n  STAGING_STORAGE_BUCKET=${BUCKET}\n  STAGING_CONFIRM=this-is-not-production\n  [PRODUCTION_SUPABASE_PROJECT_REF=<prod ref>  # recommended extra guard]`);
  console.log(`\nRESULT: ${pass} passed, ${fail} failed (local checks) — NETWORK CHECKS NOT PERFORMED`);
  process.exit(fail ? 1 : 2);
}

try {
  /* ------------------------------------------------- 3. authorization */
  console.log('\n== Authorization');
  let unauth;
  try {
    const r = await fetch(`${base}/storage/v1/object/${BUCKET}/staging-probe-${Date.now()}.png`, { method: 'POST', headers: { 'Content-Type': 'image/png', 'x-upsert': 'false' }, body: PNG, signal: AbortSignal.timeout(15000) });
    unauth = r.status;
  } catch (err) { unauth = `error ${err.message}`; }
  check('upload without any key is refused by Storage', typeof unauth === 'number' && unauth >= 400 && unauth < 500, `HTTP ${unauth}`);

  /* ------------------------------------------------------- 4. upload */
  console.log('\n== Upload, naming, retrieval');
  const pngUrl = await storage.uploadProductImage(PNG, 'image/png');
  created.push(pngUrl);
  const keyOf = (u) => u.split(`/object/public/${BUCKET}/`)[1];
  check('upload returns a public URL in the staging bucket', pngUrl.startsWith(`${base}/storage/v1/object/public/${BUCKET}/`), pngUrl);
  check('object key is a UUID with the right extension (filename cannot influence the path)', /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.png$/i.test(keyOf(pngUrl)), keyOf(pngUrl));
  const got = await fetch(pngUrl, { signal: AbortSignal.timeout(15000) });
  check('public URL serves the object (bucket is public, as the app requires)', got.status === 200, `HTTP ${got.status}`);
  if (got.status === 200) {
    const bytes = Buffer.from(await got.arrayBuffer());
    check('retrieved bytes are identical to the upload', bytes.equals(PNG), `${bytes.length} bytes`);
    check('served with an image content-type', /^image\/png/i.test(got.headers.get('content-type') ?? ''), gott(got));
  }
  function gott(r) { return r.headers.get('content-type') ?? ''; }
  const jpgUrl = await storage.uploadProductImage(JPEG, 'image/jpeg');
  created.push(jpgUrl);
  const webpUrl = await storage.uploadProductImage(WEBP, 'image/webp');
  created.push(webpUrl);
  check('jpg and webp upload as well and get their own extensions', /\.jpg$/i.test(keyOf(jpgUrl)) && /\.webp$/i.test(keyOf(webpUrl)));

  /* ---------------------------------------------------- 5. replacement */
  console.log('\n== Replacement and deletion');
  check('deleteProductImage removes the first object', (await storage.deleteProductImage(pngUrl)) === true);
  created.splice(created.indexOf(pngUrl), 1);
  const afterDelete = await fetch(pngUrl, { signal: AbortSignal.timeout(15000) });
  check('deleted object is no longer served', afterDelete.status !== 200, `HTTP ${afterDelete.status}`);
  const stillThere = await fetch(jpgUrl, { signal: AbortSignal.timeout(15000) });
  check('replacement object is served', stillThere.status === 200);
  check('deleteProductImage ignores a foreign URL (returns false, deletes nothing)', (await storage.deleteProductImage('https://example.com/some/image.png')) === false);
  check('deleteProductImage ignores a URL from another bucket', (await storage.deleteProductImage(pngUrl.replace(`/${BUCKET}/`, '/other-bucket/'))) === false);

  /* ------------------------------------------------------- 6. cleanup */
  console.log('\n== Cleanup');
  for (const url of created) { await storage.deleteProductImage(url); }
  const listed = await fetch(`${base}/storage/v1/object/list/${BUCKET}`, { method: 'POST', headers: { ...authed, 'Content-Type': 'application/json' }, body: JSON.stringify({ prefix: '', limit: 1000, offset: 0 }), signal: AbortSignal.timeout(15000) });
  const names = listed.ok ? (await listed.json()).map((o) => o.name) : null;
  const leftovers = names === null ? null : names.filter((n) => created.includes(`${base}/storage/v1/object/public/${BUCKET}/${n}`));
  check('every object created by this run has been deleted', Array.isArray(leftovers) && leftovers.length === 0, names === null ? `list HTTP ${listed.status}` : `${names.length} object(s) in bucket, ${leftovers.length} leftover`);
  console.log(`  (bucket now holds ${names?.length ?? '?'} object(s); this run created and removed ${3})`);
} catch (err) {
  check('staging run completed without an unexpected exception', false, `${err.code ?? ''} ${err.message}`.trim());
} finally {
  // Best-effort cleanup on any failure path.
  for (const url of created) { await storage.deleteProductImage(url).catch(() => {}); }
}

console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
