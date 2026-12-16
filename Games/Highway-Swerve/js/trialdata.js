// Time trials: the medal times, the prizes, and what is kept between runs (localStorage
// 'hs.tt.v1'). No DOM and no three.js, so the tests use it as it is. trial.js is the mode.
//
// Medal times are per route and per car tier, [bronze, silver, gold, dev] in seconds, each
// faster than the last. Calibrated 2026-12-06 with `node tools/browser/trialbot.mjs --sim`
// (README, "Time trials"): every car fully upgraded, driven by the bot on the centreline with no
// wall contact; gold is the tier's median car (bikes left out), rounded to 0.5 s; dev 5 % faster,
// silver 8 % and bronze 18 % slower than gold.

export const STORE_KEY = 'hs.tt.v1';
export const TIERS = ['Street', 'Sport', 'Super', 'Hyper', 'Exotic'];
// rank 1..4; 0 is no medal
export const MEDALS = [
  { id: 'bronze', name: 'Bronze', color: '#d08a4f' },
  { id: 'silver', name: 'Silver', color: '#cfd8e2' },
  { id: 'gold', name: 'Gold', color: '#ffd21f' },
  { id: 'dev', name: 'Dev', color: '#7fdcff' },
];

// route id -> tier -> [bronze, silver, gold, dev] seconds
export const MEDAL_TIMES = {
  'pass-sprint': {
    Street: [80, 73.5, 68, 64.5], Sport: [75, 69, 64, 60.6], Super: [67.5, 62, 57.5, 54.4],
    Hyper: [61.5, 56.5, 52, 49.6], Exotic: [58.5, 53.5, 49.5, 47.1],
  },
  'pass-full': {
    Street: [152, 139.5, 129, 122.5], Sport: [142, 130, 120.5, 114.3], Super: [127, 116, 107.5, 102.2],
    Hyper: [117, 107, 99.5, 94.3], Exotic: [111.5, 102, 94.5, 89.7],
  },
  'pass-reverse': {
    Street: [148.5, 136, 126, 119.7], Sport: [139.5, 127.5, 118, 112.2], Super: [124.5, 114, 105.5, 100.2],
    Hyper: [116, 106, 98.5, 93.4], Exotic: [110, 101, 93.5, 88.6],
  },
  // the coastal road (coast.js), set 2026-12-06 by the same bot run
  'coast-sprint': {
    Street: [49, 45, 41.5, 39.6], Sport: [45, 41, 38, 36.2], Super: [40, 36.5, 34, 32.2],
    Hyper: [36.5, 33.5, 31, 29.3], Exotic: [34.5, 31.5, 29.5, 27.9],
  },
  'coast-full': {
    Street: [145, 133, 123, 116.9], Sport: [135, 123.5, 114.5, 108.7], Super: [120.5, 110, 102, 96.8],
    Hyper: [111.5, 102, 94.5, 89.8], Exotic: [106, 97, 90, 85.3],
  },
  'coast-reverse': {
    Street: [146, 133.5, 123.5, 117.5], Sport: [136.5, 125, 115.5, 109.9], Super: [122, 111.5, 103, 98],
    Hyper: [112.5, 103, 95, 90.4], Exotic: [107, 98, 90.5, 86],
  },
  // the street circuit (set 2026-12-06 by trialbot --sim --track street; laps of 3.51 km)
  'street-sprint': {
    Street: [130, 119, 110.5, 104.8], Sport: [122.5, 112, 104, 98.6], Super: [110.5, 101, 93.5, 89],
    Hyper: [102.5, 94, 87, 82.6], Exotic: [97.5, 89.5, 82.5, 78.6],
  },
  'street-gp': {
    Street: [256, 234.5, 217, 206.1], Sport: [241, 220.5, 204, 194], Super: [217.5, 199, 184.5, 175.1],
    Hyper: [202.5, 185.5, 171.5, 163.1], Exotic: [192.5, 176.5, 163.5, 155.2],
  },
  'street-reverse': {
    Street: [256, 234, 217, 206], Sport: [241, 220.5, 204, 193.9], Super: [217.5, 199, 184, 174.9],
    Hyper: [202, 185, 171, 162.6], Exotic: [192, 176, 163, 154.7],
  },
  // the desert canyon (set 2026-12-06 by trialbot --sim --track canyon; point to point, 6.85 km full)
  'canyon-sprint': {
    Street: [92, 84, 78, 73.9], Sport: [86.5, 79, 73, 69.6], Super: [78, 71, 66, 62.7],
    Hyper: [71.5, 65.5, 61, 57.8], Exotic: [68, 62.5, 58, 54.9],
  },
  'canyon-full': {
    Street: [208.5, 190.5, 176.5, 167.7], Sport: [195, 178.5, 165.5, 157.1], Super: [175, 160, 148, 140.7],
    Hyper: [162.5, 148.5, 137.5, 130.8], Exotic: [154.5, 141.5, 131, 124.3],
  },
  'canyon-reverse': {
    Street: [207.5, 190, 176, 167.1], Sport: [195, 178.5, 165.5, 157], Super: [175, 160, 148.5, 140.9],
    Hyper: [163.5, 149.5, 138.5, 131.7], Exotic: [155.5, 142.5, 132, 125.3],
  },
};

