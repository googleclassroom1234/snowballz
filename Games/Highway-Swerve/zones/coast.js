// Coast zone (2026-12-05): a highway along a rocky coast. The sea lies on one side (our right in
// most zones), the road runs on a shelf above it: sections dealt per zone (make) of a high cliff
// shelf (the sea far below, a rocky foot), a low shore (a grassy bank down to a sandy beach), a
// headland (a rock knoll on the sea side, the road in a cut) and a cove (a wide beach bay with
// stacks offshore). Inland a weathered sandstone bluff rises from the road, grass and scrub on
// top. The terrain comes from the profile, the sea from api.water in strips, the shallows, wet
// sand and swash foam from the ground shader; the cliffs, stacks, arches, boulders and trees are
// the zone's own kit (assets/env/zones/coast/kit.glb, built by tools/blender/zonekit/coast/).
// Contract: js/zones/index.js.
//
// Sea level: the road's height over the sea is F(z), one function for every coast zone,
// periodic in the floating origin's 3840 m so the ground shader computes it too (from vHsZ).
// The sea's surface therefore follows the road's own gentle rise and fall.
import { ZONE_TEX } from './index.js';

const U = [0, 4, 9, 16, 26, 40, 60, 90, 135, 200, 300, 450, 700, 1050, 1690];
const smooth = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
const lerp = (a, b, t) => a + (b - a) * t;
const TAU = Math.PI * 2;
const K1 = TAU / 3840;
const DS = 1.6;               // the water sheet's depth under the sea's surface (the ground paints the shallows between)

// the road's height over the sea (metres): 6 .. 30
export function seaF(z) { return 6 + 9 * (1 - Math.cos(K1 * z)) + 3 * (1 - Math.cos(3 * K1 * z + 1.3)); }

// section kinds
const SHELF = 0, LOW = 1, HEAD = 2, COVE = 3;
const BLEND = 120;            // metres either side of a section boundary the shapes blend over
const EDGE_IN = 340;          // the sea gives way to land over this at the zone's ends

// Sea side: the top (a knoll kn on a headland), the drop from ue over wd to the beach's top bh
// over the sea, the beach bw wide, rocky (rock 1) or grassy. Land side: a bluff h high from
// the toe u (rising over ww), the rim's rise rr, hummocks hum, far hills far.
function seaOf(kind, rnd) {
  const s = { ue: 8, wd: 8, bh: 1, bw: 4, kn: 0, rock: 1 };
  if (kind === SHELF) { s.ue = 4.5 + rnd() * 4; s.wd = 4 + rnd() * 4; s.bh = 0.5 + rnd() * 0.8; s.bw = 2 + rnd() * 5; }
  else if (kind === LOW) { s.ue = 4.5 + rnd() * 4; s.wd = 9 + rnd() * 12; s.bh = 1.3 + rnd() * 0.8; s.bw = 10 + rnd() * 16; s.rock = 0.25 + rnd() * 0.3; }
  else if (kind === COVE) { s.ue = 7 + rnd() * 6; s.wd = 14 + rnd() * 20; s.bh = 1.6; s.bw = 45 + rnd() * 70; s.rock = 0.45; }
  else { s.kn = 6 + rnd() * 10; s.ue = 40 + rnd() * 40; s.wd = 7 + rnd() * 6; s.bh = 0.6; s.bw = 2 + rnd() * 3; }
  return s;
}
function landOf(kind, rnd) {
  const s = { h: 0, u: 8, ww: 8, rr: 4, hum: 1, far: 60, rock: 1 };
  if (kind === SHELF) { s.h = 16 + rnd() * 26; s.u = 7 + rnd() * 6; s.ww = 5 + rnd() * 4; s.rr = 3 + rnd() * 8; s.hum = 0.6; s.far = 60 + rnd() * 90; }
  else if (kind === LOW) { s.h = 2 + rnd() * 5; s.u = 8 + rnd() * 8; s.ww = 14 + rnd() * 16; s.rr = 3 + rnd() * 6; s.hum = 1.2; s.far = 40 + rnd() * 80; s.rock = 0.2; }
  else if (kind === COVE) { s.h = 8 + rnd() * 14; s.u = 8 + rnd() * 8; s.ww = 8 + rnd() * 10; s.rr = 4; s.far = 60 + rnd() * 80; s.rock = 0.6; }
  else { s.h = 20 + rnd() * 22; s.u = 6.5 + rnd() * 4; s.ww = 5; s.rr = 6; s.hum = 0.5; s.far = 70 + rnd() * 80; }
  return s;
}

