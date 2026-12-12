// HTTP-level API tests against the real Express app + real Supabase dev DB.
// Stripe is fully mocked — no live API calls. Skipped without SUPABASE_DB_URL.
//
//   cd backend && npm test
//
// Covers: /api/bids alias, PATCH field protection, username uniqueness
// (register + profile update + case-insensitive + concurrent), and the
// payment state machine incl. webhook idempotency.

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const path = require('path');

try { require('dotenv').config({ path: path.join(__dirname, '..', '.env') }); } catch (_) {}
process.env.JWT_SECRET = process.env.JWT_SECRET || 'api-test-secret';
process.env.STRIPE_WEBHOOK_SECRET = process.env.STRIPE_WEBHOOK_SECRET || 'whsec_test';

const HAS_DB = Boolean(process.env.SUPABASE_DB_URL || process.env.SUPABASE_DB_URL_DIRECT);

let app, server, base, db, stripeService;
const suffix = `api${Date.now().toString(36)}`;
const email = (n) => `${n}-${suffix}@test.bidquantum.app`;

// ---- Stripe mocks (singleton module — safe, no live calls) ----
const piResults = new Map();       // paymentIntentId -> confirmPayment result
let nextWebhookEvent = null;       // event object returned by constructEvent

const apiCall = async (method, p, { token, body } = {}) => {
  const res = await fetch(`${base}/api${p}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    },
    body: body ? JSON.stringify(body) : undefined
  });
  let data = null;
  try { data = await res.json(); } catch (_) {}
  return { status: res.status, data };
};

const webhookCall = async (event) => {
  nextWebhookEvent = event;
  const res = await fetch(`${base}/api/payments/webhook`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'stripe-signature': 't=1,v1=fake' },
    body: JSON.stringify({ mocked: true })
  });
  let data = null;
  try { data = await res.json(); } catch (_) {}
  return { status: res.status, data };
};

const register = async (name) => {
  const r = await apiCall('POST', '/auth/register', {
    body: { username: `${name}-${suffix}`, email: email(name), password: 'TestPass123!' }
  });
  assert.strictEqual(r.status, 201, `register ${name}: ${JSON.stringify(r.data)}`);
  return { token: r.data.token, user: r.data.user };
};

const created = { userIds: [], itemIds: [], piIds: [], eventIds: [] };

before(async () => {
  if (!HAS_DB) return;
  stripeService = require('../config/stripe');
  stripeService.confirmPayment = async (id) =>
    piResults.get(id) || { success: false, status: 'requires_payment_method' };
  stripeService.getStripeClient = () => ({
    webhooks: { constructEvent: () => nextWebhookEvent }
  });
  app = require('../app');
  db = require('../config/db');
  await new Promise((resolve) => {
    server = app.listen(0, () => { base = `http://127.0.0.1:${server.address().port}`; resolve(); });
  });
});

after(async () => {
  if (db?.getPool) {
    const pool = db.getPool();
    try {
      if (created.piIds.length) {
        await pool.query(`delete from public.payments where payment_intent_id = any($1)`, [created.piIds]);
      }
      if (created.eventIds.length) {
        await pool.query(`delete from public.stripe_events where event_id = any($1)`, [created.eventIds]);
      }
      // Ledger rows for this run's payment intents (external_id embeds the pi).
      await pool.query(
        `delete from public.transactions where payment_intent_id = any($1)`,
        [created.piIds]
      ).catch(() => {});
      if (created.itemIds.length) {
        await pool.query(`delete from public.items where id = any($1)`, [created.itemIds]);
      }
      if (created.userIds.length) {
        await pool.query(`delete from public.profiles where id = any($1)`, [created.userIds]);
      }
    } catch (e) { console.error('cleanup error:', e.message); }
    await pool.end().catch(() => {});
  }
  if (server) await new Promise((r) => server.close(r));
});

// Shared fixtures for the payment suite.
const users = {};
const auction = {};

