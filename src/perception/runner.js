// Runs perception in Web Workers (M4.4), one per camera: each camera sends a frame every 100 ms
// and a worker needs about 100 ms for ~300 windows on David's Mac (PLAN.md §4), so the two cameras
// cannot share one. A camera whose worker is still busy skips that frame rather than queueing it,
// so detections are never more than one frame old.
//
// Frames go to the workers in buffers that are transferred, not copied, and come back with the
// detections: two sets per camera, allocated once.

/**
 * Least probability of the winning class for a detection, per class (background, car, pedestrian,
 * red, yellow, green). 0.6 rather than the drone's 0.9: in the #77 tuning it lifted car recall
 * within 30 m from 26% to 46% per frame, and the tracker's confirm-after-three-hits rule removes
 * most of the extra false ones. Pedestrians keep 0.85: at 0.6 the network saw about four that
 * were not there within 30 m at any time; 0.85 cost 5 points of tracked recall in the lab
 * (tools/perception-lab.mjs) and halved the false ones at 15–30 m.
 * David's test round (2026-12-14, #120): empty boxes all over the HUD. With the bundled weights
 * (version 3) and the height bands, #perception-stored on seed 2026 (120 s): cars 0.6 → 0.8 cut
 * the false car tracks at 15–30 m from 705 to 202 with the same tracked recall (86.8%);
 * pedestrians 0.85 → 0.95 cut their false tracks within 30 m from 1,017 to 643, for 63.9% →
 * 61.1% tracked recall within 30 m. Close pedestrians in the path still stop the car through
 * the depth image, whatever the class.
 */
export const DETECT_THRESHOLD = Object.freeze([1, 0.8, 0.95, 0.6, 0.6, 0.6]);

export class PerceptionRunner {
  /**
   * @param {string} workerCode  source of perception/worker.js (bundled by build.mjs)
   * @param {string[]} cameras   one worker per camera name
   * @param {{threshold?: number | number[]}} [options]  one for all classes or one per class
   */
  constructor(workerCode, cameras, { threshold = DETECT_THRESHOLD } = {}) {
    this.threshold = threshold;
    this.cameras = cameras;
    this.lanes = {};
    const url = URL.createObjectURL(new Blob([workerCode], { type: 'text/javascript' }));
    for (const name of cameras) {
      const worker = new Worker(url);
      const lane = { worker, busy: false, spare: [], sent: 0, done: 0, dropped: 0, ms: 0, hits: [], pose: { t: 0, x: 0, z: 0, heading: 0 }, sentPose: { t: 0, x: 0, z: 0, heading: 0 }, waiters: [] };
      worker.onmessage = (e) => this._message(name, e.data);
      worker.onerror = (e) => this._fail(name, new Error(e.message || 'perception worker failed'));
      this.lanes[name] = lane;
    }
    URL.revokeObjectURL(url);
    this.ready = false;
  }

  /** Stops the workers (before a retrain starts new ones). */
  close() {
    for (const name of this.cameras) this.lanes[name].worker.terminate();
    this.ready = false;
    this.onDetections = null;
  }

  _message(name, m) {
    const lane = this.lanes[name];
    if (m.type === 'detections') {
      lane.busy = false;
      lane.spare.push(m.frame);
      lane.done++;
      lane.ms = m.ms;
      lane.hits = m.hits;
      const p = lane.pose, s = lane.sentPose;
      p.t = s.t; p.x = s.x; p.z = s.z; p.heading = s.heading;
      if (this.onDetections) this.onDetections(name, m.hits, lane);
      if (lane.resolveHits) { const r = lane.resolveHits; lane.resolveHits = null; r(m.hits); }
      return;
    }
    if (m.type === 'epoch') { if (lane.onEpoch) lane.onEpoch(m.epoch, m.loss); return; }
    if (m.type === 'error') { this._fail(name, new Error(m.error)); return; }
    const w = lane.waiters.shift();
    if (w) w.resolve(m);
  }

  _fail(name, err) {
    const lane = this.lanes[name];
    lane.busy = false;
    const w = lane.waiters.shift();
    if (w) w.reject(err);
    else if (this.onError) this.onError(err);
  }

  _ask(name, msg, transfer = []) {
    const lane = this.lanes[name];
    return new Promise((resolve, reject) => {
      lane.waiters.push({ resolve, reject });
      lane.worker.postMessage(msg, transfer);
    });
  }

  /**
   * Trains in the first camera's worker; resolves with { weights, ms, samples }. X and y are
   * transferred (the caller should not use them afterwards).
   */
  train({ X, y, epochs, lr = 0.02, seed, weights = null, onEpoch }) {
    const name = this.cameras[0];
    this.lanes[name].onEpoch = onEpoch;
    return this._ask(name, { type: 'train', X, y, epochs, lr, seed, weights }, [X.buffer, y.buffer]);
  }

  /** Loads the weights into every worker. */
  async load(weights) {
    await Promise.all(this.cameras.map((name) => this._ask(name, { type: 'load', weights })));
    this.ready = true;
  }

  /**
   * Sends a camera frame for detection unless that camera's worker is busy.
   * @param {string} name  camera
   * @param {{width, height, rgba, depth, tanHalf, matrix}} cam  copied into a transfer buffer
   * @param {{t, x, z, heading}} pose  where the car was when the frame was taken
   * @returns {boolean} whether it was sent
   */
  submit(name, cam, pose) {
    const lane = this.lanes[name];
    if (!this.ready) return false;
    if (lane.busy) { lane.dropped++; return false; }
    let f = lane.spare.pop();
    if (!f || f.rgba.length !== cam.rgba.length) {
      f = { width: cam.width, height: cam.height, rgba: new Uint8Array(cam.rgba.length), depth: new Float32Array(cam.depth.length), tanHalf: cam.tanHalf, matrix: new Float64Array(16) };
    }
    f.rgba.set(cam.rgba); f.depth.set(cam.depth);
    const m = cam.matrix;
    for (let i = 0; i < 16; i++) f.matrix[i] = m[i];
    f.tanHalf = cam.tanHalf;
    const s = lane.sentPose;
    s.t = pose.t; s.x = pose.x; s.z = pose.z; s.heading = pose.heading;
    lane.busy = true;
    lane.sent++;
    lane.worker.postMessage({ type: 'detect', id: lane.sent, camera: name, frame: f, threshold: this.threshold }, [f.rgba.buffer, f.depth.buffer]);
    return true;
  }

  /**
   * Sends a frame and resolves with its detections (fast-forward runs that wait for every frame,
   * such as the M4 exit run). Resolves null if the camera's worker is busy.
   */
  detectNow(name, cam, pose) {
    const lane = this.lanes[name];
    if (lane.busy || !this.ready) return Promise.resolve(null);
    const p = new Promise((resolve) => { lane.resolveHits = resolve; });
    this.submit(name, cam, pose);
    return p;
  }

  dispose() { for (const name of this.cameras) this.lanes[name].worker.terminate(); }
}
