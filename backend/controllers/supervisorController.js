import { getDb, withImmediateTransaction, buildBerthPlan } from '../config/database.js';
import { getCache } from '../config/cache.js';
import { findAllBookings, findBookingById, findBookingsByUser, toBookingDTO } from '../models/bookingModel.js';
import { findAllTrains, findTrainById, findTrainByNumber, getTrainAvailabilityFromDb } from '../models/trainModel.js';
import { findSeatById, findSeatsByTrain } from '../models/seatModel.js';
import { toPublicUser } from '../models/userModel.js';
import { cancelBooking, expireStaleHolds, getBookingSaga } from '../services/bookingService.js';
import {
  endRacPair,
  getActiveRacPairs,
  invalidateRacRequest,
  listAllRequests,
  listRequestsForUser,
  respondToRacRequest,
} from '../services/racService.js';
import { compensateSaga, getSagaWithEvents } from '../services/sagaService.js';
import { findAuditLogsForEntity, listAuditLogs, logAudit } from '../services/auditService.js';
import { likePattern, paginationMeta, parsePagination } from '../utils/pagination.js';
import { asyncHandler, badRequest, conflict, notFound } from '../utils/errors.js';

const deps = () => ({ db: getDb(), cache: getCache() });
const audit = (req, action, entityType, entityId, details) =>
  logAudit(getDb(), {
    actor: req.user,
    action,
    entityType,
    entityId,
    details: { ...details, reason: details.reason || req.body?.reason || undefined },
  });

const BERTH_TYPES = ['Lower', 'Middle', 'Upper', 'Side Lower', 'Side Upper', 'Back Lower'];

const BOOKING_SELECT = `
  SELECT b.*,
         u.name AS user_name, u.email AS user_email, u.status AS user_status,
         t.train_number, t.train_name, t.sales_status,
         s.seat_number, s.berth_type,
         rp.id AS rac_pair_id
  FROM bookings b
  JOIN users u ON u.id = b.user_id
  JOIN trains t ON t.id = b.train_id
  LEFT JOIN seats s ON s.id = b.seat_id
  LEFT JOIN rac_pairs rp
    ON rp.status = 'ACTIVE'
   AND (rp.confirmed_booking_id = b.id OR rp.waiting_booking_id = b.id)
`;

const USER_SELECT = `
  SELECT u.id, u.name, u.email, u.role, u.status, u.created_at,
         (SELECT COUNT(*) FROM bookings b WHERE b.user_id = u.id) AS total_bookings,
         (SELECT COUNT(*) FROM bookings b WHERE b.user_id = u.id
            AND b.booking_status IN ('CONFIRMED', 'WAITLISTED', 'RAC_CONFIRMED', 'PAYMENT_PENDING')) AS active_bookings,
         (SELECT COUNT(*) FROM bookings b WHERE b.user_id = u.id AND b.booking_status = 'PAYMENT_FAILED') AS failed_payments,
         (SELECT COUNT(*) FROM booking_transactions bt JOIN bookings b ON b.id = bt.booking_id
            WHERE b.user_id = u.id AND bt.transaction_status = 'FAILED') AS failed_sagas,
         (SELECT COUNT(*) FROM rac_requests r WHERE r.status = 'PENDING'
            AND (r.requester_id = u.id OR r.target_user_id = u.id)) AS pending_rac_requests,
         (SELECT COUNT(*) FROM seat_holds h WHERE h.user_id = u.id
            AND h.hold_status = 'ACTIVE' AND h.expires_at < datetime('now')) AS stale_holds
  FROM users u
`;

function computeUserIssues(user) {
  const issues = [];
  if (user.status === 'SUSPENDED') issues.push('Account suspended');
  if (user.failed_payments > 0) issues.push(`${user.failed_payments} failed payment(s)`);
  if (user.failed_sagas > 0) issues.push(`${user.failed_sagas} failed transaction(s)`);
  if (user.pending_rac_requests > 0) issues.push(`${user.pending_rac_requests} pending RAC request(s)`);
  if (user.stale_holds > 0) issues.push(`${user.stale_holds} stale active hold(s)`);
  return issues;
}

function parseId(value, label = 'ID') {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) throw badRequest(`Invalid ${label}`);
  return id;
}

