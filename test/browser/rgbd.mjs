// Headless test of the RGB-D camera (M0 #12): captures the placeholder scene in Chromium with
// SwiftShader and compares depth and back-projection against analytic ray casts on the box.
//   node test/browser/rgbd.mjs   (npm run test:browser runs it too)
// Needs Playwright with Chromium (a dev dependency from #13, or a global install).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

let browser, page;
const errors = [];

before(async () => {
  const out = await esbuild.build({
    entryPoints: [fileURLToPath(new URL('./rgbd-page.js', import.meta.url))],
    bundle: true, format: 'iife', write: false, logLevel: 'silent',
  });
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  page = await browser.newPage();
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(e.message));
  await page.setContent('<!DOCTYPE html><canvas width="64" height="64"></canvas>');
  await page.addScriptTag({ content: out.outputFiles[0].text });
  await page.waitForFunction(() => window.__rgbd && window.__rgbd.ready);
});

after(async () => { await browser?.close(); });

const probe = (...args) => page.evaluate((a) => window.__rgbd.probe(...a), args);
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

test('centre pixel: depth within 0.05 m, toWorld within 0.1 m of the box face', async () => {
  // Default 256x160 camera, 10 m in front of the box's +z face (at z = 1), looking straight at it.
  const r = await probe('default', [0, 1, 10], [0, 1, 0]);
  console.log(`  depth ${r.depth.toFixed(4)} m (expected ${r.expectedDepth.toFixed(4)}), toWorld error ${dist(r.world, r.expectedWorld).toFixed(4)} m`);
  assert.ok(Math.abs(r.depth - 9) < 0.05, `depth ${r.depth}`);
  assert.ok(Math.abs(r.depth - r.expectedDepth) < 0.05);
  assert.ok(Math.abs(r.world[2] - 1) < 0.1, `toWorld z ${r.world[2]}`);
  assert.ok(dist(r.world, r.expectedWorld) < 0.1);
  assert.ok(r.restored, 'fog, background, override material, target and clear colour restored');
});

test('options: size, field of view and far apply (oblique view, off-centre pixels)', async () => {
  // Every 4th pixel of the 128x96 frame; all that hit the box must match the analytic ray cast.
  let checked = 0, worstDepth = 0, worstWorld = 0;
  for (let py = 2; py < 96; py += 4) {
    for (let px = 2; px < 128; px += 4) {
      const r = await probe('custom', [3.5, 2.5, 4], [0, 1, 0], px, py);
      if (r.expectedDepth === null) continue;
      checked++;
      worstDepth = Math.max(worstDepth, Math.abs(r.depth - r.expectedDepth));
      worstWorld = Math.max(worstWorld, dist(r.world, r.expectedWorld));
    }
  }
  console.log(`  ${checked} box pixels, worst depth error ${worstDepth.toFixed(4)} m, worst toWorld error ${worstWorld.toFixed(4)} m`);
  assert.ok(checked >= 40, `only ${checked} pixels hit the box`);
  assert.ok(worstDepth < 0.05);
  assert.ok(worstWorld < 0.1);
});

test('whole frames of ground and box: no pixel loses a step of the packed depth', async () => {
  // Car-camera height looking along the ground, from several places, so that lines of equal depth
  // sweep across the image.
  const poses = [];
  for (let k = 0; k < 6; k++) poses.push([[0.37 * k, 1.7, 12 + 0.61 * k], [0.37 * k, 1.0, 0]]);
  const r = await page.evaluate((p) => window.__rgbd.wholeFrame('default', p), poses);
  console.log(`  ${r.checked} pixels, ${r.bad} off by more than 0.25 m, worst ${r.worst.toFixed(3)} m ${JSON.stringify(r.samples)}`);
  assert.ok(r.checked > 50000, `only ${r.checked} pixels checked`);
  assert.ok(r.bad <= r.checked * 0.002, `${r.bad} pixels off`);   // silhouette edges of the box only
});

test('empty pixels decode as far; colour rows are bottom-up via pixelIndex()', async () => {
  const r = await probe('default', [0, 1, 10], [0, 1, 0]);
  assert.ok(r.topDepth > r.far - 1, `sky depth ${r.topDepth}`);
  // Centre is the yellow box (red > blue); top row is the pale blue sky (blue > red).
  assert.ok(r.rgb[0] > r.rgb[2], `centre ${r.rgb}`);
  assert.ok(r.topRgb[2] > r.topRgb[0], `top ${r.topRgb}`);
});

test('instanced meshes appear in the depth pass', async () => {
  const r = await probe('default', [30, 1, 12], [30, 1, 0]);
  assert.ok(Math.abs(r.depth - 11) < 0.05, `instanced depth ${r.depth}`);
});

test('capture time (SwiftShader, not representative of a GPU)', async () => {
  const msDefault = await page.evaluate(() => window.__rgbd.timeCaptures('default', 20));
  const msCustom = await page.evaluate(() => window.__rgbd.timeCaptures('custom', 20));
  console.log(`  capture 256x160: ${msDefault.toFixed(2)} ms, 128x96: ${msCustom.toFixed(2)} ms`);
  assert.deepEqual(errors, []);
});
