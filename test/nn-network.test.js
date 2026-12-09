// save/load, reproducibility, learning on a toy problem, and the no-three rule for src/nn/.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Network } from '../src/nn/index.js';
import { mulberry32, tinySpec } from './helpers/reference.js';

test('save() round-trips through JSON and load() restores the outputs', () => {
  const a = new Network(tinySpec(3), mulberry32(1)), b = new Network(tinySpec(3), mulberry32(2));
  const X = Float32Array.from({ length: 768 }, mulberry32(3));
  const pa = Array.from(a.forward(X, 0));
  b.load(JSON.parse(JSON.stringify(a.save())));
  assert.deepEqual(Array.from(b.forward(X, 0)), pa);
});

test('load() refuses a different architecture or wrong lengths and leaves the weights alone', () => {
  const a = new Network(tinySpec(3), mulberry32(1));
  const before = Float32Array.from(a.layers[0].W);
  const other = new Network(tinySpec(3, 8, 12), mulberry32(1)).save();
  assert.throws(() => a.load(other), /architecture differs/);
  const broken = a.save(); broken.params[2] = broken.params[2].slice(1);
  assert.throws(() => a.load(broken), /parameter 2/);
  const nan = a.save(); nan.params[5][0] = null;
  assert.throws(() => a.load(nan), /non-number/);
  assert.throws(() => a.load({ format: 99 }), /format/);
  assert.deepEqual(a.layers[0].W, before);
});

test('the same seeds give bit-identical training', async () => {
  const run = async () => {
    const net = new Network(tinySpec(3), mulberry32(5)), r = mulberry32(6);
    const X = Float32Array.from({ length: 50 * 768 }, r), Y = Uint8Array.from({ length: 50 }, () => Math.floor(r() * 3));
    await net.train(X, Y, { epochs: 2, rand: mulberry32(7) });
    return net.save().params;
  };
  assert.deepEqual(await run(), await run());
});

test('a network needs a seeded rand', () => {
  assert.throws(() => new Network(tinySpec(3)), /rand/);
});

test('classification and regression learn a toy problem', async () => {
  const r = mulberry32(8), n = 300;
  // bright left half -> class 1, bright right half -> class 0; regression target: the brightness gap
  const X = new Float32Array(n * 6 * 6), Y = new Uint8Array(n), T = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    const left = r(), right = r();
    Y[k] = left > right ? 1 : 0; T[k] = left - right;
    for (let y = 0; y < 6; y++) for (let x = 0; x < 6; x++) X[k * 36 + y * 6 + x] = (x < 3 ? left : right) + (r() - 0.5) * 0.1;
  }
  const layers = [{ type: 'conv', filters: 4 }, { type: 'pool' }, { type: 'dense', units: 8 }];
  const cls = new Network({ input: [6, 6, 1], layers: [...layers, { type: 'dense', units: 2 }], head: { type: 'softmax' } }, mulberry32(9));
  await cls.train(X, Y, { epochs: 30, rand: mulberry32(10) });
  assert.ok(cls.accuracy(X, Y) > 0.9, `accuracy ${cls.accuracy(X, Y)}`);

  const reg = new Network({ input: [6, 6, 1], layers: [...layers, { type: 'dense', units: 1 }], head: { type: 'huber' } }, mulberry32(9));
  const losses = [];
  await reg.train(X, T, { epochs: 30, lr: 0.01, rand: mulberry32(10), onEpoch: (e, l) => losses.push(l) });
  assert.ok(losses.at(-1) < losses[0] * 0.2, `loss ${losses[0]} -> ${losses.at(-1)}`);
});

test('src/nn/ imports nothing but its own files', () => {
  const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'nn');
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.js'))) {
    for (const [, spec] of readFileSync(join(dir, f), 'utf8').matchAll(/(?:import|from)\s*\(?\s*['"]([^'"]+)['"]/g)) {
      assert.ok(spec.startsWith('./'), `${f} imports ${spec}`);
    }
  }
});
