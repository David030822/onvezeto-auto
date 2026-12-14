// Lane-departure nudge (M6.4, #107) on synthetic paint: lines drawn as the camera's flat, bright
// points would land, around a car driven by the simulator's bicycle model.
import test from 'node:test';
import assert from 'node:assert/strict';
import { LaneKeep, LANE_KEEP } from '../src/safety/lane-keep.js';
import { Vehicle, STEP, VEHICLE } from '../src/sim/vehicle.js';
import { CAR } from '../src/sim/car-dims.js';

const LANE = 3.5, HALF = CAR.width / 2;

/** A 12 cm line along x at z = zc: solid, or dashed 3 m on / 5 m off. */
function line(lk, car, zc, dashed = false) {
  const x0 = Math.floor(car.x) - 2, x1 = car.x + 20;
  for (let x = x0; x < x1; x += 0.05) {
    if (dashed && ((x % 8) + 8) % 8 >= 3) continue;
    for (let dz = -0.06; dz <= 0.06; dz += 0.02) lk.add(x, zc + dz);
  }
}

/** A zebra: 0.5 m stripes across the road at x0…x0+4. */
function zebra(lk, x0) {
  for (let z = -LANE; z < LANE; z += 1) for (let zz = z; zz < z + 0.5; zz += 0.04) for (let x = x0; x < x0 + 4; x += 0.05) lk.add(x, zz);
}

/**
 * Drives along +x in a lane centred on z = 0 (a dashed centre line at −1.75, a solid divider at
 * +1.75) at 50 km/h, heading `drift` rad to the right, the person's steering `steer` throughout.
 * Returns the deepest the right front wheel's edge went past the divider's centre (m) and the
 * largest nudge.
 */
function drive({ drift = 0.02, steer = 0, seconds = 6, indicator = 0, keep = true, extra = null, divider = true }) {
  const car = new Vehicle({ x: 0, z: 0, heading: drift, speed: 50 / 3.6 });
  const lk = new LaneKeep(CAR, VEHICLE);
  lk.indicator = indicator;
  let over = -Infinity, nudge = 0, t = 0, active = 0;
  for (let i = 0; i < seconds / STEP; i++, t += STEP) {
    if (i % 6 === 0) {
      lk.begin(car);
      line(lk, car, -LANE / 2, true);
      if (divider) line(lk, car, LANE / 2);
      if (extra) extra(lk, car);
      lk.end(t);
    }
    const s = keep ? lk.update(car, car.speed, steer, t, STEP) : steer;
    if (lk.out.active) active++;
    nudge = Math.max(nudge, Math.abs(lk.nudge));
    car.step({ steer: s, throttle: 0.2, brake: 0 });
    // The right front wheel: wheelbase ahead of the rear axle, half the width to the right.
    const fz = car.z + CAR.wheelbase * Math.sin(car.heading) + HALF * Math.cos(car.heading);
    over = Math.max(over, fz - LANE / 2);
  }
  return { over, nudge, active, car, lk };
}

test('the fit finds both lines from the paint, dashed and solid', () => {
  const lk = new LaneKeep(CAR, VEHICLE);
  const car = { x: 10, z: 0.3, heading: 0.05 };
  lk.begin(car); line(lk, car, -LANE / 2, true); line(lk, car, LANE / 2); lk.end(0);
  const ln = { offset: 0, slope: 0 };
  assert.ok(lk.lineNow(1, car, 0, ln), 'right line found');
  // In the car's frame the divider is 1.75 − 0.3 to the right, at a slope of −tan(0.05).
  assert.ok(Math.abs(ln.offset - (LANE / 2 - 0.3) / Math.cos(0.05)) < 0.06, `offset ${ln.offset}`);
  assert.ok(Math.abs(ln.slope + Math.tan(0.05)) < 0.01, `slope ${ln.slope}`);
  assert.ok(lk.lineNow(-1, car, 0, ln), 'left (dashed) line found');
  assert.ok(Math.abs(ln.offset + (LANE / 2 + 0.3) / Math.cos(0.05)) < 0.1, `offset ${ln.offset}`);
  assert.equal(lk.lineNow(1, car, LANE_KEEP.keep + 0.1, ln), null, 'a line is forgotten after `keep` s');
});

test('drifting towards a line: the nudge steers back before the wheel crosses it', () => {
  const off = drive({ keep: false });
  const on = drive({});
  console.log(`  without: ${off.over.toFixed(2)} m over; with: ${on.over.toFixed(2)} m, nudge at most ${(on.nudge * 100).toFixed(1)}% of lock`);
  assert.ok(off.over > 0.5, 'without the nudge the car drifts over the line');
  assert.ok(on.over < 0, `with it the wheel stays inside (${on.over.toFixed(2)} m)`);
  assert.ok(on.nudge > 0 && on.nudge <= LANE_KEEP.maxNudge + 1e-9, 'a small correction, within the cap');
  assert.ok(Math.abs(on.car.heading) < 0.02, 'and the car ends up running along the lane');
  // A steeper drift (2.3°) and a slow one (0.6°) at 50 km/h.
  for (const drift of [0.04, 0.01]) {
    const r = drive({ drift, seconds: 10 });
    console.log(`  drift ${drift} rad: ${r.over.toFixed(2)} m, nudge at most ${(r.nudge * 100).toFixed(1)}% of lock`);
    assert.ok(r.over < 0, `drift ${drift}: ${r.over.toFixed(2)} m over`);
  }
});

