// OvalWorld: a one-mile banked speedway for lap races, the second venue beside
// the endless highway (world.js).
//
// Track space works exactly as on the highway: `s` metres along the centreline,
// `lat` metres across it, +lat the driver's LEFT. In track space the oval is a
// straight, flat road (centerX = height = heading = grade = 0); the bends and the
// banking reach the physics through curvature(s) and banking(s), and the renderer
// through toWorld(s, lat).
//
// The oval is driven counter-clockwise, so every turn is a left turn and the inside
// of the track is +lat. Curvature is piecewise linear in s (straight, 50 m ramp,
// constant arc, 50 m ramp, ...), banking ramps over the same stretches, heading is
// its exact integral, and the centreline position is integrated into a table at
// construction. World axes: Y up, the track in the XZ plane, the origin in the
// middle of the infield, heading 0 faces +Z and positive heading turns toward +X.
//
// Rendering: the whole venue is small, so it is built once at construction into a
// few merged meshes per material (split into four quadrants so frustum culling has
// something to work with). Night lighting is baked into shaders and additive
// sprites, as on the highway: floodlight pools are a shader term evaluated from the
// tower aim points, and there are no real lights. Two kits are fetched a moment after the
// build: the highway's scanned surfaces (ovalkit.js) and its tree kit (trees.js); until they
// are in, the procedural surfaces and the code-built trees stand in. A third, the oval's own
// model kit (ovalmodels.js: race team haulers, motorhomes and camping, the grandstands' back
// facades and the main stand's roof), replaces the code-built boxes on medium and high.

import * as THREE from 'three';
import { HAZE_GLSL, noiseTexture } from './sky.js';
import { ovalKitUniforms, loadOvalKit } from './ovalkit.js';
import { TreeKit, TreeList, TREE_STRIDE } from './trees.js';
import { OvalModels, ModelList } from './ovalmodels.js';

// ---------------------------------------------------------------- constants

const LANES = 4;
const LANE_W = 4.2;
const W = 9.2;                          // centreline to the face of each wall
const STRAIGHT = 366;                   // straight between the turn ramps (each straight)
const R_TURN = 130;                     // centreline radius of the constant arc
const RAMP = 50;                        // linear curvature and banking ramp at each end of a turn
const BANK_STRAIGHT = 3 * Math.PI / 180;
const BANK_TURN = 12 * Math.PI / 180;
const TABLE_STEP = 0.25;                // centreline table resolution (metres)
const RING = 2;                         // nominal spacing of the built track rings (metres)

const WALL_H = 1.15, WALL_T = 0.6;      // outer wall, above the racing surface
const IWALL_H = 0.95, IWALL_T = 0.5;    // inner wall
const FENCE_V = 3.8, FENCE_LEAN = 1.0, FENCE_TOP = 1.1;   // catch fence: vertical part, inward lean, leaning part
const SERVICE = 5;                      // flat service strip behind the outer wall
const EMB = 2.2;                        // embankment run per metre of height
const APRON = 6, PIT_W = 15;            // apron width, pit road width on the main straight
const PERIM_IN = W + 58, PERIM_OUT = W + 65;   // perimeter road around the outside (horizontal offset)
const GROUND_FAR = 650;
const NFP = 24;                         // floodlight pools (one per tower or roof light)
const TOWER_H = 34;

const QUALITY = {
  low:    { view: 1100, trees: 260, cars: 0,   far: false, hillsHi: false },
  medium: { view: 1400, trees: 560, cars: 360, far: true,  hillsHi: false },
  high:   { view: 1700, trees: 900, cars: 720, far: true,  hillsHi: true },
};

const lin = (hex) => { const c = new THREE.Color(hex); return [c.r, c.g, c.b]; };
const C_WALL = lin(0xd9d8d2), C_WALLTOP = lin(0xc4c2bb), C_WALLBACK = lin(0x96938c);
const C_IWALL = lin(0xe2e0d8);
const C_SERVICE = lin(0x8e8b84), C_EMB = lin(0x6f8a45);
const C_METAL = lin(0x8d9299), C_DARKMETAL = lin(0x4a4f56);
const C_STAND = lin(0xaaa69d), C_STAND_DK = lin(0x77746e), C_ROOF = lin(0xbfc3c8), C_ROOF_UNDER = lin(0x5b5e63);
const C_GRASS_IN = lin(0xc4c4a4), C_GRASS_OUT = lin(0xbcbc9c), C_GRASS_FAR = lin(0xa8aa8c);
const SEAT_BLUE = [0.02, 0.07, 0.26], SEAT_GREY = [0.3, 0.31, 0.33], SEAT_RED = [0.36, 0.03, 0.025], SEAT_GREEN = [0.03, 0.16, 0.07];
const TEAM = [lin(0xc8342a), lin(0x2456a6), lin(0xe8e6e0), lin(0x1d1f24), lin(0xe0a524), lin(0x2c7d4f), lin(0x6b3fa0), lin(0xe56b1f)];
const FLOOD_COL = [1.0, 0.97, 0.9];
const TWO_PI = Math.PI * 2;

const smooth01 = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
// 0..1 from a position and a salt: choices for the model kit that leave the random streams
// laying out the venue as they were
function hash01(x, z, k) {
  let h = (Math.imul(Math.round(x * 8) | 0, 73856093) ^ Math.imul(Math.round(z * 8) | 0, 19349663) ^ Math.imul(k, 83492791)) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 2246822519) >>> 0; h = Math.imul(h ^ (h >>> 13), 3266489917) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
const lum = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];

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
function lcg(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }
function grain(g, w, h, amount, seed) {
  const r = lcg(seed), img = g.getImageData(0, 0, w, h), d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const n = (r() - 0.5) * amount;
    d[i] += n; d[i + 1] += n; d[i + 2] += n;
  }
  g.putImageData(img, 0, 0);
}

// Linear data texture (no colour conversion), mipmapped.
function dataTexture(data, w, h, { aniso = 8, repeatS = true, repeatT = true } = {}) {
  const t = new THREE.DataTexture(data, w, h, THREE.RGBAFormat);
  t.wrapS = repeatS ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  t.wrapT = repeatT ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true; t.anisotropy = aniso;
  t.needsUpdate = true;
  return t;
}

// Asphalt micro detail, 2.4 m tile: packed stones in a darker binder, a few voids.
// R albedo, G roughness, BA tangent-space normal (x across the track, y along it).
// (The same recipe as the highway's road detail, with a finer, more even race mix.)
function makeAggregate() {
  const s = 512, N = s * s, h = new Float32Array(N), alb = new Float32Array(N), rg = new Float32Array(N), r = lcg(77);
  for (let i = 0; i < N; i++) { h[i] = r() * 0.08; alb[i] = 0.32 + (r() - 0.5) * 0.1; rg[i] = 0.92; }
  for (let k = 0; k < 7200; k++) {
    const cx = Math.floor(r() * s), cy = Math.floor(r() * s), rad = 1.3 + Math.pow(r(), 2.4) * 5.2, ht = 0.55 + r() * 0.45;
    const br = r() < 0.12 ? 0.14 + r() * 0.14 : 0.45 + r() * 0.5;
    const el = 0.6 + r() * 0.55, ang = r() * Math.PI, ca = Math.cos(ang), sa = Math.sin(ang), polish = r();
    const R = Math.ceil(rad / el) + 1;
    for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) {
      const u = (dx * ca + dy * sa) / rad, v = (-dx * sa + dy * ca) / (rad * el), d2 = u * u + v * v;
      if (d2 >= 1) continue;
      const z = ht * Math.sqrt(1 - d2), i = ((cy + dy + s) % s) * s + ((cx + dx + s) % s);
      if (z > h[i]) { h[i] = z; alb[i] = br * (0.8 + 0.2 * (1 - d2)); rg[i] = 0.5 + 0.35 * polish * d2 + 0.1 * (1 - polish); }
    }
  }
  for (let k = 0; k < 1100; k++) {                     // voids between the stones
    const cx = Math.floor(r() * s), cy = Math.floor(r() * s), rad = 0.8 + r() * 1.4;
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
  return dataTexture(out, s, s);
}

// Cracks and seams over the track width and 48 m of length, tiling along the lap.
// R sealed cracks, G fresh sealant (glossier), B small oil and fluid spots.
function makeCracks() {
  const w = 256, h = 1024, r = lcg(4243), px = (lat) => (lat + W) / (2 * W) * w, py = (s) => s / 48 * h;
  const chan = () => { const c = makeCanvas(w, h), g = c.getContext('2d'); g.fillStyle = '#000'; g.fillRect(0, 0, w, h); g.lineCap = 'round'; g.lineJoin = 'round'; return { c, g }; };
  const R = chan(), G = chan(), Bc = chan();
  const snake = (g, x0, y0, len, dirx, diry, wob, width, alpha) => {
    for (const off of [-h, 0, h]) {
      g.strokeStyle = `rgba(255,255,255,${alpha})`; g.lineWidth = width;
      g.beginPath();
      let x = x0, y = y0 + off; g.moveTo(x, y);
      const n = Math.max(3, Math.round(len / 6));
      for (let i = 0; i < n; i++) { x += dirx * len / n + (r() - 0.5) * wob; y += diry * len / n + (r() - 0.5) * wob; g.lineTo(x, y); }
      g.stroke();
    }
  };
  // paving joints between the passes of the paver, sealed in stretches
  for (const lat of [-4.6, 0.0, 4.6]) {
    for (let s = 0; s < 48; s += 3 + r() * 9) snake(R.g, px(lat + (r() - 0.5) * 0.2), py(s), py(2 + r() * 10), (r() - 0.5) * 0.02, 1, 1.2, 1.1 + r(), 0.5 + r() * 0.4);
  }
  // transverse cracks (thin: 4.7 cm per pixel along)
  for (let i = 0; i < 7; i++) {
    const s = r() * 48, lat0 = -9 + r() * 12, span = 2 + r() * 7;
    snake(R.g, px(lat0), py(s), px(lat0 + span) - px(lat0), 1, (r() - 0.5) * 0.3, 2.5, 0.8 + r() * 0.5, 0.55 + r() * 0.4);
    if (r() < 0.5) snake(G.g, px(lat0), py(s), px(lat0 + span) - px(lat0), 1, (r() - 0.5) * 0.3, 2.5, 2.2, 0.4);
  }
  for (let i = 0; i < 9; i++) {                                // meandering crack networks
    const a = r() * Math.PI * 2;
    snake(R.g, px(-9 + r() * 18), r() * h, 14 + r() * 40, Math.cos(a), Math.sin(a), 6, 0.8 + r() * 0.5, 0.35 + r() * 0.45);
  }
  Bc.g.filter = 'blur(2px)';
  for (let i = 0; i < 10; i++) {                               // fluid drips, mostly where cars run
    const x = px(-7 + r() * 14), y = r() * h, rx = 2 + r() * 7, ry = 3 + r() * 16;
    for (const off of [-h, 0, h]) { Bc.g.fillStyle = `rgba(255,255,255,${0.25 + r() * 0.45})`; Bc.g.beginPath(); Bc.g.ellipse(x, y + off, rx, ry, 0, 0, 7); Bc.g.fill(); }
  }
  Bc.g.filter = 'none';
  const a = R.g.getImageData(0, 0, w, h).data, b = G.g.getImageData(0, 0, w, h).data, c = Bc.g.getImageData(0, 0, w, h).data;
  const out = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) { out[i * 4] = a[i * 4]; out[i * 4 + 1] = b[i * 4]; out[i * 4 + 2] = c[i * 4]; out[i * 4 + 3] = 255; }
  return dataTexture(out, w, h, { repeatS: false });
}

// Plain tarmac for the apron, pit road and service roads: 6 m tile.
function makeTarmac() {
  const s = 256, c = makeCanvas(s, s), g = c.getContext('2d'), r = lcg(29);
  g.fillStyle = '#6a6b6c'; g.fillRect(0, 0, s, s);
  grain(g, s, s, 34, 7);
  for (let i = 0; i < 900; i++) { g.fillStyle = `rgba(200,200,196,${0.1 + r() * 0.2})`; g.fillRect(r() * s, r() * s, 1, 1); }
  for (let i = 0; i < 8; i++) {
    const x = r() * s, y = r() * s, rad = 20 + r() * 40, gr = g.createRadialGradient(x, y, 0, x, y, rad);
    gr.addColorStop(0, `rgba(30,30,32,${0.08 + r() * 0.1})`); gr.addColorStop(1, 'rgba(30,30,32,0)');
    g.fillStyle = gr; g.fillRect(x - rad, y - rad, rad * 2, rad * 2);
  }
  return toTexture(c, { aniso: 8 });
}

// 6 m concrete tile, light so vertex colours set the tone.
function makeConcrete() {
  const s = 256, c = makeCanvas(s, s), g = c.getContext('2d'), r = lcg(23);
  g.fillStyle = '#e9e7e2'; g.fillRect(0, 0, s, s);
  for (let i = 0; i < 70; i++) {
    const x = r() * s, w = 4 + r() * 22, gr = g.createLinearGradient(x, 0, x + w, 0), a = 0.04 + r() * 0.09;
    gr.addColorStop(0, 'rgba(60,56,50,0)'); gr.addColorStop(0.5, `rgba(60,56,50,${a})`); gr.addColorStop(1, 'rgba(60,56,50,0)');
    g.fillStyle = gr; g.fillRect(x, 0, w, s);
  }
  grain(g, s, s, 22, 9);
  g.fillStyle = 'rgba(40,38,34,0.5)'; g.fillRect(0, 0, s, 2); g.fillRect(0, 0, 2, s);
  return toTexture(c);
}

// 16 m grass tile: two mowing stripes and blade noise.
function makeGrass() {
  const s = 512, c = makeCanvas(s, s), g = c.getContext('2d'), r = lcg(41);
  g.fillStyle = '#6d8949'; g.fillRect(0, 0, s, s);
  for (let i = 0; i < 60; i++) {
    const x = r() * s, y = r() * s, rad = 20 + r() * 70, gr = g.createRadialGradient(x, y, 0, x, y, rad), k = r() < 0.5;
    gr.addColorStop(0, k ? 'rgba(120,135,70,0.1)' : 'rgba(40,65,32,0.12)'); gr.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = gr; g.fillRect(x - rad, y - rad, rad * 2, rad * 2);
  }
  for (let i = 0; i < 9000; i++) {
    const v = r();
    g.fillStyle = v < 0.5 ? `rgba(30,55,22,${0.25 + r() * 0.3})` : `rgba(140,170,80,${0.15 + r() * 0.25})`;
    g.fillRect(r() * s, r() * s, 1, 2 + r() * 2);
  }
  grain(g, s, s, 18, 13);
  return toTexture(c, { aniso: 8 });
}

// Band along the face of the walls: 32.7 m of painted boards on white barrier. The steel
// tubes, panel joints, bolts, grime and tyre scuffs are drawn over it by the wall shader.
function makeWallBand() {
  const w = 2048, h = 128, c = makeCanvas(w, h), g = c.getContext('2d');
  const pm = w / 32.7;                                                            // pixels per metre
  g.fillStyle = '#efeee9'; g.fillRect(0, 0, w, h);
  const boards = [
    ['#1e3f86', '#ffffff', 'SWERVE'], ['#c7302a', '#ffffff', 'COLD DRINKS'], ['#f2c230', '#141414', 'TYRES'],
    ['#14181f', '#f2c230', 'FUEL STOP'], ['#2c7d4f', '#ffffff', 'RADIO 98'], ['#efefe9', '#c7302a', 'HOT LAPS'],
  ];
  g.textBaseline = 'middle'; g.textAlign = 'center';
  boards.forEach(([bg, fg, word], i) => {
    const x0 = (i * 5.45 + 0.6) * pm, bw = 4.25 * pm, y0 = 22, bh = h - 44;
    g.fillStyle = bg; g.fillRect(x0, y0, bw, bh);
    if (bg === '#efefe9') { g.strokeStyle = '#c7302a'; g.lineWidth = 4; g.strokeRect(x0 + 2, y0 + 2, bw - 4, bh - 4); }
    g.fillStyle = fg; g.font = `italic 900 ${bh * 0.62}px Helvetica, Arial, sans-serif`;
    g.fillText(word, x0 + bw / 2, y0 + bh / 2 + 2, bw - 24);
  });
  g.fillStyle = '#1e3f86'; g.fillRect(0, h - 16, w, 6);                           // stripe near the base
  g.fillStyle = '#c7302a'; g.fillRect(0, 8, w, 4);                                // pinstripe near the top
  grain(g, w, h, 8, 7);
  return toTexture(c, { repeatT: false, aniso: 8 });
}

// Facade atlas, 32 m wide. Top half (v 0.5..1): eight 4 m garage bays, 5 m tall.
// Bottom half (v 0..0.5): eight bays of office windows over three storeys.
function makeFacade() {
  const s = 512, r = lcg(67);
  const a = makeCanvas(s, s), ga = a.getContext('2d'), b = makeCanvas(s, s), gb = b.getContext('2d');
  ga.fillStyle = '#d9d6cf'; ga.fillRect(0, 0, s, s);
  gb.fillStyle = '#000'; gb.fillRect(0, 0, s, s);
  for (let i = 0; i < 8; i++) {                                                   // garages
    const x = i * 64, open = r() < 0.55;
    ga.fillStyle = ['#c8342a', '#2456a6', '#2c7d4f', '#e0a524', '#1d1f24', '#6b3fa0'][i % 6];
    ga.fillRect(x, 6, 64, 34);                                                    // team colour band
    ga.fillStyle = 'rgba(255,255,255,0.85)'; ga.fillRect(x + 14, 18, 36, 8);
    ga.fillStyle = '#6d6c69'; ga.fillRect(x + 4, 52, 56, 204);                    // door frame
    if (open) {
      const dh = 60 + r() * 50;
      ga.fillStyle = '#9a9a96'; ga.fillRect(x + 7, 55, 50, dh);                   // rolled-up door
      for (let k = 0; k < dh; k += 6) { ga.fillStyle = 'rgba(40,40,40,0.35)'; ga.fillRect(x + 7, 55 + k, 50, 1.5); }
      ga.fillStyle = '#25272b'; ga.fillRect(x + 7, 55 + dh, 50, 201 - dh);        // interior
      gb.fillStyle = r() < 0.7 ? 'rgb(255,236,200)' : 'rgb(220,232,255)'; gb.fillRect(x + 7, 55 + dh, 50, 201 - dh);
      gb.fillStyle = 'rgba(0,0,0,0.35)'; gb.fillRect(x + 7, 220, 50, 36);
    } else {
      ga.fillStyle = '#b4b5b2'; ga.fillRect(x + 7, 55, 50, 201);
      for (let k = 0; k < 201; k += 6) { ga.fillStyle = 'rgba(40,40,40,0.3)'; ga.fillRect(x + 7, 55 + k, 50, 1.5); }
    }
  }
  for (let f = 0; f < 3; f++) {                                                   // offices
    const y0 = 256 + f * 85;
    ga.fillStyle = 'rgba(96,90,82,0.5)'; ga.fillRect(0, y0, s, 3);
    for (let i = 0; i < 8; i++) {
      const x = i * 64 + 6, y = y0 + 16, ww = 52, hh = 52;
      const gr = ga.createLinearGradient(0, y, 0, y + hh), sky = 0.4 + r() * 0.6;
      gr.addColorStop(0, `rgb(${120 + sky * 50 | 0},${150 + sky * 50 | 0},${180 + sky * 50 | 0})`); gr.addColorStop(1, 'rgb(44,56,72)');
      ga.fillStyle = gr; ga.fillRect(x, y, ww, hh);
      ga.fillStyle = 'rgba(30,34,40,0.6)'; ga.fillRect(x + ww / 2 - 1, y, 2, hh);
      if (r() < 0.6) {
        const lum = 0.5 + r() * 0.5, warm = r() < 0.7;
        gb.fillStyle = warm ? `rgb(${255 * lum | 0},${214 * lum | 0},${150 * lum | 0})` : `rgb(${230 * lum | 0},${240 * lum | 0},${255 * lum | 0})`;
        gb.fillRect(x, y, ww, hh);
      }
    }
  }
  grain(ga, s, s, 12, 4);
  return { map: toTexture(a), lit: toTexture(b) };
}

// Sign atlas. All wording is generic and made up for this game.
const ATLAS = 1024;
const R_BANNER = [0, 0, 1024, 128];
const R_SF = [0, 128, 512, 128];
const R_LAP = [512, 128, 512, 128];
const R_PYLON = [0, 256, 256, 768];
const ADS = ['COLD DRINKS', 'TYRES', 'FUEL', 'TICKETS', 'GATE 3', 'PIT IN', 'PIT OUT', 'FOOD COURT', 'FIRST AID', 'PARKING', 'RADIO 98', 'SWERVE', 'GARAGE', 'MERCH', 'GATE 7', 'VIEW DECK', 'TRACK TOURS', 'HOT LAPS'];
const adRect = (i) => [256 + (i % 3) * 256, 256 + Math.floor(i / 3) * 128, 256, 128];
const ADS_TEAM = [1, 2, 10, 11, 12, 0, 17], ADS_GATE = [4, 14, 3, 7, 13, 8];
function makeSigns() {
  const s = ATLAS, c = makeCanvas(s, s), g = c.getContext('2d');
  g.fillStyle = '#101216'; g.fillRect(0, 0, s, s);
  g.textBaseline = 'middle'; g.textAlign = 'center';
  // banner
  g.fillStyle = '#183a80'; g.fillRect(0, 0, 1024, 128);
  g.fillStyle = '#d23a2c'; g.fillRect(0, 98, 1024, 14);
  g.fillStyle = '#ffffff'; g.fillRect(0, 112, 1024, 6);
  g.fillStyle = '#ffffff'; g.font = 'italic 900 78px Helvetica, Arial, sans-serif'; g.fillText('SWERVE SPEEDWAY', 512, 52);
  // start / finish board: chequered ends
  g.fillStyle = '#0b0b0c'; g.fillRect(0, 128, 512, 128);
  for (let i = 0; i < 4; i++) for (let k = 0; k < 4; k++) {
    g.fillStyle = (i + k) % 2 ? '#f2f2f2' : '#0b0b0c';
    g.fillRect(8 + i * 22, 148 + k * 22, 22, 22); g.fillRect(416 + i * 22, 148 + k * 22, 22, 22);
  }
  g.fillStyle = '#ffffff'; g.font = '800 46px Helvetica, Arial, sans-serif'; g.fillText('START', 256, 168); g.fillText('FINISH', 256, 218);
  // lap board, amber LED
  g.fillStyle = '#060606'; g.fillRect(512, 128, 512, 128);
  g.fillStyle = '#ffb21e'; g.font = '700 40px Courier New, monospace'; g.textAlign = 'left'; g.fillText('LAP', 540, 192);
  g.font = '700 92px Courier New, monospace'; g.fillText('01', 660, 196);
  g.fillStyle = '#ff4a2a'; g.font = '700 40px Courier New, monospace'; g.fillText('TO GO', 836, 170); g.fillStyle = '#ffb21e'; g.fillText('09', 860, 218);
  g.textAlign = 'center';
  // scoreboard pylon
  g.fillStyle = '#050608'; g.fillRect(0, 256, 256, 768);
  g.fillStyle = '#183a80'; g.fillRect(0, 256, 256, 96);
  g.fillStyle = '#ffffff'; g.font = 'italic 900 44px Helvetica, Arial, sans-serif'; g.fillText('SWERVE', 128, 304);
  const nums = ['07', '21', '3', '48', '12', '88', '5', '64', '19', '33'];
  g.font = '700 50px Courier New, monospace';
  for (let i = 0; i < 10; i++) {
    const y = 392 + i * 64;
    g.fillStyle = '#ffffff'; g.textAlign = 'left'; g.fillText(String(i + 1), 18, y);
    g.fillStyle = i === 0 ? '#ffd23a' : '#ffb21e'; g.textAlign = 'right'; g.fillText(nums[i], 236, y);
    g.fillStyle = 'rgba(255,178,30,0.18)'; g.fillRect(14, y + 26, 228, 2);
  }
  g.textAlign = 'center';
  // ads
  const pal = [['#c7302a', '#fff'], ['#f2c230', '#141414'], ['#14181f', '#f2c230'], ['#1e3f86', '#fff'], ['#2c7d4f', '#fff'], ['#efefe9', '#c7302a']];
  ADS.forEach((word, i) => {
    const [x, y, w, h] = adRect(i), [bg, fg] = pal[i % pal.length];
    g.fillStyle = '#f4f4f0'; g.fillRect(x + 2, y + 2, w - 4, h - 4);
    g.fillStyle = bg; g.fillRect(x + 8, y + 8, w - 16, h - 16);
    g.fillStyle = fg; g.font = `800 ${word.length > 8 ? 34 : 44}px Helvetica, Arial, sans-serif`;
    g.fillText(word, x + w / 2, y + h / 2 + 2, w - 28);
  });
  return toTexture(c, { repeatS: false, repeatT: false, aniso: 8 });
}
const atlasUV = (rect) => [rect[0] / ATLAS, 1 - (rect[1] + rect[3]) / ATLAS, (rect[0] + rect[2]) / ATLAS, 1 - rect[1] / ATLAS];

// Floodlight head front: a grid of lamp discs. Map and emissive map.
function makeLamps() {
  const w = 256, h = 128, c = makeCanvas(w, h), g = c.getContext('2d');
  g.fillStyle = '#1b1d21'; g.fillRect(0, 0, w, h);
  for (let i = 0; i < 6; i++) for (let k = 0; k < 3; k++) {
    const x = 22 + i * 42.4, y = 22 + k * 42, gr = g.createRadialGradient(x, y, 0, x, y, 18);
    gr.addColorStop(0, '#ffffff'); gr.addColorStop(0.6, '#e8eef6'); gr.addColorStop(1, '#5a6068');
    g.fillStyle = gr; g.beginPath(); g.arc(x, y, 17, 0, 7); g.fill();
  }
  return toTexture(c, { repeatT: false, aniso: 4 });
}

// Parking tile, 26 m (U) x 18 m (V): two rows of ten 2.6 m stalls and a 7 m aisle.
function makeParking() {
  const w = 512, h = 356, c = makeCanvas(w, h), g = c.getContext('2d'), pm = w / 26;
  g.fillStyle = '#5a5b5d'; g.fillRect(0, 0, w, h);
  grain(g, w, h, 30, 19);
  g.fillStyle = 'rgba(236,236,230,0.85)';
  for (let i = 0; i <= 10; i++) {
    const x = Math.min(w - 2, i * 2.6 * pm);
    g.fillRect(x - 1.5, 0, 3, 5.5 * pm); g.fillRect(x - 1.5, h - 5.5 * pm, 3, 5.5 * pm);
  }
  for (let x = 20; x < w; x += 60) { g.fillRect(x, h / 2 - 2, 30, 4); }          // aisle arrows' dashes
  return toTexture(c, { aniso: 8 });
}

// Paint atlas: left half a chequered strip (24 x 2 squares between thin white lines),
// right half solid white.
function makePaint() {
  const w = 1024, h = 128, c = makeCanvas(w, h), g = c.getContext('2d');
  g.fillStyle = '#f0f0ea'; g.fillRect(0, 0, w, h);
  const cw = 512 / 24;
  for (let i = 0; i < 24; i++) for (let k = 0; k < 2; k++) {
    g.fillStyle = (i + k) % 2 ? '#f0f0ea' : '#121212';
    g.fillRect(i * cw, 14 + k * 50, cw + 0.5, 50);
  }
  return toTexture(c, { repeatS: false, repeatT: false, aniso: 8 });
}

