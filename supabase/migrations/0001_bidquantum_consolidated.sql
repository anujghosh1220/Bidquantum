-- =====================================================================
-- BidQuantum — Supabase PostgreSQL schema (consolidated migration)
-- =====================================================================
-- Consolidates Neon migrations 0001-0006 into a single Supabase-compatible
-- schema. Removes Supabase Auth (auth.users) and RLS policies — authentication
-- is handled by the Express API (bcrypt + JWT); all DB access goes through
-- the backend service connection.
--
-- `legacy_id` columns preserve original SQLite integer IDs so data
-- migration scripts can be idempotent (upsert on legacy_id).
-- =====================================================================

create extension if not exists "pgcrypto";

-- ---------------------------------------------------------------------
-- Helper: updated_at trigger
-- ---------------------------------------------------------------------
create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- ---------------------------------------------------------------------
-- profiles  (self-contained user + credential store)
-- ---------------------------------------------------------------------
create table if not exists public.profiles (
  id                  uuid primary key default gen_random_uuid(),
  legacy_id           integer unique,
  username            text not null,
  email               text not null unique,
  password_hash       text,                          -- bcrypt; null = oauth-only/legacy
  email_verified_at   timestamptz,
  is_demo             boolean not null default false,
  city                text,
  phone               text,
  profile_picture     text,
  is_admin            boolean not null default false,
  role                text not null default 'user' check (role in ('user','seller','admin')),
  verification_status text not null default 'none'
                      check (verification_status in ('none','pending','verified','rejected')),
  verified_at         timestamptz,
  stripe_account_id   text,
  seller_status       text,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);

create trigger profiles_set_updated_at
  before update on public.profiles
  for each row execute function public.set_updated_at();

create index if not exists profiles_email_idx on public.profiles(email);
create index if not exists profiles_legacy_id_idx on public.profiles(legacy_id);
create index if not exists profiles_is_demo_idx on public.profiles(is_demo) where is_demo;

-- Username uniqueness (case-insensitive, whitespace-normalized)
create unique index if not exists profiles_username_lower_key
  on public.profiles (lower(btrim(username)))
  where username is not null and btrim(username) <> '';

-- ---------------------------------------------------------------------
-- items
-- ---------------------------------------------------------------------
create table if not exists public.items (
  id                       uuid primary key default gen_random_uuid(),
  legacy_id                integer unique,
  title                    text not null,
  seller_id                uuid references public.profiles(id) on delete set null,
  seller_name              text,
  item_detail              text,
  hearts                   integer not null default 0,
  starting_price           numeric(14,2),
  current_bid              numeric(14,2) not null default 0,
  previous_bid             numeric(14,2),
  product_details          text default '',
  predicted_starting_price numeric(14,2),
  image_url                text,
  status                   text not null default 'active'
                           check (status in ('active','closed','sold','cancelled','delivered')),
  winner_id                uuid references public.profiles(id) on delete set null,
  is_demo                  boolean not null default false,
  list_date                timestamptz not null default now(),
  end_time                 timestamptz,
  created_at               timestamptz not null default now(),
  updated_at               timestamptz not null default now(),
  -- Fulfillment configuration (from migration 0004)
  fulfillment_methods      text[] not null default '{pickup}',
  pickup_address           text,
  pickup_instructions      text,
  delivery_fee             numeric(14,2) not null default 0,
  delivery_notes           text,
  estimated_delivery_days  integer,
  delivery_regions         text[]
);

create trigger items_set_updated_at
  before update on public.items
  for each row execute function public.set_updated_at();

create index if not exists items_seller_id_idx on public.items(seller_id);
create index if not exists items_status_idx on public.items(status);
create index if not exists items_list_date_idx on public.items(list_date desc);
create index if not exists items_legacy_id_idx on public.items(legacy_id);
create index if not exists items_is_demo_idx on public.items(is_demo) where is_demo;
create index if not exists items_due_idx on public.items(end_time)
  where status = 'active' and end_time is not null;
create index if not exists items_fulfillment_idx on public.items using gin (fulfillment_methods);

-- Fulfillment constraints
alter table public.items
  drop constraint if exists items_fulfillment_methods_check;
