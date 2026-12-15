// Safety layer (M5.5, #94) on synthetic scenes: obstacles put straight into the obstacle grid (as
// the depth image would show them) and tracks as the tracker reports them. The car is the
// simulator's bicycle model with its PID; the target it is given is 50 km/h, capped by the layer.
import test from 'node:test';
import assert from 'node:assert/strict';
import { SafetyLayer, ObstacleGrid, SAFETY } from '../src/safety/safety.js';
import { CLASS } from '../src/perception/classes.js';
import { Vehicle, SpeedController, STEP, VEHICLE } from '../src/sim/vehicle.js';
import { CAR } from '../src/sim/car-dims.js';

const FRONT = CAR.length - CAR.rearOverhang;

/** Fills the cells of a box (centre, length along x, width along z) the way depth points would. */
function box(grid, cx, cz, len, wid) {
  for (let x = cx - len / 2; x <= cx + len / 2; x += 0.1) for (let z = cz - wid / 2; z <= cz + wid / 2; z += 0.1) grid.add(x, z, 3);
}

/**
 * Drives along +x from x = 0 at `speed` with target `target`, for `seconds`. Each 0.1 s the
 * scene is redrawn into the obstacle grid around the car (only what lies within the grid, as the
 * camera sees it) and the layer checks; `scene(t, grid, tracks)` fills both.
 */
function drive({ speed, target = speed, seconds, scene }) {
  const car = new Vehicle({ x: 0, z: 0, heading: 0, speed });
  const pid = new SpeedController(), ctl = { steer: 0, throttle: 0, brake: 0 };
  const layer = new SafetyLayer(CAR), grid = new ObstacleGrid(), tracks = [];
  let brakes = 0, capped = 0, minCap = Infinity, t = 0;
  for (let i = 0; i < seconds / STEP; i++, t += STEP) {
    if (i % 6 === 0) {
      grid.clear(); grid.setPose(car); tracks.length = 0;
      scene(t, grid, tracks);
      layer.check({ pose: car, speed: car.speed, steer: 0, obstacles: grid, tracks });
    }
    const goal = layer.limit(target);
    if (goal < target - 0.5) capped++;
    minCap = Math.min(minCap, layer.out.cap);
    pid.update(goal, car.speed, STEP, ctl);
    // Full braking counts above 10 km/h: the last metre of a stop is measured in 0.25 m path steps,
    // so the needed deceleration jumps there and the layer finishes the stop firmly.
    if (layer.out.brake && car.speed > 2.8) brakes++;
    layer.apply(ctl, car.speed, VEHICLE.brakeDecel);
    car.step(ctl);
  }
  return { car, brakes, capped, minCap, layer };
}

test('a stopped car ahead: from 50 km/h the car stops before it', () => {
  const at = 70;                                       // the stopped car's centre, 70 m ahead
  const r = drive({ speed: 50 / 3.6, seconds: 25, scene: (t, grid, tracks) => {
    box(grid, at, 0, 4.6, 1.9);                          // seen once it is within the grid
    tracks.push({ cls: CLASS.car, px: at, pz: 0, vx: 0, vz: 0 });   // tracked from farther out
  } });
  const gap = at - 2.3 - (r.car.x + FRONT);
  console.log(`  stopped ${gap.toFixed(2)} m behind it, speed ${r.car.speed.toFixed(2)} m/s, ${r.brakes} hard-brake steps`);
  assert.ok(r.car.speed < 0.05, 'standing');
  assert.ok(gap > 0.5 && gap < 4, `${gap.toFixed(2)} m behind`);
  assert.equal(r.brakes, 0, 'stopped at a comfortable rate, without the hard brake above 10 km/h');
});

test('the same stopped car seen only by the depth image (no track): stops before it from 30 km/h', () => {
  const at = 50;
  const r = drive({ speed: 30 / 3.6, seconds: 25, scene: (t, grid) => box(grid, at, 0, 4.6, 1.9) });
  const gap = at - 2.3 - (r.car.x + FRONT);
  console.log(`  stopped ${gap.toFixed(2)} m behind it`);
  assert.ok(r.car.speed < 0.05 && gap > 0.5 && gap < 4, `${gap.toFixed(2)} m, ${r.car.speed.toFixed(2)} m/s`);
});

