// Headless browser test, ported from the drone (reference/felderito-dron/test.mjs): serve dist/,
// open it in Chromium with a software GPU (SwiftShader, so it runs on machines and CI without
// one), wait for window.__app.phase === 'run' ('done' for #bench), fail on any console error, take a screenshot and
// print window.__app. The page is also opened from file://, because the build must work by
// double-click (CLAUDE.md, "file://").
//
//   npm run test:browser              build, then test over http and file://
//   npm run test:browser -- bench     build, then run the #bench page and print its results
//   npm run test:browser -- fps       build, then run the #fps page (20 s) and print its results
//
// Playwright needs a Chromium build that matches its version; on a fresh clone run
// `npx playwright install chromium` once. CHROMIUM_PATH points it at another binary instead.
import { chromium } from 'playwright';
import http from 'node:http';
import { readFile, writeFile } from 'node:fs/promises';
import { join, extname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { installXrMock } from './helpers/xr-mock.js';

const mode = process.argv[2] || 'run';
const DIST = resolve('dist');
const TIMEOUT = Number(process.env.TEST_TIMEOUT_MS) || 120000;
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.png': 'image/png' };

const server = http.createServer(async (req, res) => {
  const path = decodeURIComponent(req.url.split('?')[0]);
  const file = join(DIST, path === '/' ? 'index.html' : path);
  if (!file.startsWith(DIST)) { res.writeHead(403); res.end(); return; }
  try {
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream' });
    res.end(body);
  } catch { res.writeHead(404); res.end(); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}/`;

const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH || undefined,
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
});

const failures = [];
function fail(msg) { failures.push(msg); console.log(`FAIL ${msg}`); }

// Opens url, waits for the run phase, and returns the page with the errors it logged. Requests
// that leave the machine (web fonts) are blocked: the page must not depend on them, and the test
// must not depend on the network.
async function open(url, label, timeout = TIMEOUT) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 760 }, deviceScaleFactor: 1 });
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 300)); });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => route.abort());
  const t0 = Date.now();
  await page.goto(url);
  try {
    await page.waitForFunction(() => window.__app && ['run', 'done', 'error'].includes(window.__app.phase), null, { timeout, polling: 1000 });
  } catch {
    fail(`${label}: no run phase after ${timeout / 1000} s`);
  }
  const app = await page.evaluate(() => JSON.parse(JSON.stringify(window.__app || null)));
  console.log(`${label}: phase ${app && app.phase} after ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  if (app && app.phase === 'error') fail(`${label}: page reported an error: ${app.error}`);
  // Blocked font requests are expected; anything else on the console is a failure.
  const real = errors.filter((e) => !/ERR_FAILED|net::/.test(e));
  for (const e of real) fail(`${label}: console: ${e}`);
  return { page, app };
}

// The free camera (M1.6, #28) is driven with real key presses: it must move where it looks, never
// go underground and never leave the city. Software rendering runs at a few frames per second and
// each frame advances at most 0.1 s, so the presses are long and the camera starts near the limits.
async function freeCameraChecks(page) {
  const cam = () => page.evaluate(() => ({ ...window.__app.camera, bounds: window.__app.bounds }));
  const hold = async (keys, ms) => {
    for (const k of keys) await page.keyboard.down(k);
    await page.waitForTimeout(ms);
    for (const k of keys) await page.keyboard.up(k);
  };
  // Forward: placed at the centre looking north (-z), W must decrease z.
  await page.evaluate(() => window.__app.view([0, 20, 0], [0, 20, -100]));
  await hold(['w'], 1500);
  let c = await cam();
  if (!(c.z < -1)) fail(`free camera: W did not move forward (z = ${c.z})`);
  // Down: from 6 m, Q held for a long time must stop at the minimum height.
  await page.evaluate(() => window.__app.view([0, 6, 0], [0, 6, -100]));
  await hold(['q', 'Shift'], 3000);
  c = await cam();
  if (!(c.y >= 1.7 - 1e-6 && c.y < 3)) fail(`free camera: height ${c.y} after holding Q (expected the 1.7 m floor)`);
  // Edge: near the east edge looking east, W with Shift must stop at the margin beyond the city.
  await page.evaluate((b) => window.__app.view([b.maxX - 10, 30, 0], [b.maxX + 100, 30, 0]), c.bounds);
  await hold(['w', 'Shift'], 3000);
  c = await cam();
  if (!(c.x > c.bounds.maxX && c.x <= c.bounds.maxX + 60 + 1e-6)) fail(`free camera: x = ${c.x} after flying east (city ends at ${c.bounds.maxX})`);
  console.log(`free camera: forward, floor and edge checks done (stopped at x = ${c.x.toFixed(1)}, edge ${c.bounds.maxX.toFixed(1)})`);
}

// Car views (M2.3, #40): the page starts in the chase view; C cycles chase → cockpit → free. While
// the car drives (the expert, with ↑ held as well, which it ignores), the chase camera stays 4–14 m from the car and the cockpit camera sits
// at the driver's eye, under 2.5 m from the rear axle. Distances are sampled for 5 s in each view.
async function carViewChecks(page) {
  const read = () => page.evaluate(() => {
    const a = window.__app, e = a.eye, c = a.car;
    return { view: a.viewMode, d: Math.hypot(e.x - c.x, e.y, e.z - c.z), x: c.x, z: c.z, speed: c.speed };
  });
  const sample = async (ms) => {
    const out = [];
    for (let t = 0; t < ms; t += 250) { out.push(await read()); await page.waitForTimeout(250); }
    return out;
  };
  let r = await read();
  if (r.view !== 'chase') fail(`car views: starts in ${r.view}, expected chase`);
  const start = r;
  await page.keyboard.down('ArrowUp');
  const chaseRun = await sample(5000);
  await page.screenshot({ path: 'shot-chase.png' });
  await page.keyboard.press('c');
  r = await read();
  if (r.view !== 'cockpit') fail(`car views: C from chase gave ${r.view}, expected cockpit`);
  const cockpitRun = await sample(5000);
  await page.screenshot({ path: 'shot-cockpit.png' });
  await page.keyboard.up('ArrowUp');
  await page.keyboard.press('c');
  r = await read();
  if (r.view !== 'free') fail(`car views: C from cockpit gave ${r.view}, expected free`);
  await page.keyboard.press('c');
  r = await read();
  if (r.view !== 'chase') fail(`car views: C from free gave ${r.view}, expected chase`);
  // The AI panel starts closed and off screen (it once covered the view, empty, until I was pressed).
  if (!(await page.evaluate(() => getComputedStyle(document.getElementById('ai-panel')).display === 'none'))) fail('ai panel: displayed before I was pressed');
  await orbitChecks(page);

  // Since M3.6 the expert waits for lights and traffic, and a slow software renderer runs few
  // simulation steps per second, so give it up to a minute more to get going.
  let moved = Math.hypot(r.x - start.x, r.z - start.z);
  if (!(moved > 5)) {
    await page.waitForFunction(([x, z]) => Math.hypot(window.__app.car.x - x, window.__app.car.z - z) > 5, [start.x, start.z], { timeout: 60000 }).catch(() => {});
    r = await read();
    moved = Math.hypot(r.x - start.x, r.z - start.z);
  }
  if (!(moved > 5)) fail(`car views: the car moved only ${moved.toFixed(2)} m`);
  // The expert (M2.5, #42) drives by default and stays on its route; M hands the wheel over.
  const ex = await page.evaluate(() => ({ driver: window.__app.driver, ...window.__app.car }));
  if (ex.driver !== 'expert') fail(`expert: page starts with driver ${ex.driver}`);
  if (!(ex.maxLateral < 0.6)) fail(`expert: lateral error reached ${ex.maxLateral} m`);
  await page.keyboard.press('m');
  const manual = await page.evaluate(() => window.__app.driver);
  // The gear selector (after M4): Cmd moves it down to N at any time; back up to D only standing
  // with the brake held. The panel shows it.
  const gearShown = (g) => page.waitForFunction((g) => document.getElementById('st-gear').textContent === g, g, { timeout: 10000 }).then(() => g, () => null);
  await page.keyboard.press('Meta');
  const gN = await gearShown('N');
  await page.keyboard.down('ArrowDown');
  const stopped = await page.waitForFunction(() => Math.abs(window.__app.car.speed) < 0.1, null, { timeout: 60000 }).then(() => true, () => false);
  await page.keyboard.press('Shift');
  const gD = await gearShown('D');
  await page.keyboard.up('ArrowDown');
  if (gN !== 'N' || !stopped || gD !== 'D') fail(`gears: Cmd showed ${gN}; braked to a stop ${stopped}; Shift with the brake showed ${gD}; expected N, true, D`);
  // With networks loaded (bundled weights, M5.6) M goes on to the network, and once more back to
  // the expert, which drives for the traffic and event checks that follow.
  await page.keyboard.press('m');
  const next = await page.evaluate(() => window.__app.driver);
  const nets = await page.evaluate(() => !!(window.__app.weights && window.__app.weights.source !== 'none'));
  if (next === 'net') await page.keyboard.press('m');
  const back = await page.evaluate(() => window.__app.driver);
  if (manual !== 'manual' || next !== (nets ? 'net' : 'expert') || back !== 'expert') fail(`expert: M toggled to ${manual}, ${next}, then ${back} (networks loaded: ${nets})`);
  console.log(`expert: lateral error max ${ex.maxLateral.toFixed(3)} m over the 10 s run, M cycles manual, network, expert`);
  const range = (run) => [Math.min(...run.map((s) => s.d)), Math.max(...run.map((s) => s.d))];
  const [c0, c1] = range(chaseRun), [k0, k1] = range(cockpitRun);
  if (!(c0 >= 4 && c1 <= 14)) fail(`chase camera: distance to the car ${c0.toFixed(2)}–${c1.toFixed(2)} m, expected 4–14 m`);
  if (!(k0 >= 1 && k1 <= 2.5)) fail(`cockpit camera: distance to the rear axle ${k0.toFixed(2)}–${k1.toFixed(2)} m, expected 1–2.5 m`);
  const top = Math.max(...chaseRun.concat(cockpitRun).map((s) => s.speed));
  console.log(`car views: chase ${c0.toFixed(2)}–${c1.toFixed(2)} m, cockpit ${k0.toFixed(2)}–${k1.toFixed(2)} m, car moved ${moved.toFixed(1)} m, top speed ${(top * 3.6).toFixed(1)} km/h; screenshots shot-chase.png, shot-cockpit.png`);
}

// Orbiting the chase view (M5.1, #90): a drag turns the main view round the car, F, L and R jump
// to the front and the sides, K toggles the lanes, and the car's sensor cameras stay on their
// mounts throughout.
async function orbitChecks(page) {
  const side = () => page.evaluate(() => {
    const c = window.__app.car, e = window.__app.eye, dx = e.x - c.x, dz = e.z - c.z;
    return { ahead: dx * Math.cos(c.heading) + dz * Math.sin(c.heading), right: -dx * Math.sin(c.heading) + dz * Math.cos(c.heading), ...window.__app.chase() };
  });
  // The camera follows a spring: wait until it has nearly reached the new place.
  const settle = (test) => page.waitForFunction(test, null, { timeout: 30000 }).then(() => true, () => false);
  const v = page.viewportSize();
  await page.mouse.move(v.width / 2, v.height / 2);
  await page.mouse.down();
  await page.mouse.move(v.width / 2 + 260, v.height / 2 - 40, { steps: 8 });
  await page.mouse.up();
  const dragged = await side();
  if (!(Math.abs(dragged.yaw) > 0.5 && dragged.preset === null)) fail(`orbit: a 260 px drag gave yaw ${dragged.yaw.toFixed(2)}`);
  const mount = await page.evaluate(async () => {
    const m0 = window.__app.sensorMount('wide');
    const t0 = performance.now();
    while (window.__app.sensorMount('wide').frame === m0.frame && performance.now() - t0 < 20000) await new Promise((r) => setTimeout(r, 50));
    return window.__app.sensorMount('wide');
  });
  if (!(mount && Math.abs(mount.forward - 1.9) < 0.01 && Math.abs(mount.right) < 0.01 && Math.abs(mount.up - 1.7) < 0.01)) fail(`orbit: the wide sensor camera left its mount: ${JSON.stringify(mount)}`);
  await page.keyboard.press('f');
  const okF = await settle(() => { const c = window.__app.car, e = window.__app.eye; return (e.x - c.x) * Math.cos(c.heading) + (e.z - c.z) * Math.sin(c.heading) > 5; });
  const f = await side();
  await page.screenshot({ path: 'shot-front.png' });
  await page.keyboard.press('l');
  const okL = await settle(() => { const c = window.__app.car, e = window.__app.eye; return -(e.x - c.x) * Math.sin(c.heading) + (e.z - c.z) * Math.cos(c.heading) > 5; });
  const l = await side();
  await page.keyboard.press('r');
  const okR = await settle(() => { const c = window.__app.car, e = window.__app.eye; return -(e.x - c.x) * Math.sin(c.heading) + (e.z - c.z) * Math.cos(c.heading) < -5; });
  const rr = await side();
  await page.keyboard.press('r');
  const back = await side();
  if (!(okF && f.preset === 'front')) fail(`orbit: F left the camera ${f.ahead.toFixed(1)} m ahead of the car (${f.preset})`);
  if (!(okL && l.preset === 'left')) fail(`orbit: L left the camera ${l.right.toFixed(1)} m to the right (${l.preset})`);
  if (!(okR && rr.preset === 'right')) fail(`orbit: R left the camera ${rr.right.toFixed(1)} m to the right (${rr.preset})`);
  if (back.preset !== 'behind') fail(`orbit: R again gave ${back.preset}, expected behind`);
  const lanes0 = await page.evaluate(() => window.__app.lanesShown());
  await page.keyboard.press('k');
  const lanes1 = await page.evaluate(() => window.__app.lanesShown());
  await page.keyboard.press('k');
  if (lanes1 === lanes0) fail('orbit: K did not toggle the lane overlay');
  console.log(`orbit: drag yaw ${dragged.yaw.toFixed(2)} rad, wide sensor still at ${mount.forward.toFixed(2)} m forward, ${mount.up.toFixed(2)} m up; F ${f.ahead.toFixed(1)} m ahead, L ${l.right.toFixed(1)} m right, R ${rr.right.toFixed(1)} m right, R again behind; K toggles lanes; screenshot shot-front.png`);
}

// Traffic (M3.2, #51): 30 cars drive, nobody runs a red light, and the screenshot shows them.
async function trafficChecks(page) {
  const read = () => page.evaluate(() => ({ ...window.__app.traffic, t: window.__app.lights.t, dc: window.__app.drawCalls, f: window.__app.frameCount }));
  const a = await read();
  if (!(a.cars === 30)) fail(`traffic: ${a.cars} cars, expected 30`);
  const parked = await page.evaluate(() => window.__app.city.parkedCars);
  if (!(parked === 60)) fail(`parking: ${parked} parked cars, expected 60`);
  // Wait for the cars to cover 10 m rather than for a fixed time: the CI runner's software GPU
  // can spend seconds on single frames (more so right after the sensor checks), the simulation
  // advances at most 0.1 s per frame, and the stats are refreshed once a second.
  await page.waitForTimeout(4000);
  await page.waitForFunction((d) => window.__app.traffic.distance > d + 10, a.distance, { timeout: 60000 }).catch(() => {});
  const b = await read();
  if (!(b.distance > a.distance + 10)) fail(`traffic: cars covered only ${(b.distance - a.distance).toFixed(1)} m in ${(b.t - a.t).toFixed(2)} simulated s and ${b.f - a.f} frames`);
  if (b.redRuns !== 0) fail(`traffic: ${b.redRuns} red-light runs`);
  // A view along a busy street: from above the ego car, looking ahead.
  await page.evaluate(() => { const c = window.__app.car; window.__app.view([c.x - Math.cos(c.heading) * 40, 30, c.z - Math.sin(c.heading) * 40], [c.x + Math.cos(c.heading) * 30, 0, c.z + Math.sin(c.heading) * 30]); });
  await page.waitForTimeout(800);
  await page.screenshot({ path: 'shot-traffic.png' });
  console.log(`parking: ${parked} parked cars`);
  const ppl = await page.evaluate(() => window.__app.people);
  if (!(ppl && ppl.count === 50 && ppl.walking > 0)) fail(`people: ${JSON.stringify(ppl)}`);
  else if (ppl.redStarts !== 0) fail(`people: ${ppl.redStarts} started crossing on red`);
  else console.log(`people: ${ppl.count} pedestrians, ${ppl.walking} walking, ${ppl.onZebra} on zebras, ${ppl.redStarts} red starts`);
  // Speed limits (#65): signs for every limit, and the panel shows the one the car is under.
  const lim = await page.evaluate(() => ({ signs: window.__app.signs, shown: document.getElementById('st-limit').textContent }));
  if (!(lim.signs && lim.signs.count > 100 && lim.signs.limits.join() === '30,50,70')) fail(`signs: ${JSON.stringify(lim.signs)}`);
  if (!/^(30|50|70) km\/h$/.test(lim.shown)) fail(`signs: panel shows "${lim.shown}"`);
  console.log(`signs: ${lim.signs.count} (${lim.signs.limits.join(', ')} km/h), panel "${lim.shown}"`);
  // Event log (M3.5): counts on the panel match window.__app.events.
  const ev = await page.evaluate(() => ({ counts: window.__app.events.counts, list: window.__app.events.list,
    panel: document.getElementById('st-events').textContent }));
  const c = ev.counts;
  if (!(c && ev.panel === `${c.collision} / ${c.red} / ${c.nearMiss}`)) fail(`events: panel "${ev.panel}" vs ${JSON.stringify(c)}`);
  // Since M3.6 the ego car drives in the traffic too: nobody collides or runs a red.
  if (c.collision || c.red) fail(`events: ${JSON.stringify(ev.list.filter((e) => e.type !== 'nearMiss'))}`);
  console.log(`events: ${JSON.stringify(c)}`);
  console.log(`traffic: ${b.cars} cars, ${b.moving} moving, ${(b.distance / 1000).toFixed(2)} km driven by ${b.t.toFixed(1)} simulated s, ${b.redRuns} red-light runs, ${b.dc} draw calls; screenshot shot-traffic.png`);
}

// Gamepad (M6.6, #109): a stand-in for navigator.getGamepads() with a standard-mapping pad. Y
// takes the wheel (and the screen says so), the right trigger drives, the left one stops the car,
// the hint line names the pad's controls, and a key press gives control back to the keyboard.
async function gamepadChecks(page) {
  const pad = (f, arg) => page.evaluate(f, arg);
  await pad(() => {
    window.__pad = { connected: true, mapping: 'standard', axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ value: 0, pressed: false })) };
    navigator.getGamepads = () => [window.__pad];
  });
  const button = async (i, v) => pad(([i, v]) => { window.__pad.buttons[i] = { value: v, pressed: v > 0.5 }; }, [i, v]);
  // X cycles the view like C: from the free camera (the last checks) to the chase view.
  const v0 = await page.evaluate(() => window.__app.viewMode);
  await button(2, 1);
  await page.waitForFunction((v) => window.__app.viewMode !== v, v0, { timeout: 30000 }).catch(() => {});
  await button(2, 0);
  const v1 = await page.evaluate(() => window.__app.viewMode);
  if (v0 !== 'free' || v1 !== 'chase') fail(`gamepad: X turned the view from ${v0} to ${v1}, expected free to chase`);
  await button(3, 1);                                                   // Y: the driver switch
  const manual = await page.waitForFunction(() => window.__app.driver === 'manual', null, { timeout: 30000 }).then(() => true, () => false);
  await button(3, 0);
  const shown = await page.evaluate(() => ({ toast: window.__app.toast, visible: !document.getElementById('driver-toast').hidden, hint: document.getElementById('hint').textContent }));
  // Brake to a stand first (the expert may have been moving), then drive with the right trigger.
  await button(6, 1);
  await page.waitForFunction(() => Math.abs(window.__app.car.speed) < 0.1, null, { timeout: 60000 }).catch(() => {});
  await button(6, 0);
  const c0 = await page.evaluate(() => ({ ...window.__app.car }));
  await button(7, 1);
  const moved = await page.waitForFunction(([x, z]) => Math.hypot(window.__app.car.x - x, window.__app.car.z - z) > 3, [c0.x, c0.z], { timeout: 90000 }).then(() => true, () => false);
  const during = await page.evaluate(() => window.__app.gamepad());
  // Shadow mode (M6.5, #108): with the networks loaded, the driving network answered alongside
  // at the grid rate and its answers were compared with the pad's driving; without them, none.
  // The grid comes with the wide camera, which a software GPU runs at 0.2–0.5 Hz, so with the
  // networks the check waits (trigger held) for the first answer.
  await page.waitForFunction(() => !(window.__app.weights && window.__app.weights.source !== 'none') || window.__app.shadow().samples > 0,
    null, { timeout: 30000 }).catch(() => {});
  const sh = await page.evaluate(() => ({ s: window.__app.shadow(), nets: !!(window.__app.weights && window.__app.weights.source !== 'none') }));
  if (sh.nets ? !(sh.s.samples > 0) : sh.s.samples !== 0) fail(`shadow: ${JSON.stringify(sh.s)} with networks ${sh.nets}`);
  else console.log(`shadow: ${sh.s.samples} answers compared (networks loaded: ${sh.nets}), steering difference ${sh.s.steerMae}, speed difference ${sh.s.speedMae} m/s, ${sh.s.disagreements} disagreements`);
  await button(7, 0);
  await button(6, 1);
  const stopped = await page.waitForFunction(() => Math.abs(window.__app.car.speed) < 0.1, null, { timeout: 60000 }).then(() => true, () => false);
  await button(6, 0);
  await page.keyboard.press('ArrowDown');                               // a key gives the keyboard back
  const after = await page.evaluate(() => window.__app.gamepad());
  await pad(() => { navigator.getGamepads = () => []; });
  // Back to the expert for the guardian check, which takes the wheel itself.
  for (let k = 0; k < 3 && (await page.evaluate(() => window.__app.driver)) !== 'expert'; k++) await page.keyboard.press('m');
  if (!manual || !shown.visible || !/^Kézi vezetés/.test(shown.toast) || !/^Kontroller:/.test(shown.hint)) fail(`gamepad: switch ${manual}, screen ${JSON.stringify(shown)}`);
  else if (!moved || !during.active || !(during.throttle > 0.9) || !stopped || after.active) fail(`gamepad: moved ${moved}, stopped ${stopped}, during ${JSON.stringify(during)}, after a key ${JSON.stringify(after)}`);
  else console.log(`gamepad: Y took the wheel ("${shown.toast}"), the right trigger drove the car, the left one stopped it, a key gave control back`);
}

