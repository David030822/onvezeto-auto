// Traffic lights (M3.1, #50): on seeds 1–5, conflicting streams are never released together,
// every change goes green → amber → red with an all-red gap, pedestrians walk only beside a
// green, and the cycle is reproducible.
import test from 'node:test';
import assert from 'node:assert/strict';
import { generateCity } from '../src/world/city.js';
import { buildLaneGraph } from '../src/world/lanes.js';
import { layoutMarkings } from '../src/world/markings.js';
import { TrafficLights, TIMING, CYCLE } from '../src/sim/lights.js';

const DT = 0.05;
const NEXT = { green: 'amber', amber: 'red', red: 'green' };

for (const seed of [1, 2, 3, 4, 5]) {
  test(`seed ${seed}: no conflicting greens, amber and all-red at every change`, () => {
    const city = generateCity(seed);
    const graph = buildLaneGraph(city);
    const lights = new TrafficLights(city, graph);
    const signalNodes = city.intersections.filter((id) => city.nodes[id].signal);
    assert.equal(lights.nodes.length, signalNodes.length);
    assert.ok(lights.nodes.length >= 15);

    // Every signalised approach has a light; others have none.
    let approaches = 0;
    for (const lane of graph.lanes) {
      const s = lights.signalState(lane.id, 0);
      const expect = lane.kind === 'road' && lane.stopS !== null && city.nodes[lane.to].signal;
      assert.equal(s !== null, expect, `lane ${lane.id}`);
      if (expect) approaches++;
    }

    const crossings = layoutMarkings(city).crossings.filter((c) => c.signal);
    for (const id of lights.nodes) {
      let prev = { ns: lights.state(id, 'ns', 0), ew: lights.state(id, 'ew', 0) };
      let lastRed = { ns: -Infinity, ew: -Infinity };
      for (let t = DT; t <= 2 * CYCLE + 1e-9; t += DT) {
        const now = { ns: lights.state(id, 'ns', t), ew: lights.state(id, 'ew', t) };
        // Crossing streams: at most one group shows anything but red.
        assert.ok(now.ns === 'red' || now.ew === 'red', `node ${id} t ${t.toFixed(2)}: ${now.ns}/${now.ew}`);
        for (const g of ['ns', 'ew']) {
          if (now[g] !== prev[g]) {
            assert.equal(now[g], NEXT[prev[g]], `node ${id} ${g}: ${prev[g]} → ${now[g]}`);
            if (now[g] === 'red') lastRed[g] = t;
            // A green starts only after the other group has been red for the all-red time.
            if (now[g] === 'green' && Number.isFinite(lastRed[g === 'ns' ? 'ew' : 'ns'])) {
              assert.ok(t - lastRed[g === 'ns' ? 'ew' : 'ns'] >= TIMING.allRed - DT, `node ${id}: all-red gap`);
            }
          }
        }
        prev = now;
      }
    }
    // Pedestrians walk only while the traffic beside them has green (and so the crossing
    // traffic has red).
    for (const c of crossings) {
      const beside = c.axis === 'z' ? 'ns' : 'ew', across = beside === 'ns' ? 'ew' : 'ns';
      let walk = 0;
      for (let t = 0; t <= CYCLE; t += DT) {
        if (lights.crossingState(c, t) !== 'walk') continue;
        walk += DT;
        assert.equal(lights.state(c.node, beside, t), 'green');
        assert.equal(lights.state(c.node, across, t), 'red');
      }
      assert.ok(Math.abs(walk - (TIMING.green - TIMING.walkEnd)) < 2 * DT, `walk time ${walk}`);
    }
    console.log(`  seed ${seed}: ${lights.nodes.length} signalised junctions, ${approaches} approach lanes, ${crossings.length} signalised zebras, cycle ${CYCLE} s`);
  });
}

test('same seed, same offsets; different seeds differ', () => {
  const mk = (sd) => { const c = generateCity(sd); return new TrafficLights(c, buildLaneGraph(c)); };
  const a = mk(3), b = mk(3), c = mk(4);
  assert.deepEqual([...a.offset], [...b.offset]);
  assert.notDeepEqual([...a.offset.values()].slice(0, 3), [...c.offset.values()].slice(0, 3));
});
