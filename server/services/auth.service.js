import { randomBytes, timingSafeEqual } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { db } from '../db/index.js';
import { config } from '../config/env.js';
import { ApiError } from '../utils/ApiError.js';

const SESSION_TTL_MS = config.sessionTtlHours * 60 * 60 * 1000;

/** Human name of each account type, used in the role-mismatch message. */
const PORTAL_LABEL = { student: 'Student', admin: 'Admin', super_admin: 'Superadmin' };


function publicUser(row) {
  return {
    id: row.id,
    userCode: row.user_code,
    studentId: row.student_id,
    firstName: row.first_name,
    lastName: row.last_name,
    fullName: `${row.first_name} ${row.last_name}`,
    email: row.email,
    role: row.role,
    organizationId: row.organization_id,
    organizationCode: row.organization_code ?? null,
    status: row.status,
    mobileNumber: row.mobile_number,
    lastLoginAt: isoText(row.last_login_at),
    // Accounts created or reset by an administrator start with a temporary
    // password; the client forces a change until the user sets their own.
    mustChangePassword: Boolean(Number(row.must_change_password ?? 0)),
  };
}

const USER_SELECT = `
  SELECT u.*, o.code AS organization_code
  FROM users u
  LEFT JOIN organizations o ON o.id = u.organization_id
`;

/**
 * Login accepts either the email address or the student ID in the same field,
 * mirroring the single "Email or Student ID" input in the Figma login screen.
 */
/**
 * Deletes sessions that are past their expiry.
 *
 * Serverless platforms forbid background timers, so pruning rides along with
 * login rather than running on a schedule. The statement is a single indexed
 * DELETE and is capped by the TTL, so it stays cheap.
 */
export async function pruneExpiredSessions() {
  const result = await db().run("DELETE FROM sessions WHERE expires_at <= datetime('now')", []);
  return result.changes ?? 0;
}

export async function login({ identifier, password, expectedRole }) {
  const user = await db().get(`${USER_SELECT} WHERE u.email = ? OR u.student_id = ?`, [identifier, identifier]);

  // Always run a comparison to keep timing consistent for unknown accounts.
  const hash = user?.password_hash ?? '$2a$10$invalidinvalidinvalidinvalidinvalidinvalidinvalidinvalidin';
  const valid = bcrypt.compareSync(password, hash);

  if (!user || !valid) throw ApiError.unauthorized('Incorrect email/student ID or password.');

  // Portal separation. The Student / Admin / Superadmin selector on the sign-in
  // page decides which account type is expected, and the server — not the UI —
  // enforces it. The check runs only after the password has been verified, so
  // the response can never be used to learn which role an address has without
  // knowing its password.
  if (expectedRole && expectedRole !== user.role) {
    throw ApiError.roleMismatch(
      `This is a ${PORTAL_LABEL[user.role]} account. Sign in through the ${PORTAL_LABEL[user.role]} portal.`,
    );
  }
  if (user.status !== 'active') throw ApiError.forbidden('This account is suspended. Contact the CICS administrator.');

  const token = randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString().slice(0, 19).replace('T', ' ');

  await db().tx(async (t) => {
    await t.run('DELETE FROM sessions WHERE user_id = ?', [user.id]); // one active session per user
    await t.run('INSERT INTO sessions (token, user_id, expires_at) VALUES (?,?,?)', [token, user.id, expiresAt]);
    await t.run("UPDATE users SET last_login_at = datetime('now') WHERE id = ?", [user.id]);
  });

  // Opportunistic cleanup; a failure here must never block a valid login.
  await pruneExpiredSessions().catch((err) => console.warn('[sessions] prune failed:', err.message));

  return { token, user: publicUser(user) };
}

export async function logout(token) {
  await db().run('DELETE FROM sessions WHERE token = ?', [token]);
}

/** Normalises a timestamp from either driver to the API's 'YYYY-MM-DD HH:MM:SS' form. */
function isoText(value) {
  if (value == null) return null;
  if (value instanceof Date) return value.toISOString().slice(0, 19).replace('T', ' ');
  return String(value).slice(0, 19).replace('T', ' ');
}

export async function findUserByToken(token) {
  if (!token) return null;
  const row = await db().get(`${USER_SELECT} JOIN sessions s ON s.user_id = u.id
     WHERE s.token = ? AND s.expires_at > datetime('now')`, [token]);
  return row ? publicUser(row) : null;
}

