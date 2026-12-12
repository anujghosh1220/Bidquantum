import React, { useEffect, useState } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { BsShieldCheck, BsGeoAlt, BsTelephone } from 'react-icons/bs';
import api from '../lib/api';
import { Avatar, Badge, Stat } from '../components/ui';
import { fmtDate } from '../lib/format';
import './pages.css';

export default function Profile({ user }) {
  const [analytics, setAnalytics] = useState(null);
  const [wonCount, setWonCount] = useState(0);

  useEffect(() => {
    if (!user) return;
    api.get(`/analytics/user/${user.id}`).then((r) => setAnalytics(r.data)).catch(() => {});
    api.get('/items').then((r) => {
      setWonCount((r.data || []).filter((i) => i.status === 'sold' && i.winnerId === user.id).length);
    }).catch(() => {});
  }, [user]);

  if (!user) return <Navigate to="/signin" replace />;

  return (
    <div className="bq-page">
      <div className="bq-page__main">
        <div className="bq-container">
          <div className="bq-page-head" style={{ display: 'flex', alignItems: 'center', gap: 28 }}>
            <Avatar src={user.profilePicture || user.profilePhoto} name={user.username} size="lg" />
            <div>
              <div className="bq-eyebrow">Collector profile</div>
              <h1 style={{ fontSize: '2.2rem' }}>{user.username}</h1>
              <div style={{ display: 'flex', gap: 10, marginTop: 8, flexWrap: 'wrap' }}>
                {user.isAdmin ? <Badge tone="gold">Admin</Badge> : user.role === 'seller' ? <Badge tone="info">Seller</Badge> : <Badge>Collector</Badge>}
                {user.verificationStatus === 'verified' && <Badge tone="success"><BsShieldCheck /> Verified</Badge>}
                {user.verificationStatus === 'pending' && <Badge tone="warning">Verification pending</Badge>}
              </div>
            </div>
          </div>

          <div className="bq-grid bq-grid--4" style={{ margin: '36px 0' }}>
            <Stat label="Total bids" value={analytics?.totalBids ?? '—'} />
            <Stat label="Won" value={analytics?.wonBids ?? wonCount} tone="gold" />
            <Stat label="Lost" value={analytics?.lostBids ?? '—'} />
            <Stat label="Win rate" value={analytics?.winRate != null ? `${Math.round(analytics.winRate * 100)}%` : '—'} tone="lime" />
          </div>

          <div className="bq-grid bq-grid--2" style={{ maxWidth: 900 }}>
            <div className="bq-card" style={{ padding: 30 }}>
              <h3 style={{ marginBottom: 18 }}>Account</h3>
              <dl className="bq-kv">
                <dt>Username</dt><dd>{user.username}</dd>
                <dt>Email</dt><dd>{user.email}</dd>
                {user.city && <><dt>City</dt><dd style={{ display: 'flex', alignItems: 'center', gap: 8 }}><BsGeoAlt /> {user.city}</dd></>}
                {user.phone && <><dt>Phone</dt><dd style={{ display: 'flex', alignItems: 'center', gap: 8 }}><BsTelephone /> {user.phone}</dd></>}
                <dt>Member since</dt><dd>{fmtDate(user.createdAt)}</dd>
              </dl>
            </div>
            <div className="bq-card" style={{ padding: 30 }}>
              <h3 style={{ marginBottom: 18 }}>Verification</h3>
              {user.verificationStatus === 'verified' ? (
                <p style={{ color: 'var(--bq-muted)' }}>
                  <BsShieldCheck style={{ color: 'var(--bq-success)', marginRight: 8 }} />
                  Your identity is verified. Verified accounts get a gold badge and priority support.
                </p>
              ) : (
                <p style={{ color: 'var(--bq-muted)' }}>
                  Verify your identity to unlock seller features and buyer protections.
                </p>
              )}
              <div style={{ display: 'flex', gap: 12, marginTop: 20, flexWrap: 'wrap' }}>
                <Link to="/verification" className="bq-btn bq-btn--primary bq-btn--sm">
                  {user.verificationStatus === 'verified' ? 'View verification' : 'Start verification'}
                </Link>
                <Link to="/dashboard" className="bq-btn bq-btn--ghost bq-btn--sm">Dashboard</Link>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
