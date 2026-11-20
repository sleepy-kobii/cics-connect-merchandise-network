import { ApiError } from '../utils/ApiError.js';

/** 404 handler for unknown API routes. */
export function notFoundHandler(req, _res, next) {
  next(ApiError.notFound(`No API route for ${req.method} ${req.originalUrl}`));
}

/**
 * Single place where errors become JSON. Internal errors never leak stack
 * traces or SQL to the client; they are logged server-side instead.
 */
// eslint-disable-next-line no-unused-vars
export function errorHandler(err, req, res, _next) {
  if (err instanceof ApiError) {
    // Surface Retry-After for throttled responses so clients can back off
    // correctly instead of retrying immediately.
    if (err.retryAfterSeconds) res.setHeader('Retry-After', String(err.retryAfterSeconds));
    return res.status(err.status).json({
      success: false,
      error: { code: err.code, message: err.message, fields: err.fields ?? undefined },
    });
  }

  if (err?.type === 'entity.parse.failed') {
    return res.status(400).json({
      success: false,
      error: { code: 'BAD_JSON', message: 'Request body is not valid JSON.' },
    });
  }

  // A body past the parser's limit. Without this the client gets a 500 and is
  // told "something went wrong", which reads like a server fault when the real
  // problem is a file that is simply too big. `limit` is in bytes.
  if (err?.type === 'entity.too.large') {
    const limitMb = err.limit ? Math.round(err.limit / 1024 / 1024) : null;
    return res.status(413).json({
      success: false,
      error: {
        code: 'PAYLOAD_TOO_LARGE',
        message: limitMb
          ? `That file is too large. The limit is ${limitMb} MB.`
          : 'That file is too large.',
      },
    });
  }

  // Any other malformed-body error from body-parser (bad charset, bad content
  // encoding) is the client's fault, not the server's.
  if (typeof err?.type === 'string' && err.status >= 400 && err.status < 500) {
    return res.status(err.status).json({
      success: false,
      error: { code: 'BAD_REQUEST', message: 'The request body could not be read.' },
    });
  }

  // Unique-violation mapping, for both drivers:
  //   PostgreSQL        23505 = unique_violation
  //   better-sqlite3    SQLITE_CONSTRAINT_UNIQUE
  if (err?.code === '23505'
      || err?.code === 'SQLITE_CONSTRAINT_UNIQUE'
      || /UNIQUE constraint failed|duplicate key value violates unique constraint/i.test(err?.message ?? '')) {
    return res.status(409).json({
      success: false,
      error: { code: 'CONFLICT', message: 'That record already exists.' },
    });
  }

  // Foreign-key violation: the record being referenced does not exist, or is
  // still in use. Postgres 23503, SQLite SQLITE_CONSTRAINT_FOREIGNKEY.
  if (err?.code === '23503' || err?.code === 'SQLITE_CONSTRAINT_FOREIGNKEY') {
    return res.status(409).json({
      success: false,
      error: { code: 'CONFLICT', message: 'That change conflicts with existing records.' },
    });
  }

  // A CHECK/NOT NULL/NOT VALID constraint means the request was malformed
  // rather than the server being broken.
  if (err?.code === '23502' || err?.code === '23514'
      || err?.code === 'SQLITE_CONSTRAINT_NOTNULL' || err?.code === 'SQLITE_CONSTRAINT_CHECK') {
    return res.status(422).json({
      success: false,
      error: { code: 'VALIDATION_ERROR', message: 'The submitted values are not acceptable.' },
    });
  }

  // Statements that could not be prepared/parsed are a server bug, but log
  // them distinctly so they are not mistaken for user error.
  if (err?.code === '42601' || err?.code === '42P01' || err?.code === '42703') {
    console.error('[sql]', err.message);
  }

  console.error('[unhandled]', err);
  return res.status(500).json({
    success: false,
    error: { code: 'INTERNAL_ERROR', message: 'Something went wrong. Please try again.' },
  });
}
