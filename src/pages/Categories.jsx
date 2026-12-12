import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { BsArrowRight } from 'react-icons/bs';
import api from '../lib/api';
import { SkeletonCard } from '../components/ui';
import { categoryOf, isLive } from '../lib/format';
import './pages.css';

const ICONS = { 'Luxury Watches': '◷', 'Cameras': '◉', 'Art': '◈', 'Jewellery': '◆', 'Furniture': '▣', 'Collectibles': '❖', 'Music': '♫', 'Books': '❧', 'Gaming': '▸', 'Electronics': '⌁', 'Audio': '◍', 'Fashion': '▲', 'Sports': '★', 'Comics': '✦', 'Watches': '◷', 'Lighting': '◐' };

export default function Categories() {
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    api.get('/items').then((r) => setItems(r.data || [])).catch(() => {}).finally(() => setLoading(false));
  }, []);

  const cats = useMemo(() => {
    const m = {};
    items.forEach((i) => {
      const c = categoryOf(i);
      m[c] = m[c] || { name: c, total: 0, live: 0, value: 0 };
      m[c].total += 1;
      if (isLive(i)) { m[c].live += 1; m[c].value += Number(i.currentBid) || 0; }
    });
    return Object.values(m).sort((a, b) => b.total - a.total);
  }, [items]);

  return (
    <div className="bq-page">
      <div className="bq-page__main">
        <div className="bq-container">
          <div className="bq-page-head">
            <div className="bq-eyebrow">Browse</div>
            <h1>Categories</h1>
            <p className="bq-lede">Every collectible discipline under one roof.</p>
          </div>
          {loading ? (
            <div className="bq-grid bq-grid--4">{[0,1,2,3].map((i)=><SkeletonCard key={i}/>)}</div>
          ) : (
            <div className="bq-grid bq-grid--4">
              {cats.map((c, i) => (
                <Link key={c.name} to={`/discover?category=${encodeURIComponent(c.name)}`} className="bq-cat bq-reveal" style={{ transitionDelay: `${i*40}ms` }}>
                  <span className="bq-cat__icon" style={{ fontSize: '1.8rem' }}>{ICONS[c.name] || '◆'}</span>
                  <span className="bq-cat__name" style={{ fontSize: '1.1rem' }}>{c.name}</span>
                  <span className="bq-cat__count">{c.total} lots · {c.live} live</span>
                  <span style={{ marginTop: 8, display: 'inline-flex', alignItems: 'center', gap: 6, color: 'var(--bq-lime)', fontSize: '0.82rem', fontWeight: 700 }}>
                    Browse <BsArrowRight />
                  </span>
                </Link>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
