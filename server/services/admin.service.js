import bcrypt from 'bcryptjs';
import { db } from '../db/index.js';
import { ApiError } from '../utils/ApiError.js';
import { likeTerm } from '../utils/validate.js';
import { money, statusLabelOf, productStatusLabelOf, OPTION_TYPES, OPTION_TYPE_LABELS, variantOption, variantLabel, legacyColumnsFor } from './helpers.js';

const ORG_CODE_PATTERN = /^[A-Z0-9](?:[A-Z0-9_-]{1,19})$/;

function normalizeOrganizationCode(value) {
  const code = String(value ?? '').trim().toUpperCase();
  if (!ORG_CODE_PATTERN.test(code)) {
    throw ApiError.unprocessable(
      'Organization code must be 2-20 characters using letters, numbers, hyphens, or underscores.',
      { code: 'Use a unique code such as GDG or CSO.' },
    );
  }
  return code;
}

function normalizeAccentColor(value, fallback = '#2563EB') {
  const color = String(value ?? fallback).trim().toUpperCase();
  if (!/^#[0-9A-F]{6}(?:[0-9A-F]{2})?$/.test(color)) {
    throw ApiError.unprocessable('Accent color must be a valid hexadecimal color.', {
      accentColor: 'Use a value such as #2563EB.',
    });
  }
  return color;
}

function scopeClause(organizationId, column, params) {
  if (organizationId === null || organizationId === undefined) return '';
  params.push(Number(organizationId));
  return ` AND ${column} = ?`;
}


// ---------------------------------------------------------------------------
// Dashboard
// ---------------------------------------------------------------------------
export async function dashboardSummary({ organizationId = null } = {}) {
  const orderParams = [];
  const orderScope = scopeClause(organizationId, 'organization_id', orderParams);
  const orderStats = await db().get(`
    SELECT COUNT(*) AS totalOrders,
           COALESCE(SUM(total), 0) AS totalSales,
           COALESCE(SUM(CASE WHEN status='completed' THEN total ELSE 0 END), 0) AS completedSales
    FROM orders WHERE status != 'cancelled'${orderScope}
  `, orderParams);
  const productsParams = [];
  const productsScope = scopeClause(organizationId, 'organization_id', productsParams);
  const products = (await db().get(`SELECT COUNT(*) AS n FROM products WHERE status='active'${productsScope}`, productsParams)).n;
  const orgParams = [];
  const orgScope = scopeClause(organizationId, 'id', orgParams);
  const orgs = (await db().get(`SELECT COUNT(*) AS n FROM organizations WHERE status='active'${orgScope}`, orgParams)).n;
  const pendingParams = [];
  const pendingScope = scopeClause(organizationId, 'organization_id', pendingParams);
  const pending = (await db().get(`SELECT COUNT(*) AS n FROM orders WHERE status='processing'${pendingScope}`, pendingParams)).n;

  return {
    totalOrders: orderStats.totalOrders,
    totalSales: money(orderStats.totalSales),
    products,
    organizations: orgs,
    pendingOrders: pending,
  };
}

export async function salesOverTime(range = '6m', { organizationId = null } = {}) {
  const months = range === '12m' ? 12 : 6;
  const params = [];
  const scope = scopeClause(organizationId, 'organization_id', params);
  params.push(months);
  const rows = (await db().all(`
    SELECT substr(placed_at, 1, 7) AS month, COUNT(*) AS orders, COALESCE(SUM(total),0) AS revenue
    FROM orders WHERE status != 'cancelled'${scope}
    GROUP BY month ORDER BY month DESC LIMIT ?
  `, params)).reverse();

  return rows.map((r) => ({
    label: new Date(`${r.month}-01T00:00:00Z`).toLocaleString('en-US', { month: 'short' }),
    month: r.month,
    orders: r.orders,
    revenue: money(r.revenue),
  }));
}

export async function ordersByOrganization({ organizationId = null } = {}) {
  const params = [];
  const scope = scopeClause(organizationId, 'o.id', params);
  const rows = await db().all(`
    SELECT o.code, o.name, o.accent_color AS accentColor,
           COUNT(ord.id) AS orders, COALESCE(SUM(ord.total),0) AS revenue
    FROM organizations o
    LEFT JOIN orders ord ON ord.organization_id = o.id AND ord.status != 'cancelled'
    WHERE o.status = 'active'${scope}
    GROUP BY o.id, o.code, o.name, o.accent_color ORDER BY orders DESC
  `, params);
  return rows.map((r) => ({ code: r.code, name: r.name, accentColor: r.accentColor, orders: r.orders, revenue: money(r.revenue) }));
}