alter table public.items
  add constraint items_fulfillment_methods_check
  check (fulfillment_methods <@ array['pickup','delivery']::text[]
         and array_length(fulfillment_methods, 1) >= 1);

alter table public.items
  drop constraint if exists items_delivery_fee_check;
alter table public.items
  add constraint items_delivery_fee_check check (delivery_fee >= 0);

alter table public.items
  drop constraint if exists items_estimated_delivery_days_check;
alter table public.items
  add constraint items_estimated_delivery_days_check
  check (estimated_delivery_days is null or estimated_delivery_days > 0);

alter table public.items
  drop constraint if exists items_delivery_terms_check;
alter table public.items
  add constraint items_delivery_terms_check
  check (not ('delivery' = any(fulfillment_methods))
         or (delivery_notes is not null and btrim(delivery_notes) <> ''));

-- ---------------------------------------------------------------------
-- bids
-- ---------------------------------------------------------------------
create table if not exists public.bids (
  id                uuid primary key default gen_random_uuid(),
  legacy_id         integer unique,
  item_id           uuid not null references public.items(id) on delete cascade,
  user_id           uuid references public.profiles(id) on delete set null,
  username          text not null,
  bid_amount        numeric(14,2) not null check (bid_amount > 0),
  bid_time          timestamptz not null default now(),
  payment_status    text not null default 'unpaid'
                    check (payment_status in ('unpaid','pending','paid','refunded')),
  payment_intent_id text
);

create index if not exists bids_item_id_idx on public.bids(item_id);
create index if not exists bids_item_amount_idx on public.bids(item_id, bid_amount desc, bid_time desc);
create index if not exists bids_user_id_idx on public.bids(user_id);
create index if not exists bids_bid_time_idx on public.bids(bid_time desc);
create index if not exists bids_legacy_id_idx on public.bids(legacy_id);

-- ---------------------------------------------------------------------
-- user_analytics
-- ---------------------------------------------------------------------
create table if not exists public.user_analytics (
  id                    uuid primary key default gen_random_uuid(),
  legacy_id             integer unique,
  user_id               uuid not null unique references public.profiles(id) on delete cascade,
  total_bids            integer not null default 0,
  won_bids              integer not null default 0,
  lost_bids             integer not null default 0,
  average_win_amount    numeric(14,2) not null default 0,
  average_bid_amount    numeric(14,2) not null default 0,
  win_rate              numeric(6,4) not null default 0,
  aggressiveness_score  numeric(6,2) not null default 50,
  last_updated          timestamptz not null default now()
);

create index if not exists user_analytics_legacy_id_idx on public.user_analytics(legacy_id);

-- ---------------------------------------------------------------------
-- user_verification  (PII — backend only)
-- ---------------------------------------------------------------------
create table if not exists public.user_verification (
  id               uuid primary key default gen_random_uuid(),
  legacy_id        integer unique,
  user_id          uuid not null references public.profiles(id) on delete cascade,
  full_name        text not null,
  date_of_birth    date not null,
  address          text not null,
  city             text not null,
  state            text not null,
  zip_code         text not null,
  country          text not null,
  id_type          text not null,
  id_number        text not null,
  phone_number     text not null,
  documents        jsonb,
  status           text not null default 'pending'
                   check (status in ('pending','approved','rejected')),
  submitted_at     timestamptz not null default now(),
  reviewed_at      timestamptz,
  rejection_reason text,
  admin_note       text
);

create index if not exists user_verification_user_id_idx on public.user_verification(user_id);
create index if not exists user_verification_status_idx on public.user_verification(status);
create index if not exists user_verification_legacy_id_idx on public.user_verification(legacy_id);

create table if not exists public.verification_documents (
  id              uuid primary key default gen_random_uuid(),
  verification_id uuid references public.user_verification(id) on delete cascade,
  user_id         uuid references public.profiles(id) on delete cascade,
  filename        text not null,
  original_name   text,
  file_path       text not null,
  file_size       bigint,
  mime_type       text,
  uploaded_at     timestamptz not null default now()
);

create index if not exists verification_documents_user_id_idx
  on public.verification_documents(user_id);

