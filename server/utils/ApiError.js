/**
 * Uniform API error. Thrown by services/middleware and rendered by the global
 * error handler so clients always receive the same JSON envelope.
 */
export class ApiError extends Error {
  constructor(status, code, message, fields = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.fields = fields;
  }

  static badRequest(message, fields) { return new ApiError(400, 'BAD_REQUEST', message, fields); }
  static unauthorized(message = 'Authentication required.') { return new ApiError(401, 'UNAUTHORIZED', message); }
  static forbidden(message = 'You do not have access to this resource.') { return new ApiError(403, 'FORBIDDEN', message); }
  /** The credentials are valid but belong to a different account type than the sign-in portal chosen. */
  static roleMismatch(message) { return new ApiError(403, 'ROLE_MISMATCH', message); }
  static notFound(message = 'Resource not found.') { return new ApiError(404, 'NOT_FOUND', message); }
  static conflict(message, fields) { return new ApiError(409, 'CONFLICT', message, fields); }
  static unprocessable(message, fields) { return new ApiError(422, 'VALIDATION_ERROR', message, fields); }
  static tooManyRequests(message = 'Too many requests. Please slow down.', retryAfterSeconds) {
    const err = new ApiError(429, 'RATE_LIMITED', message);
    if (retryAfterSeconds) err.retryAfterSeconds = retryAfterSeconds;
    return err;
  }
}