// Lay out the zone's sections (zone.data.S), each with its sea and land sides' shapes.
function make(zone, rnd) {
  const D = zone.data;
  D.sea = rnd() < 0.8 ? -1 : 1;
  const S = [];
  let z = zone.start, last = -1;
  while (z < zone.end) {
    const len = 260 + rnd() * 300, f = seaF(z + len / 2);
    const W = f > 16 ? [4, 0.6, 2, 2] : f < 11 ? [1, 4, 0.6, 3] : [2, 2, 1.5, 2.5];
    const tot = W[0] + W[1] + W[2] + W[3];
    let kind;
    do {
      let t = rnd() * tot, k = 0;
      while (k < 3 && t > W[k]) { t -= W[k]; k++; }
      kind = k;
    } while (kind === last);
    last = kind;
    S.push({ z0: z, z1: Math.min(zone.end, z + len), kind, sea: seaOf(kind, rnd), land: landOf(kind, rnd), pine: rnd() < 0.6 });
    z += len;
  }
  D.S = S;
  D.m = [rnd() * 1000, rnd() * 1000, rnd() * 1000];
}

// The blended shape of one side at z (a shared scratch object per side: copy what must be kept).
const SK = ['ue', 'wd', 'bh', 'bw', 'kn', 'rock'], LK = ['h', 'u', 'ww', 'rr', 'hum', 'far', 'rock'];
const _PS = { kind: 0, wt: 1, pine: false }, _PL = { kind: 0, wt: 1, pine: false };
const DEF_SEA = seaOf(LOW, () => 0.5), DEF_LAND = landOf(LOW, () => 0.5);
function shape(zone, seaSide, z) {
  const D = zone.data, S = D && D.S, P = seaSide ? _PS : _PL, keys = seaSide ? SK : LK;
  if (!S || !S.length) { Object.assign(P, seaSide ? DEF_SEA : DEF_LAND); P.kind = LOW; P.wt = 1; return P; }
  let i = 0;
  while (i < S.length - 1 && z >= S[i].z1) i++;
  const s = S[i], a = seaSide ? s.sea : s.land;
  let b = null, w = 0;
  if (z - s.z0 < BLEND && i > 0) { b = seaSide ? S[i - 1].sea : S[i - 1].land; w = 0.5 - 0.5 * smooth((z - s.z0) / BLEND); }
  else if (s.z1 - z < BLEND && i < S.length - 1) { b = seaSide ? S[i + 1].sea : S[i + 1].land; w = 0.5 - 0.5 * smooth((s.z1 - z) / BLEND); }
  for (const k of keys) P[k] = b ? lerp(a[k], b[k], w) : a[k];
  P.kind = s.kind; P.pine = s.pine;
  if (b && w > 0.5) P.kind = (z - s.z0 < BLEND ? S[i - 1] : S[i + 1]).kind;
  P.wt = smooth((z - zone.start) / EDGE_IN) * smooth((zone.end - z) / EDGE_IN);
  return P;
}

// slow rolling hills for the far land, flat-ish tops
function hills(zone, side, z) {
  const m = zone.data && zone.data.m ? zone.data.m : [0, 0, 0], o = side < 0 ? m[0] : m[1];
  const v = 0.5 + 0.3 * Math.sin(z * 0.0019 + o) + 0.2 * Math.sin(z * 0.0051 + o * 1.7);
  return 0.3 + 0.7 * smooth((v - 0.3) / 0.4);
}

