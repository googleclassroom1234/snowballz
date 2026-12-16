// The mountain pass's materials and textures (pass.js): three's own materials with code spliced
// in by onBeforeCompile, as on the oval (oval.js ovPatch): a world-position varying, the air
// (the haze colour for the direction looked, from the Sky through scene.userData.hsSky), the
// lamps' pools of light at night (the nearest NLP lamps to the car, set by PassWorld.update),
// and the weather (uWet the water on the ground, uRain the rain falling). Shader cost follows the
// PV_Q define: 0 low, 1 medium, 2 high (setQuality).
//
// The air here is thinner than the highway's: the fog does not end at the view distance but
// keeps fading the land beyond it, so the mountains stand pale against the sky kilometres off.
import * as THREE from 'three';
import { HAZE_GLSL } from './sky.js';
import { ovalKitUniforms } from './ovalkit.js';

export const NLP = 12;                    // lamp pools in the shaders at once
// the zones' photo sets the pass uses (assets/env/zones/tex/, CC0: see that folder's CREDITS)
export const PZ = ['forest_grass', 'forest_leaves', 'forest_soil', 'alpine_rock', 'alpine_scree', 'alpine_snow'];

function placeholder(srgb) {
  const t = new THREE.DataArrayTexture(new Uint8Array([128, 128, 255, 255]), 1, 1, 1);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.needsUpdate = true;
  return t;
}

export function sharedUniforms(noise) {
  const C = () => ({ value: new THREE.Color(0, 0, 0) });
  const lp = [];
  for (let i = 0; i < NLP; i++) lp.push(new THREE.Vector4(1e5, 1e5, 1e-3, 0));
  return {
    uHzAway: C(), uHzHor: C(), uHzGlow: C(), uHzCity: C(), uSkyZen: C(), uSunDirW: { value: new THREE.Vector3(0, 1, 0) },
    uLP: { value: lp }, uLampC: C(), uNight: { value: 0 },
    uWet: { value: 0 }, uRain: { value: 0 }, uTime: { value: 0 },
    uNoise: { value: noise },
    uPz: { value: 0 }, uPzC: { value: placeholder(true) }, uPzN: { value: placeholder(false) }, uPzO: { value: placeholder(false) },
    ...ovalKitUniforms(),
  };
}

// ---------------------------------------------------------------- shader pieces
const PV_VERT_PARS = /* glsl */`
varying vec3 vPW;
varying vec3 vPN;
varying vec2 vPUv;
`;
const PV_VERT_MAIN = /* glsl */`
vec4 pvWp = vec4(transformed, 1.0);
vec3 pvN = objectNormal;
#ifdef USE_INSTANCING
pvWp = instanceMatrix * pvWp;
pvN = mat3(instanceMatrix) * pvN;
#endif
vPW = (modelMatrix * pvWp).xyz;
vPN = normalize(mat3(modelMatrix) * pvN);
vPUv = uv;
`;
const PV_FRAG_PARS = /* glsl */`
uniform vec3 uHzAway, uHzHor, uHzGlow, uHzCity, uSkyZen, uSunDirW, uLampC;
uniform vec4 uLP[${NLP}];
uniform float uWet, uRain, uTime, uNight;
uniform sampler2D uNoise;
varying vec3 vPW;
varying vec3 vPN;
varying vec2 vPUv;
${HAZE_GLSL}
vec3 pvHaze(vec3 d) { return hsHaze(d, uHzAway, uHzHor, uSunDirW, uHzGlow, uHzCity); }
float pvHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float pvBox(float d, float h, float w) { return clamp((min(d + 0.5 * w, h) - max(d - 0.5 * w, -h)) / w, 0.0, 1.0); }
float pvLum(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
// the lamps' pools (pool, spill)
vec2 pvPools() {
  float pool = 0.0, spill = 0.0;
  for (int i = 0; i < ${NLP}; i++) {
    vec3 d = vec3(vPW.x - uLP[i].x, 0.0, vPW.z - uLP[i].y);
    float q = dot(d, d) * uLP[i].z;
    pool += uLP[i].w * exp(-q);
    spill += uLP[i].w * exp(-q * 0.12);
  }
  return vec2(min(pool, 1.6), min(spill, 1.2));
}
// a sky seen in direction d by a surface of roughness r
vec3 pvSkyRad(vec3 d, float r) {
  vec3 hz = pvHaze(d);
  vec3 c = mix(hz, uSkyZen, smoothstep(0.0, 0.75, sqrt(max(d.y, 0.0))));
  c = mix(c, 0.5 * (hz + uSkyZen), r * r);
  return c * mix(0.25, 1.0, smoothstep(0.0, 0.4, d.y));
}
`;
// photo detail from the zones' arrays (uPzC/N/O) and the oval kit's asphalt (uOkC1...)
export const PZ_PARS = /* glsl */`
uniform sampler2DArray uPzC, uPzN, uPzO, uOkC1, uOkN1, uOkO1, uOkC5, uOkN5, uOkO5;
uniform float uPz, uOk;
vec3 pvDet(vec3 c, vec3 mean, float w, float ch) {
  vec3 r = mix(vec3(pvLum(c) / max(pvLum(mean), 1e-3)), c / max(mean, vec3(1e-3)), ch);
  return max(mix(vec3(1.0), clamp(r, 0.0, 3.0), w), vec3(0.1));
}
vec3 pvMean(float L) { return textureLod(uPzC, vec3(0.5, 0.5, L), 9.0).rgb; }
`;
const ZL = (n) => PZ.indexOf(n).toFixed(1);

