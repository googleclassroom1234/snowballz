// The desert canyon's own materials (canyon.js), beside the ones it shares with the mountain pass
// (passmats.js makeMaterials: road, concrete, stone, metal, paint, signs, glass, glows): the land
// (sand, red soil and gravel, scrub, the riverbed's silt, banded sandstone on the steep ground,
// as the highway's canyon zone paints it: js/zones/canyon.js), the verge, and the canyon kit's
// rock and plants. Everything goes through passmats.js's pvPatch, so the air, the lamps' pools,
// the weather and the quality tiers work as on the pass.
import * as THREE from 'three';
import { pvPatch, PZ_PARS } from './passmats.js';

// The zones' photo sets the canyon uses (assets/env/zones/tex/, CC0: see that folder's CREDITS).
// Layer 3 is the wall rock, as the pass's (PZ): the shared stone shader reads it by index, so the
// canyon's dressed stone (parapets, the post's walls) is the red sandstone. (Layer 0, the pass's
// grass, is read only by the land and verge shaders this file replaces.)
export const CANYON_PZ = ['canyon_sand', 'canyon_wash', 'canyon_boulder', 'canyon_rock', 'forest_soil'];
const ZL = (n) => CANYON_PZ.indexOf(n).toFixed(1);

// ---------------------------------------------------------------- the land
// vColor: r scrub (its clumps' density), g the riverbed's floor, b a cut's face.
const CANYON_LAND = /* glsl */`
{
  vec3 n = normalize(vPN), P = vPW;
  float slope = 1.0 - n.y, h = P.y, dist = length(P - cameraPosition);
  vec4 nz = texture2D(uNoise, P.xz * (1.0 / 330.0)), nz2 = texture2D(uNoise, P.xz * (1.0 / 61.0) + 0.3), nz3 = texture2D(uNoise, P.xz * (1.0 / 17.0) + 0.7);
  vec4 nz4 = texture2D(uNoise, P.xz * (1.0 / 4.3) + 0.13), n1 = texture2D(uNoise, P.xz * (1.0 / 128.0) + 0.19);
  float farF = smoothstep(180.0, 700.0, dist);
  // the desert floor: tan sand, patches of redder soil, gravel, broad darker and paler patches
  vec3 sand = vec3(0.43, 0.235, 0.125), soil = vec3(0.36, 0.13, 0.06), grav = vec3(0.24, 0.17, 0.12);
  float rp = smoothstep(0.38, 0.72, nz.g * 0.65 + nz2.r * 0.55);
  vec3 fl = mix(sand, soil, rp * 0.75);
  float gv = smoothstep(0.56, 0.8, nz2.b * 0.7 + nz3.g * 0.45);
  fl = mix(fl, grav, gv * 0.55);
  fl *= 0.86 + 0.28 * nz3.a;
  fl *= 0.78 + 0.3 * smoothstep(0.25, 0.75, n1.r);
  fl = mix(fl, soil * 0.8, 0.45 * smoothstep(0.5, 0.8, n1.g));
  // the riverbed: pale cracked silt, gravel bars along its edges
  float bed = vColor.g * (1.0 - smoothstep(0.08, 0.2, slope));
  vec3 silt = vec3(0.42, 0.33, 0.24) * (0.85 + 0.3 * nz4.a);
  float bar = smoothstep(0.55, 0.8, nz2.a * 0.7 + nz3.r * 0.4) * (1.0 - smoothstep(0.85, 1.0, vColor.g));
  silt = mix(silt, grav * (0.8 + 0.4 * nz4.r), bar * 0.7);
  float fp = max(fwidth(P.x), fwidth(P.z));
  vec4 ck = texture2D(uNoise, P.xz * (1.0 / 2.3) + 0.41);
  float crack = (1.0 - smoothstep(0.0, 0.035 + fp * 0.3, abs(ck.r - 0.5))) * (1.0 - smoothstep(0.2, 0.6, fp)) * (1.0 - bar);
  silt *= 1.0 - 0.35 * crack;
  // scrub: dark olive clumps a metre or two across, where vColor.r gives them room
  float scA = smoothstep(0.62, 0.7, nz3.r * 0.62 + nz4.g * 0.42 + 0.12 * vColor.r);
  float sc = mix(scA, 0.16, smoothstep(0.06, 0.5, fp)) * vColor.r;
  fl = mix(fl, vec3(0.05, 0.065, 0.025) * (0.8 + 0.4 * nz4.b), sc * 0.85);
  fl = mix(fl, silt, bed * 0.9);
  // steep ground: sandstone in bands by height (warped), varnish streaks down the faces
  float wy = h + 4.0 * (nz2.g - 0.5) + 1.5 * (nz3.b - 0.5);
  float band = wy / 5.5, bid = floor(band), bf = fract(band), bh = pvHash(vec2(bid, 3.7));
  vec3 rc = bh < 0.3 ? vec3(0.42, 0.14, 0.06) : bh < 0.55 ? vec3(0.55, 0.24, 0.1) : bh < 0.75 ? vec3(0.56, 0.3, 0.15) : bh < 0.9 ? vec3(0.32, 0.12, 0.07) : vec3(0.56, 0.38, 0.24);
  rc *= 0.82 + 0.18 * smoothstep(0.0, 0.25, bf) - 0.12 * smoothstep(0.75, 1.0, bf);
  vec2 fc = vec2(abs(n.x) > abs(n.z) ? P.z : P.x, P.y);
  float vs = texture2D(uNoise, vec2(fc.x * 0.0625, fc.y * 0.0078125)).a;
  rc *= 1.0 - 0.35 * smoothstep(0.55, 0.8, vs);
  vec4 fm = texture2D(uNoise, vec2(fc.x, fc.y * 1.6) * (1.0 / 90.0) + 0.21);
  rc *= 0.8 + 0.4 * fm.r;
  float bw = fwidth(band);
  rc *= 1.0 - 0.3 * (1.0 - smoothstep(0.0, 0.06 + bw, bf)) * (1.0 - smoothstep(0.08, 0.3, bw));
  // on gentler ground the beds would smear sideways: calm them toward one rock colour
  float st = smoothstep(0.1, 0.3, slope);
  rc = mix(vec3(0.46, 0.22, 0.11) * (0.85 + 0.3 * nz3.a), rc, st);
  float rk = smoothstep(0.2, 0.36, slope + 0.1 * (nz3.r - 0.5) + vColor.b * 0.15);
  // slickrock: ledges of bare rock on the moderate slopes
  rk = max(rk, smoothstep(0.62, 0.7, nz2.a * 0.55 + nz3.r * 0.35 + slope * 1.1) * smoothstep(0.07, 0.14, slope));
  float tal = smoothstep(0.05, 0.17, slope) * (1.0 - rk);
  vec3 rub = mix(fl, mix(grav, rc, 0.5) * (0.8 + 0.4 * nz4.r), 0.7);
#if PV_Q > 0
  vec3 pdx = dFdx(P), pdy = dFdy(P);
  if (uPz > 0.5 && dist < 900.0) {
    float fade = 1.0 - smoothstep(500.0, 900.0, dist);
    vec3 sd = textureGrad(uPzC, vec3(P.xz * (1.0 / 3.0), ${ZL('canyon_sand')}), pdx.xz / 3.0, pdy.xz / 3.0).rgb;
    fl *= mix(vec3(1.0), pvDet(sd, pvMean(${ZL('canyon_sand')}), 1.0, 0.4), fade * (1.0 - bed));
    if (bed > 0.01) {
      vec3 wd = textureGrad(uPzC, vec3(P.xz * (1.0 / 3.5), ${ZL('canyon_wash')}), pdx.xz / 3.5, pdy.xz / 3.5).rgb;
      fl *= mix(vec3(1.0), pvDet(wd, pvMean(${ZL('canyon_wash')}), 1.0, 0.4), fade * bed);
    }
    if (rk + tal > 0.01) {
      // the rock photo at two scales, one over the other, so neither's repeat shows
      vec2 rx = vec2(P.z, P.y), rz = vec2(P.x, P.y);
      float wx = abs(n.x) / (abs(n.x) + abs(n.z) + 1e-4);
      vec3 rcd = mix(textureGrad(uPzC, vec3(rz / 6.0, ${ZL('canyon_rock')}), pdx.xy / 6.0, pdy.xy / 6.0).rgb, textureGrad(uPzC, vec3(rx / 6.0, ${ZL('canyon_rock')}), pdx.zy / 6.0, pdy.zy / 6.0).rgb, wx);
      vec3 rcb = mix(textureGrad(uPzC, vec3(rz / 27.0 + 0.37, ${ZL('canyon_rock')}), pdx.xy / 27.0, pdy.xy / 27.0).rgb, textureGrad(uPzC, vec3(rx / 27.0 + 0.61, ${ZL('canyon_rock')}), pdx.zy / 27.0, pdy.zy / 27.0).rgb, wx);
      float nearR = 1.0 - smoothstep(90.0, 320.0, dist);
      vec3 m = pvMean(${ZL('canyon_rock')});
      rc *= mix(vec3(1.0), pvDet(rcd, m, 1.1, 0.25), fade * st * (0.35 + 0.65 * nearR));
      rc *= mix(vec3(1.0), pvDet(rcb, m, 1.15, 0.25), fade * st);
      vec3 bo = textureGrad(uPzC, vec3(P.xz * (1.0 / 2.5), ${ZL('canyon_boulder')}), pdx.xz / 2.5, pdy.xz / 2.5).rgb;
      rub *= mix(vec3(1.0), pvDet(bo, pvMean(${ZL('canyon_boulder')}), 1.0, 0.3), fade);
    }
  }
#endif
  vec3 c = mix(mix(fl, rub, tal), rc, rk);
  c = mix(c, c * vec3(0.92, 0.95, 1.0), farF * 0.3);
  // rain: darker, the bed darkest (wet silt)
  c *= 1.0 - (0.3 + 0.12 * bed) * uWet;
  diffuseColor.rgb = c;
}
`;