const setupAuction = async () => {
  users.seller = await register('pseller');
  users.winner = await register('pwinner');
  users.loser = await register('ploser');
  for (const u of Object.values(users)) created.userIds.push(u.user.id);

  const item = await apiCall('POST', '/items', {
    token: users.seller.token,
    body: {
      title: `PayTest ${suffix}`, startingPrice: 100,
      endTime: new Date(Date.now() + 3600e3).toISOString()
    }
  });
  assert.strictEqual(item.status, 201);
  auction.itemId = item.data.id;
  created.itemIds.push(auction.itemId);

  // Winner bids 200, loser bids 150 — winner holds the top bid.
  for (const [who, amt] of [['loser', 150], ['winner', 200]]) {
    const b = await apiCall('POST', `/items/${auction.itemId}/bids`, {
      token: users[who].token, body: { bidAmount: amt }
    });
    assert.strictEqual(b.status, 201, `bid ${who}: ${JSON.stringify(b.data)}`);
  }

  // Finalize: force end_time past, run the closing function.
  await db.query(`update public.items set end_time = now() - interval '1s' where id = $1`, [auction.itemId]);
  const { closeDueAuctions } = require('../worker/auctionWorker');
  await closeDueAuctions();
  // Parallel test files share this dev DB and may close the item first —
  // assert authoritative DB state rather than this sweep's report.
  await closeDueAuctions();

  const finRow = (await db.query(`select winner_id, status from public.items where id=$1`, [auction.itemId]))[0];
  assert.strictEqual(finRow.winner_id, users.winner.user.id);
  assert.strictEqual(finRow.status, 'sold');
};

const insertPayment = async (piId, userId, amount) => {
  created.piIds.push(piId);
  await db.query(
    `insert into public.payments (payment_intent_id, user_id, item_id, amount, status, payment_type)
     values ($1,$2,$3,$4,'pending','auction_bid')`,
    [piId, userId, auction.itemId, amount]
  );
};

const bidRow = async (piId) =>
  (await db.query(`select * from public.bids where payment_intent_id=$1`, [piId]))[0];

const payRow = async (piId) =>
  (await db.query(`select * from public.payments where payment_intent_id=$1`, [piId]))[0];

// ---------------- Bidding / listing API ----------------

test('GET /api/bids and GET /api/items return serialized data', { skip: !HAS_DB }, async () => {
  const bids = await apiCall('GET', '/bids');
  assert.strictEqual(bids.status, 200);
  assert.ok(Array.isArray(bids.data));
  for (const b of bids.data) {
    assert.ok(!('password_hash' in b) && !('email' in b), 'no private fields leaked');
  }

  const items = await apiCall('GET', '/items');
  assert.strictEqual(items.status, 200);
  assert.ok(Array.isArray(items.data));
});

test('PATCH /items/:id cannot modify bid-engine fields', { skip: !HAS_DB }, async () => {
  const seller = await register('eseller');
  created.userIds.push(seller.user.id);
  const item = await apiCall('POST', '/items', {
    token: seller.token,
    body: { title: `EditTest ${suffix}`, startingPrice: 50 }
  });
  created.itemIds.push(item.data.id);

  const before = (await db.query(`select current_bid, previous_bid from public.items where id=$1`, [item.data.id]))[0];

  const patch = await apiCall('PATCH', `/items/${item.data.id}`, {
    token: seller.token,
    body: {
      title: `Renamed ${suffix}`, hearts: 5, itemDetail: 'edited',
      currentBid: 9999, previousBid: 8888, current_bid: 9999,
      bidCount: 42, winnerId: seller.user.id, winningBidId: 'fake', status: 'sold'
    }
  });
  assert.strictEqual(patch.status, 200);

  const after = (await db.query(
    `select current_bid, previous_bid, status, winner_id, title, hearts from public.items where id=$1`,
    [item.data.id]
  ))[0];
  assert.strictEqual(Number(after.current_bid), Number(before.current_bid), 'current_bid untouched');
  assert.strictEqual(after.previous_bid, before.previous_bid, 'previous_bid untouched');
  assert.strictEqual(after.status, 'active', 'status not settable via PATCH');
  assert.strictEqual(after.winner_id, null, 'winner_id untouched');
  assert.strictEqual(after.title, `Renamed ${suffix}`, 'title update still works');
  assert.strictEqual(after.hearts, 5, 'hearts update still works');
});

