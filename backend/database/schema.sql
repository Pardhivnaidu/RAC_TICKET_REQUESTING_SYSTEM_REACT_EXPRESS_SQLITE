-- RAC Railway Ticket Booking System - SQLite relational schema
-- SQLite is the single source of truth. Redis is only a read cache.

PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;
PRAGMA busy_timeout = 5000;

CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  name          TEXT    NOT NULL CHECK (length(trim(name)) BETWEEN 2 AND 100),
  email         TEXT    NOT NULL UNIQUE COLLATE NOCASE CHECK (length(trim(email)) <= 254),
  password_hash TEXT    NOT NULL,
  role          TEXT    NOT NULL DEFAULT 'CUSTOMER' CHECK (role IN ('CUSTOMER', 'SUPERVISOR')),
  status        TEXT    NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'SUSPENDED')),
  created_at    TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS trains (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  train_number   TEXT    NOT NULL UNIQUE,
  train_name     TEXT    NOT NULL,
  source         TEXT    NOT NULL,
  destination    TEXT    NOT NULL,
  departure_time TEXT    NOT NULL,
  arrival_time   TEXT    NOT NULL,
  total_seats    INTEGER NOT NULL DEFAULT 6 CHECK (total_seats BETWEEN 1 AND 200),
  fare           REAL    NOT NULL DEFAULT 200 CHECK (fare >= 0),
  waiting_counter INTEGER NOT NULL DEFAULT 0 CHECK (waiting_counter >= 0),
  sales_status   TEXT    NOT NULL DEFAULT 'OPEN' CHECK (sales_status IN ('OPEN', 'SUSPENDED', 'RETIRED')),
  created_at     TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS seats (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  train_id   INTEGER NOT NULL REFERENCES trains(id) ON DELETE CASCADE,
  seat_number TEXT   NOT NULL,
  berth_type TEXT    NOT NULL CHECK (
    berth_type IN ('Side Lower', 'Side Upper', 'Lower', 'Middle', 'Upper', 'Back Lower')
  ),
  created_at TEXT    NOT NULL DEFAULT (datetime('now')),
  UNIQUE (train_id, seat_number)
);

-- Exactly one Side Lower berth per train; that berth's confirmed passenger is
-- the only RAC request target. Other berth types may repeat for larger trains.
CREATE UNIQUE INDEX IF NOT EXISTS idx_seats_one_side_lower_per_train
  ON seats(train_id) WHERE berth_type = 'Side Lower';
CREATE INDEX IF NOT EXISTS idx_seats_train ON seats(train_id);

CREATE TABLE IF NOT EXISTS bookings (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id           INTEGER NOT NULL REFERENCES users(id),
  train_id          INTEGER NOT NULL REFERENCES trains(id),
  seat_id           INTEGER REFERENCES seats(id),
  booking_status    TEXT    NOT NULL CHECK (
    booking_status IN (
      'CONFIRMED', 'WAITLISTED', 'RAC_CONFIRMED', 'CANCELLED',
      'PAYMENT_PENDING', 'PAYMENT_FAILED'
    )
  ),
  booking_reference TEXT    NOT NULL UNIQUE,
  waiting_number    INTEGER CHECK (waiting_number IS NULL OR waiting_number >= 1),
  fare              REAL    NOT NULL DEFAULT 200 CHECK (fare >= 0),
  booking_time      TEXT    NOT NULL DEFAULT (datetime('now')),
  updated_at        TEXT    NOT NULL DEFAULT (datetime('now')),
  CHECK (
    (booking_status = 'WAITLISTED' AND seat_id IS NULL AND waiting_number IS NOT NULL)
    OR (booking_status <> 'WAITLISTED')
  ),
  CHECK (
    (booking_status IN ('CONFIRMED', 'RAC_CONFIRMED') AND seat_id IS NOT NULL)
    OR (booking_status NOT IN ('CONFIRMED', 'RAC_CONFIRMED'))
  )
);

-- A customer cannot hold more than one active booking on the same train.
CREATE UNIQUE INDEX IF NOT EXISTS idx_bookings_active_user_train
  ON bookings(user_id, train_id)
  WHERE booking_status IN ('CONFIRMED', 'WAITLISTED', 'RAC_CONFIRMED', 'PAYMENT_PENDING');

-- Only one passenger can be the confirmed occupant of a seat.
-- A second passenger may share that seat only via an ACTIVE RAC pair.
CREATE UNIQUE INDEX IF NOT EXISTS idx_bookings_confirmed_seat
  ON bookings(seat_id)
  WHERE booking_status = 'CONFIRMED';

CREATE INDEX IF NOT EXISTS idx_bookings_train_status ON bookings(train_id, booking_status);
CREATE INDEX IF NOT EXISTS idx_bookings_waiting_queue ON bookings(train_id, waiting_number)
  WHERE booking_status = 'WAITLISTED';
CREATE INDEX IF NOT EXISTS idx_bookings_user ON bookings(user_id);

CREATE TABLE IF NOT EXISTS seat_holds (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  seat_id    INTEGER NOT NULL REFERENCES seats(id),
  user_id    INTEGER NOT NULL REFERENCES users(id),
  booking_id INTEGER NOT NULL UNIQUE REFERENCES bookings(id),
  hold_status TEXT   NOT NULL DEFAULT 'ACTIVE' CHECK (
    hold_status IN ('ACTIVE', 'CONFIRMED', 'RELEASED', 'EXPIRED')
  ),
  expires_at TEXT    NOT NULL,
  created_at TEXT    NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT    NOT NULL DEFAULT (datetime('now'))
);

-- Guarantees at the database level that two requests never hold the same seat.
CREATE UNIQUE INDEX IF NOT EXISTS idx_seat_holds_active_seat
  ON seat_holds(seat_id)
  WHERE hold_status = 'ACTIVE';

CREATE INDEX IF NOT EXISTS idx_seat_holds_expiry ON seat_holds(hold_status, expires_at);
CREATE INDEX IF NOT EXISTS idx_seat_holds_user ON seat_holds(user_id);

CREATE TABLE IF NOT EXISTS rac_requests (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  requester_booking_id INTEGER NOT NULL REFERENCES bookings(id),
  target_booking_id   INTEGER NOT NULL REFERENCES bookings(id),
  requester_id        INTEGER NOT NULL REFERENCES users(id),
  target_user_id      INTEGER NOT NULL REFERENCES users(id),
  status              TEXT    NOT NULL DEFAULT 'PENDING' CHECK (
    status IN ('PENDING', 'ACCEPTED', 'REJECTED', 'INVALIDATED')
  ),
  created_at          TEXT    NOT NULL DEFAULT (datetime('now')),
  updated_at          TEXT    NOT NULL DEFAULT (datetime('now')),
  CHECK (requester_booking_id <> target_booking_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_rac_requests_one_pending_per_requester
  ON rac_requests(requester_booking_id)
  WHERE status = 'PENDING';

CREATE INDEX IF NOT EXISTS idx_rac_requests_target ON rac_requests(target_booking_id, status);
CREATE INDEX IF NOT EXISTS idx_rac_requests_requester ON rac_requests(requester_id, status);

CREATE TABLE IF NOT EXISTS rac_pairs (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  train_id            INTEGER NOT NULL REFERENCES trains(id),
  seat_id             INTEGER NOT NULL REFERENCES seats(id),
  confirmed_booking_id INTEGER NOT NULL UNIQUE REFERENCES bookings(id),
  waiting_booking_id  INTEGER NOT NULL UNIQUE REFERENCES bookings(id),
  status              TEXT    NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'ENDED')),
  created_at          TEXT    NOT NULL DEFAULT (datetime('now')),
  CHECK (confirmed_booking_id <> waiting_booking_id)
);

-- Only one waiting-list passenger may share a given Side Lower berth at a time.
CREATE UNIQUE INDEX IF NOT EXISTS idx_rac_pairs_active_seat
  ON rac_pairs(seat_id)
  WHERE status = 'ACTIVE';

CREATE INDEX IF NOT EXISTS idx_rac_pairs_train ON rac_pairs(train_id, status);

CREATE TABLE IF NOT EXISTS payments (
  id                   INTEGER PRIMARY KEY AUTOINCREMENT,
  booking_id           INTEGER NOT NULL REFERENCES bookings(id),
  amount               REAL    NOT NULL CHECK (amount >= 0),
  payment_method       TEXT    NOT NULL DEFAULT 'UPI' CHECK (payment_method = 'UPI'),
  payment_status       TEXT    NOT NULL CHECK (payment_status IN ('SUCCESS', 'FAILED', 'REFUNDED')),
  transaction_reference TEXT  NOT NULL UNIQUE,
  created_at           TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_payments_booking ON payments(booking_id);

CREATE TABLE IF NOT EXISTS booking_transactions (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  booking_id          INTEGER NOT NULL REFERENCES bookings(id),
  saga_type           TEXT    NOT NULL DEFAULT 'BOOKING' CHECK (
    saga_type IN ('BOOKING', 'PROMOTION')
  ),
  transaction_status  TEXT    NOT NULL DEFAULT 'STARTED' CHECK (
    transaction_status IN ('STARTED', 'IN_PROGRESS', 'COMPLETED', 'COMPENSATED', 'FAILED')
  ),
  current_step        TEXT    NOT NULL,
  error_message       TEXT,
  idempotency_key     TEXT    UNIQUE,
  created_at          TEXT    NOT NULL DEFAULT (datetime('now')),
  updated_at          TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_saga_booking ON booking_transactions(booking_id);
CREATE INDEX IF NOT EXISTS idx_saga_status ON booking_transactions(transaction_status);

CREATE TABLE IF NOT EXISTS saga_events (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  saga_id   INTEGER NOT NULL REFERENCES booking_transactions(id) ON DELETE CASCADE,
  step      TEXT    NOT NULL,
  status    TEXT    NOT NULL CHECK (
    status IN ('STARTED', 'SUCCESS', 'FAILED', 'COMPENSATION', 'COMPENSATION_FAILED')
  ),
  details   TEXT,
  created_at TEXT   NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_saga_events_saga ON saga_events(saga_id);

CREATE TABLE IF NOT EXISTS audit_logs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_id    INTEGER REFERENCES users(id),
  actor_email TEXT    NOT NULL,
  action      TEXT    NOT NULL,
  entity_type TEXT    NOT NULL,
  entity_id   INTEGER,
  details     TEXT,
  created_at  TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_action ON audit_logs(action);
CREATE INDEX IF NOT EXISTS idx_audit_logs_entity ON audit_logs(entity_type, entity_id);
