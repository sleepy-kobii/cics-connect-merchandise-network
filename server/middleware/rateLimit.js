import { ApiError } from '../utils/ApiError.js';

/**
 * Small in-memory rate limiter.
 *
 * Scope and honest limits: the counter lives in this process, so on Vercel each
 * serverless instance keeps its own. That makes it a speed bump, not a wall — an
 * attacker distributed across many instances gets more attempts than the number
 * below suggests. It is still worth having: it stops a single script from
 * hammering one endpoint, and it costs nothing. Anything stronger needs shared
 * state (Redis/Postgres), which is deliberately out of scope for this project.
 *
 * Uses a fixed window rather than a sliding one: cheaper, and the imprecision at
 * the boundary does not matter for slowing down password guessing.
 */
export function rateLimit({
  windowMs = 15 * 60 * 1000,
  max = 10,
  keyPrefix = 'rl',
  message = 'Too many attempts. Please wait a few minutes and try again.',
  // Which requests count. Login should only count *failures*, so a busy shared
  // NAT does not lock out legitimate users; setup counts every attempt.
  countFailuresOnly = false,
} = {}) {
  const buckets = new Map();

  function keyFor(req) {
    // req.ip respects the trust-proxy setting in app.js, so behind Vercel this
    // is the real client address rather than the proxy's.
    return `${keyPrefix}:${req.ip || req.socket?.remoteAddress || 'unknown'}`;
  }

  function entryFor(key) {
    const now = Date.now();
    let entry = buckets.get(key);
    if (!entry || now > entry.resetAt) {
      entry = { count: 0, resetAt: now + windowMs };
      buckets.set(key, entry);
      // Opportunistic cleanup so the map cannot grow without bound.
      if (buckets.size > 10_000) {
        for (const [k, v] of buckets) if (now > v.resetAt) buckets.delete(k);
      }
    }
    return entry;
  }

  const middleware = (req, res, next) => {
    // Named escape hatch for automated test runs, which sign in dozens of times
    // from one address. Off unless the operator sets it explicitly, and it is
    // never read from anything the browser can influence.
    if (process.env.DISABLE_RATE_LIMIT === '1') return next();

    const key = keyFor(req);
    const entry = entryFor(key);

    if (entry.count >= max) {
      const retryAfter = Math.max(1, Math.ceil((entry.resetAt - Date.now()) / 1000));
      res.setHeader('Retry-After', String(retryAfter));
      return next(ApiError.tooManyRequests(message, retryAfter));
    }

    if (!countFailuresOnly) entry.count += 1;

    // Let the handler report a failure so only failures are counted.
    res.on('finish', () => {
      if (!countFailuresOnly) return;
      if (res.statusCode === 401 || res.statusCode === 403 || res.statusCode === 422) {
        entryFor(key).count += 1;
      }
    });

    return next();
  };

  /** Test/debug hook: clears every bucket. */
  middleware.reset = () => buckets.clear();
  return middleware;
}
