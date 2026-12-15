// Comfort in the headset (M7.4, #127). Course link (vv3, simulator sickness): sickness comes from
// what the eyes see moving while the inner ear feels nothing. A seated driver in VR feels no
// acceleration and no turning, so the image is narrowed exactly when the car accelerates, brakes
// or turns: a tunnelling vignette takes the moving periphery away, where the mismatch is felt
// most, and opens again once the motion is steady. No three.js here, so it is tested in Node.

export const COMFORT = Object.freeze({
  accelFull: 2.5,     // m/s², longitudinal: at this or more the vignette is fully closed
  yawFull: 0.5,       // rad/s, turning: likewise (a 90° junction turn at 15 km/h is about 0.4)
  max: 0.6,           // the most the view narrows, 0 = open, 1 = black
  rise: 6,            // per second: closes quickly when the motion starts...
  fall: 1.5,          // ...and opens slowly, so it does not flicker with the speed controller
  inner: 1.05,        // rad from the view axis where the dark edge starts when open (outside the view)
  closed: 0.42,       // rad where it starts at amount 1
  soft: 0.3,          // rad of the soft edge
  slowSpeed: 30 / 3.6 // m/s, the reduced-speed option: the network and the expert stay under it
});

function wrap(a) { return a > Math.PI ? a - 2 * Math.PI : a <= -Math.PI ? a + 2 * Math.PI : a; }

export class Vignette {
  constructor(o = COMFORT) {
    this.o = o;
    this.amount = 0;     // 0 open … o.max
    this.accel = 0;      // last measured, m/s²
    this.yawRate = 0;    // rad/s
    this.primed = false;
  }

  reset() { this.amount = 0; this.primed = false; }

  /** The target the vignette moves towards, from the car's acceleration and yaw rate. */
  target(accel, yawRate) {
    const o = this.o;
    return o.max * Math.min(1, Math.max(Math.abs(accel) / o.accelFull, Math.abs(yawRate) / o.yawFull));
  }

  /**
   * One frame: the car's speed (m/s) and heading (rad) now, dt in seconds. Acceleration and yaw
   * rate are differences from the last frame, so they are what the person sees, whoever drives.
   */
  update(dt, speed, heading) {
    if (!this.primed || !(dt > 0)) {
      this.lastSpeed = speed; this.lastHeading = heading; this.primed = true;
      return this.amount;
    }
    this.accel = (speed - this.lastSpeed) / dt;
    this.yawRate = wrap(heading - this.lastHeading) / dt;
    this.lastSpeed = speed; this.lastHeading = heading;
    const want = this.target(this.accel, this.yawRate), o = this.o;
    const rate = want > this.amount ? o.rise : o.fall;
    this.amount += Math.max(-rate * dt, Math.min(rate * dt, want - this.amount));
    return this.amount;
  }

  /** Angle from the view axis (rad) where the dark edge starts, for the shader. */
  innerAngle() {
    const o = this.o;
    return o.inner + (o.closed - o.inner) * this.amount;
  }
}
