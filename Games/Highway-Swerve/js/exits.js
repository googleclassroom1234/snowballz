// Safehouse exits (Heat Run, the Steal the Heat trial): an exit ramp off the slow lane to a
// garage beside the road, where hot cash is banked. It is the entry (entry.js) built back to
// front: a deceleration lane opens off the slow lane (the taper, then the lane beside it, our
// barrier open over it), the ramp leaves at the nose and runs down (out of the cutting: up) to
// the land's level, across the lot, and into the garage at its far end, its door toward the
// arriving car, open and lit, a light over it green while it is open and red when it is shut.
// Signed "SAFEHOUSE EXIT" at the diverge and 500 m before it. Green arrows on the road run to the door
// along the way in, the door is framed in green light, and a column of it stands over the garage, to be
// seen from the highway (owner, 2026-12-11: "arrows pointing you to the safehouse or a glow around it").
//
// The layout, the room the world leaves and the physics are route.js's (exitLayout,
// exitWorldSpec, EntryPhysics); the meshes are entry.js's builder (buildLot) run with the
// layout's z mirrored, plus the signs and the door's lights here. Use:
//   const site = exitSite(world, zFrom, zTo);              // { kind, zNose } or null
//   const ex = new ExitRamp(world, scene, site.kind, site.zNose);
//   world.addRoom(ex.spec);                                 // before its chunks are built
//   rooms.add(ex.phys);                                     // route.js RoomsPhysics as vehicle.entry
//   ... ex.layout.inside(v.z, v.lat, margin) ... ex.setClosed(true) ...
//   world.removeRoom(ex.spec); rooms.remove(ex.phys); ex.dispose();
import * as THREE from 'three';
import { exitLayout, exitWorldSpec, exitSpan, EntryPhysics, hash32, wayIn } from './route.js';
import { Geo, buildLot, makeAsphalt, makeInterior, hideFromOverride } from './entry.js';

const W = 10.85, EDGE = 11.45;
const DOOR_H = 4.2, DOOR_TIME = 1.8;
// the world's concrete material kinds (entry.js): vertex alpha = glow + 2 * kind
const K_STEEL = 2, K_PAINT = 4;
const lin = (hex) => { const c = new THREE.Color(hex); return [c.r, c.g, c.b]; };
const C_METAL = lin(0x8d9299);
const mod = (a, n) => ((a % n) + n) % n;
const GREEN = [0.25, 3.2, 0.9], RED = [3.4, 0.28, 0.2];           // the door's light (lens; glow a little softer)

// ---------------------------------------------------------------- shared per world

