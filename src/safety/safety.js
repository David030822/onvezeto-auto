// Safety layer (M5.5, #94): geometry, not learned (PLAN.md §3, item 5). It sweeps the path the car
// is about to take, a band of the car's width along the arc of its commanded steering, through
// what the cameras saw and through the tracked objects moved ahead by their velocities. From the
// first conflict it gets a distance and a time to collision, caps the speed so the car can stop
// before it, and brakes hard when the time to collision is short. A red head tracked ahead caps
// the speed to stop at its line.
//
// It reads no ground truth (CLAUDE.md rule 1, import rule): camera frames, the car's own pose,
// speed and steering, and the tracker's output arrive as arguments from main.js; the car's size
// is passed in as options.
//
// Obstacles come from the depth image directly, at 0.25 m, rather than from the driving network's
// 1 m grid: that grid keeps only the highest point of each cell, so a tree crown or a signal head
// over the road would look like a wall, and at 1 m a car parked half a metre beside the lane would
// look like it is in it. Here only points between the bumper and the roof count (lowY…highY).
import { backProject } from '../sensors/frame.js';
import { CLASS } from '../perception/classes.js';

export const SAFETY = Object.freeze({
  cell: 0.25,            // m, obstacle grid
  ahead: 36,             // m covered in front of the pose the grid was painted at
  behind: 2,
  side: 8,               // m either side
  lowY: 0.3,             // m: points lower than this are road, kerbs, paint
  highY: 1.9,            // m: points higher than this pass over the car (1.65 m tall): crowns, signal heads
  maxDepth: 40,
  minPoints: 3,          // depth points a cell needs before it counts (single noisy pixels do not)
  margin: 0.2,           // m added to each side of the car's width for the band (a lamp post stands 2.25 m
                         // from the centre of a 3.5 m lane, so 0.3 already flagged posts when the car sat off-centre)
  stopGap: 2,            // m kept to an obstacle when stopping for it
  lineGap: 3,            // m kept before a red light's line. The head stands beside the line, 3.3–3.9 m
                         // up: from 1 m before it, it is above both cameras' view and the car never saw
                         // it turn green (M5 exit run); from 3 m the wide camera still has it.
  // The speed cap plans a stop at `decel`. Above the cap the layer brakes itself, as hard as the stop
  // needs (a speed controller following a falling target lags about 1 m/s behind it); when that
  // is more than `hardDecel`, or the time to collision is under `hardTtc` without the car slowing
  // enough, it brakes fully.
  decel: 3,
  hardDecel: 5,
  hardTtc: 1.2,
  // The arc: curvature under `straightK` (1/50 m) is lane keeping, not a turn, and is taken off
  // the wheels' curvature (held over 20 m, a 1° correction would put the band on the kerb); the arc
  // turns at most a quarter circle, after which the path runs straight, as out of a junction.
  straightK: 0.02,
  maxTurn: Math.PI / 2,
  horizon: 3,            // s of driving the sweep looks ahead, plus the stopping distance
  minLook: 8, maxLook: 45,
  step: 0.25,            // m between path samples
  // Footprints of tracked objects along and across our path: a car is taken as lying along the
  // lane (half its length along, half its width plus a little across), a person as a small disc.
  along: { [CLASS.car]: 2.4, [CLASS.pedestrian]: 0.5 },
  across: { [CLASS.car]: 1.1, [CLASS.pedestrian]: 0.5 },
  moving: 1,             // m/s: tracks faster than this are taken from the tracker, not the depth image
  trackFrom: 30,         // m along the path: nearer, a standing track counts only where the depth image agrees
  // A person who may step into the path (M7, the walker scene of the M6.2 exit run: 20 of 50 hit).
  // Perception first sees a person at the kerb 20–30 m ahead, but the first second of a track has
  // no usable velocity (a few scattered hits; mis-associated ones gave 15 m/s), so until a track
  // has `pedSettle` s of history its person is taken as standing where seen but able to walk
  // `pedWalk` m/s in any direction: the footprint grows by pedWalk·t, at most `pedReach` m, by the
  // time t the bumper gets there. 2.5 m reaches from the kerb into our lane but not across the
  // oncoming lane to the far pavement. A settled track is moved by its velocity (at most
  // `pedMaxSpeed`) and grows by `pedDrift`·t, at most `pedDriftMax` m, for a person who changes pace.
  // Without this the guardian acted only once the person was in the band, 10–15 m out, and
  // stopping from 50 km/h takes 14 m plus the frame it is seen in.
  pedSettle: 0.5,
  pedWalk: 1.5,
  pedReach: 2.5,
  pedMaxSpeed: 3,
  pedDrift: 0.3,
  pedDriftMax: 0.5,
  pedDecel: 5,
  // The guardian under a person (M6.1): the throttle is cut this close below the cap (m/s), and
  // below holdBelow (m/s, cap and speed) the brake is held at `hold` so the car stays put.
  throttleCut: 0.5,
  holdBelow: 0.5,
  hold: 0.5,
  // Speed limiter under a person (M6.2): no throttle at the posted limit, and a gentle brake
  // `overBrake` m/s above it (a 70 lane turning into a 50 one). Without it a floored throttle
  // reaches 85 km/h in two seconds in town, where nothing the 36 m grid shows can be stopped for.
  overBrake: 1.5,
  limitBrake: 0.25,
  // Memory of a red light (M6.2): perception loses a head for a few frames now and then (PLAN.md
  // §4, M4 exit run), and the car must not drive off then. A red head ahead is kept for
  // `redMemory` s after it was last seen while the car moves, and `redHold` s while it stands,
  // until a green head is seen or the car is past the place. Only when check() is given the time.
  // A red phase lasts at most 27 s (sim/lights.js); a car standing at the line sees its red head
  // all through it, so the memory only has to bridge a missed green. 40 s held the network at
  // greens it missed for up to 38 s (M7.1, #124); 20 s.
  redMemory: 3,
  redHold: 20,
  // Signalled junctions from the sat-nav's map (M6.2, decided with David on 2026-12-14): the map
  // says where a junction has lights, never their colour, like the posted limit (CLAUDE.md rule 1).
  // Approaching such a stop line, the car may cross it only once perception has seen that
  // junction's head green; until then the cap plans a stop `signalGap` m before the line, as for a
  // red head perception missed (the M4 exit run tracks 62% of the heads). The map also says where
  // the junction's posts stand; a tracked head counts for the line when the post nearest to it is
  // this lane's, within `signalMatch` m. The nearest head in front is not enough: the cross
  // streets' heads stand as close, side-on, and the first browser runs drove on a green read from
  // one of them while ours was red. Without post positions, a head within `signalAlong` m of the
  // line and `signalRight` m to the right of the car counts (the post is on the right kerb).
  // After `signalGiveUp` s standing at the line without a sighting (two light cycles' worth of
  // green), perception is not going to see this head and the person is let go: logged, not silent.
  signalGap: 1,
  signalMatch: 3,
  signalAlong: 3,
  signalRight: [0.5, 8],
  signalGiveUp: 50,
});