// The guardian (M6.1, #104): driving by hand with the throttle held, at a car broken down in the
// lane 30 m ahead, the car stops short of it, stays there while the key is held, and nothing is
// hit. Run after the other checks: it takes the wheel from the expert.
async function guardianChecks(page) {
  await page.keyboard.press('m');                                   // expert → by hand
  const before = await page.evaluate(() => {
    const a = window.__app, pick = a.stopCarAhead(30);
    return { pick, driver: a.driver, collisions: a.events.counts.collision, manual: a.safety.manual, x: a.car.x, z: a.car.z };
  });
  const pick = before.pick;
  if (before.driver !== 'manual' || !pick) { fail(`guardian: driver ${before.driver}, scene ${JSON.stringify(pick)}`); return; }
  await page.keyboard.down('ArrowUp');
  const stopped = await page.waitForFunction(([x, z, n]) => {
    const a = window.__app, c = a.car;
    return Math.hypot(c.x - x, c.z - z) > 3 && Math.abs(c.speed) < 0.05 && a.safety.manual > n;
  }, [before.x, before.z, before.manual], { timeout: 180000 }).then(() => true, () => false);
  const at = await page.evaluate(() => ({ ...window.__app.car }));
  await page.waitForTimeout(3000);                                  // the key still held
  const after = await page.evaluate(() => ({ car: { ...window.__app.car }, collisions: window.__app.events.counts.collision,
    manual: window.__app.safety.manual, last: window.__app.events.list.filter((e) => e.type === 'safety').slice(-1)[0],
    hits: window.__app.events.list.filter((e) => e.type === 'collision').slice(-4) }));
  await page.keyboard.up('ArrowUp');
  const crept = Math.hypot(after.car.x - at.x, after.car.z - at.z);
  const gap = Math.hypot(pick.x - at.x, pick.z - at.z) - 4.6;       // rear axle to rear axle, less a car's length: bumper to bumper
  if (!stopped) fail(`guardian: with the throttle held the car did not come to a stop with an intervention (${JSON.stringify(after)})`);
  else if (after.collisions !== before.collisions) fail(`guardian: ${after.collisions - before.collisions} collisions (${JSON.stringify(after.hits)})`);
  else if (crept > 0.3) fail(`guardian: the car crept ${crept.toFixed(2)} m with the throttle held`);
  else if (!(after.last && after.last.driver === 'manual')) fail(`guardian: no safety event for the manual driver (${JSON.stringify(after.last)})`);
  else console.log(`guardian: full throttle at a car broken down 30 m ahead, stopped about ${gap.toFixed(1)} m behind it (${after.last.cause}), ${after.manual - before.manual} intervention(s), no collision`);
  // The log on the HUD (M6.3, #106): the intervention is listed for the manual driver, and the
  // status panel counts it.
  const hud = await page.evaluate(() => ({ log: window.__app.guardLog(), shown: !document.getElementById('guard').hidden,
    counter: document.getElementById('st-guard').textContent }));
  const row = hud.log.rows[0] || '';
  if (!hud.shown || !/^\d\d:\d\d · kézi · (vészfék|lassítás) · (autó|akadály)/.test(row) || !(parseInt(hud.counter, 10) >= 1)) fail(`guardian log: ${JSON.stringify(hud)}`);
  else console.log(`guardian log: "${row}", counter ${hud.counter}`);
}

