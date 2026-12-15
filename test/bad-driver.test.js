// The scripted bad drivers of the M6.2 exit run (sim/bad-driver.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { pickWalker, BAD } from '../src/sim/bad-driver.js';
import { mulberry32 } from '../src/noise.js';

// One straight road lane along +x, 200 m, nobody on it.
const lane = { id: 0, kind: 'road', speed: 50 / 3.6, width: 3.5, length: 200, stopS: null, points: [[0, 0], [200, 0]], cum: [0, 200] };
const graph = { lanes: [lane] };
const traffic = { agents: [] };

test('the walker starts on the kerb beside the lane, and never inside a parked car (M7)', () => {
  const sc = pickWalker(graph, traffic, mulberry32(1));
  assert.ok(sc, 'a scene on the free lane');
  // Heading +x: right is +z, so the walker starts kerb m outside the lane's right edge.
  assert.ok(Math.abs(sc.from.z - (lane.width / 2 + BAD.walker.kerb)) < 1e-9, JSON.stringify(sc.from));
  // The first exit run put a walker 1.3 m from a parked car's centre: such a place is not used.
  assert.equal(pickWalker(graph, traffic, mulberry32(1), BAD, [{ x: sc.from.x + 1.3, z: sc.from.z }]), null);
  assert.ok(pickWalker(graph, traffic, mulberry32(1), BAD, [{ x: sc.from.x + 8, z: sc.from.z }]), 'a car 8 m away is no reason to move');
});
