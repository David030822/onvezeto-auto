// Self-labelled dataset (M4.3, #72): the parts that need no GPU. Collection itself runs in the
// browser test (#dataset-quick, twice, same hash).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createCityWorld } from '../src/world/city-world.js';
import { TrafficLights } from '../src/sim/lights.js';
import { buildSignalMeshes } from '../src/sim/lights-mesh.js';
import { headClass, sceneObjects } from '../src/truth/objects.js';
import { roadSamples, trainingPose, packDataset, DATASET } from '../src/train/perception.js';
import { CLASS, CLASSES } from '../src/perception/classes.js';
import { PATCH_INPUTS } from '../src/perception/windows.js';
import { mulberry32 } from '../src/noise.js';

const world = createCityWorld(2026);
const lights = new TrafficLights(world.city, world.lanes);
const signals = buildSignalMeshes(world, lights, new THREE.MeshBasicMaterial(), mulberry32(1));
const vehicleHeads = signals.heads.filter((h) => h.lane !== undefined);

test('every signal post has a head record; vehicle heads know their lane', () => {
  assert.equal(signals.heads.length, signals.count.vehicle + signals.count.pedestrian);
  assert.equal(vehicleHeads.length, signals.count.vehicle);
  for (const h of vehicleHeads) {
    assert.ok(h.y > 3 && h.y < 3.5 && h.h > 1 && h.h < 1.2, JSON.stringify(h));
    // It stands beside its lane's stop line, facing back up the lane.
    const lane = world.lanes.lanes[h.lane];
    const facing = Math.cos(h.face - lane.heading1);
    assert.ok(facing < -0.99);
  }
});

test('a head is its light state from the front, ignored from the side, background from behind', () => {
  const h = vehicleHeads[0];
  const front = { x: h.x + Math.cos(h.face) * 20, z: h.z + Math.sin(h.face) * 20 };
  const side = { x: h.x + Math.cos(h.face + 1.4) * 20, z: h.z + Math.sin(h.face + 1.4) * 20 };
  const back = { x: h.x - Math.cos(h.face) * 20, z: h.z - Math.sin(h.face) * 20 };
  const want = { red: CLASS.red, amber: CLASS.yellow, green: CLASS.green };
  for (let t = 0; t < 60; t += 0.5) {
    assert.equal(headClass(h, lights, t, front), want[lights.signalState(h.lane, t)]);
  }
  assert.equal(headClass(h, lights, 0, side), -1);
  assert.equal(headClass(h, lights, 0, back), null);
  const ped = signals.heads.find((x) => x.crossing);
  assert.equal(headClass(ped, lights, 0, { x: ped.x + Math.cos(ped.face) * 10, z: ped.z + Math.sin(ped.face) * 10 }), -1);
});

test('sceneObjects: cars, pedestrians and the heads facing the camera, with their classes', () => {
  const cars = world.parked.slice(0, 5), people = [{ x: 1, y: 0.15, z: 2, h: 1.7, r: 0.3 }];
  const objs = sceneObjects({ cars, people, heads: signals.heads, lights, t: 3 }, { x: 0, z: 0 });
  assert.equal(objs.filter((o) => o.cls === CLASS.car).length, 5);
  assert.equal(objs.filter((o) => o.cls === CLASS.pedestrian).length, 1);
  assert.ok(objs.some((o) => o.cls >= CLASS.red));
  for (const o of objs) assert.ok(Number.isFinite(o.x + o.y + o.z + o.h + o.r));
});

test('training poses stand on the road; light views get the light state they ask for', () => {
  const samples = roadSamples(world.lanes);
  assert.ok(samples.length > 1000);
  const rand = mulberry32(5);
  const w = { samples, graph: world.lanes, cars: world.parked, people: world.parked.slice(0, 20), heads: signals.heads, lights };
  const aims = {};
  for (let i = 0; i < 400; i++) {
    const p = trainingPose(rand, w);
    aims[p.aim] = (aims[p.aim] || 0) + 1;
    assert.ok(p.camera === 'wide' || p.camera === 'narrow');
    assert.ok(Math.abs(p.lateral) <= 0.7);
    if (['red', 'amber', 'green'].includes(p.aim)) {
      // The head it is aimed at shows the wanted state at p.t, and stands ahead of the camera.
      const hd = p.target;
      const d = Math.hypot(hd.x - p.x, hd.z - p.z);
      assert.equal(lights.signalState(hd.lane, p.t), p.aim);
      assert.ok(Math.cos(Math.atan2(hd.z - p.z, hd.x - p.x) - p.heading) > 0.5);
      assert.equal(p.camera, d < DATASET.closeLight ? 'wide' : 'narrow', `${d} m`);
    }
  }
  for (const [aim] of DATASET.aims) assert.ok(aims[aim] > 25, JSON.stringify(aims));
});

test('packDataset splits by view and hashes the content', () => {
  const rand = mulberry32(9);
  const data = { patches: [], labels: [], viewOf: [] };
  for (let v = 0; v < 30; v++) {
    for (let k = 0; k < 5; k++) {
      data.patches.push(new Float32Array(PATCH_INPUTS).map(() => rand() - 0.5));
      data.labels.push((v + k) % CLASSES.length); data.viewOf.push(v);
    }
  }
  const a = packDataset(data);
  assert.equal(a.train.y.length + a.val.y.length, 150);
  assert.equal(a.val.y.length, 25);                       // views 0, 6, 12, 18, 24
  assert.deepEqual(a.val.X.subarray(0, PATCH_INPUTS), data.patches[0]);
  assert.deepEqual(a.train.X.subarray(0, PATCH_INPUTS), data.patches[5]);
  assert.equal(a.train.counts.reduce((s, n) => s + n), 125);
  assert.equal(packDataset(data).hash, a.hash);
  data.patches[77][3] += 1e-6;
  assert.notEqual(packDataset(data).hash, a.hash);
});
