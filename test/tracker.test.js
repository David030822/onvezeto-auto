// Tracker (M4.5, #74) on synthetic detections, and the one-to-one scoring it is judged by.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Tracker, sameKind } from '../src/perception/tracker.js';
import { matchOneToOne, score } from '../src/truth/score.js';
import { mulberry32 } from '../src/noise.js';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// The drone's detector module with three.js stubbed, as in test/helpers/reference.js.
async function loadDroneDetector() {
  const src = readFileSync(new URL('../reference/felderito-dron/src/detector.js', import.meta.url), 'utf8');
  const file = join(mkdtempSync(join(tmpdir(), 'landmarks-')), 'detector.js');
  writeFileSync(file, src.replace("import * as THREE from 'three';", 'const THREE = new Proxy({}, { get: () => class {} });'));
  return import(pathToFileURL(file).href);
}

const CAR = 1, PED = 2, RED = 3, GREEN = 5;
const noise = (rand, a) => (rand() - 0.5) * 2 * a;

test('a car at 10 m/s gets a velocity within 1 m/s after one second', () => {
  const rand = mulberry32(1);
  const tr = new Tracker();
  for (let k = 0; k <= 10; k++) {                       // 10 Hz, ±0.3 m detection noise
    const t = k / 10;
    tr.update([{ cls: CAR, wx: 5 + 10 * t + noise(rand, 0.3), wz: -20 + noise(rand, 0.3) }], t);
  }
  const [c] = tr.confirmed();
  assert.equal(tr.tracks.length, 1);
  assert.ok(Math.hypot(c.vx - 10, c.vz) < 1, `velocity ${c.vx.toFixed(2)}, ${c.vz.toFixed(2)}`);
  assert.ok(Math.abs(c.x - 15) < 0.5);
  // Predicted ahead: half a second later it should be about 5 m further on.
  tr.confirmed(1.5);
  assert.ok(Math.abs(c.px - 20) < 1);
});

test('the velocity holds over many seeds and noise draws', () => {
  for (let seed = 1; seed <= 50; seed++) {
    const rand = mulberry32(seed);
    const tr = new Tracker();
    const vx = 4 + rand() * 10, vz = noise(rand, 6);
    for (let k = 0; k <= 10; k++) {
      const t = k / 10;
      tr.update([{ cls: CAR, wx: vx * t + noise(rand, 0.3), wz: vz * t + noise(rand, 0.3) }], t);
    }
    const [c] = tr.confirmed();
    assert.ok(Math.hypot(c.vx - vx, c.vz - vz) < 1, `seed ${seed}: ${c.vx} ${c.vz} vs ${vx} ${vz}`);
  }
});

test('two pedestrians crossing keep their identities', () => {
  const rand = mulberry32(4);
  const tr = new Tracker();
  // One walks east, the other west, 0.8 m apart sideways, passing at t = 2 s.
  const a = (t) => ({ x: -3 + 1.5 * t, z: 0 }), b = (t) => ({ x: 3 - 1.5 * t, z: 0.8 });
  let ida = null, idb = null;
  for (let k = 0; k <= 40; k++) {
    const t = k / 10, pa = a(t), pb = b(t);
    tr.update([{ cls: PED, wx: pa.x + noise(rand, 0.15), wz: pa.z + noise(rand, 0.15) },
      { cls: PED, wx: pb.x + noise(rand, 0.15), wz: pb.z + noise(rand, 0.15) }], t);
    const c = tr.confirmed();
    if (k === 5) {
      ida = c.find((x) => x.x < 0).id; idb = c.find((x) => x.x > 0).id;
    }
  }
  const end = tr.confirmed();
  assert.equal(end.length, 2);
  assert.ok(end.find((x) => x.id === ida).x > 2, 'the eastbound one ends east');
  assert.ok(end.find((x) => x.id === idb).x < -2, 'the westbound one ends west');
});

test('a single false detection never becomes a confirmed track and is dropped', () => {
  const tr = new Tracker();
  tr.update([{ cls: CAR, wx: 10, wz: 10 }], 0);
  for (let k = 1; k <= 10; k++) tr.update([], k / 10);
  assert.equal(tr.confirmed().length, 0);
  assert.equal(tr.tracks.length, 0);
  // Three hits in different places are three tentative tracks, never one confirmed one.
  const tr2 = new Tracker();
  [[0, 0], [20, 0], [0, 20]].forEach(([x, z], k) => tr2.update([{ cls: CAR, wx: x, wz: z }], k / 10));
  assert.equal(tr2.confirmed().length, 0);
});

