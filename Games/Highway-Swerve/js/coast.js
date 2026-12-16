// CoastWorld: the coast road of the time trials, the second venue beside the mountain pass
// (pass.js). The course itself (track space, routes) is coastcourse.js; the ground and the sea
// bed round it coastland.js; its own materials (the land, the sea, the zone kits' rock and
// plants, the lighthouse's beam) coastmats.js beside the pass's shared ones (passmats.js); the
// time-attack dressing that follows the route passdress.js; what every venue shares (the
// track-space API, the road, verge, barriers, trackside, ground mesh, kits, lamps, the per-frame
// update) trackkit.js's TrackWorld, which this extends.
//
// The places, harbour to beach: the fishing town of Porto Vela (the quay with its moored boats,
// the pastel houses, the breakwater and its light), the climb out of it, the cliff-top sweepers
// with the sea far below, the headland of Capo Vela with its lighthouse (its beam turning after
// dark), the half-open gallery in the cliff face with its arches to the sea, the off-camber
// descent, the stone viaduct over the cove and the beach straight with its promenade to the end.
// The sea runs to the horizon on the driver's left from the harbour: a sheet a little under sea
// level that follows the camera, the shallows and the surf painted on the ground above it
// (coastmats.js), stacks, rocks and islands from the coast zone's model kit.
//
// Rendering as the pass: merged meshes per material in squares of ground, night lighting baked
// into shaders and additive sprites. Kits fetched a moment after the build: the scanned asphalt,
// the zones' photo sets (not on 'low'), and the coast zone's model kit (rocks, stacks, islands,
// cypresses, pines, heath), merged into the squares of ground as it arrives.
import * as THREE from 'three';
import { CoastCourse, CoastTrack, COAST_LANES, COAST_LANE_W, COAST_WALL } from './coastcourse.js';
import { CoastLand, SEA, MOLE_TOP } from './coastland.js';
import { fbm } from './passland.js';
import { noiseTexture } from './sky.js';
import { sharedUniforms, makeMaterials, makeAtlas, makeGlow, makeWaterNormal, R, atlasUV } from './passmats.js';
import { makeCoastMaterials, COAST_PZ, COAST_NAMES } from './coastmats.js';
import { PassDress } from './passdress.js';
import { Geo, quad, box, cyl, sprite, lin, toGeometry } from './passgeo.js';
import { TrackWorld, CHUNK, smooth, smooth01, lcg, hash01 } from './trackkit.js';
import { modelLoader, plainFloats } from './models.js';

const ZONE = Object.freeze({ id: 'coast', tunnel: false, index: 0, start: -Infinity, end: Infinity });
const ZONE_GALLERY = Object.freeze({ id: 'coast', tunnel: true, index: 0, start: -Infinity, end: Infinity });
const QUALITY = {
  // plants: the heath and grass tufts near the road drawn (off on low)
  low:    { view: 1100, plants: false },
  medium: { view: 1500, plants: true },
  high:   { view: 1900, plants: true },
};
const TWO_PI = Math.PI * 2;
const QUAY = [-150, 440];               // the harbour's quay along the road (course s)
const QUAY_LAT = 12.2;                  // its edge, from the centreline
const GAL_ROOF = 6.8;                   // the gallery's roof underside over the road's centre
const BRIDGE_TOP = 1.0;                 // the viaduct's parapet over the deck

const C_PAVE = [...lin(0x9d958a), 0], C_KERB = [...lin(0x77726b), 0], C_DARK = [...lin(0x2a2c2e), 0];
const C_RAIL = [...lin(0x2f4a3a), 0], C_SAND_STONE = [...lin(0xd2c1a0), 0], C_GAL = [...lin(0xb3a993), 0.6];
const C_WHITE = [...lin(0xeeeae0), 0], C_RED = [...lin(0xb3362a), 0], C_WOOD = [...lin(0x8a6a45), 0], C_TERRA = [...lin(0xa4532f), 0];
const PASTEL = [0xe9c987, 0xe6a98c, 0xf0dcb0, 0xd98a6c, 0xc9d6c4, 0xb9cfe0, 0xf2e8d5, 0xe8b36a, 0xd7a3a8, 0xe2d29a].map((h) => [...lin(h), 0]);
const SHUTTER = [0x2f5a3a, 0x2c4f6e, 0x5b3a26, 0x3d6b6a].map((h) => [...lin(h), 0]);
const HULL = [0xeeeae0, 0x2b5d8a, 0xa8342a, 0x2f6b4a, 0xd9b23a, 0x1f3550, 0xeeeae0].map((h) => [...lin(h), 0]);

const _o = { x: 0, y: 0, z: 0, heading: 0, bank: 0, grade: 0 };
const _p = { x: 0, y: 0, z: 0, heading: 0, bank: 0, grade: 0 };
const _q = { x: 0, y: 0, z: 0, heading: 0, bank: 0, grade: 0 };
const _cam = new THREE.Vector3();

// ---------------------------------------------------------------- CoastWorld
export class CoastWorld extends TrackWorld {
  constructor({ scene, quality = 'high' }) {
    super();
    const t0 = performance.now();
    this.zoneId = 'coast';
    // a harbour town's lamps under the night clouds, dimmer and less orange than the highway's city (sky.js glow)
    this.skyGlow = { tint: 0x2a2a33, k: 1 };
    this.boardTitle = 'COAST ATTACK';
    this._qualities = QUALITY;
    this._fixedKinds = new Set([4, 5, 6, 7]);
    this._pz = COAST_PZ;
    this._joinStrips = true;
    this.scene = scene;
    this.course = new CoastCourse();
    this.laneCount = COAST_LANES;
    this.laneWidth = COAST_LANE_W;
    this.wallOffset = COAST_WALL;
    this.length = this.course.length;
    this.ends = { min: 0, max: this.course.length };
    this.startS = 0;
    this.track = new CoastTrack(this.course, 1);
    this.wet = 0; this.rain = 0; this._time = 0;
    this.quality = 'high'; this._q = QUALITY.high; this._night = 0;
    this.group = new THREE.Group();
    this.group.matrixAutoUpdate = false;
    scene.add(this.group);

    this._tex = { noise: noiseTexture(), atlas: makeAtlas(COAST_NAMES), glow: makeGlow(), waterN: makeWaterNormal() };
    this._shared = sharedUniforms(this._tex.noise);
    this._shared.uTun = { value: new THREE.Vector2(0, 0) };
    this._shared.uTunL = { value: new THREE.Color(1.0, 0.86, 0.66).multiplyScalar(0.4) };
    this._mat = makeCoastMaterials(makeMaterials(this._tex, this._shared), this._tex, this._shared);
    this._patchTunnel();
    this._geos = {};
    this._meshes = [];
    this._lamps = [];
    this._stats = { buildMs: 0, landMs: 0, meshes: 0, triangles: 0 };

    const tl = performance.now();
    this.land = new CoastLand(this.course);
    this._stats.landMs = performance.now() - tl;
    const P = this.course.places;
    this.tunnelSpan = [P.gallery, P.descent];          // passdress.js: the stretch under a roof
    this._shared.uTun.value.set(P.gallery, P.descent);
    this._houses = [];
    this._classify();
    this._buildLand();
    this._buildRoad();
    this._buildBarriers();
    this._buildHarbour();
    this._buildGallery();
    this._buildBridge();
    this._buildHeadland();
    this._buildBeach();
    this._buildEnds();
    this._buildTrackside();
    this._finishMeshes();
    this._buildSea();
    this._buildBeam();
    this.dress = new PassDress(this);
    this._kit = { plan: this._planKit(), state: 0, meshes: [] };
    this._stats.buildMs = performance.now() - t0;
    this._kitState = 0; this._zoneState = 0;
    this.setQuality(quality);
  }

  zoneAt(s) {
    const p = this.course.places, cs = this.track.dir > 0 ? s : this.length - s;
    return cs > p.gallery && cs < p.descent ? ZONE_GALLERY : ZONE;
  }

