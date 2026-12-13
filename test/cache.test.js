// Weight cache (M5.6, #95): encoding round trip, version and shape checks, and the cache's
// behaviour on a stand-in store (IndexedDB itself is exercised by the browser test).
import test from 'node:test';
import assert from 'node:assert/strict';
import { WeightCache, encodeWeights, decodeWeights, whyUnusable, paramSizes, WEIGHTS_VERSION, CACHE_KEY } from '../src/train/cache.js';
import { perceptionNet } from '../src/perception/net.js';
import { drivingNet } from '../src/driving/net.js';
import { mulberry32 } from '../src/noise.js';

const nets = () => ({ perception: perceptionNet(mulberry32(5)), driving: drivingNet(mulberry32(6)) });
const shapes = (n) => {
  const specs = {}, sizes = {};
  for (const k in n) { specs[k] = n[k].spec(); sizes[k] = paramSizes(n[k]); }
  return { specs, sizes };
};
const setOf = (n) => ({ version: WEIGHTS_VERSION, networks: { perception: encodeWeights(n.perception.save()), driving: encodeWeights(n.driving.save()) } });

function memoryStore() {
  const m = new Map();
  return { m, get: async (k) => m.get(k) ?? null, put: async (k, v) => { m.set(k, structuredClone(v)); return true; }, delete: async (k) => { m.delete(k); return true; } };
}

test('encoded weights load back into a fresh network and give the same outputs (float32)', () => {
  const a = nets(), b = { perception: perceptionNet(mulberry32(99)), driving: drivingNet(mulberry32(98)) };
  const set = setOf(a);
  for (const k of ['perception', 'driving']) {
    b[k].load(decodeWeights(set.networks[k]));
    const pa = a[k].save().params, pb = b[k].save().params;
    let worst = 0;
    pa.forEach((p, i) => p.forEach((v, j) => { worst = Math.max(worst, Math.abs(v - pb[i][j])); }));
    assert.ok(worst < 1e-6, `${k}: worst difference ${worst}`);
  }
  const bytes = JSON.stringify(set).length;
  console.log(`  both networks encoded: ${(bytes / 1024).toFixed(0)} KB`);
  assert.ok(bytes < 300 * 1024);
});

test('whyUnusable: version, missing network, architecture and array size', () => {
  const n = nets(), { specs, sizes } = shapes(n), set = setOf(n);
  assert.equal(whyUnusable(set, specs, sizes), null);
  assert.match(whyUnusable({ ...set, version: WEIGHTS_VERSION - 1 }, specs, sizes), /version/);
  assert.match(whyUnusable({ ...set, networks: { perception: set.networks.perception } }, specs, sizes), /no driving/);
  const otherSpec = { ...set, networks: { ...set.networks, driving: { ...set.networks.driving, spec: { ...set.networks.driving.spec, extras: 3 } } } };
  assert.match(whyUnusable(otherSpec, specs, sizes), /architecture/);
  const short = { ...set, networks: { ...set.networks, driving: { ...set.networks.driving, params: set.networks.driving.params.map((p, i) => (i === 0 ? p.slice(0, 8) : p)) } } };
  assert.match(whyUnusable(short, specs, sizes), /wrong size/);
  assert.equal(whyUnusable(null, specs, sizes), 'none');
});

test('the cache keeps a set, ignores and removes a stale version, and works without storage', async () => {
  const n = nets(), { specs, sizes } = shapes(n), store = memoryStore(), cache = new WeightCache(store);
  assert.equal(await cache.load(specs, sizes), null);
  assert.equal(cache.why, 'none');
  assert.equal(await cache.save({ networks: setOf(n).networks, created: 'now' }), true);
  const got = await cache.load(specs, sizes);
  assert.ok(got && got.created === 'now' && got.version === WEIGHTS_VERSION);
  // An older version in storage: ignored, and removed so the next save starts clean.
  store.m.set(CACHE_KEY, { ...store.m.get(CACHE_KEY), version: WEIGHTS_VERSION + 1 });
  assert.equal(await cache.load(specs, sizes), null);
  assert.match(cache.why, /version/);
  assert.equal(store.m.has(CACHE_KEY), false);
  // No storage at all (IndexedDB missing or refused): nothing loads, saving reports false.
  const none = new WeightCache(null);
  assert.equal(await none.load(specs, sizes), null);
  assert.equal(await none.save({ networks: {} }), false);
  // A store that throws behaves like no storage.
  const broken = new WeightCache({ get: async () => { throw new Error('denied'); }, put: async () => { throw new Error('quota'); }, delete: async () => {} });
  assert.equal(await broken.load(specs, sizes), null);
  assert.equal(await broken.save({ networks: {} }), false);
});

test('the bundled weights fit the networks and this version', async () => {
  const { default: bundled } = await import('../src/weights/bundled.js');
  const { specs, sizes } = shapes(nets());
  if (bundled === null) { console.log('  no bundled weights yet (npm run pretrain)'); return; }
  assert.equal(whyUnusable(bundled, specs, sizes), null);
  console.log(`  bundled: seed ${bundled.seed}, ${bundled.created}, ${JSON.stringify(bundled.report.driving.validation)}`);
});
