# BidQuantum Environment Variables

This document lists all environment variables required for BidQuantum deployment.

## Frontend Variables (Vercel)

These are exposed to the browser and must use the `REACT_APP_` prefix.

| Variable | Purpose | Required | Secret | Location |
|----------|---------|----------|--------|----------|
| `REACT_APP_API_URL` | Backend API base URL | Yes | No | Vercel frontend |

**Example:**
```env
REACT_APP_API_URL=https://your-app.vercel.app
```

## Backend Variables (Vercel Serverless)

These are server-side only and must NEVER be exposed to the frontend.

| Variable | Purpose | Required | Secret | Location |
|----------|---------|----------|--------|----------|
| `SUPABASE_DB_URL` | Supabase pooler connection string | Yes | Yes | Vercel backend |
| `JWT_SECRET` | JWT signing secret | Yes | Yes | Vercel backend |
| `JWT_TTL` | JWT token TTL (e.g., "7d") | No | No | Vercel backend |
| `ABLY_API_KEY` | Ably API key for realtime | Yes | Yes | Vercel backend |
| `CRON_SECRET` | Secret for cron endpoint protection | Yes | Yes | Vercel backend |
| `CORS_ORIGINS` | Allowed CORS origins (comma-separated) | No | No | Vercel backend |
| `PG_POOL_MAX` | PostgreSQL connection pool size | No | No | Vercel backend |
| `BLOB_READ_WRITE_TOKEN` | Vercel Blob token for file storage | No | Yes | Vercel backend |
| `STRIPE_SECRET_KEY` | Stripe secret key (legacy) | No | Yes | Vercel backend |
| `STRIPE_WEBHOOK_SECRET` | Stripe webhook secret (legacy) | No | Yes | Vercel backend |

## Worker Variables (Persistent Host)

These are for the background worker that runs on a persistent host.

| Variable | Purpose | Required | Secret | Location |
|----------|---------|----------|--------|----------|
| `SUPABASE_DB_URL` | Supabase pooler connection string | Yes | Yes | Worker host |
| `SUPABASE_DB_URL_DIRECT` | Supabase direct connection string | Yes | Yes | Worker host |
| `ABLY_API_KEY` | Ably API key for realtime | Yes | Yes | Worker host |
| `AUCTION_WORKER_INTERVAL_MS` | Worker tick interval (ms) | No | No | Worker host |
| `AUCTION_WORKER_DRY_RUN` | Dry run mode (0/1) | No | No | Worker host |
| `PG_POOL_MAX` | PostgreSQL connection pool size | No | No | Worker host |

## Supabase Configuration

### Project Setup
1. Create a project at https://supabase.com
2. Go to Project Settings → Database
3. Copy connection strings:
   - **Pooler URL** (for serverless): `SUPABASE_DB_URL`
   - **Direct URL** (for worker/migrations): `SUPABASE_DB_URL_DIRECT`

### Connection String Format
```
# Pooler (serverless)
postgresql://postgres.[project-ref]:[password]@aws-0-[region].pooler.supabase.com:6543/postgres

# Direct (worker/migrations)
postgresql://postgres:[password]@db.[project-ref].supabase.co:5432/postgres
```

## Ably Configuration

1. Create an Ably app at https://ably.com
2. Go to Apps → API keys
3. Copy the API key
4. Set `ABLY_API_KEY` in backend environment

## File Storage Configuration

### Development
- Local disk storage in `backend/uploads`
- Served at `/uploads`

### Production (Vercel)
- Vercel Blob storage
- Set `BLOB_READ_WRITE_TOKEN` in backend environment

## Security Notes

- **Never** commit `.env` files to git
- **Never** expose secrets in `REACT_APP_*` variables
- **Never** commit real credentials to documentation
- Use placeholders in all examples
- Rotate credentials if they were ever committed

## Deployment Checklist

- [ ] Frontend `REACT_APP_API_URL` set in Vercel
- [ ] Backend `SUPABASE_DB_URL` set in Vercel
- [ ] Backend `JWT_SECRET` set in Vercel
- [ ] Backend `ABLY_API_KEY` set in Vercel
- [ ] Backend `CRON_SECRET` set in Vercel
- [ ] Worker environment variables set on persistent host
- [ ] Supabase schema migration applied
- [ ] Ably channels configured
- [ ] File storage configured (if using Vercel Blob)

## Local Development

Copy `backend/.env.example` to `backend/.env` and fill in your values:

```bash
cp backend/.env.example backend/.env
```

Required for local development:
- `SUPABASE_DB_URL` or `SUPABASE_DB_URL_DIRECT`
- `JWT_SECRET`
- `ABLY_API_KEY` (optional, degrades gracefully)
