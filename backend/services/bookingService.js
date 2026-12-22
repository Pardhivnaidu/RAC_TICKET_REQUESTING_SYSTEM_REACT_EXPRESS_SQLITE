import { withImmediateTransaction } from '../config/database.js';
import { findTrainById, nextWaitingNumber } from '../models/trainModel.js';
import { findFirstAvailableSeat } from '../models/seatModel.js';
import {
  findActiveBooking,
  findBookingById,
  findActiveRacPairForSeat,
  toBookingDTO,
} from '../models/bookingModel.js';
import { generateBookingReference } from '../utils/generateBookingReference.js';
import { AppError, badRequest, conflict, forbidden, notFound } from '../utils/errors.js';
import { sqliteAfter, sqliteNow } from '../utils/time.js';
import { processUpiPayment } from './paymentService.js';
import {
  SAGA_STEPS,
  compensateSaga,
  findSagaByBooking,
  findSagaByIdempotencyKey,
  getSagaWithEvents,
  recordEvent,
  startSaga,
  updateSaga,
} from './sagaService.js';

const timeoutSeconds = () => Number(process.env.PAYMENT_TIMEOUT_SECONDS ?? 60);

/**
 * Expires stale ACTIVE holds inside the current IMMEDIATE transaction.
 * PROMOTION sagas revert the passenger to their original waiting-list slot;
 * ordinary bookings become PAYMENT_FAILED. Returns expired train IDs so the
 * caller can promote waiting passengers and invalidate Redis afterwards.
 */
function expireStaleHoldsInTransaction(db) {
  const now = sqliteNow();
  const stale = db.prepare(`
    SELECT * FROM seat_holds WHERE hold_status = 'ACTIVE' AND expires_at <= ?
  `).all(now);

  const trainIds = new Set();
  const skipPromotion = new Set();

  for (const hold of stale) {
    db.prepare(`
      UPDATE seat_holds SET hold_status = 'EXPIRED', updated_at = datetime('now')
      WHERE id = ? AND hold_status = 'ACTIVE'
    `).run(hold.id);

    const booking = db.prepare('SELECT * FROM bookings WHERE id = ?').get(hold.booking_id);
    if (!booking || booking.booking_status !== 'PAYMENT_PENDING') continue;

    const saga = findSagaByBooking(db, booking.id);
    const wasPromoted = saga?.saga_type === 'PROMOTION';

    if (wasPromoted) {
      db.prepare(`
        UPDATE bookings
        SET booking_status = 'WAITLISTED', seat_id = NULL, updated_at = datetime('now')
        WHERE id = ? AND booking_status = 'PAYMENT_PENDING'
      `).run(booking.id);
      skipPromotion.add(booking.id);
      if (saga) {
        updateSaga(db, saga.id, {
          transactionStatus: 'COMPENSATED',
          currentStep: 'COMPENSATED',
          errorMessage: 'Promotion payment timed out; waiting-list position restored',
        });
        recordEvent(db, saga.id, 'COMPENSATE_TIMEOUT', 'COMPENSATION', {
          hold_id: hold.id,
          restored_waiting_number: booking.waiting_number,
        });
      }
    } else {
      db.prepare(`
        UPDATE bookings
        SET booking_status = 'PAYMENT_FAILED', updated_at = datetime('now')
        WHERE id = ? AND booking_status = 'PAYMENT_PENDING'
      `).run(booking.id);
      if (saga) {
        updateSaga(db, saga.id, {
          transactionStatus: 'COMPENSATED',
          currentStep: 'COMPENSATED',
          errorMessage: 'Payment timed out; seat hold released',
        });
        recordEvent(db, saga.id, 'COMPENSATE_TIMEOUT', 'COMPENSATION', { hold_id: hold.id });
      }
    }
    trainIds.add(booking.train_id);
  }

  return { expiredCount: stale.length, trainIds: [...trainIds], skipPromotion };
}

/**
 * Promotes the earliest waiting-list passenger into the first available seat
 * by giving them a temporary hold; they must then complete simulated UPI payment.
 * Must be called inside an IMMEDIATE transaction.
 */