// Height of the sea side's ground over the road at u (S: the sea's surface, -F).
function seaH(P, u, Sv, hum) {
  let top = P.kn * smooth((u - 6) / 7) + hum;
  const drop = smooth((u - P.ue) / P.wd), ub = P.ue + P.wd + P.bw;
  let h = lerp(top, Sv + P.bh, drop);
  h -= (P.bh + 0.6) * smooth((u - P.ue - P.wd) / Math.max(1, P.bw));
  h -= 3 * smooth((u - ub) / 25) + 22 * smooth((u - ub - 25) / 260);
  return h;
}

function profile(side, z, H, zone) {
  const D = zone.data, seaSide = !!D && side === (D.sea || -1);
  const Sv = -seaF(z), ph = side * 1.7 + (D && D.m ? D.m[2] : 0);
  if (seaSide) {
    const P = shape(zone, true, z), wt = P.wt, hl = hills(zone, side, z);
    for (let i = 2; i < H.length; i++) {
      const u = U[i];
      const hum = 0.5 * smooth((u - 6) / 10) * (0.6 * Math.sin(z * 0.023 + u * 0.09 + ph) + 0.4 * Math.sin(z * 0.0071 - u * 0.04 + ph * 2.3));
      let h = seaH(P, u, Sv, hum);
      if (wt < 1) {
        // the zone's ends: the shore swings out to a headland of grassy land
        const land = 1.5 + hum * 2 + 22 * hl * smooth((u - 40) / 300) * (1 - 0.5 * smooth((u - 500) / 900));
        h = lerp(land, h, wt);
      }
      H[i] = h;
    }
  } else {
    const P = shape(zone, false, z), wt = P.wt, hl = hills(zone, side, z);
    const hf = lerp(0.2, 1, wt);
    for (let i = 2; i < H.length; i++) {
      const u = U[i];
      let h = P.h * hf * smooth((u - P.u - 2) / P.ww);
      h += P.rr * smooth((u - P.u - P.ww - 2) / 140);
      h += P.far * hl * smooth((u - 300) / 800);
      h += P.hum * smooth((u - 6) / 12) * (0.6 * Math.sin(z * 0.021 + u * 0.07 + ph) + 0.4 * Math.sin(z * 0.0063 - u * 0.031 + ph * 2.3));
      // rolling ground on the tops, swells tens of metres across
      h += smooth((u - P.u - P.ww - 10) / 40) * (2.5 * Math.sin(z * 0.013 + u * 0.035 + ph * 3.1) + 1.5 * Math.sin(z * 0.031 - u * 0.05 + ph));
      H[i] = h;
    }
  }
  H[1] = 0;
}

// Is any of the sea side's ground under the water sheet at z (the sea shows there)?
const _HS = new Float64Array(U.length);
function seaShows(zone, z) {
  const side = zone.data.sea || -1;
  profile(side, z, _HS, zone);
  const y = -seaF(z) - DS;
  for (let i = 2; i < U.length; i++) if (_HS[i] < y) return true;
  return false;
}

// ---------------------------------------------------------------- scenery

let _L = null;
// photo layers (ZONE_TEX indices, + 1 for the kit's extra), looked up once
function layers() {
  if (_L) return _L;
  const f = (n) => ZONE_TEX.indexOf(n) + 1;
  _L = { cliff: f('coast_cliff'), rock: f('coast_rock'), sand: f('coast_sand') };
  return _L;
}

const STRIP = 8;              // metres of sea per water quad (the batch holds 16 a chunk)
const SPACING = 24;           // metres between cliff segments (each 32 m long: they overlap)
const CLIFFS = ['cliff_a', 'cliff_b', 'cliff_c'];
const STACKS = ['stack_a', 'stack_b', 'stack_c', 'arch_a'];
const STACK_R = [11, 17, 15, 26];        // their reach from the middle, metres
const SURF = ['surf_a', 'surf_b', 'surf_c'];
const u01 = (h) => (h >>> 8) / 16777216;

// The shore: the first u past the top where the sea side's ground falls under the sea's surface
// (-1 if it never does at z).
function shoreU(zone, z) {
  const side = zone.data.sea || -1;
  profile(side, z, _HS, zone);
  const y = -seaF(z);
  for (let i = 2; i < U.length - 1; i++) {
    if (_HS[i] >= y && _HS[i + 1] < y) return U[i] + (U[i + 1] - U[i]) * (_HS[i] - y) / (_HS[i] - _HS[i + 1]);
  }
  return -1;
}

