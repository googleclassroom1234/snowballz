// The coast road's own materials (coast.js), beside the ones it shares with the mountain pass
// (passmats.js makeMaterials: road, concrete, stone, metal, paint, signs, glass, glows): the land
// (dry grass and scrub, sand, limestone cliffs, and the shallows and the surf painted on the ground
// between the sea's sheet and sea level, as the highway's coast zone does), the open sea, the
// zone kits' rock and plants, and the lighthouse's beam. Everything goes through passmats.js's
// pvPatch, so the air, the lamps' pools, the weather and the quality tiers work as on the pass.
import * as THREE from 'three';
import { pvPatch, PZ_PARS, SKY_RADIANCE } from './passmats.js';
import { SEA } from './coastland.js';

// The zones' photo sets the coast uses (assets/env/zones/tex/, CC0: see that folder's CREDITS).
// Layer 0 is the grass and layer 3 the wall rock, as the pass's (PZ): the shared verge and stone
// shaders read those two by index.
export const COAST_PZ = ['forest_grass', 'coast_sand', 'coast_cliff', 'coast_rock', 'forest_soil'];
const ZL = (n) => COAST_PZ.indexOf(n).toFixed(1);
const DS = SEA.DS.toFixed(2);

// ---------------------------------------------------------------- the land
// vColor: r scrub (the maquis), g sand (dunes behind the beach), b a cut's face. Sea level is y 0:
// between the sea's sheet (-DS) and 0 the ground is drawn as the shallows, with the swash and
// lines of foam rolling in.
const COAST_LAND_PARS = /* glsl */`
float pvShw;
`;
// the shallows' deep edge reflects the sky as the sea's sheet does, so the two meet unseen
const COAST_LAND_EMIT = /* glsl */`#include <emissivemap_fragment>
if (pvShw > 0.0) {
  vec3 V = normalize(cameraPosition - vPW);
  float fr = 0.02 + 0.98 * pow(1.0 - max(V.y, 0.0), 5.0);
  totalEmissiveRadiance += pvSkyRad(reflect(-V, vec3(0.0, 1.0, 0.0)), 0.1) * fr * pvShw * 0.75;
}
`;
const COAST_LAND = /* glsl */`
{
  vec3 n = normalize(vPN), P = vPW;
  float slope = 1.0 - n.y, h = P.y, dist = length(P - cameraPosition);
  vec4 nz = texture2D(uNoise, P.xz * (1.0 / 330.0)), nz2 = texture2D(uNoise, P.xz * (1.0 / 61.0) + 0.3), nz3 = texture2D(uNoise, P.xz * (1.0 / 17.0) + 0.7);
  vec4 nz4 = texture2D(uNoise, P.xz * (1.0 / 4.3) + 0.13);
  // dry grass, olive and gold in patches; the maquis in dark clumps, denser where vColor.r says
  float dry = smoothstep(0.42, 0.78, nz.r * 0.6 + nz2.g * 0.5);
  vec3 grass = mix(vec3(0.072, 0.098, 0.036), vec3(0.2, 0.165, 0.08), dry * 0.85) * (0.82 + 0.35 * nz3.a);
  float farF = smoothstep(180.0, 600.0, dist);
  float scA = smoothstep(0.62, 0.74, nz3.r * 0.55 + nz2.b * 0.45 + vColor.r * 0.42 - farF * 0.05);
  scA = mix(scA, smoothstep(0.35, 0.8, vColor.r + (nz2.b - 0.5) * 0.6), farF);
  vec3 scrubC = mix(vec3(0.026, 0.042, 0.02), vec3(0.045, 0.058, 0.028), nz4.g) * (0.8 + 0.4 * nz3.b);
  float flt = 1.0 - smoothstep(0.22, 0.42, slope);
  vec3 c = mix(grass, scrubC, scA * flt);
  // sand: low flat ground over the sea, and the dunes (vColor.g); wet by the water
  float lowF = 1.0 - smoothstep(0.1, 0.24, slope);
  float beach = max(1.0 - smoothstep(2.0, 3.4, h + 1.1 * (nz2.b - 0.5)), vColor.g * smoothstep(0.3, 0.7, nz2.r + vColor.g * 0.4)) * lowF;
  vec3 sand = vec3(0.52, 0.44, 0.3) * (0.88 + 0.2 * nz3.g) * (0.92 + 0.12 * nz.b);
  float wetS = 1.0 - smoothstep(0.12, 0.9, h + 0.25 * (nz3.r - 0.5));
  // rock: pale limestone in bands by height, dark and wet in the splash zone
  float wy = h + 5.0 * (nz2.g - 0.5) + 2.0 * (nz3.b - 0.5);
  float band = wy / (5.0 + 3.0 * nz.a), bh = pvHash(vec2(floor(band), 5.3));
  vec3 rc = bh < 0.3 ? vec3(0.42, 0.36, 0.27) : bh < 0.6 ? vec3(0.5, 0.44, 0.34) : bh < 0.85 ? vec3(0.38, 0.34, 0.28) : vec3(0.56, 0.5, 0.39);
  rc = mix(rc, vec3(0.47, 0.41, 0.31), 0.45 * smoothstep(0.2, 0.0, abs(fract(band) - 0.5) - 0.3));
  rc *= (0.78 + 0.34 * nz3.a) * (0.85 + 0.3 * nz4.b);
  // streaks down the faces, and broad patches over them (noise in the face's own plane: the
  // ground's xz noise barely changes up a cliff), dark seams between the beds
  vec2 fc = vec2(P.x + P.z, P.y);
  rc *= 0.82 + 0.3 * texture2D(uNoise, vec2(fc.x, fc.y * 0.08) * (1.0 / 9.0)).g;
  vec4 fm = texture2D(uNoise, vec2(fc.x, fc.y * 1.6) * (1.0 / 90.0) + 0.21);
  rc *= 0.72 + 0.56 * fm.r;
  rc = mix(rc, rc * vec3(1.1, 0.97, 0.82), smoothstep(0.35, 0.75, fm.g));
  float bw = fwidth(band);
  rc *= 1.0 - 0.4 * (1.0 - smoothstep(0.0, 0.07 + bw, fract(band))) * (1.0 - smoothstep(0.08, 0.3, bw));
  float rk = smoothstep(0.27, 0.42, slope + 0.16 * (nz3.r - 0.5) + 0.08 * (nz2.b - 0.5) + vColor.b * 0.2);
  vec3 soil = vec3(0.2, 0.15, 0.1) * (0.8 + 0.4 * nz4.r);
#if PV_Q > 0
  vec3 pdx = dFdx(P), pdy = dFdy(P);
  if (uPz > 0.5 && dist < 900.0) {
    float fade = 1.0 - smoothstep(500.0, 900.0, dist);
    vec2 g = P.xz * (1.0 / 3.2);
    vec3 det = pvDet(textureGrad(uPzC, vec3(g, ${ZL('forest_grass')}), pdx.xz / 3.2, pdy.xz / 3.2).rgb, pvMean(${ZL('forest_grass')}), 0.8, 0.3);
    if (uOk > 0.5) det = mix(det, pvDet(textureGrad(uOkC5, vec3(P.xz * (1.0 / 4.0), 2.0), pdx.xz / 4.0, pdy.xz / 4.0).rgb, vec3(0.32, 0.27, 0.18), 1.0, 0.45), dry);
    c *= mix(vec3(1.0), det, fade);
    vec3 sd = textureGrad(uPzC, vec3(P.xz * (1.0 / 4.0), ${ZL('coast_sand')}), pdx.xz / 4.0, pdy.xz / 4.0).rgb;
    sand *= mix(vec3(1.0), pvDet(sd, pvMean(${ZL('coast_sand')}), 1.0, 0.4), fade);
    if (rk > 0.0) {
      // the cliff photo at two scales, one over the other, so neither's repeat shows
      vec2 rx = vec2(P.z, P.y), rz = vec2(P.x, P.y);
      float wx = abs(n.x) / (abs(n.x) + abs(n.z) + 1e-4);
      vec3 rcd = mix(textureGrad(uPzC, vec3(rz / 6.0, ${ZL('coast_cliff')}), pdx.xy / 6.0, pdy.xy / 6.0).rgb, textureGrad(uPzC, vec3(rx / 6.0, ${ZL('coast_cliff')}), pdx.zy / 6.0, pdy.zy / 6.0).rgb, wx);
      vec3 rcb = mix(textureGrad(uPzC, vec3(rz / 27.0 + 0.37, ${ZL('coast_cliff')}), pdx.xy / 27.0, pdy.xy / 27.0).rgb, textureGrad(uPzC, vec3(rx / 27.0 + 0.61, ${ZL('coast_cliff')}), pdx.zy / 27.0, pdy.zy / 27.0).rgb, wx);
      float nearR = 1.0 - smoothstep(90.0, 320.0, dist);
      rc *= mix(vec3(1.0), pvDet(rcd, pvMean(${ZL('coast_cliff')}), 1.1, 0.25), fade * (0.35 + 0.65 * nearR));
      rc *= mix(vec3(1.0), pvDet(rcb, pvMean(${ZL('coast_cliff')}), 1.15, 0.25), fade);
    }
    vec3 so = textureGrad(uPzC, vec3(P.xz * 0.45 + P.y * 0.2, ${ZL('forest_soil')}), pdx.xz * 0.45, pdy.xz * 0.45).rgb;
    soil *= mix(vec3(1.0), pvDet(so, pvMean(${ZL('forest_soil')}), 1.0, 0.4), fade);
  }
#endif
  rc = mix(rc, vec3(0.07, 0.07, 0.065) * (0.8 + 0.4 * nz3.g), 0.8 * (1.0 - smoothstep(0.3, 3.2, h + 0.8 * (nz2.r - 0.5))));
  sand = mix(sand, sand * vec3(0.5, 0.52, 0.54), wetS);
  c = mix(c, sand, beach);
  c = mix(c, soil, vColor.b * (1.0 - rk) * 0.7);
  c = mix(c, rc, rk);
  // the shallows: between the sheet and sea level, light over sand, deepening into the sea's colour
  float dep = -h;
  float shw = smoothstep(-0.05, 0.05, dep);
  vec3 deepC = vec3(0.012, 0.045, 0.06) + uHzAway * vec3(0.03, 0.05, 0.06);
  vec3 shC = mix(vec3(0.1, 0.28, 0.26), vec3(0.03, 0.12, 0.13), smoothstep(0.1, 0.9, dep));
  shC = mix(shC, deepC, smoothstep(0.7, ${DS} - 0.05, dep));
  c = mix(c, shC, shw);
  pvShw = shw * smoothstep(0.05, ${DS} - 0.1, dep);
  // surf: the swash running up and back, lines of foam rolling in over the shallows
  float fp = max(fwidth(P.x), fwidth(P.z));
  float swash = 0.2 * sin(uTime * 0.7 + P.x * 0.043 + P.z * 0.027) + 0.1 * sin(uTime * 1.3 + P.z * 0.11 + nz2.r * 3.0);
  float lace = smoothstep(0.35, 0.75, nz4.a * 0.7 + nz3.b * 0.5);
  float fe = (1.0 - smoothstep(0.03, 0.16 + 0.12 * nz3.g, abs(h - swash))) * (0.55 + 0.45 * lace);
  float roll = fract(dep * 1.6 - uTime * 0.18 + nz2.a * 0.6);
  float crest = smoothstep(0.82, 0.97, roll) * smoothstep(0.0, 0.2, dep) * (1.0 - smoothstep(0.8, 1.35, dep)) * lace;
  float foam = clamp(max(fe * step(-0.1, swash - h + 0.15), crest), 0.0, 1.0) * (1.0 - smoothstep(0.4, 1.2, fp));
  c = mix(c, vec3(0.78, 0.8, 0.8), foam * 0.9);
  // rain: darker
  c *= 1.0 - 0.28 * uWet * (1.0 - shw);
  diffuseColor.rgb = c;
}
`;

