import React from 'react';
import { Link } from 'react-router-dom';
import Logo from '../Brand';

const COLS = [
  {
    title: 'Marketplace',
    links: [
      { to: '/discover', label: 'Discover auctions' },
      { to: '/live', label: 'Live auctions' },
      { to: '/categories', label: 'Categories' },
      { to: '/gallery', label: 'Gallery' }
    ]
  },
  {
    title: 'Account',
    links: [
      { to: '/dashboard', label: 'Dashboard' },
      { to: '/watchlist', label: 'Watchlist' },
      { to: '/sell', label: 'Sell an item' },
      { to: '/payments', label: 'Payments' },
      { to: '/verification', label: 'Verification' }
    ]
  },
  {
    title: 'Company',
    links: [
      { to: '/how-it-works', label: 'How it works' },
      { to: '/about', label: 'About' },
      { to: '/contact', label: 'Contact' },
      { to: '/charity', label: 'Charity' }
    ]
  },
  {
    title: 'Legal',
    links: [
      { to: '/terms', label: 'Terms' },
      { to: '/privacy', label: 'Privacy' },
      { to: '/shipping', label: 'Shipping' }
    ]
  }
];

export default function Footer() {
  return (
    <footer className="bq-footer">
      <div className="bq-container">
        <div className="bq-footer__top">
          <div className="bq-footer__brand">
            <Logo size="md" />
            <p>Where rarity meets competition. A premium real-time auction marketplace for collectors and curators.</p>
          </div>
          {COLS.map((c) => (
            <div key={c.title} className="bq-footer__col">
              <h4>{c.title}</h4>
              <ul>
                {c.links.map((l) => (
                  <li key={l.to + l.label}>
                    <Link to={l.to}>{l.label}</Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
        <div className="bq-footer__bottom">
          <span>© {new Date().getFullYear()} BidQuantum. All rights reserved.</span>
          <span className="bq-footer__mono">Built for collectors, by collectors.</span>
        </div>
      </div>
    </footer>
  );
}
