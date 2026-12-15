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
import { BIKE } from './bike-dims.js';

const BIKE_R = BIKE.radius;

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

/**
 * The full city (M3.6, M3.7): lights, other cars, parked cars, pedestrians and the ego expert,
 * with the referee (collisions.js) watching. Returns the event log and the ego car's figures.
 * Builds the city's layout (buildings and greenery decide where the parking bays go) but no meshes.
 * @param {{seed:number, seconds:number, cars?:number, people?:number, parked?:boolean,
 *          onStep?:(t:number, ctx:object)=>void, now?:()=>number}} opts
 */
export async function runCity({ seed, seconds, cars = 30, bikes = 0, people = 50, parked = true, solid = true, onStep = null, now = () => performance.now() }) {
  // Loaded here, not at the top: these modules import three for their meshes, and the plain
  // expert harness above should stay usable without it.
  const [{ layoutMarkings }, { layoutBuildings }, { layoutGreenery }, { layoutParking }, { TrafficLights }, { Traffic },
    { Pedestrians }, { CollisionMonitor }, { EventLog }, { buildSolidWorld }, { layoutSigns }] = await Promise.all([
    import('../world/markings.js'), import('../world/buildings.js'), import('../world/greenery.js'), import('../world/parking.js'),
    import('./lights.js'), import('./traffic.js'), import('./pedestrians.js'), import('./collisions.js'), import('./events.js'), import('./solid.js'), import('../world/signs.js')]);
  const city = generateCity(seed), graph = buildLaneGraph(city);
  const { crossings } = layoutMarkings(city);
  const built = layoutBuildings(city), green = layoutGreenery(city, built, crossings);
  const parkedCars = parked ? layoutParking(city, green.objects, crossings).cars : [];
  const lights = new TrafficLights(city, graph);

  const near = nearestLane(graph, 0, 0, 'road');
  const p = pointAt(graph.lanes[near.lane], near.s);
  const car = new Vehicle({ x: p.x, z: p.z, heading: p.heading });
  const planner = new RoutePlanner(graph, seed);
  const expert = new ExpertDriver(graph, planner);
  expert.start(planner.next(near.lane, near.s));

  const log = new EventLog({ keep: 10000 });
  const traffic = new Traffic(graph, lights, seed, { count: cars, bikes, ego: { vehicle: car, expert }, log });
  traffic.setEgoDriven(true);
  const walkers = people ? new Pedestrians(city, crossings, lights, seed, { count: people }) : null;
  if (walkers) traffic.setPeople(walkers);
  const carRecords = traffic.objects.concat([traffic.ego.record]);
  const referee = new CollisionMonitor(log);
  referee.track(car, 'car', 'ego');
  for (const a of traffic.agents) {
    if (a.bike) referee.track(a.record, 'person', `bike ${a.id}`, false, BIKE_R);   // cyclists (M7.3): circles
    else if (!a.ego) referee.track(a.vehicle, 'car', `car ${a.id}`);
  }
  parkedCars.forEach((r, i) => referee.track(r, 'car', `parked ${i}`, true));
  if (walkers) for (const w of walkers.people) referee.track(w.record, 'person', `person ${w.id}`);

  // The ego car is solid against everything (#66); the expert should never need it.
  const walls = solid ? buildSolidWorld({ city, buildings: built.buildings, objects: green.objects,
    posts: layoutSigns(city, graph).map((s, i) => ({ x: s.x, z: s.z, name: `sign ${i}` })),
    parked: parkedCars, agents: traffic.agents, people: walkers ? walkers.people : [], log }) : null;

  const steps = Math.round(seconds / STEP);
  let maxLateral = 0, t = 0;
  // What onStep may look at (M5.2: the demonstration recorder perturbs the ego car through the
  // traffic and reads the expert's labels).
  const ctx = { car, expert, traffic, lights, walkers, graph, city, log };
  const t0 = now();
  for (let i = 0; i < steps; i++) {
    t = (i + 1) * STEP;
    traffic.step(t);
    if (walls) walls.resolve(car, t);
    if (walkers) walkers.step(t, carRecords);
    referee.check(t);
    const e = Math.abs(expert.lateral);
    if (e > maxLateral) maxLateral = e;
    if (onStep) onStep(t, ctx);
  }
  const wall = (now() - t0) / 1000;
  const egoEvents = log.list.filter((e) => e.agents.includes('ego'));
  const stats = traffic.stats();
  const others = log.list.filter((e) => !e.agents.includes('ego'));
  return {
    seed, seconds, log, traffic, walkers,
    ego: {
      collisions: egoEvents.filter((e) => e.type === 'collision').length,
      redRuns: traffic.ego.redRuns,
      nearMisses: egoEvents.filter((e) => e.type === 'nearMiss').length,
      maxLateral,
      trips: expert.tripEnds.filter((s) => s <= expert.s).length,
      distance: car.distance,
      maxStopped: traffic.ego.maxStopped,
      maxStoppedFree: traffic.ego.maxStoppedFree,
    },
    stats,
    counts: { ...log.counts },
    others: {
      collisions: others.filter((e) => e.type === 'collision').length,
      redRuns: others.filter((e) => e.type === 'red').length,
    },
    bikes: { count: traffic.bikes.length, collisions: log.list.filter((e) => e.type === 'collision' && e.agents.some((n) => n.startsWith('bike'))).length,
      distance: traffic.bikes.reduce((d, a) => d + a.vehicle.distance, 0) },
    // Gridlock (#56): any car, the ego car included, standing for over 60 s other than at a red
    // light or in the queue behind one.
    longestFreeStop: Math.max(stats.maxStoppedFree, traffic.ego.maxStoppedFree),
    gridlock: Math.max(stats.maxStoppedFree, traffic.ego.maxStoppedFree) > 60,
    meanTrafficSpeed: stats.distance / Math.max(1, stats.cars) / seconds,
    speedup: seconds / wall,
    solidHits: walls ? walls.hits : 0,
  };
}

/** One line per full-city run, for the console and the PR. */
export function formatCityRun(r) {
  const e = r.ego;
  return `seed ${String(r.seed).padStart(4)}: ${(r.seconds / 60).toFixed(0)} min, ${r.stats.cars} cars, ${r.walkers ? r.walkers.people.length : 0} people | ` +
    `ego ${(e.distance / 1000).toFixed(2)} km, ${e.trips} trips, collisions ${e.collisions}, red ${e.redRuns}, near misses ${e.nearMisses}, lateral max ${e.maxLateral.toFixed(3)} m | ` +
    (r.bikes.count ? `${r.bikes.count} bikes, ${(r.bikes.distance / 1000).toFixed(1)} km, collisions with them ${r.bikes.collisions} | ` : '') +
    `others: collisions ${r.others.collisions}, red ${r.others.redRuns}, near misses ${r.counts.nearMiss - e.nearMisses} | ` +
    `traffic mean ${(r.meanTrafficSpeed * 3.6).toFixed(1)} km/h, longest stop ${r.stats.maxStopped.toFixed(0)} s, outside a red ${r.longestFreeStop.toFixed(0)} s${r.gridlock ? ' GRIDLOCK' : ''} | ` +
    `${Math.round(r.speedup)}× real time`;
}
