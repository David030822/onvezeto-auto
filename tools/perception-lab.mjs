// Offline perception tuning (#77), step 2: trains a variant of the perception network on dumped
// training views and scores it on dumped drive frames, the same way #perception does, in Node and
// without rendering. Each variant takes 5–12 minutes instead of a full browser run. Dev tool only.
//   node tools/perception-lab.mjs '{"depthCh":1,"bg":12,"hard":24,"probe":200,"hardRounds":2,"epochs":16}'
// Options (cfg below): bg, hard, probe, cap, jitter, epochs, hardRounds, threshold, evalTicks,
// depthCh (RGB-D patches; the app's default since #77), save/load (weights), diag (miss reasons), lightDiag.
// It mirrors src/train/perception.js but mines hard negatives over all stored views; the browser
// run (#perception) is the number that counts.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
const R = new URL('../src', import.meta.url).href;
const LAB = process.env.LAB_DIR || 'lab-data';
const { makeWindows, extractPatch, extractRgbdPatch, WIDE_SCALES, NARROW_SCALES, PATCH_INPUTS } = await import(`${R}/perception/windows.js`);
const { detect } = await import(`${R}/perception/detect.js`);
const { labelWindow } = await import(`${R}/truth/label.js`);
const { perceptionNet, PERCEPTION_SPEC } = await import(`${R}/perception/net.js`);
const { Network } = await import(`${R}/nn/index.js`);
const { PerceptionScore } = await import(`${R}/truth/score.js`);
const { Tracker } = await import(`${R}/perception/tracker.js`);
const { CLASSES } = await import(`${R}/perception/classes.js`);
const { mulberry32 } = await import(`${R}/noise.js`);

const cfg = { bg: 6, hard: 8, hardRounds: 1, probe: 60, cap: [0, 4, 8, 8, 8, 8], jitter: 2, epochs: 12, lr: 0.02, threshold: 0.9, views: 1200, evalTicks: 2000, scales: null, ...JSON.parse(process.argv[2] || '{}') };
const CH = cfg.depthCh ? 4 : 3, PIN = 256 * CH;
const SC = { wide: cfg.wideScales || WIDE_SCALES, narrow: cfg.narrowScales || NARROW_SCALES };
const rand = mulberry32(7);

function loadItems(dir, kind) {
  const metas = JSON.parse(readFileSync(`${dir}/meta.json`, 'utf8'));
  return metas.map((m, i) => ({ ...m, i, dir }));
}
const rgbaOf = (it) => new Uint8Array(readFileSync(`${it.dir}/${it.i}.rgba`));
const depthOf = (it) => { const b = readFileSync(`${it.dir}/${it.i}.depth`); return new Float32Array(b.buffer, b.byteOffset, b.byteLength / 4); };

const views = loadItems(`${LAB}/views`).slice(0, cfg.views);
const frames = loadItems(`${LAB}/frames`);
const winCache = {};
const windowsFor = (cam, w, h) => winCache[cam] || (winCache[cam] = makeWindows(w, h, SC[cam]));

