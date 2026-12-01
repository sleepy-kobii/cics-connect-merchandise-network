export function money(cents) { return Number(cents ?? 0) / 100; }

/*
 * Display labels — the single source of truth for wording. Stored values are
 * never changed: `processing` is shown as "Pending" and `completed` as
 * "Collected" to match the pickup workflow (Pending → Ready for Pickup →
 * Collected). The client keeps an identical copy in client/js/labels.js.
 */
const LABELS = {
  processing: 'Pending',
  ready_for_pickup: 'Ready for Pickup',
  completed: 'Collected',
  cancelled: 'Cancelled',
};

export function statusLabelOf(status) { return LABELS[status] ?? status; }

const PRODUCT_LABELS = { active: 'Available', archived: 'Not Available' };

export function productStatusLabelOf(status) { return PRODUCT_LABELS[status] ?? status; }
