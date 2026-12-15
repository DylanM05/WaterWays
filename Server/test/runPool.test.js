const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runPool } = require('../utilities/runPool');

test('runPool runs every item, never more than the limit at once', async () => {
  let running = 0;
  let peak = 0;
  const done = [];
  await runPool([1, 2, 3, 4, 5, 6, 7], 3, async item => {
    peak = Math.max(peak, ++running);
    await Promise.resolve();
    running--;
    done.push(item);
  });
  assert.deepEqual(done.sort(), [1, 2, 3, 4, 5, 6, 7]);
  assert.equal(peak, 3);
  await runPool([], 3, () => assert.fail('no items, no calls'));
});
