import { Router } from 'express';
import { asyncHandler, ok } from '../utils/http.js';
import { requireAuth } from '../middleware/auth.js';
import { pagination } from '../utils/validate.js';
import { ApiError } from '../utils/ApiError.js';
import * as catalog from '../services/catalog.service.js';
import * as orders from '../services/order.service.js';
import * as pickup from '../services/pickup.service.js';
import { db } from '../db/index.js';

const router = Router();

router.get('/organizations', asyncHandler(async (_req, res) => ok(res, await catalog.listOrganizations())));

router.get('/organizations/:code', asyncHandler(async (req, res) => ok(res, await catalog.getOrganizationByCode(req.params.code))));

router.get('/products', asyncHandler(async (req, res) => {
  const { page, limit } = pagination(req.query, 12);
  const result = await catalog.listProducts({
    q: req.query.q,
    org: req.query.org,
    category: req.query.category,
    availability: req.query.availability,
    sort: req.query.sort,
    page,
    limit,
  });
  ok(res, result.items, result.meta);
}));

router.get('/products/categories', asyncHandler(async (_req, res) => ok(res, await catalog.listCategories())));

router.get('/products/:slug', asyncHandler(async (req, res) => ok(res, await catalog.getProductBySlug(req.params.slug))));

router.get('/products/:slug/related', asyncHandler(async (req, res) => ok(res, await catalog.getRelatedProducts(req.params.slug))));

router.get('/pickup-locations', asyncHandler(async (_req, res) => ok(res, await pickup.listActiveLocations())));

// Which dates/slots a student may pick for a location (read-only; checkout
// re-validates everything server-side).
router.get('/pickup-locations/:id/availability', asyncHandler(async (req, res) => {
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id) || id < 1) throw ApiError.badRequest('Invalid pickup location.');
  ok(res, await pickup.getAvailability(id, typeof req.query.date === 'string' ? req.query.date.slice(0, 10) : null));
}));

// Student home aggregate used by the Home screen.
router.get('/home', requireAuth, asyncHandler(async (req, res) => {
  const rows = await db().all(
    "SELECT p.slug FROM products p JOIN organizations o ON o.id = p.organization_id WHERE p.status='active' AND o.status='active' ORDER BY p.id LIMIT 5",
    [],
  );
  const featured = rows.map((r) => r.slug);

  const home = await orders.getStudentHome(req.user.id);
  // Sequential rather than Promise.all so a single pooled connection is not
  // asked for five simultaneous queries on a scale-to-zero database.
  const featuredProducts = [];
  for (const slug of featured) featuredProducts.push(await catalog.getProductBySlug(slug));

  ok(res, { ...home, featured: featuredProducts });
}));

router.get('/notifications', requireAuth, asyncHandler(async (req, res) => {
  const rows = await db().all(`
    SELECT id, type, title, message, link_url AS linkUrl, is_read AS isRead, created_at AS createdAt
    FROM notifications WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT 20
  `, [req.user.id]);
  const unread = rows.filter((r) => !r.isRead).length;
  ok(res, rows, { unread });
}));

router.patch('/notifications/:id/read', requireAuth, asyncHandler(async (req, res) => {
  await db().run('UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ?',
    [req.params.id, req.user.id]);
  ok(res, { message: 'Notification marked as read.' });
}));

export default router;
