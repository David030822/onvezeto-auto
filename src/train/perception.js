// Self-labelled training data for the perception network (M4.3). The simulator knows where every
// car, pedestrian and signal head is, so it can label the windows of any camera view itself.
// Ported from the drone (reference/felderito-dron/src/main.js: randomTrainingPose, collectDataset,
// packDataset) and re-aimed at the city:
//   - views are taken from the road, at the height and heading of the car's own cameras, with a
//     little jitter, instead of from the air;
//   - each view is aimed at one class, chosen evenly, so the rare classes (yellow lights,
//     pedestrians) are not drowned out by parked cars;
//   - light views set the signals to the state they want, and use the narrow camera unless the
//     head is close, where the wide camera sees it larger.
// The rest is the drone's method: the commonest class is capped per view, positives are added
// flipped, background windows are sampled, a second round adds hard negatives, and the
// validation split is by view, not by patch.
//
// train/ is where both sides meet (CLAUDE.md, Layout): it reads ground truth through src/truth/
// and produces inputs for the network in src/perception/.
import { CLASS, CLASSES } from '../perception/classes.js';
import { PATCH_INPUTS, extractPatch, makeWindows, WIDE_SCALES, NARROW_SCALES } from '../perception/windows.js';
import { labelWindow } from '../truth/label.js';
import { visibleObjects } from '../truth/visible.js';
import { sceneObjects } from '../truth/objects.js';
import { pointAt } from '../world/lanes.js';
import { CYCLE } from '../sim/lights.js';

export const DATASET = Object.freeze({
  views: 1200,                // full run; #dataset-quick uses `quickViews`
  quickViews: 120,
  capPerClass: [0, 4, 8, 8, 8, 8],   // positives of each class per view (before flipping): parked
                                     // cars line every street, the others are rarer
  jitterCrops: 2,            // extra windows per rare object, shifted off the grid (see below)
  background: 6,             // random background windows per view
  hard: 8,                   // hard negatives per view in the mining round
  valEvery: 6,               // every sixth view is validation
  closeLight: 13,            // m: nearer than this a light view uses the wide camera
  advance: 0.7,              // simulated seconds between views, so traffic and people move on
  // What a view is aimed at, and how often.
  aims: Object.freeze([['car', 0.15], ['pedestrian', 0.17], ['red', 0.18], ['amber', 0.18], ['green', 0.18], ['random', 0.14]]),
});

const DEG = Math.PI / 180;
const AIM_CLASS = { car: CLASS.car, pedestrian: CLASS.pedestrian, red: CLASS.red, amber: CLASS.yellow, green: CLASS.green };
const BAND = { car: [4, 45], pedestrian: [4, 35] };   // distances at which windows fit them (m)

/** Points along every road lane, every 3 m: where a training camera may stand. */
export function roadSamples(graph, step = 3) {
  const out = [];
  for (const lane of graph.lanes) {
    if (lane.kind !== 'road') continue;
    for (let s = 1; s < lane.length - 1; s += step) {
      const p = pointAt(lane, s);
      out.push({ x: p.x, z: p.z, heading: p.heading, lane: lane.id, s });
    }
  }
  return out;
}

function wrap(a) { return Math.atan2(Math.sin(a), Math.cos(a)); }
function pickAim(rand) {
  let u = rand();
  for (const [aim, w] of DATASET.aims) { if ((u -= w) < 0) return aim; }
  return 'random';
}

/**
 * Picks one training view: where the camera stands, which camera, and the light time.
 * @param {() => number} rand
 * @param {{samples: object[], graph: object, cars: object[], people: object[], heads: object[], lights: object}} w
 */
