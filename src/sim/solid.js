// Solid obstacles for the ego car (#66): other cars, parked cars, trees, street lamps, sign and
// signal posts, buildings and the edge of the map. The car used to drive through all of them.
//
// Deliberately simple (PLAN.md §7: no tyre-level physics): after each step the car's footprint
// is pushed out of anything it overlaps, along the shortest way out, and its speed loses the part
// that went into the obstacle, with a little bounce. A head-on hit stops the car; a glancing one
// lets it slide along. Nothing spins, nothing is damaged, the other cars are not moved. A person
// in the way stops the car dead. Each crash is logged once in the event log, with the same
// names as the referee (collisions.js) uses.
//
// Ground truth (CLAUDE.md rule 1): this is part of the simulator, like the referee.
import { CAR } from './car-dims.js';
import { BIKE } from './bike-dims.js';
import { carCorners } from './obb.js';

export const SOLID = Object.freeze({
  cell: 8,             // m, grid cell for the static obstacles
  bounce: 0.2,         // share of the speed into an obstacle that comes back out
  skin: 0.01,          // m pushed out beyond touching, so the next check starts clear
  trunk: 0.25,         // m, tree trunk radius at scale 1
  lamp: 0.15,          // m, street-lamp post radius
  post: 0.1,           // m, sign and signal post radius
  person: 0.3,         // m
  glance: 0.5,         // sin of the largest angle into an obstacle that counts as glancing (30°)
  relog: 1,            // s: a contact with the same thing within this time is the same crash
});

const FRONT = CAR.length - CAR.rearOverhang, BACK = CAR.rearOverhang, HALF = CAR.width / 2;
const REACH = Math.hypot(FRONT, HALF);              // rear axle to the farthest corner

export class SolidWorld {
  /**
   * @param {{minX,maxX,minZ,maxZ}} bounds  the map edge (city.bounds)
   * @param {import('./events.js').EventLog|null} log
   */
  constructor(bounds, log = null, opts = SOLID) {
    this.bounds = bounds;
    this.log = log;
    this.o = opts;
    this.statics = [];       // {kind:'circle'|'box', name, x, z, r} or {kind:'box', minX, maxX, minZ, maxZ}
    this.cars = [];          // {obj, name}: moving or parked cars, footprints from x, z, heading
    this.people = [];        // {obj, name}
    this.grid = new Map();
    this.last = new Map();   // name → time of the latest contact
    this.hits = 0;
    this._c = new Float64Array(8);
    this._b = new Float64Array(8);
    this._n = { x: 0, z: 0, depth: 0 };
  }

  addCircle(x, z, r, name) { this.insert({ kind: 'circle', x, z, r, name }); }
  addBox(minX, maxX, minZ, maxZ, name) { this.insert({ kind: 'box', minX, maxX, minZ, maxZ, name }); }
  /** A car (Vehicle or object record with x, z, heading at the rear axle). Parked cars too. */
  addCar(obj, name) { this.cars.push({ obj, name }); }
  /** A person (record with x, z at the centre); a cyclist (M7.3) with a wider circle. */
  addPerson(obj, name, r = this.o.person) { this.people.push({ obj, name, r }); }

  insert(s) {
    const o = this.o, i = this.statics.length;
    this.statics.push(s);
    const [x0, x1, z0, z1] = s.kind === 'circle' ? [s.x - s.r, s.x + s.r, s.z - s.r, s.z + s.r] : [s.minX, s.maxX, s.minZ, s.maxZ];
    for (let ix = Math.floor(x0 / o.cell); ix <= Math.floor(x1 / o.cell); ix++) {
      for (let iz = Math.floor(z0 / o.cell); iz <= Math.floor(z1 / o.cell); iz++) {
        const key = (ix + 4096) * 8192 + (iz + 4096);
        let g = this.grid.get(key);
        if (!g) { g = []; this.grid.set(key, g); }
        g.push(i);
      }
    }
  }