/** Depth points between lowY and highY, counted in 0.25 m cells around the pose they were taken at. */
export class ObstacleGrid {
  constructor(o = SAFETY) {
    this.o = o;
    this.rows = Math.round((o.ahead + o.behind) / o.cell);
    this.cols = Math.round((2 * o.side) / o.cell);
    this.count = new Uint8Array(this.rows * this.cols);
    this.pose = { x: 0, z: 0, heading: 0, c: 1, s: 0 };
    this._p = { x: 0, y: 0, z: 0 };
    this.ms = 0;
  }

  clear() { this.count.fill(0); }

  setPose(pose) {
    const p = this.pose;
    p.x = pose.x; p.z = pose.z; p.heading = pose.heading; p.c = Math.cos(pose.heading); p.s = Math.sin(pose.heading);
  }

  /** Cell index of world point (x, z), or -1 outside. */
  cellOf(x, z) {
    const { o, pose } = this, dx = x - pose.x, dz = z - pose.z;
    const fwd = dx * pose.c + dz * pose.s, right = -dx * pose.s + dz * pose.c;
    const r = Math.floor((fwd + o.behind) / o.cell), c = Math.floor((right + o.side) / o.cell);
    return r < 0 || r >= this.rows || c < 0 || c >= this.cols ? -1 : r * this.cols + c;
  }

  /** Marks a world point as an obstacle (tests and synthetic scenes). */
  add(x, z, n = 255) { const i = this.cellOf(x, z); if (i >= 0) this.count[i] = Math.min(255, this.count[i] + n); }

