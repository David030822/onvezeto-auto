// Cyclists on screen (M7.3, #126): four instanced meshes for all of them (bicycle, rider's upper
// body, thighs, shins), so eight cyclists cost four draw calls, as the people do (pedestrian-mesh.js).
// No SkinnedMesh: the depth pass renders instances posed (CLAUDE.md, "Depth pass").
//
// Pedalling: the crank angle comes from the distance ridden (traffic.js). Each foot stands on its
// pedal; the hip and knee angles that put it there follow from the two leg lengths (law of
// cosines), and every part's matrix is then the product along the chain
//   bicycle (position, heading) → hip (flexion) → thigh → knee (flexion) → shin
// which is forward kinematics with quaternion joints, the course link (Kinect decks).
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { paint } from '../world/geometry.js';
import { BIKE } from './bike-dims.js';

// In the bicycle's frame: x forward, y up, z to the right; origin on the ground at its middle.
const HALF = BIKE.wheelbase / 2, WR = BIKE.wheelRadius;
const BB = [-0.04, 0.3];                    // bottom bracket (crank axle)
const HIP = [-0.24, 0.98];                  // rider's hip, on the saddle
const THIGH = 0.46, SHIN = 0.47;            // leg lengths, hip to knee and knee to pedal
const SHIRTS = [0x3e6a9a, 0xb84a3a, 0xd9c66b, 0x4f7a4a, 0xe5e5e0, 0xe07a2e];

function tube(x0, y0, x1, y1, w = 0.045) {
  const len = Math.hypot(x1 - x0, y1 - y0), g = new THREE.BoxGeometry(len, w, w);
  g.rotateZ(Math.atan2(y1 - y0, x1 - x0));
  g.translate((x0 + x1) / 2, (y0 + y1) / 2, 0);
  return g;
}
function wheel(x) {
  const g = new THREE.CylinderGeometry(WR, WR, 0.06, 14);
  g.rotateX(Math.PI / 2);
  g.translate(x, WR, 0);
  return g;
}
/** A limb hanging from its joint along −y, as in pedestrian-mesh.js. */
function limb(len, w, d) {
  const g = new THREE.BoxGeometry(d, len, w);
  g.translate(0, -len / 2, 0);
  return g;
}

export function makeBikeGeometry(rand) {
  const white = 0xffffff, dark = 0x1d1f22;
  const saddle = new THREE.BoxGeometry(0.24, 0.05, 0.12); saddle.translate(HIP[0], 0.93, 0);
  const bar = new THREE.BoxGeometry(0.04, 0.04, 0.5); bar.translate(HALF - 0.12, 1.02, 0);
  const geo = mergeGeometries([
    paint(wheel(-HALF), dark, 0.05, rand), paint(wheel(HALF), dark, 0.05, rand),
    // Frame (tinted per bicycle): seat tube, down tube, top tube, stays and fork.
    paint(tube(BB[0], BB[1], HIP[0] + 0.02, 0.9), white, 0.04, rand), paint(tube(BB[0], BB[1], HALF - 0.16, 0.86), white, 0.04, rand),
    paint(tube(HIP[0] + 0.02, 0.86, HALF - 0.16, 0.9), white, 0.04, rand), paint(tube(BB[0], BB[1], -HALF, WR), white, 0.04, rand),
    paint(tube(HIP[0] + 0.02, 0.86, -HALF, WR), white, 0.04, rand), paint(tube(HALF - 0.16, 1.0, HALF, WR), white, 0.04, rand),
    paint(saddle, dark, 0.04, rand), paint(bar, dark, 0.04, rand),
  ]);
  geo.computeVertexNormals();
  return geo;
}

export function makeRiderGeometry(rand) {
  const white = 0xffffff, skin = 0xd9b08c;
  // Torso leaning forward from the hip towards the bars, head above, arms down to the grips.
  const torso = new THREE.BoxGeometry(0.62, 0.2, 0.36);
  torso.rotateZ(0.62); torso.translate(HIP[0] + 0.24, HIP[1] + 0.2, 0);
  const head = new THREE.BoxGeometry(0.2, 0.22, 0.18); head.translate(HIP[0] + 0.52, HIP[1] + 0.5, 0);
  const arms = [-1, 1].map((s) => { const g = tube(HIP[0] + 0.46, HIP[1] + 0.36, HALF - 0.14, 1.03, 0.08); g.translate(0, 0, s * 0.19); return g; });
  const geo = mergeGeometries([paint(torso, white, 0.05, rand), paint(head, skin, 0.05, rand), ...arms.map((g) => paint(g, white, 0.05, rand))]);
  geo.computeVertexNormals();
  return geo;
}

