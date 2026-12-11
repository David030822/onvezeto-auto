// Geometry helpers shared by the city's meshes. Everything is coloured per vertex and drawn with
// one shared Lambert material, as in the drone: few materials means few draw calls.
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/**
 * Adds a per-vertex colour attribute (single colour with a little variation).
 * Ported unchanged from the drone (reference/felderito-dron/src/world.js, paint()).
 */
export function paint(geometry, hex, jitter, rand) {
  const g = geometry.index ? geometry.toNonIndexed() : geometry;
  const n = g.attributes.position.count;
  const colors = new Float32Array(n * 3);
  const base = new THREE.Color(hex);
  for (let i = 0; i < n; i += 3) {
    const k = 1 + (rand() - 0.5) * jitter; // one shade per triangle (low-poly look)
    for (let v = 0; v < 3 && i + v < n; v++) {
      colors[(i + v) * 3] = base.r * k;
      colors[(i + v) * 3 + 1] = base.g * k;
      colors[(i + v) * 3 + 2] = base.b * k;
    }
  }
  g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  g.deleteAttribute('uv');
  return g;
}

/** The one material for all vertex-coloured, sunlit geometry. */
export function makeSolidMaterial() {
  return new THREE.MeshLambertMaterial({ vertexColors: true });
}

/**
 * Collects flat-shaded quads into one non-indexed geometry with normals and vertex colours. Used
 * for the large, simple surfaces (roads, sidewalks, kerbs) where building THREE geometries piece
 * by piece and merging them would cost thousands of small allocations.
 */
export class QuadBuilder {
  constructor(rand, jitter = 0.04) {
    this.rand = rand;
    this.jitter = jitter;
    this.pos = [];
    this.nor = [];
    this.col = [];
    this.color = new THREE.Color();
  }

  /**
   * Quad p0-p1-p2-p3 (each [x, y, z], going around the edge) facing along `normal`. The winding is
   * fixed here, so callers only say which way the face looks.
   */
  quad(p0, p1, p2, p3, normal, hex) {
    const ux = p1[0] - p0[0], uy = p1[1] - p0[1], uz = p1[2] - p0[2];
    const vx = p2[0] - p0[0], vy = p2[1] - p0[1], vz = p2[2] - p0[2];
    const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
    const flip = cx * normal[0] + cy * normal[1] + cz * normal[2] < 0;
    const [a, b, c, d] = flip ? [p0, p3, p2, p1] : [p0, p1, p2, p3];
    this.color.set(hex);
    // One shade per quad, the drone's low-poly look, but gentler: roads are large and flat.
    const k = 1 + (this.rand() - 0.5) * this.jitter;
    for (const p of [a, b, c, a, c, d]) {
      this.pos.push(p[0], p[1], p[2]);
      this.nor.push(normal[0], normal[1], normal[2]);
      this.col.push(this.color.r * k, this.color.g * k, this.color.b * k);
    }
  }

  /** Triangle a-b-c (each [x, y, z]) facing along `normal`. */
  tri(a, b, c, normal, hex) {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    const flip = (uy * vz - uz * vy) * normal[0] + (uz * vx - ux * vz) * normal[1] + (ux * vy - uy * vx) * normal[2] < 0;
    this.color.set(hex);
    const k = 1 + (this.rand() - 0.5) * this.jitter;
    for (const p of flip ? [a, c, b] : [a, b, c]) {
      this.pos.push(p[0], p[1], p[2]);
      this.nor.push(normal[0], normal[1], normal[2]);
      this.col.push(this.color.r * k, this.color.g * k, this.color.b * k);
    }
  }

  /**
   * Flat polygon at height y facing up, given as an outline of [x, z] points with optional holes.
   * Triangulated with three's earcut (ShapeUtils), so concave outlines work too.
   */
  polygon(outline, holes, y, hex) {
    const v2 = (p) => new THREE.Vector2(p[0], p[1]);
    const contour = outline.map(v2), hs = holes.map((h) => h.map(v2));
    const all = [...outline, ...holes.flat()];
    for (const [i, j, k] of THREE.ShapeUtils.triangulateShape(contour, hs)) {
      this.tri([all[i][0], y, all[i][1]], [all[j][0], y, all[j][1]], [all[k][0], y, all[k][1]], [0, 1, 0], hex);
    }
  }