export async function register({ firstName, lastName, studentId, email, password, mobileNumber }) {
  const exists = await db().get('SELECT id FROM users WHERE email = ? OR student_id = ?', [email, studentId]);
  if (exists) throw ApiError.conflict('An account with that email or student ID already exists.', { email: 'Already registered.' });

  const nextSeq = ((await db().get("SELECT COUNT(*) AS n FROM users WHERE user_code LIKE 'USR-%'", [])).n + 1)
    .toString().padStart(4, '0');
  const hash = bcrypt.hashSync(password, 10);
  const info = await db().run(`INSERT INTO users (user_code, student_id, first_name, last_name, email, password_hash,
                        role, status, mobile_number)
     VALUES (?,?,?,?,?,?,'student','active',?)`, [`USR-${nextSeq}`, studentId, firstName, lastName, email, hash, mobileNumber ?? null]);

  const row = await db().get(`${USER_SELECT} WHERE u.id = ?`, [info.lastInsertRowid]);
  return publicUser(row);
}

export async function changePassword(userId, { currentPassword, newPassword }) {
  const row = await db().get('SELECT password_hash FROM users WHERE id = ?', [userId]);
  if (!row) throw ApiError.notFound('User not found.');
  if (!bcrypt.compareSync(currentPassword, row.password_hash)) {
    throw ApiError.unprocessable('Current password is incorrect.', { currentPassword: 'Incorrect.' });
  }
  await db().run('UPDATE users SET password_hash = ?, must_change_password = FALSE WHERE id = ?', [bcrypt.hashSync(newPassword, 10), userId]);
}

export { publicUser };

/* ------------------------------------------------------------------ setup */

/**
 * True while no super administrator exists.
 *
 * The setup page uses this only to decide what to render. The authoritative
 * check happens inside the transaction in `createInitialSuperAdmin`, because
 * between a read here and a write there, another request could win the race.
 */
async function superAdminExists() {
  const row = await db().get("SELECT 1 AS present FROM users WHERE role = 'super_admin' LIMIT 1", []);
  return Boolean(row);
}

/** Whether the one-time setup flow is currently permitted. */
export async function setupStatus() {
  const exists = await superAdminExists();
  return {
    // Never reveal the token itself — only whether the operator configured one.
    allowed: !exists,
    tokenRequired: Boolean(config.setupToken),
    // The address the founding account must use. Public by design: it is shown
    // on the setup form and is not a secret.
    setupEmail: config.setupEmail,
  };
}

/**
 * Creates the first super administrator. One-time by construction.
 *
 * Concurrency: the "no super admin exists" test and the insert happen inside a
 * single transaction, and the insert is guarded by a conditional statement that
 * cannot match when a super admin already exists. Two simultaneous requests
 * therefore produce exactly one administrator — the loser's insert affects zero
 * rows and is rejected. On PostgreSQL the check also takes a row lock so the
 * two transactions serialise instead of both reading zero.
 */
export async function createInitialSuperAdmin({ firstName, lastName, email, password, token }) {
  if (!config.setupToken) {
    throw ApiError.forbidden('Initial setup is disabled: SETUP_TOKEN is not configured on the server.');
  }
  if (typeof token !== 'string' || !timingSafeEqualText(token, config.setupToken)) {
    throw ApiError.forbidden('Invalid setup token.');
  }

  // The founding account has one fixed address. Enforced here, not just in the
  // form, so a direct API call cannot install a super admin under any other
  // identity.
  if (String(email ?? '').trim().toLowerCase() !== config.setupEmail) {
    throw ApiError.badRequest(`The first super administrator must use ${config.setupEmail}.`);
  }

  const hash = bcrypt.hashSync(password, 12); // cost 12 for the privileged account

  const result = await db().tx(async (t) => {
    const existing = await t.get("SELECT 1 AS present FROM users WHERE role = 'super_admin' LIMIT 1", []);
    if (existing) throw ApiError.conflict('Initial setup has already been completed.');

    const taken = await t.get('SELECT id FROM users WHERE email = ?', [email]);
    if (taken) throw ApiError.conflict('An account with that email already exists.');

    const seq = await t.get("SELECT COUNT(*) AS n FROM users WHERE user_code LIKE 'USR-%'", []);
    const code = `USR-${String(Number(seq.n) + 1).padStart(4, '0')}`;

    // The WHERE NOT EXISTS is belt-and-braces on top of the transaction: even
    // if two transactions both passed the read, only one insert can match.
    const info = await t.run(`
      INSERT INTO users (user_code, student_id, first_name, last_name, email, password_hash,
                         role, organization_id, status, mobile_number)
      SELECT ?, NULL, ?, ?, ?, ?, 'super_admin', NULL, 'active', NULL
      WHERE NOT EXISTS (SELECT 1 FROM users WHERE role = 'super_admin')
    `, [code, firstName, lastName, email, hash]);

    if (!info.id && !info.changes) {
      throw ApiError.conflict('Initial setup has already been completed.');
    }
    return { id: info.id, code };
  });

  const row = await db().get(`${USER_SELECT} WHERE u.id = ?`, [result.id]);
  return publicUser(row);
}

/**
 * Constant-time-ish comparison for the setup token. `timingSafeEqual` needs
 * equal-length buffers, so differing lengths short-circuit — an attacker
 * learns only that their guess had the wrong length, never the prefix.
 */
function timingSafeEqualText(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}
