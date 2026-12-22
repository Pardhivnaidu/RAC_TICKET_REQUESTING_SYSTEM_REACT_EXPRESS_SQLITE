import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { initializeDatabase } from '../config/database.js';
import { createRedisService } from '../services/redisService.js';
import * as trainService from '../services/trainService.js';
import { createBooking, completePayment, cancelBooking, expireStaleHolds } from '../services/bookingService.js';
import { sendRacRequest, respondToRacRequest } from '../services/racService.js';
import { recordEvent } from '../services/sagaService.js';

function makeFakeRedis() {
  const store = new Map();
  const calls = { get: 0, set: 0, del: 0, scan: 0 };
  const sets = [];
  const client = {
    status: 'ready',
    async get(key) {
      calls.get += 1;
      return store.has(key) ? store.get(key).value : null;
    },
    async set(key, value, mode, ttl) {
      calls.set += 1;
      if (mode !== 'EX') throw new Error('Expected EX expiry mode');
      store.set(key, { value: String(value), ttl: Number(ttl) });
      sets.push({ key, value: String(value), ttl: Number(ttl) });
      return 'OK';
    },
    async del(...keys) {
      const flat = keys.flat();
      calls.del += 1;
      let n = 0;
      for (const k of flat) {
        if (store.delete(k)) n += 1;
      }
      return n;
    },
    async scan(cursor, _match, pattern, _count, _countValue) {
      calls.scan += 1;
      // simple single-pass scan for tests
      const regex = new RegExp('^' + String(pattern).replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$');
      const keys = [...store.keys()].filter((k) => regex.test(k));
      return ['0', cursor === '0' ? keys : []];
    },
  };
  const handle = {
    client,
    ttlSeconds: 30,
    isAvailable: () => client.status === 'ready',
  };
  return { store, calls, sets, client, handle };
}

function makeTestDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rac-redis-test-'));
  const dbPath = path.join(dir, 'test.sqlite');
  const db = initializeDatabase(dbPath);
  return { db, dbPath, dir };
}

function makeDeps(fakeRedis) {
  const { db } = makeTestDb();
  const cache = createRedisService(fakeRedis.handle);
  return { db, cache, fakeRedis };
}

async function cleanupDb(db) {
  try { db.close(); } catch { /* ignore */ }
}

test('cache miss queries SQLite then stores result in Redis with TTL', async () => {
  const fake = makeFakeRedis();
  const { db, cache } = makeDeps(fake);

  const result = await trainService.getTrainAvailability(1, { db, cache });

  assert.equal(result.cache, 'MISS');
  assert.equal(result.data.trainId, 1);
  assert.equal(result.data.availableSeats, 6);
  assert.equal(result.data.waitingListCount, 0);

  // Stored in Redis.
  assert.equal(fake.calls.set >= 1, true);
  const availabilitySet = fake.sets.find((s) => s.key === 'train:availability:1');
  assert.ok(availabilitySet, 'availability key should be stored');
  assert.equal(availabilitySet.ttl, 30);
  const parsed = JSON.parse(availabilitySet.value);
  assert.equal(parsed.available_count, 6);
  assert.equal(parsed.waitingListCount, 0);

  await cleanupDb(db);
});

test('cache hit returns cached value without querying SQLite', async () => {
  const fake = makeFakeRedis();
  const { db, cache } = makeDeps(fake);

  const first = await trainService.getTrainAvailability(1, { db, cache });
  assert.equal(first.cache, 'MISS');
  const getCallsAfterMiss = fake.calls.get;

  // Sabotage DB to prove the second read does not touch SQLite.
  db.close();

  const second = await trainService.getTrainAvailability(1, { db, cache });
  assert.equal(second.cache, 'HIT');
  assert.equal(second.data.available_count, 6);
  assert.equal(fake.calls.get, getCallsAfterMiss + 1);
  assert.equal(fake.calls.set, 1, 'no second Redis write on hit');
});

test('Redis unavailable falls back to SQLite (no throw)', async () => {
  const { db } = makeTestDb();
  const brokenHandle = {
    client: {
      status: 'end',
      async get() { throw new Error('redis down'); },
      async set() { throw new Error('redis down'); },
      async del() { throw new Error('redis down'); },
      async scan() { throw new Error('redis down'); },
    },
    ttlSeconds: 30,
    isAvailable: () => false,
  };
  const cache = createRedisService(brokenHandle);

  const result = await trainService.getTrainAvailability(1, { db, cache });
  assert.equal(result.cache, 'BYPASS');
  assert.equal(result.data.available_count, 6);
  assert.equal(result.data.train.train_number, '12345');

  await cleanupDb(db);
});

test('JSON cache parsing returns the stored object', async () => {
  const fake = makeFakeRedis();
  const { db, cache } = makeDeps(fake);
  const key = 'train:total-seats:1';
  await fake.handle.client.set(key, JSON.stringify({ trainId: 1, totalSeats: 6 }), 'EX', 30);

  const result = await cache.getOrLoad(key, async () => ({ trainId: 1, totalSeats: 999 }));
  assert.equal(result.cache, 'HIT');
  assert.deepEqual(result.data, { trainId: 1, totalSeats: 6 });

  await cleanupDb(db);
});