// The lane-departure nudge (M6.4, #107): a slow drift towards the line on the left with the hands
// off the wheel, driven in 0.1 s steps with a synchronous wide image each (__app.driftTest). The
// same drift without the nudge goes over the line; with it the wheel stays inside, and the nudge
// is logged as an intervention.
async function laneChecks(page) {
  const off = await page.evaluate(() => window.__app.driftTest({ keep: false }));
  const on = await page.evaluate(() => window.__app.driftTest({ keep: true }));
  const kerb = await page.evaluate(() => window.__app.driftTest({ keep: true, side: 1 }));
  const row = await page.evaluate(() => window.__app.guardLog().rows.find((r) => r.includes('sávtartás')) || '');
  if (off.error || on.error || kerb.error) fail(`lane keeping: ${JSON.stringify({ off, on, kerb })}`);
  else if (!(off.over > 0.3)) fail(`lane keeping: without the nudge the drift should cross the line (${JSON.stringify(off)})`);
  else if (!(on.over < 0 && on.nudges >= 1)) fail(`lane keeping: with the nudge a wheel went ${on.over} m over the line (${JSON.stringify(on)})`);
  else if (!(kerb.over < 0 && kerb.nudges >= 1)) fail(`lane keeping: towards the kerb a wheel went ${kerb.over} m over the lane's edge (${JSON.stringify(kerb)})`);
  else if (!/^\d\d:\d\d · kézi · sávtartás · (bal|jobb) sávszél/.test(row)) fail(`lane keeping: no log row (${row})`);
  else console.log(`lane keeping: a 1.7° drift at 40 km/h went ${off.over} m over the line without the nudge; with it the wheel stayed ${-on.over} m inside (nudge at most ${on.maxNudge} of lock), and ${-kerb.over} m off the kerb; "${row}", ${on.observeMs} ms per image`);
}

