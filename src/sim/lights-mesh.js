// Traffic-light hardware (M3.1): poles and heads in one merged mesh with the shared vertex-colour
// material, and every lamp in one instanced mesh with an unlit material, so a lamp's colour does
// not depend on the sun (CLAUDE.md, "Things the drone already solved"). Two draw calls for all
// the signals in the city. Lamp colours follow the TrafficLights states each frame.
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { paint } from '../world/geometry.js';
import { DIMS } from '../world/city.js';
import { pointAt } from '../world/lanes.js';

const POLE = 0x3b4044, HEAD = 0x1f2326;
// Lit and unlit lamp colours. Unlit lamps stay faintly visible, as real ones do by day.
const LAMP = {
  red: [new THREE.Color(0xff3326), new THREE.Color(0x3a1512)],
  amber: [new THREE.Color(0xffb21a), new THREE.Color(0x3a2a10)],
  green: [new THREE.Color(0x2bff7a), new THREE.Color(0x0f3320)],
};
const CAR_LAMPS = ['red', 'amber', 'green'];               // top to bottom
const PED_LAMPS = ['red', 'green'];

/**
 * @param {object} world  createCityWorld() result (city, lanes, crossings)
 * @param {import('./lights.js').TrafficLights} lights
 * @param {THREE.Material} material  the shared vertex-colour material
 * @param {() => number} rand  seeded stream for the paint jitter
 */
export function buildSignalMeshes(world, lights, material, rand) {
  const parts = [], lamps = [], posts = [], heads = [];
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0);
  const p = { x: 0, z: 0, heading: 0 };

  // A post standing at (x, z) with a head facing direction `face` (radians, atan2(dz, dx)).
  // Local frame of the head: +x out of its front, so it is rotated by −face about y.
  function post(x, z, face, height, lampNames, size) {
    const base = DIMS.kerb;
    posts.push({ x, z });                          // solid for the car (solid.js)
    const pole = new THREE.CylinderGeometry(0.06, 0.08, height, 6, 1);
    pole.translate(0, base + height / 2, 0);
    const h = lampNames.length * size * 1.25 + 0.1;
    const head = new THREE.BoxGeometry(0.28, h, size * 1.4);
    head.translate(0.12, base + height + h / 2 - 0.1, 0);
    q.setFromAxisAngle(up, -face);
    m.compose(new THREE.Vector3(x, 0, z), q, new THREE.Vector3(1, 1, 1));
    for (const g of [paint(pole, POLE, 0.08, rand), paint(head, HEAD, 0.08, rand)]) parts.push(g.applyMatrix4(m));
    // The head as an object for training labels (M4.3): bottom y, height, facing.
    const centre = new THREE.Vector3(0.12, 0, 0).applyAxisAngle(up, -face);
    heads.push({ x: x + centre.x, y: base + height - 0.1, z: z + centre.z, h, face, lamps: lampNames.length });
    lampNames.forEach((color, k) => {
      const local = new THREE.Vector3(0.27, base + height + h - 0.1 - (k + 0.5) * size * 1.25 - 0.05, 0).applyAxisAngle(up, -face);
      lamps.push({ color, x: x + local.x, y: local.y, z: z + local.z, face, size });
    });
  }

  // Vehicle signals: one post per signalised approach, on the sidewalk beside the stop line of
  // the rightmost lane, facing the oncoming traffic.
  const cars = [];
  for (const lane of world.lanes.lanes) {
    if (lights.laneNode[lane.id] < 0 || lane.right !== -1) continue;
    pointAt(lane, lane.stopS, p);
    const off = DIMS.lane / 2 + 0.9;
    const x = p.x - Math.sin(p.heading) * off, z = p.z + Math.cos(p.heading) * off;
    const first = lamps.length;
    post(x, z, p.heading + Math.PI, 3.2, CAR_LAMPS, 0.26);
    cars.push({ lane: lane.id, first });
    heads[heads.length - 1].lane = lane.id;
  }
  // Pedestrian signals: a post at each end of a signalised zebra, facing across the street.
  const peds = [];
  for (const c of world.crossings) {
    if (!c.signal || !lights.offset.has(c.node)) continue;
    const [ax, az] = c.axis === 'x' ? [1, 0] : [0, 1];
    for (const sgn of [-1, 1]) {
      const reach = c.length / 2 + 0.7;
      const first = lamps.length;
      post(c.x + ax * sgn * reach, c.z + az * sgn * reach, Math.atan2(-az * sgn, -ax * sgn), 2.2, PED_LAMPS, 0.2);
      peds.push({ crossing: c, first });
      heads[heads.length - 1].crossing = c;
    }
  }

  const hardware = new THREE.Mesh(mergeGeometries(parts), material);
  hardware.name = 'signal-hardware';
  const lampGeo = new THREE.BoxGeometry(0.06, 1, 1);
  // Fog stays on: it is part of the image the networks see, lamps included.
  const lampMesh = new THREE.InstancedMesh(lampGeo, new THREE.MeshBasicMaterial({ color: 0xffffff }), lamps.length);
  lampMesh.name = 'signal-lamps';
  lampMesh.frustumCulled = false;                 // as the drone's instances (CLAUDE.md)
  lamps.forEach((l, i) => {
    q.setFromAxisAngle(up, -l.face);
    m.compose(new THREE.Vector3(l.x, l.y, l.z), q, new THREE.Vector3(1, l.size, l.size));
    lampMesh.setMatrixAt(i, m);
    lampMesh.setColorAt(i, LAMP[l.color][1]);
  });

  const lit = new Uint8Array(lamps.length);       // what each lamp shows now, to skip unchanged ones
  return {
    hardware, lamps: lampMesh, posts, heads, count: { vehicle: cars.length, pedestrian: peds.length, lamps: lamps.length },
    /** Sets the lamp colours for simulation time t. Returns how many lamps are lit green. */
    update(t) {
      let changed = false, greens = 0;
      const set = (i, on) => {
        if (on && lamps[i].color === 'green') greens++;
        const v = on ? 1 : 0;
        if (lit[i] === v + 1) return;
        lit[i] = v + 1;
        lampMesh.setColorAt(i, LAMP[lamps[i].color][on ? 0 : 1]);
        changed = true;
      };
      for (const c of cars) {
        const s = lights.signalState(c.lane, t);
        set(c.first, s === 'red'); set(c.first + 1, s === 'amber'); set(c.first + 2, s === 'green');
      }
      for (const pd of peds) {
        const s = lights.crossingState(pd.crossing, t);
        set(pd.first, s === 'wait'); set(pd.first + 1, s === 'walk');
      }
      if (changed) lampMesh.instanceColor.needsUpdate = true;
      return greens;
    },
  };
}
