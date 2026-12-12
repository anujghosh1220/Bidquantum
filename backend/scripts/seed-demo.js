#!/usr/bin/env node
/**
 * BidQuantum demo-data seed (Supabase Postgres).
 *
 * Populates the database with ~34 realistic listings, seller + bidder
 * accounts, bid histories and derived analytics. Idempotent: demo rows are
 * flagged with is_demo=true and are deleted/recreated on each run.
 * Real user data is never touched.
 *
 * Images are served from the frontend's public/auction-images directory
 * (populated by fetch-demo-images.js); attribution lives in manifest.json.
 *
 * Prerequisites:
 *   - backend/.env with DATABASE_URL
 *   - migrations applied (npm run migrate)
 *   - public/auction-images populated (run fetch-demo-images.js first)
 *
 * Usage:
 *   node scripts/seed-demo.js            # seed (safe to re-run)
 *   node scripts/seed-demo.js --dry-run  # print plan, write nothing
 *   node scripts/seed-demo.js --cleanup  # remove ONLY demo records
 *
 * Demo accounts use email <key>@demo.bidquantum.app and password
 * $DEMO_USER_PASSWORD (default 'DemoPass123!'). DEV ONLY — never run
 * against production.
 */

const fs = require('fs');
const path = require('path');

try { require('dotenv').config({ path: path.join(__dirname, '../.env') }); } catch (_) {}

const { query, transaction, isConfigured } = require('../config/db');
const { hashPassword } = require('../lib/auth');
const { SELLERS, BIDDERS, ITEMS } = require('./demo-data');

const IMAGE_DIR = path.join(__dirname, '../../public/auction-images');
const MANIFEST_PATH = path.join(IMAGE_DIR, 'manifest.json');
const CLEANUP = process.argv.includes('--cleanup');
const DRY_RUN = process.argv.includes('--dry-run');
const PASSWORD = process.env.DEMO_USER_PASSWORD || 'DemoPass123!';
const EMAIL_DOMAIN = 'demo.bidquantum.app';

const BID_COUNTS = {
  intense: [18, 28], competitive: [8, 14], single: [1, 2],
  none: [0, 0], ending_soon: [4, 8], ended: [10, 20], cancelled: [0, 2]
};

const rand = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;
const pick = (arr) => arr[rand(0, arr.length - 1)];
const increment = (amount) => Math.max(1, Math.round(amount * 0.05 * 100) / 100);

function requireDb() {
  if (!isConfigured()) {
    console.error('DATABASE_URL not set. Add it to backend/.env.');
    process.exit(1);
  }
}

async function ensureDemoUser(email, username, profile, isAdmin = false) {
  // Reuse an existing profile with this email (handles re-runs).
  const existing = await query(
    `select id from public.profiles where lower(email) = lower($1) limit 1`,
    [email]
  );
  if (existing.length) {
    await query(
      `update public.profiles set
         username = $2, city = $3, role = $4, verification_status = $5,
         verified_at = $6, is_demo = true, is_admin = $7
       where id = $1`,
      [existing[0].id, username, profile.city, profile.role,
       profile.verificationStatus, profile.verifiedAt || null, isAdmin]
    );
    return existing[0].id;
  }

  const passwordHash = await hashPassword(PASSWORD);
  const rows = await query(
    `insert into public.profiles
       (username, email, password_hash, city, role, verification_status,
        verified_at, is_demo, is_admin, email_verified_at)
     values ($1,$2,$3,$4,$5,$6,$7,true,$8, now())
     returning id`,
    [username, email, passwordHash, profile.city, profile.role,
     profile.verificationStatus, profile.verifiedAt || null, isAdmin]
  );
  return rows[0].id;
}

function loadImageMap() {
  if (!fs.existsSync(MANIFEST_PATH)) return {};
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
  const map = {};
  for (const [slug, meta] of Object.entries(manifest)) {
    const file = path.join(IMAGE_DIR, path.basename(meta.file));
    if (fs.existsSync(file)) map[slug] = `/auction-images/${path.basename(meta.file)}`;
  }
  return map;
}

