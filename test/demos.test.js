// Demonstration recorder (M5.2, #91): the expert in the full city, pushed off its line now and
// then, recorded at 4 Hz. In Node the camera grid is a stub (no WebGL); the page fills it from the
// car's cameras. What is checked here: the schedule, the pushes and the recovery, the labels, and
// that a seed always gives the same samples.
import test from 'node:test';
import assert from 'node:assert/strict';
import { runCity } from '../src/sim/harness.js';
import { DemoRecorder, DEMO } from '../src/train/demos.js';
import { INPUT_SIZE, GRID_SIZE, fillInputs } from '../src/driving/inputs.js';

const emptyGrid = new Float32Array(GRID_SIZE);
const observe = (ctx, out, offset, v) => fillInputs(out, offset, emptyGrid, { ...v, light: null, lead: null });

async function record(seed, seconds) {
  const rec = new DemoRecorder({ seed, capacity: Math.ceil(seconds / DEMO.interval) + 1, inputSize: INPUT_SIZE, observe });
  let maxLateral = 0, lateralAfter = 0, lastPushEnd = -1, wasPushing = false;
  const t0 = performance.now();
  const run = await runCity({ seed, seconds, onStep: (t, ctx) => {
    if (rec.step(t, ctx)) rec.sample(t, ctx);
    const e = Math.abs(ctx.expert.lateral);
    if (e > maxLateral) maxLateral = e;
    const pushing = rec.pushEnds >= 0;
    if (wasPushing && !pushing) lastPushEnd = t;
    wasPushing = pushing;
    // Recovered: 3 s after a push ends the car is back on its line.
    if (lastPushEnd > 0 && t - lastPushEnd > 3 && t - lastPushEnd < 3 + 1e-6 + 1 / 60) lateralAfter = Math.max(lateralAfter, e);
  } });
  return { rec, run, maxLateral, lateralAfter, wall: (performance.now() - t0) / 1000 };
}

test('a 1,000 s run on seed 1 records 4,000 samples with pushes, and the expert recovers from each', async () => {
  const { rec, run, maxLateral, lateralAfter, wall } = await record(1, 1000);
  const r = rec.result();
  let pushed = 0;
  for (let i = 0; i < r.count; i++) pushed += r.perturbed[i];
  let moving = 0, steerSum = 0;
  for (let i = 0; i < r.count; i++) { if (r.labels[i * 2 + 1] > 1) moving++; steerSum += Math.abs(r.labels[i * 2]); }
  console.log(`  ${r.count} samples in ${wall.toFixed(1)} s (${Math.round(r.count / wall)} per s without cameras), ${r.pushes} pushes, ` +
    `${(100 * pushed / r.count).toFixed(1)}% of samples during a push, max lateral ${maxLateral.toFixed(2)} m, ` +
    `3 s after a push at most ${lateralAfter.toFixed(2)} m, ${(100 * moving / r.count).toFixed(0)}% moving, ` +
    `collisions ${run.ego.collisions}, red ${run.ego.redRuns}, ${(run.ego.distance / 1000).toFixed(2)} km`);
  assert.ok(r.count >= 4000, `${r.count} samples`);
  assert.ok(r.pushes >= 100, `${r.pushes} pushes`);
  assert.ok(pushed / r.count > 0.05 && pushed / r.count < 0.3, 'pushes are a minority of the data');
  assert.ok(maxLateral < 2, `pushed at most ${maxLateral.toFixed(2)} m off the line`);
  assert.ok(lateralAfter < 0.4, `back on the line 3 s after a push (${lateralAfter.toFixed(2)} m)`);
  assert.equal(run.ego.collisions, 0, 'the pushes cause no collisions');
  assert.ok(moving / r.count > 0.4, 'the car drives most of the time');
  // Labels are in range: steering a fraction of full lock, target speed within the cap.
  for (let i = 0; i < r.count; i++) {
    assert.ok(Math.abs(r.labels[i * 2]) <= 1 && r.labels[i * 2 + 1] >= 0 && r.labels[i * 2 + 1] <= DEMO.maxSpeed);
  }
});

test('the same seed gives the same samples; another seed does not', async () => {
  const a = (await record(7, 150)).rec.result(), b = (await record(7, 150)).rec.result(), c = (await record(8, 150)).rec.result();
  assert.equal(a.count, b.count);
  assert.deepEqual(Array.from(a.labels), Array.from(b.labels));
  assert.deepEqual(Array.from(a.perturbed), Array.from(b.perturbed));
  assert.ok(a.inputs.every((x, i) => x === b.inputs[i]));
  assert.notDeepEqual(Array.from(a.labels), Array.from(c.labels));
});