// Reversing with the guardian (M6.7, #110): the selector to R (brake held, Cmd / Ctrl twice), then
// the throttle held towards a car broken down 12 m behind. The rear camera's depth image stops the
// car behind it; the rear view is on screen while in R.
async function reverseChecks(page) {
  const before = await page.evaluate(() => {
    const a = window.__app, pick = a.stopCarBehind(12);
    return { pick, driver: a.driver, collisions: a.events.counts.collision, manual: a.safety.manual, x: a.car.x, z: a.car.z };
  });
  if (before.driver !== 'manual' || !before.pick) { fail(`reverse: driver ${before.driver}, scene ${JSON.stringify(before.pick)}`); return; }
  await page.keyboard.down('ArrowDown');
  await page.waitForFunction(() => Math.abs(window.__app.car.speed) < 0.1, null, { timeout: 30000 }).catch(() => {});
  await page.keyboard.press('Control');
  await page.keyboard.press('Control');
  await page.keyboard.up('ArrowDown');
  const gear = await page.waitForFunction(() => window.__app.car.gear === 'R', null, { timeout: 10000 }).then(() => 'R', () => 'not R');
  if (gear !== 'R') { fail('reverse: the selector did not go to R'); return; }
  await page.keyboard.down('ArrowUp');
  const stopped = await page.waitForFunction(([x, z, n]) => {
    const a = window.__app, c = a.car;
    return Math.hypot(c.x - x, c.z - z) > 2 && Math.abs(c.speed) < 0.05 && a.safety.manual > n;
  }, [before.x, before.z, before.manual], { timeout: 180000 }).then(() => true, () => false);
  await page.waitForTimeout(3000);                                  // the throttle still held
  const after = await page.evaluate(() => ({ car: { ...window.__app.car }, collisions: window.__app.events.counts.collision,
    last: window.__app.events.list.filter((e) => e.type === 'safety').slice(-1)[0], shown: !document.getElementById('rear-view').hidden,
    rear: window.__app.sensors.rear, row: window.__app.guardLog().rows[0] }));
  await page.keyboard.up('ArrowUp');
  // Back to D for whatever runs next.
  await page.keyboard.down('ArrowDown'); await page.keyboard.press('Shift'); await page.keyboard.press('Shift'); await page.keyboard.up('ArrowDown');
  const p = before.pick, c = after.car;
  const gap = Math.hypot(p.x - c.x, p.z - c.z) - 4.6;               // rear axle to rear axle less a car's length: bumper to bumper
  if (!stopped) fail(`reverse: the car did not stop with an intervention (${JSON.stringify(after)})`);
  else if (after.collisions !== before.collisions) fail(`reverse: ${after.collisions - before.collisions} collision(s)`);
  else if (!(after.last && after.last.rear)) fail(`reverse: no rear safety event (${JSON.stringify(after.last)})`);
  else if (!after.shown) fail('reverse: the rear view was not on screen in R');
  else console.log(`reverse: full throttle in R towards a car 12 m behind, stopped about ${gap.toFixed(1)} m from it, "${after.row}", rear camera ${after.rear.frame} images (${after.rear.renderMs} ms render)`);
}

// Free driving (M6.9): O turns the guardian off, so the throttle held towards a car broken down
// 12 m ahead brings the car closer than the guardian lets it (no new intervention); O again and
// the guardian stops the car once more.
async function overrideChecks(page) {
  const before = await page.evaluate(() => {
    const a = window.__app, pick = a.stopCarAhead(12);
    return { pick, driver: a.driver, manual: a.safety.manual, x: a.car.x, z: a.car.z };
  });
  if (before.driver !== 'manual' || !before.pick) { fail(`override: driver ${before.driver}, scene ${JSON.stringify(before.pick)}`); return; }
  await page.keyboard.press('o');
  const on = await page.evaluate(() => ({ override: window.__app.override, driver: document.getElementById('st-driver').textContent }));
  await page.keyboard.down('ArrowUp');
  const moved = await page.waitForFunction(([x, z]) => Math.hypot(window.__app.car.x - x, window.__app.car.z - z) > 3, [before.x, before.z], { timeout: 120000 }).then(() => true, () => false);
  await page.keyboard.up('ArrowUp');
  await page.keyboard.down('ArrowDown');
  await page.waitForFunction(() => Math.abs(window.__app.car.speed) < 0.05, null, { timeout: 60000 }).catch(() => {});
  await page.keyboard.up('ArrowDown');
  const free = await page.evaluate(() => ({ manual: window.__app.safety.manual, x: window.__app.car.x, z: window.__app.car.z }));
  // The guardian sees the car ahead through the wide camera's grid. On a slow CI runner that
  // camera delivers a frame every ten seconds or so, so wait for two fresh frames from where the
  // car now stands before the throttle goes down, or the guardian acts on a grid from metres back.
  const wf = await page.evaluate(() => window.__app.sensors.wide.frame);
  await page.waitForFunction((n) => window.__app.sensors.wide.frame >= n + 2, wf, { timeout: 60000 }).catch(() => {});
  await page.keyboard.press('o');
  const off = await page.evaluate(() => window.__app.override);
  await page.keyboard.down('ArrowUp');
  const held = await page.waitForFunction((n) => window.__app.safety.manual > n, free.manual, { timeout: 120000 }).then(() => true, () => false);
  await page.keyboard.up('ArrowUp');
  const gap = Math.hypot(before.pick.x - free.x, before.pick.z - free.z) - 4.6;
  if (!on.override || !/szabad/.test(on.driver)) fail(`override: O did not turn free driving on (${JSON.stringify(on)})`);
  else if (!moved) fail('override: the car did not move with the throttle held');
  else if (free.manual !== before.manual) fail(`override: the guardian intervened ${free.manual - before.manual} time(s) in free driving`);
  else if (off || !held) fail(`override: after O again the guardian did not act (override ${off}, intervened ${held})`);
  else console.log(`override: O let the car drive to ${gap.toFixed(1)} m behind a broken-down car with no intervention; O again and the guardian acted`);
}

// A cyclist ahead (M7.3, #126): the same scene as the guardian's, with a bicycle stopped in the
// lane 30 m ahead instead of a car. The throttle held, the guardian stops the car short of it
// and nothing is hit. Run after the override check, with the car driven by hand.
async function bikeChecks(page) {
  const before = await page.evaluate(() => {
    const a = window.__app;
    return { pick: a.stopCarAhead(30, true), driver: a.driver,
      collisions: a.events.counts.collision, manual: a.safety.manual, x: a.car.x, z: a.car.z };
  });
  if (before.driver !== 'manual' || !before.pick) { fail(`cyclist: driver ${before.driver}, scene ${JSON.stringify(before.pick)}`); return; }
  await page.keyboard.down('ArrowUp');
  const stopped = await page.waitForFunction(([x, z, n]) => {
    const a = window.__app, c = a.car;
    return Math.hypot(c.x - x, c.z - z) > 3 && Math.abs(c.speed) < 0.05 && a.safety.manual > n;
  }, [before.x, before.z, before.manual], { timeout: 180000 }).then(() => true, () => false);
  await page.waitForTimeout(2000);                                  // the key still held
  const after = await page.evaluate(() => ({ car: { ...window.__app.car }, collisions: window.__app.events.counts.collision,
    manual: window.__app.safety.manual, last: window.__app.events.list.filter((e) => e.type === 'safety').slice(-1)[0] }));
  await page.keyboard.up('ArrowUp');
  const gap = Math.hypot(before.pick.x - after.car.x, before.pick.z - after.car.z);
  if (!stopped) fail(`cyclist: with the throttle held the car did not stop with an intervention (${JSON.stringify(after)})`);
  else if (after.collisions !== before.collisions) fail(`cyclist: ${after.collisions - before.collisions} collision(s)`);
  else console.log(`cyclist: full throttle at a bicycle stopped 30 m ahead, the car stood ${gap.toFixed(1)} m from it (${after.last && after.last.cause}), no collision`);
}

// Time of day and rain (M7.2, #125): #night#rain opens at night in the rain, with the street
// lamps and the car's headlights on and the streaks drawn; the car's cameras keep running; N
// cycles the time of day and V the rain, and the panel names the condition.
async function skyChecks() {
  const { page } = await open(`${base}#expert#night#rain`, 'night and rain');
  await page.waitForTimeout(4000);
  const night = await page.evaluate(() => {
    const a = window.__app, w = a.perception.live.wide;
    return { sky: { ...a.sky }, text: document.getElementById('st-sky').textContent, calls: a.drawCalls, fps: a.fps, wide: w ? w.done : null };
  });
  await page.screenshot({ path: 'shot-night.png' });
  // The wide camera runs at 0.2–0.5 Hz on a software GPU: wait for its next frame.
  if (night.wide !== null) await page.waitForFunction((n) => window.__app.perception.live.wide.done > n, night.wide, { timeout: 30000 }).catch(() => {});
  const wide = await page.evaluate(() => { const w = window.__app.perception.live.wide; return w ? w.done : null; });
  await page.keyboard.press('n');                                  // night → day
  const day = await page.evaluate(() => ({ sky: { ...window.__app.sky }, text: document.getElementById('st-sky').textContent }));
  await page.keyboard.press('v');                                  // rain off
  await page.keyboard.press('n');                                  // day → dusk
  const dusk = await page.evaluate(() => ({ sky: { ...window.__app.sky }, text: document.getElementById('st-sky').textContent }));
  await page.waitForTimeout(1500);
  await page.screenshot({ path: 'shot-dusk.png' });
  await page.close();
  if (night.sky.time !== 'night' || !night.sky.rain || night.text !== 'éjjel · eső') fail(`sky: #night#rain gave ${JSON.stringify(night)}`);
  else if (night.wide !== null && !(wide > night.wide)) fail(`sky: the car's cameras stopped at night (${night.wide} → ${wide})`);
  else if (day.sky.time !== 'day' || !day.sky.rain || day.text !== 'nappal · eső') fail(`sky: N gave ${JSON.stringify(day)}`);
  else if (dusk.sky.time !== 'dusk' || dusk.sky.rain || dusk.text !== 'alkony') fail(`sky: V then N gave ${JSON.stringify(dusk)}`);
  else console.log(`sky: night in the rain, ${night.calls} draw calls, wide camera frames ${night.wide} → ${wide}; N and V switched to "${day.text}", then "${dusk.text}" (screenshots shot-night.png, shot-dusk.png)`);
}

