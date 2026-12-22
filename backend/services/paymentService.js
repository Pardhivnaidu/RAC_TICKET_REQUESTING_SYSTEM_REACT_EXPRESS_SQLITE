import { withImmediateTransaction } from '../config/database.js';
import { generateTransactionReference } from '../utils/generateBookingReference.js';
import { badRequest, conflict } from '../utils/errors.js';
import { sqliteNow } from '../utils/time.js';

/**
 * Simulated UPI payment. Accepts any 4- or 6-digit PIN as success.
 * The PIN is validated and immediately discarded - never stored or logged.
 * Each payment attempt is its own local database transaction.
 */
export function processUpiPayment(deps, { booking, upiPin, simulateFailure = false }) {
  const { db } = deps;
  if (!/^\d{4}$|^\d{6}$/.test(String(upiPin ?? ''))) {
    throw badRequest('UPI PIN must be exactly 4 or 6 digits');
  }
  // PIN deliberately not passed further or logged after this point.
  const paymentStatus = simulateFailure ? 'FAILED' : 'SUCCESS';
  const transactionReference = generateTransactionReference();

  return withImmediateTransaction(db, () => {
    // Ensure booking is still awaiting payment before recording a payment.
    const current = db.prepare('SELECT booking_status FROM bookings WHERE id = ?').get(booking.id);
    if (!current || current.booking_status !== 'PAYMENT_PENDING') {
      throw conflict('Booking is no longer awaiting payment', 'INVALID_BOOKING_STATE');
    }
    const result = db.prepare(`
      INSERT INTO payments (booking_id, amount, payment_method, payment_status, transaction_reference)
      VALUES (?, ?, 'UPI', ?, ?)
    `).run(booking.id, booking.fare, paymentStatus, transactionReference);

    return db.prepare('SELECT * FROM payments WHERE id = ?').get(result.lastInsertRowid);
  });
}

/** Simulated refund written as a separate payment ledger entry. */
export function recordRefund(deps, { bookingId, amount }) {
  const { db } = deps;
  return db.prepare(`
    INSERT INTO payments (booking_id, amount, payment_method, payment_status, transaction_reference)
    VALUES (?, ?, 'UPI', 'REFUNDED', ?)
  `).run(bookingId, amount, `REFUND-${generateTransactionReference()}`).lastInsertRowid;
}

export function hasSuccessfulPayment(db, bookingId) {
  return Boolean(db.prepare(`
    SELECT 1 FROM payments
    WHERE booking_id = ? AND payment_status = 'SUCCESS' AND created_at >= ?
    LIMIT 1
  `).get(bookingId, sqliteNow().slice(0, 10)));
}
