// Other cars (M3.2): each one is the same car model (vehicle.js) steered along its own random
// trips by the expert's pure pursuit (expert.js), with its speed set by the Intelligent Driver
// Model instead of the expert's speed controller, so it follows the car ahead, stops for red
// lights and waits its turn at junctions.
//
// Ground truth throughout (CLAUDE.md rule 1): the traffic reads the lane graph, the light states
// and every car's exact position. The AI side will only ever see these cars through the cameras.
import { mulberry32 } from '../noise.js';
import { rngFor, SALT } from '../world/city.js';
import { pointAt } from '../world/lanes.js';
import { RoutePlanner } from './route.js';
import { Vehicle, VEHICLE, STEP, driveAccel } from './vehicle.js';
import { ExpertDriver } from './expert.js';
import { CAR, CAR_COLORS as COLORS } from './car-dims.js';
import { BIKE, BIKE_COLORS } from './bike-dims.js';
import { carCorners, overlaps } from './obb.js';

/** Intelligent Driver Model (Treiber, Hennecke and Helbing 2000), town-traffic parameters. */
export const IDM = Object.freeze({
  accel: 1.5,          // m/s², a: comfortable acceleration
  decel: 2.0,          // m/s², b: comfortable deceleration
  gap: 2.5,            // m, s0: gap kept when standing in a queue
  headway: 1.2,        // s, T: time gap kept when moving
  delta: 4,            //    acceleration exponent
});

export const TRAFFIC = Object.freeze({
  lookAhead: 80,       // m along the route searched for a leader or a stop line
  stopLineGap: 1.0,    // m left between the front bumper and a stop line when stopping there
  amberDecel: 3,       // m/s²: on amber, stop if this is enough, otherwise carry on through
  requestTime: 4,      // s: a junction slot is asked for this long before reaching the line…
  requestMin: 12,      // m: …and never later than this distance before it
  exitRoom: 8,         // m of free lane needed beyond a junction before entering it
  holdTimeout: 10,     // s: a slot not used within this time is given back
  spawnGap: 15,        // m between cars when they are placed
  leftYield: 2,        // s added to a left turner's arrival time, so oncoming cars go first
  zebraGap: 1.5,       // m left between the front bumper and a zebra with someone on it
  zebraLook: 40,       // m along the route searched for zebras
});

const FRONT = CAR.length - CAR.rearOverhang;   // rear axle to front bumper
const BACK = CAR.rearOverhang;                 // rear axle to rear bumper


/**
 * Connector conflicts per junction. Two connectors conflict if a car on one can touch a car on the
 * other: car footprints (grown by `pad`) are placed every metre along each connector and on into
 * its exit lane while the car's nose is still in the junction, and tested for overlap. The body
 * swings wider than the centre-line in a turn, so centre-line distance alone is not enough.
 * Connectors that leave the same lane are left out: car-following keeps those apart. Connectors
 * that end in the same lane always conflict. Returns, per lane id, the conflicting connector ids.
 */
export function connectorConflicts(graph, pad = 0.3) {
  const out = graph.lanes.map(() => []);
  const p = { x: 0, z: 0, heading: 0 };
  const poses = (lane) => {
    const list = [];
    for (let s = 0; s <= lane.length; s += 1) { pointAt(lane, s, p); list.push(carCorners(p.x, p.z, p.heading, new Float64Array(8), pad), [p.x, p.z]); }
    const exit = graph.lanes[lane.next[0]];
    for (let s = 1; s <= FRONT; s += 1) { pointAt(exit, s, p); list.push(carCorners(p.x, p.z, p.heading, new Float64Array(8), pad), [p.x, p.z]); }
    return list;
  };
  for (const ids of graph.byNode.values()) {
    const shapes = ids.map((id) => poses(graph.lanes[id]));
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        const a = graph.lanes[ids[i]], b = graph.lanes[ids[j]];
        if (a.prev[0] === b.prev[0]) continue;
        let hit = a.next[0] === b.next[0];
        const A = shapes[i], B = shapes[j];
        for (let m = 0; m < A.length && !hit; m += 2) {
          for (let n = 0; n < B.length; n += 2) {
            if (Math.hypot(A[m + 1][0] - B[n + 1][0], A[m + 1][1] - B[n + 1][1]) > 10) continue;
            if (overlaps(A[m], B[n])) { hit = true; break; }
          }
        }
        if (hit) { out[a.id].push(b.id); out[b.id].push(a.id); }
      }
    }
  }
  return out;
}

