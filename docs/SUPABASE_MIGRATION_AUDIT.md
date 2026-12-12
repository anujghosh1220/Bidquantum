# BidQuantum Database Migration Audit — Neon to Supabase

**Date**: 2026-12-12  
**Status**: Audit Complete, Awaiting Supabase Credentials

---

## 1. Current Database Architecture (Neon PostgreSQL)

### 1.1 Connection Layer
- **File**: `backend/config/db.js`
- **Technology**: Node.js `pg` Pool
- **Connection String**: `DATABASE_URL` or `NEON_DATABASE_URL` environment variable
- **Pool Configuration**:
  - Max connections: `PG_POOL_MAX` (default 5)
  - Idle timeout: 10 seconds
  - Connection timeout: 10 seconds
- **DNS Override**: Optional `PG_DNS_SERVERS` for networks that block Neon endpoints
- **Functions Exported**:
  - `getPool()` — returns singleton Pool instance
  - `isConfigured()` — checks if DATABASE_URL is set
  - `query(text, params)` — parameterized query returning rows array
  - `transaction(fn)` — runs fn(client) in BEGIN/COMMIT/ROLLBACK block

### 1.2 Migration System
- **Location**: `backend/db/migrations/`
- **Files**: 0001_init.sql through 0006_order_deadlines_cancellation.sql
- **Runner**: `backend/scripts/migrate.js`
- **Tracking**: `schema_migrations` table
- **Safety**: Requires explicit `--yes` flag to apply; supports `--status` and `--dry-run`

### 1.3 Schema Overview
**Core Tables**:
- `profiles` — users with bcrypt password_hash, roles, verification status
- `items` — listings with fulfillment config (pickup/delivery), bid state
- `bids` — bid history with payment_status
- `user_analytics` — bidding statistics
- `orders` — offline cash orders with state machine, deadlines, admin flags
- `invoices` — immutable JSONB snapshots
- `order_events` — append-only audit trail
- `order_cancellation_requests` — seller-initiated cancellation workflow
- `delivery_updates` — delivery tracking (future use)
- `payments`, `transactions`, `escrow_holds` — legacy Stripe payment records
- `user_verification`, `verification_documents`, `verification_logs` — KYC
- `payment_methods`, `stripe_events` — Stripe legacy

**Functions**:
- `set_updated_at()` — trigger for updated_at columns
- `place_bid(p_item_id, p_user_id, p_amount)` — atomic bidding with row locking
- `close_auction(p_item_id)` — authoritative auction closure
- `close_due_auctions()` — worker sweep for due auctions

**Constraints**:
- Foreign keys with ON DELETE CASCADE/SET NULL/RESTRICT
- CHECK constraints for status enums, bid amounts, fulfillment methods
- Partial unique indexes (one live order per item)
- Append-only trigger on `order_events`

### 1.4 Authentication
- **Type**: Custom Express JWT authentication
- **Password Storage**: bcrypt hash in `profiles.password_hash`
- **Token**: JWT signed with `JWT_SECRET`, contains `{id, email, role, isAdmin}`
- **Middleware**: `verifyToken` in `backend/middleware/auth.js`
- **Admin Check**: `is_admin` boolean in profiles table
- **Frontend**: Stores token in `localStorage.bq_token`, sends as Bearer header

### 1.5 Neon-Specific Elements
- **DNS Workaround**: `PG_DNS_SERVERS` for ISP DNS filtering
- **Connection String**: Neon pooler host format (`*-pooler.REGION.aws.neon.tech`)
- **SSL**: Required via `sslmode=require` in connection string
- **Environment Variables**:
  - `DATABASE_URL` (primary)
  - `NEON_DATABASE_URL` (alias)
  - `PG_DNS_SERVERS` (optional DNS override)
  - `PG_POOL_MAX` (optional pool size)

---

## 2. Existing Supabase Artifacts

### 2.1 Supabase Migrations (Pre-Existing)
**Location**: `supabase/migrations/`
- `0001_init.sql` — Supabase schema with Auth integration
- `0002_demo_seed.sql` — demo data flags

**Critical Differences from Neon Schema**:
1. **Authentication**: Supabase migrations reference `auth.users` table (Supabase Auth)
   - Neon uses self-contained `profiles` table with `password_hash`
   - Supabase has `handle_new_user()` trigger on `auth.users`
2. **Row Level Security**: Supabase migrations include extensive RLS policies
   - Neon relies entirely on backend authorization (no RLS)
