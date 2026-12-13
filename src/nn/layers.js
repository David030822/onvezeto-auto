// Layers of the hand-written networks, generalised from the drone's TinyCNN
// (reference/felderito-dron/src/detector.js, convRelu / maxPool / the fully connected head).
//
// Every layer owns its output buffer and its gradient buffers, allocated once in the
// constructor, so the training loop never allocates. Shapes are [height, width, channels]
// and the data layout is the drone's: (y * width + x) * channels + c.
//
// No three.js here: the networks must run in a Web Worker and in Node tests.

/** Standard normal sample from two uniform draws (Box-Muller), in the order TinyCNN draws them. */
function gauss(rand) {
  return Math.sqrt(-2 * Math.log(rand() + 1e-9)) * Math.cos(2 * Math.PI * rand());
}

/**
 * He initialisation: std = sqrt(gain / fanIn), gain 2 in front of a ReLU and 1 for a linear
 * output layer. TinyCNN wrote the output layer as sqrt(2 / (2 * fanIn)), which is the same.
 */
function initWeights(W, fanIn, gain, rand) {
  const std = Math.sqrt(gain / fanIn);
  for (let i = 0; i < W.length; i++) W[i] = gauss(rand) * std;
}

/**
 * k x k convolution with zero padding ("same" for odd k), stride 1 or 2, fused with ReLU.
 * Weight layout: ((f * k + ky) * k + kx) * cin + c, as in the drone.
 */
export class Conv {
  constructor(inShape, { filters, size = 3, stride = 1, relu = true }) {
    if (stride !== 1 && stride !== 2) throw new Error(`conv: stride must be 1 or 2, got ${stride}`);
    if (size % 2 !== 1) throw new Error(`conv: kernel size must be odd, got ${size}`);
    const [h, w, c] = inShape;
    this.type = 'conv';
    this.inH = h; this.inW = w; this.cin = c;
    this.K = filters; this.k = size; this.stride = stride; this.pad = (size - 1) / 2; this.relu = relu;
    this.outH = Math.ceil(h / stride); this.outW = Math.ceil(w / stride);
    this.outShape = [this.outH, this.outW, filters];
    this.fanIn = size * size * c;
    this.W = new Float32Array(filters * this.fanIn); this.b = new Float32Array(filters);
    this.gW = new Float32Array(this.W.length); this.gb = new Float32Array(filters);
    this.out = new Float32Array(this.outH * this.outW * filters);
  }

  get params() { return [this.W, this.b]; }
  get grads() { return [this.gW, this.gb]; }
  config() { return { type: 'conv', filters: this.K, size: this.k, stride: this.stride, relu: this.relu }; }
  init(rand) { initWeights(this.W, this.fanIn, this.relu ? 2 : 1, rand); this.b.fill(0); }

  forward(input, off) {
    const { inH, inW, cin, K, k, stride, pad, outH, outW, W, b, out } = this;
    for (let y = 0; y < outH; y++) {
      for (let x = 0; x < outW; x++) {
        const o = (y * outW + x) * K;
        for (let f = 0; f < K; f++) out[o + f] = b[f];
        for (let ky = 0; ky < k; ky++) {
          const yy = y * stride + ky - pad;
          if (yy < 0 || yy >= inH) continue;
          for (let kx = 0; kx < k; kx++) {
            const xx = x * stride + kx - pad;
            if (xx < 0 || xx >= inW) continue;
            const ib = off + (yy * inW + xx) * cin;
            for (let f = 0; f < K; f++) {
              const wb = ((f * k + ky) * k + kx) * cin;
              let s = 0;
              for (let c = 0; c < cin; c++) s += W[wb + c] * input[ib + c];
              out[o + f] += s;
            }
          }
        }
        if (this.relu) for (let f = 0; f < K; f++) if (out[o + f] < 0) out[o + f] = 0;
      }
    }
  }

