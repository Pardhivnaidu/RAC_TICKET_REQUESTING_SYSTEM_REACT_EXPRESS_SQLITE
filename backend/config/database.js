import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const BACKEND_ROOT = path.resolve(__dirname, '..');
const SCHEMA_PATH = path.join(BACKEND_ROOT, 'database', 'schema.sql');
const SCHEMA_SQL = fs.readFileSync(SCHEMA_PATH, 'utf8');

export const TRAIN_SEED = [
  {
    train_number: '12345',
    train_name: 'Bhubaneswar Express',
    source: 'Bhubaneswar',
    destination: 'New Delhi',
    departure_time: '08:00 AM',
    arrival_time: '08:00 PM',
  },
  {
    train_number: '54321',
    train_name: 'Visakhapatnam Express',
    source: 'Visakhapatnam',
    destination: 'New Delhi',
    departure_time: '09:00 AM',
    arrival_time: '09:00 PM',
  },
];

// Base six distinct berth types. Exactly one Side Lower berth exists per train;
// that berth's confirmed passenger is the only RAC request target.
export const SEAT_SEED = [
  { seat_number: '1', berth_type: 'Lower' },
  { seat_number: '2', berth_type: 'Middle' },
  { seat_number: '3', berth_type: 'Upper' },
  { seat_number: '4', berth_type: 'Side Lower' },
  { seat_number: '5', berth_type: 'Side Upper' },
  { seat_number: '6', berth_type: 'Back Lower' },
];

export const BERTH_CYCLE = SEAT_SEED.map((s) => s.berth_type);

/** Build a berth-type plan for `count` seats with exactly one Side Lower. */
export function buildBerthPlan(count) {
  return Array.from({ length: count }, (_, i) => ({
    seat_number: String(i + 1),
    berth_type: i < 6 ? SEAT_SEED[i].berth_type : BERTH_CYCLE[i % 6] === 'Side Lower'
      ? 'Lower'
      : BERTH_CYCLE[i % 6],
  }));
}

function getTableDdl(db, tableName) {
  return db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(tableName)?.sql ?? '';
}

function createTableDdlFromSchema(tableName) {
  const match = SCHEMA_SQL.match(new RegExp(`CREATE TABLE IF NOT EXISTS ${tableName} \\([\\s\\S]*?\\n\\);`));
  if (!match) throw new Error(`Missing schema definition for ${tableName}`);
  return match[0];
}

/** Rebuild a table using the current schema definition, preserving all compatible columns. */
function rebuildTable(db, tableName) {
  const oldColumns = db.pragma(`table_info(${tableName})`).map((row) => row.name);
  const newDdl = createTableDdlFromSchema(tableName);
  const tempName = `__rac_mig_${tableName}`;
  const tempDdl = newDdl.replace(
    `CREATE TABLE IF NOT EXISTS ${tableName}`,
    `CREATE TABLE ${tempName}`
  );
  const newColumns = [...newDdl.matchAll(/^\s{2}(\w+)\s+(?:INTEGER|TEXT|REAL)/gm)].map((m) => m[1]);
  const copyColumns = oldColumns.filter((col) => newColumns.includes(col));

  db.exec(tempDdl);
  db.exec(`INSERT INTO ${tempName} (${copyColumns.join(', ')}) SELECT ${copyColumns.join(', ')} FROM ${tableName}`);
  db.exec(`DROP TABLE ${tableName}`);
  db.exec(`ALTER TABLE ${tempName} RENAME TO ${tableName}`);
}

/**
 * Idempotent additive migrations for databases created before capacity,
 * sales status, account status, and audit logging existed.
 */
