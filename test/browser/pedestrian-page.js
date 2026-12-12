// Test page for the pedestrian mesh in the depth pass (M3.4): one person seen from the side by an
// RGB-D camera, posed mid-stride and with the legs together. Bundled by test/browser/pedestrian.mjs.
import * as THREE from 'three';
import { RGBDCamera } from '../../src/sensors/rgbd.js';
import { PedestrianMesh } from '../../src/sim/pedestrian-mesh.js';
import { gait, stepLength } from '../../src/sim/walk.js';
import { mulberry32 } from '../../src/noise.js';

const renderer = new THREE.WebGLRenderer({ canvas: document.querySelector('canvas') });
const scene = new THREE.Scene();
scene.add(new THREE.HemisphereLight(0xffffff, 0x444444, 1));
const mesh = new PedestrianMesh(new THREE.MeshLambertMaterial({ vertexColors: true }), mulberry32(3), 1);
for (const m of mesh.meshes) scene.add(m);
const cam = new RGBDCamera(renderer, scene, { width: 160, height: 120, fov: 40, near: 0.2, far: 50 });
// Person at the origin walking along +x; camera 4 m to the side (+z) at hip height, looking at it.
const person = { x: 0, z: 0, heading: 0, scale: 1, record: { y: 0 }, colors: [0.2, 0.4, 0.6], pose: null };
const pos = new THREE.Vector3(0, 0.6, 4);
const q = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().lookAt(pos, new THREE.Vector3(0, 0.6, 0), new THREE.Vector3(0, 1, 0)));

/**
 * Number of separate person segments along the image row at height y (m, on the person's plane),
 * and their extent: a mid-stride pose shows two legs at shin height, legs together show one.
 */
function legSegments(pose, y) {
  person.pose = pose;
  mesh.update([person]);
  cam.capture(pos, q);
  // Row whose ray hits height y at the person's distance.
  const W = cam.width, H = cam.height;
  const row = Math.round(H / 2 - ((y - 0.6) / (4 * cam.tanHalf)) * (H / 2));
  const runs = [];
  let inRun = false;
  for (let x = 0; x < W; x++) {
    const near = cam.depth[row * W + x] < 10;
    if (near && !inRun) runs.push([x, x]);
    if (near) runs[runs.length - 1][1] = x;
    inRun = near;
  }
  return { row, runs };
}

const together = { pelvisY: 0.9, hip: [0, 0], knee: [0, 0], shoulder: [0, 0], elbow: [0, 0], stance: 0 };
window.__ped = { ready: true, stride: () => legSegments(gait(0, stepLength(1.4)), 0.2), together: () => legSegments(together, 0.2) };