test('a pedestrian stepping into the path triggers braking, and the car does not reach them', () => {
  // 25 m ahead, 4 m to the right, walking left at 1.4 m/s: in the band (±1.25 m) from about 2 s.
  let minGap = Infinity;
  const r = drive({ speed: 40 / 3.6, seconds: 8, scene: (t, grid, tracks) => {
    const pz = 4 - 1.4 * t;
    if (pz > -4) tracks.push({ cls: CLASS.pedestrian, px: 25, pz, vx: 0, vz: -1.4 });
  } });
  // Closest approach: step again, recording the bumper to the walker while they are in the lane.
  const car = new Vehicle({ x: 0, z: 0, heading: 0, speed: 40 / 3.6 });
  const pid = new SpeedController(), ctl = { steer: 0, throttle: 0, brake: 0 }, layer = new SafetyLayer(CAR), tracks = [];
  let braked = false;
  for (let t = 0; t < 8; t += STEP) {
    const pz = 4 - 1.4 * t;
    tracks.length = 0;
    if (pz > -4) tracks.push({ cls: CLASS.pedestrian, px: 25, pz, vx: 0, vz: -1.4 });
    layer.check({ pose: car, speed: car.speed, steer: 0, tracks });
    pid.update(layer.limit(40 / 3.6), car.speed, STEP, ctl);
    if (layer.apply(ctl, car.speed, VEHICLE.brakeDecel)) braked = true;
    car.step(ctl);
    if (Math.abs(pz) < CAR.width / 2 + 0.5) minGap = Math.min(minGap, 25 - (car.x + FRONT));
  }
  console.log(`  capped for ${r.capped} steps, lowest cap ${r.minCap.toFixed(2)} m/s; while the walker was in the lane the bumper stayed ${minGap.toFixed(2)} m short`);
  assert.ok(r.capped > 0 || braked, 'the layer acted');
  assert.ok(minGap > 0.5, 'the car never reached the walker');
});

test('a parked car beside the path and a walker on the pavement change nothing', () => {
  const r = drive({ speed: 40 / 3.6, seconds: 6, scene: (t, grid, tracks) => {
    box(grid, 30, 2.6, 4.6, 1.9);                         // parked: its inner side 1.65 m from our centre line
    box(grid, 45, -2.8, 4.6, 1.9);                        // and one on the other side
    tracks.push({ cls: CLASS.car, px: 30, pz: 2.6, vx: 0, vz: 0 });
    tracks.push({ cls: CLASS.pedestrian, px: 40, pz: 5, vx: 1.4, vz: 0 });   // walking along the pavement
  } });
  console.log(`  capped steps ${r.capped}, hard-brake steps ${r.brakes}, speed at the end ${r.car.speed.toFixed(2)} m/s`);
  assert.equal(r.capped, 0);
  assert.equal(r.brakes, 0);
  assert.ok(r.car.speed > 40 / 3.6 - 0.3);
});

test('a parked car tracked too close to the lane (its near side) does not hold the car when the depth image shows it in its bay', () => {
  // The tracker puts the centre 1.7 m to the right; the car itself stands at 3.2 m (M5 exit run).
  const r = drive({ speed: 30 / 3.6, seconds: 6, scene: (t, grid, tracks) => {
    box(grid, 25, 3.2, 4.6, 1.9);
    tracks.push({ cls: CLASS.car, px: 25, pz: 1.7, vx: 0, vz: 0 });
  } });
  assert.equal(r.capped, 0, 'never capped');
  assert.ok(r.car.speed > 8, `still driving (${r.car.speed.toFixed(2)} m/s)`);
});

test('points over the car (a crown or a signal arm) and kerbs are not obstacles', () => {
  const grid = new ObstacleGrid();
  grid.setPose({ x: 0, z: 0, heading: 0 });
  // A frame looking straight ahead whose pixels hit points at 2.8 m and 0.1 m height, 15 m away.
  // A camera at height y looking along the car's heading (+x): its −z axis is world +x, its x axis
  // world +z (right). Every pixel hits a point 15 m ahead at about the camera's own height.
  const W = 4, H = 2, depth = new Float32Array(W * H).fill(15);
  const cam = (y) => ({ width: W, height: H, depth, tanHalf: Math.tan(0.01), matrix: new Float64Array([0, 0, 1, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, y, 0, 1]) });
  grid.paintFrame(cam(2.8), { x: 0, z: 0, heading: 0 });          // a crown or a signal arm
  assert.equal(grid.count.reduce((a, b) => a + b, 0), 0);
  grid.paintFrame(cam(0.1), { x: 0, z: 0, heading: 0 });          // kerb height
  assert.equal(grid.count.reduce((a, b) => a + b, 0), 0);
  const mid = cam(1.0);
  grid.paintFrame(mid, { x: 0, z: 0, heading: 0 });
  assert.ok(grid.count.reduce((a, b) => a + b, 0) >= W * H - 1, 'points at 1 m count');
});

