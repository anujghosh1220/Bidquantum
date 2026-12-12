const express = require('express');
const router = express.Router();
const Bid = require('../models/Bid');
const Item = require('../models/Item');
const UserAnalytics = require('../models/UserAnalytics');
const { serializeBid, serializeItem } = require('../lib/serialize');
const { verifyToken } = require('../middleware/auth');
const realtime = require('../lib/realtime');

// Map place_bid() error prefixes to HTTP responses.
const BID_ERROR_MAP = {
  ITEM_NOT_FOUND: [404, 'Auction not found'],
  AUCTION_NOT_FOUND: [404, 'Auction not found'],
  AUCTION_CLOSED: [409, 'This auction is closed'],
  SELLER_CANNOT_BID: [403, 'Sellers cannot bid on their own items'],
  BID_TOO_LOW: [400, 'Bid amount is too low'],
  BID_INCREMENT_TOO_SMALL: [400, 'Bid does not meet the minimum increment'],
  INVALID_BID_AMOUNT: [400, 'Invalid bid amount'],
  UNAUTHENTICATED: [401, 'Authentication required'],
  FORBIDDEN: [403, 'Forbidden']
};

const bidErrorResponse = (error, res) => {
  const message = error?.message || '';
  const prefix = message.split(':')[0].trim();
  const [status, fallback] = BID_ERROR_MAP[prefix] || [400, message || 'Bid rejected'];
  const detail = message.includes(':') ? message.split(':').slice(1).join(':').trim() : fallback;
  return res.status(status).json({
    message: detail || fallback,
    code: prefix,
    error: prefix
  });
};

// GET /api/bids — all bids (used by SellerDashboard, LiveAuctions).
// The router is mounted at /api, so both '/' (i.e. /api) and the explicit
// '/bids' alias are served by the same handler.
const listAllBids = async (req, res) => {
  try {
    res.json(await Bid.findAll());
  } catch (error) {
    console.error('Get all bids error:', error);
    res.status(500).json({ message: 'Server error' });
  }
};
router.get('/', listAllBids);
router.get('/bids', listAllBids);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// GET /api/items/:itemId/bids
router.get('/items/:itemId/bids', async (req, res) => {
  try {
    if (!UUID_RE.test(req.params.itemId)) return res.status(404).json({ message: 'Auction not found' });
    res.json(await Bid.findByItemId(req.params.itemId));
  } catch (error) {
    console.error('Get bids error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// POST /api/items/:itemId/bids — atomic bid via place_bid() Postgres function.
// The user id ALWAYS comes from the verified JWT, never the request body.
// place_bid() runs in a single DB transaction with row locking, so
// simultaneous bids serialize correctly and exactly one leader exists.
router.post('/items/:itemId/bids', verifyToken, async (req, res) => {
  try {
    const itemId = req.params.itemId;
    if (!UUID_RE.test(itemId)) {
      return res.status(404).json({ message: 'Auction not found', code: 'ITEM_NOT_FOUND' });
    }
    const bidAmount = parseFloat(req.body.bidAmount ?? req.body.amount);

    if (isNaN(bidAmount)) {
      return res.status(400).json({ message: 'Invalid bid amount', code: 'INVALID_BID_AMOUNT' });
    }

    // Snapshot the current leader for the outbid notification.
    const before = await Bid.findHighestBid(itemId).catch(() => null);

    const result = await Bid.placeBid(itemId, req.user.id, bidAmount);
    const bid = serializeBid(result.bid);
    const item = serializeItem(result.item);

    // Post-commit side effects — best-effort, never fail the bid.
    const previousHighBidderId = before?.userId && before.userId !== req.user.id
      ? before.userId : null;
    realtime.publishNewBid({ item: result.item, bid: result.bid, previousHighBidderId })
      .catch(() => {});
    UserAnalytics.updateUserAnalytics(req.user.id, false, bidAmount).catch(() => {});

    res.status(201).json({
      message: 'Bid placed successfully',
      bid,
      item
    });
  } catch (error) {
    console.error('Place bid error:', error);
    if (error?.message && /^[A-Z_]+:/.test(error.message)) {
      return bidErrorResponse(error, res);
    }
    res.status(500).json({ message: 'Server error' });
  }
});

module.exports = { router, bidErrorResponse };