/** IDM acceleration towards free speed v0 with an obstacle `gap` m ahead closing at dv m/s. */
export function idmAccel(v, v0, gap, dv, p = IDM) {
  const free = 1 - Math.pow(v / Math.max(v0, 0.1), p.delta);
  if (gap === Infinity) return p.accel * free;
  if (gap <= 0.05) return -VEHICLE.brakeDecel;
  const sStar = p.gap + Math.max(0, v * p.headway + (v * dv) / (2 * Math.sqrt(p.accel * p.decel)));
  return p.accel * (free - (sStar / gap) * (sStar / gap));
}

export class Traffic {
  /**
   * @param {object} graph  lane graph
   * @param {import('./lights.js').TrafficLights} lights
   * @param {number} seed
   * @param {{count?:number, ego?:{vehicle:Vehicle, expert:ExpertDriver}, log?:EventLog}} opts  the
   *   ego car takes part as an obstacle and a junction user; it is driven elsewhere. Red-light runs
   *   (the ego car's too) go to `log` when one is given.
   */
  constructor(graph, lights, seed, { count = 30, bikes = 0, ego = null, log = null, opts = TRAFFIC } = {}) {
    this.graph = graph;
    this.log = log;                                                // events.js, for red-light runs
    this.lights = lights;
    this.o = opts;
    this.conflicts = connectorConflicts(graph);
    this.holder = new Int32Array(graph.lanes.length).fill(-1);     // connector → agent holding it
    this.occ = graph.lanes.map(() => []);                          // lane → agents on it now
    this.occLanes = [];
    this.requests = [];
    this.redRuns = 0;
    this.agents = [];
    this.objects = [];
    // The ego car is agent 0. It starts external (driven elsewhere); setEgoDriven(true) hands it
    // to the same IDM, lights, slots and zebras as everyone else (M3.6).
    this.ego = ego ? this.makeAgent(0, ego.vehicle, ego.expert, true, true) : null;
    this.egoSteerOffset = 0;          // added to the ego car's steering while the traffic drives it (M5.2)
    if (ego) this.agents.push(this.ego);
    this.zebras = graph.lanes.map(() => null);                    // lane → [{s0, s1, ci}] (setPeople)
    this.busy = new Uint8Array(0);                                 // crossing → someone on it
    this.people = null;
    this.spawn(count, seed, ego);
    this.spawnBikes(bikes, seed);
  }

  makeAgent(id, vehicle, expert, external = false, ego = false) {
    const record = { cls: 'car', id, x: vehicle.x, y: 0, z: vehicle.z, h: CAR.height, r: CAR.length / 2, rot: 0,
      heading: vehicle.heading, speed: 0, length: CAR.length, width: CAR.width, color: 0 };
    return { id, vehicle, expert, external, ego, laneIdx: 0, routeRef: expert.route, lane: -1, laneS: 0,
      hold: -1, heldFor: 0, acc: 0, stopped: 0, maxStopped: 0, minGap: Infinity, spin: 0, front: 0, record,
      stopAt: Infinity, zebraAt: Infinity, redRuns: 0, redHeld: false, waitRed: false, stoppedFree: 0, maxStoppedFree: 0,
      controls: { steer: 0, throttle: 0, brake: 0 } };
  }

