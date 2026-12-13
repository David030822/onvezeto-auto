// Cameras that ride with the car (M2.3): a chase camera behind and above it, and a cockpit
// camera at the driver's eyes. Both read only the car's pose, the same thing a real camera rig
// bolted to the car would know. No allocation per frame.
import * as THREE from 'three';

/**
 * Critically damped spring towards a moving target, per axis: x'' = ω²(target − x) − 2ω x'.
 * Critically damped means it closes the gap as fast as it can without overshooting, so the
 * camera neither lags far behind nor swings past the car. Integrated with the closed-form step
 * (Lowe, "Critically Damped Ease-In/Ease-Out Smoothing", Game Programming Gems 4), which stays
 * stable however long a frame is.
 */
function spring(pos, vel, axis, target, omega, dt) {
  const x = omega * dt;
  const exp = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
  const change = pos[axis] - target;
  const temp = (vel[axis] + omega * change) * dt;
  pos[axis] = target + (change + temp) * exp;
  vel[axis] = (vel[axis] - omega * temp) * exp;
}

/**
 * Orbit presets (M5.1, David's quick keys): where the camera sits around the car, measured from
 * straight behind, positive towards the car's right. F looks at the car from the front (the
 * chase view mirrored); L and R swing the camera to the side so that it looks past the car to the
 * left or the right, as a driving game's "look left" does.
 */
export const VIEW_PRESETS = Object.freeze({ behind: 0, front: Math.PI, left: Math.PI / 2, right: -Math.PI / 2 });

export class ChaseCamera {
  /**
   * @param {THREE.PerspectiveCamera} camera
   * @param {{back:number, up:number, ahead:number, lookUp:number, omega:number}} opts  the camera
   *   sits `back` m behind and `up` m above the rear axle and looks at a point `ahead` m in front
   *   of it, `lookUp` m above the road. `omega` (1/s) sets how quickly it swings into place.
   */
  constructor(camera, { back = 7.5, up = 3.2, ahead = 4, lookUp = 1.0, omega = 5, give = 1.2, givePerAccel = 0.25 } = {}) {
    this.camera = camera;
    // give: at most this many metres of extra room while the car accelerates (half that when it
    // brakes), givePerAccel metres per m/s².
    this.opts = { back, up, ahead, lookUp, omega, give, givePerAccel };
    // Orbit (M5.1): the resting place behind the car in spherical coordinates around the look
    // point, so dragging turns it round the car and scrolling moves it closer or further. The
    // defaults reproduce the M2 chase view exactly. Relative to the car's heading, so a view from
    // the front stays in front while the car drives.
    this.base = { dist: Math.hypot(back + ahead, up - lookUp), elev: Math.atan2(up - lookUp, back + ahead) };
    this.yaw = 0;                     // radians from straight behind; positive puts the camera on the car's right
    this.elev = this.base.elev;       // radians above the horizontal
    this.zoom = 1;
    this.preset = 'behind';
    this.pos = new THREE.Vector3();
    this.look = new THREE.Vector3();
    this.lookVel = new THREE.Vector3();
    this.target = new THREE.Vector3();
    this._l = new THREE.Vector3();
    this.off = new THREE.Vector3();   // camera − car, smoothed
    this.offVel = new THREE.Vector3();
    this.lookOff = new THREE.Vector3();
    this.accel = 0;
  }

  /** Drag by (dx, dy) pixels: right turns the camera round the car, up looks from higher. */
  orbit(dx, dy) {
    this.yaw = wrap(this.yaw - dx * 0.006);
    this.elev = Math.max(0.05, Math.min(1.45, this.elev + dy * 0.004));
    this.preset = null;
  }

  /** Scroll or pinch: factor above 1 moves the camera away. */
  zoomBy(f) { this.zoom = Math.max(0.45, Math.min(3, this.zoom * f)); }

  /** One of VIEW_PRESETS; the same preset again (or 'behind') returns to the M2 chase view. */
  setPreset(name) {
    if (name === this.preset && name !== 'behind') name = 'behind';
    this.yaw = VIEW_PRESETS[name];
    this.elev = this.base.elev;
    this.zoom = 1;
    this.preset = name;
    return name;
  }

