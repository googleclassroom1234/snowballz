// Forest zone: an autumn temperate forest (2026-12-05). The road cuts through mixed woods of
// oaks, maples and birches turning gold, orange and red, with dark spruces and tall pines among
// them; a leaf-littered floor with bracken, mossy granite boulders and outcrops, rock cuttings,
// post-and-rail fences and dry-stone walls along the clearings, rolling wooded hills and ridges
// beyond. Contract: js/zones/index.js. Assets: assets/env/zones/forest/ (kit.glb, trees/),
// assets/env/zones/tex/forest_*.jpg; all built by script in tools/blender/zonekit/forest/.

import { ZONE_TEX } from './index.js';

const smooth = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
const U = [0, 4, 9, 16, 26, 40, 60, 90, 135, 200, 300, 450, 700, 1050, 1690];

// The ground near the road by stretch kind: heights over the road at U[0..7] (to 90 m out).
//   woods     a low bank rising gently into the trees
//   bank      a steeper wooded embankment
//   cutting   a rock cutting: a steep face 9..20 m out, wooded above
//   clearing  open, nearly level ground (meadow, fences, walls)
//   dell      the ground falls away below the road into a wooded hollow
const NEAR = {
  woods:    [0, 0, 0.5, 1.5, 3.0, 4.8, 6.5, 8.5],
  bank:     [0, 0, 1.2, 4.0, 7.0, 9.5, 12.0, 14.0],
  cutting:  [0, 0, 4.5, 10.5, 14.0, 16.0, 18.0, 20.0],
  clearing: [0, 0, 0.15, 0.35, 0.6, 1.0, 1.8, 3.0],
  dell:     [0, 0, -0.5, -1.8, -3.4, -4.6, -5.0, -3.5],
};
// rolling hills and the ridges beyond (metres over the 90 m height), by U index 8..14
const HILL = [5, 13, 25, 42, 70, 105, 150];

// The zone's tree kit (assets/env/zones/forest/trees/, kit.json game_cell): 0 oak, 1 maple,
// 2 birch, 3 beech (still green), 4 spruce, 5 pine, 6 bracken, 7 undergrowth bush.
const OAK = 0, MAPLE = 1, BIRCH = 2, BEECH = 3, SPRUCE = 4, PINE = 5;
const SIZE = [12.5, 10.5, 13.5, 13, 17, 20, 0.9, 1.5];

// Whether a tree may stand u metres beyond the barrier foot in stretch s.
function treeOk(s, u, z, api) {
  if (s.kind === 'cutting') return u > 23;                      // the rock face itself is bare
  if (s.kind === 'clearing') {
    // open meadow with a few big lone trees; the wood's edge 60..110 m out
    const edge = 70 + 40 * (0.5 + 0.5 * Math.sin(z * 0.011 + s.seed));
    if (u > edge) return true;
    return u > 12 && ((api.hash(Math.round(z / 23), Math.round(u / 23) + s.seed) >>> 0) % 100) < 6;
  }
  // woods: the odd glade
  const g = Math.sin(z * 0.021 + s.seed * 0.37) * Math.sin(u * 0.05 + s.seed);
  return g < 0.72;
}

// The species at a spot: stands of broadleaves and of conifers along the road (a slow wave),
// conifers more often up on cuttings and banks, birches at the edges.
function species(api, s, u, z, ph) {
  const r = api.rnd();
  let con = 0.25 + 0.3 * Math.sin(z * 0.0042 + ph) + 0.15 * Math.sin(z * 0.017 + u * 0.03 + ph * 2);
  if (s.kind === 'cutting' || s.kind === 'bank') con += 0.25;
  if (u > 150) con += 0.1;
  if (r < con) return api.rnd() < 0.55 ? SPRUCE : PINE;
  const b = api.rnd();
  if (u < 20 && b < 0.22) return BIRCH;
  return b < 0.38 ? OAK : b < 0.64 ? MAPLE : b < 0.82 ? BIRCH : BEECH;
}

