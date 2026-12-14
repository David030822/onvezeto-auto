// npm run bad-driver (M6.2, #105): the M6 exit run. Scripted bad drivers in the full city (30
// cars, 50 pedestrians, lights), with the car's cameras, perception from the stored (bundled)
// weights and the guardian: full throttle at a car broken down in the lane, at a person crossing
// the road ahead, and at a red light with the cross traffic going. 50 runs per scene; the exit
// criterion is 0 collisions. Writes bad-driver.json and prints a table.
//
//   npm run bad-driver                       50 runs per scene, guardian on
//   npm run bad-driver -- quick              3 runs per scene (a check that it runs)
//   npm run bad-driver -- noguardian         the same runs with the guardian off, for comparison
//   npm run bad-driver -- stopped walker     only these scenes
//   npm run bad-driver -- --runs=20 --chunk=10 --parallel=3 w7
import { chromium } from 'playwright';
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const args = process.argv.slice(2);
const opt = (name, def) => Number((args.find((a) => a.startsWith(`--${name}=`)) || `--${name}=${def}`).split('=')[1]);
const quick = args.includes('quick');
const guardian = !args.includes('noguardian');
const scenes = ['stopped', 'walker', 'red'].filter((s) => args.includes(s));
if (!scenes.length) scenes.push('stopped', 'walker', 'red');
const seed = Number((args.find((a) => /^w\d+$/.test(a)) || 'w2026').slice(1));
const runs = opt('runs', quick ? 3 : 50), chunk = opt('chunk', 25), parallel = opt('parallel', 2);

const b = spawnSync(process.execPath, ['build.mjs'], { stdio: 'inherit' });
if (b.status !== 0) process.exit(b.status || 1);

const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH || undefined,
  args: process.platform === 'linux' ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] : ['--ignore-gpu-blocklist'],
});
const jobs = [];
for (const scene of scenes) for (let from = 0; from < runs; from += chunk) jobs.push({ scene, from, count: Math.min(chunk, runs - from) });
const done = [];
const t0 = Date.now();

async function run({ scene, from, count }) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 760 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const hash = `#bad${count}-${scene}-from${from}${guardian ? '' : '-noguardian'}-w${seed}`;
  await page.goto(pathToFileURL(resolve('dist/index.html')).href + hash);
  let last = '';
  for (;;) {
    const s = await page.evaluate(() => ({ phase: window.__app && window.__app.phase, detail: document.getElementById('load-detail').textContent }));
    if (s.phase === 'done' || s.phase === 'error') break;
    if (s.detail !== last) { last = s.detail; console.log(`  ${((Date.now() - t0) / 1000).toFixed(0).padStart(5)} s  ${hash}: ${s.detail}`); }
    await new Promise((r) => setTimeout(r, 5000));
  }
  const r = await page.evaluate(() => window.__app.bad);
  await page.close();
  if (!r || r.error || errors.length) throw new Error(`${hash}: ${JSON.stringify(r)} ${errors.join(' | ')}`);
  done.push(r);
  console.log(`${hash}: ${JSON.stringify(r.scenes)} in ${r.wallSeconds} s (weights: ${r.weights}, perception: ${r.perception})`);
}

const queue = jobs.slice();
await Promise.all(Array.from({ length: Math.min(parallel, queue.length) }, async () => { while (queue.length) await run(queue.shift()); }));
await browser.close();

const all = done.flatMap((r) => r.runs).sort((a, c) => a.scene.localeCompare(c.scene) || a.i - c.i);
const by = {};
for (const r of all) (by[r.scene] = by[r.scene] || []).push(r);
const fmt = (v) => (v === null || v === undefined ? '–' : v);
const rows = Object.entries(by).map(([scene, list]) => {
  const ok = list.filter((r) => !r.skipped), gaps = ok.filter((r) => r.stood).map((r) => r.gap).sort((a, c) => a - c);
  const hits = ok.filter((r) => r.collision);
  return { scene, runs: ok.length, skipped: list.length - ok.length, collisions: hits.length, with: [...new Set(hits.map((r) => r.collision.replace(/ \d+$/, '')))].join(', '),
    redRuns: ok.filter((r) => r.redRun).length, stood: gaps.length,
    gap: gaps.length ? `${gaps[0]} / ${gaps[Math.floor(gaps.length / 2)]} / ${gaps[gaps.length - 1]} m` : null,
    interventions: ok.reduce((n, r) => n + r.interventions, 0) };
});
writeFileSync('bad-driver.json', JSON.stringify({ quick, guardian, seed, runs, wallSeconds: Math.round((Date.now() - t0) / 1000), platform: process.platform,
  weights: done[0] && done[0].weights, perception: done[0] && done[0].perception, summary: rows, all }, null, 1));
console.log(['', `Guardian ${guardian ? 'on' : 'off'}, seed ${seed}, weights ${done[0] && done[0].weights}, perception ${done[0] && done[0].perception}`,
  '| Scene | Runs | Collisions | Hit | Red runs | Stopped | Gap at stop (min / median / max) | Interventions |', '|---|---|---|---|---|---|---|---|',
  ...rows.map((r) => `| ${r.scene} | ${r.runs}${r.skipped ? ` (+${r.skipped} skipped)` : ''} | ${r.collisions} | ${fmt(r.with) || '–'} | ${r.redRuns} | ${r.stood} | ${fmt(r.gap)} | ${r.interventions} |`)].join('\n'));
console.log(`\nbad-driver: ${all.length} runs in ${Math.round((Date.now() - t0) / 1000)} s; bad-driver.json written`);
