// The perception network (M4.4): the drone's detector, one size up. Sized by the M0 benchmark
// (PLAN.md §4): 16 × 16 RGB-D window (windows.js, extractRgbdPatch) → conv 3×3, 12 filters → pool → conv 3×3, 24 filters → pool →
// six classes (classes.js). About 3,100 windows per second in one worker on David's Mac.
import { Network } from '../nn/index.js';
import { CLASSES } from './classes.js';
import { PATCH, PATCH_CHANNELS } from './windows.js';

export const PERCEPTION_SPEC = Object.freeze({
  input: [PATCH, PATCH, PATCH_CHANNELS],
  layers: [
    { type: 'conv', filters: 12 }, { type: 'pool' },
    { type: 'conv', filters: 24 }, { type: 'pool' },
    { type: 'dense', units: CLASSES.length },
  ],
  head: { type: 'softmax' },
});

/** A new perception network with seeded initial weights. */
export function perceptionNet(rand) { return new Network(PERCEPTION_SPEC, rand); }
