// Gamepad control (M6.6, #109): the mapping from a pad's state to the car's controls, with a
// stand-in for navigator.getGamepads().
import test from 'node:test';
import assert from 'node:assert/strict';
import { GamepadInput, PAD, stick, trigger } from '../src/ui/gamepad.js';
import { VEHICLE } from '../src/sim/vehicle.js';

/** A standard-mapping pad: 17 buttons, 4 axes. */
function pad({ x = 0, rt = 0, lt = 0, press = [] } = {}) {
  const buttons = Array.from({ length: 17 }, (_, i) => ({ value: 0, pressed: press.includes(i) }));
  buttons[PAD.buttons.throttle] = { value: rt, pressed: rt > 0.5 };
  buttons[PAD.buttons.brake] = { value: lt, pressed: lt > 0.5 };
  return { connected: true, mapping: 'standard', axes: [x, 0, 0, 0], buttons };
}

test('stick and triggers: dead zones taken out, the rest rescaled', () => {
  assert.equal(stick(0.1), 0);
  assert.equal(stick(-0.12), 0);
  assert.equal(stick(1), 1);
  assert.equal(stick(-1), -1);
  assert.ok(Math.abs(stick(0.56) - 0.5) < 1e-9);
  assert.equal(trigger({ value: 0.03 }), 0);
  assert.equal(trigger({ value: 1 }), 1);
  assert.equal(trigger(undefined), 0);
});

test('triggers drive and brake in the selected gear; in N the car coasts; rolling back, the throttle brakes', () => {
  let state = pad({ rt: 1 });
  const g = new GamepadInput(() => [null, state]);
  g.poll();
  assert.equal(g.connected, true);
  assert.equal(g.active, true, 'a trigger takes over');
  assert.deepEqual({ ...g.update(5, 'D', VEHICLE) }, { steer: 0, throttle: 1, brake: 0, reverse: false });
  assert.deepEqual({ ...g.update(-1, 'R', VEHICLE) }, { steer: 0, throttle: 1, brake: 0, reverse: true });
  assert.deepEqual({ ...g.update(5, 'N', VEHICLE) }, { steer: 0, throttle: 0, brake: 0, reverse: false });
  assert.deepEqual({ ...g.update(-1, 'D', VEHICLE) }, { steer: 0, throttle: 0, brake: 1, reverse: false });
  state = pad({ lt: 0.52 });
  g.poll();
  const c = g.update(5, 'D', VEHICLE);
  assert.ok(c.throttle === 0 && Math.abs(c.brake - (0.52 - PAD.trigger) / (1 - PAD.trigger)) < 1e-9);
});

test('the stick steers, eased off with speed like a key, and proportional', () => {
  let state = pad({ x: 1 });
  const g = new GamepadInput(() => [state]);
  g.poll();
  assert.equal(g.update(0, 'D', VEHICLE).steer, 1, 'full lock standing');
  const fast = g.update(14, 'D', VEHICLE).steer;
  assert.ok(fast > 0.05 && fast < 0.5, `full stick at 50 km/h: ${fast.toFixed(3)}`);
  // v²·tan(δ)/L at full stick stays at the keys' 7.5 m/s².
  const lat = (14 * 14 * Math.tan(fast * VEHICLE.maxSteer)) / VEHICLE.wheelbase;
  assert.ok(Math.abs(lat - PAD.maxLateral) < 0.05, `${lat.toFixed(2)} m/s²`);
  state = pad({ x: -(PAD.deadZone + (1 - PAD.deadZone) / 2) });
  g.poll();
  assert.ok(Math.abs(g.update(14, 'D', VEHICLE).steer + fast / 2) < 1e-9, 'half a deflection, half the turn');
});

test('buttons fire once per press; a pad at rest does not take over from the keys', () => {
  let state = pad();
  const fired = [];
  const g = new GamepadInput(() => [state]);
  g.onButton = (n) => fired.push(n);
  g.poll();
  assert.equal(g.active, false, 'resting pad');
  state = pad({ press: [PAD.buttons.gearUp] });
  g.poll(); g.poll();
  state = pad();
  g.poll();
  state = pad({ press: [PAD.buttons.driver, PAD.buttons.view] });
  g.poll();
  assert.deepEqual(fired, ['gearUp', 'driver', 'view']);
  assert.equal(g.active, true);
  const none = new GamepadInput(() => []);
  none.poll();
  assert.equal(none.connected, false);
});