// The app's patches: colour only (the drone's) or RGB-D (since #77).
function patchOf(rgba, depth, W, H, win, out, off, flip) {
  if (CH === 3) extractPatch(rgba, W, H, win, out, off, flip);
  else extractRgbdPatch(rgba, depth, W, H, win, out, off, flip);
}
// --- dataset ---
const patches = [], labels = [], viewOf = [];
function addPatch(rgba, depth, W, H, win, label, v, flip) {
  const p = new Float32Array(PIN);
  patchOf(rgba, depth, W, H, win, p, 0, flip);
  patches.push(p); labels.push(label); viewOf.push(v);
}
function collect(vs, net) {
  const probe = new Float32Array(PIN);
  for (const v of vs) {
    const rgba = rgbaOf(v), depth = CH === 4 ? depthOf(v) : null, W = v.width, H = v.height;
    const visible = v.visible.map(([cls, px, py, size]) => ({ cls, px, py, size }));
    const bg = [], pos = [];
    for (const win of windowsFor(v.camera, W, H)) {
      const l = labelWindow(win, visible, 0);
      if (l > 0) pos.push({ win, l }); else if (l === 0) bg.push(win);
    }
    if (!net) {
      for (const g of visible) {
        if (g.cls < 2) continue;
        for (const sc of SC[v.camera]) {
          if (g.size < sc.win * 0.35 || g.size > sc.win * 1.3) continue;
          for (let k = 0; k < cfg.jitter; k++) {
            const x = Math.round(g.px - sc.win / 2 + (rand() - 0.5) * sc.stride), y = Math.round(g.py - sc.win / 2 + (rand() - 0.5) * sc.stride);
            if (x < 0 || y < 0 || x + sc.win > W || y + sc.win > H) continue;
            const win = { x, y, win: sc.win, stride: sc.stride };
            if (labelWindow(win, visible, 0) === g.cls) pos.push({ win, l: g.cls });
          }
        }
      }
      const taken = [0, 0, 0, 0, 0, 0];
      pos.sort(() => rand() - 0.5);
      for (const { win, l } of pos) { if (++taken[l] > cfg.cap[l]) continue; addPatch(rgba, depth, W, H, win, l, v.i, false); addPatch(rgba, depth, W, H, win, l, v.i, true); }
      for (let k = 0; k < cfg.bg && bg.length; k++) addPatch(rgba, depth, W, H, bg.splice(Math.floor(rand() * bg.length), 1)[0], 0, v.i, rand() < 0.5);
    } else {
      // hard negatives
      let hard = 0;
      const order = bg.slice().sort(() => rand() - 0.5).slice(0, cfg.probe);
      for (const win of order) {
        if (hard >= cfg.hard) break;
        patchOf(rgba, depth, W, H, win, probe, 0, false);
        if (net.forward(probe, 0)[0] < 0.5) { addPatch(rgba, depth, W, H, win, 0, v.i, false); hard++; }
      }
    }
  }
}
function pack(pick) {
  const idx = []; for (let k = 0; k < labels.length; k++) if (pick(viewOf[k])) idx.push(k);
  const X = new Float32Array(idx.length * PIN), y = new Uint8Array(idx.length);
  idx.forEach((k, n) => { X.set(patches[k], n * PIN); y[n] = labels[k]; });
  return { X, y };
}
const t0 = Date.now();
const spec = JSON.parse(JSON.stringify(PERCEPTION_SPEC)); spec.input = [16, 16, CH];
if (cfg.f1) spec.layers[0].filters = cfg.f1; if (cfg.f2) spec.layers[2].filters = cfg.f2;
const net = new Network(spec, mulberry32(2026));
if (cfg.load && existsSync(cfg.load)) net.load(JSON.parse(readFileSync(cfg.load, 'utf8')));
else {
const first = Math.round(views.length * 0.55);
collect(views.slice(0, first), null);
const half = Math.ceil(cfg.epochs / 2);
let d = pack((v) => v % 6 !== 0);
await net.train(d.X, d.y, { epochs: half, lr: cfg.lr, rand });
collect(views.slice(first), null);
for (let r = 0; r < cfg.hardRounds; r++) collect(views, net);
d = pack((v) => v % 6 !== 0);
await net.train(d.X, d.y, { epochs: cfg.epochs - half, lr: cfg.lr, rand });
const counts = CLASSES.map((_, c) => labels.filter((l) => l === c).length);
console.log('train', ((Date.now() - t0) / 1000).toFixed(0), 's, samples', labels.length, counts.join('/'));
if (cfg.save) writeFileSync(cfg.save, JSON.stringify(net.save()));
}

