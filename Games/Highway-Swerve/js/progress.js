// Progression: player level, daily and weekly challenges, the login track,
// the 2x cash boost, and crates. Logic only: reads and writes the Save, draws
// nothing. The interface asks it what to show; the game feeds it what happened.
import {
  CARS, PAINTS, RARITIES, CRATES, carRarity, DUPLICATE_CASH, PAINT_DUPLICATE_SHARE, BOOST_SECONDS,
  xpForLevel, levelReward, LOGIN_REWARDS, DAILY_CHALLENGES, WEEKLY_CHALLENGES, LOW_CARS,
  carLevel, openedAt,
} from './data.js';

const DAY = 86400000;

// Local calendar day as 'YYYY-MM-DD'.
export function dayKey(date) {
  const p = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}`;
}
// The Monday that starts the local week, as a day key.
function weekKey(date) {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return dayKey(d);
}
function hash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
// Deterministic pick of `n` items for a period key, so every reload of the
// same day shows the same challenges.
function pick(pool, n, key) {
  const scored = pool.map((c) => ({ c, k: hash(key + ':' + c.id) }));
  scored.sort((a, b) => a.k - b.k);
  return scored.slice(0, n).map((x) => x.c);
}
const money = (n) => '$' + Math.round(n).toLocaleString('en-US');

export function rewardText(reward) {
  if (reward.cash) return money(reward.cash);
  if (reward.roll) return 'Free ' + (CRATES.find((c) => c.id === reward.roll) || {}).name;
  if (reward.boost) return '2x cash, 10 min';
  return '';
}

export class Progress {
  // now: () => Date, injectable for tests.
  constructor(save, now = () => new Date()) {
    this.save = save;
    this.now = now;
    this.random = Math.random;
    this.dirty = false;
    this.rollPeriods();
  }

  get d() { return this.save.data; }

  // ------------------------------------------------------------ rewards

  grant(reward) {
    const d = this.d;
    if (reward.cash) d.cash += reward.cash;
    if (reward.roll) d.freeRolls[reward.roll] = (d.freeRolls[reward.roll] || 0) + 1;
    if (reward.boost) d.boost += BOOST_SECONDS * reward.boost;
  }

  // ------------------------------------------------------------ level

  get level() { return this.d.level; }
  get xpNeeded() { return xpForLevel(this.d.level); }
  get xpFraction() { return Math.min(1, this.d.xp / this.xpNeeded); }

  // Returns the levels gained, each { level, reward, text }. Rewards are
  // granted here; the garage shows them later through takeLevelUps().
  addXp(n) {
    const d = this.d, gained = [];
    d.xp += Math.max(0, n);
    while (d.xp >= xpForLevel(d.level)) {
      d.xp -= xpForLevel(d.level);
      d.level++;
      const reward = levelReward(d.level);
      this.grant(reward);
      const up = { level: d.level, reward, text: [reward.cash ? money(reward.cash) : '', reward.roll ? rewardText({ roll: reward.roll }) : ''].filter(Boolean).join(' + ') };
      gained.push(up); d.levelUps.push(up);
    }
    this.dirty = true;
    if (gained.length) this.flush();
    return gained;
  }

  takeLevelUps() {
    const list = this.d.levelUps;
    if (!list.length) return [];
    this.d.levelUps = [];
    this.save.write();
    return list;
  }

  // ------------------------------------------------------------ car levels

  // The car has been driven this much further (data.js "car levels"). Returns the levels it
  // gained, each { car, name, level, opened: ['Turbo', ...] }; the garage celebrates them later
  // through takeCarUps().
  drove(carId, metres) {
    const st = this.d.cars[carId];
    if (!st || !(metres > 0)) return [];
    const before = carLevel(st.metres);
    st.metres = (st.metres || 0) + metres;
    this.dirty = true;
    const now = carLevel(st.metres);
    if (now <= before) return [];
    const name = (CARS.find((c) => c.id === carId) || {}).name || '';
    const gained = [];
    for (let level = before + 1; level <= now; level++) gained.push({ car: carId, name, level, opened: openedAt(level).map((o) => o.track.name) });
    const ups = this.d.carUps || (this.d.carUps = []);
    const waiting = ups.find((u) => u.car === carId);
    if (waiting) waiting.to = now; else ups.push({ car: carId, from: before, to: now });
    this.flush();
    return gained;
  }

  // The car levels gained since the garage was last open, one entry a car:
  // { car, name, from, to, opened: ['Turbo Stage 1', ...] }.
  takeCarUps() {
    const list = this.d.carUps || [];
    if (!list.length) return [];
    this.d.carUps = [];
    this.save.write();
    return list.map((u) => {
      const car = CARS.find((c) => c.id === u.car), opened = [];
      for (let level = u.from + 1; level <= u.to; level++) for (const o of openedAt(level)) opened.push(`${o.track.name} ${o.track.levels[o.stage]}`);
      return car ? { car: u.car, name: car.name, from: u.from, to: u.to, opened } : null;
    }).filter(Boolean);
  }

  // ------------------------------------------------------------ boost

  get boostLeft() { return this.d.boost; }
  get cashFactor() { return this.d.boost > 0 ? 2 : 1; }
  tickBoost(dt) {
    if (this.d.boost <= 0) return;
    this.d.boost = Math.max(0, this.d.boost - dt);
    this.dirty = true;
  }

  // ------------------------------------------------------------ challenges

  // Start a new day or week when the calendar has moved on.
  rollPeriods() {
    const c = this.d.challenges, now = this.now();
    const day = dayKey(now), week = weekKey(now);
    let changed = false;
    // The set is chosen once, when the period starts, and stored: buying a
    // low car mid-day must not swap out a challenge already in progress.
    if (c.day !== day || !c.dayIds) {
      if (c.day !== day) { c.dayProg = {}; c.dayDone = {}; }
      c.day = day;
      const hasLow = LOW_CARS.some((id) => this.save.owns(id));
      c.dayIds = pick(DAILY_CHALLENGES.filter((x) => !x.lowCar || hasLow), 3, day).map((x) => x.id);
      changed = true;
    }
    if (c.week !== week || !c.weekIds) {
      if (c.week !== week) { c.weekProg = {}; c.weekDone = {}; }
      c.week = week;
      c.weekIds = pick(WEEKLY_CHALLENGES, 2, week).map((x) => x.id);
      changed = true;
    }
    if (changed) this.save.write();
  }

  activeDefs() {
    const c = this.d.challenges;
    const find = (pool, ids) => (ids || []).map((id) => pool.find((x) => x.id === id)).filter(Boolean);
    return { daily: find(DAILY_CHALLENGES, c.dayIds), weekly: find(WEEKLY_CHALLENGES, c.weekIds) };
  }

  // What the challenges screen shows.
  challenges() {
    this.rollPeriods();
    const c = this.d.challenges, defs = this.activeDefs(), now = this.now();
    const view = (def, prog, done) => ({
      id: def.id, title: def.title, target: def.target, value: Math.min(def.target, prog[def.metric] || 0),
      fraction: Math.min(1, (prog[def.metric] || 0) / def.target), done: !!done[def.id],
      reward: def.reward, rewardText: rewardText(def.reward), metric: def.metric,
    });
    const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() + (7 - ((now.getDay() + 6) % 7)));
    return {
      daily: defs.daily.map((x) => view(x, c.dayProg, c.dayDone)),
      weekly: defs.weekly.map((x) => view(x, c.weekProg, c.weekDone)),
      dailyResetsIn: tomorrow - now, weeklyResetsIn: monday - now,
    };
  }

  // Feed a counter. mode 'add' accumulates, 'max' keeps the best value.
  // Returns the challenges this completed, each { title, rewardText }.
  track(metric, value, mode = 'add') {
    this.rollPeriods();          // a drive that runs past midnight starts the new day's counters
    const c = this.d.challenges, defs = this.activeDefs(), completed = [];
    for (const [prog, done, list] of [[c.dayProg, c.dayDone, defs.daily], [c.weekProg, c.weekDone, defs.weekly]]) {
      const before = prog[metric] || 0;
      const after = mode === 'max' ? Math.max(before, value) : before + value;
      if (after === before) continue;
      prog[metric] = after;
      this.dirty = true;
      for (const def of list) {
        if (def.metric !== metric || done[def.id] || after < def.target) continue;
        done[def.id] = true;
        this.grant(def.reward);
        completed.push({ id: def.id, title: def.title, rewardText: rewardText(def.reward), reward: def.reward });
      }
    }
    if (completed.length) this.flush();
    return completed;
  }

  // Counters change many times a second while driving: write them out on a timer.
  flush() { if (this.dirty) { this.dirty = false; this.save.write(); } }

  // ------------------------------------------------------------ login track

  // What the login screen shows. `canClaim` is true once per calendar day.
  login() {
    const l = this.d.login, now = this.now(), today = dayKey(now);
    let day = l.day || 0, canClaim = false;
    if (l.last !== today) {
      const yesterday = dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1));
      day = l.last === yesterday ? (day % LOGIN_REWARDS.length) + 1 : 1;
      canClaim = true;
    }
    const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    return {
      day, canClaim, nextIn: tomorrow - now,
      rewards: LOGIN_REWARDS.map((r, i) => ({ day: i + 1, reward: r, text: rewardText(r), claimed: canClaim ? i + 1 < day : i + 1 <= day, today: i + 1 === day })),
    };
  }

  claimLogin() {
    const state = this.login();
    if (!state.canClaim) return { ok: false, reason: 'Already claimed today.' };
    const reward = LOGIN_REWARDS[state.day - 1];
    this.grant(reward);
    this.d.login = { last: dayKey(this.now()), day: state.day, claimed: true };
    this.save.write();
    return { ok: true, day: state.day, reward, text: rewardText(reward) };
  }

  // ------------------------------------------------------------ crates

  // Every prize a crate can give, grouped by rarity (index = rarity).
  cratePool(crate) {
    const pool = RARITIES.map(() => []);
    if (crate.kind === 'car') {
      for (const car of CARS) {
        if (!(car.price > 0)) continue;          // the starter car is owned from the start
        const r = carRarity(car);
        pool[r].push({ id: 'car_' + car.id, kind: 'car', rarity: r, name: car.name, detail: car.kind, carId: car.id, bike: !!car.bike });
      }
    } else {
      // Common: a shop paint, free. The rest are the crate-only finishes, and the 2x boost.
      for (const p of PAINTS) {
        if (p.crate) pool[p.rarity].push({ id: p.id, kind: 'paint', rarity: p.rarity, name: p.name, hex: p.hex, finish: p.finish, paintId: p.id });
        else if (p.price > 0) pool[0].push({ id: p.id, kind: 'paint', rarity: 0, name: p.name, hex: p.hex, finish: 'gloss', paintId: p.id });
      }
      pool[1].push({ id: 'boost', kind: 'boost', rarity: 1, name: '2x Cash', detail: '10 minutes of driving' });
    }
    return pool;
  }

  // The chance of each rarity in percent, as rolled. A rarity with nothing in
  // it hands its share to the next lower rarity that has prizes (or the next
  // higher, at the bottom), so the odds shown are the odds played.
  crateOdds(crate, pool = this.cratePool(crate)) {
    const odds = crate.odds.map((o, r) => (pool[r] && pool[r].length ? o : 0));
    for (let r = 0; r < crate.odds.length; r++) {
      if (!crate.odds[r] || (pool[r] && pool[r].length)) continue;
      let to = r - 1;
      while (to >= 0 && !pool[to].length) to--;
      if (to < 0) { to = r + 1; while (to < pool.length && !pool[to].length) to++; }
      if (to < pool.length) odds[to] += crate.odds[r];
    }
    return odds;
  }

  // What a duplicate pays: cars by their rarity, paints a share of the crate's price.
  duplicateCash(crate, item) {
    if (item.kind === 'car') return DUPLICATE_CASH[item.rarity] || 0;
    if (item.kind === 'paint') return Math.round((crate.price * PAINT_DUPLICATE_SHARE) / 500) * 500;
    return 0;
  }

  owned(item) {
    if (item.kind === 'car') return this.save.owns(item.carId);
    if (item.kind === 'paint') return this.save.ownsPaint(item.paintId);
    return false;
  }

  // What the crate screen shows, for one line (kind 'car' or 'paint') or all.
  crates(kind) {
    return CRATES.filter((c) => !kind || c.kind === kind).map((crate) => {
      const pool = this.cratePool(crate);
      const odds = this.crateOdds(crate, pool);
      const free = this.d.freeRolls[crate.id] || 0;
      const prizes = pool.flat().map((p) => ({ ...p, owned: this.owned(p) }));
      return {
        id: crate.id, kind: crate.kind, name: crate.name, short: crate.short || crate.name, price: crate.price, free,
        canAfford: this.d.cash >= crate.price || free > 0,
        odds: odds.map((pct, r) => ({ rarity: r, name: RARITIES[r].name, color: RARITIES[r].color, pct, chance: pct / 100, dup: this.duplicateCash(crate, { kind: crate.kind, rarity: r }) }))
          .filter((o) => o.pct > 0),
        prizes,
        paintDup: crate.kind === 'paint' ? this.duplicateCash(crate, { kind: 'paint' }) : 0,
      };
    });
  }

  // One prize: a rarity by the crate's odds, then any prize of that rarity.
  draw(crate, pool, odds = this.crateOdds(crate, pool)) {
    let r = this.random() * 100, rarity = -1;
    for (let i = 0; i < odds.length; i++) { if (!odds[i]) continue; rarity = i; r -= odds[i]; if (r < 0) break; }
    const list = pool[rarity] || [];
    return list[Math.min(list.length - 1, Math.floor(this.random() * list.length))];
  }

  // Opens one crate. Uses a free roll when one is held, cash otherwise.
  // Returns { ok: false, reason } or { ok: true, item, reel, index, result }:
  //   reel    the strip of prizes the animation scrolls through
  //   index   where on the reel it stops (reel[index] is the prize)
  //   result  { text, duplicate, refund, isNew } - what the player actually received
  rollCrate(crateId) {
    const crate = CRATES.find((c) => c.id === crateId);
    if (!crate) return { ok: false, reason: 'No such crate.' };
    const pool = this.cratePool(crate);
    const odds = this.crateOdds(crate, pool);
    if (!pool.some((l) => l.length)) return { ok: false, reason: 'This crate is empty.' };
    const d = this.d;
    const free = d.freeRolls[crateId] || 0;
    if (free > 0) d.freeRolls[crateId] = free - 1;
    else if (d.cash >= crate.price) d.cash -= crate.price;
    else return { ok: false, reason: 'Not enough cash.' };

    const item = this.draw(crate, pool, odds);
    const result = { text: item.name, duplicate: false, refund: 0, isNew: false };
    if (item.kind === 'boost') { d.boost += BOOST_SECONDS; result.text = '2x cash for 10 minutes'; }
    else if (this.owned(item)) {
      result.duplicate = true;
      result.refund = this.duplicateCash(crate, item);
      d.cash += result.refund;
      result.text = `${item.name} (already owned): ${money(result.refund)} instead`;
    } else if (item.kind === 'paint') { d.paints[item.paintId] = true; result.isNew = true; }
    else if (item.kind === 'car') {
      const car = CARS.find((c) => c.id === item.carId);
      d.cars[item.carId] = { paint: car.paint, up: {} };
      result.isNew = true;
    }

    // The reel: random draws either side of the prize, so it scrolls past
    // believable near misses.
    const index = 34;
    const reel = [];
    for (let i = 0; i < 42; i++) reel.push(i === index ? item : this.draw(crate, pool, odds));
    this.save.write();
    return { ok: true, item, reel, index, result, usedFree: free > 0 };
  }
}
