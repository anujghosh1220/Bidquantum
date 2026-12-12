// Tests for migration 0003: unified auction closing (manual PATCH vs
// worker) and the financial transactions ledger. Real dev DB, mocked Stripe.

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const path = require('path');

try { require('dotenv').config({ path: path.join(__dirname, '..', '.env') }); } catch (_) {}
process.env.JWT_SECRET = process.env.JWT_SECRET || 'closing-test-secret';
process.env.STRIPE_WEBHOOK_SECRET = process.env.STRIPE_WEBHOOK_SECRET || 'whsec_test';

const HAS_DB = Boolean(process.env.SUPABASE_DB_URL || process.env.SUPABASE_DB_URL_DIRECT);

let app, server, base, db, worker;
const suffix = `cl${Date.now().toString(36)}`;
const email = (n) => `${n}-${suffix}@test.bidquantum.app`;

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

const webhook = async (event) => {
  nextWebhookEvent = event;
  const res = await fetch(`${base}/api/payments/webhook`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'stripe-signature': 't=1,v1=fake' },
    body: '{}'
  });
  return { status: res.status, data: await res.json().catch(() => null) };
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
  const stripeService = require('../config/stripe');
  stripeService.getStripeClient = () => ({ webhooks: { constructEvent: () => nextWebhookEvent } });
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
    if (ids.items.length)
      await pool.query(`delete from public.items where id = any($1)`, [ids.items]);
    if (ids.users.length)
      await pool.query(`delete from public.profiles where id = any($1)`, [ids.users]);
    // Ledger rows reference payments/items/users with SET NULL FKs — remove
    // any leftover test ledger entries by external_id prefix.
    await pool.query(`delete from public.transactions where external_id like $1`, [`%${suffix}%`]);
    await pool.query(`delete from public.transactions where description like $1`, [`%${suffix}%`]).catch(() => {});
  } catch (e) { console.error('cleanup error:', e.message); }
  await pool.end().catch(() => {});
  if (server) await new Promise((r) => server.close(r));
});

// ---------- Unified closing ----------

test('manual close via PATCH /items/:id/status uses close_auction authority', { skip: !HAS_DB }, async () => {
  const seller = await register('clseller'); ids.users.push(seller.user.id);
  const b1 = await register('clbidder1'); ids.users.push(b1.user.id);
  const b2 = await register('clbidder2'); ids.users.push(b2.user.id);

  const item = await apiCall('POST', '/items', {
    token: seller.token,
    body: { title: `ManualClose ${suffix}`, startingPrice: 50, endTime: new Date(Date.now() + 3600e3).toISOString() }
  });
  ids.items.push(item.data.id);
  await apiCall('POST', `/items/${item.data.id}/bids`, { token: b1.token, body: { bidAmount: 100 } });
  await apiCall('POST', `/items/${item.data.id}/bids`, { token: b2.token, body: { bidAmount: 180 } });

  // Attacker-controlled winner id must be ignored.
  const close = await apiCall('PATCH', `/items/${item.data.id}/status`, {
    token: seller.token,
    body: { status: 'sold', winnerId: b1.user.id } // b1 is NOT the top bidder
  });
  assert.strictEqual(close.status, 200);
  assert.strictEqual(close.data.status, 'sold');
  assert.strictEqual(close.data.winnerId, b2.user.id, 'authoritative winner = top bidder, not client value');

  // Winning bid initialized to pending; losers unpaid.
  const bids = await q(`select user_id, payment_status, bid_amount from public.bids where item_id=$1 order by bid_amount desc`, [item.data.id]);
  assert.strictEqual(bids[0].payment_status, 'pending');
  assert.strictEqual(bids[0].user_id, b2.user.id);
  assert.strictEqual(bids[1].payment_status, 'unpaid');

  // Analytics recorded exactly once for this close.
  const wonBefore = (await q(`select won_bids from public.user_analytics where user_id=$1`, [b2.user.id]))[0]?.won_bids || 0;
  assert.ok(wonBefore >= 1, 'winner analytics recorded');

  // Re-close: terminal state protection returns 409, no state change.
  const again = await apiCall('PATCH', `/items/${item.data.id}/status`, {
    token: seller.token, body: { status: 'sold', winnerId: b1.user.id }
  });
  assert.strictEqual(again.status, 409, 're-close of sold auction returns 409');
  const wonAfter = (await q(`select won_bids from public.user_analytics where user_id=$1`, [b2.user.id]))[0]?.won_bids || 0;
  assert.strictEqual(wonAfter, wonBefore, 'no duplicate analytics on re-close attempt');
});