function promoteWaitingListInTransaction(db, trainId, skipBookingIds = new Set()) {
  const candidates = db.prepare(`
    SELECT * FROM bookings
    WHERE train_id = ? AND booking_status = 'WAITLISTED'
    ORDER BY waiting_number ASC, id ASC
  `).all(trainId).filter((b) => !skipBookingIds.has(b.id));

  if (!candidates.length) return null;
  const seat = findFirstAvailableSeat(db, trainId);
  if (!seat) return null;

  const target = candidates[0];
  const updated = db.prepare(`
    UPDATE bookings
    SET booking_status = 'PAYMENT_PENDING', seat_id = ?, updated_at = datetime('now')
    WHERE id = ? AND booking_status = 'WAITLISTED'
  `).run(seat.id, target.id);
  if (updated.changes !== 1) return null;

  const hold = db.prepare(`
    INSERT INTO seat_holds (seat_id, user_id, booking_id, hold_status, expires_at)
    VALUES (?, ?, ?, 'ACTIVE', ?)
  `).run(seat.id, target.user_id, target.id, sqliteAfter(timeoutSeconds()));

  const saga = startSaga(db, {
    bookingId: target.id,
    sagaType: 'PROMOTION',
    currentStep: SAGA_STEPS.T2_HOLD,
  });
  recordEvent(db, saga.id, SAGA_STEPS.T1_AVAILABILITY, 'SUCCESS', {
    promotedFromWaitingNumber: target.waiting_number,
  });
  recordEvent(db, saga.id, SAGA_STEPS.T2_HOLD, 'SUCCESS', {
    seat_id: seat.id,
    hold_id: hold.lastInsertRowid,
    expires_at: sqliteAfter(timeoutSeconds()),
  });

  return findBookingById(db, target.id);
}

function promoteForTrain(deps, trainId, skipBookingIds = new Set()) {
  const { db } = deps;
  return withImmediateTransaction(db, () =>
    promoteWaitingListInTransaction(db, trainId, skipBookingIds)
  );
}

/** Public sweeper: expire holds and promote waiting passengers. */
export async function expireStaleHolds(deps) {
  const { db, cache } = deps;
  const { expiredCount, trainIds, promoted } = withImmediateTransaction(db, () => {
    const expired = expireStaleHoldsInTransaction(db);
    const promotedBookings = [];
    for (const trainId of expired.trainIds) {
      const promo = promoteWaitingListInTransaction(db, trainId, expired.skipPromotion);
      if (promo) promotedBookings.push(toBookingDTO(promo));
    }
    return { expiredCount: expired.expiredCount, trainIds: expired.trainIds, promoted: promotedBookings };
  });

  for (const trainId of trainIds) {
    await cache.invalidateTrain(trainId);
  }
  return { expiredCount, trainIds, promoted };
}

/**
 * Booking saga T1 + T2:
 * BEGIN IMMEDIATE -> expire stale holds -> check SQLite availability ->
 * either create an ACTIVE seat hold (payment pending) or assign a waiting number.
 */
