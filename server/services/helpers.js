export function money(cents) { return Number(cents ?? 0) / 100; }

const LABELS = {
  processing: 'Processing',
  ready_for_pickup: 'Ready for Pickup',
  completed: 'Completed',
  cancelled: 'Cancelled',
};

export function statusLabelOf(status) { return LABELS[status] ?? status; }
