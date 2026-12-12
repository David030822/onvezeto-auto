// The car's motion: a kinematic bicycle model (PLAN.md §3, item 6). The two wheels of each axle
// are merged into one, the rear wheel rolls without slipping, and the front wheel sets the turn:
// the rear axle moves along a circle of radius L / tan(δ). At town speeds (≤ 40 km/h, lateral
// acceleration ≤ 2–3 m/s²) tyre slip is small, so this is close to a real car and much cheaper
// than a dynamic model. The model has no grip limit in a turn, so the drivers keep the lateral
// acceleration down themselves (expert.js, drive-keys.js) (course link: the car simulator as a VR type, a virtual vehicle driven by
// a physical model).
//
// Reference point: the centre of the rear axle, the same origin as car-mesh.js. Heading is
// atan2(dz, dx) in the city frame (x east, z south), so a positive heading rate is a right turn,
// and positive steer is to the right.
//
// No three.js import: this runs in Node tests, in workers and in the fast-forward harness.
// Time advances in fixed steps of 1/60 s whatever the frame rate, so a run is reproducible.

export const STEP = 1 / 60;

export const VEHICLE = Object.freeze({
  wheelbase: 2.8,                    // m, matches CAR.wheelbase
  maxSteer: 35 * Math.PI / 180,      // rad at the wheels
  steerRate: 120 * Math.PI / 180,    // rad/s: lock to lock (70°) in about 0.6 s
  // Electric drive: full throttle gives the traction limit at low speed and constant power above
  // power / traction (about 77 km/h), so 0–100 km/h takes about 4 s (David's ask after M3).
  tractionAccel: 7.5,                // m/s², full throttle below the power limit
  power: 160,                        // W/kg, full power per kilogram (about 320 kW for 2 t)
  comfortAccel: 3,                   // m/s², the unit of the speed controller's command
  brakeDecel: 7,                     // m/s² at full brake, the tyre grip limit on dry asphalt
  rolling: 0.12,                     // m/s², rolling resistance (≈ 0.012 g)
  air: 0.00025,                      // 1/m, ½ ρ c_d A / m for a 2 t SUV: 0.031 m/s² at 40 km/h
  maxSpeed: 200 / 3.6,               // m/s, electronically limited top speed
  maxReverse: 15 / 3.6,              // m/s in reverse gear
});

/** Acceleration at full throttle at speed v (before drag): traction-limited, then power-limited. */
export function driveAccel(v, p = VEHICLE) {
  return v > 0 ? Math.min(p.tractionAccel, p.power / v) : p.tractionAccel;
}

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

export class Vehicle {
  constructor(state = {}, params = VEHICLE) {
    this.p = params;
    this.x = state.x ?? 0;
    this.z = state.z ?? 0;
    this.heading = state.heading ?? 0;
    this.speed = state.speed ?? 0;
    this.steer = state.steer ?? 0;     // rad at the wheels, positive = right
    this.accel = 0;                    // m/s², last step, for the HUD and the speed controller
    this.distance = 0;                 // m travelled, for the harness
  }

  /**
   * Speed along the direction of travel (w ≥ 0) after one step, and the distance covered: drive
   * force minus brake, rolling and air drag. Total deceleration cannot exceed the grip limit, so
   * full brake gives exactly brakeDecel whatever the drag. The car never changes direction by
   * itself: if it stops inside the step, it covers w0² / (2|a|) and stays put. Results in
   * this._w1 and this._ds.
   */
  along(w0, throttle, brake, cap, dt) {
    const p = this.p;
    const resist = w0 > 0 ? p.rolling + p.air * w0 * w0 : 0;
    let a = throttle * driveAccel(w0, p) - brake * p.brakeDecel - resist;
    if (a < -p.brakeDecel) a = -p.brakeDecel;
    let w1 = w0 + a * dt, ds;
    if (w1 <= 0) {
      ds = a < 0 ? (w0 * w0) / (-2 * a) : 0;
      w1 = 0;
      if (ds > w0 * dt) ds = w0 * dt;
    } else {
      if (w1 > cap) w1 = cap;
      ds = 0.5 * (w0 + w1) * dt;     // exact for constant acceleration over the step
    }
    this._w1 = w1; this._ds = ds;     // fields, not a returned array: no allocation per step
  }

  /** Plain copy of the state, for snapshots and tests. */
  state() {
    return { x: this.x, z: this.z, heading: this.heading, speed: this.speed, steer: this.steer };
  }

