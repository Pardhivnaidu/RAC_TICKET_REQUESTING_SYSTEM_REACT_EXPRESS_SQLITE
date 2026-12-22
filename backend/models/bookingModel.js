const BOOKING_SELECT = `
  SELECT b.*,
         u.name AS user_name, u.email AS user_email, u.role AS user_role,
         t.train_number, t.train_name, t.source, t.destination,
         t.departure_time, t.arrival_time,
         s.seat_number, s.berth_type,
         rp.id AS rac_pair_id,
         rp.confirmed_booking_id AS rac_confirmed_booking_id,
         rp.waiting_booking_id AS rac_waiting_booking_id
  FROM bookings b
  JOIN users u ON u.id = b.user_id
  JOIN trains t ON t.id = b.train_id
  LEFT JOIN seats s ON s.id = b.seat_id
  LEFT JOIN rac_pairs rp
    ON rp.status = 'ACTIVE'
   AND (rp.confirmed_booking_id = b.id OR rp.waiting_booking_id = b.id)
`;

export function toBookingDTO(row) {
  if (!row) return null;
  return {
    id: row.id,
    user_id: row.user_id,
    user_name: row.user_name,
    user_email: row.user_email,
    train_id: row.train_id,
    train_number: row.train_number,
    train_name: row.train_name,
    source: row.source,
    destination: row.destination,
    departure_time: row.departure_time,
    arrival_time: row.arrival_time,
    seat_id: row.seat_id,
    seat_number: row.seat_number,
    berth_type: row.berth_type,
    booking_status: row.booking_status,
    booking_reference: row.booking_reference,
    waiting_number: row.waiting_number,
    fare: row.fare,
    booking_time: row.booking_time,
    updated_at: row.updated_at,
    rac_pair_id: row.rac_pair_id ?? null,
    rac_partner_booking_id: row.rac_pair_id
      ? (row.rac_confirmed_booking_id === row.id
          ? row.rac_waiting_booking_id
          : row.rac_confirmed_booking_id)
      : null,
  };
}

export function findBookingById(db, id) {
  return db.prepare(`${BOOKING_SELECT} WHERE b.id = ?`).get(id);
}

export function findBookingByReference(db, reference) {
  return db.prepare(`${BOOKING_SELECT} WHERE b.booking_reference = ?`).get(reference);
}

export function findBookingsByUser(db, userId) {
  return db.prepare(`${BOOKING_SELECT} WHERE b.user_id = ? ORDER BY b.id DESC`).all(userId);
}

export function findAllBookings(db) {
  return db.prepare(`${BOOKING_SELECT} ORDER BY b.id DESC`).all();
}

export function findActiveBooking(db, userId, trainId) {
  return db.prepare(`
    SELECT * FROM bookings
    WHERE user_id = ? AND train_id = ?
      AND booking_status IN ('CONFIRMED', 'WAITLISTED', 'RAC_CONFIRMED', 'PAYMENT_PENDING')
    LIMIT 1
  `).get(userId, trainId);
}

/** Live waiting-list queue for one train, with sequential position recalculated. */
export function findWaitingList(db, trainId) {
  const rows = db.prepare(`
    SELECT b.id, b.booking_reference, b.waiting_number, b.booking_time,
           b.user_id, u.name AS user_name, u.email AS user_email
    FROM bookings b
    JOIN users u ON u.id = b.user_id
    WHERE b.train_id = ? AND b.booking_status = 'WAITLISTED'
    ORDER BY b.waiting_number ASC, b.id ASC
  `).all(trainId);
  return rows.map((row, index) => ({ ...row, position: index + 1 }));
}

export function findActiveRacPairForSeat(db, seatId) {
  return db.prepare(`
    SELECT * FROM rac_pairs WHERE seat_id = ? AND status = 'ACTIVE'
  `).get(seatId);
}
