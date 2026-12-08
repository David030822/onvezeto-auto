// The "AI" part: an RGB-D camera, a small neural network trained in the browser,
// a sliding-window object detector and the code that turns detections into a map.
import * as THREE from 'three';

export const FRAME_W = 256, FRAME_H = 160;          // resolution the AI sees
export const FAR = 400;                              // depth range encoded by the depth pass
export const MAX_RANGE = 75;                         // detections farther than this are not mapped
const PATCH = 16;                                    // every window is shrunk to 16x16 pixels
export const INPUTS = PATCH * PATCH * 3;
const SCALES = [{ win: 32, stride: 16 }, { win: 64, stride: 32 }];

/** All sliding-window positions over the frame, for both window sizes. */
export const WINDOWS = [];
for (const { win, stride } of SCALES) {
  for (let y = 0; y + win <= FRAME_H; y += stride) {
    for (let x = 0; x + win <= FRAME_W; x += stride) WINDOWS.push({ x, y, win, stride });
  }
}

// ---------------------------------------------------------------------------
// RGB-D camera: renders the scene twice into small off-screen targets.
// ---------------------------------------------------------------------------
const depthMaterial = new THREE.ShaderMaterial({
  uniforms: { uFar: { value: FAR } },
  vertexShader: `
    varying float vDepth;
    void main() {
      vec4 p = vec4(position, 1.0);
      #ifdef USE_INSTANCING
        p = instanceMatrix * p;
      #endif
      vec4 mv = modelViewMatrix * p;
      vDepth = -mv.z;                       // distance along the viewing direction
      gl_Position = projectionMatrix * mv;
    }`,
  fragmentShader: `
    uniform float uFar;
    varying float vDepth;
    void main() {
      float d = clamp(vDepth / uFar, 0.0, 0.99999);
      vec3 e = fract(d * vec3(1.0, 255.0, 65025.0));   // spread over three 8-bit channels
      e.xy -= e.yz / 255.0;
      gl_FragColor = vec4(e, 1.0);
    }`,
});

export class RGBDCamera {
  constructor(renderer, scene) {
    this.renderer = renderer;
    this.scene = scene;
    const opts = { minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter };
    this.colorTarget = new THREE.WebGLRenderTarget(FRAME_W, FRAME_H, opts);
    this.depthTarget = new THREE.WebGLRenderTarget(FRAME_W, FRAME_H, opts);
    this.rgba = new Uint8Array(FRAME_W * FRAME_H * 4);
    this.packed = new Uint8Array(FRAME_W * FRAME_H * 4);
    this.depth = new Float32Array(FRAME_W * FRAME_H);  // metres along the view axis, row 0 = top
    this.camera = new THREE.PerspectiveCamera(60, FRAME_W / FRAME_H, 0.5, FAR);
    this.tanHalf = Math.tan(THREE.MathUtils.degToRad(30));
  }

  /** Renders colour + depth from the given pose and reads both back to the CPU. */
  capture(position, quaternion) {
    const { renderer, scene, camera } = this;
    camera.position.copy(position);
    camera.quaternion.copy(quaternion);
    camera.updateMatrixWorld(true);

    renderer.setRenderTarget(this.colorTarget);
    renderer.render(scene, camera);
    renderer.readRenderTargetPixels(this.colorTarget, 0, 0, FRAME_W, FRAME_H, this.rgba);

    const bg = scene.background, fog = scene.fog;
    scene.background = null; scene.fog = null;
    scene.overrideMaterial = depthMaterial;
    const oldClear = renderer.getClearColor(new THREE.Color()), oldAlpha = renderer.getClearAlpha();
    renderer.setClearColor(0xffffff, 1);                 // empty pixels decode as "very far"
    renderer.setRenderTarget(this.depthTarget);
    renderer.clear();
    renderer.render(scene, camera);
    renderer.readRenderTargetPixels(this.depthTarget, 0, 0, FRAME_W, FRAME_H, this.packed);
    scene.overrideMaterial = null;
    scene.background = bg; scene.fog = fog;
    renderer.setClearColor(oldClear, oldAlpha);
    renderer.setRenderTarget(null);

    // WebGL rows start at the bottom; flip so that row 0 is the top of the image.
    const { packed, depth } = this;
    for (let y = 0; y < FRAME_H; y++) {
      const src = (FRAME_H - 1 - y) * FRAME_W * 4;
      for (let x = 0; x < FRAME_W; x++) {
        const i = src + x * 4;
        depth[y * FRAME_W + x] = (packed[i] / 255 + packed[i + 1] / 65025 + packed[i + 2] / 16581375) * FAR;
      }
    }
  }