export async function recentOrders(limit = 6, { organizationId = null } = {}) {
  const params = [];
  const scope = scopeClause(organizationId, 'o.organization_id', params);
  params.push(limit);
  return (await db().all(`
    SELECT o.id, o.order_code, o.status, o.total, o.placed_at,
           u.first_name || ' ' || u.last_name AS student, org.code AS org_code
    FROM orders o
    JOIN users u ON u.id = o.user_id
    JOIN organizations org ON org.id = o.organization_id
    WHERE 1=1${scope}
    ORDER BY o.placed_at DESC, o.id DESC LIMIT ?
  `, params)).map((r) => ({
    id: r.id, orderCode: r.order_code, student: r.student, organization: r.org_code,
    total: money(r.total), status: r.status, statusLabel: statusLabelOf(r.status), placedAt: r.placed_at,
  }));
}

export async function lowStock(limit = 5, { organizationId = null } = {}) {
  const params = [];
  const scope = scopeClause(organizationId, 'p.organization_id', params);
  params.push(limit);
  return (await db().all(`
    SELECT p.id, p.name, p.slug, COALESCE(SUM(v.stock_qty),0) AS stock, o.code AS org_code
    FROM products p
    JOIN organizations o ON o.id = p.organization_id
    LEFT JOIN product_variants v ON v.product_id = p.id
    WHERE p.status = 'active'${scope}
    GROUP BY p.id, p.name, p.slug, o.code
    HAVING COALESCE(SUM(v.stock_qty),0) <= 10
    ORDER BY stock ASC LIMIT ?
  `, params)).map((r) => ({ id: r.id, name: r.name, slug: r.slug, stock: r.stock, organization: r.org_code }));
}

// ---------------------------------------------------------------------------
// Merchandise management
// ---------------------------------------------------------------------------
export async function listProducts({ q, orgCode, status = 'active', page = 1, limit = 20, organizationId = null }) {
  const where = ['1=1'];
  const params = [];
  if (q) { where.push('(p.name ILIKE ? ESCAPE \'\\\' OR p.slug ILIKE ? ESCAPE \'\\\')'); params.push(likeTerm(q), likeTerm(q)); }
  if (orgCode) { where.push('o.code = ?'); params.push(orgCode); }
  if (status !== 'all') { where.push('p.status = ?'); params.push(status); }
  if (organizationId !== null && organizationId !== undefined) { where.push('p.organization_id = ?'); params.push(Number(organizationId)); }

  const clause = where.join(' AND ');
  const total = (await db().get(`SELECT COUNT(*) AS n FROM products p JOIN organizations o ON o.id=p.organization_id WHERE ${clause}`, [...params])).n;
  const rows = await db().all(`
    SELECT p.*, o.code AS org_code, o.name AS org_name,
           COALESCE((SELECT SUM(stock_qty) FROM product_variants v WHERE v.product_id = p.id), 0) AS stock
    FROM products p JOIN organizations o ON o.id = p.organization_id
    WHERE ${clause} ORDER BY p.id DESC LIMIT ? OFFSET ?
  `, [...params, limit, (page - 1) * limit]);

  return {
    items: rows.map((r) => ({
      id: r.id, name: r.name, slug: r.slug, category: r.category, price: money(r.base_price),
      organization: r.org_code, status: r.status, stock: r.stock, imageUrl: r.image_url,
    })),
    meta: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
  };
}

export async function getProduct(id, { organizationId = null } = {}) {
  const params = [id];
  const scope = scopeClause(organizationId, 'p.organization_id', params);
  const row = await db().get(`
    SELECT p.*, o.code AS org_code FROM products p JOIN organizations o ON o.id=p.organization_id WHERE p.id = ?${scope}
  `, params);
  if (!row) throw ApiError.notFound('Product not found.');
  const variants = await db().all('SELECT * FROM product_variants WHERE product_id = ? ORDER BY id', [id]);
  return {
    id: row.id, name: row.name, slug: row.slug, description: row.description, category: row.category,
    price: money(row.base_price), organization: row.org_code, status: row.status, statusLabel: productStatusLabelOf(row.status), imageUrl: row.image_url,
    variants: variants.map((v) => ({
      id: v.id, size: v.size, color: v.color, sku: v.sku, stock: v.stock_qty, lowStockThreshold: v.low_stock_threshold,
      optionType: variantOption(v).type, optionValue: variantOption(v).value, label: variantLabel(v),
    })),
  };
}

function slugify(name) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

