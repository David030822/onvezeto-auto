// "What the AI sees" (M4.7): the car's camera images with the detector's boxes, the depth image
// and the top-down grid, in a panel the I key opens. Ported from the drone's drawAiView
// (reference/felderito-dron/src/main.js). Redrawn only when a new image or new detections arrive,
// so it costs nothing between sensor frames. Buffers are allocated once.
import { GRID, CH } from '../perception/grid.js';

export const CLASS_COLORS = ['#9aa4ad', '#4fc3f7', '#ffb74d', '#ff5252', '#ffd740', '#69f0ae'];

// Linear render-target values to display (CLAUDE.md: the network sees linear values; gamma is
// for the eye only).
export const GAMMA = new Uint8Array(256).map((_, i) => Math.round(255 * Math.pow(i / 255, 1 / 2.2)));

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

  /**
   * The safety layer (M5.5) over the grid: the band it swept along the steering arc, green when
   * clear, amber while it caps the speed, red while it brakes fully, ending at the first conflict.
   * Call after drawGrid. Also fills the panel's safety line, in Hungarian.
   * @param {import('../safety/safety.js').SafetyLayer} layer
   */
  drawSafety(layer) {
    const out = layer.out, k = this.cell, n = GRID.size, ctx = this.canvases.grid.getContext('2d');
    const end = Math.min(out.look, out.distance), half = layer.half, front = layer.front, a = this._axle || (this._axle = { f: 0, r: 0, dh: 0 });
    const color = out.brake ? '#ff5252' : out.cause ? '#ffd740' : '#69f0ae';
    // Car frame: forward up, right to the right; the rear axle at row GRID.ahead, column n/2.
    const at = (s, w, side) => {
      layer.axle(s, a);
      const c = Math.cos(a.dh), sn = Math.sin(a.dh);
      const bf = a.f + c * front - sn * w * side, br = a.r + sn * front + c * w * side;
      return [(n / 2 + br) * k, (GRID.ahead - bf) * k];
    };
    ctx.save();
    ctx.globalAlpha = 0.35; ctx.fillStyle = color;
    ctx.beginPath();
    for (let s = 0; s <= end; s += 1) ctx.lineTo(...at(s, half, -1));
    ctx.lineTo(...at(end, half, -1)); ctx.lineTo(...at(end, half, 1));
    for (let s = Math.floor(end); s >= 0; s -= 1) ctx.lineTo(...at(s, half, 1));
    ctx.closePath(); ctx.fill();
    if (out.cause) {
      ctx.globalAlpha = 1; ctx.strokeStyle = color; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(...at(end, half, -1)); ctx.lineTo(...at(end, half, 1)); ctx.stroke();
    }
    ctx.restore();
    if (this.canvases.safety) this.canvases.safety.textContent = safetyText(out);
  }
}

const CAUSE_NAMES = { obstacle: 'akadály', car: 'autó', pedestrian: 'gyalogos', red: 'piros lámpa' };

/** The panel's line for the safety layer's state. */
export function safetyText(out) {
  if (!out.cause) return 'Biztonsági réteg: szabad az út';
  const what = `${CAUSE_NAMES[out.cause]} ${out.distance.toFixed(0)} m-re`;
  const ttc = Number.isFinite(out.ttc) ? `, ütközésig ${out.ttc.toFixed(1).replace('.', ',')} s` : '';
  if (out.brake) return `Biztonsági réteg: vészfékez (${what}${ttc})`;
  return `Biztonsági réteg: legfeljebb ${Math.round(out.cap * 3.6)} km/h (${what}${ttc})`;
}
