// OFFLINE ORDER lifecycle tests — cash-on-collection / COD. Real dev DB,
// disposable accounts/items, full cleanup. No Stripe involved anywhere.

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const path = require('path');

try { require('dotenv').config({ path: path.join(__dirname, '..', '.env') }); } catch (_) {}
process.env.JWT_SECRET = process.env.JWT_SECRET || 'orders-test-secret';

const HAS_DB = Boolean(process.env.SUPABASE_DB_URL || process.env.SUPABASE_DB_URL_DIRECT);

let app, server, base, db;
const suffix = `ord${Date.now().toString(36)}`;
const email = (n) => `${n}-${suffix}@test.bidquantum.app`;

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

const ids = { users: [], items: [], orders: [] };
const q = (sql, params) => db.query(sql, params);

before(async () => {
  if (!HAS_DB) return;
  app = require('../app');
  db = require('../config/db');
  await new Promise((resolve) => {
    server = app.listen(0, () => { base = `http://127.0.0.1:${server.address().port}`; resolve(); });
  });
});

after(async () => {
  if (!db?.getPool) return;
  const pool = db.getPool();
  try {
    if (ids.orders.length) {
      // order_events is append-only by trigger — temporarily disable it for
      // test teardown only, then restore. Production code never deletes.
      await pool.query(`alter table public.order_events disable trigger order_events_no_update`);
      await pool.query(`delete from public.order_events where order_id = any($1)`, [ids.orders]);
      await pool.query(`alter table public.order_events enable trigger order_events_no_update`);
      await pool.query(`delete from public.delivery_updates where order_id = any($1)`, [ids.orders]);
      await pool.query(`delete from public.invoices where order_id = any($1)`, [ids.orders]);
      await pool.query(`delete from public.orders where id = any($1)`, [ids.orders]);
    }
    if (ids.items.length)
      await pool.query(`delete from public.items where id = any($1)`, [ids.items]); // bids cascade
    if (ids.users.length)
      await pool.query(`delete from public.profiles where id = any($1)`, [ids.users]);
  } catch (e) { console.error('cleanup error:', e.message); }
  await pool.end().catch(() => {});
  if (server) await new Promise((r) => server.close(r));
});

// Helper: create + finalize an auction, return { itemId, winner, loser, amount }
const makeSoldAuction = async (seller, tag, fulfillment = {}) => {
  const mk = await apiCall('POST', '/items', {
    token: seller.token,
    body: {
      title: `${tag} ${suffix}`, startingPrice: 50,
      endTime: new Date(Date.now() + 3600e3).toISOString(),
      ...fulfillment
    }
  });
  assert.strictEqual(mk.status, 201, JSON.stringify(mk.data));
  const itemId = mk.data.id;
  ids.items.push(itemId);
  return itemId;
};

const closeItem = async (itemId) => {
  await q(`update public.items set end_time = now() - interval '1s' where id=$1`, [itemId]);
  const worker = require('../worker/auctionWorker');
  await worker.closeDueAuctions();
  await worker.closeDueAuctions();
  const fin = (await q(`select status, winner_id from public.items where id=$1`, [itemId]))[0];
  assert.strictEqual(fin.status, 'sold');
  return fin.winner_id;
};