export function applyMigrations(db) {
  const trainsDdl = getTableDdl(db, 'trains');
  const seatsDdl = getTableDdl(db, 'seats');
  const userColumns = db.pragma('table_info(users)').map((row) => row.name);

  const needsTrainRebuild = trainsDdl.includes('total_seats = 6') || !trainsDdl.includes('sales_status');
  const needsSeatRebuild = seatsDdl.includes('UNIQUE (train_id, berth_type)');

  if (!needsTrainRebuild && !needsSeatRebuild && userColumns.includes('status')) return;

  // SQLite cannot ALTER a CHECK constraint or a UNIQUE table constraint, so
  // rebuild the affected tables with foreign keys temporarily disabled.
  db.pragma('foreign_keys = OFF');
  try {
    db.transaction(() => {
      if (needsTrainRebuild) rebuildTable(db, 'trains');
      if (needsSeatRebuild) rebuildTable(db, 'seats');
      if (!userColumns.includes('status')) {
        db.exec("ALTER TABLE users ADD COLUMN status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'SUSPENDED'))");
      }
    }).immediate();
  } finally {
    db.pragma('foreign_keys = ON');
  }
  db.exec(SCHEMA_SQL);
}

export function openDatabase(dbPath) {
  const resolved = path.isAbsolute(dbPath)
    ? dbPath
    : path.resolve(BACKEND_ROOT, dbPath);
  fs.mkdirSync(path.dirname(resolved), { recursive: true });

  const db = new Database(resolved);
  db.pragma('foreign_keys = ON');
  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 5000');
  return db;
}

/**
 * Idempotent base seed: trains and their six seats.
 * Safe to run on every server startup - never creates duplicates.
 */
export function seedTrainsAndSeats(db) {
  const insertTrain = db.prepare(`
    INSERT OR IGNORE INTO trains
      (train_number, train_name, source, destination, departure_time, arrival_time, total_seats, fare)
    VALUES
      (@train_number, @train_name, @source, @destination, @departure_time, @arrival_time, 6, @fare)
  `);
  const findTrain = db.prepare('SELECT id FROM trains WHERE train_number = ?');
  const insertSeat = db.prepare(`
    INSERT OR IGNORE INTO seats (train_id, seat_number, berth_type)
    VALUES (?, ?, ?)
  `);
  const fare = Number(process.env.TICKET_FARE ?? 200);

  db.transaction(() => {
    for (const train of TRAIN_SEED) {
      insertTrain.run({ ...train, fare });
      const { id: trainId } = findTrain.get(train.train_number);
      for (const seat of SEAT_SEED) {
        insertSeat.run(trainId, seat.seat_number, seat.berth_type);
      }
    }
  }).immediate();
}

/**
 * Create DB, apply schema + migrations, and seed base data. Returns the better-sqlite3 handle.
 */
export function initializeDatabase(dbPath = process.env.DB_PATH || './data/rac_booking.sqlite') {
  const db = openDatabase(dbPath);
  db.exec(SCHEMA_SQL);
  applyMigrations(db);
  db.exec(SCHEMA_SQL);
  seedTrainsAndSeats(db);
  return db;
}

/**
 * Execute a function inside a BEGIN IMMEDIATE transaction.
 * IMMEDIATE acquires the RESERVED write lock up front, so two concurrent
 * booking requests are serialized at the database level from the very first read.
 * Retries transient SQLITE_BUSY errors from other connections/processes.
 */
export function withImmediateTransaction(db, fn, maxRetries = 5) {
  const runner = db.transaction(fn);
  let attempt = 0;
  while (true) {
    try {
      return runner.immediate();
    } catch (err) {
      if (err?.code === 'SQLITE_BUSY' && attempt < maxRetries) {
        attempt += 1;
        // Synchronous short backoff (better-sqlite3 is synchronous by design).
        const until = Date.now() + attempt * 25;
        while (Date.now() < until) { /* busy wait */ }
        continue;
      }
      throw err;
    }
  }
}

let singletonDb = null;
export function getDb() {
  if (!singletonDb) {
    singletonDb = initializeDatabase();
  }
  return singletonDb;
}

/** Allows tests to inject an isolated SQLite database. */
export function setDb(db) {
  singletonDb = db;
}

export function closeDb() {
  if (singletonDb) {
    singletonDb.close();
    singletonDb = null;
  }
}