export const overview = asyncHandler(async (req, res) => {
  const db = getDb();
  const sweep = await expireStaleHolds(deps());
  if (sweep.expiredCount > 0) {
    logAudit(db, {
      actor: req.user,
      action: 'HOLD_SWEEP',
      entityType: 'SYSTEM',
      details: { expiredCount: sweep.expiredCount, promoted: sweep.promoted.length },
    });
  }
  const countBy = (sql) => db.prepare(sql).all();

  res.json({
    counts: {
      users: db.prepare('SELECT COUNT(*) AS c FROM users').get().c,
      suspended_users: db.prepare("SELECT COUNT(*) AS c FROM users WHERE status = 'SUSPENDED'").get().c,
      trains: db.prepare('SELECT COUNT(*) AS c FROM trains').get().c,
      seats: db.prepare('SELECT COUNT(*) AS c FROM seats').get().c,
      bookings_by_status: countBy('SELECT booking_status, COUNT(*) AS c FROM bookings GROUP BY booking_status'),
      trains_by_sales_status: countBy('SELECT sales_status, COUNT(*) AS c FROM trains GROUP BY sales_status'),
      active_holds: db.prepare("SELECT COUNT(*) AS c FROM seat_holds WHERE hold_status = 'ACTIVE'").get().c,
      pending_rac_requests: db.prepare("SELECT COUNT(*) AS c FROM rac_requests WHERE status = 'PENDING'").get().c,
      active_rac_pairs: db.prepare("SELECT COUNT(*) AS c FROM rac_pairs WHERE status = 'ACTIVE'").get().c,
      payments_by_status: countBy('SELECT payment_status, COUNT(*) AS c FROM payments GROUP BY payment_status'),
      sagas_by_status: countBy('SELECT transaction_status, COUNT(*) AS c FROM booking_transactions GROUP BY transaction_status'),
      failed_compensations: db.prepare("SELECT COUNT(*) AS c FROM booking_transactions WHERE transaction_status = 'FAILED'").get().c,
      audit_logs: db.prepare('SELECT COUNT(*) AS c FROM audit_logs').get().c,
    },
    redis_cache_active: getCache().isReady(),
  });
});

/* ------------------------------- Trains -------------------------------- */

export const getAllTrains = asyncHandler(async (req, res) => {
  const db = getDb();
  const where = [];
  const params = [];
  if (req.query.q) {
    where.push(`(LOWER(train_number) LIKE ? OR LOWER(train_name) LIKE ? OR LOWER(source) LIKE ? OR LOWER(destination) LIKE ?)`);
    const p = likePattern(req.query.q);
    params.push(p, p, p, p);
  }
  if (req.query.sales_status) {
    where.push('sales_status = ?');
    params.push(String(req.query.sales_status).toUpperCase());
  }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const total = db.prepare(`SELECT COUNT(*) AS c FROM trains ${clause}`).get(...params).c;
  const pagination = parsePagination(req.query);
  const trains = db.prepare(`
    SELECT * FROM trains ${clause} ORDER BY id LIMIT ? OFFSET ?
  `).all(...params, pagination.limit, pagination.offset).map((train) => {
    const av = getTrainAvailabilityFromDb(db, train.id);
    return {
      ...train,
      seat_count: db.prepare('SELECT COUNT(*) AS c FROM seats WHERE train_id = ?').get(train.id).c,
      available_count: av.available_count,
      waiting_count: av.waiting_count,
    };
  });
  res.json({ trains, pagination: paginationMeta(total, pagination) });
});

function validateTrainPayload(body, { partial = false, allowCapacity = true } = {}) {
  const allowed = [
    'train_number', 'train_name', 'source', 'destination',
    'departure_time', 'arrival_time', 'fare',
    ...(allowCapacity ? ['total_seats'] : []),
  ];
  const updates = Object.entries(body ?? {}).filter(([k, v]) => allowed.includes(k) && v !== undefined);
  if (!updates.length) throw badRequest('No valid train fields supplied');
  if (!partial) {
    for (const field of ['train_number', 'train_name', 'source', 'destination', 'departure_time', 'arrival_time']) {
      if (!body[field] || !String(body[field]).trim()) throw badRequest(`${field} is required`);
    }
  }
  for (const [k, v] of updates) {
    if (k === 'fare') {
      if (!Number.isFinite(Number(v)) || Number(v) < 0) throw badRequest('Fare must be non-negative');
    } else if (k === 'total_seats') {
      if (!Number.isInteger(Number(v)) || Number(v) < 6 || Number(v) > 200) {
        throw badRequest('Capacity must be an integer between 6 and 200');
      }
    } else if (typeof v !== 'string' || !v.trim() || v.trim().length > 100) {
      throw badRequest(`Invalid ${k}`);
    }
  }
  return updates;
}

export const createTrain = asyncHandler(async (req, res) => {
  const db = getDb();
  validateTrainPayload(req.body);
  const number = String(req.body.train_number).trim();
  if (findTrainByNumber(db, number)) {
    throw conflict('A train with this number already exists', 'DUPLICATE_TRAIN_NUMBER');
  }

  const totalSeats = req.body.total_seats === undefined ? 6 : Number(req.body.total_seats);
  const trainInfo = {
    train_number: number,
    train_name: String(req.body.train_name).trim(),
    source: String(req.body.source).trim(),
    destination: String(req.body.destination).trim(),
    departure_time: String(req.body.departure_time).trim(),
    arrival_time: String(req.body.arrival_time).trim(),
    fare: Number(req.body.fare ?? process.env.TICKET_FARE ?? 200),
    total_seats: totalSeats,
  };

  const created = withImmediateTransaction(db, () => {
    const id = db.prepare(`
      INSERT INTO trains
        (train_number, train_name, source, destination, departure_time, arrival_time, total_seats, fare, sales_status)
      VALUES
        (@train_number, @train_name, @source, @destination, @departure_time, @arrival_time, @total_seats, @fare, 'OPEN')
    `).run(trainInfo).lastInsertRowid;
    const insertSeat = db.prepare('INSERT INTO seats (train_id, seat_number, berth_type) VALUES (?, ?, ?)');
    for (const seat of buildBerthPlan(totalSeats)) {
      insertSeat.run(id, seat.seat_number, seat.berth_type);
    }
    return findTrainById(db, id);
  });

  await getCache().invalidateTrain(created.id);
  audit(req, 'TRAIN_CREATED', 'TRAIN', created.id, { train_number: created.train_number, total_seats: created.total_seats });
  res.status(201).json({ train: { ...created, seats: findSeatsByTrain(db, created.id) } });
});