test('non-owner cannot PATCH another user\'s item', { skip: !HAS_DB }, async () => {
  const a = await register('ownera');
  const b = await register('ownerb');
  created.userIds.push(a.user.id, b.user.id);
  const item = await apiCall('POST', '/items', {
    token: a.token, body: { title: `OwnTest ${suffix}` }
  });
  created.itemIds.push(item.data.id);
  const r = await apiCall('PATCH', `/items/${item.data.id}`, {
    token: b.token, body: { title: 'hijack' }
  });
  assert.strictEqual(r.status, 403);
});

// ---------------- Username uniqueness ----------------

test('duplicate and case-insensitive usernames return 409', { skip: !HAS_DB }, async () => {
  const u = await register('dupuser');
  created.userIds.push(u.user.id);

  const same = await apiCall('POST', '/auth/register', {
    body: { username: `dupuser-${suffix}`, email: email('dup2'), password: 'TestPass123!' }
  });
  assert.strictEqual(same.status, 409);

  const mixed = await apiCall('POST', '/auth/register', {
    body: { username: `DUPUSER-${suffix.toUpperCase()}`, email: email('dup3'), password: 'TestPass123!' }
  });
  assert.strictEqual(mixed.status, 409, 'case-insensitive duplicate rejected');
});

test('concurrent duplicate registrations cannot both succeed', { skip: !HAS_DB }, async () => {
  const name = `race-${suffix}`;
  const mk = () => apiCall('POST', '/auth/register', {
    body: { username: name, email: email(`race${Math.random().toString(36).slice(2, 7)}`), password: 'TestPass123!' }
  });
  const [r1, r2] = await Promise.all([mk(), mk()]);
  const statuses = [r1.status, r2.status].sort();
  assert.deepStrictEqual(statuses, [201, 409], `expected one 201 + one 409, got ${statuses}`);
  const winner = r1.status === 201 ? r1 : r2;
  created.userIds.push(winner.data.user.id);

  const cnt = await db.query(`select count(*)::int c from public.profiles where lower(btrim(username))=lower($1)`, [name]);
  assert.strictEqual(cnt[0].c, 1, 'exactly one profile with that username');
});

test('PATCH /auth/profile enforces username uniqueness', { skip: !HAS_DB }, async () => {
  const a = await register('patcha');
  const b = await register('patchb');
  created.userIds.push(a.user.id, b.user.id);

  const clash = await apiCall('PATCH', '/auth/profile', {
    token: b.token, body: { username: `PATCHA-${suffix.toUpperCase()}` }
  });
  assert.strictEqual(clash.status, 409, 'case-insensitive clash on profile update');

  const ok = await apiCall('PATCH', '/auth/profile', {
    token: b.token, body: { username: `patchb-renamed-${suffix}` }
  });
  assert.strictEqual(ok.status, 200);
  assert.strictEqual(ok.data.username, `patchb-renamed-${suffix}`);
});

// ---------------- Payments ----------------

test('payment suite setup: finalized auction with winner + loser', { skip: !HAS_DB }, async () => {
  await setupAuction();
});

test('losing bidder cannot confirm payment', { skip: !HAS_DB }, async () => {
  const pi = `pi_test_loser_${suffix}`;
  await insertPayment(pi, users.loser.user.id, 200);
  piResults.set(pi, { success: true, metadata: { type: 'auction_bid' }, amount: 200 });

  const r = await apiCall('POST', '/payments/confirm-payment', {
    token: users.loser.token, body: { paymentIntentId: pi }
  });
  assert.strictEqual(r.status, 403);
  assert.strictEqual((await payRow(pi)).status, 'pending', 'payment not completed');
});

