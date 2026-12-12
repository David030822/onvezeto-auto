// Pedestrians (M3.4, #53): the walk cycle keeps the stance foot still and the bones rigid, the
// mesh's quaternion chain puts the feet where the cycle says, and 50 people on seed 2026 stay off
// the road except on zebras and never start across on red.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { generateCity, onRoad } from '../src/world/city.js';
import { buildLaneGraph } from '../src/world/lanes.js';
import { layoutMarkings } from '../src/world/markings.js';
import { TrafficLights } from '../src/sim/lights.js';
import { Pedestrians } from '../src/sim/pedestrians.js';
import { gait, feet, stepLength, phaseStep, BODY } from '../src/sim/walk.js';
import { PedestrianMesh } from '../src/sim/pedestrian-mesh.js';
import { mulberry32 } from '../src/noise.js';

test('walk cycle: the stance foot stays put, the swing foot stays above ground', () => {
  for (const [v, s] of [[1.1, 0.92], [1.3, 1], [1.5, 1.08]]) {
    const Ls = stepLength(v) * s, dt = 1 / 60;
    let phase = 0, x = 0, slide = 0, minY = Infinity, stanceStart = null, last = -1, steps = 0;
    for (let i = 0; i < 1200; i++) {
      const g = gait(phase, Ls, s);
      const f = feet(g, s);
      const fx = x + f[g.stance][0];
      if (g.stance !== last) { stanceStart = fx; last = g.stance; steps++; }
      slide = Math.max(slide, Math.abs(fx - stanceStart));
      assert.ok(Math.abs(f[g.stance][1]) < 1e-9, 'stance foot on the ground');
      minY = Math.min(minY, f[1 - g.stance][1]);
      x += v * dt;
      phase = (phase + phaseStep(v * dt, Ls)) % 1;
    }
    console.log(`  ${v} m/s, scale ${s}: step ${Ls.toFixed(2)} m, ${steps} steps in 20 s, stance foot slide ${(slide * 100).toFixed(4)} cm, lowest swing foot ${(minY * 100).toFixed(2)} cm`);
    assert.ok(slide < 0.05);
    assert.ok(minY > -1e-6);
  }
});

test('forward kinematics in the mesh matches the cycle; bone lengths stay constant', () => {
  const mesh = new PedestrianMesh(new THREE.MeshLambertMaterial(), mulberry32(1), 1);
  const person = { x: 5, z: -3, heading: 0.7, scale: 1.05, record: { y: 0.15 }, colors: [0.1, 0.2, 0.3], pose: null };
  const m = new THREE.Matrix4(), a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  let worst = 0, worstBone = 0;
  for (let k = 0; k < 40; k++) {
    person.pose = gait(k / 40, stepLength(1.3) * person.scale, person.scale);
    mesh.update([person]);
    const f = feet(person.pose, person.scale);
    for (let leg = 0; leg < 2; leg++) {
      mesh.parts.thigh.getMatrixAt(leg, m); a.setFromMatrixPosition(m);              // hip
      mesh.parts.shin.getMatrixAt(leg, m); b.setFromMatrixPosition(m);               // knee
      c.set(0, -BODY.shin, 0).applyMatrix4(m);                                         // ankle
      // Expected ankle: the cycle's foot in the person's frame, turned to the heading.
      const h = person.heading, [fx, fy, fz] = f[leg];
      const ex = person.x + Math.cos(h) * fx - Math.sin(h) * fz, ez = person.z + Math.sin(h) * fx + Math.cos(h) * fz;
      worst = Math.max(worst, Math.hypot(c.x - ex, c.y - (fy + 0.15), c.z - ez));
      worstBone = Math.max(worstBone, Math.abs(a.distanceTo(b) - BODY.thigh * person.scale), Math.abs(b.distanceTo(c) - BODY.shin * person.scale));
    }
  }
  console.log(`  ankle from the quaternion chain vs the cycle: worst ${(worst * 1000).toFixed(4)} mm; bone length error ${(worstBone * 1000).toFixed(4)} mm`);
  assert.ok(worst < 1e-4);
  assert.ok(worstBone < 1e-6);
});

test('seed 2026, 50 people, 5 minutes: on the road only on zebras, never starting on red', () => {
  const city = generateCity(2026);
  const { crossings } = layoutMarkings(city);
  const lights = new TrafficLights(city, buildLaneGraph(city));
  const people = new Pedestrians(city, crossings, lights, 2026, { count: 50 });
  let t = 0, offZebra = 0, zebraTime = 0, walked = 0;
  const startedOnRed = () => people.redStarts;
  for (let i = 0; i < 300 * 60; i++) {
    t += 1 / 60;
    people.step(t, []);
    for (const p of people.people) {
      walked += p.moving;
      if (p.onZebra) zebraTime += 1 / 60;
      else if (onRoad(city, p.x, p.z)) offZebra++;
    }
  }
  const zebras = people.net.edges.filter((e) => e.crossing).length;
  console.log(`  ${people.people.length} people, ${(walked / 1000).toFixed(1)} km walked, ${(zebraTime / 60).toFixed(1)} person-minutes on ${zebras} zebras, steps onto the road elsewhere: ${offZebra}, starts on red: ${startedOnRed()}`);
  assert.equal(offZebra, 0);
  assert.equal(startedOnRed(), 0);
  assert.ok(zebraTime > 60, 'people do cross streets');
  assert.ok(walked > 50 * 300 * 1.0, 'and keep walking');
});

test('plain zebra: a person waits for an approaching car', () => {
  const city = generateCity(2026);
  const { crossings } = layoutMarkings(city);
  const people = new Pedestrians(city, crossings, null, 1, { count: 1 });
  const e = people.net.edges.find((x) => x.crossing && !x.crossing.signal);
  const c = e.crossing;
  const p = people.people[0];
  // A car 20 m away on the road, heading for the zebra at 10 m/s.
  const roadX = c.axis === 'z';
  const car = { x: c.x - (roadX ? 20 : 0), z: c.z - (roadX ? 0 : 20), heading: roadX ? 0 : Math.PI / 2, speed: 10 };
  assert.equal(people.mayCross(p, e, 0, [car]), false);
  assert.equal(people.mayCross(p, e, 0, [{ ...car, speed: 0.1, x: c.x - (roadX ? 39 : 0), z: c.z - (roadX ? 0 : 39) }]), true);
  assert.equal(people.mayCross(p, e, 0, []), true);
});