  // ------------------------------------------------------------ hooks (trackkit.js)
  // Beyond the barrier: as the base, and the drop to the sea a low stone parapet (8); the
  // town's quay (6: bollards and chains) and pavement (7: a railing); the beach's promenade (3);
  // the gallery and the viaduct build their own sides (4).
  _kindAt(s, side, rel, kc) {
    const P = this.course.places;
    let kind = rel > 4.5 ? 2 : rel > 1.6 ? 1 : 0;
    if (side > 0 && rel < -4) kind = 8;
    if (Math.abs(kc) > 1 / 62 && Math.sign(kc) !== side) kind = 5;
    if (s < QUAY[1]) kind = side > 0 ? 6 : 7;
    if (side > 0 && s > P.beach - 40) kind = 3;
    if (s > P.gallery - 0.5 && s < P.descent + 0.5) kind = 4;
    if (s > P.bridge - 0.5 && s < P.cove + 0.5) kind = 4;
    return kind;
  }
  _barrier(side, s0, s1, kind) {
    if (kind === 6) this._quayEdge(side, s0, s1);
    if (kind === 7) this._townEdge(side, s0, s1);
    if (kind === 8) this._parapet(side, s0, s1);
  }
  _groundTint(x, z, h, slope, d, out) {
    const L = this.land;
    // the maquis: clumps of dark scrub, thicker on the slopes, none by the road or on the beach
    let sc = smooth(0.42, 0.66, fbm(x / 90, z / 90, 3, 31) * 0.8 + fbm(x / 23, z / 23, 2, 32) * 0.3);
    sc *= smooth(12, 30, d) * (1 - smooth(0.62, 0.9, slope)) * smooth(3, 10, h);
    out[0] = sc;
    // sand: low ground by the sandy shores, the dunes behind the beach
    const dc = L.coastDist(x, z), rk = L.rockAt(x, z);
    out[1] = (1 - smooth(0.35, 0.6, rk)) * (1 - smooth(4, 9, h)) * (1 - smooth(70, 150, dc)) * smooth(9, 14, d);
  }
  _unmarked(s) { const P = this.course.places; return s < QUAY[1] || (s > P.gallery - 2 && s < P.descent + 2); }
  _noVerge(s) { const P = this.course.places; return (s > P.gallery - 0.6 && s < P.descent + 0.6) || (s > P.bridge - 0.6 && s < P.cove + 0.6); }
  _skipApex(s) { const P = this.course.places; return s < QUAY[1] || (s > P.gallery - 20 && s < P.descent + 20) || (s > P.bridge - 20 && s < P.cove + 20); }
  _straightBanners(r) {
    const P = this.course.places;
    for (const s of [P.climb + 160, P.cliffs + 180, P.cliffs + 700, P.cliffs + 1150, P.headland + 260, P.cove + 330, P.beach + 40, P.beach + 220, P.beach + 420]) {
      const pref = r() < 0.5 ? 1 : -1;
      const ok = (sd) => [0, 1, 2, 5].includes(this.sideKind(s, sd)) && [0, 1, 2, 5].includes(this.sideKind(s + 12, sd));
      const side = ok(pref) ? pref : ok(-pref) ? -pref : 0;
      if (side) this._banner(side, s, (r() * 8) | 0);
    }
  }
  _qualityExtra() {
    if (this._kit) {
      for (const m of this._kit.meshes) if (m.userData.detail) m.visible = this._q.plants;
      if (this._kit.state === 0) this._loadCoastKit();
    }
  }
  _updateExtra(dt, focus, night) {
    // a small town's glow in the air at night, not the highway's city
    this._shared.uHzCity.value.multiplyScalar(0.35);
    // the sea follows the camera; the lighthouse's beam turns
    const cam = this._camera;
    if (cam) _cam.setFromMatrixPosition(cam.matrixWorld); else _cam.set(focus.x, focus.y + 2, focus.z);
    if (this._sea) { this._sea.position.set(_cam.x, -SEA.DS, _cam.z); this._sea.updateMatrix(); }
    const lampOn = smooth01(night * 2.2), B = this._beam;
    if (B) {
      const on = lampOn > 0.01;
      B.mesh.visible = on; B.flash.visible = on; B.blink.visible = on;
      if (on) {
        const a = this._time * 0.85;
        B.mesh.rotation.y = a; B.mesh.updateMatrix();
        this._mat.beam.uniforms.uGain.value = lampOn * (0.75 + 0.6 * (this.rain || 0));
        // the flash when a beam swings past the camera
        const dx = _cam.x - B.x, dz = _cam.z - B.z, l = Math.hypot(dx, dz) || 1;
        const ca = Math.abs(Math.cos(a) * dx / l - Math.sin(a) * dz / l);
        B.flashMat.uniforms.uGain.value = lampOn * (0.5 + 5 * Math.pow(ca, 90));
        // the harbour light: a red flash every four seconds
        B.blinkMat.uniforms.uGain.value = lampOn * ((this._time % 4) < 0.7 ? 1.6 : 0.08);
      }
    }
  }
  _disposeExtra() {
    if (this._kit) this._kit.disposed = true;
  }

  // ------------------------------------------------------------ helpers
  // A world point at (s, lat) at height y (y null: the course's own height there).
  _at(s, lat, y = null) { this.course.toWorld(s, lat, _o); return [_o.x, y === null ? _o.y : y, _o.z]; }
  // A strip along one side from s0 to s1 whose profile is given per s: fn(s, ey) -> [[lat, y], ...]
  // (lat out from the centreline on that side, y absolute; ey the road's edge height).
  _sweep(key, side, s0, s1, fn, col, step = 3) {
    const c = this.course, S = this._samples(s0, s1, step);
    let G = null, prev = null, ck = NaN;
    for (const s of S) {
      const ey = this._edgeY(s, side);
      c.centre(s, _p);
      const lx = Math.cos(_p.heading) * side, lz = -Math.sin(_p.heading) * side;
      const kc = Math.floor(s / 160);
      if (kc !== ck) { c.toWorld(s, side * 7, _o); const G0 = G; G = this._use(key, _o.x, _o.z); ck = kc; prev = this._rejoin(G0, prev, G); }
      const prof = fn(s, ey), np = prof.length;
      const cc = typeof col === 'function' ? col(s) : col;
      const pts = prof.map(([lat, y]) => { c.toWorld(s, side * lat, _o); return [_o.x, y, _o.z]; });
      const row = [];
      for (let k = 0; k < np - 1; k++) {
        const dl = prof[k + 1][0] - prof[k][0], dh = prof[k + 1][1] - prof[k][1], l = Math.hypot(dl, dh) || 1;
        const no = -dh / l, nu = dl / l;
        row.push(G.v(pts[k][0], pts[k][1], pts[k][2], lx * no, nu, lz * no, cc[0], cc[1], cc[2], cc[3], s, prof[k][1] - ey));
        row.push(G.v(pts[k + 1][0], pts[k + 1][1], pts[k + 1][2], lx * no, nu, lz * no, cc[0], cc[1], cc[2], cc[3], s, prof[k + 1][1] - ey));
      }
      if (prev && prev.length === row.length) for (let k = 0; k < np - 1; k++) {
        const a = prev[k * 2], b = prev[k * 2 + 1], d = row[k * 2], e = row[k * 2 + 1];
        if (side > 0) G.i.push(a, e, b, a, d, e); else G.i.push(a, b, e, a, e, d);
      }
      prev = row;
    }
  }
  // the ground's lowest point under a footprint (x, z centre; w across, d along yaw)
  _footing(x, z, w, d, yaw) {
    const co = Math.cos(yaw), si = Math.sin(yaw);
    let lo = Infinity, hi = -Infinity;
    for (const [a, b] of [[-w / 2, -d / 2], [w / 2, -d / 2], [w / 2, d / 2], [-w / 2, d / 2], [0, 0]]) {
      const h = this.land.height(x + a * co + b * si, z - a * si + b * co);
      lo = Math.min(lo, h); hi = Math.max(hi, h);
    }
    return [lo, hi];
  }

  // ------------------------------------------------------------ barriers of its own
  // the quay's edge of the road: a kerb, bollards and chains (the quay itself: _buildHarbour)
  _quayEdge(side, s0, s1) {
    const c = this.course;
    let last = null;
    for (let s = s0 + 1; s < s1; s += 2.6) {
      c.toWorld(s, side * 6.85, _o);
      const ey = this._edgeY(s, side) + 0.12, G = this._use('paint', _o.x, _o.z), p = [_o.x, ey, _o.z];
      cyl(G, p[0], ey - 0.1, p[2], 0.12, 0.1, 0.95, 8, C_DARK);
      cyl(G, p[0], ey + 0.85, p[2], 0.13, 0.04, 0.12, 8, C_DARK);
      if (last) {
        // the chain: sagging links between the posts
        const M = this._use('metal', p[0], p[2]), n = 5;
        let q0 = [last[0], last[1] + 0.7, last[2]];
        for (let k = 1; k <= n; k++) {
          const t = k / n, sag = 0.22 * 4 * t * (1 - t);
          const q1 = [last[0] + (p[0] - last[0]) * t, last[1] + 0.7 + (p[1] - last[1]) * t - sag, last[2] + (p[2] - last[2]) * t];
          const dx = q1[0] - q0[0], dz = q1[2] - q0[2], l = Math.hypot(dx, dz);
          box(M, (q0[0] + q1[0]) / 2, (q0[1] + q1[1]) / 2 - 0.02, (q0[2] + q1[2]) / 2, 0.04, 0.04, l, Math.atan2(dx, dz), C_DARK);
          q0 = q1;
        }
      }
      last = p;
    }
  }
  // the town's side: a kerb and a pavement to the houses, a railing along the kerb
  _townEdge(side, s0, s1) {
    this._strip('conc', side, s0, s1, [[6.5, -0.05], [6.52, 0.15], [12.4, 0.15], [12.5, -1.2]], C_PAVE, { step: 3, closeEnds: false });
    this._railing(side, s0 + 2, s1 - 2, 6.75, C_RAIL);
  }
  _railing(side, s0, s1, lat, col) {
    const c = this.course;
    for (let s = s0; s <= s1; s += 2.5) {
      c.toWorld(s, side * lat, _o);
      box(this._use('metal', _o.x, _o.z), _o.x, this._edgeY(s, side) + 0.1, _o.z, 0.06, 0.92, 0.06, _o.heading, col);
    }
    for (const h of [0.5, 0.96]) {
      const l0 = lat - 0.03, l1 = lat + 0.03;
      this._sweep('metal', side, s0, s1, (s, ey) => [[l0, ey + h], [l1, ey + h], [l1, ey + h + 0.05], [l0, ey + h + 0.05], [l0, ey + h]], col, 3);
    }
  }
  // a low stone parapet over a drop: dressed stone, a cap, its outer face down into the slope
  _parapet(side, s0, s1) {
    this._sweep('stone', side, s0, s1, (s, ey) => [[6.5, ey - 0.1], [6.52, ey + 0.82], [6.58, ey + 0.92], [7.02, ey + 0.92], [7.08, ey + 0.82], [7.1, ey - 2.5]], C_SAND_STONE, 3);
  }

  // ------------------------------------------------------------ the harbour
  _buildHarbour() {
    const c = this.course, L = this.land, r = lcg(5151), [h0, h1] = QUAY;
    // the quay: a paved deck from the road's edge to the water, its stone face down into it
    this._sweep('conc', 1, h0, h1, (s, ey) => [[6.5, ey + 0.12], [QUAY_LAT, ey + 0.12]], C_PAVE, 4);
    this._sweep('stone', 1, h0, h1, (s, ey) => [[QUAY_LAT, ey + 0.12], [QUAY_LAT + 0.25, ey - 0.05], [QUAY_LAT + 0.3, -SEA.DS - 3]], C_SAND_STONE, 4);
    // before the road begins: the town's square at the quay, paved across
    this._sweep('conc', 1, h0, 0, (s) => { const y = this._at(s, 0)[1] + 0.12; return [[-12.5, y], [6.5, y]]; }, C_PAVE, 4);
    this._sweep('conc', -1, h0, 0, (s) => { const y = this._at(s, 0)[1] + 0.12; return [[12.5, y], [12.6, y - 1.5]]; }, C_PAVE, 4);
    {
      // the square's end across the road's line, a kerb face down to the ground
      const y = this._at(h0, 0)[1] + 0.12, G = this._use('conc', ...this._at(h0, 0).filter((_, i) => i !== 1));
      quad(G, this._at(h0, -12.5, y), this._at(h0, QUAY_LAT, y), this._at(h0, QUAY_LAT, y - 1.6), this._at(h0, -12.5, y - 1.6), [-Math.sin(0), 0, -1], C_KERB);
    }
    // mooring bollards and rings along the edge; lamps on the quay
    for (let s = h0 + 4; s < h1 - 2; s += 9) {
      const [x, , z] = this._at(s, QUAY_LAT - 0.6), y = this._edgeY(Math.max(0, s), 1) + 0.12;
      const G = this._use('paint', x, z);
      cyl(G, x, y, z, 0.22, 0.16, 0.45, 8, C_DARK);
      cyl(G, x, y + 0.45, z, 0.26, 0.26, 0.1, 8, C_DARK);
    }
    for (let s = h0 + 20; s < h1 - 10; s += 28) {
      c.toWorld(s, 10.2, _o);
      this._streetLamp(_o.x, this._edgeY(Math.max(0, s), 1) + 0.12, _o.z, _o.heading - Math.PI / 2);
    }
    // street lamps along the houses' pavement
    for (let s = h0 + 6; s < h1; s += 28) {
      c.toWorld(s, -11.2, _o);
      this._streetLamp(_o.x, this._edgeY(Math.max(0, s), -1) + 0.15, _o.z, _o.heading + Math.PI / 2);
    }
    this._buildMole();
    this._buildTown(r);
    this._buildBoats(r);
  }

