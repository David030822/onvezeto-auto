// Fast-forward harness (M2.6): the car and the expert driver in the empty city for N simulated
// seconds, as fast as the CPU allows, with no rendering. One function for the Node tests,
// `npm run sim`, and later the data collection of M5 (through onStep).
//
// Lateral error is the distance from the rear axle (the bicycle model's reference point) to the
// route centre-line, measured every 1/60 s step.
import { generateCity } from '../world/city.js';
import { buildLaneGraph, nearestLane, pointAt } from '../world/lanes.js';
import { RoutePlanner } from './route.js';
import { Vehicle, STEP } from './vehicle.js';
import { ExpertDriver } from './expert.js';

/**
 * @param {{seed:number, seconds:number, onStep?:(car:Vehicle, expert:ExpertDriver, t:number)=>void,
 *          graph?:object, now?:()=>number}} opts  graph can be passed in to reuse a built city;
 *   now is the wall clock (performance.now by default) for the speed figure.
 */
export function runExpert({ seed, seconds, onStep = null, graph = null, now = () => performance.now() }) {
  graph = graph || buildLaneGraph(generateCity(seed));
  // Start where the page does: the road lane nearest the city centre, standing still.
  const near = nearestLane(graph, 0, 0, 'road');
  const p = pointAt(graph.lanes[near.lane], near.s);
  const car = new Vehicle({ x: p.x, z: p.z, heading: p.heading });
  const planner = new RoutePlanner(graph, seed);
  const expert = new ExpertDriver(graph, planner);
  expert.start(planner.next(near.lane, near.s));

  const steps = Math.round(seconds / STEP);
  const errors = new Float32Array(steps);
  let maxSpeed = 0, worst = { error: 0, t: 0, speed: 0, x: 0, z: 0 };
  const t0 = now();
  for (let i = 0; i < steps; i++) {
    expert.update(car);
    car.step(expert.controls);
    const e = Math.abs(expert.lateral);
    errors[i] = e;
    if (e > worst.error) worst = { error: e, t: i * STEP, speed: car.speed, x: car.x, z: car.z };
    if (car.speed > maxSpeed) maxSpeed = car.speed;
    if (onStep) onStep(car, expert, (i + 1) * STEP);
  }
  const wall = (now() - t0) / 1000;

  let sum = 0;
  for (let i = 0; i < steps; i++) sum += errors[i];
  const sorted = errors.slice().sort();
  const completed = expert.tripEnds.filter((s) => s <= expert.s).length;
  return {
    seed,
    seconds,
    lateral: { max: worst.error, p95: sorted[Math.floor(0.95 * (steps - 1))], mean: sum / steps },
    worst,
    distance: car.distance,
    meanSpeed: car.distance / seconds,
    maxSpeed,
    routesCompleted: completed,
    junctions: expert.route.junctions.filter((j) => j.s <= expert.s).length,
    speedup: seconds / wall,                 // simulated seconds per wall-clock second
  };
}

/** One line per run, for the console and the PR. */
export function formatRun(r) {
  return `seed ${String(r.seed).padStart(4)}: ${(r.seconds / 60).toFixed(0)} min, ${(r.distance / 1000).toFixed(2)} km, ` +
    `${r.routesCompleted} routes, ${r.junctions} junctions, mean ${(r.meanSpeed * 3.6).toFixed(1)} km/h, top ${(r.maxSpeed * 3.6).toFixed(1)} km/h, ` +
    `lateral max ${r.lateral.max.toFixed(3)} p95 ${r.lateral.p95.toFixed(3)} mean ${r.lateral.mean.toFixed(3)} m, ${Math.round(r.speedup)}× real time`;
}