export const updateTrain = asyncHandler(async (req, res) => {
  const db = getDb();
  const id = parseId(req.params.id, 'train ID');
  const train = findTrainById(db, id);
  if (!train) throw notFound('Train not found');

  const updates = validateTrainPayload(req.body, { partial: true, allowCapacity: false });
  const setClause = updates.map(([k]) => `${k} = ?`).join(', ');
  db.prepare(`UPDATE trains SET ${setClause} WHERE id = ?`).run(
    ...updates.map(([k, v]) => (['fare', 'total_seats'].includes(k) ? Number(v) : String(v).trim())),
    id
  );
  await getCache().invalidateTrain(id);
  audit(req, 'TRAIN_UPDATED', 'TRAIN', id, { changes: Object.fromEntries(updates) });
  res.json({ train: { ...findTrainById(db, id), seats: findSeatsByTrain(db, id) } });
});

export const setTrainStatus = asyncHandler(async (req, res) => {
  const db = getDb();
  const id = parseId(req.params.id, 'train ID');
  const train = findTrainById(db, id);
  if (!train) throw notFound('Train not found');

  const status = String(req.body?.sales_status ?? '').toUpperCase();
  if (!['OPEN', 'SUSPENDED', 'RETIRED'].includes(status)) {
    throw badRequest('sales_status must be OPEN, SUSPENDED, or RETIRED');
  }
  if (status === 'RETIRED') {
    const activeBookings = db.prepare(`
      SELECT COUNT(*) AS c FROM bookings
      WHERE train_id = ? AND booking_status IN ('CONFIRMED', 'WAITLISTED', 'RAC_CONFIRMED', 'PAYMENT_PENDING')
    `).get(id).c;
    const activePairs = db.prepare("SELECT COUNT(*) AS c FROM rac_pairs WHERE train_id = ? AND status = 'ACTIVE'").get(id).c;
    if (activeBookings > 0 || activePairs > 0) {
      throw conflict('Cannot retire a train with active bookings or RAC pairs', 'ACTIVE_BOOKINGS');
    }
  }

  withImmediateTransaction(db, () => {
    db.prepare('UPDATE trains SET sales_status = ? WHERE id = ?').run(status, id);
  });
  await getCache().invalidateTrain(id);
  audit(req, 'TRAIN_STATUS_CHANGED', 'TRAIN', id, {
    train_number: train.train_number,
    from: train.sales_status,
    to: status,
  });
  res.json({ train: findTrainById(db, id) });
});

export const setTrainCapacity = asyncHandler(async (req, res) => {
  const db = getDb();
  const id = parseId(req.params.id, 'train ID');
  const train = findTrainById(db, id);
  if (!train) throw notFound('Train not found');
  const target = Number(req.body?.total_seats);
  if (!Number.isInteger(target) || target < 6 || target > 200) {
    throw badRequest('Capacity must be an integer between 6 and 200');
  }

  const result = withImmediateTransaction(db, () => {
    const currentSeats = findSeatsByTrain(db, id);
    let added = 0;
    let removed = 0;

    if (target > currentSeats.length) {
      const insertSeat = db.prepare('INSERT INTO seats (train_id, seat_number, berth_type) VALUES (?, ?, ?)');
      const usedNumbers = new Set(currentSeats.map((s) => s.seat_number));
      const plan = buildBerthPlan(target);
      for (const seat of plan) {
        if (usedNumbers.has(seat.seat_number)) continue;
        insertSeat.run(id, seat.seat_number, seat.berth_type);
        added += 1;
      }
    } else if (target < currentSeats.length) {
      const removable = [...currentSeats]
        .filter((s) => s.berth_type !== 'Side Lower')
        .sort((a, b) => Number(b.seat_number) - Number(a.seat_number));
      const mustRemove = currentSeats.length - target;
      for (const seat of removable.slice(0, mustRemove)) {
        const inUse = db.prepare(`
          SELECT
            EXISTS(SELECT 1 FROM bookings WHERE seat_id = ?
              AND booking_status IN ('CONFIRMED', 'RAC_CONFIRMED', 'PAYMENT_PENDING')) AS has_booking,
            EXISTS(SELECT 1 FROM seat_holds WHERE seat_id = ? AND hold_status = 'ACTIVE') AS has_hold,
            EXISTS(SELECT 1 FROM rac_pairs WHERE seat_id = ? AND status = 'ACTIVE') AS has_pair
        `).get(seat.id, seat.id, seat.id);
        if (inUse.has_booking || inUse.has_hold || inUse.has_pair) {
          throw conflict(`Seat #${seat.seat_number} is occupied; cannot reduce capacity to ${target}`, 'SEATS_IN_USE');
        }
        db.prepare('DELETE FROM seats WHERE id = ?').run(seat.id);
        removed += 1;
      }
      if (removed < mustRemove) {
        throw conflict('Not enough unoccupied seats to reduce capacity', 'SEATS_IN_USE');
      }
    }

    db.prepare('UPDATE trains SET total_seats = ? WHERE id = ?').run(target, id);
    return { added, removed, train: findTrainById(db, id) };
  });

  await getCache().invalidateTrain(id);
  audit(req, 'TRAIN_CAPACITY_CHANGED', 'TRAIN', id, {
    train_number: train.train_number,
    from: train.total_seats,
    to: target,
    seats_added: result.added,
    seats_removed: result.removed,
  });
  res.json({ train: result.train, seats: findSeatsByTrain(db, id), added: result.added, removed: result.removed });
});

