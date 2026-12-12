const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const JWT_SECRET = process.env.JWT_SECRET;
const TOKEN_TTL = process.env.JWT_TTL || '7d';

const isConfigured = () => Boolean(JWT_SECRET);

const hashPassword = (plain) => bcrypt.hash(plain, 10);
const verifyPassword = (plain, hash) => bcrypt.compare(plain, hash || '');

const signToken = (user) => {
  if (!JWT_SECRET) throw new Error('JWT_SECRET is not configured');
  return jwt.sign(
    { sub: user.id, email: user.email, role: user.role, isAdmin: !!(user.isAdmin ?? user.is_admin) },
    JWT_SECRET,
    { expiresIn: TOKEN_TTL }
  );
};

const verifyTokenValue = (token) => {
  if (!JWT_SECRET) throw new Error('JWT_SECRET is not configured');
  return jwt.verify(token, JWT_SECRET);
};

module.exports = { hashPassword, verifyPassword, signToken, verifyTokenValue, isConfigured };
