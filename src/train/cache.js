// Weights between visits (M5.6, #95). Ported from the drone's saveNetwork() / loadNetwork()
// (reference/felderito-dron/src/main.js, lines 240–260): a versioned key, rounding, a shape check,
// and training as the fallback whenever anything does not fit. Two changes: the weights are kept
// as float32 in base64 (rounding to float32 instead of to 5 decimals: a quarter of the size of the
// drone's JSON numbers), and they live in IndexedDB, which holds the 40,000 numbers of both
// networks comfortably and can be missing or refused without stopping the page.
//
// The same encoded set is what `npm run pretrain` compiles into the bundle (src/weights/bundled.js),
// so the page needs no fetch() and still opens by double-click.

/**
 * Bump when weights trained before would no longer mean the same thing: a change to the sensors'
 * encoding, the input layout, the classes or the training labels. A cached or bundled set with
 * another version is ignored. (The architecture is checked separately, from the networks' specs.)
 */
export const WEIGHTS_VERSION = 3;   // 2: pull-away samples weighted (M5.7); 3: lamps lit during DAgger drives
export const CACHE_KEY = 'onvezeto-auto-weights';

function toBase64(f32) {
  const u = new Uint8Array(f32.buffer, f32.byteOffset, f32.byteLength);
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
  return btoa(s);
}

function fromBase64(b64) {
  const s = atob(b64), u = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i);
  return new Float32Array(u.buffer);
}

/** Network.save() output → the stored form (float32, base64). */
export function encodeWeights(saved) {
  return { format: saved.format, spec: saved.spec, params: saved.params.map((p) => toBase64(Float32Array.from(p))) };
}

/** The stored form → what Network.load() takes. */
export function decodeWeights(enc) {
  return { format: enc.format, spec: enc.spec, params: enc.params.map(fromBase64) };
}

/**
 * Whether a stored set can be used: the right version, and for every network named in `specs`
 * weights whose architecture and array sizes match. Network.load() checks the same again.
 * @param {object|null} set     { version, networks: { name: encoded } }
 * @param {Record<string, object>} specs  name → Network.spec()
 * @param {Record<string, number[]>} sizes  name → parameter array lengths
 * @returns {string|null} why it cannot be used, or null when it can
 */
export function whyUnusable(set, specs, sizes) {
  if (!set || typeof set !== 'object') return 'none';
  if (set.version !== WEIGHTS_VERSION) return `version ${set.version}, expected ${WEIGHTS_VERSION}`;
  for (const name of Object.keys(specs)) {
    const enc = set.networks && set.networks[name];
    if (!enc) return `no ${name} weights`;
    if (JSON.stringify(enc.spec) !== JSON.stringify(specs[name])) return `${name}: architecture differs`;
    const want = sizes[name];
    if (!Array.isArray(enc.params) || enc.params.length !== want.length) return `${name}: wrong number of arrays`;
    for (let i = 0; i < want.length; i++) {
      if (typeof enc.params[i] !== 'string' || (enc.params[i].length * 3) / 4 - (enc.params[i].endsWith('==') ? 2 : enc.params[i].endsWith('=') ? 1 : 0) !== want[i] * 4) return `${name}: array ${i} has the wrong size`;
    }
  }
  return null;
}

/**
 * IndexedDB as a key-value store, or null where there is none. Every call resolves, to null on
 * any failure (private windows, storage turned off, quota): the page then trains instead.
 */
export function indexedDbStore(name = 'onvezeto-auto') {
  if (typeof indexedDB === 'undefined') return null;
  const open = () => new Promise((resolve) => {
    try {
      const req = indexedDB.open(name, 1);
      req.onupgradeneeded = () => req.result.createObjectStore('kv');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch { resolve(null); }
  });
  const run = async (mode, fn) => {
    const db = await open();
    if (!db) return null;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction('kv', mode), req = fn(tx.objectStore('kv'));
        tx.oncomplete = () => { db.close(); resolve(req.result === undefined ? true : req.result); };
        tx.onerror = tx.onabort = () => { db.close(); resolve(null); };
      } catch { db.close(); resolve(null); }
    });
  };
  return {
    get: (key) => run('readonly', (s) => s.get(key)),
    put: (key, value) => run('readwrite', (s) => s.put(value, key)),
    delete: (key) => run('readwrite', (s) => s.delete(key)),
  };
}

export class WeightCache {
  /** @param {{get: Function, put: Function, delete: Function}|null} store  indexedDbStore() or a stand-in */
  constructor(store) { this.store = store; this.why = null; }

  /** The cached set if it fits `specs` / `sizes` (see whyUnusable), else null; a stale one is removed. */
  async load(specs, sizes) {
    if (!this.store) { this.why = 'no storage'; return null; }
    let set = null;
    try { set = await this.store.get(CACHE_KEY); } catch { set = null; }
    this.why = whyUnusable(set, specs, sizes);
    if (this.why) {
      if (set) try { await this.store.delete(CACHE_KEY); } catch { /* left for the next save to replace */ }
      return null;
    }
    return set;
  }

  /** Stores a set ({ networks, ... }) under the current version; resolves to whether it was kept. */
  async save(set) {
    if (!this.store) return false;
    try { return !!(await this.store.put(CACHE_KEY, { ...set, version: WEIGHTS_VERSION })); } catch { return false; }
  }
}

/** Parameter array lengths of a network, for whyUnusable(). */
export function paramSizes(net) {
  const sizes = [];
  for (const layer of net.layers) for (const p of layer.params) sizes.push(p.length);
  return sizes;
}
