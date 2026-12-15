// Önvezető autó: a car drives itself through a procedurally generated city, seeing and steering
// with small neural networks trained in the browser. This is the M0 skeleton: renderer, page
// shell and the start-up phase machine, ported from the drone (reference/felderito-dron/src/
// main.js). The scene is the generated city (M1); #bench keeps the placeholder scene, whose known
// geometry the M0 measurements were made on.
import * as THREE from 'three';
import { createPlaceholderWorld } from './world/placeholder.js';
import { createCityWorld } from './world/city-world.js';
import { applySky, Rain, RAIN_LAYER, TIMES, TIME_NAMES } from './world/sky.js';
import { runBench, showBench } from './bench/page.js';
import { runFps, showFps } from './bench/fps.js';
import { FreeCamera } from './ui/freecam.js';
import { CarMesh, CAR } from './sim/car-mesh.js';
import { nearestLane, pointAt, SPEED_LIMIT } from './world/lanes.js';
import { rngFor, SALT } from './world/city.js';
import { makeSolidMaterial } from './world/geometry.js';
import { Minimap } from './ui/minimap.js';
import { Vehicle, STEP, VEHICLE, SpeedController } from './sim/vehicle.js';
import { ChaseCamera, CockpitCamera } from './ui/carcam.js';
import { XRCockpit } from './ui/xr.js';
import { COMFORT } from './ui/comfort.js';
import { DriveKeys } from './ui/drive-keys.js';
import { GamepadInput } from './ui/gamepad.js';
import { RoutePlanner, nextTurn, limitAt, routePoint, planRoute } from './sim/route.js';
import { ExpertDriver } from './sim/expert.js';
import { buildRouteOverlay } from './ui/route-overlay.js';
import { TrafficLights } from './sim/lights.js';
import { buildSignalMeshes } from './sim/lights-mesh.js';
import { layoutSigns } from './world/signs.js';
import { buildSignMeshes } from './world/signs-mesh.js';
import { Traffic } from './sim/traffic.js';
import { TrafficMesh } from './sim/traffic-mesh.js';
import { BikeMesh } from './sim/bike-mesh.js';
import { BIKE } from './sim/bike-dims.js';
import { Pedestrians } from './sim/pedestrians.js';
import { PedestrianMesh } from './sim/pedestrian-mesh.js';
import { EventLog } from './sim/events.js';
import { CollisionMonitor } from './sim/collisions.js';
import { buildSolidWorld } from './sim/solid.js';
import { SensorRig, RIG } from './sensors/rig.js';
import { collectDataset, newDataset, packDataset, trainPerception, DATASET, TRAINING } from './train/perception.js';
import { PerceptionRunner } from './perception/runner.js';
import { perceptionNet } from './perception/net.js';
import perceptionWorkerCode from 'worker:./perception/worker.js';
import { Tracker } from './perception/tracker.js';
import { EgoGrid, GRID, CH } from './perception/grid.js';
import { AiView } from './ui/ai-view.js';
import { RearView } from './ui/rear-view.js';
import { PerceptionScore } from './truth/score.js';
import { sceneObjects } from './truth/objects.js';
import { visibleObjects } from './truth/visible.js';
import { Hud } from './ui/hud.js';
import { DemoRecorder, DEMO } from './train/demos.js';
import { INPUT_SIZE, fillInputs, lightAhead, leadAhead } from './driving/inputs.js';
import { DrivingRunner } from './driving/runner.js';
import drivingWorkerCode from 'worker:./driving/worker.js';
import { splitByStretch, packDriving, mergeDemos, DRIVING_TRAINING, DAGGER } from './train/driving.js';
import { SPEED_SCALE } from './driving/net.js';
import { SafetyLayer, ObstacleGrid, reversedCar, backwards, REVERSE } from './safety/safety.js';
import { LaneKeep } from './safety/lane-keep.js';
import { GuardLog, GUARD_LOG } from './ui/guard-log.js';
import { Shadow, shadowText } from './driving/shadow.js';
import { BAD, pickStopped, pickWalker, pickRed, runSeed, summarize } from './sim/bad-driver.js';
import { WeightCache, indexedDbStore, encodeWeights, decodeWeights, whyUnusable, paramSizes, WEIGHTS_VERSION } from './train/cache.js';
import { drivingNet } from './driving/net.js';
import bundledWeights from './weights/bundled.js';
import { mulberry32 } from './noise.js';
import { CLASSES, CLASS } from './perception/classes.js';

