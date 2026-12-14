// Expert driver (M2.5): follows the planned route with pure pursuit and a speed profile for the
// curves. It reads the lane graph and the route, which is ground truth on purpose: it drives the
// other cars (M3) and produces the training labels for the driving network (M5). It is never
// imported by perception/, driving/ or safety/ (the boundary test checks this).
//
// Its output is the same controls a person or the network gives the car (vehicle.js), through
// the same SpeedController, so the expert and the network drive the same car model.
import { SpeedController, VEHICLE, STEP } from './vehicle.js';
import { routePoint, projectOnRoute, joinRoutes } from './route.js';
import { SPEED_LIMIT } from '../world/lanes.js';

export const EXPERT = Object.freeze({
  lookMin: 4,                // m, pure-pursuit look-ahead at walking pace…
  lookMax: 12,               // m, …and its cap at speed
  lookTime: 0.7,             // s: look-ahead = speed × lookTime, clamped to the two above
  lateralAccel: 2,           // m/s² in curves
  brakeAccel: 2,             // m/s², comfortable braking before a curve
  speedMargin: 0.3,          // m/s under the limit, so the speed controller's small overshoot stays legal
  previewTime: 0.6,          // s: the speed target is read this far ahead, to cover the controller's lag
  profileStep: 1,            // m between speed-profile samples
  extendBefore: 150,         // m: the next trip is planned and joined on this far before the end
});

export class ExpertDriver {
  /**
   * @param {object} graph  lane graph (lanes.js)
   * @param {import('./route.js').RoutePlanner} planner  gives the next trip when one ends
   */
  /**
   * `limitScale` is the share of each lane's posted limit this driver aims for (the other cars
   * differ a little); `limit` an extra cap over the whole route, m/s.
   */
  constructor(graph, planner, { params = VEHICLE, opts = EXPERT, limit = SPEED_LIMIT, limitScale = 1 } = {}) {
    this.graph = graph;
    this.planner = planner;
    this.p = params;
    this.o = opts;
    this.limit = limit;
    this.limitScale = limitScale;
    this.pid = new SpeedController({ params });
    this.controls = { steer: 0, throttle: 0, brake: 0 };
    this.route = null;
    this.s = 0;                       // route distance of the rear axle
    this.lateral = 0;                 // m, signed distance of the rear axle from the route
    this.targetSpeed = 0;             // m/s, the label the driving network learns (M5)
    this.steerAngle = 0;              // rad at the wheels, the other label
    this.trips = 0;
    this.tripEnds = [];               // route distances where a finished trip handed over to the next
    this.final = false;               // a destination the person picked on the map (M6.9): no next trip, the car stops there
    this.proj = { s: 0, lateral: 0 };
    this.look = { x: 0, z: 0, heading: 0 };
  }

  /**
   * Starts on a route; the car should stand on its start point. `final`: the route ends at a
   * destination the person picked (M6.9): no next trip is joined on, and the speed profile comes
   * down to standing at its end.
   */
  start(route, { final = false } = {}) {
    this.route = route;
    this.final = final;
    this.s = route.startS;
    this.trips = 1;
    this.tripEnds.length = 0;
    this.pid.reset();
    this.buildProfile();
  }

  /**
   * Speed profile: at each metre along the route, the speed at which the lateral acceleration in
   * the curve is lateralAccel (v = √(a / κ)), capped by the posted limit of the lane there (#65);
   * then a backward pass so the car can slow down for each curve, and for a lower limit ahead, at
   * brakeAccel: v_i ≤ √(v_{i+1}² + 2 a Δs). So the car is down to a new limit by its sign.
   */
  buildProfile() {
    const r = this.route, o = this.o, step = o.profileStep;
    const n = Math.floor(r.cum[r.cum.length - 1] / step) + 1;
    const v = new Float64Array(n);
    const lanes = this.graph.lanes;
    const a = { x: 0, z: 0, heading: 0 }, b = { x: 0, z: 0, heading: 0 };
    let li = 0;                                  // lane of the route at this sample
    for (let i = 0; i < n; i++) {
      while (li + 1 < r.lanes.length && r.offsets[li + 1] <= i * step) li++;
      const cap = Math.min(this.limit, lanes[r.lanes[li]].speed * this.limitScale) - o.speedMargin;
      // Curvature from the heading change over ±2 m, which spans a few polyline pieces of a turn.
      routePoint(r, i * step - 2, a);
      routePoint(r, i * step + 2, b);
      let dh = b.heading - a.heading;
      if (dh > Math.PI) dh -= 2 * Math.PI; else if (dh < -Math.PI) dh += 2 * Math.PI;
      const k = Math.abs(dh) / 4;
      v[i] = k > 1e-6 ? Math.min(cap, Math.sqrt(o.lateralAccel / k)) : cap;
    }
    // A destination (M6.9): standing at the route's end, braking for it as for a curve.
    if (this.final) for (let i = 0; i < n; i++) if (i * step >= r.endS) v[i] = 0;
    for (let i = n - 2; i >= 0; i--) v[i] = Math.min(v[i], Math.sqrt(v[i + 1] * v[i + 1] + 2 * o.brakeAccel * step));
    this.profile = v;
  }

  speedAt(s) {
    const v = this.profile, i = Math.max(0, Math.min(v.length - 1, Math.floor(s / this.o.profileStep)));
    return v[i];
  }

  /** Metres left to a picked destination (M6.9), Infinity on endless trips. */
  get toGo() { return this.final ? Math.max(0, this.route.endS - this.s) : Infinity; }

  /** Controls for the car's current state ({ x, z, heading, speed }). */
  update(car, dt = STEP) {
    const o = this.o, r = this.route;

    // Where the car is along the route. Join the next trip on well before the end, so the speed
    // profile always sees the next curve and the car never has to stop at a destination.
    projectOnRoute(r, car.x, car.z, this.s, this.proj);
    this.s = this.proj.s;
    this.lateral = this.proj.lateral;
    if (!this.final && r.endS - this.s < o.extendBefore) {
      const next = this.planner.next(r.to.lane, r.to.s);
      this.tripEnds.push(r.endS);
      this.route = joinRoutes(this.graph, r, next);
      this.trips++;
      this.buildProfile();
    }

    // Pure pursuit (Coulter 1992): aim at the point `look` m further along the route and steer
    // on the circle through the rear axle and that point: κ = 2 sin α / L_d. The look-ahead
    // grows with speed, which damps the steering on straights and keeps it tight in turns.
    const Ld = Math.max(o.lookMin, Math.min(o.lookMax, car.speed * o.lookTime));
    routePoint(this.route, this.s + Ld, this.look);
    const dx = this.look.x - car.x, dz = this.look.z - car.z;
    const dist = Math.hypot(dx, dz) || 1e-6;
    let alpha = Math.atan2(dz, dx) - car.heading;
    if (alpha > Math.PI) alpha -= 2 * Math.PI; else if (alpha < -Math.PI) alpha += 2 * Math.PI;
    const kappa = (2 * Math.sin(alpha)) / dist;
    this.steerAngle = Math.atan(kappa * this.p.wheelbase);
    this.controls.steer = Math.max(-1, Math.min(1, this.steerAngle / this.p.maxSteer));

    // Speed: the profile a little ahead, through the same PID as everyone else.
    this.targetSpeed = this.speedAt(this.s + car.speed * o.previewTime);
    this.pid.update(this.targetSpeed, car.speed, dt, this.controls);
    return this.controls;
  }
}
