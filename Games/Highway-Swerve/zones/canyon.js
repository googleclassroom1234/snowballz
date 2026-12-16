// Canyon zone (2026-12-05): a red sandstone desert canyon. The road runs through sections dealt
// per zone (make): open desert floor with buttes and mesas on the horizon, a shallow cut where
// the road runs a little below the desert, a sheer wall on one side, the narrows (walls both
// sides) and a benched canyon (a low cliff, a bench, a second taller cliff). The terrain comes
// from the profile; the walls, fins, pillars, buttes, boulders and plants are the zone's own
// kit (assets/env/zones/canyon/kit.glb, built by tools/blender/zonekit/canyon/), the scrub and
// the odd pine on the rims from the highway's tree kit.
// Contract: js/zones/index.js.
import { ZONE_TEX } from './index.js';

const U = [0, 4, 9, 16, 26, 40, 60, 90, 135, 200, 300, 450, 700, 1050, 1690];
const smooth = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
const lerp = (a, b, t) => a + (b - a) * t;
const TAU = Math.PI * 2;

// section kinds
const OPEN = 0, CUT = 1, WALL = 2, NARROWS = 3, BENCH = 4;
const BLEND = 110;            // metres either side of a section boundary the shapes blend over
const EDGE_IN = 160;          // the walls ramp up over this at the zone's ends

// Per side shape: near wall h over the toe u (rising over ww), the rim's further rise rr,
// a second tier h2 at u2 (over w2), hummocks hum, the far ridge's height far.
function sideOf(kind, rnd, open) {
  const s = { h: 0, u: 8, ww: 8, rr: 3, h2: 0, u2: 120, w2: 14, hum: 1, far: 0 };
  const k = open ? (rnd() < 0.5 ? OPEN : CUT) : kind;
  if (k === OPEN) { s.h = rnd() * 1.2; s.u = 7; s.ww = 20; s.rr = 2 + rnd() * 5; s.hum = 1.4; s.far = 40 + rnd() * 70; }
  else if (k === CUT) { s.h = 5 + rnd() * 7; s.u = 5.5; s.ww = 4 + rnd() * 3; s.rr = 2 + rnd() * 4; s.hum = 0.8; s.far = 40 + rnd() * 60; }
  else if (k === WALL || k === NARROWS) {
    s.h = (k === NARROWS ? 42 : 30) + rnd() * 38; s.u = 7 + rnd() * 5; s.ww = 8; s.rr = 8 + rnd() * 22; s.hum = 0.5; s.far = 60 + rnd() * 70;
    if (rnd() < 0.4) { s.h2 = 20 + rnd() * 30; s.u2 = 120 + rnd() * 90; s.w2 = 14; }
  } else if (k === BENCH) {
    s.h = 9 + rnd() * 9; s.u = 7 + rnd() * 3; s.ww = 6; s.rr = 2; s.h2 = 26 + rnd() * 26; s.u2 = 50 + rnd() * 50; s.w2 = 10 + rnd() * 8; s.hum = 0.4; s.far = 70 + rnd() * 60;
  }
  s.kind = k;
  return s;
}

// Lay out the zone's sections (zone.data.S), each with its two sides' shapes.
function make(zone, rnd) {
  const S = [];
  let z = zone.start, last = -1;
  const W = [3, 2, 3, 2, 2];               // open, cut, wall, narrows, bench
  while (z < zone.end) {
    const len = 260 + rnd() * 420;
    let kind;
    do {
      let t = rnd() * 12, k = 0;
      while (t > W[k]) { t -= W[k]; k++; }
      kind = k;
    } while (kind === last);
    if (!S.length && rnd() < 0.6) kind = rnd() < 0.5 ? OPEN : CUT;
    last = kind;
    const wallSide = rnd() < 0.5 ? -1 : 1;
    const R = sideOf(kind, rnd, kind === WALL && wallSide !== -1);
    const L = sideOf(kind, rnd, kind === WALL && wallSide !== 1);
    S.push({ z0: z, z1: Math.min(zone.end, z + len), kind, R, L, pine: rnd() < 0.35 });
    z += len;
  }
  zone.data.S = S;
  zone.data.m = [rnd() * 1000, rnd() * 1000, rnd() * 1000, rnd() * 1000];
}

