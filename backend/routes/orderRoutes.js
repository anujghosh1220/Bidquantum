const express = require('express');
const router = express.Router();
const { verifyToken, requireAdmin } = require('../middleware/auth');
const orders = require('../lib/orders');
const { serializeOrder } = require('../lib/orders');

router.use(verifyToken);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Non-UUID ids would raise a Postgres cast error (500); treat as not found.
// Runs at router level where req.params isn't populated yet, so inspect
// the path: party routes are '/<id>/...' ('/mine' is literal), admin
// routes are '/orders/<id>/...'.
const uuidGuard = (req, res, next) => {
  const segs = req.path.split('/').filter(Boolean);
  let idSeg = null;
  if (segs[0] === 'orders') idSeg = segs[1] || null;
  else if (segs[0] && segs[0] !== 'mine') idSeg = segs[0];
  if (idSeg && !UUID_RE.test(idSeg)) {
    return res.status(404).json({ message: 'Order not found' });
  }
  next();
};
router.use(uuidGuard);

const handle = (fn) => async (req, res) => {
  try {
    await fn(req, res);
  } catch (error) {
    const status = error.status || 500;
    if (status >= 500) console.error('Order route error:', error);
    res.status(status).json({ message: error.message || 'Order error', code: error.code });
  }
};

// POST /api/orders — winner creates (or idempotently fetches) their order.
router.post('/', handle(async (req, res) => {
  const { itemId } = req.body || {};
  if (!itemId) return res.status(400).json({ message: 'itemId is required' });
  const result = await orders.createOrder(req.user, itemId);
  const row = await orders.findOrder(result.order.id);
  res.status(result.created ? 201 : 200).json({
    order: serializeOrder(row, req.user),
    created: result.created
  });
}));

// GET /api/orders/mine — orders where caller is buyer or seller.
router.get('/mine', handle(async (req, res) => {
  const [asBuyer, asSeller] = await Promise.all([
    orders.listOrders(req.user.id, 'buyer'),
    orders.listOrders(req.user.id, 'seller')
  ]);
  const seen = new Set();
  const all = [...asBuyer, ...asSeller].filter((o) => (seen.has(o.id) ? false : (seen.add(o.id), true)));
  res.json(all.map((o) => serializeOrder(o, req.user)));
}));

// GET /api/orders/:id — order detail for buyer/seller/admin only.
router.get('/:id', handle(async (req, res) => {
  const row = await orders.findOrder(req.params.id);
  if (!row) return res.status(404).json({ message: 'Order not found' });
  const allowed = req.user.isAdmin || row.buyer_id === req.user.id || row.seller_id === req.user.id;
  if (!allowed) return res.status(403).json({ message: 'Forbidden' });
  const events = await require('../config/db').query(
    `select event_type, from_status, to_status, payment_from, payment_to,
            actor_id, actor_role, note, created_at
     from public.order_events where order_id = $1 order by created_at`,
    [req.params.id]
  );
  res.json(serializeOrder({ ...row, events }, req.user));
}));

// GET /api/orders/:id/invoice — private invoice snapshot.
router.get('/:id/invoice', handle(async (req, res) => {
  const inv = await orders.getInvoice(req.user, req.params.id);
  if (!inv) return res.status(404).json({ message: 'Invoice not found — confirm fulfillment first' });
  res.json({
    invoiceNumber: inv.invoice_number,
    issuedAt: inv.issued_at,
    snapshot: inv.snapshot
  });
}));

// POST /api/orders/:id/fulfillment — buyer picks method; generates invoice.
router.post('/:id/fulfillment', handle(async (req, res) => {
  const result = await orders.selectFulfillment(req.user, req.params.id, req.body || {});
  const row = await orders.findOrder(req.params.id);
  const inv = result.invoice
    ? { invoiceNumber: result.invoice.invoice_number, issuedAt: result.invoice.issued_at, snapshot: result.invoice.snapshot }
    : await (async () => {
        const r = await orders.getInvoice(req.user, req.params.id);
        return r ? { invoiceNumber: r.invoice_number, issuedAt: r.issued_at, snapshot: r.snapshot } : null;
      })();
  res.json({ order: serializeOrder(row, req.user), invoice: inv });
}));

