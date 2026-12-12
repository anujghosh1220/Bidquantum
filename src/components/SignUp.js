import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { BsEye, BsEyeSlash } from 'react-icons/bs';
import { setToken } from '../lib/auth';
import api from '../lib/api';
import Logo from './Brand';
import '../pages/pages.css';

const AUTH_IMG = '/auction-images/abstract-oil-painting.jpg';

export default function SignUp({ onSignUp }) {
  const [form, setForm] = useState({ username: '', email: '', password: '', city: '', phone: '' });
  const [profilePicture, setProfilePicture] = useState(null);
  const [previewUrl, setPreviewUrl] = useState(null);
  const [showPw, setShowPw] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const navigate = useNavigate();

  const set = (k) => (e) => setForm((p) => ({ ...p, [k]: e.target.value }));

  const handleImageChange = (e) => {
    const file = e.target.files[0];
    if (file) { setProfilePicture(file); setPreviewUrl(URL.createObjectURL(file)); }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const { data } = await api.post('/auth/register', {
        username: form.username,
        email: form.email,
        password: form.password,
        city: form.city,
        phone: form.phone
      });
      setToken(data.token);
      let profile = data.user;
      if (profilePicture) {
        const fd = new FormData();
        fd.append('profilePicture', profilePicture);
        profile = (await api.post('/auth/profile-picture', fd, { headers: { 'Content-Type': 'multipart/form-data' } })).data;
      }
      onSignUp({ ...profile, id: profile.id, _id: profile.id });
      navigate('/');
    } catch (err) {
      setError(err.message || 'Error during signup');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="bq-auth">
      <div className="bq-auth__visual">
        <img src={AUTH_IMG} alt="" />
        <div className="bq-auth__quote">
          Own the <em>exceptional</em>.
        </div>
        <p style={{ marginTop: 18, color: 'var(--bq-muted)', maxWidth: '40ch', position: 'relative', zIndex: 1 }}>
          Create your collector profile and start bidding on verified auctions.
        </p>
      </div>
      <div className="bq-auth__side">
        <div className="bq-auth__card">
          <Logo size="lg" style={{ marginBottom: 40 }} />
          <h1>Create account</h1>
          <p className="bq-lede">Free to join. Verified badges unlock with ID verification.</p>
          <form onSubmit={handleSubmit}>
            <div className="bq-grid bq-grid--2" style={{ gap: '0 16px' }}>
              <div className="bq-field">
                <label className="bq-label" htmlFor="u">Username</label>
                <input id="u" className="bq-input" value={form.username} onChange={set('username')} required />
              </div>
              <div className="bq-field">
                <label className="bq-label" htmlFor="e">Email</label>
                <input id="e" className="bq-input" type="email" value={form.email} onChange={set('email')} required autoComplete="email" />
              </div>
            </div>
            <div className="bq-field">
              <label className="bq-label" htmlFor="p">Password</label>
              <div className="bq-pw">
                <input id="p" className="bq-input" type={showPw ? 'text' : 'password'} value={form.password} onChange={set('password')}
                  minLength={8} pattern="(?=.*\d)(?=.*[a-z])(?=.*[A-Z]).{8,}"
                  title="At least 8 chars with upper, lower and a number" required autoComplete="new-password" />
                <button type="button" onClick={() => setShowPw(!showPw)} aria-label="Toggle password visibility">
                  {showPw ? <BsEyeSlash /> : <BsEye />}
                </button>
              </div>
            </div>
            <div className="bq-grid bq-grid--2" style={{ gap: '0 16px' }}>
              <div className="bq-field">
                <label className="bq-label" htmlFor="c">City</label>
                <input id="c" className="bq-input" value={form.city} onChange={set('city')} required />
              </div>
              <div className="bq-field">
                <label className="bq-label" htmlFor="ph">Phone</label>
                <input id="ph" className="bq-input" value={form.phone} onChange={set('phone')} inputMode="numeric" maxLength={10} required />
              </div>
            </div>
            <div className="bq-field">
              <label className="bq-label" htmlFor="pp">Profile photo (optional)</label>
              <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
                {previewUrl && <img src={previewUrl} alt="" style={{ width: 56, height: 56, borderRadius: '50%', objectFit: 'cover' }} />}
                <input id="pp" type="file" accept="image/*" onChange={handleImageChange} className="bq-input" style={{ padding: '10px' }} />
              </div>
            </div>
            {error && <p className="bq-error-text" style={{ marginBottom: 14 }}>{error}</p>}
            <button className="bq-btn bq-btn--primary bq-btn--lg bq-btn--block" type="submit" disabled={loading}>
              {loading ? 'Creating account…' : 'Create account'}
            </button>
          </form>
          <p className="bq-auth__foot">
            Already have an account? <Link to="/signin">Sign in</Link>
          </p>
        </div>
      </div>
    </div>
  );
}
