// The rest of a car's fit drawn (2026-12-11; the rules and prices are in parts.js): the lights, the
// tires' sidewalls, the brake calipers, the camber, the windscreen banner and the siren's light bar.
// One of these belongs to each CarFit (fit.js), which hands it the fit; the Roblox version's own
// drawing of the same parts is src/client/Kit.luau and Fit.luau.
//  - Lights: the car's own lamp materials take the colors (headMat, tailMat; the tail is its dim color
//    with the brakes off and its lit one with them on, update()), and the headlamp's beam is tinted.
//  - Tires: a thin ring laid on the outside of each tire's sidewall, following its bulge, with the
//    picture (TIRE_ART, drawn once on a canvas) in the vinyl color. It turns with the wheel.
//  - Brakes: a caliper of our own over each disc (the car's own, where it has a separate one, is
//    hidden), on the brake node, so it steers and stays clear of the spokes as the brakes do.
//  - Camber: the wheels and brakes lean in at the top (cars.js keeps it on while the wheels turn).
//  - Banner: the top band of the windscreen, a copy of its glass a hair proud of it, with the words
//    (BANNER_ART) on a canvas in the banner's color.
//  - Siren: a bar on the roof (or, with no roof, two lamps on the back) whose lenses flash while
//    `wailing` (main.js: the player's L; online.js: another player's). No light is added: the lenses
//    glow and bloom, with a flare each.
import * as THREE from 'three';
import { partOf, colorOf } from './parts.js';

const _m = new THREE.Matrix4(), _inv = new THREE.Matrix4(), _v = new THREE.Vector3(), _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3(), _d = new THREE.Vector3();
const _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _z = new THREE.Vector3(0, 0, 1), _col = new THREE.Color();
const BRAKES = ['brake_fl', 'brake_fr', 'brake_rl', 'brake_rr'];
const isTire = (name) => name === 'tire' || name === 'tire_wall';
const FONT = '"HS Barlow Condensed", "Arial Narrow", "Roboto Condensed", sans-serif';
const INK = '#15171b';

// Tag on everything this file adds to a car, so fit.js's own walks over the wheels pass it by.
const mine = (o) => { o.userData.hsDress = true; o.castShadow = false; o.receiveShadow = false; return o; };

// ---------------------------------------------------------------- the pictures

// The game's condensed face, once it is loaded; the textures drawn before it are drawn again.
const fontWait = typeof document !== 'undefined' && document.fonts
  ? Promise.all([document.fonts.load(`italic 800 64px ${FONT}`), document.fonts.load(`800 64px ${FONT}`)]).catch(() => null)
  : Promise.resolve(null);
function canvasTexture(W, H, draw) {
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d');
  draw(g, W, H);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  fontWait.then(() => { g.clearRect(0, 0, W, H); draw(g, W, H); t.needsUpdate = true; });
  return t;
}

// A lightning bolt in a box from (x, y), w by h.
function bolt(g, x, y, w, h) {
  const P = [[0.58, 0], [0.12, 0.56], [0.46, 0.56], [0.3, 1], [0.9, 0.36], [0.54, 0.36], [0.78, 0]];
  g.beginPath();
  P.forEach(([u, v], i) => (i ? g.lineTo(x + u * w, y + v * h) : g.moveTo(x + u * w, y + v * h)));
  g.closePath(); g.fill();
}

// Text spaced out along a line: letter by letter, `track` (a share of the size) between them.
function tracked(g, text, x, y, track) {
  const size = parseFloat(g.font.match(/(\d+(\.\d+)?)px/)[1]);
  let w = 0;
  for (const ch of text) w += g.measureText(ch).width + track * size;
  w -= track * size;
  let at = x - (g.textAlign === 'center' ? w / 2 : 0);
  const was = g.textAlign; g.textAlign = 'left';
  for (const ch of text) { g.fillText(ch, at, y); at += g.measureText(ch).width + track * size; }
  g.textAlign = was;
  return w;
}

// The tires' sidewalls, white on clear (the vinyl color is the material's). x runs once round the
// tire, clockwise as it is looked at; y from the outside of the sidewall (0) in toward the rim (H).
export const TIRE_ART = {
  line: (g, W, H) => { g.fillRect(0, H * 0.26, W, H * 0.09); },
  twin: (g, W, H) => { g.fillRect(0, H * 0.2, W, H * 0.08); g.fillRect(0, H * 0.62, W, H * 0.08); },
  wall: (g, W, H) => { g.fillRect(0, H * 0.18, W, H * 0.56); },
  dash: (g, W, H) => { const n = 54, s = W / n; for (let i = 0; i < n; i++) g.fillRect(i * s + s * 0.2, H * 0.36, s * 0.6, H * 0.22); },
  letters: (g, W, H) => {
    g.font = `800 ${Math.round(H * 0.6)}px ${FONT}`; g.textAlign = 'center'; g.textBaseline = 'middle';
    for (let k = 0; k < 2; k++) {
      tracked(g, 'HIGHWAY SWERVE', W * (0.25 + 0.5 * k), H * 0.52, 0.16);
      for (const d of [-1, 1]) { g.beginPath(); g.arc(W * (0.5 * k + 0.25 + d * 0.16), H * 0.52, H * 0.07, 0, Math.PI * 2); g.fill(); }
    }
  },
  race: (g, W, H) => {
    g.fillRect(0, H * 0.08, W, H * 0.05);
    g.textBaseline = 'middle'; g.textAlign = 'center';
    for (let k = 0; k < 2; k++) {
      const x = W * 0.5 * k;
      g.font = `italic 900 ${Math.round(H * 0.62)}px ${FONT}`;
      tracked(g, 'SWERVE', x + W * 0.13, H * 0.56, 0.06);
      g.font = `italic 700 ${Math.round(H * 0.3)}px ${FONT}`;
      tracked(g, 'RACE  ·  R-COMPOUND  ·  225/40 R18', x + W * 0.36, H * 0.56, 0.12);
    }
  },
  bolts: (g, W, H) => { const n = 16, s = W / n; for (let i = 0; i < n; i++) bolt(g, i * s + s * 0.3, H * 0.14, s * 0.4, H * 0.72); },
};
const _tireTex = new Map();
function tireTexture(id) {
  if (!_tireTex.has(id)) _tireTex.set(id, canvasTexture(2048, 72, (g, W, H) => { g.fillStyle = '#fff'; TIRE_ART[id](g, W, H); }));
  return _tireTex.get(id);
}