export async function createProduct(payload, { organizationId = null } = {}) {
  const organizationCode = String(payload.organization ?? '').trim().toUpperCase();
  const org = await db().get('SELECT id FROM organizations WHERE code = ?', [organizationCode]);
  if (!org) throw ApiError.unprocessable('Unknown organization.', { organization: 'Select a valid organization.' });
  if (organizationId !== null && organizationId !== undefined && Number(org.id) !== Number(organizationId)) {
    throw ApiError.forbidden('You can only manage your own organization.');
  }

  let slug = slugify(payload.name);
  if (await db().get('SELECT id FROM products WHERE slug = ?', [slug])) slug = `${slug}-${Date.now().toString().slice(-4)}`;

  const productId = await db().tx(async (t) => {
    const info = await t.run(`
      INSERT INTO products (organization_id, name, slug, description, category, base_price, image_url, status)
      VALUES (?,?,?,?,?,?,?,'active')
    `, [org.id, payload.name, slug, payload.description ?? '', payload.category ?? 'Apparel', payload.basePrice, payload.imageUrl ?? '']);

    const newId = Number(info.id ?? info.lastInsertRowid);
    const INSERT_VARIANT = 'INSERT INTO product_variants (product_id, size, color, option_type, option_value, sku, stock_qty, low_stock_threshold) VALUES (?,?,?,?,?,?,?,?)';
    const seen = new Set();
    for (const raw of payload.variants ?? []) {
      const v = normalizeVariantInput(raw);
      const key = `${v.type}:${v.value.toLowerCase()}`;
      if (seen.has(key)) {
        throw ApiError.unprocessable(`"${v.value}" is listed twice.`, { variants: `Remove the duplicate ${OPTION_TYPE_LABELS[v.type]} "${v.value}".` });
      }
      seen.add(key);
      const legacy = legacyColumnsFor(v.type, v.value, raw);
      await t.run(INSERT_VARIANT, [newId, legacy.size, legacy.color, v.type, v.value,
        await uniqueSku(t, `${slug}-${v.type}-${v.value}`), v.stock, 10]);
    }
    return newId;
  });
  return getProduct(productId, { organizationId });
}

/**
 * Validates one variant from the create/update payloads. Accepts the current
 * shape ({ optionType, optionValue, stock }) and the legacy one ({ size, color, stock })
 * so older clients and scripts keep working.
 */
function normalizeVariantInput(raw) {
  if (!raw || typeof raw !== 'object') throw ApiError.unprocessable('Invalid variant.', { variants: 'Each variant must have an option type, value and stock.' });
  let type = raw.optionType ?? null;
  let value = raw.optionValue ?? null;
  if (!type && (raw.size || raw.color)) {
    if (raw.size && raw.size !== 'One Size') { type = 'size'; value = raw.size; }
    else if (raw.color && raw.color !== 'Default') { type = 'color'; value = raw.color; }
    else { type = 'size'; value = 'One Size'; }
  }
  if (!type) throw ApiError.unprocessable('Select an option type for every variant.', { variants: 'Option Type is required.' });
  if (!OPTION_TYPES.includes(type)) {
    throw ApiError.unprocessable(`Unknown option type "${type}".`, { variants: `Option Type must be one of: ${OPTION_TYPES.join(', ')}.` });
  }
  value = String(value ?? '').trim();
  if (!value) throw ApiError.unprocessable('Enter an option value for every variant.', { variants: `${OPTION_TYPE_LABELS[type]} needs a value.` });
  if (value.length > 40) throw ApiError.unprocessable('Option values must be 40 characters or fewer.', { variants: `"${value}" is too long.` });
  const stock = Number(raw.stock ?? raw.initialStock ?? 0);
  if (!Number.isInteger(stock) || stock < 0) {
    throw ApiError.unprocessable('Initial stock must be a whole number of 0 or more.', { variants: `"${value}": stock cannot be negative.` });
  }
  if (stock > 100000) throw ApiError.unprocessable('Initial stock is too large.', { variants: `"${value}": at most 100,000.` });
  return { type, value, stock };
}

/** SKU base from slug + option; suffixes -2, -3… on a clash so the UNIQUE never surfaces as a generic 409. */
async function uniqueSku(t, base) {
  const clean = String(base).toUpperCase().replace(/\s+/g, '-').replace(/[^A-Z0-9-]/g, '');
  let sku = clean;
  for (let n = 2; await t.get('SELECT 1 AS present FROM product_variants WHERE sku = ?', [sku]); n += 1) sku = `${clean}-${n}`;
  return sku;
}

export async function updateProduct(id, payload, { organizationId = null } = {}) {
  const existingParams = [id];
  const existingScope = scopeClause(organizationId, 'organization_id', existingParams);
  const existing = await db().get(`SELECT * FROM products WHERE id = ?${existingScope}`, existingParams);
  if (!existing) throw ApiError.notFound('Product not found.');

  // image_url is the one nullable field a client must be able to *clear*, so it
  // cannot use COALESCE(...) — an explicit '' has to win over the stored value.
  // COALESCE would treat '' as "absent" and silently keep the old URL.
  const hasImageUpdate = Object.prototype.hasOwnProperty.call(payload, 'imageUrl');
  // null / '' both mean "remove the image"; an absent key means "leave it alone".
  const nextImage = hasImageUpdate ? (payload.imageUrl || '') : existing.image_url;

  await db().run(`
    UPDATE products SET name = COALESCE(?, name), description = COALESCE(?, description),
      category = COALESCE(?, category), base_price = COALESCE(?, base_price),
      status = COALESCE(?, status), image_url = ?
    WHERE id = ?
  `, [payload.name ?? null, payload.description ?? null, payload.category ?? null, payload.basePrice ?? null, payload.status ?? null, nextImage, id]);

  return getProduct(id, { organizationId });
}

