// The sensor rig (M4.1): the cameras the car carries, mounted on its body, and the schedule that
// captures them at 8–10 Hz without stalling the 3D view.
//
// The rig knows only the car's pose (x, z, heading), handed in by main.js, and the scene to render.
// It reads nothing from the simulator (CLAUDE.md rule 1): what the cameras see is all perception
// gets.
//
// Course link: each camera's pose is the car's pose composed with a fixed mount, a translation and
// a rotation (yaw from the heading, then the mount's pitch), the same chain of transforms the
// lectures use for forward kinematics; the rotation is kept as a quaternion.
import * as THREE from 'three';
import { RGBDCamera } from './rgbd.js';

const DEG = Math.PI / 180;

/**
 * Vertical field of view (degrees) that gives a horizontal one of `hfov` degrees at this size.
 * RGBDCamera takes the vertical one, as three.js does.
 */
export function verticalFov(hfov, width, height) {
  return (2 * Math.atan(Math.tan((hfov * DEG) / 2) * (height / width))) / DEG;
}

/**
 * Camera layout. Mounts are in the car's frame: `forward` from the rear axle along the heading
 * (negative: behind it), `up` above the road, `pitch` in degrees (positive looks up) and `yaw` in
 * degrees from the heading (180 looks back; 0 when left out).
 *
 * - wide: the drone's camera (256 × 160, 60° vertical, about 86° horizontal) at the top of the
 *   windscreen, tipped down a little so the road from about 3 m ahead fills the lower half.
 *   Cars, pedestrians and nearby lights.
 * - narrow: lights only (PLAN.md §6). At 24° horizontal and 192 px a 30 cm lamp at 30 m is
 *   0.3 / 30 × 96 / tan 12° = 4.5 px, against 1.4 px in the wide camera. Tilted up 5°: signal
 *   heads stand 3.3–3.9 m high beside the stop line, so it sees them from about 12 m out to well
 *   beyond 50 m. Closer than that, the wide camera has them at 4 px or more.
 * - rear (M6.7): the reversing camera, above the tailgate, looking back and down: 110° across so
 *   a car parked behind fills the image, the road from about 0.7 m behind the bumper. Captured
 *   only while the selector is in R (main.js enables it); the guardian's obstacles when reversing.
 */
export const RIG = Object.freeze({
  rate: 10,                              // captures per second, per camera
  wide: Object.freeze({ width: 256, height: 160, fov: 60, near: 0.3, far: 400, forward: 1.9, up: 1.7, pitch: -4 }),
  narrow: Object.freeze({ width: 192, height: 120, fov: verticalFov(24, 192, 120), near: 0.3, far: 400, forward: 1.9, up: 1.75, pitch: 5 }),
  rear: Object.freeze({ width: 160, height: 100, fov: verticalFov(110, 160, 100), near: 0.2, far: 100, forward: -0.8, up: 1.05, pitch: -15, yaw: 180 }),
});

/**
 * Slow-GPU mode (chosen by David, #78): when the page draws a frame less often than every
 * `enterMs` (below 10 frames/s, smoothed), the rig starts a capture at most every `intervalMs`, so
 * the city keeps moving and the sensors deliver fewer images rather than stalling everything. It
 * leaves the mode below `exitMs`. On the GitHub runner's software GPU (1–3 frames/s) the full
 * schedule queued seconds of GPU work and froze the main view; real GPUs never get near this.
 */
export const SLOW = Object.freeze({ enterMs: 100, exitMs: 80, intervalMs: 2000 });

