// Jungle zone (2026-12-05): a tropical rainforest highway. The road runs through layered forest:
// giant pale-trunked emergents with buttress roots and lianas over a dense canopy, palms, tree
// ferns, banana and elephant-ear leaves and ferns at the verge. Sections dealt per zone (make):
// dense rainforest close on both sides, a river valley (a jade-brown river beside the road on one
// side, muddy banks, boulders, palms leaning over the water, the odd waterfall off a rock face),
// bamboo groves, and limestone (karst) cuttings with fluted grey faces, karst towers beyond.
// Red laterite soil on the banks and cuttings, humid green haze.
// Contract: js/zones/index.js. Assets: assets/env/zones/jungle/ (kit.glb, trees/) and
// assets/env/zones/tex/jungle_*.jpg, all built by script in tools/blender/zonekit/jungle/.
//
// The river: its surface lies F(z) under the road (one function for every jungle zone, periodic
// in the floating origin's 3840 m, so the ground shader computes it from vHsZ too and knows each
// point's height over the water: wet mud banks, the shallows). The water is api.water strips that
// follow the road's grade (sloped, y at za and yb at zb).
import { ZONE_TEX } from './index.js';

const U = [0, 4, 9, 16, 26, 40, 60, 90, 135, 200, 300, 450, 700, 1050, 1690];
const NU = U.length;
const smooth = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
const lerp = (a, b, t) => a + (b - a) * t;
const TAU = Math.PI * 2;
const K1 = TAU / 3840;
const DS = 2.2;               // the water sheet's depth under the river's surface (the ground paints the shallows between)

// the river's surface under the road (metres): 1.4 .. 3.6 (near the road's level: the barriers hide
// anything lower from the driver)
export function riverF(z) { return 1.4 + 0.7 * (1 - Math.cos(K1 * z)) + 0.4 * (1 - Math.cos(3 * K1 * z + 0.7)); }

// section kinds
const RAIN = 0, RIVER = 1, BAMBOO = 2, KARST = 3;
const BLEND = 90;             // metres either side of a section boundary the shapes blend over
const EDGE_IN = 320;          // no river this close to the zone's ends
const RBEND = 200;            // over this at each end of a river section the river bends away from the road

// Near heights over the road at U[2..7] (9 .. 90 m out) by side type; hills beyond (U[8..14]).
const NEAR = {
  rain:   [0.6, 1.8, 3.2, 4.6, 6.0, 8.0],
  bamboo: [0.3, 0.8, 1.5, 2.4, 3.6, 5.0],
  cut:    [2.4, 5.0, 22.0, 25.0, 27.0, 29.0],
  open:   [0.2, 0.5, 0.9, 1.6, 2.6, 4.5],
};
const HILL = [8, 18, 32, 50, 72, 100, 130];

// One side of a section: its type and shape numbers.
function sideOf(type, rnd) {
  const p = { t: type, a: 0.75 + rnd() * 0.6, seed: (rnd() * 1e9) | 0 };
  if (type === 'river') { p.w = 28 + rnd() * 18; p.uc = Math.max(8 + p.w / 2, 21 + rnd() * 8); p.dep = 2.7 + rnd() * 1.0; p.far = 0.6 + rnd() * 0.6; }
  if (type === 'cut') p.a = 0.85 + rnd() * 0.4;
  return p;
}

function make(zone, rnd) {
  const D = zone.data;
  // the river's side: mostly our right, where the driver sees it over the near barrier (beyond the
  // oncoming carriageway the far barrier hides low ground); no water sheet next to a room (build)
  D.rs = rnd() < 0.75 ? -1 : 1;
  const S = [];
  let z = zone.start - 60, last = -1;
  while (z < zone.end + 60) {
    const len = 260 + rnd() * 300, zm = z + len / 2;
    const edge = zm - zone.start < EDGE_IN + 150 || zone.end - zm < EDGE_IN + 150;
    let kind, t = rnd();
    do {
      kind = t < 0.36 ? RAIN : t < 0.62 ? RIVER : t < 0.8 ? BAMBOO : KARST;
      if (kind === RIVER && edge) kind = RAIN;
      if (kind === last && kind !== RAIN) { t = rnd(); kind = -1; }
    } while (kind < 0);
    last = kind;
    const s = { z0: z, z1: z + len, kind, seed: (rnd() * 1e9) | 0 };
    let tr = 'rain', tl = 'rain';
    if (kind === BAMBOO) { tr = 'bamboo'; tl = 'bamboo'; }
    else if (kind === RIVER) { if (D.rs < 0) tr = 'river'; else tl = 'river'; }
    else if (kind === KARST) {
      const k = rnd();
      if (k < 0.2) { tr = 'cut'; tl = 'cut'; } else if (k < 0.6) { tr = 'cut'; tl = 'open'; } else { tr = 'open'; tl = 'cut'; }
    }
    s.R = sideOf(tr, rnd); s.L = sideOf(tl, rnd);
    s.fall = kind === RIVER && rnd() < 0.55;                    // a waterfall across the river
    S.push(s);
    z += len;
  }
  D.S = S;
  D.ph = [rnd() * 6.28, rnd() * 6.28, rnd() * 6.28, rnd() * 6.28];
}

