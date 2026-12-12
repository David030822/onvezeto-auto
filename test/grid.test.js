// Ego-centred grid (M4.6, #75) on synthetic camera frames: a flat road with one painted line and a
// kerb, rendered analytically, seen from cars at several headings.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { RGBDCamera } from '../src/sensors/rgbd.js';
import { RIG } from '../src/sensors/rig.js';
import { EgoGrid, GRID, CH } from '../src/perception/grid.js';
import { backProject } from '../src/sensors/frame.js';

// A wide camera on a car at (x, z, heading), mounted as on the rig.
function cameraOn(pose) {
  const m = RIG.wide;
  const cam = new RGBDCamera(null, null, m);
  cam.camera.position.set(pose.x + Math.cos(pose.heading) * m.forward, m.up, pose.z + Math.sin(pose.heading) * m.forward);
  cam.camera.quaternion.setFromEuler(new THREE.Euler((m.pitch * Math.PI) / 180, -Math.PI / 2 - pose.heading, 0, 'YXZ'));
  cam.camera.updateMatrixWorld(true);
  return cam;
}

// Fills depth and colour by casting each pixel's ray at a world made of: flat asphalt (y = 0), a
// white line 0.12 m wide at `line` metres left of the car's centre line, and a 0.15 m sidewalk
// from `kerb` metres to the right. Lateral offsets are measured from the car's pose.
function renderRoad(cam, pose, { line = 1.75, kerb = 1.75 } = {}) {
  const W = cam.width, H = cam.height, p = { x: 0, y: 0, z: 0 }, o = cam.camera.position;
  const c = Math.cos(pose.heading), s = Math.sin(pose.heading);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      backProject(cam, x, y, 1, p);                        // a point 1 m along the view axis
      const dx = p.x - o.x, dy = p.y - o.y, dz = p.z - o.z;
      let depth = 1000, colour = 200;                      // sky: far and bright
      if (dy < 0) {
        // Try the sidewalk top first, then the road.
        for (const [h, isWalk] of [[0.15, true], [0, false]]) {
          const k = (h - o.y) / dy;                        // ray parameter (depth along the axis)
          const wx = o.x + dx * k, wz = o.z + dz * k;
          const right = -(wx - pose.x) * s + (wz - pose.z) * c;
          if (isWalk && right < kerb) continue;
          if (!isWalk && right >= kerb) continue;
          depth = k;
          colour = isWalk ? 120 : Math.abs(right + line) < 0.06 ? 230 : 16;
          break;
        }
      }
      cam.depth[y * W + x] = depth;
      const i = cam.pixelIndex(x, y);
      cam.rgba[i] = cam.rgba[i + 1] = cam.rgba[i + 2] = colour; cam.rgba[i + 3] = 255;
    }
  }
}

const columnSums = (g, ch, r0, r1) => Array.from({ length: GRID.size }, (_, col) => {
  let s = 0;
  for (let r = r0; r <= r1; r++) s += g.at(r, col, ch);
  return s;
});

for (const heading of [0, 0.6, Math.PI / 2, -2.4]) {
  test(`a lane line and a kerb land in their columns, heading ${heading}`, () => {
    const pose = { x: 30, z: -12, heading };
    const cam = cameraOn(pose);
    renderRoad(cam, pose);
    const g = new EgoGrid();
    g.paintFrame(cam, pose);
    // Paint 1.75 m left: column floor(16 − 1.75) = 14, along rows 8–24 (4–20 m ahead).
    const paint = columnSums(g, CH.paint, 8, 24);
    const best = paint.indexOf(Math.max(...paint));
    assert.equal(best, 14, `paint per column ${paint.join(' ')}`);
    assert.ok(paint[14] >= 15, 'the line is seen along most of the rows');
    assert.equal(paint.reduce((a, b) => a + b) - paint[14] - paint[13] - paint[15], 0, 'no paint elsewhere');
    // Height: nothing on the road, the sidewalk (0.15 m) from column 17 on.
    const height = columnSums(g, CH.height, 8, 24);
    for (let col = 0; col < 17; col++) assert.equal(height[col], 0, `height in column ${col}`);
    assert.ok(Math.abs(g.at(15, 20, CH.height) - 0.05) < 1e-6);
    // Ground seen in front, not behind the car.
    assert.equal(g.at(20, 16, CH.ground), 1);
    assert.equal(g.at(30, 16, CH.ground), 0);
  });
}

test('the grid is relative to the car now, not to where the frame was taken', () => {
  const taken = { x: 0, z: 0, heading: 0 };
  const cam = cameraOn(taken);
  renderRoad(cam, taken);
  // The car has since moved 5 m forward: the line is still 1.75 m left, everything 5 rows nearer.
  const now = { x: 5, z: 0, heading: 0 };
  const a = new EgoGrid(), b = new EgoGrid();
  a.paintFrame(cam, taken); b.paintFrame(cam, now);
  for (let r = 0; r < 20; r++) assert.equal(b.at(r + 5, 14, CH.paint), a.at(r, 14, CH.paint));
});

test('tracked cars and pedestrians mark their footprint; lights do not', () => {
  const pose = { x: 0, z: 0, heading: Math.PI / 2 };          // facing south (+z)
  const g = new EgoGrid();
  g.paintTracks([
    { cls: 1, px: 0, pz: 10 },          // car 10 m ahead
    { cls: 2, px: -3, pz: 6 },          // pedestrian 6 m ahead, 3 m to the right (facing south, west is right)
    { cls: 3, px: 0, pz: 20 },          // a light
  ], pose);
  assert.equal(g.at(GRID.ahead - 10, 16, CH.objects), 1);
  assert.equal(g.at(GRID.ahead - 10, 17, CH.objects), 1);
  assert.equal(g.at(GRID.ahead - 6, 16 + 3, CH.objects), 1);
  assert.equal(g.at(GRID.ahead - 20, 16, CH.objects), 0);
  let marked = 0;
  for (let i = CH.objects; i < g.data.length; i += GRID.channels) marked += g.data[i];
  assert.ok(marked >= 9 && marked <= 20, `${marked} cells`);
});

test('a full frame costs a few milliseconds', () => {
  const pose = { x: 0, z: 0, heading: 0 };
  const cam = cameraOn(pose);
  renderRoad(cam, pose);
  const g = new EgoGrid();
  for (let k = 0; k < 3; k++) { g.clear(); g.paintFrame(cam, pose); }
  assert.ok(g.ms < 20, `${g.ms} ms`);
  console.log(`  paintFrame on 256 × 160: ${g.ms.toFixed(2)} ms`);
});
