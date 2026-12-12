# BidQuantum Environment Variables

This document lists all environment variables required for BidQuantum deployment.
Values are placeholders only — never commit real secrets.

## Frontend Variables (Vercel — browser-exposed)

| Variable | Purpose | Required | Secret | Notes |
|----------|---------|----------|--------|-------|
| `REACT_APP_API_URL` | Backend API base URL | **No** | No | Leave **unset** on Vercel — `/api/*` is same-origin via `vercel.json` rewrites. Leave unset locally too — `src/setupProxy.js` proxies `/api` and `/uploads` to `localhost:5000`. Only set when frontend and API are on different origins. |
| `REACT_APP_ABLY_KEY` | Ably **public** API key for realtime | Yes (for live updates) | No | Subscribe-only capability is enforced server-side via token auth. App degrades gracefully when unset. |

**Removed:** `REACT_APP_STRIPE_PUBLISHABLE_KEY` — the frontend never used Stripe.js; payments are offline cash on collection/delivery.

## Backend Variables — Vercel Serverless (`api/index.js`)

Server-side only. Set in Vercel → Project → Settings → Environment Variables (Production + Preview as needed).

| Variable | Purpose | Required | Secret |
|----------|---------|----------|--------|
| `SUPABASE_DB_URL` | Supabase **pooler** connection string (transaction mode, port 6543) | Yes | Yes |
| `JWT_SECRET` | JWT signing secret — generate with `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"` | Yes | Yes |
| `JWT_TTL` | JWT lifetime (default `7d`) | No | No |
| `ABLY_API_KEY` | Ably **server** API key (`appId.keyId:keySecret`) — used for publishing + token requests | Yes (for realtime) | Yes |
| `CRON_SECRET` | Bearer secret protecting `GET/POST /api/cron/close-auctions`. Vercel Cron sends `Authorization: Bearer $CRON_SECRET` automatically when this var exists. Must differ from `JWT_SECRET`. | Yes (for cron) | Yes |
| `CORS_ORIGINS` | Comma-separated allowed origins (e.g. `https://your-app.vercel.app`) | Yes | No |
| `BLOB_READ_WRITE_TOKEN` | Vercel Blob read-write token — **required for image/document uploads in production**. Without it uploads fall back to ephemeral local disk and will be lost. | Yes | Yes |
| `PG_POOL_MAX` | `pg` pool size per function instance (default 5) | No | No |
| `RATE_LIMIT_ENABLED` | `1` force-enables, `0` disables auth rate limiting. Auto-enabled when `NODE_ENV=production`. | No | No |
| `STRIPE_SECRET_KEY` | **Legacy only** — offline cash orders do not use Stripe. Leave unset; legacy `/api/payments/*` routes return 500 if called. | No | Yes |
| `STRIPE_WEBHOOK_SECRET` | **Legacy only** — same as above. | No | Yes |

Not needed on Vercel: `SUPABASE_DB_URL_DIRECT` (fallback only), `PORT`, `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `DATABASE_URL`, `PG_DNS_SERVERS` (Neon-era leftovers — do not set).

## Worker Variables — Persistent Host (`backend/worker/auctionWorker.js`)

| Variable | Purpose | Required | Secret |
|----------|---------|----------|--------|
| `SUPABASE_DB_URL` | Any valid Supabase connection string (used as fallback) | Yes | Yes |
| `SUPABASE_DB_URL_DIRECT` | **Direct or session-pooler** connection (`db.<ref>.supabase.co:5432` or pooler `:5432`) — preferred for long-lived connections | Yes | Yes |
| `SUPABASE_DB_PREFER_DIRECT` | Set to `1` so the worker uses `SUPABASE_DB_URL_DIRECT` instead of the transaction pooler | Yes (recommended) | No |
| `ABLY_API_KEY` | Same server key as the API — publishes `auction.closed`, order events | Yes (for realtime) | Yes |
| `AUCTION_WORKER_INTERVAL_MS` | Tick interval, default `15000` | No | No |
| `AUCTION_WORKER_DRY_RUN` | `1` logs without writing/publishing | No | No |
| `PG_POOL_MAX` | Pool size (default 5; can be higher on a dedicated host) | No | No |

## Supabase Configuration

### Project setup
1. Create project at https://supabase.com → Project Settings → Database.
2. Copy connection strings:
   - **Transaction pooler** (`aws-*.pooler.supabase.com:6543`) → `SUPABASE_DB_URL` for Vercel.
   - **Session pooler** (`aws-*.pooler.supabase.com:5432`) or **direct** (`db.<ref>.supabase.co:5432`) → `SUPABASE_DB_URL_DIRECT` for the worker.
3. Apply schema: `cd backend && npm run migrate` (uses `supabase/migrations/0001_bidquantum_consolidated.sql`, tracked in `schema_migrations`).

### Connection string format
```
# Transaction pooler — serverless/API (port 6543)
postgresql://postgres.[project-ref]:[password]@aws-0-[region].pooler.supabase.com:6543/postgres?sslmode=require

