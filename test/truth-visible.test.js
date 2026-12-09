// visibleObjects() moved from the drone's RGBDCamera to src/truth/. No WebGL needed: the depth
// buffer is filled by hand, as if the camera had captured it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { RGBDCamera } from '../src/sensors/rgbd.js';
import { visibleObjects } from '../src/truth/visible.js';

function cameraAt(options) {
  const cam = new RGBDCamera(null, null, options);   // capture() is not called
  cam.camera.position.set(0, 1, 0);
  cam.camera.quaternion.identity();                  // looking along -z
  cam.camera.updateMatrixWorld(true);
  return cam;
}

test('object in front at the depth seen is visible, at the image centre', () => {
  const cam = cameraAt({ width: 128, height: 96, fov: 70 });
  cam.depth.fill(20);
  const obj = { cls: 2, x: 0, y: 0, z: -20, h: 2, r: 1 };
  const [v] = visibleObjects(cam, [obj]);
  assert.equal(v.obj, obj);
  assert.ok(Math.abs(v.px - 64) < 1e-6 && Math.abs(v.py - 48) < 1e-6);
  assert.ok(Math.abs(v.z - 20) < 1e-6);
  const focal = 48 / Math.tan(THREE.MathUtils.degToRad(35));
  assert.ok(Math.abs(v.size - (2 * focal) / 20) < 1e-6);
});

test('occluded, behind, out of frame and out of range objects are not visible', () => {
  const cam = cameraAt();
  cam.depth.fill(8);                                  // a wall at 8 m hides what is at 20 m
  const objs = [
    { cls: 1, x: 0, y: 0, z: -20, h: 2, r: 1 },      // occluded
    { cls: 1, x: 0, y: 0, z: 20, h: 2, r: 1 },       // behind the camera
    { cls: 1, x: 100, y: 0, z: -8, h: 2, r: 1 },     // outside the frame
    { cls: 1, x: 0, y: 0, z: -2, h: 2, r: 1 },       // closer than minZ
  ];
  assert.deepEqual(visibleObjects(cam, objs), []);
});