  // the breakwater: a walk along its top, the harbour light at its head
  _buildMole() {
    const M = this.land.mole, y = MOLE_TOP + 0.15;
    for (let i = 0; i < M.length - 1; i++) {
      const [ax, az] = M[i], [bx, bz] = M[i + 1], dx = bx - ax, dz = bz - az, l = Math.hypot(dx, dz), nx = -dz / l * 2.6, nz = dx / l * 2.6;
      const G = this._use('conc', (ax + bx) / 2, (az + bz) / 2);
      const n = Math.ceil(l / 20);
      for (let k = 0; k < n; k++) {
        const t0 = k / n, t1 = (k + 1) / n;
        const p0 = [ax + dx * t0, az + dz * t0], p1 = [ax + dx * t1, az + dz * t1];
        quad(G, [p0[0] - nx, y, p0[1] - nz], [p1[0] - nx, y, p1[1] - nz], [p1[0] + nx, y, p1[1] + nz], [p0[0] + nx, y, p0[1] + nz], [0, 1, 0], C_PAVE);
        for (const sg of [-1, 1]) quad(G, [p0[0] + nx * sg, y, p0[1] + nz * sg], [p1[0] + nx * sg, y, p1[1] + nz * sg], [p1[0] + nx * sg * 1.3, y - 1.8, p1[1] + nz * sg * 1.3], [p0[0] + nx * sg * 1.3, y - 1.8, p0[1] + nz * sg * 1.3], [nx * sg, 0.3, nz * sg], C_KERB);
      }
    }
    // the light: a white tower banded red, a lantern, a red flash after dark
    const [hx, hz] = M[M.length - 1], G = this._use('paint', hx, hz), W = this._use('glass', hx, hz);
    cyl(G, hx, y, hz, 2.2, 2.2, 0.6, 14, C_PAVE);
    cyl(G, hx, y + 0.6, hz, 1.1, 0.9, 6.4, 12, C_WHITE);
    cyl(G, hx, y + 3.2, hz, 1.02, 0.98, 1.2, 12, C_RED, false);
    cyl(G, hx, y + 5.6, hz, 0.96, 0.92, 1.0, 12, C_RED, false);
    cyl(W, hx, y + 7.0, hz, 0.55, 0.55, 0.9, 8, [0.9, 0.25, 0.2, 1]);
    cyl(G, hx, y + 7.9, hz, 0.7, 0.1, 0.6, 8, C_RED);
    this._harbourLight = [hx, y + 7.45, hz];
    this._lamps.push({ x: hx, y: y + 7, z: hz, r: 5, w: 0.4 });
  }

  // the town: a terrace of tall pastel houses along the road, more rows up the hill behind, a church
  _buildTown(r) {
    const c = this.course, P = c.places;
    const add = (s, lat, w, d, floors, yaw, front = 1) => {
      c.toWorld(s, lat, _o);
      const x = _o.x, z = _o.z;
      if (this._houses.some((h) => Math.hypot(h.x - x, h.z - z) < (Math.max(h.d, d) * 0.5 + 0.3) && Math.abs(h.lat - lat) < (h.w + w) * 0.5)) return null;
      const [lo, hi] = this._footing(x, z, w, d, yaw);
      const h = { x, z, y: lo, w, d, yaw, floors, plinth: hi - lo + 0.25, seed: r(), lat, s, front, col: PASTEL[(r() * PASTEL.length) | 0], roof: r() < 0.55 ? 0 : 1 };
      this._houses.push(h);
      return h;
    };
    // the front row: a terrace on the pavement's edge, frontages 6 to 9 m
    let s = QUAY[0] + 4;
    while (s < QUAY[1] + 30) {
      const d = 6 + r() * 3, w = 9 + r() * 3, fl = r() < 0.25 ? 2 : r() < 0.75 ? 3 : 4;
      c.centre(s + d / 2, _p);
      if (r() > 0.06) add(s + d / 2, -(12.2 + w / 2), w, d - 0.1, fl, _p.heading);
      s += d;
    }
    // rows behind, up the slope, looser
    for (const [lat0, gap, pr] of [[-32, 4, 0.8], [-52, 7, 0.6], [-74, 10, 0.45], [-98, 14, 0.3]]) {
      s = QUAY[0] - 10 + r() * 10;
      while (s < QUAY[1] + 80) {
        const d = 7 + r() * 4, w = 8 + r() * 4, fl = r() < 0.4 ? 2 : r() < 0.85 ? 3 : 4;
        c.centre(s + d / 2, _p);
        if (r() < pr) add(s + d / 2, lat0 - w / 2 - r() * 4, w, d, fl, _p.heading + (r() - 0.5) * 0.12);
        s += d + gap * r();
      }
    }
    // villas along the beach road, among the pines
    for (let s2 = P.beach + 60; s2 < c.length - 40; s2 += 50 + r() * 50) {
      c.centre(s2, _p);
      add(s2, -(20 + r() * 25), 10 + r() * 3, 9 + r() * 4, r() < 0.6 ? 2 : 3, _p.heading + (r() - 0.5) * 0.2);
    }
    for (const h of this._houses) this._house(h);
    this._church(P.harbour + 170, -60, r);
  }

  // A town house: plastered walls in a pastel, a cornice, a low terracotta roof (a gable or a
  // flat roof behind a parapet), shuttered windows (some lit after dark), balconies, a shop
  // front or a door with an awning on the street.
  _house(h) {
    const G = this._use('paint', h.x, h.z), W = this._use('glass', h.x, h.z), r = lcg((h.seed * 1e6) | 0);
    const co = Math.cos(h.yaw), si = Math.sin(h.yaw);
    const P = (a, b, y) => [h.x + a * co + b * si, y, h.z - a * si + b * co];
    const wall = h.col, trim = [...lin(0xf3efe6), 0], shut = SHUTTER[(r() * SHUTTER.length) | 0];
    const fl = 3.1, y0 = h.y - 0.3, yb = y0 + h.plinth, H = fl * h.floors;
    box(G, h.x, y0, h.z, h.w + 0.1, h.plinth, h.d + 0.1, h.yaw, C_KERB);
    box(G, h.x, yb, h.z, h.w, H, h.d, h.yaw, wall);
    box(G, h.x, yb + H, h.z, h.w + 0.3, 0.3, h.d + 0.3, h.yaw, trim);
    const ye = yb + H + 0.3;
    if (h.roof === 0) {
      // a low gable along the frontage, its ridge along the road
      const rh = h.w * 0.2, ov = 0.4;
      quad(G, P(-h.w / 2 - ov, -h.d / 2 - 0.15, ye - 0.15), P(0, -h.d / 2 - 0.15, ye + rh), P(0, h.d / 2 + 0.15, ye + rh), P(-h.w / 2 - ov, h.d / 2 + 0.15, ye - 0.15), [-co, 1, si], C_TERRA);
      quad(G, P(h.w / 2 + ov, -h.d / 2 - 0.15, ye - 0.15), P(0, -h.d / 2 - 0.15, ye + rh), P(0, h.d / 2 + 0.15, ye + rh), P(h.w / 2 + ov, h.d / 2 + 0.15, ye - 0.15), [co, 1, -si], C_TERRA);
      for (const sg of [-1, 1]) {
        const n = G.nv, nx = si * sg, nz = co * sg;
        for (const q of [P(-h.w / 2, sg * h.d / 2, ye - 0.05), P(h.w / 2, sg * h.d / 2, ye - 0.05), P(0, sg * h.d / 2, ye + rh)]) G.v(q[0], q[1], q[2], nx, 0, nz, ...wall, 0, 0);
        G.i.push(n, n + 1, n + 2, n, n + 2, n + 1);
      }
    } else {
      // a flat roof behind a parapet; a water tank, a chimney
      box(G, h.x, ye, h.z, h.w, 0.6, h.d, h.yaw, wall);
      const t = P(-h.w * 0.2, h.d * 0.15, ye);
      if (r() < 0.6) box(G, t[0], ye + 0.6, t[2], 1.4, 1.1, 1.4, h.yaw, [...lin(0xcfcac0), 0]);
    }
    const ch = P(h.w * 0.25, -h.d * 0.3, ye);
    box(G, ch[0], ye - 0.2, ch[2], 0.7, h.roof === 0 ? h.w * 0.2 + 1.2 : 1.6, 0.7, h.yaw, wall);
    // windows on the street front (a +w/2) and the back, shuttered; balconies on the front
    const nw = Math.max(1, Math.floor(h.d / 2.7));
    for (let f = 0; f < h.floors; f++) {
      const yw = yb + f * fl + 1.0;
      for (const sg of [1, -1]) {
        for (let k = 0; k < nw; k++) {
          const b = -h.d / 2 + (k + 0.5) * h.d / nw, a = sg * (h.w / 2 + 0.03);
          if (f === 0 && sg > 0 && k === ((nw / 2) | 0)) {
            // the door or a shop front, an awning over it
            const shop = r() < 0.5, hw = shop ? 1.2 : 0.6;
            quad(W, P(a, b - hw, yb), P(a, b + hw, yb), P(a, b + hw, yb + 2.4), P(a, b - hw, yb + 2.4), [co * sg, 0, -si * sg], [0.5, 0.36, 0.2, shop ? 1 : 0]);
            const aw = [...lin([0xb3362a, 0x2c5f8a, 0x3d6b4a, 0xd9a23a][(r() * 4) | 0]), 0];
            quad(G, P(a, b - hw - 0.2, yb + 2.8), P(a, b + hw + 0.2, yb + 2.8), P(a + sg * 1.2, b + hw + 0.2, yb + 2.35), P(a + sg * 1.2, b - hw - 0.2, yb + 2.35), [co * sg, 1, -si * sg], aw);
            this._lamps.push({ ...(([x, y, z]) => ({ x, y, z }))(P(a + sg * 0.6, b + hw + 0.5, yb + 2.6)), r: 5, w: 0.45 });
            continue;
          }
          const lit = r() < (f === 0 ? 0.6 : 0.45) ? 1 : 0;
          quad(W, P(a, b - 0.45, yw), P(a, b + 0.45, yw), P(a, b + 0.45, yw + 1.45), P(a, b - 0.45, yw + 1.45), [co * sg, 0, -si * sg], [0.55, 0.42, 0.25, lit]);
          const so = r() < 0.7;
          for (const e of [-1, 1]) {
            const bb = so ? b + e * 0.78 : b + e * 0.24, ww = so ? 0.33 : 0.22, aa = a + sg * (so ? 0.04 : 0.02);
            quad(G, P(aa, bb - ww, yw - 0.05), P(aa, bb + ww, yw - 0.05), P(aa, bb + ww, yw + 1.5), P(aa, bb - ww, yw + 1.5), [co * sg, 0, -si * sg], shut);
          }
          if (sg > 0 && f >= 1 && r() < 0.35) {
            // a balcony: a slab and an iron rail
            const bp = P(a + 0.45, b, yw - 0.2);
            box(G, bp[0], yw - 0.25, bp[2], 0.9, 0.12, 1.6, h.yaw, trim);
            box(G, P(a + 0.88, b, 0)[0], yw - 0.13, P(a + 0.88, b, 0)[2], 0.04, 0.9, 1.6, h.yaw, C_DARK);
          }
        }
      }
    }
    // windows on the ends, where the terrace leaves them open
    for (let f = 0; f < h.floors; f++) {
      const yw = yb + f * fl + 1.0;
      for (const sg of [-1, 1]) {
        if (r() < 0.5) continue;
        const bb = sg * (h.d / 2 + 0.03), lit = r() < 0.4 ? 1 : 0, a = (r() - 0.5) * h.w * 0.4;
        quad(W, P(a - 0.45, bb, yw), P(a + 0.45, bb, yw), P(a + 0.45, bb, yw + 1.4), P(a - 0.45, bb, yw + 1.4), [si * sg, 0, co * sg], [0.55, 0.42, 0.25, lit]);
      }
    }
  }

