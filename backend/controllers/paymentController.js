import { getDb } from '../config/database.js';
import { getCache } from '../config/cache.js';
import { completePayment } from '../services/bookingService.js';
import { asyncHandler } from '../utils/errors.js';

export const payWithUpi = asyncHandler(async (req, res) => {
  const result = await completePayment({
    db: getDb(),
    cache: getCache(),
  }, {
    userId: req.user.id,
    bookingId: Number(req.body.bookingId),
    upiPin: req.body.upiPin,
    simulateFailure: req.body.simulateFailure === true,
  });

  // Never echo the PIN back to the client.
  res.set('X-Cache', 'INVALIDATED');
  res.status(result.status === 'FAILED' ? 402 : 200).json(result);
});
