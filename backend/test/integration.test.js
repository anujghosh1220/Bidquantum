// Integration tests against a REAL Supabase database.
// Skipped entirely unless SUPABASE_DB_URL (and JWT_SECRET) are configured —
// these mutate data, so point them at a dev project, never production.
//
//   SUPABASE_DB_URL=postgresql://... JWT_SECRET=test-secret npm test
//
// Covers: register/login, item creation, bid validation, CONCURRENT bids
// (the critical auction-engine guarantee), and auction completion.

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const path = require('path');

// Load backend/.env so SUPABASE_DB_URL is visible to the skip-gate below
// (app.js also loads dotenv, but only after this check runs).
try { require('dotenv').config({ path: path.join(__dirname, '..', '.env') }); } catch (_) {}

process.env.JWT_SECRET = process.env.JWT_SECRET || 'integration-test-secret';

const HAS_DB = Boolean(process.env.SUPABASE_DB_URL || process.env.SUPABASE_DB_URL_DIRECT);

let app, server, base, db;
const tokens = {};
const suffix = Date.now().toString(36);

const apiCall = async (method, path, { token, body } = {}) => {
  const res = await fetch(`${base}/api${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    },
    body: body ? JSON.stringify(body) : undefined
  });
  let data = null;
  try { data = await res.json(); } catch (_) { /* empty */ }
  return { status: res.status, data };
};

before(async () => {
  if (!HAS_DB) return;
  app = require('../app');
  db = require('../config/db');
  await new Promise((resolve) => {
    server = app.listen(0, () => { base = `http://127.0.0.1:${server.address().port}`; resolve(); });
  });
});

after(async () => {
  // Remove only the disposable accounts/items this run created.
  if (db?.getPool && HAS_DB) {
    try {
      const pool = db.getPool();
      const users = await pool.query(
        `select id from public.profiles where email like $1`, [`%-${suffix}@test.bidquantum.app`]
      );
      const uids = users.rows.map((r) => r.id);
      if (uids.length) {
        await pool.query(`delete from public.items where seller_id = any($1::uuid[])`, [uids]);
        await pool.query(`delete from public.profiles where id = any($1::uuid[])`, [uids]);
      }
    } catch (e) { console.error('integration cleanup error:', e.message); }
  }
  if (server) await new Promise((r) => server.close(r));
  if (db?.getPool) await db.getPool().end().catch(() => {});
});

// Unique email per run so re-runs don't collide on the unique constraint.
const email = (name) => `${name}-${suffix}@test.bidquantum.app`;

test('register + login issue JWTs and /auth/me resolves the profile', { skip: !HAS_DB }, async () => {
  const reg = await apiCall('POST', '/auth/register', {
    body: { username: `seller-${suffix}`, email: email('seller'), password: 'TestPass123!', city: 'Testville' }
  });
  assert.strictEqual(reg.status, 201);
  assert.ok(reg.data.token, 'register returns a JWT');
  tokens.seller = reg.data.token;

  const login = await apiCall('POST', '/auth/login', {
    body: { email: email('seller'), password: 'TestPass123!' }
  });
  assert.strictEqual(login.status, 200);
  assert.ok(login.data.token);

  const me = await apiCall('GET', '/auth/me', { token: tokens.seller });
  assert.strictEqual(me.status, 200);
  assert.strictEqual(me.data.email, email('seller'));

  const bad = await apiCall('POST', '/auth/login', {
    body: { email: email('seller'), password: 'wrong-password' }
  });
  assert.strictEqual(bad.status, 401);
});

