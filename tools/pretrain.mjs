// npm run pretrain (M5.6, #95): the page's whole training run (#train: perception, the expert's
// demonstrations, the driving network, one DAgger round), headless, then its weights are written
// to src/weights/bundled.js and the bundle is rebuilt, so the page starts driving at once, also
// when opened by double-click (no fetch(): the weights are part of app.js).
//
//   npm run pretrain                    seed 2026, the full run
//   npm run pretrain -- w7              another city
//   npm run pretrain -- quick --out=/tmp/w.js   the quick run (tests), written elsewhere
//
// On Linux it uses SwiftShader, as the browser test does; elsewhere Chromium's own GPU path.
// CHROMIUM_PATH points Playwright at another browser binary.
import { chromium } from 'playwright';
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const args = process.argv.slice(2);
const quick = args.includes('quick');
const seedArg = args.find((a) => /^w\d+$/.test(a));
const out = resolve((args.find((a) => a.startsWith('--out=')) || '--out=src/weights/bundled.js').slice(6));
const hash = `#train${quick ? '-quick' : ''}-nocache${seedArg ? `-${seedArg}` : ''}`;

const build = () => { const r = spawnSync(process.execPath, ['build.mjs'], { stdio: 'inherit' }); if (r.status !== 0) process.exit(r.status || 1); };
build();

const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH || undefined,
  args: process.platform === 'linux' ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] : ['--ignore-gpu-blocklist'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 760 } });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 300)); });
const url = pathToFileURL(resolve('dist/index.html')).href + hash;
console.log(`pretrain: ${url}`);
const t0 = Date.now();
await page.goto(url);
let shown = '';
for (;;) {
  const s = await page.evaluate(() => ({ phase: window.__app && window.__app.phase, done: !!(window.__app && window.__app.learnedSet), err: window.__app && window.__app.learnError,
    title: document.getElementById('load-title').textContent, detail: document.getElementById('load-detail').textContent }));
  if (s.done && s.phase === 'run') break;
  if (s.phase === 'error' || s.err || errors.length) { console.error(`pretrain failed: ${s.err || ''} ${errors.join('\n')}`); await browser.close(); process.exit(1); }
  const line = `${s.title}: ${s.detail}`;
  if (line !== shown) { shown = line; console.log(`  ${((Date.now() - t0) / 1000).toFixed(0).padStart(5)} s  ${line}`); }
  await new Promise((r) => setTimeout(r, 5000));
}
const set = await page.evaluate(() => window.__app.learnedSet);
await browser.close();

const head = `// Weights compiled into the bundle (M5.6, #95), written by \`npm run pretrain\` (tools/pretrain.mjs)\n` +
  `// on ${set.created}: seed ${set.seed}${set.quick ? ', QUICK run' : ''}, ${set.report.seconds} s of training in the browser.\n` +
  `// Report: ${JSON.stringify(set.report)}\n`;
writeFileSync(out, `${head}export default ${JSON.stringify(set)};\n`);
console.log(`pretrain: wrote ${out} (${(JSON.stringify(set).length / 1024).toFixed(0)} KB) after ${((Date.now() - t0) / 1000).toFixed(0)} s; ${JSON.stringify(set.report)}`);
if (out === resolve('src/weights/bundled.js')) build();
