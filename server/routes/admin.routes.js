import express, { Router } from 'express';
import { asyncHandler, ok, created } from '../utils/http.js';
import { validate, pagination } from '../utils/validate.js';
import {
  requireAuth, requireRole, requireExactRole, canManageOrganization, organizationScope,
} from '../middleware/auth.js';
import { ApiError } from '../utils/ApiError.js';
import { db } from '../db/index.js';
import * as admin from '../services/admin.service.js';
import * as network from '../services/network.service.js';
import * as reports from '../services/report.service.js';
import * as orderService from '../services/order.service.js';
import * as storage from '../services/storage.service.js';
import * as pickup from '../services/pickup.service.js';
import * as activity from '../services/activity.service.js';
import { logActivity } from '../services/activity.service.js';

const router = Router();

/** Superadmin-only guard, shared by the network and account-management routes. */
const superOnly = requireExactRole('super_admin');

/**
 * Organization scoping for product and stock mutations.
 *
 * An admin bound to an organization may only change that organization's
 * catalogue. A super admin, or an admin with no organization, is unrestricted —
 * that includes every admin account created before scoping existed, so no data
 * migration is required.
 */
async function assertProductScope(user, productId) {
  if (organizationScope(user) === null) return;
  const row = await db().get('SELECT organization_id FROM products WHERE id = ?', [productId]);
  if (!row) throw ApiError.notFound('Product not found.');
  if (!canManageOrganization(user, row.organization_id)) {
    throw ApiError.forbidden('You can only manage your own organization.');
  }
}

async function assertOrganizationScope(user, organizationId) {
  if (organizationScope(user) === null) return;
  if (!canManageOrganization(user, organizationId)) {
    throw ApiError.forbidden('You can only manage your own organization.');
  }
}

async function assertVariantScope(user, variantId) {
  if (organizationScope(user) === null) return;
  const row = await db().get(`
    SELECT p.organization_id FROM product_variants v JOIN products p ON p.id = v.product_id
    WHERE v.id = ?
  `, [variantId]);
  if (!row) throw ApiError.notFound('Variant not found.');
  await assertOrganizationScope(user, row.organization_id);
}

async function assertOrderScope(user, orderId) {
  if (organizationScope(user) === null) return;
  const row = await db().get('SELECT organization_id FROM orders WHERE id = ?', [orderId]);
  if (!row) throw ApiError.notFound('Order not found.');
  await assertOrganizationScope(user, row.organization_id);
}

router.use(requireAuth, requireRole('admin'));

// ---------------------------------------------------------------------------
// Dashboard
// ---------------------------------------------------------------------------
router.get('/dashboard/summary', asyncHandler(async (req, res) => ok(res, await admin.dashboardSummary({ organizationId: organizationScope(req.user) }))));
router.get('/dashboard/sales-over-time', asyncHandler(async (req, res) => ok(res, await admin.salesOverTime(req.query.range, { organizationId: organizationScope(req.user) }))));
router.get('/dashboard/orders-by-organization', asyncHandler(async (req, res) => ok(res, await admin.ordersByOrganization({ organizationId: organizationScope(req.user) }))));
router.get('/dashboard/recent-orders', asyncHandler(async (req, res) => ok(res, await admin.recentOrders(6, { organizationId: organizationScope(req.user) }))));
router.get('/dashboard/low-stock', asyncHandler(async (req, res) => ok(res, await admin.lowStock(5, { organizationId: organizationScope(req.user) }))));

// ---------------------------------------------------------------------------
// Products & inventory
// ---------------------------------------------------------------------------
router.get('/products', asyncHandler(async (req, res) => {
  const { page, limit } = pagination(req.query);
  const result = await admin.listProducts({
    q: req.query.q, orgCode: req.query.org, status: req.query.status, page, limit,
    organizationId: organizationScope(req.user),
  });
  ok(res, result.items, result.meta);
}));

router.get('/products/:id', asyncHandler(async (req, res) => {
  const product = await admin.getProduct(Number(req.params.id), { organizationId: organizationScope(req.user) });
  ok(res, product);
}));