  spawn(count, seed, ego) {
    const rand = rngFor(seed, SALT.traffic);
    const roads = this.graph.lanes.filter((l) => l.kind === 'road' && l.length > 40);
    const placed = [];                             // [lane, s] of everything already on the road
    if (ego) placed.push([ego.expert.route.lanes[0], ego.expert.s]);
    const p = { x: 0, z: 0, heading: 0 };
    for (let tries = 0; this.agents.length - (ego ? 1 : 0) < count && tries < count * 50; tries++) {
      const lane = roads[Math.floor(rand() * roads.length)];
      const s = 8 + rand() * (lane.length - 26);   // clear of the junctions at both ends
      if (placed.some(([l, ps]) => l === lane.id && Math.abs(ps - s) < this.o.spawnGap)) continue;
      placed.push([lane.id, s]);
      pointAt(lane, s, p);
      const vehicle = new Vehicle({ x: p.x, z: p.z, heading: p.heading });
      const id = this.agents.length;
      const own = mulberry32(Math.floor(rand() * 2 ** 32));
      const planner = new RoutePlanner(this.graph, seed, { rand: own });
      // Drivers differ a little: free speed 85–100% of each posted limit.
      const expert = new ExpertDriver(this.graph, planner, { limitScale: 0.85 + 0.15 * own() });
      expert.start(planner.next(lane.id, s));
      const a = this.makeAgent(id, vehicle, expert);
      a.record.color = COLORS[Math.floor(own() * COLORS.length)];
      this.agents.push(a);
    }
    this.objects = this.agents.filter((a) => !a.ego).map((a) => a.record);
  }

  /**
   * Cyclists (M7.3, #126): agents like the cars, in the same lanes, slots, lights and zebras, but
   * at BIKE.speed whatever the limit; the cars behind follow them. Their own random stream, so the
   * cars of a seed stay where they were.
   */
  spawnBikes(count, seed) {
    this.bikes = [];
    if (!count) return;
    const rand = rngFor(seed, SALT.traffic + 100);
    const roads = this.graph.lanes.filter((l) => l.kind === 'road' && l.length > 40);
    const p = { x: 0, z: 0, heading: 0 };
    for (let tries = 0, n = 0; n < count && tries < count * 50; tries++) {
      const lane = roads[Math.floor(rand() * roads.length)];
      const s = 8 + rand() * (lane.length - 26);
      if (this.agents.some((a) => a.lane === lane.id && Math.abs(a.laneS - s) < this.o.spawnGap)
        || this.agents.some((a) => a.expert.route.lanes[0] === lane.id && Math.abs(a.expert.s - s) < this.o.spawnGap)) continue;
      pointAt(lane, s, p);
      const vehicle = new Vehicle({ x: p.x, z: p.z, heading: p.heading });
      const own = mulberry32(Math.floor(rand() * 2 ** 32));
      const planner = new RoutePlanner(this.graph, seed, { rand: own });
      const expert = new ExpertDriver(this.graph, planner, { limit: BIKE.speed * (0.85 + 0.15 * own()) });
      expert.start(planner.next(lane.id, s));
      const a = this.makeAgent(this.agents.length, vehicle, expert);
      a.bike = true;
      a.crank = own() * Math.PI * 2;
      Object.assign(a.record, { cls: 'bike', h: BIKE.height, r: BIKE.length / 2, length: BIKE.length, width: BIKE.width, color: BIKE_COLORS[Math.floor(own() * BIKE_COLORS.length)] });
      this.locate(a);
      this.agents.push(a);
      n++;
    }
    this.objects = this.agents.filter((a) => !a.ego).map((a) => a.record);
    this.bikes = this.agents.filter((a) => a.bike);
  }

  /** Brings an agent's lane, distance along it and front-bumper route distance up to date. */
  locate(a) {
    const r = a.expert.route;
    if (r !== a.routeRef) {
      // A joined route keeps its prefix, so the lane index stays valid; a new route starts over.
      if (!(r.lanes.length >= a.routeRef.lanes.length && r.lanes[0] === a.routeRef.lanes[0] && r.startS === a.routeRef.startS)) { a.laneIdx = 0; a.front = 0; }
      a.routeRef = r;
    }
    const s = a.expert.s;
    while (a.laneIdx + 1 < r.lanes.length && r.offsets[a.laneIdx + 1] <= s) a.laneIdx++;
    a.lane = r.lanes[a.laneIdx];
    a.laneS = s - r.offsets[a.laneIdx];
  }