test('worker close and manual close produce identical outcomes', { skip: !HAS_DB }, async () => {
  const seller = await register('wkseller'); ids.users.push(seller.user.id);
  const w = await register('wkbidder'); ids.users.push(w.user.id);

  // Item A: closed by the worker. Created active, bid placed, THEN expired.
  const a = await apiCall('POST', '/items', {
    token: seller.token,
    body: { title: `WorkerClose ${suffix}`, startingPrice: 10, endTime: new Date(Date.now() + 3600e3).toISOString() }
  });
  ids.items.push(a.data.id);
  const bidA = await apiCall('POST', `/items/${a.data.id}/bids`, { token: w.token, body: { bidAmount: 60 } });
  assert.strictEqual(bidA.status, 201, `worker-path bid: ${JSON.stringify(bidA.data)}`);
  await q(`update public.items set end_time = now() - interval '1s' where id=$1`, [a.data.id]);

  // Item B: closed manually via the status endpoint.
  const b = await apiCall('POST', '/items', {
    token: seller.token,
    body: { title: `ManualClose2 ${suffix}`, startingPrice: 10, endTime: new Date(Date.now() + 3600e3).toISOString() }
  });
  ids.items.push(b.data.id);
  const bidB = await apiCall('POST', `/items/${b.data.id}/bids`, { token: w.token, body: { bidAmount: 70 } });
  assert.strictEqual(bidB.status, 201, `manual-path bid: ${JSON.stringify(bidB.data)}`);

  await worker.closeDueAuctions(); // closes A (B still active)
  await apiCall('PATCH', `/items/${b.data.id}/status`, { token: seller.token, body: { status: 'sold' } });

  for (const id of [a.data.id, b.data.id]) {
    const item = (await q(`select status, winner_id from public.items where id=$1`, [id]))[0];
    const bid = (await q(`select payment_status from public.bids where item_id=$1 order by bid_amount desc limit 1`, [id]))[0];
    assert.strictEqual(item.status, 'sold');
    assert.strictEqual(item.winner_id, w.user.id);
    assert.strictEqual(bid.payment_status, 'pending', `item ${id} winning bid pending`);
  }

  // Manual 'sold' on already-closed item returns 409 (terminal state protection).
  const res = await apiCall('PATCH', `/items/${a.data.id}/status`, { token: seller.token, body: { status: 'sold' } });
  assert.strictEqual(res.status, 409, 're-close of sold auction returns 409');
});

// ---------- Ledger ----------

const mkSoldAuction = async (tag) => {
  const seller = await register(`${tag}seller`); ids.users.push(seller.user.id);
  const w = await register(`${tag}winner`); ids.users.push(w.user.id);
  const item = await apiCall('POST', '/items', {
    token: seller.token,
    body: { title: `${tag} ${suffix}`, startingPrice: 10, endTime: new Date(Date.now() + 3600e3).toISOString() }
  });
  ids.items.push(item.data.id);
  await apiCall('POST', `/items/${item.data.id}/bids`, { token: w.token, body: { bidAmount: 100 } });
  await apiCall('PATCH', `/items/${item.data.id}/status`, { token: seller.token, body: { status: 'sold' } });
  return { seller, w, itemId: item.data.id };
};

const mkPayment = async (pi, userId, itemId, amount) => {
  ids.payments.push(pi);
  await q(
    `insert into public.payments (payment_intent_id,user_id,item_id,amount,status,payment_type)
     values ($1,$2,$3,$4,'pending','auction_bid')`,
    [pi, userId, itemId, amount]
  );
};

const ledgerRows = (pi) => q(`select * from public.transactions where payment_intent_id=$1`, [pi]);

test('ledger: webhook success writes one payment row; replay cannot duplicate', { skip: !HAS_DB }, async () => {
  const { w, itemId } = await mkSoldAuction('ledA');
  const pi = `pi_led_a_${suffix}`;
  await mkPayment(pi, w.user.id, itemId, 100);

  const evt1 = `evt_led_a1_${suffix}`; ids.events.push(evt1);
  await webhook({
    id: evt1, type: 'payment_intent.succeeded',
    data: { object: { id: pi, amount: 10000, metadata: {} } }
  });
  let rows = await ledgerRows(pi);
  assert.strictEqual(rows.length, 1, 'one ledger payment row');
  assert.strictEqual(rows[0].transaction_type, 'payment');
  assert.strictEqual(rows[0].status, 'completed');
  assert.strictEqual(Number(rows[0].amount), 100);
  assert.strictEqual(rows[0].external_id, `payment:${pi}`);
  assert.strictEqual(rows[0].item_id, itemId);
  assert.strictEqual(rows[0].user_id, w.user.id);

  // Different Stripe event id, same payment intent → deduped by external_id.
  const evt2 = `evt_led_a2_${suffix}`; ids.events.push(evt2);
  await webhook({
    id: evt2, type: 'payment_intent.succeeded',
    data: { object: { id: pi, amount: 10000, metadata: {} } }
  });
  rows = await ledgerRows(pi);
  assert.strictEqual(rows.length, 1, 'replayed success cannot duplicate ledger row');
});

