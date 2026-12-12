const express = require('express');
const multer = require('multer');
const { verifyToken } = require('../middleware/auth');
const User = require('../models/User');
const { hashPassword, verifyPassword, signToken, isConfigured } = require('../lib/auth');
const { BUCKETS, validateFile, objectName, uploadBuffer } = require('../lib/storage');
const { rateLimit } = require('../lib/rateLimit');

const router = express.Router();

const pictureUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 }
});

const authConfigError = (res) =>
  res.status(500).json({ message: 'Authentication is not configured' });

// POST /api/auth/register — create account, returns JWT + profile.
router.post('/register', rateLimit({ windowMs: 60 * 60 * 1000, max: 30 }), async (req, res) => {
  try {
    if (!isConfigured()) return authConfigError(res);
    const { username, email, password, city, phone } = req.body || {};

    if (!username?.trim() || !email?.trim() || !password) {
      return res.status(400).json({ message: 'Username, email and password are required' });
    }
    if (String(password).length < 8) {
      return res.status(400).json({ message: 'Password must be at least 8 characters' });
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email).trim())) {
      return res.status(400).json({ message: 'A valid email address is required' });
    }

    const existing = await User.findAuthByEmail(email);
    if (existing) {
      return res.status(409).json({ message: 'An account with this email already exists' });
    }

    // Username uniqueness is enforced here at the app level; a DB unique
    // index is still recommended (requires a future migration).
    const nameTaken = await User.findByUsername(username.trim());
    if (nameTaken) {
      return res.status(409).json({ message: 'That username is already taken' });
    }

    const passwordHash = await hashPassword(String(password));
    const profile = await User.createAuthUser({
      username: username.trim(),
      email: email.trim().toLowerCase(),
      passwordHash,
      city,
      phone
    });

    const token = signToken({ id: profile.id, email: profile.email, role: profile.role });
    res.status(201).json({ token, user: profile });
  } catch (error) {
    if (error?.code === '23505') {
      // profiles_username_lower_key → username taken (concurrent register);
      // anything else → email unique violation.
      if (error.constraint === 'profiles_username_lower_key') {
        return res.status(409).json({ message: 'That username is already taken' });
      }
      return res.status(409).json({ message: 'An account with this email already exists' });
    }
    console.error('Register error:', error);
    res.status(500).json({ message: 'Registration failed' });
  }
});

// POST /api/auth/login — verify credentials, returns JWT + profile.
router.post('/login', rateLimit({ windowMs: 15 * 60 * 1000, max: 10 }), async (req, res) => {
  try {
    if (!isConfigured()) return authConfigError(res);
    const { email, password } = req.body || {};
    if (!email || !password) {
      return res.status(400).json({ message: 'Email and password are required' });
    }

    const row = await User.findAuthByEmail(email);
    if (!row || !row.password_hash) {
      return res.status(401).json({ message: 'Invalid email or password' });
    }

    const ok = await verifyPassword(String(password), row.password_hash);
    if (!ok) {
      return res.status(401).json({ message: 'Invalid email or password' });
    }

    const profile = await User.findById(row.id);
    const token = signToken({ id: profile.id, email: profile.email, role: profile.role, isAdmin: profile.isAdmin });
    res.json({ token, user: profile });
  } catch (error) {
    console.error('Login error:', error);
    res.status(500).json({ message: 'Login failed' });
  }
});

// POST /api/auth/logout — stateless JWT; client discards the token.
router.post('/logout', (req, res) => res.json({ message: 'Signed out' }));

// GET /api/auth/me — current user's profile.
router.get('/me', verifyToken, async (req, res) => {
  try {
    const profile = await User.findById(req.user.id);
    res.json(profile || req.user.profile);
  } catch (error) {
    console.error('Get profile error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// Shared username-availability check for profile writes. Returns a
// response to send, or null when the username is free / unchanged.
const usernameConflict = async (res, userId, username) => {
  const trimmed = String(username || '').trim();
  if (!trimmed) return res.status(400).json({ message: 'Username is required' });
  const taken = await User.findByUsername(trimmed);
  if (taken && taken.id !== userId) {
    return res.status(409).json({ message: 'That username is already taken' });
  }
  return null;
};

// POST /api/auth/profile — create/update profile fields
router.post('/profile', verifyToken, async (req, res) => {
  try {
    const { username, city, phone } = req.body;
    if (username !== undefined) {
      const conflict = await usernameConflict(res, req.user.id, username);
      if (conflict) return conflict;
    }
    const meta = req.user.profile || {};
    const profile = await User.upsertProfile({
      id: req.user.id,
      username: (username || meta.username || req.user.username || '').trim(),
      email: req.user.email,
      city,
      phone
    });
    res.status(201).json(profile);
  } catch (error) {
    if (error?.code === '23505' && error.constraint === 'profiles_username_lower_key') {
      return res.status(409).json({ message: 'That username is already taken' });
    }
    console.error('Profile upsert error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// PATCH /api/auth/profile — update own profile fields
router.patch('/profile', verifyToken, async (req, res) => {
  try {
    const { username, city, phone } = req.body;
    if (username !== undefined) {
      const conflict = await usernameConflict(res, req.user.id, username);
      if (conflict) return conflict;
    }
    await User.updateProfile(req.user.id, {
      username: username !== undefined ? String(username).trim() : undefined,
      city, phone
    });
    const profile = await User.findById(req.user.id);
    res.json(profile);
  } catch (error) {
    if (error?.code === '23505' && error.constraint === 'profiles_username_lower_key') {
      return res.status(409).json({ message: 'That username is already taken' });
    }
    console.error('Profile update error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// POST /api/auth/profile-picture — upload avatar to object storage
router.post('/profile-picture', verifyToken, pictureUpload.single('profilePicture'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ message: 'No file uploaded' });
    const check = validateFile(req.file);
    if (!check.ok) return res.status(400).json({ message: check.error });

    const name = objectName(`avatar-${req.user.id}`, req.file.originalname, req.file.mimetype);
    const { publicUrl } = await uploadBuffer(
      BUCKETS.PROFILE_PICTURES, name, req.file.buffer, req.file.mimetype
    );

    await User.updateProfile(req.user.id, { profilePicture: publicUrl });
    const profile = await User.findById(req.user.id);
    res.json(profile);
  } catch (error) {
    console.error('Profile picture upload error:', error);
    res.status(500).json({ message: 'Failed to upload profile picture' });
  }
});

module.exports = router;
