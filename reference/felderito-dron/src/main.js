// Felderítő drón: a drone explores a procedurally generated island, recognises objects
// with a neural network trained in the browser, and builds a map from what it sees.
import * as THREE from 'three';
import { createWorld, WORLD_SIZE, CLASSES, CLASS_COLORS } from './world.js';
import {
  RGBDCamera, TinyCNN, WINDOWS, INPUTS, FRAME_W, FRAME_H,
  extractPatch, labelWindow, detect, LandmarkMap, MAX_RANGE,
} from './detector.js';
import { mulberry32 } from './noise.js';

const $ = (id) => document.getElementById(id);
const hash = location.hash || '';
const QUICK = /quick/.test(hash);                       // small training run, for testing
let seed = Number((hash.match(/w(\d+)/) || [])[1]) || 2026;

const CONFIG = {
  poses: QUICK ? 70 : 380,        // training views rendered from random positions
  epochs: QUICK ? 6 : 12,
  threshold: 0.9,                 // minimum confidence for a detection
  aiInterval: 160,                // ms between AI frames
};

// ---------------------------------------------------------------------------
// Renderer, scene, cameras
// ---------------------------------------------------------------------------
const canvas = $('view');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(60, 1, 0.5, 600);
const rgbd = new RGBDCamera(renderer, scene);

let world = null;
function loadWorld(newSeed) {
  if (world) {
    scene.remove(world.group);
    world.group.traverse((o) => { if (o.geometry) o.geometry.dispose(); });
  }
  seed = newSeed;
  world = createWorld(seed);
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
// Drone
// ---------------------------------------------------------------------------
const drone = { x: 0, z: 0, y: 20, yaw: 0, pitch: -0.3, alt: 9, autopilot: true, waypoints: [], wp: 0 };
const dronePos = new THREE.Vector3(), droneQuat = new THREE.Quaternion(), euler = new THREE.Euler(0, 0, 0, 'YXZ');

function poseToCamera(x, y, z, yaw, pitch) {
  dronePos.set(x, y, z);
  euler.set(pitch, yaw, 0);
  droneQuat.setFromEuler(euler);
}

function planRoute() {
  // lawn-mower pattern across the island, skipping open sea
  const pts = [];
  let flip = false;
  for (let z = -125; z <= 125; z += 42) {
    const row = [];
    for (let x = -125; x <= 125; x += 36) if (world.heightAt(x, z) > -1.5) row.push({ x, z });
    if (flip) row.reverse();
    flip = !flip;
    pts.push(...row);
  }
  drone.waypoints = pts;
  drone.wp = 0;
  const start = pts[0] || { x: 0, z: 0 };
  drone.x = start.x; drone.z = start.z; drone.yaw = Math.PI; drone.pitch = -0.3; drone.alt = 9;
  drone.y = Math.max(world.heightAt(drone.x, drone.z), 0) + drone.alt;
}

const keys = new Set();
window.addEventListener('keydown', (e) => {
  const k = e.key.toLowerCase();
  if (k === 'p') { setAutopilot(!drone.autopilot); return; }
  if ('wasdqe'.includes(k) || k.startsWith('arrow')) {
    keys.add(k);
    if ('wasd'.includes(k) || k.startsWith('arrow')) setAutopilot(false);
    e.preventDefault();
  }
});
window.addEventListener('keyup', (e) => keys.delete(e.key.toLowerCase()));
let drag = null;
canvas.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, y: e.clientY }; canvas.setPointerCapture(e.pointerId); });
canvas.addEventListener('pointermove', (e) => {
  if (!drag) return;
  drone.yaw -= (e.clientX - drag.x) * 0.004;
  drone.pitch = Math.max(-1.1, Math.min(0.4, drone.pitch - (e.clientY - drag.y) * 0.004));
  drag = { x: e.clientX, y: e.clientY };
  if (drone.autopilot) setAutopilot(false);
});
canvas.addEventListener('pointerup', () => { drag = null; });

function setAutopilot(on) {
  drone.autopilot = on;
  $('btn-auto').setAttribute('aria-pressed', String(on));
  $('btn-auto').textContent = on ? 'Robotpilóta: be' : 'Robotpilóta: ki';
}

