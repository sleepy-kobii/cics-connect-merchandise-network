import bcrypt from 'bcryptjs';
import { db } from '../db/index.js';
import { ApiError } from '../utils/ApiError.js';
import { likeTerm } from '../utils/validate.js';
import { money, statusLabelOf } from './helpers.js';


// ---------------------------------------------------------------------------
// Dashboard
// ---------------------------------------------------------------------------
export async function dashboardSummary() {
  const orderStats = await db().get(`
    SELECT COUNT(*) AS totalOrders,
           COALESCE(SUM(total), 0) AS totalSales,
           COALESCE(SUM(CASE WHEN status='completed' THEN total ELSE 0 END), 0) AS completedSales
    FROM orders WHERE status != 'cancelled'
  `, []);
  const products = (await db().get("SELECT COUNT(*) AS n FROM products WHERE status='active'", [])).n;
  const orgs = (await db().get("SELECT COUNT(*) AS n FROM organizations WHERE status='active'", [])).n;
  const pending = (await db().get("SELECT COUNT(*) AS n FROM orders WHERE status='processing'", [])).n;

  return {
    totalOrders: orderStats.totalOrders,
    totalSales: money(orderStats.totalSales),
    products,
    organizations: orgs,
    pendingOrders: pending,
  };
}

export async function salesOverTime(range = '6m') {
  const months = range === '12m' ? 12 : 6;
  const rows = (await db().all(`
    SELECT substr(placed_at, 1, 7) AS month, COUNT(*) AS orders, COALESCE(SUM(total),0) AS revenue
    FROM orders WHERE status != 'cancelled'
    GROUP BY month ORDER BY month DESC LIMIT ?
  `, [months])).reverse();

  return rows.map((r) => ({
    label: new Date(`${r.month}-01T00:00:00Z`).toLocaleString('en-US', { month: 'short' }),
    month: r.month,
    orders: r.orders,
    revenue: money(r.revenue),
  }));
}

export async function ordersByOrganization() {
  const rows = await db().all(`
    SELECT o.code, o.name, o.accent_color AS accentColor,
           COUNT(ord.id) AS orders, COALESCE(SUM(ord.total),0) AS revenue
    FROM organizations o
    LEFT JOIN orders ord ON ord.organization_id = o.id AND ord.status != 'cancelled'
    WHERE o.status = 'active'
    GROUP BY o.id, o.code, o.name, o.accent_color ORDER BY orders DESC
  `, []);
  return rows.map((r) => ({ code: r.code, name: r.name, accentColor: r.accentColor, orders: r.orders, revenue: money(r.revenue) }));
}

export async function recentOrders(limit = 6) {
  return (await db().all(`
    SELECT o.id, o.order_code, o.status, o.total, o.placed_at,
           u.first_name || ' ' || u.last_name AS student, org.code AS org_code
    FROM orders o
    JOIN users u ON u.id = o.user_id
    JOIN organizations org ON org.id = o.organization_id
    ORDER BY o.placed_at DESC, o.id DESC LIMIT ?
  `, [limit])).map((r) => ({
    id: r.id, orderCode: r.order_code, student: r.student, organization: r.org_code,
    total: money(r.total), status: r.status, statusLabel: statusLabelOf(r.status), placedAt: r.placed_at,
  }));
}

export async function lowStock(limit = 5) {
  return (await db().all(`
    SELECT p.id, p.name, p.slug, COALESCE(SUM(v.stock_qty),0) AS stock, o.code AS org_code
    FROM products p
    JOIN organizations o ON o.id = p.organization_id
    LEFT JOIN product_variants v ON v.product_id = p.id
    WHERE p.status = 'active'
    GROUP BY p.id, p.name, p.slug, o.code
    HAVING COALESCE(SUM(v.stock_qty),0) <= 10
    ORDER BY stock ASC LIMIT ?
  `, [limit])).map((r) => ({ id: r.id, name: r.name, slug: r.slug, stock: r.stock, organization: r.org_code }));
}

