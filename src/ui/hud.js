// Boxes over the 3D view (M4.7): every confirmed track drawn where it is, with its class, distance
// and speed. Ported from the drone's drawHud (reference/felderito-dron/src/main.js), which could
// draw the camera's boxes directly because the screen showed the camera's own view. Here the main
// view is the chase or cockpit camera, so each track is projected into it from the world instead.
import * as THREE from 'three';
import { CLASS_COLORS } from './ai-view.js';

// Box size by class, metres: width, height, and the height of the box's bottom above the road.
const SHAPE = { 1: [1.9, 1.6, 0], 2: [0.7, 1.8, 0.15], 3: [0.5, 1.2, 3.25], 4: [0.5, 1.2, 3.25], 5: [0.5, 1.2, 3.25] };
const NAMES = ['', 'autó', 'gyalogos', 'piros', 'sárga', 'zöld'];

export class Hud {
  constructor(canvas, camera) {
    this.canvas = canvas;
    this.camera = camera;
    this._a = new THREE.Vector3();
    this._b = new THREE.Vector3();
    this._fwd = new THREE.Vector3();
    this.boxes = 0;
  }

  /** Draws the tracks (confirmed(t) output: px/pz predicted to now). Clears when tracks is empty. */
  draw(tracks) {
    const ctx = this.canvas.getContext('2d'), W = this.canvas.width, H = this.canvas.height;
    ctx.clearRect(0, 0, W, H);
    this.boxes = 0;
    if (!tracks.length) return;
    const cam = this.camera, a = this._a, b = this._b;
    cam.getWorldDirection(this._fwd);
    const dpr = H / this.canvas.clientHeight || 1;
    ctx.lineWidth = 2 * dpr;
    ctx.font = `600 ${12 * dpr}px Barlow, system-ui, sans-serif`;
    ctx.textBaseline = 'bottom';
    for (const tr of tracks) {
      const shape = SHAPE[tr.cls];
      if (!shape) continue;
      // Behind the camera: nothing to draw.
      a.set(tr.px - cam.position.x, 0, tr.pz - cam.position.z);
      if (a.dot(this._fwd) < 1) continue;
      a.set(tr.px, shape[2], tr.pz).project(cam);
      b.set(tr.px, shape[2] + shape[1], tr.pz).project(cam);
      if (a.z > 1 || b.z > 1) continue;
      const x = ((a.x + 1) / 2) * W, y0 = ((1 - a.y) / 2) * H, y1 = ((1 - b.y) / 2) * H;
      const h = y0 - y1, w = (h * shape[0]) / shape[1];
      if (h < 4 || x + w / 2 < 0 || x - w / 2 > W) continue;
      ctx.strokeStyle = CLASS_COLORS[tr.cls];
      ctx.strokeRect(x - w / 2, y1, w, h);
      const dist = Math.hypot(tr.px - cam.position.x, tr.pz - cam.position.z);
      const speed = Math.hypot(tr.vx, tr.vz) * 3.6;
      const text = `${NAMES[tr.cls]} ${dist.toFixed(0)} m${tr.cls <= 2 && speed > 3 ? ` · ${speed.toFixed(0)} km/h` : ''}`;
      const tw = ctx.measureText(text).width + 8 * dpr;
      ctx.fillStyle = 'rgba(8, 22, 26, 0.78)';
      ctx.fillRect(x - w / 2 - dpr, y1 - 18 * dpr, tw, 18 * dpr);
      ctx.fillStyle = CLASS_COLORS[tr.cls];
      ctx.fillText(text, x - w / 2 + 3 * dpr, y1 - 3 * dpr);
      this.boxes++;
    }
  }
}
