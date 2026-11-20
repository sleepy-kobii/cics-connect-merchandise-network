import { Router } from 'express';
import { asyncHandler, ok } from '../utils/http.js';
import { validate } from '../utils/validate.js';
import { requireAuth } from '../middleware/auth.js';
import * as cart from '../services/cart.service.js';

const router = Router();
router.use(requireAuth);

router.get('/', asyncHandler(async (req, res) => ok(res, await cart.getCart(req.user.id))));

router.post('/items', asyncHandler(async (req, res) => {
  // Upper bound here is only a sanity limit; the stock check in the service is
  // what produces the 409 "only N left" message the customer should see.
  const body = validate(req.body, {
    variantId: { type: 'int', required: true, min: 1 },
    quantity: { type: 'int', required: true, min: 1, max: 999 },
  });
  ok(res, await cart.addItem(req.user.id, body));
}));

router.patch('/items/:id', asyncHandler(async (req, res) => {
  const body = validate(req.body, { quantity: { type: 'int', required: true, min: 1, max: 10 } });
  ok(res, await cart.updateItem(req.user.id, Number(req.params.id), body.quantity));
}));

router.delete('/items/:id', asyncHandler(async (req, res) => {
  ok(res, await cart.removeItem(req.user.id, Number(req.params.id)));
}));

export default router;
