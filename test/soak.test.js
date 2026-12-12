// The M3 exit run (#56): the full city for thirty simulated minutes, 30 cars and 50 pedestrians,
// on seeds 1–5 and 2026. No gridlock, and the expert at 0 collisions and 0 red-light runs.
// About 8 s per seed; the same runs are `npm run sim`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { runCity, formatCityRun } from '../src/sim/harness.js';
import { generateCity } from '../src/world/city.js';
import { buildLaneGraph, nearestLane, pointAt } from '../src/world/lanes.js';
import { TrafficLights } from '../src/sim/lights.js';
import { Traffic } from '../src/sim/traffic.js';
import { RoutePlanner } from '../src/sim/route.js';
import { ExpertDriver } from '../src/sim/expert.js';
import { Vehicle, STEP } from '../src/sim/vehicle.js';

for (const seed of [1, 2, 3, 4, 5, 2026]) {
  test(`seed ${seed}: thirty minutes, no gridlock, the expert clean`, async () => {
    const r = await runCity({ seed, seconds: 1800 });
    console.log(`  ${formatCityRun(r)}`);
    assert.equal(r.gridlock, false, `a car stood ${r.longestFreeStop.toFixed(0)} s outside a red light`);
    assert.equal(r.ego.collisions, 0);
    assert.equal(r.ego.redRuns, 0);
    assert.ok(r.ego.maxLateral < 0.6);
    assert.ok(r.meanTrafficSpeed > 3, 'the traffic flows');
  });
}

// The gridlock watch itself: a wait at a red light does not count, any other standstill does.
function egoInTraffic(state) {
  const seed = 2026, city = generateCity(seed), graph = buildLaneGraph(city);
  const lights = new TrafficLights(city, graph);
  lights.signalState = () => state;
  const near = nearestLane(graph, 0, 0, 'road');
  const p = pointAt(graph.lanes[near.lane], near.s);
  const vehicle = new Vehicle({ x: p.x, z: p.z, heading: p.heading });
  const planner = new RoutePlanner(graph, seed);
  const expert = new ExpertDriver(graph, planner);
  expert.start(planner.next(near.lane, near.s));
  const traffic = new Traffic(graph, lights, seed, { count: 0, ego: { vehicle, expert } });
  traffic.setEgoDriven(true);
  return traffic;
}

test('gridlock watch: a red light is not gridlock, a stall is', () => {
  const red = egoInTraffic('red');
  for (let i = 1; i <= 120 / STEP; i++) red.step(i * STEP);
  assert.ok(red.ego.maxStopped > 60, 'stood at the red light');
  assert.ok(red.ego.maxStoppedFree < 1, `counted ${red.ego.maxStoppedFree} s as gridlock`);

  // Green everywhere, but the junction slot is never free: that standstill counts.
  const stall = egoInTraffic('green');
  stall.canEnter = () => false;
  for (let i = 1; i <= 120 / STEP; i++) stall.step(i * STEP);
  assert.ok(stall.ego.maxStoppedFree > 60, `only ${stall.ego.maxStoppedFree} s`);
});