export class SensorRig {
  /**
   * @param {THREE.WebGLRenderer} renderer
   * @param {THREE.Scene} scene
   * @param {{rate?: number, async?: boolean, hide?: THREE.Object3D[], cameras?: object, off?: string[]}} [options]
   *   hide: objects that must not appear in the sensor images (the car's own body: the cameras
   *   sit on it). async false reads back synchronously, as the drone did. off: cameras that start
   *   switched off (enable() turns them on).
   */
  constructor(renderer, scene, { rate = RIG.rate, async = true, hide = [], cameras = { wide: RIG.wide, narrow: RIG.narrow }, off = [], now = () => performance.now() } = {}) {
    this.rate = rate;
    this.now = now;                   // wall clock in ms (injectable for tests)
    this.frameMs = 0;                 // smoothed wall time between update() calls
    this.slow = false;                // slow-GPU mode (SLOW)
    this.slowSwitches = 0;            // times the mode changed (the browser test's rate check needs it steady)
    this._lastCall = 0;
    this._lastStart = -Infinity;
    this.async = async;
    this.hide = hide;
    this._hidden = hide.map(() => true);
    this.names = Object.keys(cameras);
    this.on = {};                     // which cameras the schedule captures
    for (const name of this.names) this.on[name] = !off.includes(name);
    this.cams = {};
    this.mounts = {};
    for (const name of this.names) {
      const m = cameras[name];
      this.cams[name] = new RGBDCamera(renderer, scene, m);
      this.mounts[name] = m;
    }
    // Per camera: the pose it was captured from (handed to perception with the image, since the
    // car moves on while the read-back is in flight), a frame counter and timings.
    this.frames = {};
    for (const name of this.names) {
      this.frames[name] = { frame: 0, t: 0, x: 0, z: 0, heading: 0, pending: { t: 0, x: 0, z: 0, heading: 0 }, renderMs: 0, readMs: 0, latencyMs: 0 };
    }
    this.next = 0;                    // which camera is due next
    this.due = 0;                     // time (s) of the next capture
    this._pos = new THREE.Vector3();
    this._quat = new THREE.Quaternion();
    this._euler = new THREE.Euler(0, 0, 0, 'YXZ');
  }

  /** Switches camera `name` in or out of the schedule (an image in flight still lands). */
  enable(name, on = true) { this.on[name] = on; }

  /** The pose of camera `name` when the car stands at (x, z) with `heading`. */
  pose(name, x, z, heading, pos = this._pos, quat = this._quat) {
    const m = this.mounts[name];
    pos.set(x + Math.cos(heading) * m.forward, m.up, z + Math.sin(heading) * m.forward);
    // three.js yaw 0 looks along −z; heading 0 is +x (east), so yaw = −π/2 − heading.
    this._euler.set(m.pitch * DEG, -Math.PI / 2 - heading - (m.yaw || 0) * DEG, 0);
    quat.setFromEuler(this._euler);
    return pos;
  }

  /**
   * Call once per rendered frame. Collects read-backs that have arrived and starts the next
   * capture when one is due. The cameras take turns: with two cameras at 10 Hz each, one is
   * captured every 50 ms, so no frame pays for both.
   * @param {number} t     time in seconds (real time in the page, simulated time in tests)
   * @param {{x: number, z: number, heading: number}} car
   * @returns {string|null} the name of a camera whose new image arrived in this call
   */
  update(t, car) {
    const now = this.now();
    if (this._lastCall) this.frameMs += (now - this._lastCall - this.frameMs) * 0.2;
    this._lastCall = now;
    if (!this.slow && this.frameMs > SLOW.enterMs) { this.slow = true; this.slowSwitches++; }
    else if (this.slow && this.frameMs < SLOW.exitMs) { this.slow = false; this.slowSwitches++; }
    let arrived = null, inFlight = false;
    for (const name of this.names) {
      const cam = this.cams[name];
      if (!cam.pending) continue;
      const t0 = performance.now();
      if (cam.poll()) {
        this._done(name, t0, t);
        arrived = name;
      } else inFlight = true;
    }
    // One capture in flight at a time, whichever camera: a GPU that cannot keep up then delivers
    // fewer images instead of falling further behind. On the GitHub runner's software GPU, two
    // captures in flight built up seconds of queued work and stalled the main view as well.
    if (inFlight || t < this.due) return arrived;
    if (this.slow && now - this._lastStart < SLOW.intervalMs) return arrived;
    this._lastStart = now;
    // The next camera that is switched on, each at `rate`.
    let count = 0;
    for (let i = 0; i < this.names.length; i++) if (this.on[this.names[i]]) count++;
    if (!count) return arrived;
    while (!this.on[this.names[this.next]]) this.next = (this.next + 1) % this.names.length;
    const name = this.names[this.next];
    const cam = this.cams[name];
    this.due = Math.max(t, this.due + 1 / (this.rate * count));
    this.next = (this.next + 1) % this.names.length;
    const f = this.frames[name], p = f.pending;
    p.t = t; p.x = car.x; p.z = car.z; p.heading = car.heading;
    this.pose(name, car.x, car.z, car.heading);
    this._hide();
    const t0 = performance.now();
    if (this.async) cam.begin(this._pos, this._quat);
    else cam.capture(this._pos, this._quat);
    f.renderMs = performance.now() - t0;
    this._show();
    if (!cam.pending) { this._done(name, t0, t, true); arrived = name; }
    return arrived;
  }

