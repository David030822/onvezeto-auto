// Parked cars (M3.3): parallel-parking bays paved into the sidewalk along the kerb, as on many
// Budapest streets where cars park on a strip of the pavement. The streets have no spare lane
// (one 3.5 m lane each way, avenues two), so the bays take 2.3 m of the 3.5 m sidewalk and leave
// the driving lanes and the lane graph exactly as they were.
//
// Bays go between the street trees and lamps, away from block corners (junctions, stop lines,
// signal posts) and from zebras. Parked cars are ground-truth objects like the trees: the
// simulator and the labels know them; the AI side must see them through the cameras.
import { DIMS, rngFor, SALT } from './city.js';
import { CAR, CAR_COLORS } from '../sim/car-dims.js';

export const PARK = Object.freeze({
  bay: 6.0,            // m along the kerb per car
  depth: 2.3,          // m into the sidewalk
  cornerClear: 14,     // m kept free from each block corner along the kerb (junction, stop line, posts)
  zebraClear: 9,       // m kept free on either side of a zebra's centre
  objectClear: 1.6,    // m between a bay's end and a tree or lamp at the kerb
  cars: 60,            // PLAN.md §4: about 60 parked cars
  fill: 0.8,           // share of the bays that hold a car; the rest show empty paving
});

/**
 * Lays out bays and the cars in them.
 * @returns {{ bays: {minX,maxX,minZ,maxZ, x, z, heading}[], cars: object[] }} cars are object
 *   records { cls:'car', parked:true, x, y, z, h, r, rot, heading, speed:0, length, width, color }
 *   with (x, z) the rear-axle point, as for moving cars.
 */
export function layoutParking(city, objects, crossings, opts = PARK) {
  const rand = rngFor(city.seed, SALT.parking);
  const kerbObjects = objects.filter((o) => o.where === 'street');
  const slots = [];
  for (const b of city.blocks) {
    // Each side: the kerb line, the direction along it, the inward normal and the heading of the
    // traffic in the lane next to it (right-hand traffic).
    const sides = [
      { fixed: 'z', at: b.minZ, from: b.minX, to: b.maxX, inward: 1, heading: 0 },               // north side: eastbound lane
      { fixed: 'z', at: b.maxZ, from: b.minX, to: b.maxX, inward: -1, heading: Math.PI },        // south side: westbound
      { fixed: 'x', at: b.minX, from: b.minZ, to: b.maxZ, inward: 1, heading: -Math.PI / 2 },    // west side: northbound
      { fixed: 'x', at: b.maxX, from: b.minZ, to: b.maxZ, inward: -1, heading: Math.PI / 2 },    // east side: southbound
    ];
    for (const sd of sides) {
      const lo = sd.from + opts.cornerClear, hi = sd.to - opts.cornerClear;
      // Things at this kerb that a bay must leave room for, as positions along it.
      const blocked = [];
      for (const o of kerbObjects) {
        const along = sd.fixed === 'z' ? o.x : o.z, across = sd.fixed === 'z' ? o.z : o.x;
        if ((across - sd.at) * sd.inward >= 0 && (across - sd.at) * sd.inward < opts.depth + 0.5 && along > sd.from && along < sd.to) {
          blocked.push([along - opts.objectClear, along + opts.objectClear]);
        }
      }
      for (const c of crossings) {
        const along = sd.fixed === 'z' ? c.x : c.z, across = sd.fixed === 'z' ? c.z : c.x;
        if (Math.abs(across - sd.at) < DIMS.sidewalk + 8) blocked.push([along - opts.zebraClear, along + opts.zebraClear]);
      }
      // Walk along the kerb and drop a bay wherever one fits.
      for (let u = lo; u + opts.bay <= hi;) {
        const hit = blocked.find(([a, z]) => u < z && u + opts.bay > a);
        if (hit) { u = hit[1]; continue; }
        const mid = u + opts.bay / 2, off = sd.at + sd.inward * opts.depth / 2;
        const x = sd.fixed === 'z' ? mid : off, z = sd.fixed === 'z' ? off : mid;
        const rect = sd.fixed === 'z'
          ? { minX: u, maxX: u + opts.bay, minZ: Math.min(sd.at, sd.at + sd.inward * opts.depth), maxZ: Math.max(sd.at, sd.at + sd.inward * opts.depth) }
          : { minZ: u, maxZ: u + opts.bay, minX: Math.min(sd.at, sd.at + sd.inward * opts.depth), maxX: Math.max(sd.at, sd.at + sd.inward * opts.depth) };
        slots.push({ ...rect, x, z, heading: sd.heading });
        u += opts.bay;
      }
    }
  }
  // Bays are paved in runs; a seeded share of all slots become bays, and cars fill most of them.
  const bays = [], cars = [];
  const want = Math.min(slots.length, Math.round(opts.cars / opts.fill));
  const order = slots.map((s, i) => [rand(), i]).sort((a, b) => a[0] - b[0]).slice(0, want).map(([, i]) => i).sort((a, b) => a - b);
  for (const i of order) bays.push(slots[i]);
  const filled = bays.map((b, i) => [rand(), i]).sort((a, b) => a[0] - b[0]).slice(0, Math.min(opts.cars, bays.length));
  for (const [, i] of filled.sort((a, b) => a[1] - b[1])) {
    const bay = bays[i];
    // The car's centre on the bay's centre; its reference point is the rear axle, 1.45 m behind.
    const back = CAR.length / 2 - CAR.rearOverhang;
    const x = bay.x - Math.cos(bay.heading) * back, z = bay.z - Math.sin(bay.heading) * back;
    cars.push({ cls: 'car', parked: true, x, y: DIMS.kerb, z, h: CAR.height, r: CAR.length / 2, rot: -bay.heading, heading: bay.heading,
      speed: 0, length: CAR.length, width: CAR.width, color: CAR_COLORS[Math.floor(rand() * CAR_COLORS.length)] });
  }
  return { bays, cars };
}

export function parkingSummary(p) {
  return { parkingBays: p.bays.length, parkedCars: p.cars.length };
}
