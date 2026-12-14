// npm run drive-eval (M5.7, #96): the M5 exit run. The page's stored networks (the bundled weights
// from npm run pretrain) drive twenty simulated minutes in traffic (30 cars, 50 pedestrians) on
// three cities, with the safety layer on and off (#eval, #eval-nosafety), scored against the
// simulator: collisions, red-light violations, distance between safety interventions, lateral
// error from the route the expert would drive. Writes drive-eval.json and prints a table.
//
//   npm run drive-eval                     seeds 1, 2, 2026; 1,200 s each; two pages at a time
//   npm run drive-eval -- --skip=nosafety-w1   leave out a run already done
//   npm run drive-eval -- quick            30 s each (a check that it runs)
//   npm run drive-eval -- --parallel=3     pages at a time
//   npm run drive-eval -- w7 w8 w9         other cities
import { chromium } from 'playwright';
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const args = process.argv.slice(2);
const quick = args.includes('quick');
const seeds = args.filter((a) => /^w\d+$/.test(a)).map((a) => Number(a.slice(1)));
if (!seeds.length) seeds.push(1, 2, 2026);
const parallel = Number((args.find((a) => a.startsWith('--parallel=')) || '--parallel=2').slice(11));

const b = spawnSync(process.execPath, ['build.mjs'], { stdio: 'inherit' });
if (b.status !== 0) process.exit(b.status || 1);

const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH || undefined,
  args: process.platform === 'linux' ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] : ['--ignore-gpu-blocklist'],
});
const jobs = [];
// --skip=nosafety-w1,... leaves out runs already done (the hash without '#eval-').
const skip = ((args.find((a) => a.startsWith('--skip=')) || '--skip=').slice(7)).split(',').filter(Boolean);
for (const seed of seeds) for (const safety of [true, false]) {
  if (!skip.includes(`${safety ? '' : 'nosafety-'}w${seed}`)) jobs.push({ seed, safety });
}
const results = [];
const t0 = Date.now();

async function run({ seed, safety }) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 760 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const hash = `#eval${quick ? '-quick' : ''}${safety ? '' : '-nosafety'}-w${seed}`;
  await page.goto(pathToFileURL(resolve('dist/index.html')).href + hash);
  let last = '';
  for (;;) {
    const s = await page.evaluate(() => ({ phase: window.__app && window.__app.phase, detail: document.getElementById('load-detail').textContent }));
    if (s.phase === 'done' || s.phase === 'error') break;
    if (s.detail !== last) { last = s.detail; console.log(`  ${((Date.now() - t0) / 1000).toFixed(0).padStart(5)} s  ${hash}: ${s.detail}`); }
    await new Promise((r) => setTimeout(r, 10000));
  }
  const r = await page.evaluate(() => window.__app.eval);
  await page.close();
  if (!r || r.error || errors.length) throw new Error(`${hash}: ${JSON.stringify(r)} ${errors.join(' | ')}`);
  results.push(r);
  console.log(`${hash}: ${JSON.stringify(r)}`);
}

const queue = jobs.slice();
await Promise.all(Array.from({ length: Math.min(parallel, queue.length) }, async () => { while (queue.length) await run(queue.shift()); }));
await browser.close();

results.sort((a, c) => a.seed - c.seed || Number(c.safety) - Number(a.safety));
writeFileSync('drive-eval.json', JSON.stringify({ quick, seeds, wallSeconds: Math.round((Date.now() - t0) / 1000), platform: process.platform, results }, null, 1));
const row = (r) => `| ${r.seed} | ${r.safety ? 'on' : 'off'} | ${r.km} km | ${r.collisions} | ${r.redRuns} | ${r.interventions ?? '–'} | ${r.kmPerIntervention ?? '–'} | ${r.rescues} | ${r.lateral.mean} / ${r.lateral.p95} m |`;
console.log(['', '| Seed | Safety layer | Distance | Collisions | Red lights | Interventions | km per intervention | Rescues | Lateral mean / p95 |', '|---|---|---|---|---|---|---|---|---|', ...results.map(row)].join('\n'));
console.log(`\ndrive-eval: ${results.length} drives of ${quick ? 30 : 1200} simulated s in ${Math.round((Date.now() - t0) / 1000)} s; drive-eval.json written`);