// verge: uv.x the distance from the centreline: gravel to 7.4 m, then the dry grass
const COAST_VERGE = /* glsl */`
{
  float al = vPUv.x;
  vec4 m1 = texture2D(uNoise, vPW.xz * (1.0 / 37.0)), m3 = texture2D(uNoise, vPW.xz * (1.0 / 5.0) + 0.2);
  float dry = smoothstep(0.42, 0.78, texture2D(uNoise, vPW.xz * (1.0 / 330.0)).r * 0.6 + texture2D(uNoise, vPW.xz * (1.0 / 61.0) + 0.3).g * 0.5);
  vec3 grass = mix(vec3(0.072, 0.098, 0.036), vec3(0.2, 0.165, 0.08), dry * 0.85) * (0.8 + 0.4 * m3.g);
  vec3 gravel = vec3(0.24, 0.22, 0.19) * (0.75 + 0.5 * m3.r);
  float gw = 1.0 - smoothstep(7.0 + 0.6 * m1.g, 7.6 + 0.6 * m1.g, al);
  vec3 c = mix(grass, gravel, gw);
#if PV_Q > 0
  if (uPz > 0.5) {
    vec3 gc = texture(uPzC, vec3(vPW.xz * (1.0 / 3.2), ${ZL('forest_grass')})).rgb;
    c *= mix(pvDet(gc, pvMean(${ZL('forest_grass')}), 0.8, 0.3), vec3(1.0), gw);
  }
#endif
  c *= mix(1.0, 0.7, smoothstep(8.5, 10.5, al));
  c *= 1.0 - 0.3 * uWet;
  diffuseColor.rgb = c;
}
`;