// Photo layer (+1) of the granite set in the zones' texture array, for the kit's rock role.
let ROCK = 0;
const rockLayer = () => ROCK || (ROCK = ZONE_TEX.indexOf('forest_rock') + 1);

// The model kit along one side of a chunk: cliffs on the cuttings, boulders, outcrops, logs and
// stumps in the woods, a post-and-rail fence or a dry-stone wall along the verge, the odd
// high seat at a wood's edge.
function props(api, side, segs, e, z0, z1, low) {
  const q = api.density, L = rockLayer(), flip = side < 0 ? 0 : Math.PI;
  const at = (u, z) => { const lat = e + u; return [api.x(side, lat, z), api.groundY(side, lat, z), lat]; };
  // cliffs: blocks of jointed granite along each cutting's face, 13 m apart (16 m long)
  for (let z = Math.ceil(z0 / 13) * 13; z < z1; z += 13) {
    const s = segs[segAt(segs, z)];
    if (s.kind !== 'cutting' || z < s.z0 + 25 || z > s.z1 - 25) continue;
    const h = api.hash(Math.round(z), side + 7) >>> 0, u = 5.2 + (h % 7) * 0.12;
    const [x, , lat] = at(u, z);
    if (side < 0 && !api.clear(x, z, 9)) continue;
    const y = api.height(z) - 0.4;
    api.place(h & 1 ? 'cliff_a' : 'cliff_b', x, y, z, api.heading(z) + flip + ((h >> 3) % 9 - 4) * 0.02,
      [0.9 + (h >> 7) % 5 * 0.08, 0.8 + (h >> 11) % 5 * 0.09, 0.95 + (h >> 15) % 3 * 0.06], [0.92, 0.9, 0.86], [L, 0.12, 4.5, 1]);
    // scree at the foot
    for (let k = 0; k < 2; k++) {
      const zz = z + api.rr(-6, 6), [bx, by] = at(api.rr(4.2, 5.4), zz);
      api.place('boulder_' + 'abc'[k], bx, by, zz, api.rr(0, 6.28), api.rr(0.25, 0.55), [0.9, 0.9, 0.88], [L, 0.3, 2, 1]);
    }
  }
  // fences and walls along the verge, a post or a bay every 3 m on a fixed grid
  for (let z = Math.ceil(z0 / 3) * 3; z < z1; z += 3) {
    const s = segs[segAt(segs, z)];
    if (!(s.fence || s.wall) || z < s.z0 + 12 || z > s.z1 - 12) continue;
    const [x, y] = at(s.wall ? 3.4 : 3.1, z);
    if (side < 0 && !api.clear(x, z, 2.5)) continue;
    const last = z + 3 > s.z1 - 12;
    if (s.wall) api.place('wall', x, y - 0.05, z, api.heading(z), 1, [0.95, 0.93, 0.9], [L, 0.45, 1.6, 1]);
    else api.place(last ? 'fence_end' : 'fence', x, y - 0.05, z, api.heading(z), 1, null, [0, 0.25, 4, 1]);
  }
  // white marker posts with an amber reflector every 50 m: at night they trace the road's edge
  for (let z = Math.ceil(z0 / 50) * 50 + (side < 0 ? 0 : 25); z < z1; z += 50) {
    const [x, y] = at(2.1, z);
    if (side < 0 && !api.clear(x, z, 1.5)) continue;
    api.place('reflector', x, y - 0.05, z, api.heading(z) + flip, 1);
  }
  // boulders and outcrops
  const nb = Math.round((low ? 5 : 10) * q);
  for (let i = 0; i < nb; i++) {
    const z = api.rr(z0, z1), s = segs[segAt(segs, z)];
    const u = s.kind === 'cutting' ? api.rr(22, 70) : 6 + Math.pow(api.rnd(), 1.5) * 90;
    const [x, y] = at(u, z);
    if (side < 0 && !api.clear(x, z, 3)) continue;
    const big = api.rnd() < 0.25, sc = big ? api.rr(1.2, 2.2) : api.rr(0.45, 1.1);
    api.place('boulder_' + 'abc'[(api.rnd() * 3) | 0], x, y, z, api.rr(0, 6.28), [sc * api.rr(0.85, 1.2), sc * api.rr(0.8, 1.1), sc * api.rr(0.85, 1.2)], [0.95, 0.93, 0.9], [L, api.rr(0.35, 0.8), 2.5, 1]);
  }
  const no = (s0) => s0.kind === 'bank' || s0.kind === 'cutting' ? 2 : 1;
  for (let i = 0; i < 2; i++) {
    const z = api.rr(z0, z1), s = segs[segAt(segs, z)];
    if (api.rnd() > 0.45 * no(s)) continue;
    const far = api.rnd() < 0.4, u = far ? api.rr(150, 380) : api.rr(s.kind === 'cutting' ? 24 : 12, 120);
    const [x, y] = at(u, z);
    if (side < 0 && !api.clear(x, z, 8)) continue;
    const sc = far ? api.rr(2.2, 4) : api.rr(0.8, 1.6);
    api.place(api.rnd() < 0.5 ? 'outcrop_a' : 'outcrop_b', x, y - 0.3 * sc, z, api.rr(0, 6.28), [sc, sc * api.rr(0.8, 1.2), sc], [0.95, 0.93, 0.9], [L, 0.6, 4, 1]);
  }
  // fallen logs and stumps in the woods
  for (let i = 0; i < (low ? 2 : 4); i++) {
    const z = api.rr(z0, z1), s = segs[segAt(segs, z)];
    if (s.kind === 'clearing') continue;
    const u = s.kind === 'cutting' ? api.rr(24, 60) : api.rr(7, 55);
    const [x, y] = at(u, z);
    if (side < 0 && !api.clear(x, z, 4)) continue;
    if (api.rnd() < 0.55) api.place('log_a', x, y, z, api.rr(0, 6.28), [api.rr(0.8, 1.3), api.rr(0.8, 1.3), api.rr(0.7, 1.2)], null, [0, 0.4, 4, 1]);
    else api.place('stump_a', x, y, z, api.rr(0, 6.28), api.rr(0.8, 1.4), null, [0, 0.3, 4, 1]);
  }
  // a hunter's high seat at the edge of a clearing
  {
    const z = (z0 + z1) / 2, s = segs[segAt(segs, z)];
    if (s.kind === 'clearing' && ((api.hash(Math.round(z), side) >>> 0) % 100) < 30) {
      const [x, y] = at(api.rr(45, 65), z);
      if (side > 0 || api.clear(x, z, 4)) api.place('high_seat', x, y - 0.1, z, api.heading(z) + flip + api.rr(-0.3, 0.3), 1);
    }
  }
}

