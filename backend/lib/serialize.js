// Serializers: map Postgres (snake_case) rows to the camelCase JSON shape
// the existing React frontend already consumes.

const num = (v) => (v === null || v === undefined ? v : Number(v));

const serializeProfile = (p) => {
  if (!p) return p;
  return {
    id: p.id,
    _id: p.id,
    legacyId: p.legacy_id ?? null,
    username: p.username,
    email: p.email,
    city: p.city,
    phone: p.phone,
    profilePicture: p.profile_picture,
    profilePhoto: p.profile_picture,
    isAdmin: !!p.is_admin,
    role: p.role,
    verificationStatus: p.verification_status,
    stripeAccountId: p.stripe_account_id,
    sellerStatus: p.seller_status,
    createdAt: p.created_at,
    updatedAt: p.updated_at
  };
};

const serializeItem = (i) => {
  if (!i) return i;
  return {
    id: i.id,
    _id: i.id,
    legacyId: i.legacy_id ?? null,
    title: i.title,
    sellerId: i.seller_id,
    sellerName: i.seller_name || i.sellerUsername || null,
    sellerUsername: i.sellerUsername || i.seller_name || null,
    itemDetail: i.item_detail,
    description: i.item_detail,
    hearts: i.hearts,
    startingPrice: num(i.starting_price ?? i.predicted_starting_price),
    currentBid: num(i.current_bid),
    previousBid: num(i.previous_bid),
    productDetails: i.product_details,
    predictedStartingPrice: num(i.predicted_starting_price),
    image: i.image_url,
    imageUrl: i.image_url,
    status: i.status,
    winnerId: i.winner_id,
    listDate: i.list_date,
    endTime: i.end_time,
    // Fulfillment configuration — public-safe fields only. pickup_address
    // and pickup_instructions stay private until an order is confirmed
    // (served through the order endpoints to the parties only).
    fulfillmentMethods: Array.isArray(i.fulfillment_methods) ? i.fulfillment_methods : (i.fulfillment_methods ? [i.fulfillment_methods] : null),
    deliveryFee: num(i.delivery_fee ?? 0),
    deliveryNotes: i.delivery_notes || null,
    estimatedDeliveryDays: i.estimated_delivery_days ?? null,
    deliveryRegions: i.delivery_regions || null,
    createdAt: i.created_at,
    updatedAt: i.updated_at
  };
};

const serializeBid = (b) => {
  if (!b) return b;
  return {
    id: b.id,
    _id: b.id,
    legacyId: b.legacy_id ?? null,
    itemId: b.item_id,
    userId: b.user_id,
    username: b.username || b.bidderUsername || 'Anonymous',
    bidderUsername: b.username || b.bidderUsername || 'Anonymous',
    bidAmount: num(b.bid_amount),
    bidTime: b.bid_time,
    paymentStatus: b.payment_status,
    paymentIntentId: b.payment_intent_id,
    itemTitle: b.itemTitle || null,
    itemImage: b.itemImage || null,
    createdAt: b.bid_time
  };
};

const serializeAnalytics = (a) => {
  if (!a) return a;
  return {
    id: a.id,
    userId: a.user_id,
    totalBids: a.total_bids,
    wonBids: a.won_bids,
    lostBids: a.lost_bids,
    averageWinAmount: num(a.average_win_amount),
    averageBidAmount: num(a.average_bid_amount),
    winRate: num(a.win_rate),
    aggressivenessScore: num(a.aggressiveness_score),
    lastUpdated: a.last_updated
  };
};

const serializePayment = (p) => {
  if (!p) return p;
  return {
    id: p.id,
    paymentIntentId: p.payment_intent_id,
    userId: p.user_id,
    itemId: p.item_id,
    itemTitle: p.item_title || null,
    amount: num(p.amount),
    currency: p.currency,
    status: p.status,
    paymentType: p.payment_type,
    metadata: p.metadata,
    createdAt: p.created_at,
    processedAt: p.processed_at,
    refundId: p.refund_id,
    refundedAt: p.refunded_at
  };
};

module.exports = { serializeProfile, serializeItem, serializeBid, serializeAnalytics, serializePayment, num };
