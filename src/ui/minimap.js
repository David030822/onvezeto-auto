// Minimap: the city drawn once per seed onto an offscreen canvas, then each frame the camera's
// position and view cone on top. marker() and the drawing pattern are from the drone
// (reference/felderito-dron/src/main.js, 396–437). Map orientation: x to the right, z down, so the
// map looks like the 3D view from above with north up.
//
// The minimap shows the city's layout, which is ground truth; it is for the person watching, and
// nothing on the AI side reads it.

/** Small map symbol: 'triangle', 'circle' or 'square', filled or outlined. */
export function marker(ctx, shape, x, y, r, fill) {
  ctx.beginPath();
  if (shape === 'triangle') { ctx.moveTo(x, y - r); ctx.lineTo(x + r, y + r * 0.8); ctx.lineTo(x - r, y + r * 0.8); ctx.closePath(); }
  else if (shape === 'circle') ctx.arc(x, y, r * 0.8, 0, Math.PI * 2);
  else ctx.rect(x - r * 0.8, y - r * 0.8, r * 1.6, r * 1.6);
  if (fill) { ctx.fillStyle = fill; ctx.fill(); ctx.strokeStyle = 'rgba(6, 18, 22, 0.9)'; ctx.lineWidth = 1; ctx.stroke(); }
  else { ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)'; ctx.lineWidth = 1; ctx.stroke(); }
}

export class Minimap {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.base = document.createElement('canvas');
    this.base.width = canvas.width; this.base.height = canvas.height;
    this.view = { minX: -400, minZ: -400, size: 800 };
    this.route = null;
    this.lights = null;
  }

  /** Draws the static map for a city world (roads, blocks, parks, buildings, signals). */
  setWorld(world) {
    const { city } = world;
    const n = this.base.width, ctx = this.base.getContext('2d');
    const b = city.bounds;
    const size = Math.max(b.maxX - b.minX, b.maxZ - b.minZ) * 1.04;
    this.view = { minX: (b.minX + b.maxX) / 2 - size / 2, minZ: (b.minZ + b.maxZ) / 2 - size / 2, size };
    const X = (x) => ((x - this.view.minX) / size) * n, Z = (z) => ((z - this.view.minZ) / size) * n;
    const rect = (r, fill) => { ctx.fillStyle = fill; ctx.fillRect(X(r.minX), Z(r.minZ), X(r.maxX) - X(r.minX), Z(r.maxZ) - Z(r.minZ)); };

    ctx.fillStyle = '#0b1b20';
    ctx.fillRect(0, 0, n, n);
    rect(b, '#33393f');                                      // paved city: roads show through
    for (const blk of city.blocks) rect(blk, world.parks.includes(blk.id) ? '#3d6b3a' : '#7d7a72');
    // Buildings: lighter the taller, so the core stands out.
    const tallest = Math.max(...world.buildings.map((x) => x.h));
    for (const bd of world.buildings) {
      const t = bd.h / tallest, v = Math.round(150 + 90 * t);
      rect({ minX: bd.x - bd.w / 2, maxX: bd.x + bd.w / 2, minZ: bd.z - bd.d / 2, maxZ: bd.z + bd.d / 2 }, `rgb(${v}, ${v - 8}, ${v - 20})`);
    }
    const r = n / 110;
    for (const id of city.intersections) {
      const nd = city.nodes[id];
      if (nd.signal) marker(ctx, 'circle', X(nd.x), Z(nd.z), r, '#ff6b5e');
    }
  }

  /**
   * "#lights": each signalised approach drawn as a dot at its stop line in the colour its light
   * shows. Approaches are listed once here; their colours are read each draw.
   */
  setLights(lights, world) {
    this.lights = lights;
    this.approaches = [];
    for (const lane of world.lanes.lanes) {
      if (lights.laneNode[lane.id] < 0 || lane.right !== -1) continue;
      const [x, z] = lane.points[lane.points.length - 1];
      this.approaches.push({ lane: lane.id, x, z });
    }
  }

  drawLights(t) {
    const ctx = this.ctx, n = this.canvas.width, v = this.view;
    const COLORS = { red: '#ff4a3d', amber: '#ffb21a', green: '#3dff8a' };
    for (const a of this.approaches) {
      ctx.beginPath();
      ctx.arc(((a.x - v.minX) / v.size) * n, ((a.z - v.minZ) / v.size) * n, n / 120, 0, Math.PI * 2);
      ctx.fillStyle = COLORS[this.lights.signalState(a.lane, t)];
      ctx.fill();
    }
  }

  /** A route to draw over the map (sim/route.js), or null. */
  setRoute(route) { this.route = route; }

  drawRoute() {
    const r = this.route, ctx = this.ctx, n = this.canvas.width, v = this.view;
    ctx.beginPath();
    for (let i = 0; i < r.xs.length; i++) {
      const x = ((r.xs[i] - v.minX) / v.size) * n, z = ((r.zs[i] - v.minZ) / v.size) * n;
      if (i === 0) ctx.moveTo(x, z); else ctx.lineTo(x, z);
    }
    ctx.strokeStyle = '#ff5fd2';
    ctx.lineWidth = 3;
    ctx.stroke();
    const end = r.xs.length - 1;
    marker(ctx, 'square', ((r.xs[end] - v.minX) / v.size) * n, ((r.zs[end] - v.minZ) / v.size) * n, n / 80, '#ff5fd2');
  }

  /** Copies the static map and draws the camera (position, heading yaw, horizontal half field of view). */
  draw(x, z, yaw, halfFov, t = 0) {
    const ctx = this.ctx, n = this.canvas.width, v = this.view;
    ctx.drawImage(this.base, 0, 0);
    if (this.route) this.drawRoute();
    if (this.lights) this.drawLights(t);
    const cx = ((x - v.minX) / v.size) * n, cz = ((z - v.minZ) / v.size) * n;
    const reach = (120 / v.size) * n;
    // yaw 0 looks along -z, which is up on the map.
    const heading = Math.atan2(-Math.cos(yaw), -Math.sin(yaw));
    ctx.beginPath();
    ctx.moveTo(cx, cz);
    ctx.arc(cx, cz, reach, heading - halfFov, heading + halfFov);
    ctx.closePath();
    ctx.fillStyle = 'rgba(255, 194, 71, 0.25)';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(cx, cz, n / 70, 0, Math.PI * 2);
    ctx.fillStyle = '#ffc247';
    ctx.fill();
    ctx.strokeStyle = '#0b1b20';
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }
}
