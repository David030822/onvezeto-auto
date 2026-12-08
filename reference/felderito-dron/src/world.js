// Procedural island: Perlin terrain, water, fractal trees, rocks and houses.
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { mulberry32, makePerlin, fbm } from './noise.js';

export const WORLD_SIZE = 360;      // world is WORLD_SIZE x WORLD_SIZE units, centred on 0
export const CLASSES = ['háttér', 'fa', 'szikla', 'ház']; // index 0 = background
export const CLASS_COLORS = ['#888888', '#35d07f', '#c9ced6', '#ff6b5e'];

const SEGMENTS = 180;
const SKY = 0xbfdcf2;

/** Adds a per-vertex colour attribute (single colour with a little variation). */
function paint(geometry, hex, jitter, rand) {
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

/** Fractal n-ary tree with random perturbation (vv2: "n-áris fák, véletlen perturbáció"). */
function makeTreeGeometry(rand) {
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

function makeRockGeometry(rand) {
  const g = new THREE.IcosahedronGeometry(1, 1);
  const pos = g.attributes.position;
  // displace vertices; identical positions must move identically, so hash by coordinates
  const cache = new Map();
  for (let i = 0; i < pos.count; i++) {
    const key = `${pos.getX(i).toFixed(3)},${pos.getY(i).toFixed(3)},${pos.getZ(i).toFixed(3)}`;
    if (!cache.has(key)) cache.set(key, 0.75 + rand() * 0.5);
    const k = cache.get(key);
    pos.setXYZ(i, pos.getX(i) * k, pos.getY(i) * k * 0.8 + 0.55, pos.getZ(i) * k);
  }
  const geo = paint(g, 0x8d9299, 0.3, rand);
  geo.computeVertexNormals();
  return geo;
}

function makeHouseGeometry(rand) {
  const parts = [];
  const w = 4.2, d = 5.2, h = 2.8;
  const walls = new THREE.BoxGeometry(w, h, d);
  walls.translate(0, h / 2, 0);
  parts.push(paint(walls, 0xf1e6cf, 0.06, rand));
  // roof: a triangular prism made from a 4-sided cone stretched along z
  const roof = new THREE.ConeGeometry(w * 0.78, 2.2, 4, 1);
  roof.rotateY(Math.PI / 4);
  roof.scale(1, 1, d / w);
  roof.translate(0, h + 1.1, 0);
  parts.push(paint(roof, 0xc8452f, 0.12, rand));
  const door = new THREE.BoxGeometry(0.9, 1.7, 0.1);
  door.translate(0, 0.85, d / 2 + 0.03);
  parts.push(paint(door, 0x4a3524, 0.05, rand));
  const chimney = new THREE.BoxGeometry(0.6, 1.4, 0.6);
  chimney.translate(1.0, h + 1.5, -1.0);
  parts.push(paint(chimney, 0x7a6a5d, 0.1, rand));
  const geo = mergeGeometries(parts);
  geo.computeVertexNormals();
  return geo;
}

export function createWorld(seed) {
  const rand = mulberry32(seed);
  const noise = makePerlin(rand);
  const half = WORLD_SIZE / 2;

  /** Terrain height at any world position; water level is y = 0. */
  function heightAt(x, z) {
    const n = fbm(noise, x * 0.0085 + 11.3, z * 0.0085 - 4.7, 5);        // large shapes
    const detail = fbm(noise, x * 0.05 - 7.1, z * 0.05 + 3.3, 2) * 0.6;   // small bumps
    const d = Math.hypot(x, z) / half;
    const island = 1 - Math.pow(Math.min(d, 1.2), 2.4) * 1.25;            // falls off to the sea
    const base = 0.5 + 0.5 * n;
    return (base * 0.8 + 0.22) * island * 30 - 4.5 + detail * Math.max(island, 0);
  }

  const group = new THREE.Group();

  // ---- terrain -----------------------------------------------------------
  let terrainGeo = new THREE.PlaneGeometry(WORLD_SIZE, WORLD_SIZE, SEGMENTS, SEGMENTS);
  terrainGeo.rotateX(-Math.PI / 2);
  const tp = terrainGeo.attributes.position;
  for (let i = 0; i < tp.count; i++) tp.setY(i, heightAt(tp.getX(i), tp.getZ(i)));
  terrainGeo = terrainGeo.toNonIndexed();
  terrainGeo.computeVertexNormals();
  {
    const pos = terrainGeo.attributes.position, nor = terrainGeo.attributes.normal;
    const colors = new Float32Array(pos.count * 3);
    const c = new THREE.Color();
    for (let i = 0; i < pos.count; i += 3) {
      const y = (pos.getY(i) + pos.getY(i + 1) + pos.getY(i + 2)) / 3;
      const steep = 1 - nor.getY(i);
      if (y < 1.0) c.set(0xdccb9a);                 // sand
      else if (steep > 0.22 || y > 17) c.set(0x857f76); // rock face
      else if (y > 12) c.set(0x7a9a4e);             // dry upland grass
      else c.set(0x6fae45);                         // grass
      if (y > 21) c.set(0xf2f4f7);                  // snow cap
      const k = 0.92 + rand() * 0.16;
      for (let v = 0; v < 3; v++) {
        colors[(i + v) * 3] = c.r * k;
        colors[(i + v) * 3 + 1] = c.g * k;
        colors[(i + v) * 3 + 2] = c.b * k;
      }
    }
    terrainGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  }
  const solid = new THREE.MeshLambertMaterial({ vertexColors: true });
  group.add(new THREE.Mesh(terrainGeo, solid));

  // ---- water ("vízfelület") ---------------------------------------------
  const water = new THREE.Mesh(
    new THREE.PlaneGeometry(WORLD_SIZE * 6, WORLD_SIZE * 6).rotateX(-Math.PI / 2),
    new THREE.MeshLambertMaterial({ color: 0x2f86c4, transparent: true, opacity: 0.86 })
  );
  group.add(water);

  // ---- objects -----------------------------------------------------------
  /** Ground-truth list. Used only for training labels and for scoring, never for detection. */
  const objects = [];
  const slopeAt = (x, z) => Math.hypot(heightAt(x + 1, z) - heightAt(x - 1, z), heightAt(x, z + 1) - heightAt(x, z - 1)) / 2;
  const farEnough = (x, z, min) => objects.every((o) => Math.hypot(o.x - x, o.z - z) > min + o.r);

  function scatter(cls, count, minH, maxH, maxSlope, spacing, make) {
    let placed = 0, tries = 0;
    while (placed < count && tries++ < count * 60) {
      const x = (rand() - 0.5) * WORLD_SIZE * 0.86, z = (rand() - 0.5) * WORLD_SIZE * 0.86;
      const y = heightAt(x, z);
      if (y < minH || y > maxH || slopeAt(x, z) > maxSlope || !farEnough(x, z, spacing)) continue;
      objects.push({ cls, x, y, z, ...make() });
      placed++;
    }
  }
  scatter(3, 16, 1.5, 10, 0.16, 9, () => ({ scale: 1, h: 5.0, r: 3.2, rot: rand() * Math.PI * 2, variant: 0 }));
  scatter(1, 130, 1.3, 13, 0.45, 3.5, () => {
    const s = 0.8 + rand() * 0.6;
    return { scale: s, h: 7.2 * s, r: 2.6 * s, rot: rand() * Math.PI * 2, variant: Math.floor(rand() * 4) };
  });
  scatter(2, 45, 0.7, 19, 0.6, 3, () => {
    const s = 1.3 + rand() * 1.6;
    return { scale: s, h: 1.5 * s, r: 1.0 * s, rot: rand() * Math.PI * 2, variant: Math.floor(rand() * 3) };
  });

  const variants = {
    1: Array.from({ length: 4 }, () => makeTreeGeometry(rand)),
    2: Array.from({ length: 3 }, () => makeRockGeometry(rand)),
    3: [makeHouseGeometry(rand)],
  };
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), yAxis = new THREE.Vector3(0, 1, 0);
  for (const cls of [1, 2, 3]) {
    variants[cls].forEach((geo, vi) => {
      const list = objects.filter((o) => o.cls === cls && o.variant === vi);
      if (!list.length) return;
      const mesh = new THREE.InstancedMesh(geo, solid, list.length);
      list.forEach((o, i) => {
        q.setFromAxisAngle(yAxis, o.rot);
        m.compose(new THREE.Vector3(o.x, o.y - 0.15, o.z), q, new THREE.Vector3(o.scale, o.scale, o.scale));
        mesh.setMatrixAt(i, m);
      });
      mesh.frustumCulled = false;
      group.add(mesh);
    });
  }

  // ---- light and atmosphere ---------------------------------------------
  group.add(new THREE.HemisphereLight(0xdcefff, 0x6b5d45, 1.15));
  const sun = new THREE.DirectionalLight(0xfff1d6, 2.1);
  sun.position.set(0.55, 1, 0.35);
  group.add(sun);

  return {
    group, objects, heightAt, seed,
    background: new THREE.Color(SKY),
    fog: new THREE.Fog(SKY, 70, 300),
  };
}
