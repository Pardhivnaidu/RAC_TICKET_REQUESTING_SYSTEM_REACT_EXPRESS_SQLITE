import { isRedisReady, redisClient as defaultClient, REDIS_CACHE_TTL } from '../config/redis.js';

function normalizePart(value) {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9:_-]/g, '');
}

export const CACHE_KEYS = {
  trainDetails: (trainId) => `train:details:${Number(trainId)}`,
  availability: (trainId) => `train:availability:${Number(trainId)}`,
  waitingCount: (trainId) => `train:waiting-count:${Number(trainId)}`,
  totalSeats: (trainId) => `train:total-seats:${Number(trainId)}`,
  trainSearch: (source, destination) => {
    const src = normalizePart(source) || 'any';
    const dst = normalizePart(destination) || 'any';
    return `train:search:${src}:${dst}`;
  },
  // Backward-compatible prefix used by older code paths.
  trainSearchPrefix: 'train:search:',
};

/**
 * Redis read-through cache for TRAIN SEARCH / AVAILABILITY data only.
 *
 * NOT cached (by design): booking confirmations, JWT/auth state, payments,
 * UPI PINs, seat holds, RAC pairs, personal booking details.
 *
 * SQLite is ALWAYS the source of truth. Every Redis operation is safe to fail.
 */
export function createRedisService(redisHandle) {
  const client = redisHandle?.client ?? defaultClient;
  const ttlSeconds = () => Math.max(
    1,
    Number(process.env.REDIS_CACHE_TTL ?? process.env.REDIS_TTL_SECONDS ?? redisHandle?.ttlSeconds ?? REDIS_CACHE_TTL)
  );

  const ready = () => {
    if (typeof redisHandle?.isAvailable === 'function') return redisHandle.isAvailable();
    return isRedisReady();
  };

  async function safeGet(key) {
    if (!ready()) return { hit: false, value: null, bypass: true };
    try {
      const raw = await client.get(key);
      if (raw === null || raw === undefined) {
        return { hit: false, value: null, bypass: false };
      }
      return { hit: true, value: JSON.parse(raw), bypass: false };
    } catch (err) {
      console.warn(`[redis] GET failed for ${key}: ${err.message}`);
      return { hit: false, value: null, bypass: true };
    }
  }

  async function safeSet(key, value, ttl = ttlSeconds()) {
    if (!ready()) return false;
    try {
      await client.set(key, JSON.stringify(value), 'EX', Math.max(1, Number(ttl)));
      return true;
    } catch (err) {
      console.warn(`[redis] SET failed for ${key}: ${err.message}`);
      return false;
    }
  }

  async function safeDel(...keys) {
    const flat = keys.flat().filter(Boolean);
    if (!flat.length || !ready()) return 0;
    try {
      return await client.del(...flat);
    } catch (err) {
      console.warn(`[redis] DEL failed (${flat.join(', ')}): ${err.message}`);
      return 0;
    }
  }

  async function safeScanDel(pattern) {
    if (!ready()) return 0;
    let deleted = 0;
    try {
      // SCAN is preferred over KEYS; fall back to KEYS if unavailable.
      if (typeof client.scan === 'function') {
        let cursor = '0';
        do {
          const [next, batch] = await client.scan(cursor, 'MATCH', pattern, 'COUNT', 100);
          cursor = String(next);
          if (batch?.length) {
            deleted += await client.del(...batch);
          }
        } while (cursor !== '0');
      } else {
        const keys = await client.keys(pattern);
        if (keys?.length) deleted = await client.del(...keys);
      }
    } catch (err) {
      console.warn(`[redis] Pattern invalidation failed for ${pattern}: ${err.message}`);
    }
    return deleted;
  }

  /**
   * Cache-aside read:
   *  1. GET key from Redis
   *  2. HIT  -> parse JSON and return cached value
   *  3. MISS -> load from SQLite (source of truth), SET with TTL, return value
   * On any Redis error, falls back to SQLite (BYPASS).
   */
  async function getOrLoad(key, loader, ttl = ttlSeconds()) {
    const cached = await safeGet(key);
    if (cached.hit) {
      return { data: cached.value, cache: 'HIT', key };
    }
    const data = await loader();
    // Only cache non-nullish defined results.
    if (data !== undefined) {
      await safeSet(key, data, ttl);
    }
    return { data, cache: cached.bypass ? 'BYPASS' : 'MISS', key };
  }

  async function invalidateTrain(trainId) {
    const id = Number(trainId);
    await safeDel(
      CACHE_KEYS.trainDetails(id),
      CACHE_KEYS.availability(id),
      CACHE_KEYS.waitingCount(id),
      CACHE_KEYS.totalSeats(id)
    );
    // Search results may include this train's availability snapshot.
    await safeScanDel('train:search:*');
  }

  async function invalidateAllTrainCaches() {
    await safeScanDel('train:*');
  }

  return {
    isReady: ready,
    ttlSeconds,
    get: safeGet,
    set: safeSet,
    del: safeDel,
    getOrLoad,
    invalidateTrain,
    invalidateAllTrainCaches,
    invalidatePattern: safeScanDel,
    keys: CACHE_KEYS,
  };
}

export function createNoopRedisService() {
  const noop = async () => ({ hit: false, value: null, bypass: true });
  return {
    isReady: () => false,
    ttlSeconds: () => REDIS_CACHE_TTL,
    get: noop,
    set: async () => false,
    del: async () => 0,
    getOrLoad: async (_key, loader) => ({ data: await loader(), cache: 'BYPASS', key: _key }),
    invalidateTrain: async () => 0,
    invalidateAllTrainCaches: async () => 0,
    invalidatePattern: async () => 0,
    keys: CACHE_KEYS,
  };
}