export async function archiveProduct(id, { organizationId = null } = {}) {
  const params = [id];
  const scope = scopeClause(organizationId, 'organization_id', params);
  const res = await db().run(`UPDATE products SET status = 'archived' WHERE id = ?${scope}`, params);
  if (res.changes === 0) throw ApiError.notFound('Product not found.');
}

export async function updateVariantStock(variantId, stock, lowStockThreshold, { organizationId = null } = {}) {
  const variantParams = [variantId];
  const variantScope = scopeClause(organizationId, 'p.organization_id', variantParams);
  const variant = await db().get(`
    SELECT v.id FROM product_variants v JOIN products p ON p.id = v.product_id
    WHERE v.id = ?${variantScope}
  `, variantParams);
  if (!variant) throw ApiError.notFound('Variant not found.');
  const res = await db().run(`
    UPDATE product_variants SET stock_qty = COALESCE(?, stock_qty),
           low_stock_threshold = COALESCE(?, low_stock_threshold) WHERE id = ?
  `, [stock ?? null, lowStockThreshold ?? null, variantId]);
  if (res.changes === 0) throw ApiError.notFound('Variant not found.');
  return await db().get('SELECT * FROM product_variants WHERE id = ?', [variantId]);
}

export async function addVariant(productId, raw, { organizationId = null } = {}) {
  const params = [productId];
  const scope = scopeClause(organizationId, 'organization_id', params);
  const product = await db().get(`SELECT id, slug FROM products WHERE id = ?${scope}`, params);
  if (!product) throw ApiError.notFound('Product not found.');
  const v = normalizeVariantInput(raw);
  await assertNoDuplicateVariant(product.id, v.type, v.value);
  const legacy = legacyColumnsFor(v.type, v.value, raw);
  await db().tx(async (t) => {
    await t.run(
      'INSERT INTO product_variants (product_id, size, color, option_type, option_value, sku, stock_qty) VALUES (?,?,?,?,?,?,?)',
      [product.id, legacy.size, legacy.color, v.type, v.value, await uniqueSku(t, `${product.slug}-${v.type}-${v.value}`), v.stock],
    );
  });
  return getProduct(product.id, { organizationId });
}

async function assertNoDuplicateVariant(productId, type, value) {
  const rows = await db().all('SELECT * FROM product_variants WHERE product_id = ?', [productId]);
  const dup = rows.find((r) => { const o = variantOption(r); return o.type === type && o.value.toLowerCase() === value.toLowerCase(); });
  if (dup) {
    throw ApiError.unprocessable(`This product already has ${OPTION_TYPE_LABELS[type]} "${variantOption(dup).value}".`, { optionValue: 'This option already exists for the product.' });
  }
}

/**
 * Removes a variant when it is safe to do so: never while an order line
 * references it (order_items keeps the id for stock restoration), and never
 * the last remaining variant (a product must have something to sell).
 * Cart lines referencing it are removed with the variant (CASCADE).
 */
export async function deleteVariant(productId, variantId, { organizationId = null } = {}) {
  const params = [productId];
  const scope = scopeClause(organizationId, 'organization_id', params);
  const product = await db().get(`SELECT id FROM products WHERE id = ?${scope}`, params);
  if (!product) throw ApiError.notFound('Product not found.');
  const variant = await db().get('SELECT * FROM product_variants WHERE id = ? AND product_id = ?', [variantId, product.id]);
  if (!variant) throw ApiError.notFound('Variant not found.');
  const used = await db().get('SELECT COUNT(*) AS n FROM order_items WHERE variant_id = ?', [variant.id]);
  if (Number(used.n) > 0) {
    throw ApiError.conflict(`"${variantLabel(variant)}" cannot be removed because ${used.n} order line(s) reference it. Set its stock to 0 instead.`);
  }
  const remaining = await db().get('SELECT COUNT(*) AS n FROM product_variants WHERE product_id = ?', [product.id]);
  if (Number(remaining.n) <= 1) {
    throw ApiError.conflict('A product needs at least one variant. Add another option before removing this one.');
  }
  await db().run('DELETE FROM product_variants WHERE id = ?', [variant.id]);
  return getProduct(product.id, { organizationId });
}

