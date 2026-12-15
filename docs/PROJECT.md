# Önvezető autó — project documentation

A short account of what was built and how. For the detailed plan, budgets and every measured
number, see [PLAN.md](../PLAN.md); for how to work in the repository, [CLAUDE.md](../CLAUDE.md).

*Written 2026-12-14 and 15, during M7. The M5 and M6 exit numbers were measured on the demo Mac
overnight (PLAN.md §5).*

## 1. The product

A car drives itself through a city generated from a seed, in the browser. Everything that sees
and drives is our own code: two small neural networks written by hand in plain JavaScript and
trained in the browser, plus a geometric safety layer under them. There is no ML library and no
pretrained model from elsewhere. The only runtime dependency is `three`.

The page opens by double-click (`dist/index.html`, no server) and starts driving at once from
weights compiled into the bundle. The "Tanítás újra" button (or `#train`) runs the whole training
live, from an empty network to a car that drives, and keeps the result in IndexedDB.

What a visitor can do:

| Key / action | What it does |
|-------------------------|---------------------------------------------------------------------------|
| M | Cycle the driver: expert program → manual → neural network |
| C | Chase or cockpit view; mouse drag orbits, F / L / R quick views |
| I | "Amit a mesterséges intelligencia lát": the cameras, the depth image, detections and the top-down grid |
| Arrows / WASD, gamepad | Manual driving, with the guardian braking for obstacles and red lights |
| Q / E or [ / ] | Indicators (the lane-departure nudge stays out while one is on) |
| O | Free driving: every guard off under manual driving |
| Click on the minimap | Drop a destination; the route is planned there and the car stops on it |
| `#w123` | Another city |

The UI is Hungarian; code, comments and docs are English.

### The one rule

The simulator knows everything: the lane graph, every car and pedestrian, every light's colour.
That ground truth may be used by the simulator itself, by the expert driver, for training labels
and for scoring. **Never** by perception, the driving network or the safety layer while driving.
Navigation may know the street map, like a sat-nav, and passes on only the next turn, the posted
limit, and for a signalled junction ahead the distance to its stop line and where its signal posts
stand, never the light's colour. The rule is enforced by module boundaries: `perception/`,
`driving/` and `safety/` may import only `nn/`, `sensors/`, `noise.js` and each other, and
`test/boundary.test.js` checks it.

## 2. Architecture

A modular chain, the shape camera-based driving stacks used before end-to-end networks: perception
into a top-down view, then a planner. Here the planner is learned too. Small networks can learn
this shape in minutes, and every stage can be shown on screen and measured.

```
 RGB-D cameras ──► perception CNN ──► tracker ──► top-down grid ──► driving network ──► safety layer ──► car
 (wide, lights,     (6 classes per     (velocity,   (32 × 32 cells,   (steer, target      (path sweep,      (bicycle model,
  rear; 10 Hz)       16×16 window)      confirm×3)   4 channels)       speed)              time to collision) PID speed)
                                                          ▲
                                   sat-nav: next turn, posted limit, signalled stop line
```

Perception and driving inference run in Web Workers so the 3D view stays at 60 fps or more.

### 2.1 World (`src/world/`, `src/sim/`)

- **City.** Street grid with varying block sizes, avenues and a ring road; sidewalks with kerbs,
  lane markings, stop lines, zebras. Building heights and districts come from Perlin noise (fBm),
  parks and street trees from the drone's fractal tree generator. About 45 junctions, 15–17 with
  lights, 230–250 buildings. Seeded with `mulberry32`, so `#w2026` is always the same city.
- **Lane graph.** Centre-lines and their connections through junctions; a test checks on several
  seeds that every lane reaches every other.
- **Traffic.** Lights with fixed cycles and an all-red phase; 30 cars following the Intelligent
  Driver Model with junction slots; 60 parked cars; 50 pedestrians built from rigid parts in a
  joint hierarchy, walking with a forward-kinematics cycle and crossing on green.
- **The car.** An original low-poly electric SUV (own design), a kinematic bicycle model and a PID
  controller that turns a target speed into throttle and brake. Brake, reversing and indicator
  lamps.
