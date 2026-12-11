// The #bench mode of the page (issue #14): measures in the real browser what PLAN.md §4 only
// estimated from Node. Layer library on the main thread, in one Web Worker and in several workers
// at once; RGB-D capture at 256 × 160 (two render passes and read-back). Results go on the page
// and on window.__app.bench; `npm run test:browser -- bench` prints them.
import * as THREE from 'three';
import { runNnBench, BENCH_NETS } from './nn-bench.js';
import workerCode from 'worker:./worker.js';
import { RGBDCamera } from '../sensors/rgbd.js';
import { mulberry32 } from '../noise.js';

// Workload sizes from PLAN.md §4, used to turn rates into the times that matter.
const LOAD = {
  windowsPerFrame: 300,          // perception: sliding windows per camera frame
  perceptionSamples: 20000 * 12, // perception training: patches × epochs
  drivingSamples: 6000 * 15,     // driving training: frames × epochs
};

function startWorker() {
  const url = URL.createObjectURL(new Blob([workerCode], { type: 'text/javascript' }));
  const worker = new Worker(url);
  URL.revokeObjectURL(url);
  return worker;
}

function inWorker(worker, options) {
  return new Promise((resolve, reject) => {
    worker.onmessage = (e) => (e.data.ok ? resolve(e.data.result) : reject(new Error(e.data.error)));
    worker.onerror = (e) => reject(new Error(e.message || 'worker failed'));
    worker.postMessage(options);
  });
}

// A city-sized load for the sensor test until M1 exists: ~2,000 instanced blocks (buildings,
// cars, kerbs) in one draw call per kind, Lambert, inside the placeholder's fog.
function addStressLoad(group, seed) {
  const r = mulberry32(seed);
  const material = new THREE.MeshLambertMaterial({ color: 0xb8b0a4 });
  const kinds = [
    { n: 200, size: [14, 1, 14], h: [6, 40], spread: 350 },   // buildings
    { n: 90, size: [1.9, 1.6, 4.5], h: [1, 1], spread: 300 },  // cars
    { n: 1700, size: [0.3, 0.15, 6], h: [1, 1], spread: 300 }, // kerb segments
  ];
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), s = new THREE.Vector3();
  const meshes = [];
  for (const k of kinds) {
    const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(...k.size), material, k.n);
    mesh.frustumCulled = false;                // as in the drone (CLAUDE.md)
    for (let i = 0; i < k.n; i++) {
      const h = k.h[0] + r() * (k.h[1] - k.h[0]);
      let x, z;
      do { x = (r() - 0.5) * 2 * k.spread; z = (r() - 0.5) * 2 * k.spread; } while (Math.hypot(x, z) < 12);
      p.set(x, (k.size[1] * h) / 2, z);
      q.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, Math.floor(r() * 4) * Math.PI / 2);
      s.set(1, h, 1);
      mesh.setMatrixAt(i, m.compose(p, q, s));
    }
    group.add(mesh);
    meshes.push(mesh);
  }
  const remove = () => {
    for (const mesh of meshes) { group.remove(mesh); mesh.geometry.dispose(); mesh.dispose(); }
    material.dispose();
  };
  return { remove, instances: kinds.reduce((a, k) => a + k.n, 0) };
}

function captureTimes(sensor, frames) {
  const pos = new THREE.Vector3(0, 1.6, 10);          // driver's eye height, 10 m from the box
  const quat = new THREE.Quaternion();                  // looking down -z, at the box
  for (let i = 0; i < 10; i++) sensor.capture(pos, quat);   // warm-up: shader compile, buffers
  const ms = [];
  for (let i = 0; i < frames; i++) {
    const t = performance.now();
    sensor.capture(pos, quat);
    ms.push(performance.now() - t);
  }
  ms.sort((a, b) => a - b);
  const mean = ms.reduce((a, b) => a + b, 0) / ms.length;
  return { median: +ms[ms.length >> 1].toFixed(2), p90: +ms[Math.floor(ms.length * 0.9)].toFixed(2), mean: +mean.toFixed(2) };
}

export function gpuName(renderer) {
  const gl = renderer.getContext();
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
}