function updateDrone(dt) {
  let speed = 0;
  if (drone.autopilot && drone.waypoints.length) {
    const t = drone.waypoints[drone.wp];
    const want = Math.atan2(drone.x - t.x, drone.z - t.z);
    let diff = want - drone.yaw;
    diff = Math.atan2(Math.sin(diff), Math.cos(diff));
    drone.yaw += Math.max(-0.9 * dt, Math.min(0.9 * dt, diff));
    drone.pitch += (-0.3 - drone.pitch) * Math.min(1, dt * 2);
    speed = 9 * Math.max(0.25, Math.cos(diff));
    if (Math.hypot(drone.x - t.x, drone.z - t.z) < 9) drone.wp = (drone.wp + 1) % drone.waypoints.length;
  } else {
    const fwd = (keys.has('w') || keys.has('arrowup') ? 1 : 0) - (keys.has('s') || keys.has('arrowdown') ? 1 : 0);
    const turn = (keys.has('a') || keys.has('arrowleft') ? 1 : 0) - (keys.has('d') || keys.has('arrowright') ? 1 : 0);
    drone.yaw += turn * 1.3 * dt;
    speed = fwd * 14;
    drone.alt = Math.max(2.5, Math.min(40, drone.alt + ((keys.has('e') ? 1 : 0) - (keys.has('q') ? 1 : 0)) * 8 * dt));
  }
  const lim = WORLD_SIZE * 0.55;
  drone.x = Math.max(-lim, Math.min(lim, drone.x - Math.sin(drone.yaw) * speed * dt));
  drone.z = Math.max(-lim, Math.min(lim, drone.z - Math.cos(drone.yaw) * speed * dt));
  const ahead = world.heightAt(drone.x - Math.sin(drone.yaw) * 12, drone.z - Math.cos(drone.yaw) * 12);
  const ground = Math.max(world.heightAt(drone.x, drone.z), ahead, 0);
  drone.y += (ground + drone.alt - drone.y) * Math.min(1, dt * 2.5);
  poseToCamera(drone.x, drone.y, drone.z, drone.yaw, drone.pitch);
}

// ---------------------------------------------------------------------------
// Training: the simulator renders views, labels them itself, and the network learns.
// ---------------------------------------------------------------------------
const state = { phase: 'init', samples: 0, perClass: [0, 0, 0, 0], valAcc: 0, score: null, fps: 0 };
window.__app = state;
state.debug = () => ({ landmarks: landmarks.items, objects: world.objects, seen: [...seen] });                                    // read by the automated test

const nextFrame = () => new Promise((r) => requestAnimationFrame(r));
function progress(title, detail, fraction) {
  $('load-title').textContent = title;
  $('load-detail').textContent = detail;
  $('load-bar').style.width = `${Math.round(fraction * 100)}%`;
}

function randomTrainingPose(rand) {
  let x, z, yaw;
  if (rand() < 0.75) {
    // look towards a random object; classes are picked evenly so houses are not drowned out by trees
    const cls = 1 + Math.floor(rand() * 3);
    const pool = world.objects.filter((o) => o.cls === cls);
    const o = pool[Math.floor(rand() * pool.length)];
    // distance chosen so the object appears at a size the windows can handle (about 14 to 75 px tall)
    const near = Math.max(6, o.h * 1.9), far = Math.min(70, o.h * 9.5);
    const dist = near + rand() * (far - near), ang = rand() * Math.PI * 2;
    x = o.x + Math.cos(ang) * dist; z = o.z + Math.sin(ang) * dist;
    yaw = Math.atan2(x - o.x, z - o.z) + (rand() - 0.5) * 0.7;
  } else {
    x = (rand() - 0.5) * WORLD_SIZE * 0.85; z = (rand() - 0.5) * WORLD_SIZE * 0.85;
    yaw = rand() * Math.PI * 2;
  }
  const y = Math.max(world.heightAt(x, z), 0) + 4 + rand() * 6;
  poseToCamera(x, y, z, yaw, -(0.1 + rand() * 0.35));
}

const dataset = { patches: [], labels: [], poseOf: [] };
const probe = new Float32Array(INPUTS);

