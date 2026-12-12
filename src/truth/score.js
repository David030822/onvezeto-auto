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
