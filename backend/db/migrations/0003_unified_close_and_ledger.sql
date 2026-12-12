-- =====================================================================
-- BidQuantum — unified auction closing + financial ledger (migration 0003)
-- =====================================================================
-- 1. close_auction(p_item_id): single-item authoritative close used by BOTH
--    the worker sweep (close_due_auctions) and the manual status endpoint.
--    Same winner resolution, analytics and payment initialization.
-- 2. close_due_auctions() refactored to delegate to close_auction() —
--    identical external contract (jsonb array of closed auctions).
-- 3. transactions ledger: external_id for cross-path idempotency
--    (confirm-payment and webhook share `payment:<pi>`; refunds share
--    `refund:<id>`), plus currency column.
-- =====================================================================

-- ---------------------------------------------------------------------
-- Ledger columns
-- ---------------------------------------------------------------------
alter table public.transactions
  add column if not exists external_id text,
  add column if not exists currency    text not null default 'usd';

-- One ledger row per external event id (payment intent settlement or
-- refund). Partial: rows without external_id are unconstrained.
create unique index if not exists transactions_external_id_key
  on public.transactions (external_id)
  where external_id is not null;

create index if not exists transactions_payment_intent_idx
  on public.transactions (payment_intent_id);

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
-- close_due_auctions — now delegates to close_auction per due item.
-- Same return contract: jsonb array of {itemId,...,result} for auctions
-- actually closed this sweep ('sold'/'closed' only — 'skipped' results
-- are filtered out so callers only see real transitions).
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
