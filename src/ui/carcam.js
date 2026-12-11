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

export class ChaseCamera {
  /**
   * @param {THREE.PerspectiveCamera} camera
   * @param {{back:number, up:number, ahead:number, lookUp:number, omega:number}} opts  the camera
   *   sits `back` m behind and `up` m above the rear axle and looks at a point `ahead` m in front
   *   of it, `lookUp` m above the road. `omega` (1/s) sets how quickly it catches up.
   */
  constructor(camera, { back = 7.5, up = 3.2, ahead = 4, lookUp = 1.0, omega = 5 } = {}) {
    this.camera = camera;
    this.opts = { back, up, ahead, lookUp, omega };
    this.pos = new THREE.Vector3();
    this.vel = new THREE.Vector3();
    this.look = new THREE.Vector3();
    this.lookVel = new THREE.Vector3();
    this.target = new THREE.Vector3();
  }

  /** Jumps to the resting place behind the car, e.g. when switching to this view. */
  snap(car) {
    this.goal(car);
    this.pos.copy(this.target);
    this.vel.set(0, 0, 0);
    this.look.set(car.x + Math.cos(car.heading) * this.opts.ahead, this.opts.lookUp, car.z + Math.sin(car.heading) * this.opts.ahead);
    this.lookVel.set(0, 0, 0);
    this.apply();
  }

  goal(car) {
    const o = this.opts, c = Math.cos(car.heading), s = Math.sin(car.heading);
    this.target.set(car.x - c * o.back, o.up, car.z - s * o.back);
  }

  update(car, dt) {
    const o = this.opts, c = Math.cos(car.heading), s = Math.sin(car.heading);
    this.goal(car);
    spring(this.pos, this.vel, 'x', this.target.x, o.omega, dt);
    spring(this.pos, this.vel, 'y', this.target.y, o.omega, dt);
    spring(this.pos, this.vel, 'z', this.target.z, o.omega, dt);
    // The look point follows faster than the body of the camera, so the car stays centred.
    const lx = car.x + c * o.ahead, lz = car.z + s * o.ahead;
    spring(this.look, this.lookVel, 'x', lx, o.omega * 2, dt);
    spring(this.look, this.lookVel, 'z', lz, o.omega * 2, dt);
    this.look.y = o.lookUp;
    this.apply();
  }

  apply() {
    this.camera.position.copy(this.pos);
    this.camera.lookAt(this.look);
  }
}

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
