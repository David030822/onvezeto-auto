// Önvezető autó: a car drives itself through a procedurally generated city, seeing and steering
// with small neural networks trained in the browser. This is the M0 skeleton: renderer, page
// shell and the start-up phase machine, ported from the drone (reference/felderito-dron/src/
// main.js), with a placeholder scene until the city arrives in M1.
import * as THREE from 'three';
import { createPlaceholderWorld } from './world/placeholder.js';
import { runBench, showBench } from './bench/page.js';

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
// #bench measures the layer library and the RGB-D camera instead of running the scene (issue #14).
async function startBench() {
  resize();
  loadWorld(seed);
  state.phase = 'bench';
  state.bench = null;
  const ui = { progress };
  const bench = await runBench({ renderer, scene, world, state, ui, nextFrame });
  showBench(bench, $('bench'));
  $('bench').hidden = false;
  $('loading').hidden = true;
  state.phase = 'done';
}

(/bench/.test(hash) ? startBench() : start()).catch((err) => {
  console.error(err);
  state.phase = 'error';
  state.error = String(err && err.message ? err.message : err);
  progress('Hiba történt', state.error, 1);
});
