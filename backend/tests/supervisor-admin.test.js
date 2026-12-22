import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers.js';

let ctx;
test.before(async () => { ctx = await startTestServer(); });
test.after(async () => { await ctx.close(); });

const sup = () => ({ cookie: ctx.supervisor.cookie });

async function book(user, trainId = 1) {
  const hold = await ctx.request('POST', '/api/bookings', {
    body: { trainId }, cookie: user.cookie,
  });
  assert.equal(hold.status, 201, JSON.stringify(hold.data));
  if (!hold.data.requiresPayment) return hold.data.booking;
  const pay = await ctx.request('POST', '/api/payments/upi', {
    body: { bookingId: hold.data.booking.id, upiPin: '1234' }, cookie: user.cookie,
  });
  assert.equal(pay.status, 200, JSON.stringify(pay.data));
  return pay.data.booking;
}

test('supervisor can create a train, change capacity beyond 6 seats, and audit every change', async () => {
  const created = await ctx.request('POST', '/api/supervisor/trains', {
    body: {
      train_number: '90001',
      train_name: 'Capacity Express',
      source: 'Puri',
      destination: 'Howrah',
      departure_time: '06:00 AM',
      arrival_time: '02:00 PM',
      total_seats: 10,
      fare: 320,
    },
    ...sup(),
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const trainId = created.data.train.id;
  assert.equal(created.data.train.total_seats, 10);
  assert.equal(created.data.train.sales_status, 'OPEN');
  assert.equal(created.data.train.seats.length, 10);
  assert.equal(created.data.train.seats.filter((s) => s.berth_type === 'Side Lower').length, 1);

  const grown = await ctx.request('PATCH', `/api/supervisor/trains/${trainId}/capacity`, {
    body: { total_seats: 12, reason: 'Festival rush' }, ...sup(),
  });
  assert.equal(grown.status, 200, JSON.stringify(grown.data));
  assert.equal(grown.data.seats.length, 12);
  assert.equal(grown.data.train.total_seats, 12);

  const shrunk = await ctx.request('PATCH', `/api/supervisor/trains/${trainId}/capacity`, {
    body: { total_seats: 8 }, ...sup(),
  });
  assert.equal(shrunk.status, 200, JSON.stringify(shrunk.data));
  assert.equal(shrunk.data.seats.length, 8);
  assert.equal(shrunk.data.seats.filter((s) => s.berth_type === 'Side Lower').length, 1);

  const audit = await ctx.request('GET', '/api/supervisor/audit?action=TRAIN_CAPACITY_CHANGED', sup());
  assert.equal(audit.status, 200);
  assert.equal(audit.data.logs.length, 2);
  assert.equal(audit.data.logs[0].actor_email, 'supervisor@rac.local');
  assert.equal(audit.data.logs[0].details.to, 8);
});

test('sales suspension blocks new bookings; resume reopens sales; retire requires no active bookings', async () => {
  const user = await ctx.register('Sales User', 'sales@example.com');

  const suspend = await ctx.request('PATCH', '/api/supervisor/trains/2/status', {
    body: { sales_status: 'SUSPENDED', reason: 'Maintenance' }, ...sup(),
  });
  assert.equal(suspend.status, 200);
  assert.equal(suspend.data.train.sales_status, 'SUSPENDED');

  const blocked = await ctx.request('POST', '/api/bookings', {
    body: { trainId: 2 }, cookie: user.cookie,
  });
  assert.equal(blocked.status, 409);
  assert.equal(blocked.data.error.code, 'SALES_CLOSED');

  const resume = await ctx.request('PATCH', '/api/supervisor/trains/2/status', {
    body: { sales_status: 'OPEN' }, ...sup(),
  });
  assert.equal(resume.status, 200);
  const booking = await book(user, 2);
  assert.equal(booking.booking_status, 'CONFIRMED');

  const retireBlocked = await ctx.request('PATCH', '/api/supervisor/trains/2/status', {
    body: { sales_status: 'RETIRED' }, ...sup(),
  });
  assert.equal(retireBlocked.status, 409);

  await ctx.request('POST', `/api/bookings/${booking.id}/cancel`, { cookie: user.cookie });
  const retired = await ctx.request('PATCH', '/api/supervisor/trains/2/status', {
    body: { sales_status: 'RETIRED', reason: 'Service withdrawn' }, ...sup(),
  });
  assert.equal(retired.status, 200);
  assert.equal(retired.data.train.sales_status, 'RETIRED');
  const blockedAgain = await ctx.request('POST', '/api/bookings', {
    body: { trainId: 2 }, cookie: user.cookie,
  });
  assert.equal(blockedAgain.status, 409);
});

test('booking detail, supervisor cancellation with promotion, and customer support actions', async () => {
  const users = await Promise.all(
    Array.from({ length: 8 }, (_, i) => ctx.register(`Detail ${i}`, `detail${i}@example.com`))
  );
  const confirmed = [];
  for (let i = 0; i < 6; i += 1) confirmed.push(await book(users[i], 1));
  const wl = await book(users[6], 1);
  assert.equal(wl.booking_status, 'WAITLISTED');

  const detail = await ctx.request('GET', `/api/supervisor/bookings/${confirmed[0].id}`, sup());
  assert.equal(detail.status, 200, JSON.stringify(detail.data));
  assert.equal(detail.data.booking.booking_reference, confirmed[0].booking_reference);
  assert.ok(detail.data.user.email === users[0].user.email);
  assert.ok(detail.data.payments.length >= 1);
  assert.ok(detail.data.saga.events.length >= 5);
  assert.ok(detail.data.timeline.length >= 5);

  const support = await ctx.request('POST', `/api/supervisor/users/${users[0].user.id}/support`, {
    body: { note: 'Refund query resolved by phone' }, ...sup(),
  });
  assert.equal(support.status, 200);
  assert.ok(support.data.audit_logs.some((l) => l.action === 'CUSTOMER_SUPPORT'));

  const cancelled = await ctx.request('POST', `/api/supervisor/bookings/${confirmed[0].id}/cancel`, {
    body: { reason: 'Passenger requested supervisor cancellation' }, ...sup(),
  });
  assert.equal(cancelled.status, 200, JSON.stringify(cancelled.data));
  assert.equal(cancelled.data.cancelled.booking_status, 'CANCELLED');
  assert.equal(cancelled.data.promoted.id, wl.id);
  assert.equal(cancelled.data.promoted.booking_status, 'PAYMENT_PENDING');

  const searchAudit = await ctx.request('GET', '/api/supervisor/audit?q=Passenger%20requested', sup());
  assert.equal(searchAudit.status, 200);
  assert.equal(searchAudit.data.logs.length, 1);
  assert.equal(searchAudit.data.logs[0].action, 'BOOKING_CANCELLED');
  assert.equal(searchAudit.data.logs[0].details.promoted_reference, wl.booking_reference);
});

test('user management: search, history, account suspension/reactivation, filtered operational tables', async () => {
  const user = await ctx.register('Issue User', 'issue@example.com');
  const created = await book(user, 1);
  assert.ok(created.id > 0);

  const searched = await ctx.request('GET', '/api/supervisor/users?q=issue@example.com', sup());
  assert.equal(searched.status, 200);
  assert.equal(searched.data.users.length, 1);
  assert.equal(searched.data.users[0].total_bookings, 1);

  const history = await ctx.request('GET', `/api/supervisor/users/${user.user.id}`, sup());
  assert.equal(history.status, 200);
  assert.equal(history.data.bookings.length, 1);
  assert.ok(Array.isArray(history.data.user.issues));
  assert.ok(Array.isArray(history.data.rac.received));

  const suspended = await ctx.request('PATCH', `/api/supervisor/users/${user.user.id}/status`, {
    body: { status: 'SUSPENDED', reason: 'Fraud review' }, ...sup(),
  });
  assert.equal(suspended.status, 200);
  assert.equal(suspended.data.user.status, 'SUSPENDED');

  const loginBlocked = await ctx.request('POST', '/api/auth/login', {
    body: { email: 'issue@example.com', password: 'Pass@1234' },
  });
  assert.equal(loginBlocked.status, 401);
  const cookieBlocked = await ctx.request('GET', '/api/bookings', { cookie: user.cookie });
  assert.equal(cookieBlocked.status, 401);

  const selfSuspend = await ctx.request('PATCH', `/api/supervisor/users/${ctx.supervisor.user.id}/status`, {
    body: { status: 'SUSPENDED' }, ...sup(),
  });
  assert.equal(selfSuspend.status, 409);

  const activated = await ctx.request('PATCH', `/api/supervisor/users/${user.user.id}/status`, {
    body: { status: 'ACTIVE' }, ...sup(),
  });
  assert.equal(activated.status, 200);
  const loginOk = await ctx.request('POST', '/api/auth/login', {
    body: { email: 'issue@example.com', password: 'Pass@1234' },
  });
  assert.equal(loginOk.status, 200);

  const paged = await ctx.request('GET', '/api/supervisor/bookings?page=1&pageSize=2', sup());
  assert.equal(paged.status, 200);
  assert.equal(paged.data.bookings.length, 2);
  assert.equal(paged.data.pagination.pageSize, 2);
  assert.ok(paged.data.pagination.total >= 8);
  assert.ok(paged.data.pagination.totalPages >= 4);

  const filtered = await ctx.request('GET', '/api/supervisor/bookings?status=CONFIRMED&q=detail0', sup());
  assert.equal(filtered.status, 200);
  assert.ok(filtered.data.bookings.every((b) => b.booking_status === 'CONFIRMED'));

  const pagedPayments = await ctx.request('GET', '/api/supervisor/payments?page=1&pageSize=3', sup());
  assert.equal(pagedPayments.data.payments.length, 3);
  assert.equal(pagedPayments.data.pagination.pageSize, 3);

  const pagedTransactions = await ctx.request('GET', '/api/supervisor/transactions?page=1&pageSize=3', sup());
  assert.equal(pagedTransactions.data.transactions.length, 3);
  assert.equal(pagedTransactions.data.pagination.pageSize, 3);
});

test('queue/RAC administration can invalidate, accept, and end an active pair', async () => {
  const isolated = await startTestServer();
  try {
    const users = await Promise.all(
      Array.from({ length: 7 }, (_, i) => isolated.register(`Queue ${i}`, `queue${i}@example.com`))
    );
    const bookings = [];
    for (let i = 0; i < 6; i += 1) {
      const h = await isolated.request('POST', '/api/bookings', {
        body: { trainId: 1 }, cookie: users[i].cookie,
      });
      const p = await isolated.request('POST', '/api/payments/upi', {
        body: { bookingId: h.data.booking.id, upiPin: '1234' }, cookie: users[i].cookie,
      });
      bookings.push(p.data.booking);
    }
    const wl = await isolated.request('POST', '/api/bookings', {
      body: { trainId: 1 }, cookie: users[6].cookie,
    });
    const waitingBooking = wl.data.booking;
    assert.equal(waitingBooking.waiting_number, 1);

    const req1 = await isolated.request('POST', '/api/rac/requests', {
      body: { bookingId: waitingBooking.id }, cookie: users[6].cookie,
    });
    assert.equal(req1.status, 201);
    const invalidated = await isolated.request(
      'POST', `/api/supervisor/rac/requests/${req1.data.request.id}/resolve`,
      { body: { resolution: 'INVALIDATE', reason: 'Stale request' }, cookie: isolated.supervisor.cookie }
    );
    assert.equal(invalidated.status, 200);
    assert.equal(invalidated.data.request.status, 'INVALIDATED');

    const req2 = await isolated.request('POST', '/api/rac/requests', {
      body: { bookingId: waitingBooking.id }, cookie: users[6].cookie,
    });
    assert.equal(req2.status, 201);
    const accepted = await isolated.request(
      'POST', `/api/supervisor/rac/requests/${req2.data.request.id}/resolve`,
      { body: { resolution: 'ACCEPT', reason: 'Manual approval' }, cookie: isolated.supervisor.cookie }
    );
    assert.equal(accepted.status, 200, JSON.stringify(accepted.data));
    assert.equal(accepted.data.request.status, 'ACCEPTED');

    const rac = await isolated.request('GET', '/api/supervisor/rac', { cookie: isolated.supervisor.cookie });
    assert.equal(rac.data.active_pairs.length, 1);
    const pairId = rac.data.active_pairs[0].id;

    const ended = await isolated.request(
      'POST', `/api/supervisor/rac/pairs/${pairId}/end`,
      { body: { reason: 'Administrative review' }, cookie: isolated.supervisor.cookie }
    );
    assert.equal(ended.status, 200);
    assert.equal(ended.data.pair.status, 'ENDED');

    const backOnWaiting = isolated.db.prepare(
      'SELECT booking_status, waiting_number, seat_id FROM bookings WHERE id = ?'
    ).get(waitingBooking.id);
    assert.equal(backOnWaiting.booking_status, 'WAITLISTED');
    assert.equal(backOnWaiting.waiting_number, 1);
    assert.equal(backOnWaiting.seat_id, null);

    const audit = await isolated.request('GET', '/api/supervisor/audit?entityType=RAC_REQUEST', {
      cookie: isolated.supervisor.cookie,
    });
    assert.ok(audit.data.logs.some((l) => l.action === 'RAC_REQUEST_RESOLVED'));
  } finally {
    await isolated.close();
  }
});