export const getSeats = asyncHandler(async (req, res) => {
  const db = getDb();
  const where = [];
  const params = [];
  if (req.query.trainId) {
    const trainId = parseId(req.query.trainId, 'train ID');
    if (!findTrainById(db, trainId)) throw notFound('Train not found');
    where.push('s.train_id = ?');
    params.push(trainId);
  }
  if (req.query.q) {
    where.push('(LOWER(s.seat_number) LIKE ? OR LOWER(s.berth_type) LIKE ? OR LOWER(t.train_number) LIKE ?)');
    const p = likePattern(req.query.q);
    params.push(p, p, p);
  }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const total = db.prepare(`SELECT COUNT(*) AS c FROM seats s JOIN trains t ON t.id = s.train_id ${clause}`).get(...params).c;
  const pagination = parsePagination(req.query);
  const seats = db.prepare(`
    SELECT s.*, t.train_name, t.train_number
    FROM seats s JOIN trains t ON t.id = s.train_id
    ${clause}
    ORDER BY s.train_id, CAST(s.seat_number AS INTEGER), s.id
    LIMIT ? OFFSET ?
  `).all(...params, pagination.limit, pagination.offset);
  res.json({ seats, pagination: paginationMeta(total, pagination) });
});

export const updateSeat = asyncHandler(async (req, res) => {
  const db = getDb();
  const id = parseId(req.params.id, 'seat ID');
  const seat = findSeatById(db, id);
  if (!seat) throw notFound('Seat not found');

  const { berth_type, seat_number } = req.body;
  if (!berth_type && !seat_number) throw badRequest('Provide berth_type or seat_number');
  if (berth_type && !BERTH_TYPES.includes(berth_type)) {
    throw badRequest(`berth_type must be one of: ${BERTH_TYPES.join(', ')}`);
  }

  const activePair = db.prepare("SELECT 1 FROM rac_pairs WHERE status = 'ACTIVE' AND seat_id = ?").get(id);
  if (berth_type && berth_type !== seat.berth_type) {
    if (activePair && (seat.berth_type === 'Side Lower' || berth_type !== 'Side Lower')) {
      throw conflict('Cannot change Side Lower berth while an RAC pair is active', 'ACTIVE_RAC_PAIR');
    }
    if (berth_type === 'Side Lower') {
      const existingSideLower = db.prepare(
        "SELECT id FROM seats WHERE train_id = ? AND berth_type = 'Side Lower' AND id <> ?"
      ).get(seat.train_id, id);
      if (existingSideLower) {
        throw conflict('This train already has a Side Lower berth', 'DUPLICATE_SIDE_LOWER');
      }
    }
    db.prepare('UPDATE seats SET berth_type = ? WHERE id = ?').run(berth_type, id);
  }
  if (seat_number !== undefined && String(seat_number).trim() !== seat.seat_number) {
    db.prepare('UPDATE seats SET seat_number = ? WHERE id = ?').run(String(seat_number).trim(), id);
  }
  await getCache().invalidateTrain(seat.train_id);
  audit(req, 'SEAT_UPDATED', 'SEAT', id, {
    train_id: seat.train_id,
    berth_type: berth_type ?? seat.berth_type,
    seat_number: seat_number ?? seat.seat_number,
  });
  res.json({ seat: findSeatById(db, id) });
});

/* ------------------------------ Bookings ------------------------------- */