export async function createBooking(deps, { userId, trainId, idempotencyKey }) {
  const { db, cache } = deps;
  if (!Number.isInteger(Number(trainId)) || Number(trainId) <= 0) {
    throw badRequest('Invalid trainId');
  }
  trainId = Number(trainId);

  if (idempotencyKey) {
    const existingSaga = findSagaByIdempotencyKey(db, idempotencyKey);
    if (existingSaga) {
      const existingBooking = findBookingById(db, existingSaga.booking_id);
      if (existingBooking.user_id !== userId) {
        throw conflict('Idempotency key belongs to another user', 'IDEMPOTENCY_CONFLICT');
      }
      return {
        mode: existingBooking.booking_status === 'WAITLISTED' ? 'WAITLIST' : 'HOLD',
        booking: toBookingDTO(existingBooking),
        hold: db.prepare('SELECT * FROM seat_holds WHERE booking_id = ?').get(existingBooking.id),
        saga: getSagaWithEvents(db, existingSaga.id),
        idempotentReplay: true,
        trainId: existingBooking.train_id,
        affectedTrainIds: [],
      };
    }
  }

  const outcome = withImmediateTransaction(db, () => {
    const expired = expireStaleHoldsInTransaction(db);
    const replay = idempotencyKey ? findSagaByIdempotencyKey(db, idempotencyKey) : null;
    if (replay) {
      const booking = findBookingById(db, replay.booking_id);
      return {
        replay: true,
        mode: booking.booking_status === 'WAITLISTED' ? 'WAITLIST' : 'HOLD',
        booking,
        sagaId: replay.id,
        hold: db.prepare('SELECT * FROM seat_holds WHERE booking_id = ?').get(booking.id),
        trainId: booking.train_id,
        affectedTrainIds: expired.trainIds,
      };
    }

    const train = findTrainById(db, trainId);
    if (!train) throw notFound('Train not found');
    if (train.sales_status && train.sales_status !== 'OPEN') {
      throw conflict(
        `Ticket sales are ${train.sales_status.toLowerCase()} for this train`,
        'SALES_CLOSED'
      );
    }

    const existing = findActiveBooking(db, userId, trainId);
    if (existing) {
      throw conflict('You already have an active booking for this train', 'DUPLICATE_BOOKING');
    }

    const seat = findFirstAvailableSeat(db, trainId);
    const bookingReference = generateBookingReference();

    if (seat) {
      const bookingId = db.prepare(`
        INSERT INTO bookings (user_id, train_id, seat_id, booking_status, booking_reference, fare)
        VALUES (?, ?, ?, 'PAYMENT_PENDING', ?, ?)
      `).run(userId, trainId, seat.id, bookingReference, train.fare).lastInsertRowid;

      const saga = startSaga(db, {
        bookingId,
        idempotencyKey: idempotencyKey ?? null,
        currentStep: SAGA_STEPS.T1_AVAILABILITY,
      });
      recordEvent(db, saga.id, SAGA_STEPS.T1_AVAILABILITY, 'SUCCESS', {
        seat_id: seat.id,
        berth_type: seat.berth_type,
        source: 'sqlite',
      });

      const expiresAt = sqliteAfter(timeoutSeconds());
      const holdId = db.prepare(`
        INSERT INTO seat_holds (seat_id, user_id, booking_id, hold_status, expires_at)
        VALUES (?, ?, ?, 'ACTIVE', ?)
      `).run(seat.id, userId, bookingId, expiresAt).lastInsertRowid;
      recordEvent(db, saga.id, SAGA_STEPS.T2_HOLD, 'SUCCESS', {
        hold_id: holdId,
        expires_at: expiresAt,
      });

      return {
        replay: false,
        mode: 'HOLD',
        booking: findBookingById(db, bookingId),
        sagaId: saga.id,
        hold: db.prepare('SELECT * FROM seat_holds WHERE id = ?').get(holdId),
        trainId,
        affectedTrainIds: expired.trainIds,
      };
    }

    // No available seat -> waiting list with a monotonic, per-train number.
    const waitingNumber = nextWaitingNumber(db, trainId);
    const bookingId = db.prepare(`
      INSERT INTO bookings
        (user_id, train_id, seat_id, booking_status, booking_reference, waiting_number, fare)
      VALUES (?, ?, NULL, 'WAITLISTED', ?, ?, ?)
    `).run(userId, trainId, bookingReference, waitingNumber, train.fare).lastInsertRowid;

    const saga = startSaga(db, {
      bookingId,
      idempotencyKey: idempotencyKey ?? null,
      currentStep: SAGA_STEPS.T5_CACHE,
    });
    recordEvent(db, saga.id, SAGA_STEPS.T1_AVAILABILITY, 'SUCCESS', {
      seat_available: false,
      source: 'sqlite',
    });
    recordEvent(db, saga.id, 'WAITLIST_ASSIGNMENT', 'SUCCESS', { waiting_number: waitingNumber });
    updateSaga(db, saga.id, { transactionStatus: 'COMPLETED', currentStep: SAGA_STEPS.T5_CACHE });
    recordEvent(db, saga.id, SAGA_STEPS.T5_CACHE, 'SUCCESS', { action: 'cache_invalidation' });

    for (const expiredTrainId of expired.trainIds) {
      promoteWaitingListInTransaction(db, expiredTrainId, expired.skipPromotion);
    }

    return {
      replay: false,
      mode: 'WAITLIST',
      booking: findBookingById(db, bookingId),
      sagaId: saga.id,
      hold: null,
      trainId,
      affectedTrainIds: expired.trainIds,
    };
  });

  const trainsToInvalidate = new Set([outcome.trainId, ...outcome.affectedTrainIds]);
  for (const id of trainsToInvalidate) {
    await cache.invalidateTrain(id);
  }

  return {
    mode: outcome.mode,
    booking: toBookingDTO(outcome.booking),
    hold: outcome.hold,
    saga: getSagaWithEvents(db, outcome.sagaId),
    idempotentReplay: Boolean(outcome.replay),
    requiresPayment: outcome.mode === 'HOLD',
  };
}

