// Snowy pass zone (2026-12-05): a winter mountain pass. The road climbs over the pass (the
// zone's bump is a crest) through sections dealt per zone (make): an open valley floor of deep
// snow with the groves held back, a forest pass with snow-laden firs close on both sides, a rock
// cutting blasted through a spur (grey rock faces, snow on every ledge), and a ledge where the
// ground drops away steeply on one side with a view across to the peaks while the mountain
// rises on the other. Beyond, on both sides, high snowy ridges; far off, kit peaks.
// Contract: js/zones/index.js. Assets: assets/env/zones/alpine/ (kit.glb, trees/),
// assets/env/zones/tex/alpine_*.jpg; all built by script in tools/blender/zonekit/alpine/.
import { ZONE_TEX } from './index.js';

const U = [0, 4, 9, 16, 26, 40, 60, 90, 135, 200, 300, 450, 700, 1050, 1690];
const smooth = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
const lerp = (a, b, t) => a + (b - a) * t;
const TAU = Math.PI * 2;

// section kinds (the whole road) and side shapes (each side of a section)
const VALLEY = 0, FOREST = 1, CUT = 2, LEDGE = 3;
const OPEN = 0, WOOD = 1, FACE = 2, DROP = 3, WALL = 4;
const BLEND = 90;             // metres either side of a section boundary the shapes blend over
const END_NEAR = 160;         // near shapes ease to plain snowfield over this at the zone's ends
const END_FAR = 520;          // and the mountains come down over this

// Near ground by side shape: heights over the road at U[2..7] (9 .. 90 m out).
const NEAR = {
  [OPEN]: [0.25, 0.6, 1.1, 1.8, 2.8, 4.2],
  [WOOD]: [0.7, 2.0, 3.8, 6.2, 9.0, 13.0],
  [FACE]: [5.0, 12.0, 15.5, 18.0, 21.0, 25.0],
  [DROP]: [-2.5, -11.0, -24.0, -40.0, -58.0, -76.0],
  [WALL]: [3.5, 10.0, 17.0, 25.0, 35.0, 48.0],
};
// Mountains: heights over the 90 m height at U[8..14] (135 .. 1690 m out).
const MTN = [5, 12, 28, 58, 100, 140, 170];
// A drop side: the valley floor below, then the far side's slopes rising to the peaks.
const MTN_DROP = [-12, -12, 0, 40, 95, 140, 170];

// One side's shape: kind, a height scale, and whether firs grow close.
function sideOf(kind, rnd) {
  return { kind, a: 0.8 + 0.4 * rnd(), trees: kind === WOOD ? 1 : kind === OPEN ? 0.35 : kind === WALL ? 0.6 : kind === FACE ? 0.4 : 0.25 };
}

function make(zone, rnd) {
  const S = [];
  let z = zone.start, last = -1;
  const W = [3, 3.5, 2, 2];        // valley, forest, cut, ledge
  const tot = W.reduce((a, b) => a + b, 0);
  while (z < zone.end) {
    let kind;
    do {
      let t = rnd() * tot, k = 0;
      while (t > W[k]) { t -= W[k]; k++; }
      kind = k;
    } while (kind === last);
    if (!S.length) kind = rnd() < 0.5 ? VALLEY : FOREST;
    last = kind;
    const len = kind === CUT ? 220 + rnd() * 200 : kind === LEDGE ? 300 + rnd() * 300 : 300 + rnd() * 360;
    let R, L;
    if (kind === VALLEY) { R = sideOf(OPEN, rnd); L = sideOf(OPEN, rnd); }
    else if (kind === FOREST) { R = sideOf(WOOD, rnd); L = sideOf(WOOD, rnd); }
    else if (kind === CUT) {
      const one = rnd() < 0.35, s = rnd() < 0.5 ? -1 : 1;
      R = sideOf(one && s > 0 ? WOOD : FACE, rnd); L = sideOf(one && s < 0 ? WOOD : FACE, rnd);
    } else {
      // the drop more often on the far side (rooms stand on our right), the wall facing it
      const s = rnd() < 0.35 ? -1 : 1;
      R = sideOf(s < 0 ? DROP : WALL, rnd); L = sideOf(s > 0 ? DROP : WALL, rnd);
    }
    S.push({ z0: z, z1: Math.min(zone.end, z + len), kind, R, L, seed: (rnd() * 1e6) | 0 });
    z += len;
  }
  zone.data.S = S;
  zone.data.m = [rnd() * TAU, rnd() * TAU, rnd() * TAU, rnd() * TAU, rnd() * TAU, rnd() * TAU];
}

