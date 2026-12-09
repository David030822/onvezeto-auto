// The benchmark's network candidates build and run in Node (the same module runs in the worker).
import test from 'node:test';
import assert from 'node:assert/strict';
import { runNnBench, BENCH_NETS } from '../src/bench/nn-bench.js';

test('runNnBench() measures every candidate network', async () => {
  const r = await runNnBench({ rounds: 1, samples: 32, forwardMs: 5 });
  assert.deepEqual(Object.keys(r), Object.keys(BENCH_NETS));
  for (const v of Object.values(r)) { assert.ok(v.forward > 0); assert.ok(v.train > 0); }
});
