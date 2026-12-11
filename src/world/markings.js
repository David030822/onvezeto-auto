// Road paint: centre lines, lane dividers, stop lines and zebra crossings.
//
// Every street runs along x or z, so every mark is an axis-aligned rectangle; the layout is plain
// data (tests check it without a renderer) and the mesh is built from it. Paint matters later: it
// is what the top-down grid reads as "road paint" (PLAN.md §3), so it is high-contrast and laid
// out the same way in every seed.
import * as THREE from 'three';
import { DIMS, rngFor, SALT } from './city.js';
import { STOP_BACK } from './lanes.js';
import { QuadBuilder } from './geometry.js';

export const PAINT = Object.freeze({
  line: 0.12,              // line width (12 cm, the usual urban width)
  stop: 0.4,               // stop line width along the lane
  dash: 3, gap: 5,         // dashed lines
  solidNear: 20,           // lines turn solid this far before a stop line
  zebraFrom: 0.5,          // zebra spans this far … from the junction end of the lane
  zebraTo: 4.5,            // … to this far, so it ends 0.3 m before the stop line
  stripe: 0.5,             // zebra stripe and gap width
  kerbGap: 0.25,           // paint keeps this far from the kerb
  height: 0.02,            // above the road
});
const ZEBRA_CHANCE = 0.4;  // arms of an unsignalised intersection that get a zebra

/**
 * Lays out all markings. Returns { marks, crossings }:
 *   marks: { kind: 'centre'|'divider'|'stop'|'zebra', minX, maxX, minZ, maxZ, segment, node? }[]
 *   crossings: { node, segment, x, z, axis, length, width, signal }[] where axis is the direction
 *     pedestrians walk ('x' or 'z'), length the road width they cross and width the zebra's depth.
 */
export function layoutMarkings(city) {
  const rand = rngFor(city.seed, SALT.markings);
  const marks = [], crossings = [];
  const isJunction = (nd) => nd.hx > 0 && nd.hz > 0;
  const isIntersection = (nd) => nd.armCount >= 3;
  // Distance from a node's centre to where its lanes end along an axis (see lanes.js, reach()).
  const reach = (nd, axis) => (isJunction(nd) ? (axis === 'x' ? nd.hx : nd.hz) + DIMS.corner : 0);

  // Zebras: every arm of a signalised intersection, some arms of the others. Decided per
  // (node, segment) in a fixed order so the choice does not depend on anything drawn later.
  const zebraAt = new Set();
  for (const seg of city.segments) {
    for (const id of [seg.a, seg.b]) {
      const nd = city.nodes[id];
      if (!isIntersection(nd)) continue;
      const pick = rand() < ZEBRA_CHANCE;
      if (nd.signal || pick) zebraAt.add(`${id}:${seg.id}`);
    }
  }

  for (const seg of city.segments) {
    const st = city.streets[seg.street];
    const axis = seg.axis;                    // the street runs along this axis
    const a = city.nodes[seg.a], b = city.nodes[seg.b];
    const coord = (nd) => (axis === 'x' ? nd.x : nd.z);
    const u0 = coord(a) + reach(a, axis), u1 = coord(b) - reach(b, axis);
    const c = st.pos, hw = st.halfWidth;
    // Traffic towards b (+u) keeps right: on +z when running along x, on -x when running along z.
    const plus = axis === 'x' ? 1 : -1;
    const rect = (kind, uA, uB, vA, vB, extra) => {
      const [ulo, uhi] = uA < uB ? [uA, uB] : [uB, uA];
      const [vlo, vhi] = vA < vB ? [vA, vB] : [vB, vA];
      marks.push(axis === 'x'
        ? { kind, minX: ulo, maxX: uhi, minZ: vlo, maxZ: vhi, segment: seg.id, ...extra }
        : { kind, minX: vlo, maxX: vhi, minZ: ulo, maxZ: uhi, segment: seg.id, ...extra });
    };
    const aInt = isIntersection(a), bInt = isIntersection(b);
    const half = PAINT.stop / 2;
    // Paint along the street stops at the stop lines (just before them, on the junction side).
    const uS = u0 + (aInt ? STOP_BACK + half : 0), uE = u1 - (bInt ? STOP_BACK + half : 0);

    // Stop lines: across the approach lanes, centre line to kerb.
    const kerb = hw - PAINT.kerbGap;
    if (bInt) rect('stop', u1 - STOP_BACK - half, u1 - STOP_BACK + half, c, c + plus * kerb, { node: b.id });
    if (aInt) rect('stop', u0 + STOP_BACK - half, u0 + STOP_BACK + half, c, c - plus * kerb, { node: a.id });

    // Centre line: double solid on avenues; dashed on streets, solid near stop lines.
    const w = PAINT.line;
    if (st.kind === 'avenue') {
      rect('centre', uS, uE, c + w / 2, c + 1.5 * w);
      rect('centre', uS, uE, c - 1.5 * w, c - w / 2);
    } else {
      line(rect, 'centre', uS, uE, c - w / 2, c + w / 2, aInt, bInt);
    }
    // Lane dividers between same-direction lanes (avenues): solid only before that direction's
    // own stop line, dashed elsewhere.
    for (let k = 1; k < st.lanes; k++) {
      const v = k * DIMS.lane;
      line(rect, 'divider', uS, uE, c + plus * v - w / 2, c + plus * v + w / 2, false, bInt);
      line(rect, 'divider', uS, uE, c - plus * v - w / 2, c - plus * v + w / 2, aInt, false);
    }

    // Zebras: stripes across the whole road, between the stop line and the junction.
    for (const [nd, sign, uEnd] of [[a, 1, u0], [b, -1, u1]]) {
      if (!zebraAt.has(`${nd.id}:${seg.id}`)) continue;
      const zA = uEnd + sign * PAINT.zebraFrom, zB = uEnd + sign * PAINT.zebraTo;
      const span = 2 * hw - 2 * PAINT.kerbGap;
      const count = Math.floor((span + PAINT.stripe) / (2 * PAINT.stripe));
      const used = count * 2 * PAINT.stripe - PAINT.stripe;
      for (let k = 0; k < count; k++) {
        const v0 = c - used / 2 + k * 2 * PAINT.stripe;
        rect('zebra', zA, zB, v0, v0 + PAINT.stripe, { node: nd.id });
      }
      const mid = (zA + zB) / 2;
      crossings.push({
        node: nd.id, segment: seg.id,
        x: axis === 'x' ? mid : c, z: axis === 'x' ? c : mid,
        axis: axis === 'x' ? 'z' : 'x', length: 2 * hw, width: PAINT.zebraTo - PAINT.zebraFrom,
        signal: nd.signal,
      });
    }
  }
  return { marks, crossings };
}

