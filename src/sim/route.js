// Route planner (M2.4): shortest path on the lane graph, like a sat-nav. The simulator and the
// expert driver read the whole route; the AI side will get only nextTurn() from it (CLAUDE.md
// rule 1), the same thing a sat-nav voice says: "in 120 m turn left".
//
// A route is a list of lane ids, each one of the previous lane's `next`, so lane changes are not
// part of it: the graph is connected by turns alone (lanes.js). Its geometry is one polyline over
// all of its lanes with cumulative distance s, starting at the beginning of the first lane, so the
// expert can look ahead across lane boundaries without caring where one lane ends.
import { rngFor, SALT } from '../world/city.js';

/** Binary min-heap of [cost, id] pairs, enough for Dijkstra on a few hundred lanes. */
class Heap {
  constructor() { this.a = []; }
  get size() { return this.a.length; }
  push(cost, id) {
    const a = this.a;
    a.push([cost, id]);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p][0] <= a[i][0]) break;
      [a[p], a[i]] = [a[i], a[p]];
      i = p;
    }
  }
  pop() {
    const a = this.a, top = a[0], last = a.pop();
    if (a.length) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i;
        if (l < a.length && a[l][0] < a[m][0]) m = l;
        if (r < a.length && a[r][0] < a[m][0]) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i], a[m]];
        i = m;
      }
    }
    return top;
  }
}

/**
 * Shortest route by driven length from (fromLane, fromS) to (toLane, toS). Dijkstra over lanes:
 * reaching a lane costs the distance to its start; the route ends toS into the destination lane.
 * If the destination is ahead on the starting lane, the route is that lane alone; if it is behind,
 * the car has to go round the block and come back.
 * @returns the route (see buildRoute) or null if the destination cannot be reached.
 */
export function planRoute(graph, fromLane, fromS, toLane, toS) {
  const { lanes } = graph;
  if (fromLane === toLane && toS >= fromS) return buildRoute(graph, [fromLane], fromS, toS);
  const dist = new Float64Array(lanes.length).fill(Infinity);
  const prev = new Int32Array(lanes.length).fill(-1);
  const heap = new Heap();
  const first = lanes[fromLane].length - fromS;           // to the end of the starting lane
  for (const nx of lanes[fromLane].next) {
    if (first < dist[nx]) { dist[nx] = first; prev[nx] = fromLane; heap.push(first, nx); }
  }
  while (heap.size) {
    const [d, id] = heap.pop();
    if (d > dist[id]) continue;
    if (id === toLane) break;                               // settled: no shorter way in
    const end = d + lanes[id].length;
    for (const nx of lanes[id].next) {
      // The starting lane can come round again (destination behind the car on its own lane).
      if (end < dist[nx]) { dist[nx] = end; prev[nx] = id; heap.push(end, nx); }
    }
  }
  if (dist[toLane] === Infinity) return null;
  const ids = [toLane];
  // Walk back to the start. prev[fromLane] is only set if the route loops back onto it, so stop at
  // the first time the walk reaches fromLane.
  for (let id = prev[toLane]; ; id = prev[id]) {
    ids.push(id);
    if (id === fromLane) break;
  }
  ids.reverse();
  return buildRoute(graph, ids, fromS, toS);
}

/**
 * Route record: lane ids, where each lane starts along the route (offsets), the start and end
 * distance, the polyline (xs, zs, cum) and the junctions it passes, each with its turn and the
 * route distance at which its connector begins.
 */
export function buildRoute(graph, ids, fromS, toS) {
  const xs = [], zs = [], cum = [], offsets = [], junctions = [];
  const add = (x, z) => {
    cum.push(xs.length ? cum[cum.length - 1] + Math.hypot(x - xs[xs.length - 1], z - zs[zs.length - 1]) : 0);
    xs.push(x); zs.push(z);
  };
  for (const id of ids) {
    const lane = graph.lanes[id];
    const [x0, z0] = lane.points[0];
    // Lanes join end to start; reuse the shared point so the polyline has no zero-length piece.
    const joined = xs.length && Math.hypot(x0 - xs[xs.length - 1], z0 - zs[zs.length - 1]) < 1e-6;
    if (!joined) add(x0, z0);
    offsets.push(cum[cum.length - 1]);
    for (let k = 1; k < lane.points.length; k++) add(lane.points[k][0], lane.points[k][1]);
    if (lane.kind === 'connector') junctions.push({ s: offsets[offsets.length - 1], end: cum[cum.length - 1], turn: lane.turn, node: lane.node, lane: id });
  }
  const endS = offsets[offsets.length - 1] + toS;
  return {
    lanes: ids, offsets, startS: fromS, endS, length: endS - fromS,
    xs: Float64Array.from(xs), zs: Float64Array.from(zs), cum: Float64Array.from(cum), junctions,
    from: { lane: ids[0], s: fromS }, to: { lane: ids[ids.length - 1], s: toS },
  };
}

/** Position and heading at route distance s, into `out` (no allocation). s is clamped. */
export function routePoint(route, s, out = { x: 0, z: 0, heading: 0 }) {
  const { xs, zs, cum } = route;
  const n = cum.length;
  const t = Math.max(0, Math.min(cum[n - 1], s));
  let lo = 1, hi = n - 1;                                   // first i with cum[i] >= t
  while (lo < hi) { const m = (lo + hi) >> 1; if (cum[m] < t) lo = m + 1; else hi = m; }
  const i = lo, seg = cum[i] - cum[i - 1];
  const f = seg > 0 ? (t - cum[i - 1]) / seg : 0;
  out.x = xs[i - 1] + (xs[i] - xs[i - 1]) * f;
  out.z = zs[i - 1] + (zs[i] - zs[i - 1]) * f;
  out.heading = Math.atan2(zs[i] - zs[i - 1], xs[i] - xs[i - 1]);
  return out;
}