test('a red head tracked ahead stops the car at its line; a green one does not', () => {
  const car = new Vehicle({ x: 0, z: 0, heading: 0, speed: 50 / 3.6 });
  const pid = new SpeedController(), ctl = { steer: 0, throttle: 0, brake: 0 }, layer = new SafetyLayer(CAR);
  const head = 60;                                      // the post beside the stop line, 60 m ahead
  for (let t = 0; t < 25; t += STEP) {
    layer.check({ pose: car, speed: car.speed, steer: 0, light: { cls: CLASS.red, distance: head - car.x } });
    pid.update(layer.limit(50 / 3.6), car.speed, STEP, ctl);
    layer.apply(ctl, car.speed, VEHICLE.brakeDecel);
    car.step(ctl);
  }
  const line = head - (car.x + FRONT);
  console.log(`  red: stopped with the bumper ${line.toFixed(2)} m before the line`);
  assert.ok(car.speed < 0.05 && line > 0 && line < SAFETY.lineGap + 1.5, `${line.toFixed(2)} m`);
  const green = new SafetyLayer(CAR).check({ pose: { x: 0, z: 0, heading: 0 }, speed: 13, steer: 0, light: { cls: CLASS.green, distance: 30 } });
  assert.equal(green.cap, Infinity);
});

test('the band follows the steering: an obstacle on the inside of a curve counts, one straight ahead does not', () => {
  const layer = new SafetyLayer(CAR), grid = new ObstacleGrid();
  grid.setPose({ x: 0, z: 0, heading: 0 });
  // Steering right at 0.2 rad: 14 m radius at the wheels, 19 m after the lane-keeping dead band.
  const steer = 0.2, R = 1 / (Math.tan(steer) / CAR.wheelbase - SAFETY.straightK);
  const ang = 0.8, ax = R * Math.sin(ang), az = R * (1 - Math.cos(ang));
  box(grid, ax + Math.cos(ang) * FRONT, az + Math.sin(ang) * FRONT, 1, 1);
  const curved = layer.check({ pose: { x: 0, z: 0, heading: 0 }, speed: 8, steer, obstacles: grid });
  assert.equal(curved.cause, 'obstacle', 'the obstacle on the arc is found');
  const grid2 = new ObstacleGrid();
  grid2.setPose({ x: 0, z: 0, heading: 0 });
  box(grid2, 25, 0, 1, 1);                              // straight ahead, off the curve
  const off = layer.check({ pose: { x: 0, z: 0, heading: 0 }, speed: 8, steer, obstacles: grid2 });
  assert.equal(off.cause, null, 'straight ahead is not on the path');
});

test('lane keeping does not bend the band onto the kerb, and a turn ends in a straight line', () => {
  const layer = new SafetyLayer(CAR), pose = { x: 0, z: 0, heading: 0 };
  // A lamp post 0.5 m behind the kerb of a 3.5 m lane: 2.25 m right of the lane centre, 20 m ahead.
  // A 1° correction held as an arc would put the band on it (2.4 m off at 20 m).
  const grid = new ObstacleGrid();
  grid.setPose(pose);
  box(grid, 20, 2.25, 0.3, 0.3);
  const keep = layer.check({ pose, speed: 11, steer: 0.035, obstacles: grid });
  assert.equal(keep.cause, null, `lamp post flagged at ${keep.distance} m`);
  // A right turn at 0.4 rad (a junction): after the quarter circle the band runs straight on,
  // along the new heading, and finds what is there, not what a full circle would reach.
  const turn = layer.check({ pose, speed: 4, steer: 0.4, obstacles: null });
  const a = layer.axle(40, { f: 0, r: 0, dh: 0 });
  assert.ok(Math.abs(a.dh - Math.PI / 2) < 1e-9, `heading change ${a.dh}`);
  const R = 1 / turn.curvature;
  assert.ok(Math.abs(a.f - R) < 1e-6 && Math.abs(a.r - (R + 40 - (Math.PI / 2) * R)) < 1e-6, JSON.stringify(a));
});

// The guardian under a person (M6.1, #104): the throttle held to the floor, no speed controller.
function floored({ speed, seconds, scene, light = () => null }) {
  const car = new Vehicle({ x: 0, z: 0, heading: 0, speed });
  const ctl = { steer: 0, throttle: 0, brake: 0 };
  const layer = new SafetyLayer(CAR), grid = new ObstacleGrid(), tracks = [];
  let acted = 0, t = 0;
  for (let i = 0; i < seconds / STEP; i++, t += STEP) {
    if (i % 6 === 0) {
      grid.clear(); grid.setPose(car); tracks.length = 0;
      scene(t, grid, tracks);
      layer.check({ pose: car, speed: car.speed, steer: 0, obstacles: grid, tracks, light: light(car) });
    }
    ctl.throttle = 1; ctl.brake = 0;                    // the bad driver
    if (layer.guard(ctl, car.speed, VEHICLE.brakeDecel)) acted++;
    car.step(ctl);
  }
  return { car, acted };
}