export class BikeMesh {
  constructor(material, rand, count) {
    const mk = (geo, n, name) => {
      const m = new THREE.InstancedMesh(geo, material, Math.max(1, n));
      m.name = name;
      m.frustumCulled = false;            // as every instanced mesh here (CLAUDE.md)
      m.count = n;
      return m;
    };
    const trousers = 0x2b3442;
    this.bike = mk(makeBikeGeometry(rand), count, 'bike-frame');
    this.rider = mk(makeRiderGeometry(rand), count, 'bike-rider');
    this.thigh = mk(paint(limb(THIGH, 0.13, 0.14), trousers, 0.05, rand), count * 2, 'bike-thigh');
    this.shin = mk(paint(limb(SHIN, 0.1, 0.11), trousers, 0.05, rand), count * 2, 'bike-shin');
    this.meshes = [this.bike, this.rider, this.thigh, this.shin];
    this.colored = false;
    this.root = new THREE.Matrix4(); this.m = new THREE.Matrix4(); this.l = new THREE.Matrix4();
    this.q = new THREE.Quaternion(); this.v = new THREE.Vector3(); this.one = new THREE.Vector3(1, 1, 1);
    this.Z = new THREE.Vector3(0, 0, 1); this.c = new THREE.Color();
    this.leg = { hipAngle: 0, kneeX: 0, kneeY: 0, shinAngle: 0 };
  }

  /**
   * The leg on the pedal at crank angle phi: thigh and shin directions (radians from +x, in the
   * bicycle's side plane). Two links of fixed length; the knee forward.
   */
  legAngles(phi, out = this.leg) {
    const px = BB[0] + BIKE.crank * Math.cos(phi), py = BB[1] + BIKE.crank * Math.sin(phi);
    const dx = px - HIP[0], dy = py - HIP[1], d = Math.min(Math.hypot(dx, dy), THIGH + SHIN - 1e-3);
    const bend = Math.acos(Math.max(-1, Math.min(1, (THIGH * THIGH + d * d - SHIN * SHIN) / (2 * THIGH * d))));
    out.hipAngle = Math.atan2(dy, dx) + bend;                       // knee in front of the hip-pedal line
    out.kneeX = HIP[0] + THIGH * Math.cos(out.hipAngle);
    out.kneeY = HIP[1] + THIGH * Math.sin(out.hipAngle);
    out.shinAngle = Math.atan2(py - out.kneeY, px - out.kneeX);
    return out;
  }

  /** Places every cyclist (traffic agents with `bike`: record x, z, heading; `crank`). */
  update(bikes) {
    const n = bikes.length;
    if (!this.colored && n) {
      bikes.forEach((a, i) => {
        this.bike.setColorAt(i, this.c.setHex(a.record.color));
        this.rider.setColorAt(i, this.c.setHex(SHIRTS[a.id % SHIRTS.length]));
      });
      this.bike.instanceColor.needsUpdate = this.rider.instanceColor.needsUpdate = true;
      this.colored = true;
    }
    for (let i = 0; i < n; i++) {
      const a = bikes[i], r = a.record;
      this.q.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, -r.heading);
      this.root.compose(this.v.set(r.x, 0, r.z), this.q, this.one);
      this.bike.setMatrixAt(i, this.root);
      this.rider.setMatrixAt(i, this.root);
      for (let side = 0; side < 2; side++) {
        const L = this.legAngles(a.crank + side * Math.PI), z = side ? 0.11 : -0.11;
        // hip joint: about z, so the limb's −y points along the thigh
        this.q.setFromAxisAngle(this.Z, L.hipAngle + Math.PI / 2);
        this.l.compose(this.v.set(HIP[0], HIP[1], z), this.q, this.one);
        this.thigh.setMatrixAt(i * 2 + side, this.m.multiplyMatrices(this.root, this.l));
        this.q.setFromAxisAngle(this.Z, L.shinAngle + Math.PI / 2);
        this.l.compose(this.v.set(L.kneeX, L.kneeY, z), this.q, this.one);
        this.shin.setMatrixAt(i * 2 + side, this.m.multiplyMatrices(this.root, this.l));
      }
    }
    this.bike.count = this.rider.count = n;
    this.thigh.count = this.shin.count = n * 2;
    for (const mesh of this.meshes) mesh.instanceMatrix.needsUpdate = true;
  }
}
