const { test } = require('node:test');
const assert = require('node:assert');
const { parseArgs } = require('../scripts/migrate');

const argv = (...args) => ['node', 'migrate.js', ...args];

test('rejects unknown arguments', () => {
  const r = parseArgs(argv('--dry'));
  assert.ok(r.error);
  assert.match(r.error, /--dry/);
});

test('rejects arbitrary args that previously silently migrated', () => {
  for (const bad of ['--force', 'prod', '--yes --extra', '-y']) {
    const r = parseArgs(argv(...bad.split(' ')));
    assert.ok(r.error, `expected error for ${bad}`);
  }
});

test('refuses bare invocation with no flag', () => {
  const r = parseArgs(argv());
  assert.ok(r.error);
  assert.match(r.error, /--status, --dry-run, or --yes/);
});

test('--status is read-only mode', () => {
  assert.deepStrictEqual(parseArgs(argv('--status')), { mode: 'status' });
});

test('--dry-run does not apply', () => {
  assert.deepStrictEqual(parseArgs(argv('--dry-run')), { mode: 'dry-run' });
});

test('--yes applies', () => {
  assert.deepStrictEqual(parseArgs(argv('--yes')), { mode: 'apply' });
});

test('conflicting flags are rejected', () => {
  assert.ok(parseArgs(argv('--yes', '--status')).error);
  assert.ok(parseArgs(argv('--dry-run', '--yes')).error);
});
