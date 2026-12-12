// Loads the drone's TinyCNN for comparison. reference/ stays read-only and is never imported by
// application code; tests read it here. detector.js imports three.js and builds a material at
// module load, so when three is not installed a temporary copy is loaded with the import line
// replaced by a stub (the method CLAUDE.md describes for the Node baseline in PLAN.md §4).
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const refDir = join(root, 'reference', 'felderito-dron', 'src');

export const { mulberry32 } = await import(pathToFileURL(join(refDir, 'noise.js')).href);

export async function loadTinyCNN() {
  const src = readFileSync(join(refDir, 'detector.js'), 'utf8');
  const line = "import * as THREE from 'three';";
  if (!src.includes(line)) throw new Error('detector.js import line changed; update the stub');
  const stubbed = src.replace(line, 'const THREE = new Proxy({}, { get: () => class {} });');
  const file = join(mkdtempSync(join(tmpdir(), 'tinycnn-')), 'detector.js');
  writeFileSync(file, stubbed);
  const mod = await import(pathToFileURL(file).href);
  return { TinyCNN: mod.TinyCNN, INPUTS: mod.INPUTS };
}

/** The drone's detector architecture expressed with the layer library. */
export function tinySpec(classes, k1 = 8, k2 = 16) {
  return {
    input: [16, 16, 3],
    layers: [
      { type: 'conv', filters: k1 }, { type: 'pool' },
      { type: 'conv', filters: k2 }, { type: 'pool' },
      { type: 'dense', units: classes },
    ],
    head: { type: 'softmax' },
  };
}

/** The drone's whole detector module (windows, patches, labels, detect), three.js stubbed. */
export async function loadDroneDetector() {
  const src = readFileSync(join(refDir, 'detector.js'), 'utf8');
  const line = "import * as THREE from 'three';";
  if (!src.includes(line)) throw new Error('detector.js import line changed; update the stub');
  // Vector3 is the only class detect() constructs; a plain object is enough for toWorld below.
  const stubbed = src.replace(line, 'const THREE = new Proxy({}, { get: () => class { constructor() { this.x = 0; this.y = 0; this.z = 0; } } });');
  const file = join(mkdtempSync(join(tmpdir(), 'detector-')), 'detector.js');
  writeFileSync(file, stubbed);
  return import(pathToFileURL(file).href);
}
