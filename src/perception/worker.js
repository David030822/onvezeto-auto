// Perception Web Worker (M4.4): trains the perception network and runs the detector on camera
// frames, off the main thread so the 3D view stays smooth. The page starts it from a Blob URL
// (build.mjs, 'worker:' imports), which also works from file://. It imports only nn/ and
// perception/ and the frame geometry of sensors/frame.js: no three.js, no ground truth.
//
// Messages in, and what comes back:
//   { type: 'train', X, y, epochs, lr, seed, weights? }  → { type: 'epoch', epoch, loss } per epoch,
//       then { type: 'trained', weights, ms, samples }. Starts from `weights` when given.
//   { type: 'load', weights }                            → { type: 'loaded' }
//   { type: 'detect', id, camera, frame, threshold }     → { type: 'detections', id, camera, hits, ms, frame }
//       frame = { width, height, rgba, depth, tanHalf, matrix }; its buffers are transferred both
//       ways so that nothing is copied or allocated per frame.
import { mulberry32 } from '../noise.js';
import { perceptionNet } from './net.js';
import { detect } from './detect.js';
import { makeWindows, WIDE_SCALES, NARROW_SCALES } from './windows.js';
import { CLASS_HEIGHTS } from './classes.js';

let net = null;
const windows = {};
const SCALES = { wide: WIDE_SCALES, narrow: NARROW_SCALES };

function windowsFor(camera, w, h) {
  const key = `${camera}${w}x${h}`;
  return windows[key] || (windows[key] = makeWindows(w, h, SCALES[camera]));
}

self.onmessage = async (e) => {
  const m = e.data;
  try {
    if (m.type === 'train') {
      const rand = mulberry32(m.seed);
      if (!net) net = perceptionNet(rand);
      if (m.weights) net.load(m.weights);
      const t0 = performance.now();
      await net.train(m.X, m.y, {
        epochs: m.epochs, lr: m.lr, rand,
        onEpoch: (epoch, loss) => self.postMessage({ type: 'epoch', epoch, loss }),
      });
      self.postMessage({ type: 'trained', weights: net.save(), ms: performance.now() - t0, samples: m.y.length });
    } else if (m.type === 'load') {
      if (!net) net = perceptionNet(mulberry32(1));
      net.load(m.weights);
      self.postMessage({ type: 'loaded' });
    } else if (m.type === 'detect') {
      const f = m.frame;
      const t0 = performance.now();
      const hits = net ? detect(net, f, windowsFor(m.camera, f.width, f.height), { threshold: m.threshold, heights: CLASS_HEIGHTS }) : [];
      const ms = performance.now() - t0;
      self.postMessage({ type: 'detections', id: m.id, camera: m.camera, hits, ms, frame: f }, [f.rgba.buffer, f.depth.buffer]);
    }
  } catch (err) {
    self.postMessage({ type: 'error', error: String(err && err.message ? err.message : err) });
  }
};