// Treeline silhouette, 2048 px = 160 m along the ring, 128 px = 24 m tall. Alpha is the canopy.
function makeTreeline() {
  const w = 2048, h = 128, c = makeCanvas(w, h), g = c.getContext('2d'), r = lcg(83), pm = w / 160;
  g.clearRect(0, 0, w, h);
  const greens = ['#24361c', '#2c4220', '#1f2f19', '#344a24', '#3b5228', '#2a3a1e'];
  const tree = (x, ht, wd, conifer) => {
    g.fillStyle = greens[(r() * greens.length) | 0];
    if (conifer) {
      g.beginPath(); g.moveTo(x - wd / 2, h); g.lineTo(x, h - ht * pm); g.lineTo(x + wd / 2, h); g.closePath(); g.fill();
    } else {
      const cy = h - ht * pm * 0.62, rad = wd / 2;
      for (let k = 0; k < 5; k++) { g.beginPath(); g.arc(x + (r() - 0.5) * rad, cy + (r() - 0.3) * rad * 0.8, rad * (0.55 + r() * 0.4), 0, 7); g.fill(); }
      g.fillRect(x - rad, cy, rad * 2, h - cy);
    }
    g.fillStyle = 'rgba(150,180,110,0.12)';                                      // sunlit tops
    g.fillRect(x - wd * 0.3, h - ht * pm, wd * 0.6, ht * pm * 0.25);
  };
  for (let pass = 0; pass < 2; pass++) {
    for (let x = -40; x < w + 40;) {
      const conifer = r() < 0.45, ht = pass === 0 ? 12 + r() * 10 : 7 + r() * 8, wd = (conifer ? 4 + r() * 3 : 6 + r() * 6) * pm;
      tree(x, ht, wd, conifer);
      if (x < 40) tree(x + w, ht, wd, conifer); else if (x > w - 40) tree(x - w, ht, wd, conifer);
      x += wd * (0.35 + r() * 0.5);
    }
  }
  g.fillStyle = '#1d2a16'; g.fillRect(0, h - 10, w, 10);
  return toTexture(c, { repeatT: false, aniso: 4 });
}

// Tangent-space ripple normals for the infield lake, from tileable value noise.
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

function makeGlow() {
  const s = 64, c = makeCanvas(s, s), g = c.getContext('2d');
  const gr = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
  gr.addColorStop(0, '#fff'); gr.addColorStop(0.12, '#d0d0d0'); gr.addColorStop(0.35, '#555'); gr.addColorStop(0.7, '#141414'); gr.addColorStop(1, '#000');
  g.fillStyle = gr; g.fillRect(0, 0, s, s);
  return toTexture(c, { repeatS: false, repeatT: false, aniso: 1, srgb: false });
}

// ---------------------------------------------------------------- materials

const GLOW_VERT = /* glsl */`
attribute vec4 color;
uniform float fogNear, fogFar;
varying vec3 vC;
varying vec2 vUv;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  // "normal" carries the billboard corner offset; z holds a minimum angular size factor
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

// Floodlight beams: a cone from each lamp head to its aim point, drawn additively from the
// inside (back faces, so it still shows with the camera inside it). The air they light is
// thickest looking through the middle of a cone and thin at its rim (|n.v| squared), bright
// near the lamp and gone before the cone meets the ground, so no edge shows where it does;
// faint on a clear night, stronger in rain (uGain), faded with distance like the glows.
const BEAM_VERT = /* glsl */`
uniform float fogNear, fogFar;
varying float vT, vF;
varying vec3 vN, vV;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  vT = uv.x; vN = normalMatrix * normal; vV = -mv.xyz;
  float f = 1.0 - clamp((-mv.z - fogNear) / (fogFar - fogNear), 0.0, 1.0);
  vF = f * f;
}`;
const BEAM_FRAG = /* glsl */`
uniform vec3 uCol;
uniform float uGain;
varying float vT, vF;
varying vec3 vN, vV;
void main() {
  float nv = abs(dot(normalize(vN), normalize(vV)));
  float along = smoothstep(0.0, 0.12, vT) * (1.0 - smoothstep(0.55, 1.0, vT)) / (0.3 + 2.4 * vT);
  float near = smoothstep(4.0, 30.0, length(vV));                 // a cone the camera is in or beside is mostly air it looks across
  gl_FragColor = vec4(uCol * (uGain * nv * nv * along * vF * near), 1.0);
}`;

// Most oval materials are three's own with code spliced in by onBeforeCompile (as on the
// highway): a world-position varying, aerial perspective (fog fades to the Sky's haze
// colour for that direction, before tone mapping, so the 'low' path agrees with the dome),
// and the floodlights. Shader cost follows the OV_Q define (0 low, 1 medium, 2 high).
const OV_VERT_PARS = /* glsl */`
varying vec3 vOvW;
varying vec2 vOvUv;
`;
const OV_VERT_MAIN = /* glsl */`
vec4 ovWp = vec4(transformed, 1.0);
#ifdef USE_INSTANCING
ovWp = instanceMatrix * ovWp;
#endif
vOvW = (modelMatrix * ovWp).xyz;
vOvUv = uv;
`;
const OV_FRAG_PARS = /* glsl */`
uniform vec3 uHzAway, uHzHor, uHzGlow, uHzCity, uSkyZen, uSunDirW, uFlood;
uniform vec4 uFP[${NFP}];
uniform vec4 uFH[${NFP}];
varying vec3 vOvW;
varying vec2 vOvUv;
${HAZE_GLSL}
vec3 ovHaze(vec3 d) { return hsHaze(d, uHzAway, uHzHor, uSunDirW, uHzGlow, uHzCity); }
float hsSq(float x) { return x * x; }
float hsHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
// Coverage of the band |x| < h over a pixel footprint w centred on d (a box filter):
// crisp lines up close that fade to their average coverage far away instead of shimmering.
float hsBox(float d, float h, float w) { return clamp((min(d + 0.5 * w, h) - max(d - 0.5 * w, -h)) / w, 0.0, 1.0); }
// A periodic line of width wd (in periods) at every integer of x, filtered the same way.
float ovLines(float x, float wd, float fw) {
  float cov = hsBox(abs(fract(x + 0.5) - 0.5), 0.5 * wd, fw);
  return mix(cov, wd, smoothstep(0.3, 0.9, fw));
}
// Floodlight pools (each tower's Gaussian around its aim point) and the wide, faint spill
// around them. Returns (pool, spill).
vec2 ovPools() {
  float pool = 0.0, spill = 0.0;
  for (int i = 0; i < ${NFP}; i++) {
    vec2 d = vOvW.xz - uFP[i].xy;
    float q = dot(d, d) * uFP[i].z;
    pool += uFP[i].w * exp(-q);
    spill += uFP[i].w * exp(-q * 0.1);
  }
  return vec2(min(pool, 1.5), min(spill, 1.5));
}
`;
// vColor.a says how much of the pool a surface takes (1 on the track, less on stands).
const FLOOD_FRAG = /* glsl */`
#ifdef USE_COLOR_ALPHA
  if (uFlood.r > 0.0) {
    vec2 pl = ovPools();
    totalEmissiveRadiance += diffuseColor.rgb * uFlood * (0.035 + pl.x * vColor.a + 0.16 * pl.y);
  }
#endif`;
// Photo-scanned detail (ovalkit.js), used as a brightness-neutral multiplier, photo / its mean
// albedo, as on the highway: the far mips average to the mean, so the detail fades out to
// exactly the procedural look. uOk is 0 until the files are in, and compiled out on low.
// uOkC1 layer 0 asphalt; uOkC5 0 patched asphalt, 1 dirt, 2 dry grass.
const KIT_GLSL = /* glsl */`
uniform sampler2DArray uOkC1, uOkN1, uOkO1, uOkC5, uOkN5, uOkO5;
uniform float uOk;
const vec3 KM_ASPH = vec3(0.2379, 0.2284, 0.2212), KM_PATCH = vec3(0.0519, 0.0449, 0.0414);
const vec3 KM_DIRT = vec3(0.126, 0.0857, 0.0492), KM_GRASS = vec3(0.4255, 0.3039, 0.2016);
float ovLum(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
// w: how much of the photo (over 1 raises its contrast), ch: how much of its hue
vec3 ovKitDet(vec3 c, vec3 mean, float w, float ch) {
  vec3 r = mix(vec3(ovLum(c) / ovLum(mean)), c / mean, ch);
  return max(mix(vec3(1.0), clamp(r, 0.0, 3.0), w), vec3(0.1));
}
vec2 ovKitN(vec3 n, float k) { return (n.xy * 2.0 - 1.0) * k; }
`;
// Weather (OvalWorld.wet and .rain, which main.js sets on every venue's world): uWet the
// water on the ground, uRain the rain falling now.
const WET_GLSL = /* glsl */`
uniform float uWet, uRain, uTime;
`;
const OV_FOG = /* glsl */`
#ifdef USE_FOG
outgoingLight = mix(outgoingLight, ovHaze(normalize(vOvW - cameraPosition)), smoothstep(fogNear, fogFar, vFogDepth));
#endif
`;

function ovPatch(mat, key, shared, { uniforms = {}, pars = '', frag = [], vert = [], flood = true, haze = true } = {}) {
  mat.defines = Object.assign({}, mat.defines || {}, { OV_Q: 2 });
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, shared, uniforms);
    sh.vertexShader = sh.vertexShader
      .replace('void main() {', OV_VERT_PARS + 'void main() {')
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\n' + OV_VERT_MAIN);
    for (const [a, b] of vert) sh.vertexShader = sh.vertexShader.replace(a, b);
    let f = sh.fragmentShader.replace('void main() {', OV_FRAG_PARS + pars + '\nvoid main() {');
    for (const [a, b] of frag) f = f.replace(a, b);
    if (flood) f = f.replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n' + FLOOD_FRAG);
    if (haze) f = f.replace('#include <opaque_fragment>', OV_FOG + '#include <opaque_fragment>').replace('#include <fog_fragment>', '');
    sh.fragmentShader = f;
  };
  mat.customProgramCacheKey = () => key;
  return mat;
}

// The racing surface, as a function of (lat, s) in metres. vColor.r is how far into a turn
// (curvature / turn curvature); the lap texture holds the rubbered-in groove (R), repairs
// (G), marbles (B) and skid marks (A), unique all the way round.
// What a shiny surface sees in direction d: the sky by direction, blurred by roughness,
// darker toward the horizon where walls and stands stand in the way.
const SKYRAD_PARS = /* glsl */`
vec3 ovSkyRad(vec3 d, float r) {
  vec3 hz = ovHaze(d);
  vec3 c = mix(hz, uSkyZen, smoothstep(0.0, 0.75, sqrt(max(d.y, 0.0))));
  c = mix(c, 0.5 * (hz + uSkyZen), r * r);
  return c * mix(0.2, 1.0, smoothstep(0.0, 0.4, d.y));
}
`;
const ROAD_PARS = SKYRAD_PARS + KIT_GLSL + WET_GLSL + /* glsl */`
uniform sampler2D uAgg, uLap, uCrk, uNoise;
float ovRough, ovFilm, ovWater;
vec2 ovN, ovRd;
// Rain landing on the wet track: expanding rings, one drop per cell at a time, each cell on
// its own clock (as on the highway). Returns the slope of the water surface (lat, along).
vec2 ovRipples(vec2 rd) {
  vec2 s = vec2(0.0);
#if OV_Q > 1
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
// The long glare a low sun or a floodlight draws on asphalt toward the viewer (as on the
// highway): a lobe narrow across the line of sight and stretched along it.
float hsStreak(vec3 L, vec3 N, vec3 V, float rough, float gloss) {
  vec3 H = normalize(L + V);
  vec3 f = V - N * dot(V, N);
  f *= inversesqrt(max(dot(f, f), 1e-6));
  vec3 s = cross(N, f);
  float nh = max(dot(N, H), 0.05);
  float hx = dot(H, s) / nh, hy = dot(H, f) / nh;
  float ax = 0.03 + 0.08 * rough, ay = 0.18 + 0.45 * rough;
  float lobe = exp(-(hx * hx / (ax * ax) + hy * hy / (ay * ay)));
  float nv = clamp(dot(N, V), 0.0, 1.0), q = 1.0 - nv, q2 = q * q;
  float F = 0.04 + 0.96 * q2 * q2 * q;
  return lobe * F * gloss * clamp(dot(N, L) * 6.0, 0.0, 1.0);
}
`;
const ROAD_MAIN = /* glsl */`
{
  float lat = (vOvUv.x - 0.5) * ${(2 * W).toFixed(3)}, s = vOvUv.y;
  vec2 rd = vec2(lat, s);
  ovRd = rd;
  vec2 fw = max(fwidth(rd), vec2(1e-4));
  vec4 m1 = texture2D(uNoise, rd * (1.0 / 96.0));
  vec4 m2 = texture2D(uNoise, vec2(lat * (1.0 / 40.0) + 0.37, s * (1.0 / 480.0)));
  vec4 d1 = texture2D(uAgg, rd * (1.0 / 2.4));
  vec4 lp = texture2D(uLap, vec2(vOvUv.x, s * uLapInv));
  vec4 ck = texture2D(uCrk, vec2(vOvUv.x, s * (1.0 / 48.0)));
  float agg = d1.r, rg = d1.g;
  vec2 nrm = (d1.ba - 0.5) * 2.0;
  vec3 kdet = vec3(0.62 + 0.76 * agg);
#if OV_Q > 0
  // the scanned asphalt (3.5 m tile: a finer race mix than the highway's 4.04 m; on high a
  // second, transposed sample at another scale so the tile never lines up with itself), its
  // contrast raised against its own local mean (the mip with 64 texels a tile, about 5 cm)
  // so the stones read at chase distance while the scan's larger stains stay faint
  vec2 pu = rd * (1.0 / 2.2), pdx = dFdx(pu), pdy = dFdy(pu);
  if (uOk > 0.5) {
    vec3 ka = vec3(rd * (1.0 / 3.5), 0.0);
    vec3 kc = texture(uOkC1, ka).rgb, ko = texture(uOkO1, ka).rgb;
    agg = ko.b; rg = mix(rg, ko.g, 0.75);
#if OV_Q > 1
    nrm = ovKitN(texture(uOkN1, ka).rgb, 1.6);
    vec3 ka2 = vec3(vec2(s, lat) * (1.0 / 2.71) + 0.31, 0.0);
    vec3 kn2 = texture(uOkN1, ka2).rgb, ko2 = texture(uOkO1, ka2).rgb;
    float k2 = 0.25 + 0.3 * m2.r;
    agg = mix(agg, ko2.b, k2); rg = mix(rg, ko2.g, k2); nrm = mix(nrm, ovKitN(kn2, 1.6).yx, k2);
#else
    nrm *= 0.6;
#endif
    vec3 kcl = textureLod(uOkC1, ka, log2(float(textureSize(uOkC1, 0).x)) - 6.0).rgb;
    kdet = ovKitDet(kc, kcl, 1.8, 0.5) * ovKitDet(kcl, KM_ASPH, 0.5, 0.3) * (0.85 + 0.15 * ko.r);
  }
#endif
#if OV_Q > 1
  if (uOk < 0.5) {
    vec4 d2 = texture2D(uAgg, vec2(s, lat) * (1.0 / 0.96) + 0.31);
    agg = mix(agg, d2.r, 0.35); rg = mix(rg, d2.g, 0.35); nrm = mix(nrm, (d2.ab - 0.5) * 2.0, 0.35);
    kdet = vec3(0.62 + 0.76 * agg);
  }
#endif
  vec3 alb = vec3(0.125, 0.123, 0.118) * (0.8 + 0.4 * m1.r) * (0.92 + 0.16 * m2.g);
  alb *= kdet;
  float rough = mix(0.96, rg, 0.5);
  // repairs: newer, darker binder, less worn (on medium and high the scanned patched asphalt)
  float pm = lp.g;
  alb *= 1.0 - pm * (0.12 + 0.14 * m1.g + 0.1 * (1.0 - agg)); rough = mix(rough, 0.9, pm * 0.5); nrm *= 1.0 - 0.45 * pm;
#if OV_Q > 0
  if (uOk > 0.5 && pm > 0.01) {
    vec3 pc_ = textureGrad(uOkC5, vec3(pu, 0.0), pdx, pdy).rgb, po_ = textureGrad(uOkO5, vec3(pu, 0.0), pdx, pdy).rgb;
    alb = mix(alb, alb * ovKitDet(pc_, KM_PATCH, 0.7, 0.25) / max(kdet, vec3(0.2)), pm * 0.85);
    rough = mix(rough, po_.g, pm * 0.5);
  }
#endif
  // the groove: rubber laid down by the cars, dark and polished
  float rub = clamp(lp.r * (0.85 + 0.45 * m1.b), 0.0, 1.0);
  alb *= 1.0 - 0.62 * rub;
  rough = mix(rough, 0.48, rub * 0.85); nrm *= 1.0 - 0.6 * rub;
  // skid marks: almost black, a little glossy
  float sk = lp.a;
  alb = mix(alb, vec3(0.016, 0.016, 0.018), sk * 0.88); rough = mix(rough, 0.42, sk); nrm *= 1.0 - 0.7 * sk;
  // crack sealant: thin glossy black runs
  float tar = max(ck.r * smoothstep(0.2, 0.5, m1.b + 0.15), ck.g * 0.5);
  alb = mix(alb, alb * 0.4 + 0.005, tar * 0.85); rough = mix(rough, 0.4, tar); nrm *= 1.0 - 0.8 * tar;
  // drips of oil and coolant
  float oil = ck.b * smoothstep(0.35, 0.7, m2.b);
  alb *= 1.0 - 0.35 * oil; rough -= 0.12 * oil;
  // marbles: rubber pellets thrown out of the groove (resolved up close, their average far
  // away), and light dust along both walls
  float mar = lp.b;
  vec2 pq = rd * vec2(24.0, 20.0), pc0 = floor(pq);
  float ph = hsHash(mod(pc0, 997.0)), pd = length(fract(pq) - 0.3 - 0.4 * vec2(ph, fract(ph * 7.3)));
  float pel = step(1.0 - mar * 0.4, fract(ph * 13.7)) * (1.0 - smoothstep(0.12, 0.22, pd));
  pel = mix(pel, mar * 0.4 * 0.12, smoothstep(0.012, 0.04, max(fw.x, fw.y)));
  alb = mix(alb, vec3(0.025, 0.025, 0.028), pel * 0.65);
  float dust = smoothstep(7.6, 9.2, abs(lat)) * (0.55 + 0.45 * m2.r) + mar * 0.2;
  alb = mix(alb, vec3(0.22, 0.2, 0.17), dust * 0.32);
  rough = mix(rough, 1.0, dust * 0.5);
  // paint: white along the wall, yellow along the inside, worn by the aggregate
  float wl = hsBox(lat + 8.55, 0.09, fw.x), yl = hsBox(lat - 8.45, 0.12, fw.x);
  float paint = clamp(wl + yl, 0.0, 1.0);
  float wear = smoothstep(0.1, 0.45, agg * 0.7 + m1.g * 0.5 + rg * 0.1 - 0.05);
  paint *= mix(1.0, wear, 0.6) * (1.0 - tar) * (1.0 - 0.6 * sk) * (1.0 - 0.7 * pel);
  vec3 pc = (lat > 0.0 ? vec3(0.7, 0.45, 0.05) : vec3(0.74, 0.74, 0.7)) * (0.85 + 0.15 * m1.r);
  alb = mix(alb, pc, paint); rough = mix(rough, 0.55, paint); nrm *= 1.0 - 0.6 * paint;
  // Wet: a film of water that the cars wipe off the groove first (it dries there first too),
  // and water standing where the banking drains it, along the inside of the track, and in
  // the dips (only where two unrelated noises agree). A dry track skips it all.
  ovFilm = 0.0; ovWater = 0.0;
  if (uWet > 0.0005) {
    vec4 m3 = texture2D(uNoise, vec2(lat * (1.0 / 7.3) + 0.61, s * (1.0 / 41.0)));
    float low = smoothstep(5.5, 9.0, lat);
    float dep = m1.a * 0.5 + m3.g * 0.36 + (1.0 - agg) * 0.08 + low * (0.16 + 0.22 * m2.b) - rub * 0.1;
    float lvl = 0.98 - 0.26 * sqrt(uWet);
    float film = smoothstep(0.06 + 0.3 * rub, 0.3 + 0.35 * rub, uWet * (0.85 + 0.3 * m2.r));
    float pud = smoothstep(lvl, lvl + 0.04, dep - (1.0 - agg) * 0.05) * smoothstep(0.35, 0.6, uWet);
    film = max(film, smoothstep(lvl - 0.12, lvl, dep) * smoothstep(0.3, 0.6, uWet));
    ovFilm = film; ovWater = pud;
    alb *= 1.0 - (0.34 * film + 0.22 * pud) * (1.0 - 0.5 * paint);
    rough = mix(rough, 0.14 + 0.1 * rg, film * 0.9);
    rough = mix(rough, 0.045, pud);
    nrm *= (1.0 - 0.65 * film) * (1.0 - 0.92 * pud);
#if OV_Q > 0
    // rain landing: rings close by, further off a stir that jumps ten times a second, faded
    // out before the pixels get large enough to shimmer
    float rf = uRain * film;
    if (rf > 0.002) {
      float fwm = max(fw.x, fw.y), nearR = 1.0 - smoothstep(0.006, 0.02, fwm);
      vec2 sj = vec2(hsHash(vec2(floor(uTime * 10.0), 1.3)), hsHash(vec2(floor(uTime * 10.0), 7.1)));
      vec4 stn = texture2D(uNoise, rd * 0.83 + sj);
      vec2 rp = nearR > 0.01 ? ovRipples(rd) * nearR : vec2(0.0);
      vec2 stir = (stn.ba - 0.5) * (1.0 - nearR) * (1.0 - smoothstep(0.05, 0.25, fwm));
      nrm += (rp * 0.8 + stir * 0.5) * rf * (0.12 + 0.88 * pud);
      rough += 0.05 * rf * (1.0 - pud);
    }
#endif
  }
  diffuseColor.rgb = alb;
  ovRough = clamp(rough, 0.03, 1.0);
  ovN = nrm;
}
`;
// Tangent frame from screen-space derivatives (lat across, s along).
const ROAD_NORMAL = /* glsl */`
{
  vec3 q0 = dFdx(-vViewPosition), q1 = dFdy(-vViewPosition);
  vec2 st0 = dFdx(ovRd), st1 = dFdy(ovRd);
  vec3 q1p = cross(q1, normal), q0p = cross(normal, q0);
  vec3 T = q1p * st0.x + q0p * st1.x, Bt = q1p * st0.y + q0p * st1.y;
  float det = max(dot(T, T), dot(Bt, Bt));
  float sc = det == 0.0 ? 0.0 : inversesqrt(det);
  normal = normalize(normal + (T * ovN.x + Bt * ovN.y) * sc * 0.6);
}
`;
// Floodlights on the track: the pools, and (medium and high) the glare each tower head
// draws on the asphalt toward the camera.
const ROAD_FLOOD = /* glsl */`
if (uFlood.r > 0.0) {
  vec2 pl = ovPools();
  vec3 fl = diffuseColor.rgb * (0.035 + pl.x + 0.16 * pl.y);
#if OV_Q > 0
  vec3 V = normalize(vViewPosition);
  float gl = 0.0;
  for (int i = 0; i < ${NFP}; i++) {
    vec3 Lw = uFH[i].xyz - vOvW;
    float d2 = dot(Lw, Lw);
    if (d2 < 90000.0) {
      vec3 L = normalize((viewMatrix * vec4(Lw, 0.0)).xyz);
      gl += hsStreak(L, normal, V, ovRough, 0.35 + 0.9 * max(ovFilm, ovWater)) * uFH[i].w * 4200.0 / (d2 + 900.0);
    }
  }
  fl += vec3(gl);
#endif
  totalEmissiveRadiance += uFlood * fl;
}
`;
const ROAD_LIGHTS = /* glsl */`
#if NUM_DIR_LIGHTS > 0
reflectedLight.directSpecular += directLight.color * hsStreak(directLight.direction, geometryNormal, geometryViewDir, material.roughness, 0.12 + 0.3 * (1.0 - material.roughness) + 0.5 * ovFilm);
#endif
`;
const SKY_RADIANCE = /* glsl */`
radiance += ovSkyRad(inverseTransformDirection(reflect(-geometryViewDir, geometryNormal), viewMatrix), material.roughness) * 0.7;
`;
// the track: a wet film and standing water mirror the sky more fully
const ROAD_RADIANCE = /* glsl */`
radiance += ovSkyRad(inverseTransformDirection(reflect(-geometryViewDir, geometryNormal), viewMatrix), material.roughness) * mix(0.7, 1.0, max(ovFilm, ovWater));
`;

// Walls: an energy-absorbing barrier of square steel tubes on foam, bolted in 6.1 m
// sections, with the boards painted on. u along the wall (repeats of uRW metres), v up the
// face; vColor.r tint, .g how far into a turn (scuffs gather there), .b 1 outer, 0 inner.
const WALL_MAIN = /* glsl */`
{
  vec4 tc = texture2D(map, vMapUv);
  float hgt = mix(${IWALL_H.toFixed(2)}, ${WALL_H.toFixed(2)}, vColor.b);
  float sm = vOvUv.x * uRW, hm = vOvUv.y * hgt, tau = vColor.g;
  vec2 fw = max(fwidth(vec2(sm, hm)), vec2(1e-4));
  vec3 c = tc.rgb * vColor.r;
  // steel tubes: four rows above a recessed foot, each a little rounded (lit from above)
  float ty = (hm - 0.12) / 0.22, tf = fract(ty);
  float inTubes = step(0.12, hm) * step(hm, 1.0);
  float seam = inTubes * ovLines(ty, 0.06, fw.y / 0.22);
  float tubeSh = mix(1.0, 0.9 + 0.16 * smoothstep(0.0, 0.7, tf) - 0.1 * smoothstep(0.75, 1.0, tf), inTubes * (1.0 - smoothstep(0.02, 0.06, fw.y)));
  c *= tubeSh * (1.0 - 0.6 * seam);
  c *= mix(0.42, 1.0, smoothstep(0.02, 0.13, hm));                       // dark foot: the gap under the tubes and grime
  // section joints and their bolts
  float jx = sm / 6.1;
  float joint = ovLines(jx, 0.004, fw.x / 6.1);
  float bx = abs(fract(jx + 0.5) - 0.5) * 6.1 - 0.12, by = (fract(ty) - 0.5) * 0.22;
  float bolt = inTubes * (1.0 - smoothstep(0.012, 0.022, length(vec2(bx, by)))) * (1.0 - smoothstep(0.004, 0.012, max(fw.x, fw.y)));
  c *= (1.0 - 0.75 * joint) * (1.0 - 0.5 * bolt);
  // tyre scuffs: black streaks where cars have brushed the wall, most of them in the turns
  vec2 sc = vec2(sm / 2.6, (hm - 0.14) / 0.075);
  vec2 ci = floor(sc);
  float hh = hsHash(mod(ci, 911.0));
  float dens = vColor.b * (0.05 + 0.32 * tau) + (1.0 - vColor.b) * 0.03;
  float x0 = fract(hh * 17.1) * 0.5, len = 0.25 + fract(hh * 31.7) * 0.75;
  float fx = fract(sc.x), fy = fract(sc.y);
  float scuff = step(1.0 - dens, fract(hh * 3.7)) * step(0.0, sc.y) * step(sc.y, 9.0)
    * smoothstep(x0, x0 + 0.08, fx) * (1.0 - smoothstep(x0 + len - 0.15, x0 + len, fx))
    * (1.0 - smoothstep(0.2, 0.5, abs(fy - 0.5))) * (0.45 + 0.55 * fract(hh * 5.3));
  scuff = mix(scuff, dens * 0.12, smoothstep(0.02, 0.08, fw.x));
  float smear = vColor.b * tau * smoothstep(0.2, 0.32, hm) * (1.0 - smoothstep(0.55, 0.7, hm)) * (0.25 + 0.2 * sin(sm * 0.37) * sin(sm * 0.11));
  c = mix(c, vec3(0.025), clamp(scuff * 0.85 + smear * 0.5, 0.0, 1.0));
  diffuseColor.rgb *= c;
}
`;
// Catch fence: diamond chain-link and four cables, drawn in the shader and filtered to
// their average coverage with distance, so it never shimmers. u along (uRF metres), v up.
const FENCE_MAIN = /* glsl */`
{
  float sm = vOvUv.x * uRF, hm = vOvUv.y * ${2.5.toFixed(2)};
  vec2 p = vec2(sm, hm) * (1.0 / 0.085);
  float a = p.x + p.y, b = p.x - p.y;
  float wa = ovLines(a, 0.075, fwidth(a)), wb = ovLines(b, 0.075, fwidth(b));
  float mesh = 1.0 - (1.0 - wa) * (1.0 - wb);
  float fwh = max(fwidth(hm), 1e-4);
  float cab = hsBox(hm - 0.06, 0.014, fwh) + hsBox(hm - 1.9, 0.014, fwh) + hsBox(hm - ${(FENCE_V - 0.05).toFixed(2)}, 0.014, fwh) + hsBox(hm - 5.2, 0.014, fwh);
  cab = clamp(cab, 0.0, 1.0);
  diffuseColor.rgb = mix(vec3(0.62, 0.64, 0.66), vec3(0.16, 0.17, 0.18), cab);
  diffuseColor.a = clamp(mesh * 0.9 + cab, 0.0, 1.0);
}
`;