// verge: uv.x the distance from the centreline: packed gravel to 7.4 m, then the desert's sand
const CANYON_VERGE = /* glsl */`
{
  float al = vPUv.x;
  vec4 m1 = texture2D(uNoise, vPW.xz * (1.0 / 37.0)), m3 = texture2D(uNoise, vPW.xz * (1.0 / 5.0) + 0.2);
  vec4 nz = texture2D(uNoise, vPW.xz * (1.0 / 330.0)), nz2 = texture2D(uNoise, vPW.xz * (1.0 / 61.0) + 0.3);
  vec3 sand = mix(vec3(0.43, 0.235, 0.125), vec3(0.36, 0.13, 0.06), 0.75 * smoothstep(0.38, 0.72, nz.g * 0.65 + nz2.r * 0.55)) * (0.86 + 0.28 * m3.a);
  vec3 gravel = vec3(0.3, 0.19, 0.12) * (0.75 + 0.5 * m3.r);
  float gw = 1.0 - smoothstep(7.0 + 0.6 * m1.g, 7.8 + 0.6 * m1.g, al);
  vec3 c = mix(sand, gravel, gw);
#if PV_Q > 0
  if (uPz > 0.5) {
    vec3 gc = texture(uPzC, vec3(vPW.xz * (1.0 / 3.0), ${ZL('canyon_sand')})).rgb;
    c *= pvDet(gc, pvMean(${ZL('canyon_sand')}), 1.0, 0.4);
  }
#endif
  c *= mix(1.0, 0.8, smoothstep(8.5, 10.5, al));
  c *= 1.0 - 0.3 * uWet;
  diffuseColor.rgb = c;
}
`;

