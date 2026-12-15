# Önvezető autó

A self-driving car in a procedurally generated city, running entirely in the browser. The car is
driven by small neural networks that are written by hand and trained by our own code in the
browser: no ML library, no pretrained model from elsewhere.

**Status: M7, polish.** The city, traffic, perception, the learned driver, the safety layer and
manual driving with the guardian are done (M0–M6). What was built and how it was developed is in
[docs/PROJECT.md](docs/PROJECT.md); the plan, budgets and every measured number in [PLAN.md](PLAN.md).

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
- [ ] M7 — headset mode, polish, documentation

## Build

```
npm install
npm run build        # bundles src/ with three.js into dist/; open dist/index.html by double-click
npm run dev          # rebuild on save and serve on http://localhost:8000 (PORT=... to change)
```

URL options after `#`: `w<number>` picks the world seed (`#w42`), `quick` will select short
training runs for tests.

## Two rules

1. The simulator's ground truth (lane graph, object list, light states) is used for training
   labels and for scoring only, never inside the perception, driving or safety path.
2. Numbers quoted in this repository come from test runs, not impressions.
