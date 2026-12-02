import { db } from '../db/index.js';
import { ApiError } from '../utils/ApiError.js';
import { money } from './catalog.service.js';
import { statusLabelOf } from './helpers.js';
import { shapeLocation, resolveSchedule } from './pickup.service.js';
import { variantLabel } from './helpers.js';

/** Display label for a stored order status (shared map in helpers.js). */
export function statusLabel(status) { return statusLabelOf(status); }

/** Current UTC timestamp in the dialect-neutral text format used by the schema. */
function nowText() {
  return new Date().toISOString().slice(0, 19).replace('T', ' ');
}

/** Human-readable note attached to each status transition in the timeline. */
const STATUS_NOTES = {
  processing: 'Order placed — pending preparation by the student organization.',
  ready_for_pickup: 'Ready for pickup. Bring your student ID.',
  completed: 'Collected at the pickup counter.',
  cancelled: 'Order cancelled.',
};

function mapOrder(row, items, history, pickup, org) {
  return {
    id: row.id,
    orderCode: row.order_code,
    status: row.status,
    statusLabel: statusLabel(row.status),
    subtotal: money(row.subtotal),
    discount: money(row.discount),
    deliveryFee: money(row.delivery_fee),
    total: money(row.total),
    placedAt: row.placed_at,
    completedAt: row.completed_at,
    contact: { name: row.contact_name, email: row.contact_email, mobile: row.contact_mobile },
    organization: org ? { code: org.code, name: org.name, accentColor: org.accent_color } : null,
    pickup: pickup ? {
      id: pickup.id, name: pickup.name, building: pickup.building, room: pickup.room, openHours: pickup.open_hours,
      instructions: pickup.instructions ?? '',
    } : null,
    pickupDate: row.pickup_date ?? null,
    pickupTimeSlot: row.pickup_time_slot ?? null,
    items,
    history,
  };
}

async function loadItems(orderId) {
  return (await db().all(`
    SELECT oi.id, oi.product_name, oi.variant_label, oi.unit_price, oi.quantity, oi.line_total,
           p.slug, p.image_url
    FROM order_items oi
    LEFT JOIN product_variants v ON v.id = oi.variant_id
    LEFT JOIN products p ON p.id = v.product_id
    WHERE oi.order_id = ? ORDER BY oi.id
  `, [orderId])).map((r) => ({
    id: r.id,
    name: r.product_name,
    variantLabel: r.variant_label,
    unitPrice: money(r.unit_price),
    quantity: r.quantity,
    lineTotal: money(r.line_total),
    slug: r.slug,
    imageUrl: r.image_url,
  }));
}

async function loadHistory(orderId) {
  const rows = await db().all('SELECT status, note, created_at FROM order_status_history WHERE order_id = ? ORDER BY id', [orderId]);
  return rows.map((h) => ({ status: h.status, label: statusLabel(h.status), note: h.note, at: h.created_at }));
}

/**
 * Creates an order from the user's cart.
 *
 * Every price is read from the database inside the transaction — the client
 * never sends prices. Stock is re-checked and decremented atomically so two
 * concurrent checkouts cannot oversell the same variant.
 */
// A code clash resolves on the first retry in practice; the bound exists so a
// genuinely broken sequence fails loudly instead of spinning forever.
const ORDER_CODE_RETRIES = 5;

export async function createOrder(userId, { pickupLocationId, contactName, contactEmail, contactMobile, pickupDate = null, pickupTimeSlot = null }) {
  // Order codes come from `MAX(code) + 1`, which is not atomic. Two checkouts
  // running at the same instant read the same maximum and race for the same
  // code; `orders.order_code` is unique, so the loser's transaction aborts.
  // SQLite hid this because it serialises writers, PostgreSQL does not.
  //
  // The retry has to wrap the whole transaction, not sit inside it: once a
  // statement fails in PostgreSQL the transaction is aborted and every further
  // statement errors with "current transaction is aborted". Each attempt
  // therefore opens a fresh transaction and re-reads the maximum, so the second
  // attempt sees the code the winner just took.
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await createOrderOnce(userId, { pickupLocationId, contactName, contactEmail, contactMobile, pickupDate, pickupTimeSlot });
    } catch (err) {
      const codeClash = err?.code === '23505' || err?.code === 'SQLITE_CONSTRAINT_UNIQUE';
      if (!codeClash || attempt >= ORDER_CODE_RETRIES) throw err;
    }
  }
}