function build(api, z0, z1) {
  const zone = api.zone, D = zone.data, seaS = D.sea || -1, Lr = layers(), lq = api.quality === 'low';
  const dens = api.density, rnd = api.rnd, rr = api.rr;
  const cliffX = [Lr.cliff, 0.4, 6, 1], rockX = [Lr.rock, 0.18, 4, 1], bouldX = [Lr.rock, 0.3, 3, 1], isleX = [Lr.rock, 0.0, 24, 1];
  const seaY = (z) => api.height(z) - seaF(z);
  // 1. the sea: strips of water, each at the sea's surface less DS, out to the horizon
  {
    const e = seaS < 0 ? api.EDGE : api.EDGE_L;
    let prev = seaShows(zone, z0);
    for (let za = z0; za < z1 - 0.01; za += STRIP) {
      const zb = Math.min(z1, za + STRIP), next = seaShows(zone, zb);
      if (prev || next) {
        const zm = (za + zb) / 2, y = seaY(zm) - DS;
        const xa = api.x(seaS, e + 6, zm), xb = api.x(seaS, e + 3900, zm);
        api.water(y, Math.min(xa, xb), Math.max(xa, xb), za - STRIP * 0.5, zb + STRIP * 0.5);
      }
      prev = next;
    }
  }
  for (const side of [-1, 1]) {
    const e = side < 0 ? api.EDGE : api.EDGE_L, sk = side < 0 ? 0 : 1, isSea = side === seaS;
    const ok = (x, z, r) => side > 0 || api.clear(x, z, r);
    const gy = (lat, z) => api.groundY(side, lat, z);
    const toRoad = side < 0 ? Math.PI : 0, inland = isSea ? (side < 0 ? 0 : Math.PI) : (side < 0 ? Math.PI : 0);
    if (isSea) {
      // 2. sea cliffs down the drop where it is rocky, on a grid of the road (chunks agree)
      for (let k = Math.ceil((z0 - sk * 12) / SPACING); k * SPACING + sk * 12 < z1; k++) {
        const z = k * SPACING + sk * 12, P = shape(zone, true, z), hs = api.hash(k, side * 31 + 7);
        if (P.rock < 0.6 || P.wt < 0.5) continue;
        const top = P.kn, drop = seaF(z) + top;
        if (drop < 7) continue;
        // the face at the drop's foot, in front of the terrain's slope: its top is the cliff's edge
        const lat = e + P.ue + P.wd + 0.5 + 1.5 * u01(hs), x = api.x(side, lat, z);
        if (!ok(x, z, 22)) continue;
        // (its top just under the ground there, and squeezed in depth so the cap stays under the verge)
        const y0 = seaY(z) - 1.2, sy = (api.height(z) + top - 0.45 - y0) / 30;
        api.place(CLIFFS[hs % 3], x, y0, z, api.heading(z) + (toRoad + Math.PI) + (u01(hs * 3 + 5) - 0.5) * 0.1, [0.42, sy, 0.95 + 0.12 * u01(hs * 11)], null, cliffX);
      }
      // 3. the shore: sea-worn boulders where the ground meets the water, drift logs on the sand
      const nS = Math.round((lq ? 5 : 14) * dens);
      let cz = 0, cl = 0;
      for (let i = 0; i < nS; i++) {
        // clusters of three to five round a centre near the waterline
        if (i % 4 === 0) { cz = rr(z0, z1); cl = rr(-4, 10); }
        const z = cz + rr(-9, 9), P = shape(zone, true, z), su = shoreU(zone, z);
        if (su < 0) continue;
        const sandy = P.rock < 0.5;
        if (sandy && rnd() < 0.5) continue;
        const lat = e + su + cl * (sandy ? 0.6 : 1.4) + rr(-4, 4), x = api.x(side, lat, z);
        const y = gy(lat, z), hs = y - seaY(z);
        if (hs > 0.6 || hs < -DS - 0.4 || !ok(x, z, 3)) continue;
        const s = rr(0.5, 1.6) * (sandy ? 0.7 : 1);
        api.place(SURF[Math.floor(rnd() * (lq ? 2 : 3))], x, Math.max(y, seaY(z) - DS) - 0.15 * s, z, rnd() * TAU, s, null, rockX);
      }
      if (!lq && rnd() < 0.5) {
        const z = rr(z0, z1), su = shoreU(zone, z);
        if (su > 0) {
          const lat = e + su - rr(2, 10), y = gy(lat, z), hs = y - seaY(z), x = api.x(side, lat, z);
          if (hs > 0.3 && hs < 2.2 && ok(x, z, 4)) api.place('log_a', x, y - 0.1, z, rnd() * TAU, rr(0.8, 1.2));
        }
      }
      // 4. stacks and an arch offshore (one every chunk or two, on a grid of the road)
      {
        const kc = Math.floor(z0 / 120), hs = api.hash(kc, 1777);
        const zc = z0 + 120 * u01(hs * 3 + 1), P = shape(zone, true, zc), su = shoreU(zone, zc);
        const pr = P.kind === COVE ? 0.75 : P.kind === LOW ? 0.3 : 0.55;
        if (su > 0 && u01(hs) < pr * P.wt) {
          const pc = u01(hs * 7) < 0.15 ? 3 : (hs >>> 3) % 3, s = 0.7 + 0.6 * u01(hs * 5 + 2);
          const lat = e + su + 25 + STACK_R[pc] * s + 260 * Math.pow(u01(hs * 11 + 3), 1.5), x = api.x(side, lat, zc);
          const yb = Math.min(gy(lat, zc), gy(lat - STACK_R[pc] * s * 0.7, zc));
          const sheet = seaY(zc) - DS;
          if (yb < sheet - 2 && ok(x, zc, STACK_R[pc] * s)) {
            api.place(STACKS[pc], x, sheet - 8 * s, zc, u01(hs * 13) * TAU, [s, s * (0.85 + 0.35 * u01(hs * 17)), s], null, rockX);
            // a smaller companion and some rocks about its foot
            const nb = lq ? 1 : 4;
            for (let b = 0; b < nb; b++) {
              const h2 = api.hash(hs, b + 9), bl = lat + (u01(h2) - 0.5) * 60, bz = zc + (u01(h2 * 3) - 0.5) * 60;
              if (gy(bl, bz) > sheet - 1.5) continue;
              if (b === 0) { const s2 = 0.35 + 0.3 * u01(h2 * 5); api.place('stack_c', api.x(side, bl, bz), sheet - 8 * s2, bz, u01(h2 * 7) * TAU, s2, null, rockX); }
              else { const s2 = 1 + 1.5 * u01(h2 * 5); api.place(SURF[b % 3], api.x(side, bl, bz), sheet - 0.35 * s2, bz, u01(h2 * 7) * TAU, s2, null, rockX); }
            }
          }
        }
      }
      // 5. islands and headlands far out (every few chunks)
      {
        const kc = Math.floor(z0 / 120), hs = api.hash(kc, 2903);
        if (u01(hs) < 0.14) {
          const pc = u01(hs * 3) < 0.4 ? 'isle_a' : 'isle_b', s = 0.45 + 0.45 * u01(hs * 5);
          const zc = z0 + 120 * u01(hs * 7), lat = e + 500 + 700 * u01(hs * 11), x = api.x(side, lat, zc);
          if (gy(Math.min(lat, e + 1600), zc) < seaY(zc) - 6) api.place(pc, x, seaY(zc) - DS - 5 * s, zc, u01(hs * 13) * TAU, [s, s * (0.8 + 0.4 * u01(hs * 17)), s], null, isleX);
        }
      }
    } else {
      // 2. the bluff: cliff segments along its face, facing the road
      for (let k = Math.ceil((z0 - sk * 12) / SPACING); k * SPACING + sk * 12 < z1; k++) {
        const z = k * SPACING + sk * 12, P = shape(zone, false, z), hs = api.hash(k, side * 31 + 7);
        const h = P.h * lerp(0.2, 1, P.wt);
        if (h < 6 || P.rock < 0.5) continue;
        const lat = e + P.u - 1.6 + 1.2 * u01(hs), x = api.x(side, lat, z);
        if (!ok(x, z, 22)) continue;
        const sy = (h + 3) / 30 * (0.97 + 0.08 * u01(hs * 7 + 1));
        api.place(CLIFFS[hs % 3], x, api.height(z) - 0.6, z, api.heading(z) + toRoad + (u01(hs * 3 + 5) - 0.5) * 0.08, [0.8, sy, 0.95 + 0.12 * u01(hs * 11)], null, cliffX);
        // rocks at its foot
        if (!lq) {
          const h2 = api.hash(hs, 3), bz = z + (u01(h2) - 0.5) * SPACING, bl = e + P.u - 3 - 2.5 * u01(h2 * 5 + 1), s = 0.5 + 1.6 * u01(h2 * 9 + 2);
          if (bl - s * 1.4 > e + 1.5) api.place(u01(h2 * 13) < 0.5 ? 'boulder_a' : 'boulder_b', api.x(side, bl, bz), gy(bl, bz) - 0.25 * s, bz, u01(h2 * 17) * TAU, s, null, bouldX);
        }
      }
    }
    // 6. plants: grass tussocks and heath near the road, heath and shrubs on the slopes and tops,
    // wind-shorn cypresses and umbrella pines on the land above the sea and on the bluff tops
    const n = Math.round((isSea ? 26 : 34) * dens) + (lq ? 0 : 10);
    const P0 = shape(zone, isSea, (z0 + z1) / 2);
    const reach = isSea ? Math.max(6, P0.ue + (P0.kn > 0 ? 0 : 2)) : 200;
    for (let i = 0; i < n; i++) {
      const z = rr(z0, z1), near = i < n * 0.5;
      const lat = e + 2.5 + (near ? Math.pow(rnd(), 1.4) * Math.min(40, reach) : rnd() * reach);
      const y = gy(lat, z), hs = y - seaY(z);
      if (hs < 2.2 && !(isSea && hs > 0.8 && hs < 2.2 && rnd() < 0.4)) continue;      // dune grass the odd time on the sand
      const x = api.x(side, lat, z);
      if (!ok(x, z, 3)) continue;
      const r = rnd();
      if (near && r < 0.45) {
        if (lat - 0.8 < e + 1.5) continue;
        api.place('tuft_a', x, y - 0.05, z, rnd() * TAU, rr(0.8, 1.5));
      } else if (r < 0.62) {
        const s = rr(0.7, 1.5);
        if (lat - 1.6 * s < e + 1.5) continue;
        api.place(rnd() < 0.6 ? 'heath_a' : 'heath_b', x, y - 0.08, z, rnd() * TAU, [s * rr(0.9, 1.3), s * rr(0.8, 1.1), s]);
      } else if (r < 0.8) {
        const h = rr(0.9, 2.2);
        if (lat - h < e + 1.5) continue;
        api.tree(x, y - 0.1, z, h, [3, 8, 10, 11][Math.floor(rnd() * 4)], rr(0.6, 0.85));
      } else if (r < 0.93 && (P0.pine || isSea)) {
        const s = rr(0.8, 1.25);
        if (lat - 3 * s < e + 1.5) continue;
        const pc = rnd() < 0.7 ? (rnd() < 0.5 ? 'cypress_a' : 'cypress_b') : 'pine_a';
        api.place(pc, x, y - 0.3, z, api.heading(z) + (pc === 'pine_a' ? rnd() * TAU : inland + rr(-0.5, 0.5)), [s, s * rr(0.85, 1.15), s]);
      } else if (!isSea && !lq) {
        if (lat < e + 30) continue;
        api.tree(x, y - 0.2, z, rr(8, 14), 2, rr(0.7, 0.9));
      }
    }
  }
}

