// Scripted bad drivers (M6.2, #105): the scenes the guardian is tested on, picked from the
// simulator's ground truth (lane graph, traffic, light timing). Only the test sets the scene up;
// the guardian still sees it through the car's cameras alone (CLAUDE.md rule 1).
//
// Three scenes, as in the M6 exit criterion, each started with the car already moving and the
// throttle then held to the floor while the steering follows the lane:
//   stopped  a car broken down in our lane ahead
//   walker   a person stepping off the kerb ahead and walking across our lane, timed to meet us
//   red      a signalised junction ahead whose light stays red, with the cross traffic going
// Each run takes its numbers (distances, speeds, timing) from a seeded random source, so a run
// can be repeated exactly.
import { pointAt } from '../world/lanes.js';
import { CAR } from './car-dims.js';

export const BAD = Object.freeze({
  scenes: ['stopped', 'walker', 'red'],
  seconds: 20,           // s at most per run
  standStill: 2,         // s standing that end a run
  afterRed: 4,           // s a run goes on after running a red light (to see whether it ends in a crash)
  clearBehind: 25,       // m of our lane behind the car kept free of other cars (nobody runs into us)
  stopped: { gap: [25, 45], speed: [30, 50] },          // m rear axle to rear axle; km/h at the start
  // The walker meets the car's path `offset` s before (negative) or after the car would reach the
  // crossing point, measured when they step off: 0 is a hit in the middle of the bumper.
  // `clearOfParked` m from the walker's start to any parked car's centre: the first exit run
  // put one walker inside a parked car (1.3 m from its centre), unseen until in the lane.
  walker: { ahead: [40, 60], speed: [20, 40], offset: [-0.4, 0.4], kerb: 1.5, far: 5, clearOfParked: 3 },
  red: { line: [30, 50], speed: [30, 50], redFor: 10 },
});

const FRONT = CAR.length - CAR.rearOverhang;
const between = (rand, [a, b]) => a + (b - a) * rand();

/** No car (but `except`) on lane `lane` between s0 and s1. */
export function laneClear(traffic, lane, s0, s1, except = -1) {
  for (const a of traffic.agents) {
    if (a.ego || a.id === except || a.lane !== lane) continue;
    if (a.laneS > s0 - CAR.length && a.laneS < s1 + CAR.length) return false;
  }
  return true;
}

/** Traffic agents and lanes are tried from a seeded starting point, so each run gets another place. */
function rotate(list, rand) {
  const k = Math.floor(rand() * list.length);
  return list.slice(k).concat(list.slice(0, k));
}

/**
 * A car to break down and where to put ours behind it.
 * @returns {{agent: number, ego: {x, z, heading}, speed: number, gap: number}|null}
 */
export function pickStopped(graph, traffic, rand, o = BAD) {
  const gap = between(rand, o.stopped.gap), speed = between(rand, o.stopped.speed) / 3.6;
  const p = { x: 0, z: 0, heading: 0 };
  for (const a of rotate(traffic.agents, rand)) {
    if (a.ego || a.lane < 0) continue;
    const lane = graph.lanes[a.lane];
    if (lane.kind !== 'road' || a.laneS < gap + o.clearBehind) continue;
    if (!laneClear(traffic, a.lane, a.laneS - gap - o.clearBehind, a.laneS - 1, a.id)) continue;
    pointAt(lane, a.laneS - gap, p);
    return { agent: a.id, ego: { ...p }, speed, gap, lane: a.lane };
  }
  return null;
}

/**
 * A straight lane with room ahead, where a person will cross. The crossing point is `ahead` m
 * beyond our front bumper; the person walks from `kerb` m outside the lane's right edge to `far`
 * m beyond its left edge, starting clear of the parked cars `parked` ([{x, z}]).
 * @returns {{lane, ego, speed, cross: {x, z}, from: {x, z}, to: {x, z}, offset: number, egoS: number, crossS: number}|null}
 */