/**
 * Order codes come from `MAX(code) + 1`. Must run on the transaction handle so
 * that a second order created in the same transaction sees the first one.
 */
async function nextOrderCode(t) {
  const row = await t.get("SELECT order_code FROM orders WHERE order_code LIKE 'CC-%' ORDER BY CAST(SUBSTR(order_code,4) AS INTEGER) DESC LIMIT 1", []);
  const next = row ? Number(row.order_code.slice(3)) + 1 : 1001;
  return `CC-${next}`;
}

async function createOrderOnce(userId, { pickupLocationId, contactName, contactEmail, contactMobile, pickupDate, pickupTimeSlot }) {
  const orderIds = await db().tx(async (t) => {
    const userIdRow = await t.get('SELECT id, role FROM users WHERE id = ?', [userId]);
    if (!userIdRow) throw ApiError.notFound('User not found.');

    const cartRows = await t.all(`
      SELECT ci.id AS cart_item_id, ci.quantity, v.id AS variant_id, v.stock_qty, v.size, v.color, v.option_type, v.option_value,
             p.id AS product_id, p.name, p.base_price, p.organization_id, p.status
      FROM cart_items ci
      JOIN product_variants v ON v.id = ci.variant_id
      JOIN products p ON p.id = v.product_id
      WHERE ci.user_id = ?
    `, [userId]);

    if (cartRows.length === 0) throw ApiError.badRequest('Your cart is empty.');

    const pickupRow = await t.get("SELECT * FROM pickup_locations WHERE id = ? AND status = 'active'", [pickupLocationId]);
    if (!pickupRow) throw ApiError.unprocessable('Select a valid pickup location.', { pickupLocationId: 'Required.' });
    const pickup = shapeLocation(pickupRow);

    // Pickup schedule: required when the location offers time slots, validated
    // against the location's lead time, booking window, slot list and capacity
    // (counted on this transaction's connection). Null when not scheduled.
    const schedule = await resolveSchedule(pickup, { pickupDate, pickupTimeSlot }, t);

    // Validate every line BEFORE writing anything, so an invalid line leaves no
    // partial orders behind (the transaction would roll back anyway; this keeps
    // the error message first and the work minimal).
    for (const line of cartRows) {
      if (line.status !== 'active') throw ApiError.conflict(`${line.name} is no longer available.`);
      if (line.quantity > line.stock_qty) throw ApiError.conflict(`Only ${line.stock_qty} of ${line.name} left in stock.`);
    }

    // A cart may span several organizations (the checkout page recommends items
    // from each). An order belongs to exactly one organization — that is what
    // keeps organization-scoped admins to their own orders — so the cart is
    // split into ONE ORDER PER ORGANIZATION. All of them are created inside this
    // single transaction: either every order is placed, stock deducted and the
    // cart cleared, or none of it happens.
    const linesByOrg = new Map();
    for (const line of cartRows) {
      if (!linesByOrg.has(line.organization_id)) linesByOrg.set(line.organization_id, []);
      linesByOrg.get(line.organization_id).push(line);
    }

    const INSERT_ORDER = `
      INSERT INTO orders (order_code, user_id, organization_id, pickup_location_id, pickup_date, pickup_time_slot, status,
                          subtotal, discount, delivery_fee, total, contact_name, contact_email, contact_mobile)
      VALUES (?,?,?,?,?,?,'processing',?,0,0,?,?,?,?)
    `;
    const INSERT_ITEM = `
      INSERT INTO order_items (order_id, variant_id, product_name, variant_label, unit_price, quantity, line_total)
      VALUES (?,?,?,?,?,?,?)
    `;
    const DECREMENT = 'UPDATE product_variants SET stock_qty = stock_qty - ? WHERE id = ? AND stock_qty >= ?';

    const createdIds = [];
    for (const [orgId, lines] of [...linesByOrg.entries()].sort((a, b) => a[0] - b[0])) {
      const subtotal = lines.reduce((sum, line) => sum + line.base_price * line.quantity, 0);
      const orderCode = await nextOrderCode(t);
      const info = await t.run(INSERT_ORDER,
        [orderCode, userId, orgId, pickup.id, schedule.pickupDate, schedule.pickupTimeSlot,
          subtotal, subtotal, contactName, contactEmail, contactMobile]);
      const orderId = Number(info.lastInsertRowid);

      for (const line of lines) {
        await t.run(INSERT_ITEM, [orderId, line.variant_id, line.name, variantLabel(line),
          line.base_price, line.quantity, line.base_price * line.quantity]);
        const res = await t.run(DECREMENT, [line.quantity, line.variant_id, line.quantity]);
        // Defensive: if another transaction won the race, roll everything back.
        if (res.changes === 0) throw ApiError.conflict(`Stock for ${line.name} changed. Please review your cart.`);
      }

      await t.run('INSERT INTO order_status_history (order_id, status, note, changed_by) VALUES (?,?,?,?)',
        [orderId, 'processing', STATUS_NOTES.processing, userId]);
      await t.run(`INSERT INTO notifications (user_id, type, title, message, link_url) VALUES (?,?,?,?,?)`,
        [userId, 'order', `Order ${orderCode} placed`, 'Your order is pending preparation by the organization.', `/orders/${orderCode}`]);
      createdIds.push(orderId);
    }

    // Only after every order succeeded is the cart emptied.
    await t.run('DELETE FROM cart_items WHERE user_id = ?', [userId]);
    return createdIds;
  });

  const orders = [];
  for (const id of orderIds) orders.push(await getOrderForUser(userId, id));
  // Response stays backward compatible: the first (lowest organization id)
  // order's fields sit at the top level exactly as before, and the full set is
  // reported alongside for multi-organization checkouts.
  const [primary] = orders;
  return {
    ...primary,
    orderCount: orders.length,
    orderCodes: orders.map((o) => o.orderCode),
    orders: orders.map((o) => ({ orderCode: o.orderCode, organization: o.organization, total: o.total, statusLabel: o.statusLabel })),
  };
}

