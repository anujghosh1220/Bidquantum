import React from 'react';
import { Link } from 'react-router-dom';
import './pages.css';

const PAGES = {
  about: {
    title: 'About BidQuantum',
    body: (
      <>
        <p>BidQuantum is a real-time auction marketplace built for collectors. We combine the theatre of a traditional auction house with the precision of a modern trading platform — every bid is processed atomically, every auction updates live, and every seller is verified.</p>
        <h2>What we believe</h2>
        <ul>
          <li><strong>Rarity deserves theatre.</strong> Great objects should be presented like gallery pieces, not listicle rows.</li>
          <li><strong>Bidding should be trustworthy.</strong> Server-side validation, transparent histories, no funny business.</li>
          <li><strong>Collectors deserve tools.</strong> Analytics, watchlists and live markets — not just a checkout button.</li>
        </ul>
      </>
    )
  },
  'how-it-works': {
    title: 'How it works',
    body: (
      <>
        <h2>For buyers</h2>
        <ol style={{ color: 'var(--bq-muted)', lineHeight: 1.8, paddingLeft: 22 }}>
          <li>Create a free account and verify your identity.</li>
          <li>Browse live auctions or save pieces to your watchlist.</li>
          <li>Place bids in real time — the current price and bid history update instantly.</li>
          <li>Win an auction and arrange payment — cash on collection or cash on delivery.</li>
        </ol>
        <h2>For sellers</h2>
        <ol style={{ color: 'var(--bq-muted)', lineHeight: 1.8, paddingLeft: 22 }}>
          <li>Create a seller account and complete verification.</li>
          <li>List your item with photos, description and starting price.</li>
          <li>Our auction engine manages bidding, anti-sniping and settlement.</li>
          <li>Get paid when the auction concludes.</li>
        </ol>
      </>
    )
  },
  contact: {
    title: 'Contact',
    body: (
      <>
        <p>Questions about an auction, your account, or selling on BidQuantum? Reach the team:</p>
        <ul>
          <li><strong>Support:</strong> support@bidquantum.app</li>
          <li><strong>Trust & safety:</strong> trust@bidquantum.app</li>
          <li><strong>Press:</strong> press@bidquantum.app</li>
        </ul>
        <p>We typically reply within one business day.</p>
      </>
    )
  },
  terms: {
    title: 'Terms & Conditions',
    body: (
      <>
        <p>By using BidQuantum you agree to these terms. Bids placed on the platform are binding offers to purchase the listed item at the hammer price if you are the highest bidder when the auction closes.</p>
        <h2>Bidding</h2>
        <ul>
          <li>You must be 18 or older and have a verified account to bid.</li>
          <li>Bids cannot be withdrawn once placed.</li>
          <li>Sellers may not bid on their own listings.</li>
        </ul>
        <h2>Payments</h2>
        <ul>
          <li>Winning bidders must complete payment within the stated window.</li>
          <li>Payments are made offline in cash on collection or cash on delivery, as arranged with the seller.</li>
          <li>Failure to pay may result in account suspension.</li>
        </ul>
        <h2>Prohibited items</h2>
        <p>Listings must comply with applicable law. Prohibited categories include counterfeit goods, weapons, illegal substances and items you do not own or have the right to sell.</p>
      </>
    )
  },
  privacy: {
    title: 'Privacy Policy',
    body: (
      <>
        <p>BidQuantum collects only the data needed to run the marketplace: account details, listing information, bid history and order records. Payments are handled offline between buyer and seller — we never store card numbers.</p>
        <h2>What we store</h2>
        <ul>
          <li>Account profile: username, email, city, phone.</li>
          <li>Verification documents: stored privately, accessible only to you and our trust team.</li>
          <li>Auction data: listings, bids, payments and related timestamps.</li>
        </ul>
        <h2>Your rights</h2>
        <p>You may request access, correction or deletion of your personal data by contacting support@bidquantum.app.</p>
      </>
    )
  },
  shipping: {
    title: 'Shipping Policy',
    body: (
      <>
        <p>Shipping terms are set by each seller and displayed on the listing. Buyers are responsible for reviewing shipping costs, insurance options and delivery estimates before bidding.</p>
        <h2>General guidelines</h2>
        <ul>
          <li>High-value items should be shipped insured and signature-required.</li>
          <li>Sellers must ship within the timeframe stated on the listing.</li>
          <li>Damaged or not-as-described items may be eligible for dispute resolution.</li>
        </ul>
      </>
    )
  }
};

export default function StaticPage({ page }) {
  const p = PAGES[page];
  if (!p) return null;
  return (
    <div className="bq-page">
      <div className="bq-page__main">
        <div className="bq-container">
          <div className="bq-page-head">
            <div className="bq-eyebrow">BidQuantum</div>
            <h1>{p.title}</h1>
          </div>
          <div className="bq-card bq-prose-page" style={{ padding: '40px 44px' }}>
            {p.body}
          </div>
          <p style={{ marginTop: 24 }}><Link to="/" className="bq-btn bq-btn--ghost bq-btn--sm">← Back home</Link></p>
        </div>
      </div>
    </div>
  );
}
