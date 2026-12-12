// The M4 exit run's scoring (#77): recall and precision by class and distance, and light states.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PerceptionScore, BANDS, tolerance } from '../src/truth/score.js';
import { CLASSES } from '../src/perception/classes.js';

const eye = { x: 0, z: 0 };

test('detections: matched by class within tolerance, one-to-one, counted per band', () => {
  const s = new PerceptionScore(CLASSES);
  const truth = [
    { cls: 1, x: 10, z: 0, d: 10 },      // car, 0–15 m: found (2 m off, on its near side)
    { cls: 1, x: 20, z: 0, d: 20 },      // car, 15–30 m: missed
    { cls: 2, x: 0, z: 25, d: 25 },      // pedestrian, 15–30 m: found
  ];
  const hits = [
    { cls: 1, wx: 8, wz: 0 },            // the near car
    { cls: 2, wx: 0.5, wz: 25 },         // the pedestrian
    { cls: 2, wx: 0.6, wz: 25.2 },       // a second box on the same pedestrian: a false positive
    { cls: 1, wx: 40, wz: 0 },           // nothing there: false positive at 40 m
  ];
  s.addFrame(truth, hits, eye);
  const r = s.report();
  const car = r.detections.find((c) => c.cls === 'car'), ped = r.detections.find((c) => c.cls === 'pedestrian');
  assert.deepEqual(car.bands.map((b) => [b.tp, b.fn, b.fp]), [[1, 0, 0], [0, 1, 0], [0, 0, 1]]);
  assert.deepEqual(ped.bands[1], { band: '15–30', truth: 1, recall: 100, precision: 50, tp: 1, fn: 0, fp: 1 });
  assert.equal(r.exit.carRecall30, 50);
  assert.equal(r.exit.pedestrianRecall30, 100);
  assert.equal(BANDS.length, 3);
});

test('a detection of the wrong class does not recall an object', () => {
  const s = new PerceptionScore(CLASSES);
  s.addFrame([{ cls: 2, x: 5, z: 0, d: 5 }], [{ cls: 1, wx: 5, wz: 0 }], eye);
  const r = s.report();
  assert.equal(r.exit.pedestrianRecall30, 0);
  assert.equal(r.detections.find((c) => c.cls === 'car').bands[0].fp, 1);
});

test('tolerance grows with distance and suits each class', () => {
  assert.ok(tolerance(1, 10) > tolerance(2, 10));
  assert.ok(tolerance(2, 40) > tolerance(2, 10));
});

test('lights: right, wrong state or missed, per tick and band', () => {
  const s = new PerceptionScore(CLASSES);
  const red = { cls: 3, x: 20, z: 3, d: 20 };
  s.addLightTick([red], [{ cls: 3, x: 20.4, z: 3 }]);          // right
  s.addLightTick([red], [{ cls: 5, x: 20.2, z: 3 }]);          // seen green: wrong state
  s.addLightTick([red], [{ cls: 3, x: 40, z: 3 }]);            // only a light elsewhere: missed
  s.addLightTick([red], [{ cls: 5, x: 20.1, z: 3 }, { cls: 3, x: 20.9, z: 3 }]);   // one box right: right
  const r = s.report();
  assert.deepEqual(r.lights[1], { band: '15–30', right: 2, wrongState: 1, missed: 1, accuracy: 50 });
  assert.equal(r.exit.lightRight30, 50);
  assert.equal(r.exit.lightTicks30, 4);
});

test('tracks are scored like detections, from their predicted position', () => {
  const s = new PerceptionScore(CLASSES);
  s.addTracks([{ cls: 1, x: 12, z: 0, d: 12 }], [{ cls: 1, px: 11, pz: 0.5 }], eye);
  assert.equal(s.report().exit.carRecall30Tracks, 100);
});

test('lights at a head the car need not read (IGNORE) are neither false nor the wrong state', () => {
  const s = new PerceptionScore(CLASSES);
  const red = { cls: 3, x: 25, z: 3, d: 25 }, pedSignal = { cls: -1, x: 25, z: 5.5, d: 25 };
  // The pedestrian signal 2.5 m away is read as green, the car's own head is not seen: missed.
  s.addLightTick([red], [{ cls: 5, x: 25, z: 5.4 }], [pedSignal]);
  s.addFrame([red, pedSignal], [{ cls: 5, wx: 25, wz: 5.4 }], eye);
  const r = s.report();
  assert.deepEqual(r.lights[1], { band: '15–30', right: 0, wrongState: 0, missed: 1, accuracy: 0 });
  assert.equal(r.detections.find((c) => c.cls === 'light green').bands[1].fp, 0);
  assert.equal(r.detections.find((c) => c.cls === 'light red').bands[1].fn, 1);
});

test('light state from tracks is counted apart from the per-tick detections', () => {
  const s = new PerceptionScore(CLASSES);
  const red = { cls: 3, x: 20, z: 3, d: 20 };
  s.addLightTick([red], []);                                           // no detection this tick
  s.addLightTick([red], [{ cls: 3, x: 20.3, z: 3 }], [], { tracks: true });   // but the track holds it
  const r = s.report();
  assert.equal(r.exit.lightRight30, 0);
  assert.equal(r.exit.lightRight30Tracks, 100);
  assert.equal(r.ticks, 1);
});