// Stretches along one side of the zone: { z0, z1, kind, a (height scale), fence, wall }.
function stretches(zone, side, rnd) {
  const out = [];
  let z = zone.start - 60, prev = '';
  while (z < zone.end + 60) {
    const r = rnd();
    let kind = r < 0.42 ? 'woods' : r < 0.6 ? 'bank' : r < 0.74 ? 'cutting' : r < 0.94 ? 'clearing' : 'dell';
    if (kind === prev && kind !== 'woods') kind = 'woods';
    if (kind === 'dell' && side < 0) kind = 'woods';            // rooms stand on our right: keep it at grade there
    const len = kind === 'cutting' ? 140 + rnd() * 160 : kind === 'clearing' ? 160 + rnd() * 220 : 180 + rnd() * 320;
    const s = { z0: z, z1: z + len, kind, a: 0.75 + rnd() * 0.5, fence: 0, wall: 0, seed: (rnd() * 1e9) | 0 };
    if (kind === 'clearing') { if (rnd() < 0.6) s.fence = 1; else s.wall = 1; }
    else if (kind === 'woods' && rnd() < 0.3) s.fence = 1;
    else if (kind === 'bank' && rnd() < 0.35) s.wall = 1;
    out.push(s);
    prev = kind; z += len;
  }
  return out;
}