router.post('/products', asyncHandler(async (req, res) => {
  const body = validate(req.body, {
    name: { type: 'string', required: true, maxLength: 120 },
    organization: { type: 'string', required: true, maxLength: 20 },
    description: { type: 'string', maxLength: 2000 },
    category: { type: 'string', maxLength: 60 },
    basePrice: { type: 'money', required: true },
    imageUrl: { type: 'string', maxLength: 500 },
    variants: { type: 'array', required: true },
  });
  const product = await admin.createProduct(body, { organizationId: organizationScope(req.user) });
  await logActivity(req.user, 'product.create', 'product', product.id, { name: product.name, organization: product.organization });
  created(res, product);
}));

router.patch('/products/:id', asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  await assertProductScope(req.user, id);
  const body = validate(req.body, {
    name: { type: 'string', maxLength: 120 },
    description: { type: 'string', maxLength: 2000 },
    category: { type: 'string', maxLength: 60 },
    basePrice: { type: 'money' },
    status: { type: 'enum', values: ['active', 'archived'] },
    // nullable: sending "" is how an admin removes a product image.
    imageUrl: { type: 'string', maxLength: 500, nullable: true },
  });
  const updated = await admin.updateProduct(id, body, { organizationId: organizationScope(req.user) });
  await logActivity(req.user, 'product.update', 'product', id, { name: updated.name, ...(body.status ? { status: body.status } : {}), ...(body.basePrice !== undefined ? { basePrice: body.basePrice } : {}) });
  ok(res, updated);
}));

router.delete('/products/:id', asyncHandler(async (req, res) => {
  await assertProductScope(req.user, Number(req.params.id));
  await admin.archiveProduct(Number(req.params.id), { organizationId: organizationScope(req.user) });
  await logActivity(req.user, 'product.archive', 'product', Number(req.params.id));
  ok(res, { message: 'Product marked Not Available.' });
}));

router.post('/products/:id/variants', asyncHandler(async (req, res) => {
  await assertProductScope(req.user, Number(req.params.id));
  // Current shape is { optionType, optionValue, stock }; the legacy
  // { size, color } pair is still accepted and mapped by the service.
  const body = validate(req.body, {
    optionType: { type: 'enum', values: ['size', 'color', 'material', 'custom'] },
    optionValue: { type: 'string', maxLength: 40 },
    size: { type: 'string', maxLength: 20 },
    color: { type: 'string', maxLength: 30 },
    stock: { type: 'int', min: 0, max: 100000, default: 0 },
  });
  const product = await admin.addVariant(Number(req.params.id), body, { organizationId: organizationScope(req.user) });
  await logActivity(req.user, 'variant.add', 'product', Number(req.params.id), { option: body.optionValue ?? body.size ?? body.color });
  ok(res, product);
}));

// Removes a variant when no order references it and it is not the last one.
router.delete('/products/:productId/variants/:id', asyncHandler(async (req, res) => {
  const productId = Number(req.params.productId);
  await assertProductScope(req.user, productId);
  ok(res, await admin.deleteVariant(productId, Number(req.params.id), { organizationId: organizationScope(req.user) }));
  await logActivity(req.user, 'variant.delete', 'product', productId, { variantId: Number(req.params.id) });
}));

router.patch('/variants/:id', asyncHandler(async (req, res) => {
  await assertVariantScope(req.user, Number(req.params.id));
  const body = validate(req.body, {
    stock: { type: 'int', min: 0, max: 100000 },
    lowStockThreshold: { type: 'int', min: 0, max: 1000 },
  });
  ok(res, await admin.updateVariantStock(Number(req.params.id), body.stock, body.lowStockThreshold,
    { organizationId: organizationScope(req.user) }));
  if (body.stock !== undefined) await logActivity(req.user, 'variant.stock', 'variant', Number(req.params.id), { stock: body.stock });
}));

router.get('/inventory/low-stock', asyncHandler(async (req, res) => ok(res,
  await admin.lowStock(20, { organizationId: organizationScope(req.user) }))));

// ---------------------------------------------------------------------------
// Orders
// ---------------------------------------------------------------------------
router.get('/orders', asyncHandler(async (req, res) => {
  const { page, limit } = pagination(req.query);
  const result = await admin.listOrders({
    q: req.query.q, status: req.query.status, orgCode: req.query.org, page, limit,
    organizationId: organizationScope(req.user),
  });
  ok(res, result.items, result.meta);
}));

router.get('/orders/:id', asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  await assertOrderScope(req.user, id);
  ok(res, await orderService.getOrderById(id));
}));