  /** Counts one camera frame's points, around `pose` (the car when the frame was taken). */
  paintFrame(frame, pose, stride = 1) {
    const t0 = performance.now();
    this.clear();
    this.setPose(pose);
    const { width: W, height: H, depth } = frame, p = this._p, { lowY, highY, maxDepth } = this.o, count = this.count;
    for (let y = 0; y < H; y += stride) {
      for (let x = 0; x < W; x += stride) {
        const d = depth[y * W + x];
        if (d > maxDepth) continue;
        backProject(frame, x, y, d, p);
        if (p.y < lowY || p.y > highY) continue;
        const i = this.cellOf(p.x, p.z);
        if (i >= 0 && count[i] < 255) count[i]++;
      }
    }
    this.ms = performance.now() - t0;
  }

  blocked(x, z) { const i = this.cellOf(x, z); return i >= 0 && this.count[i] >= this.o.minPoints; }
}

export class SafetyLayer {
  /** @param {{length: number, width: number, rearOverhang: number, wheelbase: number}} car */
  constructor(car, o = SAFETY) {
    this.o = o;
    this.front = car.length - car.rearOverhang;      // rear axle to front bumper
    this.wheelbase = car.wheelbase;
    this.half = car.width / 2 + o.margin;
    this.out = { cap: Infinity, ttc: Infinity, distance: Infinity, cause: null, brake: false, need: 0, look: 0, curvature: 0, x: 0, z: 0 };
    this._moving = [];
    this._pt = { x: 0, z: 0 };
    this._ax = { f: 0, r: 0, dh: 0 };
    this._ax2 = { f: 0, r: 0, dh: 0 };
    this._red = { active: false, x: 0, z: 0, t: 0, cls: 0 };
    this._light = { cls: 0, distance: 0 };
    this._own = { cls: 0, distance: Infinity };
    this.gaveUp = 0;                                   // signalled lines given up on (signalGiveUp)
    this._sig = { active: false, x: 0, z: 0, green: false, since: -1, gaveUp: false };
  }