// The blended shape of one side at z (a shared scratch object: copy what must be kept).
const KEYS = ['h', 'u', 'ww', 'rr', 'h2', 'u2', 'w2', 'hum', 'far'];
const _P = { h: 0, u: 0, ww: 0, rr: 0, h2: 0, u2: 0, w2: 0, hum: 0, far: 0, kind: 0, pine: false, wt: 1 };
function shape(zone, side, z) {
  const D = zone.data, S = D && D.S;
  const P = _P;
  if (!S || !S.length) { for (const k of KEYS) P[k] = 0; P.u = 8; P.ww = 8; P.u2 = 120; P.w2 = 14; P.kind = OPEN; return P; }
  let i = 0;
  while (i < S.length - 1 && z >= S[i].z1) i++;
  const s = S[i], a = side < 0 ? s.R : s.L;
  let b = null, w = 0;
  if (z - s.z0 < BLEND && i > 0) { b = side < 0 ? S[i - 1].R : S[i - 1].L; w = 0.5 - 0.5 * smooth((z - s.z0) / BLEND); }
  else if (s.z1 - z < BLEND && i < S.length - 1) { b = side < 0 ? S[i + 1].R : S[i + 1].L; w = 0.5 - 0.5 * smooth((s.z1 - z) / BLEND); }
  for (const k of KEYS) P[k] = b ? lerp(a[k], b[k], w) : a[k];
  P.kind = w > 0.5 && b ? b.kind : a.kind; P.pine = s.pine;
  // the walls come down toward the zone's ends (the world blends the last 90 m to the neighbour)
  const wt = smooth((z - zone.start) / EDGE_IN) * smooth((zone.end - z) / EDGE_IN);
  P.h *= lerp(0.15, 1, wt); P.h2 *= wt; P.rr *= wt; P.wt = wt;
  return P;
}

// A slow plateau-like noise along z for the far ridge: flat tops, steep ends (mesas).
function mesa(zone, side, z) {
  const m = zone.data && zone.data.m ? zone.data.m : [0, 0, 0, 0], o = side < 0 ? m[0] : m[1];
  const v = 0.5 + 0.3 * Math.sin(z * 0.0021 + o) + 0.2 * Math.sin(z * 0.0057 + o * 1.7);
  return 0.25 + 0.75 * smooth((v - 0.42) / 0.16);
}

function profile(side, z, H, zone) {
  const P = shape(zone, side, z), mz = mesa(zone, side, z);
  const ph = side * 1.7 + (zone.data && zone.data.m ? zone.data.m[2] : 0);
  for (let i = 2; i < H.length; i++) {
    const u = U[i];
    let h = P.h * smooth((u - P.u - 2) / P.ww);
    h += P.rr * smooth((u - P.u - P.ww - 2) / 180);
    h += P.h2 * smooth((u - P.u2 - 2) / P.w2);
    h += P.far * mz * smooth((u - 640) / 700);
    h += P.hum * smooth((u - 6) / 12) * (0.6 * Math.sin(z * 0.021 + u * 0.07 + ph) + 0.4 * Math.sin(z * 0.0063 - u * 0.031 + ph * 2.3));
    H[i] = h;
  }
  H[1] = 0;
}

// ---------------------------------------------------------------- scenery

let _L = null;
// photo layers (ZONE_TEX indices, + 1 for the kit's extra), looked up once
function layers() {
  if (_L) return _L;
  const f = (n) => ZONE_TEX.indexOf(n) + 1;
  _L = { rock: f('canyon_rock'), boulder: f('canyon_boulder') };
  return _L;
}

const WALLS = ['wall_a', 'wall_b', 'wall_c'];
const BOULDERS = ['boulder_a', 'boulder_b', 'boulder_c', 'boulder_d'];
const CACTI = ['cactus_a', 'cactus_b', 'cactus_c'];
const STANDS = ['fin_a', 'fin_b', 'pillar_a', 'pillar_b'];
const FAR = ['butte_a', 'mesa_a', 'mesa_b'];
const FAR_R = [82, 175, 138];          // their reach from the middle, metres (with the talus apron)
const SPACING = 24;           // metres between wall segments (each 32 m long: they overlap)
const u01 = (h) => (h >>> 8) / 16777216;

