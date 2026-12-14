// Pedestrians (M3.4): people walking the sidewalks and crossing at zebras. Ground truth, like the
// cars: the simulator moves them, the labels and scoring read them, the AI side sees them only
// through the cameras.
//
// Walkway network: around every block a loop 2.9 m in from the kerb (the inner part of the
// sidewalk, clear of trees, lamps and the parking bays), joined across the streets at the zebras.
// A walker picks a random destination on the network, takes the shortest way there, and picks
// another when it arrives. At a signalised zebra it starts only on the walk light, and only if it
// can be over before the crossing traffic gets green; at a plain zebra it waits for a gap in the
// traffic. Either way it waits while a car stands on the zebra, and at a signalised one also while
// a turning car is about to cross it (M3.6). Nobody steps onto the road anywhere else.
import { mulberry32 } from '../noise.js';
import { DIMS, rngFor, SALT } from '../world/city.js';
import { gait, stepLength, phaseStep, LEG } from './walk.js';
import { STEP } from './vehicle.js';
import { carCorners, overlaps } from './obb.js';

export const WALK = Object.freeze({
  inset: 2.9,          // m from the kerb to the walking line
  speed: [1.1, 1.5],   // m/s, seeded per person
  gapTime: 3,          // s of margin a person wants before a car reaches a plain zebra
  look: 90,            // m along the road a person looks for cars (about 4.5 s at the ring's 70 km/h)
  clearMargin: 2,      // s a person wants left before the crossing traffic's green
  turnGap: 2,          // s: at a signalised zebra on walk, a moving car closer than this goes first
  carClear: 0.5,       // m kept between a standing car and the zebra
});

const _car = new Float64Array(8), _zebra = new Float64Array(8);

/** Corners of a zebra's rectangle, grown by `pad`, in the order obb.js expects. */
function zebraCorners(c, pad, out) {
  const hl = c.length / 2 + pad, hw = c.width / 2 + pad;
  const ax = c.axis === 'x' ? hl : hw, az = c.axis === 'x' ? hw : hl;
  out[0] = c.x - ax; out[1] = c.z - az; out[2] = c.x + ax; out[3] = c.z - az;
  out[4] = c.x + ax; out[5] = c.z + az; out[6] = c.x - ax; out[7] = c.z + az;
  return out;
}

/**
 * Builds the walkway graph: { nodes: {x, z}[], edges: {a, b, length, crossing|null}[], adj: [edgeId][] }.
 */
export function buildWalkways(city, crossings, opts = WALK) {
  const nodes = [], edges = [];
  const node = (x, z) => { nodes.push({ x, z }); return nodes.length - 1; };
  const sideStops = new Map();                     // `${block}:${side}` → [{u, id}]
  const loops = [];
  for (const b of city.blocks) {
    const i = opts.inset;
    const minX = b.minX + i, maxX = b.maxX - i, minZ = b.minZ + i, maxZ = b.maxZ - i;
    const c = [node(minX, minZ), node(maxX, minZ), node(maxX, maxZ), node(minX, maxZ)];
    loops.push({ b, minX, maxX, minZ, maxZ, c });
  }
  // Each zebra end lands on the walking line of the block beside it.
  const ends = [];
  for (const c of crossings) {
    const half = c.length / 2 + opts.inset;
    const pts = c.axis === 'x' ? [[c.x - half, c.z], [c.x + half, c.z]] : [[c.x, c.z - half], [c.x, c.z + half]];
    const ids = pts.map(([x, z]) => {
      const loop = loops.find((L) => x >= L.minX - 1e-6 && x <= L.maxX + 1e-6 && z >= L.minZ - 1e-6 && z <= L.maxZ + 1e-6
        && (Math.abs(x - L.minX) < 1e-6 || Math.abs(x - L.maxX) < 1e-6 || Math.abs(z - L.minZ) < 1e-6 || Math.abs(z - L.maxZ) < 1e-6));
      if (!loop) return -1;                        // a zebra to the outer ring's edge: no block there
      const id = node(x, z);
      const side = Math.abs(z - loop.minZ) < 1e-6 ? 0 : Math.abs(x - loop.maxX) < 1e-6 ? 1 : Math.abs(z - loop.maxZ) < 1e-6 ? 2 : 3;
      const key = `${loop.b.id}:${side}`;
      if (!sideStops.has(key)) sideStops.set(key, []);
      sideStops.get(key).push({ u: side % 2 ? z : x, id });
      return id;
    });
    if (ids[0] >= 0 && ids[1] >= 0) ends.push([ids[0], ids[1], c]);
  }
  const edge = (a, b, crossing = null) => {
    edges.push({ a, b, length: Math.hypot(nodes[a].x - nodes[b].x, nodes[a].z - nodes[b].z), crossing });
  };
  // Loop sides, split at the zebra ends on them.
  for (const L of loops) {
    for (let side = 0; side < 4; side++) {
      const a = L.c[side], b = L.c[(side + 1) % 4];
      const along = (id) => (side % 2 ? nodes[id].z : nodes[id].x);
      const stops = (sideStops.get(`${L.b.id}:${side}`) || []).slice();
      const dir = Math.sign(along(b) - along(a));
      stops.sort((p, q) => (p.u - q.u) * dir);
      let prev = a;
      for (const st of stops) { edge(prev, st.id); prev = st.id; }
      edge(prev, b);
    }
  }
  for (const [a, b, c] of ends) edge(a, b, c);
  const adj = nodes.map(() => []);
  edges.forEach((e, i) => { adj[e.a].push(i); adj[e.b].push(i); });
  return { nodes, edges, adj };
}

