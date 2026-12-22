import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers.js';

let ctx;
test.before(async () => { ctx = await startTestServer(); });
test.after(async () => { await ctx.close(); });

async function book(user, trainId = 1) {
  const hold = await ctx.request('POST', '/api/bookings', {
    body: { trainId }, cookie: user.cookie,
    headers: { 'Idempotency-Key': `cache-${user.user.id}-${trainId}-${Math.random()}` },
  });
  assert.equal(hold.status, 201, JSON.stringify(hold.data));
  if (!hold.data.requiresPayment) return hold.data;
  const pay = await ctx.request('POST', '/api/payments/upi', {
    body: { bookingId: hold.data.booking.id, upiPin: '1234' }, cookie: user.cookie,
  });
  assert.equal(pay.status, 200, JSON.stringify(pay.data));
  return { ...hold.data, booking: pay.data.booking };
}

test('Redis cache hit/miss, bypass on outage, and invalidation after booking', async () => {
  const user = await ctx.register('Cache User', 'cache@example.com');
  const first = await ctx.request('GET', '/api/trains', { cookie: user.cookie });
  assert.equal(first.status, 200);
  assert.equal(first.headers.get('x-cache'), 'MISS');
  assert.equal(first.data.trains.length, 2);

  const second = await ctx.request('GET', '/api/trains', { cookie: user.cookie });
  assert.equal(second.headers.get('x-cache'), 'HIT');

  const av1 = await ctx.request('GET', '/api/trains/1/availability', { cookie: user.cookie });
  assert.equal(av1.headers.get('x-cache'), 'MISS');
  const av2 = await ctx.request('GET', '/api/trains/1/availability', { cookie: user.cookie });
  assert.equal(av2.headers.get('x-cache'), 'HIT');
  assert.equal(av2.data.availability.available_count, 6);

  const bookRes = await book(user, 1);
  assert.equal(bookRes.booking.booking_status, 'CONFIRMED');
  const afterBooking = await ctx.request('GET', '/api/trains/1/availability', { cookie: user.cookie });
  assert.equal(afterBooking.headers.get('x-cache'), 'MISS');
  assert.equal(afterBooking.data.availability.available_count, 5);

  // Redis outage -> bypass, still served from SQLite.
  ctx.fakeRedis.setReady(false);
  const bypass = await ctx.request('GET', '/api/trains', { cookie: user.cookie });
  assert.equal(bypass.headers.get('x-cache'), 'BYPASS');
  assert.equal(bypass.data.trains.length, 2);
  ctx.fakeRedis.setReady(true);
});

test('supervisor can manage train/seat info and monitor all workflows', async () => {
  const update = await ctx.request('PUT', '/api/supervisor/trains/2', {
    body: { fare: 250, train_name: 'Visakhapatnam Express' },
    cookie: ctx.supervisor.cookie,
  });
  assert.equal(update.status, 200);
  assert.equal(update.data.train.fare, 250);

  const seatUpdate = await ctx.request('PUT', '/api/supervisor/seats/12', {
    body: { seat_number: '6B' },
    cookie: ctx.supervisor.cookie,
  });
  assert.equal(seatUpdate.status, 200);
  assert.equal(seatUpdate.data.seat.seat_number, '6B');

  const bookings = await ctx.request('GET', '/api/supervisor/bookings', { cookie: ctx.supervisor.cookie });
  assert.equal(bookings.status, 200);
  assert.ok(bookings.data.bookings.length >= 1);

  const waiting = await ctx.request('GET', '/api/supervisor/waiting-list', { cookie: ctx.supervisor.cookie });
  assert.equal(waiting.data.waiting_lists.length, 2);

  const payments = await ctx.request('GET', '/api/supervisor/payments', { cookie: ctx.supervisor.cookie });
  assert.ok(payments.data.payments.length >= 1);
  assert.equal(payments.data.payments[0].payment_method, 'UPI');

  const transactions = await ctx.request('GET', '/api/supervisor/transactions', { cookie: ctx.supervisor.cookie });
  assert.ok(transactions.data.transactions.length >= 1);
  assert.ok(transactions.data.transactions[0].events.length >= 5);
});