function secAt(S, z) {
  let lo = 0, hi = S.length - 1;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (S[m].z0 <= z) lo = m; else hi = m - 1; }
  return lo;
}

// Near heights (6) and the drop share of one side at z, blended across section boundaries and
// eased to open snowfield at the zone's ends. Shared scratch: copy what must be kept.
const _N = [0, 0, 0, 0, 0, 0];
const _P = { N: _N, drop: 0, wall: 0, face: 0, trees: 0, kind: OPEN, sec: null, wt: 1 };
function shape(zone, side, z) {
  const S = zone.data && zone.data.S, P = _P;
  if (!S || !S.length) { for (let i = 0; i < 6; i++) _N[i] = NEAR[OPEN][i]; P.drop = P.wall = P.face = 0; P.trees = 0.3; P.kind = OPEN; P.sec = null; P.wt = 1; return P; }
  const k = secAt(S, z), s = S[k], a = side < 0 ? s.R : s.L;
  let b = null, w = 0;
  if (z - s.z0 < BLEND && k > 0) { b = side < 0 ? S[k - 1].R : S[k - 1].L; w = 0.5 - 0.5 * smooth((z - s.z0) / BLEND); }
  else if (s.z1 - z < BLEND && k < S.length - 1) { b = side < 0 ? S[k + 1].R : S[k + 1].L; w = 0.5 - 0.5 * smooth((s.z1 - z) / BLEND); }
  const wt = smooth((z - zone.start) / END_NEAR) * smooth((zone.end - z) / END_NEAR);
  const A = NEAR[a.kind], B = b ? NEAR[b.kind] : A, O = NEAR[OPEN];
  for (let i = 0; i < 6; i++) {
    const h = b ? lerp(A[i] * a.a, B[i] * b.a, w) : A[i] * a.a;
    _N[i] = lerp(O[i], h, wt);
  }
  const f = (q) => (b ? lerp(a.kind === q ? 1 : 0, b.kind === q ? 1 : 0, w) : a.kind === q ? 1 : 0) * wt;
  P.drop = f(DROP); P.wall = f(WALL); P.face = f(FACE);
  P.trees = b ? lerp(a.trees, b.trees, w) : a.trees;
  P.kind = w > 0.5 && b ? b.kind : a.kind; P.sec = s; P.wt = wt;
  return P;
}

// The ridge line along z (0.45 .. 1.35): peaks and cols a few hundred metres apart.
function ridge(zone, side, z, i) {
  const m = zone.data && zone.data.m ? zone.data.m : [0, 0, 0, 0, 0, 0], o = side < 0 ? 0 : 3;
  const v = 0.5 * Math.sin(z * 0.0023 + m[o] + i * 0.4) + 0.3 * Math.sin(z * 0.0057 + m[o + 1] - i * 0.7) + 0.2 * Math.sin(z * 0.0131 + m[o + 2] + i);
  return 0.9 + 0.45 * v;
}

