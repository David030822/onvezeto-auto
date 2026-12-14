// The expert in traffic (M3.6, #55): the ego car drives with the other cars and the pedestrians,
// stopping for lights, following, waiting its turn at junctions and yielding at zebras.
import test from 'node:test';
import assert from 'node:assert/strict';
import { runCity } from '../src/sim/harness.js';
import { generateCity } from '../src/world/city.js';
import { buildLaneGraph, nearestLane, pointAt } from '../src/world/lanes.js';
import { layoutMarkings } from '../src/world/markings.js';
import { TrafficLights } from '../src/sim/lights.js';
import { Traffic } from '../src/sim/traffic.js';
import { Pedestrians } from '../src/sim/pedestrians.js';
import { RoutePlanner, buildRoute, planRoute } from '../src/sim/route.js';
import { ExpertDriver } from '../src/sim/expert.js';
import { Vehicle, STEP } from '../src/sim/vehicle.js';
import { CAR } from '../src/sim/car-dims.js';

test('seed 2026, 30 cars, 50 pedestrians, 10 minutes: the ego car drives cleanly', async () => {
  const r = await runCity({ seed: 2026, seconds: 600 });
  const e = r.ego;
  console.log(`  ego: ${(e.distance / 1000).toFixed(2)} km, ${e.trips} trips, lateral max ${e.maxLateral.toFixed(3)} m, ` +
    `collisions ${e.collisions}, red runs ${e.redRuns}, near misses ${e.nearMisses}, longest stop ${e.maxStopped.toFixed(1)} s; ` +
    `all agents ${JSON.stringify(r.counts)}; ${Math.round(r.speedup)}× real time`);
  assert.equal(e.collisions, 0);
  assert.equal(e.redRuns, 0);
  assert.ok(e.maxLateral < 0.6);
  assert.ok(e.trips >= 3, `${e.trips} trips`);
  assert.equal(r.counts.collision, 0, 'nobody else collides either');
  assert.equal(r.counts.red, 0);
});

test('the ego car stops before a zebra with someone on it, and goes on when it clears', () => {
  const seed = 2026, city = generateCity(seed), graph = buildLaneGraph(city);
  const { crossings } = layoutMarkings(city);
  const lights = new TrafficLights(city, graph);
  lights.signalState = () => 'green';            // only the zebra stops the car
  const near = nearestLane(graph, 0, 0, 'road');
  const p = pointAt(graph.lanes[near.lane], near.s);
  const vehicle = new Vehicle({ x: p.x, z: p.z, heading: p.heading });
  const planner = new RoutePlanner(graph, seed);
  const expert = new ExpertDriver(graph, planner);
  expert.start(planner.next(near.lane, near.s));
  const traffic = new Traffic(graph, lights, seed, { count: 0, ego: { vehicle, expert } });
  traffic.setEgoDriven(true);
  traffic.setPeople(new Pedestrians(city, crossings, lights, seed, { count: 0 }));
  // The first zebra on the route, held busy by hand.
  const r = expert.route, FRONT = CAR.length - CAR.rearOverhang;
  let zebra = null;
  for (let k = 0; k < r.lanes.length && !zebra; k++) {
    for (const z of traffic.zebras[r.lanes[k]] || []) if (r.offsets[k] + z.s0 > expert.s + FRONT + 30) { zebra = { at: r.offsets[k] + z.s0, ci: z.ci }; break; }
  }
  assert.ok(zebra, 'a zebra ahead');
  let busy = true;
  traffic.fillZebras = function () { this.busy.fill(0); if (busy) this.busy[zebra.ci] = 1; };
  let t = 0;
  for (; t < 60; t += STEP) traffic.step(t + STEP);
  const gap = zebra.at - (expert.s + FRONT);
  console.log(`  stopped ${gap.toFixed(2)} m before the zebra, speed ${vehicle.speed.toFixed(3)} m/s`);
  assert.ok(vehicle.speed < 0.05, 'standing');
  assert.ok(gap > 0.5 && gap < 3, `${gap.toFixed(2)} m before it`);
  busy = false;
  for (let i = 0; i < 10 / STEP; i++) { t += STEP; traffic.step(t); }
  assert.ok(expert.s + FRONT > zebra.at + 10, 'drove on over it');
});

test('a left turner waits for an oncoming car arriving at the same time', () => {
  const seed = 2026, city = generateCity(seed), graph = buildLaneGraph(city);
  const t2 = new Traffic(graph, null, seed, { count: 0 });
  // Find a left connector and an oncoming straight connector it conflicts with.
  let left = null, straight = null;
  for (const l of graph.lanes) {
    if (l.kind !== 'connector' || l.turn !== 'left') continue;
    const s = t2.conflicts[l.id].map((id) => graph.lanes[id]).find((c) => c.turn === 'straight' && Math.abs(Math.abs(c.heading0 - l.heading0) - Math.PI) < 0.1);
    if (s) { left = l; straight = s; break; }
  }
  assert.ok(left && straight, 'a left turn with oncoming traffic');
  // Two cars, both 10 m from their stop lines at the same speed: the oncoming one goes first.
  const place = (conn) => {
    const approach = graph.lanes[conn.prev[0]];
    const p = pointAt(approach, approach.length - 14);
    const vehicle = new Vehicle({ x: p.x, z: p.z, heading: p.heading });
    vehicle.speed = 6;
    const expert = new ExpertDriver(graph, new RoutePlanner(graph, seed));
    expert.start(buildRoute(graph, [approach.id, conn.id, conn.next[0]], approach.length - 14, 30));
    return { vehicle, expert };
  };
  const A = place(left), B = place(straight);
  const a = t2.makeAgent(0, A.vehicle, A.expert), b = t2.makeAgent(1, B.vehicle, B.expert);
  t2.agents.push(a, b);
  t2.step(STEP);
  assert.equal(t2.holder[straight.id], 1, 'the oncoming car has the junction');
  assert.notEqual(t2.holder[left.id], 0, 'the left turner waits');
});

