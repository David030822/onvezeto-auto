// Test page for the RGB-D camera: builds the placeholder scene and exposes the camera and a few
// helpers on window.__rgbd. Bundled by test/browser/rgbd.mjs; not part of the app build.
import * as THREE from 'three';
import { RGBDCamera } from '../../src/sensors/rgbd.js';
import { createPlaceholderWorld, PLACEHOLDER_BOX } from '../../src/world/placeholder.js';

const renderer = new THREE.WebGLRenderer({ canvas: document.querySelector('canvas') });
renderer.setClearColor(0x123456, 1);
const scene = new THREE.Scene();
const world = createPlaceholderWorld();
scene.add(world.group);
scene.background = world.background;
scene.fog = world.fog;
const b = PLACEHOLDER_BOX;
const boxBounds = new THREE.Box3(
  new THREE.Vector3(b.x - b.w / 2, b.y - b.h / 2, b.z - b.d / 2),
  new THREE.Vector3(b.x + b.w / 2, b.y + b.h / 2, b.z + b.d / 2),
);

// An instanced box to exercise the USE_INSTANCING branch of the depth shader.
const inst = new THREE.InstancedMesh(new THREE.BoxGeometry(2, 2, 2), new THREE.MeshLambertMaterial({ color: 0x3366ff }), 1);
inst.frustumCulled = false;
inst.setMatrixAt(0, new THREE.Matrix4().makeTranslation(30, 1, 0));
scene.add(inst);
const instBounds = new THREE.Box3(new THREE.Vector3(29, 0, -1), new THREE.Vector3(31, 2, 1));

const cameras = {
  default: new RGBDCamera(renderer, scene),
  custom: new RGBDCamera(renderer, scene, { width: 128, height: 96, fov: 80, near: 0.2, far: 120 }),
};

/** Captures from `pos` looking at `look` and returns what the test checks for pixel (px, py). */
function probe(name, pos, look, px, py) {
  const cam = cameras[name];
  const p = new THREE.Vector3(...pos);
  const m = new THREE.Matrix4().lookAt(p, new THREE.Vector3(...look), new THREE.Vector3(0, 1, 0));
  const q = new THREE.Quaternion().setFromRotationMatrix(m);
  cam.capture(p, q);
  const W = cam.width, H = cam.height;
  if (px === undefined) { px = W / 2; py = H / 2; }
  const d = cam.depth[py * W + px];
  const w = cam.toWorld(px, py, d, new THREE.Vector3());
  // Expected: cast the same pixel's ray analytically against the known boxes.
  const ndc = new THREE.Vector2(((px + 0.5) / W) * 2 - 1, 1 - ((py + 0.5) / H) * 2);
  const ray = new THREE.Raycaster();
  ray.setFromCamera(ndc, cam.camera);
  const hits = [boxBounds, instBounds].map((bb) => ray.ray.intersectBox(bb, new THREE.Vector3())).filter(Boolean);
  hits.sort((a, c) => a.distanceTo(p) - c.distanceTo(p));
  const hit = hits[0] || null;
  const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(q);
  const expectedDepth = hit ? hit.clone().sub(p).dot(fwd) : null;
  const ci = cam.pixelIndex(px, py);
  return {
    depth: d, expectedDepth,
    world: w.toArray(), expectedWorld: hit ? hit.toArray() : null,
    rgb: [cam.rgba[ci], cam.rgba[ci + 1], cam.rgba[ci + 2]],
    topRgb: (() => { const i = cam.pixelIndex(W / 2, 0); return [cam.rgba[i], cam.rgba[i + 1], cam.rgba[i + 2]]; })(),
    topDepth: cam.depth[W / 2],
    far: cam.far,
    restored: scene.fog === world.fog && scene.background === world.background && scene.overrideMaterial === null
      && renderer.getRenderTarget() === null && renderer.getClearColor(new THREE.Color()).getHex() === 0x123456,
  };
}

function timeCaptures(name, n) {
  const cam = cameras[name];
  const p = new THREE.Vector3(0, 1.5, 12), q = new THREE.Quaternion();
  cam.capture(p, q);
  const t0 = performance.now();
  for (let i = 0; i < n; i++) cam.capture(p, q);
  return (performance.now() - t0) / n;
}

/**
 * Every pixel of frames looking along the ground plane (y = 0) from car-camera height, against the
 * analytic depth of its ray (the box and the ground): how many pixels are off by more than 0.25 m
 * or 3% (a pixel near the horizon covers metres of ground), and the worst error. Guards the depth
 * packing (M5.5): one step of its top byte is far / 255 = 1.57 m.
 */
function wholeFrame(name, poses) {
  const cam = cameras[name], W = cam.width, H = cam.height;
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2(), hit = new THREE.Vector3();
  let bad = 0, worst = 0, checked = 0;
  const samples = [];
  for (const [pos, look] of poses) {
    const p = new THREE.Vector3(...pos);
    const q = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().lookAt(p, new THREE.Vector3(...look), new THREE.Vector3(0, 1, 0)));
    cam.capture(p, q);
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(q);
    for (let py = 0; py < H; py++) {
      for (let px = 0; px < W; px++) {
        ndc.set(((px + 0.5) / W) * 2 - 1, 1 - ((py + 0.5) / H) * 2);
        ray.setFromCamera(ndc, cam.camera);
        let best = Infinity;
        for (const bb of [boxBounds, instBounds]) if (ray.ray.intersectBox(bb, hit)) best = Math.min(best, hit.sub(p).dot(fwd));
        const dy = ray.ray.direction.y;
        if (dy < -1e-4) { const t = -p.y / dy; const gx = p.x + ray.ray.direction.x * t, gz = p.z + ray.ray.direction.z * t;
          if (Math.abs(gx) < 100 && Math.abs(gz) < 100) best = Math.min(best, t * ray.ray.direction.dot(fwd)); }
        if (!(best < 60)) continue;
        checked++;
        const e = Math.abs(cam.depth[py * W + px] - best);
        if (e > Math.max(0.25, 0.03 * best)) { bad++; if (samples.length < 40 && (bad % 50 === 1)) samples.push([px, py, +best.toFixed(2), +cam.depth[py * W + px].toFixed(2)]); }
        worst = Math.max(worst, e);
      }
    }
  }
  return { checked, bad, worst, samples };
}

window.__rgbd = { probe, timeCaptures, wholeFrame, ready: true };
