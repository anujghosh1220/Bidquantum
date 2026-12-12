const express = require('express');
const router = express.Router();
const stripeService = require('../config/stripe');
const { query, transaction } = require('../config/db');
const { markWinningBidPaid } = require('../lib/payments');
const { recordTransaction, PAYMENT_EXTERNAL_ID, REFUND_EXTERNAL_ID } = require('../lib/ledger');
const realtime = require('../lib/realtime');

// POST /api/payments/webhook
// IMPORTANT: mounted BEFORE express.json() in app.js so req.body is the
// raw Buffer required for Stripe signature verification.
// Idempotent: each Stripe event.id is recorded in stripe_events; replayed
// deliveries are acknowledged but not reprocessed.
router.post('/', async (req, res) => {
  const sig = req.headers['stripe-signature'];
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;

  if (!webhookSecret) {
    console.error('STRIPE_WEBHOOK_SECRET is not configured');
    return res.status(500).send('Webhook not configured');
  }

  let event;
  try {
    event = stripeService.getStripeClient().webhooks.constructEvent(req.body, sig, webhookSecret);
  } catch (err) {
    console.log(`Webhook signature verification failed: ${err.message}`);
    return res.status(400).send(`Webhook Error: ${err.message}`);
  }

  // Idempotency check — insert the event id first; a conflict means replay.
  const inserted = await query(
    `insert into public.stripe_events (event_id, event_type)
     values ($1, $2)
     on conflict (event_id) do nothing
     returning event_id`,
    [event.id, event.type]
  );
  if (!inserted.length) {
    return res.json({ received: true, duplicate: true });
  }

  try {
    switch (event.type) {
      case 'payment_intent.succeeded': {
        const pi = event.data.object;

        // Look up the trusted DB record first — never trust event metadata
        // for user/item identity. Stripe's amount (cents) must match the
        // recorded payment amount.
        const payRows = await query(
          `select p.id, p.user_id, p.item_id, p.amount, p.currency, p.status, p.payment_type,
                  i.seller_id
           from public.payments p
           left join public.items i on i.id = p.item_id
           where p.payment_intent_id = $1 limit 1`,
          [pi.id]
        );
        const pay = payRows[0];
        if (!pay) {
          console.log(`Webhook ${event.id}: no payment row for ${pi.id}`);
          break;
        }
        if (pi.amount != null && Math.abs(pi.amount / 100 - Number(pay.amount)) >= 0.01) {
          console.error(`Webhook ${event.id}: amount mismatch for ${pi.id} ` +
            `(stripe=${pi.amount / 100} db=${pay.amount}) — marking failed`);
          await query(
            `update public.payments set status = 'failed'
             where payment_intent_id = $1 and status = 'pending'`,
            [pi.id]
          );
          break;
        }

        // For auction payments, only settle when the DB-finalized winner
        // matches the payer and the amount equals the winning bid.
        let auctionOk = false;
        if (pay.payment_type === 'auction_bid' && pay.item_id && pay.user_id) {
          const chk = await query(
            `select i.status, i.winner_id,
                    (select bid_amount from public.bids b
                      where b.item_id = i.id
                      order by b.bid_amount desc, b.bid_time desc limit 1) AS win_amount
             from public.items i where i.id = $1 limit 1`,
            [pay.item_id]
          );
          const item = chk[0];
          auctionOk = Boolean(item)
            && ['sold', 'delivered'].includes(item.status)
            && item.winner_id === pay.user_id
            && item.win_amount != null
            && Math.abs(Number(item.win_amount) - Number(pay.amount)) < 0.01;
          if (!auctionOk) {
            console.log(`Webhook ${event.id}: payment ${pi.id} does not match ` +
              `a finalized winning bid — payment recorded, bid left unpaid`);
          }
        }

        await transaction(async (client) => {
          const q = async (sql, params) => (await client.query(sql, params)).rows;
          // Never downgrade a refunded payment; completed→completed is a no-op.
          await q(
            `update public.payments set status = 'completed', processed_at = now()
             where payment_intent_id = $1 and status <> 'refunded'`,
            [pi.id]
          );
          if (auctionOk) {
            await markWinningBidPaid(q, pi.id, pay.item_id, pay.user_id);
          }
          // Ledger entry — deduped by external_id so API-confirm and
          // webhook paths can't double-record the same settlement.
          await recordTransaction(q, {
            paymentIntentId: pi.id,
            userId: pay.user_id,
            itemId: pay.item_id,
            type: 'payment',
            amount: pay.amount,
            currency: pay.currency || 'usd',
            externalId: PAYMENT_EXTERNAL_ID(pi.id),
            description: `Stripe payment_intent.succeeded (${event.id})`
          });
        });

        // Post-commit realtime notification — only when THIS delivery
        // performed the transition (replays see status already 'completed').
        if (pay.status !== 'completed' && pay.status !== 'refunded') {
          realtime.publishPaymentCompleted({
            userId: pay.user_id,
            itemId: pay.item_id,
            amount: pay.amount,
            currency: pay.currency,
            sellerId: pay.seller_id || null
          }).catch(() => {});
        }
        break;
      }

      case 'payment_intent.payment_failed': {
        const pi = event.data.object;
        await query(
          `update public.payments set status = 'failed'
           where payment_intent_id = $1 and status = 'pending'`,
          [pi.id]
        );
        break;
      }

      case 'charge.refunded': {
        const charge = event.data.object;
        const piId = typeof charge.payment_intent === 'string'
          ? charge.payment_intent : charge.payment_intent?.id;
        if (piId) {
          const refundId = charge.refunds?.data?.[0]?.id || null;
          const payRows = await query(
            `select user_id, item_id, amount, currency from public.payments
             where payment_intent_id = $1 limit 1`,
            [piId]
          );
          await query(
            `update public.payments set status = 'refunded', refund_id = $2, refunded_at = now()
             where payment_intent_id = $1 and status <> 'refunded'`,
            [piId, refundId]
          );
          // Mirror the refund onto the settled bid, if any.
          await query(
            `update public.bids set payment_status = 'refunded'
             where payment_intent_id = $1 and payment_status = 'paid'`,
            [piId]
          );
          const pay = payRows[0];
          if (pay) {
            await recordTransaction(query, {
              paymentIntentId: piId,
              userId: pay.user_id,
              itemId: pay.item_id,
              type: 'refund',
              amount: pay.amount,
              currency: pay.currency || 'usd',
              status: 'refunded',
              externalId: REFUND_EXTERNAL_ID(refundId, piId),
              description: `Stripe charge.refunded (${event.id})`
            });
          }
        }
        break;
      }

      case 'account.updated': {
        const account = event.data.object;
        const chargesEnabled = account.charges_enabled;
        await query(
          `update public.profiles set seller_status = $1 where stripe_account_id = $2`,
          [chargesEnabled ? 'active' : 'pending', account.id]
        );
        break;
      }

      default:
        console.log(`Unhandled Stripe event type: ${event.type}`);
    }

    res.json({ received: true });
  } catch (err) {
    // Remove the idempotency record so Stripe's retry can reprocess.
    await query(`delete from public.stripe_events where event_id = $1`, [event.id]).catch(() => {});
    console.error(`Webhook handler error for ${event.type}:`, err);
    // Return 500 so Stripe retries the event.
    res.status(500).json({ error: 'Webhook handler failed' });
  }
});

module.exports = router;
