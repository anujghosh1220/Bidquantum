import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { BsBoxArrowLeft, BsPrinter } from 'react-icons/bs';
import api from '../lib/api';
import { onUserEvent, onRealtimeReconnect } from '../lib/realtime';
import { Badge, Btn, EmptyState, toast } from '../components/ui';
import { fmtPrice, fmtDateTime } from '../lib/format';
import './pages.css';

const STATUS_LABEL = {
  awaiting_fulfillment: 'Awaiting fulfillment',
  confirmed: 'Confirmed',
  ready_for_collection: 'Ready for collection',
  dispatched: 'Dispatched',
  out_for_delivery: 'Out for delivery',
  awaiting_buyer_confirmation: 'Awaiting your confirmation',
  completed: 'Completed',
  disputed: 'Disputed',
  cancelled: 'Cancelled',
  expired: 'Expired'
};
const PAY_LABEL = {
  pending: 'Cash payment pending',
  cash_received: 'Cash received',
  cash_under_review: 'Courier settlement pending',
  refunded: 'Refunded',
  failed: 'Failed',
  cancelled: 'Cancelled'
};
const statusTone = (s) => (s === 'completed' ? 'success' : s === 'disputed' || s === 'cancelled' || s === 'expired' ? 'error' : s === 'awaiting_buyer_confirmation' ? 'gold' : 'live');
const payTone = (s) => (s === 'cash_received' ? 'success' : s === 'cash_under_review' ? 'warning' : s === 'pending' ? 'info' : 'error');

const EVENT_LABEL = {
  'order.created': 'Order created',
  'fulfillment.selected': 'Fulfillment method confirmed',
  'invoice.created': 'Invoice issued',
  'collection.ready': 'Item marked ready for collection',
  'collection.completed': 'Item handed over',
  'delivery.dispatched': 'Order dispatched',
  'delivery.updated': 'Delivery updated',
  'cash.received': 'Cash received',
  'cash.refunded': 'Offline refund recorded',
  'order.disputed': 'Dispute raised',
  'order.dispute_updated': 'Dispute response',
  'order.dispute_resolved': 'Dispute resolved',
  'order.cancellation_requested': 'Cancellation requested',
  'order.cancellation_response': 'Cancellation response',
  'order.deadline_approaching': 'Deadline approaching',
  'order.fulfillment_expired': 'Fulfillment deadline expired',
  'order.collection_expired': 'Collection deadline passed',
  'order.dispatch_overdue': 'Dispatch overdue',
  'order.admin_review_required': 'Flagged for admin review',
  'order.completed': 'Order completed',
  'order.cancelled': 'Order cancelled',
  'order.expired': 'Order expired',
  'order.updated': 'Order updated'
};

const CANCELLABLE = ['confirmed', 'ready_for_collection', 'dispatched', 'out_for_delivery', 'awaiting_buyer_confirmation'];
const REASON_CODES = [
  ['item_unavailable', 'Item unavailable'],
  ['item_damaged', 'Item damaged'],
  ['incorrect_listing', 'Incorrect listing'],
  ['delivery_unavailable', 'Delivery unavailable'],
  ['seller_unable_to_fulfill', 'Unable to fulfill'],
  ['other', 'Other']
];

// Live countdown to a deadline timestamp.
function Deadline({ at, label }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(t);
  }, []);
  if (!at) return null;
  const ms = new Date(at) - now;
  const overdue = ms < 0;
  const abs = Math.abs(ms);
  const d = Math.floor(abs / 86400000);
  const h = Math.floor((abs % 86400000) / 3600000);
  const m = Math.floor((abs % 3600000) / 60000);
  const text = d > 0 ? `${d}d ${h}h` : h > 0 ? `${h}h ${m}m` : `${m}m`;
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.88rem' }}>
      <span style={{ color: 'var(--bq-muted)' }}>{label}</span>
      <span className="bq-mono" style={{ color: overdue ? 'var(--bq-error)' : ms < 86400000 ? 'var(--bq-warning)' : 'var(--bq-ivory)', fontWeight: 700 }}>
        {overdue ? `Overdue by ${text}` : text}
      </span>
    </div>
  );
}

