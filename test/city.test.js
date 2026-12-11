// City layout (M1.1, #23): deterministic, the planned size, and the surface pieces tile the city
// without overlapping. Seeds 1–5 are the epic's five seeds; 2026 is the page's default.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  generateCity, citySummary, junctionRects, outerSidewalks, overlapArea, DIMS,
} from '../src/world/city.js';
import { buildRoadMesh, sidewalkRects, lotRect } from '../src/world/roads.js';

const SEEDS = [1, 2, 3, 4, 5, 2026];
const area = (r) => (r.maxX - r.minX) * (r.maxZ - r.minZ);

/** Every paved or raised piece of the city surface, labelled for error messages. */
function surfacePieces(city) {
  return [
    ...city.segments.map((r) => ({ ...r, what: `segment ${r.id}` })),
    ...junctionRects(city).map((r) => ({ ...r, what: `junction ${r.node}` })),
    ...city.blocks.map((r) => ({ ...r, what: `block ${r.id}` })),
    ...outerSidewalks(city).map((r, i) => ({ ...r, what: `outer sidewalk ${i}` })),
  ];
}

test('the same seed gives the same city, another seed a different one', () => {
  assert.deepEqual(generateCity(2026), generateCity(2026));
  assert.notDeepEqual(generateCity(2026).xs, generateCity(2027).xs);
});

for (const seed of SEEDS) {
  test(`seed ${seed}: size, streets, intersections and signals as planned`, () => {
    const city = generateCity(seed);
    const s = citySummary(city);
    console.log(`  seed ${seed}: ${JSON.stringify(s)}`);
    assert.ok(s.size.every((v) => v >= 600 && v <= 800), `size ${s.size}`);
    assert.equal(city.xs.length, 7);
    assert.equal(city.zs.length, 7);
    assert.ok(s.avenues >= 1 && s.avenues <= 2, `avenues ${s.avenues}`);
    assert.ok(s.intersections >= 35 && s.intersections <= 50, `intersections ${s.intersections}`);
    assert.ok(s.signals >= 15 && s.signals <= 20, `signals ${s.signals}`);
    for (const nd of city.nodes) {
      assert.ok(!nd.signal || nd.armCount >= 3, `signal on node ${nd.id} with ${nd.armCount} arms`);
      // No dead ends, and no bends except the four corners of the ring.
      assert.ok(nd.armCount >= 2, `node ${nd.id} has ${nd.armCount} arms`);
      if (nd.kind === 'corner') assert.ok((nd.i === 0 || nd.i === 6) && (nd.j === 0 || nd.j === 6), `bend inside the city at ${nd.id}`);
    }
    // Avenues keep all their segments.
    for (const st of city.streets.filter((x) => x.kind === 'avenue')) {
      assert.equal(city.segments.filter((g) => g.street === st.id).length, 6, `avenue ${st.id} is broken`);
    }
  });

  test(`seed ${seed}: roads, junctions, blocks and sidewalks tile the city without overlaps`, () => {
    const city = generateCity(seed);
    const pieces = surfacePieces(city);
    for (const p of pieces) assert.ok(p.maxX > p.minX && p.maxZ > p.minZ, `${p.what} is empty`);
    for (let a = 0; a < pieces.length; a++) {
      for (let b = a + 1; b < pieces.length; b++) {
        const o = overlapArea(pieces[a], pieces[b]);
        assert.equal(o, 0, `${pieces[a].what} overlaps ${pieces[b].what} by ${o.toFixed(2)} m²`);
      }
    }
    // No overlaps and the areas add up to the whole city: no gaps either.
    const total = pieces.reduce((acc, p) => acc + area(p), 0);
    assert.ok(Math.abs(total - area(city.bounds)) < 1e-6 * area(city.bounds), `pieces ${total} vs city ${area(city.bounds)}`);
  });

  test(`seed ${seed}: every block has room for buildings inside its sidewalk`, () => {
    const city = generateCity(seed);
    for (const b of city.blocks) {
      const lot = lotRect(b);
      assert.ok(lot.maxX - lot.minX >= 60 && lot.maxZ - lot.minZ >= 60, `block ${b.id} lot is ${lot.maxX - lot.minX} × ${lot.maxZ - lot.minZ} m`);
      const parts = [...sidewalkRects(b), lot];
      assert.ok(Math.abs(parts.reduce((acc, r) => acc + area(r), 0) - area(b)) < 1e-6, `block ${b.id} sidewalk and lot do not fill it`);
    }
  });
}

test('the road mesh builds in Node and its faces point the right way', async () => {
  const THREE = await import('three');
  const city = generateCity(2026);
  const { mesh, triangles } = buildRoadMesh(city, new THREE.MeshLambertMaterial());
  const pos = mesh.geometry.attributes.position, nor = mesh.geometry.attributes.normal;
  assert.equal(pos.count, triangles * 3);
  // The winding must agree with the stored normal, or Lambert shading and back-face culling disagree.
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), n = new THREE.Vector3();
  for (let i = 0; i < pos.count; i += 3) {
    a.fromBufferAttribute(pos, i); b.fromBufferAttribute(pos, i + 1); c.fromBufferAttribute(pos, i + 2);
    b.sub(a); c.sub(a); b.cross(c);
    n.fromBufferAttribute(nor, i);
    assert.ok(b.dot(n) > 0, `triangle ${i / 3} is wound against its normal`);
  }
  // Heights: roads at 0, everything raised exactly at the kerb.
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i);
    assert.ok(Math.abs(y) < 1e-6 || Math.abs(y - DIMS.kerb) < 1e-6, `vertex at y = ${y}`);
  }
  console.log(`  seed 2026: ${triangles} triangles in one draw call`);
});