export const getAllBookings = asyncHandler(async (req, res) => {
  const db = getDb();
  await expireStaleHolds(deps());
  const where = [];
  const params = [];
  const q = likePattern(req.query.q);
  if (req.query.q) {
    where.push(`(LOWER(b.booking_reference) LIKE ? OR LOWER(u.name) LIKE ? OR LOWER(u.email) LIKE ? OR LOWER(t.train_number) LIKE ? OR LOWER(t.train_name) LIKE ?)`);
    params.push(q, q, q, q, q);
  }
  if (req.query.status) {
    where.push('b.booking_status = ?');
    params.push(String(req.query.status).toUpperCase());
  }
  if (req.query.trainId) {
    where.push('b.train_id = ?');
    params.push(parseId(req.query.trainId, 'train ID'));
  }
  if (req.query.userId) {
    where.push('b.user_id = ?');
    params.push(parseId(req.query.userId, 'user ID'));
  }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const pagination = parsePagination(req.query);
  const total = db.prepare(`
    SELECT COUNT(*) AS c FROM bookings b
    JOIN users u ON u.id = b.user_id JOIN trains t ON t.id = b.train_id ${clause}
  `).get(...params).c;
  const rows = db.prepare(`
    ${BOOKING_SELECT} ${clause} ORDER BY b.id DESC LIMIT ? OFFSET ?
  `).all(...params, pagination.limit, pagination.offset);

  res.json({
    bookings: rows.map((b) => ({
      id: b.id,
      user_id: b.user_id,
      user_name: b.user_name,
      user_email: b.user_email,
      train_id: b.train_id,
      train_number: b.train_number,
      train_name: b.train_name,
      seat_id: b.seat_id,
      seat_number: b.seat_number,
      berth_type: b.berth_type,
      booking_status: b.booking_status,
      booking_reference: b.booking_reference,
      waiting_number: b.waiting_number,
      fare: b.fare,
      booking_time: b.booking_time,
      updated_at: b.updated_at,
      rac_pair_id: b.rac_pair_id ?? null,
    })),
    pagination: paginationMeta(total, pagination),
  });
});

function buildBookingTimeline(db, booking) {
  const events = [];
  const saga = getBookingSaga(db, booking.id);
  for (const ev of saga?.events ?? []) {
    events.push({
      at: ev.created_at,
      source: 'SAGA',
      title: `${ev.step}: ${ev.status}`,
      details: ev.details,
    });
  }
  const payments = db.prepare('SELECT * FROM payments WHERE booking_id = ? ORDER BY id').all(booking.id);
  for (const p of payments) {
    events.push({
      at: p.created_at,
      source: 'PAYMENT',
      title: `Payment ${p.payment_status} (₹${p.amount})`,
      details: { transaction_reference: p.transaction_reference },
    });
  }
  const logs = findAuditLogsForEntity(db, 'BOOKING', booking.id);
  for (const log of logs) {
    events.push({ at: log.created_at, source: 'AUDIT', title: log.action, details: log.details });
  }
  events.push({
    at: booking.booking_time,
    source: 'BOOKING',
    title: `Booking created (${booking.booking_status})`,
    details: { booking_reference: booking.booking_reference, waiting_number: booking.waiting_number },
  });
  return events.sort((a, b) => String(a.at).localeCompare(String(b.at)));
}

export const getBookingDetails = asyncHandler(async (req, res) => {
  const db = getDb();
  const id = parseId(req.params.id, 'booking ID');
  const booking = findBookingById(db, id);
  if (!booking) throw notFound('Booking not found');

  const user = db.prepare(`${USER_SELECT} WHERE u.id = ?`).get(booking.user_id);
  const train = findTrainById(db, booking.train_id);
  const requests = listAllRequests(db).filter(
    (r) => r.requester_booking_id === id || r.target_booking_id === id
  );
  const racPair = db.prepare(`
    SELECT * FROM rac_pairs
    WHERE confirmed_booking_id = ? OR waiting_booking_id = ?
    ORDER BY id DESC LIMIT 1
  `).get(id, id);

  res.json({
    booking: {
      ...toBookingDTO(booking),
      user_status: booking.user_status,
      sales_status: booking.sales_status,
    },
    user: { ...toPublicUser(user), status: user.status, issues: computeUserIssues(user) },
    train: {
      ...train,
      availability: getTrainAvailabilityFromDb(db, train.id),
    },
    payments: db.prepare('SELECT * FROM payments WHERE booking_id = ? ORDER BY id DESC').all(id),
    saga: getBookingSaga(db, id),
    rac_requests: requests,
    rac_pair: racPair ?? null,
    timeline: buildBookingTimeline(db, booking),
    audit_logs: findAuditLogsForEntity(db, 'BOOKING', id),
  });
});

export const supervisorCancelBooking = asyncHandler(async (req, res) => {
  const id = parseId(req.params.id, 'booking ID');
  const reason = String(req.body?.reason ?? 'Supervisor cancellation').trim() || 'Supervisor cancellation';
  const result = await cancelBooking(deps(), { bookingId: id, userId: req.user.id, isSupervisor: true });

  logAudit(getDb(), {
    actor: req.user,
    action: 'BOOKING_CANCELLED',
    entityType: 'BOOKING',
    entityId: id,
    details: {
      reason,
      booking_reference: result.cancelled.booking_reference,
      passenger: result.cancelled.user_email,
      promoted_reference: result.promoted?.booking_reference ?? null,
    },
  });

  res.json({ ...result, reason });
});

