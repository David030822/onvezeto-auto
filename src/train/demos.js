// Demonstration recorder (M5.2, #91): the expert drives in the full city and is pushed off its
// line now and then, so that how it recovers is part of the data (PLAN.md §3, "While the page
// loads", step 3). Each sample pairs the driving network's inputs, observed through `observe`,
// with the expert's outputs: its steering and the speed it is heading for.
//
// The recorder only schedules and labels. What the car sees comes from `observe`, so the same
// code runs in Node (a stub, for tests and timing) and in the page (the car's cameras, the grid
// and the tracker; train/ is where the simulator and the AI side meet, CLAUDE.md "Import rule").
//
// The push is a steering offset added to the expert's own steering for a moment (the expert
// keeps computing what it would do, and that is the label), the way DART-style noise injection
// teaches recovery: the states come from slightly wrong driving, the labels from the expert.
import { mulberry32 } from '../noise.js';
import { nextTurn, limitAt } from '../sim/route.js';
import { STEP } from '../sim/vehicle.js';

export const DEMO = Object.freeze({
  interval: 0.25,          // s of simulated time between samples (4 Hz, about the sensor rate per camera)
  horizon: 1,              // s: the target-speed label is the speed the expert's acceleration reaches after this
  maxSpeed: 40,            // m/s: labels are clamped to this
  perturb: Object.freeze({
    gap: [3, 8],           // s between pushes
    length: [0.4, 1.2],    // s a push lasts
    steer: [0.06, 0.2],    // fraction of full lock added, either side
    maxLateral: 1.2,       // m: a push ends early once the car is this far off the route
  }),
});

export class DemoRecorder {
  /**
   * @param {{seed: number, capacity: number, inputSize: number,
   *          observe: (ctx: object, out: Float32Array, offset: number, v: object) => void}} opts
   *   observe writes one input vector; v carries what the recorder already knows that the car may
   *   know too: its speed, and from the sat-nav the next turn and the posted limit.
   */
  constructor({ seed, capacity, inputSize, observe, demo = DEMO }) {
    this.rand = mulberry32((seed ^ 0x5eed) >>> 0);
    this.demo = demo;
    this.capacity = capacity;
    this.inputSize = inputSize;
    this.observe = observe;
    this.inputs = new Float32Array(capacity * inputSize);
    this.labels = new Float32Array(capacity * 2);   // steer (−1…1), target speed (m/s)
    this.perturbed = new Uint8Array(capacity);
    this.times = new Float32Array(capacity);
    this.count = 0;
    this.nextSample = demo.interval;
    this.nextPush = this._between(demo.perturb.gap);
    this.pushEnds = -1;
    this.pushes = 0;
    this.v = { speed: 0, limit: 0, turn: null, turnDistance: Infinity };
    this._turn = { turn: null, distance: Infinity, at: -1 };
  }

  _between([a, b]) { return a + (b - a) * this.rand(); }

  get full() { return this.count >= this.capacity; }

  /**
   * Call after every simulation step with the traffic that drives the ego car. Starts and ends
   * pushes; returns true when a sample is due (then call sample(), after the cameras have looked,
   * which in the page takes a render and a read-back).
   * @param {number} t  simulated time after the step
   * @param {{traffic: object|null, push?: {egoSteerOffset: number}, expert: object}} ctx  without
   *   traffic (an empty city, #cars0) the push goes to ctx.push, which the page adds to the
   *   expert's steering itself.
   */
  step(t, ctx) {
    const { expert } = ctx, p = this.demo.perturb, push = ctx.traffic || ctx.push;
    if (this.pushEnds < 0 && t >= this.nextPush) {
      const side = this.rand() < 0.5 ? -1 : 1;
      push.egoSteerOffset = side * this._between(p.steer);
      this.pushEnds = t + this._between(p.length);
      this.pushes++;
    } else if (this.pushEnds >= 0 && (t >= this.pushEnds || Math.abs(expert.lateral) > p.maxLateral)) {
      push.egoSteerOffset = 0;
      this.pushEnds = -1;
      this.nextPush = t + this._between(p.gap);
    }
    return t + STEP / 2 >= this.nextSample && !this.full;
  }

  /**
   * Records one sample: the inputs through observe, the expert's labels, whether a push is on.
   * @param {number} t
   * @param {{traffic: object|null, car: object, expert: object}} ctx
   */
  sample(t, ctx) {
    if (this.full) return false;
    const { traffic, car, expert } = ctx;
    this.nextSample += this.demo.interval;
    const i = this.count++;
    const v = this.v;
    v.speed = car.speed;
    v.limit = limitAt(expert.graph, expert.route, expert.s);
    nextTurn(expert.route, expert.s, this._turn);
    v.turn = this._turn.turn; v.turnDistance = this._turn.distance;
    this.observe(ctx, this.inputs, i * this.inputSize, v);
    // Labels: the expert's own steering (without the push) and where its acceleration takes it.
    // Without traffic nothing but the speed profile limits the expert, and its PID heads for the
    // profile's speed: that is the label then, the same target the network's PID will be given.
    this.labels[i * 2] = expert.controls.steer;
    const target = traffic ? car.speed + traffic.ego.acc * this.demo.horizon : expert.targetSpeed;
    this.labels[i * 2 + 1] = Math.max(0, Math.min(this.demo.maxSpeed, target));
    this.perturbed[i] = this.pushEnds >= 0 ? 1 : 0;
    this.times[i] = t;
    return true;
  }

  /** Stops any push (the end of a run), so the car is left to the expert alone. */
  stop(ctx) { (ctx.traffic || ctx.push).egoSteerOffset = 0; this.pushEnds = -1; }

  /** The recorded samples, trimmed to the count. */
  result() {
    const n = this.count;
    return {
      count: n, inputSize: this.inputSize, pushes: this.pushes,
      inputs: this.inputs.subarray(0, n * this.inputSize), labels: this.labels.subarray(0, n * 2),
      perturbed: this.perturbed.subarray(0, n), times: this.times.subarray(0, n),
    };
  }
}