/** Shortest path (Dijkstra) from node a to node b: list of edge ids. */
function shortestPath(net, a, b) {
  const n = net.nodes.length;
  const dist = new Float64Array(n).fill(Infinity), via = new Int32Array(n).fill(-1), done = new Uint8Array(n);
  dist[a] = 0;
  for (;;) {
    let u = -1;
    for (let i = 0; i < n; i++) if (!done[i] && dist[i] < Infinity && (u < 0 || dist[i] < dist[u])) u = i;
    if (u < 0 || u === b) break;
    done[u] = 1;
    for (const e of net.adj[u]) {
      const E = net.edges[e], v = E.a === u ? E.b : E.a;
      if (dist[u] + E.length < dist[v]) { dist[v] = dist[u] + E.length; via[v] = e; }
    }
  }
  const path = [];
  for (let v = b; v !== a && via[v] >= 0;) { const E = net.edges[via[v]]; path.push(via[v]); v = E.a === v ? E.b : E.a; }
  return path.reverse();
}

export class Pedestrians {
  /**
   * @param {object} city
   * @param {object[]} crossings  zebras (markings.js)
   * @param {import('./lights.js').TrafficLights|null} lights
   */
  constructor(city, crossings, lights, seed, { count = 50, opts = WALK } = {}) {
    this.city = city;
    this.lights = lights;
    this.o = opts;
    this.net = buildWalkways(city, crossings, opts);
    const rand = rngFor(seed, SALT.people);
    this.people = [];
    this.objects = [];
    this.redStarts = 0;
    // Start on loop sides (not on zebras), at seeded points.
    const sidewalkEdges = this.net.edges.map((e, i) => i).filter((i) => !this.net.edges[i].crossing);
    for (let k = 0; k < count; k++) {
      const own = mulberry32(Math.floor(rand() * 2 ** 32));
      const e = sidewalkEdges[Math.floor(own() * sidewalkEdges.length)];
      const E = this.net.edges[e];
      const p = {
        id: k, rand: own, speed: opts.speed[0] + (opts.speed[1] - opts.speed[0]) * own(),
        scale: 0.92 + 0.16 * own(), phase: own(),
        from: E.a, to: E.b, edge: e, along: own() * E.length, path: [], waiting: 0,
        x: 0, z: 0, heading: 0, moving: 0, onZebra: false, crossing: false,
        pose: { pelvisY: LEG, hip: [0, 0], knee: [0, 0], shoulder: [0, 0], elbow: [0, 0], stance: 0 },
        colors: [own(), own(), own()],
      };
      p.step = stepLength(p.speed);
      this.place(p);
      this.newTrip(p);
      p.record = { cls: 'person', id: k, x: p.x, y: DIMS.kerb, z: p.z, h: 1.75 * p.scale, r: 0.3, rot: 0, heading: p.heading, speed: 0 };
      this.people.push(p);
      this.objects.push(p.record);
    }
  }

  place(p) {
    const A = this.net.nodes[p.from], B = this.net.nodes[p.to], E = this.net.edges[p.edge];
    const f = E.length > 0 ? p.along / E.length : 0;
    p.x = A.x + (B.x - A.x) * f; p.z = A.z + (B.z - A.z) * f;
    p.heading = Math.atan2(B.z - A.z, B.x - A.x);
    // On the road part of the zebra (not the sidewalk at either end of the crossing edge), with
    // the person's radius as margin: this is what the cars yield to.
    const c = E.crossing;
    p.onZebra = !!c && (c.axis === 'x' ? Math.abs(p.x - c.x) : Math.abs(p.z - c.z)) <= c.length / 2 + 0.3;
    // Committed to the crossing: from the first step off the walking line until past the far kerb.
    // Cars yield from the moment a person sets off, as that person has already judged the gap.
    p.crossing = !!c && p.along < E.length - this.o.inset + 0.3;
  }

  newTrip(p) {
    for (let tries = 0; tries < 10; tries++) {
      const dest = Math.floor(p.rand() * this.net.nodes.length);
      if (dest === p.to) continue;
      const path = shortestPath(this.net, p.to, dest);
      if (path.length) { p.path = path; return; }
    }
    p.path = [];
  }

