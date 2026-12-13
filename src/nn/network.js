// A feed-forward network assembled from the layers in layers.js and one head from losses.js.
// Training is TinyCNN's: mini-batch SGD with momentum and a step size that falls linearly to
// 20 % of its start over the run (reference/felderito-dron/src/detector.js, TinyCNN.train).
//
// Example, the drone's detector:
//   new Network({
//     input: [16, 16, 3],
//     layers: [{ type: 'conv', filters: 8 }, { type: 'pool' },
//              { type: 'conv', filters: 16 }, { type: 'pool' },
//              { type: 'dense', units: classes }],
//     head: { type: 'softmax' },
//   }, mulberry32(seed));
//
// `relu` defaults to true on every layer except the last, which feeds the head.
//
// Scalar inputs beside an image (M5.3): `extras: n` puts n numbers after the image in each input
// vector, and a `concat` layer appends them to the features at that point. The driving network:
//   { input: [32, 32, 4], extras: 11,
//     layers: [conv/2, conv/2, { type: 'concat' }, dense 32, dense 2], head: { type: 'huber' } }

import { LAYERS } from './layers.js';
import { HEADS } from './losses.js';

const SAVE_FORMAT = 1;

export class Network {
  constructor(spec, rand) {
    if (typeof rand !== 'function') throw new Error('Network needs a seeded rand(), e.g. mulberry32(seed)');
    const { input, layers, extras = 0, head = { type: 'softmax' } } = spec;
    this.inputShape = input.slice();
    this.extras = extras;
    const imageSize = input[0] * input[1] * input[2];
    this.inputSize = imageSize + extras;
    this.layers = [];
    let shape = this.inputShape;
    layers.forEach((cfg, i) => {
      const Layer = LAYERS[cfg.type];
      if (!Layer) throw new Error(`unknown layer type "${cfg.type}"`);
      if (cfg.type === 'concat' && i === 0) throw new Error('concat cannot be the first layer');
      const layer = new Layer(shape, { relu: i < layers.length - 1, extras, extrasAt: imageSize, ...cfg });
      this.layers.push(layer);
      shape = layer.outShape;
    });
    this.outputSize = shape[0] * shape[1] * shape[2];
    const Head = HEADS[head.type];
    if (!Head) throw new Error(`unknown head type "${head.type}"`);
    this.head = new Head(this.outputSize, head);
    for (const layer of this.layers) layer.init(rand);

    // Gradient of the loss with respect to each layer's output, and momentum per parameter;
    // allocated here once so that training never allocates.
    this.d = this.layers.map((l) => new Float32Array(l.out.length));
    this.vel = this.layers.map((l) => l.params.map((p) => new Float32Array(p.length)));
  }

  /** Runs one sample starting at X[offset]; returns the head's output (probabilities or values). */
  forward(X, offset = 0) {
    const { layers } = this;
    layers[0].forward(X, offset);
    for (let i = 1; i < layers.length; i++) layers[i].forward(layers[i - 1].out, 0, X, offset);
    return this.head.forward(layers[layers.length - 1].out);
  }

  /**
   * Backpropagation for sample k (after forward): adds its gradients to each layer's gW/gb and
   * returns its loss. The first layer gets no input gradient, nobody needs it.
   */
  backward(X, offset, Y, k) {
    const { layers, d } = this, last = layers.length - 1;
    const loss = this.head.lossGrad(Y, k, d[last]);
    for (let i = last; i >= 0; i--) {
      const layer = layers[i], below = i > 0 ? layers[i - 1] : null;
      if (layer.type === 'pool' && below && below.type === 'conv') {
        // conv + pool in one step over the pool winners (the drone's sparse backward pass)
        const input = i === 1 ? X : layers[i - 2].out;
        below.backwardPooled(input, i === 1 ? offset : 0, layer, d[i], i === 1 ? null : d[i - 2]);
        i--;
        continue;
      }
      layer.backward(below ? below.out : X, below ? 0 : offset, d[i], below ? d[i - 1] : null);
    }
    return loss;
  }

  zeroGrad() {
    for (const layer of this.layers) for (const g of layer.grads) g.fill(0);
  }

