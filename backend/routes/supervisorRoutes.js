import { Router } from 'express';
import {
  createTrain,
  endRacPairRoute,
  getAllBookings,
  getAllTrains,
  getAuditTrail,
  getBookingDetails,
  getPayments,
  getRacMonitoring,
  getSeats,
  getTransactions,
  getUserDetails,
  getUsers,
  getWaitingLists,
  overview,
  recoverTransaction,
  resolveRacRequest,
  setTrainCapacity,
  setTrainStatus,
  setUserStatus,
  supportUser,
  supervisorCancelBooking,
  sweepTransactions,
  updateSeat,
  updateTrain,
} from '../controllers/supervisorController.js';
import { authenticate } from '../middleware/authMiddleware.js';
import { requireSupervisor } from '../middleware/roleMiddleware.js';
import { validatePositiveId } from '../middleware/validate.js';

const router = Router();
router.use(authenticate, requireSupervisor);

router.get('/overview', overview);
router.get('/audit', getAuditTrail);

router.get('/trains', getAllTrains);
router.post('/trains', createTrain);
router.put('/trains/:id', validatePositiveId(), updateTrain);
router.patch('/trains/:id/status', validatePositiveId(), setTrainStatus);
router.patch('/trains/:id/capacity', validatePositiveId(), setTrainCapacity);
router.get('/seats', getSeats);
router.put('/seats/:id', validatePositiveId(), updateSeat);

router.get('/users', getUsers);
router.get('/users/:id', validatePositiveId(), getUserDetails);
router.patch('/users/:id/status', validatePositiveId(), setUserStatus);
router.post('/users/:id/support', validatePositiveId(), supportUser);

router.get('/bookings', getAllBookings);
router.get('/bookings/:id', validatePositiveId(), getBookingDetails);
router.post('/bookings/:id/cancel', validatePositiveId(), supervisorCancelBooking);

router.get('/waiting-list', getWaitingLists);
router.get('/rac', getRacMonitoring);
router.post('/rac/requests/:id/resolve', validatePositiveId(), resolveRacRequest);
router.post('/rac/pairs/:id/end', validatePositiveId(), endRacPairRoute);

router.get('/payments', getPayments);
router.get('/transactions', getTransactions);
router.post('/transactions/sweep', sweepTransactions);
router.post('/transactions/:id/recover', validatePositiveId(), recoverTransaction);

export default router;
