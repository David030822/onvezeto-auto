# Önvezető autó — plan

Draft of 2026-12-07, for discussion. Nothing here is built yet. Numbers marked *measured* come
from a run; everything else is an estimate or a target.

## 1. Goal

A browser simulator in which a car drives itself around a procedurally generated city with
traffic lights, other cars and pedestrians. The driving is done by neural networks that we write
by hand (no ML library, no pretrained model) and train with our own code in the browser. The
page ships with weights from that same training code, so the car drives at once; one button (or
`#train`) runs the whole training live while the page shows its progress. Later a person can
take the wheel and the same system keeps them from crashing.

## 2. Starting point: the drone prototype

"Felderítő drón" is about 1,400 lines. What it gives us:

| Piece | Where | Reuse |
|---|---|---|
| Seeded random numbers, Perlin noise, fBm | `noise.js` | as is: districts, building heights, parks |
| RGB-D camera: colour + depth render, read-back, back-projection | `detector.js` | as is, several instances on the car |
| Hand-written CNN with backpropagation, SGD + momentum | `detector.js` | generalised into a small layer library |
| Self-labelled training views, hard-negative mining | `main.js` | same method, new classes |
| Sliding-window detection, non-maximum suppression, depth-based localisation | `detector.js` | same method |
| Landmark map, precision/recall scoring | `detector.js` | becomes tracking of moving objects and a driving score |
| Fractal trees | `world.js` | street trees and parks |
| esbuild bundle, Playwright headless test | `build.mjs`, `test.mjs` | same toolchain |

New work: road network and lane graph, vehicle physics, traffic simulation, a network that
outputs driving commands (regression instead of classification), an expert driver to learn
from, a safety layer, manual control.

## 3. Architecture

Reference point: production camera-based driving stacks, Tesla's FSD being the best known.
Until 2024 that system was a perception network producing a top-down view, followed by planning
code; since v12 it is a single network from camera frames to controls. We follow the older,
modular shape with a learned planner, because small networks can learn it in minutes and every
stage can be shown on screen and measured. A pixels-to-steering network is a later experiment.
(Survey: Nebot and Berrio Perez, "The Era of End-to-End Autonomy", arXiv:2603.16050, 2026.)

### While driving

1. **Cameras.** A wide forward RGB-D camera (colour + depth, about 256 × 160) and a narrow
   forward camera for traffic lights, at roughly 8–10 frames per second. Side and rear cameras
   come with manual mode.
2. **Perception network** (CNN, ours). Classifies image windows as background, car, pedestrian,
   light red, light yellow or light green. Depth gives each detection a position; a simple
   tracker turns repeated detections into moving objects with a velocity.
3. **Top-down grid.** The depth points are projected onto an ego-centred grid of
   32 × 32 cells of 1 m, 28 m ahead and 4 m behind: road paint, height (kerbs, walls,
   vehicles), the tracked objects, and whether the ground was seen at all (layout in
   `src/perception/grid.js`). This is the drone's map painting, centred on the car.
4. **Driving network** (ours). Input: the grid plus speed, the next turn from navigation
   (left / straight / right, kept until the car is through that junction) and the posted limit,
   light state and the gap to the vehicle ahead. Output: steering
   angle and target speed.
5. **Safety layer.** Sweeps the path the car is about to take through the grid and the tracked
   objects, computes time to collision, and caps the speed or brakes hard. Geometry, not learned.
6. **Car.** Kinematic bicycle model; a PID controller turns target speed into throttle and brake.

Inference runs in a Web Worker so the 3D view stays smooth.

### While the page loads (learning)

1. Generate the city from the seed.
2. Render a few hundred random views; the simulator labels the windows itself. Train the
   perception network (two rounds, the second on hard negatives), as in the drone.
3. An **expert driver** that can read the lane graph, the light states and the positions of all
   agents drives in fast-forward. It is pushed off its line at random so that recovering is part
   of the data. Record (grid, speed, turn, light, gap) → (steering, target speed).
4. Train the driving network on those pairs. Then let the network drive while the expert only
   labels what it would have done, and train again (DAgger).
5. Store the weights (IndexedDB). Later visits start instantly; a button retrains.

This sequence runs when the user asks for it (a "Tanítás újra" button, or `#train` in the URL).
By default the page starts from bundled weights (decided 2026-12-09, §9): `npm run pretrain`
runs the same code headless and writes a weights file that is compiled into the bundle, so
`file://` still works. The bundled weights come from our own training code, so no outside model
is involved.

### What may use ground truth

| Allowed | Not allowed |
|---|---|
| The simulator, other cars and pedestrians | Perception |
| The expert driver (it only produces training labels) | The driving network at run time |
| Training labels for both networks | The safety layer |
| Scoring and tests | |

Navigation is allowed to know the street map, like a sat-nav: it only supplies the next turn and
the posted speed limit where the car is (the limit decided by David on 2026-12-13, in M5.3: nothing
the cameras give says 30 or 50, and the HUD already shows the limit from the map).
Lane position, lights and other road users must come from the cameras.

## 4. Budgets

### Measured baseline

*Measured* on 2026-12-07 on David's Mac (arm64, Node 22 inside the Claude desktop VM, one
thread, random inputs), running the drone's `TinyCNN` unchanged:

- forward: 5,000 patches per second (0.2 ms each), so the 163 windows of one frame take 33 ms
- training: about 4,500 samples per second (forward + backward + update)

### Browser measurement (M0, #14)

*Measured* on 2026-12-11 on David's MacBook Pro (Apple M1 Pro, 8 cores, desktop Chrome 158,
Metal), with the page's `#bench` mode (`src/bench/`). Median of three rounds after a warm-up,
random inputs. Forward passes and training samples per second:

| Network | Main thread fwd | Main thread train | Worker fwd | Worker train |
|---|---:|---:|---:|---:|
| Drone `TinyCNN` (16×16 RGB, 8/16 filters, 4 classes) | 5,269 | 4,906 | 5,379 | 4,989 |
| Perception (16×16 RGB, 12/24 filters, 6 classes) | 3,009 | 2,654 | 3,089 | 2,713 |
| Driving (32×32×4 grid, conv 8/2, conv 16/2, dense 32, 2 outputs) | 4,174 | 2,784 | 4,151 | 2,843 |

- The browser matches Node on the same machine (TinyCNN 5,379 vs 5,000 forward, 4,989 vs 4,500
  training), and a worker runs as fast as the main thread.
- Four workers in parallel on the perception network: 11,978 forward/s and 10,584 training
  samples/s in total, 3.9× one worker.
- RGB-D capture at 256 × 160 (colour pass, depth pass, both read back): 1.0 ms median on the
  placeholder scene, 1.1 ms (p90 1.2 ms) with 1,990 instanced blocks added (5 draw calls, 23,894
  triangles) as a stand-in for the city.

For comparison, the cloud container (4 cores, SwiftShader software GPU) measured 1,750 / 1,519
for the perception network in a worker and 8.8 ms per capture under load: about 0.6× the Mac.

### City frame rate (M1, #29)

*Measured* on 2026-12-11 on the same MacBook Pro (Apple M1 Pro, Chrome 158, Metal) with the
page's `#fps` mode (`src/bench/fps.js`): seed 2026, rendered at 1920 × 1080, 20 s on a fixed path
(70% at eye height along a central street, 30% circling above the city at 180 m).

| Part | Frames | Median fps | 5th-percentile fps | Worst frame |
|---|---:|---:|---:|---:|
| Street level | 1,679 | 120.5 | 107.5 | 10.5 ms |
| From above | 721 | 120.5 | 107.5 | 9.5 ms |
| All | 2,400 | 120.5 | 107.5 | 10.5 ms |

- The page ran at the display's 120 Hz refresh limit throughout (median frame 8.3 ms, 95th
  percentile 9.3 ms), so the real headroom is larger than the table shows. Target: 60 fps.
- **8 draw calls** (roads, paint, buildings, 4 tree variants, lamps) and 363,236 triangles, most of
  them the drone's fractal trees. Target: under 300 draw calls.
- RGB-D capture at 256 × 160 at street level in the city: **2.0 ms** median, 3.4 ms at the 95th
  percentile, up from 1.1 ms on the placeholder scene. At 8–10 Hz this is about 2% of a frame
  budget per camera, so the trees stay as they are.

### Sensor rig (M4.1, #70)

*Measured* on 2026-12-12 in the cloud container (Chromium with SwiftShader, a software GPU, so
only the ratios mean something; the Mac numbers follow with the M4 exit run). Seed 2026, the
car driving in full traffic, medians over 15 s:

| Camera | Size | Field of view | Main-thread cost, synchronous read-back | Asynchronous: render call | Asynchronous: collect and decode |
|---|---|---|---:|---:|---:|
| Wide | 256 × 160 | 60° vertical, 86° across | 164 ms | 0.7 ms | 1.5 ms |
| Narrow (lights) | 192 × 120 | 24° across, tilted up 5° | 168 ms | 0.8 ms | 1.0 ms |

- The rig captures one camera per frame, in turns, at 10 Hz each, with the car's own body hidden.
  Each image carries the pose it was taken from, since the car moves on during the read-back.
- **Synchronous read-back waits for the GPU** to finish the whole frame, the main view included.
  On the software GPU that is 164 ms; asynchronous read-back (pixel buffer objects and a fence,
  collected a frame later) costs the main thread about 2 ms in all. The latency is one frame.
- Depth against rays cast into the city through a grid of pixels: 77 of 78 within 0.5 m in the
  wide camera (median error 2 mm) and 64 of 65 in the narrow one (6 mm); the misses are pixels
  on the edge of a thin pole.
- The software GPU renders the city at 10 fps without the rig and 6 fps with it; at that rate the
  rig manages 3.5 Hz per camera. On the Mac, M1 measured a synchronous capture at 2.0 ms, so the
  two extra passes are expected to cost little there.