// The air: past the fog's start the land fades toward the haze along the line of sight, but
// never all the way (the mountains are the skyline).
const PV_FOG = /* glsl */`
#ifdef USE_FOG
{
  float pvF = 1.0 - exp(-max(0.0, vFogDepth - fogNear) / max(1.0, fogFar - fogNear) * 0.95);
  outgoingLight = mix(outgoingLight, pvHaze(normalize(vPW - cameraPosition)), min(pvF, 0.82));
}
#endif
`;
const POOL_FRAG = /* glsl */`
#ifdef USE_COLOR_ALPHA
  if (uLampC.r > 0.0) {
    vec2 pl = pvPools();
    totalEmissiveRadiance += diffuseColor.rgb * uLampC * (0.02 + pl.x + 0.16 * pl.y);
  }
#else
  if (uLampC.r > 0.0) {
    vec2 pl = pvPools();
    totalEmissiveRadiance += diffuseColor.rgb * uLampC * (0.02 + pl.x + 0.16 * pl.y);
  }
#endif
`;

export function pvPatch(mat, key, shared, { uniforms = {}, pars = '', frag = [], vert = [], pools = true, haze = true } = {}) {
  mat.defines = Object.assign({}, mat.defines || {}, { PV_Q: 2 });
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, shared, uniforms);
    sh.vertexShader = sh.vertexShader
      .replace('void main() {', PV_VERT_PARS + 'void main() {')
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\n' + PV_VERT_MAIN);
    for (const [a, b] of vert) sh.vertexShader = sh.vertexShader.replace(a, b);
    let f = sh.fragmentShader.replace('void main() {', PV_FRAG_PARS + pars + '\nvoid main() {');
    for (const [a, b] of frag) f = f.replace(a, b);
    if (pools) f = f.replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n' + POOL_FRAG);
    if (haze) f = f.replace('#include <opaque_fragment>', PV_FOG + '#include <opaque_fragment>').replace('#include <fog_fragment>', '');
    sh.fragmentShader = f;
  };
  mat.customProgramCacheKey = () => key;
  return mat;
}