  /** Lane occupancy for this step. A car that has just turned off a lane still blocks its end. */
  fillOccupancy() {
    for (const id of this.occLanes) this.occ[id].length = 0;
    this.occLanes.length = 0;
    const add = (lane, a, s) => {
      if (!this.occ[lane].length) this.occLanes.push(lane);
      this.occ[lane].push(a, s);
    };
    for (const a of this.agents) {
      add(a.lane, a, a.laneS);
      if (a.laneS < FRONT + BACK && a.laneIdx > 0) {
        const prev = a.routeRef.lanes[a.laneIdx - 1];
        add(prev, a, this.graph.lanes[prev].length + a.laneS);
      }
    }
  }

  /**
   * The nearest car ahead on a's route within lookAhead: { gap (bumper to bumper), speed }.
   * Written into `out` to keep the step free of allocation.
   */
  leader(a, out) {
    out.gap = Infinity; out.speed = 0; out.agent = null;
    const r = a.routeRef;
    for (let k = a.laneIdx; k < r.lanes.length; k++) {
      const base = r.offsets[k] - a.expert.s;       // my rear axle to this lane's start
      if (base > this.o.lookAhead) break;
      const list = this.occ[r.lanes[k]];
      for (let i = 0; i < list.length; i += 2) {
        const b = list[i];
        if (b === a) continue;
        const d = base + list[i + 1];               // my rear axle to its rear axle
        if (d <= 0) continue;
        const gap = d - BACK - FRONT;
        if (gap < out.gap) { out.gap = gap; out.speed = b.vehicle.speed; out.agent = b; }
      }
      if (out.gap !== Infinity) break;
    }
    return out;
  }

  /** The next junction on a's route: index of its connector, or -1. */
  nextJunction(a) {
    const r = a.routeRef;
    for (let k = a.laneIdx; k < r.lanes.length; k++) {
      if (this.graph.lanes[r.lanes[k]].kind === 'connector') return k;
      if (r.offsets[k] - a.expert.s > this.o.lookAhead) break;
    }
    return -1;
  }

  canEnter(a, conn) {
    for (const c of this.conflicts[conn]) {
      const h = this.holder[c];
      if (h >= 0 && h !== a.id) return false;
    }
    const h = this.holder[conn];
    if (h >= 0 && h !== a.id) {
      // The same connector held by the car ahead is fine: that is plain following.
      if (this.agents[h].lane !== conn) return false;
    }
    // Keep the junction clear: room on the far side for the whole car.
    const exit = this.graph.lanes[conn].next[0];
    const list = this.occ[exit];
    for (let i = 0; i < list.length; i += 2) if (list[i] !== a && list[i + 1] - BACK < this.o.exitRoom) return false;
    // …and nobody on the zebra just beyond it, or the car would stop inside the junction.
    const zs = this.zebras[exit];
    if (zs) for (const z of zs) if (z.s0 < this.o.exitRoom && this.busy[z.ci]) return false;
    return true;
  }

  /** Lets the traffic drive the ego car (the expert's mode), or hands it back (manual driving). */
  /**
   * Breaks a car down where it is (M6.1, the guardian's tests): it brakes to a stop and stays,
   * and the cars behind it queue as behind any stopped car. `on` false lets it drive again.
   */
  breakDown(id, on = true) {
    const a = this.agents[id];
    if (!a || a.ego) return null;
    a.broken = on;
    return a;
  }

  setEgoDriven(on) {
    if (!this.ego) return;
    this.ego.external = !on;
    this.ego.front = 0;
  }

