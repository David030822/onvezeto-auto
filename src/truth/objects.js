// Ground-truth objects for perception labels and scoring (M4.3): the simulator's cars, parked
// cars, pedestrians and signal heads, as the records visibleObjects() reads, with the perception
// class each one should get. Training and scoring only (CLAUDE.md rule 1).
import { CLASS } from '../perception/classes.js';

const STATE_CLASS = { red: CLASS.red, amber: CLASS.yellow, green: CLASS.green };
const IGNORE = -1;               // labelWindow() returns it for a window centred on one: skipped

/**
 * Object records for one view.
 * @param {{cars: object[], people: object[], heads: object[], lights: object, t: number}} src
 *   cars: car records (moving and parked; x, y, z, h, r); people: pedestrian records;
 *   heads: signal heads from buildSignalMeshes(); lights: TrafficLights; t: light time (s)
 * @param {{x: number, z: number}} eye  camera position, to tell which way a head faces it
 * @returns {{cls: number, x, y, z, h, r, src: object}[]}
 */
export function sceneObjects({ cars, people, heads, lights, t }, eye) {
  const out = [];
  for (const c of cars) out.push({ cls: CLASS.car, x: c.x, y: c.y || 0, z: c.z, h: c.h, r: c.r, src: c });
  for (const p of people) out.push({ cls: CLASS.pedestrian, x: p.x, y: p.y || 0, z: p.z, h: p.h, r: p.r, src: p });
  for (const hd of heads) {
    const cls = headClass(hd, lights, t, eye);
    if (cls !== null) out.push({ cls, x: hd.x, y: hd.y, z: hd.z, h: hd.h, r: 0.3, src: hd });
  }
  return out;
}

/**
 * A head's class seen from `eye`: its state if it faces the camera (within 60°), ignored if seen
 * from the side or if it is a pedestrian signal, null (background) if seen from behind.
 */
export function headClass(hd, lights, t, eye) {
  const dx = eye.x - hd.x, dz = eye.z - hd.z, d = Math.hypot(dx, dz) || 1;
  const facing = (Math.cos(hd.face) * dx + Math.sin(hd.face) * dz) / d;
  if (facing < -0.2) return null;
  if (hd.lane === undefined || facing < 0.5) return IGNORE;
  return STATE_CLASS[lights.signalState(hd.lane, t)];
}
