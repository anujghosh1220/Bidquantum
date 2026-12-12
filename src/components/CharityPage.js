import React from 'react';
import { Link } from 'react-router-dom';
import { BsSearch } from 'react-icons/bs';
import '../pages/pages.css';

export default function CharityPage() {
  return (
    <div className="bq-page">
      <div className="bq-page__main">
        <div className="bq-container">
          <div className="bq-page-head">
            <div className="bq-eyebrow">Give back</div>
            <h1>Charity auctions</h1>
            <p className="bq-lede">
              BidQuantum periodically hosts charity auctions where proceeds go to verified nonprofit partners.
              Upcoming charity lots will appear in the marketplace with a charity badge.
            </p>
          </div>
          <div className="bq-card" style={{ padding: '48px 40px', textAlign: 'center', maxWidth: 640, margin: '0 auto' }}>
            <div style={{ fontSize: '2.4rem', marginBottom: 16 }}>♡</div>
            <h3>No active charity auctions</h3>
            <p className="bq-lede" style={{ margin: '12px auto 28px', fontSize: '0.95rem' }}>
              Check back soon — or browse the live marketplace in the meantime.
            </p>
            <Link to="/discover" className="bq-btn bq-btn--primary"><BsSearch /> Browse auctions</Link>
          </div>
        </div>
      </div>
    </div>
  );
}