- **Rear camera (M6.7, #110)**: 160 × 100, 110° across, above the tailgate, in the rig's turns only
  while the selector is in R (three cameras then share the 10 Hz-each schedule). Render and
  read-back: 0.8 ms on the software GPU (browser test, 2026-12-14); its obstacle grid 0.2 ms.
  Frame rate while reversing on the Mac: to be measured.

### Perception dataset (M4.3, #72)

*Measured* on 2026-12-12 in the cloud container (SwiftShader), `#dataset`, seed 2026: 1,200
views give **15,246 labelled patches** in 100 s (83 ms per view, nearly all of it the software
GPU). Training and validation patches per class:

| | Background | Car | Pedestrian | Light red | Light yellow | Light green |
|---|---:|---:|---:|---:|---:|---:|
| Training (1,000 views) | 6,000 | 1,060 | 3,252 | 896 | 734 | 718 |
| Validation (200 views) | 1,200 | 188 | 702 | 174 | 166 | 156 |

- Views are aimed evenly: 15% at a car, 17% at a pedestrian, 18% at each light state, 14%
  anywhere. A light view sets the signals to the wanted state and stands on the head's own lane,
  4–60 m before the stop line, with the narrow camera from 13 m out.
- About half of the light views actually see their head: street trees hide the rest, as they
  would hide them from the car. Pedestrians and lights get two extra windows per object, shifted
  off the grid by up to half a stride, so the rare classes reach 700 or more patches.
- The second round (hard negatives) comes with training in #73. The same seed gives the same
  data: hash `fa258bbb` for the full run, checked twice in the browser test on the quick run.

### Perception training and inference (M4.4, #73)

*Measured* on 2026-12-12 in the cloud container (SwiftShader, 4 cores), `#train`, seed 2026:
1,200 views and 12 epochs in **180 s** from the first view to driving with perception on.

| Step | Time | Notes |
|---|---:|---|
| Collect 660 views | 48 s | software GPU; the Mac renders far faster |
| Round 1: 6,884 patches × 6 epochs, in a worker | 24 s | 1,712 samples/s |
| Collect 540 views with hard negatives | 55 s | 60 background windows per view tried on the round-1 network |
| Round 2: 14,505 patches × 6 epochs, in a worker | 50 s | 1,758 samples/s |
| Detection per frame, one worker per camera | 139 ms (wide, 287 windows), 156 ms (narrow, 308) | about 2,000 windows/s per worker |

- The page kept drawing at **58 frames per second** while the worker trained.
- Validation (200 views, split by view) after round 2: 86.2% of patches right. Recall: background
  90.6%, car 73.8%, pedestrian 86.2%, light red 64.5%, light yellow 88.5%, light green 85.1%.
  Precision: 90.5, 66.1, 79.2, 84.9, 87.9 and 99.5%. Red lights are most often taken for
  background (50 of 200), cars and pedestrians for each other. These are per-patch numbers; the
  exit criteria are per object within 30 m, measured in #77.
- **Decided:** one worker per camera. Each camera sends a frame every 100 ms and a worker needs
  about 100 ms on the Mac (140–160 ms here); a busy worker skips the frame instead of queueing it.

### Top-down grid (M4.6, #75)

*Measured* on 2026-12-12: painting one wide frame (256 × 160, every pixel) into the 32 × 32 grid
takes **0.6 ms** in Node and **3–4 ms** in the container's Chromium (a slower CPU under a
software GPU), once per wide frame (10 Hz). In the city, on a straight lane of seeds 2026, 1 and 3,
the left edge line lands in column 14, the expected one, in 6–8 of 17 rows (it is dashed).

### Perception exit run (M4.8, #77)

*Measured* on 2026-12-12 in the cloud container (SwiftShader), `#perception`, seed 2026: training
(1,200 views, 16 epochs) takes **298 s**, then the expert drives 120 simulated s through the
traffic while both cameras are captured every 0.1 s (1,200 ticks, 2,400 frames) and every
detection and confirmed track is matched one-to-one with what the simulator says is visible.
A match must be the same class within 2.8 m (car), 1.5 m (pedestrian) or 2 m (light), plus 5% of
the distance. Detections are scored per camera frame; tracks per tick, against everything either
camera sees.

| Within 30 m | Detections (per frame) | Tracks (per tick) | Target |
|---|---:|---:|---:|
| Cars recalled | 74.9% | **89.3%** | 85% |
| Pedestrians recalled | 68.9% | **93.5%** | 85% |
| Light state right | 38.4% | 61.6% | 95% |

- **Cars and pedestrians meet the target on tracks**, which is what the grid and the driving
  network use. **Lights do not.** 0–15 m: 72.5% right; 15–30 m: 8.7% per tick and 52% from
  tracks, nearly all misses (the head is not detected), not wrong states; 30–50 m: 90–93%.
  Only 86 head-ticks fall within 30 m in this drive, so a few heads decide the number; in the
  lab breakdown one red head missed from 29 m to 20 m accounts for most of the 15–30 m band.
- Precision is low, the cost of the 0.6 threshold: tracks within 30 m are 16–25% right for cars
  and 6–9% for pedestrians, about two false pedestrian tracks at any time within 30 m. Part of
  it may be objects the truth leaves out (it counts an object only if its centre is visible),
  not yet checked. M5 has to treat boxes as noisy (the safety layer reads depth, not boxes).
- What changed in the tuning, measured offline with `tools/perception-lab.mjs` on the same 1,200
  ticks (cars / pedestrians tracked within 30 m):
  - the first browser run (colour only, 6 background and 8 hard negatives per view, threshold
    0.9) gave 55% / 76% on tracks but 26% / 63% per frame;
  - 12 background, 24 hard negatives (200 probed per view): 54% / 49% at threshold 0.9 and
    77% / 61% at 0.6;
  - plus depth as a fourth input channel, relative to the window (`extractRgbdPatch`): 85% / 69%;
  - plus up to 8 cars per view and 16 epochs: 87% / 70%. The app's single mining round lands
    higher on pedestrians (above), with more false ones; pedestrians then got a 0.85 threshold.
- A pedestrian signal 2.5 m from the car's head, read correctly, was being scored as the car's
  head in the wrong state; heads the car need not read are now left out of the scoring.
- Dataset after the tuning: 25,117 patches (background 16,965, car 1,364, pedestrian 3,934,
  red 968, yellow 832, green 1,054); validation accuracy 91.6%. Detection takes 187 ms per tick
  for both cameras here. Collection 45 s and mining 101 s of the 298 s are software rendering and
  forward passes on the main thread; the Mac should be well inside the 1–3 minute budget, to be
  confirmed there.

### What that buys

Measured rates applied to the planned workloads. Data collection is still a guess until M4.