// The banners: (g, W, H, ink) on the band, which is already its color.
const words = (text, { italic = true, size = 0.66, track = 0.12 } = {}) => (g, W, H, ink) => {
  g.fillStyle = ink; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.font = `${italic ? 'italic ' : ''}800 ${Math.round(H * size)}px ${FONT}`;
  return tracked(g, text, W / 2, H * 0.54, track);
};
export const BANNER_ART = {
  plain: () => {},
  swerve: (g, W, H, ink) => {
    const w = words('HIGHWAY SWERVE')(g, W, H, ink);
    g.fillRect(W / 2 - w / 2 - H * 1.1, H * 0.47, H * 0.75, H * 0.1); g.fillRect(W / 2 + w / 2 + H * 0.35, H * 0.47, H * 0.75, H * 0.1);
  },
  late: words('LATE AGAIN'),
  student: (g, W, H, ink) => {
    const w = words('STUDENT DRIVER', { italic: false })(g, W, H, ink);
    for (const d of [-1, 1]) {
      const x = W / 2 + d * (w / 2 + H * 0.75);
      g.strokeStyle = ink; g.lineWidth = H * 0.07; g.strokeRect(x - H * 0.3, H * 0.2, H * 0.6, H * 0.64);
      g.font = `800 ${Math.round(H * 0.5)}px ${FONT}`; g.fillText('L', x, H * 0.54);
    }
  },
  send: (g, W, H, ink) => {
    const w = words('SEND IT', { size: 0.7 })(g, W, H, ink);
    for (let i = 0; i < 3; i++) { const x = W / 2 + w / 2 + H * (0.45 + i * 0.42); g.beginPath(); g.moveTo(x, H * 0.24); g.lineTo(x + H * 0.26, H * 0.54); g.lineTo(x, H * 0.84); g.lineTo(x + H * 0.1, H * 0.54); g.closePath(); g.fill(); }
  },
  mom: words('MOM\'S TAXI'),
  brakes: (g, W, H, ink) => {
    const w = words('NO BRAKES')(g, W, H, ink);
    for (const d of [-1, 1]) {
      const x = W / 2 + d * (w / 2 + H * 0.65);
      g.strokeStyle = ink; g.lineWidth = H * 0.08; g.beginPath(); g.arc(x, H * 0.54, H * 0.27, 0, Math.PI * 2); g.stroke();
      g.beginPath(); g.moveTo(x - H * 0.19, H * 0.73); g.lineTo(x + H * 0.19, H * 0.35); g.stroke();
    }
  },
  dust: (g, W, H, ink) => {
    const w = words('EAT MY DUST')(g, W, H, ink);
    for (let i = 0; i < 9; i++) { const r = H * (0.05 + 0.025 * (i % 3)); g.beginPath(); g.arc(W / 2 + w / 2 + H * (0.35 + i * 0.22), H * (0.3 + 0.5 * ((i * 37) % 10) / 10), r, 0, Math.PI * 2); g.fill(); }
  },
  lane: (g, W, H, ink) => {
    const w = words('FAST LANE')(g, W, H, ink);
    for (const d of [-1, 1]) for (let i = 0; i < 2; i++) {
      const x = W / 2 + d * (w / 2 + H * (0.4 + i * 0.36)), s = d;
      g.beginPath(); g.moveTo(x, H * 0.26); g.lineTo(x + s * H * 0.24, H * 0.54); g.lineTo(x, H * 0.82); g.lineTo(x - s * H * 0.1, H * 0.82); g.lineTo(x + s * H * 0.12, H * 0.54); g.lineTo(x - s * H * 0.1, H * 0.26); g.closePath(); g.fill();
    }
  },
  low: words('LOW AND SLOW', { italic: false, track: 0.2 }),
  stripes: (g, W, H, ink) => {
    g.fillStyle = ink;
    const s = H * 0.9;
    for (let x = -H; x < W + H; x += s) { g.beginPath(); g.moveTo(x, H); g.lineTo(x + s * 0.5, H); g.lineTo(x + s * 0.5 + H, 0); g.lineTo(x + H, 0); g.closePath(); g.fill(); }
  },
  checks: (g, W, H, ink) => {
    g.fillStyle = ink;
    const n = 2, s = H / n;
    for (let i = 0; i * s < W; i++) for (let j = 0; j < n; j++) if ((i + j) % 2) g.fillRect(i * s, j * s, s + 0.5, s + 0.5);
  },
  night: (g, W, H, ink) => {
    const w = words('NIGHT SHIFT')(g, W, H, ink);
    const x = W / 2 - w / 2 - H * 0.7;
    g.beginPath(); g.arc(x, H * 0.54, H * 0.28, 0, Math.PI * 2); g.fill();
    g.save(); g.globalCompositeOperation = 'destination-out'; g.beginPath(); g.arc(x + H * 0.14, H * 0.45, H * 0.24, 0, Math.PI * 2); g.fill(); g.restore();
    for (const [u, v, r] of [[0.5, 0.35, 0.06], [0.95, 0.62, 0.045], [1.3, 0.3, 0.035]]) { g.beginPath(); g.arc(W / 2 + w / 2 + H * u, H * v, H * r, 0, Math.PI * 2); g.fill(); }
  },
  drive: (g, W, H, ink) => {
    const w = words('OVERDRIVE', { size: 0.72, track: 0.04 })(g, W, H, ink);
    for (let i = 0; i < 4; i++) { const l = H * (1.4 - i * 0.28); g.fillRect(W / 2 - w / 2 - H * 0.3 - l, H * (0.3 + i * 0.13), l, H * 0.06); }
  },
  drip: (g, W, H, ink) => {
    words('ONE MORE RUN')(g, W, H, ink);
    g.fillStyle = ink;
    for (let i = 0; i < 26; i++) { const x = (i + 0.5) / 26 * W, l = H * (0.1 + 0.12 * ((i * 7) % 5) / 4); g.fillRect(x - H * 0.04, 0, H * 0.08, l); g.beginPath(); g.arc(x, l, H * 0.04, 0, Math.PI * 2); g.fill(); }
  },
};
// Dark letters on a pale banner, as the Roblox version (Kit.banner).
function bannerInk(hex) {
  const c = _col.set(hex), hsl = {};
  c.getHSL(hsl);
  const v = Math.max(c.r, c.g, c.b);
  return v > 0.75 && (hsl.s < 0.1 || (hsl.h > 0.1 && hsl.h < 0.55)) ? INK : '#ffffff';
}
const BAND = 96, MARGIN = 16;          // the band's rows on the banner's canvas, and the clear rows under it
const _bannerTex = new Map();
function bannerTexture(id, hex) {
  const key = id + hex;
  if (!_bannerTex.has(key)) {
    _bannerTex.set(key, canvasTexture(1024, BAND + MARGIN, (g, W) => {
      g.fillStyle = hex; g.fillRect(0, 0, W, BAND);
      g.save(); g.beginPath(); g.rect(0, 0, W, BAND); g.clip();
      BANNER_ART[id](g, W, BAND, bannerInk(hex));
      g.restore();
    }));
    const t = _bannerTex.get(key);
    t.generateMipmaps = false; t.minFilter = THREE.LinearFilter;      // (mipmaps would bleed the band into the clear rows)
  }
  return _bannerTex.get(key);
}