// --- eval ---
const score = new PerceptionScore(CLASSES);
const trk = new Tracker(), tracks = [];
const byTick = new Map();
for (const f of frames) { if (!byTick.has(f.tick)) byTick.set(f.tick, []); byTick.get(f.tick).push(f); }
let n = 0;
const thr = cfg.threshold;
const diag = {};
for (const [tick, fs] of byTick) {
  if (n++ >= cfg.evalTicks) break;
  const seen = new Map(), preds = [];
  let eye = null;
  for (const f of fs) {
    const frame = { width: f.width, height: f.height, rgba: rgbaOf(f), depth: depthOf(f), tanHalf: f.tanHalf, matrix: f.matrix };
    const hits = detect(net, frame, windowsFor(f.camera, f.width, f.height), { threshold: thr });
    const truth = f.truth.map(([cls, x, z, dd, id]) => ({ cls, x, z, d: dd, id }));
    const e = { x: f.eye[0], z: f.eye[2] };
    if (f.camera === 'wide') eye = e;
    score.addFrame(truth, hits, e);
    if (cfg.diag) for (const t of truth) {
      if (t.cls > 2 || t.d > 30) continue;
      let best = null, bd = 1e9;
      for (const h of hits) { const dd = Math.hypot(h.wx - t.x, h.wz - t.z); if (dd < bd) { bd = dd; best = h; } }
      const key = `${CLASSES[t.cls]} ${cfg.diag > 1 ? Math.floor(t.d / 5) * 5 + 'm ' + f.camera : (t.d < 15 ? 'near' : 'mid')} -> ${!best || bd > 6 ? 'nothing within 6 m' : (best.cls === t.cls ? (bd < 2.8 + 0.05 * t.d ? 'ok' : 'same class, off ' + Math.min(6, Math.ceil(bd)) + ' m') : 'as ' + CLASSES[best.cls])}`;
      diag[key] = (diag[key] || 0) + 1;
      if (cfg.diag > 2 && best && best.cls === t.cls && bd < 6) { const rp = Math.hypot(best.wx - e.x, best.wz - e.z); const k2 = `err ${CLASSES[t.cls]} ${Math.floor(t.d / 5) * 5}m range ${Math.round((rp - t.d) * 2) / 2} lat ${Math.round((bd ** 2 - (rp - t.d) ** 2) ** 0.5)}`; diag[k2] = (diag[k2] || 0) + 1; }
    }
    for (const t of truth) if (!seen.has(t.id)) seen.set(t.id, t);
    trk.update(hits, tick * 0.1);
    for (const h of hits) preds.push({ cls: h.cls, x: h.wx, z: h.wz, cam: f.camera, win: h.win, score: h.score });
  }
  const all = [...seen.values()];
  score.addTracks(all, trk.confirmed(tick * 0.1, tracks), eye);
  score.addLightTick(all.filter((v) => v.cls >= 3), preds);
  if (cfg.lightDiag) for (const o of all) if (o.cls >= 3 && o.d >= 15 && o.d < 30) {
    const near = preds.filter((p) => p.cls >= 3 && Math.hypot(p.x - o.x, p.z - o.z) < 6).map((p) => `${CLASSES[p.cls]}@${Math.hypot(p.x - o.x, p.z - o.z).toFixed(1)}m/${p.cam}/${p.win}/${p.score.toFixed(2)}`);
    const inCams = fs.filter((f) => f.truth.some((t) => t[4] === o.id)).map((f) => f.camera);
    console.log('LD tick', tick, 'id', o.id, CLASSES[o.cls], o.d.toFixed(1), 'cams', inCams.join(','), '->', near.join(' ') || 'none');
  }
}
const r = score.report();
console.log(JSON.stringify(cfg), '\nEXIT', JSON.stringify(r.exit));
console.log('lights', r.lights.map((l) => `${l.band}: ${l.accuracy}% (${l.right}/${l.wrongState}/${l.missed})`).join(' | '));
for (const t of ['detections', 'tracks']) for (const c of r[t]) console.log(t.padEnd(10), c.cls.padEnd(12), c.bands.map((x) => `${x.band}: n${x.truth} R${x.recall} P${x.precision}`).join(' | '));
if (cfg.diag) console.log(Object.entries(diag).sort().map(([k, v]) => `${k}: ${v}`).join('\n'));
console.log('total', ((Date.now() - t0) / 1000).toFixed(0), 's');
