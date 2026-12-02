/*
 * Display labels for stored status values.
 *
 * The database values are unchanged — products.status is still active|archived
 * and orders.status is still processing|ready_for_pickup|completed|cancelled —
 * only what users read changes. Both the server (server/services/helpers.js)
 * and this module use the same wording; order badges arrive pre-labelled from
 * the API, product labels are mapped here because the admin table already has
 * the raw status.
 */
export const PRODUCT_STATUS_LABEL = { active: 'Available', archived: 'Not Available' };
export const productStatusLabel = (status) => PRODUCT_STATUS_LABEL[status] ?? status;

export const ORDER_STATUS_LABEL = {
  processing: 'Pending',
  ready_for_pickup: 'Ready for Pickup',
  completed: 'Collected',
  cancelled: 'Cancelled',
};
export const orderStatusLabel = (status) => ORDER_STATUS_LABEL[status] ?? status;
