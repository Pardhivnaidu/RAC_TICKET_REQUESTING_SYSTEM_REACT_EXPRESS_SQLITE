import { Router } from 'express';
import { getMyRacRequests, getRequest, requestRac, respond } from '../controllers/racController.js';
import { authenticate } from '../middleware/authMiddleware.js';
import { requireCustomer } from '../middleware/roleMiddleware.js';
import { rules, validateBody, validatePositiveId } from '../middleware/validate.js';

const router = Router();
router.use(authenticate, requireCustomer);

router.get('/requests', getMyRacRequests);
router.post('/requests', validateBody({ bookingId: rules.positiveInt }), requestRac);
router.get('/requests/:id', validatePositiveId(), getRequest);
router.post('/requests/:id/respond', validatePositiveId(), validateBody({
  action: (v) => v === 'ACCEPT' || v === 'REJECT',
}), respond);

export default router;