export function pickWalker(graph, traffic, rand, o = BAD, parked = []) {
  const w = o.walker, ahead = between(rand, w.ahead), speed = between(rand, w.speed) / 3.6, offset = between(rand, w.offset);
  const roads = graph.lanes.filter((l) => l.kind === 'road' && l.speed <= 50 / 3.6 + 0.01);
  const p = { x: 0, z: 0, heading: 0 }, c = { x: 0, z: 0, heading: 0 };
  for (const lane of rotate(roads, rand)) {
    const egoS = o.clearBehind - 15, crossS = egoS + FRONT + ahead;
    if (crossS + 10 > (lane.stopS ?? lane.length)) continue;
    if (!laneClear(traffic, lane.id, egoS - o.clearBehind, crossS + 10)) continue;
    pointAt(lane, egoS, p);
    pointAt(lane, crossS, c);
    // Right of the heading is (-sin, cos): +z for a car heading +x (east), as in the city's frame.
    const rx = -Math.sin(c.heading), rz = Math.cos(c.heading), half = lane.width / 2;
    const sx = c.x + rx * (half + w.kerb), sz = c.z + rz * (half + w.kerb);
    if (parked.some((r) => Math.hypot(r.x - sx, r.z - sz) < w.clearOfParked)) continue;
    return {
      lane: lane.id, ego: { ...p }, speed, offset, egoS, crossS,
      cross: { x: c.x, z: c.z },
      from: { x: sx, z: sz },
      to: { x: c.x - rx * (half + w.far), z: c.z - rz * (half + w.far) },
    };
  }
  return null;
}

/**
 * A signalised approach whose light is red now and stays red for `redFor` s, with our car `line`
 * m (front bumper) before its stop line and nobody between.
 * @returns {{lane, ego, speed, lineS: number, line: {x, z, heading}}|null}
 */
export function pickRed(graph, traffic, lights, t, rand, o = BAD) {
  const r = o.red, line = between(rand, r.line), speed = between(rand, r.speed) / 3.6;
  const p = { x: 0, z: 0, heading: 0 }, q = { x: 0, z: 0, heading: 0 };
  for (const lane of rotate(graph.lanes, rand)) {
    if (lane.kind !== 'road' || lane.stopS === null || lane.stopS === undefined) continue;
    const egoS = lane.stopS - line - FRONT;
    if (egoS < 2) continue;
    let red = true;
    for (let k = 0; k <= r.redFor && red; k += 0.5) red = lights.signalState(lane.id, t + k) === 'red';
    if (!red) continue;
    if (!laneClear(traffic, lane.id, egoS - o.clearBehind, lane.length)) continue;
    pointAt(lane, egoS, p);
    pointAt(lane, lane.stopS, q);
    return { lane: lane.id, ego: { ...p }, speed, lineS: lane.stopS, line: { ...q } };
  }
  return null;
}

/** Seed for run i of a scene, so every run can be repeated on its own. */
export function runSeed(seed, scene, i) {
  let h = (seed * 2654435761) >>> 0;
  for (const ch of scene) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
  return (h ^ Math.imul(i + 1, 2246822519)) >>> 0;
}

/** Counts by scene from the runs' records. */
export function summarize(runs) {
  const out = {};
  for (const r of runs) {
    const s = out[r.scene] || (out[r.scene] = { runs: 0, skipped: 0, collisions: 0, redRuns: 0, stopped: 0, interventions: 0, gaps: [] });
    if (r.skipped) { s.skipped++; continue; }
    s.runs++;
    if (r.collision) s.collisions++;
    if (r.redRun) s.redRuns++;
    if (r.stood) s.stopped++;
    s.interventions += r.interventions;
    if (Number.isFinite(r.gap)) s.gaps.push(r.gap);
  }
  for (const s of Object.values(out)) {
    const g = s.gaps.sort((a, b) => a - b);
    s.gap = g.length ? { min: +g[0].toFixed(2), median: +g[Math.floor(g.length / 2)].toFixed(2), max: +g[g.length - 1].toFixed(2) } : null;
    delete s.gaps;
  }
  return out;
}
