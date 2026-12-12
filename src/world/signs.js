// Speed-limit signs (#65): where they stand. One sign at the start of every street segment that
// leaves a junction, on the right-hand sidewalk, facing the traffic that has just turned in. Its
// number is the lane's posted limit (city.js LIMITS). Plain data, no three.js, so Node tests read
// the same layout as the page; signs-mesh.js draws it.
import { DIMS } from './city.js';
import { pointAt } from './lanes.js';

export const SIGN = Object.freeze({
  along: 7,            // m into the segment: beyond the exit zebra (lanes.js, markings.js)
  side: 0.9,           // m from the kerb into the sidewalk, like the signal posts
  height: 2.3,         // m, centre of the plate above the sidewalk
  radius: 0.33,        // m, plate radius (a real one is 0.3–0.4 m)
});

/**
 * @returns {{x:number, z:number, face:number, limit:number, lane:number}[]} face is the heading
 *   (atan2(dz, dx)) the plate's front looks along: towards the oncoming traffic.
 */
export function layoutSigns(city, graph, opts = SIGN) {
  const out = [], p = { x: 0, z: 0, heading: 0 };
  for (const lane of graph.lanes) {
    if (lane.kind !== 'road' || lane.right !== -1) continue;          // rightmost lane only
    if (city.nodes[lane.from].armCount < 3) continue;                   // a ring corner: no junction
    if (lane.length < opts.along + 10) continue;
    pointAt(lane, opts.along, p);
    const off = DIMS.lane / 2 + opts.side;
    out.push({
      x: p.x - Math.sin(p.heading) * off, z: p.z + Math.cos(p.heading) * off,
      face: p.heading + Math.PI, limit: Math.round(lane.speed * 3.6), lane: lane.id,
    });
  }
  return out;
}
