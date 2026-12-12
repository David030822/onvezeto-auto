// Traffic lights (M3.1): a fixed-cycle phase controller for every signalised junction.
//
// Ground truth (CLAUDE.md rule 1): the expert driver, the other cars, the pedestrians, the labels
// and the scoring read these states; perception, the driving network and the safety layer never
// do. The car has to see the lamps in its camera images (M4) like a person would.
//
// Two signal groups per junction: 'ns' for traffic travelling north or south, 'ew' for east or
// west. Each group gets green, then amber, then an all-red clearance before the other group's
// green, so two crossing streams are never released together:
//
//   t: 0 ───── G ── G+A ─ G+A+R ───── 2G+A+R ── 2G+2A+R ─ 2G+2A+2R = cycle
//   ns: green   amber  red     red         red        red
//   ew: red     red    red     green       amber      red
//
// Left turns go on the same green and yield to oncoming traffic (permissive, no arrow), as on
// most small European junctions; the drivers handle the yielding (M3.2, M3.6).
import { rngFor, SALT } from '../world/city.js';

export const TIMING = Object.freeze({
  green: 20,          // s
  amber: 3,           // s; at 40 km/h a car 3 s from the line can stop at 3.7 m/s² or clear it
  allRed: 2,          // s, so a car that entered on amber clears the junction box
  walkEnd: 6,         // s before the parallel green ends that the pedestrian walk light goes red
});
export const CYCLE = 2 * (TIMING.green + TIMING.amber + TIMING.allRed);

const GROUP_OF_ARM = { n: 'ns', s: 'ns', e: 'ew', w: 'ew' };

export class TrafficLights {
  /**
   * @param {object} city  generateCity() result; every node with signal = true gets a controller
   * @param {{lanes: object[]}} graph  the lane graph, to map lanes to their junction and group
   */
  constructor(city, graph) {
    const rand = rngFor(city.seed, SALT.lights);
    // Each junction starts at a seeded point of its cycle, so the city does not switch in step.
    this.offset = new Map();
    for (const id of city.intersections) {
      const nd = city.nodes[id];
      if (nd.signal) this.offset.set(nd.id, rand() * CYCLE);
    }
    this.nodes = [...this.offset.keys()];
    // Signalised road lanes: the ones that end at a stop line of a signalised junction.
    this.laneNode = new Int32Array(graph.lanes.length).fill(-1);
    this.laneGroup = [];
    for (const lane of graph.lanes) {
      if (lane.kind === 'road' && lane.signal && lane.stopS !== null && this.offset.has(lane.to)) {
        this.laneNode[lane.id] = lane.to;
        this.laneGroup[lane.id] = GROUP_OF_ARM[lane.arm];
      }
    }
  }

  /** Time into the junction's cycle at simulation time t (s). */
  phase(nodeId, t) {
    const p = (t + this.offset.get(nodeId)) % CYCLE;
    return p < 0 ? p + CYCLE : p;
  }

  /** 'green' | 'amber' | 'red' for a signal group ('ns' or 'ew') of a junction at time t. */
  state(nodeId, group, t) {
    const T = TIMING, half = CYCLE / 2;
    let p = this.phase(nodeId, t);
    if (group === 'ew') p = (p + half) % CYCLE;            // the second half of the cycle
    if (p < T.green) return 'green';
    if (p < T.green + T.amber) return 'amber';
    return 'red';
  }

  /** The light a road lane faces at its stop line, or null if it has none. */
  signalState(laneId, t) {
    const node = this.laneNode[laneId];
    return node < 0 ? null : this.state(node, this.laneGroup[laneId], t);
  }

  /**
   * Pedestrian light of a zebra at a signalised junction: 'walk' or 'wait'. People walk parallel
   * to one traffic group (a crossing with axis 'z' runs north–south, beside 'ns' traffic) and
   * may start while that group has green, until walkEnd seconds before it ends, so they are
   * across before the cars of the other group get their green. Simplification: turning cars
   * still cross their path on that green and must give way to them (drivers' job, M3.6).
   */
  crossingState(crossing, t) {
    if (!crossing.signal || !this.offset.has(crossing.node)) return null;
    const group = crossing.axis === 'z' ? 'ns' : 'ew';
    let p = this.phase(crossing.node, t);
    if (group === 'ew') p = (p + CYCLE / 2) % CYCLE;
    return p < TIMING.green - TIMING.walkEnd ? 'walk' : 'wait';
  }

  /**
   * Seconds until the traffic across a signalised zebra gets green: a pedestrian who starts now
   * must be over by then.
   */
  crossingClearTime(crossing, t) {
    const group = crossing.axis === 'z' ? 'ns' : 'ew';
    let p = this.phase(crossing.node, t);
    if (group === 'ew') p = (p + CYCLE / 2) % CYCLE;
    return CYCLE / 2 - p;                                   // the other group's green starts at half a cycle
  }
}