function profile(side, z, H, zone) {
  const P = shape(zone, side, z);
  H[1] = 0;
  for (let i = 2; i < 8; i++) H[i] = P.N[i - 2];
  // small drifts and hummocks on the near ground (not on the faces)
  const ph = side * 1.7 + (zone.data && zone.data.m ? zone.data.m[4] : 0);
  for (let i = 3; i < 8; i++) H[i] += (1 - P.face) * (1 - P.drop) * 0.6 * (i - 2) * 0.25 * Math.sin(z * 0.019 + U[i] * 0.05 + ph);
  const ew = zone.end !== undefined ? smooth((z - zone.start) / END_FAR) * smooth((zone.end - z) / END_FAR) : 1;
  for (let i = 8; i < H.length; i++) {
    const r = ridge(zone, side, z, i), k = i - 8;
    const m = lerp(MTN[k], MTN_DROP[k], P.drop) * r;
    H[i] = H[7] + m * lerp(0.35, 1, ew) + (k >= 4 ? 0 : 0);
  }
}

// ---------------------------------------------------------------- scenery

let _L = null;
function layers() {
  if (_L) return _L;
  const f = (n) => ZONE_TEX.indexOf(n) + 1;
  _L = { rock: f('alpine_rock'), scree: f('alpine_scree') };
  return _L;
}

const CUTS = ['cut_a', 'cut_b', 'cut_c'];
const BOULDERS = ['boulder_a', 'boulder_b', 'boulder_c'];
const OUTCROPS = ['outcrop_a', 'outcrop_b'];
const FAR = ['horn_a', 'cone_a', 'massif_a', 'massif_b'];
const FAR_R = [1100, 1250, 900, 800];       // their reach across the road from the middle (massifs lie along it)
const FAR_H = [760, 820, 560, 420];
const FAR_S = [0.55, 0.45, 0.6, 0.7];
const FAR_LEN = [0, 0, 1300, 1000];        // the ridges' half length along the road
const FAR_PICK = [0, 0, 1, 2, 3, 2];       // horns twice as often as the lone cone
const u01 = (h) => (h >>> 8) / 16777216;