router.patch('/orders/:id/status', asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  await assertOrderScope(req.user, id);
  const body = validate(req.body, {
    status: { type: 'enum', required: true, values: ['processing', 'ready_for_pickup', 'completed', 'cancelled'] },
  });
  const result = await orderService.updateOrderStatus(id, body.status, req.user.id);
  await logActivity(req.user, 'order.status', 'order', id, { to: body.status, ...(result?.orderCode ? { orderCode: result.orderCode } : {}) });
  ok(res, result);
}));

// ---------------------------------------------------------------------------
// Organizations
// ---------------------------------------------------------------------------
const organizationIdParam = (req) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) throw ApiError.badRequest('Organization id must be a positive integer.');
  return id;
};

router.get('/organizations', superOnly, asyncHandler(async (_req, res) => ok(res, await admin.listOrganizations())));

router.post('/organizations', superOnly, asyncHandler(async (req, res) => {
  const body = validate(req.body, {
    code: { type: 'string', required: true, minLength: 2, maxLength: 20 },
    name: { type: 'string', required: true, maxLength: 120 },
    description: { type: 'string', maxLength: 500 },
    category: { type: 'string', maxLength: 60 },
    accentColor: { type: 'string', maxLength: 9 },
    status: { type: 'enum', values: ['active', 'inactive'], default: 'active' },
  });
  const org = await admin.createOrganization(body);
  await logActivity(req.user, 'organization.create', 'organization', org.id, { code: org.code });
  created(res, org);
}));

router.get('/organizations/:id', superOnly, asyncHandler(async (req, res) => {
  ok(res, await admin.getOrganization(organizationIdParam(req)));
}));

// Permanent delete — only for an organisation with no members, products or
// orders. The service checks inside a transaction and answers 409 (with the
// blocking counts and "deactivate" as the alternative) otherwise; 404 for an
// unknown id. Historical orders and audit rows are never touched.
router.delete('/organizations/:id', superOnly, asyncHandler(async (req, res) => {
  const id = organizationIdParam(req);
  const result = await admin.deleteOrganization(id);
  await logActivity(req.user, 'organization.delete', 'organization', id, { code: result.code, name: result.name });
  ok(res, result);
}));

router.patch('/organizations/:id', superOnly, asyncHandler(async (req, res) => {
  const body = validate(req.body, {
    code: { type: 'string', minLength: 2, maxLength: 20 },
    name: { type: 'string', maxLength: 120 },
    description: { type: 'string', maxLength: 500 },
    category: { type: 'string', maxLength: 60 },
    accentColor: { type: 'string', maxLength: 9 },
    status: { type: 'enum', values: ['active', 'inactive'] },
  });
  const org = await admin.updateOrganization(Number(req.params.id), body);
  await logActivity(req.user, 'organization.update', 'organization', Number(req.params.id), { code: org.code, ...(body.status ? { status: body.status } : {}) });
  ok(res, org);
}));

// ---------------------------------------------------------------------------
// Pickup locations — administrators manage where orders are collected and
// whether a location books time slots. Locations are deactivated, never
// deleted: orders reference them and must keep their pickup details.
// ---------------------------------------------------------------------------
const pickupSchema = (required) => ({
  name: { type: 'string', required, maxLength: 80 },
  building: { type: 'string', maxLength: 80 },
  room: { type: 'string', maxLength: 40 },
  openHours: { type: 'string', maxLength: 80 },
  instructions: { type: 'string', maxLength: 500 },
  // Comma- or newline-separated "HH:MM-HH:MM" ranges; empty = no slot booking.
  timeSlots: { type: 'string', maxLength: 2000 },
  leadDays: { type: 'int', min: 0, max: 60, default: 0 },
  maxAdvanceDays: { type: 'int', min: 1, max: 120, default: 14 },
  slotCapacity: { type: 'int', min: 0, max: 500, default: 0 },
  status: { type: 'enum', values: ['active', 'inactive'], default: 'active' },
});

router.get('/pickup-locations', asyncHandler(async (_req, res) => ok(res, await pickup.listAllLocations())));

router.post('/pickup-locations', asyncHandler(async (req, res) => {
  const body = validate(req.body, pickupSchema(true));
  const location = await pickup.createLocation({
    ...body,
    timeSlots: pickup.normalizeTimeSlots(body.timeSlots ?? ''),
  });
  await logActivity(req.user, 'pickup.create', 'pickup_location', location.id, { name: location.name });
  created(res, location);
}));