/* ------------------------------- Users --------------------------------- */

export const getUsers = asyncHandler(async (req, res) => {
  const db = getDb();
  const where = [];
  const params = [];
  if (req.query.q) {
    where.push('(LOWER(u.name) LIKE ? OR LOWER(u.email) LIKE ? OR CAST(u.id AS TEXT) = ?)');
    const p = likePattern(req.query.q);
    params.push(p, p, String(req.query.q).trim());
  }
  if (req.query.status) {
    where.push('u.status = ?');
    params.push(String(req.query.status).toUpperCase());
  }
  if (req.query.role) {
    where.push('u.role = ?');
    params.push(String(req.query.role).toUpperCase());
  }
  if (req.query.issues === '1' || req.query.issues === 'true') {
    where.push(`(
      u.status = 'SUSPENDED'
      OR (SELECT COUNT(*) FROM bookings b WHERE b.user_id = u.id AND b.booking_status = 'PAYMENT_FAILED') > 0
      OR (SELECT COUNT(*) FROM booking_transactions bt JOIN bookings b ON b.id = bt.booking_id
            WHERE b.user_id = u.id AND bt.transaction_status = 'FAILED') > 0
      OR (SELECT COUNT(*) FROM rac_requests r WHERE r.status = 'PENDING'
            AND (r.requester_id = u.id OR r.target_user_id = u.id)) > 0
    )`);
  }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const pagination = parsePagination(req.query);
  const total = db.prepare(`SELECT COUNT(*) AS c FROM users u ${clause}`).get(...params).c;
  const users = db.prepare(`
    ${USER_SELECT} ${clause} ORDER BY u.id DESC LIMIT ? OFFSET ?
  `).all(...params, pagination.limit, pagination.offset).map((u) => ({
    ...u,
    issues: computeUserIssues(u),
  }));
  res.json({ users, pagination: paginationMeta(total, pagination) });
});

export const getUserDetails = asyncHandler(async (req, res) => {
  const db = getDb();
  const id = parseId(req.params.id, 'user ID');
  const user = db.prepare(`${USER_SELECT} WHERE u.id = ?`).get(id);
  if (!user) throw notFound('User not found');

  const bookings = findBookingsByUser(db, id).map(toBookingDTO);
  const payments = db.prepare(`
    SELECT p.*, b.booking_reference
    FROM payments p JOIN bookings b ON b.id = p.booking_id
    WHERE b.user_id = ? ORDER BY p.id DESC
  `).all(id);
  const rac = listRequestsForUser(db, id);
  const auditLogs = db.prepare(`
    SELECT * FROM audit_logs
    WHERE entity_type = 'USER' AND entity_id = ?
       OR (entity_type = 'BOOKING' AND entity_id IN (SELECT id FROM bookings WHERE user_id = ?))
    ORDER BY id DESC LIMIT 100
  `).all(id, id).map((row) => {
    let parsed = row.details;
    try { parsed = row.details ? JSON.parse(row.details) : {}; } catch { /* raw */ }
    return { ...row, details: parsed };
  });

  res.json({
    user: { ...toPublicUser(user), status: user.status, issues: computeUserIssues(user) },
    counts: {
      total_bookings: user.total_bookings,
      active_bookings: user.active_bookings,
      failed_payments: user.failed_payments,
      failed_sagas: user.failed_sagas,
      pending_rac_requests: user.pending_rac_requests,
      stale_holds: user.stale_holds,
    },
    bookings,
    payments,
    rac,
    audit_logs: auditLogs,
  });
});

function changeUserStatus(req, user, status, reason) {
  if (!['ACTIVE', 'SUSPENDED'].includes(status)) {
    throw badRequest('status must be ACTIVE or SUSPENDED');
  }
  if (status === 'SUSPENDED' && Number(req.user.id) === Number(user.id)) {
    throw conflict('You cannot suspend your own supervisor account', 'SELF_SUSPENSION');
  }
  const db = getDb();
  withImmediateTransaction(db, () => {
    db.prepare('UPDATE users SET status = ? WHERE id = ?').run(status, user.id);
  });
  audit(req, 'USER_STATUS_CHANGED', 'USER', user.id, {
    email: user.email,
    from: user.status,
    to: status,
    reason,
  });
  return db.prepare(`${USER_SELECT} WHERE u.id = ?`).get(user.id);
}

export const setUserStatus = asyncHandler(async (req, res) => {
  const db = getDb();
  const id = parseId(req.params.id, 'user ID');
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  if (!user) throw notFound('User not found');
  const status = String(req.body?.status ?? '').toUpperCase();
  const reason = String(req.body?.reason ?? '').trim();
  const updated = changeUserStatus(req, user, status, reason);
  res.json({ user: { ...toPublicUser(updated), status: updated.status, issues: computeUserIssues(updated) } });
});

