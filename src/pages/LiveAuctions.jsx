import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { BsLightning } from 'react-icons/bs';
import api from '../lib/api';
import { onMarketplaceEvent, onRealtimeReconnect, realtimeConfigured } from '../lib/realtime';
import { AuctionCard, Badge, EmptyState, SkeletonCard } from '../components/ui';
import { isLive, isEndingSoon, fmtPrice, timeAgo } from '../lib/format';
import './pages.css';

export default function LiveAuctions() {
  const [items, setItems] = useState([]);
  const [recentBids, setRecentBids] = useState([]);
  const [loading, setLoading] = useState(true);

  const load = async () => {
    try {
      const [itemsRes, bidsRes] = await Promise.allSettled([api.get('/items'), api.get('/bids')]);
      if (itemsRes.status === 'fulfilled') setItems(itemsRes.value.data || []);
      if (bidsRes.status === 'fulfilled') setRecentBids((bidsRes.value.data || []).slice(0, 15));
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, []);

  // Polling fallback when Ably is unavailable — the DB stays authoritative.
  useEffect(() => {
    if (realtimeConfigured()) return undefined;
    const t = setInterval(load, 20000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Live updates: refetch when the marketplace feed reports committed
  // changes, and again after a reconnect (Ably does not replay events).
  useEffect(() => {
    let debounce;
    const refresh = () => { clearTimeout(debounce); debounce = setTimeout(load, 400); };
    const offFeed = onMarketplaceEvent(refresh);
    const offReconnect = onRealtimeReconnect(refresh);
    return () => { clearTimeout(debounce); offFeed(); offReconnect(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const live = useMemo(() => items.filter(isLive), [items]);
  const endingSoon = useMemo(
    () => live.filter((i) => isEndingSoon(i, 6)).sort((a, b) => new Date(a.endTime) - new Date(b.endTime)),
    [live]
  );
  const hot = useMemo(
    () => [...live].sort((a, b) => (b.currentBid || 0) - (a.currentBid || 0)),
    [live]
  );

  return (
    <div className="bq-page">
      <div className="bq-live-hero">
        <div className="bq-container">
          <div className="bq-page-head" style={{ padding: '0 0 24px' }}>
            <div className="bq-eyebrow"><BsLightning /> Quantum Live</div>
            <h1>Live auctions</h1>
            <p className="bq-lede">
              {live.length} auction{live.length === 1 ? '' : 's'} trading right now — bids settle in real time.
            </p>
          </div>
        </div>
      </div>

      <div className="bq-container">
        <div className="bq-live-grid">
          <div>
            {endingSoon.length > 0 && (
              <section style={{ marginBottom: 48 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 20 }}>
                  <Badge live>Closing in under 6h</Badge>
                  <span style={{ color: 'var(--bq-faint)', fontSize: '0.85rem' }}>{endingSoon.length} auction{endingSoon.length === 1 ? '' : 's'}</span>
                </div>
                <div className="bq-grid bq-grid--3">
                  {endingSoon.map((item) => <AuctionCard key={item.id} item={item} />)}
                </div>
              </section>
            )}

            <section>
              <h3 style={{ marginBottom: 20 }}>All live auctions</h3>
              {loading ? (
                <div className="bq-grid bq-grid--3">{[0, 1, 2, 3, 4, 5].map((i) => <SkeletonCard key={i} />)}</div>
              ) : hot.length === 0 ? (
                <EmptyState title="Nothing live right now">New auctions appear here the moment they're listed.</EmptyState>
              ) : (
                <div className="bq-grid bq-grid--3">
                  {hot.map((item) => <AuctionCard key={item.id} item={item} />)}
                </div>
              )}
            </section>
          </div>

          {/* Activity rail */}
          <aside>
            <div className="bq-card" style={{ overflow: 'hidden', position: 'sticky', top: 'calc(var(--bq-nav-h) + 24px)' }}>
              <div style={{ padding: '18px 22px', borderBottom: '1px solid var(--bq-border-soft)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <h4>Bid tape</h4>
                <span className="bq-live-dot">Live</span>
              </div>
              <div className="bq-activity">
                {recentBids.length === 0 && <p style={{ padding: 22, color: 'var(--bq-faint)', fontSize: '0.85rem' }}>Waiting for bids…</p>}
                {recentBids.map((b, i) => (
                  <div key={b.id || i} className="bq-activity__row">
                    <span className="bq-activity__pulse" />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: '0.85rem' }}>
                        <strong style={{ color: 'var(--bq-ivory)' }}>{b.username}</strong>{' '}
                        <span style={{ color: 'var(--bq-muted)' }}>bid on</span>{' '}
                        <Link to={b.itemId ? `/auction/${b.itemId}` : '/discover'} style={{ color: 'var(--bq-lime)', fontWeight: 600, textDecoration: 'none' }}>
                          {b.itemTitle || 'an auction'}
                        </Link>
                      </div>
                      <div className="bq-bidrow__time">{timeAgo(b.bidTime)}</div>
                    </div>
                    <span className="bq-mono" style={{ fontWeight: 700, color: 'var(--bq-lime)', fontSize: '0.9rem' }}>{fmtPrice(b.bidAmount)}</span>
                  </div>
                ))}
              </div>
            </div>
          </aside>
        </div>
      </div>
    </div>
  );
}