/**
 * Saga T3-T5: simulated UPI payment, conditional confirmation and compensation.
 */
export async function completePayment(deps, { userId, bookingId, upiPin, simulateFailure = false }) {
  const { db, cache } = deps;
  const booking = findBookingById(db, bookingId);
  if (!booking) throw notFound('Booking not found');
  if (booking.user_id !== userId) throw forbidden('You can only pay for your own booking');
  if (booking.booking_status !== 'PAYMENT_PENDING') {
    throw conflict('Booking is not awaiting payment', 'INVALID_BOOKING_STATE');
  }

  let hold = db.prepare(`
    SELECT * FROM seat_holds WHERE booking_id = ? AND hold_status = 'ACTIVE'
  `).get(bookingId);
  if (!hold || hold.expires_at <= sqliteNow()) {
    await expireStaleHolds(deps);
    throw conflict('Your seat hold has expired; the seat has been released', 'HOLD_EXPIRED');
  }

  const saga = findSagaByBooking(db, bookingId);
  if (!saga || saga.transaction_status === 'COMPENSATED' || saga.transaction_status === 'FAILED') {
    throw conflict('Booking transaction cannot be continued', 'INVALID_SAGA_STATE');
  }

  recordEvent(db, saga.id, 'T3_INITIATED', 'STARTED');

  let payment;
  try {
    payment = processUpiPayment(deps, { booking, upiPin, simulateFailure });
  } catch (err) {
    recordEvent(db, saga.id, SAGA_STEPS.T3_PAYMENT, 'FAILED', { error: err.message });
    const compensation = compensateSaga(deps, saga.id, {
      reason: `Payment step failed: ${err.message}`,
      holdStatus: 'RELEASED',
    });
    await promoteForTrain(deps, booking.train_id);
    await cache.invalidateTrain(booking.train_id);
    throw err;
  }

  if (payment.payment_status === 'FAILED') {
    recordEvent(db, saga.id, SAGA_STEPS.T3_PAYMENT, 'FAILED', {
      transaction_reference: payment.transaction_reference,
    });
    const compensation = compensateSaga(deps, saga.id, {
      reason: 'Simulated UPI payment failed',
      holdStatus: 'RELEASED',
    });
    await promoteForTrain(deps, booking.train_id);
    await cache.invalidateTrain(booking.train_id);
    return {
      status: 'FAILED',
      payment,
      booking: toBookingDTO(findBookingById(db, bookingId)),
      saga: getSagaWithEvents(db, saga.id),
      compensation,
    };
  }

  recordEvent(db, saga.id, SAGA_STEPS.T3_PAYMENT, 'SUCCESS', {
    transaction_reference: payment.transaction_reference,
  });

  try {
    const finalSaga = withImmediateTransaction(db, () => {
      const freshHold = db.prepare(`
        SELECT * FROM seat_holds WHERE booking_id = ? AND hold_status = 'ACTIVE'
      `).get(bookingId);
      if (!freshHold || freshHold.expires_at <= sqliteNow()) {
        throw conflict('Seat hold expired during payment', 'HOLD_EXPIRED');
      }
      const confirmed = db.prepare(`
        UPDATE bookings
        SET booking_status = 'CONFIRMED', updated_at = datetime('now')
        WHERE id = ? AND booking_status = 'PAYMENT_PENDING'
      `).run(bookingId);
      if (confirmed.changes !== 1) {
        throw conflict('Booking state changed before confirmation', 'INVALID_BOOKING_STATE');
      }
      db.prepare(`
        UPDATE seat_holds SET hold_status = 'CONFIRMED', updated_at = datetime('now')
        WHERE id = ? AND hold_status = 'ACTIVE'
      `).run(freshHold.id);

      recordEvent(db, saga.id, SAGA_STEPS.T4_CONFIRM, 'SUCCESS', {
        seat_id: booking.seat_id,
        hold_id: freshHold.id,
      });
      const completed = updateSaga(db, saga.id, {
        transactionStatus: 'COMPLETED',
        currentStep: SAGA_STEPS.T5_CACHE,
      });
      recordEvent(db, saga.id, SAGA_STEPS.T5_CACHE, 'SUCCESS', { action: 'cache_invalidation' });
      return completed;
    });

    await cache.invalidateTrain(booking.train_id);
    return {
      status: 'SUCCESS',
      payment,
      booking: toBookingDTO(findBookingById(db, bookingId)),
      saga: getSagaWithEvents(db, finalSaga.id),
    };
  } catch (err) {
    recordEvent(db, saga.id, SAGA_STEPS.T4_CONFIRM, 'FAILED', { error: err.message });
    const compensation = compensateSaga(deps, saga.id, {
      reason: `Booking confirmation failed: ${err.message}`,
      holdStatus: 'RELEASED',
      refund: true,
    });
    await promoteForTrain(deps, booking.train_id);
    await cache.invalidateTrain(booking.train_id);
    throw new AppError(
      409,
      'Payment succeeded but booking confirmation failed. Payment was refunded and the seat released.',
      'SAGA_COMPENSATED',
      { compensation, saga: getSagaWithEvents(db, saga.id) }
    );
  }
}

