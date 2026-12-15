// Bicycle model and speed controller (M2.2, #39).
import test from 'node:test';
import assert from 'node:assert/strict';
import { Vehicle, SpeedController, VEHICLE, STEP } from '../src/sim/vehicle.js';
import { mulberry32 } from '../src/noise.js';

test('constant steer drives a circle of radius L / tan(δ) within 1%', () => {
  for (const frac of [0.25, 0.5, 1, -0.6]) {
    const car = new Vehicle({ speed: 6, steer: frac * VEHICLE.maxSteer });
    const R = VEHICLE.wheelbase / Math.tan(Math.abs(car.steer));
    const ctl = { steer: frac, throttle: 0, brake: 0 };
    // Hold the speed exactly so drag does not matter here; drive two full laps.
    const steps = Math.ceil((2 * 2 * Math.PI * R) / (6 * STEP));
    const xs = [], zs = [];
    for (let i = 0; i < steps; i++) {
      car.speed = 6;
      car.step(ctl);
      xs.push(car.x); zs.push(car.z);
    }
    // Centre: to the right of the start for positive steer (+z when heading east).
    const cz = Math.sign(frac) * R;
    let worst = 0;
    for (let i = 0; i < xs.length; i++) worst = Math.max(worst, Math.abs(Math.hypot(xs[i], zs[i] - cz) - R) / R);
    console.log(`  steer ${frac}: R ${R.toFixed(2)} m, worst radius error ${(worst * 100).toExponential(2)} %`);
    assert.ok(worst < 0.01, `radius error ${worst}`);
  }
});

test('full brake from 40 km/h stops within 1% of v² / (2·7)', () => {
  const v = 40 / 3.6;
  const car = new Vehicle({ speed: v });
  let t = 0;
  while (car.speed > 0 && t < 10) { car.step({ brake: 1 }); t += STEP; }
  const expect = (v * v) / (2 * VEHICLE.brakeDecel);
  console.log(`  stopped in ${car.distance.toFixed(3)} m (expected ${expect.toFixed(3)} m) after ${t.toFixed(2)} s`);
  assert.equal(car.speed, 0);
  assert.ok(Math.abs(car.distance - expect) / expect < 0.01);
  // No reversing: more brake leaves it where it is.
  const x = car.x;
  for (let i = 0; i < 60; i++) car.step({ brake: 1 });
  assert.equal(car.x, x);
  assert.equal(car.speed, 0);
});

test('steering is limited to 35° and by the steering rate', () => {
  const car = new Vehicle({ speed: 5 });
  car.step({ steer: 1 });
  assert.ok(Math.abs(car.steer - VEHICLE.steerRate * STEP) < 1e-12);
  for (let i = 0; i < 200; i++) car.step({ steer: 5 });
  assert.ok(Math.abs(car.steer - VEHICLE.maxSteer) < 1e-12);
});

test('full throttle accelerates at the traction limit and the same controls give the same path', () => {
  const run = () => {
    const rand = mulberry32(42);
    const car = new Vehicle({ x: 10, z: -5, heading: 1 });
    const path = [];
    for (let i = 0; i < 1800; i++) {
      if (i % 30 === 0) var ctl = { steer: rand() * 2 - 1, throttle: rand(), brake: rand() < 0.2 ? rand() : 0 };
      car.step(ctl);
      path.push(car.x, car.z, car.heading, car.speed, car.steer);
    }
    return path;
  };
  assert.deepEqual(run(), run());

  const car = new Vehicle();
  for (let i = 0; i < 60; i++) car.step({ throttle: 1 });
  console.log(`  speed after 1 s at full throttle: ${car.speed.toFixed(3)} m/s`);
  assert.ok(car.speed > 7.3 && car.speed < 7.5);
});

test('electric drive: 0–100 km/h in about 4 s, top speed 200 km/h', () => {
  const car = new Vehicle();
  let t = 0, t100 = null;
  while (t < 120) { car.step({ throttle: 1 }); t += STEP; if (t100 === null && car.speed >= 100 / 3.6) t100 = t; }
  console.log(`  0–100 km/h ${t100.toFixed(2)} s, top speed ${(car.speed * 3.6).toFixed(1)} km/h`);
  assert.ok(t100 > 3.7 && t100 < 4.3);
  assert.ok(car.speed * 3.6 > 190 && car.speed * 3.6 <= 210);
});

