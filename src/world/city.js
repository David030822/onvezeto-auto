// City layout from a seed: street grid, intersections and blocks, as plain data.
//
// No three.js here, so Node tests, the lane graph (M1.2) and the minimap can all read the same
// layout without a renderer. Units are metres; x points east, z points south (three.js
// convention, so a map drawn with z downwards looks like the 3D view from above), y is up, and
// the city is centred on the origin.
//
// The layout is a grid of lines (streets) with varying spacing. The outermost lines form a ring
// road, so every street ends in a junction and no lane is a dead end. A few interior segments are
// left out, which merges two blocks into one larger block (a park or a big lot later) and turns
// the crossings at its ends into T-junctions.
import { mulberry32 } from '../noise.js';

/** Cross-section sizes in metres. */
export const DIMS = Object.freeze({
  lane: 3.5,        // lane width
  sidewalk: 3.5,    // sidewalk width, kerb to building line
  kerb: 0.15,       // kerb height: sidewalks and blocks sit this far above the road
  // Kerb radius at block corners. With square corners a right turn from a 3.5 m lane would have
  // a radius under 2 m; rounding the corner by 6 m gives every turn at least 7.75 m (lanes.js).
  corner: 6,
});

const DEFAULTS = {
  blocksPerSide: 6,            // 6 blocks → 7 lines a side → about 45 intersections (PLAN.md §4: ~40)
  spacing: [95, 135],          // line-to-line distance range; the city comes out at ~700 m
  removals: [2, 4],            // interior segments to leave out (merged blocks)
  signals: [15, 20],           // signalised intersections (PLAN.md §4: 15–20)
};

/**
 * Independent random stream for one part of the generator. Each part (layout, buildings, trees…)
 * draws from its own stream, so adding trees in M1.5 does not move every building of M1.4.
 */
export function rngFor(seed, salt) {
  let h = (Math.imul(seed | 0, 0x9e3779b1) ^ Math.imul(salt | 0, 0x85ebca6b)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d) >>> 0;
  return mulberry32(h ^ (h >>> 15));
}
export const SALT = Object.freeze({ layout: 1, buildings: 2, parks: 3, trees: 4, markings: 5, surface: 6, car: 7, route: 8, lights: 9, traffic: 10, parking: 11, people: 12, limits: 13 });

const ARMS = ['n', 'e', 's', 'w'];
const STEP = { n: [0, -1], e: [1, 0], s: [0, 1], w: [-1, 0] };    // grid steps (i along x, j along z)
const OPPOSITE = { n: 's', s: 'n', e: 'w', w: 'e' };

/**
 * Generates the city layout. Deterministic in `seed`.
 * @returns {{
 *   seed: number, dims: typeof DIMS, bounds: {minX:number,maxX:number,minZ:number,maxZ:number},
 *   xs: number[], zs: number[],
 *   streets: {id:number, axis:'x'|'z', pos:number, kind:'street'|'avenue', lanes:number, halfWidth:number,
 *             limit:number (km/h), ring:boolean}[],
 *   nodes: {id:number, i:number, j:number, x:number, z:number, arms:{n:boolean,e:boolean,s:boolean,w:boolean},
 *           armCount:number, kind:'cross'|'tee'|'corner'|'through', hx:number, hz:number, signal:boolean}[],
 *   segments: {id:number, street:number, a:number, b:number, axis:'x'|'z', minX:number, maxX:number, minZ:number, maxZ:number}[],
 *   intersections: number[],
 *   blocks: {id:number, cells:[number,number][], minX:number, maxX:number, minZ:number, maxZ:number}[],
 * }}
 */