// ---------------------------------------------------------------- the kit's pieces
// vColor: the piece's colour (its material's times the baked vertex colour; the venue's own rock,
// the arch and the slot's ledges, sets its strata the same way), a 1 where lit after dark.
// Rock: the canyon's sandstone photo projected from the side it faces.
const KROCK = /* glsl */`
#include <color_fragment>
{
  vec3 n = normalize(vPN);
  vec4 m3 = texture2D(uNoise, (vPW.xz + vPW.y) * (1.0 / 3.1));
#if PV_Q > 0
  if (uPz > 0.5) {
    vec2 rx = vec2(vPW.z, vPW.y) * (1.0 / 6.0), rz = vec2(vPW.x, vPW.y) * (1.0 / 6.0), ry = vPW.xz * (1.0 / 6.0);
    float ax = abs(n.x), ay = abs(n.y), az = abs(n.z), sw = ax + ay + az + 1e-4;
    vec3 tc = (texture(uPzC, vec3(rx, ${ZL('canyon_rock')})).rgb * ax + texture(uPzC, vec3(ry, ${ZL('canyon_rock')})).rgb * ay + texture(uPzC, vec3(rz, ${ZL('canyon_rock')})).rgb * az) / sw;
    diffuseColor.rgb *= pvDet(tc, pvMean(${ZL('canyon_rock')}), 1.1, 0.3);
  }
#endif
  diffuseColor.rgb *= 0.88 + 0.24 * m3.g;
  diffuseColor.rgb *= 1.0 - 0.3 * uWet;
}
`;
const KPLANT = /* glsl */`
#include <color_fragment>
diffuseColor.rgb *= (0.9 + 0.2 * texture2D(uNoise, vPW.xz * 0.37 + vPW.y * 0.11).g) * (1.0 - 0.22 * uWet);
`;
const LIT_EMIT = /* glsl */`#include <emissivemap_fragment>
totalEmissiveRadiance += vColor.rgb * uLampC * vColor.a * 2.2;
`;

