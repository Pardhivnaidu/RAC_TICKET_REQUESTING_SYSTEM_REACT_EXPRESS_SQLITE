import { getDb } from '../config/database.js';
import { getCache } from '../config/cache.js';
import { findAllTrains, findTrainById, getTrainAvailabilityFromDb } from '../models/trainModel.js';
import { findSeatsByTrain } from '../models/seatModel.js';
import { CACHE_KEYS } from './redisService.js';

function normalizeFilter(value) {
  return String(value ?? '').trim().toLowerCase();
}

function buildSearchKey({ source, destination, trainNumber }) {
  // Stable, normalized key. Includes trainNumber when present so different filters
  // don't collide. Source/destination are normalized (lowercase, trimmed).
  const src = normalizeFilter(source);
  const dst = normalizeFilter(destination);
  const num = normalizeFilter(trainNumber);
  if (!src && !dst && !num) return 'train:search:all';
  // Keep the requested source/destination shape visible in the key.
  const base = CACHE_KEYS.trainSearch(src || 'any', dst || 'any');
  return num ? `${base}:train:${num.replace(/[^a-z0-9-]/g, '')}` : base;
}

function applyFilters(trains, { source, destination, trainNumber }) {
  let result = trains;
  if (source) {
    const s = normalizeFilter(source);
    result = result.filter((t) => String(t.source).toLowerCase().includes(s));
  }
  if (destination) {
    const d = normalizeFilter(destination);
    result = result.filter((t) => String(t.destination).toLowerCase().includes(d));
  }
  if (trainNumber) {
    const n = String(trainNumber).trim();
    result = result.filter((t) => String(t.train_number).includes(n));
  }
  return result;
}

/**
 * Read-only train search (cache-aside).
 * Redis stores the computed search result for a short TTL; SQLite is queried on miss.
 */
export async function searchTrains(filters = {}, deps = {}) {
  const db = deps.db ?? getDb();
  const cache = deps.cache ?? getCache();
  const key = buildSearchKey(filters);

  return cache.getOrLoad(key, () => {
    const trains = applyFilters(findAllTrains(db), filters);
    return trains.map((t) => {
      // Authoritative availability from SQLite (not cached per-seat booking truth).
      const availability = getTrainAvailabilityFromDb(db, t.id);
      return {
        ...t,
        available_count: availability?.available_count ?? 0,
        waiting_count: availability?.waiting_count ?? 0,
        side_lower_seat_id: availability?.side_lower_seat_id ?? null,
      };
    });
  });
}

/**
 * Read-only train details (cache-aside).
 */
export async function getTrainDetails(trainId, deps = {}) {
  const db = deps.db ?? getDb();
  const cache = deps.cache ?? getCache();
  const id = Number(trainId);
  const key = CACHE_KEYS.trainDetails(id);

  return cache.getOrLoad(key, () => {
    const train = findTrainById(db, id);
    if (!train) return null;
    return { ...train, seats: findSeatsByTrain(db, id) };
  });
}

/**
 * Read-only availability (cache-aside).
 * Actual booking confirmation ALWAYS re-checks SQLite inside an IMMEDIATE transaction.
 */
export async function getTrainAvailability(trainId, deps = {}) {
  const db = deps.db ?? getDb();
  const cache = deps.cache ?? getCache();
  const id = Number(trainId);
  const key = CACHE_KEYS.availability(id);

  return cache.getOrLoad(key, () => {
    const availability = getTrainAvailabilityFromDb(db, id);
    if (!availability) return null;
    // Include explicit fields requested by the API spec without breaking existing shape.
    return {
      ...availability,
      trainId: id,
      availableSeats: availability.available_count,
      waitingListCount: availability.waiting_count,
      totalSeats: availability.total_seats,
    };
  });
}

/**
 * Read-only waiting-list count (cache-aside).
 */
export async function getWaitingListCount(trainId, deps = {}) {
  const db = deps.db ?? getDb();
  const cache = deps.cache ?? getCache();
  const id = Number(trainId);
  const key = CACHE_KEYS.waitingCount(id);

  return cache.getOrLoad(key, () => {
    const train = findTrainById(db, id);
    if (!train) return null;
    const row = db.prepare(
      "SELECT COUNT(*) AS count FROM bookings WHERE train_id = ? AND booking_status = 'WAITLISTED'"
    ).get(id);
    return {
      trainId: id,
      train_number: train.train_number,
      train_name: train.train_name,
      waitingListCount: Number(row?.count ?? 0),
    };
  });
}

/**
 * Read-only total seat count (cache-aside).
 */
export async function getTrainTotalSeats(trainId, deps = {}) {
  const db = deps.db ?? getDb();
  const cache = deps.cache ?? getCache();
  const id = Number(trainId);
  const key = CACHE_KEYS.totalSeats(id);

  return cache.getOrLoad(key, () => {
    const train = findTrainById(db, id);
    if (!train) return null;
    const row = db.prepare('SELECT COUNT(*) AS count FROM seats WHERE train_id = ?').get(id);
    return {
      trainId: id,
      train_number: train.train_number,
      train_name: train.train_name,
      totalSeats: Number(row?.count ?? train.total_seats ?? 0),
    };
  });
}

export function getAvailabilityCacheKey(trainId) {
  return CACHE_KEYS.availability(trainId);
}

export function getTrainSearchCacheKey(source, destination) {
  return CACHE_KEYS.trainSearch(source, destination);
}
