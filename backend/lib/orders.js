// Offline order lifecycle — cash-on-collection / seller-arranged COD.
//
// Postgres is the source of truth. Every mutation runs inside a
// transaction with SELECT ... FOR UPDATE on the order row, writes an
// append-only order_events audit row, and only then (post-commit) may the
// caller publish Ably notifications. Cash is NEVER marked received by
// invoice generation or buyer claims — only the authorized seller (or an
// admin resolving a dispute) can move payment_status to cash_received.

const crypto = require('crypto');
const { query, transaction } = require('../config/db');
const realtime = require('./realtime');

const ORDER_STATUSES = [
  'awaiting_fulfillment', 'confirmed', 'ready_for_collection',
  'dispatched', 'out_for_delivery', 'awaiting_buyer_confirmation',
  'completed', 'disputed', 'cancelled', 'expired', 'cancellation_requested'
];
const PAYMENT_STATUSES = [
  'pending', 'cash_received', 'cash_under_review', 'refunded', 'failed', 'cancelled'
];
const TERMINAL = new Set(['completed', 'cancelled', 'expired']);

const FULFILLMENT_DEADLINE_HOURS = Number(process.env.ORDER_FULFILLMENT_DEADLINE_HOURS || 168); // 7 days
const COLLECTION_DEADLINE_HOURS = Number(process.env.ORDER_COLLECTION_DEADLINE_HOURS || 168);
const DISPATCH_DEADLINE_HOURS = Number(process.env.ORDER_DISPATCH_DEADLINE_HOURS || 72);
const DELIVERY_GRACE_HOURS = Number(process.env.ORDER_DELIVERY_GRACE_HOURS || 72);
const REMINDER_HOURS = Number(process.env.ORDER_DEADLINE_REMINDER_HOURS || 24);

const CANCELLATION_REASON_CODES = [
  'item_unavailable', 'item_damaged', 'incorrect_listing',
  'delivery_unavailable', 'seller_unable_to_fulfill', 'other'
];

const num = (v) => (v === null || v === undefined ? v : Number(v));

// ---------------------------------------------------------------------
// Serialization — public shape strips private fulfillment details.
// `viewer` ('buyer'|'seller'|'admin'|null) controls private fields:
// pickup address/instructions and delivery contact details are only
// exposed to the order's buyer, its seller, or an admin.
// ---------------------------------------------------------------------
const serializeOrder = (o, viewer = null) => {
  if (!o) return o;
  const isParty = viewer && (viewer.id === o.buyer_id || viewer.id === o.seller_id || viewer.isAdmin);
  const base = {
    id: o.id,
    orderNumber: o.order_number,
    orderRef: o.order_ref,
    itemId: o.item_id,
    itemTitle: o.item_title || null,
    itemImage: o.item_image || null,
    winningBidId: o.winning_bid_id,
    buyerId: o.buyer_id,
    buyerUsername: o.buyer_username || null,
    sellerId: o.seller_id,
    sellerName: o.seller_name || o.seller_username || null,
    winningAmount: num(o.winning_amount),
    fulfillmentMethod: o.fulfillment_method,
    deliveryFee: num(o.delivery_fee),
    totalAmount: num(o.total_amount),
    status: o.status,
    paymentStatus: o.payment_status,
    invoiceId: o.invoice_id,
    invoiceNumber: o.invoice_number || null,
    courierName: o.courier_name,
    trackingRef: o.tracking_ref,
    cashCollectedBy: o.cash_collected_by,
    cashReceivedAt: o.cash_received_at,
    fulfillmentSelectedAt: o.fulfillment_selected_at,
    dispatchedAt: o.dispatched_at,
    deliveredAt: o.delivered_at,
    completedAt: o.completed_at,
    disputedAt: o.disputed_at,
    cancelledAt: o.cancelled_at,
    expiredAt: o.expired_at,
    expiresAt: o.expires_at,
    collectionDeadlineAt: o.collection_deadline_at,
    dispatchDeadlineAt: o.dispatch_deadline_at,
    deliveryConfirmDeadlineAt: o.delivery_confirm_deadline_at,
    readyForCollectionAt: o.ready_for_collection_at,
    adminFlag: o.admin_flag || null,
    cancellationRequest: o.cr_status ? {
      id: o.cr_id,
      reasonCode: o.cr_reason_code,
      explanation: o.cr_explanation,
      evidence: o.cr_evidence || null,
      status: o.cr_status,
      buyerResponse: o.cr_buyer_response || null,
      buyerNote: o.cr_buyer_note || null,
      buyerRespondedAt: o.cr_buyer_responded_at,
      decidedAt: o.cr_decided_at,
      decisionReason: o.cr_decision_reason || null,
      decisionNote: o.cr_decision_note || null,
      createdAt: o.cr_created_at
    } : null,
    cancelReason: o.cancel_reason,
    disputeReason: o.dispute_reason,
    resolutionNote: o.resolution_note,
    createdAt: o.created_at,
    updatedAt: o.updated_at,
    events: Array.isArray(o.events) ? o.events : undefined
  };
  if (isParty) {
    base.deliveryAddress = o.delivery_address || null;
    base.recipientName = o.recipient_name || null;
    base.recipientPhone = o.recipient_phone || null;
    base.deliveryInstructions = o.delivery_instructions || null;
    base.pickupAddress = o.pickup_address || null;
    base.pickupInstructions = o.pickup_instructions || null;
    base.deliveryNotes = o.delivery_notes || null;
  }
  // Method availability is public (buyers need it before ordering).
  base.availableMethods = o.available_methods || null;
  return base;
};

const ORDER_SELECT = `
  o.*,
  i.title AS item_title, i.image_url AS item_image,
  i.pickup_address, i.pickup_instructions, i.delivery_notes,
  i.fulfillment_methods AS available_methods,
  bp.username AS buyer_username, sp.username AS seller_username,
  inv.invoice_number,
  cr.id AS cr_id, cr.status AS cr_status, cr.reason_code AS cr_reason_code,
  cr.explanation AS cr_explanation, cr.evidence AS cr_evidence,
  cr.buyer_response AS cr_buyer_response, cr.buyer_note AS cr_buyer_note,
  cr.buyer_responded_at AS cr_buyer_responded_at,
  cr.decided_at AS cr_decided_at, cr.decision_reason AS cr_decision_reason,
  cr.decision_note AS cr_decision_note, cr.created_at AS cr_created_at
`;
const ORDER_FROM = `
  from public.orders o
  join public.items i on i.id = o.item_id
  left join public.profiles bp on bp.id = o.buyer_id
  left join public.profiles sp on sp.id = o.seller_id
  left join public.invoices inv on inv.id = o.invoice_id
  left join lateral (
    select * from public.order_cancellation_requests r
    where r.order_id = o.id order by r.created_at desc limit 1
  ) cr on true
`;

