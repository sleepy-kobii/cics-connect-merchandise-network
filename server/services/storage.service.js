/**
 * Product image storage.
 *
 * Images live in Supabase Storage, not on disk. That matters on Vercel: the
 * filesystem is read-only apart from /tmp, and anything written there is gone
 * on the next cold start. The database stores only the public URL.
 *
 * Configuration (all server-side, never exposed to the browser):
 *   SUPABASE_URL               project URL, e.g. https://abcd.supabase.co
 *   SUPABASE_SERVICE_ROLE_KEY  service-role key — bypasses row-level security
 *   SUPABASE_STORAGE_BUCKET    bucket name, defaults to "product-images"
 *
 * The service-role key must never reach the client. It is read here, on the
 * server, and only ever used to upload or delete.
 */
import { randomUUID } from 'node:crypto';
import { config } from '../config/env.js';
import { ApiError } from '../utils/ApiError.js';

const ALLOWED = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

/**
 * 4.5 MB — the Vercel serverless function body limit. A larger application
 * limit would only produce a platform 413 that the app cannot phrase, so the
 * app validates against the same number the platform enforces.
 */
export const MAX_BYTES = 4.5 * 1024 * 1024;

export function isStorageConfigured() {
  return Boolean(config.supabaseUrl && config.supabaseServiceKey);
}

/**
 * Rejects a candidate upload before any bytes leave the browser.
 * Mirrored server-side in `assertValidImage`, because the client is not trusted.
 */
export function describeLimits() {
  return { maxBytes: MAX_BYTES, formats: Object.values(ALLOWED) };
}

/**
 * Inspects the first bytes of an upload instead of trusting the declared
 * content type. A .php named .jpg has a JPEG signature only if it really is
 * one; a spoofed Content-Type header is not enough.
 */
function sniffImageType(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null;

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg';
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  // WebP: "RIFF" .... "WEBP"
  if (buffer.subarray(0, 4).toString('ascii') === 'RIFF'
      && buffer.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';

  return null;
}

export function assertValidImage(buffer, declaredType) {
  if (!buffer || buffer.length === 0) {
    throw ApiError.unprocessable('The uploaded file is empty.', { image: 'Choose an image file.' });
  }
  if (buffer.length > MAX_BYTES) {
    throw ApiError.unprocessable(
      `Images must be ${MAX_BYTES / 1024 / 1024} MB or smaller.`,
      { image: 'File too large.' },
    );
  }

  const actual = sniffImageType(buffer);
  if (!actual) {
    throw ApiError.unprocessable(
      'Only JPG, PNG and WebP images are accepted.',
      { image: 'Unsupported file type.' },
    );
  }
  const normalizedDeclaredType = String(declaredType ?? '').split(';')[0].trim().toLowerCase();
  if (normalizedDeclaredType && normalizedDeclaredType !== actual) {
    throw ApiError.unprocessable(
      'The file contents do not match its declared type.',
      { image: 'File type mismatch.' },
    );
  }
  return { mimeType: actual, extension: ALLOWED[actual] };
}

/**
 * Uploads a validated image and returns its public URL.
 *
 * The object key is a UUID, so two products with the same filename cannot
 * overwrite each other and a filename can never influence the storage path.
 */
export async function uploadProductImage(buffer, declaredType) {
  const { mimeType, extension } = assertValidImage(buffer, declaredType);
  if (!isStorageConfigured()) {
    throw new ApiError(
      503,
      'IMAGE_STORAGE_UNCONFIGURED',
      'Image storage is not configured on this deployment.',
    );
  }

  const key = `${randomUUID()}.${extension}`;
  const base = config.supabaseUrl.replace(/\/+$/, '');
  const url = `${base}/storage/v1/object/${config.supabaseStorageBucket}/${key}`;

  let response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.supabaseServiceKey}`,
        apikey: config.supabaseServiceKey,
        'Content-Type': mimeType,
        // Overwriting is not wanted; a collision means a bug, not a race to resolve.
        'x-upsert': 'false',
        'cache-control': 'public, max-age=31536000, immutable',
      },
      body: buffer,
      signal: AbortSignal.timeout(15_000),
    });
  } catch (err) {
    console.error('[storage] upload request failed', err.message);
    throw new ApiError(502, 'IMAGE_UPLOAD_FAILED', 'The image could not be stored. Please try again.');
  }

  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    console.error('[storage] upload failed', response.status, detail.slice(0, 300));
    throw new ApiError(502, 'IMAGE_UPLOAD_FAILED', 'The image could not be stored. Please try again.');
  }

  // Public URL for a public bucket. The bucket must be created as public, or
  // these URLs 400 when rendered.
  return `${base}/storage/v1/object/public/${config.supabaseStorageBucket}/${key}`;
}

/**
 * Deletes an image by its public URL. Best-effort: a stale object is a storage
 * cost, not a correctness problem, so failures are logged and swallowed.
 */
export async function deleteProductImage(publicUrl) {
  if (!isStorageConfigured() || !publicUrl) return false;

  const marker = `/storage/v1/object/public/${config.supabaseStorageBucket}/`;
  const index = publicUrl.indexOf(marker);
  if (index === -1) return false; // not one of ours — leave it alone

  const key = publicUrl.slice(index + marker.length);
  if (!key) return false;

  const base = config.supabaseUrl.replace(/\/+$/, '');
  const response = await fetch(`${base}/storage/v1/object/${config.supabaseStorageBucket}/${key}`, {
    method: 'DELETE',
    headers: {
      Authorization: `Bearer ${config.supabaseServiceKey}`,
      apikey: config.supabaseServiceKey,
    },
    signal: AbortSignal.timeout(15_000),
  }).catch(() => null);

  if (!response?.ok) {
    console.warn('[storage] delete failed for', key);
    return false;
  }
  return true;
}