  /**
   * One check. Returns this.out:
   *   cap       the highest speed (m/s) from which the car can still stop before the first conflict
   *   ttc       time to collision at the present speed (s), Infinity without a conflict
   *   distance  how far the front bumper travels before the conflict (m)
   *   cause     'obstacle' | 'car' | 'pedestrian' | 'red' | 'signal' | null
   *   brake     true when the layer wants full braking now
   * @param {{pose: {x: number, z: number, heading: number}, speed: number, steer: number,
   *          obstacles?: ObstacleGrid|null, tracks?: object[], light?: {cls: number, distance: number}|null,
   *          t?: number|null, signal?: number, signalHeads?: Float64Array|null}} s
   *   steer is the commanded wheel angle in radians (positive to the right, as vehicle.js).
   *   signal is the sat-nav's distance (m, from the pose along the lane) to the stop line of a
   *   signalled junction ahead, Infinity when there is none; it needs t. signalHeads are the
   *   map's post positions at that junction, [x, z, ...] with this lane's first.
   *   mayStep: people perception has only just seen may step into the path (pedSettle, pedWalk).
   *   On for the guardian under a person; off for the network's own layer, where it slowed 5-minute
   *   drives by a quarter to a half (M7.6), and which keeps the M5 rules.
   */
  check({ pose, speed, steer, obstacles = null, tracks = [], light = null, t = null, signal = Infinity, signalHeads = null, mapped = false, mayStep = true }) {
    const o = this.o, out = this.out, v = Math.max(0, speed);
    // With the sat-nav's map of signal posts (the guardian, M6.2), a head acts only when it is
    // this lane's at the signalled junction ahead: where the map has no lights, a red read is a
    // false detection (a sign's red ring, a tree), and the car braked for them at junctions
    // without lights (David's test round, 2026-12-14).
    if (mapped) light = this._ownLight(signalHeads, tracks, pose);
    if (t !== null) light = this._remember(light, pose, v, t);
    out.cap = Infinity; out.ttc = Infinity; out.distance = Infinity; out.cause = null; out.brake = false; out.need = 0;
    const k0 = Math.tan(steer) / this.wheelbase;
    const k = Math.sign(k0) * Math.max(0, Math.abs(k0) - o.straightK);
    const look = Math.min(o.maxLook, Math.max(o.minLook, v * o.horizon + (v * v) / (2 * o.decel)));
    out.look = look; out.curvature = k;

    // Moving tracks are predicted; their points in the depth image are left to the prediction.
    const moving = this._moving;
    moving.length = 0;
    for (const tr of tracks) if (o.along[tr.cls]) moving.push(tr);

    const pt = this._pt, half = this.half, ax0 = this._ax, ch = Math.cos(pose.heading), sh = Math.sin(pose.heading);
    let first = Infinity, cause = null, when = Infinity, maybe = false;
    for (let s = 0; s <= look && first === Infinity; s += o.step) {
      // The front bumper's centre after s m along the path of the rear axle, and its heading.
      this.axle(s, ax0);
      const h = pose.heading + ax0.dh, c = Math.cos(h), sn = Math.sin(h);
      const fx = pose.x + ch * ax0.f - sh * ax0.r + c * this.front, fz = pose.z + sh * ax0.f + ch * ax0.r + sn * this.front;
      const t = s / Math.max(v, 0.5);                 // when the bumper gets there at today's speed

      // Tracked cars and people where they will be by then.
      for (const tr of moving) {
        let vx = tr.vx || 0, vz = tr.vz || 0, grow = 0;
        const ped = tr.cls === CLASS.pedestrian && mayStep, settled = !ped || this._settled(tr);
        if (ped) {
          if (!settled) { vx = 0; vz = 0; grow = Math.min(o.pedReach, o.pedWalk * t); } else {
            const sp = Math.hypot(vx, vz);
            if (sp > o.pedMaxSpeed) { vx *= o.pedMaxSpeed / sp; vz *= o.pedMaxSpeed / sp; }
            grow = Math.min(o.pedDriftMax, o.pedDrift * t);
          }
        }
        // (An unsettled person from where they were last seen: px is moved on by the velocity that is not trusted.)
        const bx = settled || tr.x === undefined ? tr.px : tr.x, bz = settled || tr.z === undefined ? tr.pz : tr.z;
        const px = bx + vx * t, pz = bz + vz * t, ra = o.along[tr.cls] + grow;
        const dx = px - fx, dz = pz - fz;
        const along = dx * c + dz * sn, across = -dx * sn + dz * c;
        if (along > -ra && along < ra && Math.abs(across) < half + o.across[tr.cls] + grow) {
          // A standing track within the depth image's reach counts only where the depth image
          // also shows something in the band, from here to the far end of its footprint: the
          // tracker puts a car's centre on its near side (detect.js takes the nearest depth in
          // the window), so a car parked in a bay was tracked 1.7 m from the lane's centre and
          // held the car behind nothing (M5 exit run). Moving tracks are trusted: their points in
          // the depth image are where they were, not where they will be.
          // A person not yet settled is the exception: where they may be is the point, not where they are.
          if (obstacles && settled && s < o.trackFrom && Math.hypot(vx, vz) < o.moving
            && !this._bandBlocked(pose, s, s + along + ra + o.step, obstacles)) continue;
          // The bumper met the footprint's near edge between this sample and the last one; take
          // the distance to that edge rather than the 0.25 m sample, so the needed deceleration
          // does not jump by a step's worth at the end of a stop.
          first = Math.max(s - o.step, s + along - ra, 0); when = first / Math.max(v, 0.5);
          out.x = px; out.z = pz;
          cause = tr.cls === CLASS.pedestrian ? 'pedestrian' : 'car';
          maybe = !settled;
          break;
        }
      }
      if (first !== Infinity || !obstacles) continue;
      // What the depth image shows across the band at this point, except where a moving track is.
      // Samples at cell spacing from edge to edge, half a cell in, so the cells touched reach half ± cell/2.
      for (let w = -half + o.cell / 2; w <= half - o.cell / 2 + 1e-9; w += o.cell) {
        pt.x = fx - sn * w; pt.z = fz + c * w;
        if (!obstacles.blocked(pt.x, pt.z)) continue;
        if (this._onMovingTrack(pt.x, pt.z)) continue;
        first = s; when = t; cause = 'obstacle';
        out.x = pt.x; out.z = pt.z;
        break;
      }
    }

    if (first !== Infinity) {
      out.distance = first; out.cause = cause;
      out.ttc = v > 0.1 ? Math.min(when, first / v) : Infinity;
      // A person who only may step out (not settled) caps the speed so a firm stop still fits
      // (pedDecel), not a comfortable one: with `decel` the car crawled past every new sighting on
      // the pavement (5-minute drives on seeds 1 and 2026: 0.95 → 0.41 km and 1.09 → 0.76 km).
      const plan = maybe ? o.pedDecel : o.decel;
      out.cap = Math.sqrt(2 * plan * Math.max(0, first - o.stopGap));
      // Full braking when a comfortable stop no longer fits, or the conflict is close in time and
      // the car is not already slowing enough for it (a planned stop also has a short time to
      // collision near its end, at constant speed, which is not a reason to brake harder).
      out.need = this._needs(v, first - o.stopGap);
      if (out.need > o.hardDecel || (out.ttc < o.hardTtc && this._needs(v, first) > plan)) out.brake = true;
    }

    // A red head ahead (or amber with room to stop): stop at its line, beside which it stands.
    if (light && (light.cls === CLASS.red || light.cls === CLASS.yellow)) {
      const line = light.distance - this.front - o.lineGap;
      const room = (v * v) / (2 * o.decel);
      if (line > -0.5 && (light.cls === CLASS.red || line > room)) {
        const cap = Math.sqrt(2 * o.decel * Math.max(0, line));
        if (cap < out.cap) { out.cap = cap; out.cause = 'red'; out.distance = Math.max(0, line); out.need = this._needs(v, line); }
        if (this._needs(v, line) > o.hardDecel) out.brake = true;
      }
    }

    // A signalled junction whose head has not been seen green: stop at its line. No full braking
    // for it (the light is unknown, not known red); the cap and the guard's proportional brake do it.
    if (t !== null && this._unconfirmed(signal, signalHeads, tracks, pose, v, t)) {
      const line = signal - this.front - o.signalGap;
      const cap = Math.sqrt(2 * o.decel * Math.max(0, line));
      if (cap < out.cap) { out.cap = cap; out.cause = 'signal'; out.distance = Math.max(0, line); out.need = this._needs(v, line); }
    }
    return out;
  }

