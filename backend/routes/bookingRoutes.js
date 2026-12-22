import { Router } from 'express';
import {
  bookTicket,
  cancel,
  getBooking,
  getBookingTransactions,
  getMyBookings,
} from '../controllers/bookingController.js';
import { authenticate } from '../middleware/authMiddleware.js';
import { requireCustomer } from '../middleware/roleMiddleware.js';
import { rules, validateBody, validatePositiveId } from '../middleware/validate.js';

const router = Router();
router.use(authenticate);

router.post('/', requireCustomer, validateBody({
  trainId: rules.positiveInt,
}), bookTicket);

router.get('/', getMyBookings);
router.get('/:id', validatePositiveId(), getBooking);
router.get('/:id/saga', validatePositiveId(), getBookingTransactions);
router.post('/:id/cancel', validatePositiveId(), cancel);

export default router;
