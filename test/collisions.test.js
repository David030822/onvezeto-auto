// Collisions and the event log (M3.5, #54): box pairs by hand, a scripted crash and a scripted
// red-light run each logged exactly once, and near misses.
import test from 'node:test';
import assert from 'node:assert/strict';
import { carCorners, overlaps } from '../src/sim/obb.js';
import { CollisionMonitor, boxCircle } from '../src/sim/collisions.js';
import { EventLog } from '../src/sim/events.js';
import { CAR } from '../src/sim/car-dims.js';
import { Vehicle, STEP } from '../src/sim/vehicle.js';
import { generateCity } from '../src/world/city.js';
import { buildLaneGraph, nearestLane, pointAt } from '../src/world/lanes.js';
import { TrafficLights } from '../src/sim/lights.js';
import { Traffic } from '../src/sim/traffic.js';
import { RoutePlanner } from '../src/sim/route.js';
import { ExpertDriver } from '../src/sim/expert.js';

const box = (x, z, h) => carCorners(x, z, h, new Float64Array(8));

test('box pairs: apart, touching, overlapping, rotated', () => {
  const L = CAR.length, W = CAR.width;
  // Nose to tail along x: apart by 1 cm, touching exactly, overlapping by 10 cm.
  assert.equal(overlaps(box(0, 0, 0), box(L + 0.01, 0, 0)), false);
  assert.equal(overlaps(box(0, 0, 0), box(L, 0, 0)), true);
  assert.equal(overlaps(box(0, 0, 0), box(L - 0.1, 0, 0)), true);
  // Side by side.
  assert.equal(overlaps(box(0, 0, 0), box(0, W + 0.01, 0)), false);
  assert.equal(overlaps(box(0, 0, 0), box(0, W - 0.01, 0)), true);
  // Rotated 45°, set diagonally off the front-left corner: the bounding circles overlap, the
  // boxes do not…
  const R = Math.hypot(L / 2, W / 2), mid = L / 2 - CAR.rearOverhang, h = Math.PI / 4;
  const byCentre = (cx, cz) => box(cx - mid * Math.cos(h), cz - mid * Math.sin(h), h);
  const diag = (d) => [L / 2 + d * Math.SQRT1_2, W / 2 + d * Math.SQRT1_2];  // off A's front-left corner
  const centreA = box(-mid, 0, 0);
  assert.ok(Math.hypot(...diag(2.45)) < 2 * R, 'bounding circles overlap');
  assert.equal(overlaps(centreA, byCentre(...diag(2.45))), false);
  assert.equal(overlaps(centreA, byCentre(...diag(2.2))), true);
  // …and a T-bone at right angles does.
  assert.equal(overlaps(box(0, 0, 0), box(1, -3, Math.PI / 2)), true);
  // Symmetric.
  for (const [a, b] of [[box(0, 0, 0.3), box(3, 1, -1)], [box(0, 0, 0), box(10, 0, 0)]]) assert.equal(overlaps(a, b), overlaps(b, a));
});

test('box against circle: a person beside, in front of and at the corner of a car', () => {
  const C = box(0, 0, 0), front = CAR.length - CAR.rearOverhang, half = CAR.width / 2, r = 0.3;
  assert.equal(boxCircle(C, 1, half + r - 0.01, r), true);
  assert.equal(boxCircle(C, 1, half + r + 0.01, r), false);
  assert.equal(boxCircle(C, front + r - 0.01, 0, r), true);
  // Corner: the circle's distance is the diagonal, so the axis-aligned gap alone is not enough.
  const d = (r / Math.SQRT2) + 0.02;
  assert.equal(boxCircle(C, front + d, half + d, r), false);
  assert.equal(boxCircle(C, front + 0.1, half + 0.1, r), true);
  // Rotated car: a point straight ahead of its nose.
  const R = box(0, 0, Math.PI / 2);
  assert.equal(boxCircle(R, 0, front + 0.2, r), true);
  assert.equal(boxCircle(R, front + 0.2, 0, r), false);
});

test('a scripted crash is logged once, after a near miss', () => {
  const log = new EventLog(), mon = new CollisionMonitor(log);
  // Two cars head-on in the same lane, 30 m apart, at 5 m/s each.
  const a = new Vehicle({ x: 0, z: 0, heading: 0 }), b = new Vehicle({ x: 30, z: 0, heading: Math.PI });
  a.speed = 5; b.speed = 5;
  mon.track(a, 'car', 'ego');
  mon.track(b, 'car', 'car 1');
  const still = { throttle: 0, brake: 0, steer: 0 };
  let t = 0;
  for (let i = 0; i < 6 / STEP; i++) {
    if (a.speed < 5) a.speed = 5;
    if (b.speed < 5) b.speed = 5;              // keep pushing into each other after contact
    a.step(still); b.step(still); t += STEP;
    a.speed = Math.max(a.speed, 5); b.speed = Math.max(b.speed, 5);
    mon.check(t);
    if (i * STEP > 2.2) { a.speed = 0; b.speed = 0; }
  }
  assert.equal(log.counts.collision, 1, JSON.stringify(log.list));
  const crash = log.list.find((e) => e.type === 'collision');
  assert.deepEqual(crash.agents, ['ego', 'car 1']);
  // Fronts meet when 30 − 2·(4.6 − 0.85) = 22.5 m has closed at 10 m/s: 2.25 s.
  assert.ok(Math.abs(crash.t - 2.25) < 0.05, `at ${crash.t} s`);
  assert.equal(log.counts.nearMiss, 1, 'warned once within a second before the crash');
  const near = log.list.find((e) => e.type === 'nearMiss');
  assert.ok(near.t < crash.t && near.t > crash.t - 1.05);
});

