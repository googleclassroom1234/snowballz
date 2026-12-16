// The street circuit's own materials (street.js), beside the ones every venue shares
// (passmats.js makeMaterials: road, concrete, metal, paint, signs, chevrons, water, glows): the
// city at night. Everything goes through passmats.js's pvPatch, so the air, the lamps' pools,
// the weather and the quality tiers work as on the other venues.
//
//   facade   the buildings' boxes: walls tinted per building, windows on a 3 m grid (1.5 m on
//            offices) lit at night floor by floor, shop fronts and sign bands on the ground storey
//   kit      the city's modelled building kit (buildings.js CityKit, assets/env/citykit.glb) near
//            the road, its pieces lit the same way; each piece gives way to the box at range
//   pave     pavements, plazas and the streets between the blocks (vColor.a: 0 asphalt, 1 slabs,
//            2 setts), dark and glossy in the rain
//   fence    the catch fences on the barriers (a wire mesh texture, alpha blended)
//   neon     the signs: additive, untouched by fog, bright enough to bloom
//   crowd    the fans in the grandstand, drawn on one card per row of seats
//
// Coloured light: the signs nearest the car (NNL, set by StreetWorld each quarter second; 4 on low) light
// the walls and the ground in their colours, and on a wet road each throws a long reflection
// toward the camera (a tight highlight on the film of water, stretched by the grazing view; not on low).
// The street lamps' own pools are passmats.js's (uLP); their reflections are added here too.
import * as THREE from 'three';
import { pvPatch, SKY_RADIANCE, NLP } from './passmats.js';

export const NNL = 8;                     // coloured lights in the shaders at once

export function neonUniforms() {
  const p = [], c = [];
  for (let i = 0; i < NNL; i++) { p.push(new THREE.Vector4(0, -1e4, 0, 0)); c.push(new THREE.Color(0, 0, 0)); }
  return { uNL: { value: p }, uNC: { value: c }, uNeonK: { value: 1 } };
}

// ---------------------------------------------------------------- coloured light
const NEON_PARS = /* glsl */`
uniform vec4 uNL[${NNL}];
uniform vec3 uNC[${NNL}];
uniform float uNeonK;
// diffuse light on a surface at P (world), normal n (world)
#if PV_Q > 0
#define ST_NL ${NNL}
#else
#define ST_NL 4
#endif
vec3 stNeonD(vec3 P, vec3 n) {
  vec3 acc = vec3(0.0);
  for (int i = 0; i < ST_NL; i++) {
    vec3 d = uNL[i].xyz - P;
    float q = dot(d, d);
    float w = uNL[i].w * clamp(dot(n, d) * inversesqrt(q + 1e-4) * 0.75 + 0.25, 0.0, 1.0) / (1.0 + q * 0.11);
    acc += uNC[i] * w;
  }
  return acc * uNeonK;
}
// the lights' reflections on a glossy surface: view vector V (to the eye), roughness r
vec3 stNeonS(vec3 P, vec3 n, vec3 V, float r) {
#if PV_Q == 0
  return vec3(0.0);               // low: no coloured reflections
#endif
  vec3 R = reflect(-V, n), acc = vec3(0.0);
  float sh = clamp(2.0 / max(r * r, 0.0025) - 2.0, 4.0, 900.0), nk = (sh + 8.0) / 25.0;
  for (int i = 0; i < ${NNL}; i++) {
    vec3 d = uNL[i].xyz - P;
    float q = dot(d, d);
    float s = pow(max(dot(R, d * inversesqrt(q + 1e-4)), 0.0), sh) * nk;
    acc += uNC[i] * (uNL[i].w * s / (1.0 + q * 0.004));
  }
  // the street lamps nearest the car (passmats.js uLP, x z 1/r2 gain), 7 m up
  for (int i = 0; i < 6; i++) {
    vec3 d = vec3(uLP[i].x, P.y + 7.0, uLP[i].y) - P;
    float q = dot(d, d);
    float s = pow(max(dot(R, d * inversesqrt(q + 1e-4)), 0.0), sh) * nk;
    acc += uLampC * (uLP[i].w * s * 1.6 / (1.0 + q * 0.004));
  }
  return min(acc * uNeonK, vec3(6.0));
}
`;