/**
 * Renders `count` training views and labels their windows. When a network is passed in, it is
 * used to find "hard negatives": background windows it currently mistakes for an object.
 */
async function collectDataset(rand, first, count, miningNet) {
  const { patches, labels, poseOf } = dataset;
  const add = (win, label, pose, flip) => {
    const p = new Float32Array(INPUTS);
    extractPatch(rgbd.rgba, win, p, 0, flip);
    patches.push(p); labels.push(label); poseOf.push(pose);
  };
  for (let i = first; i < first + count; i++) {
    randomTrainingPose(rand);
    rgbd.capture(dronePos, droneQuat);
    const visible = rgbd.visibleObjects(world.objects);
    const background = [], positive = [];
    for (const win of WINDOWS) {
      const label = labelWindow(win, visible);
      if (label > 0) positive.push({ win, label });
      else if (label === 0) background.push(win);
    }
    // trees are everywhere; cap them per view so rocks and houses keep their weight
    let trees = 0;
    for (const { win, label } of positive.sort(() => rand() - 0.5)) {
      if (label === 1 && ++trees > 3) continue;
      add(win, label, i, false); add(win, label, i, true);
    }
    let hard = 0;
    if (miningNet) {
      for (const win of background) {
        extractPatch(rgbd.rgba, win, probe, 0);
        if (miningNet.forward(probe, 0)[0] < 0.5 && hard < 8) { add(win, 0, i, false); hard++; }
      }
    }
    for (let k = 0; k < 5 && background.length; k++) {
      const j = Math.floor(rand() * background.length);
      add(background.splice(j, 1)[0], 0, i, rand() < 0.5);
    }
    if (i % 6 === 0) {
      const what = miningNet ? 'Nehéz esetek gyűjtése' : 'Tanítóadatok gyűjtése';
      progress(what, `${i + 1} / ${CONFIG.poses} nézet · ${patches.length} minta`, progressBase + 0.25 * ((i - first) / count));
      drawAiView($('load-preview'), []);
      await nextFrame();
    }
  }
}

/** Splits by view, so near-identical patches never sit on both sides of the split. */
function packDataset() {
  const { patches, labels, poseOf } = dataset;
  const pack = (pick) => {
    const idx = labels.map((_, k) => k).filter(pick);
    const X = new Float32Array(idx.length * INPUTS), y = new Uint8Array(idx.length);
    idx.forEach((k, n) => { X.set(patches[k], n * INPUTS); y[n] = labels[k]; });
    return { X, y };
  };
  state.samples = labels.length;
  state.perClass = [0, 1, 2, 3].map((c) => labels.filter((l) => l === c).length);
  return { train: pack((k) => poseOf[k] % 6 !== 0), val: pack((k) => poseOf[k] % 6 === 0) };
}

let net = null, progressBase = 0;
const CACHE_KEY = 'felderito-dron-halo-v1';
const WEIGHTS = ['W1', 'b1', 'W2', 'b2', 'W3', 'b3'];