export const supportUser = asyncHandler(async (req, res) => {
  const db = getDb();
  const id = parseId(req.params.id, 'user ID');
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  if (!user) throw notFound('User not found');
  const note = String(req.body?.note ?? '').trim();
  if (note.length < 2 || note.length > 1000) {
    throw badRequest('Support note must be between 2 and 1000 characters');
  }
  audit(req, 'CUSTOMER_SUPPORT', 'USER', id, { email: user.email, note });
  let updated = user;
  if (req.body?.status) {
    updated = changeUserStatus(req, user, String(req.body.status).toUpperCase(), req.body.reason ?? note);
  }
  res.json({
    user: { ...toPublicUser(updated), status: updated.status },
    audit_logs: findAuditLogsForEntity(db, 'USER', id),
  });
});

/* --------------------------- Waiting & RAC ------------------------------ */

export const getWaitingLists = asyncHandler(async (req, res) => {
  const db = getDb();
  await expireStaleHolds(deps());
  const q = likePattern(req.query.q);
  const lists = findAllTrains(db)
    .filter((train) => !req.query.trainId || Number(req.query.trainId) === train.id)
    .filter((train) => !req.query.q ||
      train.train_name.toLowerCase().includes(q.slice(1, -1)) ||
      train.train_number.toLowerCase().includes(q.slice(1, -1)))
    .map((train) => ({
      train_id: train.id,
      train_number: train.train_number,
      train_name: train.train_name,
      sales_status: train.sales_status,
      waiting_counter: train.waiting_counter,
      waiting_list: db.prepare(`
        SELECT b.id, b.booking_reference, b.waiting_number, b.booking_time,
               b.user_id, u.name AS user_name, u.email AS user_email
        FROM bookings b JOIN users u ON u.id = b.user_id
        WHERE b.train_id = ? AND b.booking_status = 'WAITLISTED'
        ORDER BY b.waiting_number ASC, b.id ASC
      `).all(train.id).map((row, index) => ({ ...row, position: index + 1 })),
    }));
  res.json({ waiting_lists: lists });
});

export const getRacMonitoring = asyncHandler(async (req, res) => {
  const db = getDb();
  const where = [];
  const params = [];
  if (req.query.status) {
    where.push('r.status = ?');
    params.push(String(req.query.status).toUpperCase());
  }
  if (req.query.q) {
    where.push(`(CAST(r.requester_booking_id AS TEXT) LIKE ? OR LOWER(req.booking_reference) LIKE ? OR LOWER(requester.email) LIKE ? OR LOWER(target.email) LIKE ?)`);
    const p = likePattern(req.query.q);
    params.push(p, p, p, p);
  }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const REQUEST_FROM = `
    FROM rac_requests r
    JOIN bookings req ON req.id = r.requester_booking_id
    JOIN bookings tgt ON tgt.id = r.target_booking_id
    JOIN users requester ON requester.id = r.requester_id
    JOIN users target ON target.id = r.target_user_id
    JOIN trains t ON t.id = req.train_id
  `;
  const pagination = parsePagination(req.query);
  const total = db.prepare(`SELECT COUNT(*) AS c ${REQUEST_FROM} ${clause}`).get(...params).c;
  const requestIds = db.prepare(`
    SELECT r.id ${REQUEST_FROM} ${clause} ORDER BY r.id DESC LIMIT ? OFFSET ?
  `).all(...params, pagination.limit, pagination.offset).map((r) => r.id);
  const allRequests = listAllRequests(db);
  const idSet = new Set(requestIds);
  const requests = allRequests.filter((r) => idSet.has(r.id)).sort((a, b) => b.id - a.id);

  res.json({
    requests,
    active_pairs: getActiveRacPairs(db),
    pagination: paginationMeta(total, pagination),
  });
});

export const resolveRacRequest = asyncHandler(async (req, res) => {
  const id = parseId(req.params.id, 'RAC request ID');
  const resolution = String(req.body?.resolution ?? '').toUpperCase();
  const reason = String(req.body?.reason ?? '').trim();
  let request;
  if (['ACCEPT', 'REJECT'].includes(resolution)) {
    request = await respondToRacRequest(deps(), {
      userId: req.user.id,
      requestId: id,
      action: resolution,
      isSupervisor: true,
    });
  } else if (resolution === 'INVALIDATE') {
    request = await invalidateRacRequest(deps(), { requestId: id });
  } else {
    throw badRequest('resolution must be ACCEPT, REJECT, or INVALIDATE');
  }
  audit(req, 'RAC_REQUEST_RESOLVED', 'RAC_REQUEST', id, {
    resolution,
    reason,
    requester_booking_reference: request.requester_booking_reference,
    target_booking_reference: request.target_booking_reference,
  });
  res.json({ request });
});

export const endRacPairRoute = asyncHandler(async (req, res) => {
  const db = getDb();
  const id = parseId(req.params.id, 'RAC pair ID');
  const result = await endRacPair(deps(), { pairId: id });
  const pair = db.prepare('SELECT * FROM rac_pairs WHERE id = ?').get(id);
  audit(req, 'RAC_PAIR_ENDED', 'RAC_PAIR', id, { reason: String(req.body?.reason ?? '').trim() });
  res.json({ pair, train_id: result.trainId });
});

