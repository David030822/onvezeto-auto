// Önvezető autó: a car drives itself through a procedurally generated city, seeing and steering
// with small neural networks trained in the browser. This is the M0 skeleton: renderer, page
// shell and the start-up phase machine, ported from the drone (reference/felderito-dron/src/
// main.js). The scene is the generated city (M1); #bench keeps the placeholder scene, whose known
// geometry the M0 measurements were made on.
import * as THREE from 'three';
import { createPlaceholderWorld } from './world/placeholder.js';
import { createCityWorld } from './world/city-world.js';
import { runBench, showBench } from './bench/page.js';
import { runFps, showFps } from './bench/fps.js';
import { FreeCamera } from './ui/freecam.js';
import { CarMesh } from './sim/car-mesh.js';
import { nearestLane, pointAt } from './world/lanes.js';
import { rngFor, SALT } from './world/city.js';
import { makeSolidMaterial } from './world/geometry.js';
import { Minimap } from './ui/minimap.js';

const $ = (id) => document.getElementById(id);
const hash = location.hash || '';
const QUICK = /quick/.test(hash);                       // small training run, for testing (used from M4)
const LANES = /lanes/.test(hash);                       // draw the lane graph over the city (M1.2)
let seed = Number((hash.match(/w(\d+)/) || [])[1]) || 2026;

const CONFIG = {
  quick: QUICK,
  minimapInterval: 100,           // ms between minimap redraws
};

// ---------------------------------------------------------------------------
// Renderer, scene, camera
// ---------------------------------------------------------------------------
const canvas = $('view');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(60, 1, 0.5, 1500);
const freecam = new FreeCamera(camera, canvas);
const minimap = new Minimap($('minimap'));

let world = null;
function loadWorld(newSeed, create = (sd) => createCityWorld(sd, { showLanes: LANES })) {
  if (world) {
    scene.remove(world.group);
    world.group.traverse((o) => { if (o.geometry) o.geometry.dispose(); });
  }
  seed = newSeed;
  world = create(seed);
  scene.add(world.group);
  scene.background = world.background;
  scene.fog = world.fog;
}

function resize() {
  if (state.phase === 'fps') return;                    // fixed 1080p while measuring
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
let last = performance.now(), frames = 0, fpsT = last, mapT = 0;
// Tests and screenshots place the camera: window.__app.view([x, y, z], [tx, ty, tz]).
state.view = (pos, look) => freecam.lookFrom(...pos, ...look);
state.camera = freecam.pose;                                // read by the browser test
freecam.onKey = (k) => {
  if (k === 'l' && world && world.laneOverlay) world.laneOverlay.visible = !world.laneOverlay.visible;
};
function loop(now) {
  if (state.phase !== 'run') { requestAnimationFrame(loop); return; }   // paused while retraining
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  freecam.update(dt);
  renderer.render(scene, camera);
  if (now - mapT > CONFIG.minimapInterval) {
    mapT = now;
    const halfFov = Math.atan(Math.tan((camera.fov * Math.PI) / 360) * camera.aspect);
    minimap.draw(freecam.pose.x, freecam.pose.z, freecam.pose.yaw, halfFov);
  }
  frames++;
  if (now - fpsT > 1000) {
    state.fps = Math.round((frames * 1000) / (now - fpsT));
    state.drawCalls = renderer.info.render.calls;          // of the last frame (PLAN.md §4: under 300)
    state.triangles = renderer.info.render.triangles;
    frames = 0; fpsT = now;
    $('st-fps').textContent = String(state.fps);
  }
  requestAnimationFrame(loop);
}

async function start() {
  resize();
  state.phase = 'world';
  progress('Világ generálása', 'Utcák, sávok, épületek, parkok', 0.5);
  await nextFrame();
  loadWorld(seed);
  state.seed = seed;
  state.city = world.summary;
  $('st-junctions').textContent = String(world.summary.intersections);
  $('st-signals').textContent = String(world.summary.signals);
  $('st-blocks').textContent = String(world.summary.blocks);
  $('st-buildings').textContent = String(world.summary.buildings);
  freecam.setBounds(world.city.bounds);
  state.bounds = world.city.bounds;
  // Start over the south edge of the city, looking north across it.
  freecam.lookFrom(0, 160, world.city.bounds.maxZ + 40, 0, 0, 0);
  minimap.setWorld(world);
  placeCar();
  $('st-seed').textContent = String(seed);
  progress('Kész', '', 1);
  $('loading').hidden = true;
  last = performance.now();
  state.phase = 'run';
  requestAnimationFrame(loop);
}
// The car (M2). For now it is parked on the road lane nearest the city centre; the vehicle model
// and the expert driver move it from M2.2 on.
let car = null;
function placeCar() {
  if (!car) {
    car = new CarMesh(makeSolidMaterial(), rngFor(seed, SALT.car));
    scene.add(car.group);
  }
  const near = nearestLane(world.lanes, 0, 0, 'road');
  const lane = world.lanes.lanes[near.lane];
  const p = pointAt(lane, near.s);
  car.setPose(p.x, p.z, p.heading);
  car.setWheels(0, 0);
  state.car = { x: p.x, z: p.z, heading: p.heading };
}

// #bench measures the layer library and the RGB-D camera instead of running the scene (issue #14).
async function startBench() {
  resize();
  loadWorld(seed, createPlaceholderWorld);
  state.phase = 'bench';
  state.bench = null;
  const ui = { progress };
  const bench = await runBench({ renderer, scene, world, state, ui, nextFrame });
  showBench(bench, $('bench'));
  $('bench').hidden = false;
  $('loading').hidden = true;
  state.phase = 'done';
}

// #fps flies a fixed path through the city at 1080p and reports the frame rate (issue #29).
// #fps-quick runs it for 4 s instead of 20, for the headless test.
async function startFps() {
  resize();
  state.phase = 'world';
  progress('Világ generálása', 'Utcák, sávok, épületek, parkok', 0.3);
  await nextFrame();
  loadWorld(seed);
  state.seed = seed;
  state.city = world.summary;
  state.phase = 'fps';
  // The loading screen would cover the view being measured; progress goes to the hint line.
  $('loading').hidden = true;
  let shown = '';
  const ui = { progress: (title, detail) => { const t = `${title}: ${detail}`; if (t !== shown) $('hint').textContent = shown = t; } };
  const result = await runFps({ renderer, scene, camera, world, seconds: QUICK ? 4 : 20, ui, nextFrame });
  state.fpsRun = result;
  showFps(result, $('bench'));
  $('bench').hidden = false;
  $('loading').hidden = true;
  state.phase = 'done';
}

const mode = /bench/.test(hash) ? startBench : /fps/.test(hash) ? startFps : start;
mode().catch((err) => {
  console.error(err);
  state.phase = 'error';
  state.error = String(err && err.message ? err.message : err);
  progress('Hiba történt', state.error, 1);
});