// Grass: mowing stripes (filtered to their average far away), dry and lush patches, and
// bare earth where people walk. Stripes only on flat ground.
const GRASS_MAIN = /* glsl */`
#include <map_fragment>
{
  vec2 wp = vOvW.xz;
  float flatG = 1.0 - smoothstep(0.1, 0.4, vOvW.y);
  vec4 gn = texture2D(uNoise, wp * (1.0 / 170.0));
  vec4 gn2 = texture2D(uNoise, wp * (1.0 / 41.0) + 0.5);
  float px = wp.x * (1.0 / 7.5), pz = wp.y * (1.0 / 7.5);
  float sx = smoothstep(-0.3, 0.3, sin(px * 3.14159)), sz = smoothstep(-0.3, 0.3, sin(pz * 3.14159));
  sx = mix(sx, 0.5, smoothstep(0.4, 1.0, fwidth(px))); sz = mix(sz, 0.5, smoothstep(0.4, 1.0, fwidth(pz)));
  float mow = mix(sx, sz, 0.25);
  vec3 c = diffuseColor.rgb;
  float lum = dot(c, vec3(0.3, 0.55, 0.15));
  c = mix(c, vec3(lum), 0.22);
  float dr = smoothstep(0.5, 0.85, gn.r * 0.7 + gn2.g * 0.3);
  c = mix(c, vec3(0.46, 0.42, 0.27) * lum * 2.0, dr * 0.45);
  c *= mix(1.0, 0.86 + 0.24 * mow, flatG);
  float worn = smoothstep(0.74, 0.86, gn2.b) * flatG;
  vec3 dirt = vec3(0.19, 0.155, 0.11) * (0.8 + 0.4 * gn2.r);
#if OV_Q > 0
  // scanned dry grass through the turf (2 m), scanned dirt where it is worn through (2 m)
  if (uOk > 0.5) {
    vec2 gu = wp * 0.5;
    c *= ovKitDet(texture(uOkC5, vec3(gu, 2.0)).rgb, KM_GRASS, 0.45 + 0.4 * dr, 0.15);
    if (worn > 0.01) dirt *= ovKitDet(texture(uOkC5, vec3(gu * 1.13 + 0.4, 1.0)).rgb, KM_DIRT, 1.0, 0.5);
  }
#endif
  c = mix(c, dirt, worn * 0.55);
  diffuseColor.rgb = c;
}
`;

// Painted lines and the chequered strip: worn through to the asphalt in patches and
// along the tyre paths, a little dirty everywhere.
const PAINT_MAIN = /* glsl */`
#include <map_fragment>
{
  vec4 pn = texture2D(uNoise, vOvW.xz * 0.21), pn2 = texture2D(uNoise, vOvW.xz * 1.7 + 0.3);
  float wear = smoothstep(0.5, 0.78, pn.r * 0.55 + pn2.g * 0.55);
  diffuseColor.rgb = mix(diffuseColor.rgb * (0.86 + 0.14 * pn2.b), vec3(0.055, 0.054, 0.052), wear * 0.75);
}
`;

const TARMAC_MAIN = /* glsl */`
#include <map_fragment>
#if OV_Q > 0
if (uOk > 0.5) {
  vec3 ka = vec3(vOvW.xz * (1.0 / 4.04), 0.0);
  vec3 kc = texture(uOkC1, ka).rgb;
  diffuseColor.rgb *= ovKitDet(kc, KM_ASPH, 1.15, 0.3);
}
#endif
diffuseColor.rgb *= 1.0 - 0.36 * uWet;
`;
const TARMAC_RADIANCE = /* glsl */`
if (uWet > 0.0005) radiance += ovSkyRad(inverseTransformDirection(reflect(-geometryViewDir, geometryNormal), viewMatrix), material.roughness) * 0.8 * uWet;
`;
// Grandstands. Every row is two concrete faces (riser and tread) and one upright card for
// the fans, all drawn in the shader from (u, v) in metres: u along the row (each row starts
// at its own offset, so its seats hash differently), v up the riser, 10 + the depth into the
// tread, or the height on the card above the tread. Seats are 0.5 m, an aisle every 17th.
// vColor.rgb is the seats' plastic colour, vColor.a the floodlights' share.
// A fan is a few shapes (torso, head, hair or a cap, sometimes both arms up), each a signed
// distance turned into coverage over the pixel's footprint, so edges are smooth on high
// (alpha to coverage) and clean on the other tiers (cut at half); past about 6 cm a pixel
// the card fades to the crowd's average (a band of shirts, heads above), which does not
// shimmer. A Mexican wave goes round the stands every 50 s; camera flashes after dark.
const CROWD_PARS = /* glsl */`
uniform float uTime, uCrowdLit;
float ovA;
const float SEAT = 0.5;
vec3 ovShirt(float h) {
  float k = floor(h * 12.0);
  return k < 1.0 ? vec3(0.62, 0.6, 0.56) : k < 2.0 ? vec3(0.5, 0.05, 0.04) : k < 3.0 ? vec3(0.02, 0.06, 0.2) : k < 4.0 ? vec3(0.85, 0.78, 0.62)
    : k < 5.0 ? vec3(0.025, 0.025, 0.03) : k < 6.0 ? vec3(0.75, 0.37, 0.04) : k < 7.0 ? vec3(0.04, 0.2, 0.07) : k < 8.0 ? vec3(0.26, 0.03, 0.16)
    : k < 9.0 ? vec3(0.88, 0.88, 0.86) : k < 10.0 ? vec3(0.1, 0.27, 0.62) : k < 11.0 ? vec3(0.17, 0.18, 0.2) : vec3(0.85, 0.65, 0.05);
}
vec3 ovTeam(float h) {
  float k = floor(h * 5.0);
  return k < 1.0 ? vec3(0.5, 0.05, 0.04) : k < 2.0 ? vec3(0.02, 0.06, 0.2) : k < 3.0 ? vec3(0.75, 0.37, 0.04) : k < 4.0 ? vec3(0.03, 0.2, 0.08) : vec3(0.88, 0.88, 0.86);
}
float ovSeatHash(float si) { return hsHash(vec2(mod(si, 2048.0), floor(si / 2048.0) + 7.0)); }
// the wave's lift at this point of the stands (0..1)
float ovWave() {
  float p = fract(uTime / 50.0) * 2.5;                        // goes round in 20 s, then 30 s of rest
  float a = fract(atan(vOvW.z, vOvW.x) * 0.159155 + 0.5);
  float d = a - p;
  return p < 1.05 ? exp(-d * d * 2600.0) : 0.0;
}
float ovCov(float d, float px) { return clamp(0.5 - d / px, 0.0, 1.0); }
float ovRBox(vec2 p, vec2 b, float r) { vec2 q = abs(p) - b + r; return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r; }
float ovSeg(vec2 p, vec2 a, vec2 b, float r) { vec2 pa = p - a, ba = b - a; return length(pa - ba * clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0)) - r; }
`;
const PEOPLE_MAIN = /* glsl */`
{
  float u = vOvUv.x, v = vOvUv.y;
  float px = max(max(fwidth(u), fwidth(v)), 1e-4);
  float si = floor(u / SEAT), x = (fract(u / SEAT) - 0.5) * SEAT, h = ovSeatHash(si);
  float aisle = step(mod(si, 17.0), 0.5);
  float occ = step(h, 0.9) * (1.0 - aisle);
  float bh = hsHash(vec2(floor(u / 6.0), 3.1)), team = step(bh, 0.22) * step(fract(h * 31.7), 0.85);
  vec3 shirt = mix(ovShirt(fract(h * 23.3)), ovTeam(fract(bh * 9.1)), team);
  vec3 seatC = vColor.rgb;
  vec3 col = seatC;
  float a = 0.0;
  float t = smoothstep(0.03, 0.08, px);
  // most of a card is air: above the heads and round the empty seats; leave it early
  float st = step(fract(h * 13.1), 0.08), wv = 0.0;
  if (occ > 0.5) wv = ovWave();
  float rise = max(st, wv) * 0.3;
  float arms = max(step(fract(h * 7.7), 0.05), smoothstep(0.3, 0.8, wv));
  float topY = occ > 0.5 ? 1.25 + rise + 0.44 * arms : 0.82;
  if (t < 0.001 && (v > topY + px || v < 0.3 || (occ < 0.5 && aisle > 0.5))) discard;
  if (t < 0.999 && v < topY + px) {
    float xb = x - 0.02 * sin(uTime * (0.9 + h) + h * 40.0) * (0.3 + st) + (fract(h * 61.3) - 0.5) * 0.05;
    float bw = 0.16 + 0.05 * fract(h * 3.3), shY = 0.88 + 0.08 * fract(h * 5.1) + rise, hr = 0.095 + 0.012 * fract(h * 9.7);
    float hy = shY + hr + 0.07;
    // seen along the row a card is foreshortened while real people keep their depth: widen
    // them toward the whole seat, so a row seen from its end is a mass of people, not slivers
    float gz = smoothstep(0.6, 0.15, abs(dot(normalize(vNormal), normalize(vViewPosition))));
    bw = mix(bw, 0.25, gz); xb /= 1.0 + 0.9 * gz;
    float dS = ovRBox(vec2(x, v - 0.61), vec2(0.2, 0.19), 0.05);                         // seat back
    // torso narrowing from the shoulders to the waist, round shoulders, a neck, the head
    float tw = bw * mix(0.86, 1.0, smoothstep(0.35, shY - 0.1, v));
    float dT = ovRBox(vec2(xb * bw / tw, v - (0.3 + shY) * 0.5), vec2(bw, (shY - 0.3) * 0.5), 0.075);
    float dN = ovRBox(vec2(xb, v - shY - 0.04), vec2(0.045, 0.07), 0.02);
    float dH = length(vec2(xb, (v - hy) * 0.88)) - hr;
    float dA = 1e3;
#if OV_Q > 0
    if (arms > 0.5) dA = min(ovSeg(vec2(abs(xb), v), vec2(bw - 0.04, shY - 0.06), vec2(bw + 0.08, shY + 0.4), 0.04), 1e3);
#endif
    float cS = ovCov(dS, px) * (1.0 - aisle), cT = ovCov(dT, px) * occ, cH = ovCov(min(dH, dN), px) * occ, cA = ovCov(dA, px) * occ;
    vec3 skin = mix(vec3(0.6, 0.38, 0.25), vec3(0.16, 0.08, 0.045), fract(h * 41.3));
    float hs = fract(h * 17.9);
    vec3 hair = hs < 0.16 ? ovShirt(fract(h * 5.7)) * 0.85 : hs < 0.45 ? vec3(0.025, 0.02, 0.015) : hs < 0.7 ? vec3(0.1, 0.06, 0.03) : hs < 0.82 ? vec3(0.42, 0.3, 0.14) : hs < 0.92 ? vec3(0.35, 0.34, 0.32) : skin * 0.9;
    float top = gl_FrontFacing ? smoothstep(hy + hr * 0.1, hy + hr * 0.4, v + 0.03 * xb) : smoothstep(hy - hr * 0.75, hy - hr * 0.45, v);   // from behind: the back of the head
    vec3 headC = mix(skin, hair, top);
    // arms at the sides: a shaded fold a little in from each edge; the shirt lit from above
    float fold = hsBox(abs(xb) - (tw - 0.055), 0.012, px) * step(v, shY - 0.05);
    vec3 sc = shirt * mix(0.5, 1.0, smoothstep(0.3 + rise, shY, v)) * (1.0 - 0.35 * fold);
    col = mix(col, sc, cT);
    col = mix(col, mix(skin, shirt, step(v, shY + 0.12)), cA);
    col = mix(col, headC, cH);
    a = max(max(cS, cT), max(cH, cA));
  }
  if (t > 0.001) {
    // far: the crowd's average, a band of shirts with a fringe of heads, varying by block
    float fv = hsHash(vec2(floor(u / 1.5), 5.3)), blk = step(bh, 0.22);
    vec3 avg = mix(vec3(0.25, 0.2, 0.17) * (0.7 + 0.6 * fv), ovTeam(fract(bh * 9.1)) * 0.8, blk * 0.7);
    float aa = 1.0 - smoothstep(0.95, 1.22, v);
    col = mix(col, avg * mix(0.6, 1.0, smoothstep(0.3, 1.0, v)), t);
    a = mix(a, aa, t);
  }
  ovA = a;
  if (a < (OV_Q > 1 ? 0.02 : 0.5)) discard;
  diffuseColor.rgb = col;
}
`;
const PEOPLE_EMIT = /* glsl */`#include <emissivemap_fragment>
{
  totalEmissiveRadiance += diffuseColor.rgb * uCrowdLit;
  // camera flashes after dark: now and then a fan's phone or camera fires
  if (uCrowdLit > 0.01) {
    float si = floor(vOvUv.x / SEAT), fl = hsHash(vec2(mod(si, 2048.0) + floor(uTime * 7.0) * 0.37, 11.0));
    float x = (fract(vOvUv.x / SEAT) - 0.5) * SEAT;
    totalEmissiveRadiance += vec3(9.0, 9.0, 8.5) * step(0.9985, fl) * (1.0 - smoothstep(0.02, 0.05, length(vec2(x - 0.08, vOvUv.y - 1.05)))) * uCrowdLit * 14.0;
  }
}`;
// Risers and treads: concrete steps, the seat pans and, in front of each fan, their legs;
// a yellow nosing on the aisle steps.
const STEPS_MAIN = /* glsl */`
{
  float u = vOvUv.x, v = vOvUv.y, tread = step(9.5, v), d = v - 10.0;
  vec2 fw = max(fwidth(vec2(u, v)), vec2(1e-4));
  float px = max(fw.x, fw.y);
  float si = floor(u / SEAT), x = (fract(u / SEAT) - 0.5) * SEAT, h = ovSeatHash(si);
  float aisle = step(mod(si, 17.0), 0.5), occ = step(h, 0.9) * (1.0 - aisle);
  vec3 conc = vec3(0.2, 0.195, 0.185);
  vec3 col = conc * mix(0.7, 1.0, smoothstep(0.0, 0.45, v * (1.0 - tread) + tread));      // risers darker at the foot
  float near = 1.0 - smoothstep(0.03, 0.08, px);
  if (tread > 0.5) {
    float pan = hsBox(x, 0.2, fw.x) * hsBox(d - 0.47, 0.17, fw.y) * (1.0 - aisle);
    float legs = (hsBox(abs(x) - 0.08, 0.055, fw.x) * hsBox(d - 0.33, 0.29, fw.y)) * occ;
    vec3 pants = fract(h * 29.3) < 0.6 ? vec3(0.03, 0.04, 0.08) : vec3(0.12, 0.11, 0.1);
    col = mix(col, vColor.rgb, pan * near);
    col = mix(col, pants, legs * near);
    col *= mix(1.0, 0.55, smoothstep(0.3, 0.8, d) * mix(0.5, 1.0, occ));            // under the seats
    col = mix(col, vec3(0.7, 0.55, 0.05), aisle * hsBox(d - 0.03, 0.03, fw.y));
    // far: seats and legs at their average
    col = mix(col, mix(conc * 0.7, vColor.rgb * 0.5 + 0.02, 0.45), 1.0 - near);
  } else {
    col = mix(col, vec3(0.7, 0.55, 0.05), aisle * hsBox(v - 0.42, 0.03, fw.y));
  }
  diffuseColor.rgb = col;
}
`;
// Concrete, walls, grass: darker when wet (concrete most).
const WET_DARK = (k) => `#include <color_fragment>\ndiffuseColor.rgb *= 1.0 - ${k.toFixed(2)} * uWet;\n`;

function makeMaterials(tex, shared) {
  const flood = (mat, key, opts) => ovPatch(mat, key, shared, opts);
  const off = (mat, f) => { mat.polygonOffset = true; mat.polygonOffsetFactor = f; mat.polygonOffsetUnits = f * 2; return mat; };
  const m = {};
  m.road = flood(new THREE.MeshStandardMaterial({ roughness: 1, metalness: 0, vertexColors: true }), 'ov-road', {
    uniforms: { uAgg: { value: tex.agg }, uLap: { value: tex.lap }, uCrk: { value: tex.cracks }, uNoise: { value: tex.noise }, uLapInv: shared.uLapInv },
    pars: ROAD_PARS + 'uniform float uLapInv;\n',
    flood: false,
    frag: [
      ['#include <map_fragment>', ROAD_MAIN],
      ['#include <color_fragment>', ''],
      ['#include <roughnessmap_fragment>', 'float roughnessFactor = ovRough;'],
      ['#include <metalnessmap_fragment>', 'float metalnessFactor = 0.0;'],
      ['#include <normal_fragment_maps>', '#include <normal_fragment_maps>\n' + ROAD_NORMAL],
      ['#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n' + ROAD_FLOOD],
      ['#include <lights_fragment_begin>', '#include <lights_fragment_begin>\n' + ROAD_LIGHTS],
      ['#include <lights_fragment_maps>', '#include <lights_fragment_maps>\n' + ROAD_RADIANCE],
    ],
  });
  // apron, pit road, paddock and service roads: the canvas tarmac under the scanned asphalt
  // (world xz, 4.04 m), darker and glossier when wet
  const tarmac = (key) => flood(new THREE.MeshStandardMaterial({ map: tex.tarmac, roughness: 0.85, metalness: 0, vertexColors: true }), key, {
    pars: SKYRAD_PARS + KIT_GLSL + WET_GLSL,
    frag: [
      ['#include <map_fragment>', TARMAC_MAIN],
      ['#include <roughnessmap_fragment>', 'float roughnessFactor = mix(roughness, 0.22, uWet * 0.85);'],
      ['#include <lights_fragment_maps>', '#include <lights_fragment_maps>\n' + TARMAC_RADIANCE],
    ],
  });
  m.tarmac = tarmac('ov-tarmac');
  m.overlay = off(tarmac('ov-overlay'), -2);
  m.lot = off(flood(new THREE.MeshStandardMaterial({ map: tex.parking, roughness: 0.85, metalness: 0, vertexColors: true }), 'ov-lot'), -2);
  m.paint = off(flood(new THREE.MeshStandardMaterial({ map: tex.paint, roughness: 0.6, metalness: 0, vertexColors: true }), 'ov-paint', {
    uniforms: { uNoise: { value: tex.noise } }, pars: 'uniform sampler2D uNoise;\n',
    frag: [['#include <map_fragment>', PAINT_MAIN]],
  }), -3);
  m.wall = flood(new THREE.MeshLambertMaterial({ map: tex.wall, vertexColors: true }), 'ov-wall', {
    pars: 'uniform float uRW;\n' + WET_GLSL,
    frag: [['#include <map_fragment>', WALL_MAIN], ['#include <color_fragment>', 'diffuseColor.rgb *= 1.0 - 0.14 * uWet;']],
  });
  m.conc = flood(new THREE.MeshLambertMaterial({ map: tex.concrete, vertexColors: true }), 'ov-conc', {
    pars: WET_GLSL, frag: [['#include <color_fragment>', WET_DARK(0.3)]],
  });
  m.grass = flood(new THREE.MeshLambertMaterial({ map: tex.grass, vertexColors: true }), 'ov-grass', {
    uniforms: { uNoise: { value: tex.noise } }, pars: 'uniform sampler2D uNoise;\n' + KIT_GLSL + WET_GLSL,
    frag: [['#include <map_fragment>', GRASS_MAIN], ['#include <color_fragment>', WET_DARK(0.16)]],
  });
  // painted metal: vehicles, cabins, pit equipment
  m.metal = flood(new THREE.MeshStandardMaterial({ roughness: 0.42, metalness: 0.15, vertexColors: true }), 'ov-metal', {
    pars: SKYRAD_PARS,
    frag: [['#include <lights_fragment_maps>', '#include <lights_fragment_maps>\n' + SKY_RADIANCE]],
  });
  // the oval kit's pieces (ovalmodels.js): a role per vertex, two tints and a sign per placement
  const kitN = { value: new THREE.Vector3() };
  m.kit = flood(new THREE.MeshStandardMaterial({ roughness: 1, metalness: 0, vertexColors: true }), 'ov-kit', {
    uniforms: { uSigns: { value: tex.signs }, uKitN: kitN },
    pars: SKYRAD_PARS + KITM_PARS,
    vert: [['#include <common>', '#include <common>\n' + KITM_VERT_PARS], ['#include <color_vertex>', '#include <color_vertex>\n' + KITM_VERT]],
    frag: [
      ['#include <color_fragment>', '#include <color_fragment>\n' + KITM_COLOR],
      ['#include <roughnessmap_fragment>', 'float roughnessFactor = vKr.y;'],
      ['#include <metalnessmap_fragment>', 'float metalnessFactor = vKr.z;'],
      ['#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += kEm;'],
      ['#include <lights_fragment_maps>', '#include <lights_fragment_maps>\n' + SKY_RADIANCE],
    ],
  });
  m.kit.userData.n = kitN;
  // the code-built boxes the kit replaces (drawn on low, and until the kit is in)
  m.metalK = m.metal; m.concK = m.conc;
  m.water = off(flood(new THREE.MeshStandardMaterial({ color: 0x173238, roughness: 0.06, metalness: 0, normalMap: tex.waterN, normalScale: new THREE.Vector2(0.35, 0.35) }), 'ov-water', {
    pars: SKYRAD_PARS, flood: false,
    frag: [['#include <lights_fragment_maps>', '#include <lights_fragment_maps>\n' + SKY_RADIANCE]],
  }), -2);
  m.crowd = flood(new THREE.MeshLambertMaterial({ vertexColors: true }), 'ov-crowd', {
    pars: CROWD_PARS, frag: [['#include <map_fragment>', STEPS_MAIN], ['#include <color_fragment>', ''], ['#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += diffuseColor.rgb * uCrowdLit;']],
  });
  // the fans: cut out (alpha to coverage on high, where the scene is multisampled; see setQuality)
  m.people = flood(new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }), 'ov-people', {
    pars: CROWD_PARS,
    frag: [
      ['#include <map_fragment>', PEOPLE_MAIN], ['#include <color_fragment>', ''], ['#include <alphatest_fragment>', ''],
      ['#include <emissivemap_fragment>', PEOPLE_EMIT],
      ['#include <opaque_fragment>', '#include <opaque_fragment>\ngl_FragColor.a = ovA;'],
    ],
  });
  m.fence = flood(new THREE.MeshLambertMaterial({ vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide }), 'ov-fence', {
    pars: 'uniform float uRF;\n',
    frag: [['#include <map_fragment>', FENCE_MAIN]],
  });
  m.bldg = flood(new THREE.MeshLambertMaterial({ map: tex.facade, emissiveMap: tex.facadeLit, emissive: 0xffffff, emissiveIntensity: 0, vertexColors: true }), 'ov-bldg');
  m.sign = flood(new THREE.MeshLambertMaterial({ map: tex.signs, emissiveMap: tex.signs, emissive: 0xffffff, emissiveIntensity: 0, vertexColors: true }), 'ov-sign', { flood: false });
  m.led = flood(new THREE.MeshLambertMaterial({ map: tex.signs, emissiveMap: tex.signs, emissive: 0xffffff, emissiveIntensity: 0.5, vertexColors: true }), 'ov-led', { flood: false });
  m.lamp = flood(new THREE.MeshLambertMaterial({ map: tex.lamps, emissiveMap: tex.lamps, emissive: 0xffffff, emissiveIntensity: 0, vertexColors: true }), 'ov-lamp', { flood: false });
  m.hill = flood(new THREE.MeshLambertMaterial({ vertexColors: true }), 'ov-hill', { flood: false });
  m.treeline = flood(new THREE.MeshLambertMaterial({ map: tex.treeline, vertexColors: true, alphaTest: 0.4, alphaToCoverage: true }), 'ov-treeline', { flood: false });
  m.tree = flood(new THREE.MeshLambertMaterial({ vertexColors: true }), 'ov-tree', { flood: false });
  m.car = flood(new THREE.MeshLambertMaterial({ vertexColors: true }), 'ov-car', { flood: false });
  const glow = () => new THREE.ShaderMaterial({
    vertexShader: GLOW_VERT, fragmentShader: GLOW_FRAG,
    uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, { map: { value: null }, uGain: { value: 0 } }]),
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: true, toneMapped: false, side: THREE.DoubleSide,
  });
  m.glowN = glow(); m.glowN.uniforms.map.value = tex.glow;
  m.glowFar = glow(); m.glowFar.uniforms.map.value = tex.glow;
  m.beam = new THREE.ShaderMaterial({
    vertexShader: BEAM_VERT, fragmentShader: BEAM_FRAG,
    uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, { uCol: { value: new THREE.Color(0.95, 0.93, 0.88) }, uGain: { value: 0 } }]),
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: true, side: THREE.BackSide,
  });
  return m;
}


// Tree kit materials (trees.js), as the highway's (world.js makeTreeMaterials, which this
// follows; it is not exported): Lambert with the kit's leaf atlas and its normal map, both
// faces drawn with the kit's outward leaf normals never flipped, so a crown lights as soft
// clumps; the sun wraps round a card and comes through a leaf lit from behind; the crown's
// inner darkness, sway in the wind, darker when wet; levels of detail cross-faded by a
// screen-door pattern; alpha to coverage on high, an alpha test elsewhere. At night the
// floodlights' pools and spill light the plants near the track; a floor of sky light keeps a
// crown from going black.
const OT_VERT_PARS = /* glsl */`attribute vec4 tk, tkT, tkL;
uniform float uTime, uRain, uLodL, uLodB;
uniform vec3 uCamW;
uniform vec4 uLodR;
varying vec4 vTk;
varying vec3 vTkT;
varying vec2 vLod;
`;
const OT_LOD = /* glsl */`
vec3 hsIp = (modelMatrix * vec4(instanceMatrix[3].xyz, 1.0)).xyz;
vTk = tk; vTkT = tkT.rgb;
{
  float kd = tkT.a, d = distance(hsIp, uCamW);
  float R0 = mix(uLodR.x, uLodR.y, kd), R1 = mix(uLodR.z, uLodR.w, kd);
  float f0 = smoothstep(R0 * (1.0 - uLodB), R0 * (1.0 + uLodB), d), f1 = smoothstep(R1 * (1.0 - uLodB), R1 * (1.0 + uLodB), d);
  vLod = uLodL < 0.5 ? vec2(1.0, f0) : uLodL < 1.5 ? vec2(f0, f1) : vec2(f1, 0.0);
}
`;
const OT_SWAY = /* glsl */`
{
  float sw = tk.g, amp = 1.0 + 0.8 * uRain, ph = hsIp.x * 0.31 + hsIp.z * 0.17;
  transformed.x += sw * sw * 0.10 * amp * sin(uTime * 1.7 + ph);
  transformed.z += sw * sw * 0.07 * amp * sin(uTime * 1.3 + ph * 0.9 + 1.3);
  transformed += normal * (tk.b * sw * 0.03 * amp * sin(uTime * 6.0 + tk.a * 6.2832));
}
`;
const OT_CULL = '#include <project_vertex>\nif (vLod.x <= 0.0 || vLod.y >= 1.0) gl_Position = vec4(0.0, 0.0, 2.0, 1.0);';
const OT_IGN = 'float hsIGN(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }\n';
const OT_FRAG_PARS = WET_GLSL + /* glsl */`uniform float uNightK;
varying vec4 vTk;
varying vec3 vTkT;
varying vec2 vLod;
float hsA, hsTl;
` + OT_IGN;
const OT_LAMBERT = 'float hsLift, hsWrap, hsTrans;\nfloat hsLiftS(float sh) { return mix(sh, 1.0, hsLift); }\n' + THREE.ShaderChunk.lights_lambert_pars_fragment.replace(
  'float dotNL = saturate( dot( geometryNormal, directLight.direction ) );',
  'float hsNL = dot( geometryNormal, directLight.direction );\n  float dotNL = saturate( ( hsNL + hsWrap ) / ( 1.0 + hsWrap ) ) + hsTrans * saturate( - hsNL );');