  /** Whether the signalled line `signal` m ahead must still be stopped at (no green seen for it). */
  _unconfirmed(signal, heads, tracks, pose, v, t) {
    const o = this.o, g = this._sig;
    const line = signal - this.front - o.signalGap;
    if (!Number.isFinite(signal) || line < -0.5) { g.active = false; return false; }
    const c = Math.cos(pose.heading), sn = Math.sin(pose.heading);
    const x = pose.x + c * signal, z = pose.z + sn * signal;
    if (!g.active || Math.hypot(x - g.x, z - g.z) > 10) { g.active = true; g.green = false; g.since = -1; g.gaveUp = false; }
    g.x = x; g.z = z;
    // This junction's head among the tracks: green frees the line; red, or amber while a
    // comfortable stop still fits, takes it back (red wins when both are tracked at once).
    let green = false, stop = false;
    for (const tr of tracks) {
      if (tr.cls < CLASS.red) continue;
      if (heads) { if (!this._ownHead(tr, heads)) continue; } else {
        const dx = tr.px - pose.x, dz = tr.pz - pose.z, fwd = dx * c + dz * sn, right = -dx * sn + dz * c;
        if (Math.abs(fwd - signal) > o.signalAlong || right < o.signalRight[0] || right > o.signalRight[1]) continue;
      }
      if (tr.cls === CLASS.green) green = true;
      else if (tr.cls === CLASS.red || line > (v * v) / (2 * o.decel)) stop = true;
    }
    if (stop) g.green = false; else if (green) g.green = true;
    if (g.green || g.gaveUp) return false;
    if (v < 0.3 && line < 1.5) {
      if (g.since < 0) g.since = t;
      if (t - g.since > o.signalGiveUp) { g.gaveUp = true; this.gaveUp++; return false; }
    } else g.since = -1;
    return true;
  }