  /**
   * Adds this sample's weight gradients to gW/gb and, unless dIn is null (first layer), writes
   * the input gradient. Outputs with zero gradient or a dead ReLU are skipped. Behind a max-pool
   * only one output in four has a gradient at all, which is what keeps training as fast as
   * TinyCNN's backward pass that walked the pool winners directly.
   */
  backward(input, off, dOut, dIn) {
    const { inH, inW, cin, K, k, stride, pad, outH, outW, W, gW, gb, out, relu } = this;
    if (dIn) dIn.fill(0);
    for (let y = 0; y < outH; y++) {
      for (let x = 0; x < outW; x++) {
        const o = (y * outW + x) * K;
        for (let f = 0; f < K; f++) {
          const d = dOut[o + f];
          if (d === 0 || (relu && out[o + f] <= 0)) continue;
          gb[f] += d;
          for (let ky = 0; ky < k; ky++) {
            const yy = y * stride + ky - pad;
            if (yy < 0 || yy >= inH) continue;
            for (let kx = 0; kx < k; kx++) {
              const xx = x * stride + kx - pad;
              if (xx < 0 || xx >= inW) continue;
              const pb = (yy * inW + xx) * cin, ib = off + pb, wb = ((f * k + ky) * k + kx) * cin;
              if (dIn) {
                for (let c = 0; c < cin; c++) { gW[wb + c] += d * input[ib + c]; dIn[pb + c] += d * W[wb + c]; }
              } else {
                for (let c = 0; c < cin; c++) gW[wb + c] += d * input[ib + c];
              }
            }
          }
        }
      }
    }
  }
  /**
   * The same as pool.backward followed by backward, for a conv layer feeding a 2x2 max-pool:
   * walks the pool winners directly, as TinyCNN did, instead of scattering the pool gradient
   * into dOut and scanning it. Saves a fill and a scan of the conv output per layer and sample.
   */
  backwardPooled(input, off, pool, dPool, dIn) {
    const { inH, inW, cin, K, k, stride, pad, outW, W, gW, gb, relu } = this;
    const { winner } = pool, pooled = pool.out;
    if (dIn) dIn.fill(0);
    for (let j = 0; j < dPool.length; j++) {
      const d = dPool[j];
      if (d === 0 || (relu && pooled[j] <= 0)) continue;
      const ai = winner[j], f = ai % K, pos = (ai - f) / K, y = (pos / outW) | 0, x = pos - y * outW;
      gb[f] += d;
      for (let ky = 0; ky < k; ky++) {
        const yy = y * stride + ky - pad;
        if (yy < 0 || yy >= inH) continue;
        for (let kx = 0; kx < k; kx++) {
          const xx = x * stride + kx - pad;
          if (xx < 0 || xx >= inW) continue;
          const pb = (yy * inW + xx) * cin, ib = off + pb, wb = ((f * k + ky) * k + kx) * cin;
          if (dIn) {
            for (let c = 0; c < cin; c++) { gW[wb + c] += d * input[ib + c]; dIn[pb + c] += d * W[wb + c]; }
          } else {
            for (let c = 0; c < cin; c++) gW[wb + c] += d * input[ib + c];
          }
        }
      }
    }
  }
}

/** 2x2 max-pooling; remembers which input won, so the gradient goes back to it alone. */
export class MaxPool {
  constructor(inShape) {
    const [h, w, c] = inShape;
    this.type = 'pool';
    this.inW = w; this.C = c;
    this.outH = Math.floor(h / 2); this.outW = Math.floor(w / 2);
    this.outShape = [this.outH, this.outW, c];
    this.out = new Float32Array(this.outH * this.outW * c);
    this.winner = new Int32Array(this.out.length);       // index into the input, without offset
  }

  get params() { return []; }
  get grads() { return []; }
  config() { return { type: 'pool' }; }
  init() {}