# Session pooler — worker (port 5432)
postgresql://postgres.[project-ref]:[password]@aws-0-[region].pooler.supabase.com:5432/postgres?sslmode=require

# Direct — migrations/worker fallback
postgresql://postgres:[password]@db.[project-ref].supabase.co:5432/postgres?sslmode=require
```

`node-postgres` uses unnamed statements only, which transaction-mode pooling supports; no `prepare: false` workaround is needed. `sslmode=require` in the URL is honored by `pg`.

## Ably Configuration

1. Create an app at https://ably.com → Apps → API keys.
2. **Server key** (`appId.keyId:keySecret`) → `ABLY_API_KEY` on Vercel + worker (secret).
3. **Public/client key** (or the same key's public portion per Ably's token auth) → `REACT_APP_ABLY_KEY` on Vercel. The frontend never publishes — `/api/realtime/token` issues subscribe-only tokens.

## File Storage

- **Development:** local disk `backend/uploads`, served at `/uploads` (gitignored).
- **Production (Vercel):** Vercel Blob via `BLOB_READ_WRITE_TOKEN`. Public images get permanent `*.public.blob.vercel-storage.com` URLs; verification docs stay private behind `/api/files/...`.
- **Migration note:** any pre-existing `/uploads/...` relative URLs stored in the database will not resolve on Vercel (ephemeral FS). Re-upload those images after setting the Blob token.

## Upload Limits

- Multer caps: item images / avatars 5–10 MB, verification docs 10 MB.
- **Vercel serverless request body limit is ~4.5 MB** — effective production upload ceiling is ~4.5 MB regardless of multer settings. Keep listing images small; consider direct-to-Blob uploads if larger files are needed.

## Security Notes

- Never commit `.env` files (all are gitignored and verified untracked).
- Never put secrets in `REACT_APP_*` variables.
- `JWT_SECRET`, `CRON_SECRET`, `ABLY_API_KEY`, `BLOB_READ_WRITE_TOKEN`, `SUPABASE_DB_*` are secrets — Vercel backend + worker only.
- Auth endpoints have built-in rate limiting (auto-on in production; `RATE_LIMIT_ENABLED` overrides).
- Security headers (nosniff, frame-deny, referrer/permissions policy) and immutable caching for `/static/*` are set in `vercel.json`.

## Deployment Checklist

### Vercel
- [ ] `REACT_APP_ABLY_KEY` set (optional but recommended)
- [ ] `REACT_APP_API_URL` **unset** (same-origin)
- [ ] `SUPABASE_DB_URL` (pooler :6543) set
- [ ] `JWT_SECRET` set (strong, unique)
- [ ] `ABLY_API_KEY` set
- [ ] `CRON_SECRET` set (only if using Vercel Cron)
- [ ] `CORS_ORIGINS=https://<your-domain>` set
- [ ] `BLOB_READ_WRITE_TOKEN` set (required for uploads)
- [ ] `STRIPE_*` left unset (legacy)

### Worker host
- [ ] `SUPABASE_DB_URL` + `SUPABASE_DB_URL_DIRECT` set
- [ ] `SUPABASE_DB_PREFER_DIRECT=1` set
- [ ] `ABLY_API_KEY` set
- [ ] Start command: `cd backend && npm run worker` (or `node worker/auctionWorker.js`)

### Supabase
- [ ] Migration `0001_bidquantum_consolidated.sql` applied
- [ ] Backups enabled

## Local Development

```bash
cp backend/.env.example backend/.env   # fill SUPABASE_DB_URL, JWT_SECRET
npm run start:all                        # backend :5000 + frontend :3000 (proxied)
```

Required locally: `SUPABASE_DB_URL` (or `_DIRECT`), `JWT_SECRET`. Optional: `ABLY_API_KEY` (degrades gracefully), `BLOB_READ_WRITE_TOKEN` (falls back to `backend/uploads`).