  /** The light to act on: the one seen now, or a red one seen a moment ago (redMemory). */
  _remember(light, pose, v, t) {
    const o = this.o, r = this._red, c = Math.cos(pose.heading), s = Math.sin(pose.heading);
    if (light && light.cls === CLASS.green) { r.active = false; return light; }
    if (light && (light.cls === CLASS.red || light.cls === CLASS.yellow)) {
      r.active = true; r.x = pose.x + c * light.distance; r.z = pose.z + s * light.distance; r.t = t; r.cls = light.cls;
      return light;
    }
    if (!r.active) return light;
    const d = (r.x - pose.x) * c + (r.z - pose.z) * s, age = t - r.t;
    if (d < this.front - 0.5 || age > (v < 0.5 ? o.redHold : o.redMemory)) { r.active = false; return light; }
    this._light.cls = r.cls; this._light.distance = d;
    return this._light;
  }

  /** The nearest tracked head that is this lane's (see _ownHead), as {cls, distance}, or null. */
  _ownLight(heads, tracks, pose) {
    if (!heads) return null;
    const c = Math.cos(pose.heading), s = Math.sin(pose.heading), own = this._own;
    own.distance = Infinity;
    for (const tr of tracks) {
      if (tr.cls < CLASS.red || !this._ownHead(tr, heads)) continue;
      const fwd = (tr.px - pose.x) * c + (tr.pz - pose.z) * s;
      if (fwd > 0 && fwd < own.distance) { own.distance = fwd; own.cls = tr.cls; }
    }
    return own.distance < Infinity ? own : null;
  }

  /** Whether a tracked head lies nearest the first post of `heads` ([x, z, ...]), within signalMatch m. */
  _ownHead(tr, heads) {
    const d0 = Math.hypot(tr.px - heads[0], tr.pz - heads[1]);
    if (d0 > this.o.signalMatch) return false;
    for (let k = 2; k < heads.length; k += 2) if (Math.hypot(tr.px - heads[k], tr.pz - heads[k + 1]) < d0) return false;
    return true;
  }

  /** Forgets a remembered red light (the car was put somewhere else). */
  forget() { this._red.active = false; this._sig.active = false; }

  /**
   * The rear axle after s m of the last check's path, in the car's frame at the check: forward f,
   * right r (m) and heading change dh (rad, positive to the right). Also used to draw the band.
   */
  axle(s, out) {
    const k = this.out.curvature;
    if (Math.abs(k) < 1e-6) { out.f = s; out.r = 0; out.dh = 0; return out; }
    const arc = Math.min(s, this.o.maxTurn / Math.abs(k)), dh = k * arc, rest = s - arc;
    out.f = Math.sin(dh) / k + Math.cos(dh) * rest;
    out.r = (1 - Math.cos(dh)) / k + Math.sin(dh) * rest;
    out.dh = dh;
    return out;
  }

  /** Deceleration (m/s²) needed to stop from v within d metres; Infinity once d is used up. */
  _needs(v, d) { return v < 0.3 ? 0 : d > 0.05 ? (v * v) / (2 * d) : Infinity; }

  /** Whether the depth image shows an obstacle across the band between path distances s0 and s1. */
  _bandBlocked(pose, s0, s1, obstacles) {
    const o = this.o, half = this.half, ax = this._ax2;
    const ch = Math.cos(pose.heading), sh = Math.sin(pose.heading);
    for (let s = s0; s <= s1 + 1e-9; s += o.step) {
      this.axle(s, ax);
      const h = pose.heading + ax.dh, c = Math.cos(h), sn = Math.sin(h);
      const fx = pose.x + ch * ax.f - sh * ax.r + c * this.front, fz = pose.z + sh * ax.f + ch * ax.r + sn * this.front;
      for (let w = -half + o.cell / 2; w <= half - o.cell / 2 + 1e-9; w += o.cell) {
        if (obstacles.blocked(fx - sn * w, fz + c * w)) return true;
      }
    }
    return false;
  }

  /** Whether a track has been followed long enough for its velocity (pedSettle s); tracks from tests without times are. */
  _settled(tr) { return tr.first === undefined || tr.last - tr.first >= this.o.pedSettle; }

  _onMovingTrack(x, z) {
    for (const tr of this._moving) {
      if (Math.hypot(tr.vx || 0, tr.vz || 0) < this.o.moving) continue;
      const r = this.o.along[tr.cls] + 0.5;
      if ((tr.px - x) ** 2 + (tr.pz - z) ** 2 < r * r) return true;
    }
    return false;
  }

  /** The target speed under the cap (give it to the speed controller, then call apply). */
  limit(target) { return Math.min(target, this.out.cap); }