async function findOrderRow(orderId) {
  return await db().get(`
    SELECT o.*, o2.code AS org_code, o2.name AS org_name, o2.accent_color,
           pl.name AS pickup_name, pl.building, pl.room, pl.open_hours, pl.instructions AS pickup_instructions
    FROM orders o
    JOIN organizations o2 ON o2.id = o.organization_id
    JOIN pickup_locations pl ON pl.id = o.pickup_location_id
    WHERE o.id = ?
  `, [orderId]);
}

function pickupOf(row) {
  return { id: row.pickup_location_id, name: row.pickup_name, building: row.building, room: row.room, open_hours: row.open_hours, instructions: row.pickup_instructions ?? '' };
}

async function shape(row) {
  return mapOrder(
    row,
    await loadItems(row.id),
    await loadHistory(row.id),
    pickupOf(row),
    { code: row.org_code, name: row.org_name, accent_color: row.accent_color },
  );
}

async function getOrderForUser(userId, orderId) {
  const row = await findOrderRow(orderId);
  if (!row || row.user_id !== userId) throw ApiError.notFound('Order not found.');
  return await shape(row);
}

export async function getOrderByCode(userId, orderCode) {
  const row = await db().get('SELECT id FROM orders WHERE order_code = ?', [orderCode]);
  if (!row) throw ApiError.notFound('Order not found.');
  return getOrderForUser(userId, row.id);
}

export async function listOrdersForUser(userId) {
  const rows = await db().all(`
    SELECT o.*, o2.code AS org_code, o2.name AS org_name, o2.accent_color,
           pl.name AS pickup_name, pl.building, pl.room, pl.open_hours, pl.instructions AS pickup_instructions,
           (SELECT COUNT(*) FROM order_items oi WHERE oi.order_id = o.id) AS item_count
    FROM orders o
    JOIN organizations o2 ON o2.id = o.organization_id
    JOIN pickup_locations pl ON pl.id = o.pickup_location_id
    WHERE o.user_id = ? ORDER BY o.placed_at DESC, o.id DESC
  `, [userId]);
  const shaped = [];
  for (const r of rows) shaped.push({ ...(await shape(r)), itemCount: r.item_count });
  return shaped;
}

