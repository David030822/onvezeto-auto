// Parks, street trees and street lamps.
//
// Parks fill the blocks that buildings.js left empty: a lawn, two crossing paths and trees placed
// with the drone's scatter() pattern (random tries, rejected when too close to something placed
// before). Street trees and lamps stand on the sidewalks at fixed intervals, kept clear of
// rounded corners and of zebra crossings. All of it is instanced (a few tree variants as in the
// drone, one lamp), and every object goes into a ground-truth list with the drone's record fields,
// so src/truth/visible.js works on it unchanged.
import * as THREE from 'three';
import { DIMS, rngFor, SALT } from './city.js';
import { lotRect } from './roads.js';
import { makeTreeGeometry, makeLampGeometry } from './geometry.js';

export const GREEN = Object.freeze({
  pathWidth: 3,
  parkMargin: 3,               // trees keep this far from the lot edge
  parkSpacing: 6.5,            // between park trees (trunk to trunk)
  parkDensity: 1 / 260,        // trees per m² of lawn, before rejections
  treeEvery: 20,               // street trees along a sidewalk
  lampEvery: 40,               // street lamps along a sidewalk, staggered across the street
  treeSkip: 0.15,              // some street trees are missing
  treeFromKerb: 1.2,
  lampFromKerb: 0.5,
  cornerClear: 3,              // beyond the kerb radius at block corners
  crossingClear: 4.5,          // from the sidewalk end of a zebra
  variants: 4,
});

/**
 * @returns {{ paths: {block, minX, maxX, minZ, maxZ}[],
 *             objects: {cls:'tree'|'lamp', x, y, z, h, r, rot, scale, variant, where:'park'|'street'}[] }}
 */
export function layoutGreenery(city, built, crossings) {
  const rand = rngFor(city.seed, SALT.trees);
  const objects = [], paths = [];
  const k = DIMS.kerb;

  // Ends of each zebra on the sidewalks: nothing stands right where people step off the kerb.
  const crossingEnds = [];
  for (const c of crossings) {
    const reach = c.length / 2 + DIMS.sidewalk / 2;
    if (c.axis === 'x') crossingEnds.push([c.x - reach, c.z], [c.x + reach, c.z]);
    else crossingEnds.push([c.x, c.z - reach], [c.x, c.z + reach]);
  }
  const nearCrossing = (x, z) => crossingEnds.some(([cx, cz]) => Math.hypot(x - cx, z - cz) < GREEN.crossingClear);

  // ---- parks --------------------------------------------------------------------------------
  for (const id of built.parks) {
    const lot = lotRect(city.blocks[id]);
    const cx = (lot.minX + lot.maxX) / 2, cz = (lot.minZ + lot.maxZ) / 2, hw = GREEN.pathWidth / 2;
    const mine = [
      { block: id, minX: lot.minX, maxX: lot.maxX, minZ: cz - hw, maxZ: cz + hw },
      { block: id, minX: cx - hw, maxX: cx + hw, minZ: lot.minZ, maxZ: cz - hw },
      { block: id, minX: cx - hw, maxX: cx + hw, minZ: cz + hw, maxZ: lot.maxZ },
    ];
    paths.push(...mine);
    const m = GREEN.parkMargin;
    const area = (lot.maxX - lot.minX) * (lot.maxZ - lot.minZ);
    const count = Math.round(area * GREEN.parkDensity);
    // The drone's scatter(): random tries, each rejected when it is too close to what is there.
    const placed = [];
    for (let tries = 0; placed.length < count && tries < count * 60; tries++) {
      const x = lot.minX + m + rand() * (lot.maxX - lot.minX - 2 * m);
      const z = lot.minZ + m + rand() * (lot.maxZ - lot.minZ - 2 * m);
      if (Math.abs(x - cx) < hw + 2 || Math.abs(z - cz) < hw + 2) continue;    // off the paths
      if (placed.some((o) => Math.hypot(o.x - x, o.z - z) < GREEN.parkSpacing)) continue;
      const s = 0.85 + rand() * 0.6;
      const o = tree(x, k, z, s, rand, 'park');
      placed.push(o);
      objects.push(o);
    }
  }

  // ---- street trees and lamps ----------------------------------------------------------------
  const r = DIMS.corner + GREEN.cornerClear;
  for (const b of city.blocks) {
    // Each side: from one corner to the other along the kerb; `out` points from the block towards
    // the road. Lamps on north and west sides start at 0, on south and east sides at half a step,
    // so across a street they alternate.
    const sides = [
      { a: [b.minX, b.minZ], dir: [1, 0], len: b.maxX - b.minX, out: [0, -1], phase: 0 },
      { a: [b.minX, b.maxZ], dir: [1, 0], len: b.maxX - b.minX, out: [0, 1], phase: 0.5 },
      { a: [b.minX, b.minZ], dir: [0, 1], len: b.maxZ - b.minZ, out: [-1, 0], phase: 0 },
      { a: [b.maxX, b.minZ], dir: [0, 1], len: b.maxZ - b.minZ, out: [1, 0], phase: 0.5 },
    ];
    for (const sd of sides) {
      const at = (u, inset) => [sd.a[0] + sd.dir[0] * u - sd.out[0] * inset, sd.a[1] + sd.dir[1] * u - sd.out[1] * inset];
      const lampStart = r + GREEN.lampEvery * sd.phase;
      for (let u = lampStart; u <= sd.len - r; u += GREEN.lampEvery) {
        const [x, z] = at(u, GREEN.lampFromKerb);
        if (nearCrossing(x, z)) continue;
        // The arm points to the road: local +x turned onto `out` (rotation about y).
        objects.push({ cls: 'lamp', x, y: k, z, h: 7, r: 0.3, rot: Math.atan2(-sd.out[1], sd.out[0]), scale: 1, variant: 0, where: 'street' });
      }
      // Trees halfway between lamp positions, so the two never meet.
      for (let u = lampStart + GREEN.treeEvery / 2 - GREEN.lampEvery; u <= sd.len - r; u += GREEN.treeEvery) {
        if (u < r) continue;
        const [x, z] = at(u, GREEN.treeFromKerb);
        if (rand() < GREEN.treeSkip || nearCrossing(x, z)) continue;
        objects.push(tree(x, k, z, 0.7 + rand() * 0.25, rand, 'street'));
      }
    }
  }
  return { paths, objects };
}