  /**
   * Pedestrians for the cars to yield to (M3.6). Each zebra is found on the road lanes that run
   * through it; a car stops before a zebra while anyone is on it, and does not enter a junction
   * whose exit zebra is in use.
   * @param {import('./pedestrians.js').Pedestrians} people
   */
  setPeople(people) {
    this.people = people;
    const list = [], index = new Map();
    this.edgeCrossing = new Int32Array(people.net.edges.length).fill(-1);
    people.net.edges.forEach((E, i) => {
      if (!E.crossing) return;
      if (!index.has(E.crossing)) { index.set(E.crossing, list.length); list.push(E.crossing); }
      this.edgeCrossing[i] = index.get(E.crossing);
    });
    this.crossings = list;
    this.busy = new Uint8Array(list.length);
    this.zebras = this.graph.lanes.map(() => null);
    for (const lane of this.graph.lanes) {
      if (lane.kind !== 'road') continue;
      const [x0, z0] = lane.points[0], h = lane.heading0, c = Math.cos(h), sn = Math.sin(h);
      list.forEach((cr, ci) => {
        // The lane must run across the zebra: along z for a zebra walked along x, and vice versa.
        if (cr.axis === 'x' ? Math.abs(c) > 0.1 : Math.abs(sn) > 0.1) return;
        const dx = cr.x - x0, dz = cr.z - z0, along = dx * c + dz * sn, across = -dx * sn + dz * c;
        if (Math.abs(across) > cr.length / 2 || along < -cr.width || along > lane.length + cr.width) return;
        (this.zebras[lane.id] || (this.zebras[lane.id] = [])).push({ s0: along - cr.width / 2, s1: along + cr.width / 2, ci });
      });
    }
    for (const zs of this.zebras) if (zs) zs.sort((p, q) => p.s0 - q.s0);   // nearest first
  }

  /** Marks the zebras that have someone on them this step. */
  fillZebras() {
    if (!this.people) return;
    this.busy.fill(0);
    for (const p of this.people.people) if (p.crossing) this.busy[this.edgeCrossing[p.edge]] = 1;
  }

  /** Route distance from a's front bumper to the nearest zebra ahead with someone on it, or Infinity. */
  zebraAhead(a) {
    if (!this.people) return Infinity;
    const r = a.routeRef, front = a.expert.s + FRONT;
    for (let k = a.laneIdx; k < r.lanes.length; k++) {
      if (r.offsets[k] - front > this.o.zebraLook) break;
      const zs = this.zebras[r.lanes[k]];
      if (!zs) continue;
      for (const z of zs) {
        const to = r.offsets[k] + z.s0 - front;
        if (to < 0) continue;                       // already on it: carry on across
        if (this.busy[z.ci]) return to;
      }
    }
    return Infinity;
  }

  release(a) {
    if (a.hold >= 0 && this.holder[a.hold] === a.id) this.holder[a.hold] = -1;
    a.hold = -1; a.heldFor = 0;
  }

