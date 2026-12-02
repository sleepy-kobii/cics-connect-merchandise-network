import { db } from '../db/index.js';
import { ApiError } from '../utils/ApiError.js';
import { likeTerm } from '../utils/validate.js';
import { variantOption, variantLabel, pickerGroups } from './helpers.js';

export function money(cents) { return Number(cents ?? 0) / 100; }

function stockStatus(totalStock, threshold) {
  if (totalStock <= 0) return 'out_of_stock';
  if (totalStock <= threshold) return 'low_stock';
  return 'in_stock';
}

const PRODUCT_SELECT = `
  SELECT p.id, p.name, p.slug, p.category, p.base_price, p.image_url, p.status, p.created_at,
         o.id AS organization_id, o.code AS org_code, o.name AS org_name, o.accent_color,
         COALESCE(SUM(v.stock_qty), 0) AS total_stock,
         COALESCE(MIN(NULLIF(v.low_stock_threshold, 0)), 10) AS threshold
  FROM products p
  JOIN organizations o ON o.id = p.organization_id
  LEFT JOIN product_variants v ON v.product_id = p.id
`;
/**
 * SQLite allows selecting ungrouped columns beside aggregates; PostgreSQL does
 * not. Every statement using PRODUCT_SELECT therefore groups by the same set.
 */
const PRODUCT_GROUP_BY = 'p.id, o.id';

/** Adds the shared GROUP BY. `extra` appends e.g. a HAVING clause. */
function grouped(extra = '') {
  return `GROUP BY ${PRODUCT_GROUP_BY} ${extra}`.trim();
}

/** Maps a joined product row to the shape the frontend cards expect. */
function toCard(row, variants = []) {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    category: row.category,
    price: money(row.base_price),
    imageUrl: row.image_url,
    organization: { id: row.organization_id, code: row.org_code, name: row.org_name, accentColor: row.accent_color },
    stock: row.total_stock,
    stockStatus: stockStatus(row.total_stock, row.threshold),
    sizes: [...new Set(variants.map(variantOption).filter((o) => o.type === 'size' && o.value !== 'One Size').map((o) => o.value))],
    // Colours come from the legacy column: option-typed colour rows store their value there too, and legacy size×colour rows carry both.
    colors: [...new Set(variants.map((v) => v.color).filter((c) => c && c !== 'Default'))],
    isOneSize: variants.length > 0 && variants.every((v) => { const o = variantOption(v); return o.type === 'size' && o.value === 'One Size'; }),
    pickers: pickerGroups(variants),
  };
}

export async function listOrganizations() {
  return await db().all(`
    SELECT o.id, o.code, o.name, o.description, o.category, o.accent_color AS accentColor,
           (SELECT COUNT(*) FROM products p WHERE p.organization_id = o.id AND p.status = 'active') AS productCount,
           (SELECT COUNT(*) FROM users u WHERE u.organization_id = o.id AND u.role = 'admin') AS leaderCount
    FROM organizations o WHERE o.status = 'active' ORDER BY o.id
  `, []);
}

export async function listProducts({ q, org, category, availability, sort = 'featured', page = 1, limit = 12 }) {
  const where = ["p.status = 'active'", "o.status = 'active'"];
  const params = [];

  if (q) { where.push('(p.name ILIKE ? ESCAPE \'\\\' OR p.description ILIKE ? ESCAPE \'\\\' OR o.code ILIKE ? ESCAPE \'\\\')'); params.push(likeTerm(q), likeTerm(q), likeTerm(q)); }
  if (org) { where.push('o.code = ?'); params.push(org); }
  if (category) { where.push('p.category = ?'); params.push(category); }

  const having = availability === 'in_stock' ? 'HAVING COALESCE(SUM(v.stock_qty),0) > 0' : '';
  const orderBy = {
    price_asc: 'p.base_price ASC',
    price_desc: 'p.base_price DESC',
    newest: 'p.created_at DESC, p.id DESC',
    name: 'p.name ASC',
    featured: 'p.id ASC',
  }[sort] ?? 'p.id ASC';

  const rows = await db().all(`
    ${PRODUCT_SELECT}
    WHERE ${where.join(' AND ')}
    ${grouped(having)}
    ORDER BY ${orderBy}
  `, [...params]);

  const total = rows.length;
  const paged = rows.slice((page - 1) * limit, page * limit);

  // One query for every variant on this page (was N+1 under SQLite).
  const variantsByProduct = new Map();
  if (paged.length) {
    const ids = paged.map((r) => r.id);
    const placeholders = ids.map(() => '?').join(',');
    const variants = await db().all(
      `SELECT product_id, size, color, option_type, option_value, stock_qty FROM product_variants WHERE product_id IN (${placeholders})`,
      ids,
    );
    for (const v of variants) {
      if (!variantsByProduct.has(v.product_id)) variantsByProduct.set(v.product_id, []);
      variantsByProduct.get(v.product_id).push(v);
    }
  }
  return {
    items: paged.map((r) => toCard(r, variantsByProduct.get(r.id) || [])),
    meta: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
  };
}

