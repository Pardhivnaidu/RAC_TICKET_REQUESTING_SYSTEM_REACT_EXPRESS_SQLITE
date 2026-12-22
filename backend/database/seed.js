import bcrypt from 'bcryptjs';
import { initializeDatabase } from '../config/database.js';
import { findUserByEmail } from '../models/userModel.js';
import { createRedisClient } from '../config/redis.js';

/**
 * Development-only demo account seeding + idempotent base data setup.
 * Production refuses to seed default credentials.
 */
export async function seedDatabase(dbPath) {
  const db = initializeDatabase(dbPath);
  const redis = createRedisClient();

  if (process.env.NODE_ENV === 'production') {
    console.log('[seed] Base trains and seats ready. Demo account seeding skipped in production.');
    db.close();
    return;
  }

  const demoAccounts = [
    {
      label: 'customer',
      name: process.env.SEED_CUSTOMER_NAME || 'Demo Customer',
      email: (process.env.SEED_CUSTOMER_EMAIL || 'customer@rac.local').toLowerCase(),
      password: process.env.SEED_CUSTOMER_PASSWORD || 'Customer@123',
      role: 'CUSTOMER',
    },
    {
      label: 'supervisor',
      name: process.env.SEED_SUPERVISOR_NAME || 'Supervisor',
      email: (process.env.SEED_SUPERVISOR_EMAIL || 'supervisor@rac.local').toLowerCase(),
      password: process.env.SEED_SUPERVISOR_PASSWORD || 'Supervisor@123',
      role: 'SUPERVISOR',
    },
  ];

  for (const account of demoAccounts) {
    if (!findUserByEmail(db, account.email)) {
      const hash = await bcrypt.hash(account.password, 10);
      db.prepare(`
        INSERT INTO users (name, email, password_hash, role)
        VALUES (?, ?, ?, ?)
      `).run(account.name, account.email, hash, account.role);
      console.log(`[seed] Development ${account.label} created: ${account.email}`);
    } else {
      console.log(`[seed] ${account.label} already exists: ${account.email}`);
    }
  }

  const trainCount = db.prepare('SELECT COUNT(*) AS c FROM trains').get().c;
  const seatCount = db.prepare('SELECT COUNT(*) AS c FROM seats').get().c;
  console.log(`[seed] Ready: ${trainCount} trains, ${seatCount} seats.`);

  await redis.disconnect();
  db.close();
}

if (process.argv[1]?.endsWith('seed.js')) {
  seedDatabase().catch((err) => {
    console.error('[seed] Failed:', err);
    process.exitCode = 1;
  });
}