// A line from uS to uE across [vA, vB]: solid for PAINT.solidNear at each end flagged, dashed
// between. Dashes are counted from the uE end so the pattern meets the stop line the same way.
function line(rect, kind, uS, uE, vA, vB, solidStart, solidEnd) {
  let a = uS, b = uE;
  if (solidStart) { const e = Math.min(b, a + PAINT.solidNear); rect(kind, a, e, vA, vB); a = e; }
  if (solidEnd && b > a) { const s = Math.max(a, b - PAINT.solidNear); rect(kind, s, b, vA, vB); b = s; }
  // Leave a gap next to a solid piece so dash and solid line do not merge into one long bar.
  let u = b - (solidEnd ? PAINT.gap : 0);
  const lo = a + (solidStart ? PAINT.gap : 0);
  while (u - PAINT.dash >= lo) {
    rect(kind, u - PAINT.dash, u, vA, vB);
    u -= PAINT.dash + PAINT.gap;
  }
}

/**
 * One mesh for all paint. It lies 2 cm above the road; polygon offset pulls it further forward in
 * the depth test, so it does not flicker against the asphalt at a distance.
 */
export function buildMarkingMesh(city, markings) {
  const q = new QuadBuilder(rngFor(city.seed, SALT.markings + 1000), 0.03);
  for (const m of markings.marks) q.top(m, PAINT.height, 0xf2f1ea);
  const material = new THREE.MeshLambertMaterial({
    vertexColors: true, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  });
  const mesh = new THREE.Mesh(q.build(), material);
  mesh.name = 'markings';
  return { mesh, triangles: q.triangles };
}

export function markingSummary(markings) {
  const count = (k) => markings.marks.filter((m) => m.kind === k).length;
  return {
    stopLinePaint: count('stop'), zebras: markings.crossings.length,
    signalZebras: markings.crossings.filter((c) => c.signal).length,
    paintPieces: markings.marks.length,
  };
}
