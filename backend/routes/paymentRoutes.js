import { Router } from 'express';
import { payWithUpi } from '../controllers/paymentController.js';
import { authenticate } from '../middleware/authMiddleware.js';
import { requireCustomer } from '../middleware/roleMiddleware.js';
import { rules, validateBody } from '../middleware/validate.js';

const router = Router();
router.use(authenticate, requireCustomer);

router.post('/upi', validateBody({
  bookingId: rules.positiveInt,
  upiPin: rules.upiPin,
}), payWithUpi);

export default router;
