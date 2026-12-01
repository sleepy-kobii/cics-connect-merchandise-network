import { db } from '../db/index.js';
import { ApiError } from '../utils/ApiError.js';
import { money } from './catalog.service.js';
import { variantOption, variantLabel } from './helpers.js';

/** Matches the quantity stepper limit on the product page. */
const MAX_PER_ITEM = 10;

/** Returns cart lines joined with product data plus computed totals. */
export async function getCart(userId) {
  const rows = await db().all(`
    SELECT ci.id, ci.quantity, ci.variant_id,
           v.size, v.color, v.option_type, v.option_value, v.stock_qty,
           p.id AS product_id, p.name, p.slug, p.base_price, p.image_url,
           o.code AS org_code, o.name AS org_name, o.accent_color
    FROM cart_items ci
    JOIN product_variants v ON v.id = ci.variant_id
    JOIN products p ON p.id = v.product_id
    JOIN organizations o ON o.id = p.organization_id
    WHERE ci.user_id = ?
    ORDER BY ci.added_at, ci.id
  `, [userId]);

  const items = rows.map((r) => ({
    id: r.id,
    variantId: r.variant_id,
    productId: r.product_id,
    name: r.name,
    slug: r.slug,
    size: r.size,
    color: r.color,
    optionType: variantOption(r).type,
    optionValue: variantOption(r).value,
    variantLabel: variantLabel(r),
    unitPrice: money(r.base_price),
    quantity: r.quantity,
    lineTotal: money(r.base_price * r.quantity),
    imageUrl: r.image_url,
    stock: r.stock_qty,
    organization: { code: r.org_code, name: r.org_name, accentColor: r.accent_color },
  }));

  const subtotal = items.reduce((sum, i) => sum + i.unitPrice * i.quantity, 0);
  return {
    items,
    itemCount: items.reduce((n, i) => n + i.quantity, 0),
    subtotal,
    discount: 0,
    deliveryFee: 0,
    total: subtotal,
  };
}

/**
 * Adds one line to the cart.
 *
 * Everything the customer could have lied about is re-derived here: the variant
 * must exist, belong to an active product, and have the stock to cover the
 * combined quantity (the existing line plus this request). Prices are never
 * accepted from the client — the cart totals come from `products.base_price`.
 *
 * The read and the write share a transaction so two concurrent adds for the
 * same variant cannot both pass the stock check and oversell it.
 */
export async function addItem(userId, { variantId, quantity }) {
  const result = await db().tx(async (t) => {
    // Re-read the variant inside the transaction: stock may have moved since
    // the customer opened the selection modal.
    const variant = await t.get(`
      SELECT v.id, v.stock_qty, v.size, v.color, p.name, p.status
      FROM product_variants v
      JOIN products p ON p.id = v.product_id
      WHERE v.id = ?
    `, [variantId]);

    if (!variant) throw ApiError.notFound('Product variant not found.');
    if (variant.status !== 'active') throw ApiError.conflict('That product is no longer available.');
    if (variant.stock_qty <= 0) throw ApiError.conflict('That item is out of stock.');

    const existing = await t.get(
      'SELECT id, quantity FROM cart_items WHERE user_id = ? AND variant_id = ?',
      [userId, variantId],
    );

    // The cap is per line: the combined quantity, not just this request.
    const requested = Number(quantity);
    const nextQty = (existing?.quantity ?? 0) + requested;
    const limit = Math.max(1, Math.min(variant.stock_qty, MAX_PER_ITEM));

    if (nextQty > limit) {
      // Say which limit was hit, because they have different remedies.
      throw ApiError.conflict(
        limit < MAX_PER_ITEM
          ? `Only ${limit} of this item left in stock.`
          : `You can order at most ${MAX_PER_ITEM} of this item per order.`,
        { available: limit, alreadyInCart: existing?.quantity ?? 0 },
      );
    }

    if (existing) {
      await t.run('UPDATE cart_items SET quantity = ? WHERE id = ?', [nextQty, existing.id]);
    } else {
      await t.run('INSERT INTO cart_items (user_id, variant_id, quantity) VALUES (?,?,?)',
        [userId, variantId, requested]);
    }

    return { name: variant.name, size: variant.size, color: variant.color, quantity: requested };
  });

  return { ...(await getCart(userId)), added: result };
}

export async function updateItem(userId, itemId, quantity) {
  const item = await db().get(`
    SELECT ci.id, v.stock_qty FROM cart_items ci
    JOIN product_variants v ON v.id = ci.variant_id
    WHERE ci.id = ? AND ci.user_id = ?
  `, [itemId, userId]);
  if (!item) throw ApiError.notFound('Cart item not found.');
  if (quantity > item.stock_qty) throw ApiError.conflict(`Only ${item.stock_qty} left in stock.`);

  await db().run('UPDATE cart_items SET quantity = ? WHERE id = ?', [quantity, itemId]);
  return getCart(userId);
}

export async function removeItem(userId, itemId) {
  const result = await db().run('DELETE FROM cart_items WHERE id = ? AND user_id = ?', [itemId, userId]);
  if (result.changes === 0) throw ApiError.notFound('Cart item not found.');
  return getCart(userId);
}

export async function clearCart(userId) {
  await db().run('DELETE FROM cart_items WHERE user_id = ?', [userId]);
}
