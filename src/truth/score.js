// Scoring perception against ground truth (M4.5). Ported from the drone's LandmarkMap.score
// (reference/felderito-dron/src/detector.js): every candidate pair within a tolerance, matched
// closest first and one-to-one, so one object can confirm at most one track and the other way
// round. Training and scoring only (CLAUDE.md rule 1).

/**
 * One-to-one matching of predictions to true objects.
 * @param {{cls: number, x: number, z: number}[]} predicted
 * @param {{cls: number, x: number, z: number}[]} truth
 * @param {{tolerance?: number, same?: (a: number, b: number) => boolean}} [options]
 * @returns {{pairs: {p: number, o: number, d: number}[], predicted: boolean[], truth: boolean[]}}
 *   pairs by index; predicted[i] / truth[j] say whether each one was matched
 */
export function matchOneToOne(predicted, truth, { tolerance = 3, same = (a, b) => a === b } = {}) {
  const cand = [];
  predicted.forEach((m, pi) => {
    truth.forEach((o, oi) => {
      if (!same(m.cls, o.cls)) return;
      const d = Math.hypot(o.x - m.x, o.z - m.z);
      if (d < tolerance) cand.push({ p: pi, o: oi, d });
    });
  });
  cand.sort((a, b) => a.d - b.d);                   // closest pairs are matched first, one-to-one
  const usedP = predicted.map(() => false), usedO = truth.map(() => false);
  const pairs = [];
  for (const c of cand) {
    if (usedP[c.p] || usedO[c.o]) continue;
    usedP[c.p] = true; usedO[c.o] = true;
    pairs.push(c);
  }
  return { pairs, predicted: usedP, truth: usedO };
}

/**
 * Precision and recall per class: true positives, false positives (predictions nobody matched)
 * and false negatives (true objects nobody matched).
 * @returns {{[cls: number]: {tp: number, fp: number, fn: number, precision: number|null, recall: number|null}}}
 */
export function score(predicted, truth, options) {
  const m = matchOneToOne(predicted, truth, options);
  const out = {};
  const row = (c) => out[c] || (out[c] = { tp: 0, fp: 0, fn: 0, precision: null, recall: null });
  predicted.forEach((p, i) => { if (m.predicted[i]) row(p.cls).tp++; else row(p.cls).fp++; });
  truth.forEach((o, j) => { if (!m.truth[j]) row(o.cls).fn++; });
  for (const r of Object.values(out)) {
    r.precision = r.tp + r.fp ? r.tp / (r.tp + r.fp) : null;
    r.recall = r.tp + r.fn ? r.tp / (r.tp + r.fn) : null;
  }
  return out;
}

// ---------------------------------------------------------------------------
// The M4 exit run (#77): perception scored frame by frame against the simulator.
// ---------------------------------------------------------------------------
export const BANDS = Object.freeze([[0, 15], [15, 30], [30, 50]]);
const LIGHT = 3;
const isLight = (c) => c >= LIGHT;

/** How far a detection may be from the true object's centre: it lands on the near surface. */
export function tolerance(cls, d) {
  return (cls === 1 ? 2.8 : cls === 2 ? 1.5 : 2) + 0.05 * d;
}

/**
 * Accumulates per-class recall and precision in distance bands, and light-state accuracy, over
 * many frames. Truth objects are the visible ones (visibleObjects) with their horizontal distance
 * from the camera; predictions are detections (wx, wz) or tracks (px, pz).
 */
export class PerceptionScore {
  constructor(classes) {
    this.classes = classes;
    const row = () => BANDS.map(() => ({ tp: 0, fn: 0, fp: 0 }));
    this.det = classes.map(row);            // per class, per band: detections of one frame
    this.trk = classes.map(row);            // the same for confirmed tracks
    this.lights = BANDS.map(() => ({ right: 0, wrongState: 0, missed: 0 }));
    this.frames = 0;
    this.ticks = 0;
  }

  static band(d) { for (let b = 0; b < BANDS.length; b++) if (d >= BANDS[b][0] && d < BANDS[b][1]) return b; return -1; }

