-- 0005_order_fulfillment_nullable.sql
-- An order is created at 'awaiting_fulfillment' BEFORE the buyer picks a
-- fulfillment method, so fulfillment_method must be nullable until the
-- buyer confirms. Amounts are provisional until then (fee = 0, total =
-- winning amount) and recomputed authoritatively at confirmation.

alter table public.orders alter column fulfillment_method drop not null;
alter table public.orders alter column fulfillment_method drop default;
