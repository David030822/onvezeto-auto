// "#fps": frame-rate measurement of the city (M1.7, #29). The camera flies a fixed path at
// 1920 × 1080 whatever the window size, and the page reports frame rate, draw calls, triangles
// and the RGB-D capture time with the whole city in view. Results go on the page and into
// window.__app.fpsRun; PLAN.md §4 quotes the numbers from David's Mac.
//
// Path: 70% of the time at driver's eye height along a north–south street through the middle of
// the city (the view the car will have), then 30% circling above it (the most geometry on screen).
import * as THREE from 'three';
import { RGBDCamera } from '../sensors/rgbd.js';
import { DIMS } from '../world/city.js';
import { gpuName } from './page.js';

export const FPS_WIDTH = 1920, FPS_HEIGHT = 1080;

function stats(ms) {
  // A slow machine (software GPU on CI) can spend a whole short phase on one long frame.
  if (!ms.length) return { frames: 0, medianFps: null, p5Fps: null, medianMs: null, p95Ms: null, worstMs: null };
  const s = [...ms].sort((a, b) => a - b);
  const q = (f) => s[Math.min(s.length - 1, Math.floor(s.length * f))];
  const fps = (t) => +(1000 / t).toFixed(1);
  // Frame rate from frame times: the median frame, and the slow end (95th percentile frame time,
  // which is the 5th percentile frame rate).
  return { frames: s.length, medianFps: fps(q(0.5)), p5Fps: fps(q(0.95)), medianMs: +q(0.5).toFixed(2), p95Ms: +q(0.95).toFixed(2), worstMs: +s[s.length - 1].toFixed(2) };
}

export async function runFps({ renderer, scene, camera, world, seconds, ui, nextFrame }) {
  const { city } = world;
  // Render at 1080p regardless of the window: fixed internal size, the canvas is scaled by CSS.
  renderer.setPixelRatio(1);
  renderer.setSize(FPS_WIDTH, FPS_HEIGHT, false);
  camera.aspect = FPS_WIDTH / FPS_HEIGHT;
  camera.updateProjectionMatrix();

  // The street nearest the centre that runs north–south, in its northbound lane.
  const ns = city.streets.filter((s) => s.axis === 'z').sort((a, b) => Math.abs(a.pos) - Math.abs(b.pos))[0];
  const laneX = ns.pos + DIMS.lane / 2;
  const z0 = city.bounds.maxZ - 10, z1 = city.bounds.minZ + 10;
  const look = new THREE.Vector3();
  const pose = (t) => {
    if (t < 0.7) {
      const z = z0 + (z1 - z0) * (t / 0.7);
      camera.position.set(laneX, 1.5, z);
      look.set(laneX, 1.5, z - 50);
    } else {
      const a = ((t - 0.7) / 0.3) * Math.PI * 2;
      camera.position.set(Math.sin(a) * 380, 180, Math.cos(a) * 380);
      look.set(0, 0, 0);
    }
    camera.lookAt(look);
  };

  // Warm-up: shader compilation and first uploads are not part of the measurement.
  for (let i = 0; i < 20; i++) { pose(i / 40); renderer.render(scene, camera); await nextFrame(); }

  const street = [], above = [];
  let calls = 0, triangles = 0;
  const duration = seconds * 1000;
  const t0 = performance.now();
  let prev = t0;
  for (;;) {
    const now = await nextFrame();
    const t = (now - t0) / duration;
    if (t >= 1) break;
    const dt = now - prev;
    prev = now;
    pose(t);
    renderer.render(scene, camera);
    (t < 0.7 ? street : above).push(dt);
    calls = Math.max(calls, renderer.info.render.calls);
    triangles = Math.max(triangles, renderer.info.render.triangles);
    ui.progress('Képkocka-mérés', `${Math.floor(t * seconds)} / ${seconds} s, 1920 × 1080`, t);
  }

  // RGB-D capture at street level, looking along the street: the sensor's real workload in the city.
  const sensor = new RGBDCamera(renderer, scene, { width: 256, height: 160 });
  const pos = new THREE.Vector3(laneX, 1.5, 0), quat = new THREE.Quaternion();
  for (let i = 0; i < 10; i++) sensor.capture(pos, quat);
  const cap = [];
  for (let i = 0; i < 60; i++) {
    pos.z = z0 + (z1 - z0) * (i / 60);
    const t = performance.now();
    sensor.capture(pos, quat);
    cap.push(performance.now() - t);
  }
  const capStats = stats(cap);

  return {
    date: new Date().toISOString().slice(0, 10),
    gpu: gpuName(renderer),
    userAgent: navigator.userAgent,
    seed: world.seed,
    resolution: `${FPS_WIDTH}x${FPS_HEIGHT}`,
    seconds,
    all: stats([...street, ...above]),
    street: stats(street),
    above: stats(above),
    drawCalls: calls,
    triangles,
    capture: { size: '256x160', medianMs: capStats.medianMs, p95Ms: capStats.p95Ms },
  };
}

export function showFps(r, root) {
  const fmt = (n) => (n === null ? '–' : Number(n).toLocaleString('hu-HU'));
  const row = (name, s) => `<tr><th>${name}</th><td>${fmt(s.medianFps)}</td><td>${fmt(s.p5Fps)}</td><td>${fmt(s.medianMs)}</td><td>${fmt(s.p95Ms)}</td></tr>`;
  root.innerHTML = `
    <h1>Képkocka-mérés</h1>
    <p class="lead">${r.gpu} · ${r.resolution} · ${r.seconds} s · világ ${r.seed} · ${r.date}</p>
    <table>
      <thead><tr><th>Szakasz</th><th>Kép/mp<br><small>medián</small></th><th>Kép/mp<br><small>leglassabb 5%</small></th><th>Képidő ms<br><small>medián</small></th><th>Képidő ms<br><small>95. percentilis</small></th></tr></thead>
      <tbody>${row('Utcaszinten', r.street)}${row('Felülről', r.above)}${row('Összesen', r.all)}</tbody>
    </table>
    <dl class="stats">
      <div><dt>Rajzolási hívás</dt><dd>${fmt(r.drawCalls)}</dd></div>
      <div><dt>Háromszög</dt><dd>${fmt(r.triangles)}</dd></div>
      <div><dt>RGB-D felvétel a városban</dt><dd>${fmt(r.capture.medianMs)} ms</dd></div>
    </dl>
    <p class="lead">A böngésző a kijelző frissítési frekvenciájánál (60 vagy 120 Hz) nem rajzol gyorsabban. Az értékek a window.__app.fpsRun alatt is elérhetők.</p>
    <p><button type="button" id="fps-copy">Eredmények másolása (JSON)</button></p>`;
  const button = root.querySelector('#fps-copy');
  button.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(r, null, 2));
      button.textContent = 'Kimásolva';
    } catch {
      button.textContent = 'A másolás nem sikerült: lásd window.__app.fpsRun';
    }
  });
}
