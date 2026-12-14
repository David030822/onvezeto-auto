// The guardian's intervention log on the HUD (M6.3, #106): a line over the view while the safety
// layer is acting on the controls, and the last few interventions under it, fading out after a
// while. Fed from the event log's 'safety' entries (sim/events.js) and, every frame, from whether
// the layer is acting now. Course link (vv5): an augmented-reality overlay on the Milgram
// continuum, like the HUD boxes; the line says what the system does, not only what it sees.
//
// The DOM nodes are made once; a frame changes text only when the state changed, from fixed
// strings, so the frame loop allocates nothing.

/** Hungarian names of the layer's causes (safety.js out.cause). */
export const CAUSES = Object.freeze({ obstacle: 'akadály', car: 'autó', pedestrian: 'gyalogos', red: 'piros lámpa', lane: 'sávvonal', signal: 'lámpás csomópont', takeover: 'letért a sávról', rescue: 'letért a sávról' });
const NOW = Object.freeze({
  brake: 'Vészfékezés',
  red: 'Piros lámpa: megállítom az autót',
  obstacle: 'Lassítok: akadály az úton',
  car: 'Lassítok: autó előttünk',
  pedestrian: 'Lassítok: gyalogos előttünk',
  lane: 'Sávtartás: visszakormányzok a sávba',
  rear: 'Tolatás: akadály mögöttünk',
  signal: 'Lámpás csomópont: még nem láttam zöldet',
  takeover: 'Biztonsági vezető: visszaviszem a sávba',
});

// Standing, held by the guardian while the throttle is down.
const HOLD = Object.freeze({
  red: 'Piros lámpa: várok',
  obstacle: 'Állok: akadály az úton',
  car: 'Állok: autó előttünk',
  pedestrian: 'Állok: gyalogos előttünk',
  rear: 'Állok: akadály mögöttünk',
  signal: 'Lámpás csomópont: zöldre várok',
  takeover: 'Biztonsági vezető: átvettem a kormányt',
});

export const GUARD_LOG = Object.freeze({ rows: 4, fadeAfter: 8, hideAfter: 20, holdNow: 0.4, standing: 0.5 });

/** One log line for a 'safety' event (sim/events.js), e.g. "01:23 · kézi · vészfék · autó 6,2 m · 38 km/h". */
export function entryText(e) {
  const t = Math.max(0, Math.floor(e.t)), mm = String(Math.floor(t / 60)).padStart(2, '0'), ss = String(t % 60).padStart(2, '0');
  const who = e.driver === 'manual' ? 'kézi' : e.driver === 'net' ? 'háló' : '';
  const what = e.brake ? 'vészfék' : e.cause === 'red' ? 'megállás' : e.cause === 'lane' ? 'sávtartás'
    : e.cause === 'takeover' ? 'átvétel' : e.cause === 'rescue' ? 'visszahelyezés' : 'lassítás';
  // A lane nudge (M6.4) names the lane's edge (a line or the kerb) and the distance left to it;
  // the network's safety driver and rescues (M6.9) how far off the route the car was.
  const cause = e.cause === 'lane' ? (e.side < 0 ? 'bal sávszél' : 'jobb sávszél') : e.cause === 'rescue' && e.stall ? 'elakadt' : CAUSES[e.cause] || 'akadály';
  const where = `${cause}${e.rear ? ' hátul' : ''}${Number.isFinite(e.distance) ? ` ${e.distance.toFixed(1).replace('.', ',')} m` : ''}`;
  const kmh = Number.isFinite(e.speed) ? ` · ${Math.round(e.speed * 3.6)} km/h` : '';
  return `${mm}:${ss} · ${who ? `${who} · ` : ''}${what} · ${where}${kmh}`;
}

/** Which banner line fits the layer's output now and the car's speed (m/s), or null when it is not acting. */
export function nowText(acting, out, speed = Infinity, rear = false) {
  if (!acting) return null;
  if (Math.abs(speed) < GUARD_LOG.standing) return rear ? HOLD.rear : HOLD[out.cause] || HOLD.obstacle;
  if (out.brake) return NOW.brake;
  if (rear) return NOW.rear;
  return NOW[out.cause] || NOW.obstacle;
}

export class GuardLog {
  /** @param {HTMLElement} root  holds a `.guard-now` element and an `ol` */
  constructor(root, o = GUARD_LOG) {
    this.root = root;
    this.o = o;
    this.nowEl = root.querySelector('.guard-now');
    this.list = root.querySelector('ol');
    this.items = [];
    for (let i = 0; i < o.rows; i++) {
      const li = document.createElement('li');
      li.hidden = true;
      this.list.appendChild(li);
      this.items.push({ li, t: -Infinity });
    }
    this.shownNow = null;
    this.last = -Infinity;             // sim time of the newest entry
    this.visible = false;
    this.count = 0;
    root.hidden = true;
  }

  /** A 'safety' event: newest on top, the oldest row reused. */
  add(e) {
    const last = this.items.pop();
    last.li.textContent = entryText(e);
    last.li.hidden = false;
    last.li.classList.remove('old');
    last.t = e.t;
    this.items.unshift(last);
    this.list.insertBefore(last.li, this.list.firstChild);
    this.last = e.t;
    this.count++;
  }

  /** Every frame: the banner while the layer acts, fading rows, and the panel hidden when idle. */
  update(t, acting, out, speed, rear = false) {
    const text = nowText(acting, out, speed, rear);
    if (text !== this.shownNow) {
      this.shownNow = text;
      this.nowEl.textContent = text || '';
      this.nowEl.hidden = !text;
      this.nowEl.classList.toggle('brake', text === NOW.brake);
    }
    for (const it of this.items) {
      if (!it.li.hidden && t - it.t > this.o.fadeAfter && !it.li.classList.contains('old')) it.li.classList.add('old');
    }
    const visible = !!text || t - this.last < this.o.hideAfter;
    if (visible !== this.visible) { this.visible = visible; this.root.hidden = !visible; }
  }

  /** What the panel shows, for tests. */
  snapshot() {
    return { visible: this.visible, now: this.shownNow, rows: this.items.filter((it) => !it.li.hidden).map((it) => it.li.textContent), count: this.count };
  }
}
