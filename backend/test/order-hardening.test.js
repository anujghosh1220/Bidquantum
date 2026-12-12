// ORDER HARDENING tests — deadlines, seller cancellation requests, admin
// decisions, second-place safeguards. Real dev DB, disposable data,
// full cleanup. No Stripe.

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const path = require('path');

try { require('dotenv').config({ path: path.join(__dirname, '..', '.env') }); } catch (_) {}
process.env.JWT_SECRET = process.env.JWT_SECRET || 'hardening-test-secret';

const HAS_DB = Boolean(process.env.SUPABASE_DB_URL || process.env.SUPABASE_DB_URL_DIRECT);

let app, server, base, db, ordersLib;
const suffix = `hd${Date.now().toString(36)}`;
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
  ordersLib = require('../lib/orders');
  await new Promise((resolve) => {
    server = app.listen(0, () => { base = `http://127.0.0.1:${server.address().port}`; resolve(); });
  });
});

after(async () => {
  if (!db?.getPool) return;
  const pool = db.getPool();
  try {
    if (ids.orders.length) {
      await pool.query(`alter table public.order_events disable trigger order_events_no_update`);
      const ev = await pool.query(`delete from public.order_events where order_id = any($1) returning id`, [ids.orders]);
      void ev;
      await pool.query(`alter table public.order_events enable trigger order_events_no_update`);
      await pool.query(`delete from public.order_cancellation_requests where order_id = any($1)`, [ids.orders]);
      await pool.query(`delete from public.delivery_updates where order_id = any($1)`, [ids.orders]);
      await pool.query(`delete from public.invoices where order_id = any($1)`, [ids.orders]);
      await pool.query(`delete from public.orders where id = any($1)`, [ids.orders]);
    }
    if (ids.items.length)
      await pool.query(`delete from public.items where id = any($1)`, [ids.items]);
    if (ids.users.length)
      await pool.query(`delete from public.profiles where id = any($1)`, [ids.users]);
  } catch (e) { console.error('cleanup error:', e.message); }
  await pool.end().catch(() => {});
  if (server) await new Promise((r) => server.close(r));
});

