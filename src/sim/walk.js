// A person's body and walk cycle (M3.4), without three.js so the simulator and the Node tests
// can use it. The body is a chain of rigid parts joined at hips, knees, shoulders and elbows; the
// cycle sets the joint angles, and forward kinematics gives where each part ends up (course
// link: Kinect decks, skeleton joints, forward kinematics). The mesh (pedestrian-mesh.js) turns
// the same angles into quaternions.
//
// The legs work as an inverted pendulum: the stance leg is straight, and its foot moves back
// relative to the hip at exactly the walking speed, so it stands still on the ground; the hip
// height is whatever the straight stance leg gives, which makes the body rise and fall a little
// as real walkers do. The swing leg bends its knee to clear the ground and lands where the next
// stance begins.

export const BODY = Object.freeze({
  hipHalf: 0.1,        // m, hip joint either side of the pelvis centre
  thigh: 0.45,
  shin: 0.45,
  torso: 0.58,
  shoulderY: 0.55,     // above the hips
  shoulderHalf: 0.21,
  upperArm: 0.3,
  forearm: 0.27,
  head: 0.22,
});
export const LEG = BODY.thigh + BODY.shin;

/** Step length (m, one foot to the other) for a walking speed: longer steps when faster. */
export const stepLength = (v) => 0.42 + 0.22 * v;

const KNEE = 0.95;       // rad, peak knee bend in swing
const SWING_END = 0.85;  // fraction of the swing by which the leg is forward and straight again

function smooth(u) { return u * u * (3 - 2 * u); }

/**
 * Joint angles at gait phase φ ∈ [0, 1) for step length Ls and body scale s (all lengths × s).
 * Flexion angles are positive forward. Writes into `out`:
 *   { pelvisY, hip: [L, R], knee: [L, R], shoulder: [L, R], elbow: [L, R], stance: 0 | 1 }
 */
export function gait(phase, Ls, s = 1, out = { pelvisY: 0, hip: [0, 0], knee: [0, 0], shoulder: [0, 0], elbow: [0, 0], stance: 0 }) {
  const l = LEG * s;
  const th0 = Math.asin(Math.min(0.95, Ls / 2 / l));
  for (let leg = 0; leg < 2; leg++) {
    let psi = (phase + leg * 0.5) % 1;
    if (psi < 0) psi += 1;
    if (psi < 0.5) {
      // Stance: foot from +Ls/2 to −Ls/2 in front of the hip, linearly in time.
      const x = Ls / 2 - Ls * (psi / 0.5);
      out.hip[leg] = Math.asin(x / l);
      out.knee[leg] = 0;
      out.pelvisY = l * Math.cos(out.hip[leg]);
      out.stance = leg;
    } else {
      const u = Math.min(1, (psi - 0.5) / 0.5 / SWING_END);
      out.hip[leg] = -th0 + 2 * th0 * smooth(u);
      out.knee[leg] = KNEE * Math.sin(Math.PI * u);
    }
  }
  // Arms swing against the legs: the left arm with the right leg.
  for (let arm = 0; arm < 2; arm++) {
    out.shoulder[arm] = 0.7 * out.hip[1 - arm];
    out.elbow[arm] = 0.25 + 0.35 * Math.max(0, out.shoulder[arm]);
  }
  return out;
}

/**
 * Ankle positions in the person's own frame (x forward, y up, z right; origin on the ground under
 * the pelvis) by forward kinematics through hip and knee. Returns [[x, y, z] left, [x, y, z] right].
 */
export function feet(g, s = 1) {
  const res = [];
  for (let leg = 0; leg < 2; leg++) {
    const a = g.hip[leg], b = a - g.knee[leg];
    res.push([
      BODY.thigh * s * Math.sin(a) + BODY.shin * s * Math.sin(b),
      g.pelvisY - BODY.thigh * s * Math.cos(a) - BODY.shin * s * Math.cos(b),
      (leg ? 1 : -1) * BODY.hipHalf * s,
    ]);
  }
  return res;
}

/** Gait phase advance for walking `ds` m with step length Ls: one cycle is two steps. */
export const phaseStep = (ds, Ls) => ds / (2 * Ls);
