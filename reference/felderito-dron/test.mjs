import { createRequire } from 'node:module'; const { chromium } = createRequire(import.meta.url)('playwright');
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path';
const srv = http.createServer((q, r) => { const f = path.join('dist', q.url.split('?')[0] === '/' ? 'index.html' : q.url.split('?')[0]); fs.readFile(f, (e, d) => { if (e) { r.writeHead(404); r.end(); } else { r.writeHead(200, { 'content-type': f.endsWith('.js') ? 'text/javascript' : 'text/html' }); r.end(d); } }); }).listen(8123);
const mode = process.argv[2] || 'quick', runMs = Number(process.argv[3] || 15000);
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 760 }, deviceScaleFactor: 1 });
page.on('console', (m) => { if (m.type() === 'error') console.log('console.error:', m.text().slice(0, 300)); });
page.on('pageerror', (e) => console.log('pageerror:', e.message));
const t0 = Date.now();
if (mode === 'cached') { await page.goto('http://localhost:8123/#quick'); await page.waitForFunction(() => window.__app && window.__app.phase === 'run', null, { timeout: 600000 }); await page.evaluate(() => 0); }
await page.goto('http://localhost:8123/' + (mode === 'quick' ? '#quick' : mode === 'cached' ? '' : '#retrain'));
await page.waitForFunction(() => window.__app && window.__app.phase === 'run', null, { timeout: 600000 });
console.log('ready after', ((Date.now() - t0) / 1000).toFixed(1), 's', JSON.stringify(await page.evaluate(() => ({ ...window.__app, score: undefined }))));
await page.waitForTimeout(3000);
await page.screenshot({ path: `shot-${mode}-a.png` });
await page.waitForTimeout(runMs);
console.log('score', JSON.stringify(await page.evaluate(() => window.__app.score)), 'fps', await page.evaluate(() => window.__app.fps));
await page.screenshot({ path: `shot-${mode}-b.png` });
const dbg = await page.evaluate(() => { const d = window.__app.debug(); return { lm: d.landmarks, obj: d.objects.map(o => ({cls:o.cls,x:o.x,z:o.z})), seen: d.seen.map(o => ({cls:o.cls,x:o.x,z:o.z})) }; });
const conf = dbg.lm.filter(m => m.hits >= 3);
const rows = { 1:{tp:0,fp:0}, 2:{tp:0,fp:0}, 3:{tp:0,fp:0} }; const fpInfo = [];
for (const m of conf) { if (m.correct) rows[m.cls].tp++; else { rows[m.cls].fp++;
  const same = Math.min(...dbg.obj.filter(o=>o.cls===m.cls).map(o=>Math.hypot(o.x-m.x,o.z-m.z)));
  const any = dbg.obj.map(o=>({d:Math.hypot(o.x-m.x,o.z-m.z),cls:o.cls})).sort((a,b)=>a.d-b.d)[0];
  fpInfo.push(`c${m.cls} h${m.hits} same=${same.toFixed(1)} any=${any.d.toFixed(1)}(c${any.cls})`); } }
const seenBy = [1,2,3].map(c => dbg.seen.filter(o=>o.cls===c).length);
console.log('per class tp/fp', JSON.stringify(rows), 'seen per class', seenBy, 'unconfirmed', dbg.lm.length - conf.length);
console.log(fpInfo.join('\n'));
await browser.close(); srv.close();