test('winner confirms valid payment; bid marked paid; idempotent replay', { skip: !HAS_DB }, async () => {
  const pi = `pi_test_winner_${suffix}`;
  await insertPayment(pi, users.winner.user.id, 200);
  piResults.set(pi, { success: true, metadata: { type: 'auction_bid' }, amount: 200 });

  const r = await apiCall('POST', '/payments/confirm-payment', {
    token: users.winner.token, body: { paymentIntentId: pi }
  });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  assert.strictEqual((await payRow(pi)).status, 'completed');
  const bid = await bidRow(pi);
  assert.ok(bid, 'winning bid carries the payment intent');
  assert.strictEqual(bid.payment_status, 'paid');

  // Second confirmation: idempotent success, no duplicate writes.
  const r2 = await apiCall('POST', '/payments/confirm-payment', {
    token: users.winner.token, body: { paymentIntentId: pi }
  });
  assert.strictEqual(r2.status, 200);
  assert.strictEqual(r2.data.message, 'Payment already confirmed');
});

test('payment on an ACTIVE auction is rejected', { skip: !HAS_DB }, async () => {
  const seller = await register('activeseller');
  const bidder = await register('activebidder');
  created.userIds.push(seller.user.id, bidder.user.id);
  const item = await apiCall('POST', '/items', {
    token: seller.token,
    body: { title: `ActivePay ${suffix}`, startingPrice: 10, endTime: new Date(Date.now() + 3600e3).toISOString() }
  });
  created.itemIds.push(item.data.id);
  await apiCall('POST', `/items/${item.data.id}/bids`, { token: bidder.token, body: { bidAmount: 20 } });

  const pi = `pi_test_active_${suffix}`;
  created.piIds.push(pi);
  await db.query(
    `insert into public.payments (payment_intent_id, user_id, item_id, amount, status, payment_type)
     values ($1,$2,$3,20,'pending','auction_bid')`,
    [pi, bidder.user.id, item.data.id]
  );
  piResults.set(pi, { success: true, metadata: { type: 'auction_bid' }, amount: 20 });

  const r = await apiCall('POST', '/payments/confirm-payment', {
    token: bidder.token, body: { paymentIntentId: pi }
  });
  assert.strictEqual(r.status, 409, 'active auction cannot be paid');
  assert.strictEqual((await payRow(pi)).status, 'pending');
});

test('payment amount mismatch is rejected', { skip: !HAS_DB }, async () => {
  const pi = `pi_test_amount_${suffix}`;
  await insertPayment(pi, users.winner.user.id, 999); // winning bid is 200
  piResults.set(pi, { success: true, metadata: { type: 'auction_bid' }, amount: 999 });

  const r = await apiCall('POST', '/payments/confirm-payment', {
    token: users.winner.token, body: { paymentIntentId: pi }
  });
  assert.strictEqual(r.status, 409);
  assert.strictEqual((await payRow(pi)).status, 'pending');
});

// ---------------- Webhooks ----------------

const succeededEvent = (piId, cents, eventId) => ({
  id: eventId, type: 'payment_intent.succeeded',
  data: { object: { id: piId, amount: cents, metadata: { type: 'auction_bid' } } }
});

