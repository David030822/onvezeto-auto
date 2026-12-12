// Posted speed limits (#65): every street has one, the expert keeps to them, and the signs say so.
import test from 'node:test';
import assert from 'node:assert/strict';
import { generateCity, LIMITS } from '../src/world/city.js';
import { buildLaneGraph } from '../src/world/lanes.js';
import { runExpert } from '../src/sim/harness.js';
import { layoutSigns } from '../src/world/signs.js';

const ALLOWED = [LIMITS.quiet, LIMITS.town, LIMITS.ring];

test('every lane has a posted limit: 70 on the ring, 50 on avenues, 30 or 50 elsewhere; seeded', () => {
  for (const seed of [1, 2, 3, 4, 5, 2026]) {
    const city = generateCity(seed), graph = buildLaneGraph(city);
    for (const s of city.streets) {
      assert.ok(ALLOWED.includes(s.limit));
      if (s.ring) assert.equal(s.limit, LIMITS.ring);
      else if (s.kind === 'avenue') assert.equal(s.limit, LIMITS.town);
      else assert.ok(s.limit === LIMITS.quiet || s.limit === LIMITS.town);
    }
    for (const l of graph.lanes) {
      const kmh = Math.round(l.speed * 3.6);
      assert.ok(ALLOWED.includes(kmh), `lane ${l.id}: ${kmh}`);
      if (l.kind === 'connector') {
        const a = graph.lanes[l.prev[0]], b = graph.lanes[l.next[0]];
        assert.equal(l.speed, Math.min(a.speed, b.speed));
      }
    }
    const again = generateCity(seed);
    assert.deepEqual(again.streets.map((s) => s.limit), city.streets.map((s) => s.limit));
  }
});

test('signs: one per segment leaving a junction, showing that lane\'s limit', () => {
  const city = generateCity(2026), graph = buildLaneGraph(city);
  const signs = layoutSigns(city, graph);
  console.log(`  ${signs.length} signs: ${ALLOWED.map((v) => `${signs.filter((s) => s.limit === v).length}× ${v}`).join(', ')}`);
  assert.ok(signs.length > 100);
  for (const s of signs) assert.equal(s.limit, Math.round(graph.lanes[s.lane].speed * 3.6));
  for (const v of ALLOWED) assert.ok(signs.some((s) => s.limit === v), `a ${v} sign`);
});

for (const seed of [1, 2, 3, 4, 5, 2026]) {
  test(`seed ${seed}, 10 minutes: the expert keeps to every limit and uses it`, () => {
    const graph = buildLaneGraph(generateCity(seed));
    let over = 0;
    // A stretch is driving under one limit without a change. On every stretch of 200 m or more
    // the car should get close to the limit; shorter ones may be all speeding up and slowing down.
    const reached = new Map();                      // limit (km/h) → worst best-share over long stretches
    let run = { kmh: 0, from: 0, best: 0 }, lastS = 0;
    const close = () => { if (lastS - run.from >= 200) reached.set(run.kmh, Math.min(reached.get(run.kmh) ?? 1, run.best)); };
    const r = runExpert({ seed, seconds: 600, graph, onStep: (car, ex) => {
      const rt = ex.route;
      let k = 0;
      while (k + 1 < rt.lanes.length && rt.offsets[k + 1] <= ex.s) k++;
      const lane = graph.lanes[rt.lanes[k]];
      over = Math.max(over, car.speed - lane.speed);
      const kmh = Math.round(lane.speed * 3.6);
      if (kmh !== run.kmh || ex.s < lastS) { close(); run = { kmh, from: ex.s, best: 0 }; }
      run.best = Math.max(run.best, car.speed / lane.speed);
      lastS = ex.s;
    } });
    close();
    console.log(`  over the limit by at most ${(Math.max(0, over) * 3.6).toFixed(2)} km/h; worst best-share on stretches of 200 m+: ` +
      [...reached].sort((a, b) => a[0] - b[0]).map(([v, f]) => `${v}: ${(100 * f).toFixed(0)}%`).join(', ') +
      `; mean ${(r.meanSpeed * 3.6).toFixed(1)} km/h, lateral max ${r.lateral.max.toFixed(3)} m`);
    assert.ok(over * 3.6 <= 1);
    for (const [v, f] of reached) assert.ok(f >= 0.9, `${v} km/h: reached only ${(100 * f).toFixed(0)}% on a long stretch`);
    assert.ok(reached.size >= 2, 'long stretches under at least two limits');
    assert.ok(r.lateral.max < 0.6);
  });
}