let _flareTex = null;
function flareTexture() {
  if (_flareTex) return _flareTex;
  _flareTex = canvasTexture(64, 64, (g, W) => {
    const r = g.createRadialGradient(W / 2, W / 2, 0, W / 2, W / 2, W / 2);
    r.addColorStop(0, 'rgba(255,255,255,1)'); r.addColorStop(0.25, 'rgba(255,255,255,0.45)'); r.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = r; g.fillRect(0, 0, W, W);
  });
  return _flareTex;
}

// Which lens of a light bar is lit now: 0 none, 1 or 2. One side and then the other, in double
// flashes (the Roblox version's Kit.flash).
export function sirenLit(clock, wailing) {
  if (!wailing) return 0;
  const beat = (clock * 1.9) % 1;
  return (beat * 8) % 2 > 1.2 ? 0 : beat < 0.5 ? 1 : 2;
}

// ---------------------------------------------------------------- measuring the car

// Every vertex of the car's meshes whose material is `name`, in the model's frame, with the mesh.
function eachVertex(car, test, fn) {
  car.model.updateMatrixWorld(true);
  _inv.copy(car.model.matrixWorld).invert();
  car.model.traverse((o) => {
    if (!o.isMesh || o.userData.hsDress || !test(o)) return;
    const pos = o.geometry.attributes.position;
    _m.multiplyMatrices(_inv, o.matrixWorld);
    for (let i = 0; i < pos.count; i++) fn(_v.fromBufferAttribute(pos, i).applyMatrix4(_m), o, i);
  });
}

