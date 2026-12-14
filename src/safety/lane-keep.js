// Lane-departure nudge under a person's hands (M6.4, #107). From the wide camera's image it finds
// the painted lines on either side of the car, and when a front wheel is about to cross one
// without the indicator on that side, it adds a small steering correction back towards the lane:
// never more than a set fraction of the lock, and gone as soon as the person steers towards the
// line on purpose, so they can always steer over it.
//
// The lines come from the same test the driving network's top-down grid uses for its paint
// channel (perception/grid.js: a flat point brighter than asphalt), but at 5 cm across the car
// rather than in its 1 m cells: a 1 m cell cannot tell a wheel 30 cm from the line from one on it.
// Where a street has no line on the kerb side, the kerb is the edge: points a little above the
// road (the kerb is 15 cm high), the nearest out from the car.
// Like the safety layer it reads no ground truth (CLAUDE.md rule 1, import rule): a camera frame,
// the car's own pose, speed and steering arrive as arguments from main.js.
//
// Course link: the same camera → world → car change of coordinates as the grid (backProject, then
// a rotation by −heading), and a least-squares line fit in the car's frame.
import { backProject } from '../sensors/frame.js';
import { GRID } from '../perception/grid.js';

export const LANE_KEEP = Object.freeze({
  from: 3, to: 15,        // m ahead of the rear axle the lines are looked for (the bonnet hides nearer)
  side: 4,                // m either side
  cell: 0.05,             // m across: lateral resolution
  minRun: 0.06,           // m: a narrower run of paint is a stray pixel
  kerbTop: 0.3,           // m: points between GRID.flat and this are the kerb (0.15 m) and the sidewalk on it
  kerbRun: 0.15,          // m of them in a row, across, make a kerb
  lineWidth: 0.45,        // m: a run up to this wide is a line (a double centre line is 0.36)
  stripes: 2,             // this many wider runs in one metre is a zebra: the metre is skipped
  minBins: 3,             // metres a line must be seen in
  minSpan: 3,             // m between its nearest and farthest metre
  bendSpan: 7,            // m of line, and
  bendBins: 8,            // metres seen in, needed before its bend is fitted
  fitError: 0.15,         // m: largest residual left after the fit
  keep: 0.6,              // s a fitted line is trusted after the image it came from
  minSpeed: 8,            // m/s (29 km/h): below this the nudge stays out (parking, junctions)
  horizon: 1.5,           // s: a wheel this close in time to the line starts the nudge
  edge: -0.15,            // m: the car's side counts as on the line this far short of the line's centre
  release: 0.4,           // m: a nudge under way holds until the car's side is this far from that point
  settle: 1.2,            // s the nudge plans to make the car run parallel to the line in
  deliberate: 0.06,       // fraction of lock towards the line: the person steers there on purpose
  maxNudge: 0.1,          // fraction of lock, at most
  maxLateral: 1.5,        // m/s²: and at most this much sideways acceleration
  away: 0.02,             // rad: the nudge turns the car this much away from the line, back into the lane
  rate: 0.5,              // fraction of lock per s the nudge grows and fades at
});

const BINS_MAX = 32;
const SIDES = [-1, 1];
const MID = 9;            // m: the fit's centre (LANE_KEEP.from…to)

function det3(a, b, c, d, e, f, g, h, i) { return a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g); }

export class LaneKeep {
  /**
   * @param {{width: number, wheelbase: number}} car  the car's size (sim/car-dims.js, passed in)
   * @param {{maxSteer: number}} params  the steering's full lock in rad (sim/vehicle.js VEHICLE)
   */
  constructor(car, params, o = LANE_KEEP) {
    this.o = o;
    this.halfWidth = car.width / 2;
    this.wheelbase = car.wheelbase;
    this.maxSteer = params.maxSteer;
    this.bins = Math.min(BINS_MAX, Math.round(o.to - o.from));
    this.cols = Math.round((2 * o.side) / o.cell);
    this.hist = new Uint8Array(this.bins * this.cols);
    this.kerb = new Uint8Array(this.bins * this.cols);
    this.near = { [-1]: new Float32Array(this.bins), [1]: new Float32Array(this.bins) };
    // A fitted line: the pose it was seen from, its coefficients in that car's frame, and when.
    this.lines = { [-1]: { ok: false, x: 0, z: 0, heading: 0, a: 0, b: 0, c: 0, t: -Infinity }, [1]: { ok: false, x: 0, z: 0, heading: 0, a: 0, b: 0, c: 0, t: -Infinity } };
    this._pose = { x: 0, z: 0, c: 1, s: 0 };
    this._p = { x: 0, y: 0, z: 0 };
    this._ln = { offset: 0, slope: 0, bend: 0 };
    this._side = 0;                    // the side a nudge is under way for
    this.indicator = 0;                // −1 left, 1 right, 0 off (main.js sets it from Q / E)
    this.nudge = 0;                    // fraction of lock being added now (positive right)
    this.out = { side: 0, tlc: Infinity, gap: Infinity, deliberate: false, active: false };
    this.seen = { near: 0, flat: 0, paint: 0, kerb: 0 };   // pixels of the last image: within reach, road surface, paint, kerb
    this.ms = 0;
  }

