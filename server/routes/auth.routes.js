import { Router } from 'express';
import { asyncHandler, ok, created } from '../utils/http.js';
import { validate } from '../utils/validate.js';
import { requireAuth } from '../middleware/auth.js';
import { rateLimit } from '../middleware/rateLimit.js';
import * as authService from '../services/auth.service.js';

const router = Router();

// Login throttling. Only *failures* count, so a whole computer lab behind one
// campus NAT can still sign in, while a script guessing passwords is stopped
// after 8 wrong answers per 15 minutes per address.
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 8,
  keyPrefix: 'login',
  countFailuresOnly: true,
  message: 'Too many failed sign-in attempts. Please wait 15 minutes before trying again.',
});

router.post('/login', loginLimiter, asyncHandler(async (req, res) => {
  // `expectedRole` is the portal the user signed in through (the Student /
  // Admin / Superadmin selector). It is REQUIRED so that a direct API call can
  // never skip the role check by omitting it; the service rejects a mismatch
  // with 403 ROLE_MISMATCH after — and only after — the password is verified.
  const body = validate(req.body, {
    identifier: { type: 'string', required: true, maxLength: 120 },
    password: { type: 'string', required: true, maxLength: 200 },
    expectedRole: { type: 'enum', required: true, values: ['student', 'admin', 'super_admin'] },
  });
  ok(res, await authService.login(body));
}));

router.post('/register', asyncHandler(async (req, res) => {
  const body = validate(req.body, {
    firstName: { type: 'string', required: true, maxLength: 60 },
    lastName: { type: 'string', required: true, maxLength: 60 },
    studentId: { type: 'string', required: true, maxLength: 20 },
    email: { type: 'email', required: true },
    password: { type: 'string', required: true, minLength: 8, maxLength: 200 },
    mobileNumber: { type: 'string', maxLength: 24 },
  });
  const user = await authService.register(body);
  created(res, { user });
}));

router.post('/logout', asyncHandler(async (req, res) => {
  if (req.token) await authService.logout(req.token);
  ok(res, { message: 'Signed out.' });
}));

router.get('/me', requireAuth, asyncHandler(async (req, res) => ok(res, req.user)));

router.post('/change-password', requireAuth, asyncHandler(async (req, res) => {
  const body = validate(req.body, {
    currentPassword: { type: 'string', required: true },
    newPassword: { type: 'string', required: true, minLength: 8, maxLength: 200 },
  });
  await authService.changePassword(req.user.id, body);
  ok(res, { message: 'Password updated.' });
}));

export default router;
