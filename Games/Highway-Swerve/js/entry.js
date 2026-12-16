// The start of a free drive: the car waits in a garage beside the highway, the roller door
// goes up, and the player drives out across the parking lot, up (or, from the top of a
// cutting, down) the on-ramp and merges into the slow lane. The layout and the physics are
// route.js's (entryLayout, EntryPhysics); this module builds what is seen and runs the start.
//
// Everything is built in road space (z along the road, lat across it, + the driver's left)
// and put in the world with the road's own pure-X offset: x = centerX(z) + lat, y = height(z)
// + the height over the road. The concrete, steel and the garage's cladding use the world's
// own concrete material (world.js: the same vertex format and kinds as its batches), so they
// light, weather and wet like the road's; the asphalt and its markings have a material of
// their own (photo asphalt from the world's texture kit, lamp pools after dark, a wet sheen);
// the garage's interior is lit by its strip lights only (baked into its vertex colours).
import * as THREE from 'three';
import { entryLayout, entryWorldSpec, EntryPhysics, lotKind, zoneStart, driveSeed, nextStart, loadStarts, saveStarts, lotBays, lotCars, carParkLayout, parkSolids, parkLamps } from './route.js';
import { LotView, parkPaint } from './lotview.js';
import { onRamp } from './carpark.js';

const lin = (hex) => { const c = new THREE.Color(hex); return [c.r, c.g, c.b]; };
const C_BAR_LO = lin(0x8a8a86), C_BAR_HI = lin(0xbdbcb6), C_BAR_TOP = lin(0xc6c5bf);
const C_WALL_LO = lin(0x8f8b84), C_WALL_HI = lin(0xa8a59d), C_CAP = lin(0xb6b3ab);
const C_METAL = lin(0x8d9299);
const smooth = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
const DOOR_WAIT = 0.15, DOOR_TIME = 1.35;        // seconds before the door starts up, and its travel (the Roblox version's, 2026-12-11; were 0.7 and 1.8)
const DOOR_H = 4.2;                              // the opening's height
// Concrete material kinds: vertex alpha = glow + 2 * kind (world.js CONC_MAIN)
const K_CONC = 0, K_STEEL = 2, K_PAINT = 4, K_LENS = 6, K_CAST = 10, K_BAR = 12, K_WALL = 14;
const CLAD = K_PAINT + 0.65, ROLLER = K_PAINT + 0.75;

// ---------------------------------------------------------------- geometry writer

// mz: the positions written are mirrored along z (an exit: exits.js), so a hint's z is too.
export class Geo {
  constructor(mz = false) { this.p = []; this.n = []; this.c = []; this.u = []; this.i = []; this.nv = 0; this.mz = mz; }
  vert(q, n, uv, c) {
    this.p.push(q[0], q[1], q[2]); this.n.push(n[0], n[1], n[2]); this.u.push(uv[0], uv[1]);
    this.c.push(c[0], c[1], c[2], c[3]);
    return this.nv++;
  }
  // Flat quad a b c d; hint says which side is the front, so the winding is always right.
  // col: one [r, g, b, a] or four; uv: four [u, v] (default the unit square).
  quad(a, b, c, d, col, hint, uv) {
    const ax = b[0] - a[0], ay = b[1] - a[1], az = b[2] - a[2];
    let bx = d[0] - a[0], by = d[1] - a[1], bz = d[2] - a[2];
    let nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
    let l = Math.hypot(nx, ny, nz);
    if (l < 1e-9) {
      bx = c[0] - a[0]; by = c[1] - a[1]; bz = c[2] - a[2];
      nx = ay * bz - az * by; ny = az * bx - ax * bz; nz = ax * by - ay * bx; l = Math.hypot(nx, ny, nz);
      if (l < 1e-9) return;
    }
    nx /= l; ny /= l; nz /= l;
    const flip = !!hint && nx * hint[0] + ny * hint[1] + (this.mz ? -nz : nz) * hint[2] < 0;
    if (flip) { nx = -nx; ny = -ny; nz = -nz; }
    const n = [nx, ny, nz], cs = typeof col[0] === 'number' ? [col, col, col, col] : col, U = uv || [[0, 0], [1, 0], [1, 1], [0, 1]];
    const i0 = this.vert(a, n, U[0], cs[0]), i1 = this.vert(b, n, U[1], cs[1]), i2 = this.vert(c, n, U[2], cs[2]), i3 = this.vert(d, n, U[3], cs[3]);
    if (flip) this.i.push(i0, i2, i1, i0, i3, i2); else this.i.push(i0, i1, i2, i0, i2, i3);
  }
  // Glow sprite in the format of the world's glow batches (normal: the corner offset and
  // the minimum angular size; alpha 1).
  sprite(q, size, rgb, k) {
    const h = size / 2, c = [rgb[0], rgb[1], rgb[2], 1];
    const i0 = this.vert(q, [-h, -h, k], [0, 0], c), i1 = this.vert(q, [h, -h, k], [1, 0], c);
    const i2 = this.vert(q, [h, h, k], [1, 1], c), i3 = this.vert(q, [-h, h, k], [0, 1], c);
    this.i.push(i0, i1, i2, i0, i2, i3);
  }
  geometry(baseZ) {
    const g = new THREE.BufferGeometry(), P = new Float32Array(this.p);
    for (let i = 2; i < P.length; i += 3) P[i] -= baseZ;
    g.setAttribute('position', new THREE.BufferAttribute(P, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(this.n), 3));
    g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(this.c), 4));
    g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(this.u), 2));
    g.setIndex(this.nv > 65535 ? new THREE.BufferAttribute(new Uint32Array(this.i), 1) : new THREE.BufferAttribute(new Uint16Array(this.i), 1));
    g.computeBoundingSphere();
    return g;
  }
}

// ---------------------------------------------------------------- materials

// Asphalt and its paint: three's standard material, its albedo given grain by the world's
// photo asphalt (texture kit layer 0, the 4.04 m tile, as the world's lots), darker and
// glossier in the wet, and pools of light under the entry's own lamps after dark.
const ASPH_PARS = /* glsl */`
uniform sampler2DArray uKitC1, uKitO1;
uniform sampler2D uNoise;
uniform float uKit, uWetW, uWet, uPud, uSSR;
uniform vec3 uLamp;
uniform vec4 uELamp[20];
uniform int uENL;
varying vec3 vEW;
varying float vENy;
float eRough = 0.9, eFilm = 0.0, ePud = 0.0, eMirK = 0.0;
`;
// (round 2) After rain the water stands in shallow pools where the lot is level (not on the
// ramp's grade: it runs off), and the film and the pools hand their share of the reflected
// light to the post pass's mirror (post.js MIRROR_FRAG), as the road does (world.js
// ROAD_RADIANCE, ROAD_MIRROR): lamps and tail lights mirror in the lot and on the ramp too.
const ASPH_MAIN = /* glsl */`
{
  vec2 ep = vEW.xz;
  vec3 nz = texture2D(uNoise, ep * 0.031).rgb;
  diffuseColor.rgb *= 0.86 + 0.28 * nz.g;
  if (uKit > 0.5) {
    vec3 kc = texture(uKitC1, vec3(ep / 4.04, 0.0)).rgb, ko = texture(uKitO1, vec3(ep / 4.04, 0.0)).rgb;
    float lm = dot(kc, vec3(0.2126, 0.7152, 0.0722)) / 0.2296;
    diffuseColor.rgb *= clamp(mix(vec3(lm), kc / vec3(0.2379, 0.2284, 0.2212), 0.35), vec3(0.25), vec3(2.5));
    eRough = mix(0.9, ko.g, 0.6);
  }
  float wet = max(uWetW, uWet * 0.45);
  eFilm = wet;
  if (uPud > 0.004) {
    float dep = texture2D(uNoise, ep * 0.0137 + 0.37).a * 0.62 + nz.g * 0.38;
    float lvl = 0.9 - 0.25 * sqrt(uPud);
    ePud = smoothstep(lvl, lvl + 0.05, dep) * smoothstep(0.9993, 0.99995, vENy);
  }
  diffuseColor.rgb *= (1.0 - 0.42 * wet * (0.7 + 0.3 * nz.b)) * (1.0 - 0.3 * ePud);
  eRough = mix(eRough, 0.16 + 0.2 * nz.r, wet * 0.9);
  eRough = mix(eRough, 0.05, ePud);
}
`;
// the share (in the light stage: radiance is the env map's reflection, three's split sum)
const ASPH_MIRROR = /* glsl */`
if (uSSR > 0.5) {
  float sh = max(0.85 * eFilm, ePud) * smoothstep(0.0, 0.35, uPud);
  vec2 fab = DFGApprox(geometryNormal, geometryViewDir, material.roughness);
  eMirK = sh * (material.specularColor.g * fab.x + material.specularF90 * fab.y);
  radiance *= 1.0 - sh;
}
`;
// written after the fog, as the road's (fog hides the mirror as it hides the asphalt)
const ASPH_SHARE = /* glsl */`#include <opaque_fragment>
#ifdef USE_FOG
eMirK *= 1.0 - smoothstep(fogNear, fogFar, vFogDepth);
#endif
gl_FragColor.a = 1.0 - eMirK;
`;
const ASPH_LAMPS = /* glsl */`
{
  float eE = 0.0;
  for (int i = 0; i < 20; i++) {
    if (i >= uENL) break;
    vec3 d = uELamp[i].xyz - vEW;
    float d2 = dot(d, d) + 1.0;
    eE += uELamp[i].w * (210.0 / (3.14159 * d2)) * clamp(d.y * inversesqrt(d2), 0.0, 1.0);
  }
  totalEmissiveRadiance += diffuseColor.rgb * uLamp * (0.07 + eE);
}
`;
export function makeAsphalt(shared, noise, lamps, paint) {
  while (lamps.pos.value.length < 20) lamps.pos.value.push(new THREE.Vector4());      // (as many as the shader's uELamp)
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, metalness: 0, polygonOffset: true, polygonOffsetFactor: paint ? -2 : -1, polygonOffsetUnits: paint ? -4 : -2 });
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, { uKit: shared.uKit, uKitC1: shared.uKitC1, uKitO1: shared.uKitO1, uWetW: shared.uWetW, uWet: shared.uWet, uPud: shared.uPud, uSSR: shared.uSSR, uLamp: shared.uLamp, uNoise: { value: noise }, uELamp: lamps.pos, uENL: lamps.n });
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vEW;\nvarying float vENy;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvEW = (modelMatrix * vec4(transformed, 1.0)).xyz;\nvENy = normalize(mat3(modelMatrix) * objectNormal).y;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\n' + ASPH_PARS)
      .replace('#include <color_fragment>', '#include <color_fragment>\n' + ASPH_MAIN)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = eRough;')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n' + ASPH_LAMPS)
      .replace('#include <lights_fragment_maps>', '#include <lights_fragment_maps>\n' + ASPH_MIRROR)
      .replace('#include <opaque_fragment>', ASPH_SHARE);
  };
  m.customProgramCacheKey = () => 'hs-entry-asphalt';
  return m;
}