/** The trained weights are small, so keep them in the browser and skip training next time. */
function saveNetwork() {
  try {
    const saved = { valAcc: state.valAcc, samples: state.samples };
    for (const n of WEIGHTS) saved[n] = Array.from(net[n], (v) => Math.round(v * 1e5) / 1e5);
    localStorage.setItem(CACHE_KEY, JSON.stringify(saved));
  } catch (e) { /* storage can be unavailable; training again next time is fine */ }
}
function loadNetwork() {
  try {
    const saved = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
    if (!saved) return false;
    net = new TinyCNN(CLASSES.length, Math.random);
    for (const n of WEIGHTS) { if (saved[n].length !== net[n].length) return false; net[n].set(saved[n]); }
    state.valAcc = saved.valAcc; state.samples = saved.samples; state.cached = true;
    return true;
  } catch (e) { return false; }
}
async function trainNetwork() {
  const rand = mulberry32(seed * 7919 + 13);
  const t0 = performance.now();
  const firstHalf = Math.round(CONFIG.poses * 0.55), half = Math.ceil(CONFIG.epochs / 2);
  const fit = async (data, epochs, done) => net.train(data.train.X, data.train.y, {
    epochs, rand,
    onEpoch: async (epoch, loss) => {
      progress('Neurális háló tanítása', `${done + epoch} / ${CONFIG.epochs} epoch · veszteség ${loss.toFixed(3)}`, progressBase + 0.25 * (epoch / epochs));
      await nextFrame();
    },
  });
  net = new TinyCNN(CLASSES.length, rand);

  state.phase = 'collect'; progressBase = 0;
  await collectDataset(rand, 0, firstHalf, null);
  state.collectSeconds = (performance.now() - t0) / 1000;
  state.phase = 'train'; progressBase = 0.25;
  await fit(packDataset(), half, 0);
  // second round: look for the mistakes of the first network and train on those too
  state.phase = 'mine'; progressBase = 0.5;
  await collectDataset(rand, firstHalf, CONFIG.poses - firstHalf, net);
  state.phase = 'train'; progressBase = 0.75;
  const data = packDataset();
  await fit(data, CONFIG.epochs - half, half);

  state.valAcc = net.accuracy(data.val.X, data.val.y);
  state.trainAcc = net.accuracy(data.train.X, data.train.y);
  state.trainSeconds = (performance.now() - t0) / 1000;
  dataset.patches.length = dataset.labels.length = dataset.poseOf.length = 0;   // free the memory
  state.cached = false;
  if (!QUICK) saveNetwork();
}

// ---------------------------------------------------------------------------
// Exploration: detections -> landmarks, depth points -> colour map
// ---------------------------------------------------------------------------
const MAP_N = 256;
const mapCanvas = document.createElement('canvas');
mapCanvas.width = mapCanvas.height = MAP_N;
const mapCtx = mapCanvas.getContext('2d');
let mapImage, mapDist, landmarks, seen, seenCount, lastHits = [];

function resetExploration() {
  mapImage = mapCtx.createImageData(MAP_N, MAP_N);
  mapDist = new Float32Array(MAP_N * MAP_N).fill(Infinity);
  landmarks = new LandmarkMap();
  seen = new Set();
  seenCount = new Map();
  lastHits = [];
  state.score = null;
}

const GAMMA = new Uint8Array(256).map((_, i) => Math.round(255 * Math.pow(i / 255, 1 / 2.2)));
const tmp = new THREE.Vector3();

function aiStep() {
  rgbd.capture(dronePos, droneQuat);
  lastHits = detect(net, rgbd, CONFIG.threshold);
  landmarks.add(lastHits);
  // "seen" = visible at a usable size in at least as many frames as a landmark needs to be confirmed
  for (const g of rgbd.visibleObjects(world.objects)) {
    if (g.size < 12 || g.z > MAX_RANGE) continue;
    const n = (seenCount.get(g.obj) || 0) + 1;
    seenCount.set(g.obj, n);
    if (n >= landmarks.confirmHits) seen.add(g.obj);
  }

  // paint what the camera sees onto the top-down map, nearest observation wins
  const data = mapImage.data;
  for (let y = 0; y < FRAME_H; y += 3) {
    for (let x = 0; x < FRAME_W; x += 3) {
      const d = rgbd.depth[y * FRAME_W + x];
      if (d > 120) continue;
      rgbd.toWorld(x, y, d, tmp);
      const u = Math.floor((tmp.x / WORLD_SIZE + 0.5) * MAP_N), v = Math.floor((tmp.z / WORLD_SIZE + 0.5) * MAP_N);
      if (u < 0 || v < 0 || u >= MAP_N - 1 || v >= MAP_N - 1) continue;
      const src = rgbd.pixelIndex(x, y);
      for (let k = 0; k < 4; k++) {
        const cell = (v + (k >> 1)) * MAP_N + u + (k & 1);
        if (d > mapDist[cell] * 1.15) continue;
        mapDist[cell] = Math.min(mapDist[cell], d);
        data[cell * 4] = GAMMA[rgbd.rgba[src]];
        data[cell * 4 + 1] = GAMMA[rgbd.rgba[src + 1]];
        data[cell * 4 + 2] = GAMMA[rgbd.rgba[src + 2]];
        data[cell * 4 + 3] = 255;
      }
    }
  }
  mapCtx.putImageData(mapImage, 0, 0);
  state.score = landmarks.score(world.objects, seen);
  updateStats();
  if (showAi) drawAiView($('ai-view'), lastHits);
}

