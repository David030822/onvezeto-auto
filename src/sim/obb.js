// Oriented boxes on the ground plane, for car footprints: corners from a pose and a separating
// axis test (two convex shapes are apart if their projections on some edge normal are apart).
// Used for junction conflicts (traffic.js) and collision detection (M3.5). No allocation in
// `overlaps`: corners go into caller-owned Float64Arrays of length 8.
import { CAR } from './car-dims.js';

/** Corners of a car's footprint (rear axle at x, z), grown by `pad` m on every side. */
export function carCorners(x, z, heading, out = new Float64Array(8), pad = 0, dims = CAR) {
  const c = Math.cos(heading), s = Math.sin(heading);
  const b = -dims.rearOverhang - pad, f = dims.length - dims.rearOverhang + pad, w = dims.width / 2 + pad;
  const u = [b, f, f, b], v = [-w, -w, w, w];
  for (let i = 0; i < 4; i++) {
    out[2 * i] = x + c * u[i] - s * v[i];
    out[2 * i + 1] = z + s * u[i] + c * v[i];
  }
  return out;
}

function apart(A, B, P) {
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) & 3;
    const nx = P[2 * i + 1] - P[2 * j + 1], nz = P[2 * j] - P[2 * i];
    let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
    for (let k = 0; k < 4; k++) {
      const da = A[2 * k] * nx + A[2 * k + 1] * nz, db = B[2 * k] * nx + B[2 * k + 1] * nz;
      if (da < a0) a0 = da; if (da > a1) a1 = da;
      if (db < b0) b0 = db; if (db > b1) b1 = db;
    }
    if (a1 < b0 || b1 < a0) return true;
  }
  return false;
}

/** True if two convex quadrilaterals (8 numbers each, corners in order) overlap. */
export function overlaps(A, B) {
  return !apart(A, B, A) && !apart(A, B, B);
}
