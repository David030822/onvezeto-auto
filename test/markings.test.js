// Road markings (M1.3, #25): paint stays on the road and out of junctions, every approach lane has
// a stop line, and zebras sit between the stop line and the junction without touching either.
import test from 'node:test';
import assert from 'node:assert/strict';
import { generateCity, onRoad, overlapArea, DIMS } from '../src/world/city.js';
import { buildLaneGraph, pointAt } from '../src/world/lanes.js';
import { layoutMarkings, markingSummary, PAINT } from '../src/world/markings.js';

const SEEDS = [1, 2, 3, 4, 5, 2026];
const contains = (r, x, z) => x >= r.minX - 1e-9 && x <= r.maxX + 1e-9 && z >= r.minZ - 1e-9 && z <= r.maxZ + 1e-9;

/** The square around each junction, out to where its lanes end (box plus kerb radius). */
function junctionZones(city) {
  return city.nodes.filter((nd) => nd.hx > 0 && nd.hz > 0).map((nd) => ({
    node: nd.id,
    minX: nd.x - nd.hx - DIMS.corner, maxX: nd.x + nd.hx + DIMS.corner,
    minZ: nd.z - nd.hz - DIMS.corner, maxZ: nd.z + nd.hz + DIMS.corner,
  }));
}

for (const seed of SEEDS) {
  const city = generateCity(seed);
  const graph = buildLaneGraph(city);
  const markings = layoutMarkings(city);
  const { marks, crossings } = markings;

  test(`seed ${seed}: all paint lies on the road and outside junctions`, () => {
    console.log(`  seed ${seed}: ${JSON.stringify(markingSummary(markings))}`);
    for (const m of marks) {
      assert.ok(m.maxX > m.minX && m.maxZ > m.minZ, `empty ${m.kind}`);
      for (const [x, z] of [[m.minX, m.minZ], [m.maxX, m.minZ], [m.minX, m.maxZ], [m.maxX, m.maxZ]]) {
        assert.ok(onRoad(city, x, z), `${m.kind} on segment ${m.segment} leaves the road at (${x.toFixed(2)}, ${z.toFixed(2)})`);
      }
    }
    for (const zone of junctionZones(city)) {
      for (const m of marks) {
        assert.equal(overlapArea(zone, m), 0, `${m.kind} on segment ${m.segment} is inside junction ${zone.node}`);
      }
    }
  });

  test(`seed ${seed}: every lane into an intersection has a stop line at its stop position`, () => {
    const stops = marks.filter((m) => m.kind === 'stop');
    const p = { x: 0, z: 0, heading: 0 };
    for (const l of graph.lanes.filter((x) => x.stopS !== null)) {
      pointAt(l, l.stopS, p);
      assert.ok(stops.some((s) => contains(s, p.x, p.z)), `lane ${l.id}: no stop line at s = ${l.stopS.toFixed(1)}`);
    }
  });

  test(`seed ${seed}: zebras on every signalised arm, clear of stop lines and of each other`, () => {
    const zebras = marks.filter((m) => m.kind === 'zebra');
    const stops = marks.filter((m) => m.kind === 'stop');
    // Each crossing's footprint: its stripes' bounding box.
    const boxes = crossings.map((c) => {
      const mine = zebras.filter((z) => z.segment === c.segment && z.node === c.node);
      assert.ok(mine.length >= 4, `crossing at node ${c.node} has ${mine.length} stripes`);
      return {
        minX: Math.min(...mine.map((z) => z.minX)), maxX: Math.max(...mine.map((z) => z.maxX)),
        minZ: Math.min(...mine.map((z) => z.minZ)), maxZ: Math.max(...mine.map((z) => z.maxZ)),
      };
    });
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) assert.equal(overlapArea(boxes[i], boxes[j]), 0, `zebras ${i} and ${j} overlap`);
      for (const s of stops) assert.equal(overlapArea(boxes[i], s), 0, `zebra ${i} overlaps a stop line`);
      // Room for a pedestrian: the zebra spans the road from kerb gap to kerb gap.
      const c = crossings[i];
      const across = c.axis === 'x' ? boxes[i].maxX - boxes[i].minX : boxes[i].maxZ - boxes[i].minZ;
      assert.ok(across >= c.length - 2 * PAINT.kerbGap - 2 * PAINT.stripe, `zebra ${i} covers ${across.toFixed(2)} of ${c.length} m`);
    }
    // Every arm of every signalised intersection has one.
    for (const nd of city.nodes.filter((x) => x.signal)) {
      const segs = city.segments.filter((g) => g.a === nd.id || g.b === nd.id);
      for (const g of segs) assert.ok(crossings.some((c) => c.node === nd.id && c.segment === g.id), `signal ${nd.id}: no zebra on segment ${g.id}`);
    }
  });
}

test('markings are the same for the same seed', () => {
  assert.deepEqual(layoutMarkings(generateCity(7)), layoutMarkings(generateCity(7)));
});