export function generateCity(seed, options = {}) {
  const opt = { ...DEFAULTS, ...options };
  const rand = rngFor(seed, SALT.layout);
  const between = ([lo, hi]) => lo + rand() * (hi - lo);
  const n = opt.blocksPerSide;

  // ---- grid lines ---------------------------------------------------------------------------
  // Spacings are drawn independently on both axes, then the lines are centred on 0.
  const lines = () => {
    const gaps = Array.from({ length: n }, () => Math.round(between(opt.spacing)));
    const total = gaps.reduce((a, b) => a + b, 0);
    const out = [-total / 2];
    for (const g of gaps) out.push(out[out.length - 1] + g);
    return out;
  };
  const xs = lines();   // x positions of the north–south streets
  const zs = lines();   // z positions of the east–west streets

  // ---- streets and avenues ------------------------------------------------------------------
  // One avenue always, a second one on the other axis half the time. Avenues are interior lines
  // and never the ring, and not right next to the ring, so their blocks are not slivers.
  const streets = [];
  const addStreet = (axis, pos) => {
    const s = { id: streets.length, axis, pos, kind: 'street', lanes: 1, halfWidth: DIMS.lane };
    streets.push(s);
    return s;
  };
  // axis 'z': runs along z (north–south) at x = pos; axis 'x': runs along x at z = pos.
  const ns = xs.map((x) => addStreet('z', x));
  const ew = zs.map((z) => addStreet('x', z));
  const pickInterior = () => 2 + Math.floor(rand() * (n - 3));        // 2 … n-2
  const makeAvenue = (s) => { s.kind = 'avenue'; s.lanes = 2; s.halfWidth = 2 * DIMS.lane; };
  const firstOnNs = rand() < 0.5;
  makeAvenue((firstOnNs ? ns : ew)[pickInterior()]);
  if (rand() < 0.5) makeAvenue((firstOnNs ? ew : ns)[pickInterior()]);

  // ---- nodes and segments -------------------------------------------------------------------
  const nodeId = (i, j) => j * (n + 1) + i;
  const nodes = [];
  for (let j = 0; j <= n; j++) {
    for (let i = 0; i <= n; i++) {
      nodes.push({
        id: nodeId(i, j), i, j, x: xs[i], z: zs[j],
        arms: { n: j > 0, e: i < n, s: j < n, w: i > 0 },
        armCount: 0, kind: 'cross', hx: 0, hz: 0, signal: false,
      });
    }
  }
  // Leave out a few interior segments. Each one merges the two cells on its sides, and each cell
  // is merged at most once, so every block stays a rectangle. Avenue segments stay, and no node
  // may end up as a bend or a dead end (it keeps 3–4 arms, or 2 in a straight line).
  const merged = new Map();                       // cell key → partner cell key
  const cellKey = (ci, cj) => cj * n + ci;
  const wantRemovals = Math.round(between(opt.removals));
  const removed = [];
  for (let tries = 0; removed.length < wantRemovals && tries < 400; tries++) {
    const vertical = rand() < 0.5;                // a segment of a north–south street?
    let a, b, cellA, cellB, street;
    if (vertical) {
      const i = 1 + Math.floor(rand() * (n - 1)), j = Math.floor(rand() * n);
      a = nodes[nodeId(i, j)]; b = nodes[nodeId(i, j + 1)];
      cellA = cellKey(i - 1, j); cellB = cellKey(i, j); street = ns[i];
    } else {
      const i = Math.floor(rand() * n), j = 1 + Math.floor(rand() * (n - 1));
      a = nodes[nodeId(i, j)]; b = nodes[nodeId(i + 1, j)];
      cellA = cellKey(i, j - 1); cellB = cellKey(i, j); street = ew[j];
    }
    if (street.kind === 'avenue' || merged.has(cellA) || merged.has(cellB)) continue;
    const armA = vertical ? 's' : 'e', armB = OPPOSITE[armA];
    if (!a.arms[armA] || !b.arms[armB]) continue;
    a.arms[armA] = false; b.arms[armB] = false;
    if (!nodeShapeOk(a) || !nodeShapeOk(b)) { a.arms[armA] = true; b.arms[armB] = true; continue; }
    merged.set(cellA, cellB); merged.set(cellB, cellA);
    removed.push([a.id, b.id]);
  }

  // Junction box half-extents: a node spans the half-width of each street that has arms there.
  for (const node of nodes) {
    node.armCount = ARMS.filter((k) => node.arms[k]).length;
    const hasNs = node.arms.n || node.arms.s, hasEw = node.arms.e || node.arms.w;
    node.kind = node.armCount === 4 ? 'cross' : node.armCount === 3 ? 'tee'
      : hasNs && hasEw ? 'corner' : 'through';
    node.hx = hasNs && hasEw ? ns[node.i].halfWidth : 0;
    node.hz = hasNs && hasEw ? ew[node.j].halfWidth : 0;
  }

  const segments = [];
  for (const node of nodes) {
    if (node.arms.e) {
      const b = nodes[nodeId(node.i + 1, node.j)], s = ew[node.j];
      segments.push({ id: segments.length, street: s.id, axis: 'x', a: node.id, b: b.id,
        minX: node.x + node.hx, maxX: b.x - b.hx, minZ: s.pos - s.halfWidth, maxZ: s.pos + s.halfWidth });
    }
    if (node.arms.s) {
      const b = nodes[nodeId(node.i, node.j + 1)], s = ns[node.i];
      segments.push({ id: segments.length, street: s.id, axis: 'z', a: node.id, b: b.id,
        minX: s.pos - s.halfWidth, maxX: s.pos + s.halfWidth, minZ: node.z + node.hz, maxZ: b.z - b.hz });
    }
  }

  // ---- signals ------------------------------------------------------------------------------
  // Intersections are nodes where traffic chooses: crosses and tees (corners of the ring are bends).
  const intersections = nodes.filter((nd) => nd.armCount >= 3).map((nd) => nd.id);
  const isAvenueCrossing = (nd) => ns[nd.i].kind === 'avenue' || ew[nd.j].kind === 'avenue';
  const wantSignals = Math.round(between(opt.signals));
  const order = intersections.map((id) => nodes[id])
    .map((nd) => ({ nd, key: (isAvenueCrossing(nd) ? 0 : nd.kind === 'cross' ? 1 : 2) + rand() }))
    .sort((p, q) => p.key - q.key);
  for (const { nd } of order.slice(0, wantSignals)) nd.signal = true;

  // ---- blocks -------------------------------------------------------------------------------
  // A block is the raised area between road edges: sidewalk ring plus the lot inside it.
  const cellRect = (ci, cj) => ({
    minX: xs[ci] + ns[ci].halfWidth, maxX: xs[ci + 1] - ns[ci + 1].halfWidth,
    minZ: zs[cj] + ew[cj].halfWidth, maxZ: zs[cj + 1] - ew[cj + 1].halfWidth,
  });
  const blocks = [];
  const done = new Set();
  for (let cj = 0; cj < n; cj++) {
    for (let ci = 0; ci < n; ci++) {
      const k = cellKey(ci, cj);
      if (done.has(k)) continue;
      const cells = [[ci, cj]];
      done.add(k);
      if (merged.has(k)) {
        const p = merged.get(k);
        cells.push([p % n, Math.floor(p / n)]);
        done.add(p);
      }
      const rects = cells.map(([a, b]) => cellRect(a, b));
      blocks.push({
        id: blocks.length, cells,
        minX: Math.min(...rects.map((r) => r.minX)), maxX: Math.max(...rects.map((r) => r.maxX)),
        minZ: Math.min(...rects.map((r) => r.minZ)), maxZ: Math.max(...rects.map((r) => r.maxZ)),
      });
    }
  }

  // Everything paved: ring road outer edge plus the outer sidewalk.
  const outer = DIMS.sidewalk;
  const bounds = {
    minX: xs[0] - ns[0].halfWidth - outer, maxX: xs[n] + ns[n].halfWidth + outer,
    minZ: zs[0] - ew[0].halfWidth - outer, maxZ: zs[n] + ew[n].halfWidth + outer,
  };

  assignLimits(streets, xs, zs, seed);
  return { seed, dims: DIMS, bounds, xs, zs, streets, nodes, segments, intersections, blocks, removed };
}