// ---------------------------------------------------------------- the land
// vColor: r forest (the woods' floor near, their canopy far), g damp ground (river banks, lake
// shore), b a cut's face (bare rock and soil). Layers by height and slope; the photo sets on
// medium and high.
const LAND_MAIN = /* glsl */`
{
  vec3 n = normalize(vPN), P = vPW;
  float slope = 1.0 - n.y, h = P.y, dist = length(P - cameraPosition);
  vec4 nz = texture2D(uNoise, P.xz * (1.0 / 330.0)), nz2 = texture2D(uNoise, P.xz * (1.0 / 61.0) + 0.3), nz3 = texture2D(uNoise, P.xz * (1.0 / 17.0) + 0.7);
  float fr = vColor.r * (1.0 - smoothstep(0.55, 0.75, slope));
  float alt = smoothstep(760.0, 980.0, h + (nz.b - 0.5) * 160.0);
  float rockW = smoothstep(0.42, 0.62, slope + (nz2.g - 0.5) * 0.25 + vColor.b * 0.25) ;
  rockW = max(rockW, smoothstep(1080.0, 1250.0, h + (nz.g - 0.5) * 200.0) * smoothstep(0.2, 0.4, slope));
  float snowW = smoothstep(1180.0, 1290.0, h + (nz.a - 0.5) * 260.0 - slope * 260.0) * (1.0 - smoothstep(0.72, 0.86, slope + (nz2.r - 0.5) * 0.2));
  float screeW = alt * (1.0 - rockW) * smoothstep(0.45, 0.75, nz2.b + slope * 0.6);
  float soilW = vColor.b * (1.0 - rockW) * 0.7;
  // colours (linear): valley grass, alpine meadow, the woods' floor, rock, scree, snow
  vec3 grass = mix(vec3(0.075, 0.105, 0.032), vec3(0.11, 0.12, 0.045), nz2.r) * (0.85 + 0.3 * nz3.g);
  vec3 meadow = mix(vec3(0.13, 0.125, 0.06), vec3(0.17, 0.15, 0.08), nz2.g);
  vec3 floorC = vec3(0.05, 0.045, 0.03) * (0.8 + 0.4 * nz3.r);
  vec3 rock = mix(vec3(0.21, 0.205, 0.195), vec3(0.28, 0.26, 0.23), nz2.b) * (0.8 + 0.35 * nz3.b);
  vec3 scree = vec3(0.3, 0.29, 0.27) * (0.85 + 0.3 * nz3.g);
  vec3 snow = vec3(0.82, 0.85, 0.9);
  vec3 soil = vec3(0.12, 0.09, 0.06);
  vec3 c = mix(grass, meadow, alt);
  // the woods: their floor near, their canopy (dark crowns in clumps) far off, where no tree
  // stands in the kit's reach
  vec3 canopy = mix(vec3(0.022, 0.04, 0.02), vec3(0.04, 0.062, 0.026), smoothstep(0.35, 0.7, nz3.a)) * (0.75 + 0.5 * nz2.a);
  float farF = smoothstep(220.0, 420.0, dist);
  c = mix(c, mix(floorC, canopy, farF), fr);
  float damp = vColor.g;
  c *= 1.0 - 0.35 * damp;
#if PV_Q > 0
  vec3 pdx = dFdx(P), pdy = dFdy(P);
  if (uPz > 0.5 && dist < 900.0) {
    float fade = 1.0 - smoothstep(500.0, 900.0, dist);
    vec2 g = P.xz * (1.0 / 3.2);
    vec3 gc = textureGrad(uPzC, vec3(g, ${ZL('forest_grass')}), pdx.xz / 3.2, pdy.xz / 3.2).rgb;
    vec3 det = pvDet(gc, pvMean(${ZL('forest_grass')}), 0.9, 0.35);
    if (fr > 0.02 && farF < 0.99) det = mix(det, pvDet(textureGrad(uPzC, vec3(g * 1.3, ${ZL('forest_leaves')}), pdx.xz / 2.4, pdy.xz / 2.4).rgb, pvMean(${ZL('forest_leaves')}), 1.0, 0.5), fr * (1.0 - farF));
    c *= mix(vec3(1.0), det, fade);
    // rock: two side projections, by which way the face looks
    vec2 rx = vec2(P.z, P.y) * (1.0 / 4.0), rz = vec2(P.x, P.y) * (1.0 / 4.0);
    float wx = abs(n.x) / (abs(n.x) + abs(n.z) + 1e-4);
    vec3 rc = mix(textureGrad(uPzC, vec3(rz, ${ZL('alpine_rock')}), pdx.xy / 4.0, pdy.xy / 4.0).rgb, textureGrad(uPzC, vec3(rx, ${ZL('alpine_rock')}), pdx.zy / 4.0, pdy.zy / 4.0).rgb, wx);
    rock *= mix(vec3(1.0), pvDet(rc, pvMean(${ZL('alpine_rock')}), 1.2, 0.3), fade);
    vec3 sc = textureGrad(uPzC, vec3(P.xz * 0.4, ${ZL('alpine_scree')}), pdx.xz * 0.4, pdy.xz * 0.4).rgb;
    scree *= mix(vec3(1.0), pvDet(sc, pvMean(${ZL('alpine_scree')}), 1.0, 0.3), fade);
    vec3 so = textureGrad(uPzC, vec3(P.xz * 0.45 + P.y * 0.2, ${ZL('forest_soil')}), pdx.xz * 0.45, pdy.xz * 0.45).rgb;
    soil *= mix(vec3(1.0), pvDet(so, pvMean(${ZL('forest_soil')}), 1.0, 0.4), fade);
  }
#endif
  c = mix(c, soil, soilW);
  c = mix(c, scree, screeW);
  c = mix(c, rock, rockW);
  c = mix(c, snow * (0.92 + 0.1 * nz3.r), snowW);
  // rain: darker, the snow excepted
  c *= 1.0 - (0.28 - 0.2 * snowW) * uWet;
  diffuseColor.rgb = c;
}
`;

