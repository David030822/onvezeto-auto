// The guardian's HUD log (M6.3, #106): the text of a log line and of the banner. The DOM part is
// checked in the browser test.
import test from 'node:test';
import assert from 'node:assert/strict';
import { entryText, nowText } from '../src/ui/guard-log.js';

test('a log line names the time, the driver, what was done, why, how far and how fast', () => {
  assert.equal(entryText({ t: 83.4, driver: 'manual', cause: 'car', brake: true, distance: 6.25, speed: 10.5 }),
    '01:23 · kézi · vészfék · autó 6,3 m · 38 km/h');
  assert.equal(entryText({ t: 5, driver: 'net', cause: 'red', brake: false, distance: 12, speed: 8 }),
    '00:05 · háló · megállás · piros lámpa 12,0 m · 29 km/h');
  assert.equal(entryText({ t: 600, driver: 'manual', cause: 'obstacle', brake: false, distance: null, speed: null }),
    '10:00 · kézi · lassítás · akadály');
  // The lane nudge (M6.4): which edge, and how much room was left to it.
  assert.equal(entryText({ t: 46, driver: 'manual', cause: 'lane', side: 1, brake: false, distance: 0.42, speed: 14 }),
    '00:46 · kézi · sávtartás · jobb sávszél 0,4 m · 50 km/h');
  assert.equal(entryText({ t: 70, driver: 'manual', cause: 'obstacle', rear: true, brake: false, distance: 1.25, speed: 2 }),
    '01:10 · kézi · lassítás · akadály hátul 1,3 m · 7 km/h');
});

test('the banner: none while the layer is idle, the emergency brake first, then the cause', () => {
  assert.equal(nowText(false, { brake: true, cause: 'car' }), null);
  assert.equal(nowText(true, { brake: true, cause: 'pedestrian' }), 'Vészfékezés');
  assert.equal(nowText(true, { brake: false, cause: 'red' }), 'Piros lámpa: megállítom az autót');
  assert.equal(nowText(true, { brake: false, cause: 'pedestrian' }), 'Lassítok: gyalogos előttünk');
  assert.equal(nowText(true, { brake: false, cause: null }), 'Lassítok: akadály az úton');
  assert.equal(nowText(true, { brake: false, cause: 'lane' }, 14), 'Sávtartás: visszakormányzok a sávba');
  // Reversing (M6.7): the obstacle is behind.
  assert.equal(nowText(true, { brake: false, cause: 'obstacle' }, 2, true), 'Tolatás: akadály mögöttünk');
  assert.equal(nowText(true, { brake: false, cause: 'obstacle' }, 0, true), 'Állok: akadály mögöttünk');
  // Standing and held while the throttle is still down.
  assert.equal(nowText(true, { brake: false, cause: 'car' }, 0.1), 'Állok: autó előttünk');
  assert.equal(nowText(true, { brake: true, cause: 'red' }, 0), 'Piros lámpa: várok');
});
