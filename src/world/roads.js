// Road, junction, sidewalk and kerb surfaces of the city as one merged mesh.
//
// Roads lie at y = 0. Blocks (sidewalk ring plus the lot inside it) are raised by the kerb height,
// so the kerb is a real step the depth camera and the top-down grid will see (PLAN.md §3). The
// pieces tile the plane without overlapping, which keeps coplanar faces from flickering and is
// what the overlap tests check.
import * as THREE from 'three';
import { DIMS, junctionRects, outerSidewalks, blockOutline, rngFor, SALT } from './city.js';
import { QuadBuilder } from './geometry.js';

export const COLORS = Object.freeze({
  asphalt: 0x45494e,
  junction: 0x4a4e53,
  sidewalk: 0xb7b2a7,
  kerb: 0x9d988e,
  lot: 0x9a968c,           // courtyards behind the buildings
  park: 0x6f9a4c,          // park lawns
  path: 0xc7b99a,          // park paths
  bay: 0x8f8b84,           // parking bays paved into the sidewalk (M3.3)
  ground: 0x76955a,        // grass beyond the city
});

/**
 * Sidewalk strips around a block: north and south full width, west and east between them. These
 * are the rectangles before the corners are rounded; the drawn sidewalk follows blockOutline().
 */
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

/** Builds the city surface. `parks` lists the block ids drawn as lawn. Returns { mesh, triangles }. */
export function buildRoadMesh(city, material, { parks = [], paths = [], bays = [] } = {}) {
  const q = new QuadBuilder(rngFor(city.seed, SALT.surface));
  const k = DIMS.kerb;

  for (const s of city.segments) q.top(s, 0, COLORS.asphalt);
  for (const j of junctionRects(city)) q.top(j, 0, COLORS.junction);

  for (const b of city.blocks) {
    const outline = blockOutline(b);
    const lot = lotRect(b);
    const hole = [[lot.minX, lot.minZ], [lot.maxX, lot.minZ], [lot.maxX, lot.maxZ], [lot.minX, lot.maxZ]];
    q.polygon(outline, [hole], k, COLORS.sidewalk);
    if (parks.includes(b.id)) drawPark(q, lot, paths.filter((p) => p.block === b.id), k);
    else q.top(lot, k, COLORS.lot);
    q.wall(outline, (b.minX + b.maxX) / 2, (b.minZ + b.maxZ) / 2, 0, k, COLORS.kerb);
    // Fillets: the road between each rectangle corner and the rounded kerb, as a triangle fan.
    const per = outline.length / 4;
    const rectCorners = [[b.minX, b.minZ], [b.maxX, b.minZ], [b.maxX, b.maxZ], [b.minX, b.maxZ]];
    rectCorners.forEach(([cx, cz], c) => {
      for (let i = 0; i < per - 1; i++) {
        const p0 = outline[c * per + i], p1 = outline[c * per + i + 1];
        q.tri([cx, 0, cz], [p0[0], 0, p0[1]], [p1[0], 0, p1[1]], [0, 1, 0], COLORS.junction);
      }
    });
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

  // Parking bays: darker paving 1 cm above the sidewalk, which they are part of.
  for (const bay of bays) q.top(bay, k + 0.01, COLORS.bay);
  const mesh = new THREE.Mesh(q.build(), material);
  mesh.name = 'roads';
  return { mesh, triangles: q.triangles };
}

// A park lot: its paths, and the lawn as the rectangles left between them (no coplanar overlap).
// The paths are a cross, one full-width strip along x and two halves along z (greenery.js).
function drawPark(q, lot, paths, y) {
  for (const p of paths) q.top(p, y, COLORS.path);
  if (!paths.length) { q.top(lot, y, COLORS.park); return; }
  const across = paths[0], up = paths[1];
  const xs = [lot.minX, up.minX, up.maxX, lot.maxX], zs = [lot.minZ, across.minZ, across.maxZ, lot.maxZ];
  for (const [i, j] of [[0, 0], [2, 0], [0, 2], [2, 2]]) {
    q.top({ minX: xs[i], maxX: xs[i + 1], minZ: zs[j], maxZ: zs[j + 1] }, y, COLORS.park);
  }
}
