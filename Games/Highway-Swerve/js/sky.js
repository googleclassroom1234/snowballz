// Sky: gradient dome with sun, moon, stars and clouds, plus the sun/moon
// DirectionalLight, a HemisphereLight and scene.fog. One clock (setTime) drives
// all of it. Creates no renderer and no camera.
//
// The fog end distance follows scene.userData.viewDistance when the World has
// set it, so geometry always dissolves before the streamed road runs out.
//
// Aerial perspective: the haze colour depends on the direction you look (warm
// toward the sun, cool away from it, a city glow at night). The dome uses it
// below and along the horizon, and the Sky publishes the inputs on
// scene.userData.hsSky so the World's materials fade into exactly the same
// colour. scene.fog.color holds the average, for everything else.
//
// The fog only starts a few hundred metres out. Nearer than that the post
// pipeline adds the air itself (post.js, "Aerial perspective"): it reads the
// density, its fall-off with height and whether the camera is under a roof
// from the same scene.userData.hsSky (air, airFall, covered).
//
// Clouds: on medium and high the heaped cloud is volumetric (clouds.js), marched
// before the scene is drawn from a chained scene.onBeforeRender and laid on by the
// dome; the dome's own flat layer stays for 'low' and the reflection probe.

import * as THREE from 'three';
import { Clouds } from './clouds.js';

const SHADOW_HALF = 82;       // metres covered either side of the shadow centre
const SHADOW_AHEAD = 44;      // the centre sits this far down the road (+Z) from the focus
const SHADOW_MAP = 2048;
const LIGHT_DIST = 350;

// Time-of-day keys. Colours are authored in sRGB and converted once.
//  zen/hor/away : sky at the zenith, at the horizon under the sun, at the horizon opposite
//  sun, sunI    : directional light (sun by day, moon by night)
//  hs/hg/hemiI  : hemisphere light
//  cl/cd        : cloud lit and shaded colours
//  haze         : fog start as a fraction of the view distance (smaller = thicker)
//  cover        : cloud cover threshold (higher = fewer clouds)
//  air          : aerial perspective, extinction per km at ground level (post.js)
// Dusk is blue toward the zenith and away from the sun and orange toward it;
// the pink lies in a band opposite the sun (the dome draws it from the sun's
// height), not in every colour. Each retuned colour kept its luminance, so the
// fill light and the exposure calibrations stand.
const KEYS = [
  { h: 0.0,  zen: 0x02050f, hor: 0x1c1a2a, away: 0x121626, sun: 0x9db4ff, sunI: 0.55, hs: 0x2c3c6c, hg: 0x16141a, hemiI: 1.05, cl: 0x2a2c3c, cd: 0x0b0d16, haze: 0.14, stars: 1.0, disc: 0.0, cover: 0.56, air: 0.2 },
  { h: 4.6,  zen: 0x030712, hor: 0x1e1c2e, away: 0x131728, sun: 0x9db4ff, sunI: 0.55, hs: 0x2c3c6c, hg: 0x16141a, hemiI: 1.05, cl: 0x2c2e40, cd: 0x0b0d16, haze: 0.14, stars: 1.0, disc: 0.0, cover: 0.56, air: 0.2 },
  { h: 5.4,  zen: 0x22366a, hor: 0xf08a54, away: 0x525e88, sun: 0xff8a4a, sunI: 1.6,  hs: 0x6a78aa, hg: 0x34282a, hemiI: 1.0,  cl: 0xffa070, cd: 0x444460, haze: 0.07, stars: 0.15, disc: 1.0, cover: 0.53, air: 0.3 },
  { h: 7.0,  zen: 0x3a76c8, hor: 0xd8e0ea, away: 0xb6cbe4, sun: 0xffe2bc, sunI: 3.1,  hs: 0xa2c0ee, hg: 0x4c4740, hemiI: 1.0,  cl: 0xffffff, cd: 0xa8b4c8, haze: 0.2,  stars: 0.0, disc: 1.0, cover: 0.55, air: 0.34 },
  { h: 12.0, zen: 0x2a68c0, hor: 0xbcd4ee, away: 0xaecbea, sun: 0xfff4e4, sunI: 3.6,  hs: 0xa8c6f6, hg: 0x544e46, hemiI: 1.0,  cl: 0xffffff, cd: 0xaab6ca, haze: 0.26, stars: 0.0, disc: 1.0, cover: 0.57, air: 0.27 },
  { h: 16.6, zen: 0x2a62b4, hor: 0xd2d8e0, away: 0xaec4e0, sun: 0xffe4be, sunI: 3.35, hs: 0xa8c2f0, hg: 0x564e46, hemiI: 0.95, cl: 0xfff4e6, cd: 0xa4aabc, haze: 0.22, stars: 0.0, disc: 1.0, cover: 0.55, air: 0.3 },
  { h: 18.2, zen: 0x31509a, hor: 0xf7b676, away: 0x7c8cb0, sun: 0xffae62, sunI: 3.0,  hs: 0x8e9cbc, hg: 0x5a4838, hemiI: 1.12, cl: 0xffd09c, cd: 0x6e6a7a, haze: 0.1,  stars: 0.0, disc: 1.0, cover: 0.53, air: 0.35 },
  { h: 19.0, zen: 0x182e6c, hor: 0xf4803e, away: 0x44547e, sun: 0xff7a38, sunI: 2.4,  hs: 0x7682a8, hg: 0x54403a, hemiI: 1.12, cl: 0xff9a5c, cd: 0x3c3c4c, haze: 0.06, stars: 0.05, disc: 1.0, cover: 0.52, air: 0.25 },
  { h: 19.6, zen: 0x0f1846, hor: 0x7a4c62, away: 0x232a58, sun: 0x8fa6ff, sunI: 0.45, hs: 0x4a5aa0, hg: 0x221e26, hemiI: 1.2,  cl: 0x584a68, cd: 0x161a34, haze: 0.1,  stars: 0.45, disc: 0.0, cover: 0.54, air: 0.25 },
  { h: 20.6, zen: 0x040a1c, hor: 0x221e30, away: 0x131728, sun: 0x9db4ff, sunI: 0.55, hs: 0x2c3c6c, hg: 0x16141a, hemiI: 1.05, cl: 0x2c2e40, cd: 0x0b0d16, haze: 0.14, stars: 1.0, disc: 0.0, cover: 0.56, air: 0.2 },
  { h: 24.0, zen: 0x02050f, hor: 0x1c1a2a, away: 0x121626, sun: 0x9db4ff, sunI: 0.55, hs: 0x2c3c6c, hg: 0x16141a, hemiI: 1.05, cl: 0x2a2c3c, cd: 0x0b0d16, haze: 0.14, stars: 1.0, disc: 0.0, cover: 0.56, air: 0.2 },
];
const COLOR_FIELDS = ['zen', 'hor', 'away', 'sun', 'hs', 'hg', 'cl', 'cd'];
for (const k of KEYS) for (const f of COLOR_FIELDS) k[f] = new THREE.Color(k[f]);
const CITY_GLOW = new THREE.Color(0x3a2818);     // sodium-orange light pollution over the horizon at night
const BELT = new THREE.Color(0xe0a8a0);          // the pink band opposite a low sun (the belt of Venus)
const AIR_FALL = 1 / 160;                        // the air thins with height: e-folding every 160 m
const CLOUD_DUSK = new THREE.Color(0xff9c84);    // cloud lit from below by a sun just under the horizon (salmon pink)
const _up = new THREE.Vector3(0, 1, 0), _v2 = new THREE.Vector2(), _c1 = new THREE.Color();

