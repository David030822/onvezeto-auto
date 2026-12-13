// Perception training (M4.4, #73): evaluation, and the worker's message protocol run in Node with
// a stand-in `self`. The full run (collection, two rounds, live detection) is in the browser test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluate } from '../src/train/perception.js';
import { PERCEPTION_SPEC } from '../src/perception/net.js';
import { BENCH_NETS } from '../src/bench/nn-bench.js';
import { PATCH_INPUTS } from '../src/perception/windows.js';
import { CLASSES } from '../src/perception/classes.js';
import { mulberry32 } from '../src/noise.js';

// The worker module talks to `self`; give it one that records what it posts.
const posted = [];
globalThis.self = { postMessage: (m) => posted.push(m) };
await import('../src/perception/worker.js');
const send = async (m) => { posted.length = 0; await self.onmessage({ data: m }); return posted.slice(); };

// Six colours, one per class, with noise: easy to learn, so a few epochs must get it right.
function colourSet(n, seed) {
  const rand = mulberry32(seed);
  const X = new Float32Array(n * PATCH_INPUTS), y = new Uint8Array(n);
  const base = [[0.4, 0.4, 0.4], [0.9, 0.1, 0.1], [0.1, 0.9, 0.1], [0.1, 0.1, 0.9], [0.9, 0.9, 0.1], [0.1, 0.9, 0.9]];
  for (let k = 0; k < n; k++) {
    const c = k % CLASSES.length;
    y[k] = c;
    for (let i = 0; i < PATCH_INPUTS; i++) X[k * PATCH_INPUTS + i] = (i % 4 < 3 ? base[c][i % 4] - 0.5 : 0) + (rand() - 0.5) * 0.3;
  }
  return { X, y };
}

test('the perception network is the size the M0 benchmark measured', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(PERCEPTION_SPEC)), JSON.parse(JSON.stringify(BENCH_NETS.perception.spec)));
});

test('evaluate(): accuracy, per-class recall and precision, confusion matrix', () => {
  // A stand-in network that always says class 1.
  const out = new Float32Array(CLASSES.length);
  const net = { forward: () => { out.fill(0); out[1] = 1; return out; } };
  const y = Uint8Array.from([0, 1, 1, 2]);
  const ev = evaluate(net, { X: new Float32Array(4 * PATCH_INPUTS), y });
  assert.equal(ev.accuracy, 0.5);
  assert.deepEqual(ev.recall.slice(0, 3), [0, 1, 0]);
  assert.equal(ev.precision[1], 0.5);
  assert.equal(ev.precision[0], null);
  assert.deepEqual(ev.confusion[0], [0, 1, 0, 0, 0, 0]);
});

test('worker: trains on transferred data, reports epochs, and its weights classify', async () => {
  const train = colourSet(600, 1), val = colourSet(120, 2);
  const msgs = await send({ type: 'train', X: train.X, y: train.y, epochs: 3, lr: 0.02, seed: 7 });
  assert.deepEqual(msgs.filter((m) => m.type === 'epoch').map((m) => m.epoch), [1, 2, 3]);
  const done = msgs.find((m) => m.type === 'trained');
  assert.ok(done && done.samples === 600 && done.ms > 0);
  const { perceptionNet } = await import('../src/perception/net.js');
  const net = perceptionNet(mulberry32(1));
  net.load(done.weights);
  const ev = evaluate(net, val);
  assert.ok(ev.accuracy > 0.95, `accuracy ${ev.accuracy}`);
  // A second call continues from given weights.
  const again = await send({ type: 'train', X: train.X, y: train.y, epochs: 1, lr: 0.01, seed: 8, weights: done.weights });
  assert.ok(again.some((m) => m.type === 'trained'));
});

test('worker: detect hands the frame back with the detections', async () => {
  const W = 256, H = 160;
  const frame = { width: W, height: H, rgba: new Uint8Array(W * H * 4).fill(100), depth: new Float32Array(W * H).fill(30), tanHalf: Math.tan(Math.PI / 6), matrix: Float64Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 1.7, 0, 1]) };
  const [m] = await send({ type: 'detect', id: 3, camera: 'wide', frame, threshold: 0.9 });
  assert.equal(m.type, 'detections');
  assert.equal(m.id, 3);
  assert.equal(m.frame, frame);
  assert.ok(Array.isArray(m.hits) && m.ms >= 0);
  const [bad] = await send({ type: 'load', weights: { format: 99 } });
  assert.equal(bad.type, 'error');
});
