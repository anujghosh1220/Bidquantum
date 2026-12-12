const { query } = require('../config/db');
const { serializeBid } = require('../lib/serialize');

class Bid {
  static async findByItemId(itemId) {
    const rows = await query(
      `select * from public.bids
       where item_id = $1
       order by bid_amount desc, bid_time desc`,
      [itemId]
    );
    return rows.map(serializeBid);
  }

  static async findByUserId(userId) {
    const rows = await query(
      `select b.*, i.title AS item_title, i.image_url AS item_image
       from public.bids b
       left join public.items i on i.id = b.item_id
       where b.user_id = $1
       order by b.bid_time desc`,
      [userId]
    );
    return rows.map((b) => serializeBid({
      ...b,
      itemTitle: b.item_title || null,
      itemImage: b.item_image || null
    }));
  }

  static async findHighestBid(itemId) {
    const rows = await query(
      `select * from public.bids
       where item_id = $1
       order by bid_amount desc, bid_time desc
       limit 1`,
      [itemId]
    );
    return rows[0] ? serializeBid(rows[0]) : null;
  }

  static async findAll() {
    const rows = await query(
      `select b.*, i.title AS item_title, coalesce(b.username, p.username, 'Anonymous') AS bidder_name
       from public.bids b
       left join public.items i on i.id = b.item_id
       left join public.profiles p on p.id = b.user_id
       order by b.bid_time desc`
    );
    return rows.map((b) => serializeBid({
      ...b,
      itemTitle: b.item_title || null,
      username: b.bidder_name || 'Anonymous'
    }));
  }

  // Atomic bid placement via the place_bid() Postgres function.
  // Throws an Error whose message starts with the BID_ERROR_MAP prefix.
  static async placeBid(itemId, userId, amount) {
    const rows = await query(
      `select public.place_bid($1::uuid, $2::uuid, $3::numeric) as result`,
      [itemId, userId, amount]
    );
    return rows[0].result; // { bid, item }
  }
}

module.exports = Bid;