const smooth = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

// Tileable value noise, four octave bands in RGBA: the clouds sample it at a few scales.
// (The World makes its own copy for large-scale variation on the road.)
export function noiseTexture() { return makeNoiseTexture(); }
function makeNoiseTexture() {
  const s = 256, out = new Uint8Array(s * s * 4);
  let seed = 20260;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const acc = new Float32Array(s * s);
  const band = (cells, octaves, ch) => {
    acc.fill(0);
    let amp = 1, total = 0;
    for (let o = 0, c = cells; o < octaves; o++, c *= 2, amp *= 0.5) {
      const lat = new Float32Array(c * c);
      for (let i = 0; i < lat.length; i++) lat[i] = rnd();
      for (let y = 0; y < s; y++) {
        const fy = y / s * c, y0 = Math.floor(fy), ty = fy - y0, sy = ty * ty * (3 - 2 * ty);
        const r0 = (y0 % c) * c, r1 = ((y0 + 1) % c) * c;
        for (let x = 0; x < s; x++) {
          const fx = x / s * c, x0 = Math.floor(fx), tx = fx - x0, sx = tx * tx * (3 - 2 * tx);
          const a = lat[r0 + (x0 % c)], b = lat[r0 + ((x0 + 1) % c)], e = lat[r1 + (x0 % c)], f = lat[r1 + ((x0 + 1) % c)];
          acc[y * s + x] += amp * (a + (b - a) * sx + (e - a) * sy + (a - b - e + f) * sx * sy);
        }
      }
      total += amp;
    }
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < acc.length; i++) { const v = acc[i] / total; acc[i] = v; if (v < lo) lo = v; if (v > hi) hi = v; }
    for (let i = 0; i < acc.length; i++) out[i * 4 + ch] = Math.round((acc[i] - lo) / (hi - lo) * 255);
  };
  band(4, 5, 0); band(8, 4, 1); band(16, 4, 2); band(32, 3, 3);
  const t = new THREE.DataTexture(out, s, s, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true; t.anisotropy = 4;
  t.needsUpdate = true;
  return t;
}

// The haze colour along a direction. Shared by the dome and (through
// scene.userData.hsSky) the World's fog, so fogged geometry meets the sky exactly.
// Every fogged pixel of the World runs it: keep it this cheap. The sun lobes are
// sd^5 and sd^40 by multiplication: pow() here measured 0.15 to 0.2 ms a frame
// in the full-screen aerial perspective pass at 1944x1257 (Chrome, ANGLE on Metal).
export const HAZE_GLSL = /* glsl */`
vec3 hsHaze(vec3 d, vec3 away, vec3 hor, vec3 sunDir, vec3 glow, vec3 city) {
  vec2 sxz = normalize(sunDir.xz + vec2(1e-5));
  float az = dot(normalize(d.xz + vec2(1e-5)), sxz) * 0.5 + 0.5;
  vec3 h = mix(away, hor, az * az);
  float sd = max(dot(normalize(vec3(d.x, max(d.y, 0.0), d.z)), sunDir), 0.0);
  float s5 = sd * sd; s5 *= s5 * sd;
  float s40 = s5 * s5; s40 *= s40; s40 *= s40;
  h += glow * (s5 * 0.36 + s40 * 0.45);
  // a city's glow is a low dome over it, not a line along the horizon
  h += city * exp(-max(d.y, 0.0) * 4.5);
  return h;
}`;

const DOME_VERT = /* glsl */`
varying vec3 vDir;
void main() {
  vDir = position;
  vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  gl_Position = p.xyww;            // pinned to the far plane: never clipped, never in front
}`;

