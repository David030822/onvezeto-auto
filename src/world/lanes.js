// Lane graph: lane centre-lines along every street and connectors through every junction.
//
// Ground truth (CLAUDE.md rule 1). The simulator, the expert driver, training labels and scoring
// may use it; perception, the driving network and the safety layer never do. Navigation reads only
// the next turn from it, like a sat-nav.
//
// Traffic keeps right. A lane is a polyline of [x, z] points with its cumulative lengths; road lanes
// are straight, connectors are cubic Bézier curves sampled into polylines. Both are "lanes" in the
// graph, so a route is simply a list of lane ids, each followed by one of its `next`.
import { DIMS } from './city.js';

/** The highest posted limit (the ring road, city.js LIMITS), m/s. Each lane has its own `speed`. */
export const SPEED_LIMIT = 70 / 3.6;
/** Stop line distance before the end of a lane that enters a junction. The zebra lies between. */
export const STOP_BACK = 5;
const CURVE_STEPS = 16;                       // a quarter turn in steps of about 6°
const KAPPA = 0.5523;                         // Bézier handle length for a quarter circle

const DIR = { n: [0, -1], e: [1, 0], s: [0, 1], w: [-1, 0] };
const OPPOSITE = { n: 's', s: 'n', e: 'w', w: 'e' };
const STEP = { n: [0, -1], e: [1, 0], s: [0, 1], w: [-1, 0] };

/**
 * Builds the lane graph for a city from generateCity().
 * @returns {{ lanes: Lane[], byNode: Map<number, number[]> }} where Lane is
 *   { id, kind: 'road'|'connector', points: [x, z][], cum: number[], length, heading0, heading1,
 *     from, to (node ids), node (connectors), turn: 'left'|'straight'|'right' (connectors),
 *     street, index (0 = next to the centre line), width, speed, stopS (or null), signal,
 *     next: id[], prev: id[], left, right (same-direction neighbour or -1) }
 */
