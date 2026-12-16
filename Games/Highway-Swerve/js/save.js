// Player save: cash, owned cars, upgrades, settings. Lives in localStorage
// under one key; cloud.js keeps a copy on the player's Kerro account.
import { CARS, UPGRADES, PAINTS, CRATES, LEGACY_CRATES, START_CASH, upgradePrice, unlockLevel, levelForUpgrades, metresFor, carLevel } from './data.js';
import { SLOTS, partOf, colorOf, partKey, slotFits, tidyFit, fitFor, plateWord } from './parts.js';

export const KEY = 'hs.save.v1';
// Crate version. 2: cars come from car crates, paints from paint crates.
const CRATE_VERSION = 2;
export const DEFAULT_SETTINGS = {
  units: 'mph',          // 'mph' | 'kmh'
  master: 0.8,           // 0..1
  music: 0.5,            // radio volume, 0..1
  radio: 'neon',         // radio station: 'neon' | 'redline' | 'cruise' | 'off' (stations.json ids); kept in step with N (main.js)
  weather: 'dynamic',    // 'dynamic' | 'clear' | 'rain'
  camStyle: 'dynamic',   // 'dynamic' | 'standard'
  vignette: true,
  hud: 'full',           // 'full' | 'low' | 'none'
  quality: 'auto',       // 'auto' | 'low' | 'medium' | 'high'
  shadows: true,
  timeOfDay: 'cycle',    // 'cycle' | 'day' | 'sunset' | 'night'
  traffic: 'normal',     // 'light' | 'normal' | 'heavy'
  gearbox: 'auto',       // 'auto' | 'manual' (E and Q shift)
  chat: true,            // what the others on the highway say (chat.js)
  calls: true,           // Race invites: the blue sign while a race is called (calls.js)
};

function fresh() {
  const first = CARS[0];
  return {
    v: 1,
    cv: CRATE_VERSION,
    cash: START_CASH,
    carId: first.id,
    cars: { [first.id]: { paint: first.paint, up: {} } },
    paints: {},            // paint id -> true once bought
    parts: {},             // parts.js partKey -> true once bought; a part is the player's on every car
    word: '',              // the words on the plates; '' for the car's own name
    carUps: [],            // car levels gained while driving ({ car, from, to }), waiting for the garage to celebrate them
    settings: { ...DEFAULT_SETTINGS },
    stats: { distance: 0, bestMult: 1, bestStreak: 0, topSpeed: 0, earned: 0, runs: 0, races: 0, raceWins: 0, boards: 0 },
    // Progression (see progress.js).
    level: 1, xp: 0,
    levelUps: [],          // levels gained while driving, waiting for the garage to celebrate them
    freeRolls: {},         // crate id (CRATES) -> free rolls held
    boost: 0,              // seconds of 2x cash left, counted only while driving
    login: { last: null, day: 0, claimed: false },
    challenges: { day: null, dayProg: {}, dayDone: {}, week: null, weekProg: {}, weekDone: {} },
  };
}

export class Save {
  constructor() {
    this.data = fresh();
    this.listeners = new Set();
    try {
      const raw = localStorage.getItem(KEY);
      if (raw) this.merge(JSON.parse(raw));
    } catch (e) { /* unreadable save: start fresh */ }
  }

  merge(d) {
    if (!d || d.v !== 1) return;
    const base = fresh();
    this.data = {
      ...base, ...d,
      settings: { ...base.settings, ...(d.settings || {}) },
      stats: { ...base.stats, ...(d.stats || {}) },
      cars: { ...base.cars, ...(d.cars || {}) },
      paints: { ...(d.paints || {}) },
      parts: d.parts && typeof d.parts === 'object' && !Array.isArray(d.parts) ? { ...d.parts } : {},
      word: plateWord(d.word),
      carUps: Array.isArray(d.carUps) ? d.carUps.filter((u) => u && typeof u.car === 'string') : [],
      freeRolls: { ...(d.freeRolls || {}) },
      login: { ...base.login, ...(d.login || {}) },
      challenges: { ...base.challenges, ...(d.challenges || {}) },
      levelUps: Array.isArray(d.levelUps) ? d.levelUps : [],
    };
    if (!CARS.some((c) => c.id === this.data.carId) || !this.data.cars[this.data.carId]) {
      this.data.carId = base.carId;
    }
    this.migrate(d);
  }