create table if not exists public.verification_logs (
  id              uuid primary key default gen_random_uuid(),
  verification_id uuid references public.user_verification(id) on delete cascade,
  user_id         uuid references public.profiles(id) on delete cascade,
  action          text not null,
  description     text,
  performed_by    uuid references public.profiles(id) on delete set null,
  performed_at    timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- payments / escrow / transactions / payment_methods
-- ---------------------------------------------------------------------
create table if not exists public.payments (
  id                 uuid primary key default gen_random_uuid(),
  legacy_id          integer unique,
  payment_intent_id  text not null unique,
  user_id            uuid references public.profiles(id) on delete set null,
  item_id            uuid references public.items(id) on delete set null,
  amount             numeric(14,2) not null,
  currency           text not null default 'usd',
  status             text not null default 'pending'
                     check (status in ('pending','processing','completed','failed','refunded','cancelled')),
  payment_type       text not null default 'auction_bid',
  metadata           jsonb,
  created_at         timestamptz not null default now(),
  processed_at       timestamptz,
  refund_id          text,
  refunded_at        timestamptz
);

create index if not exists payments_user_id_idx on public.payments(user_id);
create index if not exists payments_item_id_idx on public.payments(item_id);
create index if not exists payments_status_idx on public.payments(status);
create index if not exists payments_legacy_id_idx on public.payments(legacy_id);

create table if not exists public.escrow_holds (
  id                 uuid primary key default gen_random_uuid(),
  legacy_id          integer unique,
  payment_intent_id  text not null unique,
  item_id            uuid not null references public.items(id) on delete cascade,
  winner_id          uuid not null references public.profiles(id) on delete cascade,
  seller_id          uuid not null references public.profiles(id) on delete cascade,
  amount             numeric(14,2) not null,
  status             text not null default 'hold'
                     check (status in ('hold','released','refunded','cancelled')),
  created_at         timestamptz not null default now(),
  released_at        timestamptz
);

create index if not exists escrow_holds_item_id_idx on public.escrow_holds(item_id);
create index if not exists escrow_holds_legacy_id_idx on public.escrow_holds(legacy_id);

create table if not exists public.transactions (
  id                 uuid primary key default gen_random_uuid(),
  payment_intent_id  text,
  user_id            uuid references public.profiles(id) on delete set null,
  item_id            uuid references public.items(id) on delete set null,
  transaction_type   text not null default 'payment',
  amount             numeric(14,2) not null,
  fee                numeric(14,2) not null default 0,
  net_amount         numeric(14,2) not null default 0,
  status             text not null default 'pending',
  description        text,
  created_at         timestamptz not null default now(),
  processed_at       timestamptz,
  external_id        text,
  currency           text not null default 'usd'
);

create index if not exists transactions_user_id_idx on public.transactions(user_id);
create unique index if not exists transactions_external_id_key
  on public.transactions (external_id)
  where external_id is not null;
create index if not exists transactions_payment_intent_idx
  on public.transactions (payment_intent_id);

create table if not exists public.payment_methods (
  id                        uuid primary key default gen_random_uuid(),
  user_id                   uuid not null references public.profiles(id) on delete cascade,
  stripe_payment_method_id  text not null,
  type                      text,
  last4                     text,
  brand                     text,
  expiry_month              integer,
  expiry_year               integer,
  is_default                boolean not null default false,
  created_at                timestamptz not null default now()
);

create index if not exists payment_methods_user_id_idx on public.payment_methods(user_id);

-- Stripe webhook idempotency
create table if not exists public.stripe_events (
  event_id     text primary key,
  event_type   text,
  processed_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- sequences for human-facing references
-- ---------------------------------------------------------------------
create sequence if not exists public.order_number_seq;
create sequence if not exists public.invoice_number_seq;

-- ---------------------------------------------------------------------
-- orders — one authoritative order per finalized auction sale
-- ---------------------------------------------------------------------
create table if not exists public.orders (
  id                  uuid primary key default gen_random_uuid(),
  order_number        text not null unique default ('ORD-' || lpad(nextval('public.order_number_seq')::text, 8, '0')),
  order_ref           text not null unique default ('BQ' || replace(gen_random_uuid()::text, '-', '')),
  item_id             uuid not null references public.items(id) on delete restrict,
  winning_bid_id      uuid not null references public.bids(id) on delete restrict,
  buyer_id            uuid not null references public.profiles(id) on delete restrict,
  seller_id           uuid not null references public.profiles(id) on delete restrict,
  winning_amount      numeric(14,2) not null check (winning_amount > 0),
  fulfillment_method  text check (fulfillment_method in ('pickup','delivery')),
  delivery_fee        numeric(14,2) not null default 0 check (delivery_fee >= 0),
  total_amount        numeric(14,2) not null check (total_amount > 0),
  status              text not null default 'awaiting_fulfillment'
                      check (status in (
                        'awaiting_fulfillment','confirmed','ready_for_collection',
                        'dispatched','out_for_delivery','awaiting_buyer_confirmation',
                        'completed','disputed','cancelled','expired','cancellation_requested')),
  payment_status      text not null default 'pending'
                      check (payment_status in (
                        'pending','cash_received','cash_under_review',
                        'refunded','failed','cancelled')),
  invoice_id          uuid,
  -- fulfillment payload (set at confirmation; private to the parties)
  delivery_address    jsonb,
  recipient_name      text,
  recipient_phone     text,
  delivery_instructions text,
  courier_name        text,
  tracking_ref        text,
  cash_collected_by   text check (cash_collected_by in ('seller','courier')),
  cash_received_at    timestamptz,
  -- lifecycle timestamps
  fulfillment_selected_at timestamptz,
  dispatched_at       timestamptz,
  delivered_at        timestamptz,
  completed_at        timestamptz,
  disputed_at         timestamptz,
  cancelled_at        timestamptz,
  expired_at          timestamptz,
  expires_at          timestamptz,
  -- stage deadlines + review state (from migration 0006)
  collection_deadline_at        timestamptz,
  dispatch_deadline_at          timestamptz,
  delivery_confirm_deadline_at  timestamptz,
  ready_for_collection_at       timestamptz,
  resume_status                 text,
  admin_flag                    text,
  admin_flagged_at              timestamptz,
  reminders_sent                jsonb not null default '{}'::jsonb,
  cancel_reason       text,
  dispute_reason      text,
  resolution_note     text,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);

-- At most ONE live order per auction (a cancelled/expired order may be
-- re-created by the same winner). This is the idempotency anchor.
create unique index if not exists orders_one_live_per_item
  on public.orders(item_id)
  where status not in ('cancelled','expired');

create index if not exists orders_buyer_idx on public.orders(buyer_id);
create index if not exists orders_seller_idx on public.orders(seller_id);
create index if not exists orders_status_idx on public.orders(status);
create index if not exists orders_expires_idx on public.orders(expires_at)
  where status = 'awaiting_fulfillment';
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

create trigger orders_set_updated_at
  before update on public.orders
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------
-- invoices — immutable snapshot issued once per confirmed order
-- ---------------------------------------------------------------------
create table if not exists public.invoices (
  id              uuid primary key default gen_random_uuid(),
  invoice_number  text not null unique default ('INV-' || lpad(nextval('public.invoice_number_seq')::text, 8, '0')),
  order_id        uuid not null unique references public.orders(id) on delete restrict,
  issued_at       timestamptz not null default now(),
  snapshot        jsonb not null
);

create index if not exists invoices_order_idx on public.invoices(order_id);

-- ---------------------------------------------------------------------
-- order_events — immutable audit log for every transition/confirmation
-- ---------------------------------------------------------------------
create table if not exists public.order_events (
  id              uuid primary key default gen_random_uuid(),
  order_id        uuid not null references public.orders(id) on delete cascade,
  event_type      text not null,
  from_status     text,
  to_status       text,
  payment_from    text,
  payment_to      text,
  actor_id        uuid references public.profiles(id) on delete set null,
  actor_role      text,
  note            text,
  metadata        jsonb,
  created_at      timestamptz not null default now()
);

create index if not exists order_events_order_idx on public.order_events(order_id, created_at);
create index if not exists order_events_actor_idx on public.order_events(actor_id);

-- Audit rows are append-only: block UPDATE/DELETE at the database level.
create or replace function public.order_events_immutable()
returns trigger language plpgsql as $$
begin
  raise exception 'order_events is append-only';
end;
$$;

drop trigger if exists order_events_no_update on public.order_events;
create trigger order_events_no_update
  before update or delete on public.order_events
  for each row execute function public.order_events_immutable();

-- ---------------------------------------------------------------------
-- delivery_updates — courier/dispatch progress notes
-- ---------------------------------------------------------------------
create table if not exists public.delivery_updates (
  id          uuid primary key default gen_random_uuid(),
  order_id    uuid not null references public.orders(id) on delete cascade,
  status      text not null,
  note        text,
  actor_id    uuid references public.profiles(id) on delete set null,
  created_at  timestamptz not null default now()
);

create index if not exists delivery_updates_order_idx
  on public.delivery_updates(order_id, created_at);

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

-- ---------------------------------------------------------------------
-- place_bid — ATOMIC BIDDING ENGINE
-- ---------------------------------------------------------------------
-- Locks the item row (SELECT ... FOR UPDATE) so concurrent bids serialize.
-- Raises exceptions with machine-readable prefixes the API maps to HTTP:
--   ITEM_NOT_FOUND | AUCTION_NOT_FOUND | AUCTION_CLOSED | SELLER_CANNOT_BID
--   BID_TOO_LOW | BID_INCREMENT_TOO_SMALL | INVALID_BID_AMOUNT
-- ---------------------------------------------------------------------
create or replace function public.place_bid(
  p_item_id uuid,
  p_user_id uuid,
  p_amount  numeric
)
returns jsonb
language plpgsql
as $$
declare
  v_item       public.items%rowtype;
  v_min_amount numeric(14,2);
  v_increment  numeric(14,2);
  v_bid        public.bids%rowtype;
  v_username   text;
begin
  select * into v_item
    from public.items
   where id = p_item_id
     for update;

  if not found then
    raise exception 'ITEM_NOT_FOUND: Auction does not exist' using errcode = 'P0002';
  end if;

  if v_item.status <> 'active' then
    raise exception 'AUCTION_CLOSED: This auction is no longer accepting bids' using errcode = 'P0001';
  end if;

  if v_item.end_time is not null and v_item.end_time <= now() then
    raise exception 'AUCTION_CLOSED: This auction has ended' using errcode = 'P0001';
  end if;

  if v_item.seller_id is not null and v_item.seller_id = p_user_id then
    raise exception 'SELLER_CANNOT_BID: Sellers cannot bid on their own items' using errcode = 'P0001';
  end if;

  if p_amount is null or p_amount <= 0 then
    raise exception 'INVALID_BID_AMOUNT: Bid amount must be a positive number' using errcode = 'P0001';
  end if;

  v_min_amount := greatest(coalesce(v_item.current_bid, 0),
                           coalesce(v_item.predicted_starting_price, 0),
                           coalesce(v_item.starting_price, 0));

  v_increment := greatest(1.00, round(coalesce(v_item.current_bid, 0) * 0.05, 2));

  if v_item.current_bid is not null and v_item.current_bid > 0 then
    if p_amount < v_item.current_bid + v_increment then
      raise exception 'BID_INCREMENT_TOO_SMALL: Bid must be at least % above the current bid', v_increment
        using errcode = 'P0001';
    end if;
  elsif p_amount < v_min_amount then
    raise exception 'BID_TOO_LOW: Bid must be at least %', v_min_amount
      using errcode = 'P0001';
  end if;

  select username into v_username from public.profiles where id = p_user_id;

  insert into public.bids (item_id, user_id, username, bid_amount)
  values (p_item_id, p_user_id, coalesce(v_username, 'Anonymous'), p_amount)
  returning * into v_bid;

  update public.items
     set previous_bid = current_bid,
         current_bid  = p_amount
   where id = p_item_id;

  insert into public.user_analytics (user_id, total_bids, average_bid_amount)
  values (p_user_id, 1, p_amount)
  on conflict (user_id) do update
    set total_bids         = user_analytics.total_bids + 1,
        average_bid_amount = ((user_analytics.average_bid_amount * user_analytics.total_bids) + p_amount)
                             / (user_analytics.total_bids + 1),
        last_updated       = now();

  return jsonb_build_object(
    'bid', to_jsonb(v_bid),
    'item', (select to_jsonb(i) from public.items i where i.id = p_item_id)
  );
end;
$$;

-- ---------------------------------------------------------------------
-- close_auction — authoritative single-auction close
-- ---------------------------------------------------------------------
-- Locks the item row, resolves the highest bid (bid_amount desc,
-- bid_time desc — latest wins ties), marks 'sold' or 'closed', updates
-- winner/loser analytics, and initializes the winning bid's payment
-- state to 'pending'. Idempotent: non-active items return a 'skipped'
-- result without changing anything. Returns one jsonb object.
-- ---------------------------------------------------------------------
create or replace function public.close_auction(p_item_id uuid)
returns jsonb
language plpgsql
as $$
declare
  v_item   public.items%rowtype;
  v_bid    public.bids%rowtype;
begin
  select * into v_item
    from public.items
   where id = p_item_id
     for update;

  if not found then
    return jsonb_build_object('itemId', p_item_id, 'result', 'not_found');
  end if;

  if v_item.status <> 'active' then
    return jsonb_build_object(
      'itemId', v_item.id,
      'title', v_item.title,
      'sellerId', v_item.seller_id,
      'winnerId', v_item.winner_id,
      'result', 'skipped',
      'reason', 'already_' || v_item.status
    );
  end if;

  select * into v_bid
    from public.bids
   where item_id = v_item.id
   order by bid_amount desc, bid_time desc
   limit 1;

  if found then
    update public.items
       set status = 'sold', winner_id = v_bid.user_id
     where id = v_item.id;

    insert into public.user_analytics (user_id, won_bids, average_win_amount)
    values (v_bid.user_id, 1, v_bid.bid_amount)
    on conflict (user_id) do update
      set won_bids           = user_analytics.won_bids + 1,
          average_win_amount = ((user_analytics.average_win_amount * user_analytics.won_bids) + v_bid.bid_amount)
                               / (user_analytics.won_bids + 1),
          win_rate            = (user_analytics.won_bids + 1)::numeric
                                / greatest(user_analytics.total_bids, 1),
          last_updated        = now();

    insert into public.user_analytics (user_id, lost_bids)
    select distinct user_id, 1
      from public.bids
     where item_id = v_item.id
       and user_id is not null
       and user_id <> v_bid.user_id
    on conflict (user_id) do update
      set lost_bids   = user_analytics.lost_bids + 1,
          win_rate    = user_analytics.won_bids::numeric
                        / greatest(user_analytics.total_bids, 1),
          last_updated = now();

    update public.bids set payment_status = 'pending' where id = v_bid.id;

    return jsonb_build_object(
      'itemId', v_item.id,
      'title', v_item.title,
      'sellerId', v_item.seller_id,
      'winnerId', v_bid.user_id,
      'winnerUsername', v_bid.username,
      'winningBid', v_bid.bid_amount,
      'result', 'sold'
    );
  else
    update public.items set status = 'closed' where id = v_item.id;
    return jsonb_build_object(
      'itemId', v_item.id,
      'title', v_item.title,
      'sellerId', v_item.seller_id,
      'winnerId', null,
      'result', 'closed'
    );
  end if;
end;
$$;

-- ---------------------------------------------------------------------
-- close_due_auctions — worker sweep for due auctions
-- ---------------------------------------------------------------------
-- Called by the auction worker / cron endpoint. For every active item past
-- end_time: locks the row, resolves the highest valid bid, marks the item
-- 'sold' (or 'closed' when no bids), records winner + analytics, and
-- returns one jsonb row per closed auction so the caller can publish
-- Ably events. Re-running is safe: closed items no longer match.
-- ---------------------------------------------------------------------
create or replace function public.close_due_auctions()
returns jsonb
language plpgsql
as $$
declare
  v_item   record;
  v_result jsonb;
  v_closed jsonb := '[]'::jsonb;
begin
  for v_item in
    select id from public.items
     where status = 'active'
       and end_time is not null
       and end_time <= now()
     for update skip locked
  loop
    v_result := public.close_auction(v_item.id);
    if v_result->>'result' in ('sold', 'closed') then
      v_closed := v_closed || v_result;
    end if;
  end loop;

  return v_closed;
end;
$$;