// ---------------------------------------------------------------------------
// Drawing: boxes over the 3D view, the AI's own view, the minimap, the numbers
// ---------------------------------------------------------------------------
function drawHud() {
  const hud = $('hud'), ctx = hud.getContext('2d');
  ctx.clearRect(0, 0, hud.width, hud.height);
  const s = hud.height / FRAME_H, ox = hud.width / 2 - (FRAME_W / 2) * s;   // AI frame -> screen
  const dpr = hud.height / canvas.clientHeight;
  ctx.lineWidth = 2 * dpr;
  ctx.font = `600 ${13 * dpr}px Barlow, system-ui, sans-serif`;
  ctx.textBaseline = 'bottom';
  for (const h of lastHits) {
    const x = ox + h.x * s, y = h.y * s, w = h.win * s;
    ctx.strokeStyle = CLASS_COLORS[h.cls];
    ctx.strokeRect(x, y, w, w);
    const text = `${CLASSES[h.cls]} ${Math.round(h.score * 100)}% · ${h.dist.toFixed(0)} m`;
    const tw = ctx.measureText(text).width + 10 * dpr;
    ctx.fillStyle = 'rgba(8, 22, 26, 0.78)';
    ctx.fillRect(x - dpr, y - 20 * dpr, tw, 20 * dpr);
    ctx.fillStyle = CLASS_COLORS[h.cls];
    ctx.fillText(text, x + 4 * dpr, y - 3 * dpr);
  }
}

const aiImage = new ImageData(FRAME_W, FRAME_H);
function drawAiView(target, hits) {
  const ctx = target.getContext('2d');
  for (let y = 0; y < FRAME_H; y++) {
    for (let x = 0; x < FRAME_W; x++) {
      const s = rgbd.pixelIndex(x, y), d = (y * FRAME_W + x) * 4;
      aiImage.data[d] = GAMMA[rgbd.rgba[s]];
      aiImage.data[d + 1] = GAMMA[rgbd.rgba[s + 1]];
      aiImage.data[d + 2] = GAMMA[rgbd.rgba[s + 2]];
      aiImage.data[d + 3] = 255;
    }
  }
  ctx.putImageData(aiImage, 0, 0);
  ctx.lineWidth = 1.5;
  for (const h of hits) { ctx.strokeStyle = CLASS_COLORS[h.cls]; ctx.strokeRect(h.x + 0.5, h.y + 0.5, h.win - 1, h.win - 1); }
}

function marker(ctx, cls, x, y, r, fill) {
  ctx.beginPath();
  if (cls === 1) { ctx.moveTo(x, y - r); ctx.lineTo(x + r, y + r * 0.8); ctx.lineTo(x - r, y + r * 0.8); ctx.closePath(); }
  else if (cls === 2) ctx.arc(x, y, r * 0.8, 0, Math.PI * 2);
  else ctx.rect(x - r * 0.8, y - r * 0.8, r * 1.6, r * 1.6);
  if (fill) { ctx.fillStyle = CLASS_COLORS[cls]; ctx.fill(); ctx.strokeStyle = 'rgba(6, 18, 22, 0.9)'; ctx.lineWidth = 1; ctx.stroke(); }
  else { ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)'; ctx.lineWidth = 1; ctx.stroke(); }
}

