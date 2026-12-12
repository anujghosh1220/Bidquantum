import React, { useMemo } from 'react';
import { Link } from 'react-router-dom';
import api from '../lib/api';
import { useEffect, useState } from 'react';
import { AuctionCard, EmptyState, SkeletonCard } from '../components/ui';
import { useWatchlist } from '../hooks/useWatchlist';
import './pages.css';

export default function Watchlist() {
  const { ids } = useWatchlist();
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    api.get('/items')
      .then((r) => { if (alive) setItems(r.data || []); })
      .catch(() => {})
      .finally(() => alive && setLoading(false));
    return () => { alive = false; };
  }, []);

  const watched = useMemo(() => {
    const map = Object.fromEntries(items.map((i) => [i.id, i]));
    return ids.map((id) => map[id]).filter(Boolean);
  }, [ids, items]);

  return (
    <div className="bq-page">
      <div className="bq-page__main">
        <div className="bq-container">
          <div className="bq-page-head">
            <div className="bq-eyebrow">Quantum Watchlist</div>
            <h1>Your watchlist</h1>
            <p className="bq-lede">{watched.length} piece{watched.length === 1 ? '' : 's'} you're tracking.</p>
          </div>
          {loading ? (
            <div className="bq-grid bq-grid--3">{[0,1,2].map((i)=><SkeletonCard key={i}/>)}</div>
          ) : watched.length === 0 ? (
            <EmptyState title="Nothing watched yet" icon="♡">
              Browse the <Link to="/discover" style={{ color: 'var(--bq-lime)' }}>marketplace</Link> and tap the heart on anything you love.
            </EmptyState>
          ) : (
            <div className="bq-grid bq-grid--3">
              {watched.map((i) => <AuctionCard key={i.id} item={i} />)}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