// ---------------------------------------------------------------- the sea
// A sheet at -DS out to the horizon: wind ripples from the water normal map in three scales
// drifting, the sky in it, the sun's glitter, whitecaps in the wind and rain; it fades into the
// haze over its last kilometres, so its edge never shows against the sky.
const SEA_PARS = /* glsl */`
uniform sampler2D uWaterN;
uniform vec3 uCalm;
float pvFoamC;
`;
const SEA_NORMAL = /* glsl */`
{
  vec2 w = vPW.xz;
  float dist = length(vPW - cameraPosition);
  float t = uTime;
  vec2 n1 = texture2D(uWaterN, w * (1.0 / 41.0) + vec2(t * 0.011, t * 0.006)).xy * 2.0 - 1.0;
  vec2 n2 = texture2D(uWaterN, w * (1.0 / 13.0) + vec2(-t * 0.019, t * 0.015)).xy * 2.0 - 1.0;
  vec2 n3 = texture2D(uWaterN, w * (1.0 / 170.0) + vec2(t * 0.0035, -t * 0.0028)).xy * 2.0 - 1.0;
  float amp = (0.55 + 0.5 * uRain) * (1.0 - 0.65 * smoothstep(150.0, 1400.0, dist));
  vec2 g = (n1 * 0.55 + n2 * 0.3 * (1.0 - smoothstep(60.0, 400.0, dist)) + n3 * 0.9) * amp;
  vec3 nw = normalize(vec3(g.x, 1.0, g.y));
  normal = normalize((viewMatrix * vec4(nw, 0.0)).xyz);
  // whitecaps: sparse, more in the rain's wind
  vec4 fm = texture2D(uNoise, w * (1.0 / 23.0) + vec2(t * 0.01, 0.0));
  vec4 fm2 = texture2D(uNoise, w * (1.0 / 7.0) - vec2(0.0, t * 0.013));
  pvFoamC = smoothstep(0.87 - 0.12 * uRain, 0.98, fm.r * 0.75 + fm2.g * 0.35) * (1.0 - smoothstep(300.0, 900.0, dist));
  // none in the harbour's basin
  pvFoamC *= smoothstep(uCalm.z * 0.7, uCalm.z, length(w - uCalm.xy));
}
`;
const SEA_COLOR = /* glsl */`
{
  vec4 vn = texture2D(uNoise, vPW.xz * (1.0 / 900.0));
  diffuseColor.rgb = mix(vec3(0.006, 0.03, 0.045), vec3(0.01, 0.05, 0.06), vn.r) * (1.0 - 0.3 * uRain);
}
`;
const SEA_FOG = /* glsl */`
outgoingLight = mix(outgoingLight, vec3(0.6, 0.63, 0.64) * (0.04 + 0.96 * (1.0 - uNight)), pvFoamC * 0.7);
#ifdef USE_FOG
{
  float pvF = 1.0 - exp(-max(0.0, vFogDepth - fogNear) / max(1.0, fogFar - fogNear) * 0.95);
  float edge = smoothstep(2000.0, 3700.0, length(vPW.xz - cameraPosition.xz));
  outgoingLight = mix(outgoingLight, pvHaze(normalize(vPW - cameraPosition)), max(min(pvF, 0.82), edge));
}
#endif
`;

