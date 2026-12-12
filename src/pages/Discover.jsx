import React, { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { BsSearch, BsX } from 'react-icons/bs';
import api from '../lib/api';
import { AuctionCard, Btn, EmptyState, SkeletonCard } from '../components/ui';
import { categoryOf, statusOf, isLive, fmtPrice } from '../lib/format';
import './pages.css';

const SORTS = [
  { id: 'ending', label: 'Ending soonest' },
  { id: 'newest', label: 'Newest' },
  { id: 'price-asc', label: 'Price: low to high' },
  { id: 'price-desc', label: 'Price: high to low' },
  { id: 'bids', label: 'Most bids' }
];

const PAGE_SIZE = 12;

export default function Discover() {
  const [params, setParams] = useSearchParams();
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [page, setPage] = useState(1);

  const q = params.get('q') || '';
  const category = params.get('category') || '';
  const sort = params.get('sort') || 'ending';
  const maxPrice = params.get('maxPrice') || '';
  const endingSoon = params.get('endingSoon') === '1';
  const statusFilter = params.get('status') || '';
  const [localQ, setLocalQ] = useState(q);

  useEffect(() => { setLocalQ(q); }, [q]);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    (async () => {
      try {
        // Server-side search when a query is present; otherwise full list.
        const res = q.trim()
          ? await api.get('/items/search', { params: { q: q.trim() } })
          : await api.get('/items');
        if (alive) { setItems(res.data || []); setError(''); }
      } catch (e) {
        if (alive) setError(e.message || 'Failed to load auctions');
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, [q]);

  const categories = useMemo(() => {
    const set = new Set(items.map(categoryOf));
    return [...set].sort();
  }, [items]);

  const setParam = (key, value) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value); else next.delete(key);
    setParams(next, { replace: true });
    setPage(1);
  };

  const filtered = useMemo(() => {
    let list = items.filter((i) => {
      if (category && categoryOf(i) !== category) return false;
      if (statusFilter === 'live' && !isLive(i)) return false;
      if (statusFilter === 'sold' && i.status !== 'sold') return false;
      if (statusFilter === 'active' && statusOf(i) !== 'active') return false;
      if (maxPrice && (Number(i.currentBid) || Number(i.startingPrice) || 0) > Number(maxPrice)) return false;
      if (endingSoon && !(isLive(i) && i.endTime && new Date(i.endTime) - Date.now() < 24 * 3600e3)) return false;
      if (q && !(i.title || '').toLowerCase().includes(q.toLowerCase()) && !(i.itemDetail || '').toLowerCase().includes(q.toLowerCase())) return false;
      return true;
    });

    const by = {
      ending: (a, b) => (a.endTime ? new Date(a.endTime) : 9e15) - (b.endTime ? new Date(b.endTime) : 9e15),
      newest: (a, b) => new Date(b.listDate || 0) - new Date(a.listDate || 0),
      'price-asc': (a, b) => (Number(a.currentBid) || 0) - (Number(b.currentBid) || 0),
      'price-desc': (a, b) => (Number(b.currentBid) || 0) - (Number(a.currentBid) || 0),
      bids: (a, b) => (b._bidCount || 0) - (a._bidCount || 0)
    };
    return list.sort(by[sort] || by.ending);
  }, [items, category, statusFilter, maxPrice, endingSoon, q, sort]);

  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const paged = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  const activeFilters = [
    category && { k: 'category', label: category },
    statusFilter && { k: 'status', label: statusFilter },
    maxPrice && { k: 'maxPrice', label: `≤ ${fmtPrice(maxPrice)}` },
    endingSoon && { k: 'endingSoon', label: 'Ending < 24h' },
    q && { k: 'q', label: `“${q}”` }
  ].filter(Boolean);

  const clearAll = () => { setParams({}, { replace: true }); setPage(1); setLocalQ(''); };

  return (
    <div className="bq-page">
      <div className="bq-page__main">
        <div className="bq-container">
          <div className="bq-page-head">
            <div className="bq-eyebrow">Marketplace</div>
            <h1>Discover auctions</h1>
            <p className="bq-lede">Curated lots from verified sellers — every bid is binding.</p>
          </div>

          <div className="bq-discover">
            {/* Filters */}
            <aside className="bq-discover__filters" aria-label="Filters">
              <div className="bq-discover__group">
                <h4>Category</h4>
                <div className="bq-discover__checks" style={{ maxHeight: 220, overflowY: 'auto' }}>
                  {categories.map((c) => (
                    <label key={c} className="bq-check">
                      <input type="radio" name="cat" checked={category === c} onChange={() => setParam('category', c)} />
                      {c}
                    </label>
                  ))}
                  {category && <button className="bq-btn bq-btn--ghost bq-btn--sm" onClick={() => setParam('category', '')}>Clear</button>}
                </div>
              </div>
              <div className="bq-discover__group">
                <h4>Status</h4>
                <div className="bq-discover__checks">
                  {[['live', 'Live now'], ['active', 'All active'], ['sold', 'Sold']].map(([v, l]) => (
                    <label key={v} className="bq-check">
                      <input type="radio" name="st" checked={statusFilter === v} onChange={() => setParam('status', statusFilter === v ? '' : v)} />
                      {l}
                    </label>
                  ))}
                </div>
              </div>
              <div className="bq-discover__group">
                <h4>Max price</h4>
                <div className="bq-discover__checks">
                  {[500, 2000, 10000, 50000].map((v) => (
                    <label key={v} className="bq-check">
                      <input type="radio" name="mp" checked={maxPrice === String(v)} onChange={() => setParam('maxPrice', maxPrice === String(v) ? '' : String(v))} />
                      Under {fmtPrice(v)}
                    </label>
                  ))}
                </div>
              </div>
              <div className="bq-discover__group">
                <label className="bq-check">
                  <input type="checkbox" checked={endingSoon} onChange={(e) => setParam('endingSoon', e.target.checked ? '1' : '')} />
                  Ending within 24h
                </label>
              </div>
            </aside>

            {/* Results */}
            <div>
              <div className="bq-discover__bar">
                <form
                  className="bq-searchbox"
                  onSubmit={(e) => { e.preventDefault(); setParam('q', localQ); }}
                  role="search"
                >
                  <BsSearch aria-hidden />
                  <input
                    value={localQ}
                    onChange={(e) => setLocalQ(e.target.value)}
                    placeholder="Search title or description…"
                    aria-label="Search auctions"
                  />
                </form>
                <select className="bq-select" style={{ width: 'auto', minWidth: 190 }} value={sort} onChange={(e) => setParam('sort', e.target.value)} aria-label="Sort">
                  {SORTS.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
                </select>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap', marginBottom: 8 }}>
                <span className="bq-discover__results">{loading ? 'Loading…' : `${filtered.length} auction${filtered.length === 1 ? '' : 's'}`}</span>
                {activeFilters.length > 0 && (
                  <>
                    <div className="bq-activefilters">
                      {activeFilters.map((f) => (
                        <span key={f.k} className="bq-chip is-active">
                          {f.label}
                          <button onClick={() => setParam(f.k, '')} aria-label={`Remove ${f.label}`}><BsX /></button>
                        </span>
                      ))}
                    </div>
                    <button className="bq-btn bq-btn--ghost bq-btn--sm" onClick={clearAll}>Reset all</button>
                  </>
                )}
              </div>

              {error && <EmptyState title="Couldn't load auctions">{error}</EmptyState>}

              {!loading && !error && paged.length === 0 && (
                <EmptyState title="No auctions match">
                  Try clearing filters or broadening your search.
                </EmptyState>
              )}

              <div className="bq-grid bq-grid--3" style={{ marginTop: 12 }}>
                {loading
                  ? Array.from({ length: 6 }).map((_, i) => <SkeletonCard key={i} />)
                  : paged.map((item) => <AuctionCard key={item.id} item={item} />)}
              </div>

              {pageCount > 1 && (
                <div className="bq-pagination">
                  {Array.from({ length: pageCount }).map((_, i) => (
                    <Btn key={i} variant="ghost" size="sm" className={i + 1 === page ? 'is-active' : ''} onClick={() => setPage(i + 1)}>
                      {i + 1}
                    </Btn>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
