/**
 * Shared fixture for the notification suites.
 *
 * These scripts all need Jamie to have a known set of notifications, and they
 * used to depend on a human resetting rows in the dev database beforehand. That
 * made a failure mean "someone forgot the manual step" rather than "the product
 * is broken". Each script now provisions what it needs and puts the table back
 * the way it found it.
 */
import Database from 'better-sqlite3';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const EMAIL = 'jamie.mendoza@cics.edu.ph';

// Resolved from this file, not the working directory, so the suite behaves the
// same wherever it is invoked from.
const HERE = dirname(fileURLToPath(import.meta.url));
const DB_PATH = process.env.DB_PATH || resolve(HERE, '..', 'data', 'cics-connect.db');

function open() {
  const db = new Database(DB_PATH);
  db.pragma('busy_timeout = 5000');
  return db;
}

/** Snapshot every notification row for Jamie (used to restore afterwards). */
export function snapshot() {
  const db = open();
  try {
    const me = db.prepare('SELECT id FROM users WHERE email = ?').get(EMAIL);
    if (!me) return { userId: null, rows: [], dbPath: DB_PATH };
    const rows = db.prepare('SELECT * FROM notifications WHERE user_id = ?').all(me.id);
    return { userId: me.id, rows, dbPath: DB_PATH };
  } finally {
    db.close();
  }
}

/**
 * Replace Jamie's notifications with `count` unread rows.
 * Content is deliberately realistic — the panel wraps long text, so fixtures
 * should exercise wrapping rather than sit on one short line.
 */
export function setUnread(count = 6) {
  const db = open();
  try {
    const me = db.prepare('SELECT id FROM users WHERE email = ?').get(EMAIL);
    if (!me) throw new Error(`fixture user ${EMAIL} not found — run npm run seed`);

    db.prepare('DELETE FROM notifications WHERE user_id = ?').run(me.id);
    const insert = db.prepare(`
      INSERT INTO notifications (user_id, type, title, message, link_url, is_read, created_at)
      VALUES (?, ?, ?, ?, ?, 0, ?)
    `);
    const now = Date.now();
    for (let i = 0; i < count; i += 1) {
      insert.run(
        me.id,
        'order',
        `Order CC-10${20 + i} is ready for pickup`,
        'Your order has been prepared and is waiting at the CICS office. Bring your student ID and the reference number.',
        `/orders/CC-10${20 + i}`,
        new Date(now - i * 36e5).toISOString(),
      );
    }
    return me.id;
  } finally {
    db.close();
  }
}

/** Remove all of Jamie's notifications (empty-state tests). */
export function clearAll() {
  const db = open();
  try {
    const me = db.prepare('SELECT id FROM users WHERE email = ?').get(EMAIL);
    if (!me) throw new Error(`fixture user ${EMAIL} not found — run npm run seed`);
    db.prepare('DELETE FROM notifications WHERE user_id = ?').run(me.id);
    return me.id;
  } finally {
    db.close();
  }
}

/**
 * Put the snapshot back.
 *
 * `id` is deliberately omitted so SQLite assigns fresh keys. Reinserting the
 * captured primary keys hits the UNIQUE constraint on every row and silently
 * empties the table — which is exactly what happened the first time.
 */
export function restore(snap) {
  if (!snap?.userId) return;
  const db = open();
  try {
    // Wipe the fixture rows first, otherwise the snapshot is appended on top of
    // them and the table grows by one fixture set on every run.
    db.prepare('DELETE FROM notifications WHERE user_id = ?').run(snap.userId);
    if (!snap.rows.length) return;
    const cols = Object.keys(snap.rows[0]).filter((c) => c !== 'id');
    const stmt = db.prepare(
      `INSERT INTO notifications (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`,
    );
    for (const row of snap.rows) stmt.run(...cols.map((c) => row[c]));
  } finally {
    db.close();
  }
}