  // the church on the hill: a nave with a gable, a campanile with its belfry and a pyramid roof
  _church(s, lat, r) {
    const c = this.course;
    c.toWorld(s, lat, _o);
    const yaw = _o.heading + Math.PI / 2, x = _o.x, z = _o.z;
    const [lo, hi] = this._footing(x, z, 13, 26, yaw);
    const G = this._use('paint', x, z), W = this._use('glass', x, z), col = [...lin(0xe8d9b8), 0];
    const co = Math.cos(yaw), si = Math.sin(yaw), P = (a, b, y) => [x + a * co + b * si, y, z - a * si + b * co];
    box(G, x, lo - 0.3, z, 13, hi - lo + 10.5, 26, yaw, col);
    const ye = hi + 10.2, rh = 3.8;
    quad(G, P(-7, -13.4, ye), P(0, -13.4, ye + rh), P(0, 13.4, ye + rh), P(-7, 13.4, ye), [-co, 1, si], C_TERRA);
    quad(G, P(7, -13.4, ye), P(0, -13.4, ye + rh), P(0, 13.4, ye + rh), P(7, 13.4, ye), [co, 1, -si], C_TERRA);
    for (const sg of [-1, 1]) {
      const n = G.nv;
      for (const q of [P(-6.5, sg * 13, ye), P(6.5, sg * 13, ye), P(0, sg * 13, ye + rh)]) G.v(q[0], q[1], q[2], si * sg, 0, co * sg, ...col, 0, 0);
      G.i.push(n, n + 1, n + 2, n, n + 2, n + 1);
    }
    // a rose window over the door
    const rw = P(0, 13.05, hi + 7);
    cyl(W, rw[0], rw[1] - 0.9, rw[2], 1.0, 1.0, 1.8, 10, [0.6, 0.45, 0.25, 1], false);
    // the campanile beside it
    const t = P(9.5, -9, 0), tl = this.land.height(t[0], t[2]) - 0.3, th = 27;
    box(G, t[0], tl, t[2], 5, th, 5, yaw, [...lin(0xd8b98a), 0]);
    for (const [a, b, nx, nz] of [[2.53, 0, co, -si], [-2.53, 0, -co, si], [0, 2.53, si, co], [0, -2.53, -si, -co]]) {
      const pa = (da, db, y) => [t[0] + (a + da) * co + (b + db) * si, y, t[2] - (a + da) * si + (b + db) * co];
      const ax = Math.abs(a) > 0 ? [0, 1] : [1, 0];
      const q = (u, y) => pa(ax[0] * u, ax[1] * u, y);
      quad(W, q(-1.1, tl + th - 6), q(1.1, tl + th - 6), q(1.1, tl + th - 2), q(-1.1, tl + th - 2), [nx, 0, nz], [0.05, 0.05, 0.05, 0]);
    }
    box(G, t[0], tl + th, t[2], 5.6, 0.5, 5.6, yaw, [...lin(0xf3efe6), 0]);
    const apex = [t[0], tl + th + 5.5, t[2]];
    for (const [a0, b0, a1, b1] of [[-2.8, -2.8, 2.8, -2.8], [2.8, -2.8, 2.8, 2.8], [2.8, 2.8, -2.8, 2.8], [-2.8, 2.8, -2.8, -2.8]]) {
      const p0 = [t[0] + a0 * co + b0 * si, tl + th + 0.5, t[2] - a0 * si + b0 * co], p1 = [t[0] + a1 * co + b1 * si, tl + th + 0.5, t[2] - a1 * si + b1 * co];
      const n = G.nv, mx = (p0[0] + p1[0]) / 2 - t[0], mz = (p0[2] + p1[2]) / 2 - t[2];
      for (const q of [p0, p1, apex]) G.v(q[0], q[1], q[2], mx, 2.5, mz, ...C_TERRA, 0, 0);
      G.i.push(n, n + 1, n + 2, n, n + 2, n + 1);
    }
    this._lamps.push({ x: rw[0], y: rw[1], z: rw[2], r: 7, w: 0.5 });
    void r;
  }