function segAt(segs, z) {
  let lo = 0, hi = segs.length - 1;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (segs[m].z0 <= z) lo = m; else hi = m - 1; }
  return lo;
}

// Near heights of stretch kind k at U index i, scaled.
const nearH = (s, i) => NEAR[s.kind][i] * (s.kind === 'cutting' ? 0.85 + 0.3 * (s.a - 0.75) * 2 : s.a);

export default {
  id: 'forest', name: 'Forest', style: 1.0, ground: 0x3e3522, map: 'rgba(52,44,24,0.78)',
  lamps: false, skyline: 0, trees: true, kit: true, kitLod: 100,
  bump(len, rnd) { return (rnd() * 2 - 1) * 0.02 * len; },
  make(zone, rnd) {
    zone.data.R = stretches(zone, -1, rnd);
    zone.data.L = stretches(zone, 1, rnd);
    zone.data.ph = [rnd() * 6.28, rnd() * 6.28, rnd() * 6.28, rnd() * 6.28];
  },
  profile(side, z, H, zone) {
    const d = zone.data, segs = side < 0 ? d.R : d.L;
    if (!segs) { for (let i = 1; i < H.length; i++) H[i] = 0; return; }
    const k = segAt(segs, z), s = segs[k];
    // blend into the neighbouring stretch over 45 m either side of the join
    let o = null, w = 0;
    if (z - s.z0 < 45 && k > 0) { o = segs[k - 1]; w = 0.5 - 0.5 * smooth((z - s.z0) / 45); }
    else if (s.z1 - z < 45 && k < segs.length - 1) { o = segs[k + 1]; w = 0.5 - 0.5 * smooth((s.z1 - z) / 45); }
    const ph = d.ph, p = side < 0 ? 0 : 2;
    const roll = 0.5 + 0.25 * Math.sin(z * 0.0031 + ph[p]) + 0.25 * Math.sin(z * 0.0079 + ph[p + 1]);
    const ridge = 0.55 + 0.3 * Math.sin(z * 0.0013 + ph[p + 1] * 1.7) + 0.15 * Math.sin(z * 0.0047 + ph[p]);
    H[1] = 0;
    for (let i = 2; i < 8; i++) {
      let h = nearH(s, i);
      if (o) h += (nearH(o, i) - h) * w;
      H[i] = h + (i >= 5 ? (roll - 0.5) * (i - 4) * 1.6 : 0);
    }
    for (let i = 8; i < H.length; i++) {
      const f = (i - 8) / 6;
      H[i] = H[7] + HILL[i - 8] * ((1 - f) * (0.55 + 0.9 * roll) + f * (0.4 + 1.1 * ridge));
    }
  },
  build(api, z0, z1) {
    const d = api.zone.data, q = api.density, low = api.quality === 'low';
    for (const side of [-1, 1]) {
      const segs = side < 0 ? d.R : d.L, e = side < 0 ? api.EDGE : api.EDGE_L, ph = d.ph[side < 0 ? 0 : 2];
      props(api, side, segs, e, z0, z1, low);
      // trees on jittered grids in three bands: dense near the road, thinner beyond, sparse
      // far out on the hills (those are only ever far cards)
      const bands = [[5.5, 42, 6.8], [42, 150, 11], [150, low ? 260 : 420, 19]];
      for (const [ua, ub, sp0] of bands) {
        const sp = sp0 / Math.sqrt(q);
        for (let zz = z0 + api.rnd() * sp * 0.5; zz < z1; zz += sp) {
          for (let u = ua + api.rnd() * sp * 0.5; u < ub; u += sp) {
            const z = zz + (api.rnd() - 0.5) * sp * 0.9, uu = u + (api.rnd() - 0.5) * sp * 0.9;
            if (z < z0 || z >= z1 || uu < 5.5) continue;
            const s = segs[segAt(segs, z)];
            if (!treeOk(s, uu, z, api)) continue;
            const lat = e + uu, x = api.x(side, lat, z);
            if (side < 0 && !api.clear(x, z, 5)) continue;
            const sp1 = species(api, s, uu, z, ph);
            const sz = SIZE[sp1] * api.rr(0.82, 1.18) * (uu > 150 ? 1.15 : 1);
            const gy = api.groundY(side, lat, z);
            api.ztree(x, gy - 0.15, z, sz, sp1, api.rr(0.82, 1.08));
            // understory: a young tree beside some of the near ones
            if (uu < 40 && api.rnd() < 0.2) {
              const zs = z + api.rr(-3, 3), us = uu + api.rr(1.5, 3.5), ls = e + us, sp2 = api.rnd() < 0.3 ? SPRUCE : species(api, s, us, zs, ph);
              if (zs >= z0 && zs < z1 && (side > 0 || api.clear(api.x(side, ls, zs), zs, 3))) api.ztree(api.x(side, ls, zs), api.groundY(side, ls, zs) - 0.1, zs, SIZE[sp2] * api.rr(0.32, 0.5), sp2, api.rr(0.85, 1.05));
            }
          }
        }
      }
      // undergrowth: bracken in drifts and the odd red bush, near the road and in the woods
      const ncl = Math.round((low ? 8 : 20) * q);
      for (let c = 0; c < ncl; c++) {
        const zc = api.rr(z0, z1), sc = segs[segAt(segs, zc)];
        const uc = 5.8 + Math.pow(api.rnd(), 1.8) * 40;
        if (sc.kind === 'cutting' && uc < 26) continue;
        const n = sc.kind === 'clearing' ? 3 + (api.rnd() * 4 | 0) : 6 + (api.rnd() * 8 | 0);
        for (let i = 0; i < n; i++) {
          const z = zc + api.rr(-5, 5), uu = uc + api.rr(-4, 4);
          if (uu < 5.5 || z < z0 || z >= z1) continue;
          const lat = e + uu, x = api.x(side, lat, z);
          if (side < 0 && !api.clear(x, z, 2)) continue;
          const bush = api.rnd() < 0.2;
          api.ztree(x, api.groundY(side, lat, z) - 0.05, z, bush ? api.rr(1.1, 1.8) : api.rr(0.85, 1.45), bush ? 7 : 6, api.rr(0.85, 1.1));
        }
      }
    }
  },
  groundGLSL: /* glsl */`
    // Forest floor. Leaf litter (amber, rust and brown) under the trees, grass on the verges
    // and in the clearings (level ground low by the road) with fallen leaves blown onto it,
    // moss and damp dark patches, bare soil on the banks, granite where it is steep. Each layer
    // is its own photo set (assets/env/zones/tex/forest_*), blended per pixel here.
    float slope = 1.0 - n.y;
    float u0 = lat - (side < 0.0 ? 11.45 : 37.35);
    float gEdge = (nz.b - 0.5) * 0.9 + (tx.g - 0.5) * 0.5;
    float grass = (1.0 - smoothstep(0.9, 3.2, hRel + gEdge)) * (1.0 - smoothstep(0.05, 0.13, slope));
    grass = max(grass, 1.0 - smoothstep(2.0, 5.0 + 5.0 * nz.g, u0));
    float rock = smoothstep(0.24, 0.34, slope + 0.16 * (nz.r - 0.5) + 0.06 * (tx.b - 0.5));
    float soil = smoothstep(0.1, 0.2, slope + 0.1 * (nz.g - 0.5)) * (1.0 - rock);
    float moss = smoothstep(0.6, 0.74, nz.a + 0.25 * (tx.b - 0.5)) * (1.0 - grass);
    float damp = smoothstep(0.55, 0.75, nz.g + 0.3 * (tx.r - 0.5));
    float fade = 1.0 - smoothstep(260.0, 900.0, dist);
    // plain colours (the photo sets' means, tinted): what each layer averages to far away
    vec3 cL = vec3(0.2, 0.078, 0.025) * mix(vec3(1.05, 0.95, 0.9), vec3(0.95, 1.05, 1.1), nz.r);
    vec3 cG = vec3(0.105, 0.115, 0.045) * (0.85 + 0.3 * nz.a);
    vec3 cS = vec3(0.115, 0.083, 0.052);
    vec3 cR = vec3(0.2, 0.192, 0.17) * (0.85 + 0.3 * nz.g);
    vec3 lL = cL, lG = cG, lS = cS, lR = cR;
    vec2 nL = vec2(0.0), nG = vec2(0.0), nS = vec2(0.0), nR = vec2(0.0);
    float rL = 0.9, rG = 0.95, rS = 0.92, rR = 0.8, lip = 0.0;
#if HS_Q > 0
    if (uKitZ > 0.5 && kOn > 0.5 && fade > 0.001) {
      vec3 c, o; vec2 nn;
      hsKitS(6.0, vec3(gp / 2.0, ZT_FOREST_LEAVES), gdx / 2.0, gdy / 2.0, c, o, nn);
      lL = c * mix(vec3(1.3, 0.88, 0.5), vec3(1.12, 0.98, 0.62), nz.r) * (0.78 + 0.3 * o.r); nL = nn; rL = mix(0.95, o.g, 0.7);
      lip = smoothstep(0.45, 0.75, o.b);
      if (grass > 0.01) {
        hsKitS(6.0, vec3(gp / 2.0, ZT_FOREST_GRASS), gdx / 2.0, gdy / 2.0, c, o, nn);
        lG = c * vec3(0.62, 0.74, 0.5) * (0.75 + 0.25 * o.r) * (0.85 + 0.3 * nz.a); nG = nn; rG = mix(0.95, o.g, 0.6);
      }
      if (soil > 0.01) {
        hsKitS(6.0, vec3(gp / 3.0, ZT_FOREST_SOIL), gdx / 3.0, gdy / 3.0, c, o, nn);
        lS = c * vec3(0.95, 0.9, 0.85) * (0.75 + 0.25 * o.r); nS = nn; rS = mix(0.95, o.g, 0.6);
      }
      if (rock > 0.01) {
        // on a slope: the photo stood up on the face's main horizontal axis
        bool fx = abs(n.x) > abs(n.z);
        vec2 ru = fx ? vec2(vHsZ, vHsW.y) : vec2(vHsW.x, vHsW.y);
        vec2 rdx = fx ? wdx.zy : wdx.xy, rdy = fx ? wdy.zy : wdy.xy;
        hsKitS(6.0, vec3(ru / 3.0, ZT_FOREST_ROCK), rdx / 3.0, rdy / 3.0, c, o, nn);
        lR = cR * hsKitDet(c, vec3(0.1612, 0.157, 0.124), 1.2, 0.5) * (0.6 + 0.4 * o.r); nR = nn; rR = mix(0.85, o.g, 0.7);
      }
    }
#endif
    // fallen leaves on the grass, thicker toward the trees
    float onG = smoothstep(0.5, 0.75, tx.r + 0.35 * (nz.a - 0.5) + 0.25 * smoothstep(3.0, 12.0, u0)) * (0.6 + 0.4 * lip);
    lG = mix(lG, lL, onG * 0.85);
    vec3 fl = mix(lL, lL * vec3(0.5, 0.85, 0.42) + vec3(0.0, 0.01, 0.0), moss * 0.5);
    fl *= 1.0 - 0.2 * damp;
    lotC = mix(fl, lS, soil);
    lotC = mix(lotC, lG, grass);
    lotC = mix(lotC, lR, rock);
    gr = mix(mix(mix(rL, rS, soil), rG, grass), rR, rock);
    vec2 nm = mix(mix(mix(nL, nS, soil), nG, grass), nR, rock);
    hsCN = vec3(nm.x, 0.0, nm.y) * fade * 0.9;
    // far off: the layers' plain colours (green clearings, grey rock) rather than one tan (lead, 2026-12-05)
    gFarC = mix(mix(mix(cL * (1.0 - 0.2 * damp), cS, soil), cG, grass), cR, rock);
    gA = 0.0;`,
  textures: ['forest_leaves', 'forest_grass', 'forest_rock', 'forest_soil'],
};