// The kit along one side of a chunk.
function props(api, side, e, z0, z1, low) {
  const zone = api.zone, L = layers(), q = api.density;
  const flip = side < 0 ? 0 : Math.PI;
  const ok = (x, z, r) => side > 0 || api.clear(x, z, r);
  const gy = (lat, z) => api.groundY(side, lat, z);
  const rockX = [L.rock, 0.55, 4, 0], bouldX = [L.rock, 0.75, 2.5, 0];
  // 1. the plowed bank along the verge, a segment every 10 m (12 m long: they overlap); now and
  // then a gap, a lower run where the plough passed close, a heap where it turned
  for (let z = Math.ceil(z0 / 10) * 10 + (side < 0 ? 0 : 5); z < z1; z += 10) {
    const h = api.hash(Math.round(z), side + 3), run = 0.5 + 0.5 * Math.sin(z * 0.013 + side * 2.1) * Math.sin(z * 0.0047 + 1.3);
    if (u01(h * 37) < 0.08) continue;
    // 1.75 m out: with the yaw jitter over a half length of up to 7.5 m an end stays 1.5 m clear
    const lat = e + 1.75 + 0.5 * u01(h), x = api.x(side, lat, z);
    if (!ok(x, z, 3)) continue;
    const sy = (0.55 + 0.9 * run) * (0.8 + 0.4 * u01(h * 7)) * (u01(h * 41) < 0.06 ? 1.6 : 1);
    api.place(['bank_a', 'bank_b', 'bank_c'][h % 3], x, api.height(z) + 0.02, z, api.heading(z) + flip + (u01(h * 3) - 0.5) * 0.06,
      [0.75 + 0.5 * u01(h * 5), sy, 0.9 + 0.2 * u01(h * 11)]);
  }
  // 2. snow poles every 40 m (amber reflectors: the road's edge by headlight)
  for (let z = Math.ceil(z0 / 40) * 40 + (side < 0 ? 0 : 20); z < z1; z += 40) {
    const x = api.x(side, e + 1.8, z);
    if (!ok(x, z, 1.5)) continue;
    api.place('pole', x, api.height(z), z, api.heading(z) + flip, 1);
  }
  // 3. rock faces: a cutting's (and a ledge's mountain wall), a segment every 16 m
  for (let k = Math.ceil(z0 / 16); k * 16 < z1; k++) {
    const z = k * 16, P = shape(zone, side, z), f = Math.max(P.face, P.wall * 0.8);
    if (f < 0.35) continue;
    const h = api.hash(k, side * 31 + 7), lat = e + 4.4 + 0.8 * u01(h), x = api.x(side, lat, z);
    if (!ok(x, z, 14)) continue;
    const top = gy(e + 26, z) - api.height(z);
    const sy = Math.max(0.35, Math.min(1.5, top / 16)) * (0.55 + 0.45 * f) * (0.95 + 0.1 * u01(h * 9));
    api.place(CUTS[h % 3], x, api.height(z) - 0.5, z, api.heading(z) + flip + (u01(h * 3) - 0.5) * 0.06, [1, sy, 0.95 + 0.1 * u01(h * 11)], null, rockX);
    // fallen blocks at the foot
    if (!low && u01(h * 13) < 0.5) {
      const bz = z + (u01(h * 17) - 0.5) * 12, bl = e + 3.4 + u01(h * 19), s = 0.3 + 0.4 * u01(h * 23);
      api.place(BOULDERS[(h >>> 4) % 3], api.x(side, bl, bz), gy(bl, bz) - 0.15, bz, u01(h * 29) * TAU, s, null, bouldX);
    }
  }
  // 4. boulders poking through the snow, outcrops further out
  const nb = Math.round((low ? 4 : 8) * q);
  for (let i = 0; i < nb; i++) {
    const z = api.rr(z0, z1), P = shape(zone, side, z);
    const u = P.face > 0.5 ? api.rr(26, 90) : 7 + Math.pow(api.rnd(), 1.4) * 110;
    const lat = e + u, x = api.x(side, lat, z);
    if (!ok(x, z, 3)) continue;
    const s = api.rnd() < 0.2 ? api.rr(1.2, 2.2) : api.rr(0.35, 1.1);
    api.place(BOULDERS[(api.rnd() * 3) | 0], x, gy(lat, z) - 0.35 * s, z, api.rnd() * TAU, [s * api.rr(0.85, 1.2), s * api.rr(0.7, 1.05), s * api.rr(0.85, 1.2)], null, bouldX);
  }
  for (let i = 0; i < (low ? 1 : 2); i++) {
    const z = api.rr(z0, z1), P = shape(zone, side, z);
    if (api.rnd() > 0.35 + 0.4 * (P.wall + P.face)) continue;
    const far = api.rnd() < 0.5, u = far ? api.rr(140, 420) : api.rr(P.face > 0.5 ? 28 : 14, 120);
    const lat = e + u, x = api.x(side, lat, z);
    if (!ok(x, z, 9)) continue;
    const s = far ? api.rr(2.5, 5) : api.rr(0.8, 1.8);
    // set into the slope: on its lowest side's ground, a low hump with snow on its top
    const yb = Math.min(gy(lat, z), gy(lat - 2.5 * s, z), gy(lat + 2.5 * s, z)) - 0.5 * s;
    api.place(OUTCROPS[(api.rnd() * 2) | 0], x, yb, z, api.rnd() * TAU, [s, s * api.rr(0.55, 0.95), s], null, [L.rock, 0.75, 5, 0]);
  }
  // 5. the high peaks and ridges (one every few chunks a side, on a grid of the road). The
  // world's fog closes at about 0.97 of the view distance (1400 m on high), so they stand
  // within it: kept clear of the road by their reach, their feet buried deep in the hills.
  {
    const k = Math.floor(z0 / 120), h = api.hash(k, side * 77 + 5);
    if (u01(h) < 0.3) {
      let pc = FAR_PICK[(h >>> 3) % 6];
      const j = 0.85 + 0.3 * u01(h * 7 + 3), z = z0 + 120 * u01(h * 3 + 1);
      // none spilling past the zone's ends into the next zone: a ridge near an end gives way
      // to a lone peak, and a peak too near it to nothing
      const room = zone.end !== undefined ? Math.min(z - zone.start, zone.end - z) - 250 : 1e9;
      if (pc >= 2 && room < FAR_LEN[pc] * FAR_S[pc] * j) pc = (h >>> 5) % 3 ? 0 : 1;
      const s = FAR_S[pc] * j, reach = FAR_R[pc] * s;
      if (room > reach) {
        const lat = e + Math.max(reach * 0.85 + 150, 640 + 420 * u01(h * 5 + 2)), x = api.x(side, lat, z);
        const yb = gy(Math.min(lat, e + 1600), z) - FAR_H[pc] * s * 0.22;
        const yaw = pc >= 2 ? api.heading(z) + (u01(h * 13) - 0.5) * 0.4 : u01(h * 11) * TAU;
        api.place(FAR[pc], x, yb, z, yaw, [s, s * (0.9 + 0.3 * u01(h * 17)), s]);
      }
    }
  }
}

