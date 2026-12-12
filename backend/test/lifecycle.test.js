// FULL AUCTION LIFECYCLE test — end to end, on the Supabase
// DEVELOPMENT database only. Uses isolated disposable accounts/items and
// cleans up only what it created. Stripe is mocked; no live calls.
//
// Steps: seller + 2 bidders → auction → competing bids → 8 simultaneous
// bids → invalid/below-min/expired bid attempts → close → winner checks →
// loser payment rejection → mocked winner payment → webhook replay →
// re-close idempotency → cleanup.

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const path = require('path');

try { require('dotenv').config({ path: path.join(__dirname, '..', '.env') }); } catch (_) {}
process.env.JWT_SECRET = process.env.JWT_SECRET || 'lifecycle-test-secret';
process.env.STRIPE_WEBHOOK_SECRET = process.env.STRIPE_WEBHOOK_SECRET || 'whsec_test';

const HAS_DB = Boolean(process.env.SUPABASE_DB_URL || process.env.SUPABASE_DB_URL_DIRECT);

let app, server, base, db, stripeService, worker;
const suffix = `lc${Date.now().toString(36)}`;
const email = (n) => `${n}-${suffix}@test.bidquantum.app`;

const piResults = new Map();
let nextWebhookEvent = null;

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

const register = async (name) => {
  const r = await apiCall('POST', '/auth/register', {
    body: { username: `${name}-${suffix}`, email: email(name), password: 'TestPass123!' }
  });
  assert.strictEqual(r.status, 201, `register ${name}: ${JSON.stringify(r.data)}`);
  return { token: r.data.token, user: r.data.user };
};

const ids = { users: [], items: [], payments: [], events: [] };
const q = (sql, params) => db.query(sql, params);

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
  worker = require('../worker/auctionWorker');
  await new Promise((resolve) => {
    server = app.listen(0, () => { base = `http://127.0.0.1:${server.address().port}`; resolve(); });
  });
});

after(async () => {
  if (!db?.getPool) return;
  const pool = db.getPool();
  try {
    if (ids.payments.length)
      await pool.query(`delete from public.payments where payment_intent_id = any($1)`, [ids.payments]);
    if (ids.events.length)
      await pool.query(`delete from public.stripe_events where event_id = any($1)`, [ids.events]);
    if (ids.payments.length)
      await pool.query(`delete from public.transactions where payment_intent_id = any($1)`, [ids.payments]).catch(() => {});
    if (ids.items.length)
      await pool.query(`delete from public.items where id = any($1)`, [ids.items]); // bids cascade
    if (ids.users.length)
      await pool.query(`delete from public.profiles where id = any($1)`, [ids.users]); // analytics cascade
  } catch (e) { console.error('cleanup error:', e.message); }
  await pool.end().catch(() => {});
  if (server) await new Promise((r) => server.close(r));
});