test('guardian: full throttle at a stopped car from 50 km/h stops short of it and holds', () => {
  const at = 60;
  const r = floored({ speed: 50 / 3.6, seconds: 20, scene: (t, grid, tracks) => {
    box(grid, at, 0, 4.6, 1.9);
    tracks.push({ cls: CLASS.car, px: at, pz: 0, vx: 0, vz: 0 });
  } });
  const gap = at - 2.3 - (r.car.x + FRONT);
  console.log(`  stopped ${gap.toFixed(2)} m behind it with the throttle held, ${r.acted} steps overridden`);
  assert.ok(r.car.speed < 0.05, `standing (${r.car.speed.toFixed(2)} m/s)`);
  assert.ok(gap > 0.3 && gap < 4, `${gap.toFixed(2)} m behind`);
});

test('guardian: full throttle at a pedestrian seen only in the depth image, from 30 km/h', () => {
  const at = 30;
  const r = floored({ speed: 30 / 3.6, seconds: 15, scene: (t, grid) => box(grid, at, 0, 0.5, 0.5) });
  const gap = at - 0.25 - (r.car.x + FRONT);
  assert.ok(r.car.speed < 0.05 && gap > 0.3, `${gap.toFixed(2)} m short, ${r.car.speed.toFixed(2)} m/s`);
});

test('guardian: full throttle at a red light stops before the line, and drives on at green', () => {
  const head = 50;                                      // the head stands beside the stop line
  let red = true;
  const r = floored({ speed: 50 / 3.6, seconds: 15, scene: () => {},
    light: (car) => ({ cls: red ? CLASS.red : CLASS.green, distance: head - car.x }) });
  const front = r.car.x + FRONT;
  console.log(`  stopped with the bumper ${(head - front).toFixed(2)} m before the head`);
  assert.ok(r.car.speed < 0.05, 'standing');
  assert.ok(front < head && front > head - 4, `bumper at ${front.toFixed(2)} m`);
  red = false;
  const layer = new SafetyLayer(CAR);
  layer.check({ pose: r.car, speed: 0, steer: 0, light: { cls: CLASS.green, distance: head - r.car.x } });
  const ctl = { steer: 0, throttle: 1, brake: 0 };
  assert.equal(layer.guard(ctl, 0, VEHICLE.brakeDecel), false, 'green: the person drives');
  assert.equal(ctl.throttle, 1);
});

test('guardian: a car parked beside the path changes nothing', () => {
  const r = floored({ speed: 50 / 3.6, seconds: 6, scene: (t, grid, tracks) => {
    box(grid, 40, 2.6, 4.6, 1.9);                       // a parking bay to the right
    tracks.push({ cls: CLASS.car, px: 40, pz: 2.6, vx: 0, vz: 0 });
  } });
  assert.equal(r.acted, 0);
  assert.ok(r.car.x > 70, `drove on to ${r.car.x.toFixed(1)} m`);
});

test('limiter: no throttle at the posted limit, a gentle brake well above it, nothing below', () => {
  const layer = new SafetyLayer(CAR), lim = 50 / 3.6;
  const ctl = { throttle: 1, brake: 0 };
  assert.equal(layer.limitSpeed(ctl, lim - 2, lim), false);
  assert.equal(ctl.throttle, 1);
  assert.equal(layer.limitSpeed(ctl, lim, lim), true);
  assert.deepEqual(ctl, { throttle: 0, brake: 0 });
  ctl.throttle = 1;
  layer.limitSpeed(ctl, lim + 3, lim);
  assert.deepEqual(ctl, { throttle: 0, brake: SAFETY.limitBrake });
  // Floored from 30 km/h for 10 s: the car settles at the limit.
  const car = new Vehicle({ x: 0, z: 0, heading: 0, speed: 30 / 3.6 }), c = { steer: 0, throttle: 0, brake: 0 };
  let top = 0;
  for (let t = 0; t < 10; t += STEP) { c.throttle = 1; c.brake = 0; layer.limitSpeed(c, car.speed, lim); car.step(c); top = Math.max(top, car.speed); }
  assert.ok(top < lim + 0.3 && car.speed > lim - 0.5, `top ${(top * 3.6).toFixed(1)} km/h, end ${(car.speed * 3.6).toFixed(1)} km/h`);
});