const _shapes = new Map();
// Where the siren goes and where the windscreen is, measured once a model: { roof: { y, z, w } | null,
// deck: { y, z, w }, screen: { top, low } | null }, in the model's frame.
function shapeOf(car) {
  const key = car.modelId || car.model.uuid;
  if (_shapes.has(key)) return _shapes.get(key);
  const box = new THREE.Box3();
  const paint = [], glass = [];
  eachVertex(car, (o) => o.material === car.paint, (p) => { box.expandByPoint(p); paint.push(p.x, p.y, p.z); });
  eachVertex(car, (o) => o.material === car.glass, (p) => glass.push(p.x, p.y, p.z));
  const L = box.max.z - box.min.z, zc = (box.max.z + box.min.z) / 2;
  let top = -9, glassTop = -9;
  for (let i = 0; i < paint.length; i += 3) if (Math.abs(paint[i + 2] - zc) < 0.3 * L && paint[i + 1] > top) top = paint[i + 1];
  for (let i = 0; i < glass.length; i += 3) if (glass[i + 1] > glassTop) glassTop = glass[i + 1];
  // the roof: the paint at the top, if it runs far enough fore and aft to be a roof
  let z0 = 9, z1 = -9, w = 0, n = 0, zs = 0;
  for (let i = 0; i < paint.length; i += 3) {
    if (paint[i + 1] < top - 0.035 || Math.abs(paint[i + 2] - zc) > 0.32 * L) continue;
    z0 = Math.min(z0, paint[i + 2]); z1 = Math.max(z1, paint[i + 2]); w = Math.max(w, Math.abs(paint[i])); zs += paint[i + 2]; n++;
  }
  const roof = n && z1 - z0 > 0.4 && top > glassTop - 0.05 ? { y: top, z: zs / n, w: Math.min(w * 2, 1.3) } : null;
  // the back deck: the paint highest over the last fifth of the car
  let dy = -9, dw = 0;
  for (let i = 0; i < paint.length; i += 3) if (paint[i + 2] < box.min.z + 0.28 * L && paint[i + 2] > box.min.z + 0.12 * L) { dy = Math.max(dy, paint[i + 1]); dw = Math.max(dw, Math.abs(paint[i])); }
  const deck = { y: dy > -9 ? dy : box.max.y * 0.8, z: box.min.z + 0.2 * L, w: dw * 2 || 1.4 };
  const out = { roof, deck, box, L, zc };
  _shapes.set(key, out);
  return out;
}

// The outside of a tire's sidewall, round the wheel: the farthest out it reaches (metres from the
// wheel's middle) in each of NB bands from the rim's edge r0 to the tread R. Wheel-local.
const NB = 20, _walls = new Map();
function wallOf(car, i, r0, R) {
  const key = (car.modelId || car.model.uuid) + ':wall' + i;
  if (_walls.has(key)) return _walls.get(key);
  const wheel = car.wheels[i], side = i % 2 === 0 ? 1 : -1, out = new Float32Array(NB).fill(-1);
  wheel.updateWorldMatrix(true, true);
  _inv.copy(wheel.matrixWorld).invert();
  wheel.traverse((o) => {
    if (!o.isMesh || o.userData.hsDress || !isTire(o.userData.hsName)) return;
    const pos = o.geometry.attributes.position;
    _m.multiplyMatrices(_inv, o.matrixWorld);
    for (let k = 0; k < pos.count; k++) {
      _v.fromBufferAttribute(pos, k).applyMatrix4(_m);
      const b = Math.floor((Math.hypot(_v.y, _v.z) - r0) / (R - r0) * NB);
      if (b >= 0 && b < NB) out[b] = Math.max(out[b], _v.x * side);
    }
  });
  // bands with nothing in them take their neighbours'; each takes the most of itself and those either side
  for (let k = 0; k < NB; k++) if (out[k] < 0) out[k] = Math.max(out[k - 1] ?? -1, out[k + 1] ?? -1);
  const kept = Float32Array.from(out, (x, k) => Math.max(x, out[k - 1] ?? x, out[k + 1] ?? x));
  _walls.set(key, kept);
  return kept;
}

// ---------------------------------------------------------------- the dress

export class Dress {
  constructor(fit) {
    this.fit = fit;                // the CarFit: its car, seat(i) and layers()
    this.car = fit.car;
    this.now = {};
    this.camber = 0;               // radians the tops of the wheels lean in (cars.js)
    this.wailing = false;          // the siren is on (flashes)
    this.tryUntil = 0;             // performance.now() until which it flashes anyway (Customise trying it)
    this.braking = 0;
    this.rings = []; this.calipers = []; this.hiddenCalipers = []; this.banners = []; this.bar = null;
    this.mats = [];                // materials of our own, disposed with it
    this.lamp0 = null; this.tail0 = null; this.rest = null;
  }

  set(f) {
    const was = this.now, now = this.now = { ...f };
    const differs = (s) => was[s] !== now[s] || was[s + 'Color'] !== now[s + 'Color'];
    if (differs('lamp')) this.lamp(now.lamp);
    if (differs('tail')) this.tail(now.tail);
    if (differs('tire')) this.tires(now.tire, now.tireColor);
    if (differs('caliper')) this.brakes(now.caliper);
    if (differs('camber')) this.lean(now.camber);
    if (differs('banner')) this.banner(now.banner, now.bannerColor);
    if (differs('siren')) this.siren(now.siren);
  }

  material(opts) {
    const m = new THREE.MeshStandardMaterial(opts);
    if (this.car.paint.envMap) m.envMap = this.car.paint.envMap;
    this.car.trimMats.push(m);
    this.mats.push(m);
    return m;
  }
  drop(m) {
    const t = this.car.trimMats, i = t.indexOf(m);
    if (i >= 0) t.splice(i, 1);
    const j = this.mats.indexOf(m);
    if (j >= 0) this.mats.splice(j, 1);
    m.dispose();
  }

  // ---- lights

