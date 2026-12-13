// Offline perception tuning (#77), step 1: runs the built page with #dump and saves every
// dumped item (camera image, depth image, truth) to a directory for tools/perception-lab.mjs.
//   npm run build
//   node tools/perception-dump.mjs '#w2026-dataset-dump' lab-data/views     (1200 training views)
//   node tools/perception-dump.mjs '#w2026-perception-dump' lab-data/frames (1200 scored ticks)
// Dev tool only; nothing in src/ imports it. Set CHROMIUM_PATH as for npm run test:browser.
import { chromium } from 'playwright';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { writeFileSync, mkdirSync } from 'node:fs';
const [hashArg, outDir] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const b = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: ['--use-angle=swiftshader','--enable-unsafe-swiftshader','--ignore-gpu-blocklist'] });
const p = await b.newPage({ viewport: { width: 800, height: 500 } });
p.on('pageerror', (e) => console.log('PAGEERR', e.message));
const t0 = Date.now();
await p.goto(pathToFileURL(resolve('dist/index.html')).href + hashArg);
await p.waitForFunction(() => window.__app && ['done','error'].includes(window.__app.phase), null, { timeout: 3600000, polling: 2000 });
const n = await p.evaluate(() => (window.__app.dump || []).length);
console.log('items', n, (Date.now() - t0) / 1000, 's');
const metas = [];
for (let i = 0; i < n; i++) {
  const it = await p.evaluate((i) => window.__app.dumpItem(i), i);
  writeFileSync(`${outDir}/${i}.rgba`, Buffer.from(it.rgba, 'base64'));
  if (it.depth) writeFileSync(`${outDir}/${i}.depth`, Buffer.from(it.depth, 'base64'));
  metas.push(it.meta);
}
writeFileSync(`${outDir}/meta.json`, JSON.stringify(metas));
console.log('saved', (Date.now() - t0) / 1000, 's');
await b.close();
