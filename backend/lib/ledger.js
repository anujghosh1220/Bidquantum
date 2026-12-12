// Financial transaction ledger.
//
// Every settled financial event gets exactly one row in public.transactions.
// Idempotency is enforced by the partial unique index on external_id:
//   payment settlement -> 'payment:<payment_intent_id>'
//   refund             -> 'refund:<stripe refund id or payment_intent_id>'
// The same external_id is used by BOTH the confirm-payment route and the
// Stripe webhook, so whichever path runs first wins and replays are no-ops.
// Failed/pending payments never produce ledger rows.

const PAYMENT_EXTERNAL_ID = (paymentIntentId) => `payment:${paymentIntentId}`;
const REFUND_EXTERNAL_ID = (refundId, paymentIntentId) =>
  `refund:${refundId || paymentIntentId}`;

// q is a query function returning rows (works with both db.query and a
// transaction client adapter). Returns true when a row was inserted.
const recordTransaction = async (q, {
  paymentIntentId,
  userId,
  itemId,
  type,               // 'payment' | 'refund' | 'payout' | ...
  amount,
  currency = 'usd',
  status = 'completed',
  externalId,
  description = null
}) => {
  const rows = await q(
    `insert into public.transactions
       (payment_intent_id, user_id, item_id, transaction_type, amount,
        currency, fee, net_amount, status, description, external_id,
        processed_at, created_at)
     values ($1,$2,$3,$4,$5,$6,0,$5,$7,$8,$9, now(), now())
     on conflict (external_id) where external_id is not null do nothing
     returning id`,
    [paymentIntentId, userId, itemId, type, amount, currency, status,
     description, externalId]
  );
  return rows.length > 0;
};

module.exports = { recordTransaction, PAYMENT_EXTERNAL_ID, REFUND_EXTERNAL_ID };
