// Ably realtime layer — server-side publishing + token auth.
// The API key stays server-side; browsers receive short-lived tokens.
// Clients can only SUBSCRIBE; all publishes originate here after DB commits.
//
// Event names (dot convention):
//   bid.placed          — committed on marketplace + auction:<id> (+seller:)
//   auction.outbid      — private user:<prevLeader> notification
//   auction.updated     — item created/edited/deleted/status change/payment
//   auction.closed      — authoritative close (sold or unsold), any path
//   auction.sold        — close resolved with a winner
//   auction.cancelled   — manual cancel transition
//   auction.won         — private user:<winner> notification
//   payment.completed   — private user:<payer> + seller:<seller> (verified only)
//
// Channels: marketplace (public), auction:<itemId>, user:<userId>,
// seller:<sellerId>. Postgres is the only source of truth — every event is
// a notification to refetch, never data to trust.

const ABLY_KEY = process.env.ABLY_API_KEY;

const CHANNELS = {
  MARKETPLACE: 'marketplace',          // public item-change feed
  auction: (itemId) => `auction:${itemId}`,
  user: (userId) => `user:${userId}`,
  seller: (sellerId) => `seller:${sellerId}`
};

// Real Ably keys look like `<appId>.<keyId>:<keySecret>` — appId/keyId are
// alphanumeric, the secret is base64-ish. Anything else (empty, docs
// placeholders like "your-app-id.key-id:your-key-secret") is treated as
// unconfigured so the app degrades cleanly instead of erroring per-call.
const KEY_PATTERN = /^[A-Za-z0-9]{4,}\.[A-Za-z0-9]{8,}:[A-Za-z0-9+/=_-]{8,}$/;
const PLACEHOLDER_PATTERN = /your[-_]|placeholder|example|xxx|<|>|\.\.\./i;

const isConfigured = () =>
  Boolean(ABLY_KEY) && KEY_PATTERN.test(ABLY_KEY) && !PLACEHOLDER_PATTERN.test(ABLY_KEY);

let restClient = null;
const getRest = () => {
  if (!isConfigured()) return null;
  if (!restClient) {
    const Ably = require('ably');
    restClient = new Ably.Rest(ABLY_KEY);
  }
  return restClient;
};

// Publish an event to one or more channels. Never throws — realtime is
// best-effort notification, the DB is the source of truth.
const publish = async (channels, event, data) => {
  const client = getRest();
  if (!client) return false;
  const names = Array.isArray(channels) ? channels : [channels];
  try {
    await Promise.all(names.map((c) => client.channels.get(c).publish(event, data)));
    return true;
  } catch (err) {
    console.error('Ably publish error:', err?.message || err);
    return false;
  }
};

const itemIdOf = (item) => item?.id ?? item?.itemId;
const sellerIdOf = (item) => item?.seller_id ?? item?.sellerId ?? null;

// Notify that an item changed (created, edited, deleted, status change).
const publishItemUpdate = (item, extra = {}) => {
  const channels = [CHANNELS.MARKETPLACE];
  const id = itemIdOf(item);
  if (id) channels.push(CHANNELS.auction(id));
  const sellerId = sellerIdOf(item);
  if (sellerId) channels.push(CHANNELS.seller(sellerId));
  return publish(channels, 'auction.updated', {
    itemId: id,
    ...extra
  });
};

// Notify that a new bid was committed (call ONLY after the DB transaction
// returns — place_bid() is atomic, so reaching this point means it committed).
const publishNewBid = async ({ item, bid, previousHighBidderId }) => {
  const channels = [CHANNELS.MARKETPLACE, CHANNELS.auction(item.id)];
  const sellerId = sellerIdOf(item);
  if (sellerId) channels.push(CHANNELS.seller(sellerId));
  await publish(channels, 'bid.placed', {
    itemId: item.id,
    bidId: bid.id,
    amount: Number(bid.bid_amount ?? bid.bidAmount),
    username: bid.username,
    userId: bid.user_id ?? bid.userId,
    currentBid: Number(item.current_bid ?? item.currentBid),
    bidTime: bid.bid_time ?? bid.bidTime
  });
  // Outbid notification to the previous leader (private channel).
  const bidderId = bid.user_id ?? bid.userId;
  if (previousHighBidderId && previousHighBidderId !== bidderId) {
    await publish(CHANNELS.user(previousHighBidderId), 'auction.outbid', {
      itemId: item.id,
      itemTitle: item.title,
      newAmount: Number(bid.bid_amount ?? bid.bidAmount)
    });
  }
};