// The road: its pools of coloured light, and on the wet film their reflections.
export function patchRoad(mat, shared) {
  const ob = mat.onBeforeCompile;
  mat.onBeforeCompile = (sh, r) => {
    ob(sh, r);
    Object.assign(sh.uniforms, shared);
    sh.fragmentShader = sh.fragmentShader
      .replace('void main() {', NEON_PARS + '\nvoid main() {')
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
{
  // the surface's own normal, not the rain's ripples: those would break each streak into sparks
  vec3 nW = normalize(mix(normalize(vPN), inverseTransformDirection(normal, viewMatrix), 0.25)), V = normalize(cameraPosition - vPW);
  totalEmissiveRadiance += diffuseColor.rgb * stNeonD(vPW, nW) * 0.7;
  float wetS = max(pvFilm, 0.12 * uNight);
  totalEmissiveRadiance += stNeonS(vPW, nW, V, max(pvRough, 0.11)) * (0.04 + 0.96 * pow(1.0 - max(dot(nW, V), 0.0), 4.0)) * wetS * 1.4;
}`);
  };
  mat.customProgramCacheKey = () => 'st-road';
  return mat;
}

// A Lambert material lit by the coloured lights too (concrete, metal, paint).
export function patchNeonDiffuse(mat, shared, key) {
  const ob = mat.onBeforeCompile;
  mat.onBeforeCompile = (sh, r) => {
    ob(sh, r);
    Object.assign(sh.uniforms, shared);
    sh.fragmentShader = sh.fragmentShader
      .replace('void main() {', NEON_PARS + '\nvoid main() {')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += diffuseColor.rgb * stNeonD(vPW, normalize(vPN));');
  };
  mat.customProgramCacheKey = () => key;
  return mat;
}

// ---------------------------------------------------------------- windows
// One window's light: cell (bay, floor) of a building with seed k, residential (1) or office (0).
// rgb the colour, a 1 lit. Floors come in busier and quieter bands; offices light whole runs.
const WIN_GLSL = /* glsl */`
float stH(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
vec4 stWin(vec2 cell, float k, float resi) {
  float band = stH(vec2(floor(cell.y / 3.0), k * 17.0));
  float rate = mix(0.18, 0.62, band) * mix(1.0, 0.85, resi);
  vec2 id = resi > 0.5 ? cell : vec2(floor(cell.x / 4.0), cell.y);
  float h = stH(id + k * 31.7), h2 = stH(id * 1.7 + k * 5.3);
  vec3 col = h2 < 0.55 ? vec3(1.0, 0.72, 0.42) : h2 < 0.85 ? vec3(0.95, 0.9, 0.8) : h2 < 0.95 ? vec3(0.62, 0.78, 1.0) : vec3(0.55, 0.65, 1.0);
  col *= 0.55 + 0.9 * stH(id * 3.1 + k);
  return vec4(col, step(h, rate));
}
`;

// ---------------------------------------------------------------- the building boxes
// vColor: rgb the wall's tint, a style (integer: 0 flats, 1 offices, 2 tower, 3 warehouse) plus
// the seed (fraction). uv: (metres along the face, metres up from the street). Roofs: normal up.
const FACADE_MAIN = /* glsl */`
{
  float sty = floor(vColor.a), k = fract(vColor.a);
  vec3 n = normalize(vPN);
  vec3 alb = vColor.rgb;
  vec3 em = vec3(0.0);
  float glassF = 0.0;
  if (n.y > 0.6) {
    alb = vec3(0.05, 0.05, 0.055) * (0.8 + 0.4 * stH(floor(vPW.xz / 6.0)));
  } else {
    vec2 fp = vPUv;
    float off = step(0.5, sty) * step(sty, 2.5), resi = 1.0 - off;
    float cw = off > 0.5 ? 1.5 : 3.0;
    vec2 fw = max(fwidth(fp), vec2(1e-4));
    if (fp.y < 4.5) {
      // the ground storey: shop fronts with their light, a sign band over them
      float bay = floor(fp.x / 3.0), fx = fract(fp.x / 3.0);
      float hb = stH(vec2(bay, k * 13.0));
      float win = smoothstep(0.08, 0.08 + fw.x / 3.0 * 1.5, fx) * smoothstep(0.92, 0.92 - fw.x / 3.0 * 1.5, fx) * smoothstep(0.25, 0.3, fp.y) * smoothstep(3.35, 3.3, fp.y);
      vec3 shop = hb < 0.32 ? vec3(1.0, 0.74, 0.48) : hb < 0.45 ? vec3(0.85, 0.9, 1.0) : hb < 0.53 ? vec3(1.0, 0.45, 0.6) : hb < 0.6 ? vec3(0.5, 0.95, 0.85) : vec3(0.0);
      float lit = step(hb, 0.6) * (sty > 2.5 ? 0.25 : 1.0);
      em += shop * win * lit * 0.8;
      alb = mix(alb, vec3(0.02), win);
      glassF = win;
      float band = smoothstep(3.55, 3.6, fp.y) * smoothstep(4.3, 4.25, fp.y);
      float hs = stH(vec2(bay, k * 7.0));
      vec3 sc = hs < 0.6 ? vec3(1.0, 0.86, 0.66) : hs < 0.8 ? vec3(1.0, 0.45, 0.65) : vec3(0.45, 0.85, 1.0);
      float glyph = step(0.25, stH(vec2(floor(fp.x * 0.7), k * 3.0))) * step(0.45, stH(vec2(floor(fp.x * 6.0), floor(fp.y * 4.5) + k * 3.0)));
      em += sc * band * step(0.7, hb) * 0.3 * (1.0 - 0.45 * glyph * (1.0 - smoothstep(0.05, 0.12, fw.x)));
    } else {
      vec2 cf = vec2(fp.x / cw, (fp.y - 4.5) / 3.0), cell = floor(cf), f = fract(cf);
      vec4 w = stWin(cell, k, resi);
      // Flats and warehouses take the kit's window (buildings.js, 3 m bays): a 1.1 by 1.9 m opening
      // in a pale surround with a sill, glazing bars, curtains in some; offices a band of glass.
      vec2 lo = resi > 0.5 ? vec2(0.315, 0.17) : vec2(0.06, 0.12), hi = resi > 0.5 ? vec2(0.685, 0.80) : vec2(0.94, 0.88);
      vec2 e = fw / vec2(cw, 3.0) * 1.2;
      float win = smoothstep(lo.x, lo.x + e.x, f.x) * smoothstep(hi.x, hi.x - e.x, f.x) * smoothstep(lo.y, lo.y + e.y, f.y) * smoothstep(hi.y, hi.y - e.y, f.y);
      // far off a window is smaller than a pixel: its average instead
      float far = smoothstep(0.35, 0.9, max(e.x, e.y));
      // fine parts (bars, surrounds) go before the window does: under about two pixels
      float fine = 1.0 - smoothstep(0.06, 0.16, max(e.x, e.y));
      float cover = (hi.x - lo.x) * (hi.y - lo.y);
      vec3 avg = vec3(0.85, 0.68, 0.48) * mix(0.18, 0.62, stH(vec2(floor(cell.y / 3.0), k * 17.0))) * 0.9;
      vec3 room = w.rgb * w.a;
      if (resi > 0.5) {
        vec2 wl = (f - lo) / (hi - lo);                       // 0..1 across the opening
        // the light falls off from the ceiling lamp toward the sill; curtains drawn to the sides in some
        float hc = stH(cell * 2.3 + k * 9.1);
        float cur = hc < 0.45 ? smoothstep(0.24, 0.24 - e.x * 3.0, wl.x) + smoothstep(0.76, 0.76 + e.x * 3.0, wl.x) : hc < 0.6 ? smoothstep(0.55, 0.55 + e.y * 3.0, wl.y) : 0.0;
        room *= (0.55 + 0.6 * wl.y) * mix(1.0, 0.35, cur * fine);
        // glazing bars: a mullion and a transom at two thirds (dark frame against the light)
        float bar = max(1.0 - smoothstep(0.0, 0.035 + e.x * 2.0, abs(wl.x - 0.5)), 1.0 - smoothstep(0.0, 0.022 + e.y * 2.0, abs(wl.y - 0.66)));
        win *= 1.0 - 0.85 * bar * fine;
        // the surround and the sill, in a stone paler than the wall
        float sx = 0.035, sy = 0.03;
        float sur = smoothstep(lo.x - sx, lo.x - sx + e.x, f.x) * smoothstep(hi.x + sx, hi.x + sx - e.x, f.x) * smoothstep(lo.y - sy * 1.6, lo.y - sy * 1.6 + e.y, f.y) * smoothstep(hi.y + sy, hi.y + sy - e.y, f.y);
        float sill = smoothstep(lo.x - sx * 1.8, lo.x - sx * 1.8 + e.x, f.x) * smoothstep(hi.x + sx * 1.8, hi.x + sx * 1.8 - e.x, f.x) * smoothstep(lo.y - sy * 2.2, lo.y - sy * 2.2 + e.y, f.y) * smoothstep(lo.y - sy * 0.6, lo.y - sy * 0.6 - e.y, f.y);
        float stone = max(sur, sill) * (1.0 - win) * fine;
        alb = mix(alb, mix(alb, vec3(0.62, 0.58, 0.52), 0.65) * (1.0 - 0.25 * sill * (1.0 - sur)), stone);
        // a string course along each floor and the wall darker under the sills
        alb *= 1.0 + 0.16 * (smoothstep(0.0, e.y + 0.005, f.y) * smoothstep(0.05, 0.05 - e.y, f.y)) * fine;
        alb *= 1.0 - 0.12 * smoothstep(lo.y - 0.02, lo.y - 0.25, f.y) * smoothstep(lo.x - 0.05, lo.x + 0.05, f.x) * smoothstep(hi.x + 0.05, hi.x - 0.05, f.x) * fine;
      }
      em += mix(room * win, avg * cover, far) * (sty > 2.5 ? 0.3 : 1.0);
      glassF = mix(win, cover, far);
      alb = mix(alb, off > 0.5 ? vec3(0.025, 0.03, 0.04) : vec3(0.015), glassF);
      // the floor slabs on offices and towers: a line every storey
      alb *= 1.0 - off * 0.35 * smoothstep(0.92, 0.97, f.y) * (1.0 - far);
    }
  }
  stGlass = glassF;
  stUp = vPUv.y;
  diffuseColor.rgb = alb * 0.75 * (1.0 - 0.25 * uWet);
  stEmit = em * uNight;
}
`;

// ---------------------------------------------------------------- the building kit
// buildings.js CityKit's vertex data: kc the material colour and role, km roughness and
// metalness, uv1 the window tag (1 - v: 1 a window, 0.5 a shop, 0 none; x the slot); per
// placement hsk the tint and seed, hsk2 (metres along the face, metres up, style).
const KIT_VERT = [
  ['void main() {', `attribute vec4 kc, hsk, hsk2;
attribute vec2 km;
#ifndef USE_UV1
attribute vec2 uv1;
#endif
uniform float uKitR;
varying vec4 vKC, vKS, vKF;
varying vec3 vKW;
void main() {`],
  ['#include <uv_vertex>', `#include <uv_vertex>
vKC = kc; vKS = hsk;
#ifdef USE_INSTANCING
vec3 kIp = instanceMatrix[3].xyz;
#else
vec3 kIp = vec3(0.0);
#endif
vKF = vec4(position.x + hsk2.x, position.y + hsk2.y, hsk2.z, position.y + hsk2.y);
vKW = vec3(1.0 - uv1.y, fract(sin(dot(kIp.xz, vec2(12.9898, 78.233)) + uv1.x * 17.31 + hsk.w * 43.7) * 43758.5453),
  fract(sin(floor(hsk2.y / 3.0 + 0.2) * 7.13 + hsk.w * 91.7) * 43758.5453));`],
  // the last 40 m of the range: piece by piece the kit gives way to the box behind it
  ['#include <project_vertex>', `#include <project_vertex>
{
  vec3 kw = (modelMatrix * vec4(kIp, 1.0)).xyz;
  float kh = fract(sin(dot(kw.xz, vec2(41.37, 17.93))) * 24634.63);
  if (distance(kw, cameraPosition) > uKitR - 40.0 * kh) gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
}`],
];
const KIT_MAIN = /* glsl */`
{
  float role = floor(vKC.a + 0.5), sty = floor(vKF.z + 0.5), k = fract(vKS.w * 7.31);
  vec3 alb = vKC.rgb, em = vec3(0.0);
  float glassF = 0.0;
  if (role < 0.5) alb = vKS.rgb;
  else if (role < 1.5) { alb = vec3(0.025, 0.03, 0.035); glassF = 1.0; }   // an office's spandrel: dark glass
  else if (role < 2.5) alb = vKS.rgb * 0.7;
  else if (role < 3.5) alb = vec3(0.32, 0.31, 0.29);
  else if (role < 4.5) alb = stH(vec2(vKS.w, 21.0)) < 0.5 ? vec3(0.05) : vec3(0.42, 0.42, 0.4);
  else if (role < 6.5) {
    float tag = vKW.x, resi = abs(sty - 1.0) < 0.5 ? 0.0 : 1.0;
    vec3 room = vec3(0.0);
    if (tag > 0.25 && tag < 0.75) {
      float hb = vKW.y;
      room = (hb < 0.32 ? vec3(1.0, 0.74, 0.48) : hb < 0.45 ? vec3(0.85, 0.9, 1.0) : hb < 0.53 ? vec3(1.0, 0.45, 0.6) : hb < 0.6 ? vec3(0.5, 0.95, 0.85) : vec3(0.03)) * 0.8;
    } else if (tag >= 0.75) {
      float cw = resi > 0.5 ? 3.0 : 1.5;
      vec4 w = stWin(floor(vec2(vKF.x / cw, (vKF.w - 4.5) / 3.0)), k, resi);
      room = w.rgb * w.a;
    }
    alb = role < 5.5 ? vec3(0.015, 0.018, 0.022) : vec3(0.04);
    em = room * (role < 5.5 ? 1.0 : 0.6);
    glassF = role < 5.5 ? 1.0 : 0.0;
  }
  else if (role < 7.5) alb = vec3(0.06);
  else if (role < 8.5) alb = vec3(0.25, 0.24, 0.22);
  else if (role < 9.5) {
    float h = fract(vKW.y * 5.31);
    alb = h < 0.2 ? vec3(0.4, 0.05, 0.04) : h < 0.4 ? vec3(0.06, 0.22, 0.12) : h < 0.6 ? vec3(0.05, 0.1, 0.25) : h < 0.8 ? vec3(0.45, 0.28, 0.05) : vec3(0.28, 0.06, 0.15);
  } else if (role < 10.5) {
    // the shop's sign band: dark, some lit with letters
    float h = fract(vKW.y * 3.17);
    // a lightbox: the panel lit, its lettering dark (cells of 0.16 by 0.22 m, in words)
    float word = step(0.25, stH(vec2(floor(vKF.x * 0.7), vKS.w * 13.0)));
    float glyph = word * step(0.45, stH(vec2(floor(vKF.x * 6.0), floor(vKF.w * 4.5) + vKS.w * 13.0)));
    // the letters fade out once a cell is under about three pixels (no blocky noise far off)
    glyph *= 1.0 - smoothstep(0.05, 0.12, fwidth(vKF.x));
    alb = vec3(0.05);
    em += (h < 0.7 ? vec3(1.0, 0.86, 0.66) : h < 0.82 ? vec3(1.0, 0.45, 0.65) : h < 0.92 ? vec3(0.45, 0.85, 1.0) : vec3(0.6, 1.0, 0.7)) * 0.32 * step(0.55, h) * (1.0 - 0.45 * glyph);
  } else alb = vec3(0.2, 0.21, 0.22);
  stGlass = glassF;
  stUp = vKF.w;
  diffuseColor.rgb = alb * 0.75 * (1.0 - 0.25 * uWet);
  stEmit = em * uNight;
}
`;
const ST_PARS = /* glsl */`
float stGlass, stUp;
vec3 stEmit;
`;
// glass mirrors the sky (dimly at night) and the signs' light; the emission on top
const ST_EMIT = /* glsl */`#include <emissivemap_fragment>
{
  vec3 n = normalize(vPN), V = normalize(cameraPosition - vPW);
  float F = 0.04 + 0.96 * pow(1.0 - max(dot(n, V), 0.0), 5.0);
  totalEmissiveRadiance += stEmit + pvSkyRad(reflect(-V, n), 0.1) * F * stGlass * 0.8;
  totalEmissiveRadiance += diffuseColor.rgb * stNeonD(vPW, n) + stNeonS(vPW, n, V, 0.12) * F * stGlass * 0.5;
  // the street lamps' light: the lower storeys only (the pools are reckoned on the ground's plan)
  if (uLampC.r > 0.0) {
    vec2 pl = pvPools();
    totalEmissiveRadiance += diffuseColor.rgb * uLampC * (0.02 + (pl.x * 0.6 + 0.16 * pl.y) * (1.0 - smoothstep(3.0, 13.0, stUp)));
  }
}
`;

// ---------------------------------------------------------------- the grandstand's crowd
// One card per row of seats (street.js _buildGrandstand), the fans drawn in the shader from
// vPUv (x metres along the row, each row from an offset of its own; y metres up from the seat).
// A fan is a torso, a neck and a head (some with a cap, some standing, a few with an arm up),
// each a signed distance turned into coverage over the pixel; past about 5 cm a pixel the card
// turns into the crowd's average (a band of shirts and heads), so it does not shimmer. After
// dark the stand's lamps light them (the pools) and the odd phone screen glows. After the
// oval's crowd (oval.js PEOPLE_MAIN), made smaller for one stand.
const CROWD_MAIN = /* glsl */`
{
  const float SEAT = 0.55;
  float u = vPUv.x, v = vPUv.y;
  float px = max(max(fwidth(u), fwidth(v)), 1e-4);
  float si = floor(u / SEAT), x = (fract(u / SEAT) - 0.5) * SEAT, h = stH(vec2(si, 3.7));
  float occ = step(h, 0.88) * step(0.5, mod(si, 19.0));            // empty seats, an aisle every 19th
  float k = floor(fract(h * 23.3) * 10.0);
  vec3 shirt = k < 1.0 ? vec3(0.6, 0.58, 0.55) : k < 2.0 ? vec3(0.45, 0.05, 0.04) : k < 3.0 ? vec3(0.02, 0.05, 0.18) : k < 4.0 ? vec3(0.03, 0.03, 0.035)
    : k < 5.0 ? vec3(0.7, 0.34, 0.04) : k < 6.0 ? vec3(0.04, 0.18, 0.07) : k < 7.0 ? vec3(0.85, 0.85, 0.83) : k < 8.0 ? vec3(0.09, 0.25, 0.58) : k < 9.0 ? vec3(0.24, 0.03, 0.15) : vec3(0.16, 0.17, 0.19);
  float t = smoothstep(0.035, 0.08, px);
  float st = step(fract(h * 13.1), 0.1), arm = step(fract(h * 7.7), 0.06);
  vec3 col = shirt;
  float a = 0.0;
  if (t < 0.999 && occ > 0.5) {
    float xb = x + (fract(h * 61.3) - 0.5) * 0.06;
    float shY = 0.58 + 0.07 * fract(h * 5.1) + 0.32 * st, bw = 0.16 + 0.05 * fract(h * 3.3), hr = 0.095 + 0.012 * fract(h * 9.7);
    float hy = shY + hr + 0.07;
    vec2 q = abs(vec2(xb, v - shY * 0.5)) - vec2(bw, shY * 0.5) + 0.07;
    float dT = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - 0.07;
    float dN = max(abs(xb) - 0.045, abs(v - shY - 0.04) - 0.07);
    float dH = length(vec2(xb, (v - hy) * 0.88)) - hr;
    vec2 pa = vec2(abs(xb), v) - vec2(bw - 0.04, shY - 0.06), ba = vec2(0.1, 0.42);
    float dA = arm > 0.5 ? length(pa - ba * clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0)) - 0.04 : 1e3;
    float cT = clamp(0.5 - dT / px, 0.0, 1.0), cH = clamp(0.5 - min(dH, dN) / px, 0.0, 1.0), cA = clamp(0.5 - dA / px, 0.0, 1.0);
    vec3 skin = mix(vec3(0.6, 0.38, 0.25), vec3(0.16, 0.08, 0.045), fract(h * 41.3));
    float hs = fract(h * 17.9);
    vec3 hair = hs < 0.18 ? shirt * 0.85 : hs < 0.5 ? vec3(0.025, 0.02, 0.015) : hs < 0.75 ? vec3(0.1, 0.06, 0.03) : hs < 0.88 ? vec3(0.4, 0.29, 0.13) : vec3(0.33, 0.32, 0.3);
    vec3 headC = mix(skin, hair, gl_FrontFacing ? smoothstep(hy + hr * 0.1, hy + hr * 0.45, v) : smoothstep(hy - hr * 0.75, hy - hr * 0.45, v));
    col = shirt * mix(0.55, 1.0, smoothstep(0.0, shY, v));
    col = mix(col, skin, cA * step(shY + 0.1, v));
    col = mix(col, headC, cH);
    a = max(max(cT, cH), cA);
  }
  if (t > 0.001) {
    float fv = stH(vec2(floor(u / 1.6), 5.3));
    vec3 avg = vec3(0.2, 0.17, 0.15) * (0.7 + 0.6 * fv);
    col = mix(col, avg * mix(0.6, 1.0, smoothstep(0.0, 0.7, v)), t);
    a = mix(a, (1.0 - smoothstep(0.82, 1.0, v)) * step(0.5, mod(si, 19.0)), t);
  }
  if (a < 0.5) discard;
  diffuseColor.rgb = col * 0.8;
  // a phone screen now and then, and the stand's spill light so the crowd reads from the track
  float ph = step(0.993, stH(vec2(si, floor(uTime * 0.7) + 9.0))) * occ * (1.0 - t);
  stEmit = (col * 0.05 + vec3(0.7, 0.8, 1.0) * ph * (1.0 - smoothstep(0.0, 0.05, length(vec2(x - 0.05, v - 0.5))))) * uNight;
}
`;
const CROWD_EMIT = /* glsl */`#include <emissivemap_fragment>
totalEmissiveRadiance += stEmit;
`;

// ---------------------------------------------------------------- the pavements and streets
const PAVE_MAIN = /* glsl */`
{
  float kind = floor(vColor.a + 0.5);
  vec2 P = vPW.xz;
  vec4 m1 = texture2D(uNoise, P * (1.0 / 23.0)), m3 = texture2D(uNoise, P * (1.0 / 3.7) + 0.4);
  vec2 fw = max(fwidth(P), vec2(1e-4));
  vec3 c;
  float rough = 0.85;
  if (kind < 0.5) {
    c = vec3(0.07, 0.07, 0.072) * (0.8 + 0.4 * m1.r) * (0.9 + 0.2 * m3.g);
  } else {
    float sz = kind < 1.5 ? 0.6 : 0.2;
    vec2 g = P / sz;
    g.x += step(0.5, fract(g.y * 0.5)) * 0.5;
    vec2 f = abs(fract(g) - 0.5), e = fw / sz;
    float joint = 1.0 - smoothstep(0.5 - e.x * 1.5, 0.5 - e.x * 0.5, f.x) * 0.0;
    joint = max(smoothstep(0.47 - e.x, 0.5, f.x), smoothstep(0.47 - e.y, 0.5, f.y)) * (1.0 - smoothstep(0.2, 0.5, max(e.x, e.y)));
    float tone = 0.85 + 0.3 * stH(floor(g));
    c = (kind < 1.5 ? vec3(0.2, 0.195, 0.185) : vec3(0.16, 0.15, 0.14)) * tone * (0.85 + 0.3 * m3.r);
    c *= 1.0 - 0.45 * joint;
    rough = 0.8;
  }
  c *= vColor.rgb;
  float film = smoothstep(0.05, 0.4, uWet) * (0.6 + 0.4 * m1.g);
  c *= 1.0 - 0.3 * film;
  stRough = mix(rough, 0.12, film);
  stFilm = film;
  diffuseColor.rgb = c;
}
`;
const PAVE_PARS = /* glsl */`
float stRough, stFilm;
`;
const PAVE_EMIT = /* glsl */`#include <emissivemap_fragment>
{
  vec3 n = normalize(vPN), V = normalize(cameraPosition - vPW);
  totalEmissiveRadiance += diffuseColor.rgb * stNeonD(vPW, n);
  totalEmissiveRadiance += stNeonS(vPW, n, V, max(stRough, 0.06)) * (0.04 + 0.96 * pow(1.0 - max(dot(n, V), 0.0), 4.0)) * max(stFilm, 0.1 * uNight) * 1.2;
}
`;

// The bay at night: the signs' and lamps' reflections near, and across the water the city's
// lights as streaks running toward the eye, one per narrow wedge of bearing from the camera
// (some wedges lit), broken up by the ripples.
const WATER_EMIT = /* glsl */`#include <emissivemap_fragment>
{
  vec3 nW = inverseTransformDirection(normal, viewMatrix), V = normalize(cameraPosition - vPW);
  float F = 0.04 + 0.96 * pow(1.0 - max(dot(nW, V), 0.0), 5.0);
  totalEmissiveRadiance += stNeonS(vPW, nW, V, 0.08) * F * 2.0;
  vec2 dv = vPW.xz - cameraPosition.xz;
  float dist = length(dv);
  vec2 hd = dv / max(dist, 1e-3);
  float wedge = floor(atan(hd.y, hd.x) * 240.0);
  float h1 = stH(vec2(wedge, 3.0)), h2 = stH(vec2(wedge, 7.0));
  float rip = texture2D(uNoise, vec2(dot(vPW.xz, vec2(-hd.y, hd.x)) * 0.09, dist * 0.015 - uTime * 0.04)).r;
  float on = step(0.6, h1) * smoothstep(0.4, 0.8, rip) * smoothstep(60.0, 220.0, dist);
  vec3 lc = h2 < 0.55 ? vec3(1.0, 0.72, 0.42) : h2 < 0.8 ? vec3(0.85, 0.88, 1.0) : h2 < 0.9 ? vec3(1.0, 0.3, 0.6) : vec3(0.3, 0.85, 1.0);
  // streaks are a grazing-angle sight: strong from the road, gone when looking down on the bay
  totalEmissiveRadiance += lc * on * F * F * 0.7 * uNight * (0.6 + 0.4 * h2);
}
`;
export function patchWater(mat, shared) {
  const ob = mat.onBeforeCompile;
  mat.onBeforeCompile = (sh, r) => {
    ob(sh, r);
    Object.assign(sh.uniforms, shared);
    sh.fragmentShader = sh.fragmentShader
      .replace('void main() {', NEON_PARS + WIN_GLSL + '\nvoid main() {')
      .replace('#include <emissivemap_fragment>', WATER_EMIT);
  };
  mat.customProgramCacheKey = () => 'st-water';
  return mat;
}

// ---------------------------------------------------------------- textures
// A wire mesh for the catch fences: diamonds of wire on clear, 0.12 m across a cell.
function fenceTexture() {
  const s = 64, c = document.createElement('canvas');
  c.width = s; c.height = s;
  const g = c.getContext('2d');
  g.clearRect(0, 0, s, s);
  g.strokeStyle = 'rgba(200,205,210,1)'; g.lineWidth = 3.2;
  g.beginPath();
  g.moveTo(0, 0); g.lineTo(s, s); g.moveTo(s, 0); g.lineTo(0, s);
  g.moveTo(-s / 2, s / 2); g.lineTo(s / 2, -s / 2); g.moveTo(s / 2, s * 1.5); g.lineTo(s * 1.5, s / 2);
  g.moveTo(-s / 2, s / 2); g.lineTo(s / 2, s * 1.5); g.moveTo(s / 2, -s / 2); g.lineTo(s * 1.5, s / 2);
  g.stroke();
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(7, 7);                    // uv in metres: a cell 0.14 m
  t.anisotropy = 4;
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// The signs: names in neon tubes on black (additive, so black is clear). Horizontal signs in
// the top half (2 x 6 of 512 x 80), blade signs (vertical) below (10 of 96 x 400), and a tube's
// profile for the strip lights (a white line with its glow) at the bottom left.
export const NEON_H = ['NOODLE BAR', 'HOTEL LUMEN', 'KARAOKE', 'OPEN 24H', 'COCKTAILS', 'ARCADE', 'PHARMACY', 'JAZZ CLUB', 'RAMEN', 'CINEMA', 'DINER', 'LIVE MUSIC'];
export const NEON_V = ['BAR', 'HOTEL', 'SUSHI', 'CAFE', 'LIVE', 'PIZZA', 'TATTOO', 'DANCE', 'OPEN', 'MOTEL'];
export const NEON_COL = ['#ff3d9a', '#29e3ff', '#ffb02e', '#7dff5c', '#b45cff', '#ff4b3a', '#3d7bff', '#fff3d6'];
export const NR = {
  h: (i) => [(i % 2) * 512, Math.floor(i / 2) * 80, 512, 80],
  v: (i) => [i * 100 + 2, 500, 96, 400],
  tube: [0, 960, 64, 64],
};
export function neonAtlas() {
  const S = 1024, c = document.createElement('canvas');
  c.width = S; c.height = S;
  const g = c.getContext('2d');
  g.fillStyle = '#000'; g.fillRect(0, 0, S, S);
  const font = (px) => `800 ${px}px "Arial Rounded MT Bold", "Arial Narrow", "Helvetica Neue", Arial, sans-serif`;
  const tube = (draw, col) => {
    // the glow, the coloured tube, then its hot core
    g.save(); g.shadowColor = col; g.shadowBlur = 18; g.strokeStyle = col; g.lineWidth = 7; draw('stroke'); g.restore();
    g.save(); g.strokeStyle = col; g.lineWidth = 5; draw('stroke'); g.restore();
    g.save(); g.strokeStyle = 'rgba(255,255,255,0.85)'; g.lineWidth = 1.6; draw('stroke'); g.restore();
  };
  NEON_H.forEach((t, i) => {
    const [x, y, w, h] = NR.h(i), col = NEON_COL[i % NEON_COL.length];
    g.save(); g.beginPath(); g.rect(x, y, w, h); g.clip();
    g.font = font(50); g.textAlign = 'center'; g.textBaseline = 'middle';
    const mw = g.measureText(t).width, sx = Math.min(1, (w * 0.84) / mw);
    tube((m) => { g.save(); g.translate(x + w / 2, y + h / 2 + 2); g.scale(sx, 1); g.strokeText(t, 0, 0); g.restore(); }, col);
    // a frame tube round some
    if (i % 3 === 0) tube(() => { g.beginPath(); g.roundRect(x + 10, y + 8, w - 20, h - 16, 14); g.stroke(); }, NEON_COL[(i + 3) % NEON_COL.length]);
    g.restore();
  });
  NEON_V.forEach((t, i) => {
    const [x, y, w, h] = NR.v(i), col = NEON_COL[(i + 1) % NEON_COL.length];
    g.save(); g.beginPath(); g.rect(x, y, w, h); g.clip();
    g.font = font(58); g.textAlign = 'center'; g.textBaseline = 'middle';
    const n = t.length, step = Math.min(70, (h - 30) / n);
    tube(() => { for (let k = 0; k < n; k++) g.strokeText(t[k], x + w / 2, y + 22 + step * (k + 0.5)); }, col);
    tube(() => { g.beginPath(); g.roundRect(x + 6, y + 6, w - 12, h - 12, 10); g.stroke(); }, NEON_COL[(i + 4) % NEON_COL.length]);
    g.restore();
  });
  {
    const [x, y, w, h] = NR.tube;
    const gr = g.createLinearGradient(x, y, x, y + h);
    gr.addColorStop(0, '#000'); gr.addColorStop(0.35, '#333'); gr.addColorStop(0.5, '#fff'); gr.addColorStop(0.65, '#333'); gr.addColorStop(1, '#000');
    g.fillStyle = gr; g.fillRect(x, y, w, h);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

// ---------------------------------------------------------------- materials
export function makeStreetMaterials(m, tex, shared) {
  const P = (mat, key, opts) => pvPatch(mat, key, shared, opts);
  Object.assign(shared, neonUniforms(), { uKitR: { value: 220 } });
  patchRoad(m.road, shared);
  patchNeonDiffuse(m.conc, shared, 'st-conc');
  patchNeonDiffuse(m.paint, shared, 'st-paint');
  patchNeonDiffuse(m.sign, shared, 'st-sign');
  m.facade = P(new THREE.MeshLambertMaterial({ vertexColors: true }), 'st-facade', {
    pools: false,
    pars: NEON_PARS + WIN_GLSL + ST_PARS,
    frag: [['#include <color_fragment>', '#include <color_fragment>\n' + FACADE_MAIN], ['#include <emissivemap_fragment>', ST_EMIT]],
  });
  m.kit = P(new THREE.MeshLambertMaterial({}), 'st-kit', {
    pools: false,
    pars: NEON_PARS + WIN_GLSL + ST_PARS + 'varying vec4 vKC, vKS, vKF;\nvarying vec3 vKW;\n',
    vert: KIT_VERT,
    frag: [['#include <map_fragment>', KIT_MAIN], ['#include <emissivemap_fragment>', ST_EMIT]],
  });
  m.crowd = P(new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }), 'st-crowd', {
    pars: WIN_GLSL + 'vec3 stEmit;\n',
    frag: [['#include <color_fragment>', '#include <color_fragment>\n' + CROWD_MAIN], ['#include <emissivemap_fragment>', CROWD_EMIT]],
  });
  m.pave = P(new THREE.MeshLambertMaterial({ vertexColors: true }), 'st-pave', {
    pars: NEON_PARS + WIN_GLSL + PAVE_PARS,
    frag: [['#include <color_fragment>', '#include <color_fragment>\n' + PAVE_MAIN], ['#include <emissivemap_fragment>', PAVE_EMIT]],
  });
  patchWater(m.water, shared);
  tex.fence = fenceTexture();
  m.fence = P(new THREE.MeshLambertMaterial({ map: tex.fence, transparent: true, depthWrite: false, side: THREE.DoubleSide, alphaTest: 0.02 }), 'st-fence', {});
  tex.neon = neonAtlas();
  m.neon = new THREE.MeshBasicMaterial({ map: tex.neon, vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false, fog: false, side: THREE.DoubleSide });
  return m;
}
export { SKY_RADIANCE, NLP };