// ---------------------------------------------------------------------------
// Orders management
// ---------------------------------------------------------------------------
export async function listOrders({ q, status, orgCode, page = 1, limit = 20, organizationId = null }) {
  const where = ['1=1'];
  const params = [];
  if (q) { where.push('(o.order_code ILIKE ? ESCAPE \'\\\' OR u.first_name ILIKE ? ESCAPE \'\\\' OR u.last_name ILIKE ? ESCAPE \'\\\')'); params.push(likeTerm(q), likeTerm(q), likeTerm(q)); }
  if (status) { where.push('o.status = ?'); params.push(status); }
  if (orgCode) { where.push('org.code = ?'); params.push(orgCode); }
  if (organizationId !== null && organizationId !== undefined) { where.push('o.organization_id = ?'); params.push(Number(organizationId)); }
  const clause = where.join(' AND ');

  const total = (await db().get(`SELECT COUNT(*) AS n FROM orders o JOIN users u ON u.id=o.user_id JOIN organizations org ON org.id=o.organization_id WHERE ${clause}`, [...params])).n;

  const rows = await db().all(`
    SELECT o.id, o.order_code, o.status, o.total, o.placed_at,
           u.first_name || ' ' || u.last_name AS student, u.student_id,
           org.code AS org_code,
           (SELECT COUNT(*) FROM order_items oi WHERE oi.order_id = o.id) AS items
    FROM orders o
    JOIN users u ON u.id = o.user_id
    JOIN organizations org ON org.id = o.organization_id
    WHERE ${clause}
    ORDER BY o.placed_at DESC, o.id DESC LIMIT ? OFFSET ?
  `, [...params, limit, (page - 1) * limit]);

  return {
    items: rows.map((r) => ({
      id: r.id, orderCode: r.order_code, student: r.student, studentId: r.student_id,
      organization: r.org_code, items: r.items, total: money(r.total),
      status: r.status, statusLabel: statusLabelOf(r.status), placedAt: r.placed_at,
    })),
    meta: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
  };
}

// ---------------------------------------------------------------------------
// Organizations management
// ---------------------------------------------------------------------------
export async function listOrganizations() {
  return (await db().all(`
    SELECT o.*,
      (SELECT COUNT(*) FROM users u WHERE u.organization_id = o.id) AS members,
      (SELECT COUNT(*) FROM products p WHERE p.organization_id = o.id AND p.status='active') AS products,
      (SELECT COUNT(*) FROM products p WHERE p.organization_id = o.id) AS products_total,
      (SELECT COUNT(*) FROM orders ord WHERE ord.organization_id = o.id AND ord.status='completed') AS orders,
      (SELECT COUNT(*) FROM orders ord WHERE ord.organization_id = o.id) AS orders_total,
      (SELECT u.first_name || ' ' || u.last_name FROM users u
       WHERE u.organization_id = o.id AND u.role='admin' AND u.status='active'
       ORDER BY u.id LIMIT 1) AS leader,
      (SELECT u.email FROM users u
       WHERE u.organization_id = o.id AND u.role='admin' AND u.status='active'
       ORDER BY u.id LIMIT 1) AS leader_email,
      (SELECT u.user_code FROM users u
       WHERE u.organization_id = o.id AND u.role='admin' AND u.status='active'
       ORDER BY u.id LIMIT 1) AS leader_user_code
    FROM organizations o ORDER BY o.id
  `, [])).map((r) => ({
    id: r.id, code: r.code, name: r.name, description: r.description, category: r.category,
    accentColor: r.accent_color, status: r.status, members: r.members, products: r.products,
    productsTotal: r.products_total, orders: r.orders, ordersTotal: r.orders_total,
    leader: r.leader, leaderEmail: r.leader_email ?? null,
    leaderUserCode: r.leader_user_code ?? null, createdAt: r.created_at,
    // Anything that makes a permanent delete unsafe (see organizationDependencies).
    hasRecords: Number(r.members) + Number(r.products_total) + Number(r.orders_total) > 0,
  }));
}

export async function updateOrganization(id, payload) {
  const existing = await db().get('SELECT id, code FROM organizations WHERE id = ?', [id]);
  if (!existing) throw ApiError.notFound('Organization not found.');

  const hasCode = Object.prototype.hasOwnProperty.call(payload, 'code');
  const nextCode = hasCode ? normalizeOrganizationCode(payload.code) : existing.code;
  const duplicate = await db().get('SELECT id FROM organizations WHERE code = ? AND id != ?', [nextCode, id]);
  if (duplicate) throw ApiError.conflict('That organization code is already in use.', { code: 'Choose a unique code.' });

  const nextAccentColor = Object.prototype.hasOwnProperty.call(payload, 'accentColor')
    ? normalizeAccentColor(payload.accentColor)
    : null;
  const res = await db().run(`
    UPDATE organizations SET code = ?, name = COALESCE(?, name), description = COALESCE(?, description),
      category = COALESCE(?, category), accent_color = COALESCE(?, accent_color),
      status = COALESCE(?, status) WHERE id = ?
  `, [nextCode, payload.name ?? null, payload.description ?? null, payload.category ?? null,
    nextAccentColor, payload.status ?? null, id]);
  if (res.changes === 0) throw ApiError.notFound('Organization not found.');
  return (await listOrganizations()).find((o) => o.id === id);
}

export async function createOrganization(payload) {
  const code = normalizeOrganizationCode(payload.code);
  const accentColor = normalizeAccentColor(payload.accentColor);
  const duplicate = await db().get('SELECT id FROM organizations WHERE code = ?', [code]);
  if (duplicate) throw ApiError.conflict('That organization code is already in use.', { code: 'Choose a unique code.' });
  const info = await db().run(`
    INSERT INTO organizations (code, name, description, category, accent_color, status)
    VALUES (?,?,?,?,?,?)
  `, [code, payload.name, payload.description ?? '', payload.category ?? 'Student Organization', accentColor, payload.status ?? 'active']);
  return (await listOrganizations()).find((o) => o.id === Number(info.lastInsertRowid));
}

