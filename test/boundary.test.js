// Module boundaries (CLAUDE.md rule 1 and the import rule): the real src/ must be clean, and the
// checker must actually catch each kind of forbidden import, which is shown on a throwaway tree.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkImports, formatViolations, importsOf } from './helpers/imports.js';

const src = join(dirname(fileURLToPath(import.meta.url)), '..', 'src');

test('src/ keeps ground truth out of perception, driving and safety', () => {
  const v = checkImports(src);
  assert.equal(v.length, 0, `forbidden imports:\n${formatViolations(v)}`);
});

test('importsOf() finds every import form and ignores comments', () => {
  const code = `
    import * as THREE from 'three';
    import { a, b as c } from './x.js';
    import './side-effect.js';
    export { d } from '../y.js';
    export * from "./z.js";
    const m = await import('./lazy.js');
    // import { gone } from '../sim/commented.js';
    /* import '../truth/block.js'; */
    const url = 'https://example.org/'; // trailing comment
  `;
  assert.deepEqual(importsOf(code), ['three', './x.js', './side-effect.js', '../y.js', './z.js', './lazy.js']);
});

test('the checker flags forbidden imports and allows the permitted ones', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'boundary-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const put = (path, code) => {
    const p = join(root, 'src', path);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, code);
  };
  // Allowed: the AI side importing nn/, sensors/, noise.js and each other.
  put('perception/ok.js', "import { Network } from '../nn/index.js';\nimport { RGBDCamera } from '../sensors/rgbd.js';\nimport { mulberry32 } from '../noise.js';\nimport { plan } from '../driving/net.js';");
  put('safety/ok.js', "export { grid } from '../perception/grid.js';");
  put('train/ok.js', "import { lanes } from '../world/lanes.js';\nimport { detect } from '../perception/detect.js';");  // train/ is where both sides meet
  put('sim/ok.js', "import * as THREE from 'three';");
  // Forbidden.
  put('perception/bad.js', "import { objects } from '../sim/traffic.js';");
  put('driving/bad.js', "const t = await import('../truth/labels.js');");
  put('safety/bad.js', "export * from '../world/city.js';");
  put('perception/three.js', "import * as THREE from 'three';");
  put('nn/bad.js', "import { mulberry32 } from '../noise.js';");
  put('main.js', "import { TinyCNN } from '../reference/felderito-dron/src/detector.js';");

  const found = checkImports(join(root, 'src')).map((v) => `${v.file} ${v.spec}`).sort();
  assert.deepEqual(found, [
    'driving/bad.js ../truth/labels.js',
    'main.js ../reference/felderito-dron/src/detector.js',
    'nn/bad.js ../noise.js',
    'perception/bad.js ../sim/traffic.js',
    'perception/three.js three',
    'safety/bad.js ../world/city.js',
  ]);
});