function segAt(S, z) {
  let lo = 0, hi = S.length - 1;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (S[m].z0 <= z) lo = m; else hi = m - 1; }
  return lo;
}

// hills past the near band: v metres beyond 90 m out
function hillAt(v, roll, ridge) {
  const u = v + 90;
  if (u <= 90) return 0;
  let i = 8;
  while (i < NU - 1 && U[i] < u) i++;
  const u0 = U[i - 1], h0 = i - 1 < 8 ? 0 : HILL[i - 9], h1 = HILL[i - 8];
  const f = (i - 8) / 6, k = (1 - f) * (0.55 + 0.9 * roll) + f * (0.4 + 1.1 * ridge);
  return lerp(h0, h1, (u - u0) / (U[i] - u0)) * k;
}

// The river side's ground at u: the bank down to the shore, the bed, the far bank and hills.
// P.uc / P.w are the channel's middle and width; e (0..1) how far the river has bent away.
function riverH(P, u, F, e, roll, ridge, z) {
  // it winds: the channel's middle and width wander along the road
  const m = 7 * Math.sin(z * 0.0093 + P.seed % 7) + 4 * Math.sin(z * 0.023 + P.seed % 5);
  const w = P.w * (1 + 1.2 * e) * (1 + 0.22 * Math.sin(z * 0.017 + P.seed % 3) + 0.1 * Math.sin(z * 0.041 + P.seed % 11));
  const uc = Math.max(P.uc + m, 8 + w / 2) + 170 * e * e;
  const a = uc - w / 2, b = uc + w / 2;
  if (u <= a) return lerp(0, -F + 0.15, smooth((u - 5) / Math.max(3, a - 5)));
  if (u <= b) { const t = (u - uc) / (w / 2); return -F - P.dep * (1 - t * t); }
  const v = u - b;
  return -F + (F + 3.5 * P.far) * smooth(v / 32) + hillAt(v - 32, roll, ridge) * P.far;
}

// The full profile (U[2..14]) of one side type at z into A.
function shapeInto(A, P, z, zone, s, roll, ridge) {
  if (P.t === 'river') {
    const F = riverF(z);
    // the river bends away from the road over RBEND at each end of its section, and never
    // comes within EDGE_IN of the zone's ends
    const k = Math.min(1, (z - s.z0) / RBEND, (s.z1 - z) / RBEND, (z - zone.start - EDGE_IN * 0.5) / RBEND, (zone.end - EDGE_IN * 0.5 - z) / RBEND);
    const e = 1 - smooth(k);
    for (let i = 2; i < NU; i++) A[i] = riverH(P, U[i], F, e, roll, ridge, z);
    return;
  }
  const N = NEAR[P.t], a = P.a;
  for (let i = 2; i < 8; i++) A[i] = N[i - 2] * a + (i >= 5 ? (roll - 0.5) * (i - 4) * 1.4 : 0);
  const hk = P.t === 'open' ? 0.7 : P.t === 'cut' ? 1.2 : 1;
  for (let i = 8; i < NU; i++) A[i] = A[7] + hillAt(U[i] - 90, roll, ridge) * hk;
}

const _A = new Float64Array(NU), _B = new Float64Array(NU);
function profile(side, z, H, zone) {
  const D = zone.data, S = D && D.S;
  H[1] = 0;
  if (!S || !S.length) { for (let i = 2; i < NU; i++) H[i] = NEAR.rain[Math.min(5, i - 2)] + (i >= 8 ? hillAt(U[i] - 90, 0.5, 0.5) : 0); return; }
  const k = segAt(S, z), s = S[k], ph = D.ph, p = side < 0 ? 0 : 2;
  const roll = 0.5 + 0.25 * Math.sin(z * 0.0031 + ph[p]) + 0.25 * Math.sin(z * 0.0079 + ph[p + 1]);
  const ridge = 0.55 + 0.3 * Math.sin(z * 0.0013 + ph[p + 1] * 1.7) + 0.15 * Math.sin(z * 0.0047 + ph[p]);
  shapeInto(_A, side < 0 ? s.R : s.L, z, zone, s, roll, ridge);
  let o = null, w = 0;
  if (z - s.z0 < BLEND && k > 0) { o = S[k - 1]; w = 0.5 - 0.5 * smooth((z - s.z0) / BLEND); }
  else if (s.z1 - z < BLEND && k < S.length - 1) { o = S[k + 1]; w = 0.5 - 0.5 * smooth((s.z1 - z) / BLEND); }
  if (o && w > 0.001) {
    shapeInto(_B, side < 0 ? o.R : o.L, z, zone, o, roll, ridge);
    for (let i = 2; i < NU; i++) H[i] = lerp(_A[i], _B[i], w);
  } else for (let i = 2; i < NU; i++) H[i] = _A[i];
  // small swells on the ground (not on a cutting's face)
  const ty = side < 0 ? s.R.t : s.L.t;
  for (let i = 3; i < 8; i++) if (ty !== 'cut' || i > 4) H[i] += 0.5 * Math.sin(z * 0.023 + U[i] * 0.09 + ph[p]) * smooth((U[i] - 6) / 12);
}

