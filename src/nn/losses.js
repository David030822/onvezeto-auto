// Output heads: turn the last layer's raw output into the network's answer, and give the loss
// and its gradient with respect to that raw output for one sample.

/** Classification: softmax over the outputs, cross-entropy against a class index. */
export class SoftmaxCrossEntropy {
  constructor(n) {
    this.type = 'softmax';
    this.n = n;
    this.p = new Float32Array(n);
  }

  config() { return { type: 'softmax' }; }

  /** Fills and returns the class probabilities. */
  forward(z) {
    const { n, p } = this;
    let max = -Infinity;
    for (let c = 0; c < n; c++) { p[c] = z[c]; if (z[c] > max) max = z[c]; }
    let sum = 0;
    for (let c = 0; c < n; c++) { p[c] = Math.exp(p[c] - max); sum += p[c]; }
    for (let c = 0; c < n; c++) p[c] /= sum;
    return p;
  }

  /** Targets are class indices: Y[k]. The gradient of softmax + cross-entropy is p - onehot. */
  lossGrad(Y, k, d) {
    const { n, p } = this, target = Y[k];
    for (let c = 0; c < n; c++) d[c] = p[c] - (c === target ? 1 : 0);
    return -Math.log(p[target] + 1e-9);
  }
}

/**
 * Regression: identity output, Huber loss summed over the outputs. Quadratic within `delta` of
 * the target and linear beyond, so a few wild expert labels do not dominate the gradient.
 */
export class Huber {
  constructor(n, { delta = 1 } = {}) {
    this.type = 'huber';
    this.n = n; this.delta = delta;
    this.y = null;
  }

  config() { return { type: 'huber', delta: this.delta }; }

  forward(z) { this.y = z; return z; }

  /** Targets are n values per sample: Y[k * n + i]. */
  lossGrad(Y, k, d) {
    const { n, delta, y } = this, t = k * n;
    let loss = 0;
    for (let i = 0; i < n; i++) {
      const e = y[i] - Y[t + i], a = Math.abs(e);
      if (a <= delta) { loss += 0.5 * e * e; d[i] = e; } else { loss += delta * (a - 0.5 * delta); d[i] = e > 0 ? delta : -delta; }
    }
    return loss;
  }
}

export const HEADS = { softmax: SoftmaxCrossEntropy, huber: Huber };