const findOrder = async (id) => {
  const rows = await query(`select ${ORDER_SELECT} ${ORDER_FROM} where o.id = $1 limit 1`, [id]);
  return rows[0] || null;
};

const listOrders = async (userId, role) => {
  const col = role === 'seller' ? 'o.seller_id' : 'o.buyer_id';
  const rows = await query(
    `select ${ORDER_SELECT} ${ORDER_FROM}
     where ${col} = $1 order by o.created_at desc limit 200`,
    [userId]
  );
  return rows;
};

// ---------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------
const fail = (code, message, status = 400) => {
  const e = new Error(message);
  e.code = code;
  e.status = status;
  return e;
};

const logEvent = async (q, order, eventType, actor, extra = {}) => {
  await q(
    `insert into public.order_events
       (order_id, event_type, from_status, to_status, payment_from, payment_to,
        actor_id, actor_role, note, metadata)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [
      order.id, eventType,
      extra.fromStatus ?? order.status, extra.toStatus ?? null,
      extra.paymentFrom ?? null, extra.paymentTo ?? null,
      actor?.id || null, actor?.isAdmin ? 'admin' : actor?.role || (actor ? 'user' : 'system'),
      extra.note || null,
      extra.metadata ? JSON.stringify(extra.metadata) : null
    ]
  );
};

// Admins subscribe to their own user:<id> channels — look them up lazily
// (small table, low volume) so order events reach the admin queue.
let adminIdsCache = { at: 0, ids: [] };
const adminIds = async () => {
  if (Date.now() - adminIdsCache.at < 60000) return adminIdsCache.ids;
  try {
    const rows = await query(`select id from public.profiles where is_admin = true`);
    adminIdsCache = { at: Date.now(), ids: rows.map((r) => r.id) };
  } catch (_) { /* keep stale/empty */ }
  return adminIdsCache.ids;
};

const notifyAdmins = async (event, data) => {
  const ids = await adminIds();
  if (!ids.length) return;
  realtime.publish(ids.map((id) => realtime.CHANNELS.user(id)), event, data).catch(() => {});
};

const publishOrder = (orderRow, event, extra = {}) => {
  const channels = [];
  if (orderRow.buyer_id) channels.push(realtime.CHANNELS.user(orderRow.buyer_id));
  if (orderRow.seller_id) {
    channels.push(realtime.CHANNELS.user(orderRow.seller_id));
    channels.push(realtime.CHANNELS.seller(orderRow.seller_id));
  }
  // Private order data — NEVER the public marketplace channel.
  realtime.publish(channels, event, {
    orderId: orderRow.id,
    orderNumber: orderRow.order_number,
    itemId: orderRow.item_id,
    status: orderRow.status,
    paymentStatus: orderRow.payment_status,
    ...extra
  }).catch(() => {});
  // Lifecycle events admins must see (requests, expiries, disputes).
  if (['order.cancellation_requested', 'order.disputed', 'order.expired',
       'order.admin_review_required', 'order.fulfillment_expired'].includes(event)) {
    notifyAdmins(event, {
      orderId: orderRow.id, orderNumber: orderRow.order_number,
      itemId: orderRow.item_id, status: orderRow.status
    });
  }
};

// ---------------------------------------------------------------------
// Order creation — winner only, idempotent per live order per item.
// ---------------------------------------------------------------------
const createOrder = async (buyer, itemId) => {
  return transaction(async (client) => {
    const q = async (sql, params) => (await client.query(sql, params)).rows;

    const itemRows = await q(
      `select * from public.items where id = $1 for update`, [itemId]
    );
    const item = itemRows[0];
    if (!item) throw fail('NOT_FOUND', 'Auction not found', 404);
    if (item.status !== 'sold' || !item.winner_id) {
      throw fail('NOT_FINALIZED', 'This auction has not been finalized', 409);
    }
    if (item.winner_id !== buyer.id) {
      throw fail('NOT_WINNER', 'Only the winning bidder can create an order', 403);
    }

    // The winning bid is the authoritative top bid on the item.
    const bidRows = await q(
      `select * from public.bids where item_id = $1
       order by bid_amount desc, bid_time desc limit 1`,
      [itemId]
    );
    const win = bidRows[0];
    if (!win || win.user_id !== buyer.id) {
      throw fail('NOT_WINNER', 'Only the winning bidder can create an order', 403);
    }

    // Idempotent: return the existing live order for this item.
    const existing = await q(
      `select * from public.orders where item_id = $1
         and status not in ('cancelled','expired') limit 1`,
      [itemId]
    );
    if (existing[0]) return { order: existing[0], created: false };

    const methods = Array.isArray(item.fulfillment_methods) && item.fulfillment_methods.length
      ? item.fulfillment_methods : ['pickup'];

    const ins = await q(
      `insert into public.orders
         (item_id, winning_bid_id, buyer_id, seller_id, winning_amount,
          fulfillment_method, delivery_fee, total_amount, expires_at)
       values ($1,$2,$3,$4,$5,null,0,$5, now() + ($6 || ' hours')::interval)
       returning *`,
      [itemId, win.id, buyer.id, item.seller_id, win.bid_amount, String(FULFILLMENT_DEADLINE_HOURS)]
    );
    const order = ins[0];
    await logEvent(q, order, 'order.created', buyer, {
      toStatus: 'awaiting_fulfillment',
      metadata: { winningAmount: win.bid_amount, methods }
    });
    return { order, created: true, item, methods };
  }).then(async (res) => {
    if (res.created) {
      publishOrder(res.order, 'order.created', { availableMethods: res.methods });
    }
    return res;
  });
};

// ---------------------------------------------------------------------
// Fulfillment selection + invoice — single transaction, idempotent.
// ---------------------------------------------------------------------
const selectFulfillment = async (buyer, orderId, input) => {
  const result = await transaction(async (client) => {
    const q = async (sql, params) => (await client.query(sql, params)).rows;

    const rows = await q(`select * from public.orders where id = $1 for update`, [orderId]);
    const order = rows[0];
    if (!order) throw fail('NOT_FOUND', 'Order not found', 404);
    if (order.buyer_id !== buyer.id) throw fail('FORBIDDEN', 'Only the buyer can select fulfillment', 403);
    if (order.status !== 'awaiting_fulfillment') {
      // Idempotent replay: same selection already applied → return order.
      if (order.status === 'confirmed' && order.fulfillment_method === input.method) {
        return { order, invoice: null, replay: true };
      }
      throw fail('INVALID_STATE', `Cannot select fulfillment while order is ${order.status}`, 409);
    }

    const itemRows = await q(`select * from public.items where id = $1`, [order.item_id]);
    const item = itemRows[0];
    const methods = item?.fulfillment_methods?.length ? item.fulfillment_methods : ['pickup'];
    const method = input.method;
    if (!methods.includes(method)) {
      throw fail('METHOD_UNAVAILABLE', 'This fulfillment method is not offered for this listing', 400);
    }

    // Amounts are ALWAYS derived server-side from the listing + winning bid.
    const deliveryFee = method === 'delivery' ? Number(item.delivery_fee || 0) : 0;
    const total = Number(order.winning_amount) + deliveryFee;

    let deliveryAddress = null;
    if (method === 'delivery') {
      const a = input.deliveryAddress || {};
      const required = ['line1', 'city', 'region', 'postalCode'];
      const missing = required.filter((k) => !String(a[k] || '').trim());
      if (missing.length) {
        throw fail('ADDRESS_INCOMPLETE', `Delivery address missing: ${missing.join(', ')}`, 400);
      }
      const phone = String(input.recipientPhone || '').trim();
      if (phone.replace(/\D/g, '').length < 7) {
        throw fail('PHONE_INVALID', 'A valid recipient phone number is required for delivery', 400);
      }
      deliveryAddress = {
        line1: String(a.line1).trim(), line2: String(a.line2 || '').trim(),
        city: String(a.city).trim(), region: String(a.region).trim(),
        postalCode: String(a.postalCode).trim(), country: String(a.country || '').trim()
      };
    }

    // Stage deadline starts at confirmation: collection window for
    // pickup, dispatch window for seller-arranged delivery.
    const deadlineHours = method === 'pickup' ? COLLECTION_DEADLINE_HOURS : DISPATCH_DEADLINE_HOURS;
    const upd = await q(
      `update public.orders set
         fulfillment_method = $2,
         delivery_fee = $3,
         total_amount = $4,
         status = 'confirmed',
         fulfillment_selected_at = now(),
         ${method === 'pickup' ? 'collection_deadline_at' : 'dispatch_deadline_at'} =
           now() + ($9 || ' hours')::interval,
         delivery_address = $5,
         recipient_name = $6,
         recipient_phone = $7,
         delivery_instructions = $8
       where id = $1
       returning *`,
      [
        orderId, method, deliveryFee, total,
        deliveryAddress ? JSON.stringify(deliveryAddress) : null,
        method === 'delivery' ? String(input.recipientName || '').trim() || null : null,
        method === 'delivery' ? String(input.recipientPhone || '').trim() : null,
        method === 'delivery' ? String(input.deliveryInstructions || '').trim() || null : null,
        String(deadlineHours)
      ]
    );
    const confirmed = upd[0];
    await logEvent(q, confirmed, 'fulfillment.selected', buyer, {
      fromStatus: 'awaiting_fulfillment', toStatus: 'confirmed',
      metadata: { method, deliveryFee, total }
    });

    // Invoice — idempotent via unique(order_id); snapshot is immutable.
    const sellerRows = await q(
      `select username, email from public.profiles where id = $1`, [order.seller_id]
    );
    const buyerRows = await q(
      `select username, email from public.profiles where id = $1`, [order.buyer_id]
    );
    const snapshot = {
      kind: 'bidquantum_invoice',
      invoiceNumber: null, // filled after insert below
      orderNumber: confirmed.order_number,
      orderRef: confirmed.order_ref,
      issuedAt: new Date().toISOString(),
      paymentTerms: 'CASH — pay the seller directly. BidQuantum does not collect, hold, insure or escrow funds.',
      seller: { name: item?.seller_name || sellerRows[0]?.username || 'Seller', username: sellerRows[0]?.username || null },
      buyer: { name: buyerRows[0]?.username || 'Buyer', username: buyerRows[0]?.username || null },
      item: {
        id: item.id, title: item.title, image: item.image_url,
        category: null, listingRef: item.id
      },
      auction: { winningBid: Number(order.winning_amount), bidId: order.winning_bid_id },
      fulfillment: {
        method,
        deliveryFee,
        totalAmount: total,
        ...(method === 'pickup' ? {
          pickupAddress: item.pickup_address || null,
          pickupInstructions: item.pickup_instructions || null
        } : {
          deliveryAddress,
          recipientName: confirmed.recipient_name,
          deliveryNotes: item.delivery_notes || null,
          estimatedDeliveryDays: item.estimated_delivery_days ?? null,
          deliveryInstructions: confirmed.delivery_instructions
        })
      },
      payment: { method: 'CASH', status: 'PAYMENT PENDING' },
      terms: 'Payment is due in cash at collection or on delivery. BidQuantum facilitates the auction only and is not a party to the cash transaction. Disputes must be raised through the order page.'
    };

    const inv = await q(
      `insert into public.invoices (order_id, snapshot)
       values ($1, $2)
       on conflict (order_id) do nothing
       returning *`,
      [orderId, JSON.stringify(snapshot)]
    );
    let invoice = inv[0];
    if (!invoice) {
      const existing = await q(`select * from public.invoices where order_id = $1`, [orderId]);
      invoice = existing[0];
    } else {
      // Stamp the generated invoice number into the snapshot.
      const snap = { ...snapshot, invoiceNumber: invoice.invoice_number };
      await q(`update public.invoices set snapshot = $2 where id = $1`, [invoice.id, JSON.stringify(snap)]);
      invoice.snapshot = snap;
      await q(`update public.orders set invoice_id = $2 where id = $1`, [orderId, invoice.id]);
      await logEvent(q, confirmed, 'invoice.created', buyer, {
        metadata: { invoiceNumber: invoice.invoice_number }
      });
    }
    return { order: confirmed, invoice, replay: false };
  });

  if (!result.replay) {
    const row = await findOrder(orderId);
    publishOrder(row || result.order, 'order.updated', { action: 'fulfillment_selected' });
    if (result.invoice) publishOrder(row || result.order, 'invoice.created', { invoiceNumber: result.invoice.invoice_number });
  }
  return result;
};

// ---------------------------------------------------------------------
// Action endpoint — single audited transition entry point.
// `actor` is the verified req.user; role checks happen here, never client-side.
// ---------------------------------------------------------------------
const ACTIONS = {
  // ---- buyer ----
  confirm_receipt: {
    roles: ['buyer'], from: ['awaiting_buyer_confirmation'],
    apply: async (o, actor, payload, q) => {
      if (o.payment_status !== 'cash_received') {
        throw fail('PAYMENT_PENDING', 'Order cannot complete until cash receipt is confirmed', 409);
      }
      return {
        set: `status = 'completed', completed_at = now(), delivered_at = coalesce(delivered_at, now())`,
        toStatus: 'completed', event: 'order.completed'
      };
    }
  },
  raise_dispute: {
    roles: ['buyer', 'seller'],
    from: ['confirmed', 'ready_for_collection', 'dispatched', 'out_for_delivery', 'awaiting_buyer_confirmation'],
    apply: async (o, actor, payload) => {
      if (!payload.reason || !String(payload.reason).trim()) {
        throw fail('REASON_REQUIRED', 'A dispute reason is required', 400);
      }
      return {
        set: `status = 'disputed', disputed_at = now(), dispute_reason = $2`,
        params: [String(payload.reason).trim().slice(0, 2000)],
        toStatus: 'disputed', event: 'order.disputed'
      };
    }
  },
  cancel_order: {
    roles: ['buyer'], from: ['awaiting_fulfillment', 'confirmed'],
    apply: async (o, actor, payload) => ({
      set: `status = 'cancelled', cancelled_at = now(), cancel_reason = $2,
            payment_status = case when payment_status = 'pending' then 'cancelled' else payment_status end`,
      params: [String(payload.reason || 'cancelled_by_buyer').trim().slice(0, 2000)],
      toStatus: 'cancelled', event: 'order.cancelled'
    })
  },

  // ---- seller: collection ----
  mark_ready: {
    roles: ['seller'], from: ['confirmed'],
    guard: (o) => o.fulfillment_method === 'pickup',
    apply: async () => ({
      set: `status = 'ready_for_collection', ready_for_collection_at = now()`,
      toStatus: 'ready_for_collection', event: 'collection.ready'
    })
  },
  complete_handover: {
    roles: ['seller'], from: ['ready_for_collection'],
    guard: (o) => o.fulfillment_method === 'pickup',
    apply: async (o, actor, payload) => {
      const by = payload.cashCollectedBy === 'courier' ? 'courier' : 'seller';
      const payTo = by === 'courier' ? 'cash_under_review' : 'cash_received';
      return {
        set: `status = 'awaiting_buyer_confirmation', delivered_at = now(),
              delivery_confirm_deadline_at = now() + (${DELIVERY_GRACE_HOURS} || ' hours')::interval,
              cash_collected_by = $2, cash_received_at = case when $2 = 'seller' then now() else cash_received_at end,
              payment_status = case when payment_status = 'pending' or payment_status = 'cash_under_review' then $3 else payment_status end`,
        params: [by, payTo],
        toStatus: 'awaiting_buyer_confirmation',
        paymentTo: payTo, event: 'collection.completed'
      };
    }
  },

  // ---- seller: delivery ----
  dispatch: {
    roles: ['seller'], from: ['confirmed'],
    guard: (o) => o.fulfillment_method === 'delivery',
    apply: async (o, actor, payload) => ({
      set: `status = 'dispatched', dispatched_at = now(),
            courier_name = coalesce($2, courier_name), tracking_ref = coalesce($3, tracking_ref)`,
      params: [
        payload.courierName ? String(payload.courierName).trim().slice(0, 120) : null,
        payload.trackingRef ? String(payload.trackingRef).trim().slice(0, 120) : null
      ],
      toStatus: 'dispatched', event: 'delivery.dispatched'
    })
  },
  mark_out_for_delivery: {
    roles: ['seller'], from: ['dispatched'],
    apply: async () => ({
      set: `status = 'out_for_delivery'`,
      toStatus: 'out_for_delivery', event: 'delivery.updated'
    })
  },
  // Seller confirms the item reached the buyer AND records how cash moved.
  confirm_delivery: {
    roles: ['seller'], from: ['dispatched', 'out_for_delivery'],
    apply: async (o, actor, payload) => {
      const by = payload.cashCollectedBy === 'courier' ? 'courier' : 'seller';
      const payTo = by === 'courier' ? 'cash_under_review' : 'cash_received';
      return {
        set: `status = 'awaiting_buyer_confirmation', delivered_at = now(),
              delivery_confirm_deadline_at = now() + (${DELIVERY_GRACE_HOURS} || ' hours')::interval,
              cash_collected_by = $2,
              cash_received_at = case when $2 = 'seller' then now() else cash_received_at end,
              payment_status = case when payment_status = 'pending' or payment_status = 'cash_under_review' then $3 else payment_status end`,
        params: [by, payTo],
        toStatus: 'awaiting_buyer_confirmation',
        paymentTo: payTo, event: 'delivery.updated'
      };
    }
  },
  // Courier collected the cash — seller confirms the courier remitted it.
  confirm_courier_settlement: {
    roles: ['seller'], from: null, // status-agnostic, payment-gated
    apply: async (o, actor) => {
      if (o.payment_status !== 'cash_under_review' || o.cash_collected_by !== 'courier') {
        throw fail('INVALID_STATE', 'No courier-collected cash awaiting settlement', 409);
      }
      return {
        set: `payment_status = 'cash_received', cash_received_at = now()`,
        toStatus: null, paymentTo: 'cash_received', event: 'cash.received'
      };
    }
  },

  // Either party may add context to an open dispute (audit note only —
  // does not change status or payment).
  respond_dispute: {
    roles: ['buyer', 'seller'], from: ['disputed'],
    apply: async (o, actor, payload) => {
      if (!payload.note || !String(payload.note).trim()) {
        throw fail('REASON_REQUIRED', 'A response note is required', 400);
      }
      return {
        set: `dispute_reason = dispute_reason`,
        toStatus: 'disputed', event: 'order.dispute_updated',
        note: `[${o.seller_id === actor.id ? 'seller' : 'buyer'}] ${String(payload.note).trim().slice(0, 1900)}`
      };
    }
  },

  // ---- admin: dispute & review actions ----
  admin_request_info: {
    roles: ['admin'], from: null,
    apply: async (o, actor, payload) => {
      const target = ['buyer', 'seller'].includes(payload.target) ? payload.target : null;
      if (!target) throw fail('TARGET_REQUIRED', 'target must be buyer or seller', 400);
      if (!payload.note || !String(payload.note).trim()) {
        throw fail('REASON_REQUIRED', 'A note describing the requested information is required', 400);
      }
      return {
        set: `admin_flag = 'info_requested', admin_flagged_at = now()`,
        toStatus: null, event: 'order.admin_review_required',
        note: `info requested from ${target}: ${String(payload.note).trim().slice(0, 1800)}`
      };
    }
  },
  admin_clear_flag: {
    roles: ['admin'], from: null,
    apply: async (o, actor, payload) => ({
      set: `admin_flag = 'cleared', admin_flagged_at = now()`,
      toStatus: null, event: 'order.updated',
      note: payload.note ? String(payload.note).trim().slice(0, 1900) : 'admin cleared review flag'
    })
  },
  admin_escalate: {
    roles: ['admin'], from: null,
    apply: async (o, actor, payload) => ({
      set: `admin_flag = 'escalated', admin_flagged_at = now()`,
      toStatus: null, event: 'order.admin_review_required',
      note: payload.note ? String(payload.note).trim().slice(0, 1900) : 'case escalated'
    })
  },
  admin_exception: {
    roles: ['admin'], from: null,
    apply: async (o, actor, payload) => {
      if (!payload.note || !String(payload.note).trim()) {
        throw fail('REASON_REQUIRED', 'An administrative exception requires a reason', 400);
      }
      return {
        set: `admin_flagged_at = now()`,
        toStatus: null, event: 'order.admin_review_required',
        note: `[exception] ${String(payload.note).trim().slice(0, 1850)}`
      };
    }
  },
  // Records an OFFLINE refund reported by the parties. BidQuantum never
  // moves money — `verified` distinguishes a party-reported refund from
  // one an admin has independently confirmed.
  admin_record_refund: {
    roles: ['admin'], from: null,
    apply: async (o, actor, payload) => {
      if (!['cash_received', 'cash_under_review'].includes(o.payment_status)) {
        throw fail('INVALID_STATE', 'No received cash to refund', 409);
      }
      const reportedBy = ['buyer', 'seller', 'both'].includes(payload.reportedBy) ? payload.reportedBy : 'both';
      const verified = payload.verified === true;
      if (!payload.note || !String(payload.note).trim()) {
        throw fail('REASON_REQUIRED', 'A refund note is required', 400);
      }
      return {
        set: `payment_status = 'refunded'`,
        toStatus: null, paymentTo: 'refunded', event: 'cash.refunded',
        note: `[${verified ? 'verified' : 'reported'} offline refund by ${reportedBy}] ${String(payload.note).trim().slice(0, 1750)}`
      };
    }
  },

  // ---- admin ----
  resolve_dispute: {
    roles: ['admin'], from: ['disputed'],
    apply: async (o, actor, payload) => {
      const resolution = payload.resolution;
      if (!['completed', 'cancelled'].includes(resolution)) {
        throw fail('RESOLUTION_INVALID', 'Resolution must be completed or cancelled', 400);
      }
      if (resolution === 'completed' && o.payment_status !== 'cash_received') {
        throw fail('PAYMENT_PENDING', 'Cannot complete an order whose cash was never confirmed received', 409);
      }
      const cancelled = resolution === 'cancelled';
      return {
        set: cancelled
          ? `status = 'cancelled', cancelled_at = now(), cancel_reason = $2,
             payment_status = case when payment_status in ('pending','cash_under_review') then 'cancelled' else payment_status end`
          : `status = 'completed', completed_at = now()`,
        params: [String(payload.note || 'resolved_by_admin').trim().slice(0, 2000)],
        toStatus: resolution,
        paymentTo: cancelled && ['pending', 'cash_under_review'].includes(o.payment_status) ? 'cancelled' : null,
        event: cancelled ? 'order.cancelled' : 'order.completed'
      };
    }
  },
  admin_refund_record: {
    roles: ['admin'], from: null,
    apply: async (o, actor, payload) => {
      if (!['cash_received', 'cash_under_review'].includes(o.payment_status)) {
        throw fail('INVALID_STATE', 'No received cash to refund', 409);
      }
      return {
        set: `payment_status = 'refunded'`,
        toStatus: null, paymentTo: 'refunded', event: 'cash.refunded'
      };
    }
  }
};

const applyAction = async (actor, orderId, action, payload = {}) => {
  const spec = ACTIONS[action];
  if (!spec) throw fail('UNKNOWN_ACTION', `Unknown action: ${action}`, 400);

  const outcome = await transaction(async (client) => {
    const q = async (sql, params) => (await client.query(sql, params)).rows;
    const rows = await q(`select * from public.orders where id = $1 for update`, [orderId]);
    const order = rows[0];
    if (!order) throw fail('NOT_FOUND', 'Order not found', 404);

    const isBuyer = order.buyer_id === actor.id;
    const isSeller = order.seller_id === actor.id;
    const isAdmin = !!actor.isAdmin;
    const role = isAdmin ? 'admin' : isSeller ? 'seller' : isBuyer ? 'buyer' : null;
    if (!role || !spec.roles.includes(role)) {
      throw fail('FORBIDDEN', 'You are not authorized for this action', 403);
    }
    // Terminal orders still accept admin-only actions (refund recording,
    // exceptions, escalation) — they are audit-logged and payment-gated.
    // Party actions remain blocked on completed/cancelled/expired orders.
    if (TERMINAL.has(order.status) && role !== 'admin') {
      throw fail('INVALID_STATE', `Order is ${order.status}`, 409);
    }
    // While a seller cancellation request is pending, ordinary workflow
    // actions are frozen — only disputes and admin decisions may proceed.
    if (order.status === 'cancellation_requested' &&
        !['raise_dispute', 'resolve_dispute', 'admin_request_info',
          'admin_record_refund', 'admin_escalate', 'admin_exception',
          'admin_clear_flag', 'confirm_courier_settlement'].includes(action)) {
      throw fail('CANCELLATION_PENDING', 'A cancellation request is awaiting review', 409);
    }
    if (spec.from && !spec.from.includes(order.status)) {
      throw fail('INVALID_STATE', `Cannot ${action} while order is ${order.status}`, 409);
    }
    if (spec.guard && !spec.guard(order)) {
      throw fail('INVALID_STATE', 'Action not valid for this fulfillment method', 409);
    }

    const change = await spec.apply(order, actor, payload, q);
    // Action `set` clauses are authored with $1 = order id and action
    // params starting at $2 — matching params = [orderId, ...change.params].
    const params = [orderId, ...(change.params || [])];
    const upd = await q(
      `update public.orders set ${change.set} where id = $1 returning *`,
      params
    );
    const updated = upd[0];

    await logEvent(q, updated, change.event || action, actor, {
      fromStatus: order.status,
      toStatus: change.toStatus ?? order.status,
      paymentFrom: order.payment_status,
      paymentTo: change.paymentTo ?? order.payment_status,
      note: change.note || payload.note || payload.reason || null,
      metadata: payload.metadata || null
    });
    return { order: updated, before: order, event: change.event };
  });

  const row = await findOrder(orderId);
  publishOrder(row || outcome.order, outcome.event, { action });
  if (outcome.event === 'cash.received' || outcome.event === 'order.completed') {
    publishOrder(row || outcome.order, 'order.updated', { action });
  }
  return row || outcome.order;
};

// ---------------------------------------------------------------------
// Invoice — read-only fetch for authorized parties.
// ---------------------------------------------------------------------
const getInvoice = async (actor, orderId) => {
  const rows = await query(
    `select inv.* from public.invoices inv
     join public.orders o on o.id = inv.order_id
     where inv.order_id = $1 limit 1`,
    [orderId]
  );
  const inv = rows[0];
  if (!inv) return null;
  const order = await findOrder(orderId);
  if (!order) return null;
  const allowed = actor.isAdmin || order.buyer_id === actor.id || order.seller_id === actor.id;
  if (!allowed) throw fail('FORBIDDEN', 'Invoice is private to the order parties', 403);
  return inv;
};

// ---------------------------------------------------------------------
// Expiry — called by the auction worker each tick. Locks due rows with
// FOR UPDATE SKIP LOCKED so concurrent workers can't double-process.
// ---------------------------------------------------------------------
const expireOrders = async () => {
  const expired = await transaction(async (client) => {
    const q = async (sql, params) => (await client.query(sql, params)).rows;
    const due = await q(
      `select id from public.orders
       where status = 'awaiting_fulfillment' and expires_at < now()
       order by expires_at limit 100
       for update skip locked`
    );
    const out = [];
    for (const { id } of due) {
      const upd = await q(
        `update public.orders
         set status = 'expired', expired_at = now(),
             payment_status = case when payment_status = 'pending' then 'cancelled' else payment_status end
         where id = $1 returning *`,
        [id]
      );
      const order = upd[0];
      await logEvent(q, order, 'order.expired', null, {
        fromStatus: 'awaiting_fulfillment', toStatus: 'expired',
        paymentTo: 'cancelled'
      });
      out.push(order);
    }
    return out;
  });
  for (const o of expired) publishOrder(o, 'order.expired', {});
  return expired.length;
};

// ---------------------------------------------------------------------
// Seller cancellation requests — never a unilateral cancel. The order
// enters 'cancellation_requested' (resume_status preserves where to go
// back to); the buyer responds; an admin decides. Everything audited.
// ---------------------------------------------------------------------
const CANCELLABLE = ['confirmed', 'ready_for_collection', 'dispatched',
  'out_for_delivery', 'awaiting_buyer_confirmation'];

const requestCancellation = async (seller, orderId, input = {}) => {
  const reasonCode = String(input.reasonCode || '').trim();
  const explanation = String(input.explanation || '').trim();
  if (!CANCELLATION_REASON_CODES.includes(reasonCode)) {
    throw fail('REASON_CODE_INVALID', `reasonCode must be one of: ${CANCELLATION_REASON_CODES.join(', ')}`, 400);
  }
  if (explanation.length < 10) {
    throw fail('EXPLANATION_REQUIRED', 'Please explain the cancellation (10+ characters)', 400);
  }

  const result = await transaction(async (client) => {
    const q = async (sql, params) => (await client.query(sql, params)).rows;
    const rows = await q(`select * from public.orders where id = $1 for update`, [orderId]);
    const order = rows[0];
    if (!order) throw fail('NOT_FOUND', 'Order not found', 404);
    if (order.seller_id !== seller.id) throw fail('FORBIDDEN', 'Only the order seller can request cancellation', 403);
    if (!CANCELLABLE.includes(order.status)) {
      throw fail('INVALID_STATE', `Cannot request cancellation while order is ${order.status}`, 409);
    }
    const pending = await q(
      `select id from public.order_cancellation_requests
       where order_id = $1 and status = 'pending'`, [orderId]
    );
    if (pending.length) throw fail('REQUEST_PENDING', 'A cancellation request is already pending', 409);

    const req = await q(
      `insert into public.order_cancellation_requests
         (order_id, requested_by, reason_code, explanation, evidence)
       values ($1,$2,$3,$4,$5) returning *`,
      [orderId, seller.id, reasonCode, explanation.slice(0, 4000),
       input.evidence ? JSON.stringify(input.evidence) : null]
    );
    const upd = await q(
      `update public.orders set status = 'cancellation_requested', resume_status = $2
       where id = $1 returning *`,
      [orderId, order.status]
    );
    const updated = upd[0];
    await logEvent(q, updated, 'order.cancellation_requested', seller, {
      fromStatus: order.status, toStatus: 'cancellation_requested',
      metadata: { requestId: req[0].id, reasonCode }
    });
    return { order: updated, request: req[0] };
  });

  const row = await findOrder(orderId);
  publishOrder(row || result.order, 'order.cancellation_requested', { reasonCode });
  return result;
};

const withdrawCancellationRequest = async (seller, orderId) => {
  const result = await transaction(async (client) => {
    const q = async (sql, params) => (await client.query(sql, params)).rows;
    const rows = await q(`select * from public.orders where id = $1 for update`, [orderId]);
    const order = rows[0];
    if (!order) throw fail('NOT_FOUND', 'Order not found', 404);
    if (order.seller_id !== seller.id) throw fail('FORBIDDEN', 'Only the order seller can withdraw', 403);
    if (order.status !== 'cancellation_requested') {
      throw fail('INVALID_STATE', 'No pending cancellation request', 409);
    }
    const reqs = await q(
      `select * from public.order_cancellation_requests
       where order_id = $1 and status = 'pending' for update`, [orderId]
    );
    const req = reqs[0];
    if (!req) throw fail('INVALID_STATE', 'No pending cancellation request', 409);
    await q(
      `update public.order_cancellation_requests set status = 'withdrawn' where id = $1`, [req.id]
    );
    const resume = order.resume_status || 'confirmed';
    const upd = await q(
      `update public.orders set status = $2, resume_status = null where id = $1 returning *`,
      [orderId, resume]
    );
    const updated = upd[0];
    await logEvent(q, updated, 'order.updated', seller, {
      fromStatus: 'cancellation_requested', toStatus: resume,
      note: 'seller withdrew cancellation request'
    });
    return { order: updated, request: req };
  });
  const row = await findOrder(orderId);
  publishOrder(row || result.order, 'order.updated', { action: 'cancellation_withdrawn' });
  return result;
};

const respondCancellation = async (buyer, orderId, input = {}) => {
  const response = String(input.response || '').trim();
  if (!['accept', 'reject'].includes(response)) {
    throw fail('RESPONSE_INVALID', 'response must be accept or reject', 400);
  }
  const result = await transaction(async (client) => {
    const q = async (sql, params) => (await client.query(sql, params)).rows;
    const rows = await q(`select * from public.orders where id = $1 for update`, [orderId]);
    const order = rows[0];
    if (!order) throw fail('NOT_FOUND', 'Order not found', 404);
    if (order.buyer_id !== buyer.id) throw fail('FORBIDDEN', 'Only the buyer can respond', 403);
    if (order.status !== 'cancellation_requested') {
      throw fail('INVALID_STATE', 'No pending cancellation request', 409);
    }
    const reqs = await q(
      `select * from public.order_cancellation_requests
       where order_id = $1 and status = 'pending' for update`, [orderId]
    );
    const req = reqs[0];
    if (!req) throw fail('INVALID_STATE', 'No pending cancellation request', 409);
    const newStatus = response === 'accept' ? 'buyer_accepted' : 'buyer_rejected';
    await q(
      `update public.order_cancellation_requests
       set status = $2, buyer_response = $3, buyer_note = $4, buyer_responded_at = now()
       where id = $1`,
      [req.id, newStatus, response === 'accept' ? 'accepted' : 'rejected',
       input.note ? String(input.note).trim().slice(0, 2000) : null]
    );
    await logEvent(q, order, 'order.cancellation_response', buyer, {
      fromStatus: 'cancellation_requested', toStatus: 'cancellation_requested',
      note: `buyer ${response === 'accept' ? 'accepted' : 'rejected'} cancellation` +
            (input.note ? `: ${String(input.note).trim().slice(0, 500)}` : '')
    });
    return { order, request: { ...req, status: newStatus } };
  });
  const row = await findOrder(orderId);
  publishOrder(row || result.order, 'order.cancellation_response', { response });
  return result;
};

const decideCancellation = async (admin, orderId, input = {}) => {
  const decision = String(input.decision || '').trim();
  if (!['approve', 'reject', 'request_info', 'escalate'].includes(decision)) {
    throw fail('DECISION_INVALID', 'decision must be approve, reject, request_info or escalate', 400);
  }
  const reason = String(input.reason || '').trim();
  if (!reason) throw fail('REASON_REQUIRED', 'A decision reason is required', 400);

  const result = await transaction(async (client) => {
    const q = async (sql, params) => (await client.query(sql, params)).rows;
    const rows = await q(`select * from public.orders where id = $1 for update`, [orderId]);
    const order = rows[0];
    if (!order) throw fail('NOT_FOUND', 'Order not found', 404);
    if (!admin.isAdmin) throw fail('FORBIDDEN', 'Admin only', 403);
    const reqs = await q(
      `select * from public.order_cancellation_requests
       where order_id = $1 and status in ('pending','buyer_accepted','buyer_rejected','info_requested')
       order by created_at desc limit 1 for update`, [orderId]
    );
    const req = reqs[0];
    if (!req) throw fail('INVALID_STATE', 'No cancellation request awaiting decision', 409);

    let event = null;
    let toStatus = order.status;
    let paymentTo = null;
    let reqStatus = null;

    if (decision === 'approve') {
      reqStatus = 'approved';
      toStatus = 'cancelled';
      paymentTo = ['pending', 'cash_under_review'].includes(order.payment_status) ? 'cancelled' : null;
      event = 'order.cancelled';
      await q(
        `update public.orders set status = 'cancelled', cancelled_at = now(),
           cancel_reason = $2,
           payment_status = case when payment_status in ('pending','cash_under_review') then 'cancelled' else payment_status end
         where id = $1`,
        [orderId, `seller_request:${req.reason_code}`]
      );
    } else if (decision === 'reject') {
      reqStatus = 'rejected';
      toStatus = order.resume_status || 'confirmed';
      event = 'order.updated';
      await q(
        `update public.orders set status = $2, resume_status = null where id = $1`,
        [orderId, toStatus]
      );
    } else if (decision === 'request_info') {
      reqStatus = 'info_requested';
      event = 'order.admin_review_required';
      await q(
        `update public.orders set admin_flag = 'info_requested', admin_flagged_at = now() where id = $1`,
        [orderId]
      );
    } else { // escalate
      reqStatus = 'info_requested';
      toStatus = 'disputed';
      event = 'order.disputed';
      await q(
        `update public.orders set status = 'disputed', disputed_at = now(),
           dispute_reason = $2, resume_status = $3 where id = $1`,
        [orderId, `Cancellation escalated: ${reason}`.slice(0, 1900), order.status === 'cancellation_requested' ? order.resume_status : order.status]
      );
    }

    await q(
      `update public.order_cancellation_requests
       set status = $2, decided_by = $3, decided_at = now(), decision_reason = $4, decision_note = $5
       where id = $1`,
      [req.id, reqStatus, admin.id, reason.slice(0, 500),
       input.note ? String(input.note).trim().slice(0, 2000) : null]
    );
    const updated = (await q(`select * from public.orders where id = $1`, [orderId]))[0];
    await logEvent(q, updated, event, admin, {
      fromStatus: order.status, toStatus,
      paymentFrom: order.payment_status, paymentTo: paymentTo || order.payment_status,
      note: `${decision}: ${reason}`.slice(0, 1900),
      metadata: { requestId: req.id, decision }
    });
    return { order: updated, request: req };
  });

  const row = await findOrder(orderId);
  const pubEvent = decision === 'approve' ? 'order.cancelled'
    : decision === 'reject' ? 'order.updated'
    : decision === 'escalate' ? 'order.disputed' : 'order.admin_review_required';
  publishOrder(row || result.order, pubEvent, { action: `cancellation_${decision}` });
  return result;
};

// ---------------------------------------------------------------------
// Admin order browsing — full detail incl. private fulfillment fields.
// ---------------------------------------------------------------------
const ADMIN_ORDER_FILTERS = {
  awaiting_fulfillment: `o.status = 'awaiting_fulfillment'`,
  awaiting_collection: `o.status in ('confirmed','ready_for_collection') and o.fulfillment_method = 'pickup'`,
  awaiting_dispatch: `o.status = 'confirmed' and o.fulfillment_method = 'delivery'`,
  out_for_delivery: `o.status in ('dispatched','out_for_delivery')`,
  payment_pending: `o.payment_status = 'pending'`,
  cash_received: `o.payment_status = 'cash_received'`,
  cancellation_requested: `o.status = 'cancellation_requested' or exists (select 1 from public.order_cancellation_requests r where r.order_id = o.id and r.status in ('pending','buyer_accepted','buyer_rejected','info_requested'))`,
  disputed: `o.status = 'disputed'`,
  expired: `o.status = 'expired'`,
  completed: `o.status = 'completed'`,
  flagged: `o.admin_flag is not null and o.admin_flag <> 'cleared'`
};

const listAdminOrders = async (filter) => {
  const where = ADMIN_ORDER_FILTERS[filter] || 'true';
  return query(
    `select ${ORDER_SELECT} ${ORDER_FROM}
     where ${where}
     order by o.created_at desc limit 300`
  );
};

const getAdminOrder = async (orderId) => findOrder(orderId);

// ---------------------------------------------------------------------
// Deadline processing — flags overdue stages for admin review and sends
// one-time deadline_approaching reminders. Flags are deduped by the
// order_events audit trail (an event is written exactly once per type).
// Never changes order status, never touches payment_status.
// ---------------------------------------------------------------------
const DEADLINE_CHECKS = [
  {
    key: 'collection', event: 'order.collection_expired', flag: 'collection_overdue',
    where: `o.status in ('confirmed','ready_for_collection')
            and o.fulfillment_method = 'pickup'
            and o.collection_deadline_at is not null and o.collection_deadline_at < now()`
  },
  {
    key: 'dispatch', event: 'order.dispatch_overdue', flag: 'dispatch_overdue',
    where: `o.status = 'confirmed' and o.fulfillment_method = 'delivery'
            and o.dispatch_deadline_at is not null and o.dispatch_deadline_at < now()`
  },
  {
    key: 'receipt', event: 'order.admin_review_required', flag: 'receipt_overdue',
    where: `o.status = 'awaiting_buyer_confirmation'
            and o.delivery_confirm_deadline_at is not null and o.delivery_confirm_deadline_at < now()`
  }
];

const REMINDER_COLUMNS = [
  { key: 'fulfillment', col: 'expires_at', statuses: `o.status = 'awaiting_fulfillment'` },
  { key: 'collection', col: 'collection_deadline_at', statuses: `o.status in ('confirmed','ready_for_collection') and o.fulfillment_method = 'pickup'` },
  { key: 'dispatch', col: 'dispatch_deadline_at', statuses: `o.status = 'confirmed' and o.fulfillment_method = 'delivery'` },
  { key: 'receipt', col: 'delivery_confirm_deadline_at', statuses: `o.status = 'awaiting_buyer_confirmation'` }
];

const processOrderDeadlines = async () => {
  const flagged = [];
  const reminded = [];

  await transaction(async (client) => {
    const q = async (sql, params) => (await client.query(sql, params)).rows;

    for (const check of DEADLINE_CHECKS) {
      const due = await q(
        `select o.id from public.orders o
         where ${check.where}
           and not exists (select 1 from public.order_events e
                           where e.order_id = o.id and e.event_type = $1)
         order by o.id limit 100
         for update of o skip locked`,
        [check.event]
      );
      for (const { id } of due) {
        const upd = await q(
          `update public.orders set admin_flag = $2, admin_flagged_at = now()
           where id = $1 returning *`, [id, check.flag]);
        const order = upd[0];
        if (!order) continue;
        await logEvent(q, order, check.event, null, {
          fromStatus: order.status, toStatus: order.status,
          note: `${check.flag} deadline passed`, metadata: { flag: check.flag }
        });
        flagged.push({ ...order, _event: check.event, _flag: check.flag });
      }
    }

    // One-time deadline_approaching reminders per stage.
    for (const r of REMINDER_COLUMNS) {
      const due = await q(
        `select o.* from public.orders o
         where ${r.statuses}
           and o.${r.col} is not null
           and o.${r.col} > now()
           and o.${r.col} <= now() + ($1 || ' hours')::interval
           and not (o.reminders_sent ? $2::text)
         order by o.id limit 100
         for update of o skip locked`,
        [String(REMINDER_HOURS), r.key]
      );
      for (const order of due) {
        await q(
          `update public.orders
           set reminders_sent = reminders_sent || jsonb_build_object($2::text, now())
           where id = $1`, [order.id, r.key]);
        reminded.push({ ...order, reminderKey: r.key, dueAt: order[r.col] });
      }
    }
  });

  for (const o of flagged) {
    publishOrder(o, o._event, { flag: o._flag });
  }
  for (const o of reminded) {
    publishOrder(o, 'order.deadline_approaching', {
      deadline: o.reminderKey, dueAt: o.dueAt
    });
  }
  return { flagged: flagged.length, reminded: reminded.length };
};

module.exports = {
  ORDER_STATUSES, PAYMENT_STATUSES,
  serializeOrder, findOrder, listOrders,
  createOrder, selectFulfillment, applyAction, getInvoice, expireOrders,
  requestCancellation, withdrawCancellationRequest, respondCancellation,
  decideCancellation, listAdminOrders, getAdminOrder,
  processOrderDeadlines,
  FULFILLMENT_DEADLINE_HOURS, COLLECTION_DEADLINE_HOURS,
  DISPATCH_DEADLINE_HOURS, DELIVERY_GRACE_HOURS, REMINDER_HOURS
};
