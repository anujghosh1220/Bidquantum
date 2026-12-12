const express = require('express');
const router = express.Router();
const UserAnalytics = require('../models/UserAnalytics');
const Item = require('../models/Item');
const { verifyToken, requireAdmin } = require('../middleware/auth');

// All analytics endpoints require auth; :userId must be self or admin.
const selfOrAdmin = (req, res, next) => {
  if (req.user.isAdmin || req.params.userId === req.user.id) return next();
  return res.status(403).json({ message: 'Forbidden' });
};

router.use(verifyToken);

// Get bid recommendation for a user on a specific item
router.get('/recommendation/:userId/:itemId', selfOrAdmin, async (req, res) => {
  try {
    const { userId, itemId } = req.params;
    const item = await Item.findById(itemId);
    if (!item) return res.status(404).json({ message: 'Item not found' });

    const recommendation = await UserAnalytics.getBidRecommendation(
      userId,
      parseFloat(item.currentBid),
      parseFloat(item.predictedStartingPrice)
    );
    res.json(recommendation);
  } catch (error) {
    console.error('Error getting recommendation:', error);
    res.status(500).json({ message: 'Error getting recommendation' });
  }
});

// Get predictions for all items for a specific user
router.get('/predictions/:userId', selfOrAdmin, async (req, res) => {
  try {
    const { userId } = req.params;
    const items = await Item.findAll();
    const predictions = {};
    for (const item of items) {
      try {
        const recommendation = await UserAnalytics.getBidRecommendation(
          userId,
          parseFloat(item.currentBid),
          parseFloat(item.predictedStartingPrice)
        );
        predictions[item.id] = recommendation.recommendedBid;
      } catch (_) {
        predictions[item.id] = item.predictedStartingPrice;
      }
    }
    res.json(predictions);
  } catch (error) {
    console.error('Error getting predictions:', error);
    res.status(500).json({ message: 'Error getting predictions' });
  }
});

// Get user analytics
router.get('/user/:userId', selfOrAdmin, async (req, res) => {
  try {
    const analytics = await UserAnalytics.getUserAnalytics(req.params.userId);
    if (!analytics) {
      return res.json({
        message: 'No analytics data available',
        totalBids: 0, wonBids: 0, lostBids: 0, winRate: 0
      });
    }
    res.json(analytics);
  } catch (error) {
    console.error('Error getting user analytics:', error);
    res.status(500).json({ message: 'Error getting user analytics' });
  }
});

// Update user analytics after a bid (self or admin only)
router.post('/update/:userId', selfOrAdmin, async (req, res) => {
  try {
    const { wonBid = false, bidAmount = 0 } = req.body;
    const updated = await UserAnalytics.updateUserAnalytics(
      req.params.userId, !!wonBid, parseFloat(bidAmount) || 0
    );
    res.json(updated);
  } catch (error) {
    console.error('Error updating user analytics:', error);
    res.status(500).json({ message: 'Error updating user analytics' });
  }
});

// Get user bidding history summary
router.get('/history/:userId', selfOrAdmin, async (req, res) => {
  try {
    const analytics = await UserAnalytics.getUserAnalytics(req.params.userId);
    if (!analytics) {
      return res.json({ history: [], message: 'No bidding history available' });
    }
    res.json({
      totalBids: analytics.totalBids,
      wonBids: analytics.wonBids,
      lostBids: analytics.lostBids,
      winRate: analytics.winRate,
      averageBidAmount: analytics.averageBidAmount,
      aggressivenessScore: analytics.aggressivenessScore
    });
  } catch (error) {
    console.error('Error getting bidding history:', error);
    res.status(500).json({ message: 'Error getting bidding history' });
  }
});

module.exports = router;
