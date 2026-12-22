import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers.js';

let ctx;
test.before(async () => { ctx = await startTestServer({ paymentTimeoutSeconds: 60 }); });
test.after(async () => { await ctx.close(); });

async function createHold(user, trainId = 1) {
  const res = await ctx.request('POST', '/api/bookings', {
    body: { trainId },
    cookie: user.cookie,
    headers: { 'Idempotency-Key': `hold-${user.user.id}-${trainId}-${Date.now()}` },
  });
  assert.equal(res.status, 201, JSON.stringify(res.data));
  assert.equal(res.data.requiresPayment, true);
  return res.data;
}

test('successful UPI payment confirms booking, hold, payment, saga and invalidates cache', async () => {
  const user = await ctx.register('Pay Success', 'pay-success@example.com');
  const held = await createHold(user, 2);
  const bookingId = held.booking.id;
  const beforeDel = ctx.fakeRedis.stats.del;

  // Warm the cache so invalidation is observable.
  await ctx.request('GET', '/api/trains/2/availability', { cookie: user.cookie });

  const res = await ctx.request('POST', '/api/payments/upi', {
    body: { bookingId, upiPin: '123456' },
    cookie: user.cookie,
  });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.status, 'SUCCESS');
  assert.equal(res.data.booking.booking_status, 'CONFIRMED');
  assert.notEqual(res.data.payment.transaction_reference, undefined);
  assert.equal(res.data.payment.upiPin, undefined, 'PIN must never be returned');
  assert.equal(res.data.saga.transaction_status, 'COMPLETED');
  assert.deepEqual(
    res.data.saga.events.filter((e) => e.status === 'SUCCESS').map((e) => e.step),
    ['T1_CHECK_AVAILABILITY', 'T2_CREATE_SEAT_HOLD', 'T3_UPI_PAYMENT', 'T4_CONFIRM_BOOKING', 'T5_UPDATE_STATUS_AND_INVALIDATE_CACHE']
  );

  const hold = ctx.db.prepare('SELECT * FROM seat_holds WHERE booking_id = ?').get(bookingId);
  assert.equal(hold.hold_status, 'CONFIRMED');
  assert.ok(ctx.fakeRedis.stats.del > beforeDel, 'Redis availability cache must be invalidated');
});

test('invalid UPI PIN is rejected without releasing the hold', async () => {
  const user = await ctx.register('Pin Invalid', 'pin-invalid@example.com');
  const held = await createHold(user, 2);
  const bad = await ctx.request('POST', '/api/payments/upi', {
    body: { bookingId: held.booking.id, upiPin: '12345' },
    cookie: user.cookie,
  });
  assert.equal(bad.status, 400);
  const hold = ctx.db.prepare('SELECT * FROM seat_holds WHERE booking_id = ?').get(held.booking.id);
  assert.equal(hold.hold_status, 'ACTIVE');
});

test('failed simulated payment compensates hold and booking', async () => {
  const user = await ctx.register('Pay Fail', 'pay-fail@example.com');
  const held = await createHold(user, 2);
  const bookingId = held.booking.id;

  const res = await ctx.request('POST', '/api/payments/upi', {
    body: { bookingId, upiPin: '4321', simulateFailure: true },
    cookie: user.cookie,
  });
  assert.equal(res.status, 402, JSON.stringify(res.data));
  assert.equal(res.data.status, 'FAILED');
  assert.equal(res.data.booking.booking_status, 'PAYMENT_FAILED');
  assert.equal(res.data.saga.transaction_status, 'COMPENSATED');

  const hold = ctx.db.prepare('SELECT * FROM seat_holds WHERE booking_id = ?').get(bookingId);
  assert.equal(hold.hold_status, 'RELEASED');
  const payments = ctx.db.prepare('SELECT * FROM payments WHERE booking_id = ?').all(bookingId);
  assert.equal(payments.length, 1);
  assert.equal(payments[0].payment_status, 'FAILED');

  // Seat is free for the next passenger.
  const nextUser = await ctx.register('Pay Retry', 'pay-retry@example.com');
  const retry = await createHold(nextUser, 2);
  assert.equal(retry.booking.seat_id, held.booking.seat_id);
});