/** Posted speed limits in km/h (David's choice after M3): 30 and 50 in town, 70 on the ring road. */
export const LIMITS = Object.freeze({ quiet: 30, town: 50, ring: 70, quietShare: 0.4 });

// Each street gets one limit: the ring road 70, avenues 50, other streets 50 or (seeded, about
// 40% of them) 30. Its own random stream, so the rest of the layout is unchanged by it.
function assignLimits(streets, xs, zs, seed) {
  const rand = rngFor(seed, SALT.limits);
  const ends = (s) => s.axis === 'z' ? [xs[0], xs[xs.length - 1]] : [zs[0], zs[zs.length - 1]];
  for (const s of streets) {
    const ring = ends(s).includes(s.pos);
    const r = rand();                              // drawn for every street, so the stream is stable
    s.limit = ring ? LIMITS.ring : s.kind === 'avenue' ? LIMITS.town : r < LIMITS.quietShare ? LIMITS.quiet : LIMITS.town;
    s.ring = ring;
  }
}

// A node is fine with 3–4 arms, or with 2 arms in a straight line. A bend inside the city or a
// dead end would make an odd junction for no gain.
function nodeShapeOk(node) {
  const a = node.arms;
  const count = (a.n ? 1 : 0) + (a.e ? 1 : 0) + (a.s ? 1 : 0) + (a.w ? 1 : 0);
  if (count >= 3) return true;
  return count === 2 && ((a.n && a.s) || (a.e && a.w));
}

