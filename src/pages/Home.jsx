import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { BsArrowRight, BsLightning, BsShieldCheck, BsTrophy } from 'react-icons/bs';
import api from '../lib/api';
import { AuctionCard, Badge, Countdown, SectionHead, SkeletonCard, EmptyState } from '../components/ui';
import { useRevealRoot } from '../hooks/useReveal';
import { categoryOf, isLive, isEndingSoon, fmtPrice, timeAgo } from '../lib/format';
import BrandIntro from '../components/brand/BrandIntro';

const HERO_IMG = '/auction-images/rolex-submariner-16610.jpg';
const CATEGORIES = [
  { name: 'Luxury Watches', icon: '◷', to: '/discover?category=Luxury%20Watches' },
  { name: 'Cameras', icon: '◉', to: '/discover?category=Cameras' },
  { name: 'Art', icon: '◈', to: '/discover?category=Art' },
  { name: 'Jewellery', icon: '◆', to: '/discover?category=Jewellery' },
  { name: 'Furniture', icon: '▣', to: '/discover?category=Furniture' },
  { name: 'Collectibles', icon: '❖', to: '/discover?category=Collectibles' },
  { name: 'Music', icon: '♫', to: '/discover?category=Music' },
  { name: 'Books', icon: '❧', to: '/discover?category=Books' },
];

function Hero({ featured, stats }) {
  return (
    <section className="bq-hero">
      <div className="bq-hero__glow" aria-hidden />
      <div className="bq-container bq-hero__inner">
        <div className="bq-hero__copy">
          <div className="bq-eyebrow">Live auction marketplace</div>
          <h1 className="bq-hero__title">
            Where <em>rarity</em> meets <em>competition</em>.
          </h1>
          <p className="bq-hero__sub">
            Discover extraordinary pieces. Compete in real time. Own something exceptional.
          </p>
          <div className="bq-hero__ctas">
            <Link to="/discover" className="bq-btn bq-btn--primary bq-btn--lg">
              Explore live auctions <BsArrowRight />
            </Link>
            <Link to="/sell" className="bq-btn bq-btn--ghost bq-btn--lg">Start selling</Link>
          </div>
          <div className="bq-hero__stats">
            <div><strong>{stats.items}</strong><span>Live listings</span></div>
            <div><strong>{stats.bids}</strong><span>Bids placed</span></div>
            <div><strong>{stats.sellers}</strong><span>Verified sellers</span></div>
          </div>
        </div>

        <div className="bq-hero__visual bq-reveal">
          {featured ? (
            <Link to={`/auction/${featured.id}`} className="bq-hero__card">
              <img src={featured.image || HERO_IMG} alt={featured.title} />
              <div className="bq-hero__cardinfo">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <Badge live>Live now</Badge>
                  {featured.endTime && <Countdown endTime={featured.endTime} />}
                </div>
                <h3>{featured.title}</h3>
                <div className="bq-hero__cardprice">
                  <span>Current bid</span>
                  <strong>{fmtPrice(featured.currentBid || featured.startingPrice)}</strong>
                </div>
              </div>
            </Link>
          ) : (
            <div className="bq-hero__card bq-skeleton" style={{ minHeight: 380 }} />
          )}
        </div>
      </div>
    </section>
  );
}

function Ticker({ items, bids }) {
  const events = useMemo(() => {
    const ev = [];
    (bids || []).slice(0, 12).forEach((b) => {
      ev.push({ text: <>New bid of <b>{fmtPrice(b.bidAmount)}</b> on</>, target: b.itemTitle || 'an auction', time: b.bidTime });
    });
    (items || []).filter(isLive).slice(0, 6).forEach((i) => {
      if (i.endTime && isEndingSoon(i, 12)) {
        ev.push({ text: <>Auction ending soon:</>, target: i.title, time: i.endTime });
      }
    });
    (items || []).slice(0, 4).forEach((i) => {
      ev.push({ text: <>New listing:</>, target: i.title, time: i.listDate });
    });
    (items || []).filter((i) => i.status === 'sold').slice(0, 3).forEach((i) => {
      ev.push({ text: <>Sold:</>, target: i.title, time: i.listDate });
    });
    return ev.length ? ev : [{ text: <>Welcome to <b>BidQuantum</b> — the marketplace for the exceptional.</>, target: '', time: null }];
  }, [items, bids]);

  const row = [...events, ...events];
  return (
    <div className="bq-ticker" aria-label="Live marketplace activity">
      <div className="bq-ticker__track">
        {row.map((e, i) => (
          <span key={i} className="bq-ticker__item">
            <span className="bq-ticker__dot">●</span>
            {e.text} <b>{e.target}</b>
            {e.time && <span style={{ color: 'var(--bq-faint)' }}>· {timeAgo(e.time)}</span>}
          </span>
        ))}
      </div>
    </div>
  );
}

