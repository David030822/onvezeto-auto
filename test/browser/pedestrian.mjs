// Headless test (M3.4): a pedestrian is rendered posed in the RGB-D camera's depth pass, not in
// a bind pose. Seen from the side at shin height, a person mid-stride shows two separate legs,
// and the same person with the legs together shows one.
//   node test/browser/pedestrian.mjs   (npm run test:browser runs it too)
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
    entryPoints: [fileURLToPath(new URL('./pedestrian-page.js', import.meta.url))],
    bundle: true, format: 'iife', write: false, logLevel: 'silent',
  });
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  page = await browser.newPage();
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(e.message));
  await page.setContent('<!DOCTYPE html><canvas width="64" height="64"></canvas>');
  await page.addScriptTag({ content: out.outputFiles[0].text });
  await page.waitForFunction(() => window.__ped && window.__ped.ready);
});
after(async () => { await browser?.close(); });

test('depth pass: two legs mid-stride, one with the legs together', async () => {
  const stride = await page.evaluate(() => window.__ped.stride());
  const together = await page.evaluate(() => window.__ped.together());
  const w = (r) => r.runs.map(([a, b]) => b - a + 1).join('+');
  console.log(`  shin-height row ${stride.row}: mid-stride ${stride.runs.length} segments (${w(stride)} px), legs together ${together.runs.length} (${w(together)} px)`);
  assert.equal(stride.runs.length, 2);
  assert.equal(together.runs.length, 1);
  assert.deepEqual(errors, []);
});
