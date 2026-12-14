// Shadow mode (M6.5, #108): while a person drives, the driving network gets the same inputs as
// when it drives (the grid, tracks, speed, the posted limit; no next turn, as a person driving by
// hand has no planned route) and its answer is compared with what the person does, never used.
// Steering is compared at the wheels (the network's steering against the wheel angle now), speed
// as the network's target against the car's speed. A large gap in either is a disagreement: the
// moments to look at, where the person or the network would have been wrong.
// Plain numbers in, no ground truth (CLAUDE.md rule 1).
export const SHADOW = Object.freeze({
  steer: 0.3,            // steering difference (fraction of full lock) counted as a disagreement
  speed: 4,              // m/s of difference counted as a disagreement
  maxSteerDeg: 35,       // full lock in degrees at the wheels (vehicle.js), for the text
});

export class Shadow {
  constructor(o = SHADOW) {
    this.o = o;
    this.reset();
  }

  reset() {
    this.samples = 0; this.steerSum = 0; this.speedSum = 0; this.disagreements = 0;
    this.last = { netSteer: 0, netSpeed: 0, steer: 0, speed: 0, disagree: false };
  }

  /**
   * One answer of the network against the person's controls at that moment.
   * @param {{steer: number, speed: number}} action  the network's steering (−1…1) and target speed (m/s)
   * @param {number} steer  the wheels' angle now as a fraction of full lock
   * @param {number} speed  the car's speed, m/s
   * @returns {boolean} whether the two disagree strongly
   */
  add(action, steer, speed) {
    const ds = Math.abs(action.steer - steer), dv = Math.abs(action.speed - speed);
    const disagree = ds > this.o.steer || dv > this.o.speed;
    this.samples++; this.steerSum += ds; this.speedSum += dv;
    if (disagree) this.disagreements++;
    const l = this.last;
    l.netSteer = action.steer; l.netSpeed = action.speed; l.steer = steer; l.speed = speed; l.disagree = disagree;
    return disagree;
  }

  stats() {
    const n = Math.max(1, this.samples);
    return { samples: this.samples, steerMae: +(this.steerSum / n).toFixed(3), speedMae: +(this.speedSum / n).toFixed(2),
      disagreements: this.disagreements, last: { ...this.last } };
  }
}

const turn = (f, o) => {
  const deg = Math.round(Math.abs(f) * o.maxSteerDeg);
  return deg === 0 ? 'egyenesen' : `${deg}° ${f > 0 ? 'jobbra' : 'balra'}`;
};

/** The AI panel's line, e.g. "Az MI ezt tenné: 4° jobbra, 32 km/h · te: 2° balra, 45 km/h". */
export function shadowText(last, o = SHADOW) {
  return `Az MI ezt tenné: ${turn(last.netSteer, o)}, ${Math.round(last.netSpeed * 3.6)} km/h · te: ${turn(last.steer, o)}, ${Math.round(last.speed * 3.6)} km/h${last.disagree ? ' · eltérés' : ''}`;
}
