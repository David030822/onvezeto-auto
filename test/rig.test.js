// Sensor rig (M4.1, #70): camera mounts and the capture schedule, without a GPU. The images
// themselves are checked in the browser test (depth against rays cast into the city).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { SensorRig, RIG, verticalFov } from '../src/sensors/rig.js';

// A stand-in renderer: the rig only hands it to the cameras, and capture() is replaced below.
function fakeRig(options) {
  const rig = new SensorRig({}, new THREE.Scene(), options);
  const calls = [];
  for (const name of rig.names) {
    const cam = rig.cams[name];
    cam.capture = () => calls.push(name);
    cam.begin = () => { calls.push(name); return true; };
  }
  return { rig, calls };
}

test('narrow camera: 24° across, so a 30 cm lamp at 30 m spans about 4.5 px', () => {
  const n = RIG.narrow;
  const hfov = 2 * Math.atan(Math.tan((n.fov * Math.PI) / 360) * (n.width / n.height));
  assert.ok(Math.abs((hfov * 180) / Math.PI - 24) < 1e-9);
  const px = (0.3 / 30) * (n.width / 2) / Math.tan(hfov / 2);
  assert.ok(px > 4.4 && px < 4.6, `${px} px`);
  assert.ok(Math.abs(verticalFov(90, 100, 100) - 90) < 1e-9);
});

test('mounts: each camera sits ahead of the rear axle at roof height and looks along the heading', () => {
  const { rig } = fakeRig();
  const fwd = new THREE.Vector3(), q = new THREE.Quaternion(), p = new THREE.Vector3();
  for (const heading of [0, 0.7, Math.PI / 2, -2.5, Math.PI]) {
    for (const name of rig.names) {
      const m = RIG[name];
      rig.pose(name, 10, -5, heading, p, q);
      assert.ok(Math.abs(p.x - (10 + Math.cos(heading) * m.forward)) < 1e-9);
      assert.ok(Math.abs(p.z - (-5 + Math.sin(heading) * m.forward)) < 1e-9);
      assert.equal(p.y, m.up);
      fwd.set(0, 0, -1).applyQuaternion(q);
      // Horizontal direction along the heading; vertical by the mount's pitch.
      const flat = Math.hypot(fwd.x, fwd.z);
      assert.ok(Math.abs(Math.atan2(fwd.z, fwd.x) - Math.atan2(Math.sin(heading), Math.cos(heading))) < 1e-9 ||
        Math.abs(Math.abs(Math.atan2(fwd.z, fwd.x) - heading) - 2 * Math.PI) < 1e-9, `${name} heading ${heading}`);
      assert.ok(Math.abs((Math.atan2(fwd.y, flat) * 180) / Math.PI - m.pitch) < 1e-9, `${name} pitch`);
    }
  }
});

test('schedule: cameras take turns, 10 Hz each, never two captures in one call', () => {
  const { rig, calls } = fakeRig({ async: false });
  const car = { x: 0, z: 0, heading: 0 };
  let perCall = 0;
  for (let i = 0; i <= 600; i++) {            // 10 s at 60 frames per second
    const before = calls.length;
    rig.update(i / 60, car);
    perCall = Math.max(perCall, calls.length - before);
  }
  assert.equal(perCall, 1);
  const wide = calls.filter((c) => c === 'wide').length, narrow = calls.filter((c) => c === 'narrow').length;
  assert.ok(wide >= 99 && wide <= 101 && narrow >= 99 && narrow <= 101, `${wide} wide, ${narrow} narrow`);
  for (let i = 1; i < calls.length; i++) assert.notEqual(calls[i], calls[i - 1]);
  assert.equal(rig.frames.wide.frame, wide);
});

test('schedule: the pose an image was taken from travels with it', () => {
  const { rig } = fakeRig({ async: false });
  rig.update(0, { x: 3, z: 4, heading: 1 });
  assert.deepEqual([rig.frames.wide.x, rig.frames.wide.z, rig.frames.wide.heading, rig.frames.wide.t], [3, 4, 1, 0]);
});