/** Runs the whole benchmark; `ui.progress(title, detail, fraction)` reports each step. */
export async function runBench({ renderer, scene, world, state, ui, nextFrame }) {
  const threads = Math.max(1, Math.min(4, navigator.hardwareConcurrency || 1));
  const bench = {
    date: new Date().toISOString().slice(0, 10),
    userAgent: navigator.userAgent,
    cores: navigator.hardwareConcurrency || null,
    gpu: gpuName(renderer),
    nets: Object.fromEntries(Object.entries(BENCH_NETS).map(([k, v]) => [k, v.note])),
  };
  state.bench = bench;

  ui.progress('Mérés: hálózat, fő szál', 'Előre lépések és tanítás a fő szálon', 0.05);
  await nextFrame();
  bench.mainThread = await runNnBench();

  ui.progress('Mérés: hálózat, Web Worker', 'Ugyanez egy háttérszálon', 0.3);
  await nextFrame();
  const one = startWorker();
  bench.worker = await inWorker(one, {});
  one.terminate();

  ui.progress(`Mérés: ${threads} párhuzamos Worker`, 'Az észlelő háló tanítása egyszerre több szálon', 0.55);
  await nextFrame();
  const many = Array.from({ length: threads }, startWorker);
  const t0 = performance.now();
  const each = await Promise.all(many.map((w) => inWorker(w, { only: ['perception'] })));
  many.forEach((w) => w.terminate());
  bench.parallel = {
    workers: threads,
    perceptionForward: each.reduce((a, r) => a + r.perception.forward, 0),
    perceptionTrain: each.reduce((a, r) => a + r.perception.train, 0),
    seconds: +((performance.now() - t0) / 1000).toFixed(1),
  };

  ui.progress('Mérés: RGB-D kamera', '256 × 160, két renderelés és visszaolvasás képkockánként', 0.8);
  await nextFrame();
  const sensor = new RGBDCamera(renderer, scene, { width: 256, height: 160 });
  bench.sensor = { size: '256x160', placeholder: captureTimes(sensor, 60) };
  const load = addStressLoad(world.group, 2026);
  bench.sensor.stress = captureTimes(sensor, 60);
  renderer.info.reset();                               // count one colour pass, off screen
  renderer.setRenderTarget(sensor.colorTarget);
  renderer.render(scene, sensor.camera);
  renderer.setRenderTarget(null);
  bench.sensor.stressScene = { instances: load.instances, drawCalls: renderer.info.render.calls, triangles: renderer.info.render.triangles };
  load.remove();
  sensor.dispose();

  // What the rates mean for the plan (PLAN.md §4).
  const w = bench.worker;
  bench.derived = {
    perceptionFrameMs: +((LOAD.windowsPerFrame / w.perception.forward) * 1000).toFixed(1),
    perceptionTrainSeconds1: +(LOAD.perceptionSamples / w.perception.train).toFixed(0),
    perceptionTrainSecondsN: +(LOAD.perceptionSamples / bench.parallel.perceptionTrain).toFixed(0),
    drivingStepMs: +(1000 / w.driving.forward).toFixed(2),
    drivingTrainSeconds1: +(LOAD.drivingSamples / w.driving.train).toFixed(0),
  };
  return bench;
}

/** Renders the results as a table in the page (Hungarian UI). */
export function showBench(bench, root) {
  const fmt = (n) => Number(n).toLocaleString('hu-HU');
  const rows = Object.keys(BENCH_NETS).map((k) => `
    <tr><th>${k}</th>
      <td>${fmt(bench.mainThread[k].forward)}</td><td>${fmt(bench.mainThread[k].train)}</td>
      <td>${fmt(bench.worker[k].forward)}</td><td>${fmt(bench.worker[k].train)}</td></tr>`).join('');
  const d = bench.derived, s = bench.sensor;
  root.innerHTML = `
    <h1>Teljesítménymérés</h1>
    <p class="lead">${bench.gpu} · ${bench.cores ?? '?'} mag · ${bench.date}</p>
    <table>
      <thead><tr><th>Háló</th><th>Előre/mp<br><small>fő szál</small></th><th>Tanítás minta/mp<br><small>fő szál</small></th><th>Előre/mp<br><small>Worker</small></th><th>Tanítás minta/mp<br><small>Worker</small></th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
    <dl class="stats">
      <div><dt>Észlelés, 300 ablak</dt><dd>${fmt(d.perceptionFrameMs)} ms</dd></div>
      <div><dt>Észlelő háló tanítása</dt><dd>${fmt(d.perceptionTrainSeconds1)} s / ${fmt(d.perceptionTrainSecondsN)} s</dd></div>
      <div><dt>Vezető háló, egy lépés</dt><dd>${fmt(d.drivingStepMs)} ms</dd></div>
      <div><dt>Vezető háló tanítása</dt><dd>${fmt(d.drivingTrainSeconds1)} s</dd></div>
      <div><dt>RGB-D felvétel (üres jelenet)</dt><dd>${fmt(s.placeholder.median)} ms</dd></div>
      <div><dt>RGB-D felvétel (~2000 objektum)</dt><dd>${fmt(s.stress.median)} ms</dd></div>
    </dl>
    <p class="lead">Tanítás: egy szálon / ${bench.parallel.workers} párhuzamos Workerrel. Az értékek a window.__app.bench alatt is elérhetők.</p>
    <p><button type="button" id="bench-copy">Eredmények másolása (JSON)</button></p>`;
  const button = root.querySelector('#bench-copy');
  button.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(bench, null, 2));
      button.textContent = 'Kimásolva';
    } catch {
      button.textContent = 'A másolás nem sikerült: lásd window.__app.bench';
    }
  });
}