  /** Starts collecting paint seen from a car at `pose`. */
  begin(pose) {
    this.hist.fill(0);
    this.kerb.fill(0);
    const P = this._pose;
    P.x = pose.x; P.z = pose.z; P.heading = pose.heading; P.c = Math.cos(pose.heading); P.s = Math.sin(pose.heading);
  }

  /** One flat, bright world point (x, z): paint. */
  add(x, z) { this._count(this.hist, x, z); }

  /** One world point (x, z) a little above the road: the kerb's face or the sidewalk behind it. */
  addKerb(x, z) { this._count(this.kerb, x, z); }

  _count(h, x, z) {
    const P = this._pose, o = this.o, dx = x - P.x, dz = z - P.z;
    const fwd = dx * P.c + dz * P.s;
    if (fwd < o.from || fwd >= o.from + this.bins) return;
    const right = -dx * P.s + dz * P.c;
    if (right <= -o.side || right >= o.side) return;
    const k = Math.floor(fwd - o.from) * this.cols + Math.floor((right + o.side) / o.cell);
    if (h[k] < 255) h[k]++;
  }

  /** Paints one camera frame (sensors/frame.js), seen from the car at `pose`, and fits the lines. */
  observe(frame, pose, t) {
    const t0 = performance.now();
    this.begin(pose);
    const { width: W, height: H, depth, rgba } = frame, p = this._p, o = this.o, far = o.to + 6;
    let near = 0, flat = 0, paint = 0, kerb = 0;
    // The road within `to` m lies in the lower part of the image; rows above the horizon never land.
    for (let y = H >> 2; y < H; y++) {
      const row = (H - 1 - y) * W;                    // colour rows are bottom-up (frame.js)
      for (let x = 0; x < W; x++) {
        const d = depth[y * W + x];
        if (d > far) continue;
        backProject(frame, x, y, d, p);
        near++;
        if (p.y >= GRID.flat) { if (p.y < o.kerbTop) { kerb++; this.addKerb(p.x, p.z); } continue; }
        flat++;
        const i = (row + x) * 4;
        const luma = (0.2126 * rgba[i] + 0.7152 * rgba[i + 1] + 0.0722 * rgba[i + 2]) / 255;
        if (luma > GRID.bright) { paint++; this.add(p.x, p.z); }
      }
    }
    this.end(t);
    this.seen.near = near; this.seen.flat = flat; this.seen.paint = paint; this.seen.kerb = kerb;
    this.ms = performance.now() - t0;
  }

