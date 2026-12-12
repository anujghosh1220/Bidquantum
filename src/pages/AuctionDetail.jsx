import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { BsHeart, BsHeartFill, BsArrowLeft } from 'react-icons/bs';
import api from '../lib/api';
import { onAuctionEvent, onRealtimeReconnect, realtimeConfigured } from '../lib/realtime';
import BidRecommendation from '../components/BidRecommendation';
import { Badge, Btn, Countdown, EmptyState, toast } from '../components/ui';
import { useWatchlist } from '../hooks/useWatchlist';
import { fmtPrice, fmtDateTime, parseDetails, categoryOf, statusOf, minNextBid, timeAgo } from '../lib/format';
import './pages.css';

function BidPanel({ item, user, bids, topBidderName, onBidPlaced }) {
  const [amount, setAmount] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [flash, setFlash] = useState(false);
  const prevBid = useRef(item.currentBid);

  const live = statusOf(item) === 'active' && (!item.endTime || new Date(item.endTime) > new Date());
  const minBid = minNextBid(item);
  const isSeller = user && item.sellerId && user.id === item.sellerId;
  const predicted = item.predictedStartingPrice || item.startingPrice;

  useEffect(() => {
    if (item.currentBid !== prevBid.current) {
      prevBid.current = item.currentBid;
      setFlash(true);
      const t = setTimeout(() => setFlash(false), 900);
      return () => clearTimeout(t);
    }
  }, [item.currentBid]);

  const submit = async (value) => {
    const amt = Math.ceil(Number(value));
    setError('');
    if (!user) { setError('Please sign in to place a bid.'); return; }
    if (isSeller) { setError('You cannot bid on your own listing.'); return; }
    if (!live) { setError('This auction is not accepting bids.'); return; }
    if (!amt || amt < minBid) { setError(`Minimum bid is ${fmtPrice(minBid)}.`); return; }
    setBusy(true);
    try {
      const res = await api.post(`/items/${item.id}/bids`, { bidAmount: amt });
      toast(`Bid of ${fmtPrice(amt)} placed`);
      setAmount('');
      onBidPlaced?.(res.data?.bid);
    } catch (e) {
      setError(e.message || 'Bid failed. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const quick = [minBid, Math.ceil(minBid * 1.05), Math.ceil(minBid * 1.1)];

  return (
    <div className="bq-bidpanel">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <span className="bq-auction-card__price-label">{statusOf(item) === 'sold' ? 'Winning bid' : 'Current bid'}</span>
        {live && <span className="bq-live-dot">Live</span>}
      </div>
      <div className={`bq-bidpanel__price ${flash ? 'bq-bidpanel__price--flash' : ''}`}>
        {fmtPrice(item.currentBid || item.startingPrice)}
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.8rem', color: 'var(--bq-faint)', fontFamily: 'var(--bq-mono)' }}>
        <span>MIN NEXT {fmtPrice(minBid)}</span>
        <span>{bids.length} BID{bids.length === 1 ? '' : 'S'}</span>
      </div>

      {item.endTime && (
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '14px 16px', background: 'var(--bq-charcoal)', borderRadius: 'var(--bq-radius-sm)', border: '1px solid var(--bq-border-soft)' }}>
          <span style={{ fontFamily: 'var(--bq-mono)', fontSize: '0.68rem', letterSpacing: '0.14em', textTransform: 'uppercase', color: 'var(--bq-faint)' }}>Time left</span>
          <Countdown endTime={item.endTime} size="lg" />
        </div>
      )}

      {statusOf(item) === 'sold' && (
        <div className="bq-badge bq-badge--gold" style={{ alignSelf: 'flex-start' }}>
          <BsTrophyIcon /> Sold{topBidderName ? ` to ${topBidderName}` : ''}
        </div>
      )}
      {statusOf(item) === 'sold' && user && item.winnerId === user.id && (
        <Link to={`/order/new?item=${item.id}`} className="bq-btn bq-btn--primary" style={{ alignSelf: 'flex-start', marginTop: 12 }}>
          Complete your order
        </Link>
      )}
      {statusOf(item) === 'cancelled' && <Badge tone="error">This auction was cancelled</Badge>}
      {statusOf(item) === 'closed' && <Badge>This auction is closed</Badge>}

      {live && !isSeller && user && (
        <>
          {predicted && <BidRecommendation user={user} itemId={item.id} currentBid={item.currentBid} predictedStartingPrice={predicted} />}
          <div className="bq-bidpanel__quick">
            {quick.map((v) => (
              <Btn key={v} variant="ghost" size="sm" onClick={() => submit(v)} disabled={busy}>
                +{fmtPrice(v - (Number(item.currentBid) || 0))}
              </Btn>
            ))}
          </div>
          <form
            onSubmit={(e) => { e.preventDefault(); submit(amount); }}
            style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
          >
            <div style={{ position: 'relative' }}>
              <span style={{ position: 'absolute', left: 16, top: '50%', transform: 'translateY(-50%)', color: 'var(--bq-faint)', fontFamily: 'var(--bq-mono)' }}>$</span>
              <input
                className="bq-input"
                style={{ paddingLeft: 34, fontFamily: 'var(--bq-mono)' }}
                type="number"
                min={minBid}
                step="1"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder={`Minimum ${fmtPrice(minBid)}`}
                aria-label="Bid amount"
              />
            </div>
            {error && <p className="bq-error-text">{error}</p>}
            <Btn type="submit" variant="primary" size="lg" disabled={busy} block>
              {busy ? 'Placing bid…' : 'Place bid'}
            </Btn>
          </form>
        </>
      )}

      {live && !user && (
        <>
          <p className="bq-hint">Sign in to place a bid on this auction.</p>
          <Link to="/signin" className="bq-btn bq-btn--primary bq-btn--block">Sign in to bid</Link>
        </>
      )}
      {live && isSeller && (
        <p className="bq-hint">This is your listing — sellers can't bid on their own auctions.</p>
      )}
    </div>
  );
}

const BsTrophyIcon = () => <svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor"><path d="M8 0a2 2 0 0 1 2 2c0 .73-.4 1.37-1 1.72V5h2.5A2.5 2.5 0 0 1 14 7.5c0 .63-.19 1.22-.52 1.72A3.5 3.5 0 0 1 15 12.5V14H1v-1.5a3.5 3.5 0 0 1 1.52-2.78A3 3 0 0 1 2 7.5 2.5 2.5 0 0 1 4.5 5H7V3.72A2 2 0 0 1 6 2a2 2 0 0 1 2-2zm0 1.5a.5.5 0 0 0-.5.5c0 .28.22.5.5.5s.5-.22.5-.5a.5.5 0 0 0-.5-.5z"/></svg>;

export default function AuctionDetail({ user }) {
  const { itemId } = useParams();
  const [item, setItem] = useState(null);
  const [bids, setBids] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const { has, toggle } = useWatchlist();
  const watched = item ? has(item.id) : false;

  const refresh = useCallback(async () => {
    try {
      const [itemRes, bidsRes] = await Promise.all([
        api.get(`/items/${itemId}`),
        api.get(`/items/${itemId}/bids`)
      ]);
      setItem(itemRes.data);
      setBids(Array.isArray(bidsRes.data) ? bidsRes.data : []);
      setError('');
    } catch (e) {
      setError(e.message || 'Failed to load auction');
    } finally {
      setLoading(false);
    }
  }, [itemId]);

  useEffect(() => { refresh(); }, [refresh]);

  // Realtime: refetch authoritative data on any committed change for this
  // item, and again after a reconnect (Ably does not replay missed events).
  useEffect(() => {
    const offAuction = onAuctionEvent(itemId, refresh);
    const offReconnect = onRealtimeReconnect(refresh);
    // Polling fallback: when Ably isn't configured, poll authoritative
    // state so the page still reflects other bidders' activity.
    const poll = realtimeConfigured() ? null : setInterval(refresh, 15000);
    return () => { offAuction(); offReconnect(); if (poll) clearInterval(poll); };
  }, [itemId, refresh]);

  if (loading) {
    return (
      <div className="bq-page"><div className="bq-page__main"><div className="bq-container" style={{ paddingTop: 60 }}>
        <div className="bq-skeleton" style={{ height: 40, width: '60%', marginBottom: 20 }} />
        <div className="bq-grid bq-grid--2" style={{ marginTop: 40 }}>
          <div className="bq-skeleton" style={{ aspectRatio: '4/3', borderRadius: 22 }} />
          <div className="bq-skeleton" style={{ height: 380, borderRadius: 22 }} />
        </div>
      </div></div></div>
    );
  }

  if (error || !item) {
    return (
      <div className="bq-page"><div className="bq-page__main"><div className="bq-container">
        <EmptyState title="Auction not found">{error || 'This listing may have been removed.'}</EmptyState>
        <div style={{ textAlign: 'center' }}><Link to="/discover" className="bq-btn bq-btn--primary">Back to marketplace</Link></div>
      </div></div></div>
    );
  }

  const details = parseDetails(item.productDetails);
  const sortedBids = [...bids].sort((a, b) => new Date(b.bidTime) - new Date(a.bidTime));
  const topBidder = sortedBids[0];
  const images = item.image ? [item.image] : [];

  return (
    <div className="bq-page">
      <div className="bq-page__main">
        <div className="bq-container">
          <Link to="/discover" className="bq-btn bq-btn--ghost bq-btn--sm" style={{ marginBottom: 24 }}>
            <BsArrowLeft /> Back to marketplace
          </Link>

          <div className="bq-auction">
            {/* Left: gallery + info */}
            <div>
              <div className="bq-gallery">
                <div className="bq-gallery__main">
                  {images.length ? <img src={images[0]} alt={item.title} /> : <div style={{ width: '100%', height: '100%', background: 'var(--bq-surface-2)' }} />}
                </div>
              </div>

              <div style={{ marginTop: 28 }}>
                <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 14 }}>
                  <Badge>{categoryOf(item)}</Badge>
                  {statusOf(item) === 'active' && <Badge live>Live</Badge>}
                  {statusOf(item) === 'sold' && <Badge tone="gold">Sold</Badge>}
                  {details.condition && <Badge tone="info">{details.condition}</Badge>}
                </div>
                <h1 className="bq-auction__title">{item.title}</h1>
                <div className="bq-auction__sub">
                  {item.sellerName && <span>Seller: <strong style={{ color: 'var(--bq-ivory)' }}>{item.sellerName}</strong></span>}
                  {details.location && <span>· {details.location}</span>}
                  <span>· Listed {fmtDateTime(item.listDate)}</span>
                </div>

                <div style={{ display: 'flex', gap: 12, margin: '20px 0' }}>
                  <button
                    className={`bq-auction-card__watch ${watched ? 'is-watched' : ''}`}
                    style={{ position: 'static', width: 'auto', height: 'auto', padding: '10px 18px', borderRadius: 999, display: 'inline-flex', gap: 8, fontSize: '0.85rem', fontWeight: 700 }}
                    onClick={() => { toggle(item.id); toast(watched ? 'Removed from watchlist' : 'Added to watchlist'); }}
                  >
                    {watched ? <BsHeartFill style={{ color: 'var(--bq-lime)' }} /> : <BsHeart />} {watched ? 'Watching' : 'Watch'}
                  </button>
                  {item.hearts > 0 && <Badge>{item.hearts} hearts</Badge>}
                </div>

                {item.itemDetail && (
                  <div className="bq-card" style={{ padding: 26, marginTop: 12 }}>
                    <h3 style={{ marginBottom: 12 }}>About this lot</h3>
                    <p className="bq-prose">{item.itemDetail}</p>
                  </div>
                )}

                <div className="bq-card" style={{ padding: 26, marginTop: 20 }}>
                  <h3 style={{ marginBottom: 16 }}>Lot details</h3>
                  <dl className="bq-kv">
                    <dt>Category</dt><dd>{categoryOf(item)}</dd>
                    {details.condition && <><dt>Condition</dt><dd>{details.condition}</dd></>}
                    {details.location && <><dt>Location</dt><dd>{details.location}</dd></>}
                    <dt>Starting price</dt><dd className="bq-mono">{fmtPrice(item.startingPrice)}</dd>
                    <dt>Listed</dt><dd>{fmtDateTime(item.listDate)}</dd>
                    {item.endTime && <><dt>Auction ends</dt><dd>{fmtDateTime(item.endTime)}</dd></>}
                    {item.sellerName && <><dt>Seller</dt><dd>{item.sellerName}</dd></>}
                  </dl>
                </div>
              </div>
            </div>

            {/* Right: sticky bid panel */}
            <div className="bq-auction__sticky">
              <BidPanel item={item} user={user} bids={bids} topBidderName={statusOf(item) === 'sold' ? topBidder?.username : null} onBidPlaced={refresh} />

              {/* Bid activity */}
              <div className="bq-card" style={{ marginTop: 20, overflow: 'hidden' }}>
                <div style={{ padding: '18px 22px', borderBottom: '1px solid var(--bq-border-soft)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <h4>Bid activity</h4>
                  {statusOf(item) === 'active' && <span className="bq-live-dot">Live</span>}
                </div>
                <div className="bq-bidhistory">
                  {sortedBids.length === 0 ? (
                    <p style={{ padding: 24, color: 'var(--bq-faint)', fontSize: '0.9rem' }}>No bids yet — be the first.</p>
                  ) : sortedBids.map((b, i) => (
                    <div key={b.id || i} className={`bq-bidrow ${user && b.userId === user.id ? 'bq-bidrow--you' : ''}`}>
                      <div className="bq-bidrow__user">
                        <span className="bq-strong" style={{ fontWeight: 700 }}>{b.username || 'Anonymous'}</span>
                        {i === 0 && statusOf(item) !== 'sold' && <Badge live>Leading</Badge>}
                        {user && b.userId === user.id && <Badge tone="info">You</Badge>}
                      </div>
                      <div style={{ textAlign: 'right' }}>
                        <div className="bq-mono" style={{ fontWeight: 700, color: i === 0 ? 'var(--bq-lime)' : 'var(--bq-ivory)' }}>{fmtPrice(b.bidAmount)}</div>
                        <div className="bq-bidrow__time">{timeAgo(b.bidTime)}</div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