export function buildLaneGraph(city) {
  const { nodes, streets } = city;
  const n = city.xs.length - 1;
  const nodeAt = (i, j) => nodes[j * (n + 1) + i];
  const lanes = [];

  // How far from the node centre a lane stops along an arm: the junction box plus the kerb
  // radius, or 0 where the street just carries on through (no junction there).
  const reach = (node, arm) => {
    if (!(node.hx > 0 && node.hz > 0)) return 0;
    return (arm === 'e' || arm === 'w' ? node.hx : node.hz) + DIMS.corner;
  };
  const streetOf = (node, arm) => (arm === 'e' || arm === 'w')
    ? streets.find((s) => s.axis === 'x' && s.pos === node.z)
    : streets.find((s) => s.axis === 'z' && s.pos === node.x);

  // ---- road lanes ---------------------------------------------------------------------------
  // roadLanes.get(`${from}>${to}`) = lane ids from node `from` towards neighbour `to`, by index.
  const roadLanes = new Map();
  for (const a of nodes) {
    for (const arm of ['n', 'e', 's', 'w']) {
      if (!a.arms[arm]) continue;
      const b = nodeAt(a.i + STEP[arm][0], a.j + STEP[arm][1]);
      const st = streetOf(a, arm);
      const [dx, dz] = DIR[arm];
      const rx = -dz, rz = dx;                 // right-hand side of the direction of travel
      const ra = reach(a, arm), rb = reach(b, OPPOSITE[arm]);
      const ids = [];
      for (let k = 0; k < st.lanes; k++) {
        const off = (k + 0.5) * DIMS.lane;
        const p0 = [a.x + dx * ra + rx * off, a.z + dz * ra + rz * off];
        const p1 = [b.x - dx * rb + rx * off, b.z - dz * rb + rz * off];
        const lane = makeLane(lanes.length, 'road', [p0, p1]);
        Object.assign(lane, {
          from: a.id, to: b.id, street: st.id, index: k, arm,
          signal: b.signal,
          speed: st.limit / 3.6,                 // m/s, the street's posted limit
          // Stop line only where the lane enters a junction with a choice (not at a ring corner).
          stopS: b.armCount >= 3 ? lane.length - STOP_BACK : null,
        });
        lanes.push(lane);
        ids.push(lane.id);
      }
      for (let k = 0; k < ids.length; k++) {
        lanes[ids[k]].left = k > 0 ? ids[k - 1] : -1;
        lanes[ids[k]].right = k < ids.length - 1 ? ids[k + 1] : -1;
      }
      roadLanes.set(`${a.id}>${b.id}`, ids);
    }
  }

  // ---- connectors ---------------------------------------------------------------------------
  const byNode = new Map();
  const link = (p, q) => { lanes[p].next.push(q); lanes[q].prev.push(p); };
  for (const node of nodes) {
    const ids = [];
    byNode.set(node.id, ids);
    for (const inArm of ['n', 'e', 's', 'w']) {
      if (!node.arms[inArm]) continue;
      // Traffic arriving from arm inArm comes from that neighbour towards this node.
      const from = nodeAt(node.i + STEP[inArm][0], node.j + STEP[inArm][1]);
      const incoming = roadLanes.get(`${from.id}>${node.id}`);
      for (const outArm of ['n', 'e', 's', 'w']) {
        if (outArm === inArm || !node.arms[outArm]) continue;     // no U-turns
        const to = nodeAt(node.i + STEP[outArm][0], node.j + STEP[outArm][1]);
        const outgoing = roadLanes.get(`${node.id}>${to.id}`);
        const turn = turnOf(OPPOSITE[inArm], outArm);
        // Lane use: right turns from and to the rightmost lane, left turns from and to the lane
        // next to the centre line, straight on lane by lane.
        const pairs = turn === 'straight' ? incoming.map((id, k) => [id, outgoing[Math.min(k, outgoing.length - 1)]])
          : turn === 'right' ? [[incoming[incoming.length - 1], outgoing[outgoing.length - 1]]]
            : [[incoming[0], outgoing[0]]];
        for (const [p, q] of pairs) {
          const a = lanes[p], b = lanes[q];
          const end = a.points[a.points.length - 1], start = b.points[0];
          if (Math.hypot(end[0] - start[0], end[1] - start[1]) < 1e-9) { link(p, q); continue; }  // street goes on through
          const c = makeLane(lanes.length, 'connector', curve(end, a.heading1, start, b.heading0, turn));
          // A sampled curve's first and last chords are a few degrees off its tangents; the
          // stored headings are the exact tangents, which equal the headings of the road lanes.
          c.heading0 = a.heading1; c.heading1 = b.heading0;
          Object.assign(c, { from: from.id, to: to.id, node: node.id, turn, street: -1, index: -1,
            signal: node.signal, stopS: null, left: -1, right: -1,
            speed: Math.min(a.speed, b.speed) });        // through a junction: the lower of the two
          lanes.push(c);
          ids.push(c.id);
          link(p, c.id); link(c.id, q);
        }
      }
    }
  }
  return { lanes, byNode };
}

function makeLane(id, kind, points) {
  const cum = [0];
  for (let i = 1; i < points.length; i++) {
    cum.push(cum[i - 1] + Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]));
  }
  const h = (a, b) => Math.atan2(b[1] - a[1], b[0] - a[0]);
  return {
    id, kind, points, cum, length: cum[cum.length - 1],
    heading0: h(points[0], points[1]), heading1: h(points[points.length - 2], points[points.length - 1]),
    width: DIMS.lane, speed: SPEED_LIMIT, next: [], prev: [],
  };
}

// Heading as atan2(dz, dx): east 0, south +π/2 (z points south). A right turn while heading
// north (dz < 0) ends heading east, which is +90° in this convention.
function turnOf(travel, outArm) {
  if (outArm === travel) return 'straight';
  const [ax, az] = DIR[travel], [bx, bz] = DIR[outArm];
  return ax * bz - az * bx > 0 ? 'right' : 'left';
}

/**
 * Cubic Bézier from p0 (heading h0) to p3 (heading h1). For a turn the two straight lines meet at
 * a corner point; handles of KAPPA × the distance to it make a quarter circle when the distances
 * are equal, which they are for every turn in this grid (see the 7.75 m note in city.js).
 */