// Replace the pass's land and verge with the canyon's; add the kit's rock and plants.
// m: makeMaterials()'s set (passmats.js), changed in place.
export function makeCanyonMaterials(m, tex, shared) {
  const P = (mat, key, opts) => pvPatch(mat, key, shared, opts);
  m.land.dispose(); m.verge.dispose();
  m.land = P(new THREE.MeshLambertMaterial({ vertexColors: true }), 'cy-land', {
    pars: PZ_PARS,
    frag: [['#include <color_fragment>', ''], ['#include <map_fragment>', CANYON_LAND]],
  });
  m.verge = P(new THREE.MeshLambertMaterial({}), 'cy-verge', {
    pars: PZ_PARS, frag: [['#include <map_fragment>', CANYON_VERGE]],
  });
  m.krock = P(new THREE.MeshLambertMaterial({ vertexColors: true }), 'cy-krock', { pars: PZ_PARS, frag: [['#include <color_fragment>', KROCK]] });
  m.kplant = P(new THREE.MeshLambertMaterial({ vertexColors: true }), 'cy-kplant', { frag: [['#include <color_fragment>', KPLANT], ['#include <emissivemap_fragment>', LIT_EMIT]] });
  return m;
}

// The canyon's made-up names for the sign atlas (passmats.js makeAtlas). The 'tunnel' board is
// the trading post's sign by the road.
export const CANYON_NAMES = {
  sponsors: ['CANYON ATTACK', 'VOLTARA', 'KESTREL TYRES', 'SIDEWINDER OIL', 'GRIPLINE', 'DUSTLINE', 'SUNBRIDGE COLA', 'SWERVE'],
  brand: 'CANYON ATTACK',
  tunnel: ['COPPER WASH TRADING POST', 'FUEL  ·  WATER  ·  COLD DRINKS'],
};