/**
 * Everything that references an organisation, directly or through its
 * products/orders. The three *direct* references decide whether a permanent
 * delete is allowed:
 *
 *   users.organization_id     ON DELETE SET NULL  – members would silently lose their organisation
 *   products.organization_id  ON DELETE CASCADE  – products (and their variants, images, cart
 *                                                 lines) would be destroyed with it
 *   orders.organization_id    ON DELETE RESTRICT – the database itself refuses
 *
 * So an organisation is deletable only while it is empty. The indirect counts
 * (variants, images, cart lines, order items) are reported for the operator's
 * information; they can never be non-zero without their parent being non-zero.
 * `t` may be a transaction handle so the check and the delete see the same
 * snapshot (see deleteOrganization).
 */
export async function organizationDependencies(id, t = db()) {
  // Sequential on purpose: inside a transaction these run on one connection.
  const count = async (sql) => Number((await t.get(sql, [id]))?.n ?? 0);
  const users = await count('SELECT COUNT(*) AS n FROM users WHERE organization_id = ?');
  const products = await count('SELECT COUNT(*) AS n FROM products WHERE organization_id = ?');
  const variants = await count('SELECT COUNT(*) AS n FROM product_variants v JOIN products p ON p.id = v.product_id WHERE p.organization_id = ?');
  const images = await count('SELECT COUNT(*) AS n FROM product_images i JOIN products p ON p.id = i.product_id WHERE p.organization_id = ?');
  const cartItems = await count('SELECT COUNT(*) AS n FROM cart_items c JOIN product_variants v ON v.id = c.variant_id JOIN products p ON p.id = v.product_id WHERE p.organization_id = ?');
  const orders = await count('SELECT COUNT(*) AS n FROM orders WHERE organization_id = ?');
  const orderItems = await count('SELECT COUNT(*) AS n FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE o.organization_id = ?');
  return { users, products, variants, images, cartItems, orders, orderItems };
}

/** Human-readable reasons a delete is refused; empty when the organisation is empty. */
export function organizationDeletionBlockers(deps) {
  const blockers = [];
  if (deps.users > 0) blockers.push({ key: 'users', count: deps.users, label: 'assigned users (members and organization administrators)' });
  if (deps.products > 0) blockers.push({ key: 'products', count: deps.products, label: 'products, including archived ones (with their variants, images and cart lines)' });
  if (deps.orders > 0) blockers.push({ key: 'orders', count: deps.orders, label: 'orders — historical transactions that must be kept' });
  return blockers;
}

/** Full record for the details / delete dialog: fields, counts, members, products. */
export async function getOrganization(id) {
  const summary = (await listOrganizations()).find((o) => o.id === Number(id));
  if (!summary) throw ApiError.notFound('Organization not found.');
  const dependencies = await organizationDependencies(id);
  const blockers = organizationDeletionBlockers(dependencies);
  const users = await db().all(`
    SELECT u.id, u.user_code, u.first_name, u.last_name, u.email, u.role, u.status
    FROM users u WHERE u.organization_id = ? ORDER BY u.role, u.id LIMIT 100`, [id]);
  const products = await db().all(`
    SELECT p.id, p.name, p.slug, p.status, p.base_price, p.created_at
    FROM products p WHERE p.organization_id = ? ORDER BY p.id DESC LIMIT 100`, [id]);
  return {
    ...summary,
    dependencies,
    blockers,
    canDelete: blockers.length === 0,
    users: users.map((u) => ({ id: u.id, userCode: u.user_code, name: `${u.first_name} ${u.last_name}`, email: u.email, role: u.role, status: u.status })),
    products: products.map((p) => ({ id: p.id, name: p.name, slug: p.slug, status: p.status, statusLabel: productStatusLabelOf(p.status), price: money(p.base_price), createdAt: p.created_at })),
  };
}

/**
 * Permanent delete of an EMPTY organisation, inside one transaction.
 *
 * The row is locked first (SELECT … FOR UPDATE on PostgreSQL; SQLite's
 * BEGIN IMMEDIATE already holds the write lock) so no order, product or user
 * assignment can be attached between the dependency check and the DELETE.
 * The foreign keys remain the final guard: anything the check missed makes the
 * DELETE itself fail and the transaction roll back — nothing is ever
 * cascaded. Organisations with records get a 409 that names the records and
 * offers deactivation instead.
 */