// The sign faces (canvas, 1024 x 640): 0 the advance sign (500 m), 1 the sign at the diverge,
// 3 and 4 the advance sign at 300 m and 800 m (512 x 256 each), 2 the plate on the garage
// (512 x 128, at the bottom). Made-up wording.
const CW = 1024, CH = 640;
const CELLS = [[0, 0, 512, 256], [512, 0, 512, 256], [0, 512, 512, 128], [0, 256, 512, 256], [512, 256, 512, 256]];
function makeSignTexture() {
  const c = document.createElement('canvas'); c.width = CW; c.height = CH;
  const g = c.getContext('2d');
  const rrect = (x, y, w, h, r) => { g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath(); };
  const font = (wgt, px) => { g.font = `${wgt} ${px}px Helvetica, Arial, sans-serif`; };
  const plate = (x, y, w, h) => { g.fillStyle = '#f4f4f0'; rrect(x + 4, y + 4, w - 8, h - 8, 20); g.fill(); g.fillStyle = '#0d6b3d'; rrect(x + 13, y + 13, w - 26, h - 26, 13); g.fill(); };
  // an arrow pointing up and to the right (the exit is on the right), centred at (x, y)
  const arrow = (x, y, s) => {
    g.save(); g.translate(x, y); g.rotate(Math.PI / 4); g.scale(s, s);
    g.beginPath(); g.moveTo(0, -48); g.lineTo(32, -8); g.lineTo(11, -8); g.lineTo(11, 46); g.lineTo(-11, 46); g.lineTo(-11, -8); g.lineTo(-32, -8); g.closePath(); g.fill(); g.restore();
  };
  g.fillStyle = '#0d6b3d'; g.fillRect(0, 0, CW, CH);
  g.textBaseline = 'middle';
  // 0, 3, 4: advance, 500 m (300 m, 800 m)
  for (const [x, y, d] of [[0, 0, '500 m'], [0, 256, '300 m'], [512, 256, '800 m']]) {
    plate(x, y, 512, 256);
    g.fillStyle = '#f7f7f2'; g.textAlign = 'left'; font(800, 76); g.fillText('SAFEHOUSE', x + 38, y + 88);
    g.fillStyle = '#f2c230'; rrect(x + 38, y + 146, 150, 62, 8); g.fill();
    g.fillStyle = '#111'; font(800, 44); g.fillText('EXIT', x + 58, y + 178);
    g.fillStyle = '#f7f7f2'; font(700, 54); g.fillText(d, x + 210, y + 180);
    arrow(x + 440, y + 178, 0.9);
  }
  // 1: at the diverge
  plate(512, 0, 512, 256);
  g.fillStyle = '#f7f7f2'; font(800, 76); g.fillText('SAFEHOUSE', 512 + 38, 88);
  g.fillStyle = '#f2c230'; rrect(512 + 38, 146, 150, 62, 8); g.fill();
  g.fillStyle = '#111'; font(800, 44); g.fillText('EXIT', 512 + 58, 178);
  g.fillStyle = '#f7f7f2'; arrow(512 + 400, 176, 1.15);
  // 2: the plate on the garage
  plate(0, 512, 512, 128);
  g.fillStyle = '#f7f7f2'; g.textAlign = 'center'; font(800, 64); g.fillText('SAFEHOUSE', 256, 512 + 66);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  return t;
}
// Retroreflective by night where the car's lamps reach it (as the world's signs, world.js m.sign).
function makeSignMaterial(world, tex) {
  const S = world._shared;
  const m = new THREE.MeshLambertMaterial({ map: tex, emissiveMap: tex, emissive: 0xffffff });
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, { uNight: S.uNight, uCar: S.uCar });
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vSW;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvSW = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vSW;\nuniform float uNight;\nuniform vec3 uCar;')
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
{
  vec3 rel = vSW - uCar;
  float beam = smoothstep(8.0, 30.0, rel.z) * (1.0 - smoothstep(160.0, 380.0, rel.z));
  totalEmissiveRadiance *= 0.5 * uNight * (0.25 + 1.8 * beam);
}`);
  };
  m.customProgramCacheKey = () => 'hs-exit-sign';
  return m;
}
// The arrows and the glow: light added to what is behind it, faded with distance by hand (the scene's
// fog would add its own colour), its vertex colours' alpha the strength. aRun: metres along the way in,
// for the pulse that runs up the arrows to the door; below zero, no pulse.
const GUIDE_AHEAD = 150;                            // metres before the exit lane that the arrows start
function makeGuideMaterial(uT, uNight) {
  const m = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 });
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uT = uT; sh.uniforms.uNight = uNight;
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute float aRun;\nvarying float vRun;\nvarying float vFar;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvRun = aRun; vFar = -mvPosition.z;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nuniform float uT, uNight;\nvarying float vRun;\nvarying float vFar;')
      .replace('#include <color_fragment>', `#include <color_fragment>
{
  float wave = fract(vRun / 42.0 - uT * 0.75);
  float pulse = 0.3 + 0.9 * smoothstep(0.55, 0.92, wave) * (1.0 - smoothstep(0.92, 1.0, wave));
  diffuseColor.a *= vRun < 0.0 ? 1.0 - smoothstep(500.0, 1100.0, vFar) : pulse * (1.0 - smoothstep(170.0, 330.0, vFar));
  diffuseColor.a *= 1.0 - 0.62 * uNight;                              // the eye (post.js exposure) opens up after dark
}`);
  };
  m.customProgramCacheKey = () => 'hs-exit-guide';
  return m;
}
const SHARED = new WeakMap();
function sharedFor(world) {
  let s = SHARED.get(world);
  if (!s) {
    const inner = makeInterior(), tex = makeSignTexture(), uT = { value: 0 };
    s = {
      uT, guide: makeGuideMaterial(uT, world._shared.uNight),
      inside: inner.walls, slab: inner.slab, tex,
      strip: new THREE.MeshBasicMaterial({ color: new THREE.Color(4.2, 4.3, 4.6), toneMapped: true }),
      sign: makeSignMaterial(world, tex),
      green: new THREE.MeshBasicMaterial({ color: new THREE.Color(...GREEN), toneMapped: true }),
      red: new THREE.MeshBasicMaterial({ color: new THREE.Color(...RED), toneMapped: true }),
    };
    SHARED.set(world, s);
  }
  return s;
}

// Everything above put in the scene once, hidden, so that the shaders are built behind the loading
// screen (main.js warmRoad shows what is hidden while it compiles) and not at the first safehouse.
export function warmExits(world, scene) {
  const S = sharedFor(world), g = new THREE.PlaneGeometry(0.01, 0.01), n = g.attributes.position.count;
  g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * 4), 4));
  g.setAttribute('aRun', new THREE.BufferAttribute(new Float32Array(n), 1));
  const group = new THREE.Group();
  for (const m of [S.guide, S.sign, S.green]) group.add(new THREE.Mesh(g, m));
  group.name = 'exit-warm';
  group.visible = false;
  scene.add(group);
}

// ---------------------------------------------------------------- where

// Is z clear for a sign of ours on our right (a mast on the barrier's top or the verge)? Not at
// a lamp post, a phone, the world's own direction sign, a flyover, a gantry, a tunnel, a lane
// closure on our side, or in another room (its barrier may be gone).
function signClear(world, z, own) {
  if (Math.abs(mod(z + 20, 40) - 20) < 3) return false;                                  // our lamp posts (z = 0 mod 40)
  if (Math.min(mod(z - 247, 480), 480 - mod(z - 247, 480)) < 3) return false;            // emergency phones
  for (const b of [Math.floor(z / 700) - 1, Math.floor(z / 700), Math.floor(z / 700) + 1]) {
    const zs = b * 700 + 333 + Math.floor((hash32(world.seed, b) >>> 24) / 256 * 8) * 20;  // world.js _roadside's direction sign
    if (Math.abs(zs - z) < 24) return false;
  }
  const zn = world.zoneAt(z);
  if (zn.tunnel) return false;
  const Z = world._zoneAtZ(z);
  if (Z.id === 'tunnel' && z > Z.coverA - 40 && z < Z.coverB + 40) return false;
  for (const o of Z.overpasses) if (Math.abs(o - z) < 40) return false;
  for (const g of Z.gantries) if (Math.abs(g - z) < 30) return false;
  for (const c of Z.closures) if (c.lane === 0 && z > c.z0 - 175 && z < c.z0 + 15) return false;    // its signs on our side
  for (const r of world.rooms || []) if (r !== own && z > r.z0 - 10 && z < r.z1 + 10) return false;
  return true;
}

// The first place from zFrom on (to zTo, in steps of `step`) where an exit can be added now:
// { kind, zNose } or null (World.roomSiteOk on the span it would take on any land).
export function exitSite(world, zFrom, zTo = zFrom + 3000, step = 30) {
  for (let z = zFrom; z <= zTo; z += step) {
    const zn = Math.round(z / 6) * 6, [a, b] = exitSpan(zn);
    const kind = world.roomSiteOk(a, b);
    if (kind) return { kind, zNose: zn };
  }
  return null;
}

// ---------------------------------------------------------------- the exit

export class ExitRamp {
  // world: the highway's World; scene: its scene; kind: the land ('city' | 'port' | 'trench',
  // World.roomSiteOk); zNose: where the ramp leaves the highway (absolute z, put on a 6 m ring).
  // opts.cars: parked cars for the lot (route.js exitCars; default from zNose).
  constructor(world, scene, kind, zNose, opts = {}) {
    this.world = world; this.scene = scene; this.kind = kind;
    const L = this.layout = exitLayout(kind, zNose);
    this.spec = exitWorldSpec(L, opts.cars);                 // for World.addRoom
    this.phys = new EntryPhysics(L, world);                  // for Vehicle.entry (or a RoomsPhysics)
    this.group = new THREE.Group(); this.group.name = 'exit';
    scene.add(this.group);
    const S = this._S = sharedFor(world);
    this.lamps = { pos: { value: Array.from({ length: 16 }, () => new THREE.Vector4()) }, n: { value: 0 } };
    this.mat = {
      asph: makeAsphalt(world._shared, world._tex.noise, this.lamps, false),
      paint: makeAsphalt(world._shared, world._tex.noise, this.lamps, true),
      conc: world._mat.conc, glow: world._mat.glowN,
      inside: S.inside, slab: S.slab, strip: S.strip,
    };
    this.meshes = [];
    this.inner = null; this.doorMesh = null; this.railMesh = null; this.doorTop = null;
    this.signZ = { advance: null, diverge: null };
    const n0 = L.zNose;
    const r = buildLot(this, L.base, world, { z: (z) => n0 - z, extra: (G) => this._extra(G) });
    this.parts = r.parts;
    // the door's lights and the signs: meshes of their own
    const base = L.EA;
    const mk = (g, mat, opts2 = {}) => {
      if (!g.nv) return null;
      const m = new THREE.Mesh(g.geometry(base), mat);
      m.matrixAutoUpdate = false; m.matrix.makeTranslation(0, 0, base); m.matrixWorldNeedsUpdate = true;
      m.castShadow = !!opts2.cast; m.receiveShadow = !!opts2.recv;
      this.group.add(m); this.meshes.push(m);
      return m;
    };
    this.lens = mk(this._lensGeo, S.green);
    this.signs = mk(this._signGeo, S.sign, { recv: true });
    this._lensGeo = this._signGeo = null;
    this.guide = this._buildGuide(base);
    this.closed = false; this._target = 1; this._anim = false;
    this.setDoor(1);
    this._status(false);
  }

  // The signs' masts and faces, the door's lights (world space; buildLot's extra hook).
  _extra(G) {
    const w = this.world, L = this.layout;
    const at = (z, lat, rel) => [w.centerX(z) + lat, w.height(z) + rel, z];
    const block = (g, z0, z1, la, lb, y0, y1, col, faces = 63) => {
      const P = at;
      if (faces & 1) { const a = P(z0, la, y1), b = P(z0, lb, y1), c = P(z1, lb, y1), d = P(z1, la, y1); g.quad(a, b, c, d, col, [0, 1, 0]); }
      if (faces & 2) { const a = P(z0, la, y0), b = P(z0, lb, y0), c = P(z0, lb, y1), d = P(z0, la, y1); g.quad(a, b, c, d, col, [0, 0, -1]); }
      if (faces & 4) { const a = P(z1, la, y0), b = P(z1, lb, y0), c = P(z1, lb, y1), d = P(z1, la, y1); g.quad(a, b, c, d, col, [0, 0, 1]); }
      if (faces & 8) { const a = P(z0, la, y0), b = P(z1, la, y0), c = P(z1, la, y1), d = P(z0, la, y1); g.quad(a, b, c, d, col, [Math.sign(la - lb) || 1, 0, 0]); }
      if (faces & 16) { const a = P(z0, lb, y0), b = P(z1, lb, y0), c = P(z1, lb, y1), d = P(z0, lb, y1); g.quad(a, b, c, d, col, [Math.sign(lb - la) || 1, 0, 0]); }
      if (faces & 32) { const a = P(z0, la, y0), b = P(z1, la, y0), c = P(z1, lb, y0), d = P(z0, lb, y0); g.quad(a, b, c, d, col, [0, -1, 0]); }
    };
    const signs = this._signGeo = new Geo(), lens = this._lensGeo = new Geo();
    // a face of the sign texture: cell k on a panel at z facing back down the road (-z), its
    // left edge (the driver's left) at la, the right at lb, from y0 to y1 over the road
    const face = (z, la, lb, y0, y1, k) => {
      const [cx, cy, cw, ch] = CELLS[k], u0 = cx / CW, u1 = (cx + cw) / CW, v1 = 1 - cy / CH, v0 = 1 - (cy + ch) / CH;
      signs.quad(at(z, la, y0), at(z, lb, y0), at(z, lb, y1), at(z, la, y1), [1, 1, 1, 1], [0, 0, -1], [[u0, v0], [u1, v0], [u1, v1], [u0, v1]]);
    };
    const steel = [C_METAL[0], C_METAL[1], C_METAL[2], K_STEEL + 0.35], back = [0.3, 0.32, 0.34, K_PAINT + 0.1];
    // a sign on a mast standing on our barrier's top (on a viaduct) or the verge, its face over
    // the shoulder and the edge of the slow lane
    const cantilever = (z, k) => {
      const d = w._groundAt(z), elev = d < -0.8;
      const ml = elev ? -(W + 0.36) : -(EDGE + 0.42), my = elev ? 1.0 : 0;
      const pc = -9.0, hw = 2.7, yb = 5.7, yt = 8.4;
      block(G.conc, z + 0.12, z + 0.38, ml - 0.13, ml + 0.13, my, yt + 0.25, steel);                  // the mast, behind the face
      if (!elev) block(G.conc, z - 0.05, z + 0.55, ml - 0.3, ml + 0.3, -0.05, 0.35, [0.74, 0.74, 0.7, 0.3]);   // its footing
      for (const y of [yb + 0.5, yt - 0.5]) block(G.conc, z + 0.12, z + 0.24, ml, pc + hw - 0.3, y - 0.07, y + 0.07, steel, 1 | 2 | 4 | 32 | 16);
      block(G.conc, z + 0.01, z + 0.12, pc - hw, pc + hw, yb, yt, back, 4 | 8 | 16 | 1 | 32);         // the panel's back and edges
      face(z, pc + hw, pc - hw, yb, yt, k);
    };
    // the advance sign 500 m before the diverge, and one at it (on the barrier still standing
    // just before the gap): the first clear place near each
    const pick = (z0, dz, n) => { for (let i = 0; i < n; i++) { const z = z0 + (i % 2 ? 1 : -1) * Math.ceil(i / 2) * dz; if (signClear(w, z, this.spec)) return z; } return null; };
    const pickBack = (z0, dz, n) => { for (let i = 0; i < n; i++) { const z = z0 - i * dz; if (signClear(w, z, this.spec)) return z; } return null; };
    let zA = null, cA = 0;
    for (const [d, cell, n] of [[500, 0, 21], [300, 3, 13], [800, 4, 21]]) { zA = pick(L.zDiverge - d, 6, n); cA = cell; if (zA !== null) break; }
    const zD = pickBack(L.zDiverge - 4, 6, 10);
    if (zA !== null) cantilever(zA, cA);
    if (zD !== null) cantilever(zD, 1);
    this.signZ = { advance: zA, diverge: zD };
    // the garage: a plate beside the door, and a light bar over it (green open, red shut)
    const Gr = L.gar, Lv = L.level, z0 = Gr.z0, mid = (Gr.door0 + Gr.door1) / 2;
    block(G.conc, z0 - 0.05, z0, Gr.lat1 - 0.3, Gr.door1 + 0.35, Lv + 3.0, Lv + 3.74, back, 2 | 1 | 32 | 8 | 16);
    face(z0 - 0.055, Gr.lat1 - 0.36, Gr.door1 + 0.41, Lv + 3.04, Lv + 3.7, 2);
    this._glow0 = G.glow.nv;
    for (const [la, lb] of [[Gr.door0 + 0.1, mid - 0.42], [mid + 0.42, Gr.door1 - 0.1]]) {
      block(G.conc, z0 - 0.14, z0 - 0.06, la - 0.04, lb + 0.04, Lv + DOOR_H + 0.2, Lv + DOOR_H + 0.48, back, 63);    // housing
      block(lens, z0 - 0.17, z0 - 0.14, la, lb, Lv + DOOR_H + 0.23, Lv + DOOR_H + 0.45, [1, 1, 1, 1], 2 | 1 | 32);
      for (const f of [0.2, 0.8]) G.glow.sprite(at(z0 - 0.3, la + (lb - la) * f, Lv + DOOR_H + 0.34), 2.4, GREEN, 0.0032);
    }
    this._glow1 = G.glow.nv;
  }

  // The arrows on the road and the green door (makeGuideMaterial): one mesh.
  _buildGuide(base) {
    const w = this.world, L = this.layout, p = [], c = [], run = [], idx = [];
    const G = [0.16, 2.1, 0.62];
    const rel = (z, lat) => (lat < -L.W && z > L.EA && z < L.EB ? L.surface(z) : 0);
    const vert = (z, lat, y, a, r) => { p.push(w.centerX(z) + lat, w.height(z) + y, z - base); c.push(G[0], G[1], G[2], a); run.push(r); return run.length - 1; };
    const tri = (...i) => idx.push(...i), quad = (a, b, d, e) => tri(a, b, d, a, d, e);
    const z0 = L.zDiverge - GUIDE_AHEAD, z1 = L.gF - 4;
    // the arrows: chevrons lying on the road, closer together off the highway
    for (let z = z0; z < z1; z += z < L.zNose ? 11 : 7) {
      const lat = wayIn(L, z), dz = 1, dl = wayIn(L, z + 2) - wayIn(L, z - 2);
      const len = Math.hypot(4, dl), fz = 4 / len * dz, fl = dl / len;          // the way it points, in road space
      const at = (f, s, a) => { const zz = z + fz * f - fl * s, ll = lat + fl * f + fz * s; return vert(zz, ll, rel(zz, ll) + 0.07, a, z - z0); };
      for (const s of [-1, 1]) quad(at(1.5, 0, 0.75), at(-0.3, 1.35 * s, 0.75), at(-1.15, 1.35 * s, 0.4), at(0.45, 0, 0.4));
    }
    // upright ones over our barrier on the way to the exit lane, pointing off to it, two by two
    for (let z = L.zDiverge - GUIDE_AHEAD; z < L.zDiverge - 2; z += 16) for (const o of [0, 1.15]) {
      const lat = -(EDGE + 0.2) - o, at = (dl, y, a) => vert(z, lat + dl, 2.1 + y, a, z - z0 + o * 4);
      for (const s of [-1, 1]) quad(at(-0.65, 0, 1), at(0.35, 0.95 * s, 1), at(0.9, 0.95 * s, 0.55), at(-0.1, 0, 0.55));
    }
    // a pool of light on the ground at the door
    const door = (L.gar.door0 + L.gar.door1) / 2, zd = L.gF - 1.5, mid = vert(zd, door, L.level + 0.06, 0.4, -1), ring = [];
    for (let i = 0; i <= 20; i++) { const t = i / 20 * Math.PI * 2; ring.push(vert(zd + Math.cos(t) * 6.5, door + Math.sin(t) * 5.5, L.level + 0.06, 0, -1)); }
    for (let i = 0; i < 20; i++) tri(mid, ring[i], ring[i + 1]);
    // the door outlined in green neon, all four sides, as the Roblox version lights its door (ExitView.luau
    // "the door, lit up green"; owner, 2026-12-11: no marker in the air, the safehouse is to be seen by its
    // own light): a solid bright band, a soft glow outside it and a little inside
    const zf = L.gF - 0.09, y0 = L.level + 0.02, yt = L.level + DOOR_H + 0.06, CORE = 0.13;
    const band = (a0, b0, a1, b1, da, db, glow) => {          // from (lat a0, y b0) to (a1, b1); (da, db) the way out, a unit
      const at = (k, al) => [vert(zf, a0 + da * k, b0 + db * k, al, -1), vert(zf, a1 + da * k, b1 + db * k, al, -1)];
      const inn = at(-CORE - 0.35, 0), c0 = at(-CORE, 1), c1 = at(CORE, 1), out = at(CORE + glow, 0);
      quad(inn[0], inn[1], c0[1], c0[0]); quad(c0[0], c0[1], c1[1], c1[0]); quad(c1[0], c1[1], out[1], out[0]);
    };
    const dl0 = L.gar.door0 - 0.1, dl1 = L.gar.door1 + 0.1;
    band(dl0, y0, dl0, yt, -1, 0, 1.2); band(dl1, y0, dl1, yt, 1, 0, 1.2); band(dl0 - CORE, yt, dl1 + CORE, yt, 0, 1, 1.2);
    // the sill on the floor, closing the rectangle (its glow lies on the floor, towards the car)
    const zs = zf - 0.02, ys = L.level + 0.05, sill = (dz0, dz1, a0, a1) => [vert(zs - dz0, dl0 - CORE, ys, a0, -1), vert(zs - dz0, dl1 + CORE, ys, a0, -1), vert(zs - dz1, dl1 + CORE, ys, a1, -1), vert(zs - dz1, dl0 - CORE, ys, a1, -1)];
    { const [a, b, d, e] = sill(0, 2 * CORE, 1, 1); quad(a, b, d, e); }
    { const [a, b, d, e] = sill(2 * CORE, 2 * CORE + 1.4, 1, 0); quad(a, b, d, e); }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(p), 3));
    g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(c), 4));
    g.setAttribute('aRun', new THREE.BufferAttribute(new Float32Array(run), 1));
    g.setIndex(idx);
    g.computeBoundingSphere();
    const m = new THREE.Mesh(g, this._S.guide);
    m.matrixAutoUpdate = false; m.matrix.makeTranslation(0, 0, base); m.matrixWorldNeedsUpdate = true;
    m.renderOrder = 4;
    hideFromOverride(m);
    this.group.add(m); this.meshes.push(m);
    return m;
  }

  // The door's light: green (open) or red (shut), lens and glow.
  _status(closed) {
    if (this.lens) this.lens.material = closed ? this._S.red : this._S.green;
    if (this.guide) this.guide.visible = !closed;
    const g = this.parts.glow;
    if (!g || this._glow1 <= this._glow0) return;
    const C = g.geometry.attributes.color, rgb = closed ? RED : GREEN, k = 0.8;
    for (let i = this._glow0; i < this._glow1; i++) C.setXYZ(i, rgb[0] * k, rgb[1] * k, rgb[2] * k);
    C.needsUpdate = true;
  }

  // The roller door: t 0 shut, 1 open (as Entry.setDoor).
  setDoor(t) {
    this.door = t;
    if (!this.doorMesh) return;
    const k = Math.max(0.02, 1 - t);
    this.doorMesh.scale.y = k;
    this.railMesh.position.set(this.doorTop[0], this.doorTop[1] - DOOR_H * k, this.doorTop[2]);
    this.doorMesh.visible = t < 0.995;
  }

  // Shut (the police can see the car) or open. The wall across the door's opening is on from
  // the moment it is shut (EntryPhysics.setDoorClosed). animate: roll the door down (or up) over
  // 1.8 s in update(dt) instead of at once.
  setClosed(closed, animate = false) {
    closed = !!closed;
    if (closed === this.closed && !animate) { this.setDoor(closed ? 0 : 1); return; }
    this.closed = closed;
    this.phys.setDoorClosed(closed);
    this._status(closed);
    this._target = closed ? 0 : 1;
    this._anim = !!animate;
    if (!animate) this.setDoor(this._target);
  }

  // Each frame: the arrows' pulse, and the door while it is moving.
  update(dt) {
    this._S.uT.value = (this._S.uT.value + dt) % 1000;
    if (!this._anim) return;
    const d = this._target - this.door, step = dt / DOOR_TIME;
    if (Math.abs(d) <= step) { this.setDoor(this._target); this._anim = false; } else this.setDoor(this.door + Math.sign(d) * step);
  }

  // Wet roads mirror the sky and the street: the live reflection map on the asphalt in the rain.
  setEnvMap(tex) {
    for (const m of [this.mat.asph, this.mat.paint]) { if (m.envMap !== tex) { m.envMap = tex; m.needsUpdate = true; } }
  }

  // The car in the garage: a chase camera that has followed it in stays inside the walls, under
  // the roof and short of the back wall (road space, with a margin). Returns true if it moved p.
  clampCamera(p, v) {
    const I = this.inner, w = this.world;
    if (!I) return false;
    const carIn = v.z > I.z0 - 0.5 && v.z < I.z1 && v.lat > I.lat0 && v.lat < I.lat1;
    if (!carIn || p.z < I.z0 - 0.2) return false;
    const lat = p.x - w.centerX(p.z), rel = p.y - w.height(p.z), m = 0.35;
    let z = p.z, la = lat, y = rel;
    if (z > I.z1 - m) z = I.z1 - m;
    if (la < I.lat0 + m) la = I.lat0 + m; else if (la > I.lat1 - m) la = I.lat1 - m;
    if (y > I.y1 - m) y = I.y1 - m;
    if (z === p.z && la === lat && y === rel) return false;
    p.set(w.centerX(z) + la, w.height(z) + y, z);
    return true;
  }

  // Draw calls this exit adds when all of it is in view (a dev readout).
  get drawCalls() { let n = 0; for (const m of this.meshes) if (m.visible) n++; return n; }

  // Everything of its own is freed (the shared sign, interior and light materials stay with
  // the world). The world's room (World.removeRoom(ex.spec)) and the physics' place in a
  // RoomsPhysics are the caller's.
  dispose() {
    for (const m of this.meshes) { this.group.remove(m); m.geometry.dispose(); }
    this.meshes.length = 0;
    this.scene.remove(this.group);
    this.mat.asph.dispose(); this.mat.paint.dispose();
    this.doorMesh = this.railMesh = this.inner = this.lens = this.signs = this.guide = null;
  }
}

