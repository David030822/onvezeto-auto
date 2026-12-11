// Road, junction, sidewalk and kerb surfaces of the city as one merged mesh.
//
// Roads lie at y = 0. Blocks (sidewalk ring plus the lot inside it) are raised by the kerb height,
// so the kerb is a real step the depth camera and the top-down grid will see (PLAN.md §3). The
// pieces tile the plane without overlapping, which keeps coplanar faces from flickering and is
// what the overlap tests check.
import * as THREE from 'three';
import { DIMS, junctionRects, outerSidewalks, rngFor, SALT } from './city.js';
import { QuadBuilder } from './geometry.js';

export const COLORS = Object.freeze({
  asphalt: 0x45494e,
  junction: 0x4a4e53,
  sidewalk: 0xb7b2a7,
  kerb: 0x9d988e,
  lot: 0x8e957f,           // bare lot until buildings and parks fill it (M1.4, M1.5)
  ground: 0x76955a,        // grass beyond the city
});

/** Sidewalk strips around a block: north and south full width, west and east between them. */
export function sidewalkRects(block) {
  const w = DIMS.sidewalk;
  const { minX, maxX, minZ, maxZ } = block;
  return [
    { minX, maxX, minZ, maxZ: minZ + w },
    { minX, maxX, minZ: maxZ - w, maxZ },
    { minX, maxX: minX + w, minZ: minZ + w, maxZ: maxZ - w },
    { minX: maxX - w, maxX, minZ: minZ + w, maxZ: maxZ - w },
  ];
}

/** The lot inside a block's sidewalk, where buildings and parks go. */
export function lotRect(block) {
  const w = DIMS.sidewalk;
  return { minX: block.minX + w, maxX: block.maxX - w, minZ: block.minZ + w, maxZ: block.maxZ - w };
}

/** Builds the city surface. Returns { mesh, triangles }. */
export function buildRoadMesh(city, material) {
  const q = new QuadBuilder(rngFor(city.seed, SALT.surface));
  const k = DIMS.kerb;

  for (const s of city.segments) q.top(s, 0, COLORS.asphalt);
  for (const j of junctionRects(city)) q.top(j, 0, COLORS.junction);

  for (const b of city.blocks) {
    for (const r of sidewalkRects(b)) q.top(r, k, COLORS.sidewalk);
    q.top(lotRect(b), k, COLORS.lot);
    q.sides(b, 0, k, COLORS.kerb);
  }
  for (const r of outerSidewalks(city)) {
    q.top(r, k, COLORS.sidewalk);
    q.sides(r, 0, k, COLORS.kerb);
  }

  // Grass around the city, as a frame so it never lies under the roads (no coplanar faces).
  const { minX, maxX, minZ, maxZ } = city.bounds, far = 3000;
  for (const r of [
    { minX: -far, maxX: far, minZ: -far, maxZ: minZ },
    { minX: -far, maxX: far, minZ: maxZ, maxZ: far },
    { minX: -far, maxX: minX, minZ, maxZ },
    { minX: maxX, maxX: far, minZ, maxZ },
  ]) q.top(r, 0, COLORS.ground);

  const mesh = new THREE.Mesh(q.build(), material);
  mesh.name = 'roads';
  return { mesh, triangles: q.triangles };
}