// ---------------------------------------------------------------- the road
// uv: (lat, s) in metres (course space). vColor: r a kerb on the left (+lat), g on the right,
// b the run-off painted on the left, a on the right.
const ROAD_PARS = /* glsl */`
float pvRough, pvFilm;
vec2 pvRd, pvNr;
`;
const ROAD_MAIN = /* glsl */`
{
  float lat = vPUv.x, s = vPUv.y, al = abs(lat);
  vec2 rd = vec2(lat, s);
  pvRd = rd;
  vec2 fw = max(fwidth(rd), vec2(1e-4));
  vec4 m1 = texture2D(uNoise, rd * (1.0 / 90.0)), m2 = texture2D(uNoise, vec2(lat * (1.0 / 31.0) + 0.37, s * (1.0 / 420.0)));
  vec4 m3 = texture2D(uNoise, rd * (1.0 / 7.0) + 0.11);
  vec3 alb = vec3(0.12, 0.118, 0.113) * (0.82 + 0.36 * m1.r) * (0.9 + 0.2 * m2.g) * (0.9 + 0.2 * m3.b);
  float rough = 0.9;
  vec2 nrm = (m3.rg - 0.5) * 0.3;
#if PV_Q > 0
  if (uOk > 0.5) {
    vec3 ka = vec3(rd * (1.0 / 3.6), 0.0);
    vec3 kc = texture(uOkC1, ka).rgb, ko = texture(uOkO1, ka).rgb;
    rough = mix(rough, ko.g, 0.7);
#if PV_Q > 1
    nrm = (texture(uOkN1, ka).rg * 2.0 - 1.0) * 1.3;
#endif
    vec3 kcl = textureLod(uOkC1, ka, log2(float(textureSize(uOkC1, 0).x)) - 6.0).rgb;
    alb *= pvDet(kc, kcl, 1.7, 0.4) * (0.85 + 0.15 * ko.r);
  }
#endif
  // patches of newer, darker binder; the tyre lines a little polished
  float patchM = smoothstep(0.62, 0.66, m2.b) * smoothstep(0.3, 0.5, m1.g);
  alb *= 1.0 - 0.25 * patchM;
  float tyre = exp(-pow((al - 2.0) * 1.4, 2.0)) * 0.5;
  alb *= 1.0 - 0.18 * tyre; rough -= 0.08 * tyre;
  // lines: edges solid at 3.95, the centre dashed (3 m in 9)
  float edge = pvBox(al - 3.95, 0.075, fw.x);
  float dash = pvBox(lat, 0.065, fw.x) * mix(step(fract(s / 9.0), 0.333), 0.333, smoothstep(0.1, 0.35, fw.y / 9.0));
  float paint = clamp(edge + dash, 0.0, 1.0) * (0.75 + 0.25 * smoothstep(0.25, 0.6, m3.r + 0.2));
  alb = mix(alb, vec3(0.72, 0.72, 0.69), paint); rough = mix(rough, 0.6, paint); nrm *= 1.0 - 0.7 * paint;
  // kerbs: red and white blocks, 1.2 m, from 4.05 to 5.05, with a raised feel (lit edge)
  float kSide = lat > 0.0 ? vColor.r : vColor.g;
  float inK = step(4.05, al) * step(al, 5.05) * step(0.5, kSide);
  if (inK > 0.0) {
    float blk = step(0.5, fract(s / 2.4));
    blk = mix(blk, 0.5, smoothstep(0.15, 0.4, fw.y / 2.4));
    vec3 kc2 = mix(vec3(0.52, 0.03, 0.025), vec3(0.75, 0.74, 0.72), blk) * (0.85 + 0.15 * m3.g);
    alb = kc2; rough = 0.55;
    float rib = fract((al - 4.05) * 1.0);
    nrm = vec2(sign(lat) * (0.5 - smoothstep(0.0, 0.5, al - 4.05)) * 0.8, 0.0);
  }
  // run-off: blue-green paint outside the kerbs on the hairpins
  float rSide = lat > 0.0 ? vColor.b : vColor.a;
  float inR = step(5.05, al) * step(0.02, rSide);
  if (inR > 0.0) {
    vec3 rc = vec3(0.05, 0.25, 0.26) * (0.85 + 0.3 * m3.r) * (0.9 + 0.2 * m1.b);
    float st = pvBox(al - 6.2, 0.1, fw.x);
    rc = mix(rc, vec3(0.72, 0.72, 0.7), st);
    alb = mix(alb, rc, smoothstep(0.0, 0.25, rSide)); rough = mix(rough, 0.7, rSide); nrm *= 1.0 - 0.7 * rSide;
  }
  // dust and grit at the edges
  float dust = smoothstep(5.2, 6.5, al) * (0.5 + 0.5 * m2.r) * (1.0 - inR);
  alb = mix(alb, vec3(0.19, 0.17, 0.14), dust * 0.35);
  // wet: a film everywhere, water standing in the dips and along the low edge
  pvFilm = 0.0;
  if (uWet > 0.0005) {
    float dep = m1.a * 0.55 + m3.g * 0.3 + smoothstep(4.5, 6.4, al) * 0.25;
    float film = smoothstep(0.05, 0.35, uWet * (0.85 + 0.3 * m2.r));
    float pud = smoothstep(0.95 - 0.25 * sqrt(uWet), 1.0 - 0.25 * sqrt(uWet), dep) * smoothstep(0.35, 0.6, uWet);
    pvFilm = max(film * 0.8, pud);
    alb *= 1.0 - (0.32 * film + 0.2 * pud) * (1.0 - 0.5 * paint);
    rough = mix(rough, 0.16, film * 0.9); rough = mix(rough, 0.05, pud);
    nrm *= (1.0 - 0.6 * film) * (1.0 - 0.9 * pud);
#if PV_Q > 0
    if (uRain > 0.01) {
      vec2 sj = vec2(pvHash(vec2(floor(uTime * 10.0), 1.3)), pvHash(vec2(floor(uTime * 10.0), 7.1)));
      vec4 stn = texture2D(uNoise, rd * 0.83 + sj);
      nrm += (stn.ba - 0.5) * uRain * film * 0.5 * (1.0 - smoothstep(0.02, 0.1, max(fw.x, fw.y)));
    }
#endif
  }
  diffuseColor.rgb = alb;
  pvRough = clamp(rough, 0.04, 1.0);
  pvNr = nrm;
}
`;
const ROAD_NORMAL = /* glsl */`
{
  vec3 q0 = dFdx(-vViewPosition), q1 = dFdy(-vViewPosition);
  vec2 st0 = dFdx(pvRd), st1 = dFdy(pvRd);
  vec3 q1p = cross(q1, normal), q0p = cross(normal, q0);
  vec3 T = q1p * st0.x + q0p * st1.x, Bt = q1p * st0.y + q0p * st1.y;
  float det = max(dot(T, T), dot(Bt, Bt));
  float sc = det == 0.0 ? 0.0 : inversesqrt(det);
  normal = normalize(normal + (T * pvNr.x + Bt * pvNr.y) * sc * 0.6);
}
`;
const ROAD_POOLS = /* glsl */`
if (uLampC.r > 0.0) {
  vec2 pl = pvPools();
  totalEmissiveRadiance += diffuseColor.rgb * uLampC * (0.02 + pl.x + 0.16 * pl.y) + uLampC * pl.x * 0.12 * pvFilm;
}
`;
const ROAD_RADIANCE = /* glsl */`
radiance += pvSkyRad(inverseTransformDirection(reflect(-geometryViewDir, geometryNormal), viewMatrix), material.roughness) * mix(0.6, 1.0, pvFilm);
`;
export const SKY_RADIANCE = /* glsl */`
radiance += pvSkyRad(inverseTransformDirection(reflect(-geometryViewDir, geometryNormal), viewMatrix), material.roughness) * 0.7;
`;

