// Not imported since 2026-12-14: the car park has no time trials box (docs/lobbies-plan.md). Kept for
// the menu, should it want the panel. css/trialpad.css is its style.
//
// The time trials over the car park (owner, 2026-12-11: "it should be a screen on top of your current
// game ... if you drive off it disappears"). Parked in the car park's last box, this panel stands over
// the live picture, with the car park still to be seen all round it: the four tracks, the routes of the
// one picked with their bests, the medals of the route picked and what they pay, and PLAY. Driving off
// closes it (main.js, from carpark.js onParked); PLAY fades to the trial (netrace.js RaceMeet.trial).
//
// The driving keys still drive while it is open, so its own keys are others: Q and E for the track,
// 1 to 3 for the route, Enter to play (they are caught before the game's gear, quick-message and chat
// keys while the panel is open). A gamepad: the d-pad left and right for the track, up and down for
// the route, Y to play. The mouse works on all of it. css/trialpad.css, classes hs-tp.
//
//   new TrialPad({ save, onPlay(routeId), onTrack(trackId), busy() -> bool, sound(name) })
//   open() / close() / isOpen
//   padButton(i) -> true when the panel takes that gamepad button (input.js padClaim)
import { CARS } from './data.js';
import { routeLayout } from './coursekit.js';
import { TRIAL_TRACKS, DEFAULT_ROUTE, trialRoute, trialCourse } from './tracks.js';
import { loadStore, entryFor, medalTimes, medalPrize, MEDALS, fmt } from './trialdata.js';

const ART = 'assets/ui/tracks/', ART_V = 5;      // the same pictures as the Play screen's (meta.js TRACK_ART_V)
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const money = (n) => '$' + Math.round(n).toLocaleString('en-US');
const num = (n) => Math.round(n).toLocaleString('en-US');
const REDUCED = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };

// What does not change: a route's length, a track's road. Worked out once each.
const kmOf = new Map(), factsOf = new Map();
function routeKm(route) {
  if (!kmOf.has(route.id)) kmOf.set(route.id, routeLayout(trialCourse(route.track), route).distance / 1000);
  return kmOf.get(route.id);
}
function trackRoad(id) {
  if (!factsOf.has(id)) {
    const c = trialCourse(id), ex = c.extent;
    let rmin = Infinity;
    for (let x = 0; x < c.length; x += 2) { const k = Math.abs(c.curvature(x)); if (k > 0) rmin = Math.min(rmin, 1 / k); }
    factsOf.set(id, { loop: !!c.loop, length: c.length, climb: ex.y1 - ex.y0, bend: rmin });
  }
  return factsOf.get(id);
}

export class TrialPad {
  constructor({ save, onPlay, onTrack = null, busy = () => false, sound = () => {} }) {
    Object.assign(this, { save, onPlay, onTrack, busy, sound });
    this.isOpen = false;
    this.track = null;
    this.pick = {};                  // track id -> the route picked on it
    const el = this.el = document.createElement('div');
    el.className = 'hs-tp';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-label', 'Time trials');
    el.hidden = true;
    document.body.appendChild(el);
    // A click must not take the keyboard from the road (Space on a focused button would press it).
    el.addEventListener('pointerdown', (e) => e.preventDefault());
    el.addEventListener('click', (e) => this._click(e));
    this._key = (e) => this._onKey(e);
  }

  open() {
    if (this.isOpen) return;
    const sel = trialRoute(loadStore().sel) || trialRoute(DEFAULT_ROUTE);
    this.pick[sel.track] = sel.id;
    this.track = this.track || sel.track;
    this.isOpen = true;
    this.el.hidden = false;
    this._draw();
    this.el.classList.remove('hs-tp--out');
    if (!REDUCED.matches) this.el.animate([{ opacity: 0, transform: 'translate(-50%, -48%) scale(0.985)' }, { opacity: 1, transform: 'translate(-50%, -50%) scale(1)' }], { duration: 220, easing: 'cubic-bezier(.2,.8,.3,1)' });
    addEventListener('keydown', this._key, true);
    this.sound('move');
    if (this.onTrack) this.onTrack(this.track);
  }