test('confirmation failure after successful payment triggers refund compensation', async () => {
  const user = await ctx.register('Refund User', 'refund@example.com');
  const held = await createHold(user, 2);
  const bookingId = held.booking.id;

  ctx.db.exec(`
    CREATE TRIGGER force_confirm_failure BEFORE UPDATE OF booking_status ON bookings
    WHEN NEW.id = ${bookingId} AND NEW.booking_status = 'CONFIRMED'
    BEGIN SELECT RAISE(ABORT, 'forced confirmation failure'); END;
  `);
  try {
    const res = await ctx.request('POST', '/api/payments/upi', {
      body: { bookingId, upiPin: '9999' },
      cookie: user.cookie,
    });
    assert.equal(res.status, 409, JSON.stringify(res.data));
    assert.equal(res.data.error.code, 'SAGA_COMPENSATED');
  } finally {
    ctx.db.exec('DROP TRIGGER IF EXISTS force_confirm_failure;');
  }

  const payments = ctx.db.prepare('SELECT payment_status FROM payments WHERE booking_id = ? ORDER BY id').all(bookingId);
  assert.deepEqual(payments.map((p) => p.payment_status), ['SUCCESS', 'REFUNDED']);
  const hold = ctx.db.prepare('SELECT hold_status FROM seat_holds WHERE booking_id = ?').get(bookingId);
  assert.equal(hold.hold_status, 'RELEASED');
  const booking = ctx.db.prepare('SELECT booking_status FROM bookings WHERE id = ?').get(bookingId);
  assert.equal(booking.booking_status, 'PAYMENT_FAILED');
  const saga = ctx.db.prepare('SELECT transaction_status, error_message FROM booking_transactions WHERE booking_id = ?').get(bookingId);
  assert.equal(saga.transaction_status, 'COMPENSATED');
  assert.match(saga.error_message, /forced confirmation failure/);
});

test('payment timeout expires the hold and releases the seat', async () => {
  const timeoutCtx = await startTestServer({ paymentTimeoutSeconds: 1 });
  try {
    const user = await timeoutCtx.register('Timeout User', 'timeout@example.com');
    const held = await timeoutCtx.request('POST', '/api/bookings', {
      body: { trainId: 1 }, cookie: user.cookie,
    });
    assert.equal(held.status, 201);
    const bookingId = held.data.booking.id;
    const seatId = held.data.booking.seat_id;

    await new Promise((resolve) => setTimeout(resolve, 1300));

    const sweep = await timeoutCtx.request('POST', '/api/supervisor/transactions/sweep', {
      cookie: timeoutCtx.supervisor.cookie,
    });
    assert.equal(sweep.status, 200);
    assert.equal(sweep.data.sweep.expiredCount, 1);

    const latePay = await timeoutCtx.request('POST', '/api/payments/upi', {
      body: { bookingId, upiPin: '1234' }, cookie: user.cookie,
    });
    assert.equal(latePay.status, 409);
    assert.equal(latePay.data.error.code, 'INVALID_BOOKING_STATE');

    assert.equal(
      timeoutCtx.db.prepare('SELECT hold_status FROM seat_holds WHERE booking_id = ?').get(bookingId).hold_status,
      'EXPIRED'
    );
    assert.equal(
      timeoutCtx.db.prepare('SELECT booking_status FROM bookings WHERE id = ?').get(bookingId).booking_status,
      'PAYMENT_FAILED'
    );
    assert.equal(
      timeoutCtx.db.prepare('SELECT transaction_status FROM booking_transactions WHERE booking_id = ?').get(bookingId).transaction_status,
      'COMPENSATED'
    );
    assert.equal(
      timeoutCtx.db.prepare("SELECT COUNT(*) AS c FROM seat_holds WHERE seat_id = ? AND hold_status = 'ACTIVE'").get(seatId).c,
      0
    );
  } finally {
    await timeoutCtx.close();
  }
});
