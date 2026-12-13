// Event log (M3.5): collisions, red-light runs and near misses, each with the simulation time,
// the agents involved and where it happened; since M5.5 also the safety layer's interventions
// (written by main.js from the layer's own output, which reads no ground truth). The simulator writes it; the page shows the counts
// and the tests read it through window.__app.events. Ground truth (CLAUDE.md rule 1): scoring
// only, never an input to the AI side.

export const EVENT_TYPES = Object.freeze(['collision', 'red', 'nearMiss', 'safety']);

export class EventLog {
  /** @param {{keep?:number}} opts  only the newest `keep` events are kept; the counts are totals */
  constructor({ keep = 200 } = {}) {
    this.keep = keep;
    this.list = [];
    this.counts = { collision: 0, red: 0, nearMiss: 0, safety: 0 };
    this.listeners = [];
  }

  /**
   * @param {'collision'|'red'|'nearMiss'|'safety'} type
   * @param {number} t        simulation time, s
   * @param {string[]} agents names such as 'ego', 'car 3', 'parked 12', 'person 7'
   * @param {number} x
   * @param {number} z
   * @param {object} [extra]  e.g. { ttc } for a near miss, { cause, ttc, cap, brake } for a safety intervention
   */
  add(type, t, agents, x, z, extra) {
    const e = { type, t: Math.round(t * 1000) / 1000, agents, x: Math.round(x * 100) / 100, z: Math.round(z * 100) / 100, ...extra };
    this.counts[type]++;
    this.list.push(e);
    if (this.list.length > this.keep) this.list.shift();
    for (const f of this.listeners) f(e);
    return e;
  }

  /** Events that involve the named agent. */
  involving(name) { return this.list.filter((e) => e.agents.includes(name)); }
}
