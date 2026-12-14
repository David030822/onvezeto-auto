// Gamepad control (M6.6, #109) through the browser's Gamepad API, next to the keyboard
// (drive-keys.js): left stick steers, the right trigger is the throttle, the left trigger the
// brake, the shoulder buttons move the gear selector (R · N · D), three face buttons do what
// M, C and I do on the keyboard, and the d-pad's ◀ / ▶ are the indicators (Q / E, M6.4). The
// stick is analogue; its full travel is the same speed-eased lock a steering key gives
// (drive-keys.js), so a full deflection at 50 km/h is a firm turn, not a spin, and half a
// deflection half of that.
// Whichever was touched last drives: a stick or trigger moved takes over from the keys, a key
// pressed gives it back. Standard mapping (https://w3c.github.io/gamepad/#remapping).
// No allocation per frame.
export const PAD = Object.freeze({
  deadZone: 0.12,        // stick travel ignored around the centre (worn sticks rest off centre)
  trigger: 0.04,         // trigger travel ignored
  // Standard-mapping button indices.
  buttons: { throttle: 7, brake: 6, gearUp: 5, gearDown: 4, driver: 3, view: 2, ai: 1, left: 14, right: 15 },
  axis: 0,               // left stick, horizontal
  maxLateral: 7.5,       // m/s², as drive-keys.js
});

/** Stick value with the dead zone taken out and the rest rescaled to −1…1. */
export function stick(v, dz = PAD.deadZone) {
  const a = Math.abs(v);
  if (a <= dz) return 0;
  return Math.sign(v) * Math.min(1, (a - dz) / (1 - dz));
}

/** Trigger value (button.value, 0…1) with its dead zone taken out. */
export function trigger(b, dz = PAD.trigger) {
  const v = b ? (typeof b === 'object' ? b.value : b) : 0;
  return v <= dz ? 0 : Math.min(1, (v - dz) / (1 - dz));
}

const pressed = (b) => !!b && (typeof b === 'object' ? b.pressed : b > 0.5);

export class GamepadInput {
  /** @param {() => (Gamepad|null)[]} source  navigator.getGamepads, or a stand-in for tests */
  constructor(source = () => (typeof navigator !== 'undefined' && navigator.getGamepads ? navigator.getGamepads() : []), o = PAD) {
    this.source = source;
    this.o = o;
    this.connected = false;
    this.active = false;              // the pad drives (it was touched after the last key)
    this.steer = 0; this.throttle = 0; this.brake = 0;
    this.onButton = null;             // (name) on a press of gearUp, gearDown, driver, view, ai, left, right
    this._was = new Uint8Array(32);
    this.controls = { steer: 0, throttle: 0, brake: 0, reverse: false };
  }

  /** The first connected pad, or null. */
  pad() {
    const list = this.source() || [];
    for (let i = 0; i < list.length; i++) if (list[i] && list[i].connected !== false) return list[i];
    return null;
  }

  /** Reads the pad once per frame: values, presses, and whether it takes over from the keys. */
  poll() {
    const p = this.pad();
    this.connected = !!p;
    if (!p) { this.active = false; return; }
    const B = this.o.buttons;
    this.steer = stick(p.axes[this.o.axis] || 0);
    this.throttle = trigger(p.buttons[B.throttle]);
    this.brake = trigger(p.buttons[B.brake]);
    if (this.steer !== 0 || this.throttle > 0 || this.brake > 0) this.active = true;
    for (const name in B) {
      if (name === 'throttle' || name === 'brake') continue;
      const i = B[name], now = pressed(p.buttons[i]) ? 1 : 0;
      if (now && !this._was[i]) { this.active = true; if (this.onButton) this.onButton(name); }
      this._was[i] = now;
    }
  }

  /**
   * Controls for the vehicle model, as DriveKeys.update gives them, for the selected gear: the
   * throttle drives in the selected direction, the brake brakes; in N the car coasts; rolling
   * against the selected direction either trigger brakes.
   */
  update(speed, gear, params) {
    const c = this.controls;
    const dir = gear === 'D' ? 1 : gear === 'R' ? -1 : 0;
    c.reverse = dir < 0;
    if (dir === 0) { c.throttle = 0; c.brake = this.brake; }
    else if (dir * speed < 0) { c.throttle = 0; c.brake = Math.max(this.brake, this.throttle); }
    else { c.throttle = this.throttle; c.brake = this.brake; }
    const v2 = Math.max(speed * speed, 1e-6);
    const limit = Math.min(1, Math.atan((this.o.maxLateral * params.wheelbase) / v2) / params.maxSteer);
    c.steer = Math.max(-1, Math.min(1, this.steer)) * limit;
    return c;
  }
}
