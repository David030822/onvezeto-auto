// The car: an original low-poly electric SUV of our own design (CLAUDE.md rule 4). Closed front
// with no grille (electric), a light bar across the nose and the tail, dark cladding over the
// wheel arches, a glass cabin that leans back. No real make, model or badge.
//
// Built as a joint hierarchy, the same way the pedestrians will be in M3 (rigid parts, no
// SkinnedMesh, so the depth pass sees them posed):
//   car (pose: position + rotation about y)
//   ├─ body (one merged mesh)
//   └─ 4 × wheel pivot (front ones turn about y to steer)
//         └─ wheel (spins about its axle)
// Each wheel's world transform is the product of its parents' transforms: forward kinematics, with
// the rotations kept as quaternions inside three.js (course link: Kinect decks, forward kinematics
// and quaternions).
//
// Local frame: x forward, y up, z to the right; the origin is the centre of the rear axle on the
// ground, which is the reference point of the bicycle model (vehicle.js).
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { paint } from '../world/geometry.js';

// Dimensions live in car-dims.js so the simulator can use them without three.js.
import { CAR } from './car-dims.js';
export { CAR };

const PAINT = { body: 0x3a8f8a, cladding: 0x2b2f33, glass: 0x24313b, light: 0xf2f0e6, tail: 0xc8322e, tyre: 0x1d1f22, hub: 0xaeb4b8 };

/** Box from min to max corners, with an optional function that moves its vertices (tapering). */
function box(x0, y0, z0, x1, y1, z1, shape) {
  const g = new THREE.BoxGeometry(x1 - x0, y1 - y0, z1 - z0);
  g.translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
  if (shape) {
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const v = shape(p.getX(i), p.getY(i), p.getZ(i));
      p.setXYZ(i, v[0], v[1], v[2]);
    }
  }
  return g;
}

/**
 * The body as one geometry. `only` picks a part for instanced traffic (traffic-mesh.js):
 * 'panels' (body-colour panels, painted white so an instance colour can tint them) or 'trim'
 * (everything else, which keeps its own colours).
 */
export function makeBodyGeometry(rand, only = null) {
  const panel = only === 'panels' ? 0xffffff : PAINT.body;
  const front = CAR.length - CAR.rearOverhang;       // front bumper, ahead of the rear axle
  const rear = -CAR.rearOverhang;
  const hw = CAR.width / 2;
  const parts = [];
  // Lower body, high off the ground as on an SUV, so the wheels show below it. The bonnet
  // slopes down towards the nose.
  parts.push(paint(box(rear, 0.55, -hw, front, 1.05, hw, (x, y, z) => [
    y > 1 && x > front - 0.01 ? x - 0.3 : y > 1 && x < rear + 0.01 ? x + 0.08 : x, y, z,
  ]), panel, 0.06, rand));
  // Dark sill between the wheels, and arches over each wheel, a touch wider than the body.
  parts.push(paint(box(0.45, 0.42, -hw - 0.015, CAR.wheelbase - 0.45, 0.6, hw + 0.015), PAINT.cladding, 0.08, rand));
  for (const ax of [0, CAR.wheelbase]) {
    parts.push(paint(box(ax - 0.5, 0.55, -hw - 0.02, ax + 0.5, 0.82, hw + 0.02, (x, y, z) => [
      // Trapezoid arch: narrower at the top.
      y > 0.8 ? ax + (x - ax) * 0.7 : x, y, z,
    ]), PAINT.cladding, 0.08, rand));
  }
  // Bumpers in the cladding colour.
  parts.push(paint(box(front - 0.04, 0.42, -hw + 0.05, front + 0.01, 0.62, hw - 0.05), PAINT.cladding, 0.08, rand));
  parts.push(paint(box(rear - 0.01, 0.42, -hw + 0.05, rear + 0.04, 0.62, hw - 0.05), PAINT.cladding, 0.08, rand));
  // Cabin: tall glass house, raked windscreen, near-upright tailgate, narrower at the top.
  const c0 = rear + 0.12, c1 = 2.7;
  parts.push(paint(box(c0, 1.05, -hw + 0.08, c1, CAR.height - 0.04, hw - 0.08, (x, y, z) => {
    if (y < 1.5) return [x, y, z];
    const nx = x > c1 - 0.01 ? x - 0.8 : x < c0 + 0.01 ? x + 0.12 : x;
    return [nx, y, z * 0.92];
  }), PAINT.glass, 0.05, rand));
  // Roof panel in body colour, on top of the glass, reaching back to the tailgate.
  parts.push(paint(box(c0 + 0.12, CAR.height - 0.04, -hw + 0.16, c1 - 0.82, CAR.height, hw - 0.16), panel, 0.04, rand));
  // Light bars: a full-width strip across the nose and the tail.
  parts.push(paint(box(front - 0.02, 0.9, -hw + 0.1, front + 0.015, 0.97, hw - 0.1), PAINT.light, 0.02, rand));
  parts.push(paint(box(rear - 0.015, 0.92, -hw + 0.1, rear + 0.02, 0.99, hw - 0.1), PAINT.tail, 0.02, rand));
  const keep = only === null ? parts
    : parts.filter((_, i) => (PANEL_PARTS.includes(i)) === (only === 'panels'));
  const geo = mergeGeometries(keep);
  geo.computeVertexNormals();
  return geo;
}
// Indices in `parts` above of the body-colour pieces: the lower body and the roof.
const PANEL_PARTS = [0, 7];

