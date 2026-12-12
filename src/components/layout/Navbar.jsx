import React, { useEffect, useState } from 'react';
import { Link, NavLink, useNavigate } from 'react-router-dom';
import { BsSearch, BsHeart, BsLightning, BsGrid, BsPerson, BsPlusLg } from 'react-icons/bs';
import { FiMenu, FiX } from 'react-icons/fi';
import { Avatar } from '../ui';
import Logo from '../Brand';
import { useWatchlist } from '../../hooks/useWatchlist';

const LINKS = [
  { to: '/discover', label: 'Discover' },
  { to: '/live', label: 'Live Auctions', icon: BsLightning },
  { to: '/gallery', label: 'Gallery' },
];

export default function Navbar({ user, onLogout }) {
  const [scrolled, setScrolled] = useState(false);
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const { ids } = useWatchlist();
  const navigate = useNavigate();

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 24);
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  const submitSearch = (e) => {
    e.preventDefault();
    navigate(q.trim() ? `/discover?q=${encodeURIComponent(q.trim())}` : '/discover');
    setOpen(false);
  };

  const navCls = ['bq-nav', scrolled ? 'bq-nav--scrolled' : ''].filter(Boolean).join(' ');

  return (
    <>
      <header className={navCls}>
        <div className="bq-nav__inner">
          <Logo size="md" variant="mark" className="bq-logo--live" onClick={() => setOpen(false)} />

          <nav className="bq-nav__links" aria-label="Primary">
            {LINKS.map((l) => (
              <NavLink
                key={l.to}
                to={l.to}
                className={({ isActive }) => `bq-nav__link ${isActive ? 'is-active' : ''}`}
              >
                {l.icon && <l.icon aria-hidden />}
                {l.label}
              </NavLink>
            ))}
            <NavLink to="/categories" className="bq-nav__link">Categories</NavLink>
          </nav>

          <form className="bq-nav__search" onSubmit={submitSearch} role="search">
            <BsSearch aria-hidden />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search auctions…"
              aria-label="Search auctions"
            />
          </form>

          <div className="bq-nav__actions">
            <Link to="/watchlist" className="bq-nav__icon" aria-label={`Watchlist (${ids.length})`} title="Watchlist">
              <BsHeart />
              {ids.length > 0 && <span className="bq-nav__count">{ids.length}</span>}
            </Link>
            {user ? (
              <div className="bq-nav__user">
                <Link to="/dashboard" className="bq-nav__profile" aria-label="Dashboard">
                  <Avatar src={user.profilePicture || user.profilePhoto} name={user.username} size="sm" />
                </Link>
                <Link to="/sell" className="bq-btn bq-btn--primary bq-btn--sm">
                  <BsPlusLg /> Sell
                </Link>
              </div>
            ) : (
              <div className="bq-nav__user">
                <Link to="/signin" className="bq-nav__link">Sign in</Link>
                <Link to="/signup" className="bq-btn bq-btn--primary bq-btn--sm">Get started</Link>
              </div>
            )}
            <button className="bq-nav__burger" onClick={() => setOpen(!open)} aria-label="Menu" aria-expanded={open}>
              {open ? <FiX /> : <FiMenu />}
            </button>
          </div>
        </div>

        {open && (
          <div className="bq-nav__mobile open">
            <form className="bq-nav__search bq-nav__search--mobile" onSubmit={submitSearch} role="search">
              <BsSearch aria-hidden />
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search auctions…" aria-label="Search auctions" />
            </form>
            {LINKS.map((l) => (
              <NavLink key={l.to} to={l.to} className="bq-nav__mlink" onClick={() => setOpen(false)}>
                {l.label}
              </NavLink>
            ))}
            <NavLink to="/categories" className="bq-nav__mlink" onClick={() => setOpen(false)}>Categories</NavLink>
            <NavLink to="/watchlist" className="bq-nav__mlink" onClick={() => setOpen(false)}>Watchlist</NavLink>
            {user ? (
              <>
                <NavLink to="/dashboard" className="bq-nav__mlink" onClick={() => setOpen(false)}>Dashboard</NavLink>
                <NavLink to="/sell" className="bq-nav__mlink" onClick={() => setOpen(false)}>Sell an item</NavLink>
                {user.isAdmin && <NavLink to="/admin" className="bq-nav__mlink" onClick={() => setOpen(false)}>Admin</NavLink>}
                <button className="bq-nav__mlink bq-nav__mlink--danger" onClick={() => { setOpen(false); onLogout?.(); }}>Sign out</button>
              </>
            ) : (
              <>
                <NavLink to="/signin" className="bq-nav__mlink" onClick={() => setOpen(false)}>Sign in</NavLink>
                <NavLink to="/signup" className="bq-nav__mlink" onClick={() => setOpen(false)}>Create account</NavLink>
              </>
            )}
          </div>
        )}
      </header>

      {/* Mobile bottom nav */}
      <nav className="bq-bottomnav" aria-label="Mobile">
        <NavLink to="/" end className={({ isActive }) => `bq-bottomnav__item ${isActive ? 'is-active' : ''}`}>
          <BsGrid /> <span>Home</span>
        </NavLink>
        <NavLink to="/discover" className={({ isActive }) => `bq-bottomnav__item ${isActive ? 'is-active' : ''}`}>
          <BsSearch /> <span>Discover</span>
        </NavLink>
        <NavLink to="/live" className={({ isActive }) => `bq-bottomnav__item ${isActive ? 'is-active' : ''}`}>
          <BsLightning /> <span>Live</span>
        </NavLink>
        <NavLink to={user ? '/dashboard' : '/signin'} className={({ isActive }) => `bq-bottomnav__item ${isActive ? 'is-active' : ''}`}>
          <BsPerson /> <span>{user ? 'You' : 'Sign in'}</span>
        </NavLink>
      </nav>
    </>
  );
}