  /** Jumps to the resting place, e.g. when switching to this view. */
  snap(car) {
    this.goal(car);
    this.off.set(this.target.x - car.x, this.target.y, this.target.z - car.z);
    this.offVel.set(0, 0, 0);
    this.lookGoal(car, this._l);
    this.lookOff.set(this._l.x - car.x, this._l.y, this._l.z - car.z);
    this.lookVel.set(0, 0, 0);
    this.accel = 0;
    this._place(car);
    this.apply();
  }

  // Unit vector from the car towards the camera, on the ground: behind the car, turned by yaw.
  _dir(car) { return car.heading + Math.PI - this.yaw; }

  goal(car) {
    const o = this.opts, a = this._dir(car), d = this.base.dist * this.zoom;
    const r = d * Math.cos(this.elev);
    // Around the look point, which sits `ahead` m from the car on the far side from the camera.
    this.target.set(car.x + Math.cos(a) * (r - o.ahead), o.lookUp + d * Math.sin(this.elev), car.z + Math.sin(a) * (r - o.ahead));
  }

  lookGoal(car, out) {
    const o = this.opts, a = this._dir(car);
    return out.set(car.x - Math.cos(a) * o.ahead, o.lookUp, car.z - Math.sin(a) * o.ahead);
  }

  /**
   * The springs act on the camera's offset from the car, not on its place in the world, so the
   * camera keeps its distance at any speed (David, after M5.1: a world-space spring trails by
   * 2v/ω, 20 m at 180 km/h, and the car ran out of the front view). What is smoothed is the
   * swing as the car turns or the view is orbited, plus a little give, at most `give` m, while the
   * car speeds up or brakes, so acceleration can still be felt.
   */
  update(car, dt) {
    const o = this.opts;
    this.goal(car);
    // Smoothed acceleration (the vehicle's own, m/s²); 0 for poses that carry none.
    this.accel += ((car.accel || 0) - this.accel) * Math.min(1, dt * 4);
    const give = Math.max(-o.give / 2, Math.min(o.give, this.accel * o.givePerAccel));
    const c = Math.cos(car.heading), s = Math.sin(car.heading);
    spring(this.off, this.offVel, 'x', this.target.x - car.x - c * give, o.omega, dt);
    spring(this.off, this.offVel, 'y', this.target.y, o.omega, dt);
    spring(this.off, this.offVel, 'z', this.target.z - car.z - s * give, o.omega, dt);
    // The look point follows faster than the body of the camera, so the car stays centred.
    const l = this.lookGoal(car, this._l);
    spring(this.lookOff, this.lookVel, 'x', l.x - car.x, o.omega * 2, dt);
    spring(this.lookOff, this.lookVel, 'z', l.z - car.z, o.omega * 2, dt);
    this.lookOff.y = o.lookUp;
    this._place(car);
    this.apply();
  }

  _place(car) {
    this.pos.set(car.x + this.off.x, this.off.y, car.z + this.off.z);
    this.look.set(car.x + this.lookOff.x, this.lookOff.y, car.z + this.lookOff.z);
  }

  apply() {
    this.camera.position.copy(this.pos);
    this.camera.lookAt(this.look);
  }
}

function wrap(a) { return a > Math.PI ? a - 2 * Math.PI : a <= -Math.PI ? a + 2 * Math.PI : a; }

// Driver's eye in the car's frame (x forward from the rear axle, z right, y up): the left seat,
// a little behind the middle of the wheelbase.
export const EYE = Object.freeze({ x: 1.15, y: 1.25, z: -0.38 });

export class CockpitCamera {
  constructor(camera, { pitch = -0.06 } = {}) {
    this.camera = camera;
    this.pitch = pitch;
    this.euler = new THREE.Euler(0, 0, 0, 'YXZ');
  }

  snap(car) { this.update(car); }

  /**
   * Rigidly fixed to the car: no smoothing, no head bob, and the horizon stays level (the car
   * model has no roll or pitch). Course link (vv3, simulator sickness): what the eyes see should
   * match what the inner ear feels; a seated viewer feels no shaking, so the image must not shake
   * either, and a steady horizon is the strongest cue that keeps sickness down.
   */
  update(car) {
    const c = Math.cos(car.heading), s = Math.sin(car.heading);
    this.camera.position.set(car.x + c * EYE.x - s * EYE.z, EYE.y, car.z + s * EYE.x + c * EYE.z);
    // three.js yaw 0 looks along −z; heading 0 is +x (east), so yaw = −π/2 − heading.
    this.euler.set(this.pitch, -Math.PI / 2 - car.heading, 0);
    this.camera.quaternion.setFromEuler(this.euler);
  }
}