const DOME_FRAG = /* glsl */`
uniform vec3 uZen, uHor, uAway, uSunCol, uCloudL, uCloudD, uGlow, uCity, uBelt;
uniform vec3 uSunDir, uMoonDir;
uniform float uDisc, uNight, uStars, uCover, uTime;
uniform vec2 uWind;
uniform sampler2D uNoise;
#if SKY_Q > 0
uniform sampler2D tVol;       // the volumetric clouds (clouds.js), a low-resolution picture of the sky
uniform vec2 uVolPx;          // 1 / the size of the picture this dome is drawn into
uniform float uVol;           // 1 when tVol was made for this camera, this frame
#endif
varying vec3 vDir;
${HAZE_GLSL}
float cloudN(vec2 p) {
  vec4 broad = texture2D(uNoise, p);
  vec4 fine = texture2D(uNoise, p * 2.31 + vec2(0.31, 0.71));
  float n = broad.r * 0.56 + fine.g * 0.29;
#if SKY_Q > 0
  return n + texture2D(uNoise, p * 5.17 + vec2(0.57, 0.13)).b * 0.15;
#else
  // The existing texels contain higher frequency noise in BA. Shape the
  // small cloud edges with those channels using the same two reads on Low.
  return n + broad.b * 0.055 + fine.a * 0.095;
#endif
}
// the same field without its finest octave, for the light steps toward the sun
float cloudL(vec2 p) {
  return texture2D(uNoise, p).r * 0.56 + texture2D(uNoise, p * 2.31 + vec2(0.31, 0.71)).g * 0.29 + 0.075;
}
void main() {
  vec3 d = normalize(vDir);
  float y = max(d.y, 0.0);
  vec3 hz = hsHaze(d, uAway, uHor, uSunDir, uGlow, uCity);
  // The haze at the horizon gives way to the zenith colour slowly, as through
  // a real depth of air: pale low down, the deep colour only high overhead.
  // Red leaves the horizon's colour first and blue last, as in a real sky, so a
  // warm horizon passes through pale gold on its way to a blue zenith, not
  // through the purple a straight blend of orange and blue would give.
  // A warm horizon also pales toward gold a few degrees up (the deep orange is
  // only along the horizon itself); a blue one stays as it is.
  float lh = dot(hz, vec3(0.2126, 0.7152, 0.0722));
  float warm = clamp((hz.r - hz.b) / (hz.r + 0.001), 0.0, 1.0);
  vec3 h2 = mix(hz, lh * vec3(1.25, 1.05, 0.72), 0.55 * warm * smoothstep(0.0, 0.25, y));
  float zy = 1.0 - y, zt = 1.0 - zy * zy * zy, zs = sqrt(zt);
  vec3 col = mix(h2, uZen, vec3(zs, zt, zt * zs));
  float sd = dot(d, uSunDir), sdp = max(sd, 0.0);
  // Powers of sdp by multiplication, exact and never slower than pow() (see HAZE_GLSL).
  float s2 = sdp * sdp, s4 = s2 * s2, s8 = s4 * s4, s16 = s8 * s8, s32 = s16 * s16, s64 = s32 * s32, s128 = s64 * s64;
  float s512 = s128 * s128; s512 *= s512;
  float low = 1.0 - smoothstep(0.0, 0.45, uSunDir.y);
  vec2 sxz = normalize(uSunDir.xz + vec2(1e-4));
  // Opposite a low sun, a pink band a few degrees over the horizon (the belt of
  // Venus). It fades out at the horizon itself, where fogged geometry meets the sky.
  float anti = max(-dot(normalize(d.xz + vec2(1e-5)), sxz), 0.0);
  col += uBelt * anti * anti * smoothstep(0.012, 0.06, y) * (1.0 - smoothstep(0.1, 0.32, y));
  // aureole, with faint streaks radiating from a low sun
  vec3 sx = normalize(cross(uSunDir, vec3(0.0, 1.0, 0.0)) + vec3(1e-4));
  vec3 sy = cross(sx, uSunDir);
  float ang = atan(dot(d, sy), dot(d, sx));
  float rays = 0.75 + 0.25 * sin(ang * 23.0 + sin(ang * 7.0) * 2.0) * sin(ang * 11.0 + 1.3);
  col += uSunCol * uDisc * (s512 * s128 * s32 * s16 * s8 * s4 * 1.6 + s64 * s16 * s8 * s2 * (0.22 + 0.5 * low) * rays + s8 * sdp * 0.12 * low * rays);
  // sun disc with a darkened limb
  float disc = smoothstep(0.99982, 0.99989, sd);
  col += uSunCol * uDisc * disc * (14.0 + 18.0 * smoothstep(0.99982, 0.99996, sd));
  // moon: disc with soft maria, a tight glow and a wide halo
  float md = dot(d, uMoonDir), mdp = max(md, 0.0);
  float m2 = mdp * mdp, m4 = m2 * m2, m8 = m4 * m4, m16 = m8 * m8, m64 = m16 * m16; m64 *= m64;
  float m256 = m64 * m64; m256 *= m256;
  float mdisc = smoothstep(0.99972, 0.99979, md);
  vec3 mx = normalize(cross(uMoonDir, vec3(0.0, 1.0, 0.0))), my = cross(mx, uMoonDir);
  vec2 mp = vec2(dot(d, mx), dot(d, my)) * 46.0;
  float maria = texture2D(uNoise, mp * 0.6 + 0.3).g;
  col += uNight * (vec3(1.5, 1.55, 1.65) * mdisc * (0.75 + 0.5 * maria) + vec3(0.07, 0.09, 0.15) * m256 * m64 * m16 * m8 * m4 * m2 + vec3(0.025, 0.03, 0.05) * m8 * m4);
#if SKY_Q > 0
  // the galactic band, faint, behind everything
  vec3 bandN = normalize(vec3(0.42, 0.38, 0.82));
  float bd = dot(d, bandN);
  float band = exp(-bd * bd * 30.0) * (0.35 + 0.9 * texture2D(uNoise, vec2(atan(d.x, d.z) * 0.9, bd * 2.0 + y)).b);
  col += uStars * band * vec3(0.016, 0.017, 0.024) * smoothstep(0.02, 0.3, y);
#endif
  // Clouds, in two layers.
  if (d.y > 0.0) {
    vec3 cc = vec3(0.0);
    float ca = 0.0;
#if SKY_Q > 0
    // On medium and high the heaped cloud is the volumetric one (clouds.js), laid
    // on below; the flat layer here stays for the reflection probe's cube faces.
    if (uVol < 0.5) {
#endif
    // Low layer: heaped cloud on a plane overhead. It drifts with the wind, and a
    // second, slower field bends it, so the shapes change as they go.
    vec2 p = d.xz / (d.y + 0.07);
    vec2 q = p * 0.085 + uWind;
#if SKY_Q > 0
    q += (texture2D(uNoise, p * 0.02 - uWind * 0.45 + 0.37).ba - 0.5) * 0.1;
#endif
    float n = cloudN(q);
    float dens = smoothstep(uCover, uCover + 0.24, n);
    // Light: how much cloud lies between this point and the sun, a step or two
    // toward it (Beer's law). Edges toward the sun light up; the far side and
    // the thick middle fall into the cloud's own shadow.
    float n1 = cloudL(q + sxz * 0.03);
#if SKY_Q > 1
    float n2 = cloudL(q + sxz * 0.075);
    float od = max(n1 - uCover, 0.0) * 4.0 + max(n2 - uCover, 0.0) * 2.5;
#else
    float od = max(n1 - uCover, 0.0) * 6.0;
#endif
    float sunLit = exp(-od * 1.1);
    // Looking away from the sun shows the sides it lights; toward it, the shaded ones.
    float face = 0.5 - 0.5 * dot(d, uSunDir);
    float l = 0.2 + 0.6 * sunLit * (0.7 + 0.3 * face) + 0.2 * (1.0 - dens);
    // Under a closed deck (rain) the light comes down through it: where the deck
    // is thin it is bright, where it is thick it is dark, with lit rims.
    float oc = smoothstep(0.45, 0.15, uCover);
    l = clamp(mix(l, 0.75 - (n - 0.45) * 1.6 + (n - n1) * 3.0, oc), 0.0, 1.0);
    cc = mix(uCloudD, uCloudL, l);
    // thin edges flare when the sun is behind them (light scattered forward)
    cc += uSunCol * uDisc * (s4 * 0.9 + s16 * s8 * s4 * s2 * 2.2) * (1.0 - dens) * (0.6 + 0.4 * low) * (0.35 + 0.65 * sunLit);
    // at night the underside takes the city's light
    cc += mix(uCity, vec3(dot(uCity, vec3(0.333))), 0.3) * (0.4 + 0.6 * dens);
    cc = mix(hz, cc, smoothstep(0.0, 0.2, d.y));            // distant clouds sink into the haze
    ca = dens * smoothstep(0.0, 0.035, d.y);
#if SKY_Q > 0
    }
#endif
#if SKY_Q > 0
    // High layer: thin streaks stretched along the wind, above the heaped cloud and
    // slower across the sky. They keep a low sun's colour after the cloud below has
    // lost it, and brighten around the sun.
    vec2 c2 = d.xz / (d.y + 0.2) * vec2(0.05, 0.016) + uWind * vec2(1.6, 0.6) + 0.5;
    float w = smoothstep(0.52, 0.85, texture2D(uNoise, c2).g * 0.7 + texture2D(uNoise, c2 * 3.1).a * 0.3);
    vec3 wc = mix(uCloudL, uCloudL * 0.45 + uSunCol * 0.65, low) * 0.95 + uSunCol * uDisc * s8 * 0.8;
    col = mix(col, wc, w * (0.34 + 0.18 * low) * smoothstep(0.02, 0.2, d.y) * (1.0 - ca));
#endif
    col = mix(col, cc, ca * 0.97);
#if SKY_Q > 0
    // The volumetric cloud: its light added, the sky behind dimmed by what it lets
    // through. It fades out over the last two degrees above the horizon, so the
    // horizon itself stays the haze, where fogged geometry meets the sky.
    if (uVol > 0.5) {
      vec4 v = texture2D(tVol, gl_FragCoord.xy * uVolPx);
      col = mix(col, col * v.a + v.rgb, smoothstep(0.0, 0.035, d.y));
    }
#endif
  }
  // below the horizon: haze, the same colour fully fogged geometry takes
  col = mix(col, hz, smoothstep(0.0, -0.03, d.y));
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

const STAR_VERT = /* glsl */`
attribute float aSize;
attribute vec3 aTint;
uniform float uPx, uTime;
varying float vB;
varying vec3 vTint;
void main() {
  float tw = 0.75 + 0.25 * sin(uTime * (2.0 + aSize * 5.0) + position.x * 0.37 + position.z * 0.11);
  vB = aSize * tw * smoothstep(8.0, 110.0, position.y);      // dimmer through the thick, lit air near the horizon
  vTint = aTint;
  vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  gl_Position = p.xyww;
  gl_PointSize = (1.0 + aSize * 1.7) * uPx;
}`;

const STAR_FRAG = /* glsl */`
uniform float uOpacity;
varying float vB;
varying vec3 vTint;
void main() {
  vec2 q = gl_PointCoord - 0.5;
  float a = smoothstep(0.5, 0.05, length(q));
  gl_FragColor = vec4(vTint * a * uOpacity * (0.25 + vB * 1.1), 1.0);
}`;

// ACES fit as three.js applies it (exposure 1), for the fog colour on the 'low' path.
function aces(c) {
  let r = c.r / 0.6, g = c.g / 0.6, b = c.b / 0.6;
  const ir = 0.59719 * r + 0.35458 * g + 0.04823 * b, ig = 0.07600 * r + 0.90834 * g + 0.01566 * b, ib = 0.02840 * r + 0.13383 * g + 0.83777 * b;
  const fit = (v) => (v * (v + 0.0245786) - 0.000090537) / (v * (0.983729 * v + 0.4329510) + 0.238081);
  const fr = fit(ir), fg = fit(ig), fb = fit(ib);
  r = 1.60475 * fr - 0.53108 * fg - 0.07367 * fb; g = -0.10208 * fr + 1.10813 * fg - 0.00605 * fb; b = -0.00327 * fr - 0.07276 * fg + 1.07602 * fb;
  const enc = (v) => { v = Math.min(1, Math.max(0, v)); return v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055; };
  c.r = enc(r); c.g = enc(g); c.b = enc(b);
  return c;
}

export class Sky {
  // glow: the light in the night air from below, { tint: sRGB hex, k: strength } (default the
  // highway's city: sodium orange). A trial venue passes its own (TrackWorld.skyGlow): a small
  // town or open country lights its clouds far less, and not orange.
  constructor({ scene, glow = null }) {
    this.scene = scene;
    this._glowCol = glow ? new THREE.Color(glow.tint).multiplyScalar(glow.k) : CITY_GLOW.clone();
    this._hours = 12;
    this._night = 0;
    this._alt = 1;
    this._shadows = true;
    this._haze = 0.25;
    this._lightI = 3;
    this._time = 0;
    this._direct = false;            // true when the last frame went straight to the screen (no post)
    this._mapSize = SHADOW_MAP;
    this._half = SHADOW_HALF;

    this._sunDir = new THREE.Vector3(0, 1, 0);     // true direction of the active body
    this._sunBody = new THREE.Vector3(0, 1, 0);    // the sun itself, even when below the horizon
    this._moonDir = new THREE.Vector3(0.42, 0.62, 0.66).normalize();
    this._lightDir = new THREE.Vector3(0, 1, 0);   // direction the lamp shines from (kept off the horizon)
    this._right = new THREE.Vector3();
    this._up = new THREE.Vector3();
    this._fogColor = new THREE.Color();
    this._cur = {};
    for (const f of COLOR_FIELDS) this._cur[f] = new THREE.Color();
    this._cover = 0.55;
    this._rain = 0;        // 0 clear .. 1 steady rain (setWeather)
    this._flash = 0;       // 0..1 lightning (setFlash)
    this._fillSky = new THREE.Color();
    this._fillGround = new THREE.Color();

    // What the World's materials need to match the sky (read through scene.userData.hsSky).
    // air, airFall and covered are for the post pipeline's aerial perspective.
    this._pub = {
      zen: new THREE.Color(), hor: new THREE.Color(), away: new THREE.Color(), sunCol: new THREE.Color(),
      glow: new THREE.Color(), city: new THREE.Color(), sunDir: this._sunBody, night: 0,
      air: 0, airFall: AIR_FALL, covered: 0,
    };
    scene.userData.hsSky = this._pub;

    // Lights
    this.sun = new THREE.DirectionalLight(0xffffff, 3);
    this.sun.castShadow = true;
    const sh = this.sun.shadow;
    sh.mapSize.set(SHADOW_MAP, SHADOW_MAP);
    sh.camera.left = -SHADOW_HALF; sh.camera.right = SHADOW_HALF;
    sh.camera.top = SHADOW_HALF; sh.camera.bottom = -SHADOW_HALF;
    sh.camera.near = 20; sh.camera.far = LIGHT_DIST * 2;
    sh.camera.updateProjectionMatrix();
    sh.bias = -0.0004;
    sh.normalBias = 0.09;
    this.hemi = new THREE.HemisphereLight(0xffffff, 0x444444, 1);
    scene.add(this.sun, this.sun.target, this.hemi);

    // Fog
    this.fog = new THREE.Fog(0xbcd2ea, 300, 1400);
    scene.fog = this.fog;

    // Dome
    this._noise = makeNoiseTexture();
    this._domeMat = new THREE.ShaderMaterial({
      vertexShader: DOME_VERT,
      fragmentShader: DOME_FRAG,
      defines: { SKY_Q: 2 },
      uniforms: {
        uZen: { value: this._pub.zen }, uHor: { value: this._pub.hor }, uAway: { value: this._pub.away },
        uSunCol: { value: this._pub.sunCol }, uCloudL: { value: new THREE.Color() }, uCloudD: { value: new THREE.Color() },
        uGlow: { value: this._pub.glow }, uCity: { value: this._pub.city }, uBelt: { value: new THREE.Color() },
        uSunDir: { value: this._sunBody }, uMoonDir: { value: this._moonDir },
        uDisc: { value: 1 }, uNight: { value: 0 }, uStars: { value: 0 }, uCover: { value: 0.55 }, uTime: { value: 0 },
        uWind: { value: new THREE.Vector2() }, uNoise: { value: this._noise },
        tVol: { value: null }, uVolPx: { value: new THREE.Vector2(1, 1) }, uVol: { value: 0 },
      },
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
    });
    this.dome = new THREE.Mesh(new THREE.SphereGeometry(300, 48, 24), this._domeMat);
    this.dome.frustumCulled = false;
    this.dome.renderOrder = 50;       // after the other opaque meshes, so early-z skips hidden sky
    this.dome.matrixAutoUpdate = false;
    // The occlusion pass redraws the scene with a normal material and real depth: keep the
    // dome out of it (it would read as a wall 300 m away). Elsewhere, note whether the
    // frame goes straight to the screen, which decides how the plain fog colour is encoded.
    this.dome.onBeforeRender = (renderer, scn, cam) => {
      if (scn.overrideMaterial) { this.dome.geometry.drawRange.count = 0; return; }
      this._direct = renderer.getRenderTarget() === null;
      // the volumetric clouds only for the camera they were marched for this frame
      const u = this._domeMat.uniforms, c = this.clouds;
      u.uVol.value = c.camera === cam && c.texture ? 1 : 0;
      if (u.uVol.value) { u.tVol.value = c.texture; u.uVolPx.value.set(1 / c.size.x, 1 / c.size.y); }
    };
    this.dome.onAfterRender = () => { this.dome.geometry.drawRange.count = Infinity; };
    scene.add(this.dome);

    // Volumetric clouds (clouds.js), marched just before the scene is drawn, for
    // the camera it is drawn with: not the reflection probe's cube faces, not a
    // pass that swaps every material out.
    this.clouds = new Clouds(this._noise, HAZE_GLSL);
    this._cloudsOff = false;            // true: the dome's flat clouds, as before this pass (for A/B timing)
    const before = scene.onBeforeRender;
    this._sceneBefore = before;
    scene.onBeforeRender = (renderer, scn, cam, target) => {
      before.call(scn, renderer, scn, cam, target);
      if (scn.overrideMaterial || !cam.isPerspectiveCamera || (cam.parent && cam.parent.isCubeCamera) || (target && target.isWebGLCubeRenderTarget) || !this.dome.visible) return;
      const q = (scn.userData && scn.userData.hsQuality) || 'high';
      let w, h;
      if (target) { w = target.width; h = target.height; } else { renderer.getDrawingBufferSize(_v2); w = _v2.x; h = _v2.y; }
      // (none under a roof: a tunnel shows no sky but its far mouth, which the flat clouds serve)
      this.clouds.render(renderer, cam, w, h, q, this._cloudsOff || (this._covered || 0) > 0.97);
    };

    // Stars
    const n = 2600, pos = new Float32Array(n * 3), size = new Float32Array(n), tint = new Float32Array(n * 3);
    let s = 7919;
    const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
    for (let i = 0; i < n; i++) {
      const y = 0.02 + rnd() * 0.98, a = rnd() * Math.PI * 2, r = Math.sqrt(1 - y * y);
      pos[i * 3] = Math.cos(a) * r * 300; pos[i * 3 + 1] = y * 300; pos[i * 3 + 2] = Math.sin(a) * r * 300;
      size[i] = Math.pow(rnd(), 4.5);
      const k = rnd();          // colour temperature: most white-blue, some warm
      const c = k < 0.6 ? [0.82, 0.88, 1.0] : k < 0.85 ? [1.0, 0.96, 0.9] : k < 0.95 ? [1.0, 0.84, 0.66] : [0.7, 0.8, 1.0];
      tint[i * 3] = c[0]; tint[i * 3 + 1] = c[1]; tint[i * 3 + 2] = c[2];
    }
    const sg = new THREE.BufferGeometry();
    sg.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    sg.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
    sg.setAttribute('aTint', new THREE.BufferAttribute(tint, 3));
    this._starMat = new THREE.ShaderMaterial({
      vertexShader: STAR_VERT, fragmentShader: STAR_FRAG,
      uniforms: { uOpacity: { value: 0 }, uTime: { value: 0 }, uPx: { value: Math.min(2, (typeof window !== 'undefined' && window.devicePixelRatio) || 1) } },
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
    });
    this.stars = new THREE.Points(sg, this._starMat);
    this.stars.frustumCulled = false;
    this.stars.renderOrder = -20;     // first of the transparent pass, under everything else
    this.stars.matrixAutoUpdate = false;
    scene.add(this.stars);

    this.setTime(12);
  }

  // 0..24, 12 = noon, 19 = sunset, 0 = midnight. Cheap enough to call every frame.
  setTime(hours) {
    const h = ((hours % 24) + 24) % 24;
    if (this.clouds && Math.abs(h - this._hours) > 0.2 && Math.abs(h - this._hours) < 23.8) this.clouds.reset();
    this._hours = h;

    // Sun path: up at 5, down at 19, rising behind the car and setting ahead of it (+Z),
    // leaning toward the driver's right so noon shadows are not straight down.
    const s = (h - 5) / 14;
    const alt = Math.sin(Math.PI * s);
    this._alt = alt;
    this._sunBody.set(-0.38, alt * 0.92, -Math.cos(Math.PI * s)).normalize();
    this._night = smooth(0.16, -0.2, alt);

    // Keys
    let i = 0;
    while (i < KEYS.length - 2 && KEYS[i + 1].h <= h) i++;
    const a = KEYS[i], b = KEYS[i + 1];
    const t = Math.min(1, Math.max(0, (h - a.h) / (b.h - a.h)));
    const c = this._cur;
    for (let k = 0; k < COLOR_FIELDS.length; k++) {
      const f = COLOR_FIELDS[k];
      c[f].copy(a[f]).lerp(b[f], t);
    }
    let sunI = a.sunI + (b.sunI - a.sunI) * t;
    let hemiI = a.hemiI + (b.hemiI - a.hemiI) * t;
    let stars = a.stars + (b.stars - a.stars) * t;
    let disc = a.disc + (b.disc - a.disc) * t;
    this._haze = a.haze + (b.haze - a.haze) * t;
    this._cover = a.cover + (b.cover - a.cover) * t;
    let air = a.air + (b.air - a.air) * t;

    // Rain: a low grey deck in place of the hour's own sky. Little of the sun gets
    // through, the dome's even light carries the scene, and the distance closes in.
    const wx = this._rain;
    if (wx > 0) {
      const lum = (col) => col.r * 0.2126 + col.g * 0.7152 + col.b * 0.0722;
      const deck = (lum(c.zen) * 0.4 + lum(c.hor) * 0.6) * 0.58;
      const grey = (col, level, k) => { col.r += (level * 0.95 - col.r) * k; col.g += (level - col.g) * k; col.b += (level * 1.07 - col.b) * k; };
      grey(c.zen, deck * 0.86, 0.92 * wx); grey(c.hor, deck * 1.08, 0.9 * wx); grey(c.away, deck, 0.9 * wx);
      grey(c.cl, deck * 1.2, 0.9 * wx); grey(c.cd, deck * 0.5, 0.9 * wx);
      grey(c.sun, lum(c.sun), 0.6 * wx); grey(c.hs, lum(c.hs), 0.7 * wx); grey(c.hg, lum(c.hg), 0.6 * wx);
      sunI *= 1 - 0.82 * wx; hemiI *= 1 + 0.3 * wx;
      stars *= 1 - wx; disc *= 1 - wx;
      this._haze *= 1 - 0.55 * wx;
      this._cover += (0.1 - this._cover) * wx;
      air *= 1 + 1.4 * wx;             // spray and mist in the air
    }

    // The lamp is the sun while it is up and the moon once it is down. Its strength
    // passes through zero at the hand-over, so the change of direction is never seen.
    const day = alt > -0.06;
    const gate = day ? smooth(-0.06, 0.04, alt) : smooth(-0.06, -0.2, alt);
    (day ? this._sunDir.copy(this._sunBody) : this._sunDir.copy(this._moonDir));
    this._lightDir.copy(this._sunDir);
    if (this._lightDir.y < 0.13) { this._lightDir.y = 0.13; this._lightDir.normalize(); }
    this._lightI = sunI * gate;
    this.sun.color.copy(c.sun);
    this.sun.intensity = this._lightI;
    this.syncShadow();

    // Fill light. The authored hemisphere colour alone is about half of what the visible
    // dome would give, which is fine under a high sun but leaves everything outside the
    // sun's reach close to black once it is low, while the sky behind is still bright.
    // Add the dome itself (its average radiance times pi, less what buildings and
    // barriers hide), most of all from late afternoon to dusk.
    const fs = this._fillSky, fg = this._fillGround;
    const dusk = smooth(-0.3, -0.02, alt) * (1 - smooth(0.3, 0.7, alt));
    const domeK = Math.PI * (0.16 + 0.5 * dusk);
    fs.setRGB(
      (c.zen.r * 0.45 + c.hor.r * 0.3 + c.away.r * 0.25) * domeK,
      (c.zen.g * 0.45 + c.hor.g * 0.3 + c.away.g * 0.25) * domeK,
      (c.zen.b * 0.45 + c.hor.b * 0.3 + c.away.b * 0.25) * domeK);
    fs.r += c.hs.r * hemiI; fs.g += c.hs.g * hemiI; fs.b += c.hs.b * hemiI;
    // light from the whole dome is less saturated than any one patch of it
    const fl = fs.r * 0.2126 + fs.g * 0.7152 + fs.b * 0.0722, dsat = 0.15 + 0.3 * dusk;
    fs.r += (fl - fs.r) * dsat; fs.g += (fl - fs.g) * dsat; fs.b += (fl - fs.b) * dsat;
    // Light bounced off the ground: sunlit asphalt, concrete and soil (about 0.17, a little
    // warm) under the sun and the sky. Lights overpass soffits and walls turned from the sun.
    const sunGround = sunI * gate * Math.max(0, this._sunDir.y) * 0.8;
    fg.setRGB(
      0.17 * (c.sun.r * sunGround + fs.r) + c.hg.r * hemiI * 0.5,
      0.16 * (c.sun.g * sunGround + fs.g) + c.hg.g * hemiI * 0.5,
      0.14 * (c.sun.b * sunGround + fs.b) + c.hg.b * hemiI * 0.5);
    this.hemi.color.copy(fs);
    this.hemi.groundColor.copy(fg);
    this.hemi.intensity = 1;

    // Published haze inputs: the dome and the World's fog both build their colour from these.
    const p = this._pub, discOn = disc * smooth(-0.1, 0.0, alt);
    p.zen.copy(c.zen); p.hor.copy(c.hor); p.away.copy(c.away); p.sunCol.copy(c.sun);
    const low = 1 - smooth(0.0, 0.5, alt);
    p.glow.copy(c.sun).multiplyScalar(discOn * (0.25 + 0.75 * low));
    p.city.copy(this._glowCol).multiplyScalar(this._night);
    p.night = this._night;
    // Cloud shadows on the ground (post.js draws them from the clouds' own coverage
    // map): only with a sun well up and broken cloud; an overcast sky has no edges to cast.
    p.clouds = this.clouds;
    p.cloudShade = (1 - this._night) * smooth(0.12, 0.3, this._sunBody.y) * (1 - smooth(0.05, 0.5, this._rain || 0));
    p.air = air / 1000;
    this._fogColor.copy(c.away).lerp(c.hor, 0.6).add(p.city);
    this._applyFogColor();

    const u = this._domeMat.uniforms;
    // the belt of Venus: from just before sunset into the first of the blue hour (and at dawn)
    const lumHor = c.hor.r * 0.2126 + c.hor.g * 0.7152 + c.hor.b * 0.0722;
    const belt = smooth(0.14, 0.02, alt) * smooth(-0.24, -0.06, alt) * (1 - wx);
    u.uBelt.value.copy(BELT).multiplyScalar(belt * (lumHor * 0.3 + 0.01));
    u.uCloudL.value.copy(c.cl); u.uCloudD.value.copy(c.cd);
    u.uDisc.value = discOn;
    u.uNight.value = this._night;
    u.uStars.value = stars;
    u.uCover.value = this._cover;
    this._cloudLight(c, alt, wx, air);
    this._starMat.uniforms.uOpacity.value = stars;
    this.stars.visible = stars > 0.01;
    this._applyFlash();
  }

  // Lightning: k 0..1 lights the cloud deck and, through the dome's fill light,
  // everything under it for an instant. Lamps and car lights are not touched,
  // so a flash reads as the sky lighting up and not as the picture overexposing.
  setFlash(k) {
    if (k === this._flash) return;
    this._flash = k;
    this._applyFlash();
  }

  // Under a roof (a tunnel): k 0..1 takes the sky's fill light away, so the car
  // and anything else lit by it is not lit by a sky it cannot see. The tunnel's
  // own lamps (world.js) light it instead. A fifth of the fill stays: bounce.
  setCovered(k) {
    if (Math.abs(k - (this._covered || 0)) < 0.002) return;
    this._covered = k;
    this._pub.covered = k;            // and no open air between the camera and the walls (post.js)
    this._applyFlash();
  }

  _applyFlash() {
    const k = this._flash || 0, u = this._domeMat.uniforms, c = this._cur;
    this.hemi.intensity = (1 + 7 * k) * (1 - 0.8 * (this._covered || 0));
    u.uCloudL.value.copy(c.cl); u.uCloudD.value.copy(c.cd);
    const v = this.clouds.uniforms;
    v.uLCol.value.copy(this._clL); v.uAmbT.value.copy(this._clT); v.uAmbB.value.copy(this._clB);
    if (k > 0) {
      const l = u.uCloudL.value, d = u.uCloudD.value;
      l.r += 0.8 * k; l.g += 0.86 * k; l.b += 1.0 * k;
      d.r += 0.3 * k; d.g += 0.33 * k; d.b += 0.42 * k;
      // the flash lights the deck from inside: most on the underside
      v.uAmbB.value.r += 0.9 * k; v.uAmbB.value.g += 0.95 * k; v.uAmbB.value.b += 1.1 * k;
      v.uAmbT.value.r += 0.4 * k; v.uAmbT.value.g += 0.42 * k; v.uAmbT.value.b += 0.5 * k;
    }
  }

  // The volumetric clouds' light for the hour (clouds.js). The light is the sun
  // while the cloud can still see it, a little past sunset (the cloud is higher
  // than the road), and it then comes from below, salmon pink; after that the moon.
  // The ambient light is the shaded cloud colour of the hour, brighter on top
  // (the sky) than on the flat base, where at night the city's glow is.
  // In rain the light comes down through the deck from above.
  _cloudLight(c, alt, wx, air) {
    if (!this._clL) { this._clL = new THREE.Color(); this._clT = new THREE.Color(); this._clB = new THREE.Color(); }
    const v = this.clouds.uniforms, L = this._clL;
    const sunGate = smooth(-0.1, 0.03, alt);
    if (alt > -0.1) {
      v.uLDir.value.copy(this._sunBody);
      L.copy(c.cl).lerp(CLOUD_DUSK, smooth(0.07, -0.07, alt)).multiplyScalar(sunGate * 0.85);
    } else {
      v.uLDir.value.copy(this._moonDir);
      L.copy(c.cl).multiplyScalar(smooth(-0.1, -0.26, alt) * 0.9);
    }
    if (wx > 0) {
      v.uLDir.value.lerp(_up, wx).normalize();
      L.multiplyScalar(1 - 0.3 * wx);
    }
    const city = this._pub.city;
    this._clT.copy(c.cd).multiplyScalar(0.8 + 0.3 * wx);
    // (the city's glow, a little greyed, on the base)
    const cg = (city.r + city.g + city.b) / 3;
    this._clB.copy(c.cd).multiplyScalar(0.42 - 0.07 * wx).add(_c1.setRGB(cg + (city.r - cg) * 0.7, cg + (city.g - cg) * 0.7, cg + (city.b - cg) * 0.7).multiplyScalar(2.6));
    v.uUnder.value = smooth(0.03, -0.05, alt) * sunGate * (1 - wx);
    L.multiplyScalar(1.15 + 0.9 * wx);
    // (a little less cloud than the flat layer had: from the side, heaped cloud fills more of the view)
    v.uCover.value = this._cover + (0.05 + 0.03 * smooth(0.5, 0.1, alt) * smooth(-0.3, -0.05, alt)) * (1 - wx) + 0.19 * wx;
    v.uBase.value = 800 - 450 * wx;
    v.uThick.value = 1500 - 500 * wx;
    v.uSigma.value = 0.008 - 0.005 * wx;
    v.uSigmaL.value = 0.004 - 0.001 * wx;
    // light from high up (or through a rain deck) reads the cloud standing above; a low one steps toward it
    v.uColW.value = Math.max(smooth(0.35, 0.8, v.uLDir.value.y), wx);
    v.uGain.value = 20 - 15 * wx;
    v.uSpan.value = 0.4 - 0.1 * wx;
    v.uL1.value = 150; v.uL2.value = 650;
    v.uSag.value = 0.25 * wx;
    v.uMs.value = 0.22;
    v.uHazeK.value = air / 1000 * 0.12;
    // (distant cloud near a low sun takes the haze without most of the sun's glow: it stays a shape against it)
    v.uHzAway.value.copy(this._pub.away); v.uHzHor.value.copy(this._pub.hor); v.uHzGlow.value.copy(this._pub.glow).multiplyScalar(0.4); v.uHzCity.value.copy(city);
    v.uSunDir.value.copy(this._sunBody);
  }

  // 0 clear .. 1 steady rain: the sky clouds over, the sun fades, the haze thickens.
  setWeather(rain) {
    const r = Math.min(1, Math.max(0, rain));
    if (Math.abs(r - this._rain) < 0.004 && !(r === 0 && this._rain !== 0)) return;
    this._rain = r;
    this.setTime(this._hours);
  }

  // Three applies the plain fog after tone mapping when it draws straight to the screen:
  // there the fog colour has to be the tone-mapped, encoded one to meet the (tone-mapped) dome.
  _applyFogColor() {
    this.fog.color.copy(this._fogColor);
    if (this._direct) aces(this.fog.color);
  }

  // Keep the dome and the shadow lamp centred on the player.
  update(dt, focus) {
    this._time += dt;
    const u = this._domeMat.uniforms;
    u.uTime.value = this._time % 1000;
    u.uWind.value.set((this._time * 0.0016) % 64, (this._time * 0.0007) % 64);
    this.clouds.wind.set(this._time * 6.0, this._time * 2.4);       // metres: a light breeze across the road
    this._starMat.uniforms.uTime.value = this._time % 1000;
    this._applyFogColor();

    // Tier: cheaper clouds and a smaller shadow map on 'low' (the World says which tier).
    const q = (this.scene.userData && this.scene.userData.hsQuality) || 'high';
    const skyQ = q === 'low' ? 0 : q === 'medium' ? 1 : 2;
    if (this._domeMat.defines.SKY_Q !== skyQ) { this._domeMat.defines.SKY_Q = skyQ; this._domeMat.needsUpdate = true; }
    const size = q === 'low' ? 1024 : q === 'medium' ? 1536 : SHADOW_MAP, half = q === 'low' ? 64 : SHADOW_HALF;
    if (size !== this._mapSize || half !== this._half) {
      this._mapSize = size; this._half = half;
      const sh = this.sun.shadow;
      sh.mapSize.set(size, size);
      sh.camera.left = -half; sh.camera.right = half; sh.camera.top = half; sh.camera.bottom = -half;
      sh.camera.updateProjectionMatrix();
      if (sh.map) { sh.map.dispose(); sh.map = null; }
    }

    this.dome.matrix.makeTranslation(focus.x, focus.y, focus.z);
    this.dome.matrixWorldNeedsUpdate = true;
    this.stars.matrix.copy(this.dome.matrix);
    this.stars.matrixWorldNeedsUpdate = true;

    // The shadow box sits ahead of the car, where the camera looks. Snap it to whole
    // texels so shadow edges do not crawl as the car moves.
    const d = this._lightDir, r = this._right, up = this._up;
    r.set(d.z, 0, -d.x).normalize();          // up(0,1,0) x d
    up.crossVectors(d, r);
    const texel = (this._half * 2) / this._mapSize;
    const ax = focus.x, ay = focus.y, az = focus.z + SHADOW_AHEAD * (this._half / SHADOW_HALF);
    const fx = ax * r.x + ay * r.y + az * r.z;
    const fy = ax * up.x + ay * up.y + az * up.z;
    const ox = Math.round(fx / texel) * texel - fx;
    const oy = Math.round(fy / texel) * texel - fy;
    const cx = ax + r.x * ox + up.x * oy;
    const cy = ay + r.y * ox + up.y * oy;
    const cz = az + r.z * ox + up.z * oy;
    this.sun.target.position.set(cx, cy, cz);
    this.sun.position.set(cx + d.x * LIGHT_DIST, cy + d.y * LIGHT_DIST, cz + d.z * LIGHT_DIST);
    this.sun.target.updateMatrixWorld();

    const view = (this.scene.userData && this.scene.userData.viewDistance) || 1400;
    this.fog.far = view * 0.97;
    this.fog.near = view * this._haze;
  }

  // 0 in full day .. 1 in full night, smooth through dusk and dawn.
  get night() { return this._night; }

  // Unit vector toward the sun, or toward the moon once the sun is down. Do not mutate.
  get sunDirection() { return this._sunDir; }

  // Current time of day in hours.
  get time() { return this._hours; }

  setShadows(on) {
    this._shadows = !!on;
    this.syncShadow();
  }

  // castShadow follows only the quality setting, never the time of day. Turning
  // it off at dusk took the directional shadow out of every lit material's
  // program key, so three.js rebuilt some 35 shaders in one frame: a freeze of
  // 0.75-1.1 s at nightfall (measured 2026-11-20), and another at dawn. In the
  // dark the shadow map just stops being redrawn; the stale map is multiplied
  // by a light under 0.02 and cannot be seen.
  syncShadow() {
    this.sun.castShadow = this._shadows;
    this.sun.shadow.autoUpdate = this._lightI > 0.02;
  }

  dispose() {
    this.scene.remove(this.sun, this.sun.target, this.hemi, this.dome, this.stars);
    if (this.scene.fog === this.fog) this.scene.fog = null;
    if (this.scene.userData && this.scene.userData.hsSky === this._pub) delete this.scene.userData.hsSky;
    if (this.sun.shadow.map) this.sun.shadow.map.dispose();
    this.dome.geometry.dispose(); this._domeMat.dispose();
    this.clouds.dispose();
    if (this.scene.onBeforeRender !== this._sceneBefore) this.scene.onBeforeRender = this._sceneBefore;
    this.stars.geometry.dispose(); this._starMat.dispose();
    this._noise.dispose();
  }
}