3. **Missing Order System**: Supabase migrations do NOT include orders, invoices, order_events, cancellation requests, or deadline columns (Neon migrations 0004-0006)
4. **Function Permissions**: Supabase `place_bid()` is `security definer` with grants to `service_role`; Neon version has no such grants
5. **Storage Buckets**: Supabase migrations reference storage buckets for verification documents

### 2.2 Supabase CLI
- **File**: `supabase/.temp/cli-latest` (version marker)
- **Status**: No active Supabase project configuration found

---

## 3. Database-Dependent Components

### 3.1 Backend Routes (All use `config/db.js`)
- `routes/authRoutes.js` — registration, login, profile
- `routes/itemRoutes.js` — listings CRUD
- `routes/bidRoutes.js` — bidding
- `routes/orderRoutes.js` — orders, invoices, cancellation, admin
- `routes/miscRoutes.js` — statistics, cron, status updates
- `routes/paymentRoutes.js` — legacy Stripe payments
- `routes/webhookRoutes.js` — Stripe webhooks
- `routes/verificationRoutes.js` — KYC
- `routes/analyticsRoutes.js` — analytics

### 3.2 Backend Libraries
- `lib/orders.js` — order state machine, deadlines, cancellation, admin actions
- `lib/auth.js` — JWT signing/verification, password hashing
- `lib/realtime.js` — Ably event publishing
- `lib/serialize.js` — response serialization
- `lib/storage.js` — file upload abstraction

### 3.3 Models
- `models/User.js` — profile operations
- `models/Item.js` — listing operations
- `models/Bid.js` — bid operations
- `models/UserAnalytics.js` — analytics
- `models/Payment.js` — payment records

### 3.4 Worker
- `worker/auctionWorker.js` — periodic auction closing and order deadline processing
- Uses same `config/db.js` connection

### 3.5 Tests
- `test/*.test.js` — integration tests using same DB connection
- Test cleanup requires disabling `order_events` immutability trigger

### 3.6 Scripts
- `scripts/migrate.js` — Neon migration runner
- `scripts/seed-demo.js` — demo data seeding
- `scripts/migrate-sqlite-to-neon.js` — historical SQLite→Neon migration (obsolete)

---

## 4. Critical Migration Decisions

### 4.1 Authentication Strategy
**Decision**: **KEEP CUSTOM AUTH INITIALLY**

**Rationale**:
- Current system uses bcrypt password hashes in `profiles.password_hash`
- Supabase Auth uses its own password hashing and user management
- Migrating to Supabase Auth would require:
  - Password reset for all users (bcrypt hashes incompatible)
  - JWT format changes
  - Frontend authentication flow rewrite
  - Risk of account lockout
- Custom auth is already working and tested

**Future Option**: Supabase Auth can be adopted later as a separate migration with proper password reset flow.

**Implementation**:
- Remove `auth.users` references from Supabase schema
- Use `profiles` table as the sole user store
- Keep `password_hash` column
- Remove `handle_new_user()` trigger
- Backend continues to issue custom JWTs

### 4.2 Row Level Security (RLS)
**Decision**: **DEFER RLS, RELY ON BACKEND AUTHORIZATION INITIALLY**

**Rationale**:
- Current Neon schema has NO RLS — all authorization is in backend middleware
- Backend uses service-role database connection (bypasses RLS anyway)
- Adding RLS now would require:
  - Extensive policy design for all tables
  - Testing every query path
  - Risk of breaking existing functionality
- Backend authorization is already comprehensive and tested

**Future Option**: RLS can be added incrementally after migration is stable, starting with most sensitive tables (orders, invoices, verification).

**Implementation**:
- Create Supabase schema WITHOUT RLS policies initially
- Backend continues to enforce all authorization
- Document RLS as future hardening task

### 4.3 Supabase Storage
**Decision**: **EVALUATE BUT LIKELY KEEP EXISTING STORAGE INITIALLY**

**Rationale**:
- Current system uses `lib/storage.js` abstraction
- Local dev uses `./uploads` directory
- Vercel uses Vercel Blob
- Supabase Storage would require:
  - Bucket creation
  - URL format changes
  - Migration of existing images
  - Testing upload/download flows
- Existing storage is working

**Implementation**:
- Keep existing storage abstraction
- Document Supabase Storage as future option
- If adopted later, create dedicated bucket for listing images