/**
 * The next junction ahead of route distance s (the rear axle's): its turn ('left' | 'straight' |
 * 'right') and the distance to where its connector begins. Inside a junction it is that junction,
 * at distance 0, until the rear axle has left the connector: the turn is driven there, and a
 * driver told only about the following junction would not know which way to go (found in M5.3,
 * when the driving network lost the turn just as it began). `at` is the connector's start along
 * the route, which names the junction. { turn: null, distance: Infinity } once no junction is left
 * before the destination. This is all the AI side will be told about the route.
 */
export function nextTurn(route, s, out = { turn: null, distance: Infinity, at: -1 }) {
  out.turn = null; out.distance = Infinity; out.at = -1;
  for (const j of route.junctions) {
    if (j.end > s && j.s < route.endS) { out.turn = j.turn; out.distance = Math.max(0, j.s - s); out.at = j.s; break; }
  }
  return out;
}

/**
 * The posted limit (m/s) of the route's lane at route distance s: what a sat-nav shows from its
 * map (M5.3, decided with David; the HUD shows the same, #65). The AI side gets this and nextTurn.
 */
export function limitAt(graph, route, s) {
  const o = route.offsets;
  let lo = 0, hi = o.length - 1;                            // last k with offsets[k] <= s
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (o[m] <= s) lo = m; else hi = m - 1; }
  return graph.lanes[route.lanes[lo]].speed;
}

/**
 * Random destinations from a seeded stream (CLAUDE.md rule 6): a road lane, away from its ends,
 * at least `minDistance` m in a straight line from the start so each trip crosses some junctions.
 * When a route ends, the next one starts where it ended.
 */
export class RoutePlanner {
  /** `rand` overrides the stream, e.g. one per traffic car (traffic.js). */
  constructor(graph, seed, { minDistance = 200, rand = null } = {}) {
    this.graph = graph;
    this.rand = rand || rngFor(seed, SALT.route);
    this.minDistance = minDistance;
    this.roads = graph.lanes.filter((l) => l.kind === 'road').map((l) => l.id);
  }

  destination(fromLane, fromS) {
    const { lanes } = this.graph;
    const a = lanes[fromLane], p = pointOn(a, fromS);
    let pick = null;
    for (let tries = 0; tries < 50; tries++) {
      const id = this.roads[Math.floor(this.rand() * this.roads.length)];
      const s = lanes[id].length * (0.25 + 0.5 * this.rand());
      const q = pointOn(lanes[id], s);
      pick = { lane: id, s };
      if (Math.hypot(q.x - p.x, q.z - p.z) >= this.minDistance) break;
    }
    return pick;
  }

  /** A route from (fromLane, fromS) to a new random destination. */
  next(fromLane, fromS) {
    for (let tries = 0; tries < 20; tries++) {
      const to = this.destination(fromLane, fromS);
      const route = planRoute(this.graph, fromLane, fromS, to.lane, to.s);
      if (route) return route;
    }
    throw new Error('no reachable destination');            // the graph is strongly connected
  }
}

function pointOn(lane, s) {
  // Road lanes are straight; interpolate between the ends (connectors are never destinations).
  const [ax, az] = lane.points[0], [bx, bz] = lane.points[lane.points.length - 1];
  const f = lane.length > 0 ? s / lane.length : 0;
  return { x: ax + (bx - ax) * f, z: az + (bz - az) * f };
}

/**
 * Projects (x, z) onto the route near sHint: the route distance of the closest point and the
 * signed lateral offset (positive = right of the direction of travel). Only the stretch from
 * `back` m behind to `ahead` m ahead of sHint is searched, so a route that passes the same place
 * twice cannot make the car jump to the other pass, and the cost per call stays small.
 */
export function projectOnRoute(route, x, z, sHint, out = { s: 0, lateral: 0 }, back = 5, ahead = 15) {
  const { xs, zs, cum } = route;
  const n = cum.length;
  let lo = 1, hi = n - 1;                                   // first segment ending past sHint - back
  const s0 = sHint - back;
  while (lo < hi) { const m = (lo + hi) >> 1; if (cum[m] < s0) lo = m + 1; else hi = m; }
  let best = Infinity;
  for (let i = lo; i < n && cum[i - 1] <= sHint + ahead; i++) {
    const ax = xs[i - 1], az = zs[i - 1], vx = xs[i] - ax, vz = zs[i] - az;
    const len2 = vx * vx + vz * vz;
    const f = len2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * vx + (z - az) * vz) / len2)) : 0;
    const px = ax + vx * f, pz = az + vz * f;
    const d2 = (x - px) * (x - px) + (z - pz) * (z - pz);
    if (d2 < best) {
      best = d2;
      out.s = cum[i - 1] + f * (cum[i] - cum[i - 1]);
      // Right of travel is (−vz, vx) in this frame (x east, z south): the sign of the cross product.
      const len = Math.sqrt(len2) || 1;
      out.lateral = ((x - px) * -vz + (z - pz) * vx) / len;
    }
  }
  return out;
}

/**
 * A route followed by the next one, which starts where the first ends. Distances along the first
 * route are unchanged, so a driver following it keeps its place.
 */
export function joinRoutes(graph, a, b) {
  const ids = a.lanes.concat(b.lanes.slice(1));
  return buildRoute(graph, ids, a.startS, b.to.s);
}