export function trainingPose(rand, w) {
  const aim = pickAim(rand);
  const jitter = (rand() - 0.5) * 0.2, lateral = (rand() - 0.5) * 1.4;
  let t = rand() * CYCLE;
  if (aim === 'car' || aim === 'pedestrian') {
    const pool = aim === 'car' ? w.cars : w.people;
    const o = pool[Math.floor(rand() * pool.length)];
    const [lo, hi] = BAND[aim];
    const d = lo + rand() * (hi - lo);
    // A road point at about that distance that has the object within 30° of its heading.
    let best = null, bestErr = Infinity;
    for (let k = 0; k < w.samples.length; k += 1 + Math.floor(rand() * 3)) {
      const p = w.samples[k];
      const dx = o.x - p.x, dz = o.z - p.z, dist = Math.hypot(dx, dz);
      if (Math.abs(wrap(Math.atan2(dz, dx) - p.heading)) > 30 * DEG) continue;
      const err = Math.abs(dist - d);
      if (err < bestErr) { best = p; bestErr = err; }
    }
    if (best && bestErr < 8) return { aim, camera: 'wide', x: best.x, z: best.z, heading: best.heading + jitter, lateral, t, target: o };
  } else if (aim !== 'random') {
    // A vehicle signal head, seen from its own lane, with the signals set to the wanted state.
    const heads = w.heads.filter((h) => h.lane !== undefined);
    const hd = heads[Math.floor(rand() * heads.length)];
    const lane = w.graph.lanes[hd.lane];
    const d = 4 + rand() * 56;
    const p = pointAt(lane, Math.max(0.5, lane.stopS - d));
    const dist = Math.hypot(hd.x - p.x, hd.z - p.z);
    const t0 = rand() * CYCLE;
    for (let k = 0; k < CYCLE * 2; k++) {
      const tk = t0 + k * 0.5;
      if (w.lights.signalState(hd.lane, tk) === aim) { t = tk; break; }
    }
    return { aim, camera: dist < DATASET.closeLight ? 'wide' : 'narrow', x: p.x, z: p.z, heading: p.heading + jitter * 0.5, lateral: lateral * 0.5, t, target: hd };
  }
  const p = w.samples[Math.floor(rand() * w.samples.length)];
  return { aim: 'random', camera: rand() < 0.5 ? 'wide' : 'narrow', x: p.x, z: p.z, heading: p.heading + jitter, lateral, t };
}

/**
 * Collects labelled windows.
 * @param {object} ctx
 * @param {import('../sensors/rig.js').SensorRig} ctx.rig  its cameras take the views
 * @param {object} ctx.graph  lane graph
 * @param {() => {cars, people, heads, lights}} ctx.truth  the simulator's objects now
 * @param {(t: number) => void} ctx.setLightTime  shows the signals as at time t
 * @param {(seconds: number) => void} ctx.advance  runs traffic and people on, meshes included
 * @param {() => Promise<void>} [ctx.yieldFrame]  lets the page draw (progress)
 * @param {(views: number, total: number, samples: number) => void} [ctx.onProgress]
 * @param {object} dataset  { patches, labels, viewOf } to append to (a new one if omitted)
 * @param {{rand: () => number, first: number, count: number, total: number, miningNet?: object}} run
 */