// The side type at z (the section's), and the section.
function sideAt(zone, side, z) {
  const S = zone.data.S, s = S[segAt(S, z)];
  return side < 0 ? s.R : s.L;
}

// Is any ground of the river side under the water sheet at z?
const _HS = new Float64Array(NU);
function riverShows(zone, z) {
  const side = zone.data.rs;
  profile(side, z, _HS, zone);
  const y = -riverF(z) - DS;
  for (let i = 2; i < NU; i++) if (_HS[i] < y) return true;
  return false;
}
// The water's lateral reach at z (from the first sample under the sheet to the last), metres past the barrier.
function riverSpan(zone, z) {
  const side = zone.data.rs;
  profile(side, z, _HS, zone);
  const y = -riverF(z) - DS;
  let a = -1, b = -1;
  for (let i = 2; i < NU; i++) if (_HS[i] < y) { if (a < 0) a = i; b = i; }
  if (a < 0) return null;
  return [U[a - 1], U[Math.min(NU - 1, b + 1)]];
}

// ---------------------------------------------------------------- scenery

// The zone's plants (assets/env/zones/jungle/trees/, kit.json game_cell).
const EMERGENT = 0, CANOPY = 1, PALM = 2, FANPALM = 3, BAMBOO_P = 4, TREEFERN = 5, BANANA = 6, EAR = 7, FERN = 8, SHRUB = 9;
const SIZE = [31, 15.5, 15, 11, 15, 5.5, 3.6, 1.6, 1.0, 2.4];

let _L = null;
function layers() {
  if (_L) return _L;
  const f = (n) => ZONE_TEX.indexOf(n) + 1;
  _L = { rock: f('jungle_rock'), soil: f('jungle_soil') };
  return _L;
}
const u01 = (h) => (h >>> 8) / 16777216;
const STRIP = 8;

function plant(api, x, y, z, h, cell, tint) { api.ztree(x, y, z, h, cell, tint); }

// The species at a spot by side type and band.
function species(api, t, u) {
  const r = api.rnd();
  if (t === 'bamboo') return u < 120 ? (r < 0.72 ? BAMBOO_P : r < 0.86 ? CANOPY : r < 0.94 ? TREEFERN : PALM) : (r < 0.4 ? BAMBOO_P : r < 0.85 ? CANOPY : EMERGENT);
  if (u < 30) return r < 0.5 ? CANOPY : r < 0.54 ? (u < 9 ? CANOPY : EMERGENT) : r < 0.64 ? PALM : r < 0.71 ? FANPALM : r < 0.9 ? TREEFERN : r < 0.94 ? BAMBOO_P : BANANA;
  if (u < 150) return r < 0.74 ? CANOPY : r < 0.8 ? EMERGENT : r < 0.91 ? PALM : r < 0.96 ? FANPALM : BAMBOO_P;
  return r < 0.86 ? CANOPY : r < 0.94 ? EMERGENT : PALM;
}