const makeItem = async (seller, tag, extra = {}) => {
  const r = await apiCall('POST', '/items', {
    token: seller.token,
    body: { title: `${tag} ${suffix}`, startingPrice: 50,
      endTime: new Date(Date.now() + 3600e3).toISOString(), ...extra }
  });
  assert.strictEqual(r.status, 201, JSON.stringify(r.data));
  ids.items.push(r.data.id);
  return r.data.id;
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

const makeOrder = async (winner, itemId) => {
  const r = await apiCall('POST', '/orders', { token: winner.token, body: { itemId } });
  assert.strictEqual(r.status, 201, JSON.stringify(r.data));
  ids.orders.push(r.data.order.id);
  return r.data.order;
};

test('order hardening: deadlines, cancellation, admin, second-place', { skip: !HAS_DB, timeout: 240000 }, async (t) => {
  const seller = await register('hdseller'); ids.users.push(seller.user.id);
  const buyerA = await register('hdbuyerA'); ids.users.push(buyerA.user.id);
  const buyerB = await register('hdbuyerB'); ids.users.push(buyerB.user.id);
  const outsider = await register('hdoutsider'); ids.users.push(outsider.user.id);
  const admin = await register('hdadmin'); ids.users.push(admin.user.id);
  await q(`update public.profiles set is_admin = true where id = $1`, [admin.user.id]);

  // ============ A. Pickup order: deadlines + collection flag ============
  const item1 = await makeItem(seller, 'HD-Pickup', {
    fulfillmentMethods: 'pickup', pickupAddress: '9 Test Ave'
  });
  await apiCall('POST', `/items/${item1}/bids`, { token: buyerA.token, body: { bidAmount: 120 } });
  await apiCall('POST', `/items/${item1}/bids`, { token: buyerB.token, body: { bidAmount: 180 } });
  const w1 = await closeItem(item1);
  assert.strictEqual(w1, buyerB.user.id);

  const o1 = await makeOrder(buyerB, item1);
  let r = await apiCall('POST', `/orders/${o1.id}/fulfillment`, { token: buyerB.token, body: { method: 'pickup' } });
  assert.strictEqual(r.status, 200);
  assert.ok(r.data.order.collectionDeadlineAt, 'collection deadline set at confirmation');
  assert.strictEqual(r.data.order.dispatchDeadlineAt, null);

  // Deadline reminder fires once (deadline within window)
  await q(`update public.orders set collection_deadline_at = now() + interval '1 hour' where id=$1`, [o1.id]);
  let pr = await ordersLib.processOrderDeadlines();
  assert.ok(pr.reminded >= 1, 'reminder sent');
  const rem1 = (await q(`select reminders_sent from public.orders where id=$1`, [o1.id]))[0].reminders_sent;
  assert.ok(rem1.collection, 'collection reminder recorded');
  pr = await ordersLib.processOrderDeadlines();
  const rem2 = (await q(`select reminders_sent from public.orders where id=$1`, [o1.id]))[0].reminders_sent;
  assert.deepStrictEqual(rem2, rem1, 'no duplicate reminder');

  // Collection deadline passes → flagged, NOT expired/cancelled
  await q(`update public.orders set collection_deadline_at = now() - interval '1 hour' where id=$1`, [o1.id]);
  await ordersLib.processOrderDeadlines();
  let st = (await q(`select status, payment_status, admin_flag from public.orders where id=$1`, [o1.id]))[0];
  assert.strictEqual(st.status, 'confirmed', 'overdue collection does not change status');
  assert.strictEqual(st.payment_status, 'pending', 'no cash recorded');
  assert.strictEqual(st.admin_flag, 'collection_overdue');
  const evFlag = await q(`select event_type from public.order_events where order_id=$1 and event_type='order.collection_expired'`, [o1.id]);
  assert.strictEqual(evFlag.length, 1, 'exactly one flag event (idempotent)');
  await ordersLib.processOrderDeadlines();
  const evFlag2 = await q(`select count(*)::int c from public.order_events where order_id=$1 and event_type='order.collection_expired'`, [o1.id]);
  assert.strictEqual(evFlag2[0].c, 1, 'worker re-run does not duplicate');

  // Seller can still proceed (flag is advisory)
  r = await apiCall('POST', `/orders/${o1.id}/actions`, { token: seller.token, body: { action: 'mark_ready' } });
  assert.strictEqual(r.status, 200);

  // ============ B. Cancellation request workflow ============
  // Authz: only the seller, only with reason
  r = await apiCall('POST', `/orders/${o1.id}/cancellation-request`, { token: buyerB.token, body: { reasonCode: 'other', explanation: 'buyer wants out' } });
  assert.strictEqual(r.status, 403, 'buyer cannot request cancellation');
  r = await apiCall('POST', `/orders/${o1.id}/cancellation-request`, { token: outsider.token, body: { reasonCode: 'other', explanation: 'not my order' } });
  assert.strictEqual(r.status, 403, 'outsider cannot request cancellation');
  r = await apiCall('POST', `/orders/${o1.id}/cancellation-request`, { token: seller.token, body: { reasonCode: 'bogus', explanation: 'long enough explanation' } });
  assert.strictEqual(r.status, 400, 'bad reason code rejected');
  r = await apiCall('POST', `/orders/${o1.id}/cancellation-request`, { token: seller.token, body: { reasonCode: 'item_damaged', explanation: 'short' } });
  assert.strictEqual(r.status, 400, 'short explanation rejected');

  r = await apiCall('POST', `/orders/${o1.id}/cancellation-request`, {
    token: seller.token,
    body: { reasonCode: 'item_damaged', explanation: 'Watch crystal cracked after listing photos', evidence: ['photo-123'] }
  });
  assert.strictEqual(r.status, 201, JSON.stringify(r.data));
  assert.strictEqual(r.data.order.status, 'cancellation_requested');

  // Duplicate pending request rejected
  r = await apiCall('POST', `/orders/${o1.id}/cancellation-request`, {
    token: seller.token, body: { reasonCode: 'other', explanation: 'another reason entirely' }
  });
  assert.strictEqual(r.status, 409, 'duplicate pending request rejected');

  // Ordinary workflow frozen while request pending
  r = await apiCall('POST', `/orders/${o1.id}/actions`, { token: seller.token, body: { action: 'complete_handover' } });
  assert.strictEqual(r.status, 409, 'handover blocked during cancellation review');
  r = await apiCall('POST', `/orders/${o1.id}/actions`, { token: buyerB.token, body: { action: 'confirm_receipt' } });
  assert.strictEqual(r.status, 409);

  // Seller withdraws → order resumes prior status
  r = await apiCall('POST', `/orders/${o1.id}/cancellation-request/withdraw`, { token: seller.token });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.data.order.status, 'ready_for_collection', 'withdraw resumes prior status');

  // New request → buyer rejects → admin request_info → admin reject → proceeds
  await apiCall('POST', `/orders/${o1.id}/cancellation-request`, {
    token: seller.token, body: { reasonCode: 'seller_unable_to_fulfill', explanation: 'Seller relocating, cannot hold item' }
  });
  r = await apiCall('POST', `/orders/${o1.id}/cancellation-response`, { token: buyerB.token, body: { response: 'reject', note: 'I still want the watch' } });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.data.request.status, 'buyer_rejected');

  // Non-admin cannot decide
  r = await apiCall('POST', `/admin/orders/${o1.id}/cancellation-decision`, { token: seller.token, body: { decision: 'approve', reason: 'x' } });
  assert.strictEqual(r.status, 403, 'seller cannot decide cancellation');
  r = await apiCall('POST', `/admin/orders/${o1.id}/cancellation-decision`, { token: buyerB.token, body: { decision: 'approve', reason: 'x' } });
  assert.strictEqual(r.status, 403, 'buyer cannot decide cancellation');
  r = await apiCall('POST', `/admin/orders/${o1.id}/actions`, { token: outsider.token, body: { action: 'admin_escalate', note: 'x' } });
  assert.strictEqual(r.status, 403, 'non-admin cannot use admin actions');

  // Admin request_info keeps review open
  r = await apiCall('POST', `/admin/orders/${o1.id}/cancellation-decision`, { token: admin.token, body: { decision: 'request_info', reason: 'Need photo evidence', note: 'ask seller for crate photos' } });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.data.order.status, 'cancellation_requested');

  // Admin reject → order resumes
  r = await apiCall('POST', `/admin/orders/${o1.id}/cancellation-decision`, { token: admin.token, body: { decision: 'reject', reason: 'Item confirmed available', note: 'seller provided photos' } });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.data.order.status, 'ready_for_collection', 'rejected request resumes order');

  // ============ C. Delivery order: dispatch overdue ============
  const item2 = await makeItem(seller, 'HD-Delivery', {
    fulfillmentMethods: 'delivery', deliveryFee: 40, deliveryNotes: 'Courier COD'
  });
  await apiCall('POST', `/items/${item2}/bids`, { token: buyerA.token, body: { bidAmount: 200 } });
  const w2 = await closeItem(item2);
  assert.strictEqual(w2, buyerA.user.id);
  const o2 = await makeOrder(buyerA, item2);
  r = await apiCall('POST', `/orders/${o2.id}/fulfillment`, {
    token: buyerA.token,
    body: { method: 'delivery',
      deliveryAddress: { line1: '1 Way', city: 'Town', region: 'ST', postalCode: '00000' },
      recipientPhone: '5551234567' }
  });
  assert.strictEqual(r.status, 200);
  assert.ok(r.data.order.dispatchDeadlineAt, 'dispatch deadline set');

  await q(`update public.orders set dispatch_deadline_at = now() - interval '1 hour' where id=$1`, [o2.id]);
  await ordersLib.processOrderDeadlines();
  st = (await q(`select status, admin_flag from public.orders where id=$1`, [o2.id]))[0];
  assert.strictEqual(st.status, 'confirmed');
  assert.strictEqual(st.admin_flag, 'dispatch_overdue');
  const evDisp = await q(`select event_type from public.order_events where order_id=$1 and event_type='order.dispatch_overdue'`, [o2.id]);
  assert.strictEqual(evDisp.length, 1);

  // Buyer can dispute the missed dispatch; seller can respond; admin resolves
  r = await apiCall('POST', `/orders/${o2.id}/actions`, { token: buyerA.token, body: { action: 'raise_dispute', reason: 'Seller missed dispatch deadline' } });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.data.order.status, 'disputed');
  r = await apiCall('POST', `/orders/${o2.id}/actions`, { token: seller.token, body: { action: 'respond_dispute', note: 'Courier delayed, rescheduled for Friday' } });
  assert.strictEqual(r.status, 200);
  const dispEv = await q(`select note from public.order_events where order_id=$1 and event_type='order.dispute_updated' order by created_at desc limit 1`, [o2.id]);
  assert.ok(dispEv[0].note.includes('seller'), 'dispute response attributed');
  // Admin tools: request info + exception + clear flag
  r = await apiCall('POST', `/admin/orders/${o2.id}/actions`, { token: admin.token, body: { action: 'admin_request_info', target: 'seller', note: 'Provide courier proof of delay' } });
  assert.strictEqual(r.status, 200);
  r = await apiCall('POST', `/admin/orders/${o2.id}/actions`, { token: admin.token, body: { action: 'admin_exception', note: 'Weather delay documented' } });
  assert.strictEqual(r.status, 200);
  // Resolve: back to confirmed so delivery can proceed
  r = await apiCall('POST', `/admin/orders/${o2.id}/actions`, { token: admin.token, body: { action: 'resolve_dispute', resolution: 'completed', note: 'resolved — proceed with delivery' } });
  // 'completed' resolution requires cash_received → expect 409
  assert.strictEqual(r.status, 409, 'cannot complete without cash');
  // resolve as cancelled is wrong too (cash pending → allowed? cancelled ok)
  // Instead clear flag and let delivery proceed via normal actions:
  r = await apiCall('POST', `/admin/orders/${o2.id}/actions`, { token: admin.token, body: { action: 'admin_clear_flag', note: 'reviewed' } });
  assert.strictEqual(r.status, 200);
  // Order is still 'disputed' — resolve_dispute to cancelled would kill it;
  // use resolve with 'completed' blocked. Admin must pick cancelled or
  // leave disputed. Verify dispute blocks ordinary actions:
  r = await apiCall('POST', `/orders/${o2.id}/actions`, { token: seller.token, body: { action: 'dispatch' } });
  assert.strictEqual(r.status, 409, 'disputed order blocks dispatch');
  // Admin resolves dispute → cancelled (cash was never received)
  r = await apiCall('POST', `/admin/orders/${o2.id}/actions`, { token: admin.token, body: { action: 'resolve_dispute', resolution: 'cancelled', note: 'seller cannot deliver — refund n/a, cancel' } });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.data.order.status, 'cancelled');

  // ============ D. Second-place safeguards ============
  const item3 = await makeItem(seller, 'HD-Expire', { fulfillmentMethods: 'pickup' });
  await apiCall('POST', `/items/${item3}/bids`, { token: buyerA.token, body: { bidAmount: 90 } });
  await apiCall('POST', `/items/${item3}/bids`, { token: buyerB.token, body: { bidAmount: 140 } });
  const w3 = await closeItem(item3);
  assert.strictEqual(w3, buyerB.user.id);
  const loserBefore = (await q(`select bid_amount, payment_status from public.bids where item_id=$1 order by bid_amount desc`, [item3]))[0];

  const o3 = await makeOrder(buyerB, item3);
  // Force fulfillment expiry
  await q(`update public.orders set expires_at = now() - interval '1s' where id=$1`, [o3.id]);
  await ordersLib.expireOrders();
  st = (await q(`select status from public.orders where id=$1`, [o3.id]))[0];
  assert.strictEqual(st.status, 'expired');

  // Auction history untouched
  const fin3 = (await q(`select winner_id, status, current_bid from public.items where id=$1`, [item3]))[0];
  assert.strictEqual(fin3.winner_id, buyerB.user.id, 'winner unchanged after order expiry');
  assert.strictEqual(fin3.status, 'sold');
  const loserAfter = (await q(`select bid_amount, payment_status from public.bids where item_id=$1 order by bid_amount desc`, [item3]))[0];
  assert.strictEqual(Number(loserAfter.bid_amount), Number(loserBefore.bid_amount));

  // Second-place bidder cannot create an order; no auto order exists
  r = await apiCall('POST', '/orders', { token: buyerA.token, body: { itemId: item3 } });
  assert.strictEqual(r.status, 403, 'second-place bidder cannot order');
  const orderCount = await q(`select count(*)::int c from public.orders where item_id=$1`, [item3]);
  assert.strictEqual(orderCount[0].c, 1, 'no second order created');
  const invCount = await q(`select count(*)::int c from public.invoices inv join public.orders o on o.id=inv.order_id where o.item_id=$1`, [item3]);
  assert.strictEqual(invCount[0].c, 0, 'no invoice generated');

  // ============ E. Admin list endpoint authz ============
  r = await apiCall('GET', '/admin/orders', { token: outsider.token });
  assert.strictEqual(r.status, 403);
  r = await apiCall('GET', '/admin/orders?filter=disputed', { token: admin.token });
  assert.strictEqual(r.status, 200);
  assert.ok(Array.isArray(r.data));
  r = await apiCall('GET', `/admin/orders/${o1.id}`, { token: admin.token });
  assert.strictEqual(r.status, 200);
  assert.ok(r.data.events.length >= 5, 'admin sees full audit timeline');
  assert.ok(r.data.cancellationRequests.length >= 2, 'admin sees request history');
});
