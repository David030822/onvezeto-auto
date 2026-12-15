// The VR comfort vignette (M7.4, #127): it narrows with the car's acceleration and its yaw rate,
// whoever drives, and opens again once the motion is steady.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Vignette, COMFORT } from '../src/ui/comfort.js';

const DT = 1 / 60;
function run(v, seconds, speedAt, headingAt, t0 = 0) {
  let amount = 0;
  for (let t = t0; t < t0 + seconds; t += DT) amount = v.update(DT, speedAt(t), headingAt(t));
  return amount;
}

test('open at a steady speed on a straight road', () => {
  const v = new Vignette();
  assert.equal(run(v, 5, () => 13.9, () => 0.3), 0);
  assert.equal(v.innerAngle(), COMFORT.inner);
});

test('closes with acceleration and braking, in proportion, and opens again', () => {
  const soft = new Vignette(), hard = new Vignette();
  const a1 = run(soft, 1, (t) => 1.0 * t, () => 0);        // 1 m/s²
  const a3 = run(hard, 1, (t) => 3.0 * t, () => 0);        // 3 m/s², over accelFull
  assert.ok(Math.abs(a1 - COMFORT.max * 1 / COMFORT.accelFull) < 0.01, `1 m/s²: ${a1}`);
  assert.ok(Math.abs(a3 - COMFORT.max) < 1e-9, `3 m/s²: ${a3}`);
  assert.ok(hard.innerAngle() < soft.innerAngle() && soft.innerAngle() < COMFORT.inner);
  const brake = new Vignette();
  assert.ok(run(brake, 1, (t) => 10 - 2 * t, () => 0) > 0.4, 'braking counts as much as accelerating');
  // Steady again: it opens, more slowly than it closed.
  const half = run(hard, 0.2, () => 3, () => 0, 1);
  assert.ok(half > 0 && half < COMFORT.max, `after 0.2 s steady: ${half}`);
  assert.ok(run(hard, 1, () => 3, () => 0, 1.2) === 0, 'open within a second and a half');
});

test('closes with the yaw rate, in either direction, across the ±π wrap', () => {
  const left = new Vignette(), right = new Vignette(), wrap = new Vignette();
  const l = run(left, 1, () => 5, (t) => 0.25 * t);
  const r = run(right, 1, () => 5, (t) => -0.25 * t);
  assert.ok(Math.abs(l - COMFORT.max * 0.25 / COMFORT.yawFull) < 0.01, `0.25 rad/s: ${l}`);
  assert.ok(Math.abs(l - r) < 1e-9);
  // A turn through heading ±π must not read as a jump of 2π.
  const w = run(wrap, 1, () => 5, (t) => { const h = Math.PI - 0.1 + 0.25 * t; return h > Math.PI ? h - 2 * Math.PI : h; });
  assert.ok(Math.abs(w - l) < 0.01, `across the wrap: ${w}`);
});

test('the first frame and a zero dt only prime it', () => {
  const v = new Vignette();
  assert.equal(v.update(DT, 20, 1), 0);           // from standstill to 20 m/s would be a huge jump
  assert.equal(v.update(0, 0, 0), 0);
  v.reset();
  assert.equal(v.update(DT, 0, 0), 0);
});
