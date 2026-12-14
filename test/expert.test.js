// Expert driver (M2.5, #42): one simulated minute on seed 2026 stays within 0.6 m of the route
// and never exceeds the speed limit.
import test from 'node:test';
import assert from 'node:assert/strict';
import { generateCity } from '../src/world/city.js';
import { buildLaneGraph, nearestLane, pointAt, SPEED_LIMIT } from '../src/world/lanes.js';
import { RoutePlanner, planRoute } from '../src/sim/route.js';
import { Vehicle, STEP } from '../src/sim/vehicle.js';
import { ExpertDriver } from '../src/sim/expert.js';

function drive(seed, seconds) {
  const graph = buildLaneGraph(generateCity(seed));
  const near = nearestLane(graph, 0, 0, 'road');
  const p = pointAt(graph.lanes[near.lane], near.s);
  const car = new Vehicle({ x: p.x, z: p.z, heading: p.heading });
  const planner = new RoutePlanner(graph, seed);
  const expert = new ExpertDriver(graph, planner);
  expert.start(planner.next(near.lane, near.s));
  let maxLat = 0, maxSpeed = 0, sumLat = 0, lastJ = -1;
  const steps = Math.round(seconds / STEP);
  for (let i = 0; i < steps; i++) {
    expert.update(car);
    car.step(expert.controls);
    maxLat = Math.max(maxLat, Math.abs(expert.lateral));
    sumLat += Math.abs(expert.lateral);
    maxSpeed = Math.max(maxSpeed, car.speed);
    const j = expert.route.junctions.findIndex((x) => x.s > expert.s) - 1;
    if (j > lastJ) lastJ = j;
  }
  return { car, expert, maxLat, meanLat: sumLat / steps, maxSpeed, junctions: lastJ + 1 };
}

test('seed 2026, one simulated minute: lateral error < 0.6 m, never over the limit', () => {
  const r = drive(2026, 60);
  console.log(`  ${r.car.distance.toFixed(0)} m, ${r.junctions} junctions, lateral error max ${r.maxLat.toFixed(3)} m mean ${r.meanLat.toFixed(3)} m, top speed ${(r.maxSpeed * 3.6).toFixed(2)} km/h`);
  assert.ok(r.car.distance > 300, 'the car got somewhere');
  assert.ok(r.junctions >= 2, 'and through junctions');
  assert.ok(r.maxLat < 0.6);
  assert.ok(r.maxSpeed <= SPEED_LIMIT);
});

test('the expert is deterministic', () => {
  const a = drive(3, 20), b = drive(3, 20);
  assert.equal(a.car.x, b.car.x);
  assert.equal(a.car.z, b.car.z);
});

test('labels: steering angle and target speed stay in range', () => {
  const r = drive(1, 30);
  assert.ok(Math.abs(r.expert.steerAngle) < Math.PI / 2);
  assert.ok(r.expert.targetSpeed > 0 && r.expert.targetSpeed <= SPEED_LIMIT);
});

// A destination picked on the map (M6.9): the shortest route there, driven without a next trip,
// ends with the car standing on the pin; in traffic the IDM stops the ego car there the same way.
test('seed 2026: a picked destination is driven to and the car stops on it', () => {
  const graph = buildLaneGraph(generateCity(2026));
  const near = nearestLane(graph, 0, 0, 'road');
  const p = pointAt(graph.lanes[near.lane], near.s);
  const car = new Vehicle({ x: p.x, z: p.z, heading: p.heading });
  const planner = new RoutePlanner(graph, 2026);
  const to = planner.destination(near.lane, near.s);
  const route = planRoute(graph, near.lane, near.s, to.lane, to.s);
  const expert = new ExpertDriver(graph, planner);
  expert.start(route, { final: true });
  let t = 0;
  for (; t < 240 && !(expert.toGo < 3 && car.speed < 0.1); t += STEP) { expert.update(car); car.step(expert.controls); }
  // Standing a while longer: it stays there, no next trip was joined on.
  for (let i = 0; i < 300; i++) { expert.update(car); car.step(expert.controls); }
  const end = pointAt(graph.lanes[to.lane], to.s);
  const miss = Math.hypot(car.x - end.x, car.z - end.z);
  console.log(`  ${route.length.toFixed(0)} m in ${t.toFixed(1)} s, stopped ${miss.toFixed(2)} m from the pin, ${expert.trips} trip`);
  assert.equal(expert.trips, 1);
  assert.ok(expert.route === route, 'no trip joined on');
  assert.ok(car.speed < 0.1, 'standing');
  assert.ok(miss < 3, 'on the pin');
});