  lamp(id) {
    const item = partOf('lamp', id), car = this.car, m = car.headMat;
    if (!this.lamp0) this.lamp0 = { color: m.color.clone(), emissive: m.emissive.clone(), beam: car.lamp ? car.lamp.color.clone() : null };
    const s = this.lamp0;
    if (item) {
      // the lens itself takes the color as well as its glow, so it reads by day
      m.color.copy(s.color).lerp(_col.set(item.hex), 0.55);
      m.emissive.set(item.hex);
    } else { m.color.copy(s.color); m.emissive.copy(s.emissive); }
    // the beam on the road: the color, but paler, so the road is still lit
    if (car.lamp && s.beam) { if (item) car.lamp.color.set(item.hex).lerp(_col.set(0xffffff), 0.45); else car.lamp.color.copy(s.beam); }
    // and a halo of the color over each lamp (a model's own lamp can be no more than a bulb behind a clear cover)
    for (const h of this.halos || []) h.removeFromParent();
    if (this.haloMat) { this.drop(this.haloMat); this.haloMat = null; }
    this.halos = [];
    if (!item) return;
    // where the lamps are: the clear covers at the front, else the lamp meshes themselves
    const S = car.bike ? null : shapeOf(car);
    let sides = [new THREE.Box3(), new THREE.Box3()];
    if (S) eachVertex(car, (o) => o.material === car.lens, (p) => { if (p.z > S.box.max.z - 0.14 * S.L && p.y > S.box.min.y + 0.38 * (S.box.max.y - S.box.min.y)) sides[p.x > 0 ? 0 : 1].expandByPoint(p); });
    if (sides.every((b) => b.isEmpty() || b.max.x - b.min.x > 0.8)) { sides = [new THREE.Box3(), new THREE.Box3()]; eachVertex(car, (o) => o.material === m, (p) => sides[p.x > 0 ? 0 : 1].expandByPoint(p)); }
    if (car.bike) sides = [sides[0].union(sides[1])];      // (one lamp, in the middle)
    this.haloMat = new THREE.SpriteMaterial({ map: flareTexture(), color: item.hex, transparent: true, opacity: 0.5, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false, fog: false });
    this.mats.push(this.haloMat);
    for (const b of sides) {
      if (b.isEmpty()) continue;
      const h = mine(new THREE.Sprite(this.haloMat)), c = b.getCenter(new THREE.Vector3()), w = Math.max(b.max.x - b.min.x, 0.12);
      h.position.set(c.x, c.y, b.max.z + 0.14);      // (out in front, so the bumper's curve does not cut it in half)
      h.scale.setScalar(THREE.MathUtils.clamp(w * 1.4, 0.3, 0.7));
      h.layers.mask = this.fit.layers(); h.renderOrder = 3;
      car.model.add(h);
      this.halos.push(h);
    }
  }

  tail(id) {
    const item = partOf('tail', id), m = this.car.tailMat;
    if (!this.tail0) this.tail0 = { color: m.color.clone(), emissive: m.emissive.clone() };
    this.tailItem = item;
    if (item) { m.color.set(item.dim); m.emissive.set(item.hex); }      // (lit until update() says the brakes are off: the showroom)
    else { m.color.copy(this.tail0.color); m.emissive.copy(this.tail0.emissive); }
  }

  // ---- the tires' sidewalls