test('TTL is applied when storing cache entries', async () => {
  const fake = makeFakeRedis();
  const { db } = makeTestDb();
  const cache = createRedisService({ ...fake.handle, ttlSeconds: 15 });

  await trainService.getWaitingListCount(1, { db, cache });
  const entry = fake.sets.find((s) => s.key === 'train:waiting-count:1');
  assert.ok(entry);
  assert.equal(entry.ttl, 15);
  const parsed = JSON.parse(entry.value);
  assert.equal(parsed.waitingListCount, 0);

  await cleanupDb(db);
});

test('search uses normalized source/destination keys', async () => {
  const fake = makeFakeRedis();
  const { db, cache } = makeDeps(fake);

  const res = await trainService.searchTrains({ source: ' Bhubaneswar ', destination: 'NEW DELHI ' }, { db, cache });
  assert.equal(res.cache, 'MISS');
  assert.equal(res.key, 'train:search:bhubaneswar:new-delhi');
  assert.ok(fake.sets.some((s) => s.key === 'train:search:bhubaneswar:new-delhi'));

  await cleanupDb(db);
});

test('cache invalidation after confirmed booking clears availability/search keys', async () => {
  const fake = makeFakeRedis();
  const { db, cache } = makeDeps(fake);
  const deps = { db, cache };

  // Seed cache entries.
  await trainService.getTrainAvailability(1, deps);
  await trainService.searchTrains({ source: 'Bhubaneswar', destination: 'New Delhi' }, deps);
  assert.equal(fake.store.has('train:availability:1'), true);

  // Create user and confirm a booking.
  const userId = db.prepare("INSERT INTO users (name,email,password_hash,role) VALUES ('User One','u@test.com','x','CUSTOMER')").run().lastInsertRowid;
  const hold = await createBooking(deps, { userId, trainId: 1, idempotencyKey: 'k1' });
  assert.equal(hold.mode, 'HOLD');

  // Hold creation should have invalidated availability.
  assert.equal(fake.store.has('train:availability:1'), false);

  // Re-cache, then complete payment (confirmation).
  await trainService.getTrainAvailability(1, deps);
  assert.equal(fake.store.has('train:availability:1'), true);

  const paid = await completePayment(deps, { userId, bookingId: hold.booking.id, upiPin: '1234' });
  assert.equal(paid.status, 'SUCCESS');
  assert.equal(fake.store.has('train:availability:1'), false);
  assert.equal([...fake.store.keys()].some((k) => k.startsWith('train:search:')), false);

  await cleanupDb(db);
});

test('cache invalidation after hold release (failed payment)', async () => {
  const fake = makeFakeRedis();
  const { db, cache } = makeDeps(fake);
  const deps = { db, cache };

  const userId = db.prepare("INSERT INTO users (name,email,password_hash,role) VALUES ('U2','u2@test.com','x','CUSTOMER')").run().lastInsertRowid;
  const hold = await createBooking(deps, { userId, trainId: 1, idempotencyKey: 'k2' });
  await trainService.getTrainAvailability(1, deps);
  assert.equal(fake.store.has('train:availability:1'), true);

  const result = await completePayment(deps, { userId, bookingId: hold.booking.id, upiPin: '1234', simulateFailure: true });
  assert.equal(result.status, 'FAILED');
  assert.equal(fake.store.has('train:availability:1'), false);

  await cleanupDb(db);
});

test('cache invalidation after cancellation', async () => {
  const fake = makeFakeRedis();
  const { db, cache } = makeDeps(fake);
  const deps = { db, cache };

  const userId = db.prepare("INSERT INTO users (name,email,password_hash,role) VALUES ('U3','u3@test.com','x','CUSTOMER')").run().lastInsertRowid;
  const hold = await createBooking(deps, { userId, trainId: 1, idempotencyKey: 'k3' });
  await completePayment(deps, { userId, bookingId: hold.booking.id, upiPin: '1234' });

  await trainService.getTrainAvailability(1, deps);
  assert.equal(fake.store.has('train:availability:1'), true);

  await cancelBooking(deps, { bookingId: hold.booking.id, userId, isSupervisor: false });
  assert.equal(fake.store.has('train:availability:1'), false);

  await cleanupDb(db);
});