test('the same drift to the left is corrected to the right', () => {
  const car = new Vehicle({ x: 0, z: 0, heading: -0.02, speed: 50 / 3.6 });
  const lk = new LaneKeep(CAR, VEHICLE);
  let worst = -Infinity;
  for (let i = 0, t = 0; i < 6 / STEP; i++, t += STEP) {
    if (i % 6 === 0) { lk.begin(car); line(lk, car, -LANE / 2, true); line(lk, car, LANE / 2); lk.end(t); }
    car.step({ steer: lk.update(car, car.speed, 0, t, STEP), throttle: 0.2, brake: 0 });
    const fz = car.z + CAR.wheelbase * Math.sin(car.heading) - HALF * Math.cos(car.heading);
    worst = Math.max(worst, -LANE / 2 - fz);
  }
  assert.ok(worst < 0, `left wheel ${worst.toFixed(2)} m over the centre line`);
});

test('on a street with no line on the kerb side, the kerb is the edge', () => {
  // The kerb face and the sidewalk behind it, from the lane's edge out to 4 m.
  const kerb = (lk, car) => { for (let x = Math.floor(car.x) - 2; x < car.x + 20; x += 0.05) for (let z = LANE / 2; z < 4; z += 0.04) lk.addKerb(x, z); };
  const off = drive({ divider: false, extra: kerb, keep: false });
  const on = drive({ divider: false, extra: kerb });
  console.log(`  kerb: without ${off.over.toFixed(2)} m, with ${on.over.toFixed(2)} m`);
  assert.ok(off.over > 0.5 && on.over < 0, 'kept off the kerb');
});

test('with an indicator on, or steering there on purpose, there is no nudge', () => {
  const blink = drive({ indicator: 1 });
  assert.equal(blink.nudge, 0, 'indicator: no correction');
  assert.ok(blink.over > 0.5, 'the car changes lanes');
  const turn = drive({ drift: 0, steer: 0.08 });
  assert.equal(turn.nudge, 0, 'deliberate steering: no correction');
});

test('the person steers over the nudge', () => {
  // A firm key steer to the right at 50 km/h (drive-keys.js gives about 0.17 of lock there).
  const r = drive({ drift: 0, steer: 0.17, seconds: 3 });
  assert.ok(r.over > 0.3, `crossed by ${r.over.toFixed(2)} m`);
});

test('stop lines and zebras are not lanes, and slow driving is left alone', () => {
  const lk = new LaneKeep(CAR, VEHICLE);
  const car = { x: 0, z: 0, heading: 0 };
  lk.begin(car); zebra(lk, 6); lk.end(0);
  assert.equal(lk.lines[1].ok || lk.lines[-1].ok, false, 'a zebra alone gives no line');
  // A stop line across the lane: one wide run crossing the car's centre line, 0.4 m deep.
  lk.begin(car);
  line(lk, car, LANE / 2);
  for (let x = 8; x < 8.4; x += 0.05) for (let z = -1.7; z < 1.7; z += 0.04) lk.add(x, z);
  lk.end(0);
  const ln = { offset: 0, slope: 0 };
  assert.ok(lk.lineNow(1, car, 0, ln) && Math.abs(ln.offset - LANE / 2) < 0.06, 'the divider is still found beside a stop line');
  const slow = new LaneKeep(CAR, VEHICLE);
  const c2 = { x: 0, z: 1.2, heading: 0.05 };
  slow.begin(c2); line(slow, c2, LANE / 2); slow.end(0);
  assert.equal(slow.update(c2, 5, 0, 0, STEP), 0, 'at 18 km/h nothing is added');
});

test('on a bend the inner line is fitted as a bend, and following the bend is not a departure', () => {
  // A left-hand bend of 150 m radius, the lane centred on it; the car follows it with the steering
  // the bend needs (gentle: under the deliberate threshold), so no wheel nears a line.
  const R = 150, cx = 0, cz = -R;                     // centre to the left of a car heading +x at the origin
  const lk = new LaneKeep(CAR, VEHICLE);
  const arc = (r, step) => { for (let a = -0.05; a < 0.5; a += step / r) for (let dr = -0.06; dr <= 0.06; dr += 0.02) lk.add(cx + (r + dr) * Math.sin(a), cz + (r + dr) * Math.cos(a)); };
  const car = new Vehicle({ x: 0, z: 0, heading: 0, speed: 50 / 3.6 });
  const steer = -Math.atan(CAR.wheelbase / R) / VEHICLE.maxSteer;
  let nudged = 0;
  for (let i = 0, t = 0; i < 3 / STEP; i++, t += STEP) {
    if (i % 6 === 0) { lk.begin(car); arc(R - LANE / 2, 0.05); arc(R + LANE / 2, 0.05); lk.end(t); }
    car.step({ steer: lk.update(car, car.speed, steer, t, STEP), throttle: 0.2, brake: 0 });
    if (lk.nudge !== 0) nudged++;
  }
  const ln = { offset: 0, slope: 0, bend: 0 };
  assert.ok(lk.lineNow(-1, car, 2.4, ln), 'inner line found');
  console.log(`  inner line bend ${ln.bend.toFixed(4)} /m (1/2R = ${(1 / (2 * R)).toFixed(4)}), ${nudged} nudged steps`);
  assert.ok(Math.abs(ln.bend + 1 / (2 * R)) < 0.0015, 'bend fitted');
  assert.equal(nudged, 0, 'no nudge');
});