  /**
   * Training loop. X holds one sample per inputSize values; Y holds a class index per sample
   * (softmax) or outputSize values per sample (huber). `onEpoch(epoch, meanLoss)` lets the page
   * update its progress bar between epochs. `rand` shuffles; pass a seeded one.
   */
  async train(X, Y, { epochs = 12, lr = 0.02, momentum = 0.9, batch = 16, rand, onEpoch } = {}) {
    if (typeof rand !== 'function') throw new Error('train() needs a seeded rand for shuffling');
    const n = Math.floor(X.length / this.inputSize);
    const order = Uint32Array.from({ length: n }, (_, i) => i);
    const { layers, vel, inputSize } = this;
    for (let epoch = 0; epoch < epochs; epoch++) {
      for (let i = n - 1; i > 0; i--) {                       // shuffle
        const j = Math.floor(rand() * (i + 1));
        const t = order[i]; order[i] = order[j]; order[j] = t;
      }
      const rate = lr * (1 - 0.8 * (epoch / epochs));         // slowly lower the step size
      let loss = 0;
      for (let start = 0; start < n; start += batch) {
        const end = Math.min(n, start + batch);
        this.zeroGrad();
        for (let s = start; s < end; s++) {
          const k = order[s], off = k * inputSize;
          this.forward(X, off);
          loss += this.backward(X, off, Y, k);
        }
        const step = rate / (end - start);
        for (let l = 0; l < layers.length; l++) {
          const params = layers[l].params, grads = layers[l].grads, v = vel[l];
          for (let p = 0; p < params.length; p++) {
            const w = params[p], g = grads[p], vp = v[p];
            for (let i = 0; i < w.length; i++) { vp[i] = momentum * vp[i] - step * g[i]; w[i] += vp[i]; }
          }
        }
      }
      if (onEpoch) await onEpoch(epoch + 1, n ? loss / n : 0);
    }
  }

  /** Fraction of samples whose most probable class is the label (classification only). */
  accuracy(X, Y) {
    const n = Math.floor(X.length / this.inputSize);
    let ok = 0;
    for (let k = 0; k < n; k++) {
      const p = this.forward(X, k * this.inputSize);
      let best = 0;
      for (let c = 1; c < p.length; c++) if (p[c] > p[best]) best = c;
      if (best === Y[k]) ok++;
    }
    return n ? ok / n : 0;
  }

  /** The architecture as plain data; save() stores it and load() compares against it. */
  spec() {
    const s = { input: this.inputShape.slice(), layers: this.layers.map((l) => l.config()), head: this.head.config() };
    if (this.extras) s.extras = this.extras;                // only when used, so older saves still match
    return s;
  }

  /** Weights as plain arrays (JSON-friendly). Rounding for storage is the caller's business. */
  save() {
    const params = [];
    for (const layer of this.layers) for (const p of layer.params) params.push(Array.from(p));
    return { format: SAVE_FORMAT, spec: this.spec(), params };
  }

  /** Loads weights from save(); throws, leaving the network unchanged, if anything does not fit. */
  load(data) {
    if (!data || data.format !== SAVE_FORMAT) throw new Error('load: unknown save format');
    const mine = JSON.stringify(this.spec()), theirs = JSON.stringify(data.spec);
    if (mine !== theirs) throw new Error(`load: architecture differs\n  have ${mine}\n  got  ${theirs}`);
    const targets = [];
    for (const layer of this.layers) for (const p of layer.params) targets.push(p);
    if (!Array.isArray(data.params) || data.params.length !== targets.length) throw new Error('load: wrong number of parameter arrays');
    targets.forEach((p, i) => {
      const src = data.params[i];
      if (!src || src.length !== p.length) throw new Error(`load: parameter ${i} has ${src && src.length} values, expected ${p.length}`);
      for (let j = 0; j < src.length; j++) if (!Number.isFinite(src[j])) throw new Error(`load: parameter ${i} holds a non-number`);
    });
    targets.forEach((p, i) => p.set(data.params[i]));
    for (const v of this.vel) for (const a of v) a.fill(0);
  }
}