router.patch('/pickup-locations/:id', asyncHandler(async (req, res) => {
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id) || id < 1) throw ApiError.badRequest('Invalid pickup location.');
  const current = await pickup.getLocation(id);
  const body = validate(req.body, pickupSchema(false));
  // Partial update: only keys the client actually sent are applied; the
  // validator fills defaults for omitted fields, which must not clobber the
  // stored values.
  const provided = Object.fromEntries(Object.keys(req.body ?? {}).filter((k) => k in body).map((k) => [k, body[k]]));
  const merged = { ...current, ...provided };
  merged.timeSlots = body.timeSlots !== undefined
    ? pickup.normalizeTimeSlots(body.timeSlots)
    : (current.timeSlots ?? []);
  const updatedLocation = await pickup.updateLocation(id, merged);
  await logActivity(req.user, provided.status && provided.status !== current.status ? 'pickup.status' : 'pickup.update',
    'pickup_location', id, { name: updatedLocation.name, ...(provided.status ? { status: provided.status } : {}) });
  ok(res, updatedLocation);
}));

// ---------------------------------------------------------------------------
// Users — superadmin only. Administrators manage merchandise and orders; only a
// super administrator may list, create, promote, suspend or demote accounts.
// ---------------------------------------------------------------------------
router.get('/users', superOnly, asyncHandler(async (req, res) => {
  const { page, limit } = pagination(req.query);
  const result = await admin.listUsers({
    q: req.query.q, role: req.query.role, orgCode: req.query.org, status: req.query.status, page, limit,
    sort: ['name', 'email', 'role', 'status', 'created', 'lastLogin', 'id'].includes(req.query.sort) ? req.query.sort : 'id',
    dir: req.query.dir === 'desc' ? 'desc' : 'asc',
  });
  ok(res, { items: result.items, stats: result.stats }, result.meta);
}));

router.post('/users', superOnly, asyncHandler(async (req, res) => {
  const body = validate(req.body, {
    firstName: { type: 'string', required: true, maxLength: 60 },
    lastName: { type: 'string', required: true, maxLength: 60 },
    email: { type: 'email', required: true },
    password: { type: 'string', required: true, minLength: 8, maxLength: 200 },
    role: { type: 'enum', required: true, values: ['student', 'admin'] },
    organizationCode: { type: 'string', maxLength: 20 },
    studentId: { type: 'string', maxLength: 20 },
    status: { type: 'enum', values: ['active', 'suspended'], default: 'active' },
  });
  const user = await admin.createUser(body);
  await logActivity(req.user, 'user.create', 'user', user.id, { email: body.email, role: body.role });
  created(res, user);
}));

// Password reset for another user. POST, not PATCH, so the new password travels
// in a body and never in a URL or access log. Superadmin-only: an admin resetting
// the password of the person who oversees them would be an escalation path.
router.post('/users/:id/reset-password', superOnly, asyncHandler(async (req, res) => {
  const body = validate(req.body, {
    newPassword: { type: 'string', required: true, minLength: 8, maxLength: 200 },
  });
  await admin.resetUserPassword(Number(req.params.id), body.newPassword);
  await logActivity(req.user, 'user.reset_password', 'user', Number(req.params.id));
  ok(res, { message: 'Password reset. The user must sign in again.' });
}));

router.patch('/users/:id', superOnly, asyncHandler(async (req, res) => {
  const body = validate(req.body, {
    firstName: { type: 'string', maxLength: 60 },
    lastName: { type: 'string', maxLength: 60 },
    email: { type: 'email' },
    studentId: { type: 'string', maxLength: 20, nullable: true },
    role: { type: 'enum', values: ['student', 'admin'] },
    organizationId: { type: 'int', min: 1, nullable: true },
    status: { type: 'enum', values: ['active', 'suspended'] },
  });
  await admin.updateUser(Number(req.params.id), body);
  await logActivity(req.user, 'user.update', 'user', Number(req.params.id), { ...(body.role ? { role: body.role } : {}), ...(body.status ? { status: body.status } : {}), ...(body.organizationId !== undefined ? { organizationId: body.organizationId } : {}) });
  ok(res, { message: 'User updated.' });
}));