export function makeWheelGeometry(rand) {
  // Axle along z. The tyre has 12 sides; the hub is a pentagon so the spin is visible.
  const tyre = new THREE.CylinderGeometry(CAR.wheelRadius, CAR.wheelRadius, CAR.wheelWidth, 12, 1);
  tyre.rotateX(Math.PI / 2);
  const hub = new THREE.CylinderGeometry(0.2, 0.2, CAR.wheelWidth + 0.02, 5, 1);
  hub.rotateX(Math.PI / 2);
  const geo = mergeGeometries([paint(tyre, PAINT.tyre, 0.25, rand), paint(hub, PAINT.hub, 0.15, rand)]);
  geo.computeVertexNormals();
  return geo;
}

// Lamps that light up (M6, David's "polish the car"): brake lights at the ends of the tail bar,
// reversing lights inside them, amber indicators at the four corners under the light bars. Unlit
// materials, as the traffic lights' lamps (CLAUDE.md: their colour must not depend on the sun);
// each is its own small mesh, drawn only while it is on.
const LAMP_COLORS = { brake: 0xff2a1f, reverse: 0xf4f6ff, indicator: 0xffa21a, head: 0xfff4d8, tail: 0x9a1810 };
const BLINK_HZ = 1.5;                  // indicator flashes per second

/** Merged boxes for one kind of lamp, as [x0, y0, z0, x1, y1, z1] in the car's frame. */
function lampGeometry(boxes) {
  return mergeGeometries(boxes.map((b) => box(...b)));
}