// The model kit along one side of a chunk (assets/env/zones/jungle/kit.glb; pieces face +Z,
// origin at the base): limestone faces along the karst cuttings, karst towers far off, a
// waterfall across the river, boulders and stones at the river's edge and in the forest, fallen
// logs and root tangles, marker posts with reflectors.
const SPACING = 20;           // metres between cliff segments (each 32 m long, ends roll back 7 m: they overlap)
const CLIFFS = ['karst_a', 'karst_b'], BOULDERS = ['boulder_a', 'boulder_b', 'boulder_c'];
function props(api, side, z0, z1) {
  const zone = api.zone, D = zone.data, S = D.S, low = api.quality === 'low', q = api.density, rnd = api.rnd, rr = api.rr;
  const Lr = layers(), e = side < 0 ? api.EDGE : api.EDGE_L, sk = side < 0 ? 0 : 1;
  const ok = (x, z, r) => side > 0 || api.clear(x, z, r);
  const gy = (lat, z) => api.groundY(side, lat, z);
  const toRoad = side < 0 ? Math.PI / 2 : -Math.PI / 2;
  const rockX = (c) => [Lr.rock, c, 3, 1], cliffX = [Lr.rock, 0.35, 6, 1];
  const isRiver = side === D.rs;
  const surf = (z) => api.height(z) - riverF(z);
  // 1. limestone faces along the cuttings, on a grid of the road (chunks agree)
  for (let k = Math.ceil((z0 - sk * 12) / SPACING); k * SPACING + sk * 12 < z1; k++) {
    const z = k * SPACING + sk * 12, s = S[segAt(S, z)], P = side < 0 ? s.R : s.L, hs = api.hash(k, side * 31 + 5);
    if (P.t !== 'cut' || z < s.z0 + 12 || z > s.z1 - 12) continue;
    // the face stands on the talus at u ~9 and hides the ground climbing behind it
    const lat = e + 9.6 + 1.0 * u01(hs), x = api.x(side, lat, z);
    if (!ok(x, z, 18)) continue;
    const top = Math.max(8, gy(e + 26, z) - api.height(z) + 1.5);
    api.place(CLIFFS[hs & 1], x, api.height(z) - 0.6, z, api.heading(z) + toRoad + (u01(hs * 3 + 1) - 0.5) * 0.12,
      [0.95 + 0.12 * u01(hs * 7), top / 28 * (0.96 + 0.08 * u01(hs * 11)), 1], null, cliffX);
    // scree and fallen blocks at the foot
    if (!low) for (let b = 0; b < 2; b++) {
      const h2 = api.hash(hs, b + 3), bz = z + (u01(h2) - 0.5) * SPACING, bl = e + 4.2 + 1.6 * u01(h2 * 5), sc = 0.3 + 0.45 * u01(h2 * 9);
      if (bl - sc * 1.3 < e + 1.5) continue;
      api.place(BOULDERS[h2 % 3], api.x(side, bl, bz), gy(bl, bz) - 0.1, bz, u01(h2 * 13) * TAU, sc, null, rockX(0.5));
    }
  }
  // 2. karst towers far off (a grid of the road: one every chunk or two where the land opens)
  {
    const kc = Math.floor(z0 / 120), hs = api.hash(kc, 4409 + side * 7);
    const zc = z0 + 120 * u01(hs * 3 + 1), s = S[segAt(S, zc)], P = side < 0 ? s.R : s.L;
    const pr = P.t === 'open' ? 0.8 : P.t === 'river' ? 0.45 : s.kind === KARST ? 0.5 : 0.12;
    if (u01(hs) < pr) {
      const tw = u01(hs * 5) < 0.6 ? 'tower_a' : 'tower_b', sc = 0.55 + 0.7 * u01(hs * 7);
      const lat = e + 380 + 900 * u01(hs * 11), x = api.x(side, lat, zc);
      if (ok(x, zc, 60)) api.place(tw, x, gy(lat, zc) - 6 * sc, zc, u01(hs * 13) * TAU, [sc, sc * (0.8 + 0.4 * u01(hs * 17)), sc], null, [Lr.rock, 0.2, 14, 1]);
    }
  }
  if (isRiver) {
    // 3. a waterfall off a rock face across the river (one per section that has one)
    for (const s of S) {
      if (!s.fall || s.kind !== RIVER) continue;
      const zc = (s.z0 + s.z1) / 2 + (u01(s.seed) - 0.5) * 60;
      if (zc < z0 || zc >= z1) continue;
      // the pool's origin just inside the far shore, so the fall lands where the bank begins to rise
      const fs = shoreU(zone, zc, true);
      if (fs < 0) continue;
      const lat = e + fs - 2, x = api.x(side, lat, zc);
      if (!ok(x, zc, 20)) continue;
      api.place('waterfall_a', x, surf(zc) - 0.35, zc, api.heading(zc) + toRoad + (u01(s.seed * 3) - 0.5) * 0.3, 1, null, cliffX);
      // the rock face it falls from runs on along the far bank, stepping back and down
      for (const [dz, dl, sc] of [[-27, 3, 1.05], [27, 3, 1.0], [-52, 9, 0.8], [52, 9, 0.75], [-75, 16, 0.6], [75, 16, 0.55]]) {
        const fz = zc + dz, fu = shoreU(zone, fz, true);
        if (fu < 0) continue;
        const fl = e + fu + dl, hs = api.hash(s.seed, dz + 97);
        api.place(CLIFFS[hs & 1], api.x(side, fl, fz), surf(fz) - 0.8, fz, api.heading(fz) + toRoad + (u01(hs * 3) - 0.5) * 0.25,
          [sc * (0.95 + 0.1 * u01(hs * 5)), sc * (0.9 + 0.2 * u01(hs * 7)), 1], null, cliffX);
      }
    }
    // 4. boulders and stones along the water's edge, in clusters
    const n = Math.round((low ? 6 : 16) * q);
    let cz = 0, cl = 0;
    for (let i = 0; i < n; i++) {
      if (i % 4 === 0) { cz = rr(z0, z1); cl = rr(-3, 3); }
      const z = cz + rr(-8, 8), sp = riverSpan(zone, z);
      if (!sp || z < z0 || z >= z1) continue;
      // the near shore or the far one
      const far = rnd() < 0.4, su = shoreU(zone, z, far);
      if (su < 0) continue;
      const lat = e + su + cl + rr(-2.5, 2.5), x = api.x(side, lat, z), y = gy(lat, z), hs = y - surf(z);
      if (hs > 1.2 || hs < -DS - 0.3 || lat < e + 3 || !ok(x, z, 3)) continue;
      if (rnd() < 0.3) api.place('stones_a', x, Math.max(y, surf(z) - DS) - 0.1, z, rnd() * TAU, rr(0.8, 1.4), null, rockX(0.2));
      else { const sc = rr(0.45, 1.3); api.place(BOULDERS[(rnd() * 3) | 0], x, Math.max(y, surf(z) - DS) - 0.2 * sc, z, rnd() * TAU, [sc * rr(0.85, 1.2), sc * rr(0.75, 1.1), sc * rr(0.85, 1.2)], null, rockX(0.45)); }
    }
    // root tangles on the banks
    if (!low && rnd() < 0.6) {
      const z = rr(z0, z1), su = shoreU(zone, z, false);
      if (su > 0) { const lat = e + su - rr(1, 3), x = api.x(side, lat, z), y = gy(lat, z); if (lat > e + 4 && ok(x, z, 4)) api.place('roots_a', x, y - 0.2, z, rnd() * TAU, rr(0.8, 1.3)); }
    }
  }
  // 5. mossy boulders, logs and root plates in the forest
  const nb = Math.round((low ? 3 : 7) * q);
  for (let i = 0; i < nb; i++) {
    const z = rr(z0, z1), s = S[segAt(S, z)], P = side < 0 ? s.R : s.L;
    const u = P.t === 'cut' ? rr(20, 70) : 6 + Math.pow(rnd(), 1.5) * 80, lat = e + u, x = api.x(side, lat, z);
    if (isRiver && gy(lat, z) - surf(z) < 1) continue;
    if (!ok(x, z, 3)) continue;
    const big = rnd() < 0.25, sc = big ? rr(1.0, 1.9) : rr(0.4, 0.9);
    if (u - sc * 1.4 < 1.5) continue;
    api.place(BOULDERS[(rnd() * 3) | 0], x, gy(lat, z) - 0.1, z, rnd() * TAU, [sc * rr(0.85, 1.2), sc * rr(0.8, 1.1), sc * rr(0.85, 1.2)], [0.95, 0.97, 0.92], rockX(rr(0.5, 0.9)));
  }
  for (let i = 0; i < (low ? 1 : 3); i++) {
    const z = rr(z0, z1), s = S[segAt(S, z)], P = side < 0 ? s.R : s.L;
    if (P.t === 'open') continue;
    const u = P.t === 'cut' ? rr(22, 60) : rr(8, 50), lat = e + u, x = api.x(side, lat, z);
    if (isRiver && gy(lat, z) - surf(z) < 1) continue;
    if (!ok(x, z, 5)) continue;
    if (rnd() < 0.7) api.place('log_a', x, gy(lat, z) - 0.1, z, rnd() * TAU, [rr(0.7, 1.2), rr(0.8, 1.2), rr(0.8, 1.2)], null, [0, 0.5, 4, 1]);
    else api.place('roots_a', x, gy(lat, z) - 0.2, z, rnd() * TAU, rr(0.8, 1.3));
  }
  // 6. white marker posts with an amber reflector every 50 m: at night they trace the road's edge
  for (let z = Math.ceil(z0 / 50) * 50 + (side < 0 ? 0 : 25); z < z1; z += 50) {
    const lat = e + 2.1, x = api.x(side, lat, z);
    if (!ok(x, z, 1.5)) continue;
    api.place('reflector', x, gy(lat, z) - 0.05, z, api.heading(z) + (side < 0 ? 0 : Math.PI), 1);
  }
}

