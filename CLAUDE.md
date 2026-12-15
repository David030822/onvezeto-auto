# Önvezető autó — instructions for Claude

A self-driving car in a procedurally generated city, in the browser. The car is driven by small
neural networks that are written by hand and trained by our own code in the browser. The page
ships with weights from that training; a button retrains live.
Owner: David. The project grew out of his "Virtuális valóság" course prototype, a drone that maps
an island with an in-browser trained CNN.

Read `PLAN.md` before changing anything: architecture (§3), budgets (§4), milestones with exit
criteria (§5), risks (§6), open questions (§9). This file covers how to work here and what
already exists.

## Where things stand

*Update this section whenever a milestone closes.*

- 2026-12-08: planning finished, **no code yet**. The repository holds `README.md`, `PLAN.md`,
  this file and `reference/`.
- 2026-12-09: `PLAN.md` §9 open questions decided (follow-on project, bundled weights by
  default, demo on David's MacBook Pro in Chrome).
- 2026-12-11: **M0 work items done** (#9–#14 merged): build and dev server, `noise.js`, layer
  library, RGB-D camera, test harness with the import-boundary test, `#bench` page. Browser
  numbers from David's Mac are in `PLAN.md` §4; the proposed network sizes hold. Epic #1 is
  David's to close.
- 2026-12-11: **M1 work items done** (#23–#29, PRs #30–#36 merged): seeded street grid with
  avenues and a ring road, lane graph (strongly connected, tested on five seeds), markings,
  buildings from district noise, parks, street trees and lamps, free camera and minimap. City
  frame rate on David's Mac in `PLAN.md` §4: 120 fps at 1080p (display limit), 8 draw calls,
  RGB-D capture 2.0 ms in the city. Epic #2 is David's to close.
- 2026-12-11: **M2 work items done** (#38–#43, PRs #44–#49, stacked in that order): own
  low-poly SUV, bicycle model with a PID speed controller, chase and cockpit cameras (C), route
  planner with `nextTurn`, expert driver (pure pursuit plus curvature speed profile; M toggles
  manual driving), fast-forward harness (`npm run sim`). Ten simulated minutes on seeds 1–5 and
  2026: worst lateral error 0.226 m (limit 0.6 m), numbers in `PLAN.md` §5. Epic #3 is David's
  to close.
- 2026-12-12: **M3 work items done** (#50–#56, PRs #57–#63, stacked in that order):
  - traffic lights with an all-red phase;
  - 30 IDM cars with junction slots;
  - parked cars in sidewalk bays;
  - 50 pedestrians with a forward-kinematics walk cycle;
  - collision detection and an event log;
  - the expert driving in traffic (lights, following, yielding on left turns and at zebras).

  The full city runs headless with `npm run sim`. Thirty simulated minutes on seeds 1–5 and 2026
  gave no gridlock, and the expert had 0 collisions and 0 red runs; numbers are in `PLAN.md` §5.
  Epic #4 is David's to close.
- 2026-12-12: **M4 work items done** (#70–#77, PRs #78–#84 and the #77 PR, stacked): two-camera
  RGB-D rig with asynchronous read-back, sliding-window detector with an RGB-D patch, self-labelled
  dataset with hard negatives, training in a worker, tracker with velocity, top-down grid, HUD
  boxes and the "what the AI sees" panel (I). Exit run (`#perception`, seed 2026, `PLAN.md` §4):
  cars 89.3% and pedestrians 93.5% tracked within 30 m (target 85%, met); light state 38% per
  tick, 62% from tracks (target 95%, **not met**; heads at 15–30 m are missed). Epic #5 is
  David's to close or to keep open for the lights.
- 2026-12-13/14: **M5 work items done** (#90–#96): expert demonstrations with pushes,
  driving network (32 × 32 × 4 grid + 12 numbers), one DAgger round, safety layer, weight cache
  and bundled weights (`npm run pretrain`). Exit run on David's Mac (`PLAN.md` §5, 3 seeds ×
  20 min): with the layer on 1 collision and 11 red runs (off: 28 and 45), target 0 / 0 **not
  met**; the car stands too much (447 stall rescues), which M7.1 addresses. Epic #6 open.
- 2026-12-14: **M6 work items done** (#104–#110, #120, #122): manual driving with the guardian
  (keys, gamepad, gears, reversing with a rear camera), signalled junctions from the map, HUD
  log, lane-departure nudge, shadow mode, free driving (O), a destination on the map. Exit run on
  David's Mac (`PLAN.md` §5, 50 runs per scene): red light and stopped car 0 collisions; crossing
  pedestrian 20 collisions, **not met**. Epic #7 open.
- 2026-12-15: **M7 work items in review** (#124–#128, PRs #130–#134): the car stuck at
  remembered reds, day / dusk / night and rain, cyclists, a WebXR cockpit, the GitHub Pages demo.
- **Next:** the pedestrian scene of M6 (the guardian brakes too late for a person crossing), and
  the M5 exit run again on the M7.1 code.
- Epics: M0 #1, M1 #2, M2 #3, M3 #4, M4 #5, M5 #6, M6 #7, M7 #8.

## Rules

1. **Ground truth stays out of the AI path.** The simulator's internals (lane graph, object list,
   light states) may be used by the simulator, the expert driver, training labels and scoring.
   Never by perception, the driving network or the safety layer at run time. This is enforced by
   module boundaries (see Layout) and a test. Navigation may know the street map, like a sat-nav,
   but passes on only the next turn, the posted speed limit where the car is (the limit added
   by David's decision on 2026-12-13, M5.3) and, for a signalled junction ahead, the distance to
   its stop line and where its signal posts stand, never the light's colour (David's decision on
   2026-12-14, M6.2). A destination the person picks on the map (M6.9) only shapes the route
   and slows the network for its end, as a limit does.
2. **Measured numbers only.** When a change touches a network, the sensors or performance, report
   numbers from a test run in the pull request and, where `PLAN.md` quotes one, update it there.
3. **The networks are ours.** No ML library, no pretrained weights from elsewhere. Runtime
   dependency: `three` only. Dev dependencies: `esbuild`, `playwright`.
4. **The car is our own design**: an original low-poly electric SUV. Do not model it on or name
   it after a real vehicle; no real badges or brand names in code, UI or docs.
5. **Language.** UI text is Hungarian. Code, comments, commits, issues and docs are English.
6. **Reproducible.** World generation, training and tests take a seed and use `mulberry32`.
   No `Math.random()` outside throwaway UI effects.
7. **Course links stay visible** in code comments and UI where they apply (`PLAN.md` §8): Perlin
   noise, fractal trees, the car simulator as a VR type, forward kinematics and quaternions.
8. **`reference/` is read-only.** Port from it; never edit it or import it from application code.
9. Plain JavaScript ES modules, no TypeScript, no framework. Comments say why, as in the drone.
10. When something in `PLAN.md` §9 (open questions) matters for a decision, ask David.

## Reuse from the drone: port these, do not rewrite them

The snapshot is in `reference/felderito-dron/` and is identical to the original, so the line
numbers below are stable.

| Drone code | Lines | Goes to | When | What to do |
|---|---|---|---|---|
| `noise.js`: `mulberry32`, `makePerlin`, `fbm` | all | `src/noise.js` | M0 #10 | Copy unchanged |
| `detector.js`: `convRelu`, `maxPool`, `TinyCNN` | 179–349 | `src/nn/` | M0 #11 | Generalise into layers; keep layouts and the sparse backward pass |
| `detector.js`: `depthMaterial`, `RGBDCamera` (`capture`, `pixelIndex`, `toWorld`) | 21–109 | `src/sensors/rgbd.js` | M0 #12 | Size, field of view and range become options |
| `detector.js`: `RGBDCamera.visibleObjects` | 111–135 | `src/truth/` | M0 #12 | Move out of the camera; it reads ground truth |
| `detector.js`: `WINDOWS`, `extractPatch` | 5–19, 138–158 | `src/perception/windows.js` | M4 | Parametrise by camera size |
| `detector.js`: `labelWindow` | 159–177 | `src/truth/` | M4 | Training labels only |
| `detector.js`: `detect` | 351–398 | `src/perception/detect.js` | M4 | Keep the suppression and the depth localisation; class list becomes a parameter |
| `detector.js`: `LandmarkMap.add`, `confirmed` | 400–427 | `src/perception/tracker.js` | M4 | Same association and confirm-after-three-hits logic, plus velocity |
| `detector.js`: `LandmarkMap.score` | 429–451 | `src/truth/score.js` | M4 | One-to-one matching for precision and recall |
| `main.js`: hash options, `CONFIG`, renderer, `resize` | 12–56 | `src/main.js` | M0 #9 | Adapt |
| `main.js`: `state`, `window.__app`, `progress`, `start`, `loop` | 144–153, 449–521 | `src/main.js` | M0 #9 | Keep the phase state machine; tests wait on `window.__app.phase` |
| `main.js`: `randomTrainingPose`, `collectDataset`, `packDataset`, `trainNetwork` | 155–293 | `src/train/perception.js` | M4 | Same method, new classes |
| `main.js`: `saveNetwork`, `loadNetwork` | 240–260 | `src/train/cache.js` | M5 | Versioned key, rounding, shape check; training is the fallback |
| `main.js`: map painting in `aiStep` | 316–354 | `src/perception/grid.js` | M4 | Re-centre on the car |
| `main.js`: `drawHud`, `drawAiView` | 358–394 | `src/ui/` | M4 | Adapt |
| `main.js`: `marker`, `drawMinimap`, `updateStats` | 396–447 | `src/ui/` | M1 | Adapt |
| `main.js`: key and pointer handling, `setAutopilot` | 84–112 | `src/ui/input.js` | M6 | Same pattern |
| `world.js`: `paint` | 14–31 | `src/world/` | M1 | As is: per-triangle vertex colours, one shared Lambert material |
| `world.js`: `makeTreeGeometry` | 33–68 | `src/world/` | M1 | As is, for parks and street trees |
| `world.js`: `scatter`, instanced-mesh loop, light, fog | 164–219 | `src/world/` | M1 | Pattern and starting values |
| `world.js`: object record `{cls, x, y, z, h, r, rot, ...}` | 166–188 | `src/sim/` | M3 | Keep the fields `visibleObjects` reads; add heading and velocity |
| `index.html` | all | `src/index.html` | M0 #9 | Page shell, CSS variables, loading overlay |
| `build.mjs`, `test.mjs` | all | `build.mjs`, `test/` | M0 #9, #13 | Add a dev server; add `playwright` as a dev dependency |

Not reused: drone flight (`updateDrone`, `planRoute`, `poseToCamera`), the island (`heightAt`,
terrain, water), `makeRockGeometry`, `makeHouseGeometry`.

### Things the drone already solved (easy to break when porting)

- **Read-back orientation.** WebGL rows start at the bottom. `depth` is flipped at capture
  (row 0 = top); the colour buffer is not, and is addressed through `pixelIndex(x, y)`.
- **Depth pass.** `scene.overrideMaterial` with a custom shader, fog and background off, white
  clear colour so empty pixels decode as far. The shader has a `USE_INSTANCING` branch and
  nothing else: skinned meshes would render in their bind pose. Depth is packed in three 8-bit
  channels; each digit is taken with `floor()` (M5.5), since the drone's `fract()` form could
  round the top digit one step (1.57 m) off on some pixels. Build pedestrians from rigid
  parts in a joint hierarchy, not `SkinnedMesh`.
- **Colour space.** Render-target pixels are linear; the network is trained on linear values. The
  `GAMMA` table is for display only.
- **Fog** is part of the colour image the network sees. Keep it the same in training and driving.
- **Instanced meshes** are created with `frustumCulled = false` in the drone. Keep that until
  culling is checked to be correct for instances in the sensor cameras as well.
- **Traffic-light lamps** need an unlit material, or their colour depends on the sun. Everything
  else can share the one vertex-colour Lambert material, which keeps draw calls low.
- **Validation split by view**, not by patch, so near-identical patches never sit on both sides.
- **Class balance**: views are aimed at classes evenly, the commonest class is capped per view,
  positives are added flipped, and a second round mines hard negatives.
- **Speed of training** comes from the backward pass visiting only pool winners with positive
  activation, and from buffers allocated once. Measure before and after restructuring it.
- **`file://`.** The build must open by double-click. That rules out `fetch()` of local files and
  `new Worker('file.js')`: create workers from a Blob URL and compile bundled weights into the
  bundle. Storage can be unavailable; fall back to training, as the drone does.
- **No allocation in the frame loop**: reuse vectors and typed arrays as the drone does.
- **Testing the reference in Node.** `detector.js` imports `three` and builds a material at
  module load. With `three` installed this imports fine in Node; if not, load a temporary copy
  with the import line replaced by `const THREE = new Proxy({}, { get: () => class {} });`
  (this is how the Node baseline in `PLAN.md` §4 was measured).

## Layout (target)

```
src/
  noise.js        seeded random numbers, Perlin noise, fBm
  nn/             layer library; no three import
  sensors/        RGB-D camera
  world/          city generator, meshes, lane graph
  sim/            vehicles, pedestrians, lights, expert driver
  truth/          labelling and scoring helpers that read ground truth
  perception/     windows, detector, tracker, top-down grid
  driving/        driving network and its inputs
  safety/         path sweep, time to collision
  train/          dataset collection, training loops, weight cache
  ui/             HUD, minimap, panels, input
  main.js, index.html
test/             Node unit tests, headless browser test
reference/        drone snapshot, read-only
```

**Import rule:** `perception/`, `driving/` and `safety/` may import only from `nn/`, `sensors/`,
`noise.js` and each other. Everything else they know arrives as arguments from `main.js`: camera
frames, the car's own speed and pose, the next turn, the posted limit and the next signalled stop line. `train/` is the one place where both sides
meet. A test checks this (#13).

## Commands

Created in M0:

```
npm install
npm run build          # dist/index.html + dist/app.js, opens by double-click
npm run dev            # watch and serve
npm test               # Node unit tests
npm run test:browser   # headless Chromium; first run: npx playwright install chromium
npm run test:browser -- fps   # 20 s frame-rate run of the #fps page (numbers only mean something on a real GPU)
npm run test:browser -- perception   # the M4 exit run: full training, then 120 s of driving scored
                       # against the simulator (#perception); about 12 minutes in the cloud container
npm run pretrain       # the page's whole training run (#train) headless; writes src/weights/bundled.js
                       # and rebuilds, so the page drives from bundled weights (57 min in the cloud container)
npm run sim            # full city fast-forwarded (lights, 30 cars, parked cars, 50 pedestrians,
                       # the expert): 30 simulated minutes on seeds 1–5 and 2026, the M3 exit run
                       # (npm run sim -- 60 7 = 60 s on seed 7; npm run sim -- empty = the M2
                       # run, the expert alone for 10 minutes; npm run sim -- bikes = the same with
                       # 8 cyclists, M7.3)
```

Hash options: `#w123` seed, `#lanes` lane overlay (also the K key), `#route` planned route overlay, `#lights` signal states on the minimap, `#cars12` number of other cars (default 30, `#cars0` none), `#people20` pedestrians (default 50), `#bikes4` cyclists (default 8, none in the training and exit runs; M7.3), `#dusk` / `#night` time of day and `#rain` (M7.2; N cycles the time of day, V the rain), a "VR" button when the browser offers WebXR immersive VR (M7.4; the headset in the driver's seat, "VR: lassú tempó" keeps the network and the expert under 30 km/h; the browser test uses `test/helpers/xr-mock.js`), `#nosensors` the car's cameras off, `#syncread` cameras read back synchronously, `#dataset` collect the perception dataset and report it (`#dataset-quick`: 120 views), `#train` the whole training run, as the "Tanítás újra" button: perception, 4,000 demonstrations through the cameras, the driving network, one DAgger round; the result is cached in IndexedDB and the network drives (`#train-quick`: 120 views, 4 epochs, 200 demonstrations, a 20 s DAgger round; combined with another run, as in `#train-drive`, `#train` trains perception only), without a hash the page drives with the cached weights, else the bundled ones (`#nocache` skips the cache, `#expert` starts with the expert at the wheel), `#ai` open the "what the AI sees" panel (also the I key), `#demos` record 4,000 expert demonstrations through the car's cameras and report them (`#demos-quick`: 200; `#train-demos` trains perception first so tracks, light and lead gap are filled), `#drive` record the expert in the empty city, train the driving network in a worker, let it drive 180 simulated s scored against the expert, then keep driving (`#drive-quick`: 200 samples, 6 epochs, 15 s; `#train-drive` trains perception first; `#drive-cars30-people50` with traffic; `#nosafety` turns the safety layer off (M5.5); `#noguardian` turns it off under manual driving (M6.1); `#nosignals` drops the sat-nav's signalled stop lines (M6.2); `#notakeover` turns off the safety driver who steers the network back on the page (M6.9; rescues only, as in a scored drive); `#netunmapped` lets the network's safety layer act on any red head, not only this lane's mapped one (M7.1); `#nolanekeep` turns off the lane-departure nudge (M6.4; Q / E or [ / ] are the indicators); O toggles free driving, every limit off under manual driving (M6.9); a click on the minimap drops a destination pin, a right click clears it (M6.9); once trained, M cycles expert → manual → network; in the console `__app.scoreDrive(180)` scores again from the start and `__app.trainDriving({epochs})` retrains on the same demonstrations), `#dagger` as `#drive` but in traffic (30 cars, 50 pedestrians), followed by one DAgger round: score, let the network drive while the expert labels 2,000 states, retrain on both sets, score again (`#dagger-quick`: 200 + 200 samples, 15 s scores; `#train-dagger` with perception), `#perception` train, then score perception for 120 simulated s and report recall and precision by class and distance (`#perception-quick`: quick training, 15 s; `#perception-stored` scores the stored weights without training), `#dump` with `#dataset` or `#perception` keeps the raw images for `tools/perception-lab.mjs`, `#bench` network and sensor
benchmark, `#fps` 20 s frame-rate run at 1920 × 1080 (`#fps-quick`: 4 s).

Use the dependency versions from `reference/felderito-dron/package.json` to start with.

## Budgets

Measured in Chrome on David's MacBook Pro (M1 Pro) with the `#bench` page: the perception
network does about 3,100 forward passes and 2,700 training samples per second in one worker
(97 ms for 300 windows), the driving network 0.24 ms per step, an RGB-D capture at 256 × 160
about 1 ms (2.0 ms in the city). The city renders at 120 fps at 1080p in 8 draw calls. Targets: first-load learning in 1–3 minutes, 60 fps in the main view, sensors and
perception at 8–10 Hz, inference in Web Workers. Details in `PLAN.md` §4; re-run `#bench` after
changing a network or the layer library.

## Working with GitHub

- Each milestone is an epic: an issue labelled `epic` (#1–#8). Work items are sub-issues of
  their epic. Label `port` marks work that carries drone code over.
- Create a milestone's sub-issues when it starts, from the "Planned sub-issues" list in the epic,
  each with a "Done when" section. The M0 sub-issues show the format.
- The REST calls work everywhere, including cloud sessions where `gh issue ...` may be blocked:

  ```
  gh api repos/David030822/onvezeto-auto/issues -f title="M1.1 ..." -F body=@body.md -f "labels[]=port"
  gh api -X POST repos/David030822/onvezeto-auto/issues/<epic>/sub_issues -F sub_issue_id=<id from the response above>
  ```

- One branch and one pull request per sub-issue, with `Closes #n` in the description. David
  closes an epic when its exit criteria are met with numbers.
- The project board belongs to David's account. Issues reach it through the board's auto-add
  workflow; do not try to edit the board from a session.

## Done means

- The issue's "Done when" list holds, with tests that show it
- `npm test` and `npm run test:browser` pass
- Numbers are in the pull request where rule 2 applies
- "Where things stand" above is updated when a milestone closes

## Context outside this repository

On David's Mac the repository sits at `~/sapi/masod_ev/virtualis_valosag/onvezeto-auto`. The
parent folder has its own `CLAUDE.md` for the course (topic map of the lecture decks, lab code)
which still describes the drone in `../project/` as the current direction. For work in this
repository, this file takes precedence.
