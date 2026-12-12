import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { BsHeart, BsHeartFill, BsClock } from 'react-icons/bs';
import { useCountdown } from '../hooks/useCountdown';
import { useWatchlist } from '../hooks/useWatchlist';
import { fmtPrice, categoryOf, statusOf, isLive } from '../lib/format';

/* ---------- Primitives ---------- */

export function Btn({ variant = 'primary', size, block, className = '', ...props }) {
  const cls = ['bq-btn', `bq-btn--${variant}`, size ? `bq-btn--${size}` : '', block ? 'bq-btn--block' : '', className].filter(Boolean).join(' ');
  return <button className={cls} {...props} />;
}

export function Badge({ tone, live, children }) {
  const cls = ['bq-badge', tone ? `bq-badge--${tone}` : '', live ? 'bq-badge--live' : ''].filter(Boolean).join(' ');
  return <span className={cls}>{children}</span>;
}

export function Countdown({ endTime, size }) {
  const c = useCountdown(endTime);
  if (!c) return null;
  if (c.ended) return <span className={`bq-countdown bq-countdown--${size || 'sm'} bq-countdown--ended`}>Ended</span>;
  return (
    <span className={`bq-countdown bq-countdown--${size || 'sm'}`}>
      {c.d > 0 && <><span className="bq-countdown__unit">{c.d}d</span><span className="bq-countdown__sep">·</span></>}
      <span className="bq-countdown__unit">{String(c.h).padStart(2, '0')}h</span>
      <span className="bq-countdown__sep">:</span>
      <span className="bq-countdown__unit">{String(c.m).padStart(2, '0')}m</span>
      <span className="bq-countdown__sep">:</span>
      <span className="bq-countdown__unit">{String(c.s).padStart(2, '0')}s</span>
    </span>
  );
}

export function SkeletonCard() {
  return (
    <div className="bq-auction-card" aria-hidden="true">
      <div className="bq-skeleton bq-skeleton--card" />
      <div style={{ padding: 20, display: 'grid', gap: 10 }}>
        <div className="bq-skeleton" style={{ height: 16, width: '80%' }} />
        <div className="bq-skeleton" style={{ height: 12, width: '50%' }} />
        <div className="bq-skeleton" style={{ height: 24, width: '40%' }} />
      </div>
    </div>
  );
}

export function EmptyState({ icon = '◇', title, children }) {
  return (
    <div className="bq-empty">
      <div className="bq-empty__icon">{icon}</div>
      <h3>{title}</h3>
      <p className="bq-lede" style={{ margin: '0 auto' }}>{children}</p>
    </div>
  );
}

export function Avatar({ src, name, size }) {
  const cls = ['bq-avatar', size ? `bq-avatar--${size}` : ''].filter(Boolean).join(' ');
  if (src) return <img className={cls} src={src} alt={name || 'avatar'} />;
  return <span className={cls}>{(name || '?').slice(0, 1).toUpperCase()}</span>;
}

export function Modal({ open, onClose, title, children }) {
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => e.key === 'Escape' && onClose?.();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="bq-modal-backdrop" onClick={onClose} role="dialog" aria-modal="true">
      <div className="bq-modal" onClick={(e) => e.stopPropagation()}>
        {title && <h3 style={{ marginBottom: 18 }}>{title}</h3>}
        {children}
      </div>
    </div>
  );
}

/* ---------- Toasts ---------- */

let toastPush = null;
export function ToastHost() {
  const [toasts, setToasts] = useState([]);
  useEffect(() => {
    toastPush = (msg, tone = 'success') => {
      const id = Date.now() + Math.random();
      setToasts((t) => [...t, { id, msg, tone }]);
      setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 4200);
    };
    return () => { toastPush = null; };
  }, []);
  return (
    <div className="bq-toast-wrap" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`bq-toast bq-toast--${t.tone}`}>{t.msg}</div>
      ))}
    </div>
  );
}
export const toast = (msg, tone) => toastPush?.(msg, tone);

/* ---------- Auction card ---------- */

export function AuctionCard({ item, large }) {
  const { has, toggle } = useWatchlist();
  const watched = has(item.id);
  const live = isLive(item);
  const status = statusOf(item);
  const category = categoryOf(item);
  const bidCount = item.bidCount ?? item._bidCount;

  const onWatch = (e) => {
    e.preventDefault();
    e.stopPropagation();
    toggle(item.id);
  };

  const badge = status === 'sold' ? <Badge tone="gold">Sold</Badge>
    : status === 'cancelled' ? <Badge tone="error">Cancelled</Badge>
    : status === 'closed' ? <Badge>Closed</Badge>
    : live ? <Badge live>Live</Badge>
    : <Badge>Listed</Badge>;

  return (
    <Link to={`/auction/${item.id}`} className="bq-auction-card" aria-label={item.title}>
      <div className="bq-auction-card__media">
        {item.image ? (
          <img src={item.image} alt={item.title} loading="lazy" />
        ) : (
          <div style={{ width: '100%', height: '100%', background: 'linear-gradient(135deg,#171D21,#20282D)' }} />
        )}
        <div className="bq-auction-card__badge">{badge}</div>
        <button
          className={`bq-auction-card__watch ${watched ? 'is-watched' : ''}`}
          onClick={onWatch}
          aria-label={watched ? 'Remove from watchlist' : 'Add to watchlist'}
          title={watched ? 'Watching' : 'Watch'}
        >
          {watched ? <BsHeartFill /> : <BsHeart />}
        </button>
      </div>
      <div className="bq-auction-card__body">
        <div className="bq-auction-card__meta">
          <span>{category}</span>
          {item.sellerName && <><span>·</span><span>{item.sellerName}</span></>}
        </div>
        <h3 className="bq-auction-card__title">{item.title}</h3>
        <div className="bq-auction-card__footer">
          <div>
            <div className="bq-auction-card__price-label">
              {status === 'sold' ? 'Hammer' : status === 'active' ? 'Current bid' : 'Start'}
            </div>
            <div className="bq-auction-card__price">
              {fmtPrice(item.currentBid || item.startingPrice)}
            </div>
          </div>
          <div style={{ textAlign: 'right' }}>
            {live && item.endTime ? (
              <Countdown endTime={item.endTime} />
            ) : (
              <span className="bq-countdown bq-countdown--sm" style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <BsClock /> {status === 'sold' ? 'Completed' : 'No end set'}
              </span>
            )}
            {typeof bidCount === 'number' && bidCount > 0 && (
              <div className="bq-auction-card__price-label" style={{ marginTop: 4 }}>{bidCount} bids</div>
            )}
          </div>
        </div>
      </div>
    </Link>
  );
}

export function SectionHead({ eyebrow, title, sub, action }) {
  return (
    <div style={{ display: 'flex', alignItems: 'flex-end', justifyContent: 'space-between', gap: 24, marginBottom: 40, flexWrap: 'wrap' }}>
      <div>
        {eyebrow && <div className="bq-eyebrow">{eyebrow}</div>}
        <h2>{title}</h2>
        {sub && <p className="bq-lede" style={{ marginTop: 10 }}>{sub}</p>}
      </div>
      {action}
    </div>
  );
}

export function Stat({ label, value, sub, tone }) {
  return (
    <div className="bq-stat">
      <div className="bq-stat__label">{label}</div>
      <div className={`bq-stat__value ${tone ? `bq-stat__value--${tone}` : ''}`}>{value}</div>
      {sub && <div className="bq-stat__sub">{sub}</div>}
    </div>
  );
}
