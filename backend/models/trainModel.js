export function findAllTrains(db) {
  return db.prepare('SELECT * FROM trains ORDER BY id').all();
}

export function findTrainById(db, id) {
  return db.prepare('SELECT * FROM trains WHERE id = ?').get(id);
}

export function findTrainByNumber(db, trainNumber) {
  return db.prepare('SELECT * FROM trains WHERE train_number = ?').get(trainNumber);
}

/**
 * Authoritative availability snapshot from SQLite. Never use Redis for this.
 * Must be called inside an IMMEDIATE transaction when used for booking decisions.
 */
export function getTrainAvailabilityFromDb(db, trainId) {
  const train = findTrainById(db, trainId);
  if (!train) return null;

  const seats = db.prepare(`
    SELECT s.id, s.seat_number, s.berth_type,
           b.id AS booking_id, b.booking_status, b.booking_reference,
           b.id AS booking_id
    FROM seats s
    LEFT JOIN bookings b
      ON b.seat_id = s.id
     AND b.booking_status IN ('CONFIRMED', 'RAC_CONFIRMED', 'PAYMENT_PENDING')
    WHERE s.train_id = ?
    ORDER BY s.id
  `).all(trainId);

  // A seat is free only when there is no active booking and no active hold on it.
  const activeHoldSeatIds = new Set(db.prepare(`
    SELECT seat_id FROM seat_holds WHERE hold_status = 'ACTIVE'
      AND seat_id IN (SELECT id FROM seats WHERE train_id = ?)
  `).all(trainId).map((row) => row.seat_id));

  const availableSeats = seats.filter(
    (s) => !s.booking_id && !activeHoldSeatIds.has(s.id)
  );
  const waitingList = db.prepare(`
    SELECT id, booking_reference, waiting_number, booking_time
    FROM bookings
    WHERE train_id = ? AND booking_status = 'WAITLISTED'
    ORDER BY waiting_number
  `).all(trainId);

  const sideLowerSeat = seats.find((s) => s.berth_type === 'Side Lower');
  const activeRacPair = db.prepare(`
    SELECT id, confirmed_booking_id, waiting_booking_id, seat_id
    FROM rac_pairs WHERE train_id = ? AND status = 'ACTIVE'
  `).get(trainId);

  return {
    train: {
      id: train.id,
      train_number: train.train_number,
      train_name: train.train_name,
      source: train.source,
      destination: train.destination,
      departure_time: train.departure_time,
      arrival_time: train.arrival_time,
      total_seats: train.total_seats,
      fare: train.fare,
      waiting_counter: train.waiting_counter,
    },
    total_seats: train.total_seats,
    available_seats: availableSeats.map((s) => ({
      id: s.id,
      seat_number: s.seat_number,
      berth_type: s.berth_type,
    })),
    available_count: availableSeats.length,
    waiting_count: waitingList.length,
    waiting_list: waitingList,
    seats,
    side_lower_seat_id: sideLowerSeat?.id ?? null,
    rac_pair: activeRacPair ?? null,
  };
}

/** Increments the per-train monotonic waiting counter inside an IMMEDIATE tx. */
export function nextWaitingNumber(db, trainId) {
  db.prepare('UPDATE trains SET waiting_counter = waiting_counter + 1 WHERE id = ?').run(trainId);
  return db.prepare('SELECT waiting_counter FROM trains WHERE id = ?').get(trainId).waiting_counter;
}