  /**
   * One fixed step for every car at simulation time t (the time after the step). The ego car is
   * only located and registered here; its controls come from elsewhere.
   */
  step(t, dt = STEP) {
    const o = this.o, lead = this._lead || (this._lead = { gap: 0, speed: 0 });
    this.fillZebras();
    for (const a of this.agents) {
      this.locate(a);
      if (a.ego) {
        const rec = a.record, car = a.vehicle;
        rec.x = car.x; rec.z = car.z; rec.heading = car.heading; rec.rot = -car.heading; rec.speed = car.speed;
      }
      if (a.external) {
        // The ego car moved before this step: check the stop lines its front bumper passed.
        const front = a.expert.s + FRONT;
        if (a.front > 0 && front > a.front) this.checkLine(a, a.front, front, t);
        a.front = front;
      }
    }
    this.fillOccupancy();

    // Junction slots. A car keeps its slot until its rear axle has left the connector.
    for (const a of this.agents) {
      if (a.hold >= 0) {
        const inside = a.lane === a.hold;
        const passed = a.routeRef.lanes.indexOf(a.hold, a.laneIdx) < 0 && !inside;
        a.heldFor += dt;
        if (passed || (!inside && a.heldFor > o.holdTimeout)) this.release(a);
        else this.holder[a.hold] = a.id;
      }
    }

    // Requests for slots, granted in order of arrival time so the first to arrive goes first.
    const req = this.requests;
    req.length = 0;
    for (const a of this.agents) {
      a.stopAt = Infinity; a.redHeld = false;
      const k = this.nextJunction(a);
      if (k < 0) continue;
      const conn = a.routeRef.lanes[k];
      if (a.lane === conn) continue;               // already inside
      const approach = this.graph.lanes[a.routeRef.lanes[k - 1]];
      const lineS = a.routeRef.offsets[k - 1] + (approach.stopS ?? approach.length - 0.5);
      const toLine = lineS - (a.expert.s + FRONT);
      const v = a.vehicle.speed;
      // The light first: red, or amber with room to stop, means stop at the line.
      const light = this.lights ? this.lights.signalState(approach.id, t) : null;
      // A car whose front is already over the line carries on.
      if (toLine > 0 && (light === 'red' || (light === 'amber' && toLine > (v * v) / (2 * o.amberDecel)))) {
        a.stopAt = toLine; a.redHeld = true;
        if (a.hold === conn) this.release(a);
        continue;
      }
      if (a.hold === conn) continue;
      if (toLine > Math.max(o.requestMin, v * o.requestTime)) continue;
      a.stopAt = toLine;                            // until a slot is granted
      a.eta = Math.max(0, toLine) / Math.max(v, 0.5);
      if (this.graph.lanes[conn].turn === 'left') a.eta += o.leftYield;     // oncoming traffic first
      a.want = conn;
      req.push(a);
    }
    req.sort((p, q) => p.eta - q.eta || p.id - q.id);
    for (const a of req) {
      if (a.external || !this.canEnter(a, a.want)) {
        // The ego car is never stopped by this; it only takes its slot when it is free (M3.6
        // makes it wait like the others).
        if (a.external && this.canEnter(a, a.want)) { a.hold = a.want; a.heldFor = 0; this.holder[a.want] = a.id; a.stopAt = Infinity; }
        continue;
      }
      if (a.hold >= 0) this.release(a);
      a.hold = a.want; a.heldFor = 0;
      this.holder[a.want] = a.id;
      a.stopAt = Infinity;
    }

    // Drive: steering from pure pursuit, acceleration from the IDM against the car ahead and the
    // stop line, whichever asks for less.
    for (const a of this.agents) {
      // An ego car driven elsewhere (by the driving network, M5.4) still gets the acceleration the
      // expert would choose here, as the label of what it should have done; it is not driven.
      if (a.external) { if (a.ego && a.expert.route) a.acc = this.accel(a, lead); continue; }
      const car = a.vehicle, ex = a.expert;
      ex.update(car, dt);                           // pure pursuit and the speed profile
      const v = car.speed;
      const acc = this.accel(a, lead);
      if (lead.gap < a.minGap) a.minGap = lead.gap;
      const c = a.controls;
      c.steer = ex.controls.steer;
      // Demonstrations (M5.2): the recorder pushes the ego car off its line with a steering offset;
      // the expert's own steering stays the label. acc is kept as the target-speed label's source.
      if (a.ego) { c.steer = Math.max(-1, Math.min(1, c.steer + this.egoSteerOffset)); a.acc = acc; }
      if (acc >= 0) {
        const resist = v > 0 ? VEHICLE.rolling + VEHICLE.air * v * v : 0;
        c.throttle = Math.min(1, (acc + resist) / driveAccel(v)); c.brake = 0;
      } else { c.throttle = 0; c.brake = Math.min(1, -acc / VEHICLE.brakeDecel); }
      if (a.broken) { c.throttle = 0; c.brake = 1; }   // broken down where it stands (breakDown)
      const frontBefore = ex.s + FRONT;
      const before = car.distance;
      car.step(c, dt);
      a.spin += (car.distance - before) / CAR.wheelRadius;
      // Red-light check on the line this car is approaching: its front bumper crossing on red.
      this.checkLine(a, frontBefore, frontBefore + (car.distance - before), t);
      a.front = ex.s + FRONT;
      a.stopped = car.speed < 0.1 ? a.stopped + dt : 0;
      if (a.stopped > a.maxStopped) a.maxStopped = a.stopped;
      // Gridlock watch (M3.7): time stood still for any reason but a red light, its own or that of
      // the queue it stands in (the queue's state reaches one car further back each step).
      const l = lead.agent;
      a.waitRed = a.redHeld || (l !== null && lead.gap < 10 && l.vehicle.speed < 0.1 && l.waitRed);
      a.stoppedFree = car.speed < 0.1 && !a.waitRed ? a.stoppedFree + dt : 0;
      if (a.stoppedFree > a.maxStoppedFree) a.maxStoppedFree = a.stoppedFree;
      const rec = a.record;
      rec.x = car.x; rec.z = car.z; rec.heading = car.heading; rec.rot = -car.heading; rec.speed = car.speed;
      if (a.bike) {
        // A cyclist's record is the middle of the bicycle; the crank turns with the distance ridden.
        rec.x += BIKE.centre * Math.cos(car.heading); rec.z += BIKE.centre * Math.sin(car.heading);
        a.crank += (car.distance - before) * BIKE.cadence * 2 * Math.PI;
      }
    }
  }