const OT_LIGHTS = (() => {
  const c = THREE.ShaderChunk.lights_fragment_begin, line = c.split('\n').find((l) => l.includes('getShadow( directionalShadowMap'));
  return line ? c.replace(line, line.replace('? getShadow(', '? hsLiftS( getShadow(').replace(') : 1.0;', ') ) : 1.0;')) : c;
})();
const OT_ALPHA = /* glsl */`#include <map_fragment>
{
  vec2 tc = vMapUv * vec2(1024.0, 512.0), tx = dFdx(tc), ty = dFdy(tc);
  float mip = max(0.0, 0.5 * log2(max(max(dot(tx, tx), dot(ty, ty)), 1e-8)));
  vec3 gN = cross(dFdx(vOvW), dFdy(vOvW));
  float ef = abs(dot(gN, normalize(cameraPosition - vOvW))) / max(length(gN), 1e-12);
  float a = diffuseColor.a * (1.0 + 0.25 * mip) * mix(1.0, smoothstep(0.08, 0.25, ef), step(0.75, vTk.b));
#ifdef OT_A2C
  a = clamp((a - 0.5) / max(fwidth(a), 1e-4) + 0.5, 0.0, 1.0);
#else
  a = step(0.5, a);
#endif
  float hd = hsIGN(gl_FragCoord.xy);
  if (a < 0.01 || hd >= vLod.x || hd < vLod.y) discard;
  hsA = a; hsTl = 0.5;
}`;
const OT_COLOR = /* glsl */`
hsLift = 0.8 * (1.0 - vTk.r) * step(0.75, vTk.b); hsWrap = 0.5 * step(0.75, vTk.b); hsTrans = 0.0;
diffuseColor.rgb *= vTkT * mix(1.0, vTk.r, 0.75);
diffuseColor.rgb *= 1.0 - (0.2 + 0.1 * (1.0 - vTk.b)) * uWet;
`;
const OT_EMIT = /* glsl */`#include <emissivemap_fragment>
{
  vec3 nW = inverseTransformDirection(normal, viewMatrix);
  vec3 fill = mix(uSkyZen, uHzHor, 0.5) * 0.22 * (1.0 - uNightK) + vec3(0.065, 0.072, 0.095) * uNightK;
  totalEmissiveRadiance += diffuseColor.rgb * fill * (0.6 + 0.4 * max(nW.y, 0.0));
  if (uFlood.r > 0.0) {
    vec2 pl = ovPools();
    totalEmissiveRadiance += diffuseColor.rgb * uFlood * (0.03 + 0.5 * pl.x + 0.25 * pl.y) * (0.7 + 0.3 * vTk.r);
  }
}`;

function makeTreeMaterials(kit, shared, a2c) {
  const U = Object.assign({}, kit.uniforms);
  const defines = a2c ? { OT_A2C: 1 } : {};
  const common = (l) => ({
    uniforms: Object.assign({ uLodL: { value: l } }, U),
    pars: OT_FRAG_PARS, flood: false,
  });
  const lod = [0, 1].map((l) => ovPatch(Object.assign(new THREE.MeshLambertMaterial({
    map: kit.tex.albedo, normalMap: kit.tex.normal, side: THREE.DoubleSide, alphaTest: 0.5, alphaToCoverage: a2c,
  }), { defines: Object.assign({}, defines) }), 'ov-tree', shared, {
    ...common(l),
    vert: [
      ['void main() {', OT_VERT_PARS + 'void main() {'],
      ['#include <begin_vertex>', '#include <begin_vertex>\n' + OT_LOD + OT_SWAY],
      ['#include <project_vertex>', OT_CULL],
    ],
    frag: [
      ['#include <map_fragment>', OT_ALPHA],
      ['#include <color_fragment>', OT_COLOR],
      ['#include <alphatest_fragment>', ''],
      ['#include <normal_fragment_begin>', /* glsl */`
float faceDirection = 1.0;
vec3 normal = normalize(vNormal);
mat3 tbn = getTangentFrame(-vViewPosition, normal, vNormalMapUv);
vec3 nonPerturbedNormal = normal;`],
      ['#include <normal_fragment_maps>', /* glsl */`{
  vec4 nt = texture2D(normalMap, vNormalMapUv);
  hsTl = nt.a;
  hsTrans = 0.8 * hsTl * step(0.75, vTk.b);
  vec3 mapN = nt.xyz * 2.0 - 1.0;
  mapN.xy *= mix(1.0, 0.6, vTk.b);
  normal = normalize(tbn * mapN);
}`],
      ['#include <emissivemap_fragment>', OT_EMIT],
      ['#include <lights_lambert_pars_fragment>', OT_LAMBERT],
      ['#include <lights_fragment_begin>', OT_LIGHTS],
      ['#include <opaque_fragment>', '#include <opaque_fragment>\ngl_FragColor.a = hsA;'],
    ],
  }));
  const depth = [0, 1].map((l) => {
    const d = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
    d.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, shared, U, { uLodL: { value: l } });
      sh.vertexShader = sh.vertexShader.replace('void main() {', OT_VERT_PARS + 'void main() {')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\n' + OT_LOD + OT_SWAY)
        .replace('#include <project_vertex>', OT_CULL);
      sh.fragmentShader = sh.fragmentShader.replace('void main() {', 'varying vec2 vLod;\n' + OT_IGN + 'void main() {')
        .replace('#include <alphatest_fragment>', '#include <alphatest_fragment>\n{ float hd = hsIGN(gl_FragCoord.xy); if (hd >= vLod.x || hd < vLod.y) discard; }');
    };
    d.customProgramCacheKey = () => 'ov-tree-depth';
    return d;
  });
  const imp = ovPatch(Object.assign(new THREE.MeshLambertMaterial({
    map: kit.tex.imp, side: THREE.DoubleSide, alphaTest: 0.5, alphaToCoverage: a2c,
  }), { defines: Object.assign({}, defines) }), 'ov-tree-imp', shared, {
    ...common(2),
    vert: [
      ['void main() {', OT_VERT_PARS + 'attribute vec4 tkR, tkS;\nvoid main() {'],
      ['#include <beginnormal_vertex>', /* glsl */`#include <beginnormal_vertex>
vec3 hsFw = uCamW - (modelMatrix * vec4(instanceMatrix[3].xyz, 1.0)).xyz;
hsFw.y = 0.0; hsFw = normalize(hsFw + vec3(1e-4, 0.0, 0.0));
objectNormal = normalize(vec3(0.0, 0.9, 0.0) + hsFw * 0.35);`],
      ['#include <begin_vertex>', '#include <begin_vertex>\ntransformed = vec3(hsFw.z, 0.0, -hsFw.x) * (position.x * tkS.x) + vec3(0.0, position.y * tkS.y + tkS.z, 0.0);\n' + OT_LOD],
      ['#include <uv_vertex>', '#include <uv_vertex>\nvMapUv = tkR.xy + uv * tkR.zw;'],
      ['#include <project_vertex>', OT_CULL],
    ],
    frag: [
      ['#include <map_fragment>', OT_ALPHA],
      ['#include <color_fragment>', OT_COLOR],
      ['#include <alphatest_fragment>', ''],
      ['#include <emissivemap_fragment>', OT_EMIT],
      ['#include <lights_lambert_pars_fragment>', OT_LAMBERT],
      ['#include <opaque_fragment>', '#include <opaque_fragment>\ngl_FragColor.a = hsA;'],
    ],
  });
  return { lod, depth, imp, all: [...lod, ...depth, imp] };
}

// The oval kit's material (ovalmodels.js): vKr = (role, roughness, metalness) per vertex;
// per placement vT1 (tint, seed), vT2 (second tint, or a second sign's rect), vR (sign rect
// in the sign atlas). uKitN: sign glow, lamp glow, lit windows (set by night in update()).
const KITM_VERT_PARS = /* glsl */`
attribute vec3 kr;
attribute vec4 aT1, aT2, aR;
varying vec3 vKr;
varying vec4 vT1, vT2, vR;
`;
const KITM_VERT = /* glsl */`
vKr = kr; vT1 = aT1; vT2 = aT2; vR = aR;
`;
const KITM_PARS = /* glsl */`
uniform sampler2D uSigns;
uniform vec3 uKitN;
varying vec3 vKr;
varying vec4 vT1, vT2, vR;
`;
const KITM_COLOR = /* glsl */`
float kRole = floor(vKr.x + 0.5);
vec3 kEm = vec3(0.0);
if (kRole == 1.0) diffuseColor.rgb *= vT1.rgb;
else if (kRole == 2.0) diffuseColor.rgb *= vT2.rgb;
else if (kRole == 5.0 || kRole == 7.0) {
  vec4 rc = kRole == 5.0 ? vR : vT2;
  vec3 sg = texture2D(uSigns, mix(rc.xy, rc.zw, clamp(vOvUv, 0.0, 1.0))).rgb;
  diffuseColor.rgb *= sg;
  kEm = sg * uKitN.x;
} else if (kRole == 6.0) kEm = diffuseColor.rgb * uKitN.y;
else if (kRole == 4.0) {
  // lit from inside after dark: whole vehicles, storey by storey on the stands
  float lit = step(fract(sin(vT1.w * 91.7 + floor(vOvW.y / 3.5) * 7.13) * 43758.5453), 0.62);
  kEm = vec3(1.0, 0.74, 0.46) * (lit * uKitN.z);
}
`;

// Which materials cast and receive shadows, and which are split into quadrants.
const KINDS = {
  road:   { recv: true, split: true },
  tarmac: { recv: true, split: true },
  overlay:{ recv: true },
  lot:    { recv: true },
  paint:  { recv: true },
  wall:   { cast: true, recv: true, split: true },
  conc:   { cast: true, recv: true, split: true },
  grass:  { recv: true, split: true },
  metal:  { cast: true, recv: true, split: true },
  metalK: { cast: true, recv: true },
  concK:  { cast: true, recv: true },
  water:  { recv: true },
  crowd:  { cast: false, recv: true, split: true },
  people: { recv: true, split: true },
  fence:  { split: true, order: 2 },
  bldg:   { cast: true, recv: true },
  sign:   { cast: true, recv: true },
  led:    { cast: true },
  lamp:   {},
  glowN:  { glow: true },
  glowFar:{ glow: true },
  beam:   { glow: true },
};

// ---------------------------------------------------------------- geometry writer
// Module-level state as in world.js: the geometry being written and per-corner colours.

class Geo {
  constructor() { this.p = []; this.n = []; this.c = []; this.u = []; this.i = []; this.nv = 0; }
}
let B = null;
const QC = new Float32Array(16);
function col(r, g, b, a = 0) { for (let i = 0; i < 16; i += 4) { QC[i] = r; QC[i + 1] = g; QC[i + 2] = b; QC[i + 3] = a; } }
function col3(c, a = 0, k = 1) { col(c[0] * k, c[1] * k, c[2] * k, a); }
function colc(i, r, g, b, a) { i *= 4; QC[i] = r; QC[i + 1] = g; QC[i + 2] = b; QC[i + 3] = a; }

function put(x, y, z, nx, ny, nz, u, v, ci) {
  const g = B, c = ci * 4;
  g.p.push(x, y, z); g.n.push(nx, ny, nz); g.c.push(QC[c], QC[c + 1], QC[c + 2], QC[c + 3]); g.u.push(u, v);
  return g.nv++;
}

// Flat quad p0..p3; (hx,hy,hz) only says which side is the front.
// UVs: p0(u0,v0) p1(u1,v0) p2(u1,v1) p3(u0,v1).
function quad(x0, y0, z0, x1, y1, z1, x2, y2, z2, x3, y3, z3, hx, hy, hz, u0, v0, u1, v1) {
  let ax = x1 - x0, ay = y1 - y0, az = z1 - z0, bx = x3 - x0, by = y3 - y0, bz = z3 - z0;
  let gx = ay * bz - az * by, gy = az * bx - ax * bz, gz = ax * by - ay * bx;
  let l = gx * gx + gy * gy + gz * gz;
  if (l < 1e-12) {
    if (ax * ax + ay * ay + az * az < 1e-12) { ax = x2 - x0; ay = y2 - y0; az = z2 - z0; }
    else { bx = x2 - x0; by = y2 - y0; bz = z2 - z0; }
    gx = ay * bz - az * by; gy = az * bx - ax * bz; gz = ax * by - ay * bx;
    l = gx * gx + gy * gy + gz * gz;
    if (l < 1e-12) return;
  }
  l = 1 / Math.sqrt(l); gx *= l; gy *= l; gz *= l;
  let flip = false;
  if (gx * hx + gy * hy + gz * hz < 0) { flip = true; gx = -gx; gy = -gy; gz = -gz; }
  const n = put(x0, y0, z0, gx, gy, gz, u0, v0, 0);
  put(x1, y1, z1, gx, gy, gz, u1, v0, 1);
  put(x2, y2, z2, gx, gy, gz, u1, v1, 2);
  put(x3, y3, z3, gx, gy, gz, u0, v1, 3);
  if (flip) B.i.push(n, n + 2, n + 1, n, n + 3, n + 2);
  else B.i.push(n, n + 1, n + 2, n, n + 2, n + 3);
}

function tri(x0, y0, z0, x1, y1, z1, x2, y2, z2, hx, hy, hz, u0, v0, u1, v1, u2, v2) {
  const ax = x1 - x0, ay = y1 - y0, az = z1 - z0, bx = x2 - x0, by = y2 - y0, bz = z2 - z0;
  let gx = ay * bz - az * by, gy = az * bx - ax * bz, gz = ax * by - ay * bx;
  let l = gx * gx + gy * gy + gz * gz;
  if (l < 1e-12) return;
  l = 1 / Math.sqrt(l); gx *= l; gy *= l; gz *= l;
  const flip = gx * hx + gy * hy + gz * hz < 0;
  if (flip) { gx = -gx; gy = -gy; gz = -gz; }
  const n = put(x0, y0, z0, gx, gy, gz, u0, v0, 0);
  put(x1, y1, z1, gx, gy, gz, u1, v1, 1);
  put(x2, y2, z2, gx, gy, gz, u2, v2, 2);
  if (flip) B.i.push(n, n + 2, n + 1); else B.i.push(n, n + 1, n + 2);
}

// Glow quads: the normal slot must stay zero (it is the billboard offset).
function gquad(x0, y0, z0, x1, y1, z1, x2, y2, z2, x3, y3, z3) {
  const n = put(x0, y0, z0, 0, 0, 0, 0, 0, 0);
  put(x1, y1, z1, 0, 0, 0, 1, 0, 1); put(x2, y2, z2, 0, 0, 0, 1, 1, 2); put(x3, y3, z3, 0, 0, 0, 0, 1, 3);
  B.i.push(n, n + 1, n + 2, n, n + 2, n + 3);
}
// Camera-facing glow. k is the minimum angular size factor.
function sprite(x, y, z, size, r, g, b, k) {
  const h = size / 2;
  col(r, g, b, 1);
  const n = put(x, y, z, -h, -h, k, 0, 0, 0);
  put(x, y, z, h, -h, k, 1, 0, 0); put(x, y, z, h, h, k, 1, 1, 0); put(x, y, z, -h, h, k, 0, 1, 0);
  B.i.push(n, n + 1, n + 2, n, n + 2, n + 3);
}
// Pool of light lying on flat ground.
function decal(x, y, z, rad, r, g, b) {
  col(r, g, b, 1);
  gquad(x - rad, y, z - rad, x + rad, y, z - rad, x + rad, y, z + rad, x - rad, y, z + rad);
}

// Box with yaw (local z along heading `yaw`). su/sv: metres per texture repeat. flags: 1 top, 2 bottom.
function box(cx, y0, cz, sx, sy, sz, yaw, su = 6, sv = 6, flags = 1) {
  const c = Math.cos(yaw), s = Math.sin(yaw), hx = sx / 2, hz = sz / 2, y1 = y0 + sy;
  const ax = hx * c, az = -hx * s, bx = hz * s, bz = hz * c;
  const x0 = cx - ax - bx, z0 = cz - az - bz, x1 = cx + ax - bx, z1 = cz + az - bz;
  const x2 = cx + ax + bx, z2 = cz + az + bz, x3 = cx - ax + bx, z3 = cz - az + bz;
  const v1 = sy / sv, uw = sx / su, ud = sz / su;
  quad(x0, y0, z0, x1, y0, z1, x1, y1, z1, x0, y1, z0, -s, 0, -c, 0, 0, uw, v1);
  quad(x1, y0, z1, x2, y0, z2, x2, y1, z2, x1, y1, z1, c, 0, -s, 0.31, 0, 0.31 + ud, v1);
  quad(x2, y0, z2, x3, y0, z3, x3, y1, z3, x2, y1, z2, s, 0, c, 0.62, 0, 0.62 + uw, v1);
  quad(x3, y0, z3, x0, y0, z0, x0, y1, z0, x3, y1, z3, -c, 0, s, 0.93, 0, 0.93 + ud, v1);
  if (flags & 1) quad(x0, y1, z0, x1, y1, z1, x2, y1, z2, x3, y1, z3, 0, 1, 0, 0, 0, uw, ud);
  if (flags & 2) quad(x0, y0, z0, x1, y0, z1, x2, y0, z2, x3, y0, z3, 0, -1, 0, 0, 0, uw, ud);
}