export function makeLamps() {
  const front = CAR.length - CAR.rearOverhang, rear = -CAR.rearOverhang, hw = CAR.width / 2;
  const tail = (z0, z1) => [rear - 0.025, 0.915, z0, rear + 0.005, 0.995, z1];
  const mats = {};
  for (const k in LAMP_COLORS) mats[k] = new THREE.MeshBasicMaterial({ color: LAMP_COLORS[k] });
  const mesh = (boxes, mat, name) => { const m = new THREE.Mesh(lampGeometry(boxes), mat); m.name = name; m.visible = false; return m; };
  const corner = (side) => {
    const z0 = side < 0 ? -hw + 0.08 : hw - 0.33, z1 = z0 + 0.25;
    return [[front - 0.01, 0.83, z0, front + 0.02, 0.89, z1], [rear - 0.025, 0.85, z0, rear + 0.005, 0.905, z1]];
  };
  return {
    brake: mesh([tail(-hw + 0.1, -hw + 0.45), tail(hw - 0.45, hw - 0.1)], mats.brake, 'brake-lamps'),
    reverse: mesh([tail(-0.4, -0.2), tail(0.2, 0.4)], mats.reverse, 'reverse-lamps'),
    left: mesh(corner(-1), mats.indicator, 'indicator-left'),
    right: mesh(corner(1), mats.indicator, 'indicator-right'),
    // Dusk and night (M7.2): headlights inside the indicators, dim tail lights where the brake
    // lights are (the brake lights, drawn just behind them, are the bright ones).
    head: mesh([[front - 0.01, 0.83, -hw + 0.36, front + 0.02, 0.89, -hw + 0.72], [front - 0.01, 0.83, hw - 0.72, front + 0.02, 0.89, hw - 0.36]], mats.head, 'head-lamps'),
    tail: mesh([tail(-hw + 0.1, -hw + 0.45), tail(hw - 0.45, hw - 0.1)].map((b) => [b[0] + 0.004, b[1], b[2], b[3] + 0.004, b[4], b[5]]), mats.tail, 'tail-lamps'),
  };
}

/** The lamp boxes of makeLamps merged into one geometry per colour, for the traffic's instances. */
export function lampGeometries() {
  const L = makeLamps();
  return { head: L.head.geometry, tail: L.tail.geometry };
}

export class CarMesh {
  constructor(material, rand) {
    this.group = new THREE.Group();
    this.group.name = 'car';
    this.body = new THREE.Mesh(makeBodyGeometry(rand), material);
    this.group.add(this.body);
    this.lamps = makeLamps();
    for (const k in this.lamps) this.group.add(this.lamps[k]);
    const wheelGeo = makeWheelGeometry(rand);
    this.pivots = [];
    this.wheels = [];
    const hz = CAR.track / 2;
    // Front left, front right, rear left, rear right (left is -z in the car's frame).
    for (const [x, z] of [[CAR.wheelbase, -hz], [CAR.wheelbase, hz], [0, -hz], [0, hz]]) {
      const pivot = new THREE.Object3D();
      pivot.position.set(x, CAR.wheelRadius, z);
      const wheel = new THREE.Mesh(wheelGeo, material);
      pivot.add(wheel);
      this.group.add(pivot);
      this.pivots.push(pivot);
      this.wheels.push(wheel);
    }
  }

  /**
   * Places the car: (x, z) is the rear axle centre, heading as in the lane graph (atan2(dz, dx),
   * 0 = east). Rotating the local +x axis by -heading about y gives (cos h, 0, sin h).
   */
  setPose(x, z, heading) {
    this.group.position.set(x, 0, z);
    this.group.rotation.y = -heading;
  }

  /**
   * Steering angle at the front wheels (radians, positive turns towards +heading, i.e. to the
   * right) and the wheels' spin angle (radians rolled, positive forward).
   */
  /**
   * Lamps: brake lights, reversing lights, and the indicator (−1 left, 1 right, 0 off), flashing
   * at BLINK_HZ by the time t (s).
   */
  setLamps(brake, reverse, indicator, t) {
    const L = this.lamps, on = (t * BLINK_HZ) % 1 < 0.5;
    L.brake.visible = brake;
    L.reverse.visible = reverse;
    L.left.visible = indicator < 0 && on;
    L.right.visible = indicator > 0 && on;
  }

  /** Headlights and tail lights on or off (dusk and night, M7.2). */
  setHeadlights(on) { this.lamps.head.visible = on; this.lamps.tail.visible = on; }

  setWheels(steer, spin) {
    // A pivot rotation of +a about y turns the wheel to the car's left, so right is negative.
    this.pivots[0].rotation.y = -steer;
    this.pivots[1].rotation.y = -steer;
    // Rolling forward turns the top of the wheel towards +x: a negative rotation about z.
    for (const w of this.wheels) w.rotation.z = -spin;
  }
}
