// Ego-centred top-down grid (M4.6): what the cameras saw, laid out around the car. This is the
// driving network's input in M5. Ported from the drone's map painting (reference/felderito-dron/
// src/main.js, aiStep): every depth pixel is put back into the world with the camera's pose, then
// into a grid. Changes: the grid moves and turns with the car instead of covering the island, it
// is rebuilt from the latest frame instead of accumulated, and it keeps several channels instead
// of a colour.
//
// Layout (fixed: M5's network is built for it). 32 × 32 cells of 1 m, rows × columns × channels
// (the layer library's HWC order):
//   row 0 is 27–28 m ahead of the car's pose (its rear axle), row 27 is 0–1 m ahead, rows 28–31 are
//   behind (the forward cameras never see there; kept so the car itself sits inside the grid).
//   Column 16 starts at the car's centre line; columns grow to the right.
//   Channel 0 paint:   1 where a flat, bright point was seen (lane lines, stop lines, zebras)
//   Channel 1 height:  highest point seen in the cell above the road, in metres / 3, at most 1
//                      (kerbs 0.05, cars about 0.55, walls and trees 1)
//   Channel 2 objects: 1 under a tracked car or pedestrian (tracker.js)
//   Channel 3 ground:  1 where flat ground was seen at all, so "nothing there" and "not seen"
//                      are different things
// Input: camera frames (sensors/frame.js), the car's own pose and the tracker's output. No
// ground truth; the road's height is the car's own (the road is flat: y = 0).
//
// Course link: two changes of coordinates, camera → world (backProject, the inverse projection)
// and world → car (a rotation by −heading and a translation), as in the lectures' transform chain.
import { backProject } from '../sensors/frame.js';

export const GRID = Object.freeze({
  size: 32,
  cell: 1,                // m
  ahead: 28,              // m covered in front of the car
  channels: 4,
  flat: 0.08,             // m: a point lower than this counts as on the road surface
  bright: 0.3,            // linear luma above which a flat point is paint (asphalt is about 0.06)
  maxHeight: 3,           // m: the height channel saturates here
  maxDepth: 40,           // m: farther pixels cannot land in the grid anyway
  radius: { 1: 1.6, 2: 0.4 },   // footprint of a tracked car and pedestrian (m)
});
export const CH = Object.freeze({ paint: 0, height: 1, objects: 2, ground: 3 });

export class EgoGrid {
  constructor() {
    const n = GRID.size;
    this.data = new Float32Array(n * n * GRID.channels);
    this._p = { x: 0, y: 0, z: 0 };
    this.ms = 0;
  }

  clear() { this.data.fill(0); }

  /** Grid cell (row, column) of world point (x, z) for a car at pose; -1 if outside. */
  cellOf(x, z, pose) {
    const c = Math.cos(pose.heading), s = Math.sin(pose.heading);
    const dx = x - pose.x, dz = z - pose.z;
    const fwd = dx * c + dz * s, right = -dx * s + dz * c;
    const r = Math.floor(GRID.ahead - fwd), col = Math.floor(right + GRID.size / 2);
    if (r < 0 || r >= GRID.size || col < 0 || col >= GRID.size) return -1;
    return r * GRID.size + col;
  }

  /**
   * Paints one camera frame, taken anywhere, into the grid of a car at `pose`.
   * @param {object} frame  sensors/frame.js frame (an RGBDCamera after capture is one)
   * @param {{x: number, z: number, heading: number}} pose  the car now
   * @param {number} [step]  pixel stride; 1 catches 12 cm lines out to about 15 m
   */
  paintFrame(frame, pose, step = 1) {
    const t0 = performance.now();
    const { width: W, height: H, depth, rgba } = frame, data = this.data, p = this._p, C = GRID.channels;
    for (let y = 0; y < H; y += step) {
      const row = (H - 1 - y) * W;                    // colour rows are bottom-up (frame.js)
      for (let x = 0; x < W; x += step) {
        const d = depth[y * W + x];
        if (d > GRID.maxDepth) continue;
        backProject(frame, x, y, d, p);
        const cell = this.cellOf(p.x, p.z, pose);
        if (cell < 0) continue;
        const o = cell * C;
        if (p.y < GRID.flat) {
          data[o + CH.ground] = 1;
          const i = (row + x) * 4;
          const luma = (0.2126 * rgba[i] + 0.7152 * rgba[i + 1] + 0.0722 * rgba[i + 2]) / 255;
          if (luma > GRID.bright) data[o + CH.paint] = 1;
        } else {
          const h = Math.min(1, p.y / GRID.maxHeight);
          if (h > data[o + CH.height]) data[o + CH.height] = h;
        }
      }
    }
    this.ms = performance.now() - t0;
  }

  /** Marks the footprints of confirmed tracks (tracker.confirmed(t): px/pz are predicted to now). */
  paintTracks(tracks, pose) {
    const data = this.data, C = GRID.channels;
    for (const tr of tracks) {
      const r = GRID.radius[tr.cls];
      if (!r) continue;                               // lights are not obstacles on the grid
      // Half-metre samples centred on the track, so even a small footprint covers its own cell.
      const k = Math.ceil(r / 0.5);
      for (let j = -k; j <= k; j++) {
        for (let i = -k; i <= k; i++) {
          const dx = i * 0.5, dz = j * 0.5;
          if (dx * dx + dz * dz > r * r + 1e-9) continue;
          const cell = this.cellOf(tr.px + dx, tr.pz + dz, pose);
          if (cell >= 0) data[cell * C + CH.objects] = 1;
        }
      }
    }
  }

  /** Value of channel ch at (row, column). */
  at(row, col, ch) { return this.data[(row * GRID.size + col) * GRID.channels + ch]; }
}