test('full auction lifecycle', { skip: !HAS_DB, timeout: 120000 }, async (t) => {
  // ---- 1-3. Accounts + auction ----
  const seller = await register('lcseller'); ids.users.push(seller.user.id);
  const bidderA = await register('lcbidderA'); ids.users.push(bidderA.user.id);
  const bidderB = await register('lcbidderB'); ids.users.push(bidderB.user.id);

  const itemRes = await apiCall('POST', '/items', {
    token: seller.token,
    body: {
      title: `Lifecycle ${suffix}`, startingPrice: 100,
      endTime: new Date(Date.now() + 3600e3).toISOString()
    }
  });
  assert.strictEqual(itemRes.status, 201);
  const itemId = itemRes.data.id;
  ids.items.push(itemId);

  // ---- 4-5. Competing bids ----
  let r = await apiCall('POST', `/items/${itemId}/bids`, { token: bidderA.token, body: { bidAmount: 150 } });
  assert.strictEqual(r.status, 201);
  r = await apiCall('POST', `/items/${itemId}/bids`, { token: bidderB.token, body: { bidAmount: 200 } });
  assert.strictEqual(r.status, 201);

  // ---- 6. Eight simultaneous bids (must serialize via row lock) ----
  const amounts = [210, 220, 230, 240, 250, 260, 270, 280];
  const results = await Promise.all(amounts.map((amt) =>
    apiCall('POST', `/items/${itemId}/bids`, { token: bidderA.token, body: { bidAmount: amt } })
      .then((res) => ({ amt, status: res.status }))
  ));
  const accepted = results.filter((x) => x.status === 201);
  assert.ok(accepted.length >= 1 && results.some((x) => x.status !== 201),
    `concurrent bids partially rejected: ${JSON.stringify(results)}`);

  const itemNow = (await apiCall('GET', `/items/${itemId}`)).data;
  const topAmt = Math.max(...accepted.map((x) => x.amt));
  assert.strictEqual(Number(itemNow.currentBid), topAmt, 'current_bid = highest accepted');
  const bidRows = await q(`select bid_amount, user_id from public.bids where item_id=$1 order by bid_amount desc limit 1`, [itemId]);
  assert.strictEqual(Number(bidRows[0].bid_amount), topAmt);
  const topBidderId = bidRows[0].user_id;
  const winnerToken = topBidderId === bidderA.user.id ? bidderA.token : bidderB.token;
  const winnerUser = topBidderId === bidderA.user.id ? bidderA : bidderB;
  const loserUser = topBidderId === bidderA.user.id ? bidderB : bidderA;

  // ---- 7-9. Invalid bids ----
  const unauth = await apiCall('POST', `/items/${itemId}/bids`, { body: { bidAmount: 999 } });
  assert.strictEqual(unauth.status, 401);
  const below = await apiCall('POST', `/items/${itemId}/bids`, { token: loserUser.token, body: { bidAmount: 1 } });
  assert.ok([400, 409].includes(below.status), `below-min rejected (${below.status})`);
  const self = await apiCall('POST', `/items/${itemId}/bids`, { token: seller.token, body: { bidAmount: 999 } });
  assert.strictEqual(self.status, 403, 'seller cannot self-bid');

  // ---- 10-11. Expire + close ----
  await q(`update public.items set end_time = now() - interval '1s' where id=$1`, [itemId]);
  const late = await apiCall('POST', `/items/${itemId}/bids`, { token: loserUser.token, body: { bidAmount: 9999 } });
  assert.strictEqual(late.status, 409, 'expired auction rejects bids');

  // Another test file's sweep may close this item first (shared dev DB,
  // parallel test processes) — closeDueAuctions() sweeps ALL due items.
  // Run it and then assert the authoritative DB state, not the report.
  await worker.closeDueAuctions();
  await worker.closeDueAuctions(); // in case the first sweep raced our UPDATE

  const fin = (await q(`select status, winner_id from public.items where id=$1`, [itemId]))[0];
  assert.strictEqual(fin.status, 'sold', 'auction finalized as sold');
  assert.strictEqual(fin.winner_id, topBidderId, 'DB winner = top bidder');

  // ---- 12-13. Loser unpaid, winner pending ----
  const bidStates = await q(`select user_id, bid_amount, payment_status from public.bids where item_id=$1`, [itemId]);
  const topRow = bidStates.reduce((a, b) => (Number(b.bid_amount) > Number(a.bid_amount) ? b : a));
  assert.strictEqual(topRow.user_id, topBidderId);
  assert.strictEqual(topRow.payment_status, 'pending', 'winning bid pending payment');
  const loserBids = bidStates.filter((b) => b.user_id !== topBidderId);
  assert.ok(loserBids.every((b) => b.payment_status === 'unpaid'), 'losers stay unpaid');

  // ---- 14-15. Loser attempts payment confirmation ----
  const piLoser = `pi_lc_loser_${suffix}`; ids.payments.push(piLoser);
  await q(
    `insert into public.payments (payment_intent_id,user_id,item_id,amount,status,payment_type)
     values ($1,$2,$3,$4,'pending','auction_bid')`,
    [piLoser, loserUser.user.id, itemId, topAmt]
  );
  piResults.set(piLoser, { success: true, metadata: { type: 'auction_bid' }, amount: topAmt });
  const loserPay = await apiCall('POST', '/payments/confirm-payment', {
    token: loserUser.token, body: { paymentIntentId: piLoser }
  });
  assert.strictEqual(loserPay.status, 403, 'loser payment rejected');
  assert.strictEqual((await q(`select status from public.payments where payment_intent_id=$1`, [piLoser]))[0].status, 'pending');

  // ---- 16-17. Winner payment via confirm-payment (mocked Stripe) ----
  const piWin = `pi_lc_winner_${suffix}`; ids.payments.push(piWin);
  await q(
    `insert into public.payments (payment_intent_id,user_id,item_id,amount,status,payment_type)
     values ($1,$2,$3,$4,'pending','auction_bid')`,
    [piWin, winnerUser.user.id, itemId, topAmt]
  );
  piResults.set(piWin, { success: true, metadata: { type: 'auction_bid' }, amount: topAmt });
  const winPay = await apiCall('POST', '/payments/confirm-payment', {
    token: winnerUser.token, body: { paymentIntentId: piWin }
  });
  assert.strictEqual(winPay.status, 200, JSON.stringify(winPay.data));
  assert.strictEqual((await q(`select status from public.payments where payment_intent_id=$1`, [piWin]))[0].status, 'completed');
  const settled = await q(`select payment_status from public.bids where item_id=$1 and payment_intent_id=$2`, [itemId, piWin]);
  assert.strictEqual(settled.length, 1);
  assert.strictEqual(settled[0].payment_status, 'paid');
  assert.strictEqual((await q(`select count(*)::int c from public.bids where item_id=$1 and payment_status='paid'`, [itemId]))[0].c, 1,
    'exactly one bid paid');

  // ---- 18-19. Webhook path on a SECOND auction + replay ----
  const item2 = await apiCall('POST', '/items', {
    token: seller.token,
    body: { title: `Lifecycle2 ${suffix}`, startingPrice: 50, endTime: new Date(Date.now() + 3600e3).toISOString() }
  });
  ids.items.push(item2.data.id);
  await apiCall('POST', `/items/${item2.data.id}/bids`, { token: bidderA.token, body: { bidAmount: 90 } });
  await apiCall('POST', `/items/${item2.data.id}/bids`, { token: bidderB.token, body: { bidAmount: 140 } });
  await q(`update public.items set end_time = now() - interval '1s' where id=$1`, [item2.data.id]);
  await worker.closeDueAuctions();
  const w2 = (await q(`select winner_id from public.items where id=$1`, [item2.data.id]))[0].winner_id;
  const winner2Token = w2 === bidderA.user.id ? bidderA.token : bidderB.token;
  void winner2Token;

  const piWh = `pi_lc_wh_${suffix}`; ids.payments.push(piWh);
  await q(
    `insert into public.payments (payment_intent_id,user_id,item_id,amount,status,payment_type)
     values ($1,$2,$3,140,'pending','auction_bid')`,
    [piWh, w2, item2.data.id]
  );
  const evtId = `evt_lc_${suffix}`; ids.events.push(evtId);
  nextWebhookEvent = {
    id: evtId, type: 'payment_intent.succeeded',
    data: { object: { id: piWh, amount: 14000, metadata: { type: 'auction_bid' } } }
  };
  const wh1 = await fetch(`${base}/api/payments/webhook`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'stripe-signature': 't=1,v1=x' },
    body: '{}'
  });
  assert.strictEqual(wh1.status, 200);
  const wh2 = await fetch(`${base}/api/payments/webhook`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'stripe-signature': 't=1,v1=x' },
    body: '{}'
  });
  const wh2data = await wh2.json();
  assert.strictEqual(wh2data.duplicate, true, 'replayed webhook acknowledged as duplicate');
  assert.strictEqual((await q(`select status from public.payments where payment_intent_id=$1`, [piWh]))[0].status, 'completed');

  // ---- 20-21. Re-close must not alter finalized state ----
  const winnerBefore = (await q(`select winner_id, status from public.items where id=$1`, [itemId]))[0];
  const payBefore = (await q(`select status from public.payments where payment_intent_id=$1`, [piWin]))[0].status;
  const closed2 = await worker.closeDueAuctions();
  assert.ok(!(closed2.auctions || []).some((c) => c.itemId === itemId), 're-close skips finalized auction');
  const winnerAfter = (await q(`select winner_id, status from public.items where id=$1`, [itemId]))[0];
  assert.deepStrictEqual(winnerAfter, winnerBefore, 'winner/state unchanged');
  assert.strictEqual((await q(`select status from public.payments where payment_intent_id=$1`, [piWin]))[0].status, payBefore);

  await t.test('cleanup verification', async () => {
    // Records are removed in after(); assert they still exist now.
    const cnt = await q(`select count(*)::int c from public.items where id=$1`, [itemId]);
    assert.strictEqual(cnt[0].c, 1);
  });
});