  forward(a, off) {
    const { inW, C, outH, outW, out, winner } = this;
    for (let y = 0; y < outH; y++) {
      for (let x = 0; x < outW; x++) {
        for (let f = 0; f < C; f++) {
          let best = ((2 * y) * inW + 2 * x) * C + f, v = a[off + best];
          let i = best + C;                          if (a[off + i] > v) { v = a[off + i]; best = i; }
          i = ((2 * y + 1) * inW + 2 * x) * C + f;   if (a[off + i] > v) { v = a[off + i]; best = i; }
          i += C;                                    if (a[off + i] > v) { v = a[off + i]; best = i; }
          const o = (y * outW + x) * C + f;
          out[o] = v; winner[o] = best;
        }
      }
    }
  }

  backward(input, off, dOut, dIn) {
    if (!dIn) return;
    dIn.fill(0);
    const { winner } = this;
    for (let o = 0; o < dOut.length; o++) dIn[winner[o]] = dOut[o];
  }
}

/** Fully connected layer, optionally with ReLU. Weight layout: j * inputs + i (TinyCNN's W3). */
export class Dense {
  constructor(inShape, { units, relu = true }) {
    this.type = 'dense';
    this.F = inShape[0] * inShape[1] * inShape[2]; this.U = units; this.relu = relu;
    this.outShape = [1, 1, units];
    this.W = new Float32Array(units * this.F); this.b = new Float32Array(units);
    this.gW = new Float32Array(this.W.length); this.gb = new Float32Array(units);
    this.out = new Float32Array(units);
  }

  get params() { return [this.W, this.b]; }
  get grads() { return [this.gW, this.gb]; }
  config() { return { type: 'dense', units: this.U, relu: this.relu }; }
  init(rand) { initWeights(this.W, this.F, this.relu ? 2 : 1, rand); this.b.fill(0); }

  forward(input, off) {
    const { F, U, W, b, out } = this;
    for (let j = 0; j < U; j++) {
      let s = b[j];
      const w = j * F;
      for (let i = 0; i < F; i++) s += W[w + i] * input[off + i];
      out[j] = this.relu && s < 0 ? 0 : s;
    }
  }

  backward(input, off, dOut, dIn) {
    const { F, U, W, gW, gb, out, relu } = this;
    if (dIn) dIn.fill(0);
    for (let j = 0; j < U; j++) {
      const d = dOut[j];
      if (d === 0 || (relu && out[j] <= 0)) continue;
      gb[j] += d;
      const w = j * F;
      if (dIn) {
        for (let i = 0; i < F; i++) { gW[w + i] += d * input[off + i]; dIn[i] += d * W[w + i]; }
      } else {
        for (let i = 0; i < F; i++) gW[w + i] += d * input[off + i];
      }
    }
  }
}

/**
 * Appends the network's scalar inputs to the feature map below it (M5.3): the driving network
 * reads a grid through its convolutions, then speed, the next turn, the light and the gap join
 * the flattened features in front of the dense layers. The scalars sit in the input vector right
 * after the grid (Network spec `extras`), so the layer reads them from the network input X, which
 * Network.forward hands every layer. No parameters; the gradient of the grid features passes
 * through, the scalars' own gradient is dropped (they are inputs, nothing learns them).
 */
export class Concat {
  constructor(inShape, { extras, extrasAt }) {
    if (!(extras > 0)) throw new Error('concat: the network spec needs extras > 0');
    this.type = 'concat';
    this.F = inShape[0] * inShape[1] * inShape[2]; this.E = extras; this.at = extrasAt;
    this.outShape = [1, 1, this.F + extras];
    this.out = new Float32Array(this.F + extras);
  }

  get params() { return []; }
  get grads() { return []; }
  config() { return { type: 'concat' }; }
  init() {}

  forward(input, off, X, xOff) {
    const { F, E, at, out } = this;
    for (let i = 0; i < F; i++) out[i] = input[off + i];
    for (let i = 0; i < E; i++) out[F + i] = X[xOff + at + i];
  }

  backward(input, off, dOut, dIn) {
    if (!dIn) return;
    for (let i = 0; i < this.F; i++) dIn[i] = dOut[i];
  }
}

export const LAYERS = { conv: Conv, pool: MaxPool, dense: Dense, concat: Concat };
