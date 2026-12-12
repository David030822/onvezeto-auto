// Fast-forward harness (M2.6, #43), the M2 exit criterion: ten simulated minutes in the empty
// city with lateral error under 0.6 m throughout, on seeds 1–5 and 2026.
import test from 'node:test';
import assert from 'node:assert/strict';
import { runExpert, formatRun } from '../src/sim/harness.js';
import { SPEED_LIMIT } from '../src/world/lanes.js';

for (const seed of [1, 2, 3, 4, 5, 2026]) {
  test(`seed ${seed}: ten simulated minutes, lateral error < 0.6 m throughout`, () => {
    const r = runExpert({ seed, seconds: 600 });
    console.log(`  ${formatRun(r)}`);
    assert.ok(r.lateral.max < 0.6, `lateral error ${r.lateral.max} m at t = ${r.worst.t.toFixed(1)} s`);
    assert.ok(r.maxSpeed <= SPEED_LIMIT, 'never over the limit');
    assert.ok(r.distance > 4000, 'kept moving');
    assert.ok(r.routesCompleted >= 5 && r.junctions >= 30, 'through many trips and junctions');
  });
}

test('onStep sees every step, and the run is reproducible', () => {
  let n = 0;
  const a = runExpert({ seed: 4, seconds: 30, onStep: () => { n++; } });
  const b = runExpert({ seed: 4, seconds: 30 });
  assert.equal(n, 1800);
  assert.equal(a.distance, b.distance);
  assert.equal(a.lateral.max, b.lateral.max);
});
