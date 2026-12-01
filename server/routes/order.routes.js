import { Router } from 'express';
import { asyncHandler, ok, created } from '../utils/http.js';
import { validate } from '../utils/validate.js';
import { requireAuth } from '../middleware/auth.js';
import * as orderService from '../services/order.service.js';

const router = Router();
router.use(requireAuth);

router.post('/', asyncHandler(async (req, res) => {
  const body = validate(req.body, {
    pickupLocationId: { type: 'int', required: true, min: 1 },
    contactName: { type: 'string', required: true, maxLength: 120 },
    contactEmail: { type: 'email', required: true },
    contactMobile: { type: 'string', required: true, maxLength: 24 },
    // Required by the service when the chosen location offers time slots.
    pickupDate: { type: 'string', maxLength: 10 },
    pickupTimeSlot: { type: 'string', maxLength: 11 },
  });
  created(res, await orderService.createOrder(req.user.id, body));
}));

router.get('/', asyncHandler(async (req, res) => ok(res, await orderService.listOrdersForUser(req.user.id))));

router.get('/summary', asyncHandler(async (req, res) => ok(res, await orderService.statusSummary(req.user.id))));

router.get('/:code', asyncHandler(async (req, res) => {
  const order = await orderService.getOrderByCode(req.user.id, req.params.code);
  ok(res, order);
}));

// Plain-text receipt download (kept dependency-free; PDF would need a library).
router.get('/:code/receipt', asyncHandler(async (req, res) => {
  const order = await orderService.getOrderByCode(req.user.id, req.params.code);
  const lines = [
    'CICS CONNECT — OFFICIAL RECEIPT',
    '================================',
    `Order:     ${order.orderCode}`,
    `Placed:    ${order.placedAt}`,
    `Status:    ${order.statusLabel}`,
    `Student:   ${order.contact.name}`,
    `Email:     ${order.contact.email}`,
    `Mobile:    ${order.contact.mobile}`,
    '',
    'ITEMS',
    ...order.items.map((i) => `  ${i.quantity} x ${i.name} (${i.variantLabel})  P${i.lineTotal.toFixed(2)}`),
    '',
    `Subtotal:  P${order.subtotal.toFixed(2)}`,
    `Discount:  P${order.discount.toFixed(2)}`,
    `Total:     P${order.total.toFixed(2)}`,
    '',
    `Pickup:    ${order.pickup.name}, ${order.pickup.building} ${order.pickup.room}`,
    `Hours:     ${order.pickup.openHours}`,
    ...(order.pickupDate ? [`Scheduled: ${order.pickupDate} ${order.pickupTimeSlot ?? ''}`.trim()] : []),
    ...(order.pickup.instructions ? [`Notes:     ${order.pickup.instructions}`] : []),
    '',
    'Pay at pickup — cash accepted at the counter.',
  ];
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="receipt-${order.orderCode}.txt"`);
  res.send(lines.join('\n'));
}));

export default router;