export default function Home() {
  const [items, setItems] = useState([]);
  const [bids, setBids] = useState([]);
  const [stats, setStats] = useState(null);
  const [loading, setLoading] = useState(true);
  const revealRef = useRevealRoot();

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const [itemsRes, bidsRes, statsRes] = await Promise.allSettled([
          api.get('/items'),
          api.get('/bids'),
          api.get('/statistics')
        ]);
        if (!alive) return;
        if (itemsRes.status === 'fulfilled') setItems(itemsRes.value.data || []);
        if (bidsRes.status === 'fulfilled') setBids((bidsRes.value.data || []).slice(0, 20));
        if (statsRes.status === 'fulfilled') setStats(statsRes.value.data);
      } catch (e) {
        console.error(e);
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, []);

  const liveItems = useMemo(() => items.filter(isLive), [items]);
  const featured = useMemo(() => {
    const withBids = [...liveItems].sort((a, b) => (b.currentBid || 0) - (a.currentBid || 0));
    return withBids[0] || liveItems[0] || items[0];
  }, [items, liveItems]);
  const endingSoon = useMemo(() => liveItems.filter((i) => isEndingSoon(i, 48)).sort((a, b) => new Date(a.endTime) - new Date(b.endTime)), [liveItems]);
  const recentlyListed = useMemo(() => [...items].sort((a, b) => new Date(b.listDate) - new Date(a.listDate)).slice(0, 8), [items]);
  const recentlySold = useMemo(() => items.filter((i) => i.status === 'sold').slice(0, 4), [items]);
  const categoriesPresent = useMemo(() => {
    const counts = {};
    items.forEach((i) => { const c = categoryOf(i); counts[c] = (counts[c] || 0) + 1; });
    return Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 8);
  }, [items]);

  const statNums = {
    items: stats?.totalItems ?? items.length,
    bids: stats?.totalBids ?? bids.length,
    sellers: stats?.totalSellers ?? new Set(items.map((i) => i.sellerId).filter(Boolean)).size
  };

  return (
    <div ref={revealRef}>
      <BrandIntro />
      <Hero featured={featured} stats={statNums} />
      <Ticker items={items} bids={bids} />

      {/* Featured auctions */}
      <section className="bq-section">
        <div className="bq-container">
          <SectionHead
            eyebrow="Featured"
            title="This week's highlights"
            sub="Hand-picked pieces with serious bidding momentum."
            action={<Link to="/discover" className="bq-btn bq-btn--ghost bq-btn--sm">View all <BsArrowRight /></Link>}
          />
          {loading ? (
            <div className="bq-grid bq-grid--3">{[0, 1, 2].map((i) => <SkeletonCard key={i} />)}</div>
          ) : liveItems.length ? (
            <div className="bq-grid bq-grid--3">
              {liveItems.slice(0, 6).map((item, i) => (
                <div key={item.id} className="bq-reveal" style={{ transitionDelay: `${i * 70}ms` }}>
                  <AuctionCard item={item} />
                </div>
              ))}
            </div>
          ) : (
            <EmptyState title="No live auctions yet">Check back soon — new listings drop regularly.</EmptyState>
          )}
        </div>
      </section>

      {/* Ending soon */}
      {endingSoon.length > 0 && (
        <section className="bq-section bq-section--tight" style={{ background: 'var(--bq-charcoal)' }}>
          <div className="bq-container">
            <SectionHead
              eyebrow="Closing fast"
              title="Ending soon"
              sub="Don't miss the hammer."
              action={<Link to="/live" className="bq-btn bq-btn--ghost bq-btn--sm"><BsLightning /> Live auctions</Link>}
            />
            <div className="bq-grid bq-grid--4">
              {endingSoon.slice(0, 4).map((item, i) => (
                <div key={item.id} className="bq-reveal" style={{ transitionDelay: `${i * 70}ms` }}>
                  <AuctionCard item={item} />
                </div>
              ))}
            </div>
          </div>
        </section>
      )}

      {/* Categories */}
      <section className="bq-section">
        <div className="bq-container">
          <SectionHead eyebrow="Browse" title="Explore categories" sub="From vintage timepieces to contemporary art." />
          <div className="bq-grid bq-grid--4">
            {(categoriesPresent.length ? categoriesPresent.map(([name, count]) => ({ name, count })) : CATEGORIES.map((c) => ({ name: c.name, count: 0 })))
              .slice(0, 8).map((c, i) => (
                <Link key={c.name} to={`/discover?category=${encodeURIComponent(c.name)}`} className="bq-cat bq-reveal" style={{ transitionDelay: `${i * 50}ms` }}>
                  <span className="bq-cat__icon">{CATEGORIES.find((x) => x.name === c.name)?.icon || '◆'}</span>
                  <span className="bq-cat__name">{c.name}</span>
                  <span className="bq-cat__count">{c.count} listing{c.count === 1 ? '' : 's'}</span>
                </Link>
              ))}
          </div>
        </div>
      </section>

      {/* Recently listed */}
      <section className="bq-section bq-section--tight" style={{ background: 'var(--bq-charcoal)' }}>
        <div className="bq-container">
          <SectionHead
            eyebrow="New arrivals"
            title="Recently listed"
            action={<Link to="/discover?sort=newest" className="bq-btn bq-btn--ghost bq-btn--sm">See all <BsArrowRight /></Link>}
          />
          <div className="bq-grid bq-grid--4">
            {recentlyListed.slice(0, 4).map((item, i) => (
              <div key={item.id} className="bq-reveal" style={{ transitionDelay: `${i * 70}ms` }}>
                <AuctionCard item={item} />
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Recently sold + platform intro */}
      <section className="bq-section">
        <div className="bq-container">
          <div className="bq-grid bq-grid--2" style={{ gap: 56, alignItems: 'center' }}>
            <div className="bq-reveal">
              <div className="bq-eyebrow">Why BidQuantum</div>
              <h2>Built for people who <em style={{ fontFamily: 'var(--bq-serif)', fontStyle: 'italic', color: 'var(--bq-lime)' }}>collect seriously</em>.</h2>
              <p className="bq-lede" style={{ margin: '18px 0 32px' }}>
                Every listing is verified, every bid is atomic and every auction is live.
                BidQuantum combines the theatre of a auction house with the precision of a trading platform.
              </p>
              <div style={{ display: 'grid', gap: 18 }}>
                {[
                  { icon: <BsShieldCheck />, t: 'Verified sellers', d: 'Identity and provenance checks on every seller account.' },
                  { icon: <BsLightning />, t: 'Real-time bidding', d: 'Sub-second bid updates powered by live database transactions.' },
                  { icon: <BsTrophy />, t: 'Transparent results', d: 'Complete bid histories and clear auction outcomes.' }
                ].map((f) => (
                  <div key={f.t} style={{ display: 'flex', gap: 16, alignItems: 'flex-start' }}>
                    <div style={{ color: 'var(--bq-lime)', fontSize: '1.3rem', marginTop: 4 }}>{f.icon}</div>
                    <div>
                      <h4>{f.t}</h4>
                      <p style={{ color: 'var(--bq-muted)', fontSize: '0.92rem' }}>{f.d}</p>
                    </div>
                  </div>
                ))}
              </div>
            </div>
            <div className="bq-reveal" style={{ display: 'grid', gap: 20 }}>
              {recentlySold.length ? recentlySold.map((item) => (
                <Link key={item.id} to={`/auction/${item.id}`} className="bq-card" style={{ display: 'flex', gap: 18, padding: 16, textDecoration: 'none', alignItems: 'center' }}>
                  <img src={item.image} alt="" style={{ width: 88, height: 66, objectFit: 'cover', borderRadius: 10 }} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <Badge tone="gold">Sold</Badge>
                    <div className="bq-strong" style={{ fontWeight: 700, marginTop: 6, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{item.title}</div>
                    <div className="bq-mono" style={{ fontSize: '0.8rem', color: 'var(--bq-muted)', marginTop: 4 }}>{fmtPrice(item.currentBid)}</div>
                  </div>
                  <BsArrowRight style={{ color: 'var(--bq-faint)' }} />
                </Link>
              )) : (
                <div className="bq-card" style={{ padding: 32, textAlign: 'center', color: 'var(--bq-muted)' }}>
                  <BsTrophy style={{ fontSize: '2rem', color: 'var(--bq-gold)', marginBottom: 12 }} />
                  <p>Completed auctions will appear here.</p>
                </div>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* Seller CTA */}
      <section className="bq-section" style={{ paddingTop: 0 }}>
        <div className="bq-container">
          <div className="bq-cta">
            <div>
              <div className="bq-eyebrow">For sellers</div>
              <h2>Reach serious buyers.<br />Keep more of the hammer.</h2>
              <p className="bq-lede" style={{ marginTop: 14, maxWidth: '48ch' }}>
                List in minutes. Our auction engine handles bidding, extensions and payments — you focus on the piece.
              </p>
            </div>
            <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap' }}>
              <Link to="/sell" className="bq-btn bq-btn--primary bq-btn--lg">Create a listing</Link>
              <Link to="/how-it-works" className="bq-btn bq-btn--ghost bq-btn--lg">How it works</Link>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
