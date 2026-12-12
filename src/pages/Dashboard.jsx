import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { BsHeart, BsTrophy, BsLightning } from 'react-icons/bs';
import api from '../lib/api';
import { onUserEvent, onRealtimeReconnect } from '../lib/realtime';
import { AuctionCard, Badge, Countdown, EmptyState, Stat, Avatar, toast } from '../components/ui';
import { useWatchlist } from '../hooks/useWatchlist';
import { fmtPrice, fmtDateTime, isLive, statusOf, timeAgo } from '../lib/format';
import './pages.css';

const TABS = ['Overview', 'My bids', 'Watchlist', 'Won', 'Orders', 'Activity'];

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
const ORDER_TONE = (s) => (s === 'completed' ? 'success' : ['disputed', 'cancelled', 'expired'].includes(s) ? 'error' : ['awaiting_buyer_confirmation', 'cancellation_requested'].includes(s) ? 'gold' : 'live');
const ORDER_PAY = {
  pending: 'Cash pending', cash_received: 'Cash received', cash_under_review: 'Settlement pending',
  refunded: 'Refunded', failed: 'Failed', cancelled: 'Cancelled'
};

export default function Dashboard({ user }) {
  const [tab, setTab] = useState('Overview');
  const [items, setItems] = useState([]);
  const [myBids, setMyBids] = useState([]);
  const [analytics, setAnalytics] = useState(null);
  const [history, setHistory] = useState([]);
  const [orders, setOrders] = useState([]);
  const [loading, setLoading] = useState(true);
  const { ids: watchIds } = useWatchlist();

  const load = useCallback(async () => {
    if (!user) return;
    try {
      const [itemsRes, bidsRes, anRes, histRes, ordRes] = await Promise.allSettled([
        api.get('/items'),
        api.get(`/users/${user.id}/bids`),
        api.get(`/analytics/user/${user.id}`),
        api.get(`/analytics/history/${user.id}`),
        api.get('/orders/mine')
      ]);
      if (itemsRes.status === 'fulfilled') setItems(itemsRes.value.data || []);
      if (bidsRes.status === 'fulfilled') setMyBids(bidsRes.value.data || []);
      if (anRes.status === 'fulfilled') setAnalytics(anRes.value.data);
      if (histRes.status === 'fulfilled') setHistory(histRes.value.data || []);
      if (ordRes.status === 'fulfilled') setOrders(ordRes.value.data || []);
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => { load(); }, [load]);

  // Realtime: private user channel carries outbid / auction.won /
  // payment.completed notifications — toast and refresh authoritative data.
  // Also refetch after a reconnect since Ably does not replay missed events.
  useEffect(() => {
    if (!user?.id) return undefined;
    const TOASTS = {
      'auction.outbid': 'You\'ve been outbid',
      'auction.won': 'You won an auction',
      'payment.completed': 'Payment completed',
      'order.created': 'Your order was created',
      'order.updated': 'Order updated',
      'invoice.created': 'Invoice issued',
      'collection.ready': 'Item ready for collection',
      'collection.completed': 'Collection completed',
      'delivery.dispatched': 'Order dispatched',
      'delivery.updated': 'Delivery updated',
      'cash.received': 'Cash received',
      'order.disputed': 'Order disputed',
      'order.completed': 'Order completed',
      'order.cancelled': 'Order cancelled',
      'order.cancellation_requested': 'Seller requested order cancellation',
      'order.cancellation_response': 'Cancellation response recorded',
      'order.deadline_approaching': 'Order deadline approaching',
      'order.collection_expired': 'Collection deadline passed',
      'order.dispatch_overdue': 'Dispatch overdue',
      'order.admin_review_required': 'Order flagged for review',
      'order.fulfillment_expired': 'Fulfillment deadline expired',
      'order.dispute_updated': 'Dispute updated',
      'cash.refunded': 'Refund recorded'
    };
    const offUser = onUserEvent(user.id, ({ event, data }) => {
      if (TOASTS[event]) toast(TOASTS[event]);
      load();
    });
    const offReconnect = onRealtimeReconnect(load);
    return () => { offUser(); offReconnect(); };
  }, [user, load]);

  const itemMap = useMemo(() => Object.fromEntries(items.map((i) => [i.id, i])), [items]);

  const enrichedBids = useMemo(
    () => myBids
      .map((b) => ({ ...b, item: itemMap[b.itemId] }))
      .sort((a, b) => new Date(b.bidTime) - new Date(a.bidTime)),
    [myBids, itemMap]
  );

  const winningBids = useMemo(() => {
    const latest = {};
    enrichedBids.forEach((b) => { if (!latest[b.itemId]) latest[b.itemId] = b; });
    return Object.values(latest).filter((b) => {
      const it = b.item;
      return it && statusOf(it) === 'active' && (!it.endTime || new Date(it.endTime) > new Date()) &&
        Number(it.currentBid) === Number(b.bidAmount);
    });
  }, [enrichedBids]);

  const wonItems = useMemo(
    () => items.filter((i) => i.status === 'sold' && i.winnerId === user?.id),
    [items, user]
  );

  const watchItems = useMemo(
    () => watchIds.map((id) => itemMap[id]).filter(Boolean),
    [watchIds, itemMap]
  );

  const activityByDay = useMemo(() => {
    const days = {};
    enrichedBids.forEach((b) => {
      const d = new Date(b.bidTime).toISOString().slice(0, 10);
      days[d] = (days[d] || 0) + 1;
    });
    const keys = Object.keys(days).sort().slice(-14);
    const max = Math.max(1, ...keys.map((k) => days[k]));
    return keys.map((k) => ({ label: k.slice(5), count: days[k], pct: (days[k] / max) * 100 }));
  }, [enrichedBids]);

  if (!user) return <Navigate to="/signin" replace />;

  const totalSpent = wonItems.reduce((s, i) => s + (Number(i.currentBid) || 0), 0);
  const upcomingEndings = liveItemsEndingSoon(items, user, enrichedBids);

  return (
    <div className="bq-page">
      <div className="bq-page__main">
        <div className="bq-container">
          <div className="bq-dash">
            {/* Side nav */}
            <nav className="bq-dash__nav" aria-label="Dashboard">
              {TABS.map((t) => (
                <button
                  key={t}
                  className={`bq-dash__navlink ${tab === t ? 'is-active' : ''}`}
                  onClick={() => setTab(t)}
                >
                  {t}
                </button>
              ))}
              <hr className="bq-divider" style={{ margin: '12px 0' }} />
              <Link to="/profile" className="bq-dash__navlink">Profile</Link>
              <Link to="/verification" className="bq-dash__navlink">Verification</Link>
              <Link to="/payments" className="bq-dash__navlink">Payments</Link>
            </nav>

            <div className="bq-dash__content">
              <div className="bq-dash__head">
                <Avatar src={user.profilePicture || user.profilePhoto} name={user.username} size="lg" />
                <div>
                  <h1 style={{ fontSize: '1.8rem' }}>{user.username}</h1>
                  <div style={{ color: 'var(--bq-muted)', fontSize: '0.9rem' }}>{user.email}</div>
                  <div style={{ marginTop: 6 }}>
                    {user.isAdmin ? <Badge tone="gold">Admin</Badge> : user.role === 'seller' ? <Badge tone="info">Seller</Badge> : <Badge>Collector</Badge>}
                    {user.verificationStatus === 'verified' && <Badge tone="success" style={{ marginLeft: 8 }}>Verified</Badge>}
                  </div>
                </div>
              </div>

              <div className="bq-tabs" role="tablist">
                {TABS.map((t) => (
                  <button key={t} role="tab" aria-selected={tab === t} className={`bq-tab ${tab === t ? 'is-active' : ''}`} onClick={() => setTab(t)}>
                    {t}
                  </button>
                ))}
              </div>

              {loading ? (
                <div className="bq-grid bq-grid--3">{[0, 1, 2, 3].map((i) => <div key={i} className="bq-skeleton" style={{ height: 110, borderRadius: 14 }} />)}</div>
              ) : (
                <>
                  {tab === 'Overview' && (
                    <OverviewTab
                      analytics={analytics}
                      winningBids={winningBids}
                      wonItems={wonItems}
                      watchItems={watchItems}
                      myBids={enrichedBids}
                      totalSpent={totalSpent}
                      activityByDay={activityByDay}
                      upcoming={upcomingEndings}
                    />
                  )}
                  {tab === 'My bids' && <BidsTab bids={enrichedBids} />}
                  {tab === 'Watchlist' && <WatchlistTab items={watchItems} />}
                  {tab === 'Won' && <WonTab items={wonItems} user={user} />}
                  {tab === 'Orders' && <OrdersTab orders={orders} />}
                  {tab === 'Activity' && <ActivityTab history={history} bids={enrichedBids} />}
                </>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function liveItemsEndingSoon(items, user, bids) {
  const myItemIds = new Set(bids.map((b) => b.itemId));
  return items
    .filter((i) => isLive(i) && myItemIds.has(i.id) && i.endTime && new Date(i.endTime) > new Date())
    .sort((a, b) => new Date(a.endTime) - new Date(b.endTime))
    .slice(0, 4);
}

function OverviewTab({ analytics, winningBids, wonItems, watchItems, myBids, totalSpent, activityByDay, upcoming }) {
  return (
    <div style={{ display: 'grid', gap: 32 }}>
      <div className="bq-grid bq-grid--4">
        <Stat label="Active bids" value={winningBids.length} sub="Currently leading" tone="lime" />
        <Stat label="Total bids" value={analytics?.totalBids ?? myBids.length} sub="All time" />
        <Stat label="Auctions won" value={analytics?.wonBids ?? wonItems.length} tone="gold" />
        <Stat label="Win rate" value={analytics?.winRate != null ? `${Math.round(analytics.winRate * 100)}%` : '—'} sub="Of decided auctions" />
      </div>

      <div className="bq-grid" style={{ gridTemplateColumns: '1.4fr 1fr', gap: 24 }}>
        <div className="bq-card" style={{ padding: 26 }}>
          <h3 style={{ marginBottom: 6 }}>Bidding activity</h3>
          <p className="bq-hint" style={{ marginBottom: 20 }}>Your bids over the last 14 days.</p>
          {activityByDay.length === 0 ? (
            <p style={{ color: 'var(--bq-faint)', padding: '30px 0', textAlign: 'center' }}>No bid activity yet.</p>
          ) : (
            <>
              <div className="bq-chart">
                {activityByDay.map((d) => (
                  <div key={d.label} className="bq-chart__bar" style={{ height: `${Math.max(4, d.pct)}%` }} title={`${d.count} bids`} />
                ))}
              </div>
              <div className="bq-chart__labels">
                {activityByDay.map((d) => <span key={d.label}>{d.label}</span>)}
              </div>
            </>
          )}
        </div>

        <div className="bq-card" style={{ padding: 26 }}>
          <h3 style={{ marginBottom: 16 }}>Ending soon — your bids</h3>
          {upcoming.length === 0 ? (
            <p style={{ color: 'var(--bq-faint)', fontSize: '0.9rem' }}>No active auctions you're bidding on are closing soon.</p>
          ) : (
            <div style={{ display: 'grid', gap: 14 }}>
              {upcoming.map((i) => (
                <Link key={i.id} to={`/auction/${i.id}`} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, textDecoration: 'none' }}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 700, fontSize: '0.9rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{i.title}</div>
                    <div className="bq-mono" style={{ fontSize: '0.8rem', color: 'var(--bq-lime)' }}>{fmtPrice(i.currentBid)}</div>
                  </div>
                  <Countdown endTime={i.endTime} />
                </Link>
              ))}
            </div>
          )}
        </div>
      </div>

      {winningBids.length > 0 && (
        <div>
          <h3 style={{ marginBottom: 16 }}>Leading bids</h3>
          <div className="bq-grid bq-grid--3">
            {winningBids.slice(0, 3).map((b) => <AuctionCard key={b.itemId} item={b.item} />)}
          </div>
        </div>
      )}

      <div className="bq-grid bq-grid--4">
        <Stat label="Watchlist" value={watchItems.length} sub="Saved pieces" />
        <Stat label="Won value" value={fmtPrice(totalSpent)} tone="gold" sub="Hammer prices" />
        <Stat label="Avg bid" value={analytics?.averageBidAmount != null ? fmtPrice(analytics.averageBidAmount) : '—'} />
        <Stat label="Avg win" value={analytics?.averageWinAmount != null ? fmtPrice(analytics.averageWinAmount) : '—'} />
      </div>
    </div>
  );
}

function BidsTab({ bids }) {
  if (!bids.length) return <EmptyState title="No bids yet">Place your first bid from any auction page.</EmptyState>;
  return (
    <div className="bq-card" style={{ overflow: 'hidden' }}>
      <div className="bq-bidhistory">
        {bids.map((b, i) => (
          <div key={b.id || i} className="bq-bidrow">
            <div className="bq-bidrow__user">
              {b.item?.image && <img src={b.item.image} alt="" style={{ width: 44, height: 34, objectFit: 'cover', borderRadius: 8 }} />}
              <div>
                <Link to={b.item ? `/auction/${b.item.id}` : '/discover'} style={{ color: 'var(--bq-ivory)', fontWeight: 700, textDecoration: 'none', fontSize: '0.9rem' }}>
                  {b.item?.title || 'Unknown item'}
                </Link>
                <div className="bq-bidrow__time">{fmtDateTime(b.bidTime)}</div>
              </div>
            </div>
            <div style={{ textAlign: 'right' }}>
              <div className="bq-mono" style={{ fontWeight: 700 }}>{fmtPrice(b.bidAmount)}</div>
              <Badge tone={b.item && statusOf(b.item) === 'sold' ? 'gold' : 'info'}>
                {b.item ? statusOf(b.item) : '—'}
              </Badge>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function WatchlistTab({ items }) {
  if (!items.length) return <EmptyState title="Watchlist is empty" icon="♡">Tap the heart on any auction to save it here.</EmptyState>;
  return (
    <div className="bq-grid bq-grid--3">
      {items.map((i) => <AuctionCard key={i.id} item={i} />)}
    </div>
  );
}

function WonTab({ items, user }) {
  if (!items.length) return <EmptyState title="No wins yet" icon="🏆">Won auctions will appear here.</EmptyState>;
  return (
    <div className="bq-grid bq-grid--3">
      {items.map((i) => (
        <div key={i.id} style={{ position: 'relative' }}>
          <AuctionCard item={i} />
          {user?.id === i.winnerId && i.status === 'sold' && (
            <Link to={`/order/new?item=${i.id}`} className="bq-btn bq-btn--primary bq-btn--sm" style={{ marginTop: 10, display: 'inline-block' }}>
              Complete your order
            </Link>
          )}
        </div>
      ))}
    </div>
  );
}

function OrdersTab({ orders }) {
  if (!orders.length) return <EmptyState title="No orders yet">Orders you create after winning an auction will appear here.</EmptyState>;
  return (
    <div className="bq-card" style={{ overflow: 'hidden' }}>
      <div className="bq-bidhistory">
        {orders.map((o) => (
          <Link key={o.id} to={`/order/${o.id}`} className="bq-bidrow" style={{ textDecoration: 'none', color: 'inherit' }}>
            <div className="bq-bidrow__user">
              {o.itemImage && <img src={o.itemImage} alt="" style={{ width: 44, height: 34, objectFit: 'cover', borderRadius: 8 }} />}
              <div>
                <div style={{ fontWeight: 700, fontSize: '0.9rem' }}>{o.itemTitle || 'Order'}</div>
                <div className="bq-bidrow__time">{o.orderNumber} · {fmtDateTime(o.createdAt)}</div>
              </div>
            </div>
            <div style={{ textAlign: 'right' }}>
              <div className="bq-mono" style={{ fontWeight: 700 }}>{fmtPrice(o.totalAmount || o.winningAmount)}</div>
              <Badge tone={ORDER_TONE(o.status)}>{ORDER_STATUS[o.status] || o.status}</Badge>
              <div className="bq-bidrow__time" style={{ marginTop: 2 }}>{ORDER_PAY[o.paymentStatus] || o.paymentStatus}</div>
              {o.status === 'awaiting_fulfillment' && o.expiresAt && (
                <div className="bq-bidrow__time" style={{ color: 'var(--bq-warning)' }}>Select by {fmtDateTime(o.expiresAt)}</div>
              )}
              {o.cancellationRequest?.status === 'pending' && (
                <div className="bq-bidrow__time" style={{ color: 'var(--bq-warning)' }}>Seller wants to cancel</div>
              )}
            </div>
          </Link>
        ))}
      </div>
    </div>
  );
}

function ActivityTab({ history, bids }) {
  const rows = history.length ? history : bids;
  if (!rows.length) return <EmptyState title="No activity">Your bidding activity will show up here.</EmptyState>;
  return (
    <div className="bq-card" style={{ overflow: 'hidden' }}>
      <div className="bq-bidhistory">
        {rows.slice(0, 50).map((r, i) => (
          <div key={r.id || i} className="bq-bidrow">
            <div className="bq-bidrow__user">
              <span className="bq-strong" style={{ fontWeight: 700 }}>{r.username || r.bidderUsername || 'You'}</span>
              <span style={{ color: 'var(--bq-faint)', fontSize: '0.85rem' }}>{r.action || 'placed a bid'}</span>
            </div>
            <div className="bq-bidrow__time">{timeAgo(r.bidTime || r.createdAt || r.timestamp)}</div>
          </div>
        ))}
      </div>
    </div>
  );
}
