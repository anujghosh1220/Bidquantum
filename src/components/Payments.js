import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { BsCashCoin, BsCreditCard } from 'react-icons/bs';
import api from '../lib/api';
import { Badge, EmptyState, Stat } from '../components/ui';
import { fmtPrice, fmtDateTime } from '../lib/format';
import '../pages/pages.css';

const ORDER_STATUS = {
  awaiting_fulfillment: 'Awaiting fulfillment',
  confirmed: 'Confirmed',
  ready_for_collection: 'Ready for collection',
  dispatched: 'Dispatched',
  out_for_delivery: 'Out for delivery',
  awaiting_buyer_confirmation: 'Awaiting confirmation',
  completed: 'Completed',
  disputed: 'Disputed',
  cancelled: 'Cancelled',
  expired: 'Expired',
  cancellation_requested: 'Cancellation requested'
};
const ORDER_TONE = (s) => (s === 'completed' ? 'success' : ['disputed', 'cancelled', 'expired'].includes(s) ? 'error' : ['awaiting_fulfillment', 'cancellation_requested'].includes(s) ? 'gold' : 'live');
const ORDER_PAY = {
  pending: 'Cash pending', cash_received: 'Cash received', cash_under_review: 'Settlement pending',
  refunded: 'Refunded', failed: 'Failed', cancelled: 'Cancelled'
};

export default function Payments({ user }) {
  const [payments, setPayments] = useState([]);
  const [orders, setOrders] = useState([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!user) { setLoading(false); return; }
    Promise.allSettled([
      api.get(`/payments/payment-history/${user.id}`),
      api.get('/orders/mine')
    ]).then(([pRes, oRes]) => {
      if (pRes.status === 'fulfilled') setPayments(pRes.value.data || []);
      if (oRes.status === 'fulfilled') setOrders((oRes.value.data || []).filter((o) => o.buyerId === user.id));
    }).finally(() => setLoading(false));
  }, [user]);

  const totals = payments.reduce((acc, p) => {
    if (p.status === 'succeeded' || p.status === 'paid' || p.status === 'completed') acc.paid += Number(p.amount) || 0;
    if (p.status === 'pending' || p.status === 'processing') acc.pending += Number(p.amount) || 0;
    return acc;
  }, { paid: 0, pending: 0 });

  const tone = (s) => (s === 'succeeded' || s === 'paid' || s === 'completed' ? 'success' : s === 'pending' || s === 'processing' ? 'warning' : s === 'failed' || s === 'refunded' ? 'error' : undefined);

  return (
    <div className="bq-page">
      <div className="bq-page__main">
        <div className="bq-container">
          <div className="bq-page-head">
            <div className="bq-eyebrow">Payments</div>
            <h1>Orders &amp; payment history</h1>
            <p className="bq-lede">BidQuantum does not process payments — winners pay the seller directly in cash at collection or on delivery.</p>
          </div>

          {!loading && orders.length > 0 && (
            <div className="bq-grid bq-grid--4" style={{ marginBottom: 36 }}>
              <Stat label="Orders" value={orders.length} />
              <Stat label="Cash due" value={fmtPrice(orders.filter((o) => !['completed', 'cancelled', 'expired'].includes(o.status)).reduce((s, o) => s + (Number(o.totalAmount) || 0), 0))} tone="warning" />
              <Stat label="Completed" value={orders.filter((o) => o.status === 'completed').length} tone="success" />
              <Stat label="Method" value="Cash" />
            </div>
          )}

          {loading ? (
            <div className="bq-skeleton" style={{ height: 300, borderRadius: 16 }} />
          ) : orders.length === 0 && payments.length === 0 ? (
            <EmptyState title="No orders yet" icon="◈">
              Orders appear here after you win an auction and confirm a fulfillment method.
            </EmptyState>
          ) : (
            <>
              {orders.length > 0 && (
                <div className="bq-table-wrap" style={{ marginBottom: 40 }}>
                  <table className="bq-table">
                    <thead>
                      <tr><th>Order</th><th>Item</th><th>Total (cash)</th><th>Fulfillment</th><th>Payment</th><th>Status</th><th></th></tr>
                    </thead>
                    <tbody>
                      {orders.map((o) => (
                        <tr key={o.id}>
                          <td className="bq-mono" style={{ fontSize: '0.8rem' }}>{o.orderNumber}</td>
                          <td><Link to={`/order/${o.id}`} className="bq-strong" style={{ fontWeight: 700, textDecoration: 'none' }}>{o.itemTitle || 'Order'}</Link></td>
                          <td className="bq-mono bq-strong" style={{ fontWeight: 700 }}>{fmtPrice(o.totalAmount)}</td>
                          <td style={{ fontSize: '0.82rem' }}>{o.fulfillmentMethod === 'pickup' ? 'Collection' : o.fulfillmentMethod === 'delivery' ? 'Delivery' : '—'}</td>
                          <td><Badge tone={o.paymentStatus === 'cash_received' ? 'success' : o.paymentStatus === 'cash_under_review' ? 'warning' : 'info'}>{ORDER_PAY[o.paymentStatus] || o.paymentStatus}</Badge></td>
                          <td><Badge tone={ORDER_TONE(o.status)}>{ORDER_STATUS[o.status] || o.status}</Badge></td>
                          <td><Link to={`/order/${o.id}`} className="bq-btn bq-btn--ghost bq-btn--sm">View</Link></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {payments.length > 0 && (
                <section>
                  <h3 style={{ marginBottom: 14 }}>Legacy payment records</h3>
                  <p className="bq-hint" style={{ marginBottom: 16 }}>Historical records from the previous payment processor — kept for audit. New orders use cash only.</p>
                  <div className="bq-table-wrap">
                    <table className="bq-table">
                      <thead>
                        <tr><th>Item</th><th>Amount</th><th>Status</th><th>Type</th><th>Date</th></tr>
                      </thead>
                      <tbody>
                        {payments.map((p) => (
                          <tr key={p.id}>
                            <td>
                              {p.itemId
                                ? <Link to={`/auction/${p.itemId}`} className="bq-strong" style={{ fontWeight: 700, textDecoration: 'none' }}>{p.itemTitle || 'Auction item'}</Link>
                                : <span className="bq-strong">{p.itemTitle || 'Payment'}</span>}
                            </td>
                            <td className="bq-mono bq-strong" style={{ fontWeight: 700 }}>{fmtPrice(p.amount)} <span style={{ color: 'var(--bq-faint)', fontSize: '0.75rem' }}>{(p.currency || 'usd').toUpperCase()}</span></td>
                            <td><Badge tone={tone(p.status)}>{p.status || 'unknown'}</Badge></td>
                            <td style={{ fontSize: '0.82rem' }}>{p.paymentType || '—'}</td>
                            <td style={{ fontSize: '0.82rem' }}>{fmtDateTime(p.createdAt)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              )}
            </>
          )}

          <p style={{ marginTop: 28, color: 'var(--bq-faint)', fontSize: '0.82rem', display: 'flex', alignItems: 'center', gap: 8 }}>
            <BsCashCoin /> Orders are settled in cash directly with the seller. BidQuantum never holds, processes or insures funds.
            {payments.length > 0 && <span style={{ marginLeft: 12, display: 'inline-flex', alignItems: 'center', gap: 6 }}><BsCreditCard /> Legacy records above were processed by the previous payment provider.</span>}
          </p>
        </div>
      </div>
    </div>
  );
}
