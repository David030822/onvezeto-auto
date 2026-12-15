// Time of day and rain (M7.2, #125): one call sets the light, the sky and the fog for each
// condition, and switches the lamps that only matter in the dark.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { applySky, SKIES, TIMES, RAIN_LAYER, Rain } from '../src/world/sky.js';

function fakeWorld() {
  return { hemi: new THREE.HemisphereLight(), sun: new THREE.DirectionalLight(), background: new THREE.Color(),
    fog: new THREE.Fog(0xffffff, 1, 2), streetLights: new THREE.Group() };
}
const lum = (c) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;

test('day, dusk and night: darker in that order, lamps on from dusk', () => {
  const seen = {};
  for (const t of TIMES) {
    const w = fakeWorld(), p = applySky(w, t, false);
    seen[t] = { sky: lum(w.background), light: w.hemi.intensity + w.sun.intensity, lamps: w.streetLights.visible, fog: w.fog.far };
    assert.equal(p, SKIES[t]);
    assert.ok(w.fog.color.equals(w.background), 'the fog fades into the sky');
  }
  assert.ok(seen.day.sky > seen.dusk.sky && seen.dusk.sky > seen.night.sky, JSON.stringify(seen));
  assert.ok(seen.day.light > seen.dusk.light && seen.dusk.light > seen.night.light);
  assert.deepEqual([seen.day.lamps, seen.dusk.lamps, seen.night.lamps], [false, true, true]);
});

test('rain: darker and greyer light, fog closer but past the 30 m the car must see', () => {
  for (const t of TIMES) {
    const dry = fakeWorld(), wet = fakeWorld();
    applySky(dry, t, false); applySky(wet, t, true);
    assert.ok(wet.hemi.intensity < dry.hemi.intensity && wet.sun.intensity < dry.sun.intensity, t);
    assert.ok(wet.fog.far < dry.fog.far && wet.fog.near <= dry.fog.near, t);
    assert.ok(wet.fog.near >= 30, `${t}: fog starts at ${wet.fog.near} m`);
  }
});

test('back to day restores the day exactly, and an unknown time is day', () => {
  const a = fakeWorld(), b = fakeWorld();
  applySky(a, 'day'); applySky(b, 'night', true); applySky(b, 'day', false);
  assert.ok(a.background.equals(b.background) && a.hemi.intensity === b.hemi.intensity && a.fog.far === b.fog.far);
  assert.equal(b.streetLights.visible, false);
  const c = fakeWorld();
  assert.equal(applySky(c, 'noon'), SKIES.day);
});

test('the rain is on its own layer, which the sensor cameras (layer 0) and the headset eyes (1, 2) do not use', () => {
  const r = new Rain();
  assert.ok(RAIN_LAYER > 2);
  assert.equal(r.mesh.layers.mask, 1 << RAIN_LAYER);
  const cam = new THREE.PerspectiveCamera();
  assert.equal(r.mesh.layers.test(cam.layers), false);
});
