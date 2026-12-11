// Lane graph (M1.2, #24): every lane reaches every other lane by turns alone, lanes join without
// gaps or kinks, turns are drivable, and every lane stays on the road with room for a car.
import test from 'node:test';
import assert from 'node:assert/strict';
import { generateCity, onRoad, DIMS } from '../src/world/city.js';
import {
  buildLaneGraph, reachable, pointAt, nearestLane, laneSummary, STOP_BACK,
} from '../src/world/lanes.js';

const SEEDS = [1, 2, 3, 4, 5, 2026];
const HALF_CAR = 1.0;           // half the width of a car, plus a little: the car must fit, not just its centre
const angle = (a, b) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));

for (const seed of SEEDS) {
  const city = generateCity(seed);
  const graph = buildLaneGraph(city);
  const { lanes } = graph;

  test(`seed ${seed}: every lane can reach every other lane`, () => {
    console.log(`  seed ${seed}: ${JSON.stringify(laneSummary(graph))}`);
    // Strongly connected: everything reachable from lane 0, and lane 0 reachable from everything.
    for (const backwards of [false, true]) {
      const seen = reachable(graph, 0, backwards);
      const missing = lanes.filter((l) => !seen[l.id]).map((l) => l.id);
      assert.equal(missing.length, 0, `${backwards ? 'cannot reach lane 0 from' : 'unreachable from lane 0'}: ${missing.slice(0, 10)}`);
    }
    for (const l of lanes) assert.ok(l.next.length > 0 && l.prev.length > 0, `lane ${l.id} is a dead end`);
  });

  test(`seed ${seed}: lanes join within 1 cm and 1°`, () => {
    for (const a of lanes) {
      const end = a.points[a.points.length - 1];
      for (const id of a.next) {
        const b = lanes[id], start = b.points[0];
        const gap = Math.hypot(end[0] - start[0], end[1] - start[1]);
        assert.ok(gap < 0.01, `lane ${a.id} → ${b.id}: gap ${gap.toFixed(4)} m`);
        const kink = angle(a.heading1, b.heading0) * 180 / Math.PI;
        assert.ok(kink < 1, `lane ${a.id} → ${b.id}: kink ${kink.toFixed(2)}°`);
      }
    }
  });

  test(`seed ${seed}: sampled curves turn at most 8° per step`, () => {
    for (const l of lanes.filter((x) => x.kind === 'connector')) {
      for (let i = 2; i < l.points.length; i++) {
        const [a, b, c] = [l.points[i - 2], l.points[i - 1], l.points[i]];
        const d = angle(Math.atan2(b[1] - a[1], b[0] - a[0]), Math.atan2(c[1] - b[1], c[0] - b[0])) * 180 / Math.PI;
        assert.ok(d <= 8, `lane ${l.id} turns ${d.toFixed(1)}° at point ${i - 1}`);
      }
    }
  });

  test(`seed ${seed}: no turn radius under 5 m`, () => {
    let min = Infinity;
    for (const l of lanes.filter((x) => x.kind === 'connector' && x.turn !== 'straight')) {
      for (let i = 1; i < l.points.length - 1; i++) {
        // Radius of the circle through three neighbouring points.
        const [a, b, c] = [l.points[i - 1], l.points[i], l.points[i + 1]];
        const ab = Math.hypot(b[0] - a[0], b[1] - a[1]), bc = Math.hypot(c[0] - b[0], c[1] - b[1]);
        const ca = Math.hypot(a[0] - c[0], a[1] - c[1]);
        const cross = Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
        const r = cross > 1e-12 ? (ab * bc * ca) / (2 * cross) : Infinity;
        min = Math.min(min, r);
      }
    }
    console.log(`  seed ${seed}: tightest turn ${min.toFixed(2)} m`);
    assert.ok(min >= 5, `tightest turn ${min.toFixed(2)} m`);
  });

  test(`seed ${seed}: every lane stays on the road with room for a car`, () => {
    const p = { x: 0, z: 0, heading: 0 };
    let checked = 0;
    for (const l of lanes) {
      for (let s = 0; s <= l.length; s += 0.5) {
        pointAt(l, s, p);
        const nx = -Math.sin(p.heading), nz = Math.cos(p.heading);
        for (const off of [0, -HALF_CAR, HALF_CAR]) {
          const x = p.x + nx * off, z = p.z + nz * off;
          assert.ok(onRoad(city, x, z), `lane ${l.id} (${l.kind} ${l.turn || ''}) at s = ${s.toFixed(1)} offset ${off}: (${x.toFixed(2)}, ${z.toFixed(2)}) is off the road`);
          checked++;
        }
      }
    }
    console.log(`  seed ${seed}: ${checked} points checked`);
  });

  test(`seed ${seed}: stop lines on every lane that enters an intersection`, () => {
    for (const l of lanes.filter((x) => x.kind === 'road')) {
      const into = city.nodes[l.to];
      if (into.armCount >= 3) {
        assert.equal(l.stopS, l.length - STOP_BACK, `lane ${l.id} into node ${into.id}`);
        assert.ok(l.stopS > 20, `lane ${l.id} is too short for its stop line`);
        assert.equal(l.signal, into.signal);
      }
    }
  });
}

test('pointAt and nearestLane agree', () => {
  const graph = buildLaneGraph(generateCity(2026));
  const p = { x: 0, z: 0, heading: 0 };
  for (const l of graph.lanes.filter((_, i) => i % 37 === 0)) {
    pointAt(l, l.length * 0.4, p);
    const near = nearestLane(graph, p.x, p.z);
    assert.ok(near.dist < 1e-6, `lane ${l.id}: nearest at ${near.dist}`);
    // Connectors overlap where they leave the same lane, so only the position is compared.
    const q = pointAt(graph.lanes[near.lane], near.s);
    assert.ok(Math.hypot(q.x - p.x, q.z - p.z) < 1e-6);
  }
  // Lane width and the right-hand rule: eastbound lanes lie south (+z) of their street's centre.
  const city = generateCity(2026);
  const st = city.streets.find((s) => s.axis === 'x' && s.kind === 'street');
  const east = graph.lanes.find((l) => l.kind === 'road' && l.street === st.id && l.arm === 'e');
  assert.equal(east.points[0][1], st.pos + DIMS.lane / 2);
});