const $ = (id) => document.getElementById(id);
const hash = location.hash || '';
const QUICK = /quick/.test(hash);                       // small training run, for testing (used from M4)
const LANES = /lanes/.test(hash);                       // draw the lane graph over the city (M1.2)
const ROUTE = /route/.test(hash);                       // draw the planned route (M2.4)
const LIGHTS = /lights/.test(hash);                     // signal states on the minimap (M3.1)
// #drive (M5.3): record the expert, train the driving network, let it drive. Without traffic by
// default (the #92 lap); #drive-cars30-people50 puts it in the full city.
const DRIVE_RUN = /drive/.test(hash);
// #dagger (M5.4): as #drive, then one DAgger round: the network drives, the expert labels, retrain.
// With traffic by default (30 cars, 50 pedestrians), as #93 asks.
const DAGGER_RUN = /dagger/.test(hash);
const CARS = Number((hash.match(/cars(\d+)/) || [])[1] ?? (DRIVE_RUN ? 0 : 30));   // other cars (M3.2), #cars0 for none
const PEOPLE = Number((hash.match(/people(\d+)/) || [])[1] ?? (DRIVE_RUN ? 0 : 50));  // pedestrians (M3.4), #people0 for none
const SENSORS = !/nosensors/.test(hash);                // the car's cameras (M4.1); #nosensors turns them off
const SAFETY_ON = !/nosafety/.test(hash);               // the safety layer under the driving network (M5.5); #nosafety for the comparison
const GUARDIAN_ON = !/noguardian/.test(hash);           // the same layer under a person's controls (M6.1); #noguardian for the comparison
const GUARD_LIMITER = !/nolimiter/.test(hash);          // the guardian's speed limiter (M6.2); #nolimiter turns it off
const LANE_KEEP_ON = !/nolanekeep/.test(hash);          // the lane-departure nudge under a person (M6.4); #nolanekeep turns it off
const GUARD_SIGNALS = !/nosignals/.test(hash);          // signalled junctions from the sat-nav (M6.2); #nosignals turns them off
const TAKEOVER_ON = !/notakeover/.test(hash);            // the safety driver who steers the network back (M6.9); #notakeover: rescues only
const NET_MAPPED = !/netunmapped/.test(hash);            // the network's safety layer reads lights through the map (M7.1); #netunmapped: any red
// Time of day and rain (M7.2): #dusk, #night, #rain; N cycles the time of day, V turns rain on and off.
const TIME0 = /night/.test(hash) ? 'night' : /dusk/.test(hash) ? 'dusk' : 'day';
const RAIN0 = /rain/.test(hash);
const SCORE = /perception/.test(hash);                  // the M4 exit run: train, then score perception while driving (#77)
const DUMP = /dump/.test(hash);                          // keep raw views and frames for offline tuning (tools/perception-dump.mjs, tools/perception-lab.mjs)
const SCORE_STORED = /stored/.test(hash);                   // with #perception: score the stored (bundled or cached) weights, no training
const TRAIN = /train/.test(hash) || (SCORE && !DUMP && !SCORE_STORED);            // collect, train the perception network, then drive (M4.4)
const DATASET_RUN = /dataset/.test(hash);               // collect the perception dataset and report it (M4.3)
const DEMOS_RUN = /demos/.test(hash);                   // record the expert's demonstrations and report them (M5.2)
const SYNC_READ = /syncread/.test(hash);
const AI_PANEL = /(^#|[#-])ai($|-)/.test(hash);           // open the "what the AI sees" panel at start (M4.7; also the I key)
// M5.6 (#95): #train on its own is the whole training run (perception, demonstrations, driving,
// one DAgger round), the one the "Tanítás újra" button starts; it caches the result. With another
// run (#train-drive, #perception, ...) it trains perception only, as before. The plain page drives
// with stored weights: the cache, else the bundled ones; #nocache skips the cache.
const LEARN = TRAIN && !(SCORE || DATASET_RUN || DEMOS_RUN || DRIVE_RUN || DAGGER_RUN);
const STORED = !TRAIN && (SCORE_STORED || !(SCORE || DATASET_RUN || DEMOS_RUN || DRIVE_RUN || DAGGER_RUN));
const NOCACHE = /nocache/.test(hash);
const EXPERT = /expert/.test(hash);
// #eval (M5.7, #96): the stored networks drive 20 simulated minutes in traffic from the start
// pose, scored against the simulator (collisions, red lights, safety interventions, lateral
// error); with #nosafety for the comparison. #eval-quick drives 30 s. npm run drive-eval runs it.
// #bad (M6.2, #105): scripted bad drivers, the M6 exit run. Each run puts the car in a scene
// (#bad-stopped, #bad-walker, #bad-red; all three without one), already moving, and holds the
// throttle to the floor while the steering follows the lane; the guardian has to prevent the
// crash. #bad50 runs per scene (default 50, #bad-quick 3); with #noguardian for the comparison.
// npm run bad-driver runs it.
const BAD_RUN = /(^#|[#-])bad(\d+|-|$)/.test(hash);
const BAD_SCENES = BAD.scenes.filter((sc) => new RegExp(`[#-]${sc}($|-)`).test(hash));
const BAD_COUNT = Number((hash.match(/bad(\d+)/) || [])[1]) || (QUICK ? 3 : 50);
const BAD_FROM = Number((hash.match(/from(\d+)/) || [])[1]) || 0;   // first run index, so a scene's runs can be split over pages
const EVAL = /eval/.test(hash);
// Cyclists (M7.3, #126): #bikes8 (8 by default on the page; none in the training and exit runs,
// so their numbers stay comparable; #bikes0 for none).
const BIKES = Number((hash.match(/bikes(\d+)/) || [])[1] ?? (TRAIN || SCORE || DATASET_RUN || DEMOS_RUN || DRIVE_RUN || DAGGER_RUN || BAD_RUN || EVAL ? 0 : 8));                     // start with the expert at the wheel even with stored weights
let seed = Number((hash.match(/w(\d+)/) || [])[1]) || 2026;

const CONFIG = {
  quick: QUICK,
  minimapInterval: 100,           // ms between minimap redraws
};

// ---------------------------------------------------------------------------
// Renderer, scene, camera
// ---------------------------------------------------------------------------
const canvas = $('view');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(60, 1, 0.5, 1500);
const freecam = new FreeCamera(camera, canvas);
const minimap = new Minimap($('minimap'));
const chase = new ChaseCamera(camera);
const cockpit = new CockpitCamera(camera);
// The headset cockpit (M7.4): only when the browser offers immersive VR; otherwise the page is
// unchanged. While it presents, the session drives the frame loop instead of the window.
const xrCockpit = new XRCockpit(renderer, scene, { onStart: xrStarted, onEnd: xrEnded });
let viewBeforeXr = 'chase', speedCap = Infinity;
const driveKeys = new DriveKeys();
// A gamepad (M6.6) drives next to the keys: whichever was touched last. Its buttons do what the
// gear keys, M, C and I do.
const gamepad = new GamepadInput();
gamepad.onButton = (name) => {
  if (state.phase !== 'run') return;
  if (name === 'gearUp' || name === 'gearDown') {
    if (state.driver === 'manual') driveKeys.shift(name === 'gearUp' ? 1 : -1, vehicle.speed, gamepad.brake > 0.5);
  } else if (name === 'driver') freecam.onKey('m');
  else if (name === 'view') freecam.onKey('c');
  else if (name === 'ai') freecam.onKey('i');
  else if ((name === 'left' || name === 'right') && state.driver === 'manual') setIndicator(name === 'left' ? -1 : 1);
};
window.addEventListener('keydown', () => { gamepad.active = false; });

let world = null;
function loadWorld(newSeed, create = (sd) => createCityWorld(sd, { showLanes: LANES })) {
  if (world) {
    scene.remove(world.group);
    world.group.traverse((o) => { if (o.geometry) o.geometry.dispose(); });
  }
  seed = newSeed;
  world = create(seed);
  scene.add(world.group);
  scene.background = world.background;
  scene.fog = world.fog;
}

function resize() {
  if (state.phase === 'fps' || renderer.xr.isPresenting) return;   // fixed 1080p while measuring; the headset sets its own size
  const w = canvas.clientWidth, h = canvas.clientHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  const hud = $('hud'), dpr = Math.min(window.devicePixelRatio || 1, 2);
  hud.width = w * dpr; hud.height = h * dpr;
}
window.addEventListener('resize', resize);

// ---------------------------------------------------------------------------
// Phase state machine. Tests wait on window.__app.phase: init → world → (training, from M4) → run.
// ---------------------------------------------------------------------------
const state = { phase: 'init', seed, fps: 0, frameCount: 0, config: CONFIG };
const events = new EventLog();                // M3.5, filled by the referee and the traffic
let referee = null, walls = null;
window.__app = state;

const nextFrame = () => new Promise((r) => requestAnimationFrame(r));
function progress(title, detail, fraction) {
  $('load-title').textContent = title;
  $('load-detail').textContent = detail;
  $('load-bar').style.width = `${Math.round(fraction * 100)}%`;
}

// ---------------------------------------------------------------------------
// Main loop (no allocation per frame)
// ---------------------------------------------------------------------------
let last = performance.now(), frames = 0, fpsT = last, mapT = 0, mainCalls = 0, mainTriangles = 0;
// Views (M2.3): C cycles chase → cockpit → free. The hint line and the panel name the active one.
const VIEWS = ['chase', 'cockpit', 'free'];
const VIEW_NAMES = { chase: 'követő', cockpit: 'vezetőülés', free: 'szabad' };
// Chase view (M5.1): dragging turns the view round the car, scrolling zooms, F/L/R jump to the
// front or the sides.
const ORBIT_HINT = 'egérhúzás: körbejárás · F/L/R: elölről / balra / jobbra';
const HINTS = {
  expert: 'Az autó magát vezeti · térkép: kattints egy célért · M: kézi vezetés · O: szabad vezetés · N: napszak · V: eső · C: nézet · I: MI nézet · K: sávok',
  net: 'A neurális háló vezet · térkép: kattints egy célért · M: szakértő · O: szabad vezetés · N: napszak · V: eső · C: nézet · I: MI nézet · K: sávok',
  manual: '↑/W: gáz · ↓/S: fék · Shift / Cmd: fokozat fel / le (R · N · D) · ←/→ vagy A/D: kormány · Q / E vagy [ / ]: index · O: szabad vezetés · M: önvezetés · N: napszak · V: eső · C: nézet · I: MI nézet · K: sávok',
  free: 'W/A/S/D: mozgás · egérhúzás: nézelődés · Q/E vagy görgő: magasság · Shift: gyorsabban · C: nézet · M: kézi/önvezetés · I: MI nézet · K: sávok',
};
state.gamepad = () => ({ connected: gamepad.connected, active: gamepad.active, steer: gamepad.steer, throttle: gamepad.throttle, brake: gamepad.brake });
let padShown = false;
const PAD_HINT = 'Kontroller: bal kar: kormány · jobb ravasz: gáz · bal ravasz: fék · RB / LB: fokozat · ◀ / ▶: index · Y: vezető · X: nézet · B: MI nézet';
function setView(mode) {
  state.viewMode = mode;
  driveKeys.active = state.driver === 'manual' && mode !== 'free';
  if (mode === 'chase') chase.snap(vehicle);
  else if (mode === 'cockpit') cockpit.snap(vehicle);
  else {
    // Leave the car view from where the camera is, looking the same way.
    camera.getWorldDirection(lookDir);
    freecam.lookFrom(camera.position.x, camera.position.y, camera.position.z,
      camera.position.x + lookDir.x, camera.position.y + lookDir.y, camera.position.z + lookDir.z);
  }
  // From the driver's seat the car's own body would fill the lower half of the view (the low-poly
  // body has no interior, and its sloped bonnet sits close below the eye), so the car is hidden.
  // The sensor cameras of M4 sit at the same place and must not see the car either.
  car.group.visible = mode !== 'cockpit';
  $('st-view').textContent = VIEW_NAMES[mode];
  $('hint').textContent = mode === 'free' ? HINTS.free : padShown && state.driver === 'manual' ? PAD_HINT
    : mode === 'chase' ? `${ORBIT_HINT} · ${HINTS[state.driver]}` : HINTS[state.driver];
}
// Orbiting the chase view (M5.1, #90). Only the main view moves: the car's sensor cameras keep
// their mounts on the body (sensors/rig.js), whatever the viewer does.
const PRESET_KEYS = { f: 'front', l: 'left', r: 'right' };
let orbitDrag = null;
canvas.addEventListener('pointerdown', (e) => { if (state.viewMode === 'chase') orbitDrag = { x: e.clientX, y: e.clientY }; });
canvas.addEventListener('pointermove', (e) => {
  if (!orbitDrag || state.viewMode !== 'chase') return;
  chase.orbit(e.clientX - orbitDrag.x, e.clientY - orbitDrag.y);
  orbitDrag.x = e.clientX; orbitDrag.y = e.clientY;
});
canvas.addEventListener('pointerup', () => { orbitDrag = null; });
canvas.addEventListener('wheel', (e) => { if (state.viewMode === 'chase') chase.zoomBy(Math.exp(e.deltaY * 0.001)); });
state.chase = () => ({ preset: chase.preset, yaw: chase.yaw, elev: chase.elev, zoom: chase.zoom });
state.lanesShown = () => !!(world && world.laneOverlay && world.laneOverlay.visible);
// Where a sensor camera sat on the car at its last capture, in the car's frame (browser test:
// orbiting the main view must leave it on its mount).
state.sensorMount = (name = 'wide') => {
  if (!rig) return null;
  const f = rig.frames[name], p = rig.cams[name].camera.position, c = Math.cos(f.heading), sn = Math.sin(f.heading);
  return { frame: f.frame, forward: (p.x - f.x) * c + (p.z - f.z) * sn, right: -(p.x - f.x) * sn + (p.z - f.z) * c, up: p.y };
};
const lookDir = new THREE.Vector3();
// Tests and screenshots place the camera: window.__app.view([x, y, z], [tx, ty, tz]) switches to
// the free camera first.
state.view = (pos, look) => { if (state.viewMode !== 'free') setView('free'); freecam.lookFrom(...pos, ...look); };
state.camera = freecam.pose;                                // read by the browser test
state.eye = camera.position;                                // where the active camera is
// The indicator keys: Q / E, and [ / ] (David's test round, 2026-12-14). By key or by the
// physical key, so [ and ] work on layouts that put other letters there (ő / ú on a Hungarian one).
const INDICATOR_KEYS = { q: -1, e: 1, '[': -1, ']': 1 }, INDICATOR_CODES = { BracketLeft: -1, BracketRight: 1 };
freecam.onKey = (k, code) => {
  if (k === 'k' && world && world.laneOverlay) world.laneOverlay.visible = !world.laneOverlay.visible;
  if (PRESET_KEYS[k] && state.phase === 'run') {
    if (state.viewMode !== 'chase') setView('chase');
    chase.setPreset(PRESET_KEYS[k]);
  }
  const side = INDICATOR_KEYS[k] || INDICATOR_CODES[code] || 0;
  if (side && state.phase === 'run' && state.driver === 'manual' && state.viewMode !== 'free') setIndicator(side);
  if (k === 'c' && state.phase === 'run') setView(VIEWS[(VIEWS.indexOf(state.viewMode) + 1) % VIEWS.length]);
  if (k === 'i' && state.phase === 'run') setAiPanel(!state.aiPanel.open);
  if (k === 'n' && state.phase === 'run') setSky(TIMES[(TIMES.indexOf(state.sky.time) + 1) % TIMES.length], state.sky.rain);
  if (k === 'v' && state.phase === 'run') setSky(state.sky.time, !state.sky.rain);
  // O: free driving (M6.9); from self-driving it takes the wheel too.
  if (k === 'o' && state.phase === 'run') {
    if (!override && state.driver !== 'manual') { override = true; setDriver('manual'); setOverride(true); } else setOverride(!override);
  }
  // M: expert → by hand → the network (once trained, M5.3) → expert.
  if (k === 'm' && state.phase === 'run') setDriver(state.driver === 'expert' ? 'manual' : state.driver === 'manual' && driving && driving.ready ? 'net' : 'expert');
};

// The car's motion runs in fixed 1/60 s steps whatever the frame rate (vehicle.js); the frame
// takes as many steps as the time it covers.
// simClock is the simulation time in seconds, advanced only in fixed steps; the lights run on it.
let simTime = 0, simClock = 0, spin = 0;
let simHook = null;                                        // called after every fixed step (the demo recorder, M5.2)
function stepCar(dt) {
  simTime += dt;
  while (simTime >= STEP) {
    simTime -= STEP;
    simClock += STEP;
    const before = vehicle.distance;
    if (state.driver === 'expert' && traffic) {
      // In traffic the expert steers and the traffic model sets its speed (M3.6).
      traffic.step(simClock);
    } else {
      let ctl;
      if (state.driver === 'expert') {
        ctl = expert.update(vehicle);
        // Demonstrations in an empty city (M5.3): the recorder's push, as traffic.js adds it.
        if (egoPush.egoSteerOffset) {
          pushedCtl.steer = Math.max(-1, Math.min(1, ctl.steer + egoPush.egoSteerOffset));
          pushedCtl.throttle = ctl.throttle; pushedCtl.brake = ctl.brake;
          ctl = pushedCtl;
        }
      } else if (state.driver === 'net') ctl = netControls();
      else if (badScript) ctl = guardManual(badScript());
      else {
        followManual();
        if (state.viewMode === 'free') ctl = IDLE;
        else if (gamepad.active) ctl = guardManual(gamepad.update(vehicle.speed, driveKeys.gear, VEHICLE));
        else ctl = guardManual(driveKeys.update(vehicle.speed, VEHICLE));
      }
      vehicle.step(ctl);
      if (traffic) traffic.step(simClock);
    }
    if (walls) walls.resolve(vehicle, simClock);           // nothing is driven through (#66)
    if (state.driver !== 'manual' && expert.route !== route) setRoute(expert.route);   // the next trip was joined on
    spin += (vehicle.distance - before) / CAR.wheelRadius;
    if (people) people.step(simClock, carRecords);
    if (referee) referee.check(simClock);
    if (simHook) simHook(simClock);
  }
  if (people) peopleMesh.update(people.people);
  if (trafficMesh) trafficMesh.update(traffic ? traffic.agents : [], world.parked);
  if (bikeMesh) bikeMesh.update(traffic.bikes);
  car.setPose(vehicle.x, vehicle.z, vehicle.heading);
  car.setWheels(vehicle.steer, spin);
  carLamps();
  const s = state.car;
  s.x = vehicle.x; s.z = vehicle.z; s.heading = vehicle.heading; s.speed = vehicle.speed; s.steer = vehicle.steer;
  if (state.driver !== 'manual') {
    s.lateral = expert.lateral;
    s.maxLateral = Math.max(s.maxLateral, Math.abs(expert.lateral));
    s.trips = expert.trips;
  }
}

// M toggles between the expert and driving by hand (M2.5). Back to the expert, it plans a new
// trip from the lane nearest the car and pulls the car back onto it.
const DRIVER_NAMES = { expert: 'szakértő', manual: 'kézi', net: 'neurális háló' };
function setDriver(mode) {
  state.driver = mode;
  driveKeys.gear = 'D';                                    // taking over, the car is in drive
  if (mode === 'expert' || mode === 'net') replanExpert();
  if (mode === 'net') { netPid.reset(); netStall = 0; }
  safetyReady = false;                                     // until the next wide image
  const shown = safetyOn();
  $('ai-shadow').hidden = !(mode === 'manual' && driving && driving.ready);
  if (mode === 'manual') { shadow.reset(); shadowSeen = driving ? driving.action.id : -1; $('ai-shadow').textContent = 'Az MI ezt tenné: vár a következő képre'; }
  $('ai-safety').hidden = !shown;
  if (shown) $('ai-safety').textContent = 'Biztonsági réteg: vár a következő képre';
  if (traffic) traffic.setEgoDriven(mode === 'expert');
  $('st-driver').textContent = DRIVER_NAMES[mode] + (override && mode === 'manual' ? ' · szabad' : '');
  if (mode === 'net') takeoverT = -1;
  setView(state.viewMode);                                 // refreshes the hint line
  // Who drives now, in the middle of the screen for a moment (M6.6): a switch must never go unnoticed.
  if (state.phase === 'run') showDriverToast(mode);
}
const TOASTS = { manual: 'Kézi vezetés: a tiéd a kormány', expert: 'Önvezetés: szakértő', net: 'Önvezetés: neurális háló' };
let toastTimer = 0;
function showDriverToast(mode) {
  showToast(TOASTS[mode] + (mode === 'manual' && GUARDIAN_ON ? (override ? ' · szabad vezetés (O)' : ' · a védőrendszer figyel') : ''));
}
function showToast(text) {
  const el = $('driver-toast');
  el.textContent = text;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 2500);
  state.toast = el.textContent;
}
const IDLE = { steer: 0, throttle: 0, brake: 0.3 };
// Other cars see ours through the expert's place on its route (traffic.js locate), which only
// moved while the expert or the network drove: a car driven by hand stood, for the traffic, where
// the person took over, and cars drove into it (found by the M6 browser test). By hand the expert
// now follows the car along its route, and a new route is planned from where the car is once it
// is more than 3 m off it (at most once a second).
let followAt = -Infinity;
function followManual() {
  expert.update(vehicle);
  if (Math.abs(expert.lateral) > 3 && simClock - followAt > 1) { followAt = simClock; replanExpert(); }
}
// Tests put the car somewhere, standing (the guardian test drives it at a parked car, M6.1). The
// sensors start over: the safety layer waits for an image taken from there.
state.placeCar = (x, z, heading) => {
  vehicle.x = x; vehicle.z = z; vehicle.heading = heading; vehicle.speed = 0; vehicle.steer = 0;
  safetyReady = false;
  safety.forget();
  safetyQuiet = Infinity;                                   // a new scene: its first intervention is counted on its own
  laneKeep.forget();
  rearReady = false;
  if (state.viewMode === 'free') setView('chase');
  else if (state.viewMode === 'chase') chase.snap(vehicle);
};
// A car broken down in its lane, with the ego car placed `gap` m behind it in the same lane and
// nothing in between (the guardian's tests, M6.1). Ground truth picks the scene; the car's
// cameras see it like any other. With bike = true it is a cyclist stopped in the lane (M7.3).
state.stopCarAhead = (gap = 30, bike = false) => {
  if (!traffic) return null;
  const p = { x: 0, z: 0, heading: 0 };
  for (const a of traffic.agents) {
    if (a.ego || !a.bike !== !bike || a.broken || a.lane < 0) continue;
    const lane = world.lanes.lanes[a.lane];
    if (lane.kind !== 'road' || a.laneS < gap + 3) continue;
    if (signalMap && signalMap[a.lane]) continue;            // not before a signalled line: the car must stop for the car (M6.2)
    if (traffic.agents.some((b) => b !== a && b.lane === a.lane && b.laneS < a.laneS && b.laneS > a.laneS - gap - 8)) continue;
    traffic.breakDown(a.id);
    a.vehicle.speed = 0;                                   // standing at once, where it was
    pointAt(lane, a.laneS - gap, p);
    state.placeCar(p.x, p.z, p.heading);
    return { id: a.id, x: a.vehicle.x, z: a.vehicle.z, heading: a.vehicle.heading, bike };
  }
  return null;
};        // the car waits while you look around
// The same broken-down car, with the ego car placed `gap` m ahead of it in its lane, facing the
// same way: reversing by hand runs into it (the rear guardian's test, M6.7).
state.stopCarBehind = (gap = 12) => {
  if (!traffic) return null;
  const p = { x: 0, z: 0, heading: 0 };
  for (const a of traffic.agents) {
    if (a.ego || a.bike || a.broken || a.lane < 0) continue;
    const lane = world.lanes.lanes[a.lane];
    if (lane.kind !== 'road' || a.laneS + gap + 10 > lane.length || a.laneS < 3) continue;
    if (traffic.agents.some((b) => b !== a && b.lane === a.lane && b.laneS > a.laneS - 8 && b.laneS < a.laneS + gap + 12)) continue;
    traffic.breakDown(a.id);
    a.vehicle.speed = 0;
    pointAt(lane, a.laneS + gap, p);
    state.placeCar(p.x, p.z, p.heading);
    return { id: a.id, x: a.vehicle.x, z: a.vehicle.z, heading: a.vehicle.heading };
  }
  return null;
};

// The driving network at the wheel (M5.3, #92). Its latest answer (steering, target speed) holds
// until the next grid's answer arrives; a PID turns the target speed into throttle and brake, as
// for the expert. The expert rides along without driving: it keeps the route, the sat-nav's next
// turn and the lateral error up to date (all scoring and navigation, none of it reaches the
// network but the next turn and the limit). If the car ends up more than DRIVE.rescueLateral from
// the route, or stands still for DRIVE.stallTime while the expert would drive on (stuck against a
// kerb or a wall), it is put back on the route where it left it, standing, facing along it: a
// rescue, as a safety driver would take the wheel. (Letting the expert drive back proved worse: a
// car wedged against a wall stayed wedged.)
const DRIVE = Object.freeze({ rescueLateral: 2, stallTime: 4, interval: 0.1 });
// The safety driver on the page (M6.9): takes the wheel past `lateral` m off the route, gives it
// back after at least `min` s once within `back` m; the car is put back only past `rescueLateral`
// m meanwhile, or after `max` s. #notakeover turns it off (rescues only, as in a scored drive).
const TAKEOVER = Object.freeze({ lateral: 1, back: 0.3, min: 1, max: 6, rescueLateral: 3.5 });
let takeoverT = -1;                                        // s the safety driver has had the wheel; -1: the network has it
const egoPush = { egoSteerOffset: 0 }, pushedCtl = { steer: 0, throttle: 0, brake: 0 };
const netCtl = { steer: 0, throttle: 0, brake: 0 }, netPid = new SpeedController();
let driving = null, netStall = 0;
const rescuePoint = { x: 0, z: 0, heading: 0 };
state.driveLive = { rescues: 0, lateralRescues: 0, stallRescues: 0, actions: 0, takeovers: 0 };
function netControls() {
  expert.update(vehicle);
  // Standing while the expert would go: in traffic, while its IDM would accelerate (not at a red
  // light or behind a queue); in an empty city, while its speed profile is above walking pace.
  // Not when the expert's only reason to move is to creep up to a stop line a few metres on: the
  // safety layer stops for a red head a little short of the expert's line (M5.7), and that wait
  // is not a stall.
  const wouldGo = traffic ? traffic.ego.acc > 0.5 && traffic.ego.stopAt > 8 : expert.targetSpeed > 2;
  netStall = Math.abs(vehicle.speed) < 0.3 && wouldGo ? netStall + STEP : 0;
  const lateral = Math.abs(expert.lateral);
  // On the page (not in a scored drive, whose rescues are the measure): a drift is caught early
  // by a safety driver who steers back to the route and hands the wheel back (M6.9, takeover).
  // The car being put back on the route, a jump David saw as the car going forward and then back,
  // is left for a car stuck or still drifting away under the safety driver.
  if (TAKEOVER_ON && state.phase === 'run') {
    // Also from standing (M7.1): a car that drifted against a parked car or the kerb was held by
    // its own safety layer until the stall rescue put it back.
    if (takeoverT < 0 && lateral > TAKEOVER.lateral) {
      takeoverT = 0;
      state.driveLive.takeovers++;
      events.add('safety', simClock, ['ego'], vehicle.x, vehicle.z, { driver: 'net', cause: 'takeover', distance: Math.round(lateral * 100) / 100, speed: Math.round(vehicle.speed * 100) / 100, brake: false });
    } else if (takeoverT >= 0) {
      takeoverT += STEP;
      if (takeoverT > TAKEOVER.min && lateral < TAKEOVER.back) takeoverT = -1;
    }
  }
  const holding = takeoverT >= 0 && takeoverT < TAKEOVER.max;
  if ((holding ? lateral > TAKEOVER.rescueLateral : lateral > DRIVE.rescueLateral) || netStall > DRIVE.stallTime) {
    if (state.phase === 'run') events.add('safety', simClock, ['ego'], vehicle.x, vehicle.z, { driver: 'net', cause: 'rescue', stall: netStall > DRIVE.stallTime, distance: netStall > DRIVE.stallTime ? null : Math.round(lateral * 100) / 100, speed: Math.round(vehicle.speed * 100) / 100, brake: false });
    takeoverT = -1;
    routePoint(expert.route, expert.s, rescuePoint);
    vehicle.x = rescuePoint.x; vehicle.z = rescuePoint.z; vehicle.heading = rescuePoint.heading;
    vehicle.speed = 0; vehicle.steer = 0;
    netPid.reset();
    if (Math.abs(expert.lateral) > DRIVE.rescueLateral) state.driveLive.lateralRescues++; else state.driveLive.stallRescues++;
    netStall = 0;
    state.driveLive.rescues++;
    expert.update(vehicle);                                // its lateral error is 0 again
  }
  const a = driving.action;
  netCtl.steer = takeoverT >= 0 ? expert.controls.steer : a.steer;
  // Slowed down for a picked destination (the sat-nav's "arriving"), and under the safety driver
  // no faster than the expert would go there.
  const want = takeoverT >= 0 || expert.toGo < ARRIVE.range ? Math.min(a.speed, expert.targetSpeed) : a.speed;
  if (!SAFETY_ON || !safetyReady) { netPid.update(want, vehicle.speed, STEP, netCtl); return netCtl; }
  // The safety layer (M5.5, #94) checks every step, against the obstacles of the newest wide
  // image and the newest tracks, along the arc of the wheels' present angle (the network's answers
  // jitter by a few degrees, which over 20 m would swing the band into the kerbside posts). It caps
  // the target the PID follows, then overrides throttle and brake when the car is still above the cap.
  // Lights as under the guardian (M7.1, #124): only this lane's head at a signalled junction on the
  // sat-nav's map; a red read on a sign or a tree no longer stops the car and holds it there.
  if (NET_MAPPED) mapAhead();
  const out = safety.check({ pose: vehicle, speed: vehicle.speed, steer: vehicle.steer, obstacles: safetyGrid,
    tracks: safetyTracks, light: lightAhead(safetyTracks, vehicle, safetyLight), t: simClock,
    signalHeads: NET_MAPPED ? guardHeads : null, mapped: NET_MAPPED, mayStep: false });
  netPid.update(safety.limit(want), vehicle.speed, STEP, netCtl);
  const acted = safety.apply(netCtl, vehicle.speed, VEHICLE.brakeDecel);
  noteSafety(acted, out);
  return netCtl;
}
// The guardian (M6.1, #104): the same layer under the person's keys, checked every step against
// the newest wide image and tracks, along the wheels' arc. In R or rolling back, the same layer
// swept backwards through the rear camera's obstacles (M6.7, guardReverse).
const guardedCtl = { steer: 0, throttle: 0, brake: 0, reverse: false };
let guardLimit = Infinity, guardLimitAt = -Infinity, guardSignal = Infinity, guardHeads = null;
const guardLanePoint = { x: 0, z: 0, heading: 0 };
const GUARD_SIGNAL_RANGE = 80;                             // m of signalled stop line the sat-nav passes on
const GUARD_BLIND_SPEED = 2;                               // m/s the throttle works up to before the first image
// Free driving (M6.9, David's test round): O turns every limit under the person's keys off (the
// guardian, the speed limiter, the signalled lines, the lane nudge, the rear guardian), O again
// turns them back on. The walls still hold: the car cannot drive through anything.
let override = false;
state.override = false;
function setOverride(on) {
  override = on;
  state.override = on;
  safetyReady = false; rearReady = false;                  // back on, the layers wait for a new image
  safety.forget(); laneKeep.forget();
  $('ai-safety').hidden = !safetyOn();
  $('st-driver').textContent = DRIVER_NAMES[state.driver] + (on && state.driver === 'manual' ? ' · szabad' : '');
  setView(state.viewMode);                                 // the hint line
  showToast(on ? 'Szabad vezetés: minden korlát kikapcsolva · O: vissza' : 'A védőrendszer újra figyel');
}
state.setOverride = setOverride;
function mapAhead() {
  if (simClock - guardLimitAt >= 0.1) {
    const here = nearestLane(world.lanes, vehicle.x, vehicle.z, 'road');
    const lane = here.lane >= 0 ? world.lanes.lanes[here.lane] : null;
    guardLimit = lane ? lane.speed : Infinity;
    guardSignal = Infinity; guardHeads = null;
    if (lane && signalMap && signalMap[lane.id] && lane.stopS - here.s < GUARD_SIGNAL_RANGE) {
      pointAt(lane, here.s, guardLanePoint);
      if (Math.cos(vehicle.heading - guardLanePoint.heading) > 0.8) { guardSignal = lane.stopS - here.s; guardHeads = signalMap[lane.id]; }
    }
    guardLimitAt = simClock;
  } else guardSignal -= vehicle.speed * STEP;
}
function guardManual(ctl) {
  if (!GUARDIAN_ON || override) return ctl;
  if (ctl.reverse || vehicle.speed < -0.05) return guardReverse(ctl);
  const steer = laneSteer(ctl.steer);
  if (!safetyReady) {
    // No image of the road ahead yet (just after the switch to manual, or after the car was put
    // somewhere): walking pace until there is one, rather than driving blind.
    if (vehicle.speed < GUARD_BLIND_SPEED || ctl.throttle === 0) return ctl;
    guardedCtl.steer = steer; guardedCtl.throttle = 0; guardedCtl.brake = ctl.brake; guardedCtl.reverse = ctl.reverse;
    return guardedCtl;
  }
  guardedCtl.steer = steer; guardedCtl.throttle = ctl.throttle; guardedCtl.brake = ctl.brake; guardedCtl.reverse = ctl.reverse;
  // The posted limit where the car is, as the sat-nav shows it, looked up every 0.1 s, and the
  // stop line of a signalled junction ahead in the car's lane (map data, never the light's colour;
  // M6.2, decided with David on 2026-12-14). Between lookups the line comes closer by the distance
  // driven. A lane the car points across or against (it is drifting over the centre line) has none.
  mapAhead();
  if (GUARD_LIMITER) state.safety.limited += safety.limitSpeed(guardedCtl, vehicle.speed, guardLimit) ? STEP : 0;
  const out = safety.check({ pose: vehicle, speed: vehicle.speed, steer: vehicle.steer, obstacles: safetyGrid,
    tracks: safetyTracks, light: lightAhead(safetyTracks, vehicle, safetyLight), t: simClock,
    signal: GUARD_SIGNALS ? guardSignal : Infinity, signalHeads: guardHeads, mapped: GUARD_SIGNALS });
  if (safety.gaveUp !== state.safety.signalGiveUps) {
    // Two light cycles at a signalled line without seeing its head: the person is let go (logged).
    state.safety.signalGiveUps = safety.gaveUp;
    events.add('safety', simClock, ['ego'], vehicle.x, vehicle.z, { driver: state.driver, cause: 'signal', gaveUp: true, speed: 0, brake: false });
  }
  noteSafety(safety.guard(guardedCtl, vehicle.speed, VEHICLE.brakeDecel), out);
  return guardedCtl;
}
// The lane-departure nudge (M6.4, #107): lines from the newest wide image (paintSafety), a small
// steering correction when a front wheel is about to cross one without the indicator. Episodes
// are logged as the safety layer's are, with cause 'lane'.
const laneKeep = new LaneKeep(CAR, VEHICLE);
const LANE_OUT = Object.freeze({ cause: 'lane', brake: false });
const TAKEOVER_OUT = Object.freeze({ cause: 'takeover', brake: false });
const INDICATOR_TIME = 10;                                 // s an indicator stays on unless cancelled
let laneQuiet = Infinity, laneActedAt = -Infinity, indicatorAt = -Infinity, laneKeepOn = LANE_KEEP_ON;
state.laneKeep = laneKeep;
state.lane = { on: LANE_KEEP_ON, nudges: 0, steps: 0, observeMs: 0 };
function laneSteer(steer) {
  if (!laneKeepOn) return steer;
  if (laneKeep.indicator && simClock - indicatorAt > INDICATOR_TIME) laneKeep.indicator = 0;
  const out = laneKeep.update(vehicle, vehicle.speed, steer, simClock, STEP);
  if (!laneKeep.out.active) { laneQuiet += STEP; return out; }
  laneActedAt = simClock;
  state.lane.steps++;
  if (laneQuiet >= SAFETY_QUIET) {
    state.lane.nudges++;
    state.safety.interventions++;
    if (state.driver === 'manual') state.safety.manual++;
    state.safety.causes.lane++;
    events.add('safety', simClock, ['ego'], vehicle.x, vehicle.z, { driver: state.driver, cause: 'lane', side: laneKeep.out.side,
      distance: Math.round(Math.max(0, laneKeep.out.gap) * 100) / 100, speed: Math.round(vehicle.speed * 100) / 100, brake: false });
  }
  laneQuiet = 0;
  return out;
}
/** Q / E or [ / ] (or the pad's ◀ / ▶): the indicator, a lane change or turn wanted that way; again to cancel. */
function setIndicator(side) {
  laneKeep.indicator = laneKeep.indicator === side ? 0 : side;
  indicatorAt = simClock;
}
state.setIndicator = setIndicator;
// A slow drift towards the line on the left (or right, side 1), the person's hands off the wheel
// and the speed held (M6.4's browser check): the car is put on a straight, empty stretch of lane
// heading `drift` rad off it, and driven in 0.1 s steps with a synchronous wide image each, as a
// scored drive is. Ground truth picks the stretch and scores how far a front wheel went over the
// line's centre; the nudge sees only the images. `keep: false` drives the same without the nudge.
state.driftTest = async ({ side = -1, speed = 11, drift = 0.03, seconds = 4.5, keep = true } = {}) => {
  if (!rig || state.phase !== 'run') return { error: 'needs the cameras and a running page' };
  const need = speed * seconds + 30;
  const lane = world.lanes.lanes.find((l) => l.kind === 'road' && l.points.length === 2 && l.length >= need + 10
    && !(traffic && traffic.agents.some((a) => !a.ego && a.lane === l.id && a.laneS > 5 && a.laneS < need + 20)));
  if (!lane) return { error: 'no straight, empty stretch of lane' };
  setDriver('manual');
  if (state.viewMode !== 'chase') setView('chase');
  // The frame loop's own captures pause (it captures only in 'run'), and the one in flight lands.
  state.phase = 'lane';
  await rig.settle('wide');
  const p = pointAt(lane, 10, { x: 0, z: 0, heading: 0 }), hl = p.heading;
  state.placeCar(p.x, p.z, hl + side * drift);
  vehicle.speed = speed;
  laneKeepOn = keep;
  const pid = new SpeedController(), hands = { steer: 0, throttle: 0, brake: 0, reverse: false };
  badScript = () => { pid.update(speed, vehicle.speed, STEP, hands); return hands; };
  const pose = { t: 0, x: 0, z: 0, heading: 0 }, nudges = state.lane.nudges, start = simClock;
  let over = -Infinity, nudge = 0;
  while (simClock - start < seconds) {
    if (signals) signals.update(simClock);
    pose.t = simClock; pose.x = vehicle.x; pose.z = vehicle.z; pose.heading = vehicle.heading;
    rig.captureAt('wide', vehicle.x, vehicle.z, vehicle.heading);
    paintSafety(NO_TRACKS, pose);
    stepCar(DRIVE.interval);
    nudge = Math.max(nudge, Math.abs(laneKeep.nudge));
    // The front wheel on the drift's side, across the lane from its centre line.
    const c = Math.cos(vehicle.heading), sn = Math.sin(vehicle.heading), w = side * CAR.width / 2;
    const fx = vehicle.x + CAR.wheelbase * c - w * sn, fz = vehicle.z + CAR.wheelbase * sn + w * c;
    const lat = -(fx - p.x) * Math.sin(hl) + (fz - p.z) * Math.cos(hl);
    over = Math.max(over, side * lat - 3.5 / 2);
  }
  badScript = null;
  laneKeepOn = LANE_KEEP_ON;
  state.phase = 'run';
  const r2 = (v) => Math.round(v * 100) / 100;
  return { lane: lane.id, keep, over: r2(over), nudges: state.lane.nudges - nudges, maxNudge: r2(nudge), observeMs: state.lane.observeMs };
};
// Reversing (M6.7, #110): the rear camera runs while the selector is in R; its depth image gives a
// second obstacle grid, and a second layer, built for the car seen from behind (the rear bumper
// is its front, 0.6 m kept instead of 2 m), sweeps the band backwards along the wheels' arc. No
// tracks and no lights behind: depth only, at reversing speed.
const rearSafety = new SafetyLayer(reversedCar(CAR), REVERSE), rearGrid = new ObstacleGrid();
const backPose = { x: 0, z: 0, heading: 0, speed: 0, steer: 0 };
const GUARD_BLIND_REVERSE = 1;                             // m/s backwards before the first rear image
let rearReady = false, rearView = null;
state.rearSafety = rearSafety;
function guardReverse(ctl) {
  guardedCtl.steer = ctl.steer; guardedCtl.throttle = ctl.throttle; guardedCtl.brake = ctl.brake; guardedCtl.reverse = ctl.reverse;
  if (!rearReady) {
    if (vehicle.speed > -GUARD_BLIND_REVERSE || ctl.throttle === 0) return ctl;
    guardedCtl.throttle = 0;
    return guardedCtl;
  }
  backwards(vehicle, vehicle.speed, vehicle.steer, backPose);
  const out = rearSafety.check({ pose: backPose, speed: backPose.speed, steer: backPose.steer, obstacles: rearGrid });
  noteSafety(rearSafety.guard(guardedCtl, backPose.speed, VEHICLE.brakeDecel), out, true);
  return guardedCtl;
}
/** Whether the rear camera should run: by hand, in R. */
function rearWanted() { return state.driver === 'manual' && driveKeys.gear === 'R' && state.viewMode !== 'free' && !override; }
/** A new rear image: the obstacles behind, around the car as it is now (skipped if taken elsewhere). */
function paintRear() {
  const f = rig.frames.rear;
  if (Math.hypot(f.x - vehicle.x, f.z - vehicle.z) > 5) return;
  rearGrid.paintFrame(rig.cams.rear, backwards(vehicle, vehicle.speed, vehicle.steer, backPose));
  rearReady = true;
  state.safety.rearMs = +rearGrid.ms.toFixed(2);
}
/** Whether the safety layer watches the driver at the wheel now: the network, or a person (the guardian). */
function safetyOn() { return state.driver === 'net' ? SAFETY_ON : state.driver === 'manual' && GUARDIAN_ON && !override; }
// Safety interventions, counted and logged once per episode: an episode starts when the layer
// first overrides the controls and ends after SAFETY_QUIET s without an override.
const guardLog = new GuardLog($('guard'));
const shadow = new Shadow();
let shadowSeen = -1;
state.shadow = () => shadow.stats();
state.guardLog = () => guardLog.snapshot();
const safety = new SafetyLayer(CAR), safetyGrid = new ObstacleGrid(), safetyLight = { cls: 0, distance: Infinity };
const SAFETY_QUIET = 1;
let safetyTracks = [], safetyReady = false, safetyQuiet = Infinity;
// The guardian also gets the people perception has seen but not confirmed yet (M7.6): a person
// stepping off the kerb is detected now and then from 20–30 m, and confirmed only once in the lane.
// The network's own layer keeps confirmed tracks only (see SafetyLayer.check's mayStep).
const SAFETY_PED_HITS = 1, safetyNow = [];
state.safetyLayer = safety; state.safetyGrid = safetyGrid;
state.safety = { on: SAFETY_ON, guardian: GUARDIAN_ON, limiter: GUARD_LIMITER, signals: GUARD_SIGNALS, limited: 0, signalGiveUps: 0, interventions: 0, manual: 0, steps: 0, brakeSteps: 0, causes: { obstacle: 0, car: 0, pedestrian: 0, red: 0, signal: 0, lane: 0 }, gridMs: 0 };
let safetyActedAt = -Infinity;                             // sim time the layer last changed the controls (the HUD banner)
let safetyActedOut = safety.out;                           // the output that acted then (the forward or the rear layer's)
function noteSafety(acted, out, rear = false) {
  if (!acted) { safetyQuiet += STEP; return; }
  safetyActedAt = simClock;
  safetyActedOut = out;
  const st = state.safety;
  st.steps++;
  if (out.brake) st.brakeSteps++;
  if (safetyQuiet >= SAFETY_QUIET) {
    st.interventions++;
    if (state.driver === 'manual') st.manual++;
    if (out.cause) st.causes[out.cause]++;
    const r2 = (v) => (Number.isFinite(v) ? Math.round(v * 100) / 100 : null);
    events.add('safety', simClock, ['ego'], vehicle.x, vehicle.z,
      { driver: state.driver, cause: out.cause, ttc: r2(out.ttc), cap: r2(out.cap), distance: r2(out.distance), speed: r2(Math.abs(vehicle.speed)), brake: out.brake, ...(rear ? { rear: true } : {}) });
  }
  safetyQuiet = 0;
}
/** A new wide image: the safety layer's obstacles and tracks from it, around the car as it is now. */
function paintSafety(tracks, from = rig.frames.wide) {
  if (!safetyOn()) return;
  // An image taken more than 5 m from where the car is now (the car was put somewhere else while
  // it was in flight, __app.placeCar) shows another place: wait for the next one. Driving, the car
  // moves about 2.5 m during a read-back at 70 km/h. `from` is where the image was taken: the
  // rig's record for the frame loop's asynchronous images, the car's pose for the synchronous
  // ones of a scored drive (captureAt does not update the rig's record).
  if (Math.hypot(from.x - vehicle.x, from.z - vehicle.z) > 5) return;
  safetyGrid.paintFrame(rig.cams.wide, vehicle);
  state.safety.gridMs = +safetyGrid.ms.toFixed(2);
  if (laneKeepOn && state.driver === 'manual') {
    laneKeep.observe(rig.cams.wide, vehicle, simClock);
    state.lane.observeMs = +laneKeep.ms.toFixed(2);
  }
  safetyTracks = tracks;
  safetyReady = true;
}
function replanExpert() {
  const near = nearestLane(world.lanes, vehicle.x, vehicle.z, 'road');
  const toPin = destination && planRoute(world.lanes, near.lane, near.s, destination.lane, destination.s);
  if (toPin) expert.start(toPin, { final: true });
  else expert.start(planner.next(near.lane, near.s));
  setRoute(expert.route);
}
// A destination picked on the map (M6.9, David's test round): the pointer over the minimap shows
// a faint pin, a click drops it on the nearest road lane, and the shortest way there by driven
// length (planRoute, Dijkstra over the lane graph) becomes the route. The expert and the sat-nav
// follow it; the car stops at the pin, and stands there until the next pin or M. Navigation
// knows the street map, so this stays on the sat-nav's side (CLAUDE.md rule 1): the network is
// told the turns on the way, as on any route, and is slowed down for the pin as by a limit.
let destination = null;                                    // { lane, s, x, z } or null
const pinAt = { x: 0, z: 0 };
const ARRIVE = Object.freeze({ range: 60, at: 3, speed: 0.5 });   // m the network is slowed from; m and m/s that count as arrived
state.destination = { pins: 0, arrivals: 0, active: false, toGo: null };
function setDestination(x, z) {
  if (!world || state.phase !== 'run') return null;
  const near = nearestLane(world.lanes, x, z, 'road');
  if (near.lane < 0) return null;
  const lane = world.lanes.lanes[near.lane];
  // Not right at a lane's ends, where it meets a junction: a few metres in, as the planner's own trips.
  const sAt = Math.max(5, Math.min(lane.length - 5, near.s)), p = pointAt(lane, sAt);
  destination = { lane: lane.id, s: sAt, x: p.x, z: p.z };
  minimap.pin = destination;
  state.destination.pins++; state.destination.active = true;
  replanExpert();                                          // also under manual driving: the sat-nav line shows the way
  if (state.driver === 'net') { netStall = 0; takeoverT = -1; }
  showToast(`Új cél: ${Math.round(expert.route.length)} m`);
  return { lane: lane.id, s: sAt, x: p.x, z: p.z, length: Math.round(expert.route.length) };
}
function arrived() {
  destination = null;
  minimap.pin = null;
  state.destination.arrivals++; state.destination.active = false;
  minimap.setRoute(ROUTE ? route : null);
  showToast('Megérkeztünk · kattints a térképre egy új célért, jobb klikk: tovább');
}
state.setDestination = setDestination;
{
  const map = $('minimap');
  map.addEventListener('pointermove', (e) => { minimap.hover = minimap.toWorld(e.clientX, e.clientY, pinAt); });
  map.addEventListener('pointerleave', () => { minimap.hover = null; });
  map.addEventListener('click', (e) => { const p = minimap.toWorld(e.clientX, e.clientY, pinAt); setDestination(p.x, p.z); });
  // Right click: the pin is taken away, and the car goes back to trips of its own.
  map.addEventListener('contextmenu', (e) => { e.preventDefault(); clearDestination(); });
}
function clearDestination() {
  if (!destination && !expert.final) return;
  destination = null;
  minimap.pin = null;
  state.destination.active = false;
  replanExpert();
  showToast('Cél törölve');
}
// One input vector from the newest grid, the car's speed, the sat-nav's next turn and limit, and the tracks.
const driveTurn = { turn: null, distance: Infinity, at: -1 }, driveLight = { cls: 0, distance: 0 }, driveLead = { gap: 0, speed: 0 };
const driveV = { speed: 0, limit: 0, turn: null, turnDistance: Infinity, light: null, lead: null };
const NO_TRACKS = Object.freeze([]);
function driveInputs(out, gridData, tracks, pose) {
  driveV.speed = vehicle.speed;
  if (state.driver === 'manual') {
    // Shadow mode (M6.5): a person driving by hand has no planned route, so no next turn; the
    // posted limit is the one where the car is, as the guardian's limiter has it.
    driveV.turn = null; driveV.turnDistance = Infinity;
    driveV.limit = Number.isFinite(guardLimit) ? guardLimit : limitAt(world.lanes, expert.route, expert.s);
  } else {
    nextTurn(expert.route, expert.s, driveTurn);
    driveV.turn = driveTurn.turn; driveV.turnDistance = driveTurn.distance;
    driveV.limit = Math.min(speedCap, limitAt(world.lanes, expert.route, expert.s));   // VR's reduced speed (M7.4)
  }
  driveV.light = lightAhead(tracks, pose, driveLight);
  driveV.lead = leadAhead(tracks, pose, driveLead);
  fillInputs(out, 0, gridData, driveV);
}

function loop(now) {
  if (state.phase !== 'run') { again(); return; }   // paused while retraining
  // Never negative: the probes set `last` from performance.now(), and on a
  // slow software GPU the frame timestamps rAF passes in can lag that clock by a minute, which
  // once wound the simulation back that far (the CI run of PR 101 stood still for 128 frames).
  const dt = Math.max(0, Math.min(0.1, (now - last) / 1000));
  last = now;
  gamepad.poll();
  if (gamepad.connected !== padShown) { padShown = gamepad.connected; setView(state.viewMode); }   // the hint line names the pad's buttons
  stepCar(dt);
  if (signals) state.lights.greens = signals.update(simClock);
  state.lights.t = simClock;
  // Shadow mode (M6.5): each new answer of the network against what the person does now.
  if (state.driver === 'manual' && driving && driving.action.id !== shadowSeen) {
    shadowSeen = driving.action.id;
    shadow.add(driving.action, vehicle.steer / VEHICLE.maxSteer, vehicle.speed);
    if (state.aiPanel.open) $('ai-shadow').textContent = shadowText(shadow.last);
  }
  // The guardian's line over the view (M6.3) while the layer acts, and its log fading out.
  const laneNow = state.driver === 'manual' && simClock - laneActedAt < GUARD_LOG.holdNow && !(simClock - safetyActedAt < GUARD_LOG.holdNow);
  const takeNow = state.driver === 'net' && takeoverT >= 0;  // the safety driver has the wheel (M6.9)
  guardLog.update(simClock, takeNow || laneNow || (safetyOn() && simClock - safetyActedAt < GUARD_LOG.holdNow),
    takeNow ? TAKEOVER_OUT : laneNow ? LANE_OUT : safetyActedOut, Math.abs(vehicle.speed), !takeNow && !laneNow && safetyActedOut === rearSafety.out);
  if (state.viewMode === 'chase') chase.update(vehicle, dt);
  else if (state.viewMode === 'cockpit') cockpit.update(vehicle);
  else freecam.update(dt);
  if (xrCockpit.presenting) {
    state.xr.vignette = +xrCockpit.update(vehicle, dt).toFixed(3);
    state.xr.accel = +xrCockpit.vignette.accel.toFixed(2); state.xr.yawRate = +xrCockpit.vignette.yawRate.toFixed(3);
    if (state.sky.rain) rain.update(xrCockpit.camera, simClock);
    renderer.render(scene, xrCockpit.camera);
    state.xr.frames++;
  } else {
    if (state.sky.rain) rain.update(camera, simClock);
    renderer.render(scene, camera);
  }
  mainCalls = renderer.info.render.calls; mainTriangles = renderer.info.render.triangles;   // before the sensor passes
  if (rig) {
    // The rear camera only while reversing by hand (M6.7); its last image goes stale when it stops.
    const wantRear = rearWanted();
    if (wantRear !== rig.on.rear) { rig.enable('rear', wantRear); rearView.show(wantRear); if (!wantRear) rearReady = false; }
    // The car's cameras render with the headset's XR off, or three.js would render them from
    // the headset's view (as its Reflector does it).
    const xrOn = renderer.xr.enabled;
    renderer.xr.enabled = false;
    const arrived = rig.update(now / 1000, vehicle);       // after the main view, so it is never late
    renderer.xr.enabled = xrOn;
    if (arrived === 'rear') { paintRear(); rearView.draw(); }
    if (arrived && arrived !== 'rear' && runner) runner.submit(arrived, rig.cams[arrived], rig.frames[arrived]);
    // The top-down grid (M4.6) is rebuilt from each new wide image, around the car as it is now.
    if (arrived === 'wide') {
      grid.clear();
      grid.paintFrame(rig.cams.wide, vehicle);
      if (runner) grid.paintTracks(tracker.confirmed(now / 1000, confirmedNow), vehicle);
      gridFrames++;
      if (state.driver === 'manual') {
        paintSafety(runner ? tracker.forSafety(now / 1000, CLASS.pedestrian, SAFETY_PED_HITS, safetyNow) : NO_TRACKS);
        // Shadow mode (M6.5): the network answers the same inputs; its answer is only compared.
        if (driving && driving.ready) driving.submit((buf) => driveInputs(buf, grid.data, runner ? confirmedNow : NO_TRACKS, vehicle));
      }
      if (state.driver === 'net' && driving) {
        paintSafety(runner ? confirmedNow : NO_TRACKS);
        if (driving.submit((buf) => driveInputs(buf, grid.data, runner ? confirmedNow : NO_TRACKS, vehicle))) state.driveLive.actions++;
      }
    }
    if (arrived && arrived !== 'rear' && state.aiPanel.open) {
      aiView.drawCamera(arrived);
      if (arrived === 'wide') {
        aiView.drawGrid(grid.data);
        if (safetyOn() && safetyReady) aiView.drawSafety(safety);
      }
      state.aiPanel.updates = aiView.updates;
      state.aiPanel.ms = +aiView.ms.toFixed(2);
    }
  }
  // Boxes over the main view (M4.7) for the tracked objects, where they are predicted to be now.
  if (runner && runner.ready) {
    hud.draw(tracker.confirmed(now / 1000, confirmedNow));
    state.hud.boxes = hud.boxes;
  }
  if (now - mapT > CONFIG.minimapInterval) {
    mapT = now;
    const halfFov = Math.atan(Math.tan((camera.fov * Math.PI) / 360) * camera.aspect);
    camera.getWorldDirection(lookDir);
    minimap.draw(camera.position.x, camera.position.z, Math.atan2(-lookDir.x, -lookDir.z), halfFov, simClock);
    $('st-speed').textContent = String(Math.round(vehicle.speed * 3.6));
    state.car.gear = state.driver === 'manual' ? driveKeys.gear : 'D';
    state.car.indicator = state.driver === 'manual' ? laneKeep.indicator : 0;
    $('st-gear').textContent = state.car.indicator < 0 ? `◀ ${state.car.gear}` : state.car.indicator > 0 ? `${state.car.gear} ▶` : state.car.gear;
    // The posted limit where the car is (#65): map knowledge, as a sat-nav shows it.
    const here = nearestLane(world.lanes, vehicle.x, vehicle.z);
    state.car.limit = here.lane >= 0 ? Math.round(world.lanes.lanes[here.lane].speed * 3.6) : null;
    $('st-limit').textContent = state.car.limit ? `${state.car.limit} km/h` : '–';
    // The sat-nav line: the only thing about the route the driving network will be told (M5).
    // A picked destination (M6.9): reached once the car stands on it, whoever drives.
    if (destination && expert.final) {
      state.destination.toGo = Math.round(expert.toGo);
      if (expert.toGo < ARRIVE.at && Math.abs(vehicle.speed) < ARRIVE.speed && Math.abs(expert.lateral) < 3) arrived();
    }
    if (state.driver !== 'manual' || destination) {
      nextTurn(route, expert.s, turnNow);
      $('st-turn').textContent = turnNow.turn && turnNow.distance < expert.toGo ? `${TURN_NAMES[turnNow.turn]} ${Math.round(turnNow.distance)} m`
        : destination ? `cél ${Math.round(expert.toGo)} m` : '–';
    } else $('st-turn').textContent = '–';
  }
  frames++;
  state.frameCount++;
  if (now - fpsT > 1000) {
    state.fps = Math.round((frames * 1000) / (now - fpsT));
    state.drawCalls = mainCalls;                           // of the main view's last frame (PLAN.md §4: under 300)
    if (traffic) state.traffic = traffic.stats();
    if (people) {
      state.people.redStarts = people.redStarts;
      state.people.walking = people.people.filter((p) => p.moving > 0).length;
      state.people.onZebra = people.people.filter((p) => p.onZebra).length;
    }
    state.triangles = mainTriangles;
    if (rig) sensorStats(now - fpsT);
    frames = 0; fpsT = now;
    $('st-fps').textContent = String(state.fps);
  }
  again();
}
// The window's frames normally; the headset session's while it presents (three.js's animation loop).
function again() { if (!xrCockpit.presenting) requestAnimationFrame(loop); }

async function start() {
  resize();
  state.phase = 'world';
  progress('Világ generálása', 'Utcák, sávok, épületek, parkok', 0.5);
  await nextFrame();
  loadWorld(seed);
  state.seed = seed;
  state.city = world.summary;
  $('st-junctions').textContent = String(world.summary.intersections);
  $('st-signals').textContent = String(world.summary.signals);
  $('st-blocks').textContent = String(world.summary.blocks);
  $('st-buildings').textContent = String(world.summary.buildings);
  freecam.setBounds(world.city.bounds);
  state.bounds = world.city.bounds;
  // Start over the south edge of the city, looking north across it.
  freecam.lookFrom(0, 160, world.city.bounds.maxZ + 40, 0, 0, 0);
  minimap.setWorld(world);
  placeCar();
  placeSignals();
  placeSigns();
  placeTraffic();
  placePeople();
  placeReferee();
  placeSensors();
  setSky(TIME0, RAIN0);
  if (DATASET_RUN) { await runDataset(); return; }
  if (DEMOS_RUN && rig) { if (TRAIN) await runTraining(); await runDemos(); return; }
  if (LEARN && rig) await runLearning();
  else if (TRAIN && rig) await runTraining();
  const stored = STORED && rig ? await loadStoredWeights() : false;
  if ((DRIVE_RUN || DAGGER_RUN) && rig) {
    await runDemos();
    await runDrivingTraining();
    if (DAGGER_RUN) await runDagger(); else await runDrive();
  }
  if (SCORE && rig) { await runPerceptionScore(); return; }
  if (EVAL) { await runEval(stored); return; }
  if (BAD_RUN) { await runBadDriver(); return; }
  setView('chase');
  if ((((DRIVE_RUN || DAGGER_RUN || LEARN) && driving) || stored) && !EXPERT) setDriver('net');   // after training or a scored drive, the network drives
  if (AI_PANEL) setAiPanel(true);
  $('st-seed').textContent = String(seed);
  showWeights();
  $('retrain').disabled = !rig;
  $('retrain').onclick = () => retrain().then(showWeights);
  setupXr();
  progress('Kész', '', 1);
  $('loading').hidden = true;
  last = performance.now();
  state.phase = 'run';
  requestAnimationFrame(loop);
}
// Traffic lights (M3.1): the controller is simulator state; the hardware is part of the world group
// so it goes when the world does.
let lights = null, signals = null, signalMap = null;
/**
 * The sat-nav's map of signal posts (M6.2, decided with David on 2026-12-14): for each road lane
 * that ends at a signalled stop line, where its head stands and where the other heads of that
 * junction stand (vehicle and pedestrian), as [x0, z0, x1, z1, ...] with its own first. Where the
 * lights are, never their colour. The guardian takes a tracked head for this line's only when it
 * lies nearest this lane's post: the cross streets' heads stand as close, side-on, and the first
 * runs drove on a green read from one of them while ours was red.
 */
function buildSignalMap(graph, lights, heads) {
  const map = new Array(graph.lanes.length).fill(null);
  for (const lane of graph.lanes) {
    const node = lights.laneNode[lane.id];
    if (node < 0) continue;
    let right = lane;                                       // the post stands beside the rightmost lane
    while (right.right !== -1) right = graph.lanes[right.right];
    const own = heads.find((h) => h.lane === right.id);
    if (!own) continue;
    const others = heads.filter((h) => h !== own && (h.lane !== undefined ? lights.laneNode[h.lane] === node : h.crossing && h.crossing.node === node));
    const xz = new Float64Array(2 + 2 * others.length);
    xz[0] = own.x; xz[1] = own.z;
    others.forEach((h, k) => { xz[2 + 2 * k] = h.x; xz[3 + 2 * k] = h.z; });
    map[lane.id] = xz;
  }
  return map;
}
state.lights = { t: 0, greens: 0 };
// Speed-limit signs (#65): two draw calls for all of them.
let signPosts = [];
function placeSigns() {
  const signs = layoutSigns(world.city, world.lanes);
  signPosts = signs.map((x) => ({ x: x.x, z: x.z }));
  const built = buildSignMeshes(signs, makeSolidMaterial(), rngFor(seed, SALT.limits));
  for (const m of built.meshes) world.group.add(m);
  state.signs = { count: built.count, limits: [...new Set(signs.map((x) => x.limit))].sort((a, b) => a - b) };
  state.sign = (i) => ({ ...signs[i] });
}

function placeSignals() {
  lights = new TrafficLights(world.city, world.lanes);
  signals = buildSignalMeshes(world, lights, makeSolidMaterial(), rngFor(seed, SALT.lights));
  signalMap = buildSignalMap(world.lanes, lights, signals.heads);
  world.group.add(signals.hardware, signals.lamps);
  signals.update(simClock);
  state.lights.count = signals.count;
  // For the browser test: a checksum of the lamp colours the GPU gets.
  state.lampChecksum = () => signals.lamps.instanceColor.array.reduce((a, v, i) => a + v * ((i % 97) + 1), 0);
  state.signalPost = () => { const l = world.lanes.lanes.find((x) => lights.laneNode[x.id] >= 0 && x.right === -1); return { x: l.points[1][0], z: l.points[1][1], heading: l.heading1 }; };
  if (LIGHTS) minimap.setLights(lights, world);
}

// Other cars (M3.2): driven by the simulator. The ego car is one of them: its expert steers, and
// in expert mode its speed comes from the same IDM, lights, junction slots and zebras (M3.6).
let traffic = null, trafficMesh = null, bikeMesh = null;
function placeTraffic() {
  // Parked cars (M3.3) share the traffic's instanced meshes; they are laid out with the city.
  if (CARS) {
    traffic = new Traffic(world.lanes, lights, seed, { count: CARS, bikes: BIKES, ego: { vehicle, expert }, log: events });
    traffic.setEgoDriven(state.driver === 'expert');
  }
  const moving = traffic ? traffic.stats().cars : 0;
  trafficMesh = new TrafficMesh(makeSolidMaterial(), rngFor(seed, SALT.traffic), moving + world.parked.length);
  for (const m of trafficMesh.meshes) world.group.add(m);
  trafficMesh.update(traffic ? traffic.agents : [], world.parked);
  if (traffic && traffic.bikes.length) {
    bikeMesh = new BikeMesh(makeSolidMaterial(), rngFor(seed, SALT.traffic + 100), traffic.bikes.length);
    for (const m of bikeMesh.meshes) world.group.add(m);
    bikeMesh.update(traffic.bikes);
  }
  $('st-cars').textContent = `${moving} + ${world.parked.length}` + (traffic && traffic.bikes.length ? ` + ${traffic.bikes.length} 🚲` : '');
  state.parkedCar = (i) => { const r = world.parked[i]; return { x: r.x, z: r.z, heading: r.heading }; };
  state.parkedCount = world.parked.length;
  if (!traffic) return;
  state.traffic = traffic.stats();
  state.trafficCar = (i) => { const r = traffic.objects[i]; return { x: r.x, z: r.z, heading: r.heading, speed: r.speed }; };
  state.bike = (i) => { const a = traffic.bikes[i]; return a ? { x: a.record.x, z: a.record.z, heading: a.record.heading, speed: a.record.speed, crank: a.crank } : null; };
}

// #train (M4.4): collect the dataset with the car's cameras, train the perception network in a
// worker in two rounds, then drive with detection running in one worker per camera. Until the
// weights are bundled (M5), perception runs only after #train.
let runner = null;
// Tracker (M4.5) and grid (M4.6): detections from both cameras become tracks with velocities, and
// the grid is what the driving network will see in M5.
const tracker = new Tracker(), grid = new EgoGrid(), confirmedNow = [];
let gridFrames = 0;
let aiView = null;
const hud = new Hud($('hud'), camera);
state.hud = { boxes: 0 };
// The headset (M7.4): read by the browser test with a mocked navigator.xr.
state.xr = { supported: false, presenting: false, slow: true, frames: 0, vignette: 0, accel: 0, yawRate: 0, limit: null };
state.enterXr = () => xrCockpit.enter();
state.exitXr = () => xrCockpit.exit();

// The VR buttons appear only when the browser offers an immersive session.
async function setupXr() {
  state.xr.supported = await XRCockpit.supported();
  $('xr').hidden = $('xr-slow').hidden = !state.xr.supported;
  if (!state.xr.supported) return;
  $('xr').onclick = () => (xrCockpit.presenting ? xrCockpit.exit() : xrCockpit.enter()).catch((e) => showToast(`VR: ${e.message}`));
  $('xr-slow').onclick = () => setXrSlow(!xrCockpit.slow);
  setXrSlow(xrCockpit.slow);
}

// The reduced speed: the network's posted limit and the expert's route cap at 30 km/h while in
// the headset with the option on. A person driving by hand keeps their own pace.
function setXrSlow(on) {
  xrCockpit.slow = state.xr.slow = on;
  $('xr-slow').textContent = on ? 'VR: lassú tempó' : 'VR: rendes tempó';
  $('xr-slow').setAttribute('aria-pressed', String(on));
  applyXrSpeed();
}
function applyXrSpeed() {
  speedCap = xrCockpit.presenting && xrCockpit.slow ? COMFORT.slowSpeed : Infinity;
  state.xr.limit = Number.isFinite(speedCap) ? Math.round(speedCap * 3.6) : null;
  const cap = Math.min(SPEED_LIMIT, speedCap);
  if (expert && expert.limit !== cap) {
    expert.limit = cap;
    if (expert.route) expert.buildProfile();
  }
}

function xrStarted() {
  viewBeforeXr = state.viewMode;
  setView('cockpit');                 // the car's body hidden: the headset sits inside it
  state.xr.presenting = true;
  $('xr').textContent = 'VR vége';
  applyXrSpeed();
  renderer.xr.setAnimationLoop(loop);   // the session's frames, after three.js has read the head pose
}
function xrEnded() {
  renderer.xr.setAnimationLoop(null);
  state.xr.presenting = false;
  $('xr').textContent = 'VR';
  applyXrSpeed();
  resize();
  setView(viewBeforeXr);
  last = performance.now();
  requestAnimationFrame(loop);
}
state.aiPanel = { open: false, updates: 0 };
function setAiPanel(open) {
  if (!aiView) return;
  state.aiPanel.open = open;
  $('ai-panel').hidden = !open;
  // Show the latest images at once instead of an empty panel until the next capture arrives.
  if (open && rig) {
    for (const name of PERCEIVED) if (rig.frames[name].frame > 0) aiView.drawCamera(name);
    if (rig.frames.wide && rig.frames.wide.frame > 0) aiView.drawGrid(grid.data);
  }
  $('ai-note').textContent = (runner && runner.ready ? 'Keretek: a felismerő háló találatai. Felülnézet: út (szürke), festés (fehér), magasság (narancs), követett tárgyak (piros), az autó (kék).'
    : 'A felismerő háló még nincs betanítva: írd a cím végére, hogy #train. A képek és a felülnézet így is élnek.')
    + (safetyOn() ? ' A felülnézeten a sáv a biztonsági réteg által figyelt út (zöld: szabad, sárga: lassít, piros: fékez).' : '');
}
state.grid = () => ({ size: GRID.size, channels: GRID.channels, frames: gridFrames, ms: +grid.ms.toFixed(2), data: Array.from(grid.data) });
async function runTraining() {
  state.phase = 'collect';
  const views = QUICK ? DATASET.quickViews : DATASET.views;
  const epochs = QUICK ? TRAINING.quickEpochs : TRAINING.epochs;
  if (runner) runner.close();                              // retraining starts from fresh workers
  runner = new PerceptionRunner(perceptionWorkerCode, PERCEIVED);
  runner.onError = (err) => { console.error(err); state.perception.error = String(err.message || err); };
  const net = perceptionNet(mulberry32(seed));
  const titles = { collect: 'Tanítóadatok gyűjtése', train: 'Neurális háló tanítása', mine: 'Nehéz esetek gyűjtése' };
  // Frames the page draws while the worker trains: the main thread must stay free.
  let ticks = 0, ticking = false, tickMs = 0, tickStart = 0;
  const tick = () => { if (!ticking) return; ticks++; requestAnimationFrame(tick); };
  const ctx = {
    ...datasetContext(),
    onPhase: (ph, detail, f) => {
      if (state.phase !== ph) {
        if (ph === 'train') { ticking = true; tickStart = performance.now(); requestAnimationFrame(tick); }
        else if (ticking) { ticking = false; tickMs += performance.now() - tickStart; }
      }
      state.phase = ph;
      // Bar: collect 0–30%, first training 30–50%, mining 50–70%, second training 70–100%.
      const bar = ph === 'collect' ? 0.3 * f : ph === 'mine' ? 0.5 + 0.2 * f : f <= 0.5 ? 0.3 + 0.4 * f : 0.7 + 0.6 * (f - 0.5);
      progress(titles[ph], detail, bar);
    },
  };
  const { weights, report } = await trainPerception(ctx, runner, { seed, views, epochs, net });
  if (ticking) { ticking = false; tickMs += performance.now() - tickStart; }
  report.mainFpsWhileTraining = +((ticks * 1000) / Math.max(1, tickMs)).toFixed(1);
  await attachPerception(weights);
  state.perceptionWeights = weights;
  state.perception = { report: summarise(report), live: {} };
  state.phase = 'world';
}
/** Loads perception weights into the runner (made if there is none) and feeds the tracker from it. */
async function attachPerception(weights) {
  if (!runner) {
    runner = new PerceptionRunner(perceptionWorkerCode, PERCEIVED);
    runner.onError = (err) => { console.error(err); state.perception.error = String(err.message || err); };
  }
  runner.onDetections = (name, hits, lane) => {
    tracker.update(hits, lane.pose.t);
    if (state.aiPanel.open) aiView.drawHits(name, hits);
  };
  await runner.load(weights);
}
function summarise(r) {
  const pct = (v) => (v === null ? null : Math.round(v * 1000) / 10);
  return {
    views: r.views, epochs: r.epochs, seconds: +r.seconds.toFixed(1), collectSeconds: +r.collectSeconds.toFixed(1), mineSeconds: +r.mineSeconds.toFixed(1),
    mainFpsWhileTraining: r.mainFpsWhileTraining,
    rounds: r.rounds.map((x) => ({ samples: x.samples, seconds: +x.seconds.toFixed(1), samplesPerSecond: x.samplesPerSecond,
      accuracy: pct(x.accuracy), recall: x.recall.map(pct), precision: x.precision.map(pct), train: x.train, val: x.val, confusion: x.confusion })),
  };
}
function datasetContext() {
  return {
    rig, graph: world.lanes,
    truth: () => ({
      cars: (traffic ? traffic.objects.filter((r) => r.cls === 'car') : []).concat(world.parked),   // cyclists are no perception class (M7.3)
      people: people ? people.objects : [],
      heads: signals.heads, lights,
    }),
    setLightTime: (t) => signals.update(t),
    advance: (sec) => stepCar(sec),
    yieldFrame: nextFrame,
  };
}

// #perception (M4 exit run, #77): after training, the expert drives through the traffic in fast
// forward. Every 0.1 simulated s both cameras are captured and their detections scored against
// what the simulator says is visible: per-class recall and precision by distance, the same for
// the tracker, and whether each signal head facing the car is read in the right state.
// #perception-quick drives 15 s instead of 120.
async function runPerceptionScore() {
  state.phase = 'score';
  const seconds = QUICK ? 15 : 120, dt = 0.1;
  const score = new PerceptionScore(CLASSES);
  const trk = new Tracker(), tracks = [];
  const ctx = datasetContext();
  const t0 = performance.now();
  const pose = { t: 0, x: 0, z: 0, heading: 0 };
  let detectMs = 0;
  for (let k = 0; k * dt < seconds; k++) {
    stepCar(dt);
    signals.update(simClock);
    pose.t = simClock; pose.x = vehicle.x; pose.z = vehicle.z; pose.heading = vehicle.heading;
    rig.captureAt('wide', vehicle.x, vehicle.z, vehicle.heading);
    rig.captureAt('narrow', vehicle.x, vehicle.z, vehicle.heading);
    const td = performance.now();
    const [hw, hn] = runner ? await Promise.all([runner.detectNow('wide', rig.cams.wide, pose), runner.detectNow('narrow', rig.cams.narrow, pose)]) : [[], []];
    detectMs += performance.now() - td;
    const truth = ctx.truth();
    const seen = new Map();                               // object → truth record, both cameras
    for (const [name, hits] of [['wide', hw || []], ['narrow', hn || []]]) {
      const cam = rig.cams[name], eye = cam.camera.position;
      const objs = sceneObjects({ ...truth, t: simClock }, eye);
      const vis = visibleObjects(cam, objs, { minZ: 1.5, maxZ: 60 }).filter((v) => v.cls !== 0)     // IGNORE heads stay: lights seen there are not false
        .map((v) => ({ cls: v.cls, x: v.obj.x, z: v.obj.z, d: Math.hypot(v.obj.x - eye.x, v.obj.z - eye.z), src: v.obj.src }));
      score.addFrame(vis, hits, eye);
      if (DUMP) (state.dump ||= []).push({ kind: 'frame', tick: k, camera: name, width: cam.width, height: cam.height, tanHalf: cam.tanHalf,
        matrix: Array.from(cam.matrix), eye: [eye.x, eye.y, eye.z], truth: vis.map((v) => [v.cls, v.x, v.z, v.d, objectId(v.src)]),
        rgba: cam.rgba.slice(), depth: cam.depth.slice() });
      for (const v of vis) if (!seen.has(v.src)) seen.set(v.src, v);
      trk.update(hits, simClock);
    }
    const eye = rig.cams.wide.camera.position, all = [...seen.values()];
    score.addTracks(all, trk.confirmed(simClock, tracks), eye);
    const preds = (hw || []).concat(hn || []).map((h) => ({ cls: h.cls, x: h.wx, z: h.wz }));
    score.addLightTick(all.filter((v) => v.cls >= 3), preds, all.filter((v) => v.cls < 0));
    // The light state the car would act on is the tracked one (held between frames), so the
    // same check is made on confirmed light tracks.
    score.addLightTick(all.filter((v) => v.cls >= 3), tracks.map((t) => ({ cls: t.cls, x: t.px, z: t.pz })), all.filter((v) => v.cls < 0), { tracks: true });
    if (k % 10 === 0) {
      progress('Felismerés mérése', `${Math.round(k * dt)} / ${seconds} szimulált mp`, (k * dt) / seconds);
      await nextFrame();
    }
  }
  state.perceptionScore = { seconds, wallSeconds: +((performance.now() - t0) / 1000).toFixed(1), detectMsPerTick: +(detectMs / (seconds / dt)).toFixed(1), ...score.report() };
  progress('Kész', 'Felismerés mérve', 1);
  state.phase = 'done';
}

// #demos (M5.2, #91): the expert drives this page's own city in fast-forward, pushed off its line
// now and then; every 0.25 s the car's wide camera (and, with trained perception, both cameras
// through the detector and the tracker) fills the driving network's inputs, and the expert's
// steering and target speed are the labels. #demos-quick records 200 samples; #train-demos trains
// perception first so the tracks, the light state and the lead gap are filled too.
async function runDemos() {
  state.phase = 'demos';
  const count = QUICK ? 200 : 4000;
  const g = new EgoGrid(), trk = new Tracker(), tracks = [];
  const pose = { t: 0, x: 0, z: 0, heading: 0 }, lightOut = { cls: 0, distance: 0 }, leadOut = { gap: 0, speed: 0 };
  const observe = (ctx, out, offset, v) => fillInputs(out, offset, g.data,
    { ...v, light: lightAhead(tracks, pose, lightOut), lead: leadAhead(tracks, pose, leadOut) });
  const rec = new DemoRecorder({ seed, capacity: count, inputSize: INPUT_SIZE, observe });
  const ctx = { traffic, push: egoPush, car: vehicle, expert };
  simHook = (t) => rec.step(t, ctx);
  let captureMs = 0, detectMs = 0, gridMs = 0, crashes = 0;
  const crashesBefore = events.counts.collision;
  const t0 = performance.now();
  while (!rec.full) {
    stepCar(DEMO.interval);
    signals.update(simClock);
    pose.t = simClock; pose.x = vehicle.x; pose.z = vehicle.z; pose.heading = vehicle.heading;
    let tc = performance.now();
    rig.captureAt('wide', vehicle.x, vehicle.z, vehicle.heading);
    if (runner) rig.captureAt('narrow', vehicle.x, vehicle.z, vehicle.heading);
    captureMs += performance.now() - tc;
    if (runner) {
      tc = performance.now();
      const [hw, hn] = await Promise.all([runner.detectNow('wide', rig.cams.wide, pose), runner.detectNow('narrow', rig.cams.narrow, pose)]);
      trk.update((hw || []).concat(hn || []), simClock);
      trk.confirmed(simClock, tracks);
      detectMs += performance.now() - tc;
    }
    tc = performance.now();
    g.clear();
    g.paintFrame(rig.cams.wide, vehicle);
    g.paintTracks(tracks, vehicle);
    gridMs += performance.now() - tc;
    rec.sample(simClock, ctx);
    if (rec.count % 20 === 0) {
      progress('Bemutató vezetés rögzítése', `${rec.count} / ${count} minta`, rec.count / count);
      await nextFrame();
    }
  }
  simHook = null;
  rec.stop(ctx);
  crashes = events.counts.collision - crashesBefore;
  const r = rec.result();
  let pushed = 0, h = 0x811c9dc5;
  for (let i = 0; i < r.count; i++) pushed += r.perturbed[i];
  const lb = new Uint8Array(r.labels.buffer, r.labels.byteOffset, r.labels.byteLength);
  for (let i = 0; i < lb.length; i++) h = Math.imul(h ^ lb[i], 16777619) >>> 0;
  const wall = (performance.now() - t0) / 1000;
  state.demoData = r;                                     // the driving network trains on it (M5.3)
  state.demos = {
    count: r.count, simulatedSeconds: +simClock.toFixed(1), wallSeconds: +wall.toFixed(1), msPerSample: +((wall * 1000) / r.count).toFixed(1),
    captureMsPerSample: +(captureMs / r.count).toFixed(1), gridMsPerSample: +(gridMs / r.count).toFixed(2), detectMsPerSample: +(detectMs / r.count).toFixed(1),
    perception: !!runner, pushes: r.pushes, pushedShare: +(pushed / r.count).toFixed(3), crashes, labelHash: h.toString(16).padStart(8, '0'),
    groundSeen: +(meanChannel(r, CH.ground)).toFixed(3), paintSeen: +(meanChannel(r, CH.paint)).toFixed(4),
  };
  progress('Kész', `${r.count} minta`, 1);
  if (DEMOS_RUN) state.phase = 'done';
}
// Training the driving network (M5.3, #92) in a worker on the demonstrations just recorded, with
// whole 20 s stretches held out for validation (train/driving.js).
async function runDrivingTraining(o = {}) {
  const was = state.phase;
  state.phase = 'train-driving';
  const demos = state.demoData;
  // The quick run records only 50 s, so its stretches are shorter to leave something to validate on.
  const { train, val } = splitByStretch(demos.times, QUICK ? { stretch: 4 } : {});
  const turnCopies = o.turnCopies ?? DRIVING_TRAINING.turnCopies, turnAbove = o.turnAbove ?? DRIVING_TRAINING.turnAbove;
  const { startBelow, startAbove, startCopies } = DRIVING_TRAINING;
  const tr = packDriving(demos, train, { turnAbove, turnCopies, startBelow, startAbove, startCopies }), va = packDriving(demos, val);
  // The best constant answers (medians of the training labels, one per sample), as a floor for the errors.
  const median = (j, scale) => { const a = Array.from(train, (k) => demos.labels[k * 2 + j] / scale); a.sort((p, q) => p - q); return a[a.length >> 1]; };
  const ms = median(0, 1), mv = median(1, SPEED_SCALE);
  let cs = 0, cv = 0;
  for (let k = 0; k < va.count; k++) { cs += Math.abs(va.Y[k * 2] - ms); cv += Math.abs(va.Y[k * 2 + 1] - mv) * SPEED_SCALE; }
  const constant = { steerMae: +(cs / Math.max(1, va.count)).toFixed(4), speedMae: +(cv / Math.max(1, va.count)).toFixed(3) };
  const epochs = o.epochs || (QUICK ? DRIVING_TRAINING.quickEpochs : DRIVING_TRAINING.epochs);
  const curve = [], counts = { trainSamples: tr.distinct, trainRows: tr.count, validationSamples: va.count, turnAbove, turnCopies, startCopies };
  driving = driving || new DrivingRunner(drivingWorkerCode);
  progress('Vezetés tanítása', `${counts.trainSamples} minta`, 0);
  await nextFrame();
  const t0 = performance.now();
  const r = await driving.train({
    X: tr.X, Y: tr.Y, Xv: va.X, Yv: va.Y, epochs, lr: o.lr || DRIVING_TRAINING.lr, batch: DRIVING_TRAINING.batch, seed: (seed * 31 + 7) >>> 0,
    onEpoch: (e, loss, v) => {
      curve.push({ epoch: e, loss: +loss.toFixed(5), steerMae: v ? +v.steerMae.toFixed(4) : null, speedMae: v ? +v.speedMae.toFixed(3) : null });
      progress('Vezetés tanítása', `${e} / ${epochs}. kör, kormány hibája ${v ? v.steerMae.toFixed(3) : '–'}`, e / epochs);
    },
  });
  const seconds = (performance.now() - t0) / 1000;
  state.drivingTraining = {
    ...counts, epochs, seconds: +seconds.toFixed(1), samplesPerSecond: Math.round((tr.count * epochs) / seconds), workerMs: Math.round(r.ms),
    validation: { steerMae: +r.val.steerMae.toFixed(4), speedMae: +r.val.speedMae.toFixed(3), steerOver01: +r.val.steerOver01.toFixed(3) },
    constant, curve,
  };
  state.drivingWeights = r.weights;
  if (was === 'run') state.phase = 'run';
}

// The #drive score (M5.3, #92): the network drives for `seconds` of simulated time in fast-
// forward, one answer per 0.1 s (the wide camera's rate), while the expert rides along only to
// measure: lateral error from the route every 1/60 s step, and the difference between the
// network's and the expert's steering and target speed at each answer. A rescue (netControls)
// puts the car back on the route, so the lateral error stays under DRIVE.rescueLateral and the
// number of rescues is the measure of how far the network gets on its own.
async function runDrive(seconds = QUICK ? 15 : 180, { rec = null, trips = SCORE_TRIPS } = {}) {
  const was = state.phase;
  state.phase = 'drive';
  const dt = DRIVE.interval;
  const trace = state.driveTrace = [];
  const g = new EgoGrid(), trk = new Tracker(), tracks = [];
  const pose = { t: 0, x: 0, z: 0, heading: 0 };
  // Every scored drive starts where the page starts the car, standing, on the same trips (a fresh
  // planner with its own seed), so runs on one city are comparable. The trips are not the ones the
  // demonstrations drove (those follow the city's seed), so the score is not taken on training data.
  const near = nearestLane(world.lanes, 0, 0, 'road'), p0 = pointAt(world.lanes.lanes[near.lane], near.s);
  vehicle.x = p0.x; vehicle.z = p0.z; vehicle.heading = p0.heading; vehicle.speed = 0; vehicle.steer = 0;
  planner = expert.planner = new RoutePlanner(world.lanes, (seed * 7 + trips) >>> 0);
  setDriver('net');
  state.driveLive.rescues = 0; state.driveLive.lateralRescues = 0; state.driveLive.stallRescues = 0;
  const startClock = simClock, startDistance = vehicle.distance, crashesBefore = events.counts.collision;
  const sBefore = { ...state.safety, causes: { ...state.safety.causes } };
  const redBefore = traffic ? traffic.ego.redRuns : 0, recCtx = { traffic, push: egoPush, car: vehicle, expert };
  let steps = 0, latSum = 0, latMax = 0, latOver = 0, answers = 0, steerErr = 0, speedErr = 0, ms = 0, traced = 0;
  let junctions = 0;
  const lat = [];
  simHook = () => {
    const e = Math.abs(expert.lateral);
    steps++; latSum += e; if (e > latMax) latMax = e; if (e > 1) latOver++;
    if ((steps & 7) === 0) lat.push(e);
  };
  const t0 = performance.now();
  let lampUpdates = 0;
  while (simClock - startClock < seconds && !(rec && rec.full)) {
    pose.t = simClock; pose.x = vehicle.x; pose.z = vehicle.z; pose.heading = vehicle.heading;
    // The lamps show the lights' state now. The frame loop, which otherwise sets them, does not
    // run during a scored drive: without this the cameras saw the lamps as they were when the
    // drive began, for the whole drive (found in the M6 work; scores and DAgger rounds before
    // that were taken with frozen lamps).
    if (signals) { signals.update(simClock); lampUpdates++; }
    rig.captureAt('wide', vehicle.x, vehicle.z, vehicle.heading);
    if (runner) {
      rig.captureAt('narrow', vehicle.x, vehicle.z, vehicle.heading);
      const [hw, hn] = await Promise.all([runner.detectNow('wide', rig.cams.wide, pose), runner.detectNow('narrow', rig.cams.narrow, pose)]);
      trk.update((hw || []).concat(hn || []), simClock);
      trk.confirmed(simClock, tracks);
    }
    g.clear();
    g.paintFrame(rig.cams.wide, vehicle);
    g.paintTracks(tracks, vehicle);
    paintSafety(tracks, pose);
    const tc = performance.now();
    const a = await driving.actNow((buf) => driveInputs(buf, g.data, tracks, pose));
    ms += performance.now() - tc;
    if (a) {
      const r3 = (v) => Math.round(v * 1000) / 1000;
      trace.push([r3(simClock - startClock), r3(expert.lateral), r3(a.steer), r3(expert.controls.steer), r3(a.speed), r3(expert.targetSpeed), r3(vehicle.speed),
        driveTurn.turn ? ['left', 'straight', 'right'].indexOf(driveTurn.turn) : -1, r3(driveTurn.distance), state.driveLive.rescues - traced, r3(vehicle.x), r3(vehicle.z)]);
      traced = state.driveLive.rescues;
    }
    if (a) {
      // The expert's answer from the last step (1/60 s ago; netControls updates it every step).
      answers++;
      steerErr += Math.abs(a.steer - expert.controls.steer);
      speedErr += Math.abs(a.speed - expertSpeedLabel());
    }
    // DAgger (M5.4): the state the network drove into, labelled with what the expert would do.
    if (a && rec && rec.step(simClock - startClock, recCtx)) rec.sample(simClock - startClock, recCtx);
    // Junctions passed with the network at the wheel: the next junction's place along the route
    // moved on during the step, and no rescue planned a new route meanwhile.
    nextTurn(expert.route, expert.s, driveTurn);
    const at = driveTurn.at, rescuesBefore = state.driveLive.rescues;
    stepCar(dt);
    nextTurn(expert.route, expert.s, driveTurn);
    if (at >= 0 && driveTurn.at !== at && state.driveLive.rescues === rescuesBefore) junctions++;
    if (Math.round((simClock - startClock) / dt) % 50 === 0) {
      progress('A háló vezet', `${Math.round(simClock - startClock)} / ${seconds} s, ${state.driveLive.rescues} mentés`, (simClock - startClock) / seconds);
      await nextFrame();
    }
  }
  simHook = null;
  lat.sort((p, q) => p - q);
  const km = (vehicle.distance - startDistance) / 1000;
  state.drive = {
    seconds, wallSeconds: +((performance.now() - t0) / 1000).toFixed(1), km: +km.toFixed(3),
    meanSpeedKmh: +((km * 3600) / seconds).toFixed(1),
    lateral: { mean: +(latSum / Math.max(1, steps)).toFixed(3), p95: +(lat[Math.floor(0.95 * (lat.length - 1))] || 0).toFixed(3), max: +latMax.toFixed(3), over1m: +(latOver / Math.max(1, steps)).toFixed(4) },
    rescues: state.driveLive.rescues, lateralRescues: state.driveLive.lateralRescues, stallRescues: state.driveLive.stallRescues, lampUpdates,
    kmPerRescue: state.driveLive.rescues ? +(km / state.driveLive.rescues).toFixed(3) : null,
    junctions, answers, steerMaeVsExpert: +(steerErr / Math.max(1, answers)).toFixed(4), speedMaeVsExpert: +(speedErr / Math.max(1, answers)).toFixed(3),
    actMs: +(ms / Math.max(1, answers)).toFixed(2), collisions: events.counts.collision - crashesBefore,
    redRuns: traffic ? traffic.ego.redRuns - redBefore : null, simulatedSeconds: +(simClock - startClock).toFixed(1),
    perception: !!runner, cars: CARS, people: PEOPLE,
    safety: safetyReport(sBefore),
  };
  progress('Kész', `${state.drive.km} km, ${state.drive.rescues} mentés`, 1);
  if (was === 'run') state.phase = 'run';
}
// What the safety layer did since `before` (a copy of state.safety): episodes, the steps it
// overrode the controls in, full-brake steps, and episodes by cause.
function safetyReport(before) {
  const st = state.safety;
  if (!st.on) return { on: false };
  const causes = {};
  for (const k in st.causes) causes[k] = st.causes[k] - before.causes[k];
  return { on: true, interventions: st.interventions - before.interventions, overrideSeconds: +((st.steps - before.steps) * STEP).toFixed(1),
    brakeSeconds: +((st.brakeSteps - before.brakeSteps) * STEP).toFixed(2), causes, gridMs: st.gridMs };
}
// The bad driver (M6.2): full throttle, steering along the lane by the expert's pure pursuit.
let badScript = null;
const badCtl = { steer: 0, throttle: 1, brake: 0, reverse: false };
function floorIt() {
  expert.update(vehicle);
  badCtl.steer = expert.controls.steer; badCtl.throttle = 1; badCtl.brake = 0; badCtl.reverse = false;
  return badCtl;
}
const badWait = { steer: 0, throttle: 0, brake: 1, reverse: false };
async function runBadDriver() {
  state.phase = 'bad';
  if (!rig || !traffic || !people || !lights) { state.bad = { error: 'needs the cameras, traffic, pedestrians and lights' }; state.phase = 'error'; return; }
  setView('chase');
  setDriver('manual');
  // A read-back the frame loop started is still in flight and would block the runs' synchronous
  // captures (captureAt skips a camera with one pending).
  await rig.settle('wide'); await rig.settle('narrow');
  const scenes = BAD_SCENES.length ? BAD_SCENES : BAD.scenes, runs = [], t0 = performance.now();
  const total = scenes.length * BAD_COUNT;
  for (const scene of scenes) {
    for (let i = BAD_FROM; i < BAD_FROM + BAD_COUNT; i++) {
      const rand = mulberry32(runSeed(seed, scene, i));
      let sc = null;
      // A scene needs a free stretch of lane (or a red light); if there is none now, let the
      // traffic move on a little and look again.
      for (let tries = 0; !sc && tries < 30; tries++) {
        sc = scene === 'stopped' ? pickStopped(world.lanes, traffic, rand)
          : scene === 'walker' ? pickWalker(world.lanes, traffic, rand, BAD, world.parked)
          : pickRed(world.lanes, traffic, lights, simClock, rand);
        if (!sc) await badAdvance(1);
      }
      runs.push(sc ? await badEpisode(scene, i, sc) : { scene, i, skipped: true });
      const done = runs.length;
      progress('Rossz sofőr', `${scene} ${i - BAD_FROM + 1} / ${BAD_COUNT} · ${runs.filter((r) => r.collision).length} ütközés`, done / total);
      state.badLive = { done, total, collisions: runs.filter((r) => r.collision).length };
      await nextFrame();
    }
  }
  state.bad = { seed, guardian: GUARDIAN_ON, count: BAD_COUNT, from: BAD_FROM, weights: state.weights.source, perception: !!runner,
    wallSeconds: +((performance.now() - t0) / 1000).toFixed(1), scenes: summarize(runs), runs };
  progress('Kész', Object.entries(state.bad.scenes).map(([k, v]) => `${k}: ${v.collisions} / ${v.runs}`).join(', '), 1);
  state.phase = 'done';
}
/** The world moves on for `seconds` with our car standing, braked. */
async function badAdvance(seconds) {
  badScript = () => badWait;
  for (let t = 0; t < seconds; t += DRIVE.interval) { if (signals) signals.update(simClock); stepCar(DRIVE.interval); }
  badScript = null;
}
/** One run: the scene set up, then 0.1 s steps of cameras, perception, guardian and the bad driver. */
async function badEpisode(scene, i, sc) {
  const dt = DRIVE.interval, pose = { t: 0, x: 0, z: 0, heading: 0 };
  state.placeCar(sc.ego.x, sc.ego.z, sc.ego.heading);
  vehicle.speed = sc.speed;
  safetyQuiet = Infinity;                                   // a new run: its first intervention is counted
  replanExpert();
  let broken = null, walker = null;
  if (scene === 'stopped') { broken = traffic.breakDown(sc.agent); broken.vehicle.speed = 0; }
  const trk = new Tracker(), tracks = [];
  const start = simClock, evStart = events.list.length ? events.list[events.list.length - 1] : null;
  const redBefore = traffic.ego.redRuns, sBefore = state.safety.interventions, v0 = vehicle.speed;
  let stand = 0, redAt = Infinity, collision = null, minGap = Infinity, endAt = start + BAD.seconds;
  const trace = [];
  const fwd = { x: 0, z: 0 };
  badScript = floorIt;
  while (simClock < endAt) {
    if (signals) signals.update(simClock);
    pose.t = simClock; pose.x = vehicle.x; pose.z = vehicle.z; pose.heading = vehicle.heading;
    rig.captureAt('wide', vehicle.x, vehicle.z, vehicle.heading);
    if (runner) {
      rig.captureAt('narrow', vehicle.x, vehicle.z, vehicle.heading);
      const [hw, hn] = await Promise.all([runner.detectNow('wide', rig.cams.wide, pose), runner.detectNow('narrow', rig.cams.narrow, pose)]);
      trk.update((hw || []).concat(hn || []), simClock);
      trk.confirmed(simClock, tracks);
    }
    paintSafety(runner ? trk.forSafety(simClock, CLASS.pedestrian, SAFETY_PED_HITS, safetyNow) : tracks, pose);
    // The walker steps off the kerb when the car, at its speed now, would reach the crossing
    // point `offset` s after they reach the middle of our lane.
    if (scene === 'walker' && !walker) {
      const h = vehicle.heading;
      const toCross = (sc.cross.x - vehicle.x) * Math.cos(h) + (sc.cross.z - vehicle.z) * Math.sin(h) - (CAR.length - CAR.rearOverhang);
      const p = people.people[i % people.people.length];
      const toMiddle = Math.hypot(sc.cross.x - sc.from.x, sc.cross.z - sc.from.z) / p.speed;
      if (toCross / Math.max(vehicle.speed, 1) <= toMiddle + sc.offset) walker = people.jaywalk(p.id, sc.from.x, sc.from.z, sc.to.x, sc.to.z);
    }
    stepCar(dt);
    // Distance kept, bumper to what the scene put in the way.
    fwd.x = vehicle.x + Math.cos(vehicle.heading) * (CAR.length - CAR.rearOverhang);
    fwd.z = vehicle.z + Math.sin(vehicle.heading) * (CAR.length - CAR.rearOverhang);
    const gap = broken ? Math.hypot(broken.vehicle.x - fwd.x, broken.vehicle.z - fwd.z) - CAR.rearOverhang
      : walker ? Math.hypot(walker.x - fwd.x, walker.z - fwd.z) - 0.3
      : scene === 'red' ? (sc.line.x - fwd.x) * Math.cos(sc.line.heading) + (sc.line.z - fwd.z) * Math.sin(sc.line.heading)
      : Infinity;
    if (gap < minGap) minGap = gap;
    // The last seconds of a run that went wrong, for the report: time, speed, gap, and what the
    // guardian saw (cause, distance, cap, full brake) and how many tracks it had.
    const o = safety.out;
    trace.push([+(simClock - start).toFixed(1), +vehicle.speed.toFixed(2), +gap.toFixed(2), o.cause, Number.isFinite(o.distance) ? +o.distance.toFixed(1) : null,
      Number.isFinite(o.cap) ? +o.cap.toFixed(1) : null, o.brake, tracks.length, tracks.filter((t) => t.cls === 2).length]);
    if (!collision) {
      const list = events.list;
      for (let k = list.length - 1; k >= 0 && list[k] !== evStart; k--) {
        const e = list[k];
        if (e.type === 'collision' && e.agents.includes('ego')) { collision = e.agents.find((a) => a !== 'ego'); endAt = Math.min(endAt, simClock + 0.5); break; }
      }
    }
    if (traffic.ego.redRuns > redBefore && redAt === Infinity) { redAt = simClock; endAt = Math.min(endAt, simClock + BAD.afterRed); }
    stand = Math.abs(vehicle.speed) < 0.05 ? stand + dt : 0;
    if (stand >= BAD.standStill && (scene !== 'walker' || walker)) break;
  }
  badScript = null;
  const endGap = stand >= BAD.standStill ? gapNow(scene, sc, broken, walker) : minGap;
  if (broken) traffic.breakDown(broken.id, false);
  if (walker) people.release(walker.id);
  const r2 = (v) => (Number.isFinite(v) ? Math.round(v * 100) / 100 : null);
  return {
    scene, i, speedKmh: r2(v0 * 3.6), collision, redRun: redAt !== Infinity, stood: stand >= BAD.standStill,
    gap: r2(endGap), minGap: r2(minGap), trace: collision || redAt !== Infinity ? trace.slice(-30) : undefined,
    interventions: state.safety.interventions - sBefore, seconds: r2(simClock - start),
    ...(scene === 'stopped' ? { gapStart: r2(sc.gap) } : scene === 'walker' ? { offset: r2(sc.offset), walked: !!walker } : {}),
  };
}
/** The gap a run ended with: bumper to the broken-down car's tail, the walker, or the stop line. */
function gapNow(scene, sc, broken, walker) {
  const f = CAR.length - CAR.rearOverhang, fx = vehicle.x + Math.cos(vehicle.heading) * f, fz = vehicle.z + Math.sin(vehicle.heading) * f;
  if (broken) return Math.hypot(broken.vehicle.x - fx, broken.vehicle.z - fz) - CAR.rearOverhang;
  if (walker) return Math.hypot(walker.x - fx, walker.z - fz) - 0.3;
  if (scene === 'red') return (sc.line.x - fx) * Math.cos(sc.line.heading) + (sc.line.z - fz) * Math.sin(sc.line.heading);
  return null;
}

async function runEval(stored) {
  if (!stored || !rig) { state.eval = { error: `no stored networks (${JSON.stringify(state.weights)})` }; state.phase = 'error'; return; }
  const seconds = QUICK ? 30 : 1200;
  await runDrive(seconds);
  const d = state.drive, s = d.safety;
  state.eval = {
    seed, seconds, safety: SAFETY_ON, weights: state.weights.source, km: d.km, meanSpeedKmh: d.meanSpeedKmh,
    collisions: d.collisions, redRuns: d.redRuns, rescues: d.rescues, lateralRescues: d.lateralRescues, stallRescues: d.stallRescues, junctions: d.junctions, lateral: d.lateral,
    interventions: s.on ? s.interventions : null, kmPerIntervention: s.on && s.interventions ? +(d.km / s.interventions).toFixed(3) : null,
    safetyCauses: s.on ? s.causes : null, overrideSeconds: s.on ? s.overrideSeconds : null, brakeSeconds: s.on ? s.brakeSeconds : null,
    wallSeconds: d.wallSeconds,
    events: events.list.filter((e) => e.type === 'collision' || e.type === 'red').slice(-20),
  };
  progress('Kész', `${d.km} km, ${d.collisions} ütközés, ${d.redRuns} piros`, 1);
  state.phase = 'done';
}
// The speed label the demonstrations use (demos.js): in traffic where the expert's IDM acceleration
// takes it in 1 s, otherwise its speed profile.
const SCORE_TRIPS = 1, DAGGER_TRIPS = 2;                   // planner seeds for scoring and for DAgger's own drive
function expertSpeedLabel() {
  return traffic ? Math.max(0, Math.min(DEMO.maxSpeed, vehicle.speed + traffic.ego.acc * DEMO.horizon)) : expert.targetSpeed;
}

// One DAgger round (M5.4, #93; Ross et al. 2011). The network trained on the demonstrations is
// scored, then drives while the expert labels every state it gets into, so the data now holds the
// network's own mistakes with the expert's answer to them. The two sets are merged, the network is
// trained again from scratch on both, and scored again from the same start.
async function runDagger() {
  await runDrive();
  const before = state.drive;
  const collect = await daggerCollect();
  const first = state.drivingTraining;
  await runDrivingTraining();
  await runDrive();
  state.dagger = { before, collect, after: state.drive, trainingBefore: first, trainingAfter: state.drivingTraining };
}
// The DAgger drive: the network drives while the expert labels its states; merged into the demonstrations.
async function daggerCollect(seconds = QUICK ? 120 : DAGGER.maxSeconds) {
  const count = QUICK ? 200 : DAGGER.samples;
  const rec = new DemoRecorder({ seed: seed + 1, capacity: count, inputSize: INPUT_SIZE, demo: DAGGER.demo,
    observe: (ctx, out, offset) => out.set(driving.inputs, offset) });   // the vector the network just answered
  await runDrive(seconds, { rec, trips: DAGGER_TRIPS });
  const added = rec.result();
  state.demoData = mergeDemos(state.demoData, added);
  return { ...state.drive, samples: added.count };
}

// The whole training run (M5.6, #95): what #train and the "Tanítás újra" button do. Perception
// first (so the demonstrations carry tracks, light state and lead gap), then the expert's
// demonstrations in traffic, the driving network, and one DAgger round without the scored drives
// around it. The result goes to the cache; `npm run pretrain` takes it from state.learnedSet.
const cache = new WeightCache(NOCACHE ? null : indexedDbStore());
async function runLearning() {
  const t0 = performance.now(), times = {};
  let t = t0;
  const lap = (k) => { const n = performance.now(); times[k] = +((n - t) / 1000).toFixed(1); t = n; };
  await runTraining(); lap('perception');
  await runDemos(); lap('demonstrations');
  await runDrivingTraining(); lap('driving');
  const collect = await daggerCollect(QUICK ? 20 : DAGGER.maxSeconds); lap('daggerDrive');   // quick: a short round, for the tests
  await runDrivingTraining(); lap('daggerTraining');
  const p = state.perception.report, rounds = p.rounds;
  const set = {
    version: WEIGHTS_VERSION, seed, created: new Date().toISOString(), quick: QUICK,
    networks: { perception: encodeWeights(state.perceptionWeights), driving: encodeWeights(state.drivingWeights) },
    report: {
      perception: { views: p.views, samples: rounds[rounds.length - 1].samples, accuracy: rounds[rounds.length - 1].accuracy },
      driving: { samples: state.drivingTraining.trainSamples + state.drivingTraining.validationSamples, daggerSamples: collect.samples, validation: state.drivingTraining.validation },
      seconds: +((performance.now() - t0) / 1000).toFixed(1), times,
    },
  };
  progress('Mentés', 'A súlyok a böngészőbe kerülnek', 1);
  const cached = await cache.save(set);
  state.learnedSet = set;
  state.learned = { ...set.report, cached };
  state.weights = { source: 'trained', version: WEIGHTS_VERSION, created: set.created, cached };
}

// The plain page (M5.6): weights from the cache, else the bundled ones (npm run pretrain), each
// only if its version and the networks' shapes fit; otherwise the expert drives and the button
// offers training.
async function loadStoredWeights() {
  const nets = { perception: perceptionNet(mulberry32(1)), driving: drivingNet(mulberry32(1)) };
  const specs = {}, sizes = {};
  for (const k in nets) { specs[k] = nets[k].spec(); sizes[k] = paramSizes(nets[k]); }
  progress('Hálók betöltése', 'Mentett súlyok keresése', 0.9);
  let set = await cache.load(specs, sizes), source = 'cache', bundled = null;
  const cached = cache.why;
  if (!set) {
    bundled = whyUnusable(bundledWeights, specs, sizes);
    if (!bundled) { set = bundledWeights; source = 'bundled'; }
  }
  state.weights = { source: set ? source : 'none', cache: cached, bundled, version: WEIGHTS_VERSION, created: set ? set.created : null, report: set ? set.report : null };
  if (!set) return false;
  state.perception = { report: null, live: {}, source };
  await attachPerception(decodeWeights(set.networks.perception));
  state.perceptionWeights = decodeWeights(set.networks.perception);
  driving = driving || new DrivingRunner(drivingWorkerCode);
  await driving.load(decodeWeights(set.networks.driving));
  return true;
}

const WEIGHT_SOURCES = { cache: 'mentett', bundled: 'beépített', trained: 'most tanított', none: 'nincsenek' };
function showWeights() { $('st-weights').textContent = state.weights ? WEIGHT_SOURCES[state.weights.source] : '–'; }
// "Tanítás újra": the whole training run on the live page, then the new networks drive.
async function retrain() {
  if (state.phase !== 'run' || !rig) return;
  state.phase = 'world';                                   // the frame loop idles meanwhile
  $('loading').hidden = false;
  try {
    await runLearning();
  } catch (err) {
    console.error(err);
    state.learnError = String(err && err.message ? err.message : err);
  }
  setDriver(driving && driving.ready ? 'net' : 'expert');
  progress('Kész', '', 1);
  $('loading').hidden = true;
  last = performance.now();
  state.phase = 'run';
}
state.retrain = retrain;

state.trainDriving = (o) => runDrivingTraining(o).then(() => state.drivingTraining);
state.scoreDrive = (seconds) => (driving && driving.ready ? runDrive(seconds).then(() => state.drive) : null);

// Mean of one grid channel over all samples: a check that the camera grids are not empty.
function meanChannel(r, ch) {
  const n = GRID.size * GRID.size, C = GRID.channels;
  let sum = 0;
  for (let i = 0; i < r.count; i++) {
    const o = i * r.inputSize;
    for (let k = 0; k < n; k++) sum += r.inputs[o + k * C + ch];
  }
  return sum / (r.count * n);
}

// Stable ids for truth objects across frames in a dump (the tracker is scored per object).
const objectIds = new Map();
function objectId(o) { if (!objectIds.has(o)) objectIds.set(o, objectIds.size); return objectIds.get(o); }
// For the offline lab: item i of the dump as JSON metadata plus base64 buffers.
state.dumpItem = (i) => {
  const it = state.dump[i];
  if (!it) return null;
  const b64 = (a) => { const u = new Uint8Array(a.buffer, a.byteOffset, a.byteLength); let s = ''; for (let k = 0; k < u.length; k += 0x8000) s += String.fromCharCode.apply(null, u.subarray(k, k + 0x8000)); return btoa(s); };
  const { rgba, depth, ...meta } = it;
  return { meta, rgba: b64(rgba), depth: depth ? b64(depth) : null };
};

// #dataset (M4.3): collects the self-labelled perception dataset with the car's own cameras and
// reports its size per class, its hash and how long it took. #dataset-quick takes fewer views.
async function runDataset() {
  state.phase = 'collect';
  const views = QUICK ? DATASET.quickViews : DATASET.views;
  const rand = mulberry32(seed * 7919 + 13);
  const dump = DUMP ? (state.dump = []) : null;
  const ctx = {
    ...datasetContext(),
    onView: dump ? (pose, cam, visible) => dump.push({ kind: 'view', camera: pose.camera, aim: pose.aim, width: cam.width, height: cam.height,
      visible: visible.map((v) => [v.cls, v.px, v.py, v.size]), rgba: cam.rgba.slice(), depth: cam.depth.slice() }) : null,
    onProgress: (i, total, n) => progress('Tanítóadatok gyűjtése', `${i} / ${total} nézet · ${n} minta`, i / total),
  };
  const data = newDataset();
  const seconds = await collectDataset(ctx, data, { rand, first: 0, count: views, total: views });
  const packed = packDataset(data);
  state.dataset = {
    views, seconds: +seconds.toFixed(1), msPerView: +((seconds * 1000) / views).toFixed(1), hash: packed.hash,
    classes: CLASSES, train: packed.train.counts, val: packed.val.counts,
    samples: packed.train.y.length + packed.val.y.length, aims: data.stats,
  };
  progress('Kész', `${state.dataset.samples} minta ${views} nézetből`, 1);
  state.phase = 'done';
}

// The car's cameras (M4.1): a wide forward RGB-D camera and a narrow one for the lights, captured
// in turns at 10 Hz each with asynchronous read-back. They get the car's pose and nothing else.
let rig = null;
const sensorFrames = {};
const PERCEIVED = ['wide', 'narrow'];                      // the cameras perception runs on (not the rear one)
function placeSensors() {
  if (!SENSORS) return;
  rig = new SensorRig(renderer, scene, { hide: [car.group], async: !SYNC_READ,
    cameras: { wide: RIG.wide, narrow: RIG.narrow, rear: RIG.rear }, off: ['rear'] });
  rearView = new RearView($('rear-view'), rig.cams.rear);
  state.sensors = { async: !SYNC_READ };
  for (const name of rig.names) {
    const c = rig.cams[name];
    state.sensors[name] = { width: c.width, height: c.height, fov: +c.camera.fov.toFixed(2), frame: 0, hz: 0, renderMs: 0, readMs: 0, latencyMs: 0 };
    sensorFrames[name] = 0;
  }
  state.sensorProbe = sensorProbe;
  state.gridProbe = gridProbe;
  aiView = new AiView({ wide: $('ai-wide'), depth: $('ai-depth'), narrow: $('ai-narrow'), grid: $('ai-grid'), safety: $('ai-safety') }, rig.cams);
  state.rigCapture = () => rig.lastCapture;
  state.sensorImage = sensorImage;
  state.sensorNearest = (name = 'wide') => rig.cams[name].depth.reduce((m, d) => Math.min(m, d), Infinity);
}
// The last colour image of a camera as a PNG data URL, gamma-encoded for display (the pixels are
// linear). For tests and screenshots; the "what the AI sees" panel comes in M4.7.
function sensorImage(name = 'wide') { return sensorImageOf(rig.cams[name]); }
function sensorImageOf(cam) {
  const W = cam.width, H = cam.height;
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const ctx = cv.getContext('2d'), img = ctx.createImageData(W, H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = cam.pixelIndex(x, y), o = (y * W + x) * 4;
    for (let k = 0; k < 3; k++) img.data[o + k] = Math.round(255 * Math.pow(cam.rgba[i + k] / 255, 1 / 2.2));
    img.data[o + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return cv.toDataURL();
}
function sensorStats(ms) {
  state.sensors.slow = rig.slow; state.sensors.slowSwitches = rig.slowSwitches;
  state.sensors.frameMs = +rig.frameMs.toFixed(1);
  if (runner && runner.ready) {
    const p = state.perception.live;
    p.tracks = tracker.confirmed(null, confirmedNow).length;
    for (const name of runner.cameras) {
      const l = runner.lanes[name], q = p[name] || (p[name] = {});
      q.hz = +(((l.done - (q.done || 0)) * 1000) / ms).toFixed(1);
      q.done = l.done; q.dropped = l.dropped; q.ms = +l.ms.toFixed(1); q.hits = l.hits.length;
      q.classes = l.hits.map((h) => h.cls);
    }
  }
  for (const name of rig.names) {
    const f = rig.frames[name], s = state.sensors[name];
    s.hz = +(((f.frame - sensorFrames[name]) * 1000) / ms).toFixed(1);
    sensorFrames[name] = f.frame;
    s.frame = f.frame;
    s.renderMs = +f.renderMs.toFixed(2); s.readMs = +f.readMs.toFixed(2); s.latencyMs = +f.latencyMs.toFixed(0);
  }
}
// For the browser test: captures a camera from where the car stands, then casts rays through a
// grid of its pixels into the scene and compares the hit distances with the depth image.
const probeRay = new THREE.Raycaster(), probeDir = new THREE.Vector3(), probeFwd = new THREE.Vector3(), probeP = new THREE.Vector3();
// The simulation pauses meanwhile, so nothing moves between the capture and the rays.
async function sensorProbe(name = 'wide') {
  state.phase = 'probe';
  const t0 = performance.now();
  const ok = await rig.captureNow(name, vehicle);
  const ms = performance.now() - t0;
  try { return ok ? probeDepth(name, ms) : null; } finally { state.phase = 'run'; last = performance.now(); }
}
function probeDepth(name, ms) {
  const cam = rig.cams[name], W = cam.width, H = cam.height;
  const origin = cam.camera.position;
  cam.camera.getWorldDirection(probeFwd);
  probeRay.far = 300;
  // Moving instances (traffic, people) leave an instanced mesh's bounding sphere stale, and the
  // raycast skips the mesh by it. Test-only path, so recomputing here is fine.
  scene.traverse((o) => { if (o.isInstancedMesh) o.computeBoundingSphere(); });
  const errs = [];
  let sky = 0, skyOk = 0;
  for (let y = H / 20; y < H; y += H / 10) {
    for (let x = W / 16; x < W; x += W / 8) {
      const px = Math.floor(x), py = Math.floor(y);
      cam.toWorld(px, py, 1, probeP);
      probeDir.copy(probeP).sub(origin).normalize();
      probeRay.set(origin, probeDir);
      // Everything the camera renders (city, traffic, people, signals), except the car's own body.
      const hit = probeRay.intersectObject(scene, true).find((h) => isShown(h.object) && !inHidden(h.object));
      const d = cam.depth[py * W + px];
      // Depth is along the view axis: a miss within 300 m along an oblique ray can still read as
      // just under 300 there (this failed once on the GitHub runner, where the car stood elsewhere).
      if (!hit) { sky++; if (d > 300 * probeDir.dot(probeFwd) - 0.5 || edgeHit(cam, origin, px, py)) skyOk++; continue; }
      errs.push(Math.abs(hit.distance * probeDir.dot(probeFwd) - d));
    }
  }
  errs.sort((a, b) => a - b);
  return { name, ms: +ms.toFixed(2), rays: errs.length, within: errs.filter((e) => e < 0.5).length,
    median: +(errs[errs.length >> 1] || 0).toFixed(3), worst: +(errs[errs.length - 1] || 0).toFixed(3), sky, skyOk };
}
// For the browser test (M4.6): the wide camera on a straight lane, 5 m past its start, at the lane
// centre; returns how much paint and height each grid column got 4–20 m ahead. The lane's left
// edge line is 1.75 m to the left: column 14.
async function gridProbe() {
  if (!(await rig.settle('wide'))) return null;
  const lane = world.lanes.lanes.find((l) => l.kind === 'road' && l.length > 45 && Math.abs(Math.sin(l.heading1 - l.heading0)) < 1e-6 && l.stopS > 40);
  const p = pointAt(lane, 5);
  rig.captureAt('wide', p.x, p.z, p.heading);
  const g = new EgoGrid();
  g.paintFrame(rig.cams.wide, p);
  const cols = (ch) => Array.from({ length: GRID.size }, (_, c) => { let s = 0; for (let r = 8; r <= 24; r++) s += g.at(r, c, ch); return +s.toFixed(2); });
  return { lane: lane.id, ms: +g.ms.toFixed(2), paint: cols(CH.paint), height: cols(CH.height), ground: cols(CH.ground) };
}
// A miss through the pixel centre is not sky when the pixel sits on a silhouette: a building wall
// seen nearly edge-on fills the pixel in the image while the centre ray grazes past it (seen at
// 225 m on seed 2026). Such a pixel counts as right when a ray through a neighbouring pixel hits.
function edgeHit(cam, origin, px, py) {
  for (let oy = -1; oy <= 1; oy++) {
    for (let ox = -1; ox <= 1; ox++) {
      if (!ox && !oy) continue;
      cam.toWorld(px + ox, py + oy, 1, probeP);
      probeDir.copy(probeP).sub(origin).normalize();
      probeRay.set(origin, probeDir);
      if (probeRay.intersectObject(scene, true).some((k) => isShown(k.object) && !inHidden(k.object))) return true;
    }
  }
  return false;
}
function isShown(o) { for (; o; o = o.parent) if (!o.visible) return false; return true; }
function inHidden(o) { for (; o; o = o.parent) if (rig.hide.includes(o)) return true; return false; }

// Collisions, red-light runs and near misses (M3.5): the simulator's referee, for scoring only.
// window.__app.events is the log; the panel shows its counts.
function placeReferee() {
  referee = new CollisionMonitor(events);
  referee.track(vehicle, 'car', 'ego');
  if (traffic) for (const a of traffic.agents) {
    if (a.bike) referee.track(a.record, 'person', `bike ${a.id}`, false, BIKE.radius);   // cyclists (M7.3): circles
    else if (!a.ego) referee.track(a.vehicle, 'car', `car ${a.id}`);
  }
  world.parked.forEach((r, i) => referee.track(r, 'car', `parked ${i}`, true));
  if (people) for (const p of people.people) referee.track(p.record, 'person', `person ${p.id}`);
  // Solid world for the ego car (#66): buildings, trees, lamps, sign and signal posts, the other
  // cars, parked cars, people and the map edge.
  walls = buildSolidWorld({
    city: world.city, buildings: world.buildings, objects: world.objects,
    posts: signals.posts.map((p, i) => ({ ...p, name: `signal post ${i}` })).concat(signPosts.map((p, i) => ({ ...p, name: `sign ${i}` }))),
    parked: world.parked, agents: traffic ? traffic.agents : [], people: people ? people.people : [], log: events,
  });
  state.events = events;
  events.listeners.push(showEvents);
  showEvents();
}
function showEvents(e) {
  const c = events.counts;
  $('st-events').textContent = `${c.collision} / ${c.red} / ${c.nearMiss}`;
  if (e && e.type === 'safety') {
    guardLog.add(e);
    const st = state.safety;
    $('st-guard').textContent = `${st.manual} / ${st.interventions - st.manual}`;
  }
}

// Pedestrians (M3.4): they look out for every moving car, the ego car included.
let people = null, peopleMesh = null, carRecords = [];
function placePeople() {
  if (!PEOPLE) return;
  people = new Pedestrians(world.city, world.crossings, lights, seed, { count: PEOPLE });
  peopleMesh = new PedestrianMesh(makeSolidMaterial(), rngFor(seed, SALT.people), people.people.length);
  for (const m of peopleMesh.meshes) world.group.add(m);
  carRecords = traffic ? traffic.objects.concat([traffic.ego.record]) : [state.car];
  if (traffic) traffic.setPeople(people);
  peopleMesh.update(people.people);
  $('st-people').textContent = String(people.people.length);
  state.people = { count: people.people.length, redStarts: 0 };
  state.person = (i) => { const p = people.people[i]; return { x: p.x, z: p.z, heading: p.heading, moving: p.moving, onZebra: p.onZebra }; };
}

// The car (M2). It starts on the road lane nearest the city centre and is driven by hand for now
// (M2.3); the expert driver takes the wheel in M2.5.
let car = null, planner = null, expert = null, route = null, routeMesh = null;
const TURN_NAMES = { left: 'balra', right: 'jobbra', straight: 'egyenesen' };
// The car's lamps (car-mesh.js): brake lights while it slows by more than 1.2 m/s² or stands,
// reversing lights while it rolls back or is in R, and the indicator: the person's (Q / E) by
// hand, the sat-nav's next turn within 35 m when the expert or the network drives.
let lampV = 0, lampT = 0, lampBrake = false;
function carLamps() {
  const v = Math.abs(vehicle.speed), dt = simClock - lampT;
  if (dt > 0.05) { lampBrake = v < 0.3 || (lampV - v) / dt > 1.2; lampV = v; lampT = simClock; }
  const manual = state.driver === 'manual';
  const reverse = vehicle.speed < -0.05 || (manual && driveKeys.gear === 'R');
  const indicator = manual ? laneKeep.indicator
    : turnNow.turn && turnNow.turn !== 'straight' && turnNow.distance < 35 ? (turnNow.turn === 'left' ? -1 : 1) : 0;
  car.setLamps(lampBrake, reverse, indicator, simClock);
}
const turnNow = { turn: null, distance: Infinity, at: -1 };
const vehicle = new Vehicle();

// Time of day and rain (M7.2, #125): the light, sky and fog (sky.js), the street lamps, the cars'
// head and tail lights, a spot light ahead of our car, and rain streaks in the main view only.
const rain = new Rain();
scene.add(rain.mesh);
camera.layers.enable(RAIN_LAYER);
xrCockpit.camera.layers.enable(RAIN_LAYER);           // the headset sees the rain too (three.js copies its layers to both eyes)
const headBeam = new THREE.SpotLight(0xfff2d8, 40, 60, 0.55, 0.6, 1.2);
headBeam.visible = false;
state.sky = { time: 'day', rain: false };
function setSky(time, wet) {
  if (!world || !world.hemi) return;
  const p = applySky(world, time, wet);
  scene.background = world.background;
  if (car) {
    car.setHeadlights(p.lamps);
    if (!headBeam.parent) {
      // On the bonnet, aimed 25 m ahead and a little down, in the car's own frame.
      headBeam.position.set(CAR.length - CAR.rearOverhang, 0.9, 0);
      headBeam.target.position.set(25, 0, 0);
      car.group.add(headBeam, headBeam.target);
    }
  }
  headBeam.visible = p.lamps;
  if (trafficMesh) trafficMesh.setLights(p.lamps);
  rain.mesh.visible = wet;
  state.sky.time = time; state.sky.rain = wet;
  $('st-sky').textContent = TIME_NAMES[time] + (wet ? ' · eső' : '');
}
state.setSky = setSky;

function setRoute(r) {
  route = r;
  const next = nextTurn(r, r.startS);
  state.route = { lanes: r.lanes.length, length: Math.round(r.length), junctions: r.junctions.length, turns: r.junctions.map((j) => j.turn), next: { turn: next.turn, distance: Math.round(next.distance) }, final: expert.final };
  minimap.setRoute(ROUTE || destination ? r : null);       // the way to a picked destination is always drawn (M6.9)
  if (!ROUTE) return;
  if (routeMesh) { scene.remove(routeMesh); routeMesh.geometry.dispose(); }
  routeMesh = buildRouteOverlay(r);
  scene.add(routeMesh);
  state.routeOverlay = true;
}
function placeCar() {
  if (!car) {
    car = new CarMesh(makeSolidMaterial(), rngFor(seed, SALT.car));
    scene.add(car.group);
  }
  const near = nearestLane(world.lanes, 0, 0, 'road');
  const lane = world.lanes.lanes[near.lane];
  const p = pointAt(lane, near.s);
  vehicle.x = p.x; vehicle.z = p.z; vehicle.heading = p.heading;
  vehicle.speed = 0; vehicle.steer = 0; vehicle.distance = 0;
  car.setPose(p.x, p.z, p.heading);
  car.setWheels(0, 0);
  state.car = { x: p.x, z: p.z, heading: p.heading, speed: 0, steer: 0, lateral: 0, maxLateral: 0, trips: 0 };
  // The first trip: from where the car stands to a random destination (M2.4), driven by the
  // expert (M2.5); each next trip is joined on before the current one ends.
  planner = new RoutePlanner(world.lanes, seed);
  expert = new ExpertDriver(world.lanes, planner);
  expert.start(planner.next(near.lane, near.s));
  setRoute(expert.route);
  state.driver = 'expert';
  $('st-driver').textContent = DRIVER_NAMES.expert;
  state.car.lateral = 0; state.car.maxLateral = 0; state.car.trips = 1;
}

// #bench measures the layer library and the RGB-D camera instead of running the scene (issue #14).
async function startBench() {
  resize();
  loadWorld(seed, createPlaceholderWorld);
  state.phase = 'bench';
  state.bench = null;
  const ui = { progress };
  const bench = await runBench({ renderer, scene, world, state, ui, nextFrame });
  showBench(bench, $('bench'));
  $('bench').hidden = false;
  $('loading').hidden = true;
  state.phase = 'done';
}

// #fps flies a fixed path through the city at 1080p and reports the frame rate (issue #29).
// #fps-quick runs it for 4 s instead of 20, for the headless test.
async function startFps() {
  resize();
  state.phase = 'world';
  progress('Világ generálása', 'Utcák, sávok, épületek, parkok', 0.3);
  await nextFrame();
  loadWorld(seed);
  state.seed = seed;
  state.city = world.summary;
  state.phase = 'fps';
  // The loading screen would cover the view being measured; progress goes to the hint line.
  $('loading').hidden = true;
  let shown = '';
  const ui = { progress: (title, detail) => { const t = `${title}: ${detail}`; if (t !== shown) $('hint').textContent = shown = t; } };
  const result = await runFps({ renderer, scene, camera, world, seconds: QUICK ? 4 : 20, ui, nextFrame });
  state.fpsRun = result;
  showFps(result, $('bench'));
  $('bench').hidden = false;
  $('loading').hidden = true;
  state.phase = 'done';
}

const mode = /bench/.test(hash) ? startBench : /fps/.test(hash) ? startFps : start;
mode().catch((err) => {
  console.error(err);
  state.phase = 'error';
  state.error = String(err && err.message ? err.message : err);
  progress('Hiba történt', state.error, 1);
});