// Prizes: cash per km of the route by medal, times the tier's factor; XP per km by medal.
// Paid once per medal per route and tier. (A Sprint win on Hardcore pays $875 in the starter
// car and about $3,500 in a hypercar, every time; RACES in data.js.)
const CASH_PER_KM = [250, 400, 700, 1200];
const XP_PER_KM = [15, 25, 40, 60];
export const TIER_PRIZE = { Street: 1, Sport: 1.6, Super: 2.5, Hyper: 3.6, Exotic: 4.8 };

export function medalTimes(routeId, tier) {
  const r = MEDAL_TIMES[routeId];
  return (r && (r[tier] || r.Street)) || null;
}

// The medal rank a time earns: 0 none, 1 bronze .. 4 dev.
export function medalFor(time, times) {
  if (!times || !(time > 0)) return 0;
  let rank = 0;
  for (let i = 0; i < times.length; i++) if (time <= times[i]) rank = i + 1;
  return rank;
}

// What one medal pays on a route of `km` for a car of `tier`.
export function medalPrize(rank, km, tier) {
  if (rank < 1 || rank > 4) return { cash: 0, xp: 0 };
  const k = TIER_PRIZE[tier] || 1;
  return { cash: Math.round((CASH_PER_KM[rank - 1] * km * k) / 50) * 50, xp: Math.round(XP_PER_KM[rank - 1] * km) };
}

// Pay once: a new rank pays every medal from the one above `paid` up to it (gold first time
// also pays bronze and silver). Returns { cash, xp, paid } with paid the new highest paid rank.
export function payout(rank, paid, km, tier) {
  let cash = 0, xp = 0;
  for (let r = (paid | 0) + 1; r <= rank; r++) { const p = medalPrize(r, km, tier); cash += p.cash; xp += p.xp; }
  return { cash, xp, paid: Math.max(paid | 0, rank) };
}

// The medal the top-left box chases: the next one above what is earned; as the clock runs
// past it, the next easier one still ahead of the clock. null when none is left to beat.
export function targetFor(time, times, earned) {
  if (!times) return null;
  let r = Math.min(4, (earned | 0) + 1);
  while (r >= 1 && times[r - 1] < time) r--;
  return r >= 1 ? { rank: r, time: times[r - 1] } : null;
}

// ---------------------------------------------------------------- the store
// { v: 1, ghost: bool, sel: route id, r: { route: { tier: { best, car, splits[], medal, paid, at, gh } } } }
// gh: a ghost (encodeGhost). Only the best run of each route and tier keeps one.

export function emptyStore() { return { v: 1, ghost: true, sel: 'pass-full', r: {} }; }

