// Cyclists (M7.3, #126): bicycles ride the road lanes in the traffic, the expert and the other
// cars keep clear of them, and each rider pedals.
import test from 'node:test';
import assert from 'node:assert/strict';
import { runCity } from '../src/sim/harness.js';
import { BIKE } from '../src/sim/bike-dims.js';

test('seed 3, 8 bicycles among 30 cars and 50 pedestrians, 5 minutes: no collisions, all ride', async () => {
  const r = await runCity({ seed: 3, seconds: 300, bikes: 8 });
  console.log(`  bikes: ${r.bikes.count}, ${(r.bikes.distance / 1000).toFixed(2)} km, collisions with them ${r.bikes.collisions}; ` +
    `ego collisions ${r.ego.collisions}, all ${JSON.stringify(r.counts)}`);
  assert.equal(r.bikes.count, 8);
  assert.equal(r.bikes.collisions, 0);
  assert.equal(r.ego.collisions, 0);
  assert.equal(r.counts.collision, 0);
  // Every bicycle covers ground, at a bicycle's pace: at most its top speed on average.
  assert.ok(r.bikes.distance > 8 * 300 * 1.5, `${r.bikes.distance} m`);
  assert.ok(r.bikes.distance < 8 * 300 * BIKE.speed);
});