// ---------------------------------------------------------------------------
// Merchandise management
// ---------------------------------------------------------------------------
export async function listProducts({ q, orgCode, status = 'active', page = 1, limit = 20 }) {
  const where = ['1=1'];
  const params = [];
  if (q) { where.push('(p.name LIKE ? ESCAPE \'\\\' OR p.slug LIKE ? ESCAPE \'\\\')'); params.push(likeTerm(q), likeTerm(q)); }
  if (orgCode) { where.push('o.code = ?'); params.push(orgCode); }
  if (status !== 'all') { where.push('p.status = ?'); params.push(status); }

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

export async function getProduct(id) {
  const row = await db().get(`
    SELECT p.*, o.code AS org_code FROM products p JOIN organizations o ON o.id=p.organization_id WHERE p.id = ?
  `, [id]);
  if (!row) throw ApiError.notFound('Product not found.');
  const variants = await db().all('SELECT * FROM product_variants WHERE product_id = ? ORDER BY id', [id]);
  return {
    id: row.id, name: row.name, slug: row.slug, description: row.description, category: row.category,
    price: money(row.base_price), organization: row.org_code, status: row.status, imageUrl: row.image_url,
    variants: variants.map((v) => ({
      id: v.id, size: v.size, color: v.color, sku: v.sku, stock: v.stock_qty, lowStockThreshold: v.low_stock_threshold,
    })),
  };
}

function slugify(name) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

export async function createProduct(payload) {
  const org = await db().get('SELECT id FROM organizations WHERE code = ?', [payload.organization]);
  if (!org) throw ApiError.unprocessable('Unknown organization.', { organization: 'Select a valid organization.' });

  let slug = slugify(payload.name);
  if (await db().get('SELECT id FROM products WHERE slug = ?', [slug])) slug = `${slug}-${Date.now().toString().slice(-4)}`;

  const productId = await db().tx(async (t) => {
    const info = await t.run(`
      INSERT INTO products (organization_id, name, slug, description, category, base_price, image_url, status)
      VALUES (?,?,?,?,?,?,?,'active')
    `, [org.id, payload.name, slug, payload.description ?? '', payload.category ?? 'Apparel', payload.basePrice, payload.imageUrl ?? '']);

    const newId = Number(info.id ?? info.lastInsertRowid);
    const INSERT_VARIANT = 'INSERT INTO product_variants (product_id, size, color, sku, stock_qty, low_stock_threshold) VALUES (?,?,?,?,?,?)';
    for (const v of payload.variants ?? []) {
      await t.run(INSERT_VARIANT, [newId, v.size || 'One Size', v.color || 'Default',
        `${slug}-${v.size}-${v.color}`.toUpperCase().replace(/\s+/g, '-'), v.stock ?? 0, 10]);
    }
    return newId;
  });
  return getProduct(productId);
}

export async function updateProduct(id, payload) {
  const existing = await db().get('SELECT * FROM products WHERE id = ?', [id]);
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

  return getProduct(id);
}

export async function archiveProduct(id) {
  const res = await db().run("UPDATE products SET status = 'archived' WHERE id = ?", [id]);
  if (res.changes === 0) throw ApiError.notFound('Product not found.');
}

export async function updateVariantStock(variantId, stock, lowStockThreshold) {
  const res = await db().run(`
    UPDATE product_variants SET stock_qty = COALESCE(?, stock_qty),
           low_stock_threshold = COALESCE(?, low_stock_threshold) WHERE id = ?
  `, [stock ?? null, lowStockThreshold ?? null, variantId]);
  if (res.changes === 0) throw ApiError.notFound('Variant not found.');
  return await db().get('SELECT * FROM product_variants WHERE id = ?', [variantId]);
}

export async function addVariant(productId, { size, color, stock }) {
  const product = await db().get('SELECT slug FROM products WHERE id = ?', [productId]);
  if (!product) throw ApiError.notFound('Product not found.');
  const sku = `${product.slug}-${size}-${color}`.toUpperCase().replace(/\s+/g, '-');
  const info = await db().run('INSERT INTO product_variants (product_id, size, color, sku, stock_qty) VALUES (?,?,?,?,?)', [productId, size, color, sku, stock ?? 0]);
  return getProduct(productId, info);
}

// ---------------------------------------------------------------------------
// Orders management
// ---------------------------------------------------------------------------
export async function listOrders({ q, status, orgCode, page = 1, limit = 20 }) {
  const where = ['1=1'];
  const params = [];
  if (q) { where.push('(o.order_code LIKE ? ESCAPE \'\\\' OR u.first_name LIKE ? ESCAPE \'\\\' OR u.last_name LIKE ? ESCAPE \'\\\')'); params.push(likeTerm(q), likeTerm(q), likeTerm(q)); }
  if (status) { where.push('o.status = ?'); params.push(status); }
  if (orgCode) { where.push('org.code = ?'); params.push(orgCode); }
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
      (SELECT COUNT(*) FROM orders ord WHERE ord.organization_id = o.id AND ord.status='completed') AS orders,
      (SELECT u.first_name || ' ' || u.last_name FROM users u WHERE u.organization_id = o.id AND u.role='admin' LIMIT 1) AS leader
    FROM organizations o ORDER BY o.id
  `, [])).map((r) => ({
    id: r.id, code: r.code, name: r.name, description: r.description, category: r.category,
    accentColor: r.accent_color, status: r.status, members: r.members, products: r.products,
    orders: r.orders, leader: r.leader,
  }));
}

export async function updateOrganization(id, payload) {
  const res = await db().run(`
    UPDATE organizations SET name = COALESCE(?, name), description = COALESCE(?, description),
      category = COALESCE(?, category), accent_color = COALESCE(?, accent_color),
      status = COALESCE(?, status) WHERE id = ?
  `, [payload.name ?? null, payload.description ?? null, payload.category ?? null, payload.accentColor ?? null, payload.status ?? null, id]);
  if (res.changes === 0) throw ApiError.notFound('Organization not found.');
  return listOrganizations().find((o) => o.id === id);
}

export async function createOrganization(payload) {
  const info = await db().run(`
    INSERT INTO organizations (code, name, description, category, accent_color, status)
    VALUES (?,?,?,?,?, 'active')
  `, [payload.code.toUpperCase(), payload.name, payload.description ?? '', payload.category ?? 'Student Organization', payload.accentColor ?? '#2563EB']);
  return await db().get('SELECT * FROM organizations WHERE id = ?', [info.lastInsertRowid]);
}

// ---------------------------------------------------------------------------
// Users management
// ---------------------------------------------------------------------------
export async function listUsers({ q, role, orgCode, status, page = 1, limit = 20 }) {
  const where = ['1=1'];
  const params = [];
  if (q) { where.push('(u.first_name LIKE ? ESCAPE \'\\\' OR u.last_name LIKE ? ESCAPE \'\\\' OR u.email LIKE ? ESCAPE \'\\\' OR u.user_code LIKE ? ESCAPE \'\\\')'); params.push(likeTerm(q), likeTerm(q), likeTerm(q), likeTerm(q)); }
  if (role) { where.push('u.role = ?'); params.push(role); }
  if (orgCode) { where.push('o.code = ?'); params.push(orgCode); }
  if (status) { where.push('u.status = ?'); params.push(status); }
  const clause = where.join(' AND ');

  const total = (await db().get(`SELECT COUNT(*) AS n FROM users u LEFT JOIN organizations o ON o.id=u.organization_id WHERE ${clause}`, [...params])).n;

  const rows = await db().all(`
    SELECT u.id, u.user_code, u.first_name, u.last_name, u.email, u.role, u.status,
           u.organization_id, o.code AS org_code, u.last_login_at
    FROM users u LEFT JOIN organizations o ON o.id = u.organization_id
    WHERE ${clause} ORDER BY u.id LIMIT ? OFFSET ?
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
      id: r.id, userCode: r.user_code, firstName: r.first_name, lastName: r.last_name,
      fullName: `${r.first_name} ${r.last_name}`, email: r.email, role: r.role,
      organization: r.org_code, status: r.status, lastLoginAt: r.last_login_at,
    })),
    meta: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
  };
}

