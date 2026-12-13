// Driving network (M5.3, #92). Node has no cameras, so the grid is a stub painted from the route
// itself (ground truth is fine in a test): a line along the expert's route in the paint channel and
// ground under it. The real grid comes from the car's cameras in the page (#drive). What is checked
// here: the network's shape and input size, its gradients (nn-gradients.test.js covers concat),
// the split by stretch, and that training lowers the loss and beats a constant guess on held-out
// stretches of a recorded set.
import test from 'node:test';
import assert from 'node:assert/strict';
import { generateCity } from '../src/world/city.js';
import { buildLaneGraph, nearestLane, pointAt } from '../src/world/lanes.js';
import { RoutePlanner, routePoint } from '../src/sim/route.js';
import { Vehicle } from '../src/sim/vehicle.js';
import { ExpertDriver } from '../src/sim/expert.js';
import { DemoRecorder, DEMO } from '../src/train/demos.js';
import { splitByStretch, packDriving, trainingRand, DRIVING_TRAINING } from '../src/train/driving.js';
import { drivingNet, evaluateDriving, act, DRIVING_SPEC, SPEED_SCALE } from '../src/driving/net.js';
import { INPUT_SIZE, GRID_SIZE, fillInputs } from '../src/driving/inputs.js';
import { GRID, CH } from '../src/perception/grid.js';
import { BENCH_NETS } from '../src/bench/nn-bench.js';
import { mulberry32 } from './helpers/reference.js';

// The stub grid: the route's centre line, from 1 m behind to 28 m ahead, in the car's frame.
const grid = new Float32Array(GRID_SIZE), pt = { x: 0, z: 0, heading: 0 };
function paintRoute(car, expert) {
  grid.fill(0);
  const c = Math.cos(car.heading), s = Math.sin(car.heading);
  for (let d = -1; d < GRID.ahead; d += 0.25) {
    routePoint(expert.route, expert.s + d, pt);
    const dx = pt.x - car.x, dz = pt.z - car.z, fwd = dx * c + dz * s, right = -dx * s + dz * c;
    const r = Math.floor(GRID.ahead - fwd), col = Math.floor(right + GRID.size / 2);
    if (r < 0 || r >= GRID.size || col < 0 || col >= GRID.size) continue;
    const o = (r * GRID.size + col) * GRID.channels;
    grid[o + CH.paint] = 1; grid[o + CH.ground] = 1;
  }
}

/** The expert alone in the empty city with pushes, as the page's #drive run records it. */
function record(seed, seconds) {
  const graph = buildLaneGraph(generateCity(seed));
  const near = nearestLane(graph, 0, 0, 'road'), p = pointAt(graph.lanes[near.lane], near.s);
  const car = new Vehicle({ x: p.x, z: p.z, heading: p.heading });
  const planner = new RoutePlanner(graph, seed), expert = new ExpertDriver(graph, planner);
  expert.start(planner.next(near.lane, near.s));
  const push = { egoSteerOffset: 0 }, ctl = { steer: 0, throttle: 0, brake: 0 };
  const observe = (ctx, out, offset, v) => { paintRoute(car, expert); fillInputs(out, offset, grid, { ...v, light: null, lead: null }); };
  const rec = new DemoRecorder({ seed, capacity: Math.ceil(seconds / DEMO.interval), inputSize: INPUT_SIZE, observe });
  const ctx = { traffic: null, push, car, expert };
  const steps = Math.round(seconds * 60);
  for (let i = 1; i <= steps; i++) {
    const e = expert.update(car);
    ctl.steer = Math.max(-1, Math.min(1, e.steer + push.egoSteerOffset)); ctl.throttle = e.throttle; ctl.brake = e.brake;
    car.step(ctl);
    if (rec.step(i / 60, ctx)) rec.sample(i / 60, ctx);
  }
  return rec.result();
}

test('the driving network reads the grid and the 12 numbers, and answers steering and speed', () => {
  const net = drivingNet(mulberry32(1));
  assert.equal(net.inputSize, INPUT_SIZE);
  assert.equal(net.outputSize, 2);
  assert.deepEqual(net.spec().layers.map((l) => l.type), ['conv', 'conv', 'concat', 'dense', 'dense']);
  assert.equal(DRIVING_SPEC.extras, INPUT_SIZE - GRID_SIZE);
  assert.deepEqual(JSON.parse(JSON.stringify(DRIVING_SPEC)), JSON.parse(JSON.stringify(BENCH_NETS.driving.spec)), '#bench measures this network');
  const X = new Float32Array(INPUT_SIZE);
  const a = act(net, X, 0, { steer: 0, speed: 0 });
  assert.ok(a.steer >= -1 && a.steer <= 1 && a.speed >= 0);
  // A saved network loads back into a fresh one and answers the same.
  const b = drivingNet(mulberry32(2));
  b.load(JSON.parse(JSON.stringify(net.save())));
  X[GRID_SIZE] = 0.5;
  assert.deepEqual(act(b, X), act(net, X));
});

test('the split keeps whole stretches together and holds out about a fifth', () => {
  const times = Float32Array.from({ length: 2000 }, (_, i) => (i + 1) * 0.25);
  const { train, val } = splitByStretch(times);
  assert.equal(train.length + val.length, 2000);
  assert.ok(Math.abs(val.length / 2000 - 0.2) < 0.03, `${val.length} held out`);
  const stretchOf = (i) => Math.floor(times[i] / DRIVING_TRAINING.stretch);
  const held = new Set(Array.from(val, stretchOf));
  for (const i of train) assert.ok(!held.has(stretchOf(i)), 'no stretch is on both sides');
});

