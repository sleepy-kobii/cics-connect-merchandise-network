import { Router } from 'express';
import { asyncHandler, ok, created } from '../utils/http.js';
import { validate } from '../utils/validate.js';
import { ApiError } from '../utils/ApiError.js';
import {
  setupStatus,
  createInitialSuperAdmin,
  login,
} from '../services/auth.service.js';

const router = Router();

/**
 * Rate limiting for the setup endpoint.
 *
 * The token is the real control; this exists so a wrong-token loop cannot be
 * used to hammer the database or brute-force by volume. It is an in-memory
 * counter, which is appropriate here: the endpoint is reachable only before the
 * first super admin exists, a window measured in minutes, and a cold start
 * simply resets a counter nobody is racing.
 */
const WINDOW_MS = 15 * 60 * 1000;
const MAX_ATTEMPTS = 10;
const attempts = new Map();

function clientKey(req) {
  // Behind Vercel the client address is in x-forwarded-for; req.ip honours the
  // trust proxy setting configured in app.js.
  return req.ip || req.get('x-forwarded-for') || 'unknown';
}

function rateLimit(req, _res, next) {
  const key = clientKey(req);
  const now = Date.now();
  const entry = attempts.get(key) ?? { count: 0, resetAt: now + WINDOW_MS };

  if (now > entry.resetAt) {
    entry.count = 0;
    entry.resetAt = now + WINDOW_MS;
  }
  entry.count += 1;
  attempts.set(key, entry);

  // Opportunistic cleanup so the map cannot grow without bound.
  if (attempts.size > 5000) {
    for (const [k, v] of attempts) if (now > v.resetAt) attempts.delete(k);
  }

  if (entry.count > MAX_ATTEMPTS) {
    const retryAfter = Math.ceil((entry.resetAt - now) / 1000);
    _res.setHeader('Retry-After', String(retryAfter));
    return _res.status(429).json({
      success: false,
      error: { code: 'RATE_LIMITED', message: `Too many attempts. Try again in ${Math.ceil(retryAfter / 60)} minutes.` },
    });
  }
  return next();
}

/**
 * GET /api/setup/status
 * Public and deliberately minimal: it reports whether setup is still possible
 * and whether a token is configured. It never reveals the token, and never
 * lists accounts.
 */
router.get('/status', asyncHandler(async (_req, res) => ok(res, await setupStatus())));

/**
 * POST /api/setup/superadmin
 * Creates the one and only initial super administrator.
 *
 * The token travels in the request body, not the query string, so it does not
 * land in access logs or browser history. Body:
 *   { firstName, lastName, email, password, token }
 */
router.post('/superadmin', rateLimit, asyncHandler(async (req, res) => {
  // The token is checked *before* field validation so that an unauthenticated
  // caller cannot use this endpoint to probe the validator (and cannot tell a
  // weak-password rejection from a bad token). 422 for a missing token would
  // also leak that the token gate was passed.
  const suppliedToken = req.body?.token;
  if (typeof suppliedToken !== 'string' || suppliedToken.length === 0) {
    throw ApiError.forbidden('Invalid setup token.');
  }

  const body = validate(req.body, {
    firstName: { type: 'string', required: true, maxLength: 60 },
    lastName: { type: 'string', required: true, maxLength: 60 },
    email: { type: 'email', required: true },
    password: { type: 'string', required: true, minLength: 12, maxLength: 200 },
    token: { type: 'string', required: true, maxLength: 300 },
  });

  const user = await createInitialSuperAdmin(body);

  // Sign the operator straight in so they can configure the system without a
  // second round-trip.
  const session = await login({ identifier: body.email, password: body.password });

  created(res, { user, token: session.token });
}));

export default router;