test('cancelling a confirmed booking promotes the first waiting passenger', async () => {
  const isolated = await startTestServer();
  try {
    const users = await Promise.all(
      Array.from({ length: 8 }, (_, i) => isolated.register(`P${i}`, `promo${i}@example.com`))
    );
    const confirmed = [];
    for (let i = 0; i < 6; i += 1) {
      const h = await isolated.request('POST', '/api/bookings', {
        body: { trainId: 1 }, cookie: users[i].cookie,
      });
      const p = await isolated.request('POST', '/api/payments/upi', {
        body: { bookingId: h.data.booking.id, upiPin: '1234' }, cookie: users[i].cookie,
      });
      assert.equal(p.status, 200);
      confirmed.push(p.data.booking);
    }
    const wl1 = await isolated.request('POST', '/api/bookings', { body: { trainId: 1 }, cookie: users[6].cookie });
    const wl2 = await isolated.request('POST', '/api/bookings', { body: { trainId: 1 }, cookie: users[7].cookie });
    assert.equal(wl1.data.booking.waiting_number, 1);
    assert.equal(wl2.data.booking.waiting_number, 2);

    const cancel = await isolated.request('POST', `/api/bookings/${confirmed[0].id}/cancel`, {
      cookie: users[0].cookie,
    });
    assert.equal(cancel.status, 200);
    assert.equal(cancel.data.cancelled.booking_status, 'CANCELLED');
    assert.equal(cancel.data.promoted.booking_status, 'PAYMENT_PENDING');
    assert.equal(cancel.data.promoted.id, wl1.data.booking.id);
    assert.equal(cancel.data.promoted.seat_id, confirmed[0].seat_id);

    const pay = await isolated.request('POST', '/api/payments/upi', {
      body: { bookingId: wl1.data.booking.id, upiPin: '1234' }, cookie: users[6].cookie,
    });
    assert.equal(pay.status, 200);
    assert.equal(pay.data.booking.booking_status, 'CONFIRMED');

    const remaining = isolated.db.prepare(`
      SELECT waiting_number FROM bookings WHERE train_id = 1 AND booking_status = 'WAITLISTED'
      ORDER BY waiting_number
    `).all();
    assert.deepEqual(remaining.map((r) => r.waiting_number), [2], 'Waiting numbering stays monotonic');
    const train = isolated.db.prepare('SELECT waiting_counter FROM trains WHERE id = 1').get();
    assert.equal(train.waiting_counter, 2);
  } finally {
    await isolated.close();
  }
});

test('expired promotion hold returns passenger to waiting list with original number', async () => {
  const isolated = await startTestServer({ paymentTimeoutSeconds: 1 });
  try {
    const users = await Promise.all(
      Array.from({ length: 7 }, (_, i) => isolated.register(`PT${i}`, `pt${i}@example.com`))
    );
    for (let i = 0; i < 6; i += 1) {
      const h = await isolated.request('POST', '/api/bookings', { body: { trainId: 1 }, cookie: users[i].cookie });
      await isolated.request('POST', '/api/payments/upi', {
        body: { bookingId: h.data.booking.id, upiPin: '1234' }, cookie: users[i].cookie,
      });
    }
    const wl = await isolated.request('POST', '/api/bookings', { body: { trainId: 1 }, cookie: users[6].cookie });
    const constWL = wl.data.booking;
    const confirmed = isolated.db.prepare("SELECT id FROM bookings WHERE train_id = 1 AND booking_status = 'CONFIRMED' LIMIT 1").get();
    await isolated.request('POST', `/api/bookings/${confirmed.id}/cancel`, { cookie: users[0].cookie });

    await new Promise((resolve) => setTimeout(resolve, 1300));
    const sweep = await isolated.request('POST', '/api/supervisor/transactions/sweep', {
      cookie: isolated.supervisor.cookie,
    });
    assert.equal(sweep.status, 200);
    assert.equal(sweep.data.sweep.expiredCount, 1);

    const booking = isolated.db.prepare('SELECT booking_status, waiting_number, seat_id FROM bookings WHERE id = ?')
      .get(constWL.id);
    assert.equal(booking.booking_status, 'WAITLISTED');
    assert.equal(booking.waiting_number, 1);
    assert.equal(booking.seat_id, null);
    assert.equal(
      isolated.db.prepare("SELECT COUNT(*) AS c FROM seat_holds WHERE hold_status = 'ACTIVE'").get().c,
      0
    );
  } finally {
    await isolated.close();
  }
});
