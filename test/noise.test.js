// src/noise.js is a verbatim copy of the drone's noise.js (#10). These tests pin its output so that
// a world generated from a seed stays the same world: any change to these values changes every city.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mulberry32, makePerlin, fbm } from '../src/noise.js';

const close = (actual, expected) =>
  actual.forEach((v, i) => assert.ok(Math.abs(v - expected[i]) < 1e-12, `index ${i}: ${v} vs ${expected[i]}`));

const POINTS = [[0.5, 0.5], [1.25, 3.75], [10.1, -4.3], [123.456, 78.9], [-300.7, 512.2]];

test('src/noise.js is identical to the drone reference', () => {
  const ref = readFileSync(new URL('../reference/felderito-dron/src/noise.js', import.meta.url), 'utf8');
  assert.equal(readFileSync(new URL('../src/noise.js', import.meta.url), 'utf8'), ref);
});

test('mulberry32: same seed gives the same sequence, different seeds differ', () => {
  const a = mulberry32(2026), b = mulberry32(2026), c = mulberry32(2027);
  const sa = Array.from({ length: 1000 }, a), sb = Array.from({ length: 1000 }, b);
  assert.deepEqual(sa, sb);
  assert.notDeepEqual(Array.from({ length: 1000 }, c), sa);
  assert.ok(sa.every((v) => v >= 0 && v < 1));
});

test('mulberry32 snapshot for seed 2026', () => {
  const r = mulberry32(2026);
  close([r(), r(), r(), r(), r()],
    [0.45540769933722913, 0.30849614599719644, 0.6611574492417276, 0.6184752183035016, 0.15228010178543627]);
});

test('makePerlin snapshot for seed 2026', () => {
  const noise = makePerlin(mulberry32(2026));
  close(POINTS.map(([x, y]) => noise(x, y)),
    [-0.5, -0.06960010528564453, 0.25990392959999986, 0.04986526454242213, -0.30698464384002544]);
});

test('makePerlin: zero at lattice points, bounded, and the same for the same seed', () => {
  const n1 = makePerlin(mulberry32(2026)), n2 = makePerlin(mulberry32(2026));
  for (let i = 0; i < 2000; i++) {
    const x = (i * 0.731) % 97 - 40, y = (i * 1.913) % 83 - 30;
    const v = n1(x, y);
    assert.equal(v, n2(x, y));
    assert.ok(v >= -1 && v <= 1, `noise(${x}, ${y}) = ${v}`);
  }
  assert.equal(n1(3, 7), 0);
});

test('fbm snapshot for seed 2026, default and custom octaves', () => {
  const noise = makePerlin(mulberry32(2026));
  close(POINTS.map(([x, y]) => fbm(noise, x * 0.1, y * 0.1)),
    [-0.11343025916292339, -0.4137269508454107, 0.2961587200148994, 0.19643412971904972, -0.1631824211796226]);
  close(POINTS.map(([x, y]) => fbm(noise, x * 0.1, y * 0.1, 3, 2.5, 0.4)),
    [-0.09745041006392839, -0.44094576177749367, 0.23094579655239514, 0.22472928076294865, -0.08830844213601935]);
});