// ---------------------------------------------------------------- the zone kits' pieces
// vColor: the piece's colour (its material's times the baked vertex colour), a 1 where lit after dark.
// Rock: the coast's photo rock projected from the side it faces, dark and wet by the water.
const KROCK = /* glsl */`
#include <color_fragment>
{
  vec3 n = normalize(vPN);
  vec4 m3 = texture2D(uNoise, (vPW.xz + vPW.y) * (1.0 / 3.1));
#if PV_Q > 0
  if (uPz > 0.5) {
    vec2 rx = vec2(vPW.z, vPW.y) * (1.0 / 5.0), rz = vec2(vPW.x, vPW.y) * (1.0 / 5.0), ry = vPW.xz * (1.0 / 5.0);
    float ax = abs(n.x), ay = abs(n.y), az = abs(n.z), sw = ax + ay + az + 1e-4;
    vec3 tc = (texture(uPzC, vec3(rx, ${ZL('coast_rock')})).rgb * ax + texture(uPzC, vec3(ry, ${ZL('coast_rock')})).rgb * ay + texture(uPzC, vec3(rz, ${ZL('coast_rock')})).rgb * az) / sw;
    diffuseColor.rgb *= pvDet(tc, pvMean(${ZL('coast_rock')}), 1.1, 0.25);
  }
#endif
  diffuseColor.rgb *= 0.88 + 0.24 * m3.g;
  diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * 0.35, 1.0 - smoothstep(0.2, 2.6, vPW.y + 0.6 * (m3.r - 0.5)));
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

// The lighthouse's beam: a long cone, brightest at the lamp and along its axis (uv.x across the
// cone's width 0..1, uv.y along it), added to what lies behind.
const BEAM_VERT = /* glsl */`
uniform float fogNear, fogFar;
varying vec2 vUv;
varying float vF, vD, vA;
void main() {
  vUv = uv;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  // how square on the plane is seen: one of the two crossed planes seen edge on would draw a
  // hard bright line, so each fades as it turns edge on and the other carries the beam
  vA = abs(dot(normalize(normalMatrix * normal), normalize(-mv.xyz)));
  gl_Position = projectionMatrix * mv;
  float f = 1.0 - clamp((-mv.z - fogNear) / (fogFar - fogNear), 0.0, 1.0);
  vF = f * (2.0 - f);
  vD = -mv.z;
}`;
const BEAM_FRAG = /* glsl */`
uniform float uGain;
uniform vec3 uCol;
varying vec2 vUv;
varying float vF, vD, vA;
void main() {
  float across = 1.0 - abs(vUv.x * 2.0 - 1.0);
  float a = (pow(1.0 - vUv.y, 1.3) + 2.5 * pow(1.0 - vUv.y, 12.0)) * across * across;
  // (faded out close to the camera: from inside it the beam is a haze, not a wall)
  gl_FragColor = vec4(uCol * a * uGain * mix(0.4, 1.0, vF) * smoothstep(25.0, 140.0, vD) * smoothstep(0.06, 0.5, vA), 1.0);
}`;

// Replace the pass's land and verge with the coast's; add the sea, the kits' rock and plants, the
// beam. m: makeMaterials()'s set (passmats.js), changed in place.
export function makeCoastMaterials(m, tex, shared) {
  const P = (mat, key, opts) => pvPatch(mat, key, shared, opts);
  const off = (mat, f) => { mat.polygonOffset = true; mat.polygonOffsetFactor = f; mat.polygonOffsetUnits = f * 2; return mat; };
  m.land.dispose(); m.verge.dispose();
  m.land = P(new THREE.MeshLambertMaterial({ vertexColors: true }), 'cv-land', {
    pars: PZ_PARS + COAST_LAND_PARS,
    frag: [['#include <color_fragment>', ''], ['#include <map_fragment>', COAST_LAND], ['#include <emissivemap_fragment>', COAST_LAND_EMIT]],
  });
  m.verge = P(new THREE.MeshLambertMaterial({}), 'cv-verge', {
    pars: PZ_PARS, frag: [['#include <map_fragment>', COAST_VERGE]],
  });
  const uCalm = { value: new THREE.Vector3(0, 0, 0) };      // the harbour's basin: x, z, radius (coast.js sets it)
  m.sea = off(P(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.07, metalness: 0 }), 'cv-sea', {
    uniforms: { uWaterN: { value: tex.waterN }, uCalm }, pars: SEA_PARS, pools: false, haze: false,
    frag: [
      ['#include <normal_fragment_maps>', '#include <normal_fragment_maps>\n' + SEA_NORMAL],
      ['#include <color_fragment>', SEA_COLOR],
      // the moon's glitter softer than the sun's: a rougher sea after dark, so no hard sparks
      ['#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, 0.2, uNight);'],
      ['#include <lights_fragment_maps>', '#include <lights_fragment_maps>\n' + SKY_RADIANCE],
      ['#include <opaque_fragment>', SEA_FOG + '#include <opaque_fragment>'],
      ['#include <fog_fragment>', ''],
    ],
  }), 2);
  m.sea.userData.uCalm = uCalm;
  m.krock = P(new THREE.MeshLambertMaterial({ vertexColors: true }), 'cv-krock', { pars: PZ_PARS, frag: [['#include <color_fragment>', KROCK]] });
  m.kplant = P(new THREE.MeshLambertMaterial({ vertexColors: true }), 'cv-kplant', { frag: [['#include <color_fragment>', KPLANT], ['#include <emissivemap_fragment>', LIT_EMIT]] });
  m.beam = new THREE.ShaderMaterial({
    vertexShader: BEAM_VERT, fragmentShader: BEAM_FRAG,
    uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, { uGain: { value: 0 }, uCol: { value: new THREE.Color(1.0, 0.9, 0.7) } }]),
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: true, toneMapped: false, side: THREE.DoubleSide,
  });
  return m;
}

// The coast's made-up names for the sign atlas (passmats.js makeAtlas).
export const COAST_NAMES = {
  sponsors: ['COAST ATTACK', 'VOLTARA', 'KESTREL TYRES', 'MARINELLA FUEL', 'GRIPLINE', 'SALTWIND', 'AZZURRA MOBILE', 'SWERVE'],
  brand: 'COAST ATTACK',
  tunnel: ['GALLERIA CAPO VELA', '270 m'],
};
