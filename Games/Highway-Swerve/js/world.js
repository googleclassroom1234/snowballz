// World: the endless highway. Road shape as pure functions of z, a seeded
// sequence of zones (city, tunnel, bridge, port, trench), streamed chunk
// geometry, knock-over construction props and decorative oncoming traffic.
//
// Conventions: metres, seconds, Y up, the road runs toward +Z, +X is the
// driver's left. Lateral position is x - centerX(z); every piece of road
// geometry is built with that same pure X offset, so the drawn barriers sit
// exactly where the physics puts them.
//
// Rendering strategy: each 120 m chunk writes its static geometry straight into
// a handful of pooled, preallocated buffers (one per material), so a chunk costs
// a few draw calls and building one allocates nothing. Night lighting is baked
// into shaders and additive sprites: there are no per-lamp lights.

import * as THREE from 'three';
import { HAZE_GLSL, noiseTexture } from './sky.js';
import { kitUniforms, loadKit } from './envkit.js';
import { CityKit, KitList, ParkedCars, PARK_MODELS, KIT_BAY, KIT_ST, KIT_GH, KIT_INSET } from './buildings.js';
import { TreeKit, TreeList, TREE_STRIDE } from './trees.js';
import { loopPlan, zoneBag, zoneKind, LAND } from './route.js';
import { ZONE_DEFS, PROFILE_U, ZONE_TEX } from './zones/index.js';
import { ZoneKit, pieceId } from './zonekit.js';
import { loadZoneTex } from './envkit.js';

// ---------------------------------------------------------------- constants

const LANES = 5;
const LANE_W = 3.7;
const SHOULDER = 1.6;
const W = 2.5 * LANE_W + SHOULDER;      // 10.85  centreline to inner face of the barrier
const BAR_W = 0.6;
const EDGE = W + BAR_W;                 // 11.45  outer foot of our barriers
const MEDIAN = 3.0;
const R2_IN = EDGE + MEDIAN + BAR_W;    // 15.05  oncoming carriageway, near edge
const R2_OUT = R2_IN + 2 * W;           // 36.75  oncoming carriageway, far edge
const D2 = (R2_IN + R2_OUT) / 2;        // 25.9   its centreline
const EDGE_L = R2_OUT + BAR_W;          // 37.35  outer foot of the far barrier
const MID_U = EDGE + MEDIAN / 2;        // 12.95  middle of the median
const DECK_C = (EDGE_L - EDGE) / 2;     // 12.95  middle of the whole deck

const CHUNK = 120;
const SEG = 6;
const RINGS = CHUNK / SEG + 1;
const BEHIND = 260;
const FAR = 1700;                       // how far the ground reaches sideways
const BLEND = 90;                       // half-length of the ground blend across a zone boundary
const LAMP_STEP = 40;
const LAMP_H = 11.2;
const LAMP_REACH = 7.2;                 // lateral position of a lamp head (matches the road shader)

const TUN_WALL_H = 5.2;
const TUN_RISE = 2.6;
const TUN_HW = EDGE + 0.9;              // 12.35  face of the tunnel wall: a raised walkway behind each barrier
const TUN_WK = 1.0;                     // walkway top, level with the barrier's top
const TUN_PT = 4.3;                     // top of the wall cladding (enamelled panels), 6 cm proud of the wall
const TUN_PD = 0.06;
// Tunnel cross-section: right walkway, cladding, the step to the concrete band, the arch, and
// down the left wall the same way.
const TUN_NA = 8;
const TUN_PU = [], TUN_PV = [];
{
  TUN_PU.push(-(TUN_HW - TUN_PD), -(TUN_HW - TUN_PD)); TUN_PV.push(TUN_WK, TUN_PT);
  for (let i = 0; i <= TUN_NA; i++) { const a = Math.PI * i / TUN_NA; TUN_PU.push(-TUN_HW * Math.cos(a)); TUN_PV.push(TUN_WALL_H + TUN_RISE * Math.sin(a)); }
  TUN_PU.push(TUN_HW - TUN_PD, TUN_HW - TUN_PD); TUN_PV.push(TUN_PT, TUN_WK);
  TUN_PU.splice(2, 0, -TUN_HW); TUN_PV.splice(2, 0, TUN_PT);
  TUN_PU.splice(TUN_PU.length - 2, 0, TUN_HW); TUN_PV.splice(TUN_PV.length - 2, 0, TUN_PT);
}
// Height of the arch over cross-section position u (on its polygon, as built).
function tunArch(u) {
  const a = Math.acos(Math.max(-1, Math.min(1, -u / TUN_HW))), f = a / Math.PI * TUN_NA, i = Math.min(TUN_NA - 1, Math.floor(f)), t = f - i;
  return TUN_WALL_H + TUN_RISE * (Math.sin(Math.PI * i / TUN_NA) * (1 - t) + Math.sin(Math.PI * (i + 1) / TUN_NA) * t);
}
// Two rows of luminaires under the arch, over the outer lanes' edges: one fitting every 6 m
// (centres at z = 3 mod 6), 1.6 m long, end to end through the threshold zone by day.
const TUN_LU = TUN_HW - 1.6;
const TUN_LUT_N = 64, TUN_LUT_Z = 48;     // the light table's size (makeTunnelLUT)
const TUN_GAIN = 19;                      // luminaire output (light at the road's centre about 0.6 x uTunI)
const TUN_LV = tunArch(TUN_LU) - 0.24;
const PORTAL_P = 2.6, PORTAL_T = 1.0;      // the hood round a tunnel mouth: how far its crown stands out, its thickness
const SUN_LEN = 36;                       // the sun screen over the approach to an entrance
const TUN_EYE = 0.045;                    // the tube's light seen from outside by day (see World.update)
const TUN_DAYK = 1.0;                     // daylight in at the mouths (hsTunDay)
// Length of the fitting centred d metres past the entrance and e short of the exit: the always-on
// 1.6 m plus the reinforcement (by day only) that eases the eye in and, a little, back out.
function tunExtra(d, e) {
  return Math.max(d > -1 ? 1.6 * (1 - smooth01((d - 96) / 54)) : 0, e > -1 ? 0.8 * (1 - smooth01((e - 48) / 24)) : 0);
}

const ORIGIN_P = 3840;
const QUAY = 226;                       // port: lateral distance of the quay edge (right side)                  // the shaders' floating origin moves in these steps (see the shaders)

const QUALITY = {
  low:    { view: 720,  far: 0, density: 0.55, traffic: 8,  cableStep: 40, castBldg: false, extras: false, behind: BEHIND, kit: 0, park: 0 },
  medium: { view: 1080, far: 1, density: 0.8,  traffic: 14, cableStep: 20, castBldg: false, extras: true,  behind: 480, kit: 230, park: 200 },
  high:   { view: 1440, far: 2, density: 1.0,  traffic: 22, cableStep: 20, castBldg: true,  extras: true,  behind: 720, kit: 270, park: 260 },
};


const lin = (hex) => { const c = new THREE.Color(hex); return [c.r, c.g, c.b]; };
const C_BAR_LO = lin(0x8a8a86), C_BAR_HI = lin(0xbdbcb6), C_BAR_TOP = lin(0xc6c5bf);
const C_WALL_LO = lin(0x8f8b84), C_WALL_HI = lin(0xa8a59d), C_CAP = lin(0xb6b3ab);
const C_DARK = [0.010, 0.012, 0.018];
const C_MEDIAN = lin(0x76746f);
const C_METAL = lin(0x8d9299);
const C_PYLON = lin(0xc9cbce), C_CABLE = lin(0xdfe2e6);
const C_OVER = lin(0x9d9a93);
const GROUND = {
  city: lin(0x34373d), port: lin(0x77756f), trench: lin(0x5b5a58), tunnel: lin(0x4a5a3c), bridge: lin(0x3a4046),
};
for (const id in ZONE_DEFS) GROUND[id] = lin(ZONE_DEFS[id].ground);
const BLDG_TINTS = [lin(0xe6e1d8), lin(0xc9c5bf), lin(0xa9b3c4), lin(0xd4b29e), lin(0x9aa0a8), lin(0xefe9df), lin(0xb7a48c), lin(0x8794a8)];
const CONTAINER_COLS = [lin(0xa8402c), lin(0x2f5f9a), lin(0x2f7a55), lin(0xc9762a), lin(0xd8d5cc), lin(0x7b2f2a), lin(0x3a8f9a), lin(0xc7a534), lin(0x5a5f66)];
const LAMP_COL = [1.0, 0.74, 0.44];
const NEON = [[1.0, 0.25, 0.55], [0.2, 0.85, 1.0], [1.0, 0.75, 0.2], [0.55, 0.35, 1.0], [0.3, 1.0, 0.55]];

// ---------------------------------------------------------------- small maths

function hash32(a, b) {
  let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul((b | 0) + 0x7f4a7c15, 0xc2b2ae35);
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
  return (h ^ (h >>> 16)) >>> 0;
}
// Two independent generator states: one for chunk scenery, one for zone layout
// (zones may be generated in the middle of a chunk build).
let RS = 1, ZS = 1;
function rseed(s) { RS = s >>> 0; }
function rnd() {
  RS = (RS + 0x6D2B79F5) >>> 0;
  let t = RS;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
function zrnd() {
  ZS = (ZS + 0x6D2B79F5) >>> 0;
  let t = ZS;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const rr = (a, b) => a + (b - a) * rnd();
const smooth01 = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
const mod = (a, n) => ((a % n) + n) % n;

// Envelope that keeps the first 300 m either side of z = 0 straight and flat.
let ENV = 0, DENV = 0;
let LOOP = 0;                    // metres round the shared highway's loop (route.js loopPlan), or 0: a road without end
function env(z) {
  if (LOOP) z -= LOOP * Math.round(z / LOOP);          // straight and level at the seam of every lap
  const a = z < 0 ? -z : z;
  if (a >= 1300) { ENV = 1; DENV = 0; return; }
  if (a <= 300) { ENV = 0; DENV = 0; return; }
  const t = (a - 300) / 1000;
  ENV = t * t * t * (t * (6 * t - 15) + 10);
  DENV = (30 * t * t * (t - 1) * (t - 1) / 1000) * (z < 0 ? -1 : 1);
}

// ---------------------------------------------------------------- textures

function makeCanvas(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; }
function toTexture(c, { repeatS = true, repeatT = true, aniso = 4, srgb = true } = {}) {
  const t = new THREE.CanvasTexture(c);
  t.wrapS = repeatS ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  t.wrapT = repeatT ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  t.anisotropy = aniso;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
// Linear data texture (no colour conversion), mipmapped and tiling.
function dataTexture(data, w, h, aniso = 8) {
  const t = new THREE.DataTexture(data, w, h, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true; t.anisotropy = aniso;
  t.needsUpdate = true;
  return t;
}
function lcg(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }
function grain(g, w, h, amount, seed) {
  const r = lcg(seed), img = g.getImageData(0, 0, w, h), d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const n = (r() - 0.5) * amount;
    d[i] += n; d[i + 1] += n; d[i + 2] += n;
  }
  g.putImageData(img, 0, 0);
}

// Asphalt micro detail, 2.4 m tile: packed stones in a darker binder, a few voids.
// R albedo, G roughness, BA tangent-space normal (x across the road, y along it).
function makeRoadDetail() {
  const s = 512, N = s * s, h = new Float32Array(N), alb = new Float32Array(N), rg = new Float32Array(N), r = lcg(77);
  for (let i = 0; i < N; i++) { h[i] = r() * 0.08; alb[i] = 0.3 + (r() - 0.5) * 0.12; rg[i] = 0.92; }
  for (let k = 0; k < 5600; k++) {
    const cx = Math.floor(r() * s), cy = Math.floor(r() * s), rad = 1.4 + Math.pow(r(), 2.2) * 6.5, ht = 0.55 + r() * 0.45;
    const br = r() < 0.14 ? 0.12 + r() * 0.14 : 0.42 + r() * 0.55;
    const el = 0.55 + r() * 0.6, ang = r() * Math.PI, ca = Math.cos(ang), sa = Math.sin(ang), polish = r();
    const R = Math.ceil(rad / el) + 1;
    for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) {
      const u = (dx * ca + dy * sa) / rad, v = (-dx * sa + dy * ca) / (rad * el), d2 = u * u + v * v;
      if (d2 >= 1) continue;
      const z = ht * Math.sqrt(1 - d2), i = ((cy + dy + s) % s) * s + ((cx + dx + s) % s);
      if (z > h[i]) { h[i] = z; alb[i] = br * (0.8 + 0.2 * (1 - d2)); rg[i] = 0.55 + 0.35 * polish * d2 + 0.1 * (1 - polish); }
    }
  }
  for (let k = 0; k < 1400; k++) {                     // voids between the stones
    const cx = Math.floor(r() * s), cy = Math.floor(r() * s), rad = 0.8 + r() * 1.6;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      if (dx * dx + dy * dy > rad * rad) continue;
      const i = ((cy + dy + s) % s) * s + ((cx + dx + s) % s);
      if (h[i] < 0.3) { h[i] = -0.35; alb[i] = 0.08; rg[i] = 1; }
    }
  }
  const out = new Uint8Array(N * 4), at = (x, y) => h[((y + s) % s) * s + ((x + s) % s)];
  for (let y = 0; y < s; y++) for (let x = 0; x < s; x++) {
    const i = y * s + x, dx = (at(x + 1, y) - at(x - 1, y)) * 1.1, dy = (at(x, y + 1) - at(x, y - 1)) * 1.1;
    const l = 1 / Math.hypot(dx, dy, 1);
    out[i * 4] = Math.min(255, alb[i] * 255); out[i * 4 + 1] = Math.min(255, rg[i] * 255);
    out[i * 4 + 2] = (-dx * l * 0.5 + 0.5) * 255; out[i * 4 + 3] = (-dy * l * 0.5 + 0.5) * 255;
  }
  return dataTexture(out, s, s, 8);
}

// Road features over the carriageway width (21.7 m) and 192 m of length, tiling along the road.
// R crack sealant and seams, G repair patches, B oil and tyre marks.
function makeRoadFeatures() {
  const w = 512, h = 2048, r = lcg(4242);
  const px = (lat) => (lat + W) / (2 * W) * w, py = (z) => z / 192 * h;
  const chan = () => { const c = makeCanvas(w, h), g = c.getContext('2d'); g.fillStyle = '#000'; g.fillRect(0, 0, w, h); g.lineCap = 'round'; g.lineJoin = 'round'; return { c, g }; };
  const R = chan(), G = chan(), B = chan();
  // a wandering line drawn three times (wrapped along the tile, so it tiles)
  const snake = (g, x0, y0, len, dirx, diry, wob, width, alpha) => {
    for (const off of [-h, 0, h]) {
      g.strokeStyle = `rgba(255,255,255,${alpha})`; g.lineWidth = width;
      g.beginPath();
      let x = x0, y = y0 + off; g.moveTo(x, y);
      const n = Math.max(3, Math.round(len / 6));
      for (let i = 0; i < n; i++) {
        x += dirx * len / n + (r() - 0.5) * wob; y += diry * len / n + (r() - 0.5) * wob;
        g.lineTo(x, y);
      }
      g.stroke();
    }
  };
  // longitudinal paving joints near the lane lines, sealed in stretches
  for (const lat of [-5.55, -1.85, 1.85, 5.55, -9.0, 9.0]) {
    for (let z = 0; z < 192; z += 6 + r() * 30) {
      const len = py(4 + r() * 22);
      snake(R.g, px(lat + (r() - 0.5) * 0.3), py(z), len, (r() - 0.5) * 0.03, 1, 2.2, 1.3 + r() * 1.2, 0.55 + r() * 0.4);
    }
  }
  // transverse cracks, sealed, across a lane or two
  for (let i = 0; i < 26; i++) {
    const z = r() * 192, lat0 = -10 + r() * 14, span = 3 + r() * 12;
    snake(R.g, px(lat0), py(z), px(lat0 + span) - px(lat0), 1, (r() - 0.5) * 0.25, 3.5, 0.7 + r() * 0.5, 0.6 + r() * 0.4);   // 9.4 cm per pixel along the road: keep transverse lines thin
  }
  // meandering crack networks
  for (let i = 0; i < 40; i++) {
    const x = px(-10 + r() * 20), y = r() * h, a = r() * Math.PI * 2;
    snake(R.g, x, y, 20 + r() * 80, Math.cos(a), Math.sin(a), 9, 0.75 + r() * 0.6, 0.4 + r() * 0.45);
  }
  // repair patches: saw-cut but never quite square, softened edges, each a different age
  // (G is how fresh, so how dark). Kept inside the tile: the shader mirrors alternate tiles.
  const ragged = (g, x0, y0, x1, y1, jx, jy) => {
    g.beginPath();
    const pts = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
    for (let k = 0; k < 4; k++) {
      const [ax, ay] = pts[k], [bx, by] = pts[(k + 1) & 3], n = 3 + Math.floor(r() * 3);
      for (let t = 0; t < n; t++) {
        const f = t / n, x = ax + (bx - ax) * f + (r() - 0.5) * jx, y = ay + (by - ay) * f + (r() - 0.5) * jy;
        if (k === 0 && t === 0) g.moveTo(x, y); else g.lineTo(x, y);
      }
    }
    g.closePath();
  };
  G.g.filter = 'blur(1.6px)';
  for (let i = 0; i < 20; i++) {
    const lane = Math.floor(r() * LANES), wheel = r() < 0.65;
    const lat = (lane - 2) * LANE_W + (wheel ? (r() < 0.5 ? -0.85 : 0.85) : (r() - 0.5) * 1.2);
    const long = r() < 0.2;
    const pw = long ? 0.7 + r() * 0.6 : 0.8 + r() * (r() < 0.25 ? 2.2 : 1.1), pl = long ? 10 + r() * 22 : 1.2 + r() * 4.5;
    const z = 3 + r() * (186 - pl), fresh = 0.35 + r() * 0.65;
    const x0 = px(lat - pw / 2), x1 = px(lat + pw / 2), y0 = py(z), y1 = py(z + pl);
    G.g.fillStyle = `rgba(255,255,255,${fresh})`; ragged(G.g, x0, y0, x1, y1, 4, 3); G.g.fill();
    // a few smaller fresh patches inside old ones
    if (r() < 0.3) { G.g.fillStyle = `rgba(255,255,255,${Math.min(1, fresh + 0.3)})`; const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, hw = (x1 - x0) * 0.3, hl = (y1 - y0) * 0.25; ragged(G.g, cx - hw, cy - hl, cx + hw, cy + hl, 3, 2); G.g.fill(); }
    // sealant along the cut, patchy: mostly on the transverse edges where water gets in
    R.g.strokeStyle = `rgba(255,255,255,${0.25 + 0.35 * r()})`; R.g.lineWidth = 1.2 + r();
    R.g.beginPath(); R.g.moveTo(x0 + (r() - 0.5) * 3, y0); R.g.lineTo(x1 + (r() - 0.5) * 3, y0 + (r() - 0.5) * 3);
    R.g.moveTo(x0 + (r() - 0.5) * 3, y1); R.g.lineTo(x1 + (r() - 0.5) * 3, y1 + (r() - 0.5) * 3);
    if (r() < 0.4) { R.g.moveTo(x0, y0); R.g.lineTo(x0 + (r() - 0.5) * 3, y1); }
    R.g.stroke();
  }
  G.g.filter = 'none';
  // oil drips toward the middle of the lanes: in clusters (where traffic queues), spread
  // across the lane, of very different sizes and strengths, so they never form a row
  for (let c = 0; c < 34; c++) {
    const lane = Math.floor(r() * LANES), zc = r() * 192, n = 1 + Math.floor(r() * r() * 14), spread = 2 + r() * 14;
    for (let i = 0; i < n; i++) {
      const lat = (lane - 2) * LANE_W + (r() - 0.5) * (r() < 0.6 ? 0.9 : 2.4), z = (zc + (r() - 0.5) * spread + 192) % 192;
      const rad = 1.2 + r() * r() * 9, x = px(lat), y = py(z), el = 1.1 + r() * 1.2;
      for (const off of [-h, 0, h]) {
        const gr = B.g.createRadialGradient(x, y + off, 0, x, y + off, rad);
        gr.addColorStop(0, `rgba(255,255,255,${0.06 + r() * r() * 0.4})`); gr.addColorStop(1, 'rgba(255,255,255,0)');
        B.g.fillStyle = gr; B.g.fillRect(x - rad, y + off - rad * el, rad * 2, rad * 2 * el);
      }
    }
  }
  // skid marks: pairs of tyre tracks swerving across a lane
  for (let i = 0; i < 7; i++) {
    const lat = -7.4 + Math.floor(r() * 5) * 3.7 + (r() - 0.5), z = r() * 192, len = 14 + r() * 26, bend = (r() - 0.5) * 3.5;
    for (const o of [-0.8, 0.8]) {
      for (const off of [-h, 0, h]) {
        B.g.strokeStyle = `rgba(255,255,255,${0.35 + r() * 0.3})`; B.g.lineWidth = 0.22 * w / (2 * W) + 2;
        B.g.beginPath(); B.g.moveTo(px(lat + o), py(z) + off);
        B.g.quadraticCurveTo(px(lat + o + bend * 0.3), py(z + len * 0.5) + off, px(lat + o + bend), py(z + len) + off);
        B.g.stroke();
      }
    }
  }
  const a = R.g.getImageData(0, 0, w, h).data, b = G.g.getImageData(0, 0, w, h).data, c = B.g.getImageData(0, 0, w, h).data;
  const out = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) { out[i * 4] = a[i * 4]; out[i * 4 + 1] = b[i * 4]; out[i * 4 + 2] = c[i * 4]; out[i * 4 + 3] = 255; }
  const t = dataTexture(out, w, h, 8);
  t.wrapS = THREE.ClampToEdgeWrapping;
  return t;
}

// 4 m concrete tile, mapped flat onto the world: light, so vertex colours set the tone.
// Panel joints on two edges, rain streaks running down, mottling, pores and a few tie holes.
function makeConcrete() {
  const s = 512, c = makeCanvas(s, s), g = c.getContext('2d'), r = lcg(23);
  g.fillStyle = '#e4e2dc'; g.fillRect(0, 0, s, s);
  for (let i = 0; i < 70; i++) {                           // large soft mottling
    const x = r() * s, y = r() * s, rad = 20 + r() * 90, gr = g.createRadialGradient(x, y, 0, x, y, rad), v = r() < 0.5 ? '70,66,60' : '255,252,245';
    gr.addColorStop(0, `rgba(${v},${0.02 + r() * 0.04})`); gr.addColorStop(1, `rgba(${v},0)`);
    for (const ox of [-s, 0, s]) for (const oy of [-s, 0, s]) { g.fillStyle = gr; g.save(); g.translate(ox, oy); g.fillRect(x - rad, y - rad, rad * 2, rad * 2); g.restore(); }
  }
  for (let i = 0; i < 110; i++) {                          // rain streaks from the top of each panel down
    const x = r() * s, wdt = 1.5 + r() * 9, len = 40 + r() * 380, y0 = r() < 0.6 ? 0 : r() * s * 0.5, a = 0.04 + r() * 0.12;
    const gr = g.createLinearGradient(0, y0, 0, y0 + len);
    gr.addColorStop(0, `rgba(52,48,42,${a})`); gr.addColorStop(1, 'rgba(52,48,42,0)');
    g.fillStyle = gr; g.fillRect(x, y0, wdt, len);
  }
  for (let i = 0; i < 900; i++) {                          // pores
    g.fillStyle = `rgba(40,38,34,${0.15 + r() * 0.3})`;
    const rr0 = 0.5 + r() * 1.4; g.beginPath(); g.arc(r() * s, r() * s, rr0, 0, 7); g.fill();
  }
  grain(g, s, s, 20, 9);
  for (let i = 0; i < 4; i++) {                            // form-tie holes, two rows
    for (const y of [150, 380]) { g.fillStyle = 'rgba(28,26,24,0.55)'; g.beginPath(); g.arc(64 + i * 128, y, 3.2, 0, 7); g.fill(); g.fillStyle = 'rgba(255,255,255,0.18)'; g.beginPath(); g.arc(64 + i * 128, y + 2, 3.2, 0, 3.2); g.fill(); }
  }
  g.fillStyle = 'rgba(40,38,34,0.6)'; g.fillRect(0, 0, s, 2); g.fillRect(0, 0, 2, s);
  g.fillStyle = 'rgba(255,255,255,0.22)'; g.fillRect(0, 2, s, 1); g.fillRect(2, 0, 1, s);
  return toTexture(c, { aniso: 8 });
}

function makeGlow() {
  const s = 64, c = makeCanvas(s, s), g = c.getContext('2d');
  const gr = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
  gr.addColorStop(0, '#fff'); gr.addColorStop(0.12, '#d0d0d0'); gr.addColorStop(0.35, '#555'); gr.addColorStop(0.7, '#141414'); gr.addColorStop(1, '#000');
  g.fillStyle = gr; g.fillRect(0, 0, s, s);
  return toTexture(c, { repeatS: false, repeatT: false, aniso: 1, srgb: false });
}

// 4 m brick tile. Courses run along V (the tunnel's length), because wall quads
// map U across the wall and V along the road.
function makeBrick() {
  const s = 512, c = makeCanvas(s, s), g = c.getContext('2d'), r = lcg(31);
  g.fillStyle = '#9a8c7e'; g.fillRect(0, 0, s, s);
  const cw = 32, bl = 64;                                   // course thickness (U), brick length (V)
  for (let i = 0; i < s / cw; i++) {
    for (let j = -1; j < s / bl + 1; j++) {
      const y = j * bl + (i % 2 ? bl / 2 : 0), v = r();
      const R = 168 + v * 34, G = 98 + v * 24 + r() * 8, B = 74 + v * 16;
      g.fillStyle = `rgb(${R | 0},${G | 0},${B | 0})`;
      g.fillRect(i * cw + 2, y + 2, cw - 4, bl - 4);
      if (y + bl > s) g.fillRect(i * cw + 2, y + 2 - s, cw - 4, bl - 4);
    }
  }
  grain(g, s, s, 26, 3);
  return toTexture(c);
}

// Sign atlas. Six wide guide signs on top (2 x 3), four square construction signs below.
// All wording is generic and made up for this game.
const SIGN_TEXT = [
  ['#0d6b3d', 'Downtown', 'City Centre', 0],
  ['#0d6b3d', 'Harbour', 'Docks  Terminal', 0],
  ['#15509c', 'Toll Bridge', 'North Shore', 0],
  ['#0d6b3d', 'Tunnel', 'Stay in lane', 0],
  ['#0d6b3d', 'Exit 14', 'Market Street', 1],
  ['#15509c', 'Airport', 'Ring Road East', 0],
];
// Sign atlas, 2048 x 2048. Left half: six guide signs (2 x 3) and four square construction
// signs on top; three billboards (made-up, generic adverts) and four tree cards below.
// Right half (makeSigns2): roadside signs, message signs, plates, and shrub cards.
// Tunnel signs, all lit from within: top row (128 px cells) SOS station, emergency exit, fire
// extinguisher, lane signals (green arrow, red cross), 80 limit, a plain white panel; below,
// four and one wide plates with the distances to the two nearest exits (50 / 250 m and so on:
// the left figure is cell 8 + left / 50 - 1).
function makeTunnelSigns() {
  const c = makeCanvas(1024, 512), g = c.getContext('2d');
  g.fillStyle = '#000'; g.fillRect(0, 0, 1024, 512);
  const rrect = (x, y, w, h, rad) => { g.beginPath(); g.moveTo(x + rad, y); g.arcTo(x + w, y, x + w, y + h, rad); g.arcTo(x + w, y + h, x, y + h, rad); g.arcTo(x, y + h, x, y, rad); g.arcTo(x, y, x + w, y, rad); g.closePath(); };
  const font = (wgt, px) => { g.font = `${wgt} ${px}px Helvetica, Arial, sans-serif`; };
  g.textAlign = 'center'; g.textBaseline = 'middle';
  const panel = (x, y, w, h, bg) => { g.fillStyle = '#f2f2ee'; rrect(x + 4, y + 4, w - 8, h - 8, 10); g.fill(); g.fillStyle = bg; rrect(x + 9, y + 9, w - 18, h - 18, 7); g.fill(); };
  const runner = (x, y, k) => {
    g.save(); g.translate(x, y); g.scale(k, k);
    g.fillStyle = '#fff'; g.strokeStyle = '#fff'; g.lineCap = 'round'; g.lineJoin = 'round';
    g.beginPath(); g.arc(6, -30, 7, 0, 7); g.fill();
    g.lineWidth = 9;
    g.beginPath(); g.moveTo(2, -18); g.lineTo(-4, 6); g.stroke();                     // torso
    g.beginPath(); g.moveTo(-18, -8); g.lineTo(-6, -18); g.lineTo(2, -18); g.lineTo(12, -6); g.lineTo(22, -10); g.stroke();   // arms
    g.beginPath(); g.moveTo(-26, 26); g.lineTo(-14, 16); g.lineTo(-4, 6); g.lineTo(8, 18); g.lineTo(6, 34); g.stroke();      // legs
    g.restore();
  };
  // 0 SOS: a handset over the letters
  panel(0, 0, 128, 128, '#1d4fa6');
  g.strokeStyle = '#fff'; g.lineWidth = 11; g.lineCap = 'round';
  g.beginPath(); g.arc(64, 62, 26, Math.PI * 1.08, Math.PI * 1.92); g.stroke();
  g.fillStyle = '#fff'; rrect(30, 40, 18, 14, 4); g.fill(); rrect(80, 40, 18, 14, 4); g.fill();
  font(800, 34); g.fillText('SOS', 64, 92);
  // 1 exit: a runner and a door
  panel(128, 0, 128, 128, '#0f8a45');
  g.fillStyle = '#fff'; g.fillRect(208, 26, 6, 78); g.fillRect(208, 26, 30, 6); g.fillRect(232, 26, 6, 78);
  runner(176, 66, 1.05);
  // 2 extinguisher
  panel(256, 0, 128, 128, '#c8251d');
  g.fillStyle = '#fff'; rrect(304, 44, 32, 62, 12); g.fill(); g.fillRect(312, 32, 16, 14);
  g.strokeStyle = '#fff'; g.lineWidth = 6; g.beginPath(); g.moveTo(326, 38); g.lineTo(350, 30); g.lineTo(352, 54); g.stroke();
  // 3 lane open: green arrow down; 4 lane closed: red cross (LED matrix look)
  const led = (x, y, col, draw) => {
    g.fillStyle = '#050505'; g.fillRect(x + 2, y + 2, 124, 124);
    g.save(); g.beginPath(); g.rect(x + 2, y + 2, 124, 124); g.clip();
    g.strokeStyle = col; g.fillStyle = col; g.lineCap = 'round'; draw(); g.restore();
  };
  led(384, 0, '#3dff74', () => { g.lineWidth = 16; g.beginPath(); g.moveTo(448, 24); g.lineTo(448, 96); g.stroke(); g.beginPath(); g.moveTo(414, 66); g.lineTo(448, 102); g.lineTo(482, 66); g.stroke(); });
  led(512, 0, '#ff2a20', () => { g.lineWidth = 16; g.beginPath(); g.moveTo(538, 26); g.lineTo(614, 102); g.moveTo(614, 26); g.lineTo(538, 102); g.stroke(); });
  led(640, 0, '#ff2a20', () => { g.lineWidth = 11; g.beginPath(); g.arc(704, 64, 50, 0, 7); g.stroke(); g.fillStyle = '#fff'; font(800, 50); g.fillText('80', 704, 66); });
  // 6 plain white
  g.fillStyle = '#fff'; g.fillRect(772, 4, 120, 120);
  // distance plates
  for (let p = 0; p < 5; p++) {
    const x = (p % 4) * 256, y = 128 + (p >> 2) * 128, L = (p + 1) * 50;
    panel(x, y, 256, 128, '#0f7a3e');
    g.fillStyle = '#fff'; font(700, 30);
    g.fillText(`${L} m`, x + 64, y + 82); g.fillText(`${300 - L} m`, x + 192, y + 82);
    g.beginPath(); g.moveTo(x + 24, y + 42); g.lineTo(x + 46, y + 26); g.lineTo(x + 46, y + 58); g.closePath(); g.fill(); g.fillRect(x + 44, y + 36, 50, 12);
    g.beginPath(); g.moveTo(x + 232, y + 42); g.lineTo(x + 210, y + 26); g.lineTo(x + 210, y + 58); g.closePath(); g.fill(); g.fillRect(x + 162, y + 36, 50, 12);
    runner(x + 128, y + 62, 0.8);
  }
  return toTexture(c, { repeatS: false, repeatT: false, aniso: 4 });
}

function makeSigns() {
  const s = 1024, c = makeCanvas(2 * s, 2 * s), g = c.getContext('2d');
  g.clearRect(0, 0, 2 * s, 2 * s);
  const rrect = (x, y, w, h, rad) => { g.beginPath(); g.moveTo(x + rad, y); g.arcTo(x + w, y, x + w, y + h, rad); g.arcTo(x + w, y + h, x, y + h, rad); g.arcTo(x, y + h, x, y, rad); g.arcTo(x, y, x + w, y, rad); g.closePath(); };
  g.textBaseline = 'middle';
  SIGN_TEXT.forEach(([bg, title, sub, arrow], i) => {
    const x = (i % 2) * 512, y = (i >> 1) * 256;
    g.fillStyle = '#f4f4f0'; rrect(x + 4, y + 4, 504, 248, 22); g.fill();
    g.fillStyle = bg; rrect(x + 14, y + 14, 484, 228, 14); g.fill();
    g.fillStyle = '#f7f7f2'; g.textAlign = 'left';
    g.font = '700 74px Helvetica, Arial, sans-serif'; g.fillText(title, x + 40, y + 96);
    g.font = '500 40px Helvetica, Arial, sans-serif'; g.fillText(sub, x + 42, y + 178);
    g.save(); g.translate(x + 428, y + 128); if (arrow) g.rotate(Math.PI / 4);
    g.beginPath(); g.moveTo(0, -62); g.lineTo(42, -10); g.lineTo(15, -10); g.lineTo(15, 60); g.lineTo(-15, 60); g.lineTo(-15, -10); g.lineTo(-42, -10); g.closePath(); g.fill();
    g.restore();
  });
  const diamond = (x, word) => {
    g.save(); g.translate(x + 128, 896); g.rotate(Math.PI / 4);
    g.fillStyle = '#17120a'; rrect(-88, -88, 176, 176, 12); g.fill();
    g.fillStyle = '#f5901e'; rrect(-80, -80, 160, 160, 9); g.fill();
    g.restore();
    g.fillStyle = '#17120a'; g.textAlign = 'center'; g.font = '800 31px Helvetica, Arial, sans-serif';
    g.fillText(word, x + 128, 862); g.fillText('LANE', x + 128, 897); g.fillText('CLOSED', x + 128, 932);
  };
  diamond(0, 'RIGHT'); diamond(256, 'LEFT');
  const board = (x, dir) => {
    g.fillStyle = '#0b0b0c'; rrect(x + 10, 808, 236, 176, 10); g.fill();
    g.strokeStyle = '#ffb21e'; g.lineWidth = 17; g.lineCap = 'round'; g.lineJoin = 'round';
    for (let k = 0; k < 3; k++) {
      const cx = x + 128 + dir * (k - 1) * 62;
      g.beginPath(); g.moveTo(cx - dir * 22, 852); g.lineTo(cx + dir * 22, 896); g.lineTo(cx - dir * 22, 940); g.stroke();
    }
  };
  board(512, -1); board(768, 1);
  // billboards
  const bill = (i, draw) => { g.save(); g.translate(0, 1024 + i * 256); g.beginPath(); g.rect(0, 0, 1024, 256); g.clip(); draw(); g.restore(); };
  const font = (wgt, px) => { g.font = `${wgt} ${px}px Helvetica, Arial, sans-serif`; };
  bill(0, () => {
    const gr = g.createLinearGradient(0, 0, 1024, 256); gr.addColorStop(0, '#1d3b6e'); gr.addColorStop(1, '#2f6db0');
    g.fillStyle = gr; g.fillRect(0, 0, 1024, 256);
    g.fillStyle = '#ffd23f'; g.beginPath(); g.arc(150, 128, 78, 0, 7); g.fill();
    g.strokeStyle = '#ffd23f'; g.lineWidth = 10;
    for (let k = 0; k < 12; k++) { const a = k * Math.PI / 6; g.beginPath(); g.moveTo(150 + Math.cos(a) * 92, 128 + Math.sin(a) * 92); g.lineTo(150 + Math.cos(a) * 118, 128 + Math.sin(a) * 118); g.stroke(); }
    g.fillStyle = '#ffffff'; g.textAlign = 'left'; g.textBaseline = 'middle';
    font(800, 84); g.fillText('SOLAR ROOFS', 300, 98);
    font(500, 40); g.fillText('Your power, from your own roof', 304, 178);
  });
  bill(1, () => {
    g.fillStyle = '#b8261f'; g.fillRect(0, 0, 1024, 256);
    g.fillStyle = '#f6efe2'; g.fillRect(0, 196, 1024, 60);
    g.fillStyle = '#f6efe2'; g.beginPath(); g.ellipse(170, 112, 112, 58, 0, 0, Math.PI); g.fill();
    g.fillRect(58, 100, 224, 14);
    g.strokeStyle = '#f6efe2'; g.lineWidth = 9; g.beginPath(); g.moveTo(200, 96); g.lineTo(268, 18); g.moveTo(222, 96); g.lineTo(300, 30); g.stroke();
    g.fillStyle = '#ffffff'; g.textAlign = 'left'; g.textBaseline = 'middle';
    font(900, 92); g.fillText('NOODLE LANE', 330, 100);
    g.fillStyle = '#b8261f'; font(700, 36); g.fillText('OPEN LATE  \u2022  NEXT EXIT', 336, 226);
  });
  bill(2, () => {
    g.fillStyle = '#10261c'; g.fillRect(0, 0, 1024, 256);
    const gr = g.createLinearGradient(0, 0, 0, 256); gr.addColorStop(0, 'rgba(60,170,110,0.55)'); gr.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = gr; g.fillRect(0, 0, 1024, 256);
    g.fillStyle = '#e8f5ec'; g.textAlign = 'center'; g.textBaseline = 'middle';
    font(800, 74); g.fillText('DRIVE SAFE. ARRIVE HOME.', 512, 104);
    font(500, 38); g.fillText('Leave a gap. Every journey, every time.', 512, 186);
  });
  // tree cards: two broadleaf, a conifer, a low bush (alpha cut out)
  const r = lcg(808);
  const blob = (x, y, rad, col) => { g.fillStyle = col; g.beginPath(); g.arc(x, y, rad, 0, 7); g.fill(); };
  const leafCol = (k) => { const a = 0.75 + r() * 0.5; return `rgb(${(38 + k * 10) * a | 0},${(66 + k * 14) * a | 0},${(30 + k * 6) * a | 0})`; };
  const broad = (x0) => {
    g.fillStyle = '#3b2e22'; g.fillRect(x0 + 122, 1990, 12, 58); g.fillRect(x0 + 124, 1940, 8, 60);
    for (let i = 0; i < 260; i++) {
      const a = r() * Math.PI * 2, d = Math.sqrt(r()), x = x0 + 128 + Math.cos(a) * d * 100, y = 1880 + Math.sin(a) * d * 78;
      blob(x, y, 6 + r() * 12, leafCol(y < 1870 ? 3 : y < 1900 ? 2 : 0));
    }
  };
  broad(0); broad(256);
  { const x0 = 512; g.fillStyle = '#33281e'; g.fillRect(x0 + 124, 2000, 8, 48);
    for (let i = 0; i < 300; i++) { const t = r(), y = 1808 + t * 200, w = 12 + t * 78, x = x0 + 128 + (r() - 0.5) * 2 * w; blob(x, y, 5 + r() * 7, leafCol(t < 0.4 ? 3 : t < 0.7 ? 1 : 0)); } }
  { const x0 = 768; for (let i = 0; i < 220; i++) { const a = r() * Math.PI, d = Math.sqrt(r()), x = x0 + 128 + Math.cos(a) * d * 110, y = 2040 - Math.sin(a) * d * 90; blob(x, y, 6 + r() * 10, leafCol(y < 1980 ? 3 : 1)); } }
  g.save(); g.translate(1024, 0); makeSigns2(g, rrect, blob, leafCol, r); g.restore();
  return toTexture(c, { repeatS: false, repeatT: false, aniso: 4 });
}

// Right half of the sign atlas, drawn in its own 1024 x 2048 frame. Wide cells (512 x 256,
// _signQuad cells 10..15): a distance board, an exit advance sign, a bridge sign, a ring
// road sign, two message signs (amber on black, dot matrix). Squares (16..19): an
// emergency telephone plate, a speed limit, a route shield, crash-cushion chevrons.
// Bottom row: shrub and tree cards 8..11 (a hedge clump, a poplar, a round shrub, a shrub
// in flower). All names and numbers are made up.
function makeSigns2(g, rrect, blob, leafCol, r) {
  g.textBaseline = 'middle';
  const font = (wgt, px) => { g.font = `${wgt} ${px}px Helvetica, Arial, sans-serif`; };
  const plate = (x, y, bg) => { g.fillStyle = '#f4f4f0'; rrect(x + 4, y + 4, 504, 248, 22); g.fill(); g.fillStyle = bg; rrect(x + 14, y + 14, 484, 228, 14); g.fill(); };
  const GREEN = '#0d6b3d', BLUE = '#15509c';
  // 0: distance board
  plate(0, 0, GREEN);
  g.fillStyle = '#f7f7f2';
  [['Harbour', '2'], ['Airport', '9'], ['Northgate', '14']].forEach(([n, d], i) => {
    font(700, 52); g.textAlign = 'left'; g.fillText(n, 40, 62 + i * 66);
    g.textAlign = 'right'; g.fillText(d, 410, 62 + i * 66); font(500, 34); g.fillText('km', 470, 66 + i * 66);
  });
  // 1: exit advance sign with its number on a yellow tab
  plate(512, 0, GREEN);
  g.fillStyle = '#f2c230'; rrect(512 + 30, 26, 170, 58, 8); g.fill();
  g.fillStyle = '#111'; font(800, 40); g.textAlign = 'left'; g.fillText('EXIT 15', 512 + 42, 56);
  g.fillStyle = '#f7f7f2'; font(700, 62); g.fillText('Canal Street', 512 + 36, 136);
  font(500, 44); g.fillText('1000 m', 512 + 38, 206);
  g.save(); g.translate(512 + 440, 180); g.rotate(Math.PI / 4);
  g.beginPath(); g.moveTo(0, -48); g.lineTo(32, -8); g.lineTo(11, -8); g.lineTo(11, 46); g.lineTo(-11, 46); g.lineTo(-11, -8); g.lineTo(-32, -8); g.closePath(); g.fill(); g.restore();
  // 2: bridge sign
  plate(0, 256, BLUE);
  g.fillStyle = '#f7f7f2'; g.textAlign = 'left'; font(700, 66); g.fillText('North Shore', 40, 256 + 92);
  font(500, 42); g.fillText('Toll Bridge', 42, 256 + 176); g.textAlign = 'right'; font(700, 54); g.fillText('5 km', 474, 256 + 176);
  // 3: ring road
  plate(512, 256, GREEN);
  g.fillStyle = '#f7f7f2'; g.textAlign = 'left'; font(700, 66); g.fillText('Ring Road', 512 + 40, 256 + 92);
  font(500, 42); g.fillText('City Centre', 512 + 42, 256 + 176); g.textAlign = 'right'; font(700, 54); g.fillText('4 km', 512 + 474, 256 + 176);
  // 4, 5: message signs, amber dots on black
  const vms = (x, y, l1, l2) => {
    g.fillStyle = '#16181a'; g.fillRect(x, y, 512, 256);
    g.fillStyle = '#050505'; g.fillRect(x + 16, y + 16, 480, 224);
    g.fillStyle = '#ffb02a'; g.textAlign = 'center'; font(800, 78); g.fillText(l1, x + 256, y + 82); g.fillText(l2, x + 256, y + 176);
    g.fillStyle = '#050505';
    for (let k = 16; k < 240; k += 7) g.fillRect(x + 16, y + k, 480, 3);
    for (let k = 16; k < 496; k += 7) g.fillRect(x + k, y + 16, 3, 224);
  };
  vms(0, 512, 'RAIN', 'SLOW DOWN'); vms(512, 512, 'TUNNEL', '4 MIN');
  // 20, 21 (the row under the squares): fair-weather messages
  vms(0, 1024, 'DRIVE', 'SAFELY'); vms(512, 1024, 'SPEED', 'CHECKS');
  // squares
  const sq = (i) => i * 256;
  g.fillStyle = '#f4f4f0'; rrect(sq(0) + 30, 798, 196, 196, 16); g.fill();
  g.fillStyle = BLUE; rrect(sq(0) + 40, 808, 176, 176, 12); g.fill();
  g.fillStyle = '#f7f7f2'; g.textAlign = 'center'; font(800, 52); g.fillText('SOS', sq(0) + 128, 944);
  g.save(); g.translate(sq(0) + 128, 862); g.lineWidth = 16; g.strokeStyle = '#f7f7f2'; g.lineCap = 'round';
  g.beginPath(); g.arc(0, 18, 46, Math.PI * 1.12, Math.PI * 1.88); g.stroke(); g.fillRect(-52, 0, 26, 18); g.fillRect(26, 0, 26, 18); g.restore();
  g.fillStyle = '#ffffff'; g.beginPath(); g.arc(sq(1) + 128, 896, 104, 0, 7); g.fill();
  g.fillStyle = '#c4191f'; g.beginPath(); g.arc(sq(1) + 128, 896, 104, 0, 7); g.arc(sq(1) + 128, 896, 80, 0, 7, true); g.fill();
  g.fillStyle = '#111'; font(800, 92); g.fillText('80', sq(1) + 128, 900);
  g.fillStyle = '#f4f4f0'; rrect(sq(2) + 36, 812, 184, 168, 20); g.fill();
  g.fillStyle = GREEN; rrect(sq(2) + 46, 822, 164, 148, 14); g.fill();
  g.fillStyle = '#f2c230'; font(900, 92); g.fillText('R4', sq(2) + 128, 900);
  g.save(); g.beginPath(); g.rect(sq(3), 768, 256, 256); g.clip();
  g.fillStyle = '#f2c230'; g.fillRect(sq(3), 768, 256, 256); g.fillStyle = '#111';
  for (let k = -4; k < 6; k++) { g.beginPath(); const x = sq(3) + k * 64; g.moveTo(x, 768); g.lineTo(x + 32, 768); g.lineTo(x + 32 + 128, 1024); g.lineTo(x + 128, 1024); g.closePath(); g.fill(); }
  g.restore();
  // two more billboards (world pass 10), full width in the free rows at 1280 and 1536; made-up brands
  const font2 = (wgt, px) => { g.font = `${wgt} ${px}px Helvetica, Arial, sans-serif`; };
  const bill2 = (y, draw) => { g.save(); g.translate(0, y); g.beginPath(); g.rect(0, 0, 1024, 256); g.clip(); draw(); g.restore(); };
  bill2(1280, () => {
    const gr = g.createLinearGradient(0, 0, 1024, 0); gr.addColorStop(0, '#3b2416'); gr.addColorStop(1, '#6b4226');
    g.fillStyle = gr; g.fillRect(0, 0, 1024, 256);
    g.fillStyle = '#f3e6cf'; g.beginPath(); g.ellipse(150, 150, 70, 22, 0, 0, 7); g.fill();
    g.fillRect(96, 74, 108, 76); g.beginPath(); g.ellipse(150, 74, 54, 14, 0, 0, 7); g.fill();
    g.strokeStyle = '#f3e6cf'; g.lineWidth = 12; g.beginPath(); g.arc(214, 108, 24, -1.2, 1.2); g.stroke();
    g.strokeStyle = 'rgba(243,230,207,0.6)'; g.lineWidth = 6;
    for (const dx of [-18, 0, 18]) { g.beginPath(); g.moveTo(150 + dx, 52); g.bezierCurveTo(140 + dx, 34, 162 + dx, 26, 150 + dx, 8); g.stroke(); }
    g.fillStyle = '#f3e6cf'; g.textAlign = 'left'; g.textBaseline = 'middle';
    font2(900, 96); g.fillText('LUMA COFFEE', 290, 104);
    g.fillStyle = '#e0a55a'; font2(600, 40); g.fillText('Roasted by the harbour since 1998', 296, 192);
  });
  bill2(1536, () => {
    const gr = g.createLinearGradient(0, 0, 0, 256); gr.addColorStop(0, '#08506e'); gr.addColorStop(1, '#0a7f8f');
    g.fillStyle = gr; g.fillRect(0, 0, 1024, 256);
    g.fillStyle = 'rgba(255,255,255,0.12)';
    for (let k = 0; k < 7; k++) { g.beginPath(); g.arc(70 + k * 150, 300, 120, 0, 7); g.fill(); }
    g.fillStyle = '#ffffff'; g.beginPath(); g.moveTo(80, 128); g.quadraticCurveTo(150, 60, 230, 120); g.quadraticCurveTo(250, 100, 262, 86); g.lineTo(258, 156); g.quadraticCurveTo(246, 140, 230, 136); g.quadraticCurveTo(150, 196, 80, 128); g.fill();
    g.fillStyle = '#08506e'; g.beginPath(); g.arc(112, 120, 7, 0, 7); g.fill();
    g.fillStyle = '#ffffff'; g.textAlign = 'left'; g.textBaseline = 'middle';
    font2(900, 80); g.fillText('SEA GLASS', 300, 92);
    font2(700, 44); g.fillStyle = '#bdf3f0'; g.fillText('AQUARIUM  \u2022  NOW OPEN', 304, 178);
  });
  // shrub and tree cards, 8..11
  { const x0 = 0; for (let i = 0; i < 340; i++) { const a = r() * Math.PI, d = Math.sqrt(r()), x = x0 + 128 + Math.cos(a) * d * 118, y = 2044 - Math.sin(a) * d * 70; blob(x, y, 5 + r() * 9, leafCol(y < 2000 ? 3 : y < 2020 ? 2 : 0)); } }
  { const x0 = 256; g.fillStyle = '#3a2d20'; g.fillRect(x0 + 125, 2010, 6, 38);
    for (let i = 0; i < 320; i++) { const t = r(), y = 1800 + t * 215, w = 10 + Math.sin(t * Math.PI) * 30, x = x0 + 128 + (r() - 0.5) * 2 * w; blob(x, y, 4 + r() * 6, leafCol(t < 0.5 ? 3 : 1)); } }
  { const x0 = 512; for (let i = 0; i < 260; i++) { const a = r() * Math.PI * 2, d = Math.sqrt(r()), x = x0 + 128 + Math.cos(a) * d * 104, y = 1960 + Math.sin(a) * d * 82; blob(x, y, 6 + r() * 9, leafCol(y < 1940 ? 3 : y < 1975 ? 2 : 0)); } }
  { const x0 = 768; for (let i = 0; i < 260; i++) { const a = r() * Math.PI, d = Math.sqrt(r()), x = x0 + 128 + Math.cos(a) * d * 112, y = 2044 - Math.sin(a) * d * 96; blob(x, y, 5 + r() * 8, leafCol(y < 1990 ? 3 : 1)); }
    for (let i = 0; i < 70; i++) { const a = r() * Math.PI, d = Math.sqrt(r()), x = x0 + 128 + Math.cos(a) * d * 104, y = 2040 - Math.sin(a) * d * 88; blob(x, y, 3 + r() * 3, r() < 0.5 ? '#d9a4b8' : '#efe6d6'); } }
}

// Tree card widths (times the height), by atlas cell.
const TREE_W = [1.05, 1.05, 0.75, 2.2, 0, 0, 0, 0, 2.4, 0.5, 1.3, 1.7];


// Tangent-space ripple normals for the water, from tileable value noise.
function makeWaterNormal() {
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
  return toTexture(c, { srgb: false, aniso: 8 });
}

// Distant skyline, wrapped round a cylinder 1000 m out that spans 60 m below to 140 m above
// the eye (0.625 m per row; row 0 at the bottom). R: the near layer (low blocks and towers a
// few kilometres off), G: the far layer (paler, taller), B: which face is showing (0 a left
// side, 0.5 the front, 1 a right side) so the sun can light one side, A: lit windows at night
// (1 is a red aviation light).
const SKY_W = 8192, SKY_H = 320, SKY_BASE = 64;
function makeSkyline() {
  const w = SKY_W, h = SKY_H, d = new Uint8Array(w * h * 4), r = lcg(71);
  const put = (x, y, ch, v) => { const i = ((y * w) + ((x % w) + w) % w) * 4 + ch; if (v > d[i]) d[i] = v; };
  const setB = (x, y, v) => { d[((y * w) + ((x % w) + w) % w) * 4 + 2] = v; };
  // one building: body, maybe a setback and a crown or a spire, a side face, windows
  const bldg = (x0, bw, bh, ch, lit, base) => {
    const side = r() < 0.55 ? (r() < 0.5 ? -1 : 1) : 0, sw = side ? Math.max(1, Math.round(bw * (0.2 + 0.2 * r()))) : 0;
    const setH = bh > 40 && r() < 0.5 ? Math.round(bh * (0.55 + 0.25 * r())) : bh + 1, inset = Math.max(1, Math.round(bw * 0.15));
    const crown = bh > 50 ? r() : 1;
    const office = r() < 0.6, wx = r() < 0.5 ? 2 : 3, wyp = 3 + (r() < 0.3 ? 1 : 0), occ = 0.08 + 0.3 * r();
    for (let y = 0; y < bh; y++) {
      const ins = y >= setH ? inset : 0;
      let xa = x0 + ins, xb = x0 + bw - ins;
      if (crown < 0.25 && y > bh - 8) { const k = Math.round((y - (bh - 8)) * 0.5); xa += k; xb -= k; }      // stepped crown
      if (crown >= 0.25 && crown < 0.4 && y > bh - 10) { const k = Math.round((y - (bh - 10)) * bw / 24); if (side >= 0) xb -= k; else xa += k; }   // sloped top
      const fl = Math.floor(y / wyp), band = office ? (((fl * 2654435761 + x0 * 97) >>> 0) % 1000) / 1000 < occ * 1.4 : false;
      for (let x = xa; x < xb; x++) {
        put(x, base + y, ch, 255);
        const sf = side < 0 ? x < xa + sw : side > 0 ? x >= xb - sw : false;
        setB(x, base + y, sf ? (side < 0 ? 0 : 255) : 128);
        if (lit && (x - xa) % wx === 1 && y % wyp === 1 && y < bh - 2) {
          const on = band ? r() < 0.85 : r() < occ;
          if (on) put(x, base + y, 3, Math.round(90 + 120 * r()));
        }
      }
    }
    if (crown >= 0.4 && crown < 0.6) { const sh = 6 + Math.round(r() * 22); for (let y = 0; y < sh; y++) put(x0 + (bw >> 1), base + bh + y, ch, 255); if (lit) put(x0 + (bw >> 1), base + bh + sh, 3, 255); }
    else if (bh > 45 && lit && r() < 0.6) put(x0 + (bw >> 1), base + bh, 3, 255);
  };
  const layer = (ch, hMin, hMax, tallP, wMin, wMax, gapP, lit, baseJ) => {
    let x = 0;
    while (x < w) {
      const tall = r() < tallP, bw = Math.round(wMin + r() * (wMax - wMin) * (tall ? 0.7 : 1));
      const bh = Math.round(tall ? hMin + (hMax - hMin) * (0.3 + 0.7 * r() * r()) : hMin * (0.3 + 0.7 * r()));
      bldg(x, bw, bh, ch, lit, SKY_BASE + Math.round(r() * baseJ));
      x += bw + (r() < gapP ? Math.round(r() * 18) : 0);
    }
  };
  // clusters: downtown masses come and go round the horizon
  layer(1, 26, 150, 0.45, 8, 26, 0.3, true, 6);
  layer(0, 14, 95, 0.25, 7, 30, 0.25, true, 0);
  // low blocks right at the horizon, and the street lights among them
  for (let x = 0; x < w; x++) for (let y = 0; y < SKY_BASE + 4 + ((x * 7919) % 5); y++) { put(x, y, 0, 255); if (y >= SKY_BASE && d[(y * w + x) * 4 + 2] === 0) setB(x, y, 128); }
  for (let k = 0; k < 9000; k++) put(Math.floor(r() * w), SKY_BASE - 6 + Math.floor(r() * 12), 3, Math.round(120 + 100 * r()));
  const t = new THREE.DataTexture(d, w, h, THREE.RGBAFormat);
  t.wrapS = THREE.RepeatWrapping; t.wrapT = THREE.ClampToEdgeWrapping;
  t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearFilter; t.generateMipmaps = false;
  t.needsUpdate = true;
  return t;
}

// ---------------------------------------------------------------- materials

// ---------------------------------------------------------------- shaders
//
// Most World materials are three's own (so shadows, lights and the occlusion pass's
// override material all keep working) with code spliced in by onBeforeCompile:
//  - an origin-relative z (vHsZ): every pattern along the road is periodic in ORIGIN_P,
//    so the floating shader origin can jump without anything moving on screen;
//  - aerial perspective: fog fades to the Sky's haze colour for that direction, and is
//    applied before tone mapping so the 'low' path (tone mapping in the material) agrees
//    with the dome;
//  - a fake sky reflection (sky gradient by direction) in place of an environment map.
// Every shader's cost is scaled by the HS_Q define (0 low, 1 medium, 2 high).

const HS_VERT_PARS = /* glsl */`
uniform float uOriginZ;
varying vec3 vHsW;
varying vec3 vHsN;
varying float vHsZ;
varying vec2 vHsUv;
`;
const HS_VERT_MAIN = /* glsl */`
vec4 hsWp = vec4(transformed, 1.0);
#ifdef USE_INSTANCING
hsWp = instanceMatrix * hsWp;
#endif
vHsW = (modelMatrix * hsWp).xyz;
vHsZ = transformed.z + (modelMatrix[3].z - uOriginZ);
vHsN = normalize(mat3(modelMatrix) * normal);
vHsUv = uv;
`;
const HS_FRAG_PARS = /* glsl */`
uniform vec3 uHzAway, uHzHor, uHzGlow, uHzCity, uSkyZen, uSunDirW;
uniform float uNight;
varying vec3 vHsW;
varying vec3 vHsN;
varying float vHsZ;
varying vec2 vHsUv;
${HAZE_GLSL}
vec3 hsHazeDir(vec3 d) { return hsHaze(d, uHzAway, uHzHor, uSunDirW, uHzGlow, uHzCity); }
vec3 hsFogApply(vec3 c) {
#ifdef USE_FOG
  c = mix(c, hsHazeDir(normalize(vHsW - cameraPosition)), smoothstep(fogNear, fogFar, vFogDepth));
#endif
  return c;
}
// What a shiny surface sees in direction d: the sky by direction, blurred by roughness,
// darker toward the horizon where barriers and buildings stand in the way. o opens the
// horizon up (0..1): standing water lies flat and sees the bright band over the barriers.
vec3 hsSkyRadO(vec3 d, float r, float o) {
  vec3 hz = hsHazeDir(d);
  vec3 c = mix(hz, uSkyZen, smoothstep(0.0, 0.75, sqrt(max(d.y, 0.0))));
  c = mix(c, 0.5 * (hz + uSkyZen), r * r);
  return c * mix(0.25 + 0.55 * o, 1.0, smoothstep(-0.05, 0.35, d.y));
}
vec3 hsSkyRad(vec3 d, float r) { return hsSkyRadO(d, r, 0.0); }
// x * x: pow(x, 2.0) is undefined for negative x and gives NaN on some GPUs.
float hsSq(float x) { return x * x; }
float hsHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
// A cheaper hash without the sine (for the road's per-pixel lookups; inputs under about 2000).
float hsHashQ(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
// Coverage of the band |x| < h over a pixel footprint w centred on d (a box filter): crisp
// lines up close that fade to their average coverage far away instead of shimmering.
float hsBox(float d, float h, float w) { return clamp((min(d + 0.5 * w, h) - max(d - 0.5 * w, -h)) / w, 0.0, 1.0); }
float hsDashF(float x, float P, float D) { return floor(x / P) * D + min(mod(x, P), D); }
float hsDash(float z, float P, float D, float w) { return clamp((hsDashF(z + 0.5 * w, P, D) - hsDashF(z - 0.5 * w, P, D)) / w, 0.0, 1.0); }
`;

// The open-country zones (js/zones/): their photo sets' layers as ZT_<NAME>, and their open
// ground, one branch per style (see the contract in js/zones/index.js).
const ZT_DEFS = ZONE_TEX.map((t, i) => `#define ZT_${t.toUpperCase().replace(/[^A-Z0-9]/g, '_')} ${i}.0`).join('\n');
const ZONE_GROUND = Object.values(ZONE_DEFS).sort((a, b) => a.style - b.style).map((d, i, A) =>
  `${i ? 'else ' : ''}${i < A.length - 1 ? `if (glow < ${(d.style + 0.1).toFixed(2)}) ` : ''}{ // ${d.id}\n${d.groundGLSL || 'lotC = g;'}\n}`).join('\n');

// Photo-scanned detail (envkit.js): six texture arrays and a switch. Each photo is used
// as a brightness-neutral multiplier, photo / its mean albedo, on top of the colour the
// shaders already pick, so palettes and exposure stay as they were and the far mips (which
// average to the mean) fade the detail out to exactly the old look. uKit is 0 until the
// files are in and on 'low' (compiled out there): then the procedural path runs unchanged.
// Layers: uKit*1 0 asphalt, 1 patched asphalt, 2 barrier concrete, 3 cast concrete, 4 red
// brick; uKit*5 0 dark brick, 1 sandstone, 2 board-formed concrete, 3 corrugated metal,
// 4 roof bitumen, 5 gravel, 6 dry grass, 7 dirt, 8 container steel.
const KIT_PARS = /* glsl */`
uniform sampler2DArray uKitC1, uKitN1, uKitO1, uKitC5, uKitN5, uKitO5;
uniform float uKit;
#ifdef HS_ZT
uniform sampler2DArray uKitCZ, uKitNZ, uKitOZ;     // the open-country zones' photo sets (js/zones/, ZONE_TEX)
uniform float uKitZ;
${ZT_DEFS}
#endif
const vec3 KM_ASPH = vec3(0.2379, 0.2284, 0.2212), KM_PATCH = vec3(0.0519, 0.0449, 0.0414), KM_BAR = vec3(0.2522, 0.2377, 0.1998);
const vec3 KM_CAST = vec3(0.203, 0.1967, 0.185), KM_BRICK = vec3(0.2772, 0.1384, 0.0861), KM_DBRICK = vec3(0.3886, 0.3059, 0.2082);
const vec3 KM_STONE = vec3(0.2543, 0.2261, 0.1792), KM_BOARD = vec3(0.1625, 0.1456, 0.1252), KM_METAL = vec3(0.0985, 0.0976, 0.0901);
const vec3 KM_BITU = vec3(0.0502, 0.0465, 0.0417), KM_GRAV = vec3(0.2979, 0.236, 0.1509), KM_GRASS = vec3(0.4255, 0.3039, 0.2016);
const vec3 KM_DIRT = vec3(0.126, 0.0857, 0.0492), KM_CONT = vec3(0.2066);
float hsLum(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
// photo albedo as a multiplier averaging 1: w how much of it (over 1 raises its contrast),
// ch how much of its hue
vec3 hsKitDet(vec3 c, vec3 mean, float w, float ch) {
  vec3 r = mix(vec3(hsLum(c) / hsLum(mean)), c / mean, ch);
  return max(mix(vec3(1.0), clamp(r, 0.0, 3.0), w), vec3(0.1));
}
// tangent-space xy of an OpenGL normal map, scaled
vec2 hsKitN(vec3 n, float k) { return (n.xy * 2.0 - 1.0) * k; }
#if HS_Q > 0
// One photo set at u = (uv, layer) with the uv's screen gradients (taken before any branch):
// arr < 2 the 1024 px arrays, else the 512 px ones. The normal only on high.
void hsKitS(float arr, vec3 u, vec2 dx, vec2 dy, out vec3 c, out vec3 o, out vec2 nxy) {
  nxy = vec2(0.0);
  if (arr < 2.0) {
    c = textureGrad(uKitC1, u, dx, dy).rgb; o = textureGrad(uKitO1, u, dx, dy).rgb;
#if HS_Q > 1
    nxy = hsKitN(textureGrad(uKitN1, u, dx, dy).rgb, 1.0);
#endif
  }
#ifdef HS_ZT
  else if (arr > 5.5) {
    c = textureGrad(uKitCZ, u, dx, dy).rgb; o = textureGrad(uKitOZ, u, dx, dy).rgb;
#if HS_Q > 1
    nxy = hsKitN(textureGrad(uKitNZ, u, dx, dy).rgb, 1.0);
#endif
  }
#endif
  else {
    c = textureGrad(uKitC5, u, dx, dy).rgb; o = textureGrad(uKitO5, u, dx, dy).rgb;
#if HS_Q > 1
    nxy = hsKitN(textureGrad(uKitN5, u, dx, dy).rgb, 1.0);
#endif
  }
}
#endif
`;

// The road surface, as a function of (lateral, along) metres. Shared by the open road
// (lit by three's lights plus the street lamps) and the self-lit tunnel road.
const ROAD_SURFACE = /* glsl */`
uniform sampler2D uDet, uFeat, uNoise;
#if HS_Q < 2
uniform float uPackedRoad;
#endif
uniform float uWet, uPud, uRain, uTime;
float hsWater, hsFilm;                   // 0..1 standing water, wet film at this point (set by hsRoadSurface)
float hsSideZ = 0.0;                     // added to z for the road's markings of age: the oncoming carriageway has its own
float hsSpecK = 1.0;                     // (world pass 12) the road's macro tone far off, laid on its reflected light too (ROAD_RADIANCE)
// Resurfacing (world pass 10). The carriageway was relaid a lane or two at a time in different
// years: stretches of 115 to 185 m (ends jittered), in about half of them one job relaid one to
// three neighbouring lanes (with the shoulder now and then). age: 0 fresh, 1 old; seam: the
// sealed joints of a job (straight across its lanes at each end, and along each side 13 cm
// inside the lane line, where the paver's edge was).
float hsCellB(float i) { return i * 150.0 + 70.0 * (hsHashQ(vec2(mod(i, 997.0), 5.3)) - 0.5); }
void hsAge(float lat, float zs, vec2 fw, float big, out float age, out float seam) {
  float i = floor(zs / 150.0), b0 = hsCellB(i), b1;
  if (zs < b0) { b1 = b0; i -= 1.0; b0 = hsCellB(i); } else b1 = hsCellB(i + 1.0);
  vec2 ci = vec2(mod(i, 997.0), 11.0);
  float h1 = hsHashQ(ci), h2 = hsHashQ(ci + 3.1), h3 = hsHashQ(ci + 7.7), h4 = hsHashQ(ci + 13.9);
  float li = clamp(floor((lat + 9.25) / 3.7), -1.0, 5.0);          // -1 right shoulder, 0..4 lanes from the right, 5 left shoulder
  // the stretch's own age: the slow lane (lorries) most worn, the fast lane least
  float base = clamp(0.5 + 0.5 * big + 0.12 * step(li, 0.0) - 0.08 * step(3.5, li), 0.3, 1.0);
  float l0 = floor(h2 * 5.0), l1 = min(4.0, l0 + floor(h3 * 2.6));
  float a0 = l0 - ((l0 < 0.5 && h4 < 0.5) ? 1.0 : 0.0), a1 = l1 + ((l1 > 3.5 && h4 > 0.5) ? 1.0 : 0.0);
  float xA = a0 * 3.7 - 9.25 + 0.13, xB = (a1 + 1.0) * 3.7 - 9.25 - 0.13, job = step(h1, 0.55);
  // (world pass 11) not every job is a tidy rectangle: in about a third the paver stopped part
  // way across its last lane (a wheel path's width), and each lane's run was laid on its own,
  // so its ends stand a few metres off its neighbours'
  float h5 = hsHashQ(ci + 19.3);
  if (h5 < 0.18) xB -= 1.72; else if (h5 < 0.32) xA += 1.72;
  float lo = hsHashQ(vec2(mod(i, 997.0) + li * 0.37, 23.7)) - 0.5;
  b0 += 9.0 * lo * step(0.3, h5); b1 += 11.0 * (hsHashQ(vec2(mod(i, 997.0) + li * 0.53, 29.1)) - 0.5) * step(0.3, h5);
  float on = job * step(xA, lat) * step(lat, xB) * step(b0, zs) * step(zs, b1);
  age = mix(base, 0.04 + 0.5 * h4 * h4, on);
  float sT = (hsBox(zs - b0, 0.018, fw.y) + hsBox(zs - b1, 0.018, fw.y)) * job * step(xA, lat) * step(lat, xB);
  float sL = (hsBox(lat - xA, 0.016, fw.x) * step(-9.0, xA) + hsBox(lat - xB, 0.016, fw.x) * step(xB, 9.0)) * job * step(b0, zs) * step(zs, b1);
  seam = clamp(sT + sL, 0.0, 1.0);
#if HS_Q > 0
  // (world pass 12) mill-and-fill patches: on worn stretches one lane cut out and relaid for 10
  // to 38 m (44 m cells per lane), younger than the lane round it, its edges sealed. Lane-wide
  // and metres long, so far off they are what breaks a lane's tone along its length.
  if (li >= 0.0 && li <= 4.0 && age > 0.35) {
    float pi = floor((zs + li * 13.0) / 44.0);
    vec2 pc = vec2(mod(pi, 991.0), li * 3.3 + 17.0);
    float p1 = hsHashQ(pc);
    if (p1 < 0.26 * smoothstep(0.35, 0.8, age)) {
      float p2 = hsHashQ(pc + 2.9), p3 = hsHashQ(pc + 5.3);
      float L = 10.0 + 28.0 * p2, zm = pi * 44.0 - li * 13.0 + 0.5 * L + (44.0 - L) * p3, xm = li * 3.7 - 7.4;
      float inZ = hsBox(zs - zm, 0.5 * L, fw.y), inX = hsBox(lat - xm, 1.72, fw.x);
      age = mix(age, 0.1 + 0.55 * fract(p2 * 7.3) * fract(p3 * 3.1 + 0.2), inZ * inX);
      seam = clamp(seam + (hsBox(abs(zs - zm) - 0.5 * L, 0.018, fw.y) * hsBox(lat - xm, 1.74, fw.x) + hsBox(abs(lat - xm) - 1.72, 0.016, fw.x) * hsBox(zs - zm, 0.5 * L + 0.02, fw.y)), 0.0, 1.0);
    }
  }
#endif
}
// (world pass 12) the wander of a crack or a sealed joint across the road at z, about its line,
// in units of its amplitude: three waves (lam, about lam/3.7, about lam/9.2); a wave shorter
// than about four pixels along is not drawn but added to spread, the band it averages over,
// so a far line is a soft band of the right darkness instead of a shimmering zigzag
float hsWander(float z, float lam, float ph, float fwy, out float spread) {
  float o = 0.0; spread = 0.0;
  for (int i = 0; i < 3; i++) {
    float fi = float(i), l = lam / (1.0 + 1.37 * fi * (fi + 1.0)), a = 0.62 / (1.0 + 1.6 * fi);
    float k = 1.0 - smoothstep(l * 0.08, l * 0.3, fwy);
    o += a * k * sin(z * 6.2832 / l + ph * (3.1 + 1.7 * fi));
    spread += a * (1.0 - k);
  }
  return o;
}
#if HS_Q > 0
// Repairs that are not resurfacing jobs (world pass 11), on cells of 24 m by one lane: an
// L-shaped saw-cut patch (two overlapping rectangles a little out of square), one to three
// small square pothole repairs in a wheel path, or a hand-laid patch with a ragged edge; and on
// cells of 96 m a utility trench, across one to four lanes (often at an angle) or along a lane
// for 20 to 70 m. Each with its own age (tone) and sealed edges. Old surfaces carry most of
// them, a new one only the odd trench cut after it. a: cover, t: the fill's age, sl: seal.
float hsRect(vec2 d, vec2 hw, vec2 fw, out float seal) {
  float in_ = hsBox(d.x, hw.x, fw.x) * hsBox(d.y, hw.y, fw.y);
  seal = max(hsBox(abs(d.x) - hw.x, 0.022, fw.x) * hsBox(d.y, hw.y + 0.02, fw.y), hsBox(abs(d.y) - hw.y, 0.022, fw.y) * hsBox(d.x, hw.x + 0.02, fw.x));
  return in_;
}
void hsRepairs(float lat, float zs, vec2 fw, float age, out float a, out float t, out float sl) {
  a = 0.0; t = 0.5; sl = 0.0;
  float li = floor((lat + 9.25) / 3.7);
  if (li >= 0.0 && li <= 4.0) {
    float ci = floor(zs / 24.0), lc = li * 3.7 - 7.4;
    vec2 cc = vec2(mod(ci, 991.0), li * 7.13 + 1.7);
    float h = hsHashQ(cc), hb = hsHashQ(cc + 2.3), hc = hsHashQ(cc + 5.9), hd = hsHashQ(cc + 9.1);
    float want = smoothstep(0.35, 0.8, age);
    float zc = (ci + 0.5) * 24.0 + (hb - 0.5) * 10.0;
    if (h < 0.24 * want) {
      // L-shaped saw-cut patch
      float sk = (hc - 0.5) * 0.06;
      vec2 d = vec2(lat - lc - (hd - 0.5) * 1.2, zs - zc), s1, s2;
      d.x += d.y * sk;
      vec2 w1 = vec2(0.6 + 0.9 * hc, 1.4 + 4.5 * hd), w2 = vec2(0.45 + 0.6 * hb, 0.8 + 2.0 * hc);
      vec2 o2 = vec2((hb < 0.5 ? -1.0 : 1.0) * (w1.x + w2.x * 0.6), (hd - 0.5) * 2.0 * w1.y);
      float r1 = hsRect(d, w1, fw, s1.x), r2 = hsRect(d - o2, w2, fw, s2.x);
      a = max(r1, r2) * step(0.0, 1.0);
      sl = max(s1.x * (1.0 - hsBox(d.x - o2.x, w2.x - 0.03, fw.x) * hsBox(d.y - o2.y, w2.y - 0.03, fw.y)), s2.x * (1.0 - hsBox(d.x, w1.x - 0.03, fw.x) * hsBox(d.y, w1.y - 0.03, fw.y)));
      t = 0.1 + 0.6 * hb * hb;
    } else if (h < 0.35 * want) {
      // pothole repairs: small squares in a wheel path
      float wp = (hc < 0.5 ? -0.86 : 0.86) + lc;
      for (int k = 0; k < 3; k++) {
        float fk = float(k), hk = hsHashQ(cc + fk * 3.3 + 11.0);
        if (fk > 2.9 * hd) break;
        float s;
        vec2 d = vec2(lat - wp - (hk - 0.5) * 0.5, zs - zc - (fk - 1.0) * (2.0 + 3.0 * hk));
        float r = hsRect(d, vec2(0.28 + 0.3 * hk, 0.3 + 0.35 * fract(hk * 7.0)), fw, s);
        a = max(a, r); sl = max(sl, s);
      }
      t = 0.05 + 0.3 * hb;
    } else if (h < 0.43 * want) {
      // a hand-laid patch, ragged and soft-edged, in a wheel path
      vec2 d = vec2(lat - lc - (hc < 0.5 ? -0.86 : 0.86), zs - zc) / vec2(0.7 + 0.6 * hd, 1.2 + 1.8 * hb);
      float rn = texture2D(uNoise, vec2(lat, zs) * 0.37 + hb * 13.0).r;
      float e = 1.0 - length(d) + 0.35 * (rn - 0.5);
      a = smoothstep(-0.02, 0.06 + 2.0 * max(fw.x, fw.y), e);
      sl = 0.0; t = 0.15 + 0.35 * hc;
    }
  }
  // utility trenches
  float ti = floor(zs / 96.0);
  vec2 tc = vec2(mod(ti, 983.0), 41.7);
  float th = hsHashQ(tc), tb = hsHashQ(tc + 1.9), tg = hsHashQ(tc + 4.4), tk = hsHashQ(tc + 8.2);
  if (th < 0.3) {
    // across the road from lane l0 to l1, square or at an angle, 0.6-0.9 m wide
    float l0 = floor(tg * 5.0), l1 = min(4.0, l0 + floor(tk * 3.5));
    float x0 = l0 * 3.7 - 9.25 + 0.3 * tb, x1 = (l1 + 1.0) * 3.7 - 9.25 - 0.4 * tk;
    float ang = tb < 0.5 ? 0.0 : (tk - 0.5) * 0.9;
    float zt = (ti + 0.2 + 0.6 * tg) * 96.0, d = zs - zt - (lat - x0) * ang, w = 0.3 + 0.15 * tk;
    float s, r = hsRect(vec2(lat - (x0 + x1) * 0.5, d), vec2((x1 - x0) * 0.5, w), fw, s);
    if (r + s > 0.0) { t = 0.03 + 0.45 * tg * tg; a = max(a, r); sl = max(sl * (1.0 - r), s); }
  } else if (th < 0.45) {
    // along a lane
    float l = floor(tg * 5.0), xc = l * 3.7 - 9.25 + 1.85 + (tk - 0.5) * 2.2;
    float L = 20.0 + 50.0 * tb, zt = (ti + 0.15) * 96.0 + (96.0 * 0.7 - L) * tg;
    float s, r = hsRect(vec2(lat - xc, zs - zt - L * 0.5), vec2(0.32, L * 0.5), fw, s);
    if (r + s > 0.0) { t = 0.03 + 0.4 * tb * tb; a = max(a, r); sl = max(sl * (1.0 - r), s); }
  }
}
#endif
// Rain landing on wet asphalt and in puddles: expanding rings, one drop per cell at a
// time, each cell on its own clock. Returns the slope of the water surface (lat, along).
vec2 hsRipples(vec2 rd) {
  vec2 s = vec2(0.0);
#if HS_Q > 1
  for (int L = 0; L < 2; L++) {
#else
  for (int L = 0; L < 1; L++) {
#endif
    vec2 p = rd * 4.6 + float(L) * vec2(0.37, 0.61);
    vec2 c = floor(p), f = fract(p) - 0.5;
    vec2 cm = mod(c, 256.0) + float(L) * 17.0;
    float h = hsHash(cm);
    vec2 d = f - (vec2(hsHash(cm.yx + 3.7), h) - 0.5) * 0.4;
    float age = fract(uTime * 1.3 + h * 9.0);
    float dl = length(d), x = (dl - age * 0.48) * 30.0;
    float wv = sin(x) * (1.0 - smoothstep(1.4, 3.1, abs(x))) * hsSq(1.0 - age);
    s += d * (wv / max(dl, 0.02));
  }
  return s;
}
void hsRoadSurface(vec2 rd, float wk, out vec3 alb, out float rough, out float metal, out vec2 nrm, out float paint, out vec3 pc) {
  float lat = rd.x, z = rd.y, alat = abs(lat);
  vec2 fw = max(fwidth(rd), vec2(1e-4));
  vec4 m1 = texture2D(uNoise, rd * (1.0 / 96.0));
  vec4 m2 = texture2D(uNoise, vec2(lat * (1.0 / 40.0) + 0.37, z * (1.0 / 480.0)));
  // features: a 192 m tile, mirrored across the road on alternate tiles (the lanes are
  // symmetric) so the same patch never comes round in the same place; gradients from the
  // unmirrored coordinate keep the tile seam from picking a blurry mip.
  // (zs: the oncoming carriageway reads its features 1733 m along, so the two do not mirror)
  float zs = z + hsSideZ;
  float fFlip = hsHash(vec2(mod(floor(zs * (1.0 / 192.0)), 20.0), 3.7)) < 0.5 ? -1.0 : 1.0;
  vec2 fuvC = vec2((lat + ${W.toFixed(3)}) / ${(2 * W).toFixed(3)}, zs * (1.0 / 192.0));
  vec4 ft = textureGrad(uFeat, vec2((lat * fFlip + ${W.toFixed(3)}) / ${(2 * W).toFixed(3)}, fuvC.y), dFdx(fuvC), dFdy(fuvC));
  float sh = smoothstep(9.2, 9.32, alat);
  float agg, rg;
  vec3 kdet = vec3(1.0);
#if HS_Q < 2
  if (uPackedRoad > 0.5) {
    // One filtered lookup carries the local stone contrast and both normal axes.
    vec3 scan = texture2D(uDet, rd * (1.0 / 4.04)).rgb;
    agg = scan.r; rg = 0.68 + 0.23 * agg;
    nrm = (scan.gb * 2.0 - 1.0) * 1.45;
    kdet = vec3(max(0.15, 1.0 + (agg - 0.5) * mix(2.4, 1.65, sh)));
  } else
#endif
  // aggregate: the scanned asphalt (4.04 m tile; on high a second, transposed sample at
  // another scale so the tile never lines up with itself), else the procedural stones
#if HS_Q > 0
  if (uKit > 0.5) {
    vec3 ka = vec3(rd * (1.0 / 4.04), 0.0);
    vec3 kc = texture(uKitC1, ka).rgb, kn = texture(uKitN1, ka).rgb, ko = texture(uKitO1, ka).rgb;
    agg = ko.b; rg = ko.g; nrm = hsKitN(kn, 1.7);
#if HS_Q > 1
    vec3 ka2 = vec3(vec2(z, lat) * (1.0 / 2.93) + 0.31, 0.0);
    vec3 kn2 = texture(uKitN1, ka2).rgb, ko2 = texture(uKitO1, ka2).rgb;
    float k2 = 0.25 + 0.3 * m2.r;
    agg = mix(agg, ko2.b, k2); rg = mix(rg, ko2.g, k2); nrm = mix(nrm, hsKitN(kn2, 1.7).yx, k2);
#endif
    // the aggregate's contrast raised against its local mean (the mip with 64 texels a tile,
    // about 6 cm each), so the stones read at chase distance while the scan's larger stains
    // stay faint: more on the lanes than on the dustier shoulders
    vec3 kcl = textureLod(uKitC1, ka, log2(float(textureSize(uKitC1, 0).x)) - 6.0).rgb;
    kdet = hsKitDet(kc, kcl, mix(1.9, 1.4, sh), 0.5) * hsKitDet(kcl, KM_ASPH, 0.5, 0.3) * (0.85 + 0.15 * ko.r);
  } else
#endif
  {
    vec4 d1 = texture2D(uDet, rd * (1.0 / 2.4));
    agg = d1.r; rg = d1.g;
    nrm = (d1.ba - 0.5) * 2.0;
#if HS_Q > 1
    vec4 d2 = texture2D(uDet, vec2(z, lat) * (1.0 / 0.96) + 0.31);
    agg = mix(agg, d2.r, 0.35); rg = mix(rg, d2.g, 0.35); nrm = mix(nrm, (d2.ab - 0.5) * 2.0, 0.35);
#endif
    kdet = vec3(0.6 + 0.8 * agg);
  }
  float ll = mod(lat + 9.25, 3.7) - 1.85;
  float wt = exp(-hsSq((abs(ll) - 0.86) / 0.3)) * (1.0 - sh);           // wheel paths
  float drip = exp(-ll * ll / 0.05) * (1.0 - sh) * smoothstep(0.3, 0.7, m2.r);  // oil line down the lane
  alb = vec3(0.096, 0.094, 0.091) * (0.74 + 0.52 * m1.r) * (0.88 + 0.24 * m2.g);
  // how old the surface is here (hsAge): a relaid lane is near black, its stones under the
  // binder, its paint new; an old one grey and open, the stones standing out, its wheel paths
  // dark and polished by tyres.
  float age = 0.75, seam = 0.0, ageK = 1.0, wtk = wt;
#if HS_Q == 0
  // Long resurfaced strips and polished wheel paths stay visible from the chase
  // camera. Each lane-length job has a stable age as the world streams past.
  float lane = floor((lat + 9.25) / 3.7);
  float section = floor((zs + lane * 37.0) / 128.0);
  float laid = hsHashQ(vec2(lane, mod(section, 251.0)));
  age = 0.4 + 0.6 * laid;
  ageK = mix(0.72, 1.06, laid) * (0.95 + 0.1 * m2.r);
  wtk *= (0.6 + age * 0.65);
#else
  hsAge(lat, zs, fw, m2.r - 0.5, age, seam);
  ageK = mix(0.5, 1.1, smoothstep(0.0, 0.9, age));
  kdet = mix(vec3(1.0), kdet, mix(0.45, 1.12, age));
  wtk = wt * (0.35 + 0.95 * age) * (0.7 + 0.6 * m1.g);
#endif
  alb *= kdet * ageK;
  alb *= 1.0 - 0.22 * wtk - 0.3 * drip;
  rough = mix(0.97, rg, 0.55) - 0.24 * wtk * (1.0 - uWet);
  nrm *= 0.75 - 0.4 * wt;
#if HS_Q > 0
  // a new surface keeps a little of its binder's sheen; old wheel paths are polished smooth,
  // and where the binder has bled up in them it lies in dark, glossy smears (with the paths
  // and the relaid lanes, this breaks a low sun's glare on the road into lanes and streaks)
  rough = mix(rough, 0.72, (1.0 - age) * 0.6);
  float bleed = smoothstep(0.6, 0.7, m1.a) * wt * smoothstep(0.45, 0.8, age);
  alb *= 1.0 - 0.3 * bleed; rough = mix(rough, 0.62, bleed * (1.0 - uWet));
  // the joints of the job, sealed: a thin black line with a sheen
  alb = mix(alb, alb * 0.38 + 0.004, seam * 0.9); rough = mix(rough, 0.5, seam); nrm *= 1.0 - 0.7 * seam;
#endif
#if HS_Q > 1
  // fatigue cracking in the wheel paths of old lanes: a net of hairline cracks close up,
  // faded to the darkening it averages to as the pixels grow (no shimmer)
  // (the net is only fetched where a pixel is small enough to hold it; its gradients are taken
  // outside the branch, and the line width from the noise's typical slope, about 0.07 a texel)
  float crN = smoothstep(0.62, 0.9, age) * (0.25 + 0.75 * wt) * smoothstep(0.35, 0.6, m1.b);
  float crNear = 1.0 - smoothstep(0.012, 0.05, fw.y), crk = 0.12 * crN;
  vec2 cuv = vec2(lat * 0.13 + 0.29, zs * 0.061), cdx = dFdx(cuv), cdy = dFdy(cuv);
  if (crN > 0.01 && crNear > 0.001) {
    vec4 cn = textureGrad(uNoise, cuv, cdx, cdy);
    float cd = abs(cn.b - 0.5) + 0.3 * abs(cn.a - 0.5), cwd = 0.07 * (33.3 * fw.x + 15.6 * fw.y) + 1e-4;
    crk = ((1.0 - smoothstep(0.0, cwd * 1.4 + 0.004, cd - 0.012)) * crNear + 0.12 * (1.0 - crNear)) * crN;
  }
  if (crk > 0.001) { alb *= 1.0 - 0.6 * crk; rough = mix(rough, 0.6, crk); nrm *= 1.0 - 0.5 * crk; }
#endif
  // repairs: newer asphalt, a shade darker and less worn, fading in and out with the
  // large-scale noise so no two stretches carry the same set (none on a new surface)
  float pm = ft.g * smoothstep(0.25, 0.6, m2.b) * smoothstep(0.25, 0.5, age);
  alb *= 1.0 - pm * (0.34 + 0.12 * m1.g);
  rough = mix(rough, 0.9, pm * 0.7);
#if HS_Q > 1
  // on high the repairs are made of the scanned patched asphalt (the feature texture still
  // says where they are)
  if (uKit > 0.5) {
    vec2 pu = rd * (1.0 / 2.2), pdx = dFdx(pu), pdy = dFdy(pu);
    if (pm > 0.01) {
      vec3 pc_ = textureGrad(uKitC1, vec3(pu, 1.0), pdx, pdy).rgb, po_ = textureGrad(uKitO1, vec3(pu, 1.0), pdx, pdy).rgb;
      alb = mix(alb, alb * hsKitDet(pc_, KM_PATCH, 0.8, 0.3) / max(kdet, vec3(0.2)), pm);
      rough = mix(rough, po_.g, pm * 0.6);
    }
  }
#endif
#if HS_Q > 0
  // repairs of their own (hsRepairs: patches, pothole repairs, trench cuts), each laid in its
  // year: the asphalt it was laid with at that age, its sealed edges
  {
    float rpA = 0.0, rpT = 0.5, rpS = 0.0, fwM = max(fw.x, fw.y);
    // (out to where a pixel is 3 m along the road, about 80 m ahead of the chase camera: the
    // patches are metres long, their edges box-filtered, so they read as blocks and bands of
    // another tone well past the 40 cm where the pass first cut them off; the few pixels that
    // far out cost little. The sealed edges fade sooner.)
    // (medium: out to 1.2 m, about 50 m ahead, for its frame budget)
#if HS_Q > 1
    // (world pass 12: out to where a pixel is 12 m along, past 150 m: lengthwise trenches and the
    // larger patches are what still reads of them there)
    float rpF = (1.0 - smoothstep(7.0, 12.0, fw.y)) * (1.0 - smoothstep(0.3, 0.45, fw.x));
#else
    float rpF = (1.0 - smoothstep(0.6, 1.2, fw.y)) * (1.0 - smoothstep(0.08, 0.14, fw.x));
#endif
    if (rpF > 0.0) { hsRepairs(lat, zs, fw, age, rpA, rpT, rpS); rpA *= rpF; }
    float nearR = 1.0 - smoothstep(0.03, 0.12, fwM);
    if (rpA + rpS > 0.001) {
      float kN = mix(0.5, 1.1, smoothstep(0.0, 0.9, rpT)) / ageK;
      alb *= mix(1.0, kN * (0.9 + 0.2 * m1.g), rpA * (1.0 - 0.6 * wt * (1.0 - rpT)));
      rough = mix(rough, mix(0.74, 0.92, rpT), rpA * 0.8); nrm *= 1.0 - 0.4 * rpA * (1.0 - rpT);
      rpS *= mix(0.45, 1.0, nearR) * (1.0 - smoothstep(0.5, 1.5, fw.y)) * rpF;
      alb = mix(alb, alb * 0.4 + 0.004, rpS * 0.85); rough = mix(rough, 0.5, rpS); nrm *= 1.0 - 0.7 * rpS;
    }
    // a fresh surface is not one even sheet: the paver's screed leaves streaks along the lane
    // and the rolling a slow mottle, so a low sun's glare on it breaks into bands (high only:
    // its texture fetch over every fresh lane is medium's largest cost in this pass)
#if HS_Q > 1
    float fresh = 1.0 - smoothstep(0.15, 0.55, min(age, mix(1.0, rpT, rpA)));
    if (fresh > 0.01) {
      vec4 sc = texture2D(uNoise, vec2(lat * 0.17 + 0.11, zs * 0.021));
      rough = clamp(rough + fresh * (0.22 * (sc.g - 0.5) + 0.14 * (sc.b - 0.5) * (0.5 + m1.a) + 0.08), 0.35, 1.0);
      alb *= 1.0 + fresh * 0.12 * (sc.r - 0.5);
    }
#endif
  }
#endif
  // crack sealant: thin glossy black runs (more of them the older the surface)
  float tar = ft.r * smoothstep(0.2, 0.5, m1.b + 0.15) * smoothstep(0.2, 0.55, age);
  alb = mix(alb, alb * 0.42 + 0.006, tar * 0.85); rough = mix(rough, 0.45, tar); nrm *= 1.0 - 0.8 * tar;
  // oil and rubber
  float oil = ft.b * mix(0.35, 1.0, smoothstep(0.1, 0.75, age));
  alb *= 1.0 - 0.36 * oil; rough -= 0.08 * oil;
#if HS_Q > 0
  // skid marks (world pass 11, second look): in about a third of 64 m cells, a car braked hard
  // or swerved: two black rubber streaks a track apart, 12 to 38 m long, drifting up to 2.4 m
  // across, darkest in the middle, broken where the tyre skipped. Long and dark enough to
  // read from the chase camera, where the patches and cracks have faded into the grey.
  {
    float ci = floor(zs / 64.0);
    vec2 sc = vec2(mod(ci, 977.0), 51.3);
    float h = hsHashQ(sc), hb = 0.0, hc = 0.0, hd = 0.0, t = -1.0, L = 0.0;
    if (h < 0.34) { hb = hsHashQ(sc + 2.7); hc = hsHashQ(sc + 6.1); hd = hsHashQ(sc + 9.4); L = 12.0 + 26.0 * hb; t = (zs - ci * 64.0 - 2.0 - (60.0 - L) * hc) / L; }
    if (t > 0.0 && t < 1.0) {
      float s3 = t * t * (3.0 - 2.0 * t);
      float x = floor(hd * 5.0) * 3.7 - 7.4 + (fract(hd * 13.0) - 0.5) * 4.8 * s3 + (fract(hd * 7.0) - 0.5) * 0.8;
      float dx = lat - x, tw = 0.12 * (1.0 - 0.3 * t);
      float mk = hsBox(abs(dx) - 0.78, tw, fw.x);
      float k = smoothstep(0.0, 0.1, t) * (1.0 - smoothstep(0.7, 1.0, t)) * smoothstep(0.2, 0.4, m1.g + 0.25 * fract(hb * 31.0)) * (0.6 + 0.4 * age);
      float skid = mk * k;
      // (matt black: at a grazing view the road's sheen is what reads, so the rubber dulls it)
      alb *= 1.0 - 0.7 * skid; rough = mix(rough, 0.95, skid * 0.7);
    }
  }
  // (world pass 12) Sealed joints and cracks along the lanes: beside each lane line, where two
  // paving passes met, a band of black filler wandering a few centimetres either side of the
  // joint, in stretches (60 m cells); in old lanes now and then a crack along a wheel path sealed
  // the same way (48 m cells). Lengthwise, so they still read far off as thin dark lines running
  // to the horizon. Box-filtered across; along the road the wander is flattened into its average
  // band once a pixel's length nears a quarter of its wavelength, so it never shimmers. Glossy
  // close up, duller far off (at a grazing view a gloss line would read as a bright one).
  float farM = smoothstep(0.1, 0.45, fw.y);
  {
    float jl = floor((lat + 9.25) / 3.7 + 0.5), xl = jl * 3.7 - 9.25, seal = 0.0;
    if (jl > 0.5 && jl < 4.5) {
      float cz = floor((zs + jl * 17.0) / 60.0);
      vec2 cj = vec2(mod(cz, 991.0), jl * 5.7 + 3.1);
      float h = hsHashQ(cj), hb = hsHashQ(cj + 1.7), hc = hsHashQ(cj + 4.3);
      if (h < 0.15 + 0.6 * age) {
        float L = 60.0 * (0.45 + 0.55 * hc), zc = (cz + 0.5) * 60.0 - jl * 17.0 + (hb - 0.5) * (60.0 - L);
        float lam = 6.0 + 9.0 * hb, A = 0.03 + 0.08 * hc, sp;
        float xm = xl + (hb < 0.5 ? -0.17 : 0.17) + A * hsWander(zs, lam, h * 40.0, fw.y, sp);
        float w = 0.022 + 0.018 * fract(h * 13.0), ws = w + A * sp, inZ = hsBox(zs - zc, 0.5 * L, fw.y);
        seal = hsBox(lat - xm, ws, fw.x) * w / ws * inZ;
        // the overband: a wider, thinner smear of the filler either side
        seal = max(seal, 0.35 * hsBox(lat - xm, 1.5 * w + ws, fw.x) * inZ);
      }
    }
    float lw = floor((lat + 9.25) / 3.7);
    if (lw >= 0.0 && lw <= 4.0 && age > 0.55) {
      float cz = floor(zs / 48.0);
      vec2 cw = vec2(mod(cz, 983.0), lw * 3.9 + 8.3);
      float h = hsHashQ(cw), hb = hsHashQ(cw + 2.1), hc = hsHashQ(cw + 6.7);
      if (h < 0.42 * smoothstep(0.55, 0.9, age)) {
        float L = 15.0 + 30.0 * hb, zc = cz * 48.0 + 0.5 * L + (48.0 - L) * hc;
        float lam = 9.0 + 12.0 * hc, A = 0.14 + 0.2 * hb, sp;
        float xm = lw * 3.7 - 7.4 + (fract(h * 7.0) < 0.5 ? -0.86 : 0.86) + A * hsWander(zs, lam, hb * 31.0, fw.y, sp);
        float w = 0.028, ws = w + A * sp;
        seal = max(seal, hsBox(lat - xm, ws, fw.x) * w / ws * hsBox(zs - zc, 0.5 * L, fw.y));
      }
    }
    if (seal > 0.001) {
      alb = mix(alb, alb * 0.4 + 0.005, seal * 0.9); rough = mix(rough, mix(0.58, 0.8, farM), seal); nrm *= 1.0 - 0.8 * seal;
    }
  }
  // (world pass 12) The road at range. Past about 30 m the stones, cracks and patches have
  // averaged out in the mips, and what is left is evened out by the sky's sheen, which at a
  // grazing view rises steeply as the roughness falls (a fresh, darker lane is also a glossier
  // one, a polished wheel track likewise), so the carriageway read as one smooth grey band to
  // the horizon. What a real road shows at 40 to 150 m is long and lengthwise, so it survives
  // the stretched pixels: each lane's own tone along its length, its wheel tracks dark with
  // rubber, its centre with oil, dust by the lane lines where no tyre runs. Faded in from about
  // 15 to 35 m (by the pixel's length) and laid on the albedo and, through hsSpecK, on the
  // light the road reflects, so the sheen carries it too.
  {
    vec2 lzu = vec2(0.0, zs * (1.0 / 57.0)), lzx = vec2(0.0, dFdx(lzu.y)), lzy = vec2(0.0, dFdy(lzu.y));
    if (farM > 0.001) {
      float lj = clamp(floor((lat + 9.25) / 3.7), -1.0, 5.0), slow = 1.0 - 0.15 * clamp(lj, 0.0, 4.0);
      vec4 nl = textureGrad(uNoise, vec2(lj * 0.137 + 0.53, lzu.y), lzx, lzy);
      float F = 1.0 + 0.44 * (smoothstep(0.22, 0.78, nl.r) - 0.5) * (1.0 - sh);
      F *= 1.0 - wt * (0.14 + 0.24 * age) * (0.55 + 0.9 * nl.g) * slow;
      float oilC = exp(-ll * ll / 0.12) * (1.0 - sh) * smoothstep(0.25, 0.7, nl.b);
      F *= 1.0 - 0.26 * oilC * slow;
      F *= 1.0 + 0.08 * smoothstep(1.2, 1.7, abs(ll)) * (1.0 - sh) * (0.5 + age);
      F *= mix(0.7, 1.06, smoothstep(0.1, 0.8, age));
      hsSpecK = mix(1.0, F, farM);
      alb *= hsSpecK;
      rough = clamp(rough + farM * 0.2 * (nl.a - 0.5) * (1.0 - sh), 0.03, 1.0);
    }
  }
#endif
  // shoulders: lighter and dustier, grime along the barrier foot, a drain every 30 m
  alb *= 1.0 + 0.14 * sh;
#if HS_Q > 0
  alb *= mix(vec3(1.0), vec3(1.07, 1.03, 0.95), sh);                    // dust, a warmer grey
#endif
  alb = mix(alb, vec3(0.09, 0.08, 0.066), smoothstep(9.9, 10.8, alat) * 0.55);
  float dz = mod(z, 30.0) - 15.0;
  float drain = hsBox(dz, 0.45, fw.y) * hsBox(alat - 10.4, 0.3, fw.x);
#if HS_Q > 0
  // what gathers against the barrier: a pale band of grit and dust, bits of stone, glass and
  // tyre in it close up, a damp dark line where the water runs along the foot and the
  // barrier's own shade in the corner. Each gully: a cast frame round the grating in a
  // concrete surround, silt and a wet stain fanning out upstream where the water comes in.
  // (all of it within 0.75 m of the barrier foot, so the rest of the road skips it)
  metal = 0.0;
  if (alat > 9.85 - fw.x) {
    float grit = smoothstep(10.25, 10.7, alat) * (0.6 + 0.4 * m1.g);
    alb = mix(alb, vec3(0.16, 0.145, 0.12) * (0.8 + 0.4 * m1.b), grit * 0.55);
    float debF = (1.0 - smoothstep(0.012, 0.04, max(fw.x, fw.y))) * clamp(0.4 * sh + grit, 0.0, 1.0);
    if (debF > 0.001) {
      vec2 dp = vec2(lat, zs) * 22.0, dq = floor(dp), df = fract(dp) - 0.5;
      float dh = hsHashQ(mod(dq, 509.0));
      float deb = step(0.988 - 0.025 * grit, dh) * (1.0 - smoothstep(0.08, 0.18, length(df) - 0.12 * fract(dh * 37.0))) * debF;
      alb = mix(alb, fract(dh * 91.0) < 0.5 ? vec3(0.025) : vec3(0.22, 0.21, 0.19), deb * 0.7);
    }
    float foot = smoothstep(10.62, 10.84, alat);
    alb *= 1.0 - 0.35 * foot; rough = mix(rough, 0.6, foot * 0.6);
    float sur = hsBox(dz, 0.62, fw.y) * hsBox(alat - 10.42, 0.42, fw.x);
    float frame = sur * (1.0 - hsBox(dz, 0.5, fw.y) * hsBox(alat - 10.4, 0.36, fw.x));
    float stain = (1.0 - smoothstep(0.0, 3.5, -dz)) * step(dz, 0.0) * smoothstep(9.95, 10.4, alat) * (1.0 - sur);
    alb = mix(alb, vec3(0.2, 0.195, 0.185) * (0.85 + 0.3 * m1.r), sur * (1.0 - drain));
    alb = mix(alb, vec3(0.06, 0.058, 0.055), frame * 0.6);
    alb *= 1.0 - 0.3 * stain * (0.6 + 0.4 * m1.b);
    rough = mix(rough, 0.7, stain * 0.5);
    float bars = step(0.5, fract(zs * 12.5)) * (1.0 - smoothstep(0.03, 0.08, fw.y));
    alb = mix(alb, vec3(0.025, 0.025, 0.028) + vec3(0.05) * (1.0 - bars) * (1.0 - smoothstep(0.03, 0.08, fw.y)), drain);
    metal = max(drain, frame) * 0.6; rough = mix(rough, 0.5, drain + frame);
  }
#else
  alb = mix(alb, vec3(0.025, 0.025, 0.028), drain * (0.55 + 0.45 * step(0.5, fract(z * 12.5))));
  metal = drain * 0.6; rough = mix(rough, 0.5, drain);
#endif
  // rumble strip just outside each edge line: grooves every 0.3 m
  float rum = hsBox(alat - 9.68, 0.27, fw.x) * (1.0 - smoothstep(0.06, 0.25, fw.y));
  nrm.y += rum * cos(z * 20.943951) * 0.9;
  alb *= 1.0 - rum * (0.06 + 0.2 * max(sin(z * 20.943951), 0.0));
  // bridge decks: steel finger joints every 60 m
  float plate = 0.0;
  if (vColor.r > 0.5) {
    float js = mod(z + 30.0, 60.0) - 30.0;
    plate = hsBox(js, 0.2, fw.y);
    float gap = hsBox(js + 0.05 * sign(sin(lat * 18.0)), 0.035, fw.y);
    alb = mix(alb, vec3(0.17, 0.168, 0.165), plate); rough = mix(rough, 0.42, plate); metal = max(metal, plate * 0.8); nrm *= 1.0 - plate;
    alb = mix(alb, vec3(0.01), gap);
  } else if (vColor.r > 0.2) {
    // viaducts: the joint over each pier, every 36 m, under a 0.22 m steel cover plate (it was
    // 0.52 m and pale: from the low chase camera a grey band across the whole road) with a
    // raised tread and a row of bolts along each edge: worn steel, a little lighter than the
    // asphalt and with a soft sheen, so from afar it is a band of steel; only its edges cast
    // a thin shadow line (it used to be two dark seal lines that read as wires across the road).
    float js = mod(z + 18.0, 36.0) - 18.0, pv = smoothstep(0.35, 0.5, vColor.r);
    plate = hsBox(js, 0.11, fw.y) * pv;
    float nearP = 1.0 - smoothstep(0.01, 0.04, fw.y);
    float tread = hsBox(fract((lat * 0.7 + js) * 7.0) - 0.5, 0.18, fw.x * 4.9) * hsBox(fract((lat * 0.7 - js) * 7.0) - 0.5, 0.18, fw.x * 4.9) * nearP;
    float bolt = hsBox(fract(lat * 2.5) - 0.5, 0.06, fw.x * 2.5) * (hsBox(js - 0.08, 0.014, fw.y) + hsBox(js + 0.08, 0.014, fw.y)) * nearP;
    alb = mix(alb, vec3(0.115, 0.115, 0.112) * (0.92 + 0.16 * tread), plate); rough = mix(rough, 0.5 - 0.1 * tread, plate); metal = max(metal, plate * 0.4);
    nrm = mix(nrm, vec2(0.0, 0.25 * (tread - 0.5) * nearP), plate);
    alb = mix(alb, vec3(0.02), clamp((hsBox(js - 0.12, 0.012, fw.y) + hsBox(js + 0.12, 0.012, fw.y)) * 0.7 * pv + bolt * plate * 0.6, 0.0, 1.0));
  }
  // paint: slightly worn, the aggregate showing through
  float pw = fw.x;
  float wl = hsBox(lat + 9.25, 0.08, pw);
  float yl = hsBox(lat - 9.25, 0.08, pw);
  float dl = (hsBox(lat - 1.85, 0.075, pw) + hsBox(lat + 1.85, 0.075, pw) + hsBox(lat - 5.55, 0.075, pw) + hsBox(lat + 5.55, 0.075, pw)) * hsDash(z, 12.0, 3.6, fw.y);
  paint = clamp(wl + yl + dl, 0.0, 1.0);
  float wear = smoothstep(0.1, 0.4, agg * 0.7 + m1.g * 0.5 + rg * 0.1 - 0.05), wearAmt = 0.7, pBr = 1.0;
#if HS_Q > 0
  // the paint as old as the surface under it, each dash a little different (laid and worn
  // dash by dash): crisp and bright on a relaid lane, chipped through on an old one; the
  // shoulder's dust over the edge lines
  float hd = hsHashQ(vec2(mod(floor((zs + 4.2) / 12.0), 509.0), floor((lat + 9.25) / 3.7 + 0.5) + 0.5));
  float pAge = clamp(age * (0.7 + 0.6 * hd), 0.0, 1.0);
  wearAmt = mix(0.08, 0.92, smoothstep(0.1, 0.95, pAge));
  pBr = mix(1.12, 0.84, pAge) * (1.0 - 0.12 * smoothstep(0.55, 0.75, m1.a) * (wl + yl));
  // (world pass 12) far off the stones' chips in the paint average out and every line read as
  // new white paint: there the wear stays as a dimmer, greyer line, dash by dash, with road
  // grime over the older ones
  float pDirt = farM * (0.1 + 0.32 * pAge * (0.6 + 0.8 * fract(hd * 17.0)));
  pBr *= 1.0 - pDirt;
#endif
  paint *= mix(1.0, wear, wearAmt) * (1.0 - tar) * (1.0 - 0.6 * oil) * (1.0 - plate) * (1.0 - seam);
  pc = mix(vec3(0.72, 0.72, 0.68), vec3(0.68, 0.44, 0.06), clamp(yl * 4.0, 0.0, 1.0)) * (0.82 + 0.18 * m1.r) * pBr;
#if HS_Q > 0
  pc = mix(pc, vec3(hsLum(pc)) * vec3(1.0, 0.97, 0.9), pDirt);
#endif
  alb = mix(alb, pc, paint);
  rough = mix(rough, 0.5, paint);
  nrm *= 1.0 - 0.6 * paint;
  // Wet: uWet is the film of water (rain, or dew after dusk), uPud the water left standing
  // after rain, wk this spot's exposure (1 in the open, 0 deep in a tunnel).
  // The film dries first in the wheel paths, which traffic wipes and warms; the puddles
  // lie in the ruts and dips (only where two unrelated noises agree, so each lane has its
  // own), fill from their deepest point as the rain goes on and are the last to dry.
  // The crossfall also carries water to the edge line and the shoulder, where it stands
  // in a long thin sheet before the drains take it.
  // A dry road (no rain, no dew) skips all of it (a branch on uniforms only).
  hsWater = 0.0; hsFilm = 0.0;
  if (uWet + uPud > 0.0005) {
  vec4 m3 = texture2D(uNoise, vec2(rd.x * (1.0 / 7.3) + 0.61, rd.y * (1.0 / 41.0)));
  float dep = m1.a * 0.5 + m3.g * 0.38 + wt * 0.24 * smoothstep(0.35, 0.65, m3.b) + (1.0 - agg) * 0.08
    + smoothstep(8.9, 10.3, alat) * (0.12 + 0.2 * m2.b);
  float pw2 = sqrt(uPud * wk);                                  // puddles shrink last as the road dries
  float wv = uWet * wk, lvl = 0.95 - 0.3 * pw2;
  float film = smoothstep(0.06 + 0.36 * wt, 0.3 + 0.4 * wt, wv * (0.85 + 0.3 * m2.r));
  float pud = smoothstep(lvl, lvl + 0.04, dep - (1.0 - agg) * 0.05) * step(0.004, uPud * wk);
  float rim = smoothstep(lvl - 0.12, lvl, dep) * smoothstep(0.0, 0.25, uPud * wk);   // darker damp ring round each puddle
  film = max(film, rim);
  hsWater = pud; hsFilm = film;
  // soaked asphalt is near black: the water fills its pores and the light goes into it
  // (darker still after rain, uPud, than under dew). Medium and high only, where the post
  // pass's mirror shows what the water reflects; 'low' keeps the lighter road it had.
#if HS_Q > 0
  float soak = smoothstep(0.0, 0.5, uPud * wk);
#else
  float soak = 0.0;
#endif
  alb *= 1.0 - (mix(0.34, 0.5, soak) * film + mix(0.22, 0.4, soak) * pud) * (1.0 - 0.5 * paint);
  rough = mix(rough, mix(0.14, 0.09, soak) + 0.1 * rg, film * 0.9);
  rough = mix(rough, 0.045, pud);
  nrm *= (1.0 - 0.65 * film) * (1.0 - 0.92 * pud);
#if HS_Q > 0
  // rain landing: rings in the puddles, a fainter stir on the film, only where a pixel is
  // small enough to hold one; further off a stir that jumps ten times a second (many drops
  // at once), which fades out before the pixels get large enough to shimmer
  if (uRain > 0.002) {
    float fwm = max(fw.x, fw.y);
    vec2 sj = vec2(hsHash(vec2(floor(uTime * 10.0), 1.3)), hsHash(vec2(floor(uTime * 10.0), 7.1)));
    vec4 stn = texture2D(uNoise, rd * 0.83 + sj);
    float rf = uRain * wk * film;
    if (rf > 0.002) {
      float nearR = 1.0 - smoothstep(0.006, 0.02, fwm);
      vec2 rp = nearR > 0.01 ? hsRipples(rd) * nearR : vec2(0.0);
      vec2 stir = (stn.ba - 0.5) * (1.0 - nearR) * (1.0 - smoothstep(0.05, 0.25, fwm));
      nrm += (rp * 0.8 + stir * 0.5) * rf * (0.12 + 0.88 * pud);
      rough += 0.05 * rf * (1.0 - pud);
    }
  }
#endif
  }
  rough = clamp(rough, 0.03, 1.0);
}
`;

const ROAD_PARS = /* glsl */`
uniform vec4 uFarB[4];                   // overpasses and gantries ahead: (z, half depth (< 0: a gantry, our carriageway only), underside, top)
uniform float uFarN;
float hsFarSh = 1.0;                     // the sun's light here after the far shadows (see ROAD_MAIN)
uniform vec3 uLamp, uCar;
uniform float uRetro, uLampOn, uCarLN;
uniform float uSSR;                      // 1 while the post pass draws the wet road's mirror (main view, medium and high)
float hsMirK;                            // the share of this pixel's light the post pass's mirror adds (0 none)
uniform vec4 uCarL[8];                   // car lights near the road: xyz, w > 0 headlight, w < 0 tail light
float hsRough, hsMetal;
vec2 hsN;
vec3 hsEmit, hsLatW, hsZW;
// The long glare a low sun or a street lamp draws on asphalt toward the viewer: a
// highlight lobe that is narrow across the line of sight and stretched along it (a
// rough, grazing surface reflects a tall smear, not a spot). The perturbed normal
// breaks it into glints.
// The lobe's frame, width and Fresnel depend only on the surface and the eye, so they are
// set up once per pixel (hsStreakFrame, world space); each light then costs a half vector
// and one exp. hsStreakH/hsStreakL return the share of the light's colour reflected.
vec3 hsSN, hsSV, hsSS, hsSF;
float hsSIX, hsSIY, hsSG;
void hsStreakFrame(vec3 N, vec3 V, float rough, float gloss) {
  hsSN = N; hsSV = V;
  vec3 f = V - N * dot(V, N);
  hsSF = f * inversesqrt(max(dot(f, f), 1e-6));
  hsSS = cross(N, hsSF);
  // a wet road draws the streak thinner and much longer (the water film flattens the
  // micro-facets across the line of sight while the ripples still spread it along it)
  float ax = (0.03 + 0.08 * rough) * (1.0 - 0.3 * uWet), ay = (0.18 + 0.45 * rough) * (1.0 + 0.9 * uWet);
  hsSIX = 1.0 / (ax * ax); hsSIY = 1.0 / (ay * ay);
  float nv = clamp(dot(N, V), 0.0, 1.0), q = 1.0 - nv, q2 = q * q;
  hsSG = (0.04 + 0.96 * q2 * q2 * q) * gloss;
}
float hsStreakH(vec3 H, float nh, float nl) {
  float hx = dot(H, hsSS) / nh, hy = dot(H, hsSF) / nh;
  return exp(-(hx * hx * hsSIX + hy * hy * hsSIY)) * hsSG * clamp(nl * 6.0, 0.0, 1.0);
}
float hsStreakL(vec3 L) {
  vec3 H = normalize(L + hsSV);
  return hsStreakH(H, max(dot(hsSN, H), 0.05), dot(hsSN, L));
}
`;
const ROAD_MAIN = /* glsl */`
{
  vec2 rd = vec2((vHsUv.x - 0.5) * ${(2 * W).toFixed(3)}, vHsZ);
  vec3 alb, pc; float paint;
  hsSideZ = vColor.b > 0.5 ? 1733.0 : 0.0;
  hsRoadSurface(rd, 1.0, alb, hsRough, hsMetal, hsN, paint, pc);
  diffuseColor.rgb = alb;
  hsMirK = 0.0;
  float slope = vColor.g - 0.5, mir = vColor.b > 0.5 ? -1.0 : 1.0;
  hsLatW = normalize(vec3(1.0, 0.0, -slope)) * mir;
  hsZW = normalize(vec3(slope, 0.0, 1.0));
  hsEmit = vec3(0.0);
#if HS_Q > 0
  // Far shadows (world pass 10). The sun's shadow map covers a box 164 m across round a point
  // 44 m ahead of the car; past it lamp posts, gantries and overpasses cast nothing, so their
  // shadows used to appear out of nowhere about 120 m ahead. Past the box's edge the road
  // works them out itself: each lamp's pole, arm and lantern (every 40 m on the right edge,
  // every 40 m between them on the median, the same on the far carriageway) and the
  // overpasses and gantries ahead (uFarB), as slabs between their underside and top.
  if (uSunDirW.y > 0.04) {
    vec3 sd = uSunDirW, rgt = normalize(vec3(sd.z, 0.0, -sd.x)), upv = cross(sd, rgt);
    vec3 bq = vHsW - (uCar + vec3(0.0, 0.0, 44.0));
    float farK = smoothstep(79.0, 82.0, max(abs(dot(bq, rgt)), abs(dot(bq, upv))));
    if (farK > 0.001) {
      vec3 shw = -vec3(sd.x, 0.0, sd.z) / sd.y;                      // the ground offset per metre of height
      vec2 s2 = vec2(dot(shw, hsLatW), dot(shw, hsZW)), fw = max(fwidth(rd), vec2(1e-4));
      float sl = max(length(s2), 1e-3), shd = 0.0;
      for (int r = 0; r < 2; r++) {
        float xp = r == 0 ? -${(EDGE + 0.35).toFixed(2)} : ${MID_U.toFixed(2)}, xh = r == 0 ? -${LAMP_REACH.toFixed(2)} : ${LAMP_REACH.toFixed(2)}, ph = r == 0 ? 0.0 : 20.0;
        // the pole, its foot to 10 m up
        if (abs(s2.x) > 0.02) {
          float t = (rd.x - xp) / s2.x;
          if (t > 0.0 && t < 10.0) {
            float zs = rd.y - t * s2.y, zk = floor((zs - ph) / 40.0 + 0.5) * 40.0 + ph;
            shd = max(shd, hsBox((zs - zk) * abs(s2.x) / sl, 0.1 - 0.004 * t, fw.x + fw.y));
          }
        }
        // the arm (about 10.6 m up) and the lantern on its end
        vec2 q = rd - 10.6 * s2;
        float zk = floor((q.y - ph) / 40.0 + 0.5) * 40.0 + ph, dz = q.y - zk;
        float on = step(min(xp, xh), q.x) * step(q.x, max(xp, xh));
        shd = max(shd, on * hsBox(dz, 0.07 * (1.0 + 0.5 * abs(s2.y)), fw.y + 0.12));
        shd = max(shd, hsBox(q.x - xh, 0.56, fw.x + 0.12) * hsBox(dz, 0.22, fw.y + 0.12));
      }
      // overpasses and gantries
      for (int i = 0; i < 4; i++) {
        if (float(i) >= uFarN) break;
        vec4 b = uFarB[i];
        if (b.y < 0.0 && vColor.b > 0.5) continue;
        float hd = abs(b.y), a0 = b.x - hd + min(b.z * s2.y, b.w * s2.y), a1 = b.x + hd + max(b.z * s2.y, b.w * s2.y);
        float inB = hsBox(rd.y - 0.5 * (a0 + a1), 0.5 * (a1 - a0), fw.y);
        shd = max(shd, inB * (b.y < 0.0 ? 0.8 : 1.0));
      }
      hsFarSh = 1.0 - farK * shd;
    }
  }
#endif
  // glass beads in the paint flare in the car's headlights
  vec3 rel = vHsW - uCar;
  float ahead = rel.z, side = abs(rel.x - slope * rel.z);
  float beam = smoothstep(3.0, 9.0, ahead) * (1.0 - smoothstep(35.0, 120.0, ahead)) * (1.0 - smoothstep(1.8 + ahead * 0.2, 3.5 + ahead * 0.32, side));
  float bead = mix(0.22, step(0.8, hsHash(mod(floor(rd * 55.0), 550.0))), 1.0 - smoothstep(0.004, 0.02, fwidth(rd.y)));
  hsEmit += pc * paint * beam * uRetro * (0.3 + 1.8 * bead);
  // contact occlusion right under the player's car: the floor pan shuts out sky and sun bounce
  vec2 cr = vec2((rel.x - slope * rel.z) / 1.05, rel.z / 2.25);
  diffuseColor.rgb *= 1.0 - 0.45 * exp(-hsSq(dot(cr, cr)) * 1.4) * step(abs(rel.y), 1.5);
#if HS_Q == 0
  // 'low': no lamp lights, just pools of their colour
  float dR = (fract(rd.y / 40.0 + 0.5) - 0.5) * 40.0, dL = (fract(rd.y / 40.0) - 0.5) * 40.0;
  float pool = exp(-((rd.x + 7.2) * (rd.x + 7.2) + dR * dR) / 52.0) + exp(-((rd.x - 7.2) * (rd.x - 7.2) + dL * dL) / 52.0);
  hsEmit += alb * uLamp * (0.07 + 1.9 * pool) * vColor.a;
#endif
}
`;
const ROAD_NORMAL = /* glsl */`
normal = normalize(normal + hsN.x * normalize((viewMatrix * vec4(hsLatW, 0.0)).xyz) + hsN.y * normalize((viewMatrix * vec4(hsZW, 0.0)).xyz));
`;
// Street lamps as real lights on the road: a lamp every 40 m on the right edge and on the
// median (offset by 20 m), so the nearest ones follow from the road position alone.
// Glossy wet asphalt stretches their reflections toward the camera.
const ROAD_LAMPS = /* glsl */`
float hsGloss = 0.1 + 0.55 * uWet + 0.25 * (1.0 - hsR0) + 0.5 * hsWater;
vec3 hsNW = inverseTransformDirection(geometryNormal, viewMatrix), hsVW = inverseTransformDirection(geometryViewDir, viewMatrix);
hsStreakFrame(hsNW, hsVW, hsR0, hsGloss);
#if NUM_DIR_LIGHTS > 0
// directLight still holds the sun (or moon), shadowed: it is the last light three lit
reflectedLight.directSpecular += directLight.color * hsStreakL(inverseTransformDirection(directLight.direction, viewMatrix));
#endif
if (uLampOn > 0.002) {
#if HS_Q > 0
  // three's own direct lighting (Lambert, GGX with Smith visibility, Schlick Fresnel)
  // written out in world space, so each lamp shares its half vector with its streak
  float a2 = hsSq(hsSq(material.roughness)), nv = saturate(dot(hsNW, hsVW));
  float gvk = sqrt(a2 + (1.0 - a2) * nv * nv);
  vec3 lambert = BRDF_Lambert(material.diffuseColor);
#endif
  vec2 rd = vec2((vHsUv.x - 0.5) * ${(2 * W).toFixed(3)}, vHsZ);
  for (int r = 0; r < 2; r++) {
    float side = r == 0 ? -${LAMP_REACH.toFixed(2)} : ${LAMP_REACH.toFixed(2)};
    float zc = floor((rd.y - float(r) * 20.0) / 40.0 + 0.5) * 40.0 + float(r) * 20.0;
#if HS_Q > 1
    for (int k = -1; k <= 1; k++) {
#else
    for (int k = 0; k <= 0; k++) {
#endif
      vec3 off = hsLatW * (side - rd.x) + hsZW * (zc + float(k) * 40.0 - rd.y) + vec3(0.0, ${(LAMP_H - 0.25).toFixed(2)}, 0.0);
      float d2 = dot(off, off), id = inversesqrt(d2);
      vec3 L = off * id, H = normalize(L + hsVW);
      vec3 lc = uLamp * (210.0 / d2) * smoothstep(0.25, 0.65, off.y * id) * vColor.a;
      float nlr = dot(hsNW, L), nl = saturate(nlr), nh = saturate(dot(hsNW, H)), vh = saturate(dot(hsVW, H));
      #if HS_Q > 0
      float dn = nh * nh * (a2 - 1.0) + 1.0, fr = exp2((-5.55473 * vh - 6.98316) * vh);
      float vis = 0.5 / max(nl * gvk + nv * sqrt(a2 + (1.0 - a2) * nl * nl), EPSILON);
      vec3 F = material.specularColor * (1.0 - fr) + material.specularF90 * fr;
      reflectedLight.directDiffuse += nl * lc * lambert;
      reflectedLight.directSpecular += nl * lc * F * (vis * RECIPROCAL_PI * a2 / (dn * dn));
      #endif
      // Low already has diffuse lamp pools. It needs only the elongated glint.
      // capped: rain ripples right under a lamp would otherwise flash white specks
      reflectedLight.directSpecular += min(lc * hsStreakH(H, max(nh, 0.05), nlr), vec3(0.9));
    }
  }
}
// Car lights in the wet: tail lights ahead and headlights coming the other way, each a
// long streak down the road toward the camera. Specular only: as lights they are tiny.
if (uCarLN > 0.5) {
  float wk = 0.15 + 0.85 * uWet;
  for (int i = 0; i < 8; i++) {
    if (float(i) >= uCarLN) break;
    vec4 cl = uCarL[i];
    vec3 off = cl.xyz - vHsW;
    float d2 = dot(off, off);
    if (d2 > 14400.0) continue;          // past 120 m a car light's streak is under 1% of it
    vec3 c = cl.w < 0.0 ? vec3(1.0, 0.03, 0.015) * -cl.w : vec3(1.0, 0.92, 0.78) * cl.w;
    reflectedLight.directSpecular += c * (wk / max(d2, 1.0)) * hsStreakL(off * inversesqrt(max(d2, 1e-6)));
  }
}
`;
const SKY_RADIANCE = /* glsl */`
radiance += hsSkyRad(inverseTransformDirection(reflect(-geometryViewDir, geometryNormal), viewMatrix), material.roughness) * HS_SKYK;
`;
// Open water's: seen at a grazing angle a flat mirror shows the pale haze at the horizon, and
// the sea read as a wall of fog beside the road (coast zone, 2026-12-05). Real waves tilt their
// faces toward the higher, bluer sky, so the reflected ray is kept above 7 degrees.
const WATER_RADIANCE = /* glsl */`
{
  vec3 hsRw = inverseTransformDirection(reflect(-geometryViewDir, geometryNormal), viewMatrix);
  hsRw.y = max(hsRw.y, 0.12);
  radiance += hsSkyRad(normalize(hsRw), material.roughness) * HS_SKYK;
  radiance *= uWatRefl;          // a zone's tint on everything the water reflects (def.water.refl)
}
`;
// The road's: water on it sees more of the bright sky over the barriers, and a puddle is a
// mirror rather than a sheen.
// With the post pass's mirror on (uSSR, rain only), the water's share of it is left to that
// pass, which sees what really stands over the road (cars, lamps, buildings, signs, the
// sky with its clouds) by marching the depth buffer, and falls back to this same sky where
// its ray finds nothing. The road hands the share over in the scene's alpha: 1 - the share
// of the light reflected (three's own split-sum term, so energy is unchanged), see post.js.
const ROAD_RADIANCE = /* glsl */`
{
  vec3 hsSr = hsSkyRadO(inverseTransformDirection(reflect(-geometryViewDir, geometryNormal), viewMatrix), material.roughness, max(0.9 * hsFilm, 0.8 * hsWater)) * mix(HS_SKYK, 1.0, max(hsFilm, hsWater)) * (1.0 - 0.2 * hsWater);
  hsSr *= hsSpecK;
  reflectedLight.directSpecular *= hsSpecK;
#if HS_Q > 0
  if (uSSR > 0.5) {
    float sh = max(0.85 * hsFilm, hsWater) * smoothstep(0.0, 0.35, uPud);
    vec2 fab = DFGApprox(geometryNormal, geometryViewDir, material.roughness);
    hsMirK = sh * (material.specularColor.g * fab.x + material.specularF90 * fab.y) * hsSpecK;
    hsSr *= 1.0 - sh;
  }
#endif
  radiance += hsSr;
}
`;
// The share, written after the fog (fog hides the mirror as it hides the road).
const ROAD_MIRROR = /* glsl */`#include <opaque_fragment>
#ifdef USE_FOG
hsMirK *= 1.0 - smoothstep(fogNear, fogFar, vFogDepth);
#endif
gl_FragColor.a = 1.0 - hsMirK;
`;

// three's lights_fragment_begin with the far shadows (hsFarSh, ROAD_MAIN) laid on the sun.
const ROAD_LFB = (() => {
  const a = 'getDirectionalLightInfo( directionalLight, directLight );', c = THREE.ShaderChunk.lights_fragment_begin;
  if (!c.includes(a)) return '#include <lights_fragment_begin>\n';
  return c.replace(a, a + '\n\t\tdirectLight.color *= hsFarSh;') + '\n';
})();

// Concrete and steel. Vertex alpha packs the kind and the lamp glow: a = glow + 2 * kind,
// kind 0 concrete, 1 galvanised steel, 2 painted metal, 3 lamp lens, 4 open ground, 5 cast
// concrete (walls, portals, overpasses: shaded as 0, with its own photo texture). The
// concrete is mapped flat onto the world, so rain streaks always run down.
const CONC_PARS = /* glsl */`
uniform sampler2D uConc, uNoise;
uniform vec3 uCar, uSunCol;
uniform float uRetro;
// shipping-container colours, faded
vec3 hsBoxCol(float h) {
  return h < 0.16 ? vec3(0.42, 0.1, 0.06) : h < 0.3 ? vec3(0.05, 0.16, 0.36) : h < 0.42 ? vec3(0.06, 0.24, 0.13) : h < 0.54 ? vec3(0.55, 0.22, 0.05)
    : h < 0.64 ? vec3(0.62, 0.6, 0.55) : h < 0.74 ? vec3(0.22, 0.06, 0.05) : h < 0.84 ? vec3(0.04, 0.3, 0.33) : h < 0.92 ? vec3(0.5, 0.36, 0.04) : vec3(0.12, 0.13, 0.14);
}
uniform vec3 uLamp;
uniform float uWetW, uTime, uLampOn;
float hsRough, hsMetal;
vec3 hsCN;                               // world-space offset of the normal (photo textures)
#if HS_Q > 0
// One photo set for a patch of ground: arr 1 or 5 (which arrays), layer L, tile T metres,
// at ground position p with its screen gradients (taken before any branch).
void hsKitG(float arr, float L, float T, vec2 p, vec2 dx, vec2 dy, out vec3 c, out vec3 o, out vec2 nxy) {
  hsKitS(arr, vec3(p / T, L), dx / T, dy / T, c, o, nxy);
}
#endif
`;
const CONC_MAIN = /* glsl */`
{
  float kind = floor(vColor.a * 0.5 + 0.001), glow = vColor.a - 2.0 * kind;
  vec3 n = normalize(vHsN);
  // flat on the world, by the dominant axis (so it stays periodic in the floating origin)
  vec2 cuv = abs(n.y) > 0.6 ? vec2(vHsW.x, vHsZ) : vec2(abs(n.x) > abs(n.z) ? vHsZ * sign(n.x) : -vHsW.x * sign(n.z), vHsW.y);
  vec3 tx = texture2D(uConc, cuv * 0.25).rgb;
  vec3 tx2 = texture2D(uConc, cuv * 0.047 + 0.31).rgb;
  vec4 nz = texture2D(uNoise, cuv * 0.0061);
  vec2 fwu = fwidth(vHsUv) * 6.0;
  // kinds: 0 concrete (median, plinths), 1 galvanised steel, 2 painted metal, 3 lamp lens,
  // 4 open ground, 5 cast concrete (retaining walls, piers, portals), 6 precast barrier;
  // 5 and 6 shade as 0
  float k4 = step(3.5, kind) * step(kind, 4.5), k5 = step(4.5, kind) * step(kind, 5.5), k6 = step(5.5, kind) * step(kind, 6.5), k7 = step(6.5, kind), k0 = step(kind, 0.5) + k4 + k5 + k6 + k7, k1 = step(0.5, kind) * step(kind, 1.5), k2 = step(1.5, kind) * step(kind, 2.5), k3 = step(2.5, kind) * step(kind, 3.5);
  hsCN = vec3(0.0);
  float kOn = 0.0, kRg = 0.92, kHt = 0.5;
#if HS_Q > 0
  // photo concrete: precast barrier concrete (2.71 m tile) on kind 0, rough cast concrete
  // (2 m) on kind 5. Gradients first: the fetches sit in a per-pixel branch.
  vec2 kdx = dFdx(cuv), kdy = dFdy(cuv);
  vec2 gdx = dFdx(vec2(vHsW.x, vHsZ)), gdy = dFdy(vec2(vHsW.x, vHsZ));
  vec3 wdx = dFdx(vec3(vHsW.xy, vHsZ)), wdy = dFdy(vec3(vHsW.xy, vHsZ));
  vec2 udx = dFdx(vHsUv) * 6.0, udy = dFdy(vHsUv) * 6.0;
  if (uKit > 0.5) {
    kOn = 1.0;
    if (k0 - k4 > 0.5) {
      float kc5 = k5 + k7;
      float T = kc5 > 0.5 ? 2.0 : 2.71;
      vec3 ku = vec3(cuv / T, kc5 > 0.5 ? 3.0 : 2.0);
      vec3 kc = textureGrad(uKitC1, ku, kdx / T, kdy / T).rgb, ko = textureGrad(uKitO1, ku, kdx / T, kdy / T).rgb;
      // on top of the canvas concrete (its streaks, stains and panel joints stay)
      tx *= hsKitDet(kc, kc5 > 0.5 ? KM_CAST : KM_BAR, kc5 > 0.5 ? 0.85 : 1.1, 0.45) * (0.75 + 0.25 * ko.r);
      kRg = ko.g; kHt = ko.b;
#if HS_Q > 1
      vec2 kxy = hsKitN(textureGrad(uKitN1, ku, kdx / T, kdy / T).rgb, 1.1);
      vec3 tU = abs(n.y) > 0.6 ? vec3(1.0, 0.0, 0.0) : abs(n.x) > abs(n.z) ? vec3(0.0, 0.0, sign(n.x)) : vec3(-sign(n.z), 0.0, 0.0);
      vec3 tV = abs(n.y) > 0.6 ? vec3(0.0, 0.0, 1.0) : vec3(0.0, 1.0, 0.0);
      hsCN = kxy.x * tU + kxy.y * tV;
#endif
    }
  }
#endif
  // big flat ground: two scales of the texture and a large mottle, so no grid of tiles shows
  if (abs(n.y) > 0.6 && k0 > 0.5) tx = mix(tx, tx2, 0.55) * (0.82 + 0.36 * nz.r);
  float corr = abs(n.y) > 0.6 ? 1.0 : 0.9 + 0.1 * smoothstep(-0.6, 0.6, sin(cuv.x * 20.94)) * (1.0 - smoothstep(0.08, 0.2, fwidth(cuv.x)));
  vec3 vc = vColor.rgb;
  // shipping containers (painted steel with glow 0.35, reefers 0.45, a ship's cargo 0.55):
  // a frame round each box, door bars on the ends, a reefer's grille; cargo blocks are
  // many boxes, each its own colour
  // (glow 0.39: a 20 ft box, half the length)
  float c20 = step(abs(glow - 0.39), 0.012);
  float isC = k2 * (step(abs(glow - 0.35), 0.02) + step(abs(glow - 0.45), 0.02) + step(abs(glow - 0.55), 0.02) + c20);
  if (isC > 0.5 && abs(n.y) < 0.5) {
    float fo = n.z < -0.5 ? 0.0 : n.x > 0.5 ? 0.3125 : n.z > 0.5 ? 0.625 : 0.9375;
    vec2 lp = vec2((vHsUv.x - fo) * 6.0, vHsUv.y * 6.0);
    float endF = step(0.5, abs(n.z)), cw = mix(mix(12.2, 6.06, c20), 2.44, endF);
    vec2 cc = floor(lp / vec2(cw, 2.6)), cl = lp - cc * vec2(cw, 2.6);
    if (glow > 0.5) vc = hsBoxCol(hsHash(vec2(floor(lp.x / 2.44) + floor(vHsW.z / 12.9) * 17.0, cc.y))) * (0.85 + 0.3 * hsHash(cc + 3.1));
    float fr = 1.0 - hsBox(cl.x - cw * 0.5, cw * 0.5 - 0.09, fwu.x) * hsBox(cl.y - 1.3, 1.18, fwu.y);
    float bars = endF * (hsBox(cl.x - 0.42, 0.03, fwu.x) + hsBox(cl.x - 0.86, 0.03, fwu.x) + hsBox(cl.x - 1.58, 0.03, fwu.x) + hsBox(cl.x - 2.02, 0.03, fwu.x) + hsBox(cl.x - 1.22, 0.012, fwu.x));
    float grille = endF * step(abs(glow - 0.45), 0.02) * step(n.z, 0.0) * hsBox(cl.x - 1.22, 0.95, fwu.x) * hsBox(cl.y - 1.3, 0.95, fwu.y);
    vc *= 1.0 - 0.45 * clamp(fr + bars * 0.6, 0.0, 1.0);
    vc = mix(vc, vec3(0.06, 0.065, 0.07) * (0.7 + 0.3 * step(0.5, fract(cl.y * 8.0))), grille);
#if HS_Q > 0
    if (kOn > 0.5) {
      // scanned container side: real corrugation (6 repeats a side wall, 0.28 m pitch), dents, rust
      vec2 ct = vec2(mix(2.033, 2.44, endF), 1.94);
      vec3 cu = vec3(lp / ct, 8.0);
      vec3 cc_ = textureGrad(uKitC5, cu, udx / ct, udy / ct).rgb;
      vc *= hsKitDet(cc_, KM_CONT, 1.1, 0.0);
      corr = 1.0;
#if HS_Q > 1
      vec2 cxy = hsKitN(textureGrad(uKitN5, cu, udx / ct, udy / ct).rgb, 1.0) * (1.0 - grille);
      hsCN = cxy.x * normalize(vec3(n.z, 0.0, -n.x)) + vec3(0.0, cxy.y, 0.0);
#endif
    } else
#endif
    vc *= 0.9 + 0.2 * tx.r;
  }
  // Port sheds: profiled steel cladding (painted metal, glow 0.65) on walls and roofs, ribs
  // 0.333 m apart (a crest, two webs and the pan, the webs tilting the normal so the sun picks
  // the ribs out), weathering under the eaves and at the foot; roller doors (glow 0.75) with
  // 9 cm slats. Faded to the average with distance.
  float isClad = k2 * step(abs(glow - 0.65), 0.02), isDoor = k2 * step(abs(glow - 0.75), 0.02);
  if (isClad + isDoor > 0.5) {
    bool roof = abs(n.y) > 0.5;
    float rc = isDoor > 0.5 ? vHsW.y : roof ? vHsZ : cuv.x, pitch = isDoor > 0.5 ? 0.09 : 0.333;
    vec3 ax = isDoor > 0.5 ? vec3(0.0, 1.0, 0.0) : roof ? vec3(0.0, 0.0, 1.0) : abs(n.x) > abs(n.z) ? vec3(0.0, 0.0, sign(n.x)) : vec3(-sign(n.z), 0.0, 0.0);
    float fr = fwidth(rc) / pitch, fade = 1.0 - smoothstep(0.2, 0.5, fr), ph = fract(rc / pitch), e = max(fr, 0.02);
    float w1 = smoothstep(0.2 - e, 0.2 + e, ph) - smoothstep(0.3 - e, 0.3 + e, ph), w2 = smoothstep(0.9 - e, 0.9 + e, ph);
    if (isDoor > 0.5) { w1 = smoothstep(0.0, 0.3, ph) * (1.0 - smoothstep(0.3, 0.6, ph)); w2 = smoothstep(0.6, 1.0, ph) * 0.6; }
    hsCN += ax * (w1 - w2) * 0.7 * fade;
    vc *= 1.0 - (0.1 * (w1 + w2) + 0.06 * step(0.3, ph) * step(ph, 0.9)) * fade;
    if (!roof) {
      float st = texture2D(uNoise, vec2(cuv.x * 0.07, vHsW.y * 0.004)).a;
      float hy = vHsW.y - floor(vHsW.y / 80.0) * 80.0;
      vc *= 1.0 - 0.18 * smoothstep(0.55, 0.8, st) - 0.1 * nz.g;
    } else vc *= 0.85 + 0.25 * nz.r;
    corr = 1.0;
  }
  diffuseColor.rgb = vc * mix(vec3(1.0), tx, k0 + 0.25 * (k1 + k2) * (1.0 - isClad - isDoor) + 0.1 * (isClad + isDoor)) * mix(1.0, corr, k2);
  vec3 hsBarEm = vec3(0.0);
  float hsBarR = -1.0;
#if HS_Q > 0
  // Precast barriers (kind 6; world pass 10). uv.x carries the face (0 toward the traffic,
  // 1 the top, 2 the back), the height on it (0..1 m) and which barrier it is. Units 4 m long
  // (6 m on some runs), each cast on its own day: a tone of its own, a few replacements much
  // paler; the joint between two units a dark gap with its chamfers; streaks run down from the
  // top, heaviest under the joints; road spray greys the foot; tyres have scuffed black smears
  // along the slope where cars rubbed, with now and then a scrape of a car's paint; a reflector
  // on every other unit that lights up in the headlamps; a lifting anchor in the top of each
  // unit; on some runs a drainage slot through the foot.
  if (k6 > 0.5) {
    float bid = floor(vHsUv.x / 6.0 + 0.001), rem = vHsUv.x - bid * 6.0, face = floor(rem * 0.5 + 0.001), hb = clamp(rem - face * 2.0, 0.0, 1.0);
    float s = vHsZ + bid * 1.37, fwS = max(fwidth(s), 1e-3), fwH = max(fwidth(hb), 1e-3);
    float runH = hsHash(vec2(mod(floor(s / 360.0), 97.0), bid + 2.3));
    float L = runH < 0.3 ? 6.0 : 4.0;
    float ui = floor(s / L), uf = s - ui * L, jd = min(uf, L - uf);
    float hu = hsHash(vec2(mod(ui, 1021.0), bid + 0.7));
    // (world pass 11) far off (a pixel over a few cm along the barrier) the units keep their
    // rhythm: a stronger tone per unit and the joint's shadow, widened to what a 2 cm gap and
    // its chamfers look like from there, so a run past 80 m is not one even grey band
    float farB = smoothstep(0.015, 0.12, fwS);
    float bar = (0.99 + (0.14 + 0.16 * farB) * (hu - 0.5)) * (hu > 0.95 ? 1.18 : 1.0);
    // joints
    float gap = hsBox(jd, 0.011 + 0.07 * farB, fwS), chm = hsBox(jd, 0.045 + 0.05 * farB, fwS) - gap;
    bar *= 1.0 - mix(0.75, 0.5, farB) * gap - 0.18 * chm * (uf < L * 0.5 ? 1.0 : 0.4);
    // streaks from the top (and the joints), spray at the foot
    vec4 st = texture2D(uNoise, vec2(s * 0.23 + bid * 0.31, hb * 0.05 + bid * 0.11));
    float streak = smoothstep(0.48, 0.74, st.a) * smoothstep(0.0, 0.95, hb) * (0.6 + 0.4 * st.r);
    streak = max(streak, (1.0 - smoothstep(0.0, 0.3, jd)) * (0.3 + 0.7 * hb));
    float spray = (1.0 - smoothstep(0.0, 0.42, hb)) * step(face, 0.5) * (0.6 + 0.4 * nz.g);
    bar *= 1.0 - 0.34 * streak * step(face, 1.5) - 0.3 * spray;
    vec3 tint = mix(vec3(1.0), vec3(0.93, 0.9, 0.84), spray);
    if (face < 0.5) {
      // scuffs: which stretches got hit (tens of metres), then the smears themselves
      vec4 sc = texture2D(uNoise, vec2(s * 0.0071 + bid * 0.17, 0.43 + bid * 0.21));
      float hit = smoothstep(0.44, 0.58, sc.r), hc = 0.3, hw = 0.05;
      if (hit > 0.001) {
        vec4 sl = texture2D(uNoise, vec2(s * 0.05 + bid * 0.4, 0.21 + bid * 0.07));
        hc = 0.12 + 0.3 * sl.g; hw = 0.03 + 0.07 * sl.b;
        bar *= 1.0 - 0.6 * hit * hsBox(hb - hc, hw, fwH) * smoothstep(0.42, 0.62, sl.a);
      }
      // a car's paint, now and then, rubbed into the scuff
      float ph = hsHash(vec2(mod(floor(s / 2.3), 509.0), bid + 4.1));
      float pnt = hit * step(0.86, ph) * hsBox(hb - hc - 0.04, hw * 0.5, fwH) * smoothstep(0.3, 0.7, fract(s / 2.3)) * (1.0 - smoothstep(0.7, 0.95, fract(s / 2.3)));
      vec3 pcol = ph < 0.9 ? vec3(0.42, 0.05, 0.04) : ph < 0.94 ? vec3(0.06, 0.12, 0.35) : ph < 0.97 ? vec3(0.75) : vec3(0.35, 0.36, 0.37);
      tint = mix(tint, pcol / max(vc * tx, vec3(0.05)), pnt * 0.85);
      // drainage slots on some runs
      float slot = step(0.72, runH) * hsBox(uf - L * 0.5, 0.2, fwS) * hsBox(hb - 0.05, 0.05, fwH);
      bar *= 1.0 - 0.85 * slot;
      // reflectors: every other unit, 0.72 m up, amber on the median side, white on the right
      float rf = step(0.5, mod(ui, 2.0)) * hsBox(uf - L * 0.5, 0.05, fwS) * hsBox(hb - 0.72, 0.03, fwH);
      vec3 rc = bid > 0.5 && bid < 2.5 ? vec3(1.0, 0.55, 0.08) : vec3(0.95, 0.95, 0.9);
      tint = mix(tint, rc * 0.5 / max(vc * tx, vec3(0.05)), rf);
      vec3 rel = vHsW - uCar;
      float beam = smoothstep(4.0, 12.0, rel.z) * (1.0 - smoothstep(60.0, 180.0, rel.z));
      hsBarEm = rc * rf * beam * uRetro * 2.2;
      hsBarR = mix(-1.0, 0.35, rf);
    } else if (face < 1.5) {
      float lift = hsBox(uf - L * 0.25, 0.05, fwS) + hsBox(uf - L * 0.75, 0.05, fwS);
      bar *= 1.0 - 0.6 * lift * hsBox(hb - 0.5, 0.5, 1.0) * (1.0 - smoothstep(0.03, 0.1, fwS));
      bar *= 0.92;                        // grime settles on the top
    }
    diffuseColor.rgb *= bar * tint;
  }
  // Retaining walls and viaduct fascias (kind 7; world pass 10). uv: (height over the road,
  // the wall's top at this ring). Runs of a few hundred metres differ: walls cast in 7.5 m
  // bays with lift lines, or faced with precast panels on a 3 m by 1.5 m grid, some of them
  // ribbed. Each bay or panel a tone of its own, dark joints; a row of weep holes 1.6 m up with
  // a pale lime or rust stain under each; streaks run down from the coping; creepers hang over
  // the top in places, and moss greens the foot. Fascias: panel joints, a drip line, stains.
  if (k7 > 0.5) {
    float h = vHsUv.x, top = vHsUv.y, s = vHsZ, fwS = max(fwidth(s), 1e-3), fwH = max(fwidth(h), 1e-3);
    float rsH = hsHash(vec2(mod(floor(s / 300.0), 97.0), 6.1));
    float P = rsH < 0.45 ? 7.5 : 3.0;
    float pi = floor(s / P), pf = s - pi * P, pd = min(pf, P - pf);
    float hp = hsHash(vec2(mod(pi, 1021.0), 8.3));
    float wl = 0.9 + 0.18 * hp, jn = hsBox(pd, 0.012, fwS) + 0.35 * (hsBox(pd, 0.05, fwS) - hsBox(pd, 0.012, fwS));
    if (top > 0.5) {
      if (rsH < 0.45) jn += 0.6 * (hsBox(h - 2.4, 0.01, fwH) + hsBox(h - 4.8, 0.01, fwH));    // lift lines
      else {
        float rd_ = abs(fract(h / 1.5 + 0.5) - 0.5) * 1.5;
        jn += 0.55 * hsBox(rd_, 0.01, fwH) * step(0.3, h);
        wl *= 0.97 + 0.06 * hsHash(vec2(mod(pi, 1021.0), floor(h / 1.5) + 3.3));
        if (rsH > 0.8) {                  // ribbed panels: the sun picks the ribs out
          float rb = sin(s * 20.94), fade = 1.0 - smoothstep(0.03, 0.09, fwS);
          wl *= 1.0 - 0.07 * rb * fade;
          hsCN += vec3(n.z, 0.0, -n.x) * rb * 0.25 * fade;
        }
      }
      vec4 cv = texture2D(uNoise, vec2(s * 0.019 + 0.7, 0.37));
      // (world pass 11) large-scale variation, so a tall wall in shade reads at chase distance
      // rather than as one even grey plane: each 300 m run cast or faced in its own year (a
      // tone of its own), each bay or panel more different from the next the further off it is,
      // broad dark runs of water staining down from the coping (wider and darker under the
      // creepers, fading toward the foot), and road spray greying the bottom metre
      {
        float farW = smoothstep(0.015, 0.1, fwS);
        wl *= 0.88 + 0.24 * hsHash(vec2(mod(floor(s / 300.0), 97.0), 17.3));
        float pt = hsHash(vec2(mod(pi, 1021.0), floor(h / 1.5) + 31.7));
        wl *= 1.0 + (0.14 + 0.1 * farW) * (hp - 0.5) + (pt > 0.93 ? 0.16 : pt < 0.05 ? -0.14 : 0.0);
        vec4 bs = texture2D(uNoise, vec2(s * 0.0072 + 0.21, 0.83));
        vec4 cs = texture2D(uNoise, vec2(s * 0.045 + 0.4, 0.13 + h * 0.003));
        float run = smoothstep(0.45, 0.62, cs.g) * (0.4 + 0.6 * smoothstep(0.35, 0.65, bs.r));
        float drop = 1.0 - smoothstep(1.0, 3.0 + 5.0 * cs.b, top - h);
        wl *= 1.0 - 0.45 * run * drop * step(2.0, top);
        // lime washed out of the joints: pale runs under the odd panel joint
        float lime = smoothstep(0.62, 0.72, cs.a) * (1.0 - smoothstep(0.0, 1.2 + 1.5 * cs.r, fract(h / 1.5) * 1.5)) * step(0.45, rsH) * step(0.3, h);
        wl *= 1.0 + 0.3 * lime * (1.0 - run);
        wl *= 1.0 - 0.16 * (1.0 - smoothstep(0.2, 1.2, h)) * (0.6 + 0.4 * bs.g);
        // the sunlit road throws a warm light onto the foot of a wall in shade
        hsBarEm += diffuseColor.rgb * uSunCol * (0.035 * max(uSunDirW.y, 0.0) * (1.0 - uNight) * (1.0 - smoothstep(0.0, 5.0, h)));
      }
      // weep holes and what runs out of them
      float wx = mod(s + 1.5, 3.0) - 1.5;
      float hole = hsBox(wx, 0.045, fwS) * hsBox(h - 1.6, 0.045, fwH) * step(2.4, top);
      float wst = hsBox(wx, 0.06 + 0.03 * (1.6 - h), fwS) * step(h, 1.6) * smoothstep(0.3, 1.5, h) * step(2.4, top) * (1.0 - hole);
      vec3 wcol = hsHash(vec2(mod(floor((s + 1.5) / 3.0), 509.0), 2.2)) < 0.6 ? vec3(1.12, 1.1, 1.05) : vec3(0.9, 0.78, 0.66);
      // streaks from the coping: the canvas concrete's own streaks, darkened near the top
      float strk = (1.0 - smoothstep(0.0, 4.0, top - h)) * smoothstep(0.0, 0.25, 0.95 - tx.r) * (0.5 + 0.5 * cv.r);
      // creepers over the top and moss at the foot, in patches
      float cr = smoothstep(0.44, 0.58, cv.g) * step(2.0, top) * (1.0 - smoothstep(1.3 + 2.2 * cv.b, 1.9 + 2.6 * cv.b, top - h)), leaves = 0.0;
      // (world pass 11, second look) on about a third of the 300 m runs the creeper has been let
      // go: curtains tens of metres long hang from the coping a third of the way to nearly the
      // foot, their lower edge in lobes and trailing ends, so a tall wall in shade reads from the
      // chase camera as concrete and planting rather than one even grey plane
      // Each plant, set every 3.6 m along the top, hangs a curtain a little longer or shorter
      // than its neighbours' (the stretch's own reach, from a quarter of the wall to nearly all of
      // it), broad and rounded at its foot, overlapping the next; a few have yellowed or turned
      // a dull red (ivT).
      float ivR = step(0.66, hsHash(vec2(mod(floor(s / 300.0), 97.0), 23.9))) * step(2.0, top), ivC = 0.0, ivT = 1.0;
      if (ivR > 0.5) {
        // (world pass 12) the plants were evenly spaced and much alike, so a long sunlit wall
        // carried a regular scallop: now each stands off its 3.6 m slot by up to a third of it,
        // spreads from 0.6 to 1.4 slots, about one in eight is missing and one in six has sent a
        // long tongue down; the stretch's reach also swells and thins over about 11 m
        float pp = floor(s / 3.6), c11 = floor(s / 11.0), f11 = smoothstep(0.0, 1.0, fract(s / 11.0));
        float sw = mix(hsHash(vec2(mod(c11, 1021.0), 31.7)), hsHash(vec2(mod(c11 + 1.0, 1021.0), 31.7)), f11);
        for (int q = -1; q <= 1; q++) {
          float pq = pp + float(q);
          float hq = hsHash(vec2(mod(pq, 1021.0), 27.1)), hj = hsHash(vec2(mod(pq, 1021.0), 29.9));
          float x = (s / 3.6 - pq - 0.5 - 0.66 * (hj - 0.5)) / (0.6 + 0.8 * fract(hq * 13.7));
          float lq = step(0.12, fract(hq * 7.3)) * (0.3 + 0.7 * hq) * (fract(hj * 5.1) < 0.16 ? 1.35 : 1.0);
          float rq = (top - 1.0) * (0.25 + 0.7 * cv.r) * smoothstep(0.22, 0.4, cv.g) * (0.55 + 0.6 * sw) * lq * max(0.0, 1.0 - x * x * x * x);
          rq = min(rq, top - 0.5);
          float cq = 1.0 - smoothstep(rq - 0.3, rq + 0.15, top - h);
          if (cq > ivC) { ivC = cq; ivT = hsHash(vec2(mod(pq, 1021.0), 28.3)); }
        }
      }
      cr = max(cr, ivC);
      if (cr > 0.001) {
        vec4 lf = texture2D(uNoise, vec2(s * 0.6, h * 0.6));
        cr *= 1.0 - smoothstep(0.4 + 2.2 * cv.b, 1.0 + 2.6 * cv.b, top - h + 0.6 * (lf.b - 0.5)) * (1.0 - ivC);
        cr *= 1.0 - ivC * (1.0 - ivC) * 2.4 * smoothstep(0.45, 0.7, lf.b);          // ragged, trailing lower edge
        leaves = smoothstep(0.42, 0.55, lf.a + 0.15 * lf.r);
      }
      float moss = (1.0 - smoothstep(0.0, 0.7 + 0.5 * cv.r, h)) * smoothstep(0.45, 0.6, cv.r);
      vec3 wc = vec3(wl * (1.0 - 0.55 * jn) * (1.0 - 0.3 * strk));
      wc = mix(wc, wcol, wst * 0.5);
      wc *= 1.0 - 0.85 * hole;
      wc = mix(wc, vec3(0.62, 0.7, 0.5), moss * 0.35);
      diffuseColor.rgb *= wc;
      vec3 lvA = vec3(0.02, 0.035, 0.012), lvB = vec3(0.06, 0.1, 0.03);
      if (ivT < 0.07) { lvA = vec3(0.05, 0.02, 0.01); lvB = vec3(0.12, 0.045, 0.02); }           // turned red
      else if (ivT < 0.19) { lvA = vec3(0.035, 0.04, 0.012); lvB = vec3(0.095, 0.1, 0.03); }     // yellowing
      diffuseColor.rgb = mix(diffuseColor.rgb, mix(lvA, lvB, leaves) * (0.8 + 0.4 * cv.a), cr * (0.55 + 0.45 * leaves));
      hsCN *= 1.0 - cr;
      if (cr > 0.01) hsBarR = mix(0.9, 0.75, leaves);
    } else {
      // fascia: panel joints, a dark drip line under the deck edge, stains
      float drip = hsBox(h - top - 0.06, 0.04, fwH);
      vec4 sn = texture2D(uNoise, vec2(s * 0.13, h * 0.02));
      diffuseColor.rgb *= wl * (1.0 - 0.7 * jn) * (1.0 - 0.5 * drip) * (1.0 - 0.25 * smoothstep(0.5, 0.75, sn.a));
    }
  }
#endif
  // galvanised steel: a dull zinc, grey rather than a mirror of the blue sky (at metalness
  // 0.75 and roughness 0.4 every lamp post and gantry read as dark navy against the sky)
  hsRough = mix(0.92, kRg, kOn) * k0 + 0.55 * k1 + mix(0.55, 0.42, isClad + isDoor) * k2 + 0.3 * k3;
  if (hsBarR >= 0.0) hsRough = hsBarR;
  hsMetal = 0.5 * k1 + mix(0.1, 0.35, isClad + isDoor) * k2;
  vec3 hsGEmit = vec3(0.0);
  // Open ground (kind 4; glow holds its style: 0 town, 0.25 country, 0.5 port yard), drawn
  // from world position in lots: car parks with their stalls and cars, paved yards, grass,
  // bare earth, footpaths round each lot; fields and hedges in the country; slabs and
  // painted bays in the port. Far off it fades to the plain ground colour.
  if (k4 > 0.5 && (n.y > 0.6 || glow > 0.9)) {
    vec2 gp = vec2(vHsW.x, vHsZ), gf = max(fwidth(gp), vec2(1e-3));
    float dist = length(vHsW - cameraPosition);
    vec3 g = diffuseColor.rgb, lotC;
    float gr = 0.92, lit = 0.0;
    // the photo set for this patch: arrays (1 or 5, 0 none), layer, tile, weight, hue, mean
    float gA = 0.0, gL = 0.0, gT = 2.0, gW = 1.0, gH = 0.3;
    vec3 gM = vec3(0.2);
    // where the ground fades into its plain far colour (a zone's GROUND may set all three:
    // a far colour of its own, e.g. its macro tint by height or slope, and the fade's range)
    vec3 gFarC = g; float gFar0 = 260.0, gFar1 = 900.0;
    if (glow > 0.9) {
      // the open-country zones (js/zones/): uv x the distance from the centreline / 6, y the
      // ground's height over the road
      float hRel = vHsUv.y, lat = abs(vHsUv.x) * 6.0, side = vHsUv.x < 0.0 ? -1.0 : 1.0;
      ${ZONE_GROUND}
    } else if (glow < 0.12) {
      vec2 cs = vec2(48.0, 40.0), cid = floor(gp / cs), cl = gp - cid * cs;
      cid.y = mod(cid.y, 96.0);
      float h = hsHash(cid + 0.5), h2 = hsHash(cid.yx + 7.3);
      float path = 1.0 - hsBox(cl.x - 24.0, 22.4, gf.x) * hsBox(cl.y - 20.0, 18.4, gf.y);
      if (h < 0.34) {
        // car park: two rows of stalls each side of an aisle, a car in most
        float ry = mod(cl.y - 2.0, 18.0), sx = mod(cl.x, 2.6);
        float row = step(ry, 5.2) + step(12.8, ry);
        float lines = hsBox(sx - 1.3, 1.24, gf.x);
        lotC = vec3(0.045, 0.046, 0.05) * (0.85 + 0.3 * tx.r);
        lotC = mix(lotC, vec3(0.55, 0.55, 0.52), (1.0 - lines) * row * 0.8 * (1.0 - smoothstep(0.3, 1.2, gf.x)));
        vec2 st = vec2(floor(cl.x / 2.6), floor((cl.y - 2.0) / 9.0));
        float hc = hsHash(st + cid * 3.1);
        float car = step(hc, 0.62) * row * hsBox(sx - 1.3, 0.85, gf.x) * hsBox(mod(ry, 12.8) - 2.6 + step(12.8, ry) * 0.0, 2.1, gf.y);
        vec3 cc = hc < 0.15 ? vec3(0.6) : hc < 0.3 ? vec3(0.03) : hc < 0.4 ? vec3(0.25, 0.03, 0.02) : hc < 0.5 ? vec3(0.04, 0.08, 0.22) : vec3(0.22);
        lotC = mix(lotC, cc, car);
        gr = mix(0.85, 0.35, car); lit = 1.0;
        gA = 1.0 - car; gL = 0.0; gT = 4.04; gW = 1.4; gM = KM_ASPH;
      } else if (h < 0.56) {
        lotC = vec3(0.2, 0.195, 0.185) * (0.85 + 0.3 * tx.r) * (0.9 + 0.2 * h2);
        float j = (1.0 - hsBox(mod(cl.x, 6.0) - 3.0, 2.95, gf.x) * hsBox(mod(cl.y, 6.0) - 3.0, 2.95, gf.y)) * (1.0 - smoothstep(0.3, 1.0, gf.x));
        lotC *= 1.0 - 0.35 * j; lit = 0.6;
        gA = 1.0; gL = 3.0; gT = 2.0; gW = 1.0; gM = KM_CAST;
      } else if (h < 0.84) {
        lotC = vec3(0.055, 0.085, 0.03) * (0.6 + 0.7 * nz.g) * (0.85 + 0.3 * h2);
        lotC = mix(lotC, vec3(0.025, 0.045, 0.018), smoothstep(0.6, 0.68, nz.a) * 0.8);
        gr = 1.0;
        gA = 5.0; gL = 6.0; gT = 2.0; gW = 1.1; gH = 0.15; gM = KM_GRASS;
      } else {
        lotC = vec3(0.13, 0.105, 0.075) * (0.75 + 0.5 * nz.b);
        gA = 5.0; gL = 7.0; gT = 2.0; gW = 1.0; gH = 0.4; gM = KM_DIRT;
      }
      lotC = mix(lotC, vec3(0.2, 0.2, 0.19) * (0.9 + 0.2 * tx.r), path);
      lit *= step(0.5, h2);
      vec2 lp = cl - vec2(24.0, 20.0);
      hsGEmit = lotC * vec3(1.0, 0.75, 0.45) * uLamp * lit * (0.5 + 1.6 * exp(-dot(lp, lp) / 220.0));
    } else if (glow < 0.37) {
      vec2 cs = vec2(64.0, 60.0), cid = floor(gp / cs), cl = gp - cid * cs;
      cid.y = mod(cid.y, 64.0);
      float h = hsHash(cid + 0.5);
      lotC = mix(vec3(0.06, 0.09, 0.03), vec3(0.11, 0.1, 0.04), h) * (0.75 + 0.5 * nz.g);
      float hedge = 1.0 - hsBox(cl.x - 32.0, 31.0, gf.x) * hsBox(cl.y - 30.0, 29.0, gf.y);
      lotC = mix(lotC, vec3(0.02, 0.04, 0.015), hedge * 0.85);
      gr = 1.0;
      gA = 5.0; gL = 6.0; gT = 2.0; gW = 1.0; gH = 0.2; gM = KM_GRASS;
    } else if (glow < 0.69) {
      // Port yard, on the road's own lines (lat: metres from the centreline, signed by side;
      // zl: z mod 120, the chunk's layout): concrete slabs, a painted slot under every stack
      // (the yards in _buildPort: rows 2.9 m apart, columns 12.9 m from zl 8), yellow lines
      // along the blocks, worn aisles, oil under the slots; at night the high masts' pools
      // (three a chunk, 30 m up at zl 60)
      float sd = vHsUv.y < -0.5 ? -1.0 : vHsUv.y > 0.5 ? 1.0 : 0.0;
      float lat = vHsUv.x * 6.0, zl = mod(vHsZ, 120.0);
      vec2 rp = vec2(lat, vHsZ), rf = max(fwidth(rp), vec2(1e-3));
      float far0 = 1.0 - smoothstep(0.3, 1.2, rf.x);
      lotC = g * (0.92 + 0.16 * hsHash(floor(rp / 6.0) + 0.5));
      float j = 1.0 - hsBox(mod(lat, 6.0) - 3.0, 2.96, rf.x) * hsBox(mod(vHsZ, 6.0) - 3.0, 2.96, rf.y);
      lotC *= 1.0 - 0.25 * j * (1.0 - smoothstep(0.3, 1.0, rf.x));
      float paintW = 0.0, paintY = 0.0, wear = 0.0;
      if (sd != 0.0) {
        // which block of slots: first row centre and the number of rows
        float f0 = sd < 0.0 ? (lat < 44.0 ? ${(EDGE + 11).toFixed(2)} : ${(EDGE + 42).toFixed(2)}) : ${(EDGE_L + 12).toFixed(2)};
        float nr = sd < 0.0 ? (lat < 44.0 ? 5.0 : 6.0) : 3.0;
        float r = floor((lat - f0 + 1.45) / 2.9), lr = lat - f0 - r * 2.9;
        float cI = floor((zl - 8.0 + 6.45) / 12.9), lz = zl - 8.0 - cI * 12.9;
        float inBlk = step(0.0, r) * step(r, nr - 1.0) * step(0.0, cI) * step(cI, 8.0);
        float slot = (hsBox(abs(lr) - 1.31, 0.04, rf.x) * step(abs(lz), 6.32) + hsBox(abs(lz) - 6.26, 0.05, rf.y) * step(abs(lr), 1.35)) * inBlk;
        paintW = slot * 0.75;
        // oil and rust under the boxes, worn aisles between the blocks
        wear = inBlk * smoothstep(0.62, 0.75, nz.a) * step(abs(lr), 1.1) * 0.5;
        float e0 = f0 - 1.75, e1 = f0 + (nr - 1.0) * 2.9 + 1.75;
        paintY = (hsBox(lat - e0, 0.08, rf.x) + hsBox(lat - e1, 0.08, rf.x)) * step(zl, 118.0);
        float aisle = sd < 0.0 ? 1.0 - smoothstep(4.0, 8.0, abs(lat - 44.0)) : 0.0;
        paintW += aisle * hsBox(abs(lat - 44.0), 0.06, rf.x) * step(0.5, fract(vHsZ / 9.0));
        wear = max(wear, aisle * (0.25 + 0.25 * smoothstep(0.3, 0.7, nz.b)) * (1.0 - smoothstep(0.4, 2.2, abs(abs(lat - 44.0) - 2.0))));
        // the cross aisle where one chunk's blocks end and the next begin: a stop line
        paintW += hsBox(zl - 119.2, 0.15, rf.y) * step(f0 - 1.5, lat) * step(lat, e1);
      }
      lotC *= 1.0 - 0.45 * wear;
      lotC = mix(lotC, vec3(0.58, 0.58, 0.55), clamp(paintW, 0.0, 1.0) * far0);
      lotC = mix(lotC, vec3(0.6, 0.42, 0.05), clamp(paintY, 0.0, 1.0) * 0.8 * far0);
      // the masts' light: each a point 30 m up (cos^3 falloff)
      float slat = sd * lat, dz = mod(zl - 60.0 + 60.0, 120.0) - 60.0, E = 0.0;
      for (int i = 0; i < 3; i++) {
        float ml = i == 0 ? ${(-(EDGE + 36)).toFixed(2)} : i == 1 ? ${(EDGE_L + 30).toFixed(2)} : ${(-(EDGE + 118)).toFixed(2)};
        float d2 = hsSq(slat - ml) + dz * dz;
        E += pow(900.0 / (d2 + 900.0), 1.5);
      }
      hsGEmit = lotC * (uLamp * 0.12 + vec3(0.92, 0.97, 1.05) * uLampOn * 1.05 * E * step(0.5, abs(sd)));
      gA = 1.0; gL = 2.0; gT = 3.0; gW = 0.9; gM = KM_BAR;
    } else {
      // Truck yard apron (_truckYard), a slab of its own: uv = (bay, metres from the shed wall).
      // glow 0.7 + pitch / 100: bays (yellow lines between them, a white limit line, wheel wear,
      // oil where the trailers stand); above 0.88 a hatched keep-clear box at a drive-in door
      // (u 0..1 across its 5.2 m). Lit at night by the lamps over the doors.
      vec2 a = vHsUv, af = max(fwidth(a), vec2(1e-4));
      float far0 = 1.0 - smoothstep(0.3, 1.2, af.y);
      lotC = g * (0.92 + 0.14 * hsHash(floor(gp / 4.5) + 0.5));
      float jn = 1.0 - hsBox(mod(gp.x, 4.5) - 2.25, 2.23, gf.x) * hsBox(mod(gp.y, 4.5) - 2.25, 2.23, gf.y);
      lotC *= 1.0 - 0.2 * jn * far0;
      float pY = 0.0, pW = 0.0, wear = 0.0;
      if (glow < 0.88) {
        float pitch = (glow - 0.7) * 100.0, um = (fract(a.x + 0.5) - 0.5) * pitch, dc = (fract(a.x) - 0.5) * pitch;
        pY = hsBox(um, 0.06, af.x * pitch) * step(1.0, a.y) * step(a.y, 16.5);
        pW = hsBox(a.y - 17.0, 0.08, af.y);
        wear = (1.0 - smoothstep(0.12, 0.4, abs(abs(dc) - 1.05))) * step(a.y, 18.0) * (0.2 + 0.2 * nz.b);
        wear = max(wear, smoothstep(0.55, 0.75, nz.a) * (1.0 - smoothstep(0.5, 1.0, abs(dc))) * step(1.5, a.y) * step(a.y, 6.0) * 0.9);
      } else {
        float ed = min(min(a.x, 1.0 - a.x) * 5.2, 9.0 - a.y), ef = max(fwidth(ed), 1e-4);
        float dg = (gp.x + gp.y) / 1.3, df = max(fwidth(dg), 1e-4);
        pY = max(hsBox(ed - 0.14, 0.08, ef), hsBox(fract(dg) - 0.5, 0.17, df) * step(0.35, ed));
      }
      lotC *= 1.0 - 0.45 * wear * far0;
      lotC = mix(lotC, vec3(0.58, 0.58, 0.55), clamp(pW, 0.0, 1.0) * far0);
      lotC = mix(lotC, vec3(0.6, 0.42, 0.05), clamp(pY, 0.0, 1.0) * 0.85 * far0);
      hsGEmit = lotC * (uLamp * 0.15 + vec3(1.0, 0.86, 0.62) * uLampOn * 0.9 * exp(-a.y / 6.0));
      gA = 1.0; gL = 2.0; gT = 3.0; gW = 0.9; gM = KM_BAR;
    }
    // at the foot of an elevated road (see groundEdge): a gravel verge along the wall, and
    // the ground beyond it in the deck's shade with half its sky hidden, so it does not read
    // as one flat, evenly lit colour (pink at sunset)
    {
      float eL = vHsUv.y, foot = vHsUv.x * 6.0 - (eL < 0.0 ? ${EDGE.toFixed(2)} : ${EDGE_L.toFixed(2)});
      float on = abs(eL) * step(1.0, vHsUv.x) * step(glow, 0.69);
      float occ = on * (1.0 - smoothstep(2.0, 26.0, foot));
      if (on * (1.0 - step(5.5, foot)) > 0.5) {
        lotC = vec3(0.12, 0.11, 0.095) * (0.75 + 0.5 * nz.b) * (0.9 + 0.2 * tx.r);
        gr = 0.97; hsGEmit *= 0.3;
        gA = 5.0; gL = 5.0; gT = 3.0; gW = 1.15; gH = 0.4; gM = KM_GRAV;
#if HS_Q > 0
        if (glow < 0.12) {
          // city (world pass 11): a service lane along the wall (see World._streetLevel): a
          // concrete gutter at the foot, asphalt with a bay line every 6 m (z = 0 mod 6, the
          // cars stand at 3 mod 6) and oil where the cars stand, a kerb at 3.47 m and pavement
          // slabs to the verge's edge; the lines fade out where a pixel spans them
          float zw = vHsZ, fq = max(fwidth(zw), 1e-3), ff = max(fwidth(foot), 1e-3), near0 = 1.0 - smoothstep(0.08, 0.5, max(fq, ff));
          float bz = mod(zw, 6.0), lz = bz - 3.0;
          vec3 asp = vec3(0.062, 0.061, 0.06) * (0.82 + 0.36 * tx.r) * (0.88 + 0.24 * nz.b);
          float tick = hsBox(abs(lz) - 3.0, 0.055, fq) * step(0.75, foot) * step(foot, 3.25) * (0.55 + 0.45 * step(0.35, hsHash(vec2(floor(zw / 6.0 + 0.5), 3.1))));
          float oil = (1.0 - smoothstep(0.25, 1.0, length(vec2(lz / 1.7, (foot - 1.9) / 0.65)))) * (0.35 + 0.5 * nz.a);
          asp *= 1.0 - 0.45 * oil;
          asp = mix(asp, vec3(0.5, 0.5, 0.47) * (0.8 + 0.2 * nz.g), tick * 0.85 * near0);
          float gut = 1.0 - smoothstep(0.42, 0.46, foot), kerb = hsBox(foot - 3.47, 0.08, ff), pave = smoothstep(3.5, 3.54, foot);
          vec3 slab = vec3(0.2, 0.195, 0.185) * (0.86 + 0.28 * hsHash(floor(vec2(foot, zw) / 0.9) + 0.5));
          float jn = (1.0 - hsBox(mod(foot - 3.55, 0.9) - 0.45, 0.43, ff) * hsBox(mod(zw, 0.9) - 0.45, 0.43, fq)) * near0;
          slab *= 1.0 - 0.3 * jn;
          vec3 cv = mix(asp, vec3(0.16, 0.155, 0.145) * (0.8 + 0.3 * nz.b), gut);
          cv = mix(cv, slab, pave);
          cv = mix(cv, vec3(0.28, 0.275, 0.26), kerb);
          lotC = cv;
          gr = mix(mix(0.86, 0.4, oil * 0.6), 0.9, max(pave, gut));
          gA = 1.0 - pave; gL = 0.0; gT = 4.04; gW = 1.3; gH = 0.3; gM = KM_ASPH;
          if (pave > 0.5) { gA = 1.0; gL = 3.0; gT = 2.0; gW = 1.0; gM = KM_CAST; }
        }
#endif
      }
      lotC *= 1.0 - 0.45 * occ; hsGEmit *= 1.0 - 0.5 * occ;
    }
#if HS_Q > 0
    // port: a rail siding along the foot of the road on the quay side (world pass 10): a bed
    // of ballast and timber sleepers every 0.65 m (the rails and wagons are geometry, _corridor)
    if (glow > 0.37 && glow < 0.69 && vHsUv.y < -0.5) {
      float rl = vHsUv.x * 6.0 - ${(EDGE + 6.8).toFixed(2)};
      if (abs(rl) < 1.7) {
        float bal = 1.0 - smoothstep(1.4, 1.7, abs(rl)), zq = vHsZ / 0.65, fq = max(fwidth(zq), 1e-3);
        vec3 bc = vec3(0.15, 0.14, 0.125) * (0.75 + 0.5 * nz.b) * (0.9 + 0.2 * tx.r);
        float slp = hsBox(fract(zq) - 0.5, 0.18, fq) * hsBox(rl, 1.3, gf.x) * (1.0 - smoothstep(0.25, 0.6, fq));
        bc = mix(bc, vec3(0.075, 0.06, 0.045) * (0.8 + 0.4 * nz.a), slp + 0.36 * smoothstep(0.25, 0.6, fq) * hsBox(rl, 1.3, gf.x));
        bc *= 1.0 - 0.3 * (hsBox(abs(rl) - 0.72, 0.12, gf.x));      // rust and grease under the rails
        lotC = mix(lotC, bc, bal); gr = mix(gr, 0.95, bal); hsGEmit *= 1.0 - 0.6 * bal;
        if (bal > 0.5) { gA = 5.0; gL = 5.0; gT = 3.0; gW = 1.1; gH = 0.3; gM = KM_GRAV; }
      }
    }
#endif
    float far = smoothstep(gFar0, gFar1, dist);
#if HS_Q > 0
    // the lot's photo set (a car park's asphalt, a yard's concrete, grass, earth, slabs),
    // only where it is not already faded into the plain far colour
    if (kOn > 0.5 && gA > 0.5 && far < 0.999 && (gA < 5.5 || uKitZ > 0.5)) {
      vec3 gc, go; vec2 gxy;
      hsKitG(gA, gL, gT, gp, gdx, gdy, gc, go, gxy);
      lotC *= hsKitDet(gc, gM, gW, gH) * (0.8 + 0.2 * go.r);
      gr = mix(gr, go.g, 0.7);
      hsCN = vec3(gxy.x, 0.0, gxy.y) * (1.0 - far);
    }
#endif
    diffuseColor.rgb = mix(lotC, gFarC, far);
    hsGEmit *= 1.0 - far;
    hsRough = gr;
  }
  // Rain: concrete soaks dark and takes a sheen, metal just glistens. On walls the water
  // runs down in thin streaks that creep slowly; on flat ground it stands in the low spots.
  if (uWetW > 0.003) {
    float wet = uWetW * (k0 + 0.45 * (k1 + k2));
    if (abs(n.y) < 0.6) {
      float st = texture2D(uNoise, vec2(cuv.x * 0.061, cuv.y * 0.0042 + uTime * 0.0005)).a;
      st = smoothstep(0.56, 0.74, st) * (1.0 - smoothstep(0.05, 0.3, fwidth(cuv.x)));
      wet *= 0.75 + 0.25 * smoothstep(0.0, 0.8, 1.0 - tx.r) + 0.35 * st;
      hsRough = mix(hsRough, 0.12, uWetW * st * k0);
    } else if (n.y > 0.6) {
      float lo = smoothstep(0.62, 0.7, nz.g + 0.25 * nz.a + 0.25 * (0.5 - kHt) * kOn) * k0 * smoothstep(0.4, 0.9, uWetW);
      diffuseColor.rgb *= 1.0 - 0.25 * lo;
      hsRough = mix(hsRough, 0.06, lo);
    }
    diffuseColor.rgb *= 1.0 - 0.36 * wet;
    hsRough = mix(hsRough, hsRough * 0.42, wet);
  }
  // lamp glow from the textured, wet-darkened albedo (the flat vertex colour read as a cream
  // band along every barrier at night); the lamp lens itself stays at full strength.
  // Containers carry their kind in the glow value (0.35 to 0.55), not a light: only a faint
  // share of it, or a stacked yard shone at midnight like daytime.
  totalEmissiveRadiance += diffuseColor.rgb * uLamp * mix(glow * (1.0 - 0.82 * isC), 0.1, isClad + isDoor) * (1.0 - k4) + vColor.rgb * uLamp * 3.5 * k3 + hsGEmit + hsBarEm;
}
`;

// Tunnel light (road, walls, ceiling and fittings; all self-lit materials). Every tunnel surface
// carries its cross-section position in its uv: p = (u, v), u the X offset from the centreline,
// v the height over the road. Two rows of luminaires run under the arch at (+-TUN_LU, TUN_LV);
// each fitting is a line source along the road, so the light it gives a surface has a closed
// form (Lambert, integrated along the fitting). The nearest fittings of each row are summed
// exactly (pools of light on the walls and road, scallops between them) and the rest of the row
// as one continuous line of the same mean output. The fittings throw their light inward and
// down (a broad asymmetric beam), so the crown stays dimmer than the walls.
// uTunI: luminaire colour times level. uTunZ: x entrance, y exit (z from the floating origin),
// z the reinforcement through the threshold and exit zones (1 by day, 0 at night), w bounce.
const TUN_GLSL = /* glsl */`
uniform vec3 uTunI;
uniform vec4 uTunZ;
float hsTunLen(float zc) {
  float d = zc - uTunZ.x, e = uTunZ.y - zc;
  float x = max(1.6 * (1.0 - smoothstep(96.0, 150.0, d)) * step(-1.0, d), 0.8 * (1.0 - smoothstep(48.0, 72.0, e)) * step(-1.0, e));
  return 1.6 + x * uTunZ.z;
}
float hsTunE(vec2 p, float z, vec3 n) {
  float E = 0.0, kc = floor((z - 3.0) / 6.0 + 0.5);
  // the nearest three fittings of each row exactly (one on low), the rest as a line
#if HS_Q > 0
  const int KK = 1;
#else
  const int KK = 0;
#endif
  float duty = hsTunLen(z) / 6.0;
  for (int r = 0; r < 2; r++) {
    float s = r == 0 ? -1.0 : 1.0;
    vec2 v = p - vec2(s * ${TUN_LU.toFixed(3)}, ${TUN_LV.toFixed(3)});
    float r2 = dot(v, v) + 0.3, ir = inversesqrt(r2);
    float fe = clamp(0.3 + 0.7 * dot(v * ir, vec2(-s * 0.42, -0.91)), 0.0, 1.0);
    float nd = -dot(n.xy, v), e = 0.0;
    for (int k = -KK; k <= KK; k++) {
      float zc = 3.0 + (kc + float(k)) * 6.0, h = 0.5 * hsTunLen(zc), t0 = zc - h - z, t1 = zc + h - z;
      float d0 = inversesqrt(r2 + t0 * t0), d1 = inversesqrt(r2 + t1 * t1);
      e += nd / r2 * (t1 * d1 - t0 * d0) - n.z * (d1 - d0);
    }
    float tR = (float(KK) + 0.5) * 6.0 + 3.0 + kc * 6.0 - z, tL = 3.0 + kc * 6.0 - (float(KK) + 0.5) * 6.0 - z;
    e += duty * nd / r2 * (2.0 - tR * inversesqrt(r2 + tR * tR) + tL * inversesqrt(r2 + tL * tL));
    E += max(e, 0.0) * fe;
  }
  return E;
}
// The same light from the table (makeTunnelLUT): domain 0 road (x = |u| / W), 1 walls (x = height
// share), 2 arch (x = angle from the springing over a half turn); blended to the threshold's
// longer fittings.
uniform sampler2D uTunLut;
float hsTunL(float dom, float x, float z) {
  float tx = (clamp(x, 0.0, 1.0) * ${(TUN_LUT_N - 1).toFixed(1)} + 0.5 + dom * ${TUN_LUT_N.toFixed(1)});
  float ty = z / 6.0;
  float a = texture2D(uTunLut, vec2(tx / ${(TUN_LUT_N * 6).toFixed(1)}, ty)).r, b = texture2D(uTunLut, vec2((tx + ${(TUN_LUT_N * 3).toFixed(1)}) / ${(TUN_LUT_N * 6).toFixed(1)}, ty)).r;
  float m = clamp((hsTunLen(z) - 1.6) / 1.6, 0.0, 1.0);
  return mix(a * a, b * b, m) * 16.0;
}
vec3 hsTunLitE(float E, float ao, float ny) { return uTunI * (E + uTunZ.w * ao * (0.75 + 0.25 * ny)); }
// Daylight through the nearer mouth (uTunDay: the open road's light, 0 at night): the share of
// the opening a surface s metres in sees (a view factor, half at the mouth, a tenth 6 m in),
// more on faces turned toward it. It is not the luminaires', so the eye factor in uTunI
// leaves it alone: from outside the mouth's first metres stay lit and the tube goes dark.
uniform vec3 uTunDay;
vec3 hsTunDay(float z, vec3 n) {
  float sA = z - uTunZ.x, sB = uTunZ.y - z, s = max(min(sA, sB), 0.0);
  float to = sA < sB ? -n.z : n.z;
  float F = 0.5 - 0.5 * s * inversesqrt(s * s + 30.0);
  return uTunDay * F * clamp(0.7 + 0.25 * n.y + 0.5 * to, 0.25, 1.3);
}
// Diffuse light at a surface: the luminaires plus what the bright walls and road bounce round
// (ao: 1 in the open, less in corners).
vec3 hsTunLit(vec2 p, float z, vec3 n, float ao) {
  return uTunI * (hsTunE(p, z, n) * ${TUN_GAIN.toFixed(1)} + uTunZ.w * ao * (0.75 + 0.25 * n.y));
}
// The rows of fittings mirrored in a glossy surface: where the reflected ray R passes each row,
// broken into the fittings along it; rough widens the highlight with distance.
float hsTunSpec(vec2 p, float z, vec3 R, float rough) {
  float S = 0.0, rl2 = max(dot(R.xy, R.xy), 1e-4);
  for (int r = 0; r < 2; r++) {
    float s = r == 0 ? -1.0 : 1.0;
    vec2 L = vec2(s * ${TUN_LU.toFixed(3)}, ${TUN_LV.toFixed(3)}) - p;
    float t = dot(L, R.xy) / rl2;
    if (t <= 0.0) continue;
    float dl = length(R.xy * t - L), w = 0.12 + rough * rough * t * 0.5;
    float zh = z + R.z * t, c = 3.0 + floor((zh - 3.0) / 6.0 + 0.5) * 6.0, hl = 0.5 * hsTunLen(c);
    float wz = w * (1.0 + abs(R.z) * 3.0);
    float along = clamp((hl - abs(zh - c)) / wz + 0.5, 0.0, 1.0);
    S += exp(-hsSq(dl / w)) * min(1.0, 0.2 / w) * along;
  }
  return S;
}
`;

const GLOW_VERT = /* glsl */`
attribute vec4 color;
uniform float fogNear, fogFar;
uniform vec3 uCar;
varying vec3 vC;
varying vec2 vUv;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  // "normal" carries the billboard corner offset; z holds a minimum angular size factor
  float grow = max(1.0, -mv.z * normal.z);
  mv.xy += normal.xy * grow;
  gl_Position = projectionMatrix * mv;
  float f = 1.0 - clamp((-mv.z - fogNear) / (fogFar - fogNear), 0.0, 1.0);
  // alpha 2: a retroreflector, lit only in the car's headlights
  float retro = 1.0;
  if (color.a > 1.5) {
    vec3 rel = (modelMatrix * vec4(position, 1.0)).xyz - uCar;
    retro = smoothstep(4.0, 14.0, rel.z) * (1.0 - smoothstep(60.0, 190.0, rel.z)) * (1.0 - smoothstep(6.0 + rel.z * 0.12, 12.0 + rel.z * 0.2, abs(rel.x)));
  }
  // A light drawn larger than its true size is dimmed to match, so a long row of
  // lamps does not pile up into one white patch at the vanishing point.
  vC = color.rgb * (f * (2.0 - f)) * retro / grow;
  vUv = uv;
}`;
const GLOW_FRAG = /* glsl */`
uniform sampler2D map;
uniform float uGain;
varying vec3 vC;
varying vec2 vUv;
void main() {
  // Added straight in display space: squaring the falloff keeps halos tight and
  // skipping the transfer curve keeps their colour from washing out to white.
  float t = texture2D(map, vUv).r;
  gl_FragColor = vec4(vC * t * t * uGain, 1.0);
}`;

const SKYLINE_VERT = /* glsl */`
varying vec2 vUv;
varying vec3 vDir;
void main() {
  vUv = uv;
  vDir = position;
  vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  gl_Position = p.xyww;
}`;
const SKYLINE_FRAG = /* glsl */`
uniform sampler2D map;
uniform float uSkyK;
uniform vec3 uHzAway, uHzHor, uHzGlow, uHzCity, uSunDirW, uSunCol;
uniform float uNight, uTime;
varying vec2 vUv;
varying vec3 vDir;
${HAZE_GLSL}
void main() {
  vec4 t = texture2D(map, vUv);
  float a = max(t.r, t.g);
  if (a < 0.004) discard;
  vec3 d = normalize(vec3(vDir.x, 0.0, vDir.z));
  vec3 hz = hsHaze(d, uHzAway, uHzHor, uSunDirW, uHzGlow, uHzCity);
  // which way the visible face looks: the front toward us, or a side
  vec2 fr = -d.xz, sd = vec2(-d.z, d.x);
  vec2 fn = normalize(mix(fr, t.b < 0.5 ? sd : -sd, abs(t.b - 0.5) * 1.6));
  vec2 sxz = uSunDirW.xz / max(length(uSunDirW.xz), 1e-3);
  float lit = max(dot(fn, sxz), 0.0) * smoothstep(-0.02, 0.15, uSunDirW.y);
  float hgt = (vUv.y * 200.0 - 60.0);                   // metres above the eye
  // aerial perspective: the far layer barely darker than the haze, the near one more so,
  // both fading into the haze toward their feet
  vec3 farC = hz * mix(vec3(0.7, 0.76, 0.88), vec3(0.42, 0.4, 0.45), uNight);
  vec3 nearC = hz * mix(vec3(0.46, 0.51, 0.62), vec3(0.2, 0.19, 0.22), uNight);
  vec3 sun = uSunCol * lit * 0.12 * (1.0 - uNight);
  vec3 c = mix(farC + sun * 0.5, nearC + sun, t.r);
  c = mix(c, hz, (1.0 - smoothstep(-24.0, 6.0, hgt)) * 0.55);
  // night: windows, the glow of the streets below, blinking red lights
  float win = t.a * step(t.a, 0.98);
  float red = step(0.98, t.a) * step(0.5, fract(uTime * 0.5 + fract(vUv.x * 937.0)));
  c += vec3(1.0, 0.78, 0.52) * win * uNight * mix(0.35, 0.8, t.r);
  c += uHzCity * 1.5 * (1.0 - smoothstep(-20.0, 30.0, hgt));
  c += vec3(1.2, 0.08, 0.05) * red * uNight * 2.0;
  gl_FragColor = vec4(c, a * uSkyK);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

// Fog for the buildings, plus a ground haze over the distant blocks, thicker toward their feet,
// so the far city stands in layers (the sky's haze by day, its city glow at night). One look-up
// of the haze colour serves both.
const HAZE_GROUND = /* glsl */`
{
  vec3 hd = vHsW - cameraPosition;
  float hdist = length(hd);
  vec3 hzc = hsHazeDir(hd / max(hdist, 1.0));
#ifdef USE_FOG
  outgoingLight = mix(outgoingLight, hzc, smoothstep(fogNear, fogFar, vFogDepth));
#endif
  float gh = smoothstep(220.0, 1300.0, hdist) * (0.12 + 0.3 * (1.0 - smoothstep(-25.0, 90.0, hd.y)));
  outgoingLight = mix(outgoingLight, hzc + uHzCity * 0.6, gh);
}
`;

const byDist = (p, q) => p.d - q.d;

// Splice the shared code into a three material. `frag` is a list of [chunk, replacement];
// `pars` is extra fragment code placed before main(). `tunnel` swaps the haze for the
// tunnel's dark warm fog.
function patch(mat, key, shared, { uniforms = {}, pars = '', frag = [], vert = [], tunnel = false, haze = false } = {}) {
  mat.defines = Object.assign({ HS_SKYK: '1.0' }, mat.defines || {}, { HS_Q: 2 });
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, shared, uniforms);
    sh.vertexShader = sh.vertexShader
      .replace('void main() {', HS_VERT_PARS + 'void main() {')
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\n' + HS_VERT_MAIN);
    for (const [a, b] of vert) sh.vertexShader = sh.vertexShader.replace(a, b);
    let f = sh.fragmentShader.replace('void main() {', HS_FRAG_PARS + 'uniform vec3 uTunFog;\n' + pars + '\nvoid main() {');
    for (const [a, b] of frag) f = f.replace(a, b);
    const fog = tunnel
      ? '#ifdef USE_FOG\n outgoingLight = mix(outgoingLight, uTunFog, smoothstep(fogNear * 0.4, fogFar, vFogDepth) * 0.93);\n#endif\n'
      : haze ? HAZE_GROUND : 'outgoingLight = hsFogApply(outgoingLight);\n';
    sh.fragmentShader = f.replace('#include <opaque_fragment>', fog + '#include <opaque_fragment>').replace('#include <fog_fragment>', '');
  };
  mat.customProgramCacheKey = () => key;
  return mat;
}

// Buildings. Facades are drawn in the shader from face coordinates in metres (u along the
// face, faces 128 apart; v up from street level). Vertex colour is the wall (or glass)
// tint; the `hsx` attribute carries (family, seed 0..1, roof height in v, base storey kind,
// plus 10 where balconies are real geometry). Families:
//   0 glass curtain wall        1 precast concrete grid    2 brick (flats, warehouses)
//   3 metal panels, ribbon windows                         4 blank cladding
//   5 glass with fins           6 brutalist concrete       7 louvred plant
//   8 rendered flats with balconies                        9 pavement (its kerb as 10)
//  10 concrete or stone trim    11 tower under construction 12 metal trim
//  13 helipad deck              14 car paint               15 balcony glass
// Base storey kinds: 0 none, 1 shops, 2 lobby, 3 loading bays.
// Close up a window is a recess (parallax: reveals lit by the sun, a sill, a head) with a
// room behind it; far away the windows merge, a group of them at a time, into a speckle of
// lit floors that never aliases into a grid of equal squares.
// Storey heights, which the geometry follows so slabs and ledges meet the window rows.
const FAM_ST = [3.6, 3.4, 3.1, 3.6, 3.4, 3.8, 3.6, 3.4, 3.0, 3.4, 3.4, 3.4, 3.4, 3.4, 3.4, 3.4];
const FAM_BAY = [1.6, 3.2, 3.0, 1.6, 3.2, 1.6, 3.2, 3.2, 3.0, 3.2, 3.2, 3.2, 3.2, 3.2, 3.2, 3.2];
const BLDG_VERT = [
  ['void main() {', 'attribute vec4 hsx;\nvarying vec4 vHsX;\nvoid main() {'],
  ['#include <worldpos_vertex>', '#include <worldpos_vertex>\nvHsX = hsx;'],
];
const WIN_GLSL = /* glsl */`
// Light of a room: warm lamps in flats, whiter tubes in offices, the odd cool LED.
vec3 hsRoomCol(float h, float resi) {
  float x = resi > 0.5 ? h * 0.82 : 0.3 + h * 0.7;
  return x < 0.32 ? vec3(1.0, 0.6, 0.3) : x < 0.58 ? vec3(1.0, 0.74, 0.47) : x < 0.86 ? vec3(1.0, 0.88, 0.72) : vec3(0.8, 0.88, 1.0);
}
// Window c (cell) on face f: rgb is the light colour times brightness, a whether it is on.
// Offices light whole floors (in long runs) plus a scatter; flats light one unit at a time.
vec4 hsWin(vec2 c, float f, float seed, float resi, float litP) {
  // floors come in bands of two to four, let, empty or busy together (a dark block of
  // floors over a lit one), so a facade is never an even speckle
  float bnd = hsHash(vec2(floor(c.y / (2.0 + floor(seed * 3.0))) + f * 7.0, seed * 29.0 + 1.7));
  litP *= bnd < 0.28 ? 0.1 : bnd < 0.72 ? 1.0 : 1.75;
  float fl = hsHash(vec2(c.y * 1.37 + f * 0.11, seed * 17.3 + 0.5));
  float h1 = hsHash(c + vec2(f * 37.0, seed * 91.0));
  float on, hc;
  if (resi > 0.5) {
    float unit = floor((c.x + floor(seed * 3.0)) * 0.5);
    float hu = hsHash(vec2(unit + f * 37.0, c.y + seed * 53.0));
    on = step(hu, litP * (0.55 + 0.9 * fl)) * step(0.2, h1);
    hc = hu;
  } else {
    float seg = floor((c.x + floor(seed * 5.0)) / 6.0);
    float hs = hsHash(vec2(seg + f * 37.0, c.y + seed * 53.0));
    on = max(step(fl, litP * 1.3) * step(hs, 0.82), step(h1, litP * 0.3));
    hc = mix(h1, hs, 0.85);
  }
  float br = 0.22 + 1.7 * hsHash(c * 1.31 + seed + 2.0) * hsHash(c.yx * 0.71 + seed + 0.3);
  return vec4(hsRoomCol(hc, resi) * br, on);
}
`;
const ENV_CITY = /* glsl */`
// What glass mirrors: the sky with cloud in it, the buildings across the street, a band of
// city along the horizon (lit windows in it at night), the street below. hgt is the
// window's height over the street (metres): the lower floors mirror the facades opposite,
// which stand taller than them, and only the upper floors the open sky, so a facade's glass
// runs from grey and dark at the foot to sky at the top instead of one even blue.
// Rn: the reflection off the face's own plane, near true (the panes' wobble moves the sky
// in them but not where a roofline across the street falls, or a curtain wall mirrors the
// facades opposite as a mosaic of grey and blue panes).
vec3 hsEnvCity(vec3 R, float rough, float soft, float hgt, vec3 Rn) {
  vec3 sky = hsSkyRad(R, rough);
  float nearB = 0.0;
  vec3 nb = vec3(0.0);
#if HS_Q > 0
  // cloud: a layer overhead seen in the mirror, from the shared noise by direction (a fixed
  // level of the mip chain: this is called inside branches, so no derivatives)
  vec2 cq = R.xz / (max(R.y, 0.0) + 0.1) * 0.06;
  float cn = textureLod(uNoise, cq + vec2(0.31, 0.17), 1.5).r * 0.7 + textureLod(uNoise, cq * 2.9 + vec2(0.6, 0.2), 1.0).g * 0.3;
  float cov = smoothstep(0.5, 0.72, cn) * smoothstep(0.0, 0.1, R.y);
  vec3 cloudC = mix(vec3(hsLum(uHzHor) * 1.3) + uHzGlow * 0.6, uHzCity * 0.8 + vec3(0.01, 0.011, 0.016), uNight);
  sky = mix(sky, cloudC * (0.72 + 0.4 * cn), cov * 0.8);
  // the far side of the street: rooflines 14 to 70 m high, 35 to 90 m off, in blocks of
  // about 20 degrees; seen where the reflected ray passes under a roofline and over the street
  float azr = atan(Rn.x, Rn.z), bo = floor(azr * 2.9);
  float o1 = hsHash(vec2(bo, 3.0)), o2 = hsHash(vec2(bo, 5.0));
  float hO = 14.0 + 56.0 * o1 * o1, dO = 35.0 + 55.0 * o2;
  float tR = Rn.y * inversesqrt(max(1.0 - Rn.y * Rn.y, 1e-4));
  float sO = 0.01 + 2.0 * soft;
  nearB = (1.0 - smoothstep((hO - hgt) / dO - sO, (hO - hgt) / dO + sO, tR)) * smoothstep(-hgt / dO - sO, -hgt / dO + sO, tR);
  float yh = hgt + tR * dO, xh = azr * dO;
  float wo = step(0.32, fract(yh / 3.4)) * step(0.28, fract(xh / 3.1));
  wo = mix(wo, 0.5, smoothstep(0.006, 0.03, soft));
  vec3 fc = mix(vec3(0.56, 0.52, 0.46), vec3(0.42, 0.45, 0.5), o2) * (0.65 + 0.35 * o1);
  nb = fc * hsLum(uHzAway) * (0.55 + 0.45 * step(0.45, hsHash(vec2(bo, 9.0)))) * (1.0 - uNight) * mix(0.55, 1.0, wo);
  nb += vec3(1.0, 0.76, 0.48) * (1.0 - wo) * step(0.72, hsHash(floor(vec2(xh / 3.1, yh / 3.4)) + bo)) * uWinOn * 0.5;
  nb += vec3(0.008, 0.009, 0.012) * uNight;
#endif
  float az = atan(R.x, R.z) * 34.0;
  float b = floor(az);
  float h1 = hsHash(vec2(b, 7.0)), h2 = hsHash(vec2(b, 11.0));
  float hb = h1 < 0.3 ? 0.004 : 0.01 + 0.08 * h1 * h1 * h1 + 0.015 * h2;
  float sil = 1.0 - smoothstep(hb - soft, hb + soft, R.y);
  vec3 bc = mix(uHzAway * (0.5 + 0.3 * h2), vec3(0.008, 0.009, 0.012), uNight);
  // its lit windows: a speckle where the reflection is sharp, their average where it is not
  vec2 wq = floor(vec2(az * 3.0, R.y * 120.0));
  float wsp = mix(step(0.82, hsHash(wq)), 0.18, smoothstep(0.004, 0.012, soft));
  bc += vec3(1.0, 0.76, 0.48) * wsp * uWinOn * 0.3;
  vec3 c = mix(sky * (1.0 - 0.45 * uNight), bc, sil);
  c = mix(c, mix(uHzAway * 0.16, vec3(0.018, 0.015, 0.012), uNight), smoothstep(0.0, -0.1, R.y));
  return mix(c, nb, nearB);
}
`;
const BLDG_PARS = /* glsl */`
uniform sampler2D uNoise, uConc;
uniform float uWinOn, uTime, uWetW;
uniform vec3 uSunCol;
varying vec4 vHsX;
float hsRough, hsMetal, hsGlass, hsAO, hsBnc;
vec3 hsEmit, hsT, hsNP;
vec2 hsDN;
${WIN_GLSL}// Mean light over a g x g block of windows: one representative window, pulled toward the
// average as the block grows, so far facades become a soft speckle.
vec3 hsWinGroup(vec2 c, float g, float f, float seed, float resi, float litP, vec3 mean) {
  vec2 o = floor(c / g) * g;
  vec2 r = o + floor(vec2(hsHash(o + seed * 7.0), hsHash(o.yx + seed * 3.0)) * g);
  vec4 w = hsWin(r, f, seed, resi, litP);
  return mix(mean, w.rgb * w.a, inversesqrt(g));
}
${ENV_CITY}`;
const BLDG_MAIN = /* glsl */`
{
  float fam = floor(vHsX.x + 0.5), seed = vHsX.y, topH = vHsX.z;
  // a kit building's box (hsx.w + 100) takes the kit's grid: 3 m bays from the kit's
  // corner, 3 m storeys over a 4.5 m ground storey, so the switch at the kit's range is calm
  float kitG = step(99.5, vHsX.w), hxw = vHsX.w - 100.0 * kitG;
  float geoBal = step(9.5, hxw), baseK = floor(hxw - 10.0 * geoBal + 0.5);
  vec3 tint = vColor.rgb;
  vec3 n = normalize(vHsN);
  hsT = normalize(vec3(-n.z, 0.0, n.x) + vec3(1e-4, 0.0, 0.0));
  hsRough = 0.9; hsMetal = 0.0; hsEmit = vec3(0.0); hsDN = vec2(0.0); hsGlass = 0.0;
  hsAO = 1.0; hsBnc = 0.0; hsNP = n;
  float face = floor(vHsUv.x / 128.0);
  vec2 fp = vec2(vHsUv.x - face * 128.0, vHsUv.y);
  vec2 fw = max(fwidth(vHsUv), vec2(1e-4));
  vec3 I = normalize(vHsW - cameraPosition);
  float day = 1.0 - uNight;
  // texture fetches up front (no derivatives inside branches)
  vec3 ctx = texture2D(uConc, fp * 0.25).rgb;
  vec4 nzA = texture2D(uNoise, vec2(vHsUv.x * 0.013 + seed * 3.7, fp.y * 0.021));
  vec4 nzR = texture2D(uNoise, vHsW.xz * 0.05);
#if HS_Q > 0
  vec4 nzS = texture2D(uNoise, vec2(vHsUv.x * 0.09 + seed * 1.3, fp.y * 0.006));   // streaks, stretched down the wall
#else
  vec4 nzS = vec4(0.0);
#endif
  // photo detail (envkit.js): each branch below names its set (arrays kA 1 or 5, layer kL,
  // tile kT metres, weight kWt, hue kCh, mean kM, kSw boards turned to run level, kVis the
  // share of the pixel that is wall); fetched once at the end, near the camera only
  vec2 kfx = dFdx(fp), kfy = dFdy(fp), krx = dFdx(vHsW.xz), kry = dFdy(vHsW.xz);
  float kA = 0.0, kL = 0.0, kWt = 0.0, kCh = 0.3, kSw = 0.0, kVis = 1.0, kRoof = 0.0;
  vec2 kT = vec2(2.0);
  vec3 kM = vec3(0.2);
  vec3 alb = tint;
  float stF = 1.0 - smoothstep(0.5, 6.0, fp.y);                 // street grime
  if (n.y > 0.5) {
    if (fam > 12.5 && fam < 13.5) {
      // helipad: a pale ring and a letter H on a dark deck
      vec2 hp = vHsUv - 0.5;
      float r = length(hp);
      float ring = smoothstep(0.36, 0.38, r) * (1.0 - smoothstep(0.42, 0.44, r));
      float hh = (step(abs(abs(hp.x) - 0.12), 0.035) * step(abs(hp.y), 0.17)) + step(abs(hp.x), 0.12) * step(abs(hp.y), 0.03);
      alb = mix(vec3(0.07, 0.075, 0.08), vec3(0.78, 0.74, 0.6), clamp(ring + hh, 0.0, 1.0));
      hsRough = 0.7;
    } else if (fam > 13.5) {
      alb = tint; hsRough = 0.3; hsMetal = 0.2;
      hsEmit += hsSkyRad(reflect(I, n), 0.3) * 0.05;
    } else if (fam > 8.5 && fam < 9.5) {
      // pavement round a building: 0.9 m concrete slabs, each a shade apart, dark joints,
      // grime; in rain dark and glossy (it was the bitumen of a roof)
      vec2 pq = vHsW.xz / 0.9, pf = max(fwidth(pq), vec2(1e-4));
      float jn = (1.0 - hsBox(fract(pq.x) - 0.5, 0.46, pf.x) * hsBox(fract(pq.y) - 0.5, 0.46, pf.y)) * (1.0 - smoothstep(0.25, 0.6, max(pf.x, pf.y)));
      alb = vec3(0.3, 0.29, 0.27) * (0.88 + 0.24 * hsHash(floor(pq) + 0.5)) * (0.85 + 0.3 * nzR.a) * (1.0 - 0.35 * jn);
      alb *= 1.0 - 0.3 * uWetW;
      hsRough = mix(0.88, 0.25, uWetW * (1.0 - jn * 0.5));
      kA = 1.0; kL = 3.0; kT = vec2(2.0); kWt = 0.8; kM = KM_CAST; kRoof = 1.0;
    } else {
      // roofs: bitumen and gravel, mottled, ponding stains
      alb = tint * 0.4 * (0.7 + 0.6 * nzR.a) * (0.88 + 0.24 * ctx.r);
      hsRough = 0.95;
      kA = 5.0; kL = 4.0; kT = vec2(2.2); kWt = 1.0; kM = KM_BITU; kRoof = 1.0;
      // in rain: soaked dark, water ponding in the low spots of the membrane
      float pond = smoothstep(0.6, 0.66, nzR.g) * smoothstep(0.3, 0.8, uWetW);
      alb *= 1.0 - 0.3 * uWetW - 0.2 * pond;
      hsRough = mix(mix(0.95, 0.45, uWetW), 0.06, pond);
    }
  } else if (n.y < -0.5) {
    alb = tint * 0.55 * (0.85 + 0.15 * ctx.r);                    // soffits
    kA = 1.0; kL = 3.0; kWt = 0.7; kM = KM_CAST;
    hsAO = 0.7; hsBnc = 0.5;
  } else if (fam > 8.5) {
    if (fam > 14.5) {
      // balcony glass: a faint green edge, mostly the reflection and what is behind
      float cosi = clamp(-dot(I, n), 0.0, 1.0);
      float F = 0.06 + 0.94 * pow(1.0 - cosi, 5.0);
      alb = tint * 0.45;
      hsRough = 0.1; hsGlass = 0.3;
      hsEmit += hsEnvCity(reflect(I, n), 0.06, 0.004, fp.y, reflect(I, n)) * (0.08 + 0.7 * F);
    } else if (fam > 13.5) {
      // parked cars: glossy paint picking up the sky
      float cosi = clamp(-dot(I, n), 0.0, 1.0);
      alb = tint; hsRough = 0.3; hsMetal = 0.25;
      hsEmit += hsSkyRad(reflect(I, n), 0.25) * (0.04 + 0.5 * pow(1.0 - cosi, 5.0));
    } else if (fam > 11.5) {
      alb = tint * (0.85 + 0.15 * ctx.r); hsRough = 0.45; hsMetal = 0.55;   // metal trim
    } else if (fam > 10.5) {
      // tower under construction: bare slabs and columns, the floors open and dark
      vec2 q = fp / vec2(3.2, 3.4), lc = fract(q), cell = floor(q);
      vec2 fwc = fw / vec2(3.2, 3.4);
      float slab = 1.0 - hsBox(lc.y - 0.56, 0.42, fwc.y);
      float colm = 1.0 - hsBox(lc.x - 0.5, 0.45, fwc.x);
      float solid = clamp(slab + colm, 0.0, 1.0);
      float net = smoothstep(topH - 7.5, topH - 7.0, fp.y);
      vec3 inside = vec3(0.025, 0.024, 0.022) * (0.6 + 0.8 * hsHash(cell + seed));
      alb = mix(inside, tint * ctx, solid);
      kA = 1.0; kL = 3.0; kWt = 0.9; kM = KM_CAST; kVis = solid;
      alb = mix(alb, vec3(0.62, 0.35, 0.12) * (0.8 + 0.2 * ctx.r), net * 0.75);
      // work lights on a few floors at night
      float wl = step(0.86, hsHash(vec2(cell.y, seed * 9.0))) * (1.0 - solid) * (1.0 - net);
      hsEmit += vec3(0.95, 0.95, 1.0) * wl * uWinOn * 1.4 * hsBox(lc.x - 0.5, 0.18, fwc.x);
      hsDN.y = (hsBox(lc.y - 0.12, 0.02, fwc.y) - hsBox(lc.y - 0.02, 0.02, fwc.y)) * 1.5;
    } else {
      // concrete or stone trim: ledges, cornices, parapets, plant, tanks
      alb = tint * (0.78 + 0.3 * ctx.r) * (0.92 + 0.16 * nzA.r);
      alb *= 1.0 - 0.25 * stF;
      hsRough = 0.85;
      // warm trim is stone, the rest concrete
      if (tint.r > tint.b * 1.15) { kA = 5.0; kL = 1.0; kM = KM_STONE; kWt = 0.9; }
      else { kA = 1.0; kL = 3.0; kM = KM_CAST; kWt = 0.8; }
    }
  } else if (fam > 6.5 && fam < 7.5) {
    // louvred plant housings
    float lv = fract(fp.y * 4.0);
    alb = tint * (0.62 + 0.38 * smoothstep(0.3, 0.7, lv)) * (0.9 + 0.1 * ctx.r);
    hsDN.y = (smoothstep(0.2, 0.5, lv) - 0.5) * (1.0 - smoothstep(0.03, 0.12, fw.y)) * 1.2;
    hsRough = 0.55; hsMetal = 0.3;
    kA = 5.0; kL = 3.0; kT = vec2(3.5); kWt = 0.4; kM = KM_METAL; kCh = 0.0;
  } else if (fam > 3.5 && fam < 4.5) {
    // blank cladding: panel joints, a little panel-to-panel variation
    vec2 pq = fp / vec2(1.6, 1.2);
    vec2 pf = fw / vec2(1.6, 1.2);
    float joint = 1.0 - hsBox(fract(pq.x) - 0.5, 0.47, pf.x) * hsBox(fract(pq.y) - 0.5, 0.45, pf.y);
    float pv = hsHash(floor(pq) + seed);
    alb = tint * ctx * (0.95 + 0.1 * pv) * (1.0 - 0.28 * joint * (1.0 - smoothstep(0.2, 0.5, max(pf.x, pf.y))));
    alb *= (1.0 - 0.3 * stF) * (0.9 + 0.2 * nzA.g);
    hsDN.y = -0.4 * hsBox(fract(pq.y) - 0.04, 0.04, pf.y) * (1.0 - smoothstep(0.2, 0.5, pf.y));
    kA = 1.0; kL = 2.0; kT = vec2(2.71); kWt = 0.6; kM = KM_BAR;
  } else {
    // ---------------------------------------------------------------- windowed facades
    vec2 cs = vec2(3.2, 3.4), wh = vec2(0.34, 0.3);
    float wy = 0.56, D = 0.3, glassy = 0.0, resi = 0.0, litP = 0.22;
    if (fam < 0.5)      { cs = vec2(1.6, 3.6); wh = vec2(0.5, 0.37); wy = 0.62; D = 0.0; glassy = 1.0; litP = 0.28; }
    else if (fam < 1.5) { cs = vec2(3.2, 3.4); wh = vec2(0.33, 0.3);  wy = 0.56; D = 0.34; litP = 0.3; }
    else if (fam < 2.5) { cs = vec2(3.0, 3.1); wh = vec2(0.21, 0.31); wy = 0.55; D = 0.15; resi = 1.0; litP = 0.4; }
    else if (fam < 3.5) { cs = vec2(1.6, 3.6); wh = vec2(0.5, 0.25);  wy = 0.6;  D = 0.06; litP = 0.28; }
    else if (fam < 5.5) { cs = vec2(1.6, 3.8); wh = vec2(0.5, 0.38);  wy = 0.62; D = 0.0; glassy = 1.0; litP = 0.26; }
    else if (fam < 6.5) { cs = vec2(3.2, 3.6); wh = vec2(0.4, 0.23);  wy = 0.6;  D = 0.45; litP = 0.3; }
    else                { cs = vec2(3.0, 3.0); wh = vec2(0.3, 0.32);  wy = 0.53; D = 0.16; resi = 1.0; litP = 0.42; }
    if (kitG > 0.5) cs = vec2(glassy > 0.5 ? 1.5 : 3.0, 3.0);
    vec2 q = (fp + kitG * vec2(${KIT_INSET.toFixed(2)}, -1.5)) / cs, cell = floor(q), lc = fract(q);
    vec2 fwc = max(fw / cs, vec2(1e-4));
    float pix = max(fwc.x, fwc.y);                    // windows per pixel
    float lodN = 1.0 - smoothstep(0.07, 0.28, pix);   // fine detail: reveals, frames, interiors
    float lodW = 1.0 - smoothstep(0.22, 0.6, pix);    // window shapes resolved at all
    float upper = step(0.0, cell.y);
    // in some blocks one bay of each face is the stair: a tall narrow light on every floor
    // (lit every evening, dim and cool), so the grid of windows is broken once a face
    float stairB = (1.0 - glassy) * step(hsHash(vec2(seed, face + 5.0)), 0.6) * step(abs(cell.x - (1.0 + floor(hsHash(vec2(face, seed)) * 4.0))), 0.1);
    if (stairB * upper * (1.0 - kitG) > 0.5) { wh = vec2(0.28 / cs.x, min(wh.y * 1.3, 0.42)); D = 0.12; }
    // flats with balconies: every other pair of bays, french doors down to the floor
    float bal = 0.0;
    if (fam > 7.5) {
      float bb = step(1.0, cell.y) * step(mod(cell.x + floor(seed * 2.0), 2.0), 0.5);
      if (bb > 0.5) { wh = vec2(0.33, 0.42); wy = 0.47; }
      bal = bb * (1.0 - geoBal);
    }
    float ndi = max(-dot(I, n), 0.08);
    vec2 par = vec2(dot(I, hsT), I.y) / ndi * (D / cs) * lodN;
    float open = hsBox(lc.x - 0.5, wh.x, fwc.x) * hsBox(lc.y - wy, wh.y, fwc.y);
    vec2 lg = lc + par;                                // where the view ray meets the glass
    float gl = hsBox(lg.x - 0.5, wh.x, fwc.x) * hsBox(lg.y - wy, wh.y, fwc.y) * open;
    float reveal = (open - gl) * lodN;
    // curtain walls: the whole bay is glass; a fritted spandrel at each slab, raised mullions
    float spandrel = 0.0, mull = 0.0;
    if (glassy > 0.5) {
      float mw = (fam > 4.5 ? 0.13 : 0.05) / cs.x;
      mull = 1.0 - hsBox(lc.x - 0.5, 0.5 - mw, fwc.x);
      float tr = 1.0 - hsBox(lc.y - 0.5, 0.5 - 0.035, fwc.y);
      mull = max(mull, tr);
      spandrel = (1.0 - hsBox(lc.y - wy, wh.y, fwc.y)) * (1.0 - mull);
      open = 1.0 - mull;
      gl = open - spandrel;
      reveal = 0.0;
      // mullion edges catch the light
      hsDN.x = (hsBox(lc.x - mw * 1.5, mw * 0.5, fwc.x) - hsBox(lc.x - 1.0 + mw * 1.5, mw * 0.5, fwc.x)) * 1.2 * lodN;
    }
    // ---- the wall between the windows
    vec3 wall = tint * (0.86 + 0.14 * ctx.r);
    float pv = hsHash(floor(fp / vec2(cs.x * 2.0, cs.y)) + seed * 3.1);   // panel to panel
    wall *= 0.95 + 0.1 * pv * lodW;
    wall *= 0.965 + 0.07 * hsHash(vec2(cell.y + face * 3.0, seed * 3.3)) * lodW;   // floor to floor
    wall *= 0.975 + 0.05 * hsHash(vec2(cell.x + face * 5.0, seed * 7.1)) * lodW;    // bay to bay
    // a long facade is never one even tone: a slow drift over tens of metres, as weather and
    // repairs leave it (the noise's fourth channel, unused by the rest)
    wall *= 0.93 + 0.14 * nzA.a;
    if (glassy > 0.5) {
      wall = tint * 0.32 + 0.02;                       // anodised mullions
      hsMetal = 0.6; hsRough = 0.4;
    } else if (fam > 1.5 && fam < 2.5) {
      // brick in stretcher bond; stone lintels and sills; a rusticated base
      vec3 bc = hsHash(vec2(seed, 3.0)) < 0.45 ? vec3(0.42, 0.17, 0.1) : hsHash(vec2(seed, 4.0)) < 0.6 ? vec3(0.55, 0.42, 0.3) : vec3(0.3, 0.16, 0.11);
      vec2 bq = fp / vec2(0.3, 0.1);
      bq.x += 0.5 * mod(floor(bq.y), 2.0);
      vec2 fb = max(fw / vec2(0.3, 0.1), vec2(1e-4));
      float mortar = 1.0 - hsBox(fract(bq.x) - 0.5, 0.45, fb.x) * hsBox(fract(bq.y) - 0.5, 0.36, fb.y);
      float blod = 1.0 - smoothstep(0.08, 0.22, max(fb.x, fb.y));
      vec3 bk = bc * (0.76 + 0.48 * hsHash(floor(bq) + seed));
      vec3 bnear = mix(bk, vec3(0.5, 0.48, 0.45), mortar);
#if HS_Q > 0
      // close up: scanned brick (red or weathered dark) laid on the same 0.3 x 0.1 m grid,
      // tinted with this building's brick colour; mortar from the scan's low spots. Each
      // 2 m row of tiles slides along by whole bricks, so the tile does not stack up.
      if (uKit > 0.5 && blod > 0.01) {
        float dk = step(0.55, hsHash(vec2(seed, 5.0)));
        vec2 bt = dk > 0.5 ? vec2(2.1, 2.0) : vec2(1.8, 2.0);
        vec2 bu = fp + vec2(floor(hsHash(vec2(floor(fp.y * 0.5), seed * 7.0)) * 7.0) * 0.3, 0.0);
        vec3 c_, o_; vec2 n_;
        hsKitS(dk > 0.5 ? 5.0 : 1.0, vec3(bu / bt, dk > 0.5 ? 0.0 : 4.0), kfx / bt, kfy / bt, c_, o_, n_);
        float dl = hsLum(c_) / hsLum(dk > 0.5 ? KM_DBRICK : KM_BRICK);
        float mo = 1.0 - smoothstep(0.18, 0.42, o_.b);
        bnear = mix(bc * (0.35 + 0.65 * dl) * (0.88 + 0.24 * hsHash(floor(bq) + seed)), vec3(0.47, 0.45, 0.42) * (0.6 + 0.4 * dl), mo);
        hsDN += n_ * 0.9 * blod * lodN;
        hsRough = mix(hsRough, o_.g, blod * (1.0 - uWetW));
      }
#endif
      wall = mix(bc * 0.97 + 0.025, bnear, blod) * (0.85 + 0.15 * ctx.r);
      float lin = hsBox(lc.x - 0.5, wh.x + 0.05, fwc.x) * (hsBox(lc.y - (wy + wh.y + 0.045), 0.045, fwc.y) + hsBox(lc.y - (wy - wh.y - 0.02), 0.02, fwc.y));
      wall = mix(wall, vec3(0.66, 0.63, 0.57) * ctx, lin * upper);
      hsDN.y += hsBox(lc.y - (wy - wh.y - 0.03), 0.012, fwc.y) * hsBox(lc.x - 0.5, wh.x + 0.05, fwc.x) * 1.5 * lodN;
    } else if (fam > 2.5 && fam < 3.5) {
      // metal spandrel panels with a horizontal joint
      float j = hsBox(lc.y - (wy - wh.y) * 0.5, 0.008, fwc.y);
      wall = tint * (0.88 + 0.12 * ctx.r) * (1.0 - 0.35 * j);
      hsMetal = 0.28; hsRough = 0.5;
      kA = 5.0; kL = 3.0; kT = vec2(3.5); kWt = 0.35; kM = KM_METAL; kCh = 0.0;
      hsDN.y -= j * 0.8 * lodN;
      // each panel a little out of flat, so the sky in them is a patchwork that moves
      hsDN += (vec2(hsHash(cell + seed * 1.7), hsHash(cell.yx + seed * 2.9)) - 0.5) * 0.22 * lodW;
    } else if (fam > 5.5 && fam < 6.5) {
      // board-marked concrete; a heavy slab edge at every floor
      float board = 0.92 + 0.08 * step(0.5, fract(fp.y / 0.15 + 0.3 * hsHash(vec2(floor(fp.x / 2.4), seed))));
      wall = tint * (0.78 + 0.3 * ctx.r) * mix(1.0, board, lodN);
      kA = 5.0; kL = 2.0; kT = vec2(2.1); kWt = 0.9; kM = KM_BOARD; kSw = 1.0;
      float sl = hsBox(lc.y - 0.07, 0.07, fwc.y);
      wall *= 1.0 + 0.1 * sl;
      hsDN.y += (hsBox(lc.y - 0.135, 0.008, fwc.y) - hsBox(lc.y - 0.005, 0.008, fwc.y)) * 2.0 * lodN;
    } else if (fam > 7.5) {
      wall = tint * (0.9 + 0.1 * ctx.r);
      wall *= 0.97 + 0.06 * nzA.b;
      kA = 1.0; kL = 3.0; kWt = 0.4; kM = KM_CAST;
    } else {
      // precast frames: the opening splays out, a pilaster every second bay, panel joints
      float splay = hsBox(lc.x - 0.5, wh.x + 0.04, fwc.x) * hsBox(lc.y - wy, wh.y + 0.04, fwc.y) * (1.0 - open);
      wall *= 1.0 - 0.1 * splay;
      float pil = hsBox(mod(fp.x, cs.x * 2.0) - 0.25, 0.25, fw.x);
      hsDN.x += (hsBox(mod(fp.x, cs.x * 2.0) - 0.02, 0.02, fw.x) - hsBox(mod(fp.x, cs.x * 2.0) - 0.48, 0.02, fw.x)) * 1.2 * lodN;
      wall *= 1.0 + 0.05 * pil;
      float jt = hsBox(lc.y - 0.01, 0.006, fwc.y) + hsBox(mod(fp.x, cs.x * 2.0) - 0.505, 0.006, fw.x);
      wall *= 1.0 - 0.25 * clamp(jt, 0.0, 1.0) * lodN;
      if (glassy < 0.5) { kA = 1.0; kL = 2.0; kT = vec2(2.71); kWt = 0.6; kM = KM_BAR; }
    }
    // weathering: dirt washed down from each sill, grime at street level and under ledges,
    // the top floors bleached a little
    if (glassy < 0.5) {
      float below = (wy - wh.y) - lc.y;
      float st = step(0.0, below) * hsBox(lc.x - 0.5, wh.x * 0.9, fwc.x) * exp(-below * cs.y * 0.9) * (0.4 + 0.8 * nzA.g);
      float ul = smoothstep(0.82, 1.0, lc.y) * (1.0 - open);
      wall *= (1.0 - 0.22 * st * upper) * (1.0 - 0.1 * ul);
      wall *= (1.0 - 0.32 * stF) * (0.9 + 0.2 * nzA.r) * (1.0 + 0.07 * smoothstep(topH - 14.0, topH, fp.y));
      // rain off the coping: dark streaks down from the roof line, long in places
      float cop = (1.0 - smoothstep(0.0, 4.0 + 12.0 * nzS.r, topH - fp.y)) * smoothstep(0.42, 0.72, nzS.b);
      wall *= 1.0 - 0.2 * cop;
      hsAO *= 1.0 - 0.16 * ul;
      // air conditioners under some windows of flats and older blocks, a shadow under each
#if HS_Q > 0
      if (kitG < 0.5) {
        float hac = hsHash(cell * 2.13 + seed * 3.9 + face * 1.3);
        float acOn = step(hac, (fam > 1.5 && fam < 2.5) || resi > 0.5 ? 0.09 : 0.035) * upper * lodW * (1.0 - stairB);
        vec2 ah = vec2(0.36, 0.24) / cs;
        vec2 ac0 = vec2(0.5 + (fract(hac * 37.0) < 0.5 ? -1.0 : 1.0) * max(wh.x - ah.x, 0.0), wy - wh.y - ah.y - 0.06 / cs.y);
        float acx = hsBox(lc.x - ac0.x, ah.x, fwc.x);
        float acb = acOn * acx * hsBox(lc.y - ac0.y, ah.y, fwc.y);
        float acsh = acOn * acx * hsBox(lc.y - (ac0.y - ah.y - 0.07 / cs.y), 0.07 / cs.y, fwc.y);
        float grille = mix(1.0, 0.72 + 0.28 * step(0.5, fract((lc.x - ac0.x) * cs.x * 9.0)), lodN);
        wall = mix(wall * (1.0 - 0.35 * acsh), vec3(0.6, 0.6, 0.58) * grille, acb);
        hsDN.y += acb * 0.5 * lodN;
      }
#endif
    }
    // the side walls of the recess, lit by whatever light reaches them
    if (reveal > 0.001) {
      float dx = (abs(lg.x - 0.5) - wh.x) * cs.x, dy = (abs(lg.y - wy) - wh.y) * cs.y;
      vec2 rn = dx > dy ? vec2(-sign(lg.x - 0.5), 0.0) : vec2(0.0, -sign(lg.y - wy));
      hsDN += rn * reveal * 3.0;
    }
    hsAO *= 1.0 - 0.5 * reveal;
    // ---- glass: sky and city, pane by pane a little out of true
    vec2 pane = cell + face * 17.0;
    float h1 = hsHash(pane + seed * 13.1), h2 = hsHash(pane.yx + seed * 7.7), h3 = hsHash(pane * 0.37 + seed);
    vec3 up = vec3(0.0, 1.0, 0.0);
    vec2 pl = lg - vec2(0.5, wy);
    float bow = 0.012 + 0.02 * glassy;
    // a top-hung light opened out here and there (flats and older blocks): it mirrors the street
#if HS_Q > 0
    float sash = (1.0 - glassy) * (1.0 - stairB) * step(hsHash(cell * 1.71 + seed * 5.3 + face * 0.37), 0.07) * step(wy, lg.y) * lodW;
#else
    float sash = 0.0;
#endif
    // (curtain walls hold their panes much truer than old sashes do: the facades opposite
    // are mirrored as one picture across a tower, not a mosaic of grey and blue panes)
    float tilt = mix(1.0, 0.22, glassy);
    vec3 np = normalize(n + (hsT * ((h1 - 0.5) * 0.05 * tilt + pl.x * bow) + up * ((h2 - 0.5) * 0.03 * tilt + pl.y * bow * 0.6)) * lodW - up * 0.4 * sash);
    // the sun's glint keeps each pane's full wobble, so it still runs across a curtain wall a
    // few panes at a time as the car moves
    hsNP = glassy > 0.5 ? normalize(n + (hsT * ((h1 - 0.5) * 0.05 + pl.x * bow) + up * ((h2 - 0.5) * 0.03 + pl.y * bow * 0.6)) * lodW) : np;
    vec3 R = reflect(I, np);
    vec3 env = hsEnvCity(R, 0.04 + 0.04 * h3, 0.002 + 0.03 * pix / ndi, fp.y, reflect(I, normalize(mix(n, np, 0.2 + 0.4 * (1.0 - glassy)))));
    float cosi = clamp(dot(-I, np), 0.0, 1.0);
    float F = 0.04 + 0.96 * pow(1.0 - cosi, 5.0);
    float coat = mix(0.08, 0.3 + 0.3 * hsHash(vec2(seed, 9.0)), glassy) * (0.8 + 0.4 * h3);
    float Fr = mix(F, 1.0, coat);
    float gsel = hsHash(vec2(seed, 2.0));
    vec3 gtint = glassy > 0.5 ? (gsel < 0.3 ? vec3(0.6, 0.8, 0.9) : gsel < 0.5 ? vec3(0.68, 0.84, 0.78) : gsel < 0.82 ? vec3(0.88, 0.9, 0.92) : vec3(0.9, 0.76, 0.58)) : vec3(0.86, 0.9, 0.92);
    gtint *= 0.94 + 0.12 * h1 * lodW;
    // ---- the room behind. Only where single windows can be told apart: further off the
    // facade shows the block averages below and all of this is skipped.
    vec3 lightC = vec3(0.0), inside = vec3(0.0);
    if (lodW > 0.001) {
    float curt = 0.0, cstrip = 0.0;
    vec3 curtC = vec3(0.0);
    // (by day no room is lit: the whole choice is skipped on a uniform)
    vec4 wl = vec4(0.0);
    if (uWinOn > 0.0) {
      wl = hsWin(cell, face, seed, resi, litP);
      if (stairB > 0.5) wl = vec4(vec3(0.75, 0.85, 1.0) * 0.6, 1.0);          // stairwell: every floor, dim and cool
      // TV glow in some flats
      float tv = resi * step(0.93, hsHash(cell * 0.53 + seed)) * wl.a;
      if (tv > 0.5) wl.rgb = vec3(0.45, 0.6, 1.0) * (0.5 + 0.7 * hsHash(vec2(floor(uTime * 7.0), cell.x + cell.y * 9.0)));
    }
    float lit = wl.a * uWinOn;
    vec3 rc = vec3(0.7);
    float rx = 1.0;
#if HS_Q > 1
    if (lodN > 0.01) {
      // interior mapping: a room box behind each window, its ceiling light, a desk line
      vec3 rd = vec3(dot(I, hsT), I.y, -dot(I, n));
      rd.x = abs(rd.x) < 1e-4 ? 1e-4 : rd.x; rd.y = abs(rd.y) < 1e-4 ? 1e-4 : rd.y;
      float Dr = cs.y * (1.2 + 1.2 * h2);
      vec3 ro = vec3(fract(lg) * cs, 0.0);
      vec3 tt = (vec3(rd.x > 0.0 ? cs.x : 0.0, rd.y > 0.0 ? cs.y : 0.0, Dr) - ro) / rd;
      float t = min(min(tt.x, tt.y), tt.z);
      vec3 hp = ro + rd * t;
      vec3 wc = mix(vec3(0.8, 0.76, 0.7), vec3(0.62, 0.66, 0.7), h3);
      if (t == tt.z) rc = wc * (hp.y < 0.8 ? 0.35 + 0.25 * step(0.5, fract(hp.x * 0.7 + h1)) : 1.0);
      else if (t == tt.y) rc = rd.y > 0.0 ? vec3(0.95) * (0.7 + 2.2 * exp(-(hsSq(hp.x - cs.x * 0.5) + hsSq(hp.z - Dr * 0.45)) * 0.8)) : vec3(0.3, 0.26, 0.22);
      else rc = wc * 0.72;
      rx = 0.55 + 0.45 * (1.0 - hp.z / Dr);
      rc = mix(vec3(0.7), rc * rx, lodN);
    }
#endif
    {
      // windows too small for a room: brighter under the ceiling, furniture dark below
      // (and at chase distance: the room's lamp off to one side, a dark furniture line,
      // an office's strip light under the window head, so no two lit squares match)
      float wv = clamp((lg.y - (wy - wh.y)) / (2.0 * wh.y), 0.0, 1.0);
      float wu = (lg.x - 0.5) / max(wh.x, 0.01);
      float hot = exp(-hsSq(wu - (h1 - 0.5) * 1.3) * 2.2);
      vec3 rm = vec3(0.25 + 0.75 * smoothstep(0.2, 1.0, wv)) * (0.5 + 0.8 * hot);
      // depth: seen at an angle, the room's side wall fills the far side of the opening,
      // its lamp-lit ceiling the top when looking up, its floor the bottom looking down
      {
        float ax = dot(I, hsT) / ndi, ay = I.y / ndi, u01 = wu * 0.5 + 0.5;
        float sw = clamp(abs(ax) * 0.5, 0.0, 0.45), cw = clamp(ay * 0.55, -0.4, 0.45);
        float side = ax > 0.0 ? smoothstep(1.0 - sw - 0.04, 1.0 - sw + 0.04, u01) : 1.0 - smoothstep(sw - 0.04, sw + 0.04, u01);
        float cei = smoothstep(1.0 - cw - 0.04, 1.0 - cw + 0.04, wv) * step(0.0, cw);
        float flo = (1.0 - smoothstep(-cw - 0.04, -cw + 0.04, wv)) * step(cw, 0.0);
        rm *= mix(1.0, 0.55 + 0.35 * hot, side * lodW);
        rm = mix(rm, vec3(1.25 + 0.6 * hot), cei * lodW * (1.0 - side));
        rm *= 1.0 - 0.55 * flo * lodW;
      }
      float furn = (1.0 - smoothstep(0.24 + 0.14 * h2, 0.3 + 0.14 * h2, wv)) * step(0.3, fract(wu * (0.8 + h3) + h2));
      rm *= 1.0 - 0.65 * furn * lodW;
      cstrip = (1.0 - resi) * hsBox(wv - 0.9, 0.05, fwc.y / max(2.0 * wh.y, 0.01)) * lodW;
      rm += 1.1 * cstrip;
      // curtains drawn to the sides in flats, each household's own colour
#if HS_Q > 0
      float hcu = hsHash(cell * 0.91 + seed * 2.7 + face);
      curt = resi * (1.0 - stairB) * step(0.35, hcu) * step(1.0 - (0.2 + 0.3 * fract(hcu * 5.3)), abs(wu)) * lodW;
      float hc2 = fract(hcu * 13.7);
      curtC = hc2 < 0.35 ? vec3(0.78, 0.72, 0.6) : hc2 < 0.6 ? vec3(0.84, 0.83, 0.8) : hc2 < 0.72 ? vec3(0.45, 0.46, 0.5) : hc2 < 0.82 ? vec3(0.5, 0.2, 0.15) : hc2 < 0.92 ? vec3(0.24, 0.3, 0.45) : vec3(0.42, 0.46, 0.34);
#endif
#if HS_Q > 1
      // the room box too: its lamp throws a pool to one side, the furniture cuts across
      rc = mix(rm, rc * (0.6 + 0.65 * hot) * (1.0 - 0.45 * furn), lodN);
#else
      rc = rm;
#endif
    }
    // blinds and curtains, drawn down from the head of the window
    float wy0 = clamp((lg.y - (wy - wh.y)) / (2.0 * wh.y), 0.0, 1.0);
    // (behind a curtain wall the blinds go by office, three panes at a time, not pane by pane)
    float bh = hsHash(vec2(glassy > 0.5 ? floor(cell.x / 3.0) : cell.x, cell.y) + seed * 4.4 + face);
    float bfrac = step(0.45, bh) * (0.15 + 0.8 * fract(bh * 7.13));
    float isBlind = step(1.0 - bfrac, wy0) * lodW;
    float slat = mix(0.85, 0.7 + 0.3 * step(0.4, fract(lg.y * cs.y * 12.0)), lodN);
    vec3 blindC = resi > 0.5 ? mix(vec3(0.75, 0.6, 0.45), vec3(0.85, 0.82, 0.76), step(0.5, fract(bh * 3.1))) : vec3(0.82, 0.82, 0.8) * slat;
    lightC = wl.rgb * lit;
    inside = mix(mix(rc * lightC, curtC * lightC * 0.55, curt), blindC * lightC * 0.75, isBlind);
    // by day: the rooms dim behind the glass in the window's own light (neutral, not the blue
    // of the sky), ceiling lights on along the working floors of offices, blinds and curtains
    // pale, and bright where the sun falls on them
    if (day > 0.0) {
      float sunIn = max(dot(n, uSunDirW), 0.0) * smoothstep(0.0, 0.15, uSunDirW.y);
      vec3 dayL = vec3(hsLum(uHzAway + uSkyZen) * 0.5) * vec3(1.03, 1.0, 0.95);
      vec3 shd = dayL + uSunCol * sunIn * 0.5;
      float offOn = step(0.3, hsHash(vec2(cell.y + face * 7.0, seed * 5.0)));
      vec3 dIn = rc * (0.05 + 0.05 * (1.0 - resi)) * dayL + offOn * cstrip * vec3(0.8, 0.86, 0.95) * 0.35;
      dIn = mix(dIn, curtC * shd * 0.45, curt);
      // (coated curtain-wall glass lets through about half what clear glass does)
      inside += mix(dIn, blindC * shd * 0.5, isBlind) * day * mix(1.0, 0.5, glassy);
    }
    }
    // far away: blocks of windows averaged (two block sizes blended), no aliasing
    vec3 meanE = (resi > 0.5 ? vec3(1.0, 0.72, 0.45) * litP * 1.05 : vec3(1.0, 0.86, 0.68) * litP * 1.25) * 1.15;
    if (lodW < 0.999) {
      float k = log2(max(1.0, pix * 2.0));
      float g0 = exp2(floor(k));
      vec3 farE = meanE * 0.06 * day * (uHzAway + uSkyZen) * 0.5;
      if (uWinOn > 0.0) farE += mix(hsWinGroup(cell, g0, face, seed, resi, litP, meanE), hsWinGroup(cell, g0 * 2.0, face, seed, resi, litP, meanE), fract(k)) * uWinOn;
      inside = mix(farE, inside, lodW);
    }
    // window frames: thin, dark or white
    float fr = gl * (1.0 - hsBox(lg.x - 0.5, wh.x - 0.05 / cs.x, fwc.x) * hsBox(lg.y - wy, wh.y - 0.05 / cs.y, fwc.y)) * lodN * (1.0 - glassy);
    float mun = (fam > 1.5 && fam < 2.5) ? gl * max(hsBox(lg.x - 0.5, 0.012, fwc.x), hsBox(lg.y - wy - 0.08, 0.012, fwc.y)) * lodN : 0.0;
    fr = max(fr, mun);
    float frA = step(hsHash(vec2(seed, 21.0)), 0.5);
    // some windows of flats and older blocks replaced over the years: the other colour
    frA = abs(frA - step(hsHash(cell * 0.77 + seed * 6.1 + face), (fam > 1.5 && fam < 2.5) || resi > 0.5 ? 0.16 : 0.0));
    vec3 frC = frA > 0.5 ? vec3(0.06) : vec3(0.7, 0.7, 0.68);
    float vision = gl * (1.0 - fr);
    float refl = vision + spandrel;
    // street level: shops, a lobby or loading bays
    // a tower with nothing at its foot stands on a lobby: a glazed double-height base
    if (baseK < 0.5 && kitG < 0.5 && topH > 30.0 && glassy < 0.5) baseK = 2.0;
    float baseH = kitG > 0.5 ? 4.5 : baseK > 1.5 && baseK < 2.5 ? 7.0 : 4.4;
    if (baseK > 0.5 && fp.y < baseH) {
      vec2 sq = fp / vec2(baseK > 2.5 ? 4.6 : baseK > 1.5 ? 1.5 : 4.0, 1.0);
      float sid = floor(sq.x), sl = fract(sq.x);
      float sx = fw.x / (baseK > 2.5 ? 4.6 : baseK > 1.5 ? 1.5 : 4.0);
      vec3 sc = hsHash(vec2(sid, seed + 1.0)) < 0.6 ? vec3(1.0, 0.8, 0.55) : vec3(0.9, 0.95, 1.0);
      if (baseK > 2.5) {
        // loading bays: ribbed roller doors between piers, a lamp over each
        float door = hsBox(sl - 0.5, 0.36, sx) * hsBox(fp.y - 1.9, 1.9, fw.y);
        float rib = 0.85 + 0.15 * smoothstep(0.3, 0.7, fract(fp.y * 8.0)) * lodN;
        vec3 dc = mix(vec3(0.5, 0.52, 0.53), vec3(0.34, 0.4, 0.5), step(0.5, hsHash(vec2(seed, 31.0))));
        wall = mix(wall * 0.8, dc * rib, door);
        hsDN.y += door * (smoothstep(0.3, 0.7, fract(fp.y * 8.0)) - 0.5) * 0.6 * lodN;
        refl = 0.0; vision = 0.0; inside = vec3(0.0);
        hsEmit += vec3(1.0, 0.75, 0.42) * uWinOn * 3.0 * hsBox(sl - 0.5, 0.06, sx) * hsBox(fp.y - 4.05, 0.08, fw.y);
      } else {
        float g2 = hsBox(sl - 0.5, baseK > 1.5 ? 0.47 : 0.44, sx) * hsBox(fp.y - (baseK > 1.5 ? 3.3 : 1.85), baseK > 1.5 ? 3.2 : 1.55, fw.y);
        float fascia = baseK > 1.5 ? 0.0 : hsBox(fp.y - 3.95, 0.35, fw.y);
        float on = baseK > 1.5 ? 1.0 : step(0.2, hsHash(vec2(sid, seed)));
        float lob = baseK > 1.5 ? 1.0 : 0.0;
        // inside: bright, with rows of downlights in a lobby
        float dl = lob * hsBox(fract(fp.x / 3.0) - 0.5, 0.08, fw.x / 3.0) * hsBox(fp.y - 6.4, 0.06, fw.y) * 1.5;
        // at night shops and lobbies outshine the floors above (world pass 11: a little less, a
        // lobby most: seen down a cross street from the deck, a lobby's 7 m of glass came out
        // white with bloom streaks either side and read as a pair of headlamps in the air)
        inside = (sc * on * (0.5 + 0.8 * uWinOn) * (0.45 + 0.55 * smoothstep(0.2, 2.6, fp.y)) * (0.3 + 0.7 * uNight) + 0.03 * day + dl * uWinOn) * (1.0 + lob * 0.1);
        vec3 fc = vec3(hsHash(vec2(sid, 4.0)), hsHash(vec2(sid, 5.0)), hsHash(vec2(sid, 6.0)));
        wall = mix(wall * (0.75 - 0.2 * lob) , fc * fc * 0.8 + 0.05, fascia);
        hsEmit += fc * fascia * uWinOn * 0.9;
        vision = g2; refl = g2;
        gtint = vec3(0.86, 0.9, 0.9);
      }
    }
    // balconies drawn on the wall where there are none in the geometry: slab edge, glass rail
    if (bal > 0.5) {
      float bw = hsBox(lc.x - 0.5, 0.47, fwc.x);
      float rail = hsBox(lc.y - 0.2, 0.17, fwc.y) * bw;
      float rtop = hsBox(lc.y - 0.37, 0.014, fwc.y) * bw;
      float sl = hsBox(lc.y - 0.025, 0.025, fwc.y) * hsBox(lc.x - 0.5, 0.49, fwc.x);
      vision *= 1.0 - 0.45 * rail;
      wall = mix(wall, vec3(0.07, 0.08, 0.08), rail * (1.0 - gl) * 0.7);
      refl = max(refl, rail * 0.6);
      wall = mix(wall, tint * 1.08, sl); refl *= 1.0 - sl;
      wall = mix(wall, vec3(0.22), rtop); refl *= 1.0 - rtop;
      hsDN.y += sl * 1.2 * lodN;
    }
    // the top of a tall block: on many towers a plant floor behind louvres (and on the tallest
    // a second at mid height), so a tower has a top and is not glass to its roof line; a dark
    // stone plinth at the foot
    float plantF = (1.0 - kitG) * step(48.0, topH) * step(hsHash(vec2(seed, 61.0)), 0.55) * clamp(step(topH - cs.y, fp.y) + step(130.0, topH) * step(abs(cell.y - floor(topH / cs.y * 0.5)), 0.1), 0.0, 1.0);
    if (plantF > 0.5) {
      float lv = fract(fp.y * 3.0), lvF = 1.0 - smoothstep(0.15, 0.5, fw.y * 3.0);
      wall = (glassy > 0.5 ? tint * 0.3 + 0.03 : tint * 0.72) * mix(0.8, 0.62 + 0.38 * smoothstep(0.3, 0.7, lv), lvF);
      hsDN = vec2(0.0, (smoothstep(0.2, 0.5, lv) - 0.5) * lvF * 1.2);
      refl = 0.0; vision = 0.0; fr = 0.0; reveal = 0.0;
      hsMetal = 0.3; hsRough = 0.5;
    }
    // a cornice or coping band at the roof line of masonry and precast blocks, lighter, with
    // its shadow on the wall under it, so the block has a top and not just an edge
    if (glassy < 0.5 && plantF < 0.5 && topH > 9.0) {
      float cor = hsBox(fp.y - (topH - 0.28), 0.28, fw.y);
      float csh = hsBox(fp.y - (topH - 0.72), 0.16, fw.y);
      wall = mix(wall * (1.0 - 0.3 * csh), (fam > 1.5 && fam < 2.5 ? vec3(0.62, 0.59, 0.53) : tint * 1.12) * (0.88 + 0.2 * ctx.r), cor);
      refl *= 1.0 - cor; vision *= 1.0 - cor; fr *= 1.0 - cor;
      hsDN.y += cor * 0.6 * lodN;
      hsAO *= 1.0 - 0.35 * csh;
    }
    float plinth = hsBox(fp.y - 0.25, 0.3, fw.y) * (1.0 - plantF);
    wall = mix(wall, fam > 1.5 && fam < 2.5 ? wall * 0.6 : vec3(0.1, 0.1, 0.11) * (0.8 + 0.4 * ctx.r), plinth);
    refl *= 1.0 - plinth; vision *= 1.0 - plinth;
    alb = mix(wall, gtint * 0.04, refl);
    alb = mix(alb, frC, fr);
    alb = mix(alb, wall * 0.8, reveal);
    kVis = clamp(1.0 - refl - fr, 0.0, 1.0);
    hsRough = mix(hsRough, 0.05, refl);
    hsMetal = mix(hsMetal, 0.0, refl);
    hsGlass = refl * Fr;
    // spandrel glass: a dark shadow box behind it, no room
    hsEmit += env * gtint * Fr * refl + inside * mix(gtint, vec3(1.0), 0.7) * (1.0 - Fr) * vision;
    // a lit room lights the sides of its own recess too
    hsEmit += lightC * reveal * 0.32 * lodW;
    // a few towers have their crowns floodlit
    float crown = step(hsHash(vec2(seed, 41.0)), 0.4) * step(55.0, topH) * smoothstep(topH - 10.0, topH - 0.5, fp.y) * step(fam, 6.5);
    vec3 cc = hsHash(vec2(seed, 43.0)) < 0.5 ? vec3(0.9, 0.95, 1.0) : hsHash(vec2(seed, 44.0)) < 0.5 ? vec3(1.0, 0.75, 0.4) : vec3(0.45, 0.8, 1.0);
    hsEmit += cc * crown * uWinOn * (0.25 + 0.6 * (1.0 - refl)) * (0.6 + 0.4 * smoothstep(topH - 10.0, topH, fp.y));
  }
  // the sky a wall can see: less toward the street, least at its foot (walls whose v runs from
  // the street: the masses and their cladding), and the street's bounce low down
  if (abs(n.y) < 0.5 && fam < 8.5 && (fam < 6.5 || fam > 7.5)) {
    hsAO *= mix(0.72, 1.0, smoothstep(1.0, 20.0, fp.y)) * mix(0.7, 1.0, smoothstep(0.0, 1.2, fp.y));
    hsBnc = 0.25 * (1.0 - smoothstep(0.0, 24.0, fp.y));
  }
#if HS_Q > 0
  // the photo detail named above: walls by face metres, roofs by world position. Only where
  // a pixel is under about 12 cm (further off its mips are flat anyway).
  if (uKit > 0.5 && kA > 0.5 && kVis > 0.01) {
    vec2 kp = kRoof > 0.5 ? vHsW.xz : (kSw > 0.5 ? fp.yx : fp);
    vec2 kx = kRoof > 0.5 ? krx : (kSw > 0.5 ? kfx.yx : kfx), ky = kRoof > 0.5 ? kry : (kSw > 0.5 ? kfy.yx : kfy);
    float kLod = 1.0 - smoothstep(0.05, 0.12, max(length(kx), length(ky)));
    if (kLod > 0.01) {
      vec3 c_, o_; vec2 n_;
      hsKitS(kA, vec3(kp / kT, kL), kx / kT, ky / kT, c_, o_, n_);
      alb *= mix(vec3(1.0), hsKitDet(c_, kM, kWt, kCh) * (0.8 + 0.2 * o_.r), kVis * kLod);
      if (kRoof < 0.5) hsDN += (kSw > 0.5 ? n_.yx : n_) * 0.8 * kVis * kLod;
      hsRough = mix(hsRough, mix(hsRough, o_.g, 0.6), kVis * kLod * (1.0 - uWetW));   // rain gloss stays
    }
  }
#endif
  // at night the lower floors catch the street's sodium light and the upper ones the
  // city's sky glow, so unlit walls fade up from the street instead of reading as voids
  hsEmit += alb * uWinOn * (vec3(0.08, 0.055, 0.032) * exp(-max(vHsUv.y, 0.0) * (1.0 / 16.0)) + vec3(0.016, 0.017, 0.024));
  // rain-soaked walls: masonry and render darken (glass and metal hardly change)
  if (n.y < 0.5) alb *= 1.0 - 0.22 * uWetW * (1.0 - hsGlass) * (1.0 - hsMetal);
  diffuseColor.rgb = alb;
}
`;
// Reflected sun on glass: narrow across the facade, long up and down (the panes bow). Each
// pane's own tilt (hsNP), so as the car moves the glint runs across a curtain wall a few
// panes at a time instead of lighting the whole face at once.
const BLDG_LIGHTS = /* glsl */`
#if NUM_DIR_LIGHTS > 0
if (hsGlass > 0.002) {
  vec3 N = normalize((viewMatrix * vec4(hsNP, 0.0)).xyz), V = geometryViewDir, L = directLight.direction;
  vec3 H = normalize(L + V);
  vec3 upV = normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz);
  vec3 sideV = normalize(cross(upV, N) + vec3(1e-5));
  vec3 vertV = normalize(cross(N, sideV));
  float nh = max(dot(N, H), 0.05);
  float hx = dot(H, sideV) / nh, hy = dot(H, vertV) / nh;
  float lobe = exp(-(hx * hx / 0.0016 + hy * hy / 0.03)) + 0.25 * exp(-(hx * hx / 0.02 + hy * hy / 0.25));
  reflectedLight.directSpecular += directLight.color * lobe * hsGlass * 1.6 * clamp(dot(N, L) * 4.0, 0.0, 1.0);
}
#endif
`;
// Light the facade shaders paint in (both building materials), after three's lights: the
// sky a face can see (hsAO: the lower floors of a street see less of it across the way, as
// do window reveals, the wall under a ledge and the foot of a wall), cooler on faces turned
// from the sun and warmer on those toward it (the bright sky round the sun against the deep
// blue opposite), and the sunlit street's warm bounce on the lower floors (hsBnc).
const BLDG_AMB = /* glsl */`#include <lights_fragment_end>
{
  vec3 hsNw = inverseTransformDirection(geometryNormal, viewMatrix);
  float hsSf = dot(hsNw.xz, uSunDirW.xz) * inversesqrt(max(dot(uSunDirW.xz, uSunDirW.xz), 1e-6));
  float hsDk = (1.0 - uNight) * smoothstep(-0.05, 0.2, uSunDirW.y) * (1.0 - abs(hsNw.y));
  vec3 hsTa = mix(vec3(1.0), mix(vec3(0.84, 0.91, 1.07), vec3(1.1, 1.03, 0.93), hsSf * 0.5 + 0.5), hsDk);
  reflectedLight.indirectDiffuse *= hsAO * hsTa;
  reflectedLight.indirectSpecular *= mix(1.0, hsAO, 0.6);
  reflectedLight.indirectDiffuse += diffuseColor.rgb * uSunCol * (hsBnc * hsDk * max(uSunDirW.y, 0.0));
}
`;
// The sky in a wall (metal panels, mullions, wet render): its brightness more than its blue,
// since a painted or weathered surface scatters what it mirrors.
const WALL_RADIANCE = /* glsl */`
{
  vec3 hsSr = hsSkyRad(inverseTransformDirection(reflect(-geometryViewDir, geometryNormal), viewMatrix), material.roughness);
  radiance += mix(vec3(hsLum(hsSr)), hsSr, 0.5) * HS_SKYK;
}
`;
const BLDG_NORMAL = /* glsl */`
normal = normalize(normal + hsDN.x * normalize((viewMatrix * vec4(hsT, 0.0)).xyz) + hsDN.y * normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz));
`;

// Modelled buildings (buildings.js): one instanced mesh per kit piece. Vertex data: kc the
// material's colour and role (see ROLE there), km roughness and metalness, uv1 the night
// window tag (x the window slot, y 1 a flat or office window, 0.5 a shop, 0 no window);
// per instance hsk the building's tint and seed, hsk2 where the piece sits on its face
// (metres along, metres up) and the style (0 brick, 1 office, 2 precast, 3 clad).
const KITB_VERT = [
  ['void main() {', `attribute vec4 kc, hsk, hsk2;
attribute vec2 km;
uniform float uKitR;
#ifndef USE_UV1
attribute vec2 uv1;
#endif
varying vec4 vKC, vKS, vKF;
varying vec2 vKM;
varying vec3 vKN, vKW;
void main() {`],
  ['vHsUv = uv;', `vHsUv = uv;
vKC = kc; vKM = km; vKS = hsk;
#ifdef USE_INSTANCING
vKN = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * normal);
vec3 kIp = instanceMatrix[3].xyz;
#else
vKN = normalize(mat3(modelMatrix) * normal);
vec3 kIp = vec3(0.0);
#endif
vKF = vec4(position.x + hsk2.x, position.y + hsk2.y, hsk2.z, position.y + hsk2.y);
// the last 50 m of the tier's range: piece by piece (in an order from a hash of where each
// stands) the kit gives way to the box behind it, which is drawn on the same grid
{
  vec3 kw = (modelMatrix * vec4(kIp, 1.0)).xyz;
  float kh = fract(sin(dot(kw.xz, vec2(41.37, 17.93))) * 24634.63);
  if (distance(kw, cameraPosition) > uKitR - 50.0 * kh) gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
}
// one number per window (instance and slot) and one per floor of the building. The tag is
// read as 1 - v: the kit was exported with glTF's flipped v, so its windows carry 0 and its
// walls 1 (shops 0.5 either way); read as stored, no flat or office window ever lit up
vKW = vec3(1.0 - uv1.y, fract(sin(dot(kIp.xz, vec2(12.9898, 78.233)) + uv1.x * 17.31 + hsk.w * 43.7) * 43758.5453),
  fract(sin(floor(hsk2.y / 3.0 + 0.2) * 7.13 + hsk.w * 91.7) * 43758.5453));`],
];
// The open-country zones' kits (zonekit.js): kc the material's colour (times any baked vertex
// colour) and role, km roughness and metalness; per placement hsk the tint and a seed, hsk2
// (photo layer + 1, cover 0..1, tile metres, cover kind). Roles: 0 rock (triplanar photo detail
// from the zones' arrays), 1 plain, 2 snow, 3 lamp (lit at night), 4 solid leaves. The cover
// (0 snow, 1 moss, 2 sand, 3 dust) settles on faces turned up, broken up by noise.
const ZKIT_VERT = [
  ['void main() {', `attribute vec4 kc, hsk, hsk2;
attribute vec2 km;
varying vec4 vZC, vZX;
varying vec3 vZT, vZN;
varying vec2 vZM;
varying float vZS;
void main() {`],
  ['vHsUv = uv;', `vHsUv = uv;
vZC = kc; vZM = km; vZT = hsk.rgb; vZS = hsk.w; vZX = hsk2;
#ifdef USE_INSTANCING
vZN = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * normal);
#else
vZN = normalize(mat3(modelMatrix) * normal);
#endif`],
];
const ZKIT_PARS = /* glsl */`
uniform sampler2D uNoise;
uniform float uWetW, uLampOn, uTime;
uniform vec3 uLamp;
varying vec4 vZC, vZX;
varying vec3 vZT, vZN;
varying vec2 vZM;
varying float vZS;
float hsRough, hsMetal;
vec3 hsCN, hsEmit;
`;
const ZKIT_MAIN = /* glsl */`
{
  float role = floor(vZC.a + 0.5);
  vec3 n = normalize(vZN), P = vec3(vHsW.x, vHsW.y, vHsZ);
  vec3 alb = vZC.rgb * vZT;
  hsRough = vZM.x; hsMetal = vZM.y; hsCN = vec3(0.0); hsEmit = vec3(0.0);
  vec4 nz = texture2D(uNoise, P.xz * 0.013 + P.y * 0.007);
#if HS_Q > 0
  vec3 pdx = dFdx(P), pdy = dFdy(P);
  if (role < 0.5 && vZX.x > 0.5 && uKitZ > 0.5) {
    // triplanar photo detail: the set's albedo as a multiplier about its own mean (the
    // modelled colour stays the colour), its AO and roughness, its normal on high
    float T = max(vZX.z, 0.25), L = vZX.x - 1.0;
    vec3 w = abs(n); w = w * w * w * w; w /= (w.x + w.y + w.z);
    vec3 c = vec3(0.0), o = vec3(0.0), cc, oo; vec2 nxy;
    vec3 off = vec3(0.0);
    if (w.x > 0.02) { hsKitS(6.0, vec3(P.zy / T, L), pdx.zy / T, pdy.zy / T, cc, oo, nxy); c += cc * w.x; o += oo * w.x; off += w.x * (nxy.x * vec3(0.0, 0.0, sign(n.x)) + nxy.y * vec3(0.0, 1.0, 0.0)); }
    if (w.y > 0.02) { hsKitS(6.0, vec3(P.xz / T, L), pdx.xz / T, pdy.xz / T, cc, oo, nxy); c += cc * w.y; o += oo * w.y; off += w.y * (nxy.x * vec3(1.0, 0.0, 0.0) + nxy.y * vec3(0.0, 0.0, sign(n.y))); }
    if (w.z > 0.02) { hsKitS(6.0, vec3(P.xy / T, L), pdx.xy / T, pdy.xy / T, cc, oo, nxy); c += cc * w.z; o += oo * w.z; off += w.z * (nxy.x * vec3(-sign(n.z), 0.0, 0.0) + nxy.y * vec3(0.0, 1.0, 0.0)); }
    vec3 cm = textureLod(uKitCZ, vec3(0.5, 0.5, L), 9.0).rgb;
    alb *= hsKitDet(c, max(cm, vec3(0.01)), 1.0, 0.55) * (0.7 + 0.3 * o.r);
    hsRough = mix(hsRough, o.g, 0.6);
    hsCN = off * 1.2;
  }
#endif
  // cover on the faces turned up: snow, moss, sand or dust
  if (vZX.y > 0.001 && role != 3.0) {
    float up = n.y + (nz.r - 0.5) * 0.5 + (nz.g - 0.5) * 0.2;
    float cv = smoothstep(0.95 - 0.6 * vZX.y, 1.15 - 0.6 * vZX.y, up) * min(1.0, vZX.y * 1.5);
    float k = floor(vZX.w + 0.5);
    vec3 cc = k < 0.5 ? vec3(0.82, 0.85, 0.9) : k < 1.5 ? vec3(0.07, 0.11, 0.035) * (0.8 + 0.4 * nz.b) : k < 2.5 ? vec3(0.52, 0.4, 0.27) : vec3(0.33, 0.24, 0.16);
    alb = mix(alb, cc * (0.9 + 0.2 * nz.a), cv);
    hsRough = mix(hsRough, k < 0.5 ? 0.62 : 0.95, cv);
    hsCN *= 1.0 - cv;
  }
  if (role > 1.5 && role < 2.5) { hsRough = 0.62; alb *= 0.95 + 0.1 * nz.a; }
  if (role > 3.5 && role < 4.5) hsRough = max(hsRough, 0.8);
  // falling water: bright streaks running down
  if (role > 4.5) alb *= 0.7 + 0.6 * texture2D(uNoise, vec2(P.x * 0.31 + P.z * 0.31, P.y * 0.045 + uTime * 0.35)).g;
  // rain darkens and glosses (snow and lamps excepted)
  if (role < 1.5 || role > 3.5) { alb *= 1.0 - 0.3 * uWetW; hsRough = mix(hsRough, hsRough * 0.5, uWetW); }
  if (role > 2.5 && role < 3.5) hsEmit = alb * 4.0 * uLampOn;
  diffuseColor.rgb = alb;
}
`;

// Parked cars (world pass 11): kc the model's colour and role, km its roughness and metalness,
// hsk the paint (rgb).
const PARK_VERT = [
  ['void main() {', `attribute vec4 kc, hsk;
attribute vec2 km;
uniform float uParkR;
varying vec4 vPC;
varying vec3 vPT;
varying vec2 vPM;
void main() {`],
  ['#include <project_vertex>', `#include <project_vertex>
vPC = kc; vPT = hsk.rgb; vPM = km;
#ifdef USE_INSTANCING
{
  vec3 kw = (modelMatrix * vec4(instanceMatrix[3].xyz, 1.0)).xyz;
  float kh = fract(sin(dot(kw.xz, vec2(41.37, 17.93))) * 24634.63);
  if (distance(kw, cameraPosition) > uParkR - 50.0 * kh) gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
}
#endif`],
];
const KITB_PARS = /* glsl */`
uniform sampler2D uNoise;
uniform float uWinOn, uWetW;
uniform vec3 uSunCol;
varying vec4 vKC, vKS, vKF;
varying vec2 vKM;
varying vec3 vKN, vKW;
float hsRough, hsMetal, hsGlass, hsAO, hsBnc;
vec3 hsNP;
${ENV_CITY}
${WIN_GLSL}
vec3 hsEmit;
`;
const KITB_MAIN = /* glsl */`
{
  float role = floor(vKC.a + 0.5), sty = floor(vKF.z + 0.5), hgt = vKF.w;
  vec3 n = normalize(vKN), I = normalize(vHsW - cameraPosition);
  float day = 1.0 - uNight;
  vec3 alb = vKC.rgb;
  hsRough = vKM.x; hsMetal = vKM.y; hsEmit = vec3(0.0);
  hsAO = 1.0; hsBnc = 0.0; hsNP = n;
  vec2 fp = vKF.xy, kfx = dFdx(fp), kfy = dFdy(fp);
  if (role < 0.5) {
    // the building's own wall colour (the shader box's, so the switch at range is calm);
    // brick picks its colour from the seed exactly as the brick facades do
    alb = sty < 0.5 ? (hsHash(vec2(vKS.w, 3.0)) < 0.45 ? vec3(0.42, 0.17, 0.1) : hsHash(vec2(vKS.w, 4.0)) < 0.6 ? vec3(0.55, 0.42, 0.3) : vec3(0.3, 0.16, 0.11)) : vKS.rgb;
#if HS_Q > 0
    if (uKit > 0.5) {
      vec3 c_, o_; vec2 n_;
      if (sty < 0.5) {
        // scanned brick on the 0.3 x 0.1 m grid, tinted, mortar from the scan's low spots
        float dk = step(0.55, fract(vKS.w * 13.7));
        vec2 bt = dk > 0.5 ? vec2(2.1, 2.0) : vec2(1.8, 2.0);
        vec2 bu = fp + vec2(floor(fract(sin(floor(fp.y * 0.5) * 3.7 + vKS.w * 11.0) * 43758.5) * 7.0) * 0.3, 0.0);
        hsKitS(dk > 0.5 ? 5.0 : 1.0, vec3(bu / bt, dk > 0.5 ? 0.0 : 4.0), kfx / bt, kfy / bt, c_, o_, n_);
        float dl = hsLum(c_) / hsLum(dk > 0.5 ? KM_DBRICK : KM_BRICK), mo = 1.0 - smoothstep(0.18, 0.42, o_.b);
        alb = mix(alb * (0.35 + 0.65 * dl), vec3(0.47, 0.45, 0.42) * (0.6 + 0.4 * dl), mo);
        hsRough = mix(hsRough, o_.g, 1.0 - uWetW);
      } else {
        float L = sty < 2.5 ? 2.0 : 3.0, T = sty < 2.5 ? 2.71 : 2.0;
        hsKitS(1.0, vec3(fp / T, L), kfx / T, kfy / T, c_, o_, n_);
        alb *= hsKitDet(c_, sty < 2.5 ? KM_BAR : KM_CAST, sty < 2.5 ? 0.8 : 0.5, 0.3) * (0.8 + 0.2 * o_.r);
      }
    }
#endif
  } else if (role > 3.5 && role < 4.5) {
    // window frames, mullions and fins: the facades' frames (dark or white by building),
    // anodised grey on the offices; in the kit file they are near black, and where a face is
    // seen edge-on (fins, deep reveals) they filled it with black
    alb = sty > 0.5 && sty < 1.5 ? vec3(0.15, 0.16, 0.17) : hsHash(vec2(vKS.w, 21.0)) < 0.5 ? vec3(0.09) : vec3(0.7, 0.7, 0.68);
    hsMetal = 0.35; hsRough = 0.45;
  } else if (role > 8.5 && role < 9.5) {
    // awnings: the street's usual colours, one per bay
    float h = fract(vKW.y * 5.31);
    alb = h < 0.2 ? vec3(0.4, 0.05, 0.04) : h < 0.4 ? vec3(0.06, 0.22, 0.12) : h < 0.6 ? vec3(0.05, 0.1, 0.25) : h < 0.8 ? vec3(0.45, 0.28, 0.05) : vec3(0.28, 0.06, 0.15);
  } else if (role > 9.5 && role < 10.5) {
    // sign band over a shop: lit lettering at night
    float h = fract(vKW.y * 3.17);
    hsEmit += (h < 0.33 ? vec3(1.0, 0.75, 0.4) : h < 0.66 ? vec3(0.5, 0.85, 1.0) : vec3(1.0, 0.45, 0.55)) * uWinOn * 0.35 * step(0.5, fract(fp.x * 1.3 + h));
  }
  // glass, as the shader facades draw it (so the kit and the box behind it agree at the
  // switch): the sky and a band of city mirrored pane by pane a little out of true, a coat
  // and a tint by building (the office curtain walls' colours), and behind it the room:
  // dim by day under a pale blind in about half the windows, lit at night by the facades'
  // rules. The office spandrels are glass over a dark shadow box, as on the box.
  vec3 room = vec3(0.0);
  hsGlass = 0.0;
  bool glz = role > 4.5 && role < 5.5, spd = role > 0.5 && role < 1.5;
  if (role > 4.5 && role < 6.5) {
    float tag = vKW.x, resi = (sty < 0.5 || sty > 2.5) ? 1.0 : 0.0;
    float bh = fract(vKW.y * 13.37), wv = clamp((fract((hgt - 1.5) / 3.0) - 0.22) / 0.62, 0.0, 1.0);
    float blind = step(0.75, tag) * step(0.45, bh) * step(1.0 - (0.15 + 0.8 * fract(bh * 7.13)), wv);
    vec3 blindC = resi > 0.5 ? mix(vec3(0.75, 0.6, 0.45), vec3(0.85, 0.82, 0.76), step(0.5, fract(bh * 3.1))) : vec3(0.7);
    vec3 rc = vec3(0.7) * (0.6 + 0.8 * fract(vKW.y * 5.71));
    // by day in the window's own neutral light; a blind bright where the sun falls on it
    float sunIn = max(dot(n, uSunDirW), 0.0) * smoothstep(0.0, 0.15, uSunDirW.y);
    vec3 dayL = vec3(hsLum(uHzAway + uSkyZen) * 0.5) * vec3(1.03, 1.0, 0.95);
    room = vec3(0.012, 0.011, 0.01) + mix(rc * (0.05 + 0.05 * (1.0 - resi)) * dayL, blindC * (dayL + uSunCol * sunIn * 0.5) * 0.5, blind) * day;
    if (tag > 0.25 && uWinOn > 0.0) {
      // shops lit all evening; the floors above by the facades' own rule (hsWin) on the kit
      // face's window grid (the box's: 3 m bays, 1.5 m on offices, storeys from 4.5 m), so
      // flats light a unit at a time and offices whole runs of a floor, in busy and empty
      // bands of floors, as on the box the kit gives way to at range
      vec4 wl;
      if (tag < 0.75) wl = vec4((fract(vKW.y * 9.1) < 0.6 ? vec3(1.0, 0.8, 0.55) : vec3(0.9, 0.95, 1.0)) * 1.4, 1.0);
      else {
        float kf = floor(vKF.x / 40.0), cw = sty > 0.5 && sty < 1.5 ? 1.5 : 3.0;
        // a gap block a metre or two off the deck (seed + 2, world pass 11) is lived in: more of
        // its windows are lit (it read as a dark box beside the parapet at night)
        wl = hsWin(floor(vec2((vKF.x - kf * 40.0) / cw, (vKF.w - 1.5) / 3.0)), kf, vKS.w, resi, (resi > 0.5 ? 0.4 : 0.28) * (vKS.w > 1.5 ? 2.1 : 1.0));
      }
      room += wl.rgb * mix(vec3(0.85), blindC * 0.75, blind) * wl.a * uWinOn;
    }
  }
  if (glz || (spd && sty > 0.5 && sty < 1.5)) {
    float gsel = hsHash(vec2(vKS.w, 2.0)), off = step(0.5, sty) * step(sty, 1.5);
    vec3 gt = off > 0.5 ? (gsel < 0.3 ? vec3(0.6, 0.8, 0.9) : gsel < 0.5 ? vec3(0.68, 0.84, 0.78) : gsel < 0.82 ? vec3(0.88, 0.9, 0.92) : vec3(0.9, 0.76, 0.58)) : vec3(0.86, 0.9, 0.92);
    float h1 = fract(vKW.y * 3.31), h2 = fract(vKW.y * 7.77), h3 = fract(vKW.y * 1.93);
    gt *= 0.94 + 0.12 * h1;
    vec3 kt = normalize(vec3(-n.z, 0.0, n.x) + vec3(1e-4, 0.0, 0.0));
    vec3 np = normalize(n + kt * (h1 - 0.5) * 0.05 + vec3(0.0, (h2 - 0.5) * 0.03, 0.0));
    float cosi = clamp(-dot(I, np), 0.0, 1.0), F = 0.04 + 0.96 * pow(1.0 - cosi, 5.0);
    float coat = mix(0.08, 0.3 + 0.3 * hsHash(vec2(vKS.w, 9.0)), off) * (0.8 + 0.4 * h3);
    float Fr = mix(F, 1.0, coat);
    vec3 env = hsEnvCity(reflect(I, np), 0.04 + 0.04 * h3, 0.004, hgt, reflect(I, normalize(mix(n, np, 0.3))));
    alb = gt * 0.04; hsRough = 0.05; hsMetal = 0.0; hsGlass = Fr; hsNP = np;
    hsEmit += env * gt * Fr + (glz ? room * mix(gt, vec3(1.0), 0.7) * (1.0 - Fr) : vec3(0.0));
  } else if (role > 5.5 && role < 6.5) {
    alb = vec3(0.07); hsEmit += room * 0.6;
  }
  // the sky a wall can see, as on the boxes: less toward the street, least at its foot; frames
  // sit in their reveals; the street's bounce low down
  if (abs(n.y) < 0.5 && role < 4.5) {
    hsAO *= mix(0.72, 1.0, smoothstep(1.0, 20.0, hgt)) * mix(0.7, 1.0, smoothstep(0.0, 1.2, hgt)) * (role > 3.5 ? 0.8 : 1.0);
    hsBnc = 0.25 * (1.0 - smoothstep(0.0, 24.0, hgt));
  } else if (n.y < -0.5) { hsAO = 0.7; hsBnc = 0.5; }
  // rain: masonry and render darken and take a sheen
  if (role < 3.5 || role > 6.5) { alb *= 1.0 - 0.22 * uWetW; hsRough = mix(hsRough, hsRough * 0.5, uWetW); }
  // the street's sodium light on the lower floors, the city's glow above (as on the boxes)
  hsEmit += alb * uWinOn * (vec3(0.08, 0.055, 0.032) * exp(-max(hgt, 0.0) * (1.0 / 16.0)) + vec3(0.016, 0.017, 0.024));
  diffuseColor.rgb = alb;
}
`;

function makeMaterials(tex, shared) {
  const m = {};
  const roadU = { uDet: shared.uDet, uFeat: { value: tex.roadFeat }, uNoise: { value: tex.noise } };
  // Road: procedural asphalt, lit by the sun, the sky and the street lamps.
  m.road = patch(Object.assign(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 0 }), { defines: { HS_SKYK: '0.7' } }), 'hs-road', shared, {
    uniforms: roadU,
    pars: KIT_PARS + ROAD_SURFACE + ROAD_PARS,
    frag: [
      ['#include <map_fragment>', ROAD_MAIN],
      ['#include <color_fragment>', ''],
      ['#include <roughnessmap_fragment>', 'float roughnessFactor = hsRough;'],
      ['#include <metalnessmap_fragment>', 'float metalnessFactor = hsMetal;'],
      ['#include <normal_fragment_maps>', '#include <normal_fragment_maps>\n' + ROAD_NORMAL],
      ['#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += hsEmit;'],
      // every direct highlight (sun, moon, headlamp, street lamps) through a lobe no sharper
      // than roughness 0.2: on a mirror-smooth puddle the peak is thousands of times the
      // light and the rain ripples break it into white specks. Restored before the sky
      // reflection, so the puddles stay mirrors.
      ['#include <lights_fragment_begin>', 'float hsR0 = material.roughness;\nmaterial.roughness = max(hsR0, 0.2);\n' + ROAD_LFB + ROAD_LAMPS + 'material.roughness = hsR0;\n'],
      ['#include <lights_fragment_maps>', '#include <lights_fragment_maps>\n' + ROAD_RADIANCE],
      ['#include <opaque_fragment>', ROAD_MIRROR],
    ],
  });
  m.conc = patch(Object.assign(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 0 }), { defines: { HS_ZT: 1 } }), 'hs-conc', shared, {
    uniforms: { uConc: { value: tex.concrete }, uNoise: { value: tex.noise } },
    pars: KIT_PARS + CONC_PARS,
    frag: [
      ['#include <map_fragment>', CONC_MAIN],
      ['#include <color_fragment>', ''],
      ['#include <roughnessmap_fragment>', 'float roughnessFactor = hsRough;'],
      ['#include <metalnessmap_fragment>', 'float metalnessFactor = hsMetal;'],
      ['#include <normal_fragment_maps>', '#include <normal_fragment_maps>\nnormal = normalize(normal + (viewMatrix * vec4(hsCN, 0.0)).xyz);'],
      // (the sky's brightness more than its blue: zinc and weathered concrete scatter it)
      ['#include <lights_fragment_maps>', '#include <lights_fragment_maps>\n' + WALL_RADIANCE],
      // (world pass 11) after dark the sky's light on concrete and steel is mostly taken as its
      // brightness, a little warm (the city's sodium glow under the clouds): a barrier lit by the
      // night sky alone read navy blue beside the lamp-lit road
      ['#include <lights_fragment_end>', `#include <lights_fragment_end>
{
  float hsKd = floor(vColor.a * 0.5 + 0.001), hsNk = uNight * 0.8 * (1.0 - step(3.5, hsKd) * step(hsKd, 4.5));   // not the open ground (kind 4)
  vec3 hsI = reflectedLight.indirectDiffuse, hsS = reflectedLight.indirectSpecular;
  reflectedLight.indirectDiffuse = mix(hsI, vec3(hsLum(hsI)) * vec3(1.08, 1.0, 0.88), hsNk);
  reflectedLight.indirectSpecular = mix(hsS, vec3(hsLum(hsS)) * vec3(1.05, 1.0, 0.92), hsNk);
}`],
    ],
  });
  m.yard = m.conc;                         // the truck yards: their own batches, the same material
  m.det = m.conc;                          // corridor detail (world pass 10), likewise
  m.terr = m.conc;                         // the open-country zones' terrain (World._ground), likewise
  m.bldg = patch(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 0 }), 'hs-bldg', shared, {
    uniforms: { uNoise: { value: tex.noise }, uConc: { value: tex.concrete } },
    pars: KIT_PARS + BLDG_PARS,
    vert: BLDG_VERT,
    frag: [
      ['#include <map_fragment>', BLDG_MAIN],
      ['#include <color_fragment>', ''],
      ['#include <roughnessmap_fragment>', 'float roughnessFactor = hsRough;'],
      ['#include <metalnessmap_fragment>', 'float metalnessFactor = hsMetal;'],
      ['#include <normal_fragment_maps>', '#include <normal_fragment_maps>\n' + BLDG_NORMAL],
      ['#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += hsEmit;'],
      ['#include <lights_fragment_begin>', '#include <lights_fragment_begin>\n' + BLDG_LIGHTS],
      // the sky in the walls too (metal panels, mullions, wet render take a sheen); the glass
      // mirrors the city itself (hsEnvCity)
      ['#include <lights_fragment_maps>', '#include <lights_fragment_maps>\n#if HS_Q > 0\nif (hsGlass < 0.001) {\n' + WALL_RADIANCE + '}\n#endif\n'],
      ['#include <lights_fragment_end>', BLDG_AMB],
    ],
    haze: true,
  });
  // Signs: retroreflective sheeting glows where the car's headlights reach it; billboards
  // (alpha 3) are floodlit; foliage cards (alpha 0) never glow.
  m.sign = patch(new THREE.MeshLambertMaterial({ map: tex.signs, emissiveMap: tex.signs, emissive: 0xffffff, emissiveIntensity: 0, vertexColors: true, alphaTest: 0.5 }), 'hs-sign', shared, {
    pars: 'uniform vec3 uCar, uLamp;\n#define HS_VMS_DAY 3.0\n',
    frag: [
      ['#include <color_fragment>', 'diffuseColor.rgb *= vColor.rgb;'],
      ['#include <emissivemap_fragment>', /* glsl */`#include <emissivemap_fragment>
{
  vec3 rel = vHsW - uCar;
  float beam = smoothstep(8.0, 30.0, rel.z) * (1.0 - smoothstep(160.0, 380.0, rel.z));
  totalEmissiveRadiance *= vColor.a > 2.5 ? 2.4 : vColor.a > 1.5 ? (vColor.a > 1.9 ? 1.1 + 0.9 * beam : 2.6) : vColor.a * (0.25 + 1.8 * beam);
  // message signs (alpha 1.8) are LEDs, lit by day too: by day with only the night term
  // their amber read as dim brown on black from the chase camera
#ifdef USE_EMISSIVEMAP
  if (vColor.a > 1.5 && vColor.a < 1.9) totalEmissiveRadiance += emissiveColor.rgb * HS_VMS_DAY * max(0.0, 1.0 - 2.0 * emissive.g);
#endif
  // foliage (alpha 0) at night: the street lamps' warm spill, more on the upper leaves,
  // so roadside trees are not black holes against the lit city
  if (vColor.a < 0.5) totalEmissiveRadiance += diffuseColor.rgb * uLamp * (0.1 + 0.12 * clamp(vHsUv.y * 8.0, 0.0, 1.0));
}`],
    ],
  });
  // Tree cards (two crossed cards from the sign atlas per plant): what the trees are drawn
  // as until the tree kit is in (trees.js), or if it fails to load. Their own batch, so
  // they can be hidden as soon as the kit takes over.
  m.tcard = m.sign;
  const WAT_REFL = { value: new THREE.Vector3(1, 1, 1) };     // a zone's tint on the sky in the water (World.update)
  m.water = patch(new THREE.MeshStandardMaterial({ color: 0x16303f, roughness: 0.08, metalness: 0.0, normalMap: tex.waterN, normalScale: new THREE.Vector2(0.45, 0.45) }), 'hs-water', shared, {
    uniforms: { uWatRefl: WAT_REFL },
    pars: 'uniform vec3 uWatRefl;\n',
    frag: [['#include <lights_fragment_maps>', '#include <lights_fragment_maps>\n' + WATER_RADIANCE]],
  });
  m.water.userData.hsWatRefl = WAT_REFL;
  // Tunnel road: the same asphalt, lit by the two rows of luminaires (TUN_GLSL), with the rows
  // and the bright walls mirrored in its gloss.
  const tunU = { uTunI: shared.uTunI, uTunZ: shared.uTunZ };
  m.tRoad = patch(new THREE.MeshBasicMaterial({ vertexColors: true }), 'hs-troad', shared, {
    uniforms: Object.assign({}, tunU, roadU),
    pars: KIT_PARS + ROAD_SURFACE + TUN_GLSL,
    tunnel: true,
    frag: [
      ['#include <map_fragment>', /* glsl */`
{
  vec2 rd = vec2(vHsUv.x, vHsZ);
  vec3 alb, pc; float rough, metal, paint; vec2 nrm;
  hsRoadSurface(rd, vColor.b, alb, rough, metal, nrm, paint, pc);
  float slope = vColor.g - 0.5;
  vec3 latW = normalize(vec3(1.0, 0.0, -slope)), zW = normalize(vec3(slope, 0.0, 1.0));
  vec3 nW = normalize(vec3(0.0, 1.0, 0.0) + (nrm.x * latW + nrm.y * zW) * 0.35);
  // the barrier and walkway keep some of the light off the shoulder's edge
  float ao = 1.0 - 0.35 * smoothstep(8.6, ${W.toFixed(2)}, abs(rd.x));
  vec3 col = alb * (hsTunLitE(hsTunL(0.0, abs(rd.x) / ${W.toFixed(3)}, rd.y), ao, 1.0) + hsTunDay(rd.y, vec3(0.0, 1.0, 0.0))) * ao;
  vec3 I = normalize(vHsW - cameraPosition);
  vec3 R = reflect(I, nW);
  float fres = 0.04 + 0.96 * pow(1.0 - clamp(-dot(I, nW), 0.0, 1.0), 5.0);
  float gl = 1.0 - rough;
  col += uTunI * 7.0 * hsTunSpec(vec2(rd.x, 0.0), rd.y, R, rough * 0.7) * fres * (0.5 + 0.5 * gl);
  // the walls in the sheen: where the reflected ray meets the cladding (bright) or the band above
  float tw = (sign(R.x) * ${(TUN_HW - TUN_PD).toFixed(2)} - rd.x) / (abs(R.x) > 1e-3 ? R.x : 1e-3);
  float hy = R.y * tw, wl = mix(0.05, 0.55 * (0.6 + 0.9 * smoothstep(1.0, ${TUN_PT.toFixed(1)}, hy)), step(hy, ${TUN_PT.toFixed(1)}) * step(${TUN_WK.toFixed(1)}, hy));
  col += uTunI * wl * fres * gl * gl * 0.6;
  diffuseColor.rgb = col;
}`],
      ['#include <color_fragment>', ''],
    ],
  });
  // Walls and ceiling: enamelled panels on the walls (3 m by 1.1 m, open joints, the bottom row
  // sooted by spray), a dark band over them for the cables, precast concrete overhead with its
  // joints and ribs, soot gathering over the lanes. vColor.r: 1 on the ribs; vColor.g: occlusion.
  m.tWall = patch(new THREE.MeshBasicMaterial({ vertexColors: true }), 'hs-twall', shared, {
    tunnel: true,
    uniforms: Object.assign({ uNoise: { value: tex.noise } }, tunU),
    pars: KIT_PARS + 'uniform sampler2D uNoise;\n' + TUN_GLSL,
    frag: [
      ['#include <map_fragment>', /* glsl */`
{
  vec2 p = vHsUv; float au = abs(p.x), z = vHsZ;
  vec3 n = normalize(vHsN);
  vec3 I = normalize(vHsW - cameraPosition);
  vec4 nz = texture2D(uNoise, vec2(z / 40.0, p.y * 0.09 + p.x * 0.013));
  vec3 alb; float gloss = 0.0, ao = vColor.g;
  vec3 ns = n;
  if (vColor.r < 0.5 && au > ${(TUN_HW - TUN_PD - 0.02).toFixed(3)} && p.y < ${(TUN_PT + 0.005).toFixed(3)} && abs(n.y) < 0.5) {
    // cladding: panels with open joints, a pillowed face, a little gloss
    vec2 q = vec2(z / 3.0, (p.y - ${TUN_WK.toFixed(1)}) / 1.1), qf = max(fwidth(q), vec2(1e-4));
    vec2 cell = floor(q), f = q - cell;
    float inner = hsBox(f.x - 0.5, 0.5 - 0.0035, qf.x) * hsBox(f.y - 0.5, 0.5 - 0.009, qf.y);
    float hp = hsHash(vec2(mod(cell.x, 256.0), cell.y + 3.0));
    alb = vec3(0.56, 0.56, 0.54) * (0.92 + 0.12 * hp);
    // spray and soot: heavy along the foot, in soft streaks up the bottom row, a grey film over all
    float low = 1.0 - smoothstep(${TUN_WK.toFixed(1)}, 2.9, p.y);
    float st = texture2D(uNoise, vec2(z * 0.043, p.y * 0.01)).a;
    alb *= 1.0 - 0.5 * low * (0.5 + 0.5 * st) - 0.14 * smoothstep(0.5, 0.8, nz.r) - 0.1 * smoothstep(0.4, 0.7, st);
    alb = mix(alb, vec3(0.05, 0.05, 0.052), 1.0 - inner);
    // the panel's edges turn away a little (fade with distance so they never shimmer)
    vec2 eg = vec2(min(f.x, 1.0 - f.x) * 3.0, min(f.y, 1.0 - f.y) * 1.1);
    float fd = 1.0 - smoothstep(0.004, 0.02, max(qf.x * 3.0, qf.y * 1.1));
    vec2 tilt = vec2(sign(f.x - 0.5) * (1.0 - smoothstep(0.0, 0.05, eg.x)), sign(f.y - 0.5) * (1.0 - smoothstep(0.0, 0.05, eg.y))) * 0.45 * fd;
    ns = normalize(n + vec3(0.0, tilt.y, tilt.x));
    gloss = inner * (0.6 - 0.4 * low);
  } else if (vColor.r < 0.5 && au > ${(TUN_HW - TUN_PD - 0.02).toFixed(3)} && p.y < ${(TUN_WALL_H - 0.01).toFixed(3)} && abs(n.y) < 0.5) {
    alb = vec3(0.075, 0.075, 0.08) * (0.85 + 0.3 * nz.g);
  } else if (n.y > 0.5) {
    alb = vec3(0.5, 0.5, 0.5);             // the cladding's aluminium capping
    gloss = 0.3;
  } else {
    // precast ceiling: joints every 3 m and along the arch, soot over the lanes, the photo's grain
    float joint = 0.0;
    if (vColor.r < 0.5) {
      float a = atan(p.y - ${TUN_WALL_H.toFixed(1)}, -p.x / ${(TUN_HW / TUN_RISE).toFixed(4)}) * 4.0 / 3.14159265;
      vec2 jq = vec2(z / 3.0, a), jf = max(fwidth(jq), vec2(1e-4));
      joint = 1.0 - hsBox(fract(jq.x) - 0.5, 0.5 - 0.006, jf.x) * hsBox(fract(jq.y) - 0.5, 0.5 - 0.008, jf.y);
    }
    alb = vec3(0.3, 0.295, 0.285) * (0.85 + 0.3 * nz.b);
    alb *= 1.0 - 0.45 * (1.0 - smoothstep(2.0, 9.0, au)) * (0.7 + 0.3 * nz.a);
#if HS_Q > 0
    if (uKit > 0.5) {
      vec2 kc = vec2(z, p.x) / 2.0;
      alb *= hsKitDet(texture(uKitC1, vec3(kc, 3.0)).rgb, KM_CAST, 0.9, 0.4);
    }
#endif
    alb *= 1.0 - 0.55 * joint;
  }
  vec3 col;
  if (vColor.r > 0.5 || n.y > 0.5) col = alb * hsTunLit(p, z, ns, ao);
  else {
    float E = au > ${(TUN_HW - TUN_PD - 0.02).toFixed(3)} && p.y < ${(TUN_WALL_H - 0.01).toFixed(3)}
      ? hsTunL(1.0, (p.y - ${TUN_WK.toFixed(1)}) / ${(TUN_WALL_H - TUN_WK).toFixed(2)}, z) * clamp(1.0 + 1.5 * (ns.y - n.y), 0.3, 2.0)
      : hsTunL(2.0, atan(p.y - ${TUN_WALL_H.toFixed(1)}, au / ${(TUN_HW / TUN_RISE).toFixed(4)}) / 1.5707963, z);
    col = alb * hsTunLitE(E, ao, ns.y);
  }
  col += alb * hsTunDay(z, ns) * ao;
  if (gloss > 0.0) {
    vec3 R = reflect(I, ns);
    float fres = 0.04 + 0.96 * pow(1.0 - clamp(-dot(I, ns), 0.0, 1.0), 5.0);
    col += uTunI * 6.0 * hsTunSpec(p, z, R, 0.12) * fres * gloss;
  }
  diffuseColor.rgb = col;
}`],
      ['#include <color_fragment>', ''],
    ],
  });
  // Fittings: barriers, walkways, trays, fans, gantries (lit like the walls; vertex alpha 0
  // concrete, 1 paint or metal), luminaires and lamps (alpha 2 always lit, 3 lit by day only:
  // the threshold reinforcement).
  m.tConc = patch(new THREE.MeshBasicMaterial({ map: tex.concrete, vertexColors: true }), 'hs-tconc', shared, {
    tunnel: true,
    uniforms: tunU,
    pars: TUN_GLSL,
    frag: [
      ['#include <map_fragment>', /* glsl */`
{
  vec2 p = vHsUv; float z = vHsZ, a = vColor.a;
  vec3 n = normalize(vHsN);
  if (a > 1.5) {
    float on = a > 2.5 ? uTunZ.z : 1.0;
    diffuseColor.rgb = mix(vec3(0.02), vColor.rgb, on);
  } else {
    vec2 tc = abs(n.y) > 0.6 ? vec2(p.x, z) : abs(n.x) > abs(n.z) ? vec2(z, p.y) : p;
    vec3 tx = texture2D(map, tc / 6.0).rgb;
    vec3 alb = vColor.rgb * mix(mix(vec3(1.0), tx * 1.25, 0.75), vec3(1.0), clamp(a, 0.0, 1.0));
    diffuseColor.rgb = alb * (hsTunLit(p, z, n, 1.0) + hsTunDay(z, n));
  }
}`],
      ['#include <color_fragment>', ''],
    ],
  });
  // Tunnel signs: lit from within (SOS stations, exits and the distances to them, lane signals).
  m.tSign = patch(new THREE.MeshBasicMaterial({ map: tex.tunSigns, vertexColors: true }), 'hs-tsign', shared, {
    tunnel: true,
    frag: [['#include <color_fragment>', 'diffuseColor.rgb *= vColor.rgb;']],
  });
  const glow = () => new THREE.ShaderMaterial({
    vertexShader: GLOW_VERT, fragmentShader: GLOW_FRAG,
    uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, { map: { value: null }, uGain: { value: 1 } }]),
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: true, toneMapped: false, side: THREE.DoubleSide,
  });
  m.glowN = glow(); m.glowN.uniforms.map.value = tex.glow; m.glowN.uniforms.uGain.value = 0; m.glowN.uniforms.uCar = shared.uCar;
  m.glowA = glow(); m.glowA.uniforms.map.value = tex.glow; m.glowA.uniforms.uCar = shared.uCar;
  // Noise-barrier glass: the sky in it, a faint tint, the city through it. Vertex alpha is
  // its opacity.
  // Its direct highlight is capped: where a run of panes on a curve turns to face the car,
  // the headlamp (a strong spot right by the camera) mirrored in them as a white blaze.
  // Clear glass scatters no light of its own: with a diffuse term its tinted body took the
  // moon and the blue night fill and laid a soft glowing sheet over everything behind it.
  m.glass = patch(new THREE.MeshStandardMaterial({ vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide, roughness: 0.06, metalness: 0 }), 'hs-glass', shared, {
    frag: [['#include <lights_fragment_maps>', '#include <lights_fragment_maps>\n' + SKY_RADIANCE],
      ['#include <lights_fragment_end>', '#include <lights_fragment_end>\nreflectedLight.directSpecular = min(reflectedLight.directSpecular, vec3(0.6));\nreflectedLight.directDiffuse = vec3(0.0); reflectedLight.indirectDiffuse = vec3(0.0);']],
  });
  // Modelled buildings near the road (buildings.js)
  m.kit = patch(new THREE.MeshStandardMaterial({ roughness: 1, metalness: 0 }), 'hs-kitb', shared, {
    uniforms: { uNoise: { value: tex.noise } },
    pars: KIT_PARS + KITB_PARS,
    vert: KITB_VERT,
    frag: [
      ['#include <map_fragment>', KITB_MAIN],
      ['#include <color_fragment>', ''],
      ['#include <roughnessmap_fragment>', 'float roughnessFactor = hsRough;'],
      ['#include <metalnessmap_fragment>', 'float metalnessFactor = hsMetal;'],
      ['#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += hsEmit;'],
      ['#include <lights_fragment_begin>', '#include <lights_fragment_begin>\n' + BLDG_LIGHTS],
      // the sky in everything but the glass (which mirrors the city itself, above)
      ['#include <lights_fragment_maps>', '#include <lights_fragment_maps>\nif (hsGlass < 0.001) {\n' + SKY_RADIANCE + '}\n'],
      ['#include <lights_fragment_end>', BLDG_AMB],
    ],
  });
  // Parked cars at street level (buildings.js ParkedCars; world pass 11): the traffic pack's
  // models, simplified; the paint from the instance, the rest from the model's own materials.
  // Each car gives way over the last 50 m of the tier's range (uParkR), in an order from a hash
  // of where it stands, like the building kit. After dark the street lamps' light is laid on
  // as an even share (uLamp), so a parked car under the viaduct is not a black hole.
  m.park = patch(new THREE.MeshStandardMaterial({ roughness: 0.5, metalness: 0 }), 'hs-park', shared, {
    pars: 'uniform vec3 uLamp;\nvarying vec4 vPC;\nvarying vec3 vPT;\nvarying vec2 vPM;\n',
    vert: PARK_VERT,
    frag: [
      ['#include <color_fragment>', 'float hsPr = floor(vPC.a + 0.5);\ndiffuseColor.rgb = hsPr < 0.5 ? vPT : hsPr < 1.5 ? vec3(0.012, 0.014, 0.016) : hsPr < 2.5 ? vec3(0.55, 0.55, 0.52) : hsPr < 3.5 ? vec3(0.28, 0.015, 0.01) : vec3(0.025);'],
      ['#include <roughnessmap_fragment>', 'float roughnessFactor = hsPr < 0.5 ? 0.3 : hsPr < 1.5 ? 0.08 : max(vPM.x, 0.35);'],
      ['#include <metalnessmap_fragment>', 'float metalnessFactor = hsPr < 0.5 ? 0.2 : 0.0;'],
      ['#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += diffuseColor.rgb * uLamp * (hsPr < 1.5 && hsPr > 0.5 ? 0.02 : 0.11);'],
      ['#include <lights_fragment_maps>', '#include <lights_fragment_maps>\n' + SKY_RADIANCE],
    ],
  });
  // The open-country zones' model kits (zonekit.js): one material for every zone.
  m.zkit = patch(Object.assign(new THREE.MeshStandardMaterial({ roughness: 1, metalness: 0 }), { defines: { HS_ZT: 1 } }), 'hs-zkit', shared, {
    uniforms: { uNoise: { value: tex.noise } },
    pars: KIT_PARS + ZKIT_PARS,
    vert: ZKIT_VERT,
    frag: [
      ['#include <map_fragment>', ZKIT_MAIN],
      ['#include <color_fragment>', ''],
      ['#include <roughnessmap_fragment>', 'float roughnessFactor = hsRough;'],
      ['#include <metalnessmap_fragment>', 'float metalnessFactor = hsMetal;'],
      ['#include <normal_fragment_maps>', '#include <normal_fragment_maps>\nnormal = normalize(normal + (viewMatrix * vec4(hsCN, 0.0)).xyz);'],
      ['#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += hsEmit;'],
      ['#include <lights_fragment_maps>', '#include <lights_fragment_maps>\n' + WALL_RADIANCE],
    ],
  });
  m.prop = patch(new THREE.MeshLambertMaterial({ vertexColors: true, emissive: 0xff7a30, emissiveIntensity: 0 }), 'hs-prop', shared);
  m.traffic = patch(new THREE.MeshLambertMaterial({ vertexColors: true }), 'hs-traffic', shared);
  m.skyline = new THREE.ShaderMaterial({
    vertexShader: SKYLINE_VERT, fragmentShader: SKYLINE_FRAG,
    uniforms: { uSkyK: { value: 1 }, map: { value: tex.skyline }, uNight: shared.uNight, uTime: shared.uTime, uSunCol: shared.uSunCol, uHzAway: shared.uHzAway, uHzHor: shared.uHzHor, uHzGlow: shared.uHzGlow, uHzCity: shared.uHzCity, uSunDirW: shared.uSunDirW },
    transparent: true, depthWrite: false, side: THREE.BackSide, fog: false,
  });
  return m;
}

// Tree kit materials (trees.js). Lambert with the kit's leaf atlas and its normal map, both
// faces drawn and the normal never flipped on the back face (the kit's leaf normals point out
// of the crown on both faces, so a crown lights as soft clumps). Per vertex `tk` (inner
// darkness, sway, leaf or wood, phase), per plant tkT (tint, shrub flag) and tkL (the street
// lamps' light: direction times strength, total strength). Kept from the code-built trees:
// sway in the wind (more in rain), darker when wet, the lamps' light at night and a low sun
// through the leaves. Coverage: alpha to coverage where the scene is multisampled (high),
// an alpha test elsewhere; alpha raised with the mip level so far crowns do not thin out,
// and leaf cards seen edge-on faded out. Levels of detail cross-fade by distance (vLod).
const TREE_VERT_PARS = /* glsl */`attribute vec4 tk, tkT, tkL;
uniform float uTime, uRain, uLodL, uLodB;
uniform vec3 uCamW;
uniform vec4 uLodR;
varying vec4 vTk, vTkL;
varying vec3 vTkT;
varying vec2 vLod;
`;
// where the plant stands, and which share of it this level draws: vLod.x the fraction of
// pixels from which it is in, vLod.y below which it is out (screen-door, see hsIGN)
const TREE_LOD = /* glsl */`
vec3 hsIp = (modelMatrix * vec4(instanceMatrix[3].xyz, 1.0)).xyz;
vTk = tk; vTkT = tkT.rgb; vTkL = tkL;
{
  float kd = tkT.a, d = distance(hsIp, uCamW);
  float R0 = mix(uLodR.x, uLodR.y, kd), R1 = mix(uLodR.z, uLodR.w, kd);
  float f0 = smoothstep(R0 * (1.0 - uLodB), R0 * (1.0 + uLodB), d), f1 = smoothstep(R1 * (1.0 - uLodB), R1 * (1.0 + uLodB), d);
  vLod = uLodL < 0.5 ? vec2(1.0, f0) : uLodL < 1.5 ? vec2(f0, f1) : vec2(f1, 0.0);
}
`;
// wind: the crown sways as one (amplitude in the kit's metres, before the plant's size), the
// cards flutter on their own phase
const TREE_SWAY = /* glsl */`
{
  float sw = tk.g, amp = 1.0 + 0.8 * uRain, ph = hsIp.x * 0.31 + hsIp.z * 0.17;
  transformed.x += sw * sw * 0.10 * amp * sin(uTime * 1.7 + ph);
  transformed.z += sw * sw * 0.07 * amp * sin(uTime * 1.3 + ph * 0.9 + 1.3);
  transformed += normal * (tk.b * sw * 0.03 * amp * sin(uTime * 6.0 + tk.a * 6.2832));
}
`;
const TREE_CULL = '#include <project_vertex>\nif (vLod.x <= 0.0 || vLod.y >= 1.0) gl_Position = vec4(0.0, 0.0, 2.0, 1.0);   // this level shows none of the plant';
const TREE_IGN = 'float hsIGN(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }\n';
const TREE_FRAG_PARS = /* glsl */`uniform vec3 uLamp, uSunCol;
uniform float uWetW;
varying vec4 vTk, vTkL;
varying vec3 vTkT;
varying vec2 vLod;
float hsA, hsTl;
` + TREE_IGN;
// Light on leaves: the sun wraps round to the far side of a card, a leaf lit from behind
// lets some of it through (the atlas's translucency), and inside the crown the shadow map's verdict is mostly left to the kit's own
// inner darkness (the cards shade each other there, and both together read as black).
const TREE_LAMBERT = 'float hsLift, hsWrap, hsTrans;\nfloat hsLiftS(float sh) { return mix(sh, 1.0, hsLift); }\n' + THREE.ShaderChunk.lights_lambert_pars_fragment.replace(
  'float dotNL = saturate( dot( geometryNormal, directLight.direction ) );',
  // wrapped, plus what comes through a leaf lit from behind (the atlas's translucency)
  'float hsNL = dot( geometryNormal, directLight.direction );\n  float dotNL = saturate( ( hsNL + hsWrap ) / ( 1.0 + hsWrap ) ) + hsTrans * saturate( - hsNL );');
const TREE_LIGHTS = (() => {
  const c = THREE.ShaderChunk.lights_fragment_begin, line = c.split('\n').find((l) => l.includes('getShadow( directionalShadowMap'));
  return line ? c.replace(line, line.replace('? getShadow(', '? hsLiftS( getShadow(').replace(') : 1.0;', ') ) : 1.0;')) : c;
})();
const TREE_ALPHA = /* glsl */`#include <map_fragment>
{
  // every derivative first, before anything is discarded
  vec2 tc = vMapUv * vec2(textureSize(map, 0)), tx = dFdx(tc), ty = dFdy(tc);      // (the atlas's own size: 1024 x 512 or 1024 x 1024)
  float mip = max(0.0, 0.5 * log2(max(max(dot(tx, tx), dot(ty, ty)), 1e-8)));
  vec3 gN = cross(dFdx(vHsW), dFdy(vHsW));
  float ef = abs(dot(gN, normalize(cameraPosition - vHsW))) / max(length(gN), 1e-12);
  float a = diffuseColor.a * (1.0 + 0.25 * mip) * mix(1.0, smoothstep(0.08, 0.25, ef), step(0.75, vTk.b));
#ifdef HS_A2C
  a = clamp((a - 0.5) / max(fwidth(a), 1e-4) + 0.5, 0.0, 1.0);
#else
  a = step(0.5, a);
#endif
  float hd = hsIGN(gl_FragCoord.xy);
  if (a < 0.01 || hd >= vLod.x || hd < vLod.y) discard;
  hsA = a; hsTl = 0.5;
}`;
const TREE_COLOR = /* glsl */`
hsLift = 0.8 * (1.0 - vTk.r) * step(0.75, vTk.b); hsWrap = 0.5 * step(0.75, vTk.b); hsTrans = 0.0;
diffuseColor.rgb *= vTkT * mix(1.0, vTk.r, 0.75);
diffuseColor.rgb *= 1.0 - (0.2 + 0.1 * (1.0 - vTk.b)) * uWetW;      // rain-soaked leaves, bark a little more
`;
const TREE_EMIT = /* glsl */`#include <emissivemap_fragment>
{
  // the street lamps' light, worked out per plant when the chunk was built: one mean
  // direction and its share of the total, a soft wrap since light comes through the leaves
  vec3 nW = inverseTransformDirection(normal, viewMatrix);
  float e = vTkL.w, ll = length(vTkL.xyz);
  float dl = ll > 1e-4 ? dot(nW, vTkL.xyz / ll) : 0.0;
  float lamp = min(1.6, e * (0.3 + 0.7 * mix(0.25, max(dl, -0.43), clamp(ll / max(e, 1e-4), 0.0, 1.0))));
  vec3 I = normalize(vHsW - cameraPosition);
  // a floor of sky light that the crown's own darkness and the shadow map cannot take away:
  // the sky's colour by day on the shaded side, the city's glow and the night sky after dark,
  // so a plant far from any lamp, or a conifer from its shaded side, is not a black hole
  vec3 fill = mix(uSkyZen, uHzHor, 0.5) * 0.22 * (1.0 - uNight) + (vec3(0.065, 0.072, 0.095) + uHzCity * 0.8) * uNight;
  totalEmissiveRadiance += diffuseColor.rgb * (uLamp * (lamp + 0.09) + fill * (0.6 + 0.4 * max(nW.y, 0.0))
    + uSunCol * (pow(max(dot(I, uSunDirW), 0.0), 6.0) * 1.2 * hsTl * vTk.b * (1.0 - uNight)));
}`;

function makeTreeMaterials(kit, shared, a2c) {
  const U = Object.assign({ uTime: shared.uTime, uRain: shared.uRain }, kit.uniforms);
  const defines = a2c ? { HS_A2C: 1 } : {};
  const lod = [0, 1].map((l) => patch(Object.assign(new THREE.MeshLambertMaterial({
    map: kit.tex.albedo, normalMap: kit.tex.normal, side: THREE.DoubleSide, alphaTest: 0.5, alphaToCoverage: a2c,
  }), { defines: Object.assign({}, defines) }), 'hs-tree', shared, {
    uniforms: Object.assign({ uLodL: { value: l } }, U),
    pars: TREE_FRAG_PARS,
    vert: [
      ['void main() {', TREE_VERT_PARS + 'void main() {'],
      ['#include <begin_vertex>', '#include <begin_vertex>\n' + TREE_LOD + TREE_SWAY],
      ['#include <project_vertex>', TREE_CULL],
    ],
    frag: [
      ['#include <map_fragment>', TREE_ALPHA],
      ['#include <color_fragment>', TREE_COLOR],
      ['#include <alphatest_fragment>', ''],
      ['#include <normal_fragment_begin>', /* glsl */`
float faceDirection = 1.0;          // never flipped: the kit's leaf normals face out of the crown on both sides
vec3 normal = normalize(vNormal);
mat3 tbn = getTangentFrame(-vViewPosition, normal, vNormalMapUv);
vec3 nonPerturbedNormal = normal;`],
      ['#include <normal_fragment_maps>', /* glsl */`{
  vec4 nt = texture2D(normalMap, vNormalMapUv);
  hsTl = nt.a;                        // the atlas keeps the leaves' translucency in alpha
  hsTrans = 0.8 * hsTl * step(0.75, vTk.b);
  vec3 mapN = nt.xyz * 2.0 - 1.0;
  mapN.xy *= mix(1.0, 0.6, vTk.b);
  normal = normalize(tbn * mapN);
}`],
      ['#include <emissivemap_fragment>', TREE_EMIT],
      ['#include <lights_lambert_pars_fragment>', TREE_LAMBERT],
      ['#include <lights_fragment_begin>', TREE_LIGHTS],
      ['#include <opaque_fragment>', '#include <opaque_fragment>\ngl_FragColor.a = hsA;    // OPAQUE set it to 1: alpha to coverage needs the real one'],
    ],
  }));
  // shadow casters: the same sway, cut-out and fade (alphaTest and map come from the material)
  const depth = [0, 1].map((l) => {
    const d = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
    d.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, U, { uLodL: { value: l } });
      sh.vertexShader = sh.vertexShader.replace('void main() {', TREE_VERT_PARS + 'void main() {')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\n' + TREE_LOD + TREE_SWAY)
        .replace('#include <project_vertex>', TREE_CULL);
      sh.fragmentShader = sh.fragmentShader.replace('void main() {', 'varying vec2 vLod;\n' + TREE_IGN + 'void main() {')
        .replace('#include <alphatest_fragment>', '#include <alphatest_fragment>\n{ float hd = hsIGN(gl_FragCoord.xy); if (hd >= vLod.x || hd < vLod.y) discard; }');
    };
    d.customProgramCacheKey = () => 'hs-tree-depth';
    return d;
  });
  // far cards: one quad per plant turned to the camera about the vertical, tilted no further;
  // its normal leans up (lit mostly from above, as the old far cards were)
  const imp = patch(Object.assign(new THREE.MeshLambertMaterial({
    map: kit.tex.imp, side: THREE.DoubleSide, alphaTest: 0.5, alphaToCoverage: a2c,
  }), { defines: Object.assign({}, defines) }), 'hs-tree-imp', shared, {
    uniforms: Object.assign({ uLodL: { value: 2 } }, U),
    pars: TREE_FRAG_PARS,
    vert: [
      ['void main() {', TREE_VERT_PARS + 'attribute vec4 tkR, tkS;\nvoid main() {'],
      ['#include <beginnormal_vertex>', /* glsl */`#include <beginnormal_vertex>
vec3 hsFw = uCamW - (modelMatrix * vec4(instanceMatrix[3].xyz, 1.0)).xyz;
hsFw.y = 0.0; hsFw = normalize(hsFw + vec3(1e-4, 0.0, 0.0));
objectNormal = normalize(vec3(0.0, 0.9, 0.0) + hsFw * 0.35);`],
      ['#include <begin_vertex>', '#include <begin_vertex>\ntransformed = vec3(hsFw.z, 0.0, -hsFw.x) * (position.x * tkS.x) + vec3(0.0, position.y * tkS.y + tkS.z, 0.0);\n' + TREE_LOD],
      ['#include <uv_vertex>', '#include <uv_vertex>\nvMapUv = tkR.xy + uv * tkR.zw;'],
      ['#include <project_vertex>', TREE_CULL],
    ],
    frag: [
      ['#include <map_fragment>', TREE_ALPHA],
      ['#include <color_fragment>', TREE_COLOR],
      ['#include <alphatest_fragment>', ''],
      ['#include <emissivemap_fragment>', TREE_EMIT],
      ['#include <lights_lambert_pars_fragment>', TREE_LAMBERT],
      ['#include <opaque_fragment>', '#include <opaque_fragment>\ngl_FragColor.a = hsA;'],
    ],
  });
  return { lod, depth, imp, all: [...lod, ...depth, imp] };
}

// Vertex capacity per batch kind, and which ones cast or receive shadows.
const BATCH = {
  road:  { max: 480,   recv: true },
  conc:  { max: 32000, cast: true, recv: true },     // (22000 until world pass 10: port chunks ran over and lost their roadside)
  yard:  { max: 9000,  cast: true, recv: true },     // the port's truck yards (conc material, a batch of their own)
  det:   { max: 16000, cast: true, recv: true },     // corridor detail (_corridor; conc material): rails, fences, conduits, doors, windsocks
  bldg:  { max: 30000, cast: 'bldg', ext: true },
  sign:  { max: 4800 },
  water: { max: 64,    recv: true },
  tRoad: { max: 240 },
  tWall: { max: 3600,  cast: true },
  tConc: { max: 9000 },
  tSign: { max: 400 },
  glowN: { max: 1600 },
  glowA: { max: 640 },
  glass: { max: 1600 },
  tcard: { max: 4800 },
  terr:  { max: 1400, idx: 2.6, cast: true, recv: true },      // the open-country zones' terrain (World._ground: 2 x 21 rings x 15 samples)
};
const BATCH_KEYS = Object.keys(BATCH);

// The occlusion pass redraws the scene with a normal material: additive light quads would
// read there as solid panels and darken whatever stands behind them. Draw nothing then.
function hideFromOverride(mesh) {
  let saved = Infinity;
  mesh.onBeforeRender = (r, scene, cam, geo) => { if (scene.overrideMaterial) { saved = geo.drawRange.count; geo.drawRange.count = 0; } };
  mesh.onAfterRender = (r, scene, cam, geo) => { if (saved !== Infinity) { geo.drawRange.count = saved; saved = Infinity; } };
}

class Batch {
  constructor(key, material, scene) {
    const max = BATCH[key].max;
    this.key = key; this.maxV = max; this.nv = 0; this.ni = 0; this.over = false;
    this.pos = new Float32Array(max * 3); this.nor = new Float32Array(max * 3);
    this.col = new Float32Array(max * 4); this.uv = new Float32Array(max * 2);
    this.idx = new Uint16Array(max * (BATCH[key].idx || 1.5));
    this.x0 = 0; this.y0 = 0; this.z0 = 0; this.x1 = 0; this.y1 = 0; this.z1 = 0;
    const g = this.geo = new THREE.BufferGeometry();
    // Each attribute keeps one range object and re-queues it, so a rebuild allocates nothing.
    const attr = (arr, n) => { const a = new THREE.BufferAttribute(arr, n); a.setUsage(THREE.DynamicDrawUsage); a.userData = { start: 0, count: 0 }; return a; };
    g.setAttribute('position', this.aPos = attr(this.pos, 3));
    g.setAttribute('normal', this.aNor = attr(this.nor, 3));
    g.setAttribute('color', this.aCol = attr(this.col, 4));
    g.setAttribute('uv', this.aUv = attr(this.uv, 2));
    g.setIndex(this.aIdx = attr(this.idx, 1));
    // buildings: (facade family, seed, roof height, base storey kind) per vertex
    this.ext = null;
    if (BATCH[key].ext) { this.ext = new Float32Array(max * 4); g.setAttribute('hsx', this.aExt = attr(this.ext, 4)); }
    g.boundingSphere = new THREE.Sphere();
    this.mesh = new THREE.Mesh(g, material);
    this.mesh.matrixAutoUpdate = false;
    this.mesh.visible = false;
    this.mesh.receiveShadow = !!BATCH[key].recv;
    if (key === 'glowN' || key === 'glowA') { this.mesh.renderOrder = 5; hideFromOverride(this.mesh); }
    if (key === 'sign' || key === 'tcard') hideFromOverride(this.mesh);        // alpha-cut trees would be solid cards there
    if (key === 'glass') { hideFromOverride(this.mesh); this.mesh.renderOrder = 2; }
    scene.add(this.mesh);
  }
  begin() {
    this.nv = 0; this.ni = 0; this.over = false;
    this.x0 = this.y0 = this.z0 = Infinity; this.x1 = this.y1 = this.z1 = -Infinity;
  }
  finish(oz) {
    if (this.nv === 0) { this.mesh.visible = false; return; }
    const g = this.geo;
    Batch.touch(this.aPos, this.nv * 3); Batch.touch(this.aNor, this.nv * 3);
    Batch.touch(this.aCol, this.nv * 4); Batch.touch(this.aUv, this.nv * 2);
    Batch.touch(this.aIdx, this.ni);
    if (this.ext) Batch.touch(this.aExt, this.nv * 4);
    g.setDrawRange(0, this.ni);
    const s = g.boundingSphere;
    s.center.set((this.x0 + this.x1) / 2, (this.y0 + this.y1) / 2, (this.z0 + this.z1) / 2);
    s.radius = 0.5 * Math.hypot(this.x1 - this.x0, this.y1 - this.y0, this.z1 - this.z0) + 4;
    this.mesh.matrix.makeTranslation(0, 0, oz);
    this.mesh.matrixWorldNeedsUpdate = true;
    this.mesh.visible = true;
  }
  static touch(a, count) {
    const r = a.userData;
    r.count = count;
    if (a.updateRanges.length === 0) a.updateRanges.push(r);
    a.needsUpdate = true;
  }
  dispose(scene) { scene.remove(this.mesh); this.geo.dispose(); }
}

// ---------------------------------------------------------------- geometry writer
// Module-level state: the batch being written, the chunk origin, and per-corner colours.

let B = null;
let OZ = 0;
const QC = new Float32Array(16);
const QX = new Float32Array(4);          // building attribute for the next quads (see bx)
function col(r, g, b, a = 0) { for (let i = 0; i < 16; i += 4) { QC[i] = r; QC[i + 1] = g; QC[i + 2] = b; QC[i + 3] = a; } }
function col3(c, a = 0, k = 1) { col(c[0] * k, c[1] * k, c[2] * k, a); }
function colc(i, r, g, b, a) { i *= 4; QC[i] = r; QC[i + 1] = g; QC[i + 2] = b; QC[i + 3] = a; }

function put(b, n, x, y, z, nx, ny, nz, u, v, ci) {
  const i3 = n * 3, i4 = n * 4, i2 = n * 2, c4 = ci * 4;
  z -= OZ;
  b.pos[i3] = x; b.pos[i3 + 1] = y; b.pos[i3 + 2] = z;
  b.nor[i3] = nx; b.nor[i3 + 1] = ny; b.nor[i3 + 2] = nz;
  b.col[i4] = QC[c4]; b.col[i4 + 1] = QC[c4 + 1]; b.col[i4 + 2] = QC[c4 + 2]; b.col[i4 + 3] = QC[c4 + 3];
  b.uv[i2] = u; b.uv[i2 + 1] = v;
  if (b.ext !== null) { const e = b.ext; e[i4] = QX[0]; e[i4 + 1] = QX[1]; e[i4 + 2] = QX[2]; e[i4 + 3] = QX[3]; }
  if (x < b.x0) b.x0 = x; if (x > b.x1) b.x1 = x;
  if (y < b.y0) b.y0 = y; if (y > b.y1) b.y1 = y;
  if (z < b.z0) b.z0 = z; if (z > b.z1) b.z1 = z;
}

// Flat quad p0..p3. The stored normal is the geometric one; (hx,hy,hz) only says which
// side is the front, so winding can never be wrong. UVs: p0(u0,v0) p1(u1,v0) p2(u1,v1) p3(u0,v1).
function quad(x0, y0, z0, x1, y1, z1, x2, y2, z2, x3, y3, z3, hx, hy, hz, u0, v0, u1, v1) {
  const b = B, n = b.nv;
  if (n + 4 > b.maxV) { b.over = true; return; }
  let ax = x1 - x0, ay = y1 - y0, az = z1 - z0, bx = x3 - x0, by = y3 - y0, bz = z3 - z0;
  let gx = ay * bz - az * by, gy = az * bx - ax * bz, gz = ax * by - ay * bx;
  let l = gx * gx + gy * gy + gz * gz;
  if (l < 1e-9) {
    if (ax * ax + ay * ay + az * az < 1e-9) { ax = x2 - x0; ay = y2 - y0; az = z2 - z0; }
    else { bx = x2 - x0; by = y2 - y0; bz = z2 - z0; }
    gx = ay * bz - az * by; gy = az * bx - ax * bz; gz = ax * by - ay * bx;
    l = gx * gx + gy * gy + gz * gz;
    if (l < 1e-9) return;
  }
  l = 1 / Math.sqrt(l); gx *= l; gy *= l; gz *= l;
  let flip = false;
  if (gx * hx + gy * hy + gz * hz < 0) { flip = true; gx = -gx; gy = -gy; gz = -gz; }
  put(b, n, x0, y0, z0, gx, gy, gz, u0, v0, 0);
  put(b, n + 1, x1, y1, z1, gx, gy, gz, u1, v0, 1);
  put(b, n + 2, x2, y2, z2, gx, gy, gz, u1, v1, 2);
  put(b, n + 3, x3, y3, z3, gx, gy, gz, u0, v1, 3);
  const i = b.ni, ix = b.idx;
  if (flip) { ix[i] = n; ix[i + 1] = n + 2; ix[i + 2] = n + 1; ix[i + 3] = n; ix[i + 4] = n + 3; ix[i + 5] = n + 2; }
  else { ix[i] = n; ix[i + 1] = n + 1; ix[i + 2] = n + 2; ix[i + 3] = n; ix[i + 4] = n + 2; ix[i + 5] = n + 3; }
  b.nv = n + 4; b.ni = i + 6;
}

// Glow-batch quad: the normal slot must stay zero (it is the billboard offset).
function gquad(x0, y0, z0, x1, y1, z1, x2, y2, z2, x3, y3, z3) {
  const b = B, n = b.nv;
  if (n + 4 > b.maxV) { b.over = true; return; }
  put(b, n, x0, y0, z0, 0, 0, 0, 0, 0, 0);
  put(b, n + 1, x1, y1, z1, 0, 0, 0, 1, 0, 1);
  put(b, n + 2, x2, y2, z2, 0, 0, 0, 1, 1, 2);
  put(b, n + 3, x3, y3, z3, 0, 0, 0, 0, 1, 3);
  const i = b.ni, ix = b.idx;
  ix[i] = n; ix[i + 1] = n + 1; ix[i + 2] = n + 2; ix[i + 3] = n; ix[i + 4] = n + 2; ix[i + 5] = n + 3;
  b.nv = n + 4; b.ni = i + 6;
}
// Glow-batch quad sampled at the centre of the glow texture: evenly lit, crisp edges (neon tubes).
function fquad(x0, y0, z0, x1, y1, z1, x2, y2, z2, x3, y3, z3) {
  const b = B, n = b.nv;
  if (n + 4 > b.maxV) { b.over = true; return; }
  put(b, n, x0, y0, z0, 0, 0, 0, 0.5, 0.5, 0);
  put(b, n + 1, x1, y1, z1, 0, 0, 0, 0.5, 0.5, 1);
  put(b, n + 2, x2, y2, z2, 0, 0, 0, 0.5, 0.5, 2);
  put(b, n + 3, x3, y3, z3, 0, 0, 0, 0.5, 0.5, 3);
  const i = b.ni, ix = b.idx;
  ix[i] = n; ix[i + 1] = n + 1; ix[i + 2] = n + 2; ix[i + 3] = n; ix[i + 4] = n + 2; ix[i + 5] = n + 3;
  b.nv = n + 4; b.ni = i + 6;
}
// Camera-facing glow. k is the minimum angular size factor (size never drops below size * distance * k).
function sprite(x, y, z, size, r, g, b_, k) {
  const b = B, n = b.nv, h = size / 2;
  if (n + 4 > b.maxV) { b.over = true; return; }
  col(r, g, b_, 1);
  put(b, n, x, y, z, -h, -h, k, 0, 0, 0);
  put(b, n + 1, x, y, z, h, -h, k, 1, 0, 0);
  put(b, n + 2, x, y, z, h, h, k, 1, 1, 0);
  put(b, n + 3, x, y, z, -h, h, k, 0, 1, 0);
  const i = b.ni, ix = b.idx;
  ix[i] = n; ix[i + 1] = n + 1; ix[i + 2] = n + 2; ix[i + 3] = n; ix[i + 4] = n + 2; ix[i + 5] = n + 3;
  b.nv = n + 4; b.ni = i + 6;
}
// Horizontal pool of light lying on a surface.
function decal(x, y, z, rx, rz, r, g, b_) {
  col(r, g, b_, 1);
  gquad(x - rx, y, z - rz, x + rx, y, z - rz, x + rx, y, z + rz, x - rx, y, z + rz);
}

// Box with optional yaw. su/sv are metres per texture repeat, (ou,ov) the UV origin.
// flags: 1 top, 2 bottom, 4 roof uses the single texel at (ou,ov) (facades: a blank wall texel).
function box(cx, y0, cz, sx, sy, sz, yaw, su, sv, ou, ov, flags) {
  const c = Math.cos(yaw), s = Math.sin(yaw), hx = sx / 2, hz = sz / 2, y1 = y0 + sy;
  const ax = hx * c, az = -hx * s, bx = hz * s, bz = hz * c;      // half extents along local x and z
  const x0 = cx - ax - bx, z0 = cz - az - bz;
  const x1 = cx + ax - bx, z1 = cz + az - bz;
  const x2 = cx + ax + bx, z2 = cz + az + bz;
  const x3 = cx - ax + bx, z3 = cz - az + bz;
  const v1 = ov + sy / sv, uw = sx / su, ud = sz / su;
  quad(x0, y0, z0, x1, y0, z1, x1, y1, z1, x0, y1, z0, -s, 0, -c, ou, ov, ou + uw, v1);
  quad(x1, y0, z1, x2, y0, z2, x2, y1, z2, x1, y1, z1, c, 0, -s, ou + 0.3125, ov, ou + 0.3125 + ud, v1);
  quad(x2, y0, z2, x3, y0, z3, x3, y1, z3, x2, y1, z2, s, 0, c, ou + 0.625, ov, ou + 0.625 + uw, v1);
  quad(x3, y0, z3, x0, y0, z0, x0, y1, z0, x3, y1, z3, -c, 0, s, ou + 0.9375, ov, ou + 0.9375 + ud, v1);
  if (flags & 1) {
    if (flags & 4) quad(x0, y1, z0, x1, y1, z1, x2, y1, z2, x3, y1, z3, 0, 1, 0, ou, ov, ou, ov);
    else quad(x0, y1, z0, x1, y1, z1, x2, y1, z2, x3, y1, z3, 0, 1, 0, 0, 0, uw, ud);
  }
  if (flags & 2) quad(x0, y0, z0, x1, y0, z1, x2, y0, z2, x3, y0, z3, 0, -1, 0, 0, 0, uw, ud);
}
const cbox = (cx, y0, cz, sx, sy, sz, yaw = 0, flags = 1) => box(cx, y0, cz, sx, sy, sz, yaw, 6, 6, 0, 0, flags);

// Building box: UVs in metres for the facade shader, u along each face (faces 128 apart),
// v up from street level starting at v0. flags: 1 top.
function bbox(cx, y0, cz, sx, sy, sz, yaw, v0, flags) {
  const c = Math.cos(yaw), s = Math.sin(yaw), hx = sx / 2, hz = sz / 2, y1 = y0 + sy, v1 = v0 + sy;
  const ax = hx * c, az = -hx * s, bx = hz * s, bz = hz * c;
  const x0 = cx - ax - bx, z0 = cz - az - bz, x1 = cx + ax - bx, z1 = cz + az - bz;
  const x2 = cx + ax + bx, z2 = cz + az + bz, x3 = cx - ax + bx, z3 = cz - az + bz;
  quad(x0, y0, z0, x1, y0, z1, x1, y1, z1, x0, y1, z0, -s, 0, -c, 0, v0, sx, v1);
  quad(x1, y0, z1, x2, y0, z2, x2, y1, z2, x1, y1, z1, c, 0, -s, 128, v0, 128 + sz, v1);
  quad(x2, y0, z2, x3, y0, z3, x3, y1, z3, x2, y1, z2, s, 0, c, 256, v0, 256 + sx, v1);
  quad(x3, y0, z3, x0, y0, z0, x0, y1, z0, x3, y1, z3, -c, 0, s, 384, v0, 384 + sz, v1);
  if (flags & 1) quad(x0, y1, z0, x1, y1, z1, x2, y1, z2, x3, y1, z3, 0, 1, 0, 0, 0, 1, 1);
}
const _bp = { x: 0, z: 0, set(x, y, z) { this.x = x; this.z = z; return this; } };

// ---------------------------------------------------------------- building writer
// Footprints are convex rings of 4 or 8 corners (a rectangle, or one with its corners cut
// back) in the same turning order as box(), so walls face out and u runs the same way.
const FX = new Float64Array(16), FZ = new Float64Array(16), GX = new Float64Array(16), GZ = new Float64Array(16);
let FN = 4, _fc = 1, _fs = 0, _fx = 0, _fz = 0;
let BAL_FACES = 0;                       // walls (bit per wall) whose balconies are geometry
function fpt(i, lx, lz) { FX[i] = _fx + lx * _fc + lz * _fs; FZ[i] = _fz - lx * _fs + lz * _fc; }
// Footprint w (local x, across the road) by d (local z, along it) round (cx, cz), corners
// cut back by ch, grown outward by g.
function footprint(cx, cz, w, d, yaw, ch, g) {
  _fc = Math.cos(yaw); _fs = Math.sin(yaw); _fx = cx; _fz = cz;
  const hx = w / 2 + g, hz = d / 2 + g;
  if (ch > 0) {
    const k = Math.min(ch + g * 0.4142, Math.min(hx, hz) * 0.8);
    fpt(0, -hx + k, -hz); fpt(1, hx - k, -hz); fpt(2, hx, -hz + k); fpt(3, hx, hz - k);
    fpt(4, hx - k, hz); fpt(5, -hx + k, hz); fpt(6, -hx, hz - k); fpt(7, -hx, -hz + k);
    FN = 8;
  } else {
    fpt(0, -hx, -hz); fpt(1, hx, -hz); fpt(2, hx, hz); fpt(3, -hx, hz);
    FN = 4;
  }
}
// Building attribute for the quads that follow (see the facade shader).
function bx(fam, seed, top, base) { QX[0] = fam; QX[1] = seed; QX[2] = top; QX[3] = base; }
function cap(y, s) {
  quad(FX[0], y, FZ[0], FX[1], y, FZ[1], FX[2], y, FZ[2], FX[3], y, FZ[3], 0, s, 0, 0, 0, 1, 1);
  if (FN === 8) {
    quad(FX[0], y, FZ[0], FX[3], y, FZ[3], FX[4], y, FZ[4], FX[7], y, FZ[7], 0, s, 0, 0, 0, 1, 1);
    quad(FX[4], y, FZ[4], FX[5], y, FZ[5], FX[6], y, FZ[6], FX[7], y, FZ[7], 0, s, 0, 0, 0, 1, 1);
  }
}
// Walls of the current footprint from y0 to y1 (v from v0). flags: 1 top cap, 2 bottom cap.
function prism(y0, y1, v0, flags) {
  const n = FN, v1 = v0 + (y1 - y0), q3 = QX[3];
  for (let i = 0; i < n; i++) {
    const j = i + 1 === n ? 0 : i + 1;
    const x0 = FX[i], z0 = FZ[i], x1 = FX[j], z1 = FZ[j], dx = x1 - x0, dz = z1 - z0;
    QX[3] = (BAL_FACES >> i) & 1 ? q3 + 10 : q3;
    quad(x0, y0, z0, x1, y0, z1, x1, y1, z1, x0, y1, z0, dz, 0, -dx, i * 128, v0, i * 128 + Math.hypot(dx, dz), v1);
  }
  QX[3] = q3;
  if (flags & 1) cap(y1, 1);
  if (flags & 2) cap(y0, -1);
}
// Parapet: the current footprint's outer walls, an inner face t thick, a coping on top.
function parapet(y0, y1, t, cx, cz, w, d, yaw, ch) {
  const n = FN;
  for (let i = 0; i < n; i++) { GX[i] = FX[i]; GZ[i] = FZ[i]; }
  prism(y0, y1, 0, 0);
  footprint(cx, cz, w, d, yaw, ch, -t);
  for (let i = 0; i < n; i++) {
    const j = i + 1 === n ? 0 : i + 1, dx = FX[j] - FX[i], dz = FZ[j] - FZ[i];
    quad(FX[j], y0, FZ[j], FX[i], y0, FZ[i], FX[i], y1, FZ[i], FX[j], y1, FZ[j], -dz, 0, dx, 0, 0, 1, 1);
    quad(GX[i], y1, GZ[i], GX[j], y1, GZ[j], FX[j], y1, FZ[j], FX[i], y1, FZ[i], 0, 1, 0, 0, 0, 1, 1);
  }
  for (let i = 0; i < n; i++) { FX[i] = GX[i]; FZ[i] = GZ[i]; }
}
// Box against wall i of the current footprint: along the wall from a to b (metres from its
// first corner), out from it d0..d1, y0..y1. No back face. Returns nothing; uses the wall frame.
function wallBox(i, a, b, d0, d1, y0, y1, bottom) {
  const j = i + 1 === FN ? 0 : i + 1, dx = FX[j] - FX[i], dz = FZ[j] - FZ[i], L = Math.hypot(dx, dz);
  const tx = dx / L, tz = dz / L, nx = tz, nz = -tx;
  const ax = FX[i] + tx * a, az = FZ[i] + tz * a, bxp = FX[i] + tx * b, bzp = FZ[i] + tz * b;
  const x0 = ax + nx * d0, z0 = az + nz * d0, x1 = bxp + nx * d0, z1 = bzp + nz * d0;
  const x2 = bxp + nx * d1, z2 = bzp + nz * d1, x3 = ax + nx * d1, z3 = az + nz * d1;
  const u0 = i * 128 + a, u1 = i * 128 + b;
  quad(x3, y0, z3, x2, y0, z2, x2, y1, z2, x3, y1, z3, nx, 0, nz, u0, y0 - VB, u1, y1 - VB);          // front
  quad(x0, y0, z0, x3, y0, z3, x3, y1, z3, x0, y1, z0, -tx, 0, -tz, u0, y0 - VB, u0 + d1 - d0, y1 - VB);  // ends
  quad(x2, y0, z2, x1, y0, z1, x1, y1, z1, x2, y1, z2, tx, 0, tz, u1, y0 - VB, u1 + d1 - d0, y1 - VB);
  quad(x0, y1, z0, x1, y1, z1, x2, y1, z2, x3, y1, z3, 0, 1, 0, 0, 0, 1, 1);
  if (bottom) quad(x0, y0, z0, x1, y0, z1, x2, y0, z2, x3, y0, z3, 0, -1, 0, 0, 0, 1, 1);
}
// Length of wall i of the current footprint.
function wallLen(i) { const j = i + 1 === FN ? 0 : i + 1; return Math.hypot(FX[j] - FX[i], FZ[j] - FZ[i]); }
let VB = 0;                              // world y of v = 0 for the building being written
// Seeded generator for one building (no closure per building)
let BS = 1;
function brnd() {
  BS = (BS + 0x6D2B79F5) >>> 0;
  let t = BS;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const snapB = (v, bay, min) => Math.max(min * bay, Math.round(v / bay) * bay);
const baseHt = (k) => (k === 2 ? 7.0 : k > 0 ? 4.4 : 0);
// Palettes by family (linear)
const PAL = [
  [lin(0x9fa8ad), lin(0x23272b), lin(0xc8ccd0), lin(0x3a4046)],                        // 0 mullions
  [lin(0xe6e1d8), lin(0xd4c9b8), lin(0xcfd2d4), lin(0xb7a48c), lin(0xdcd6cb)],          // 1 precast
  [lin(0xc9b8a0), lin(0xb7a48c), lin(0xd8cdb8)],                                        // 2 brick trims
  [lin(0x9aa0a8), lin(0x8794a8), lin(0xc9ccd0), lin(0x5d646e), lin(0xd8d6d0)],          // 3 metal panels
  [lin(0xc9c5bf), lin(0xa9b3c4), lin(0x9aa0a8), lin(0xefe9df), lin(0xb7a48c)],          // 4 cladding
  [lin(0x9fa8ad), lin(0x23272b), lin(0xc8ccd0)],                                        // 5 fins
  [lin(0x9c9890), lin(0x8a8781), lin(0xa9a49a), lin(0xb2ada3)],                        // 6 brutalist
  [lin(0x8c8e90), lin(0xb5b4b0)],                                                       // 7 plant
  [lin(0xe9e2d4), lin(0xd9c7a8), lin(0xc8d0d4), lin(0xe3cfc0), lin(0xb9c4b0), lin(0xf0ece4), lin(0xd4b29e)],   // 8 render
];
const CAR_COLS = [lin(0xd9dde2), lin(0x8d939c), lin(0x2a2d33), lin(0x15171a), lin(0xf2f0ea), lin(0x9c1f1a), lin(0x1d3f8f), lin(0x24553a), lin(0xc7a23a), lin(0x6b6f75)];
const AWNING = [lin(0x7a1d18), lin(0x1f4d33), lin(0x1d2f55), lin(0xb07a22), lin(0x5b5e62), lin(0x6d2440)];

// Four-sided prism from p0 to p1. wa and wb are half sizes; `taper` scales them at p1.
// For near-vertical beams wa runs along z and wb along x; for horizontal ones wa is the
// horizontal half width and wb the vertical one.
function beam(x0, y0, z0, x1, y1, z1, wa, wb, taper = 1) {
  let dx = x1 - x0, dy = y1 - y0, dz = z1 - z0;
  const len = Math.hypot(dx, dy, dz);
  if (len < 1e-4) return;
  dx /= len; dy /= len; dz /= len;
  let ax, ay, az;
  if (dy > 0.9 || dy < -0.9) { ax = 0; ay = dz; az = -dy; }      // d x (1,0,0)
  else { ax = -dz; ay = 0; az = dx; }                            // d x (0,1,0)
  let l = 1 / Math.hypot(ax, ay, az); ax *= l; ay *= l; az *= l;
  const bx = dy * az - dz * ay, by = dz * ax - dx * az, bz = dx * ay - dy * ax;
  const wa1 = wa * taper, wb1 = wb * taper, ul = len / 6;
  for (let k = 0; k < 4; k++) {
    // corners in order (+a+b) (-a+b) (-a-b) (+a-b)
    const sa0 = (k === 0 || k === 3) ? 1 : -1, sb0 = k < 2 ? 1 : -1;
    const k2 = (k + 1) & 3, sa1 = (k2 === 0 || k2 === 3) ? 1 : -1, sb1 = k2 < 2 ? 1 : -1;
    const hx = (sa0 + sa1) * ax + (sb0 + sb1) * bx, hy = (sa0 + sa1) * ay + (sb0 + sb1) * by, hz = (sa0 + sa1) * az + (sb0 + sb1) * bz;
    quad(
      x0 + sa0 * wa * ax + sb0 * wb * bx, y0 + sa0 * wa * ay + sb0 * wb * by, z0 + sa0 * wa * az + sb0 * wb * bz,
      x0 + sa1 * wa * ax + sb1 * wb * bx, y0 + sa1 * wa * ay + sb1 * wb * by, z0 + sa1 * wa * az + sb1 * wb * bz,
      x1 + sa1 * wa1 * ax + sb1 * wb1 * bx, y1 + sa1 * wa1 * ay + sb1 * wb1 * by, z1 + sa1 * wa1 * az + sb1 * wb1 * bz,
      x1 + sa0 * wa1 * ax + sb0 * wb1 * bx, y1 + sa0 * wa1 * ay + sb0 * wb1 * by, z1 + sa0 * wa1 * az + sb0 * wb1 * bz,
      hx, hy, hz, 0, 0, 0.3, ul);
  }
}

// Round tube from p0 to p1 with smooth normals (it reads as round at any distance, where a
// four-sided beam reads as a bare prism): an elliptical section, wa across and wb up (both
// times taper at p1), n sides. Ends open; cap them with a disc where they show.
function tube(x0, y0, z0, x1, y1, z1, wa, wb, taper = 1, n = 8) {
  const b = B;
  if (b.nv + n * 4 > b.maxV) { b.over = true; return; }
  let dx = x1 - x0, dy = y1 - y0, dz = z1 - z0;
  const len = Math.hypot(dx, dy, dz);
  if (len < 1e-4) return;
  dx /= len; dy /= len; dz /= len;
  let ax, ay, az;
  if (dy > 0.9 || dy < -0.9) { ax = 1; ay = 0; az = 0; }
  else { ax = -dz; ay = 0; az = dx; }
  let l = 1 / Math.hypot(ax, ay, az); ax *= l; ay *= l; az *= l;
  // b = a x d (the winding below relies on it); on a level tube turned so b points up
  let bx = ay * dz - az * dy, by = az * dx - ax * dz, bz = ax * dy - ay * dx;
  if (by < 0) { ax = -ax; ay = -ay; az = -az; bx = -bx; by = -by; bz = -bz; }
  const ul = len / 6;
  for (let i = 0; i < n; i++) {
    const n0 = b.nv;
    for (let k = 0; k < 4; k++) {
      const j = k === 0 || k === 3 ? i : i + 1, e = k < 2 ? 0 : 1;
      const t = j / n * Math.PI * 2, c = Math.cos(t), s_ = Math.sin(t), sc = e ? taper : 1;
      const ox = (ax * c * wa + bx * s_ * wb) * sc, oy = (ay * c * wa + by * s_ * wb) * sc, oz = (az * c * wa + bz * s_ * wb) * sc;
      let nx = ax * c / wa + bx * s_ / wb, ny = ay * c / wa + by * s_ / wb, nz = az * c / wa + bz * s_ / wb;
      const nl = 1 / Math.hypot(nx, ny, nz);
      put(b, n0 + k, (e ? x1 : x0) + ox, (e ? y1 : y0) + oy, (e ? z1 : z0) + oz, nx * nl, ny * nl, nz * nl, j / n, e * ul, k);
    }
    // wind outward: (p1 - p0) x (p3 - p0) along the outward normal at this side
    const i0 = b.ni, ix = b.idx;
    ix[i0] = n0; ix[i0 + 1] = n0 + 2; ix[i0 + 2] = n0 + 1; ix[i0 + 3] = n0; ix[i0 + 4] = n0 + 3; ix[i0 + 5] = n0 + 2;
    b.nv = n0 + 4; b.ni = i0 + 6;
  }
}
// Flat disc closing a tube end at p facing (hx,hy,hz): a fan of quads.
function disc(x, y, z, r, hx, hy, hz, n = 8, rb = r) {
  let ax, ay, az;
  if (hy > 0.9 || hy < -0.9) { ax = 1; ay = 0; az = 0; } else { ax = -hz; ay = 0; az = hx; }
  let l = 1 / Math.hypot(ax, ay, az); ax *= l; ay *= l; az *= l;
  const bx = ay * hz - az * hy, by = az * hx - ax * hz, bz = ax * hy - ay * hx;
  const P = (j) => { const t = j / n * Math.PI * 2, c = Math.cos(t) * r, s_ = Math.sin(t) * rb; return [x + ax * c + bx * s_, y + ay * c + by * s_, z + az * c + bz * s_]; };
  for (let j = 1; j < n - 1; j += 2) {
    const p0 = P(0), p1 = P(j), p2 = P(j + 1), p3 = P(Math.min(j + 2, n - 1));
    quad(p0[0], p0[1], p0[2], p1[0], p1[1], p1[2], p2[0], p2[1], p2[2], p3[0], p3[1], p3[2], hx, hy, hz, 0, 0, 0.2, 0.2);
  }
}

// Eight-sided tank or silo.
function cyl(cx, y0, cz, r, h) {
  const y1 = y0 + h;
  for (let i = 0; i < 8; i++) {
    const a0 = i * Math.PI / 4, a1 = (i + 1) * Math.PI / 4, am = (a0 + a1) / 2;
    quad(cx + Math.cos(a0) * r, y0, cz + Math.sin(a0) * r, cx + Math.cos(a1) * r, y0, cz + Math.sin(a1) * r,
      cx + Math.cos(a1) * r, y1, cz + Math.sin(a1) * r, cx + Math.cos(a0) * r, y1, cz + Math.sin(a0) * r,
      Math.cos(am), 0, Math.sin(am), i * 0.4, 0, i * 0.4 + 0.4, h / 6);
  }
  const px = (i) => cx + Math.cos(i * Math.PI / 4) * r, pz = (i) => cz + Math.sin(i * Math.PI / 4) * r;
  for (let i = 1; i < 6; i += 2) quad(px(0), y1, pz(0), px(i), y1, pz(i), px(i + 1), y1, pz(i + 1), px(i + 2), y1, pz(i + 2), 0, 1, 0, 0, 0, 1, 1);
}

// Eight-sided cylinder lying along the road (z0..z1), and an end cap facing nz.
function hcyl(cx, cy, z0, z1, r) {
  for (let i = 0; i < 8; i++) {
    const a0 = i * Math.PI / 4, a1 = a0 + Math.PI / 4, am = a0 + Math.PI / 8;
    const x0 = cx + Math.cos(a0) * r, y0 = cy + Math.sin(a0) * r, x1 = cx + Math.cos(a1) * r, y1 = cy + Math.sin(a1) * r;
    quad(x0, y0, z0, x1, y1, z0, x1, y1, z1, x0, y0, z1, Math.cos(am), Math.sin(am), 0, 0.4, 0.4, 0.42, 0.42);
  }
}
function hcap(cx, cy, z, r, nz) {
  const px = (i) => cx + Math.cos(i * Math.PI / 4) * r, py = (i) => cy + Math.sin(i * Math.PI / 4) * r;
  for (let i = 1; i < 6; i += 2) quad(px(0), py(0), z, px(i), py(i), z, px(i + 1), py(i + 1), z, px(i + 2), py(i + 2), z, 0, 0, nz, 0.4, 0.4, 0.42, 0.42);
}

// Wheel: an eight-sided tyre lying along the road from z0 to z1, closed at z1; and a disc in
// the plane z (facing s along z), the hub.
function rcyl(cx, cy, z0, z1, r) {
  for (let i = 0; i < 8; i++) {
    const a0 = i * Math.PI / 4 + Math.PI / 8, a1 = a0 + Math.PI / 4, am = a0 + Math.PI / 8;
    quad(cx + Math.cos(a0) * r, cy + Math.sin(a0) * r, z0, cx + Math.cos(a1) * r, cy + Math.sin(a1) * r, z0,
      cx + Math.cos(a1) * r, cy + Math.sin(a1) * r, z1, cx + Math.cos(a0) * r, cy + Math.sin(a0) * r, z1, Math.cos(am), Math.sin(am), 0, 0, 0, 0, 0);
  }
  const px = (i) => cx + Math.cos(i * Math.PI / 4 + Math.PI / 8) * r, py = (i) => cy + Math.sin(i * Math.PI / 4 + Math.PI / 8) * r;
  for (let i = 1; i < 6; i += 2) quad(px(0), py(0), z1, px(i), py(i), z1, px(i + 1), py(i + 1), z1, px(i + 2), py(i + 2), z1, 0, 0, z1 > z0 ? 1 : -1, 0, 0, 0, 0);
}
function rdisc(cx, cy, z, r, s) {
  const px = (i) => cx + Math.cos(i * Math.PI / 4) * r, py = (i) => cy + Math.sin(i * Math.PI / 4) * r;
  for (let i = 1; i < 6; i += 2) quad(px(0), py(0), z, px(i), py(i), z, px(i + 1), py(i + 1), z, px(i + 2), py(i + 2), z, 0, 0, s, 0, 0, 0, 0);
}
// Twelve-sided cylinder along the road, a disc closing it (facing nz) and a flat ring.
const TC12 = Array.from({ length: 13 }, (_, i) => [Math.cos(i * Math.PI / 6), Math.sin(i * Math.PI / 6)]);
function tcyl(cx, cy, z0, z1, r) {
  for (let i = 0; i < 12; i++) {
    const [c0, s0] = TC12[i], [c1, s1] = TC12[i + 1];
    quad(cx + c0 * r, cy + s0 * r, z0, cx + c1 * r, cy + s1 * r, z0, cx + c1 * r, cy + s1 * r, z1, cx + c0 * r, cy + s0 * r, z1, c0 + c1, s0 + s1, 0, 0, 0, 0, 0);
  }
}
function tcap(cx, cy, z, r, nz) {
  for (let i = 0; i < 12; i += 2) {
    const [c0, s0] = TC12[i], [c1, s1] = TC12[i + 1], [c2, s2] = TC12[i + 2];
    quad(cx, cy, z, cx + c0 * r, cy + s0 * r, z, cx + c1 * r, cy + s1 * r, z, cx + c2 * r, cy + s2 * r, z, 0, 0, nz, 0, 0, 0, 0);
  }
}
function tring(cx, cy, z, r0, r1, nz) {
  for (let i = 0; i < 12; i++) {
    const [c0, s0] = TC12[i], [c1, s1] = TC12[i + 1];
    quad(cx + c0 * r0, cy + s0 * r0, z, cx + c1 * r0, cy + s1 * r0, z, cx + c1 * r1, cy + s1 * r1, z, cx + c0 * r1, cy + s0 * r1, z, 0, 0, nz, 0, 0, 0, 0);
  }
}
// Horizontal rectangle w across, from za to zb along the road (turned by yaw) round (x, z),
// facing up (ny 1) or down (-1).
function hrect(x, y, z, w, za, zb, yaw, ny) {
  const c = Math.cos(yaw), s = Math.sin(yaw), ax = w / 2 * c, az = -w / 2 * s;
  quad(x - ax + za * s, y, z - az + za * c, x + ax + za * s, y, z + az + za * c, x + ax + zb * s, y, z + az + zb * c, x - ax + zb * s, y, z - az + zb * c, 0, ny, 0, 0, 0, 0, 0);
}
// A panel on a tunnel wall: wall face at x = xw on side s (it faces -s), from z + za to z + zb,
// heights y + va to y + vb, standing d out from the wall (front and its four edges).
function wallPanel(xw, y, z, s, za, zb, va, vb, d) {
  const xf = xw - s * d;
  quad(xf, y + va, z + za, xf, y + va, z + zb, xf, y + vb, z + zb, xf, y + vb, z + za, -s, 0, 0, 0, 0, 0, 0);
  quad(xw, y + vb, z + za, xf, y + vb, z + za, xf, y + vb, z + zb, xw, y + vb, z + zb, 0, 1, 0, 0, 0, 0, 0);
  quad(xw, y + va, z + za, xf, y + va, z + za, xf, y + va, z + zb, xw, y + va, z + zb, 0, -1, 0, 0, 0, 0, 0);
  quad(xw, y + va, z + za, xf, y + va, z + za, xf, y + vb, z + za, xw, y + vb, z + za, 0, 0, -1, 0, 0, 0, 0);
  quad(xw, y + va, z + zb, xf, y + va, z + zb, xf, y + vb, z + zb, xw, y + vb, z + zb, 0, 0, 1, 0, 0, 0, 0);
}
// Tunnel light table: the luminaire light (as TUN_GLSL's hsTunE times its gain) on the three
// surfaces that fill the screen, worked out once here instead of per pixel: x the place across
// (64 texels each: the road by |u| from the centreline, the walls by height, the arch by its
// angle from the springing to the crown) for fittings 1.6 m long, then the same for 3.2 m (the
// threshold zone by day); y the position along the road, z mod 6 (48 rows, repeating). Stored
// as sqrt(E / 16) in one byte.
function tunE(u, v, z, nx, ny, L) {
  let E = 0;
  for (let r = 0; r < 2; r++) {
    const s = r ? 1 : -1, vx = u - s * TUN_LU, vy = v - TUN_LV, r2 = vx * vx + vy * vy + 0.3, ir = 1 / Math.sqrt(r2);
    const fe = Math.max(0, Math.min(1, 0.3 + 0.7 * (vx * ir * -s * 0.42 + vy * ir * -0.91)));
    const nd = -(nx * vx + ny * vy);
    let e = 0;
    const kc = Math.floor((z - 3) / 6 + 0.5);
    for (let k = -12; k <= 12; k++) {
      const zc = 3 + (kc + k) * 6, t0 = zc - L / 2 - z, t1 = zc + L / 2 - z;
      e += nd / r2 * (t1 / Math.sqrt(r2 + t1 * t1) - t0 / Math.sqrt(r2 + t0 * t0));
    }
    const tR = 3 + (kc + 12.5) * 6 - z, tL = 3 + (kc - 12.5) * 6 - z;
    e += L / 6 * nd / r2 * (2 - tR / Math.sqrt(r2 + tR * tR) + tL / Math.sqrt(r2 + tL * tL));
    E += Math.max(e, 0) * fe;
  }
  return E * TUN_GAIN;
}
function makeTunnelLUT() {
  const NX = TUN_LUT_N * 6, NZ = TUN_LUT_Z, data = new Uint8Array(NX * NZ);
  for (let iz = 0; iz < NZ; iz++) {
    const z = (iz + 0.5) / NZ * 6;
    for (let l = 0; l < 2; l++) {
      const L = l ? 3.2 : 1.6;
      for (let i = 0; i < TUN_LUT_N; i++) {
        const t = (i + 0.5) / TUN_LUT_N;
        const ER = tunE(t * W, 0, z, 0, 1, L);                                          // road
        const EW = tunE(TUN_HW - TUN_PD, TUN_WK + t * (TUN_WALL_H - TUN_WK), z, -1, 0, L);   // left wall
        const a = t * Math.PI / 2, u = TUN_HW * Math.cos(a), v = TUN_WALL_H + TUN_RISE * Math.sin(a);
        const gu = u / (TUN_HW * TUN_HW), gv = (v - TUN_WALL_H) / (TUN_RISE * TUN_RISE), gl = Math.hypot(gu, gv) || 1;
        const EA = tunE(u, v, z, -gu / gl, -gv / gl, L);                                 // arch, left half
        const o = iz * NX + l * TUN_LUT_N * 3 + i;
        data[o] = Math.round(255 * Math.sqrt(Math.min(1, ER / 16)));
        data[o + TUN_LUT_N] = Math.round(255 * Math.sqrt(Math.min(1, EW / 16)));
        data[o + 2 * TUN_LUT_N] = Math.round(255 * Math.sqrt(Math.min(1, EA / 16)));
      }
    }
  }
  const t = new THREE.DataTexture(data, NX, NZ, THREE.RedFormat, THREE.UnsignedByteType);
  t.wrapS = THREE.ClampToEdgeWrapping; t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearFilter; t.generateMipmaps = false;
  t.needsUpdate = true;
  return t;
}

// A frame round an opening in a wall at x = xw that faces -X: from y0 to y1, z0 to z1, standing
// d out; side posts w wide, a head t deep (a dock shelter, a door frame).
function wallBoxX(xw, y0, y1, z0, z1, d, w, t) {
  const xf = xw - d;
  const bx3 = (za, zb, ya, yb) => {
    quad(xf, ya, za, xf, ya, zb, xf, yb, zb, xf, yb, za, -1, 0, 0, 0, 0, 1, 1);
    quad(xw, ya, za, xf, ya, za, xf, yb, za, xw, yb, za, 0, 0, -1, 0, 0, 1, 1);
    quad(xw, ya, zb, xf, ya, zb, xf, yb, zb, xw, yb, zb, 0, 0, 1, 0, 0, 1, 1);
    quad(xw, yb, za, xf, yb, za, xf, yb, zb, xw, yb, zb, 0, 1, 0, 0, 0, 1, 1);
  };
  bx3(z0, z0 + w, y0, y1); bx3(z1 - w, z1, y0, y1);
  bx3(z0 + w, z1 - w, y1 - t, y1);
  quad(xw, y1 - t, z0 + w, xf, y1 - t, z0 + w, xf, y1 - t, z1 - w, xw, y1 - t, z1 - w, 0, -1, 0, 0, 0, 1, 1);
}

// Atlas cell of the tunnel signs (makeTunnelSigns): 0..7 squares in the top row, 8..12 the
// wide distance plates below. [u0, v0, u1, v1]
function tunCell(cell) {
  if (cell < 8) return [cell / 8, 0.75, (cell + 1) / 8, 1];
  const p = cell - 8, row = p < 4 ? 1 : 2, c = p < 4 ? p : p - 4;
  return [c / 4, 1 - (row + 1) / 4, (c + 1) / 4, 1 - row / 4];
}
// Tunnel sign facing -z (toward the driver), w by h round (cx, cy), lit at k.
function tsQuad(cx, cy, z, w, h, cell, k) {
  const [u0, v0, u1, v1] = tunCell(cell);
  col(k, k, k, 1);
  quad(cx + w / 2, cy - h / 2, z, cx - w / 2, cy - h / 2, z, cx - w / 2, cy + h / 2, z, cx + w / 2, cy + h / 2, z, 0, 0, -1, u0, v0, u1, v1);
}
// A sign standing out from the wall: faces both ways along the road, t either side of z.
function flagSign(x, cy, z, w, h, t, cell) {
  tsQuad(x, cy, z - t, w, h, cell, 1.5);
  const [u0, v0, u1, v1] = tunCell(cell);
  quad(x - w / 2, cy - h / 2, z + t, x + w / 2, cy - h / 2, z + t, x + w / 2, cy + h / 2, z + t, x - w / 2, cy + h / 2, z + t, 0, 0, 1, u0, v0, u1, v1);
}
// Write each vertex's cross-section position (X offset from the centreline, height over the
// road) into its uv, for the tunnel light. Linear between the chunk's rings (a few mm off the
// true curve at most), carried on past its ends.
function tunSection(b, z0) {
  const pos = b.pos, uv = b.uv;
  for (let i = 0; i < b.nv; i++) {
    const z = pos[i * 3 + 2] + z0;
    const f = (z - z0) / SEG, j = Math.max(0, Math.min(RINGS - 2, Math.floor(f))), t = f - j;
    uv[i * 2] = pos[i * 3] - (RX[j] + (RX[j + 1] - RX[j]) * t);
    uv[i * 2 + 1] = pos[i * 3 + 1] - (RY[j] + (RY[j + 1] - RY[j]) * t);
  }
}

// Per-ring scratch for the chunk being built.
const RX = new Float64Array(RINGS), RY = new Float64Array(RINGS), RZ = new Float64Array(RINGS);
const RD = new Float32Array(RINGS);     // ground height relative to the road (negative: road is elevated)
const RO = new Float32Array(RINGS);     // 1 where the deck is closed underneath, 0 over open water
const RGR = new Float32Array(RINGS), RGG = new Float32Array(RINGS), RGB = new Float32Array(RINGS);
const RST = new Float32Array(RINGS);    // ground style for the concrete shader (kind 4): 0 town, 0.25 country, 0.5 port
const GSTYLE = { city: 0, trench: 0, bridge: 0, tunnel: 0.25, port: 0.5 };
for (const id in ZONE_DEFS) GSTYLE[id] = ZONE_DEFS[id].style;     // the open-country zones: 1.0 .. 1.8 (js/zones/)
// Terrain beyond the barriers (js/zones/): heights over the road at PROFILE_U metres out, per
// ring and side (filled by World._prof; the legacy kinds are flat at their ground level)
const NPU = PROFILE_U.length;
const TH = [new Float32Array(RINGS * NPU), new Float32Array(RINGS * NPU)];   // [right, left]
const _H = new Float32Array(NPU), _H2 = new Float32Array(NPU);
const GLR = new Float32Array(RINGS);    // lamp light from the lamps at z = 0 mod 40
const GLM = new Float32Array(RINGS);    // lamp light from the lamps at z = 20 mod 40
const RGL = new Float32Array(RINGS), RSL = new Float32Array(RINGS);   // road shader: lamp gate, 0.5 + slope
const PK = 20;                          // profile points per ring
const PU = new Float32Array(RINGS * PK), PV = new Float32Array(RINGS * PK);

let UVS = 1;                            // texture repeats per 6 m for edge()
let KADD = 0;                           // added to edge()'s vertex alpha: 10 makes it cast concrete (kind 5), 12 a precast barrier (kind 6)
let BARF = -1;                          // edge() on a barrier: its face (0 the traffic side, 1 the top, 2 the back), so uv.x = height + 2 face + 6 BARID
let BARID = 0;                          // which barrier (0 our right, 1 our median, 2 the oncoming median, 3 the oncoming outer)
let WALLUV = false;                     // edge() on a retaining wall or fascia (kind 7): uv = (height over the road, the wall top at that ring)

// Outputs of World._groundAt
let G_D = 0, G_O = 1, G_R = 0, G_G = 0, G_B = 0;

// Extrude one profile edge (point kA to point kB) along the chunk.
// wall = 1: the front side depends on whether the road is sunken or elevated at that ring.
function edge(kA, kB, hu, hv, wall, sign, cA, cB, glA, glB, RG) {
  for (let j = 0; j < RINGS - 1; j++) {
    const a0 = j * PK + kA, b0 = j * PK + kB, a1 = a0 + PK, b1 = b0 + PK;
    const uA0 = PU[a0], vA0 = PV[a0], uB0 = PU[b0], vB0 = PV[b0];
    const uA1 = PU[a1], vA1 = PV[a1], uB1 = PU[b1], vB1 = PV[b1];
    if (uA0 === uB0 && vA0 === vB0 && uA1 === uB1 && vA1 === vB1) continue;
    const g0 = RG ? RG[j] : 0, g1 = RG ? RG[j + 1] : 0;
    colc(0, cA[0], cA[1], cA[2], glA * g0 + KADD); colc(1, cB[0], cB[1], cB[2], glB * g0 + KADD);
    colc(2, cB[0], cB[1], cB[2], glB * g1 + KADD); colc(3, cA[0], cA[1], cA[2], glA * g1 + KADD);
    let hx = hu, hy = hv;
    if (wall) { if (RD[j] > 0) { hx = -sign; hy = 0.3; } else { hx = sign; hy = 0; } }
    const sA = BARF >= 0 ? vA0 + 2 * BARF + 6 * BARID : WALLUV ? vA0 : (Math.abs(uA0) + vA0) / 6 * UVS, sB = BARF >= 0 ? vB0 + 2 * BARF + 6 * BARID : WALLUV ? vB0 : (Math.abs(uB0) + vB0) / 6 * UVS;
    quad(RX[j] + uA0, RY[j] + vA0, RZ[j], RX[j] + uB0, RY[j] + vB0, RZ[j],
      RX[j + 1] + uB1, RY[j + 1] + vB1, RZ[j + 1], RX[j + 1] + uA1, RY[j + 1] + vA1, RZ[j + 1],
      hx, hy, 0, sA, WALLUV ? vB0 : j * UVS, sB, WALLUV ? vB1 : (j + 1) * UVS);
  }
}

// Fill profile points k..k+5 for everything outside a deck edge at |u| = u0.
function outerProfile(j, k, u0, sign) {
  const d = RD[j], o = j * PK + k;
  if (d > 0) {
    const par = 0.9 * smooth01(d / 2), shelf = 0.8 * Math.min(1, d), top = d + par;
    const uw = u0 + shelf + 0.3 * top;
    PU[o] = sign * (u0 + shelf); PV[o] = 0;
    PU[o + 1] = sign * uw; PV[o + 1] = top;
    PU[o + 2] = sign * (uw + 0.45); PV[o + 2] = top;
    PU[o + 3] = sign * (uw + 0.45); PV[o + 3] = d;
    PU[o + 4] = sign * (uw + 0.45); PV[o + 4] = d;
  } else {
    const fb = Math.max(d, -1.8), db = fb + (d - fb) * RO[j];
    PU[o] = sign * u0; PV[o] = 0;
    PU[o + 1] = sign * u0; PV[o + 1] = fb;
    PU[o + 2] = sign * u0; PV[o + 2] = fb;
    PU[o + 3] = sign * u0; PV[o + 3] = db;
    PU[o + 4] = sign * u0; PV[o + 4] = d;
  }
  PU[o + 5] = sign * FAR; PV[o + 5] = d;
}

// Ground strip from profile point k to k+1, coloured per ring; skipped over open water.
// uv: x the distance from the centreline / 6 (exact across the strip), y how high the road
// stands over this ground (0 at grade, 1 from 5 m up), negative on our right: the concrete
// shader shades the ground at the foot of a viaduct with it.
function groundEdge(k) {
  for (let j = 0; j < RINGS - 1; j++) {
    if (RO[j] < 0.02 && RO[j + 1] < 0.02) continue;
    const a0 = j * PK + k, a1 = a0 + PK, st = RST[j], sd = PU[a0] < 0 ? -1 : 1;
    const e0 = sd * smooth01(-RD[j] / 5), e1 = sd * smooth01(-RD[j + 1] / 5);
    colc(0, RGR[j], RGG[j], RGB[j], st); colc(1, RGR[j], RGG[j], RGB[j], st);
    colc(2, RGR[j + 1], RGG[j + 1], RGB[j + 1], st); colc(3, RGR[j + 1], RGG[j + 1], RGB[j + 1], st);
    quad(RX[j] + PU[a0], RY[j] + PV[a0], RZ[j], RX[j] + PU[a0 + 1], RY[j] + PV[a0 + 1], RZ[j],
      RX[j + 1] + PU[a1 + 1], RY[j + 1] + PV[a1 + 1], RZ[j + 1], RX[j + 1] + PU[a1], RY[j + 1] + PV[a1], RZ[j + 1],
      0, 1, 0, Math.abs(PU[a0]) / 6, e0, Math.abs(PU[a0 + 1]) / 6, e1);
  }
}

function barrierPoints(j, sign) {
  const o = j * PK;
  PU[o] = sign * W; PV[o] = 0;
  PU[o + 1] = sign * (W + 0.2); PV[o + 1] = 0.3;
  PU[o + 2] = sign * (W + 0.26); PV[o + 2] = 1.0;
  PU[o + 3] = sign * (W + 0.46); PV[o + 3] = 1.0;
  PU[o + 4] = sign * EDGE; PV[o + 4] = 0;
}

class Chunk {
  constructor() {
    this.live = false; this.index = 0; this.z0 = 0; this.far = false;
    this.b = {};
    for (const k of BATCH_KEYS) this.b[k] = null;
    this.props = new Int16Array(96); this.nProps = 0;
    this.kit = new KitList(); this.kitGen = 0; this.kitStamp = 0; this.kitIn = false;   // modelled buildings (buildings.js)
    this.cars = new KitList(); this.carIn = false;                                    // parked cars at street level (buildings.js)
    this.trees = new TreeList();                                                       // plants for the tree kit (trees.js)
    this.zkit = new KitList(); this.zkitId = null;                                     // the open-country zone's kit pieces (zonekit.js)
    this.ztrees = new TreeList();                                                      // plants of the zone's own tree kit
  }
}

// ---------------------------------------------------------------- World

const PROP_CONES = 192, PROP_BARRELS = 64, PROP_N = PROP_CONES + PROP_BARRELS;
const _m4 = new THREE.Matrix4(), _q = new THREE.Quaternion(), _v = new THREE.Vector3(), _s = new THREE.Vector3(), _c = new THREE.Color();

export class World {
  constructor({ scene, quality = 'high', seed = 1 }) {
    this.scene = scene;
    this.seed = seed | 0;

    this.laneCount = LANES;
    this.laneWidth = LANE_W;
    this.wallOffset = W;
    this.carriagewayOffset = D2;    // centreline of the decorative oncoming carriageway

    // ---- road shape: a few long sines, phases from the seed (World._shape)
    this._shape();

    // ---- zones (the start kind, where zone 0 begins and the entry's room: World.reseed)
    this._startKind = 'city'; this._z0Start = -600; this._entry = null; this._rooms = [];
    this._zf = []; this._zb = [];
    this._zc = this._zone(0);

    // ---- render resources
    this._tex = {
      roadDet: makeRoadDetail(), roadFeat: makeRoadFeatures(), noise: noiseTexture(),
      concrete: makeConcrete(), brick: makeBrick(),
      glow: makeGlow(), signs: makeSigns(), tunSigns: makeTunnelSigns(), tunLut: makeTunnelLUT(), waterN: makeWaterNormal(), skyline: makeSkyline(),
    };
    // Uniforms shared by every World material (one object each, so one write updates all).
    const v3 = (x, y, z) => ({ value: new THREE.Vector3(x, y, z) }), c3 = () => ({ value: new THREE.Color() });
    this._shared = {
      uDet: { value: this._tex.roadDet }, uPackedRoad: { value: 0 },
      uLamp: { value: new THREE.Color(0, 0, 0) }, uTunFog: v3(0.2, 0.185, 0.16),
      uTunI: { value: new THREE.Color(1.0, 0.93, 0.82) }, uTunZ: { value: new THREE.Vector4(-1e6, 1e6, 1, 0.1) },   // tunnel light (TUN_GLSL)
      uTunLut: { value: this._tex.tunLut }, uTunDay: c3(),
      uOriginZ: { value: 0 }, uCar: v3(0, 0, 0), uSunDirW: v3(0, 1, 0),
      uHzAway: c3(), uHzHor: c3(), uHzGlow: c3(), uHzCity: c3(), uSkyZen: c3(),
      uNight: { value: 0 }, uWet: { value: 0 }, uRetro: { value: 0 }, uLampOn: { value: 0 }, uWinOn: { value: 0 },
      uTime: { value: 0 }, uSunCol: c3(),
      uPud: { value: 0 }, uRain: { value: 0 }, uWetW: { value: 0 }, uSSR: { value: 0 },
      uCarL: { value: Array.from({ length: 8 }, () => new THREE.Vector4()) }, uCarLN: { value: 0 },
      uKitR: { value: 0 },                                             // the building kit's range (metres)
      uParkR: { value: 0 },                                            // the parked cars' range (metres)
      uFarB: { value: Array.from({ length: 4 }, () => new THREE.Vector4()) }, uFarN: { value: 0 },   // far shadows (ROAD_MAIN)
    };
    // Photo-scanned surface textures (envkit.js): placeholders and uKit = 0 until they are in.
    Object.assign(this._shared, kitUniforms());
    this._kit = null; this._kitState = 0;                              // 0 pending, 2 ready, -1 unavailable
    // Modelled buildings (buildings.js): loaded like the textures; _kitGen counts loads, so
    // chunks built before it arrived are rebuilt with it, one a frame
    this._city = null; this._cityState = 0; this._kitGen = 0; this._kitSig = NaN; this._kch = null; this._kitStamp = 0;
    this._renderer = null;                                             // seen in the first draw (for uploads)
    // Tree kit (trees.js): loaded like the building kit, on every tier; until it is in, the
    // plants are cards (the tcard batches), which are hidden once it has arrived
    this._trees = null; this._treeState = 0; this._treeMats = null; this._treeLists = [];
    // Weather, set by the game every frame: wet 0..1 how wet the world is, rain 0..1 how
    // hard it is raining here and now (0 under a roof).
    this.wet = 0; this.rain = 0;
    // Optional: lights of the game's cars, for their reflections in a wet road. Up to two
    // are used, nearest first: { x, y, z, w } in world space, w < 0 a tail light (red, its
    // strength -w), w > 0 a headlight shining back down the road.
    this.carLights = null;
    this._mat = makeMaterials(this._tex, this._shared);
    this._pool = {};
    for (const k of BATCH_KEYS) this._pool[k] = [];
    this._allBatches = [];
    this._slots = [];
    const nSlots = Math.ceil((QUALITY.high.view + QUALITY.high.behind) / CHUNK) + 3;
    for (let i = 0; i < nSlots; i++) this._slots.push(new Chunk());
    this._q = QUALITY.high;
    this._night = 0;
    this._originZ = 0;
    this._time = 0;
    this._stats = { overflow: 0, built: 0, lastMs: 0, maxMs: 0 };   // dev readout
    this._resA = Infinity; this._resB = -Infinity;                     // z range kept clear of near buildings (a billboard)
    this._street = null; this._roofBill = 0; this._craneWant = false;  // scenery state for the chunk being built
    this._occ = []; this._nw = [];                                     // for _corridor: (side, z0, z1, setback) near the road; noise-wall runs (side, a, b)
    this._pz = NaN; this._pL = []; this._pS = null; this._pT = false; this._pC = false;  // the port's far side, from _buildPort for _corridor (world pass 12)

    this._initProps();
    this._initTraffic();
    this._initSkyline();
    this._initApron();

    this.setQuality(quality);
  }

  // ------------------------------------------------------------ road shape

  _fitShape() {
    // The sines alone respect the limits; the start envelope adds a little slope and
    // curvature while it ramps in, so measure that stretch and scale down if needed.
    let maxS = 0, maxK = 0, maxG = 0;
    for (let z = -1500; z <= 1500; z += 4) {
      const s = Math.abs(this._slope(z));
      const k = Math.abs(this._slope(z + 2) - this._slope(z - 2)) / 4 / Math.pow(1 + s * s, 1.5);
      if (s > maxS) maxS = s;
      if (k > maxK) maxK = k;
      env(z);
      const g = Math.abs(DENV * this._hs(z) + ENV * this._dhs(z));
      if (g > maxG) maxG = g;
    }
    const f = Math.min(1, 0.19 / (maxS || 1), (1 / 1000) / (maxK || 1));
    this._ax0 *= f; this._ax1 *= f; this._ax2 *= f;
    const fg = Math.min(1, 0.0165 / (maxG || 1));
    this._ay0 *= fg; this._ay1 *= fg;
  }
  _hs(z) { return this._ay0 * Math.sin(this._ky0 * z + this._py0) + this._ay1 * Math.sin(this._ky1 * z + this._py1); }
  _dhs(z) { return this._ay0 * this._ky0 * Math.cos(this._ky0 * z + this._py0) + this._ay1 * this._ky1 * Math.cos(this._ky1 * z + this._py1); }
  _hBase(z) { env(z); return ENV === 0 ? 0 : ENV * this._hs(z); }
  _slope(z) {
    env(z);
    if (ENV === 0) return 0;
    const a0 = this._kx0 * z + this._px0, a1 = this._kx1 * z + this._px1, a2 = this._kx2 * z + this._px2;
    const ds = this._ax0 * this._kx0 * Math.cos(a0) + this._ax1 * this._kx1 * Math.cos(a1) + this._ax2 * this._kx2 * Math.cos(a2);
    if (DENV === 0) return ds;
    return DENV * (this._ax0 * Math.sin(a0) + this._ax1 * Math.sin(a1) + this._ax2 * Math.sin(a2)) + ENV * ds;
  }

  // World X of the centreline.
  centerX(z) {
    env(z);
    if (ENV === 0) return 0;
    return ENV * (this._ax0 * Math.sin(this._kx0 * z + this._px0) + this._ax1 * Math.sin(this._kx1 * z + this._px1) + this._ax2 * Math.sin(this._kx2 * z + this._px2));
  }
  // World Y of the road surface.
  height(z) {
    env(z);
    let h = ENV === 0 ? 0 : ENV * this._hs(z);
    const zn = this._zoneAtZ(z);
    if (zn.bump !== 0) { const s = Math.sin(Math.PI * (z - zn.start) / zn.len); h += zn.bump * s * s; }
    return h;
  }
  // Yaw of something following the road. 0 is straight along +Z.
  heading(z) { return Math.atan(this._slope(z)); }
  // d height / dz
  grade(z) {
    env(z);
    let g = ENV === 0 ? 0 : DENV * this._hs(z) + ENV * this._dhs(z);
    const zn = this._zoneAtZ(z);
    if (zn.bump !== 0) g += zn.bump * (Math.PI / zn.len) * Math.sin(2 * Math.PI * (z - zn.start) / zn.len);
    return g;
  }
  // Lateral offset of lane i's centre. Lane 0 is the driver's far right, lane 4 the far left.
  laneOffset(i) { return (i - 2) * LANE_W; }

  // ------------------------------------------------------------ entry hooks
  // (entry agent, 2026-11-19) A free drive starts in a garage beside the road (entry.js): each
  // drive has its own seed and start kind (route.js), and the garage's lot and on-ramp are kept
  // clear: nothing of the world's stands in the box beside our right barrier there, the barrier
  // has a gap where the ramp merges, and in the cutting the wall gives way to the entry's own.
  // reseed(1) with no options is the world as it always was (the races' fixed setup).

  // The road's shape from the seed: a few long sines and their phases.
  _shape() {
    ZS = hash32(this.seed, 9001);
    const j = () => 0.94 + zrnd() * 0.12;
    this._kx0 = 2 * Math.PI / (1300 * j()); this._kx1 = 2 * Math.PI / (2900 * j()); this._kx2 = 2 * Math.PI / (1900 * j());
    this._px0 = zrnd() * 6.283; this._px1 = zrnd() * 6.283; this._px2 = zrnd() * 6.283;
    this._ax0 = 18; this._ax1 = 27; this._ax2 = 8;
    this._ky0 = 2 * Math.PI / (1100 * j()); this._ky1 = 2 * Math.PI / (2300 * j());
    this._py0 = zrnd() * 6.283; this._py1 = zrnd() * 6.283;
    this._ay0 = 1.4; this._ay1 = 1.5;
    // round a loop, whole waves
    if (LOOP) for (const k of ['_kx0', '_kx1', '_kx2', '_ky0', '_ky1']) this[k] = 2 * Math.PI * Math.round(LOOP * this[k] / (2 * Math.PI)) / LOOP;
    this._fitShape();
  }

  // A new road in place: another seed (shape, zones, everything streamed), a start kind (zone
  // 0), where zone 0 begins, and the entry's room (route.js entryWorldSpec) or null. Every
  // chunk goes back to its pool, so nothing is allocated: the next update (or prewarm) builds
  // the new road into the same buffers. opts.loop: the road is the loop everybody shares (route.js
  // loopPlan): its zones, its curves and its hills come round again every lap.
  reseed(seed, opts = {}) {
    this.seed = seed | 0;
    const plan = opts.loop ? loopPlan(this.seed) : null;
    this.loop = LOOP = plan ? plan.length : 0;
    this._loopZones = plan ? plan.zones : 0;
    this._startKind = opts.start || 'city';
    this._z0Start = opts.zoneStart !== undefined ? opts.zoneStart : -600;
    this._entry = opts.entry || null;
    this._rooms = this._entry ? [this._entry] : [];             // the entry is room 0; exits of the old road go with it
    this._shape();
    for (const ch of this._slots) if (ch.live) this._release(ch);
    this._zf = []; this._zb = [];
    this._zc = this._zone(0);
    this._apron.k = NaN; this._pz = NaN; this._kitSig = NaN; this._parkSig = NaN;
  }

  // Build up to n of the chunks round z that are missing, nearest first (the garage screen
  // calls this a frame at a time, so the first frame of a drive has its road ready).
  // Returns true while there is more to build.
  prewarm(fz, n = 1) {
    const slots = this._slots, ns = slots.length;
    const kMin = Math.floor((fz - BEHIND) / CHUNK), kMax = Math.floor((fz + this._q.view) / CHUNK), kF = Math.floor(fz / CHUNK);
    let left = n;
    for (let d = 0; kF + d <= kMax || kF - d >= kMin; d++) {
      for (const k of d ? [kF + d, kF - d] : [kF]) {
        if (k < kMin || k > kMax) continue;
        const ch = slots[mod(k, ns)];
        if (ch.live && ch.index === k) continue;
        if (left <= 0) return true;
        if (ch.live) this._release(ch);
        this._build(ch, k); left--;
      }
    }
    return false;
  }

  // Rooms: the entry (room 0, World.reseed) and any exits added since (addRoom; route.js
  // exitWorldSpec). Each takes effect in the chunks built after it is added, so a room is only
  // added where none of its chunks is built yet (roomSiteOk). With the entry alone the world
  // builds exactly as it did with its one room (exits agent, 2026-11-21).
  // A flyover or gantry in its way (roomSiteOk) is taken out of its zone: none of its chunks is
  // built yet, so the world is built as if it had never been there.
  addRoom(spec) {
    if (spec && !this._rooms.includes(spec)) { this._roomClash(spec.z0, spec.z1, true); this._rooms.push(spec); }
    return spec;
  }
  // Takes a room out. The chunks already built keep its cut-outs until they are rebuilt:
  // rebuild releases the live chunks it touches, so the next update builds them again whole.
  removeRoom(spec, rebuild = false) {
    const i = this._rooms.indexOf(spec);
    if (i < 0 || spec === this._entry) return false;
    this._rooms.splice(i, 1);
    if (rebuild) for (const ch of this._slots) if (ch.live && ch.z0 + CHUNK > spec.z0 && ch.z0 < spec.z1) this._release(ch);
    return true;
  }
  // Every room but the entry.
  clearRooms(rebuild = false) { for (const r of this._rooms.slice()) if (r !== this._entry) this.removeRoom(r, rebuild); }
  get rooms() { return this._rooms; }
  // Can a room spanning absolute z zA..zB (an exit's exitWorldSpec z0..z1; route.js exitSpan)
  // be added now? The land kind ('city' | 'port' | 'trench') if so, else null: one land zone
  // covers it with 150 m to spare at each end (the ground blends over 90 m across a boundary,
  // and a bridge's water reaches a chunk past its end), no lane closure on our side from 200 m
  // before it to its end, no other room within 60 m, and none of the chunks it covers built yet
  // (a room takes effect when a chunk is built). A flyover within 100 m or a gantry within 90 m
  // (placed when the zone was made) is in the way unless none of the chunks within 150 m of it
  // is built either: addRoom then takes it out (a cutting has a flyover every 300 to 460 m, so
  // there would never be room for an exit there otherwise).
  roomSiteOk(zA, zB) {
    if (!(zB > zA)) return null;
    const zn = this._zoneAtZ(zA), id = zn.id;
    if (!LAND.includes(id)) return null;
    if (zA < zn.start + 150 || zB > zn.end - 150) return null;
    for (const c of zn.closures) if (c.lane === 0 && c.z2 > zA - 200 && c.z0 - 170 < zB) return null;
    for (const r of this._rooms) if (r.z1 > zA - 60 && r.z0 < zB + 60) return null;
    if (this._builtIn(zA, zB) || !this._roomClash(zA, zB, false)) return null;
    return id;
  }
  // Is any chunk covering zA..zB built?
  _builtIn(zA, zB) {
    const ns = this._slots.length;
    for (let k = Math.floor(zA / CHUNK); k <= Math.floor(zB / CHUNK); k++) { const ch = this._slots[mod(k, ns)]; if (ch.live && ch.index === k) return true; }
    return false;
  }
  // The flyovers and gantries in a room's way (zA..zB): false if one of them is built; with
  // drop, those not built are taken out of their zone.
  _roomClash(zA, zB, drop) {
    const zn = this._zoneAtZ(zA);
    for (const [list, pad] of [[zn.overpasses, 100], [zn.gantries, 90]]) {
      for (let i = list.length - 1; i >= 0; i--) {
        const o = list[i];
        if (o <= zA - pad || o >= zB + pad) continue;
        if (this._builtIn(o - 150, o + 150)) return false;
        if (drop) list.splice(i, 1);
      }
    }
    return true;
  }

  // z within pad of a room's stretch (no flyover or gantry there).
  _entryNear(z, pad) { const R = this._rooms; for (let i = 0; i < R.length; i++) { const E = R[i]; if (z > E.keep[0] - pad && z < E.keep[1] + pad) return true; } return false; }
  // Something on our right from za to zb, la to lb metres from the centreline: in a room's box?
  // (a room may reach further out for a part of its stretch: its spec's wide, [z0, z1, far])
  _entrySpan(za, zb, la, lb) { const R = this._rooms; for (let i = 0; i < R.length; i++) { const E = R[i]; if (zb > E.z0 && za < E.z1 && lb > EDGE && la < (E.wide && zb > E.wide[0] && za < E.wide[1] ? E.wide[2] : E.far)) return true; } return false; }
  // A thing round world (x, z), rad across, in a room's box (our right only)?
  _entryAt(x, z, rad = 0) {
    const R = this._rooms;
    for (let i = 0; i < R.length; i++) {
      const E = R[i];
      if (z < E.z0 - rad || z > E.z1 + rad) continue;
      const lat = this.centerX(z) - x;
      if (lat > EDGE - rad && lat < (E.wide && z > E.wide[0] - rad && z < E.wide[1] + rad ? E.wide[2] : E.far) + rad) return true;
    }
    return false;
  }
  // Is (x, z) within rad of what a room itself covers (its spec's foot: the garage, the lot,
  // the ramp)? The open-country zones' scenery keeps out of only this, not the whole box.
  _footAt(x, z, rad = 0) {
    const R = this._rooms;
    for (let i = 0; i < R.length; i++) {
      const E = R[i];
      if (z < E.z0 - rad || z > E.z1 + rad) continue;
      const lat = this.centerX(z) - x;
      if (!E.foot) { if (lat > EDGE - rad && lat < E.far + rad) return true; continue; }
      for (const f of E.foot) if (z > f[0] - rad && z < f[1] + rad && lat > f[2] - rad && lat < f[3] + rad) return true;
    }
    return false;
  }
  // Our right-hand lamp post at z left out (the ramp's lamps stand there instead).
  _entryLamp(z) { const R = this._rooms; for (let i = 0; i < R.length; i++) { const E = R[i]; if (z >= E.lamps[0] && z <= E.lamps[1]) return true; } return false; }
  // Before a chunk's scenery: the box is taken (_corridor's and _streetLevel's registry) and
  // the lot's parked cars join the street's (ParkedCars, 16 floats each as _streetLevel's).
  _entryPre(ch, z0, z1) {
    let any = false;
    for (let r = 0; r < this._rooms.length; r++) {
      const E = this._rooms[r];
      if (z1 <= E.z0 || z0 >= E.z1) continue;
      any = true;
      this._occ.push(-1, E.z0, E.z1, 0);
      for (const c of E.cars) {
        if (c[1] < z0 || c[1] >= z1) continue;
        const L = ch.cars;
        L.reserve(1);
        const o = L.n * 16, f = L.f;
        f[o] = c[3]; f[o + 1] = this.centerX(c[1]) + c[0]; f[o + 2] = this.height(c[1]) + E.level + 0.04; f[o + 3] = c[1]; f[o + 4] = this.heading(c[1]) + c[2];
        f[o + 5] = 1; f[o + 6] = 1; f[o + 7] = 1; f[o + 8] = c[4]; f[o + 9] = c[5]; f[o + 10] = c[6]; f[o + 11] = c[7] || 0.5;
        f[o + 12] = 0; f[o + 13] = 0; f[o + 14] = 0; f[o + 15] = 0;
        L.n++;
      }
      // the car park's planting: [lat, z, height, cell, tint]
      if (E.trees) {
        this._ownTree = true;
        for (const t of E.trees) if (t[1] >= z0 && t[1] < z1) this._treeInst(ch, this.centerX(t[1]) + t[0], this.height(t[1]) + E.level - 0.1, t[1], t[2], t[3], t[4], (t[0] * 7 + t[1] * 13) % Math.PI);
        this._ownTree = false;
      }
    }
    if (any) this._zc = this._bz;
  }
  // After a chunk is built, before its batches are sent: every triangle of the world's (not the
  // road's or the water's) with all three corners in one of the entry's boxes is dropped (its
  // indices collapsed): the clutter beside the lot and the ramp, the barrier and its fittings
  // over the merge, and in the cutting the wall where the ramp runs down.
  _entryPost(ch, z0, z1) {
    let any = false;
    for (let r = 0; r < this._rooms.length; r++) {
      const E = this._rooms[r];
      if (z1 <= E.z0 || z0 >= E.z1) continue;
      any = true;
      this._roomCut(ch, z0, z1, E);
    }
    if (any) this._zc = this._bz;
  }
  // One room's cut in a chunk (_entryPost).
  _roomCut(ch, z0, z1, E) {
    const bx = this._entryBoxes || (this._entryBoxes = []);
    bx.length = 0;
    bx.push([E.z0, E.z1, EDGE + 0.01, E.far, E.yLo, E.yHi]);
    if (E.wide) bx.push([E.wide[0], E.wide[1], EDGE + 0.01, E.wide[2], E.yLo, E.yHi]);
    if (E.gap) bx.push([E.gap[0], E.gap[1], W + 0.01, EDGE + 0.95, -1, 6]);
    if (E.wall) bx.push([E.wall[0], E.wall[1], EDGE + 0.01, 16.3, -1, 11.5]);
    if (E.boxes) for (const B4 of E.boxes) bx.push(B4);                // an exit's: over its deceleration lane
    const inn = this._entryIn || (this._entryIn = new Uint8Array(65536));
    for (let kb = 0; kb < BATCH_KEYS.length; kb++) {
      const key = BATCH_KEYS[kb], b = ch.b[key];
      // (the open-country terrain is a fine grid: cut, it would leave a hole beside the ramp;
      // _prof brings it down under the lot instead)
      if (!b || b.nv === 0 || key === 'road' || key === 'water' || key === 'tRoad' || key === 'terr') continue;
      const P = b.pos, I = b.idx;
      let any = 0;
      for (let i = 0; i < b.nv; i++) {
        const z = P[i * 3 + 2] + z0;
        let f = 0;
        if (z >= E.z0 && z <= E.z1) {
          const lat = this.centerX(z) - P[i * 3], h = P[i * 3 + 1] - this.height(z);
          for (let q = 0; q < bx.length; q++) { const B4 = bx[q]; if (z >= B4[0] && z <= B4[1] && lat >= B4[2] && lat <= B4[3] && h >= B4[4] && h <= B4[5]) { f = 1; break; } }
        }
        inn[i] = f; any |= f;
      }
      if (!any) continue;
      for (let t = 0; t < b.ni; t += 3) {
        const a = I[t];
        if (inn[a] && inn[I[t + 1]] && inn[I[t + 2]]) { I[t + 1] = a; I[t + 2] = a; }
      }
    }
    // (entry round 2) In the cutting the ground at its top is one strip from the wall's cap out
    // to FAR, so no triangle of it lies inside a box: where the ramp runs down, its inner edge
    // (the cap's back, ~15.7 m out) would stand over the ramp's lane. Its inner corners there
    // are moved out to E.ground[2], inside the ramp's parapet. Rings at open and taperEnd stay,
    // so the strip still meets the world's cap where the world's wall carries on; the slant
    // in between lies under the lot's asphalt and the entry's own ground.
    const G = E.ground;
    if (G && z1 > G[0] && z0 < G[1]) {
      const b = ch.b.conc;
      if (b && b.nv) {
        const P = b.pos, N = b.nor, U = b.uv, lv = E.level;
        for (let i = 0; i < b.nv; i++) {
          const z = P[i * 3 + 2] + z0;
          if (z <= G[0] + 0.01 || z >= G[1] - 0.01 || N[i * 3 + 1] < 0.9) continue;
          const cx = this.centerX(z), lat = cx - P[i * 3];
          if (lat < EDGE + 2 || lat >= G[2] || Math.abs(P[i * 3 + 1] - this.height(z) - lv) > 0.06) continue;
          P[i * 3] = cx - G[2]; U[i * 2] = G[2] / 6;
        }
      }
    }
  }

  // ------------------------------------------------------------ zones

  _zone(i) {
    if (i >= 0) {
      const a = this._zf;
      while (a.length <= i) a.push(this._makeZone(a.length, a.length ? a[a.length - 1] : null, 1));
      return a[i];
    }
    const a = this._zb, k = -1 - i;
    while (a.length <= k) a.push(this._makeZone(-1 - a.length, a.length ? a[a.length - 1] : this._zone(0), -1));
    return a[k];
  }

  // Zone kinds come in shuffled bags of five, so every kind turns up within any five
  // zones and no kind ever follows itself; the start kind is dealt first (route.js, entry
  // agent 2026-11-19: until then the game always started in the city). A pure function of
  // the seed and the index.
  _bag(g) { return zoneBag(this.seed, g, this._startKind); }
  _zoneId(index) { return zoneKind(this.seed, index, this._startKind); }
  // The number a zone or a chunk draws its looks from: its own, or on a loop its place in the lap.
  _zoneKey(index) { return LOOP ? mod(index, this._loopZones) : index; }
  _chunkKey(k) { return LOOP ? mod(k, LOOP / CHUNK) : k; }

  _makeZone(index, adj, dir) {
    const key = this._zoneKey(index), z00 = LOOP ? Math.floor(index / this._loopZones) * LOOP : 0;      // (z00: this lap's start)
    const id = this._zoneId(key);
    ZS = hash32(this.seed, key * 7919 + 13);
    const len = CHUNK * (13 + Math.floor(zrnd() * 12));      // 1560 .. 2880 m
    let start, end;
    if (!adj) { start = this._z0Start; end = start + len; }
    else if (dir > 0) { start = adj.end; end = start + len; }
    else { end = adj.start; start = end - len; }
    const z = {
      index, key, id, start, end, len,
      bump: id === 'bridge' ? Math.min(12, 0.022 * len / Math.PI) : id === 'tunnel' ? -6 : id === 'trench' ? -4 : 0,
      data: null, def: ZONE_DEFS[id] || null,
      coverA: id === 'tunnel' ? start + CHUNK : Infinity,
      coverB: id === 'tunnel' ? end - CHUNK : -Infinity,
      waterY: 0,
      closures: [], gantries: [], overpasses: [], pylons: [], ships: [],
      info: null, infoCover: null,
    };
    z.info = Object.freeze({ id, tunnel: false, index, start, end });
    z.infoCover = Object.freeze({ id, tunnel: true, index, start, end });
    if (id === 'bridge') z.waterY = Math.min(this._hBase(start), this._hBase(end)) - 26;
    // the open-country zones (js/zones/): their own bump and zone-wide layout, from their own
    // generator (the closures below keep the zone generator's draws)
    if (z.def) {
      const zr = lcg(hash32(this.seed, key * 4241 + 29));
      if (z.def.bump) { const b = z.def.bump(len, zr) || 0, lim = 0.035 * len / Math.PI; z.bump = Math.max(-lim, Math.min(lim, b)); }
      z.data = {};
      if (z.def.make) z.def.make({ index: key, id, start, end, len, data: z.data }, zr);
    }

    // construction closures: outermost lane on one side
    if (id !== 'tunnel') {
      const n = zrnd() < 0.18 ? 0 : (len > 2200 && zrnd() < 0.55 ? 2 : 1);
      const a = start + 300, span = (end - 260 - a) / Math.max(1, n);
      for (let k = 0; k < n; k++) {
        const closed = 150 + Math.floor(zrnd() * 42) * 6;      // 150 .. 396 m
        const total = 72 + closed;
        const z0 = Math.round((a + k * span + zrnd() * Math.max(0, span - total - 60)) / 12) * 12;
        const lane = zrnd() < 0.5 ? 0 : LANES - 1;
        if (z0 - z00 < 480 && z0 - z00 + total > -360) continue;           // keep the start area clear
        z.closures.push({ lane, side: lane === 0 ? -1 : 1, z0, z1: z0 + 72, z2: z0 + total });
      }
    }
    // overpasses (z = 30 mod 40, between lamp positions)
    const snap = (v, off) => Math.round((v - off) / 40) * 40 + off;
    if (id === 'trench') {
      for (let p = start + 190 + zrnd() * 80; p < end - 190; p += 300 + zrnd() * 160) { const o = snap(p, 30); if (!this._entryNear(o, 40)) z.overpasses.push(o); }
    } else if (id === 'city' || id === 'port') {
      const n = id === 'city' ? 1 + Math.floor(zrnd() * 2) : Math.floor(zrnd() * 2);
      for (let k = 0; k < n; k++) {
        const p = snap(start + 260 + (len - 520) * (k + zrnd()) / n, 30);
        if ((p - z00 > 240 || p - z00 < -240) && !this._entryNear(p, 40)) z.overpasses.push(p);
      }
    }
    // gantry signs (z = 10 mod 40)
    if (id === 'city' || id === 'port' || id === 'trench') {
      for (let p = start + 200 + zrnd() * 200; p < end - 160; p += 620 + zrnd() * 300) {
        const g = snap(p, 10);
        let ok = (g - z00 > 150 || g - z00 < -150) && !this._entryNear(g, 30);
        for (const o of z.overpasses) if (Math.abs(o - g) < 70) ok = false;
        if (ok) z.gantries.push(g);
      }
    }
    // bridge pylons, on the 20 m cable grid
    // ships moored along the quay (their own generator: the layout above is left as it was)
    if (id === 'port') {
      const r = lcg(hash32(this.seed, key * 613 + 17));
      for (let p = start + 160 + r() * 200; p < end - 380;) {
        const L = 168 + Math.floor(r() * 22) * 6, a = Math.round(p / 6) * 6;
        z.ships.push({ a, b: a + L, h: 13 + r() * 5, beam: 28 + r() * 8, col: Math.floor(r() * 4), stern: r() < 0.5 ? 0 : 1, seed: r() });
        p = a + L + 70 + r() * 300;
      }
    }
    if (id === 'bridge') {
      const a = start + 150, b = end - 150, n = Math.max(1, Math.round((b - a) / 640)), sp = (b - a) / n;
      for (let k = 0; k < n; k++) z.pylons.push({ z: Math.round((a + (k + 0.5) * sp) / 40) * 40, reach: Math.min(300, Math.floor((sp / 2 - 20) / 20) * 20) });
    }
    return z;
  }

  _zoneAtZ(z) {
    let zn = this._zc;
    while (z >= zn.end) zn = this._zone(zn.index + 1);
    while (z < zn.start) zn = this._zone(zn.index - 1);
    this._zc = zn;
    return zn;
  }

  // { id, tunnel, index, start, end }. tunnel is true only under the roof. Shared object: do not mutate.
  zoneAt(z) {
    const zn = this._zoneAtZ(z);
    return (z >= zn.coverA && z < zn.coverB) ? zn.infoCover : zn.info;
  }

  // True inside a construction closure for that lane, from the start of the cone taper to the end.
  laneClosed(i, z) {
    const cl = this._zoneAtZ(z).closures;
    for (let k = 0; k < cl.length; k++) { const c = cl[k]; if (c.lane === i && z >= c.z0 && z <= c.z2) return true; }
    return false;
  }

  _relOf(zn, z) {
    switch (zn.id) {
      case 'city': return -14;
      case 'port': return -5;
      case 'trench': return 9;
      case 'tunnel': return 11;
      case 'bridge': return zn.waterY - 4 - this.height(z);
      default: return 0;                                  // the open-country zones: a level verge
    }
  }
  // Ground level relative to the road, blended across zone boundaries. Fills G_*.
  _groundAt(z) {
    const zn = this._zoneAtZ(z);
    let d = this._relOf(zn, z), o = zn.id === 'bridge' ? 0 : 1, c = GROUND[zn.id];
    let r = c[0], g = c[1], b = c[2];
    const dS = z - zn.start, dE = zn.end - z;
    if (dS < BLEND || dE < BLEND) {
      const other = this._zone(dS < BLEND ? zn.index - 1 : zn.index + 1);
      // weight of the other zone: 0.5 on the boundary, 0 at BLEND metres in
      const w = 1 - smooth01(0.5 + 0.5 * (dS < BLEND ? dS : dE) / BLEND);
      const d2 = this._relOf(other, z), o2 = other.id === 'bridge' ? 0 : 1, c2 = GROUND[other.id];
      d += (d2 - d) * w; o += (o2 - o) * w;
      r += (c2[0] - r) * w; g += (c2[1] - g) * w; b += (c2[2] - b) * w;
      this._zc = zn;
    }
    G_D = d; G_O = o; G_R = r; G_G = g; G_B = b;
    return d;
  }

  // ------------------------------------------------------------ open-country zones (js/zones/)

  // No street lamps at z (an open-country zone without them).
  _lampOff(z) {
    const zn = this._zoneAtZ(z), off = !!(zn.def && !zn.def.lamps);
    if (this._bz) this._zc = this._bz;
    return off;
  }
  // One zone's terrain heights over the road at z (PROFILE_U out from the barrier foot on side).
  _profOf(zn, side, z, H) {
    const d = this._relOf(zn, z);
    if (!zn.def) { H.fill(d); return false; }
    H.fill(0);
    zn.def.profile(side, z, H, zn);
    H[0] = 0;
    return true;
  }
  // The terrain beyond the barrier on side at z into H, blended across a zone boundary as
  // _groundAt blends, and brought down level with a room's lot (the garage, an exit) on our
  // right. True if a zone shaped it (the chunk then draws it as a grid, _ground).
  _prof(side, z, H) {
    const zn = this._zoneAtZ(z);
    let shaped = this._profOf(zn, side, z, H);
    const dS = z - zn.start, dE = zn.end - z;
    if (dS < BLEND || dE < BLEND) {
      const other = this._zone(dS < BLEND ? zn.index - 1 : zn.index + 1);
      const w = 1 - smooth01(0.5 + 0.5 * (dS < BLEND ? dS : dE) / BLEND);
      if (this._profOf(other, side, z, _H2)) shaped = true;
      for (let i = 0; i < NPU; i++) H[i] += (_H2[i] - H[i]) * w;
    }
    this._zc = zn;
    if (shaped && side < 0) {
      const R = this._rooms;
      for (let r = 0; r < R.length; r++) {
        const E = R[r];
        if (z < E.z0 - 60 || z > E.z1 + 60) continue;
        const wz = 1 - smooth01((Math.max(E.z0 - z, z - E.z1, 0)) / 60);
        for (let i = 1; i < NPU; i++) {
          const wl = wz * (1 - smooth01((EDGE + PROFILE_U[i] - E.far - 12) / 50));
          H[i] += (E.level - 0.12 - H[i]) * wl;          // (just under the lot's asphalt, Lv + 0.03)
        }
      }
    }
    return shaped;
  }
  // Absolute Y of the ground lat metres from the centreline on side, at z.
  groundY(side, lat, z) {
    this._prof(side, z, _H);
    const u = lat - (side < 0 ? EDGE : EDGE_L);
    let h = _H[0];
    if (u >= PROFILE_U[NPU - 1]) h = _H[NPU - 1];
    else if (u > 0) {
      let i = 1;
      while (PROFILE_U[i] < u) i++;
      const t = (u - PROFILE_U[i - 1]) / (PROFILE_U[i] - PROFILE_U[i - 1]);
      h = _H[i - 1] + (_H[i] - _H[i - 1]) * t;
    }
    if (this._bz) this._zc = this._bz;
    return this.height(z) + h;
  }
  // The ground beyond a barrier from profile point k on: the flat strip out to FAR (groundEdge),
  // or where a zone shapes it a grid through its PROFILE_U samples with smooth normals (batch
  // terr). uv: x the distance from the centreline / 6, y the height over the road (the zones'
  // styles) or the viaduct-foot term (the legacy styles, as groundEdge).
  _ground(ch, k, sign) {
    if (!this._terr) { groundEdge(k); return; }
    const b = this._use(ch, 'terr'), T = TH[sign < 0 ? 0 : 1], e0 = sign < 0 ? EDGE : EDGE_L, NC = NPU;
    if (b.nv + RINGS * NC > b.maxV || b.ni + (RINGS - 1) * (NC - 1) * 6 > b.idx.length) { b.over = true; this._use(ch, 'conc'); groundEdge(k); return; }
    const n0 = b.nv, X = this._tgX || (this._tgX = new Float32Array(RINGS * NPU)), Y = this._tgY || (this._tgY = new Float32Array(RINGS * NPU)), U = this._tgU || (this._tgU = new Float32Array(RINGS * NPU));
    for (let j = 0; j < RINGS; j++) {
      const o = j * PK + k, q = j * NC;
      let u = Math.abs(PU[o]);
      X[q] = RX[j] + PU[o]; Y[q] = RY[j] + PV[o]; U[q] = u;
      for (let i = 1; i < NC; i++) {
        u = Math.max(e0 + PROFILE_U[i], u + 0.5);
        X[q + i] = RX[j] + sign * u; Y[q + i] = RY[j] + T[j * NPU + i]; U[q + i] = u;
      }
    }
    for (let j = 0; j < RINGS; j++) {
      const ja = Math.max(0, j - 1), jb = Math.min(RINGS - 1, j + 1), st = RST[j], zone = st >= 8.9;
      colc(0, RGR[j], RGG[j], RGB[j], st);
      for (let i = 0; i < NC; i++) {
        const q = j * NC + i, ia = Math.max(0, i - 1), ib = Math.min(NC - 1, i + 1);
        // tangents: along the road (rings) and out across it (samples)
        const tx = X[jb * NC + i] - X[ja * NC + i], ty = Y[jb * NC + i] - Y[ja * NC + i], tz = RZ[jb] - RZ[ja];
        const sx = X[j * NC + ib] - X[j * NC + ia], sy = Y[j * NC + ib] - Y[j * NC + ia];
        let nx = ty * 0 - tz * sy, ny = tz * sx - tx * 0, nz = tx * sy - ty * sx;
        if (ny < 0) { nx = -nx; ny = -ny; nz = -nz; }
        const l = 1 / Math.max(1e-6, Math.hypot(nx, ny, nz));
        const v = zone ? Y[q] - RY[j] : (i === 0 ? sign * smooth01(-RD[j] / 5) : 0);
        // (u carries the side in its sign on a zone's grid: negative on our right; the ground
        // shader reads lat = |u| * 6 and side = sign(u))
        put(b, n0 + q, X[q], Y[q], RZ[j], nx * l, ny * l, nz * l, zone ? sign * U[q] / 6 : U[q] / 6, v, 0);
      }
    }
    const ix = b.idx;
    let t = b.ni;
    for (let j = 0; j < RINGS - 1; j++) {
      if (RO[j] < 0.02 && RO[j + 1] < 0.02) continue;
      for (let i = 0; i < NC - 1; i++) {
        const a = n0 + j * NC + i, c = a + NC;
        if (sign < 0) { ix[t++] = a; ix[t++] = a + 1; ix[t++] = c + 1; ix[t++] = a; ix[t++] = c + 1; ix[t++] = c; }
        else { ix[t++] = a; ix[t++] = c + 1; ix[t++] = a + 1; ix[t++] = a; ix[t++] = c; ix[t++] = c + 1; }
      }
    }
    b.nv = n0 + RINGS * NC; b.ni = t;
    this._use(ch, 'conc');
  }

  // A chunk of an open-country zone: its module's build with the api (js/zones/index.js).
  _zoneScenery(ch, zone, z0, z1) {
    const def = zone.def;
    ch.zkitId = zone.id;
    this._zch = ch; this._zdef = def;
    const api = this._zapi || (this._zapi = this._makeZoneApi());
    api.zone = zone; api.quality = this.quality; api.density = this._q.density;
    def.build(api, z0, z1);
    this._zch = null;
    this._zc = zone;
    this._zoneNeed(zone.id);
  }
  _makeZoneApi() {
    const w = this;
    return {
      zone: null, quality: 'high', density: 1, EDGE, EDGE_L,
      rnd, rr, hash: hash32,
      centerX: (z) => w.centerX(z), height: (z) => w.height(z), heading: (z) => w.heading(z),
      groundY: (side, lat, z) => w.groundY(side, lat, z),
      x: (side, lat, z) => w.centerX(z) + (side < 0 ? -lat : lat),
      clear: (x, z, rad = 0) => !w._footAt(x, z, rad),
      place(piece, x, y, z, yaw = 0, sc = 1, tint = null, extra = null) {
        const ch = w._zch, L = ch.zkit;
        if (w._footAt(x, z, 2)) return;
        L.reserve(1);
        const f = L.f, o = L.n * 16, sx = typeof sc === 'number' ? sc : sc[0], sy = typeof sc === 'number' ? sc : sc[1], sz = typeof sc === 'number' ? sc : sc[2];
        f[o] = pieceId(ch.zkitId, piece); f[o + 1] = x; f[o + 2] = y; f[o + 3] = z; f[o + 4] = yaw;
        f[o + 5] = sx; f[o + 6] = sy; f[o + 7] = sz;
        f[o + 8] = tint ? tint[0] : 1; f[o + 9] = tint ? tint[1] : 1; f[o + 10] = tint ? tint[2] : 1;
        f[o + 11] = (hash32(Math.round(x * 4), Math.round(z * 4)) >>> 8) / 16777216;
        f[o + 12] = extra ? extra[0] || 0 : 0; f[o + 13] = extra ? extra[1] || 0 : 0; f[o + 14] = extra ? extra[2] || 4 : 4; f[o + 15] = extra ? extra[3] || 0 : 0;
        L.n++;
      },
      tree: (x, y, z, h, cell, tint = 1) => w._tree(w._zch, x, y, z, h, cell, tint),
      ztree: (x, y, z, h, cell, tint = 1) => w._treeInst(w._zch, x, y, z, h, cell, tint, rnd() * Math.PI, w._zch.ztrees),
      // (yb: the height at zb, for a sheet that follows a sloping river or sea line; default y)
      water(y, xa, xb, za, zb, yb = y) {
        w._use(w._zch, 'water');
        col(1, 1, 1, 1);
        quad(xa, y, za, xb, y, za, xb, yb, zb, xa, yb, zb, 0, 1, 0, xa / 60, (za - OZ) / 60, xb / 60, (zb - OZ) / 60);
      },
    };
  }

  // ------------------------------------------------------------ batches and chunks

  _use(ch, key) {
    let b = ch.b[key];
    if (!b) {
      b = this._pool[key].pop();
      if (!b) { b = new Batch(key, this._mat[key], this.scene); this._allBatches.push(b); }
      const cast = BATCH[key].cast;
      b.mesh.castShadow = cast === 'bldg' ? this._q.castBldg : !!cast;
      b.begin();
      ch.b[key] = b;
    }
    B = b;
    return b;
  }

  _release(ch) {
    for (let i = 0; i < BATCH_KEYS.length; i++) {
      const k = BATCH_KEYS[i], b = ch.b[k];
      if (b) { b.mesh.visible = false; b.mesh.layers.set(0); this._pool[k].push(b); ch.b[k] = null; }
    }
    for (let i = 0; i < ch.nProps; i++) this._freeProp(ch.props[i]);
    ch.nProps = 0;
    ch.kit.n = 0; ch.kitIn = false; ch.trees.n = 0; ch.cars.n = 0; ch.carIn = false;
    ch.zkit.n = 0; ch.ztrees.n = 0; ch.zkitId = null;
    ch.live = false; ch.far = false;
  }

  // Chunks are built from BEHIND metres back to the view distance ahead; the tier may keep
  // them longer behind (q.behind) so a look back or a stopped camera does not see the
  // world end. Those far-behind chunks are built one a frame and put on layer 1, which the
  // main camera draws and the reflection cube and the shadow map leave out.
  _stream(fz) {
    const view = this._q.view, slots = this._slots, n = slots.length;
    const kNear = Math.floor((fz - BEHIND) / CHUNK), kMin = Math.floor((fz - Math.max(BEHIND, this._q.behind)) / CHUNK);
    const kMax = Math.floor((fz + view) / CHUNK), kF = Math.floor(fz / CHUNK);
    for (let i = 0; i < n; i++) { const ch = slots[i]; if (ch.live && (ch.index < kMin || ch.index > kMax)) this._release(ch); }
    const home = slots[mod(kF, n)];
    let budget = (home.live && home.index === kF) ? 1 : 1e9;      // nothing under the player: build it all now
    for (let k = kF; k <= kMax && budget > 0; k++) {
      const ch = slots[mod(k, n)];
      if (!ch.live || ch.index !== k) { if (ch.live) this._release(ch); this._build(ch, k); budget--; }
    }
    for (let k = kF - 1; k >= kMin && budget > 0; k--) {
      const ch = slots[mod(k, n)];
      if (!ch.live || ch.index !== k) {
        if (k < kNear && budget > 1) break;                       // a teleport: the far ones can wait
        if (ch.live) this._release(ch);
        this._build(ch, k); budget--;
      }
    }
    // layers: far behind on 1 (main camera only), the rest on 0
    let oldest = Infinity;
    for (let i = 0; i < n; i++) {
      const ch = slots[i];
      if (!ch.live) continue;
      if (ch.index < oldest) oldest = ch.index;
      const far = ch.index < kNear;
      if (far !== ch.far) {
        ch.far = far;
        for (let k = 0; k < BATCH_KEYS.length; k++) { const b = ch.b[BATCH_KEYS[k]]; if (b) b.mesh.layers.set(far ? 1 : 0); }
      }
    }
    this._placeApron(oldest === Infinity ? kF : oldest);
  }

  // One flat quad of ground from the oldest built chunk back to the horizon, at that
  // chunk's ground level and colour, so a look back never ends at the edge of the world.
  _placeApron(k) {
    const a = this._apron;
    if (a.k === k) return;
    a.k = k;
    const z = k * CHUNK, cx = this.centerX(z), d = this._groundAt(z), y = this.height(z) + d - 0.3;
    const zn = this._zoneAtZ(z), st = 8 + GSTYLE[zn.id];
    const p = a.geo.attributes.position, c = a.geo.attributes.color;
    const xs = [cx - FAR, cx + FAR, cx + FAR, cx - FAR], zs = [z - 2400, z - 2400, z + 1, z + 1];
    for (let i = 0; i < 4; i++) { p.setXYZ(i, xs[i], y, zs[i] - this._originZ); c.setXYZW(i, G_R, G_G, G_B, st); }
    p.needsUpdate = true; c.needsUpdate = true;
    a.geo.computeBoundingSphere();
    a.mesh.visible = G_O > 0.5 && zn.id !== 'bridge';
  }

  _build(ch, k) {
    const t0 = performance.now();
    const z0 = k * CHUNK, z1 = z0 + CHUNK;
    ch.live = true; ch.index = k; ch.z0 = z0; ch.nProps = 0;
    ch.kit.n = 0; ch.kitGen = this._kitGen; ch.kitStamp = ++this._kitStamp; this._kch = this._cityOn() ? ch : null;
    ch.trees.n = 0; ch.cars.n = 0; ch.kitStamp2 = ++this._kitStamp;
    ch.zkit.n = 0; ch.ztrees.n = 0; ch.zkitId = null;
    this._occ.length = 0; this._nw.length = 0;
    OZ = z0;
    rseed(hash32(this.seed, this._chunkKey(k) * 31 + 7));
    this._pw = this._portWater(k);
    const zone = this._zoneAtZ(z0 + 1);
    this._bz = zone;
    const cover = z0 >= zone.coverA && z0 < zone.coverB;
    if (this._rooms.length) this._entryPre(ch, z0, z1);       // the garage's lot and ramp, and any exits (entry hooks)

    let terr = false;
    for (let j = 0; j < RINGS; j++) {
      const z = z0 + j * SEG;
      RZ[j] = z; RX[j] = this.centerX(z); RY[j] = this.height(z);
      this._groundAt(z);
      RD[j] = G_D; RO[j] = G_O; RGR[j] = G_R; RGG[j] = G_G; RGB[j] = G_B;
      RST[j] = 8 + GSTYLE[this._zoneAtZ(z).id];
      const mR = mod(z, LAMP_STEP), mM = mod(z + 20, LAMP_STEP), lk = this._lampOff(z) ? 0 : 1;
      GLR[j] = lk * Math.max(0, 1 - Math.min(mR, LAMP_STEP - mR) / 15);
      GLM[j] = lk * Math.max(0, 1 - Math.min(mM, LAMP_STEP - mM) / 15);
      // terrain beyond the barriers (js/zones/): drawn as its own grid where a zone shapes it
      if (this._prof(-1, z, _H)) terr = true;
      TH[0].set(_H, j * NPU);
      if (this._prof(1, z, _H)) terr = true;
      TH[1].set(_H, j * NPU);
    }
    this._terr = terr;
    this._zc = zone;

    if (cover) this._buildTunnel(ch, zone, z0, z1);
    else {
      this._buildOpenRoad(ch);
      this._buildLamps(ch, zone, z0, z1);
      if (zone.id === 'tunnel') { this._scenery(ch, 2, z0, z1); if (z1 === zone.coverA) this._buildSunscreen(ch, z1); }
      else if (zone.id === 'city') this._scenery(ch, 0, z0, z1);
      else if (zone.id === 'trench') this._scenery(ch, 1, z0, z1);
      else if (zone.id === 'port') this._buildPort(ch, z0, z1);
      else if (zone.id === 'bridge') this._buildBridge(ch, zone, z0, z1);
      else if (zone.def) this._zoneScenery(ch, zone, z0, z1);
      for (let i = 0; i < zone.gantries.length; i++) { const g = zone.gantries[i]; if (g >= z0 && g < z1) this._buildGantry(ch, g); }
      for (let i = 0; i < zone.overpasses.length; i++) { const o = zone.overpasses[i]; if (o >= z0 && o < z1) this._buildOverpass(ch, zone, o); }
      this._buildClosures(ch, zone, z0, z1);
      this._roadside(ch, zone, k, z0, z1);
      if (this.quality !== 'low') this._corridor(ch, zone, k, z0, z1);
    }
    // the harbour: water below the quay, the quay wall, fenders and bollards
    if (this._pw && !cover) this._buildHarbour(ch, k, z0, z1);
    // water reaches one chunk past each end of a bridge, under the shore
    let wz = zone.id === 'bridge' ? zone : null;
    if (!wz) {
      const nb = z0 - zone.start < CHUNK ? this._zone(zone.index - 1) : zone.end - z1 < CHUNK ? this._zone(zone.index + 1) : null;
      if (nb && nb.id === 'bridge') wz = nb;
    }
    if (wz) {
      this._use(ch, 'water');
      col(1, 1, 1, 1);
      const xa = RX[0] - FAR, xb = RX[0] + FAR;
      quad(xa, wz.waterY, z0, xb, wz.waterY, z0, xb, wz.waterY, z1, xa, wz.waterY, z1, 0, 1, 0, xa / 60, 0, xb / 60, 2);
    }
    if (this._rooms.length) this._entryPost(ch, z0, z1);      // room for the garage's lot and ramp, and any exits (entry hooks)

    for (let i = 0; i < BATCH_KEYS.length; i++) {
      const b = ch.b[BATCH_KEYS[i]];
      if (b) { b.finish(z0); if (b.over) this._stats.overflow++; }
    }
    this._stats.built++;
    const ms = performance.now() - t0;
    this._stats.lastMs = ms;
    if (ms > this._stats.maxMs) this._stats.maxMs = ms;
    this._zc = zone;
  }

  // Deck, barriers, median, oncoming carriageway and whatever is outside them.
  _buildOpenRoad(ch) {
    this._use(ch, 'road');
    // Vertex colour carries data for the road shader: r bridge deck, g 0.5 + slope, b the
    // mirrored (oncoming) carriageway, a lamp light (0 where the lamps were left out).
    const bridge = this._bz.id === 'bridge' ? 1 : 0, ov = this._bz.overpasses;
    for (let j = 0; j < RINGS; j++) {
      let gate = 1;
      if (this._bz.id === 'city' || this._bz.id === 'port' || this._bz.id === 'trench') {
        for (let i = 0; i < ov.length; i++) gate = Math.min(gate, smooth01((Math.abs(RZ[j] - ov[i]) - 6) / 18));
      }
      RGL[j] = this._lampOff(RZ[j]) ? 0 : gate; RSL[j] = 0.5 + this._slope(RZ[j]);
    }
    for (let s = 0; s < 2; s++) {
      for (let j = 0; j < RINGS - 1; j++) {
        const v0 = j * SEG / 12, v1 = (j + 1) * SEG / 12;
        const r0 = bridge || (RD[j] < -3 ? 0.5 : 0), r1 = bridge || (RD[j + 1] < -3 ? 0.5 : 0);
        colc(0, r0, RSL[j], s, RGL[j]); colc(1, r0, RSL[j], s, RGL[j]);
        colc(2, r1, RSL[j + 1], s, RGL[j + 1]); colc(3, r1, RSL[j + 1], s, RGL[j + 1]);
        if (s === 0) quad(RX[j] - W, RY[j], RZ[j], RX[j] + W, RY[j], RZ[j], RX[j + 1] + W, RY[j + 1], RZ[j + 1], RX[j + 1] - W, RY[j + 1], RZ[j + 1], 0, 1, 0, 0, v0, 1, v1);
        else quad(RX[j] + R2_OUT, RY[j], RZ[j], RX[j] + R2_IN, RY[j], RZ[j], RX[j + 1] + R2_IN, RY[j + 1], RZ[j + 1], RX[j + 1] + R2_OUT, RY[j + 1], RZ[j + 1], 0, 1, 0, 0, v0, 1, v1);
      }
    }

    this._use(ch, 'conc');
    // right side: barrier, then shelf / wall or fascia / ground
    for (let j = 0; j < RINGS; j++) { barrierPoints(j, -1); outerProfile(j, 5, EDGE, -1); if (this._pw) PU[j * PK + 10] = -QUAY; }
    // barriers are kind 6: concrete, with their units, joints, stains, scuffs and reflectors
    // drawn in the shader from (face, height, which barrier) in uv.x
    KADD = 12; BARID = 0;
    BARF = 0; edge(0, 1, 1, 0.2, 0, -1, C_BAR_LO, C_BAR_HI, 0.9, 0.8, GLR);
    edge(1, 2, 1, 0.2, 0, -1, C_BAR_HI, C_BAR_HI, 0.8, 0.7, GLR);
    BARF = 1; edge(2, 3, 0, 1, 0, -1, C_BAR_TOP, C_BAR_TOP, 0.6, 0.6, GLR);
    BARF = 2; edge(3, 4, -1, 0.2, 0, -1, C_BAR_HI, C_BAR_LO, 0.1, 0.1, GLR);
    BARF = -1;
    KADD = 10;                                   // shelf, wall or fascia and cap: cast concrete
    edge(4, 5, 0, 1, 0, -1, C_WALL_LO, C_WALL_LO, 0.3, 0.3, GLR);
    KADD = 14; WALLUV = true;                    // the wall or fascia itself: kind 7 (its panels, weep holes, stains, creepers)
    edge(5, 6, 0, 0, 1, -1, C_WALL_LO, C_WALL_HI, 0.5, 0.12, GLR);
    KADD = 10; WALLUV = false;
    edge(6, 7, 0, 1, 0, -1, C_CAP, C_CAP, 0, 0, null);
    KADD = 0;
    edge(7, 8, -1, 0, 0, -1, C_DARK, C_DARK, 0, 0, null);
    this._ground(ch, 9, -1);

    // left side: barrier, median, the oncoming carriageway's two barriers, then the outside
    for (let j = 0; j < RINGS; j++) {
      barrierPoints(j, 1);
      const o = j * PK;
      PU[o + 5] = EDGE + MEDIAN; PV[o + 5] = 0;
      PU[o + 6] = EDGE + MEDIAN + 0.14; PV[o + 6] = 1.0;
      PU[o + 7] = EDGE + MEDIAN + 0.46; PV[o + 7] = 1.0;
      PU[o + 8] = R2_IN; PV[o + 8] = 0;
      PU[o + 9] = R2_OUT; PV[o + 9] = 0;
      PU[o + 10] = R2_OUT + 0.14; PV[o + 10] = 1.0;
      PU[o + 11] = R2_OUT + 0.46; PV[o + 11] = 1.0;
      PU[o + 12] = EDGE_L; PV[o + 12] = 0;
      outerProfile(j, 13, EDGE_L, 1);
    }
    KADD = 12; BARID = 1;
    BARF = 0; edge(0, 1, -1, 0.2, 0, 1, C_BAR_LO, C_BAR_HI, 0.9, 0.8, GLM);
    edge(1, 2, -1, 0.2, 0, 1, C_BAR_HI, C_BAR_HI, 0.8, 0.7, GLM);
    BARF = 1; edge(2, 3, 0, 1, 0, 1, C_BAR_TOP, C_BAR_TOP, 0.7, 0.7, GLM);
    BARF = 2; edge(3, 4, 1, 0.2, 0, 1, C_BAR_HI, C_BAR_LO, 0.6, 0.7, GLM);
    BARF = -1; KADD = 0;
    edge(4, 5, 0, 1, 0, 1, C_MEDIAN, C_MEDIAN, 0.9, 0.9, GLM);
    KADD = 12; BARID = 2;
    BARF = 2; edge(5, 6, -1, 0.2, 0, 1, C_BAR_LO, C_BAR_HI, 0.7, 0.6, GLM);
    BARF = 1; edge(6, 7, 0, 1, 0, 1, C_BAR_TOP, C_BAR_TOP, 0.7, 0.7, GLM);
    BARF = 0; edge(7, 8, 1, 0.2, 0, 1, C_BAR_HI, C_BAR_LO, 0.8, 0.9, GLM);
    BARID = 3;
    BARF = 0; edge(9, 10, -1, 0.2, 0, 1, C_BAR_LO, C_BAR_HI, 0.9, 0.8, GLR);
    BARF = 1; edge(10, 11, 0, 1, 0, 1, C_BAR_TOP, C_BAR_TOP, 0.6, 0.6, GLR);
    BARF = 2; edge(11, 12, 1, 0.2, 0, 1, C_BAR_HI, C_BAR_LO, 0.1, 0.1, GLR);
    BARF = -1; BARID = 0;
    KADD = 10;
    edge(12, 13, 0, 1, 0, 1, C_WALL_LO, C_WALL_LO, 0.3, 0.3, GLR);
    KADD = 14; WALLUV = true;
    edge(13, 14, 0, 0, 1, 1, C_WALL_LO, C_WALL_HI, 0.5, 0.12, GLR);
    KADD = 10; WALLUV = false;
    edge(14, 15, 0, 1, 0, 1, C_CAP, C_CAP, 0, 0, null);
    KADD = 0;
    edge(15, 16, 1, 0, 0, 1, C_DARK, C_DARK, 0, 0, null);
    this._ground(ch, 17, 1);

    // delineators on top of our two barriers every 24 m: lit only in the headlights
    for (let j = 0; j < RINGS; j += 4) {
      if (RZ[j] === RZ[RINGS - 1]) continue;
      for (const sd of [-1, 1]) {
        const x = RX[j] + sd * (W + 0.36), y = RY[j] + 1.0;
        this._use(ch, 'conc');
        if (sd < 0) col(0.85, 0.85, 0.82, 4.2); else col(0.95, 0.6, 0.1, 4.2);
        cbox(x, y, RZ[j], 0.08, 0.16, 0.05, 0, 1);
        this._use(ch, 'glowN');
        sprite(x, y + 0.08, RZ[j] - 0.03, 0.42, sd < 0 ? 1.3 : 1.5, sd < 0 ? 1.25 : 0.75, sd < 0 ? 1.1 : 0.18, 0.0011);
        B.col[(B.nv - 1) * 4 + 3] = B.col[(B.nv - 2) * 4 + 3] = B.col[(B.nv - 3) * 4 + 3] = B.col[(B.nv - 4) * 4 + 3] = 2;
      }
    }
  }

  // Street lights: right edge and far-left edge at z = 0 mod 40, median (twin arm) at 20 mod 40.
  _buildLamps(ch, zone, z0, z1) {
    for (let z = Math.ceil(z0 / 20) * 20; z < z1; z += 20) {
      let skip = this._lampOff(z);
      for (let i = 0; i < zone.overpasses.length; i++) if (Math.abs(zone.overpasses[i] - z) < 15) skip = true;
      if (skip) continue;
      const cx = this.centerX(z), y = this.height(z);
      if (mod(z, LAMP_STEP) === 0) {
        if (!this._entryLamp(z)) this._lamp(ch, cx - (EDGE + 0.35), y, z, cx - LAMP_REACH);     // (not over the entry's merge)
        this._lamp(ch, cx + EDGE_L + 0.35, y, z, cx + D2 + LAMP_REACH);
      } else {
        this._lamp(ch, cx + MID_U, y, z, cx + LAMP_REACH, cx + D2 - LAMP_REACH);
      }
    }
  }
  _lamp(ch, px, y, z, hx, hx2) {
    this._use(ch, 'conc');
    col3(C_BAR_HI, 0.3);
    cbox(px, y - 0.05, z, 0.55, 0.4, 0.55, 0, 1);                       // plinth
    // a galvanised post as it stands: a base plate bolted to the plinth, a thicker door
    // section at the foot, a round pole tapering to its top, an arm bent over in one sweep
    // and a slim rounded luminaire (until 2026-11-18: square beams and a box head)
    col3(C_METAL, 2.35);
    const yb = y + 0.35, H = y + LAMP_H, lo = this.quality === 'low', ns = lo ? 6 : 10;   // 'low': fewer sides, no nuts
    cbox(px, yb, z, 0.44, 0.035, 0.44, 0, 1);                            // base plate
    if (!lo) for (let i = 0; i < 4; i++) cbox(px + (i & 1 ? 0.16 : -0.16), yb + 0.035, z + (i & 2 ? 0.16 : -0.16), 0.055, 0.045, 0.055, 0, 1);   // nuts
    tube(px, yb, z, px, yb + 1.15, z, 0.14, 0.14, 0.97, ns);              // door section
    tube(px, yb + 1.15, z, px, yb + 1.27, z, 0.136, 0.136, 0.84, ns);     // its shoulder
    tube(px, yb + 1.27, z, px, H - 1.2, z, 0.114, 0.114, 0.62, ns);       // the pole
    const arm = (tx) => {
      const dir = Math.sign(tx - px), r = 0.068;
      col3(C_METAL, 2.35);
      // the bend: a quarter circle of radius 1.05 m from the pole top, in four pieces
      let qx = px, qy = H - 1.2;
      const nb = lo ? 2 : 4, na = lo ? 5 : 8;
      for (let k = 1; k <= nb; k++) {
        const a = k / nb * Math.PI / 2, nx = px + dir * 1.05 * (1 - Math.cos(a)), ny = H - 1.2 + 1.05 * Math.sin(a) - 0.06 * k / nb;
        tube(qx, qy, z, nx, ny, z, r, r, 1, na); qx = nx; qy = ny;
      }
      tube(qx, qy, z, tx - dir * 0.5, H - 0.04, z, r, r, 0.85, na);
      // the luminaire: a flattened, rounded body narrowing to its nose, dark grey
      col(0.16, 0.17, 0.18, 4.1);
      tube(tx - dir * 0.6, H - 0.03, z, tx + dir * 0.52, H - 0.07, z, 0.24, 0.085, 0.72, lo ? 8 : 12);
      disc(tx + dir * 0.52, H - 0.07, z, 0.24 * 0.72, dir, 0, 0, lo ? 8 : 12, 0.085 * 0.72);
      if (!lo) disc(tx - dir * 0.6, H - 0.03, z, 0.24, -dir, 0, 0, 12, 0.085);
      // lens on the underside: lit at night (kind 3)
      col(0.9, 0.9, 0.86, 7);
      quad(tx - dir * 0.42, H - 0.118, z - 0.17, tx + dir * 0.38, H - 0.142, z - 0.13,
        tx + dir * 0.38, H - 0.142, z + 0.13, tx - dir * 0.42, H - 0.118, z + 0.17, 0, -1, 0, 0, 0, 0.1, 0.1);
    };
    arm(hx); if (hx2 !== undefined) arm(hx2);
    this._use(ch, 'glowN');
    sprite(hx, y + LAMP_H - 0.45, z, 4.2, 1.5, 1.05, 0.6, 0.0042);
    if (hx2 !== undefined) sprite(hx2, y + LAMP_H - 0.45, z, 4.2, 1.5, 1.05, 0.6, 0.0042);
  }

  // ------------------------------------------------------------ tunnel

  _buildTunnel(ch, zone, z0, z1) {
    const A = zone.coverA, Bz = zone.coverB;
    // road, lit by the luminaires in its shader. blue: how much weather reaches it (rain blows
    // in and tyres carry water a little way past each mouth; the rest of the tube stays dry)
    this._use(ch, 'tRoad');
    const exp = (z) => 1 - smooth01(Math.min(z - A, Bz - z) / 42);
    for (let j = 0; j < RINGS - 1; j++) {
      const s0 = 0.5 + this._slope(RZ[j]), s1 = 0.5 + this._slope(RZ[j + 1]);
      const e0 = exp(RZ[j]), e1 = exp(RZ[j + 1]);
      colc(0, 0, s0, e0, 1); colc(1, 0, s0, e0, 1);
      colc(2, 0, s1, e1, 1); colc(3, 0, s1, e1, 1);
      quad(RX[j] - W, RY[j], RZ[j], RX[j] + W, RY[j], RZ[j], RX[j + 1] + W, RY[j + 1], RZ[j + 1], RX[j + 1] - W, RY[j + 1], RZ[j + 1], 0, 1, 0, 0, 0, 0, 0);
    }
    // barriers, and the raised walkway behind each, level with the barrier's top
    this._use(ch, 'tConc');
    KADD = 0;
    const bLo = [0.3, 0.29, 0.27], bHi = [0.48, 0.47, 0.44], bTop = [0.5, 0.49, 0.46], wk = [0.4, 0.39, 0.37];
    for (let s = -1; s <= 1; s += 2) {
      for (let j = 0; j < RINGS; j++) barrierPoints(j, s);
      edge(0, 1, -s, 0.2, 0, s, bLo, bHi, 0, 0, null);
      edge(1, 2, -s, 0.2, 0, s, bHi, bHi, 0, 0, null);
      edge(2, 3, 0, 1, 0, s, bTop, bTop, 0, 0, null);
      col3(wk, 0);
      const a = s * (W + 0.46), b = s * (TUN_HW - TUN_PD);
      for (let j = 0; j < RINGS - 1; j++) quad(RX[j] + a, RY[j] + TUN_WK, RZ[j], RX[j] + b, RY[j] + TUN_WK, RZ[j], RX[j + 1] + b, RY[j + 1] + TUN_WK, RZ[j + 1], RX[j + 1] + a, RY[j + 1] + TUN_WK, RZ[j + 1], 0, 1, 0, 0, 0, 0, 0);
    }
    // walls and arched ceiling: one profile from the right walkway over the crown to the left
    // (cladding, the step onto the concrete band, the band, the arch). vColor.g: occlusion.
    this._use(ch, 'tWall');
    const NP = TUN_PU.length, NA = TUN_NA;
    for (let j = 0; j < RINGS; j++) {
      const o = j * PK;
      for (let i = 0; i < NP; i++) { PU[o + i] = TUN_PU[i]; PV[o + i] = TUN_PV[i]; }
    }
    const prof = (kA, kB, hx, hy, oA, oB) => {
      for (let j = 0; j < RINGS - 1; j++) {
        colc(0, 0, oA, 0, 1); colc(1, 0, oB, 0, 1); colc(2, 0, oB, 0, 1); colc(3, 0, oA, 0, 1);
        const a0 = j * PK + kA, b0 = j * PK + kB, a1 = a0 + PK, b1 = b0 + PK;
        quad(RX[j] + PU[a0], RY[j] + PV[a0], RZ[j], RX[j] + PU[b0], RY[j] + PV[b0], RZ[j],
          RX[j + 1] + PU[b1], RY[j + 1] + PV[b1], RZ[j + 1], RX[j + 1] + PU[a1], RY[j + 1] + PV[a1], RZ[j + 1], hx, hy, 0, 0, 0, 0, 0);
      }
    };
    const aoA = (i) => 0.8 + 0.2 * Math.sin(Math.PI * i / NA);
    prof(0, 1, 1, 0, 0.6, 1); prof(1, 2, 0, 1, 0.9, 0.9); prof(2, 3, 1, 0, 0.95, 0.75);
    for (let i = 0; i < NA; i++) prof(3 + i, 4 + i, 0, -1, aoA(i), aoA(i + 1));
    prof(NA + 3, NA + 4, -1, 0, 0.75, 0.95); prof(NA + 4, NA + 5, 0, 1, 0.9, 0.9); prof(NA + 5, NA + 6, -1, 0, 1, 0.6);
    // ribs across the ceiling every 12 m (between the fittings), down to the band as pilasters
    for (let zr = Math.ceil(z0 / 12) * 12; zr < z1; zr += 12) {
      const cx = this.centerX(zr), y = this.height(zr), D = 0.42, w = 0.3;
      const PQ = this._ribPts || (this._ribPts = new Float32Array(4 * (NA + 3)));
      for (let i = 0; i <= NA + 2; i++) {
        // points along the arch (i = 1..NA+1), with the springing's pilaster foot at each end
        let u, v, nu, nv;
        if (i === 0 || i === NA + 2) { const sd = i === 0 ? -1 : 1; u = sd * TUN_HW; v = TUN_PT + 0.14; nu = -sd; nv = 0; }
        else {
          const a = Math.PI * (i - 1) / NA; u = -TUN_HW * Math.cos(a); v = TUN_WALL_H + TUN_RISE * Math.sin(a);
          if (i === 1 || i === NA + 1) { nu = i === 1 ? 1 : -1; nv = 0; }
          else { const gu = u / (TUN_HW * TUN_HW), gv = (v - TUN_WALL_H) / (TUN_RISE * TUN_RISE), l = Math.hypot(gu, gv); nu = -gu / l; nv = -gv / l; }
        }
        PQ[i * 4] = u; PQ[i * 4 + 1] = v; PQ[i * 4 + 2] = u + nu * D; PQ[i * 4 + 3] = v + nv * D;
      }
      for (let i = 0; i <= NA + 1; i++) {
        const u0 = PQ[i * 4], v0 = PQ[i * 4 + 1], q0 = PQ[i * 4 + 2], r0 = PQ[i * 4 + 3];
        const u1 = PQ[i * 4 + 4], v1 = PQ[i * 4 + 5], q1 = PQ[i * 4 + 6], r1 = PQ[i * 4 + 7];
        const mu = (q0 + q1) / 2 - (u0 + u1) / 2, mv = (r0 + r1) / 2 - (v0 + v1) / 2;
        col(1, 0.85, 0, 1);
        quad(cx + q0, y + r0, zr - w, cx + q1, y + r1, zr - w, cx + q1, y + r1, zr + w, cx + q0, y + r0, zr + w, mu, mv, 0, 0, 0, 0, 0);
        quad(cx + u0, y + v0, zr - w, cx + u1, y + v1, zr - w, cx + q1, y + r1, zr - w, cx + q0, y + r0, zr - w, 0, 0, -1, 0, 0, 0, 0);
        quad(cx + u0, y + v0, zr + w, cx + u1, y + v1, zr + w, cx + q1, y + r1, zr + w, cx + q0, y + r0, zr + w, 0, 0, 1, 0, 0, 0, 0);
      }
      for (const i of [0, NA + 2]) {          // the pilasters' feet
        const u0 = PQ[i * 4], v0 = PQ[i * 4 + 1], q0 = PQ[i * 4 + 2];
        quad(cx + u0, y + v0, zr - w, cx + q0, y + v0, zr - w, cx + q0, y + v0, zr + w, cx + u0, y + v0, zr + w, 0, -1, 0, 0, 0, 0, 0);
      }
    }

    // fittings
    this._use(ch, 'tConc');
    const lum = [7.2, 6.7, 5.9];
    // luminaires: a housing hung under the arch, its diffuser lit (by day the threshold and exit
    // zones run them end to end: the extra length is lit by day only, alpha 3)
    for (let zc = Math.floor(z0 / 6) * 6 + 3; zc < z1; zc += 6) {
      const cx = this.centerX(zc), y = this.height(zc), yaw = this.heading(zc), L = 1.6 + tunExtra(zc - A, Bz - zc);
      for (let s = -1; s <= 1; s += 2) {
        const x = cx + s * TUN_LU, yb = y + TUN_LV;
        col(0.32, 0.32, 0.33, 1); cbox(x, yb, zc, 0.5, 0.26, L + 0.14, yaw, 1);
        const lit = (za, zb, a) => { col(lum[0], lum[1], lum[2], a); hrect(x, yb - 0.004, zc, 0.36, za, zb, yaw, -1); };
        lit(-0.8, 0.8, 2);
        if (L > 1.7) { lit(-L / 2, -0.8, 3); lit(0.8, L / 2, 3); }
      }
    }
    // cable trays along the top of each wall, and one under the crown
    for (let s = -1; s <= 1; s += 2) {
      const a = s * TUN_HW, b = s * (TUN_HW - 0.52), c = s * (TUN_HW - 0.06), d = s * (TUN_HW - 0.47), y0 = TUN_PT + 0.32, y1 = y0 + 0.13;
      for (let j = 0; j < RINGS - 1; j++) {
        const xa = RX[j], xb = RX[j + 1], ya = RY[j], yb = RY[j + 1], za = RZ[j], zb = RZ[j + 1];
        col(0.42, 0.43, 0.44, 1);
        quad(xa + a, ya + y0, za, xa + b, ya + y0, za, xb + b, yb + y0, zb, xb + a, yb + y0, zb, 0, -1, 0, 0, 0, 0, 0);
        quad(xa + b, ya + y0, za, xa + b, ya + y1, za, xb + b, yb + y1, zb, xb + b, yb + y0, zb, -s, 0, 0, 0, 0, 0, 0);
        col(0.05, 0.05, 0.055, 1);
        quad(xa + c, ya + y1 - 0.03, za, xa + d, ya + y1 - 0.03, za, xb + d, yb + y1 - 0.03, zb, xb + c, yb + y1 - 0.03, zb, 0, 1, 0, 0, 0, 0, 0);
      }
    }
    {
      const yc = TUN_WALL_H + TUN_RISE - 0.42, hw = 0.32;
      for (let j = 0; j < RINGS - 1; j++) {
        const xa = RX[j], xb = RX[j + 1], ya = RY[j] + yc, yb = RY[j + 1] + yc, za = RZ[j], zb = RZ[j + 1];
        col(0.2, 0.2, 0.21, 1);
        quad(xa - hw, ya, za, xa + hw, ya, za, xb + hw, yb, zb, xb - hw, yb, zb, 0, -1, 0, 0, 0, 0, 0);
        for (const s of [-1, 1]) quad(xa + s * hw, ya, za, xa + s * hw, ya + 0.12, za, xb + s * hw, yb + 0.12, zb, xb + s * hw, yb, zb, s, 0, 0, 0, 0, 0, 0);
      }
      for (let zh = Math.ceil(z0 / 6) * 6 + 1.5; zh < z1; zh += 6) {
        const cx = this.centerX(zh), y = this.height(zh) + yc;
        col(0.35, 0.35, 0.36, 1);
        for (const s of [-1, 1]) cbox(cx + s * (hw - 0.03), y, zh, 0.04, 0.42, 0.04, 0, 0);
      }
    }
    // jet fans in pairs under the crown: silencers, bell mouths, a dark throat with its hub
    for (let z = Math.ceil((z0 - 126) / 240) * 240 + 126; z < z1; z += 240) {
      const cx = this.centerX(z), y = this.height(z), r = 0.56;
      for (const u of [-4.4, 4.4]) {
        const x = cx + u, yc = y + tunArch(u) - 0.92;
        col(0.66, 0.67, 0.68, 1); tcyl(x, yc, z - 1.25, z + 1.25, r);
        col(0.58, 0.59, 0.6, 1); tcyl(x, yc, z - 2.25, z - 1.3, r + 0.05); tcyl(x, yc, z + 1.3, z + 2.25, r + 0.05);
        col(0.16, 0.16, 0.17, 1); tcyl(x, yc, z - 1.3, z - 1.25, r + 0.02); tcyl(x, yc, z + 1.25, z + 1.3, r + 0.02);
        col(0.5, 0.5, 0.52, 1); tcyl(x, yc, z - 2.4, z - 2.25, r + 0.11); tcyl(x, yc, z + 2.25, z + 2.4, r + 0.11);
        for (const e of [-1, 1]) {
          const ze = z + e * 2.4;
          col(0.5, 0.5, 0.52, 1); tring(x, yc, ze, r - 0.02, r + 0.11, e);
          col(0.025, 0.025, 0.028, 1); tcap(x, yc, z + e * 2.1, r - 0.02, e);
          col(0.3, 0.3, 0.32, 1); tcap(x, yc, z + e * 2.02, 0.16, e);
        }
        col(0.3, 0.3, 0.31, 1);
        for (const dz of [-0.75, 0.75]) cbox(x, yc + r - 0.05, z + dz, 0.14, tunArch(u) - 0.92 - r + 0.12, 0.14, 0, 0);
      }
    }
    // SOS stations every 150 m on alternate walls: a framed door to the niche, a lit SOS sign over
    // it and one standing out from the wall, an extinguisher cabinet beside it
    this._use(ch, 'tSign');
    const sgn = this._tunSign;
    for (let z = Math.ceil((z0 - 75) / 150) * 150 + 75; z < z1; z += 150) {
      const s = (Math.floor(z / 150) & 1) ? 1 : -1, cx = this.centerX(z), y = this.height(z), xw = cx + s * (TUN_HW - TUN_PD);
      this._use(ch, 'tConc');
      col(0.62, 0.62, 0.6, 1); wallPanel(xw, y, z, s, -0.95, 0.95, TUN_WK, 3.55, 0.1);
      col(0.08, 0.085, 0.09, 1); wallPanel(xw, y, z, s, -0.75, 0.75, TUN_WK, 3.3, 0.12);
      col(0.16, 0.22, 0.26, 1); wallPanel(xw, y, z, s, -0.55, 0.55, 1.9, 3.0, 0.125);
      col(2.2, 2.1, 1.9, 2); wallPanel(xw, y, z, s, -0.6, 0.6, 3.36, 3.44, 0.125);
      col(0.75, 0.12, 0.08, 1); wallPanel(xw, y, z, s, 1.3, 1.95, 1.25, 2.15, 0.16);
      col(0.6, 0.6, 0.6, 1); cbox(xw - s * 0.4, y + 3.82, z, 0.8, 0.06, 0.06, 0, 0);
      col(0.2, 0.2, 0.21, 1); cbox(xw - s * 0.45, y + 3.88, z, 0.72, 0.56, 0.1, 0, 1);
      this._use(ch, 'tSign');
      sgn(xw, y, z, s, 0, 3.65, 0.8, 0.8, 0, 1.6, 0.13);
      sgn(xw, y, z, s, 1.625, 1.9, 0.5, 0.5, 2, 1.3, 0.165);
      flagSign(xw - s * 0.45, y + 4.16, z, 0.62, 0.5, 0.055, 0);
    }
    // cross passages to the other tube every 300 m (median wall): a green door, a lit exit sign
    // over it and one standing out; on both walls every 50 m, the distance to the nearest two
    for (let z = Math.ceil((z0 - 150) / 300) * 300 + 150; z < z1; z += 300) {
      const s = 1, cx = this.centerX(z), y = this.height(z), xw = cx + s * (TUN_HW - TUN_PD);
      this._use(ch, 'tConc');
      col(0.6, 0.6, 0.58, 1); wallPanel(xw, y, z, s, -0.95, 0.95, TUN_WK, 3.5, 0.1);
      col(0.06, 0.32, 0.16, 1); wallPanel(xw, y, z, s, -0.72, 0.72, TUN_WK, 3.2, 0.13);
      col(0.03, 0.05, 0.04, 1); wallPanel(xw, y, z, s, 0.02, 0.04, 1.2, 3.15, 0.135);
      col(0.2, 0.2, 0.21, 1); cbox(xw - s * 0.45, y + 3.88, z, 0.72, 0.56, 0.1, 0, 1);
      this._use(ch, 'tSign');
      sgn(xw, y, z, s, 0, 3.58, 0.6, 0.6, 1, 1.6, 0.14);
      flagSign(xw - s * 0.45, y + 4.16, z, 0.62, 0.5, 0.055, 1);
    }
    for (let z = Math.ceil(z0 / 50) * 50; z < z1; z += 50) {
      const dp = mod(z - 150, 300), dn = 300 - dp;
      if (dp === 0) continue;
      const cx = this.centerX(z), y = this.height(z);
      for (let s = -1; s <= 1; s += 2) {
        const xw = cx + s * (TUN_HW - TUN_PD), left = s < 0 ? dn : dp;
        this._use(ch, 'tConc');
        col(0.12, 0.12, 0.13, 1); wallPanel(xw, y, z, s, -0.62, 0.62, 1.33, 1.77, 0.025);
        this._use(ch, 'tSign');
        sgn(xw, y, z, s, 0, 1.55, 1.2, 0.4, 8 + left / 50 - 1, 1.15, 0.03);
      }
    }
    // guidance lights along both walls at walkway height
    this._use(ch, 'tConc');
    for (let z = Math.ceil(z0 / 12) * 12 + 6; z < z1; z += 12) {
      const cx = this.centerX(z), y = this.height(z);
      for (let s = -1; s <= 1; s += 2) {
        col(2.6, 2.6, 2.4, 2); wallPanel(cx + s * (TUN_HW - TUN_PD), y, z, s, -0.08, 0.08, 1.1, 1.17, 0.02);
      }
    }
    // lane control gantries every 240 m: a beam hung from the arch, a signal over each lane
    // (green arrows) and the speed limit over each shoulder
    for (let z = Math.ceil(z0 / 240) * 240; z < z1; z += 240) {
      const cx = this.centerX(z), y = this.height(z);
      this._use(ch, 'tConc');
      col(0.36, 0.37, 0.38, 1);
      cbox(cx, y + 6.05, z, 20.4, 0.42, 0.5, 0, 3);
      for (const u of [-6, 6]) cbox(cx + u, y + 6.4, z, 0.16, tunArch(u) - 6.35, 0.16, 0, 0);
      col(0.07, 0.07, 0.075, 1);
      for (let l = 0; l < LANES; l++) cbox(cx + (l - 2) * LANE_W, y + 5.0, z + 0.05, 0.9, 1.05, 0.3, 0, 3);
      for (const u of [-9.6, 9.6]) cbox(cx + u, y + 5.0, z + 0.05, 1.0, 1.05, 0.3, 0, 3);
      this._use(ch, 'tSign');
      for (let l = 0; l < LANES; l++) tsQuad(cx + (l - 2) * LANE_W, y + 5.53, z - 0.105, 0.78, 0.78, 3, 1.8);
      for (const u of [-9.6, 9.6]) tsQuad(cx + u, y + 5.53, z - 0.105, 0.88, 0.88, 5, 1.6);
    }
    this._tubeB = null;
    if (z0 === zone.coverA) this._buildPortal(ch, 0, -1);
    if (z1 === zone.coverB) this._buildPortal(ch, RINGS - 1, 1);
    // every tunnel surface carries its cross-section position for the light (TUN_GLSL)
    for (const k of ['tRoad', 'tWall', 'tConc']) if (ch.b[k]) tunSection(ch.b[k], z0);
    // the oncoming tube's mouth (_buildPortal): its section is taken from its own centreline
    // (scaled so its walls, 0.9 m closer in than ours, sit where the light model has ours)
    if (this._tubeB) { const b = ch.b.tConc, t = this._tubeB, k = TUN_HW / (EDGE_L - D2); for (let i = t[0]; i < t[1]; i++) b.uv[i * 2] = (b.uv[i * 2] - D2) * k; this._tubeB = null; }

    // the hill over the roof
    this._use(ch, 'conc');
    for (let j = 0; j < RINGS - 1; j++) {
      const st = RST[j];
      colc(0, RGR[j], RGG[j], RGB[j], st); colc(1, RGR[j], RGG[j], RGB[j], st);
      colc(2, RGR[j + 1], RGG[j + 1], RGB[j + 1], st); colc(3, RGR[j + 1], RGG[j + 1], RGB[j + 1], st);
      quad(RX[j] - FAR, RY[j] + RD[j], RZ[j], RX[j] + FAR, RY[j] + RD[j], RZ[j], RX[j + 1] + FAR, RY[j + 1] + RD[j + 1], RZ[j + 1], RX[j + 1] - FAR, RY[j + 1] + RD[j + 1], RZ[j + 1], 0, 1, 0, 0, j, 500, j + 1);
    }
    if (this._q.far > 0) this._scenery(ch, 2, z0, z1);
  }

  // A sign on a tunnel wall (side s), centred dz along the road from z and v up, w by h metres,
  // atlas cell `cell` (see makeTunnelSigns), lit at `k`, standing `d` out from the cladding.
  _tunSign(xw, y, z, s, dz, v, w, h, cell, k, d) {
    const [u0, v0, u1, v1] = tunCell(cell);
    col(k, k, k, 1);
    const x = xw - s * d, zl = s < 0 ? z + dz + w / 2 : z + dz - w / 2, zr = s < 0 ? z + dz - w / 2 : z + dz + w / 2;
    quad(x, y + v - h / 2, zl, x, y + v - h / 2, zr, x, y + v + h / 2, zr, x, y + v + h / 2, zl, -s, 0, 0, u0, v0, u1, v1);
  }

  // Headwall at a tunnel mouth. nz = -1 for the entrance (faces the oncoming driver), +1 for the exit.
  // In front of our tube a raked concrete hood stands out from the headwall (0.25 m at the road,
  // PORTAL_P at the crown), so the mouth has a deep reveal in its own shadow; a coping runs
  // along the headwall's top; the oncoming tube is a real opening with its first 60 m inside
  // (walls, roof, its rows of fittings, lit like ours), framed by jambs and a lintel.
  _buildPortal(ch, j, nz) {
    const cx = RX[j], y = RY[j], z = RZ[j], top = RD[j] + 1.2, NA = 8, HW = TUN_HW;
    this._use(ch, 'conc');
    const face = (xa, xb, ya, yb, c, gl) => {
      col3(c, gl + 10);                          // cast concrete
      quad(cx + xa, y + ya, z, cx + xb, y + ya, z, cx + xb, y + yb, z, cx + xa, y + yb, z, 0, 0, nz, xa / 6, ya / 6, xb / 6, yb / 6);
    };
    face(-70, -HW, 0, top, C_WALL_HI, 0.25);
    face(HW, EDGE + MEDIAN - 0.9, 0, top, C_WALL_HI, 0.3);
    face(EDGE + MEDIAN - 0.9, EDGE_L + 0.9, 8.1, top, C_WALL_HI, 0.2);
    face(EDGE_L + 0.9, 100, 0, top, C_WALL_HI, 0.2);
    // lintel over our arch
    col3(C_WALL_HI, 10.25);
    for (let i = 0; i < NA; i++) {
      const a0 = Math.PI * i / NA, a1 = Math.PI * (i + 1) / NA;
      const u0 = -HW * Math.cos(a0), v0 = TUN_WALL_H + TUN_RISE * Math.sin(a0), u1 = -HW * Math.cos(a1), v1 = TUN_WALL_H + TUN_RISE * Math.sin(a1);
      quad(cx + u0, y + v0, z, cx + u1, y + v1, z, cx + u1, y + top, z, cx + u0, y + top, z, 0, 0, nz, u0 / 6, v0 / 6, u1 / 6, top / 6);
    }
    // the walkways' ends, between the barrier's back and the wall
    for (let s = -1; s <= 1; s += 2) {
      quad(cx + s * EDGE, y, z, cx + s * (HW - TUN_PD), y, z, cx + s * (HW - TUN_PD), y + TUN_WK, z, cx + s * (W + 0.46), y + TUN_WK, z, 0, 0, nz, 0, 0, 0.2, 0.2);
    }
    // the hood: inner and outer rings of the mouth's profile, each point standing out from the
    // headwall by its own amount (raked back toward the road, clear of the crash cushion)
    const T = PORTAL_T, NP = NA + 3, IU = this._pIU || (this._pIU = new Float64Array(NP * 5));
    const rake = (v) => 0.25 + (PORTAL_P - 0.25) * Math.min(1, v / (TUN_WALL_H + TUN_RISE + T)) ** 2;
    for (let i = 0; i < NP; i++) {
      let u, v, uo, vo;
      if (i === 0 || i === NP - 1) { const s = i === 0 ? -1 : 1; u = s * HW; v = 0; uo = s * (HW + T); vo = 0; }
      else { const a = Math.PI * (i - 1) / NA; u = -HW * Math.cos(a); v = TUN_WALL_H + TUN_RISE * Math.sin(a); uo = -(HW + T) * Math.cos(a); vo = TUN_WALL_H + (TUN_RISE + T) * Math.sin(a); }
      IU[i * 5] = u; IU[i * 5 + 1] = v; IU[i * 5 + 2] = uo; IU[i * 5 + 3] = vo; IU[i * 5 + 4] = rake(Math.max(v, vo * 0.5 + v * 0.5));
    }
    for (let i = 0; i < NP - 1; i++) {
      const k = i * 5, l = k + 5;
      const u0 = IU[k], v0 = IU[k + 1], o0 = IU[k + 2], w0 = IU[k + 3], p0 = z + nz * IU[k + 4];
      const u1 = IU[l], v1 = IU[l + 1], o1 = IU[l + 2], w1 = IU[l + 3], p1 = z + nz * IU[l + 4];
      const mu = (u0 + u1) / 2, mv = (v0 + v1) / 2 - 3;
      col3(C_WALL_HI, 10.2);                     // front face
      quad(cx + u0, y + v0, p0, cx + u1, y + v1, p1, cx + o1, y + w1, p1, cx + o0, y + w0, p0, 0, 0, nz, u0 / 6, v0 / 6, o1 / 6, w1 / 6);
      col3(C_WALL_LO, 10.1);                     // reveal, in the hood's shade
      quad(cx + u0, y + v0, z, cx + u1, y + v1, z, cx + u1, y + v1, p1, cx + u0, y + v0, p0, -mu, -mv, 0, u0 / 6, 0, u1 / 6, 0.4);
      col3(C_WALL_HI, 10.15);                    // its back, over the top
      quad(cx + o0, y + w0, p0, cx + o1, y + w1, p1, cx + o1, y + w1, z, cx + o0, y + w0, z, mu, mv + 3, 0, o0 / 6, 0, o1 / 6, 0.4);
    }
    // coping along the headwall's top, between the tops of the cutting walls
    {
      const d = RD[j], par = 0.9 * smooth01(d / 2), shelf = 0.8 * Math.min(1, d), tp = d + par;
      const xr = EDGE + shelf + 0.3 * tp + 1.0, xl = EDGE_L + shelf + 0.3 * tp + 1.0;
      col3(C_CAP, 10.1);
      cbox(cx + (xl - xr) / 2, y + top - 0.1, z + nz * 0.15, xl + xr, 0.55, 1.3, 0, 1);
      col3(C_WALL_LO, 10.1);
      cbox(cx + (xl - xr) / 2, y + top - 0.75, z + nz * 0.08, xl + xr, 0.2, 0.16, 0, 0);
    }
    // the oncoming tube: jambs and a lintel standing 1.2 m out, and 60 m of it inside
    const xa2 = EDGE + MEDIAN, xb2 = EDGE_L, HT = 7.2;
    col3(C_WALL_HI, 10.2);
    cbox(cx + xa2 - 0.45, y, z + nz * 0.6, 0.9, HT + 0.9, 1.2, 0, 1);
    cbox(cx + xb2 + 0.45, y, z + nz * 0.6, 0.9, HT + 0.9, 1.2, 0, 1);
    cbox(cx + (xa2 + xb2) / 2, y + HT, z + nz * 0.6, xb2 - xa2, 0.9, 1.2, 0, 3);
    this._use(ch, 'tConc');
    const b = B, v0i = b.nv, depth = 60, rs = nz < 0 ? 1 : -1;
    for (let k = 0; k < depth / SEG; k++) {
      const jA = j + rs * k, jB = jA + rs;
      if (jB < 0 || jB >= RINGS) break;
      const xa = RX[jA], ya = RY[jA], za_ = RZ[jA], xb = RX[jB], yb = RY[jB], zb_ = RZ[jB];
      col(0.11, 0.11, 0.115, 0);                 // road
      quad(xa + xa2, ya, za_, xa + xb2, ya, za_, xb + xb2, yb, zb_, xb + xa2, yb, zb_, 0, 1, 0, 0, 0, 0, 0);
      col(0.5, 0.5, 0.48, 0.6);                  // walls (enamel), roof
      quad(xa + xa2, ya, za_, xb + xa2, yb, zb_, xb + xa2, yb + HT, zb_, xa + xa2, ya + HT, za_, 1, 0, 0, 0, 0, 0, 0);
      quad(xa + xb2, ya, za_, xb + xb2, yb, zb_, xb + xb2, yb + HT, zb_, xa + xb2, ya + HT, za_, -1, 0, 0, 0, 0, 0, 0);
      col(0.26, 0.26, 0.25, 0);
      quad(xa + xa2, ya + HT, za_, xa + xb2, ya + HT, za_, xb + xb2, yb + HT, zb_, xb + xa2, yb + HT, zb_, 0, -1, 0, 0, 0, 0, 0);
      // the fittings, 1.6 m every 6 m (z = 3 mod 6) in two rows
      const zf = Math.min(za_, zb_) + 3, t = (zf - za_) / (zb_ - za_), xf = xa + (xb - xa) * t, yf = ya + (yb - ya) * t;
      col(1.0, 0.93, 0.82, 2);
      for (const u of [-1, 1]) hrect(xf + D2 + u * TUN_LU * (EDGE_L - D2) / TUN_HW, yf + HT - 0.12, zf, 0.32, -0.8, 0.8, 0, -1);
    }
    col(0.005, 0.005, 0.005, 2);                 // where the light runs out
    const jE = Math.max(0, Math.min(RINGS - 1, j + rs * depth / SEG));
    quad(RX[jE] + xa2, RY[jE], RZ[jE], RX[jE] + xb2, RY[jE], RZ[jE], RX[jE] + xb2, RY[jE] + HT, RZ[jE], RX[jE] + xa2, RY[jE] + HT, RZ[jE], 0, 0, nz, 0, 0, 0, 0);
    this._tubeB = [v0i, b.nv];
  }

  // Sun screen over the approach to a tunnel entrance at zEnd (the headwall): a louvred steel
  // canopy SUN_LEN m long on columns behind our right barrier and in the median, girders along
  // both sides and across at every pair of columns, two stringers, and light grey blades 0.34 m
  // wide every 0.8 m, so the light steps down before the mouth and the sun stripes the road
  // (the blades cast shadows). The tunnel sign hangs on its front. Nothing random; it stands
  // clear of the lamps (the last edge pair is 40 m out, the median pole 1 m beside the girder).
  _buildSunscreen(ch, zEnd) {
    const za = zEnd - SUN_LEN, zb = zEnd - PORTAL_P - 0.1, yB = 7.3, X = EDGE + 0.55;
    this._use(ch, 'conc');
    const pt = (z, u) => { const h = this.heading(z); return [this.centerX(z) + u * Math.cos(h), z - u * Math.sin(h), this.height(z)]; };
    for (const dz of [6, 18, 30, SUN_LEN]) {
      const z = zEnd - dz, [xr, zr, yr] = pt(z, -X), [xl, zl, yl] = pt(z, X);
      col3(C_BAR_HI, 0.2);
      cbox(xr, yr - 0.05, zr, 0.6, 0.45, 0.6, 0, 1); cbox(xl, yl - 0.05, zl, 0.6, 0.45, 0.6, 0, 1);
      col(0.17, 0.18, 0.19, 4.0);
      beam(xr, yr + 0.4, zr, xr, yr + yB + 0.8, zr, 0.21, 0.21); beam(xl, yl + 0.4, zl, xl, yl + yB + 0.8, zl, 0.21, 0.21);
      col(0.13, 0.14, 0.15, 4.0);
      beam(xr, yr + yB + 0.25, zr, xl, yl + yB + 0.25, zl, 0.17, 0.32);
    }
    col(0.17, 0.18, 0.19, 4.0);
    for (let z = za - 0.3; z < zEnd - 0.01; z += 6) {
      const z2 = Math.min(z + 6, zEnd);
      for (const u of [-X, X]) { const [x0, z0_, y0] = pt(z, u), [x1, z1_, y1] = pt(z2, u); beam(x0, y0 + yB + 0.45, z0_, x1, y1 + yB + 0.45, z1_, 0.24, 0.42); }
      if (z < zb) for (const u of [-4.4, 4.4]) { const z3 = Math.min(z2, zb), [x0, z0_, y0] = pt(Math.max(z, za), u), [x1, z1_, y1] = pt(z3, u); beam(x0, y0 + yB + 0.62, z0_, x1, y1 + yB + 0.62, z1_, 0.1, 0.12); }
    }
    // (world pass 11) the blades are graded and tilted, as on real sun screens: narrow at the
    // open end and widening toward the mouth (the light steps down evenly instead of in one
    // go), each turned 35 degrees toward the tunnel, so their shadows on the road run from thin
    // pale bars to broad dark ones and overlap softly where the sun is low, instead of one even
    // barcode of 0.34 m bars every 0.8 m
    col(0.6, 0.61, 0.62, 4.0);
    const tc = Math.cos(0.61), ts = Math.sin(0.61);
    for (let z = za + 0.4; z < zb; z += 0.8) {
      const h = this.heading(z), t = (z - za) / (zb - za), w = 0.16 + 0.44 * t * t * (3 - 2 * t);
      const cx = this.centerX(z), y = this.height(z) + yB + 0.79, c = Math.cos(h), sn = Math.sin(h), hw = X + 0.2;
      const dz = w / 2 * tc, dy = w / 2 * ts;
      const P = (u, a, b) => [cx + u * c + a * sn, y + b, z - u * sn + a * c];
      const p0 = P(-hw, -dz, -dy), p1 = P(hw, -dz, -dy), p2 = P(hw, dz, dy), p3 = P(-hw, dz, dy);
      quad(...p0, ...p1, ...p2, ...p3, 0, tc, -ts, 0, 0, 1, 1);
      quad(...p3, ...p2, ...p1, ...p0, 0, -tc, ts, 0, 0, 1, 1);
    }
    // the tunnel sign on the canopy's front
    const [sx, sz, sy] = pt(za - 0.45, 0);
    this._use(ch, 'sign');
    this._signQuad(sx, sy + yB + 1.2, sz, 6.4, 3.2, 3);
  }

  // Sign face looking back down the road (toward -Z). cell 0..5 wide guide signs, 6..9 square ones.
  // alpha 2: floodlit at night (gantries). back: face +Z (the oncoming carriageway).
  _signQuad(cx, cy, z, w, h, cell, alpha = 1, back = false) {
    let u0, u1, v0, v1;
    // 10.. : the same layout in the right half of the atlas (makeSigns2)
    // (20, 21: two more wide cells in the right half, in the row below its squares)
    const hx = cell >= 10 ? 0.5 : 0, c = cell >= 10 ? cell - 10 : cell;
    if (c < 6 || c >= 10) { const row = c < 6 ? c >> 1 : 4; u0 = hx + (c % 2) * 0.25; u1 = u0 + 0.25; v1 = 1 - row * 0.125; v0 = v1 - 0.125; }
    else { u0 = hx + (c - 6) * 0.125; u1 = u0 + 0.125; v0 = 0.5; v1 = 0.625; }
    col(1, 1, 1, alpha);
    const sw = back ? -w / 2 : w / 2;
    quad(cx + sw, cy - h / 2, z, cx - sw, cy - h / 2, z, cx - sw, cy + h / 2, z, cx + sw, cy + h / 2, z, 0, 0, back ? 1 : -1, u0, v0, u1, v1);
  }

  // ------------------------------------------------------------ overhead structures

  _buildGantry(ch, z) {
    const cx = this.centerX(z), y = this.height(z);
    const xr = cx - (EDGE + 0.45), xl = cx + MID_U;
    this._use(ch, 'conc');
    const glo = this.quality === 'low';                                  // 'low': fewer sides, no nuts
    // legs: round steel columns on concrete footings and bolted base plates, a cap and a
    // bracket where the truss sits; the truss of tube chords and lighter tube bracing (until
    // 2026-11-18 square beams throughout)
    for (const lx of [xr, xl]) {
      col3(C_BAR_HI, 0.3); cbox(lx, y - 0.05, z, 0.85, 0.45, 0.85, 0, 1);
      col3(C_METAL, 2.3);
      cbox(lx, y + 0.4, z, 0.62, 0.04, 0.62, 0, 1);
      if (!glo) for (let i = 0; i < 4; i++) cbox(lx + (i & 1 ? 0.23 : -0.23), y + 0.44, z + (i & 2 ? 0.23 : -0.23), 0.06, 0.05, 0.06, 0, 1);
      tube(lx, y + 0.44, z, lx, y + 9.45, z, 0.21, 0.21, 0.92, glo ? 8 : 12);
      disc(lx, y + 9.45, z, 0.21 * 0.92, 0, 1, 0, glo ? 8 : 12);
      cbox(lx, y + 7.3, z, 0.5, 2.2, 1.25, 0, 1);
    }
    col3(C_METAL, 2.3);
    for (const dz of [-0.5, 0.5]) {
      tube(xr, y + 7.5, z + dz, xl, y + 7.5, z + dz, 0.085, 0.085, 1, glo ? 5 : 8);
      tube(xr, y + 9.3, z + dz, xl, y + 9.3, z + dz, 0.085, 0.085, 1, glo ? 5 : 8);
    }
    const n = 9, st = (xl - xr) / n;
    for (let i = 0; i < n; i++) {
      const xa = xr + i * st, xb = xa + st, up = i & 1;
      tube(xa, y + (up ? 9.3 : 7.5), z - 0.5, xb, y + (up ? 7.5 : 9.3), z - 0.5, 0.045, 0.045, 1, glo ? 4 : 6);
      tube(xa, y + 7.5, z - 0.5, xa, y + 7.5, z + 0.5, 0.045, 0.045, 1, glo ? 4 : 6);
    }
    const a = Math.floor(rnd() * 6);
    let b = (a + 1 + Math.floor(rnd() * 5)) % 6;
    // one gantry in three carries a message sign over the fast lanes
    const hv = hash32(this.seed, Math.round(z) * 7 + 3) / 4294967296;
    // what it says follows the weather when the chunk is built and what lies ahead
    if (hv < 0.36) {
      const zn = this._bz, ahead = this._zone(zn.index + 1).id === 'tunnel' || (zn.id === 'tunnel' && z < zn.coverA);
      b = (this.wet || 0) > 0.3 ? 14 : ahead ? 15 : hv < 0.18 ? 20 : 21;
    }
    const panel = (px, cell) => {
      this._use(ch, 'conc');
      // the sign's cabinet: a box with depth and a lip round the face, not a bare sheet
      col3(C_METAL, 4.1, 0.6);
      cbox(px, y + 6.95, z - 0.49, 7.9, 3.7, 0.3, 0, 3);
      this._use(ch, 'sign');
      this._signQuad(px, y + 8.8, z - 0.66, 7.8, 3.6, cell, cell >= 14 ? 1.8 : 2);
      if (cell >= 14) return;
      // two floodlights on short arms under the face, lit at night
      for (const o of [-2.2, 2.2]) {
        this._use(ch, 'conc');
        col3(C_METAL, 2.3);
        beam(px + o, y + 7.0, z - 0.6, px + o, y + 6.55, z - 1.45, 0.03, 0.03);
        col(0.16, 0.17, 0.18, 4.1); cbox(px + o, y + 6.42, z - 1.5, 0.5, 0.16, 0.3, 0, 1);
        col(0.9, 0.9, 0.86, 7);
        quad(px + o - 0.2, y + 6.41, z - 1.62, px + o + 0.2, y + 6.41, z - 1.62, px + o + 0.2, y + 6.41, z - 1.38, px + o - 0.2, y + 6.41, z - 1.38, 0, -1, 0, 0, 0, 0.1, 0.1);
        this._use(ch, 'glowN');
        sprite(px + o, y + 6.38, z - 1.5, 0.9, 1.1, 1.05, 0.95, 0.0012);
      }
    };
    panel(cx - 5.5, a); panel(cx + 4.6, b);
  }

  _buildOverpass(ch, zone, z) {
    const cx = this.centerX(z), y = this.height(z), yaw = this.heading(z), d = this._groundAt(z);
    const sn = Math.sin(yaw), cs = Math.cos(yaw);
    this._use(ch, 'conc');
    if (zone.id === 'trench') {
      if (d < 8) return;
      const reach = 0.8 + 0.3 * (d + 0.9) + 3, xa = -(EDGE + reach), xb = EDGE_L + reach, mid = (xa + xb) / 2, span = xb - xa, wz = 13;
      col3(C_OVER, 10.12);                       // cast concrete (kind 5)
      cbox(cx + mid * cs, y + d - 1.75, z - mid * sn, span, 1.85, wz, yaw, 3);
      col3(C_BAR_HI, 0);
      for (const o of [-wz / 2 + 0.25, wz / 2 - 0.25]) cbox(cx + mid * cs + o * sn, y + d + 0.1, z - mid * sn + o * cs, span, 1.05, 0.4, yaw, 1);
      col3(C_WALL_LO, 10.3);
      cbox(cx + MID_U, y, z, 1.3, d - 1.75, wz - 4, yaw, 0);
    } else {
      // a flyover on its own piers, crossing well above the lamps' light
      const wz = 12, v0 = 8.2, th = 1.7, xa = -210, xb = 250, mid = (xa + xb) / 2, span = xb - xa;
      col3(C_OVER, 10.1);                        // cast concrete (kind 5)
      cbox(cx + mid * cs, y + v0, z - mid * sn, span, th, wz, yaw, 3);
      col3(C_BAR_HI, 0);
      for (const o of [-wz / 2 + 0.25, wz / 2 - 0.25]) cbox(cx + mid * cs + o * sn, y + v0 + th, z - mid * sn + o * cs, span, 1.0, 0.4, yaw, 1);
      col3(C_WALL_LO, 10.25);
      cbox(cx + MID_U, y, z, 1.3, v0, wz - 5, yaw, 0);
      for (const u of [-(EDGE + 5), EDGE_L + 5, -58, -102, -146, 92, 138, 184]) {
        cbox(cx + u * cs, y + d - 2, z - u * sn, 2.2, v0 - d + 2, wz - 5, yaw, 0);
      }
      if (this._q.extras) {       // a few lights riding the flyover
        this._use(ch, 'glowN');
        for (let u = xa + 20; u < xb; u += 46) sprite(cx + u * cs, y + v0 + th + 6.5, z - u * sn, 2.2, LAMP_COL[0], LAMP_COL[1], LAMP_COL[2], 0.0022);
      }
    }
  }

  // ------------------------------------------------------------ roadside furniture

  // Everything within a few metres of the barriers that a driver passes at speed: emergency
  // telephones, cantilever direction signs, CCTV masts and their cabinets in the median,
  // noise walls (glass in the city, steel cassettes by the port) on the viaducts, crash
  // cushions in front of median piers and tunnel mouths, shrubs along the tops of cuttings
  // and street trees at the foot of the viaduct. Its own random stream, so the rest of the
  // chunk is laid out exactly as before. Nothing stands on the road or inside its walls.
  _roadside(ch, zone, k, z0, z1) {
    const r = lcg(hash32(this.seed, this._chunkKey(k) * 977 + 3)), id = zone.id, q = this._q, rs = RS;
    const M = this._rsM || (this._rsM = { x: 0, y: 0, d: 0, cx: 0, ry: 0, elev: false });
    // where a thing stands just outside a barrier: on the barrier top on a viaduct or
    // bridge, else on the verge. side -1: our right, +1: the far edge of the oncoming road
    const mount = (z, side) => {
      const d = this._groundAt(z), cx = this.centerX(z), y = this.height(z), elev = d < -0.8;
      const lat = elev ? (side < 0 ? W + 0.36 : R2_OUT + 0.3) : (side < 0 ? EDGE + 0.42 : EDGE_L + 0.42);
      M.x = cx + side * lat; M.y = y + (elev ? 1.0 : 0); M.d = d; M.cx = cx; M.ry = y; M.elev = elev;
      return M;
    };
    // keep clear of lamp poles, gantries, flyovers and the closure signs
    const clear = (z, reach, lamps = true) => {
      if (lamps && Math.abs(mod(z + 10, 20) - 10) < 1.6) return false;
      for (let i = 0; i < zone.gantries.length; i++) if (Math.abs(zone.gantries[i] - z) < reach + 3) return false;
      for (let i = 0; i < zone.overpasses.length; i++) if (Math.abs(zone.overpasses[i] - z) < reach + 16) return false;
      for (let i = 0; i < zone.closures.length; i++) { const c = zone.closures[i]; if (z > c.z0 - 165 && z < c.z0 + 12) return false; }
      return z > zone.coverB + 6 || z < zone.coverA - 6;
    };
    const inChunk = (z) => z >= z0 && z < z1;

    // emergency telephones, every 480 m on both carriageways
    for (const [side, off] of [[-1, 247], [1, 7]]) {
      const zp = Math.floor(z0 / 480) * 480 + off;
      for (const z of [zp, zp + 480]) {
        if (!inChunk(z) || !clear(z, 2)) continue;
        const m = mount(z, side);
        this._use(ch, 'conc');
        col(0.9, 0.36, 0.05, 4.1); cbox(m.x, m.y, z, 0.34, 1.15, 0.3, 0, 1);
        col(0.12, 0.12, 0.13, 4.1); cbox(m.x - side * 0.06, m.y + 0.55, z, 0.26, 0.42, 0.32, 0, 0);
        col3(C_METAL, 2.35); beam(m.x, m.y + 1.15, z, m.x, m.y + 2.3, z, 0.035, 0.035);
        this._use(ch, 'sign');
        this._signQuad(m.x, m.y + 2.55, z + (side < 0 ? -0.03 : 0.03), 0.6, 0.6, 16, 1, side > 0);
        if (!m.elev) {                               // a cabinet beside it on the verge
          this._use(ch, 'conc');
          col(0.62, 0.64, 0.6, 4.05); cbox(m.x + side * 0.05, m.ry, z + 2.4, 0.5, 1.3, 0.9, 0, 1);
        }
      }
    }

    // a direction sign on a cantilever over the shoulder, one per 700 m or so
    if (id !== 'tunnel' || z0 < zone.coverA || z0 >= zone.coverB) {
      const zs = Math.floor(z0 / 700) * 700 + 333 + Math.floor((hash32(this.seed, Math.floor(z0 / 700)) >>> 24) / 256 * 8) * 20;
      if (inChunk(zs) && clear(zs, 4)) {
        const m = mount(zs, -1), cells = id === 'city' ? [10, 11, 13] : id === 'port' ? [10, 11] : id === 'bridge' ? [12] : id === 'trench' ? [13, 11, 10] : [10];
        const cell = cells[Math.floor(r() * cells.length)], top = m.y + 6.6, px = m.cx - (W - 1.6);
        this._use(ch, 'conc');
        col3(C_METAL, 2.3);
        beam(m.x, m.y, zs, m.x, top + 0.2, zs, 0.13, 0.13);
        beam(m.x, top, zs, px + 2.0, top, zs, 0.07, 0.07);
        beam(m.x, top - 1.6, zs, px + 2.0, top - 1.6, zs, 0.07, 0.07);
        col3(C_METAL, 4.1, 0.6);
        quad(px - 2.1, top - 2.1, zs + 0.05, px + 2.1, top - 2.1, zs + 0.05, px + 2.1, top + 0.0, zs + 0.05, px - 2.1, top + 0.0, zs + 0.05, 0, 0, 1, 0, 0, 1, 0.5);
        this._use(ch, 'sign');
        this._signQuad(px, top - 1.05, zs, 4.2, 2.1, cell, 2);
      }
    }

    // CCTV masts in the median (not on bridges' cable planes), each with its cabinet
    if (id !== 'bridge' || this._q.extras) {
      const zc = Math.floor(z0 / 560) * 560 + 153;
      if (inChunk(zc) && clear(zc, 3)) {
        const cx = this.centerX(zc), y = this.height(zc), x = cx + MID_U - 0.5;
        this._use(ch, 'conc');
        col3(C_BAR_HI, 0.3); cbox(x, y - 0.05, zc, 0.6, 0.3, 0.6, 0, 1);
        col3(C_METAL, 2.35); beam(x, y + 0.25, zc, x, y + 11.5, zc, 0.09, 0.09, 0.6);
        beam(x, y + 11.3, zc, x - 0.9, y + 11.3, zc, 0.04, 0.04);
        col(0.85, 0.86, 0.84, 4.05); cbox(x - 0.95, y + 10.95, zc, 0.24, 0.26, 0.5, 0.35, 1);
        col(0.05, 0.05, 0.06, 4.1); cbox(x - 0.95, y + 10.98, zc - 0.27, 0.16, 0.16, 0.06, 0, 0);
        col(0.62, 0.64, 0.6, 4.05); cbox(x + 0.95, y, zc + 1.4, 0.5, 1.25, 0.8, 0, 1);
        col(0.62, 0.64, 0.6, 4.05); cbox(x + 0.95, y, zc + 2.5, 0.5, 0.95, 0.6, 0, 1);
      }
    }

    // crash cushions: chevron-faced, in front of each median pier and at the tunnel mouths
    const cushion = (z, dir) => {
      const cx = this.centerX(z), y = this.height(z), x = cx + MID_U, L = 3.0, zc = z - dir * L / 2;
      this._use(ch, 'conc');
      col(0.85, 0.62, 0.06, 4.1); cbox(x, y, zc, 0.85, 0.8, L, 0, 1);
      col(0.1, 0.1, 0.1, 4.1);
      for (let i = 1; i < 5; i++) cbox(x, y + 0.04, zc - dir * L / 2 + dir * i * 0.6, 0.88, 0.72, 0.05, 0, 1);
      this._use(ch, 'sign');
      this._signQuad(x, y + 0.42, z - dir * (L + 0.02), 0.8, 0.7, 19, 1, dir < 0);
    };
    if (id === 'city' || id === 'port' || id === 'trench') {
      for (let i = 0; i < zone.overpasses.length; i++) {
        const o = zone.overpasses[i], half = id === 'trench' ? 4.5 : 3.5;
        if (id === 'trench' && this._groundAt(o) < 8) continue;
        if (inChunk(o - half - 0.1)) cushion(o - half - 0.1, 1);
        if (inChunk(o + half + 0.1)) cushion(o + half + 0.1, -1);
      }
    }
    if (id === 'tunnel') {
      if (inChunk(zone.coverA - 0.3)) cushion(zone.coverA - 0.3, 1);
      if (inChunk(zone.coverB + 0.3)) cushion(zone.coverB + 0.3, -1);
    }

    // noise walls on the viaducts: a 4 m post grid on the barrier top, a steel kick
    // panel, then glass (city) or coloured steel cassettes (port, some city runs)
    if ((id === 'city' || id === 'port') && q.density > 0.6) {
      for (const side of [-1, 1]) {
        if (r() > (id === 'city' ? 0.42 : 0.3)) continue;
        const len = 48 + Math.floor(r() * 18) * 4, a = z0 + Math.floor(r() * Math.max(1, (CHUNK - len) / 4)) * 4, b = Math.min(z1, a + len);
        const glassy = id === 'city' && r() < 0.8, tint = glassy ? null : [[0.22, 0.3, 0.27], [0.42, 0.18, 0.12], [0.3, 0.33, 0.36]][Math.floor(r() * 3)];
        // none on the quay side of the port: the container stacks stand against the barrier
        // there and are the port's look (until world pass 10 the conc batch overflowed in port
        // chunks and these walls were silently dropped; the stream is drawn as before)
        if (id === 'port' && side < 0) continue;
        this._nw.push(side, a, b);
        const H = 3.2;
        let px = 0, py = 0, pz = 0, ok = false;
        for (let z = a; z <= b; z += 4) {
          const m = mount(z, side);
          const good = m.elev && clear(z, 1, false);
          const x = m.x + side * 0.05, y = m.y;
          if (good && ok) {
            this._use(ch, 'conc');
            // kick panel (both faces) and, for steel runs, the cassette above it
            col3(C_METAL, 4.15, 0.55);
            quad(px, py, pz, x, y, z, x, y + 0.55, z, px, py + 0.55, pz, -side, 0, 0, 0, 0, 0.5, 0.1);
            quad(px, py, pz, x, y, z, x, y + 0.55, z, px, py + 0.55, pz, side, 0, 0, 0, 0, 0.5, 0.1);
            if (!glassy) {
              col(tint[0], tint[1], tint[2], 4.15);
              quad(px, py + 0.55, pz, x, y + 0.55, z, x, y + H, z, px, py + H, pz, -side, 0, 0, 0, 0, 0.5, 0.4);
              col(tint[0] * 0.8, tint[1] * 0.8, tint[2] * 0.8, 4.15);
              quad(px, py + 0.55, pz, x, y + 0.55, z, x, y + H, z, px, py + H, pz, side, 0, 0, 0, 0, 0.5, 0.4);
            } else {
              this._use(ch, 'glass');
              // dark body, so the headlamps and street lamps do not light the panes up white
              // at night; the tint and the sky in them do the rest
              col(0.1, 0.13, 0.14, 0.32);
              quad(px, py + 0.55, pz, x, y + 0.55, z, x, y + H, z, px, py + H, pz, -side, 0, 0, 0, 0, 1, 1);
              this._use(ch, 'conc');
            }
            col3(C_METAL, 2.3);
            beam(px, py + H, pz, x, y + H, z, 0.06, 0.05);
          }
          if (good) {
            // the post: a rolled H section (the panels slide down between its flanges, so
            // from the road it shows a flange face and, seen along the wall, the channels),
            // on a bolted base plate, with a cap plate (until 2026-11-18 a square bar)
            this._use(ch, 'conc');
            col3(C_METAL, 2.3);
            cbox(x, y, z, 0.26, 0.025, 0.24, 0, 1);
            cbox(x - 0.07, y + 0.025, z, 0.016, H + 0.05, 0.16, 0, 0);
            cbox(x + 0.07, y + 0.025, z, 0.016, H + 0.05, 0.16, 0, 0);
            cbox(x, y + 0.025, z, 0.124, H + 0.05, 0.012, 0, 0);
            cbox(x, y + H + 0.075, z, 0.18, 0.012, 0.18, 0, 1);
          }
          px = x; py = y; pz = z; ok = good;
        }
      }
    }

    // shrubs along the top of a cutting or a tunnel approach, and on the verges at grade
    if (id === 'trench' || id === 'tunnel') {
      const n = Math.round(14 * q.density);
      for (let i = 0; i < n; i++) {
        const z = z0 + 2 + r() * (CHUNK - 4), side = r() < 0.5 ? -1 : 1, cell = [8, 10, 11, 3][Math.floor(r() * 4)], h = 1.0 + r() * 1.4, set = 4.6 + r() * 3.5;
        const d = this._groundAt(z);
        if (d < 1 || !clear(z, 0) || this._underFlyover(z, 14)) continue;
        const e = side < 0 ? EDGE : EDGE_L, top = d + 0.9 * smooth01(d / 2);
        this._tree(ch, this.centerX(z) + side * (e + 0.8 + 0.3 * top + set), this.height(z) + d - 0.15, z, cell === 3 ? h * 0.7 : h, cell, 0.8 + r() * 0.3);
      }
      // a line of poplars now and then
      if (r() < 0.35 && q.density > 0.6) {
        const side = r() < 0.5 ? -1 : 1, set = 9 + r() * 6;
        for (let z = z0 + 4 + r() * 6; z < z1 - 2; z += 7 + r() * 3) {
          const d = this._groundAt(z);
          if (d < 4 || this._underFlyover(z, 14)) continue;
          const e = side < 0 ? EDGE : EDGE_L;
          this._tree(ch, this.centerX(z) + side * (e + 4 + set), this.height(z) + d - 0.2, z, 9 + r() * 4, 9, 0.85 + r() * 0.2);
        }
      }
    }
    // street trees and planters along the foot of the viaduct, where there is ground
    if (id === 'city' || (id === 'port' && q.density > 0.6)) {
      for (const side of [-1, 1]) {
        if (r() > (id === 'city' ? 0.6 : 0.25)) continue;
        const e = side < 0 ? EDGE : EDGE_L;
        for (let z = z0 + 3 + r() * 6; z < z1 - 2; z += 8 + r() * 5) {
          const d = this._groundAt(z);
          if (d > -3 || this._underFlyover(z, 18) || Math.abs(d - this._relOf(zone, z)) > 2) continue;
          const x = this.centerX(z) + side * (e + 2.6 + r() * 0.8), y = this.height(z) + d;
          if (r() < 0.72) this._tree(ch, x, y - 0.1, z, 5.5 + r() * 3.5, r() < 0.7 ? 0 : 1, 0.8 + r() * 0.25);
          else this._tree(ch, x, y - 0.05, z, 1.2 + r() * 0.6, 8, 0.85);
        }
      }
    }
    RS = rs;                                     // _tree draws from the chunk's stream: put it back
  }

  // ------------------------------------------------------------ corridor detail (world pass 10)

  // What stands at the edge of the road besides the barriers themselves, drawn into the
  // chunk's 'det' batch from a random stream of its own (the chunk's layout is untouched) and
  // never on the carriageway, the shoulders or inside the barriers: a galvanised top rail on
  // some runs of the outer barriers; on the walls of cuttings and tunnel approaches a post and
  // rail fence along the top, a cable conduit on brackets, downpipes and now and then an
  // emergency door; in the city, street trees at the foot of the viaduct tall enough for their
  // crowns to stand over the parapet; on bridges, windsocks. Not on 'low'.
  _corridor(ch, zone, k, z0, z1) {
    const id = zone.id, r = lcg(hash32(this.seed, this._chunkKey(k) * 1259 + 77)), med = this.quality === 'medium';
    if (z0 >= zone.coverA && z0 < zone.coverB) return;
    const nwAt = (side, z) => { for (let i = 0; i < this._nw.length; i += 3) if (this._nw[i] === side && z >= this._nw[i + 1] - 2 && z <= this._nw[i + 2] + 2) return true; return false; };
    const ovAt = (z, reach) => { for (let i = 0; i < zone.overpasses.length; i++) if (Math.abs(zone.overpasses[i] - z) < reach) return true; for (let i = 0; i < zone.gantries.length; i++) if (Math.abs(zone.gantries[i] - z) < reach) return true; return false; };
    const phoneAt = (side, z) => { const off = side < 0 ? 247 : 7, m = mod(z - off, 480); return Math.min(m, 480 - m) < 1.5; };
    const signAt = (z) => { const zs = Math.floor(z / 700) * 700 + 333 + Math.floor((hash32(this.seed, Math.floor(z / 700)) >>> 24) / 256 * 8) * 20; return Math.abs(z - zs) < 1.5; };
    const yAt = (j, t) => RY[j] + (RY[j + 1] - RY[j]) * t, xAt = (j, t, lat) => RX[j] + (RX[j + 1] - RX[j]) * t + lat;

    // 1. a galvanised top rail on posts, on runs of the two outer barriers (not over water,
    // where the bridge's railing stands, and not where a noise wall does)
    if (id !== 'bridge') {
      for (const side of [-1, 1]) {
        const lat = side < 0 ? -(W + 0.36) : R2_OUT + 0.3;
        let open = false;
        for (let j = 0; j < RINGS - 1; j++) {
          const za = RZ[j], zb = RZ[j + 1], run = hash32(this.seed, Math.floor(za / 240) * 2 + (side > 0 ? 1 : 0) + 4111) / 4294967296;
          const ok = run < 0.42 && RO[j] > 0.5 && !nwAt(side, za) && !nwAt(side, zb) && !ovAt(za, 16) && !ovAt(zb, 16) && za >= zone.start + 6 && zb <= zone.end - 6 && (za < zone.coverA - 30 || za > zone.coverB + 30);
          if (!ok) { open = false; continue; }
          this._use(ch, 'det');
          col3(C_METAL, 2.06);
          const ya = RY[j] + 1.42, yb = RY[j + 1] + 1.42, xa = RX[j] + lat, xb = RX[j + 1] + lat;
          tube(xa, ya, za, xb, yb, zb, 0.038, 0.038, 1, med ? 5 : 6);
          for (let t = 1; t < 6; t += 2) {
            const z = za + t, f = t / 6;
            if (phoneAt(side, z) || signAt(z) || Math.abs(mod(z, 24)) < 0.3) continue;
            cbox(xAt(j, f, lat), yAt(j, f) + 1.0, z, 0.05, 0.4, 0.05, 0, 0);
          }
          if (!open) disc(xa, ya, za, 0.038, 0, 0, -1, med ? 5 : 6);
          open = true;
        }
      }
    }

    // 2. cuttings and tunnel approaches: the walls' furniture
    if (id === 'trench' || id === 'tunnel') {
      for (const side of [-1, 1]) {
        const u0 = side < 0 ? EDGE : EDGE_L;
        const wallX = (j, h) => { const d = RD[j], shelf = 0.8 * Math.min(1, d); return RX[j] + side * (u0 + shelf + 0.3 * h); };
        const topOf = (j) => RD[j] + 0.9 * smooth01(RD[j] / 2);
        // fence along the top: posts every 2.5 m, two rails (the cap is 0.45 m wide)
        let prev = null;
        this._use(ch, 'det');
        for (let z = Math.ceil(z0 / 2.5) * 2.5; z < z1; z += 2.5) {
          const j = Math.min(RINGS - 2, Math.floor((z - z0) / SEG)), f = (z - RZ[j]) / SEG;
          const d = RD[j] + (RD[j + 1] - RD[j]) * f;
          if (d < 2.2 || ovAt(z, 8)) { prev = null; continue; }
          const tp = d + 0.9 * smooth01(d / 2), x = xAt(j, f, 0) + side * (u0 + 0.8 + 0.3 * tp + 0.3), y = yAt(j, f) + tp;
          col3(C_METAL, 2.06);
          cbox(x, y, z, 0.06, 1.25, 0.06, 0, 0);
          if (prev) {
            beam(prev[0], prev[1] + 1.18, prev[2], x, y + 1.18, z, 0.045, 0.045);
            beam(prev[0], prev[1] + 0.62, prev[2], x, y + 0.62, z, 0.035, 0.035);
          }
          prev = [x, y, z];
        }
        // a cable conduit 2.7 m up on brackets, where the wall is tall enough
        if (!med) {
          for (let j = 0; j < RINGS - 1; j++) {
            if (topOf(j) < 3.6 || topOf(j + 1) < 3.6 || ovAt(RZ[j], 9) || ovAt(RZ[j + 1], 9)) continue;
            const xa = wallX(j, 2.7) - side * 0.1, xb = wallX(j + 1, 2.7) - side * 0.1;
            // (world pass 11) matt grey duct (kind 0, rough: a smooth painted tube caught every
            // lamp at night in one long bright line), a coupling every 3 m, a shade's
            // difference between lengths
            const sh = 0.82 + 0.3 * ((hash32(this.seed, Math.round(RZ[j] / 6) + side * 7) >>> 8) / 16777216);
            col(0.3 * sh, 0.31 * sh, 0.3 * sh, 0.04);
            tube(xa, RY[j] + 2.7, RZ[j], xb, RY[j + 1] + 2.7, RZ[j + 1], 0.07, 0.07, 1, 6);
            col(0.2, 0.205, 0.2, 0.04);
            for (const t of [0, 3]) { const f = t / 6, cx = xa + (xb - xa) * f, cy = yAt(j, f) + 2.7, cz = RZ[j] + t; tube(cx, cy, cz - 0.09, cx, cy, cz + 0.09, 0.085, 0.085, 1, 6); }
            col3(C_METAL, 2.06);
            for (const t of [0, 3]) cbox(xa - side * 0.02 + (xb - xa) * t / 6, yAt(j, t / 6) + 2.58, RZ[j] + t, 0.18, 0.06, 0.06, 0, 0);
          }
        }
        // downpipes every 40 to 70 m, emergency doors every few hundred metres
        for (let z = z0 + 4 + r() * 30; z < z1 - 3; z += 40 + r() * 30) {
          const j = Math.min(RINGS - 2, Math.floor((z - z0) / SEG)), f = (z - RZ[j]) / SEG;
          const tp = topOf(j);
          if (tp < 2.6 || ovAt(z, 10) || phoneAt(side, z)) continue;
          const y = yAt(j, f), xb = wallX(j, 0.15) - side * 0.11, xt = wallX(j, tp - 0.25) - side * 0.11;
          col(0.36, 0.37, 0.36, 4.04);
          tube(xb, y + 0.15, z, xt, y + tp - 0.25, z, 0.075, 0.075, 1, med ? 5 : 6);
          tube(xb, y + 0.15, z, xb + side * 0.05, y + 0.02, z + 0.25, 0.08, 0.08, 1, med ? 5 : 6);
        }
        const dz = Math.floor(z0 / 280) * 280 + 140 + (side < 0 ? 0 : 70);
        if (dz >= z0 + 2 && dz < z1 - 2 && !ovAt(dz, 14) && !phoneAt(side, dz)) {
          const j = Math.min(RINGS - 2, Math.floor((dz - z0) / SEG)), f = (dz - RZ[j]) / SEG;
          if (topOf(j) > 3.2) {
            const y = yAt(j, f), xw = (h) => xAt(j, f, 0) + side * (u0 + 0.8 * Math.min(1, RD[j]) + 0.3 * h) - side * 0.02;
            this._use(ch, 'det');
            // frame, leaf and a green exit plate over it, a lamp that lights at night
            col(0.2, 0.21, 0.2, 4.04);
            quad(xw(0), y, dz - 0.62, xw(0), y, dz + 0.62, xw(2.35), y + 2.35, dz + 0.62, xw(2.35), y + 2.35, dz - 0.62, -side, 0, 0, 0, 0, 1, 1);
            col(0.16, 0.3, 0.22, 4.04);
            quad(xw(0) - side * 0.02, y + 0.02, dz - 0.5, xw(0) - side * 0.02, y + 0.02, dz + 0.5, xw(2.15) - side * 0.02, y + 2.17, dz + 0.5, xw(2.15) - side * 0.02, y + 2.17, dz - 0.5, -side, 0, 0, 0, 0, 1, 1);
            col(0.05, 0.55, 0.22, 4.05);
            cbox(xw(2.6) - side * 0.04, y + 2.5, dz, 0.06, 0.28, 0.7, 0, 1);
            if (this._q.extras) { this._use(ch, 'glowN'); sprite(xw(2.6) - side * 0.12, y + 2.64, dz, 0.9, 0.3, 1.2, 0.5, 0.0012); }
          }
        }
      }
    }

    // 3. city: in about half the gaps of 16 m or more in the first row, a low or mid-rise
    // block (roof from 4 m under the deck to 8 m over it, plant and tanks on it) stands only
    // 1.2 to 2.6 m off the deck edge, so the street feels close; then plane trees and limes at
    // the foot of the viaduct in what gaps are left, tall enough (15 to 20 m) for their crowns
    // to stand over the parapet
    if (id === 'city') {
      const occ = this._occ, TL = ch.trees, TS = TREE_STRIDE;
      const freeAt = (side, z, pad) => { for (let i = 0; i < occ.length; i += 4) if (occ[i] === side && z > occ[i + 1] - pad && z < occ[i + 2] + pad) return false; return true; };
      const treeIn = (side, za, zb, e, dep) => {
        for (let i = 0; i < TL.n; i++) {
          const o = i * TS, z = TL.f[o + 3]; if (z < za - 3 || z > zb + 3) continue;
          const lat = (TL.f[o + 1] - this.centerX(z)) * side;
          if (lat > e - 1 && lat < e + dep + 4) return true;
        }
        return false;
      };
      const rs = RS;
      for (const side of [-1, 1]) {
        const e = side < 0 ? EDGE : EDGE_L;
        // gaps in the first row inside this chunk
        const cuts = [z0 - 1e3, z0 - 1e3, z1 + 1e3, z1 + 1e3];
        for (let i = 0; i < occ.length; i += 4) if (occ[i] === side) cuts.push(occ[i + 1], occ[i + 2]);
        const iv = [];
        for (let i = 0; i < cuts.length; i += 2) iv.push([cuts[i], cuts[i + 1]]);
        iv.sort((a, b) => a[0] - b[0]);
        let reach = z0 - 1e3;
        for (const [a, b] of iv) {
          const ga = Math.max(reach, z0 + 2) + 2, gb = Math.min(a, z1 - 2) - 2;
          if (gb - ga >= 14 && r() < 0.55) {
            const len = Math.min(30, gb - ga), zc = ga + r() * (gb - ga - len) + len / 2, set = 1.2 + r() * 1.4, dep = 10 + r() * 9;
            const d = this._groundAt(zc);
            // (its walls toned down: a pale block a metre or two off the deck caught the street
            // lamps and read as a blank white box at night)
            if (Math.abs(d - this._relOf(zone, zc)) < 1.5 && d < -9 && !this._underFlyover(zc, len / 2 + 12) && !ovAt(zc, len / 2 + 12) && !treeIn(side, zc - len / 2, zc + len / 2, e + set, dep)) {
              const H = Math.max(9, -d - 4 + r() * 12);
              this._gapLit = true;           // (world pass 11) its windows light up more often at night: see KITB_MAIN
              this._building(ch, this.centerX(zc) + side * (e + set + dep / 2), this.height(zc) + d - 1.5, zc, dep, H + 1.5, len, this.heading(zc), Math.floor(r() * BLDG_TINTS.length), r(), r(), r(), true, side, e + set, true, 0.58);
              this._gapLit = false;
              occ.push(side, zc - len / 2, zc + len / 2, set);
            }
          }
          reach = Math.max(reach, b);
        }
        if (r() < 0.25) continue;
        for (let z = z0 + 3 + r() * 8; z < z1 - 3; z += 9 + r() * 7) {
          const d = this._groundAt(z);
          if (d > -9 || Math.abs(d - this._relOf(zone, z)) > 2 || this._underFlyover(z, 22) || !freeAt(side, z, 5.5) || ovAt(z, 18)) continue;
          const h = 14.5 + r() * 4.5, x = this.centerX(z) + side * (e + 5.4 + r() * 1.8), y = this.height(z) + d - 0.1;
          this._treeInst(ch, x, y, z, h, r() < 0.6 ? 0 : 1, 0.82 + r() * 0.22, r() * Math.PI);
        }
      }
      RS = rs;
      this._streetLevel(ch, zone, k, z0, z1, ovAt);
    }

    // 4. port: the rails of the siding at the foot of the road on the quay side (its ballast
    // and sleepers are the ground shader's), and now and then a few container wagons standing
    // on it
    if (id === 'port') {
      const lat = -(EDGE + 6.8), okP = (j) => RO[j] > 0.5 && Math.abs(RD[j] + 5) < 1.2;
      this._use(ch, 'det');
      for (let j = 0; j < RINGS - 1; j++) {
        if (!okP(j) || !okP(j + 1)) continue;
        for (const g of [-0.72, 0.72]) {
          const xa = RX[j] + lat + g, xb = RX[j + 1] + lat + g, ya = RY[j] + RD[j] + 0.22, yb = RY[j + 1] + RD[j + 1] + 0.22;
          col(0.3, 0.21, 0.15, 2.2); beam(xa, ya, RZ[j], xb, yb, RZ[j + 1], 0.04, 0.075);
          col(0.62, 0.62, 0.6, 2.1); beam(xa, ya + 0.08, RZ[j], xb, yb + 0.08, RZ[j + 1], 0.036, 0.008);
        }
      }
      let zw = z0 + 6 + r() * 30;
      const nW = r() < 0.45 ? 0 : 1 + Math.floor(r() * 3);
      for (let w = 0; w < nW; w++) {
        const L = 18.4, zc = zw + L / 2;
        zw += L + 1.4;
        if (zc + L / 2 > z1 - 2) break;
        const j = Math.min(RINGS - 2, Math.floor((zc - z0) / SEG));
        if (!okP(j) || !okP(j + 1) || this._underFlyover(zc, 20)) continue;
        const x = this.centerX(zc) + lat, y = this.height(zc) + this._groundAt(zc), yaw = this.heading(zc);
        col(0.12, 0.12, 0.13, 4.1);
        cbox(x, y + 0.85, zc, 2.5, 0.32, L, yaw, 1);                                     // the frame
        for (const dz of [-L / 2 + 2.2, L / 2 - 2.2]) cbox(x, y + 0.25, zc + dz, 2.1, 0.6, 2.6, yaw, 1);   // bogies
        // its load: a 40 ft box, or two 20 ft ones
        const cc = CONTAINER_COLS[Math.floor(r() * CONTAINER_COLS.length)], sh = 0.75 + r() * 0.35;
        col(cc[0] * sh, cc[1] * sh, cc[2] * sh, 4.35);
        if (r() < 0.5) box(x, y + 1.17, zc, 2.44, 2.6, 12.2, yaw, 6, 6, 0, 0, 1);
        else for (const dz of [-3.1, 3.1]) box(x, y + 1.17, zc + dz, 2.44, 2.6, 6.06, yaw, 6, 6, 0, 0, 1);
      }
    }

    // 5b. bridges (world pass 11): a maintenance walkway outside each deck edge over the water
    // (open steel grating on brackets beyond the cable anchors, a railing with a kick plate on
    // its outer edge), and at each cable's foot its anchor socket and a damper tube
    if (id === 'bridge') {
      this._use(ch, 'det');
      for (const side of [-1, 1]) {
        const u0 = side < 0 ? EDGE : EDGE_L, ui = u0 + 1.75, uo = u0 + 2.85;
        for (let j = 0; j < RINGS - 1; j++) {
          if (RO[j] > 0.5 || RO[j + 1] > 0.5) continue;
          let atP = false;
          for (let i = 0; i < zone.pylons.length; i++) if (RZ[j + 1] > zone.pylons[i].z - 5 && RZ[j] < zone.pylons[i].z + 5) atP = true;
          if (atP) continue;                         // it passes behind the leg
          const xa = RX[j] + side * ((ui + uo) / 2), xb = RX[j + 1] + side * ((ui + uo) / 2), ya = RY[j] - 0.42, yb = RY[j + 1] - 0.42;
          col(0.2, 0.21, 0.21, 2.25);
          beam(xa, ya, RZ[j], xb, yb, RZ[j + 1], (uo - ui) / 2, 0.03);                     // grating
          col3(C_METAL, 2.25);
          for (const u of [ui, uo]) beam(RX[j] + side * u, ya - 0.12, RZ[j], RX[j + 1] + side * u, yb - 0.12, RZ[j + 1], 0.04, 0.1);   // stringers
          const xo = (jj) => RX[jj] + side * (uo - 0.03), yo = (jj) => RY[jj] - 0.39;
          beam(xo(j), yo(j) + 1.1, RZ[j], xo(j + 1), yo(j + 1) + 1.1, RZ[j + 1], 0.03, 0.03);
          beam(xo(j), yo(j) + 0.55, RZ[j], xo(j + 1), yo(j + 1) + 0.55, RZ[j + 1], 0.02, 0.02);
          beam(xo(j), yo(j) + 0.08, RZ[j], xo(j + 1), yo(j + 1) + 0.08, RZ[j + 1], 0.008, 0.08);    // kick plate
          for (const t of [0, 2, 4]) {
            const f = t / 6, x = xo(j) + (xo(j + 1) - xo(j)) * f, y = yo(j) + (yo(j + 1) - yo(j)) * f;
            cbox(x, y, RZ[j] + t, 0.05, 1.12, 0.05, 0, 0);
          }
          // a bracket under it every 6 m, back to the deck's edge
          beam(RX[j] + side * (u0 + 1.0), RY[j] - 1.4, RZ[j], RX[j] + side * uo, RY[j] - 0.55, RZ[j], 0.05, 0.08);
        }
      }
      const step = this._q.cableStep;
      for (let z = Math.ceil(z0 / step) * step; z < z1; z += step) {
        for (let i = 0; i < zone.pylons.length; i++) {
          const p = zone.pylons[i], dist = Math.abs(z - p.z);
          if (dist === 0 || dist > p.reach) continue;
          const v = 60 + 50 * (dist / p.reach), off = 27.4 - (23.4 / 118) * v;
          const pcx = this.centerX(p.z) + DECK_C, py = this.height(p.z) + v, cx = this.centerX(z), y = this.height(z) + 0.5;
          const pz = p.z + (z > p.z ? 1.6 : -1.6);
          for (const [ax, tx] of [[cx - (EDGE + 1.0), pcx - off], [cx + EDGE_L + 1.0, pcx + off]]) {
            let dx = tx - ax, dy = py - y, dz = pz - z;
            const L = Math.hypot(dx, dy, dz); dx /= L; dy /= L; dz /= L;
            col(0.24, 0.25, 0.26, 2.3);
            tube(ax, y - 0.05, z, ax + dx * 1.5, y - 0.05 + dy * 1.5, z + dz * 1.5, 0.3, 0.3, 0.75, 8);        // the socket
            col(0.3, 0.31, 0.32, 2.3);
            tube(ax + dx * 1.5, y + dy * 1.5, z + dz * 1.5, ax + dx * 2.3, y + dy * 2.3, z + dz * 2.3, 0.24, 0.24, 0.85, 8);   // its seal boot
            // a damper from 5 m up the cable down to the deck's edge
            const hx = ax + dx * 5.0, hy = y + dy * 5.0, hz = z + dz * 5.0, fx = ax - Math.sign(ax - cx) * 0.55;
            col(0.16, 0.17, 0.18, 2.3);
            tube(fx, y - 0.1, z, hx, hy, hz, 0.07, 0.07, 1, 6);
          }
        }
      }
    }

    // 6. port, beyond the oncoming carriageway (world pass 12). From the chase camera the left of
    // the frame was the median barrier and sky over the tops of a few low stacks and a shed far
    // off: the yard lies 5 m under the road, so only what stands taller than about two tiers
    // shows. Its own generator (the chunk's streams are drawn as before): the left yard's stacks
    // raised, in some chunks an empties depot (stacks of four to six, mostly in one or two
    // lines' colours); a rubber-tyred gantry crane over them in about half the chunks, its
    // spreader lowered over a stack; two more floodlight masts behind the shed; past the shed
    // a field of container blocks (one box a block, the containers drawn by the shader as a
    // ship's cargo is) with a gantry over it now and then, and a row of plain sheds beyond.
    if (id === 'port' && this._pz === z0) {
      const rp = lcg(hash32(this.seed, this._chunkKey(k) * 977 + 4243)), nominal = -5, CC = CONTAINER_COLS, hi = !med;
      const pickC = () => CC[Math.floor(rp() * CC.length)];
      this._use(ch, 'det');
      const gantry = (z, xa, xb, H, yel, ys) => {
        const cx0 = this.centerX(z), y = this.height(z) + nominal;
        xa += cx0; xb += cx0;
        const cA = yel ? [0.82, 0.55, 0.05] : [0.8, 0.8, 0.77];
        col(cA[0], cA[1], cA[2], 4.2);
        for (const dz of [-6, 6]) { beam(xa, y + 1.2, z + dz, xa, y + H, z + dz, 0.45, 0.45); beam(xb, y + 1.2, z + dz, xb, y + H, z + dz, 0.45, 0.45); beam(xa, y + H, z + dz, xb, y + H, z + dz, 0.5, 0.75); }
        for (const xx of [xa, xb]) { beam(xx, y + 1.2, z - 6.6, xx, y + 1.2, z + 6.6, 0.45, 0.5); beam(xx, y + H - 1.1, z - 6, xx, y + H - 1.1, z + 6, 0.35, 0.45); }
        beam(xa, y + 4, z - 6, xa, y + H - 2, z + 6, 0.18, 0.18); beam(xb, y + 4, z + 6, xb, y + H - 2, z - 6, 0.18, 0.18);
        col(0.08, 0.08, 0.09, 4.0);
        for (const dz of [-6, 6]) for (const xx of [xa, xb]) cbox(xx, y, z + dz, 1.3, 1.2, 2.6, 0, 1);       // wheel bogies
        // the trolley with the cab under it, the engine house low on one side, the spreader on its ropes
        const tx = xa + (xb - xa) * (0.3 + 0.4 * rp());
        col(0.76, 0.76, 0.73, 4.2); cbox(tx, y + H + 0.75, z, 4.2, 2.2, 5.2);
        col(0.14, 0.15, 0.16, 4.1); cbox(tx + 1.4, y + H - 2.6, z - 1.6, 1.8, 2.1, 1.9);
        col(cA[0] * 0.9, cA[1] * 0.9, cA[2] * 0.9, 4.2); cbox(xb, y + 8.5, z + 7.6, 2.0, 3.0, 2.6);
        col(0.1, 0.1, 0.11, 2.1);
        for (const o of [-2.2, 2.2]) beam(tx, y + H + 0.6, z + o, tx, ys + 0.5, z + o, 0.04, 0.04);
        col(0.85, 0.6, 0.05, 4.2); cbox(tx, ys, z, 2.5, 0.45, 12.2, 0, 1);
        if (this._q.extras) { this._use(ch, 'glowN'); sprite(tx, y + H - 0.4, z, 3.0, 1.0, 0.9, 0.75, 0.0026); this._use(ch, 'det'); }
      };
      // the left yard's stacks raised
      const empt = rp() < 0.55, cA = pickC(), cB = pickC();
      const gz = z0 + 16 + rp() * 88, rtg = rp() < 0.55 && !this._underFlyover(gz, 24);
      const L = this._pL;
      let ysp = this.height(gz) + nominal + 2.6 * 3 + 1.5;
      for (let i = 0; i < L.length; i += 4) {
        const x = L[i], yt = L[i + 1], z = L[i + 2], n = L[i + 3], under = rtg && Math.abs(z - gz) < 9;
        let e = empt ? 1 + Math.floor(rp() * 3.4) : rp() < 0.75 ? 1 + Math.floor(rp() * 1.7) : 0;
        e = Math.max(0, Math.min(e, (under ? 5 : empt ? 6 : 4) - n));
        for (let t = 0; t < e; t++) {
          const c = rp() < (empt ? 0.55 : 0.15) ? (rp() < 0.6 ? cA : cB) : pickC(), sh = 0.75 + rp() * 0.35;
          col(c[0] * sh, c[1] * sh, c[2] * sh, 4.35);
          box(x, yt + t * 2.6, z, 2.44, 2.6, 12.2, 0, 6, 6, 0, 0, t === e - 1 ? 1 : 0);
        }
        if (under) ysp = Math.max(ysp, yt + e * 2.6 + 1.2);
      }
      if (rtg) gantry(gz, EDGE_L + 8.6, EDGE_L + 21.4, 18.5, rp() < 0.7, Math.min(ysp, this.height(gz) + nominal + 15.5));
      // two more masts behind the shed
      const S = this._pS, back = S ? S[1] : EDGE_L + 100;
      for (const zm of [z0 + 30, z0 + 90]) this._portMast(ch, this.centerX(zm) + back + 14, this.height(zm) + nominal, zm, 30, 'det');
      this._use(ch, 'det');
      // the far field: rows of container blocks across, a block 22 to 50 m along, aisles between
      if (!this._pT) {
        const f0 = back + 26, rows = hi ? 3 : 2;
        let z = z0 + 3 + rp() * 6;
        while (z < z1 - 14) {
          const bl = Math.min(22 + rp() * 28, z1 - 3 - z), zc = z + bl / 2, cx0 = this.centerX(zc), y = this.height(zc) + nominal;
          let x = f0;
          for (let r2 = 0; r2 < rows; r2++) {
            const dep = 12 + rp() * 10, tiers = 2 + Math.floor(rp() * 3.6);
            if (rp() < 0.88) { col(0.38, 0.36, 0.33, 4.55); box(cx0 + x + dep / 2, y, zc, dep, tiers * 2.6, bl, 0, 6, 6, 0, 0, 1); }
            x += dep + 9 + rp() * 6;
          }
          z += bl + 7 + rp() * 6;
        }
        if (rp() < 0.5) { const zg = z0 + 20 + rp() * 80; gantry(zg, f0 - 3, f0 + 25, 20, rp() < 0.6, this.height(zg) + nominal + 13.5); }
        // plain sheds beyond: walls in cladding, a ridge roof
        if (hi && !this._pC) {
          let zs = z0 + rp() * 20;
          while (zs < z1 - 20) {
            const len = 30 + rp() * 50, dep = 30 + rp() * 25, hgt = 9 + rp() * 9, zc = zs + Math.min(len, z1 - zs) / 2, l2 = Math.min(len, z1 - zs);
            const cx0 = this.centerX(zc), y = this.height(zc) + nominal, x = cx0 + f0 + 110 + rp() * 40 + dep / 2;
            const wc = [[0.62, 0.62, 0.6], [0.2, 0.3, 0.42], [0.74, 0.74, 0.72], [0.42, 0.2, 0.15], [0.36, 0.37, 0.38]][Math.floor(rp() * 5)], rise = dep * 0.08;
            col(wc[0], wc[1], wc[2], 4.65); box(x, y, zc, dep, hgt, l2, 0, 6, 6, 0, 0, 0);
            for (const [zz, nz] of [[zc - l2 / 2, -1], [zc + l2 / 2, 1]]) quad(x - dep / 2, y + hgt, zz, x + dep / 2, y + hgt, zz, x, y + hgt + rise, zz, x, y + hgt + rise, zz, 0, 0, nz, 0, 0, 1, 1);
            col(0.5, 0.51, 0.51, 4.65);
            quad(x - dep / 2, y + hgt, zc - l2 / 2, x, y + hgt + rise, zc - l2 / 2, x, y + hgt + rise, zc + l2 / 2, x - dep / 2, y + hgt, zc + l2 / 2, -0.16, 1, 0, 0, 0, 1, 1);
            quad(x, y + hgt + rise, zc - l2 / 2, x + dep / 2, y + hgt, zc - l2 / 2, x + dep / 2, y + hgt, zc + l2 / 2, x, y + hgt + rise, zc + l2 / 2, 0.16, 1, 0, 0, 0, 1, 1);
            zs += l2 + 8 + rp() * 20;
          }
        }
      }
    }

    // 5. bridges: a windsock on a mast at the deck's outer edge every 360 m or so
    if (id === 'bridge') {
      const zw = Math.floor(z0 / 360) * 360 + 190;           // between two cable anchors (every 20 m) and clear of the lamps
      if (zw >= z0 && zw < z1 && zw > zone.start + 160 && zw < zone.end - 160) {
        let near = false;
        for (let i = 0; i < zone.pylons.length; i++) if (Math.abs(zone.pylons[i].z - zw) < 30) near = true;
        if (!near) {
          const side = (Math.floor(zw / 360) & 1) ? 1 : -1, cx = this.centerX(zw), y = this.height(zw);
          const x = cx + side * ((side < 0 ? EDGE : EDGE_L) + 0.8);
          this._use(ch, 'det');
          col3(C_METAL, 2.06);
          cbox(x, y - 0.1, zw, 0.4, 0.1, 0.4, 0, 1);
          tube(x, y, zw, x, y + 6.6, zw, 0.06, 0.06, 0.8, 6);
          // the sock: a cone of five bands, red and white, blown out downwind and sagging a little
          const L = 2.6, dx = 0.93, dy = -0.36;
          for (let b = 0; b < 5; b++) {
            const t0 = b / 5, t1 = (b + 1) / 5;
            if (b & 1) col(0.85, 0.84, 0.8, 4.2); else col(0.9, 0.22, 0.05, 4.2);
            const ra = 0.32 - 0.16 * t0, rb = 0.32 - 0.16 * t1;
            tube(x + side * dx * L * t0, y + 6.4 + dy * L * t0, zw, x + side * dx * L * t1, y + 6.4 + dy * L * t1, zw, ra, ra, rb / ra, 8);
          }
          col3(C_METAL, 2.06);
          tube(x, y + 6.4, zw, x + side * 0.1, y + 6.4, zw, 0.34, 0.34, 1, 8);
        }
      }
    }
  }

  // Street level beside a city viaduct (world pass 11; medium and high, not under flyovers or
  // overpasses): along the wall's foot a service lane (its asphalt, bay ticks and kerb are the
  // ground shader's, see the foot-of-viaduct block in CONC_MAIN) with parked cars (the traffic
  // pack's models, ParkedCars in buildings.js) in 6 m bays at z = 3 mod 6, or a pedestrian
  // guardrail along the kerb where a 30 m block has no parking; on the kerb wooden utility
  // poles every 30 m (at z = 0 mod 30, so their lines meet across chunks; a pole on a chunk's
  // end is written by both chunks, identically) with power lines on a crossarm and a telephone
  // cable lower down, a street lamp on every other pole (lit at night, with its pool on the
  // ground), now and then a cabinet at a pole's foot and a bus shelter on the pavement. Nothing
  // stands where a gap block, a side street or a billboard is (_occ entries set under 4.6 m),
  // and the cars keep off any pavement (a first-row building nearer than 5.6 m). Its own
  // random stream: the chunk's layout is untouched.
  _streetLevel(ch, zone, k, z0, z1, ovAt) {
    const occ = this._occ, r2 = lcg(hash32(this.seed, this._chunkKey(k) * 3491 + 211)), med = this.quality === 'medium';
    const gy = (z) => this.height(z) + this._groundAt(z);
    const ok = (z) => { const d = this._groundAt(z); return d < -9 && Math.abs(d + 14) < 1.5 && !this._underFlyover(z, 12) && !ovAt(z, 14); };
    const blockedBy = (side, za, zb, setMax) => { for (let i = 0; i < occ.length; i += 4) if (occ[i] === side && occ[i + 3] < setMax && zb > occ[i + 1] && za < occ[i + 2]) return true; return false; };
    const SPAN = 30, NP = CHUNK / SPAN;
    for (const side of [-1, 1]) {
      const e = side < 0 ? EDGE : EDGE_L;
      const X = (z, foot) => this.centerX(z) + side * (e + foot);
      // the poles of this chunk (and the one on its far end) and which spans between them hold
      const pOk = [], sOk = [];
      for (let i = 0; i <= NP; i++) { const z = z0 + i * SPAN; pOk.push(ok(z) && !blockedBy(side, z - 1, z + 1, 4.6)); }
      for (let i = 0; i < NP; i++) {
        const za = z0 + i * SPAN, zb = za + SPAN;
        sOk.push(pOk[i] && pOk[i + 1] && ok(za + SPAN / 2) && !blockedBy(side, za, zb, 4.6));
      }
      this._use(ch, 'det');
      // (second look) on about half the 240 m runs of a side the line is carried on tall poles
      // (16.6 m to the 10.6 of a plain one), so their crossarms and wires stand above the
      // parapet and line the view from the deck, as overhead lines do along a city street. A pole
      // between a tall run and a plain one carries both crossarms. sTop: a span's pole top.
      const sTop = (gs) => (hash32(this.seed, Math.floor(gs * SPAN / 240) * 2 + (side > 0 ? 1 : 0) + 9973) / 4294967296 < 0.5 ? 16.6 : 10.6);
      // poles, crossarms and insulators, lamps, cabinets
      for (let i = 0; i <= NP; i++) {
        if (!pOk[i] || !((i > 0 && sOk[i - 1]) || (i < NP && sOk[i]))) continue;
        const z = z0 + i * SPAN, hd = this.heading(z), x = X(z, 3.85), y = gy(z), gi = Math.round(z / SPAN);
        const hp = hash32(this.seed, gi * 2 + (side > 0 ? 1 : 0) + 8807) / 4294967296;
        const tA = i > 0 && sOk[i - 1] ? sTop(gi - 1) : 0, tB = i < NP && sOk[i] ? sTop(gi) : 0, top = Math.max(tA, tB);
        col(0.2, 0.15, 0.1, 4.3);                                           // creosoted wood
        tube(x, y - 0.3, z, x, y + top, z, top > 11 ? 0.17 : 0.15, top > 11 ? 0.17 : 0.15, top > 11 ? 0.6 : 0.68, med ? 5 : 6);
        const ca = Math.cos(hd), sa = Math.sin(hd);
        for (const t of [10.6, 16.6]) {
          if (tA !== t && tB !== t) continue;
          col(0.16, 0.12, 0.08, 4.3);
          cbox(x, y + t - 1.05, z, 2.3, 0.12, 0.1, hd, 1);                  // crossarm (across the road)
          col(0.55, 0.36, 0.25, 4.3);
          for (const u of [-0.95, 0, 0.95]) cbox(x + u * ca, y + t - 0.99, z - u * sa, 0.08, 0.2, 0.08, 0, 0);    // insulators
        }
        col(0.06, 0.06, 0.065, 2.5);
        cbox(x - side * 0.17 * ca, y + 7.05, z + side * 0.17 * sa, 0.12, 0.16, 0.12, 0, 1);              // the cable's clamp
        if (hp < 0.35) {                                                    // a transformer can, under the top crossarm
          const yt = y + top - 2.6;
          col(0.38, 0.4, 0.4, 4.3);
          tube(x + side * 0.42 * ca, yt, z - side * 0.42 * sa, x + side * 0.42 * ca, yt + 0.95, z - side * 0.42 * sa, 0.26, 0.26, 1, 8);
          disc(x + side * 0.42 * ca, yt + 0.95, z - side * 0.42 * sa, 0.26, 0, 1, 0, 8);
          if (top > 11) { col(0.05, 0.05, 0.055, 2.3); beam(x + side * 0.42 * ca, yt + 0.95, z - side * 0.42 * sa, x, y + top - 0.99, z, 0.012, 0.012); }   // its drop lead
        }
        if ((gi & 1) === 0) {
          // a street lamp on the pole: an arm out over the lane, a lantern, its glow and pool
          const lx = x - side * 2.3 * ca, lz = z + side * 2.3 * sa;
          col3(C_METAL, 2.3);
          tube(x - side * 0.15 * ca, y + 7.9, z + side * 0.15 * sa, lx, y + 8.25, lz, 0.045, 0.045, 1, 5);
          col(0.2, 0.21, 0.22, 4.3);
          cbox(lx, y + 8.08, lz, 0.55, 0.2, 0.28, hd, 3);
          col(1.0, 0.85, 0.6, 6.9);                                         // the lens (kind 3: lit at night)
          cbox(lx, y + 8.06, lz, 0.45, 0.02, 0.22, hd, 2);
          if (this._q.extras) {
            this._use(ch, 'glowN');
            sprite(lx, y + 7.95, lz, 1.7, 1.4, 0.95, 0.5, 0.0024);
            decal(lx, y + 0.08, lz, 4.5, 4.5, 0.14, 0.095, 0.05);
            this._use(ch, 'det');
          }
        }
        if (hp > 0.72 && i < NP) {
          // a cabinet at its foot (telecoms grey-green, or a signal box)
          col(0.26, 0.31, 0.27, 4.25);
          cbox(X(z + 1.1, 4.55), y, z + 1.1, 0.48, 1.32, 0.86, hd, 1);
          col(0.18, 0.2, 0.19, 4.25);
          cbox(X(z + 1.1, 4.55), y + 1.32, z + 1.1, 0.56, 0.05, 0.94, hd, 1);
        }
      }
      // the lines: three conductors on the crossarm and a thicker cable lower down, each a
      // sagging catenary of six straight pieces per span
      const nSeg = 6;
      for (let i = 0; i < NP; i++) {
        if (!sOk[i]) continue;
        const za = z0 + i * SPAN, ht = sTop(Math.round(za / SPAN)) - 0.86;
        const lines = [[-0.95, ht, 0.38, 0.012], [0, ht, 0.42, 0.012], [0.95, ht, 0.4, 0.012], [-side * -0.17, 7.1, 0.55, 0.022]];
        for (let li = 0; li < lines.length; li++) {
          const [u, h, sag, w] = lines[li];
          col(0.05, 0.05, 0.055, 2.3);
          let px = 0, py = 0, pz = 0;
          for (let t = 0; t <= nSeg; t++) {
            const f = t / nSeg, z = za + f * SPAN, hd = this.heading(z);
            const uu = li === 3 ? -side * 0.17 : u;
            const x = X(z, 3.85) + uu * Math.cos(hd), zz = z - uu * Math.sin(hd), y = gy(z) + h - sag * 4 * f * (1 - f);
            if (t > 0) beam(px, py, pz, x, y, zz, w, w);
            px = x; py = y; pz = zz;
          }
        }
      }
      // parking in the bays, block by block; a guardrail along the kerb where there is none
      const cars = ch.cars, KS = 16;
      for (let i = 0; i < NP; i++) {
        const za = z0 + i * SPAN, gi = Math.round(za / SPAN);
        const hb = hash32(this.seed, gi * 2 + (side > 0 ? 1 : 0) + 9431) / 4294967296;
        const dens = hb < 0.2 ? 0 : 0.45 + 0.5 * (hb - 0.2) / 0.8, dir = hb * 7 % 1 < 0.85 ? 1 : -1;
        if (dens === 0) {
          if (!ok(za + 15) || blockedBy(side, za, za + SPAN, 5.6)) continue;
          col3(C_METAL, 2.3);
          let prev = null;
          for (let z = za + 2; z <= za + SPAN - 2 + 1e-6; z += 2) {
            if (!ok(z)) { prev = null; continue; }
            const x = X(z, 3.48), y = gy(z) + 0.14;
            tube(x, y, z, x, y + 1.0, z, 0.03, 0.03, 1, 5);
            if (prev) { tube(prev[0], prev[1] + 1.0, prev[2], x, y + 1.0, z, 0.025, 0.025, 1, 5); tube(prev[0], prev[1] + 0.5, prev[2], x, y + 0.5, z, 0.02, 0.02, 1, 4); }
            prev = [x, y, z];
          }
          continue;
        }
        for (let b = 0; b < SPAN / 6; b++) {
          const zb = za + 3 + b * 6;
          if (r2() > dens || !ok(zb) || blockedBy(side, zb - 3.2, zb + 3.2, 5.6)) continue;
          const pick = r2(), m = pick < 0.24 ? 0 : pick < 0.44 ? 1 : pick < 0.62 ? 2 : pick < 0.72 ? 3 : pick < 0.88 ? 4 : 5;
          const zc = zb + (r2() - 0.5) * 0.8, hd = this.heading(zc) + (dir * (r2() < 0.9 ? 1 : -1) < 0 ? Math.PI : 0) + (r2() - 0.5) * 0.03;
          const cc = CAR_COLS[Math.floor(r2() * CAR_COLS.length)], sh = 0.85 + 0.3 * r2();
          cars.reserve(1);
          const o = cars.n * KS, f = cars.f;
          f[o] = m; f[o + 1] = X(zc, 1.9 + (r2() - 0.5) * 0.25); f[o + 2] = gy(zc) + 0.02; f[o + 3] = zc; f[o + 4] = hd;
          f[o + 5] = 1; f[o + 6] = 1; f[o + 7] = 1;
          f[o + 8] = cc[0] * sh; f[o + 9] = cc[1] * sh; f[o + 10] = cc[2] * sh; f[o + 11] = r2();
          f[o + 12] = 0; f[o + 13] = 0; f[o + 14] = 0; f[o + 15] = 0;
          cars.n++;
        }
      }
      ch.kitStamp2 = ++this._kitStamp;
      // a bus shelter on the pavement now and then, midway between two poles
      if (r2() < 0.45) {
        const i = Math.floor(r2() * NP), zs = z0 + i * SPAN + 15;
        if (sOk[i] && !blockedBy(side, zs - 3, zs + 3, 5.8)) {
          const hd = this.heading(zs), y = gy(zs) + 0.14;
          const xp = (foot, dz) => X(zs + dz, foot);
          this._use(ch, 'det');
          col(0.22, 0.23, 0.24, 4.3);
          for (const dz of [-2.0, 2.0]) for (const foot of [3.75, 5.05]) tube(xp(foot, dz), y, zs + dz, xp(foot, dz), y + 2.5, zs + dz, 0.05, 0.05, 1, 6);
          cbox(xp(4.4, 0), y + 2.5, zs, 1.7, 0.12, 4.5, hd, 3);                         // roof
          col(0.16, 0.2, 0.22, 4.5);
          cbox(xp(5.08, 0), y + 0.15, zs, 0.03, 2.25, 3.9, hd, 0);                       // back panel (smoked glass)
          col(0.5, 0.48, 0.44, 6.6);
          cbox(xp(4.4, -2.02), y + 0.2, zs - 2.02, 1.2, 1.8, 0.06, hd, 0);               // a lit advert panel at one end
          col(0.3, 0.3, 0.31, 4.3);
          cbox(xp(4.85, 0), y + 0.42, zs, 0.38, 0.05, 2.6, hd, 1);                       // the bench
          col(0.85, 0.1, 0.1, 4.4);
          tube(xp(3.6, 2.6), y, zs + 2.6, xp(3.6, 2.6), y + 2.9, zs + 2.6, 0.04, 0.04, 1, 5); // the stop's flag
          cbox(xp(3.6, 2.6), y + 2.6, zs + 2.6, 0.04, 0.5, 0.5, hd, 0);
        }
      }
    }
  }

  // ------------------------------------------------------------ construction closures

  _buildClosures(ch, zone, z0, z1) {
    for (let i = 0; i < zone.closures.length; i++) {
      const c = zone.closures[i];
      if (c.z2 < z0 || c.z0 - 160 >= z1) continue;
      // warning signs behind the barrier on the closed side
      const sx = c.side < 0 ? -(EDGE + 0.5) : EDGE + 0.75;
      const cells = [c.side < 0 ? 6 : 7, c.side < 0 ? 6 : 7, c.side < 0 ? 8 : 9];
      const at = [c.z0 - 156, c.z0 - 60, c.z0 + 6];
      for (let k = 0; k < 3; k++) {
        const z = at[k];
        if (z < z0 || z >= z1) continue;
        const cx = this.centerX(z), y = this.height(z), big = k === 2;
        this._use(ch, 'conc');
        col3(C_METAL, 2.3);
        beam(cx + sx, y, z, cx + sx, y + (big ? 4.6 : 3.0), z, 0.07, 0.07);
        this._use(ch, 'sign');
        if (big) this._signQuad(cx + sx - c.side * 0.2, y + 3.9, z - 0.12, 3.0, 3.0, cells[k]);
        else this._signQuad(cx + sx - c.side * 0.2, y + 3.1, z - 0.12, 2.5, 2.5, cells[k]);
      }
      // cones and barrels
      for (let z = Math.max(c.z0, Math.ceil(z0 / 6) * 6); z < z1 && z <= c.z2; z += 6) {
        if (z < c.z1) {
          const t = (z - c.z0) / (c.z1 - c.z0);
          this._spawnProp(ch, 0, c.side * (W - 0.6 + (5.85 - (W - 0.6)) * t), z);
        } else if ((z - c.z1) % 12 === 0) {
          const barrel = (z - c.z1) % 36 === 0;
          this._spawnProp(ch, barrel ? 1 : 0, c.side * 5.85, z);
          if (z === c.z1) { this._spawnProp(ch, 1, c.side * 7.0, z + 1.5); this._spawnProp(ch, 1, c.side * 8.15, z + 3); }
        }
      }
    }
  }

  // ------------------------------------------------------------ scenery: buildings

  // mode 0: city below an elevated road, 1: blocks along the top of a trench, 2: hill over a tunnel
  _scenery(ch, mode, z0, z1) {
    const q = this._q;
    this._roofBill = 0;
    this._lmZone = mode === 0 && q.far >= 1 ? this._zoneAtZ(z0 + 1) : null;
    if (this._lmZone) this._lmPlan(this._lmZone);
    this._craneWant = mode === 0 && rnd() < 0.22;
    const nominal = mode === 0 ? -14 : mode === 1 ? 9 : 11;
    for (let side = -1; side <= 1; side += 2) {
      const e = side < 0 ? EDGE : EDGE_L;
      // a roadside billboard now and then: keep the near rows of buildings clear of it
      const bz = z0 + rr(20, 100), bill = mode < 2 && rnd() < 0.24 && !this._underFlyover(bz, 30) && !(side < 0 && this._entrySpan(bz - 12, bz + 12, 0, 40));
      this._resA = bill ? bz - 10 : Infinity; this._resB = bill ? bz + 10 : -Infinity;
      // now and then a side street runs off into the city
      this._street = null;
      if (mode === 0) {
        const zs = z0 + rr(16, 104);
        if (rnd() < 0.55 && !this._underFlyover(zs, 30) && Math.abs(this._groundAt(zs) - nominal) < 1.5 && !(zs > bz - 16 && zs < bz + 16 && bill) && !(side < 0 && this._entrySpan(zs - 10, zs + 10, 0, 999))) this._street = zs;
      }
      if (mode === 0) {
        this._row(ch, side, e, nominal, z0, z1, 5, 9, 16, 34, 14, 22, 13, 34, 2, 7, true, 1, true);
        this._row(ch, side, e, nominal, z0, z1, 31, 40, 20, 36, 18, 26, 26, 62, 3, 10, true, 0.9);
        this._row(ch, side, e, nominal, z0, z1, 64, 96, 26, 42, 26, 40, 50, 125, 8, 30, false, 0.9);
        this._row(ch, side, e, nominal, z0, z1, 128, 205, 34, 56, 34, 56, 70, 200, 14, 50, false, 0.85);
      } else if (mode === 1) {
        this._row(ch, side, e, nominal, z0, z1, 10, 14, 14, 30, 12, 18, 9, 24, 1.5, 6, true, 1);
        this._row(ch, side, e, nominal, z0, z1, 34, 50, 22, 36, 18, 28, 20, 62, 4, 14, true, 0.9);
        this._row(ch, side, e, nominal, z0, z1, 84, 150, 30, 50, 30, 50, 40, 130, 12, 40, false, 0.85);
      } else {
        this._row(ch, side, e, nominal, z0, z1, 60, 110, 24, 40, 22, 34, 14, 46, 14, 50, false, 0.6);
        this._row(ch, side, e, nominal, z0, z1, 140, 240, 34, 54, 34, 54, 40, 140, 20, 60, false, 0.7);
      }
      if (q.far >= 1) this._row(ch, side, e, nominal, z0, z1, 265, 420, 50, 90, 50, 90, 80, mode === 2 ? 180 : 265, 20, 80, false, 0.8);
      if (q.far >= 2) this._row(ch, side, e, nominal, z0, z1, 480, 720, 60, 110, 60, 110, 70, 230, 30, 90, false, 0.7);
      // the city goes on to the horizon: blocks further out still (massing only)
      if (q.far >= 2 && mode < 2) { this._row(ch, side, e, nominal, z0, z1, 780, 1050, 50, 110, 50, 110, 30, 190, 10, 60, false, 0.75); this._row(ch, side, e, nominal, z0, z1, 1120, 1450, 60, 130, 60, 130, 25, 170, 10, 50, false, 0.7); }
      else if (q.far >= 1 && mode < 2) this._row(ch, side, e, nominal, z0, z1, 760, 1100, 60, 120, 60, 120, 30, 170, 20, 70, false, 0.6);
      this._resA = Infinity; this._resB = -Infinity;
      if (this._street !== null) { this._crossStreet(ch, side, e, this._street); this._occ.push(side, this._street - 9, this._street + 9, 0); }
      if (bill) this._occ.push(side, bz - 10, bz + 10, 0);
      this._street = null;
      if (bill && Math.abs(this._groundAt(bz) - nominal) < 2) this._billboard(ch, side, e, bz, this._groundAt(bz));
      // trees: along the top of a trench, scattered over the hills by a tunnel
      if (mode >= 1) {
        const n = Math.round((mode === 1 ? 7 : 26) * q.density);
        for (let i = 0; i < n; i++) {
          const z = rr(z0 + 2, z1 - 2), set = mode === 1 ? rr(1.5, 6.5) : rr(5, 190), h = rr(6, 12), cell = rnd() < 0.3 ? 2 : rnd() < 0.15 ? 3 : (rnd() < 0.5 ? 0 : 1);
          const d = this._groundAt(z);
          if (Math.abs(d - nominal) > 2 || this._underFlyover(z, 20)) continue;
          this._tree(ch, this.centerX(z) + side * (e + set), this.height(z) + d - 0.2, z, cell === 3 ? h * 0.45 : h, cell, rr(0.75, 1.1));
        }
      }
      if (mode === 0 && q.extras) {
        // street lights far below
        this._use(ch, 'glowN');
        const n = Math.round(11 * q.density);
        for (let i = 0; i < n; i++) {
          const z = rr(z0, z1), lat = e + rr(4, 330), d = this._groundAt(z);
          if (Math.abs(d - nominal) > 3 || (side < 0 && this._entrySpan(z, z, lat, lat))) continue;
          const warm = rnd() < 0.7;
          sprite(this.centerX(z) + side * lat, this.height(z) + d + 7, z, 4.2, warm ? 1.4 : 1.0, warm ? 0.95 : 1.15, warm ? 0.5 : 1.3, 0.0034);
        }
      }
    }
  }

  // A tree or shrub of atlas cell `cell` (0 round street tree, 1 spreading tree, 2 conifer,
  // 9 poplar; 3, 8, 10, 11 shrubs), h metres tall, standing at (x, y, z). Recorded for the
  // tree kit (trees.js), which draws it at the level of detail its distance asks for. Until
  // the kit is in (or if it never arrives) two crossed cards from the sign atlas stand in.
  _tree(ch, x, y, z, h, cell, tint) {
    const a = rnd() * Math.PI;           // one draw from the chunk's stream, as the cards always took
    if (this._zch ? this._footAt(x, z, 3) : this._entryAt(x, z, 3)) return;  // the garage's lot (entry hooks; a zone's build: only what the lot covers)
    this._treeInst(ch, x, y, z, h, cell, tint, a);
    if (this._treesOn()) return;
    this._use(ch, 'tcard');
    // cells 8..11 sit in the right half of the atlas (makeSigns2), after the left half's 0..3
    const w = h * TREE_W[cell], u0 = (cell >= 8 ? cell - 4 : cell) * 0.125, u1 = u0 + 0.125;
    col(tint * 0.9, tint, tint * 0.85, 0);
    for (const ang of [a, a + Math.PI / 2]) {
      const dx = Math.cos(ang) * w / 2, dz = Math.sin(ang) * w / 2, n0 = B.nv;
      quad(x - dx, y, z - dz, x + dx, y, z + dz, x + dx, y + h, z + dz, x - dx, y + h, z - dz, -dz, 0, dx, u0, 0, u1, 0.125);
      quad(x + dx, y, z + dz, x - dx, y, z - dz, x - dx, y + h, z - dz, x + dx, y + h, z + dz, dz, 0, -dx, u1, 0, u0, 0.125);
      // light the foliage mostly from above, so the cards do not flash as they turn
      for (let i = n0; i < B.nv; i++) { B.nor[i * 3] *= 0.4; B.nor[i * 3 + 1] = 0.9; B.nor[i * 3 + 2] *= 0.4; }
    }
    // broadleaf crowns: a round card lying flat in the crown, so from above (helicopter,
    // photo mode) a tree is a canopy and not a green cross
    if (cell <= 1 && h > 3) {
      const r = w * 0.4, yc = y + h * 0.74, c = Math.cos(a) * r, s = Math.sin(a) * r;
      col(tint * 0.8, tint * 0.92, tint * 0.75, 0);
      quad(x - c + s, yc, z - s - c, x + c + s, yc, z + s - c, x + c - s, yc, z + s + c, x - c - s, yc, z - s + c, 0, 1, 0, 0.7617, 0.006, 0.8633, 0.08);   // the round shrub's blob (cell 10)
    }
  }

  // One plant for the tree kit: turned by a, sized and tinted a little differently from its
  // neighbours (from a hash of its position, so the chunk's random stream is untouched: the
  // same draws as the code-built trees took), and the street lamps near it summed into one
  // light (direction times strength, and the total) for the night. See TreeList in trees.js.
  _treeInst(ch, x, y, z, h, cell, tint, a, L0 = ch.trees) {
    if (!this._ownTree) if (this._zch ? this._footAt(x, z, 3) : this._entryAt(x, z, 3)) return;  // the garage's lot (entry hooks; a zone's build: only what the lot covers)
    L0.reserve(1);
    const hs = hash32(Math.round(x * 8), Math.round(z * 8));
    const u1 = ((hs >>> 8) & 255) / 255, u2 = ((hs >>> 16) & 255) / 255;
    const hy = h * (0.92 + 0.16 * u1), hx = h * (0.9 + 0.2 * u2);
    // lamp light: each head's irradiance over pi (as the road's Lambert), seen from the middle
    // of the crown (the plant is small beside the distance), little from heads below (the
    // lanterns face down)
    const L = this._lampsNear(x, z), cy = y + 0.6 * hy;
    let lx = 0, ly = 0, lz = 0, le = 0;
    for (let j = 0; j < L.length; j += 3) {
      const dx = L[j] - x, dy = L[j + 1] - cy, dz = L[j + 2] - z, d2 = dx * dx + dy * dy + dz * dz + 1, id = 1 / Math.sqrt(d2);
      let e = (210 / (Math.PI * d2)) * smooth01((dy * id + 0.45) / 0.6);
      if (this._ownTree) e = Math.min(e, 0.16);          // (the car park's trees stand among its lamps)
      if (e > 0.004) { lx += dx * id * e; ly += dy * id * e; lz += dz * id * e; le += e; }
    }
    const f = L0.f, o = L0.n * TREE_STRIDE;
    f[o] = cell; f[o + 1] = x; f[o + 2] = y; f[o + 3] = z; f[o + 4] = a; f[o + 5] = hx; f[o + 6] = hy;
    f[o + 7] = tint * (0.86 + 0.28 * u2); f[o + 8] = tint * (0.95 + 0.1 * u1); f[o + 9] = tint * (0.8 + 0.3 * u1);
    f[o + 10] = lx; f[o + 11] = ly; f[o + 12] = lz; f[o + 13] = le; f[o + 14] = hs % 6; f[o + 15] = 0;
    L0.n++;
  }

  // Street-lamp heads within 45 m of (x, z), as a flat list x, y, z (see _buildLamps).
  _lampsNear(x, z) {
    const out = this._lampBuf || (this._lampBuf = []), zn = this._bz;
    out.length = 0;
    for (let zl = Math.ceil((z - 45) / 20) * 20; zl <= z + 45; zl += 20) {
      if (zl >= zn.coverA && zl < zn.coverB) continue;
      let skip = this._lampOff(zl);
      for (let i = 0; i < zn.overpasses.length; i++) if (Math.abs(zn.overpasses[i] - zl) < 15) skip = true;
      if (skip) continue;
      const cx = this.centerX(zl), hy = this.height(zl) + LAMP_H - 0.45, edge = mod(zl, LAMP_STEP) === 0;
      for (const hx of edge ? [cx - LAMP_REACH, cx + D2 + LAMP_REACH] : [cx + LAMP_REACH, cx + D2 - LAMP_REACH]) {
        if (Math.abs(hx - x) < 45) out.push(hx, hy, zl);
      }
    }
    // a room's own lamps (the car park's): [lat, z, height over the road]
    for (let i = 0; i < this._rooms.length; i++) {
      const H = this._rooms[i].heads;
      if (!H || z < this._rooms[i].z0 - 45 || z > this._rooms[i].z1 + 45) continue;
      for (const h of H) if (Math.abs(h[1] - z) < 45) out.push(this.centerX(h[1]) + h[0], this.height(h[1]) + h[2], h[1]);
    }
    return out;
  }

  // Billboard on a single pole beside the road, turned a little toward the traffic.
  _billboard(ch, side, e, z, d) {
    const cx = this.centerX(z), y = this.height(z), yaw = this.heading(z) + side * 0.32;
    const c = Math.cos(yaw), sn = Math.sin(yaw), BW = 13, BH = 3.25, x = cx + side * (e + 3 + BW * 0.5 * c), top = y + 9 + rnd() * 3;
    const lx = (u) => x + u * c, lz = (u) => z - u * sn;           // along the face
    const base = y + d;
    this._use(ch, 'conc');
    col3(C_METAL, 2.2);
    beam(x + 0.9 * sn, base, z + 0.9 * c, x + 0.9 * sn, top - BH, z + 0.9 * c, 0.5, 0.5, 0.75);
    col(0.11, 0.11, 0.12, 4);
    cbox(x + 0.2 * sn, top - BH - 0.25, z + 0.2 * c, BW + 0.5, BH + 0.5, 0.9, yaw, 1);
    col3(C_METAL, 2.1);
    cbox(x - 0.55 * sn, top - BH - 0.45, z - 0.55 * c, BW, 0.07, 1.1, yaw, 3);
    // five designs (cells 3 and 4 in the right half of the atlas, world pass 10); one draw
    // from the chunk's stream, as before
    const cell = Math.floor(rnd() * 5);
    this._use(ch, 'sign');
    col(1, 1, 1, 3);
    const ua = cell < 3 ? 0 : 0.5, v1 = cell < 3 ? 0.5 - cell * 0.125 : 0.375 - (cell - 3) * 0.125, v0 = v1 - 0.125, hx = BW / 2, fy = top - BH, fz = -0.27;
    quad(lx(hx) + fz * sn, fy, lz(hx) + fz * c, lx(-hx) + fz * sn, fy, lz(-hx) + fz * c, lx(-hx) + fz * sn, top, lz(-hx) + fz * c, lx(hx) + fz * sn, top, lz(hx) + fz * c, -sn, 0, -c, ua, v0, ua + 0.5, v1);
    if (this._q.extras) {
      this._use(ch, 'glowN');
      for (const u of [-4.5, 0, 4.5]) sprite(lx(u) - 0.9 * sn, top - BH - 0.35, lz(u) - 0.9 * c, 1.1, 1.3, 1.25, 1.1, 0.0016);
    }
  }

  // True when a city or port flyover crosses within `reach` metres of z.
  _underFlyover(z, reach) {
    const zn = this._bz;
    if (zn.id !== 'city' && zn.id !== 'port') return false;
    for (let i = 0; i < zn.overpasses.length; i++) if (Math.abs(zn.overpasses[i] - z) < reach) return true;
    return false;
  }

  // One row of buildings along a side. Setback is measured from the deck edge.
  _row(ch, side, e, nominal, z0, z1, set0, set1, len0, len1, dep0, dep1, h0, h1, gap0, gap1, near, prob, kit = false) {
    // a landmark planned in this chunk for this row (_lmPlan) takes the plot nearest to it that
    // can be built on, kept or not: found by replaying the row's draws, then the stream is put back
    const lmM = this._lmZone && !near && (set0 === 265 || set0 === 480) ? this._lmIn(z0, z1, side, set0) : null;
    let lmPick = -1;
    if (lmM) {
      const save = RS;
      let zz = z0 + rr(0, gap1), best = 1e9;
      for (let i = 0; ; i++) {
        const len = rr(len0, len1), dep = rr(dep0, dep1), set = rr(set0, set1); rnd(); rnd();
        const gap = rr(gap0, gap1); rnd(); rnd(); rnd(); rnd();
        if (zz + len > z1 - 0.5) break;
        const zc = zz + len / 2;
        zz += len + gap;
        if (this._street !== null && zc + len / 2 > this._street - 9 && zc - len / 2 < this._street + 9) continue;
        if (Math.abs(this._groundAt(zc) - nominal) > 3.5 || this._underFlyover(zc, len / 2 + 9 + (e + set + dep) * 0.2)) continue;
        if (Math.abs(zc - lmM.z) < best) { best = Math.abs(zc - lmM.z); lmPick = i; }
      }
      RS = save;
      // the far rows are sparse (at most a plot or two a chunk): on an empty stretch it stands
      // on its own plot in the middle of the row
      if (lmPick < 0) {
        const zc = Math.min(z1 - 25, Math.max(z0 + 25, lmM.z)), set = (set0 + set1) / 2 + 30, d = this._groundAt(zc);
        if (Math.abs(d - nominal) <= 3.5 && !this._underFlyover(zc, 34 + (e + set) * 0.2)) this._landmark(ch, lmM, this.centerX(zc) + side * (e + set), this.height(zc) + d - 1.5, zc, side);
      }
    }
    let z = z0 + rr(0, gap1);
    for (let iP = 0; ; iP++) {
      const len = rr(len0, len1), dep = rr(dep0, dep1), set = rr(set0, set1), hr = rnd(), hgt = h0 + (h1 - h0) * hr * hr;
      const keep = rnd() < prob, gap = rr(gap0, gap1), tint = Math.floor(rnd() * BLDG_TINTS.length), r1 = rnd(), r2 = rnd(), r3 = rnd();
      if (z + len > z1 - 0.5) break;
      const zc = z + len / 2;
      z += len + gap;
      const lm = iP === lmPick ? lmM : null;
      if (!keep && !lm) continue;
      if (side < 0 && !lm && this._entrySpan(zc - len / 2, zc + len / 2, e + set, e + set + dep)) continue;   // the garage's lot (entry hooks)
      if (near && zc + len / 2 > this._resA && zc - len / 2 < this._resB) continue;     // a billboard stands here
      if (this._street !== null && zc + len / 2 > this._street - 9 && zc - len / 2 < this._street + 9) continue;   // a side street
      const d = this._groundAt(zc);
      if (Math.abs(d - nominal) > 3.5) continue;                   // not on the shore or a ramp
      if (this._underFlyover(zc, len / 2 + 9 + (e + set + dep) * 0.2)) continue;
      const yaw = near ? this.heading(zc) : 0;
      const x = this.centerX(zc) + side * (e + set + dep / 2), yb = this.height(zc) + d - 1.5;
      if (lm) { this._landmark(ch, lm, x, yb, zc, side); continue; }
      if (near) this._occ.push(side, zc - len / 2, zc + len / 2, set);        // for _corridor: what stands near the road
      this._building(ch, x, yb, zc, dep, hgt + 1.5, len, yaw, tint, r1, r2, r3, near, side, e + set, kit);
    }
  }

  // ------------------------------------------------------------ landmark towers
  // A few towers per city zone with shapes of their own, so the skyline has silhouettes to
  // know it by: a stepped stone tower with a spire, a twisting glass tower, a tower with an open
  // lit crown, a pair of tall slabs with a sky bridge, a tapering supertall with a needle, a
  // round tower with a ring. Planned per zone from its own generator (every 420-680 m, mostly
  // alternating sides, in the far rows 265 m or 480 m out); each takes the far-row plot nearest
  // to it in its chunk. Drawn with the facades' shader in the chunk's building batch (no draws of
  // their own); after dark their crowns light up and red lights mark their tops.
  _lmPlan(zone) {
    if (zone.lm) return zone.lm;
    const r = lcg(hash32(this.seed, (zone.key ?? zone.index) * 337 + 41)), L = [], order = [0, 1, 2, 3, 4, 5];
    for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)), t = order[i]; order[i] = order[j]; order[j] = t; }
    let side = r() < 0.5 ? -1 : 1, k = 0;
    for (let z = zone.start + 160 + r() * 220; z < zone.end - 140; z += 420 + r() * 260) {
      L.push({ z, side, row: r() < 0.6 ? 265 : 480, type: order[k++ % order.length], s: Math.floor(r() * 4294967296) >>> 0 });
      if (r() < 0.75) side = -side;
    }
    return (zone.lm = L);
  }
  _lmIn(z0, z1, side, set0) {
    const L = this._lmZone.lm, far2 = this._q.far >= 2;
    for (let i = 0; i < L.length; i++) {
      const m = L[i], row = far2 ? m.row : 265;
      if (m.side === side && row === set0 && m.z >= z0 && m.z < z1) return m;
    }
    return null;
  }
  _landmark(ch, m, x, yb, z, side) {
    const r = lcg(m.s), q = this._q, seed = r();
    this._use(ch, 'bldg');
    VB = yb + 1.5;
    const st = (f) => FAM_ST[f];
    const lights = [];                                   // aviation lights: [x, y, z]
    const bands = [];                                    // lit crowns: [cx, cz, w, d, yaw, chamfer, y0, y1, rgb]
    // one tier: family f, colour c, footprint (w, d, turn, chamfer) from height v0 (above the
    // street) to v1; windows from 0 (or vw0) up to v1
    const tier = (f, c, cx, cz, w, d, yaw, cf, v0, v1, base = 0) => {
      col(c[0], c[1], c[2], 1); bx(f, seed, v1, base);
      footprint(cx, cz, w, d, yaw, cf, 0); prism(VB + v0 - (v0 <= 0 ? 1.5 : 0), VB + v1, v0 - (v0 <= 0 ? 1.5 : 0), 1);
    };
    const ring = (cx, cz, rad, n, rot) => {
      FN = n;
      for (let i = 0; i < n; i++) { const a = rot + i * 2 * Math.PI / n; FX[i] = cx + rad * Math.cos(a); FZ[i] = cz + rad * Math.sin(a); }
    };
    const capN = (y) => { for (let i = 1; i < FN - 1; i += 2) quad(FX[0], y, FZ[0], FX[i], y, FZ[i], FX[i + 1], y, FZ[i + 1], FX[(i + 2) % FN], y, FZ[(i + 2) % FN], 0, 1, 0, 0, 0, 1, 1); };
    const ringTier = (f, c, cx, cz, rad, n, rot, v0, v1) => { col(c[0], c[1], c[2], 1); bx(f, seed, v1, v0 <= 0 ? 2 : 0); ring(cx, cz, rad, n, rot); prism(VB + v0, VB + v1, v0, 0); capN(VB + v1); };
    const metal = (c) => { col(c[0], c[1], c[2], 1); bx(12, seed, 0, 0); };
    let top = 0;
    switch (m.type) {
      case 0: {
        // stepped stone tower: four setbacks with cut corners, a stepped crown and a spire
        const H = 310 + 70 * r(), c = PAL[1][r() < 0.5 ? 1 : 3], f = 1, s = st(f);
        const T = [[38, 0.5], [31, 0.66], [25, 0.78], [19, 0.87]];
        let v = 0;
        for (let i = 0; i < T.length; i++) {
          const v1 = Math.round(H * T[i][1] / s) * s;
          tier(f, c, x, z, T[i][0], T[i][0], 0, 3.2, v, v1, i === 0 ? 2 : 0);
          if (i > 0) { col(c[0] * 0.92, c[1] * 0.92, c[2] * 0.92, 1); bx(10, seed, v, 0); footprint(x, z, T[i - 1][0], T[i - 1][0], 0, 3.2, 0); parapet(VB + v, VB + v + 1.2, 0.4, x, z, T[i - 1][0], T[i - 1][0], 0, 3.2); }
          v = v1;
        }
        bands.push([x, z, 19, 19, 0, 3.2, VB + v - 2 * s, VB + v - 0.3, [1.0, 0.78, 0.45]]);
        for (const w of [14, 10, 6.5]) { tier(10, c, x, z, w, w, 0, w * 0.18, v, v + 2 * s); bands.push([x, z, w, w, 0, w * 0.18, VB + v + 2 * s - 1.4, VB + v + 2 * s - 0.2, [1.0, 0.8, 0.5]]); v += 2 * s; }
        metal([0.62, 0.6, 0.55]);
        const sp = 0.2 * H;
        beam(x, VB + v, z, x, VB + v + sp, z, 0.9, 0.9, 0.12);
        top = v + sp;
        lights.push([x, VB + top + 0.5, z]);
        break;
      }
      case 1: {
        // twisting glass tower: 14.4 m segments, each turned 2.6 degrees on and a little smaller
        const H = 290 + 60 * r(), c = PAL[0][r() < 0.5 ? 0 : 2], n = Math.round(H / 14.4), rot0 = r() * 1.5;
        let v = 0;
        for (let k = 0; k < n; k++) {
          const sc = 1 - 0.2 * k / n, w = 32 * sc;
          tier(0, c, x, z, w, w, rot0 + k * 0.045, 7 * sc, v, v + 14.4, k === 0 ? 2 : 0);
          v += 14.4;
        }
        const w = 32 * (1 - 0.2 * (n - 1) / n);
        bands.push([x, z, w, w, rot0 + (n - 1) * 0.045, 7 * (1 - 0.2 * (n - 1) / n), VB + v - 5, VB + v - 0.4, [0.55, 0.75, 1.0]]);
        metal([0.7, 0.72, 0.74]);
        beam(x, VB + v, z, x, VB + v + 36, z, 0.5, 0.5, 0.2);
        top = v + 36;
        lights.push([x, VB + top + 0.4, z]);
        break;
      }
      case 2: {
        // glass tower with an open steel crown over the roof (a lantern, lit at night)
        const H = 260 + 50 * r(), c = PAL[5][r() < 0.5 ? 0 : 2], w = 34, s = st(5), v1 = Math.round(H / s) * s;
        tier(5, c, x, z, w, w, 0, 4, 0, v1, 2);
        tier(7, PAL[7][0], x, z, 14, 14, 0, 0, v1, v1 + 8);
        const h = 30, e = w / 2 - 2.2, y0 = VB + v1;
        metal([0.86, 0.87, 0.88]);
        const C = [[-e, -e], [e, -e], [e, e], [-e, e]];
        for (const [a, b] of C) beam(x + a, y0, z + b, x + a, y0 + h, z + b, 0.45, 0.45, 0.6);
        for (const yy of [10, 20, h]) for (let i = 0; i < 4; i++) { const [a, b] = C[i], [a2, b2] = C[(i + 1) & 3]; beam(x + a, y0 + yy, z + b, x + a2, y0 + yy, z + b2, 0.3, 0.3); }
        for (let i = 0; i < 4; i++) { const [a, b] = C[i], [a2, b2] = C[(i + 1) & 3]; beam(x + a, y0, z + b, x + a2, y0 + 10, z + b2, 0.18, 0.18); beam(x + a2, y0 + 10, z + b2, x + a, y0 + 20, z + b, 0.18, 0.18); }
        bands.push([x, z, 2 * e, 2 * e, 0, 0, y0 + 2, y0 + h - 1, [0.7, 0.85, 1.0], 0.35]);
        top = v1 + h;
        for (const [a, b] of C) lights.push([x + a, y0 + h + 0.6, z + b]);
        break;
      }
      case 3: {
        // two tall slabs of flats, end on to the road, a sky bridge between them
        const H = 200 + 40 * r(), c = PAL[8][r() < 0.5 ? 0 : 5], s = st(8), H2 = Math.round(H * 0.84 / s) * s, H1 = Math.round(H / s) * s;
        const za = z - 15.5, zb = z + 15.5, xo = 4 * side;
        tier(8, c, x, za, 44, 15, 0, 0, 0, H1, 1);
        tier(8, c, x + xo, zb, 44, 15, 0, 0, 0, H2, 1);
        const vb = Math.round(H2 * 0.62 / s) * s;
        tier(0, PAL[0][2], x + xo * 0.5, z, 12, 16.2, 0, 0, vb, vb + 2 * st(0));
        tier(7, PAL[7][1], x, za, 16, 9, 0, 0, H1, H1 + 6); tier(7, PAL[7][1], x + xo, zb, 16, 9, 0, 0, H2, H2 + 6);
        bands.push([x + xo * 0.5, z, 12.4, 16.6, 0, 0, VB + vb + 0.6, VB + vb + 1.4, [1.0, 0.85, 0.6]]);
        top = H1 + 6;
        for (const [xx, zz, hh] of [[x, za, H1], [x + xo, zb, H2]]) for (const o of [-20, 20]) lights.push([xx + o, VB + hh + 6.6, zz]);
        break;
      }
      case 4: {
        // tapering supertall: ten sections from 36 m to 14 m, cut corners, a needle on top
        const H = 380 + 70 * r(), c = PAL[0][1], n = 10, hs = H * 0.86 / n;
        let v = 0;
        for (let k = 0; k < n; k++) { const w = 36 - 22 * k / (n - 1); tier(0, c, x, z, w, w, 0, w * 0.16, v, v + hs, k === 0 ? 2 : 0); v += hs; }
        bands.push([x, z, 14, 14, 0, 2.2, VB + v - 6, VB + v - 0.5, [0.85, 0.9, 1.0]]);
        metal([0.75, 0.76, 0.78]);
        beam(x, VB + v, z, x, VB + v + H * 0.14, z, 1.6, 1.6, 0.1);
        top = v + H * 0.14;
        lights.push([x, VB + top + 0.4, z]);
        lights.push([x, VB + v + 0.8, z + 6]); lights.push([x, VB + v + 0.8, z - 6]);
        break;
      }
      default: {
        // round glass tower with a wider ring two thirds up and a crown ring at the top
        const H = 260 + 50 * r(), c = PAL[0][r() < 0.5 ? 2 : 0], vr = Math.round(H * 0.66), rot = r();
        ringTier(0, c, x, z, 18, 12, rot, 0, vr);
        ringTier(10, [0.78, 0.78, 0.76], x, z, 21.5, 12, rot, vr, vr + 2.4);
        ringTier(0, c, x, z, 16.5, 12, rot, vr + 2.4, H);
        ringTier(10, [0.78, 0.78, 0.76], x, z, 17.5, 12, rot, H, H + 1.6);
        ringTier(7, PAL[7][0], x, z, 9, 12, rot, H + 1.6, H + 8);
        bands.push([x, z, 21.7, 0, rot, -12, VB + vr + 0.2, VB + vr + 2.2, [1.0, 0.72, 0.45]]);
        bands.push([x, z, 17.7, 0, rot, -12, VB + H + 0.1, VB + H + 1.5, [1.0, 0.72, 0.45]]);
        top = H + 8;
        lights.push([x, VB + top + 0.5, z]);
      }
    }
    if (q.extras) {
      this._use(ch, 'glowN');
      for (const L of lights) sprite(L[0], L[1], L[2], 3.2, 1.0, 0.08, 0.06, 0.0034);
      for (const b of bands) {
        if (b[5] < 0) ring(b[0], b[1], b[2], -b[5], b[4]); else footprint(b[0], b[1], b[2] + 0.3, b[3] + 0.3, b[4], b[5], 0);
        const k = b[9] || 0.7;
        col(b[8][0] * k, b[8][1] * k, b[8][2] * k, 1);
        for (let i = 0; i < FN; i++) { const j = i + 1 === FN ? 0 : i + 1; fquad(FX[i], b[6], FZ[i], FX[j], b[6], FZ[j], FX[j], b[7], FZ[j], FX[i], b[7], FZ[i]); }
      }
      this._use(ch, 'bldg');
    }
  }

  // One building: a podium and a tower, setbacks, a crown; ledges, balconies, fins, awnings
  // and roof plant where the camera comes close. (x, z) is the centre, sx the depth across
  // the road, sz the length along it, yb the foot (1.5 m below the street), h the height
  // from yb. side: which side of the road; dist: how far its front is from the centreline.
  _building(ch, x, yb, z, sx, h, sz, yaw, tint, r1, r2, r3, near, side, dist, kit = false, dim = 1) {
    const b = this._use(ch, 'bldg');
    BS = (Math.floor(r1 * 4096) * 4099 + Math.floor(r2 * 4096) * 131 + Math.floor(r3 * 4096)) >>> 0;
    const q = this._q;
    // level of detail: 2 relief geometry, 1 ledges, crowns and roof plant, 0 massing only
    let lvl = dist < 34 ? 2 : dist < 235 ? 1 : 0;
    if (b.nv > b.maxV * 0.62) lvl = Math.min(lvl, 1);
    if (b.nv > b.maxV * 0.8) lvl = 0;
    const seed = brnd(), H = h - 1.5;
    VB = yb + 1.5;
    const p = brnd(), p2 = brnd();
    let fam, arch;                       // arch: 0 low block, 1 flats, 2 offices, 3 tower
    if (H > 82) { arch = 3; fam = p < 0.42 ? 0 : p < 0.64 ? 5 : p < 0.82 ? 3 : 1; }
    else if (H > 38) { arch = p < 0.32 ? 1 : 2; fam = arch === 1 ? (p2 < 0.6 ? 8 : 2) : (p2 < 0.26 ? 0 : p2 < 0.5 ? 3 : p2 < 0.78 ? 1 : 6); }
    else if (H > 15) { arch = p < 0.5 ? 1 : 2; fam = arch === 1 ? (p2 < 0.5 ? 8 : 2) : (p2 < 0.35 ? 1 : p2 < 0.6 ? 3 : p2 < 0.8 ? 6 : 0); }
    else { arch = 0; fam = p < 0.5 ? 2 : p < 0.72 ? 1 : 4; }
    const glass = fam === 0 || fam === 5;
    const pal = PAL[fam], tc = pal[tint % pal.length], k = (0.9 + r1 * 0.2) * dim;
    const st = FAM_ST[fam], bay = FAM_BAY[fam];
    // street level
    let base = arch === 0 ? (fam === 4 ? 3 : brnd() < 0.7 ? 1 : 3) : arch === 3 ? (brnd() < 0.7 ? 2 : 1) : arch === 2 ? (brnd() < 0.5 ? 2 : 1) : (brnd() < 0.75 ? 1 : 0);
    if (!near && dist > 120 && base === 1 && brnd() < 0.4) base = 0;
    const roadFace4 = side > 0 ? 3 : 1, roadFace8 = side > 0 ? 6 : 2;
    const trimC = fam === 2 ? pal[tint % pal.length] : glass ? PAL[1][tint % 5] : [tc[0] * 0.92, tc[1] * 0.92, tc[2] * 0.9];
    let w = snapB(sx, bay, 3), d = snapB(sz, bay, 3);
    // a low or mid-rise block in the first row: modelled from the building kit
    if (kit && this._kch && arch <= 2 && H < 40 && !(arch === 2 && H > 50)) { this._kitBuilding(ch, x, z, sx, sz, H, yaw, side, fam, base, seed, tc, k); return; }
    let y0 = VB - 1.5, v0 = -1.5, top;   // current mass foot and its v
    let cw = w, cd = d, cch = 0, cx = x, cz = z;
    // ---- podium (towers and some office blocks)
    const tall = arch === 3 || (arch === 2 && H > 50);
    if (tall && brnd() < 0.7 && w > 18 && d > 18) {
      const pf = arch === 3 ? 2 + Math.floor(brnd() * 3) : 2 + Math.floor(brnd() * 2);
      const pfam = brnd() < 0.5 ? 1 : brnd() < 0.5 ? 4 : 3, pst = FAM_ST[pfam];
      const pTop = base ? baseHt(base) + pf * pst : (pf + 1) * pst;
      const pc = PAL[pfam][tint % PAL[pfam].length];
      col(pc[0] * k, pc[1] * k, pc[2] * k, 1); bx(pfam, seed, pTop, base);
      footprint(cx, cz, w, d, yaw, 0, 0);
      prism(y0, VB + pTop, v0, 1);
      if (lvl > 0) { col(trimC[0], trimC[1], trimC[2], 1); bx(10, seed, pTop, 0); footprint(cx, cz, w, d, yaw, 0, 0.35); prism(VB + pTop - 0.2, VB + pTop + 0.7, pTop - 0.2, 3); }
      if (lvl === 2) this._streetFront(ch, cx, cz, w, d, yaw, side, base, seed, pc);
      // tower: narrower, pushed back from the road a little, corners maybe cut
      const tw = snapB(w * (0.5 + 0.25 * brnd()), bay, 3), td = snapB(d * (0.5 + 0.25 * brnd()), bay, 3);
      const slack = (w - tw) / 2;
      cx = x + side * slack * 0.6 * brnd() * Math.cos(yaw); cz = z + (brnd() - 0.5) * (d - td) * 0.5;
      cw = tw; cd = td;
      y0 = VB + pTop; v0 = pTop; base = 0;
    } else if (lvl === 2) {
      this._streetFront(ch, cx, cz, w, d, yaw, side, base, seed, tc);
    }
    const vOff = base ? baseHt(base) - st : 0;
    // window rows: from vOff on a block that stands on the street, from 0 on a tower
    const g0 = v0 > 0 ? 0 : vOff;
    let nF = Math.max(2, Math.round((H - vOff) / st));
    if (v0 > 0) nF = Math.max(3, Math.round((H - v0) / st));
    top = v0 > 0 ? Math.ceil(v0 / st) * st + nF * st : vOff + nF * st;
    cch = (arch === 3 && brnd() < 0.45) || (arch === 2 && brnd() < 0.18) ? bay * (brnd() < 0.5 ? 1 : 2) : 0;
    if (Math.min(cw, cd) < 4 * bay) cch = 0;
    // setbacks: the tower steps in once or twice on the way up
    const nSet = arch === 3 ? (H > 140 ? 2 : brnd() < 0.6 ? 1 : 0) : arch === 2 && H > 45 && brnd() < 0.4 ? 1 : 0;
    if (this._craneWant && arch >= 2 && lvl === 1 && H > 40 && v0 <= 0) {
      // going up: glazed to half height, bare frame above, a crane alongside
      this._craneWant = false;
      const vS = g0 + Math.max(3, Math.round((top * 0.5 - g0) / st)) * st;
      col(tc[0], tc[1], tc[2], 1); bx(glass ? fam : 1, seed, vS, base);
      footprint(cx, cz, cw, cd, yaw, 0, 0);
      prism(y0, VB + vS, v0, 0);
      col(0.6, 0.58, 0.55, 1); bx(11, seed, top, 0);
      prism(VB + vS, VB + top, vS, 1);
      const lz = cd / 2 + 3.5;
      this._crane(ch, cx + lz * Math.sin(yaw), VB, cz + lz * Math.cos(yaw), top + 14 + brnd() * 12, brnd() * Math.PI * 2);
      this._use(ch, 'bldg');
      return;
    }
    const crownT = arch === 3 ? Math.floor(brnd() * 5) : -1;       // 0 steps 1 plant band 2 slope 3 spire 4 flat
    const balF = fam === 8 && lvl === 2 ? 1 << (cch ? roadFace8 : roadFace4) : 0;
    col(tc[0] * (glass ? 1 : k), tc[1] * (glass ? 1 : k), tc[2] * (glass ? 1 : k), 1);
    let yA = y0, vA = v0;
    for (let s = 0; s <= nSet; s++) {
      const last = s === nSet;
      const gg = s === 0 ? g0 : 0;
      let vTop = last ? top : gg + Math.round((vA + (top - vA) * (0.5 + 0.25 * brnd()) - gg) / st) * st;
      if (!last && (vTop < vA + 3 * st || vTop > top - 3 * st)) vTop = Math.min(top - 3 * st, Math.max(vA + 3 * st, vTop));
      bx(fam, seed, vTop, s === 0 ? base : 0);
      footprint(cx, cz, cw, cd, yaw, cch, 0);
      BAL_FACES = s === 0 ? balF : 0;
      prism(yA, VB + vTop, vA, 1);
      BAL_FACES = 0;
      // ledges: slab edges at every floor on ribbon and brutalist blocks, a band on precast
      if (lvl > 0 && !glass && fam !== 8 && fam !== 2) {
        const every = fam === 3 || fam === 6 ? 1 : fam === 1 ? (lvl === 2 ? 1 : 3) : 4;
        const out = fam === 6 ? 0.55 : fam === 3 ? 0.28 : 0.18, th = fam === 6 ? 0.5 : 0.22;
        col(tc[0] * k * 1.04, tc[1] * k * 1.04, tc[2] * k * 1.04, 1); bx(10, seed, vTop, 0);
        const gl0 = s === 0 ? g0 : 0;
        let nL = 0;
        for (let f = Math.max(1, Math.ceil((vA + 1 - gl0) / st)); nL < 40; f += every) {
          const vl = gl0 + f * st;
          if (vl > vTop - 0.6) break;
          footprint(cx, cz, cw, cd, yaw, cch, out);
          prism(VB + vl - th * 0.5, VB + vl + th * 0.5, vl - th * 0.5, 3);
          nL++;
        }
        col(tc[0] * (glass ? 1 : k), tc[1] * (glass ? 1 : k), tc[2] * (glass ? 1 : k), 1);
      }
      // vertical fins on the faces toward the road
      if (lvl > 0 && fam === 5) {
        col(tc[0] * 0.8, tc[1] * 0.8, tc[2] * 0.8, 1); bx(12, seed, vTop, 0);
        footprint(cx, cz, cw, cd, yaw, cch, 0);
        const rf = cch ? roadFace8 : roadFace4;
        for (let fi = rf - 1; fi <= rf + 1; fi++) {
          const i = (fi + FN) % FN, L = wallLen(i);
          for (let u = bay; u < L - 0.5; u += bay) wallBox(i, u - 0.09, u + 0.09, 0, 0.55, yA + 0.2, VB + vTop - 0.3, false);
        }
        col(tc[0], tc[1], tc[2], 1);
      }
      // balconies toward the road: slab, glass front, glass ends
      if (s === 0 && balF) {
        footprint(cx, cz, cw, cd, yaw, cch, 0);
        const i = cch ? roadFace8 : roadFace4, L = wallLen(i), shift = Math.floor(seed * 2);
        for (let f = 1; f < nF; f++) {
          const yl = VB + vOff + f * st;
          if (yl > VB + vTop - 1) break;
          for (let c = 0; c * bay < L - bay + 0.01; c++) {
            if ((c + shift) % 2 !== 0) continue;
            const a = c * bay + 0.12, e = (c + 1) * bay - 0.12;
            col(tc[0] * 1.05, tc[1] * 1.05, tc[2] * 1.05, 1); bx(10, seed, top, 0);
            wallBox(i, a, e, 0, 1.35, yl - 0.1, yl + 0.12, true);
            col(0.55, 0.62, 0.6, 1); bx(15, seed, top, 0);
            wallBox(i, a + 0.04, e - 0.04, 1.25, 1.3, yl + 0.12, yl + 1.12, false);
          }
        }
        col(tc[0] * k, tc[1] * k, tc[2] * k, 1);
      }
      if (!last) {
        // step in: a bay on each side (keep at least three bays)
        const ncw = Math.max(3 * bay, cw - 2 * bay * (1 + (brnd() < 0.3 ? 1 : 0))), ncd = Math.max(3 * bay, cd - 2 * bay);
        if (lvl > 0) {
          // a terrace parapet on the step
          col(trimC[0], trimC[1], trimC[2], 1); bx(10, seed, vTop, 0);
          footprint(cx, cz, cw, cd, yaw, cch, 0);
          parapet(VB + vTop, VB + vTop + 1.1, 0.3, cx, cz, cw, cd, yaw, cch);
          col(tc[0] * (glass ? 1 : k), tc[1] * (glass ? 1 : k), tc[2] * (glass ? 1 : k), 1);
        }
        cw = ncw; cd = ncd;
        if (Math.min(cw, cd) < 4 * bay) cch = 0;
        yA = VB + vTop; vA = vTop;
      }
    }
    let yT = VB + top;
    // ---- crown
    if (arch === 3) {
      if (crownT === 0) {
        // stepped crown: shrinking tiers of two floors
        let tw = cw, td = cd, v = top;
        for (let t = 0; t < 3 && Math.min(tw, td) > 4 * bay; t++) {
          tw -= 2 * bay; td -= 2 * bay;
          bx(fam, seed, v + 2 * st, 0);
          footprint(cx, cz, tw, td, yaw, cch ? bay : 0, 0);
          prism(VB + v, VB + v + 2 * st, v, 1);
          v += 2 * st;
        }
        yT = VB + v;
      } else if (crownT === 1) {
        // two floors of plant behind louvres, set in a little
        col(0.5, 0.52, 0.54, 1); bx(7, seed, top + 7, 0);
        footprint(cx, cz, cw, cd, yaw, cch, -0.6);
        prism(yT, yT + 7, top, 1);
        yT += 7;
      } else if (crownT === 2) {
        // a sloping glass top, high toward the back
        const rise = Math.min(cw, cd) * (0.35 + 0.3 * brnd());
        bx(fam, seed, top + rise, 0);
        footprint(cx, cz, cw, cd, yaw, 0, 0);
        // high away from the road: corners 1 and 2 are on local +x
        const h0 = side > 0 ? 0 : rise, h1 = side > 0 ? rise : 0;
        for (let i = 0; i < 4; i++) {
          const j = (i + 1) & 3, dx = FX[j] - FX[i], dz = FZ[j] - FZ[i];
          const hi = i === 1 || i === 2 ? h1 : h0, hj = j === 1 || j === 2 ? h1 : h0;
          quad(FX[i], yT, FZ[i], FX[j], yT, FZ[j], FX[j], yT + hj, FZ[j], FX[i], yT + hi, FZ[i], dz, 0, -dx, i * 128, top, i * 128 + Math.hypot(dx, dz), top + Math.max(hi, hj));
        }
        quad(FX[0], yT + h0, FZ[0], FX[1], yT + h1, FZ[1], FX[2], yT + h1, FZ[2], FX[3], yT + h0, FZ[3], 0, 1, 0, 0, 0, 1, 1);
        yT += rise;
      }
    }
    // ---- roof: parapet, plant, tanks, masts, helipad, terraces, signs
    const roofW = cw, roofD = cd;
    if (crownT !== 2 && lvl > 0) {
      col(trimC[0], trimC[1], trimC[2], 1); bx(10, seed, top, 0);
      if (fam === 2 || fam === 1 || fam === 8) {
        // a cornice on traditional blocks
        footprint(cx, cz, roofW, roofD, yaw, cch, fam === 2 ? 0.45 : 0.3);
        prism(yT - 0.5, yT + 0.1, top - 0.5, 3);
      }
      footprint(cx, cz, roofW, roofD, yaw, cch, 0);
      parapet(yT, yT + 0.9 + 0.5 * seed, 0.3, cx, cz, roofW, roofD, yaw, cch);
    }
    if (crownT !== 2) {
      const nPlant = lvl === 0 ? (brnd() < 0.6 ? 1 : 0) : 1 + Math.floor(brnd() * 3);
      for (let i = 0; i < nPlant; i++) {
        const pw = 2.5 + brnd() * Math.min(9, roofW * 0.35), pd = 2.5 + brnd() * Math.min(9, roofD * 0.35), ph = 1.8 + brnd() * 2.6;
        const lx = (brnd() - 0.5) * Math.max(0, roofW - pw - 3), lz = (brnd() - 0.5) * Math.max(0, roofD - pd - 3);
        const gy = 0.48 + 0.24 * brnd();
        col(gy, gy * 1.01, gy * 1.03, 1); bx(7, seed, top + ph, 0);
        footprint(cx + lx * Math.cos(yaw) + lz * Math.sin(yaw), cz - lx * Math.sin(yaw) + lz * Math.cos(yaw), pw, pd, yaw, 0, 0);
        prism(yT, yT + ph, yT - VB, 1);
      }
      if (lvl > 0) {
        const lx = (brnd() - 0.5) * (roofW - 6), lz = (brnd() - 0.5) * (roofD - 6);
        const tx = cx + lx * Math.cos(yaw) + lz * Math.sin(yaw), tz = cz - lx * Math.sin(yaw) + lz * Math.cos(yaw);
        const pick = brnd();
        if ((arch === 1 || arch === 0) && pick < 0.45 && roofW > 10 && roofD > 10) {
          // timber water tank on a steel stand
          col(0.36, 0.27, 0.19, 1); bx(10, seed, 0, 0);
          const tr = 1.5 + brnd() * 1.2;
          for (let o = 0; o < 4; o++) beam(tx + (o & 1 ? 1 : -1) * tr * 0.6, yT, tz + (o & 2 ? 1 : -1) * tr * 0.6, tx + (o & 1 ? 1 : -1) * tr * 0.6, yT + 2.4, tz + (o & 2 ? 1 : -1) * tr * 0.6, 0.09, 0.09);
          cyl(tx, yT + 2.4, tz, tr, 2.6 + brnd() * 1.6);
        } else if (arch === 1 && pick < 0.75 && roofW > 12) {
          // roof terrace: planters, a pergola, a couple of small trees
          col(0.42, 0.4, 0.36, 1); bx(10, seed, 0, 0);
          footprint(tx, tz, 6, 4, yaw, 0, 0); prism(yT, yT + 0.6, 0, 1);
          col(0.3, 0.29, 0.28, 1); bx(12, seed, 0, 0);
          for (let o = 0; o < 4; o++) beam(tx + (o & 1 ? 2.6 : -2.6), yT, tz + (o & 2 ? 1.8 : -1.8), tx + (o & 1 ? 2.6 : -2.6), yT + 2.6, tz + (o & 2 ? 1.8 : -1.8), 0.07, 0.07);
          for (let o = -2; o <= 2; o++) beam(tx + o * 1.2, yT + 2.6, tz - 2, tx + o * 1.2, yT + 2.6, tz + 2, 0.05, 0.1);
          // (the chunk's random stream is put back: the rest of the chunk does not depend on
          // whether this roof had a terrace, so a modelled building in its place changes nothing else)
          if (lvl === 2) { const rs = RS; this._tree(ch, tx + 2.0, yT + 0.6, tz, 3.4, 0, 0.9); this._tree(ch, tx - 2.2, yT + 0.6, tz + 0.5, 2.6, 3, 1.0); RS = rs; this._use(ch, 'bldg'); }
        } else if (arch >= 2 && pick < 0.55) {
          // stair and lift overrun
          col(tc[0] * 0.8, tc[1] * 0.8, tc[2] * 0.8, 1); bx(4, seed, top + 4, 0);
          footprint(tx, tz, 4 + brnd() * 3, 3.2 + brnd() * 3, yaw, 0, 0); prism(yT, yT + 3.6, yT - VB, 1);
        }
      }
      // masts and a helipad on the tall ones
      if (arch === 3 || (arch === 2 && H > 60 && brnd() < 0.4)) {
        if (crownT === 3 || (arch === 3 && brnd() < 0.35)) {
          col(0.55, 0.56, 0.58, 1); bx(12, seed, 0, 0);
          const sh = crownT === 3 ? 18 + brnd() * 30 : 6 + brnd() * 12;
          beam(cx, yT, cz, cx, yT + sh, cz, crownT === 3 ? 1.1 : 0.2, crownT === 3 ? 1.1 : 0.2, 0.12);
          yT += sh * 0.6;
        } else if (arch === 3 && crownT === 4 && Math.min(roofW, roofD) > 22) {
          col(0.22, 0.23, 0.24, 1); bx(10, seed, 0, 0);
          footprint(cx, cz, 17, 17, yaw, 5, 0); prism(yT + 0.8, yT + 1.4, 0, 3);
          for (let o = 0; o < 4; o++) beam(cx + (o & 1 ? 5 : -5), yT, cz + (o & 2 ? 5 : -5), cx + (o & 1 ? 5 : -5), yT + 0.8, cz + (o & 2 ? 5 : -5), 0.2, 0.2);
          bx(13, seed, 0, 0); col(1, 1, 1, 1);
          footprint(cx, cz, 14, 14, yaw, 0, 0);
          quad(FX[0], yT + 1.42, FZ[0], FX[1], yT + 1.42, FZ[1], FX[2], yT + 1.42, FZ[2], FX[3], yT + 1.42, FZ[3], 0, 1, 0, 0, 0, 1, 1);
          if (q.extras) {
            this._use(ch, 'glowN');
            for (let o = 0; o < 8; o++) { const a = o * Math.PI / 4; sprite(cx + Math.cos(a) * 8, yT + 1.6, cz + Math.sin(a) * 8, 0.9, 0.3, 1.2, 0.4, 0.0012); }
            this._use(ch, 'bldg');
          }
        }
      }
      // a billboard on a low roof beside the road
      if (near && arch <= 1 && H < 30 && lvl === 2 && brnd() < 0.3 && (this._roofBill || 0) < 1) {
        this._roofBill = 1;
        this._roofBillboard(ch, cx, cz, roofW, roofD, yaw, side, yT);
        this._use(ch, 'bldg');
      }
    }
    // ---- skyline: roof shapes on the blocks beyond the first rows (a setback top of two or
    // three more storeys, a louvred plant penthouse, a hipped roof on flats), so the far city is
    // not a field of flat boxes. Drawn after every other choice of this building's generator.
    if (dist > 60 && ((arch >= 1 && arch <= 2 && crownT < 0 && H > 20 && nSet === 0) || (arch === 3 && crownT === 4 && lvl === 0))) {
      this._use(ch, 'bldg');
      const pk = brnd(), inset = 0.6 + 0.18 * brnd(), tw = snapB(cw * inset, bay, 3), td = snapB(cd * inset, bay, 3);
      if (pk < 0.4 && Math.min(cw, cd) > 4 * bay) {
        const nT = 2 + Math.floor(brnd() * 2);
        col(tc[0] * (glass ? 1 : k), tc[1] * (glass ? 1 : k), tc[2] * (glass ? 1 : k), 1); bx(fam, seed, top + nT * st, 0);
        footprint(cx, cz, tw, td, yaw, 0, 0); prism(VB + top, VB + top + nT * st, top, 1);
        col(trimC[0], trimC[1], trimC[2], 1); bx(10, seed, top + nT * st, 0);
        footprint(cx, cz, tw, td, yaw, 0, 0); prism(VB + top + nT * st, VB + top + nT * st + 1.0, 0, 1);
        yT = Math.max(yT, VB + top + nT * st + 1);
      } else if (pk < 0.68 || arch === 3) {
        const ph = arch === 3 ? 7 + brnd() * 5 : 4 + brnd() * 3;
        col(0.5, 0.52, 0.54, 1); bx(7, seed, top + ph, 0);
        footprint(cx, cz, tw, td, yaw, 0, 0); prism(VB + top, VB + top + ph, top, 1);
        yT = Math.max(yT, VB + top + ph);
      } else if (pk < 0.9 && arch === 1) {
        // hipped roof: slate planes up to a ridge along the longer side
        const rc = brnd() < 0.5 ? [0.16, 0.16, 0.18] : [0.32, 0.18, 0.13];
        col(rc[0], rc[1], rc[2], 1); bx(10, seed, 0, 0);
        const hx = cw / 2 + 0.3, hz = cd / 2 + 0.3, rh = Math.min(hx, hz) * 0.75, y0 = VB + top + 0.05, y1 = y0 + rh;
        const c = Math.cos(yaw), sn = Math.sin(yaw), P = (lx, lz) => [cx + lx * c + lz * sn, cz - lx * sn + lz * c];
        const p0 = P(-hx, -hz), p1 = P(hx, -hz), p2 = P(hx, hz), p3 = P(-hx, hz);
        const along = hz >= hx, ra = along ? P(0, -hz + hx) : P(-hx + hz, 0), rb = along ? P(0, hz - hx) : P(hx - hz, 0);
        const pl = (a, b, e, f, hxn, hzn) => quad(a[0], y0, a[1], b[0], y0, b[1], e[0], y1, e[1], f[0], y1, f[1], hxn * c + hzn * sn, 1, -hxn * sn + hzn * c, 0, 0, 1, 1);
        if (along) { pl(p0, p1, ra, ra, 0, -1); pl(p1, p2, rb, ra, 1, 0); pl(p2, p3, rb, rb, 0, 1); pl(p3, p0, ra, rb, -1, 0); }
        else { pl(p0, p1, rb, ra, 0, -1); pl(p1, p2, rb, rb, 1, 0); pl(p2, p3, ra, rb, 0, 1); pl(p3, p0, ra, ra, -1, 0); }
        yT = Math.max(yT, y1);
      }
    }
    // aviation lights on the tallest roofs
    if (q.extras && yT - VB > 70) {
      this._use(ch, 'glowN');
      sprite(cx, yT + 1.5, cz, 3.0, 1.0, 0.08, 0.06, 0.0032);
      if (yT - VB > 120) {
        footprint(cx, cz, roofW, roofD, yaw, cch, 0);
        for (let i = 0; i < FN; i += FN / 4) sprite(FX[i], VB + top + 1.2, FZ[i], 2.2, 1.0, 0.08, 0.06, 0.0026);
      }
      this._use(ch, 'bldg');
    }
    // lit crowns on some of the towers at night: a band of light round the top floors
    if (q.extras && arch === 3 && H > 90 && crownT !== 2 && crownT !== 3 && brnd() < 0.4) {
      const CR = [[0.9, 0.85, 0.7], [0.45, 0.65, 1.0], [1.0, 0.7, 0.3], [0.8, 0.85, 1.0]], cc = CR[Math.floor(brnd() * CR.length)];
      this._use(ch, 'glowN');
      footprint(cx, cz, roofW + 0.2, roofD + 0.2, yaw, cch, 0);
      col(cc[0] * 0.7, cc[1] * 0.7, cc[2] * 0.7, 1);
      const yb0 = VB + top - 2.6, yb1 = VB + top - 0.4;
      for (let i = 0; i < FN; i++) {
        const j = i + 1 === FN ? 0 : i + 1;
        fquad(FX[i], yb0, FZ[i], FX[j], yb0, FZ[j], FX[j], yb1, FZ[j], FX[i], yb1, FZ[i]);
      }
      this._use(ch, 'bldg');
    }
    // an abstract neon panel on a near wall facing the road
    if (near && r3 < 0.3 && q.extras && H > 14) this._neon(ch, x, yb, z, w, H, yaw, side, r1, r2);
  }

  // A building from the kit (buildings.js): footprint snapped to its 3 m bays, a 4.5 m ground
  // storey and 3 m storeys. The shader box stays (it is what shows past the kit's range) but
  // stands KIT_INSET behind the kit's walls and just under its roof line; the pavement round
  // it stays too. The kit's front faces the road.
  _kitBuilding(ch, x, z, sx, sz, H, yaw, side, fam, base, seed, tc, k) {
    const style = fam === 2 ? 'brick' : fam === 0 || fam === 5 ? 'office' : fam === 1 || fam === 6 ? 'precast' : 'clad';
    const nx = Math.max(3, Math.round(sz / KIT_BAY)), nz = Math.max(3, Math.round(sx / KIT_BAY));
    const floors = Math.max(3, Math.min(12, 1 + Math.round((H - KIT_GH) / KIT_ST)));
    const Lx = nx * KIT_BAY, Lz = nz * KIT_BAY, ytop = KIT_GH + (floors - 1) * KIT_ST;
    // the box: the facade shader of its family, on the kit's footprint, inset, drawn on the
    // kit's grid (base + 100) with shops at street level as the kit has; blank cladding (no
    // windows) and board-marked concrete take the family nearest the kit's style
    const tint = [tc[0] * k, tc[1] * k, tc[2] * k];
    col(tint[0], tint[1], tint[2], 1); bx(fam === 4 ? 3 : fam === 6 ? 1 : fam, seed, ytop, 101);
    footprint(x, z, Lz, Lx, yaw, 0, -KIT_INSET);
    prism(VB - 1.5, VB + ytop - 0.05, -1.5, 1);
    col(0.42, 0.41, 0.39, 1); bx(9, seed, 0, 0);          // pavement (family 9)
    footprint(x, z, Lz, Lx, yaw, 0, 2.6);
    prism(VB - 0.6, VB + 0.14, -0.6, 1);
    // the kit frame: front along +x, outward +z, the building behind it (-z). Its front
    // faces the road: turned a quarter either way from the building's own frame
    const th = yaw + (side < 0 ? Math.PI / 2 : -Math.PI / 2), c = Math.cos(yaw), s = Math.sin(yaw);
    const lx = side < 0 ? Lz / 2 : -Lz / 2, lz = side < 0 ? Lx / 2 : -Lx / 2;
    const ox = x + lx * c + lz * s, oz = z - lx * s + lz * c;
    const cityTint = fam === 0 || fam === 5 ? [0.05, 0.06, 0.07] : tint;
    // a gap block (_corridor) carries its seed + 2: the kit's shader lights more of its windows
    this._city.building(ch.kit, style, nx, nz, floors, ox, VB, oz, th, cityTint, seed + (this._gapLit ? 2 : 0));
    ch.kitStamp = ++this._kitStamp;
  }

  // Street frontage of a near building: a kerbed pavement round it, awnings over the shops,
  // a canopy over a lobby entrance. Leaves the current footprint as the building's.
  _streetFront(ch, cx, cz, w, d, yaw, side, base, seed, c) {
    col(0.42, 0.41, 0.39, 1); bx(9, seed, 0, 0);          // pavement (family 9)
    footprint(cx, cz, w, d, yaw, 0, 2.6);
    prism(VB - 0.6, VB + 0.14, -0.6, 1);
    footprint(cx, cz, w, d, yaw, 0, 0);
    const i = side > 0 ? 3 : 1, L = wallLen(i), j = (i + 1) & 3;
    const dx = FX[j] - FX[i], dz = FZ[j] - FZ[i], tx = dx / L, tz = dz / L, nx = tz, nz = -tx;
    if (base === 1) {
      for (let u = 0.2; u + 3.6 <= L; u += 4) {
        if (brnd() < 0.35) continue;
        const ac = AWNING[Math.floor(brnd() * AWNING.length)];
        col(ac[0], ac[1], ac[2], 1); bx(10, seed, 0, 0);
        const ax = FX[i] + tx * u, az = FZ[i] + tz * u, bxp = ax + tx * 3.6, bzp = az + tz * 3.6, o = 1.5, y1 = VB + 3.5, y2 = VB + 2.85;
        quad(ax, y1, az, bxp, y1, bzp, bxp + nx * o, y2, bzp + nz * o, ax + nx * o, y2, az + nz * o, nx, 1.5, nz, 0, 0, 1, 1);
        quad(ax + nx * o, y2, az + nz * o, bxp + nx * o, y2, bzp + nz * o, bxp + nx * o, y2 - 0.32, bzp + nz * o, ax + nx * o, y2 - 0.32, az + nz * o, nx, 0, nz, 0, 0, 1, 1);
        quad(ax, y1, az, ax + nx * o, y2, az + nz * o, ax + nx * o, y2 - 0.32, az + nz * o, ax, y1, az, -tx, 0, -tz, 0, 0, 1, 1);
        quad(bxp, y1, bzp, bxp + nx * o, y2, bzp + nz * o, bxp + nx * o, y2 - 0.32, bzp + nz * o, bxp, y1, bzp, tx, 0, tz, 0, 0, 1, 1);
      }
    } else if (base === 2) {
      col(0.18, 0.19, 0.2, 1); bx(12, seed, 0, 0);
      wallBox(i, L / 2 - 4, L / 2 + 4, 0, 3.2, VB + 4.7, VB + 5.1, true);
    } else if (base === 3) {
      col(0.3, 0.3, 0.3, 1); bx(12, seed, 0, 0);
      wallBox(i, 0.3, L - 0.3, 0, 1.1, VB + 4.3, VB + 4.45, true);
    }
  }

  // A billboard standing on a low roof, facing the road, floodlit at night.
  _roofBillboard(ch, cx, cz, rw, rd, yaw, side, yT) {
    const BW = Math.min(12, rd * 0.8), BH = 3.6, c = Math.cos(yaw), s = Math.sin(yaw);
    const lx = -side * (rw / 2 - 2.2), y0 = yT + 1.8;
    const px = (lz) => cx + lx * c + lz * s, pz = (lz) => cz - lx * s + lz * c;
    col(0.24, 0.25, 0.26, 1); bx(12, 0.5, 0, 0);
    for (const lz of [-BW * 0.35, BW * 0.35]) {
      beam(px(lz), yT, pz(lz), px(lz), y0 + BH, pz(lz), 0.16, 0.16);
      beam(px(lz) + side * 1.6 * c, yT, pz(lz) - side * 1.6 * s, px(lz), y0 + BH * 0.7, pz(lz), 0.1, 0.1);
    }
    beam(px(-BW / 2), y0 - 0.1, pz(-BW / 2), px(BW / 2), y0 - 0.1, pz(BW / 2), 0.25, 0.12);
    this._use(ch, 'sign');
    col(1, 1, 1, 3);
    const cell = Math.floor(brnd() * 5), ua = cell < 3 ? 0 : 0.5, v1 = cell < 3 ? 0.5 - cell * 0.125 : 0.375 - (cell - 3) * 0.125, v0 = v1 - 0.125, f = -side * 0.2;
    // left end as seen from the road first, so the picture reads the right way round
    const la = side > 0 ? -BW / 2 : BW / 2, lb = -la;
    const ox = f * c, oz = -f * s;
    quad(px(la) + ox, y0, pz(la) + oz, px(lb) + ox, y0, pz(lb) + oz, px(lb) + ox, y0 + BH, pz(lb) + oz, px(la) + ox, y0 + BH, pz(la) + oz, -side * c, 0, side * s, ua, v0, ua + 0.5, v1);
    if (this._q.extras) {
      this._use(ch, 'glowN');
      for (const lz of [-BW * 0.3, 0, BW * 0.3]) sprite(px(lz) - side * 1.0 * c, y0 - 0.3, pz(lz) + side * 1.0 * s, 1.0, 1.3, 1.25, 1.1, 0.0016);
    }
  }

  // An abstract neon panel on the wall facing the road (no lettering, no brand).
  _neon(ch, x, yb, z, sx, h, yaw, side, r1, r2) {
    const c = NEON[Math.floor(r1 * NEON.length)], cs = Math.cos(yaw), sn = Math.sin(yaw);
    const fx = x - side * (sx / 2 + 0.3) * cs, fz = z + side * (sx / 2 + 0.3) * sn, hw = 0.9 + r2 * 1.2, hh = 3 + r1 * 4, yc = Math.min(yb + h, yb + 1.5 + h) - hh - 2;
    if (yc - hh < yb + 6) return;
    const hx = hw + 1.2, hy = hh + 1.2;
    // a dark sign board behind the tubes: without one the tubes (additive light) read by day
    // and at dusk as pale, glowing wire frames standing off the wall
    this._use(ch, 'conc');
    col(0.03, 0.032, 0.036, 4.0);
    cbox(x - side * (sx / 2 + 0.14) * cs, yc - hh - 0.35, z + side * (sx / 2 + 0.14) * sn, 0.22, 2 * hh + 0.7, 2 * hw + 0.7, yaw, 1);
    this._use(ch, 'glowN');
    col(c[0] * 0.3, c[1] * 0.3, c[2] * 0.3, 1);
    gquad(fx - hx * sn, yc - hy, fz - hx * cs, fx + hx * sn, yc - hy, fz + hx * cs, fx + hx * sn, yc + hy, fz + hx * cs, fx - hx * sn, yc + hy, fz - hx * cs);
    col(c[0] * 1.6, c[1] * 1.6, c[2] * 1.6, 1);
    const ox = -side * 0.04 * cs, oz = side * 0.04 * sn;
    const t = 0.09;
    const bar = (u0, v0, u1, v1) => fquad(fx + ox + u0 * sn, yc + v0, fz + oz + u0 * cs, fx + ox + u1 * sn, yc + v0, fz + oz + u1 * cs,
      fx + ox + u1 * sn, yc + v1, fz + oz + u1 * cs, fx + ox + u0 * sn, yc + v1, fz + oz + u0 * cs);
    bar(-hw, -hh, hw, -hh + t); bar(-hw, hh - t, hw, hh); bar(-hw, -hh, -hw + t, hh); bar(hw - t, -hh, hw, hh);
    const c2 = NEON[(Math.floor(r1 * NEON.length) + 2) % NEON.length];
    col(c2[0] * 1.5, c2[1] * 1.5, c2[2] * 1.5, 1);
    const rows = Math.max(2, Math.floor(hh / 1.1));
    for (let k = 0; k < rows; k++) {
      const v = -hh + (k + 0.75) * (2 * hh / (rows + 0.5)), len = (0.35 + 0.55 * ((r2 * 7.3 + k * 0.618) % 1)) * (2 * hw - 0.5);
      bar(-hw + 0.25, v, -hw + 0.25 + len, v + t * 1.3);
    }
  }

  // A side street leaving the highway at z: asphalt between pavements, parked cars, trees,
  // and a line of street lamps running away into the city.
  _crossStreet(ch, side, e, zs) {
    const q = this._q, hd = this.heading(zs), c = Math.cos(hd), s = Math.sin(hd);
    const cx0 = this.centerX(zs), y = this.height(zs) + this._groundAt(zs);
    const P = (lat, a) => _bp.set(cx0 + side * lat * c + a * s, 0, zs - side * lat * s + a * c);
    const L0 = e + 1, L1 = e + 430;
    this._use(ch, 'conc');
    const strip = (a0, a1, yy, r, g, b) => {
      col(r, g, b, 0);
      const p0x = P(L0, a0).x, p0z = _bp.z, p1x = P(L1, a0).x, p1z = _bp.z, p2x = P(L1, a1).x, p2z = _bp.z, p3x = P(L0, a1).x, p3z = _bp.z;
      quad(p0x, yy, p0z, p1x, yy, p1z, p2x, yy, p2z, p3x, yy, p3z, 0, 1, 0, 0, 0, 1, 1);
    };
    strip(-4.6, 4.6, y + 0.06, 0.075, 0.075, 0.08);
    strip(-7.2, -4.6, y + 0.16, 0.3, 0.29, 0.28);
    strip(4.6, 7.2, y + 0.16, 0.3, 0.29, 0.28);
    // lamps: poles near the highway, then just their light further out
    for (let k = 0, lat = L0 + 6; lat < L1 - 10; k++, lat += 27) {
      const a = k & 1 ? 6.4 : -6.4;
      P(lat, a);
      const lx = _bp.x, lz = _bp.z;
      if (k < 7) {
        this._use(ch, 'conc');
        col3(C_METAL, 2.1);
        beam(lx, y, lz, lx, y + 7.5, lz, 0.1, 0.1, 0.7);
        P(lat, a * 0.78);
        beam(lx, y + 7.5, lz, _bp.x, y + 7.6, _bp.z, 0.05, 0.05);
      }
      if (q.extras || k < 6) {
        this._use(ch, 'glowN');
        P(lat, a * 0.78);
        sprite(_bp.x, y + 7.3, _bp.z, 3.2, 1.4, 0.95, 0.5, 0.003);
        if (k < 9) decal(_bp.x, y + 0.2, _bp.z, 6, 6, 0.16, 0.11, 0.06);
      }
    }
    // parked cars along both kerbs
    this._use(ch, 'bldg');
    for (let k = 0; k < 2; k++) {
      const a = k ? 3.5 : -3.5;
      for (let lat = L0 + 4 + rr(0, 4); lat < L0 + 220; lat += rr(5.4, 7.5)) {
        if (rnd() < 0.3) continue;
        const cc = CAR_COLS[Math.floor(rnd() * CAR_COLS.length)];
        P(lat, a);
        this._parkedCar(_bp.x, y + 0.06, _bp.z, hd, cc, rnd());
      }
    }
    // street trees
    for (let k = 0; k < 2; k++) {
      const a = k ? 6.0 : -6.0;
      for (let lat = L0 + 9 + rr(0, 6); lat < L0 + 170; lat += rr(11, 16)) {
        P(lat, a);
        this._tree(ch, _bp.x, y + 0.16, _bp.z, rr(6, 9), rnd() < 0.7 ? 0 : 1, rr(0.8, 1.05));
      }
    }
  }

  // Parked car: a body and a glass house, in the building batch (glossy paint).
  _parkedCar(x, y, z, yaw, cc, r) {
    const len = 4.2 + r * 0.5;
    col(cc[0], cc[1], cc[2], 1); bx(14, r, 0, 0);
    footprint(x, z, len, 1.8, yaw, 0, 0); prism(y + 0.28, y + 0.95, 0, 1);
    col(0.035, 0.04, 0.045, 1);
    footprint(x - (r - 0.5) * 0.3 * Math.cos(yaw), z + (r - 0.5) * 0.3 * Math.sin(yaw), len * 0.52, 1.6, yaw, 0, 0); prism(y + 0.95, y + 1.42, 0, 1);
    col(0.02, 0.02, 0.02, 1);
    footprint(x, z, len * 0.8, 1.6, yaw, 0, 0); prism(y, y + 0.28, 0, 0);
  }

  // Tower crane beside a building going up: lattice mast, jib, counter-jib with its
  // weights, ties from the apex, a hook hanging; red lights at the top and the tips.
  _crane(ch, x, y, z, hgt, ang) {
    this._use(ch, 'conc');
    const yel = rnd() < 0.6;
    if (yel) col(0.86, 0.6, 0.06, 4); else col(0.85, 0.85, 0.82, 4);
    const m = 0.95, seg = 3.4, top = y + hgt;
    for (let o = 0; o < 4; o++) beam(x + (o & 1 ? m : -m), y, z + (o & 2 ? m : -m), x + (o & 1 ? m : -m), top, z + (o & 2 ? m : -m), 0.09, 0.09);
    let k = 0;
    for (let yy = y; yy + seg <= top; yy += seg, k++) {
      const f = k & 1 ? 1 : -1;
      beam(x - m, yy, z - m * f, x - m, yy + seg, z + m * f, 0.05, 0.05);
      beam(x + m, yy, z + m * f, x + m, yy + seg, z - m * f, 0.05, 0.05);
      beam(x - m * f, yy, z - m, x + m * f, yy + seg, z - m, 0.05, 0.05);
      beam(x + m * f, yy, z + m, x - m * f, yy + seg, z + m, 0.05, 0.05);
    }
    const ca = Math.cos(ang), sa = Math.sin(ang);
    const J = 42 + rnd() * 18, C = 14 + rnd() * 4;
    cbox(x, top, z, 2.6, 1.6, 2.6, -ang, 1);
    col(0.85, 0.85, 0.82, 4);
    cbox(x + ca * 1.8 - sa * 1.6, top + 0.3, z + sa * 1.8 + ca * 1.6, 1.6, 2.0, 1.6, -ang, 1);
    if (yel) col(0.86, 0.6, 0.06, 4); else col(0.85, 0.85, 0.82, 4);
    beam(x, top + 1.6, z, x, top + 10, z, 0.5, 0.5, 0.25);
    // jib: two bottom chords and a top chord, braced
    const yj = top + 1.7;
    for (const sgn of [-1, 1]) beam(x - sa * 0.6 * sgn, yj, z + ca * 0.6 * sgn, x + ca * J - sa * 0.6 * sgn, yj, z + sa * J + ca * 0.6 * sgn, 0.07, 0.07);
    beam(x, yj + 1.3, z, x + ca * J, yj + 1.3, z + sa * J, 0.07, 0.07);
    for (let t = 0, i = 0; t < J - 2; t += 3, i++) {
      const sgn = i & 1 ? 1 : -1;
      beam(x + ca * t - sa * 0.6 * sgn, yj, z + sa * t + ca * 0.6 * sgn, x + ca * (t + 3), yj + 1.3, z + sa * (t + 3), 0.04, 0.04);
    }
    // counter-jib and its concrete weights
    for (const sgn of [-1, 1]) beam(x - sa * 0.8 * sgn, yj, z + ca * 0.8 * sgn, x - ca * C - sa * 0.8 * sgn, yj, z - sa * C + ca * 0.8 * sgn, 0.09, 0.09);
    col(0.55, 0.54, 0.5, 0);
    cbox(x - ca * (C - 2.5), yj - 2.4, z - sa * (C - 2.5), 2.4, 2.8, 2.4, -ang, 1);
    if (yel) col(0.86, 0.6, 0.06, 4); else col(0.85, 0.85, 0.82, 4);
    // ties
    beam(x, top + 10, z, x + ca * J * 0.66, yj + 1.3, z + sa * J * 0.66, 0.035, 0.035);
    beam(x, top + 10, z, x - ca * C, yj, z - sa * C, 0.035, 0.035);
    // trolley, hook line and block
    const th = J * (0.3 + 0.5 * rnd()), hy = y + hgt * (0.35 + 0.4 * rnd());
    col(0.2, 0.2, 0.2, 4);
    cbox(x + ca * th, yj - 0.5, z + sa * th, 1.2, 0.5, 1.2, -ang, 1);
    beam(x + ca * th, yj - 0.5, z + sa * th, x + ca * th, hy + 1.2, z + sa * th, 0.025, 0.025);
    col(0.85, 0.55, 0.05, 4);
    cbox(x + ca * th, hy, z + sa * th, 0.6, 1.2, 0.6, 0, 1);
    if (this._q.extras) {
      this._use(ch, 'glowN');
      sprite(x, top + 10.4, z, 2.4, 1.0, 0.08, 0.06, 0.0028);
      sprite(x + ca * J, yj + 1.4, z + sa * J, 1.8, 1.0, 0.08, 0.06, 0.0022);
      sprite(x - ca * C, yj + 0.4, z - sa * C, 1.8, 1.0, 0.08, 0.06, 0.0022);
    }
  }

  // ------------------------------------------------------------ scenery: port

  _buildPort(ch, z0, z1) {
    const q = this._q, nominal = -5;
    const dMid = this._groundAt(z0 + 60);
    this._pz = NaN;
    if (Math.abs(dMid - nominal) > 3) return;
    // (world pass 12) what stands beyond the oncoming carriageway, for _corridor's far side:
    // the left yard's stacks (x, top, z, tiers), the shed (its road face, back, ends), the tanks
    this._pz = z0; this._pL.length = 0; this._pS = null; this._pT = false; this._pC = false;
    this._use(ch, 'conc');
    // container yards: stacks in rows parallel to the road. Some slots hold two 20 ft boxes
    // (or a tank container on top): their own generator, so the chunk's stream is as it was
    const rv = lcg(hash32(this.seed, Math.round(z0) * 7 + 911));
    const yard = (side, e, first, rows, cols, maxH, fill) => {
      for (let cI = 0; cI < cols; cI++) {
        const z = z0 + 8 + cI * 12.9;
        if (z + 6.2 > z1) break;
        const d = this._groundAt(z);
        if (Math.abs(d - nominal) > 1.5) continue;
        const cx = this.centerX(z), y = this.height(z) + d;
        for (let r = 0; r < rows; r++) {
          const n = rnd() < fill ? 1 + Math.floor(rnd() * maxH) : 0;
          const x = cx + side * (e + first + r * 2.9);
          for (let k = 0; k < n; k++) {
            const c = CONTAINER_COLS[Math.floor(rnd() * CONTAINER_COLS.length)], sh = 0.75 + rnd() * 0.35;
            const reefer = c === CONTAINER_COLS[4] && rnd() < 0.6, v = rv(), top = k === n - 1 ? 1 : 0, yk = y + k * 2.6;
            if (!reefer && v < 0.3) {
              // two 20 ft boxes, or a box and a tank container on the top tier
              for (const dz of [-3.07, 3.07]) {
                if (top && rv() < 0.22) { this._tankBox(x, yk, z + dz, rv); continue; }
                const c2 = CONTAINER_COLS[Math.floor(rv() * CONTAINER_COLS.length)], s2 = 0.75 + rv() * 0.35;
                col(c2[0] * s2, c2[1] * s2, c2[2] * s2, 4.39);
                box(x, yk, z + dz, 2.44, 2.6, 6.06, 0, 6, 6, 0, 0, top);
              }
              continue;
            }
            const tj = 0.92 + 0.16 * rv();
            if (reefer) col(0.82, 0.82, 0.8, 4.45);
            else col(c[0] * sh * tj, c[1] * sh, c[2] * sh * (2 - tj), 4.35);
            box(x, yk, z, 2.44, 2.6, 12.2, 0, 6, 6, 0, 0, top);
          }
          if (side > 0 && n > 0) this._pL.push(x, y + n * 2.6, z, n);
        }
      }
    };
    const cols = Math.round(9 * (q.density < 0.7 ? 0.67 : 1));
    yard(-1, EDGE, 11, 5, cols, 4, 0.8 * q.density);
    if (q.density > 0.7) yard(-1, EDGE, 42, 6, cols, 4, 0.7);
    yard(1, EDGE_L, 12, 3, cols, 3, 0.6 * q.density);

    // a yard gantry straddling the first block
    const gz = z0 + rr(25, 95);
    if (rnd() < 0.6 && !this._underFlyover(gz, 24)) {
      const z = gz, cx = this.centerX(z), y = this.height(z) + nominal, xa = cx - (EDGE + 8.5), xb = cx - (EDGE + 26.5);
      col(0.82, 0.55, 0.05, 4.2);
      for (const dz of [-6, 6]) { beam(xa, y, z + dz, xa, y + 21, z + dz, 0.45, 0.45); beam(xb, y, z + dz, xb, y + 21, z + dz, 0.45, 0.45); beam(xa, y + 21, z + dz, xb, y + 21, z + dz, 0.5, 0.7); }
      beam(xa, y + 20, z - 6, xa, y + 20, z + 6, 0.4, 0.5); beam(xb, y + 20, z - 6, xb, y + 20, z + 6, 0.4, 0.5);
      col(0.75, 0.75, 0.72, 4.2); cbox((xa + xb) / 2 + rr(-5, 5), y + 21.7, z, 4, 2.6, 5);
      // wheel bogies and diagonal bracing
      col(0.1, 0.1, 0.1, 2);
      for (const dz of [-6, 6]) { cbox(xa, y, z + dz, 1.4, 1.2, 3.2, 0, 1); cbox(xb, y, z + dz, 1.4, 1.2, 3.2, 0, 1); }
      col(0.82, 0.55, 0.05, 4.2);
      beam(xa, y + 4, z - 6, xa, y + 19, z + 6, 0.2, 0.2); beam(xb, y + 4, z + 6, xb, y + 19, z - 6, 0.2, 0.2);
    }
    // ship-to-shore cranes along the quay, far right
    const sz = z0 + rr(22, 98);
    if (rnd() < 0.62 && !this._underFlyover(sz, 70)) {
      const z = sz, cx = this.centerX(z), y = this.height(z) + nominal, L = cx - rr(186, 198);
      const red = rnd() < 0.6, up = rnd() < 0.3;
      if (red) col(0.62, 0.09, 0.05, 4.3); else col(0.07, 0.2, 0.5, 4.3);
      for (const dz of [-13, 13]) {
        beam(L, y, z + dz, L, y + 50, z + dz, 1.0, 1.0); beam(L - 27, y, z + dz, L - 27, y + 50, z + dz, 1.0, 1.0);
        beam(L, y + 50, z + dz, L - 27, y + 50, z + dz, 0.9, 1.3); beam(L, y + 16, z + dz, L - 27, y + 16, z + dz, 0.6, 0.8);
        beam(L, y + 50, z + dz, L - 27, y + 16, z + dz, 0.4, 0.4);
      }
      beam(L, y + 50, z - 13, L, y + 50, z + 13, 0.9, 1.3); beam(L - 27, y + 50, z - 13, L - 27, y + 50, z + 13, 0.9, 1.3);
      beam(L - 13, y + 52, z, L - 13, y + 80, z, 1.1, 1.1, 0.6);
      beam(L + 22, y + 53, z, L - 28, y + 53, z, 1.5, 1.7);
      const bx = up ? L - 28 - 26 : L - 28 - 62, by = up ? y + 53 + 56 : y + 53;
      beam(L - 28, y + 53, z, bx, by, z, 1.4, 1.6);
      beam(L - 13, y + 80, z, bx, by, z, 0.22, 0.22); beam(L - 13, y + 80, z, L + 22, y + 53, z, 0.22, 0.22);
      col(0.78, 0.78, 0.75, 4.3); cbox(L + 6, y + 54.6, z, 13, 6, 8);
      if (q.extras) {
        this._use(ch, 'glowN');
        sprite(L - 13, y + 81.5, z, 3.4, 1.0, 0.1, 0.08, 0.0034);
        for (const u of [L + 10, L - 12, L - 40]) sprite(u, y + 51, z, 4.5, 0.9, 0.95, 1.0, 0.003);
        this._use(ch, 'conc');
      }
    }
    // a warehouse beyond the oncoming carriageway: a portal-frame shed (_shed). The draws from
    // the chunk's stream are the ones the old box took; the rest comes from its own generator
    {
      const len = rr(64, 96), dep = rr(34, 46), hgt = rr(10, 14), z = z0 + 8 + len / 2 + rr(0, 104 - len), set = rr(48, 62);
      const cx = this.centerX(z), y = this.height(z) + nominal, x = cx + EDGE_L + set + dep / 2;
      const blue = rnd() < 0.5;
      this._pS = [EDGE_L + set, EDGE_L + set + dep, z - len / 2, z + len / 2, hgt];
      this._shed(ch, x, y, z, dep, len, hgt, blue, hash32(this.seed, Math.round(z * 4) + 77));
    }
    // tanks, or a pair of stacks, in the distance
    if (q.far >= 1) {
      const pick = rnd();
      if (pick < 0.3) {
        this._pT = true;
        const z = z0 + 60, cx = this.centerX(z), y = this.height(z) + nominal;
        col(0.72, 0.72, 0.7, 4);
        for (let i = 0; i < 3; i++) cyl(cx + EDGE_L + 150 + i * 38, y, z + rr(-28, 28), 15, 15 + rnd() * 5);
      } else if (pick < 0.55) {
        this._pC = true;
        const z = z0 + rr(20, 100), cx = this.centerX(z), y = this.height(z) + nominal, x = cx + (rnd() < 0.5 ? 1 : 1) * rr(330, 520), h = rr(70, 115);
        col(0.5, 0.48, 0.46, 0);
        beam(x, y, z, x, y + h, z, 3.4, 3.4, 0.62); beam(x + 22, y, z + 9, x + 22, y + h * 0.8, z + 9, 3, 3, 0.62);
        this._use(ch, 'glowN');
        sprite(x, y + h + 2, z, 3.6, 1, 0.1, 0.08, 0.0036); sprite(x + 22, y + h * 0.8 + 2, z + 9, 3.6, 1, 0.1, 0.08, 0.0036);
        this._use(ch, 'conc');
      }
    }
    if (this._pw) { const sh = this._bz.ships; for (let i = 0; i < sh.length; i++) if (sh[i].b > z0 && sh[i].a < z1) this._buildShip(ch, sh[i], z0, z1); }
    // floodlight masts
    for (const u of [-(EDGE + 36), EDGE_L + 30, -(EDGE + 118)]) {
      const z = z0 + 60, cx = this.centerX(z), y = this.height(z) + nominal, x = cx + u;
      this._portMast(ch, x, y, z, 30, 'conc');
    }
  }

  // A floodlight mast on the ground at (x, y, z), h tall, in batch key: a base, a tapered pole,
  // a ring platform with floodlights round it, aimed down and out (their lenses lit at night;
  // the pools of light round the yard's own masts are the ground shader's), and its glow.
  _portMast(ch, x, y, z, h, key) {
    this._use(ch, key);
    col3(C_METAL, 2);
    cbox(x, y, z, 1.4, 0.5, 1.4, 0, 1);
    beam(x, y + 0.5, z, x, y + h, z, 0.42, 0.42, 0.45);
    cbox(x, y + h - 0.1, z, 3.4, 0.22, 3.4, 0, 3);
    for (let i = 0; i < 8; i++) {
      const a = i * Math.PI / 4, ox = Math.cos(a) * 1.45, oz = Math.sin(a) * 1.45;
      col3(C_METAL, 2, 0.6); cbox(x + ox, y + h + 0.12, z + oz, 0.7, 0.42, 0.5, -a + Math.PI / 2, 1);
      col(0.95, 0.97, 1.0, 6.2); hrect(x + ox, y + h + 0.11, z + oz, 0.6, -0.2, 0.2, -a + Math.PI / 2, -1);
    }
    this._use(ch, 'glowN');
    sprite(x, y + h, z, 6.5, 0.92, 0.96, 1.0, 0.0036);
  }

  // Portal-frame shed at (x, y, z): dep across the road, len along it, eaves at hgt. A precast
  // plinth, profiled steel cladding (conc kind 2, glow 0.65) on the walls and a ridge roof (or
  // two spans with a valley), rooflights, gutters, verge flashings, a ridge cap; on the road
  // face a run of dock doors (roller doors at dock height, rubber shelters, levellers and
  // buffers, some with a trailer backed in), two drive-in doors with bollards, and often a
  // two-storey office at one end (the facade shader's metal panels and ribbon windows).
  // r: its own generator.
  _shed(ch, x, y, z, dep, len, hgt, blue, hs) {
    const r = lcg(hs), q = this._q, ry = lcg(hs ^ 0x51ed27);      // ry: the truck yard's own
    const WALLS = blue ? [[0.17, 0.27, 0.4], [0.3, 0.38, 0.46], [0.42, 0.5, 0.56]] : [[0.62, 0.62, 0.6], [0.74, 0.74, 0.72], [0.2, 0.3, 0.24], [0.42, 0.2, 0.15], [0.36, 0.37, 0.38]];
    const wc = WALLS[Math.floor(r() * WALLS.length)], dark = r() < 0.5;
    const rc = dark ? [0.25, 0.26, 0.27] : [0.55, 0.56, 0.56], trim = dark || wc[0] > 0.5 ? [0.16, 0.17, 0.18] : [0.82, 0.82, 0.8];
    const twin = dep > 38 && r() < 0.45, spans = twin ? 2 : 1, sw = dep / spans, rise = sw * 0.5 * (0.09 + 0.06 * r());
    const xa = x - dep / 2, xb = x + dep / 2, za = z - len / 2, zb = z + len / 2, ov = 0.45;
    this._use(ch, 'conc');
    // plinth and walls
    col3(C_WALL_LO, 10.2); box(x, y - 0.3, z, dep - 0.06, 1.5, len - 0.06, 0, 6, 6, 0, 0, 0);
    col(wc[0], wc[1], wc[2], 4.65); box(x, y + 1.2, z, dep, hgt - 1.2, len, 0, 6, 6, 0, 0, 0);
    // gables and roof slopes; a soffit under the eaves
    for (let k = 0; k < spans; k++) {
      const s0 = xa + k * sw, s1 = s0 + sw, sm = (s0 + s1) / 2, yt = y + hgt + rise;
      col(wc[0], wc[1], wc[2], 4.65);
      for (const [zz, nz] of [[za, -1], [zb, 1]]) quad(s0, y + hgt, zz, s1, y + hgt, zz, sm, yt, zz, sm, yt, zz, 0, 0, nz, 0, 0, 1, 1);
      const e0 = k === 0 ? s0 - ov : s0, e1 = k === spans - 1 ? s1 + ov : s1, d0 = (k === 0 ? ov : 0) * rise / (sw / 2), d1 = (k === spans - 1 ? ov : 0) * rise / (sw / 2);
      col(rc[0], rc[1], rc[2], 4.65);
      quad(e0, y + hgt - d0, za - 0.3, sm, yt, za - 0.3, sm, yt, zb + 0.3, e0, y + hgt - d0, zb + 0.3, -0.2, 1, 0, 0, 0, 1, 1);
      quad(sm, yt, za - 0.3, e1, y + hgt - d1, za - 0.3, e1, y + hgt - d1, zb + 0.3, sm, yt, zb + 0.3, 0.2, 1, 0, 0, 0, 1, 1);
      // ridge cap, verge flashings
      col(trim[0], trim[1], trim[2], 4.3);
      beam(sm, yt + 0.05, za - 0.32, sm, yt + 0.05, zb + 0.32, 0.22, 0.06);
      for (const zz of [za - 0.32, zb + 0.32]) { beam(e0, y + hgt - d0 + 0.05, zz, sm, yt + 0.05, zz, 0.05, 0.12); beam(sm, yt + 0.05, zz, e1, y + hgt - d1 + 0.05, zz, 0.05, 0.12); }
      // rooflights: pale translucent sheets in bands down each slope
      col(0.72, 0.76, 0.76, 4.3);
      for (let rz = za + 4.5; rz < zb - 4; rz += 7.5) {
        for (const [p0, p1] of [[s0 + sw * 0.12, s0 + sw * 0.38], [s0 + sw * 0.62, s0 + sw * 0.88]]) {
          const h0 = y + hgt + rise * (1 - Math.abs(p0 - sm) / (sw / 2)) + 0.04, h1 = y + hgt + rise * (1 - Math.abs(p1 - sm) / (sw / 2)) + 0.04;
          quad(p0, h0, rz, p1, h1, rz, p1, h1, rz + 1.6, p0, h0, rz + 1.6, 0, 1, 0, 0, 0, 1, 1);
        }
      }
    }
    // gutters along both eaves (and the valley), downpipes
    col(trim[0], trim[1], trim[2], 4.3);
    for (const gx of [xa - ov - 0.1, xb + ov + 0.1]) cbox(gx, y + hgt - ov * rise / (sw / 2) - 0.28, z, 0.26, 0.24, len + 0.6, 0, 3);
    for (let dz = za + 0.4; dz <= zb; dz += Math.max(12, (len - 0.8) / Math.ceil((len - 0.8) / 18))) for (const gx of [xa - 0.12, xb + 0.12]) cbox(gx, y, Math.min(dz, zb - 0.4), 0.14, hgt - 0.3, 0.14, 0, 0);
    // road face: offices at one end, drive-in doors at the other, docks between
    const office = r() < 0.6, oL = office ? 12 + 6 * Math.floor(r() * 2) : 0, oEnd = r() < 0.5 ? -1 : 1;
    const dA = oEnd < 0 ? za + oL + 3 : za + 13, dB = oEnd < 0 ? zb - 13 : zb - oL - 3;
    const DOORS = [[0.62, 0.63, 0.64], [0.78, 0.78, 0.76], [0.2, 0.3, 0.45], [0.5, 0.18, 0.12]], doorC = DOORS[Math.floor(r() * DOORS.length)];
    const nDock = Math.max(0, Math.floor((dB - dA) / 4.6));
    for (let i = 0; i < nDock; i++) {
      const dz = dA + (i + 0.5) * (dB - dA) / nDock;
      col(0.04, 0.04, 0.045, 4.1);                                  // shelter
      wallBoxX(xa, y + 1.15, y + 4.75, dz - 1.95, dz + 1.95, 0.55, 0.32, 0.45);
      col(doorC[0], doorC[1], doorC[2], 4.75);
      quad(xa - 0.04, y + 1.2, dz - 1.5, xa - 0.04, y + 1.2, dz + 1.5, xa - 0.04, y + 4.3, dz + 1.5, xa - 0.04, y + 4.3, dz - 1.5, -1, 0, 0, 0, 0, 1, 1);
      col(0.1, 0.1, 0.11, 4.1); cbox(xa - 0.25, y + 1.05, dz, 0.5, 0.15, 2.2, 0, 1);        // leveller lip
      for (const o of [-1.3, 1.3]) cbox(xa - 0.12, y + 0.55, dz + o, 0.24, 0.5, 0.26, 0, 1); // buffers
      if (r() < 0.32) {
        // a trailer backed up to the door, now and then with its tractor still on
        const tc = r() < 0.6 ? [0.8, 0.8, 0.78] : CONTAINER_COLS[Math.floor(r() * CONTAINER_COLS.length)];
        const gy = this.height(dz) - 5;
        this._use(ch, 'yard');
        this._trailer(xa - 0.55, gy, dz, -1, tc, ry);
        if (ry() < 0.35) this._tractor(xa - 0.55 - 13.6 + 1.7, gy, dz, -1, ry);
        this._use(ch, 'conc');
      }
    }
    // drive-in doors with bollards, a personnel door between
    const gA = oEnd < 0 ? zb - 11.5 : za + 2.5;
    for (let i = 0; i < 2; i++) {
      const dz = gA + 2.4 + i * 5.6;
      col(trim[0], trim[1], trim[2], 4.3); wallBoxX(xa, y, y + 5.3, dz - 2.55, dz + 2.55, 0.12, 0.15, 0.25);
      col(doorC[0], doorC[1], doorC[2], 4.75);
      quad(xa - 0.05, y, dz - 2.4, xa - 0.05, y, dz + 2.4, xa - 0.05, y + 5.0, dz + 2.4, xa - 0.05, y + 5.0, dz - 2.4, -1, 0, 0, 0, 0, 1, 1);
      col(0.85, 0.6, 0.05, 4.2); for (const o of [-2.7, 2.7]) cbox(xa - 0.5, y, dz + o, 0.2, 1.1, 0.2, 0, 1);
    }
    // canopy over the docks
    if (nDock > 2) { col(trim[0], trim[1], trim[2], 4.3); cbox(xa - 1.6, y + 5.5, (dA + dB) / 2, 3.2, 0.25, dB - dA + 1, 0, 3); }
    // two-storey office at one end, standing out toward the road
    if (office) {
      const oz = oEnd < 0 ? za + oL / 2 : zb - oL / 2;
      this._use(ch, 'bldg');
      VB = y;
      const oc = r() < 0.5 ? [0.82, 0.82, 0.8] : [0.32, 0.36, 0.4];
      col(oc[0], oc[1], oc[2], 1); bx(3, r(), 7.4, 0);
      footprint(xa - 3.5, oz, 7, oL, 0, 0, 0); prism(y, y + 7.4, 0, 1);
      col(trim[0], trim[1], trim[2], 1); bx(12, 0.5, 0, 0);
      footprint(xa - 3.5, oz, 7.3, oL + 0.3, 0, 0, 0); prism(y + 7.4, y + 8.0, 7.4, 3);
      this._use(ch, 'conc');
    }
    // roof vents along the ridges
    col(0.6, 0.62, 0.62, 2);
    for (let k = 0; k < spans; k++) for (let dz = za + 6; dz < zb - 4; dz += 9) cyl(xa + (k + 0.5) * sw, y + hgt + rise - 0.2, dz, 0.5, 1.2);
    this._truckYard(ch, xa, za, zb, dA, dB, nDock, gA, oEnd, office ? oL : 0, ry);
    this._use(ch, 'conc');
    if (q.extras) {
      this._use(ch, 'glowN');
      for (let dz = za + 6; dz < zb; dz += 22) sprite(xa - 0.8, y + hgt - 1, dz, 2.6, 1, 0.82, 0.55, 0.0024);
      decal(xa - 9, y + 0.2, z, 13, len / 2 + 6, 0.2, 0.15, 0.08);
      this._use(ch, 'conc');
    }
  }

  // A 20 ft tank container in its frame at (x, y, z): the tank lying along the road.
  _tankBox(x, y, z, rv) {
    const TC = [[0.82, 0.82, 0.8], [0.6, 0.62, 0.64], [0.18, 0.3, 0.55], [0.85, 0.45, 0.08], [0.2, 0.42, 0.26]];
    const fc = rv() < 0.5 ? [0.12, 0.12, 0.13] : TC[Math.floor(rv() * TC.length)], tc = TC[Math.floor(rv() * TC.length)];
    col(fc[0], fc[1], fc[2], 4.3);
    for (const dx of [-1.12, 1.12]) for (const dz of [-2.93, 2.93]) cbox(x + dx, y, z + dz, 0.2, 2.6, 0.2, 0, 0);
    for (const dy of [0.05, 2.45]) for (const dx of [-1.12, 1.12]) cbox(x + dx, y + dy, z, 0.16, 0.12, 6.0, 0, 3);
    for (const dz of [-2.93, 2.93]) { cbox(x, y + 0.05, z + dz, 2.4, 0.16, 0.16, 0, 3); cbox(x, y + 2.42, z + dz, 2.4, 0.16, 0.16, 0, 3); }
    col(tc[0], tc[1], tc[2], 4.3);
    tcyl(x, y + 1.3, z - 2.55, z + 2.55, 1.08); tcap(x, y + 1.3, z - 2.55, 1.08, -1); tcap(x, y + 1.3, z + 2.55, 1.08, 1);
    col(0.3, 0.3, 0.32, 4.1); cbox(x, y + 2.38, z, 0.6, 0.12, 1.2, 0, 1);
  }

  // The truck yard in front of a shed (xa its road face, za..zb its length, docks between dA and
  // dB, drive-in doors from gA): a slab apron with a painted bay for every dock (the ground
  // shader's apron branch: uv = bay, metres from the wall), hatched keep-clear boxes at the
  // drive-in doors; in the chunk's wider free end a row of parked trailers on their own bays,
  // tractors without trailers, and a gatehouse with a lift barrier on the way in; pallets,
  // jersey barriers and bins along the wall. Everything from the yard's own generator ry.
  _truckYard(ch, xa, za, zb, dA, dB, nDock, gA, oEnd, oL, ry) {
    const c0 = Math.floor((za - 1) / CHUNK) * CHUNK, c1 = c0 + CHUNK, gy = (zz) => this.height(zz) - 5;
    this._use(ch, 'yard');
    const slab = (z0, z1, x0, x1, glow, u0, uk, c) => {
      // strips 6 m long that follow the ground; u = u0 + (z - z0) * uk
      for (let zz = z0; zz < z1 - 0.01; zz += 6) {
        const zn = Math.min(zz + 6, z1), y0 = gy(zz) + 0.05, y1 = gy(zn) + 0.05;
        col(c[0], c[1], c[2], 8 + glow);
        quad(x1, y0, zz, x1, y1, zn, x0, y1, zn, x0, y0, zz, 0, 1, 0, u0 + (zz - z0) * uk, xa - x1, u0 + (zn - z0) * uk, xa - x0);
      }
    };
    const SL = [0.37, 0.36, 0.34];
    if (nDock > 0) {
      const pitch = (dB - dA) / nDock;
      slab(dA - 1.5, dB + 1.5, xa - 19, xa, 0.7 + pitch / 100, -1.5 / pitch, 1 / pitch, SL);
    }
    for (let i = 0; i < 2; i++) { const dz = gA + 2.4 + i * 5.6; slab(dz - 2.6, dz + 2.6, xa - 9, xa, 0.92, 0, 1 / 5.2, SL); }
    // the wider free end of the chunk: parked trailers on their bays, a gatehouse further out
    const fA = za - c0, fB = c1 - zb, endB = fB >= fA, free = Math.max(fA, fB);
    const zs = endB ? zb + 3 : za - 3, dir = endB ? 1 : -1;
    const n = Math.min(6, Math.floor((free - 5) / 3.9));
    if (n > 0) {
      const z0 = dir > 0 ? zs : zs - n * 3.9, z1 = z0 + n * 3.9;
      slab(z0, z1, xa - 16, xa - 0.5, 0.739, 0, 1 / 3.9, SL);
      for (let i = 0; i < n; i++) {
        const tz = z0 + (i + 0.5) * 3.9, k = ry();
        if (k < 0.62) this._trailer(xa - 1.2, gy(tz), tz, -1, ry() < 0.55 ? [0.8, 0.8, 0.78] : CONTAINER_COLS[Math.floor(ry() * CONTAINER_COLS.length)], ry);
        else if (k < 0.8) this._tractor(xa - 8, gy(tz), tz, -1, ry);
      }
      // jersey barriers closing the row off from the aisle
      col3(C_BAR_HI, 0);
      for (let zz = z0; zz < z1 - 1; zz += 4) cbox(xa - 17.2, gy(zz + 2), zz + 2, 0.6, 0.82, 3.8, 0, 1);
    }
    if (free > 12) {
      // gatehouse: a lit cabin under a canopy, a lift barrier across the lane in
      const gz = zs + dir * Math.min(free - 7, Math.max(n, 0) * 3.9 + 2.5), gx = Math.max(xa - 30, this.centerX(gz) + EDGE_L + 23), yy = gy(gz);
      if (Math.abs(gz - zs) < free - 4) {
        this._use(ch, 'bldg');
        VB = yy;
        col(0.78, 0.78, 0.76, 1); bx(3, ry(), 3.0, 0);
        footprint(gx, gz, 3.4, 4.6, 0, 0, 0); prism(yy, yy + 3.0, 0, 1);
        this._use(ch, 'yard');
        col(0.2, 0.21, 0.22, 4.0);
        cbox(gx - 3.0, yy + 3.9, gz, 9.0, 0.3, 7.0, 0, 3);
        for (const ox of [-6.8, 0.8]) for (const oz of [-3.2, 3.2]) cbox(gx + ox, yy, gz + oz, 0.22, 3.9, 0.22, 0, 0);
        col(0.85, 0.6, 0.05, 4.2); cbox(gx - 2.2, yy, gz - dir * 2.0, 0.5, 1.1, 0.5, 0, 1);
        // barrier arm: red and white
        for (let i = 0; i < 6; i++) { if (i % 2) col(0.82, 0.82, 0.8, 4.2); else col(0.7, 0.06, 0.04, 4.2); cbox(gx - 2.5 - i * 0.9, yy + 1.0, gz - dir * 2.0, 0.9, 0.1, 0.1, 0, 1); }
        if (this._q.extras) { this._use(ch, 'glowN'); sprite(gx - 3, yy + 3.7, gz, 2.4, 1.0, 0.95, 0.85, 0.0024); this._use(ch, 'yard'); }
      }
    }
    // staff cars in front of the office, nose in, on their own painted bays
    if (oL > 0) {
      const oz0 = oEnd < 0 ? za + 0.6 : zb - oL + 0.6, nC = Math.floor((oL - 1.2) / 2.7);
      this._use(ch, 'yard');
      slab(oz0, oz0 + nC * 2.7, xa - 13.2, xa - 7.4, 0.727, 0, 1 / 2.7, SL);
      this._use(ch, 'bldg');
      for (let i = 0; i < nC; i++) {
        if (ry() < 0.3) continue;
        const cz = oz0 + (i + 0.5) * 2.7, cr = ry();
        this._parkedCar(xa - 10.0, gy(cz) + 0.06, cz, 0, CAR_COLS[Math.floor(ry() * CAR_COLS.length)], cr);
      }
      this._use(ch, 'yard');
    }
    // pallets stacked along the gable at the free end, a pair of bins; plastic barriers by the docks' end
    const pz = zs - dir * 1.9;
    for (let i = 0; i < 4; i++) {
      const xx = xa + 1.6 + i * 1.5, h = 0.15 * (3 + Math.floor(ry() * 8));
      col(0.34, 0.25, 0.15, 4.2); cbox(xx, gy(pz), pz + (ry() - 0.5) * 0.3, 1.2, h, 1.0, (ry() - 0.5) * 0.2, 1);
    }
    col(0.08, 0.26, 0.14, 4.1); cbox(xa + 8.4, gy(pz), pz, 1.8, 1.3, 1.1, 0, 1); cbox(xa + 10.5, gy(pz), pz, 1.8, 1.3, 1.1, 0, 1);
    if (nDock > 0) {
      const ez = oEnd < 0 ? dB + 1.2 : dA - 1.2;
      for (let i = 0; i < 4; i++) { if (i % 2) col(0.85, 0.85, 0.82, 4.2); else col(0.75, 0.1, 0.05, 4.2); cbox(xa - 3 - i * 1.9, gy(ez), ez, 1.8, 0.95, 0.45, 0, 1); }
    }
  }

  // Semi-trailer (box van) along x: its rear at xr, its front toward dir (-1: toward -x),
  // standing on the ground at y, centred on z. Tri-axle bogie at the rear with real wheels,
  // landing legs near the front, an underrun bar, mudflaps, tail lights.
  _trailer(xr, y, z, dir, tc, ry) {
    const L = 13.6, xm = xr + dir * L / 2, d = dir;
    col(tc[0], tc[1], tc[2], 4.3); box(xm, y + 1.28, z, L, 2.72, 2.55, 0, 6, 6, 0, 0, 1);
    col(tc[0] * 0.7, tc[1] * 0.7, tc[2] * 0.7, 4.3); box(xm, y + 1.18, z, L, 0.1, 2.5, 0, 6, 6, 0, 0, 2);
    col(0.05, 0.05, 0.055, 4.1);
    const a0 = xr + d * 1.35;
    box(a0 + d * 1.31, y + 0.62, z, 4.0, 0.36, 1.5, 0, 6, 6, 0, 0, 1);              // bogie frame
    cbox(xr + d * 0.12, y + 0.42, z, 0.12, 0.14, 2.35, 0, 1);                         // underrun bar
    for (const o of [-1, 1]) cbox(a0 + d * 3.3, y + 0.25, z + o * 1.05, 0.03, 0.6, 0.42, 0, 0);   // mudflaps
    for (const o of [-1, 1]) {                                                         // landing legs
      cbox(xr + d * (L - 2.6), y + 0.3, z + o * 0.85, 0.13, 0.85, 0.13, 0, 0);
      cbox(xr + d * (L - 2.6), y, z + o * 0.85, 0.32, 0.06, 0.32, 0, 1);
    }
    for (let k = 0; k < 3; k++) this._wheelPair(a0 + d * k * 1.31, y, z, 0.535, 0.88, 1.28);
    col(0.5, 0.05, 0.03, 4.2); for (const o of [-1, 1]) cbox(xr - d * 0.02, y + 0.8, z + o * 1.0, 0.04, 0.12, 0.3, 0, 0);   // tail lights
  }

  // Two wheels on an axle across z at x: tyre radius r, from zi to zo either side of z
  // (eight-sided tyres, a grey hub disc on the outer face).
  _wheelPair(x, y, z, r, zi, zo) {
    for (const s of [-1, 1]) {
      const a = z + s * zi, b = z + s * zo;
      col(0.035, 0.035, 0.04, 4.0);
      rcyl(x, y + r, a, b, r);
      col(0.5, 0.51, 0.52, 2);
      rdisc(x, y + r, b + s * 0.005, r * 0.55, s);
    }
  }

  // Cab-over tractor unit along x, 5.75 m: its rear at xr, its nose toward dir; front axle
  // single wheels, twin rear wheels under the fifth wheel. Cab in one of five fleet colours.
  _tractor(xr, y, z, dir, ry) {
    const d = dir, CABS = [[0.82, 0.82, 0.8], [0.6, 0.07, 0.05], [0.08, 0.2, 0.48], [0.14, 0.15, 0.16], [0.85, 0.42, 0.06]];
    const cc = CABS[Math.floor(ry() * CABS.length)], xFront = xr + d * 5.55;
    col(0.05, 0.05, 0.055, 4.1);
    box(xr + d * 2.7, y + 0.72, z, 5.2, 0.3, 1.0, 0, 6, 6, 0, 0, 1);                   // chassis
    cbox(xr + d * 1.2, y + 1.02, z, 1.4, 0.18, 1.6, 0, 1);                             // fifth wheel
    col(0.55, 0.56, 0.58, 2); for (const o of [-1, 1]) cbox(xr + d * 2.6, y + 0.55, z + o * 0.95, 1.1, 0.6, 0.5, 0, 1);   // fuel tanks
    // cab: body, roof fairing, windscreen, grille, bumper
    const cb = xr + d * 3.3, cl = 2.25, cm = cb + d * cl / 2;
    col(cc[0], cc[1], cc[2], 4.3); box(cm, y + 1.15, z, cl, 2.6, 2.5, 0, 6, 6, 0, 0, 1);
    box(cm - d * 0.15, y + 3.75, z, cl - 0.5, 0.5, 2.3, 0, 6, 6, 0, 0, 1);
    const xf = cb + d * cl + d * 0.01;
    col(0.02, 0.025, 0.03, 4.0); quad(xf, y + 2.45, z - 1.15, xf, y + 2.45, z + 1.15, xf, y + 3.55, z + 1.15, xf, y + 3.55, z - 1.15, d, 0, 0, 0, 0, 1, 1);
    col(0.06, 0.06, 0.065, 4.1); quad(xf, y + 1.35, z - 0.9, xf, y + 1.35, z + 0.9, xf, y + 2.2, z + 0.9, xf, y + 2.2, z - 0.9, d, 0, 0, 0, 0, 1, 1);
    col(0.12, 0.12, 0.13, 4.1); cbox(xf + d * 0.08, y + 0.6, z, 0.3, 0.5, 2.45, 0, 1);
    col(0.9, 0.88, 0.8, 6.0); for (const o of [-1, 1]) cbox(xf + d * 0.24, y + 0.75, z + o * 0.95, 0.04, 0.16, 0.34, 0, 0);
    this._wheelPair(xFront - d * 1.4, y, z, 0.5, 0.8, 1.22);
    this._wheelPair(xr + d * 1.2, y, z, 0.5, 0.55, 1.25);
  }

  // True when chunk k is all port at yard level, so its right side ends at a quay.
  _portWater(k) {
    const z0 = k * CHUNK, zn = this._zoneAtZ(z0 + 1);
    if (zn.id !== 'port' || z0 < zn.start || z0 + CHUNK > zn.end) return false;
    for (let i = 0; i <= 4; i++) if (Math.abs(this._groundAt(z0 + i * 30) + 5) > 0.05) return false;
    return true;
  }

  _buildHarbour(ch, k, z0, z1) {
    const wy = -2.6;                                         // water below the quay top
    this._use(ch, 'water');
    col(1, 1, 1, 1);
    for (let j = 0; j < RINGS - 1; j += 2) {
      const j2 = Math.min(RINGS - 1, j + 2), ya = RY[j] + RD[j] + wy, yb = RY[j2] + RD[j2] + wy;
      quad(RX[j] - FAR, ya, RZ[j], RX[j] - QUAY, ya, RZ[j], RX[j2] - QUAY, yb, RZ[j2], RX[j2] - FAR, yb, RZ[j2], 0, 1, 0, (QUAY - FAR) / 60, (RZ[j] - z0) / 60, 0, (RZ[j2] - z0) / 60);
    }
    this._use(ch, 'conc');
    col(0.42, 0.41, 0.39, 0);
    for (let j = 0; j < RINGS - 1; j++) {
      const ga = RY[j] + RD[j], gb = RY[j + 1] + RD[j + 1];
      quad(RX[j] - QUAY, ga, RZ[j], RX[j + 1] - QUAY, gb, RZ[j + 1], RX[j + 1] - QUAY, gb + wy - 1, RZ[j + 1], RX[j] - QUAY, ga + wy - 1, RZ[j], -1, 0, 0, 0, 0, 1, 1);
    }
    // a pit wall where the next chunk keeps its ground
    for (const [jj, nk, sz] of [[0, k - 1, 1], [RINGS - 1, k + 1, -1]]) {
      if (this._portWater(nk)) continue;
      const g = RY[jj] + RD[jj];
      quad(RX[jj] - QUAY, g, RZ[jj], RX[jj] - FAR, g, RZ[jj], RX[jj] - FAR, g + wy - 1, RZ[jj], RX[jj] - QUAY, g + wy - 1, RZ[jj], 0, 0, sz, 0, 0, 1, 1);
    }
    // the quay edge: a yellow kerb, black fenders, bollards
    for (let j = 0; j < RINGS - 1; j++) {
      const ga = RY[j] + RD[j], gb = RY[j + 1] + RD[j + 1];
      col(0.62, 0.48, 0.08, 4);
      quad(RX[j] - QUAY + 0.5, ga + 0.25, RZ[j], RX[j + 1] - QUAY + 0.5, gb + 0.25, RZ[j + 1], RX[j + 1] - QUAY, gb + 0.25, RZ[j + 1], RX[j] - QUAY, ga + 0.25, RZ[j], 0, 1, 0, 0, 0, 1, 1);
      quad(RX[j] - QUAY, ga + 0.25, RZ[j], RX[j + 1] - QUAY, gb + 0.25, RZ[j + 1], RX[j + 1] - QUAY, gb, RZ[j + 1], RX[j] - QUAY, ga, RZ[j], -1, 0, 0, 0, 0, 1, 1);
      if (j % 3 === 1) {
        col(0.04, 0.04, 0.045, 2);
        cbox(RX[j] - QUAY - 0.35, ga + wy + 0.2, RZ[j], 0.7, -wy - 0.6, 1.6, 0, 1);
        col(0.12, 0.12, 0.13, 2);
        cyl(RX[j] - QUAY + 1.1, ga, RZ[j] + 3, 0.28, 0.7);
      }
    }
  }

  // A moored ship, clipped to this chunk: hull along the quay (following the road's curve),
  // cargo in bays, the bridge and accommodation at the stern, a funnel, lights.
  _buildShip(ch, s, z0, z1) {
    const q = this._q, wy = -2.6, lat0 = QUAY + 3, hb = s.beam / 2, latC = lat0 + hb;
    const HULL = [[0.06, 0.07, 0.09], [0.32, 0.06, 0.05], [0.07, 0.18, 0.12], [0.1, 0.12, 0.2]][s.col];
    const bowZ = s.stern ? s.a : s.b, sternZ = s.stern ? s.b : s.a, dir = s.stern ? -1 : 1;     // dir: stern toward bow
    const halfW = (z) => hb * Math.min(1, Math.sqrt(Math.max(0, Math.abs(bowZ - z)) / 34));
    this._use(ch, 'conc');
    for (let j = 0; j < RINGS - 1; j++) {
      const za = RZ[j], zb = RZ[j + 1];
      if (za < s.a || zb > s.b) continue;
      const wa = RY[j] + RD[j] + wy, wb = RY[j + 1] + RD[j + 1] + wy, da = wa + s.h, db = wb + s.h;
      const ha = halfW(za), hbb = halfW(zb);
      const na = RX[j] - (latC - ha), nb = RX[j + 1] - (latC - hbb), fa = RX[j] - (latC + ha), fb = RX[j + 1] - (latC + hbb);
      col(0.38, 0.08, 0.05, 4);
      quad(na, wa, za, nb, wb, zb, nb, wb + 1.8, zb, na, wa + 1.8, za, 1, 0, 0, 0, 0, 1, 1);
      col(HULL[0], HULL[1], HULL[2], 4);
      quad(na, wa + 1.8, za, nb, wb + 1.8, zb, nb, db, zb, na, da, za, 1, 0, 0, 0, 0, 1, 1);
      quad(fa, wa, za, fb, wb, zb, fb, db, zb, fa, da, za, -1, 0, 0, 0, 0, 1, 1);
      col(0.62, 0.6, 0.56, 4);
      quad(na, da + 1.1, za, nb, db + 1.1, zb, nb, db, zb, na, da, za, 1, 0, 0, 0, 0, 1, 1);     // bulwark, pale
      col(0.2, 0.2, 0.2, 2);
      quad(na, da, za, nb, db, zb, fb, db, zb, fa, da, za, 0, 1, 0, 0, 0, 1, 1);
      if (za === sternZ || zb === sternZ) {
        const zz = za === sternZ ? za : zb, jj = za === sternZ ? j : j + 1, w0 = RY[jj] + RD[jj] + wy;
        col(HULL[0], HULL[1], HULL[2], 4);
        quad(RX[jj] - (latC - hb), w0, zz, RX[jj] - (latC + hb), w0, zz, RX[jj] - (latC + hb), w0 + s.h, zz, RX[jj] - (latC - hb), w0 + s.h, zz, 0, 0, -dir, 0, 0, 1, 1);
      }
    }
    // cargo: bays of containers between the bow and the bridge
    const supZ = sternZ + dir * 16;
    for (let bz = bowZ - dir * 30; dir > 0 ? bz > supZ + 14 : bz < supZ - 14; bz -= dir * 13) {
      if (bz < z0 || bz >= z1) continue;
      const cxz = this.centerX(bz), dk = this.height(bz) + this._groundAt(bz) + wy + s.h, w = s.beam - 3;
      for (let r = 0; r < 3; r++) {
        const tiers = 2 + Math.floor(rnd() * 5);
        col(0.14, 0.14, 0.14, 4.55);
        cbox(cxz - (latC - w / 2 + (r + 0.5) * w / 3), dk, bz, w / 3 - 0.3, tiers * 2.6, 12.2, 0, 1);
      }
    }
    // the bridge and accommodation, the funnel, a mast
    if (supZ >= z0 && supZ < z1) {
      const cxz = this.centerX(supZ), dk = this.height(supZ) + this._groundAt(supZ) + wy + s.h, x = cxz - latC;
      this._use(ch, 'bldg');
      VB = dk;
      col(0.86, 0.86, 0.84, 1); bx(3, s.seed, 22, 0);
      footprint(x, supZ, s.beam * 0.72, 14, 0, 0, 0); prism(dk, dk + 21.6, 0, 1);
      bx(3, s.seed, 25, 0); col(0.9, 0.9, 0.88, 1);
      footprint(x, supZ - dir * 3, s.beam + 3, 6, 0, 0, 0); prism(dk + 21.6, dk + 25.2, 21.6, 3);
      const fc = [[0.6, 0.1, 0.06], [0.08, 0.2, 0.45], [0.75, 0.55, 0.1], [0.2, 0.22, 0.24]][Math.floor(s.seed * 4)];
      col(fc[0], fc[1], fc[2], 1); bx(12, s.seed, 0, 0);
      footprint(x, supZ - dir * 12, 7, 8, 0, 0, 0); prism(dk, dk + 30, 0, 1);
      col(0.08, 0.08, 0.08, 1);
      footprint(x, supZ - dir * 12, 7.2, 8.2, 0, 0, 0); prism(dk + 28, dk + 30.2, 0, 1);
      col(0.75, 0.75, 0.74, 1);
      beam(x, dk + 25.2, supZ, x, dk + 36, supZ, 0.25, 0.25, 0.5);
      if (q.extras) {
        this._use(ch, 'glowN');
        sprite(x, dk + 36.4, supZ, 1.6, 1.3, 1.25, 1.1, 0.0016);
        sprite(x - hb - 1.2, dk + 23, supZ - dir * 3, 1.2, 0.2, 1.0, 0.3, 0.0012);
        sprite(x + hb + 1.2, dk + 23, supZ - dir * 3, 1.2, 1.0, 0.1, 0.08, 0.0012);
      }
    }
    // deck lights along the near side at night
    if (q.extras) {
      this._use(ch, 'glowN');
      for (let z = Math.ceil(Math.max(z0, s.a) / 24) * 24; z < Math.min(z1, s.b); z += 24) {
        const y = this.height(z) + this._groundAt(z) + wy + s.h + 6;
        sprite(this.centerX(z) - lat0 - 1, y, z, 2.2, 1.2, 1.05, 0.8, 0.002);
      }
    }
    this._use(ch, 'conc');
  }

  // ------------------------------------------------------------ scenery: bridge

  _buildBridge(ch, zone, z0, z1) {
    const q = this._q;
    this._use(ch, 'conc');
    // towers
    for (let i = 0; i < zone.pylons.length; i++) {
      const p = zone.pylons[i];
      if (p.z < z0 || p.z >= z1) continue;
      const cx = this.centerX(p.z) + DECK_C, y = this.height(p.z), base = zone.waterY - 3 - y;
      const m = 23.4 / 118, legU = (v) => 27.4 - m * v;
      col3(C_PYLON, 0.42);                                   // floodlit at night
      for (let s = -1; s <= 1; s += 2) {
        // (world pass 11) the legs in two lengths, their glow (the floodlights' light at night)
        // graded along them: brightest just over the deck where the lamps stand, falling off
        // up the leg, a little more again under the crown's lights
        const f = (40 - base) / (118 - base), k = 1 - 0.38 * f, xa = cx + s * legU(base), xm = cx + s * legU(40), xt = cx + s * legU(118);
        const g = (a, b) => { colc(0, C_PYLON[0], C_PYLON[1], C_PYLON[2], a); colc(1, C_PYLON[0], C_PYLON[1], C_PYLON[2], a); colc(2, C_PYLON[0], C_PYLON[1], C_PYLON[2], b); colc(3, C_PYLON[0], C_PYLON[1], C_PYLON[2], b); };
        g(0.5, 0.95); beam(xa, y + base, p.z, xm, y + 40, p.z, 3.4, 2.5, k);
        g(0.95, 0.3); beam(xm, y + 40, p.z, xt, y + 118, p.z, 3.4 * k, 2.5 * k, 0.62 / k);
        col3(C_PYLON, 0.42);
        cbox(cx + s * legU(base), y + base - 2, p.z, 13, 6, 16);
      }
      cbox(cx, y + 38, p.z, 2 * legU(40) + 2, 4, 5.4, 0, 3);
      cbox(cx, y - 8.5, p.z, 2 * legU(-6) + 2, 4.5, 6.2, 0, 3);
      cbox(cx, y + 114, p.z, 12.5, 13, 5.6, 0, 1);
      if (q.extras) {
        this._use(ch, 'glowN');
        sprite(cx, y + 129, p.z, 4, 1, 0.1, 0.08, 0.004);
        for (let s = -1; s <= 1; s += 2) sprite(cx + s * legU(60), y + 60, p.z - 2.8, 3, 1, 0.1, 0.08, 0.003);
        // (world pass 11) the floodlights on the crossbeam under the deck and on the deck's
        // edge at each leg, aimed up the legs: their lenses glow
        for (let s = -1; s <= 1; s += 2) for (const dz of [-3.4, 3.4]) {
          sprite(cx + s * (legU(2) - 2.2), y + 1.4, p.z + dz, 1.1, 1.3, 1.15, 0.95, 0.0016);
          sprite(cx + s * (legU(40) - 1.0), y + 40.8, p.z + dz * 0.8, 0.8, 1.3, 1.15, 0.95, 0.0013);
        }
        this._use(ch, 'conc');
      }
    }
    // stay cables, one per 20 m of deck on each edge, anchored in this chunk
    col3(C_CABLE, 2.2);
    const step = q.cableStep;
    for (let z = Math.ceil(z0 / step) * step; z < z1; z += step) {
      for (let i = 0; i < zone.pylons.length; i++) {
        const p = zone.pylons[i], dist = Math.abs(z - p.z);
        if (dist === 0 || dist > p.reach) continue;
        const v = 60 + 50 * (dist / p.reach), off = 27.4 - (23.4 / 118) * v;
        const pcx = this.centerX(p.z) + DECK_C, py = this.height(p.z) + v, cx = this.centerX(z), y = this.height(z) + 0.5;
        const pz = p.z + (z > p.z ? 1.6 : -1.6);
        beam(cx - (EDGE + 1.0), y, z, pcx - off, py, pz, 0.19, 0.19);
        beam(cx + EDGE_L + 1.0, y, z, pcx + off, py, pz, 0.19, 0.19);
        // anchor housings where the cables meet the deck
        col3(C_BAR_HI, 0.25);
        cbox(cx - (EDGE + 1.0), y - 0.6, z, 0.9, 1.1, 1.4, 0, 1); cbox(cx + EDGE_L + 1.0, y - 0.6, z, 0.9, 1.1, 1.4, 0, 1);
        col3(C_CABLE, 2.2);
      }
    }
    // steel railings on the outer barriers over the water
    col3(C_METAL, 2.25);
    for (const u of [-(W + 0.36), R2_OUT + 0.3]) {
      for (let j = 0; j < RINGS - 1; j++) {
        if (RO[j] > 0.5 && RO[j + 1] > 0.5) continue;
        const x0 = RX[j] + u, y0 = RY[j] + 1.0, za = RZ[j], x1 = RX[j + 1] + u, y1 = RY[j + 1] + 1.0, zb = RZ[j + 1];
        beam(x0, y0 + 0.78, za, x1, y1 + 0.78, zb, 0.06, 0.05);
        beam(x0, y0 + 0.42, za, x1, y1 + 0.42, zb, 0.035, 0.035);
        for (const t of [0, 0.5]) beam(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, za + (zb - za) * t, x0 + (x1 - x0) * t, y0 + (y1 - y0) * t + 0.8, za + (zb - za) * t, 0.04, 0.04);
      }
    }
    // anchor ledge along both deck edges
    col3(C_BAR_LO, 0.2);
    for (let j = 0; j < RINGS - 1; j += 2) {
      if (RO[j] > 0.5) continue;
      for (const u of [-(EDGE + 0.8), EDGE_L + 0.8]) {
        beam(RX[j] + u, RY[j] - 0.5, RZ[j], RX[j + 2] + u, RY[j + 2] - 0.5, RZ[j + 2], 0.8, 0.5);
      }
    }
  }

  // ------------------------------------------------------------ knock-over props

  _initProps() {
    const cone = new THREE.CylinderGeometry(0.035, 0.15, 0.68, 8, 4, false);
    cone.translate(0, 0.38, 0);
    const base = new THREE.BoxGeometry(0.4, 0.045, 0.4);
    base.translate(0, 0.022, 0);
    const paint = (g, fn) => {
      const p = g.attributes.position, c = new Float32Array(p.count * 3);
      for (let i = 0; i < p.count; i++) { const k = fn(p.getY(i)); c[i * 3] = k[0]; c[i * 3 + 1] = k[1]; c[i * 3 + 2] = k[2]; }
      g.setAttribute('color', new THREE.BufferAttribute(c, 3));
      return g;
    };
    const orange = lin(0xf2601c), white = lin(0xf2f0e8), black = lin(0x1b1b1d);
    const coneGeo = this._mergeGeo([
      paint(cone, (y) => ((y > 0.3 && y < 0.5) ? white : orange)),
      paint(base, () => black),
    ]);
    const drum = new THREE.CylinderGeometry(0.27, 0.3, 1.0, 10, 5, false);
    drum.translate(0, 0.54, 0);
    const foot = new THREE.CylinderGeometry(0.36, 0.38, 0.08, 10, 1, false);
    foot.translate(0, 0.04, 0);
    const barrelGeo = this._mergeGeo([
      paint(drum, (y) => ((y > 0.35 && y < 0.5) || (y > 0.7 && y < 0.85) ? white : orange)),
      paint(foot, () => black),
    ]);
    this._cones = new THREE.InstancedMesh(coneGeo, this._mat.prop, PROP_CONES);
    this._barrels = new THREE.InstancedMesh(barrelGeo, this._mat.prop, PROP_BARRELS);
    for (const m of [this._cones, this._barrels]) {
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      m.frustumCulled = false; m.castShadow = true; m.matrixAutoUpdate = false;
      _m4.makeScale(0, 0, 0);
      for (let i = 0; i < m.count; i++) m.setMatrixAt(i, _m4);
      m.count = 0;
      this.scene.add(m);
    }
    const n = PROP_N;
    this._p = {
      state: new Uint8Array(n),                 // 0 free, 1 standing, 2 flying, 3 gone
      x: new Float64Array(n), y: new Float64Array(n), z: new Float64Array(n),
      vx: new Float32Array(n), vy: new Float32Array(n), vz: new Float32Array(n),
      q: new Float32Array(n * 4), ax: new Float32Array(n * 3), spin: new Float32Array(n), life: new Float32Array(n),
    };
    this._flying = 0;
    this._rs = 0x2545F491;
  }
  _mergeGeo(list) {
    // tiny non-indexed merge (position, normal, colour), enough for the props
    let n = 0;
    const parts = list.map((g) => { const ng = g.index ? g.toNonIndexed() : g; n += ng.attributes.position.count; return ng; });
    const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3), colr = new Float32Array(n * 3);
    let o = 0;
    for (const g of parts) {
      pos.set(g.attributes.position.array, o); nor.set(g.attributes.normal.array, o); colr.set(g.attributes.color.array, o);
      o += g.attributes.position.count * 3;
    }
    const out = new THREE.BufferGeometry();
    out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    out.setAttribute('color', new THREE.BufferAttribute(colr, 3));
    for (const g of list) g.dispose();
    return out;
  }
  _rand() { let s = this._rs; s ^= s << 13; s ^= s >>> 17; s ^= s << 5; this._rs = s; return (s >>> 0) / 4294967296; }

  _spawnProp(ch, type, lat, z) {
    if (ch.nProps >= ch.props.length) return;
    const p = this._p, a = type === 0 ? 0 : PROP_CONES, b = type === 0 ? PROP_CONES : PROP_N;
    let i = a;
    while (i < b && p.state[i] !== 0) i++;
    if (i === b) return;
    p.state[i] = 1;
    p.x[i] = this.centerX(z) + lat; p.y[i] = this.height(z); p.z[i] = z;
    p.q[i * 4] = 0; p.q[i * 4 + 1] = 0; p.q[i * 4 + 2] = 0; p.q[i * 4 + 3] = 1;
    p.life[i] = 0;
    ch.props[ch.nProps++] = i;
    this._writeProp(i, 1);
  }
  _freeProp(i) {
    const p = this._p;
    if (p.state[i] === 2) this._flying--;
    p.state[i] = 0;
    this._writeProp(i, 0);
  }
  _writeProp(i, scale) {
    const p = this._p, cone = i < PROP_CONES, mesh = cone ? this._cones : this._barrels, k = cone ? i : i - PROP_CONES;
    _v.set(p.x[i], p.y[i], p.z[i] - this._originZ);
    _q.set(p.q[i * 4], p.q[i * 4 + 1], p.q[i * 4 + 2], p.q[i * 4 + 3]);
    _s.set(scale, scale, scale);
    _m4.compose(_v, _q, _s);
    mesh.setMatrixAt(k, _m4);
    if (k >= mesh.count) mesh.count = k + 1;
    mesh.instanceMatrix.needsUpdate = true;
  }

  // Launch every standing cone or barrel within `radius` of `position`. Returns how many were hit.
  collideProps(position, radius, velocity) {
    const p = this._p, px = position.x, py = position.y, pz = position.z, R = radius + 0.3, R2 = R * R;
    const sp = Math.hypot(velocity.x, velocity.z);
    let hits = 0;
    for (let i = 0; i < PROP_N; i++) {
      if (p.state[i] !== 1) continue;
      const dz = p.z[i] - pz;
      if (dz > R || dz < -R) continue;
      const dx = p.x[i] - px;
      if (dx * dx + dz * dz > R2) continue;
      const dy = p.y[i] - py;
      if (dy > 2.5 || dy < -2.5) continue;
      const d = Math.hypot(dx, dz) || 1, nx = dx / d, nz = dz / d, heavy = i >= PROP_CONES ? 0.72 : 1;
      p.vx[i] = (velocity.x * (0.68 + 0.26 * this._rand()) + nx * (1.5 + sp * 0.2)) * heavy;
      p.vz[i] = (velocity.z * (0.68 + 0.26 * this._rand()) + nz * (1.2 + sp * 0.08)) * heavy;
      p.vy[i] = (2.4 + sp * 0.085 * (0.5 + this._rand())) * heavy;
      let ax = nz + (this._rand() - 0.5) * 0.8, ay = (this._rand() - 0.5) * 0.7, az = -nx + (this._rand() - 0.5) * 0.8;
      const l = 1 / (Math.hypot(ax, ay, az) || 1);
      p.ax[i * 3] = ax * l; p.ax[i * 3 + 1] = ay * l; p.ax[i * 3 + 2] = az * l;
      p.spin[i] = (5 + sp * 0.28) * (0.7 + 0.6 * this._rand()) * heavy;
      p.life[i] = 0;
      p.state[i] = 2;
      this._flying++;
      hits++;
    }
    return hits;
  }

  _updateProps(dt) {
    if (this._flying <= 0) return;
    const p = this._p;
    for (let i = 0; i < PROP_N; i++) {
      if (p.state[i] !== 2) continue;
      p.life[i] += dt;
      if (p.life[i] > 3.4) { p.state[i] = 3; this._flying--; this._writeProp(i, 0); continue; }
      p.vy[i] -= 15 * dt;
      p.x[i] += p.vx[i] * dt; p.y[i] += p.vy[i] * dt; p.z[i] += p.vz[i] * dt;
      const floor = this.height(p.z[i]) + 0.16;
      if (p.y[i] < floor) {
        p.y[i] = floor;
        if (p.vy[i] < 0) p.vy[i] = -p.vy[i] * 0.36;
        p.vx[i] *= 0.74; p.vz[i] *= 0.74; p.spin[i] *= 0.62;
      }
      // q <- dq * q
      const h = p.spin[i] * dt * 0.5, s = Math.sin(h), o = i * 4, a = i * 3;
      const dx = p.ax[a] * s, dy = p.ax[a + 1] * s, dz = p.ax[a + 2] * s, dw = Math.cos(h);
      const qx = p.q[o], qy = p.q[o + 1], qz = p.q[o + 2], qw = p.q[o + 3];
      p.q[o] = dw * qx + dx * qw + dy * qz - dz * qy;
      p.q[o + 1] = dw * qy - dx * qz + dy * qw + dz * qx;
      p.q[o + 2] = dw * qz + dx * qy - dy * qx + dz * qw;
      p.q[o + 3] = dw * qw - dx * qx - dy * qy - dz * qz;
      this._writeProp(i, p.life[i] > 3.0 ? Math.max(0, (3.4 - p.life[i]) / 0.4) : 1);
    }
  }

  // ------------------------------------------------------------ oncoming traffic (decorative)

  _initTraffic() {
    const n = QUALITY.high.traffic;
    // a body and a darker cabin: enough to read as a car across the median
    const body = new THREE.BoxGeometry(1.85, 0.72, 4.5); body.translate(0, 0.62, 0);
    const cabin = new THREE.BoxGeometry(1.6, 0.56, 2.3); cabin.translate(0, 1.24, 0.25);
    const tint = (geo, v) => { const c = new Float32Array(geo.attributes.position.count * 3).fill(v); geo.setAttribute('color', new THREE.BufferAttribute(c, 3)); return geo; };
    const g = this._mergeGeo([tint(body, 1), tint(cabin, 0.12)]);
    this._tMesh = new THREE.InstancedMesh(g, this._mat.traffic, n);
    this._tMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this._tMesh.frustumCulled = false; this._tMesh.matrixAutoUpdate = false;
    const cols = [0xd9dde2, 0x8d939c, 0x2a2d33, 0x15171a, 0xf2f0ea, 0x9c1f1a, 0x1d3f8f, 0x24553a, 0xc7a23a];
    const r = lcg(this.seed + 99);
    this._tz = new Float64Array(n); this._tv = new Float32Array(n); this._tl = new Float32Array(n); this._tw = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      this._tz[i] = (i + r()) * (1700 / n) - BEHIND;
      this._tv[i] = 25 + r() * 10;
      this._tl[i] = (Math.floor(r() * LANES) - 2) * LANE_W;
      this._tw[i] = r() < 0.2 ? 1.25 : 1;
      this._tMesh.setColorAt(i, _c.setHex(cols[Math.floor(r() * cols.length)]));
    }
    this.scene.add(this._tMesh);
    // headlights: two sprites per car, rewritten every frame
    const nv = n * 8;
    this._tPos = new Float32Array(nv * 3); this._tNor = new Float32Array(nv * 3); this._tCol = new Float32Array(nv * 4);
    const uv = new Float32Array(nv * 2), idx = new Uint16Array(n * 12);
    for (let s = 0; s < n * 2; s++) {
      uv.set([0, 0, 1, 0, 1, 1, 0, 1], s * 8);
      const v = s * 4; idx.set([v, v + 1, v + 2, v, v + 2, v + 3], s * 6);
      const h = 0.75;
      this._tNor.set([-h, -h, 0.0034, h, -h, 0.0034, h, h, 0.0034, -h, h, 0.0034], s * 12);
    }
    const tg = this._tGeo = new THREE.BufferGeometry();
    tg.setAttribute('position', this._tAPos = new THREE.BufferAttribute(this._tPos, 3).setUsage(THREE.DynamicDrawUsage));
    tg.setAttribute('normal', new THREE.BufferAttribute(this._tNor, 3));
    tg.setAttribute('color', this._tACol = new THREE.BufferAttribute(this._tCol, 4).setUsage(THREE.DynamicDrawUsage));
    tg.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    tg.setIndex(new THREE.BufferAttribute(idx, 1));
    this._tGlow = new THREE.Mesh(tg, this._mat.glowA);
    this._tGlow.frustumCulled = false; this._tGlow.matrixAutoUpdate = false; this._tGlow.renderOrder = 5;
    hideFromOverride(this._tGlow);
    this.scene.add(this._tGlow);
  }

  // Lead, 2026-11-19: the oncoming cars drawn as the real traffic models. The boxes above
  // (_tMesh) read as flat blue boxes across the median in side and far views. The game hands
  // its own traffic list in each frame; this returns it with the oncoming cars appended, as
  // TrafficRenderer expects them (road-space z, lat, yaw, type, colour), and hides the boxes.
  // Their headlamp sprites (_tGlow) stay. Types: cars mostly, a lorry now and then.
  withOncoming(cars) {
    if (!this._tMesh) return cars;
    const n = this._q.traffic, out = this._oncOut || (this._oncOut = []), pool = this._oncPool || (this._oncPool = []);
    const TYPES = [0, 0, 1, 1, 2, 2, 3, 3, 4, 5, 6, 9, 9, 10, 11, 7, 8];
    out.length = 0;
    for (let i = 0; i < cars.length; i++) out.push(cars[i]);
    for (let i = 0; i < n; i++) {
      const z = this._tz[i];
      if (this.zoneAt(z).tunnel || this.zoneAt(z + 14).tunnel || this.zoneAt(z - 14).tunnel) continue;
      let c = pool[i];
      if (!c) {
        const h = hash32(this.seed, 7717 + i * 31);
        const type = TYPES[h % TYPES.length];
        c = pool[i] = { z: 0, lat: 0, yaw: Math.PI, type, color: type === 6 ? 12 : (h >>> 8) % 12, length: type === 8 ? 16 : type === 7 ? 8 : 4.6, width: 1.9, blink: 0, state: 0, braking: false, oncoming: true };
      }
      c.z = z; c.lat = D2 + this._tl[i];
      out.push(c);
    }
    this._tMesh.visible = false;
    return out;
  }

  _updateTraffic(dt, focus, night) {
    const n = this._q.traffic, lo = focus.z - BEHIND, span = this._q.view + BEHIND, oz = this._originZ;
    const pos = this._tPos, colr = this._tCol, lum = 0.1 + 0.9 * night;
    for (let i = 0; i < n; i++) {
      let z = this._tz[i] - this._tv[i] * dt;
      if (z < lo) z += span * Math.ceil((lo - z) / span);
      else if (z > lo + span) z -= span * Math.ceil((z - lo - span) / span);
      this._tz[i] = z;
      const hidden = this.zoneAt(z).tunnel || this.zoneAt(z + 14).tunnel || this.zoneAt(z - 14).tunnel;
      const x = this.centerX(z) + D2 + this._tl[i], y = this.height(z), w = this._tw[i];
      _v.set(x, y, z - oz); _q.set(0, 0, 0, 1); _s.set(hidden ? 0 : w, hidden ? 0 : w, hidden ? 0 : w);
      _m4.compose(_v, _q, _s);
      this._tMesh.setMatrixAt(i, _m4);
      const l = hidden ? 0 : lum;
      for (let k = 0; k < 2; k++) {
        const sx = x + (k ? 0.62 : -0.62) * w, o = (i * 2 + k) * 4;
        for (let c = 0; c < 4; c++) {
          const v3 = (o + c) * 3, v4 = (o + c) * 4;
          pos[v3] = sx; pos[v3 + 1] = y + 0.68 * w; pos[v3 + 2] = z - 2.3 - oz;
          colr[v4] = l; colr[v4 + 1] = l * 0.95; colr[v4 + 2] = l * 0.86; colr[v4 + 3] = 1;
        }
      }
    }
    this._tMesh.count = n;
    this._tMesh.instanceMatrix.needsUpdate = true;
    this._tGeo.setDrawRange(0, n * 12);
    this._tAPos.needsUpdate = true; this._tACol.needsUpdate = true;
  }

  // ------------------------------------------------------------ distant skyline

  _initSkyline() {
    const g = new THREE.CylinderGeometry(1000, 1000, 200, 96, 1, true);
    g.translate(0, 40, 0);
    this._skyline = new THREE.Mesh(g, this._mat.skyline);
    this._skyline.frustumCulled = false; this._skyline.matrixAutoUpdate = false;
    this._skyline.renderOrder = -10;      // right after the sky, before every other transparent thing
    hideFromOverride(this._skyline);
    // the renderer that draws the road, kept to upload the photo textures ahead of their first use
    const sb = this._skyline.onBeforeRender;
    // (and the camera it draws for: the main one, not the reflection probe's face cameras)
    this._skyline.onBeforeRender = (r, sc, cam, ...a) => { this._renderer = r; if (!(cam.parent && cam.parent.isCubeCamera)) this._camera = cam; sb(r, sc, cam, ...a); };
    this.scene.add(this._skyline);
  }

  _initApron() {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(12), 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]), 3));
    geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(16), 4));
    geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(8), 2));
    geo.setIndex([0, 2, 1, 0, 3, 2]);
    const mesh = new THREE.Mesh(geo, this._mat.conc);
    mesh.matrixAutoUpdate = false; mesh.layers.set(1); mesh.receiveShadow = false; mesh.visible = false;
    this.scene.add(mesh);
    this._apron = { geo, mesh, k: NaN };
  }

  _setOrigin(oz) {
    this._originZ = oz;
    if (this._apron) { this._apron.k = NaN; this._apron.mesh.matrix.makeTranslation(0, 0, oz); this._apron.mesh.matrixWorldNeedsUpdate = true; }
    for (const m of [this._cones, this._barrels, this._tMesh, this._tGlow]) { m.matrix.makeTranslation(0, 0, oz); m.matrixWorldNeedsUpdate = true; }
    const p = this._p;
    for (let i = 0; i < PROP_N; i++) if (p.state[i] === 1 || p.state[i] === 2) this._writeProp(i, 1);
  }

  _cityOn() { return !!(this._city && this._city.ready && this._q.kit > 0); }
  _treesOn() { return !!(this._trees && this._trees.ready); }

  // The tree kit's plants: every live chunk's list, sorted into levels of detail round the
  // camera that drew the last frame (the car before the first one).
  // The open-country zones' kits (zonekit.js) and tree kits (trees.js format), fetched the first
  // time a chunk of the zone is built, then filled from the live chunks of that zone each frame
  // something changes; and the distant city skyline faded to the zone's (def.skyline).
  _zoneNeed(id) {
    const Z = this._zk || (this._zk = {});
    if (Z[id]) return;
    const def = ZONE_DEFS[id], z = Z[id] = { kit: null, trees: null, mats: null, sig: NaN, tsig: NaN };
    const base = new URL(`../assets/env/zones/${id}/`, import.meta.url).href;
    const compile = (meshes) => {
      const r = this._renderer, cam = this._camera;
      if (!r || !cam || !meshes.length) return;
      for (const m of meshes) m.visible = true;
      try { const p = r.compileAsync ? r.compileAsync(this.scene, cam) : r.compile(this.scene, cam); if (p && p.catch) p.catch(() => {}); } catch (e) { /* compiled on first use */ }
      for (const m of meshes) m.visible = m.count > 0;
    };
    setTimeout(() => {
      if (this._disposed) return;
      if (def.kit) {
        new ZoneKit(this.scene, this._mat.zkit, id, def.kitLod || 140, def.kitLods).load(base + 'kit.glb').then((kit) => {
          if (this._disposed) { kit.dispose(); return; }
          kit.shadows(this._q.castBldg);
          z.kit = kit; z.sig = NaN;
          compile(kit.meshes.slice(0, 1));
        }).catch((e) => console.warn(`[world] ${id} kit not loaded`, e));
      }
      if (def.trees) {
        new TreeKit(this.scene).load(base + 'trees/').then((kit) => {
          if (this._disposed) { kit.dispose(); return; }
          z.mats = makeTreeMaterials(kit, this._shared, this.quality === 'high');
          kit.build(z.mats);
          kit.setQuality(this.quality, this._q.castBldg);
          z.trees = kit; z.tsig = NaN;
          compile([kit.pools[0][0], kit.pools[0][1], kit.imp]);
        }).catch((e) => console.warn(`[world] ${id} tree kit not loaded`, e));
      }
    }, 0);
  }
  _updateZones(focus) {
    const Z = this._zk, slots = this._slots;
    // the skyline: the city's band where the zone wants it
    {
      const zn = this._zoneAtZ(focus.z), want = zn.def ? (zn.def.skyline || 0) : 1;
      const k = this._skyK === undefined ? want : this._skyK;
      this._skyK = k + (want - k) * Math.min(1, 0.02 + 0.5 * (this._dtLast || 0));
      this._mat.skyline.uniforms.uSkyK.value = this._skyK;
      // and the air's density (post.js reads world.hazeK)
      const hw = zn.def && zn.def.haze !== undefined ? zn.def.haze : 1;
      const hk = this.hazeK === undefined ? hw : this.hazeK;
      this.hazeK = hk + (hw - hk) * Math.min(1, 0.02 + 0.5 * (this._dtLast || 0));
    }
    if (!Z) return;
    const cam = this._camera, cpos = cam ? _v.setFromMatrixPosition(cam.matrixWorld) : _v.set(focus.x, focus.y + 2, focus.z);
    let fx = 0, fz = 1;
    if (cam) { const e = cam.matrixWorld.elements, l = Math.hypot(e[8], e[10]); if (l > 1e-4) { fx = -e[8] / l; fz = -e[10] / l; } }
    for (const id in Z) {
      const z = Z[id];
      if (!z.kit && !z.trees) continue;
      const lists = z.lists || (z.lists = []), tl = z.tl || (z.tl = []);
      lists.length = 0; tl.length = 0;
      let sig = this._originZ * 1.0001;
      for (let i = 0; i < slots.length; i++) {
        const ch = slots[i];
        if (!ch.live || ch.zkitId !== id) continue;
        sig += ch.kitStamp * 7919 + ch.index * 31;
        if (ch.zkit.n) lists.push(ch.zkit);
        if (ch.ztrees.n) tl.push(ch.ztrees);
      }
      if (z.kit) z.kit.update(lists, sig, cpos, this._originZ);
      if (z.trees) z.trees.update(tl, sig, cpos, fx, fz, this._originZ);
    }
  }

  _updateTrees(focus) {
    const kit = this._trees;
    if (!kit || !kit.ready) return;
    const lists = this._treeLists, slots = this._slots;
    lists.length = 0;
    let sig = this._originZ * 1.0001;
    for (let i = 0; i < slots.length; i++) {
      const ch = slots[i];
      if (ch.live && ch.trees.n > 0) { lists.push(ch.trees); sig += ch.kitStamp * 7919 + ch.index * 31; }
    }
    const cam = this._camera;
    let fx = 0, fz = 1;
    if (cam) {
      const e = cam.matrixWorld.elements, l = Math.hypot(e[8], e[10]);
      _v.set(e[12], e[13], e[14]);
      if (l > 1e-4) { fx = -e[8] / l; fz = -e[10] / l; }
    } else _v.set(focus.x, focus.y + 2, focus.z);
    kit.update(lists, sig, _v, fx, fz, this._originZ);
  }

  // Alpha to coverage only where the scene is drawn multisampled (post.js: 'high').
  _treeTier() {
    if (this._zk) for (const id in this._zk) {
      const z = this._zk[id], a2c = this.quality === 'high';
      if (z.kit) z.kit.shadows(this._q.castBldg);
      if (!z.trees) continue;
      for (const m of [...z.mats.lod, z.mats.imp]) {
        if (m.alphaToCoverage === a2c) continue;
        m.alphaToCoverage = a2c;
        if (a2c) m.defines.HS_A2C = 1; else delete m.defines.HS_A2C;
        m.needsUpdate = true;
      }
      z.trees.setQuality(this.quality, this._q.castBldg);
    }
    const kit = this._trees;
    if (!kit || !kit.ready) return;
    const a2c = this.quality === 'high';
    for (const m of [...this._treeMats.lod, this._treeMats.imp]) {
      if (m.alphaToCoverage === a2c) continue;
      m.alphaToCoverage = a2c;
      if (a2c) m.defines.HS_A2C = 1; else delete m.defines.HS_A2C;
      m.needsUpdate = true;
    }
    kit.setQuality(this.quality, this._q.castBldg);
  }

  // Modelled buildings: chunks built before the kit arrived are rebuilt with it, nearest
  // first, one a frame; then the chunks reaching into the tier's range (in when their near
  // end is inside q.kit metres, out 60 m later) have their placements copied into the
  // instance buffers, whenever that set or one of its chunks or the floating origin
  // changes. The kit's shader keeps each piece to the range itself (uKitR), dissolving
  // into the box over its last 50 m.
  _updateCity(fz) {
    const city = this._city;
    if (!city || !city.ready) return;
    const R = this._q.kit, slots = this._slots;
    if (R <= 0) { if (this._kitSig !== -1) { city.hide(); this._kitSig = -1; } return; }
    let best = null, bd = Infinity;
    for (let i = 0; i < slots.length; i++) {
      const ch = slots[i];
      if (!ch.live || ch.kitGen === this._kitGen) continue;
      if (this._zoneAtZ(ch.z0 + 1).id !== 'city' && this._zoneAtZ(ch.z0 + CHUNK - 1).id !== 'city') { ch.kitGen = this._kitGen; continue; }
      const d = Math.abs(ch.z0 + CHUNK / 2 - fz);
      if (d < bd) { bd = d; best = ch; }
    }
    if (best) { const k = best.index; this._release(best); this._build(best, k); }
    let sig = this._originZ * 1.0001;
    const lists = this._kitLists || (this._kitLists = []);
    lists.length = 0;
    for (let i = 0; i < slots.length; i++) {
      const ch = slots[i];
      if (!ch.live || ch.kit.n === 0) { ch.kitIn = false; continue; }
      const d = Math.abs(ch.z0 + CHUNK / 2 - fz);
      ch.kitIn = d < R + 60 + (ch.kitIn ? 60 : 0);        // a chunk's near end inside the range; the shader trims to it
      if (ch.kitIn) { lists.push(ch.kit); sig += ch.kitStamp * 7919 + ch.index * 31; }
    }
    if (sig !== this._kitSig) { this._kitSig = sig; city.fill(lists, this._originZ); }
  }

  // Parked cars: the chunks reaching into the tier's range have their placements copied into
  // the instance buffers whenever that set, one of its chunks or the floating origin changes;
  // the shader trims each car to the range (uParkR), dissolving over its last 50 m.
  _updateParked(fz) {
    const park = this._park;
    if (!park || !park.ready) return;
    const R = this._q.park, slots = this._slots;
    if (R <= 0) { if (this._parkSig !== -1) { park.hide(); this._parkSig = -1; } return; }
    // (re-filled every 20 m of travel: only the cars from 60 m behind to just past the range)
    const zq = Math.floor(fz / 20) * 20;
    let sig = this._originZ * 1.0001 + zq * 0.37;
    const lists = this._parkLists || (this._parkLists = []);
    lists.length = 0;
    for (let i = 0; i < slots.length; i++) {
      const ch = slots[i];
      if (!ch.live || ch.cars.n === 0) { ch.carIn = false; continue; }
      const d = Math.abs(ch.z0 + CHUNK / 2 - fz);
      ch.carIn = d < R + 60 + (ch.carIn ? 60 : 0);
      if (ch.carIn) { lists.push(ch.cars); sig += ch.kitStamp2 * 7919 + ch.index * 31; }
    }
    if (sig !== this._parkSig) { this._parkSig = sig; park.fill(lists, this._originZ, zq - 60, zq + R + 30); }
  }

  // ------------------------------------------------------------ frame

  // focus: the player's position. night: 0 day .. 1 night.
  // The overpasses and gantries from 100 to 700 m ahead, for the road's far shadows (uFarB):
  // (z in shader space, half depth (negative for a gantry), underside, top) over the road.
  _farShadows(fz) {
    const S = this._shared, B4 = S.uFarB.value, o = S.uOriginZ.value;
    let n = 0;
    for (let zi = 0; zi < 2 && n < 4; zi++) {
      const zn = this._zone(this._zoneAtZ(fz).index + zi);
      for (let i = 0; i < zn.overpasses.length && n < 4; i++) {
        const z = zn.overpasses[i];
        if (z < fz + 90 || z > fz + 700) continue;
        if (zn.id === 'trench') { const d = this._groundAt(z); if (d < 8) continue; B4[n++].set(z - o, 6.5, d - 1.75, d + 1.15); }
        else B4[n++].set(z - o, 6, 8.2, 10.9);
      }
      for (let i = 0; i < zn.gantries.length && n < 4; i++) {
        const z = zn.gantries[i];
        if (z < fz + 90 || z > fz + 700) continue;
        B4[n++].set(z - 0.5 - o, -0.5, 6.95, 10.65);
      }
    }
    S.uFarN.value = n;
    this._zoneAtZ(fz);
  }

  update(dt, focus, night = 0) {
    this._night = night; this._dtLast = dt;
    this._time += dt;
    this.scene.userData.viewDistance = this._q.view;      // the Sky sizes its fog from this

    const oz = Math.round(focus.z / 1024) * 1024;
    if (oz !== this._originZ) this._setOrigin(oz);

    this._stream(focus.z);
    this._updateCity(focus.z);
    this._updateParked(focus.z);
    this._updateTrees(focus);
    this._updateZones(focus);

    const m = this._mat, lampOn = smooth01(night * 3);       // lamps are fully on well before full dark
    const S = this._shared;
    S.uLamp.value.setRGB(LAMP_COL[0] * 1.5 * lampOn, LAMP_COL[1] * 1.5 * lampOn, LAMP_COL[2] * 1.5 * lampOn);
    S.uLampOn.value = lampOn;
    S.uNight.value = night;
    // after dusk the road is wet; in rain it is wet at any hour (this.wet, 0..1, set by the game)
    S.uWet.value = Math.max(0.8 * smooth01((night - 0.3) / 0.5), Math.min(1, this.wet || 0));
    const wetW = Math.min(1, Math.max(0, this.wet || 0));
    S.uPud.value = wetW; S.uWetW.value = wetW; S.uRain.value = Math.min(1, Math.max(0, this.rain || 0));
    // for the post pass's wet-road mirror (post.js): the switch it turns on for the main view
    // only, how wet the road is after rain (0: dry or dew only, and the pass is skipped), and
    // the rain and the clock for the rings where drops land
    this.scene.userData.hsMirror = this._mirror || (this._mirror = { ssr: S.uSSR, wet: S.uPud, rain: S.uRain, time: S.uTime });
    this._rainLamps(lampOn);
    this._carLights(focus, night);
    S.uRetro.value = smooth01(night * 1.5);
    S.uOriginZ.value = Math.round(focus.z / ORIGIN_P) * ORIGIN_P;
    S.uCar.value.set(focus.x, focus.y, focus.z);
    this._farShadows(focus.z);
    // tunnel light (TUN_GLSL): the nearest tunnel's entrance and exit in shader space, the
    // threshold reinforcement by day only, the interior turned down a little at night
    {
      let zn = this._zoneAtZ(focus.z);
      if (zn.id !== 'tunnel') {
        const nx = this._zone(zn.index + 1), pv = this._zone(zn.index - 1);
        zn = nx.id === 'tunnel' ? nx : pv.id === 'tunnel' ? pv : null;
      }
      const o = S.uOriginZ.value, day = 1 - smooth01(night * 2);
      S.uTunZ.value.set(zn ? zn.coverA - o : -1e7, zn ? zn.coverB - o : 1e7, day, 0.05);
      // the eye: adapted to the sun outside, it sees the lit tube as a dark hole. With the camera
      // more than 34 m out by day the luminaires' light on every surface (not the fittings
      // themselves) is turned down to TUN_EYE, and it comes up (evenly in log terms) over the
      // last 30 m before the camera reaches the mouth (post.js adapts the exposure as well,
      // but only within 0.82x to 1.7x)
      const cam = this._camera, cz = cam ? cam.position.z : focus.z;
      const dOut = zn ? Math.max(zn.coverA - cz, cz - zn.coverB) : 1e9;
      const lv = (1 - 0.3 * smooth01(night * 2)) * Math.exp(Math.log(TUN_EYE) * day * smooth01((dOut - 4) / 30));
      S.uTunI.value.setRGB(1.0 * lv, 0.93 * lv, 0.82 * lv);
      S.uTunFog.value.set(0.2 * lv, 0.188 * lv, 0.165 * lv);
      // daylight in at the mouths: the open road's light (sun on the ground plus the sky's fill)
      let L = this._lights;
      if (!L || !L.sun || !L.hemi) L = this._lights = { sun: this.scene.children.find((c) => c.isDirectionalLight), hemi: this.scene.children.find((c) => c.isHemisphereLight) };
      const sk = this.scene.userData.hsSky, td = S.uTunDay.value;
      td.setRGB(0, 0, 0);
      if (L.sun && sk) td.copy(L.sun.color).multiplyScalar(L.sun.intensity * Math.max(0, sk.sunDir.y) * 0.8);
      if (L.hemi) td.add(L.hemi.color);
      td.multiplyScalar(TUN_DAYK / Math.PI);
    }
    const sky = this.scene.userData.hsSky;
    if (sky) {
      S.uHzAway.value.copy(sky.away); S.uHzHor.value.copy(sky.hor); S.uHzGlow.value.copy(sky.glow); S.uHzCity.value.copy(sky.city);
      S.uSkyZen.value.copy(sky.zen); S.uSunDirW.value.copy(sky.sunDir);
      if (sky.sunCol) S.uSunCol.value.copy(sky.sunCol);
    } else if (this.scene.fog) {
      const c = this.scene.fog.color;
      S.uHzAway.value.copy(c); S.uHzHor.value.copy(c); S.uSkyZen.value.copy(c); S.uHzGlow.value.setRGB(0, 0, 0); S.uHzCity.value.setRGB(0, 0, 0);
    }
    S.uWinOn.value = 1.25 * smooth01(night * 1.8);
    S.uTime.value = this._time % 3600;
    m.sign.emissiveIntensity = 0.5 * night;
    m.prop.emissiveIntensity = 0.22 * night;
    m.glowN.uniforms.uGain.value = lampOn;
    // by day the night-only glow has nothing to add: skip its draw calls
    const slots = this._slots, lit = lampOn > 0.004;
    for (let i = 0; i < slots.length; i++) { const b = slots[i].b.glowN; if (b) b.mesh.visible = lit && b.nv > 0; }
    // the stand-in tree cards, once the tree kit draws the plants
    if (this._treesOn()) for (let i = 0; i < slots.length; i++) { const b = slots[i].b.tcard; if (b) b.mesh.visible = false; }

    // deep water: a little of the haze colour in its body, the rest is reflection
    const hz = S.uHzAway.value;
    {
      // a zone's own water (js/zones/: def.water = { tint: [r, g, b] linear body colour, rough }),
      // eased in and out as the camera crosses into and out of the zone
      const zn = this._zoneAtZ(focus.z), wd = zn.def && zn.def.water;
      const wk = this._watK || (this._watK = { k: 0, tint: [0, 0, 0], rough: 0.08, refl: [1, 1, 1] });
      const want = wd ? 1 : 0, e = Math.min(1, 0.02 + 0.5 * (dt || 0));
      if (wd) { for (let i = 0; i < 3; i++) { wk.tint[i] = wd.tint[i]; wk.refl[i] = wd.refl ? wd.refl[i] : 1; } wk.rough = wd.rough ?? 0.08; }
      wk.k += (want - wk.k) * e;
      const r0 = 0.008 + hz.r * 0.05, g0 = 0.022 + hz.g * 0.07, b0 = 0.03 + hz.b * 0.08;
      m.water.color.setRGB(r0 + (wk.tint[0] - r0) * wk.k, g0 + (wk.tint[1] - g0) * wk.k, b0 + (wk.tint[2] - b0) * wk.k);
      m.water.roughness = 0.08 + (wk.rough - 0.08) * wk.k;
      const ru = m.water.userData.hsWatRefl;
      if (ru) ru.value.set(1 + (wk.refl[0] - 1) * wk.k, 1 + (wk.refl[1] - 1) * wk.k, 1 + (wk.refl[2] - 1) * wk.k);
    }
    this._skyline.matrix.makeTranslation(focus.x, focus.y, focus.z);
    this._skyline.matrixWorldNeedsUpdate = true;
    m.water.normalMap.offset.set((this._time * 0.006) % 1, (this._time * 0.011) % 1);

    this._updateTraffic(dt, focus, night);
    this._updateProps(dt);
  }

  // Street-lamp heads near the camera, for the falling rain (effects.js lights the drops in
  // their cones): scene.userData.hsRainLamps = { n, pos (x, y, z each), col }, the twelve
  // nearest from 40 m behind the camera to 120 m ahead. Empty by day and when it is dry.
  _rainLamps(lampOn) {
    const R = this._rainL || (this._rainL = { n: 0, pos: new Float32Array(36), col: this._shared.uLamp.value, c: [], p: [] });
    R.n = 0;
    this.scene.userData.hsRainLamps = R;
    const cam = this._camera;
    if (!cam || lampOn < 0.004 || !(this.rain > 0.01)) return;
    const x = cam.position.x, y = cam.position.y, z = cam.position.z, C = R.c, P = R.p;
    C.length = 0;
    for (let zl = Math.ceil((z - 40) / 20) * 20; zl <= z + 120; zl += 20) {
      const zn = this._zoneAtZ(zl);
      if (zl >= zn.coverA && zl < zn.coverB) continue;
      let skip = !!(zn.def && !zn.def.lamps);
      for (let i = 0; i < zn.overpasses.length; i++) if (Math.abs(zn.overpasses[i] - zl) < 15) skip = true;
      if (skip) continue;
      const cx = this.centerX(zl), hy = this.height(zl) + LAMP_H - 0.45, edge = mod(zl, LAMP_STEP) === 0;
      const a = edge ? cx - LAMP_REACH : cx + LAMP_REACH, b = edge ? cx + D2 + LAMP_REACH : cx + D2 - LAMP_REACH;
      for (let k = 0; k < 2; k++) {
        const hx = k ? b : a;
        if (Math.abs(hx - x) >= 40) continue;
        const o = P[C.length] || (P[C.length] = { x: 0, y: 0, z: 0, d: 0 });
        o.x = hx; o.y = hy; o.z = zl; o.d = (hx - x) ** 2 + (hy - y) ** 2 + (zl - z) ** 2;
        C.push(o);
      }
    }
    this._zoneAtZ(z);
    C.sort(byDist);
    for (let i = 0; i < C.length && R.n < 12; i++) { R.pos[R.n * 3] = C[i].x; R.pos[R.n * 3 + 1] = C[i].y; R.pos[R.n * 3 + 2] = C[i].z; R.n++; }
  }

  // Car lights for the wet road's reflections: the player's tail lights, any the game
  // hands over, then the headlights of the nearest oncoming cars.
  _carLights(focus, night) {
    const S = this._shared, L = S.uCarL.value, on = smooth01((night - 0.15) * 2.5);
    let n = 0;
    if (on > 0 && (this.quality !== 'low' || this.wet > 0.04)) {
      const h = this.heading(focus.z), sn = Math.sin(h), cs = Math.cos(h), y = focus.y + 0.8;
      for (const s of [-0.66, 0.66]) L[n++].set(focus.x - 2.2 * sn + s * cs, y, focus.z - 2.2 * cs - s * sn, -26 * on * (this.tailK ?? 1));      // (tailK 0: the car is thrown about by a crash)
      if (this.quality === 'low') { S.uCarLN.value = n; return; }
      const ext = this.carLights;
      if (ext) for (let i = 0; i < ext.length && i < 2; i++) { const e = ext[i]; L[n++].set(e.x, e.y, e.z, e.w * on); }
      // oncoming: the nearest few ahead of the car, each with both lamps
      const tz = this._tz, nt = this._q.traffic;
      for (let pass = 0; pass < 3 && n < 7; pass++) {
        let best = -1, bz = Infinity;
        for (let i = 0; i < nt; i++) {
          const z = tz[i] - 2.3;
          if (z < focus.z + 6 || z > focus.z + 190 || z >= bz) continue;
          let used = false;
          for (let k = 0; k < n; k++) if (L[k].w > 0 && Math.abs(L[k].z - z) < 0.01) used = true;
          if (!used) { best = i; bz = z; }
        }
        if (best < 0 || this.zoneAt(bz).tunnel) break;
        const x = this.centerX(bz) + D2 + this._tl[best], w = this._tw[best];
        for (const s of [-0.62, 0.62]) if (n < 8) L[n++].set(x + s * w, this.height(bz) + 0.68 * w, bz, 60 * on);
      }
    }
    S.uCarLN.value = n;
  }

  // 'low' | 'medium' | 'high'. Rebuilds the streamed chunks on the next update.
  setQuality(q) {
    const next = QUALITY[q] || QUALITY.high;
    this.quality = QUALITY[q] ? q : 'high';
    this._q = next;
    this.scene.userData.hsQuality = this.quality;        // the Sky scales its clouds and shadow map by it
    const qi = this.quality === 'low' ? 0 : this.quality === 'medium' ? 1 : 2;
    for (const k in this._mat) {
      const mt = this._mat[k];
      if (mt.defines && mt.defines.HS_Q !== undefined && mt.defines.HS_Q !== qi) { mt.defines.HS_Q = qi; mt.needsUpdate = true; }
    }
    for (const ch of this._slots) if (ch.live) this._release(ch);
    this.scene.userData.viewDistance = next.view;
    this._tMesh.count = next.traffic;
    this._shared.uKitR.value = next.kit;
    this._shared.uParkR.value = next.park;
    // the tree kit, on every tier, fetched once a little after the road is built
    this._treeTier();
    if (this._treeState === 0) {
      this._treeState = 1;
      setTimeout(() => {
        if (this._disposed) return;
        new TreeKit(this.scene).load(new URL('../assets/env/trees/', import.meta.url).href).then((kit) => {
          if (this._disposed) { kit.dispose(); return; }
          this._treeMats = makeTreeMaterials(kit, this._shared, this.quality === 'high');
          kit.build(this._treeMats);
          this._trees = kit; this._treeState = 2;
          this._treeTier();
          // compile the programs now, so the first frame with trees does not stall on them
          const r = this._renderer, cam = this._camera, show = [kit.pools[0][0], kit.pools[0][1], kit.imp];
          if (r && cam) {
            for (const m of show) m.visible = true;
            try { const p = r.compileAsync ? r.compileAsync(this.scene, cam) : r.compile(this.scene, cam); if (p && p.catch) p.catch(() => {}); } catch (e) { /* compiled on first use instead */ }
            for (const m of show) m.visible = m.count > 0;
          }
        }).catch((e) => { this._treeState = -1; console.warn('[world] tree kit not loaded; tree cards kept', e); });
      }, 900);
    }
    if (qi < 2 && !this._roadScanLoad) {
      const url = new URL('../assets/env/kit/asphalt-packed.webp', import.meta.url);
      this._roadScanLoad = new THREE.TextureLoader().loadAsync(url.href).then(texture => {
        if (this._disposed) { texture.dispose(); return; }
        texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
        texture.anisotropy = 4;
        this._tex.roadScan = texture;
        this._roadDetail();
      }).catch(e => console.warn('[world] asphalt scan unavailable', e));
    }
    this._roadDetail();
    // photo textures: off on 'low'; elsewhere fetched once, a little after the road is built
    this._shared.uKit.value = this._kitState === 2 && qi > 0 ? 1 : 0;
    if (qi > 0 && this._cityState === 0) {
      this._cityState = 1;
      setTimeout(() => {
        if (this._disposed) return;
        new CityKit(this.scene, this._mat.kit).load(new URL('../assets/env/citykit.glb', import.meta.url).href).then((city) => {
          if (this._disposed) { city.dispose(); return; }
          this._city = city; this._cityState = 2; this._kitGen++; this._kitSig = NaN;
          // compile its program now (in the background where the browser can), so the first
          // frame that shows a kit building does not stall on it
          const r = this._renderer, cam = this._camera, m0 = city.meshes[0];
          if (r && cam && m0) {
            m0.visible = true;
            try { const p = r.compileAsync ? r.compileAsync(this.scene, cam) : r.compile(this.scene, cam); if (p && p.catch) p.catch(() => {}); } catch (e) { /* compiled on first use instead */ }
            m0.visible = m0.count > 0;
          }
        }).catch((e) => { this._cityState = -1; console.warn('[world] building kit not loaded; shader buildings kept', e); });
      }, 600);
    }
    if (qi > 0 && this._parkState === undefined) {
      this._parkState = 1;
      setTimeout(() => {
        if (this._disposed) return;
        new ParkedCars(this.scene, this._mat.park).load(new URL('../assets/env/parked.glb', import.meta.url).href).then((park) => {
          if (this._disposed) { park.dispose(); return; }
          this._park = park; this._parkState = 2; this._parkSig = NaN;
        }).catch((e) => { this._parkState = -1; console.warn('[world] parked cars not loaded', e); });
      }, 1500);
    }
    this._loadSurfaceKit();
  }

  _roadDetail() {
    const packed = this.quality !== 'high' && this._tex.roadScan;
    this._shared.uDet.value = packed || this._tex.roadDet;
    this._shared.uPackedRoad.value = packed ? 1 : 0;
  }

  _loadSurfaceKit() {
    const size = this.quality === 'high' ? 1024 : 512;
    if (this.quality === 'low' || this._kitLoading || this._kitSize >= size || this._kitState < 0) return;
    this._kitLoading = true;
    setTimeout(async () => {
      if (this._disposed) return;
      try {
        if (this.quality === 'low') return;
        const kit = await loadKit('../assets/env/kit/', size, t => {
          if (this._renderer && !this._disposed) this._renderer.initTexture(t);
        });
        if (this._disposed) { for (const t of Object.values(kit)) t.dispose(); return; }
        for (const key in kit) {
          const uniform = this._shared['uKit' + key];
          uniform.value.dispose();
          uniform.value = kit[key];
        }
        this._kit = kit; this._kitSize = size; this._kitState = 2;
        this._shared.uKit.value = this.quality === 'low' ? 0 : 1;
        this._loadZoneTex();
      } catch (e) {
        this._kitState = this._kit ? 2 : -1;
        console.warn('[world] photo textures not loaded', e);
        return;
      } finally {
        this._kitLoading = false;
      }
      // The driver may have switched to High while the smaller kit was loading.
      this._loadSurfaceKit();
    }, 1200);
  }

  // The open-country zones' photo sets (js/zones/ ZONE_TEX), once, after the highway's own.
  _loadZoneTex() {
    if (this._ztState || !ZONE_TEX.length) return;
    this._ztState = 1;
    loadZoneTex(ZONE_TEX, '../assets/env/zones/tex/', (t) => { if (this._renderer && !this._disposed) this._renderer.initTexture(t); }).then((zt) => {
      if (this._disposed) { for (const t of Object.values(zt)) t.dispose(); return; }
      for (const key in zt) { const u = this._shared['uKit' + key]; u.value.dispose(); u.value = zt[key]; }
      this._shared.uKitZ.value = 1; this._ztState = 2;
    }).catch((e) => { this._ztState = -1; console.warn('[world] zone photo textures not loaded', e); });
  }

  // How far ahead the road is built, in metres.
  get viewDistance() { return this._q.view; }

  dispose() {
    for (const ch of this._slots) if (ch.live) this._release(ch);
    for (const b of this._allBatches) b.dispose(this.scene);
    this._allBatches.length = 0;
    for (const m of [this._cones, this._barrels, this._tMesh, this._tGlow, this._skyline, this._apron.mesh]) { this.scene.remove(m); m.geometry.dispose(); }
    this._cones.dispose(); this._barrels.dispose(); this._tMesh.dispose();
    for (const k in this._mat) this._mat[k].dispose();
    for (const k in this._tex) this._tex[k].dispose();
    this._disposed = true;
    if (this._city) { this._city.dispose(); this._city = null; }
    if (this._park) { this._park.dispose(); this._park = null; }
    if (this._trees) { this._trees.dispose(); this._trees = null; }
    if (this._treeMats) { for (const m of this._treeMats.all) m.dispose(); this._treeMats = null; }
    if (this._zk) for (const id in this._zk) { const z = this._zk[id]; if (z.kit) z.kit.dispose(); if (z.trees) z.trees.dispose(); if (z.mats) for (const m of z.mats.all) m.dispose(); }
    for (const k of ['CZ', 'NZ', 'OZ']) this._shared['uKit' + k].value.dispose();
    for (const k of ['C1', 'N1', 'O1', 'C5', 'N5', 'O5']) this._shared['uKit' + k].value.dispose();
    if (this.scene.userData) { delete this.scene.userData.viewDistance; delete this.scene.userData.hsQuality; delete this.scene.userData.hsMirror; delete this.scene.userData.hsRainLamps; }
  }
}