| Item | Size | Cost (measured rate, Mac) | Plan said |
|---|---|---|---|
| Perception network, 1.9× the drone's multiply-adds | 300 windows per frame | **97 ms per frame** in one worker | ~100 ms |
| Perception training | 20,000 patches × 12 epochs | **88 s** on one thread, **23 s** on 4 workers | 1–2 min, under 1 min on 4 |
| Driving network | 32 × 32 × 4 grid (+ 12 numbers since M5.3) | **0.24 ms** per step (grid only); with the numbers, 0.38 ms in the container's Chrome, Mac not yet re-measured; in the #drive run an answer from the worker, message round trip included, takes 1.1 ms | ~0.4 ms |
| Driving training | 6,000 frames × 15 epochs | **32 s** on one thread (about 9 s on 4 workers, by the same scaling); M5.3 in the container: 4,304 rows (3,200 samples, turns three times) × 15 epochs in 42 s in the worker, 1,540 rows/s | about half a minute |
| RGB-D capture | 256 × 160, two passes | **1.1 ms** per frame under load, **2.0 ms** in the city | not estimated |
| Data collection | 1,200 labelled views (perception), ~4,000 expert frames | perception: **100 s** for 1,200 views on the container's software GPU (83 ms per view), not yet measured on the Mac, where a capture is 2.0 ms instead of about 60; expert demonstrations (M5.2, #91): **77 ms per sample** in the container (wide-camera capture 70 ms, grid 4 ms), so about 5 min for 4,000; the simulation alone records 770 samples/s in Node; Mac not yet measured (about 6 ms per sample expected from its 2 ms capture) | 30–60 s |
| **First load in total** | | **about 1–1.5 minutes** with 4 workers and the 30–60 s guess for collection; since M5.6 the page starts from bundled weights at once, and the whole training run ("Tanítás újra", `#train`, `npm run pretrain`) took **57 min** in the container: perception 316 s, 4,000 demonstrations with perception running 1,286 s (0.32 s each), driving 43 s, DAgger drive 1,698 s (2,000 states), retraining 69 s; Mac not yet measured | 1–3 minutes |

