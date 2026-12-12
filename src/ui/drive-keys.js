// Driving the car by hand with the keyboard (M2.3), until the expert driver takes over (M2.5):
// ↑/W throttle, ↓/S brake (and reverse from a standstill), ←/→ or A/D steer. Same key pattern as the free camera and the drone
// (reference/felderito-dron/src/main.js, 84–112). No allocation per frame.
const KEYS = { up: ['arrowup', 'w'], down: ['arrowdown', 's'], left: ['arrowleft', 'a'], right: ['arrowright', 'd'] };

export class DriveKeys {
  constructor({ maxLateral = 7.5, maxSpeed = Infinity } = {}) {
    // m/s²: full key steer is eased off at speed to stay under it. Close to the tyres' grip,
    // which the kinematic model does not have (vehicle.js); it was 4 before David found corners
    // impossible to take.
    this.maxLateral = maxLateral;
    this.maxSpeed = maxSpeed;         // m/s: the throttle key does nothing above this
    this.keys = new Set();
    this.controls = { steer: 0, throttle: 0, brake: 0, reverse: false };
    window.addEventListener('keydown', (e) => this.keys.add(e.key.toLowerCase()));
    window.addEventListener('keyup', (e) => this.keys.delete(e.key.toLowerCase()));
    window.addEventListener('blur', () => this.keys.clear());
  }

  held(list) { return this.keys.has(list[0]) || this.keys.has(list[1]); }

  /** Controls for the vehicle model at the given speed (m/s) and vehicle parameters. */
  update(speed, params) {
    const c = this.controls;
    const up = this.held(KEYS.up), down = this.held(KEYS.down);
    // ↓ brakes while rolling forwards and, once stopped, drives backwards (to back out after a
    // crash, #66); ↑ brakes while rolling backwards.
    c.reverse = down && !up && speed <= 0.3;
    if (speed < 0) { c.throttle = down && !up ? 1 : 0; c.brake = up ? 1 : 0; }
    else if (c.reverse) { c.throttle = 1; c.brake = 0; }
    else { c.throttle = up && speed < this.maxSpeed ? 1 : 0; c.brake = down ? 1 : 0; }
    const dir = (this.held(KEYS.right) ? 1 : 0) - (this.held(KEYS.left) ? 1 : 0);
    // A key is all or nothing, so limit the lock to what keeps v²·tan(δ)/L under maxLateral:
    // full lock while parking, a gentle turn at 40 km/h.
    const v2 = Math.max(speed * speed, 1e-6);
    const limit = Math.min(1, Math.atan((this.maxLateral * params.wheelbase) / v2) / params.maxSteer);
    c.steer = dir * limit;
    return c;
  }
}