  // Saves from before the crates were split (no `cv`) held free rolls for the
  // old mixed crates. Each becomes a roll of the car crate of the same tier
  // (LEGACY_CRATES); an id nothing knows becomes a Street Car Crate roll, so
  // nothing held is lost. Owned cars, paints and upgrades need no change.
  migrate(d) {
    const data = this.data;
    if ((d.cv || 0) < 2) {
      const rolls = {};
      for (const [id, n] of Object.entries(data.freeRolls)) {
        const count = Math.max(0, Math.floor(Number(n) || 0));
        if (!count) continue;
        const to = LEGACY_CRATES[id] || (CRATES.some((c) => c.id === id) ? id : CRATES.find((c) => c.kind === 'car').id);
        rolls[to] = (rolls[to] || 0) + count;
      }
      data.freeRolls = rolls;
    }
    data.cv = CRATE_VERSION;
    // Car levels (data.js UNLOCKS): a car in a save from before them has been driven at least as
    // far as the upgrades it has need, so none of them is ever out of its reach.
    for (const st of Object.values(data.cars)) {
      if (!st || typeof st !== 'object') continue;
      if (!st.up || typeof st.up !== 'object') st.up = {};
      const need = metresFor(levelForUpgrades(st.up));
      if (!(Number.isFinite(st.metres) && st.metres >= need)) st.metres = need;
    }
  }

  write() {
    try { localStorage.setItem(KEY, JSON.stringify(this.data)); } catch (e) { /* storage full or blocked */ }
    for (const fn of this.listeners) fn(this.data);
  }

  onChange(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }

  get cash() { return this.data.cash; }
  get settings() { return this.data.settings; }
  get carId() { return this.data.carId; }
  owns(carId) { return !!this.data.cars[carId]; }
  carState(carId) { return this.data.cars[carId] || null; }
  upgradeLevel(carId, trackId) { const c = this.data.cars[carId]; return c ? (c.up[trackId] || 0) : 0; }
  // Car levels: how far a car has been driven, and its level (data.js carLevel).
  carMetres(carId) { const c = this.data.cars[carId]; return (c && c.metres) || 0; }
  carLevel(carId) { return carLevel(this.carMetres(carId)); }
  // Parts (parts.js). The fit of a car, with anything the game no longer has taken out.
  carFit(carId) { const c = this.data.cars[carId]; return c ? fitFor(c.fit, CARS.find((x) => x.id === carId)) : {}; }
  get word() { return this.data.word || ''; }
  ownsPart(slot, id) { return this.data.parts[partKey(slot, id)] === true; }
  ownsPaint(paintId) { const p = PAINTS.find((x) => x.id === paintId); return !!p && (p.price === 0 || !!this.data.paints[paintId]); }

  addCash(n) { this.data.cash = Math.max(0, Math.round(this.data.cash + n)); this.write(); }

  setSetting(key, value) { this.data.settings[key] = value; this.write(); }

  // Each action returns { ok: true } or { ok: false, reason }. Cars are not
  // sold in the game: they come out of car crates (progress.js) and land here
  // through grantCar. buyCar is kept only for the browser check scripts
  // (tools/browser, the agents' setup scripts), which call it to stock a
  // garage; no screen calls it (tests/highway-swerve.test.cjs checks that).
  buyCar(carId) {
    const car = CARS.find((c) => c.id === carId);
    if (!car) return { ok: false, reason: 'No such car.' };
    if (this.owns(carId)) return { ok: false, reason: 'Already owned.' };
    if (this.data.cash < car.price) return { ok: false, reason: 'Not enough cash.' };
    this.data.cash -= car.price;
    this.data.cars[carId] = { paint: car.paint, up: {} };
    this.data.carId = carId;
    this.write();
    return { ok: true };
  }