  /** Colour of pixel (x, y) with y measured from the top; returns index into this.rgba. */
  pixelIndex(x, y) { return ((FRAME_H - 1 - y) * FRAME_W + x) * 4; }

  /** Back-projects pixel (x, y) at view depth d to a world position. */
  toWorld(x, y, d, out) {
    const nx = ((x + 0.5) / FRAME_W) * 2 - 1, ny = 1 - ((y + 0.5) / FRAME_H) * 2;
    out.set(nx * d * this.tanHalf * (FRAME_W / FRAME_H), ny * d * this.tanHalf, -d);
    return out.applyMatrix4(this.camera.matrixWorld);
  }

  /**
   * Ground truth for the current view: which objects are visible, and where on screen.
   * Uses the simulator's object list, so it is only called for training labels and scoring.
   */
  visibleObjects(objects) {
    const out = [], v = new THREE.Vector3();
    const focal = FRAME_H / 2 / this.tanHalf;
    this.camera.updateMatrixWorld();
    const inv = this.camera.matrixWorldInverse.copy(this.camera.matrixWorld).invert();
    for (const o of objects) {
      v.set(o.x, o.y + o.h * 0.5, o.z).applyMatrix4(inv);
      const z = -v.z;
      if (z < 4 || z > 110) continue;
      const px = FRAME_W / 2 + (v.x / z) * focal, py = FRAME_H / 2 - (v.y / z) * focal;
      if (px < 0 || px >= FRAME_W || py < 0 || py >= FRAME_H) continue;
      // occlusion test: something in a small neighbourhood must be at the object's distance
      let seen = false;
      for (let dy = -2; dy <= 2 && !seen; dy += 2) {
        for (let dx = -2; dx <= 2 && !seen; dx += 2) {
          const xx = Math.min(FRAME_W - 1, Math.max(0, Math.round(px) + dx));
          const yy = Math.min(FRAME_H - 1, Math.max(0, Math.round(py) + dy));
          if (Math.abs(this.depth[yy * FRAME_W + xx] - z) < o.r + 1.5) seen = true;
        }
      }
      if (seen) out.push({ obj: o, cls: o.cls, px, py, size: (o.h * focal) / z, z });
    }
    return out;
  }
}

// ---------------------------------------------------------------------------
// Windows -> network inputs
// ---------------------------------------------------------------------------
/** Shrinks one window of the frame to 16x16 by averaging, writes INPUTS values at `offset`. */
export function extractPatch(rgba, win, out, offset, flip = false) {
  const f = win.win / PATCH, inv = 1 / (f * f * 255);
  for (let py = 0; py < PATCH; py++) {
    for (let px = 0; px < PATCH; px++) {
      let r = 0, g = 0, b = 0;
      for (let sy = 0; sy < f; sy++) {
        const row = (FRAME_H - 1 - (win.y + py * f + sy)) * FRAME_W;
        for (let sx = 0; sx < f; sx++) {
          const i = (row + win.x + px * f + sx) * 4;
          r += rgba[i]; g += rgba[i + 1]; b += rgba[i + 2];
        }
      }
      const o = offset + (py * PATCH + (flip ? PATCH - 1 - px : px)) * 3;
      out[o] = r * inv - 0.5; out[o + 1] = g * inv - 0.5; out[o + 2] = b * inv - 0.5;
    }
  }
}

/**
 * Training label for one window given the visible objects:
 *   class index (1..) if an object of a matching size is centred in it,
 *   0 if no object is near it (background), -1 if ambiguous (skipped).
 */
export function labelWindow(win, visible) {
  const cx = win.x + win.win / 2, cy = win.y + win.win / 2;
  let label = 0;
  for (const g of visible) {
    const dx = Math.abs(g.px - cx), dy = Math.abs(g.py - cy);
    if (dx > win.win * 0.75 || dy > win.win * 0.75) continue;        // not near this window
    const centred = dx <= win.stride * 0.55 && dy <= win.stride * 0.55;
    const fits = g.size >= win.win * 0.35 && g.size <= win.win * 1.3;
    if (centred && fits) return g.cls;
    label = -1;
  }
  return label;
}

