import './App.css';
import { Routes, Route, useNavigate, useParams, Navigate } from 'react-router-dom';
import { useState, useEffect, useCallback, lazy, Suspense } from 'react';
import Navbar from './components/layout/Navbar';
import Footer from './components/layout/Footer';
import { ToastHost } from './components/ui';
import { getToken, clearToken } from './lib/auth';
import QuantumLoader from './components/brand/QuantumLoader';
import api from './lib/api';
import './pages/pages.css';
import './components/layout/layout.css';

// Lazy load pages for code splitting
const Home = lazy(() => import('./pages/Home'));
const Discover = lazy(() => import('./pages/Discover'));
const LiveAuctions = lazy(() => import('./pages/LiveAuctions'));
const AuctionDetail = lazy(() => import('./pages/AuctionDetail'));
const Categories = lazy(() => import('./pages/Categories'));
const Dashboard = lazy(() => import('./pages/Dashboard'));
const Watchlist = lazy(() => import('./pages/Watchlist'));
const Profile = lazy(() => import('./pages/Profile'));
const CreateListing = lazy(() => import('./pages/CreateListing'));
const OrderDetail = lazy(() => import('./pages/OrderDetail'));
const NotFound = lazy(() => import('./pages/NotFound'));
const StaticPage = lazy(() => import('./pages/StaticPages'));

// Lazy load auth and admin components
const SignIn = lazy(() => import('./components/SignIn'));
const SignUp = lazy(() => import('./components/SignUp'));
const Admin = lazy(() => import('./components/Admin'));
const SellerDashboard = lazy(() => import('./components/SellerDashboard'));
const Payments = lazy(() => import('./components/Payments'));
const UserVerification = lazy(() => import('./components/UserVerification'));
const CharityPage = lazy(() => import('./components/CharityPage'));
const CharityItem = lazy(() => import('./components/CharityItem'));

function Shell({ user, onLogout, children }) {
  return (
    <div className="bq-page">
      <Navbar user={user} onLogout={onLogout} />
      <main className="bq-page__main">{children}</main>
      <Footer />
    </div>
  );
}

function App() {
  const [user, setUser] = useState(null);
  const [authReady, setAuthReady] = useState(false);
  const navigate = useNavigate();

  const loadProfile = useCallback(async () => {
    try {
      const { data } = await api.get('/auth/me');
      setUser({ ...data, _id: data.id, id: data.id });
    } catch {
      setUser(null);
    }
  }, []);

  useEffect(() => {
    let mounted = true;
    const init = async () => {
      if (!getToken()) { setAuthReady(true); return; }
      await loadProfile();
      if (mounted) setAuthReady(true);
    };
    init();
    return () => { mounted = false; };
  }, [loadProfile]);

  const handleSignOut = async () => {
    setUser(null);
    clearToken();
    try { await api.post('/auth/logout'); } catch (_) { /* stateless JWT — ignore */ }
    navigate('/signin');
  };

  const handleSignIn = (userData) => {
    setUser({ ...userData, _id: userData._id || userData.id, id: userData.id || userData._id });
    navigate('/');
  };

  if (!authReady) {
    return (
      <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', background: 'var(--bq-bg)' }}>
        <QuantumLoader />
      </div>
    );
  }

  return (
    <>
      <ToastHost />
      <Suspense fallback={
        <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', background: 'var(--bq-bg)' }}>
          <QuantumLoader />
        </div>
      }>
        <Routes>
          {/* Auth — full-bleed split layout, no site chrome */}
          <Route path="/signin" element={<SignIn onSignIn={handleSignIn} />} />
          <Route path="/signup" element={<SignUp onSignUp={handleSignIn} />} />

          {/* Marketplace */}
          <Route path="/" element={<Shell user={user} onLogout={handleSignOut}><Home /></Shell>} />
          <Route path="/discover" element={<Shell user={user} onLogout={handleSignOut}><Discover /></Shell>} />
          <Route path="/gallery" element={<Navigate to="/discover" replace />} />
          <Route path="/live" element={<Shell user={user} onLogout={handleSignOut}><LiveAuctions /></Shell>} />
          <Route path="/categories" element={<Shell user={user} onLogout={handleSignOut}><Categories /></Shell>} />
          <Route path="/auction/:itemId" element={<Shell user={user} onLogout={handleSignOut}><AuctionDetail user={user} /></Shell>} />
          <Route path="/bid/:itemId" element={<LegacyBidRedirect />} />

          {/* Account */}
          <Route path="/dashboard" element={<Shell user={user} onLogout={handleSignOut}><Dashboard user={user} /></Shell>} />
          <Route path="/profile" element={<Shell user={user} onLogout={handleSignOut}><Profile user={user} /></Shell>} />
          <Route path="/watchlist" element={<Shell user={user} onLogout={handleSignOut}><Watchlist /></Shell>} />
          <Route path="/sell" element={<Shell user={user} onLogout={handleSignOut}><CreateListing user={user} /></Shell>} />
          <Route path="/payments" element={<Shell user={user} onLogout={handleSignOut}><Payments user={user} /></Shell>} />
          <Route path="/order/:orderId" element={<Shell user={user} onLogout={handleSignOut}><OrderDetail user={user} /></Shell>} />
          <Route path="/orders" element={<Navigate to="/dashboard" replace />} />
          <Route path="/verification" element={<Shell user={user} onLogout={handleSignOut}><UserVerification user={user} /></Shell>} />

          {/* Seller / admin */}
          <Route path="/sellerDashboard" element={<Shell user={user} onLogout={handleSignOut}><SellerDashboard user={user} onLogout={handleSignOut} /></Shell>} />
          <Route path="/sell-dashboard" element={<Navigate to="/sellerDashboard" replace />} />
          <Route path="/admin" element={<Shell user={user} onLogout={handleSignOut}><Admin user={user} /></Shell>} />
          <Route path="/list" element={<Navigate to="/dashboard" replace />} />

          {/* Charity + static */}
          <Route path="/charity" element={<Shell user={user} onLogout={handleSignOut}><CharityPage user={user} onLogout={handleSignOut} /></Shell>} />
          <Route path="/charity/:id" element={<Shell user={user} onLogout={handleSignOut}><CharityItem user={user} /></Shell>} />
          <Route path="/about" element={<Shell><StaticPage page="about" /></Shell>} />
          <Route path="/how-it-works" element={<Shell><StaticPage page="how-it-works" /></Shell>} />
          <Route path="/contact" element={<Shell><StaticPage page="contact" /></Shell>} />
          <Route path="/terms" element={<Shell><StaticPage page="terms" /></Shell>} />
          <Route path="/privacy" element={<Shell><StaticPage page="privacy" /></Shell>} />
          <Route path="/shipping" element={<Shell><StaticPage page="shipping" /></Shell>} />

          <Route path="*" element={<Shell user={user} onLogout={handleSignOut}><NotFound /></Shell>} />
        </Routes>
      </Suspense>
    </>
  );
}

function LegacyBidRedirect() {
  const { itemId } = useParams();
  return <Navigate to={`/auction/${itemId}`} replace />;
}

export default App;