test('auction lifecycle: create → invalid bids rejected → concurrent bids → close', { skip: !HAS_DB }, async () => {
  // Second user (bidder).
  const regB = await apiCall('POST', '/auth/register', {
    body: { username: `bidder-${suffix}`, email: email('bidder'), password: 'TestPass123!' }
  });
  assert.strictEqual(regB.status, 201);
  tokens.bidder = regB.data.token;
  const bidderId = regB.data.user.id;

  // Seller creates an auction ending in ~2 minutes.
  const endTime = new Date(Date.now() + 120e3).toISOString();
  const item = await apiCall('POST', '/items', {
    token: tokens.seller,
    body: { title: `Concurrency test ${suffix}`, startingPrice: 100, currentBid: 0, endTime, status: 'active' }
  });
  assert.strictEqual(item.status, 201);
  const itemId = item.data.id;
  assert.ok(itemId);

  // Invalid: unauthenticated bid.
  const anon = await apiCall('POST', `/items/${itemId}/bids`, { body: { bidAmount: 150 } });
  assert.strictEqual(anon.status, 401);

  // Invalid: below starting price.
  const low = await apiCall('POST', `/items/${itemId}/bids`, { token: tokens.bidder, body: { bidAmount: 50 } });
  assert.strictEqual(low.status, 400);

  // Invalid: seller cannot bid on own item.
  const self = await apiCall('POST', `/items/${itemId}/bids`, { token: tokens.seller, body: { bidAmount: 150 } });
  assert.strictEqual(self.status, 403);

  // CONCURRENCY: 8 simultaneous bids at increasing amounts.
  // place_bid() serializes on the row lock; each bid sees the previous
  // committed current_bid, so exactly the bids meeting the increment win.
  const attempts = await Promise.all(
    [110, 120, 130, 140, 150, 160, 170, 180].map((amt) =>
      apiCall('POST', `/items/${itemId}/bids`, { token: tokens.bidder, body: { bidAmount: amt } })
        .then((r) => ({ amt, ...r }))
    )
  );

  const accepted = attempts.filter((a) => a.status === 201);
  const rejected = attempts.filter((a) => a.status !== 201);
  assert.ok(accepted.length >= 1, 'at least one concurrent bid accepted');
  assert.ok(rejected.length >= 1, 'stale concurrent bids rejected');

  // Authoritative state: exactly one leader, current_bid = max accepted.
  const afterItem = await apiCall('GET', `/items/${itemId}`);
  const finalBid = Math.max(...accepted.map((a) => a.amt));
  assert.strictEqual(Number(afterItem.data.currentBid), finalBid,
    'current_bid equals highest accepted bid');

  const bidsRes = await apiCall('GET', `/items/${itemId}/bids`);
  const top = bidsRes.data[0];
  assert.strictEqual(Number(top.bidAmount), finalBid, 'highest bid row is the winner');

  // Duplicate-submission safety: re-submitting the SAME amount the user
  // already holds at top is rejected (must beat own bid + increment).
  const dup = await apiCall('POST', `/items/${itemId}/bids`, { token: tokens.bidder, body: { bidAmount: finalBid } });
  assert.ok([400, 409].includes(dup.status), `duplicate bid rejected (got ${dup.status})`);

  // Force-close via the worker path and verify winner resolution.
  // NOTE: close_due_auctions() sweeps ALL due items with SKIP LOCKED — when
  // test files run in parallel, another suite's sweep may close this item
  // first, so we assert on the authoritative DB outcome rather than which
  // sweep happened to report it.
  await db.query(`update public.items set end_time = now() - interval '1 second' where id = $1`, [itemId]);
  const { closeDueAuctions } = require('../worker/auctionWorker');
  await closeDueAuctions();

  const closedItem = (await apiCall('GET', `/items/${itemId}`)).data;
  assert.strictEqual(closedItem.status, 'sold', 'worker close marks item sold');
  assert.strictEqual(closedItem.winnerId, bidderId, 'winner is the top bidder');

  // Idempotent: a second sweep must not re-close or double-count.
  const again = await closeDueAuctions();
  assert.ok(!(again.auctions || []).some((c) => c.itemId === itemId),
    'second sweep skips the already-closed auction');
});
