import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers.js';

let ctx;
test.before(async () => { ctx = await startTestServer(); });
test.after(async () => { await ctx.close(); });

async function makeUser(i) {
  return ctx.register(`Passenger ${i}`, `p${i}@example.com`);
}

async function bookAndPay(user, trainId, idempotencyKey) {
  const hold = await ctx.request('POST', '/api/bookings', {
    body: { trainId },
    cookie: user.cookie,
    headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {},
  });
  assert.equal(hold.status, 201, JSON.stringify(hold.data));
  if (!hold.data.requiresPayment) return hold.data;
  const pay = await ctx.request('POST', '/api/payments/upi', {
    body: { bookingId: hold.data.booking.id, upiPin: '1234' },
    cookie: user.cookie,
  });
  assert.equal(pay.status, 200, JSON.stringify(pay.data));
  return { ...hold.data, booking: pay.data.booking };
}

test('two seeded trains each have six unique seats including one Side Lower', async () => {
  const sup = await ctx.request('GET', '/api/supervisor/trains', { cookie: ctx.supervisor.cookie });
  assert.equal(sup.status, 200);
  assert.deepEqual(sup.data.trains.map((t) => t.train_number), ['12345', '54321']);
  assert.equal(sup.data.trains[0].train_name, 'Bhubaneswar Express');
  assert.equal(sup.data.trains[1].train_name, 'Visakhapatnam Express');

  const seats = await ctx.request('GET', '/api/supervisor/seats', { cookie: ctx.supervisor.cookie });
  assert.equal(seats.data.seats.length, 12);
  for (const trainId of [1, 2]) {
    const trainSeats = seats.data.seats.filter((s) => s.train_id === trainId);
    assert.equal(trainSeats.length, 6);
    assert.equal(new Set(trainSeats.map((s) => s.berth_type)).size, 6);
    assert.equal(trainSeats.filter((s) => s.berth_type === 'Side Lower').length, 1);
  }
});

test('booking all six seats waitlists the 7th and 8th customers sequentially', async () => {
  const users = await Promise.all(Array.from({ length: 8 }, (_, i) => makeUser(i + 10)));
  for (let i = 0; i < 6; i += 1) {
    const result = await bookAndPay(users[i], 1);
    assert.equal(result.booking.booking_status, 'CONFIRMED');
  }
  const seventh = await bookAndPay(users[6], 1);
  assert.equal(seventh.booking.booking_status, 'WAITLISTED');
  assert.equal(seventh.booking.waiting_number, 1);
  assert.equal(seventh.booking.seat_id, null);
  assert.equal(seventh.requiresPayment, false);

  const eighth = await bookAndPay(users[7], 1);
  assert.equal(eighth.booking.booking_status, 'WAITLISTED');
  assert.equal(eighth.booking.waiting_number, 2);

  const train = ctx.db.prepare('SELECT waiting_counter FROM trains WHERE id = 1').get();
  assert.equal(train.waiting_counter, 2);
});

test('duplicate active booking and idempotency key behave correctly', async () => {
  const user = await makeUser(30);
  const key = 'idem-key-passenger-30';
  const first = await bookAndPay(user, 2, key);
  const replay = await ctx.request('POST', '/api/bookings', {
    body: { trainId: 2 },
    cookie: user.cookie,
    headers: { 'Idempotency-Key': key },
  });
  assert.equal(replay.status, 200);
  assert.equal(replay.data.idempotentReplay, true);
  assert.equal(replay.data.booking.id, first.booking.id);

  const dup = await ctx.request('POST', '/api/bookings', {
    body: { trainId: 2 },
    cookie: user.cookie,
    headers: { 'Idempotency-Key': 'different-key-30' },
  });
  assert.equal(dup.status, 409);
  assert.equal(dup.data.error.code, 'DUPLICATE_BOOKING');
});

test('simultaneous requests for the final seat produce exactly one confirmed booking', async () => {
  for (let round = 0; round < 6; round += 1) {
    const isolated = await startTestServer();
    try {
      const users = await Promise.all(
        Array.from({ length: 7 }, (_, i) => isolated.register(`R${round}U${i}`, `r${round}u${i}@example.com`))
      );
      // Fill 5 seats sequentially.
      for (let i = 0; i < 5; i += 1) {
        const hold = await isolated.request('POST', '/api/bookings', {
          body: { trainId: 1 }, cookie: users[i].cookie,
        });
        assert.equal(hold.status, 201);
        const pay = await isolated.request('POST', '/api/payments/upi', {
          body: { bookingId: hold.data.booking.id, upiPin: '1234' }, cookie: users[i].cookie,
        });
        assert.equal(pay.status, 200);
      }

      // Two passengers race for the 6th and final seat.
      const [a, b] = await Promise.all([
        isolated.request('POST', '/api/bookings', { body: { trainId: 1 }, cookie: users[5].cookie }),
        isolated.request('POST', '/api/bookings', { body: { trainId: 1 }, cookie: users[6].cookie }),
      ]);
      assert.equal(a.status, 201, JSON.stringify(a.data));
      assert.equal(b.status, 201, JSON.stringify(b.data));
      assert.equal([a.data.requiresPayment, b.data.requiresPayment].filter(Boolean).length, 1);

      const winner = a.data.requiresPayment ? { res: a, user: users[5] } : { res: b, user: users[6] };
      const pay = await isolated.request('POST', '/api/payments/upi', {
        body: { bookingId: winner.res.data.booking.id, upiPin: '1234' },
        cookie: winner.user.cookie,
      });
      assert.equal(pay.status, 200);

      const confirmed = isolated.db.prepare(`
        SELECT * FROM bookings WHERE train_id = 1 AND booking_status = 'CONFIRMED'
      `).all();
      assert.equal(confirmed.length, 6);
      assert.equal(new Set(confirmed.map((c) => c.seat_id)).size, 6, 'No seat can be double-booked');
      const activeHolds = isolated.db.prepare("SELECT * FROM seat_holds WHERE hold_status = 'ACTIVE'").all();
      assert.equal(activeHolds.length, 0);
      const waitlisted = isolated.db.prepare(`
        SELECT * FROM bookings WHERE train_id = 1 AND booking_status = 'WAITLISTED'
      `).all();
      assert.equal(waitlisted.length, 1);
    } finally {
      await isolated.close();
    }
  }
});
