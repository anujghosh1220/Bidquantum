import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { BsEye, BsEyeSlash } from 'react-icons/bs';
import { setToken } from '../lib/auth';
import api from '../lib/api';
import Logo from './Brand';
import '../pages/pages.css';

const AUTH_IMG = '/auction-images/vintage-diamond-ring.jpg';

export default function SignIn({ onSignIn }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const navigate = useNavigate();

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const { data } = await api.post('/auth/login', { email, password });
      setToken(data.token);
      const profile = data.user || (await api.get('/auth/me')).data;
      onSignIn({ ...profile, id: profile.id, _id: profile.id });
      navigate('/');
    } catch (err) {
      setError(err.message || 'Error signing in');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="bq-auth">
      <div className="bq-auth__visual">
        <img src={AUTH_IMG} alt="" />
        <div className="bq-auth__quote">
          “The thrill of the hunt, <em>perfected</em> by technology.”
        </div>
        <p style={{ marginTop: 18, color: 'var(--bq-muted)', maxWidth: '40ch', position: 'relative', zIndex: 1 }}>
          Join thousands of collectors bidding on rare watches, art, jewellery and collectibles — live.
        </p>
      </div>
      <div className="bq-auth__side">
        <div className="bq-auth__card">
          <Logo size="lg" style={{ marginBottom: 40 }} />
          <h1>Welcome back</h1>
          <p className="bq-lede">Sign in to continue bidding.</p>
          <form onSubmit={handleSubmit}>
            <div className="bq-field">
              <label className="bq-label" htmlFor="email">Email</label>
              <input id="email" className="bq-input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" />
            </div>
            <div className="bq-field">
              <label className="bq-label" htmlFor="pw">Password</label>
              <div className="bq-pw">
                <input id="pw" className="bq-input" type={showPw ? 'text' : 'password'} value={password} onChange={(e) => setPassword(e.target.value)} required autoComplete="current-password" />
                <button type="button" onClick={() => setShowPw(!showPw)} aria-label="Toggle password visibility">
                  {showPw ? <BsEyeSlash /> : <BsEye />}
                </button>
              </div>
            </div>
            {error && <p className="bq-error-text" style={{ marginBottom: 14 }}>{error}</p>}
            <button className="bq-btn bq-btn--primary bq-btn--lg bq-btn--block" type="submit" disabled={loading}>
              {loading ? 'Signing in…' : 'Sign in'}
            </button>
          </form>
          <p className="bq-auth__foot">
            New to BidQuantum? <Link to="/signup">Create an account</Link>
          </p>
        </div>
      </div>
    </div>
  );
}