// M5.4: while the driving network has the wheel the ego car is external, and the traffic still
// computes the acceleration the expert would choose (its speed label). Driving by that label alone
// must stop the car before a busy zebra, as the expert itself does above.
test('an external ego car gets the expert\'s acceleration as its label, and the label stops it before a busy zebra', async () => {
  const { SpeedController } = await import('../src/sim/vehicle.js');
  const seed = 2026, city = generateCity(seed), graph = buildLaneGraph(city);
  const { crossings } = layoutMarkings(city);
  const lights = new TrafficLights(city, graph);
  lights.signalState = () => 'green';
  const near = nearestLane(graph, 0, 0, 'road');
  const p = pointAt(graph.lanes[near.lane], near.s);
  const vehicle = new Vehicle({ x: p.x, z: p.z, heading: p.heading });
  const planner = new RoutePlanner(graph, seed);
  const expert = new ExpertDriver(graph, planner);
  expert.start(planner.next(near.lane, near.s));
  const traffic = new Traffic(graph, lights, seed, { count: 0, ego: { vehicle, expert } });
  traffic.setEgoDriven(false);
  traffic.setPeople(new Pedestrians(city, crossings, lights, seed, { count: 0 }));
  const r = expert.route, FRONT = CAR.length - CAR.rearOverhang;
  let zebra = null;
  for (let k = 0; k < r.lanes.length && !zebra; k++) {
    for (const z of traffic.zebras[r.lanes[k]] || []) if (r.offsets[k] + z.s0 > expert.s + FRONT + 30) { zebra = { at: r.offsets[k] + z.s0, ci: z.ci }; break; }
  }
  assert.ok(zebra, 'a zebra ahead');
  traffic.fillZebras = function () { this.busy.fill(0); this.busy[zebra.ci] = 1; };
  const pid = new SpeedController(), ctl = { steer: 0, throttle: 0, brake: 0 };
  let minLabel = Infinity;
  for (let t = STEP; t < 60; t += STEP) {
    const e = expert.update(vehicle);
    const label = Math.max(0, vehicle.speed + traffic.ego.acc * 1);
    minLabel = Math.min(minLabel, label);
    ctl.steer = e.steer;
    pid.update(label, vehicle.speed, STEP, ctl);
    vehicle.step(ctl);
    traffic.step(t);
  }
  const gap = zebra.at - (expert.s + FRONT);
  console.log(`  driven by the label: stopped ${gap.toFixed(2)} m before the zebra, speed ${vehicle.speed.toFixed(3)} m/s`);
  assert.ok(vehicle.speed < 0.1, 'standing');
  assert.ok(gap > 0 && gap < 5, `${gap.toFixed(2)} m before it`);
});

// A destination picked on the map (M6.9): with the traffic driving the ego car, the IDM stops it
// on the pin as at a stop line, among 30 cars and the lights.
test('seed 2026, in traffic: the ego car stops on a picked destination', () => {
  const seed = 2026, city = generateCity(seed), graph = buildLaneGraph(city);
  const { crossings } = layoutMarkings(city);
  const lights = new TrafficLights(city, graph);
  const near = nearestLane(graph, 0, 0, 'road');
  const p = pointAt(graph.lanes[near.lane], near.s);
  const vehicle = new Vehicle({ x: p.x, z: p.z, heading: p.heading });
  const planner = new RoutePlanner(graph, seed);
  const to = planner.destination(near.lane, near.s);
  const expert = new ExpertDriver(graph, planner);
  expert.start(planRoute(graph, near.lane, near.s, to.lane, to.s), { final: true });
  const traffic = new Traffic(graph, lights, seed, { count: 30, ego: { vehicle, expert } });
  traffic.setEgoDriven(true);
  traffic.setPeople(new Pedestrians(city, crossings, lights, seed, { count: 0 }));
  let t = 0;
  for (; t < 300 && !(expert.toGo < 3 && vehicle.speed < 0.1); t += STEP) traffic.step(t + STEP);
  for (let i = 0; i < 5 / STEP; i++) { t += STEP; traffic.step(t); }
  const end = pointAt(graph.lanes[to.lane], to.s), miss = Math.hypot(vehicle.x - end.x, vehicle.z - end.z);
  console.log(`  ${expert.route.length.toFixed(0)} m, stopped ${miss.toFixed(2)} m from the pin after ${t.toFixed(0)} s, ${expert.trips} trip`);
  assert.equal(expert.trips, 1);
  assert.ok(vehicle.speed < 0.1, 'standing');
  assert.ok(miss < 3, `${miss.toFixed(2)} m from the pin`);
});
