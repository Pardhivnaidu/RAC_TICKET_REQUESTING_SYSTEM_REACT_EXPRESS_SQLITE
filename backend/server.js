import dotenv from 'dotenv';
dotenv.config();

import { createApp } from './app.js';
import { getDb, initializeDatabase } from './config/database.js';
import { getCache, initializeCache, shutdownCache } from './config/cache.js';
import { expireStaleHolds } from './services/bookingService.js';

async function main() {
  initializeDatabase(); // creates SQLite schema + idempotent trains/seats
  await initializeCache(); // graceful SQLite fallback if Redis is down

  const app = createApp();
  const port = Number(process.env.PORT || 5000);
  const server = app.listen(port, () => {
    console.log(`[server] RAC Railway API listening on http://localhost:${port}`);
    console.log(`[server] Redis cache: ${getCache().isReady() ? 'connected' : 'off (SQLite fallback)'}`);
  });

  // Periodically expire stale seat holds and promote waiting-list passengers.
  const intervalMs = Math.max(1, Number(process.env.HOLD_SWEEP_INTERVAL_SECONDS || 5)) * 1000;
  const sweeper = setInterval(async () => {
    try {
      await expireStaleHolds({ db: getDb(), cache: getCache() });
    } catch (err) {
      console.error('[sweeper] Hold expiration failed:', err.message);
    }
  }, intervalMs);
  sweeper.unref();

  const shutdown = async () => {
    clearInterval(sweeper);
    server.close(async () => {
      await shutdownCache();
      process.exit(0);
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('[server] Startup failed:', err);
  process.exit(1);
});