  /**
   * Advances one fixed step. Controls: steer −1…1 (fraction of full lock, positive right),
   * throttle 0…1, brake 0…1, reverse (true: throttle drives backwards; only from a standstill).
   * Missing controls count as zero. speed is negative while reversing.
   */
  step(controls, dt = STEP) {
    const p = this.p;

    // Steering: the wheels turn towards the commanded angle no faster than the rack allows.
    const target = clamp(controls.steer ?? 0, -1, 1) * p.maxSteer;
    const maxTurn = p.steerRate * dt;
    this.steer += clamp(target - this.steer, -maxTurn, maxTurn);

    // Longitudinal. Reverse gear (#66: backing out after a crash) only from a standstill, and only
    // when asked; the expert and the traffic never use it. Going backwards is the same sum with
    // the speed's sign turned round and a lower cap.
    const v0 = this.speed;
    const back = v0 < 0 || (controls.reverse && v0 === 0);
    const sign = back ? -1 : 1;
    this.along(sign * v0, clamp(controls.throttle ?? 0, 0, 1), clamp(controls.brake ?? 0, 0, 1),
      back ? p.maxReverse : p.maxSpeed, dt);
    const dw = this._ds, v1 = sign * this._w1, ds = sign * dw;
    this.accel = (v1 - v0) / dt;
    this.speed = v1;
    this.distance += dw;

    // Lateral: move ds along the arc of curvature tan(δ)/L. Integrating the arc exactly (rather
    // than with an Euler step) keeps a constant-steer path on its circle to rounding error.
    const k = Math.tan(this.steer) / p.wheelbase;
    const dh = k * ds;
    if (Math.abs(dh) < 1e-9) {
      this.x += ds * Math.cos(this.heading);
      this.z += ds * Math.sin(this.heading);
    } else {
      const h1 = this.heading + dh;
      this.x += (Math.sin(h1) - Math.sin(this.heading)) / k;
      this.z -= (Math.cos(h1) - Math.cos(this.heading)) / k;
      this.heading = h1;
    }
    // Keep the heading in (−π, π] so long runs do not lose precision.
    if (this.heading > Math.PI) this.heading -= 2 * Math.PI;
    else if (this.heading <= -Math.PI) this.heading += 2 * Math.PI;
  }
}

/**
 * Speed controller: PID on the speed error, giving one command u in −1…1 that becomes throttle
 * (u > 0) or brake (u < 0). A feed-forward term cancels the known drag so the integral only has
 * to cover model error. Anti-windup by conditional integration: the integral stops growing while
 * the output is saturated in the direction of the error, so a long climb to speed does not leave
 * a large integral that overshoots afterwards.
 *
 * Gains from a sweep on the 0 → 40 km/h step (kp 0.5–1.2, ki 0.02–0.15, kd 0–0.02): kp 0.8,
 * ki 0.1 settles in 4.1 s with 0.05 m/s overshoot. The derivative term only added overshoot
 * (the plant is a first-order lag), so it defaults to 0 but stays available.
 */
export class SpeedController {
  constructor({ kp = 0.8, ki = 0.1, kd = 0, params = VEHICLE } = {}) {
    this.kp = kp; this.ki = ki; this.kd = kd; this.p = params;
    this.reset();
  }

  reset() {
    this.integral = 0;
    this.lastError = null;
  }

  /** Returns { throttle, brake } for a target speed (m/s). `out` is reused when given. */
  update(target, speed, dt = STEP, out = { throttle: 0, brake: 0 }) {
    const p = this.p;
    const error = target - speed;
    const deriv = this.lastError === null ? 0 : (error - this.lastError) / dt;
    this.lastError = error;

    // Feed-forward: the throttle that holds the target speed against rolling and air drag.
    const ff = target > 0 ? (p.rolling + p.air * target * target) / p.comfortAccel : 0;
    let u = ff + this.kp * error + this.ki * this.integral + this.kd * deriv;

    const saturated = (u >= 1 && error > 0) || (u <= -1 && error < 0);
    if (!saturated) {
      this.integral += error * dt;
      u = ff + this.kp * error + this.ki * this.integral + this.kd * deriv;
    }
    u = clamp(u, -1, 1);
    // Standing still with a zero target: hold the brake rather than creep.
    if (target <= 0 && speed < 0.05) u = -1;

    // u is in units of a comfortable 3 m/s² on both sides, so the gains act the same way speeding
    // up and slowing down whatever the motor can do; the controller therefore accelerates and
    // brakes at most 3 m/s². Harder braking is the safety layer's job (M6), which sets brake
    // directly.
    if (u >= 0) { out.throttle = Math.min(1, u * p.comfortAccel / driveAccel(speed, p)); out.brake = 0; }
    else { out.throttle = 0; out.brake = -u * p.comfortAccel / p.brakeDecel; }
    return out;
  }
}