// ---------------------------------------------------------------------------
// Neural network: a small convolutional network written out by hand.
//   16x16x3 patch -> conv 3x3 (8 filters) -> ReLU -> max-pool 2x2      ->  8x8x8
//                 -> conv 3x3 (16 filters) -> ReLU -> max-pool 2x2     ->  4x4x16
//                 -> fully connected -> softmax over the classes
// Trained with mini-batch SGD + momentum on cross-entropy loss.
// ---------------------------------------------------------------------------
/** 3x3 convolution with zero padding followed by ReLU. Data layout: (y * size + x) * channels + c. */
function convRelu(input, off, size, cin, W, b, k, out) {
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const o = (y * size + x) * k;
      for (let f = 0; f < k; f++) out[o + f] = b[f];
      for (let ky = 0; ky < 3; ky++) {
        const yy = y + ky - 1;
        if (yy < 0 || yy >= size) continue;
        for (let kx = 0; kx < 3; kx++) {
          const xx = x + kx - 1;
          if (xx < 0 || xx >= size) continue;
          const ib = off + (yy * size + xx) * cin;
          for (let f = 0; f < k; f++) {
            const wb = ((f * 3 + ky) * 3 + kx) * cin;
            let s = 0;
            for (let c = 0; c < cin; c++) s += W[wb + c] * input[ib + c];
            out[o + f] += s;
          }
        }
      }
      for (let f = 0; f < k; f++) if (out[o + f] < 0) out[o + f] = 0;
    }
  }
}

/** 2x2 max-pooling; remembers which input won, so the gradient can be routed back to it. */
function maxPool(a, size, k, out, winner) {
  const half = size / 2;
  for (let y = 0; y < half; y++) {
    for (let x = 0; x < half; x++) {
      for (let f = 0; f < k; f++) {
        let best = ((2 * y) * size + 2 * x) * k + f, v = a[best];
        let i = best + k;                 if (a[i] > v) { v = a[i]; best = i; }
        i = ((2 * y + 1) * size + 2 * x) * k + f; if (a[i] > v) { v = a[i]; best = i; }
        i += k;                           if (a[i] > v) { v = a[i]; best = i; }
        const o = (y * half + x) * k + f;
        out[o] = v; winner[o] = best;
      }
    }
  }
}

export class TinyCNN {
  constructor(classes, rand, k1 = 8, k2 = 16) {
    this.C = classes; this.K1 = k1; this.K2 = k2; this.F = 16 * k2;
    const gauss = () => Math.sqrt(-2 * Math.log(rand() + 1e-9)) * Math.cos(2 * Math.PI * rand());
    const init = (n, fanIn) => Float32Array.from({ length: n }, () => gauss() * Math.sqrt(2 / fanIn));
    this.W1 = init(k1 * 27, 27);            this.b1 = new Float32Array(k1);
    this.W2 = init(k2 * 9 * k1, 9 * k1);    this.b2 = new Float32Array(k2);
    this.W3 = init(classes * this.F, this.F * 2); this.b3 = new Float32Array(classes);
    this.a1 = new Float32Array(256 * k1); this.m1 = new Float32Array(64 * k1); this.i1 = new Int32Array(64 * k1);
    this.a2 = new Float32Array(64 * k2);  this.m2 = new Float32Array(16 * k2); this.i2 = new Int32Array(16 * k2);
    this.p = new Float32Array(classes);
  }

  /** Fills this.p with class probabilities for the patch starting at X[offset]. */
  forward(X, offset) {
    const { C, F, K1, K2, W3, b3, m2, p } = this;
    convRelu(X, offset, 16, 3, this.W1, this.b1, K1, this.a1);
    maxPool(this.a1, 16, K1, this.m1, this.i1);
    convRelu(this.m1, 0, 8, K1, this.W2, this.b2, K2, this.a2);
    maxPool(this.a2, 8, K2, m2, this.i2);
    let max = -Infinity;
    for (let c = 0; c < C; c++) {
      let s = b3[c];
      const w = c * F;
      for (let j = 0; j < F; j++) s += W3[w + j] * m2[j];
      p[c] = s;
      if (s > max) max = s;
    }
    let sum = 0;
    for (let c = 0; c < C; c++) { p[c] = Math.exp(p[c] - max); sum += p[c]; }
    for (let c = 0; c < C; c++) p[c] /= sum;
    return p;
  }

