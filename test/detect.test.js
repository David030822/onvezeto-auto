// Detection utilities (M4.2, #71): the ported windows, patches, labels and detect() against the
// drone's originals (reference/felderito-dron/src/detector.js), and detect() on a synthetic frame.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { makeWindows, extractPatch, extractRgbdPatch, DRONE_SCALES, WIDE_SCALES, RGB_INPUTS, PATCH_INPUTS, DEPTH_SPAN } from '../src/perception/windows.js';
import { detect, suppress } from '../src/perception/detect.js';
import { backProject, pixelIndex } from '../src/sensors/frame.js';
import { labelWindow } from '../src/truth/label.js';
import { RGBDCamera } from '../src/sensors/rgbd.js';
import { loadDroneDetector, mulberry32 } from './helpers/reference.js';

const drone = await loadDroneDetector();
const W = 256, H = 160;

// A 256 × 160 frame from a camera at (0, 1.7, 0) looking north (−z), as an RGBDCamera would give.
function frameFrom(fill) {
  const cam = new RGBDCamera(null, null, { width: W, height: H });
  cam.camera.position.set(0, 1.7, 0);
  cam.camera.updateMatrixWorld(true);
  fill(cam);
  return cam;
}

test('windows: 256 × 160 with the drone scales is the drone list; the wide set has 287', () => {
  assert.deepEqual(makeWindows(W, H, DRONE_SCALES), drone.WINDOWS.map((w) => ({ ...w })));
  const wide = makeWindows(W, H, WIDE_SCALES);
  assert.equal(wide.length, 287);
  for (const w of wide) assert.ok(w.x >= 0 && w.y >= 0 && w.x + w.win <= W && w.y + w.win <= H);
  const small = wide.filter((w) => w.win === 16);
  assert.ok(small.every((w) => w.y >= 56 && w.y + 16 <= 96));
  // Other camera sizes work too, e.g. the narrow camera.
  assert.equal(makeWindows(192, 120, [{ win: 16, stride: 8 }]).length, 23 * 14);
  assert.throws(() => makeWindows(W, H, [{ win: 20, stride: 10 }]));
});

test('extractPatch gives the drone values on a fixed frame, flipped too', () => {
  const rand = mulberry32(7);
  const rgba = new Uint8Array(W * H * 4).map(() => Math.floor(rand() * 256));
  const a = new Float32Array(RGB_INPUTS), b = new Float32Array(RGB_INPUTS);
  for (const win of drone.WINDOWS.filter((_, i) => i % 7 === 0)) {
    for (const flip of [false, true]) {
      extractPatch(rgba, W, H, win, a, 0, flip);
      drone.extractPatch(rgba, win, b, 0, flip);
      assert.deepEqual(a, b);
    }
  }
});

test('extractRgbdPatch: the same colour as extractPatch, plus depth relative to the window', () => {
  const rand = mulberry32(8);
  const rgba = new Uint8Array(W * H * 4).map(() => Math.floor(rand() * 256));
  // Far wall at 30 m, a box in front of it at 10 m in the window's left half, sky (far) on top.
  const depth = new Float32Array(W * H).fill(30);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    if (y < 8) depth[y * W + x] = 1000;
    else if (x >= 32 && x < 48 && y >= 40) depth[y * W + x] = 10;
  }
  const win = { x: 32, y: 32, win: 32, stride: 16 };
  const rgb = new Float32Array(RGB_INPUTS), out = new Float32Array(PATCH_INPUTS), flipped = new Float32Array(PATCH_INPUTS);
  extractPatch(rgba, W, H, win, rgb, 0);
  extractRgbdPatch(rgba, depth, W, H, win, out, 0);
  extractRgbdPatch(rgba, depth, W, H, win, flipped, 0, true);
  for (let k = 0; k < 256; k++) {
    for (let c = 0; c < 3; c++) assert.equal(out[k * 4 + c], rgb[k * 3 + c]);
    const px = k % 16, py = Math.floor(k / 16);
    // The box is the nearest fifth of the window: 0 there, the wall 20 m behind it clips at 1.
    assert.equal(out[k * 4 + 3], px < 8 && py >= 4 ? -0.5 : 0.5, `cell ${px},${py}`);
    assert.equal(flipped[(py * 16 + 15 - px) * 4 + 3], out[k * 4 + 3]);
  }
  // A step smaller than DEPTH_SPAN shows as a fraction of the range.
  for (let y = 32; y < 64; y++) for (let x = 32; x < 64; x++) depth[y * W + x] = x < 48 ? 10 : 10 + DEPTH_SPAN / 2;
  extractRgbdPatch(rgba, depth, W, H, win, out, 0);
  assert.equal(out[(0 * 16 + 15) * 4 + 3], 0);
});

test('labelWindow is the drone rule, with the background class as a parameter', () => {
  const rand = mulberry32(3);
  const visible = Array.from({ length: 12 }, () => ({ cls: 1 + Math.floor(rand() * 5), px: rand() * W, py: rand() * H, size: 8 + rand() * 70 }));
  let positives = 0;
  for (const win of drone.WINDOWS) {
    const ours = labelWindow(win, visible), theirs = drone.labelWindow(win, visible);
    assert.equal(ours, theirs);
    if (ours > 0) positives++;
  }
  assert.ok(positives > 0);
  assert.equal(labelWindow({ x: 0, y: 0, win: 32, stride: 16 }, [], 5), 5);
});