export async function statusSummary(userId) {
  const rows = await db().all('SELECT status, COUNT(*) AS n FROM orders WHERE user_id = ? GROUP BY status', [userId]);
  const out = { processing: 0, ready_for_pickup: 0, completed: 0, cancelled: 0 };
  for (const r of rows) out[r.status] = r.n;
  return out;
}

/** Student home payload: greeting data, active order, and summary counts. */
export async function getStudentHome(userId) {
  const user = await db().get('SELECT first_name, last_name FROM users WHERE id = ?', [userId]);
  const active = await db().get(`
    SELECT o.id, o.order_code, o.status, o.placed_at, o.total, o2.code AS org_code
    FROM orders o JOIN organizations o2 ON o2.id = o.organization_id
    WHERE o.user_id = ? AND o.status IN ('processing','ready_for_pickup')
    ORDER BY o.placed_at DESC LIMIT 1
  `, [userId]);
  return {
    firstName: user?.first_name ?? 'Student',
    activeOrder: active ? {
      id: active.id, orderCode: active.order_code, status: active.status,
      statusLabel: statusLabel(active.status), placedAt: active.placed_at,
      total: money(active.total), organizationCode: active.org_code,
    } : null,
    summary: await statusSummary(userId),
  };
}

/**
 * Admin status progression. Enforces a legal state machine instead of
 * accepting any status the client sends.
 */
const ALLOWED_TRANSITIONS = {
  processing: ['ready_for_pickup', 'cancelled'],
  ready_for_pickup: ['completed', 'cancelled'],
  completed: [],
  cancelled: [],
};

export async function updateOrderStatus(orderId, newStatus, actorId) {
  // Row is locked with FOR UPDATE so two staff members cannot both advance
  // (or cancel and complete) the same order concurrently.
  await db().tx(async (t) => {
    // FOR UPDATE is Postgres-only; SQLite serialises writers itself, so the
    // lock clause is simply omitted on that driver.
    const lock = db().driver === 'postgres' ? ' FOR UPDATE' : '';
    const row = await t.get(`SELECT * FROM orders WHERE id = ?${lock}`, [orderId]);
    if (!row) throw ApiError.notFound('Order not found.');
    if (!ALLOWED_TRANSITIONS[row.status]?.includes(newStatus)) {
      throw ApiError.conflict(`Cannot move an order from "${statusLabel(row.status)}" to "${statusLabel(newStatus)}".`);
    }

    await t.run('UPDATE orders SET status = ?, completed_at = ? WHERE id = ?',
      [newStatus, newStatus === 'completed' ? nowText() : row.completed_at, orderId]);
    await t.run('INSERT INTO order_status_history (order_id, status, note, changed_by) VALUES (?,?,?,?)',
      [orderId, newStatus, STATUS_NOTES[newStatus], actorId]);

    if (newStatus === 'cancelled') {
      // Returning stock keeps inventory accurate when an order is voided.
      const items = await t.all('SELECT variant_id, quantity FROM order_items WHERE order_id = ?', [orderId]);
      const RESTORE = 'UPDATE product_variants SET stock_qty = stock_qty + ? WHERE id = ?';
      for (const it of items) if (it.variant_id) await t.run(RESTORE, [it.quantity, it.variant_id]);
    }

    await t.run('INSERT INTO notifications (user_id, type, title, message, link_url) VALUES (?,?,?,?,?)',
      [row.user_id, 'order', `Order ${row.order_code} is ${statusLabel(newStatus).toLowerCase()}`, STATUS_NOTES[newStatus], `/orders/${row.order_code}`]);
  });
  return getOrderById(orderId);
}

export async function getOrderById(orderId) {
  const row = await findOrderRow(orderId);
  if (!row) throw ApiError.notFound('Order not found.');
  return await shape(row);
}
