import { getDb } from '../config/database.js';
import { getCache } from '../config/cache.js';
import * as trainService from '../services/trainService.js';
import { asyncHandler, notFound } from '../utils/errors.js';

function deps() {
  return { db: getDb(), cache: getCache() };
}

export const searchTrains = asyncHandler(async (req, res) => {
  const { source, destination, trainNumber } = req.query;
  const { data, cache, key } = await trainService.searchTrains(
    { source, destination, trainNumber },
    deps()
  );

  res.set('X-Cache', cache);
  res.json({
    cache,
    key,
    trains: data,
  });
});

export const getTrainDetails = asyncHandler(async (req, res) => {
  const trainId = Number(req.params.id);
  const { data, cache, key } = await trainService.getTrainDetails(trainId, deps());
  if (!data) throw notFound('Train not found');

  res.set('X-Cache', cache);
  res.json({ cache, key, train: data });
});

export const getTrainAvailability = asyncHandler(async (req, res) => {
  const trainId = Number(req.params.id);
  const { data, cache, key } = await trainService.getTrainAvailability(trainId, deps());
  if (!data) throw notFound('Train not found');

  // Project a public seat snapshot here as well as in the query so a cached
  // payload from an older version cannot expose passenger identifiers.
  const seats = data.seats?.map(({ id, seat_number, berth_type, booking_status }) => ({
    id, seat_number, berth_type, booking_status,
  }));
  const waitingList = data.waiting_list?.map(({ id, booking_reference, waiting_number, booking_time }) => ({
    id, booking_reference, waiting_number, booking_time,
  }));
  const availability = { ...data, ...(seats ? { seats } : {}), ...(waitingList ? { waiting_list: waitingList } : {}) };

  res.set('X-Cache', cache);
  res.json({
    cache,
    key,
    // Existing frontend shape:
    availability,
    // Explicit fields requested by the API spec (non-breaking additions):
    trainId: availability.trainId,
    availableSeats: availability.availableSeats,
    waitingListCount: availability.waitingListCount,
    totalSeats: availability.totalSeats,
  });
});

export const getWaitingListCount = asyncHandler(async (req, res) => {
  const trainId = Number(req.params.id);
  const { data, cache, key } = await trainService.getWaitingListCount(trainId, deps());
  if (!data) throw notFound('Train not found');

  res.set('X-Cache', cache);
  res.json({
    cache,
    key,
    ...data,
  });
});

export const getTotalSeats = asyncHandler(async (req, res) => {
  const trainId = Number(req.params.id);
  const { data, cache, key } = await trainService.getTrainTotalSeats(trainId, deps());
  if (!data) throw notFound('Train not found');

  res.set('X-Cache', cache);
  res.json({
    cache,
    key,
    ...data,
  });
});