test('a parked car and a pedestrian: contact logged once, still pairs ignored', () => {
  const log = new EventLog(), mon = new CollisionMonitor(log);
  const p1 = { x: 0, z: 0, heading: 0, speed: 0 }, p2 = { x: 2, z: 0, heading: 0, speed: 0 };   // overlapping, both parked
  const person = { x: 10, z: 0, heading: Math.PI, speed: 1.4 };
  mon.track(p1, 'car', 'parked 0', true);
  mon.track(p2, 'car', 'parked 1', true);
  mon.track(person, 'person', 'person 0');
  let t = 0;
  for (let i = 0; i < 10 / STEP; i++) {
    t += STEP;
    if (person.x > 5.7) person.x -= person.speed * STEP; else person.speed = 0;   // stops against parked 1
    mon.check(t);
  }
  assert.equal(log.counts.collision, 1, JSON.stringify(log.list));
  assert.deepEqual(log.list.find((e) => e.type === 'collision').agents, ['parked 1', 'person 0']);
});

test('cars passing in opposite lanes are not near misses', () => {
  const log = new EventLog(), mon = new CollisionMonitor(log);
  const a = { x: 0, z: 1.75, heading: 0, speed: 13 }, b = { x: 60, z: -1.75, heading: Math.PI, speed: 13 };
  mon.track(a, 'car', 'a'); mon.track(b, 'car', 'b');
  let t = 0;
  for (let i = 0; i < 5 / STEP; i++) {
    t += STEP;
    a.x += 13 * STEP; b.x -= 13 * STEP;
    mon.check(t);
  }
  assert.equal(log.counts.collision + log.counts.nearMiss, 0, JSON.stringify(log.list));
});

test('a scripted red-light run by the ego car is logged once', () => {
  const seed = 2026, city = generateCity(seed), graph = buildLaneGraph(city);
  const lights = new TrafficLights(city, graph);
  lights.signalState = () => 'red';           // every light red: whatever the car passes is a run
  const near = nearestLane(graph, 0, 0, 'road');
  const p = pointAt(graph.lanes[near.lane], near.s);
  const vehicle = new Vehicle({ x: p.x, z: p.z, heading: p.heading });
  const planner = new RoutePlanner(graph, seed);
  const expert = new ExpertDriver(graph, planner);
  expert.start(planner.next(near.lane, near.s));
  const log = new EventLog();
  const traffic = new Traffic(graph, lights, seed, { count: 0, ego: { vehicle, expert }, log });
  // The first signalled stop line on the route, and how far the front bumper must go to pass it.
  const r = expert.route, FRONT = CAR.length - CAR.rearOverhang;
  let line = Infinity;
  for (let k = 0; k < r.lanes.length; k++) {
    const lane = graph.lanes[r.lanes[k]];
    if (lane.kind === 'road' && lane.stopS !== null && lights.laneNode[lane.id] >= 0 && r.offsets[k] + lane.stopS > expert.s + FRONT) {
      line = r.offsets[k] + lane.stopS; break;
    }
  }
  assert.ok(line < Infinity, 'the route has a signalled junction');
  let t = 0;
  while (expert.s + FRONT < line + 15) {
    expert.update(vehicle);
    vehicle.step(expert.controls);
    t += STEP;
    traffic.step(t);
    assert.ok(t < 120, 'reached the line');
  }
  const reds = log.list.filter((e) => e.type === 'red');
  assert.equal(reds.length, 1, JSON.stringify(reds));
  assert.deepEqual(reds[0].agents, ['ego']);
  const front = { x: vehicle.x, z: vehicle.z };
  assert.ok(Math.hypot(reds[0].x - front.x, reds[0].z - front.z) < 25, 'logged where the line is');
  assert.equal(traffic.stats().redRuns, 0, 'the traffic count is only the other cars');
});

test('traffic only, seed 2026, 2 minutes: no collisions and no red runs in the log', () => {
  const seed = 2026, city = generateCity(seed), graph = buildLaneGraph(city);
  const log = new EventLog(), mon = new CollisionMonitor(log);
  const traffic = new Traffic(graph, new TrafficLights(city, graph), seed, { count: 30, log });
  for (const a of traffic.agents) mon.track(a.vehicle, 'car', `car ${a.id}`);
  let t = 0;
  for (let i = 0; i < 120 / STEP; i++) { t += STEP; traffic.step(t); mon.check(t); }
  console.log(`  events: ${JSON.stringify(log.counts)}`);
  assert.equal(log.counts.collision, 0, JSON.stringify(log.list.filter((e) => e.type === 'collision')));
  assert.equal(log.counts.red, 0);
});