test('a red head seen only now and then still stops the car; green or passing the place frees it', () => {
  const head = 40;
  // Perception sees the head in one check of five (every 0.5 s), as when it flickers.
  let k = 0;
  const seen = (car) => (k++ % 5 === 0 ? { cls: CLASS.red, distance: head - car.x } : null);
  const r = floored({ speed: 40 / 3.6, seconds: 12, scene: () => {}, light: seen });
  // floored() passes no time, so there is no memory; the same run with the time given:
  const car = new Vehicle({ x: 0, z: 0, heading: 0, speed: 40 / 3.6 }), layer = new SafetyLayer(CAR), ctl = { steer: 0, throttle: 0, brake: 0 };
  let t = 0;
  k = 0;
  for (let i = 0; i < 12 / STEP; i++, t += STEP) {
    if (i % 6 === 0) layer.check({ pose: car, speed: car.speed, steer: 0, light: seen(car), t });
    ctl.throttle = 1; ctl.brake = 0;
    layer.guard(ctl, car.speed, VEHICLE.brakeDecel);
    car.step(ctl);
  }
  const front = car.x + FRONT;
  console.log(`  without memory the bumper ended at ${(r.car.x + FRONT).toFixed(1)} m; with it ${front.toFixed(2)} m, the head at ${head} m`);
  assert.ok(r.car.x + FRONT > head, 'without the time (no memory) it runs the light');
  assert.ok(car.speed < 0.05 && front < head && front > head - 4, `bumper ${front.toFixed(2)} m, ${car.speed.toFixed(2)} m/s`);
  // Standing there with the head out of sight, it stays; a green head frees it at once.
  layer.check({ pose: car, speed: 0, steer: 0, light: null, t: t + SAFETY.redHold - 1 });
  assert.equal(layer.out.cause, 'red', 'held while standing');
  layer.check({ pose: car, speed: 0, steer: 0, light: { cls: CLASS.green, distance: head - car.x }, t: t + 21 });
  assert.equal(layer.out.cap, Infinity);
  layer.check({ pose: car, speed: 0, steer: 0, light: null, t: t + 22 });
  assert.equal(layer.out.cap, Infinity, 'green forgot the red');
  // Moving, the memory lasts redMemory s.
  layer.check({ pose: { x: 0, z: 0, heading: 0 }, speed: 10, steer: 0, light: { cls: CLASS.red, distance: 60 }, t: 100 });
  layer.check({ pose: { x: 10, z: 0, heading: 0 }, speed: 10, steer: 0, light: null, t: 101 });
  assert.equal(layer.out.cause, 'red');
  layer.check({ pose: { x: 20, z: 0, heading: 0 }, speed: 10, steer: 0, light: null, t: 100 + SAFETY.redMemory + 0.5 });
  assert.equal(layer.out.cause, null);
});

test('reversing at full throttle towards a wall: the guardian behind stops the car short of it', async () => {
  const { reversedCar, backwards, REVERSE } = await import('../src/safety/safety.js');
  // The car faces +x and reverses towards −x; a wall across the path 10 m behind the rear axle.
  const wallX = -10;
  for (const steerKey of [0, 0.3]) {
    const car = new Vehicle({ x: 0, z: 0, heading: 0, speed: 0 });
    const layer = new SafetyLayer(reversedCar(CAR), REVERSE), grid = new ObstacleGrid(), back = { x: 0, z: 0, heading: 0, speed: 0, steer: 0 };
    const ctl = { steer: steerKey, throttle: 1, brake: 0, reverse: true };
    let acted = 0, minGap = Infinity;
    for (let i = 0; i < 12 / STEP; i++) {
      backwards(car, car.speed, car.steer, back);
      if (i % 6 === 0) {
        grid.clear(); grid.setPose(back);
        for (let z = -6; z <= 6; z += 0.1) for (let x = wallX - 0.15; x <= wallX + 0.15; x += 0.1) grid.add(x, z, 3);
        layer.check({ pose: back, speed: back.speed, steer: back.steer, obstacles: grid });
      }
      ctl.steer = steerKey; ctl.throttle = 1; ctl.brake = 0; ctl.reverse = true;
      if (layer.guard(ctl, back.speed, VEHICLE.brakeDecel)) acted++;
      car.step(ctl);
      // The rear bumper's corners against the wall's face.
      const c = Math.cos(car.heading), s = Math.sin(car.heading);
      for (const side of [-1, 1]) {
        const bx = car.x - CAR.rearOverhang * c - side * (CAR.width / 2) * s;
        minGap = Math.min(minGap, bx - (wallX + 0.15));
      }
    }
    console.log(`  reversing, steer ${steerKey}: stopped ${minGap.toFixed(2)} m from the wall, ${acted} guarded steps, speed ${car.speed.toFixed(2)} m/s`);
    assert.ok(Math.abs(car.speed) < 0.05, 'standing');
    assert.ok(minGap > 0.2 && minGap < 1.2, `${minGap.toFixed(2)} m from the wall`);
    assert.ok(acted > 0);
  }
});

