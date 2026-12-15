// Collision detection (M3.5). Cars are oriented boxes (their footprint, obb.js) and pedestrians
// circles. A uniform grid is the broad phase: each body goes into the cells its swept circle
// covers for the next second, so pairs that are far apart are never compared. The narrow phase is
// the separating axis test for two cars and the nearest point of the box for a car and a person.
//
// A contact is logged once when it starts, not every step it lasts. A near miss is a pair that is
// not touching but would within `horizon` (time to collision under 1 s) if both kept their speed
// and turn rate; the same pair is logged again only after `nearCooldown` seconds.
//
// Ground truth (CLAUDE.md rule 1): this is the simulator's referee, used for scoring.
import { CAR } from './car-dims.js';
import { carCorners, overlaps } from './obb.js';

export const COLLIDE = Object.freeze({
  cell: 16,            // m, grid cell side
  horizon: 1.0,        // s, time to collision below which a near miss is logged
  samples: 10,         // poses checked within the horizon
  nearCooldown: 3,     // s before the same pair can be logged as a near miss again
  personRadius: 0.3,   // m
});

const CENTRE = CAR.length / 2 - CAR.rearOverhang;     // rear axle to the middle of the car
const CAR_R = Math.hypot(CAR.length / 2, CAR.width / 2);

/** True if a circle (px, pz, r) touches the box with corners `C` (carCorners order). */
export function boxCircle(C, px, pz, r) {
  // Box axes from its corners: u along the car (0 → 1), v across (1 → 2).
  const ox = C[0], oz = C[1];
  const ux = C[2] - ox, uz = C[3] - oz, vx = C[6] - ox, vz = C[7] - oz;
  const lu = Math.hypot(ux, uz), lv = Math.hypot(vx, vz);
  let a = ((px - ox) * ux + (pz - oz) * uz) / lu, b = ((px - ox) * vx + (pz - oz) * vz) / lv;
  const da = a < 0 ? -a : a > lu ? a - lu : 0, db = b < 0 ? -b : b > lv ? b - lv : 0;
  return da * da + db * db <= r * r;
}

/** Pose after time tau on a circular arc at constant speed v and turn rate w (heading = atan2(dz, dx)). */
function predict(x, z, h, v, w, tau, out) {
  if (Math.abs(w) < 1e-4) {
    out.x = x + v * tau * Math.cos(h); out.z = z + v * tau * Math.sin(h); out.h = h;
  } else {
    const h1 = h + w * tau, k = v / w;
    out.x = x + k * (Math.sin(h1) - Math.sin(h)); out.z = z + k * (Math.cos(h) - Math.cos(h1)); out.h = h1;
  }
  return out;
}

export class CollisionMonitor {
  /**
   * @param {import('./events.js').EventLog} log
   */
  constructor(log, opts = COLLIDE) {
    this.log = log;
    this.o = opts;
    this.bodies = [];
    this.grid = new Map();
    this.cellsUsed = [];
    this.seen = new Set();
    this.contact = new Set();
    this.contactNow = new Set();
    this.nearLast = new Map();
    this.lastT = null;
    this._a = new Float64Array(8); this._b = new Float64Array(8);
    this._p = { x: 0, z: 0, h: 0 }; this._q = { x: 0, z: 0, h: 0 };
  }

  /**
   * Adds a body to watch. `obj` is anything with x, z, heading and speed (a Vehicle, an object
   * record); for a car (x, z) is the rear axle, for a person the centre.
   * @param {'car'|'person'} kind
   * @param {string} name
   * @param {boolean} still  never moves (parked cars): pairs of still bodies are skipped
   * @param {number} r  a person's circle radius; a cyclist (M7.3) is a 'person' with a wider one
   */
  track(obj, kind, name, still = false, r = this.o.personRadius) {
    this.bodies.push({ obj, kind, name, still, r, i: this.bodies.length, corners: new Float64Array(8),
      w: 0, prevH: obj.heading, cx: 0, cz: 0, sr: 0 });
  }

