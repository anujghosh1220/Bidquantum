const { verifyTokenValue } = require('../lib/auth');
const User = require('../models/User');

// Extracts the JWT from the Authorization header.
const getToken = (req) => {
  const header = req.headers.authorization || '';
  const [scheme, token] = header.split(' ');
  return scheme === 'Bearer' && token ? token : null;
};

// Loads the caller's profile row (without password_hash) for req.user.
const attachUser = async (profile) => ({
  id: profile.id,
  userId: profile.id, // compat with legacy code paths
  email: profile.email,
  username: profile.username,
  isAdmin: !!profile.isAdmin,
  role: profile.role,
  verificationStatus: profile.verificationStatus,
  profile
});

// Verifies the JWT and attaches req.user.
const verifyToken = async (req, res, next) => {
  try {
    const token = getToken(req);
    if (!token) {
      return res.status(401).json({ message: 'No token provided' });
    }

    let payload;
    try {
      payload = verifyTokenValue(token);
    } catch {
      return res.status(401).json({ message: 'Invalid or expired token' });
    }

    const profile = await User.findById(payload.sub);
    if (!profile) {
      return res.status(401).json({ message: 'Invalid or expired token' });
    }

    req.user = await attachUser(profile);
    next();
  } catch (error) {
    console.error('Auth middleware error:', error);
    res.status(500).json({ message: 'Authentication error' });
  }
};

// Optional auth: attaches req.user when a valid token is present, else continues.
const optionalAuth = async (req, res, next) => {
  const token = getToken(req);
  if (!token) return next();
  try {
    const payload = verifyTokenValue(token);
    const profile = await User.findById(payload.sub);
    if (profile) req.user = await attachUser(profile);
  } catch (_) { /* ignore */ }
  next();
};

const requireAdmin = (req, res, next) => {
  if (!req.user) return res.status(401).json({ message: 'Authentication required' });
  if (!req.user.isAdmin) return res.status(403).json({ message: 'Admin access required' });
  next();
};

// Ensures :userId param matches the authenticated user or caller is admin.
const requireSelfOrAdmin = (paramName = 'userId') => (req, res, next) => {
  if (!req.user) return res.status(401).json({ message: 'Authentication required' });
  if (req.user.isAdmin || req.params[paramName] === req.user.id) return next();
  return res.status(403).json({ message: 'Forbidden' });
};

module.exports = { verifyToken, optionalAuth, requireAdmin, requireSelfOrAdmin, getToken };
