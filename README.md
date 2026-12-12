# BidQuantum — Intelligent Predictive Bidding Platform

A real-time auction platform with personalized, analytics-driven bid
recommendations. React 19 frontend, Express API, **Supabase PostgreSQL**
(source of truth), **Ably** (realtime events), **offline cash payments**
(cash on collection / seller-arranged cash on delivery), self-managed
JWT auth, deployed on Vercel.

## Features

- **Auctions & bidding** — item listings, live current-bid updates,
  bid history, seller/admin dashboards.
- **Atomic bidding engine** — all bids are validated and committed inside
  a single PostgreSQL transaction (`place_bid()` with `SELECT … FOR UPDATE`
  row locking), so concurrent bids can never both win against a stale price.
- **Real-time updates** — Ably private channels broadcast committed bid,
  item and auction-completion events. Clients are subscribe-only; the
  backend is the sole publisher.
- **Predictive recommendations** — per-user win-rate/aggressiveness
  analytics drive suggested bid amounts.
- **Authentication** — self-managed email/password auth: bcrypt hashing,
  JWT bearer tokens (`/api/auth/login|register`), role-aware
  authorization. No external auth provider required.
- **Seller tools** — listings with per-item fulfillment configuration
  (collection and/or seller-arranged delivery), verification workflow.
- **Orders & payments** — winners create an order after an auction
  finalizes, choose collection or delivery, and receive a unique
  invoice. Payment is **cash, paid directly to the seller** — BidQuantum
  never holds, processes, insures or escrows funds. Every transition is
  server-side, role-checked and audit-logged (`order_events`);
  invoices are immutable snapshots, never proof of payment.
  Historical Stripe payment records remain viewable for audit.
- **File storage** — local disk in development (`backend/uploads`, served
  at `/uploads`), Vercel Blob in production (`BLOB_READ_WRITE_TOKEN`).
  Verification documents are private and served only through the
  authenticated `/api/files/*` endpoint.

## Architecture

```
React 19 SPA (Vercel static)
        │  HTTPS /api/*
        ▼
Express API ──► Vercel serverless function (api/index.js → backend/app.js)
        │
        ├── Supabase PostgreSQL  (source of truth — place_bid(), close_due_auctions())
        ├── Ably                 (realtime pub/sub; server publishes, clients subscribe)
        ├── Object storage       (local disk dev / Vercel Blob prod)
        └── (no payment gateway — orders settle in cash offline)

Auction completion (NOT in the request path):
  backend/worker/auctionWorker.js  — setInterval loop calling
                                     close_due_auctions() + Ably publish
  OR Vercel Cron → GET /api/cron/close-auctions (vercel.json, CRON_SECRET)
```

Bids are never accepted client-side. `POST /api/items/:itemId/bids`
authenticates the app JWT, then calls the `place_bid` Postgres function
which locks the item row, validates the amount against the latest
committed bid, enforces the minimum increment, inserts the bid, updates
`current_bid`/`previous_bid`, and bumps `user_analytics` — all in one
transaction. Ably events only fire after commit and are notifications,
not authoritative records — clients refetch from the API.

Auction closing is server-side only: `close_due_auctions()` selects due
`active` items `FOR UPDATE SKIP LOCKED`, resolves the highest valid bid,
marks items `sold`/`closed`, records winner analytics, and returns events
the caller publishes to Ably. It is idempotent — re-runs skip closed
items.

## Tech stack

- **Frontend:** React 19, React Router 7, Axios, Ably JS client,
  react-scripts (CRA).
- **Backend:** Node.js, Express 4, `pg` (Supabase), Ably REST, `bcryptjs` +
  `jsonwebtoken`, Multer (memory storage → object storage). The Stripe
  SDK remains only for legacy payment/webhook routes (historical
  records); it is not used by the order flow.
- **Database:** Supabase PostgreSQL — UUIDs, NUMERIC money, TIMESTAMPTZ,
  partial indexes for the auction sweep.
- **Realtime:** Ably — channels `marketplace`, `auction:{id}`,
  `user:{id}`, `seller:{id}`; token auth via `/api/realtime/token`
  (subscribe-only capability; publishing is server-side only).
- **Infra:** Vercel (SPA + serverless API + cron), Supabase, Ably,
  optional Upstash Redis (not currently required — see below).

## Project layout

```
api/index.js                 Vercel serverless entry (Express app)
backend/app.js               Express app (importable, no listen)
backend/server.js            Local dev server (app.listen)
backend/worker/              auctionWorker.js — closing + notifications
backend/routes/              auth, items, bids, analytics, orders,
                             payments (legacy), verification, webhooks,
                             misc (cron, realtime token)
backend/models/              data access (pg)
backend/lib/                 auth (bcrypt/JWT), realtime (Ably),
                             serialize, storage
backend/db/migrations/       Legacy schema migrations (kept for reference)
supabase/migrations/        Supabase schema + place_bid() + close_due_auctions()
backend/scripts/             migrate.js, seed-demo.js
src/lib/                     auth token store, api client, ably realtime client
vercel.json                  build + /api rewrites + cron
```