  /** Checks every pair once at simulation time t, after all bodies have moved. */
  check(t) {
    const o = this.o, dt = this.lastT === null ? 0 : t - this.lastT;
    this.lastT = t;
    for (const g of this.cellsUsed) g.length = 0;
    this.cellsUsed.length = 0;
    const H = o.horizon;
    for (const b of this.bodies) {
      const p = b.obj, c = Math.cos(p.heading), s = Math.sin(p.heading), v = p.speed || 0;
      // Turn rate from the heading change since the last check, wrapped to (−π, π].
      let dh = p.heading - b.prevH;
      if (dh > Math.PI) dh -= 2 * Math.PI; else if (dh < -Math.PI) dh += 2 * Math.PI;
      b.w = dt > 0 ? dh / dt : 0;
      b.prevH = p.heading;
      // Swept circle: the middle of the path over the horizon, grown by half its length.
      const off = b.kind === 'car' ? CENTRE : 0, R = b.kind === 'car' ? CAR_R : b.r;
      b.cx = p.x + c * (off + v * H / 2); b.cz = p.z + s * (off + v * H / 2);
      b.sr = R + v * H / 2;
      if (b.kind === 'car') carCorners(p.x, p.z, p.heading, b.corners);
      const x0 = Math.floor((b.cx - b.sr) / o.cell), x1 = Math.floor((b.cx + b.sr) / o.cell);
      const z0 = Math.floor((b.cz - b.sr) / o.cell), z1 = Math.floor((b.cz + b.sr) / o.cell);
      for (let ix = x0; ix <= x1; ix++) for (let iz = z0; iz <= z1; iz++) {
        const key = (ix + 4096) * 8192 + (iz + 4096);
        let g = this.grid.get(key);
        if (!g) { g = []; this.grid.set(key, g); }
        if (!g.length) this.cellsUsed.push(g);
        g.push(b);
      }
    }

    this.seen.clear();
    this.contactNow.clear();
    const n = this.bodies.length;
    for (const g of this.cellsUsed) {
      for (let i = 0; i < g.length; i++) for (let j = i + 1; j < g.length; j++) {
        let A = g[i], B = g[j];
        if (A.i > B.i) { const tmp = A; A = B; B = tmp; }
        if (A.kind === 'person' && B.kind === 'person') continue;
        if (A.still && B.still) continue;
        const key = A.i * n + B.i;
        if (this.seen.has(key)) continue;
        this.seen.add(key);
        const dx = A.cx - B.cx, dz = A.cz - B.cz, rr = A.sr + B.sr;
        if (dx * dx + dz * dz > rr * rr) continue;
        this.pair(A, B, key, t);
      }
    }
    const tmp = this.contact; this.contact = this.contactNow; this.contactNow = tmp;
  }

  touching(A, B, CA, CB, pa, pb) {
    if (A.kind === 'car' && B.kind === 'car') return overlaps(CA, CB);
    const car = A.kind === 'car' ? CA : CB, q = A.kind === 'car' ? pb : pa;
    return boxCircle(car, q.x, q.z, A.kind === 'car' ? B.r : A.r);
  }

  pair(A, B, key, t) {
    const a = A.obj, b = B.obj;
    if (this.touching(A, B, A.corners, B.corners, a, b)) {
      this.contactNow.add(key);
      if (!this.contact.has(key)) this.log.add('collision', t, [A.name, B.name], (a.x + b.x) / 2, (a.z + b.z) / 2);
      return;
    }
    // Near miss: first sampled time within the horizon at which the two would touch.
    if (t - (this.nearLast.get(key) ?? -Infinity) < this.o.nearCooldown) return;
    const P = this._p, Q = this._q, CA = this._a, CB = this._b, k = this.o.samples;
    for (let s = 1; s <= k; s++) {
      const tau = (this.o.horizon * s) / k;
      predict(a.x, a.z, a.heading, a.speed || 0, A.w, tau, P);
      predict(b.x, b.z, b.heading, b.speed || 0, B.w, tau, Q);
      if (A.kind === 'car') carCorners(P.x, P.z, P.h, CA);
      if (B.kind === 'car') carCorners(Q.x, Q.z, Q.h, CB);
      if (this.touching(A, B, CA, CB, P, Q)) {
        this.nearLast.set(key, t);
        this.log.add('nearMiss', t, [A.name, B.name], (a.x + b.x) / 2, (a.z + b.z) / 2, { ttc: tau });
        return;
      }
    }
  }
}