test('ledger: confirm-payment and webhook share one ledger row', { skip: !HAS_DB }, async () => {
  const { w, itemId } = await mkSoldAuction('ledB');
  const pi = `pi_led_b_${suffix}`;
  await mkPayment(pi, w.user.id, itemId, 100);

  // Path 1: API confirmation (mock Stripe success).
  const stripeService = require('../config/stripe');
  const orig = stripeService.confirmPayment;
  stripeService.confirmPayment = async () => ({ success: true, metadata: { type: 'auction_bid' }, amount: 100 });
  try {
    const r = await apiCall('POST', '/payments/confirm-payment', {
      token: w.token, body: { paymentIntentId: pi }
    });
    assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  } finally {
    stripeService.confirmPayment = orig;
  }
  assert.strictEqual((await ledgerRows(pi)).length, 1, 'API path wrote ledger row');

  // Path 2: late webhook for the same intent — must not add a second row.
  const evt = `evt_led_b_${suffix}`; ids.events.push(evt);
  await webhook({
    id: evt, type: 'payment_intent.succeeded',
    data: { object: { id: pi, amount: 10000, metadata: {} } }
  });
  const rows = await ledgerRows(pi);
  assert.strictEqual(rows.length, 1, 'cross-path dedupe: still one payment ledger row');
});

test('ledger: refund writes traceable row; refund replay deduped', { skip: !HAS_DB }, async () => {
  const { w, itemId } = await mkSoldAuction('ledC');
  const pi = `pi_led_c_${suffix}`;
  await mkPayment(pi, w.user.id, itemId, 100);

  const evtPay = `evt_led_c1_${suffix}`; ids.events.push(evtPay);
  await webhook({
    id: evtPay, type: 'payment_intent.succeeded',
    data: { object: { id: pi, amount: 10000, metadata: {} } }
  });

  const reId = `re_led_c_${suffix}`;
  const evtRef = `evt_led_c2_${suffix}`; ids.events.push(evtRef);
  const refundEvent = {
    id: evtRef, type: 'charge.refunded',
    data: { object: { payment_intent: pi, refunds: { data: [{ id: reId }] } } }
  };
  await webhook(refundEvent);
  let rows = await ledgerRows(pi);
  const refunds = rows.filter((r) => r.transaction_type === 'refund');
  assert.strictEqual(refunds.length, 1, 'one refund ledger row');
  assert.strictEqual(refunds[0].external_id, `refund:${reId}`);
  assert.strictEqual(refunds[0].status, 'refunded');
  assert.strictEqual((await q(`select status from public.payments where payment_intent_id=$1`, [pi]))[0].status, 'refunded');

  // Replay: NEW stripe event id but SAME refund id → external_id dedupe.
  const evtRef2 = `evt_led_c3_${suffix}`; ids.events.push(evtRef2);
  await webhook({ ...refundEvent, id: evtRef2 });
  rows = await ledgerRows(pi);
  assert.strictEqual(rows.filter((r) => r.transaction_type === 'refund').length, 1,
    'refund replay cannot duplicate ledger row');
});

test('ledger: pending/failed payments produce no ledger rows', { skip: !HAS_DB }, async () => {
  const { w, itemId } = await mkSoldAuction('ledD');
  const pi = `pi_led_d_${suffix}`;
  await mkPayment(pi, w.user.id, itemId, 100);

  const evt = `evt_led_d_${suffix}`; ids.events.push(evt);
  await webhook({
    id: evt, type: 'payment_intent.payment_failed',
    data: { object: { id: pi, amount: 10000 } }
  });
  assert.strictEqual((await ledgerRows(pi)).length, 0, 'failed payment → no ledger row');
  assert.strictEqual((await q(`select status from public.payments where payment_intent_id=$1`, [pi]))[0].status, 'failed');
});