export async function collectDataset(ctx, dataset, { rand, first, count, total, miningNet = null }) {
  const { rig, graph } = ctx;
  const windows = {
    wide: makeWindows(rig.cams.wide.width, rig.cams.wide.height, WIDE_SCALES),
    narrow: makeWindows(rig.cams.narrow.width, rig.cams.narrow.height, NARROW_SCALES),
  };
  const scales = { wide: WIDE_SCALES, narrow: NARROW_SCALES };
  const samples = ctx.samples || (ctx.samples = roadSamples(graph));
  const probe = new Float32Array(PATCH_INPUTS);
  const { patches, labels, viewOf } = dataset;
  const t0 = performance.now();
  for (let i = first; i < first + count; i++) {
    const truth = ctx.truth();
    const pose = trainingPose(rand, { samples, graph, ...truth });
    ctx.setLightTime(pose.t);
    rig.captureAt(pose.camera, pose.x, pose.z, pose.heading, pose.lateral);
    const cam = rig.cams[pose.camera];
    const W = cam.width, H = cam.height;
    const add = (win, label, flip) => {
      const p = new Float32Array(PATCH_INPUTS);
      extractPatch(cam.rgba, W, H, win, p, 0, flip);
      patches.push(p); labels.push(label); viewOf.push(i);
    };
    const objects = sceneObjects({ ...truth, t: pose.t }, cam.camera.position);
    const visible = visibleObjects(cam, objects, { minZ: 2.5, maxZ: 90 });
    const st = dataset.stats[pose.aim] || (dataset.stats[pose.aim] = { views: 0, seen: 0, positives: 0 });
    st.views++;
    const want = AIM_CLASS[pose.aim];
    if (want !== undefined && visible.some((v) => v.cls === want)) st.seen++;
    if (ctx.onView) ctx.onView(pose, cam, visible, objects);
    const background = [], positive = [];
    for (const win of windows[pose.camera]) {
      const label = labelWindow(win, visible, CLASS.background);
      if (label > 0) positive.push({ win, label });
      else if (label === 0) background.push(win);
    }
    // Rare objects (pedestrians, lights) get extra windows centred on them with a small random
    // shift: a grid window is up to half a stride off an object's centre, so these are the same
    // kind of patch the detector will see, just more of them. labelWindow() checks each one.
    for (const v of visible) {
      if (v.cls < CLASS.pedestrian) continue;
      for (const sc of scales[pose.camera]) {
        if (v.size < sc.win * 0.35 || v.size > sc.win * 1.3) continue;
        for (let k = 0; k < DATASET.jitterCrops; k++) {
          const x = Math.round(v.px - sc.win / 2 + (rand() - 0.5) * sc.stride);
          const y = Math.round(v.py - sc.win / 2 + (rand() - 0.5) * sc.stride);
          if (x < 0 || y < 0 || x + sc.win > W || y + sc.win > H) continue;
          const win = { x, y, win: sc.win, stride: sc.stride };
          if (labelWindow(win, visible, CLASS.background) === v.cls) positive.push({ win, label: v.cls });
        }
      }
    }
    // Cap each class per view (parked cars line every street), in a random order.
    const taken = new Array(CLASSES.length).fill(0);
    shuffle(positive, rand);
    for (const { win, label } of positive) {
      if (++taken[label] > DATASET.capPerClass[label]) continue;
      if (label === want) st.positives++;
      add(win, label, false); add(win, label, true);
    }
    if (miningNet) {
      let hard = 0;
      for (const win of background) {
        if (hard >= DATASET.hard) break;
        extractPatch(cam.rgba, W, H, win, probe, 0);
        if (miningNet.forward(probe, 0)[0] < 0.5) { add(win, 0, false); hard++; }
      }
    }
    for (let k = 0; k < DATASET.background && background.length; k++) {
      const j = Math.floor(rand() * background.length);
      add(background.splice(j, 1)[0], 0, rand() < 0.5);
    }
    ctx.advance(DATASET.advance);
    if (ctx.onProgress && (i % 10 === 0 || i === first + count - 1)) {
      ctx.onProgress(i + 1, total, patches.length);
      if (ctx.yieldFrame) await ctx.yieldFrame();
    }
  }
  return (performance.now() - t0) / 1000;
}

function shuffle(a, rand) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const x = a[i]; a[i] = a[j]; a[j] = x;
  }
}

export function newDataset() { return { patches: [], labels: [], viewOf: [], stats: {} }; }

/**
 * Packs the patches into training and validation arrays, split by view so near-identical patches
 * never sit on both sides. Also counts each class and hashes the data (FNV-1a over the labels and
 * the patch values), so a test can check that the same seed gives the same dataset.
 */
export function packDataset({ patches, labels, viewOf }) {
  const pack = (pick) => {
    const idx = [];
    for (let k = 0; k < labels.length; k++) if (pick(viewOf[k])) idx.push(k);
    const X = new Float32Array(idx.length * PATCH_INPUTS), y = new Uint8Array(idx.length);
    idx.forEach((k, n) => { X.set(patches[k], n * PATCH_INPUTS); y[n] = labels[k]; });
    const counts = CLASSES.map((_, c) => idx.filter((k) => labels[k] === c).length);
    return { X, y, counts };
  };
  const train = pack((v) => v % DATASET.valEvery !== 0), val = pack((v) => v % DATASET.valEvery === 0);
  let h = 0x811c9dc5;
  const mix = (v) => { h ^= v; h = Math.imul(h, 0x01000193) >>> 0; };
  for (const part of [train, val]) {
    for (const l of part.y) mix(l);
    const bits = new Uint32Array(part.X.buffer);
    for (let i = 0; i < bits.length; i++) mix(bits[i]);
  }
  return { train, val, hash: h.toString(16).padStart(8, '0') };
}