  close() {
    if (!this.isOpen) return;
    this.isOpen = false;
    removeEventListener('keydown', this._key, true);
    if (REDUCED.matches) { this.el.hidden = true; return; }
    const a = this.el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 140, easing: 'ease-in' });
    a.onfinish = () => { if (!this.isOpen) this.el.hidden = true; };
  }

  // ------------------------------------------------------------------ choosing

  route() {
    const t = TRIAL_TRACKS.find((x) => x.id === this.track) || TRIAL_TRACKS[0];
    const id = this.pick[t.id];
    return t.routes.find((r) => r.id === id) || t.routes.find((r) => r.id.endsWith('-full')) || t.routes[0];
  }

  setTrack(step) {
    const i = TRIAL_TRACKS.findIndex((x) => x.id === this.track), n = TRIAL_TRACKS.length;
    this.pickTrack(TRIAL_TRACKS[(i + step + n) % n].id);
  }
  pickTrack(id) {
    if (id === this.track) return;
    this.track = id;
    this.sound('move');
    this._draw();
    if (this.onTrack) this.onTrack(id);
  }
  pickRoute(id) {
    if (!this.route() || this.route().id === id) return;
    this.pick[this.track] = id;
    this.sound('move');
    this._draw();
  }
  play() {
    const r = this.route();
    if (!r) return;
    this.sound('select');
    this.onPlay(r.id);
  }

  // ------------------------------------------------------------------ input

  _onKey(e) {
    if (!this.isOpen || e.repeat || this.busy() || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target && e.target.tagName)) return;
    const t = TRIAL_TRACKS.find((x) => x.id === this.track);
    let took = true;
    if (e.code === 'KeyQ') this.setTrack(-1);
    else if (e.code === 'KeyE') this.setTrack(1);
    else if (/^Digit[1-9]$/.test(e.code) && t && t.routes[+e.code.slice(5) - 1]) this.pickRoute(t.routes[+e.code.slice(5) - 1].id);
    else if (e.code === 'Enter' || e.code === 'NumpadEnter') this.play();
    else took = false;
    if (took) { e.preventDefault(); e.stopImmediatePropagation(); }
  }

  // Gamepad (standard mapping): 14/15 d-pad left/right, 12/13 up/down, 3 Y.
  padButton(i) {
    if (!this.isOpen || this.busy()) return false;
    const t = TRIAL_TRACKS.find((x) => x.id === this.track);
    if (i === 14) this.setTrack(-1);
    else if (i === 15) this.setTrack(1);
    else if ((i === 12 || i === 13) && t) {
      const at = t.routes.findIndex((r) => r.id === this.route().id), n = t.routes.length;
      this.pickRoute(t.routes[(at + (i === 13 ? 1 : -1) + n) % n].id);
    } else if (i === 3) this.play();
    else return false;
    return true;
  }

  _click(e) {
    const b = e.target.closest('[data-tp]');
    if (!b) return;
    const v = b.dataset.v;
    if (b.dataset.tp === 'track') this.pickTrack(v);
    else if (b.dataset.tp === 'route') this.pickRoute(v);
    else if (b.dataset.tp === 'play') this.play();
  }

  // ------------------------------------------------------------------ drawing

  _draw() {
    const car = CARS.find((c) => c.id === this.save.carId) || CARS[0], tier = car.tier || 'Street';
    const mi = this.save.settings.units !== 'kmh';
    const dist = (km) => (mi ? `${(km * 0.621371).toFixed(1)} mi` : `${km.toFixed(1)} km`);
    const ht = (m) => (mi ? `${num(m * 3.28084)} ft` : `${num(m)} m`);
    const store = loadStore();
    const track = TRIAL_TRACKS.find((x) => x.id === this.track) || TRIAL_TRACKS[0], route = this.route();
    const rank = (r) => { const e = entryFor(store, r.id, tier); return e ? e.medal | 0 : 0; };

    // the tracks: names across the top of the picture, the one picked underlined; a pip per route in
    // the colour of its best medal
    const tabs = TRIAL_TRACKS.map((t) => `
      <button class="hs-tp__tab${t.id === track.id ? ' hs-tp__tab--on' : ''}" data-tp="track" data-v="${t.id}" tabindex="-1" aria-pressed="${t.id === track.id}">
        <b>${esc(t.name)}</b>
        <span class="hs-tp__pips" aria-hidden="true">${t.routes.map((r) => { const k = rank({ id: r.id }); return `<i${k ? ` class="hs-tp__pip--${MEDALS[k - 1].id}"` : ''}></i>`; }).join('')}</span>
      </button>`).join('');

    const road = trackRoad(track.id);
    const facts = [[road.loop ? 'Lap' : 'Road', dist(road.length / 1000)], ['Climb', ht(road.climb)], ['Tightest bend', ht(road.bend)]]
      .map(([k, v]) => `<li><small>${k}</small> ${v}</li>`).join('');

    const routes = track.routes.map((r, i) => {
      const full = { ...r, track: track.id }, e = entryFor(store, r.id, tier), k = e ? e.medal | 0 : 0, on = r.id === route.id;
      return `<button class="hs-tp__route${on ? ' hs-tp__route--on' : ''}" data-tp="route" data-v="${r.id}" tabindex="-1" role="radio" aria-checked="${on}">
        <span class="hs-tp__n">${i + 1}</span>
        <span class="hs-tp__rname"><b>${esc(r.name)}</b><small>${dist(routeKm(full))} · ${r.laps ? `${r.laps} lap${r.laps === 1 ? '' : 's'}` : `${r.cps.length} checkpoints`}</small></span>
        <span class="hs-tp__best${k ? ` hs-tp__best--${MEDALS[k - 1].id}` : ''}"><small>${k ? MEDALS[k - 1].name : 'Best'}</small><b>${e && e.best > 0 ? fmt(e.best) : '—'}</b></span>
      </button>`;
    }).join('');

    const full = { ...route, track: track.id }, km = routeKm(full), times = medalTimes(route.id, tier), got = rank(route);
    const best = entryFor(store, route.id, tier);
    const note = !(best && best.best > 0) ? 'Set a time and your best run races you as a ghost.'
      : store.ghost === false ? `Best ${fmt(best.best)}. Ghost is off in the settings.`
      : best.gh ? `Best ${fmt(best.best)}. Your ghost races you.` : `Best ${fmt(best.best)}.`;
    const medals = MEDALS.map((m, i) => `
      <li class="hs-tp__medal hs-tp__medal--${m.id}${got > i ? ' hs-tp__medal--got' : ''}">
        <small><i></i>${m.name}</small><b>${times ? fmt(times[i]) : '—'}</b>
        <em>${got > i ? 'Won' : '+' + money(medalPrize(i + 1, km, tier).cash)}</em>
      </li>`).join('');

    this.el.innerHTML = `
      <section class="hs-tp__hero">
        <img src="${ART}${track.id}.webp?v=${ART_V}" alt="" draggable="false" decoding="async" onerror="this.remove()">
        <nav class="hs-tp__tabs" aria-label="Track">${tabs}</nav>
        <div class="hs-tp__about">
          <p class="hs-tp__kick">Time trials<span>${esc(tier)} class</span></p>
          <h2>${esc(track.name)}</h2>
          <p class="hs-tp__blurb">${esc(track.blurb)}</p>
          <ul class="hs-tp__facts">${facts}</ul>
        </div>
      </section>
      <section class="hs-tp__side">
        <h3 class="hs-tp__h">Route</h3>
        <div class="hs-tp__routes" role="radiogroup" aria-label="Route">${routes}</div>
        <h3 class="hs-tp__h">Medals<em>Pay once</em></h3>
        <ol class="hs-tp__medals">${medals}</ol>
        <p class="hs-tp__note">${esc(note)}</p>
        <button class="hs-tp__play" data-tp="play" tabindex="-1"><b>Play</b><span>${esc(route.name)}</span></button>
      </section>
      <footer class="hs-tp__keys"><kbd>Q</kbd><kbd>E</kbd><span>Track</span><kbd>1</kbd><kbd>2</kbd><kbd>3</kbd><span>Route</span><kbd>Enter</kbd><span>Play</span><em>Drive off to close</em></footer>`;
  }
}