// ---------------------------------------------------------------------------
// Product images
//
// Uploads arrive as a raw binary body (Content-Type: image/jpeg|png|webp), not
// multipart. That avoids a multipart parser dependency and lets the browser send
// the File object directly, giving a real upload-progress signal via XHR.
// The body is capped at 4.5 MB (storage.MAX_BYTES) in express.raw() below — the Vercel function body limit.
// ---------------------------------------------------------------------------
const rawImage = express.raw({ type: ['image/jpeg', 'image/png', 'image/webp'], limit: storage.MAX_BYTES });

// Upload policy (size cap = Vercel function body limit; accepted formats) so
// clients and checks read the numbers from one place.
router.get('/product-images/limits', requireRole('admin'), (_req, res) => ok(res, { ...storage.describeLimits(), configured: storage.isStorageConfigured() }));

router.post('/product-images', requireRole('admin'), rawImage, asyncHandler(async (req, res) => {
  if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
    // express.raw only buffers the three allowed image content types, so a
    // disallowed type (say image/gif) arrives with an unparsed body. Saying
    // "no file received" here would send the admin hunting for a network
    // problem; name the real reason instead.
    const declared = (req.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (declared && !declared.startsWith('image/')) {
      throw ApiError.unprocessable(
        'Send the image as a raw binary body with an image/* content type.',
        { image: `Received "${declared}".` },
      );
    }
    throw ApiError.unprocessable(
      'Only JPG, PNG and WebP images are accepted.',
      { image: `Unsupported type "${declared || 'unknown'}". Use JPG, PNG or WebP.` },
    );
  }
  const url = await storage.uploadProductImage(req.body, req.get('content-type'));
  created(res, { url });
}));

router.delete('/product-images', requireRole('admin'), asyncHandler(async (req, res) => {
  const url = req.query.url;
  if (typeof url !== 'string' || !url) {
    throw ApiError.unprocessable('Provide the image URL to remove.');
  }
  const removed = await storage.deleteProductImage(url);
  ok(res, { removed });
}));

// ---------------------------------------------------------------------------
// Network — superadmin only. A regular admin must not reach these pages or
// APIs, so the guard sits on the route group rather than on individual verbs.
// ---------------------------------------------------------------------------
router.get('/network/summary', superOnly,  asyncHandler(async (_req, res) => ok(res, await network.deviceSummary())));
router.get('/network/traffic', superOnly, asyncHandler(async (_req, res) => ok(res, await network.getTrafficSeries())));
router.get('/network/alerts', superOnly, asyncHandler(async (_req, res) => ok(res, await network.listAlerts())));
router.get('/network/device-types', superOnly, asyncHandler(async (_req, res) => ok(res, await network.deviceTypeBreakdown())));
router.get('/network/topology', superOnly, asyncHandler(async (_req, res) => ok(res, await network.getTopology())));

router.get('/devices', superOnly, asyncHandler(async (req, res) => {
  const { page, limit } = pagination(req.query);
  const result = await network.listDevices({
    q: req.query.q, type: req.query.type, status: req.query.status,
    location: req.query.location, page, limit,
  });
  ok(res, result.items, result.meta);
}));

router.post('/devices', superOnly, asyncHandler(async (req, res) => {
  const body = validate(req.body, {
    hostname: { type: 'string', required: true, maxLength: 40 },
    deviceName: { type: 'string', required: true, maxLength: 120 },
    deviceType: { type: 'enum', required: true, values: ['router', 'switch', 'access_point', 'firewall', 'server'] },
    model: { type: 'string', maxLength: 80 },
    serialNumber: { type: 'string', maxLength: 60 },
    macAddress: { type: 'string', maxLength: 30 },
    vlanId: { type: 'int', min: 1, max: 4094, nullable: true },
    location: { type: 'string', maxLength: 120 },
    status: { type: 'enum', values: ['online', 'offline', 'maintenance'], default: 'online' },
  });
  created(res, await network.createDevice(body, req.user));
}));

router.get('/devices/:id', superOnly, asyncHandler(async (req, res) => ok(res, await network.getDevice(Number(req.params.id)))));

