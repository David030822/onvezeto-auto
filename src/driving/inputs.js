// The driving network's inputs (M5.2, M5.3): the top-down grid from the car's own cameras plus a
// few numbers. Everything here arrives from main.js or the recorder as arguments: the grid
// (perception/grid.js), the tracker's confirmed tracks, the car's own speed and pose, and from
// navigation the next turn and the posted limit (a sat-nav may know the map; CLAUDE.md rule 1).
// No ground truth.
import { GRID } from '../perception/grid.js';
import { CLASS } from '../perception/classes.js';

/** The numbers after the grid, in this order. Distances and speeds are scaled to about 0–1. */
export const EXTRAS = Object.freeze([
  'speed',                                // m/s / 20
  'speed limit',                          // posted limit where the car is, from the sat-nav's map, m/s / 20
  'turn left', 'turn straight', 'turn right',   // one-hot; all 0 when no junction is ahead
  'turn distance',                        // m / 100, at most 1
  'light red', 'light yellow', 'light green',   // one-hot state of the nearest head ahead
  'light distance',                       // m / 60, 1 when none
  'lead gap',                             // m / 60 to the nearest tracked car in the lane band, 1 when none
  'lead speed',                           // its speed along our heading, m/s / 20
]);
export const GRID_SIZE = GRID.size * GRID.size * GRID.channels;
export const INPUT_SIZE = GRID_SIZE + EXTRAS.length;

/** How far ahead light heads and cars count, and how wide the lane band for the lead car is. */
export const AHEAD = Object.freeze({ light: 60, lightSide: 12, lead: 60, leadHalfWidth: 1.6 });
const TURN = { left: 0, straight: 1, right: 2 };

/**
 * The nearest light head ahead (any state) from confirmed tracks.
 * @returns {{cls: number, distance: number}|null}
 */
export function lightAhead(tracks, pose, out = { cls: 0, distance: Infinity }) {
  const c = Math.cos(pose.heading), s = Math.sin(pose.heading);
  out.cls = 0; out.distance = Infinity;
  for (const tr of tracks) {
    if (tr.cls < CLASS.red) continue;
    const dx = tr.px - pose.x, dz = tr.pz - pose.z, fwd = dx * c + dz * s, side = -dx * s + dz * c;
    if (fwd < 2 || fwd > AHEAD.light || Math.abs(side) > AHEAD.lightSide) continue;
    if (fwd < out.distance) { out.distance = fwd; out.cls = tr.cls; }
  }
  return out.distance < Infinity ? out : null;
}

/**
 * The nearest tracked car ahead in a band of the car's lane: its gap (m, from our rear axle to
 * its centre) and speed along our heading.
 */
export function leadAhead(tracks, pose, out = { gap: Infinity, speed: 0 }) {
  const c = Math.cos(pose.heading), s = Math.sin(pose.heading);
  out.gap = Infinity; out.speed = 0;
  for (const tr of tracks) {
    if (tr.cls !== CLASS.car) continue;
    const dx = tr.px - pose.x, dz = tr.pz - pose.z, fwd = dx * c + dz * s, side = -dx * s + dz * c;
    if (fwd < 0 || fwd > AHEAD.lead || Math.abs(side) > AHEAD.leadHalfWidth) continue;
    if (fwd < out.gap) { out.gap = fwd; out.speed = tr.vx * c + tr.vz * s; }
  }
  return out.gap < Infinity ? out : null;
}

/**
 * Writes one input vector into `out` at `offset`.
 * @param {Float32Array} out
 * @param {Float32Array} grid  EgoGrid.data
 * @param {{speed: number, limit: number, turn: string|null, turnDistance: number, light: object|null, lead: object|null}} v
 */
export function fillInputs(out, offset, grid, v) {
  out.set(grid, offset);
  let o = offset + GRID_SIZE;
  out[o++] = v.speed / 20;
  out[o++] = v.limit / 20;
  const t = v.turn ? TURN[v.turn] : -1;
  out[o++] = t === 0 ? 1 : 0; out[o++] = t === 1 ? 1 : 0; out[o++] = t === 2 ? 1 : 0;
  out[o++] = v.turn ? Math.min(1, v.turnDistance / 100) : 1;
  const l = v.light;
  out[o++] = l && l.cls === CLASS.red ? 1 : 0;
  out[o++] = l && l.cls === CLASS.yellow ? 1 : 0;
  out[o++] = l && l.cls === CLASS.green ? 1 : 0;
  out[o++] = l ? Math.min(1, l.distance / AHEAD.light) : 1;
  out[o++] = v.lead ? Math.min(1, v.lead.gap / AHEAD.lead) : 1;
  out[o++] = v.lead ? v.lead.speed / 20 : 0;
  return out;
}