  // ------------------------------------------------------------ boats
  _buildBoats(r) {
    const c = this.course, L = this.land;
    this._mast = [];
    // moored stern-to along the quay, bows out to the harbour
    for (let s = QUAY[0] + 8; s < QUAY[1] - 15; s += 3.4 + r() * 1.6) {
      if (r() < 0.22) { s += 3; continue; }
      const type = r() < 0.45 ? 0 : r() < 0.8 ? 1 : 2, len = type === 2 ? 3.8 + r() * 1.2 : type === 0 ? 7 + r() * 4 : 8 + r() * 5;
      c.toWorld(s, QUAY_LAT + 0.8 + len / 2, _o);
      if (L.height(_o.x, _o.z) > -SEA.DS + 0.2) continue;
      this._boat(_o.x, _o.z, _o.heading + Math.PI / 2 + (r() - 0.5) * 0.06, len, type, r);
    }
    // swinging at moorings in the basin and off the beach, sailing out at sea
    const M = L.mole;
    for (let k = 0; k < 14; k++) {
      const t = r(), i = Math.min(M.length - 2, Math.floor(t * (M.length - 1))), f = t * (M.length - 1) - i;
      const mx = M[i][0] + (M[i + 1][0] - M[i][0]) * f, mz = M[i][1] + (M[i + 1][1] - M[i][1]) * f;
      c.toWorld(QUAY[0] + r() * (QUAY[1] - QUAY[0]), QUAY_LAT + 30, _o);
      const u = 0.25 + r() * 0.5, x = _o.x + (mx - _o.x) * u, z = _o.z + (mz - _o.z) * u;
      if (L.height(x, z) > -SEA.DS - 0.6 || L.moleDist(x, z) < 14) continue;
      this._boat(x, z, r() * TWO_PI, r() < 0.5 ? 7 + r() * 5 : 4, r() < 0.5 ? 1 : 0, r);
    }
    const P = c.places;
    for (const [s, lat] of [[P.cliffs + 500, 700], [P.headland + 600, 900], [P.cove + 300, 420], [P.beach + 500, 260], [P.cliffs + 1100, 1500], [P.descent + 300, 600]]) {
      c.toWorld(s, lat, _o);
      if (L.height(_o.x, _o.z) > -SEA.DS - 2) continue;
      this._boat(_o.x, _o.z, _o.heading + (r() - 0.5) * 1.5, 10 + r() * 4, 1, r);
    }
  }
  // A boat at (x, z) heading yaw: type 0 a fishing boat (wheelhouse, a short mast), 1 a sailing
  // yacht (cabin, tall mast, boom, a masthead light after dark), 2 a dinghy. len in metres.
  _boat(x, z, yaw, len, type, r) {
    const y0 = -SEA.DS, B = len * (type === 2 ? 0.4 : type === 1 ? 0.32 : 0.36), fb = type === 2 ? 0.4 : 0.55 + len * 0.04;
    const G = this._use('paint', x, z), co = Math.cos(yaw), si = Math.sin(yaw);
    const P = (a, b, y) => [x + a * co + b * si, y, z - a * si + b * co];
    const hull = type === 1 ? HULL[(r() < 0.75 ? 0 : (r() * HULL.length) | 0)] : HULL[(r() * HULL.length) | 0];
    const band = r() < 0.5 ? C_WHITE : HULL[(r() * HULL.length) | 0], deck = type === 1 ? [...lin(0xd8cfbf), 0] : C_WOOD;
    const st = 8, rows = [];
    for (let k = 0; k <= st; k++) {
      const t = k / st, hb = Math.max(0.03, B / 2 * (t < 0.55 ? 0.9 + 0.1 * Math.sin(t / 0.55 * Math.PI / 2) : Math.cos((t - 0.55) / 0.45 * Math.PI / 2)));
      const top = y0 + fb * (1 + 0.4 * t * t), b = (t - 0.5) * len;
      rows.push([P(-hb, b, top), P(-hb * 0.9, b, y0 - 0.12), P(0, b, y0 - 0.5), P(hb * 0.9, b, y0 - 0.12), P(hb, b, top), P(-hb, b, top - 0.18), P(hb, b, top - 0.18)]);
    }
    for (let k = 0; k < st; k++) {
      const a = rows[k], b = rows[k + 1];
      // the sides: the sheer band, then the hull down to the water and under
      quad(G, a[0], b[0], b[5], a[5], [-co, 0, si], band); quad(G, a[4], b[4], b[6], a[6], [co, 0, -si], band);
      quad(G, a[5], b[5], b[1], a[1], [-co, 0, si], hull); quad(G, a[6], b[6], b[3], a[3], [co, 0, -si], hull);
      quad(G, a[1], b[1], b[2], a[2], [-co, -1, si], hull); quad(G, a[3], b[3], b[2], a[2], [co, -1, -si], hull);
      quad(G, a[0], b[0], b[4], a[4], [0, 1, 0], deck);
    }
    const tr = rows[0];
    quad(G, tr[0], tr[4], tr[3], tr[1], [-si, 0, -co], hull);
    if (type === 0) {
      // the wheelhouse forward of the middle, its windows, a mast and a lamp
      const wc = P(0, len * 0.05, 0), wy = y0 + fb;
      box(G, wc[0], wy, wc[2], B * 0.6, 1.7, len * 0.22, yaw, C_WHITE);
      box(G, wc[0], wy + 1.7, wc[2], B * 0.66, 0.12, len * 0.26, yaw, hull);
      const W = this._use('glass', x, z), fz = len * 0.05 + len * 0.111;
      quad(W, P(-B * 0.26, fz + 0.01, wy + 0.9), P(B * 0.26, fz + 0.01, wy + 0.9), P(B * 0.26, fz + 0.01, wy + 1.5), P(-B * 0.26, fz + 0.01, wy + 1.5), [si, 0, co], [0.4, 0.4, 0.35, 0]);
      const m = P(0, len * 0.32, 0);
      cyl(this._use('metal', x, z), m[0], wy, m[2], 0.07, 0.05, 3.6, 5, C_DARK);
      this._mast.push([m[0], wy + 3.6, m[2]]);
    } else if (type === 1) {
      const cc = P(0, -len * 0.02, 0), cy = y0 + fb;
      box(G, cc[0], cy, cc[2], B * 0.55, 0.55, len * 0.36, yaw, C_WHITE);
      const W = this._use('glass', x, z);
      for (const sg of [-1, 1]) {
        const a = sg * (B * 0.275 + 0.01);
        quad(W, P(a, -len * 0.12, cy + 0.2), P(a, len * 0.1, cy + 0.2), P(a, len * 0.1, cy + 0.42), P(a, -len * 0.12, cy + 0.42), [co * sg, 0, -si * sg], [0.3, 0.3, 0.3, 0]);
      }
      const mh = len * 1.25, m = P(0, len * 0.12, 0), M = this._use('metal', x, z);
      cyl(M, m[0], cy, m[2], 0.08, 0.05, mh, 5, [0.8, 0.8, 0.82, 0]);
      const bm = P(0, -len * 0.2, 0), bx = (m[0] + bm[0]) / 2, bz = (m[2] + bm[2]) / 2;
      box(M, bx, cy + 1.6, bz, 0.08, 0.1, len * 0.32, yaw, [0.8, 0.8, 0.82, 0]);
      // the furled sail on the boom
      box(G, bx, cy + 1.7, bz, 0.26, 0.26, len * 0.3, yaw, [...lin(0x2c4f6e), 0]);
      this._mast.push([m[0], cy + mh, m[2]]);
    } else {
      const sb = P(0, 0, 0);
      box(G, sb[0], y0 + fb - 0.2, sb[2], B * 0.9, 0.06, 0.3, yaw, C_WOOD);
    }
  }

  // ------------------------------------------------------------ the gallery
  // Cut into the cliff face: the rock wall on the land side, a roof over the road, the sea side
  // an arcade of stone piers and round arches on a low wall. Lit inside as the pass's tunnel
  // (TrackWorld._patchTunnel), dimmer.
  _buildGallery() {
    const c = this.course, P = c.places, g0 = P.gallery, g1 = P.descent;
    const cy = (s) => { c.centre(s, _q); return _q.y; };
    // the land side wall, lined in stone, up to the roof
    this._sweep('conc', -1, g0, g1, (s, ey) => [[6.5, ey - 0.2], [6.5, cy(s) + GAL_ROOF]], C_GAL, 3);
    // the roof: its underside, its top and its outer edge
    this._sweep('conc', 1, g0, g1, (s) => [[7.9, cy(s) + GAL_ROOF], [-10.5, cy(s) + GAL_ROOF]], C_GAL, 3);
    this._sweep('stone', 1, g0, g1, (s) => [[-10.5, cy(s) + GAL_ROOF + 1.1], [8.1, cy(s) + GAL_ROOF + 1.1], [8.1, cy(s) + GAL_ROOF - 0.25], [7.9, cy(s) + GAL_ROOF - 0.25]], C_SAND_STONE, 3);
    // the arcade's wall: a sill at 0.9 m, its outer face down the cliff
    this._sweep('stone', 1, g0, g1, (s, ey) => [[6.5, ey - 0.05], [6.52, ey + 0.9], [7.75, ey + 0.9], [7.78, ey - 16]], C_SAND_STONE, 3);
    // the piers and arches: bays of 9 m
    const n = Math.floor((g1 - g0 - 2) / 9), bay = (g1 - g0 - 2) / n, Rr = (bay - 1.3) / 2;
    for (let k = 0; k <= n; k++) {
      const s = g0 + 1 + k * bay;
      c.toWorld(s, 7.12, _o);
      const ey = this._edgeY(s, 1), top = cy(s) + GAL_ROOF;
      box(this._use('stone', _o.x, _o.z), _o.x, ey + 0.9, _o.z, 1.25, top - ey - 0.9, 1.3, _o.heading, C_SAND_STONE);
      if (k === n) break;
      // the arch over the bay: its two faces (inside at 6.5, outside at 7.75) and its soffit
      const sm = s + bay / 2, spring = top - 0.35 - Rr;
      const G = this._use('stone', _o.x, _o.z), m = 10;
      for (let j = 0; j < m; j++) {
        const a0 = Math.PI * j / m, a1 = Math.PI * (j + 1) / m;
        const s0 = sm - Math.cos(a0) * Rr, s1 = sm - Math.cos(a1) * Rr, y0 = spring + Math.sin(a0) * Rr, y1 = spring + Math.sin(a1) * Rr;
        for (const [lat, nf] of [[6.5, -1], [7.75, 1]]) {
          c.centre(s0, _p);
          const nx = Math.cos(_p.heading) * nf, nz = -Math.sin(_p.heading) * nf;
          quad(G, this._at(s0, lat, y0), this._at(s1, lat, y1), this._at(s1, lat, cy(s1) + GAL_ROOF), this._at(s0, lat, cy(s0) + GAL_ROOF), [nx, 0, nz], C_SAND_STONE);
        }
        quad(G, this._at(s0, 6.5, y0), this._at(s1, 6.5, y1), this._at(s1, 7.75, y1), this._at(s0, 7.75, y0), [0, -1, 0], C_SAND_STONE);
      }
    }
    // the lamp strips under the roof, lit always
    for (let s = g0 + 3; s < g1 - 2; s += 7) {
      for (const lat of [-2.4, 2.4]) {
        c.toWorld(s, lat, _o);
        box(this._use('lit', _o.x, _o.z), _o.x, cy(s) + GAL_ROOF - 0.14, _o.z, 0.28, 0.12, 2.8, _o.heading, [1, 0.88, 0.7, 1]);
      }
    }
    // the mouths: a headwall over each end with the gallery's name board, lamps either side
    for (const [s, dir] of [[g0, 1], [g1, -1]]) {
      c.centre(s, _p);
      const y = _p.y, fy = -Math.sin(_p.heading) * dir, nx = -Math.sin(_p.heading) * dir, nz = -Math.cos(_p.heading) * dir;
      const G = this._use('stone', _p.x, _p.z);
      const at = (lat, yy) => this._at(s, lat, yy);
      quad(G, at(-11, y + GAL_ROOF - 0.3), at(8.3, y + GAL_ROOF - 0.3), at(8.3, y + GAL_ROOF + 3.4), at(-11, y + GAL_ROOF + 3.4), [nx, 0, nz], C_SAND_STONE);
      const S = this._use('sign', _p.x, _p.z), uv = atlasUV(R.tunnelSign), off = -0.06 * dir;
      const sa = (lat, yy) => { c.toWorld(s + off, lat, _o); return [_o.x, yy, _o.z]; };
      const u = dir > 0 ? [uv[2], uv[1], uv[0], uv[3]] : uv;
      quad(S, sa(-5.5, y + GAL_ROOF + 0.9), sa(5.5, y + GAL_ROOF + 0.9), sa(5.5, y + GAL_ROOF + 2.4), sa(-5.5, y + GAL_ROOF + 2.4), [nx, 0, nz], [1, 1, 1, 0], u);
      void fy;
      c.toWorld(s - dir * 3, -8.6, _o);
      this._lamp([_o.x, this._edgeY(s - dir * 3, -1), _o.z], 8.5, 10, 0.8);
    }
  }