// The shore at z: the first u (from the road, or from the far side if far) where the river side's
// ground meets the river's surface; -1 if no water there.
function shoreU(zone, z, far) {
  profile(zone.data.rs, z, _HS, zone);
  const y = -riverF(z);
  if (!far) { for (let i = 2; i < NU - 1; i++) if (_HS[i] >= y && _HS[i + 1] < y) return U[i] + (U[i + 1] - U[i]) * (_HS[i] - y) / (_HS[i] - _HS[i + 1]); }
  else { for (let i = NU - 2; i >= 2; i--) if (_HS[i] < y && _HS[i + 1] >= y) return U[i] + (U[i + 1] - U[i]) * (y - _HS[i]) / (_HS[i + 1] - _HS[i]); }
  return -1;
}

function build(api, z0, z1) {
  const zone = api.zone, D = zone.data, q = api.density, low = api.quality === 'low', rnd = api.rnd, rr = api.rr;
  // 1. the river: sloped strips of water at the surface less DS
  {
    const side = D.rs, e = side < 0 ? api.EDGE : api.EDGE_L;
    let prev = riverShows(zone, z0);
    for (let za = z0; za < z1 - 0.01; za += STRIP) {
      const zb = Math.min(z1, za + STRIP), next = riverShows(zone, zb);
      if (prev || next) {
        const sa = riverSpan(zone, za) || riverSpan(zone, zb), sb = riverSpan(zone, zb) || sa;
        const ua = Math.max(6, Math.min(sa[0], sb[0])), ub = Math.max(sa[1], sb[1]) + 10;
        const xs = [api.x(side, e + ua, za), api.x(side, e + ua, zb), api.x(side, e + ub, za), api.x(side, e + ub, zb)];
        const xa = Math.min(...xs), xb = Math.max(...xs);
        if (side > 0 || api.clear(api.x(side, e + (ua + ub) / 2, (za + zb) / 2), (za + zb) / 2, (ub - ua) / 2 + 12)) {
          api.water(api.height(za) - riverF(za) - DS, xa, xb, za, zb, api.height(zb) - riverF(zb) - DS);
        }
      }
      prev = next;
    }
  }
  for (const side of [-1, 1]) {
    props(api, side, z0, z1);
    const e = side < 0 ? api.EDGE : api.EDGE_L;
    const ok = (x, z, r) => side > 0 || api.clear(x, z, r);
    const gy = (lat, z) => api.groundY(side, lat, z);
    const isRiver = side === D.rs;
    // above the water? (the ground's height over the river's surface)
    const dry = (lat, z, m) => gy(lat, z) - (api.height(z) - riverF(z)) > m;
    // trees on jittered grids in three bands
    const bands = [[5.5, 34, 8.5], [34, 150, 15], [150, low ? 260 : 400, 26]];
    for (const [ua, ub, sp0] of bands) {
      const sp = sp0 / Math.sqrt(q);
      for (let zz = z0 + rnd() * sp * 0.5; zz < z1; zz += sp) {
        for (let u = ua + rnd() * sp * 0.5; u < ub; u += sp) {
          const z = zz + (rnd() - 0.5) * sp * 0.9, uu = u + (rnd() - 0.5) * sp * 0.9;
          if (z < z0 || z >= z1 || uu < 5.5) continue;
          const P = sideAt(zone, side, z);
          if (P.t === 'cut' && uu < 25) continue;
          if (P.t === 'open' && uu < 60 && rnd() < 0.55) continue;
          // the river's near bank stays open (a view of the water): palms and the odd tree only
          if (P.t === 'river' && uu < P.uc && rnd() < 0.3) continue;
          const lat = e + uu, x = api.x(side, lat, z);
          if (isRiver && !dry(lat, z, 0.6)) continue;
          if (!ok(x, z, 5)) continue;
          let sp1 = species(api, P.t, uu);
          // by the river: palms lean out over the water, bananas on the bank
          if (isRiver && P.t === 'river' && uu < 70 && !dry(lat + 6, z, 0.3)) sp1 = rnd() < 0.6 ? PALM : rnd() < 0.5 ? BANANA : TREEFERN;
          const sz = SIZE[sp1] * rr(0.8, 1.2) * (uu > 150 ? 1.1 : 1);
          plant(api, x, gy(lat, z) - 0.15, z, sz, sp1, rr(0.85, 1.1));
        }
      }
    }
    // understory: drifts of ferns, elephant ears, bananas and shrubs near the road
    const ncl = Math.round((low ? 9 : 18) * q);
    for (let c = 0; c < ncl; c++) {
      const zc = rr(z0, z1), P = sideAt(zone, side, zc);
      const uc = 5.8 + Math.pow(rnd(), 1.6) * 45;
      if (P.t === 'cut' && uc < 26) continue;
      const n = 4 + (rnd() * 7 | 0), kind = rnd();
      for (let i = 0; i < n; i++) {
        const z = zc + rr(-6, 6), uu = uc + rr(-5, 5);
        if (uu < 5.6 || z < z0 || z >= z1) continue;
        const lat = e + uu, x = api.x(side, lat, z);
        if (isRiver && !dry(lat, z, 0.4)) continue;
        if (!ok(x, z, 2)) continue;
        const cell = kind < 0.5 ? (rnd() < 0.8 ? FERN : SHRUB) : kind < 0.75 ? (rnd() < 0.6 ? EAR : FERN) : kind < 0.88 ? BANANA : SHRUB;
        if (cell === BANANA && uu < 7) continue;
        plant(api, x, gy(lat, z) - 0.05, z, SIZE[cell] * rr(0.75, 1.25), cell, rr(0.85, 1.1));
      }
    }
  }
}

