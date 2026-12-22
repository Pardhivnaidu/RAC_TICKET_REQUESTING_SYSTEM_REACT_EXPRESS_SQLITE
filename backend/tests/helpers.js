import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { initializeDatabase, setDb } from '../config/database.js';
import { setCache } from '../config/cache.js';
import { createRedisService } from '../services/redisService.js';
import { createApp } from '../app.js';

export function createMemoryRedis() {
  const store = new Map();
  const stats = { get: 0, set: 0, del: 0, keys: 0 };
  let ready = true;
  const memory = {
    stats,
    setReady(value) { ready = value; },
    isReady: () => ready,
    isAvailable: () => ready,
    clear() { store.clear(); },
    async get(key) { stats.get += 1; return store.has(key) ? store.get(key) : null; },
    async set(key, value) { stats.set += 1; store.set(key, value); return 'OK'; },
    async del(...args) {
      const keys = args.flat();
      stats.del += keys.length;
      for (const key of keys) store.delete(key);
      return keys.length;
    },
    async keys(pattern) {
      stats.keys += 1;
      const regex = new RegExp(`^${pattern.replace(/\*/g, '.*')}$`);
      return [...store.keys()].filter((k) => regex.test(k));
    },
  };
  // Expose as `.client` so createRedisService never touches the real ioredis client.
  memory.client = memory;
  return memory;
}

export async function startTestServer({ paymentTimeoutSeconds = 60, seedSupervisor = true } = {}) {
  process.env.NODE_ENV = 'test';
  process.env.JWT_SECRET = 'test-jwt-secret-at-least-16-chars';
  process.env.CLIENT_ORIGIN = 'http://localhost:5173';
  process.env.PAYMENT_TIMEOUT_SECONDS = String(paymentTimeoutSeconds);
  process.env.TICKET_FARE = '200';

  const dbPath = path.join(os.tmpdir(), `rac-test-${crypto.randomUUID()}.sqlite`);
  const db = initializeDatabase(dbPath);
  setDb(db);

  if (seedSupervisor) {
    const bcrypt = (await import('bcryptjs')).default;
    db.prepare(`
      INSERT INTO users (name, email, password_hash, role) VALUES (?, ?, ?, 'SUPERVISOR')
    `).run('Supervisor', 'supervisor@rac.local', await bcrypt.hash('Supervisor@123', 4));
  }

  const fakeRedis = createMemoryRedis();
  const cache = createRedisService(fakeRedis);
  setCache(cache);

  const server = createApp().listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  async function request(method, urlPath, { body, cookie, headers = {} } = {}) {
    const res = await fetch(`${baseUrl}${urlPath}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        ...(cookie ? { Cookie: cookie } : {}),
        ...headers,
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    const setCookie = res.headers.get('set-cookie');
    return {
      status: res.status,
      data,
      headers: res.headers,
      cookie: setCookie ? setCookie.split(';')[0] : null,
      setCookie,
    };
  }

  async function register(name, email, password = 'Pass@1234') {
    const res = await request('POST', '/api/auth/register', { body: { name, email, password } });
    if (res.status !== 201) throw new Error(`Register failed (${res.status}): ${JSON.stringify(res.data)}`);
    return { user: res.data.user, cookie: res.cookie, setCookie: res.setCookie };
  }

  async function login(email, password = 'Pass@1234') {
    const res = await request('POST', '/api/auth/login', { body: { email, password } });
    if (res.status !== 200) throw new Error(`Login failed (${res.status}): ${JSON.stringify(res.data)}`);
    return { user: res.data.user, cookie: res.cookie, setCookie: res.setCookie };
  }

  const supervisor = await login('supervisor@rac.local', 'Supervisor@123');

  async function close() {
    await new Promise((resolve) => server.close(resolve));
    db.close();
    for (const suffix of ['', '-wal', '-shm']) {
      if (fs.existsSync(dbPath + suffix)) fs.unlinkSync(dbPath + suffix);
    }
  }

  return { db, cache, fakeRedis, server, baseUrl, request, register, login, supervisor, close };
}