test('backProject matches RGBDCamera.toWorld for a turned, tilted camera', () => {
  const cam = new RGBDCamera(null, null, { width: 192, height: 120, fov: 15 });
  cam.camera.position.set(12, 1.75, -40);
  cam.camera.quaternion.setFromEuler(new THREE.Euler(0.09, 2.1, 0, 'YXZ'));
  cam.camera.updateMatrixWorld(true);
  const a = new THREE.Vector3(), b = { x: 0, y: 0, z: 0 };
  for (const [x, y, d] of [[0, 0, 5], [100, 60, 30.5], [191, 119, 120]]) {
    cam.toWorld(x, y, d, a);
    backProject(cam, x, y, d, b);
    assert.ok(Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) < 1e-9);
  }
  assert.equal(pixelIndex(cam, 3, 0), cam.pixelIndex(3, 0));
});

// Two "objects" painted on a grey frame: red squares 12 m and 25 m away. A stand-in network
// scores a window by how red its patch is, so detect() and the drone's version see the same
// inputs and must keep the same boxes.
function scene2() {
  return frameFrom((cam) => {
    cam.rgba.fill(90);
    cam.depth.fill(60);
    const boxes = [{ x0: 64, y0: 64, x1: 96, y1: 96, d: 12 }, { x0: 170, y0: 74, x1: 186, y1: 90, d: 25 }];
    for (const b of boxes) {
      for (let y = b.y0; y < b.y1; y++) for (let x = b.x0; x < b.x1; x++) {
        const i = cam.pixelIndex(x, y);
        cam.rgba[i] = 230; cam.rgba[i + 1] = 30; cam.rgba[i + 2] = 30;
        cam.depth[y * W + x] = b.d;
      }
    }
    cam.boxes = boxes;
  });
}
const redNet = {
  out: new Float32Array(3),
  forward(p) {
    let red = 0;
    for (let i = 0; i < RGB_INPUTS; i += 3) red += p[i] - p[i + 1];
    const s = Math.min(1, Math.max(0, red / (RGB_INPUTS / 3) / 0.78));   // 1 when all red
    this.out[0] = 1 - s; this.out[1] = s * 0.98; this.out[2] = s * 0.02;
    return this.out;
  },
};

test('detect(): one box per object, placed in the world from the depth image', () => {
  const frame = scene2();
  const hits = detect(redNet, frame, makeWindows(W, H, WIDE_SCALES), { threshold: 0.5 });
  assert.equal(hits.length, 2, JSON.stringify(hits));
  for (const b of frame.boxes) {
    const h = hits.find((k) => Math.abs(k.dist - b.d) < 0.01);
    assert.ok(h, `nothing at ${b.d} m`);
    assert.equal(h.cls, 1);
    const want = { x: 0, y: 0, z: 0 };
    backProject(frame, (b.x0 + b.x1 - 1) / 2, (b.y0 + b.y1 - 1) / 2, b.d, want);
    assert.ok(Math.abs(h.wx - want.x) < 0.6 && Math.abs(h.wz - want.z) < 0.6, `${h.wx},${h.wz} vs ${want.x},${want.z}`);
    assert.ok(Math.abs(h.wz + b.d) < 0.01);
  }
  // maxRange drops the far one.
  assert.equal(detect(redNet, frame, makeWindows(W, H, WIDE_SCALES), { threshold: 0.5, maxRange: 20 }).length, 1);
  // The background class can sit anywhere in the class list: here last, with car first.
  const out = new Float32Array(3);
  const lastBg = { forward(p) { const r = redNet.forward(p); out[0] = r[1]; out[1] = r[2]; out[2] = r[0]; return out; } };
  const moved = detect(lastBg, frame, makeWindows(W, H, WIDE_SCALES), { threshold: 0.5, background: 2 });
  assert.deepEqual(moved.map((h) => [h.cls, h.dist]), hits.map((h) => [0, h.dist]));
  // A height band per class (perception/classes.js CLASS_HEIGHTS): a band below both located
  // points keeps none; one around them keeps both; a band for another class changes nothing.
  const ys = hits.map((h) => h.wy);
  const lo = Math.min(...ys), hi = Math.max(...ys);
  const banded = (heights) => detect(redNet, frame, makeWindows(W, H, WIDE_SCALES), { threshold: 0.5, heights }).length;
  assert.equal(banded([null, [lo - 3, lo - 2]]), 0);
  assert.equal(banded([null, [lo - 0.1, hi + 0.1]]), 2);
  assert.equal(banded([null, null, [lo - 3, lo - 2]]), 2);
});

test('detect() keeps the same boxes and positions as the drone version', () => {
  const frame = scene2();
  const ours = detect(redNet, frame, makeWindows(W, H, DRONE_SCALES), { threshold: 0.5 });
  // The drone's rgbd: same buffers, its toWorld writes into the stubbed vector.
  const rgbd = { rgba: frame.rgba, depth: frame.depth, toWorld: (x, y, d, out) => backProject(frame, x, y, d, out) };
  const theirs = drone.detect(redNet, rgbd, 0.5);
  assert.ok(ours.length > 0);
  assert.deepEqual(ours.map((h) => [h.x, h.y, h.win, h.cls, h.dist, h.wx, h.wz]), theirs.map((h) => [h.x, h.y, h.win, h.cls, h.dist, h.wx, h.wz]));
});

test('suppress(): the strongest window wins over overlapping ones of any class', () => {
  const kept = suppress([
    { x: 0, y: 0, win: 32, cls: 1, score: 0.8 },
    { x: 8, y: 0, win: 32, cls: 2, score: 0.95 },
    { x: 100, y: 0, win: 32, cls: 1, score: 0.7 },
  ]);
  assert.deepEqual(kept.map((h) => h.score), [0.95, 0.7]);
});