function buildBidPlan(item, bidderProfiles, now) {
  const [lo, hi] = BID_COUNTS[item.scenario] || [0, 0];
  const count = rand(lo, hi);
  if (count === 0) return { bids: [], winner: null };

  const endTime = item.endInHours == null ? null : new Date(now.getTime() + item.endInHours * 3600e3);
  const durationDays = item.endInHours == null ? 7 : Math.min(21, Math.max(1, Math.abs(item.endInHours) / 24 + rand(1, 4)));
  const listTime = endTime
    ? new Date(endTime.getTime() - durationDays * 86400e3)
    : new Date(now.getTime() - rand(1, 5) * 86400e3);

  const pool = [...bidderProfiles];
  const bids = [];
  let amount = item.startPrice + increment(item.startPrice);
  let prevAmount = item.startPrice;
  const startMs = listTime.getTime();
  const endMs = (endTime || new Date(now.getTime() + 86400e3)).getTime();

  for (let i = 0; i < count; i++) {
    amount = amount + increment(amount) * (Math.random() < 0.3 ? rand(2, 4) : 1);
    amount = Math.round(amount * 100) / 100;
    const bidder = pool.length ? pool.splice(rand(0, pool.length - 1), 1)[0] : pick(bidderProfiles);
    const t = startMs + Math.floor(((endMs - startMs) * (i + 1)) / (count + 1)) + rand(0, 3600e3);
    bids.push({
      user_id: bidder.id,
      username: bidder.username,
      bid_amount: amount,
      bid_time: new Date(Math.min(t, endMs - 60000)).toISOString(),
      _prev: prevAmount
    });
    prevAmount = amount;
  }
  bids.sort((a, b) => new Date(a.bid_time) - new Date(b.bid_time));
  return { bids, winner: bids.length ? bids[bids.length - 1] : null, listTime, endTime };
}

async function cleanup() {
  console.log('Removing demo records only...');
  await transaction(async (client) => {
    await client.query(
      `delete from public.bids where user_id in (select id from public.profiles where is_demo)`
    );
    await client.query(
      `delete from public.user_analytics where user_id in (select id from public.profiles where is_demo)`
    );
    await client.query(`delete from public.items where is_demo`); // cascades bids
    await client.query(`delete from public.profiles where is_demo`);
  });
  console.log('Demo cleanup complete.');
}

