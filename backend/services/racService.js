import { withImmediateTransaction } from '../config/database.js';
import { findBookingById, findActiveRacPairForSeat, toBookingDTO } from '../models/bookingModel.js';
import { badRequest, conflict, forbidden, notFound } from '../utils/errors.js';
import { sqliteNow } from '../utils/time.js';

const REQUEST_SELECT = `
  SELECT r.*,
         req.booking_reference AS requester_booking_reference,
         req.booking_status   AS requester_booking_status,
         req.train_id         AS train_id,
         tgt.booking_reference AS target_booking_reference,
         tgt.booking_status   AS target_booking_status,
         requester.name AS requester_name, requester.email AS requester_email,
         target.name    AS target_name,    target.email    AS target_email,
         t.train_name, t.train_number,
         s.berth_type, s.seat_number
  FROM rac_requests r
  JOIN bookings req ON req.id = r.requester_booking_id
  JOIN bookings tgt ON tgt.id = r.target_booking_id
  JOIN users requester ON requester.id = r.requester_id
  JOIN users target ON target.id = r.target_user_id
  JOIN trains t ON t.id = req.train_id
  LEFT JOIN seats s ON s.id = tgt.seat_id
`;

function toRequestDTO(row) {
  return {
    id: row.id,
    requester_booking_id: row.requester_booking_id,
    target_booking_id: row.target_booking_id,
    requester_id: row.requester_id,
    target_user_id: row.target_user_id,
    requester_name: row.requester_name,
    requester_email: row.requester_email,
    requester_booking_reference: row.requester_booking_reference,
    requester_booking_status: row.requester_booking_status,
    target_name: row.target_name,
    target_email: row.target_email,
    target_booking_reference: row.target_booking_reference,
    target_booking_status: row.target_booking_status,
    train_id: row.train_id,
    train_name: row.train_name,
    train_number: row.train_number,
    berth_type: row.berth_type,
    seat_number: row.seat_number,
    status: row.status,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function findRequestById(db, id) {
  const row = db.prepare(`${REQUEST_SELECT} WHERE r.id = ?`).get(id);
  return row ? toRequestDTO(row) : null;
}

export function listRequestsForUser(db, userId) {
  const received = db.prepare(`${REQUEST_SELECT} WHERE r.target_user_id = ? ORDER BY r.id DESC`).all(userId);
  const sent = db.prepare(`${REQUEST_SELECT} WHERE r.requester_id = ? ORDER BY r.id DESC`).all(userId);
  return { received: received.map(toRequestDTO), sent: sent.map(toRequestDTO) };
}

export function listAllRequests(db) {
  return db.prepare(`${REQUEST_SELECT} ORDER BY r.id DESC`).all().map(toRequestDTO);
}

/** Only the confirmed passenger on the Side Lower berth may receive requests. */
export function findSideLowerConfirmedBooking(db, trainId) {
  return db.prepare(`
    SELECT b.id, b.user_id, b.seat_id, b.booking_status, b.booking_reference,
           s.berth_type, s.seat_number
    FROM bookings b
    JOIN seats s ON s.id = b.seat_id
    WHERE b.train_id = ? AND b.booking_status IN ('CONFIRMED', 'RAC_CONFIRMED')
      AND s.berth_type = 'Side Lower'
    LIMIT 1
  `).get(trainId);
}

export async function sendRacRequest(deps, { userId, bookingId }) {
  const { db, cache } = deps;
  const result = withImmediateTransaction(db, () => {
    const booking = findBookingById(db, bookingId);
    if (!booking) throw notFound('Booking not found');
    if (booking.user_id !== userId) throw forbidden('You can only request RAC for your own booking');
    if (booking.booking_status !== 'WAITLISTED') {
      throw conflict('Only waiting-list bookings can send RAC requests', 'INVALID_BOOKING_STATE');
    }

    const target = findSideLowerConfirmedBooking(db, booking.train_id);
    if (!target) {
      throw conflict('No confirmed Side Lower passenger is available for this train', 'NO_SIDE_LOWER_TARGET');
    }
    if (target.user_id === userId) {
      throw badRequest('You cannot send an RAC request to yourself');
    }
    if (findActiveRacPairForSeat(db, target.seat_id)) {
      throw conflict('The Side Lower berth already has an RAC companion', 'RAC_SEAT_FULL');
    }

    const existingPending = db.prepare(`
      SELECT id FROM rac_requests
      WHERE requester_booking_id = ? AND status = 'PENDING'
    `).get(booking.id);
    if (existingPending) {
      throw conflict('You already have a pending RAC request for this booking', 'DUPLICATE_RAC_REQUEST');
    }

    const requestId = db.prepare(`
      INSERT INTO rac_requests
        (requester_booking_id, target_booking_id, requester_id, target_user_id, status)
      VALUES (?, ?, ?, ?, 'PENDING')
    `).run(booking.id, target.id, userId, target.user_id).lastInsertRowid;

    return { request: findRequestById(db, requestId), trainId: booking.train_id };
  });

  await cache.invalidateTrain(result.trainId);
  return result.request;
}

/**
 * Accept/reject inside BEGIN IMMEDIATE. Conditional updates + the partial
 * UNIQUE index on rac_pairs(seat_id) guarantee only one acceptance wins.
 */
export async function respondToRacRequest(deps, { userId, requestId, action, isSupervisor = false }) {
  const { db, cache } = deps;
  if (!['ACCEPT', 'REJECT'].includes(action)) throw badRequest('Action must be ACCEPT or REJECT');

  const result = withImmediateTransaction(db, () => {
    const request = findRequestById(db, requestId);
    if (!request) throw notFound('RAC request not found');
    if (!isSupervisor && request.target_user_id !== userId) {
      throw forbidden('Only the targeted Side Lower passenger can respond to this request');
    }
    if (request.status !== 'PENDING') {
      throw conflict('This RAC request is no longer pending', 'REQUEST_NOT_PENDING');
    }

    const targetBooking = findBookingById(db, request.target_booking_id);
    const requesterBooking = findBookingById(db, request.requester_booking_id);
    if (!targetBooking || !requesterBooking) throw notFound('Associated booking not found');
    if (targetBooking.booking_status !== 'CONFIRMED' || targetBooking.berth_type !== 'Side Lower') {
      throw conflict('You are no longer the confirmed Side Lower passenger', 'INVALID_TARGET_BOOKING');
    }
    if (findActiveRacPairForSeat(db, targetBooking.seat_id)) {
      throw conflict('The Side Lower berth is already shared with another passenger', 'RAC_SEAT_FULL');
    }
    if (requesterBooking.booking_status !== 'WAITLISTED') {
      throw conflict('The requester is no longer on the waiting list', 'INVALID_REQUESTER_BOOKING');
    }

    const now = sqliteNow();

    if (action === 'REJECT') {
      db.prepare(`
        UPDATE rac_requests SET status = 'REJECTED', updated_at = ?
        WHERE id = ? AND status = 'PENDING'
      `).run(now, request.id);
      return { request: findRequestById(db, request.id), trainId: targetBooking.train_id };
    }

    // ACCEPT: create pair, convert both bookings, invalidate sibling requests.
    db.prepare(`
      INSERT INTO rac_pairs (train_id, seat_id, confirmed_booking_id, waiting_booking_id, status)
      VALUES (?, ?, ?, ?, 'ACTIVE')
    `).run(targetBooking.train_id, targetBooking.seat_id, targetBooking.id, requesterBooking.id);

    const converted = db.prepare(`
      UPDATE bookings
      SET booking_status = 'RAC_CONFIRMED', seat_id = ?, updated_at = ?
      WHERE id IN (?, ?) AND booking_status IN ('CONFIRMED', 'WAITLISTED')
    `).run(targetBooking.seat_id, now, targetBooking.id, requesterBooking.id);
    if (converted.changes !== 2) {
      throw conflict('Booking states changed during RAC conversion', 'INVALID_BOOKING_STATE');
    }

    db.prepare(`
      UPDATE rac_requests SET status = 'ACCEPTED', updated_at = ?
      WHERE id = ? AND status = 'PENDING'
    `).run(now, request.id);

    db.prepare(`
      UPDATE rac_requests SET status = 'INVALIDATED', updated_at = ?
      WHERE target_booking_id = ? AND status = 'PENDING' AND id <> ?
    `).run(now, targetBooking.id, request.id);

    return { request: findRequestById(db, request.id), trainId: targetBooking.train_id };
  });

  await cache.invalidateTrain(result.trainId);
  return result.request;
}

export function getActiveRacPairs(db) {
  return db.prepare(`
    SELECT p.*,
           c.booking_reference AS confirmed_reference,
           c.user_id AS confirmed_user_id,
           cu.name AS confirmed_name, cu.email AS confirmed_email,
           w.booking_reference AS waiting_reference,
           w.user_id AS waiting_user_id,
           wu.name AS waiting_name, wu.email AS waiting_email,
           s.berth_type, s.seat_number, t.train_name, t.train_number
    FROM rac_pairs p
    JOIN bookings c ON c.id = p.confirmed_booking_id
    JOIN bookings w ON w.id = p.waiting_booking_id
    JOIN users cu ON cu.id = c.user_id
    JOIN users wu ON wu.id = w.user_id
    JOIN seats s ON s.id = p.seat_id
    JOIN trains t ON t.id = p.train_id
    ORDER BY p.id DESC
  `).all();
}

export function racPairBookingDTO(db, booking) {
  return toBookingDTO(booking);
}

/** Supervisor resolution for a stuck PENDING RAC request. */
export async function invalidateRacRequest(deps, { requestId }) {
  const { db, cache } = deps;
  const result = withImmediateTransaction(db, () => {
    const request = findRequestById(db, requestId);
    if (!request) throw notFound('RAC request not found');
    if (request.status !== 'PENDING') {
      throw conflict('This RAC request is no longer pending', 'REQUEST_NOT_PENDING');
    }
    db.prepare(`
      UPDATE rac_requests SET status = 'INVALIDATED', updated_at = ?
      WHERE id = ? AND status = 'PENDING'
    `).run(sqliteNow(), request.id);
    return { request: findRequestById(db, request.id), trainId: request.train_id };
  });
  await cache.invalidateTrain(result.trainId);
  return result.request;
}

/** Supervisor administration: end an active RAC pair and restore waiting-list state. */
export async function endRacPair(deps, { pairId }) {
  const { db, cache } = deps;
  const result = withImmediateTransaction(db, () => {
    const pair = db.prepare('SELECT * FROM rac_pairs WHERE id = ?').get(pairId);
    if (!pair) throw notFound('RAC pair not found');
    if (pair.status !== 'ACTIVE') throw conflict('RAC pair is already ended', 'PAIR_NOT_ACTIVE');

    const now = sqliteNow();
    const waitingBooking = findBookingById(db, pair.waiting_booking_id);
    const restoredNumber = waitingBooking?.waiting_number ?? nextWaitingNumber(db, pair.train_id);

    db.prepare(`
      UPDATE bookings
      SET booking_status = 'WAITLISTED', seat_id = NULL, waiting_number = ?, updated_at = ?
      WHERE id = ?
    `).run(restoredNumber, now, pair.waiting_booking_id);

    db.prepare(`
      UPDATE bookings SET booking_status = 'CONFIRMED', updated_at = ?
      WHERE id = ? AND booking_status = 'RAC_CONFIRMED'
    `).run(now, pair.confirmed_booking_id);

    db.prepare("UPDATE rac_pairs SET status = 'ENDED' WHERE id = ?").run(pair.id);
    db.prepare(`
      UPDATE rac_requests SET status = 'INVALIDATED', updated_at = ?
      WHERE target_booking_id = ? AND status = 'PENDING'
    `).run(now, pair.confirmed_booking_id);

    return { pairId: pair.id, trainId: pair.train_id };
  });

  await cache.invalidateTrain(result.trainId);
  return result;
}

function nextWaitingNumber(db, trainId) {
  db.prepare('UPDATE trains SET waiting_counter = waiting_counter + 1 WHERE id = ?').run(trainId);
  return db.prepare('SELECT waiting_counter FROM trains WHERE id = ?').get(trainId).waiting_counter;
}
