// Buildings (M1.4, #26): count, no overlaps with each other or with any road or sidewalk, heights
// in range and taller in the centre than at the edge (district noise plus centre falloff).
import test from 'node:test';
import assert from 'node:assert/strict';
import { generateCity, junctionRects, outerSidewalks, overlapArea } from '../src/world/city.js';
import { lotRect } from '../src/world/roads.js';
import { layoutBuildings, buildBuildingMesh, buildingSummary, footprint, BUILD } from '../src/world/buildings.js';

const SEEDS = [1, 2, 3, 4, 5, 2026];
const inside = (r, o) => r.minX >= o.minX - 1e-9 && r.maxX <= o.maxX + 1e-9 && r.minZ >= o.minZ - 1e-9 && r.maxZ <= o.maxZ + 1e-9;

for (const seed of SEEDS) {
  const city = generateCity(seed);
  const layout = layoutBuildings(city);
  const { buildings, parks } = layout;

  test(`seed ${seed}: 150–260 buildings, 4–6 parks, every other block built on`, () => {
    console.log(`  seed ${seed}: ${JSON.stringify(buildingSummary(layout))}`);
    assert.ok(buildings.length >= 150 && buildings.length <= 260, `${buildings.length} buildings`);
    assert.ok(parks.length >= 4 && parks.length <= 6, `${parks.length} parks`);
    for (const b of city.blocks) {
      const n = buildings.filter((x) => x.block === b.id).length;
      if (parks.includes(b.id)) assert.equal(n, 0, `park ${b.id} has buildings`);
      else assert.ok(n >= 3, `block ${b.id} has ${n} buildings`);
    }
  });

  test(`seed ${seed}: no building overlaps another, a sidewalk or a road`, () => {
    const fps = buildings.map(footprint);
    for (let i = 0; i < fps.length; i++) {
      assert.ok(inside(fps[i], lotRect(city.blocks[buildings[i].block])), `building ${i} leaves its lot`);
      assert.ok(buildings[i].w >= BUILD.minFrontage - 1e-9 || buildings[i].d >= BUILD.minFrontage - 1e-9, `building ${i} is a sliver`);
      for (let j = i + 1; j < fps.length; j++) {
        assert.equal(overlapArea(fps[i], fps[j]), 0, `buildings ${i} and ${j} overlap`);
      }
    }
    // The lot check already keeps buildings off sidewalks; check roads directly as well.
    const roads = [...city.segments, ...junctionRects(city), ...outerSidewalks(city)];
    for (const f of fps) for (const r of roads) assert.equal(overlapArea(f, r), 0);
  });

  test(`seed ${seed}: heights in range, taller in the centre than at the edge`, () => {
    const [lo, hi] = BUILD.floors;
    for (const b of buildings) {
      assert.ok(b.floors >= lo && b.floors <= hi, `building ${b.id}: ${b.floors} floors`);
      assert.equal(b.h, b.floors * BUILD.floor);
    }
    const r = Math.max(city.bounds.maxX, city.bounds.maxZ);
    const mean = (list) => list.reduce((a, b) => a + b.h, 0) / list.length;
    const centre = buildings.filter((b) => Math.hypot(b.x, b.z) < r * 0.35);
    const edge = buildings.filter((b) => Math.hypot(b.x, b.z) > r * 0.7);
    console.log(`  seed ${seed}: mean height ${mean(centre).toFixed(1)} m in the centre, ${mean(edge).toFixed(1)} m at the edge`);
    assert.ok(mean(centre) > mean(edge) * 1.3, 'centre not taller than the edge');
  });
}

test('the building mesh builds in Node; triangle count', async () => {
  const THREE = await import('three');
  const city = generateCity(2026);
  const { mesh, triangles } = buildBuildingMesh(city, layoutBuildings(city), new THREE.MeshLambertMaterial());
  assert.equal(mesh.geometry.attributes.position.count, triangles * 3);
  console.log(`  seed 2026: ${triangles} triangles in one draw call`);
});