  /**
   * Overrides the controls after the speed controller: above the cap no throttle and at least the
   * braking the stop needs; full braking when out.brake is set.
   * @param {{throttle: number, brake: number}} ctl
   * @param {number} brakeDecel  deceleration at full brake (vehicle.js VEHICLE.brakeDecel)
   * @returns {boolean} whether the layer changed anything (an intervention)
   */
  apply(ctl, speed, brakeDecel) {
    const out = this.out;
    if (out.brake) { ctl.throttle = 0; ctl.brake = 1; return true; }
    if (speed > out.cap + 0.3) {
      ctl.throttle = 0;
      ctl.brake = Math.max(ctl.brake, Math.min(1, out.need / brakeDecel));
      return true;
    }
    return false;
  }

  /**
   * The guardian under a person's controls (M6.1, #104): there is no speed controller to give a
   * capped target to, and the keys are all or nothing, so the cap is enforced on the controls
   * themselves. Near the cap the throttle is cut (a held key would otherwise push the car over it
   * every step and the brake would pull it back), above it the car is braked as hard as the stop
   * needs, and fully when out.brake is set. Standing with the cap at 0 (a car 2 m ahead, a red
   * line reached) the brake is held, so a held throttle key cannot creep the car on. The person
   * can always go slower or steer away: steering moves the band, and with it the cap.
   * Driving forward only; the band is swept ahead of the car (reversing: M6.7).
   * @param {{throttle: number, brake: number}} ctl  the person's controls, changed in place
   * @returns {boolean} whether the guardian changed anything (an intervention)
   */
  /**
   * The speed limiter under a person (intelligent speed assistance; M6.2): the posted limit where
   * the car is comes from the sat-nav's map (CLAUDE.md rule 1). Not an intervention: a car that
   * cannot be driven faster than the limit is how the guardian keeps its stops possible.
   * @returns {boolean} whether it cut the throttle
   */
  limitSpeed(ctl, speed, limit) {
    if (!(limit > 0) || speed < limit - this.o.throttleCut / 5) return false;
    ctl.throttle = 0;
    if (speed > limit + this.o.overBrake) ctl.brake = Math.max(ctl.brake, this.o.limitBrake);
    return true;
  }

    guard(ctl, speed, brakeDecel) {
    const out = this.out, o = this.o;
    if (out.brake) {
      const acted = ctl.throttle > 0 || ctl.brake < 1;
      ctl.throttle = 0; ctl.brake = 1;
      return acted;
    }
    if (out.cap === Infinity) return false;
    let acted = false;
    if (speed > out.cap - o.throttleCut && ctl.throttle > 0) { ctl.throttle = 0; acted = true; }
    if (speed > out.cap) {
      const b = Math.min(1, out.need / brakeDecel);
      if (b > ctl.brake) { ctl.brake = b; acted = true; }
    } else if (out.cap < o.holdBelow && speed < o.holdBelow) {
      ctl.brake = Math.max(ctl.brake, o.hold);       // holding a stop is not a new intervention
    }
    return acted;
  }
}

/**
 * Reversing (M6.7): the same layer, swept backwards. The car seen from behind is a car facing the
 * other way whose "front" bumper is the rear one: rear axle to rear bumper is the overhang.
 */
export function reversedCar(car) {
  // (Used with REVERSE's options: parking needs the car closer than the 2 m kept driving forward.)
  return { length: car.length, width: car.width, wheelbase: car.wheelbase, rearOverhang: car.length - car.rearOverhang };
}

/**
 * The pose, speed and steering a car reversing at (pose, speed < 0, steer) has when looked at
 * facing backwards: heading turned half a circle, speed positive, and the steering mirrored (with
 * the wheels turned right, a car rolling back turns the other way round: heading' rate =
 * v·tan(δ)/L with v < 0 is −|v|·tan(δ)/L). Writes into `out`.
 */
export function backwards(pose, speed, steer, out) {
  out.x = pose.x; out.z = pose.z;
  out.heading = pose.heading + Math.PI;
  out.speed = -speed;
  out.steer = -steer;
  return out;
}

/** The layer's options in reverse: walking pace, so it stops 0.6 m short instead of 2 m. */
export const REVERSE = Object.freeze({ ...SAFETY, stopGap: 0.6 });
