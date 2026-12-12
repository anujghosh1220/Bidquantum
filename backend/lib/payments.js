// Shared payment/bid settlement helpers.

// Marks ONLY the winning (highest) bid on an item as paid for a given
// payment intent. The "winner" is derived from the bids table itself —
// never from client-supplied ids. Returns the number of bids updated
// (0 means the payer does not hold the top bid on that item).
const markWinningBidPaid = async (query, paymentIntentId, itemId, userId) => {
  const res = await query(
    `with top as (
       select id, user_id
       from public.bids
       where item_id = $2
       order by bid_amount desc, bid_time desc
       limit 1
     )
     update public.bids b
     set payment_status = 'paid', payment_intent_id = $1
     from top
     where b.id = top.id and top.user_id = $3
     returning b.id`,
    [paymentIntentId, itemId, userId]
  );
  return res.length;
};

module.exports = { markWinningBidPaid };
