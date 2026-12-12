// Parked cars (M3.3, #52): on seeds 1–5 no parked car touches the road (driving lanes and
// junctions), a zebra, a tree, a lamp or another parked car.
import test from 'node:test';
import assert from 'node:assert/strict';
import { generateCity, onRoad, DIMS } from '../src/world/city.js';
import { layoutMarkings } from '../src/world/markings.js';
import { layoutBuildings } from '../src/world/buildings.js';
import { layoutGreenery } from '../src/world/greenery.js';
import { layoutParking, PARK } from '../src/world/parking.js';
import { carCorners, overlaps } from '../src/sim/obb.js';

const box = (r) => Float64Array.from([r.minX, r.minZ, r.maxX, r.minZ, r.maxX, r.maxZ, r.minX, r.maxZ]);

for (const seed of [1, 2, 3, 4, 5]) {
  test(`seed ${seed}: parked cars stay off the road, the zebras, the trees and each other`, () => {
    const city = generateCity(seed);
    const { crossings } = layoutMarkings(city);
    const green = layoutGreenery(city, layoutBuildings(city), crossings);
    const { bays, cars } = layoutParking(city, green.objects, crossings);
    assert.equal(cars.length, PARK.cars);
    const boxes = cars.map((c) => carCorners(c.x, c.z, c.heading));
    for (let i = 0; i < cars.length; i++) {
      const B = boxes[i];
      // Corners and edge midpoints are all on the sidewalk, none on the road.
      for (let k = 0; k < 4; k++) {
        const j = (k + 1) % 4;
        for (const f of [0, 0.5]) {
          const x = B[2 * k] + (B[2 * j] - B[2 * k]) * f, z = B[2 * k + 1] + (B[2 * j + 1] - B[2 * k + 1]) * f;
          assert.ok(!onRoad(city, x, z), `seed ${seed} car ${i} touches the road at ${x.toFixed(2)}, ${z.toFixed(2)}`);
        }
      }
      for (const c of crossings) {
        const hl = c.length / 2 + DIMS.sidewalk, hw = c.width / 2;
        const r = c.axis === 'x' ? { minX: c.x - hl, maxX: c.x + hl, minZ: c.z - hw, maxZ: c.z + hw }
          : { minX: c.x - hw, maxX: c.x + hw, minZ: c.z - hl, maxZ: c.z + hl };
        assert.ok(!overlaps(B, box(r)), `seed ${seed} car ${i} on a zebra or its kerb`);
      }
      for (const o of green.objects) {
        if (o.where !== 'street') continue;
        const trunk = o.cls === 'tree' ? 0.4 : o.r;
        assert.ok(!overlaps(B, box({ minX: o.x - trunk, maxX: o.x + trunk, minZ: o.z - trunk, maxZ: o.z + trunk })), `seed ${seed} car ${i} on a ${o.cls}`);
      }
      for (let j = i + 1; j < cars.length; j++) assert.ok(!overlaps(B, boxes[j]), `seed ${seed} cars ${i} and ${j}`);
      assert.equal(cars[i].y, DIMS.kerb);
    }
    // Every car stands in a bay.
    for (const c of cars) {
      const cx = c.x + Math.cos(c.heading) * 1.45, cz = c.z + Math.sin(c.heading) * 1.45;
      assert.ok(bays.some((b) => cx > b.minX && cx < b.maxX && cz > b.minZ && cz < b.maxZ));
    }
    console.log(`  seed ${seed}: ${cars.length} parked cars in ${bays.length} bays`);
  });
}

test('same seed, same parking', () => {
  const lay = () => { const c = generateCity(2); const m = layoutMarkings(c); return layoutParking(c, layoutGreenery(c, layoutBuildings(c), m.crossings).objects, m.crossings); };
  assert.deepEqual(lay(), lay());
});