// The garage's inside, lit by its strip lights alone (the light is in the vertex colours):
// painted blockwork on the walls, a power-floated slab underfoot and overhead.
export function canvasTex(w, h, draw) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  return t;
}
export function makeInterior() {
  let s = 7;
  const r = () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
  // 3 m square: courses 0.1875 m (16), blocks 0.375 m (8), every other course offset half a block
  const blocks = canvasTex(256, 256, (g, w, h) => {
    g.fillStyle = '#d4d3cd'; g.fillRect(0, 0, w, h);
    for (let row = 0; row < 16; row++) {
      for (let k = -1; k < 8; k++) {
        const x = k * 32 + (row % 2 ? 16 : 0), y = row * 16, v = 200 + Math.floor(r() * 26);
        g.fillStyle = `rgb(${v},${v},${v - 6})`; g.fillRect(x + 1, y + 1, 30, 14);
      }
      g.fillStyle = 'rgba(70,70,66,0.35)'; g.fillRect(0, row * 16, w, 1.5);
      for (let k = 0; k <= 8; k++) g.fillRect(k * 32 + (row % 2 ? 16 : 0), row * 16, 1.5, 16);
    }
  });
  const slab = canvasTex(256, 256, (g, w, h) => {
    g.fillStyle = '#b4b2ab'; g.fillRect(0, 0, w, h);
    for (let i = 0; i < 120; i++) { const x = r() * w, y = r() * h, rad = 18 + r() * 50; g.fillStyle = `rgba(${r() < 0.5 ? '60,58,54' : '235,233,226'},${0.012 + r() * 0.022})`; g.beginPath(); g.arc(x, y, rad, 0, Math.PI * 2); g.fill(); }
    for (let i = 0; i < 5; i++) { const x = r() * w, y = r() * h; g.fillStyle = 'rgba(30,26,22,0.07)'; g.beginPath(); g.ellipse(x, y, 14 + r() * 30, 8 + r() * 14, r() * 3, 0, Math.PI * 2); g.fill(); }
    g.fillStyle = 'rgba(60,60,56,0.5)'; g.fillRect(0, 0, w, 1.5); g.fillRect(0, 0, 1.5, h);
  });
  return { walls: new THREE.MeshBasicMaterial({ vertexColors: true, map: blocks }), slab: new THREE.MeshBasicMaterial({ vertexColors: true, map: slab }) };
}

// ---------------------------------------------------------------- the entry

export class Entry {
  // world: the highway's World; scene: its scene.
  constructor(world, scene) {
    this.world = world; this.scene = scene;
    this.group = new THREE.Group(); this.group.name = 'entry';
    scene.add(this.group);
    const S = world._shared;
    this.lamps = { pos: { value: Array.from({ length: 16 }, () => new THREE.Vector4()) }, n: { value: 0 } };
    this.mat = {
      asph: makeAsphalt(S, world._tex.noise, this.lamps, false),
      paint: makeAsphalt(S, world._tex.noise, this.lamps, true),
      conc: world._mat.conc,
      glow: world._mat.glowN,
      ...(() => { const m = makeInterior(); return { inside: m.walls, slab: m.slab }; })(),
      strip: new THREE.MeshBasicMaterial({ color: new THREE.Color(4.2, 4.3, 4.6), toneMapped: true }),
    };
    // the car park has more lamps than one set holds: its ramp and merge have a set of their own
    this.rampLamps = { pos: { value: [] }, n: { value: 0 } };
    this.mat.asphR = makeAsphalt(S, world._tex.noise, this.rampLamps, false);
    this.mat.paintR = makeAsphalt(S, world._tex.noise, this.rampLamps, true);
    this.park = null;              // the car park's big screen, signs and gate (lotview.js), on the shared highway
    this.shift = 0;                // metres along the road that it is all drawn further on (a later lap: _place)
    this.left = false;             // the car has merged (the car park), and
    this.barred = false;           // is far enough away for the highway's barrier to be whole
    this.meshes = [];
    this.layout = null; this.physics = null;
    this.phase = 'off';            // off | wait | door | drive | done
    this.t = 0; this.door = 0;
    this.doorTime = DOOR_TIME;     // seconds the door takes to go up (the 'door' phase; the sound's length)
    this.plan = null;
  }

  // The next free drive: a new seed and the next start kind of the cycle (not taken from the
  // cycle until the drive starts: commit). Returns { seed, start, lot, layout, world: { start,
  // zoneStart, entry } } for World.reseed.
  // fixed: { seed, start, loop } given (the highway everybody shares: its seed, the city, a loop: route.js
  // loopPlan); the start cycle then does not move on.
  planDrive(rand = Math.random, fixed = null) {
    const n = fixed ? { kind: fixed.start, state: loadStarts() } : nextStart(loadStarts(), rand);
    const seed = fixed ? fixed.seed : driveSeed(rand), lot = lotKind(seed, n.kind), loop = !!(fixed && fixed.loop), layout = loop ? carParkLayout() : entryLayout(lot);
    const cars = this._lotCars(layout, seed);
    if (layout.park) layout.solids = parkSolids(layout, cars);
    this.plan = { seed, start: n.kind, lot, layout, loop, next: n.state, world: { start: n.kind, zoneStart: zoneStart(n.kind), entry: entryWorldSpec(layout, cars), loop } };
    return this.plan;
  }
  commit() { if (this.plan) saveStarts(this.plan.next); }

  // Parked cars for the lot's bays, from the drive's seed: [lat, z, yaw, model, r, g, b, seed]
  _lotCars(L, seed) { return lotCars(L, seed); }
  // The lot's bays (route.js lotBays): { lat, z, yaw, side } of each bay's middle.
  _bays(L) { return lotBays(L); }

  // Build the entry's meshes for the world as now seeded (World.reseed with this plan).
  build(plan = this.plan) {
    this.clear();
    const L = plan.layout, w = this.world;
    this.layout = L;
    this.physics = new EntryPhysics(L, w);
    this._move(0);
    if (L.park) { this.physics.loop = w.loop; this.park = this.park || new LotView(this); }
    buildLot(this, L, w, null);
    this._placeRoom(L, w);
    if (this.park) this.park.begin(!!L.park);
    this.phase = 'off'; this.door = 0;
    this.setDoor(0);
  }

  // The garage's inside: the garage screen's room (workshop.js buildRoom, given as this.room by
  // main.js), made once and put where this drive's garage stands, so that DRIVE goes on in the
  // room the garage screen showed. Garage space's origin is the door's inside face, on the floor.
  _placeRoom(L, w) {
    if (!this.room) return;
    if (!this.roomMesh) { this.roomMesh = this.room().group; this.group.add(this.roomMesh); }
    const G = L.gar, z = G.z1 - G.front, lat = (G.door0 + G.door1) / 2;
    this.roomMesh.position.set(w.centerX(z) + lat, w.height(z) + L.level + 0.03, z);
    this.roomMesh.updateMatrixWorld(true);
  }

  setDoor(t) {
    this.door = t;
    if (!this.doorMesh) return;
    const k = Math.max(0.02, 1 - t);
    this.doorMesh.scale.y = k;
    this.railMesh.position.set(this.doorTop[0], this.doorTop[1] - DOOR_H * k, this.doorTop[2]);
    this.doorMesh.visible = t < 0.995;
  }

  // Wet roads mirror the sky and the street: the live reflection map on the asphalt in the rain.
  setEnvMap(tex) {
    for (const m of [this.mat.asph, this.mat.paint, this.mat.asphR, this.mat.paintR]) { if (m.envMap !== tex) { m.envMap = tex; m.needsUpdate = true; } }
  }

  // The car into the garage, the door shut: the run begins with the door going up. bay (the car
  // park only): the car into that bay instead (a number), the door up already.
  start(v, bay = null) {
    const L = this.layout, w = this.world, B = L.park && bay !== null, P = B ? L.park.bay(bay) : L.spawn;
    v.entry = this.physics;
    this.physics.on = true;
    if (L.park) {
      this.physics.soft = true; this.physics.doorClosed = false; this.physics.solids = L.solids;
      this.left = this.barred = false;
      this._move(0);
      this.park.begin(true);
    }
    v.reset(P.z, 2, 0);
    v.x = w.centerX(P.z) + P.lat; v.lat = P.lat;
    v.y = this.physics.surface(v.z, v.lat);
    this.phase = B ? 'drive' : 'wait'; this.t = 0; this.setDoor(B ? 1 : 0);
    this.group.visible = true;
  }

