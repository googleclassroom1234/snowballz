// Time trials (2026-12-06): one car against the clock on a route of a trial venue (tracks.js; first the pass, pass.js,
// passcourse.js). A countdown on the line, checkpoints with splits against the best run, a
// finish with a medal per car tier, a ghost of the best run, and a results screen.
//
// main.js drives it:
//   start({ route, layout, car, tier, world, back })  on the line; holding stays true through the countdown (back: the label of the way out)
//   update(dt, v)                         every physics step (v.z: s along the route's track space)
//   frame(dt, view)                       every frame, for the HUD (view: { camera, world, pose, units, vehicle })
//   events                                drained by main.js each frame
//   cancel()                              the run is abandoned (garage, restart)
//   ghostAt(out)                          where the ghost car is now ({ s, lat, yaw, speed, car, alpha }) or null
//   ghostSwitch                           { show(), on(), set(on) } for the pause menu's Ghost row
// Events: { type: 'count', n } | { type: 'go' } | { type: 'checkpoint', i, time, delta }
//         | { type: 'finish', time, best, medal, prize, xp } | { type: 'retry' } | { type: 'end' }
//
// On a closed circuit (the street circuit) a route runs laps: the layout's checkpoints are each
// lap's sector points and the lap lines (layout.marks says which), and the HUD counts the laps.
//
// Bests, splits, medals and ghosts per route and car tier live in localStorage 'hs.tt.v1'
// (trialdata.js). Medal times and prizes are trialdata.js too; the HUD is trialhud.js.

import { CARS } from './data.js';
import {
  GHOST_HZ, medalTimes, medalFor, payout, targetFor, loadStore, writeStore, entryFor, announceStore,
  encodeGhost, decodeGhost, ghostSample, fmt,
} from './trialdata.js';
import { TrialHud } from './trialhud.js';

export { fmt };

const COUNT = 3;
const RESULTS_AFTER = 1.1;      // seconds after the line before the results come up
const STOP_DECEL = 11;          // m/s2: the car is brought to a stop after the finish
const MAX_GHOST = 60 * 20 * GHOST_HZ;   // samples: a 20-minute run at most

export class TimeTrial {
  constructor({ save = null, root = null, audio = null } = {}) {
    this.save = save; this.root = root; this.audio = audio;
    this.active = false;
    this.phase = 'off';
    this.time = 0;
    this.route = null; this.layout = null;
    this.events = [];
    this.store = loadStore();
    this.hud = root && typeof document !== 'undefined' ? new TrialHud(root, {
      retry: () => this._push('retry'),
      garage: () => this._push('end'),
      ghost: () => { this.setGhost(!this.ghostOn); this._sound('select'); return this.ghostOn; },
      move: () => this._sound('move'),
    }) : null;
    // The pause menu's row (menu.js): shown only during a trial.
    this.ghostSwitch = { show: () => this.active, on: () => this.ghostOn, set: (on) => this.setGhost(on) };
    this._p = {};
    this._proj = { x: 0, y: 0, foot: 0, d: 0, label: '' };
    this._w = {};
  }

  get holding() { return this.active && this.phase === 'count'; }
  // After the finish the car is braked to a stop (update()) and the results are up.
  get stopping() { return this.active && this.phase === 'done'; }
  get ghostOn() { return this.store.ghost !== false; }

  setGhost(on) {
    this.store = loadStore();                // what the Play screen wrote since (its route choice)
    this.store.ghost = !!on;
    writeStore(this.store);
  }