## Local development

### 1. Neon database

1. Create a project at https://supabase.com.
2. Go to Project Settings → Database and copy the connection strings:
   - **Pooler URL** (for serverless/API): `SUPABASE_DB_URL`
   - **Direct URL** (for migrations/worker): `SUPABASE_DB_URL_DIRECT`
3. Apply the schema:

```bash
cd backend
SUPABASE_DB_URL='postgresql://...' npm run migrate   # or: node scripts/migrate.js
```

### 2. Environment variables

```bash
cp .env.example .env                  # frontend (REACT_APP_*)
cp backend/.env.example backend/.env  # backend secrets
```

Required backend vars: `SUPABASE_DB_URL` (or `SUPABASE_DB_URL_DIRECT`), `JWT_SECRET`, `ABLY_API_KEY`.
Optional: `BLOB_READ_WRITE_TOKEN` (Vercel Blob), `CRON_SECRET`,
`ORDER_FULFILLMENT_DEADLINE_HOURS` (default 168), legacy Stripe keys,
`CORS_ORIGINS`. See `backend/.env.example` for the full list.

> `JWT_SECRET`, `ABLY_API_KEY`, `SUPABASE_DB_URL` and `STRIPE_SECRET_KEY`
> are **server-side only** — never prefix them with `REACT_APP_` and
> never commit real values.

### 3. Run

```bash
npm install --legacy-peer-deps          # frontend
cd backend && npm install               # backend
npm run start:all                       # backend :5000 + frontend :3000
```

For realtime + auction closing locally, also run the worker in a second
terminal: `cd backend && npm run worker`.

## Database migrations

`backend/scripts/migrate.js` applies `backend/db/migrations/*.sql` in
order and tracks them in `schema_migrations`. Safe to re-run.

`0001_init.sql` creates all tables, indexes (including the partial
`items_due_idx` sweep index), `place_bid()` and `close_due_auctions()`.

## Data migration (legacy)

The legacy SQLite file `backend/database/auction.db` was previously migrated
to Neon. With the Supabase migration, the consolidated schema includes all
tables and functions. Historical data migration is not required for new
Supabase deployments — start with a fresh schema and optional demo data.

## Demo data (development only)

```bash
cd backend
npm run seed:images     # download product photos -> ../public/auction-images/
npm run seed:demo       # populate Supabase (idempotent)
npm run seed:demo:clean # remove ONLY demo records
```

Requires `SUPABASE_DB_URL` and applied migrations. Demo accounts use
`<name>@demo.bidquantum.app` with password `DEMO_USER_PASSWORD`
(default `DemoPass123!`) — development use only.

## Auction completion worker

Auction closing must NOT rely on a browser countdown or a serverless
function's lifetime. Two supported mechanisms:

1. **Dedicated worker (recommended for production):**
   `cd backend && npm run worker` — a persistent Node process that calls
   `close_due_auctions()` every `AUCTION_WORKER_INTERVAL_MS` (default
   15s) and publishes Ably events. Deploy anywhere that keeps a process
   alive (Fly.io, Railway, a small VPS, or a container alongside the API
   host).
2. **Vercel Cron (serverless fallback):** `vercel.json` registers
   `GET /api/cron/close-auctions` every minute. Vercel sends
   `Authorization: Bearer $CRON_SECRET` automatically when `CRON_SECRET`
   is set. Note: Vercel Cron on the Hobby plan is limited to once per
   day — use the worker or a paid plan for minute-level closing.

Both paths call the same `close_due_auctions()` SQL function, so they
are interchangeable and safe to run together (row locks + `SKIP LOCKED`
make concurrent invocations harmless).

## Upstash Redis

Evaluated and **not currently required**. Candidate uses — rate limiting,
short-lived caches, job coordination — are all adequately served by
Postgres (`place_bid` locking) and Vercel's platform defaults at current
scale. If rate limiting becomes necessary, add `@upstash/ratelimit` +
`@upstash/redis` behind an env flag; do NOT use Redis as the auction
source of truth.

## Orders — cash on collection / cash on delivery

BidQuantum does **not** process payments. After an auction finalizes
(`close_due_auctions()` → `sold` + `winner_id`), only the winning bidder
can create an order (`POST /api/orders`, idempotent — one live order per
auction). The order starts `awaiting_fulfillment` with a configurable
deadline (`ORDER_FULFILLMENT_DEADLINE_HOURS`, default 7 days); the
auction worker expires stale orders each tick.

