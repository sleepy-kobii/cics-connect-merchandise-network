/**
 * Pickup locations and pickup scheduling.
 *
 * A location may optionally offer time-slot booking. When it does
 * (`time_slots` holds a JSON array of "HH:MM-HH:MM"), a checkout must choose a
 * date between `today + lead_days` and `today + max_advance_days` and one of
 * the configured slots, subject to `slot_capacity` active orders per slot
 * (0 = unlimited). All of this is enforced HERE, at checkout — the client only
 * presents the choices.
 *
 * Dates are plain 'YYYY-MM-DD' calendar dates in the campus time zone
 * (Asia/Manila), independent of the server's UTC timestamps.
 */
import { db } from '../db/index.js';
import { ApiError } from '../utils/ApiError.js';

export const CAMPUS_TIMEZONE = 'Asia/Manila';
const SLOT_RE = /^([01]\d|2[0-3]):[0-5]\d-([01]\d|2[0-3]):[0-5]\d$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Today's calendar date on campus, as 'YYYY-MM-DD'. */
export function todayOnCampus(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: CAMPUS_TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(now);
}

export function addDays(dateText, days) {
  const d = new Date(`${dateText}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function isValidDate(dateText) {
  if (!DATE_RE.test(dateText ?? '')) return false;
  const parsed = new Date(`${dateText}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === dateText;
}

/** Parses and validates a list of "HH:MM-HH:MM" slots; returns the normalised list. */
export function normalizeTimeSlots(input) {
  let list = input;
  if (typeof list === 'string') list = list.split(/[\n,;]+/);
  if (!Array.isArray(list)) throw ApiError.unprocessable('Time slots must be a list.', { timeSlots: 'Use one HH:MM-HH:MM range per line.' });
  const slots = [];
  for (const raw of list) {
    const slot = String(raw ?? '').trim();
    if (!slot) continue;
    const match = SLOT_RE.exec(slot);
    if (!match) throw ApiError.unprocessable(`"${slot}" is not a valid time slot.`, { timeSlots: 'Use the 24-hour format HH:MM-HH:MM, e.g. 09:00-10:00.' });
    if (match[1] >= match[2]) throw ApiError.unprocessable(`"${slot}" must end after it starts.`, { timeSlots: 'The end time must be later than the start time.' });
    if (slots.includes(slot)) throw ApiError.unprocessable(`"${slot}" is listed twice.`, { timeSlots: 'Remove the duplicate slot.' });
    slots.push(slot);
  }
  slots.sort();
  return slots;
}

export function shapeLocation(row) {
  let timeSlots = null;
  if (row.time_slots) {
    try { timeSlots = JSON.parse(row.time_slots); } catch { timeSlots = null; }
  }
  return {
    id: row.id,
    name: row.name,
    building: row.building,
    room: row.room,
    openHours: row.open_hours,
    instructions: row.instructions ?? '',
    status: row.status,
    timeSlots: Array.isArray(timeSlots) ? timeSlots : null,
    schedulingEnabled: Array.isArray(timeSlots) && timeSlots.length > 0,
    leadDays: Number(row.lead_days ?? 0),
    maxAdvanceDays: Number(row.max_advance_days ?? 14),
    slotCapacity: Number(row.slot_capacity ?? 0),
    orderCount: row.order_count !== undefined ? Number(row.order_count) : undefined,
  };
}

const shape = shapeLocation;

const SELECT_ALL = `
  SELECT pl.*, (SELECT COUNT(*) FROM orders o WHERE o.pickup_location_id = pl.id) AS order_count
  FROM pickup_locations pl
`;

/** Public: active locations only, in display order. */
export async function listActiveLocations() {
  const rows = await db().all(`${SELECT_ALL} WHERE pl.status = 'active' ORDER BY pl.id`, []);
  return rows.map(shape);
}

/** Admin: every location, including inactive ones. */
export async function listAllLocations() {
  const rows = await db().all(`${SELECT_ALL} ORDER BY pl.id`, []);
  return rows.map(shape);
}

export async function getLocation(id) {
  const row = await db().get(`${SELECT_ALL} WHERE pl.id = ?`, [id]);
  if (!row) throw ApiError.notFound('Pickup location not found.');
  return shape(row);
}

/**
 * Which dates/slots a student may choose for a location right now.
 * Public, read-only; checkout re-validates everything.
 */
export async function getAvailability(locationId, date = null) {
  const location = await getLocation(locationId);
  if (location.status !== 'active') throw ApiError.notFound('Pickup location not found.');
  const today = todayOnCampus();
  const base = {
    locationId: location.id,
    schedulingEnabled: location.schedulingEnabled,
    minDate: addDays(today, location.leadDays),
    maxDate: addDays(today, location.maxAdvanceDays),
    timeSlots: location.timeSlots ?? [],
    slotCapacity: location.slotCapacity,
  };
  if (!location.schedulingEnabled || !date) return base;

  if (!isValidDate(date)) throw ApiError.unprocessable('Enter a valid pickup date.', { pickupDate: 'Use YYYY-MM-DD.' });
  const booked = await bookedCount(location.id, date);
  const slots = (location.timeSlots ?? []).map((slot) => {
    const used = booked[slot] ?? 0;
    const remaining = location.slotCapacity > 0 ? Math.max(0, location.slotCapacity - used) : null;
    return { slot, used, remaining, available: remaining === null || remaining > 0 };
  });
  return { ...base, date, slots };
}

/**
 * Active (non-cancelled) orders already booked per slot on a date. `handle`
 * lets the checkout transaction count on its own connection so that a second
 * order created in the same transaction is included.
 */
async function bookedCount(locationId, date, handle = db()) {
  const rows = await handle.all(
    `SELECT pickup_time_slot AS slot, COUNT(*) AS n FROM orders
     WHERE pickup_location_id = ? AND pickup_date = ? AND pickup_time_slot IS NOT NULL AND status != 'cancelled'
     GROUP BY pickup_time_slot`,
    [locationId, date],
  );
  const out = {};
  for (const r of rows) out[r.slot] = Number(r.n);
  return out;
}

/**
 * Validates the requested schedule against a location and returns the values to
 * store on the order ({ pickupDate, pickupTimeSlot }). Throws a 422/409 with a
 * field-level message the checkout form can show.
 */
export async function resolveSchedule(location, { pickupDate, pickupTimeSlot }, handle = db()) {
  if (!location.schedulingEnabled) return { pickupDate: null, pickupTimeSlot: null };

  const fields = {};
  if (!pickupDate) fields.pickupDate = 'Choose a pickup date.';
  if (!pickupTimeSlot) fields.pickupTimeSlot = 'Choose a pickup time slot.';
  if (Object.keys(fields).length) {
    throw ApiError.unprocessable('This pickup location requires a date and time slot.', fields);
  }
  if (!isValidDate(pickupDate)) throw ApiError.unprocessable('Enter a valid pickup date.', { pickupDate: 'Use YYYY-MM-DD.' });

  const today = todayOnCampus();
  const minDate = addDays(today, location.leadDays);
  const maxDate = addDays(today, location.maxAdvanceDays);
  if (pickupDate < minDate) {
    throw ApiError.unprocessable(`Pickup can be booked from ${minDate} onwards for this location.`, { pickupDate: `Earliest date is ${minDate}.` });
  }
  if (pickupDate > maxDate) {
    throw ApiError.unprocessable(`Pickup can be booked up to ${maxDate} for this location.`, { pickupDate: `Latest date is ${maxDate}.` });
  }
  if (!(location.timeSlots ?? []).includes(pickupTimeSlot)) {
    throw ApiError.unprocessable('That time slot is not offered at this location.', { pickupTimeSlot: 'Choose one of the listed slots.' });
  }
  if (location.slotCapacity > 0) {
    const booked = await bookedCount(location.id, pickupDate, handle);
    if ((booked[pickupTimeSlot] ?? 0) >= location.slotCapacity) {
      throw ApiError.conflict('That time slot is fully booked. Please choose another slot or date.', { pickupTimeSlot: 'Fully booked.' });
    }
  }
  return { pickupDate, pickupTimeSlot };
}

/* ------------------------------------------------------------------- admin */

function toRowFields(payload) {
  const slots = payload.timeSlots?.length ? JSON.stringify(payload.timeSlots) : null;
  // Optional text columns are NOT NULL DEFAULT '' in the schema; a create or
  // partial update may omit them, so never bind undefined.
  const text = (v) => (v === undefined || v === null ? '' : String(v));
  return {
    name: payload.name,
    building: text(payload.building), room: text(payload.room), openHours: text(payload.openHours), instructions: text(payload.instructions),
    time_slots: slots,
    lead_days: Number(payload.leadDays ?? 0),
    max_advance_days: Number(payload.maxAdvanceDays ?? 14),
    slot_capacity: Number(payload.slotCapacity ?? 0),
  };
}

export async function createLocation(payload) {
  const f = toRowFields(payload);
  const info = await db().run(
    `INSERT INTO pickup_locations (name, building, room, open_hours, instructions, time_slots, lead_days, max_advance_days, slot_capacity, status)
     VALUES (?,?,?,?,?,?,?,?,?,?)`,
    [f.name, f.building, f.room, f.openHours, f.instructions, f.time_slots, f.lead_days, f.max_advance_days, f.slot_capacity, payload.status],
  );
  return getLocation(info.lastInsertRowid);
}

export async function updateLocation(id, payload) {
  await getLocation(id); // 404 before any write
  const f = toRowFields(payload);
  await db().run(
    `UPDATE pickup_locations SET name = ?, building = ?, room = ?, open_hours = ?, instructions = ?, time_slots = ?,
                            lead_days = ?, max_advance_days = ?, slot_capacity = ?, status = ?
     WHERE id = ?`,
    [f.name, f.building, f.room, f.openHours, f.instructions, f.time_slots, f.lead_days, f.max_advance_days, f.slot_capacity, payload.status, id],
  );
  return getLocation(id);
}

/**
 * Locations are never deleted: orders reference them and must keep their
 * pickup details. Deactivating hides a location from checkout instead.
 */
export async function setLocationStatus(id, status) {
  await getLocation(id);
  await db().run('UPDATE pickup_locations SET status = ? WHERE id = ?', [status, id]);
  return getLocation(id);
}
