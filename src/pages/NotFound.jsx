import { Link } from 'react-router-dom';
import './pages.css';

export default function NotFound() {
  return (
    <div className="bq-page">
      <div className="bq-page__main">
        <div className="bq-container" style={{ textAlign: 'center', paddingTop: '12vh' }}>
          <div className="bq-eyebrow" style={{ justifyContent: 'center' }}>404</div>
          <h1>Lost in the vault.</h1>
          <p className="bq-lede" style={{ margin: '16px auto 32px' }}>This page doesn't exist — but plenty of rare things do.</p>
          <div style={{ display: 'flex', gap: 14, justifyContent: 'center', flexWrap: 'wrap' }}>
            <Link to="/" className="bq-btn bq-btn--primary">Back home</Link>
            <Link to="/discover" className="bq-btn bq-btn--ghost">Browse auctions</Link>
          </div>
        </div>
      </div>
    </div>
  );
}