// The zone's tree kit (assets/env/zones/alpine/trees/, kit.json game_cell): 0 spruce, 1 fir,
// 2 young fir, 3 larch (bare), 4 birch (bare), 5 snowed-over dwarf pine.
const SPRUCE = 0, FIR = 1, YOUNG = 2, LARCH = 3, BIRCH = 4, SHRUB = 5;
const SIZE = [[14, 22], [9, 14], [2.2, 5], [13, 17], [8, 11], [0.8, 1.5]];

// How likely a tree stands u metres out at z on this side (0..1): dense in the forest pass,
// groves in the valley (held back from the road), none on the rock faces, thinning toward
// the treeline high up.
function treeP(api, P, side, u, z, hRel) {
  const m = api.zone.data.m || [0, 0, 0, 0, 0, 0], o = side < 0 ? 0 : 3;
  let p = P.trees;
  if (P.face > 0.3 && u < 30) return 0;
  if (P.wall > 0.3 && u < 14) return 0;
  if (P.drop > 0.5 && u < 28) p *= 0.35;
  const grove = Math.sin(z * 0.0131 + m[o] + u * 0.007) * Math.sin(u * 0.037 + z * 0.0041 + m[o + 2]);
  if (P.kind === OPEN) p = u < 45 ? 0.04 + 0.5 * smooth((grove - 0.25) / 0.3) * smooth((u - 25) / 20) : 0.15 + 0.85 * smooth((grove + 0.1) / 0.5);
  else p *= (0.55 + 0.45 * smooth((grove + 0.6) / 0.6)) * (u > 22 && u < 45 ? 0.8 : 1);     // the rows behind the first are mostly hidden: fewer of them
  return p * (1 - 0.9 * smooth((hRel - 70) / 140));
}

function species(api, P, u) {
  const r = api.rnd();
  if (u < 40 && r < 0.06) return api.rnd() < 0.5 ? BIRCH : LARCH;
  if (u > 30 && r < 0.09) return LARCH;
  if (u < 25 && r < 0.2) return YOUNG;
  return api.rnd() < (P.kind === OPEN ? 0.45 : 0.62) ? SPRUCE : FIR;
}

