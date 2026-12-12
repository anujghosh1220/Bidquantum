import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { BsPlusLg, BsBoxSeam } from 'react-icons/bs';
import api from '../lib/api';
import { onSellerEvent, onUserEvent, onRealtimeReconnect } from '../lib/realtime';
import { Badge, Btn, Countdown, EmptyState, SkeletonCard, Stat } from '../components/ui';
import { fmtPrice, fmtDateTime, statusOf, isLive, parseDetails } from '../lib/format';
import '../pages/pages.css';

export default function SellerDashboard({ user }) {
  const [products, setProducts] = useState([]);
  const [bids, setBids] = useState({});
  const [orders, setOrders] = useState([]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    if (!user) { setLoading(false); return; }
    try {
      const [itemsRes, bidsRes, ordRes] = await Promise.allSettled([api.get('/items'), api.get('/bids'), api.get('/orders/mine')]);
      const all = itemsRes.status === 'fulfilled' ? (itemsRes.value.data || []) : [];
      const allBids = bidsRes.status === 'fulfilled' ? (bidsRes.value.data || []) : [];
      const allOrders = ordRes.status === 'fulfilled' ? (ordRes.value.data || []) : [];
      setOrders(allOrders.filter((o) => o.sellerId === user.id));
      const byItem = {};
      allBids.forEach((b) => { (byItem[b.itemId] = byItem[b.itemId] || []).push(b); });
      setBids(byItem);
      setProducts(all.filter((i) =>
        (user.id && i.sellerId === user.id) ||
        (i.sellerName && user.username && i.sellerName.toLowerCase() === user.username.toLowerCase())));
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => { load(); }, [load]);

  // Realtime: order.* events arrive on the seller's private channels —
  // refresh authoritative data (and on reconnect, since events aren't replayed).
  useEffect(() => {
    if (!user?.id) return undefined;
    const offSeller = onSellerEvent(user.id, () => load());
    const offUser = onUserEvent(user.id, () => load());
    const offReconnect = onRealtimeReconnect(load);
    return () => { offSeller(); offUser(); offReconnect(); };
  }, [user, load]);

  const stats = useMemo(() => {
    const active = products.filter((p) => statusOf(p) === 'active');
    const sold = products.filter((p) => p.status === 'sold');
    const totalBids = products.reduce((s, p) => s + (bids[p.id]?.length || 0), 0);
    const revenue = sold.reduce((s, p) => s + (Number(p.currentBid) || 0), 0);
    const live = active.filter(isLive).length;
    return { active: active.length, live, sold: sold.length, totalBids, revenue, total: products.length };
  }, [products, bids]);

  const winners = useMemo(() => products.map((p) => {
    const itemBids = bids[p.id] || [];
    if (!itemBids.length) return null;
    const top = itemBids.reduce((m, b) => (b.bidAmount > (m?.bidAmount || 0) ? b : m), null);
    return top ? { item: p, winner: top.username, amount: top.bidAmount } : null;
  }).filter(Boolean), [products, bids]);

  const sorted = useMemo(() => [...products].sort((a, b) => new Date(b.listDate || 0) - new Date(a.listDate || 0)), [products]);

  return (
    <div className="bq-page">
      <div className="bq-page__main">
        <div className="bq-container">
          <div className="bq-page-head" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', gap: 20, flexWrap: 'wrap' }}>
            <div>
              <div className="bq-eyebrow">Seller command centre</div>
              <h1>Your listings</h1>
              <p className="bq-lede">{stats.total} lot{stats.total === 1 ? '' : 's'} · {stats.live} live now</p>
            </div>
            <Link to="/sell" className="bq-btn bq-btn--primary"><BsPlusLg /> New listing</Link>
          </div>

          <div className="bq-grid bq-grid--4" style={{ marginBottom: 44 }}>
            <Stat label="Active listings" value={stats.active} sub={`${stats.live} live now`} tone="lime" />
            <Stat label="Bids received" value={stats.totalBids} />
            <Stat label="Sold" value={stats.sold} tone="gold" />
            <Stat label="Revenue (sold)" value={fmtPrice(stats.revenue)} />
          </div>

          {loading ? (
            <div className="bq-grid bq-grid--3">{[0,1,2].map((i)=><SkeletonCard key={i}/>)}</div>
          ) : products.length === 0 ? (
            <EmptyState title="No listings yet" icon="◇">
              <Link to="/sell" style={{ color: 'var(--bq-lime)', fontWeight: 700 }}>Create your first auction</Link> to reach thousands of collectors.
            </EmptyState>
          ) : (
            <>
              <div className="bq-table-wrap" style={{ marginBottom: 48 }}>
                <table className="bq-table">
                  <thead>
                    <tr>
                      <th>Lot</th><th>Status</th><th>Start</th><th>Current bid</th><th>Bids</th><th>Ends</th><th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {sorted.map((p) => {
                      const n = bids[p.id]?.length || 0;
                      const st = statusOf(p);
                      return (
                        <tr key={p.id}>
                          <td>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
                              {p.image
                                ? <img src={p.image} alt="" style={{ width: 64, height: 48, objectFit: 'cover', borderRadius: 10 }} />
                                : <div style={{ width: 64, height: 48, borderRadius: 10, background: 'var(--bq-surface-2)', display: 'grid', placeItems: 'center', color: 'var(--bq-faint)' }}><BsBoxSeam /></div>}
                              <div style={{ minWidth: 0 }}>
                                <Link to={`/auction/${p.id}`} className="bq-strong" style={{ fontWeight: 700, textDecoration: 'none', display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 280 }}>{p.title}</Link>
                                <span style={{ fontSize: '0.78rem', color: 'var(--bq-faint)' }}>{parseDetails(p.productDetails).category || 'Collectible'}</span>
                              </div>
                            </div>
                          </td>
                          <td><Badge tone={st === 'sold' ? 'gold' : st === 'active' ? 'live' : st === 'cancelled' ? 'error' : undefined}>{st}</Badge></td>
                          <td className="bq-mono">{fmtPrice(p.startingPrice)}</td>
                          <td className="bq-mono bq-strong" style={{ fontWeight: 700 }}>{fmtPrice(p.currentBid)}</td>
                          <td className="bq-mono">{n}</td>
                          <td>{p.endTime ? <Countdown endTime={p.endTime} /> : <span style={{ color: 'var(--bq-faint)', fontSize: '0.82rem' }}>Open</span>}</td>
                          <td><Link to={`/auction/${p.id}`} className="bq-btn bq-btn--ghost bq-btn--sm">View</Link></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {orders.length > 0 && (
                <section style={{ marginBottom: 48 }}>
                  <h3 style={{ marginBottom: 18 }}>Orders</h3>
                  <div className="bq-table-wrap">
                    <table className="bq-table">
                      <thead><tr><th>Order</th><th>Lot</th><th>Fulfillment</th><th>Total due</th><th>Payment</th><th>Status</th><th></th></tr></thead>
                      <tbody>
                        {orders.map((o) => (
                          <tr key={o.id}>
                            <td className="bq-mono" style={{ fontSize: '0.8rem' }}>{o.orderNumber}</td>
                            <td><Link to={`/auction/${o.itemId}`} className="bq-strong" style={{ fontWeight: 700, textDecoration: 'none' }}>{o.itemTitle || '—'}</Link></td>
                            <td style={{ fontSize: '0.85rem' }}>{o.fulfillmentMethod === 'pickup' ? 'Collection' : o.fulfillmentMethod === 'delivery' ? 'Delivery' : '—'}</td>
                            <td className="bq-mono">{fmtPrice(o.totalAmount)}</td>
                            <td style={{ fontSize: '0.82rem' }}>{o.paymentStatus === 'cash_received' ? 'Cash received' : o.paymentStatus === 'cash_under_review' ? 'Settlement pending' : 'Cash pending'}</td>
                            <td><Badge tone={o.status === 'completed' ? 'success' : o.status === 'disputed' ? 'error' : o.status === 'awaiting_fulfillment' ? 'gold' : 'live'}>{o.status.replace(/_/g, ' ')}</Badge></td>
                            <td><Link to={`/order/${o.id}`} className="bq-btn bq-btn--ghost bq-btn--sm">Manage</Link></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              )}

              {winners.length > 0 && (
                <section>
                  <h3 style={{ marginBottom: 18 }}>Recent hammer results</h3>
                  <div className="bq-table-wrap">
                    <table className="bq-table">
                      <thead><tr><th>Lot</th><th>Winner</th><th>Hammer</th><th>Listed</th></tr></thead>
                      <tbody>
                        {winners.map(({ item, winner, amount }) => (
                          <tr key={item.id}>
                            <td><Link to={`/auction/${item.id}`} className="bq-strong" style={{ fontWeight: 700, textDecoration: 'none' }}>{item.title}</Link></td>
                            <td className="bq-strong">{winner}</td>
                            <td className="bq-mono">{fmtPrice(amount)}</td>
                            <td style={{ fontSize: '0.82rem' }}>{fmtDateTime(item.listDate)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