  // ------------------------------------------------------------ the viaduct
  // Stone, over the cove: five round arches on tall piers down to the sea bed, abutments into
  // the cliffs at both ends, a cornice and a parapet with lamps.
  _buildBridge() {
    const c = this.course, L = this.land, P = c.places;
    const sA = P.bridge + 6, sB = P.cove - 6, np = 4, pw = 5, n = np + 1, span = (sB - sA - np * pw) / n, a = span / 2;
    const deckY = (s) => { c.centre(s, _q); return _q.y; };
    const ground = (s) => { let g = Infinity; for (const lat of [-7.5, 0, 7.5]) { c.toWorld(s, lat, _o); g = Math.min(g, L.height(_o.x, _o.z)); } return g; };
    const arches = [];
    for (let k = 0; k < n; k++) { const s0 = sA + k * (span + pw), sc = s0 + a; arches.push([s0, s0 + span, sc, deckY(sc) - 2.4 - a]); }
    const yb = (s) => {
      for (const [s0, s1, sc, ys] of arches) if (s >= s0 && s <= s1) { const t = (s - sc) / a; return ys + a * Math.sqrt(Math.max(0, 1 - t * t)); }
      return ground(s) - 3;
    };
    const s0 = P.bridge - 6, s1 = P.cove + 6;
    for (const side of [-1, 1]) {
      // the parapet, the cornice, the face down to the arches (or the ground at the piers and ends)
      this._sweep('stone', side, s0, s1, (s, ey) => [[6.5, ey - 0.05], [6.55, ey + BRIDGE_TOP], [7.2, ey + BRIDGE_TOP], [7.22, ey + 0.1], [7.42, ey + 0.05], [7.42, ey - 0.4], [7.2, ey - 0.45], [7.2, Math.min(ey - 0.5, yb(s))]], C_SAND_STONE, 1.5);
    }
    // the arches' soffits and the piers' ends
    for (const [as0, as1, sc, ys] of arches) {
      let prev = null;
      for (let k = 0; k <= 24; k++) {
        const s = as0 + (as1 - as0) * k / 24, y = yb(s);
        const row = [this._at(s, -7.2, y), this._at(s, 7.2, y)];
        if (prev) quad(this._use('stone', row[0][0], row[0][2]), prev[0], row[0], row[1], prev[1], [0, -1, 0], C_SAND_STONE);
        prev = row;
      }
      for (const [s, f] of [[as0, 1], [as1, -1]]) {
        c.centre(s, _p);
        const g = ground(s) - 3, G = this._use('stone', _p.x, _p.z), fx = Math.sin(_p.heading) * f, fz = Math.cos(_p.heading) * f;
        if (g < ys) quad(G, this._at(s, -7.2, g), this._at(s, 7.2, g), this._at(s, 7.2, ys), this._at(s, -7.2, ys), [fx, 0, fz], C_SAND_STONE);
      }
      void sc;
    }
    // cutwaters at the piers' feet where they stand in the sea
    for (let k = 0; k < np; k++) {
      const s = sA + span + k * (span + pw) + pw / 2, g = ground(s);
      if (g > 1) continue;
      for (const sg of [-1, 1]) {
        c.toWorld(s, sg * 8.2, _o);
        cyl(this._use('stone', _o.x, _o.z), _o.x, g - 2, _o.z, 2.6, 1.6, 3.6 - g, 8, C_SAND_STONE);
      }
    }
    // lamps on the parapet over the piers
    for (let k = -1; k <= np; k++) {
      const s = k < 0 ? sA - 4 : k === np ? sB + 4 : sA + span + k * (span + pw) + pw / 2;
      for (const side of [-1, 1]) {
        if ((k + (side > 0 ? 1 : 0)) % 2) continue;
        c.toWorld(s, side * 6.88, _o);
        this._streetLamp(_o.x, this._edgeY(s, side) + BRIDGE_TOP, _o.z, _o.heading + (side > 0 ? -Math.PI / 2 : Math.PI / 2));
      }
    }
  }

  // ------------------------------------------------------------ the headland
  // The lighthouse on Capo Vela: a white tower on its tip, a red lantern room, the keeper's house,
  // a wall round them. Its beam: _buildBeam.
  _buildHeadland() {
    const c = this.course, L = this.land, P = c.places, s = P.headland + 330;
    let lat = 80;
    for (let l = 420; l > 60; l -= 4) { c.toWorld(s, l, _o); if (L.coastDist(_o.x, _o.z) > 42) { lat = l; break; } }
    c.toWorld(s, lat, _o);
    const x = _o.x, z = _o.z, gy = L.height(x, z), yaw = _o.heading;
    const G = this._use('paint', x, z), W = this._use('glass', x, z), M = this._use('metal', x, z);
    cyl(this._use('stone', x, z), x, gy - 1.5, z, 5.2, 4.8, 3.0, 16, C_SAND_STONE);
    cyl(G, x, gy + 1.4, z, 3.0, 2.3, 19.5, 16, C_WHITE);
    for (const yy of [6, 13]) cyl(G, x, gy + yy, z, 2.83 - yy * 0.035, 2.8 - yy * 0.036 - 0.07, 1.6, 16, C_RED, false);
    cyl(G, x, gy + 20.8, z, 3.1, 3.1, 0.35, 16, C_DARK);
    cyl(M, x, gy + 21.15, z, 3.0, 3.0, 0.9, 16, C_DARK, false);
    cyl(W, x, gy + 21.15, z, 1.75, 1.75, 2.5, 12, [0.95, 0.85, 0.6, 1]);
    cyl(G, x, gy + 23.65, z, 1.95, 0.25, 1.4, 12, C_RED);
    cyl(M, x, gy + 25.0, z, 0.06, 0.02, 1.2, 4, C_DARK);
    this._lighthouse = { x, y: gy + 22.4, z };
    this._lamps.push({ x, y: gy + 3, z, r: 14, w: 0.6 });
    // the keeper's house toward the road, and a wall round the compound
    const hp = this._at(s, lat - 16);
    const [lo, hi] = this._footing(hp[0], hp[2], 9, 13, yaw);
    this._house({ x: hp[0], z: hp[2], y: lo, w: 9, d: 13, yaw: yaw + Math.PI, floors: 2, plinth: hi - lo + 0.25, seed: 0.31, col: C_WHITE, roof: 0 });
    for (let k = 0; k < 28; k++) {
      const a0 = k / 28 * TWO_PI, a1 = (k + 1) / 28 * TWO_PI, rr = 26;
      const p0 = [x + Math.cos(a0) * rr, 0, z + Math.sin(a0) * rr], p1 = [x + Math.cos(a1) * rr, 0, z + Math.sin(a1) * rr];
      const h0 = L.height(p0[0], p0[2]), h1 = L.height(p1[0], p1[2]);
      if (L.coastDist((p0[0] + p1[0]) / 2, (p0[2] + p1[2]) / 2) < 4) continue;
      const Gs = this._use('stone', p0[0], p0[2]);
      quad(Gs, [p0[0], h0 - 0.4, p0[2]], [p1[0], h1 - 0.4, p1[2]], [p1[0], h1 + 1.0, p1[2]], [p0[0], h0 + 1.0, p0[2]], [Math.cos(a0), 0, Math.sin(a0)], C_WHITE);
      quad(Gs, [p0[0], h0 - 0.4, p0[2]], [p1[0], h1 - 0.4, p1[2]], [p1[0], h1 + 1.0, p1[2]], [p0[0], h0 + 1.0, p0[2]], [-Math.cos(a0), 0, -Math.sin(a0)], C_WHITE);
    }
    // a lay-by on the road's land side across from it, with a lamp
    void lo;
  }

  // ------------------------------------------------------------ the beach
  // The promenade's wall and pavement are the barrier (kind 3); below it a sea wall to the sand,
  // beach huts in a row, parasols, a lifeguard's tower, lamps along the promenade.
  _buildBeach() {
    const c = this.course, L = this.land, P = c.places, r = lcg(8181), b0 = P.beach - 40, b1 = c.length;
    this._sweep('stone', 1, b0, b1, (s, ey) => [[9.3, ey - 0.4], [9.45, ey - 7]], C_SAND_STONE, 4);
    for (let s = b0 + 10; s < b1 - 5; s += 30) {
      c.toWorld(s, 8.6, _o);
      this._streetLamp(_o.x, this._edgeY(s, 1) + 0.08, _o.z, _o.heading - Math.PI / 2);
    }
    // huts: a row on the sand behind the promenade, each its own colour
    const hutC = [0x2c6e9a, 0xd9b23a, 0xb3362a, 0x3d8a6a, 0xeeeae0, 0xe6a98c].map((h) => [...lin(h), 0]);
    for (let s = P.beach + 80, k = 0; s < P.beach + 380; s += 6.5, k++) {
      c.toWorld(s, 19, _o);
      const gy = L.height(_o.x, _o.z);
      if (gy < 0.6) continue;
      const G = this._use('paint', _o.x, _o.z), col = hutC[k % hutC.length], yaw = _o.heading;
      const co = Math.cos(yaw), si = Math.sin(yaw), x = _o.x, z = _o.z, Pp = (a, b, y) => [x + a * co + b * si, y, z - a * si + b * co];
      box(G, x, gy - 0.4, z, 3.0, 0.6, 3.6, yaw, C_WOOD);
      box(G, x, gy + 0.2, z, 2.4, 2.3, 2.6, yaw, col);
      quad(G, Pp(-1.5, -1.5, gy + 2.4), Pp(0, -1.5, gy + 3.2), Pp(0, 1.5, gy + 3.2), Pp(-1.5, 1.5, gy + 2.4), [-co, 1, si], C_WHITE);
      quad(G, Pp(1.5, -1.5, gy + 2.4), Pp(0, -1.5, gy + 3.2), Pp(0, 1.5, gy + 3.2), Pp(1.5, 1.5, gy + 2.4), [co, 1, -si], C_WHITE);
      quad(G, Pp(1.22, -0.6, gy + 0.3), Pp(1.22, 0.6, gy + 0.3), Pp(1.22, 0.6, gy + 2.1), Pp(1.22, -0.6, gy + 2.1), [co, 0, -si], C_WHITE);
    }
    // parasols in rows nearer the water
    const para = [0xd9b23a, 0x2c6e9a, 0xb3362a, 0xeeeae0, 0x3d8a6a].map((h) => [...lin(h), 0]);
    for (let s = P.beach + 60; s < b1 - 120; s += 9) {
      for (const lat of [34, 44, 54]) {
        if (r() < 0.25) continue;
        c.toWorld(s + (r() - 0.5) * 3, lat + (r() - 0.5) * 3, _o);
        const gy = L.height(_o.x, _o.z);
        if (gy < 0.4) continue;
        const G = this._use('paint', _o.x, _o.z);
        cyl(G, _o.x, gy - 0.2, _o.z, 0.03, 0.03, 2.4, 4, C_WHITE, false);
        cyl(G, _o.x, gy + 1.75, _o.z, 1.3, 0.05, 0.55, 8, para[(r() * para.length) | 0]);
        if (r() < 0.6) box(G, _o.x + 1.2, gy, _o.z + 0.4, 0.7, 0.3, 1.9, _o.heading + 0.2, C_WHITE);
      }
    }
    // the lifeguard's tower
    for (const s of [P.beach + 230, P.beach + 560]) {
      c.toWorld(s, 62, _o);
      const gy = L.height(_o.x, _o.z), G = this._use('paint', _o.x, _o.z);
      for (const [dx, dz] of [[-0.8, -0.8], [0.8, -0.8], [0.8, 0.8], [-0.8, 0.8]]) cyl(G, _o.x + dx, gy - 0.3, _o.z + dz, 0.07, 0.07, 2.6, 5, C_WHITE, false);
      box(G, _o.x, gy + 2.3, _o.z, 2.0, 0.15, 2.0, _o.heading, C_WOOD);
      box(G, _o.x, gy + 2.45, _o.z, 0.9, 0.5, 0.6, _o.heading, C_RED);
      cyl(G, _o.x, gy + 2.45, _o.z, 0.05, 0.05, 2.6, 4, C_WHITE, false);
      box(G, _o.x, gy + 4.6, _o.z + 0.4, 0.04, 0.6, 0.9, _o.heading, C_RED);
    }
  }