// verge: uv.x the distance from the centreline: gravel to 7.4 m, then grass, darker on the skirt
const VERGE_MAIN = /* glsl */`
{
  float al = vPUv.x;
  vec4 m1 = texture2D(uNoise, vPW.xz * (1.0 / 37.0)), m3 = texture2D(uNoise, vPW.xz * (1.0 / 5.0) + 0.2);
  vec3 grass = mix(vec3(0.075, 0.1, 0.035), vec3(0.12, 0.12, 0.05), m1.r) * (0.8 + 0.4 * m3.g);
  vec3 gravel = vec3(0.2, 0.19, 0.17) * (0.75 + 0.5 * m3.r);
  float gw = 1.0 - smoothstep(7.0 + 0.6 * m1.g, 7.6 + 0.6 * m1.g, al);
  vec3 c = mix(grass, gravel, gw);
#if PV_Q > 0
  if (uPz > 0.5) {
    vec3 gc = texture(uPzC, vec3(vPW.xz * (1.0 / 3.2), ${ZL('forest_grass')})).rgb;
    c *= mix(pvDet(gc, pvMean(${ZL('forest_grass')}), 0.9, 0.35), vec3(1.0), gw);
  }
#endif
  c *= mix(1.0, 0.7, smoothstep(8.5, 10.5, al));
  c *= 1.0 - 0.3 * uWet;
  diffuseColor.rgb = c;
}
`;

// concrete (barriers, the tunnel, portals, kerbstones): vColor the tint; stains running down
const CONC_MAIN = /* glsl */`
#include <color_fragment>
{
  vec4 m1 = texture2D(uNoise, vec2(vPW.x + vPW.z, vPW.y * 3.0) * (1.0 / 23.0)), m3 = texture2D(uNoise, (vPW.xz + vPW.y) * (1.0 / 3.1));
  float stain = smoothstep(0.45, 0.8, m1.r) * 0.25;
  diffuseColor.rgb *= (0.86 + 0.24 * m3.g) * (1.0 - stain);
  diffuseColor.rgb *= 1.0 - 0.3 * uWet;
}
`;
// dry-stone and mortared retaining walls: courses of blocks in world space; vColor the tint
const STONE_MAIN = /* glsl */`
#include <color_fragment>
{
  vec3 n = normalize(vPN);
  float u = abs(n.x) > abs(n.z) ? vPW.z : vPW.x;
  float row = floor(vPW.y / 0.42);
  float uu = u / 0.75 + pvHash(vec2(row, 3.1)) * 3.0;
  float bx = floor(uu), fu = fract(uu), fv = fract(vPW.y / 0.42);
  float hsh = pvHash(vec2(bx, row));
  vec2 fw = fwidth(vec2(uu, vPW.y / 0.42));
  float mort = max(pvBox(fu - 0.5, 0.46, fw.x) , 0.0) * pvBox(fv - 0.5, 0.44, fw.y);
  // a level top (a parapet's coping) is one plain cap, its detail laid flat
  float cap = step(0.7, abs(n.y));
  mort = mix(mort, 1.0, cap);
  vec3 c = mix(vec3(0.24, 0.23, 0.21), vec3(0.36, 0.34, 0.3), hsh) * (0.85 + 0.3 * texture2D(uNoise, vPW.xz * 0.37 + vPW.y * 0.21).g);
#if PV_Q > 0
  if (uPz > 0.5) {
    vec2 rp = cap > 0.5 ? vPW.xz : abs(n.x) > abs(n.z) ? vec2(vPW.z, vPW.y) : vec2(vPW.x, vPW.y);
    c *= pvDet(texture(uPzC, vec3(rp * 0.5 + hsh, ${ZL('alpine_rock')})).rgb, pvMean(${ZL('alpine_rock')}), 1.0, 0.2);
  }
#endif
  c = mix(vec3(0.11, 0.105, 0.1), c, mix(mort, 0.75, smoothstep(0.3, 0.8, max(fw.x, fw.y))));
  diffuseColor.rgb *= c * 2.6;
  diffuseColor.rgb *= 1.0 - 0.32 * uWet;
}
`;
// the kit's role per vertex: vColor.a 0 plain, 1 lit after dark (windows, lamp heads, strips)
const LIT_EMIT = /* glsl */`#include <emissivemap_fragment>
totalEmissiveRadiance += vColor.rgb * uLampC * vColor.a * 2.2;
`;
const WATER_MAIN = /* glsl */`
#include <normal_fragment_maps>
`;