  /**
   * Pushes the car out of whatever it overlaps and takes the speed it had into it. Call after
   * each vehicle step. t is the simulation time, for the log. Returns true on any contact.
   */
  resolve(car, t) {
    const o = this.o;
    let hit = false;
    // A few passes: being pushed out of one obstacle can push the car into another (a corner).
    for (let pass = 0; pass < 3; pass++) {
      let moved = false;
      const cx = car.x, cz = car.z;
      const R = REACH + 0.5;
      const seen = this._seen || (this._seen = new Set());
      seen.clear();
      for (let ix = Math.floor((cx - R) / o.cell); ix <= Math.floor((cx + R) / o.cell); ix++) {
        for (let iz = Math.floor((cz - R) / o.cell); iz <= Math.floor((cz + R) / o.cell); iz++) {
          const g = this.grid.get((ix + 4096) * 8192 + (iz + 4096));
          if (!g) continue;
          for (const i of g) {
            if (seen.has(i)) continue;
            seen.add(i);
            const s = this.statics[i];
            const n = s.kind === 'circle' ? this.circleOut(car, s.x, s.z, s.r) : this.boxOut(car, s.minX, s.maxX, s.minZ, s.maxZ);
            if (n) { this.push(car, n, false); this.contact(s.name, car, t); moved = hit = true; }
          }
        }
      }
      for (const c of this.cars) {
        const b = c.obj;
        if (Math.abs(b.x - cx) > 2 * REACH || Math.abs(b.z - cz) > 2 * REACH) continue;
        carCorners(b.x, b.z, b.heading, this._b);
        const n = this.quadOut(car, this._b);
        if (n) { this.push(car, n, false); this.contact(c.name, car, t); moved = hit = true; }
      }
      for (const p of this.people) {
        const q = p.obj;
        if (Math.abs(q.x - cx) > REACH + 1 || Math.abs(q.z - cz) > REACH + 1) continue;
        const n = this.circleOut(car, q.x, q.z, p.r);
        if (n) { this.push(car, n, true); this.contact(p.name, car, t); moved = hit = true; }
      }
      const n = this.edgeOut(car);
      if (n) { this.push(car, n, false); this.contact('edge', car, t); moved = hit = true; }
      if (!moved) break;
    }
    return hit;
  }

  contact(name, car, t) {
    // Pressing against a wall touches it on and off from step to step: one crash, not many.
    const prev = this.last.get(name);
    this.last.set(name, t);
    if (prev !== undefined && t - prev < this.o.relog) return;
    this.hits++;
    if (this.log) this.log.add('collision', t, ['ego', name], car.x, car.z);
  }

  /** Moves the car by depth along n and removes the speed it had into the obstacle. */
  push(car, n, stop) {
    const o = this.o;
    car.x += n.x * (n.depth + o.skin);
    car.z += n.z * (n.depth + o.skin);
    if (stop) { car.speed = 0; return; }
    // Direction of travel: along the heading, or against it in reverse.
    const sg = car.speed < 0 ? -1 : 1;
    const c = sg * Math.cos(car.heading), s = sg * Math.sin(car.heading);
    const into = c * n.x + s * n.z;                 // < 0: the car was moving into the obstacle
    if (into >= 0) return;
    car.speed = sg * Math.max(0, Math.abs(car.speed) * (1 - (1 + o.bounce) * into * into));
    // A glancing hit (under 30°) turns the car parallel to the obstacle, as scraping along a wall
    // would, so it slides on instead of being pushed back into it step after step.
    if (into > -o.glance) {
      const tx = c - into * n.x, tz = s - into * n.z;
      car.heading = Math.atan2(sg * tz, sg * tx);
    }
  }

  // Each "out" test returns the unit direction to push the car (away from the obstacle) and the
  // depth, or null when they do not overlap. The car box in its own frame: u from −BACK to FRONT
  // along the heading, v from −HALF to HALF across.

  circleOut(car, px, pz, r) {
    const c = Math.cos(car.heading), s = Math.sin(car.heading);
    const dx = px - car.x, dz = pz - car.z;
    const u = dx * c + dz * s, v = -dx * s + dz * c;
    if (u < -BACK - r || u > FRONT + r || v < -HALF - r || v > HALF + r) return null;
    const qu = Math.max(-BACK, Math.min(FRONT, u)), qv = Math.max(-HALF, Math.min(HALF, v));
    let nu = qu - u, nv = qv - v, d = Math.hypot(nu, nv), depth;
    if (d > 1e-9) {
      if (d >= r) return null;
      nu /= d; nv /= d; depth = r - d;               // circle centre outside the box
    } else {
      // Centre inside the box: out through the nearest side.
      const opts = [[FRONT - u, -1, 0], [u + BACK, 1, 0], [HALF - v, 0, -1], [v + HALF, 0, 1]];
      opts.sort((a, b) => a[0] - b[0]);
      [depth, nu, nv] = opts[0]; depth += r;
    }
    const n = this._n;
    n.x = nu * c - nv * s; n.z = nu * s + nv * c; n.depth = depth;
    return n;
  }