  /** Fits the lines either side from the paint collected since begin(). */
  end(t) {
    const o = this.o, C = this.cols, minRun = Math.round(o.minRun / o.cell), kerbRun = Math.round(o.kerbRun / o.cell);
    const L = this.near[-1], R = this.near[1];
    for (let b = 0; b < this.bins; b++) {
      L[b] = NaN; R[b] = NaN;
      let wide = 0, crossing = false, bestL = -Infinity, bestR = Infinity;
      const base = b * C;
      // Runs of painted cells; a one-cell gap is bridged (a 12 cm line seen across a pixel edge).
      for (let c = 0; c < C;) {
        if (!this.hist[base + c]) { c++; continue; }
        let e = c + 1;
        while (e < C && (this.hist[base + e] || (e + 1 < C && this.hist[base + e + 1]))) e++;
        const n = e - c;
        c = e;
        if (n < minRun) continue;
        const lo = (c - n) * o.cell - o.side, hi = c * o.cell - o.side;
        if (hi - lo > o.lineWidth) {
          if (lo < 0 && hi > 0) crossing = true;      // a stop line across the lane
          wide++;
          continue;
        }
        const mid = (lo + hi) / 2;
        if (mid < 0) { if (mid > bestL) bestL = mid; } else if (mid < bestR) bestR = mid;
      }
      // The kerb: the first `kerbRun` cells in a row above the road, out from the car on each
      // side. Where no line is painted (the kerb side of a street) it is the lane's edge.
      for (let c = (C >> 1) - 1, n = 0; c >= 0; c--) {
        n = this.kerb[base + c] ? n + 1 : 0;
        if (n >= kerbRun) { const edge = (c + n) * o.cell - o.side; if (edge > bestL) bestL = edge; break; }
      }
      for (let c = C >> 1, n = 0; c < C; c++) {
        n = this.kerb[base + c] ? n + 1 : 0;
        if (n >= kerbRun) { const edge = (c - n + 1) * o.cell - o.side; if (edge < bestR) bestR = edge; break; }
      }
      if (crossing || wide >= o.stripes) continue;     // stop lines and zebras say nothing of the lane
      if (bestL > -Infinity) L[b] = bestL;
      if (bestR < Infinity) R[b] = bestR;
    }
    this._fit(-1, L, t);
    this._fit(1, R, t);
  }

  /**
   * Least-squares fit of right = a + b·fwd + c·fwd² through one side's metres, refitted without
   * outliers. The bend (c) only when the line is seen over `bendSpan` m: a dashed line seen in
   * three metres cannot tell a bend from noise.
   */
  _fit(side, v, t) {
    const o = this.o;
    let a = 0, b = 0, c = 0;
    for (let pass = 0; pass < 2; pass++) {
      let n = 0, lo = Infinity, hi = -Infinity;
      let s1 = 0, s2 = 0, s3 = 0, s4 = 0, y0 = 0, y1 = 0, y2 = 0;
      for (let i = 0; i < this.bins; i++) {
        const y = v[i];
        if (Number.isNaN(y)) continue;
        const x = o.from + i + 0.5;
        if (pass && Math.abs(y - (a + b * x + c * x * x)) > 2 * o.fitError) continue;
        const u = x - MID, u2 = u * u;
        n++; s1 += u; s2 += u2; s3 += u2 * u; s4 += u2 * u2; y0 += y; y1 += u * y; y2 += u2 * y;
        if (x < lo) lo = x;
        if (x > hi) hi = x;
      }
      if (n < o.minBins || hi - lo < o.minSpan - 1e-6) return;
      // In u = fwd − MID (better conditioned), then back to fwd.
      let ua, ub, uc = 0;
      if (hi - lo >= o.bendSpan && n >= o.bendBins) {
        const det = det3(n, s1, s2, s1, s2, s3, s2, s3, s4);
        ua = det3(y0, s1, s2, y1, s2, s3, y2, s3, s4) / det;
        ub = det3(n, y0, s2, s1, y1, s3, s2, y2, s4) / det;
        uc = det3(n, s1, y0, s1, s2, y1, s2, s3, y2) / det;
      } else {
        ub = (n * y1 - s1 * y0) / (n * s2 - s1 * s1);
        ua = (y0 - ub * s1) / n;
      }
      a = ua - ub * MID + uc * MID * MID; b = ub - 2 * uc * MID; c = uc;
    }
    let worst = 0, m = 0;
    for (let i = 0; i < this.bins; i++) {
      const y = v[i];
      if (Number.isNaN(y)) continue;
      const x = o.from + i + 0.5, r = Math.abs(y - (a + b * x + c * x * x));
      if (r > 2 * o.fitError) continue;
      if (r > worst) worst = r;
      m++;
    }
    if (m < o.minBins || worst > o.fitError) return;
    // Kept with the pose it was seen from, so it still holds after the car has moved on.
    const P = this._pose, line = this.lines[side];
    line.x = P.x; line.z = P.z; line.heading = P.heading;
    line.a = a; line.b = b; line.c = c;
    line.t = t; line.ok = true;
  }