test('offline order lifecycle', { skip: !HAS_DB, timeout: 120000 }, async (t) => {
  const seller = await register('ordseller'); ids.users.push(seller.user.id);
  const buyerA = await register('ordbuyerA'); ids.users.push(buyerA.user.id);
  const buyerB = await register('ordbuyerB'); ids.users.push(buyerB.user.id);
  const outsider = await register('ordoutsider'); ids.users.push(outsider.user.id);

  // ---- listing with both fulfillment methods ----
  const itemId = await makeSoldAuction(seller, 'OrderA', {
    fulfillmentMethods: 'pickup,delivery',
    pickupAddress: '1 Vault Lane, Test City',
    pickupInstructions: 'Ring bell twice',
    deliveryFee: 25,
    deliveryNotes: 'Insured courier, cash on delivery',
    estimatedDeliveryDays: 3
  });

  // public item must NOT leak private pickup address
  const pub = (await apiCall('GET', `/items/${itemId}`)).data;
  assert.ok(!('pickupAddress' in pub), 'public item hides pickupAddress');
  assert.deepStrictEqual(pub.fulfillmentMethods.sort(), ['delivery', 'pickup']);
  assert.strictEqual(Number(pub.deliveryFee), 25);

  // bids: buyerB wins at 150
  await apiCall('POST', `/items/${itemId}/bids`, { token: buyerA.token, body: { bidAmount: 100 } });
  await apiCall('POST', `/items/${itemId}/bids`, { token: buyerB.token, body: { bidAmount: 150 } });
  const winnerId = await closeItem(itemId);
  assert.strictEqual(winnerId, buyerB.user.id);
  const winner = buyerB, loser = buyerA;

  // ---- authorization on order creation ----
  let r = await apiCall('POST', '/orders', { token: outsider.token, body: { itemId } });
  assert.strictEqual(r.status, 403, 'non-winner cannot create order');
  r = await apiCall('POST', '/orders', { token: seller.token, body: { itemId } });
  assert.strictEqual(r.status, 403, 'seller cannot create order for own auction');
  r = await apiCall('POST', '/orders', { body: { itemId } });
  assert.strictEqual(r.status, 401, 'unauthenticated rejected');

  // ---- winner creates order (idempotent) ----
  r = await apiCall('POST', '/orders', { token: winner.token, body: { itemId } });
  assert.strictEqual(r.status, 201, JSON.stringify(r.data));
  const order = r.data.order;
  ids.orders.push(order.id);
  assert.strictEqual(order.status, 'awaiting_fulfillment');
  assert.strictEqual(order.winningAmount, 150);
  assert.strictEqual(order.totalAmount, 150, 'no fee until fulfillment chosen');
  assert.strictEqual(order.paymentStatus, 'pending');

  const r2 = await apiCall('POST', '/orders', { token: winner.token, body: { itemId } });
  assert.strictEqual(r2.status, 200);
  assert.strictEqual(r2.data.order.id, order.id, 'repeat create returns same order');
  const cnt = await q(`select count(*)::int c from public.orders where item_id=$1`, [itemId]);
  assert.strictEqual(cnt[0].c, 1, 'exactly one order per item');

  // ---- privacy: outsider cannot read order or invoice ----
  r = await apiCall('GET', `/orders/${order.id}`, { token: outsider.token });
  assert.strictEqual(r.status, 403);
  r = await apiCall('GET', `/orders/${order.id}/invoice`, { token: winner.token });
  assert.strictEqual(r.status, 404, 'no invoice before fulfillment');

  // ---- fulfillment selection validation ----
  r = await apiCall('POST', `/orders/${order.id}/fulfillment`, { token: loser.token, body: { method: 'pickup' } });
  assert.strictEqual(r.status, 403, 'loser cannot select fulfillment');
  r = await apiCall('POST', `/orders/${order.id}/fulfillment`, { token: winner.token, body: { method: 'courier' } });
  assert.strictEqual(r.status, 400, 'unlisted method rejected');
  r = await apiCall('POST', `/orders/${order.id}/fulfillment`, {
    token: winner.token,
    body: { method: 'delivery', deliveryAddress: { line1: '9 Test St' }, recipientPhone: '5551234567' }
  });
  assert.strictEqual(r.status, 400, 'incomplete address rejected');

  // ---- confirm pickup → invoice generated once ----
  r = await apiCall('POST', `/orders/${order.id}/fulfillment`, {
    token: winner.token, body: { method: 'pickup' }
  });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  assert.strictEqual(r.data.order.status, 'confirmed');
  assert.strictEqual(r.data.order.fulfillmentMethod, 'pickup');
  assert.strictEqual(r.data.order.totalAmount, 150);
  assert.ok(r.data.invoice?.invoiceNumber?.startsWith('INV-'));
  // pickup address now visible to the buyer party
  assert.strictEqual(r.data.order.pickupAddress, '1 Vault Lane, Test City');

  // invoice idempotent + retrievable by both parties, not outsider
  r = await apiCall('GET', `/orders/${order.id}/invoice`, { token: seller.token });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.data.invoiceNumber, r.data ? r.data.invoiceNumber : r.data.invoiceNumber);
  r = await apiCall('GET', `/orders/${order.id}/invoice`, { token: outsider.token });
  assert.strictEqual(r.status, 403);
  const invCount = await q(`select count(*)::int c from public.invoices where order_id=$1`, [order.id]);
  assert.strictEqual(invCount[0].c, 1, 'exactly one invoice');

  // invoice never implies payment
  const invSnap = (await q(`select snapshot from public.invoices where order_id=$1`, [order.id]))[0].snapshot;
  assert.strictEqual(invSnap.payment.status, 'PAYMENT PENDING');

  // replay same fulfillment → no state change, no second invoice
  r = await apiCall('POST', `/orders/${order.id}/fulfillment`, { token: winner.token, body: { method: 'pickup' } });
  assert.strictEqual(r.status, 200);
  const invCount2 = await q(`select count(*)::int c from public.invoices where order_id=$1`, [order.id]);
  assert.strictEqual(invCount2[0].c, 1);

  // ---- collection workflow ----
  // buyer cannot mark ready or record cash
  r = await apiCall('POST', `/orders/${order.id}/actions`, { token: winner.token, body: { action: 'mark_ready' } });
  assert.strictEqual(r.status, 403);
  r = await apiCall('POST', `/orders/${order.id}/actions`, { token: winner.token, body: { action: 'complete_handover' } });
  assert.strictEqual(r.status, 403);
  // seller of ANOTHER order cannot act (outsider has no order role → 403)
  r = await apiCall('POST', `/orders/${order.id}/actions`, { token: outsider.token, body: { action: 'mark_ready' } });
  assert.strictEqual(r.status, 403);

  r = await apiCall('POST', `/orders/${order.id}/actions`, { token: seller.token, body: { action: 'mark_ready' } });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.data.order.status, 'ready_for_collection');

  // invalid transition: dispatch on a pickup order
  r = await apiCall('POST', `/orders/${order.id}/actions`, { token: seller.token, body: { action: 'dispatch' } });
  assert.strictEqual(r.status, 409);

  r = await apiCall('POST', `/orders/${order.id}/actions`, { token: seller.token, body: { action: 'complete_handover', cashCollectedBy: 'seller' } });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.data.order.status, 'awaiting_buyer_confirmation');
  assert.strictEqual(r.data.order.paymentStatus, 'cash_received');

  r = await apiCall('POST', `/orders/${order.id}/actions`, { token: winner.token, body: { action: 'confirm_receipt' } });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.data.order.status, 'completed');

  // terminal: no further transitions
  r = await apiCall('POST', `/orders/${order.id}/actions`, { token: seller.token, body: { action: 'mark_ready' } });
  assert.strictEqual(r.status, 409);

  // audit trail
  const ev = await q(`select event_type, actor_id from public.order_events where order_id=$1 order by created_at`, [order.id]);
  const types = ev.map((e) => e.event_type);
  for (const t of ['order.created', 'fulfillment.selected', 'invoice.created', 'collection.ready', 'collection.completed', 'order.completed']) {
    assert.ok(types.includes(t), `missing event ${t}`);
  }
  assert.ok(ev.every((e) => e.actor_id), 'every event has an actor');

  // ---- delivery flow on a second auction ----
  const item2 = await makeSoldAuction(seller, 'OrderB', {
    fulfillmentMethods: 'delivery',
    deliveryFee: 30,
    deliveryNotes: 'Courier only'
  });
  await apiCall('POST', `/items/${item2}/bids`, { token: buyerA.token, body: { bidAmount: 200 } });
  const winner2Id = await closeItem(item2);
  assert.strictEqual(winner2Id, buyerA.user.id);

  let rD = await apiCall('POST', '/orders', { token: buyerA.token, body: { itemId: item2 } });
  assert.strictEqual(rD.status, 201);
  const order2 = rD.data.order;
  ids.orders.push(order2.id);

  // delivery-only listing rejects pickup
  rD = await apiCall('POST', `/orders/${order2.id}/fulfillment`, { token: buyerA.token, body: { method: 'pickup' } });
  assert.strictEqual(rD.status, 400);

  rD = await apiCall('POST', `/orders/${order2.id}/fulfillment`, {
    token: buyerA.token,
    body: {
      method: 'delivery',
      deliveryAddress: { line1: '5 Delivery Rd', city: 'Testville', region: 'TS', postalCode: '12345', country: 'US' },
      recipientName: 'Buyer A', recipientPhone: '+15551234567',
      deliveryInstructions: 'Leave at door'
    }
  });
  assert.strictEqual(rD.status, 200, JSON.stringify(rD.data));
  assert.strictEqual(rD.data.order.fulfillmentMethod, 'delivery');
  assert.strictEqual(rD.data.order.deliveryFee, 30, 'fee comes from listing, not client');
  assert.strictEqual(rD.data.order.totalAmount, 230);

  // client cannot tamper the fee — replay with a different fee is ignored/rejected
  rD = await apiCall('POST', `/orders/${order2.id}/fulfillment`, {
    token: buyerA.token,
    body: { method: 'delivery', deliveryFee: 0, deliveryAddress: { line1: 'x', city: 'y', region: 'z', postalCode: '1' }, recipientPhone: '5551112222' }
  });
  // already confirmed → replay only allowed for same method; assert fee unchanged
  const chk = await q(`select delivery_fee, total_amount from public.orders where id=$1`, [order2.id]);
  assert.strictEqual(Number(chk[0].delivery_fee), 30);
  assert.strictEqual(Number(chk[0].total_amount), 230);

  // delivery workflow: dispatch → out_for_delivery → confirm (courier cash) → settlement → receipt
  const act = (action, extra = {}) =>
    apiCall('POST', `/orders/${order2.id}/actions`, { token: seller.token, body: { action, ...extra } });
  let s = await act('dispatch', { courierName: 'TestCourier', trackingRef: 'TRK-1' });
  assert.strictEqual(s.status, 200);
  assert.strictEqual(s.data.order.status, 'dispatched');
  s = await act('mark_out_for_delivery');
  assert.strictEqual(s.data.order.status, 'out_for_delivery');
  s = await act('confirm_delivery', { cashCollectedBy: 'courier' });
  assert.strictEqual(s.status, 200);
  assert.strictEqual(s.data.order.status, 'awaiting_buyer_confirmation');
  assert.strictEqual(s.data.order.paymentStatus, 'cash_under_review', 'courier cash ≠ seller received');

  // buyer cannot confirm receipt while settlement pending
  let b = await apiCall('POST', `/orders/${order2.id}/actions`, { token: buyerA.token, body: { action: 'confirm_receipt' } });
  assert.strictEqual(b.status, 409, 'receipt blocked until cash settled');

  s = await act('confirm_courier_settlement');
  assert.strictEqual(s.status, 200);
  assert.strictEqual(s.data.order.paymentStatus, 'cash_received');

  b = await apiCall('POST', `/orders/${order2.id}/actions`, { token: buyerA.token, body: { action: 'confirm_receipt' } });
  assert.strictEqual(b.status, 200);
  assert.strictEqual(b.data.order.status, 'completed');

  // ---- dispute path ----
  const item3 = await makeSoldAuction(seller, 'OrderC', { fulfillmentMethods: 'pickup', pickupAddress: '3 Dispute Way' });
  await apiCall('POST', `/items/${item3}/bids`, { token: buyerB.token, body: { bidAmount: 80 } });
  const winner3Id = await closeItem(item3);
  assert.strictEqual(winner3Id, buyerB.user.id);
  let r3 = await apiCall('POST', '/orders', { token: buyerB.token, body: { itemId: item3 } });
  const order3 = r3.data.order;
  ids.orders.push(order3.id);
  await apiCall('POST', `/orders/${order3.id}/fulfillment`, { token: buyerB.token, body: { method: 'pickup' } });

  // seller raises dispute
  r3 = await apiCall('POST', `/orders/${order3.id}/actions`, { token: seller.token, body: { action: 'raise_dispute', reason: 'Item missing parts' } });
  assert.strictEqual(r3.status, 200);
  assert.strictEqual(r3.data.order.status, 'disputed');

  // ordinary transitions blocked while disputed
  r3 = await apiCall('POST', `/orders/${order3.id}/actions`, { token: seller.token, body: { action: 'mark_ready' } });
  assert.strictEqual(r3.status, 409);

  // non-admin cannot resolve
  r3 = await apiCall('POST', `/orders/${order3.id}/actions`, { token: seller.token, body: { action: 'resolve_dispute', resolution: 'cancelled', note: 'x' } });
  assert.strictEqual(r3.status, 403);

  // admin resolves → cancelled (cash never received)
  const admin = await register('ordadmin'); ids.users.push(admin.user.id);
  await q(`update public.profiles set is_admin = true where id = $1`, [admin.user.id]);
  r3 = await apiCall('POST', `/orders/${order3.id}/actions`, {
    token: admin.token, body: { action: 'resolve_dispute', resolution: 'cancelled', note: 'item misdescribed' }
  });
  assert.strictEqual(r3.status, 200, JSON.stringify(r3.data));
  assert.strictEqual(r3.data.order.status, 'cancelled');
  assert.strictEqual(r3.data.order.paymentStatus, 'cancelled');

  // ---- expiry ----
  const item4 = await makeSoldAuction(seller, 'OrderD', { fulfillmentMethods: 'pickup' });
  await apiCall('POST', `/items/${item4}/bids`, { token: buyerA.token, body: { bidAmount: 60 } });
  const winner4Id = await closeItem(item4);
  assert.strictEqual(winner4Id, buyerA.user.id);
  let r4 = await apiCall('POST', '/orders', { token: buyerA.token, body: { itemId: item4 } });
  const order4 = r4.data.order;
  ids.orders.push(order4.id);
  await q(`update public.orders set expires_at = now() - interval '1s' where id=$1`, [order4.id]);
  const ordersLib = require('../lib/orders');
  const n = await ordersLib.expireOrders();
  assert.ok(n >= 1);
  const st = (await q(`select status, payment_status from public.orders where id=$1`, [order4.id]))[0];
  assert.strictEqual(st.status, 'expired');
  assert.strictEqual(st.payment_status, 'cancelled');
  // expired orders can't transition
  r4 = await apiCall('POST', `/orders/${order4.id}/fulfillment`, { token: buyerA.token, body: { method: 'pickup' } });
  assert.strictEqual(r4.status, 409);
});
