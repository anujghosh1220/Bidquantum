const express = require('express');
const router = express.Router();
const stripeService = require('../config/stripe');
const { query } = require('../config/db');
const { verifyToken, requireAdmin } = require('../middleware/auth');
const { serializePayment } = require('../lib/serialize');
const { markWinningBidPaid } = require('../lib/payments');
const { recordTransaction, PAYMENT_EXTERNAL_ID, REFUND_EXTERNAL_ID } = require('../lib/ledger');
const { transaction } = require('../config/db');
const realtime = require('../lib/realtime');

// All payment endpoints require authentication.
router.use(verifyToken);

const badRequest = (res, message) => res.status(400).json({ message });

// Create payment intent for an auction bid / purchase.
// userId is ALWAYS taken from the verified token — never trust the body.
router.post('/create-payment-intent', async (req, res) => {
  try {
    const { amount, itemId, paymentType = 'auction_bid' } = req.body;
    const userId = req.user.id;

    const amt = parseFloat(amount);
    if (!amt || amt <= 0 || !itemId) {
      return badRequest(res, 'Valid amount and itemId are required');
    }

    const item = await query(`select id from public.items where id = $1 limit 1`, [itemId]);
    if (!item.length) return res.status(404).json({ message: 'Item not found' });

    const paymentIntent = await stripeService.createPaymentIntent(amt, itemId, userId, paymentType);

    // Persist the pending payment (idempotent on payment_intent_id).
    await query(
      `insert into public.payments
         (payment_intent_id, user_id, item_id, amount, currency, status, payment_type, metadata)
       values ($1,$2,$3,$4,'usd','pending',$5,$6)
       on conflict (payment_intent_id) do nothing`,
      [paymentIntent.paymentIntentId, userId, itemId, amt, paymentType,
       JSON.stringify({ source: 'create-payment-intent' })]
    );

    res.json(paymentIntent);
  } catch (error) {
    console.error('Payment intent creation error:', error);
    res.status(500).json({ message: 'Failed to create payment intent' });
  }
});

// Create payment intent for listing fees
router.post('/create-listing-payment', async (req, res) => {
  try {
    const { amount } = req.body;
    const userId = req.user.id;
    const amt = parseFloat(amount);
    if (!amt || amt <= 0) return badRequest(res, 'Valid amount is required');

    const paymentIntent = await stripeService.createListingPaymentIntent(amt, userId);

    await query(
      `insert into public.payments
         (payment_intent_id, user_id, item_id, amount, currency, status, payment_type, metadata)
       values ($1,$2,null,$3,'usd','pending','listing_fee',$4)
       on conflict (payment_intent_id) do nothing`,
      [paymentIntent.paymentIntentId, userId, amt, JSON.stringify({ source: 'create-listing-payment' })]
    );

    res.json(paymentIntent);
  } catch (error) {
    console.error('Listing payment creation error:', error);
    res.status(500).json({ message: 'Failed to create listing payment' });
  }
});