function build(api, z0, z1) {
  const zone = api.zone, q = api.density, low = api.quality === 'low';
  for (const side of [-1, 1]) {
    const e = side < 0 ? api.EDGE : api.EDGE_L;
    props(api, side, e, z0, z1, low);
    // trees on jittered grids in three bands: close by the road, thinner beyond, sparse far
    // out on the mountainsides (only ever far cards)
    const bands = [[6, 45, 9], [45, 160, 17], [160, low ? 300 : 480, 22]];
    for (const [ua, ub, sp0] of bands) {
      const sp = sp0 / Math.sqrt(q);
      for (let zz = z0 + api.rnd() * sp * 0.5; zz < z1; zz += sp) {
        for (let u = ua + api.rnd() * sp * 0.5; u < ub; u += sp) {
          const z = zz + (api.rnd() - 0.5) * sp * 0.9, uu = u + (api.rnd() - 0.5) * sp * 0.9;
          if (z < z0 || z >= z1 || uu < 6) continue;
          const P = shape(zone, side, z), lat = e + uu, gy = api.groundY(side, lat, z);
          if (api.rnd() > treeP(api, P, side, uu, z, gy - api.height(z))) continue;
          const x = api.x(side, lat, z);
          if (side < 0 && !api.clear(x, z, 4)) continue;
          const sp1 = species(api, P, uu), S = SIZE[sp1];
          api.ztree(x, gy - 0.2, z, api.rr(S[0], S[1]) * (uu > 160 ? 1.1 : 1), sp1, api.rr(0.85, 1.05));
          // a young fir or a snowed-over dwarf pine beside some of the near ones
          if (uu < 40 && api.rnd() < 0.3) {
            const zs = z + api.rr(-3.5, 3.5), us = uu + api.rr(-2.5, 3.5), ls = e + us, sp2 = api.rnd() < 0.55 ? YOUNG : SHRUB;
            if (us > 5.5 && zs >= z0 && zs < z1 && (side > 0 || api.clear(api.x(side, ls, zs), zs, 3))) api.ztree(api.x(side, ls, zs), api.groundY(side, ls, zs) - 0.15, zs, api.rr(SIZE[sp2][0], SIZE[sp2][1]), sp2, api.rr(0.9, 1.05));
          }
        }
      }
    }
    // dwarf pines buried in the snow out on the open ground, in loose clusters
    const nc = Math.round((low ? 3 : 7) * q);
    for (let c = 0; c < nc; c++) {
      const zc = api.rr(z0, z1), P = shape(zone, side, zc);
      if (P.face > 0.5) continue;
      const uc = 7 + Math.pow(api.rnd(), 1.5) * 60, n = 2 + ((api.rnd() * 4) | 0);
      for (let i = 0; i < n; i++) {
        const z = zc + api.rr(-4, 4), uu = uc + api.rr(-3, 3);
        if (uu < 6 || z < z0 || z >= z1) continue;
        const lat = e + uu, x = api.x(side, lat, z);
        if (side < 0 && !api.clear(x, z, 2)) continue;
        api.ztree(x, api.groundY(side, lat, z) - 0.1, z, api.rr(0.7, 1.4), SHRUB, api.rr(0.9, 1.05));
      }
    }
  }
}