test('cache invalidation after RAC conversion', async () => {
  const fake = makeFakeRedis();
  const { db, cache } = makeDeps(fake);
  const deps = { db, cache };

  // Fill all 6 seats for train 1.
  const ids = [];
  for (let i = 0; i < 6; i++) {
    ids.push(db.prepare(`INSERT INTO users (name,email,password_hash,role) VALUES ('U${i}','u${i}@rac.com','x','CUSTOMER')`).run().lastInsertRowid);
  }
  const confirmedHolds = [];
  for (let i = 0; i < 6; i++) {
    const h = await createBooking(deps, { userId: ids[i], trainId: 1, idempotencyKey: `rac-${i}` });
    assert.equal(h.mode, 'HOLD');
    confirmedHolds.push(h);
  }
  for (let i = 0; i < 6; i++) {
    await completePayment(deps, { userId: ids[i], bookingId: confirmedHolds[i].booking.id, upiPin: '1234' });
  }
  // 7th user becomes waitlisted.
  const waiterId = db.prepare("INSERT INTO users (name,email,password_hash,role) VALUES ('Waiter','waiter@rac.com','x','CUSTOMER')").run().lastInsertRowid;
  const waitBooking = await createBooking(deps, { userId: waiterId, trainId: 1, idempotencyKey: 'rac-wait' });
  assert.equal(waitBooking.mode, 'WAITLIST');

  // Side lower confirmed passenger is whoever got seat 4 (Side Lower). Find them.
  const sideLowerBooking = db.prepare(`
    SELECT b.* FROM bookings b JOIN seats s ON s.id = b.seat_id
    WHERE b.train_id = 1 AND b.booking_status = 'CONFIRMED' AND s.berth_type = 'Side Lower'
  `).get();
  assert.ok(sideLowerBooking);

  // Cache then send RAC request.
  await trainService.getTrainAvailability(1, deps);
  assert.equal(fake.store.has('train:availability:1'), true);
  const request = await sendRacRequest(deps, { userId: waiterId, bookingId: waitBooking.booking.id });
  assert.equal(fake.store.has('train:availability:1'), false, 'RAC request should invalidate');

  // Cache then accept RAC request.
  await trainService.getTrainAvailability(1, deps);
  assert.equal(fake.store.has('train:availability:1'), true);
  const accepted = await respondToRacRequest(deps, { userId: sideLowerBooking.user_id, requestId: request.id, action: 'ACCEPT' });
  assert.equal(accepted.status, 'ACCEPTED');
  assert.equal(fake.store.has('train:availability:1'), false, 'RAC conversion should invalidate');

  await cleanupDb(db);
});

test('Redis is not used for booking confirmation or payment confirmation', async () => {
  const fake = makeFakeRedis();
  const { db, cache } = makeDeps(fake);
  const deps = { db, cache };

  // Pre-cache availability.
  await trainService.getTrainAvailability(1, deps);
  const getsAfterPrime = fake.calls.get;
  const setsAfterPrime = fake.calls.set;

  const userId = db.prepare("INSERT INTO users (name,email,password_hash,role) VALUES ('Pay','pay@test.com','x','CUSTOMER')").run().lastInsertRowid;
  const hold = await createBooking(deps, { userId, trainId: 1, idempotencyKey: 'pay-1' });

  // The booking logic should not read availability from Redis; it uses SQLite tx.
  // It may invalidate (DEL) after commit, but must not GET availability keys to decide booking.
  const availabilityGets = fake.sets.length; // not a direct proxy; use store/call inspection below.
  // Confirm no availability GET was used for the booking decision beyond invalidation side effects.
  // createBooking does not call cache.getOrLoad at all.
  assert.equal(hold.mode, 'HOLD');

  const paid = await completePayment(deps, { userId, bookingId: hold.booking.id, upiPin: '1234' });
  assert.equal(paid.status, 'SUCCESS');

  // Ensure no cache reads were performed by booking/payment (only the initial prime did a GET miss).
  assert.equal(fake.calls.get, getsAfterPrime);

  // Booking/payment may invalidate keys (DEL) - that's fine. But they must not SET availability caches.
  const postPrimeSets = fake.sets.slice(setsAfterPrime);
  const bookingSetKeys = postPrimeSets.map((s) => s.key);
  assert.equal(bookingSetKeys.some((k) => k.startsWith('train:availability:')), false);
  assert.equal(bookingSetKeys.some((k) => k.startsWith('train:search:')), false);

  await cleanupDb(db);
});

test('expired hold release invalidates cached availability', async () => {
  const fake = makeFakeRedis();
  const { db, cache } = makeDeps(fake);
  const deps = { db, cache };

  const userId = db.prepare("INSERT INTO users (name,email,password_hash,role) VALUES ('Exp','exp@test.com','x','CUSTOMER')").run().lastInsertRowid;
  const hold = await createBooking(deps, { userId, trainId: 1, idempotencyKey: 'exp-1' });
  assert.equal(hold.mode, 'HOLD');

  // Force-expire the hold.
  db.prepare("UPDATE seat_holds SET expires_at = datetime('now', '-120 seconds') WHERE booking_id = ?").run(hold.booking.id);

  await trainService.getTrainAvailability(1, deps);
  assert.equal(fake.store.has('train:availability:1'), true);

  const result = await expireStaleHolds(deps);
  assert.equal(result.expiredCount, 1);
  assert.equal(fake.store.has('train:availability:1'), false);

  await cleanupDb(db);
});

