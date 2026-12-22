import { Router } from 'express';
import {
  getTotalSeats,
  getTrainAvailability,
  getTrainDetails,
  getWaitingListCount,
  searchTrains,
} from '../controllers/trainController.js';
import { authenticate } from '../middleware/authMiddleware.js';
import { validatePositiveId } from '../middleware/validate.js';

const router = Router();
router.use(authenticate);

// Read-only, cache-aside endpoints (Redis -> SQLite fallback). Never used for booking confirmation.
router.get('/', searchTrains);
router.get('/:id', validatePositiveId(), getTrainDetails);
router.get('/:id/availability', validatePositiveId(), getTrainAvailability);
router.get('/:id/waiting-list-count', validatePositiveId(), getWaitingListCount);
router.get('/:id/total-seats', validatePositiveId(), getTotalSeats);

export default router;
