// No DATABASE_URL is set in tests — db.query throws "not configured",
// which getUserAnalytics handles as "no analytics".

const { test } = require('node:test');
const assert = require('node:assert');
const UserAnalytics = require('../models/UserAnalytics');

test('insufficient history hides recommendation', async () => {
  const rec = await UserAnalytics.getBidRecommendation('nonexistent-user', 100, 80);
  assert.strictEqual(rec.showRecommendation, false);
});

test('calculateAggressivenessScore stays within 0-100', () => {
  assert.strictEqual(UserAnalytics.calculateAggressivenessScore(0, 0, 0), 50);
  for (const [t, w, a] of [[10, 10, 50000], [10, 0, 100], [3, 1, 999999]]) {
    const s = UserAnalytics.calculateAggressivenessScore(t, w, a);
    assert.ok(s >= 0 && s <= 100, `score ${s} out of range`);
  }
});

test('calculateRecommendation returns a bounded bid', () => {
  const analytics = {
    winRate: 0.5, aggressivenessScore: 50,
    averageBidAmount: 1000, wonBids: 5, lostBids: 5,
    totalBids: 10
  };
  const rec = UserAnalytics.calculateRecommendation(analytics, 1000, 800);
  assert.strictEqual(rec.showRecommendation, true);
  assert.ok(rec.recommendedBid >= 1100); // at least currentBid + 100
  assert.ok(rec.recommendedBid <= 1600); // capped at 2x predicted start
  assert.ok(rec.confidence >= 30 && rec.confidence <= 100);
});
