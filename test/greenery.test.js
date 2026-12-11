// Parks, street trees and lamps (M1.5, #27): nothing stands on a road, a zebra or in a building;
// trees keep their spacing; every park has trees; the records work with truth/visible.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import { generateCity, onRoad, overlapArea, DIMS } from '../src/world/city.js';
import { lotRect } from '../src/world/roads.js';
import { layoutBuildings, footprint } from '../src/world/buildings.js';
import { layoutMarkings } from '../src/world/markings.js';
import { layoutGreenery, greenerySummary, GREEN } from '../src/world/greenery.js';

const SEEDS = [1, 2, 3, 4, 5, 2026];
const TRUNK = 0.4;    // trunk or pole radius with a little room

for (const seed of SEEDS) {
  const city = generateCity(seed);
  const built = layoutBuildings(city);
  const { crossings } = layoutMarkings(city);
  const green = layoutGreenery(city, built, crossings);
  const { objects, paths } = green;

  test(`seed ${seed}: no tree or lamp on a road, a zebra or in a building`, () => {
    console.log(`  seed ${seed}: ${JSON.stringify(greenerySummary(green))}`);
    const fps = built.buildings.map(footprint);
    for (const o of objects) {
      // Off the road, with room for the trunk on every side.
      for (const [dx, dz] of [[0, 0], [TRUNK, 0], [-TRUNK, 0], [0, TRUNK], [0, -TRUNK]]) {
        assert.ok(!onRoad(city, o.x + dx, o.z + dz), `${o.cls} at (${o.x.toFixed(1)}, ${o.z.toFixed(1)}) is on the road`);
      }
      // Inside the city's paved area (a block or the outer sidewalk ring is fine, beyond it is not).
      assert.ok(o.x > city.bounds.minX && o.x < city.bounds.maxX && o.z > city.bounds.minZ && o.z < city.bounds.maxZ);
      const trunk = { minX: o.x - TRUNK, maxX: o.x + TRUNK, minZ: o.z - TRUNK, maxZ: o.z + TRUNK };
      for (const f of fps) assert.equal(overlapArea(trunk, f), 0, `${o.cls} at (${o.x.toFixed(1)}, ${o.z.toFixed(1)}) is inside a building`);
      for (const p of paths) assert.equal(overlapArea(trunk, p), 0, `${o.cls} stands on a park path`);
      // Clear of the zebras: both the crossing itself and where it meets the sidewalk.
      for (const c of crossings) {
        const along = c.axis === 'x' ? Math.abs(o.z - c.z) : Math.abs(o.x - c.x);
        const across = c.axis === 'x' ? Math.abs(o.x - c.x) : Math.abs(o.z - c.z);
        const onLine = along < c.width / 2 + 1 && across < c.length / 2 + DIMS.sidewalk;
        assert.ok(!onLine, `${o.cls} at (${o.x.toFixed(1)}, ${o.z.toFixed(1)}) blocks the zebra at node ${c.node}`);
      }
    }
  });

  test(`seed ${seed}: trees keep their spacing, lamps and trees do not meet`, () => {
    for (let i = 0; i < objects.length; i++) {
      for (let j = i + 1; j < objects.length; j++) {
        const a = objects[i], b = objects[j];
        const d = Math.hypot(a.x - b.x, a.z - b.z);
        const min = a.where === 'park' && b.where === 'park' ? GREEN.parkSpacing : 5;
        assert.ok(d >= min - 1e-9, `${a.cls} ${i} and ${b.cls} ${j} are ${d.toFixed(2)} m apart`);
      }
    }
  });

  test(`seed ${seed}: every park has trees and paths; street lamps on every block`, () => {
    for (const id of built.parks) {
      const lot = lotRect(city.blocks[id]);
      const inPark = objects.filter((o) => o.where === 'park' && o.x > lot.minX && o.x < lot.maxX && o.z > lot.minZ && o.z < lot.maxZ);
      assert.ok(inPark.length >= 10, `park ${id} has ${inPark.length} trees`);
      assert.equal(paths.filter((p) => p.block === id).length, 3);
    }
    for (const b of city.blocks) {
      const lamps = objects.filter((o) => o.cls === 'lamp' && o.x >= b.minX && o.x <= b.maxX && o.z >= b.minZ && o.z <= b.maxZ);
      assert.ok(lamps.length >= 4, `block ${b.id} has ${lamps.length} lamps`);
    }
    // Records carry the fields visibleObjects() reads.
    for (const o of objects) for (const f of ['cls', 'x', 'y', 'z', 'h', 'r']) assert.ok(o[f] !== undefined, `missing ${f}`);
  });
}

test('the meshes build in Node: 4 tree variants and 1 lamp mesh, instanced', async () => {
  const THREE = await import('three');
  const { buildGreeneryMeshes } = await import('../src/world/greenery.js');
  const city = generateCity(2026);
  const built = layoutBuildings(city);
  const green = layoutGreenery(city, built, layoutMarkings(city).crossings);
  const { meshes, triangles } = buildGreeneryMeshes(city, green, new THREE.MeshLambertMaterial());
  assert.equal(meshes.length, 5);
  assert.equal(meshes.reduce((a, m) => a + m.count, 0), green.objects.length);
  for (const m of meshes) assert.equal(m.frustumCulled, false);
  console.log(`  seed 2026: ${triangles} triangles in ${meshes.length} draw calls`);
});