test('schedule: a camera still reading back is skipped, not queued', () => {
  const { rig, calls } = fakeRig();
  let pending = true;
  Object.defineProperty(rig.cams.wide, 'pending', { get: () => pending });
  rig.cams.wide.poll = () => false;
  rig.next = 0;
  for (let i = 0; i < 60; i++) rig.update(i / 60, { x: 0, z: 0, heading: 0 });
  assert.equal(calls.filter((c) => c === 'wide').length, 0);
  pending = false;
});

test('the car body is hidden only while a camera renders', () => {
  const body = new THREE.Group();
  const { rig } = fakeRig({ async: false, hide: [body] });
  let seen = null;
  rig.cams.wide.capture = () => { seen = body.visible; };
  rig.update(0, { x: 0, z: 0, heading: 0 });
  assert.equal(seen, false);
  assert.equal(body.visible, true);
});

test('slow-GPU mode: below 10 frames/s the rig starts a capture at most every 2 s, and recovers', async () => {
  const { SLOW } = await import('../src/sensors/rig.js');
  let clock = 0;
  const { rig, calls } = fakeRig({ now: () => clock });
  const car = { x: 0, z: 0, heading: 0 };
  // 60 frames/s for 2 s: the full schedule, 10 Hz per camera.
  for (let k = 0; k < 120; k++) { clock += 1000 / 60; rig.update(clock / 1000, car); }
  assert.equal(rig.slow, false);
  assert.ok(calls.length >= 38 && calls.length <= 41, `${calls.length} captures`);
  // 2 frames/s for 20 s: slow mode, one capture per SLOW.intervalMs.
  calls.length = 0;
  for (let k = 0; k < 40; k++) { clock += 500; rig.update(clock / 1000, car); }
  assert.equal(rig.slow, true);
  assert.ok(calls.length >= 9 && calls.length <= 11, `${calls.length} captures in 20 s`);
  assert.equal(SLOW.intervalMs, 2000);
  // Back to 60 frames/s: the mode ends and the full rate returns.
  calls.length = 0;
  for (let k = 0; k < 120; k++) { clock += 1000 / 60; rig.update(clock / 1000, car); }
  assert.equal(rig.slow, false);
  assert.ok(calls.length >= 30, `${calls.length} captures after recovering`);
});

test('rear camera (M6.7): behind the rear axle, looking back and down; captured only when switched on', () => {
  const { rig, calls } = fakeRig({ async: false, cameras: { wide: RIG.wide, narrow: RIG.narrow, rear: RIG.rear }, off: ['rear'] });
  const fwd = new THREE.Vector3(), q = new THREE.Quaternion(), p = new THREE.Vector3();
  for (const heading of [0, 1.2, -2.5]) {
    rig.pose('rear', 4, 7, heading, p, q);
    assert.ok(Math.abs(p.x - (4 - 0.8 * Math.cos(heading))) < 1e-9 && Math.abs(p.z - (7 - 0.8 * Math.sin(heading))) < 1e-9);
    fwd.set(0, 0, -1).applyQuaternion(q);
    const back = Math.atan2(-Math.sin(heading), -Math.cos(heading)), dir = Math.atan2(fwd.z, fwd.x);
    assert.ok(Math.abs(Math.atan2(Math.sin(dir - back), Math.cos(dir - back))) < 1e-9, `looks back at heading ${heading}`);
    assert.ok(Math.abs((Math.atan2(fwd.y, Math.hypot(fwd.x, fwd.z)) * 180) / Math.PI - RIG.rear.pitch) < 1e-9);
  }
  const car = { x: 0, z: 0, heading: 0 };
  for (let i = 0; i <= 120; i++) rig.update(i / 60, car);
  assert.equal(calls.filter((c) => c === 'rear').length, 0, 'off: never captured');
  rig.enable('rear');
  calls.length = 0;
  for (let i = 121; i <= 720; i++) rig.update(i / 60, car);
  const n = (k) => calls.filter((c) => c === k).length;
  assert.ok(n('rear') >= 98 && n('rear') <= 102 && n('wide') >= 98 && n('wide') <= 102, `${n('wide')} wide, ${n('narrow')} narrow, ${n('rear')} rear in 10 s`);
});