test('signalled junction from the map: no head seen, the car stops at the line; seen green, it drives through', () => {
  const line = 45;                                      // the stop line from the sat-nav; the head stands beside it
  const head = (cls) => [{ cls, px: line, pz: 2.65, vx: 0, vz: 0 }];   // on the kerb, right of the lane
  const run = (seen, seconds = 12) => {
    const car = new Vehicle({ x: 0, z: 0, heading: 0, speed: 50 / 3.6 }), layer = new SafetyLayer(CAR);
    const ctl = { steer: 0, throttle: 0, brake: 0 };
    let t = 0;
    for (let i = 0; i < seconds / STEP; i++, t += STEP) {
      if (i % 6 === 0) layer.check({ pose: car, speed: car.speed, steer: 0, tracks: seen(car, t), t, signal: line - car.x });
      ctl.throttle = 1; ctl.brake = 0;
      layer.guard(ctl, car.speed, VEHICLE.brakeDecel);
      car.step(ctl);
    }
    return { car, layer, t };
  };
  // Perception never sees the head: the car stops with the bumper just before the line.
  const blind = run(() => []);
  const front = blind.car.x + FRONT;
  console.log(`  unseen head: stopped with the bumper ${(line - front).toFixed(2)} m before the line`);
  assert.ok(blind.car.speed < 0.05, `standing (${blind.car.speed.toFixed(2)} m/s)`);
  assert.ok(front < line && front > line - 1.5, `bumper at ${front.toFixed(2)} m`);
  assert.equal(blind.layer.out.cause, 'signal');
  // Standing there, a green head (seen from the line, as the wide camera does from 3 m) frees it.
  blind.layer.check({ pose: blind.car, speed: 0, steer: 0, tracks: head(CLASS.green), t: blind.t + 1, signal: line - blind.car.x });
  assert.equal(blind.layer.out.cap, Infinity, 'green seen: free');
  blind.layer.check({ pose: blind.car, speed: 0, steer: 0, t: blind.t + 1.5, signal: line - blind.car.x });
  assert.equal(blind.layer.out.cap, Infinity, 'and it stays free when the head drops out of view');
  // Seen green once at 25 m (and never again), the car keeps its speed through.
  let once = false;
  const green = run((car) => {
    if (once || line - car.x > 25) return [];
    once = true;
    return head(CLASS.green);
  }, 4);
  console.log(`  seen green once at 25 m: through the line, ${green.car.x.toFixed(0)} m on after 4 s`);
  assert.ok(green.car.x + FRONT > line + 5, 'through the junction');
  // Green heads that are not this line's do not count: the next junction's, and a cross street's
  // standing side-on at the left corner (the first browser runs read those).
  const other = run(() => [{ cls: CLASS.green, px: line + 30, pz: 2.65 }, { cls: CLASS.green, px: line + 1, pz: -6 }]);
  assert.ok(other.car.speed < 0.05 && other.car.x + FRONT < line, 'other heads are not this line\'s');
});

test('signalled junction: a red head after green takes the green back; two cycles unseen at the line, the person is let go', () => {
  const layer = new SafetyLayer(CAR), pose = { x: 0, z: 0, heading: 0 };
  const head = (cls) => [{ cls, px: 30, pz: 2.65 }];
  layer.check({ pose, speed: 8, steer: 0, tracks: head(CLASS.green), t: 0, signal: 30 });
  assert.equal(layer.out.cause, null, 'green');
  layer.check({ pose, speed: 8, steer: 0, tracks: head(CLASS.red), light: { cls: CLASS.red, distance: 30 }, t: 1, signal: 30 });
  assert.ok(layer.out.cause === 'red' || layer.out.cause === 'signal', `red: held (${layer.out.cause})`);
  layer.check({ pose, speed: 8, steer: 0, light: null, t: 1 + SAFETY.redMemory + 1, signal: 30 });
  assert.equal(layer.out.cause, 'signal', 'red memory over: the line still holds it');
  // Standing at the line, nothing seen: held for signalGiveUp s, then let go once and counted.
  const at = { x: 30 - FRONT - 0.5, z: 0, heading: 0 };
  layer.check({ pose: at, speed: 0, steer: 0, light: null, t: 10, signal: 0.5 + FRONT });
  layer.check({ pose: at, speed: 0, steer: 0, light: null, t: 10 + SAFETY.signalGiveUp - 1, signal: 0.5 + FRONT });
  assert.equal(layer.out.cause, 'signal');
  layer.check({ pose: at, speed: 0, steer: 0, light: null, t: 10 + SAFETY.signalGiveUp + 1, signal: 0.5 + FRONT });
  assert.equal(layer.out.cause, null);
  assert.equal(layer.gaveUp, 1);
  // Without the time (the network's checks in M5) the map's line does nothing.
  const plain = new SafetyLayer(CAR);
  plain.check({ pose, speed: 8, steer: 0, signal: 10 });
  assert.equal(plain.out.cause, null);
});

