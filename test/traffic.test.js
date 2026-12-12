// Other cars (M3.2, #51): seed 2026, 30 cars, five simulated minutes. Nobody passes a red stop
// line, every car keeps more than 2 m to the car ahead, no car stands still for two light cycles,
// and no two car footprints ever overlap.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { generateCity } from '../src/world/city.js';
import { buildLaneGraph } from '../src/world/lanes.js';
import { TrafficLights, CYCLE } from '../src/sim/lights.js';
import { Traffic, idmAccel, IDM, connectorConflicts } from '../src/sim/traffic.js';
import { carCorners, overlaps } from '../src/sim/obb.js';
import { STEP } from '../src/sim/vehicle.js';

function run(seed, seconds, count = 30) {
  const city = generateCity(seed), graph = buildLaneGraph(city);
  const traffic = new Traffic(graph, new TrafficLights(city, graph), seed, { count });
  const boxes = traffic.agents.map(() => new Float64Array(8));
  let t = 0, overlapsSeen = 0;
  for (let i = 0; i < Math.round(seconds / STEP); i++) {
    t += STEP;
    traffic.step(t);
    if (i % 6) continue;                            // footprints checked 10 times a second
    traffic.agents.forEach((a, k) => carCorners(a.vehicle.x, a.vehicle.z, a.vehicle.heading, boxes[k]));
    for (let p = 0; p < boxes.length; p++) {
      for (let q = p + 1; q < boxes.length; q++) {
        const A = traffic.agents[p].vehicle, B = traffic.agents[q].vehicle;
        if (Math.hypot(A.x - B.x, A.z - B.z) < 6 && overlaps(boxes[p], boxes[q])) overlapsSeen++;
      }
    }
  }
  return { traffic, overlapsSeen, stats: traffic.stats() };
}

test('seed 2026, 30 cars, 5 minutes: no red runs, gaps over 2 m, nobody stuck, no overlaps', () => {
  const { stats, overlapsSeen } = run(2026, 300);
  console.log(`  ${stats.cars} cars, ${(stats.distance / 1000).toFixed(1)} km, mean ${(stats.distance / stats.cars / 300 * 3.6).toFixed(1)} km/h, ` +
    `red runs ${stats.redRuns}, closest gap ${stats.minGap.toFixed(2)} m, longest stop ${stats.maxStopped.toFixed(1)} s, overlaps ${overlapsSeen}`);
  assert.equal(stats.cars, 30);
  assert.equal(stats.redRuns, 0);
  assert.ok(stats.minGap > 2);
  assert.ok(stats.maxStopped < 2 * CYCLE);
  assert.equal(overlapsSeen, 0);
  assert.ok(stats.distance > 30 * 1000, 'the traffic flows');
});

test('reproducible', () => {
  const a = run(4, 30, 10).traffic.agents.map((x) => x.vehicle.x);
  const b = run(4, 30, 10).traffic.agents.map((x) => x.vehicle.x);
  assert.deepEqual(a, b);
});

test('IDM: free road reaches v0, a queue stops at the standstill gap', () => {
  assert.ok(Math.abs(idmAccel(11, 11, Infinity, 0)) < 1e-9);
  assert.ok(idmAccel(0, 11, Infinity, 0) > 1.4);
  // Standing still exactly s0 behind a stopped car: no push forward.
  assert.ok(Math.abs(idmAccel(0, 11, IDM.gap, 0) - IDM.accel * (1 - 1)) < 1e-9);
  assert.ok(idmAccel(10, 11, 5, 10) < -IDM.decel, 'closing fast on a near car brakes hard');
});

test('junction conflicts are symmetric and cover crossing streams', () => {
  const graph = buildLaneGraph(generateCity(2026));
  const c = connectorConflicts(graph);
  let pairs = 0;
  for (const lane of graph.lanes) for (const o of c[lane.id]) { assert.ok(c[o].includes(lane.id)); pairs++; }
  // At a 4-way crossing, a straight movement conflicts with both straight movements across it.
  const node = [...graph.byNode.entries()].find(([, ids]) => ids.length === 12);
  const straights = node[1].map((id) => graph.lanes[id]).filter((l) => l.turn === 'straight');
  const ns = straights.find((l) => Math.abs(Math.cos(l.heading0)) < 0.5), ew = straights.find((l) => Math.abs(Math.cos(l.heading0)) > 0.5);
  assert.ok(c[ns.id].includes(ew.id));
  console.log(`  ${pairs / 2} conflicting connector pairs`);
});

test('traffic.js and obb.js do not import three', async () => {
  for (const f of ['traffic.js', 'obb.js', 'car-dims.js', 'lights.js']) {
    const src = await readFile(new URL(`../src/sim/${f}`, import.meta.url), 'utf8');
    assert.ok(!/from\s+['"]three/.test(src), f);
  }
});