export async function deleteOrganization(id) {
  const lockSql = db().driver === 'postgres'
    ? 'SELECT id, code, name FROM organizations WHERE id = ? FOR UPDATE'
    : 'SELECT id, code, name FROM organizations WHERE id = ?';
  return db().tx(async (t) => {
    const org = await t.get(lockSql, [id]);
    if (!org) throw ApiError.notFound('Organization not found.');
    const dependencies = await organizationDependencies(id, t);
    const blockers = organizationDeletionBlockers(dependencies);
    if (blockers.length) {
      throw ApiError.conflict(
        'This organization has records that must be preserved, so it cannot be deleted. Deactivate it instead to hide it from the storefront.',
        { organization: 'Deactivate to hide the organization while keeping every record.', blockers, counts: dependencies, alternative: 'deactivate' },
      );
    }
    const res = await t.run('DELETE FROM organizations WHERE id = ?', [id]);
    if (res.changes === 0) throw ApiError.notFound('Organization not found.');
    return { deleted: true, id: org.id, code: org.code, name: org.name };
  });
}

// ---------------------------------------------------------------------------
// Users management
// ---------------------------------------------------------------------------
// Sortable columns (whitelist — never interpolated from the request directly).
const USER_SORTS = {
  name: 'u.first_name, u.last_name', email: 'u.email', role: 'u.role', status: 'u.status',
  created: 'u.created_at', lastLogin: 'u.last_login_at', id: 'u.id',
};

export async function listUsers({ q, role, orgCode, status, page = 1, limit = 20, sort = 'id', dir = 'asc' }) {
  const direction = String(dir).toLowerCase() === 'desc' ? 'DESC' : 'ASC';
  const orderBy = `${USER_SORTS[sort] ?? USER_SORTS.id} ${direction}${sort === 'created' ? `, u.id ${direction}` : ''}`;
  const where = ['1=1'];
  const params = [];
  if (q) { where.push('(u.first_name ILIKE ? ESCAPE \'\\\' OR u.last_name ILIKE ? ESCAPE \'\\\' OR u.email ILIKE ? ESCAPE \'\\\' OR u.user_code ILIKE ? ESCAPE \'\\\')'); params.push(likeTerm(q), likeTerm(q), likeTerm(q), likeTerm(q)); }
  if (role) { where.push('u.role = ?'); params.push(role); }
  if (orgCode) { where.push('o.code = ?'); params.push(orgCode); }
  if (status) { where.push('u.status = ?'); params.push(status); }
  const clause = where.join(' AND ');

  const total = (await db().get(`SELECT COUNT(*) AS n FROM users u LEFT JOIN organizations o ON o.id=u.organization_id WHERE ${clause}`, [...params])).n;

  const rows = await db().all(`
    SELECT u.id, u.user_code, u.student_id, u.first_name, u.last_name, u.email, u.role, u.status,
           u.organization_id, o.code AS org_code, u.last_login_at, u.created_at, u.must_change_password
    FROM users u LEFT JOIN organizations o ON o.id = u.organization_id
    WHERE ${clause} ORDER BY ${orderBy} LIMIT ? OFFSET ?
  `, [...params, limit, (page - 1) * limit]);

  const stats = await db().get(`
    SELECT COUNT(*) AS total,
      SUM(CASE WHEN role='student' THEN 1 ELSE 0 END) AS students,
      SUM(CASE WHEN role='admin' THEN 1 ELSE 0 END) AS admins,
      SUM(CASE WHEN role='super_admin' THEN 1 ELSE 0 END) AS super_admins,
      SUM(CASE WHEN status='suspended' THEN 1 ELSE 0 END) AS suspended
    FROM users
  `, []);

  return {
    // Mapped explicitly: the raw row is snake_case and, on PostgreSQL, numeric
    // columns arrive as strings. Returning the driver's shape from an API
    // endpoint is how the camelCase contract quietly stops being true.
    stats: {
      total: Number(stats.total) || 0,
      students: Number(stats.students) || 0,
      admins: Number(stats.admins) || 0,
      superAdmins: Number(stats.super_admins) || 0,
      suspended: Number(stats.suspended) || 0,
    },
    items: rows.map((r) => ({
      id: r.id, userCode: r.user_code, studentId: r.student_id, firstName: r.first_name, lastName: r.last_name,
      fullName: `${r.first_name} ${r.last_name}`, email: r.email, role: r.role,
      organization: r.org_code, organizationId: r.organization_id, status: r.status, lastLoginAt: r.last_login_at,
      createdAt: r.created_at, mustChangePassword: Boolean(Number(r.must_change_password ?? 0)),
    })),
    meta: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
  };
}

