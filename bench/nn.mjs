// Throughput of the layer library against the drone's TinyCNN on the same machine (issue #11).
// Same architecture, random inputs, one thread. Runs alternate between the two implementations
// so that clock and thermal drift hit both equally; the median of the rounds is reported.
//   node bench/nn.mjs [rounds]
import { Network } from '../src/nn/index.js';
import { loadTinyCNN, mulberry32, tinySpec } from '../test/helpers/reference.js';

const { TinyCNN, INPUTS } = await loadTinyCNN();
const rounds = Number(process.argv[2] || 7), CLASSES = 4, N = 2000;
const r = mulberry32(1);
const X = Float32Array.from({ length: N * INPUTS }, r);
const Y = Uint8Array.from({ length: N }, () => Math.floor(r() * CLASSES));

const make = {
  TinyCNN: () => new TinyCNN(CLASSES, mulberry32(2)),
  library: () => new Network(tinySpec(CLASSES), mulberry32(2)),
};

function forwardRate(net) {
  const t = performance.now();
  for (let rep = 0; rep < 3; rep++) for (let k = 0; k < N; k++) net.forward(X, k * INPUTS);
  return (3 * N) / ((performance.now() - t) / 1000);
}

async function trainRate(net) {
  const t = performance.now();
  await net.train(X, Y, { epochs: 2, rand: mulberry32(3) });
  return (2 * N) / ((performance.now() - t) / 1000);
}

const results = { TinyCNN: { fwd: [], train: [] }, library: { fwd: [], train: [] } };
for (const name of Object.keys(make)) { forwardRate(make[name]()); await trainRate(make[name]()); }  // warm up the JIT
for (let i = 0; i < rounds; i++) {
  for (const name of i % 2 ? ['library', 'TinyCNN'] : ['TinyCNN', 'library']) {
    results[name].fwd.push(forwardRate(make[name]()));
    results[name].train.push(await trainRate(make[name]()));
  }
}
const median = (a) => a.slice().sort((x, y) => x - y)[a.length >> 1];
const row = (name) => ({ fwd: median(results[name].fwd), train: median(results[name].train) });
const ref = row('TinyCNN'), lib = row('library');
console.log(`node ${process.version}, ${process.arch}, ${rounds} rounds, median`);
console.log(`              forward/s   train samples/s`);
for (const [name, v] of [['TinyCNN', ref], ['library', lib]]) console.log(`${name.padEnd(12)} ${v.fwd.toFixed(0).padStart(10)} ${v.train.toFixed(0).padStart(17)}`);
console.log(`library/TinyCNN  ${(lib.fwd / ref.fwd * 100).toFixed(1)} %  ${(lib.train / ref.train * 100).toFixed(1)} %`);
