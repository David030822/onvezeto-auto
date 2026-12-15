// Time of day and weather (M7.2, #125): day, dusk and night, each dry or in rain. One call changes
// the hemisphere light, the sun, the sky colour and the fog, and switches the lamps that only
// matter in the dark (street lamps, the cars' headlights). The sensor cameras render the same
// scene, so the networks see the dark and the rain too (CLAUDE.md: fog is part of the image);
// the networks were trained by day, and PLAN.md §5 reports what each condition costs them.
//
// The rain streaks are drawn for the main view only (layer RAIN_LAYER): the sensor cameras keep
// layer 0, as a camera behind a wiped windscreen would. What reaches them is the darker, greyer
// light and the closer fog.
import * as THREE from 'three';
import { mulberry32 } from '../noise.js';

export const RAIN_LAYER = 3;   // not 1 or 2: three.js gives those to the left and right eye in WebXR

/** Light and fog per time of day. `lamps`: street lamps and headlights on. */
export const SKIES = Object.freeze({
  day: { sky: 0xbfdcf2, hemiSky: 0xdcefff, hemiGround: 0x6b5d45, hemi: 1.15, sun: 0xfff1d6, sunI: 2.1, fogNear: 150, fogFar: 800, lamps: false, sunAt: [0.55, 1, 0.35] },
  dusk: { sky: 0xd99a72, hemiSky: 0xf2c6a2, hemiGround: 0x4a3a30, hemi: 0.75, sun: 0xff9a5a, sunI: 1.1, fogNear: 130, fogFar: 700, lamps: true, sunAt: [0.9, 0.25, 0.3] },
  night: { sky: 0x0c1526, hemiSky: 0x50628c, hemiGround: 0x16130f, hemi: 0.4, sun: 0x9fb2dc, sunI: 0.3, fogNear: 90, fogFar: 520, lamps: true, sunAt: [-0.3, 1, -0.5] },
});
// Rain: everything greyer and darker, fog much closer (but past the 25–30 m the car must see).
const RAIN = Object.freeze({ grey: 0x8a949c, mix: 0.55, light: 0.7, fogNear: 45, fogFar: 300 });
export const TIMES = Object.freeze(['day', 'dusk', 'night']);
export const TIME_NAMES = Object.freeze({ day: 'nappal', dusk: 'alkony', night: 'éjjel' });

const c1 = new THREE.Color(), c2 = new THREE.Color();
function tint(hex, rain) {
  c1.setHex(hex);
  return rain ? c1.lerp(c2.setHex(RAIN.grey), RAIN.mix).multiplyScalar(0.85) : c1;
}

/**
 * Applies a time of day ('day' | 'dusk' | 'night') and rain (bool) to a city world
 * ({ hemi, sun, background, fog, streetLights }) and returns the preset used.
 */
export function applySky(world, time = 'day', rain = false) {
  const p = SKIES[time] || SKIES.day, k = rain ? RAIN.light : 1;
  world.background.copy(tint(p.sky, rain));
  world.fog.color.copy(world.background);
  world.fog.near = rain ? Math.min(p.fogNear, RAIN.fogNear) : p.fogNear;
  world.fog.far = rain ? Math.min(p.fogFar, RAIN.fogFar) : p.fogFar;
  world.hemi.color.copy(tint(p.hemiSky, rain));
  world.hemi.groundColor.setHex(p.hemiGround);
  world.hemi.intensity = p.hemi * k;
  world.sun.color.setHex(p.sun);
  world.sun.intensity = p.sunI * k;
  world.sun.position.set(...p.sunAt);
  if (world.streetLights) world.streetLights.visible = p.lamps;
  return p;
}

/**
 * Glowing heads and pools of light on the ground for the street lamps, one instanced mesh each,
 * both unlit (a real light per lamp would cost far too much). Hidden by day.
 */
export function buildStreetLights(lamps) {
  const group = new THREE.Group();
  group.name = 'street-lights';
  group.visible = false;
  if (!lamps.length) return group;
  // The lamp's head (geometry.js makeLampGeometry): 0.7 × 0.14 × 0.32 m, 1.75 m out on its arm.
  const headGeo = new THREE.BoxGeometry(0.62, 0.04, 0.26);
  headGeo.translate(1.75, 6.74, 0);
  const pool = new THREE.CircleGeometry(4.5, 20);
  pool.rotateX(-Math.PI / 2);
  pool.translate(1.75, 0.03, 0);
  const heads = new THREE.InstancedMesh(headGeo, new THREE.MeshBasicMaterial({ color: 0xffe3a8 }), lamps.length);
  const pools = new THREE.InstancedMesh(pool, new THREE.MeshBasicMaterial({ color: 0xffc36a, transparent: true, opacity: 0.22, depthWrite: false, blending: THREE.AdditiveBlending, fog: true }), lamps.length);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), one = new THREE.Vector3(1, 1, 1);
  lamps.forEach((o, i) => {
    q.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, o.rot);
    m.compose(p.set(o.x, o.y, o.z), q, one);
    heads.setMatrixAt(i, m);
    pools.setMatrixAt(i, m);
  });
  for (const mesh of [heads, pools]) { mesh.frustumCulled = false; group.add(mesh); }
  heads.name = 'street-light-heads'; pools.name = 'street-light-pools';
  pools.renderOrder = 1;
  return group;
}

/**
 * Rain streaks around a camera: `count` short vertical lines in a box that follows the camera and
 * wraps, moved in the vertex shader by the time uniform (no per-frame allocation or upload).
 */
export class Rain {
  constructor(count = 6000, size = 60, height = 30) {
    const pos = new Float32Array(count * 6), rand = mulberry32(7);
    for (let i = 0; i < count; i++) {
      const x = (rand() - 0.5) * size, y = rand() * height, z = (rand() - 0.5) * size;
      pos.set([x, y, z, x + 0.02, y + 0.55, z], i * 6);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    this.uniforms = { t: { value: 0 }, height: { value: height }, size: { value: size }, centre: { value: new THREE.Vector3() } };
    const mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms, transparent: true, depthWrite: false,
      vertexShader: `uniform float t, height, size; uniform vec3 centre;
        void main() {
          vec3 p = position;
          p.y = mod(p.y - t * 14.0, height);
          p.xz = mod(p.xz - centre.xz + size * 0.5, size) - size * 0.5 + centre.xz;
          gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
        }`,
      fragmentShader: 'void main() { gl_FragColor = vec4(0.75, 0.8, 0.88, 0.35); }',
    });
    this.mesh = new THREE.LineSegments(geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.layers.set(RAIN_LAYER);
    this.mesh.name = 'rain';
    this.mesh.visible = false;
  }

  update(camera, t) {
    this.uniforms.t.value = t;
    this.uniforms.centre.value.copy(camera.position);
  }
}