### 4.4 Schema Strategy
**Decision**: **CONSOLIDATED BASELINE FROM NEON MIGRATIONS**

**Rationale**:
- Neon migrations 0001-0006 represent the complete, tested schema
- Supabase migrations 0001-0002 are incomplete (missing order system)
- Supabase migrations assume Supabase Auth (incompatible with custom auth)
- Need to preserve all functions, constraints, triggers, indexes

**Implementation**:
- Create new Supabase migration that consolidates Neon schema
- Remove Supabase Auth references
- Remove RLS policies
- Preserve all order system tables and functions
- Use Supabase CLI migration format

---

## 5. Migration Scope

### 5.1 Database Schema
- All tables from Neon migrations 0001-0006
- All functions: `set_updated_at()`, `place_bid()`, `close_auction()`, `close_due_auctions()`
- All triggers: `profiles_set_updated_at`, `items_set_updated_at`, `order_events_immutable`, etc.
- All constraints: CHECK, FOREIGN KEY, UNIQUE
- All indexes: including partial indexes for performance
- All sequences: for order/invoice number generation

### 5.2 Application Code
- `backend/config/db.js` — update connection string handling for Supabase
- `backend/.env.example` — replace Neon vars with Supabase vars
- `backend/scripts/migrate.js` — adapt for Supabase CLI or keep custom runner
- Remove `PG_DNS_SERVERS` workaround (Supabase doesn't need it)
- Remove `NEON_DATABASE_URL` alias

### 5.3 Environment Variables
**Remove**:
- `DATABASE_URL` (Neon-specific format)
- `NEON_DATABASE_URL`
- `PG_DNS_SERVERS`

**Add**:
- `SUPABASE_DB_URL` — Supabase PostgreSQL connection string (pooler)
- `SUPABASE_DB_URL_DIRECT` — Supabase PostgreSQL direct connection (for worker/migrations)
- `SUPABASE_SERVICE_ROLE_KEY` — if using Supabase client (not needed for pg Pool)
- `SUPABASE_ANON_KEY` — if using Supabase client (not needed for pg Pool)

**Keep**:
- `JWT_SECRET`, `JWT_TTL`
- `ABLY_API_KEY`
- `CRON_SECRET`
- `ORDER_*` deadline variables
- `STRIPE_*` (legacy)
- `BLOB_READ_WRITE_TOKEN` (Vercel Blob)

### 5.4 Documentation
- `README.md` — update database setup instructions
- `backend/.env.example` — update with Supabase variables
- Create `docs/SUPABASE_MIGRATION_REPORT.md` — final report

### 5.5 Testing
- Run existing backend test suite (`npm test`)
- Verify all order workflows
- Verify auction bidding
- Verify authentication
- Verify admin functions
- Verify worker processing

---

## 6. Risks and Mitigations

### 6.1 Connection String Format
**Risk**: Supabase connection string format differs from Neon  
**Mitigation**: Test connection early; Supabase provides both pooler and direct URLs

### 6.2 SSL Configuration
**Risk**: Supabase may require different SSL settings  
**Mitigation**: Supabase uses standard PostgreSQL SSL; `sslmode=require` should work

### 6.3 Function Permissions
**Risk**: Supabase `place_bid()` has `security definer` and grants; Neon version doesn't  
**Mitigation**: Use Neon version (no security definer needed since backend is the only caller)

### 6.4 Existing Supabase Migrations
**Risk**: Pre-existing Supabase migrations may conflict  
**Mitigation**: Create new migration that supersedes them; do not run old Supabase migrations

### 6.5 Data Migration
**Risk**: Existing Neon data needs to be preserved  
**Mitigation**: This migration is infrastructure-only; data migration is a separate operation requiring explicit approval

---

## 7. Pre-Requisites Before Implementation

1. **Supabase Project**: Dedicated project for BidQuantum
2. **Connection Strings**:
   - Pooler URL (for API serverless)
   - Direct URL (for worker/migrations)
3. **Approval**: Explicit approval to proceed with schema creation (non-destructive)

---

## 8. Next Steps

1. **Request Supabase credentials** from user
2. **Create Supabase migration** consolidating Neon schema
3. **Update backend connection** to use Supabase URL
4. **Test connectivity** and run migration status
5. **Apply schema** to Supabase (with approval)
6. **Update environment variables**
7. **Run test suite**
8. **Remove Neon-specific code**
9. **Create final report**

---

**Audit Complete**. Awaiting Supabase project credentials to proceed with implementation.