- **Expert driver.** Pure pursuit on the planned route with a curvature speed profile, obeying
  lights, following, yielding. It reads ground truth, so it is used only to make training labels
  and as a reference.
- **Rendering.** Everything instanced, one shared vertex-colour material: 8 draw calls for the
  city (24 with traffic), 120 fps at 1080p on the demo Mac (the display's limit).

### 2.2 Sensors (`src/sensors/`)

RGB-D cameras ported from the drone: a colour render plus a depth pass packed into three 8-bit
channels, read back asynchronously so the main thread is not blocked. A wide forward camera
(256 × 160), a narrow one tilted up for traffic lights (192 × 120), and a rear camera used while
reversing. Each frame carries the pose it was taken from. Depth stands in for depth estimation,
which is out of scope.

### 2.3 Perception network (`src/perception/`)

| Item | Perception network |
|------------------|----------------------------------------------------------------------------------|
| Input | 16 × 16 window, RGB + depth relative to the window (4 channels) |
| Layers | conv 3×3, 12 filters → max-pool → conv 3×3, 24 filters → max-pool → dense |
| Output | softmax over 6 classes: background, car, pedestrian, light red, light yellow, light green |
| Loss / optimiser | cross-entropy, SGD with momentum |
| Speed | about 3,100 windows/s in one worker on the Mac |

- **Dataset, self-labelled.** About 1,200 views are rendered with the simulator labelling every
  window (views aimed evenly at each class; rare classes get shifted extra windows and flipped
  copies). A second round mines hard negatives: background windows the first network gets wrong.
  About 25,000 patches; validation split by view, not by patch. Validation accuracy 91.6%.
- **Detection.** Sliding windows over each camera frame, non-maximum suppression, and each hit is
  placed in the world from the depth image. A detection must lie in its class's height band
  (signal heads 2.9–5.5 m up, cars and people on the road).
- **Tracker.** Associates detections by class and distance, confirms an object after three hits
  (as the drone did), and estimates its velocity.
- **Top-down grid.** Every depth pixel is projected back into the world and into an ego-centred
  grid of 32 × 32 cells of 1 m (28 m ahead, 4 m behind) with four channels: paint (lane lines),
  height (kerbs, cars, walls), tracked objects, and whether the ground was seen at all.

### 2.4 Driving network (`src/driving/`)

| Item | Driving network |
|------------------|----------------------------------------------------------------------------------|
| Input | the grid, 32 × 32 × 4, plus 12 numbers: speed, posted limit, next turn (one-hot) and its distance, nearest light state (one-hot) and distance, gap to and speed of the car ahead |
| Layers | conv 8 filters stride 2 → conv 16 filters stride 2 → concat the 12 numbers → dense 32 → dense 2 |
| Output | steering (−1…1 of full lock) and target speed (m/s ÷ 20) |
| Loss | Huber, δ = 0.5, so rare wild labels cannot dominate |
| Speed | 0.24 ms per step on the Mac |

Training is imitation learning in two stages:

1. **Behaviour cloning.** The expert drives while the car records what its own cameras give
   (grid and numbers) and what the expert did. It is pushed off its line at random so recovering
   is in the data. 4,000 demonstrations.
2. **DAgger.** The network drives; the expert only labels what it would have done in each state
   the network reached (2,000 states); retrain on both sets. On three seeds in traffic this cut
   rescues (the car put back on the route) from 54 to 23 and collisions from 13 to 4, and on one
   seed taught the network to pull away from standing at all.

### 2.5 Safety layer and guardian (`src/safety/`)

Geometry, not learned. It counts depth points 0.3–1.9 m above the road, sweeps a band slightly
wider than the car along the wheels' arc, moves tracked cars and pedestrians ahead by their
velocity, and caps the target speed so the car can stop 2 m short at 3 m/s²; it brakes as hard
as needed above the cap and fully past 5 m/s². At a signalled junction from the map it lets the
car cross only after perception has seen this lane's head green.

The same layer runs under a person's driving (the **guardian**, M6): it cuts the throttle and
brakes for obstacles, red lights and stopped cars, nudges the steering back at a lane departure
(lane edges fitted from the camera's paint and kerb points), and guards reversing with the rear
camera. Its interventions are logged on the HUD ("Lassítok: autó előttünk", "Vészfékezés"). A
shadow mode compares the network's answer with the person's driving.

### 2.6 Layer library (`src/nn/`)

Generalised from the drone's `TinyCNN`: `Conv`, `MaxPool`, `Dense`, `Concat`, softmax
cross-entropy and Huber losses, SGD with momentum, in HWC layout over `Float32Array`s allocated
once. The backward pass visits only pool winners with positive activation, which is where the
training speed comes from. Checked against numerical gradients, and it reproduces `TinyCNN`'s
outputs from the same weights. Training runs in a worker created from a Blob URL so the build
still works from `file://`.

### 2.7 Weights (`src/train/`, `src/weights/`)

`npm run pretrain` runs the page's full training headless and writes `src/weights/bundled.js`,
which is compiled into the bundle (210 KB for both networks). A retrain in the page is stored in
IndexedDB under a versioned key; a set with another version or shape is ignored and the bundled
weights are used.

## 3. The code

### 3.1 Stack

| Part | Choice | Why |
|---------------|----------------------------------------|---------------------------------------------|
| Language | Plain JavaScript ES modules, no TypeScript, no framework | Runs in the browser, in Web Workers and in Node unchanged |
| 3D | `three` (the only runtime dependency) | Rendering, cameras, instanced meshes |
| Neural networks | Our own layer library in `src/nn/` | No ML library and no outside weights, by rule |
| Build | `esbuild`, one bundle `dist/app.js` plus `dist/index.html` | Opens by double-click from `file://`; workers are inlined as source strings |
| Tests | `node:test` for unit tests, Playwright with headless Chromium for the page | The same code paths as the page, run headless |
| Randomness | `mulberry32`, seeded everywhere | Every city, dataset and training run is reproducible |

About 11,700 lines of JavaScript in `src/` and 43 test files.

### 3.2 Folder structure

| Folder | Lines | What is in it | Side of the rule |
|------------------|--------:|-------------------------------------------------|------------------------|
| `src/main.js` | 1,970 | Page start-up, phase state machine (`load`, `train`, `run`), the frame loop, wiring of every part | Both: it hands the AI only what the rule allows |
| `src/nn/` | 490 | `Network`, layers (`Conv`, `MaxPool`, `Dense`, `Concat`), losses (softmax cross-entropy, Huber), SGD with momentum, save and load | AI |
| `src/sensors/` | 490 | RGB-D camera, the rig that captures one camera per frame with asynchronous read-back, back-projection of pixels | AI |
| `src/perception/` | 690 | Perception network, windows and patches, detection, tracker, top-down grid, the worker and its runner | AI |
| `src/driving/` | 350 | Driving network, its input vector, the worker and its runner, shadow mode | AI |
| `src/safety/` | 780 | Safety layer (path sweep, speed cap, braking), lane-departure nudge | AI |
| `src/world/` | 1,650 | City generator, roads, lane graph, markings, buildings, parks, signs | Simulator (ground truth) |
| `src/sim/` | 2,770 | Car physics, car and pedestrian meshes, traffic (IDM), pedestrians, lights, route planner, expert driver, collisions, fast-forward harness, bad-driver scenes | Simulator (ground truth) |
| `src/truth/` | 300 | Which objects a camera sees, window labels, scoring | Simulator (ground truth) |
| `src/train/` | 670 | Dataset collection, demonstrations, training loops, weight cache in IndexedDB | The one place both sides meet |
| `src/weights/` | (data) | `bundled.js`, the weights from `npm run pretrain` | Data |
| `src/ui/` | 1,010 | HUD, minimap, "what the AI sees" panel, cameras, keyboard and gamepad, guardian log, rear view | UI |
| `test/` | 43 files | Unit tests per module, the import-boundary test, the headless browser test | |
| `tools/` | | `pretrain`, `drive-eval`, `bad-driver`, perception lab | Headless runs of the page |

### 3.3 One frame of the page

`loop()` in `src/main.js` runs once per display frame:

1. The car moves one step: whoever drives (expert, person or network) gives steering and a
   target speed or pedals, the safety layer may cap them, and the bicycle model integrates.
2. Traffic, pedestrians and lights advance; the main view is rendered.
3. The sensor rig renders one of the car's cameras (each camera in turn, 10 Hz each) and collects
   the image read back from the previous frame.
4. A new camera image goes to that camera's perception worker. Detections come back a frame or
   two later and feed the tracker.
5. A new wide image is also painted into the top-down grid, with the confirmed tracks on it.
   The safety layer reads the same grid and tracks.
6. The grid plus the 12 numbers from `driving/inputs.js` go to the driving worker. Its answer
   (steering, target speed) is what the car follows until the next one arrives.
7. The HUD boxes, the AI panel and the minimap are drawn.

Nothing in this loop allocates memory: vectors and typed arrays are created once and reused.

### 3.4 How the neural networks plug in

- **One library, two networks.** A network is a spec: input shape, a list of layers and a
  head. `perception/net.js` and `driving/net.js` each hold one spec and nothing else:

  ```
  { input: [32, 32, 4], extras: 12,
    layers: [
      { type: 'conv', filters: 8, stride: 2 },
      { type: 'conv', filters: 16, stride: 2 },
      { type: 'concat' },
      { type: 'dense', units: 32 },
      { type: 'dense', units: 2 } ],
    head: { type: 'huber', delta: 0.5 } }
  ```

  `Network` builds the layers, runs `forward`, `backward` and the SGD step, and saves the
  weights as rounded numbers with their shapes so a stale set is rejected.
- **Workers.** `build.mjs` bundles `perception/worker.js` and `driving/worker.js` on their own
  and inlines them as strings; the page starts them from a Blob URL, the only way that works from
  `file://`. A runner class (`PerceptionRunner`, `DrivingRunner`) owns each worker. Buffers are
  transferred, not copied, and a frame that arrives while the worker is busy is skipped rather
  than queued, so an answer is never more than one frame old.
- **Inputs arrive as arguments.** The networks never import the simulator. `main.js` passes them
  the camera frames, the car's own speed and pose, and from the sat-nav the next turn, the posted
  limit and the next signalled stop line. `test/boundary.test.js` fails the build if
  `perception/`, `driving/` or `safety/` import anything else.
- **Training path.** `train/perception.js` renders views and asks `truth/` for labels;
  `train/demos.js` records the expert through the car's own cameras; `train/driving.js` trains
  and runs the DAgger round. Training runs in the same workers. `train/cache.js` stores the result
  in IndexedDB; `tools/pretrain.mjs` runs the whole thing headless and writes
  `src/weights/bundled.js`.

### 3.5 Build, tests and tools

- `npm run build` writes `dist/index.html` and `dist/app.js` (about 1 MB with the weights).
  `npm run dev` rebuilds on save and serves the page.
- `npm test` runs the Node unit tests: gradient checks of every layer, the library against the
  drone's `TinyCNN`, city seeds and lane reachability, traffic soak, tracker, safety stops,
  weight cache, and the import boundary.
- `npm run test:browser` opens the built page in headless Chromium and drives it through its hash
  options (`#train-quick`, `#drive-quick`, `#perception-quick`, …), checking `window.__app`.
- `npm run sim` runs the whole city in Node at about 230× real time; `tools/` holds the headless
  exit runs (`drive-eval`, `bad-driver`) and `pretrain`.
- GitHub Actions run the unit tests and the browser test on each pull request, and a Pages
  workflow publishes the built page.

## 4. Development process

### 4.1 How the work was organised

- **Plan first.** `PLAN.md` was written before any code: goal, architecture, budgets, eight
  milestones each with an exit criterion that is a number from a test run, risks, open questions.
  The open questions were decided with David and recorded with dates (§9).
- **Port, don't rewrite.** The drone prototype (`reference/felderito-dron/`, read-only) supplied
  the noise functions, the RGB-D camera, the CNN, the dataset method, detection, the landmark map
  and the build. `CLAUDE.md` maps each piece to its new home, and lists what the drone had already
  solved (read-back orientation, depth packing, colour space, `file://`).
- **Issues and pull requests.** Each milestone is an epic issue (#1–#8); its work items are
  sub-issues with a "Done when" list. One branch and one pull request per work item, often
  stacked, each reporting measured numbers (rule: "measured numbers only").
- **Tests.** Node unit tests for every module (43 test files: gradient checks, city seeds, lane
  reachability, traffic soak, tracker, safety stops, …), a headless Chromium test of the page,
  the import-boundary test, and a fast-forward harness (`npm run sim`) that runs the whole city
  at about 230× real time.
- **AI-assisted.** The code was written with Claude Code sessions working from the plan and the
  issues; design decisions, test rounds on the demo Mac and merges were David's.

### 4.2 Timeline

| Milestone | Dates | What it delivered | Exit result |
|----------------|----------|----------------------------------------|----------------------------------|
| Planning | Dec 7–9 | `PLAN.md`, Node baseline of the drone CNN, open questions decided | — |
| M0 Skeleton | Dec 9–11 | Build, dev server, noise, layer library, RGB-D camera, tests, `#bench` | Gradient checks pass; Mac benchmark recorded |
| M1 City | Dec 11 | Street grid, lane graph, markings, buildings, parks, minimap | 5 seeds, all lanes reachable; 120 fps, 8 draw calls |
| M2 Car and expert | Dec 11–12 | SUV model, bicycle physics, cameras, route planner, expert, harness | Worst lateral error 0.226 m over 10 min (limit 0.6 m) |
| M3 Traffic | Dec 12 | Lights, IDM cars, parked cars, pedestrians, collisions | 30 min on 6 seeds: 0 collisions, 0 red runs, no gridlock |
| M4 Perception | Dec 12–13 | Camera rig, dataset, detector, tracker, grid, AI panel | Cars 89.3%, pedestrians 93.5% tracked within 30 m (target 85%); lights 62% (target 95%, not met) |
| M5 Learned driving | Dec 13–14 | Demonstrations, driving network, DAgger, safety layer, weight cache, pretrain | Layer on / off, 3 seeds × 20 min: 1 / 28 collisions, 11 / 45 red runs; target 0 / 0 **not met** |
| M6 Manual + guardian | Dec 14 | Guardian, signalled junctions, HUD log, lane nudge, shadow mode, gamepad, rear camera, lamps, free driving, destinations | Red light 0/50 and stopped car 0/50 collisions; crossing pedestrian 20/50; **2 of 3 scenes met** |
| M7 Polish | Dec 14–15 | Red-light stalls fixed, cyclists, dusk / night / rain, WebXR cockpit, GitHub Pages demo | Default page ~265 s: rescues 17 → 3; cyclists 30 min × 6 seeds, 0 collisions |

### 4.3 Problems worth remembering

- **Depth made the detector.** Colour-only windows recalled 55% of cars on tracks; adding depth
  relative to the window as a fourth channel lifted it to 85%, more cars per view to 87%.
- **Traffic lights are small.** A head at 20–30 m is a few pixels even in the narrow camera.
  Light state stayed at 62% within 30 m. Instead of trusting it, the sat-nav marks signalled
  junctions (where, not what colour) and the guardian waits for a green it has seen.
- **Imitation alone does not pull away.** In traffic the expert stands a lot, and a network that
  learns "standing predicts standing" never starts; DAgger's own states fixed it.
- **A one-step depth bug.** Packed depth decoded with `fract()` could put pixels 1.57 m too near,
  which made the safety layer brake for nothing; decoding each digit with `floor()` fixed it.
- **False boxes.** Red lights on speed-limit signs and pedestrians in tree crowns were removed by
  requiring each detection's 3D point to lie in its class's height band (false red heads within
  15 m: 210 → 31).
- **The car "jumping back".** Those were rescues; a safety driver now steers the network back
  from 1 m off instead.
- **Stuck at red lights for no reason.** The network's safety layer still trusted any red head it
  tracked, including misreads, and held for 40 s. Reading lights only at the map's signalled lines
  fixed it (M7.1).

## 5. Results

| Measure | Value | Source |
|------------------------------|---------------------------------------------|-------------------------|
| Expert in full traffic, 30 min × 6 seeds | 0 collisions, 0 red runs | M3, `npm run sim` |
| Perception, tracked within 30 m | cars 89.3%, pedestrians 93.5%, light state 61.6% | M4, `#perception` |
| DAgger, 3 seeds × 180 s in traffic | rescues 54 → 23, collisions 13 → 4 | M5.4, `#dagger` |
| Network driving in traffic, 3 seeds × 20 min, layer on / off | 6.4 / 21.7 km, 1 / 28 collisions, 11 / 45 red runs, lateral error 0.03–0.16 / 0.23–0.26 m | M5 exit, `npm run drive-eval`, Mac |
| Bad-driver scenes, guardian on, 50 runs each | red light 0, stopped car 0, crossing pedestrian 20 collisions | M6 exit, `npm run bad-driver`, Mac |
| Cyclists, 30 min × 6 seeds | 0 expert collisions, 0 with bicycles | M7.3, `npm run sim -- bikes` |
| Whole training run | 57 min in the cloud container (software GPU); not yet run on the Mac | `npm run pretrain` |

What the exit numbers say:

- **The safety layer works, at a price.** With it on, collisions fall from 28 to 1 and red runs
  from 45 to 11, but the car covers less than a third of the distance: it stands too much (482
  rescues, 447 of them for stalls; two thirds of its 242 interventions were for red heads). That
  run used the code from before the M7.1 fix for stalls at reds, which cut stall rescues from 15
  to 1 in a shorter test on the page. Collisions are counted as distinct incidents (contacts with
  the same agent under 1.5 s apart merged).
- **The guardian stops for lights and cars, not yet reliably for a pedestrian stepping out.** In
  the 20 pedestrian collisions it was already braking fully, but too late (12–47 km/h at contact):
  a person entering the lane close ahead is seen later than a stopped car.

## 6. Running it

```
npm install
npm run build          # dist/index.html, opens by double-click
npm run dev            # watch and serve on http://localhost:8000
npm test               # Node unit tests
npm run test:browser   # headless Chromium
npm run sim            # whole city fast-forwarded (M3 exit)
npm run pretrain       # full training, writes bundled weights
npm run drive-eval     # the M5 exit run
npm run bad-driver     # the M6 exit run
```

`CLAUDE.md` lists every hash option.

## 7. Limits and next steps

- Depth comes from the simulator, not estimated from pixels.
- Traffic-light reading within 30 m is the weak point; the map-assisted guardian covers it.
- The networks are deliberately tiny; a pixels-to-steering network is a later experiment.
- M7 shipped (PRs #130–#134):
  - **Stuck at reds fixed.** The network's safety layer reads lights only through the sat-nav's
    signalled lines (this lane's head), the red hold dropped from 40 to 20 s, and the safety driver
    also steers back from standing. About 265 simulated s on the default page: red holds 2 → 0,
    rescues 17 → 3, stall rescues 15 → 1.
  - **Cyclists.** 8 bicycles (`#bikes8`), legs as two links solved with the law of cosines and
    forward kinematics. `npm run sim -- bikes`, 30 min on six seeds: 0 expert collisions, 0 with
    bicycles. There is no cyclist class in the detector; the guardian stops for a bicycle 30 m
    ahead from the depth grid.
  - **Dusk, night and rain** (`#dusk`, `#night`, `#rain`, N and V keys). With the day-trained
    weights, track recall within 30 m (cars / pedestrians / light state), seed 2026, 120 s: day
    83.9 / 61.1 / 81.1%, dusk 58.6 / 57.7 / 73.9%, night 71.8 / 23.9 / 80.2%, rain
    89.1 / 51.5 / 81.1%. Dusk light reads as red heads; retraining on mixed conditions is left for
    later.
  - **WebXR cockpit.** A VR button where `immersive-vr` is offered; a rest frame (the cockpit), a
    vignette from acceleration and yaw rate, a level horizon and a 30 km/h comfort cap against
    simulator sickness. Tested with an emulated headset only, not yet on a real one.
  - **Hosted demo.** A GitHub Pages workflow; https://david030822.github.io/onvezeto-auto/ once
    Pages is turned on.

## 8. Course links

Perlin noise and fBm (districts, building heights), fractal trees (parks and street trees), the
car simulator as a type of VR (bicycle-model car, cockpit view), forward kinematics and joint
hierarchies (pedestrians, wheels, steering), coordinate transforms (camera → world → car for the
top-down grid). See `PLAN.md` §8.
