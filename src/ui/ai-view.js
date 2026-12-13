// "What the AI sees" (M4.7): the car's camera images with the detector's boxes, the depth image
// and the top-down grid, in a panel the I key opens. Ported from the drone's drawAiView
// (reference/felderito-dron/src/main.js). Redrawn only when a new image or new detections arrive,
// so it costs nothing between sensor frames. Buffers are allocated once.
import { GRID, CH } from '../perception/grid.js';

export const CLASS_COLORS = ['#9aa4ad', '#4fc3f7', '#ffb74d', '#ff5252', '#ffd740', '#69f0ae'];

// Linear render-target values to display (CLAUDE.md: the network sees linear values; gamma is
// for the eye only).
const GAMMA = new Uint8Array(256).map((_, i) => Math.round(255 * Math.pow(i / 255, 1 / 2.2)));

export class AiView {
  /**
   * @param {{wide: HTMLCanvasElement, depth: HTMLCanvasElement, narrow: HTMLCanvasElement, grid: HTMLCanvasElement}} canvases
   * @param {{wide: object, narrow: object}} cams  RGBDCameras of the rig
   */
  constructor(canvases, cams) {
    this.canvases = canvases;
    this.cams = cams;
    this.images = {};
    for (const name of ['wide', 'narrow']) {
      const c = cams[name];
      canvases[name].width = c.width; canvases[name].height = c.height;
      this.images[name] = new ImageData(c.width, c.height);
    }
    canvases.depth.width = cams.wide.width; canvases.depth.height = cams.wide.height;
    this.depthImage = new ImageData(cams.wide.width, cams.wide.height);
    const cell = 4;
    canvases.grid.width = canvases.grid.height = GRID.size * cell;
    this.gridImage = new ImageData(GRID.size * cell, GRID.size * cell);
    this.cell = cell;
    this.hits = { wide: [], narrow: [] };
    this.updates = 0;
    this.ms = 0;
  }

  /** A camera image arrived (and, for the wide one, its depth). */
  drawCamera(name) {
    const t0 = performance.now();
    const cam = this.cams[name], img = this.images[name], W = cam.width, H = cam.height;
    const d = img.data;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const s = cam.pixelIndex(x, y), o = (y * W + x) * 4;
        d[o] = GAMMA[cam.rgba[s]]; d[o + 1] = GAMMA[cam.rgba[s + 1]]; d[o + 2] = GAMMA[cam.rgba[s + 2]]; d[o + 3] = 255;
      }
    }
    this._boxes(name);
    if (name === 'wide') {
      // Depth: near is bright, 60 m and beyond is black.
      const dd = this.depthImage.data;
      for (let i = 0; i < W * H; i++) {
        const v = Math.max(0, 255 - Math.round((cam.depth[i] / 60) * 255));
        dd[i * 4] = v; dd[i * 4 + 1] = Math.round(v * 0.85); dd[i * 4 + 2] = Math.round(v * 0.7); dd[i * 4 + 3] = 255;
      }
      this.canvases.depth.getContext('2d').putImageData(this.depthImage, 0, 0);
    }
    this.updates++;
    this.ms = performance.now() - t0;
  }

  /** New detections for a camera: redraw its image with the boxes. */
  drawHits(name, hits) {
    this.hits[name] = hits;
    this._boxes(name);
  }

  _boxes(name) {
    const ctx = this.canvases[name].getContext('2d');
    ctx.putImageData(this.images[name], 0, 0);
    ctx.lineWidth = 1.5;
    for (const h of this.hits[name]) {
      ctx.strokeStyle = CLASS_COLORS[h.cls];
      ctx.strokeRect(h.x + 0.5, h.y + 0.5, h.win - 1, h.win - 1);
    }
  }

  /** The top-down grid: ground dark, paint white, height orange, tracked objects red, the car blue. */
  drawGrid(data) {
    const n = GRID.size, C = GRID.channels, k = this.cell, img = this.gridImage.data, side = n * k;
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        const o = (r * n + c) * C;
        let R = 12, G = 16, B = 22;                                  // not seen
        if (data[o + CH.ground]) { R = 52; G = 58; B = 64; }
        if (data[o + CH.paint]) { R = 235; G = 235; B = 225; }
        const h = data[o + CH.height];
        if (h > 0) { R = Math.round(90 + 165 * h); G = Math.round(60 + 80 * h); B = 30; }
        if (data[o + CH.objects]) { R = 255; G = 64; B = 64; }
        for (let y = 0; y < k; y++) {
          for (let x = 0; x < k; x++) {
            const p = ((r * k + y) * side + c * k + x) * 4;
            img[p] = R; img[p + 1] = G; img[p + 2] = B; img[p + 3] = 255;
          }
        }
      }
    }
    const ctx = this.canvases.grid.getContext('2d');
    ctx.putImageData(this.gridImage, 0, 0);
    // The car: rear axle at row GRID.ahead, 4.6 m long, 1.9 m wide, centred on column 16.
    ctx.fillStyle = '#4f8cff';
    ctx.fillRect((n / 2 - 0.95) * k, (GRID.ahead - 3.75) * k, 1.9 * k, 4.6 * k);
  }
}
