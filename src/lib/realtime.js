// Ably realtime client — subscribe-only.
//
// Auth: the backend issues short-lived tokenRequests via
// GET /api/realtime/token (requires the app JWT). Clients NEVER publish —
// all events originate server-side after DB commits.
//
// Usage:
//   import { onAuctionEvent, onMarketplaceEvent, onUserEvent } from '../lib/realtime';
//   const off = onAuctionEvent(itemId, (msg) => { ... });   // returns unsubscribe
//
// Realtime messages are notifications of committed DB changes — always
// refetch authoritative data rather than trusting payload values.

import * as Ably from 'ably';
import { API_BASE_URL } from './api';
import { getToken } from './auth';

const PUBLIC_KEY = process.env.REACT_APP_ABLY_KEY;

let realtime = null;
let starting = null;
const connectionListeners = new Set();
let wasConnected = false;

const ensureClient = () => {
  if (realtime) return realtime;
  if (!PUBLIC_KEY) return null;
  if (!starting) {
    starting = (async () => {
      // Warm the token endpoint once so auth failures surface early.
      realtime = new Ably.Realtime({
        key: PUBLIC_KEY,
        authCallback: (tokenParams, callback) => {
          const token = getToken();
          // Anonymous visitors still get a subscribe-only marketplace token.
          fetch(`${API_BASE_URL}/api/realtime/token`, {
            headers: token ? { Authorization: `Bearer ${token}` } : {}
          })
            .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`token ${r.status}`))))
            .then((tokenRequest) => callback(null, tokenRequest))
            .catch((err) => callback(err.message || 'auth failed', null));
        },
        // Tokens last 1h; ask Ably to refresh well before expiry.
        authCallbackTimeout: 10000,
        disconnectedRetryTimeout: 15000,
        suspendedRetryTimeout: 30000
      });

      realtime.connection.on('connected', () => {
        if (wasConnected) {
          // Reconnect after a drop — notify listeners so pages refetch
          // authoritative state (Ably does not replay missed messages).
          connectionListeners.forEach((cb) => { try { cb(); } catch (_) { /* noop */ } });
        }
        wasConnected = true;
      });
      return realtime;
    })();
  }
  return starting;
};

// Subscribe to a channel; cb receives { event, data } for every message.
// Returns an unsubscribe function (safe to call in effect cleanup).
const subscribe = (channelName, cb) => {
  let cancelled = false;
  let channel = null;
  // ensureClient() returns null when REACT_APP_ABLY_KEY is unset — wrap in
  // Promise.resolve so .then never crashes the calling component.
  Promise.resolve(ensureClient()).then((rt) => {
    if (!rt || cancelled) return;
    channel = rt.channels.get(channelName);
    channel.subscribe((message) => {
      try { cb({ event: message.name, data: message.data }); } catch (_) { /* noop */ }
    });
  }).catch(() => {});
  return () => {
    cancelled = true;
    if (channel) channel.unsubscribe().catch(() => {});
  };
};

// Public marketplace feed: item-updated, bid-placed, auction-closed.
export const onMarketplaceEvent = (cb) => subscribe('marketplace', cb);

// Per-auction channel: item-updated, bid-placed, auction-closed.
export const onAuctionEvent = (itemId, cb) => subscribe(`auction:${itemId}`, cb);

// Private user channel: outbid, auction-won (requires auth token).
export const onUserEvent = (userId, cb) => subscribe(`user:${userId}`, cb);

// Seller channel: seller-scoped events.
export const onSellerEvent = (sellerId, cb) => subscribe(`seller:${sellerId}`, cb);

// Fires when the connection recovers after a drop — use to refetch data.
export const onRealtimeReconnect = (cb) => {
  connectionListeners.add(cb);
  return () => connectionListeners.delete(cb);
};

export const realtimeConfigured = () => Boolean(PUBLIC_KEY);