// ---------------------------------------------------------------- materials
export function makeMaterials(tex, shared) {
  const P = (mat, key, opts) => pvPatch(mat, key, shared, opts);
  const off = (mat, f) => { mat.polygonOffset = true; mat.polygonOffsetFactor = f; mat.polygonOffsetUnits = f * 2; return mat; };
  const m = {};
  m.land = P(new THREE.MeshLambertMaterial({ vertexColors: true }), 'pv-land', {
    pars: PZ_PARS,
    frag: [['#include <color_fragment>', ''], ['#include <map_fragment>', LAND_MAIN]],
  });
  m.road = P(new THREE.MeshStandardMaterial({ roughness: 1, metalness: 0, vertexColors: true }), 'pv-road', {
    pars: PZ_PARS + ROAD_PARS, pools: false,
    frag: [
      ['#include <map_fragment>', ROAD_MAIN],
      ['#include <color_fragment>', ''],
      ['#include <roughnessmap_fragment>', 'float roughnessFactor = pvRough;'],
      ['#include <metalnessmap_fragment>', 'float metalnessFactor = 0.0;'],
      ['#include <normal_fragment_maps>', '#include <normal_fragment_maps>\n' + ROAD_NORMAL],
      ['#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n' + ROAD_POOLS],
      ['#include <lights_fragment_maps>', '#include <lights_fragment_maps>\n' + ROAD_RADIANCE],
    ],
  });
  m.verge = P(new THREE.MeshLambertMaterial({}), 'pv-verge', {
    pars: PZ_PARS, frag: [['#include <map_fragment>', VERGE_MAIN]],
  });
  m.conc = P(new THREE.MeshLambertMaterial({ vertexColors: true }), 'pv-conc', { frag: [['#include <color_fragment>', CONC_MAIN]] });
  m.stone = P(new THREE.MeshLambertMaterial({ vertexColors: true }), 'pv-stone', { pars: PZ_PARS, frag: [['#include <color_fragment>', STONE_MAIN]] });
  m.metal = P(new THREE.MeshStandardMaterial({ roughness: 0.38, metalness: 0.55, vertexColors: true }), 'pv-metal', {
    frag: [
      ['#include <roughnessmap_fragment>', 'float roughnessFactor = mix(roughness, 0.18, uWet);'],
      ['#include <lights_fragment_maps>', '#include <lights_fragment_maps>\n' + SKY_RADIANCE],
    ],
  });
  // plain painted things: houses, tyres, cones, posts (vColor.a 1: lit after dark)
  m.paint = P(new THREE.MeshLambertMaterial({ vertexColors: true }), 'pv-paint', {
    frag: [['#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb *= 1.0 - 0.2 * uWet * (1.0 - vColor.a);'], ['#include <emissivemap_fragment>', LIT_EMIT]],
  });
  m.sign = P(new THREE.MeshLambertMaterial({ map: tex.atlas, emissiveMap: tex.atlas, emissive: 0xffffff, emissiveIntensity: 0, vertexColors: true, side: THREE.DoubleSide }), 'pv-sign', { pools: true });
  m.chev = off(P(new THREE.MeshLambertMaterial({ map: tex.atlas, emissiveMap: tex.atlas, emissive: 0xffffff, emissiveIntensity: 0, transparent: false, alphaTest: 0.5 }), 'pv-chev', {}), -3);
  m.water = off(P(new THREE.MeshStandardMaterial({ color: 0x14302f, roughness: 0.05, metalness: 0, normalMap: tex.waterN, normalScale: new THREE.Vector2(0.3, 0.3) }), 'pv-water', {
    pools: false,
    frag: [['#include <lights_fragment_maps>', '#include <lights_fragment_maps>\n' + SKY_RADIANCE]],
  }), -1);
  m.glass = P(new THREE.MeshStandardMaterial({ color: 0x0c1012, roughness: 0.08, metalness: 0.2, vertexColors: true }), 'pv-glass', {
    frag: [['#include <lights_fragment_maps>', '#include <lights_fragment_maps>\n' + SKY_RADIANCE], ['#include <emissivemap_fragment>', LIT_EMIT]],
  });
  const glow = () => new THREE.ShaderMaterial({
    vertexShader: GLOW_VERT, fragmentShader: GLOW_FRAG,
    uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, { map: { value: null }, uGain: { value: 0 } }]),
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: true, toneMapped: false, side: THREE.DoubleSide,
  });
  m.glow = glow(); m.glow.uniforms.map.value = tex.glow;
  return m;
}

// Camera-facing additive glows (lamp heads), as the oval's: `normal` carries the corner offset
// and a minimum angular size.
const GLOW_VERT = /* glsl */`
attribute vec4 color;
uniform float fogNear, fogFar;
varying vec3 vC;
varying vec2 vUv;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  mv.xy += normal.xy * max(1.0, -mv.z * normal.z);
  gl_Position = projectionMatrix * mv;
  float f = 1.0 - clamp((-mv.z - fogNear) / (fogFar - fogNear), 0.0, 1.0);
  vC = color.rgb * (f * (2.0 - f));
  vUv = uv;
}`;
const GLOW_FRAG = /* glsl */`
uniform sampler2D map;
uniform float uGain;
varying vec3 vC;
varying vec2 vUv;
void main() {
  float t = texture2D(map, vUv).r;
  gl_FragColor = vec4(vC * t * t * uGain, 1.0);
}`;