test('a confirmed track lasts one second without detections, then goes', () => {
  const tr = new Tracker();
  for (let k = 0; k < 5; k++) tr.update([{ cls: CAR, wx: 0, wz: 0 }], k / 10);
  tr.update([], 1.3);
  assert.equal(tr.confirmed().length, 1);
  tr.update([], 1.5);
  assert.equal(tr.confirmed().length, 0);
});

test('a light changing state stays one track and takes the new state; classes do not mix', () => {
  const tr = new Tracker();
  for (let k = 0; k < 6; k++) tr.update([{ cls: k < 3 ? RED : GREEN, wx: 30, wz: 2 }, { cls: CAR, wx: 30.5, wz: 2 }], k / 10);
  const c = tr.confirmed();
  assert.equal(c.length, 2);
  assert.equal(c.find((x) => x.cls >= 3).cls, GREEN);
  assert.ok(sameKind(RED, GREEN) && !sameKind(CAR, PED) && !sameKind(CAR, RED));
});

test('static objects: the same answer as the drone LandmarkMap', async () => {
  const { LandmarkMap } = await loadDroneDetector();
  const rand = mulberry32(8);
  const objs = [{ cls: 1, x: 0, z: 0 }, { cls: 2, x: 30, z: 5 }, { cls: 1, x: -40, z: 12 }];
  const lm = new LandmarkMap(6, 3), tr = new Tracker();
  for (let k = 0; k < 8; k++) {
    const hits = objs.filter((_, i) => k > i).map((o) => ({ cls: o.cls, wx: o.x + noise(rand, 0.3), wz: o.z + noise(rand, 0.3) }));
    lm.add(hits); tr.update(hits, k / 10);
  }
  const theirs = lm.confirmed().map((m) => m.cls).sort(), ours = tr.confirmed().map((m) => m.cls).sort();
  assert.deepEqual(ours, theirs);
  for (const m of tr.confirmed()) assert.ok(Math.hypot(m.vx, m.vz) < 1.5);
});

test('score(): one-to-one, nearest first, per class', () => {
  const truth = [{ cls: 1, x: 0, z: 0 }, { cls: 1, x: 2, z: 0 }, { cls: 2, x: 50, z: 0 }];
  const pred = [{ cls: 1, x: 1.9, z: 0 }, { cls: 1, x: 1.95, z: 0.1 }, { cls: 2, x: 80, z: 0 }];
  const m = matchOneToOne(pred, truth, { tolerance: 3 });
  assert.equal(m.pairs.length, 2);
  assert.deepEqual(m.pairs[0], { p: 0, o: 1, d: m.pairs[0].d });  // 1.9 is nearest to 2
  const s = score(pred, truth, { tolerance: 3 });
  assert.deepEqual([s[1].tp, s[1].fp, s[1].fn], [2, 0, 0]);
  assert.deepEqual([s[2].tp, s[2].fp, s[2].fn], [0, 1, 1]);
  assert.equal(s[2].recall, 0);
  // Without the class rule, light states can be matched as one kind.
  const l = score([{ cls: 3, x: 0, z: 0 }], [{ cls: 5, x: 0, z: 0 }], { same: (a, b) => a >= 3 && b >= 3 });
  assert.equal(l[3].tp, 1);
});

test('forSafety: confirmed tracks, plus the unconfirmed ones of one class, where they were seen', () => {
  const trk = new Tracker();
  // A car seen three times (confirmed), a person seen once, a car seen once.
  for (let k = 0; k < 3; k++) trk.update([{ cls: 1, wx: 10 + k, wz: 0 }], k * 0.1);
  trk.update([{ cls: 2, wx: 20, wz: 3 }, { cls: 1, wx: 40, wz: -3 }], 0.3);
  const out = trk.forSafety(0.35, 2, 1, []);
  assert.equal(out.length, 2);
  assert.equal(out[0].cls, 1);
  assert.ok(out[0].hits >= 3);
  assert.deepEqual([out[1].cls, out[1].px, out[1].pz, out[1].hits], [2, 20, 3, 1]);
  assert.equal(trk.forSafety(0.35, 2, 2, []).length, 1, 'minHits 2 leaves the single sighting out');
  assert.equal(trk.confirmed(0.35, []).length, 1, 'confirmed() is unchanged');
});
