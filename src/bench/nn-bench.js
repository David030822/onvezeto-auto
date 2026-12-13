// Throughput of the layer library for the network sizes PLAN.md §4 proposes (issue #14). Runs the
// same code on the page's main thread and inside a Web Worker, so it imports nothing but nn/ and
// noise.js (no three, no DOM).
import { Network } from '../nn/index.js';
import { mulberry32 } from '../noise.js';

// The candidates. "drone" is TinyCNN's architecture, for comparison with the Node baseline in
// PLAN.md §4 (5,000 forward/s, about 4,500 training samples/s on David's Mac).
export const BENCH_NETS = {
  drone: {
    note: 'TinyCNN: 16×16 RGB window, 8/16 filters, 4 classes',
    spec: {
      input: [16, 16, 3],
      layers: [{ type: 'conv', filters: 8 }, { type: 'pool' }, { type: 'conv', filters: 16 }, { type: 'pool' }, { type: 'dense', units: 4 }],
      head: { type: 'softmax' },
    },
  },
  // "About twice the drone's" (PLAN.md §4): 12/24 filters cost 1.9× the multiply-adds of 8/16;
  // six classes (background, car, pedestrian, red, yellow, green).
  perception: {
    // RGB-D since #77: the depth channel adds a third to the first convolution only.
    note: 'perception network: 16×16 RGB-D window, 12/24 filters, 6 classes',
    spec: {
      input: [16, 16, 4],
      layers: [{ type: 'conv', filters: 12 }, { type: 'pool' }, { type: 'conv', filters: 24 }, { type: 'pool' }, { type: 'dense', units: 6 }],
      head: { type: 'softmax' },
    },
  },
  // 32 × 32 grid with 4 channels (paint, height, objects, ground), two strided convolutions, the
  // 12 numbers beside the grid (speed, limit, next turn, light, gap; driving/inputs.js) joined in by a
  // concat layer, a hidden layer, and two outputs (steering, target speed) under a Huber loss.
  // The same as driving/net.js DRIVING_SPEC (checked in test/driving.test.js).
  driving: {
    note: 'driving network: 32×32×4 grid + 12 numbers, conv 8/2, conv 16/2, dense 32, 2 outputs',
    spec: {
      input: [32, 32, 4],
      extras: 12,
      layers: [{ type: 'conv', filters: 8, stride: 2 }, { type: 'conv', filters: 16, stride: 2 }, { type: 'concat' }, { type: 'dense', units: 32 }, { type: 'dense', units: 2 }],
      head: { type: 'huber', delta: 0.5 },
    },
  },
};

const median = (a) => a.slice().sort((x, y) => x - y)[a.length >> 1];

function data(net, n, seed) {
  const r = mulberry32(seed);
  const X = new Float32Array(n * net.inputSize);
  for (let i = 0; i < X.length; i++) X[i] = r();
  const classes = net.head.type === 'softmax';
  const Y = classes ? new Uint8Array(n) : new Float32Array(n * net.outputSize);
  for (let i = 0; i < Y.length; i++) Y[i] = classes ? Math.floor(r() * net.outputSize) : r() * 2 - 1;
  return { X, Y };
}

// Forward passes per second: repeat over the set until at least `ms` have passed.
function forwardRate(net, X, n, ms) {
  const t0 = performance.now();
  let count = 0, t = t0;
  do {
    for (let k = 0; k < n; k++) net.forward(X, k * net.inputSize);
    count += n;
    t = performance.now();
  } while (t - t0 < ms);
  return count / ((t - t0) / 1000);
}

async function trainRate(net, X, Y, n) {
  const t0 = performance.now();
  await net.train(X, Y, { epochs: 2, rand: mulberry32(3) });
  return (2 * n) / ((performance.now() - t0) / 1000);
}

/**
 * Measures every network in BENCH_NETS: median of `rounds` forward and training rates, after one
 * warm-up round for the JIT. Fresh weights each round, so training starts from the same state.
 */
export async function runNnBench({ rounds = 3, samples = 1000, forwardMs = 400, only } = {}) {
  const out = {};
  for (const [name, { spec }] of Object.entries(BENCH_NETS)) {
    if (only && !only.includes(name)) continue;
    const probe = new Network(spec, mulberry32(1));
    const { X, Y } = data(probe, samples, 7);
    const fwd = [], train = [];
    for (let i = 0; i <= rounds; i++) {
      const f = forwardRate(new Network(spec, mulberry32(2)), X, samples, forwardMs);
      const s = await trainRate(new Network(spec, mulberry32(2)), X, Y, samples);
      if (i > 0) { fwd.push(f); train.push(s); }      // round 0 warms up the JIT
    }
    out[name] = { forward: Math.round(median(fwd)), train: Math.round(median(train)) };
  }
  return out;
}
