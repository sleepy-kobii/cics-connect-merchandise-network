import { findUserByToken } from '../services/auth.service.js';
import { ApiError } from '../utils/ApiError.js';

/**
 * Three account roles, strictly ordered.
 *
 *   student      browse, cart, own orders, own account
 *   admin        merchandise, stock, images, student orders — optionally
 *                scoped to one organization
 *   super_admin  everything above, plus administrators, organizations,
 *                network management and system settings
 *
 * `org_leader` was removed as a login role; its organization-scoped product
 * permissions now belong to admins assigned to an organization.
 */
const ROLE_RANK = { student: 1, admin: 2, super_admin: 3 };

function readToken(req) {
  const header = req.get('authorization');
  if (header?.startsWith('Bearer ')) return header.slice(7).trim();
  return null;
}

/**
 * Attaches req.user when a valid session token is present. Never throws.
 *
 * The lookup is async (the database may be a network connection), so this
 * middleware has to be async too — otherwise req.user would be a pending
 * Promise and every downstream status/role check would read undefined.
 */
export async function attachUser(req, _res, next) {
  const token = readToken(req);
  req.token = token;
  try {
    req.user = token ? await findUserByToken(token) : null;
    next();
  } catch (err) {
    next(err);
  }
}

/** Requires any authenticated, non-suspended user. */
export function requireAuth(req, _res, next) {
  if (!req.user) return next(ApiError.unauthorized());
  if (req.user.status !== 'active') return next(ApiError.forbidden('Account suspended.'));
  next();
}

/**
 * Requires at least the given role. Role authority is enforced here on the
 * server; the client never supplies its own role.
 */
export function requireRole(role) {
  const minimum = ROLE_RANK[role];
  if (!minimum) throw new Error(`Unknown role in requireRole(): ${role}`);
  return (req, _res, next) => {
    if (!req.user) return next(ApiError.unauthorized());
    if ((ROLE_RANK[req.user.role] ?? 0) < minimum) {
      return next(ApiError.forbidden('Your role cannot perform this action.'));
    }
    next();
  };
}

/** Exactly one of the listed roles, not "at least". */
export function requireExactRole(...roles) {
  return (req, _res, next) => {
    if (!req.user) return next(ApiError.unauthorized());
    if (!roles.includes(req.user.role)) {
      return next(ApiError.forbidden('Your role cannot perform this action.'));
    }
    next();
  };
}

function isAdmin(user) {
  return user.role === 'admin' || user.role === 'super_admin';
}

function isSuperAdmin(user) {
  return user.role === 'super_admin';
}

/**
 * True when this admin's authority covers the given organization.
 *
 * A super admin always does. An admin assigned to no organization is
 * system-wide (this is how every pre-existing admin account is stored, so no
 * data migration is needed). An admin assigned to an organization is confined
 * to it.
 */
export function canManageOrganization(user, organizationId) {
  if (isSuperAdmin(user)) return true;
  if (user.role !== 'admin') return false;
  if (user.organizationId === null || user.organizationId === undefined) return true;
  return Number(user.organizationId) === Number(organizationId);
}

/**
 * Returns the organization boundary for a request, or null for an unrestricted
 * administrator. A null value is deliberately different from a missing user:
 * callers use it to mean "system-wide admin or super admin".
 */
export function organizationScope(user) {
  if (user?.role !== 'admin') return null;
  if (user.organizationId === null || user.organizationId === undefined) return null;
  return Number(user.organizationId);
}