async function main() {
  const imageMap = loadImageMap();
  const missingImages = ITEMS.filter((i) => !imageMap[i.slug]);
  if (missingImages.length) {
    console.warn(`Warning: no local image for ${missingImages.length} item(s): ${missingImages.map((i) => i.slug).join(', ')}`);
    console.warn('Run: node scripts/fetch-demo-images.js');
  }

  if (DRY_RUN) {
    console.log(`DRY RUN — would create:`);
    console.log(`  ${SELLERS.length} seller accounts, ${BIDDERS.length} bidder accounts`);
    console.log(`  ${ITEMS.length} listings, ~${ITEMS.reduce((s, i) => s + ((BID_COUNTS[i.scenario] || [0])[0] + (BID_COUNTS[i.scenario] || [0, 0])[1]) / 2, 0) | 0} bids`);
    console.log(`  images: ${Object.keys(imageMap).length} available`);
    return;
  }

  requireDb();
  if (CLEANUP) { await cleanup(); return; }

  console.log('Seeding demo data...');

  // 1. Profiles ---------------------------------------------------------------
  // Demo admin — dev only, flagged is_demo. Real admins are granted via
  // the privileged admin path, never through this seed.
  await ensureDemoUser(`admin@${EMAIL_DOMAIN}`, 'site_admin', {
    city: 'New York, NY', role: 'admin',
    verificationStatus: 'verified', verifiedAt: new Date().toISOString()
  }, true);
  console.log('  admin: site_admin (is_demo, dev only)');

  const sellerProfiles = [];
  for (const s of SELLERS) {
    const email = `${s.key}@${EMAIL_DOMAIN}`;
    const id = await ensureDemoUser(email, s.key, {
      city: pick(['Miami, FL', 'New York, NY', 'Los Angeles, CA', 'Chicago, IL', 'Austin, TX', 'Seattle, WA']),
      role: 'seller',
      verificationStatus: 'verified',
      verifiedAt: new Date().toISOString()
    });
    sellerProfiles.push({ id, key: s.key, username: s.key, name: s.name });
  }

  const bidderProfiles = [];
  for (const b of BIDDERS) {
    const email = `${b}@${EMAIL_DOMAIN}`;
    const id = await ensureDemoUser(email, b, {
      city: pick(['Denver, CO', 'Portland, OR', 'Boston, MA', 'Nashville, TN', 'San Diego, CA', 'Atlanta, GA']),
      role: 'user',
      verificationStatus: 'none'
    });
    bidderProfiles.push({ id, username: b });
  }
  console.log(`  profiles: ${sellerProfiles.length + bidderProfiles.length}`);

  // 2. Replace demo items (cascade deletes their bids) ------------------------
  await query(`delete from public.items where is_demo`);

  // 3. Insert items + bids ----------------------------------------------------
  const now = new Date();
  let bidCount = 0;

  for (const item of ITEMS) {
    const seller = sellerProfiles.find((s) => s.key === item.seller) || sellerProfiles[0];
    const plan = buildBidPlan(item, bidderProfiles, now);
    const endTime = plan.endTime || (item.endInHours == null ? null : new Date(now.getTime() + item.endInHours * 3600e3));
    const listTime = plan.listTime || new Date(now.getTime() - rand(1, 6) * 86400e3);

    const isEnded = item.scenario === 'ended';
    const isCancelled = item.scenario === 'cancelled';
    const status = isCancelled ? 'cancelled' : isEnded ? 'sold' : 'active';
    const winningBid = plan.winner;
    const currentBid = winningBid ? winningBid.bid_amount : item.startPrice;
    const previousBid = plan.bids.length > 1 ? plan.bids[plan.bids.length - 2].bid_amount : item.startPrice;

    const productDetails = JSON.stringify({
      slug: item.slug, category: item.category, condition: item.condition,
      location: item.location, scenario: item.scenario, demo: true
    });

    const itemId = await transaction(async (client) => {
      const ins = await client.query(
        `insert into public.items
           (title, seller_id, seller_name, item_detail, hearts, starting_price,
            current_bid, previous_bid, product_details, predicted_starting_price,
            image_url, status, winner_id, list_date, end_time, is_demo)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,true)
         returning id`,
        [item.title, seller.id, seller.name, item.desc, rand(0, 40),
         item.startPrice, currentBid, previousBid, productDetails, item.predicted,
         imageMap[item.slug] || null, status,
         isEnded && winningBid ? winningBid.user_id : null,
         listTime.toISOString(), endTime ? endTime.toISOString() : null]
      );
      const id = ins.rows[0].id;

      for (const b of plan.bids) {
        await client.query(
          `insert into public.bids (item_id, user_id, username, bid_amount, bid_time, payment_status)
           values ($1,$2,$3,$4,$5,$6)`,
          [id, b.user_id, b.username, b.bid_amount, b.bid_time,
           // Match close_auction() semantics: the winning bid of a sold
           // auction awaits payment ('pending'); everything else 'unpaid'.
           // No payment rows or ledger entries are fabricated.
           isEnded && b === winningBid ? 'pending' : 'unpaid']
        );
      }
      return id;
    });
    bidCount += plan.bids.length;
    void itemId;
  }
  console.log(`  items: ${ITEMS.length}, bids: ${bidCount}`);

  // 4. Analytics — recompute from inserted bids so won/lost are consistent.
  const stats = await query(
    `select b.user_id,
            count(*)::int as total,
            coalesce(sum(b.bid_amount),0) as sum,
            count(*) filter (where i.status = 'sold' and i.winner_id = b.user_id)::int as wins,
            coalesce(sum(b.bid_amount) filter (where i.status = 'sold' and i.winner_id = b.user_id),0) as win_sum,
            count(*) filter (where i.status = 'sold' and i.winner_id is distinct from b.user_id)::int as losses
     from public.bids b
     join public.items i on i.id = b.item_id
     where i.is_demo and b.user_id is not null
     group by b.user_id`
  );
  for (const s of stats) {
    const wins = s.wins || 0;
    const losses = s.losses || 0;
    const total = s.total || 0;
    await query(
      `insert into public.user_analytics
         (user_id, total_bids, won_bids, lost_bids, average_win_amount,
          average_bid_amount, win_rate, aggressiveness_score, last_updated)
       values ($1,$2,$3,$4,$5,$6,$7,$8, now())
       on conflict (user_id) do update set
         total_bids = excluded.total_bids,
         won_bids = excluded.won_bids,
         lost_bids = excluded.lost_bids,
         average_win_amount = excluded.average_win_amount,
         average_bid_amount = excluded.average_bid_amount,
         win_rate = excluded.win_rate,
         aggressiveness_score = excluded.aggressiveness_score,
         last_updated = now()`,
      [s.user_id, total, wins, losses,
       wins ? Math.round((Number(s.win_sum) / wins) * 100) / 100 : 0,
       total ? Math.round((Number(s.sum) / total) * 100) / 100 : 0,
       (wins + losses) ? Math.round((wins / (wins + losses)) * 10000) / 10000 : 0,
       Math.min(100, Math.round(total * 4 + wins * 10))]
    );
  }
  console.log(`  analytics rows: ${stats.length}`);

  // 5. Verify ---------------------------------------------------------------
  const counts = await query(
    `select
       (select count(*)::int from public.items where is_demo) as items,
       (select count(*)::int from public.bids b join public.items i on i.id = b.item_id where i.is_demo) as bids`
  );
  console.log(`\nSeed complete.`);
  console.log(`  demo items: ${counts[0].items}`);
  console.log(`  demo bids:  ${counts[0].bids}`);
  console.log(`  demo images: ${Object.keys(imageMap).length} (served from /auction-images/)`);
  console.log(`\nDemo login: any <name>@${EMAIL_DOMAIN} / ${PASSWORD} (dev only)`);
  console.log(`Remove with: node scripts/seed-demo.js --cleanup`);
}

main().catch((e) => { console.error('Seed failed:', e.message || e); process.exit(1); });