  /** Backpropagation for one sample (after forward); adds its gradients to the g* buffers. */
  backward(X, off, target, g) {
    const { C, F, K1, K2, W2, W3, m1, m2, i1, i2, p } = this;
    const { dm1, dm2 } = g;
    dm1.fill(0); dm2.fill(0);
    for (let c = 0; c < C; c++) {                       // softmax + cross-entropy: gradient = p - target
      const d = p[c] - (c === target ? 1 : 0), w = c * F;
      g.b3[c] += d;
      for (let j = 0; j < F; j++) { g.W3[w + j] += d * m2[j]; dm2[j] += d * W3[w + j]; }
    }
    for (let j = 0; j < F; j++) {                       // pool 2 + ReLU -> conv 2
      const d = dm2[j];
      if (d === 0 || m2[j] <= 0) continue;
      const ai = i2[j], f = ai % K2, pos = (ai - f) / K2, y = pos >> 3, x = pos & 7;
      g.b2[f] += d;
      for (let ky = 0; ky < 3; ky++) {
        const yy = y + ky - 1;
        if (yy < 0 || yy >= 8) continue;
        for (let kx = 0; kx < 3; kx++) {
          const xx = x + kx - 1;
          if (xx < 0 || xx >= 8) continue;
          const ib = (yy * 8 + xx) * K1, wb = ((f * 3 + ky) * 3 + kx) * K1;
          for (let c = 0; c < K1; c++) { g.W2[wb + c] += d * m1[ib + c]; dm1[ib + c] += d * W2[wb + c]; }
        }
      }
    }
    for (let j = 0; j < 64 * K1; j++) {                 // pool 1 + ReLU -> conv 1
      const d = dm1[j];
      if (d === 0 || m1[j] <= 0) continue;
      const ai = i1[j], f = ai % K1, pos = (ai - f) / K1, y = pos >> 4, x = pos & 15;
      g.b1[f] += d;
      for (let ky = 0; ky < 3; ky++) {
        const yy = y + ky - 1;
        if (yy < 0 || yy >= 16) continue;
        for (let kx = 0; kx < 3; kx++) {
          const xx = x + kx - 1;
          if (xx < 0 || xx >= 16) continue;
          const ib = off + (yy * 16 + xx) * 3, wb = ((f * 3 + ky) * 3 + kx) * 3;
          g.W1[wb] += d * X[ib]; g.W1[wb + 1] += d * X[ib + 1]; g.W1[wb + 2] += d * X[ib + 2];
        }
      }
    }
  }

  /** Training loop; `onEpoch` lets the page update its progress bar between epochs. */
  async train(X, y, { epochs = 12, lr = 0.02, momentum = 0.9, batch = 16, rand = Math.random, onEpoch }) {
    const names = ['W1', 'b1', 'W2', 'b2', 'W3', 'b3'];
    const g = { dm1: new Float32Array(64 * this.K1), dm2: new Float32Array(this.F) }, vel = {};
    for (const n of names) { g[n] = new Float32Array(this[n].length); vel[n] = new Float32Array(this[n].length); }
    const n = y.length, order = Uint32Array.from({ length: n }, (_, i) => i);
    for (let epoch = 0; epoch < epochs; epoch++) {
      for (let i = n - 1; i > 0; i--) {                       // shuffle
        const j = Math.floor(rand() * (i + 1));
        const t = order[i]; order[i] = order[j]; order[j] = t;
      }
      const rate = lr * (1 - 0.8 * (epoch / epochs));         // slowly lower the step size
      let loss = 0;
      for (let start = 0; start < n; start += batch) {
        const end = Math.min(n, start + batch);
        for (const name of names) g[name].fill(0);
        for (let k = start; k < end; k++) {
          const off = order[k] * INPUTS, target = y[order[k]];
          this.forward(X, off);
          loss -= Math.log(this.p[target] + 1e-9);
          this.backward(X, off, target, g);
        }
        const s = rate / (end - start);
        for (const name of names) {
          const w = this[name], gr = g[name], v = vel[name];
          for (let i = 0; i < w.length; i++) { v[i] = momentum * v[i] - s * gr[i]; w[i] += v[i]; }
        }
      }
      if (onEpoch) await onEpoch(epoch + 1, loss / n);
    }
  }