**Sizes confirmed.** The perception candidate (12/24 filters) and the driving candidate stay.
One correction: one worker at 97 ms per frame gives exactly 10 Hz with nothing to spare, so
perception inference should split each frame's windows over two workers (about 50 ms per frame)
or run at 8 Hz. Decided in M4 (#73): one worker per camera, frames skipped while busy.

### World (targets)

- City of about 700 × 700 m (the island was 360 × 360), 6–7 blocks a side, about 40
  intersections of which 15–20 have lights
- About 200 buildings, 30 moving cars, 60 parked cars, 50 pedestrians, street trees and lamps
- Everything instanced and low-poly; target under 300 draw calls and 60 fps on a laptop GPU
  (*measured* in M1: 8 draw calls, 120 fps at 1080p, the display's limit)
- Posted speed limits (decided by David on 2026-12-12, after M3): 30 or 50 km/h in town and 70 on
  the ring road, with signs. In town, stopping from 50 km/h at a comfortable 3 m/s² takes about
  32 m, so lights and obstacles must be recognised at 30–35 m. On the ring road (70 km/h, 2–4
  signalised junctions per seed) it is about 63 m, which is a risk for M4/M5 (§6). Before this
  the whole city had one 40 km/h limit

## 5. Milestones

Each one ends with a number from a headless test run, as in the drone project.

**M0 — Skeleton.** Repo, build, dev server, `npm test`. Layer library (`conv`, `pool`, `dense`,
`relu`, softmax cross-entropy and Huber loss, SGD + momentum) checked against numerical
gradients. Noise, RGB-D camera and CNN carried over. Browser benchmark page.
*Exit:* gradient checks pass; the library reproduces `TinyCNN` outputs from the same weights;
benchmark numbers recorded here.

**M1 — City.** Street grid with varying block sizes and one or two avenues, sidewalks with kerbs,
lane markings, stop lines, zebra crossings, buildings with heights from noise, parks with
fractal trees. Lane graph (centre-lines and connections through intersections). Minimap, free
camera.
*Exit:* five seeds generate without overlaps; every lane can reach every other lane (automated);
frame rate measured.

**M2 — Car and expert.** An original low-poly electric SUV (own design, no real make or badges),
bicycle-model physics, chase and cockpit cameras, route planner on the lane graph, expert driver
(pure pursuit on the lane centre-line with a speed profile for curves).
*Exit:* ten simulated minutes in an empty city with lateral error under 0.6 m throughout.
*Measured* on 2026-12-11 (`npm run sim -- empty`, `test/harness.test.js`, Node 22 in a cloud container):
on seeds 1–5 and 2026, ten simulated minutes each, the worst lateral error (rear axle to route)
is **0.226 m** on every seed, p95 0.15–0.17 m, mean 0.023–0.028 m. Each run covers 5.3–5.4 km
through 44–51 junctions and 7–8 completed trips at a mean 32 km/h, top 39.3 km/h (limit 40).
The harness runs at over 10,000× real time, so data collection in M5 is not bound by the
simulation.

**M3 — Traffic.** Lights with fixed cycles and an all-red phase; other cars using the expert logic
plus car-following (Intelligent Driver Model) and a keep-the-junction-clear rule; parked cars;
pedestrians with a jointed skeleton and a forward-kinematics walk cycle, crossing on green;
collision detection and an event log.
*Exit:* thirty simulated minutes with 30 cars and 50 pedestrians: no gridlock, and the expert
drives with 0 collisions and 0 red-light violations.
*Measured* on 2026-12-12 (`npm run sim`, `test/soak.test.js`, Node 22 in a cloud container):
thirty simulated minutes with 30 cars, 60 parked cars and 50 pedestrians on seeds 1–5 and 2026.
The expert has **0 collisions and 0 red-light runs** and 0 near misses on every seed. It covers
9.8–11.7 km in 12–17 trips with lateral error at most 0.223 m. The other agents also have 0
collisions and 0 red runs. Near misses (time to collision under 1 s) number 4–14 per run, all
between traffic cars. There is **no gridlock**: the longest standstill other than at a red light,
or in the queue behind one, is 15–21 s, against a 60 s threshold. The longest stop at a red is
60 s. Traffic averages 20.4–22.2 km/h. The full city runs at about 220–240× real time. In the
browser it takes 24 draw calls: lights, cars and pedestrians are instanced.

**M4 — Perception.** Camera rig, self-labelled dataset, six-class detector in a worker, tracker,
top-down grid, HUD boxes and a "what the AI sees" panel.
*Exit:* per-class precision and recall table on a fixed seed. Targets: cars and pedestrians within
30 m recalled at least 85% of the time, light state right in at least 95% of frames within 30 m.

**M5 — Learned driving and safety layer.** Expert demonstrations with perturbations, driving
network, DAgger round, safety layer, training screen, weight cache, `npm run pretrain`.
*Exit:* three seeds × twenty simulated minutes. Reported with the safety layer on and off:
collisions, red-light violations, distance between safety interventions, lateral error against
the expert. Target with the layer on: 0 collisions, 0 red lights.
**This is the first stable version (v0.1).**
*Progress:* M5.3 (#92), `#drive` on seed 2026 without traffic, 2026-12-13 in the container: 4,000
demonstrations, validation (whole 20 s stretches held out) steering error 0.056 of full lock
(constant guess 0.137) and target speed error 1.45 m/s (constant 3.56). Driving itself for 180
simulated s: 1.65 km at 33 km/h through 16 junctions, 4 rescues (one per 411 m, all in turns: 3
left, 1 right), 0 collisions, lateral error mean 0.28 m, 95th percentile 0.92 m; against the
expert, steering 0.124 and target speed 1.6 m/s apart. DAgger (M5.4) is next for the turns.
(Those 180 s began on the demonstrations' own first trip; from M5.4 on, scored drives use trips of
their own.)
M5.4 (#93), `#dagger` with 30 cars and 50 pedestrians, no perception (so no light state and no lead
gap: the grid's height channel is all the network sees of other cars), 2026-12-13 in the container.
180 simulated s scored before and after one round (2,000 states labelled while the network drove,
about 500 s), on trips the demonstrations did not drive:

| Seed | Rescues | Collisions | Red lights | Lateral error, mean | Distance |
|---|---|---|---|---|---|
| 2026 | 5 → 7 | 2 → 0 | 5 → 2 | 0.25 → 0.18 m | 1.11 → 1.08 km |
| 1 | 43 → 4 | 0 → 2 | 0 → 3 | (did not move) → 0.32 m | 0.00 → 1.40 km |
| 2 | 6 → 12 | 11 → 2 | 2 → 2 | 0.33 → 0.31 m | 1.33 → 1.12 km |
| All | 54 → 23 | 13 → 4 | 7 → 7 | | 2.44 → 3.60 km |

On seed 1 the network trained on demonstrations alone never pulled away from standing (in traffic
the expert stands a lot, and standing predicts standing); the round's own states taught it to.
M5.6 (#95), 2026-12-13: weights between visits. The page drives at once from weights compiled
into the bundle by `npm run pretrain` (seed 2026: perception accuracy 91.7% on 21,408 patches;
driving trained on 6,000 rows including 2,000 DAgger states, validation steering error 0.058 and
target speed error 0.92 m/s); `#train` or the "Tanítás újra" button retrains everything and
keeps the result in IndexedDB, which a reload prefers. A set of another `WEIGHTS_VERSION` or
another shape is ignored. Both networks take 210 KB as float32 in base64.
M5.5 (#94), the safety layer (`src/safety/`), 2026-12-13 in the container. It counts depth points
between 0.3 and 1.9 m high in 0.25 m cells, sweeps a band 0.2 m wider than the car each side along
the wheels' arc (curvature under 1/50 m is lane keeping and is taken off; at most a quarter turn,
then straight on), and moves tracked cars and people ahead by their velocities. It caps the target
speed so the car can stop 2 m short at 3 m/s², brakes as hard as the stop needs above the cap, and
fully when that is over 5 m/s². A red head ahead caps the speed to stop 1 m before its line. Node
tests: from 50 km/h it stops 2.1 m behind a stopped car without full braking above 10 km/h, stops
for a pedestrian crossing 25 m ahead (0.7 m short of them), passes parked cars 1.65 m from its
centre line and kerbside lamp posts untouched. `#drive` on seed 2026, empty city, 180 s on the same
network, layer on → off (`#nosafety`): 1.61 → 1.56 km, rescues 6 → 9, collisions 0 → 0, lateral
error mean 0.28 → 0.28 m; 7 interventions (one per 230 m), 2.0 s of overridden controls, 0.7 s of
full braking, all for obstacles in the depth image (no perception in this run). Its check takes
25 µs (every 1/60 s step), the grid 0.3–0.6 ms per wide image. Getting there: the first run had
30 interventions, from a band bent onto the kerb by small steering corrections and from depth
pixels 1.57 m too near (one step of the packed depth's top byte, far / 255), which the depth
encoding now avoids by taking each digit with floor().

*Exit run* (M5.7, `npm run drive-eval -- --parallel=2`, the M5.7 code with the bundled weights,
version 3), on David's MacBook Pro on 2026-12-14/15: three seeds × 1,200 simulated s in traffic,
with the safety layer on and off; 4 h 21 min for the six drives. Collisions are distinct
incidents (contact events with the same agent under 1.5 s apart merged; the run's own counter,
which counts contact frames, gave 1 on and 41 off).

| Seed | Layer | Distance | Collisions | Red runs | Interventions (red / car / person / obstacle) | km per intervention | Rescues (stall) | Lateral error mean / p95 |
|---|---|---|---|---|---|---|---|---|
| 1 | on | 3.40 km | 0 | 6 | 134 (86 / 22 / 14 / 12) | 0.025 | 107 (82) | 0.16 / 0.71 m |
| 1 | off | 6.98 km | 8 | 12 | | | 66 (6) | 0.23 / 0.90 m |
| 2 | on | 2.16 km | 0 | 3 | 72 (50 / 14 / 4 / 4) | 0.030 | 189 (184) | 0.09 / 0.51 m |
| 2 | off | 7.94 km | 6 | 18 | | | 37 (1) | 0.26 / 1.00 m |
| 2026 | on | 0.80 km | 1 (a car) | 2 | 36 (24 / 8 / 2 / 2) | 0.022 | 186 (181) | 0.03 / 0.18 m |
| 2026 | off | 6.74 km | 14 | 15 | | | 56 (8) | 0.25 / 1.02 m |
| All | on | 6.37 km | 1 | 11 | 242 | 0.026 | 482 (447) | |
| All | off | 21.66 km | 28 | 45 | | | 159 | |

With the layer on, collisions fall from 28 to 1 and red runs from 45 to 11, but the target (0 and
0) is **not met**, and the car mostly stands: 447 of its 482 rescues are stall rescues, and it
covers a third of the distance. Two thirds of the interventions are for red heads. This is the
"stops for no reason" David saw on the page; M7.1 (#124) addresses it (red heads only through the
map, a 20 s red hold instead of 40 s, the safety driver also steering back from standing: on the
default page stall rescues 15 → 1 in about 265 s). The exit run has not been repeated on that code.

**M6 — Manual driving with the guardian.** Keyboard and gamepad control. The driving network runs
in shadow mode next to the human; the safety layer brakes for obstacles and red lights and
nudges the steering at lane departure. Intervention log on the HUD.
*Exit:* scripted bad-driver tests (full throttle at a red light with cross traffic, at a crossing
pedestrian, at a stopped car), 50 runs each, 0 collisions.

*Progress.* M6.1 (#104): the M5 safety layer runs under the person's keys, unchanged in what it
sees (depth image, tracks, red heads) and in its band along the wheels' arc. Without a speed
controller to cap, it acts on the controls: the throttle is cut within 0.5 m/s of the cap, the car
is braked as hard as the stop needs above it and fully when the layer says so, and a stop with the
cap at 0 is held with half brake while the throttle key stays down. Forward only (reversing: M6.7).
Node tests with the throttle floored: a stopped car from 50 km/h, stopped 2.1 m behind it; an
obstacle seen only in depth from 30 km/h; a red head from 50 km/h, bumper 1.0 m before it, and
free again at green; a car in a parking bay beside the path, no intervention. In the browser, full
throttle at a car broken down 30 m ahead in the lane stops short of it with no collision (#expert
page, depth image only while the bundled weights are a version behind). M6.3 (#106): the
guardian's log on the HUD, over the hint line: a banner while the layer acts on the controls
("Lassítok: autó előttünk", "Vészfékezés", "Piros lámpa: várok" when it holds the car), the last
four interventions with time, driver, action, cause, distance and speed, fading after 8 s and
hidden after 20 s, and a counter in the status panel (manual / network). M6.2 (#105): signalled
junctions from the map, decided with David on 2026-12-14 for the red heads perception misses (M4:
62% from tracks). The sat-nav passes the distance to the stop line of a signalled junction in the
car's lane and where the junction's signal posts stand (where lights are, never their colour);
within 80 m of it the guardian lets the car cross only once perception has seen this lane's head
green, else it plans a stop 1 m before the line ("Lámpás csomópont: zöldre várok"). A tracked
head is this lane's only when the nearest post to it is: the first browser runs drove on a green
read from a cross street's head or a pedestrian signal while ours was red. A red or amber head
(with room to stop) takes the green back. After 50 s standing at the line without a sighting the
person is let go, logged. Node tests with the throttle floored from 50 km/h: no head seen, bumper
0.97 m before the line, free at green; seen green once at 25 m, through. The quick browser run of
the red scene (3 runs, seed 2026): 2 red runs before the post matching, 0 after, all three
standing (bumper 1.0–7.9 m before the line). `#nosignals` turns it off. M6.4 (#107): the
lane-departure nudge (`src/safety/lane-keep.js`). From each wide image it takes the flat, bright
points (the grid's paint test) and the points just above the road (the 15 cm kerb) within 3–15 m
ahead, at 5 cm across the car, and fits the lane's edge on either side per metre (a straight line,
or a bend once it is seen over 7 m). Stop lines and zebras are skipped. When the front wheel on
the person's own arc would come within 15 cm of an edge in under 1.5 s, above 29 km/h, it adds a
steering correction that turns the car back into the lane: at most 10% of the lock and 1.5 m/s²
sideways. It stays out while an indicator is on (Q / E, the pad's ◀ / ▶, 10 s) and while the
person steers towards the edge (6% of the lock or more), and a key's steer is larger than the cap
at any speed. Browser check (`__app.driftTest`, seed 2026): a 1.7° drift at 40 km/h with the
hands off goes 0.8 m over the centre line without it; with it the wheel stays 0.53 m inside (one
nudge, at most 2% of the lock), and 0.35 m off the kerb on the other side. The line fit costs
0.2–0.4 ms per image in the cloud container. M6.7 (#110): the rear camera (§4) and the guardian
in reverse: a second obstacle grid from the rear depth image and a second safety layer for the car
seen from behind (rear bumper as its front, 0.6 m kept instead of 2 m), swept backwards along the
wheels' arc; depth only, no tracks or lights. Until the first rear image, reversing is held to
1 m/s. The rear view is shown at the top of the screen, where a mirror would be, while in R. Node
test: full throttle in reverse towards a wall stops 0.52 m from it (0.44 m with the wheels turned).
Browser: full throttle in R towards a car broken down 12 m behind stops about 0.5 m from it, no
collision ("01:17 · kézi · lassítás · akadály hátul 4,0 m · 15 km/h").

M6.8 (#120), David's test round on 2026-12-14: empty boxes on the HUD (red lights on speed-limit
signs and trees, pedestrians in tree crowns) and braking at junctions without a red light. Each
detection's depth-located point must now lie in its class's height band (signal heads 2.9–5.5 m,
cars and people on the road), cars need 0.8 and pedestrians 0.95, and under the guardian a head
acts only when it is this lane's at a signalled junction on the map. `#perception-stored` (the
bundled weights, no training; seed 2026, 120 s), before → after, tracks: false red heads within
15 m 210 → 31 (precision 21.6% → 66.7%, recall 85.3% → 91.2%); false cars at 15–30 m 729 → 202
(recall 86.8% both); false pedestrians within 30 m 1,243 → 643 (recall within 30 m 63.9% →
61.1%); car recall within 30 m 83.3% → 83.9%; light state right within 30 m 78.4% → 81.1%. The "what
the AI sees" panel is a 424 px column on the right again, and `[` / `]` are indicators too.

M6.9 (#122), from David's second test round: O turns free driving on and off. With it on, the
guardian, the limiter, the signalled lines, the lane nudge and the rear guardian are all off, and the
walls still hold. A click on the minimap drops a pin on the nearest road lane, and the shortest
route there by driven length (`planRoute`) becomes the route. The expert stops on it (the
profile comes down to standing at the end, and in traffic an IDM stop as at a stop line). The
network follows its turns and is slowed for it within 60 m. A right click clears it. Node tests,
seed 2026: a 620 m route to a pin is driven in 78 s and the car stops 0.49 m from it in an empty
city; in traffic it stops on it after 136 s. The car "jumping forward and back" was the network's
rescues (put back on the route past 2 m off). On the page, a safety driver now takes the wheel
from 1 m off and hands it back within 0.3 m; the car is put back only past 3.5 m, or when stuck.
Default page, network driving, cloud container (software rendering, about 1–2 network answers
per second), about 85 simulated s: 6 backward jumps of 0.15–1.36 m and 7 rescues without it
(`#notakeover`), 0 jumps and 1 rescue (stuck) with it, from 12 takeovers. Scored drives keep the
rescues as their measure.

*Exit run* (M6.2, `npm run bad-driver -- --parallel=2`, the M6.9 code, guardian on, seed 2026,
bundled weights, perception running), on David's MacBook Pro on 2026-12-15, 52 min: 50 runs per
scene with the throttle floored.

| Scene | Collisions | Red runs | Stopped | Gap at the stop, min / median / max | Interventions |
|---|---|---|---|---|---|
| Red light with cross traffic | 0 | 0 | 50 / 50 | 1.01 / 3.32 / 7.63 m | 54 |
| Stopped car | 0 | 0 | 50 / 50 | 1.77 / 3.58 / 4.29 m | 55 |
| Crossing pedestrian | **20** | 0 | 12 / 50 | 9.81 / 13.87 / 119.71 m | 155 |

The red light and the stopped car meet the exit (0 collisions); the crossing pedestrian does not.
In all 20 hits the guardian had acted and was braking fully at contact (cause: pedestrian 13,
obstacle 4, car 3), but too late: 0.08–0.85 m from the person at 12–47 km/h (median 21 km/h).
The person is seen late or enters the band late; it needs a wider look across the path for
people (their velocity towards it) before M6 can close.

**M7 — Polish.** WebXR cockpit mode, day and night, more classes (cyclists, signs),
documentation, a hosted demo.

M7.1 (#124), David's test of the merged build: the car sometimes stopped and stayed stopped. On
the default page (network driving, cloud container), standstills over 3 s and their causes,
before: two holds on a remembered red of 38.5 s and 19.4 s (`redHold` 40 s after a red read
anywhere, a sign or a tree included), and 15 stops of about 3.8 s against an obstacle while
drifted 0.6–2 m off the route, each ended by a stall rescue. Changes: the network's safety layer
reads lights through the sat-nav's map as the guardian does (only this lane's head at a
signalled junction; `#netunmapped` for the old reading); `redHold` 20 s (a red phase lasts at
most 27 s and a car standing at the line sees its head through it); the safety driver also takes
the wheel from standing. About 260 simulated s each: rescues 17 → 3 (stall rescues 15 → 1),
red holds 2 → 0; the remaining stops were behind a real car (7.9 s) and against a lamp post.

M7.3 (#126), cyclists: eight bicycles (`#bikes8`, the default on the page; none in the training
and exit runs) ride the road lanes with the cars' expert at 4.7–5.5 m/s, a rider pedalling
through a two-link leg whose knee comes from the pedal position by the law of cosines and whose
joints are placed by forward kinematics (as the pedestrians' walk cycle). The simulator, the
referee and the solid world treat a bicycle as a 0.75 m circle. `npm run sim -- bikes`, thirty
simulated minutes on seeds 1–5 and 2026: no gridlock, the expert at 0 collisions and 0 red runs,
the bicycles rode 53.1–58.0 km per seed with 0 collisions. Browser check, by hand at full
throttle towards a bicycle stopped 30 m ahead: the guardian stopped the car 5.9 m (axle to
axle) behind it through the obstacle grid, no collision. The detector has no cyclist class;
the depth grid is what stops for one.

M7.2 (#125), time of day and rain: day, dusk and night, each dry or in rain (`#dusk`, `#night`,
`#rain`; N cycles the time of day, V the rain). Each sets the hemisphere light, the sun, the sky
and the fog; street lamps (glowing heads and pools of light on the ground), the cars' head and
tail lights and a spot light ahead of our car come on from dusk. Rain makes the light greyer and
darker, brings the fog to 45–300 m and draws streaks in the main view only (layer 3; the car's
cameras see the light and the fog, not the streaks). 34 draw calls at night in the rain against
30 by day (cloud container). What it costs perception, the bundled weights (trained by day)
scored with `#perception-stored` on seed 2026, 120 simulated s each, recall of tracks within
30 m:

| Condition | Cars | Pedestrians | Light state, from tracks |
|---|---|---|---|
| Day | 83.9% | 61.1% | 81.1% |
| Dusk | 58.6% | 57.7% | 73.9% |
| Night | 71.8% | 23.9% | 80.2% |
| Day, rain | 89.1% | 51.5% | 81.1% |

At dusk the orange sky and lamp light read as red heads (red precision within 15 m 10.2%, by
day 85.7%); at night pedestrians are mostly missed. The depth channel and the obstacle grid do
not depend on the light, so the safety layer still stops for what is in the way. Training with
the conditions mixed in is the fix, a retraining run left for later.

M7.4 (#127), the WebXR cockpit: a "VR" button appears when the browser offers an immersive VR
session; the headset view sits in the driver's seat (seated reference space), the session's own
frames drive the page, and the car's cameras render with XR switched off around them. Comfort,
from the course's simulator-sickness lecture: a fixed cockpit frame (dashboard, pillars, roof
edge, a wheel that turns with the car's) as a rest frame; a vignette that closes with the
car's acceleration (full at 2.5 m/s²) and yaw rate (full at 0.5 rad/s), quickly, and opens
slowly; the seat follows the car's pose exactly, yaw only, with a level horizon; and a reduced
speed ("VR: lassú tempó", on by default) that holds the network and the expert under 30 km/h.
Checked with a stand-in headset in the cloud container (no headset there): from the start the
expert accelerated at up to 2.9 m/s² and turned at up to 0.44 rad/s, the vignette ran 0–0.6 and
was open again about a second into steady driving, the car settled at 29 km/h under the cap, and
leaving VR gave the page its window frames back. Outside VR the cockpit is hidden: the
`#expert` page drew 26 calls and 434,794 triangles before and after. Not yet tried in a real headset.

## 6. Risks

| Risk | Plan |
|---|---|
| Training at load takes too long | Size the networks from the M0 benchmark; train in workers; cache weights; bundled weights are the default (§9) |
| Traffic lights too small to recognise: a 30 cm lamp at 30 m is 1.4 px in the drone's camera | Narrow forward camera (about 4.5 px at 20° field of view), signals near the stop line, 30–50 km/h in town; the ring road's 70 km/h needs about 63 m to stop: if M4 cannot see that far, the learned driver keeps to 50 there |
| Imitation learning drifts once the car leaves the expert's line | Perturbed demonstrations and DAgger; top-down input instead of raw pixels; safety layer underneath |
| Traffic simulation gridlocks | Keep-clear rule, protected turns only at first, stuck cars respawn |
| Frame hitches from sensor read-back and inference | Asynchronous read-back, inference in a worker, sensors at 8–10 Hz |
| Scope | M5 is the first version worth showing; M6 and M7 only after it is stable |

## 7. Not in scope

Photorealism, tyre-level physics, hundreds of agents, depth estimated from pixels (the simulated
depth camera stands in for it, as in the drone), networks anywhere near production size.

Experiments for later: a pixels-to-steering network, learned depth, WebGPU training, a
pedestrian that replays `Gesture1.txt`, a traffic officer whose gestures are recognised with DTW.

## 8. Course links

- vv2: the car simulator as a type of VR; Perlin noise (districts, building heights); fractal
  trees; the photorealistic-graphics list (shadows, mip-mapping, alpha-blended glass, textures)
- vv3: simulator sickness and what the cockpit view does about it
- vv5: Milgram continuum for the HUD overlays
- Kinect decks: forward kinematics and quaternions for pedestrian skeletons, wheels and steering

## 9. Open questions

Decided with David on 2026-12-09:

1. **Scope.** A follow-on project, not the December course submission. The plan stands as
   written; M5 (v0.1) is the first version worth showing.
2. **Repository.** `David030822/onvezeto-auto`, private. Whether it goes public for the hosted
   demo is decided at M7.
3. **Language.** Hungarian UI; code, comments and docs in English (CLAUDE.md rule 5).
4. **Weights in the demo.** Bundled weights from `npm run pretrain` are the default. Live training
   stays one click away ("Tanítás újra" button, `#train` hash option) and keeps the 1–3 minute
   budget in §4.
5. **Demo machine.** David's MacBook Pro (Apple silicon), the same machine as the §4 baseline.
   Reference browser: desktop Chrome, which matches the Chromium the headless tests use; Safari
   gets a smoke test. The #14 benchmark is recorded on this machine.

Still open: none.
