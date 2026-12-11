// Buildings: perimeter blocks along each lot's edges, heights from "district" noise.
//
// Course link (vv2, "Perlin-zaj"): the height of every building comes from fractal Perlin noise
// (fBm) mixed with the distance from the centre, so the city has a taller core, quieter edges and
// districts of similar height instead of random spikes.
//
// Layout is plain data (Node tests check it); the mesh is one merged geometry with vertex colours.
// Every building is a different size, so instancing would need one mesh per building or stretched
// windows; merging gives one draw call for all of them.
import * as THREE from 'three';
import { makePerlin, fbm } from '../noise.js';
import { rngFor, SALT } from './city.js';
import { lotRect } from './roads.js';
import { QuadBuilder } from './geometry.js';

export const BUILD = Object.freeze({
  setback: 1,                  // from the sidewalk's inner edge
  depth: [13, 19],             // building depth from the street
  frontage: [26, 46],          // width along the street
  minFrontage: 14,
  gapChance: 0.12,             // a missing building: a way into the courtyard
  floor: 3.2,                  // storey height
  floors: [2, 18],
  parks: [4, 6],               // blocks left empty for parks (M1.5)
});

const FACADES = [0xd9cdb5, 0xc9b79c, 0xe3ddd2, 0xb8a58e, 0xcfc6bb, 0xa9a39b, 0xd6c3a5, 0xbfb6aa];
const GLASS = 0x2f3b45, SHOP = 0x26323b, ROOF = 0x7d7a76, ROOF_BOX = 0x8e8b86;

/**
 * Chooses park blocks and lays out buildings on the rest.
 * @returns {{ buildings: {id, block, x, z, w, d, h, floors, rot, roof: 'flat'|'box'|'tier', facade}[],
 *             parks: number[] }}
 */
export function layoutBuildings(city) {
  const rand = rngFor(city.seed, SALT.buildings);
  const noise = makePerlin(rand);
  const between = ([lo, hi]) => lo + rand() * (hi - lo);
  const radius = Math.max(city.bounds.maxX, city.bounds.maxZ);

  // Parks: merged (larger) blocks first, then the blocks where a separate noise field is lowest.
  const parkNoise = (b) => fbm(noise, (b.minX + b.maxX) * 0.003 + 40.5, (b.minZ + b.maxZ) * 0.003 - 17.2, 3);
  const wantParks = Math.round(between(BUILD.parks));
  const parks = city.blocks
    .map((b) => ({ id: b.id, key: parkNoise(b) - (b.cells.length > 1 ? 0.6 : 0) }))
    .sort((p, q) => p.key - q.key).slice(0, wantParks).map((p) => p.id).sort((a, b) => a - b);

  /**
   * Height in floors at (x, z): centre falloff plus district noise. fBm of a few octaves stays
   * within about ±0.4, so it is stretched before use; the power curve keeps most of the city
   * low-rise and lets only the core grow tall.
   */
  const floorsAt = (x, z) => {
    const centre = Math.max(0, 1 - Math.hypot(x, z) / radius);
    const district = fbm(noise, x * 0.006 + 3.1, z * 0.006 + 8.7, 4) * 1.4;
    const t = Math.min(1, Math.max(0, 0.1 + 0.8 * centre + 0.5 * district));
    const [lo, hi] = BUILD.floors;
    return Math.round(lo + (hi - lo) * Math.pow(t, 1.5) + (rand() - 0.5) * 2);
  };

  const buildings = [];
  for (const block of city.blocks) {
    if (parks.includes(block.id)) continue;
    const lot = lotRect(block), s = BUILD.setback;
    const D = between(BUILD.depth);
    const x0 = lot.minX + s, x1 = lot.maxX - s, z0 = lot.minZ + s, z1 = lot.maxZ - s;
    // North and south rows span the full width; west and east rows fit between them, the same
    // way the sidewalk strips do, so rows never overlap.
    const rows = [
      { axis: 'x', a: x0, b: x1, lo: z0, hi: z0 + D },
      { axis: 'x', a: x0, b: x1, lo: z1 - D, hi: z1 },
      { axis: 'z', a: z0 + D, b: z1 - D, lo: x0, hi: x0 + D },
      { axis: 'z', a: z0 + D, b: z1 - D, lo: x1 - D, hi: x1 },
    ];
    for (const row of rows) {
      for (const [a, b] of splitRow(row.a, row.b, rand, between)) {
        if (rand() < BUILD.gapChance) continue;
        const r = row.axis === 'x'
          ? { minX: a, maxX: b, minZ: row.lo, maxZ: row.hi }
          : { minX: row.lo, maxX: row.hi, minZ: a, maxZ: b };
        const x = (r.minX + r.maxX) / 2, z = (r.minZ + r.maxZ) / 2;
        const floors = Math.min(BUILD.floors[1], Math.max(BUILD.floors[0], floorsAt(x, z)));
        const roofPick = rand();
        buildings.push({
          id: buildings.length, block: block.id, x, z,
          w: r.maxX - r.minX, d: r.maxZ - r.minZ, h: floors * BUILD.floor, floors, rot: 0,
          roof: floors >= 10 && roofPick < 0.5 ? 'tier' : roofPick < 0.35 ? 'box' : 'flat',
          facade: FACADES[Math.floor(rand() * FACADES.length)],
        });
      }
    }
  }
  return { buildings, parks };
}