test('signalled junction with the map\'s posts: a head counts only when its nearest post is this lane\'s', () => {
  const posts = new Float64Array([30, 2.65, 33, 7, 37, -2.65, 27, -7]);   // ours first, then the cross streets' and the far side's
  const at = (px, pz, cls = CLASS.green) => [{ cls, px, pz }];
  const pose = { x: 0, z: 0, heading: 0 };
  const layer = new SafetyLayer(CAR);
  layer.check({ pose, speed: 10, steer: 0, tracks: at(32.4, 6.1), t: 0, signal: 30, signalHeads: posts });
  assert.equal(layer.out.cause, 'signal', 'a green beside the cross street\'s post is not ours');
  layer.check({ pose, speed: 10, steer: 0, tracks: at(31.2, 3.4), t: 0.1, signal: 30, signalHeads: posts });
  assert.equal(layer.out.cause, null, 'ours, 1.4 m off its post');
  layer.check({ pose, speed: 10, steer: 0, tracks: at(29.5, 2.4, CLASS.red), t: 0.2, signal: 30, signalHeads: posts });
  assert.notEqual(layer.out.cap, Infinity, 'red at our post takes it back');
});

test('with the map of posts, a red read away from this lane\'s post does not stop the car', () => {
  const posts = new Float64Array([30, 2.65, 33, 7]);
  const pose = { x: 0, z: 0, heading: 0 };
  const layer = new SafetyLayer(CAR);
  // No signalled junction ahead on the map: a red "head" (a sign's ring) changes nothing.
  layer.check({ pose, speed: 10, steer: 0, tracks: [{ cls: CLASS.red, px: 20, pz: 3 }], light: { cls: CLASS.red, distance: 20 }, t: 0, mapped: true });
  assert.equal(layer.out.cause, null, 'no lights on the map here');
  // A junction ahead, seen green at our post, and a red read on a tree beside the road: drives on.
  layer.check({ pose, speed: 10, steer: 0, tracks: [{ cls: CLASS.green, px: 30, pz: 2.8 }, { cls: CLASS.red, px: 22, pz: 4 }], t: 1, signal: 30, signalHeads: posts, mapped: true });
  assert.equal(layer.out.cause, null, 'the red is not at our post');
  // Red at our post: stops.
  layer.check({ pose, speed: 10, steer: 0, tracks: [{ cls: CLASS.red, px: 30.4, pz: 2.5 }], t: 2, signal: 30, signalHeads: posts, mapped: true });
  assert.equal(layer.out.cause, 'red');
});

// A person stepping off the kerb (M7, the walker scene of the M6.2 exit run). Perception sees
// them from `seenFrom` s after they step off, at most every `every`-th check; a track younger than
// SAFETY.pedSettle has no velocity yet (as Tracker.forSafety passes it), an older one the true one.
function kerbWalker({ speed, seenFrom, every = 1, lateral = 3.25, walk = 1.4, seconds = 6, o = SAFETY }) {
  const meet = lateral / walk;                          // s until they reach our centre line
  const crossX = FRONT + speed * meet;                  // where the bumper would be then
  const car = new Vehicle({ x: 0, z: 0, heading: 0, speed });
  const ctl = { steer: 0, throttle: 0, brake: 0 }, layer = new SafetyLayer(CAR, o), grid = new ObstacleGrid();
  const tr = { cls: CLASS.pedestrian, x: 0, z: 0, px: 0, pz: 0, vx: 0, vz: 0, first: -1, last: -1 }, tracks = [];
  let minGap = Infinity, firstAct = null, checks = 0;
  for (let t = 0; t < seconds; t += STEP) {
    const wz = lateral - Math.min(walk * t, lateral + 5);
    if (Math.round(t / STEP) % 6 === 0) {
      tracks.length = 0;
      grid.clear(); grid.setPose(car);
      if (Math.abs(wz) < 8) box(grid, crossX, wz, 0.5, 0.5);   // the depth image sees them throughout
      if (t >= seenFrom && checks++ % every === 0) {
        if (tr.first < 0) tr.first = t;
        tr.last = t; tr.x = tr.px = crossX; tr.z = tr.pz = wz;
        const settled = t - tr.first >= o.pedSettle;
        tr.vz = settled ? -walk : 0;
      }
      if (tr.first >= 0 && t - tr.last < 0.5) tracks.push(tr);
      layer.check({ pose: car, speed: car.speed, steer: 0, obstacles: grid, tracks });
    }
    ctl.throttle = 1; ctl.brake = 0;                    // the bad driver, held at the posted limit (the limiter)
    layer.limitSpeed(ctl, car.speed, speed);
    if (layer.guard(ctl, car.speed, VEHICLE.brakeDecel) && firstAct === null) firstAct = t;
    car.step(ctl);
    if (Math.abs(wz) < CAR.width / 2 + 0.3) minGap = Math.min(minGap, crossX - 0.3 - (car.x + FRONT));
  }
  return { minGap, firstAct, car };
}