  // the road's two ends: a wall of tyres and red-and-white blocks across it
  _buildEnds() {
    const c = this.course;
    for (const [s, f] of [[0.6, 1], [c.length - 0.6, -1]]) {
      for (let lat = -6.2; lat <= 6.2; lat += 1.55) {
        c.toWorld(s, lat, _o);
        const G = this._use('paint', _o.x, _o.z), k = Math.round((lat + 6.2) / 1.55);
        box(G, _o.x, _o.y - 0.05, _o.z, 1.5, 0.85, 0.6, _o.heading, k % 2 ? C_RED : C_WHITE);
        c.toWorld(s + f * 1.0, lat, _o);
        for (let h = 0; h < 3; h++) cyl(G, _o.x, _o.y + h * 0.27, _o.z, 0.4, 0.4, 0.25, 9, [0.11, 0.11, 0.12, 0], h === 2);
      }
    }
  }

  // ------------------------------------------------------------ the sea
  // A disc of rings round the camera at the sheet's height (-DS), to past the camera's far plane
  // (the haze takes its edge).
  _buildSea() {
    const radii = [0, 30, 80, 160, 300, 520, 850, 1300, 1900, 2700, 3700, 4800], seg = 72;
    const pos = [], nrm = [], idx = [];
    pos.push(0, 0, 0); nrm.push(0, 1, 0);
    for (let i = 1; i < radii.length; i++) for (let k = 0; k < seg; k++) {
      const a = k / seg * TWO_PI;
      pos.push(Math.cos(a) * radii[i], 0, Math.sin(a) * radii[i]); nrm.push(0, 1, 0);
    }
    for (let k = 0; k < seg; k++) idx.push(0, 1 + (k + 1) % seg, 1 + k);
    for (let i = 1; i < radii.length - 1; i++) for (let k = 0; k < seg; k++) {
      const a = 1 + (i - 1) * seg + k, b = 1 + (i - 1) * seg + (k + 1) % seg, d = a + seg, e = b + seg;
      idx.push(a, b, e, a, e, d);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(pos.length / 3 * 2), 2));
    g.setIndex(idx);
    const m = new THREE.Mesh(g, this._mat.sea);
    m.frustumCulled = false; m.matrixAutoUpdate = false; m.receiveShadow = true; m.name = 'coast-sea';
    m.position.set(0, -SEA.DS, 0); m.updateMatrix();
    this.group.add(m);
    this._sea = m;
    // the harbour's basin, where the sea lies calm
    const M = this.land.mole, cx = M.reduce((a, p) => a + p[0], 0) / M.length, cz = M.reduce((a, p) => a + p[1], 0) / M.length;
    this._mat.sea.userData.uCalm.value.set(cx, cz, 240);
    this._stats.triangles += idx.length / 3;
  }

  // The lighthouse's beam: two long cones of light turning, each two crossed planes added onto
  // what lies behind; a flash at the lantern when one swings past the camera. And the harbour
  // light's red flash.
  _buildBeam() {
    const H = this._lighthouse;
    if (!H) return;
    const pos = [], uv = [], idx = [], Dn = 520, w0 = 0.6, w1 = 30;
    for (const dir of [0, Math.PI]) for (const pl of [0, 1]) {
      const n = pos.length / 3, c = Math.cos(dir), s = Math.sin(dir);
      // along local +x turned by dir: across in z (pl 0) or in y (pl 1), tilted down a little
      const pt = (along, across) => {
        const y = -along * 0.035 + (pl ? across : 0), zz = pl ? 0 : across;
        return [along * c - zz * s, y, along * s + zz * c];
      };
      for (const [al, ac, u, v] of [[0, -w0, 0, 0], [0, w0, 1, 0], [Dn, w1, 1, 1], [Dn, -w1, 0, 1]]) { pos.push(...pt(al, ac)); uv.push(u, v); }
      idx.push(n, n + 1, n + 2, n, n + 2, n + 3);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(idx);
    g.computeVertexNormals();       // each quad its own plane's normal (the shader fades it edge on)
    const mesh = new THREE.Mesh(g, this._mat.beam);
    mesh.position.set(H.x, H.y, H.z); mesh.frustumCulled = false; mesh.renderOrder = 6; mesh.matrixAutoUpdate = false; mesh.visible = false;
    mesh.updateMatrix();
    this.group.add(mesh);
    const glowMesh = (p, size, col, k) => {
      const G = new Geo();
      sprite(G, p[0], p[1], p[2], size, col[0], col[1], col[2], k);
      const mat = this._mat.glow.clone();
      mat.uniforms.map.value = this._tex.glow;
      const m = new THREE.Mesh(toGeometry(G), mat);
      m.geometry.boundingSphere.radius += 20;
      m.renderOrder = 5; m.matrixAutoUpdate = false; m.visible = false;
      this.group.add(m);
      return m;
    };
    const flash = glowMesh([H.x, H.y, H.z], 7, [1, 0.92, 0.75], 0.012);
    const hl = this._harbourLight || [H.x, H.y, H.z];
    const blink = glowMesh(hl, 2.6, [1, 0.18, 0.12], 0.006);
    this._mat.flash = flash.material; this._mat.blink = blink.material;
    this._beam = { mesh, flash, blink, flashMat: flash.material, blinkMat: blink.material, x: H.x, z: H.z };
    // masthead lights: small white glows on the boats' masts, with the lamps' glows
    if (this._mast && this._mast.length) {
      const G = new Geo();
      for (const m of this._mast) sprite(G, m[0], m[1], m[2], 0.7, 1, 0.95, 0.85, 0.002);
      const mm = new THREE.Mesh(toGeometry(G), this._mat.glow);
      mm.geometry.boundingSphere.radius += 10; mm.renderOrder = 5; mm.matrixAutoUpdate = false;
      this.group.add(mm);
      (this._glowMeshes || (this._glowMeshes = [])).push(mm);
    }
  }

  // ------------------------------------------------------------ the coast zone's kit
  // Where the kit's pieces go (worked out at the build, drawn when the kit arrives):
  // [name, x, y, z, yaw, sx, sy, sz, cls, d] with cls 0 rock, 1 plant, 2 small plant (off on low)
  // and d the distance from the road (the far level past a piece's own reach).
  _planKit() {
    const c = this.course, L = this.land, P = c.places, out = [], C = L.coast, r = lcg(3131);
    const roadD = (x, z) => L.roadDist(x, z);
    const put = (name, x, y, z, yaw, sx, sy, sz, cls) => out.push([name, x, y, z, yaw, sx, sy, sz, cls, roadD(x, z)]);
    const sheet = -SEA.DS;
    // the coastline's points near the course (each 4 m: [x, z, K, bw, rock, dp, nx, nz])
    const nearC = [];
    for (let i = 0; i < C.length; i++) { const p = C[i]; if (roadD(p[0], p[1]) < 900) nearC.push(i); }
    const harbourish = (x, z) => { const ns = L.nearS(x, z); return ns >= 0 && ns < QUAY[1] + 120 && roadD(x, z) < 400; };
    // 1. rocks at the cliffs' feet: surf-washed boulders just off the shore, more on the beach
    for (const i of nearC) {
      if (i % 6) continue;
      const p = C[i], rock = p[4];
      if (rock < 0.5 || r() > 0.7) continue;
      const off = -2 + r() * 12, x = p[0] + p[6] * off, z = p[1] + p[7] * off;
      if (harbourish(x, z)) continue;
      const g = L.height(x, z);
      if (g > 1.2) continue;
      const s = 1.2 + 2.4 * r(), nm = ['surf_a', 'surf_b', 'surf_c'][(r() * 3) | 0];
      put(nm, x, Math.min(g, sheet) - 0.3 * s, z, r() * TWO_PI, s, s * (0.8 + 0.5 * r()), s, 0);
      if (r() < 0.5) {
        const o2 = -3 - r() * 4, x2 = p[0] + p[6] * o2, z2 = p[1] + p[7] * o2, g2 = L.height(x2, z2), s2 = 0.8 + 1.8 * r();
        if (g2 < 6 && g2 > -0.5) put(r() < 0.5 ? 'boulder_a' : 'boulder_b', x2, g2 - 0.25 * s2, z2, r() * TWO_PI, s2, s2, s2, 0);
      }
    }
    // 2. stacks and an arch offshore
    const stacks = ['stack_a', 'stack_b', 'stack_c', 'arch_a'], reach = [11, 17, 15, 26];
    for (const i of nearC) {
      if (i % 30) continue;
      const p = C[i];
      if (p[4] < 0.7 || r() > 0.42) continue;
      const pc = r() < 0.12 ? 3 : (r() * 3) | 0, s = 0.75 + 0.6 * r(), off = 30 + reach[pc] * s + 220 * Math.pow(r(), 1.6);
      const x = p[0] + p[6] * off, z = p[1] + p[7] * off;
      if (harbourish(x, z)) continue;
      let ok = true;
      for (const [a, b] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) if (L.height(x + a * reach[pc] * s, z + b * reach[pc] * s) > sheet - 1.5) ok = false;
      if (!ok || out.some((q) => q[8] === 0 && q[0].startsWith('stack') && Math.hypot(q[1] - x, q[3] - z) < 60)) continue;
      put(stacks[pc], x, sheet - 8 * s, z, r() * TWO_PI, s, s * (0.85 + 0.4 * r()), s, 0);
      for (let b = 0; b < 3; b++) {
        const bx = x + (r() - 0.5) * 60, bz = z + (r() - 0.5) * 60, s2 = 1.2 + 2 * r();
        if (L.height(bx, bz) < sheet - 1.5) put(['surf_a', 'surf_b', 'surf_c'][b], bx, sheet - 0.35 * s2, bz, r() * TWO_PI, s2, s2, s2, 0);
      }
    }
    // 3. islands far out
    for (const [s, off, sc, nm] of [[P.cliffs + 300, 2300, 0.8, 'isle_a'], [P.headland + 330, 2600, 0.95, 'isle_b'], [P.descent + 400, 1700, 0.55, 'isle_a'], [P.beach + 200, 2900, 0.85, 'isle_b'], [P.cliffs + 1200, 3300, 0.7, 'isle_b']]) {
      c.toWorld(s, off, _o);
      put(nm, _o.x, sheet - 6 * sc, _o.z, hash01(_o.x, _o.z, 5) * TWO_PI, sc, sc * (1.5 + 0.6 * hash01(_o.x, _o.z, 6)), sc, 0);
    }
    // 4. plants: grass tufts and heath along the verges, cypresses and umbrella pines on the land
    const E = c.extent, step = 7;
    for (let z = E.z0 - 300; z < E.z1 + 300; z += step) for (let x = E.x0 - 300; x < E.x1 + 300; x += step) {
      const jx = x + (r() - 0.5) * step * 0.9, jz = z + (r() - 0.5) * step * 0.9, d = L.nearRoad(jx, jz);
      if (d < 10.5 || d > 260) { r(); r(); r(); continue; }
      const far = d > 60;
      if (far && ((Math.floor(x / step) + Math.floor(z / step)) & 1)) { r(); r(); r(); continue; }
      const h = L.surface(jx, jz);
      const e = 3, hx = L.surface(jx + e, jz) - h, hz = L.surface(jx, jz + e) - h, slope = 1 - 1 / Math.hypot(hx / e, 1, hz / e);
      const u = r(), v = r(), w = r();
      if (h < 3.2 || slope > 0.55 || L.coastDist(jx, jz) < 5) continue;
      if (this._houses.some((q) => Math.abs(q.x - jx) < q.w + 3 && Math.abs(q.z - jz) < q.w + 3)) continue;
      const ns = L.nearS(jx, jz);
      const town = ns >= 0 && ns < QUAY[1] + 60 && d < 140;
      const scrub = smooth(0.42, 0.66, fbm(jx / 90, jz / 90, 3, 31) * 0.8 + fbm(jx / 23, jz / 23, 2, 32) * 0.3);
      if (!far) {
        if (town) continue;
        // near the road: tufts and heath in the scrub's clumps, the odd cypress
        if (u < 0.08 + 0.22 * scrub) {
          const s = 0.7 + 0.7 * v;
          if (w < 0.55) put('tuft_a', jx, h - 0.05, jz, v * TWO_PI, s, s, s, 2);
          else put(w < 0.8 ? 'heath_a' : 'heath_b', jx, h - 0.1, jz, v * TWO_PI, s * 1.1, s * 0.9, s, 2);
        } else if (u > 0.985 && d > 16) {
          const s = 0.85 + 0.35 * v;
          put(w < 0.75 ? (w < 0.4 ? 'cypress_a' : 'cypress_b') : 'pine_a', jx, h - 0.3, jz, w * TWO_PI, s, s * (0.9 + 0.3 * v), s, 1);
        }
      } else {
        // beyond: heath and trees in the scrub's clumps, cypresses more than pines
        const pt = 0.004 + 0.06 * scrub * scrub * scrub, ph = 0.02 + 0.1 * scrub;
        const s = 0.8 + 0.5 * v;
        if (u < pt) put(w < 0.88 ? (w < 0.5 ? 'cypress_a' : 'cypress_b') : 'pine_a', jx, h - 0.3, jz, w * TWO_PI, s, s * (0.9 + 0.3 * v), s, 1);
        else if (u < pt + ph) put(w < 0.5 ? 'heath_a' : 'heath_b', jx, h - 0.1, jz, v * TWO_PI, s * 1.4, s, s * 1.4, 1);
      }
    }
    // a line of cypresses along the climb out of the town, and pines behind the beach
    for (let s = P.climb - 120; s < P.climb + 60; s += 11) { c.toWorld(s, -13.5, _o); put('cypress_a', _o.x, L.height(_o.x, _o.z) - 0.3, _o.z, s, 1.05, 1.15, 1.05, 1); }
    for (let s = P.beach + 20; s < c.length - 20; s += 14 + 10 * r()) {
      c.toWorld(s, -(14 + 10 * r()), _o);
      const x = _o.x, z = _o.z;
      if (this._houses.some((q) => Math.hypot(q.x - x, q.z - z) < q.w)) continue;
      put('pine_a', x, L.height(x, z) - 0.3, z, r() * TWO_PI, 1.1 + 0.3 * r(), 1.1 + 0.4 * r(), 1.1 + 0.3 * r(), 1);
    }
    return out;
  }

  _loadCoastKit() {
    const K = this._kit;
    K.state = 1;
    setTimeout(() => {
      if (this._disposed) return;
      modelLoader().loadAsync(new URL('../assets/env/zones/coast/kit.glb', import.meta.url).href).then((gltf) => {
        if (this._disposed) return;
        plainFloats(gltf.scene);
        this._buildKit(gltf.scene);
        K.state = 2;
      }).catch((e) => { K.state = -1; console.warn('[coast] kit not loaded', e); });
    }, 900);
  }

  // The kit's pieces merged into the squares of ground: rock and plants, each its own material;
  // the near level within a piece's reach of the road, its far level beyond.
  _buildKit(root) {
    root.updateMatrixWorld(true);
    const pieces = {};
    for (const node of root.children) {
      const inv = new THREE.Matrix4().copy(node.matrixWorld).invert(), p = [], n = [], col = [], idx = [];
      const nm3 = new THREE.Matrix3();
      node.traverse((o) => {
        if (!o.isMesh) return;
        const g = o.geometry, M = new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld);
        nm3.getNormalMatrix(M);
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        const groups = g.groups.length ? g.groups : [{ start: 0, count: g.index ? g.index.count : g.attributes.position.count, materialIndex: 0 }];
        const P = g.attributes.position, N = g.attributes.normal, Cc = g.attributes.color, I = g.index;
        const v = new THREE.Vector3(), w = new THREE.Vector3();
        for (const gr of groups) {
          const mt = mats[gr.materialIndex] || mats[0], mc = mt.color || new THREE.Color(1, 1, 1);
          const base = p.length / 3, map = new Map();
          for (let k = gr.start; k < gr.start + gr.count; k++) {
            const vi = I ? I.getX(k) : k;
            let j = map.get(vi);
            if (j === undefined) {
              j = base + map.size; map.set(vi, j);
              v.fromBufferAttribute(P, vi).applyMatrix4(M); p.push(v.x, v.y, v.z);
              w.fromBufferAttribute(N, vi).applyMatrix3(nm3).normalize(); n.push(w.x, w.y, w.z);
              const cr = Cc ? Cc.getX(vi) : 1, cg = Cc ? Cc.getY(vi) : 1, cb = Cc ? Cc.getZ(vi) : 1;
              col.push(mc.r * cr, mc.g * cg, mc.b * cb);
            }
            idx.push(j);
          }
        }
      });
      if (p.length) pieces[node.name] = { p, n, c: col, i: idx };
    }
    const reach = { tuft_a: 16, heath_a: 18, heath_b: 18, cypress_a: 60, cypress_b: 60, pine_a: 70, surf_a: 70, surf_b: 70, surf_c: 70, boulder_a: 50, boulder_b: 50, stack_a: 320, stack_b: 320, stack_c: 260, arch_a: 400 };
    const geos = {};
    for (const [name, x, y, z, yaw, sx, sy, sz, cls, d] of this._kit.plan) {
      const far = d > (reach[name] ?? 1e9);
      const pc = (far && pieces[name + '_lod1']) || pieces[name];
      if (!pc) continue;
      const key = (cls === 0 ? 'krock' : cls === 1 ? 'kplant' : 'kplantD') + ':' + Math.floor(x / CHUNK) + ':' + Math.floor(z / CHUNK);
      const G = geos[key] || (geos[key] = Object.assign(new Geo(), { mat: cls === 0 ? 'krock' : 'kplant', detail: cls === 2 }));
      const co = Math.cos(yaw), si = Math.sin(yaw), b = G.nv;
      const P = pc.p, N = pc.n, C = pc.c;
      for (let k = 0; k < P.length; k += 3) {
        const px = P[k] * sx, py = P[k + 1] * sy, pz = P[k + 2] * sz;
        let nx = N[k] / sx, ny = N[k + 1] / sy, nz = N[k + 2] / sz;
        const nl = Math.hypot(nx, ny, nz) || 1; nx /= nl; ny /= nl; nz /= nl;
        G.v(x + px * co + pz * si, y + py, z - px * si + pz * co, nx * co + nz * si, ny, -nx * si + nz * co, C[k], C[k + 1], C[k + 2], 0, 0, 0);
      }
      for (const j of pc.i) G.i.push(b + j);
    }
    for (const key in geos) {
      const G = geos[key], geo = toGeometry(G);
      if (!geo) continue;
      const m = new THREE.Mesh(geo, this._mat[G.mat]);
      m.matrixAutoUpdate = false; m.receiveShadow = true; m.castShadow = G.mat === 'krock' ? false : true;
      m.name = 'coast-' + key; m.userData.detail = G.detail;
      if (G.detail) m.visible = this._q.plants;
      this.group.add(m);
      this._kit.meshes.push(m); this._meshes.push(m);
      this._stats.triangles += G.i.length / 3;
      const kk = key.split(':')[0], ks = this._stats.kit || (this._stats.kit = {});
      ks[kk] = (ks[kk] || 0) + G.i.length / 3;
    }
    this._stats.meshes = this._meshes.length;
  }
}
