// Runs the driving network in a Web Worker (M5.3, #92): training, then one answer per new grid.
// A grid that arrives while the worker is still busy with the last one is skipped, as camera
// frames are for perception, so the answer is never more than one grid old. One input buffer goes
// back and forth (transferred, not copied).
import { INPUT_SIZE } from './inputs.js';

export class DrivingRunner {
  /** @param {string} workerCode  source of driving/worker.js (bundled by build.mjs) */
  constructor(workerCode) {
    const url = URL.createObjectURL(new Blob([workerCode], { type: 'text/javascript' }));
    this.worker = new Worker(url);
    URL.revokeObjectURL(url);
    this.worker.onmessage = (e) => this._message(e.data);
    this.worker.onerror = (e) => this._fail(new Error(e.message || 'driving worker failed'));
    this.waiters = [];
    this.inputs = new Float32Array(INPUT_SIZE);     // null while it is in the worker
    this.busy = false;
    this.ready = false;
    this.sent = 0; this.done = 0; this.dropped = 0; this.ms = 0;
    this.action = { steer: 0, speed: 0, id: 0 };
    this.onEpoch = null;
    this.onAction = null;
    this._resolveAct = null;
  }

  _message(m) {
    if (m.type === 'action') {
      this.inputs = m.inputs;
      this.busy = false;
      this.done++;
      this.ms = m.ms;
      const a = this.action;
      a.steer = m.steer; a.speed = m.speed; a.id = m.id;
      if (this.onAction) this.onAction(a);
      if (this._resolveAct) { const r = this._resolveAct; this._resolveAct = null; r(a); }
      return;
    }
    if (m.type === 'epoch') { if (this.onEpoch) this.onEpoch(m.epoch, m.loss, m.val); return; }
    if (m.type === 'error') { this._fail(new Error(m.error)); return; }
    const w = this.waiters.shift();
    if (w) w.resolve(m);
  }

  _fail(err) {
    this.busy = false;
    const w = this.waiters.shift();
    if (w) w.reject(err);
    else if (this.onError) this.onError(err);
  }

  _ask(msg, transfer = []) {
    return new Promise((resolve, reject) => {
      this.waiters.push({ resolve, reject });
      this.worker.postMessage(msg, transfer);
    });
  }

  /**
   * Trains; resolves with { weights, ms, samples, val }. The arrays are transferred (the caller
   * should not use them afterwards).
   */
  async train({ X, Y, Xv = null, Yv = null, epochs, lr, batch, seed, weights = null, onEpoch = null }) {
    this.onEpoch = onEpoch;
    const transfer = [X.buffer, Y.buffer];
    if (Xv) transfer.push(Xv.buffer, Yv.buffer);
    const r = await this._ask({ type: 'train', X, Y, Xv, Yv, epochs, lr, batch, seed, weights }, transfer);
    this.ready = true;
    return r;
  }

  async load(weights) { await this._ask({ type: 'load', weights }); this.ready = true; }

  /** Stops the worker (before a retrain starts a new one). */
  close() { this.worker.terminate(); this.ready = false; }

  /**
   * Sends one input vector, written by `fill(buffer)`, unless the worker is busy.
   * @returns {boolean} whether it was sent
   */
  submit(fill) {
    if (!this.ready || this.busy || !this.inputs) { if (this.ready) this.dropped++; return false; }
    fill(this.inputs);
    this.busy = true;
    this.sent++;
    const inputs = this.inputs;
    this.inputs = null;
    this.worker.postMessage({ type: 'act', id: this.sent, inputs }, [inputs.buffer]);
    return true;
  }

  /** Sends and waits for the answer (fast-forward runs). Resolves null if the worker is busy. */
  actNow(fill) {
    if (this.busy || !this.ready) return Promise.resolve(null);
    const p = new Promise((resolve) => { this._resolveAct = resolve; });
    this.submit(fill);
    return p;
  }

  dispose() { this.worker.terminate(); }
}