  // lobby: run with other players (docs/lobbies-plan.md): the lights go out when the server says
  // (goIn), and there is no results screen of its own (netrace.js shows who came where).
  start({ route, layout, car = null, tier = 'Street', world = null, back = 'Garage', lobby = false }) {
    this.lobby = !!lobby;
    this.route = route; this.layout = layout; this.car = car; this.tier = tier; this.world = world;
    if (this.hud) this.hud.backLabel = back;          // where the results screen's last button goes: 'Garage' or 'Car park'
    this.store = loadStore();
    const e = entryFor(this.store, route.id, tier);
    this.entry = e;
    this.best = e && e.best > 0 ? e.best : null;
    this.bestSplits = e && Array.isArray(e.splits) ? e.splits : null;
    this.earned = e ? e.medal | 0 : 0;
    this.times = medalTimes(route.id, tier);
    this.ghost = e && e.gh ? decodeGhost(e.gh) : null;
    this.active = true;
    this.phase = 'count';
    this.count = COUNT + 0.6;
    this.lastN = COUNT + 1;
    this.time = 0;
    this.after = 0;
    this.ended = false;
    this.next = 0;                  // the next checkpoint (layout.checkpoints index)
    this.splits = [];
    this.prevZ = layout.start;
    this.rec = [];                  // ghost samples: s from the start, lat, yaw, speed
    this.recPrev = null;
    this.events.length = 0;
    this.result = null;
    this.routeName = route.name;
    this.lapStart = 0;              // the clock when the current lap began
    if (this.hud) this.hud.start({ routeName: route.name, tier, best: this.best, laps: layout.laps || 0 });
    this._board();
  }

  // A lobby's run: the lights go out in `left` seconds (the server's clock). Held on the line until the
  // countdown's own length is left. Each frame until the start.
  goIn(left) {
    if (!this.active || this.phase !== 'count') return;
    this.count = Math.min(left, COUNT + 0.6);
  }

  update(dt, v) {
    if (!this.active) return;
    if (this.phase === 'count') {
      this.count -= dt;
      const n = Math.ceil(this.count);
      if (n < this.lastN && n >= 1 && n <= COUNT) { this.events.push({ type: 'count', n }); if (this.hud) this.hud.count(n); }
      this.lastN = n;
      if (this.count <= 0) {
        this.phase = 'run';
        this.prevZ = v.z;
        this.recPrev = [v.z - this.layout.start, v.lat, v.yaw, v.speed];
        this.rec.push(...this.recPrev);
        this.recK = 1;                // the next sample's index (sample 0 is GO)
        this.events.push({ type: 'go' });
        if (this.hud) this.hud.count(0);
      }
      return;
    }
    if (this.phase === 'done') {
      this.after += dt;
      this._brake(dt, v);
      if (!this.result && !this.lobby && this.after >= RESULTS_AFTER) this._showResults();
      return;
    }
    if (this.phase !== 'run') return;
    const t0 = this.time;
    this.time += dt;
    this._record(t0, dt, v);
    const cps = this.layout.checkpoints, z0 = this.prevZ, z1 = v.z;
    // where between the two steps the line was crossed: the time to the millisecond
    const cross = (s) => t0 + dt * Math.min(1, Math.max(0, (s - z0) / Math.max(1e-6, z1 - z0)));
    while (this.next < cps.length && z1 >= cps[this.next]) {
      const t = cross(cps[this.next]);
      const b = this.bestSplits && this.bestSplits[this.next];
      const delta = b > 0 ? t - b : null;
      this.splits.push(t);
      const mk = this.layout.marks && this.layout.marks[this.next];
      const lap = mk && mk.sector === 0 ? { n: mk.lap, time: t - this.lapStart } : null;
      this.events.push({ type: 'checkpoint', i: this.next, time: t, delta, lap });
      if (this.hud) this.hud.split({ i: this.next, n: cps.length, time: t, delta, label: this.cpLabel(this.next), short: this.cpLabel(this.next, true), lap, laps: this.layout.laps });
      if (lap) this.lapStart = t;
      this.next++;
    }
    if (z1 >= this.layout.finish) this._finish(cross(this.layout.finish), v);
    this.prevZ = z1;
  }

  // What checkpoint i is called: 'Checkpoint 2/5' on a road; on a circuit 'Sector 1' or 'Lap 2/3'
  // (the line that starts that lap); one lap: 'Sector 2'. short: for the results table ('L1 S2', 'Lap 1', 'S2').
  cpLabel(i, short = false) {
    const L = this.layout, mk = L && L.marks && L.marks[i];
    if (!mk) return short ? `CP ${i + 1}` : `Checkpoint ${i + 1}/${L ? L.checkpoints.length : 0}`;
    if (mk.sector === 0) return short ? `Lap ${mk.lap}` : `Lap ${mk.lap + 1}/${L.laps}`;
    if (L.laps === 1) return short ? `S${mk.sector}` : `Sector ${mk.sector}`;
    return short ? `L${mk.lap} S${mk.sector}` : `Lap ${mk.lap} · Sector ${mk.sector}`;
  }
  // The lap the car is on (1..laps), or 0 off a circuit.
  get lap() {
    const L = this.layout;
    if (!L || !L.laps) return 0;
    let n = 1;
    for (let i = 0; i < this.next; i++) if (L.marks[i].sector === 0) n++;
    return Math.min(n, L.laps);
  }