  boxOut(car, minX, maxX, minZ, maxZ) {
    const B = this._b;
    B[0] = minX; B[1] = minZ; B[2] = maxX; B[3] = minZ; B[4] = maxX; B[5] = maxZ; B[6] = minX; B[7] = maxZ;
    return this.quadOut(car, B);
  }

  /** Separating axis test with the smallest overlap: the car against a convex quad (8 numbers). */
  quadOut(car, B) {
    const A = carCorners(car.x, car.z, car.heading, this._c);
    let best = Infinity, bx = 0, bz = 0;
    for (const P of [A, B]) {
      for (let i = 0; i < 2; i++) {               // two edge directions per rectangle
        let nx = P[2 * i + 3] - P[2 * i + 1], nz = P[2 * i] - P[2 * i + 2];
        const len = Math.hypot(nx, nz); nx /= len; nz /= len;
        let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
        for (let k = 0; k < 4; k++) {
          const da = A[2 * k] * nx + A[2 * k + 1] * nz, db = B[2 * k] * nx + B[2 * k + 1] * nz;
          if (da < a0) a0 = da; if (da > a1) a1 = da;
          if (db < b0) b0 = db; if (db > b1) b1 = db;
        }
        if (a1 <= b0 || b1 <= a0) return null;
        // Push the car whichever way out is shorter along this axis.
        const out1 = b1 - a0, out2 = a1 - b0;         // car moved +n by out1, or −n by out2
        if (out1 < best) { best = out1; bx = nx; bz = nz; }
        if (out2 < best) { best = out2; bx = -nx; bz = -nz; }
      }
    }
    const n = this._n;
    n.x = bx; n.z = bz; n.depth = best;
    return n;
  }

  edgeOut(car) {
    const A = carCorners(car.x, car.z, car.heading, this._c), b = this.bounds;
    let ex = 0, ez = 0;
    for (let k = 0; k < 4; k++) {
      const x = A[2 * k], z = A[2 * k + 1];
      if (x < b.minX) ex = Math.max(ex, b.minX - x); else if (x > b.maxX) ex = Math.min(ex, b.maxX - x);
      if (z < b.minZ) ez = Math.max(ez, b.minZ - z); else if (z > b.maxZ) ez = Math.min(ez, b.maxZ - z);
    }
    if (!ex && !ez) return null;
    const n = this._n, d = Math.hypot(ex, ez);
    n.x = ex / d; n.z = ez / d; n.depth = d;
    return n;
  }
}

/**
 * A SolidWorld for a city: buildings, trees, lamps, the given posts, parked cars, the other
 * cars and the people. Names match the referee's (collisions.js) where both log.
 */
export function buildSolidWorld({ city, buildings = [], objects = [], posts = [], parked = [], agents = [], people = [], log = null }) {
  const w = new SolidWorld(city.bounds, log);
  buildings.forEach((b, i) => w.addBox(b.x - b.w / 2, b.x + b.w / 2, b.z - b.d / 2, b.z + b.d / 2, `building ${i}`));
  objects.forEach((o, i) => {
    if (o.cls === 'tree') w.addCircle(o.x, o.z, SOLID.trunk * (o.scale || 1), `tree ${i}`);
    else if (o.cls === 'lamp') w.addCircle(o.x, o.z, SOLID.lamp, `lamp ${i}`);
  });
  posts.forEach((p, i) => w.addCircle(p.x, p.z, SOLID.post, p.name || `post ${i}`));
  parked.forEach((r, i) => w.addCar(r, `parked ${i}`));
  for (const a of agents) if (!a.ego) { if (a.bike) w.addPerson(a.record, `bike ${a.id}`, BIKE.radius); else w.addCar(a.vehicle, `car ${a.id}`); }
  people.forEach((p) => w.addPerson(p.record, `person ${p.id}`));
  return w;
}