function curve(p0, h0, p3, h1, turn) {
  if (turn === 'straight') return [p0, p3];
  const d0 = [Math.cos(h0), Math.sin(h0)], d1 = [Math.cos(h1), Math.sin(h1)];
  // Corner where the incoming and outgoing lines cross: p0 + d0 * t0 = p3 - d1 * t1, that is
  // d0 * t0 + d1 * t1 = p3 - p0, solved by Cramer's rule.
  const det = d0[0] * d1[1] - d0[1] * d1[0];
  const rx = p3[0] - p0[0], rz = p3[1] - p0[1];
  const t0 = (rx * d1[1] - rz * d1[0]) / det;
  const t1 = (d0[0] * rz - d0[1] * rx) / det;
  const c1 = [p0[0] + d0[0] * KAPPA * t0, p0[1] + d0[1] * KAPPA * t0];
  const c2 = [p3[0] - d1[0] * KAPPA * t1, p3[1] - d1[1] * KAPPA * t1];
  const pts = [];
  for (let k = 0; k <= CURVE_STEPS; k++) {
    const t = k / CURVE_STEPS, u = 1 - t;
    const w0 = u * u * u, w1 = 3 * u * u * t, w2 = 3 * u * t * t, w3 = t * t * t;
    pts.push([w0 * p0[0] + w1 * c1[0] + w2 * c2[0] + w3 * p3[0], w0 * p0[1] + w1 * c1[1] + w2 * c2[1] + w3 * p3[1]]);
  }
  return pts;
}

/**
 * Position and heading at distance s along a lane, written into `out` ({ x, z, heading }) so the
 * frame loop allocates nothing. s is clamped to the lane.
 */
export function pointAt(lane, s, out = { x: 0, z: 0, heading: 0 }) {
  const { points, cum } = lane;
  const t = Math.max(0, Math.min(lane.length, s));
  let i = 1;
  while (i < cum.length - 1 && cum[i] < t) i++;
  const a = points[i - 1], b = points[i];
  const seg = cum[i] - cum[i - 1];
  const f = seg > 0 ? (t - cum[i - 1]) / seg : 0;
  out.x = a[0] + (b[0] - a[0]) * f;
  out.z = a[1] + (b[1] - a[1]) * f;
  out.heading = Math.atan2(b[1] - a[1], b[0] - a[0]);
  return out;
}

/** Lanes that follow a lane (connectors at a junction, or the next road lane). */
export function successors(graph, laneId) {
  return graph.lanes[laneId].next;
}

/**
 * The lane closest to (x, z), with the distance along it and the lateral distance.
 * Brute force over all lane pieces; fine for setting up and for tests, not for the frame loop.
 */
export function nearestLane(graph, x, z, kind = null) {
  let best = { lane: -1, s: 0, dist: Infinity };
  for (const lane of graph.lanes) {
    if (kind && lane.kind !== kind) continue;
    const { points, cum } = lane;
    for (let i = 1; i < points.length; i++) {
      const [ax, az] = points[i - 1], [bx, bz] = points[i];
      const vx = bx - ax, vz = bz - az, len2 = vx * vx + vz * vz;
      const f = len2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * vx + (z - az) * vz) / len2)) : 0;
      const d = Math.hypot(ax + vx * f - x, az + vz * f - z);
      if (d < best.dist) best = { lane: lane.id, s: cum[i - 1] + f * (cum[i] - cum[i - 1]), dist: d };
    }
  }
  return best;
}

/**
 * Lanes reachable from `start` by following `next` (or `prev` when backwards). Lane changes are
 * left out on purpose: the graph must be connected by turns alone.
 */
export function reachable(graph, start, backwards = false) {
  const seen = new Uint8Array(graph.lanes.length);
  const stack = [start];
  seen[start] = 1;
  while (stack.length) {
    const id = stack.pop();
    for (const nx of backwards ? graph.lanes[id].prev : graph.lanes[id].next) {
      if (!seen[nx]) { seen[nx] = 1; stack.push(nx); }
    }
  }
  return seen;
}

/** Counts for window.__app and the PR. */
export function laneSummary(graph) {
  const road = graph.lanes.filter((l) => l.kind === 'road');
  const con = graph.lanes.filter((l) => l.kind === 'connector');
  return {
    roadLanes: road.length,
    connectors: con.length,
    left: con.filter((l) => l.turn === 'left').length,
    straight: con.filter((l) => l.turn === 'straight').length,
    right: con.filter((l) => l.turn === 'right').length,
    stopLines: road.filter((l) => l.stopS !== null).length,
    laneKm: Math.round(road.reduce((a, l) => a + l.length, 0) / 100) / 10,
  };
}
