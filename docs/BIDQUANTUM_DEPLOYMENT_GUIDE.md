# BidQuantum Deployment Guide

This guide covers deploying BidQuantum to Vercel with Supabase PostgreSQL.

## Architecture Overview

```
React Frontend (Vercel Static)
        │
        ▼
Express API (Vercel Serverless)
        │
        ├── Supabase PostgreSQL (source of truth)
        ├── Ably (realtime events)
        └── Vercel Blob (file storage)

Background Worker (Persistent Host)
        │
        ├── Supabase PostgreSQL
        └── Ably
```

## Prerequisites

1. **Supabase Project**
   - Create project at https://supabase.com
   - Apply schema migration: `cd backend && npm run migrate`
   - Copy connection strings (pooler + direct)

2. **Ably Account**
   - Create app at https://ably.com
   - Copy API key

3. **Vercel Account**
   - Connect GitHub repository
   - Configure environment variables

4. **Persistent Host** (for worker)
   - Options: Railway, Render, Fly.io, or VPS
   - Must support Node.js 18+
   - Must allow persistent connections

## Deployment Steps

### 1. Frontend Deployment (Vercel)

1. Push code to GitHub
2. Import project in Vercel
3. Configure build settings (already encoded in `vercel.json`):
   - **Build Command:** `npm run build`
   - **Output Directory:** `build`
   - **Install Command:** `npm install --legacy-peer-deps && cd backend && npm install --omit=dev`
4. Environment variables:
   - `REACT_APP_ABLY_KEY` — Ably **public** key (optional; realtime degrades gracefully without it)
   - Leave `REACT_APP_API_URL` **unset** — the frontend uses same-origin `/api/*`, which `vercel.json` rewrites to the serverless function, and `src/setupProxy.js` proxies in local dev.
5. Deploy

### 2. Backend API Deployment (Vercel Serverless)

The backend is automatically deployed as a serverless function via `api/index.js`.

Set environment variables in Vercel:
```
SUPABASE_DB_URL=postgresql://...pooler...:6543/postgres?sslmode=require
JWT_SECRET=your-secret-key
JWT_TTL=7d
ABLY_API_KEY=your-ably-key
CRON_SECRET=your-cron-secret
CORS_ORIGINS=https://your-app.vercel.app
PG_POOL_MAX=5
BLOB_READ_WRITE_TOKEN=your-blob-token   # REQUIRED for image/doc uploads
```

Notes:
- `SUPABASE_DB_URL` must be the **transaction pooler** string (port 6543). `node-postgres` uses unnamed statements, which transaction-mode pooling supports — no extra driver flags needed. `sslmode=require` is honored from the URL.
- `BLOB_READ_WRITE_TOKEN` is required for production uploads. Without it, `backend/lib/storage.js` falls back to ephemeral local disk — uploaded images would be lost on cold starts.
- Vercel caps request bodies at ~4.5 MB, so the effective upload limit is ~4.5 MB even though multer allows 10 MB.
- `STRIPE_SECRET_KEY` / `STRIPE_WEBHOOK_SECRET` are legacy-only (offline cash orders); leave unset.
- Rate limiting on `/api/auth/*` activates automatically (`NODE_ENV=production` on Vercel).

### 3. Background Worker Deployment (Persistent Host)

The worker MUST run on a persistent host (not Vercel serverless).

Recommended worker environment:
```
SUPABASE_DB_URL=<any valid Supabase URL — fallback>
SUPABASE_DB_URL_DIRECT=<direct db.<ref>.supabase.co:5432 OR session pooler :5432>
SUPABASE_DB_PREFER_DIRECT=1
ABLY_API_KEY=<same server key as the API>
AUCTION_WORKER_INTERVAL_MS=15000
```
`SUPABASE_DB_PREFER_DIRECT=1` makes `backend/config/db.js` use the direct/session connection — correct for a long-lived process. Do NOT point the worker at the transaction pooler (:6543) for its primary connection.

**Option A: Railway**
```bash
# Install Railway CLI
npm install -g @railway/cli

# Initialize project
railway init

# Set environment variables
railway variables set SUPABASE_DB_URL=...
railway variables set SUPABASE_DB_URL_DIRECT=...
railway variables set SUPABASE_DB_PREFER_DIRECT=1
railway variables set ABLY_API_KEY=...

# Deploy
railway up
```

**Option B: Render**
1. Create new Web Service
2. Connect GitHub repository
3. Set build command: `cd backend && npm install`
4. Set start command: `cd backend && npm run worker`
5. Set environment variables
6. Deploy

**Option C: Fly.io**
```bash
# Install Fly CLI
npm install -g flyctl

# Initialize app
fly launch

# Set environment variables
fly secrets set SUPABASE_DB_URL=...
fly secrets set SUPABASE_DB_URL_DIRECT=...
fly secrets set ABLY_API_KEY=...

# Deploy
fly deploy
```

**Option D: VPS/Docker**
```dockerfile
FROM node:18-alpine
WORKDIR /app
COPY backend/package*.json ./
RUN npm install --production
COPY backend/ ./
CMD ["npm", "run", "worker"]
```

