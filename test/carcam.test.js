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

// M5.1 (#90): the main view orbits the car (drag, scroll) and has quick views. The car's own
// cameras are separate objects (sensors/rig.js) and never read the chase camera.
test('chase orbit: any drag keeps the camera at its distance from the look point, looking at the car', () => {
  const cam = new THREE.PerspectiveCamera();
  const chase = new ChaseCamera(cam);
  const car = { x: 5, z: -3, heading: 0.7 };
  const look = new THREE.Vector3(), toCar = new THREE.Vector3();
  for (const [dx, dy] of [[0, 0], [120, 0], [-400, 30], [900, -200], [37, 500]]) {
    chase.orbit(dx, dy);
    chase.snap(car);
    chase.lookGoal(car, look);
    const d = cam.position.distanceTo(look);
    assert.ok(Math.abs(d - chase.base.dist) < 1e-9, `distance ${d}`);
    assert.ok(cam.position.y > chase.opts.lookUp, 'never below the look point');
    // The car is in front of the camera.
    cam.getWorldDirection(dir);
    toCar.set(car.x - cam.position.x, 1 - cam.position.y, car.z - cam.position.z).normalize();
    assert.ok(dir.dot(toCar) > 0.8, `the car is in view after drag ${dx}, ${dy}`);
  }
  chase.zoomBy(2);
  chase.snap(car);
  assert.ok(Math.abs(cam.position.distanceTo(chase.lookGoal(car, look)) - 2 * chase.base.dist) < 1e-9, 'scroll moves it away');
  chase.zoomBy(100);
  assert.equal(chase.zoom, 3, 'zoom is limited');
});

test('chase presets: F in front looking back, L and R to the side, the same key again returns', () => {
  const cam = new THREE.PerspectiveCamera();
  const chase = new ChaseCamera(cam);
  const car = { x: 0, z: 0, heading: 0 };          // facing +x; +z is the car's right
  const side = () => { chase.snap(car); cam.getWorldDirection(dir); return { x: cam.position.x, z: cam.position.z, dx: dir.x, dz: dir.z }; };
  const behind = side();
  assert.ok(behind.x < -7 && Math.abs(behind.z) < 1e-9 && behind.dx > 0.9, 'starts behind, looking forward');
  chase.setPreset('front');
  const f = side();
  assert.ok(Math.abs(f.x + behind.x) < 1e-9 && f.dx < -0.9, 'F mirrors the chase view');
  chase.setPreset('left');
  const l = side();
  assert.ok(l.z > 7 && l.dz < -0.9, 'L: camera on the right, looking left past the car');
  chase.setPreset('right');
  const r = side();
  assert.ok(r.z < -7 && r.dz > 0.9, 'R: camera on the left, looking right');
  assert.equal(chase.setPreset('right'), 'behind', 'R again returns');
  const back = side();
  assert.ok(Math.abs(back.x - behind.x) < 1e-9 && Math.abs(back.z - behind.z) < 1e-9);
  // A preset stays with the car as it turns.
  chase.setPreset('front');
  car.heading = Math.PI / 2;
  const turned = side();
  assert.ok(turned.z > 7 && turned.dz < -0.9, 'still in front after a quarter turn');
});