export default {
  id: 'alpine', name: 'Snowy pass', style: 1.6, ground: 0xd5dce6, map: 'rgba(214,222,232,0.8)',
  lamps: false, skyline: 0, haze: 0.75,
  kit: true, trees: true, kitLod: 140,
  kitLods: { bank_a: 70, bank_b: 70, bank_c: 70, pole: 60, boulder_a: 90, boulder_b: 90, boulder_c: 90, cut_a: 200, cut_b: 200, cut_c: 200 },
  bump(len, rnd) { return (0.75 + 0.25 * rnd()) * 0.035 * len / Math.PI; },
  textures: ['alpine_snow', 'alpine_slush', 'alpine_rock', 'alpine_scree'],
  make, profile, build,
  groundGLSL: /* glsl */`
    // Snowfield. Deep clean snow (blue-white, wind-smoothed, drifts), dirty plowed slush and grit
    // along the verge, grey rock where the ground is steep with snow lying on its ledges, scree
    // on the talus below. Each layer is a photo set blended here (assets/env/zones/tex/alpine_*);
    // the snow keeps mostly the photo's relief, little of its colour. Noise at periods dividing
    // 3840 m (vHsZ stays seamless).
    float slope = 1.0 - n.y;
    // metres past this side's barrier foot (side: -1 our right, +1 the far left)
    float u0 = lat - (side < 0.0 ? 11.45 : 37.35);
    vec4 n1 = texture2D(uNoise, gp * 0.0078125 + 0.19);
    vec4 n2 = texture2D(uNoise, gp * 0.03125);
    vec4 n3 = texture2D(uNoise, gp * 0.15625 + 0.37);
    float fade = 1.0 - smoothstep(260.0, 900.0, dist);
    // snow: about 0.78 albedo, cooler in the wind-packed hollows
    vec3 snow = vec3(0.75, 0.78, 0.83) * (0.95 + 0.05 * n1.r);
    snow = mix(snow, vec3(0.68, 0.73, 0.82), 0.4 * smoothstep(0.5, 0.8, n2.b));
    // the verge: plowed slush, grit and meltwater the first metres past the barrier
    float vg = 1.0 - smoothstep(2.0, 5.0, u0 + 1.6 * (n3.r - 0.5) + 1.2 * (n2.g - 0.5) + 6.0 * smoothstep(1.5, 4.0, hRel));
    // rock where steep, the snow holding on ledges: broken by height bands and noise
    float bnd = texture2D(uNoise, vec2(gp.x * 0.0625 + gp.y * 0.03125, vHsW.y * 0.09)).r;
    float hi = smoothstep(30.0, 160.0, hRel);           // above the forest: bare, wind-scoured, rockier
    float rk = smoothstep(0.26 - 0.1 * hi, 0.4 - 0.1 * hi, slope + 0.2 * (n2.r - 0.5) + 0.16 * (bnd - 0.5));
    // outcrops breaking through on the moderate slopes of the mountains
    rk = max(rk, smoothstep(0.66 - 0.12 * hi, 0.74 - 0.12 * hi, n1.a * 0.55 + n2.a * 0.3 + slope * 0.9) * smoothstep(0.1, 0.2, slope));
    float scr = smoothstep(0.24, 0.36, slope + 0.12 * (n3.a - 0.5)) * (1.0 - rk);      // only on the steeper banks: snow lies on the rest
    vec3 cR = vec3(0.09, 0.09, 0.095) * (0.75 + 0.5 * n2.a) * (0.85 + 0.3 * bnd);
    vec3 cS = mix(vec3(0.19, 0.185, 0.18), snow, 0.5 + 0.3 * n3.g);
    vec3 cV = mix(vec3(0.17, 0.16, 0.145), vec3(0.42, 0.42, 0.42), smoothstep(0.3, 0.75, n3.b)) * (0.85 + 0.3 * tx.r);
    // snow streaks down the rock faces (gullies and chutes): narrow across the slope, long down it
    float stk = smoothstep(0.5, 0.68, texture2D(uNoise, vec2((gp.x + gp.y) * 0.03125, vHsW.y * 0.0045 + 0.61)).g + 0.25 * (n1.b - 0.5)) * smoothstep(40.0, 160.0, dist);
    // far: by slope (distant mountains keep their rock and snow); the far rock a little lighter
    // than the near so a shaded face reads grey, not black
    gFarC = mix(mix(snow, cS, scr * 0.8), mix(cR * 1.5, snow * 0.92, stk * 0.7), rk); gFar0 = 400.0; gFar1 = 1300.0;
    vec3 lN = snow, lV = cV, lS = cS, lR = mix(cR, snow, stk * 0.7);
    vec2 nN = vec2(0.0), nV = vec2(0.0), nS = vec2(0.0), nR = vec2(0.0);
    float rN = 0.7, rV = 0.55, rS = 0.9, rR = 0.85;
#if HS_Q > 0
    if (uKitZ > 0.5 && kOn > 0.5 && fade > 0.001) {
      vec3 c, o; vec2 nn;
      // the photos only where they still show: the snow's fine relief to about 300 m, the
      // rock and scree to 700 m (the mountainsides past that are the procedural mix above)
      float kN = 1.0 - smoothstep(180.0, 320.0, dist), kR = 1.0 - smoothstep(450.0, 700.0, dist);
      if (kN > 0.001) {
        hsKitS(6.0, vec3(gp / 3.0, ZT_ALPINE_SNOW), gdx / 3.0, gdy / 3.0, c, o, nn);
        lN = snow * mix(vec3(1.0), hsKitDet(c, vec3(0.3793, 0.379, 0.3841), 0.5, 0.0), (1.0 - smoothstep(30.0, 140.0, dist))) * mix(1.0, 0.9 + 0.1 * o.r, kN);
        nN = nn * 1.3 * kN; rN = mix(0.7, mix(0.75, o.g, 0.5), kN);
      }
      if (vg > 0.01 && kN > 0.001) {
        hsKitS(6.0, vec3(gp / 2.0, ZT_ALPINE_SLUSH), gdx / 2.0, gdy / 2.0, c, o, nn);
        lV = cV * hsKitDet(c, vec3(0.3607, 0.3567, 0.3479), 1.1, 0.3) * (0.8 + 0.2 * o.r); nV = nn; rV = mix(0.5, o.g, 0.5);
      }
      if (scr > 0.01 && kR > 0.001) {
        hsKitS(6.0, vec3(gp / 2.5, ZT_ALPINE_SCREE), gdx / 2.5, gdy / 2.5, c, o, nn);
        float sn = smoothstep(0.35, 0.65, o.b + 0.4 * (n3.g - 0.5));     // snow in the hollows, stones out
        lS = mix(vec3(0.2, 0.19, 0.18) * hsKitDet(c, vec3(0.1891, 0.1771, 0.1586), 1.0, 0.4), snow, 1.0 - sn); nS = nn * sn; rS = mix(0.72, o.g, sn);
        lS = mix(cS, lS, kR); nS *= kR;
      }
      if (rk > 0.01 && kR > 0.001) {
        bool fx = abs(n.x) > abs(n.z);
        vec2 ru = fx ? vec2(vHsZ, vHsW.y) : vec2(vHsW.x, vHsW.y);
        vec2 rdx = fx ? wdx.zy : wdx.xy, rdy = fx ? wdy.zy : wdy.xy;
        hsKitS(6.0, vec3(ru / 4.0, ZT_ALPINE_ROCK), rdx / 4.0, rdy / 4.0, c, o, nn);
        lR = cR * hsKitDet(c, vec3(0.0634, 0.0583, 0.0527), 1.0, 0.3) * (0.7 + 0.3 * o.r); nR = nn; rR = mix(0.85, o.g, 0.6);
        // snow lying on the rock's own ledges (its height map's high, flatter spots)
        float ls = smoothstep(0.62, 0.8, o.b + 0.3 * (n3.r - 0.5)) * (1.0 - smoothstep(0.45, 0.7, slope));
        ls = max(ls, stk * 0.7);
        lR = mix(lR, snow, ls); nR *= 1.0 - ls;
        lR = mix(mix(cR, snow, stk * 0.7), lR, kR); nR *= kR;
      }
    }
#endif
    lotC = mix(lN, lS, scr);
    lotC = mix(lotC, lR, rk);
    lotC = mix(lotC, lV, vg);
    gr = mix(mix(mix(rN, rS, scr), rR, rk), rV, vg);
    // drifts: broad soft undulations in the snow's shading
    vec2 dr = vec2(n2.r - 0.5, n2.g - 0.5) * 0.5 + vec2(n3.b - 0.5, n3.a - 0.5) * 0.12;
    vec2 nm = mix(mix(mix(nN + dr, nS, scr), nR, rk), nV, vg);
    hsCN = vec3(nm.x, 0.0, nm.y) * fade;
    gA = 0.0;`,
};