router.patch('/devices/:id', superOnly, asyncHandler(async (req, res) => {
  const body = validate(req.body, {
    hostname: { type: 'string', maxLength: 40 },
    deviceName: { type: 'string', maxLength: 120 },
    deviceType: { type: 'enum', values: ['router', 'switch', 'access_point', 'firewall', 'server'] },
    model: { type: 'string', maxLength: 80 },
    serialNumber: { type: 'string', maxLength: 60 },
    macAddress: { type: 'string', maxLength: 30 },
    // nullable: an explicit null detaches the device from its VLAN; omitting the key keeps it.
    vlanId: { type: 'int', min: 1, max: 4094, nullable: true },
    location: { type: 'string', maxLength: 120 },
    status: { type: 'enum', values: ['online', 'offline', 'maintenance'] },
  });
  ok(res, await network.updateDevice(Number(req.params.id), body, req.user));
}));

router.delete('/devices/:id', superOnly, asyncHandler(async (req, res) => {
  await network.deleteDevice(Number(req.params.id), req.user);
  ok(res, { message: 'Device removed.' });
}));

router.post('/devices/:id/status', superOnly, asyncHandler(async (req, res) => {
  const body = validate(req.body, {
    status: { type: 'enum', required: true, values: ['online', 'offline', 'maintenance'] },
  });
  ok(res, await network.setDeviceStatus(Number(req.params.id), body.status, req.user.fullName, req.user));
}));

router.get('/incidents', superOnly, asyncHandler(async (req, res) => {
  const { page, limit } = pagination(req.query);
  const result = await network.listIncidents({
    q: req.query.q, severity: req.query.severity, status: req.query.status, page, limit,
  });
  ok(res, { items: result.items, stats: result.stats }, result.meta);
}));

router.post('/incidents', superOnly, asyncHandler(async (req, res) => {
  const body = validate(req.body, {
    title: { type: 'string', required: true, maxLength: 160 },
    description: { type: 'string', maxLength: 1000 },
    deviceId: { type: 'int', min: 1 },
    location: { type: 'string', maxLength: 120 },
    severity: { type: 'enum', required: true, values: ['critical', 'high', 'medium', 'low'] },
    // 'alert' marks incidents raised from a monitoring alert (still manual).
    source: { type: 'enum', values: ['alert'] },
  });
  created(res, await network.createIncident(body, req.user.id));
}));

router.get('/incidents/:id', superOnly, asyncHandler(async (req, res) =>
  ok(res, await network.getIncident(Number(req.params.id)))));

// Edit details of an incident that is not resolved yet.
router.patch('/incidents/:id', superOnly, asyncHandler(async (req, res) => {
  const body = validate(req.body, {
    title: { type: 'string', maxLength: 160 },
    description: { type: 'string', maxLength: 1000 },
    deviceId: { type: 'int', min: 1 },
    location: { type: 'string', maxLength: 120 },
    severity: { type: 'enum', values: ['critical', 'high', 'medium', 'low'] },
    assigneeId: { type: 'int', min: 1 },
  });
  ok(res, await network.updateIncident(Number(req.params.id), body, req.user));
}));

router.patch('/incidents/:id/status', superOnly, asyncHandler(async (req, res) => {
  const body = validate(req.body, {
    status: { type: 'enum', required: true, values: ['acknowledged', 'resolved'] },
    notes: { type: 'string', maxLength: 1000 },
    assigneeId: { type: 'int', min: 1 },
  });
  ok(res, await network.updateIncidentStatus(Number(req.params.id), body.status,
    { actorId: req.user.id, assigneeId: body.assigneeId, notes: body.notes }));
}));

// Topology connections (manual; nothing is auto-discovered).
router.get('/network/links', superOnly, asyncHandler(async (_req, res) => ok(res, await network.listLinks())));
router.post('/network/links', superOnly, asyncHandler(async (req, res) => {
  const body = validate(req.body, {
    parentDeviceId: { type: 'int', required: true, min: 1 },
    childDeviceId: { type: 'int', required: true, min: 1 },
    source: { type: 'enum', values: ['manual', 'discovered'] },
  });
  created(res, await network.createLink(body, req.user));
}));
router.patch('/network/links/:id', superOnly, asyncHandler(async (req, res) => {
  const body = validate(req.body, { parentDeviceId: { type: 'int', required: true, min: 1 } });
  ok(res, await network.updateLink(Number(req.params.id), body, req.user));
}));
router.delete('/network/links/:id', superOnly, asyncHandler(async (req, res) =>
  ok(res, await network.deleteLink(Number(req.params.id), req.user))));