// Which materials cast and receive shadows.
export const KINDS = {
  land: { recv: true }, road: { recv: true }, verge: { recv: true },
  conc: { cast: true, recv: true }, stone: { cast: true, recv: true }, metal: { cast: true, recv: true },
  paint: { cast: true, recv: true }, sign: { cast: true, recv: true }, chev: { recv: true },
  water: { recv: true }, glass: { recv: true }, glow: { glow: true },
};

// ---------------------------------------------------------------- textures
function makeCanvas(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; }
function toTexture(c, { repeat = false, aniso = 4, srgb = true } = {}) {
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  t.anisotropy = aniso;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
function lcg(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }

export function makeGlow() {
  const s = 64, c = makeCanvas(s, s), g = c.getContext('2d');
  const gr = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
  gr.addColorStop(0, '#fff'); gr.addColorStop(0.12, '#d0d0d0'); gr.addColorStop(0.35, '#555'); gr.addColorStop(0.7, '#141414'); gr.addColorStop(1, '#000');
  g.fillStyle = gr; g.fillRect(0, 0, s, s);
  return toTexture(c, { aniso: 1, srgb: false });
}

export function makeWaterNormal() {
  const s = 256, c = makeCanvas(s, s), g = c.getContext('2d'), img = g.createImageData(s, s), d = img.data, r = lcg(101);
  const h = new Float32Array(s * s);
  for (let oct = 0, cells = 6, amp = 1; oct < 5; oct++, cells *= 2, amp *= 0.55) {
    const lat = new Float32Array(cells * cells);
    for (let i = 0; i < lat.length; i++) lat[i] = r();
    for (let y = 0; y < s; y++) for (let x = 0; x < s; x++) {
      const fx = x / s * cells, fy = y / s * cells, x0 = Math.floor(fx), y0 = Math.floor(fy);
      const tx = fx - x0, ty = fy - y0, sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
      const a = lat[(y0 % cells) * cells + (x0 % cells)], b = lat[(y0 % cells) * cells + ((x0 + 1) % cells)];
      const e = lat[((y0 + 1) % cells) * cells + (x0 % cells)], f = lat[((y0 + 1) % cells) * cells + ((x0 + 1) % cells)];
      h[y * s + x] += amp * (a + (b - a) * sx + (e - a) * sy + (a - b - e + f) * sx * sy);
    }
  }
  const at = (x, y) => h[((y + s) % s) * s + ((x + s) % s)];
  for (let y = 0; y < s; y++) for (let x = 0; x < s; x++) {
    const dx = (at(x + 1, y) - at(x - 1, y)) * 5, dy = (at(x, y + 1) - at(x, y - 1)) * 5, i = (y * s + x) * 4;
    const l = 1 / Math.hypot(dx, dy, 1);
    d[i] = (-dx * l * 0.5 + 0.5) * 255; d[i + 1] = (-dy * l * 0.5 + 0.5) * 255; d[i + 2] = (l * 0.5 + 0.5) * 255; d[i + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  return toTexture(c, { repeat: true, srgb: false, aniso: 8 });
}

// The sign atlas (1024 x 1024): banners, flags, gantry boards, the chevron arrows, boards with
// the venue's own made-up names. Rects are [x, y, w, h] in pixels; atlasUV() turns one into UVs.
// makeAtlas(names) takes a venue's own: { sponsors (8), brand (the events' name on the boards),
// tunnel: [name, sub] (the tunnel's name board) }; the pass's by default.
export const ATLAS = 1024;
export const SPONSORS = ['PASS ATTACK', 'VOLTARA', 'KESTREL TYRES', 'ALPENFUEL', 'GRIPLINE', 'NORDHORN OIL', 'ZEPHYR ENERGY', 'SWERVE'];
const SP_COL = [['#e8432e', '#fff'], ['#1c1f26', '#38e1d0'], ['#f3c614', '#151515'], ['#1d4fa3', '#fff'], ['#f2f2ee', '#d2261c'], ['#0e7a4a', '#fff'], ['#6b2bd1', '#fff'], ['#111', '#ff5a1f']];
export const R = {
  banner: (i) => [0, i * 64, 512, 64],                     // 8 long banners (sponsors), 512 x 64
  flag: (i) => [512 + (i % 4) * 128, (i >> 2) * 256, 128, 256],   // 8 feather flags
  start: [0, 512, 512, 96], finish: [0, 608, 512, 96], check: [0, 704, 512, 96],
  chev: [512, 512, 256, 256],                               // a road chevron (white on clear)
  chevBoard: [768, 512, 256, 128],                          // a black-and-white chevron board
  lamp: [768, 640, 64, 64],                                 // a lamp face (white)
  window: [832, 640, 64, 64],                               // a lit window
  tunnelSign: [0, 800, 512, 96],
  stripe: [768, 704, 256, 64],                              // red / white stripes
};
export const atlasUV = (r) => [r[0] / ATLAS, 1 - (r[1] + r[3]) / ATLAS, (r[0] + r[2]) / ATLAS, 1 - r[1] / ATLAS];

export function makeAtlas({ sponsors = SPONSORS, brand = 'PASS ATTACK', tunnel = ['GALLERIA DEL PASSO', '240 m'] } = {}) {
  const c = makeCanvas(ATLAS, ATLAS), g = c.getContext('2d');
  g.fillStyle = '#000'; g.fillRect(0, 0, ATLAS, ATLAS);
  const font = (px, w = 800) => `${w} ${px}px "Arial Narrow", "Helvetica Neue", Arial, sans-serif`;
  const text = (t, x, y, w, h, fg, px, w8 = 800, italic = false) => {
    g.save(); g.fillStyle = fg; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.font = (italic ? 'italic ' : '') + font(px, w8);
    const mw = g.measureText(t).width;
    const sx = Math.min(1, (w * 0.9) / mw);
    g.translate(x + w / 2, y + h / 2); g.scale(sx, 1); g.fillText(t, 0, 0); g.restore();
  };
  for (let i = 0; i < 8; i++) {
    const [x, y, w, h] = R.banner(i), [bg, fg] = SP_COL[i];
    g.fillStyle = bg; g.fillRect(x, y, w, h);
    g.fillStyle = fg; g.globalAlpha = 0.25; g.fillRect(x, y + h - 6, w, 6); g.globalAlpha = 1;
    for (let k = 0; k < 2; k++) text(sponsors[i], x + k * w / 2, y, w / 2, h, fg, 40, 800, true);
  }
  for (let i = 0; i < 8; i++) {
    const [x, y, w, h] = R.flag(i), [bg, fg] = SP_COL[i];
    g.fillStyle = bg; g.fillRect(x, y, w, h);
    g.save(); g.translate(x + w / 2, y + h / 2); g.rotate(-Math.PI / 2);
    g.fillStyle = fg; g.textAlign = 'center'; g.textBaseline = 'middle'; g.font = 'italic ' + font(52);
    const mw = g.measureText(sponsors[i]).width, sx = Math.min(1, (h * 0.86) / mw);
    g.scale(sx, 1); g.fillText(sponsors[i], 0, 0); g.restore();
  }
  const board = (r, t, bg, fg, sub) => {
    const [x, y, w, h] = r;
    g.fillStyle = bg; g.fillRect(x, y, w, h);
    g.fillStyle = 'rgba(255,255,255,0.18)'; for (let k = 0; k < w; k += 64) g.fillRect(x + k, y, 2, h);
    text(t, x, y + 4, w, h * 0.72, fg, 62, 900, true);
    if (sub) text(sub, x, y + h * 0.66, w, h * 0.3, fg, 22, 700);
  };
  board(R.start, 'START', '#d8261c', '#fff', brand + '  ·  TIME TRIAL');
  board(R.finish, 'FINISH', '#141414', '#fff', brand + '  ·  TIME TRIAL');
  board(R.check, 'CHECKPOINT', '#f3c614', '#141414', brand);
  board(R.tunnelSign, tunnel[0], '#1d4fa3', '#fff', tunnel[1]);
  // the chess flag for the finish board's ends
  {
    const [x, y] = R.finish;
    for (let k = 0; k < 6; k++) for (let j = 0; j < 3; j++) { g.fillStyle = (k + j) % 2 ? '#fff' : '#141414'; g.fillRect(x + k * 14, y + j * 32, 14, 32); g.fillRect(x + 512 - 84 + k * 14, y + j * 32, 14, 32); }
  }
  // road chevron: a white arrowhead on clear (alpha in the texture's alpha)
  {
    const [x, y, w, h] = R.chev;
    g.clearRect(x, y, w, h);
    g.fillStyle = '#ffffff';
    g.beginPath(); g.moveTo(x + w * 0.5, y + h * 0.1); g.lineTo(x + w * 0.95, y + h * 0.62); g.lineTo(x + w * 0.78, y + h * 0.62);
    g.lineTo(x + w * 0.5, y + h * 0.3); g.lineTo(x + w * 0.22, y + h * 0.62); g.lineTo(x + w * 0.05, y + h * 0.62); g.closePath(); g.fill();
  }
  // chevron board: white arrows on black
  {
    const [x, y, w, h] = R.chevBoard;
    g.fillStyle = '#121212'; g.fillRect(x, y, w, h);
    g.fillStyle = '#f2f2f2';
    for (let k = 0; k < 3; k++) {
      const cx = x + 40 + k * 88;
      g.beginPath(); g.moveTo(cx, y + 16); g.lineTo(cx + 44, y + h / 2); g.lineTo(cx, y + h - 16); g.lineTo(cx + 22, y + h - 16); g.lineTo(cx + 66, y + h / 2); g.lineTo(cx + 22, y + 16); g.closePath(); g.fill();
    }
  }
  { const [x, y, w, h] = R.lamp; g.fillStyle = '#ffffff'; g.fillRect(x, y, w, h); }
  { const [x, y, w, h] = R.window; const gr = g.createLinearGradient(x, y, x, y + h); gr.addColorStop(0, '#ffd9a0'); gr.addColorStop(1, '#c78a45'); g.fillStyle = gr; g.fillRect(x, y, w, h); }
  { const [x, y, w, h] = R.stripe; for (let k = 0; k < 8; k++) { g.fillStyle = k % 2 ? '#f2f2f2' : '#d2261c'; g.fillRect(x + k * 32, y, 32, h); } }
  const t = toTexture(c, { aniso: 8 });
  t.generateMipmaps = true;
  return t;
}
