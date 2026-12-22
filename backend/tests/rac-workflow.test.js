import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers.js';

let ctx;
test.before(async () => { ctx = await startTestServer(); });
test.after(async () => { await ctx.close(); });

async function book(user, trainId = 1) {
  const hold = await ctx.request('POST', '/api/bookings', {
    body: { trainId }, cookie: user.cookie,
  });
  assert.equal(hold.status, 201, JSON.stringify(hold.data));
  if (!hold.data.requiresPayment) return hold.data;
  const pay = await ctx.request('POST', '/api/payments/upi', {
    body: { bookingId: hold.data.booking.id, upiPin: '1234' }, cookie: user.cookie,
  });
  assert.equal(pay.status, 200, JSON.stringify(pay.data));
  return { ...hold.data, booking: pay.data.booking };
}

async function fillTrain(trainId, count = 6) {
  const users = [];
  const bookings = [];
  for (let i = 0; i < count; i += 1) {
    const user = await ctx.register(`RAC Passenger ${i}`, `racp${i}@example.com`);
    const result = await book(user, trainId);
    users.push(user);
    bookings.push(result.booking);
  }
  return { users, bookings };
}

test('only the Side Lower confirmed passenger receives and accepts one RAC request', async () => {
  const { users, bookings } = await fillTrain(1, 6);
  const sideLowerIndex = bookings.findIndex((b) => b.berth_type === 'Side Lower');
  const otherIndex = bookings.findIndex((b) => b.berth_type !== 'Side Lower');
  assert.ok(sideLowerIndex >= 0 && otherIndex >= 0);
  const sideLowerUser = users[sideLowerIndex];
  const sideLowerBooking = bookings[sideLowerIndex];
  const otherConfirmedUser = users[otherIndex];

  const wait1 = await ctx.register('Wait One', 'wait-one@example.com');
  const wait2 = await ctx.register('Wait Two', 'wait-two@example.com');
  const w1 = (await book(wait1, 1)).booking;
  const w2 = (await book(wait2, 1)).booking;
  assert.equal(w1.booking_status, 'WAITLISTED');
  assert.equal(w2.booking_status, 'WAITLISTED');
  assert.equal(w1.waiting_number, 1);
  assert.equal(w2.waiting_number, 2);

  // Confirmed passenger cannot send an RAC request.
  const invalidSender = await ctx.request('POST', '/api/rac/requests', {
    body: { bookingId: sideLowerBooking.id }, cookie: sideLowerUser.cookie,
  });
  assert.equal(invalidSender.status, 409);

  // Both waiting passengers send requests to the Side Lower berth.
  const req1 = await ctx.request('POST', '/api/rac/requests', {
    body: { bookingId: w1.id }, cookie: wait1.cookie,
  });
  assert.equal(req1.status, 201, JSON.stringify(req1.data));
  assert.equal(req1.data.request.target_booking_id, sideLowerBooking.id);
  assert.equal(req1.data.request.target_user_id, sideLowerUser.user.id);

  const req2 = await ctx.request('POST', '/api/rac/requests', {
    body: { bookingId: w2.id }, cookie: wait2.cookie,
  });
  assert.equal(req2.status, 201);

  // Duplicate pending request is blocked.
  const dup = await ctx.request('POST', '/api/rac/requests', {
    body: { bookingId: w1.id }, cookie: wait1.cookie,
  });
  assert.equal(dup.status, 409);

  // Confirmed passenger on a non-Side-Lower berth cannot accept.
  const wrongResponder = await ctx.request('POST', `/api/rac/requests/${req1.data.request.id}/respond`, {
    body: { action: 'ACCEPT' }, cookie: otherConfirmedUser.cookie,
  });
  assert.equal(wrongResponder.status, 403);

  const beforeDel = ctx.fakeRedis.stats.del;
  const accepted = await ctx.request('POST', `/api/rac/requests/${req1.data.request.id}/respond`, {
    body: { action: 'ACCEPT' }, cookie: sideLowerUser.cookie,
  });
  assert.equal(accepted.status, 200, JSON.stringify(accepted.data));
  assert.equal(accepted.data.request.status, 'ACCEPTED');
  assert.ok(ctx.fakeRedis.stats.del > beforeDel);

  const b1 = ctx.db.prepare('SELECT booking_status, seat_id FROM bookings WHERE id = ?').get(w1.id);
  const bTarget = ctx.db.prepare('SELECT booking_status, seat_id FROM bookings WHERE id = ?').get(sideLowerBooking.id);
  assert.equal(b1.booking_status, 'RAC_CONFIRMED');
  assert.equal(bTarget.booking_status, 'RAC_CONFIRMED');
  assert.equal(b1.seat_id, sideLowerBooking.seat_id);
  assert.equal(bTarget.seat_id, sideLowerBooking.seat_id);

  const pair = ctx.db.prepare("SELECT * FROM rac_pairs WHERE status = 'ACTIVE'").all();
  assert.equal(pair.length, 1);
  assert.equal(pair[0].confirmed_booking_id, sideLowerBooking.id);
  assert.equal(pair[0].waiting_booking_id, w1.id);

  // Sibling pending request is invalidated; second acceptance cannot succeed.
  const sibling = ctx.db.prepare('SELECT status FROM rac_requests WHERE id = ?').get(req2.data.request.id);
  assert.equal(sibling.status, 'INVALIDATED');
  const secondAccept = await ctx.request('POST', `/api/rac/requests/${req2.data.request.id}/respond`, {
    body: { action: 'ACCEPT' }, cookie: sideLowerUser.cookie,
  });
  assert.equal(secondAccept.status, 409);

  const thirdWait = await ctx.register('Wait Three', 'wait-three@example.com');
  const w3 = (await book(thirdWait, 1)).booking;
  const blocked = await ctx.request('POST', '/api/rac/requests', {
    body: { bookingId: w3.id }, cookie: thirdWait.cookie,
  });
  assert.equal(blocked.status, 409);
  assert.equal(blocked.data.error.code, 'RAC_SEAT_FULL');

  const monitor = await ctx.request('GET', '/api/supervisor/rac', { cookie: ctx.supervisor.cookie });
  assert.equal(monitor.status, 200);
  assert.equal(monitor.data.active_pairs.length, 1);
  // req1 (ACCEPTED) + req2 (INVALIDATED); w3 is blocked before a row is created.
  assert.ok(monitor.data.requests.length >= 2);
});

