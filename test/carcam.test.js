// Car cameras (M2.3, #40): the cockpit camera looks along the car, the chase camera settles
// behind it without overshooting.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { ChaseCamera, CockpitCamera, EYE } from '../src/ui/carcam.js';

const dir = new THREE.Vector3();

test("cockpit camera sits at the driver's eye and looks along the heading", () => {
  const cam = new THREE.PerspectiveCamera();
  const cockpit = new CockpitCamera(cam, { pitch: 0 });
  for (const heading of [0, Math.PI / 2, -2.5, Math.PI]) {
    cockpit.update({ x: 10, z: -4, heading });
    cam.getWorldDirection(dir);
    assert.ok(Math.abs(dir.x - Math.cos(heading)) < 1e-9 && Math.abs(dir.z - Math.sin(heading)) < 1e-9, `heading ${heading}`);
    assert.equal(cam.position.y, EYE.y);
    // The left seat: the eye is to the left of the car's centre line.
    const right = (cam.position.x - 10) * -Math.sin(heading) + (cam.position.z + 4) * Math.cos(heading);
    assert.ok(Math.abs(right - EYE.z) < 1e-9 && right < 0);
  }
});

test('chase camera settles behind the car with no overshoot', () => {
  const cam = new THREE.PerspectiveCamera();
  const chase = new ChaseCamera(cam);
  const car = { x: 0, z: 0, heading: 0 };
  chase.snap(car);
  assert.ok(Math.abs(cam.position.x + 7.5) < 1e-9);
  // The car jumps 20 m east; the camera follows monotonically and ends 7.5 m behind it.
  car.x = 20;
  let lastX = cam.position.x;
  for (let i = 0; i < 300; i++) {
    chase.update(car, 1 / 60);
    assert.ok(cam.position.x >= lastX - 1e-9, 'moves only forward');
    assert.ok(cam.position.x <= 12.5 + 1e-9, 'never passes its resting place');
    lastX = cam.position.x;
  }
  assert.ok(Math.abs(cam.position.x - 12.5) < 0.01);
  // Long frames (10 fps) stay stable.
  car.x = 60;
  for (let i = 0; i < 50; i++) chase.update(car, 0.1);
  assert.ok(Math.abs(cam.position.x - 52.5) < 0.01);
});
