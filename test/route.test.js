// Route planner (M2.4, #41): on seeds 1–5, 200 random routes each exist, follow `next`, are as
// short as an independent search finds, and nextTurn() matches the connectors along them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { generateCity } from '../src/world/city.js';
import { buildLaneGraph } from '../src/world/lanes.js';
import { planRoute, routePoint, nextTurn, limitAt, RoutePlanner } from '../src/sim/route.js';

/**
 * Independent check: label-correcting search (a BFS queue that re-visits a lane whenever its
 * distance improves, Bellman–Ford style) for the distance from the end of fromLane to the start
 * of every lane. Slower than Dijkstra but with no priority queue to get wrong.
 */
function bruteDistances(graph, fromLane, fromS) {
  const d = new Float64Array(graph.lanes.length).fill(Infinity);
  const queue = [];
  const first = graph.lanes[fromLane].length - fromS;
  for (const nx of graph.lanes[fromLane].next) if (first < d[nx]) { d[nx] = first; queue.push(nx); }
  while (queue.length) {
    const id = queue.shift();
    const end = d[id] + graph.lanes[id].length;
    for (const nx of graph.lanes[id].next) if (end < d[nx] - 1e-9) { d[nx] = end; queue.push(nx); }
  }
  return d;
}

for (const seed of [1, 2, 3, 4, 5]) {
  test(`seed ${seed}: 200 random routes are contiguous, shortest, and nextTurn matches`, () => {
    const graph = buildLaneGraph(generateCity(seed));
    const planner = new RoutePlanner(graph, seed);
    const start = graph.lanes.find((l) => l.kind === 'road');
    let lane = start.id, s = start.length / 2;
    let total = 0, junctions = 0;
    const p = { x: 0, z: 0, heading: 0 }, t = { turn: null, distance: 0 };
    for (let i = 0; i < 200; i++) {
      const r = planner.next(lane, s);
      assert.ok(r, `route ${i}`);
      // Contiguous: each lane is one of the previous lane's next.
      for (let k = 1; k < r.lanes.length; k++) assert.ok(graph.lanes[r.lanes[k - 1]].next.includes(r.lanes[k]), `route ${i} step ${k}`);
      assert.equal(r.lanes[0], lane);
      // Shortest: no shorter than the independent search (same lane ahead is trivially shortest).
      if (!(r.lanes.length === 1)) {
        const d = bruteDistances(graph, lane, s);
        const best = d[r.to.lane] + r.to.s;
        assert.ok(Math.abs(r.length - best) < 1e-6, `route ${i}: ${r.length} vs brute force ${best}`);
      }
      // The polyline is continuous and its ends are the requested points.
      for (let k = 1; k < r.cum.length; k++) {
        const seg = Math.hypot(r.xs[k] - r.xs[k - 1], r.zs[k] - r.zs[k - 1]);
        assert.ok(seg > 0 && Math.abs(r.cum[k] - r.cum[k - 1] - seg) < 1e-9);
      }
      for (let k = 0; k < r.lanes.length; k++) {
        const l = graph.lanes[r.lanes[k]];
        routePoint(r, r.offsets[k] + l.length / 2, p);
        const mid = l.cum.findIndex((c) => c >= l.length / 2);
        // Halfway along each lane the route lies on that lane.
        const a = l.points[mid - 1], b = l.points[mid], f = (l.length / 2 - l.cum[mid - 1]) / (l.cum[mid] - l.cum[mid - 1]);
        assert.ok(Math.hypot(p.x - (a[0] + (b[0] - a[0]) * f), p.z - (a[1] + (b[1] - a[1]) * f)) < 1e-6, `route ${i} lane ${k}`);
      }
      // nextTurn agrees with the connector types: just before each connector, and from the start.
      for (const j of r.junctions) {
        assert.equal(graph.lanes[j.lane].kind, 'connector');
        nextTurn(r, j.s - 1, t);
        assert.equal(t.turn, graph.lanes[j.lane].turn);
        assert.ok(Math.abs(t.distance - 1) < 1e-9);
        // Inside the connector it is still this junction, at distance 0, until the end.
        nextTurn(r, (j.s + j.end) / 2, t);
        assert.equal(t.turn, graph.lanes[j.lane].turn);
        assert.equal(t.distance, 0);
        assert.equal(t.at, j.s);
        // The sat-nav's limit inside the junction is the connector's own.
        assert.equal(limitAt(graph, r, (j.s + j.end) / 2), graph.lanes[j.lane].speed);
        junctions++;
      }
      nextTurn(r, r.startS, t);
      if (r.junctions.length) assert.equal(t.turn, r.junctions[0].turn);
      else assert.equal(t.turn, null);
      nextTurn(r, r.endS, t);
      assert.equal(t.turn, null);
      total += r.length;
      lane = r.to.lane; s = r.to.s;                         // the next route starts here
    }
    console.log(`  seed ${seed}: 200 routes, ${(total / 1000).toFixed(1)} km, ${junctions} junctions, mean ${(total / 200).toFixed(0)} m`);
  });
}

test('destination behind the car on its own lane: round the block and back', () => {
  const graph = buildLaneGraph(generateCity(2026));
  const lane = graph.lanes.find((l) => l.kind === 'road' && l.length > 60);
  const r = planRoute(graph, lane.id, 50, lane.id, 10);
  assert.ok(r.lanes.length > 4 && r.lanes[0] === lane.id && r.lanes[r.lanes.length - 1] === lane.id);
  assert.ok(r.length > 0);
  const ahead = planRoute(graph, lane.id, 10, lane.id, 50);
  assert.equal(ahead.lanes.length, 1);
  assert.equal(ahead.length, 40);
});

test('same seed, same routes', () => {
  const graph = buildLaneGraph(generateCity(3));
  const run = () => { const p = new RoutePlanner(graph, 3); let l = 0, s = 1; const out = []; for (let i = 0; i < 20; i++) { const r = p.next(l, s); out.push(r.lanes.join()); l = r.to.lane; s = r.to.s; } return out; };
  assert.deepEqual(run(), run());
});