export function loadStore(storage = globalThis.localStorage) {
  try {
    const raw = storage && storage.getItem(STORE_KEY);
    if (raw) {
      const d = JSON.parse(raw);
      if (d && d.v === 1 && d.r && typeof d.r === 'object') return { ...emptyStore(), ...d };
    }
  } catch (e) { /* unreadable or blocked: start empty */ }
  return emptyStore();
}

// Written whole. On a full storage the other tiers' ghosts go first, then every ghost but
// this run's; the times and medals are what matters.
export function writeStore(store, storage = globalThis.localStorage, keep = null) {
  if (!storage) return false;
  const tryWrite = () => { try { storage.setItem(STORE_KEY, JSON.stringify(store)); return true; } catch (e) { return false; } };
  if (tryWrite()) return true;
  for (const pass of [0, 1]) {
    for (const rid in store.r) for (const t in store.r[rid]) {
      const e = store.r[rid][t];
      if (!e.gh || (keep && rid === keep.route && t === keep.tier)) continue;
      if (pass === 0 && keep && t === keep.tier) continue;
      delete e.gh;
    }
    if (tryWrite()) return true;
  }
  return false;
}

// ---------------------------------------------------------------- the account's copy
// The store lives in this browser; js/cloud.js keeps a copy of it, without ghosts (too large),
// in the account's save as `tt`, so times, medals and paid prizes follow the player to another
// device. Each route and tier merges on its own: the faster best (with its car, splits and day),
// the higher medal, the higher paid rank. A local ghost goes when a faster best arrives from
// elsewhere, as it no longer matches the best. `paid` merging keeps a medal from paying twice.

export const TT_CHANGE = 'hs-tt-change';      // window event: the store's results changed

export function storeSummary(store) {
  const out = {};
  for (const rid in (store && store.r) || {}) {
    for (const t in store.r[rid]) {
      const e = store.r[rid][t];
      if (!e || typeof e !== 'object') continue;
      (out[rid] || (out[rid] = {}))[t] = {
        best: e.best > 0 ? e.best : 0, car: e.car || null, splits: Array.isArray(e.splits) ? e.splits : [],
        medal: e.medal | 0, paid: e.paid | 0, ...(e.at ? { at: e.at } : {}),
      };
    }
  }
  return out;
}

// Merges an account copy into the store. Returns true when the store changed.
export function mergeSummary(store, sum) {
  if (!store || !sum || typeof sum !== 'object') return false;
  let changed = false;
  for (const rid in sum) {
    const tiers = sum[rid];
    if (!tiers || typeof tiers !== 'object') continue;
    for (const t in tiers) {
      const o = tiers[t];
      if (!o || typeof o !== 'object') continue;
      const R = store.r[rid] || (store.r[rid] = {});
      const e = R[t] || (R[t] = { best: 0, car: null, splits: [], medal: 0, paid: 0 });
      const best = Number(o.best) || 0;
      if (best > 0 && !(e.best > 0 && e.best <= best)) {
        e.best = best; e.car = o.car || null; e.splits = Array.isArray(o.splits) ? o.splits : [];
        if (o.at) e.at = o.at; else delete e.at;
        delete e.gh;
        changed = true;
      }
      const medal = Math.max(e.medal | 0, o.medal | 0), paid = Math.max(e.paid | 0, o.paid | 0);
      if (medal !== (e.medal | 0) || paid !== (e.paid | 0)) { e.medal = medal; e.paid = paid; changed = true; }
    }
  }
  return changed;
}

// True when the account copy lacks something the store has (so the store should go up).
export function summaryBehind(store, sum) {
  const probe = JSON.parse(JSON.stringify({ r: sum && typeof sum === 'object' ? sum : {} }));
  return mergeSummary(probe, storeSummary(store));
}

export function announceStore() {
  try { if (typeof globalThis.dispatchEvent === 'function') globalThis.dispatchEvent(new Event(TT_CHANGE)); } catch (e) { /* no window */ }
}

export function entryFor(store, routeId, tier) {
  const r = store.r[routeId];
  return (r && r[tier]) || null;
}