export default {
  id: 'coast', name: 'Coast', style: 1.2, ground: 0x5d6a45, map: 'rgba(22,58,66,0.76)',
  lamps: false, skyline: 0, haze: 0.4,
  kit: true, kitLod: 140,
  kitLods: { tuft_a: 50, heath_a: 80, heath_b: 80, boulder_a: 90, boulder_b: 90, surf_a: 110, surf_b: 110, surf_c: 110, log_a: 70, cliff_a: 240, cliff_b: 240, cliff_c: 240, stack_a: 320, stack_b: 320, stack_c: 260, arch_a: 320 },
  textures: ['coast_cliff', 'coast_rock', 'coast_sand'],
  make, profile, build,
  groundGLSL: `
    float slope = 1.0 - n.y;
    // the sea: the road's height over it (seaF in coast.js), so hs is this point's height over the sea
    float sF = 6.0 + 9.0 * (1.0 - cos(gp.y * 0.0016362461737)) + 3.0 * (1.0 - cos(gp.y * 0.0049087385212 + 1.3));
    float hs = hRel + sF;
    // noise at periods that divide the floating origin's 3840 m (vHsZ stays seamless)
    vec4 n1 = texture2D(uNoise, gp * 0.0078125 + 0.19);
    vec4 n2 = texture2D(uNoise, gp * 0.03125);
    vec4 n3 = texture2D(uNoise, gp * 0.15625 + 0.37);
    vec4 n4 = texture2D(uNoise, gp * 0.625 + 0.71);
    float fp = max(gf.x, gf.y);
    // turf: green coastal grass, golden dry patches, darker in hollows
    vec3 grG = vec3(0.065, 0.11, 0.03), grD = vec3(0.16, 0.15, 0.07);
    float dry = smoothstep(0.5, 0.8, n1.r * 0.6 + n2.g * 0.5);
    vec3 fl = mix(grG, grD, dry * 0.8) * (0.8 + 0.35 * n3.a);
    // scrub: dark clumps
    float scA = smoothstep(0.6, 0.7, n3.r * 0.62 + n4.g * 0.42);
    float sc = mix(scA, 0.2, smoothstep(0.06, 0.5, fp)) * (1.0 - smoothstep(0.25, 0.4, slope));
    fl = mix(fl, vec3(0.03, 0.045, 0.02) * (0.8 + 0.4 * n4.b), sc * 0.8);
    // the verge: packed gravel the first metres past the barrier
    // (lat is unsigned: under 36 m it can only be our side; past that the far side's verge, or
    // our side's ground well out, which is seldom at road level)
    float vg = lat - (side < 0.0 ? 11.45 : 37.35);
    float verge = (1.0 - smoothstep(2.5, 5.0, vg + 1.5 * (n3.b - 0.5))) * (1.0 - smoothstep(0.8, 2.0, abs(hRel)));
    fl = mix(fl, vec3(0.2, 0.18, 0.14) * (0.85 + 0.3 * n4.r), verge * 0.75);
    // beach: pale sand on the low flat ground near the sea, wet and darker by the water
    float flt = 1.0 - smoothstep(0.1, 0.24, slope);
    float beach = (1.0 - smoothstep(1.8, 3.2, hs + 0.9 * (n2.b - 0.5))) * flt;
    vec3 sand = vec3(0.5, 0.42, 0.29) * (0.88 + 0.2 * n3.g) * (0.92 + 0.12 * n1.b);
    float wet = 1.0 - smoothstep(0.15, 0.9, hs + 0.25 * (n3.r - 0.5));
    sand = mix(sand, sand * vec3(0.48, 0.5, 0.52), wet);
    fl = mix(fl, sand, beach);
    // steep ground: weathered sandstone, buff and grey in bands, darker toward the sea
    float wy = vHsW.y + 3.0 * (n2.g - 0.5);
    float bh = hsHash(vec2(floor(wy / 4.0), 5.3));
    vec3 rc = bh < 0.3 ? vec3(0.26, 0.2, 0.12) : bh < 0.6 ? vec3(0.3, 0.24, 0.15) : bh < 0.85 ? vec3(0.2, 0.19, 0.16) : vec3(0.34, 0.29, 0.2);
    rc *= 0.85 + 0.3 * n3.a;
    rc = mix(rc, vec3(0.12, 0.11, 0.1), 0.7 * (1.0 - smoothstep(0.5, 4.0, hs)));
    float rk = smoothstep(0.2, 0.36, slope + 0.12 * (n3.r - 0.5));
    lotC = mix(fl, rc, rk);
    gr = mix(0.95, 0.4, wet * beach);
    // the shallows: between the sheet and the surface the ground is drawn as water, light
    // over sand, deepening into the sheet's own colour (world.js: m.water)
    float dep = -hs;
    float shw = smoothstep(-0.05, 0.05, dep);
    vec3 deepC = vec3(0.008, 0.022, 0.03) + uHzAway * vec3(0.05, 0.07, 0.08);
    vec3 shC = mix(vec3(0.09, 0.24, 0.2), vec3(0.025, 0.1, 0.1), smoothstep(0.1, 0.9, dep));
    shC = mix(shC, deepC, smoothstep(0.7, ${DS.toFixed(2)} - 0.05, dep));
    lotC = mix(lotC, shC, shw);
    gr = mix(gr, 0.08, shw);
    // surf: the swash line running up and back, and lines of foam rolling in over the shallows
    float swash = 0.22 * sin(uTime * 0.7 + gp.x * 0.043 + gp.y * 0.027) + 0.1 * sin(uTime * 1.3 + gp.y * 0.11 + n2.r * 3.0);
    float lace = smoothstep(0.35, 0.75, n4.a * 0.7 + n3.b * 0.5);
    float fe = (1.0 - smoothstep(0.03, 0.16 + 0.12 * n3.g, abs(hs - swash))) * (0.55 + 0.45 * lace);
    float roll = fract(dep * 1.6 - uTime * 0.18 + n2.a * 0.6);
    float crest = smoothstep(0.82, 0.97, roll) * smoothstep(0.0, 0.2, dep) * (1.0 - smoothstep(0.8, 1.35, dep)) * lace;
    float foam = clamp(max(fe * step(-0.1, swash - hs + 0.15), crest), 0.0, 1.0) * (1.0 - smoothstep(0.1, 0.4, fp));
    lotC = mix(lotC, vec3(0.75, 0.78, 0.78), foam * 0.9);
    gr = mix(gr, 0.5, foam);
    gFarC = lotC;
#ifdef HS_ZT
    gA = shw > 0.5 || foam > 0.5 ? 0.0 : (rk > 0.6 ? 0.0 : beach > 0.5 ? 6.0 : 5.0);
    gL = beach > 0.5 ? ZT_COAST_SAND : 6.0; gT = beach > 0.5 ? 4.0 : 3.0; gH = 0.2;
    gM = beach > 0.5 ? vec3(0.2751, 0.2386, 0.2055) : KM_GRASS;
    gW = beach > 0.5 ? 1.0 : 0.8 * (1.0 - smoothstep(60.0, 220.0, dist));
#endif
#if HS_Q > 0
#ifdef HS_ZT
    if (rk > 0.02 && uKitZ > 0.5 && dist < 900.0) {
      bool ax = abs(n.x) > abs(n.z);
      vec2 ru = ax ? vec2(gp.y, vHsW.y) : vec2(gp.x, vHsW.y);
      vec2 rdx = ax ? wdx.zy : wdx.xy, rdy = ax ? wdy.zy : wdy.xy;
      vec3 c_, o_; vec2 n_;
      hsKitS(6.0, vec3(ru / 6.0, ZT_COAST_CLIFF), rdx / 6.0, rdy / 6.0, c_, o_, n_);
      float pw = rk * (1.0 - shw);
      lotC *= mix(vec3(1.0), hsKitDet(c_, vec3(0.2056, 0.146, 0.1074), 1.1, 0.3) * (0.75 + 0.25 * o_.r), pw);
      gr = mix(gr, o_.g, 0.6 * pw);
      hsCN = (ax ? n_.x * vec3(0.0, 0.0, sign(n.x)) : n_.x * vec3(-sign(n.z), 0.0, 0.0)) + n_.y * vec3(0.0, 1.0, 0.0);
      hsCN *= pw * 1.2;
    }
#endif
    // ripples on the shallows
    if (shw > 0.01) hsCN += vec3(n4.r - 0.5, 0.0, n4.g - 0.5) * 0.25 * shw * (1.0 - foam);
#endif
`,
};
