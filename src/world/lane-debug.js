// "#lanes" overlay: the lane graph drawn over the city, for checking it by eye. Road lanes are
// white with a darker tick at the stop line; connectors are coloured by turn.
import * as THREE from 'three';
import { pointAt } from './lanes.js';

const TURN_COLORS = { left: 0x4aa8ff, straight: 0xffd84a, right: 0x55e07a };
const LIFT = 0.25;                        // above the road, below a car's roof

export function buildLaneOverlay(graph) {
  const pos = [], col = [];
  const c = new THREE.Color();
  const seg = (a, b, hex) => {
    c.set(hex);
    pos.push(a[0], LIFT, a[1], b[0], LIFT, b[1]);
    col.push(c.r, c.g, c.b, c.r, c.g, c.b);
  };
  const p = { x: 0, z: 0, heading: 0 };
  for (const l of graph.lanes) {
    const hex = l.kind === 'road' ? 0xffffff : TURN_COLORS[l.turn];
    for (let i = 1; i < l.points.length; i++) seg(l.points[i - 1], l.points[i], hex);
    if (l.stopS !== null) {
      pointAt(l, l.stopS, p);
      const nx = -Math.sin(p.heading) * 1.5, nz = Math.cos(p.heading) * 1.5;
      seg([p.x - nx, p.z - nz], [p.x + nx, p.z + nz], l.signal ? 0xff5a4a : 0xffffff);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  const lines = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ vertexColors: true, fog: false }));
  lines.name = 'lane-overlay';
  return lines;
}