// VLAN registry (feeds the device / IP dropdowns).
router.get('/network/vlans', superOnly, asyncHandler(async (_req, res) => ok(res, await network.listVlans())));
router.post('/network/vlans', superOnly, asyncHandler(async (req, res) => {
  const body = validate(req.body, {
    vlanId: { type: 'int', required: true, min: 1, max: 4094 },
    name: { type: 'string', required: true, maxLength: 80 },
    subnet: { type: 'string', maxLength: 64 },
    location: { type: 'string', maxLength: 120 },
  });
  created(res, await network.createVlan(body, req.user));
}));
router.patch('/network/vlans/:id', superOnly, asyncHandler(async (req, res) => {
  const body = validate(req.body, {
    vlanId: { type: 'int', min: 1, max: 4094 },
    name: { type: 'string', maxLength: 80 },
    subnet: { type: 'string', maxLength: 64 },
    location: { type: 'string', maxLength: 120 },
  });
  ok(res, await network.updateVlan(Number(req.params.id), body, req.user));
}));
router.delete('/network/vlans/:id', superOnly, asyncHandler(async (req, res) =>
  ok(res, await network.deleteVlan(Number(req.params.id), req.user))));

router.get('/ip-addresses', superOnly, asyncHandler(async (req, res) => {
  const { page, limit } = pagination(req.query);
  const result = await network.listIpAddresses({
    q: req.query.q, vlanId: req.query.vlan, status: req.query.status, page, limit,
  });
  ok(res, { items: result.items, stats: result.stats }, result.meta);
}));

router.post('/ip-addresses', superOnly, asyncHandler(async (req, res) => {
  const body = validate(req.body, {
    ipAddress: { type: 'string', required: true, maxLength: 45 },
    vlanId: { type: 'int', min: 1, max: 4094, nullable: true },
    note: { type: 'string', maxLength: 120 },
  });
  const octets = body.ipAddress.split('.');
  const validIpv4 = octets.length === 4
    && octets.every((o) => /^\d{1,3}$/.test(o) && Number(o) >= 0 && Number(o) <= 255);
  if (!validIpv4) {
    throw ApiError.unprocessable('Enter a valid IPv4 address.', { ipAddress: 'Invalid format.' });
  }
  created(res, await network.reserveIp(body));
}));

router.patch('/ip-addresses/:id', superOnly, asyncHandler(async (req, res) => {
  const body = validate(req.body, {
    deviceId: { type: 'int', min: 1, nullable: true },
    status: { type: 'enum', values: ['assigned', 'available', 'reserved'] },
    vlanId: { type: 'int', min: 1, max: 4094, nullable: true },
    macAddress: { type: 'string', maxLength: 30 },
    note: { type: 'string', maxLength: 120, nullable: true },
  });
  ok(res, await network.updateIpAddress(Number(req.params.id), body, req.user));
}));

router.delete('/ip-addresses/:id', superOnly, asyncHandler(async (req, res) =>
  ok(res, await network.deleteIpAddress(Number(req.params.id), req.user))));

// ---------------------------------------------------------------------------
// Reports
// ---------------------------------------------------------------------------
router.get('/reports/orders', asyncHandler(async (req, res) => ok(res,
  await reports.ordersReport({ organizationId: organizationScope(req.user) }))));
router.get('/reports/merchandise', asyncHandler(async (req, res) => ok(res,
  await reports.merchandiseReport({ organizationId: organizationScope(req.user) }))));
router.get('/reports/network', superOnly, asyncHandler(async (_req, res) => ok(res, await reports.networkReport())));

router.get('/reports/export', asyncHandler(async (req, res) => {
  const type = ['orders', 'merchandise', 'network', 'devices', 'incidents'].includes(req.query.report) ? req.query.report : 'orders';
  if (['network', 'devices', 'incidents'].includes(type) && req.user.role !== 'super_admin') {
    throw ApiError.forbidden('Only Superadmins can export network data.');
  }
  // Devices and incidents export their own rows rather than the summary report.
  const csv = type === 'devices' ? await network.devicesCsv()
    : type === 'incidents' ? await network.incidentsCsv()
      : await reports.exportCsv(type, { organizationId: organizationScope(req.user) });
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="cics-${type}-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.send(csv);
}));

// Audit trail of administrative actions (written by every state-changing admin route).
router.get('/activity-logs', superOnly, asyncHandler(async (req, res) => {
  const { page, limit } = pagination(req.query);
  const result = await activity.listActivity({ page, limit, action: req.query.action || null });
  ok(res, result.items, result.meta);
}));

export default router;