  /**
   * One camera frame. truth: [{cls, x, z, d}] visible objects, d = distance from the camera;
   * hits: [{cls, wx, wz, dist}]. Lights match across states (a wrong state is a miss here, and
   * is counted separately by addLightTick).
   */
  addFrame(truth, hits, eye) {
    this.frames++;
    this._add(this.det, truth, hits.map((h) => ({ cls: h.cls, x: h.wx, z: h.wz, d: Math.hypot(h.wx - eye.x, h.wz - eye.z) })));
  }

  /** Confirmed tracks (predicted to now) against everything visible to either camera now. */
  addTracks(truth, tracks, eye) {
    this._add(this.trk, truth, tracks.map((t) => ({ cls: t.cls, x: t.px, z: t.pz, d: Math.hypot(t.px - eye.x, t.pz - eye.z) })));
  }

  _add(table, truth, pred) {
    const used = new Uint8Array(pred.length);
    // Nearest pairs first, one-to-one, same class (light states count as the same class here
    // only when they agree: a red seen as green is not recalled).
    const cand = [];
    truth.forEach((o, oi) => pred.forEach((p, pi) => {
      if (p.cls !== o.cls) return;
      const dd = Math.hypot(p.x - o.x, p.z - o.z);
      if (dd < tolerance(o.cls, o.d)) cand.push({ oi, pi, dd });
    }));
    cand.sort((a, b) => a.dd - b.dd);
    const hitO = new Uint8Array(truth.length);
    for (const c of cand) {
      if (hitO[c.oi] || used[c.pi]) continue;
      hitO[c.oi] = 1; used[c.pi] = 1;
    }
    truth.forEach((o, oi) => {
      const b = PerceptionScore.band(o.d);
      if (b >= 0 && o.cls > 0) table[o.cls][b][hitO[oi] ? 'tp' : 'fn']++;
    });
    pred.forEach((p, pi) => {
      const b = PerceptionScore.band(p.d);
      if (b >= 0 && !used[pi] && p.cls > 0) table[p.cls][b].fp++;
    });
  }

  /**
   * One time step for the lights: every signal head facing the car's cameras (truth: cls is its
   * state) is right if any prediction of a light near it shows that state, a wrong state if the
   * nearest one shows another, and missed if there is none.
   */
  addLightTick(heads, preds) {
    this.ticks++;
    for (const o of heads) {
      const b = PerceptionScore.band(o.d);
      if (b < 0) continue;
      let best = null, bd = tolerance(o.cls, o.d);
      for (const p of preds) {
        if (!isLight(p.cls)) continue;
        const dd = Math.hypot(p.x - o.x, p.z - o.z);
        if (p.cls === o.cls && dd < tolerance(o.cls, o.d)) { best = p; break; }
        if (dd < bd) { best = p; bd = dd; }
      }
      const r = this.lights[b];
      if (!best) r.missed++;
      else if (best.cls === o.cls) r.right++;
      else r.wrongState++;
    }
  }

  /** Plain numbers: recall and precision (%) per class and band, and the light table. */
  report() {
    const pct = (a, b) => (b ? Math.round((1000 * a) / b) / 10 : null);
    const table = (t) => this.classes.map((name, c) => ({
      cls: name,
      bands: t[c].map((r, b) => ({ band: BANDS[b].join('–'), truth: r.tp + r.fn, recall: pct(r.tp, r.tp + r.fn), precision: pct(r.tp, r.tp + r.fp), tp: r.tp, fn: r.fn, fp: r.fp })),
    })).slice(1);
    const within = (t, c) => {                                 // the exit criterion: 0–30 m together
      const a = t[c][0], b = t[c][1];
      return pct(a.tp + b.tp, a.tp + a.fn + b.tp + b.fn);
    };
    const l = this.lights;
    const l30 = { right: l[0].right + l[1].right, all: l[0].right + l[0].wrongState + l[0].missed + l[1].right + l[1].wrongState + l[1].missed };
    return {
      frames: this.frames, ticks: this.ticks,
      detections: table(this.det), tracks: table(this.trk),
      lights: l.map((r, b) => ({ band: BANDS[b].join('–'), ...r, accuracy: pct(r.right, r.right + r.wrongState + r.missed) })),
      exit: {
        carRecall30: within(this.det, 1), pedestrianRecall30: within(this.det, 2),
        carRecall30Tracks: within(this.trk, 1), pedestrianRecall30Tracks: within(this.trk, 2),
        lightRight30: pct(l30.right, l30.all), lightTicks30: l30.all,
      },
    };
  }
}