function build(api, z0, z1) {
  const zone = api.zone, Lr = layers(), lq = api.quality === 'low';
  const dens = api.density, rnd = api.rnd, rr = api.rr;
  const rockX = [Lr.rock, 0.22, 6, 3], bouldX = [Lr.boulder, 0.3, 3, 3], farX = [Lr.rock, 0.35, 24, 2];
  for (const side of [-1, 1]) {
    const e = side < 0 ? api.EDGE : api.EDGE_L, sk = side < 0 ? 0 : 1;
    const turn = side < 0 ? Math.PI : 0;
    const ok = (x, z, r) => side > 0 || api.clear(x, z, r);
    const gy = (lat, z) => api.groundY(side, lat, z);
    // 1. cliff walls: a segment every SPACING m (on a grid of the road, so chunks agree)
    for (let k = Math.ceil((z0 - sk * 12) / SPACING); k * SPACING + sk * 12 < z1; k++) {
      const z = k * SPACING + sk * 12;
      const P = shape(zone, side, z);
      const hs = api.hash(k, side * 31 + 7);
      if (P.h < 6) continue;
      const lat = e + P.u - 2.2 + 1.2 * u01(hs), x = api.x(side, lat, z);
      if (!ok(x, z, 22)) continue;
      const sy = (P.h + 3) / 40 * (0.96 + 0.1 * u01(hs * 7 + 1));
      api.place(WALLS[hs % 3], x, api.height(z) - 0.6, z, api.heading(z) + turn + (u01(hs * 3 + 5) - 0.5) * 0.08, [1, sy, 0.95 + 0.12 * u01(hs * 11)], null, rockX);
      // talus at its foot
      const nb = lq ? 0 : 1 + (hs % 2);
      for (let b = 0; b < nb; b++) {
        const h2 = api.hash(hs, b + 3), bz = z + (u01(h2) - 0.5) * SPACING, bl = e + P.u - 3.2 - 3.5 * u01(h2 * 5 + 1);
        const pc = h2 % 4, s = (0.6 + 2.6 * Math.pow(u01(h2 * 9 + 2), 2)) * (pc === 2 ? 0.6 : 1);
        if (bl - s * 1.2 < e + 1.5) continue;
        api.place(BOULDERS[pc], api.x(side, bl, bz), gy(bl, bz) - 0.2 * s, bz, u01(h2 * 13) * TAU, s, null, bouldX);
      }
      // the upper tier of a benched canyon
      if (P.h2 > 14 && P.u2 < 240) {
        const l2 = e + P.u2 - 2.2 + 1.2 * u01(hs * 37), x2 = api.x(side, l2, z);
        if (ok(x2, z, 22)) api.place(WALLS[(hs >>> 4) % 3], x2, gy(l2 - 2, z) - 0.8, z, api.heading(z) + turn + (u01(hs * 41) - 0.5) * 0.1, [1, (P.h2 + 3) / 40, 1], null, rockX);
      }
      // the odd boulder and bush on the rim
      if (!lq && u01(hs * 17) < 0.5) {
        const rl = e + P.u + P.ww + 6 + 10 * u01(hs * 19), rz = z + (u01(hs * 23) - 0.5) * 20;
        api.tree(api.x(side, rl, rz), gy(rl, rz) - 0.1, rz, 1.0 + u01(hs * 29) * 1.2, [3, 8, 10][hs % 3], 0.62 + 0.15 * u01(hs * 31));
      }
    }
    // 2. the ground between: boulders, cacti, barrels, agaves, scrub; the small things near the
    // road, the cacti, boulders and bushes further out too, some up on the rim or the bench
    // (on low: fewer things up on the rims, and fewer kinds of piece, so fewer draws)
    const nN = Math.round(22 * dens), n = nN + Math.round((lq ? 3 : 8) * dens), nk = lq ? 2 : 4;
    for (let i = 0; i < n; i++) {
      const z = rr(z0, z1), P = shape(zone, side, z), near = i < nN;
      const wall = P.h > 9, floorW = wall ? P.u - 2.5 : 260;      // how far the floor reaches
      let lat, up = false, r = rnd();
      if (near) lat = e + 2.5 + Math.pow(rnd(), 1.5) * Math.min(42, Math.max(4, floorW));
      else if (wall) { lat = e + P.u + P.ww + 4 + rr(0, 90); up = true; }
      else lat = e + 40 + rnd() * floorW;
      if (!near) r = r < 0.4 ? r * 0.85 : r < 0.75 ? 0.5 + (r - 0.4) * 0.45 : 0.9 + (r - 0.75) * 0.4;   // bushes, cacti, boulders
      const x = api.x(side, lat, z), y = gy(lat, z);
      if (!ok(x, z, 3)) continue;
      if (r < 0.34) {
        // scrub (the highway's bushes, darkened and greyed by the tint)
        const h = rr(0.7, 1.9) * (up ? 0.8 : 1);
        if (lat - h * 0.9 < e + 1.5) continue;
        api.tree(x, y - 0.1, z, h, [3, 8, 10][Math.floor(rnd() * 3)], rr(0.55, 0.8));
      } else if (r < 0.5) {
        const s = rr(0.7, 1.15);
        if (lat - 0.8 * s < e + 1.5) continue;
        api.place(lq || rnd() < 0.55 ? 'scrub_a' : 'scrub_b', x, y - 0.12, z, rnd() * TAU, [s * rr(0.9, 1.3), s, s * rr(0.9, 1.3)]);
      } else if (r < 0.66) {
        const s = rr(0.5, 1.15);
        if (lat - s < e + 1.5) continue;
        api.place(CACTI[Math.floor(rnd() * (lq ? 2 : 3))], x, y - 0.05, z, rnd() * TAU, s);
      } else if (r < 0.76) {
        if (lat - 1 < e + 1.5) continue;
        api.place('barrel', x, y - 0.05, z, rnd() * TAU, rr(0.7, 1.4));
      } else if (r < 0.86) {
        if (lat - 1.2 < e + 1.5) continue;
        api.place('agave', x, y - 0.05, z, rnd() * TAU, rr(0.7, 1.3));
      } else {
        const s = rr(0.3, 1.6);
        if (lat - s * 1.5 < e + 1.5) continue;
        api.place(BOULDERS[Math.floor(rnd() * nk)], x, y - 0.2 * s, z, rnd() * TAU, s, null, bouldX);
      }
      // pines on the benches and rims of some sections
      if (up && P.pine && rnd() < 0.5) api.tree(x + rr(-6, 6), y - 0.2, z + rr(-6, 6), rr(6, 11), 2, rr(0.7, 0.9));
    }
    // 3. fins and pillars standing on the open floor
    const ns = lq ? 1 : 2;
    for (let i = 0; i < ns; i++) {
      const z = rr(z0, z1), P = shape(zone, side, z);
      if (rnd() > (P.h > 9 ? 0.1 : 0.3)) continue;
      const lat = e + (P.h > 9 ? P.u + P.ww + rr(20, 90) : rr(35, 240)), x = api.x(side, lat, z);
      if (!ok(x, z, 16)) continue;
      const pc = STANDS[lq ? 2 * Math.floor(rnd() * 2) : Math.floor(rnd() * 4)], s = rr(0.8, 1.6);
      api.place(pc, x, gy(lat, z) - 0.5, z, rnd() * TAU, [s, s * rr(0.85, 1.25), s], null, rockX);
      for (let b = 0; b < 2; b++) {
        const bl = lat + rr(-10, 10), bz = z + rr(-12, 12), bs = rr(0.5, 2.2);
        if (bl - bs * 1.5 < e + 1.5) continue;
        api.place(BOULDERS[b], api.x(side, bl, bz), gy(bl, bz) - 0.2 * bs, bz, rnd() * TAU, bs, null, bouldX);
      }
    }
    // 4. buttes and mesas far off (one every few chunks a side, on a grid of the road)
    {
      const k = Math.floor(z0 / 120), hs = api.hash(k, side * 77 + 5);
      if (u01(hs) < 0.3) {
        const pc = hs % 3, s = 0.9 + 0.7 * u01(hs * 7 + 3);
        const lat = e + 110 + FAR_R[pc] * s + 320 * u01(hs * 5 + 2), z = z0 + 120 * u01(hs * 3 + 1), x = api.x(side, lat, z);
        // stood on the lowest ground under its middle and across its foot
        const yb = Math.min(gy(lat, z), gy(lat - FAR_R[pc] * s * 0.7, z), gy(lat + FAR_R[pc] * s * 0.7, z));
        if (ok(x, z, FAR_R[pc] * s)) api.place(FAR[pc], x, yb - 3 * s, z, u01(hs * 11) * TAU, [s, s * (0.8 + 0.5 * u01(hs * 13)), s], null, farX);
      }
    }
  }
}