test('rejecting an RAC request preserves the waiting-list position', async () => {
  const isolated = await startTestServer();
  try {
    const users = [];
    const bookings = [];
    for (let i = 0; i < 6; i += 1) {
      const u = await isolated.register(`RJ U${i}`, `rju${i}@example.com`);
      const h = await isolated.request('POST', '/api/bookings', { body: { trainId: 2 }, cookie: u.cookie });
      const p = await isolated.request('POST', '/api/payments/upi', {
        body: { bookingId: h.data.booking.id, upiPin: '1234' }, cookie: u.cookie,
      });
      users.push(u);
      bookings.push(p.data.booking);
    }
    const slIdx = bookings.findIndex((b) => b.berth_type === 'Side Lower');
    const waiter = await isolated.register('RJ Waiter', 'rj-waiter@example.com');
    const wl = await isolated.request('POST', '/api/bookings', { body: { trainId: 2 }, cookie: waiter.cookie });
    assert.equal(wl.data.booking.waiting_number, 1);

    const sent = await isolated.request('POST', '/api/rac/requests', {
      body: { bookingId: wl.data.booking.id }, cookie: waiter.cookie,
    });
    assert.equal(sent.status, 201);

    const rejected = await isolated.request('POST', `/api/rac/requests/${sent.data.request.id}/respond`, {
      body: { action: 'REJECT' }, cookie: users[slIdx].cookie,
    });
    assert.equal(rejected.status, 200);
    assert.equal(rejected.data.request.status, 'REJECTED');

    const booking = isolated.db.prepare('SELECT booking_status, waiting_number FROM bookings WHERE id = ?')
      .get(wl.data.booking.id);
    assert.equal(booking.booking_status, 'WAITLISTED');
    assert.equal(booking.waiting_number, 1);

    // Customer may send another request after rejection.
    const resent = await isolated.request('POST', '/api/rac/requests', {
      body: { bookingId: wl.data.booking.id }, cookie: waiter.cookie,
    });
    assert.equal(resent.status, 201);
  } finally {
    await isolated.close();
  }
});