  // ------------------------------------------------------------ the finish

  _finish(time, v) {
    this.time = time;
    this.phase = 'done'; this.after = 0; this.ended = false;
    this.rec.push(this.layout.finish - this.layout.start, v.lat, v.yaw, v.speed);
    const km = this.layout.distance / 1000;
    const rank = medalFor(time, this.times);
    this.store = loadStore();
    const R = this.store.r[this.route.id] || (this.store.r[this.route.id] = {});
    const prev = R[this.tier] || { best: 0, car: null, splits: [], medal: 0, paid: 0 };
    const pay = payout(rank, prev.paid | 0, km, this.tier);
    const newBest = !(prev.best > 0) || time < prev.best;
    const splits = [...this.splits, time];
    const e = { ...prev, medal: Math.max(prev.medal | 0, rank), paid: pay.paid };
    if (newBest) {
      Object.assign(e, { best: time, car: this.car ? this.car.id : null, splits, at: new Date().toISOString().slice(0, 10) });
      if (this.rec.length / 4 <= MAX_GHOST) e.gh = encodeGhost(this.rec, { car: this.car ? this.car.model || this.car.id : null });
      else delete e.gh;                       // the old ghost was a slower run
    }
    R[this.tier] = e;
    writeStore(this.store, globalThis.localStorage, { route: this.route.id, tier: this.tier });
    announceStore();                          // js/cloud.js sends the new result to the account
    this.entry = e;
    this.best = e.best; this.earned = e.medal | 0;
    if (this.hud) this.hud.setBest(e.best);
    this.result = null;
    this.summary = {
      routeName: this.route.name, tier: this.tier, time, prevBest: prev.best > 0 ? prev.best : null, best: e.best, newBest,
      medal: rank, times: this.times, earnedBefore: prev.medal | 0, cash: pay.cash, xp: pay.xp,
      splits, bestSplits: prev.best > 0 && Array.isArray(prev.splits) && prev.splits.length === splits.length ? prev.splits : null,
      labels: this.layout.checkpoints.map((_, i) => this.cpLabel(i, true)),
      lastLap: this.layout.laps ? time - this.lapStart : null,
    };
    this.events.push({ type: 'finish', time, best: e.best, medal: rank, prize: pay.cash, xp: pay.xp, newBest });
    if (newBest) this._board();
  }

  _showResults() {
    this.result = this.summary;
    if (this.hud) this.hud.results({ ...this.summary, ghost: this.ghostOn });
  }

  // Brought to a stop in its lane after the line.
  _brake(dt, v) {
    const sp = Math.hypot(v.vx, v.vz);
    if (sp > 0.01) { const k = Math.max(0, sp - STOP_DECEL * dt) / sp; v.vx *= k; v.vz *= k; }
    else { v.vx = 0; v.vz = 0; }
    const hold = Math.exp(-3 * dt);
    v.vx *= hold;
    v.yaw *= hold;
    if (v.yawRate !== undefined) v.yawRate *= hold;
  }

  _push(type) {
    if (!this.active) return;
    this._sound('select');
    if (this.hud) this.hud.results(null);
    this.events.push({ type });
  }

  _sound(kind) { if (this.audio) this.audio.play('ui', { kind }); }

  // The big screens by the start and the finish: this route's best for this tier.
  _board() {
    const w = this.world;
    if (!w || !w.setBoard) return;
    const e = this.entry, car = e && e.car ? CARS.find((c) => c.id === e.car) : null;
    const rank = e ? e.medal | 0 : 0;
    try {
      w.setBoard({
        title: `${this.route.name} · ${this.tier}`,
        time: e && e.best > 0 ? fmt(e.best) : '--:--.---',
        car: car ? car.name : '',
        note: e && e.best > 0 ? (rank ? ['Bronze', 'Silver', 'Gold', 'Dev'][rank - 1] + ' medal' : 'No medal yet') : 'Set the first time',
      });
    } catch (err) { console.warn('[trial] board', err); }
  }