// The headset cockpit (M7.4, #127), with a stand-in headset (helpers/xr-mock.js): the VR button
// appears, the session renders the cockpit in both eyes from the session's own frames, the
// vignette closes while the car accelerates or turns, the reduced speed holds the expert under
// 30 km/h, the car's cameras keep running, and leaving gives the page its window loop back.
async function xrChecks() {
  const page = await browser.newPage({ viewport: { width: 1280, height: 760 }, deviceScaleFactor: 1 });
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 300)); });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => route.abort());
  await page.addInitScript(installXrMock);
  await page.goto(`${base}#expert`);
  const ready = await page.waitForFunction(() => window.__app && window.__app.phase === 'run' && window.__app.xr.supported, null, { timeout: TIMEOUT, polling: 1000 }).then(() => true, () => false);
  if (!ready) { fail('xr: no run phase with the VR button'); await page.close(); return; }
  const shown = await page.evaluate(() => [!document.getElementById('xr').hidden, !document.getElementById('xr-slow').hidden]);
  const wide0 = await page.evaluate(() => { const w = window.__app.perception.live.wide; return w ? w.done : 0; });
  // The button's own click handler (as for leaving below): with the web fonts blocked the panel
  // runs taller and the button can sit below the 760 px test window.
  await page.evaluate(() => document.getElementById('xr').click());
  const started = await page.waitForFunction(() => window.__app.xr.frames > 10, null, { timeout: 60000 }).then(() => true, () => false);
  let vmax = 0, vmin = 1, vtop = 0, ytop = 0, speedTop = 0;
  const t0 = Date.now();
  while (started && Date.now() - t0 < 40000) {
    const r = await page.evaluate(() => ({ ...window.__app.xr, v: window.__app.car.speed, t: window.__app.lights.t }));
    vmax = Math.max(vmax, r.vignette); vmin = Math.min(vmin, r.vignette);
    vtop = Math.max(vtop, Math.abs(r.accel)); ytop = Math.max(ytop, Math.abs(r.yawRate));
    if (r.t > 8) speedTop = Math.max(speedTop, r.v * 3.6);   // after the car has slowed to the cap
    await page.waitForTimeout(250);
  }
  const during = await page.evaluate(() => ({ xr: { ...window.__app.xr }, view: window.__app.viewMode,
    wide: window.__app.perception.live.wide ? window.__app.perception.live.wide.done : 0, mock: window.__xrMock.session.frames }));
  await page.screenshot({ path: 'shot-xr.png' });
  // The button's own click handler, without Playwright's scroll-into-view: under load the
  // panel's stats can push it past the bottom of the 760 px test window.
  await page.evaluate(() => document.getElementById('xr').click());
  const ended = await page.evaluate(() => ({ ...window.__app.xr }));
  const f0 = await page.evaluate(() => window.__app.frameCount);
  const resumed = await page.waitForFunction((n) => window.__app.frameCount > n + 5, f0, { timeout: 30000 }).then(() => true, () => false);
  const after = await page.evaluate(() => ({ view: window.__app.viewMode, button: document.getElementById('xr').textContent }));
  await page.close();
  const real = errors.filter((e) => !/ERR_FAILED|net::/.test(e));          // blocked font requests, as in open()
  if (real.length) fail(`xr: errors ${JSON.stringify(real.slice(0, 3))}`);
  else if (!shown[0] || !shown[1]) fail(`xr: buttons shown ${JSON.stringify(shown)}`);
  else if (!started || during.view !== 'cockpit' || !during.xr.presenting) fail(`xr: the session did not render (${JSON.stringify(during)})`);
  else if (Math.abs(during.mock - during.xr.frames) > 3) fail(`xr: ${during.xr.frames} page frames for ${during.mock} headset frames`);
  else if (!(vmax > 0.2) || !(vmin < 0.05)) fail(`xr: the vignette did not follow the motion (from ${vmin} to ${vmax}; acceleration up to ${vtop}, yaw rate up to ${ytop})`);
  else if (during.xr.limit !== 30 || speedTop > 31) fail(`xr: reduced speed ${during.xr.limit} km/h, the car went ${speedTop.toFixed(1)} km/h`);
  else if (wide0 > 0 && !(during.wide > wide0)) fail(`xr: the car's cameras stopped in VR (${wide0} → ${during.wide})`);
  else if (ended.presenting || !resumed || after.view !== 'chase' || after.button !== 'VR') fail(`xr: leaving VR ${JSON.stringify({ ended, resumed, after })}`);
  else console.log(`xr: the cockpit rendered ${during.xr.frames} headset frames in both eyes; the vignette ran from ${vmin.toFixed(2)} to ${vmax.toFixed(2)} ` +
    `(acceleration up to ${vtop.toFixed(1)} m/s², yaw rate up to ${ytop.toFixed(2)} rad/s); top speed ${speedTop.toFixed(1)} km/h under the 30 km/h comfort cap; ` +
    `wide camera frames ${wide0} → ${during.wide}; leaving VR gave the window loop back (screenshot shot-xr.png)`);
}

// A destination on the map (M6.9): a click on the minimap drops a pin on the nearest road lane;
// the route there is planned and drawn, the expert drives it and the sat-nav line counts down.
// A right click takes the pin away. Run while the expert drives in the traffic (before the
// guardian's scenes leave the car behind a broken-down one).
async function pinChecks(page) {
  for (let k = 0; k < 3 && (await page.evaluate(() => window.__app.driver)) !== 'expert'; k++) await page.keyboard.press('m');
  const box = await page.locator('#minimap').boundingBox();
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.7);
  await page.mouse.click(box.x + box.width * 0.3, box.y + box.height * 0.7);
  const set = await page.evaluate(() => ({ d: { ...window.__app.destination }, route: window.__app.route, driver: window.__app.driver, turn: document.getElementById('st-turn').textContent }));
  if (!set.d.active || !set.route.final) { fail(`pin: ${JSON.stringify(set)}`); return; }
  const first = set.d.toGo ?? set.route.length;
  const closer = await page.waitForFunction((g) => window.__app.destination.toGo !== null && window.__app.destination.toGo < g - 10, first, { timeout: 120000 }).then(() => true, () => false);
  await page.screenshot({ path: 'shot-pin.png' });
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: 'right' });
  const cleared = await page.evaluate(() => ({ active: window.__app.destination.active, final: window.__app.route.final }));
  if (!closer) fail(`pin: the ${set.driver} did not get closer to the pin (${first} m to go)`);
  else if (cleared.active || cleared.final) fail(`pin: a right click did not take the pin away (${JSON.stringify(cleared)})`);
  else console.log(`pin: ${set.route.length} m route to the pin (sat-nav "${set.turn}"), the ${set.driver} drove more than 10 m closer; a right click took it away (screenshot shot-pin.png)`);
}

