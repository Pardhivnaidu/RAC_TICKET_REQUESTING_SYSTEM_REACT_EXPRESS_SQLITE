import { getDb } from '../config/database.js';
import { getCache } from '../config/cache.js';
import { findBookingsByUser } from '../models/bookingModel.js';
import {
  findRequestById,
  getActiveRacPairs,
  listRequestsForUser,
  respondToRacRequest,
  sendRacRequest,
} from '../services/racService.js';
import { asyncHandler, notFound } from '../utils/errors.js';

const deps = () => ({ db: getDb(), cache: getCache() });

export const getMyRacRequests = asyncHandler(async (req, res) => {
  const db = getDb();
  const lists = listRequestsForUser(db, req.user.id);
  const sideLowerBooking = findBookingsByUser(db, req.user.id).find(
    (b) => b.booking_status === 'CONFIRMED' && b.berth_type === 'Side Lower'
  );
  res.json({
    ...lists,
    canReceiveRequests: Boolean(sideLowerBooking),
    sideLowerBookingId: sideLowerBooking?.id ?? null,
    activePairs: getActiveRacPairs(db).filter(
      (p) => p.confirmed_user_id === req.user.id || p.waiting_user_id === req.user.id
    ),
  });
});

export const requestRac = asyncHandler(async (req, res) => {
  const request = await sendRacRequest(deps(), {
    userId: req.user.id,
    bookingId: Number(req.body.bookingId),
  });
  res.set('X-Cache', 'INVALIDATED');
  res.status(201).json({ request });
});

export const respond = asyncHandler(async (req, res) => {
  const request = await respondToRacRequest(deps(), {
    userId: req.user.id,
    requestId: Number(req.params.id),
    action: req.body.action,
  });
  res.set('X-Cache', 'INVALIDATED');
  res.json({ request });
});

export const getRequest = asyncHandler(async (req, res) => {
  const request = findRequestById(getDb(), Number(req.params.id));
  if (!request || (request.requester_id !== req.user.id && request.target_user_id !== req.user.id)) {
    throw notFound('RAC request not found');
  }
  res.json({ request });
});