test('training on a recorded set lowers the loss and beats a constant guess on held-out stretches', async () => {
  const t0 = performance.now();
  const demos = record(3, 500);                              // 2,000 samples, 400 s of training data
  const recordS = (performance.now() - t0) / 1000;
  const { train, val } = splitByStretch(demos.times);
  const tr = packDriving(demos, train), va = packDriving(demos, val);

  // The best constant answer for each output (the median minimises the absolute error).
  const median = (Y, j) => { const a = []; for (let k = j; k < Y.length; k += 2) a.push(Y[k]); a.sort((p, q) => p - q); return a[a.length >> 1]; };
  const ms = median(tr.Y, 0), mv = median(tr.Y, 1);
  let constSteer = 0, constSpeed = 0;
  for (let k = 0; k < va.count; k++) { constSteer += Math.abs(va.Y[k * 2] - ms); constSpeed += Math.abs(va.Y[k * 2 + 1] - mv) * SPEED_SCALE; }
  constSteer /= va.count; constSpeed /= va.count;

  const net = drivingNet(mulberry32(5));
  const before = evaluateDriving(net, va.X, va.Y);
  const losses = [];
  const t1 = performance.now();
  await net.train(tr.X, tr.Y, { epochs: 6, lr: DRIVING_TRAINING.lr, batch: DRIVING_TRAINING.batch, rand: trainingRand(3), onEpoch: (e, l) => { losses.push(l); } });
  const trainS = (performance.now() - t1) / 1000;
  const after = evaluateDriving(net, va.X, va.Y);
  console.log(`  ${demos.count} samples recorded in ${recordS.toFixed(1)} s, ${tr.count} train / ${va.count} validation; ` +
    `6 epochs in ${trainS.toFixed(1)} s (${Math.round((6 * tr.count) / trainS)} samples/s); loss ${losses.map((l) => l.toFixed(4)).join(' → ')}`);
  console.log(`  validation: steering MAE ${after.steerMae.toFixed(3)} (constant ${constSteer.toFixed(3)}, untrained ${before.steerMae.toFixed(3)}), ` +
    `speed MAE ${after.speedMae.toFixed(2)} m/s (constant ${constSpeed.toFixed(2)}, untrained ${before.speedMae.toFixed(2)})`);
  assert.ok(losses[losses.length - 1] < losses[0] * 0.6, 'the training loss falls');
  assert.ok(after.steerMae < constSteer * 0.7, 'steering beats a constant guess');
  assert.ok(after.speedMae < constSpeed * 0.7, 'speed beats a constant guess');
});

test('mergeDemos keeps both sets and their stretches apart for the split', async () => {
  const { mergeDemos } = await import('../src/train/driving.js');
  const mk = (n, t0, v) => ({ count: n, inputSize: 3, pushes: 1, inputs: new Float32Array(n * 3).fill(v), labels: new Float32Array(n * 2).fill(v),
    perturbed: new Uint8Array(n), times: Float32Array.from({ length: n }, (_, i) => t0 + (i + 1) * 0.25) });
  const a = mk(400, 0, 1), b = mk(500, 0, 2);
  const m = mergeDemos(a, b);
  assert.equal(m.count, 900);
  assert.equal(m.inputs[399 * 3], 1); assert.equal(m.inputs[400 * 3], 2);
  assert.equal(m.labels[899 * 2 + 1], 2);
  assert.ok(m.times[400] > m.times[399], 'the second set comes after the first');
  const { train, val } = splitByStretch(m.times);
  const heldA = val.filter((i) => i < 400).length, heldB = val.filter((i) => i >= 400).length;
  assert.ok(heldA > 0 && heldB > 0, `both sets have held-out stretches (${heldA}, ${heldB})`);
  assert.equal(train.length + val.length, 900);
});

test('pulling away is weighted: standing samples whose label asks to go are copied startCopies times', () => {
  const size = INPUT_SIZE, n = 4, inputs = new Float32Array(n * size), labels = new Float32Array(n * 2);
  // 0: standing, label 2 m/s (pulling away); 1: standing, label 0; 2: moving 8 m/s, label 9; 3: standing, sharp turn label.
  const speeds = [0, 0, 8, 0], targets = [2, 0, 9, 2], steers = [0, 0, 0, 0.6];
  for (let k = 0; k < n; k++) { inputs[k * size + GRID.size * GRID.size * GRID.channels] = speeds[k] / 20; labels[k * 2] = steers[k]; labels[k * 2 + 1] = targets[k]; }
  const demos = { inputs, labels, inputSize: size, count: n };
  const { startBelow, startAbove, startCopies, turnAbove, turnCopies } = DRIVING_TRAINING;
  const p = packDriving(demos, [0, 1, 2, 3], { startBelow, startAbove, startCopies, turnAbove, turnCopies });
  assert.equal(p.count, startCopies + 1 + 1 + Math.max(startCopies, turnCopies));
  assert.equal(packDriving(demos, [0, 1, 2, 3]).count, 4, 'no weighting without the options');
});