  tires(id, colorId) {
    for (const o of this.rings) { o.removeFromParent(); o.geometry.dispose(); }
    this.rings.length = 0;
    if (this.tireMat) { this.drop(this.tireMat); this.tireMat = null; }
    const item = partOf('tire', id), car = this.car;
    if (!item || car.bike || !TIRE_ART[item.id]) return;
    this.tireMat = this.material({ color: colorOf('tire', colorId).hex, map: tireTexture(item.id), transparent: true, depthWrite: false,
      roughness: 0.62, metalness: 0, envMapIntensity: 0.3, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    const layers = this.fit.layers();
    for (let i = 0; i < 4; i++) {
      const wheel = car.wheels[i];
      if (!wheel) continue;
      const seat = this.fit.seat(i), side = i % 2 === 0 ? 1 : -1;
      const r0 = seat.radius, R = seat.R, wall = wallOf(car, i, r0, R);
      // from just outside the rim's lip to short of the tread's shoulder
      const ri = r0 + (R - r0) * 0.1, ro = r0 + (R - r0) * 0.8;
      if (ro - ri < 0.01) continue;
      const SEG = 128, RAD = 6, pos = [], uv = [], idx = [];
      for (let a = 0; a <= SEG; a++) {
        const u = a / SEG, th = u * Math.PI * 2;
        for (let b = 0; b <= RAD; b++) {
          const t = b / RAD, r = ro + (ri - ro) * t, f = Math.min(NB - 1.001, Math.max(0, (r - r0) / (R - r0) * NB - 0.5)), k = Math.floor(f);
          const x = wall[k] + (wall[k + 1] - wall[k]) * (f - k) + 0.0025;
          // clockwise from the top as it is looked at from outside: toward the back on the car's left, the front on its right
          pos.push(side * x, r * Math.cos(th), -side * r * Math.sin(th));
          uv.push(u, 1 - t);
        }
      }
      for (let a = 0; a < SEG; a++) for (let b = 0; b < RAD; b++) {
        const p = a * (RAD + 1) + b, q = p + RAD + 1;
        idx.push(p, q, p + 1, p + 1, q, q + 1);
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      g.setIndex(idx); g.computeVertexNormals();
      const o = mine(new THREE.Mesh(g, this.tireMat));
      o.layers.mask = layers; o.renderOrder = 1;
      wheel.add(o);
      this.rings.push(o);
    }
  }

  // ---- the calipers

  brakes(id) {
    for (const o of this.calipers) o.removeFromParent();
    for (const o of this.hiddenCalipers) o.visible = true;
    this.calipers.length = this.hiddenCalipers.length = 0;
    if (this.caliperMat) { this.drop(this.caliperMat); this.caliperMat = null; }
    const item = partOf('caliper', id), car = this.car;
    if (!item || car.bike) return;
    this.caliperMat = this.material(item.chrome
      ? { color: item.hex, metalness: 1, roughness: 0.16, envMapIntensity: 1.3, side: THREE.DoubleSide }
      : { color: item.hex, metalness: 0.15, roughness: 0.32, envMapIntensity: 0.7, side: THREE.DoubleSide });      // (DoubleSide: mirrored on the right)
    const layers = this.fit.layers();
    for (let i = 0; i < 4; i++) {
      const wheel = car.wheels[i];
      if (!wheel || !wheel.parent) continue;
      const seat = this.fit.seat(i), side = i % 2 === 0 ? 1 : -1, brake = car.model.getObjectByName(BRAKES[i]);
      const parent = wheel.parent;
      parent.updateMatrixWorld(true);
      // how far out the brake reaches now (the wheels' own rims may have moved it in), from the wheel's middle
      let out = -1;
      if (brake) {
        _inv.copy(parent.matrixWorld).invert();
        brake.traverse((o) => {
          if (!o.isMesh || o.userData.hsDress) return;
          if (o.userData.hsName === 'caliper' && o.visible) { o.visible = false; this.hiddenCalipers.push(o); }
          const p = o.geometry.attributes.position;
          _m.multiplyMatrices(_inv, o.matrixWorld);
          for (let k = 0; k < p.count; k++) out = Math.max(out, (_v.fromBufferAttribute(p, k).applyMatrix4(_m).x - wheel.position.x) * side);
        });
      }
      if (out < 0.02 || out > seat.face) out = seat.face - 0.05;
      const o = mine(new THREE.Mesh(caliperGeometry(), this.caliperMat));
      const s = seat.radius;
      o.scale.set(s * side, s, s);                    // (mirrored on the right, so its back is toward the back there too)
      o.layers.mask = layers;
      // where it goes, in the wheels' parent's frame: on the wheel's axis, its face where the brake's was
      _a.set(wheel.position.x + side * (out + 0.002), wheel.position.y, wheel.position.z);
      const host = brake || parent;
      host.updateMatrixWorld(true);
      parent.localToWorld(_a);
      host.worldToLocal(_a);
      o.position.copy(_a);
      host.getWorldQuaternion(_q).invert();
      parent.getWorldQuaternion(_q2);
      o.quaternion.copy(_q.multiply(_q2));
      host.add(o);
      this.calipers.push(o);
    }
  }

  // ---- camber

  lean(id) {
    const item = partOf('camber', id), car = this.car;
    if (car.bike) return;
    this.camber = item ? THREE.MathUtils.degToRad(item.lean) : 0;
    // the brakes as they came (the front ones cars.js turns with the steering, from its own rest)
    if (!this.rest) this.rest = BRAKES.map((n) => { const b = car.model.getObjectByName(n); return b ? [b, b.quaternion.clone()] : null; });
    for (let i = 0; i < 4; i++) {
      const side = i % 2 === 0 ? 1 : -1;
      _q.setFromAxisAngle(_z, side * this.camber);
      const w = car.wheels[i];
      if (w && car.wheelRest && car.wheelRest[i]) w.quaternion.copy(car.wheelRest[i]).premultiply(_q);
      const r = this.rest[i];
      if (r) r[0].quaternion.copy(i < 2 && car.brakeRest && car.brakeRest[i] ? car.brakeRest[i] : r[1]).premultiply(_q);
    }
  }
  // How much wheel i leans now, as a turn about the car's length (cars.js, every frame).
  camberOf(i, q) { return q.setFromAxisAngle(_z, (i % 2 === 0 ? 1 : -1) * this.camber); }

  // ---- the banner

  banner(id, colorId) {
    for (const o of this.banners) { o.removeFromParent(); o.geometry.dispose(); }
    this.banners.length = 0;
    if (this.bannerMat) { this.drop(this.bannerMat); this.bannerMat = null; }
    const item = partOf('banner', id), car = this.car;
    if (!item || car.bike || !BANNER_ART[item.id]) return;
    // the windscreen: glass facing forward and up, at the front of the cabin
    const tri = [];
    let top = -9, low = 9;
    car.model.updateMatrixWorld(true);
    _inv.copy(car.model.matrixWorld).invert();
    car.model.traverse((o) => {
      if (!o.isMesh || o.material !== car.glass || o.userData.hsDress) return;
      const g = o.geometry, pos = g.attributes.position, n = g.index ? g.index.count : pos.count;
      _m.multiplyMatrices(_inv, o.matrixWorld);
      for (let k = 0; k < n; k += 3) {
        const ia = g.index ? g.index.getX(k) : k, ib = g.index ? g.index.getX(k + 1) : k + 1, ic = g.index ? g.index.getX(k + 2) : k + 2;
        _a.fromBufferAttribute(pos, ia).applyMatrix4(_m); _b.fromBufferAttribute(pos, ib).applyMatrix4(_m); _c.fromBufferAttribute(pos, ic).applyMatrix4(_m);
        const N = _v.subVectors(_b, _a).cross(_d.subVectors(_c, _a)).normalize();
        if (!(N.z > 0.3 && N.y > 0.12 && Math.abs(N.x) < 0.6)) continue;
        tri.push({ o, ia, ib, ic, ys: [_a.y, _b.y, _c.y] });
        top = Math.max(top, _a.y, _b.y, _c.y); low = Math.min(low, _a.y, _b.y, _c.y);
      }
    });
    if (!tri.length || top - low < 0.15) return;
    const h = THREE.MathUtils.clamp((top - low) * 0.24, 0.07, 0.13);
    // the band's width, across the top of the screen
    let x0 = 9, x1 = -9;
    for (const t of tri) {
      const o = t.o, pos = o.geometry.attributes.position;
      _m.multiplyMatrices(_inv, o.matrixWorld);
      for (const i of [t.ia, t.ib, t.ic]) { _a.fromBufferAttribute(pos, i).applyMatrix4(_m); if (_a.y > top - h) { x0 = Math.min(x0, _a.x); x1 = Math.max(x1, _a.x); } }
    }
    const hex = colorOf('banner', colorId).hex;
    this.bannerMat = this.material({ map: bannerTexture(item.id, hex), transparent: true, depthWrite: false, roughness: 0.42, metalness: 0, envMapIntensity: 0.5,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    const layers = this.fit.layers(), K = BAND / (BAND + MARGIN);
    // one copy for each glass mesh with the band on it, in that mesh's own frame (so it goes where the glass goes)
    const byMesh = new Map();
    for (const t of tri) if (Math.max(...t.ys) > top - h) { if (!byMesh.has(t.o)) byMesh.set(t.o, []); byMesh.get(t.o).push(t); }
    for (const [o, list] of byMesh) {
      const pos = o.geometry.attributes.position, P = [], U = [];
      _m.multiplyMatrices(_inv, o.matrixWorld);
      const back = _m.clone().invert();
      for (const t of list) {
        _a.fromBufferAttribute(pos, t.ia).applyMatrix4(_m); _b.fromBufferAttribute(pos, t.ib).applyMatrix4(_m); _c.fromBufferAttribute(pos, t.ic).applyMatrix4(_m);
        const N = _v.subVectors(_b, _a).cross(_d.subVectors(_c, _a)).normalize().multiplyScalar(0.0035);
        for (const p of [_a, _b, _c]) {
          U.push((p.x - x0) / Math.max(0.1, x1 - x0), 1 - (top - p.y) / h * K);
          const q = p.clone().add(N).applyMatrix4(back);
          P.push(q.x, q.y, q.z);
        }
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(U, 2));
      g.computeVertexNormals();
      const m = mine(new THREE.Mesh(g, this.bannerMat));
      m.layers.mask = layers; m.renderOrder = 2.5;           // (over the glass, 2)
      o.add(m);
      this.banners.push(m);
    }
  }

  // ---- the siren

  siren(id) {
    if (this.bar) { this.bar.removeFromParent(); this.bar.traverse((o) => { if (o.isMesh || o.isSprite) { if (o.geometry && !o.isSprite) o.geometry.dispose(); } }); this.bar = null; }
    for (const m of this.sirenMats || []) this.drop(m);
    this.sirenMats = [];
    const item = partOf('siren', id), car = this.car;
    if (!item) return;
    const group = this.bar = new THREE.Group();
    group.userData.hsDress = true;
    const layers = this.fit.layers();
    const add = (o) => { mine(o); o.layers.mask = layers; group.add(o); return o; };
    const base = this.material({ color: '#15171a', roughness: 0.45, metalness: 0.3 });
    this.sirenMats.push(base);
    let lamps;
    if (car.bike) {
      // two small lamps over the tail lamp
      const b = new THREE.Box3();
      eachVertex(car, (o) => o.userData.hsName === 'light_tail', (p) => b.expandByPoint(p));
      const c = b.isEmpty() ? new THREE.Vector3(0, 0.95, -0.9) : b.getCenter(new THREE.Vector3());
      const y = b.isEmpty() ? 0.95 : b.max.y + 0.09;
      add(new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.03, 0.07), base)).position.set(0, y - 0.03, c.z);
      lamps = [[0.07, y, c.z, 0.1, 0.05, 0.07], [-0.07, y, c.z, 0.1, 0.05, 0.07]];
    } else {
      const S = shapeOf(car);
      if (S.roof) {
        const w = THREE.MathUtils.clamp(S.roof.w * 0.8, 0.6, 1.15), y = S.roof.y;
        // the bar: a low dark base on two feet, and a lens at each end
        add(new THREE.Mesh(new THREE.BoxGeometry(w, 0.045, 0.22), base)).position.set(0, y + 0.03, S.roof.z);
        for (const d of [-1, 1]) add(new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.03, 0.18), base)).position.set(d * w * 0.38, y + 0.008, S.roof.z);
        lamps = [[w * 0.26, y + 0.085, S.roof.z, w * 0.44, 0.075, 0.18], [-w * 0.26, y + 0.085, S.roof.z, w * 0.44, 0.075, 0.18]];
        // a white center lamp between them, unlit (as real bars have their takedowns)
        add(new THREE.Mesh(new THREE.BoxGeometry(w * 0.06, 0.06, 0.16), this.material({ color: '#dfe4ea', roughness: 0.2, metalness: 0.1 }))).position.set(0, y + 0.08, S.roof.z);
        this.sirenMats.push(this.mats[this.mats.length - 1]);
      } else {
        // no roof: two lamps on the back deck
        const D = S.deck, out = THREE.MathUtils.clamp(D.w * 0.18, 0.18, 0.3), y = D.y + 0.045;
        add(new THREE.Mesh(new THREE.BoxGeometry(out * 2 + 0.2, 0.03, 0.12), base)).position.set(0, D.y + 0.012, D.z);
        lamps = [[out, y, D.z, out * 1.1, 0.06, 0.12], [-out, y, D.z, out * 1.1, 0.06, 0.12]];
      }
    }
    // the lenses: dim colored plastic until lit; a flare over each
    const colors = [item.a, item.b];
    this.lenses = lamps.map(([x, y, z, w, h, d], k) => {
      const c = new THREE.Color(colors[k]);
      const mat = this.material({ color: c.clone().multiplyScalar(0.4), emissive: c, emissiveIntensity: 0, roughness: 0.18, metalness: 0, transparent: true, opacity: 0.92 });
      this.sirenMats.push(mat);
      const lens = add(new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat));
      lens.position.set(x, y, z);
      const fmat = new THREE.SpriteMaterial({ map: flareTexture(), color: c, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false, fog: false });
      this.mats.push(fmat);
      this.sirenMats.push(fmat);
      const flare = add(new THREE.Sprite(fmat));
      flare.position.set(x, y + 0.01, z);
      flare.scale.set(1.1, 1.1, 1);
      flare.renderOrder = 3;
      // each lens works out for itself, as it is drawn, whether it is lit (so it flashes in the showroom too)
      const n = k + 1;
      lens.onBeforeRender = () => {
        const on = sirenLit(performance.now() / 1000, this.wailing || performance.now() < this.tryUntil) === n;
        mat.emissiveIntensity = on ? 9 : 0.05;
        fmat.opacity = on ? 0.85 : 0;
      };
      return { lens, mat, flare: fmat };
    });
    car.model.add(group);
  }

