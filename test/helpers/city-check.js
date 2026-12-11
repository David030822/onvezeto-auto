// Whole-city check for one seed (M1.7, #29): every layer of the generated city against every
// other, as one list of problems. The per-module tests check each layer in detail; this one is
// the epic's exit criterion in a single place: no overlapping geometry, every lane reachable.
import { generateCity, junctionRects, outerSidewalks, overlapArea, onRoad } from '../../src/world/city.js';
import { buildLaneGraph, reachable } from '../../src/world/lanes.js';
import { layoutMarkings } from '../../src/world/markings.js';
import { layoutBuildings, footprint } from '../../src/world/buildings.js';
import { layoutGreenery } from '../../src/world/greenery.js';
import { lotRect } from '../../src/world/roads.js';

const area = (r) => (r.maxX - r.minX) * (r.maxZ - r.minZ);

export function checkCity(seed) {
  const problems = [];
  const city = generateCity(seed);
  const lanes = buildLaneGraph(city);
  const markings = layoutMarkings(city);
  const built = layoutBuildings(city);
  const green = layoutGreenery(city, built, markings.crossings);

  // 1. Surface: road segments, junctions, blocks and the outer sidewalk tile the city exactly.
  const surface = [...city.segments, ...junctionRects(city), ...city.blocks, ...outerSidewalks(city)];
  for (let i = 0; i < surface.length; i++) {
    for (let j = i + 1; j < surface.length; j++) {
      if (overlapArea(surface[i], surface[j]) > 0) problems.push(`surface pieces ${i} and ${j} overlap`);
    }
  }
  const total = surface.reduce((a, r) => a + area(r), 0);
  if (Math.abs(total - area(city.bounds)) > 1e-6 * area(city.bounds)) problems.push('surface has gaps');

  // 2. Lanes: strongly connected by turns alone.
  for (const back of [false, true]) {
    const seen = reachable(lanes, 0, back);
    const missing = seen.length - seen.reduce((a, x) => a + x, 0);
    if (missing) problems.push(`${missing} lanes ${back ? 'cannot reach lane 0' : 'unreachable from lane 0'}`);
  }

  // 3. Paint: on the road.
  for (const m of markings.marks) {
    for (const [x, z] of [[m.minX, m.minZ], [m.maxX, m.maxZ]]) if (!onRoad(city, x, z)) problems.push(`${m.kind} paint off the road`);
  }

  // 4. Buildings: inside their lots, not on each other, not in parks.
  const fps = built.buildings.map(footprint);
  built.buildings.forEach((b, i) => {
    const lot = lotRect(city.blocks[b.block]);
    if (fps[i].minX < lot.minX - 1e-9 || fps[i].maxX > lot.maxX + 1e-9 || fps[i].minZ < lot.minZ - 1e-9 || fps[i].maxZ > lot.maxZ + 1e-9) problems.push(`building ${i} leaves its lot`);
    if (built.parks.includes(b.block)) problems.push(`building ${i} in a park`);
    for (let j = i + 1; j < fps.length; j++) if (overlapArea(fps[i], fps[j]) > 0) problems.push(`buildings ${i} and ${j} overlap`);
  });

  // 5. Trees and lamps: off the road, out of buildings, off park paths, not on each other.
  const objs = green.objects;
  objs.forEach((o, i) => {
    if (onRoad(city, o.x, o.z)) problems.push(`${o.cls} ${i} on the road`);
    const trunk = { minX: o.x - 0.4, maxX: o.x + 0.4, minZ: o.z - 0.4, maxZ: o.z + 0.4 };
    if (fps.some((f) => overlapArea(trunk, f) > 0)) problems.push(`${o.cls} ${i} inside a building`);
    if (green.paths.some((p) => overlapArea(trunk, p) > 0)) problems.push(`${o.cls} ${i} on a path`);
    for (let j = i + 1; j < objs.length; j++) {
      if (Math.hypot(o.x - objs[j].x, o.z - objs[j].z) < 1) problems.push(`${o.cls} ${i} and ${objs[j].cls} ${j} stand on each other`);
    }
  });

  return {
    problems,
    counts: {
      intersections: city.intersections.length, lanes: lanes.lanes.length, paint: markings.marks.length,
      buildings: built.buildings.length, objects: objs.length,
    },
  };
}