// POST /api/orders/:id/actions — audited state-machine transitions.
router.post('/:id/actions', handle(async (req, res) => {
  const { action, ...payload } = req.body || {};
  if (!action) return res.status(400).json({ message: 'action is required' });
  const row = await orders.applyAction(req.user, req.params.id, action, payload);
  res.json({ order: serializeOrder(row, req.user) });
}));

// POST /api/orders/:id/cancellation-request — seller asks to cancel.
// Never a unilateral cancel: order enters review, buyer responds, admin decides.
router.post('/:id/cancellation-request', handle(async (req, res) => {
  const result = await orders.requestCancellation(req.user, req.params.id, req.body || {});
  const row = await orders.findOrder(req.params.id);
  res.status(201).json({
    order: serializeOrder(row, req.user),
    request: result.request
  });
}));

// POST /api/orders/:id/cancellation-request/withdraw — seller retracts
// a still-pending request before any admin decision.
router.post('/:id/cancellation-request/withdraw', handle(async (req, res) => {
  const result = await orders.withdrawCancellationRequest(req.user, req.params.id);
  const row = await orders.findOrder(req.params.id);
  res.json({ order: serializeOrder(row, req.user), request: result.request });
}));

// POST /api/orders/:id/cancellation-response — buyer accepts or rejects.
router.post('/:id/cancellation-response', handle(async (req, res) => {
  const result = await orders.respondCancellation(req.user, req.params.id, req.body || {});
  const row = await orders.findOrder(req.params.id);
  res.json({ order: serializeOrder(row, req.user), request: result.request });
}));

// ---------------- Admin order management ----------------
// Mounted separately at /api/admin (see app.js). All routes require
// is_admin server-side; parties get 403.
const adminRouter = express.Router();
adminRouter.use(verifyToken, requireAdmin, uuidGuard);

// GET /api/admin/orders?filter= — order overview with stage filters.
adminRouter.get('/orders', handle(async (req, res) => {
  const rows = await orders.listAdminOrders(req.query.filter);
  res.json(rows.map((o) => serializeOrder(o, req.user)));
}));

// GET /api/admin/orders/:id — full detail incl. private fields + events.
adminRouter.get('/orders/:id', handle(async (req, res) => {
  const row = await orders.getAdminOrder(req.params.id);
  if (!row) return res.status(404).json({ message: 'Order not found' });
  const db = require('../config/db');
  const [events, requests] = await Promise.all([
    db.query(
      `select event_type, from_status, to_status, payment_from, payment_to,
              actor_id, actor_role, note, metadata, created_at
       from public.order_events where order_id = $1 order by created_at`,
      [req.params.id]
    ),
    db.query(
      `select * from public.order_cancellation_requests
       where order_id = $1 order by created_at`, [req.params.id]
    )
  ]);
  const serialized = serializeOrder({ ...row, events }, req.user);
  serialized.cancellationRequests = requests;
  res.json(serialized);
}));

// POST /api/admin/orders/:id/cancellation-decision — approve / reject /
// request_info / escalate a seller cancellation request.
adminRouter.post('/orders/:id/cancellation-decision', handle(async (req, res) => {
  const result = await orders.decideCancellation(req.user, req.params.id, req.body || {});
  const row = await orders.findOrder(req.params.id);
  res.json({ order: serializeOrder(row, req.user), request: result.request });
}));

// POST /api/admin/orders/:id/actions — admin-only audited actions
// (request_info, clear_flag, escalate, exception, record_refund, resolve_dispute).
adminRouter.post('/orders/:id/actions', handle(async (req, res) => {
  const { action, ...payload } = req.body || {};
  if (!action) return res.status(400).json({ message: 'action is required' });
  const row = await orders.applyAction(req.user, req.params.id, action, payload);
  res.json({ order: serializeOrder(row, req.user) });
}));

module.exports = router;
module.exports.adminRouter = adminRouter;
