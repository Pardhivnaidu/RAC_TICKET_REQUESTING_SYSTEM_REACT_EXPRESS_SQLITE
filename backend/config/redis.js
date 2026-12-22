import Redis from 'ioredis';

const REDIS_HOST = process.env.REDIS_HOST || '127.0.0.1';
const REDIS_PORT = Number(process.env.REDIS_PORT || 6379);
export const REDIS_CACHE_TTL = Math.max(1, Number(process.env.REDIS_CACHE_TTL ?? process.env.REDIS_TTL_SECONDS ?? 30));

/**
 * Shared Redis client (local cache only).
 * - lazyConnect + retry strategy: Redis outages never prevent app startup.
 * - SQLite remains the source of truth for all bookings/availability.
 */
export const redisClient = new Redis({
  host: REDIS_HOST,
  port: REDIS_PORT,
  lazyConnect: true,
  enableOfflineQueue: false,
  maxRetriesPerRequest: 1,
  connectTimeout: 500,
  retryStrategy(times) {
    // Keep retrying gently; never throw/crash the app.
    return Math.min(times * 200, 2000);
  },
});

redisClient.on('connect', () => {
  console.log(`[redis] Connecting to ${REDIS_HOST}:${REDIS_PORT}...`);
});

redisClient.on('ready', () => {
  console.log(`[redis] Connected (${REDIS_HOST}:${REDIS_PORT}) cache TTL=${REDIS_CACHE_TTL}s`);
});

redisClient.on('error', (err) => {
  // Logged only; callers fall back to SQLite.
  console.warn(`[redis] Connection/error: ${err.message} (SQLite fallback active)`);
});

redisClient.on('end', () => {
  console.warn('[redis] Connection closed (SQLite fallback active)');
});

export function isRedisReady() {
  return redisClient.status === 'ready';
}

/**
 * Connect without throwing. Safe to call during server startup.
 */
export async function connectRedis() {
  if (isRedisReady()) return true;
  if (redisClient.status === 'connecting') return false;
  try {
    await redisClient.connect();
    return isRedisReady();
  } catch (err) {
    console.warn(`[redis] Initial connect failed: ${err.message} (SQLite fallback active)`);
    return false;
  }
}

export async function disconnectRedis() {
  try {
    if (redisClient.status !== 'end') {
      await redisClient.quit();
    }
  } catch {
    try { redisClient.disconnect(); } catch { /* ignore */ }
  }
}

/**
 * Backward-compatible handle used by existing config/cache.js.
 * Keeps the previous shape (isAvailable/connect/disconnect/ttlSeconds/client).
 */
export function createRedisClient(options = {}) {
  // If a custom host/port is passed (tests), create an isolated client.
  const wantsCustom =
    options.host !== undefined || options.port !== undefined || options.forceNew;
  const client = wantsCustom
    ? new Redis({
        host: options.host ?? REDIS_HOST,
        port: Number(options.port ?? REDIS_PORT),
        lazyConnect: true,
        enableOfflineQueue: false,
        maxRetriesPerRequest: 1,
        connectTimeout: 500,
        retryStrategy: (times) => Math.min(times * 200, 2000),
      })
    : redisClient;

  const ttlSeconds = Number(options.ttlSeconds ?? process.env.REDIS_CACHE_TTL ?? process.env.REDIS_TTL_SECONDS ?? REDIS_CACHE_TTL);
  if (wantsCustom) {
    client.on('error', (err) => console.warn(`[redis] Connection/error: ${err.message}`));
  }

  return {
    client,
    ttlSeconds,
    isAvailable: () => client.status === 'ready',
    connect: async () => {
      if (client.status === 'ready' || client.status === 'connecting') return;
      try {
        await client.connect();
      } catch (err) {
        console.warn(`[redis] Connect failed (${err.message}); SQLite fallback active.`);
      }
    },
    disconnect: async () => {
      try {
        if (client.status !== 'end') await client.quit();
      } catch {
        try { client.disconnect(); } catch { /* ignore */ }
      }
    },
  };
}

export default redisClient;
