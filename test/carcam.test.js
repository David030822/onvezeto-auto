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

test('chase camera keeps its distance at any speed, with a little give under acceleration', () => {
  const cam = new THREE.PerspectiveCamera();
  const chase = new ChaseCamera(cam);
  const car = { x: 0, z: 0, heading: 0, accel: 0 };
  chase.snap(car);
  const rest = car.x - cam.position.x;
  assert.ok(Math.abs(rest - 7.5) < 1e-9);
  // Cruising at 30 and 55 m/s (200 km/h): the camera stays where it rests, not trailing by 2v/ω.
  for (const v of [30, 55]) {
    for (let i = 0; i < 240; i++) { car.x += v / 60; chase.update(car, 1 / 60); }
    assert.ok(Math.abs(car.x - cam.position.x - rest) < 0.01, `at ${v} m/s the camera is ${(car.x - cam.position.x).toFixed(2)} m behind`);
  }
  // Full acceleration (about 7 m/s², 0–100 in 4 s): some room, at most 1.2 m, and back after.
  let most = 0, v = 0;
  car.accel = 7;
  for (let i = 0; i < 240; i++) { v += 7 / 60; car.x += v / 60; chase.update(car, 1 / 60); most = Math.max(most, car.x - cam.position.x - rest); }
  console.log(`  accelerating at 7 m/s²: the camera gives ${most.toFixed(2)} m`);
  assert.ok(most > 0.3 && most <= 1.2 + 1e-6, `gave ${most.toFixed(2)} m`);
  car.accel = 0;
  for (let i = 0; i < 300; i++) { car.x += v / 60; chase.update(car, 1 / 60); }
  assert.ok(Math.abs(car.x - cam.position.x - rest) < 0.01, 'settles back at cruise');
  // Long frames (10 fps) stay stable.
  for (let i = 0; i < 50; i++) { car.x += v / 10; chase.update(car, 0.1); }
  assert.ok(Math.abs(car.x - cam.position.x - rest) < 0.01);
});

test('front view keeps the car in the frame at 200 km/h', () => {
  const cam = new THREE.PerspectiveCamera(50, 16 / 9, 0.1, 1000);
  const chase = new ChaseCamera(cam);
  const car = { x: 0, z: 0, heading: 0, accel: 0 };
  chase.setPreset('front');
  chase.snap(car);
  const p = new THREE.Vector3();
  let v = 0;
  for (let i = 0; i < 600; i++) {
    v = Math.min(55, v + 7 / 60); car.accel = v < 55 ? 7 : 0; car.x += v / 60;
    chase.update(car, 1 / 60);
    cam.updateMatrixWorld();
    p.set(car.x, 0.8, car.z).project(cam);
    assert.ok(Math.abs(p.x) < 1 && Math.abs(p.y) < 1 && p.z < 1, `car out of the frame at ${(v * 3.6).toFixed(0)} km/h`);
  }
  assert.ok(cam.position.x - car.x > 6, 'still in front');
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