export async function listCategories() {
  const rows = await db().all(
    "SELECT DISTINCT p.category FROM products p JOIN organizations o ON o.id = p.organization_id WHERE p.status = 'active' AND o.status = 'active' ORDER BY p.category",
    [],
  );
  return rows.map((r) => r.category);
}

export async function getProductBySlug(slug) {
  const row = await db().get(`${PRODUCT_SELECT} WHERE p.slug = ? AND p.status = 'active' AND o.status = 'active' ${grouped()}`, [slug]);
  if (!row) throw ApiError.notFound('Product not found.');

  const variants = await db().all(
    'SELECT id, size, color, option_type, option_value, sku, stock_qty, low_stock_threshold FROM product_variants WHERE product_id = ? ORDER BY id',
    [row.id],
  );

  const images = (await db().all(
    'SELECT image_url FROM product_images WHERE product_id = ? ORDER BY sort_order',
    [row.id],
  )).map((r) => r.image_url);

  // Same contract as toCard(): the sentinel 'One Size' is presentational and
  // must never leak into `sizes`, or the client would render a one-option size
  // picker for products that have no sizes at all.
  const sizes = [...new Set(variants.map(variantOption).filter((o) => o.type === 'size' && o.value !== 'One Size').map((o) => o.value))];
  const colors = [...new Set(variants.map((v) => v.color).filter((c) => c && c !== 'Default'))];
  const pickers = pickerGroups(variants);

  return {
    ...toCard(row, variants),
    description: row.description ?? (await db().get('SELECT description FROM products WHERE id = ?', [row.id])).description,
    images: images.length ? images : [row.image_url],
    sizes,
    colors,
    pickers,
    variants: variants.map((v) => ({
      id: v.id, size: v.size, color: v.color, sku: v.sku, stock: v.stock_qty,
      optionType: variantOption(v).type, optionValue: variantOption(v).value, label: variantLabel(v),
    })),
    maxQty: Math.min(10, Math.max(1, row.total_stock)),
  };
}

export async function getRelatedProducts(slug, limit = 4) {
  const base = await db().get(`
    SELECT p.id, p.organization_id, p.category
    FROM products p JOIN organizations o ON o.id = p.organization_id
    WHERE p.slug = ? AND p.status = 'active' AND o.status = 'active'
  `, [slug]);
  if (!base) throw ApiError.notFound('Product not found.');
  const rows = await db().all(`
    ${PRODUCT_SELECT}
    WHERE p.status = 'active' AND o.status = 'active' AND p.id != ?
      AND (p.organization_id = ? OR p.category = ?)
    ${grouped()}
    ORDER BY (p.organization_id = ?) DESC, p.id ASC
    LIMIT ?
  `, [base.id, base.organization_id, base.category, base.organization_id, limit]);
  const variants = await db().all(
    `SELECT product_id, size, color, option_type, option_value, stock_qty FROM product_variants
     WHERE product_id IN (${rows.map(() => '?').join(',') || 'NULL'})`,
    rows.map((r) => r.id),
  );
  const byProduct = new Map();
  for (const v of variants) {
    if (!byProduct.has(v.product_id)) byProduct.set(v.product_id, []);
    byProduct.get(v.product_id).push(v);
  }
  return rows.map((r) => toCard(r, byProduct.get(r.id) ?? []));
}

export async function getOrganizationByCode(code) {
  const row = await db().get(`
    SELECT o.id, o.code, o.name, o.description, o.category, o.accent_color AS accentColor,
           (SELECT COUNT(*) FROM users u WHERE u.organization_id = o.id) AS memberCount,
           (SELECT COUNT(*) FROM products p WHERE p.organization_id = o.id AND p.status='active') AS productCount,
           (SELECT COUNT(*) FROM orders ord WHERE ord.organization_id = o.id) AS orderCount
    FROM organizations o WHERE o.code = ? AND o.status = 'active'
  `, [code]);
  if (!row) throw ApiError.notFound('Organization not found.');
  return row;
}