  // Flash the siren for a moment (Customise, trying it).
  trySiren(seconds = 2.4) { this.tryUntil = performance.now() + seconds * 1000; }

  // Each frame on the road (CarFit.update). night: 0 by day to 1.
  update(v, night) {
    if (this.tailItem) this.car.tailMat.emissive.set(v.braking > 0.05 ? this.tailItem.hex : this.tailItem.dim);
    if (this.haloMat) this.haloMat.opacity = (0.12 + 0.5 * night) * (this.car.headK ?? 1);       // (headK: lamps broken in a crash)
  }

  dispose() {
    this.lamp(null); this.tail(null);
    this.tires(null); this.brakes(null); this.lean(null); this.banner(null); this.siren(null);
    for (const m of [...this.mats]) this.drop(m);
    this.car = null;
  }
}

// One of each kind of material this file makes, to have their shaders built behind the loading screen
// with the rest (cars.js fitWarmers): the sidewalls (a picture, both sides), the banner (a picture), the
// calipers (both sides) and a flare.
export function dressWarmers(envMap) {
  const group = new THREE.Group(), box = new THREE.BoxGeometry(1, 1, 1), tex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  tex.needsUpdate = true;
  const std = (o) => new THREE.MeshStandardMaterial({ envMap, ...o });
  for (const m of [std({ map: tex, transparent: true, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true }), std({ map: tex, transparent: true, depthWrite: false, polygonOffset: true }),
    std({ side: THREE.DoubleSide }), std({ transparent: true })]) group.add(new THREE.Mesh(box, m));
  group.add(new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false, fog: false })));
  return group;
}

// One caliper, for a rim hole of radius 1 on the car's left (+x out), seen in the wheel's parent's
// frame: a curved block over the top of the disc toward the back, its face at x = 0.
let _caliper = null;
function caliperGeometry() {
  if (_caliper) return _caliper;
  const a0 = THREE.MathUtils.degToRad(30), a1 = THREE.MathUtils.degToRad(84), r0 = 0.6, r1 = 0.9;
  const s = new THREE.Shape();
  // (the shape's x is toward the car's back; its y is up)
  s.absarc(0, 0, r1, a0, a1, false);
  s.absarc(0, 0, r0, a1, a0, true);
  s.closePath();
  const g = new THREE.ExtrudeGeometry(s, { depth: 0.1, bevelEnabled: true, bevelThickness: 0.025, bevelSize: 0.025, bevelSegments: 2, curveSegments: 14 });
  g.translate(0, 0, -0.125);           // its face (with the bevel) at z = 0, its back at -0.125
  // the extrusion's z to the car's x (out), the shape's x to the car's -z (back): a turn, not a mirror
  g.applyMatrix4(new THREE.Matrix4().set(0, 0, 1, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 0, 1));
  g.computeVertexNormals();
  _caliper = g;
  return g;
}
