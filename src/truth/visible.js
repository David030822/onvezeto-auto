// Ground truth for a camera view: which simulator objects are visible, and where on screen.
// Moved out of the RGB-D camera (reference/felderito-dron/src/detector.js, visibleObjects)
// because it reads the simulator's object list. Training labels and scoring only: perception,
// driving and safety never import from src/truth/.
import * as THREE from 'three';

const _v = new THREE.Vector3();
const _inv = new THREE.Matrix4();

/**
 * @param {import('../sensors/rgbd.js').RGBDCamera} cam  after capture(), so cam.depth is current
 * @param {{cls: number, x: number, y: number, z: number, h: number, r: number}[]} objects
 * @param {{minZ?: number, maxZ?: number}} [range]  view-depth window, as in the drone (4–110 m)
 */
export function visibleObjects(cam, objects, { minZ = 4, maxZ = 110 } = {}) {
  const W = cam.width, H = cam.height, depth = cam.depth;
  const out = [];
  const focal = H / 2 / cam.tanHalf;
  cam.camera.updateMatrixWorld();
  _inv.copy(cam.camera.matrixWorld).invert();
  for (const o of objects) {
    _v.set(o.x, o.y + o.h * 0.5, o.z).applyMatrix4(_inv);
    const z = -_v.z;
    if (z < minZ || z > maxZ) continue;
    const px = W / 2 + (_v.x / z) * focal, py = H / 2 - (_v.y / z) * focal;
    if (px < 0 || px >= W || py < 0 || py >= H) continue;
    // occlusion test: something in a small neighbourhood must be at the object's distance
    let seen = false;
    for (let dy = -2; dy <= 2 && !seen; dy += 2) {
      for (let dx = -2; dx <= 2 && !seen; dx += 2) {
        const xx = Math.min(W - 1, Math.max(0, Math.round(px) + dx));
        const yy = Math.min(H - 1, Math.max(0, Math.round(py) + dy));
        if (Math.abs(depth[yy * W + xx] - z) < o.r + 1.5) seen = true;
      }
    }
    if (seen) out.push({ obj: o, cls: o.cls, px, py, size: (o.h * focal) / z, z });
  }
  return out;
}