test('speed controller: 0 → 11.1 m/s within 6 s, overshoot under 0.3 m/s, holds the speed', () => {
  const target = 40 / 3.6;
  const car = new Vehicle();
  const pid = new SpeedController();
  const ctl = { steer: 0, throttle: 0, brake: 0 };
  let settled = null, peak = 0;
  for (let i = 0; i < 20 * 60; i++) {
    pid.update(target, car.speed, STEP, ctl);
    car.step(ctl);
    const t = (i + 1) * STEP;
    peak = Math.max(peak, car.speed);
    // Settled: within 2% of the target from here on (checked by resetting on leaving the band).
    if (Math.abs(car.speed - target) <= 0.02 * target) { if (settled === null) settled = t; }
    else settled = null;
  }
  const overshoot = peak - target;
  console.log(`  settled (±2%) after ${settled.toFixed(2)} s, overshoot ${overshoot.toFixed(3)} m/s, final ${car.speed.toFixed(3)} m/s`);
  assert.ok(settled !== null && settled < 6);
  assert.ok(overshoot < 0.3);
  assert.ok(Math.abs(car.speed - target) < 0.05);

  // And back down to a stop, without reversing or creeping.
  for (let i = 0; i < 10 * 60; i++) { pid.update(0, car.speed, STEP, ctl); car.step(ctl); }
  assert.equal(car.speed, 0);
  assert.ok(ctl.brake > 0 && ctl.throttle === 0);
});

