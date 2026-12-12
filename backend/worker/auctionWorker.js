// Auction completion worker.
//
// Runs close_due_auctions() on an interval, resolves winners, and publishes
// Ably events. This MUST run as a persistent process (or be invoked by an
// external scheduler hitting /api/cron/close-auctions) — never rely on a
// Vercel serverless function's lifetime for auction closing.
//
// Local dev / dedicated host:   npm run worker   (backend/)
// Vercel Cron alternative:      vercel.json crons -> GET /api/cron/close-auctions
//   guarded by CRON_SECRET.

require('dotenv').config();
const { query } = require('../config/db');
const realtime = require('../lib/realtime');
const orders = require('../lib/orders');

const INTERVAL_MS = Number(process.env.AUCTION_WORKER_INTERVAL_MS || 15000);
const DRY_RUN = process.env.AUCTION_WORKER_DRY_RUN === '1';

// One pass: close every due auction, publish events. Returns closed count.
const runOnce = async () => {
  const rows = await query(`select public.close_due_auctions() as closed`);
  const closed = rows[0]?.closed || [];

  if (closed.length && !DRY_RUN) {
    await realtime.publishAuctionClosed(closed);
  }
  return closed;
};

// Order maintenance pass — expires stale awaiting_fulfillment orders and
// flags overdue collection/dispatch/receipt deadlines for admin review.
// Idempotent (FOR UPDATE SKIP LOCKED + event dedupe) and safe under
// concurrent workers.
const runOrderMaintenance = async () => {
  if (DRY_RUN) return 0;
  const expired = await orders.expireOrders();
  const deadlines = await orders.processOrderDeadlines();
  return expired + deadlines.flagged + deadlines.reminded;
};

// HTTP-callable variant for cron endpoints (same code path).
const closeDueAuctions = async () => {
  const closed = await runOnce();
  return { closed: closed.length, auctions: closed };
};

if (require.main === module) {
  const ONCE = process.argv.includes('--once');
  let timer = null;
  let stopping = false;

  const tick = async () => {
    if (stopping) return;
    try {
      const closed = await runOnce();
      const expired = await runOrderMaintenance();
      // Heartbeat log — also serves as a crude health signal for monitors
      // tailing stdout. No secrets are logged.
      console.log(`[auction-worker] tick ok ${new Date().toISOString()} closed=${closed.length} ordersExpired=${expired}`);
      if (closed.length) {
        console.log(`[auction-worker] closed ${closed.length} auction(s):`,
          closed.map((c) => `${c.itemId} -> ${c.result}`).join(', '));
      }
    } catch (err) {
      console.error('[auction-worker] tick failed:', err?.message || err);
    }
  };

  const shutdown = async (signal) => {
    if (stopping) return;
    stopping = true;
    console.log(`[auction-worker] ${signal} received — shutting down`);
    if (timer) clearInterval(timer);
    // Drain the pool so in-flight queries finish and sockets close cleanly.
    try {
      const { getPool } = require('../config/db');
      if (getPool()) await getPool().end();
    } catch (_) {}
    process.exit(0);
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  console.log(`[auction-worker] starting (interval ${INTERVAL_MS}ms, dryRun=${DRY_RUN}, once=${ONCE})`);
  if (ONCE) {
    tick().finally(() => process.exit(0));
  } else {
    tick();
    timer = setInterval(tick, INTERVAL_MS);
    timer.unref?.();
  }
}

module.exports = { runOnce, closeDueAuctions, runOrderMaintenance };