### 4. Cron Job Configuration

Vercel Cron is configured in `vercel.json`:
```json
{
  "crons": [
    { "path": "/api/cron/close-auctions", "schedule": "* * * * *" }
  ]
}
```

This runs every minute to close due auctions. The endpoint is protected by `CRON_SECRET` (Vercel Cron sends `Authorization: Bearer $CRON_SECRET` automatically when the env var exists).

**Plan note:** minute-level cron schedules require a Vercel Pro plan — Hobby accounts are limited to daily precision. The persistent worker (15s tick) is the primary scheduler regardless; cron is a backup path. Both call the same `close_due_auctions()` DB function, which locks rows (`FOR UPDATE SKIP LOCKED`) and is idempotent — duplicate invocations cannot double-close an auction or create duplicate orders.

## Database Migration

Apply the schema to Supabase:

```bash
cd backend
SUPABASE_DB_URL='postgresql://...' npm run migrate
```

This applies `supabase/migrations/0001_bidquantum_consolidated.sql`.

## Verification

### 1. Check API Health
```bash
curl https://your-app.vercel.app/api/health
```

### 2. Check Database Connection
```bash
cd backend
node -e "require('dotenv').config(); const { query } = require('./config/db'); query('SELECT 1').then(() => console.log('OK')).catch(e => console.error(e))"
```

### 3. Check Worker
```bash
cd backend
npm run worker -- --once
```

### 4. Test User Flow
1. Register a new account
2. Create a listing
3. Place a bid
4. Wait for auction to close (or use cron endpoint)
5. Verify winner is determined
6. Create order
7. Complete fulfillment

## Monitoring

### Vercel
- Check deployment logs in Vercel dashboard
- Monitor function invocations and errors
- Set up alerts for failures

### Worker
- Check worker logs on persistent host
- Monitor for `[auction-worker] tick ok` messages
- Set up alerts for worker crashes

### Supabase
- Monitor database connections in Supabase dashboard
- Check for slow queries
- Set up alerts for high connection count

## Troubleshooting

### API Returns 500 Errors
- Check `SUPABASE_DB_URL` is correct
- Verify Supabase project is active
- Check Vercel function logs

### Worker Not Closing Auctions
- Verify worker is running on persistent host
- Check worker logs for errors
- Verify `SUPABASE_DB_URL` and `SUPABASE_DB_URL_DIRECT` are set
- Check Ably API key is valid

### Frontend Can't Connect to API
- Verify `REACT_APP_API_URL` is **unset** on Vercel (same-origin `/api/*` rewrites) — setting it to the app URL is unnecessary and setting it wrong breaks API calls
- Locally, `src/setupProxy.js` proxies `/api` and `/uploads` to `localhost:5000` — make sure the backend is running
- Check CORS settings in backend
- Verify API is deployed and accessible

### Database Connection Timeouts
- Use pooler connection string for serverless
- Use direct connection string for worker
- Check Supabase project status
- Verify connection string format

## Scaling Considerations

### Frontend
- Vercel automatically scales static assets
- No configuration needed

### Backend API
- Vercel serverless functions scale automatically
- Each function instance gets its own `pg` pool (max 5 connections)
- Monitor Supabase connection limits

### Worker
- Single worker instance is sufficient for current load
- For high load, consider multiple workers with `FOR UPDATE SKIP LOCKED`
- Monitor worker CPU and memory usage

### Database
- Supabase handles connection pooling
- Monitor connection count in Supabase dashboard
- Consider upgrading Supabase plan if needed

## Security Checklist

- [ ] All secrets are in environment variables (not code)
- [ ] `.env` files are in `.gitignore`
- [ ] No credentials in frontend code
- [ ] JWT_SECRET is strong and unique
- [ ] CRON_SECRET is set and different from JWT_SECRET
- [ ] CORS is restricted to your domain
- [ ] Supabase RLS is not enabled (backend handles authz)
- [ ] Worker runs on secure host
- [ ] Database backups are enabled in Supabase

## Cost Optimization

### Vercel
- Free tier: 100GB bandwidth, 1000 function invocations/day
- Pro tier: $20/month for higher limits

### Supabase
- Free tier: 500MB database, 50K monthly active users
- Pro tier: $25/month for 8GB database, unlimited users

### Ably
- Free tier: 6M messages/month, 200 concurrent connections
- Pro tier: Pay-as-you-go

### Worker Host
- Railway: $5/month for basic instance
- Render: $7/month for basic instance
- Fly.io: Pay-as-you-go

## Rollback Plan

If deployment fails:

1. **Frontend:** Revert to previous Vercel deployment
2. **Backend:** Revert to previous Vercel deployment
3. **Worker:** Stop worker, redeploy previous version
4. **Database:** Restore from Supabase backup if needed

## Support

- Vercel Docs: https://vercel.com/docs
- Supabase Docs: https://supabase.com/docs
- Ably Docs: https://ably.com/docs
- BidQuantum Issues: GitHub repository
