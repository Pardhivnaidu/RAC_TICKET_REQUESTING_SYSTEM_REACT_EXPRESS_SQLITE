import { getDb } from '../config/database.js';
import { getCache } from '../config/cache.js';
import { findBookingsByUser, findBookingById, toBookingDTO } from '../models/bookingModel.js';
import {
  cancelBooking,
  createBooking,
  expireStaleHolds,
  getBookingSaga,
} from '../services/bookingService.js';
import { asyncHandler, forbidden, notFound } from '../utils/errors.js';

const deps = () => ({ db: getDb(), cache: getCache() });

export const bookTicket = asyncHandler(async (req, res) => {
  const idempotencyKey = req.get('Idempotency-Key') || req.body.idempotencyKey || null;
  const result = await createBooking(deps(), {
    userId: req.user.id,
    trainId: req.body.trainId,
    idempotencyKey,
  });
  res.set('X-Cache', 'INVALIDATED');
  res.status(result.idempotentReplay ? 200 : 201).json(result);
});

export const getMyBookings = asyncHandler(async (req, res) => {
  await expireStaleHolds(deps());
  const bookings = findBookingsByUser(getDb(), req.user.id).map(toBookingDTO);
  res.json({ bookings });
});

export const getBooking = asyncHandler(async (req, res) => {
  const db = getDb();
  const id = Number(req.params.id);
  const booking = findBookingById(db, id);
  if (!booking) throw notFound('Booking not found');
  if (booking.user_id !== req.user.id && req.user.role !== 'SUPERVISOR') {
    throw forbidden('You can only view your own bookings');
  }
  const payments = db.prepare('SELECT * FROM payments WHERE booking_id = ? ORDER BY id').all(id);
  const hold = db.prepare('SELECT * FROM seat_holds WHERE booking_id = ? ORDER BY id DESC LIMIT 1').get(id);
  res.json({
    booking: toBookingDTO(booking),
    payments,
    hold: hold ?? null,
    saga: getBookingSaga(db, id),
  });
});

export const getBookingTransactions = asyncHandler(async (req, res) => {
  const db = getDb();
  const id = Number(req.params.id);
  const booking = findBookingById(db, id);
  if (!booking) throw notFound('Booking not found');
  if (booking.user_id !== req.user.id && req.user.role !== 'SUPERVISOR') {
    throw forbidden('Access denied');
  }
  res.json({ saga: getBookingSaga(db, id) });
});

export const cancel = asyncHandler(async (req, res) => {
  const result = await cancelBooking(deps(), {
    bookingId: Number(req.params.id),
    userId: req.user.id,
    isSupervisor: req.user.role === 'SUPERVISOR',
  });
  res.set('X-Cache', 'INVALIDATED');
  res.json(result);
});
