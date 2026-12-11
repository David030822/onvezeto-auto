// The M1 exit criteria in one test (epic #2, issue #29): five seeds generate without overlapping
// geometry, and every lane can reach every other lane.
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkCity } from './helpers/city-check.js';

for (const seed of [1, 2, 3, 4, 5]) {
  test(`seed ${seed}: whole city without overlaps, every lane reachable`, () => {
    const { problems, counts } = checkCity(seed);
    console.log(`  seed ${seed}: ${JSON.stringify(counts)}`);
    assert.deepEqual(problems.slice(0, 10), [], `${problems.length} problems`);
  });
}