test('webhook success settles payment + winning bid once; replay is idempotent', { skip: !HAS_DB }, async () => {
  // Fresh auction so this payment isn't the one already confirmed above.
  const seller = await register('whseller');
  const w = await register('whwinner');
  const l = await register('whloser');
  created.userIds.push(seller.user.id, w.user.id, l.user.id);
  const item = await apiCall('POST', '/items', {
    token: seller.token,
    body: { title: `WHTest ${suffix}`, startingPrice: 50, endTime: new Date(Date.now() + 3600e3).toISOString() }
  });
  created.itemIds.push(item.data.id);
  await apiCall('POST', `/items/${item.data.id}/bids`, { token: l.token, body: { bidAmount: 80 } });
  await apiCall('POST', `/items/${item.data.id}/bids`, { token: w.token, body: { bidAmount: 120 } });
  await db.query(`update public.items set end_time = now() - interval '1s' where id=$1`, [item.data.id]);
  const { closeDueAuctions } = require('../worker/auctionWorker');
  await closeDueAuctions();

  const pi = `pi_test_wh_${suffix}`;
  created.piIds.push(pi);
  await db.query(
    `insert into public.payments (payment_intent_id, user_id, item_id, amount, status, payment_type)
     values ($1,$2,$3,120,'pending','auction_bid')`,
    [pi, w.user.id, item.data.id]
  );

  const evtId = `evt_test_${suffix}`;
  created.eventIds.push(evtId);
  const r1 = await webhookCall(succeededEvent(pi, 12000, evtId));
  assert.strictEqual(r1.status, 200);
  assert.strictEqual((await payRow(pi)).status, 'completed');
  const bids = await db.query(`select payment_status from public.bids where item_id=$1 and payment_intent_id=$2`, [item.data.id, pi]);
  assert.strictEqual(bids.length, 1, 'exactly one bid settled');
  assert.strictEqual(bids[0].payment_status, 'paid');

  // Replay same event id → acknowledged duplicate, no reprocessing.
  const r2 = await webhookCall(succeededEvent(pi, 12000, evtId));
  assert.strictEqual(r2.status, 200);
  assert.strictEqual(r2.data.duplicate, true);

  // Delayed failure event must NOT downgrade the completed payment.
  const failEvt = `evt_fail_${suffix}`;
  created.eventIds.push(failEvt);
  const r3 = await webhookCall({
    id: failEvt, type: 'payment_intent.payment_failed',
    data: { object: { id: pi, amount: 12000 } }
  });
  assert.strictEqual(r3.status, 200);
  assert.strictEqual((await payRow(pi)).status, 'completed', 'completed survives delayed failure');
});

test('webhook ignores unfinalized auctions for bid settlement', { skip: !HAS_DB }, async () => {
  const seller = await register('wfseller');
  const bidder = await register('wfbidder');
  created.userIds.push(seller.user.id, bidder.user.id);
  const item = await apiCall('POST', '/items', {
    token: seller.token,
    body: { title: `WFActive ${suffix}`, startingPrice: 10, endTime: new Date(Date.now() + 3600e3).toISOString() }
  });
  created.itemIds.push(item.data.id);
  await apiCall('POST', `/items/${item.data.id}/bids`, { token: bidder.token, body: { bidAmount: 30 } });

  const pi = `pi_test_wf_${suffix}`;
  created.piIds.push(pi);
  await db.query(
    `insert into public.payments (payment_intent_id, user_id, item_id, amount, status, payment_type)
     values ($1,$2,$3,30,'pending','auction_bid')`,
    [pi, bidder.user.id, item.data.id]
  );

  const evtId = `evt_wf_${suffix}`;
  created.eventIds.push(evtId);
  const r = await webhookCall(succeededEvent(pi, 3000, evtId));
  assert.strictEqual(r.status, 200);
  assert.strictEqual((await payRow(pi)).status, 'completed', 'payment itself completes');
  const bids = await db.query(`select payment_status from public.bids where item_id=$1`, [item.data.id]);
  assert.ok(bids.every((b) => b.payment_status === 'unpaid'), 'no bid settled on active auction');
});

test('GET /api/realtime/token degrades cleanly without real Ably credentials', { skip: !HAS_DB }, async () => {
  // backend/.env ships a placeholder ABLY_API_KEY — isConfigured() rejects
  // it, so the endpoint must 503 rather than leak a broken tokenRequest.
  const anon = await apiCall('GET', '/realtime/token');
  assert.strictEqual(anon.status, 503);
});