export default {
  id: 'jungle', name: 'Jungle', style: 1.8, ground: 0x1c3214, map: 'rgba(14,44,20,0.8)',
  lamps: false, skyline: 0, haze: 1.0,
  water: { tint: [0.02, 0.05, 0.035], rough: 0.14, refl: [0.5, 0.68, 0.52] },     // a jade, brown-green river (lead, 2026-12-05)
  trees: true, kit: true, kitLod: 120,
  kitLods: { reflector: 90, stones_a: 70, boulder_a: 110, boulder_b: 110, boulder_c: 110, log_a: 80, roots_a: 80, karst_a: 280, karst_b: 280, waterfall_a: 420, tower_a: 700, tower_b: 700 },
  textures: ['jungle_floor', 'jungle_soil', 'jungle_rock', 'jungle_moss'],
  bump(len, rnd) { return (rnd() * 2 - 1) * 0.015 * len; },
  make, profile, build,
  groundGLSL: /* glsl */`
    // Rainforest floor: dark soil under a cover of small green leaves and creepers, mossy green
    // drifts, red laterite where the ground is steep (banks, cuttings), grey limestone on the
    // steepest faces, wet mud along the river and the shallows painted between the water sheet
    // and the river's surface (riverF in jungle.js: hs is this point's height over the water).
    float slope = 1.0 - n.y;
    float rF = 1.4 + 0.7 * (1.0 - cos(gp.y * 0.0016362461737)) + 0.4 * (1.0 - cos(gp.y * 0.0049087385212 + 0.7));
    float hs = hRel + rF;
    // noise at periods that divide the floating origin's 3840 m
    vec4 n1 = texture2D(uNoise, gp * 0.0078125 + 0.31);
    vec4 n2 = texture2D(uNoise, gp * 0.03125 + 0.13);
    vec4 n3 = texture2D(uNoise, gp * 0.15625 + 0.57);
    float fp = max(gf.x, gf.y);
    float vg = lat - (side < 0.0 ? 11.45 : 37.35);
    float flt = 1.0 - smoothstep(0.08, 0.2, slope);
    float verge = (1.0 - smoothstep(2.0, 4.5, vg + 1.4 * (n3.b - 0.5))) * (1.0 - smoothstep(0.6, 1.6, abs(hRel)));
    float moss = smoothstep(0.56, 0.72, n2.a * 0.7 + n3.r * 0.4) * flt;
    float soil = smoothstep(0.14, 0.26, slope + 0.12 * (n2.g - 0.5) + 0.06 * (tx.b - 0.5));
    float rock = smoothstep(0.62, 0.78, slope + 0.15 * (n2.r - 0.5));
    float mud = 1.0 - smoothstep(0.3, 1.1, hs + 0.4 * (n3.g - 0.5));
    float wet = 1.0 - smoothstep(0.05, 0.6, hs + 0.2 * (n3.r - 0.5));
    // plain colours (each photo set's mean, tinted): what the layers average to far away
    vec3 cF = vec3(0.07, 0.075, 0.025) * (0.8 + 0.4 * n2.b);
    vec3 cM = vec3(0.03, 0.065, 0.016) * (0.8 + 0.4 * n3.a);
    vec3 cS = vec3(0.15, 0.055, 0.03) * (0.85 + 0.3 * n2.g);
    vec3 cR = vec3(0.23, 0.225, 0.205) * (0.85 + 0.3 * n3.g);
    vec3 lF = cF, lM = cM, lS = cS, lR = cR;
    vec2 nF = vec2(0.0), nM = vec2(0.0), nS = vec2(0.0), nR = vec2(0.0);
    float rF_ = 0.85, rM = 0.9, rS = 0.9, rR = 0.75;
    float fade = 1.0 - smoothstep(140.0, 480.0, dist);
#if HS_Q > 0
    if (uKitZ > 0.5 && kOn > 0.5 && fade > 0.001) {
      vec3 c, o; vec2 nn;
      hsKitS(6.0, vec3(gp / 2.5, ZT_JUNGLE_FLOOR), gdx / 2.5, gdy / 2.5, c, o, nn);
      lF = c * vec3(0.7, 0.82, 0.62) * (0.7 + 0.3 * o.r) * (0.8 + 0.3 * n2.b); nF = nn; rF_ = mix(0.9, o.g, 0.6);
      if (moss > 0.01 || verge > 0.01) {
        hsKitS(6.0, vec3(gp / 2.0, ZT_JUNGLE_MOSS), gdx / 2.0, gdy / 2.0, c, o, nn);
        lM = cM * hsKitDet(c, vec3(0.293, 0.1783, 0.0567), 1.0, 0.15) * (0.75 + 0.3 * o.r); nM = nn; rM = mix(0.9, o.g, 0.6);
      }
      if (soil > 0.01 || mud > 0.01) {
        hsKitS(6.0, vec3(gp / 3.0, ZT_JUNGLE_SOIL), gdx / 3.0, gdy / 3.0, c, o, nn);
        lS = c * vec3(1.05, 0.95, 0.9) * (0.75 + 0.3 * o.r); nS = nn; rS = mix(0.9, o.g, 0.6);
      }
      if (rock > 0.01) {
        bool fx = abs(n.x) > abs(n.z);
        vec2 ru = fx ? vec2(vHsZ, vHsW.y) : vec2(vHsW.x, vHsW.y);
        vec2 rdx = fx ? wdx.zy : wdx.xy, rdy = fx ? wdy.zy : wdy.xy;
        hsKitS(6.0, vec3(ru / 4.0, ZT_JUNGLE_ROCK), rdx / 4.0, rdy / 4.0, c, o, nn);
        lR = cR * hsKitDet(c, vec3(0.2923, 0.2722, 0.247), 1.2, 0.4) * (0.65 + 0.35 * o.r); nR = nn; rR = mix(0.8, o.g, 0.7);
      }
    }
#endif
    // the verge: short green cover and creepers on red earth
    vec3 fl = mix(lF, lM, max(moss * 0.85, verge * 0.6));
    vec3 sl = lS;
    // mud by the river: the laterite, wet and dark
    sl = mix(sl, lS * vec3(0.42, 0.4, 0.38), wet);
    lotC = mix(fl, sl, max(soil, mud * 0.9));
    lotC = mix(lotC, mix(lR, lR * vec3(0.6, 0.85, 0.55), moss * 0.6), rock);
    gr = mix(mix(mix(rF_, rM, moss), rS, max(soil, mud)), rR, rock);
    gr = mix(gr, 0.35, wet * mud);
    vec2 nm = mix(mix(mix(nF, nM, moss), nS, max(soil, mud)), nR, rock);
    hsCN = vec3(nm.x, 0.0, nm.y) * fade * 0.9;
    // the shallows: between the sheet and the surface the ground is drawn as water, muddy green
    // over the bank, deepening into the sheet's own colour (world.js m.water)
    float dep = -hs;
    float shw = smoothstep(-0.03, 0.04, dep);
    vec3 deepC = vec3(0.008, 0.022, 0.03) + uHzAway * vec3(0.05, 0.07, 0.08);
    // jade-green over the muddy bed, brown-green at the edge, then into the sheet's own colour
    vec3 shC = mix(vec3(0.075, 0.08, 0.035), vec3(0.03, 0.075, 0.05), smoothstep(0.05, 0.6, dep));
    shC = mix(shC, vec3(0.012, 0.04, 0.032), smoothstep(0.6, 1.5, dep));
    shC = mix(shC, deepC, smoothstep(1.4, ${DS.toFixed(2)} - 0.05, dep));
    // the current: faint streaks of foam drifting downstream, and ripples
    vec4 n4 = texture2D(uNoise, vec2(gp.x * 0.05, gp.y * 0.0125 - uTime * 0.02));
    vec4 n5 = texture2D(uNoise, gp * 0.3125 + vec2(0.0, -uTime * 0.05));
    float flow = smoothstep(0.62, 0.8, n4.r * 0.7 + n3.b * 0.4) * (1.0 - smoothstep(0.0, 0.8, dep)) * (1.0 - smoothstep(0.1, 0.4, fp));
    shC = mix(shC, vec3(0.42, 0.44, 0.4), flow * 0.3 * shw);
    lotC = mix(lotC, shC, shw);
    gr = mix(gr, 0.06, shw);
    hsCN = mix(hsCN, vec3(n5.r - 0.5, 0.0, n5.g - 0.5) * 0.3 * (1.0 - smoothstep(0.2, 0.6, fp)), shw);
    // far off: the forest's canopy (a mottled deep green), laterite and limestone on the steep
    // ground, the river's banks
    vec3 can = vec3(0.022, 0.048, 0.014) * (0.6 + 0.8 * n1.g) * (0.8 + 0.4 * n2.r);
    gFarC = mix(mix(can, cS, soil * 0.7), cR, rock);
    gFarC = mix(gFarC, lotC, max(wet, shw));
    gFar0 = 140.0; gFar1 = 480.0;
    gA = 0.0;`,
};
