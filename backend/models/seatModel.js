export function findSeatsByTrain(db, trainId) {
  return db.prepare('SELECT * FROM seats WHERE train_id = ? ORDER BY id').all(trainId);
}

export function findSeatById(db, id) {
  return db.prepare('SELECT * FROM seats WHERE id = ?').get(id);
}

export function findSideLowerSeat(db, trainId) {
  return db.prepare(
    "SELECT * FROM seats WHERE train_id = ? AND berth_type = 'Side Lower'"
  ).get(trainId);
}

/** Selects the first free seat with no active booking and no active hold. */
export function findFirstAvailableSeat(db, trainId) {
  return db.prepare(`
    SELECT s.*
    FROM seats s
    WHERE s.train_id = ?
      AND NOT EXISTS (
        SELECT 1 FROM bookings b
        WHERE b.seat_id = s.id
          AND b.booking_status IN ('CONFIRMED', 'RAC_CONFIRMED', 'PAYMENT_PENDING')
      )
      AND NOT EXISTS (
        SELECT 1 FROM seat_holds h
        WHERE h.seat_id = s.id AND h.hold_status = 'ACTIVE'
      )
    ORDER BY s.id
    LIMIT 1
  `).get(trainId);
}