// Notify auction completion results from close_auction()/close_due_auctions()
// (single authoritative close path). Emits auction.closed always, plus
// auction.sold when a winner was resolved and auction.won privately.
const publishAuctionClosed = async (closed) => {
  for (const c of closed || []) {
    const channels = [CHANNELS.MARKETPLACE, CHANNELS.auction(c.itemId)];
    if (c.sellerId) channels.push(CHANNELS.seller(c.sellerId));
    await publish(channels, 'auction.closed', {
      itemId: c.itemId,
      title: c.title,
      result: c.result,
      winnerId: c.winnerId,
      winnerUsername: c.winnerUsername,
      winningBid: c.winningBid ? Number(c.winningBid) : null
    });
    if (c.result === 'sold') {
      await publish(channels, 'auction.sold', {
        itemId: c.itemId,
        title: c.title,
        winnerId: c.winnerId,
        winnerUsername: c.winnerUsername,
        winningBid: c.winningBid ? Number(c.winningBid) : null
      });
    }
    if (c.winnerId) {
      await publish(CHANNELS.user(c.winnerId), 'auction.won', {
        itemId: c.itemId,
        title: c.title,
        winningBid: c.winningBid ? Number(c.winningBid) : null
      });
    }
  }
};

// Notify a manual status transition that did NOT go through close_auction()
// (cancelled / closed-without-sale / delivered / re-activated). The status
// value comes from the verified DB write, never the client payload.
const publishStatusChange = (item, status) => {
  const id = itemIdOf(item);
  const channels = [CHANNELS.MARKETPLACE];
  if (id) channels.push(CHANNELS.auction(id));
  const sellerId = sellerIdOf(item);
  if (sellerId) channels.push(CHANNELS.seller(sellerId));
  const event = status === 'cancelled' ? 'auction.cancelled'
    : status === 'closed' ? 'auction.closed' : 'auction.updated';
  return publish(channels, event, { itemId: id, status });
};

// Notify a verified payment completion. Call ONLY after the DB transaction
// that flipped payments.status to 'completed' has committed, and only when
// this code path performed the transition (idempotent replays must not
// republish). Amounts come from the payments row, never the client.
const publishPaymentCompleted = ({ userId, itemId, amount, currency, sellerId }) => {
  const channels = [];
  if (userId) channels.push(CHANNELS.user(userId));
  if (sellerId) channels.push(CHANNELS.seller(sellerId));
  if (itemId) channels.push(CHANNELS.auction(itemId));
  channels.push(CHANNELS.MARKETPLACE);
  if (!channels.length) return Promise.resolve(false);
  return publish(channels, 'payment.completed', {
    itemId: itemId || null,
    amount: amount != null ? Number(amount) : null,
    currency: currency || 'usd'
  });
};

// Build the subscribe-only capability map for a user. Pure — exported for
// tests. Anonymous visitors get the public feeds only; authenticated users
// additionally get their own private user:/seller: channels. Publishing is
// NEVER granted to clients.
const capabilityFor = (user) => {
  const capability = {
    [CHANNELS.MARKETPLACE]: ['subscribe'],
    'auction:*': ['subscribe']
  };
  if (user?.id) {
    capability[`user:${user.id}`] = ['subscribe'];
    capability[`seller:${user.id}`] = ['subscribe'];
  }
  return capability;
};

// Build an Ably tokenRequest for an authenticated user (async).
const tokenRequestFor = async (user) => {
  const client = getRest();
  if (!client) return null;
  return client.auth.requestToken({
    ...(user?.id ? { clientId: String(user.id) } : {}),
    capability: JSON.stringify(capabilityFor(user)),
    ttl: 60 * 60 * 1000 // 1h
  });
};

module.exports = {
  CHANNELS, isConfigured, publish, capabilityFor,
  publishItemUpdate, publishNewBid, publishAuctionClosed,
  publishStatusChange, publishPaymentCompleted, tokenRequestFor
};
