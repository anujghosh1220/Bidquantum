const { query } = require('../config/db');
const { serializeItem } = require('../lib/serialize');

const ITEM_SELECT = `
  i.*,
  p.username AS seller_username
`;
const ITEM_FROM = `
  from public.items i
  left join public.profiles p on p.id = i.seller_id
`;

const withSeller = (row) => {
  if (!row) return row;
  const { seller_username, ...rest } = row;
  return { ...rest, sellerUsername: seller_username || null };
};

class Item {
  static async create(itemData) {
    const rows = await query(
      `insert into public.items
         (title, seller_id, seller_name, item_detail, hearts, starting_price,
          current_bid, previous_bid, product_details, predicted_starting_price,
          image_url, status, list_date, end_time,
          fulfillment_methods, pickup_address, pickup_instructions,
          delivery_fee, delivery_notes, estimated_delivery_days, delivery_regions)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)
       returning *`,
      [
        itemData.title,
        itemData.sellerId || null,
        itemData.sellerName || null,
        itemData.itemDetail || null,
        itemData.hearts ?? 0,
        itemData.startingPrice ?? null,
        itemData.currentBid ?? 0,
        itemData.previousBid ?? null,
        itemData.productDetails || '',
        itemData.predictedStartingPrice ?? null,
        itemData.image || itemData.imageUrl || null,
        itemData.status || 'active',
        itemData.listDate || new Date().toISOString(),
        itemData.endTime || null,
        itemData.fulfillmentMethods || ['pickup'],
        itemData.pickupAddress || null,
        itemData.pickupInstructions || null,
        itemData.deliveryFee ?? 0,
        itemData.deliveryNotes || null,
        itemData.estimatedDeliveryDays ?? null,
        itemData.deliveryRegions || null
      ]
    );
    return serializeItem(withSeller(rows[0]));
  }

  static async findAll() {
    const rows = await query(
      `select ${ITEM_SELECT} ${ITEM_FROM} order by i.list_date desc`
    );
    return rows.map((r) => serializeItem(withSeller(r)));
  }

  static async findById(id) {
    const rows = await query(
      `select ${ITEM_SELECT} ${ITEM_FROM} where i.id = $1 limit 1`,
      [id]
    );
    return rows[0] ? serializeItem(withSeller(rows[0])) : null;
  }

  static async findBySellerId(sellerId) {
    const rows = await query(
      `select * from public.items where seller_id = $1 order by list_date desc`,
      [sellerId]
    );
    return rows.map(serializeItem);
  }

  static async updateHearts(id, hearts) {
    await query(`update public.items set hearts = $1 where id = $2`, [hearts, id]);
    return true;
  }

  static async updateStatus(id, status, winnerId = null) {
    await query(
      `update public.items set status = $1, winner_id = coalesce($2, winner_id) where id = $3`,
      [status, winnerId, id]
    );
    return true;
  }

  static async delete(id) {
    await query(`delete from public.items where id = $1`, [id]);
    return true;
  }

  static async search(searchTerm) {
    const safe = searchTerm.replace(/[%_\\]/g, (c) => `\\${c}`);
    const rows = await query(
      `select ${ITEM_SELECT} ${ITEM_FROM}
       where i.title ilike $1 escape '\\' or i.item_detail ilike $1 escape '\\'
       order by i.list_date desc`,
      [`%${safe}%`]
    );
    return rows.map((r) => serializeItem(withSeller(r)));
  }

  // Used by PATCH /items/:id — dynamic column update restricted by caller.
  static async updateFields(id, row) {
    const keys = Object.keys(row);
    if (!keys.length) return this.findById(id);
    const sets = keys.map((k, i) => `${k} = $${i + 2}`);
    const rows = await query(
      `update public.items set ${sets.join(', ')} where id = $1 returning *`,
      [id, ...keys.map((k) => row[k])]
    );
    return rows[0] ? serializeItem(withSeller(rows[0])) : null;
  }
}

module.exports = Item;