export async function updateUserRole(id, { role, organizationId }) {
  const user = await db().get('SELECT * FROM users WHERE id = ?', [id]);
  if (!user) throw ApiError.notFound('User not found.');
  if (user.role === 'super_admin') throw ApiError.forbidden('Super administrators cannot be modified.');

  await db().run('UPDATE users SET role = COALESCE(?, role), organization_id = ? WHERE id = ?', [role ?? null, organizationId ?? null, id]);
  return { id };
}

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
  await db().run('UPDATE users SET password_hash = ? WHERE id = ?', [hash, id]);
  // Clearing sessions is what makes this a recovery tool rather than a
  // courtesy: whoever held the old password loses access immediately.
  await db().run('DELETE FROM sessions WHERE user_id = ?', [id]);
  return { id };
}

export async function createUser(payload) {
  const org = payload.organizationCode
    ? await db().get('SELECT id FROM organizations WHERE code = ?', [payload.organizationCode])
    : null;
  const nextSeq = ((await db().get('SELECT COUNT(*) AS n FROM users', [])).n + 1).toString().padStart(4, '0');
  const hash = bcrypt.hashSync(payload.password, 10);
  const info = await db().run(`
    INSERT INTO users (user_code, student_id, first_name, last_name, email, password_hash, role, organization_id, status)
    VALUES (?,?,?,?,?,?,?,?,'active')
  `, [`USR-${nextSeq}`, payload.studentId ?? null, payload.firstName, payload.lastName, payload.email, hash, payload.role, org?.id ?? null]);
  return { id: Number(info.lastInsertRowid), userCode: `USR-${nextSeq}` };
}
