# Felderítő drón (VR project prototype)

A drone flies over a procedurally generated island, recognises trees, rocks and houses with a
small convolutional network that is trained in the browser, and builds a map from its camera.

## Run

Open `dist/index.html` in a browser (double-click works, no server needed).

- First start trains the network (data collection + 12 epochs); the weights are then kept in
  `localStorage`, so later starts are instant. "Háló újratanítása" trains again.
- URL hash options: `#w1234` picks the world seed, `#retrain` forces training, `#quick` runs a
  short low-quality training (used by the automated test).

## Build

```
npm install
npm run build        # bundles src/ with three.js into dist/app.js and copies index.html
```

## Source map

| File | What it does | Course link |
|---|---|---|
| `src/noise.js` | seeded random numbers, Perlin noise, fBm | vv2: Perlin-zaj |
| `src/world.js` | terrain from the height function, water, fractal trees, rocks, houses, fog and light | vv2: domborzat, vízfelület, n-áris fák |
| `src/detector.js` | RGB-D camera (colour + depth render passes), training labels, the CNN with backpropagation, sliding-window detection, landmark map and scoring | AI part |
| `src/main.js` | drone control and autopilot, training pipeline, map painting, HUD and minimap | — |
| `src/index.html` | page layout and styles | — |

## How the recognition works

1. **Sensor.** The scene is rendered twice at 256 × 160: once in colour, once with a shader that
   writes distance. That gives an RGB-D image, like a depth camera.
2. **Training data.** The simulator renders random views and labels the sliding windows itself
   from its object list (class if an object of fitting size is centred in the window, background
   otherwise). A second round adds "hard negatives": background windows the first network got wrong.
3. **Network.** 16×16×3 patch → conv 3×3 (8) → ReLU → max-pool → conv 3×3 (16) → ReLU → max-pool →
   dense → softmax over {háttér, fa, szikla, ház}. Written by hand in `detector.js`, no ML library.
4. **Detection.** Every window (two sizes) is classified; confident hits go through non-maximum
   suppression.
5. **Mapping.** For each hit the depth image gives the distance, back-projection gives the world
   position, and repeated hits at the same place become a confirmed landmark. The coloured map is
   painted from the depth points of every frame.
6. **Scoring.** Only for display: confirmed landmarks are compared with the true object list.

The true object list is used for training labels and for the score, never for detection.

## First measurements (seed 2026, headless test, about 80 s of autopilot)

Validation accuracy 91%; 65 of 87 seen objects mapped (recall 75%), 19 false landmarks
(precision 77%). Most misses and false landmarks are trees standing close together.
