// The library rebuilt as TinyCNN must compute what TinyCNN computes, before and after training.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Network } from '../src/nn/index.js';
import { loadTinyCNN, mulberry32, tinySpec } from './helpers/reference.js';

const { TinyCNN, INPUTS } = await loadTinyCNN();
const CLASSES = 4;

function maxDiff(a, b) {
  assert.equal(a.length, b.length);
  let m = 0;
  for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - b[i]));
  return m;
}

function copyWeights(ref, net) {
  const [c1, , c2, , d] = net.layers;
  c1.W.set(ref.W1); c1.b.set(ref.b1); c2.W.set(ref.W2); c2.b.set(ref.b2); d.W.set(ref.W3); d.b.set(ref.b3);
}

function randomPatches(n, rand) {
  const X = new Float32Array(n * INPUTS);
  for (let i = 0; i < X.length; i++) X[i] = rand();
  return X;
}

test('same seed gives the same initial weights as TinyCNN', () => {
  const ref = new TinyCNN(CLASSES, mulberry32(7));
  const net = new Network(tinySpec(CLASSES), mulberry32(7));
  const [c1, , c2, , d] = net.layers;
  assert.equal(maxDiff(c1.W, ref.W1), 0);
  assert.equal(maxDiff(c2.W, ref.W2), 0);
  assert.equal(maxDiff(d.W, ref.W3), 0);
});

test('forward matches TinyCNN on 100 random patches within 1e-5', () => {
  const ref = new TinyCNN(CLASSES, mulberry32(1));
  const net = new Network(tinySpec(CLASSES), mulberry32(99));
  copyWeights(ref, net);
  const X = randomPatches(100, mulberry32(2));
  let worst = 0;
  for (let k = 0; k < 100; k++) worst = Math.max(worst, maxDiff(net.forward(X, k * INPUTS), ref.forward(X, k * INPUTS)));
  console.log(`  max output difference ${worst.toExponential(2)}`);
  assert.ok(worst < 1e-5, `max difference ${worst}`);
});

test('weights match TinyCNN after one identical epoch within 1e-4', async () => {
  const ref = new TinyCNN(CLASSES, mulberry32(3));
  const net = new Network(tinySpec(CLASSES), mulberry32(99));
  copyWeights(ref, net);
  const n = 400, X = randomPatches(n, mulberry32(4)), dataRand = mulberry32(5);
  const Y = Uint8Array.from({ length: n }, () => Math.floor(dataRand() * CLASSES));
  const refLoss = [], netLoss = [];
  await ref.train(X, Y, { epochs: 1, rand: mulberry32(6), onEpoch: (e, l) => refLoss.push(l) });
  await net.train(X, Y, { epochs: 1, rand: mulberry32(6), onEpoch: (e, l) => netLoss.push(l) });
  const [c1, , c2, , d] = net.layers;
  const worst = Math.max(maxDiff(c1.W, ref.W1), maxDiff(c1.b, ref.b1), maxDiff(c2.W, ref.W2),
    maxDiff(c2.b, ref.b2), maxDiff(d.W, ref.W3), maxDiff(d.b, ref.b3));
  console.log(`  max weight difference ${worst.toExponential(2)}, loss ${netLoss[0]} vs ${refLoss[0]}`);
  assert.ok(worst < 1e-4, `max weight difference ${worst}`);
  assert.ok(Math.abs(refLoss[0] - netLoss[0]) < 1e-4, `loss ${netLoss[0]} vs ${refLoss[0]}`);
  assert.ok(maxDiff(c1.W, new TinyCNN(CLASSES, mulberry32(3)).W1) > 1e-3, 'training changed nothing');
});