// Same record as the drone's trees: h and r scale with the tree (7.2 m and 2.6 m at scale 1).
function tree(x, y, z, s, rand, where) {
  return { cls: 'tree', x, y, z, h: 7.2 * s, r: 2.6 * s, rot: rand() * Math.PI * 2, scale: s, variant: Math.floor(rand() * GREEN.variants), where };
}

/** Instanced meshes: one per tree variant and one for the lamps. */
export function buildGreeneryMeshes(city, layout, material) {
  const rand = rngFor(city.seed, SALT.trees + 1000);
  const treeGeos = Array.from({ length: GREEN.variants }, () => makeTreeGeometry(rand));
  const lampGeo = makeLampGeometry(rand);
  const meshes = [];
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), sc = new THREE.Vector3();
  const yAxis = new THREE.Vector3(0, 1, 0);
  const add = (geo, list, name) => {
    if (!list.length) return;
    const mesh = new THREE.InstancedMesh(geo, material, list.length);
    list.forEach((o, i) => {
      q.setFromAxisAngle(yAxis, o.rot);
      // Trees sink a little into the ground as in the drone, so the trunk never floats.
      m.compose(p.set(o.x, o.y - (o.cls === 'tree' ? 0.15 : 0), o.z), q, sc.set(o.scale, o.scale, o.scale));
      mesh.setMatrixAt(i, m);
    });
    mesh.frustumCulled = false;     // kept until culling is checked for the sensor cameras (CLAUDE.md)
    mesh.name = name;
    meshes.push(mesh);
  };
  treeGeos.forEach((g, v) => add(g, layout.objects.filter((o) => o.cls === 'tree' && o.variant === v), `trees-${v}`));
  add(lampGeo, layout.objects.filter((o) => o.cls === 'lamp'), 'lamps');
  const triangles = meshes.reduce((a, mesh) => a + (mesh.geometry.index ? mesh.geometry.index.count : mesh.geometry.attributes.position.count) / 3 * mesh.count, 0);
  return { meshes, triangles };
}

export function greenerySummary(layout) {
  const o = layout.objects;
  return {
    parkTrees: o.filter((x) => x.cls === 'tree' && x.where === 'park').length,
    streetTrees: o.filter((x) => x.cls === 'tree' && x.where === 'street').length,
    lamps: o.filter((x) => x.cls === 'lamp').length,
  };
}
