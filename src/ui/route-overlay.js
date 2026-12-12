// "#route" overlay: the current route as a ribbon on the road, like a sat-nav's line, for checking
// the planner by eye. It shows ground truth (the planned path over the lane graph), so it is for
// the person watching; the sensor cameras of M4 must not render it.
import * as THREE from 'three';

const WIDTH = 0.8;                         // m
const LIFT = 0.07;                         // above the road paint (0.02–0.05), below kerbs

export function buildRouteOverlay(route) {
  const { xs, zs } = route, n = xs.length;
  const pos = new Float32Array(n * 2 * 3), idx = [];
  for (let i = 0; i < n; i++) {
    // Normal from the neighbouring points; at corners the average of both pieces.
    const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1);
    let dx = xs[b] - xs[a], dz = zs[b] - zs[a];
    const len = Math.hypot(dx, dz) || 1;
    dx /= len; dz /= len;
    const nx = -dz * WIDTH / 2, nz = dx * WIDTH / 2;
    pos.set([xs[i] - nx, LIFT, zs[i] - nz, xs[i] + nx, LIFT, zs[i] + nz], i * 6);
    if (i > 0) { const k = 2 * i; idx.push(k - 2, k, k - 1, k - 1, k, k + 1); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setIndex(idx);
  const mesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial({
    color: 0xff5fd2, transparent: true, opacity: 0.75, depthWrite: false, side: THREE.DoubleSide,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  }));
  mesh.name = 'route-overlay';
  mesh.frustumCulled = false;
  return mesh;
}