/** Cancel a booking, end any RAC pair, and promote the waiting list. */
export async function cancelBooking(deps, { bookingId, userId, isSupervisor = false }) {
  const { db, cache } = deps;
  const result = withImmediateTransaction(db, () => {
    const booking = findBookingById(db, bookingId);
    if (!booking) throw notFound('Booking not found');
    if (!isSupervisor && booking.user_id !== userId) {
      throw forbidden('You can only cancel your own booking');
    }
    if (['CANCELLED', 'PAYMENT_FAILED'].includes(booking.booking_status)) {
      throw conflict('Booking is already inactive', 'INVALID_BOOKING_STATE');
    }

    const saga = findSagaByBooking(db, booking.id);
    if (booking.booking_status === 'PAYMENT_PENDING') {
      db.prepare(`
        UPDATE seat_holds SET hold_status = 'RELEASED', updated_at = datetime('now')
        WHERE booking_id = ? AND hold_status = 'ACTIVE'
      `).run(booking.id);
      if (saga) {
        updateSaga(db, saga.id, {
          transactionStatus: 'COMPENSATED',
          currentStep: 'COMPENSATED',
          errorMessage: 'Booking cancelled during payment; hold released',
        });
        recordEvent(db, saga.id, 'COMPENSATE_CANCELLATION', 'COMPENSATION', {
          reason: 'Cancelled by user/supervisor',
        });
      }
    }

    const racPair = db.prepare(`
      SELECT * FROM rac_pairs WHERE status = 'ACTIVE'
        AND (confirmed_booking_id = ? OR waiting_booking_id = ?)
    `).get(booking.id, booking.id);

    if (racPair) {
      db.prepare("UPDATE rac_pairs SET status = 'ENDED' WHERE id = ?").run(racPair.id);
      if (racPair.confirmed_booking_id === booking.id) {
        // Confirmed passenger left -> RAC companion returns to their waiting slot.
        db.prepare(`
          UPDATE bookings
          SET booking_status = 'WAITLISTED', seat_id = NULL, updated_at = datetime('now')
          WHERE id = ? AND booking_status = 'RAC_CONFIRMED'
        `).run(racPair.waiting_booking_id);
      }
      db.prepare(`
        UPDATE rac_requests SET status = 'INVALIDATED', updated_at = datetime('now')
        WHERE target_booking_id = ? AND status = 'PENDING'
      `).run(racPair.confirmed_booking_id);
    } else {
      db.prepare(`
        UPDATE rac_requests SET status = 'INVALIDATED', updated_at = datetime('now')
        WHERE target_booking_id = ? AND status = 'PENDING'
      `).run(booking.id);
    }

    db.prepare(`
      UPDATE bookings
      SET booking_status = 'CANCELLED', updated_at = datetime('now')
      WHERE id = ?
    `).run(booking.id);

    const promoted = promoteWaitingListInTransaction(db, booking.train_id);
    return { trainId: booking.train_id, cancelled: findBookingById(db, booking.id), promoted };
  });

  await cache.invalidateTrain(result.trainId);
  return {
    cancelled: toBookingDTO(result.cancelled),
    promoted: result.promoted ? toBookingDTO(result.promoted) : null,
  };
}

export function getBookingSaga(db, bookingId) {
  const saga = findSagaByBooking(db, bookingId);
  return saga ? getSagaWithEvents(db, saga.id) : null;
}

export { findActiveRacPairForSeat };