  /**
   * Resolves true once camera `name` has no read-back in flight (false after 5 s). For tests and
   * measurements; the frame loop never waits.
   */
  async settle(name, t0 = performance.now()) {
    const cam = this.cams[name];
    while (cam.pending) {
      if (cam.poll(true)) { this._done(name, t0, this.frames[name].pending.t); break; }
      if (performance.now() - t0 > 5000) return false;
      await new Promise((r) => setTimeout(r, 4));
    }
    return true;
  }

  /**
   * Captures camera `name` from where the car stands now and resolves when the image is in (tests
   * and measurements only). WebGL updates a fence only between tasks, so this has to yield rather
   * than spin. Resolves false after 5 s without the image (each wait).
   */
  async captureNow(name, car) {
    const cam = this.cams[name];
    const t0 = performance.now();
    // Each wait (an earlier capture still in flight, then this one) gets its own 5 s.
    const settle = () => this.settle(name);
    // How the last call went, for the browser test's failure message.
    const why = this.lastCapture = { name, before: 0, began: false, after: 0, pending: false };
    if (!(await settle())) { why.before = performance.now() - t0; why.pending = cam.pending; return false; }
    why.before = performance.now() - t0;
    this.pose(name, car.x, car.z, car.heading);
    this._hide();
    if (this.async) why.began = cam.begin(this._pos, this._quat);
    else cam.capture(this._pos, this._quat);
    this._show();
    const ok = await settle();
    why.after = performance.now() - t0 - why.before; why.pending = cam.pending;
    return ok;
  }

  /**
   * Synchronous capture of camera `name` from an arbitrary car pose, for collecting training views
   * (M4.3): the images go straight into the camera's buffers, and the schedule is not touched.
   * `lateral` shifts the camera to the right of the heading (metres).
   */
  captureAt(name, x, z, heading, lateral = 0) {
    const cam = this.cams[name];
    if (cam.pending) return false;
    this.pose(name, x - Math.sin(heading) * lateral, z + Math.cos(heading) * lateral, heading);
    this._hide();
    cam.capture(this._pos, this._quat);
    this._show();
    return true;
  }

  _done(name, t0, t, sync = false) {
    const f = this.frames[name], p = f.pending;
    f.readMs = sync ? 0 : performance.now() - t0;
    f.latencyMs = (t - p.t) * 1000;
    f.t = p.t; f.x = p.x; f.z = p.z; f.heading = p.heading;
    f.frame++;
  }

  _hide() {
    for (let i = 0; i < this.hide.length; i++) { this._hidden[i] = this.hide[i].visible; this.hide[i].visible = false; }
  }

  _show() {
    for (let i = 0; i < this.hide.length; i++) this.hide[i].visible = this._hidden[i];
  }

  dispose() { for (const name of this.names) this.cams[name].dispose(); }
}
