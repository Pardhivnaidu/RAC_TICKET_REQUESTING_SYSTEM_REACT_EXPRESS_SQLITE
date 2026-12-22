import { createRedisClient } from './redis.js';
import { createRedisService } from '../services/redisService.js';

let redisHandle = null;
let redisService = null;

/** Initialize once at server startup; never throws if Redis is unavailable. */
export async function initializeCache(options = {}) {
  if (redisService && !options.force) return redisService;
  redisHandle = createRedisClient(options);
  await redisHandle.connect();
  redisService = createRedisService(redisHandle);
  return redisService;
}

export function getCache() {
  if (!redisService) {
    redisService = createRedisService(createRedisClient());
  }
  return redisService;
}

/** Allows tests to inject an in-memory cache or a fake Redis service. */
export function setCache(service) {
  redisService = service;
}

export async function shutdownCache() {
  if (redisHandle) await redisHandle.disconnect();
  redisHandle = null;
  redisService = null;
}
