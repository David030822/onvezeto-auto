// The reversing camera's image (M6.7): shown at the top of the screen, where the mirror would be,
// while the selector is in R, and mirrored as a mirror is (CSS). Redrawn only when a new rear image
// arrives; the image buffer is allocated once.
import { GAMMA } from './ai-view.js';

export class RearView {
  /** @param {HTMLElement} root  a figure holding the canvas; @param {object} cam  the rig's rear RGBDCamera */
  constructor(root, cam) {
    this.root = root;
    this.cam = cam;
    this.canvas = root.querySelector('canvas');
    this.canvas.width = cam.width; this.canvas.height = cam.height;
    this.ctx = this.canvas.getContext('2d');
    this.image = new ImageData(cam.width, cam.height);
    this.shown = false;
    this.draws = 0;
    root.hidden = true;
  }

  show(on) {
    if (on === this.shown) return;
    this.shown = on;
    this.root.hidden = !on;
  }

  /** A new rear image is in. */
  draw() {
    if (!this.shown) return;
    const cam = this.cam, W = cam.width, H = cam.height, d = this.image.data;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const s = cam.pixelIndex(x, y), o = (y * W + x) * 4;
        d[o] = GAMMA[cam.rgba[s]]; d[o + 1] = GAMMA[cam.rgba[s + 1]]; d[o + 2] = GAMMA[cam.rgba[s + 2]]; d[o + 3] = 255;
      }
    }
    this.ctx.putImageData(this.image, 0, 0);
    this.draws++;
  }
}
