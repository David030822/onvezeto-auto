// The traffic on screen (M3.2): every car in three instanced meshes (body-colour panels tinted
// per car, the rest of the body, and the wheels), so 30 cars cost three draw calls. Same body as
// the ego car (car-mesh.js); each wheel is placed by the same joint chain as there, car → pivot
// (steer) → wheel (spin), multiplied out by hand: forward kinematics.
import * as THREE from 'three';
import { makeBodyGeometry, makeWheelGeometry, lampGeometries, CAR } from './car-mesh.js';

export class TrafficMesh {
  constructor(material, rand, capacity) {
    this.capacity = capacity;
    const make = (geo, n, name) => {
      const m = new THREE.InstancedMesh(geo, material, n);
      m.name = name;
      m.frustumCulled = false;            // as the drone's instances (CLAUDE.md)
      m.count = 0;
      return m;
    };
    this.panels = make(makeBodyGeometry(rand, 'panels'), capacity, 'traffic-panels');
    this.trim = make(makeBodyGeometry(rand, 'trim'), capacity, 'traffic-trim');
    this.wheels = make(makeWheelGeometry(rand), capacity * 4, 'traffic-wheels');
    // Head and tail lights of the moving cars at dusk and night (M7.2): unlit, one instanced mesh
    // each, hidden by day. Parked cars stay dark.
    const lamps = lampGeometries();
    this.heads = make(lamps.head, capacity, 'traffic-head-lamps');
    this.tails = make(lamps.tail, capacity, 'traffic-tail-lamps');
    this.heads.material = new THREE.MeshBasicMaterial({ color: 0xfff4d8 });
    this.tails.material = new THREE.MeshBasicMaterial({ color: 0x9a1810 });
    this.heads.visible = this.tails.visible = false;
    this.meshes = [this.panels, this.trim, this.wheels, this.heads, this.tails];
    this.colors = new Uint32Array(capacity);
    // Scratch objects, reused every frame.
    this.body = new THREE.Matrix4();
    this.local = new THREE.Matrix4();
    this.m = new THREE.Matrix4();
    this.q = new THREE.Quaternion();
    this.e = new THREE.Euler();
    this.v = new THREE.Vector3();
    this.one = new THREE.Vector3(1, 1, 1);
    this.c = new THREE.Color();
  }

  /**
   * Places every car: moving agents ({ vehicle, spin, record.color }) first, then parked car
   * records ({ x, y, z, heading, color }), which never move but share the same instances.
   */
  update(agents, parked = []) {
    let n = 0;
    for (const a of agents) {
      if (a.ego || a.bike) continue;              // cyclists have their own mesh (bike-mesh.js)
      n = this.place(n, a.vehicle.x, 0, a.vehicle.z, a.vehicle.heading, a.vehicle.steer, a.spin, a.record.color);
    }
    this.heads.count = this.tails.count = n;
    for (const p of parked) n = this.place(n, p.x, p.y, p.z, p.heading, 0, 0, p.color);
    this.panels.count = this.trim.count = n;
    this.wheels.count = n * 4;
    for (const mesh of this.meshes) mesh.instanceMatrix.needsUpdate = true;
  }

  /** Head and tail lights of the moving cars on or off. */
  setLights(on) { this.heads.visible = this.tails.visible = on; }

  /** Writes car n's body and wheel matrices; returns n + 1. */
  place(n, x, y, z, heading, steer, spin, color) {
    const hz = CAR.track / 2;
    this.q.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, -heading);
    this.body.compose(this.v.set(x, y, z), this.q, this.one);
    this.panels.setMatrixAt(n, this.body);
    this.trim.setMatrixAt(n, this.body);
    if (n < this.capacity && this.heads.visible) { this.heads.setMatrixAt(n, this.body); this.tails.setMatrixAt(n, this.body); }
    if (this.colors[n] !== color + 1) {
      this.colors[n] = color + 1;
      this.panels.setColorAt(n, this.c.setHex(color));
      if (this.panels.instanceColor) this.panels.instanceColor.needsUpdate = true;
    }
    for (let w = 0; w < 4; w++) {
      const front = w < 2;
      this.e.set(0, front ? -steer : 0, -spin, 'YXZ');      // steer about y, then spin about z
      this.q.setFromEuler(this.e);
      this.local.compose(this.v.set(front ? CAR.wheelbase : 0, CAR.wheelRadius, w % 2 ? hz : -hz), this.q, this.one);
      this.wheels.setMatrixAt(n * 4 + w, this.m.multiplyMatrices(this.body, this.local));
    }
    return n + 1;
  }
}
