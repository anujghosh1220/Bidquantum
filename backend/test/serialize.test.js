const { test } = require('node:test');
const assert = require('node:assert');
const { serializeItem, serializeBid, serializeProfile } = require('../lib/serialize');

test('serializeItem maps snake_case to the legacy camelCase shape', () => {
  const row = {
    id: 'uuid-1', legacy_id: 7, title: 'Vase',
    seller_id: 'uuid-s', seller_name: 'Ann', sellerUsername: 'ann',
    item_detail: 'details', hearts: 3,
    starting_price: '10.00', current_bid: '25.50', previous_bid: '20.00',
    product_details: 'meta', predicted_starting_price: '15.00',
    image_url: 'https://x/img.png', status: 'active',
    list_date: '2025-01-01T00:00:00Z', end_time: null,
    created_at: '2025-01-01T00:00:00Z', updated_at: '2025-01-02T00:00:00Z'
  };
  const item = serializeItem(row);
  assert.strictEqual(item.id, 'uuid-1');
  assert.strictEqual(item._id, 'uuid-1');
  assert.strictEqual(item.currentBid, 25.5);
  assert.strictEqual(item.predictedStartingPrice, 15);
  assert.strictEqual(item.image, 'https://x/img.png');
  assert.strictEqual(item.itemDetail, 'details');
  assert.strictEqual(item.sellerName, 'Ann');
  assert.strictEqual(item.status, 'active');
});

test('serializeBid exposes bidAmount/username/bidTime', () => {
  const bid = serializeBid({
    id: 'b1', item_id: 'i1', user_id: 'u1', username: 'bob',
    bid_amount: '30.25', bid_time: '2025-01-01T00:00:00Z'
  });
  assert.strictEqual(bid.bidAmount, 30.25);
  assert.strictEqual(bid.username, 'bob');
  assert.strictEqual(bid.itemId, 'i1');
});

test('serializeProfile hides nothing sensitive but maps isAdmin', () => {
  const p = serializeProfile({ id: 'u1', username: 'ann', email: 'a@b.c', is_admin: true, profile_picture: 'pic' });
  assert.strictEqual(p.isAdmin, true);
  assert.strictEqual(p.profilePicture, 'pic');
  assert.strictEqual(p.profilePhoto, 'pic');
});

test('serializers pass through null/undefined safely', () => {
  assert.strictEqual(serializeItem(null), null);
  assert.strictEqual(serializeBid(undefined), undefined);
});
