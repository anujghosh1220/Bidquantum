const { query } = require('../config/db');
const { serializeAnalytics } = require('../lib/serialize');

class UserAnalytics {
  static async getUserAnalytics(userId) {
    try {
      const rows = await query(
        `select * from public.user_analytics where user_id = $1 limit 1`,
        [userId]
      );
      return rows[0] ? serializeAnalytics(rows[0]) : null;
    } catch (error) {
      console.error('Error getting user analytics:', error);
      return null;
    }
  }

  static async updateUserAnalytics(userId, wonBid = false, bidAmount = 0) {
    const analytics = await this.getUserAnalytics(userId);
    const wonBids = (analytics?.wonBids || 0) + (wonBid ? 1 : 0);
    const lostBids = (analytics?.lostBids || 0) + (wonBid ? 0 : 1);
    const totalBids = (analytics?.totalBids || 0) + 1;
    const avgBid = ((analytics?.averageBidAmount || 0) * (analytics?.totalBids || 0) + bidAmount) / totalBids;
    const winRate = totalBids > 0 ? wonBids / totalBids : 0;
    const aggressivenessScore = this.calculateAggressivenessScore(totalBids, wonBids, bidAmount);

    await query(
      `insert into public.user_analytics
         (user_id, total_bids, won_bids, lost_bids, average_bid_amount, win_rate, aggressiveness_score, last_updated)
       values ($1,$2,$3,$4,$5,$6,$7, now())
       on conflict (user_id) do update set
         total_bids = excluded.total_bids,
         won_bids = excluded.won_bids,
         lost_bids = excluded.lost_bids,
         average_bid_amount = excluded.average_bid_amount,
         win_rate = excluded.win_rate,
         aggressiveness_score = excluded.aggressiveness_score,
         last_updated = now()`,
      [userId, totalBids, wonBids, lostBids, avgBid, winRate, aggressivenessScore]
    );
    return this.getUserAnalytics(userId);
  }

  static calculateAggressivenessScore(totalBids, wonBids, bidAmount) {
    if (totalBids === 0) return 50;
    const winRate = wonBids / totalBids;
    let aggressiveness = (1 - winRate) * 100;
    if (bidAmount > 10000) aggressiveness += 10;
    else if (bidAmount < 5000) aggressiveness -= 10;
    return Math.max(0, Math.min(100, aggressiveness));
  }

  static async getBidRecommendation(userId, currentBid, predictedStartingPrice) {
    const analytics = await this.getUserAnalytics(userId);
    if (!analytics || analytics.totalBids < 3) {
      return { showRecommendation: false, reason: 'Insufficient bidding history' };
    }
    return this.calculateRecommendation(analytics, currentBid, predictedStartingPrice);
  }

  static calculateRecommendation(analytics, currentBid, predictedStartingPrice) {
    const { winRate, aggressivenessScore } = analytics;
    let recommendedBid = currentBid;
    let confidence = 0;
    let strategy = '';

    if (winRate > 0.7) {
      strategy = 'conservative';
      recommendedBid = currentBid * 1.05;
      confidence = 85;
    } else if (winRate > 0.4) {
      strategy = 'balanced';
      recommendedBid = currentBid * 1.10;
      confidence = 70;
    } else {
      strategy = 'aggressive';
      recommendedBid = currentBid * 1.15;
      confidence = 60;
    }

    if (aggressivenessScore > 70) {
      recommendedBid = currentBid * 1.08;
      strategy = 'moderated_aggressive';
    } else if (aggressivenessScore < 30) {
      recommendedBid = currentBid * 1.12;
      strategy = 'encouraged_conservative';
    }

    const maxReasonableBid = (predictedStartingPrice || currentBid) * 2;
    if (recommendedBid > maxReasonableBid) {
      recommendedBid = maxReasonableBid;
      confidence -= 20;
    }

    const minBid = currentBid + 100;
    if (recommendedBid < minBid) recommendedBid = minBid;

    return {
      showRecommendation: true,
      recommendedBid: Math.round(recommendedBid),
      confidence: Math.max(30, confidence),
      strategy,
      reasoning: this.generateReasoning(analytics, strategy),
      userStats: {
        totalBids: analytics.totalBids,
        wonBids: analytics.wonBids,
        lostBids: analytics.lostBids,
        winRate: Math.round(winRate * 100)
      }
    };
  }

  static generateReasoning(analytics, strategy) {
    const { winRate } = analytics;
    const winPercentage = Math.round(winRate * 100);
    switch (strategy) {
      case 'conservative':
        return `Based on your ${winPercentage}% win rate, a conservative approach maintains your success rate.`;
      case 'balanced':
        return `Your ${winPercentage}% win rate suggests a balanced bidding strategy.`;
      case 'aggressive':
        return `With a ${winPercentage}% win rate, consider more aggressive bidding to improve results.`;
      case 'moderated_aggressive':
        return `You tend to bid aggressively. Moderating your approach could improve your ${winPercentage}% win rate.`;
      case 'encouraged_conservative':
        return `You're quite conservative. A slightly more aggressive approach might improve your ${winPercentage}% win rate.`;
      default:
        return 'Personalized recommendation based on your bidding history.';
    }
  }
}

module.exports = UserAnalytics;
