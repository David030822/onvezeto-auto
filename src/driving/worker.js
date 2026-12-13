// Driving Web Worker (M5.3, #92): trains the driving network and runs it, off the main thread so
// the 3D view stays smooth (PLAN.md §3). Started from a Blob URL like the perception worker
// (build.mjs, 'worker:' imports), so it also works from file://. Imports only nn/ and driving/.
//
// Messages in, and what comes back:
//   { type: 'train', X, Y, Xv, Yv, epochs, lr, batch, seed, weights? }
//       → { type: 'epoch', epoch, loss, val } per epoch (val: evaluateDriving on Xv, Yv),
//         then { type: 'trained', weights, ms, samples, val }.
//   { type: 'load', weights }  → { type: 'loaded' }
//   { type: 'act', id, inputs } → { type: 'action', id, steer, speed, ms, inputs }
//       inputs (one INPUT_SIZE vector) is transferred both ways, so nothing is allocated per step.
import { mulberry32 } from '../noise.js';
import { drivingNet, act, evaluateDriving } from './net.js';

let net = null;
const out = { steer: 0, speed: 0 };

self.onmessage = async (e) => {
  const m = e.data;
  try {
    if (m.type === 'train') {
      const rand = mulberry32(m.seed);
      net = drivingNet(rand);
      if (m.weights) net.load(m.weights);
      const t0 = performance.now();
      await net.train(m.X, m.Y, {
        epochs: m.epochs, lr: m.lr, batch: m.batch, rand,
        onEpoch: (epoch, loss) => self.postMessage({ type: 'epoch', epoch, loss, val: m.Xv ? evaluateDriving(net, m.Xv, m.Yv) : null }),
      });
      const ms = performance.now() - t0;
      self.postMessage({ type: 'trained', weights: net.save(), ms, samples: m.Y.length / 2, val: m.Xv ? evaluateDriving(net, m.Xv, m.Yv) : null });
    } else if (m.type === 'load') {
      if (!net) net = drivingNet(mulberry32(1));
      net.load(m.weights);
      self.postMessage({ type: 'loaded' });
    } else if (m.type === 'act') {
      const t0 = performance.now();
      act(net, m.inputs, 0, out);
      self.postMessage({ type: 'action', id: m.id, steer: out.steer, speed: out.speed, ms: performance.now() - t0, inputs: m.inputs }, [m.inputs.buffer]);
    }
  } catch (err) {
    self.postMessage({ type: 'error', error: String(err && err.message ? err.message : err) });
  }
};
