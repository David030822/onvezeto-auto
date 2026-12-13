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
export function packDriving(demos, rows, { turnAbove = 1, turnCopies = 1 } = {}) {
  const size = demos.inputSize, copies = (k) => (Math.abs(demos.labels[k * 2]) >= turnAbove ? turnCopies : 1);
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