  /**
   * The IDM acceleration for agent a against the car ahead, its stop line and zebras, whichever
   * asks for less. Uses the expert's latest update (its target speed); fills `lead`.
   */
  accel(a, lead) {
    const o = this.o, v = a.vehicle.speed, v0 = a.expert.targetSpeed;
    this.leader(a, lead);
    let acc = idmAccel(v, v0, lead.gap, v - lead.speed);
    if (a.stopAt !== Infinity) acc = Math.min(acc, idmAccel(v, v0, a.stopAt - o.stopLineGap + IDM.gap, v));
    // The ego car's picked destination (M6.9): stop with the rear axle on it, as at a stop line.
    if (a.ego && a.expert.final) acc = Math.min(acc, idmAccel(v, v0, a.expert.toGo + IDM.gap, v));
    a.zebraAt = this.zebraAhead(a);
    if (a.zebraAt !== Infinity) acc = Math.min(acc, idmAccel(v, v0, a.zebraAt - o.zebraGap + IDM.gap, v));
    return acc;
  }

  checkLine(a, s0, s1, t) {
    if (!this.lights) return;
    const r = a.routeRef;
    for (let k = a.laneIdx; k < r.lanes.length && r.offsets[k] < s1 + 1; k++) {
      const lane = this.graph.lanes[r.lanes[k]];
      if (lane.stopS === null || lane.kind !== 'road') continue;
      const line = r.offsets[k] + lane.stopS;
      if (s0 < line && s1 >= line && this.lights.signalState(lane.id, t) === 'red') {
        if (a.ego) a.redRuns++; else this.redRuns++;
        if (this.log) {
          const car = a.vehicle;
          const x = car.x + FRONT * Math.cos(car.heading), z = car.z + FRONT * Math.sin(car.heading);
          this.log.add('red', t, [a.ego ? 'ego' : `car ${a.id}`], x, z, { lane: lane.id });
        }
      }
    }
  }

  /** Summary for the page and the tests. */
  stats() {
    let moving = 0, maxStopped = 0, maxStoppedFree = 0, minGap = Infinity, distance = 0;
    let cars = 0;
    for (const a of this.agents) {
      if (a.ego) continue;
      if (!a.bike) cars++;
      if (a.vehicle.speed > 0.1) moving++;
      maxStopped = Math.max(maxStopped, a.maxStopped);
      maxStoppedFree = Math.max(maxStoppedFree, a.maxStoppedFree);
      minGap = Math.min(minGap, a.minGap);
      distance += a.vehicle.distance;
    }
    return { cars, bikes: this.bikes.length, moving, redRuns: this.redRuns, maxStopped, maxStoppedFree, minGap, distance };
  }
}
