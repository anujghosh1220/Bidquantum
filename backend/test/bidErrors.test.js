const { test } = require('node:test');
const assert = require('node:assert');
const { bidErrorResponse } = require('../routes/bidRoutes');

function mockRes() {
  return {
    statusCode: null,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; }
  };
}

test('maps ITEM_NOT_FOUND to 404', () => {
  const res = mockRes();
  bidErrorResponse({ message: 'ITEM_NOT_FOUND: Auction does not exist' }, res);
  assert.strictEqual(res.statusCode, 404);
  assert.strictEqual(res.body.code, 'ITEM_NOT_FOUND');
});

test('maps AUCTION_CLOSED to 409', () => {
  const res = mockRes();
  bidErrorResponse({ message: 'AUCTION_CLOSED: This auction has ended' }, res);
  assert.strictEqual(res.statusCode, 409);
});

test('maps SELLER_CANNOT_BID to 403', () => {
  const res = mockRes();
  bidErrorResponse({ message: 'SELLER_CANNOT_BID: Sellers cannot bid on their own items' }, res);
  assert.strictEqual(res.statusCode, 403);
});

test('maps BID_TOO_LOW and BID_INCREMENT_TOO_SMALL to 400', () => {
  for (const prefix of ['BID_TOO_LOW', 'BID_INCREMENT_TOO_SMALL', 'INVALID_BID_AMOUNT']) {
    const res = mockRes();
    bidErrorResponse({ message: `${prefix}: detail` }, res);
    assert.strictEqual(res.statusCode, 400, prefix);
    assert.strictEqual(res.body.code, prefix);
  }
});

test('unknown errors default to 400 with the raw message', () => {
  const res = mockRes();
  bidErrorResponse({ message: 'SOMETHING_ELSE happened' }, res);
  assert.strictEqual(res.statusCode, 400);
});
