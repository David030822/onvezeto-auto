// Önvezető autó: a car drives itself through a procedurally generated city, seeing and steering
// with small neural networks trained in the browser. This is the M0 skeleton: renderer, page
// shell and the start-up phase machine, ported from the drone (reference/felderito-dron/src/
// main.js), with a placeholder scene until the city arrives in M1.
import * as THREE from 'three';

const $ = (id) => document.getElementById(id);
const hash = location.hash || '';
const QUICK = /quick/.test(hash);                       // small training run, for testing (used from M4)
let seed = Number((hash.match(/w(\d+)/) || [])[1]) || 2026;

const CONFIG = {
  quick: QUICK,
  orbitRadius: 18,                // placeholder camera: slow orbit around the box
  orbitSpeed: 0.12,               // rad/s
};

// ---------------------------------------------------------------------------
// Renderer, scene, camera
// ---------------------------------------------------------------------------
const canvas = $('view');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(60, 1, 0.5, 600);

let world = null;
// Placeholder world: ground plane and one box, with the conventions the city will keep: Lambert
// materials, a sky-coloured background and matching fog. The fog is part of what the cameras see,
// so it belongs to the world, not to the renderer.
function createPlaceholderWorld() {
  const group = new THREE.Group();
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(200, 200),
    new THREE.MeshLambertMaterial({ color: 0x6f7a72 }),
  );
  ground.rotation.x = -Math.PI / 2;
  group.add(ground);
  const box = new THREE.Mesh(
    new THREE.BoxGeometry(4, 2, 2),
    new THREE.MeshLambertMaterial({ color: 0xffc247 }),
  );
  box.position.y = 1;
  group.add(box);
  group.add(new THREE.HemisphereLight(0xdfeaf2, 0x4a4f45, 1.1));
  const sun = new THREE.DirectionalLight(0xffffff, 1.6);
  sun.position.set(40, 60, 25);
  group.add(sun);
  const background = new THREE.Color(0xc4dbe8);
  return { group, background, fog: new THREE.Fog(background, 40, 160) };
}

function loadWorld(newSeed) {
  if (world) {
    scene.remove(world.group);
    world.group.traverse((o) => { if (o.geometry) o.geometry.dispose(); });
  }
  seed = newSeed;
  world = createPlaceholderWorld();
  scene.add(world.group);
  scene.background = world.background;
  scene.fog = world.fog;
}

function resize() {
  const w = canvas.clientWidth, h = canvas.clientHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  const hud = $('hud'), dpr = Math.min(window.devicePixelRatio || 1, 2);
  hud.width = w * dpr; hud.height = h * dpr;
}
window.addEventListener('resize', resize);

// ---------------------------------------------------------------------------
// Phase state machine. Tests wait on window.__app.phase: init → world → (training, from M4) → run.
// ---------------------------------------------------------------------------
const state = { phase: 'init', seed, fps: 0, config: CONFIG };
window.__app = state;

const nextFrame = () => new Promise((r) => requestAnimationFrame(r));
function progress(title, detail, fraction) {
  $('load-title').textContent = title;
  $('load-detail').textContent = detail;
  $('load-bar').style.width = `${Math.round(fraction * 100)}%`;
}

// ---------------------------------------------------------------------------
// Main loop (no allocation per frame)
// ---------------------------------------------------------------------------
const target = new THREE.Vector3(0, 1, 0);
let last = performance.now(), frames = 0, fpsT = last, angle = 0.6;
function loop(now) {
  if (state.phase !== 'run') { requestAnimationFrame(loop); return; }   // paused while retraining
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  angle += CONFIG.orbitSpeed * dt;
  camera.position.set(Math.cos(angle) * CONFIG.orbitRadius, 7, Math.sin(angle) * CONFIG.orbitRadius);
  camera.lookAt(target);
  renderer.render(scene, camera);
  frames++;
  if (now - fpsT > 1000) {
    state.fps = Math.round((frames * 1000) / (now - fpsT));
    frames = 0; fpsT = now;
    $('st-fps').textContent = String(state.fps);
  }
  requestAnimationFrame(loop);
}

async function start() {
  resize();
  state.phase = 'world';
  progress('Világ generálása', 'Helyőrző jelenet: talaj és egy doboz', 0.5);
  await nextFrame();
  loadWorld(seed);
  state.seed = seed;
  $('st-seed').textContent = String(seed);
  progress('Kész', '', 1);
  $('loading').hidden = true;
  last = performance.now();
  state.phase = 'run';
  requestAnimationFrame(loop);
}
start().catch((err) => {
  console.error(err);
  state.phase = 'error';
  state.error = String(err && err.message ? err.message : err);
  progress('Hiba történt', state.error, 1);
});