test('vehicle.js does not import three', async () => {
  const { readFile } = await import('node:fs/promises');
  const src = await readFile(new URL('../src/sim/vehicle.js', import.meta.url), 'utf8');
  assert.ok(!/from\s+['"]three/.test(src));
});

test('manual keys: holding right at 30 km/h turns 90° on a radius under 10 m', async () => {
  globalThis.window ??= { addEventListener() {} };
  const { DriveKeys } = await import('../src/ui/drive-keys.js');
  const keys = new DriveKeys();
  keys.keys.add('arrowright');
  const car = new Vehicle({ speed: 30 / 3.6 });
  let t = 0;
  while (car.heading < Math.PI / 2 && t < 10) {
    const c = keys.update(car.speed, VEHICLE);
    c.throttle = car.speed < 30 / 3.6 ? 0.3 : 0;      // hold the speed
    car.step(c); t += STEP;
  }
  // After a quarter turn from heading east, x is how far the car went before it was heading south.
  console.log(`  90° in ${t.toFixed(2)} s, ${car.x.toFixed(1)} m along, ${car.z.toFixed(1)} m across`);
  assert.ok(car.heading >= Math.PI / 2);
  assert.ok(car.x < 12 && car.z < 12, 'a town corner, not a sweeping curve');
});

test('reverse gear: only from a standstill, capped at 15 km/h, steering mirrored', () => {
  const moving = new Vehicle({ speed: 5 });
  moving.step({ throttle: 1, reverse: true });
  assert.ok(moving.speed > 5, 'reverse is ignored while rolling forwards');
  const car = new Vehicle({ heading: 0 });
  for (let i = 0; i < 300; i++) car.step({ throttle: 1, reverse: true, steer: 1 });
  console.log(`  after 5 s in reverse: ${(car.speed * 3.6).toFixed(1)} km/h, at (${car.x.toFixed(1)}, ${car.z.toFixed(1)}), heading ${(car.heading * 180 / Math.PI).toFixed(0)}°`);
  assert.ok(Math.abs(car.speed * 3.6 + 15) < 0.01, 'capped at 15 km/h backwards');
  const turn = new Vehicle({ heading: 0, steer: VEHICLE.maxSteer });
  for (let i = 0; i < 60; i++) turn.step({ throttle: 0.3, reverse: true, steer: 1 });
  assert.ok(turn.heading < 0 && turn.x < 0, 'backing with the wheels turned right swings the nose left');
  const stopped = new Vehicle({ speed: -3 });
  for (let i = 0; i < 120; i++) stopped.step({ brake: 1 });
  assert.equal(stopped.speed, 0, 'braking stops it and it does not roll forwards');
});

// Keyboard events for DriveKeys without a browser: the listeners it registers, called by hand.
async function keyboard() {
  const on = {};
  globalThis.window = { addEventListener: (type, fn) => { on[type] = fn; } };
  const { DriveKeys } = await import('../src/ui/drive-keys.js');
  const k = new DriveKeys();
  k.active = true;
  const press = (key, repeat = false) => on.keydown({ key, repeat });
  const release = (key) => on.keyup({ key });
  return { k, press, release };
}

test('manual keys: in D ↑ drives and ↓ brakes, also at a standstill (no reverse without R)', async () => {
  const { k, press } = await keyboard();
  assert.equal(k.gear, 'D');
  press('ArrowDown');
  assert.deepEqual([k.update(8, VEHICLE).brake, k.update(8, VEHICLE).reverse], [1, false]);
  assert.deepEqual([k.update(0, VEHICLE).throttle, k.update(0, VEHICLE).brake, k.update(0, VEHICLE).reverse], [0, 1, false]);
  k.keys.clear(); press('ArrowUp');
  assert.deepEqual([k.update(5, VEHICLE).throttle, k.update(5, VEHICLE).brake], [1, 0]);
  // Still rolling backwards in D: ↑ brakes instead of driving the car backwards faster.
  assert.deepEqual([k.update(-2, VEHICLE).throttle, k.update(-2, VEHICLE).brake], [0, 1]);
});

test('gear selector: Shift up and Cmd or Ctrl down through R, N, D; R and D only standing with the brake held', async () => {
  const { k, press, release } = await keyboard();
  // N at any time, with or without the brake.
  press('Meta'); release('Meta'); k.update(0, VEHICLE);
  assert.equal(k.gear, 'N');
  // R needs the brake: refused without it, taken with it.
  press('Control'); k.update(0, VEHICLE);
  assert.equal(k.gear, 'N', 'no R without the brake');
  press('ArrowDown');
  press('Control'); k.update(0, VEHICLE);
  assert.equal(k.gear, 'R');
  press('Control'); k.update(0, VEHICLE);
  assert.equal(k.gear, 'R', 'R is the bottom');
  press('Shift'); press('Shift', true); k.update(0, VEHICLE);
  assert.equal(k.gear, 'N', 'a held key repeats without shifting again');
  press('Shift'); k.update(0, VEHICLE);
  assert.equal(k.gear, 'D');
  press('Shift'); k.update(0, VEHICLE);
  assert.equal(k.gear, 'D', 'D is the top');
  // At 50 km/h, braking, two moves down end in N: R is refused while rolling.
  press('Meta'); press('Meta'); k.update(50 / 3.6, VEHICLE);
  assert.equal(k.gear, 'N');
  // N coasts: ↑ does nothing, ↓ brakes.
  release('ArrowDown'); press('ArrowUp');
  assert.deepEqual([k.update(10, VEHICLE).throttle, k.update(10, VEHICLE).brake], [0, 0]);
  // Rolling back slowly with the brake on, D is refused too: the car must stand.
  release('ArrowUp'); press('ArrowDown');
  press('Shift'); k.update(-0.5, VEHICLE);
  assert.equal(k.gear, 'N');
  // Shift is the free camera's "faster" key: no shifting while the keys do not drive the car.
  k.active = false; press('Shift'); k.active = true; k.update(0, VEHICLE);
  assert.equal(k.gear, 'N');
  // macOS sends no keyup for keys released while Cmd is held: Cmd's keyup forgets them all.
  press('ArrowLeft'); press('Meta'); release('Meta');
  assert.equal(k.keys.size, 0);
});

test('backing out after a crash: R, then ↑ drives backwards up to 15 km/h, ↓ stops, D drives on', async () => {
  const { k, press, release } = await keyboard();
  const car = new Vehicle({ heading: 0 });
  press('ArrowDown'); press('Meta'); press('Meta'); k.update(0, VEHICLE); release('ArrowDown');
  press('ArrowUp');
  for (let i = 0; i < 300; i++) car.step(k.update(car.speed, VEHICLE));
  assert.equal(k.gear, 'R');
  assert.ok(car.x < -5 && Math.abs(car.speed * 3.6 + 15) < 0.01, `backed out to x ${car.x.toFixed(1)} at ${(car.speed * 3.6).toFixed(1)} km/h`);
  release('ArrowUp'); press('ArrowDown');
  for (let i = 0; i < 120; i++) car.step(k.update(car.speed, VEHICLE));
  assert.ok(car.speed === 0, 'braked to a standstill');
  press('Shift'); press('Shift'); k.update(car.speed, VEHICLE); release('ArrowDown'); press('ArrowUp');
  for (let i = 0; i < 60; i++) car.step(k.update(car.speed, VEHICLE));
  assert.equal(k.gear, 'D');
  assert.ok(car.speed > 3, `forwards again at ${(car.speed * 3.6).toFixed(1)} km/h`);
});

test('gear selector: the brake counts as held at the press, even if let go before the next frame', async () => {
  const { k, press, release } = await keyboard();
  // On a slow frame the person presses ↓, Ctrl twice and lets go of ↓ before update() runs.
  press('ArrowDown'); press('Control'); press('Control'); release('ArrowDown');
  k.update(0, VEHICLE);
  assert.equal(k.gear, 'R');
  // The next move without the brake is judged afresh: R → N is allowed, N → D is not.
  press('Shift'); press('Shift'); k.update(0, VEHICLE);
  assert.equal(k.gear, 'N');
});
