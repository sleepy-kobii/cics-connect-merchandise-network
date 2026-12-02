import { db } from '../db/index.js';

/**
 * Audit trail for administrative actions.
 *
 * `activity_logs` existed in the schema but was never written to. Every
 * state-changing admin operation now records one row here. Logging must never
 * break the action it describes: a failure to write the log is reported on the
 * server console and swallowed.
 *
 * `action` is a stable verb such as `product.create`, `order.status`,
 * `incident.resolve`; `entity` the table/name of the thing touched;
 * `meta` a small JSON-serialisable object with the fields that changed (never
 * passwords, tokens or secrets).
 */
export async function logActivity(actor, action, entity, entityId = null, meta = {}) {
  try {
    const actorId = typeof actor === 'object' ? actor?.id ?? null : actor ?? null;
    let metaJson = '{}';
    try { metaJson = JSON.stringify(meta ?? {}); } catch { metaJson = '{}'; }
    await db().run(
      'INSERT INTO activity_logs (user_id, action, entity, entity_id, meta_json) VALUES (?,?,?,?,?)',
      [actorId, String(action).slice(0, 60), String(entity).slice(0, 60), entityId ?? null, metaJson],
    );
  } catch (err) {
    console.error('[activity] could not write activity log:', err.message);
  }
}

/** Newest first, with the actor's name when the account still exists. */
export async function listActivity({ page = 1, limit = 30, action = null, entityId = null } = {}) {
  const where = [];
  const params = [];
  if (action) { where.push('a.action = ?'); params.push(action); }
  if (entityId) { where.push('a.entity_id = ?'); params.push(entityId); }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const total = (await db().get(`SELECT COUNT(*) AS n FROM activity_logs a ${clause}`, [...params])).n;
  const rows = await db().all(`
    SELECT a.id, a.user_id, a.action, a.entity, a.entity_id, a.meta_json, a.created_at,
           u.first_name, u.last_name, u.email
    FROM activity_logs a
    LEFT JOIN users u ON u.id = a.user_id
    ${clause}
    ORDER BY a.id DESC LIMIT ? OFFSET ?
  `, [...params, limit, (page - 1) * limit]);
  return {
    items: rows.map((r) => ({
      id: r.id,
      action: r.action,
      entity: r.entity,
      entityId: r.entity_id,
      actor: r.first_name ? `${r.first_name} ${r.last_name}` : null,
      actorEmail: r.email ?? null,
      meta: safeParse(r.meta_json),
      createdAt: r.created_at,
    })),
    meta: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
  };
}

function safeParse(text) {
  try { return JSON.parse(text ?? '{}'); } catch { return {}; }
}