The buyer then selects a fulfillment method the seller configured on the
listing (`fulfillment_methods`: `pickup`, `delivery`, or both — sellers
set this in the listing wizard, including pickup address/instructions
and delivery fee/terms/estimate). Confirming generates **one immutable
invoice** (`INV-…`, unique per order) with a private snapshot; an
invoice is never proof of payment.

State machines (enforced server-side in `backend/lib/orders.js`, every
transition audited in `order_events`):

- **Order:** `awaiting_fulfillment → confirmed → ready_for_collection →
  awaiting_buyer_confirmation → completed`, with `dispatched` /
  `out_for_delivery` for delivery, `cancellation_requested` while a
  seller cancellation request is under review, plus `disputed` /
  `cancelled` / `expired`.
- **Payment:** `pending → cash_received` (seller confirms at handover),
  or `pending → cash_under_review → cash_received` when a courier
  collects the cash (seller must separately confirm courier settlement).
  `refunded`/`failed`/`cancelled` for terminal offline outcomes.

### Deadlines & accountability

Each stage has its own server-side deadline (never client-supplied):

| Stage | Env var | Default |
|---|---|---|
| Fulfillment selection | `ORDER_FULFILLMENT_DEADLINE_HOURS` | 168h |
| Collection window | `ORDER_COLLECTION_DEADLINE_HOURS` | 168h |
| Dispatch window | `ORDER_DISPATCH_DEADLINE_HOURS` | 72h |
| Buyer receipt confirmation | `ORDER_DELIVERY_GRACE_HOURS` | 72h |
| Reminder lead time | `ORDER_DEADLINE_REMINDER_HOURS` | 24h |

The worker (and cron) expire unconfirmed fulfillment selections and flag
overdue collection/dispatch/receipt deadlines for **admin review** —
overdue never auto-cancels, never records cash, and never re-awards the
auction. One-time `order.deadline_approaching` reminders are deduped per
stage.

### Seller cancellation requests

Sellers cannot cancel confirmed orders unilaterally.
`POST /api/orders/:id/cancellation-request` (reason code + explanation +
optional evidence) moves the order to `cancellation_requested`; the buyer
accepts or rejects via `/cancellation-response`; an admin decides via
`POST /api/admin/orders/:id/cancellation-decision`
(approve / reject / request_info / escalate). Sellers may withdraw a
pending request. All requests, responses and decisions are persisted in
`order_cancellation_requests` and audited.

### Admin order management

`GET /api/admin/orders?filter=` (awaiting_fulfillment, awaiting_collection,
awaiting_dispatch, out_for_delivery, payment_pending, cash_received,
cancellation_requested, disputed, flagged, expired, completed) and
`GET /api/admin/orders/:id` (full audit timeline + request history).
`POST /api/admin/orders/:id/actions` supports `admin_request_info`,
`admin_clear_flag`, `admin_escalate`, `admin_exception` and
`admin_record_refund` — refunds are recorded as **reported** or
**verified** offline events; BidQuantum never moves money. The Admin
console has an Orders tab; order detail pages expose the same actions.

**Second-place policy:** an expired, cancelled or defaulted winning order
NEVER re-awards the item — `winner_id`, the winning bid and auction
history are permanent. Re-offering to the next bidder is reserved for a
future admin-initiated recovery workflow (not implemented).

Only the order's seller can record cash received; only the buyer can
confirm receipt; admins resolve disputes with a recorded note. Private
fulfillment details (pickup address, delivery address, phone) are
exposed only to the order parties — never on public channels. Realtime
`order.*`/`delivery.*`/`cash.*`/`invoice.*`/`collection.*` events go to
the buyer's and seller's private `user:`/`seller:` Ably channels only.

## Legacy Stripe (historical only)

The `/api/payments/*` routes and `/api/payments/webhook` remain for
**historical records and admin tooling** — they are not part of the
order flow and require no Stripe credentials to place, fulfill or
complete an order. If you still operate them:

1. `STRIPE_SECRET_KEY` (backend), `REACT_APP_STRIPE_PUBLISHABLE_KEY`
   (frontend), `STRIPE_WEBHOOK_SECRET` (backend).
2. Webhook endpoint: `https://<domain>/api/payments/webhook`, events:
   `payment_intent.succeeded`, `payment_intent.payment_failed`,
   `charge.refunded`, `account.updated`.
3. The webhook verifies the signature and dedupes on `stripe_events`
   (insert-first idempotency); payment status is only ever set
   server-side.

## Vercel deployment

