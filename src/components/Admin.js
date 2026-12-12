import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { BsCheck, BsX, BsTrash, BsBoxSeam, BsPlusLg } from 'react-icons/bs';
import api from '../lib/api';
import { Badge, Btn, EmptyState, Stat, toast } from '../components/ui';
import { fmtPrice, fmtDateTime, statusOf } from '../lib/format';
import '../pages/pages.css';

export default function Admin({ user }) {
  const [tab, setTab] = useState('overview');
  const [stats, setStats] = useState(null);
  const [items, setItems] = useState([]);
  const [pending, setPending] = useState([]);
  const [orders, setOrders] = useState([]);
  const [orderFilter, setOrderFilter] = useState('');
  const [loading, setLoading] = useState(true);

  const load = async () => {
    setLoading(true);
    const [statsRes, itemsRes, verRes, ordRes] = await Promise.allSettled([
      api.get('/statistics'),
      api.get('/items'),
      api.get('/admin/verifications/pending'),
      api.get(`/admin/orders${orderFilter ? `?filter=${orderFilter}` : ''}`)
    ]);
    if (statsRes.status === 'fulfilled') setStats(statsRes.value.data);
    if (itemsRes.status === 'fulfilled') setItems(itemsRes.value.data || []);
    if (verRes.status === 'fulfilled') setPending(verRes.value.data || []);
    if (ordRes.status === 'fulfilled') setOrders(ordRes.value.data || []);
    setLoading(false);
  };

  useEffect(() => { if (user?.isAdmin) load(); }, [user, orderFilter]);

  if (!user) {
    return (
      <div className="bq-page"><div className="bq-page__main"><div className="bq-container" style={{ paddingTop: 80 }}>
        <h1>Admin</h1><p className="bq-lede">Sign in required.</p>
        <Link to="/signin" className="bq-btn bq-btn--primary">Sign in</Link>
      </div></div></div>
    );
  }
  if (!user.isAdmin) {
    return (
      <div className="bq-page"><div className="bq-page__main"><div className="bq-container" style={{ paddingTop: 80 }}>
        <h1>Admin</h1><p className="bq-lede">Administrator access required.</p>
      </div></div></div>
    );
  }

  const act = async (id, action) => {
    try {
      await api.post(`/admin/verifications/${id}/${action}`);
      toast(`Verification ${action}d`);
      setPending((p) => p.filter((v) => (v.id || v.verificationId) !== id));
    } catch (e) {
      toast(e.message || 'Action failed', 'error');
    }
  };

  const removeItem = async (id) => {
    if (!window.confirm('Delete this listing? This cannot be undone.')) return;
    try {
      await api.delete(`/items/${id}`);
      setItems((l) => l.filter((i) => i.id !== id));
      toast('Listing deleted');
    } catch (e) {
      toast(e.message || 'Delete failed', 'error');
    }
  };

  const ORDER_FILTERS = [
    ['', 'All'], ['awaiting_fulfillment', 'Awaiting fulfillment'],
    ['awaiting_collection', 'Awaiting collection'], ['awaiting_dispatch', 'Awaiting dispatch'],
    ['out_for_delivery', 'Out for delivery'], ['payment_pending', 'Payment pending'],
    ['cash_received', 'Cash received'], ['cancellation_requested', 'Cancellation requested'],
    ['disputed', 'Disputed'], ['flagged', 'Flagged'], ['expired', 'Expired'], ['completed', 'Completed']
  ];
  const orderStatusTone = (o) => (o.status === 'completed' ? 'success'
    : ['disputed', 'cancelled', 'expired'].includes(o.status) ? 'error'
    : o.status === 'cancellation_requested' ? 'warning' : 'live');

  const TABS = [
    ['overview', 'Overview'],
    ['orders', `Orders${orders.length ? ` (${orders.length})` : ''}`],
    ['verifications', `Verifications${pending.length ? ` (${pending.length})` : ''}`],
    ['items', 'All listings'],
    ['upload', 'Upload item']
  ];

  return (
    <div className="bq-page">
      <div className="bq-page__main">
        <div className="bq-container">
          <div className="bq-page-head">
            <div className="bq-eyebrow">Administration</div>
            <h1>Platform console</h1>
          </div>

          <div className="bq-admin-tabs">
            {TABS.map(([id, label]) => (
              <button key={id} className={`bq-chip ${tab === id ? 'is-active' : ''}`} onClick={() => setTab(id)}>{label}</button>
            ))}
          </div>

          {loading ? <p style={{ color: 'var(--bq-muted)' }}>Loading…</p> : (
            <>
              {tab === 'overview' && (
                <div style={{ display: 'grid', gap: 32 }}>
                  <div className="bq-grid bq-grid--4">
                    <Stat label="Total items" value={stats?.totalItems ?? items.length} />
                    <Stat label="Active" value={items.filter((i) => statusOf(i) === 'active').length} tone="lime" />
                    <Stat label="Sold" value={items.filter((i) => i.status === 'sold').length} tone="gold" />
                    <Stat label="Pending verifications" value={pending.length} tone={pending.length ? 'warning' : undefined} />
                  </div>
                  <div className="bq-card" style={{ padding: 30 }}>
                    <h3 style={{ marginBottom: 10 }}>Platform health</h3>
                    <p className="bq-lede" style={{ fontSize: '0.92rem' }}>
                      {items.length} listings across the marketplace. Bids are processed atomically by the database —
                      admin actions here cover verification review, listing moderation and platform stats.
                    </p>
                  </div>
                </div>
              )}

              {tab === 'orders' && (
                <div>
                  <div className="bq-chip-row" style={{ marginBottom: 18 }}>
                    {ORDER_FILTERS.map(([f, label]) => (
                      <button key={f} className={`bq-chip ${orderFilter === f ? 'is-active' : ''}`} onClick={() => setOrderFilter(f)}>{label}</button>
                    ))}
                  </div>
                  {orders.length === 0 ? (
                    <EmptyState title="No orders" icon="◈">No orders match this filter.</EmptyState>
                  ) : (
                    <div className="bq-table-wrap">
                      <table className="bq-table">
                        <thead><tr><th>Order</th><th>Item</th><th>Buyer</th><th>Seller</th><th>Amount</th><th>Fulfillment</th><th>Payment</th><th>Status</th><th>Deadline</th><th></th></tr></thead>
                        <tbody>
                          {orders.map((o) => {
                            const deadline = o.status === 'awaiting_fulfillment' ? o.expiresAt
                              : o.fulfillmentMethod === 'pickup' ? o.collectionDeadlineAt
                              : o.status === 'confirmed' ? o.dispatchDeadlineAt
                              : o.status === 'awaiting_buyer_confirmation' ? o.deliveryConfirmDeadlineAt : null;
                            return (
                              <tr key={o.id}>
                                <td className="bq-mono" style={{ fontSize: '0.78rem' }}>{o.orderNumber}</td>
                                <td><Link to={`/order/${o.id}`} className="bq-strong" style={{ fontWeight: 700, textDecoration: 'none' }}>{o.itemTitle || '—'}</Link></td>
                                <td style={{ fontSize: '0.85rem' }}>{o.buyerUsername || '—'}</td>
                                <td style={{ fontSize: '0.85rem' }}>{o.sellerName || '—'}</td>
                                <td className="bq-mono">{fmtPrice(o.totalAmount)}</td>
                                <td style={{ fontSize: '0.82rem' }}>{o.fulfillmentMethod === 'pickup' ? 'Collection' : o.fulfillmentMethod === 'delivery' ? 'Delivery' : '—'}</td>
                                <td><Badge tone={o.paymentStatus === 'cash_received' ? 'success' : o.paymentStatus === 'pending' ? 'warning' : 'info'}>{o.paymentStatus.replace(/_/g, ' ')}</Badge></td>
                                <td>
                                  <Badge tone={orderStatusTone(o)}>{o.status.replace(/_/g, ' ')}</Badge>
                                  {o.adminFlag && o.adminFlag !== 'cleared' && <Badge tone="warning" style={{ marginLeft: 6 }}>{o.adminFlag.replace(/_/g, ' ')}</Badge>}
                                </td>
                                <td style={{ fontSize: '0.78rem' }}>{deadline ? fmtDateTime(deadline) : '—'}</td>
                                <td><Link to={`/order/${o.id}`} className="bq-btn bq-btn--ghost bq-btn--sm">Review</Link></td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}

              {tab === 'verifications' && (
                pending.length === 0 ? (
                  <EmptyState title="Queue is clear" icon="✓">No pending verification requests.</EmptyState>
                ) : (
                  <div className="bq-table-wrap">
                    <table className="bq-table">
                      <thead><tr><th>User</th><th>Submitted</th><th>Status</th><th></th></tr></thead>
                      <tbody>
                        {pending.map((v) => (
                          <tr key={v.id || v.verificationId}>
                            <td className="bq-strong" style={{ fontWeight: 700 }}>{v.username || v.userId || 'Unknown'}</td>
                            <td style={{ fontSize: '0.85rem' }}>{fmtDateTime(v.createdAt || v.submittedAt)}</td>
                            <td><Badge tone="warning">{v.status || 'pending'}</Badge></td>
                            <td>
                              <div style={{ display: 'flex', gap: 8 }}>
                                <Btn size="sm" onClick={() => act(v.id || v.verificationId, 'approve')}><BsCheck /> Approve</Btn>
                                <Btn size="sm" variant="danger" onClick={() => act(v.id || v.verificationId, 'reject')}><BsX /> Reject</Btn>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )
              )}

              {tab === 'items' && (
                <div className="bq-table-wrap">
                  <table className="bq-table">
                    <thead><tr><th>Lot</th><th>Seller</th><th>Status</th><th>Current bid</th><th>Listed</th><th></th></tr></thead>
                    <tbody>
                      {[...items].sort((a, b) => new Date(b.listDate || 0) - new Date(a.listDate || 0)).map((i) => (
                        <tr key={i.id}>
                          <td>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                              {i.image && <img src={i.image} alt="" style={{ width: 52, height: 40, objectFit: 'cover', borderRadius: 8 }} />}
                              <Link to={`/auction/${i.id}`} className="bq-strong" style={{ fontWeight: 700, textDecoration: 'none' }}>{i.title}</Link>
                            </div>
                          </td>
                          <td>{i.sellerName || '—'}</td>
                          <td><Badge tone={statusOf(i) === 'sold' ? 'gold' : statusOf(i) === 'active' ? 'live' : undefined}>{statusOf(i)}</Badge></td>
                          <td className="bq-mono">{fmtPrice(i.currentBid)}</td>
                          <td style={{ fontSize: '0.82rem' }}>{fmtDateTime(i.listDate)}</td>
                          <td><button className="bq-btn bq-btn--danger bq-btn--sm" onClick={() => removeItem(i.id)}><BsTrash /> Delete</button></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {tab === 'upload' && <UploadForm onDone={() => { setTab('items'); load(); }} />}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function UploadForm({ onDone }) {
  const [f, setF] = useState({ title: '', sellerName: '', itemDetail: '', currentBid: '', listDate: '', productDetails: '', image: null });
  const [busy, setBusy] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      const fd = new FormData();
      Object.entries(f).forEach(([k, v]) => { if (v !== '' && v !== null) fd.append(k, v); });
      if (f.image) fd.append('image', f.image);
      await api.post('/items/add', fd, { headers: { 'Content-Type': 'multipart/form-data' } });
      toast('Item published');
      onDone();
    } catch (err) {
      toast(err.message || 'Upload failed', 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="bq-card" style={{ padding: '36px 40px', maxWidth: 640 }}>
      <h3 style={{ marginBottom: 24 }}>Upload item</h3>
      <div className="bq-grid bq-grid--2" style={{ gap: '0 20px' }}>
        <div className="bq-field"><label className="bq-label">Title *</label><input className="bq-input" required value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></div>
        <div className="bq-field"><label className="bq-label">Seller name</label><input className="bq-input" value={f.sellerName} onChange={(e) => setF({ ...f, sellerName: e.target.value })} /></div>
      </div>
      <div className="bq-field"><label className="bq-label">Item details *</label><textarea className="bq-textarea" required value={f.itemDetail} onChange={(e) => setF({ ...f, itemDetail: e.target.value })} /></div>
      <div className="bq-grid bq-grid--3" style={{ gap: '0 20px' }}>
        <div className="bq-field"><label className="bq-label">Current bid ($)</label><input className="bq-input" type="number" step="0.01" value={f.currentBid} onChange={(e) => setF({ ...f, currentBid: e.target.value })} /></div>
        <div className="bq-field"><label className="bq-label">List date</label><input className="bq-input" type="date" value={f.listDate} onChange={(e) => setF({ ...f, listDate: e.target.value })} /></div>
        <div className="bq-field"><label className="bq-label">Image *</label><input className="bq-input" type="file" accept="image/*" required onChange={(e) => setF({ ...f, image: e.target.files[0] })} /></div>
      </div>
      <div className="bq-field"><label className="bq-label">Product details</label><input className="bq-input" value={f.productDetails} onChange={(e) => setF({ ...f, productDetails: e.target.value })} placeholder="Category, condition, provenance…" /></div>
      <Btn type="submit" variant="primary" disabled={busy}><BsPlusLg /> {busy ? 'Uploading…' : 'Publish item'}</Btn>
    </form>
  );
}
