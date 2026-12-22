import { AppError } from '../utils/errors.js';

const SQLITE_CONSTRAINT_MESSAGES = {
  'idx_bookings_active_user_train': 'You already have an active booking for this train.',
  'idx_seat_holds_active_seat': 'That seat was just reserved by another passenger. Please try again.',
  'idx_bookings_confirmed_seat': 'That seat has already been confirmed by another passenger.',
  'idx_rac_pairs_active_seat': 'The Side Lower berth already has an RAC companion.',
  'idx_rac_requests_one_pending_per_requester': 'You already have a pending RAC request for this booking.',
  'users.email': 'An account with this email already exists.',
  'booking_transactions.idempotency_key': 'Duplicate idempotency key.',
};

export function errorHandler(err, _req, res, _next) {
  if (err instanceof AppError) {
    return res.status(err.status).json({
      error: { code: err.code, message: err.message, details: err.details },
    });
  }

  if (err?.code === 'SQLITE_CONSTRAINT_UNIQUE' || err?.code === 'SQLITE_CONSTRAINT_PRIMARYKEY') {
    const key = Object.keys(SQLITE_CONSTRAINT_MESSAGES).find((k) =>
      String(err.message).includes(k)
    );
    const message = key
      ? SQLITE_CONSTRAINT_MESSAGES[key]
      : 'A uniqueness constraint was violated.';
    return res.status(409).json({ error: { code: 'CONFLICT', message } });
  }

  if (err?.code === 'SQLITE_CONSTRAINT_CHECK' || err?.code === 'SQLITE_CONSTRAINT_FOREIGNKEY') {
    return res.status(400).json({ error: { code: 'INVALID_DATA', message: 'Invalid data or reference.' } });
  }

  if (err?.type === 'entity.parse.failed') {
    return res.status(400).json({ error: { code: 'INVALID_JSON', message: 'Malformed JSON body.' } });
  }

  if (err?.name === 'JsonWebTokenError' || err?.name === 'TokenExpiredError') {
    return res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Invalid or expired session.' } });
  }

  if (process.env.NODE_ENV !== 'test') {
    console.error('[error]', err);
  }
  return res.status(500).json({
    error: { code: 'INTERNAL_ERROR', message: 'Something went wrong. Please try again.' },
  });
}
