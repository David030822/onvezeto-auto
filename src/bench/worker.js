// Web Worker side of the benchmark: runs the same layer-library measurement off the main thread.
// build.mjs bundles this file into a string (import from 'worker:…'), and the page starts it from
// a Blob URL, which also works when the page is opened from file://.
import { runNnBench } from './nn-bench.js';

self.onmessage = async (e) => {
  try {
    self.postMessage({ ok: true, result: await runNnBench(e.data) });
  } catch (err) {
    self.postMessage({ ok: false, error: String(err && err.message ? err.message : err) });
  }
};
