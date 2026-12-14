// Shadow mode (M6.5, #108): the comparison of the network's answers with the person's controls.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Shadow, shadowText, SHADOW } from '../src/driving/shadow.js';

test('differences are averaged and large ones counted as disagreements', () => {
  const s = new Shadow();
  assert.equal(s.add({ steer: 0.1, speed: 10 }, 0.05, 11), false);
  assert.equal(s.add({ steer: 0.5, speed: 10 }, 0, 10), true, 'steering apart by half a lock');
  assert.equal(s.add({ steer: 0, speed: 0 }, 0, 12), true, 'the network would stop, the person drives on');
  const st = s.stats();
  assert.equal(st.samples, 3);
  assert.equal(st.disagreements, 2);
  assert.ok(Math.abs(st.steerMae - (0.05 + 0.5 + 0) / 3) < 1e-3);
  assert.ok(Math.abs(st.speedMae - (1 + 0 + 12) / 3) < 1e-2);
  s.reset();
  assert.equal(s.stats().samples, 0);
});

test('the panel line in Hungarian', () => {
  assert.equal(shadowText({ netSteer: 4 / SHADOW.maxSteerDeg, netSpeed: 32 / 3.6, steer: -2 / SHADOW.maxSteerDeg, speed: 45 / 3.6, disagree: false }),
    'Az MI ezt tenné: 4° jobbra, 32 km/h · te: 2° balra, 45 km/h');
  assert.equal(shadowText({ netSteer: 0, netSpeed: 0, steer: 0, speed: 10, disagree: true }),
    'Az MI ezt tenné: egyenesen, 0 km/h · te: egyenesen, 36 km/h · eltérés');
});