  // Draw it all dz metres along the road (whole laps of the loop: the road is the same there).
  _move(dz) {
    if (dz === this.shift) return;
    for (const l of [this.lamps, this.rampLamps]) for (const p of l.pos.value) p.z += dz - this.shift;
    this.shift = dz;
    this.group.position.z = dz;
    if (this.layout) this.layout.shift = dz;          // (the map: minimap.js)
  }

  // The car park, each frame: its lights and gate, and, the car once on the highway, the ramp shut
  // behind it, then the highway's barrier whole; and on later laps all of it at the seam that is nearest.
  _parkFrame(dt, v, out) {
    const L = this.layout, w = this.world;
    this.park.update(dt, v);
    if (this.phase === 'drive') out.hint = onRamp(L, v.z, v.lat) ? 'Merge onto the highway' : null;
    if (this.phase !== 'done') return;
    if (!this.left) { this.left = true; this.physics.shutRamp(); this.park.shut(); }
    if (!this.barred && (v.z > L.taperEnd + 160 || v.z < L.EA - 160)) {
      this.barred = true;
      this.physics.on = false;
      this.setDoor(0);
    }
    if (this.barred) {
      this._move(w.loop * Math.round(v.z / w.loop));
      this.group.visible = Math.abs(v.z - this.shift) < 2600;
      this.park.bar(this.shift === 0);
    }
  }

  // Each frame of a drive. Returns { lock: input held, hint: text or null, merged: just now }.
  update(dt, v) {
    const L = this.layout, out = this._out || (this._out = { lock: false, hint: null, merged: false, inside: false });
    out.merged = false; out.lock = false; out.hint = null; out.doorStart = false; out.doorDone = false;
    if (!L || this.phase === 'off') { out.inside = false; return out; }
    this.t += dt;
    if (this.phase === 'wait') {
      out.lock = true;
      if (this.t > DOOR_WAIT) { this.phase = 'door'; this.t = 0; out.doorStart = true; }
    } else if (this.phase === 'door') {
      out.lock = true;
      const k = Math.min(1, this.t / DOOR_TIME);
      this.setDoor(smooth(k) * 0.97 + 0.03 * k);
      if (k >= 1) { this.phase = 'drive'; this.t = 0; out.doorDone = true; }
    }
    if (this.phase === 'wait' || this.phase === 'door' || this.phase === 'drive') {
      if (this.phase === 'drive') out.hint = 'Merge onto the highway';
      // on the highway: in the slow lane past the nose, or past the end of the taper
      if (this.phase === 'drive' && ((v.z > L.nose + 6 && v.lat > -9.25 + 0.4) || v.z > L.taperEnd)) { this.phase = 'done'; out.merged = true; }
    }
    if (L.park) this._parkFrame(dt, v, out);
    const I = this.inner;
    out.inside = !!I && v.z > I.z0 - 0.5 && v.z < I.z1 + 1.5 && v.lat > I.lat0 - 0.5 && v.lat < I.lat1 + 0.5;
    return out;
  }

  // True once the car has merged (or there is no entry this run).
  get done() { return this.phase === 'done' || this.phase === 'off'; }

  // Where a reset puts the car while it is on the entry: { z, lat } or null.
  resetPose(v) { return this.physics && this.physics.on ? this.physics.resetPose(v.z, v.lat) : null; }

  // Keep a camera inside the garage while the car is in it: pulls a point back inside the
  // walls and under the roof (road space, with a margin). Returns true if it moved it.
  clampCamera(p, v) {
    const I = this.inner;
    if (!I || this.phase === 'off') return false;
    const w = this.world, carIn = v.z > I.z0 && v.z < I.z1 + 2 && v.lat > I.lat0 && v.lat < I.lat1;
    if (!carIn) return !!this.layout.park && this.phase === 'drive' && this._keepOut(p, v);
    const lat = p.x - w.centerX(p.z), rel = p.y - w.height(p.z), m = 0.35;
    let z = p.z, la = lat, y = rel;
    if (z < I.z0 + m) z = I.z0 + m;
    if (la < I.lat0 + m) la = I.lat0 + m; else if (la > I.lat1 - m) la = I.lat1 - m;
    if (y > I.y1 - m) y = I.y1 - m;
    if (z === p.z && la === lat && y === rel) return false;
    p.set(w.centerX(z) + la, w.height(z) + y, z);
    return true;
  }

  // The camera on the car park's side of its walls, hedges, signs and garage: brought in along the
  // line from the car, and up a little as it comes, unless it looks over them. True if it moved p.
  _keepOut(p, v) {
    const w = this.world, L = this.layout, z0 = v.z, l0 = v.lat, y0 = v.y - w.height(v.z) + 1;
    const dz = p.z - z0, dl = p.x - w.centerX(p.z) - l0, dy = p.y - w.height(p.z) - y0, len = Math.hypot(dz, dl);
    if (len < 0.5) return false;
    let k = 1;
    for (const e of L.edges) {
      const den = dz * e.tl - dl * e.tz;
      if (Math.abs(den) < 1e-9) continue;
      const qz = e.z - z0, ql = e.lat - l0, s = (qz * e.tl - ql * e.tz) / den, u = (qz * dl - ql * dz) / den;
      const into = Math.max(0.15, Math.abs(dz * e.nz + dl * e.nl) / len), m = 0.45 / into / len;
      if (s <= 0 || s - m >= k || u < -0.3 || u > e.len + 0.3) continue;
      const top = this._wallTop(z0 + dz * s, l0 + dl * s);
      if (y0 + dy * s > top + 0.3) continue;
      // (over the lot's own low wall it may hang, short of the hedge behind that, or of the signs)
      const over = y0 > L.level + 2 || top > L.level + 6.7 || top < L.level + 2.5 || z0 + dz * s < L.gF + 0.1 && l0 + dl * s > L.park.side + 0.1 ? 0 : 0.35;
      k = Math.min(k, Math.max(0, s - m + over / into / len));
    }
    if (k >= 1) return false;
    k = Math.max(k, 0.3);
    const z = z0 + dz * k;
    p.set(w.centerX(z) + l0 + dl * k, p.y + (1 - k) * 2.2 + w.height(z) - w.height(p.z), z);
    return true;
  }

  // Photo mode while the car is off the highway on the entry (photo.js apply's hold): how far
  // the free camera may stand from the car along a direction, and the lowest it may stand.
  // reach: the ray from the car's pivot (world px, py, pz; unit direction dx, dy, dz) stops a
  // margin short of the first wall of the drivable area it meets (route.js edges: the garage,
  // the lot's fence and kerb, the ramp's barriers and walls, the highway's barrier) unless it
  // passes over that wall and whatever stands behind it (_wallTop); with the car in the garage
  // it also stays inside the garage's walls and under its roof, as the chase camera does
  // (clampCamera).
  photoReach(v, px, py, pz, dx, dy, dz) {
    const L = this.layout, I = this.inner, w = this.world;
    if (!L || this.phase === 'off') return Infinity;
    const z0 = pz, l0 = px - w.centerX(pz), r0 = py - w.height(pz), m = 0.45;
    let t = Infinity;
    for (const e of L.edges) {
      // the ray (z0 + dz s, l0 + dx s) against the edge (e.z + e.tz u, e.lat + e.tl u), 0 <= u <= len
      const den = dz * e.tl - dx * e.tz;
      if (Math.abs(den) < 1e-9) continue;
      const qz = e.z - z0, ql = e.lat - l0;
      const s = (qz * e.tl - ql * e.tz) / den, u = (qz * dx - ql * dz) / den;
      if (s <= 0 || s >= t || u < -m || u > e.len + m) continue;
      if (r0 + dy * s > this._wallTop(z0 + dz * s, l0 + dx * s) + 0.35) continue;      // over it
      const into = Math.abs(dz * e.nz + dx * e.nl);                   // how fast the ray closes on the wall's plane
      t = Math.min(t, Math.max(0.3, s - m / Math.max(into, 0.15)));
    }
    // and within the room the world leaves the entry (entryWorldSpec: nothing of the world's on
    // our right out to `far` from the centreline, from 14 m behind the garage): past it stand
    // the world's own buildings
    const E = this.plan && this.plan.world.entry, far = (E && (E.wide && z0 < E.wide[1] ? E.wide[2] : E.far)) || 70;
    if (dx < -1e-9) t = Math.min(t, Math.max(0.3, (-(far - 1.5) - l0) / dx));
    if (dz < -1e-9) t = Math.min(t, Math.max(0.3, ((L.park ? L.park.back : L.gB) - 13 - z0) / dz));
    // the garage seen from outside (over its back fence, the camera could pass along its walls)
    const G = L.gar, Lv = L.level;
    if (!(v.z < G.z1 + 0.5 && v.lat > G.lat0 && v.lat < G.lat1)) {
      const bz = [G.z0 - 0.4 - m, G.z1 + 0.4 + m], bl = [G.lat0 - 0.4 - m, G.lat1 + 0.4 + m], by = [Lv - 1, Lv + 6.2 + 0.35];
      let tIn = 0, tOut = Infinity;
      for (const [p, d, [lo, hi]] of [[z0, dz, bz], [l0, dx, bl], [r0, dy, by]]) {
        if (Math.abs(d) < 1e-9) { if (p < lo || p > hi) { tIn = Infinity; break; } continue; }
        const ta = (lo - p) / d, tb = (hi - p) / d;
        tIn = Math.max(tIn, Math.min(ta, tb)); tOut = Math.min(tOut, Math.max(ta, tb));
      }
      if (tIn > 0 && tIn <= tOut && tIn < t) t = Math.max(0.3, tIn);
    }
    if (I && v.z > I.z0 && v.z < I.z1 + 2 && v.lat > I.lat0 && v.lat < I.lat1) {
      // the car in the garage: the camera inside its box (slabs in road space)
      const slab = (p, d, lo, hi) => (d > 1e-9 ? (hi - p) / d : d < -1e-9 ? (lo - p) / d : Infinity);
      t = Math.min(t, slab(z0, dz, I.z0 + 0.35, I.z1 - 0.35), slab(l0, dx, I.lat0 + 0.35, I.lat1 - 0.35), slab(r0, dy, I.y0 + 0.3, I.y1 - 0.35));
      t = Math.max(0.3, t);
    }
    return t;
  }
  // How high (over the road) what stands along the drivable area's edge at (z, lat) reaches,
  // with what stands behind it: the garage; the lot's fence; in the cutting the world's wall
  // and cap beside the lot, the piers, and the cutting's wall and parapet outside the ramp; on a
  // viaduct the wall up to the road and the highway's barrier; the ramp's outer barrier
  // (beyond it the embankment falls away to the street).
  _wallTop(z, lat) {
    const L = this.layout, G = L.gar, Lv = L.level, cut = L.cut;
    if (z <= L.gF + 0.05 && lat >= G.lat0 - 0.45 && lat <= G.lat1 + 0.45) return Lv + 6.1;
    if (L.park) {
      // its hedges, and along the front the big screen (lotview.js: 14 m wide, straight out from the garage)
      if (z <= L.lotEnd + 0.05 && lat <= L.lotIn - 0.05) return Lv + (z > L.lotEnd - 0.05 && lat < -29.2 && lat > -43.8 ? 6.6 : 2.7);
      if (lat < -L.W - 0.05 && lat <= L.out(z) + 0.05) return (z <= L.nose ? L.surface(z) : 0) + 1.0;
      return 1.0;
    }
    if (z <= L.lotEnd + 0.05 && lat <= L.lotIn - 0.05) return Lv + 1.9;
    if (cut && (Math.abs(z - L.open) < 0.1 || Math.abs(z - L.taperEnd) < 1)) return Lv + 1.4;
    const s = z <= L.nose ? L.surface(z) : 0;
    if (lat < -L.W - 0.05 && lat <= (z <= L.nose ? L.rampOut : L.out(z)) + 0.05) return cut ? Math.max(Lv + 0.9, s + 1.0) : s + 1.0;
    // the ramp's inner side and the highway's barriers; in the cutting, where the ramp runs
    // down, its inner wall and barrier stand over the highway (elsewhere the cutting's wall)
    if (!cut || lat > 0) return 1.0;
    return z >= L.open && z <= L.nose ? Math.max(s, 0) + 1.0 : Lv + 1.0;
  }

