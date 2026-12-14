// Detection on one camera frame (M4.2): run the network over every window, keep the confident
// windows that do not overlap a more confident one, and place each in the world with the depth
// image. Ported from the drone (reference/felderito-dron/src/detector.js, detect); the suppression
// and the depth localisation are unchanged. Changes: the frame, its windows and the background
// class are parameters, and the geometry comes from sensors/frame.js so this runs in a worker.
import { PATCH_INPUTS, extractPatch, extractRgbdPatch } from './windows.js';
import { backProject } from '../sensors/frame.js';

const patchBuf = new Float32Array(PATCH_INPUTS);
const world = { x: 0, y: 0, z: 0 };
const ds = [];

/**
 * @param {{forward(x: Float32Array, offset: number): ArrayLike<number>}} net  softmax classifier
 * @param {object} frame  a camera frame (sensors/frame.js)
 * @param {{x: number, y: number, win: number, stride: number}[]} windows  from makeWindows()
 * @param {{threshold?: number | ArrayLike<number>, background?: number, maxRange?: number,
 *          heights?: ([number, number]|null)[]|null}} [options]
 *   threshold: least probability of the winning class, one for all or one per class; background: index of the class that
 *   means "nothing here"; maxRange: detections farther than this (metres) are dropped.
 *   The patch is RGB-D when the network takes four channels (net.inputShape), colour only
 *   otherwise, as in the drone.
 * @returns {{x, y, win, stride, cls, score, dist, wx, wy, wz}[]}  strongest first
 */
export function detect(net, frame, windows, { threshold = 0.9, background = 0, maxRange = 75, heights = null } = {}) {
  const { rgba, width: W, height: H, depth } = frame;
  const hits = [];
  const rgbd = net.inputShape && net.inputShape[2] === 4;
  const perClass = typeof threshold !== 'number';
  for (const win of windows) {
    if (rgbd) extractRgbdPatch(rgba, depth, W, H, win, patchBuf, 0);
    else extractPatch(rgba, W, H, win, patchBuf, 0);
    const p = net.forward(patchBuf, 0);
    let best = 0;
    for (let c = 1; c < p.length; c++) if (p[c] > p[best]) best = c;
    if (best !== background && p[best] >= (perClass ? threshold[best] : threshold)) hits.push({ x: win.x, y: win.y, win: win.win, stride: win.stride, cls: best, score: p[best] });
  }
  const kept = suppress(hits);
  for (const h of kept) locate(h, frame, depth, W);
  return kept.filter((h) => h.dist < maxRange && (!heights || !heights[h.cls] || (h.wy >= heights[h.cls][0] && h.wy <= heights[h.cls][1])));
}

/** Non-maximum suppression: the most confident window wins over its neighbours, whatever their class. */
export function suppress(hits) {
  hits.sort((a, b) => b.score - a.score);
  const kept = [];
  for (const h of hits) {
    const hx = h.x + h.win / 2, hy = h.y + h.win / 2;
    const clash = kept.some((k) => {
      const reach = Math.max(k.win, h.win) * 0.6;
      return Math.abs(k.x + k.win / 2 - hx) < reach && Math.abs(k.y + k.win / 2 - hy) < reach;
    });
    if (!clash) kept.push(h);
  }
  return kept;
}

/**
 * Where is a hit in the world? Around the middle of the window the object is the nearest thing
 * (the ground behind it is farther), so take a low percentile of the depths there, then use the
 * centre of the pixels at that depth as the object's direction. Sets h.dist, h.wx, h.wy, h.wz.
 */
export function locate(h, frame, depth = frame.depth, W = frame.width) {
  ds.length = 0;
  const q = h.win / 4, x0 = h.x + q, x1 = h.x + h.win - q, y0 = h.y + q, y1 = h.y + h.win / 2 + q / 2;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) ds.push(depth[y * W + x]);
  }
  ds.sort((a, b) => a - b);
  h.dist = ds[Math.floor(ds.length * 0.1)];
  let sx = 0, sy = 0, n = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      if (Math.abs(depth[y * W + x] - h.dist) < 2.5) { sx += x; sy += y; n++; }
    }
  }
  backProject(frame, n ? sx / n : h.x + h.win / 2, n ? sy / n : h.y + h.win / 2, h.dist, world);
  h.wx = world.x; h.wy = world.y; h.wz = world.z;
  return h;
}
