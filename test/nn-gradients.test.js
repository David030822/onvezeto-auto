// Numerical gradient check: for every layer type and both heads, the analytic gradient from
// backward() must match central differences of the loss.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Network } from '../src/nn/index.js';
import { mulberry32 } from './helpers/reference.js';

const EPS = 1e-3;

function loss(net, X, Y, k, scratch) {
  net.forward(X, k * net.inputSize);
  return net.head.lossGrad(Y, k, scratch);
}

/** Compares analytic and numerical gradients of every parameter, summed over a few samples. */
function check(spec, makeTargets, seed) {
  const rand = mulberry32(seed);
  const net = new Network(spec, rand);
  for (const l of net.layers) for (const b of l.params.slice(1)) for (let i = 0; i < b.length; i++) b[i] = (rand() - 0.5) * 0.2;
  const samples = 3;
  const X = Float32Array.from({ length: samples * net.inputSize }, () => rand() * 2 - 1);
  const Y = makeTargets(samples, net.outputSize, rand);
  const scratch = new Float32Array(net.outputSize);

  net.zeroGrad();
  for (let k = 0; k < samples; k++) { net.forward(X, k * net.inputSize); net.backward(X, k * net.inputSize, Y, k); }

  let checked = 0, worst = 0;
  net.layers.forEach((layer, li) => {
    layer.params.forEach((p, pi) => {
      const g = layer.grads[pi];
      for (let i = 0; i < p.length; i++) {
        const keep = p[i];
        let plus = 0, minus = 0;
        p[i] = keep + EPS; for (let k = 0; k < samples; k++) plus += loss(net, X, Y, k, scratch);
        p[i] = keep - EPS; for (let k = 0; k < samples; k++) minus += loss(net, X, Y, k, scratch);
        p[i] = keep;
        const num = (plus - minus) / (2 * EPS), err = Math.abs(num - g[i]) / Math.max(1, Math.abs(num), Math.abs(g[i]));
        worst = Math.max(worst, err);
        assert.ok(err < 2e-3, `layer ${li} (${layer.type}) param ${pi}[${i}]: analytic ${g[i]}, numerical ${num}`);
        checked++;
      }
    });
  });
  console.log(`  checked ${checked} parameters, worst relative error ${worst.toExponential(2)}`);
  return { checked, worst };
}

const classes = (n, outputs, rand) => Uint8Array.from({ length: n }, () => Math.floor(rand() * outputs));
const values = (scale) => (n, outputs, rand) => Float32Array.from({ length: n * outputs }, () => (rand() * 2 - 1) * scale);

test('conv (stride 1 and 2), pool, dense with ReLU, dense, softmax + cross-entropy', () => {
  const r = check({
    input: [8, 8, 2],
    layers: [
      { type: 'conv', filters: 4 }, { type: 'pool' },
      { type: 'conv', filters: 3, stride: 2 },
      { type: 'dense', units: 6 }, { type: 'dense', units: 4 },
    ],
    head: { type: 'softmax' },
  }, classes, 11);
  assert.ok(r.checked > 200);
});

test('conv 5x5 stride 2, odd input size, pool, dense, Huber in both regimes', () => {
  const r = check({
    input: [9, 7, 3],
    layers: [
      { type: 'conv', filters: 3, size: 5, stride: 2 },
      { type: 'conv', filters: 4 }, { type: 'pool' },
      { type: 'dense', units: 3 },
    ],
    head: { type: 'huber', delta: 0.3 },
  }, values(2), 12);
  assert.ok(r.checked > 200);
});

test('linear conv as the last layer, Huber', () => {
  check({
    input: [6, 6, 2],
    layers: [{ type: 'conv', filters: 3 }, { type: 'conv', filters: 2, stride: 2 }],
    head: { type: 'huber' },
  }, values(1), 13);
});

test('pool on its own (after another pool), not fused with a conv', () => {
  check({
    input: [8, 8, 2],
    layers: [{ type: 'conv', filters: 3 }, { type: 'pool' }, { type: 'pool' }, { type: 'dense', units: 3 }],
    head: { type: 'softmax' },
  }, classes, 14);
});

test('Huber loss and gradient values', async () => {
  const { Huber } = await import('../src/nn/index.js');
  const h = new Huber(3, { delta: 1 });
  h.forward(Float32Array.of(0.5, 3, -2));
  const d = new Float32Array(3);
  const l = h.lossGrad(Float32Array.of(0, 0, 0), 0, d);
  assert.ok(Math.abs(l - (0.125 + 2.5 + 1.5)) < 1e-6);
  assert.deepEqual(Array.from(d), [0.5, 1, -1]);
});

// M5.3: the driving network's shape, scaled down. The scalars after the grid join the features
// through a concat layer; the dense layer behind it has weights on both, and the convolutions
// below get their gradient through the concat.
test('concat of scalar inputs between strided convs and dense layers, Huber', () => {
  const r = check({
    input: [8, 8, 3],
    extras: 5,
    layers: [
      { type: 'conv', filters: 3, stride: 2 }, { type: 'conv', filters: 4, stride: 2 },
      { type: 'concat' },
      { type: 'dense', units: 6 }, { type: 'dense', units: 2 },
    ],
    head: { type: 'huber', delta: 0.5 },
  }, values(1.5), 15);
  assert.ok(r.checked > 300);
});

test('concat: the scalars reach the output, and a network without them keeps its old spec', () => {
  const spec = {
    input: [4, 4, 1], extras: 2,
    layers: [{ type: 'conv', filters: 2, stride: 2 }, { type: 'concat' }, { type: 'dense', units: 1 }],
    head: { type: 'huber' },
  };
  const net = new Network(spec, mulberry32(3));
  assert.equal(net.inputSize, 16 + 2);
  const X = new Float32Array(net.inputSize);
  const a = net.forward(X, 0)[0];
  X[17] = 1;
  const b = net.forward(X, 0)[0];
  assert.ok(Math.abs(b - a) > 1e-6, 'the last scalar changes the output');
  assert.equal(net.spec().extras, 2);
  const plain = new Network({ input: [4, 4, 1], layers: [{ type: 'dense', units: 2 }] }, mulberry32(3));
  assert.equal('extras' in plain.spec(), false);
  assert.throws(() => new Network({ input: [4, 4, 1], layers: [{ type: 'concat' }, { type: 'dense', units: 1 }], extras: 1 }, mulberry32(1)), /first layer/);
});
