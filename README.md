# Önvezető autó

A self-driving car in a procedurally generated city, running entirely in the browser. The car is
driven by small neural networks that are written by hand and trained by our own code in the
browser: no ML library, no pretrained model from elsewhere.

**Status: M7, polish.** The car drives itself through traffic with networks trained by our own
code, a safety layer watches over it and over a human driver, and the page runs from a
double-click. What was built and how it was developed is in [docs/PROJECT.md](docs/PROJECT.md);
the plan, budgets, milestones and every measured number are in [PLAN.md](PLAN.md).

**Demo:** <https://david030822.github.io/onvezeto-auto/> (Chrome on a desktop or laptop; it
needs WebGL 2). The page starts driving at once with the weights that ship with it.

## How to drive

The page is in Hungarian; the panel on the left names the driver (*Vezető*), the view (*Nézet*)
and the speed limit (*Sebességhatár*).

| Key | What it does |
|---|---|
| M | who drives: the expert, you, the neural network (in turn) |
| ↑ ↓ ← → or W S A D | throttle, brake, steering when you drive |
| Shift / Cmd | gear up / down (R · N · D); to D or R only standing, with the brake held |
| Q / E or [ / ] | indicators |
| O | free driving: every limit and the guardian off while you drive |
| C | view: behind the car (drag to orbit, F / L / R for front, left, right), the driver's seat, a free camera (W A S D, drag to look, Q / E or wheel for height) |
| I | "what the AI sees": the camera images, the detections and the top-down grid |
| K | lane overlay |
| N / V | time of day (day, dusk, night) / rain |
| click on the map | a destination: the car drives there and stops; right click clears it |

A gamepad works too. With a VR headset and a browser that offers WebXR, a *VR* button puts you
in the driver's seat. *Tanítás újra* retrains every network live in the browser (the whole
run took 57 minutes in our cloud test container). Options after `#` in the address are listed in [CLAUDE.md](CLAUDE.md#commands),
for example `#w42` for another city, `#night#rain`, `#cars0` for empty streets.

## The idea

- A Three.js city generated from a seed: streets, intersections with traffic lights, buildings,
  parked and moving cars, pedestrians.
- The car sees through simulated cameras (colour + depth). While driving it has no access to the
  simulator's list of objects.
- A perception network finds cars, pedestrians and traffic-light states in the camera images.
- A driving network steers and sets the speed from a top-down view built from the cameras. It
  learns by imitating an expert driver that may look inside the simulator during training only.
- A safety layer brakes when a collision is predicted. Later the same layer watches over a human
  driver in manual mode.
- The networks are trained by our own code. The page ships with weights from that training and
  starts driving at once; one button retrains everything live in the browser, with the progress
  shown.

The project grows out of the "Felderítő drón" prototype (a drone mapping a procedural island
with an in-browser trained CNN) and reuses its noise functions, RGB-D camera and network code.

## Roadmap

- [x] M0 — project skeleton, code carried over from the drone prototype, test harness
- [x] M1 — city generator and lane graph
- [x] M2 — the car: model, vehicle physics, expert driver
- [x] M3 — traffic: lights, other cars, pedestrians
- [x] M4 — perception: cameras, detector, top-down grid
- [x] M5 — learned driving and the safety layer (first stable version)
- [x] M6 — manual driving with the guardian
- [ ] M7 — headset mode, day and night, cyclists, hosted demo, documentation

## Build

```
npm install
npm run build        # bundles src/ with three.js into dist/; open dist/index.html by double-click
npm run dev          # rebuild on save and serve on http://localhost:8000 (PORT=... to change)
```

The demo is published by `.github/workflows/pages.yml` on every push to `main`.

## Two rules

1. The simulator's ground truth (lane graph, object list, light states) is used for training
   labels and for scoring only, never inside the perception, driving or safety path.
2. Numbers quoted in this repository come from test runs, not impressions.