  /** Vertical wall along a closed outline from y0 to y1, facing away from (cx, cz). */
  wall(outline, cx, cz, y0, y1, hex) {
    for (let i = 0; i < outline.length; i++) {
      const [x0, z0] = outline[i], [x1, z1] = outline[(i + 1) % outline.length];
      const len = Math.hypot(x1 - x0, z1 - z0);
      if (len < 1e-9) continue;
      let nx = (z1 - z0) / len, nz = -(x1 - x0) / len;
      if (nx * ((x0 + x1) / 2 - cx) + nz * ((z0 + z1) / 2 - cz) < 0) { nx = -nx; nz = -nz; }
      this.quad([x0, y0, z0], [x1, y0, z1], [x1, y1, z1], [x0, y1, z0], [nx, 0, nz], hex);
    }
  }

  /** Horizontal rectangle at height y, facing up. */
  top(r, y, hex) {
    this.quad([r.minX, y, r.minZ], [r.minX, y, r.maxZ], [r.maxX, y, r.maxZ], [r.maxX, y, r.minZ], [0, 1, 0], hex);
  }

  /** The four vertical sides of a rectangle from y0 to y1, facing outwards. */
  sides(r, y0, y1, hex) {
    const { minX, maxX, minZ, maxZ } = r;
    this.quad([minX, y0, minZ], [maxX, y0, minZ], [maxX, y1, minZ], [minX, y1, minZ], [0, 0, -1], hex);
    this.quad([minX, y0, maxZ], [maxX, y0, maxZ], [maxX, y1, maxZ], [minX, y1, maxZ], [0, 0, 1], hex);
    this.quad([minX, y0, minZ], [minX, y0, maxZ], [minX, y1, maxZ], [minX, y1, minZ], [-1, 0, 0], hex);
    this.quad([maxX, y0, minZ], [maxX, y0, maxZ], [maxX, y1, maxZ], [maxX, y1, minZ], [1, 0, 0], hex);
  }

  get triangles() { return this.pos.length / 9; }

  build() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.computeBoundingSphere();
    return g;
  }
}

/**
 * Fractal n-ary tree with random perturbation (vv2: "n-áris fák, véletlen perturbáció").
 * Ported unchanged from the drone (reference/felderito-dron/src/world.js, makeTreeGeometry()):
 * each branch ends in three shorter children, turned by random angles, two levels deep.
 */
export function makeTreeGeometry(rand) {
  const parts = [];
  const up = new THREE.Vector3(0, 1, 0);
  const leafHex = [0x2f8f3e, 0x3da34a, 0x2b7d48][Math.floor(rand() * 3)];

  function branch(start, dir, length, radius, depth) {
    const end = start.clone().addScaledVector(dir, length);
    const cyl = new THREE.CylinderGeometry(radius * 0.65, radius, length, 5, 1);
    cyl.translate(0, length / 2, 0);
    cyl.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(up, dir));
    cyl.translate(start.x, start.y, start.z);
    parts.push(paint(cyl, 0x6b4a2b, 0.25, rand));

    if (depth === 0) {
      const leaf = new THREE.IcosahedronGeometry(length * (0.8 + rand() * 0.4), 0);
      leaf.translate(end.x, end.y, end.z);
      parts.push(paint(leaf, leafHex, 0.35, rand));
      return;
    }
    const children = 3;
    const side = new THREE.Vector3(1, 0, 0);
    if (Math.abs(dir.x) > 0.9) side.set(0, 0, 1);
    side.cross(dir).normalize();
    const twist = rand() * Math.PI * 2;
    for (let i = 0; i < children; i++) {
      const spread = 0.45 + rand() * 0.4;                         // angle away from the parent
      const around = twist + (i / children) * Math.PI * 2 + (rand() - 0.5) * 0.8;
      const d = dir.clone().applyAxisAngle(side, spread).applyAxisAngle(dir, around).normalize();
      branch(end, d, length * (0.62 + rand() * 0.12), radius * 0.6, depth - 1);
    }
  }
  branch(new THREE.Vector3(0, 0, 0), up, 2.6, 0.32, 2);
  const geo = mergeGeometries(parts);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Street lamp: pole, an arm reaching along local +x (towards the road) and a flat head. Plain
 * Lambert like everything else for now; the lit lamp head for night driving comes with M7.
 */
export function makeLampGeometry(rand) {
  const pole = new THREE.CylinderGeometry(0.07, 0.11, 7, 6, 1);
  pole.translate(0, 3.5, 0);
  const arm = new THREE.BoxGeometry(1.8, 0.08, 0.08);
  arm.translate(0.9, 6.9, 0);
  const head = new THREE.BoxGeometry(0.7, 0.14, 0.32);
  head.translate(1.75, 6.82, 0);
  const geo = mergeGeometries([paint(pole, 0x5d6266, 0.1, rand), paint(arm, 0x5d6266, 0.1, rand), paint(head, 0xdcdcd0, 0.05, rand)]);
  geo.computeVertexNormals();
  return geo;
}