  selectCar(carId) {
    if (!this.owns(carId)) return { ok: false, reason: 'Not owned.' };
    this.data.carId = carId;
    this.write();
    return { ok: true };
  }

  buyUpgrade(carId, trackId) {
    const car = CARS.find((c) => c.id === carId);
    const track = UPGRADES.find((t) => t.id === trackId);
    const state = this.data.cars[carId];
    if (!car || !track || !state) return { ok: false, reason: 'Not owned.' };
    const next = (state.up[trackId] || 0) + 1;
    if (next >= track.levels.length) return { ok: false, reason: 'Fully upgraded.' };
    const need = unlockLevel(trackId, next);
    if (carLevel(state.metres) < need) return { ok: false, reason: `Drive this car to level ${need} first.`, need };
    const price = upgradePrice(car, track, next);
    if (this.data.cash < price) return { ok: false, reason: 'Not enough cash.' };
    this.data.cash -= price;
    state.up[trackId] = next;
    this.write();
    return { ok: true };
  }

  setPaint(carId, paintId) {
    const paint = PAINTS.find((p) => p.id === paintId);
    const state = this.data.cars[carId];
    if (!paint || !state) return { ok: false, reason: 'Not owned.' };
    if (!this.ownsPaint(paintId)) {
      if (paint.crate) return { ok: false, reason: 'Only found in crates.' };
      if (this.data.cash < paint.price) return { ok: false, reason: 'Not enough cash.' };
      this.data.cash -= paint.price;
      this.data.paints[paintId] = true;
    }
    state.paint = paint.hex;
    state.finish = paint.finish || 'gloss';
    this.write();
    return { ok: true };
  }

  // Put a part on a car (id null: take it off, back to how the car came), buying it first if it
  // is not the player's yet. color: one of the slot's, free; kept as it is when not given.
  setPart(carId, slotId, id, color) {
    const slot = SLOTS.find((s) => s.id === slotId);
    const car = CARS.find((c) => c.id === carId);
    const state = this.data.cars[carId];
    if (!slot || !car || !state) return { ok: false, reason: 'Not owned.' };
    if (!slotFits(slot, car)) return { ok: false, reason: `The ${car.name} cannot have that.` };
    const fit = tidyFit(state.fit);
    if (!id) {
      delete fit[slotId]; delete fit[slotId + 'Color'];
      state.fit = fit;
      this.write();
      return { ok: true, bought: false };
    }
    const part = partOf(slotId, id);
    if (!part) return { ok: false, reason: 'No such part.' };
    const bought = !this.ownsPart(slotId, id);
    if (bought) {
      if (this.data.cash < part.price) return { ok: false, reason: 'Not enough cash.' };
      this.data.cash -= part.price;
      this.data.parts[partKey(slotId, id)] = true;
    }
    fit[slotId] = id;
    if (slot.colors) fit[slotId + 'Color'] = colorOf(slotId, color || fit[slotId + 'Color']).id;
    state.fit = fit;
    this.write();
    return { ok: true, bought };
  }

  // The words on the plates of every car. '' puts the cars' own names back.
  setWord(text) {
    this.data.word = plateWord(text);
    this.write();
    return this.data.word;
  }

  // Prizes: no charge.
  grantPaint(paintId) { this.data.paints[paintId] = true; this.write(); }
  grantCar(carId) {
    const car = CARS.find((c) => c.id === carId);
    if (!car || this.owns(carId)) return false;
    this.data.cars[carId] = { paint: car.paint, up: {} };
    this.write();
    return true;
  }

  // earned: cash from every streak in the run. bestStreak: the largest single streak.
  recordRun({ distance = 0, bestMult = 1, earned = 0, bestStreak = 0, topSpeed = 0 }) {
    const s = this.data.stats;
    s.distance += distance;
    s.bestMult = Math.max(s.bestMult, bestMult);
    s.bestStreak = Math.max(s.bestStreak, bestStreak);
    s.topSpeed = Math.max(s.topSpeed, topSpeed);
    s.earned += earned;
    this.write();
  }
}
