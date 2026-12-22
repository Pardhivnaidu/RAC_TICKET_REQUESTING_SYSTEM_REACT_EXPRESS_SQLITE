import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers.js';

let ctx;
test.before(async () => { ctx = await startTestServer(); });
test.after(async () => { await ctx.close(); });

test('register creates CUSTOMER with bcrypt hash and HTTP-only JWT cookie', async () => {
  const res = await ctx.request('POST', '/api/auth/register', {
    body: { name: 'Alice', email: 'alice@example.com', password: 'Pass@1234' },
  });
  assert.equal(res.status, 201);
  assert.equal(res.data.user.role, 'CUSTOMER');
  assert.equal(res.data.user.email, 'alice@example.com');
  assert.equal(res.data.token, undefined, 'JWT must not be exposed in JSON response');
  assert.match(res.setCookie, /HttpOnly/i);
  assert.match(res.setCookie, /SameSite=Strict/i);
  assert.match(res.cookie, /^rac_token=/);

  const row = ctx.db.prepare('SELECT password_hash FROM users WHERE email = ?').get('alice@example.com');
  assert.match(row.password_hash, /^\$2[aby]\$/);
  assert.notEqual(row.password_hash, 'Pass@1234');
});

test('login verifies password and rejects bad credentials', async () => {
  const bad = await ctx.request('POST', '/api/auth/login', {
    body: { email: 'alice@example.com', password: 'wrong' },
  });
  assert.equal(bad.status, 401);

  const good = await ctx.login('alice@example.com', 'Pass@1234');
  assert.equal(good.user.email, 'alice@example.com');
  assert.match(good.setCookie, /HttpOnly/i);
});

test('duplicate registration and invalid input are rejected', async () => {
  const dup = await ctx.request('POST', '/api/auth/register', {
    body: { name: 'Alice 2', email: 'ALICE@example.com', password: 'Pass@1234' },
  });
  assert.equal(dup.status, 409);

  const weak = await ctx.request('POST', '/api/auth/register', {
    body: { name: 'Bob', email: 'bob@example.com', password: '123' },
  });
  assert.equal(weak.status, 400);
  assert.ok(weak.data.error.details.password);
});

test('CSRF header is required on state-changing requests', async () => {
  const alice = await ctx.login('alice@example.com');
  const res = await ctx.request('POST', '/api/bookings', {
    body: { trainId: 1 },
    cookie: alice.cookie,
    headers: { 'X-Requested-With': '' },
  });
  assert.equal(res.status, 403);
});

test('customers cannot access supervisor endpoints; supervisors can', async () => {
  const alice = await ctx.login('alice@example.com');
  for (const path of [
    '/api/supervisor/overview',
    '/api/supervisor/bookings',
    '/api/supervisor/waiting-list',
    '/api/supervisor/rac',
    '/api/supervisor/transactions',
    '/api/supervisor/payments',
  ]) {
    const res = await ctx.request('GET', path, { cookie: alice.cookie });
    assert.equal(res.status, 403, `Customer should be denied ${path}`);
  }

  const sup = await ctx.request('GET', '/api/supervisor/overview', { cookie: ctx.supervisor.cookie });
  assert.equal(sup.status, 200);
  assert.equal(sup.data.counts.trains, 2);
  assert.equal(sup.data.counts.seats, 12);
});

test('logout clears the authentication cookie', async () => {
  const alice = await ctx.login('alice@example.com');
  const out = await ctx.request('POST', '/api/auth/logout', { cookie: alice.cookie });
  assert.equal(out.status, 200);
  assert.match(out.setCookie, /Expires=Thu, 01 Jan 1970/i);

  // A browser discards the cookie on logout; subsequent unauthenticated /me fails.
  const me = await ctx.request('GET', '/api/auth/me');
  assert.equal(me.status, 401);
});