  // The lowest the photo camera may stand at world (x, z): over the entry's surface there.
  photoFloor(x, z) {
    if (!this.physics || this.phase === 'off') return -Infinity;
    const w = this.world, lat = x - w.centerX(z);
    return this.physics.surface(z, lat) + 0.25;
  }

  // No entry this run (races, the oval): the car's physics are the highway's alone.
  off(v) {
    this.phase = 'off';
    if (this.physics) this.physics.on = false;
    if (v && v.entry === this.physics) v.entry = null;
    this.group.visible = false;
  }

  clear() {
    for (const m of this.meshes) { this.group.remove(m); m.geometry.dispose(); }
    this.meshes.length = 0;
    this.doorMesh = null; this.railMesh = null; this.inner = null;
    if (this.park) this.park.clear();
  }

  dispose() {
    this.clear();
    this.scene.remove(this.group);
    if (this.park) this.park.dispose();
    for (const k of ['asph', 'paint', 'asphR', 'paintR', 'inside', 'slab', 'strip']) { if (this.mat[k].map) this.mat[k].map.dispose(); this.mat[k].dispose(); }
  }
}

// The garage, its lot and its ramp's meshes, for an entry layout L (route.js entryLayout, in its
// own z) put in the world w: into host.group and host.meshes, with host.mat's materials and
// host.lamps's lamp uniforms; sets host.inner (the garage's inside box, in world z) and the
// roller door (host.doorMesh, railMesh, doorTop). map: null for the entry itself, or { z } (a
// layout z to the world's z, mirrored: an exit, exits.js), the same layout built back to front.
export function buildLot(host, L, w, map) {
  const zOf = map ? map.z : null, mz = !!map;
  const at = zOf ? (z, lat, rel) => { const Z = zOf(z); return [w.centerX(Z) + lat, w.height(Z) + rel, Z]; } : (z, lat, rel) => [w.centerX(z) + lat, w.height(z) + rel, z];
  const park = L.park || null;         // the car park of the shared highway (route.js carParkLayout, lotview.js)
  const conc = new Geo(mz), asph = new Geo(mz), paint = new Geo(mz), inside = new Geo(mz), slab = new Geo(mz), strip = new Geo(mz), glow = new Geo(mz);
  const asphR = park ? new Geo(mz) : asph, paintR = park ? new Geo(mz) : paint;      // the ramp's and the merge's
  const lampHeads = [];
  const Lv = L.level, cut = L.cut;
  const base = zOf ? zOf(L.EB) : L.EA;

  // ---- lamps first: their light goes into the concrete's glow channel and the asphalt's pools
  const lampAt = (z, lat, toward, H = 9.5, rel = L.surface(z)) => lampHeads.push({ z, lat, hx: lat + toward, rel, H });
  if (park) for (const h of parkLamps(L)) lampHeads.push({ ...h, rel: Lv, lot: true });
  else {
  lampAt(L.gF + 14, L.lotOut + 0.6, 3.0);
  lampAt(L.lotEnd - 8, L.lotOut + 0.6, 3.0);
  // (an exit's car crosses the lot on that line, from the ramp to the door: its lamp stands by the garage's corner)
  if (mz) lampAt(L.gF + 1.2, L.gar.lat1 + 0.9, 3.0, 8);
  else lampAt(L.gF + 24, (Math.min(L.lotIn, -16.5) + L.gar.lat1) / 2 - 2, 0.01, 8);
  }
  // along the ramp and the merge, on the outer barrier's top (as the world's on a viaduct)
  for (let z = Math.ceil(L.lotEnd / 40) * 40; z <= L.taperEnd - 20; z += 40) {
    const face = park ? L.out(z) : z <= L.nose ? L.rampOut : L.out(z);
    lampAt(z, face - 0.36, 2.9, 8.6, (z <= L.nose ? L.surface(z) : 0) + 1.0);
  }
  const headAt = [], reach = park ? 30 : 17;          // where each is (worked out once); how far its light goes (the car park's are few, and its wall is high)
  const lampGlow = (q) => {
    let g = 0;
    for (let i = headAt.length; i < lampHeads.length; i++) { const h = lampHeads[i]; headAt.push(at(h.hz === undefined ? h.z : h.hz, h.hx, h.rel + h.H)); }
    for (const hp of headAt) {
      if (Math.abs(hp[2] - q[2]) > reach || Math.abs(hp[0] - q[0]) > reach) continue;
      const dx = hp[0] - q[0], dy = hp[1] - q[1], dz = hp[2] - q[2], d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      g += 0.7 * smooth(1 - d / reach);              // as the world's lamp light on its walls (GLR: 15 m along the road)
    }
    return Math.min(0.9, g);
  };
  const cc = (rgb, kind, q, k = 1) => [rgb[0] * k, rgb[1] * k, rgb[2] * k, kind + (q ? lampGlow(q) : 0)];

  // ---- ribbons along z between two lateral curves (surfaces, walls)
  const ribbon = (g, za, zb, step, latA, latB, relA, relB, colf, hint, uvf) => {
    const n = Math.max(1, Math.ceil((zb - za) / step));
    for (let i = 0; i < n; i++) {
      const z0 = za + (zb - za) * i / n, z1 = za + (zb - za) * (i + 1) / n;
      const a = at(z0, latA(z0), relA(z0)), b = at(z0, latB(z0), relB(z0)), c = at(z1, latB(z1), relB(z1)), d = at(z1, latA(z1), relA(z1));
      const uv = uvf ? [uvf(z0, 0), uvf(z0, 1), uvf(z1, 1), uvf(z1, 0)] : null;
      g.quad(a, b, c, d, colf ? [colf(a, 0), colf(b, 1), colf(c, 1), colf(d, 0)] : [1, 1, 1, 1], typeof hint === 'function' ? hint(z0) : hint, uv);
    }
  };
  const K = (v) => () => v;
  const surf = (z) => L.surface(z);

  // ---- asphalt: the lot (with the ramp's lane beside it), the ramp, the merge
  const ASPH = (q) => [0.096, 0.094, 0.091, 1];          // the highway's own asphalt (world.js hsRoadSurface)
  if (park) {
    ribbon(asph, L.gF, L.lotEnd, 10, K(-L.EDGE - 0.01), K(park.side), K(Lv + 0.03), K(Lv + 0.03), ASPH, [0, 1, 0]);
    ribbon(asph, park.back, L.lotEnd, 10, K(park.side), K(park.right), K(Lv + 0.03), K(Lv + 0.03), ASPH, [0, 1, 0]);
  } else if (cut) {
    ribbon(asph, L.gF, L.open, 6, K(L.lotIn + 0.03), K(L.lotOut - 0.45), K(Lv + 0.03), K(Lv + 0.03), ASPH, [0, 1, 0]);
    ribbon(asph, L.open, L.lotEnd, 6, K(-L.EDGE - 0.01), K(L.lotOut - 0.45), K(Lv + 0.03), K(Lv + 0.03), ASPH, [0, 1, 0]);
  } else ribbon(asph, L.gF, L.lotEnd, 6, K(-L.EDGE - 0.01), K(L.lotOut - 0.45), K(Lv + 0.03), K(Lv + 0.03), ASPH, [0, 1, 0]);
  // the garage's apron under the door is the lot's; its floor inside is the interior's
  const rampIn = cut ? -L.EDGE - 0.01 : L.rampIn;
  ribbon(asphR, L.lotEnd, L.nose, 3, K(rampIn), park ? (z) => L.out(z) - 0.62 : K(L.rampOut - 0.62), surf, surf, ASPH, [0, 1, 0]);
  ribbon(asphR, L.nose, L.taperEnd, 3, K(-9.08), (z) => L.out(z) - 0.62, K(0.025), K(0.025), ASPH, [0, 1, 0]);
  // city and port: a verge for the lamp posts along the fascia, a step up from the ramp
  if (!cut) {
    ribbon(conc, L.lotEnd, L.nose, 3, K(-L.EDGE - 0.005), K(L.rampIn), (z) => surf(z) + 0.15, (z) => surf(z) + 0.15, (q) => cc(C_WALL_HI, K_CAST, q), [0, 1, 0]);
    ribbon(conc, L.lotEnd, L.nose, 3, K(L.rampIn), K(L.rampIn), surf, (z) => surf(z) + 0.15, (q) => cc(C_WALL_LO, K_CAST, q), [-1, 0, 0]);
  }

  // ---- barriers (the world's precast profile and shading, kind 6): face at lat f(z) on a
  // surface rel(z), its back toward s (-1: further right)
  const PROF = [[0, 0], [0.2, 0.3], [0.26, 1.0], [0.46, 1.0], [0.6, 0]], FACE = [0, 0, 1, 2], TINT = [[C_BAR_LO, C_BAR_HI], [C_BAR_HI, C_BAR_HI], [C_BAR_TOP, C_BAR_TOP], [C_BAR_HI, C_BAR_LO]];
  const barrier = (za, zb, f, rel, s, step = 3, g = conc) => {
    for (let k = 0; k < 4; k++) {
      const pa = PROF[k], pb = PROF[k + 1], face = FACE[k];
      const hint = (z) => (face === 1 ? [0, 1, 0] : face === 0 ? [-s, 0.3, 0] : [s, 0.2, 0]);
      ribbon(g, za, zb, step, (z) => f(z) + s * pa[0], (z) => f(z) + s * pb[0], (z) => rel(z) + pa[1], (z) => rel(z) + pb[1],
        (q, side) => cc(TINT[k][side], K_BAR, q), hint, (z, side) => [(side ? pb[1] : pa[1]) + 2 * face, z / 6]);
    }
    // end caps
    for (const z of [za, zb]) {
      const pts = PROF.map((p) => at(z, f(z) + s * p[0], rel(z) + p[1]));
      g.quad(pts[0], pts[1], pts[2], pts[4], cc(C_BAR_HI, K_CONC, pts[0]), [0, 0, z === za ? -1 : 1]);
      g.quad(pts[2], pts[3], pts[4], pts[4], cc(C_BAR_HI, K_CONC, pts[0]), [0, 0, z === za ? -1 : 1]);
    }
  };
  // retaining wall at lat f(z) from lo(z) to hi(z), facing d (+1 toward +lat), kind 7
  const wall = (za, zb, f, lo, hi, d, step = 3, cap = 0.4) => {
    ribbon(conc, za, zb, step, f, f, lo, hi, (q, side) => cc(side ? C_WALL_HI : C_WALL_LO, K_WALL, q), [d, 0, 0], (z, side) => [side ? hi(z) : lo(z), hi(z)]);
    if (cap > 0) ribbon(conc, za, zb, step, f, (z) => f(z) - d * cap, hi, hi, (q) => cc(C_CAP, K_CAST, q), [0, 1, 0]);
  };
  // a block in road space (axis-aligned: the entry is on the straight)
  const block = (g, z0, z1, la, lb, y0, y1, col, faces = 63) => {
    const P = (z, lat, y) => at(z, lat, y);
    const c = (q) => (typeof col === 'function' ? col(q) : col);
    if (faces & 1) { const a = P(z0, la, y1), b = P(z0, lb, y1), cq = P(z1, lb, y1), d = P(z1, la, y1); g.quad(a, b, cq, d, c(a), [0, 1, 0]); }
    if (faces & 2) { const a = P(z0, la, y0), b = P(z0, lb, y0), cq = P(z0, lb, y1), d = P(z0, la, y1); g.quad(a, b, cq, d, c(a), [0, 0, -1]); }
    if (faces & 4) { const a = P(z1, la, y0), b = P(z1, lb, y0), cq = P(z1, lb, y1), d = P(z1, la, y1); g.quad(a, b, cq, d, c(a), [0, 0, 1]); }
    if (faces & 8) { const a = P(z0, la, y0), b = P(z1, la, y0), cq = P(z1, la, y1), d = P(z0, la, y1); g.quad(a, b, cq, d, c(a), [Math.sign(la - lb) || 1, 0, 0]); }
    if (faces & 16) { const a = P(z0, lb, y0), b = P(z1, lb, y0), cq = P(z1, lb, y1), d = P(z0, lb, y1); g.quad(a, b, cq, d, c(a), [Math.sign(lb - la) || 1, 0, 0]); }
    if (faces & 32) { const a = P(z0, la, y0), b = P(z1, la, y0), cq = P(z1, lb, y0), d = P(z0, lb, y0); g.quad(a, b, cq, d, c(a), [0, -1, 0]); }
  };

  // ---- the ramp's sides
  const outF = (z) => (z <= L.nose && !park ? L.rampOut : L.out(z));
  // city and port: the viaduct is drawn as a fascia over a dark curtain (the shade under the
  // deck, seen from the street across the road); beside the lot and the ramp it is a wall
  if (!cut) wall(park ? L.EA - 110 : L.EA, L.nose, K(-L.EDGE - 0.006), K(Lv - 0.3), K(0), -1, 6, 0);
  barrier(L.lotEnd, L.taperEnd, outF, (z) => (z <= L.nose ? surf(z) : 0.025), -1);
  if (!cut) {
    // an embankment under the ramp and the acceleration lane: its outer wall from the ground
    // (the lot's level) up under the barrier
    wall(L.lotEnd, L.taperEnd, (z) => outF(z) - 0.6, K(Lv - 0.3), (z) => (z <= L.nose ? surf(z) : 0) - 0.02, -1, 3, 0);
  } else {
    // the cutting: the ramp on a shelf behind a wall along our barrier, a barrier on its edge
    // while it stands over the road; the cutting's own wall on its far side, up to the top
    const top = (z) => Math.max(surf(z), 0.0);
    wall(L.open, L.nose, K(-L.EDGE - 0.005), K(-0.3), top, 1, 3, 0);
    barrier(L.open, L.nose - 6, K(L.rampIn), top, 1);
    // the cutting's wall behind the ramp's outer barrier, a parapet on its top, and the
    // ground behind it (the world's own open ground, shaded as it is) where the merge's
    // barrier swings in
    const wf = (z) => outF(z) - 0.6, lo = (z) => (z <= L.nose ? surf(z) : 0) + 0.9;
    wall(L.lotEnd, L.taperEnd, wf, lo, K(Lv + 0.9), 1, 3, 0.45);
    ribbon(conc, L.lotEnd, L.taperEnd, 3, (z) => wf(z) - 0.45, (z) => wf(z) - 0.45, K(Lv - 0.05), K(Lv + 0.9), (q) => cc(C_WALL_HI, K_CAST, q), [-1, 0, 0]);
    // (the world's ground there starts at gIn, inside the parapet: entryWorldSpec's ground)
    const gnd = lin(0x5b5a58), gIn = L.rampOut - 0.85, gA = (z) => Math.max(wf(z) - 0.45, gIn);
    ribbon(conc, L.nose - 6, L.taperEnd, 6, gA, K(gIn), K(Lv + 0.01), K(Lv + 0.01), () => [gnd[0], gnd[1], gnd[2], 8], [0, 1, 0], (z, side) => [-(side ? gIn : gA(z)) / 6, 0]);
    // where the world's wall carries on, a pier hides the joint (at both ends)
    block(conc, L.open - 1.6, L.open, -L.EDGE + 0.05, L.lotIn, -0.3, Lv + 1.4, (q) => cc(C_CAP, K_CAST, q));     // (flush with the lot's edge)
    block(conc, L.taperEnd - 0.8, L.taperEnd + 0.8, -L.EDGE + 0.05, -17.0, -0.3, Lv + 1.4, (q) => cc(C_CAP, K_CAST, q));
    // and the world's barrier ends at the nose with a cap
    block(conc, L.nose - 0.35, L.nose, -L.EDGE, -L.W, 0, 1.0, (q) => cc(C_BAR_HI, K_CONC, q), 1 | 4 | 8 | 16);
  }
  if (!cut) block(conc, L.nose - 0.35, L.nose, -L.EDGE, -L.W, 0, 1.0, (q) => cc(C_BAR_HI, K_CONC, q), 1 | 4 | 8 | 16);

  // ---- the lot's edges: a kerb and a fence round its far side and its front
  const kerb = (z0, z1, la, lb) => block(conc, z0, z1, la, lb, Lv, Lv + 0.16, (q) => cc(C_WALL_HI, K_CAST, q), 1 | 2 | 4 | 8 | 16);
  if (!park) {
  kerb(L.gF, L.lotEnd, L.lotOut - 0.45, L.lotOut);
  kerb(L.lotEnd, L.lotEnd + 0.45, L.lotOut - 0.45, L.rampOut - 0.62);
  kerb(L.gF - 0.45, L.gF, L.lotOut - 0.45, L.gar.lat0);
  kerb(L.gF - 0.45, L.gF, L.gar.lat1, Math.min(L.lotIn, -16.2));
  }
  const fence = (pts, h = 1.9) => {
    for (let i = 0; i < pts.length - 1; i++) {
      const [za, la] = pts[i], [zb, lb] = pts[i + 1], len = Math.hypot(zb - za, lb - la), n = Math.max(1, Math.round(len / 3));
      for (let k = 0; k <= n; k++) {
        const z = za + (zb - za) * k / n, lat = la + (lb - la) * k / n;
        block(conc, z - 0.04, z + 0.04, lat - 0.04, lat + 0.04, Lv + 0.16, Lv + h, (q) => cc(C_METAL, K_STEEL + 0.35, q));
      }
      for (const y of [h - 0.05, 0.9, 0.3]) {
        const a = at(za, la, Lv + y), b = at(zb, lb, Lv + y), c = at(zb, lb, Lv + y + 0.05), d = at(za, la, Lv + y + 0.05);
        conc.quad(a, b, c, d, cc(C_METAL, K_STEEL + 0.35, a), [lb - la, 0, -(zb - za)]);
        conc.quad(a, b, c, d, cc(C_METAL, K_STEEL + 0.35, a), [-(lb - la), 0, zb - za]);
      }
    }
  };
  if (!park) fence([[L.gF - 0.2, L.gar.lat0 - 0.2], [L.gF - 0.2, L.lotOut - 0.25], [L.lotEnd + 0.25, L.lotOut - 0.25], [L.lotEnd + 0.25, L.rampOut - 0.9]]);
  if (!park) fence([[L.gF - 0.2, L.gar.lat1 + 0.2], [L.gF - 0.2, Math.min(L.lotIn, -16.2) + 0.2]]);

  // ---- the garage: a portal-frame workshop in profiled steel on a plinth, a roller door
  const G = L.gar, gy0 = Lv, gyE = Lv + 5.6, gyR = Lv + 6.1;
  const clad = () => [0.34, 0.37, 0.4, CLAD];           // (no lamp light in the glow: it marks the cladding)
  const plinth = (q) => cc(C_WALL_HI, K_CONC + 0.2, q);
  // walls: back, sides, front either side of the door and over it
  // (outer faces only: the inside is the interior's, and a face on both would fight)
  block(conc, G.z0, G.z0 + 0.4, G.lat0, G.lat1, gy0 + 0.6, gyE, clad, 2);
  block(conc, G.z0, G.z1, G.lat0, G.lat0 + 0.4, gy0 + 0.6, gyE, clad, 8);
  block(conc, G.z0, G.z1, G.lat1 - 0.4, G.lat1, gy0 + 0.6, gyE, clad, 16);
  block(conc, G.z1 - G.front, G.z1, G.lat0, G.door0, gy0 + 0.6, gyE, clad, 4 | 16);
  block(conc, G.z1 - G.front, G.z1, G.door1, G.lat1, gy0 + 0.6, gyE, clad, 4 | 8);
  block(conc, G.z1 - G.front, G.z1, G.door0, G.door1, gy0 + DOOR_H, gyE, clad, 4 | 32);
  // plinth round the foot (not across the door)
  block(conc, G.z0 - 0.05, G.z1 + 0.05, G.lat0 - 0.05, G.lat0 + 0.4, gy0, gy0 + 0.6, plinth, 1 | 2 | 4 | 8);
  block(conc, G.z0 - 0.05, G.z1 + 0.05, G.lat1 - 0.4, G.lat1 + 0.05, gy0, gy0 + 0.6, plinth, 1 | 2 | 4 | 16);
  block(conc, G.z0 - 0.05, G.z0 + 0.4, G.lat0, G.lat1, gy0, gy0 + 0.6, plinth, 1 | 2);
  block(conc, G.z1 - G.front, G.z1 + 0.05, G.lat0, G.door0, gy0, gy0 + 0.6, plinth, 1 | 4 | 8 | 16);
  block(conc, G.z1 - G.front, G.z1 + 0.05, G.door1, G.lat1, gy0, gy0 + 0.6, plinth, 1 | 4 | 8 | 16);
  // roof: a low ridge along the building, eaves overhanging, a fascia
  {
    const mid = (G.lat0 + G.lat1) / 2, rc = () => [0.3, 0.32, 0.34, CLAD];
    for (const [la, lb] of [[G.lat0 - 0.35, mid], [G.lat1 + 0.35, mid]]) {
      const a = at(G.z0 - 0.35, la, gyE), b = at(G.z1 + 0.35, la, gyE), c = at(G.z1 + 0.35, lb, gyR), d = at(G.z0 - 0.35, lb, gyR);
      conc.quad(a, b, c, d, rc(a), [0, 1, 0]);
      conc.quad(a, b, c, d, cc([0.25, 0.26, 0.27], K_PAINT + 0.1, a), [0, -1, 0]);
    }
    for (const z of [G.z0 - 0.35, G.z1 + 0.35]) {
      const a = at(z, G.lat0 - 0.35, gyE), b = at(z, G.lat1 + 0.35, gyE), c = at(z, mid, gyR);
      conc.quad(a, b, c, c, [0.32, 0.34, 0.36, CLAD], [0, 0, z < G.z1 ? -1 : 1]);
    }
    block(conc, G.z1 + 0.05, G.z1 + 0.35, G.lat0 - 0.35, G.lat1 + 0.35, gyE - 0.45, gyE, (q) => cc([0.75, 0.42, 0.06], K_PAINT + 0.1, q), 1 | 4 | 32);
  }
  // door frame (dark steel) and a guide each side
  block(conc, G.z1, G.z1 + 0.06, G.door0 - 0.18, G.door0, gy0, gy0 + DOOR_H + 0.18, (q) => cc([0.12, 0.12, 0.13], K_PAINT + 0.1, q));
  block(conc, G.z1, G.z1 + 0.06, G.door1, G.door1 + 0.18, gy0, gy0 + DOOR_H + 0.18, (q) => cc([0.12, 0.12, 0.13], K_PAINT + 0.1, q));
  block(conc, G.z1, G.z1 + 0.06, G.door0, G.door1, gy0 + DOOR_H, gy0 + DOOR_H + 0.18, (q) => cc([0.12, 0.12, 0.13], K_PAINT + 0.1, q));
  // a lamp over the door
  block(conc, G.z1 + 0.05, G.z1 + 0.45, (G.door0 + G.door1) / 2 - 0.3, (G.door0 + G.door1) / 2 + 0.3, gy0 + DOOR_H + 0.45, gy0 + DOOR_H + 0.6, (q) => cc([0.15, 0.15, 0.16], K_PAINT + 0.1, q));
  lampHeads.push({ z: G.z1 + 0.3, lat: (G.door0 + G.door1) / 2, hx: (G.door0 + G.door1) / 2, rel: Lv, H: DOOR_H + 0.42, small: true, lot: true });

  // inside: floor, walls, ceiling, lit by three rows of strip lights (baked). The entry's own
  // garage is the garage screen's room instead (host.room: workshop.js, put in place by Entry.build).
  {
    const iz0 = G.z0 + 0.4, iz1 = G.z1 - G.front, il0 = G.lat0 + 0.4, il1 = G.lat1 - 0.4, top = gy0 + 5.3;
    if (!(host.room && !map)) {
    const rows = [il0 + 2.6, (il0 + il1) / 2, il1 - 2.6];
    const light = (q) => {
      // the strips: three lines of light along z under the ceiling; the door lets a little daylight in
      let e = 0.16;
      for (const r of rows) {
        for (let z = iz0 + 1.5; z < iz1 - 1; z += 2.5) {
          const p = at(z, r, top - 0.1), dx = p[0] - q[0], dy = p[1] - q[1], dz = p[2] - q[2], d2 = dx * dx + dy * dy + dz * dz + 0.6;
          e += 1.15 / d2 * Math.max(0.15, dy / Math.sqrt(d2) * 0.8 + 0.4);
        }
      }
      const k = Math.min(1.25, e);
      return [k * 0.98, k * 0.97, k * 0.93, 1];
    };
    // a patch of floor, ceiling or wall in a grid (so the baked light varies over it); uv in
    // metres / 3 along the surface: (lat, z) flat, (z or lat along the wall, height) upright
    const grid = (g, z0, z1, la, lb, ya, yb, nz, nl, hint, tint) => {
      const flat = ya === yb, wallZ = la === lb;
      const uv = (z, lat, y) => (flat ? [lat / 3, z / 3] : wallZ ? [z / 3, (y - gy0) / 3] : [lat / 3, (y - gy0) / 3]);
      for (let i = 0; i < nz; i++) for (let j = 0; j < nl; j++) {
        const za = z0 + (z1 - z0) * i / nz, zb = z0 + (z1 - z0) * (i + 1) / nz;
        const l0 = la + (lb - la) * j / nl, l1 = la + (lb - la) * (j + 1) / nl;
        const y0 = ya + (yb - ya) * j / nl, y1 = ya + (yb - ya) * (j + 1) / nl;
        const a = at(za, l0, y0), b = at(za, l1, y1), c = at(zb, l1, y1), d = at(zb, l0, y0);
        const col = (q) => { const c4 = light(q); return [c4[0] * tint[0], c4[1] * tint[1], c4[2] * tint[2], 1]; };
        g.quad(a, b, c, d, [col(a), col(b), col(c), col(d)], hint, [uv(za, l0, y0), uv(za, l1, y1), uv(zb, l1, y1), uv(zb, l0, y0)]);
      }
    };
    grid(slab, iz0, iz1 + G.front, il0, il1, gy0 + 0.03, gy0 + 0.03, 8, 6, [0, 1, 0], [0.72, 0.71, 0.68]);           // floor
    grid(slab, iz0, iz1, il0, il1, top, top, 8, 6, [0, -1, 0], [0.62, 0.63, 0.65]);                                   // ceiling
    grid(inside, iz0, iz1, il0, il0, gy0, top, 8, 4, [1, 0, 0], [0.82, 0.84, 0.84]);                                 // the side walls
    grid(inside, iz0, iz1, il1, il1, gy0, top, 8, 4, [-1, 0, 0], [0.82, 0.84, 0.84]);
    // back wall, and the inside of the front wall either side of the door and over it (in z-thin grids)
    const wallAt = (z, la, lb, ya, yb, hint) => {
      for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) {
        const l0 = la + (lb - la) * i / 4, l1 = la + (lb - la) * (i + 1) / 4, y0 = ya + (yb - ya) * j / 4, y1 = ya + (yb - ya) * (j + 1) / 4;
        const a = at(z, l0, y0), b = at(z, l1, y0), c = at(z, l1, y1), d = at(z, l0, y1);
        inside.quad(a, b, c, d, [light(a), light(b), light(c), light(d)].map((c4) => [c4[0] * 0.8, c4[1] * 0.82, c4[2] * 0.83, 1]), hint,
          [[l0 / 3, (y0 - gy0) / 3], [l1 / 3, (y0 - gy0) / 3], [l1 / 3, (y1 - gy0) / 3], [l0 / 3, (y1 - gy0) / 3]]);
      }
    };
    wallAt(iz0, il0, il1, gy0, top, [0, 0, 1]);
    wallAt(iz1, il0, G.door0, gy0, top, [0, 0, -1]); wallAt(iz1, G.door1, il1, gy0, top, [0, 0, -1]); wallAt(iz1, G.door0, G.door1, gy0 + DOOR_H, top, [0, 0, -1]);
    // a dado of darker paint round the walls, a yellow line round the bay on the floor
    for (const [la, lb] of [[il0 + 0.01, il0 + 0.01], [il1 - 0.01, il1 - 0.01]]) {
      const a = at(iz0, la, gy0), b = at(iz1, lb, gy0), c = at(iz1, lb, gy0 + 1.1), d = at(iz0, la, gy0 + 1.1);
      inside.quad(a, b, c, d, [light(a), light(b), light(c), light(d)].map((c4) => [c4[0] * 0.3, c4[1] * 0.34, c4[2] * 0.38, 1]), [la < -32 ? 1 : -1, 0, 0],
        [[iz0 / 3, 0], [iz1 / 3, 0], [iz1 / 3, 1.1 / 3], [iz0 / 3, 1.1 / 3]]);
    }
    const ylw = (z0, z1, la, lb) => { const a = at(z0, la, gy0 + 0.04), b = at(z0, lb, gy0 + 0.04), c = at(z1, lb, gy0 + 0.04), d = at(z1, la, gy0 + 0.04); slab.quad(a, b, c, d, [0.8, 0.6, 0.08, 1], [0, 1, 0], [[0.5, 0.5], [0.5, 0.5], [0.5, 0.5], [0.5, 0.5]]); };
    const bx0 = L.spawn.lat - 1.6, bx1 = L.spawn.lat + 1.6, bz0 = iz0 + 3.2, bz1 = iz1 - 0.6;
    ylw(bz0, bz1, bx0, bx0 + 0.1); ylw(bz0, bz1, bx1 - 0.1, bx1); ylw(bz0, bz0 + 0.1, bx0, bx1);
    // a workbench and a tool chest along the back, a tyre rack on the side wall
    block(inside, iz0, iz0 + 0.8, il0 + 1.2, il0 + 4.2, gy0, gy0 + 0.9, [0.3, 0.32, 0.36, 1], 1 | 4 | 8 | 16);
    block(inside, iz0, iz0 + 0.6, il1 - 2.4, il1 - 1.2, gy0, gy0 + 1.2, [0.62, 0.08, 0.06, 1], 1 | 4 | 8 | 16);
    for (let k = 0; k < 4; k++) block(inside, iz0 + 4 + k * 0.75, iz0 + 4.65 + k * 0.75, il0, il0 + 0.25, gy0 + 0.4, gy0 + 1.05, [0.05, 0.05, 0.055, 1], 1 | 2 | 4 | 16);
    // the strip lights
    for (const r of rows) block(strip, iz0 + 1, iz1 - 0.8, r - 0.07, r + 0.07, top - 0.08, top - 0.02, [1, 1, 1, 1], 32 | 2 | 4 | 8 | 16);
    }
    host.inner = zOf ? { z0: zOf(iz1), z1: zOf(iz0), lat0: il0, lat1: il1, y0: gy0, y1: top } : { z0: iz0, z1: iz1, lat0: il0, lat1: il1, y0: gy0, y1: top };
  }

  // ---- lamp posts: galvanised, an arm over the lot or the ramp, glows (night only)
  for (const h of lampHeads) {
    const hz = h.hz === undefined ? h.z : h.hz;          // (the car park's arms reach along the road)
    const lens = at(hz, h.hx, h.rel + h.H - 0.12);
    if (!h.small) {
      const p0 = h.lat, y0 = h.rel;
      if (h.post !== false) {
      block(conc, h.z - 0.28, h.z + 0.28, p0 - 0.28, p0 + 0.28, y0 - 0.05, y0 + 0.4, (q) => cc(C_BAR_HI, K_CONC + 0.3, q));
      block(conc, h.z - 0.09, h.z + 0.09, p0 - 0.09, p0 + 0.09, y0 + 0.4, y0 + h.H, (q) => cc(C_METAL, K_STEEL + 0.35, q), 2 | 4 | 8 | 16);
      }
      if (h.hz !== undefined) block(conc, Math.min(h.z, hz) - 0.05, Math.max(h.z, hz) + 0.05, p0 - 0.06, p0 + 0.06, y0 + h.H - 0.1, y0 + h.H, (q) => cc(C_METAL, K_STEEL + 0.35, q), 1 | 8 | 16 | 32);
      const la = Math.min(p0, h.hx) - 0.05, lb = Math.max(p0, h.hx) + 0.05;
      if (h.hz === undefined) block(conc, h.z - 0.06, h.z + 0.06, la, lb, y0 + h.H - 0.1, y0 + h.H, (q) => cc(C_METAL, K_STEEL + 0.35, q), 1 | 2 | 4 | 32);
      block(conc, hz - 0.17, hz + 0.17, h.hx - 0.5, h.hx + 0.5, y0 + h.H - 0.16, y0 + h.H + 0.04, (q) => cc([0.16, 0.17, 0.18], K_PAINT + 0.1, q));
    }
    const a = at(hz - 0.13, h.hx - 0.4, h.rel + h.H - 0.165), b = at(hz - 0.13, h.hx + 0.4, h.rel + h.H - 0.165), c = at(hz + 0.13, h.hx + 0.4, h.rel + h.H - 0.165), d = at(hz + 0.13, h.hx - 0.4, h.rel + h.H - 0.165);
    conc.quad(a, b, c, d, [0.9, 0.9, 0.86, K_LENS + 1], [0, -1, 0]);
    glow.sprite(lens, h.small ? 2.2 : 4.2, [1.5, 1.05, 0.6], h.small ? 0.003 : 0.0042);
  }
  const pools = (set, heads, most) => {
    const LP = set.pos.value;
    set.n.value = Math.min(most, heads.length);
    for (let i = 0; i < set.n.value; i++) { const h = heads[i], p = at(h.hz === undefined ? h.z : h.hz, h.hx, h.rel + h.H - 0.45); LP[i].set(p[0], p[1], p[2], h.small ? 0.35 : h.w || 1); }
  };
  if (park) {
    // the lot's, with the ramp's first; and the ramp's
    pools(host.lamps, lampHeads.filter((h) => h.lot || h.z < L.lotEnd + 40), 20);
    pools(host.rampLamps, lampHeads.filter((h) => !h.lot), 20);
  } else pools(host.lamps, lampHeads, 16);

  // ---- markings (white; yellow in the gore's hatching and the garage's bay)
  {
    const W1 = [0.62, 0.62, 0.6, 1], Y1 = [0.58, 0.42, 0.07, 1];
    let pg = paint;
    const ln = (za, zb, la, lb, rel, col, wdt = 0.15) => {         // a line from (za, la) to (zb, lb)
      const dz = zb - za, dl = lb - la, l = Math.hypot(dz, dl) || 1, oz = -dl / l * wdt / 2, ol = dz / l * wdt / 2;
      const r0 = rel(za) + 0.012, r1 = rel(zb) + 0.012;
      pg.quad(at(za + oz, la + ol, r0), at(za - oz, la - ol, r0), at(zb - oz, lb - ol, r1), at(zb + oz, lb + ol, r1), col, [0, 1, 0]);
    };
    const R = (z) => (z <= L.lotEnd ? Lv + 0.03 : z <= L.nose ? surf(z) : 0.025);
    // A line along z from za to zb, at lat(z), in pieces of at most 3 m on the stations of the
    // asphalt's own ribbon (the ramp's: from lotEnd in equal steps to the nose), so it lies on
    // the surface it is painted on, whatever that does between its ends. (Until 2026-11-19 the
    // ramp's lane lines were one piece each from the lot to the nose: a straight chord under
    // the ramp's S-curve, up to 1.8 m in the air over its foot and as deep under its top.)
    const run = (za, zb, lat, col, wdt) => {
      const nR = Math.max(1, Math.ceil((L.nose - L.lotEnd) / 3)), st = [za];
      for (let i = 0; i <= nR; i++) { const z = L.lotEnd + (L.nose - L.lotEnd) * i / nR; if (z > za + 1e-6 && z < zb - 1e-6) st.push(z); }
      for (let z = Math.ceil((Math.max(za, L.nose) - L.nose) / 3) * 3 + L.nose; z < zb - 1e-6; z += 3) if (z > za + 1e-6 && z > L.nose + 1e-6) st.push(z);
      st.push(zb);
      // each piece at the height of the surface it lies on (the lot stands 3 cm over the ramp's
      // foot, and the merge lane 2.5 cm over the ramp's end at the nose)
      for (let i = 0; i < st.length - 1; i++) { const a = st[i]; ln(a, st[i + 1], lat(a), lat(st[i + 1]), (z) => R(z === a ? z + 1e-4 : z - 1e-4), col, wdt); }
    };
    // the lot's bays (the far row's lines from the kerb's face: they ran on 0.45 m under it)
    for (const b of park ? [] : lotBays(L)) {
      if (b.side === 'far') {
        ln(b.z - 1.35, b.z - 1.35, L.lotOut, L.lotOut + 5.0, R, W1, 0.12);
        ln(b.z + 1.35, b.z + 1.35, L.lotOut, L.lotOut + 5.0, R, W1, 0.12);
      } else {
        ln(L.gF + 0.1, L.gF + 5.4, b.lat - 1.35, b.lat - 1.35, R, W1, 0.12);
        ln(L.gF + 0.1, L.gF + 5.4, b.lat + 1.35, b.lat + 1.35, R, W1, 0.12);
      }
    }
    // arrows on the lot's aisle toward the ramp, and the ramp's lane lines
    const arrow = (z, lat, ang) => {
      const c = Math.cos(ang), s = Math.sin(ang), P2 = (u, v) => at(z + u * c - v * s, lat + u * s + v * c, Lv + 0.042);
      paint.quad(P2(-2.2, -0.12), P2(0.6, -0.12), P2(0.6, 0.12), P2(-2.2, 0.12), W1, [0, 1, 0]);
      paint.quad(P2(0.6, -0.6), P2(1.8, 0), P2(1.8, 0), P2(0.6, 0.6), W1, [0, 1, 0]);
    };
    if (park) parkPaint(L, { paint, at, ln, R, Lv });
    else { arrow(L.gF + 16, -32, 0); arrow(L.lotEnd - 12, -24, 0.45); }
    pg = paintR;
    const laneIn = L.rampIn - 0.3, laneOut = L.rampOut + 0.3;
    run(park ? L.lotEnd + 0.4 : L.lotEnd - 14, L.nose, () => laneIn, W1);
    run(park ? L.lotEnd + 0.4 : L.lotEnd - 2, L.nose, park ? (z) => L.out(z) + 0.3 : () => laneOut, W1);
    if (!park) ln(L.lotEnd - 14, L.lotEnd - 14, laneIn, laneOut, R, W1, 0.35);                       // give way, where the lot meets the ramp's lane
    // the merge: the ramp's left line swings in to the slow lane's edge (a hatched gore between),
    // runs on solid, then broken to the end of the acceleration lane; the outer line follows the
    // barrier, a lane's width out, then closes over the taper onto the highway's own edge line
    // (lat -9.25, world.js) at the taper's end, where the merge ends and that line carries on.
    // (Until 2026-11-19 it stopped 3 m short, 0.7 m out from the edge line.)
    const inner = (z) => laneIn + (-9.25 - laneIn) * smooth((z - L.nose) / (L.shiftEnd - L.nose));
    run(L.nose, L.shiftEnd, inner, W1);
    run(L.nose, L.shiftEnd + 30, () => -9.25, W1, 0.22);                                         // the slow lane's edge, solid
    for (let z = L.shiftEnd + 30; z < L.accEnd + 40; z += 6) ln(z, z + 2.4, -9.25, -9.25, R, W1, 0.3);   // then broken
    for (let z = L.nose + 4; z < L.shiftEnd - 6; z += 4) {
      const a = -9.25 - 0.2, b = inner(z) + 0.2;
      if (a - b < 0.6) break;
      ln(z, z + 2.2, a, b, R, Y1, 0.28);                                                          // chevrons in the gore
    }
    const accLine = L.accOut + 0.95;
    const outer = (z) => (z <= L.accEnd ? L.out(z) + 0.3 + 0.65 * smooth((z - L.nose) / (L.shiftEnd - L.nose))
      : accLine + (-9.25 - accLine) * Math.min(1, (z - L.accEnd) / (L.taperEnd - L.accEnd)));
    run(L.nose, L.taperEnd, outer, W1);
  }

  // an exit's own additions (exits.js: its signs, the safehouse's lights), written straight in
  // world space (no mirror for their hints)
  if (map && map.extra) {
    const G2 = { conc, asph, paint, inside, slab, strip, glow };
    for (const k in G2) G2[k].mz = false;
    map.extra(G2, lampHeads);
    for (const k in G2) G2[k].mz = mz;
  }

  // ---- meshes
  const mk = (g, mat, opts = {}) => {
    if (!g.nv) return null;
    const m = new THREE.Mesh(g.geometry(base), mat);
    m.matrixAutoUpdate = false; m.matrix.makeTranslation(0, 0, base); m.matrixWorldNeedsUpdate = true;
    m.castShadow = !!opts.cast; m.receiveShadow = opts.recv !== false;
    if (opts.order !== undefined) m.renderOrder = opts.order;
    if (opts.noOverride) hideFromOverride(m);
    host.group.add(m); host.meshes.push(m);
    return m;
  };
  // the car park's walls, signs and gate (into these, and meshes of its own)
  if (park) host.park.build({ L, w, at, block, cc, conc, strip, glow, barrier, base, Lv, kinds: { K_CONC, K_STEEL, K_PAINT, K_CAST }, colors: { C_METAL, C_CAP, C_WALL_HI, C_WALL_LO, C_BAR_HI } });
  const parts = {};
  if (park) { parts.asphR = mk(asphR, host.mat.asphR); parts.paintR = mk(paintR, host.mat.paintR); }
  parts.asph = mk(asph, host.mat.asph);
  parts.paint = mk(paint, host.mat.paint);
  parts.conc = mk(conc, host.mat.conc, { cast: true });
  parts.inside = mk(inside, host.mat.inside, { recv: false });
  parts.slab = mk(slab, host.mat.slab, { recv: false });
  parts.strip = mk(strip, host.mat.strip, { recv: false });
  parts.glow = mk(glow, host.mat.glow, { recv: false, order: 5, noOverride: true });

  // the roller door: its slats, a bottom rail; pivot at the top of the opening
  {
    const d = new Geo(mz), H = DOOR_H, zf = G.z1 - 0.12, mid = (G.door0 + G.door1) / 2;
    const loc = mz ? (lat, y, z) => [lat - mid, y, zf - z] : (lat, y, z) => [lat - mid, y, z - zf];
    for (const [face, zz] of [[1, 0.025], [-1, -0.025]]) {
      const a = loc(G.door0, -H, zf + zz), b = loc(G.door1, -H, zf + zz), c = loc(G.door1, 0, zf + zz), dd = loc(G.door0, 0, zf + zz);
      d.quad(a, b, c, dd, [0.78, 0.8, 0.82, ROLLER], [0, 0, face]);
    }
    const g = d.geometry(0);
    const door = new THREE.Mesh(g, host.mat.conc);
    const top = at(zf, mid, Lv + H);
    door.position.set(top[0], top[1], top[2]);
    door.castShadow = true; door.receiveShadow = true;
    const rail = new Geo();
    const r0 = [-(G.door1 - G.door0) / 2, -0.12, -0.07], r1 = [(G.door1 - G.door0) / 2, 0, 0.07];
    block2(rail, r0, r1, [0.1, 0.1, 0.11, K_PAINT + 0.1]);
    const railM = new THREE.Mesh(rail.geometry(0), host.mat.conc);
    railM.castShadow = true;
    host.group.add(door, railM); host.meshes.push(door, railM);
    host.doorMesh = door; host.railMesh = railM; host.doorTop = top;
  }
  return { lampHeads, at, base, parts };
}

// A box from corner r0 to corner r1 (local coordinates, all six faces).
export function block2(g, r0, r1, col) {
  const [x0, y0, z0] = r0, [x1, y1, z1] = r1;
  g.quad([x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1], col, [0, 1, 0]);
  g.quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], col, [0, -1, 0]);
  g.quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], col, [0, 0, 1]);
  g.quad([x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], col, [0, 0, -1]);
  g.quad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], col, [-1, 0, 0]);
  g.quad([x1, y0, z0], [x1, y0, z1], [x1, y1, z1], [x1, y1, z0], col, [1, 0, 0]);
}

// The occlusion pass redraws the scene with a normal material: additive light quads would
// read there as solid panels. Draw nothing then (as world.js does for its glows).
export function hideFromOverride(mesh) {
  let saved = Infinity;
  mesh.onBeforeRender = (r, scene, cam, geo) => { if (scene.overrideMaterial) { saved = geo.drawRange.count; geo.drawRange.count = 0; } };
  mesh.onAfterRender = (r, scene, cam, geo) => { if (saved !== Infinity) { geo.drawRange.count = saved; saved = Infinity; } };
}