test('guardian: a person seen stepping off the kerb 20 m ahead of a car at 50 km/h is not reached', () => {
  // Seen from 0.8 s after they step off (the bumper 21 m from their crossing, they 2.1 m from our
  // centre line): before M7 the guardian waited until they were in the band, at about 16 m.
  const r = kerbWalker({ speed: 50 / 3.6, seenFrom: 0.8 });
  console.log(`  guardian acted ${r.firstAct.toFixed(1)} s after they stepped off; the bumper stayed ${r.minGap.toFixed(2)} m short`);
  assert.ok(r.minGap > 0.3, `${r.minGap.toFixed(2)} m`);
  // The same person seen only every other frame (as perception does at 20 m) is still not reached.
  const sparse = kerbWalker({ speed: 50 / 3.6, seenFrom: 0.8, every: 2 });
  assert.ok(sparse.minGap > 0.3, `seen every other frame: ${sparse.minGap.toFixed(2)} m`);
  // Before M7 (a new track taken as standing where seen): the guardian acts only once they are in the band.
  const before = kerbWalker({ speed: 50 / 3.6, seenFrom: 0.8, o: { ...SAFETY, pedWalk: 0 } });
  console.log(`  without the reach: acted ${before.firstAct.toFixed(1)} s after they stepped off, bumper ${before.minGap.toFixed(2)} m short`);
  assert.ok(before.minGap < r.minGap, 'the reach is what keeps the car short');
});

test('guardian: a new sighting on the far pavement, or a person standing at the kerb for a while, does not slow the car', () => {
  for (const [name, tr] of [
    // Newly seen across the oncoming lane: 5.5 m to the left, farther than pedReach can take them.
    ['far pavement', { cls: CLASS.pedestrian, x: 30, z: -5.5, px: 30, pz: -5.5, vx: 0, vz: 0, first: 0, last: 0 }],
    // Standing at the kerb on our side, tracked for a second (settled, no velocity).
    ['standing at the kerb', { cls: CLASS.pedestrian, x: 30, z: 3.25, px: 30, pz: 3.25, vx: 0, vz: 0, first: -1, last: 0 }],
  ]) {
    const layer = new SafetyLayer(CAR);
    const out = layer.check({ pose: { x: 0, z: 0, heading: 0 }, speed: 50 / 3.6, steer: 0, tracks: [tr] });
    assert.equal(out.cap, Infinity, `${name}: cap ${out.cap}`);
  }
  // A person newly seen at the kerb on our side: 30 m ahead, a firm stop still fits at 50 km/h and
  // nothing changes; 22 m ahead it no longer would if they stepped out, and the guardian acts.
  const at = (x) => new SafetyLayer(CAR).check({ pose: { x: 0, z: 0, heading: 0 }, speed: 50 / 3.6, steer: 0,
    tracks: [{ cls: CLASS.pedestrian, x, z: 3.25, px: x, pz: 3.25, vx: 0, vz: 0, first: 0, last: 0 }] });
  const far = at(30), near = { ...at(22) };
  console.log(`  new at the kerb, 50 km/h: 30 m ahead cap ${(far.cap * 3.6).toFixed(0)} km/h; 22 m ahead cap ${(near.cap * 3.6).toFixed(0)} km/h, full brake ${near.brake}`);
  assert.ok(far.cap > 50 / 3.6 && !far.brake, `30 m: cap ${far.cap}`);
  assert.equal(near.cause, 'pedestrian');
  assert.ok(near.cap < 50 / 3.6, `22 m: cap ${near.cap}`);
  // The network's own layer (mayStep off) takes the same sighting as standing where seen: no cap.
  const net = new SafetyLayer(CAR).check({ pose: { x: 0, z: 0, heading: 0 }, speed: 50 / 3.6, steer: 0, mayStep: false,
    tracks: [{ cls: CLASS.pedestrian, x: 22, z: 3.25, px: 22, pz: 3.25, vx: 0, vz: 0, first: 0, last: 0 }] });
  assert.equal(net.cap, Infinity);
});