/* --------------------------- Payments & Sagas --------------------------- */

export const getPayments = asyncHandler(async (req, res) => {
  const db = getDb();
  const where = [];
  const params = [];
  if (req.query.q) {
    where.push(`(LOWER(b.booking_reference) LIKE ? OR LOWER(u.name) LIKE ? OR LOWER(u.email) LIKE ? OR LOWER(p.transaction_reference) LIKE ?)`);
    const p = likePattern(req.query.q);
    params.push(p, p, p, p);
  }
  if (req.query.status) {
    where.push('p.payment_status = ?');
    params.push(String(req.query.status).toUpperCase());
  }
  if (req.query.userId) {
    where.push('b.user_id = ?');
    params.push(parseId(req.query.userId, 'user ID'));
  }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const FROM = `
    FROM payments p
    JOIN bookings b ON b.id = p.booking_id
    JOIN users u ON u.id = b.user_id
  `;
  const pagination = parsePagination(req.query);
  const total = db.prepare(`SELECT COUNT(*) AS c ${FROM} ${clause}`).get(...params).c;
  const payments = db.prepare(`
    SELECT p.*, b.booking_reference, b.user_id, u.name AS user_name, u.email AS user_email
    ${FROM} ${clause} ORDER BY p.id DESC LIMIT ? OFFSET ?
  `).all(...params, pagination.limit, pagination.offset);
  res.json({ payments, pagination: paginationMeta(total, pagination) });
});

export const getTransactions = asyncHandler(async (req, res) => {
  const db = getDb();
  const where = [];
  const params = [];
  if (req.query.q) {
    where.push(`(LOWER(b.booking_reference) LIKE ? OR LOWER(u.name) LIKE ? OR LOWER(u.email) LIKE ? OR LOWER(bt.current_step) LIKE ?)`);
    const p = likePattern(req.query.q);
    params.push(p, p, p, p);
  }
  if (req.query.status) {
    where.push('bt.transaction_status = ?');
    params.push(String(req.query.status).toUpperCase());
  }
  if (req.query.sagaType) {
    where.push('bt.saga_type = ?');
    params.push(String(req.query.sagaType).toUpperCase());
  }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const FROM = `
    FROM booking_transactions bt
    JOIN bookings b ON b.id = bt.booking_id
    JOIN users u ON u.id = b.user_id
  `;
  const pagination = parsePagination(req.query);
  const total = db.prepare(`SELECT COUNT(*) AS c ${FROM} ${clause}`).get(...params).c;
  const rows = db.prepare(`
    SELECT bt.*, b.booking_reference, b.booking_status, b.train_id,
           u.name AS user_name, u.email AS user_email
    ${FROM} ${clause} ORDER BY bt.id DESC LIMIT ? OFFSET ?
  `).all(...params, pagination.limit, pagination.offset);
  res.json({
    transactions: rows.map((row) => ({
      ...row,
      events: getSagaWithEvents(db, row.id)?.events ?? [],
    })),
    pagination: paginationMeta(total, pagination),
  });
});

export const sweepTransactions = asyncHandler(async (req, res) => {
  const result = await expireStaleHolds(deps());
  res.set('X-Cache', 'INVALIDATED');
  audit(req, 'HOLD_SWEEP', 'SYSTEM', null, {
    expiredCount: result.expiredCount,
    promoted: result.promoted.length,
    failedCompensations: result.failedCompensations?.length ?? 0,
  });
  res.json({ sweep: result });
});

/** Supervisor recovery for a saga stuck in FAILED compensation or IN_PROGRESS. */
export const recoverTransaction = asyncHandler(async (req, res) => {
  const db = getDb();
  const sagaId = parseId(req.params.id, 'transaction ID');
  const saga = db.prepare('SELECT * FROM booking_transactions WHERE id = ?').get(sagaId);
  if (!saga) throw notFound('Transaction not found');

  const paymentSucceeded = Boolean(db.prepare(`
    SELECT 1 FROM payments WHERE booking_id = ? AND payment_status = 'SUCCESS' LIMIT 1
  `).get(saga.booking_id));
  const result = compensateSaga(deps(), sagaId, {
    reason: 'Supervisor-initiated compensation/recovery',
    holdStatus: 'RELEASED',
    refund: paymentSucceeded,
  });
  await getCache().invalidateTrain(result.trainId);
  audit(req, 'TRANSACTION_RECOVERED', 'TRANSACTION', sagaId, {
    saga_type: saga.saga_type,
    booking_id: saga.booking_id,
    refunded: paymentSucceeded,
  });
  res.json({ saga: getSagaWithEvents(db, sagaId), compensation: result });
});

/* ---------------------------- Audit trail ------------------------------ */

export const getAuditTrail = asyncHandler(async (req, res) => {
  res.json(listAuditLogs(getDb(), req.query));
});