let showTruth = false, showAi = true;
function drawMinimap() {
  const c = $('minimap'), ctx = c.getContext('2d'), n = c.width;
  ctx.fillStyle = '#0b1b20';
  ctx.fillRect(0, 0, n, n);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(mapCanvas, 0, 0, n, n);
  const toMap = (v) => (v / WORLD_SIZE + 0.5) * n;
  const r = n / 60;
  if (showTruth) for (const o of world.objects) marker(ctx, o.cls, toMap(o.x), toMap(o.z), r * 1.5, false);
  for (const m of landmarks.items) {
    if (m.hits >= landmarks.confirmHits) marker(ctx, m.cls, toMap(m.x), toMap(m.z), r, true);
  }
  // drone and its field of view
  const dx = toMap(drone.x), dz = toMap(drone.z), reach = (70 / WORLD_SIZE) * n;
  const heading = Math.atan2(-Math.cos(drone.yaw), -Math.sin(drone.yaw));
  const halfFov = Math.atan(Math.tan(Math.PI / 6) * (FRAME_W / FRAME_H));
  ctx.beginPath();
  ctx.moveTo(dx, dz);
  ctx.arc(dx, dz, reach, heading - halfFov, heading + halfFov);
  ctx.closePath();
  ctx.fillStyle = 'rgba(255, 194, 71, 0.2)';
  ctx.fill();
  ctx.beginPath();
  ctx.arc(dx, dz, r * 1.1, 0, Math.PI * 2);
  ctx.fillStyle = '#ffc247';
  ctx.fill();
  ctx.strokeStyle = '#0b1b20';
  ctx.lineWidth = 1.5;
  ctx.stroke();
}

function updateStats() {
  const s = state.score;
  if (!s) return;
  const pct = (a, b) => (b ? `${Math.round((100 * a) / b)}%` : '–');
  $('st-found').textContent = `${s.tp} / ${s.seen}`;
  $('st-total').textContent = `a szigeten összesen ${s.total}`;
  $('st-false').textContent = String(s.fp);
  $('st-recall').textContent = pct(s.tp, s.seen);
  $('st-precision').textContent = pct(s.tp, s.tp + s.fp);
}

// ---------------------------------------------------------------------------
// Start-up and main loop
// ---------------------------------------------------------------------------
$('btn-auto').addEventListener('click', () => setAutopilot(!drone.autopilot));
$('btn-truth').addEventListener('click', (e) => {
  showTruth = !showTruth;
  e.currentTarget.setAttribute('aria-pressed', String(showTruth));
});
$('btn-ai').addEventListener('click', (e) => {
  showAi = !showAi;
  e.currentTarget.setAttribute('aria-pressed', String(showAi));
  $('ai-panel').hidden = !showAi;
});
$('btn-world').addEventListener('click', () => {
  // a new island with the same trained network: shows whether it generalises
  loadWorld(Math.floor(Math.random() * 100000));
  planRoute();
  resetExploration();
  setAutopilot(true);
  $('st-seed').textContent = String(seed);
});

let last = performance.now(), lastAi = 0, frames = 0, fpsT = last;
function loop(now) {
  if (state.phase !== 'run') { requestAnimationFrame(loop); return; }   // paused while retraining
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  updateDrone(dt);
  if (now - lastAi > CONFIG.aiInterval) { lastAi = now; aiStep(); }
  camera.position.copy(dronePos);
  camera.quaternion.copy(droneQuat);
  renderer.render(scene, camera);
  drawHud();
  drawMinimap();
  frames++;
  if (now - fpsT > 1000) { state.fps = Math.round((frames * 1000) / (now - fpsT)); frames = 0; fpsT = now; $('st-fps').textContent = String(state.fps); }
  requestAnimationFrame(loop);
}

function showTraining() {
  $('st-acc').textContent = `${(state.valAcc * 100).toFixed(1)}%`;
  $('st-samples').textContent = `${state.samples.toLocaleString('hu-HU')} minta${state.cached ? ' (mentett háló)' : ''}`;
  $('st-seed').textContent = String(seed);
}

$('btn-retrain').addEventListener('click', async () => {
  if (state.phase !== 'run') return;
  $('loading').hidden = false;
  await trainNetwork();
  planRoute();
  resetExploration();
  showTraining();
  $('loading').hidden = true;
  last = performance.now();
  state.phase = 'run';
});

async function start() {
  resize();
  progress('Világ generálása', 'Perlin-zaj domborzat, fraktálfák, sziklák, házak', 0.02);
  await nextFrame();
  loadWorld(seed);
  if (/retrain/.test(hash) || QUICK || !loadNetwork()) await trainNetwork();
  planRoute();
  resetExploration();
  showTraining();
  $('loading').hidden = true;
  state.phase = 'run';
  requestAnimationFrame(loop);
}
start().catch((err) => {
  console.error(err);
  progress('Hiba történt', String(err && err.message ? err.message : err), 1);
});
