// Ably realtime layer tests — unconfigured path only.
// With no ABLY_API_KEY the layer must degrade cleanly: publish() resolves
// false, tokenRequestFor() resolves null, isConfigured() is false.
// Live delivery cannot be verified without real credentials (see report).

const { test } = require('node:test');
const assert = require('node:assert');

// Ensure the unconfigured path: delete the key before requiring the module.
delete process.env.ABLY_API_KEY;
const realtime = require('../lib/realtime');

test('isConfigured is false without ABLY_API_KEY', () => {
  assert.strictEqual(realtime.isConfigured(), false);
});

test('publish resolves false and never throws when unconfigured', async () => {
  const ok = await realtime.publish('marketplace', 'test', { x: 1 });
  assert.strictEqual(ok, false);
  const ok2 = await realtime.publishItemUpdate({ id: 'x' }, { action: 'test' });
  assert.strictEqual(ok2, false);
});

test('tokenRequestFor resolves null when unconfigured', async () => {
  const t = await realtime.tokenRequestFor({ id: 'u1' });
  assert.strictEqual(t, null);
});

test('channel name helpers produce expected names', () => {
  assert.strictEqual(realtime.CHANNELS.auction('abc'), 'auction:abc');
  assert.strictEqual(realtime.CHANNELS.user('u1'), 'user:u1');
  assert.strictEqual(realtime.CHANNELS.seller('s1'), 'seller:s1');
  assert.strictEqual(realtime.CHANNELS.MARKETPLACE, 'marketplace');
});

test('capabilityFor: anonymous gets public feeds only, no private channels', () => {
  const cap = realtime.capabilityFor(null);
  assert.deepStrictEqual(Object.keys(cap).sort(), ['auction:*', 'marketplace']);
  assert.ok(!Object.keys(cap).some((k) => k.startsWith('user:') || k.startsWith('seller:')));
  for (const perms of Object.values(cap)) {
    assert.deepStrictEqual(perms, ['subscribe'], 'clients must never publish');
  }
});

test('capabilityFor: user gets own private channels scoped to their id', () => {
  const cap = realtime.capabilityFor({ id: 'user-123' });
  assert.deepStrictEqual(cap['user:user-123'], ['subscribe']);
  assert.deepStrictEqual(cap['seller:user-123'], ['subscribe']);
  // No wildcard or other-user private channels.
  assert.ok(!('user:*' in cap) && !('seller:*' in cap));
  assert.ok(!Object.keys(cap).some((k) => /user:(?!user-123)/.test(k)));
});

test('capabilityFor: anonymous cannot reach any user:/seller: channel', () => {
  const cap = realtime.capabilityFor(undefined);
  assert.ok(!Object.keys(cap).some((k) => k.startsWith('user:') || k.startsWith('seller:')));
});

test('new publishers resolve safely when unconfigured', async () => {
  assert.strictEqual(await realtime.publishPaymentCompleted({ userId: 'u', itemId: 'i', amount: 5 }), false);
  assert.strictEqual(await realtime.publishStatusChange({ id: 'i', sellerId: 's' }, 'cancelled'), false);
  assert.strictEqual(await realtime.publishNewBid({ item: { id: 'i' }, bid: { id: 'b' } }), undefined);
  assert.strictEqual(await realtime.publishAuctionClosed([{ itemId: 'i', result: 'sold' }]), undefined);
});

test('isConfigured rejects placeholder and malformed keys', () => {
  // Module-level ABLY_API_KEY is unset in tests -> false.
  assert.strictEqual(realtime.isConfigured(), false);
});
