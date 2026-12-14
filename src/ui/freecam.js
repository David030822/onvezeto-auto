// Free camera for looking around the city: W/A/S/D move, mouse drag looks around, Q/E or the
// wheel change height, Shift is faster. Same key and pointer pattern as the drone's manual mode
// (reference/felderito-dron/src/main.js, 84–112), without the autopilot. The camera stays above
// the ground and inside the city. No allocation per frame.
import * as THREE from 'three';

const MOVE_KEYS = ['w', 'a', 's', 'd', 'q', 'e', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright', 'shift'];

export class FreeCamera {
  /**
   * @param {THREE.PerspectiveCamera} camera
   * @param {HTMLElement} element  receives the pointer and wheel events
   * @param {{minX:number,maxX:number,minZ:number,maxZ:number}} bounds  the city; the camera may go
   *   `margin` metres beyond it, no further
   */
  constructor(camera, element, { minHeight = 1.7, maxHeight = 600, margin = 60 } = {}) {
    this.camera = camera;
    this.minHeight = minHeight;
    this.maxHeight = maxHeight;
    this.margin = margin;
    this.bounds = { minX: -400, maxX: 400, minZ: -400, maxZ: 400 };
    this.pose = { x: 0, y: 200, z: 400, yaw: 0, pitch: -0.45 };
    this.keys = new Set();
    this.euler = new THREE.Euler(0, 0, 0, 'YXZ');
    this.onKey = null;                      // extra single-press keys (e.g. L for the lane overlay)

    window.addEventListener('keydown', (e) => {
      const k = e.key.toLowerCase();
      if (MOVE_KEYS.includes(k)) {
        this.keys.add(k); e.preventDefault();
        // Q and E are also the indicators while driving by hand (M6.4): main.js decides.
        if ((k === 'q' || k === 'e') && !e.repeat && this.onKey) this.onKey(k);
        return;
      }
      if (this.onKey) this.onKey(k, e.code);
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.key.toLowerCase()));
    window.addEventListener('blur', () => this.keys.clear());
    let drag = null;
    element.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, y: e.clientY }; element.setPointerCapture(e.pointerId); });
    element.addEventListener('pointermove', (e) => {
      if (!drag) return;
      this.pose.yaw -= (e.clientX - drag.x) * 0.004;
      this.pose.pitch = Math.max(-1.5, Math.min(0.6, this.pose.pitch - (e.clientY - drag.y) * 0.004));
      drag.x = e.clientX; drag.y = e.clientY;
    });
    element.addEventListener('pointerup', () => { drag = null; });
    element.addEventListener('wheel', (e) => {
      this.pose.y = this.clampY(this.pose.y * Math.exp(e.deltaY * 0.001));
      e.preventDefault();
    }, { passive: false });
  }

  setBounds(b) { this.bounds = b; }

  /** Places the camera at (x, y, z) looking at (tx, ty, tz). */
  lookFrom(x, y, z, tx, ty, tz) {
    const dx = tx - x, dy = ty - y, dz = tz - z;
    this.pose.x = x; this.pose.y = y; this.pose.z = z;
    this.pose.yaw = Math.atan2(-dx, -dz);                       // yaw 0 looks along -z (north)
    this.pose.pitch = Math.atan2(dy, Math.hypot(dx, dz));
    this.clamp();
    this.apply();
  }

  clampY(y) { return Math.max(this.minHeight, Math.min(this.maxHeight, y)); }

  clamp() {
    const p = this.pose, b = this.bounds, m = this.margin;
    p.x = Math.max(b.minX - m, Math.min(b.maxX + m, p.x));
    p.z = Math.max(b.minZ - m, Math.min(b.maxZ + m, p.z));
    p.y = this.clampY(p.y);
  }

  update(dt) {
    const k = this.keys, p = this.pose;
    const fwd = (k.has('w') || k.has('arrowup') ? 1 : 0) - (k.has('s') || k.has('arrowdown') ? 1 : 0);
    const side = (k.has('d') ? 1 : 0) - (k.has('a') ? 1 : 0);
    const turn = (k.has('arrowleft') ? 1 : 0) - (k.has('arrowright') ? 1 : 0);
    const up = (k.has('e') ? 1 : 0) - (k.has('q') ? 1 : 0);
    // Faster the higher it flies, so crossing the city from above does not take minutes.
    const speed = (12 + p.y * 0.8) * (k.has('shift') ? 3 : 1);
    p.yaw += turn * 1.2 * dt;
    const sy = Math.sin(p.yaw), cy = Math.cos(p.yaw);
    p.x += (-sy * fwd + cy * side) * speed * dt;
    p.z += (-cy * fwd - sy * side) * speed * dt;
    p.y += up * speed * 0.6 * dt;
    this.clamp();
    this.apply();
  }

  apply() {
    const p = this.pose;
    this.camera.position.set(p.x, p.y, p.z);
    this.euler.set(p.pitch, p.yaw, 0);
    this.camera.quaternion.setFromEuler(this.euler);
  }
}
