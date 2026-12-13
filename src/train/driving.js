// Training the driving network (M5.3, #92) on the expert's demonstrations (demos.js).
//
// Validation is split by stretch of driving, not by sample: consecutive samples 0.25 s apart see
// nearly the same grid, so a random split would put near-twins on both sides and flatter the
// validation error. Whole stretches of `stretch` seconds go to one side; every `every`-th stretch
// is held out. (The page records one long run per city, so a stretch plays the part of a run.)
//
// No mirrored copies, unlike the perception set: the city drives on the right, and a mirrored grid
// would show the car on the wrong side of the road with the expert's label for the right side.
import { mulberry32 } from '../noise.js';
import { encodeLabel } from '../driving/net.js';
import { DEMO } from './demos.js';
import { GRID_SIZE } from '../driving/inputs.js';

export const DRIVING_TRAINING = Object.freeze({
  stretch: 20,          // s of driving that stay together on one side of the split
  every: 5,             // every 5th stretch is validation (20 %)
  epochs: 15,           // PLAN.md §4: 6,000 frames × 15 epochs, about 32 s on one thread on the Mac
  quickEpochs: 6,
  lr: 0.01,
  batch: 16,
  // Turns are a small part of the driving and need the most steering (a right turn is at full
  // lock): samples whose steering label is at least turnAbove are put in the training set
  // `turnCopies` times, so the network does not settle for the straight-ahead average there.
  turnAbove: 0.25,
  turnCopies: 3,
  // Pulling away (M5.7): in traffic the expert stands a lot, and a standing car's samples mostly
  // say "keep standing", so the network learned to stay put at a green light. Samples where the
  // car is below startBelow m/s and the label asks for at least startAbove are put in startCopies times.
  startBelow: 0.5,
  startAbove: 1,
  startCopies: 5,
});

/**
 * Indices of the training and validation samples.
 * @param {Float32Array} times  simulated time of each sample (demos.js result().times)
 */
export function splitByStretch(times, { stretch = DRIVING_TRAINING.stretch, every = DRIVING_TRAINING.every } = {}) {
  const train = [], val = [];
  for (let i = 0; i < times.length; i++) {
    const k = Math.floor(times[i] / stretch);
    (k % every === every - 1 ? val : train).push(i);
  }
  return { train: Uint32Array.from(train), val: Uint32Array.from(val) };
}

/**
 * Copies the chosen samples into one contiguous input array and their labels into network
 * targets (steer, speed / 20), ready for Network.train or a worker. With `turnCopies` > 1, samples
 * steering at least `turnAbove` are copied that many times (training set only; validation is
 * packed with the defaults of 1 copy, so its errors are per real sample).
 * @param {{inputs: Float32Array, labels: Float32Array, inputSize: number}} demos
 */
export function packDriving(demos, rows, { turnAbove = 1, turnCopies = 1, startBelow = 0, startAbove = Infinity, startCopies = 1 } = {}) {
  const size = demos.inputSize;
  const copies = (k) => {
    const speed = demos.inputs[k * size + GRID_SIZE] * 20;          // the speed input (inputs.js, scaled by 20)
    const start = speed < startBelow && demos.labels[k * 2 + 1] >= startAbove ? startCopies : 1;
    return Math.max(start, Math.abs(demos.labels[k * 2]) >= turnAbove ? turnCopies : 1);
  };
  let n = 0;
  for (const k of rows) n += copies(k);
  const X = new Float32Array(n * size), Y = new Float32Array(n * 2);
  let j = 0;
  for (const k of rows) {
    for (let c = copies(k); c > 0; c--, j++) {
      X.set(demos.inputs.subarray(k * size, (k + 1) * size), j * size);
      encodeLabel(Y, j, demos.labels[k * 2], demos.labels[k * 2 + 1]);
    }
  }
  return { X, Y, count: n, distinct: rows.length };
}

/** A fixed shuffle seed per city, so that training on the same demonstrations is repeatable. */
export function trainingRand(seed) { return mulberry32((seed * 2654435761 + 0xd21e) >>> 0); }

/**
 * DAgger (M5.4, #93): how many states to label while the network drives, the most simulated time
 * that may take, and the recorder settings for it: the same 4 Hz, no pushes (the network makes its
 * own mistakes).
 */
export const DAGGER = Object.freeze({
  samples: 2000,
  maxSeconds: 900,
  demo: Object.freeze({ ...DEMO, perturb: Object.freeze({ ...DEMO.perturb, gap: [1e9, 1e9] }) }),
});

/**
 * Two recorded sets as one. The second set's times are moved past the first's, by a whole number
 * of validation cycles, so its stretches never merge with the first set's and the split keeps
 * holding out every fifth stretch of each.
 */
export function mergeDemos(a, b, { stretch = DRIVING_TRAINING.stretch, every = DRIVING_TRAINING.every } = {}) {
  if (a.inputSize !== b.inputSize) throw new Error(`mergeDemos: input sizes ${a.inputSize} and ${b.inputSize}`);
  const n = a.count + b.count, size = a.inputSize, cycle = stretch * every;
  const last = a.count ? a.times[a.count - 1] : 0, shift = (Math.floor(last / cycle) + 1) * cycle;
  const inputs = new Float32Array(n * size), labels = new Float32Array(n * 2), perturbed = new Uint8Array(n), times = new Float32Array(n);
  inputs.set(a.inputs, 0); inputs.set(b.inputs, a.count * size);
  labels.set(a.labels, 0); labels.set(b.labels, a.count * 2);
  perturbed.set(a.perturbed, 0); perturbed.set(b.perturbed, a.count);
  times.set(a.times, 0);
  for (let i = 0; i < b.count; i++) times[a.count + i] = b.times[i] + shift;
  return { count: n, inputSize: size, pushes: a.pushes + b.pushes, inputs, labels, perturbed, times, parts: [a.count, b.count] };
}