// Confirm payment — verifies status server-side with Stripe before
// marking anything paid. The frontend response alone is never trusted.
router.post('/confirm-payment', async (req, res) => {
  try {
    const { paymentIntentId } = req.body;
    if (!paymentIntentId) return badRequest(res, 'Payment intent ID is required');

    // Ensure the payment belongs to the caller (or caller is admin).
    const rows = await query(
      `select * from public.payments where payment_intent_id = $1 limit 1`,
      [paymentIntentId]
    );
    const payment = rows[0];
    if (payment && payment.user_id !== req.user.id && !req.user.isAdmin) {
      return res.status(403).json({ message: 'Forbidden' });
    }

    // Idempotent: an already-completed payment returns success without
    // re-touching Stripe or bid rows.
    if (payment && payment.status === 'completed') {
      return res.json({ success: true, message: 'Payment already confirmed', data: { status: 'succeeded' } });
    }

    const result = await stripeService.confirmPayment(paymentIntentId);

    if (result.success) {
      // For auction payments, validate against the AUTHORITATIVE auction
      // state before touching any rows: the item must be finalized
      // ('sold'/'delivered'), the DB-recorded winner must be the payer,
      // and both the stored and Stripe-confirmed amounts must equal the
      // winning bid. Client metadata is never trusted for identity.
      let auctionCheck = null;
      if (result.metadata?.type === 'auction_bid' && payment?.item_id) {
        const itemRows = await query(
          `select status, winner_id, seller_id from public.items where id = $1 limit 1`,
          [payment.item_id]
        );
        const item = itemRows[0];
        const winRows = await query(
          `select id, user_id, bid_amount from public.bids
           where item_id = $1
           order by bid_amount desc, bid_time desc
           limit 1`,
          [payment.item_id]
        );
        const win = winRows[0];
        const amountOk = (v) => win && Math.abs(Number(v) - Number(win.bid_amount)) < 0.01;

        if (!item || !['sold', 'delivered'].includes(item.status)) {
          return res.status(409).json({ message: 'Auction has not been finalized yet' });
        }
        if (!item.winner_id || item.winner_id !== payment.user_id) {
          return res.status(403).json({ message: 'Only the finalized auction winner can confirm this payment' });
        }
        if (!win || win.user_id !== payment.user_id) {
          return res.status(403).json({ message: 'Payer is not the winning bidder for this item' });
        }
        if (!amountOk(payment.amount) || (result.amount != null && !amountOk(result.amount))) {
          return res.status(409).json({ message: 'Payment amount does not match the winning bid' });
        }
        auctionCheck = { itemId: payment.item_id, userId: payment.user_id, sellerId: item.seller_id };
      }

      // Payment row + winning bid + ledger entry commit together.
      await transaction(async (client) => {
        const q = async (sql, params) => (await client.query(sql, params)).rows;
        await q(
          `update public.payments set status = 'completed', processed_at = now()
           where payment_intent_id = $1 and status <> 'refunded'`,
          [paymentIntentId]
        );
        if (auctionCheck) {
          await markWinningBidPaid(q, paymentIntentId, auctionCheck.itemId, auctionCheck.userId);
        }
        if (payment) {
          await recordTransaction(q, {
            paymentIntentId,
            userId: payment.user_id,
            itemId: payment.item_id,
            type: 'payment',
            amount: payment.amount,
            currency: payment.currency || 'usd',
            externalId: PAYMENT_EXTERNAL_ID(paymentIntentId),
            description: `Payment confirmed via API (${result.metadata?.type || payment.payment_type})`
          });
        }
      });

      // Post-commit realtime notification. Only published when this call
      // performed the pending/failed → completed transition (the early
      // return above handles already-completed replays).
      if (payment && payment.status !== 'completed' && payment.status !== 'refunded') {
        realtime.publishPaymentCompleted({
          userId: payment.user_id,
          itemId: payment.item_id,
          amount: payment.amount,
          currency: payment.currency,
          sellerId: auctionCheck?.sellerId || null
        }).catch(() => {});
      }

      return res.json({ success: true, message: 'Payment confirmed successfully', data: result });
    }

    await query(
      `update public.payments set status = 'failed'
       where payment_intent_id = $1 and status = 'pending'`,
      [paymentIntentId]
    );

    res.json({ success: false, message: 'Payment not successful', status: result.status });
  } catch (error) {
    console.error('Payment confirmation error:', error);
    res.status(500).json({ message: 'Failed to confirm payment' });
  }
});

// Create escrow hold for auction winner
router.post('/create-escrow-hold', async (req, res) => {
  try {
    if (!req.user.isAdmin) return res.status(403).json({ message: 'Admin access required' });
    const { amount, itemId, winnerId, sellerId } = req.body;
    const amt = parseFloat(amount);
    if (!amt || amt <= 0 || !itemId || !winnerId || !sellerId) {
      return badRequest(res, 'Amount, itemId, winnerId, and sellerId are required');
    }

    const escrowHold = await stripeService.createEscrowHold(amt, itemId, winnerId, sellerId);

    await query(
      `insert into public.escrow_holds
         (payment_intent_id, item_id, winner_id, seller_id, amount, status)
       values ($1,$2,$3,$4,$5,'hold')
       on conflict (payment_intent_id) do nothing`,
      [escrowHold.paymentIntentId, itemId, winnerId, sellerId, amt]
    );

    res.json(escrowHold);
  } catch (error) {
    console.error('Escrow hold creation error:', error);
    res.status(500).json({ message: 'Failed to create escrow hold' });
  }
});

