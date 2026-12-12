const express = require('express');
const cors = require('cors');
const path = require('path');
require('dotenv').config();

const { UPLOADS_DIR } = require('./lib/storage');

const authRouter = require('./routes/authRoutes');
const itemRouter = require('./routes/itemRoutes');
const { router: bidRouter } = require('./routes/bidRoutes');
const analyticsRouter = require('./routes/analyticsRoutes');
const paymentRouter = require('./routes/paymentRoutes');
const verificationRouter = require('./routes/verificationRoutes');
const webhookRouter = require('./routes/webhookRoutes');
const miscRouter = require('./routes/miscRoutes');
const orderRouter = require('./routes/orderRoutes');

const app = express();

// ---------------- CORS ----------------
const allowedOrigins = (process.env.CORS_ORIGINS || process.env.FRONTEND_URL || 'http://localhost:3000')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean);

app.use(cors({
  origin: (origin, callback) => {
    // Allow no-origin requests (curl, server-to-server, Stripe webhooks).
    if (!origin || allowedOrigins.includes(origin) || allowedOrigins.includes('*')) {
      return callback(null, true);
    }
    return callback(new Error('Not allowed by CORS'));
  },
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
  credentials: true
}));

// ---------------- Stripe webhook (raw body REQUIRED) ----------------
// Must be mounted before express.json() so signature verification works.
app.use('/api/payments/webhook', express.raw({ type: 'application/json' }), webhookRouter);

// ---------------- Body parsing ----------------
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true }));

// ---------------- Local uploads (dev backend) ----------------
// Public object URLs look like /uploads/<bucket>/<name>. On Vercel the
// Blob backend is used instead and this directory simply won't exist.
app.use('/uploads', express.static(UPLOADS_DIR, { fallthrough: true, maxAge: '1h' }));

// ---------------- API routes ----------------
app.use('/api/auth', authRouter);
app.use('/api/items', itemRouter);
app.use('/api', bidRouter);          // /api/bids, /api/items/:itemId/bids
app.use('/api/analytics', analyticsRouter);
app.use('/api/payments', paymentRouter);
app.use('/api/orders', orderRouter);   // offline cash orders (post-Stripe)
app.use('/api/admin', orderRouter.adminRouter); // admin order management
// misc BEFORE verification: verificationRouter applies verifyToken to every
// request that enters it (mounted at /api), which would otherwise block the
// public misc endpoints below it in the chain.
app.use('/api', miscRouter);         // /api/health, /api/statistics, /api/top-sellers, /api/users/...
app.use('/api', verificationRouter); // /api/users/:id/verify, /api/upload/..., /api/admin/...

// ---------------- Error handling ----------------
app.use((error, req, res, next) => { // eslint-disable-line no-unused-vars
  if (error.type === 'entity.too.large') {
    return res.status(413).json({ message: 'Payload too large' });
  }
  if (error.type === 'entity.parse.failed') {
    return res.status(400).json({ message: 'Malformed JSON body' });
  }
  if (error.name === 'MulterError') {
    const status = error.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
    return res.status(status).json({ message: error.code === 'LIMIT_FILE_SIZE' ? 'File too large' : 'File upload rejected' });
  }
  console.error('Unhandled error:', error);
  res.status(500).json({ message: 'Internal server error' });
});

// 404 for unknown /api routes
app.use('/api', (req, res) => {
  res.status(404).json({ message: 'Not found' });
});

module.exports = app;
