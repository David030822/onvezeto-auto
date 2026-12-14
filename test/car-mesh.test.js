// Car model (M2.1, #38): size, wheel positions and the joint hierarchy (steering and spin).
import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { CarMesh, CAR } from '../src/sim/car-mesh.js';
import { mulberry32 } from '../src/noise.js';

const make = () => new CarMesh(new THREE.MeshLambertMaterial(), mulberry32(1));

test('size: 4.6 × 1.9 × 1.65 m within 5 cm', () => {
  const car = make();
  const b = new THREE.Box3().setFromObject(car.group);
  const s = b.getSize(new THREE.Vector3());
  console.log(`  bounding box ${s.x.toFixed(3)} × ${s.z.toFixed(3)} × ${s.y.toFixed(3)} m`);
  assert.ok(Math.abs(s.x - CAR.length) < 0.05, `length ${s.x}`);
  assert.ok(Math.abs(s.z - CAR.width) < 0.05, `width ${s.z}`);
  assert.ok(Math.abs(s.y - CAR.height) < 0.05, `height ${s.y}`);
  assert.ok(Math.abs(b.min.y) < 1e-6, 'wheels stand on the ground');
  assert.ok(Math.abs(b.min.x + CAR.rearOverhang) < 0.05, 'origin at the rear axle');
});

test('wheel centres at the wheelbase and track', () => {
  const car = make();
  car.group.updateMatrixWorld(true);
  const p = new THREE.Vector3();
  const centres = car.wheels.map((w) => w.getWorldPosition(p).toArray().map((v) => +v.toFixed(6)));
  const hz = CAR.track / 2, r = CAR.wheelRadius;
  assert.deepEqual(centres, [[CAR.wheelbase, r, -hz], [CAR.wheelbase, r, hz], [0, r, -hz], [0, r, hz]]);
});

test('front wheels steer, rear wheels do not; spin turns every wheel; pose follows the heading', () => {
  const car = make();
  car.setWheels(0.3, 1.2);
  car.group.updateMatrixWorld(true);
  const axis = (w) => new THREE.Vector3(0, 0, 1).applyQuaternion(w.getWorldQuaternion(new THREE.Quaternion()));
  // A steer to the right turns the wheel's axle so that its forward direction points to +z.
  const fwd = (pivot) => new THREE.Vector3(1, 0, 0).applyQuaternion(pivot.getWorldQuaternion(new THREE.Quaternion()));
  assert.ok(fwd(car.pivots[0]).z > 0.29 && fwd(car.pivots[1]).z > 0.29, 'front wheels point right');
  assert.ok(Math.abs(fwd(car.pivots[2]).z) < 1e-9 && Math.abs(fwd(car.pivots[3]).z) < 1e-9, 'rear wheels straight');
  for (const w of car.wheels) assert.ok(Math.abs(w.rotation.z + 1.2) < 1e-12);
  // Spinning does not tilt the axle.
  assert.ok(Math.abs(axis(car.wheels[2]).z - 1) < 1e-9);
  // Heading π/2 (south): the car's nose points to +z.
  car.setPose(10, 20, Math.PI / 2);
  car.group.updateMatrixWorld(true);
  const nose = new THREE.Vector3(CAR.wheelbase, 0, 0).applyMatrix4(car.group.matrixWorld);
  assert.ok(Math.abs(nose.x - 10) < 1e-9 && Math.abs(nose.z - (20 + CAR.wheelbase)) < 1e-9, `nose at ${nose.toArray()}`);
});

test('no brand names in the car source', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../src/sim/car-mesh.js', import.meta.url), 'utf8').toLowerCase();
  for (const name of ['tesla', 'bmw', 'audi', 'mercedes', 'volkswagen', 'toyota', 'ford', 'hyundai', 'kia', 'volvo', 'skoda', 'porsche', 'nissan', 'renault', 'peugeot', 'polestar', 'rivian', 'lucid']) {
    assert.ok(!src.includes(name), `mentions ${name}`);
  }
});

test('lamps: brake and reversing lights at the tail, the indicator flashing on its own side', () => {
  const car = make();
  car.setLamps(true, false, -1, 0.1);
  assert.equal(car.lamps.brake.visible, true);
  assert.equal(car.lamps.reverse.visible, false);
  assert.equal(car.lamps.left.visible, true);
  assert.equal(car.lamps.right.visible, false);
  car.setLamps(false, true, -1, 0.5);                  // the dark half of a flash (1.5 Hz)
  assert.equal(car.lamps.left.visible, false);
  assert.equal(car.lamps.reverse.visible, true);
  car.setLamps(false, false, 1, 0);
  assert.equal(car.lamps.right.visible, true);
  // The left indicator is on the car's left (−z), the brake lights at the very back.
  const bl = new THREE.Box3().setFromObject(car.lamps.left), bb = new THREE.Box3().setFromObject(car.lamps.brake);
  assert.ok(bl.max.z < 0, 'left side');
  assert.ok(bb.min.x < -CAR.rearOverhang, 'at the tail');
  assert.ok(car.lamps.brake.material.type === 'MeshBasicMaterial', 'unlit');
});
