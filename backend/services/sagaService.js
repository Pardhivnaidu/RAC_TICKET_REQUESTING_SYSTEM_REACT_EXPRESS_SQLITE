import { withImmediateTransaction } from '../config/database.js';
import { recordRefund } from './paymentService.js';
import { AppError, conflict } from '../utils/errors.js';
import { sqliteNow } from '../utils/time.js';

export const SAGA_STEPS = {
  T1_AVAILABILITY: 'T1_CHECK_AVAILABILITY',
  T2_HOLD: 'T2_CREATE_SEAT_HOLD',
  T3_PAYMENT: 'T3_UPI_PAYMENT',
  T4_CONFIRM: 'T4_CONFIRM_BOOKING',
  T5_CACHE: 'T5_UPDATE_STATUS_AND_INVALIDATE_CACHE',
};

export function startSaga(db, { bookingId, sagaType = 'BOOKING', idempotencyKey = null, currentStep }) {
  const result = db.prepare(`
    INSERT INTO booking_transactions
      (booking_id, saga_type, transaction_status, current_step, idempotency_key)
    VALUES (?, ?, 'IN_PROGRESS', ?, ?)
  `).run(bookingId, sagaType, currentStep, idempotencyKey);
  return db.prepare('SELECT * FROM booking_transactions WHERE id = ?').get(result.lastInsertRowid);
}

export function recordEvent(db, sagaId, step, status, details = null) {
  db.prepare(`
    INSERT INTO saga_events (saga_id, step, status, details)
    VALUES (?, ?, ?, ?)
  `).run(sagaId, step, status, details ? JSON.stringify(details) : null);
}

export function updateSaga(db, sagaId, { transactionStatus, currentStep, errorMessage }) {
  db.prepare(`
    UPDATE booking_transactions
    SET transaction_status = COALESCE(?, transaction_status),
        current_step = COALESCE(?, current_step),
        error_message = ?,
        updated_at = datetime('now')
    WHERE id = ?
  `).run(transactionStatus ?? null, currentStep ?? null, errorMessage ?? null, sagaId);
  return db.prepare('SELECT * FROM booking_transactions WHERE id = ?').get(sagaId);
}

export function findSagaByBooking(db, bookingId) {
  return db.prepare(`
    SELECT * FROM booking_transactions WHERE booking_id = ? ORDER BY id DESC LIMIT 1
  `).get(bookingId);
}

export function findSagaByIdempotencyKey(db, key) {
  return db.prepare('SELECT * FROM booking_transactions WHERE idempotency_key = ?').get(key);
}

export function getSagaWithEvents(db, sagaId) {
  const saga = db.prepare('SELECT * FROM booking_transactions WHERE id = ?').get(sagaId);
  if (!saga) return null;
  const events = db.prepare('SELECT * FROM saga_events WHERE saga_id = ? ORDER BY id').all(sagaId);
  return {
    ...saga,
    events: events.map((e) => ({ ...e, details: e.details ? JSON.parse(e.details) : null })),
  };
}

/**
 * Compensating transactions executed inside ONE IMMEDIATE transaction:
 *  - refund a successful payment if booking confirmation failed
 *  - release the temporary seat hold
 *  - mark the booking failed (or return a promoted booking to the waiting list)
 *  - persist compensation outcome / failure for supervisor recovery
 */
export function compensateSaga(deps, sagaId, { reason, holdStatus = 'RELEASED', revertToWaitlist = false, refund = false }) {
  const { db } = deps;
  return withImmediateTransaction(db, () => {
    const saga = db.prepare('SELECT * FROM booking_transactions WHERE id = ?').get(sagaId);
    if (!saga) throw new AppError(500, 'Saga record missing during compensation');

    const booking = db.prepare('SELECT * FROM bookings WHERE id = ?').get(saga.booking_id);
    if (!booking) throw new AppError(500, 'Booking missing during compensation');

    let compensationError = null;

    if (refund) {
      try {
        const successful = db.prepare(`
          SELECT 1 FROM payments WHERE booking_id = ? AND payment_status = 'SUCCESS' LIMIT 1
        `).get(booking.id);
        const alreadyRefunded = db.prepare(`
          SELECT 1 FROM payments WHERE booking_id = ? AND payment_status = 'REFUNDED' LIMIT 1
        `).get(booking.id);
        if (successful && !alreadyRefunded) {
          recordRefund(deps, { bookingId: booking.id, amount: booking.fare });
          recordEvent(db, sagaId, 'COMPENSATE_REFUND', 'COMPENSATION', { amount: booking.fare });
        }
      } catch (err) {
        compensationError = `Refund compensation failed: ${err.message}`;
        recordEvent(db, sagaId, 'COMPENSATE_REFUND', 'COMPENSATION_FAILED', { error: compensationError });
      }
    }

    try {
      db.prepare(`
        UPDATE seat_holds
        SET hold_status = ?, updated_at = datetime('now')
        WHERE booking_id = ? AND hold_status = 'ACTIVE'
      `).run(holdStatus, booking.id);
      recordEvent(db, sagaId, 'COMPENSATE_RELEASE_HOLD', 'COMPENSATION', { hold_status: holdStatus });
    } catch (err) {
      compensationError = compensationError || `Hold release failed: ${err.message}`;
      recordEvent(db, sagaId, 'COMPENSATE_RELEASE_HOLD', 'COMPENSATION_FAILED', { error: compensationError });
    }

    try {
      if (revertToWaitlist) {
        db.prepare(`
          UPDATE bookings
          SET booking_status = 'WAITLISTED', seat_id = NULL, updated_at = datetime('now')
          WHERE id = ? AND booking_status = 'PAYMENT_PENDING'
        `).run(booking.id);
      } else {
        db.prepare(`
          UPDATE bookings
          SET booking_status = 'PAYMENT_FAILED', updated_at = datetime('now')
          WHERE id = ? AND booking_status = 'PAYMENT_PENDING'
        `).run(booking.id);
      }
      recordEvent(db, sagaId, 'COMPENSATE_BOOKING_STATUS', 'COMPENSATION', {
        status: revertToWaitlist ? 'WAITLISTED' : 'PAYMENT_FAILED',
      });
    } catch (err) {
      compensationError = compensationError || `Booking status compensation failed: ${err.message}`;
      recordEvent(db, sagaId, 'COMPENSATE_BOOKING_STATUS', 'COMPENSATION_FAILED', { error: compensationError });
    }

    const finalMessage = compensationError ? `${reason} | ${compensationError}` : reason;
    const finalSaga = updateSaga(db, sagaId, {
      transactionStatus: compensationError ? 'FAILED' : 'COMPENSATED',
      currentStep: 'COMPENSATED',
      errorMessage: finalMessage,
    });
    recordEvent(
      db,
      sagaId,
      'COMPENSATION_COMPLETE',
      compensationError ? 'COMPENSATION_FAILED' : 'SUCCESS',
      { reason, compensationError }
    );

    return { saga: finalSaga, bookingId: booking.id, trainId: booking.train_id, compensationError };
  });
}

export function failSagaImmediately(db, sagaId, errorMessage) {
  updateSaga(db, sagaId, {
    transactionStatus: 'FAILED',
    currentStep: 'FAILED',
    errorMessage,
  });
  recordEvent(db, sagaId, 'FAILURE', 'FAILED', { error: errorMessage });
}

export function assertSagaRecoverable(saga) {
  if (saga && saga.transaction_status === 'FAILED') {
    throw conflict('A previous compensation failed; supervisor recovery required', 'SAGA_COMPENSATION_FAILED');
  }
}
