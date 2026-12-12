-- 0006_order_deadlines_cancellation.sql
-- Order accountability hardening: per-stage deadlines, seller cancellation
-- requests with buyer response + admin decision, admin review flags.
-- Forward-only; no historical data modified.

-- ---------------------------------------------------------------------
-- orders: stage deadlines + review state
-- ---------------------------------------------------------------------
alter table public.orders
  add column if not exists collection_deadline_at        timestamptz,
  add column if not exists dispatch_deadline_at          timestamptz,
  add column if not exists delivery_confirm_deadline_at  timestamptz,
  add column if not exists ready_for_collection_at       timestamptz,
  -- status to restore when a cancellation request is rejected/withdrawn
  add column if not exists resume_status                 text,
  -- admin attention flag: 'dispatch_overdue', 'collection_overdue',
  -- 'receipt_overdue', 'info_requested', 'escalated', ...
  add column if not exists admin_flag                    text,
  add column if not exists admin_flagged_at              timestamptz,
  -- dedupe map for deadline_approaching notifications: {"fulfillment":ts,...}
  add column if not exists reminders_sent                jsonb not null default '{}'::jsonb;

-- New lifecycle state for pending seller cancellation requests.
alter table public.orders drop constraint if exists orders_status_check;
alter table public.orders
  add constraint orders_status_check check (status in (
    'awaiting_fulfillment','confirmed','ready_for_collection',
    'dispatched','out_for_delivery','awaiting_buyer_confirmation',
    'completed','disputed','cancelled','expired','cancellation_requested'));

create index if not exists orders_collection_deadline_idx
  on public.orders(collection_deadline_at)
  where status in ('confirmed','ready_for_collection');
create index if not exists orders_dispatch_deadline_idx
  on public.orders(dispatch_deadline_at)
  where status = 'confirmed';
create index if not exists orders_delivery_confirm_deadline_idx
  on public.orders(delivery_confirm_deadline_at)
  where status = 'awaiting_buyer_confirmation';
create index if not exists orders_admin_flag_idx
  on public.orders(admin_flag) where admin_flag is not null;

-- ---------------------------------------------------------------------
-- order_cancellation_requests — seller-initiated, buyer-responded,
-- admin-decided. At most one PENDING request per order.
-- ---------------------------------------------------------------------
create table if not exists public.order_cancellation_requests (
  id               uuid primary key default gen_random_uuid(),
  order_id         uuid not null references public.orders(id) on delete cascade,
  requested_by     uuid not null references public.profiles(id) on delete restrict,
  reason_code      text not null check (reason_code in (
                     'item_unavailable','item_damaged','incorrect_listing',
                     'delivery_unavailable','seller_unable_to_fulfill','other')),
  explanation      text not null,
  evidence         jsonb,
  status           text not null default 'pending' check (status in (
                     'pending','buyer_accepted','buyer_rejected','withdrawn',
                     'approved','rejected','info_requested')),
  buyer_response   text check (buyer_response in ('accepted','rejected')),
  buyer_note       text,
  buyer_responded_at timestamptz,
  decided_by       uuid references public.profiles(id) on delete set null,
  decided_at       timestamptz,
  decision_reason  text,
  decision_note    text,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

-- One pending request per order — duplicate submissions are impossible.
create unique index if not exists ocr_one_pending_per_order
  on public.order_cancellation_requests(order_id) where status = 'pending';
create index if not exists ocr_order_idx on public.order_cancellation_requests(order_id, created_at);

create trigger ocr_set_updated_at
  before update on public.order_cancellation_requests
  for each row execute function public.set_updated_at();