  /**
   * Line `side` in the frame of a car at `pose` now: out.offset (m right of the rear axle),
   * out.slope (right per metre ahead) and out.bend (right per metre² ahead), or null.
   */
  lineNow(side, pose, t, out) {
    const line = this.lines[side];
    if (!line.ok || t - line.t > this.o.keep) return null;
    // The car now, in the frame the line was fitted in.
    const c0 = Math.cos(line.heading), s0 = Math.sin(line.heading);
    const dx = pose.x - line.x, dz = pose.z - line.z;
    const X = dx * c0 + dz * s0, Y = -dx * s0 + dz * c0, turn = pose.heading - line.heading;
    const slope0 = line.b + 2 * line.c * X;
    const rel = Math.atan(slope0) - Math.atan2(Math.sin(turn), Math.cos(turn));
    if (Math.abs(rel) > 1) return null;               // the car has turned across it
    out.offset = (line.a + line.b * X + line.c * X * X - Y) * Math.cos(turn);
    out.slope = Math.tan(rel);
    out.bend = line.c;
    return out;
  }

  /**
   * Every step under a person's hands: the steering to send, theirs plus the nudge.
   * @param {{x, z, heading}} pose  the car now
   * @param {number} speed  m/s
   * @param {number} steer  the person's steering, fraction of lock (positive right)
   * @param {number} t  sim time (s)
   * @param {number} dt  step (s)
   * @returns {number} the steering, fraction of lock
   */
  update(pose, speed, steer, t, dt) {
    const o = this.o, out = this.out;
    out.side = 0; out.tlc = Infinity; out.gap = Infinity; out.deliberate = false;
    let want = 0;
    if (speed >= o.minSpeed) {
      // The person's own arc, without the nudge: the nudge stays while their steering would
      // still take the wheel over the line, and fades once it no longer would.
      const k = Math.tan(steer * this.maxSteer) / this.wheelbase, look = speed * o.horizon;
      for (let j = 0; j < 2; j++) {
        const side = SIDES[j], ln = this.lineNow(side, pose, t, this._ln);
        if (!ln) continue;
        // The front wheel's edge against the line, along that arc.
        let tlc = Infinity, gap0 = Infinity;
        for (let f = 0; f <= look; f += 0.25) {
          const F = f + this.wheelbase;
          const gap = side * (ln.offset + ln.slope * F + (ln.bend - 0.5 * k) * F * F) - this.halfWidth + o.edge;
          if (f === 0) gap0 = gap;
          if (gap <= 0) { tlc = f / speed; break; }
        }
        // Once under way, the nudge holds until the car runs away from the line by `away` or the
        // wheel is `release` m from it: it brings the car back into the lane, not just along the line.
        // Heading of the front wheels towards the line (rad), on the person's arc.
        const L = this.wheelbase, heading = side * (k * L - ln.slope - 2 * ln.bend * L);
        if (tlc === Infinity && this._side === side && gap0 < o.release && heading > -o.away) tlc = o.horizon;
        if (tlc === Infinity || tlc >= out.tlc) continue;
        // A wheel already over the line, without a nudge under way for it, crossed on purpose
        // (or the car is in the next lane, past this line): leave it.
        if (gap0 < 0 && this._side !== side) continue;
        out.side = side; out.tlc = tlc; out.gap = gap0;
        // An indicator either way means a lane change or a turn is wanted: across one line and,
        // once the car is over, away from it on the other side.
        out.deliberate = side * steer >= o.deliberate || this.indicator !== 0;
        if (out.deliberate) { want = 0; continue; }
        // Curvature away from the line that turns the car parallel to it before the wheel gets
        // there: over `settle` s, and at least what keeps the arc's sideways reach h²/2c inside
        // the gap left, with half as much again to spare.
        const towards = Math.max(0, heading) + o.away;   // rad
        const c = 1.5 * Math.max(towards / (speed * o.settle), (towards * towards) / (2 * Math.max(gap0, 0.05)));
        const need = c + side * k;                    // on top of the person's own arc
        const cap = Math.min(o.maxNudge, Math.atan((o.maxLateral * this.wheelbase) / (speed * speed)) / this.maxSteer);
        const frac = Math.atan(Math.max(0, need) * this.wheelbase) / this.maxSteer;
        want = -side * Math.min(cap, Math.max(frac, 0.25 * cap));
      }
    }
    const step = o.rate * dt;
    this.nudge += Math.max(-step, Math.min(step, want - this.nudge));
    out.active = want !== 0;
    this._side = out.active ? out.side : 0;
    return Math.max(-1, Math.min(1, steer + this.nudge));
  }

  /** Forgets the lines (the car was put somewhere else). */
  forget() {
    this.lines[-1].ok = false; this.lines[1].ok = false;
    this.nudge = 0; this._side = 0;
  }
}