  // ------------------------------------------------------------ the ghost

  // Samples at GHOST_HZ between the last step (t0) and this one, interpolated.
  _record(t0, dt, v) {
    const a = this.recPrev, b = [v.z - this.layout.start, v.lat, v.yaw, v.speed];
    if (this.rec.length / 4 <= MAX_GHOST) {
      for (let t = this.recK / GHOST_HZ; t <= this.time + 1e-9; t = ++this.recK / GHOST_HZ) {
        const f = (t - t0) / dt;
        let dy = b[2] - a[2]; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
        this.rec.push(Math.max(0, a[0] + (b[0] - a[0]) * f), a[1] + (b[1] - a[1]) * f, a[2] + dy * f, a[3] + (b[3] - a[3]) * f);
      }
    }
    this.recPrev = b;
  }

  // Where the best run's car is now, in the route's track space, or null (none, switched off,
  // before GO or past its end). alpha fades it out near the player's car.
  ghostAt(out = this._g || (this._g = {}), vehicle = null) {
    if (!this.active || !this.ghost || !this.ghostOn || this.phase === 'count') return null;
    const t = this.phase === 'done' ? this.time + this.after : this.time;
    const g = ghostSample(this.ghost, t, out);
    if (!g) return null;
    out.z = this.layout.start + g.s;
    out.model = this.ghost.car;
    const d = vehicle ? Math.hypot(out.z - vehicle.z, out.lat - vehicle.lat) : 99;
    out.alpha = Math.min(1, Math.max(0, (d - 3) / 9));
    return out;
  }

  // ------------------------------------------------------------ the HUD

  frame(dt, view = {}) {
    if (!this.hud || !this.active) return;
    const v = view.vehicle;
    const target = this.phase === 'count' ? targetFor(0, this.times, this.earned) : targetFor(this.time, this.times, this.earned);
    let marker = null;
    if (v && view.camera && view.world && this.phase !== 'done') {
      const cps = this.layout.checkpoints, last = this.next >= cps.length;
      const s = last ? this.layout.finish : cps[this.next];
      const d = s - v.z;
      if (d > 0 && d < 900) marker = this._project(view.camera, view.world, s, d, last ? 'Finish' : this.cpLabel(this.next));
    }
    this.hud.frame({ time: this.phase === 'count' ? 0 : this.time, target, marker, units: view.units, done: this.phase === 'done', lap: this.lap });
  }

  // A course point to the screen: the label 7 m over the road, the pole's foot on it.
  _project(camera, world, s, d, label) {
    const o = world.toWorld(s, 0, this._w);
    const top = this._ndc(camera, o.x, o.y + 7, o.z, this._p), foot = top && this._ndc(camera, o.x, o.y, o.z, this._f || (this._f = {}));
    if (!top || !foot) return null;
    const P = this._proj;
    P.x = top.x; P.y = top.y; P.foot = foot.y; P.d = d; P.label = label;
    if (Math.abs(P.x) > 0.97 || P.y < -1.3 || P.y > 1.6) return null;      // off the side: hidden, not cut in half
    return P;
  }

  _ndc(camera, x, y, z, r) {
    const m = camera.matrixWorldInverse.elements, p = camera.projectionMatrix.elements;
    const cx = m[0] * x + m[4] * y + m[8] * z + m[12], cy = m[1] * x + m[5] * y + m[9] * z + m[13], cz = m[2] * x + m[6] * y + m[10] * z + m[14];
    if (cz > -0.5) return null;                // behind the camera
    const X = p[0] * cx + p[4] * cy + p[8] * cz + p[12], Y = p[1] * cx + p[5] * cy + p[9] * cz + p[13], W = p[3] * cx + p[7] * cy + p[11] * cz + p[15];
    if (W <= 0) return null;
    r.x = X / W; r.y = Y / W; return r;
  }

  cancel() {
    this.active = false; this.phase = 'off';
    if (this.hud) this.hud.show(false);
  }
}