/** Paved rectangles outside the ring: the outer sidewalk, as four strips that do not overlap. */
export function outerSidewalks(city) {
  const { xs, zs, streets, bounds } = city;
  const n = xs.length - 1;
  const west = streets.find((s) => s.axis === 'z' && s.pos === xs[0]);
  const east = streets.find((s) => s.axis === 'z' && s.pos === xs[n]);
  const north = streets.find((s) => s.axis === 'x' && s.pos === zs[0]);
  const south = streets.find((s) => s.axis === 'x' && s.pos === zs[n]);
  const innerW = xs[0] - west.halfWidth, innerE = xs[n] + east.halfWidth;
  return [
    { minX: bounds.minX, maxX: innerW, minZ: bounds.minZ, maxZ: bounds.maxZ },
    { minX: innerE, maxX: bounds.maxX, minZ: bounds.minZ, maxZ: bounds.maxZ },
    { minX: innerW, maxX: innerE, minZ: bounds.minZ, maxZ: zs[0] - north.halfWidth },
    { minX: innerW, maxX: innerE, minZ: zs[n] + south.halfWidth, maxZ: bounds.maxZ },
  ];
}

/** Junction boxes: the square of road where two streets cross (none at a straight-through node). */
export function junctionRects(city) {
  return city.nodes.filter((nd) => nd.hx > 0 && nd.hz > 0)
    .map((nd) => ({ node: nd.id, minX: nd.x - nd.hx, maxX: nd.x + nd.hx, minZ: nd.z - nd.hz, maxZ: nd.z + nd.hz }));
}

/**
 * Outline of a block with rounded corners, as [x, z] points going around it. The block is still
 * described by its rectangle; the corners cut away here are road (the fillets in roads.js).
 */
export function blockOutline(block, steps = 6) {
  const r = DIMS.corner;
  const { minX, maxX, minZ, maxZ } = block;
  const corners = [
    [minX + r, minZ + r, Math.PI],          // north-west, then clockwise on the map (z down)
    [maxX - r, minZ + r, 1.5 * Math.PI],
    [maxX - r, maxZ - r, 0],
    [minX + r, maxZ - r, 0.5 * Math.PI],
  ];
  const pts = [];
  for (const [cx, cz, a0] of corners) {
    for (let k = 0; k <= steps; k++) {
      const a = a0 + (k / steps) * (Math.PI / 2);
      pts.push([cx + r * Math.cos(a), cz + r * Math.sin(a)]);
    }
  }
  return pts;
}

/**
 * True if (x, z) is on the road: inside the paved city, not on a block (with its rounded corners)
 * and not on the outer sidewalk. Analytic, so it does not depend on how finely corners are drawn.
 */
export function onRoad(city, x, z) {
  const b = city.bounds, w = DIMS.sidewalk;
  if (x <= b.minX + w || x >= b.maxX - w || z <= b.minZ + w || z >= b.maxZ - w) return false;
  const r = DIMS.corner;
  for (const k of city.blocks) {
    if (x <= k.minX || x >= k.maxX || z <= k.minZ || z >= k.maxZ) continue;
    const cx = x < k.minX + r ? k.minX + r : x > k.maxX - r ? k.maxX - r : x;
    const cz = z < k.minZ + r ? k.minZ + r : z > k.maxZ - r ? k.maxZ - r : z;
    if (cx === x || cz === z || Math.hypot(x - cx, z - cz) < r) return false;
  }
  return true;
}

/** Overlap area of two axis-aligned rectangles; touching edges give 0. */
export function overlapArea(a, b) {
  const w = Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX);
  const d = Math.min(a.maxZ, b.maxZ) - Math.max(a.minZ, b.minZ);
  return w > 1e-9 && d > 1e-9 ? w * d : 0;
}

/** City summary for window.__app and the PR: counts only, no ground truth worth hiding. */
export function citySummary(city) {
  const ints = city.intersections.map((id) => city.nodes[id]);
  return {
    size: [Math.round(city.bounds.maxX - city.bounds.minX), Math.round(city.bounds.maxZ - city.bounds.minZ)],
    streets: city.streets.length,
    avenues: city.streets.filter((s) => s.kind === 'avenue').length,
    intersections: ints.length,
    crosses: ints.filter((nd) => nd.kind === 'cross').length,
    tees: ints.filter((nd) => nd.kind === 'tee').length,
    signals: ints.filter((nd) => nd.signal).length,
    blocks: city.blocks.length,
    segments: city.segments.length,
  };
}