// ---------------------------------------------------------------- ghosts
// A run sampled at `hz`: s from the route's start (0.1 m, unsigned 16-bit), lat (cm, signed),
// yaw (1e-4 rad, signed), speed (cm/s, unsigned), little-endian, base64. A run longer than 6.5 km
// (the street circuit's two laps) keeps s in 0.2 m steps instead and says so in `ds`; a ghost
// without `ds` is in 0.1 m steps (every ghost kept before 2026-12-06's circuit).

export const GHOST_HZ = 15;
const FIELDS = 4;

export function encodeGhost(samples, { car = null, hz = GHOST_HZ } = {}) {
  const n = samples.length / FIELDS | 0;
  let far = 0;
  for (let i = 0; i < n; i++) far = Math.max(far, samples[i * FIELDS]);
  const ds = far > 6500 ? 0.2 : 0.1;
  const buf = new DataView(new ArrayBuffer(n * FIELDS * 2));
  for (let i = 0; i < n; i++) {
    const o = i * FIELDS, b = o * 2;
    buf.setUint16(b, clampI(Math.round(samples[o] / ds), 0, 65535), true);
    buf.setInt16(b + 2, clampI(Math.round(samples[o + 1] * 100), -32768, 32767), true);
    buf.setInt16(b + 4, clampI(Math.round(wrapAngle(samples[o + 2]) * 1e4), -32768, 32767), true);
    buf.setUint16(b + 6, clampI(Math.round(samples[o + 3] * 100), 0, 65535), true);
  }
  const g = { car, hz, n, d: toB64(new Uint8Array(buf.buffer)) };
  if (ds !== 0.1) g.ds = ds;
  return g;
}

export function decodeGhost(g) {
  if (!g || !g.d || !(g.n > 0)) return null;
  let bytes;
  try { bytes = fromB64(g.d); } catch (e) { return null; }
  if (bytes.length < g.n * FIELDS * 2) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = new Float32Array(g.n * FIELDS), ds = g.ds > 0 ? g.ds : 0.1;
  for (let i = 0; i < g.n; i++) {
    const o = i * FIELDS, b = o * 2;
    out[o] = ds === 0.1 ? view.getUint16(b, true) / 10 : view.getUint16(b, true) * ds;
    out[o + 1] = view.getInt16(b + 2, true) / 100;
    out[o + 2] = view.getInt16(b + 4, true) / 1e4;
    out[o + 3] = view.getUint16(b + 6, true) / 100;
  }
  return { car: g.car || null, hz: g.hz || GHOST_HZ, n: g.n, s: out };
}

// The ghost at time t (seconds from GO): { s, lat, yaw, speed } interpolated, or null past its end.
export function ghostSample(ghost, t, out = {}) {
  if (!ghost || t < 0) return null;
  const f = t * ghost.hz, i = Math.floor(f);
  if (i >= ghost.n - 1) return null;
  const k = f - i, a = i * FIELDS, b = a + FIELDS, S = ghost.s;
  out.s = S[a] + (S[b] - S[a]) * k;
  out.lat = S[a + 1] + (S[b + 1] - S[a + 1]) * k;
  out.yaw = S[a + 2] + wrapAngle(S[b + 2] - S[a + 2]) * k;
  out.speed = S[a + 3] + (S[b + 3] - S[a + 3]) * k;
  return out;
}

function clampI(v, a, b) { return v < a ? a : v > b ? b : v; }
function wrapAngle(a) { return Math.atan2(Math.sin(a), Math.cos(a)); }
function toB64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
function fromB64(str) {
  const s = atob(str), out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

// Time as 01:04.400.
export function fmt(t) {
  if (t == null || !(t >= 0)) return '--:--.---';
  const ms = Math.round(t * 1000), m = Math.floor(ms / 60000), s = (ms - m * 60000) / 1000;
  return `${String(m).padStart(2, '0')}:${s.toFixed(3).padStart(6, '0')}`;
}
// A split against the best: +0.512 / -1.204.
export function fmtDelta(d) {
  const a = Math.abs(d);
  return (d < 0 ? '-' : '+') + (a >= 60 ? fmt(a) : a.toFixed(3));
}