export async function updateUser(id, payload) {
  const { role, organizationId } = payload;
  return db().tx(async (t) => {
    const user = await t.get('SELECT * FROM users WHERE id = ?', [id]);
    if (!user) throw ApiError.notFound('User not found.');
    if (user.role === 'super_admin') throw ApiError.forbidden('Super administrators cannot be modified.');

    const updates = [];
    const params = [];
    for (const [field, column] of [['firstName', 'first_name'], ['lastName', 'last_name'], ['email', 'email'], ['studentId', 'student_id']]) {
      if (Object.prototype.hasOwnProperty.call(payload, field)) {
        if (field === 'email') {
          const emailTaken = await t.get('SELECT id FROM users WHERE email = ? AND id != ?', [payload[field], id]);
          if (emailTaken) throw ApiError.conflict('An account with that email already exists.', { email: 'Already registered.' });
        }
        if (field === 'studentId' && payload[field]) {
          const idTaken = await t.get('SELECT id FROM users WHERE student_id = ? AND id != ?', [payload[field], id]);
          if (idTaken) throw ApiError.conflict('That student or employee ID is already in use.', { studentId: 'Already registered.' });
        }
        updates.push(`${column} = ?`);
        params.push(payload[field]);
      }
    }
    if (Object.prototype.hasOwnProperty.call(payload, 'role')) {
      updates.push('role = ?');
      params.push(role);
    }
    if (Object.prototype.hasOwnProperty.call(payload, 'organizationId')) {
      if (organizationId !== null) {
        const org = await t.get('SELECT id FROM organizations WHERE id = ?', [organizationId]);
        if (!org) throw ApiError.unprocessable('Select a valid organization.', { organizationId: 'Organization not found.' });
      }
      updates.push('organization_id = ?');
      params.push(organizationId);
    }
    if (Object.prototype.hasOwnProperty.call(payload, 'status')) {
      updates.push('status = ?');
      params.push(payload.status);
    }
    if (updates.length === 0) return { id };
    params.push(id);
    await t.run(`UPDATE users SET ${updates.join(', ')} WHERE id = ?`, params);
    return { id };
  });
}

export const updateUserRole = updateUser;

export async function setUserStatus(id, status) {
  const user = await db().get('SELECT * FROM users WHERE id = ?', [id]);
  if (!user) throw ApiError.notFound('User not found.');
  if (user.role === 'super_admin') throw ApiError.forbidden('Super administrators cannot be suspended.');
  await db().run('UPDATE users SET status = ? WHERE id = ?', [status, id]);
  return { id, status };
}

/**
 * Resets another user's password. Superadmin-only, enforced at the route.
 *
 * Without this there is no recovery path for a student who forgets their
 * password: there is no mail transport, `PATCH /users/:id` deliberately does
 * not accept passwords, and `create-admin.js` only provisions the very first
 * super admin. The account holder is told to ask CICS staff, so staff need a
 * working tool behind that instruction.
 *
 * Resetting a super admin is refused for the same reason role and status are:
 * one privileged account compromising another must not be a single request.
 * Sessions are revoked so a reset actually ends existing access.
 */
export async function resetUserPassword(id, newPassword) {
  const user = await db().get('SELECT id, role FROM users WHERE id = ?', [id]);
  if (!user) throw ApiError.notFound('User not found.');
  if (user.role === 'super_admin') throw ApiError.forbidden('Super administrator passwords are not reset this way.');

  const hash = bcrypt.hashSync(newPassword, 10);
  // The new password is temporary: the user must set their own at next sign-in.
  await db().run('UPDATE users SET password_hash = ?, must_change_password = TRUE WHERE id = ?', [hash, id]);
  // Clearing sessions is what makes this a recovery tool rather than a
  // courtesy: whoever held the old password loses access immediately.
  await db().run('DELETE FROM sessions WHERE user_id = ?', [id]);
  return { id };
}

export async function createUser(payload) {
  const organizationCode = payload.organizationCode
    ? normalizeOrganizationCode(payload.organizationCode)
    : null;
  const hash = bcrypt.hashSync(payload.password, 10);
  return db().tx(async (t) => {
    const emailTaken = await t.get('SELECT id FROM users WHERE email = ?', [payload.email]);
    if (emailTaken) throw ApiError.conflict('An account with that email already exists.', { email: 'Already registered.' });
    if (payload.studentId) {
      const studentIdTaken = await t.get('SELECT id FROM users WHERE student_id = ?', [payload.studentId]);
      if (studentIdTaken) throw ApiError.conflict('That student or employee ID is already in use.', { studentId: 'Already registered.' });
    }

    const org = organizationCode
      ? await t.get('SELECT id FROM organizations WHERE code = ?', [organizationCode])
      : null;
    if (organizationCode && !org) {
      throw ApiError.unprocessable('Select a valid organization.', { organizationCode: 'Organization not found.' });
    }

    const seq = await t.get(
      "SELECT COALESCE(MAX(CAST(SUBSTR(user_code, 5) AS INTEGER)), 0) + 1 AS n FROM users WHERE user_code LIKE 'USR-%'",
      [],
    );
    const userCode = `USR-${String(Number(seq.n)).padStart(4, '0')}`;
    // must_change_password is BOOLEAN on PostgreSQL and INTEGER on SQLite; the
    // TRUE literal (SQLite >= 3.23 stores it as 1) is the one form both accept.
    const info = await t.run(`
      INSERT INTO users (user_code, student_id, first_name, last_name, email, password_hash, role, organization_id, status, must_change_password)
      VALUES (?,?,?,?,?,?,?,?,?,TRUE)
    `, [userCode, payload.studentId ?? null, payload.firstName, payload.lastName, payload.email, hash,
      payload.role, org?.id ?? null, payload.status ?? 'active']);
    return { id: Number(info.lastInsertRowid), userCode };
  });
}
