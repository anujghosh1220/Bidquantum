const express = require('express');
const router = express.Router();
const { query } = require('../config/db');
const Item = require('../models/Item');
const User = require('../models/User');
const Bid = require('../models/Bid');
const { verifyToken, optionalAuth, requireSelfOrAdmin } = require('../middleware/auth');
const { readObject, mimeFor, BUCKETS } = require('../lib/storage');
const realtime = require('../lib/realtime');
const { closeDueAuctions } = require('../worker/auctionWorker');

// GET /api/health
router.get('/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// GET /api/realtime/token — Ably tokenRequest. Optional auth: anonymous
// visitors get marketplace/auction subscribe capability; signed-in users
// additionally get their private user:/seller: channels. Publishing is
// NEVER granted to clients.
router.get('/realtime/token', optionalAuth, async (req, res) => {
  try {
    if (!realtime.isConfigured()) {
      return res.status(503).json({ message: 'Realtime is not configured' });
    }
    const tokenRequest = await realtime.tokenRequestFor(req.user);
    res.json(tokenRequest);
  } catch (error) {
    console.error('Ably token error:', error);
    res.status(500).json({ message: 'Failed to issue realtime token' });
  }
});

// GET /api/files/* — authenticated download for private objects
// (verification documents). Public buckets are served statically.
router.get('/files/*', verifyToken, async (req, res) => {
  try {
    const rel = req.params[0] || '';
    const [bucket, ...rest] = rel.split('/');
    const name = rest.join('/');
    if (!name || !Object.values(BUCKETS).includes(bucket)) {
      return res.status(404).json({ message: 'Not found' });
    }

    // Private docs: owner or admin only. Look up ownership via
    // verification_documents when possible; fall back to userId prefix.
    if (bucket === BUCKETS.VERIFICATION_DOCS) {
      const ownerPrefix = name.split('/')[0];
      const isOwner = ownerPrefix === req.user.id;
      if (!isOwner && !req.user.isAdmin) {
        const rows = await query(
          `select 1 from public.verification_documents
           where file_path = $1 and user_id = $2 limit 1`,
          [name, req.user.id]
        );
        if (!rows.length) return res.status(403).json({ message: 'Forbidden' });
      }
    }

    const buffer = await readObject(bucket, name);
    if (!buffer) return res.status(404).json({ message: 'File not found' });
    res.setHeader('Content-Type', mimeFor(name));
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.send(buffer);
  } catch (error) {
    console.error('File serve error:', error);
    res.status(500).json({ message: 'Failed to serve file' });
  }
});

// /api/cron/close-auctions — scheduler hook (Vercel Cron / external cron).
// Accepts GET (Vercel Cron) or POST. Vercel Cron sends
// `Authorization: Bearer $CRON_SECRET` automatically when the CRON_SECRET
// env var is set; external schedulers may use x-cron-secret instead.
// Runs the same close_due_auctions() path as the worker so auction
// completion works even without a persistent process.
const cronHandler = async (req, res) => {
  const secret = process.env.CRON_SECRET;
  const auth = req.headers.authorization || '';
  const provided = req.headers['x-cron-secret'] ||
    (auth.startsWith('Bearer ') ? auth.slice(7) : '');
  if (!secret || provided !== secret) {
    return res.status(401).json({ message: 'Unauthorized' });
  }
  try {
    const result = await closeDueAuctions();
    // Same pass also expires stale orders and flags overdue deadlines so
    // the cron path doesn't depend on the persistent worker being up.
    const ordersLib = require('../lib/orders');
    const ordersExpired = await ordersLib.expireOrders().catch((e) => {
      console.error('Cron order expiry error:', e?.message || e);
      return 0;
    });
    const deadlines = await ordersLib.processOrderDeadlines().catch((e) => {
      console.error('Cron deadline processing error:', e?.message || e);
      return { flagged: 0, reminded: 0 };
    });
    res.json({ ok: true, ...result, ordersExpired, ordersFlagged: deadlines.flagged, ordersReminded: deadlines.reminded });
  } catch (error) {
    console.error('Cron close-auctions error:', error);
    res.status(500).json({ message: 'Failed to close auctions' });
  }
};
router.get('/cron/close-auctions', cronHandler);
router.post('/cron/close-auctions', cronHandler);

// GET /api/statistics
router.get('/statistics', async (req, res) => {
  try {
    const [items, bids, users, payments] = await Promise.all([
      query(`select status, current_bid from public.items`),
      query(`select bid_amount from public.bids`),
      query(`select count(*)::int as c from public.profiles`),
      query(`select amount from public.payments where status = 'completed'`)
    ]);

    const totalBidsAmount = bids.reduce((s, b) => s + Number(b.bid_amount || 0), 0);
    const totalEarnings = payments.reduce((s, p) => s + Number(p.amount || 0), 0);

    res.json({
      itemsSold: items.filter((i) => i.status === 'sold' || i.status === 'delivered').length,
      itemsPending: items.filter((i) => i.status === 'active').length,
      itemsCancelled: items.filter((i) => i.status === 'cancelled').length,
      itemsDelivered: items.filter((i) => i.status === 'delivered').length,
      totalBids: bids.length,
      totalUsers: users[0]?.c ?? 0,
      totalEarnings,
      totalBidVolume: totalBidsAmount
    });
  } catch (error) {
    console.error('Get statistics error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// GET /api/top-sellers
router.get('/top-sellers', async (req, res) => {
  try {
    const rows = await query(
      `select i.seller_id, i.current_bid, p.username
       from public.items i
       left join public.profiles p on p.id = i.seller_id
       where i.seller_id is not null`
    );

    const bySeller = {};
    for (const item of rows) {
      const s = bySeller[item.seller_id] ||= {
        id: item.seller_id,
        username: item.username || 'Unknown',
        itemsListed: 0,
        totalValue: 0
      };
      s.itemsListed += 1;
      s.totalValue += Number(item.current_bid || 0);
    }

    const sellers = Object.values(bySeller)
      .filter((s) => s.itemsListed > 0)
      .sort((a, b) => b.totalValue - a.totalValue || b.itemsListed - a.itemsListed)
      .slice(0, 5)
      .map((s) => ({
        id: s.id,
        seller_name: s.username,
        username: `@${s.username.toLowerCase().replace(/\s/g, '')}`,
        itemsListed: s.itemsListed,
        totalValue: s.totalValue,
        imgSrc: null
      }));

    res.json(sellers);
  } catch (error) {
    console.error('Get top sellers error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// GET /api/users/profile — legacy alias of /api/auth/me
router.get('/users/profile', verifyToken, async (req, res) => {
  try {
    const user = await User.findById(req.user.id);
    if (!user) return res.status(404).json({ message: 'User not found' });
    res.json(user);
  } catch (error) {
    console.error('Get profile error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// GET /api/user/profile — legacy alias used by ListPage
router.get('/user/profile', verifyToken, async (req, res) => {
  try {
    const user = await User.findById(req.user.id);
    if (!user) return res.status(404).json({ message: 'User not found' });
    res.json(user);
  } catch (error) {
    console.error('Get profile error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// GET /api/users/:userId/items
router.get('/users/:userId/items', verifyToken, requireSelfOrAdmin('userId'), async (req, res) => {
  try {
    res.json(await Item.findBySellerId(req.params.userId));
  } catch (error) {
    console.error('Get user items error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// GET /api/users/:userId/bids — a user's own bid history
router.get('/users/:userId/bids', verifyToken, requireSelfOrAdmin('userId'), async (req, res) => {
  try {
    res.json(await Bid.findByUserId(req.params.userId));
  } catch (error) {
    console.error('Get user bids error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// PATCH /api/items/:id/status — close an auction (owner or admin).
// The winner is ALWAYS derived server-side from the bids table for
// 'sold'; client-supplied winnerId is ignored. For 'closed'/'cancelled'
// any stale winner_id is cleared so a cancelled auction can't retain a
// winner.
router.patch('/items/:id/status', verifyToken, async (req, res) => {
  try {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(req.params.id)) {
      return res.status(404).json({ message: 'Item not found' });
    }
    const { status } = req.body;
    const item = await Item.findById(req.params.id);
    if (!item) return res.status(404).json({ message: 'Item not found' });
    if (!(req.user.isAdmin || item.sellerId === req.user.id)) {
      return res.status(403).json({ message: 'Forbidden' });
    }
    if (!['active', 'closed', 'sold', 'cancelled', 'delivered'].includes(status)) {
      return res.status(400).json({ message: 'Invalid status' });
    }

    // Terminal auction states are one-way: a sold/closed/cancelled/delivered
    // listing can never be reopened or moved to another state (except
    // sold → delivered). Without this, an owner could resurrect a sold
    // auction, accept new bids and produce a second winner while an
    // order already exists for the first.
    const TERMINAL = ['sold', 'closed', 'cancelled', 'delivered'];
    if (TERMINAL.includes(item.status) && !(item.status === 'sold' && status === 'delivered')) {
      return res.status(409).json({ message: `Cannot change status of a ${item.status} listing` });
    }
    if (item.status !== 'active' && status === 'active') {
      return res.status(409).json({ message: 'Cannot reopen a finalized listing' });
    }

    // 'sold' goes through the SAME authoritative close_auction() used by
    // the worker — identical winner resolution, analytics and payment
    // initialization. Client-supplied winner ids are never consulted.
    if (status === 'sold') {
      const rows = await query(`select public.close_auction($1::uuid) as result`, [req.params.id]);
      const result = rows[0]?.result;
      if (result?.result === 'sold' || result?.result === 'closed') {
        realtime.publishAuctionClosed([result]).catch(() => {});
      }
      return res.json(await Item.findById(req.params.id));
    }

    // 'closed'/'cancelled'/'delivered'/'active' — direct status change.
    // winner_id is preserved only for 'delivered'; cleared otherwise so a
    // non-sold outcome can't retain a winner.
    await query(
      `update public.items
       set status = $1,
           winner_id = case when $1 = 'delivered' then winner_id else null end
       where id = $2`,
      [status, req.params.id]
    );
    // Post-commit realtime notification for the verified new status.
    realtime.publishStatusChange({ id: req.params.id, sellerId: item.sellerId }, status)
      .catch(() => {});
    res.json(await Item.findById(req.params.id));
  } catch (error) {
    console.error('Update item status error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

module.exports = router;
