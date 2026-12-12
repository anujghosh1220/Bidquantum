-- 0004_offline_orders.sql — Cash-on-collection / cash-on-delivery order system.
--
-- Adds seller fulfillment configuration to items, plus the orders /
-- invoices / order_events / delivery_updates tables that implement the
-- offline payment lifecycle. Forward-only; no existing objects dropped.
--
-- Money is numeric(14,2) everywhere — never floating point.
-- Orders reference the FINALIZED auction state (items.winner_id + the
-- winning bids row); they never re-derive winners client-side.

-- ---------------------------------------------------------------------
-- items: seller fulfillment configuration
-- ---------------------------------------------------------------------
alter table public.items
  add column if not exists fulfillment_methods text[] not null default '{pickup}',
  add column if not exists pickup_address        text,
  add column if not exists pickup_instructions   text,
  add column if not exists delivery_fee          numeric(14,2) not null default 0,
  add column if not exists delivery_notes        text,
  add column if not exists estimated_delivery_days integer,
  add column if not exists delivery_regions      text[];

-- fulfillment_methods may only contain known methods.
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

-- A listing may not OFFER delivery without delivery terms.
alter table public.items
  drop constraint if exists items_delivery_terms_check;
alter table public.items
  add constraint items_delivery_terms_check
  check (not ('delivery' = any(fulfillment_methods))
         or (delivery_notes is not null and btrim(delivery_notes) <> ''));

create index if not exists items_fulfillment_idx on public.items using gin (fulfillment_methods);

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
  fulfillment_method  text not null check (fulfillment_method in ('pickup','delivery')),
  delivery_fee        numeric(14,2) not null default 0 check (delivery_fee >= 0),
  total_amount        numeric(14,2) not null check (total_amount > 0),
  status              text not null default 'awaiting_fulfillment'
                      check (status in (
                        'awaiting_fulfillment','confirmed','ready_for_collection',
                        'dispatched','out_for_delivery','awaiting_buyer_confirmation',
                        'completed','disputed','cancelled','expired')),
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
