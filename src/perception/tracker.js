// Tracker (M4.5): repeated detections become objects with a position and a velocity in the world
// frame. Ported from the drone's LandmarkMap (reference/felderito-dron/src/detector.js, add and
// confirmed): the same association by class and distance, and the same rule that an object is
// believed only after three hits. Added for the city: things move, so each track predicts where
// it should be now from its velocity (constant-velocity model) before it is matched, and tracks
// that stop being seen are dropped.
//
// The velocity is the least-squares slope of the track's detections over the last second (at most
// HISTORY of them), and the position the fitted line at the latest one: a fixed-lag smoother, which
// on a straight-line motion is as good as a Kalman filter and much simpler to get right. Input is
// only detections and their capture time; no ground truth.
//
// Course link: the predict step is dead reckoning, x(t + dt) = x(t) + v·dt, the same integration
// the car's own bicycle model does each step.

export const TRACKER = Object.freeze({
  gate: 2.5,             // m: largest distance between a prediction and its detection
  newGateSpeed: 20,      // m/s: a track with no velocity yet may have moved this fast
  window: 1.0,           // s of detections the velocity is fitted over
  confirmHits: 3,        // as in the drone
  maxAge: 1.0,           // s without a detection before a confirmed track is dropped
  tentativeAge: 0.5,     // s for a track that was never confirmed
});

/** Light states are one object whose class changes: red, yellow and green associate together. */
const HISTORY = 12;      // detections kept per track (10 Hz for a second, plus slack)

/** Light states are one object whose class changes: red, yellow and green associate together. */
export function sameKind(a, b) { return a === b || (a >= 3 && b >= 3); }

export class Tracker {
  constructor(options = {}) {
    this.o = { ...TRACKER, ...options };
    this.tracks = [];
    this.nextId = 1;
    this._pairs = [];
    this._order = [];
  }

  /**
   * Adds one camera frame's detections, taken at time t (s).
   * @param {{cls: number, wx: number, wz: number}[]} hits
   */
  update(hits, t) {
    const o = this.o, tracks = this.tracks, pairs = this._pairs, order = this._order;
    pairs.length = 0; order.length = 0;
    // Every plausible (track, detection) pair; matched nearest first, each side at most once.
    for (let ti = 0; ti < tracks.length; ti++) {
      const tr = tracks[ti];
      const dt = Math.max(0, t - tr.last);
      const px = tr.x + tr.vx * dt, pz = tr.z + tr.vz * dt;
      // A track with a velocity is predicted; one without may have moved anywhere a car could.
      const gate = tr.hits >= 2 ? o.gate * (1 + dt) : o.gate + o.newGateSpeed * dt;
      for (let hi = 0; hi < hits.length; hi++) {
        const h = hits[hi];
        if (!sameKind(tr.cls, h.cls)) continue;
        const d = Math.hypot(h.wx - px, h.wz - pz);
        if (d < gate) { order.push(pairs.length); pairs.push(d, ti, hi); }
      }
    }
    order.sort((a, b) => pairs[a] - pairs[b]);
    const usedT = new Uint8Array(tracks.length), usedH = new Uint8Array(hits.length);
    for (const k of order) {
      const ti = pairs[k + 1], hi = pairs[k + 2];
      if (usedT[ti] || usedH[hi]) continue;
      usedT[ti] = 1; usedH[hi] = 1;
      this._correct(tracks[ti], hits[hi], t);
    }
    for (let hi = 0; hi < hits.length; hi++) {
      if (usedH[hi]) continue;
      const h = hits[hi];
      const tr = { id: this.nextId++, cls: h.cls, x: h.wx, z: h.wz, vx: 0, vz: 0, hits: 1, first: t, last: t, px: h.wx, pz: h.wz,
        ht: new Float64Array(HISTORY), hx: new Float64Array(HISTORY), hz: new Float64Array(HISTORY), n: 0, head: 0 };
      this._remember(tr, h.wx, h.wz, t);
      tracks.push(tr);
    }
    this.prune(t);
  }

  _remember(tr, x, z, t) {
    tr.ht[tr.head] = t; tr.hx[tr.head] = x; tr.hz[tr.head] = z;
    tr.head = (tr.head + 1) % HISTORY;
    if (tr.n < HISTORY) tr.n++;
  }

  _correct(tr, h, t) {
    if (t <= tr.last) {                              // the other camera at the same instant: average
      const i = (tr.head + HISTORY - 1) % HISTORY;
      tr.hx[i] = (tr.hx[i] + h.wx) / 2; tr.hz[i] = (tr.hz[i] + h.wz) / 2;
    } else this._remember(tr, h.wx, h.wz, t);
    tr.last = Math.max(tr.last, t);
    // Least-squares line through the detections of the last `window` seconds.
    let n = 0, st = 0, sx = 0, sz = 0;
    for (let k = 0; k < tr.n; k++) {
      if (tr.last - tr.ht[k] > this.o.window) continue;
      n++; st += tr.ht[k]; sx += tr.hx[k]; sz += tr.hz[k];
    }
    const mt = st / n, mx = sx / n, mz = sz / n;
    let stt = 0, stx = 0, stz = 0;
    for (let k = 0; k < tr.n; k++) {
      if (tr.last - tr.ht[k] > this.o.window) continue;
      const dt = tr.ht[k] - mt;
      stt += dt * dt; stx += dt * (tr.hx[k] - mx); stz += dt * (tr.hz[k] - mz);
    }
    if (stt > 1e-9) { tr.vx = stx / stt; tr.vz = stz / stt; } else { tr.vx = 0; tr.vz = 0; }
    tr.x = mx + tr.vx * (tr.last - mt); tr.z = mz + tr.vz * (tr.last - mt);
    tr.hits++;
    tr.cls = h.cls;                                  // a light keeps its latest state
  }

  /** Drops tracks not seen for too long. */
  prune(t) {
    const o = this.o;
    let w = 0;
    for (const tr of this.tracks) {
      const age = t - tr.last;
      const keep = tr.hits >= o.confirmHits ? age <= o.maxAge : age <= o.tentativeAge;
      if (keep) this.tracks[w++] = tr;
    }
    this.tracks.length = w;
  }

  /**
   * For the safety layer (M7): the confirmed tracks (as confirmed(t)) and, of class `cls`, the
   * tracks seen at least `minHits` times that are not confirmed yet. A person at the kerb 20–30 m
   * ahead is detected now and then, and three hits came only once they were in the lane: the
   * safety layer takes such a track as able to walk anywhere near (SAFETY.pedWalk).
   */
  forSafety(t, cls, minHits, out = []) {
    this.confirmed(t, out);
    for (const tr of this.tracks) {
      if (tr.hits >= this.o.confirmHits || tr.hits < minHits || tr.cls !== cls) continue;
      tr.px = tr.x; tr.pz = tr.z;                    // where it was seen: its velocity is not known yet
      out.push(tr);
    }
    return out;
  }

  /**
   * Tracks seen at least confirmHits times. With t, each one's px/pz is its position predicted
   * to that time; otherwise its last estimate.
   */
  confirmed(t = null, out = []) {
    out.length = 0;
    for (const tr of this.tracks) {
      if (tr.hits < this.o.confirmHits) continue;
      const dt = t === null ? 0 : t - tr.last;
      tr.px = tr.x + tr.vx * dt; tr.pz = tr.z + tr.vz * dt;
      out.push(tr);
    }
    return out;
  }
}