// Release escrow funds to seller (admin only)
router.post('/release-escrow-funds', async (req, res) => {
  try {
    if (!req.user.isAdmin) return res.status(403).json({ message: 'Admin access required' });
    const { paymentIntentId } = req.body;
    if (!paymentIntentId) return badRequest(res, 'Payment intent ID is required');

    const result = await stripeService.releaseEscrowFunds(paymentIntentId);
    if (!result.success) {
      return res.status(400).json({ success: false, message: 'Failed to release escrow funds' });
    }

    await query(
      `update public.escrow_holds set status = 'released', released_at = now()
       where payment_intent_id = $1`,
      [paymentIntentId]
    );

    res.json({ success: true, message: 'Escrow funds released successfully', data: result });
  } catch (error) {
    console.error('Escrow release error:', error);
    res.status(500).json({ message: 'Failed to release escrow funds' });
  }
});

// Process refund (admin only)
router.post('/refund', async (req, res) => {
  try {
    if (!req.user.isAdmin) return res.status(403).json({ message: 'Admin access required' });
    const { paymentIntentId, reason } = req.body;
    if (!paymentIntentId) return badRequest(res, 'Payment intent ID is required');

    const refund = await stripeService.refundPayment(paymentIntentId, reason || 'requested_by_customer');
    if (!refund.success) {
      return res.status(400).json({ success: false, message: 'Failed to process refund' });
    }

    const paymentRows = await query(
      `select user_id, item_id, amount, currency from public.payments
       where payment_intent_id = $1 limit 1`,
      [paymentIntentId]
    );
    const pay = paymentRows[0];

    await query(
      `update public.payments set status = 'refunded', refund_id = $2, refunded_at = now()
       where payment_intent_id = $1 and status <> 'refunded'`,
      [paymentIntentId, refund.refundId]
    );

    if (pay) {
      await recordTransaction(query, {
        paymentIntentId,
        userId: pay.user_id,
        itemId: pay.item_id,
        type: 'refund',
        amount: pay.amount,
        currency: pay.currency || 'usd',
        status: 'refunded',
        externalId: REFUND_EXTERNAL_ID(refund.refundId, paymentIntentId),
        description: `Refund ${refund.refundId} (${reason || 'requested_by_customer'})`
      });
    }

    res.json({ success: true, message: 'Refund processed successfully', data: refund });
  } catch (error) {
    console.error('Refund processing error:', error);
    res.status(500).json({ message: 'Failed to process refund' });
  }
});

// Create seller connected account (self-service onboarding)
router.post('/create-seller-account', async (req, res) => {
  try {
    const { email, businessInfo } = req.body;
    const userId = req.user.id;
    if (!email) return badRequest(res, 'Email is required');

    const account = await stripeService.createConnectedAccount({ email, ...businessInfo });

    await query(
      `update public.profiles set stripe_account_id = $1, seller_status = 'pending' where id = $2`,
      [account.accountId, userId]
    );

    const accountLink = await stripeService.createAccountLink(account.accountId);

    res.json({
      accountId: account.accountId,
      onboardingUrl: accountLink.url,
      expiresAt: accountLink.expires_at
    });
  } catch (error) {
    console.error('Seller account creation error:', error);
    res.status(500).json({ message: 'Failed to create seller account' });
  }
});

// Payment history — own payments, or any for admin
router.get('/payment-history/:userId', async (req, res) => {
  try {
    const { userId } = req.params;
    if (userId !== req.user.id && !req.user.isAdmin) {
      return res.status(403).json({ message: 'Forbidden' });
    }

    const rows = await query(
      `select p.*, i.title AS item_title
       from public.payments p
       left join public.items i on i.id = p.item_id
       where p.user_id = $1
       order by p.created_at desc`,
      [userId]
    );

    res.json(rows.map((p) => serializePayment({ ...p, seller_name: null })));
  } catch (error) {
    console.error('Payment history retrieval error:', error);
    res.status(500).json({ message: 'Failed to retrieve payment history' });
  }
});

module.exports = router;
