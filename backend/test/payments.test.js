const { test } = require('node:test');
const assert = require('node:assert');
const { markWinningBidPaid } = require('../lib/payments');

// Fake query(): captures SQL+params, returns canned rows.
const fakeQuery = (rows) => {
  const calls = [];
  const fn = async (sql, params) => { calls.push({ sql, params }); return rows; };
  fn.calls = calls;
  return fn;
};

test('marks only the winning bid paid', async () => {
  const q = fakeQuery([{ id: 'bid-1' }]);
  const n = await markWinningBidPaid(q, 'pi_123', 'item-1', 'user-1');
  assert.strictEqual(n, 1);
  assert.strictEqual(q.calls.length, 1);
  const { sql, params } = q.calls[0];
  assert.match(sql, /order by bid_amount desc, bid_time desc/);
  assert.match(sql, /top\.user_id = \$3/);
  assert.deepStrictEqual(params, ['pi_123', 'item-1', 'user-1']);
});

test('returns 0 when payer is not the top bidder', async () => {
  const q = fakeQuery([]);
  const n = await markWinningBidPaid(q, 'pi_123', 'item-1', 'user-2');
  assert.strictEqual(n, 0);
});

test('SQL only updates the single top bid row', async () => {
  const q = fakeQuery([{ id: 'x' }]);
  await markWinningBidPaid(q, 'pi', 'i', 'u');
  const { sql } = q.calls[0];
  // Single-row CTE update — no item_id+user_id blanket update remains.
  assert.doesNotMatch(sql, /where item_id = \$2 and user_id = \$3/);
  assert.match(sql, /limit 1/);
});