1. Import the repo on Vercel.
2. `vercel.json` configures: `npm install --legacy-peer-deps && cd
   backend && npm install`, `npm run build`, output `build`,
   `/api/*` → serverless function, SPA fallback, and the cron job.
3. Environment variables (Production): `REACT_APP_API_URL` (empty —
   same-origin `/api`), `REACT_APP_ABLY_KEY`,
   `DATABASE_URL`, `JWT_SECRET`, `ABLY_API_KEY`, `CRON_SECRET`,
   `ORDER_FULFILLMENT_DEADLINE_HOURS`, `BLOB_READ_WRITE_TOKEN` (for image
   uploads), `CORS_ORIGINS`. Stripe vars only if operating the legacy
   routes.
4. Deploy. `/api/*` requests hit `api/index.js` → `backend/app.js`.
   Serverless caveat: each function instance gets its own small `pg`
   pool (`PG_POOL_MAX`, default 5) — fine for this workload; use Supabase's
   pooler connection string (`SUPABASE_DB_URL`).

## API overview

| Method | Path | Auth | Purpose |
|---|---|---|---|
| POST | `/api/auth/register` | public | create account → JWT |
| POST | `/api/auth/login` | public | login → JWT |
| POST | `/api/auth/logout` | public | stateless sign-out |
| GET | `/api/auth/me` | user | own profile |
| POST/PATCH | `/api/auth/profile` | user | update own profile |
| POST | `/api/auth/profile-picture` | user | avatar upload |
| GET | `/api/realtime/token` | optional | Ably tokenRequest |
| GET/POST | `/api/cron/close-auctions` | cron secret | close due auctions |
| GET | `/api/items` | public | list items |
| GET | `/api/items/:id` | public | item detail |
| POST | `/api/items` (`/add`) | user | create listing (multipart) |
| PATCH/DELETE | `/api/items/:id` | owner/admin | update/delete |
| GET | `/api/items/:itemId/bids` | public | bid history |
| POST | `/api/items/:itemId/bids` | user | **place bid (atomic)** |
| GET | `/api/bids` | public | all bids |
| GET | `/api/analytics/*` | self/admin | recommendations, stats |
| POST | `/api/orders` | winner | create/fetch order (idempotent) |
| GET | `/api/orders/mine` | user | buyer+seller order list |
| GET | `/api/orders/:id` | party/admin | order detail + events |
| GET | `/api/orders/:id/invoice` | party/admin | invoice snapshot |
| POST | `/api/orders/:id/fulfillment` | buyer | select method → invoice |
| POST | `/api/orders/:id/actions` | party/admin | audited transitions |
| POST | `/api/payments/*` | user/admin | legacy intents (historical) |
| POST | `/api/payments/webhook` | Stripe sig | legacy payment events |
| GET | `/api/files/*` | owner/admin | private document download |
| POST | `/api/users/:id/verify` | self | verification + docs |
| GET | `/api/admin/verifications/*` | admin | review queue |
| GET | `/api/statistics`, `/api/top-sellers` | public | dashboard widgets |

## Testing

```bash
cd backend && npm test        # node:test unit tests
npm test                      # CRA frontend tests
npm run build                 # production build check
```

Covered: serializers, bid-error mapping, analytics recommendation
logic, app render smoke test. Live bid concurrency is enforced by the
`place_bid` row lock — exercise it against a real Neon database (two
simultaneous `POST /bids` calls → exactly one accepted at each price
level; the loser gets `BID_INCREMENT_TOO_SMALL`).

## Security notes

- All DB access goes through the backend `pg` pool with parameterized
  queries; the connection string never reaches the frontend.
- Passwords are bcrypt-hashed (cost 10); JWTs are signed with
  `JWT_SECRET` and expire (`JWT_TTL`, default 7d).
- `is_admin`, `role`, `verification_status`, `stripe_account_id` are
  only writable via admin/server paths — never from client input.
- Ably capability grants are subscribe-only; the API key stays
  server-side. Private `user:`/`seller:` channels are scoped to the
  token's `clientId`.
- Verification documents are private; access via the authenticated
  `/api/files/*` endpoint (owner or admin).
- Stripe webhook signature verified; events deduped via
  `stripe_events`.

## Known limitations

- Orders settle in cash offline — there is no platform payment
  processing, escrow, or payout. Dispute resolution is manual (admin);
  refund recording is an audit entry, not a money movement.
- `MGallery.js`, `AdminUplload.js`, `BiddingPage.js` are unreferenced by
  routes but kept functional.
- No password-reset or email-verification flow yet (accounts are
  verified at registration; `email_verified_at` is set immediately).
- Vercel Blob is used for uploads only when `BLOB_READ_WRITE_TOKEN` is
  set; local disk uploads do not persist on serverless — use Blob (or
  another object store) in production.