// Splits [a, b] into frontages; a short remainder joins the last one.
function splitRow(a, b, rand, between) {
  const out = [];
  let u = a;
  while (b - u > 0) {
    let w = between(BUILD.frontage);
    if (b - (u + w) < BUILD.minFrontage) w = b - u;
    out.push([u, u + w]);
    u += w;
  }
  return out;
}

/** Footprint rectangle of a building record. */
export const footprint = (bd) => ({ minX: bd.x - bd.w / 2, maxX: bd.x + bd.w / 2, minZ: bd.z - bd.d / 2, maxZ: bd.z + bd.d / 2 });

/**
 * One merged mesh for all buildings. Facades get ribbon windows: per floor a wall band (spandrel)
 * and a darker glass band, so the windows are geometry and vertex colour, no textures. The ground
 * floor is a taller shop front.
 */
export function buildBuildingMesh(city, layout, material) {
  const q = new QuadBuilder(rngFor(city.seed, SALT.buildings + 1000), 0.05);
  for (const bd of layout.buildings) {
    const r = footprint(bd);
    let top = bd.h;
    if (bd.roof === 'tier') {
      // Lower part to 60% of the height, then a narrower tower set back 4 m on every side.
      const split = Math.round(bd.floors * 0.6);
      top = split * BUILD.floor;
      facade(q, r, 0, split, bd.facade);
      const inner = { minX: r.minX + 4, maxX: r.maxX - 4, minZ: r.minZ + 4, maxZ: r.maxZ - 4 };
      if (inner.maxX - inner.minX > 4 && inner.maxZ - inner.minZ > 4) {
        q.top(r, top, ROOF);
        facade(q, inner, split, bd.floors, bd.facade, top);
        q.top(inner, bd.h, ROOF);
        continue;
      }
      facade(q, r, split, bd.floors, bd.facade, top);
      q.top(r, bd.h, ROOF);
      continue;
    }
    facade(q, r, 0, bd.floors, bd.facade);
    q.top(r, bd.h, ROOF);
    if (bd.roof === 'box') {
      // Plant room on the roof, offset towards one corner.
      const cx = bd.x + (bd.w / 6) * Math.sign(bd.x || 1), cz = bd.z + (bd.d / 6) * Math.sign(bd.z || 1);
      const box = { minX: cx - 3, maxX: cx + 3, minZ: cz - 2.5, maxZ: cz + 2.5 };
      q.sides(box, bd.h, bd.h + 2.6, ROOF_BOX);
      q.top(box, bd.h + 2.6, ROOF_BOX);
    }
  }
  const mesh = new THREE.Mesh(q.build(), material);
  mesh.name = 'buildings';
  return { mesh, triangles: q.triangles };
}

// Walls of floors [f0, f1) of a footprint. `base` is the height of floor f0 (defaults to f0 floors).
function facade(q, r, f0, f1, hex, base = f0 * BUILD.floor) {
  const F = BUILD.floor;
  for (let f = f0; f < f1; f++) {
    const y = base + (f - f0) * F;
    if (f === 0) {
      // Shop front: 0.4 m plinth, glass to 2.6 m, wall above.
      q.sides(r, y, y + 0.4, hex);
      q.sides(r, y + 0.4, y + 2.6, SHOP);
      q.sides(r, y + 2.6, y + F, hex);
    } else {
      q.sides(r, y, y + 1.0, hex);
      q.sides(r, y + 1.0, y + 2.6, GLASS);
      q.sides(r, y + 2.6, y + F, hex);
    }
  }
}

export function buildingSummary(layout) {
  const b = layout.buildings;
  return {
    buildings: b.length,
    parks: layout.parks.length,
    tallest: Math.round(Math.max(...b.map((x) => x.h))),
    meanHeight: Math.round(b.reduce((a, x) => a + x.h, 0) / b.length * 10) / 10,
  };
}
