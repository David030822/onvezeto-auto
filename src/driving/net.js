// The driving network (M5.3, #92): the top-down grid from the car's own cameras through two
// strided convolutions, then speed, the next turn, the light and the gap (inputs.js) beside the
// grid features, a hidden layer, and two outputs: steering and target speed. Sized by the M0
// benchmark (PLAN.md §4, "driving candidate": 0.24 ms per step on David's Mac).
//
// The outputs are scaled so both live in about −1…2: steering is the controls' −1…1 (full lock
// either side), the target speed is m/s / 20. A PID controller (sim/vehicle.js) turns the target
// speed into throttle and brake, as it does for the expert.
//
// Imports only nn/ and its own inputs (CLAUDE.md import rule). What the network is told arrives as
// one input vector built by fillInputs from the grid, the tracks and the sat-nav's next turn.
import { Network } from '../nn/index.js';
import { GRID } from '../perception/grid.js';
import { EXTRAS, INPUT_SIZE } from './inputs.js';

export const SPEED_SCALE = 20;          // m/s per output unit

export const DRIVING_SPEC = Object.freeze({
  input: [GRID.size, GRID.size, GRID.channels],
  extras: EXTRAS.length,
  layers: [
    { type: 'conv', filters: 8, stride: 2 },       // 16 × 16 × 8
    { type: 'conv', filters: 16, stride: 2 },      // 8 × 8 × 16
    { type: 'concat' },                            // + speed, turn, light, gap
    { type: 'dense', units: 32 },
    { type: 'dense', units: 2 },                   // steering, target speed / 20
  ],
  // δ = 0.5: steering errors past half a lock (and speed errors past 10 m/s) count linearly, so
  // the rare wild label (a stop held behind a car that the grid does not show) cannot dominate.
  head: { type: 'huber', delta: 0.5 },
});

/** A new driving network with seeded initial weights. */
export function drivingNet(rand) {
  const net = new Network(DRIVING_SPEC, rand);
  if (net.inputSize !== INPUT_SIZE) throw new Error(`driving net reads ${net.inputSize} inputs, inputs.js writes ${INPUT_SIZE}`);
  return net;
}

/** Writes one label pair (steer −1…1, target speed m/s) as network targets at Y[k * 2]. */
export function encodeLabel(Y, k, steer, speed) {
  Y[k * 2] = steer;
  Y[k * 2 + 1] = speed / SPEED_SCALE;
}

/** The network's answer for the input vector at X[offset]: { steer (−1…1), speed (m/s, ≥ 0) }. */
export function act(net, X, offset = 0, out = { steer: 0, speed: 0 }) {
  const y = net.forward(X, offset);
  out.steer = Math.max(-1, Math.min(1, y[0]));
  out.speed = Math.max(0, y[1] * SPEED_SCALE);
  return out;
}

/**
 * Mean absolute errors over a set, in the units that matter: steering in fractions of full lock,
 * target speed in m/s. `rows` picks samples (default all).
 */
export function evaluateDriving(net, X, Y, rows = null) {
  const n = rows ? rows.length : Math.floor(X.length / net.inputSize);
  const out = { steer: 0, speed: 0 };
  let steer = 0, speed = 0, steerBig = 0;
  for (let j = 0; j < n; j++) {
    const k = rows ? rows[j] : j;
    act(net, X, k * net.inputSize, out);
    const es = Math.abs(out.steer - Y[k * 2]);
    steer += es;
    if (es > 0.1) steerBig++;
    speed += Math.abs(out.speed - Y[k * 2 + 1] * SPEED_SCALE);
  }
  return n ? { samples: n, steerMae: steer / n, speedMae: speed / n, steerOver01: steerBig / n } : { samples: 0, steerMae: 0, speedMae: 0, steerOver01: 0 };
}