export default {
  id: 'canyon', name: 'Canyon', style: 1.4, ground: 0xa0653f, map: 'rgba(104,58,32,0.76)',
  lamps: false, skyline: 0, haze: 0.6,                // clear desert air: far mesas stay solid
  kit: true, kitLod: 120,
  textures: ['canyon_rock', 'canyon_boulder', 'canyon_sand', 'canyon_wash'],
  make, profile, build,
  groundGLSL: `
    float slope = 1.0 - n.y;
    // noise at periods that divide the floating origin's 3840 m (vHsZ stays seamless)
    vec4 n2 = texture2D(uNoise, gp * 0.03125);
    vec4 n3 = texture2D(uNoise, gp * 0.15625 + 0.37);
    vec4 n4 = texture2D(uNoise, gp * 0.625 + 0.71);
    float fp = max(gf.x, gf.y);
    // desert floor: pale tan sand, broad patches of redder soil, gravel, a little grain
    vec3 sand = vec3(0.43, 0.235, 0.125), soil = vec3(0.36, 0.13, 0.06), grav = vec3(0.24, 0.17, 0.12);
    float rp = smoothstep(0.38, 0.72, nz.g * 0.65 + n2.r * 0.55);
    vec3 fl = mix(sand, soil, rp * 0.75);
    float gv = smoothstep(0.56, 0.8, n2.b * 0.7 + n3.g * 0.45);
    fl = mix(fl, grav, gv * 0.55);
    fl *= 0.86 + 0.28 * n3.a;
    // broad patches tens of metres across: darker red ground and paler blown sand
    vec4 n1 = texture2D(uNoise, gp * 0.0078125 + 0.19);
    fl *= 0.78 + 0.3 * smoothstep(0.25, 0.75, n1.r);
    fl = mix(fl, soil * 0.8, 0.45 * smoothstep(0.5, 0.8, n1.g));
    // the verge: packed gravel the first metres past the barrier
    float vg = lat - (side < 0.0 ? 11.45 : 37.35);
    float verge = 1.0 - smoothstep(3.0, 6.5, vg + 1.5 * (n3.b - 0.5));
    fl = mix(fl, vec3(0.3, 0.17, 0.1) * (0.85 + 0.3 * n4.r), verge * 0.7);
    // dry washes: narrow meandering beds of pale cracked silt with darker gravel banks, along
    // the road and across it every so often (periods dividing 3840 m)
    float wm = 30.0 * sin(gp.y * 0.009817 + 0.6) + 11.0 * sin(gp.y * 0.034362 + 2.1) + 4.0 * (n2.b - 0.5);
    float wa = abs(lat - 84.0 - wm);
    float wa2 = abs(lat - 84.0 - wm - 7.0 * sin(gp.y * 0.0589 + 1.0) - 6.0);
    float wb = abs(mod(gp.y + 45.0 * sin(lat * 0.021) + 6.0 * (n2.g - 0.5), 960.0) - 480.0);
    float wd = min(min(wa, wa2 + 1.0), wb), ww = 2.2 + 1.6 * n2.a + 0.8 * (n3.g - 0.5);
    float flt = (1.0 - smoothstep(0.04, 0.12, slope)) * (1.0 - smoothstep(3.0, 9.0, abs(hRel)));
    float wash = (1.0 - smoothstep(ww - 0.8, ww + 0.4, wd)) * flt * (1.0 - verge);
    float bank = (1.0 - smoothstep(0.0, 2.0, abs(wd - ww - 0.9))) * flt * (1.0 - verge);
    // scrub: dark olive clumps a metre or two across, thinner on the high ground and in washes
    float sd = (0.95 - 0.5 * smoothstep(15.0, 60.0, hRel)) * (1.0 - wash) * (1.0 - verge * 0.8);
    float scA = smoothstep(0.62, 0.7, n3.r * 0.62 + n4.g * 0.42 + 0.12 * sd);
    float sc = mix(scA, 0.16, smoothstep(0.06, 0.5, fp)) * sd;
    fl = mix(fl, vec3(0.05, 0.065, 0.025) * (0.8 + 0.4 * n4.b), sc * 0.85);
    fl = mix(fl, vec3(0.42, 0.33, 0.24) * (0.85 + 0.3 * n4.a), wash * 0.8);
    fl = mix(fl, grav * (0.8 + 0.4 * n4.r), bank * 0.45);
    // steep ground: layered sandstone in bands by height (warped), dark varnish streaks down
    // the faces, rubble on the talus between
    float wy = vHsW.y + 4.0 * (n2.g - 0.5) + 1.5 * (n3.b - 0.5);
    float bid = floor(wy / 5.5), bf = fract(wy / 5.5), bh = hsHash(vec2(bid, 3.7));
    vec3 rc = bh < 0.3 ? vec3(0.42, 0.14, 0.06) : bh < 0.55 ? vec3(0.55, 0.24, 0.1) : bh < 0.75 ? vec3(0.56, 0.3, 0.15) : bh < 0.9 ? vec3(0.32, 0.12, 0.07) : vec3(0.56, 0.38, 0.24);
    rc *= 0.82 + 0.18 * smoothstep(0.0, 0.25, bf) - 0.12 * smoothstep(0.75, 1.0, bf);
    float al = abs(n.x) > abs(n.z) ? gp.y : gp.x;
    float vs = texture2D(uNoise, vec2(al * 0.0625, vHsW.y * 0.0078125)).a;
    rc *= 1.0 - 0.35 * smoothstep(0.55, 0.8, vs);
    // on gentler ground the beds would smear sideways: calm them toward one rock colour
    float st = smoothstep(0.1, 0.3, slope);
    rc = mix(vec3(0.46, 0.22, 0.11) * (0.85 + 0.3 * n3.a), rc, st);
    float rk = smoothstep(0.17, 0.32, slope + 0.1 * (n3.r - 0.5));
    // ledges of rock outcropping on the moderate slopes
    rk = max(rk, smoothstep(0.62, 0.7, n2.a * 0.55 + n3.r * 0.35 + slope * 1.1) * smoothstep(0.07, 0.14, slope));
    float tal = smoothstep(0.05, 0.17, slope) * (1.0 - rk);
    vec3 rub = mix(fl, mix(grav, rc, 0.5) * (0.8 + 0.4 * n4.r), 0.7);
    lotC = mix(mix(fl, rub, tal), rc, rk);
    gr = 0.93;
    // far off: this colour (bands, washes, scrub) rather than one plain tan (lead, 2026-12-05)
    gFarC = lotC;
    // photo detail: sand or wash bed on the flat (the world's planar fetch), the layered rock
    // projected on the face where it is steep
#ifdef HS_ZT
    gA = rk * st < 0.98 ? 6.0 : 0.0; gT = 3.0; gH = 0.5;
    gL = wash > 0.5 ? ZT_CANYON_WASH : ZT_CANYON_SAND; gM = wash > 0.5 ? vec3(0.2319, 0.2042, 0.167) : vec3(0.3011, 0.1805, 0.1104);
    gW = 1.1 * (1.0 - rk * st);
#endif
#if HS_Q > 0
#ifdef HS_ZT
    if (rk > 0.02 && uKitZ > 0.5 && dist < 900.0) {
      bool ax = abs(n.x) > abs(n.z);
      vec2 ru = ax ? vec2(gp.y, vHsW.y) : vec2(gp.x, vHsW.y);
      vec2 rdx = ax ? wdx.zy : wdx.xy, rdy = ax ? wdy.zy : wdy.xy;
      vec3 c_, o_; vec2 n_;
      hsKitS(6.0, vec3(ru / 6.0, ZT_CANYON_ROCK), rdx / 6.0, rdy / 6.0, c_, o_, n_);
      float pw = rk * st;
      lotC *= mix(vec3(1.0), hsKitDet(c_, vec3(0.2018, 0.0936, 0.0421), 1.1, 0.5) * (0.75 + 0.25 * o_.r), pw);
      gr = mix(gr, o_.g, 0.6 * pw);
      hsCN = (ax ? n_.x * vec3(0.0, 0.0, sign(n.x)) : n_.x * vec3(-sign(n.z), 0.0, 0.0)) + n_.y * vec3(0.0, 1.0, 0.0);
      hsCN *= pw * 1.2;
    }
#endif
#endif
`,
};
