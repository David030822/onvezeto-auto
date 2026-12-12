// People on screen (M3.4): each body part of every person is one instance of a per-part
// instanced mesh (torso, head, upper arms, forearms, thighs, shins with feet): seven draw calls
// for everyone. No SkinnedMesh: the depth pass renders instanced meshes posed, but would draw a
// skinned mesh in its bind pose (CLAUDE.md, "Depth pass").
//
// Joint hierarchy and forward kinematics (course link: Kinect decks, forward kinematics and
// quaternions): every joint is a rotation, kept as a quaternion, about the body's lateral axis;
// a part's world matrix is the product of the matrices along its chain:
//   body (position, heading) → hip (flexion) → thigh → knee (flexion) → shin
//   body → shoulder (flexion) → upper arm → elbow (flexion) → forearm
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { paint } from '../world/geometry.js';
import { BODY } from './walk.js';

const SKIN = [0xe8c4a0, 0xc69472, 0x8d5a3c, 0xf0d2b6];
const SHIRT = [0x3e6a9a, 0xb84a3a, 0xd9c66b, 0x4f7a4a, 0xe5e5e0, 0x6a4a7a, 0x2d3236];
const TROUSERS = [0x2b3442, 0x3b3b3b, 0x6b5a45, 0x1f2a44, 0x8a8a8a];

/** Box from y0 down to y0 − len (a limb hanging from its joint), w wide, d deep. */
function limb(len, w, d) {
  const g = new THREE.BoxGeometry(d, len, w);
  g.translate(0, -len / 2, 0);
  return g;
}

export class PedestrianMesh {
  constructor(material, rand, count) {
    const white = 0xffffff;
    const mk = (geo, n, name) => {
      const m = new THREE.InstancedMesh(geo, material, n);
      m.name = name;
      m.frustumCulled = false;
      return m;
    };
    // Parts painted white and tinted per person (clothes and skin) through instance colours.
    const torso = new THREE.BoxGeometry(0.24, BODY.torso, 0.4);
    torso.translate(0, BODY.torso / 2, 0);
    const shin = mergeGeometries([paint(limb(BODY.shin, 0.12, 0.13), white, 0.05, rand), paint((() => {
      const f = new THREE.BoxGeometry(0.24, 0.07, 0.1); f.translate(0.05, -BODY.shin + 0.035, 0); return f;
    })(), 0x2a2a2a, 0.05, rand)]);
    this.parts = {
      torso: mk(paint(torso, white, 0.05, rand), count, 'person-torso'),
      head: mk(paint(new THREE.BoxGeometry(0.2, BODY.head, 0.18), white, 0.05, rand), count, 'person-head'),
      thigh: mk(paint(limb(BODY.thigh, 0.15, 0.16), white, 0.05, rand), count * 2, 'person-thigh'),
      shin: mk(shin, count * 2, 'person-shin'),
      upperArm: mk(paint(limb(BODY.upperArm, 0.09, 0.1), white, 0.05, rand), count * 2, 'person-upper-arm'),
      forearm: mk(paint(limb(BODY.forearm, 0.08, 0.09), white, 0.05, rand), count * 2, 'person-forearm'),
    };
    this.meshes = Object.values(this.parts);
    this.colored = false;
    // Scratch, reused every frame.
    this.root = new THREE.Matrix4(); this.j1 = new THREE.Matrix4(); this.j2 = new THREE.Matrix4();
    this.m = new THREE.Matrix4(); this.l = new THREE.Matrix4();
    this.q = new THREE.Quaternion(); this.v = new THREE.Vector3(); this.s = new THREE.Vector3();
    this.Z = new THREE.Vector3(0, 0, 1); this.Y = new THREE.Vector3(0, 1, 0); this.one = new THREE.Vector3(1, 1, 1);
    this.c = new THREE.Color();
  }

  /** Local transform: translate by (x, y, z), then rotate by angle about the lateral (z) axis. */
  joint(out, x, y, z, angle) {
    this.q.setFromAxisAngle(this.Z, angle);
    return out.compose(this.v.set(x, y, z), this.q, this.one);
  }

  setColors(people) {
    const P = this.parts;
    people.forEach((p, i) => {
      const [a, b, c] = p.colors;
      const skin = SKIN[Math.floor(a * SKIN.length)], shirt = SHIRT[Math.floor(b * SHIRT.length)], legs = TROUSERS[Math.floor(c * TROUSERS.length)];
      P.torso.setColorAt(i, this.c.setHex(shirt));
      P.head.setColorAt(i, this.c.setHex(skin));
      for (let k = 0; k < 2; k++) {
        P.thigh.setColorAt(2 * i + k, this.c.setHex(legs));
        P.shin.setColorAt(2 * i + k, this.c.setHex(legs));
        P.upperArm.setColorAt(2 * i + k, this.c.setHex(shirt));
        P.forearm.setColorAt(2 * i + k, this.c.setHex(skin));
      }
    });
    for (const m of this.meshes) m.instanceColor.needsUpdate = true;
    this.colored = true;
  }

  /** Poses everyone: people with { x, z, heading, scale, pose (walk.js gait), record.y }. */
  update(people) {
    if (!this.colored) this.setColors(people);
    const P = this.parts, B = BODY;
    for (let i = 0; i < people.length; i++) {
      const p = people[i], s = p.scale, g = p.pose;
      // Body: on the ground at (x, y, z), turned to its heading, scaled; the pelvis at pelvisY.
      this.q.setFromAxisAngle(this.Y, -p.heading);
      this.root.compose(this.v.set(p.x, p.record.y + g.pelvisY, p.z), this.q, this.s.set(s, s, s));
      P.torso.setMatrixAt(i, this.root);
      P.head.setMatrixAt(i, this.m.multiplyMatrices(this.root, this.joint(this.l, 0, B.torso + 0.03 + B.head / 2, 0, 0)));
      for (let k = 0; k < 2; k++) {
        const side = k ? 1 : -1;
        // Leg: hip joint, thigh, knee joint, shin. Positions are unscaled: root carries the scale.
        this.j1.multiplyMatrices(this.root, this.joint(this.l, 0, 0, side * B.hipHalf, g.hip[k]));
        P.thigh.setMatrixAt(2 * i + k, this.j1);
        this.j2.multiplyMatrices(this.j1, this.joint(this.l, 0, -B.thigh, 0, -g.knee[k]));
        P.shin.setMatrixAt(2 * i + k, this.j2);
        // Arm: shoulder joint, upper arm, elbow joint, forearm.
        this.j1.multiplyMatrices(this.root, this.joint(this.l, 0, B.shoulderY, side * B.shoulderHalf, g.shoulder[k]));
        P.upperArm.setMatrixAt(2 * i + k, this.j1);
        this.j2.multiplyMatrices(this.j1, this.joint(this.l, 0, -B.upperArm, 0, g.elbow[k]));
        P.forearm.setMatrixAt(2 * i + k, this.j2);
      }
    }
    for (const m of this.meshes) m.instanceMatrix.needsUpdate = true;
  }
}