// The sensor rig (M4.1, #70): both cameras deliver images at up to 10 Hz each while the main view
// keeps rendering, their depth matches rays cast into the scene, and the car's own body is not in
// them. Software rendering manages a few frames per second, and the rig captures one camera per
// frame, so the rate check is relative to the frames actually rendered.
async function sensorChecks(page) {
  const read = () => page.evaluate(() => ({ s: JSON.parse(JSON.stringify(window.__app.sensors)), f: window.__app.frameCount, t: performance.now() }));
  const a = await read();
  if (!a.s || !a.s.wide || !a.s.narrow) { fail(`sensors: no rig in window.__app.sensors (${JSON.stringify(a.s)})`); return; }
  // At least 6 s and one new image: on the CI runner's software GPU a single read-back can take
  // several seconds, so a fixed window can end before any image is in.
  await page.waitForTimeout(6000);
  await page.waitForFunction((n) => window.__app.sensors.wide.frame + window.__app.sensors.narrow.frame > n, a.s.wide.frame + a.s.narrow.frame, { timeout: 60000 }).catch(() => {});
  const b = await read();
  const secs = (b.t - a.t) / 1000, frames = b.f - a.f;
  const hz = (k) => (b.s[k].frame - a.s[k].frame) / secs;
  if (!(frames > 0)) fail('sensors: the main view stopped rendering');
  const total = hz('wide') + hz('narrow');
  const steady = a.s.slowSwitches === b.s.slowSwitches;
  if (steady && b.s.slow) {
    // Slow-GPU mode (SLOW in rig.js, below 10 frames/s): a capture starts at most every 2 s, so
    // the window holds at least one image and no more than one per 2 s (plus the one in flight).
    // Only when the mode held through the window: a run at 11.3 frames/s once left it for part of
    // the window and took more images, which is right but failed this count.
    const n = total * secs;
    if (!(n >= 1 && n <= Math.floor(secs / 2) + 1)) fail(`sensors: slow mode at ${(frames / secs).toFixed(1)} frames/s gave ${n.toFixed(0)} captures in ${secs.toFixed(1)} s, expected one every 2 s`);
    console.log(`sensors: slow-GPU mode (${b.s.frameMs} ms per frame), ${total.toFixed(2)} captures/s`);
  } else if (steady) {
    // The rig starts the next camera only once the previous image is in, so a GPU slower than
    // the frame loop bounds the rate too: two captures need latency(wide) + latency(narrow).
    const lat = (b.s.wide.latencyMs + b.s.narrow.latencyMs) / 1000;
    const cap = Math.min(20, frames / secs, lat > 0 ? 2 / lat : Infinity);
    if (!(total >= 0.6 * cap)) fail(`sensors: ${total.toFixed(1)} captures/s for ${(frames / secs).toFixed(1)} frames/s and ${lat.toFixed(2)} s of read-back latency per pair`);
  }
  if (hz('wide') > 10.5 || hz('narrow') > 10.5) fail(`sensors: over 10 Hz (${hz('wide').toFixed(1)}, ${hz('narrow').toFixed(1)})`);
  for (const k of ['wide', 'narrow']) {
    const r = await page.evaluate((k) => window.__app.sensorProbe(k), k);
    if (!r) { fail(`sensors: ${k} probe got no image (${JSON.stringify(await page.evaluate(() => window.__app.rigCapture && window.__app.rigCapture()))})`); continue; }
    if (!(r.rays >= 20 && r.within / r.rays >= 0.95 && r.median < 0.1 && r.skyOk === r.sky)) fail(`sensors: ${k} depth against rays ${JSON.stringify(r)}`);
    console.log(`sensors: ${k} ${b.s[k].width}x${b.s[k].height}, vertical fov ${b.s[k].fov}°, ${hz(k).toFixed(1)} Hz at ${(frames / secs).toFixed(1)} fps; depth vs ${r.rays} rays: ${r.within} within 0.5 m, median ${r.median} m, worst ${r.worst} m; render ${b.s[k].renderMs} ms, read ${b.s[k].readMs} ms, latency ${b.s[k].latencyMs} ms`);
  }
  // The car's own body: the bottom rows of the wide camera look at the road a few metres ahead,
  // never at the bonnet (it would be under 1.5 m away; the road in the bottom row is about 2.6 m).
  // The limit is the bonnet's, not the road's: a pedestrian, a pole or a queued car can come within
  // 2 m of the camera (1.98 m was seen in one local run of four).
  const near = await page.evaluate(() => window.__app.sensorNearest('wide'));
  if (!(near > 1.5)) fail(`sensors: something ${near} m from the wide camera (the car's own body?)`);
  const shot = await page.evaluate(() => window.__app.sensorImage('wide'));
  await writeFile('shot-sensor-wide.png', Buffer.from(shot.split(',')[1], 'base64'));
  const shotN = await page.evaluate(() => window.__app.sensorImage('narrow'));
  await writeFile('shot-sensor-narrow.png', Buffer.from(shotN.split(',')[1], 'base64'));
  console.log(`sensors: nearest depth in the wide image ${near.toFixed(2)} m; screenshots shot-sensor-wide.png, shot-sensor-narrow.png`);
  // Top-down grid (M4.6, #75): on a straight lane the left edge line lands in column 14 (1.75 m
  // left of the centre line), within one cell, and the grid is rebuilt as wide images arrive.
  const g = await page.evaluate(() => window.__app.gridProbe());
  if (!g) { fail('grid: the wide camera never finished its read-back'); return; }
  const best = g.paint.indexOf(Math.max(...g.paint));
  if (!(Math.abs(best - 14) <= 1 && g.paint[best] >= 4)) fail(`grid: paint per column ${g.paint.join(' ')}`);
  if (!(g.ground[14] >= 10 && g.ground[16] >= 10)) fail(`grid: ground per column ${g.ground.join(' ')}`);
  const live = await page.evaluate(() => { const x = window.__app.grid(); return { frames: x.frames, ms: x.ms }; });
  if (!(live.frames > 0)) fail('grid: not rebuilt while driving');
  console.log(`grid: lane line in column ${best} (expected 14), seen in ${g.paint[best]} of 17 rows (dashed); ${g.ms} ms per frame; ${live.frames} grids built while driving`);
}

