// Driving the car by hand with the keyboard (M2.3), until the expert driver takes over (M2.5):
// ↑/W throttle, ↓/S brake, ←/→ or A/D steer, and an automatic gearbox's selector (David's
// feedback after M4): Shift moves it up (R → N → D), Cmd or Ctrl down (D → N → R). Same key
// pattern as the free camera and the drone (reference/felderito-dron/src/main.js, 84–112).
// No allocation per frame.
const KEYS = { up: ['arrowup', 'w'], down: ['arrowdown', 's'], left: ['arrowleft', 'a'], right: ['arrowright', 'd'] };

/** Selector positions from bottom to top. */
export const GEARS = ['R', 'N', 'D'];
/** m/s: "standing" for the selector: R and D engage only below this, with the brake held. */
export const SHIFT_SPEED = 0.2;

export class DriveKeys {
  constructor({ maxLateral = 7.5, maxSpeed = Infinity } = {}) {
    // m/s²: full key steer is eased off at speed to stay under it. Close to the tyres' grip,
    // which the kinematic model does not have (vehicle.js); it was 4 before David found corners
    // impossible to take.
    this.maxLateral = maxLateral;
    this.maxSpeed = maxSpeed;         // m/s: the throttle key does nothing above this
    this.keys = new Set();
    this.controls = { steer: 0, throttle: 0, brake: 0, reverse: false };
    this.gear = 'D';
    this.active = false;              // set by main.js while the keys drive the car (Shift is the
                                      // free camera's "faster" key, so it must not shift then)
    this._shift = 0;                  // selector moves asked for since the last update()
    this._shiftBraked = false;        // the brake was held at one of those presses
    this.lastKeyAt = 0;               // performance.now() of the last key press (the gamepad gives way to keys)
    window.addEventListener('keydown', (e) => {
      this.lastKeyAt = performance.now();
      // Whether the brake is held is taken at the press, not at the next frame: on a slow frame
      // the brake may be let go before update() runs, which would refuse R or D.
      if (this.active && !e.repeat && e.key === 'Shift') { this._shift++; this._shiftBraked ||= this.held(KEYS.down); }
      else if (this.active && !e.repeat && (e.key === 'Meta' || e.key === 'Control')) { this._shift--; this._shiftBraked ||= this.held(KEYS.down); }
      this.keys.add(e.key.toLowerCase());
    });
    window.addEventListener('keyup', (e) => {
      // While Cmd is held, macOS delivers no keyup for other keys: forget them all when it goes
      // up, or an arrow released meanwhile would stay pressed. Key repeat brings held ones back.
      if (e.key === 'Meta') this.keys.clear();
      else this.keys.delete(e.key.toLowerCase());
    });
    window.addEventListener('blur', () => this.keys.clear());
  }

  /**
   * Moves the selector `steps` positions up (positive) or down at the given speed (m/s). R and D
   * engage only with the car standing and the brake (↓) held, as a real selector asks for the
   * foot on the brake (David, after #88); N is always allowed.
   */
  shift(steps, speed, braking = this.held(KEYS.down)) {
    const engage = Math.abs(speed) < SHIFT_SPEED && braking;
    let i = GEARS.indexOf(this.gear);
    for (; steps > 0 && i < GEARS.length - 1; steps--) {
      if (GEARS[i + 1] !== 'N' && !engage) break;
      i++;
    }
    for (; steps < 0 && i > 0; steps++) {
      if (GEARS[i - 1] !== 'N' && !engage) break;
      i--;
    }
    this.gear = GEARS[i];
    return this.gear;
  }

  held(list) { return this.keys.has(list[0]) || this.keys.has(list[1]); }

  /** Controls for the vehicle model at the given speed (m/s) and vehicle parameters. */
  update(speed, params) {
    const c = this.controls;
    if (this._shift) { this.shift(this._shift, speed, this._shiftBraked || this.held(KEYS.down)); this._shift = 0; this._shiftBraked = false; }
    const up = this.held(KEYS.up), down = this.held(KEYS.down);
    // ↑ drives in the selected direction, ↓ brakes. N coasts. A car rolling against the selected
    // direction (D while it still rolls back after backing out of a crash, #66) is braked by
    // either key rather than driven.
    const dir = this.gear === 'D' ? 1 : this.gear === 'R' ? -1 : 0;
    c.reverse = dir < 0;
    if (dir === 0) { c.throttle = 0; c.brake = down ? 1 : 0; }
    else if (dir * speed < 0) { c.throttle = 0; c.brake = up || down ? 1 : 0; }
    else { c.throttle = up && (dir < 0 || speed < this.maxSpeed) ? 1 : 0; c.brake = down ? 1 : 0; }
    const turn = (this.held(KEYS.right) ? 1 : 0) - (this.held(KEYS.left) ? 1 : 0);
    // A key is all or nothing, so limit the lock to what keeps v²·tan(δ)/L under maxLateral:
    // full lock while parking, a gentle turn at 40 km/h.
    const v2 = Math.max(speed * speed, 1e-6);
    const limit = Math.min(1, Math.atan((this.maxLateral * params.wheelbase) / v2) / params.maxSteer);
    c.steer = turn * limit;
    return c;
  }
}