  /** May p step onto zebra edge E at time t? Cars: records with { x, z, heading, speed }. */
  mayCross(p, E, t, cars) {
    const c = E.crossing, time = E.length / p.speed;
    const signalled = c.signal && this.lights && this.lights.offset.has(c.node);
    if (signalled && !(this.lights.crossingState(c, t) === 'walk' && this.lights.crossingClearTime(c, t) > time + this.o.clearMargin)) return false;
    // A car standing on (or at) the zebra: wait until it has gone.
    zebraCorners(c, this.o.carClear, _zebra);
    for (const car of cars) {
      if (Math.abs(c.x - car.x) + Math.abs(c.z - car.z) > c.length + 12) continue;
      if (overlaps(carCorners(car.x, car.z, car.heading, _car), _zebra)) return false;
    }
    // Signalised and on walk: only the cars turning into the street cross it, slowly; let one go
    // that is about to. Plain zebra: no car heading for it that would arrive before the person is
    // across.
    const need = signalled ? this.o.turnGap : time + this.o.gapTime;
    const roadAxis = c.axis === 'x' ? 'z' : 'x';
    for (const car of cars) {
      if (signalled && car.speed < 0.5) continue;
      const dx = c.x - car.x, dz = c.z - car.z;
      const along = roadAxis === 'x' ? dx : dz, across = roadAxis === 'x' ? dz : dx;
      if (Math.abs(across) > c.length / 2 + 1 || Math.abs(along) > this.o.look) continue;
      const toward = along * (roadAxis === 'x' ? Math.cos(car.heading) : Math.sin(car.heading));
      if (toward < -3) continue;                     // already past
      const eta = Math.max(0, Math.abs(along) - 3) / Math.max(car.speed, 0.5);
      if (eta < need) return false;
    }
    return true;
  }

  /**
   * A careless walker for the guardian's tests (M6.2): person `id` walks straight from (x0, z0) to
   * (x1, z1) at their own pace, across the road and whatever is on it, then stands there until
   * release(). Nobody does this on their own.
   */
  jaywalk(id, x0, z0, x1, z1) {
    const p = this.people[id];
    p.script = { x0, z0, dx: x1 - x0, dz: z1 - z0, length: Math.hypot(x1 - x0, z1 - z0), along: 0 };
    p.x = x0; p.z = z0; p.heading = Math.atan2(z1 - z0, x1 - x0);
    p.onZebra = false; p.crossing = false;
    return p;
  }

  /** Back onto the walkways where the person was before jaywalk(). */
  release(id) {
    const p = this.people[id];
    if (!p.script) return;
    p.script = null;
    this.place(p);
  }

  /** One fixed step at time t. `cars` is every car's object record (moving and ego). */
  step(t, cars = [], dt = STEP) {
    for (const p of this.people) {
      let ds = p.speed * dt;
      p.moving = 0;
      if (p.script) {
        const sc = p.script, go = Math.min(ds, sc.length - sc.along);
        sc.along += go; p.moving = go;
        const f = sc.length > 0 ? sc.along / sc.length : 1;
        p.x = sc.x0 + sc.dx * f; p.z = sc.z0 + sc.dz * f;
        ds = 0;
      }
      while (ds > 0) {
        const E = this.net.edges[p.edge];
        const left = E.length - p.along;
        if (ds < left) { p.along += ds; p.moving += ds; ds = 0; break; }
        p.along = E.length; p.moving += left; ds -= left;
        // At a node: next edge of the trip, or a new trip.
        if (!p.path.length) this.newTrip(p);
        const next = p.path[0];
        if (next === undefined) { ds = 0; break; }
        const N = this.net.edges[next];
        if (N.crossing && !this.mayCross(p, N, t, cars)) { ds = 0; break; }   // wait at the kerb
        if (N.crossing && N.crossing.signal && this.lights && this.lights.crossingState(N.crossing, t) !== 'walk') this.redStarts++;
        p.path.shift();
        p.from = p.to; p.to = N.a === p.from ? N.b : N.a; p.edge = next; p.along = 0;
      }
      if (!p.script) this.place(p);
      // The legs follow the distance walked, so the feet never slide (walk.js).
      p.phase = (p.phase + phaseStep(p.moving, p.step * p.scale)) % 1;
      gait(p.phase, p.moving > 0 ? p.step * p.scale : 0.001, p.scale, p.pose);
      p.waiting = p.moving > 0 ? 0 : p.waiting + dt;
      const r = p.record;
      r.x = p.x; r.z = p.z; r.heading = p.heading; r.rot = -p.heading; r.speed = p.moving / dt;
      r.y = p.onZebra || p.script ? 0 : DIMS.kerb;
    }
  }
}