// Four-sided prism from p0 to p1; wa, wb half sizes, `taper` scales them at p1.
function beam(x0, y0, z0, x1, y1, z1, wa, wb, taper = 1) {
  let dx = x1 - x0, dy = y1 - y0, dz = z1 - z0;
  const len = Math.hypot(dx, dy, dz);
  if (len < 1e-4) return;
  dx /= len; dy /= len; dz /= len;
  let ax, ay, az;
  if (dy > 0.9 || dy < -0.9) { ax = 0; ay = dz; az = -dy; } else { ax = -dz; ay = 0; az = dx; }
  const l = 1 / Math.hypot(ax, ay, az); ax *= l; ay *= l; az *= l;
  const bx = dy * az - dz * ay, by = dz * ax - dx * az, bz = dx * ay - dy * ax;
  const wa1 = wa * taper, wb1 = wb * taper, ul = len / 6;
  for (let k = 0; k < 4; k++) {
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

// Vertical sign panel centred at (cx,cy,cz) facing horizontal unit direction (fx,fz).
function panel(cx, cy, cz, fx, fz, w, h, uv) {
  const rx = fz * w / 2, rz = -fx * w / 2, hh = h / 2;     // R = up x F points to the viewer's right
  quad(cx - rx, cy - hh, cz - rz, cx + rx, cy - hh, cz + rz, cx + rx, cy + hh, cz + rz, cx - rx, cy + hh, cz - rz,
    fx, 0, fz, uv[0], uv[1], uv[2], uv[3]);
}

const _a = { x: 0, y: 0, z: 0, heading: 0, bank: 0 };
const _cam = new THREE.Vector3();
const _b = { x: 0, y: 0, z: 0, heading: 0, bank: 0 };

// ---------------------------------------------------------------- OvalWorld

export class OvalWorld {
  constructor({ scene, quality = 'high' }) {
    this.scene = scene;
    this.laneCount = LANES;
    this.laneWidth = LANE_W;
    this.wallOffset = W;
    this.startS = 0;
    this._zone = Object.freeze({ id: 'oval', tunnel: false, index: 0, start: -Infinity, end: Infinity });

    this._buildCenterline();

    const fac = makeFacade();
    this._tex = {
      agg: makeAggregate(), lap: this._makeLap(), cracks: makeCracks(), noise: noiseTexture(),
      tarmac: makeTarmac(), concrete: makeConcrete(), grass: makeGrass(),
      wall: makeWallBand(), facade: fac.map, facadeLit: fac.lit, signs: makeSigns(), lamps: makeLamps(),
      parking: makeParking(), paint: makePaint(), glow: makeGlow(), treeline: makeTreeline(), waterN: makeWaterNormal(),
    };
    const fp = [], fh = [];
    for (let i = 0; i < NFP; i++) { fp.push(new THREE.Vector4(1e5, 1e5, 1e-4, 0)); fh.push(new THREE.Vector4(1e5, -1e5, 1e5, 0)); }
    const C = () => ({ value: new THREE.Color(0, 0, 0) });
    this._shared = {
      uFlood: C(), uFP: { value: fp }, uFH: { value: fh },
      uHzAway: C(), uHzHor: C(), uHzGlow: C(), uHzCity: C(), uSkyZen: C(), uSunDirW: { value: new THREE.Vector3(0, 1, 0) },
      uLapInv: { value: 1 / this.lapLength }, uRW: { value: 32.7 }, uRF: { value: 2.5 },
      uWet: { value: 0 }, uRain: { value: 0 }, uTime: { value: 0 }, uCrowdLit: { value: 0 }, uNightK: { value: 0 },
      ...ovalKitUniforms(),
    };
    this.wet = 0; this.rain = 0; this._time = 0;
    this._kitState = 0;                 // 0 not asked for, 1 loading, 2 in, -1 failed
    this._treeState = 0; this._treeKit = null; this._treeMats = null;   // the same for the tree kit
    this._nfp = 0;
    this._mat = makeMaterials(this._tex, this._shared);
    this._ml = new ModelList();         // the model kit's placements, filled by the build
    this._models = null; this._modelState = 0;   // 0 not asked for, 1 loading, 2 in, -1 failed
    this._oldK = [];                    // the code-built boxes the kit replaces

    this.group = new THREE.Group();
    this.group.matrixAutoUpdate = false;
    scene.add(this.group);
    this._geos = {};                    // key -> [geo per quadrant]
    this._meshes = [];
    this._q = QUALITY.high;
    this.quality = 'high';
    this._night = 0;
    this._stats = { buildMs: 0, meshes: 0, triangles: 0 };

    const t0 = performance.now();
    this._buildRings();
    this._buildTrack();
    this._buildOutside();
    this._buildInfield();
    this._buildLake();
    this._buildStands();
    this._buildLights();
    this._buildGantryAndPylon();
    this._buildParking();
    this._finishMeshes();
    this._buildTrees();
    this._buildCars();
    this._buildHills();
    this._stats.buildMs = performance.now() - t0;

    this.setQuality(quality);
  }

  // ------------------------------------------------------------ track space (same names as World)

  centerX() { return 0; }
  height() { return 0; }
  heading() { return 0; }
  grade() { return 0; }
  laneOffset(i) { return (i - 1.5) * LANE_W; }
  zoneAt() { return this._zone; }
  laneClosed() { return false; }
  collideProps() { return 0; }
  get viewDistance() { return this._q.view; }

  // ------------------------------------------------------------ the oval

  _segIndex(u) {
    const s0 = this._sS0;
    for (let i = s0.length - 1; i > 0; i--) if (u >= s0[i]) return i;
    return 0;
  }
  _wrap(s) {
    const L = this.lapLength;
    let u = s - Math.floor(s / L) * L;
    if (u >= L) u -= L;
    if (u < 0) u = 0;
    return u;
  }

  // 1 / radius, positive turning left. Wraps every lap.
  curvature(s) {
    const u = this._wrap(s), i = this._segIndex(u), t = (u - this._sS0[i]) / this._sLen[i];
    return this._sK0[i] + (this._sK1[i] - this._sK0[i]) * t;
  }

  // Radians, positive with the inside (+lat) lower.
  banking(s) {
    const u = this._wrap(s), i = this._segIndex(u), t = (u - this._sS0[i]) / this._sLen[i];
    return this._sB0[i] + (this._sB1[i] - this._sB0[i]) * t;
  }

  // World position, yaw and bank of a track-space point. The heading is continuous
  // in s (it gains 2*pi every lap). The surface is a plane across the track tilted by
  // the banking: lat is measured along it, and the inside wall's foot stays at y = 0.
  toWorld(s, lat, out) {
    const L = this.lapLength, q = Math.floor(s / L);
    let u = s - q * L;
    if (u < 0) u = 0;
    let f = u * this._invStep, i = f | 0;
    if (i >= this._n) i = this._n - 1;
    f -= i;
    const X = this._tx, Z = this._tz, H = this._th, Bk = this._tb;
    const x = X[i] + (X[i + 1] - X[i]) * f, z = Z[i] + (Z[i + 1] - Z[i]) * f;
    const h = H[i] + (H[i + 1] - H[i]) * f, b = Bk[i] + (Bk[i + 1] - Bk[i]) * f;
    const d = lat * Math.cos(b);
    out.x = x + Math.cos(h) * d;
    out.z = z - Math.sin(h) * d;
    out.y = (W - lat) * Math.sin(b);
    out.heading = h + q * TWO_PI;
    out.bank = b;
    return out;
  }

  // Analytic heading at u in [0, L), from the piecewise linear curvature.
  _theta(u) {
    const i = this._segIndex(u), t = u - this._sS0[i], len = this._sLen[i];
    return this._sH0[i] + this._sK0[i] * t + (this._sK1[i] - this._sK0[i]) * t * t / (2 * len);
  }

  _setSegments(main, back) {
    const kc = 1 / R_TURN, arc = Math.PI * R_TURN - RAMP, B0 = BANK_STRAIGHT, B1 = BANK_TURN;
    const list = [
      [main / 2, 0, 0, B0, B0],
      [RAMP, 0, kc, B0, B1], [arc, kc, kc, B1, B1], [RAMP, kc, 0, B1, B0],
      [back, 0, 0, B0, B0],
      [RAMP, 0, kc, B0, B1], [arc, kc, kc, B1, B1], [RAMP, kc, 0, B1, B0],
      [main / 2, 0, 0, B0, B0],
    ];
    const n = list.length;
    this._sS0 = new Float64Array(n); this._sLen = new Float64Array(n); this._sK0 = new Float64Array(n); this._sK1 = new Float64Array(n);
    this._sB0 = new Float64Array(n); this._sB1 = new Float64Array(n); this._sH0 = new Float64Array(n);
    let s = 0, h = 0;
    for (let i = 0; i < n; i++) {
      const [len, k0, k1, b0, b1] = list[i];
      this._sS0[i] = s; this._sLen[i] = len; this._sK0[i] = k0; this._sK1[i] = k1; this._sB0[i] = b0; this._sB1[i] = b1; this._sH0[i] = h;
      s += len; h += (k0 + k1) / 2 * len;
    }
    this.lapLength = s;
    this._turnTotal = h;
  }

  // Integrate the heading into a position table (Simpson per step, exact heading),
  // close the loop by adjusting the back straight, then centre the oval on the origin.
  _buildCenterline() {
    const main = STRAIGHT;
    let back = STRAIGHT, rx = 0, rz = 0;
    for (let it = 0; it < 4; it++) {
      this._setSegments(main, back);
      const N = Math.ceil(this.lapLength / TABLE_STEP), dt = this.lapLength / N;
      let x = 0, z = 0;
      for (let i = 0; i < N; i++) {
        const a = i * dt, ha = this._theta(a), hm = this._theta(a + dt / 2), hb = this._theta(Math.min(a + dt, this.lapLength - 1e-9));
        x += dt / 6 * (Math.sin(ha) + 4 * Math.sin(hm) + Math.sin(hb));
        z += dt / 6 * (Math.cos(ha) + 4 * Math.cos(hm) + Math.cos(hb));
      }
      rx = x; rz = z;
      const hb = this._sH0[4];                                // back straight heading (pi)
      const delta = -(rx * Math.sin(hb) + rz * Math.cos(hb));
      if (Math.abs(delta) < 1e-12) break;
      back += delta;
    }
    const L = this.lapLength, N = Math.ceil(L / TABLE_STEP), dt = L / N;
    this._n = N; this._step = dt; this._invStep = 1 / dt;
    const X = this._tx = new Float64Array(N + 1), Z = this._tz = new Float64Array(N + 1);
    const H = this._th = new Float64Array(N + 1), Bk = this._tb = new Float64Array(N + 1);
    for (let i = 0; i < N; i++) {
      const a = i * dt, ha = this._theta(a), hm = this._theta(a + dt / 2), hb = i === N - 1 ? this._turnTotal : this._theta(a + dt);
      X[i + 1] = X[i] + dt / 6 * (Math.sin(ha) + 4 * Math.sin(hm) + Math.sin(hb));
      Z[i + 1] = Z[i] + dt / 6 * (Math.cos(ha) + 4 * Math.cos(hm) + Math.cos(hb));
      H[i] = ha; Bk[i] = this.banking(a);
    }
    const endX = X[N], endZ = Z[N];
    // whatever is left after the straight adjustment (rounding only) is spread along the lap
    for (let i = 0; i <= N; i++) { X[i] -= endX * i / N; Z[i] -= endZ * i / N; }
    H[N] = this._turnTotal; Bk[N] = Bk[0];
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (let i = 0; i <= N; i++) { x0 = Math.min(x0, X[i]); x1 = Math.max(x1, X[i]); z0 = Math.min(z0, Z[i]); z1 = Math.max(z1, Z[i]); }
    const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
    for (let i = 0; i <= N; i++) { X[i] -= cx; Z[i] -= cz; }
    this.straightLengths = { main, back };
    this.closure = { dx: endX, dz: endZ, dHeading: this._turnTotal - TWO_PI, iterResidual: Math.hypot(rx, rz) };
    this.extent = { x0: x0 - cx, x1: x1 - cx, z0: z0 - cz, z1: z1 - cz };
    this._kc = 1 / R_TURN;
  }

  // The racing surface's large features, unique all the way round: 256 texels across the
  // track (7 cm) by 8192 along the lap (20 cm). R the rubbered-in groove, G repair patches,
  // B marbles, A skid marks.
  _makeLap() {
    const w = 256, h = 8192, L = this.lapLength, kc = 1 / R_TURN, r = lcg(2718);
    const R = new Float32Array(w * h), G = new Float32Array(w * h), Bm = new Float32Array(w * h), A = new Float32Array(w * h);
    const latX = (x) => (x + 0.5) / w * 2 * W - W, xOf = (lat) => (lat + W) / (2 * W) * w - 0.5;
    // how far into a turn, smoothed over +-60 m so the line flows in and out
    const tauS = new Float32Array(h);
    for (let y = 0; y < h; y++) {
      const s = (y + 0.5) / h * L;
      let a = 0;
      for (let k = -6; k <= 6; k++) a += this.curvature(s + k * 10);
      tauS[y] = Math.min(1, a / 13 / kc);
    }
    const line = (t) => -5.0 + 9.9 * t;               // high on the straights, low through the turns
    const EXPT = new Float32Array(2049);              // exp(-t) for t in [0, 16], 1/128 steps
    for (let i = 0; i <= 2048; i++) EXPT[i] = Math.exp(-i / 128);
    const wob = [r() * 6.28, r() * 6.28, r() * 6.28];
    for (let y = 0; y < h; y++) {
      const s = (y + 0.5) / h * L, t = tauS[y], l0 = line(t) + 0.35 * Math.sin(s * 0.011 + wob[0]);
      const l1 = 0.6 - 1.8 * t, amp = (0.5 + 0.5 * t) * (0.85 + 0.15 * Math.sin(s * 0.023 + wob[1]));
      for (let x = 0; x < w; x++) {
        const lat = latX(x), o = y * w + x;
        const g = (c, sd) => { const t = (lat - c) * (lat - c) / (sd * sd); return t < 16 ? EXPT[(t * 128) | 0] : 0; };
        let v = 0.42 * g(l0, 2.3) + 0.5 * (g(l0 - 0.8, 0.38) + g(l0 + 0.8, 0.38));
        v += 0.32 * (0.6 + 0.4 * Math.sin(s * 0.017 + wob[2])) * (0.45 * g(l1, 1.8) + 0.4 * (g(l1 - 0.8, 0.34) + g(l1 + 0.8, 0.34)));
        R[o] = Math.min(1, v * amp);
        // marbles above the groove in the turns, a few by the walls everywhere
        const up = lat < l0 - 2.4 ? Math.min(1, (l0 - 2.4 - lat) / 2.2) : 0;
        Bm[o] = Math.min(1, t * up * 0.9 + 0.25 * Math.max(0, (-lat - 7.6) / 1.6) + 0.15 * Math.max(0, (lat - 7.8) / 1.4));
      }
    }
    // a single wandering streak (or a pair, rear tyres) added into A
    const mark = (s0, len, lat0, slope, wobA, wobL, inten, wid, pair, curl = 0) => {
      const n = Math.ceil(len / L * h), ph = r() * 6.28;
      const half = wid / (2 * W) * w / 2;
      for (let i = 0; i <= n; i++) {
        const f = i / n, s = s0 + f * len, y = ((Math.floor(s / L * h) % h) + h) % h;
        const fade = Math.min(1, f / 0.15) * Math.min(1, (1 - f) / 0.35) * (0.75 + 0.25 * Math.sin(f * 37 + ph));
        const lat = lat0 + slope * f * len + curl * f * f * len + wobA * Math.sin(f * len / wobL * 6.28 + ph);
        for (const off of pair ? [-0.78, 0.78] : [0]) {
          const xc = xOf(lat + off);
          for (let x = Math.floor(xc - half - 1); x <= Math.ceil(xc + half + 1); x++) {
            if (x < 0 || x >= w) continue;
            const cov = Math.max(0, Math.min(1, half + 0.5 - Math.abs(x - xc)));
            const o = y * w + x;
            A[o] = Math.max(A[o], cov * inten * fade);
          }
        }
      }
    };
    // into and out of each turn
    for (const [sa, sb] of [[this._sS0[1], this._sS0[4]], [this._sS0[5], this._sS0[8]]]) {
      for (let k = 0; k < 9; k++) {                                   // braking and turning in: drifting down the banking
        const s0 = sa - 60 + r() * 110, lat0 = -6 + r() * 7;
        mark(s0, 18 + r() * 50, lat0, 0.02 + r() * 0.05, 0.08 + r() * 0.2, 6 + r() * 14, 0.2 + r() * 0.4, 0.16 + r() * 0.07, r() < 0.8);
      }
      for (let k = 0; k < 8; k++) {                                   // power on at the exit: drifting up
        const s0 = sb - 70 + r() * 90, lat0 = -1 + r() * 8;
        mark(s0, 20 + r() * 45, lat0, -0.03 - r() * 0.06, 0.1 + r() * 0.25, 5 + r() * 12, 0.2 + r() * 0.4, 0.17 + r() * 0.07, r() < 0.85);
      }
      for (let k = 0; k < 3; k++) {                                   // a spin: a looping slide across the track
        const s0 = sa + r() * (sb - sa), lat0 = -2 + r() * 8;
        mark(s0, 25 + r() * 25, lat0, -0.08 - r() * 0.1, 0.4, 30, 0.6 + r() * 0.3, 0.22, true, -0.1 - r() * 0.1);
      }
    }
    for (let k = 0; k < 4; k++) {                                      // the odd lockup down the straights
      const s0 = r() < 0.5 ? -150 + r() * 260 : this._sS0[4] + r() * (this._sS0[5] - this._sS0[4] - 40);
      mark(s0, 10 + r() * 30, -7 + r() * 13, (r() - 0.5) * 0.04, 0.06, 9, 0.25 + r() * 0.35, 0.2, r() < 0.7);
    }
    for (let i = 0; i < LANES; i++) for (let k = 0; k < 3; k++) {      // launches off the grid
      const lat = this.laneOffset(i) + (r() - 0.5) * 0.5;
      if (r() < 0.5) mark(this.startS - 4 + r() * 6, 10 + r() * 14, lat, (r() - 0.5) * 0.02, 0.05, 7, 0.35 + r() * 0.3, 0.22, true);
    }
    // repairs: saw-cut rectangles with ragged edges, each a different age
    for (let k = 0; k < 26; k++) {
      const s0 = r() * L, len = r() < 0.25 ? 12 + r() * 30 : 2 + r() * 9, lat0 = -8.6 + r() * 16, wd = r() < 0.3 ? 0.9 + r() * 0.8 : 1.6 + r() * 3;
      const age = 0.3 + r() * 0.7, x0 = xOf(lat0), x1 = xOf(Math.min(8.8, lat0 + wd));
      const n = Math.ceil(len / L * h), y0 = Math.floor(s0 / L * h);
      let ja = 0, jb = 0;
      for (let i = 0; i <= n; i++) {
        if (i % 6 === 0) { ja = (r() - 0.5) * 2; jb = (r() - 0.5) * 2; }
        const y = (y0 + i) % h, edge = Math.min(1, Math.min(i, n - i) / 1.5);
        for (let x = Math.max(0, Math.floor(x0 + ja)); x <= Math.min(w - 1, Math.ceil(x1 + jb)); x++) {
          const cov = Math.min(1, x - (x0 + ja) + 0.5, (x1 + jb) - x + 0.5) * edge;
          G[y * w + x] = Math.max(G[y * w + x], Math.max(0, cov) * age);
        }
      }
    }
    const out = new Uint8Array(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      out[i * 4] = R[i] * 255; out[i * 4 + 1] = G[i] * 255; out[i * 4 + 2] = Bm[i] * 255; out[i * 4 + 3] = Math.min(1, A[i]) * 255;
    }
    return dataTexture(out, w, h, { repeatS: false });
  }

  // ------------------------------------------------------------ building helpers

  _use(key, x, z) {
    let arr = this._geos[key];
    if (!arr) arr = this._geos[key] = [];
    let q = 0;
    if (KINDS[key] && KINDS[key].split) {
      const a = Math.atan2(z, x) + Math.PI / 4;
      q = Math.floor(((a % TWO_PI) + TWO_PI) % TWO_PI / (Math.PI / 2)) & 3;
    }
    if (!arr[q]) arr[q] = new Geo();
    B = arr[q];
    return B;
  }

  // Rings of the built track: frame at s_j = j * L / NR.
  _buildRings() {
    const L = this.lapLength, NR = Math.round(L / RING);
    this._nr = NR; this._ds = L / NR;
    const rep = (len) => L / Math.round(L / len);           // repeat lengths that divide the lap exactly
    this._rW = rep(32.7); this._rF = rep(2.5); this._r6 = rep(6); this._r16 = rep(16);
    this._shared.uRW.value = this._rW; this._shared.uRF.value = this._rF;
    const n = NR;
    this._rs = new Float64Array(n); this._rx = new Float64Array(n); this._rz = new Float64Array(n);
    this._rnx = new Float64Array(n); this._rnz = new Float64Array(n); this._rc = new Float64Array(n); this._rsn = new Float64Array(n);
    this._rk = new Float64Array(n); this._rh = new Float64Array(n);
    for (let j = 0; j < n; j++) {
      const s = j * this._ds;
      this.toWorld(s, 0, _a);
      this._rs[j] = s; this._rx[j] = _a.x; this._rz[j] = _a.z; this._rh[j] = _a.heading;
      this._rnx[j] = Math.cos(_a.heading); this._rnz[j] = -Math.sin(_a.heading);
      this._rc[j] = Math.cos(_a.bank); this._rsn[j] = Math.sin(_a.bank);
      this._rk[j] = this.curvature(s);
    }
  }

  // World point of ring j at horizontal offset d (along the left normal) and height y.
  _px(j, d) { return this._rx[j] + this._rnx[j] * d; }
  _pz(j, d) { return this._rz[j] + this._rnz[j] * d; }

  // Quad between profile points A and B on ring j and ring j+1 (wrapping). Hint (hu,hv) in (normal, up).
  _band(j, dA0, yA0, dB0, yB0, dA1, yA1, dB1, yB1, hu, hv, u0, u1, v0, v1) {
    const k = (j + 1) % this._nr;
    quad(this._px(j, dA0), yA0, this._pz(j, dA0), this._px(j, dB0), yB0, this._pz(j, dB0),
      this._px(k, dB1), yB1, this._pz(k, dB1), this._px(k, dA1), yA1, this._pz(k, dA1),
      this._rnx[j] * hu, hv, this._rnz[j] * hu, u0, v0, u1, v1);
  }

  // Apron width (horizontal, behind the inner wall): widens into the pit road on the main straight.
  _apronW(s) {
    const u = this._wrap(s), a = u > this.lapLength / 2 ? u - this.lapLength : u;   // -L/2 .. L/2
    const t = smooth01((230 - Math.abs(a)) / 60);
    return APRON + (PIT_W - APRON) * t;
  }

  // ------------------------------------------------------------ racing surface, walls, fence

  _buildTrack() {
    const NR = this._nr, NL = 12, kc = this._kc;
    for (let j = 0; j < NR; j++) {
      const k = (j + 1) % NR, s0 = this._rs[j], s1 = s0 + this._ds;
      const c0 = this._rc[j], c1 = this._rc[k], sn0 = this._rsn[j], sn1 = this._rsn[k];
      const cx = this._rx[j], cz = this._rz[j];
      // racing surface: NL strips across; the shader draws it from (lat, s) (u across, v = s
      // in metres) and vColor.r, how far into a turn
      this._use('road', cx, cz);
      const tau0 = this._rk[j] / kc, tau1 = this._rk[k] / kc;
      col(tau0, 0, 0, 1); colc(2, tau1, 0, 0, 1); colc(3, tau1, 0, 0, 1);
      for (let i = 0; i < NL; i++) {
        const la = -W + 2 * W * i / NL, lb = -W + 2 * W * (i + 1) / NL;
        this._band(j, la * c0, (W - la) * sn0, lb * c0, (W - lb) * sn0, la * c1, (W - la) * sn1, lb * c1, (W - lb) * sn1,
          0, 1, (la + W) / (2 * W), (lb + W) / (2 * W), s0, s1);
      }
      // outer wall: face (wall band), top, back
      const dO0 = -W * c0, dO1 = -W * c1, h0 = 2 * W * sn0, h1 = 2 * W * sn1;
      const wv0 = -s0 / this._rW, wv1 = -s1 / this._rW, c6a = s0 / this._r6, c6b = s1 / this._r6;
      this._use('wall', cx, cz);
      colc(0, 1, tau0, 1, 0.9); colc(1, 1, tau0, 1, 0.9); colc(2, 1, tau1, 1, 0.9); colc(3, 1, tau1, 1, 0.9);
      this._band(j, dO0, h0, dO0, h0 + WALL_H, dO1, h1, dO1, h1 + WALL_H, 1, 0, 0, 1, wv0, wv1);
      // the band texture runs along s: remap its UVs (u along the wall, v up)
      this._fixWallUV(wv0, wv1);
      this._use('conc', cx, cz);
      col3(C_WALLTOP, 0.7);
      this._band(j, dO0, h0 + WALL_H, dO0 - WALL_T, h0 + WALL_H, dO1, h1 + WALL_H, dO1 - WALL_T, h1 + WALL_H, 0, 1, 0, 0.1, c6a, c6b);
      col3(C_WALLBACK, 0.3);
      this._band(j, dO0 - WALL_T, h0 + WALL_H, dO0 - WALL_T, h0, dO1 - WALL_T, h1 + WALL_H, dO1 - WALL_T, h1, -1, 0, 0, WALL_H / 6, c6a, c6b);
      // service strip and embankment
      const e0 = dO0 - WALL_T - SERVICE, e1 = dO1 - WALL_T - SERVICE;
      col3(C_SERVICE, 0.6);
      this._band(j, dO0 - WALL_T, h0, e0, h0, dO1 - WALL_T, h1, e1, h1, 0, 1, 0, SERVICE / 6, c6a, c6b);
      this._use('grass', cx, cz);
      col3(C_EMB, 0.35);
      const f0 = e0 - EMB * h0, f1 = e1 - EMB * h1;
      this._band(j, e0, h0, f0, 0, e1, h1, f1, 0, -0.4, 1, 0, 1, s0 / this._r16, s1 / this._r16);
      // inner wall
      const dI0 = W * c0, dI1 = W * c1;
      this._use('wall', cx, cz);
      colc(0, 1, tau0, 0, 0.9); colc(1, 1, tau0, 0, 0.9); colc(2, 1, tau1, 0, 0.9); colc(3, 1, tau1, 0, 0.9);
      this._band(j, dI0, 0, dI0, IWALL_H, dI1, 0, dI1, IWALL_H, -1, 0, 0, 1, s0 / this._rW, s1 / this._rW);
      this._fixWallUV(s0 / this._rW, s1 / this._rW);
      this._use('conc', cx, cz);
      col3(C_IWALL, 0.7);
      this._band(j, dI0, IWALL_H, dI0 + IWALL_T, IWALL_H, dI1, IWALL_H, dI1 + IWALL_T, IWALL_H, 0, 1, 0, 0.1, c6a, c6b);
      col3(C_WALLBACK, 0.4);
      this._band(j, dI0 + IWALL_T, IWALL_H, dI0 + IWALL_T, 0, dI1 + IWALL_T, IWALL_H, dI1 + IWALL_T, 0, 1, 0, 0, IWALL_H / 6, c6a, c6b);
      // apron / pit road
      this._use('tarmac', cx, cz);
      col(1, 1, 1, 0.9);
      const aw0 = this._apronW(s0), aw1 = this._apronW(s1);
      this._band(j, dI0 + IWALL_T, 0, dI0 + IWALL_T + aw0, 0, dI1 + IWALL_T, 0, dI1 + IWALL_T + aw1, 0, 0, 1, 0, aw0 / 6, c6a, c6b);
      // catch fence on the outer wall: vertical, then leaning in over the track
      this._use('fence', cx, cz);
      col(0.9, 0.92, 0.95, 1);
      const fd0 = dO0 - 0.2, fd1 = dO1 - 0.2, t0 = h0 + WALL_H, t1 = h1 + WALL_H;
      this._band(j, fd0, t0, fd0, t0 + FENCE_V, fd1, t1, fd1, t1 + FENCE_V, 1, 0, s0 / this._rF, s1 / this._rF, 0, FENCE_V / 2.5);
      this._fixFenceUV(s0 / this._rF, s1 / this._rF, 0, FENCE_V / 2.5);
      this._band(j, fd0, t0 + FENCE_V, fd0 + FENCE_LEAN, t0 + FENCE_V + FENCE_TOP, fd1, t1 + FENCE_V, fd1 + FENCE_LEAN, t1 + FENCE_V + FENCE_TOP, 1, 0.3, s0 / this._rF, s1 / this._rF, FENCE_V / 2.5, (FENCE_V + 1.5) / 2.5);
      this._fixFenceUV(s0 / this._rF, s1 / this._rF, FENCE_V / 2.5, (FENCE_V + 1.5) / 2.5);
    }
    // fence posts every 4 m
    const nP = Math.round(this.lapLength / 4);
    for (let i = 0; i < nP; i++) {
      const s = i * this.lapLength / nP;
      this.toWorld(s, -W, _a);
      const nx = Math.cos(_a.heading), nz = -Math.sin(_a.heading), d = -0.25;
      const x = _a.x + nx * d, z = _a.z + nz * d, y = _a.y + WALL_H;
      this._use('conc', x, z);
      col3(C_DARKMETAL, 0.6);
      beam(x, y, z, x, y + FENCE_V, z, 0.07, 0.07);
      beam(x, y + FENCE_V, z, x + nx * FENCE_LEAN, y + FENCE_V + FENCE_TOP, z + nz * FENCE_LEAN, 0.06, 0.06);
    }
    // start / finish: chequered strip across the track at s = 0
    this._paintAcross(0, 1.5, [0.0, 0.0, 0.5, 1.0]);
  }

  // _band writes u across and v along; the wall and fence textures run along s. Rotate the last quad's UVs.
  _fixWallUV(a, b) {
    const u = B.u, n = u.length;
    // corners: p0 (A ring j: bottom), p1 (B ring j: top), p2 (B ring j+1: top), p3 (A ring j+1: bottom)
    u[n - 8] = a; u[n - 7] = 0; u[n - 6] = a; u[n - 5] = 1; u[n - 4] = b; u[n - 3] = 1; u[n - 2] = b; u[n - 1] = 0;
  }
  _fixFenceUV(a, b, v0, v1) {
    const u = B.u, n = u.length;
    u[n - 8] = a; u[n - 7] = v0; u[n - 6] = a; u[n - 5] = v1; u[n - 4] = b; u[n - 3] = v1; u[n - 2] = b; u[n - 1] = v0;
  }

  // A painted strip across the racing surface centred on s, `len` long, following the banking.
  _paintAcross(s, len, uv) {
    const NL = 12, sa = s - len / 2, sb = s + len / 2;
    this._use('paint', 0, 0);
    col(1, 1, 1, 1);
    for (let i = 0; i < NL; i++) {
      const la = -W + 2 * W * i / NL, lb = -W + 2 * W * (i + 1) / NL;
      const ua = uv[0] + (uv[2] - uv[0]) * i / NL, ub = uv[0] + (uv[2] - uv[0]) * (i + 1) / NL;
      const p = [];
      for (const [ss, ll] of [[sa, la], [sa, lb], [sb, lb], [sb, la]]) { this.toWorld(ss, ll, _a); p.push(_a.x, _a.y + 0.004, _a.z); }
      quad(p[0], p[1], p[2], p[3], p[4], p[5], p[6], p[7], p[8], p[9], p[10], p[11], 0, 1, 0, ua, uv[1], ub, uv[3]);
    }
  }

  // ------------------------------------------------------------ outside: ground, perimeter road

  _buildOutside() {
    const NR = this._nr;
    const bands = [
      [null, -PERIM_IN, 'grass', C_GRASS_OUT, C_GRASS_OUT, 0.08],
      [-PERIM_IN, -PERIM_OUT, 'tarmac', [0.85, 0.85, 0.85], [0.85, 0.85, 0.85], 0],
      [-PERIM_OUT, -(W + 160), 'grass', C_GRASS_OUT, C_GRASS_OUT, 0],
      [-(W + 160), -(W + 330), 'grass', C_GRASS_OUT, C_GRASS_FAR, 0],
      [-(W + 330), -GROUND_FAR, 'grass', C_GRASS_FAR, C_GRASS_FAR, 0],
    ];
    for (let j = 0; j < NR; j++) {
      const k = (j + 1) % NR;
      const foot = (r) => -W * this._rc[r] - WALL_T - SERVICE - EMB * 2 * W * this._rsn[r];
      for (const [da, db, key, ca, cb, al] of bands) {
        const a0 = da === null ? foot(j) : da, a1 = da === null ? foot(k) : da;
        const xm = this._px(j, (a0 + db) / 2), zm = this._pz(j, (a0 + db) / 2);
        this._use(key, xm, zm);
        const p0x = this._px(j, a0), p0z = this._pz(j, a0), p1x = this._px(j, db), p1z = this._pz(j, db);
        const p2x = this._px(k, db), p2z = this._pz(k, db), p3x = this._px(k, a1), p3z = this._pz(k, a1);
        const mv = (x, z) => key === 'grass' ? 0.9 + 0.07 * Math.sin(x * 0.013 + 1.7 * Math.sin(z * 0.009)) + 0.05 * Math.sin(z * 0.021 - x * 0.006) : 1;
        const ka = mv(p0x, p0z), kb = mv(p1x, p1z), kc2 = mv(p2x, p2z), kd = mv(p3x, p3z);
        colc(0, ca[0] * ka, ca[1] * ka, ca[2] * ka, al); colc(1, cb[0] * kb, cb[1] * kb, cb[2] * kb, al * 0.3);
        colc(2, cb[0] * kc2, cb[1] * kc2, cb[2] * kc2, al * 0.3); colc(3, ca[0] * kd, ca[1] * kd, ca[2] * kd, al);
        const sc = key === 'grass' ? 16 : 6;
        quad(p0x, 0, p0z, p1x, 0, p1z, p2x, 0, p2z, p3x, 0, p3z, 0, 1, 0, 0, 0, 0, 0);
        // world-space UVs (overwrite)
        const u = B.u, n = u.length;
        u[n - 8] = p0x / sc; u[n - 7] = p0z / sc; u[n - 6] = p1x / sc; u[n - 5] = p1z / sc;
        u[n - 4] = p2x / sc; u[n - 3] = p2z / sc; u[n - 2] = p3x / sc; u[n - 1] = p3z / sc;
      }
    }
  }

  // ------------------------------------------------------------ infield

  _buildInfield() {
    const NR = this._nr;
    // grass: fan from the middle of the infield to the apron edge
    this._infield = new Float64Array(NR * 2);
    for (let j = 0; j < NR; j++) {
      const k = (j + 1) % NR;
      const d0 = W * this._rc[j] + IWALL_T + this._apronW(this._rs[j]), d1 = W * this._rc[k] + IWALL_T + this._apronW(this._rs[j] + this._ds);
      const x0 = this._px(j, d0), z0 = this._pz(j, d0), x1 = this._px(k, d1), z1 = this._pz(k, d1);
      this._infield[j * 2] = x0; this._infield[j * 2 + 1] = z0;
      this._use('grass', (x0 + x1) / 2, (z0 + z1) / 2);
      col3(C_GRASS_IN, 0.12);
      tri(0, 0, 0, x0, 0, z0, x1, 0, z1, 0, 1, 0, 0, 0, x0 / 16, z0 / 16, x1 / 16, z1 / 16);
    }
    // the main straight runs along +Z at x = xm: infield objects are laid out in (s, d) there
    this.toWorld(0, 0, _a);
    const xm = _a.x, xb = -xm;                           // back straight centreline x (symmetric oval)
    const dIn = W + IWALL_T;
    this._xm = xm;
    // pit road paint: pit lane line and box separators
    this._use('paint', 0, 0);
    col(1, 1, 1, 1);
    const wu = [0.75, 0.2, 0.95, 0.8];
    const strip = (xa, xb2, za, zb) => quad(xa, 0.02, za, xb2, 0.02, za, xb2, 0.02, zb, xa, 0.02, zb, 0, 1, 0, wu[0], wu[1], wu[2], wu[3]);
    const lane = xm + dIn + APRON;
    strip(lane - 0.1, lane + 0.1, -168, 168);
    for (let z = -144; z <= 144; z += 12) strip(lane + 0.6, xm + dIn + PIT_W - 0.4, z - 0.08, z + 0.08);
    this._pitBoxes(xm + dIn, lane);
    this._use('paint', 0, 0);
    col(0.95, 0.75, 0.2, 1);
    strip(xm + dIn + PIT_W - 0.25, xm + dIn + PIT_W - 0.05, -168, 168);
    // paddock pad and service roads (overlays on the grass)
    this._use('overlay', 0, 0);
    const pad = (xa, xb2, za, zb, c = 0.95) => {
      col(c, c, c, 0.6);
      quad(xa, 0.03, za, xb2, 0.03, za, xb2, 0.03, zb, xa, 0.03, zb, 0, 1, 0, xa / 6, za / 6, xb2 / 6, zb / 6);
    };
    const pd0 = xm + dIn + PIT_W, pd1 = xm + W + 72;
    pad(pd0, pd1, -178, 178, 1.0);
    const rx1 = xb - dIn - APRON;                        // back straight apron edge
    pad(pd1, rx1 + 0.5, -116, -109);
    pad(pd1, rx1 + 0.5, 109, 116);
    const xr = xm + W + 112;
    pad(xr - 3.5, xr + 3.5, -109, 109);
    pad(xm + W + 76, xm + W + 100, -14, 14);              // pylon plaza
    // garages: two low blocks either side of race control
    const g0 = xm + dIn + PIT_W + 3, g1 = g0 + 12;
    this._use('bldg', g0, 0);
    for (const [za, zb] of [[-142, -16], [16, 142]]) { this._garage(g0, g1, za, zb, 5.2); this._pitCanopy(g0, za, zb); this._use('bldg', g0, 0); }
    this._raceControl(g0, g0 + 14, -14, 14, 11.4);
    // haulers in the paddock: team-coloured trailers, a cab with its windscreen, a skirt (the
    // code-built stand-ins; the kit's haulers, one of three rigs, with its awning where the
    // stand-in has its store, take their place on medium and high)
    this._use('metalK', g1 + 20, 0);
    let r = lcg(5);
    const ML = this._ml;
    for (let z = -136; z <= 136; z += 7.5) {
      if (Math.abs(z) < 20 || r() < 0.22) continue;
      const tc = TEAM[(r() * TEAM.length) | 0], X = g1 + 18;
      const v = 'abc'[(hash01(X, z, 1) * 3) | 0], hk = hash01(X, z, 2);
      const acc = lum(tc) > 0.3 ? (hk < 0.5 ? [0.03, 0.035, 0.04] : TEAM[hk < 0.75 ? 0 : 1]) : (hk < 0.6 ? [0.85, 0.85, 0.83] : TEAM[4]);
      ML.add('hauler_' + v, 'hauler_' + v + '_far', X, 0, z, 0, 1, 1, 1, tc, hk, acc, atlasUV(adRect(ADS_TEAM[(hash01(X, z, 3) * ADS_TEAM.length) | 0])));
      col3(tc, 0.35, 0.9);
      box(X, 1.1, z, 16.5, 3.0, 2.55, 0);
      col(0.9, 0.9, 0.88, 0.35);
      box(X, 2.35, z, 16.52, 0.22, 2.57, 0, 6, 6, 0);                                 // stripe
      col3(C_DARKMETAL, 0.3);
      box(X, 0.25, z, 16.3, 0.85, 2.3, 0, 6, 6, 0);
      col3(tc, 0.35, 0.75);
      box(g1 + 7.4, 0.55, z, 3.2, 2.6, 2.5, 0);
      col(0.04, 0.05, 0.06, 0.35);
      box(g1 + 6.2, 2.0, z, 0.9, 0.9, 2.52, 0, 6, 6, 0);                               // windscreen
      col(0.08, 0.08, 0.09, 0.3);
      box(g1 + 7.4, 0.15, z, 3.0, 0.5, 2.6, 0, 6, 6, 0);
      if (r() < 0.6) {                                                                   // a tyre and parts store under an awning
        col3(tc, 0.35, 0.95); box(X + 6.5, 0, z + 2.5, 2.4, 2.4, 2.2, 0);
        ML.add(hash01(X, z, 4) < 0.55 ? 'awn_side' : 'awn_rear', null, X, 0, z, 0, 1, 1, 1, tc, 0, acc, null);
      }
    }
    // motorhomes along the far side of the paddock
    for (let z = -120; z <= 120; z += 15) {
      if (r() < 0.3) continue;
      this._rv(pd1 - 6, z, Math.PI / 2, 11, [0.9, 0.89, 0.86], TEAM[(r() * TEAM.length) | 0], false);
    }
    // camping at both ends of the infield: rows of motorhomes, awnings, a few tents
    r = lcg(13);
    for (const sz of [1, -1]) {
      for (let z = 198; z < 300; z += 13) for (let x = -84; x <= 84; x += 16) {
        const zz = sz * z + (r() - 0.5) * 2, xx = x + (r() - 0.5) * 4;
        if (r() < 0.3 || !this._inInfield(xx, zz, 9)) continue;
        if (Math.abs(xx - xr) < 8) continue;
        if (r() < 0.18) {                                                               // a tent and a car
          this._use('metalK', xx, zz);
          const tcol = TEAM[(r() * TEAM.length) | 0];
          col3(tcol, 0.1, 0.8);
          const tx = xx - 2, tz = zz, tw = 1.6;
          quad(tx - tw, 0, tz - 1.2, tx, 1.3, tz - 1.2, tx, 1.3, tz + 1.2, tx - tw, 0, tz + 1.2, -1, 0.6, 0, 0, 0, 1, 1);
          quad(tx, 1.3, tz - 1.2, tx + tw, 0, tz - 1.2, tx + tw, 0, tz + 1.2, tx, 1.3, tz + 1.2, 1, 0.6, 0, 0, 0, 1, 1);
          const cc = [[0.8, 0.8, 0.8], [0.1, 0.1, 0.12], [0.5, 0.08, 0.06], [0.12, 0.2, 0.4]][(r() * 4) | 0];
          col3(cc, 0.1); box(xx + 3, 0.25, zz, 4.3, 0.75, 1.8, 0);
          col(0.05, 0.06, 0.07, 0.1); box(xx + 2.8, 1.0, zz, 2.3, 0.5, 1.6, 0);
          ML.add('tent', null, tx, 0, tz, hash01(tx, tz, 6) * TWO_PI, 1, 1, 1, tcol, 0, null, null);
          ML.add('car', null, xx + 3, 0, zz, hash01(xx, zz, 7) < 0.5 ? 0 : Math.PI, 1, 1, 1, cc, 0, null, null);
          continue;
        }
        const yaw = (r() - 0.5) * 0.3, len = 7 + r() * 4;
        const body = [0.86 + r() * 0.1, 0.85 + r() * 0.1, 0.82 + r() * 0.1];
        this._rv(xx, zz, yaw, len, body, TEAM[(r() * TEAM.length) | 0], true, r() < 0.4);
      }
      for (let x = -60; x <= 60; x += 60) this._lampPost(x, sz * 186, 9, true);
    }
    // lamp posts along the service roads, and their pools
    for (let z = -100; z <= 100; z += 50) this._lampPost(xr + 4.5, z, 9, true);
    for (let x = pd1 + 10; x < rx1 - 10; x += 46) { this._lampPost(x, -118.5, 9, true); this._lampPost(x, 118.5, 9, true); }
    for (let z = -160; z <= 160; z += 40) this._lampPost(pd1 - 1.5, z, 10, true);
  }

  // A small lake in the open middle of the infield: a shore of trodden earth and reeds,
  // a jetty, water that mirrors the sky.
  _buildLake() {
    const xr = this._xm + W + 112, rx1 = -this._xm - W - IWALL_T - APRON;
    const cx = (xr + 8 + rx1 - 10) / 2 + 4, cz = -12, ax = (rx1 - 10 - (xr + 8)) / 2 - 10, az = 62;
    this._lake = { x: cx, z: cz, ax, az };
    const n = 64, R = (a) => 1 + 0.07 * Math.sin(3 * a + 0.6) + 0.05 * Math.sin(5 * a + 2.1) + 0.03 * Math.sin(9 * a);
    const pt = (a, k) => [cx + Math.cos(a) * ax * R(a) * k, cz + Math.sin(a) * az * R(a) * k];
    this._use('water', cx, cz);
    col(1, 1, 1, 0);
    for (let i = 0; i < n; i++) {
      const a0 = i / n * TWO_PI, a1 = (i + 1) / n * TWO_PI, p0 = pt(a0, 1), p1 = pt(a1, 1);
      tri(cx, 0.04, cz, p1[0], 0.04, p1[1], p0[0], 0.04, p0[1], 0, 1, 0, cx / 20, cz / 20, p1[0] / 20, p1[1] / 20, p0[0] / 20, p0[1] / 20);
    }
    // shore: wet earth fading into the grass
    this._use('overlay', cx, cz);
    for (let i = 0; i < n; i++) {
      const a0 = i / n * TWO_PI, a1 = (i + 1) / n * TWO_PI;
      const p0 = pt(a0, 0.97), p1 = pt(a1, 0.97), q0 = pt(a0, 1.09), q1 = pt(a1, 1.09);
      colc(0, 0.32, 0.27, 0.2, 0); colc(1, 0.32, 0.27, 0.2, 0); colc(2, 0.36, 0.42, 0.24, 0); colc(3, 0.36, 0.42, 0.24, 0);
      quad(p0[0], 0.035, p0[1], p1[0], 0.035, p1[1], q1[0], 0.035, q1[1], q0[0], 0.035, q0[1], 0, 1, 0, 0, 0, 0.6, 0.6);
    }
    // reeds: thin dark-green blades in clumps along the water's edge
    this._use('metal', cx, cz);
    const r = lcg(31);
    for (let i = 0; i < 70; i++) {
      const a = r() * TWO_PI, [x, z] = pt(a, 0.96 + r() * 0.07);
      col(0.11 + r() * 0.05, 0.17 + r() * 0.06, 0.06, 0.05);
      for (let k = 0; k < 5; k++) {
        const bx = x + (r() - 0.5) * 2.2, bz = z + (r() - 0.5) * 2.2, hgt = 0.8 + r() * 0.9, ang = r() * 3.14, ca = Math.cos(ang) * 0.5, sa = Math.sin(ang) * 0.5;
        tri(bx - ca, 0, bz - sa, bx + ca, 0, bz + sa, bx + (r() - 0.5) * 0.4, hgt, bz + (r() - 0.5) * 0.4, ca, 0, sa, 0, 0, 1, 0, 0.5, 1);
      }
    }
    // a jetty on the side facing the pits
    const [jx, jz] = pt(Math.PI, 1.02);
    this._use('conc', jx, jz);
    col(0.42, 0.33, 0.24, 0.1);
    box(jx + 6, 0.35, jz, 14, 0.18, 2.4, 0, 6, 6, 3);
    col(0.3, 0.24, 0.18, 0.1);
    for (const ox of [1, 5, 9, 12.5]) for (const oz of [-1, 1]) box(jx + ox, -0.2, jz + oz, 0.2, 0.7, 0.2, 0);
  }

  // Pit boxes along the pit wall: a crew stand with a canopy behind the wall, tyre stacks,
  // a fuel rig, and a box number painted at the wall. xw: back of the inner wall.
  _pitBoxes(xw, lane) {
    const r = lcg(71);
    for (let z = -138, i = 0; z <= 138; z += 12, i++) {
      if (Math.abs(z) < 8) continue;
      const tc = TEAM[i % TEAM.length], used = r() < 0.75;
      this._use('metal', xw, z);
      if (used) {
        col3(C_DARKMETAL, 0.4, 0.8);
        box(xw + 1.0, 0, z, 1.3, 1.7, 2.4, 0);                                          // crew stand
        col3(tc, 0.4, 0.8);
        box(xw + 1.0, 1.15, z, 1.34, 0.3, 2.44, 0, 6, 6, 0);                            // team band
        col(0.06, 0.07, 0.08, 0.4);
        box(xw + 1.0, 1.7, z, 1.2, 0.45, 2.3, 0, 6, 6, 0);                              // monitors
        col(0.85, 0.85, 0.83, 0.4);
        box(xw + 1.3, 2.8, z, 2.4, 0.1, 2.8, 0, 6, 6, 3);                               // canopy
        col3(tc, 0.4, 0.8);
        box(xw + 1.3, 2.62, z, 2.42, 0.18, 2.82, 0, 6, 6, 0);
        col3(C_DARKMETAL, 0.4);
        for (const dz of [-1.3, 1.3]) beam(xw + 2.4, 0, z + dz, xw + 2.4, 2.8, z + dz, 0.04, 0.04);
        col(0.05, 0.05, 0.055, 0.4);
        const tz = z + (r() < 0.5 ? -4.2 : 4.2);
        for (let k = 0; k < 2 + ((r() * 3) | 0); k++) box(xw + 1.0 + (k % 2) * 0.75, 0, tz + Math.floor(k / 2) * 0.75, 0.66, 0.24 * (3 + ((r() * 2) | 0)), 0.66, 0);
        if (r() < 0.6) { col(0.75, 0.74, 0.7, 0.4); box(xw + 2.2, 0, z - 3, 0.6, 1.7, 0.6, 0); }   // fuel rig
      }
      // box number on the wall's back face is painted as a plain plate
      col(0.92, 0.92, 0.9, 0.4);
      box(xw + 0.02, 0.35, z, 0.04, 0.4, 0.7, 0, 6, 6, 0);
    }
  }

  // True when (x,z) lies inside the infield grass with `m` metres to spare (ray casting).
  _inInfield(x, z, m) {
    const P = this._infield, n = P.length / 2;
    for (const [dx, dz] of [[0, 0], [m, 0], [-m, 0], [0, m], [0, -m]]) {
      const px = x + dx, pz = z + dz;
      let inside = false;
      for (let i = 0, j = n - 1; i < n; j = i++) {
        const xi = P[i * 2], zi = P[i * 2 + 1], xj = P[j * 2], zj = P[j * 2 + 1];
        if ((zi > pz) !== (zj > pz) && px < (xj - xi) * (pz - zi) / (zj - zi) + xi) inside = !inside;
      }
      if (!inside) return false;
    }
    return true;
  }

  // A motorhome: body, window band, an accent stripe, a dark skirt, a roof unit; on the
  // campground an awning in a team colour and sometimes a lantern under it.
  // yaw 0: length along x, awning toward +z.
  _rv(x, z, yaw, len, body, accent, awning, lantern = false) {
    this._use('metalK', x, z);
    const c = Math.cos(yaw), sn = Math.sin(yaw);
    // the kit: a coach (long ones) or a van-cab motorhome, its awning; on the campground
    // some sites also get a gazebo in front or a car behind (by a hash of the site)
    const ML = this._ml, kind = len < 9 ? 'rv_c' : 'rv_a';
    ML.add(kind, kind + '_far', x, 0, z, yaw, 1, 1, 1, body, hash01(x, z, 4), accent, null, -1, 1.6);
    if (awning) {
      const hk = hash01(x, z, 5), chair = TEAM[(hash01(x, z, 8) * TEAM.length) | 0];
      ML.add('rv_awn', null, x, 0, z, yaw, len * 0.76 / 4.5, 1, 1, accent, 0, chair, null);
      const xr = this._xm + W + 112;
      const at = (lx, lz) => [x + lx * c + lz * sn, z - lx * sn + lz * c];
      const ok = (p) => this._inInfield(p[0], p[1], 2.5) && Math.abs(p[0] - xr) > 6;
      if (hk < 0.3) { const p = at(-len * 0.15, 5.6); if (ok(p)) ML.add('canopy', null, p[0], 0, p[1], yaw, 1, 1, 1, TEAM[(hash01(x, z, 9) * TEAM.length) | 0], 0, null, null); }
      else if (hk < 0.62) {
        const p = at(len * 0.1, -3.4);
        if (ok(p)) ML.add('car', null, p[0], 0, p[1], yaw + (hk < 0.46 ? 0 : Math.PI), 1, 1, 1, [[0.8, 0.8, 0.8], [0.1, 0.1, 0.12], [0.5, 0.08, 0.06], [0.12, 0.2, 0.4], [0.35, 0.36, 0.37]][(hash01(x, z, 10) * 5) | 0], 0, null, null);
      }
    }
    const ry = yaw + Math.PI / 2;                       // box(): sz runs along the heading, so turn a quarter
    col3(body, 0.1); box(x, 0.45, z, 2.5, 2.75, len, ry);
    col(0.035, 0.04, 0.05, 0.1); box(x, 1.85, z, 2.53, 0.6, len * 0.82, ry, 6, 6, 0);
    col3(accent, 0.1, 0.85); box(x, 1.2, z, 2.53, 0.22, len, ry, 6, 6, 0);
    col(0.07, 0.07, 0.08, 0.1); box(x, 0.1, z, 2.3, 0.45, len * 0.94, ry, 6, 6, 0);
    col3(body, 0.1, 0.8); box(x + c * len * 0.15, 3.2, z - sn * len * 0.15, 0.9, 0.3, 1.1, ry);
    if (!awning) return;
    col3(accent, 0.1, 0.9);
    const hl = len * 0.38;
    quad(x - hl * c, 2.75, z + 1.25 + hl * sn, x + hl * c, 2.75, z + 1.25 - hl * sn,
      x + hl * c + 0.4 * sn, 2.25, z + 3.6 - hl * sn, x - hl * c + 0.4 * sn, 2.25, z + 3.6 + hl * sn, 0, 1, 0, 0, 0, 1, 0.5);
    if (lantern) { this._use('glowN', 0, 0); sprite(x + 1.5, 2.1, z + 2.6, 1.6, 1.3, 0.85, 0.45, 0.002); }
  }

  _garage(x0, x1, z0, z1, h) {
    const tint = 0.95;
    col(tint, tint, tint, 0.6);
    // front facing the pit road (-X): garage half of the facade, 4 m bays, 32 m per repeat
    quad(x0, 0, z0, x0, 0, z1, x0, h, z1, x0, h, z0, -1, 0, 0, z0 / 32, 0.5, z1 / 32, 1.0);
    // back and ends: office half, plain
    col(0.85, 0.84, 0.8, 0.3);
    quad(x1, 0, z0, x1, 0, z1, x1, h, z1, x1, h, z0, 1, 0, 0, 0.002, 0.345, 0.008, 0.35);
    quad(x0, 0, z0, x1, 0, z0, x1, h, z0, x0, h, z0, 0, 0, -1, 0.002, 0.345, 0.008, 0.35);
    quad(x1, 0, z1, x0, 0, z1, x0, h, z1, x1, h, z1, 0, 0, 1, 0.002, 0.345, 0.008, 0.35);
    col(0.62, 0.63, 0.65, 0.2);
    quad(x0 - 1.2, h, z0, x1, h, z0, x1, h, z1, x0 - 1.2, h, z1, 0, 1, 0, 0.002, 0.345, 0.008, 0.35);       // roof with an overhang
    quad(x0 - 1.2, h - 0.35, z0, x0 - 1.2, h - 0.35, z1, x0, h, z1, x0, h, z0, 0, -1, 0, 0.002, 0.345, 0.008, 0.35);
  }

  // A cantilevered canopy over the garage fronts: a thin roof 4.6 m deep on raked steel
  // columns, its fascia in the venue's blue, a strip of lights underneath (lit after dusk).
  _pitCanopy(x0, z0, z1) {
    const y = 4.55, d = 4.6, xa = x0 - d;
    this._use('conc', x0, (z0 + z1) / 2);
    col3(C_ROOF, 0.3);
    box(x0 - d / 2, y, (z0 + z1) / 2, d, 0.22, z1 - z0, 0, 6, 6, 3);
    col(0.06, 0.12, 0.32, 0.4);
    box(xa + 0.08, y - 0.3, (z0 + z1) / 2, 0.16, 0.55, z1 - z0, 0, 6, 6, 1);
    col3(C_DARKMETAL, 0.3);
    for (let z = z0 + 2; z <= z1 - 1.9; z += 8) {
      beam(xa + 0.9, 0, z, xa + 1.6, y, z, 0.09, 0.09);
      beam(xa + 1.6, y, z, x0, y + 0.6, z, 0.06, 0.12);
    }
    this._use('lamp', x0, (z0 + z1) / 2);
    col(1, 1, 1, 0);
    quad(xa + 0.6, y - 0.01, z0 + 1, xa + 0.6, y - 0.01, z1 - 1, xa + 1.0, y - 0.01, z1 - 1, xa + 1.0, y - 0.01, z0 + 1, 0, -1, 0, 0, 0.36, (z1 - z0) / 4, 0.64);
    this._use('glowN', 0, 0);
    for (let z = z0 + 4; z < z1 - 2; z += 8) sprite(xa + 0.8, y - 0.25, z, 2.2, 1.25, 1.2, 1.1, 0.002);
  }

  _raceControl(x0, x1, z0, z1, h) {
    col(0.92, 0.92, 0.9, 0.5);
    // three storeys of offices, glass toward the pit road
    quad(x0, 0, z1, x0, 0, z0, x0, h, z0, x0, h, z1, -1, 0, 0, 0, 0.0, (z1 - z0) / 32, 0.5);
    quad(x1, 0, z0, x1, 0, z1, x1, h, z1, x1, h, z0, 1, 0, 0, 0, 0.0, (z1 - z0) / 32, 0.5);
    quad(x0, 0, z0, x1, 0, z0, x1, h, z0, x0, h, z0, 0, 0, -1, 0, 0, (x1 - x0) / 32, 0.5);
    quad(x1, 0, z1, x0, 0, z1, x0, h, z1, x1, h, z1, 0, 0, 1, 0, 0, (x1 - x0) / 32, 0.5);
    col(0.6, 0.62, 0.66, 0.2);
    quad(x0 - 2, h, z0 - 1, x1, h, z0 - 1, x1, h, z1 + 1, x0 - 2, h, z1 + 1, 0, 1, 0, 0.002, 0.345, 0.008, 0.35);
  }

  _lampPost(x, z, h, pool) {
    this._use('conc', x, z);
    col3(C_METAL, 0.2);
    beam(x, 0, z, x, h, z, 0.1, 0.1, 0.7);
    box(x, h - 0.1, z, 0.9, 0.25, 0.5, 0, 6, 6, 3);
    this._use('glowN', 0, 0);
    sprite(x, h - 0.3, z, 3.6, 1.45, 1.05, 0.62, 0.0035);
    if (pool) decal(x, 0.09, z, 11, 0.16, 0.12, 0.07);
  }

  // ------------------------------------------------------------ grandstands

  // One straight stand section tangent to the track at s. d0: horizontal offset of the
  // front (negative: outside). rows of depth rd and rise rh, first row at baseY.
  _standSection(s, d0, len, rows, baseY, { roof = false, banner = true, seat = SEAT_BLUE, ads = false } = {}) {
    this.toWorld(s, 0, _a);
    const h = _a.heading, tx = Math.sin(h), tz = Math.cos(h), nx = Math.cos(h), nz = -Math.sin(h);
    const ox = -nx, oz = -nz;                         // away from the track
    const fx = _a.x + nx * d0, fz = _a.z + nz * d0;
    const RD = 0.85, RH = 0.45, depth = rows * RD, top = baseY + rows * RH;
    const P = (a, b) => [fx + tx * a + ox * b, fz + tz * a + oz * b];
    const hl = len / 2;
    const Q = (a0, b0, y0, a1, b1, y1, a2, b2, y2, a3, b3, y3, hb, hy, u0, v0, u1, v1) => {
      const p0 = P(a0, b0), p1 = P(a1, b1), p2 = P(a2, b2), p3 = P(a3, b3);
      quad(p0[0], y0, p0[1], p1[0], y1, p1[1], p2[0], y2, p2[1], p3[0], y3, p3[1], ox * hb, hy, oz * hb, u0, v0, u1, v1);
    };
    // rows: riser and tread (steps), and the fans' card standing at the seat backs; u in metres
    // along the row from an offset of its own (whole seats), so every row seats a different crowd
    const rr = lcg(Math.floor(s * 7.3) + 11), CARD = 1.62;
    for (let r = 0; r < rows; r++) {
      const y0 = baseY + r * RH, b0 = r * RD, T = y0 + RH, sh = 0.9 + 0.1 * (r / rows);
      const uo = 600 + Math.floor(rr() * 14000) * 0.5, ua = uo + len, ub = uo;
      this._use('crowd', fx, fz);
      col(seat[0] * sh, seat[1] * sh, seat[2] * sh, 0.35);
      Q(hl, b0, y0, -hl, b0, y0, -hl, b0, T, hl, b0, T, -1, 0, ua, 0, ub, RH);
      Q(hl, b0, T, -hl, b0, T, -hl, b0 + RD, T, hl, b0 + RD, T, 0, 1, ua, 10, ub, 10 + RD);
      this._use('people', fx, fz);
      Q(hl, b0 + 0.66, T + 0.28, -hl, b0 + 0.66, T + 0.28, -hl, b0 + 0.66, T + CARD, hl, b0 + 0.66, T + CARD, -1, 0, ua, 0.28, ub, CARD);
    }
    this._use('conc', fx, fz);
    col3(C_STAND, 0.4);
    Q(hl, 0, 0, -hl, 0, 0, -hl, 0, baseY + 1.0, hl, 0, baseY + 1.0, -1, 0, 0, 0, len / 6, (baseY + 1) / 6);   // front wall
    col3(C_STAND_DK, 0.25);
    for (const a of [-hl, hl]) {
      const sgn = a < 0 ? -1 : 1, p0 = P(a, 0), p1 = P(a, depth), p2 = P(a, depth), p3 = P(a, 0);
      quad(p0[0], 0, p0[1], p1[0], 0, p1[1], p2[0], top + 1.2, p2[1], p3[0], baseY + 1.0, p3[1], tx * sgn, 0, tz * sgn, 0, 0, depth / 6, top / 6);
    }
    col3(C_STAND, 0.25);
    Q(-hl, depth, top, hl, depth, top, hl, depth, top + 1.2, -hl, depth, top + 1.2, -1, 0, 0, 0, len / 6, 0.2);   // rear parapet
    // back wall: office facade with lit windows, two bands of storeys
    this._use('bldg', fx, fz);
    col(0.9, 0.89, 0.86, 0.15);
    const bh = (top + 1.2) / 2;
    Q(-hl, depth, 0, hl, depth, 0, hl, depth, bh, -hl, depth, bh, 1, 0, 0, 0, len / 32, 0.5);
    Q(-hl, depth, bh, hl, depth, bh, hl, depth, 2 * bh, -hl, depth, 2 * bh, 1, 0, 0.25, 0, 0.25 + len / 32, 0.5);
    this._use('conc', fx, fz);
    col3(C_STAND_DK, 0.1);
    Q(-hl, depth, top + 1.2, hl, depth, top + 1.2, hl, depth + 0.4, top + 1.2, -hl, depth + 0.4, top + 1.2, 0, 1, 0, 0, 0, 0.1, 0.1);
    // the model kit's back facade (medium and high), 1.5 m outside the wall above, which stays
    // (it casts the stand's shadow, and is what low shows): 4 m bays (the concourse, gates,
    // braced bays), stair towers and both ends, the sign band in the seats' colour; drawn only
    // while the camera is outside the stand
    {
      const ML = this._ml, yaw = h - Math.PI / 2, cls = rows >= 30 ? 'm' : rows >= 16 ? 't' : 'b';
      const n = Math.max(1, Math.round(len / 4)), bw = len / n, pb = P(0, depth), grp = ML.group(pb[0], pb[1], ox, oz);
      const band = [seat[0] * 1.6 + 0.01, seat[1] * 1.6 + 0.01, seat[2] * 1.6 + 0.01];
      const gates = new Set([n >> 1]);
      if (n >= 12) { gates.add(4); gates.add(n - 5); }
      for (let i = 0; i < n; i++) {
        const p = P(-hl + i * bw, depth), kind = gates.has(i) ? 'g' : (n >= 6 && i % 4 === 1) ? 'x' : 'b';
        const ad = atlasUV(adRect((Math.floor(s * 0.37) + (i >> 1)) % ADS.length));
        const gate = kind === 'g' ? atlasUV(adRect(ADS_GATE[(Math.floor(s) + i) % ADS_GATE.length])) : null;
        ML.add(`gs${kind}_${cls}`, false, p[0], 0, p[1], yaw, bw / 4, 1, 1, band, hash01(p[0], p[1], 11), gate, ad, grp);
      }
      for (const a of [-hl, hl - 0.3]) { const p = P(a, depth); ML.add('gse_' + cls, false, p[0], 0, p[1], yaw, 1, 1, 1, null, 0, null, null, grp); }
      const towers = cls === 't' ? [-hl + bw] : [-hl + bw + 0.2, hl - bw - 5.8];
      for (const a of towers) { const p = P(a, depth); ML.add('gst_' + cls, false, p[0], 0, p[1], yaw, 1, 1, 1, band, hash01(p[0], p[1], 12), null, null, grp); }
    }
    // ads along the front wall
    if (ads) {
      this._use('sign', fx, fz);
      col(1, 1, 1, 0);
      for (let a = -hl + 5, i = Math.floor(s); a < hl - 3; a += 9, i++) {
        const c = P(a, -0.03);
        panel(c[0], baseY * 0.5 + 0.4, c[1], nx, nz, 3.6, 1.8, atlasUV(adRect(((i % ADS.length) + ADS.length) % ADS.length)));
      }
    }
    if (banner && !roof) {
      this._use('sign', fx, fz);
      col(1, 1, 1, 0);
      const c = P(0, depth - 0.1);
      beam(P(-7, depth + 0.2)[0], top + 1.2, P(-7, depth + 0.2)[1], P(-7, depth + 0.2)[0], top + 4.6, P(-7, depth + 0.2)[1], 0.12, 0.12);
      beam(P(7, depth + 0.2)[0], top + 1.2, P(7, depth + 0.2)[1], P(7, depth + 0.2)[0], top + 4.6, P(7, depth + 0.2)[1], 0.12, 0.12);
      panel(c[0], top + 3.2, c[1], nx, nz, 16, 2.0, atlasUV(R_BANNER));
    }
    if (roof) {
      const yf = top + 6.4, yb = top + 8.2, bf = -2.6, bb = depth + 1.0;
      // deck, underside, fascias, columns: code-built stand-ins for the kit's roof bays and
      // cantilever trusses (see ovalmodels.js); the ends, banners and lamps stay
      this._use('concK', fx, fz);
      col3(C_ROOF, 0.1);
      Q(-hl, bf, yf, hl, bf, yf, hl, bb, yb, -hl, bb, yb, 0, 1, 0, 0, 0, len / 6, (bb - bf) / 6);
      col3(C_ROOF_UNDER, 0.2);
      Q(-hl, bf, yf - 0.5, hl, bf, yf - 0.5, hl, bb, yb - 0.5, -hl, bb, yb - 0.5, 0, -1, 0, 0, 0, len / 6, (bb - bf) / 6);
      col3(C_ROOF, 0.15);
      Q(hl, bf, yf - 2.2, -hl, bf, yf - 2.2, -hl, bf, yf, hl, bf, yf, -1, 0, 0, 0, len / 6, 0.4);    // fascia
      Q(-hl, bb, yb - 0.5, hl, bb, yb - 0.5, hl, bb, yb, -hl, bb, yb, 1, 0, 0, 0, len / 6, 0.1);
      this._use('conc', fx, fz);
      for (const a of [-hl, hl]) {
        const sgn = a < 0 ? -1 : 1, p0 = P(a, bf), p1 = P(a, bb);
        quad(p0[0], yf - 2.2, p0[1], p1[0], yb - 0.5, p1[1], p1[0], yb, p1[1], p0[0], yf, p0[1], tx * sgn, 0, tz * sgn, 0, 0, 1, 0.3);
      }
      this._use('concK', fx, fz);
      col3(C_METAL, 0.1);
      const ML = this._ml, yaw = h - Math.PI / 2;
      for (let a = -hl + 4; a <= hl - 4 + 0.01; a += (len - 8) / Math.max(1, Math.round((len - 8) / 16))) {
        const p = P(a, depth + 0.6);
        beam(p[0], top + 1.2, p[1], p[0], yb - 0.4, p[1], 0.25, 0.25);
        const q = P(a, depth * 0.4);
        beam(p[0], yb - 0.6, p[1], q[0], yf + (yb - yf) * 0.55 - 0.6, q[1], 0.12, 0.2);
        const t = P(a, 0);
        ML.add('roof_truss', false, t[0], 0, t[1], yaw, 1, 1, 1, null, 0, null, null);
      }
      const nb = Math.max(1, Math.round(len / 4)), rbw = len / nb;
      for (let i = 0; i < nb; i++) { const p = P(-hl + i * rbw, 0); ML.add('roof_bay', false, p[0], 0, p[1], yaw, rbw / 4, 1, 1, null, 0, null, null); }
      // banners on the fascia and lit strip under the roof
      this._use('sign', fx, fz);
      col(1, 1, 1, 0);
      for (let a = -hl + 12; a < hl - 8; a += 22) { const c = P(a, bf - 0.03); panel(c[0], yf - 1.1, c[1], nx, nz, 15, 1.9, atlasUV(R_BANNER)); }
      this._use('lamp', fx, fz);
      col(1, 1, 1, 0);
      Q(-hl, bf + 0.6, yf - 0.58, hl, bf + 0.6, yf - 0.58, hl, bf + 1.4, yf - 0.53, -hl, bf + 1.4, yf - 0.53, 0, -1, 0, 0, 0.36, len / 4, 0.64);
      this._use('glowN', 0, 0);
      for (let a = -hl + 3; a < hl; a += 6) { const c = P(a, bf + 1); sprite(c[0], yf - 0.9, c[1], 2.4, 1.3, 1.25, 1.15, 0.0022); }
    }
    return { fx, fz, top };
  }

  // Press box and suites on top of the main grandstand roof: two glazed storeys facing the
  // track, a plant deck and the venue's name on top.
  _pressBox() {
    this.toWorld(0, 0, _a);
    const xf = _a.x - (W + 12), depth = 30 * 0.85, top = 3.0 + 30 * 0.45, yb = top + 8.2;
    const x0 = xf - 9, x1 = xf - depth + 1, z0 = -34, z1 = 34, y0 = yb - 0.6, y1 = y0 + 7.2;
    this._use('bldg', x0, 0);
    col(0.95, 0.95, 0.93, 0.25);
    quad(x0, y0, z1, x0, y0, z0, x0, y1, z0, x0, y1, z1, 1, 0, 0, 0, 0.0, (z1 - z0) / 32, 0.33);         // glass toward the track
    col(0.8, 0.79, 0.76, 0.15);
    quad(x1, y0, z0, x1, y0, z1, x1, y1, z1, x1, y1, z0, -1, 0, 0, 0.25, 0.0, 0.25 + (z1 - z0) / 32, 0.33);
    quad(x0, y0, z0, x1, y0, z0, x1, y1, z0, x0, y1, z0, 0, 0, -1, 0, 0, (x0 - x1) / 32, 0.33);
    quad(x1, y0, z1, x0, y0, z1, x0, y1, z1, x1, y1, z1, 0, 0, 1, 0, 0, (x0 - x1) / 32, 0.33);
    this._use('conc', x0, 0);
    col3(C_ROOF, 0.1);
    box((x0 + x1) / 2 + 0.6, y1, 0, x0 - x1 + 2.4, 0.5, z1 - z0 + 2.4, 0, 6, 6, 3);                       // roof slab with an overhang
    col3(C_DARKMETAL, 0.1);
    box((x0 + x1) / 2, y0 - 0.2, 0, x0 - x1, 0.4, z1 - z0, 0, 6, 6, 1);
    box((x0 + x1) / 2 - 3, y1 + 0.5, -14, 6, 1.6, 9, 0, 6, 6, 1);                                         // plant on the roof
    box((x0 + x1) / 2 - 3, y1 + 0.5, 16, 5, 1.3, 7, 0, 6, 6, 1);
    col3(C_STAND, 0.15);
    for (let z = z0 + 2; z <= z1 - 1; z += 4.25) box(x0 + 0.15, y0 + 3.45, z, 0.3, 0.3, 0.3, 0, 6, 6, 3);   // mullion caps
    box(x0 + 0.2, y0 + 3.5, 0, 0.4, 0.25, z1 - z0, 0, 6, 6, 3);                                           // floor line between the storeys
    // the venue's name along the top
    this._use('sign', x0, 0);
    col(1, 1, 1, 0);
    panel(x0 + 0.6, y1 + 1.6, 0, 1, 0, 30, 3.75, atlasUV(R_BANNER));
    this._use('conc', x0, 0);
    col3(C_DARKMETAL, 0.1);
    for (const z of [-12, 12]) beam(x0 + 0.4, y1 + 0.5, z, x0 + 0.4, y1 + 3.5, z, 0.12, 0.12);
  }

  _buildStands() {
    const L = this.lapLength, sp = L / 24, kc = this._kc;
    // main grandstand: five roofed sections along the main straight, centred on the roof lights
    for (let k = -2; k <= 2; k++) this._standSection(k * sp, -(W + 12), sp - 4.5, 30, 3.0, { roof: true, ads: true, seat: k % 2 ? SEAT_GREY : SEAT_BLUE });
    this._pressBox();
    // turn stands: pairs between the light towers through each arc
    for (let i = 0; i < 24; i++) for (const f of [0.25, 0.75]) {
      const s = (i + f) * sp;
      if (this.curvature(s) < 0.95 * kc || this.curvature(s - 16) < 0.95 * kc || this.curvature(s + 16) < 0.95 * kc) continue;
      this._standSection(s, -(W + 21), 30, 16, 4.6, { seat: i % 2 ? SEAT_RED : SEAT_BLUE });
    }
    // backstretch stands
    const sB = L / 2;
    for (let i = 0; i < 24; i++) {
      const s = (i + 0.5) * sp;
      if (Math.abs(s - sB) > 2.2 * sp) continue;
      this._standSection(s, -(W + 13), sp - 11, 14, 2.6, { seat: SEAT_GREEN });
    }
  }

  // ------------------------------------------------------------ floodlights

  _buildLights() {
    const L = this.lapLength, sp = L / 24;
    for (let i = 0; i < 24; i++) {
      const s = i * sp, a = s > L / 2 ? s - L : s;
      if (Math.abs(a) < 2.5 * sp) this._roofLight(s);
      else {
        const b = this.banking(s), foot = W * Math.cos(b) + WALL_T + SERVICE + EMB * 2 * W * Math.sin(b);
        this._tower(s, -Math.max(W + 10.5, foot + 2.2));
      }
    }
  }

  _pool(x, z, r, w) {
    if (this._nfp >= NFP) return;
    const hd = this._lastHead;
    if (hd) this._shared.uFH.value[this._nfp].set(hd[0], hd[1], hd[2], w);
    this._shared.uFP.value[this._nfp++].set(x, z, 1 / (r * r), w);
  }

  // Lamp head at (hx,hy,hz) aimed at (ax,ay,az): frame box, lamp face, sprites.
  _head(hx, hy, hz, ax, ay, az, hw, hh) {
    let wx = ax - hx, wy = ay - hy, wz = az - hz;
    const l = Math.hypot(wx, wy, wz); wx /= l; wy /= l; wz /= l;
    let ux = wz, uz = -wx; const lu = Math.hypot(ux, uz); ux /= lu; uz /= lu;              // horizontal, right of the beam
    const vx = wy * uz, vy = wz * ux - wx * uz, vz = -wy * ux;                             // w x u: up-ish
    const C = (a, b, c) => [hx + ux * a + vx * b + wx * c, hy + vy * b + wy * c, hz + uz * a + vz * b + wz * c];
    // the beam: a cone of 12 sides from the lamp face (as wide as the head) to 20 m across at the aim point
    this._use('beam', hx, hz);
    col(1, 1, 1, 1);
    const NB = 10, r0 = Math.max(hw, hh) * 0.8, r1 = 16, len = l * 0.78;      // the last fifth was faded out anyway: cut, it is fill
    for (let i = 0; i < NB; i++) {
      const a0 = i / NB * TWO_PI, a1 = (i + 1) / NB * TWO_PI, c0 = Math.cos(a0), s0 = Math.sin(a0), c1 = Math.cos(a1), s1 = Math.sin(a1);
      const P = (c, sn, r, t) => [hx + (ux * c + vx * sn) * r + wx * t, hy + vy * sn * r + wy * t, hz + (uz * c + vz * sn) * r + wz * t];
      const N = (c, sn) => { const k = (r1 - r0) / len; let x = ux * c + vx * sn - wx * k, y = vy * sn - wy * k, z = uz * c + vz * sn - wz * k; const q = Math.hypot(x, y, z); return [x / q, y / q, z / q]; };
      const pa = P(c0, s0, r0, 0.4), pb = P(c1, s1, r0, 0.4), pc = P(c1, s1, r1, len), pd = P(c0, s0, r1, len), na = N(c0, s0), nb = N(c1, s1);
      const n = put(pa[0], pa[1], pa[2], na[0], na[1], na[2], 0, 0, 0);
      put(pb[0], pb[1], pb[2], nb[0], nb[1], nb[2], 0, 0, 1); put(pc[0], pc[1], pc[2], nb[0], nb[1], nb[2], 1, 0, 2); put(pd[0], pd[1], pd[2], na[0], na[1], na[2], 1, 0, 3);
      B.i.push(n, n + 2, n + 1, n, n + 3, n + 2);
    }
    this._lastHead = [hx, hy, hz];
    this._use('conc', hx, hz);
    col3(C_DARKMETAL, 0);
    const d = 0.35;
    const faces = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, -1]];
    for (const [fa, fb, fc] of faces) {
      // corners of the face perpendicular to the axis (fa,fb,fc)
      let c0, c1, c2, c3;
      if (fa) { c0 = C(fa * hw, -hh, -d); c1 = C(fa * hw, -hh, d); c2 = C(fa * hw, hh, d); c3 = C(fa * hw, hh, -d); }
      else if (fb) { c0 = C(-hw, fb * hh, -d); c1 = C(hw, fb * hh, -d); c2 = C(hw, fb * hh, d); c3 = C(-hw, fb * hh, d); }
      else { c0 = C(-hw, -hh, -d); c1 = C(hw, -hh, -d); c2 = C(hw, hh, -d); c3 = C(-hw, hh, -d); }
      const nxh = ux * fa + vx * fb + wx * fc, nyh = vy * fb + wy * fc, nzh = uz * fa + vz * fb + wz * fc;
      quad(c0[0], c0[1], c0[2], c1[0], c1[1], c1[2], c2[0], c2[1], c2[2], c3[0], c3[1], c3[2], nxh, nyh, nzh, 0, 0, 0.2, 0.2);
    }
    this._use('lamp', hx, hz);
    col(1, 1, 1, 0);
    const p0 = C(hw, -hh, d), p1 = C(-hw, -hh, d), p2 = C(-hw, hh, d), p3 = C(hw, hh, d);
    quad(p0[0], p0[1], p0[2], p1[0], p1[1], p1[2], p2[0], p2[1], p2[2], p3[0], p3[1], p3[2], wx, wy, wz, 0, 0, 1, 1);
    this._use('glowN', 0, 0);
    for (let i = 0; i < 6; i++) for (let k = 0; k < 3; k++) {
      const p = C(hw * (-1 + (i + 0.5) / 3), hh * (-1 + (k + 0.5) / 1.5), d + 0.15);
      sprite(p[0], p[1], p[2], 1.1, 1.25, 1.25, 1.2, 0.0016);
    }
    const c = C(0, 0, d + 1.2);
    sprite(c[0], c[1], c[2], 13, 0.55, 0.55, 0.52, 0.0045);
  }

  _tower(s, d) {
    this.toWorld(s, 0, _a);
    const nx = Math.cos(_a.heading), nz = -Math.sin(_a.heading);
    const x = _a.x + nx * d, z = _a.z + nz * d;
    this._use('conc', x, z);
    col3(C_METAL, 0.25);
    beam(x, 0, z, x, TOWER_H, z, 0.75, 0.75, 0.45);
    box(x, 0, z, 2.4, 0.6, 2.4, _a.heading, 6, 6, 1);
    col3(C_DARKMETAL, 0.1);
    box(x + nx * 0.6, TOWER_H - 1.6, z + nz * 0.6, 7.6, 0.25, 2.2, _a.heading, 6, 6, 3);   // service platform
    this.toWorld(s, -1, _b);
    this._head(x + nx * 0.9, TOWER_H + 1.3, z + nz * 0.9, _b.x, _b.y, _b.z, 3.4, 1.9);
    this._pool(_b.x, _b.z, 44, 1.0);
  }

  // Lamp head on the front edge of the main grandstand roof.
  _roofLight(s) {
    this.toWorld(s, 0, _a);
    const nx = Math.cos(_a.heading), nz = -Math.sin(_a.heading), d = -(W + 12) + 1.4;
    const RH = 0.45, top = 3.0 + 30 * RH, y = top + 6.4 + 2.1;
    const x = _a.x + nx * d, z = _a.z + nz * d;
    this.toWorld(s, 0.5, _b);
    this._head(x, y, z, _b.x, _b.y, _b.z, 3.0, 1.6);
    this._pool(_b.x, _b.z, 44, 1.0);
  }

  // ------------------------------------------------------------ gantry over the line, scoreboard pylon

  _buildGantryAndPylon() {
    const sG = 3.5;
    this.toWorld(sG, -W, _a);
    const nx = Math.cos(_a.heading), nz = -Math.sin(_a.heading), tx = Math.sin(_a.heading), tz = Math.cos(_a.heading);
    const dOut = -W * Math.cos(_a.bank) - WALL_T - 2.4, yOut = _a.y;
    this.toWorld(sG, 0, _b);
    const cx = _b.x, cz = _b.z;
    const dIn = W * Math.cos(_a.bank) + IWALL_T + 2.0;
    const lo = 8.6, hi = 11.6;
    this._use('conc', cx, cz);
    col3(C_METAL, 0.5);
    for (const [d, y0] of [[dOut, yOut], [dIn, 0]]) {
      for (const o of [-0.7, 0.7]) {
        const x = cx + nx * d + tx * o, z = cz + nz * d + tz * o;
        beam(x, y0, z, x, hi + 0.3, z, 0.22, 0.22);
      }
      box(cx + nx * d, y0, cz + nz * d, 1.6, 0.4, 2.4, _a.heading, 6, 6, 1);
    }
    col3(C_DARKMETAL, 0.5);
    const span = dIn - dOut, mid = (dIn + dOut) / 2;
    box(cx + nx * mid, lo, cz + nz * mid, span + 0.6, hi - lo, 1.5, _a.heading, 6, 6, 3);
    // boards: start/finish toward the approaching cars, lap board on the far side, banner above
    this._use('led', cx, cz);
    col(1, 1, 1, 0);
    const fy = (lo + hi) / 2;
    for (const o of [-1, 1]) {
      const px = cx + nx * (mid + o * 6.4) - tx * 0.77, pz = cz + nz * (mid + o * 6.4) - tz * 0.77;
      panel(px, fy, pz, -tx, -tz, 7.2, 1.8 * 1.0, atlasUV(R_SF));
    }
    panel(cx + nx * mid - tx * 0.77, fy, cz + nz * mid - tz * 0.77, -tx, -tz, 5.2, 2.6, atlasUV(R_LAP));
    panel(cx + nx * mid + tx * 0.77, fy, cz + nz * mid + tz * 0.77, tx, tz, 12, 2.6, atlasUV(R_LAP));
    this._use('sign', cx, cz);
    col(1, 1, 1, 0);
    panel(cx + nx * mid - tx * 0.27, hi + 1.15, cz + nz * mid - tz * 0.27, -tx, -tz, 15, 1.9, atlasUV(R_BANNER));
    panel(cx + nx * mid + tx * 0.27, hi + 1.15, cz + nz * mid + tz * 0.27, tx, tz, 15, 1.9, atlasUV(R_BANNER));
    this._use('conc', cx, cz);
    col3(C_DARKMETAL, 0.3);
    box(cx + nx * mid, hi, cz + nz * mid, 15.6, 2.3, 0.5, _a.heading, 6, 6, 1);
    // flag stand on the outside end
    col3(C_STAND, 0.4);
    box(cx + nx * (dOut + 0.6), hi, cz + nz * (dOut + 0.6), 3.2, 1.1, 2.8, _a.heading, 6, 6, 1);
    col3(C_ROOF, 0.2);
    box(cx + nx * (dOut + 0.6), hi + 3.0, cz + nz * (dOut + 0.6), 3.6, 0.2, 3.2, _a.heading, 6, 6, 3);
    for (const [a, b] of [[-1.5, -1.3], [1.5, -1.3], [-1.5, 1.3], [1.5, 1.3]]) {
      const x = cx + nx * (dOut + 0.6 + a) + tx * b, z = cz + nz * (dOut + 0.6 + a) + tz * b;
      beam(x, hi + 1.1, z, x, hi + 3.0, z, 0.05, 0.05);
    }

    // scoreboard pylon in the infield, facing the main grandstand
    const px = this._xm + W + 88, pz = 0;
    this._use('conc', px, pz);
    col3(C_STAND_DK, 0.2);
    box(px, 0, pz, 3.4, 2.2, 8.4, 0, 6, 6, 1);
    col3(C_DARKMETAL, 0.1);
    box(px, 2.2, pz, 1.6, 23.2, 6.6, 0, 6, 6, 1);
    col3(TEAM[1], 0.1);
    box(px, 25.4, pz, 2.0, 1.4, 7.2, 0, 6, 6, 1);
    this._use('led', px, pz);
    col(1, 1, 1, 0);
    panel(px - 0.82, 13.8, pz, -1, 0, 6.4, 19.2, atlasUV(R_PYLON));
    panel(px + 0.82, 13.8, pz, 1, 0, 6.4, 19.2, atlasUV(R_PYLON));
  }

  // ------------------------------------------------------------ parking lots

  _buildParking() {
    const e = this.extent, xm = this._xm, xb = -xm;
    // lots: [x0, x1, z0, z1] in world space; stalls run in tiles of 26 m (along x) by 18 m (along z)
    this._lots = [
      [xm - W - 150, xm - W - 76, -234, 234],
      [xb + W + 74, xb + W + 152, -208, 208],
      [-156, 156, e.z1 + W + 72, e.z1 + W + 144],
      [-156, 156, e.z0 - W - 144, e.z0 - W - 72],
    ];
    this._stalls = [];
    for (const [x0, x1, z0, z1] of this._lots) {
      // snap to whole tiles so the stall grid matches the texture
      const nxT = Math.floor((x1 - x0) / 26), nzT = Math.floor((z1 - z0) / 18);
      const ax = (x0 + x1) / 2 - nxT * 13, az = (z0 + z1) / 2 - nzT * 9, bx = ax + nxT * 26, bz = az + nzT * 18;
      this._use('lot', ax, az);
      col(1, 1, 1, 0);
      quad(ax, 0.05, az, bx, 0.05, az, bx, 0.05, bz, ax, 0.05, bz, 0, 1, 0, 0, 0, nxT, nzT);
      for (let i = 0; i < nxT * 10; i++) for (let k = 0; k < nzT * 2; k++) {
        const x = ax + (i + 0.5) * 2.6, z = az + Math.floor(k / 2) * 18 + (k % 2 ? 15.25 : 2.75);
        this._stalls.push(x, z, k % 2);
      }
      // lot lamps
      for (let x = ax + 13; x < bx; x += 52) for (let z = az + 9; z < bz; z += 36) this._lampPost(x, z, 11, true);
      // access to the perimeter road
    }
    // roads out to the horizon from the main and back lots
    this._use('overlay', 0, 0);
    col(0.9, 0.9, 0.9, 0);
    for (const [xa, xb2] of [[-GROUND_FAR - 120, this._lots[0][0]], [this._lots[1][1], GROUND_FAR + 120]]) {
      quad(xa, 0.03, -5, xb2, 0.03, -5, xb2, 0.03, 5, xa, 0.03, 5, 0, 1, 0, xa / 6, -5 / 6, xb2 / 6, 5 / 6);
    }
    // gaps between the lots and the perimeter road
    const pr = (xa, xb2, za, zb) => quad(xa, 0.03, za, xb2, 0.03, za, xb2, 0.03, zb, xa, 0.03, zb, 0, 1, 0, xa / 6, za / 6, xb2 / 6, zb / 6);
    pr(xm - PERIM_IN - 1, this._lots[0][0] + 6, -5, 5);
    pr(this._lots[1][1] - 6, xb + PERIM_IN + 1, -5, 5);
    pr(-5, 5, e.z1 + PERIM_IN - 2, e.z1 + W + 72 + 8);
    pr(-5, 5, e.z0 - W - 72 - 8, e.z0 - PERIM_IN + 2);
  }

  // ------------------------------------------------------------ meshes

  _finishMeshes() {
    for (const key in this._geos) {
      const arr = this._geos[key], kind = KINDS[key] || {};
      for (let q = 0; q < arr.length; q++) {
        const g = arr[q];
        if (!g || g.nv === 0) continue;
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.Float32BufferAttribute(g.p, 3));
        geo.setAttribute('normal', new THREE.Float32BufferAttribute(g.n, 3));
        geo.setAttribute('color', new THREE.Float32BufferAttribute(g.c, 4));
        geo.setAttribute('uv', new THREE.Float32BufferAttribute(g.u, 2));
        geo.setIndex(g.nv > 65535 ? new THREE.Uint32BufferAttribute(g.i, 1) : new THREE.Uint16BufferAttribute(g.i, 1));
        geo.computeBoundingSphere();
        if (kind.glow) geo.boundingSphere.radius += 20;
        const mesh = new THREE.Mesh(geo, this._mat[key]);
        mesh.castShadow = !!kind.cast; mesh.receiveShadow = !!kind.recv;
        mesh.matrixAutoUpdate = false;
        if (kind.glow) mesh.renderOrder = 5;
        if (kind.order) mesh.renderOrder = kind.order;
        mesh.name = `oval-${key}-${q}`;
        mesh.userData.kind = key;
        this.group.add(mesh);
        this._meshes.push(mesh);
        this._stats.triangles += g.i.length / 3;
        if (key === 'glowN') (this._glowMeshes || (this._glowMeshes = [])).push(mesh);
        if (key === 'glowFar') this._glowFar = mesh;
        if (key === 'beam') (this._beamMeshes || (this._beamMeshes = [])).push(mesh);
        if (key === 'wall') (this._wallMeshes || (this._wallMeshes = [])).push(mesh);
        if (key === 'metalK' || key === 'concK') this._oldK.push(mesh);
        // the renderer (for uploads) and the camera that draws the frame (for the trees' levels
        // of detail; not the reflection probe's cube faces)
        if (key === 'road' || key === 'grass' || key === 'tarmac') mesh.onBeforeRender = (r, sc, cam) => {
          this._renderer = r;
          if (cam.isPerspectiveCamera && !(cam.fov === 90 && cam.aspect === 1)) this._camera = cam;
        };
      }
    }
    this._geos = null;
    this._stats.meshes = this._meshes.length;
  }

  _mergeGeo(list) {
    let n = 0;
    const parts = list.map((g) => { const ng = g.index ? g.toNonIndexed() : g; n += ng.attributes.position.count; return ng; });
    const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3), colr = new Float32Array(n * 3);
    let o = 0;
    for (const g of parts) {
      if (!g.attributes.normal) g.computeVertexNormals();
      pos.set(g.attributes.position.array, o * 3); nor.set(g.attributes.normal.array, o * 3); colr.set(g.attributes.color.array, o * 3);
      o += g.attributes.position.count;
    }
    const out = new THREE.BufferGeometry();
    out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    out.setAttribute('color', new THREE.BufferAttribute(colr, 3));
    for (const g of list) g.dispose();
    for (const g of parts) g.dispose();
    return out;
  }

  _tint(geo, r, g, b) {
    const n = geo.attributes.position.count, c = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { c[i * 3] = r; c[i * 3 + 1] = g; c[i * 3 + 2] = b; }
    geo.setAttribute('color', new THREE.BufferAttribute(c, 3));
    return geo;
  }

  // ------------------------------------------------------------ trees

  _inLot(x, z, m) {
    for (const [x0, x1, z0, z1] of this._lots) if (x > x0 - m && x < x1 + m && z > z0 - m && z < z1 + m) return true;
    return false;
  }

  // One plant for the tree kit: cell (0 linden, 1 plane, 2 conifer, 3 wide bush, 8 hedge clump,
  // 9 poplar, 10 round shrub, 11 flowering shrub; -1 a linden or a plane), height in metres.
  // Species variant, size jitter, turn and tint come from a hash of the position, so the
  // random streams that lay out the venue are left as they were.
  _plant(list, cell, x, y, z, h) {
    list.reserve(1);
    let hs = (Math.imul(Math.round(x * 8) | 0, 73856093) ^ Math.imul(Math.round(z * 8) | 0, 19349663)) >>> 0;
    hs = Math.imul(hs ^ (hs >>> 15), 2246822519) >>> 0; hs = (hs ^ (hs >>> 13)) >>> 0;
    const u1 = ((hs >>> 8) & 255) / 255, u2 = ((hs >>> 16) & 255) / 255, u3 = ((hs >>> 24) & 255) / 255;
    if (cell < 0) cell = u3 < 0.55 ? 0 : 1;
    const f = list.f, o = list.n * TREE_STRIDE, t = 0.9 + 0.2 * u3;
    f[o] = cell; f[o + 1] = x; f[o + 2] = y; f[o + 3] = z; f[o + 4] = u1 * TWO_PI;
    f[o + 5] = h * (0.9 + 0.2 * u2); f[o + 6] = h * (0.92 + 0.16 * u1);
    f[o + 7] = t * (0.86 + 0.28 * u2); f[o + 8] = t * (0.95 + 0.1 * u1); f[o + 9] = t * (0.8 + 0.3 * u1);
    f[o + 10] = 0; f[o + 11] = 0; f[o + 12] = 0; f[o + 13] = 0; f[o + 14] = hs % 6; f[o + 15] = 0;
    list.n++;
  }

  // Planting round the venue (tree kit only): poplar avenues along the two roads out, a hedge
  // with the odd tree along the outside of the perimeter road, shrubs along the infield's
  // service road and round the scoreboard plaza and the lake.
  _landscape(L) {
    const r = lcg(4711), xm = this._xm, rx = Math.abs(xm) + 40;
    const clear = (x, z, m) => !this._inLot(x, z, m) && !(Math.abs(z) < 9 && Math.abs(x) > rx - 30) && !(Math.abs(x) < 9 && Math.abs(z) > 200);
    for (const [xa, xb] of [[-GROUND_FAR - 60, this._lots[0][0] - 8], [this._lots[1][1] + 8, GROUND_FAR + 60]]) {
      for (let x = xa; x < xb; x += 10 + r() * 3) for (const z of [-10.5, 10.5]) {
        if (r() < 0.08) continue;
        const rad = Math.hypot(x, z), gy = rad > 700 ? Math.max(0, this._hillHeight(rad, Math.atan2(z, x))) : 0;
        this._plant(L, 9, x + (r() - 0.5), gy - 0.1, z + (r() - 0.5) * 0.6, 14 + r() * 3);
      }
    }
    const NR = this._nr;
    for (let j = 0; j < NR; j += 4 + ((r() * 3) | 0)) {
      const d = -(PERIM_OUT + 3.5 + r() * 1.5), x = this._px(j, d), z = this._pz(j, d);
      if (!clear(x, z, 4)) continue;
      const k = r();
      if (k < 0.14) this._plant(L, -1, x - this._rnx[j] * 2.5, 0, z - this._rnz[j] * 2.5, 8 + r() * 3);
      else if (k < 0.85) this._plant(L, 8, x, 0, z, 1.3 + r() * 0.4);
      else this._plant(L, k < 0.93 ? 3 : 10, x, 0, z, 1.5 + r() * 0.5);
    }
    const xr = xm + W + 112;
    for (let z = -104; z <= 104; z += 6 + r() * 4) {
      if (Math.abs(z) < 18 || r() < 0.3) continue;
      this._plant(L, r() < 0.6 ? 8 : 10, xr + (r() < 0.5 ? -6.5 : 6.5), 0, z, 1.3 + r() * 0.5);
    }
    for (let i = 0; i < 14; i++) {
      const a = i / 14 * TWO_PI, x = xm + W + 88 + Math.cos(a) * 15, z = Math.sin(a) * 18;
      if (Math.abs(z) < 4 && x < xm + W + 88) continue;
      this._plant(L, i % 3 === 0 ? 11 : 10, x, 0, z, 1.4 + r() * 0.5);
    }
    const lk = this._lake;
    if (lk) for (let i = 0; i < 34; i++) {
      const a = r() * TWO_PI, k = 1.13 + r() * 0.1, x = lk.x + Math.cos(a) * lk.ax * k, z = lk.z + Math.sin(a) * lk.az * k;
      if (!this._inInfield(x, z, 5)) continue;
      this._plant(L, [3, 10, 11, 8][(r() * 4) | 0], x, 0, z, 1.4 + r() * 0.7);
    }
  }

  _buildTrees() {
    const n = QUALITY.high.trees;
    // conifer: two tiers; broadleaf: three soft-shaded blobs (normals pointing out from each
    // blob's centre, tipped up), darker underneath
    const coneA = this._tint(new THREE.ConeGeometry(2.5, 5.2, 8, 1, true).translate(0, 4.4, 0), 0.13, 0.25, 0.11);
    const coneA2 = this._tint(new THREE.ConeGeometry(1.8, 4.4, 8, 1, true).translate(0, 7.3, 0), 0.17, 0.31, 0.14);
    const trunkA = this._tint(new THREE.CylinderGeometry(0.22, 0.3, 2.2, 5, 1, true).translate(0, 1.1, 0), 0.28, 0.2, 0.13);
    const blob = (rad, x, y, z, c) => {
      const g = new THREE.IcosahedronGeometry(rad, 0).scale(1, 0.85, 1).translate(x, y, z);
      const p = g.attributes.position, nrm = g.attributes.normal, colr = new Float32Array(p.count * 3);
      for (let i = 0; i < p.count; i++) {
        const dx = p.getX(i) - x, dy = p.getY(i) - y, dz = p.getZ(i) - z, l = Math.hypot(dx, dy + rad * 0.5, dz);
        nrm.setXYZ(i, dx / l, (dy + rad * 0.5) / l, dz / l);
        const k = 0.75 + 0.35 * (dy / rad + 0.85) / 1.7;
        colr[i * 3] = c[0] * k; colr[i * 3 + 1] = c[1] * k; colr[i * 3 + 2] = c[2] * k;
      }
      g.setAttribute('color', new THREE.BufferAttribute(colr, 3));
      return g;
    };
    const crownB = blob(2.5, 0, 5.4, 0, [0.24, 0.38, 0.15]), crownB2 = blob(1.9, 1.3, 4.3, 0.8, [0.21, 0.34, 0.13]), crownB3 = blob(1.8, -1.1, 4.5, -0.9, [0.26, 0.4, 0.16]);
    const trunkB = this._tint(new THREE.CylinderGeometry(0.25, 0.35, 3.4, 5, 1, true).translate(0, 1.7, 0), 0.3, 0.22, 0.14);
    const geoA = this._mergeGeo([coneA, coneA2, trunkA]), geoB = this._mergeGeo([crownB, crownB2, crownB3, trunkB]);
    this._treesA = new THREE.InstancedMesh(geoA, this._mat.tree, n);
    this._treesB = new THREE.InstancedMesh(geoB, this._mat.tree, n);
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), v = new THREE.Vector3(), sc = new THREE.Vector3(), cl = new THREE.Color(), up = new THREE.Vector3(0, 1, 0);
    const r = lcg(77);
    let nA = 0, nB = 0, tries = 0;
    // the same plants for the tree kit (trees.js): pri, kept on every tier (the infield and the
    // planting added round the venue), and the woodland, cut by tier
    const pri = new TreeList(), wood = new TreeList();
    // infield: clumps round the lake and along the back of the infield first, so every tier keeps them
    const lk = this._lake, put = (x, z, s1, conifer) => {
      if (conifer ? nA >= n : nB >= n) return;
      v.set(x, -0.25, z); q.setFromAxisAngle(up, r() * 6.283); sc.set(s1 * (0.9 + r() * 0.2), s1 * (0.85 + r() * 0.35), s1);
      m4.compose(v, q, sc);
      const g = 0.8 + r() * 0.45;
      cl.setRGB(g * (0.9 + r() * 0.15), g, g * (0.85 + r() * 0.2));
      if (conifer) { this._treesA.setMatrixAt(nA, m4); this._treesA.setColorAt(nA, cl); nA++; }
      else { this._treesB.setMatrixAt(nB, m4); this._treesB.setColorAt(nB, cl); nB++; }
      this._plant(pri, conifer ? 2 : -1, x, 0, z, s1 * (conifer ? 10.5 : 9.5));
    };
    if (lk) {
      for (let c = 0; c < 9; c++) {
        const a = r() * TWO_PI, k = 1.25 + r() * 0.35, ccx = lk.x + Math.cos(a) * lk.ax * k, ccz = lk.z + Math.sin(a) * lk.az * k;
        for (let i = 0, cnt = 3 + ((r() * 5) | 0); i < cnt; i++) {
          const x = ccx + (r() - 0.5) * 14, z = ccz + (r() - 0.5) * 14;
          const ex = (x - lk.x) / lk.ax, ez = (z - lk.z) / lk.az;
          if (ex * ex + ez * ez < 1.25 || !this._inInfield(x, z, 8) || x < this._xm + W + 120 || Math.abs(Math.abs(z) - 112.5) < 7) continue;
          put(x, z, 0.8 + r() * 0.6, r() < 0.3);
        }
      }
    }
    const L = this.lapLength, rx = Math.abs(this._xm) + 40;
    while ((nA < n || nB < n) && tries++ < 40000) {
      // clumps: pick a centre, then scatter a few trees around it
      const s = r() * L, d = -(W + 78) - Math.pow(r(), 0.9) * 820;
      this.toWorld(s, 0, _a);
      const cx = _a.x + Math.cos(_a.heading) * d, cz = _a.z - Math.sin(_a.heading) * d;
      const cnt = 2 + ((r() * 7) | 0);
      for (let k = 0; k < cnt; k++) {
        const x = cx + (r() - 0.5) * 30, z = cz + (r() - 0.5) * 30;
        if (this._inLot(x, z, 7)) continue;
        if (Math.abs(z) < 12 && Math.abs(x) > rx) continue;                     // the roads out
        const rad = Math.hypot(x, z);
        if (rad > 1250) continue;
        const gy = rad > 700 ? Math.max(0, this._hillHeight(rad, Math.atan2(z, x))) : 0;
        const conifer = r() < 0.45;
        if (conifer ? nA >= n : nB >= n) continue;
        const s1 = 0.75 + r() * 0.7;
        v.set(x, gy - 0.25, z); q.setFromAxisAngle(up, r() * 6.283); sc.set(s1 * (0.9 + r() * 0.2), s1 * (0.85 + r() * 0.35), s1);
        m4.compose(v, q, sc);
        const g = 0.8 + r() * 0.45;
        cl.setRGB(g * (0.9 + r() * 0.15), g, g * (0.85 + r() * 0.2));
        if (conifer) { this._treesA.setMatrixAt(nA, m4); this._treesA.setColorAt(nA, cl); nA++; }
        else { this._treesB.setMatrixAt(nB, m4); this._treesB.setColorAt(nB, cl); nB++; }
        this._plant(wood, conifer ? 2 : -1, x, gy - 0.1, z, s1 * (conifer ? 10.5 : 9.5));
      }
    }
    this._treeMax = [nA, nB];
    this._landscape(pri);
    this._plants = { pri, wood, woodN: wood.n };
    for (const t of [this._treesA, this._treesB]) {
      t.castShadow = true; t.receiveShadow = false; t.matrixAutoUpdate = false;
      t.computeBoundingSphere();
      this.group.add(t);
    }
  }

  // ------------------------------------------------------------ parked cars

  _buildCars() {
    const n = QUALITY.high.cars;
    const body = this._tint(new THREE.BoxGeometry(1.85, 0.72, 4.4).translate(0, 0.6, 0), 1, 1, 1);
    const cabin = this._tint(new THREE.BoxGeometry(1.6, 0.55, 2.2).translate(0, 1.22, -0.2), 0.14, 0.15, 0.17);
    this._cars = new THREE.InstancedMesh(this._mergeGeo([body, cabin]), this._mat.car, n);
    const cols = [0xd9dde2, 0x8d939c, 0x2a2d33, 0x15171a, 0xf2f0ea, 0x9c1f1a, 0x1d3f8f, 0x24553a, 0xc7a23a, 0x6b6f75];
    const r = lcg(91), st = this._stalls, m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), v = new THREE.Vector3(), sc = new THREE.Vector3(1, 1, 1), cl = new THREE.Color(), up = new THREE.Vector3(0, 1, 0);
    // shuffle the stalls so any prefix of the instances is spread over every lot
    const order = [];
    for (let i = 0; i < st.length / 3; i++) order.push(i);
    for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)), t = order[i]; order[i] = order[j]; order[j] = t; }
    let c = 0;
    for (let k = 0; k < order.length && c < n; k++) {
      const i = order[k];
      if (r() < 0.25) continue;
      v.set(st[i * 3] + (r() - 0.5) * 0.3, 0.05, st[i * 3 + 1] + (r() - 0.5) * 0.4);
      q.setFromAxisAngle(up, (st[i * 3 + 2] ? Math.PI : 0) + (r() - 0.5) * 0.08);
      m4.compose(v, q, sc);
      this._cars.setMatrixAt(c, m4);
      this._cars.setColorAt(c, cl.setHex(cols[(r() * cols.length) | 0]));
      c++;
    }
    this._carMax = c;
    this._cars.matrixAutoUpdate = false; this._cars.castShadow = false;
    this._cars.computeBoundingSphere();
    this.group.add(this._cars);
  }

  // ------------------------------------------------------------ hills and distant lights

  _hillHeight(r, a) {
    const n = 0.5 + 0.22 * Math.sin(3 * a + 1.3) + 0.14 * Math.sin(7 * a + 0.4) + 0.09 * Math.sin(13 * a + 2.1) + 0.05 * Math.sin(23 * a + 0.7);
    const ramp = smooth01((r - 700) / 230), far = smooth01((r - 880) / 800);
    return -1.5 + ramp * (5 + 22 * n * (0.45 + far) + 34 * far * Math.pow(Math.sin(2.5 * a + r * 0.003), 2));
  }

  _makeHills(na) {
    const radii = [700, 760, 830, 920, 1040, 1200, 1420, 1700, 2000], nr = radii.length;
    const pos = new Float32Array((na + 1) * nr * 3), colr = new Float32Array((na + 1) * nr * 3), idx = [];
    for (let i = 0; i <= na; i++) {
      const a = i / na * TWO_PI;
      for (let k = 0; k < nr; k++) {
        const r = radii[k], h = this._hillHeight(r, a), o = (i * nr + k) * 3;
        pos[o] = Math.cos(a) * r; pos[o + 1] = h; pos[o + 2] = Math.sin(a) * r;
        const forest = 0.5 + 0.5 * Math.sin(5 * a + r * 0.011) * Math.sin(9 * a - r * 0.007);
        const g = 0.85 + 0.15 * Math.sin(17 * a + k);
        const cA = [0.16, 0.25, 0.1], cB = [0.06, 0.12, 0.05];
        colr[o] = (cA[0] + (cB[0] - cA[0]) * forest) * g * 1.4; colr[o + 1] = (cA[1] + (cB[1] - cA[1]) * forest) * g * 1.4; colr[o + 2] = (cA[2] + (cB[2] - cA[2]) * forest) * g * 1.4;
      }
    }
    for (let i = 0; i < na; i++) for (let k = 0; k < nr - 1; k++) {
      const a = i * nr + k, b = (i + 1) * nr + k;
      idx.push(a, b, a + 1, b, b + 1, a + 1);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(colr, 3));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    const m = new THREE.Mesh(geo, this._mat.hill);
    m.matrixAutoUpdate = false;
    this.group.add(m);
    return m;
  }

  // A ring of woodland silhouette around the venue, on an ellipse clear of the lots, and a
  // second one up on the hills. Base follows the hills; vertical, double sided.
  _makeTreeline(ax, az, hgt, seg, tint) {
    const pos = [], colr = [], uv = [], idx = [];
    let perim = 0, px = ax, pz = 0;
    for (let i = 0; i <= seg; i++) {
      const a = i / seg * TWO_PI, x = Math.cos(a) * ax, z = Math.sin(a) * az;
      if (i) perim += Math.hypot(x - px, z - pz);
      px = x; pz = z;
      const rad = Math.hypot(x, z), base = Math.max(0, this._hillHeight(rad, a)) - 1.5;
      const hh = hgt * (0.8 + 0.35 * Math.sin(a * 7 + 1) * Math.sin(a * 3));
      pos.push(x, base, z, x, base + hh, z);
      const u = perim / 160;
      uv.push(u, 0, u, 1);
      for (let k = 0; k < 2; k++) colr.push(tint[0], tint[1], tint[2]);
      if (i < seg) { const b = i * 2; idx.push(b, b + 2, b + 1, b + 1, b + 2, b + 3); }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colr, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    const nor = geo.attributes.normal;                         // face inward, toward the venue, tipped up
    for (let i = 0; i < nor.count; i++) { const x = pos[i * 3], z = pos[i * 3 + 2], l = Math.hypot(x, z); nor.setXYZ(i, -x / l * 0.7, 0.7, -z / l * 0.7); }
    geo.computeBoundingSphere();
    const m = new THREE.Mesh(geo, this._mat.treeline);
    m.matrixAutoUpdate = false;
    this.group.add(m);
    return m;
  }

  _buildHills() {
    this._hillsHi = this._makeHills(180);
    this._hillsLo = this._makeHills(72);
    this._treeline = [this._makeTreeline(560, 720, 20, 256, [1, 1, 1]), this._makeTreeline(860, 1040, 22, 256, [0.85, 0.9, 0.85])];
    // a scatter of distant lights on the lower slopes (night only)
    const g = new Geo(); B = g;
    const r = lcg(97);
    for (let i = 0; i < 160; i++) {
      const a = r() * TWO_PI, rad = 860 + r() * 420, h = this._hillHeight(rad, a);
      if (h > 26) continue;
      const warm = r() < 0.75;
      sprite(Math.cos(a) * rad, h + 2.5, Math.sin(a) * rad, 3.5, warm ? 1.3 : 0.9, warm ? 0.9 : 1.05, warm ? 0.5 : 1.25, 0.0012);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(g.p, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(g.n, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(g.c, 4));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(g.u, 2));
    geo.setIndex(new THREE.Uint16BufferAttribute(g.i, 1));
    geo.computeBoundingSphere(); geo.boundingSphere.radius += 20;
    this._glowFar = new THREE.Mesh(geo, this._mat.glowFar);
    this._glowFar.matrixAutoUpdate = false; this._glowFar.renderOrder = 5;
    this.group.add(this._glowFar);
  }

  // ------------------------------------------------------------ frame

  // focus: the player's world position. night: 0 day .. 1 night.
  update(dt, focus, night = 0) {
    this._night = night;
    this.scene.userData.viewDistance = this._q.view;
    const S = this._shared, sky = this.scene.userData.hsSky;
    this._time += dt;
    S.uTime.value = this._time % 3600;
    S.uWet.value = Math.max(0, Math.min(1, this.wet || 0)); S.uRain.value = Math.max(0, Math.min(1, this.rain || 0));
    if (sky) {
      S.uHzAway.value.copy(sky.away); S.uHzHor.value.copy(sky.hor); S.uHzGlow.value.copy(sky.glow); S.uHzCity.value.copy(sky.city);
      S.uSkyZen.value.copy(sky.zen); S.uSunDirW.value.copy(sky.sunDir);
    } else if (this.scene.fog) {
      const c = this.scene.fog.color;
      S.uHzAway.value.copy(c); S.uHzHor.value.copy(c); S.uSkyZen.value.copy(c); S.uHzGlow.value.setRGB(0, 0, 0); S.uHzCity.value.setRGB(0, 0, 0);
    }
    const m = this._mat, lampOn = smooth01(night * 2.2), k = 0.68 * lampOn;
    this._shared.uFlood.value.setRGB(FLOOD_COL[0] * k, FLOOD_COL[1] * k, FLOOD_COL[2] * k);
    m.bldg.emissiveIntensity = 1.2 * smooth01(night * 1.8);
    m.sign.emissiveIntensity = 0.55 * night;
    S.uCrowdLit.value = 0.07 * lampOn;
    m.led.emissiveIntensity = 0.5 + 0.7 * night;
    m.lamp.emissiveIntensity = 2.4 * lampOn;
    m.glowN.uniforms.uGain.value = lampOn;
    m.glowFar.uniforms.uGain.value = lampOn;
    S.uNightK.value = night;
    if (focus) this._updateTrees(focus);
    m.kit.userData.n.value.set(0.55 * night, 2.4 * lampOn, 0.75 * smooth01(night * 1.8));
    this._updateModels(false);
    const lit = lampOn > 0.004;
    const gm = this._glowMeshes;
    if (gm) for (let i = 0; i < gm.length; i++) gm[i].visible = lit;
    // the beams: faint in clear air, stronger in rain; off on low
    m.beam.uniforms.uGain.value = lampOn * (0.25 + 0.35 * S.uRain.value) * (this.quality === 'low' ? 0 : 1);
    const bm = this._beamMeshes;
    if (bm) for (let i = 0; i < bm.length; i++) bm[i].visible = lampOn > 0.25 && this.quality !== 'low';
    this._glowFar.visible = lit && this._q.far;
  }

  // 'low' | 'medium' | 'high'
  setQuality(q) {
    const next = QUALITY[q] || QUALITY.high;
    this.quality = QUALITY[q] ? q : 'high';
    this._q = next;
    this.scene.userData.viewDistance = next.view;
    this.scene.userData.hsQuality = this.quality;        // the Sky scales its clouds and shadow map by it
    const qi = this.quality === 'low' ? 0 : this.quality === 'medium' ? 1 : 2;
    for (const k in this._mat) {
      const mt = this._mat[k];
      if (mt.defines && mt.defines.OV_Q !== undefined && mt.defines.OV_Q !== qi) { mt.defines.OV_Q = qi; mt.needsUpdate = true; }
    }
    // the scene is multisampled only on high (post.js); elsewhere the fans are cut at half
    this._mat.people.alphaToCoverage = qi > 1;
    const half = next.trees;
    this._treesA.count = Math.min(this._treeMax[0], half);
    this._treesB.count = Math.min(this._treeMax[1], half);
    this._cars.count = Math.min(this._carMax, next.cars);
    this._cars.visible = next.cars > 0;
    this._hillsHi.visible = next.hillsHi;
    this._hillsLo.visible = !next.hillsHi;
    this._glowFar.visible = next.far && this._night > 0;
    if (qi > 0 && this._kitState === 0) this._loadKit(qi > 1 ? 1024 : 512);
    // model kit: medium and high; low keeps the code-built boxes
    if (qi > 0 && this._modelState === 0) this._loadModels();
    this._showModels();
    // tree kit: the woodland cut by tier, the rest kept; fetched once, a little after the build
    const P = this._plants;
    P.wood.n = Math.min(P.woodN, 2 * next.trees);
    this._treeSig = (this._treeSig || 0) + 1;
    this._treeTier();
    if (this._treeState === 0) this._loadTrees();
  }

  _treeTier() {
    const kit = this._treeKit;
    if (!kit || !kit.ready) return;
    const a2c = this.quality === 'high';
    for (const m of [...this._treeMats.lod, this._treeMats.imp]) {
      if (m.alphaToCoverage === a2c) continue;
      m.alphaToCoverage = a2c;
      if (a2c) m.defines.OT_A2C = 1; else delete m.defines.OT_A2C;
      m.needsUpdate = true;
    }
    kit.setQuality(this.quality, this.quality === 'high');
  }

  _loadTrees() {
    this._treeState = 1;
    setTimeout(() => {
      if (this._disposed) return;
      new TreeKit(this.group).load(new URL('../assets/env/trees/', import.meta.url).href).then((kit) => {
        if (this._disposed) { kit.dispose(); return; }
        this._treeMats = makeTreeMaterials(kit, this._shared, this.quality === 'high');
        kit.build(this._treeMats);
        this._treeKit = kit; this._treeState = 2;
        this._treeTier();
        this._treesA.visible = false; this._treesB.visible = false;          // the code-built trees stood in until now
        // compile the programs now, so the first frame with trees does not stall on them
        const r = this._renderer, cam = this._camera, show = [kit.pools[0][0], kit.pools[0][1], kit.imp];
        if (r && cam) {
          for (const m of show) m.visible = true;
          try { const pr = r.compileAsync ? r.compileAsync(this.scene, cam) : r.compile(this.scene, cam); if (pr && pr.catch) pr.catch(() => {}); } catch (e) { /* compiled on first use instead */ }
          for (const m of show) m.visible = m.count > 0;
        }
      }).catch((e) => { this._treeState = -1; console.warn('[oval] tree kit not loaded; code-built trees kept', e); });
    }, 1300);
  }

  _updateTrees(focus) {
    const kit = this._treeKit;
    if (!kit || !kit.ready) return;
    const cam = this._camera, P = this._plants;
    let fx = 0, fz = 1;
    if (cam) {
      const e = cam.matrixWorld.elements, l = Math.hypot(e[8], e[10]);
      _cam.set(e[12], e[13], e[14]);
      if (l > 1e-4) { fx = -e[8] / l; fz = -e[10] / l; }
    } else _cam.set(focus.x, focus.y + 2, focus.z);
    kit.update([P.pri, P.wood], this._treeSig, _cam, fx, fz, 0);
  }

  // The model kit (ovalmodels.js): fetched a moment after the build (after the other two kits),
  // then shown in place of the code-built boxes. Never asked for on low; a failure keeps the boxes.
  _loadModels() {
    this._modelState = 1;
    setTimeout(() => {
      if (this._disposed) return;
      new OvalModels(this.group, this._mat.kit).load(new URL('../assets/env/oval/ovalkit.glb', import.meta.url).href).then((mk) => {
        if (this._disposed) { mk.dispose(); return; }
        mk.build(this._ml);
        this._models = mk; this._modelState = 2;
        this._updateModels(true);
        this._showModels();
        const r = this._renderer, cam = this._camera;
        if (r && cam && this.quality !== 'low') {
          try { const pr = r.compileAsync ? r.compileAsync(this.scene, cam) : r.compile(this.scene, cam); if (pr && pr.catch) pr.catch(() => {}); } catch (e) { /* compiled on first use instead */ }
        }
      }).catch((e) => { this._modelState = -1; console.warn('[oval] model kit not loaded; code-built boxes kept', e); });
    }, 1700);
  }

  _showModels() {
    const on = this._modelState === 2 && this.quality !== 'low';
    if (this._models) { this._models.show(on); this._models.shadowProps(this.quality === 'high'); }
    for (const m of this._oldK) m.visible = !on;
  }

  // Near model, far model or nothing for each placement, by the camera that draws the frame.
  _updateModels(force) {
    const mk = this._models, cam = this._camera;
    if (!mk || this._modelState !== 2 || this.quality === 'low' || !cam) return;
    const e = cam.matrixWorld.elements, hi = this.quality === 'high';
    mk.update(e[12], e[13], e[14], hi ? 80 : 55, hi ? 220 : 150, force);
  }

  // The scanned surface detail (ovalkit.js): fetched and decoded off the main thread a moment
  // after the venue is built, uploaded one array at a time, then switched on together. On
  // low it is never asked for; a failure leaves the procedural surfaces.
  _loadKit(px1) {
    this._kitState = 1;
    setTimeout(() => {
      if (this._disposed) return;
      loadOvalKit(px1, (t) => { if (this._renderer && !this._disposed) this._renderer.initTexture(t); }).then((k) => {
        if (this._disposed) { for (const key in k) k[key].dispose(); return; }
        const S = this._shared;
        for (const key in k) { S['uOk' + key].value.dispose(); S['uOk' + key].value = k[key]; }
        S.uOk.value = 1;
        this._kitTex = k;
        this._kitState = 2;
      }, (err) => { this._kitState = -1; console.warn('oval surface kit:', err.message || err); });
    }, 900);
  }

  dispose() {
    this._disposed = true;
    if (this._treeKit) this._treeKit.dispose();
    if (this._treeMats) for (const m of this._treeMats.all) m.dispose();
    if (this._models) this._models.dispose();
    this.scene.remove(this.group);
    for (const key of ['C1', 'N1', 'O1', 'C5', 'N5', 'O5']) this._shared['uOk' + key].value.dispose();
    this.group.traverse((o) => { if (o.geometry) o.geometry.dispose(); if (o.isInstancedMesh) o.dispose(); });
    for (const k in this._mat) this._mat[k].dispose();
    for (const k in this._tex) this._tex[k].dispose();
    if (this.scene.userData) { delete this.scene.userData.viewDistance; delete this.scene.userData.hsQuality; }
  }
}