  accuracy(X, y) {
    let ok = 0;
    for (let k = 0; k < y.length; k++) {
      const p = this.forward(X, k * INPUTS);
      let best = 0;
      for (let c = 1; c < this.C; c++) if (p[c] > p[best]) best = c;
      if (best === y[k]) ok++;
    }
    return y.length ? ok / y.length : 0;
  }
}

// ---------------------------------------------------------------------------
// Detection on one frame + mapping detections into world coordinates
// ---------------------------------------------------------------------------
const patchBuf = new Float32Array(INPUTS);

/** Runs the network over every window and keeps the confident, non-overlapping hits. */
export function detect(net, rgbd, threshold = 0.9) {
  const hits = [];
  for (const win of WINDOWS) {
    extractPatch(rgbd.rgba, win, patchBuf, 0);
    const p = net.forward(patchBuf, 0);
    let best = 0;
    for (let c = 1; c < p.length; c++) if (p[c] > p[best]) best = c;
    if (best !== 0 && p[best] >= threshold) hits.push({ ...win, cls: best, score: p[best] });
  }
  // non-maximum suppression: the most confident window wins over its neighbours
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
  // Where is each hit in the world? Around the middle of the window the object is the nearest
  // thing (ground behind it is farther), so take a low percentile of the depths there, then
  // use the centre of the pixels at that depth as the object's direction.
  const world = new THREE.Vector3(), ds = [];
  for (const h of kept) {
    ds.length = 0;
    const q = h.win / 4, x0 = h.x + q, x1 = h.x + h.win - q, y0 = h.y + q, y1 = h.y + h.win / 2 + q / 2;
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) ds.push(rgbd.depth[y * FRAME_W + x]);
    }
    ds.sort((a, b) => a - b);
    h.dist = ds[Math.floor(ds.length * 0.1)];
    let sx = 0, sy = 0, n = 0;
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        if (Math.abs(rgbd.depth[y * FRAME_W + x] - h.dist) < 2.5) { sx += x; sy += y; n++; }
      }
    }
    rgbd.toWorld(n ? sx / n : h.x + h.win / 2, n ? sy / n : h.y + h.win / 2, h.dist, world);
    h.wx = world.x; h.wz = world.z;
  }
  return kept.filter((h) => h.dist < MAX_RANGE);
}

/** Landmarks = objects the AI believes exist, built up from repeated detections. */
export class LandmarkMap {
  constructor(mergeRadius = 6, confirmHits = 3) {
    this.items = [];
    this.mergeRadius = mergeRadius;
    this.confirmHits = confirmHits;
  }

  add(hits) {
    for (const h of hits) {
      let best = null, bestD = this.mergeRadius;
      for (const m of this.items) {
        if (m.cls !== h.cls) continue;
        const d = Math.hypot(m.x - h.wx, m.z - h.wz);
        if (d < bestD) { best = m; bestD = d; }
      }
      if (best) {                                     // seen again: refine the position estimate
        best.hits++;
        const a = 1 / Math.min(best.hits, 12);
        best.x += (h.wx - best.x) * a;
        best.z += (h.wz - best.z) * a;
      } else {
        this.items.push({ cls: h.cls, x: h.wx, z: h.wz, hits: 1 });
      }
    }
  }

  confirmed() { return this.items.filter((m) => m.hits >= this.confirmHits); }

  /** Compares the confirmed landmarks with the true objects (for the score display only). */
  score(objects, seen, tolerance = 7) {
    const confirmed = this.confirmed();
    const pairs = [];
    confirmed.forEach((m, mi) => {
      m.correct = false;
      objects.forEach((o, oi) => {
        if (o.cls !== m.cls) return;
        const d = Math.hypot(o.x - m.x, o.z - m.z);
        if (d < tolerance) pairs.push({ mi, oi, d });
      });
    });
    pairs.sort((a, b) => a.d - b.d);                  // closest pairs are matched first, one-to-one
    const usedM = new Set(), usedO = new Set();
    for (const p of pairs) {
      if (usedM.has(p.mi) || usedO.has(p.oi)) continue;
      usedM.add(p.mi); usedO.add(p.oi);
      confirmed[p.mi].correct = true;
    }
    const tp = usedM.size, fp = confirmed.length - tp;
    return { tp, fp, seen: seen.size, total: objects.length };
  }
}