// Printable invoice — opens a clean window for browser print / PDF save.
const printInvoice = (inv, order) => {
  const s = inv.snapshot || {};
  const f = s.fulfillment || {};
  const rows = [
    ['Invoice number', inv.invoiceNumber],
    ['Order number', s.orderNumber],
    ['Order reference', s.orderRef],
    ['Issued', fmtDateTime(inv.issuedAt)],
    ['Item', s.item?.title],
    ['Listing ref', s.item?.listingRef],
    ['Seller', s.seller?.name],
    ['Buyer', s.buyer?.name],
    ['Winning bid', fmtPrice(s.auction?.winningBid)],
    ['Delivery charge', f.method === 'delivery' ? fmtPrice(f.deliveryFee) : '—'],
    ['Total due (CASH)', fmtPrice(f.totalAmount)],
    ['Fulfillment', f.method === 'pickup' ? 'In-person collection' : 'Seller-arranged delivery'],
    ['Payment method', 'CASH'],
    ['Payment status', 'PAYMENT PENDING']
  ];
  let addr = '';
  if (f.method === 'pickup') {
    if (f.pickupAddress) addr += `<p><strong>Collection location:</strong> ${f.pickupAddress}</p>`;
    if (f.pickupInstructions) addr += `<p><strong>Instructions:</strong> ${f.pickupInstructions}</p>`;
  } else {
    const parts = [f.deliveryAddress?.line1, f.deliveryAddress?.line2, f.deliveryAddress?.city,
      f.deliveryAddress?.region, f.deliveryAddress?.postalCode, f.deliveryAddress?.country]
      .filter(Boolean).join(', ');
    addr += `<p><strong>Deliver to:</strong> ${parts}</p>`;
    if (f.recipientName) addr += `<p><strong>Recipient:</strong> ${f.recipientName}</p>`;
    if (f.estimatedDeliveryDays) addr += `<p><strong>Est. delivery:</strong> ${f.estimatedDeliveryDays} day(s)</p>`;
    if (f.deliveryNotes) addr += `<p><strong>Delivery terms:</strong> ${f.deliveryNotes}</p>`;
  }
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>Invoice ${inv.invoiceNumber}</title>
<style>body{font-family:Georgia,serif;max-width:720px;margin:40px auto;color:#111}h1{color:#0b0d10}table{width:100%;border-collapse:collapse;margin:20px 0}td{padding:8px;border-bottom:1px solid #ddd}td:first-child{color:#666;width:40%}.total{font-size:1.3em;font-weight:bold}.brand{color:#6fae1e;font-family:monospace;letter-spacing:.2em}.terms{margin-top:30px;font-size:.85em;color:#555}</style></head><body>
<div class="brand">BIDQUANTUM</div><h1>Invoice ${inv.invoiceNumber}</h1>
<p>${s.terms || ''}</p>
<table>${rows.map(([k, v]) => `<tr><td>${k}</td><td>${v ?? '—'}</td></tr>`).join('')}</table>
<h3>Fulfillment &amp; payment</h3>${addr}
<p><strong>Payment:</strong> ${s.payment?.method || 'CASH'} — ${s.payment?.status || 'PAYMENT PENDING'}. Pay the seller directly; BidQuantum does not handle the money.</p>
<p class="terms">${s.paymentTerms || ''}<br>${s.terms || ''}</p>
<script>window.onload=function(){window.print()}</script></body></html>`;
  const w = window.open('', '_blank');
  w.document.write(html);
  w.document.close();
};

function FulfillmentPicker({ order, onDone }) {
  const [method, setMethod] = useState('pickup');
  const [form, setForm] = useState({ line1: '', line2: '', city: '', region: '', postalCode: '', country: '', recipientName: '', recipientPhone: '', deliveryInstructions: '' });
  const [busy, setBusy] = useState(false);
  const methods = order.availableMethods || ['pickup'];
  const set = (k, v) => setForm((p) => ({ ...p, [k]: v }));

  const confirm = async () => {
    setBusy(true);
    try {
      const body = { method };
      if (method === 'delivery') {
        body.deliveryAddress = {
          line1: form.line1, line2: form.line2, city: form.city,
          region: form.region, postalCode: form.postalCode, country: form.country
        };
        body.recipientName = form.recipientName;
        body.recipientPhone = form.recipientPhone;
        body.deliveryInstructions = form.deliveryInstructions;
      }
      const res = await api.post(`/orders/${order.id}/fulfillment`, body);
      toast('Order confirmed — invoice issued');
      onDone(res.data);
    } catch (e) {
      toast(e.message || 'Could not confirm order', 'error');
    } finally {
      setBusy(false);
    }
  };

  const total = Number(order.winningAmount || 0) + (method === 'delivery' ? Number(order.deliveryFee || 0) : 0);

  return (
    <div className="bq-card" style={{ padding: 28, marginBottom: 24 }}>
      <h3 style={{ marginBottom: 6 }}>Complete your order</h3>
      <p className="bq-hint" style={{ marginBottom: 20 }}>Choose how you'd like to receive <strong>{order.itemTitle}</strong>. Payment is cash, paid directly to the seller.</p>
      <div style={{ display: 'grid', gap: 12, marginBottom: 20 }}>
        {methods.includes('pickup') && (
          <label className={`bq-card ${method === 'pickup' ? 'bq-card--active' : ''}`} style={{ padding: 18, cursor: 'pointer', border: method === 'pickup' ? '1px solid var(--bq-lime)' : '1px solid var(--bq-border-soft)' }}>
            <input type="radio" checked={method === 'pickup'} onChange={() => setMethod('pickup')} style={{ marginRight: 10 }} />
            <strong>In-person collection</strong>
            <div className="bq-hint">Collect from the seller's authorized location and pay cash on handover.</div>
          </label>
        )}
        {methods.includes('delivery') && (
          <label className={`bq-card ${method === 'delivery' ? 'bq-card--active' : ''}`} style={{ padding: 18, cursor: 'pointer', border: method === 'delivery' ? '1px solid var(--bq-lime)' : '1px solid var(--bq-border-soft)' }}>
            <input type="radio" checked={method === 'delivery'} onChange={() => setMethod('delivery')} style={{ marginRight: 10 }} />
            <strong>Seller-arranged delivery</strong>
            <div className="bq-hint">Seller delivers to your address — cash on delivery{order.deliveryFee ? ` · fee ${fmtPrice(order.deliveryFee)}` : ' · free delivery'}{order.estimatedDeliveryDays ? ` · ~${order.estimatedDeliveryDays} days` : ''}.</div>
          </label>
        )}
      </div>

      {method === 'delivery' && (
        <div style={{ display: 'grid', gap: 14, marginBottom: 20 }}>
          <div className="bq-field"><label className="bq-label">Recipient name</label><input className="bq-input" value={form.recipientName} onChange={(e) => set('recipientName', e.target.value)} /></div>
          <div className="bq-field"><label className="bq-label">Phone *</label><input className="bq-input" value={form.recipientPhone} onChange={(e) => set('recipientPhone', e.target.value)} placeholder="+1 555 000 0000" /></div>
          <div className="bq-field"><label className="bq-label">Address line 1 *</label><input className="bq-input" value={form.line1} onChange={(e) => set('line1', e.target.value)} /></div>
          <div className="bq-field"><label className="bq-label">Address line 2</label><input className="bq-input" value={form.line2} onChange={(e) => set('line2', e.target.value)} /></div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 12 }}>
            <div className="bq-field"><label className="bq-label">City *</label><input className="bq-input" value={form.city} onChange={(e) => set('city', e.target.value)} /></div>
            <div className="bq-field"><label className="bq-label">State/Region *</label><input className="bq-input" value={form.region} onChange={(e) => set('region', e.target.value)} /></div>
            <div className="bq-field"><label className="bq-label">Postal code *</label><input className="bq-input" value={form.postalCode} onChange={(e) => set('postalCode', e.target.value)} /></div>
          </div>
          <div className="bq-field"><label className="bq-label">Delivery instructions</label><input className="bq-input" value={form.deliveryInstructions} onChange={(e) => set('deliveryInstructions', e.target.value)} placeholder="Gate code, leave with concierge…" /></div>
        </div>
      )}

      {method === 'pickup' && order.pickupAddress && (
        <div className="bq-card" style={{ padding: 16, marginBottom: 20, background: 'var(--bq-surface-2)' }}>
          <div className="bq-hint" style={{ marginBottom: 4 }}>Collection location</div>
          <div style={{ fontWeight: 700 }}>{order.pickupAddress}</div>
          {order.pickupInstructions && <div className="bq-hint" style={{ marginTop: 6 }}>{order.pickupInstructions}</div>}
        </div>
      )}

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 16, flexWrap: 'wrap' }}>
        <div>
          <div className="bq-hint">Winning bid {fmtPrice(order.winningAmount)}</div>
          {method === 'delivery' && <div className="bq-hint">+ delivery {fmtPrice(order.deliveryFee || 0)}</div>}
          <div style={{ fontFamily: 'var(--bq-mono)', fontWeight: 700, fontSize: '1.4rem' }}>Total due: {fmtPrice(total)}</div>
        </div>
        <Btn variant="primary" onClick={confirm} disabled={busy}>{busy ? 'Confirming…' : 'Confirm order & get invoice'}</Btn>
      </div>
    </div>
  );
}

// Seller cancellation request form / buyer response / request display.
function CancellationPanel({ order, user, onChanged }) {
  const [busy, setBusy] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [reasonCode, setReasonCode] = useState('item_unavailable');
  const [explanation, setExplanation] = useState('');
  const [evidence, setEvidence] = useState('');
  const [response, setResponse] = useState('reject');
  const [note, setNote] = useState('');

  const req = order.cancellationRequest;
  const isSeller = user?.id === order.sellerId;
  const isBuyer = user?.id === order.buyerId;
  const pendingForBuyer = order.status === 'cancellation_requested' && req?.status === 'pending' && isBuyer;
  const pendingForSeller = order.status === 'cancellation_requested' && req?.status === 'pending' && isSeller;
  const canRequest = isSeller && CANCELLABLE.includes(order.status) && !pendingForSeller && req?.status !== 'pending';

  const post = async (path, body, okMsg) => {
    setBusy(true);
    try {
      await api.post(path, body);
      toast(okMsg);
      onChanged?.();
    } catch (e) {
      toast(e.message || 'Request failed', 'error');
    } finally {
      setBusy(false);
    }
  };

  if (!req && !canRequest && !pendingForBuyer) return null;

  return (
    <div className="bq-card" style={{ padding: 24, marginBottom: 24, borderColor: 'var(--bq-warning)' }}>
      <h3 style={{ marginBottom: 10 }}>Cancellation request</h3>
      {req && (
        <div style={{ marginBottom: 14 }}>
          <div className="bq-hint" style={{ marginBottom: 4 }}>
            Seller requested cancellation — reason: <strong>{(REASON_CODES.find(([c]) => c === req.reasonCode) || [])[1] || req.reasonCode}</strong>
            {' · '}status: <strong>{req.status.replace(/_/g, ' ')}</strong>
          </div>
          <p style={{ fontSize: '0.9rem', margin: '6px 0' }}>{req.explanation}</p>
          {req.evidence && <p className="bq-hint">Evidence: {typeof req.evidence === 'string' ? req.evidence : JSON.stringify(req.evidence)}</p>}
          {req.buyerResponse && <p className="bq-hint">Buyer responded: {req.buyerResponse}{req.buyerNote ? ` — ${req.buyerNote}` : ''}</p>}
          {req.decisionReason && <p className="bq-hint">Admin decision ({req.decisionReason}): {req.decisionNote || '—'}</p>}
        </div>
      )}

      {pendingForBuyer && (
        <div style={{ display: 'grid', gap: 12 }}>
          <p className="bq-hint">The seller has asked to cancel this order. Accepting does not erase the order or invoice — an admin makes the final decision.</p>
          <div className="bq-field">
            <label className="bq-label">Your response</label>
            <select className="bq-select" value={response} onChange={(e) => setResponse(e.target.value)}>
              <option value="reject">Reject — keep the order, request admin review</option>
              <option value="accept">Accept cancellation</option>
            </select>
          </div>
          <div className="bq-field"><input className="bq-input" placeholder="Note for the admin (optional)" value={note} onChange={(e) => setNote(e.target.value)} /></div>
          <div>
            <Btn variant="primary" size="sm" disabled={busy} onClick={() => post(`/orders/${order.id}/cancellation-response`, { response, note }, 'Response recorded')}>
              Submit response
            </Btn>
          </div>
        </div>
      )}

      {pendingForSeller && (
        <Btn variant="ghost" size="sm" disabled={busy} onClick={() => post(`/orders/${order.id}/cancellation-request/withdraw`, {}, 'Request withdrawn')}>
          Withdraw request
        </Btn>
      )}

      {canRequest && !showForm && (
        <Btn variant="ghost" size="sm" onClick={() => setShowForm(true)}>Request cancellation</Btn>
      )}
      {canRequest && showForm && (
        <div style={{ display: 'grid', gap: 12 }}>
          <div className="bq-field">
            <label className="bq-label">Reason</label>
            <select className="bq-select" value={reasonCode} onChange={(e) => setReasonCode(e.target.value)}>
              {REASON_CODES.map(([c, l]) => <option key={c} value={c}>{l}</option>)}
            </select>
          </div>
          <div className="bq-field"><input className="bq-input" placeholder="Explanation (required, 10+ chars)" value={explanation} onChange={(e) => setExplanation(e.target.value)} /></div>
          <div className="bq-field"><input className="bq-input" placeholder="Evidence references (optional — links, photo IDs)" value={evidence} onChange={(e) => setEvidence(e.target.value)} /></div>
          <div style={{ display: 'flex', gap: 10 }}>
            <Btn variant="primary" size="sm" disabled={busy || explanation.trim().length < 10}
              onClick={() => post(`/orders/${order.id}/cancellation-request`, {
                reasonCode, explanation,
                evidence: evidence.trim() ? evidence.trim().split('\n').filter(Boolean) : undefined
              }, 'Cancellation request submitted for review')}>
              Submit request
            </Btn>
            <Btn variant="ghost" size="sm" onClick={() => setShowForm(false)}>Cancel</Btn>
          </div>
          <p className="bq-hint">This does not cancel the order — the buyer is notified and an admin decides.</p>
        </div>
      )}
    </div>
  );
}

function ActionPanel({ order, user, onChanged }) {
  const [busy, setBusy] = useState(false);
  const [courier, setCourier] = useState('');
  const [tracking, setTracking] = useState('');
  const [disputeReason, setDisputeReason] = useState('');
  const [showDispute, setShowDispute] = useState(false);
  const [resolution, setResolution] = useState('completed');
  const [resNote, setResNote] = useState('');
  const [cancelDecision, setCancelDecision] = useState('reject');
  const [cancelReason, setCancelReason] = useState('');
  const [infoTarget, setInfoTarget] = useState('buyer');
  const [infoNote, setInfoNote] = useState('');
  const [refundForm, setRefundForm] = useState({ reportedBy: 'both', verified: false, note: '' });
  const [showAdminTools, setShowAdminTools] = useState(false);
  const [disputeReply, setDisputeReply] = useState('');

  const act = async (action, extra = {}) => {
    setBusy(true);
    try {
      const adminOnly = ['admin_request_info', 'admin_clear_flag', 'admin_escalate',
        'admin_exception', 'admin_record_refund', 'resolve_dispute'].includes(action);
      const path = adminOnly && isAdmin
        ? `/admin/orders/${order.id}/actions`
        : `/orders/${order.id}/actions`;
      await api.post(path, { action, ...extra });
      toast('Order updated');
      onChanged?.();
    } catch (e) {
      toast(e.message || 'Action failed', 'error');
    } finally {
      setBusy(false);
    }
  };

  const isBuyer = user?.id === order.buyerId;
  const isSeller = user?.id === order.sellerId;
  const isAdmin = !!user?.isAdmin;
  const st = order.status;
  const terminal = ['completed', 'cancelled', 'expired'].includes(st);
  const btn = (label, action, extra, variant = 'primary') => (
    <Btn key={action} variant={variant} size="sm" disabled={busy} onClick={() => act(action, extra)} style={{ marginRight: 8, marginBottom: 8 }}>{label}</Btn>
  );

  if (terminal && st !== 'disputed') return null;

  return (
    <div className="bq-card" style={{ padding: 24, marginBottom: 24 }}>
      <h3 style={{ marginBottom: 14 }}>Actions</h3>
      {st === 'disputed' && isAdmin && (
        <div style={{ display: 'grid', gap: 12 }}>
          <div className="bq-field">
            <label className="bq-label">Resolution</label>
            <select className="bq-select" value={resolution} onChange={(e) => setResolution(e.target.value)}>
              <option value="completed">Mark completed</option>
              <option value="cancelled">Cancel order</option>
            </select>
          </div>
          <div className="bq-field"><label className="bq-label">Note (required for audit)</label><input className="bq-input" value={resNote} onChange={(e) => setResNote(e.target.value)} /></div>
          <div><Btn variant="primary" size="sm" disabled={busy || !resNote.trim()} onClick={() => act('resolve_dispute', { resolution, note: resNote })}>Resolve dispute</Btn></div>
        </div>
      )}
      {st === 'disputed' && !isAdmin && (isBuyer || isSeller) && (
        <div style={{ display: 'grid', gap: 10 }}>
          <input className="bq-input" placeholder="Add information for the dispute record…" value={disputeReply} onChange={(e) => setDisputeReply(e.target.value)} />
          <div><Btn variant="ghost" size="sm" disabled={busy || !disputeReply.trim()} onClick={() => act('respond_dispute', { note: disputeReply })}>Add response</Btn></div>
        </div>
      )}
      {st === 'disputed' && !isAdmin && !isBuyer && !isSeller && <p className="bq-hint">This order is under review. BidQuantum support will resolve the dispute.</p>}

      {isAdmin && st === 'cancellation_requested' && (
        <div style={{ display: 'grid', gap: 12, marginBottom: 14 }}>
          <strong>Cancellation request awaiting decision</strong>
          {order.cancellationRequest && (
            <p className="bq-hint">
              {order.cancellationRequest.reasonCode} — {order.cancellationRequest.explanation}
              {order.cancellationRequest.buyerResponse ? ` · buyer ${order.cancellationRequest.buyerResponse}` : ' · awaiting buyer response'}
            </p>
          )}
          <div className="bq-field">
            <label className="bq-label">Decision</label>
            <select className="bq-select" value={cancelDecision} onChange={(e) => setCancelDecision(e.target.value)}>
              <option value="reject">Reject — order proceeds</option>
              <option value="approve">Approve — cancel order</option>
              <option value="request_info">Request more information</option>
              <option value="escalate">Escalate to dispute</option>
            </select>
          </div>
          <div className="bq-field"><label className="bq-label">Reason (required)</label><input className="bq-input" value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} /></div>
          <div>
            <Btn variant="primary" size="sm" disabled={busy || !cancelReason.trim()}
              onClick={async () => {
                setBusy(true);
                try {
                  await api.post(`/admin/orders/${order.id}/cancellation-decision`, { decision: cancelDecision, reason: cancelReason });
                  toast('Decision recorded'); onChanged?.();
                } catch (e) { toast(e.message || 'Decision failed', 'error'); }
                finally { setBusy(false); }
              }}>
              Record decision
            </Btn>
          </div>
        </div>
      )}

      {isAdmin && !terminal && (
        <div style={{ borderTop: '1px solid var(--bq-border-soft)', paddingTop: 14, marginTop: 4 }}>
          {!showAdminTools ? (
            <Btn variant="ghost" size="sm" onClick={() => setShowAdminTools(true)}>Admin tools</Btn>
          ) : (
            <div style={{ display: 'grid', gap: 14 }}>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <Btn variant="ghost" size="sm" disabled={busy} onClick={() => act('admin_escalate', { note: window.prompt('Escalation note (required):') || '' })}>Escalate</Btn>
                <Btn variant="ghost" size="sm" disabled={busy} onClick={() => act('admin_clear_flag', { note: 'flag cleared by admin' })}>Clear flag</Btn>
                <Btn variant="ghost" size="sm" disabled={busy} onClick={() => act('admin_exception', { note: window.prompt('Exception reason (required):') || '' })}>Log exception</Btn>
              </div>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <select className="bq-select" style={{ maxWidth: 140 }} value={infoTarget} onChange={(e) => setInfoTarget(e.target.value)}>
                  <option value="buyer">Ask buyer</option>
                  <option value="seller">Ask seller</option>
                </select>
                <input className="bq-input" style={{ flex: 1, minWidth: 200 }} placeholder="What information is needed?" value={infoNote} onChange={(e) => setInfoNote(e.target.value)} />
                <Btn variant="ghost" size="sm" disabled={busy || !infoNote.trim()} onClick={() => act('admin_request_info', { target: infoTarget, note: infoNote })}>Request info</Btn>
              </div>
              {['cash_received', 'cash_under_review'].includes(order.paymentStatus) && (
                <div style={{ display: 'grid', gap: 8 }}>
                  <strong style={{ fontSize: '0.85rem' }}>Record offline refund (BidQuantum never moves money)</strong>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                    <select className="bq-select" style={{ maxWidth: 140 }} value={refundForm.reportedBy} onChange={(e) => setRefundForm({ ...refundForm, reportedBy: e.target.value })}>
                      <option value="both">Reported by both</option>
                      <option value="buyer">Reported by buyer</option>
                      <option value="seller">Reported by seller</option>
                    </select>
                    <label style={{ fontSize: '0.82rem', display: 'flex', gap: 6, alignItems: 'center' }}>
                      <input type="checkbox" checked={refundForm.verified} onChange={(e) => setRefundForm({ ...refundForm, verified: e.target.checked })} /> verified
                    </label>
                    <input className="bq-input" style={{ flex: 1, minWidth: 180 }} placeholder="Refund note (required)" value={refundForm.note} onChange={(e) => setRefundForm({ ...refundForm, note: e.target.value })} />
                    <Btn variant="ghost" size="sm" disabled={busy || !refundForm.note.trim()}
                      onClick={() => act('admin_record_refund', refundForm)}>Record refund</Btn>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {isSeller && !terminal && st !== 'disputed' && (
        <div>
          {st === 'confirmed' && order.fulfillmentMethod === 'pickup' && btn('Mark ready for collection', 'mark_ready')}
          {st === 'ready_for_collection' && order.fulfillmentMethod === 'pickup' &&
            btn('Confirm handover & cash received', 'complete_handover', { cashCollectedBy: 'seller' })}
          {st === 'confirmed' && order.fulfillmentMethod === 'delivery' && (
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 8 }}>
              <input className="bq-input" style={{ maxWidth: 180 }} placeholder="Courier (optional)" value={courier} onChange={(e) => setCourier(e.target.value)} />
              <input className="bq-input" style={{ maxWidth: 180 }} placeholder="Tracking ref (optional)" value={tracking} onChange={(e) => setTracking(e.target.value)} />
              {btn('Dispatch order', 'dispatch', { courierName: courier, trackingRef: tracking })}
            </div>
          )}
          {st === 'dispatched' && btn('Mark out for delivery', 'mark_out_for_delivery', {}, 'ghost')}
          {(st === 'dispatched' || st === 'out_for_delivery') && (
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {btn('Delivered — buyer paid seller cash', 'confirm_delivery', { cashCollectedBy: 'seller' })}
              {btn('Delivered — courier collected cash', 'confirm_delivery', { cashCollectedBy: 'courier' }, 'ghost')}
            </div>
          )}
          {order.paymentStatus === 'cash_under_review' &&
            btn('Confirm courier remitted cash', 'confirm_courier_settlement', {}, 'ghost')}
        </div>
      )}

      {isBuyer && !terminal && st !== 'disputed' && (
        <div>
          {st === 'awaiting_buyer_confirmation' && order.paymentStatus === 'cash_received' &&
            btn('Confirm item received', 'confirm_receipt')}
          {st === 'awaiting_buyer_confirmation' && order.paymentStatus !== 'cash_received' &&
            <p className="bq-hint">Waiting for the seller to confirm cash receipt before you can confirm delivery.</p>}
          {(st === 'awaiting_fulfillment' || st === 'confirmed') &&
            btn('Cancel order', 'cancel_order', { reason: 'cancelled_by_buyer' }, 'ghost')}
          {!showDispute ? (
            <Btn variant="ghost" size="sm" onClick={() => setShowDispute(true)}>Report a problem</Btn>
          ) : (
            <div style={{ display: 'grid', gap: 10, marginTop: 10 }}>
              <input className="bq-input" placeholder="Describe the problem…" value={disputeReason} onChange={(e) => setDisputeReason(e.target.value)} />
              <div>
                <Btn variant="primary" size="sm" disabled={busy || !disputeReason.trim()} onClick={() => act('raise_dispute', { reason: disputeReason })}>Raise dispute</Btn>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default function OrderDetail({ user }) {
  const { orderId } = useParams();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const [order, setOrder] = useState(null);
  const [invoice, setInvoice] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      if (orderId === 'new') {
        const itemId = params.get('item');
        if (!itemId) { setError('Missing item'); setLoading(false); return; }
        const res = await api.post('/orders', { itemId });
        navigate(`/order/${res.data.order.id}`, { replace: true });
        return;
      }
      const [oRes, iRes] = await Promise.allSettled([
        api.get(`/orders/${orderId}`),
        api.get(`/orders/${orderId}/invoice`)
      ]);
      if (oRes.status === 'rejected') throw oRes.reason;
      setOrder(oRes.value.data);
      if (iRes.status === 'fulfilled') setInvoice(iRes.value.data);
      setError('');
    } catch (e) {
      setError(e.message || 'Order not found');
    } finally {
      setLoading(false);
    }
  }, [orderId, params, navigate]);

  useEffect(() => { load(); }, [load]);

  // Realtime: private user channel carries order.* events for this user.
  useEffect(() => {
    if (!user?.id || orderId === 'new') return undefined;
    const offUser = onUserEvent(user.id, () => load());
    const offReconnect = onRealtimeReconnect(load);
    return () => { offUser(); offReconnect(); };
  }, [user, orderId, load]);

  if (loading) return <div className="bq-page"><div className="bq-page__main"><div className="bq-container" style={{ paddingTop: 60 }}><div className="bq-skeleton" style={{ height: 320, borderRadius: 20 }} /></div></div></div>;
  if (error || !order) {
    return (
      <div className="bq-page"><div className="bq-page__main"><div className="bq-container">
        <EmptyState title="Order not found">{error || 'This order may not exist or you may not have access.'}</EmptyState>
        <div style={{ textAlign: 'center' }}><Link to="/dashboard" className="bq-btn bq-btn--primary">Back to dashboard</Link></div>
      </div></div></div>
    );
  }

  const isBuyer = user?.id === order.buyerId;

  return (
    <div className="bq-page">
      <div className="bq-page__main">
        <div className="bq-container" style={{ maxWidth: 960 }}>
          <Link to={isBuyer ? '/dashboard' : '/sellerDashboard'} className="bq-btn bq-btn--ghost bq-btn--sm" style={{ marginBottom: 20 }}>
            <BsBoxArrowLeft /> Back
          </Link>

          <div className="bq-page-head">
            <div className="bq-eyebrow">Order {order.orderNumber} · ref {order.orderRef?.slice(0, 10)}</div>
            <h1 style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
              {order.itemTitle || 'Order'}
              <Badge tone={statusTone(order.status)}>{STATUS_LABEL[order.status] || order.status}</Badge>
              <Badge tone={payTone(order.paymentStatus)}>{PAY_LABEL[order.paymentStatus] || order.paymentStatus}</Badge>
            </h1>
            <p className="bq-lede">
              {order.fulfillmentMethod === 'pickup' ? 'In-person collection' : order.fulfillmentMethod === 'delivery' ? 'Seller-arranged delivery' : 'Fulfillment not yet selected'}
              {order.sellerName ? ` · Seller: ${order.sellerName}` : ''}
            </p>
          </div>

          {order.status === 'awaiting_fulfillment' && isBuyer && (
            <FulfillmentPicker order={order} onDone={load} />
          )}

          <CancellationPanel order={order} user={user} onChanged={load} />

          <ActionPanel order={order} user={user} onChanged={load} />

          <div className="bq-grid" style={{ gridTemplateColumns: '1.4fr 1fr', gap: 24 }}>
            <div>
              {order.itemImage && (
                <div className="bq-card" style={{ padding: 0, overflow: 'hidden', marginBottom: 20 }}>
                  <img src={order.itemImage} alt={order.itemTitle} style={{ width: '100%', maxHeight: 320, objectFit: 'cover' }} />
                </div>
              )}

              {invoice && (
                <div className="bq-card" style={{ padding: 26, marginBottom: 20 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14, flexWrap: 'wrap', gap: 10 }}>
                    <h3>Invoice {invoice.invoiceNumber}</h3>
                    <Btn variant="ghost" size="sm" onClick={() => printInvoice(invoice, order)}><BsPrinter /> Print / PDF</Btn>
                  </div>
                  <dl className="bq-kv">
                    <dt>Winning bid</dt><dd className="bq-mono">{fmtPrice(order.winningAmount)}</dd>
                    {order.fulfillmentMethod === 'delivery' && <><dt>Delivery fee</dt><dd className="bq-mono">{fmtPrice(order.deliveryFee)}</dd></>}
                    <dt>Total due (cash)</dt><dd className="bq-mono" style={{ fontWeight: 700 }}>{fmtPrice(order.totalAmount)}</dd>
                    <dt>Payment</dt><dd>CASH — pay the seller directly{order.paymentStatus === 'cash_received' ? ' (received)' : order.paymentStatus === 'cash_under_review' ? ' (courier settlement pending)' : ' (pending)'}</dd>
                    {order.fulfillmentMethod === 'pickup' && order.pickupAddress && <><dt>Collection</dt><dd>{order.pickupAddress}{order.pickupInstructions ? ` — ${order.pickupInstructions}` : ''}</dd></>}
                    {order.fulfillmentMethod === 'delivery' && order.deliveryAddress && (
                      <><dt>Deliver to</dt><dd>{[order.deliveryAddress.line1, order.deliveryAddress.line2, order.deliveryAddress.city, order.deliveryAddress.region, order.deliveryAddress.postalCode, order.deliveryAddress.country].filter(Boolean).join(', ')}{order.recipientName ? ` · ${order.recipientName}` : ''}</dd></>
                    )}
                    {order.courierName && <><dt>Courier</dt><dd>{order.courierName}{order.trackingRef ? ` · ref ${order.trackingRef}` : ''}</dd></>}
                  </dl>
                  <p className="bq-hint" style={{ marginTop: 12 }}>An invoice is not proof of payment — cash is confirmed only when the seller records receipt.</p>
                </div>
              )}

              <div className="bq-card" style={{ padding: 26 }}>
                <h3 style={{ marginBottom: 16 }}>Order timeline</h3>
                <div className="bq-bidhistory">
                  {(order.events || []).length === 0 && <p className="bq-hint">No events yet.</p>}
                  {(order.events || []).map((e, i) => (
                    <div key={i} className="bq-bidrow">
                      <div className="bq-bidrow__user">
                        <span className="bq-strong" style={{ fontWeight: 700 }}>{EVENT_LABEL[e.event_type] || e.event_type.replace(/[._]/g, ' ')}</span>
                        {e.note && <div className="bq-bidrow__time">{e.note}</div>}
                      </div>
                      <div className="bq-bidrow__time">{fmtDateTime(e.created_at || e.createdAt)}</div>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            <div>
              <div className="bq-card" style={{ padding: 26, marginBottom: 20 }}>
                <h3 style={{ marginBottom: 14 }}>Summary</h3>
                <dl className="bq-kv">
                  <dt>Order</dt><dd className="bq-mono">{order.orderNumber}</dd>
                  <dt>Reference</dt><dd className="bq-mono" style={{ fontSize: '0.8rem' }}>{order.orderRef}</dd>
                  <dt>Winning bid</dt><dd className="bq-mono">{fmtPrice(order.winningAmount)}</dd>
                  {order.fulfillmentMethod === 'delivery' && <><dt>Delivery fee</dt><dd className="bq-mono">{fmtPrice(order.deliveryFee)}</dd></>}
                  <dt>Total due</dt><dd className="bq-mono" style={{ fontWeight: 700 }}>{fmtPrice(order.totalAmount)}</dd>
                  <dt>Fulfillment</dt><dd>{order.fulfillmentMethod === 'pickup' ? 'In-person collection' : order.fulfillmentMethod === 'delivery' ? 'Seller-arranged delivery' : '—'}</dd>
                  <dt>Created</dt><dd>{fmtDateTime(order.createdAt)}</dd>
                </dl>
                <div style={{ display: 'grid', gap: 8, marginTop: 14 }}>
                  <Deadline at={order.status === 'awaiting_fulfillment' ? order.expiresAt : null} label="Select fulfillment by" />
                  <Deadline at={order.fulfillmentMethod === 'pickup' && ['confirmed', 'ready_for_collection'].includes(order.status) ? order.collectionDeadlineAt : null} label="Collect by" />
                  <Deadline at={order.fulfillmentMethod === 'delivery' && order.status === 'confirmed' ? order.dispatchDeadlineAt : null} label="Dispatch by" />
                  <Deadline at={order.status === 'awaiting_buyer_confirmation' ? order.deliveryConfirmDeadlineAt : null} label="Confirm receipt by" />
                </div>
                {order.adminFlag && order.adminFlag !== 'cleared' && (
                  <p className="bq-hint" style={{ marginTop: 12, color: 'var(--bq-warning)' }}>
                    ⚠ Flagged for review: {order.adminFlag.replace(/_/g, ' ')}
                  </p>
                )}
              </div>
              {order.disputeReason && (
                <div className="bq-card" style={{ padding: 22, borderColor: 'var(--bq-error, #e5484d)' }}>
                  <h4 style={{ marginBottom: 8 }}>Dispute</h4>
                  <p style={{ fontSize: '0.9rem' }}>{order.disputeReason}</p>
                  {order.resolutionNote && <p className="bq-hint" style={{ marginTop: 8 }}>Resolution: {order.resolutionNote}</p>}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
