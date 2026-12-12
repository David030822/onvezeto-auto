// Solid obstacles (#66): driving into things at 50 km/h ends with the car stopped outside them
// and one crash in the log.
import test from 'node:test';
import assert from 'node:assert/strict';
import { SolidWorld, buildSolidWorld, SOLID } from '../src/sim/solid.js';
import { EventLog } from '../src/sim/events.js';
import { Vehicle, STEP } from '../src/sim/vehicle.js';
import { CAR } from '../src/sim/car-dims.js';
import { carCorners, overlaps } from '../src/sim/obb.js';

const FRONT = CAR.length - CAR.rearOverhang;
const BOUNDS = { minX: -500, maxX: 500, minZ: -500, maxZ: 500 };

// Full throttle at 50 km/h straight east from x = 0 for 4 s, the obstacle about 30 m ahead
// (the parked car's rear bumper at about 32 m).
function ram(setup, { heading = 0, seconds = 4 } = {}) {
  const log = new EventLog(), w = new SolidWorld(setup.bounds || BOUNDS, log);
  setup.add(w);
  const car = new Vehicle({ x: 0, z: 0, heading, speed: 50 / 3.6 });
  let t = 0, maxPen = 0;
  for (let i = 0; i < seconds / STEP; i++) {
    car.step({ throttle: 1 }); t += STEP;
    w.resolve(car, t);
    if (setup.inside) maxPen = Math.max(maxPen, setup.inside(car));
  }
  return { car, log, w, maxPen };
}

test('into a parked car, a tree, a building wall and the map edge: stopped outside, one crash each', () => {
  const parked = { x: 33, z: 0.4, heading: 0.1, speed: 0 };
  const cases = {
    parked: { add: (w) => w.addCar(parked, 'parked 0'),
      inside: (car) => overlaps(carCorners(car.x, car.z, car.heading), carCorners(parked.x, parked.z, parked.heading)) ? 1 : 0 },
    tree: { add: (w) => w.addCircle(30, 0.3, SOLID.trunk, 'tree 0'),
      inside: (car) => new SolidWorld(BOUNDS).circleOut(car, 30, 0.3, SOLID.trunk)?.depth ?? 0 },
    wall: { add: (w) => w.addBox(30, 60, -20, 20, 'building 0'), inside: (car) => Math.max(0, car.x + FRONT - 30) },
    edge: { bounds: { minX: -500, maxX: 30, minZ: -500, maxZ: 500 }, add: () => {}, inside: (car) => Math.max(0, car.x + FRONT - 30) },
  };
  for (const [name, setup] of Object.entries(cases)) {
    const { car, log, maxPen } = ram(setup);
    const crashes = log.list.filter((e) => e.type === 'collision');
    console.log(`  ${name}: stopped at x ${car.x.toFixed(2)} m (front ${(car.x + FRONT).toFixed(2)} m), speed ${car.speed.toFixed(2)} m/s, ` +
      `${crashes.length} crash logged${crashes.length ? ` (${crashes[0].agents.join(' / ')})` : ''}`);
    assert.equal(crashes.length, 1, `${name}: ${JSON.stringify(crashes)}`);
    // Full throttle is still held, so the car creeps against the obstacle and is pushed back.
    assert.ok(car.speed < 0.5, `${name}: still moving at ${car.speed}`);
    assert.ok(car.x + FRONT < 32.5, `${name}: went through`);
    assert.ok(maxPen < 0.3, `${name}: sank ${maxPen} m in`);
  }
});

test('a glancing hit slides along the wall and keeps most of the speed', () => {
  // 15° into a wall along x at z = 6.
  const { car, log } = ram({ add: (w) => w.addBox(-100, 300, 6, 20, 'building 0') }, { heading: 15 * Math.PI / 180, seconds: 1.5 });
  console.log(`  after 1.5 s: speed ${(car.speed * 3.6).toFixed(1)} km/h, x ${car.x.toFixed(1)} m, crashes ${log.counts.collision}`);
  assert.equal(log.counts.collision, 1);
  assert.ok(car.speed * 3.6 > 35, 'slid along');
  const A = carCorners(car.x, car.z, car.heading);
  for (let k = 0; k < 4; k++) assert.ok(A[2 * k + 1] < 6 + 0.05, 'stays out of the wall');
});

test('a person in the way stops the car dead', () => {
  const person = { x: 20, z: 0, heading: Math.PI / 2, speed: 0 };
  const { car, log } = ram({ add: (w) => w.addPerson(person, 'person 0') });
  assert.equal(car.speed < 0.5, true);
  assert.equal(log.counts.collision, 1);
  assert.deepEqual(log.list[0].agents, ['ego', 'person 0']);
});

test('the city: the ego expert never touches anything in 5 minutes', async () => {
  const { runCity } = await import('../src/sim/harness.js');
  const r = await runCity({ seed: 2026, seconds: 300, solid: true });
  console.log(`  ego ${(r.ego.distance / 1000).toFixed(2)} km, solid contacts ${r.solidHits}`);
  assert.equal(r.solidHits, 0);
});

test('after a head-on crash the car can back out in reverse', () => {
  const log = new EventLog(), w = new SolidWorld(BOUNDS, log);
  w.addBox(30, 60, -20, 20, 'building 0');
  const car = new Vehicle({ speed: 50 / 3.6 });
  let t = 0;
  for (let i = 0; i < 180; i++) { car.step({ throttle: 1 }); t += STEP; w.resolve(car, t); }
  const front = car.x + FRONT;
  for (let i = 0; i < 180; i++) { car.step({ throttle: 1, reverse: true }); t += STEP; w.resolve(car, t); }
  console.log(`  pinned with the front at ${front.toFixed(2)} m, backed out to ${(car.x + FRONT).toFixed(2)} m`);
  assert.ok(car.x + FRONT < front - 5);
  assert.equal(log.counts.collision, 1);
});