try {
  if (mode === 'run') {
    // #expert: the page loads the bundled networks (M5.6) but starts with the expert at the wheel,
    // which the view, gear and sensor checks below were written for. The plain page is checked next.
    const { page } = await open(`${base}#expert`, 'http');
    // The frame counter updates once a second, and software rendering on a small CI runner has
    // single frames of over two seconds, which read as 0 fps. So the check is that the counter
    // reported frames at some point, not its value at one instant.
    const rendered = await page.waitForFunction(() => window.__app.fps > 0, null, { timeout: 30000 })
      .then(() => true, () => false);
    const app = await page.evaluate(() => JSON.parse(JSON.stringify(window.__app)));
    console.log('window.__app', JSON.stringify(app));
    if (!rendered) fail('http: no frames rendered within 30 s');
    await page.screenshot({ path: 'shot-run.png' });
    console.log('screenshot shot-run.png');
    await carViewChecks(page);
    await sensorChecks(page);
    await trafficChecks(page);
    await freeCameraChecks(page);
    await gamepadChecks(page);
    await pinChecks(page);
    await guardianChecks(page);
    await laneChecks(page);
    await reverseChecks(page);
    await overrideChecks(page);
    await bikeChecks(page);
    // Without a headset the VR buttons stay hidden (M7.4).
    if (await page.evaluate(() => !document.getElementById('xr').hidden || window.__app.xr.supported)) fail('xr: VR buttons shown without a headset');
    await page.close();
    await skyChecks();
    await xrChecks();

    // The plain page (M5.6, #95): no cache in a fresh browser, so it loads the weights compiled
    // into the bundle and the network drives at once, without training.
    {
      const { page: wp, app: wa } = await open(base, 'bundled weights');
      const w = wa && wa.weights;
      if (!w || w.source !== 'bundled' || wa.driver !== 'net') fail(`bundled weights: ${JSON.stringify({ w, driver: wa && wa.driver })}`);
      else {
        const c0 = await wp.evaluate(() => ({ ...window.__app.car }));
        const moved = await wp.waitForFunction(([x, z]) => Math.hypot(window.__app.car.x - x, window.__app.car.z - z) > 5, [c0.x, c0.z], { timeout: 90000 }).then(() => true, () => false);
        const shown = await wp.evaluate(() => [document.getElementById('st-weights').textContent, document.getElementById('retrain').disabled]);
        if (!moved || shown[0] !== 'beépített' || shown[1]) fail(`bundled weights: moved ${moved}, panel shows "${shown[0]}", retrain button disabled ${shown[1]}`);
        console.log(`bundled weights: version ${w.version}, trained ${w.created} (${JSON.stringify(w.report)}); the network drives (cache: ${w.cache})`);
      }
      await wp.close();
    }

    // #lanes draws the lane graph; look down on the avenue crossing of the default seed (87.5, 116.5).
    const { page: lanePage, app: laneApp } = await open(`${base}#lanes`, 'lanes');
    if (!laneApp || !(laneApp.city && laneApp.city.connectors > 0)) fail('lanes: no lane graph in window.__app.city');
    await lanePage.evaluate(() => window.__app.view([127, 55, 156], [87.5, 0, 116.5]));
    await lanePage.waitForTimeout(500);
    await lanePage.screenshot({ path: 'shot-lanes.png' });
    console.log('screenshot shot-lanes.png');
    await lanePage.close();

    // #route draws the planned route (M2.4, #41) on the road and on the minimap.
    const { page: routePage, app: routeApp } = await open(`${base}#route`, 'route');
    const rt = routeApp && routeApp.route;
    if (!rt || !(rt.length > 0 && rt.junctions > 0 && rt.next.turn)) fail(`route: no route in window.__app.route (${JSON.stringify(rt)})`);
    else console.log(`route: ${rt.length} m, ${rt.junctions} junctions (${rt.turns.join(' ')}), next: ${rt.next.turn} in ${rt.next.distance} m`);
    const hasMesh = await routePage.evaluate(() => !!window.__app.routeOverlay);
    if (!hasMesh) fail('route: no overlay in the scene');
    await routePage.evaluate((c) => window.__app.view([c.x + 60, 260, c.z + 160], [c.x, 0, c.z - 40]), routeApp.car);
    await routePage.waitForTimeout(500);
    await routePage.screenshot({ path: 'shot-route.png' });
    console.log('screenshot shot-route.png');
    await routePage.close();

    // #lights (M3.1, #50): signal lamps change colour as the cycles run, and the minimap shows them.
    const { page: lightPage, app: lightApp } = await open(`${base}#lights`, 'lights');
    const lc = lightApp && lightApp.lights && lightApp.lights.count;
    if (!lc || !(lc.vehicle > 0 && lc.pedestrian > 0)) fail(`lights: no signals (${JSON.stringify(lc)})`);
    const post = await lightPage.evaluate(() => window.__app.signalPost());
    // Look at a signal post from 14 m up the street it controls, at eye height.
    await lightPage.evaluate((p) => window.__app.view([p.x - Math.cos(p.heading) * 14, 2.5, p.z - Math.sin(p.heading) * 14], [p.x, 3, p.z]), post);
    const sums = [], times = [];
    for (let i = 0; i < 6; i++) {
      sums.push(await lightPage.evaluate(() => window.__app.lampChecksum()));
      times.push(await lightPage.evaluate(() => window.__app.lights.t));
      if (i === 0) { await lightPage.waitForTimeout(300); await lightPage.screenshot({ path: 'shot-lights.png' }); }
      await lightPage.waitForTimeout(1500);
    }
    const distinct = new Set(sums.map((v) => v.toFixed(4))).size;
    if (distinct < 2) fail(`lights: lamp colours did not change over ${(times[5] - times[0]).toFixed(1)} simulated s`);
    const dc = await lightPage.evaluate(() => window.__app.drawCalls);
    console.log(`lights: ${lc.vehicle} vehicle and ${lc.pedestrian} pedestrian signals, ${lc.lamps} lamps; ${distinct} distinct lamp states over ${(times[5] - times[0]).toFixed(1)} simulated s; ${dc} draw calls; screenshot shot-lights.png`);
    await lightPage.close();

    // The epic's five seeds (M1.7, #29): each generates and renders without errors.
    for (const sd of [1, 2, 3, 4, 5]) {
      const { page: p, app: a } = await open(`${base}#w${sd}`, `seed ${sd}`);
      if (!a || a.seed !== sd || !(a.city && a.city.buildings > 0)) fail(`seed ${sd}: city not generated`);
      else console.log(`seed ${sd}: ${a.city.intersections} intersections, ${a.city.buildings} buildings, ${a.city.streetTrees + a.city.parkTrees} trees, ${a.city.triangles} triangles`);
      await p.screenshot({ path: `shot-w${sd}.png` });
      await p.close();
    }

    // #dataset-quick (M4.3, #72): the self-labelled dataset has every class, and the same seed gives
    // the same data (hash over labels and patch values).
    const sets = [];
    for (let k = 0; k < 2; k++) {
      const { page: dsPage, app: dsApp } = await open(`${base}#dataset-quick`, `dataset-quick ${k + 1}`);
      const ds = dsApp && dsApp.dataset;
      if (!ds) { fail('dataset-quick: no result'); await dsPage.close(); break; }
      sets.push(ds);
      await dsPage.close();
    }
    if (sets.length === 2) {
      const [d] = sets;
      if (sets[0].hash !== sets[1].hash) fail(`dataset-quick: hash ${sets[0].hash} then ${sets[1].hash} for the same seed`);
      if (!d.train.every((n) => n > 0) || !d.val.slice(0, 3).every((n) => n > 0)) fail(`dataset-quick: a class is missing ${JSON.stringify(d)}`);
      console.log(`dataset-quick: ${d.views} views in ${d.seconds} s (${d.msPerView} ms each), ${d.samples} samples, hash ${d.hash} twice; train ${d.classes.map((c, i) => `${c} ${d.train[i]}`).join(', ')}; val ${d.val.join(' / ')}`);
    }

    // #demos-quick (M5.2, #91): the expert's demonstrations recorded through the car's own wide
    // camera: 200 samples, some during pushes, no crashes, and camera grids that saw the road.
    {
      const { page: dmPage, app: dmApp } = await open(`${base}#demos-quick`, 'demos-quick');
      const d = dmApp && dmApp.demos;
      if (!d) fail('demos-quick: no result');
      else {
        if (!(d.count === 200 && d.pushes > 0 && d.pushedShare > 0 && d.crashes === 0)) fail(`demos-quick: ${JSON.stringify(d)}`);
        if (!(d.groundSeen > 0.1 && d.paintSeen > 0.005)) fail(`demos-quick: the camera grids look empty ${JSON.stringify(d)}`);
        console.log(`demos-quick: ${d.count} samples over ${d.simulatedSeconds} simulated s in ${d.wallSeconds} s (${d.msPerSample} ms each: capture ${d.captureMsPerSample}, grid ${d.gridMsPerSample}), ` +
          `${d.pushes} pushes (${(100 * d.pushedShare).toFixed(1)}% of samples), ${d.crashes} crashes, ground seen in ${(100 * d.groundSeen).toFixed(1)}% of cells, labels ${d.labelHash}`);
      }
      await dmPage.close();
    }

    // #drive-quick (M5.3, #92): demonstrations in the empty city, the driving network trained in
    // its worker, 15 simulated s with the network at the wheel, then it keeps driving live. Too
    // little data to drive well; this checks that the parts fit (the full #drive run is in the PR).
    {
      const { page: dvPage, app: dvApp } = await open(`${base}#drive-quick`, 'drive-quick');
      const tr = dvApp && dvApp.drivingTraining, d = dvApp && dvApp.drive;
      if (!tr || !d) fail(`drive-quick: no result (${JSON.stringify({ tr, d })})`);
      else {
        const c = tr.curve;
        if (!(tr.validation.steerMae > 0 && tr.epochs === c.length && c[c.length - 1].loss < c[0].loss)) fail(`drive-quick: training ${JSON.stringify(tr)}`);
        if (!(d.answers > 100 && d.km > 0.03 && d.collisions === 0 && Number.isFinite(d.lateral.mean))) fail(`drive-quick: drive ${JSON.stringify(d)}`);
        if (!(dvApp.phase === 'run' && dvApp.driver === 'net')) fail(`drive-quick: after the run the network should drive (${dvApp.phase}, ${dvApp.driver})`);
        const live = await dvPage.waitForFunction(() => window.__app.driveLive.actions > 3, null, { timeout: 60000 }).then(() => true, () => false);
        if (!live) fail(`drive-quick: no live answers from the driving worker (${JSON.stringify(await dvPage.evaluate(() => window.__app.driveLive))})`);
        // The safety layer (M5.5, #94) rides along: reported with the drive, and its band and state
        // in the "what the AI sees" panel once a new wide image has arrived.
        if (!(d.safety && d.safety.on && Number.isInteger(d.safety.interventions))) fail(`drive-quick: no safety report ${JSON.stringify(d.safety)}`);
        await dvPage.keyboard.press('i');
        const line = await dvPage.waitForFunction(() => { const e = document.getElementById('ai-safety'); return !e.hidden && /^Biztonsági réteg: (szabad az út|legfeljebb \d+ km\/h|vészfékez)/.test(e.textContent) && e.textContent; }, null, { timeout: 60000 })
          .then((h) => h.jsonValue(), () => null);
        if (!line) fail(`drive-quick: the panel shows no safety state (${await dvPage.evaluate(() => document.getElementById('ai-safety').outerHTML)})`);
        else console.log(`drive-quick: safety ${JSON.stringify(d.safety)}; panel: "${line}"`);
        console.log(`drive-quick: ${tr.trainSamples} samples (${tr.validationSamples} held out), ${tr.epochs} epochs in ${tr.seconds} s ` +
          `(loss ${c[0].loss} → ${c[c.length - 1].loss}, validation steering ${tr.validation.steerMae}, speed ${tr.validation.speedMae} m/s); ` +
          `drove ${d.km} km in ${d.seconds} s, lateral mean ${d.lateral.mean} m, max ${d.lateral.max} m, ${d.rescues} rescues, ${d.actMs} ms per answer`);
      }
      await dvPage.close();
    }

    // #dagger-quick (M5.4, #93): in traffic, a score, a DAgger drive that records the expert's
    // labels for the network's own states, retraining on both sets, and a second score. Two
    // trainings and three drives: longer than the default wait on the CI runner.
    {
      const { page: dgPage, app: dgApp } = await open(`${base}#dagger-quick`, 'dagger-quick', 480000);   // 92 s here, about 2.3× that on the CI runner
      const d = dgApp && dgApp.dagger;
      if (!d) fail('dagger-quick: no result');
      else {
        const t0 = d.trainingBefore, t1 = d.trainingAfter;
        if (!(d.collect.samples === 200 && t1.trainSamples + t1.validationSamples === t0.trainSamples + t0.validationSamples + 200)) fail(`dagger-quick: sets ${JSON.stringify({ c: d.collect.samples, t0, t1 })}`);
        if (!(d.before.answers > 100 && d.after.answers > 100 && d.before.cars === 30)) fail(`dagger-quick: drives ${JSON.stringify({ b: d.before, a: d.after })}`);
        // The lamps follow the lights during a scored drive (the frame loop does not run then).
        if (!(d.before.lampUpdates >= d.before.answers && d.after.lampUpdates >= d.after.answers)) fail(`dagger-quick: lamps updated ${d.before.lampUpdates} / ${d.after.lampUpdates} times`);
        console.log(`dagger-quick: ${d.collect.samples} states labelled in ${d.collect.simulatedSeconds} simulated s (${d.collect.rescues} rescues); ` +
          `retrained on ${t1.trainSamples} + ${t1.validationSamples}; 15 s scores: rescues ${d.before.rescues} → ${d.after.rescues}, lateral ${d.before.lateral.mean} → ${d.after.lateral.mean} m`);
      }
      await dgPage.close();
    }

    // #train-quick (M4.4, #73): collection, two training rounds in a worker while the page keeps
    // drawing, then detection running in one worker per camera.
    // Since M5.6 #train is the whole training run: perception, demonstrations, driving, a short
    // DAgger round, then the weights are cached and the network drives.
    const { page: trPage, app: trApp } = await open(`${base}#train-quick`, 'train-quick', 600000);   // 2.5 min here
    const rep = trApp && trApp.perception && trApp.perception.report;
    if (!rep || rep.rounds.length !== 2) fail(`train-quick: no training report (${JSON.stringify(trApp && trApp.perception)})`);
    else {
      const [r1, r2] = rep.rounds;
      if (!(r2.samples > r1.samples && r2.accuracy > 40)) fail(`train-quick: rounds ${JSON.stringify(rep.rounds.map((r) => [r.samples, r.accuracy]))}`);
      if (!(rep.mainFpsWhileTraining > 5)) fail(`train-quick: the page drew ${rep.mainFpsWhileTraining} frames/s while the worker trained`);
      const live = await trPage.waitForFunction(() => { const l = window.__app.perception.live; return l.wide && l.narrow && l.wide.done > 2 && l.narrow.done > 2 && l; }, null, { timeout: 60000 })
        .then((h) => h.jsonValue(), () => null);
      if (!live) fail(`train-quick: no detections from the workers (${JSON.stringify(await trPage.evaluate(() => window.__app.perception.live))})`);
      else {
        // "What the AI sees" (M4.7, #76): I opens the panel, which follows the cameras; boxes
        // are drawn over the main view for the tracked objects.
        await trPage.keyboard.press('i');
        const a0 = await trPage.evaluate(() => ({ ...window.__app.aiPanel, frames: window.__app.sensors.wide.frame + window.__app.sensors.narrow.frame, now: performance.now() }));
        // At least 6 s and two new camera images: on the CI runner a read-back can take seconds.
        await trPage.waitForTimeout(6000);
        await trPage.waitForFunction((n) => window.__app.sensors.wide.frame + window.__app.sensors.narrow.frame >= n + 2, a0.frames, { timeout: 60000 }).catch(() => {});
        const a1 = await trPage.evaluate(() => ({ ...window.__app.aiPanel, frames: window.__app.sensors.wide.frame + window.__app.sensors.narrow.frame, hud: window.__app.hud, hidden: document.getElementById('ai-panel').hidden, fps: window.__app.fps, dc: window.__app.drawCalls, now: performance.now() }));
        await trPage.screenshot({ path: 'shot-ai.png' });
        const arrived = a1.frames - a0.frames, drawn = a1.updates - a0.updates;
        if (!a1.open || a1.hidden) fail('ai panel: I did not open it');
        if (!(arrived > 0 && drawn >= Math.min(0.8 * arrived, arrived - 1))) fail(`ai panel: ${drawn} redraws for ${arrived} camera frames`);
        await trPage.keyboard.press('i');
        if (!(await trPage.evaluate(() => document.getElementById('ai-panel').hidden))) fail('ai panel: I did not close it');
        // Closed means not on screen: the panel's display: flex once overrode the hidden attribute,
        // and an empty, never-drawn panel stood over the view (David saw black camera images).
        if (!(await trPage.evaluate(() => getComputedStyle(document.getElementById('ai-panel')).display === 'none'))) fail('ai panel: closed but still displayed');
        console.log(`ai panel: ${drawn} redraws for ${arrived} camera frames in ${((a1.now - a0.now) / 1000).toFixed(1)} s, ${a1.ms} ms per redraw; ${a1.hud.boxes} boxes over the view; ${a1.fps} fps and ${a1.dc} draw calls with the panel open (SwiftShader); screenshot shot-ai.png`);
      }
      if (live) console.log(`train-quick: ${rep.views} views, ${rep.epochs} epochs in ${rep.seconds} s; validation accuracy ${r1.accuracy}% then ${r2.accuracy}% on ${r2.samples} samples; page at ${rep.mainFpsWhileTraining} frames/s while training; detection ${live.wide.ms} ms (wide) and ${live.narrow.ms} ms (narrow) per frame, ${live.wide.dropped + live.narrow.dropped} frames dropped`);
    }
    // The cache (M5.6, #95): a reload of the plain page uses what #train-quick stored; a cached set
    // of another version is ignored, and the bundled weights are used instead.
    if (trApp && trApp.learned) {
      const L = trApp.learned;
      if (!(L.cached && trApp.weights.source === 'trained' && trApp.driver === 'net')) fail(`train-quick: learned ${JSON.stringify({ L, w: trApp.weights, d: trApp.driver })}`);
      console.log(`train-quick: whole run ${L.seconds} s (${JSON.stringify(L.times)}), cached ${L.cached}`);
      let loads = 0;
      const reload = async () => {
        await trPage.goto(`${base}?load=${++loads}`);           // a new URL each time: exactly one page load
        await trPage.waitForFunction(() => window.__app && window.__app.phase === 'run', null, { timeout: 120000, polling: 500 }).catch(() => {});
        return trPage.evaluate(() => ({ w: window.__app.weights, driver: window.__app.driver }));
      };
      const r1 = await reload();
      if (!(r1.w && r1.w.source === 'cache' && r1.w.created === trApp.weights.created && r1.driver === 'net')) fail(`cache: reload gave ${JSON.stringify(r1)}`);
      await trPage.evaluate(() => new Promise((done) => {
        const req = indexedDB.open('onvezeto-auto', 1);
        req.onsuccess = () => { const db = req.result, tx = db.transaction('kv', 'readwrite'), st = tx.objectStore('kv'), g = st.get('onvezeto-auto-weights');
          g.onsuccess = () => { st.put({ ...g.result, version: -1 }, 'onvezeto-auto-weights'); }; tx.oncomplete = () => { db.close(); done(); }; };
      }));
      const r2 = await reload();
      if (!(r2.w && r2.w.source === 'bundled' && /version/.test(r2.w.cache))) fail(`cache: a stale version gave ${JSON.stringify(r2)}`);
      else console.log(`cache: reload used the cached set (${r1.w.created}); a stale version was ignored (${r2.w.cache}), bundled weights used`);
    } else fail('train-quick: no learned report');
    await trPage.close();

    // #perception-quick (M4 exit run, #77): quick training, then 15 simulated s of driving with
    // every detection scored against the simulator. The quick network is weak; this checks that
    // the scoring runs end to end and reports sane numbers, not that the targets are met.
    const { page: scPage, app: scApp } = await open(`${base}#perception-quick`, 'perception-quick', 600000);
    const sc = scApp && scApp.perceptionScore;
    if (!sc || !sc.exit) fail(`perception-quick: no score (${scApp && scApp.phase})`);
    else {
      const vals = Object.values(sc.exit).filter((v) => v !== null);
      if (!vals.every((v) => v >= 0 && v <= 100 || Number.isInteger(v))) fail(`perception-quick: odd numbers ${JSON.stringify(sc.exit)}`);
      if (!(sc.exit.lightTicks30 >= 0 && sc.detections.length > 0)) fail(`perception-quick: empty report ${JSON.stringify(sc.exit)}`);
      console.log(`perception-quick (weak quick network): ${JSON.stringify(sc.exit)}`);
    }
    await scPage.close();

    // #fps-quick: the frame-rate page runs to the end and reports its numbers.
    const { page: fpsPage, app: fpsApp } = await open(`${base}#fps-quick`, 'fps-quick');
    const run = fpsApp && fpsApp.fpsRun;
    if (!run || !(run.all.frames > 0 && run.drawCalls > 0 && run.capture.medianMs > 0)) fail('fps-quick: no result');
    else console.log(`fps-quick (SwiftShader, not representative): ${run.all.medianFps} fps median, ${run.drawCalls} draw calls, ${run.triangles} triangles, capture ${run.capture.medianMs} ms`);
    await fpsPage.close();

    const { page: filePage } = await open(pathToFileURL(join(DIST, 'index.html')).href, 'file://');
    await filePage.close();

    // Module-level browser tests (test/browser/*.mjs, e.g. the RGB-D camera) bring their own page
    // and use node:test; run them in a child process so their output stays readable.
    const suites = readdirSync('test/browser').filter((f) => f.endsWith('.mjs')).map((f) => join('test/browser', f));
    if (suites.length) {
      console.log(`\nnode --test ${suites.join(' ')}`);
      const r = spawnSync(process.execPath, ['--test', '--test-reporter=spec', ...suites], { stdio: 'inherit' });
      if (r.status !== 0) fail(`browser suites failed (${suites.join(', ')})`);
    }
  } else if (mode === 'bench') {
    const { page, app } = await open(`${base}#bench`, 'bench');
    if (app && app.phase === 'done') {
      console.log(JSON.stringify(app.bench, null, 2));
      await page.screenshot({ path: 'shot-bench.png' });
      console.log('screenshot shot-bench.png');
    } else fail(`bench: ended in phase ${app && app.phase}`);
    await page.close();
  } else if (mode === 'perception') {
    // The full M4 exit run (#77): full training, then 120 simulated s scored. Takes a while in
    // SwiftShader (collection, twelve epochs, then the drive).
    const { page, app } = await open(`${base}#perception`, 'perception', 3600000);
    if (app && app.phase === 'done' && app.perceptionScore) console.log(JSON.stringify(app.perceptionScore, null, 1));
    else fail(`perception: ended in phase ${app && app.phase}`);
    await page.close();
  } else if (mode === 'fps') {
    const { page, app } = await open(`${base}#fps`, 'fps');
    if (app && app.phase === 'done') {
      console.log(JSON.stringify(app.fpsRun, null, 2));
      await page.screenshot({ path: 'shot-fps.png' });
    } else fail(`fps: ended in phase ${app && app.phase}`);
    await page.close();
  } else {
    fail(`unknown mode "${mode}" (use run, bench, fps or perception)`);
  }
} finally {
  await browser.close();
  server.close();
}

if (failures.length) { console.log(`\n${failures.length} failure(s)`); process.exit(1); }
console.log('\nbrowser test passed');
