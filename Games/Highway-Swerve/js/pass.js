// PassWorld: the mountain pass of the time trials, the third venue beside the endless highway
// (world.js) and the oval (oval.js). The course itself (track space, routes) is passcourse.js;
// the ground round it is passland.js; the materials passmats.js; the time-attack dressing that
// follows the route (gantries, arches, screens, chevrons) passdress.js; what every time-trial
// venue shares (the track-space API, the road, verge, barriers, trackside, ground mesh, kits,
// lamps and the per-frame update) trackkit.js's TrackWorld, which this extends.
//
// Track space as on the oval: the venue reports curvature(s), banking(s) and grade(s) to the
// physics and toWorld(s, lat) to the renderer; centerX, height and heading are 0 in track space.
// A route is driven in one direction (setRoute): driven from the lake, the same road is mirrored
// into its own track space (PassTrack), so s always runs the way the car is going.
//
// Rendering: the whole venue is built once at construction into merged meshes per material,
// split into squares of ground (CHUNK m; the far land in FAR_CHUNK squares) so frustum culling
// has something to work with. Night lighting is baked into shaders and additive sprites, as on
// the oval: the lamps' pools are a shader term for the NLP lamps nearest the car, and there are
// no real lights. Three kits are fetched a moment after the build: the highway's scanned asphalt
// (ovalkit.js), the open-country zones' photo sets for the ground (envkit.js loadZoneTex), and the
// forest zone's tree kit (trees.js). Until they are in, procedural surfaces and no trees stand in;
// on 'low' the photo sets are never asked for.

import * as THREE from 'three';
import { PassCourse, PassTrack, PASS_LANES, PASS_LANE_W, PASS_WALL } from './passcourse.js';
import { PassLand, SQUARE, fbm } from './passland.js';
import { noiseTexture } from './sky.js';
import { TreeKit, TreeList, TREE_STRIDE } from './trees.js';
import { sharedUniforms, makeMaterials, makeAtlas, makeGlow, makeWaterNormal, R, atlasUV, pvPatch } from './passmats.js';
import { PassDress } from './passdress.js';
import { quad, box, cyl, lin } from './passgeo.js';
import { TrackWorld, smooth, lcg, hash01 } from './trackkit.js';

const ZONE = Object.freeze({ id: 'pass', tunnel: false, index: 0, start: -Infinity, end: Infinity });
const ZONE_TUNNEL = Object.freeze({ id: 'pass', tunnel: true, index: 0, start: -Infinity, end: Infinity });
const QUALITY = {
  // trees: the share of the plants near the road kept; wood: the distance the woods beyond are
  // drawn to, thinning out from thin (the land's own canopy colour carries on past them)
  low:    { view: 1100, trees: 0.45, wood: 420, thin: 170 },
  medium: { view: 1500, trees: 0.75, wood: 650, thin: 240 },
  high:   { view: 1900, trees: 1, wood: 800, thin: 250 },
};
// tree levels of detail (as trees.js TREE_LOD: [LOD0 tree, LOD0 shrub, LOD1 tree, LOD1 shrub] m)
const PASS_TREE_LOD = { low: [22, 14, 60, 14], medium: [32, 20, 85, 20], high: [45, 28, 100, 28] };
const TUBE_H = 5.2, TUBE_CROWN = 7.4;           // tunnel: wall height, crown of the vault over the road
const TWO_PI = Math.PI * 2;

const C_TUNNEL = [...lin(0xa8a59c), 1];

const _o = { x: 0, y: 0, z: 0, heading: 0, bank: 0, grade: 0 };
const _p = { x: 0, y: 0, z: 0, heading: 0, bank: 0, grade: 0 };
const _cam = new THREE.Vector3();

// ---------------------------------------------------------------- PassWorld
export class PassWorld extends TrackWorld {
  constructor({ scene, quality = 'high' }) {
    super();
    const t0 = performance.now();
    this.zoneId = 'pass';
    // the night air over the valley: a village's lamps and the moon, no city's orange (sky.js glow)
    this.skyGlow = { tint: 0x1e2430, k: 0.8 };
    this._qualities = QUALITY;
    this._fixedKinds = new Set([4, 5, 6]);
    this.scene = scene;
    this.course = new PassCourse();
    this.laneCount = PASS_LANES;
    this.laneWidth = PASS_LANE_W;
    this.wallOffset = PASS_WALL;
    this.length = this.course.length;
    this.ends = { min: 0, max: this.course.length };     // the road stops here (the physics' end walls)
    this.startS = 0;
    this.track = new PassTrack(this.course, 1);
    this.wet = 0; this.rain = 0; this._time = 0;
    this.quality = 'high'; this._q = QUALITY.high; this._night = 0;
    this.group = new THREE.Group();
    this.group.matrixAutoUpdate = false;
    scene.add(this.group);

    this._tex = { noise: noiseTexture(), atlas: makeAtlas(), glow: makeGlow(), waterN: makeWaterNormal() };
    this._shared = sharedUniforms(this._tex.noise);
    this._shared.uTun = { value: new THREE.Vector2(0, 0) };
    this._shared.uTunL = { value: new THREE.Color(1.0, 0.86, 0.66).multiplyScalar(0.55) };
    this._mat = makeMaterials(this._tex, this._shared);
    this._patchTunnel();
    this._geos = {};
    this._meshes = [];
    this._lamps = [];                 // { x, y, z, r, w }: pools of light after dark
    this._stats = { buildMs: 0, landMs: 0, meshes: 0, triangles: 0 };

    const tl = performance.now();
    this.land = new PassLand(this.course);
    this._stats.landMs = performance.now() - tl;
    const P = this.course.places;
    this.tunnelSpan = [P.tunnel, P.ridge];          // passdress.js: the stretch under a roof
    this._shared.uTun.value.set(P.tunnel, P.ridge);
    this._classify();
    this._buildLand();
    this._buildRoad();
    this._buildBarriers();
    this._buildTunnel();
    this._buildWater();
    this._buildVillage();
    this._buildViewpoint();
    this._buildTrackside();
    this._finishMeshes();
    this.dress = new PassDress(this);
    this._plants = this._plantTrees();
    this._stats.buildMs = performance.now() - t0;
    this._kitState = 0; this._zoneState = 0; this._treeState = 0;
    this.setQuality(quality);
  }

  zoneAt(s) {
    const p = this.course.places, cs = this.track.dir > 0 ? s : this.length - s;
    return cs > p.tunnel && cs < p.ridge ? ZONE_TUNNEL : ZONE;
  }

  // ------------------------------------------------------------ hooks (trackkit.js)
  // Beyond the barrier: as the base, and the switchbacks' hill side a retaining wall, the village
  // a low stone wall (3), the tunnel (4), the square's edge open with bollards (6).
  _kindAt(s, side, rel, kc) {
    const P = this.course.places;
    let kind = rel > 4.5 ? 2 : rel > 1.6 ? 1 : 0;
    if (s > P.switchbacks + 40 && s < P.tunnelApproach && rel > 1.2) kind = 2;
    if (Math.abs(kc) > 1 / 30 && Math.sign(kc) !== side) kind = 5;
    if (s < P.river - 70) kind = 3;
    if (s > P.tunnel - 0.5 && s < P.ridge + 0.5) kind = 4;
    if (side > 0 && s > SQUARE[0] + 2 && s < SQUARE[1] - 2) kind = 6;
    return kind;
  }
  _barrier(side, s0, s1, kind) { if (kind === 6) this._bollards(side, s0, s1); }
  _groundTint(x, z, h, slope, d, out) {
    const L = this.land;
    out[0] = this._forest(x, z, h, slope, d);
    let damp = 0;
    const r = L.riverAt(x, z);
    if (r) damp = Math.max(damp, 1 - smooth(6, 16, r.d));
    const ld = L.lakeDist(x, z);
    if (ld < 20) damp = Math.max(damp, 1 - smooth(4, 20, ld));
    out[1] = damp;
  }
  _unmarked(s) { const P = this.course.places; return s < P.river - 60 || (s > P.tunnel - 2 && s < P.ridge + 2); }
  _noVerge(s) { const P = this.course.places; return s > P.tunnel - 0.6 && s < P.ridge + 0.6; }
  _skipApex(s) { const P = this.course.places; return s > P.tunnel - 20 && s < P.ridge + 20; }
  _straightBanners(r) {
    const P = this.course.places;
    for (const s of [P.river + 120, P.river + 380, P.sweepers + 280, P.ridge + 260, P.lake + 60, P.lake + 300]) this._banner(r() < 0.5 ? 1 : -1, s, (r() * 8) | 0);
  }
  _qualityExtra(qi) {
    if (this._treeMats) for (const mt of this._treeMats.all) if (mt.defines && mt.defines.PV_Q !== undefined && mt.defines.PV_Q !== qi) { mt.defines.PV_Q = qi; mt.needsUpdate = true; }
    this._treeQuality();
    this._treeSig = (this._treeSig || 0) + 1;
    this._treeTier();
    if (this._treeState === 0) this._loadTrees();
  }
  _updateExtra(dt, focus) { this._updateTrees(focus); }
  _disposeExtra() {
    if (this._treeKit) this._treeKit.dispose();
    if (this._treeMats) for (const m of this._treeMats.all) m.dispose();
  }

  // ------------------------------------------------------------ the land
  // Forest cover at (x, z), 0..1, from height, slope and a patchy noise (meadows and clearings).
  _forest(x, z, h, slope, d) {
    if (h > 900) return 0;
    const n = fbm(x / 260, z / 260, 3, 71), n2 = fbm(x / 70, z / 70, 2, 72);
    let f = smooth(0.4, 0.55, n * 0.75 + n2 * 0.35);
    f *= 1 - smooth(720, 900, h + (n2 - 0.5) * 120);
    f *= 1 - smooth(0.55, 0.85, slope);
    f *= smooth(14, 26, d);
    const r = this.land.riverAt(x, z);
    if (r && r.d < 18) f *= smooth(10, 18, r.d);
    { const ld = this.land.lakeDist(x, z); if (ld < 90) f *= smooth(10, 90, ld); }
    // the village's fields and the meadow round the start
    const vd = Math.hypot(x - this._vx, z - this._vz);
    f *= smooth(260, 420, vd);
    return f;
  }
  _buildLand() {
    const o = {};
    this.course.centre(160, o); this._vx = o.x; this._vz = o.z;
    super._buildLand();
  }

  // the square's edge: bollards, open to the street
  _bollards(side, s0, s1) {
    const c = this.course;
    for (let s = s0 + 1; s < s1; s += 2.5) {
      c.toWorld(s, side * 6.85, _o);
      const G = this._use('paint', _o.x, _o.z);
      cyl(G, _o.x, this.land.square.y - 0.1, _o.z, 0.11, 0.1, 0.95, 8, [...lin(0x2a2c2e), 0]);
    }
  }

  // ------------------------------------------------------------ the tunnel (its lighting: TrackWorld._patchTunnel)
  _buildTunnel() {
    const c = this.course, P = c.places, s0 = P.tunnel, s1 = P.ridge;
    // the tube: walls up to TUBE_H, a vault to TUBE_CROWN, in concrete lit by the strips
    const prof = [[6.5, -0.2], [6.5, TUBE_H]];
    for (let k = 1; k <= 6; k++) { const a = k / 6 * Math.PI / 2; prof.push([6.5 * Math.cos(a), TUBE_H + (TUBE_CROWN - TUBE_H) * Math.sin(a)]); }
    for (const side of [-1, 1]) this._strip('conc', side, s0, s1, prof, C_TUNNEL, { step: 3, closeEnds: false });
    // the top outside: a lid over the hole the land leaves for the tube, in the land's rock
    const S = this._samples(s0, s1, 4);
    let prev = null;
    for (const s of S) {
      c.centre(s, _p);
      const row = [];
      for (const lat of [-14, 0, 14]) {
        c.toWorld(s, lat, _o);
        const h = Math.max(this.land.height(_o.x, _o.z), _p.y + TUBE_CROWN + 0.6) - 0.15;
        const G = this._use('land', _o.x, _o.z);
        row.push([G, G.v(_o.x, h, _o.z, 0, 1, 0, 0, 0, 1, 1, _o.x, _o.z)]);
      }
      if (prev && prev[0][0] === row[0][0] && prev[2][0] === row[2][0] && prev[1][0] === row[1][0]) {
        const G = row[0][0];
        for (let k = 0; k < 2; k++) G.i.push(prev[k][1], row[k][1], row[k + 1][1], prev[k][1], row[k + 1][1], prev[k + 1][1]);
      }
      prev = row;
    }
    // the lamp strips: boxes every 6 m either side of the crown, lit always
    for (let s = s0 + 2; s < s1 - 1; s += 6) {
      for (const lat of [-2.6, 2.6]) {
        c.toWorld(s, lat, _o);
        const G = this._use('lit', _o.x, _o.z);
        box(G, _o.x, _o.y + TUBE_CROWN - 0.55, _o.z, 0.3, 0.12, 3.2, _o.heading, [1, 0.88, 0.7, 1]);
      }
    }
    // portals at both ends
    this._portal(s0, 1);
    this._portal(s1, -1);
  }

  // A portal: the headwall round the mouth and wing walls along the cut (procedural; the kit's
  // model replaces it when it is in, see _kitPieces). dir: +1 the mouth faces -s (the entry).
  _portal(s, dir) {
    const c = this.course;
    c.centre(s, _p);
    const y = _p.y, h = _p.heading + (dir > 0 ? 0 : Math.PI);
    const fx = Math.sin(h), fz = Math.cos(h), lx = Math.cos(h), lz = -Math.sin(h);
    const at = (a, f, yy) => [_p.x + lx * a + fx * f, y + yy, _p.z + lz * a + fz * f];
    const G = this._use('stone', _p.x, _p.z), col = [0.95, 0.92, 0.88, 0];
    const W = 17, T = 1.4, H = 16, front = -0.6;
    // the arch opening (h: facing into the tunnel from this mouth, so the same frame serves both): sides at 6.5 up to TUBE_H, the vault to the crown
    const arch = [];
    for (let k = 0; k <= 8; k++) { const a = k / 8 * Math.PI; arch.push([6.5 * Math.cos(a), TUBE_H + (TUBE_CROWN - TUBE_H) * Math.sin(a)]); }
    // face: quads from the opening's outline up and out to the headwall's outline
    const outline = [[-W, -1], [-W, H]], face = (f) => {
      // left pier
      quad(G, at(-W, f, -2), at(-6.5, f, -2), at(-6.5, f, TUBE_H), at(-W, f, TUBE_H), [-fx, 0, -fz], col);
      quad(G, at(6.5, f, -2), at(W, f, -2), at(W, f, TUBE_H), at(6.5, f, TUBE_H), [-fx, 0, -fz], col);
      // above the vault
      for (let k = 0; k < 8; k++) {
        const [a0, y0] = arch[8 - k], [a1, y1] = arch[8 - k - 1];
        quad(G, at(a0, f, y0), at(a1, f, y1), at(a1, f, H), at(a0, f, H), [-fx, 0, -fz], col);
      }
      quad(G, at(-W, f, TUBE_H), at(-6.5, f, TUBE_H), at(-6.5, f, H), at(-W, f, H), [-fx, 0, -fz], col);
      quad(G, at(6.5, f, TUBE_H), at(W, f, TUBE_H), at(W, f, H), at(6.5, f, H), [-fx, 0, -fz], col);
    };
    void outline;
    face(front);
    // the top and the cornice
    quad(G, at(-W - 0.3, front - 0.3, H), at(W + 0.3, front - 0.3, H), at(W + 0.3, front + T, H), at(-W - 0.3, front + T, H), [0, 1, 0], col);
    const dk = [0.5, 0.48, 0.45, 0];
    box(this._use('conc', _p.x, _p.z), _p.x + fx * (front - 0.15), y + H - 0.9, _p.z + fz * (front - 0.15), 2 * W + 0.6, 0.9, 0.5, h, dk);
    // the opening's reveal (the thickness of the headwall)
    for (let k = 0; k < 8; k++) {
      const [a0, y0] = arch[k], [a1, y1] = arch[k + 1];
      quad(G, at(a0, front, y0), at(a1, front, y1), at(a1, 2, y1), at(a0, 2, y0), [0, -1, 0], C_TUNNEL);
    }
    // a name board over the mouth
    const S = this._use('sign', _p.x, _p.z), uv = atlasUV(R.tunnelSign);
    const yb = TUBE_CROWN + 2.2, f2 = front - 0.05;
    quad(S, at(-6, f2, yb), at(6, f2, yb), at(6, f2, yb + 1.6), at(-6, f2, yb + 1.6), [-fx, 0, -fz], [1, 1, 1, 0], [uv[2], uv[1], uv[0], uv[3]]);
    // lamps either side of the mouth
    for (const a of [-9, 9]) this._lamp(at(a, front - 0.4, 0), 9.5, 10, 0.8);
  }

  // ------------------------------------------------------------ water
  _buildWater() {
    const L = this.land, pts = L.river.pts, hw = L.river.half + 1.2;
    let prev = null;
    for (let k = 0; k < pts.length; k++) {
      const a = pts[Math.max(0, k - 1)], b = pts[Math.min(pts.length - 1, k + 1)], p = pts[k];
      let dx = b[0] - a[0], dz = b[1] - a[1];
      const l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l;
      const G = this._use('water', p[0], p[1]);
      const i0 = G.v(p[0] - dz * hw, p[2], p[1] + dx * hw, 0, 1, 0, 1, 1, 1, 1, 0, k * 6);
      const i1 = G.v(p[0] + dz * hw, p[2], p[1] - dx * hw, 0, 1, 0, 1, 1, 1, 1, 1, k * 6);
      if (prev && prev[2] === G) G.i.push(prev[0], prev[1], i1, prev[0], i1, i0);
      prev = [i0, i1, G];
    }
    // the lake: its shoreline ellipse a little enlarged (the shore's slope covers the edge)
    const K = L.lake, n = 72, G = this._use('water', K.x, K.z), ctr = G.v(K.x, K.y, K.z, 0, 1, 0, 1, 1, 1, 1, 0, 0);
    const first = G.nv;
    for (let k = 0; k <= n; k++) {
      const a = k / n * TWO_PI;
      G.v(K.x + Math.cos(a) * (K.rx + 10), K.y, K.z + Math.sin(a) * (K.rz + 10), 0, 1, 0, 1, 1, 1, 1, 0, 0);
    }
    for (let k = 0; k < n; k++) G.i.push(ctr, first + k + 1, first + k);
  }

  // ------------------------------------------------------------ the village
  _buildVillage() {
    // procedural chalets (the kit's models replace them when in: see _kitPieces): a stone or
    // plaster ground floor, a timber upper floor, a pitched roof with a deep overhang, balconies
    const c = this.course, L = this.land, r = lcg(4242);
    this._houses = [];
    const spots = [];
    for (let s = 20; s < 380; s += 15 + r() * 10) {
      for (const side of [1, -1]) {
        if (side < 0 && s > 300) continue;
        if (r() < 0.25) continue;
        const lat = side * (14 + r() * 7);
        spots.push([s, lat]);
        if (r() < 0.55) spots.push([s + 4 + r() * 6, side * (32 + r() * 16)]);
      }
    }
    // a second row on the left, round the square (s 120..200)
    for (const [s, lat] of spots) {
      c.toWorld(s, lat, _o);
      const x = _o.x, z = _o.z;
      if (L.riverAt(x, z) && L.riverAt(x, z).d < 16) continue;
      if (L.squareDist(x, z) < 9) continue;
      if (this._houses.some((h) => Math.hypot(h.x - x, h.z - z) < 13)) continue;
      const w = 8 + r() * 3.5, d = 9 + r() * 4, floors = r() < 0.6 ? 2 : 3;
      const yaw = _o.heading + (r() < 0.5 ? 0 : Math.PI / 2) + (r() - 0.5) * 0.15;
      // the ground under it: the lowest corner (a plinth makes up the rest)
      let gy = Infinity, gmax = -Infinity;
      for (const [a, b] of [[-w / 2, -d / 2], [w / 2, -d / 2], [w / 2, d / 2], [-w / 2, d / 2]]) {
        const hx = x + a * Math.cos(yaw) + b * Math.sin(yaw), hz = z - a * Math.sin(yaw) + b * Math.cos(yaw);
        const h = L.height(hx, hz); gy = Math.min(gy, h); gmax = Math.max(gmax, h);
      }
      this._houses.push({ x, z, y: gy, w, d, yaw, floors, plinth: gmax - gy + 0.4, seed: r() });
    }
    for (const h of this._houses) this._chalet(h);
    this._buildSquare();
    // street lamps along the village street
    for (let s = 10; s < 400; s += 26) for (const side of [-1, 1]) {
      if ((Math.round(s / 26) + (side > 0 ? 1 : 0)) % 2) continue;
      if (side > 0 && s > SQUARE[0] - 4 && s < SQUARE[1] + 4) continue;
      c.toWorld(s, side * 7.6, _o);
      this._streetLamp(_o.x, this._edgeY(s, side) + 0.08, _o.z, _o.heading + (side > 0 ? Math.PI / 2 : -Math.PI / 2));
    }
  }
  // the village square: paving level with the pavement, a fountain, benches, planters, lamps
  _buildSquare() {
    const c = this.course, Q = this.land.square, [s0, s1, a0, a1] = SQUARE, y = Q.y;
    const pave = [...lin(0x9d958a), 0], kerb = [...lin(0x77726b), 0];
    const P = (s, a, yy) => { c.toWorld(s, a, _o); return [_o.x, yy, _o.z]; };
    const G = this._use('conc', Q.x, Q.z);
    const ns = Math.ceil((s1 - s0) / 2.5), na = Math.ceil((a1 - a0) / 3.5);
    for (let i = 0; i < ns; i++) for (let j = 0; j < na; j++) {
      const sa = s0 + (s1 - s0) * i / ns, sb = s0 + (s1 - s0) * (i + 1) / ns, aa = a0 + (a1 - a0) * j / na, ab = a0 + (a1 - a0) * (j + 1) / na;
      quad(G, P(sa, aa, y), P(sb, aa, y), P(sb, ab, y), P(sa, ab, y), [0, 1, 0], pave);
    }
    // its edges: a kerb face down into the ground
    for (const [pa, pb] of [[[s0, a0], [s1, a0]], [[s1, a0], [s1, a1]], [[s1, a1], [s0, a1]], [[s0, a1], [s0, a0]]]) {
      const A = P(pa[0], pa[1], y), B = P(pb[0], pb[1], y), A2 = P(pa[0], pa[1], y - 1.4), B2 = P(pb[0], pb[1], y - 1.4);
      const mx = (A[0] + B[0]) / 2 - Q.x, mz = (A[2] + B[2]) / 2 - Q.z;
      quad(G, A, B, B2, A2, [mx, 0, mz], kerb);
    }
    const mid = (s0 + s1) / 2, am = (a0 + a1) / 2 + 2;
    const F = P(mid, am, y);
    const S = this._use('stone', F[0], F[2]), M = this._use('paint', F[0], F[2]);
    const stone = [...lin(0xc9c1b2), 0];
    cyl(S, F[0], y, F[2], 3.4, 3.4, 0.6, 20, stone);
    cyl(S, F[0], y, F[2], 0.45, 0.32, 2.4, 10, stone);
    cyl(S, F[0], y + 2.1, F[2], 0.5, 1.2, 0.3, 14, stone);
    const Wt = this._use('water', F[0], F[2]), w0 = Wt.nv;
    Wt.v(F[0], y + 0.5, F[2], 0, 1, 0, 1, 1, 1, 1, 0, 0);
    for (let k = 0; k <= 20; k++) { const a = k / 20 * TWO_PI; Wt.v(F[0] + Math.cos(a) * 3.15, y + 0.5, F[2] + Math.sin(a) * 3.15, 0, 1, 0, 1, 1, 1, 1, 0, 0); }
    for (let k = 0; k < 20; k++) Wt.i.push(w0, w0 + k + 2, w0 + k + 1);
    // benches round the fountain, planters and lamps at the corners
    c.centre(mid, _p);
    for (const [ds, da, turn] of [[-7, 0, 0], [7, 0, 0], [0, -6.5, 1], [0, 7.5, 1]]) {
      const B = P(mid + ds, am + da, y), yaw = _p.heading + (turn ? 0 : Math.PI / 2);
      box(M, B[0], y + 0.42, B[2], 0.5, 0.07, 2.0, yaw, [...lin(0x6e4426), 0]);
      box(M, B[0], y, B[2], 0.42, 0.42, 0.14, yaw, [...lin(0x2a2c2e), 0]);
    }
    for (const [ss, aa] of [[s0 + 3, a0 + 3.5], [s1 - 3, a0 + 3.5], [s0 + 3, a1 - 3], [s1 - 3, a1 - 3]]) {
      const B = P(ss, aa, y);
      box(M, B[0], y, B[2], 1.4, 0.6, 1.4, _p.heading, [...lin(0x8a4b32), 0]);
      cyl(M, B[0], y + 0.6, B[2], 0.6, 0.15, 0.7, 7, [...lin(0x3f6b2a), 0]);
      this._streetLamp(B[0] + 1.2, y, B[2] + 1.2, _p.heading);
    }
  }
  _chalet(h) {
    const G = this._use('paint', h.x, h.z), W = this._use('glass', h.x, h.z), r = lcg((h.seed * 1e6) | 0);
    const co = Math.cos(h.yaw), si = Math.sin(h.yaw);
    const P = (a, b, y) => [h.x + a * co + b * si, y, h.z - a * si + b * co];
    const plaster = r() < 0.5 ? [...lin(0xe7e1d3), 0] : [...lin(0xd9cdb5), 0];
    const stone = [...lin(0x8d877c), 0], wood = [...lin(0x6e4426), 0], woodDk = [...lin(0x4a2c18), 0];
    const roofC = r() < 0.6 ? [...lin(0x4c4a48), 0] : [...lin(0x6a3a2a), 0];
    const y0 = h.y - 0.3, fl = 2.8, base = h.plinth;
    box(G, h.x, y0, h.z, h.w + 0.3, base + 0.3, h.d + 0.3, h.yaw, stone);
    const yb = y0 + base + 0.3;
    box(G, h.x, yb, h.z, h.w, fl, h.d, h.yaw, plaster);
    box(G, h.x, yb + fl, h.z, h.w, fl * (h.floors - 1), h.d, h.yaw, wood);
    const ye = yb + fl * h.floors, ov = 1.3, rh = h.w * 0.36;
    // gable roof along d: two slopes over the w sides, gables plain
    const rc = roofC;
    quad(G, P(-h.w / 2 - ov, -h.d / 2 - ov, ye - 0.4), P(0, -h.d / 2 - ov, ye + rh), P(0, h.d / 2 + ov, ye + rh), P(-h.w / 2 - ov, h.d / 2 + ov, ye - 0.4), [-co, 1, si], rc);
    quad(G, P(h.w / 2 + ov, -h.d / 2 - ov, ye - 0.4), P(0, -h.d / 2 - ov, ye + rh), P(0, h.d / 2 + ov, ye + rh), P(h.w / 2 + ov, h.d / 2 + ov, ye - 0.4), [co, 1, -si], rc);
    // underside of the eaves
    quad(G, P(-h.w / 2 - ov, -h.d / 2 - ov, ye - 0.42), P(0, -h.d / 2 - ov, ye + rh - 0.02), P(0, h.d / 2 + ov, ye + rh - 0.02), P(-h.w / 2 - ov, h.d / 2 + ov, ye - 0.42), [co, -1, -si], woodDk);
    quad(G, P(h.w / 2 + ov, -h.d / 2 - ov, ye - 0.42), P(0, -h.d / 2 - ov, ye + rh - 0.02), P(0, h.d / 2 + ov, ye + rh - 0.02), P(h.w / 2 + ov, h.d / 2 + ov, ye - 0.42), [-co, -1, si], woodDk);
    for (const sgn of [-1, 1]) {
      const g0 = P(-h.w / 2, sgn * h.d / 2, ye), g1 = P(h.w / 2, sgn * h.d / 2, ye), g2 = P(0, sgn * h.d / 2, ye + rh);
      const n = G.nv, nx = si * sgn, nz = co * sgn;
      for (const q of [g0, g1, g2]) G.v(q[0], q[1], q[2], nx, 0, nz, ...wood, 0, 0);
      if (sgn > 0) G.i.push(n, n + 1, n + 2); else G.i.push(n, n + 2, n + 1);
      G.i.push(n, n + 2, n + 1, n, n + 1, n + 2);
    }
    // windows (lit after dark at random) and balconies on the long sides
    for (let f = 0; f < h.floors; f++) {
      const yw = yb + f * fl + 0.9;
      for (const sgn of [-1, 1]) {
        const nw = Math.max(2, Math.floor(h.d / 2.6));
        for (let k = 0; k < nw; k++) {
          const b = -h.d / 2 + (k + 0.5) * h.d / nw, lit = r() < 0.55 ? 1 : 0;
          const a = sgn * (h.w / 2 + 0.03);
          const q = [P(a, b - 0.5, yw), P(a, b + 0.5, yw), P(a, b + 0.5, yw + 1.25), P(a, b - 0.5, yw + 1.25)];
          quad(W, q[0], q[1], q[2], q[3], [co * sgn, 0, -si * sgn], [0.55, 0.42, 0.25, lit]);
          // shutters
          for (const e of [-0.85, 0.85]) {
            const sh = [P(a + 0.02 * sgn, b + e - 0.3, yw - 0.05), P(a + 0.02 * sgn, b + e + 0.3, yw - 0.05), P(a + 0.02 * sgn, b + e + 0.3, yw + 1.3), P(a + 0.02 * sgn, b + e - 0.3, yw + 1.3)];
            quad(G, sh[0], sh[1], sh[2], sh[3], [co * sgn, 0, -si * sgn], f === 0 ? [...lin(0x2f5a3a), 0] : woodDk);
          }
        }
        if (f >= 1) {
          const a = sgn * (h.w / 2 + 0.6);
          box(G, h.x + a * co, yb + f * fl - 0.15, h.z - a * si, 1.2, 0.18, h.d - 0.6, h.yaw, woodDk);
          box(G, h.x + sgn * (h.w / 2 + 1.15) * co, yb + f * fl, h.z - sgn * (h.w / 2 + 1.15) * si, 0.08, 1.0, h.d - 0.6, h.yaw, wood);
        }
      }
    }
    // windows on the gable ends too (two a floor) and a door
    for (let f = 0; f < h.floors; f++) {
      const yw = yb + f * fl + 0.9;
      for (const sgn of [-1, 1]) for (const a of [-h.w * 0.22, h.w * 0.22]) {
        const bb = sgn * (h.d / 2 + 0.03), lit = r() < 0.5 ? 1 : 0;
        const q = [P(a - 0.5, bb, yw), P(a + 0.5, bb, yw), P(a + 0.5, bb, yw + 1.25), P(a - 0.5, bb, yw + 1.25)];
        quad(W, q[0], q[1], q[2], q[3], [si * sgn, 0, co * sgn], [0.55, 0.42, 0.25, lit]);
        for (const e of [-0.85, 0.85]) {
          const bs = sgn * (h.d / 2 + 0.05);
          const sh = [P(a + e - 0.3, bs, yw - 0.05), P(a + e + 0.3, bs, yw - 0.05), P(a + e + 0.3, bs, yw + 1.3), P(a + e - 0.3, bs, yw + 1.3)];
          quad(G, sh[0], sh[1], sh[2], sh[3], [si * sgn, 0, co * sgn], f === 0 ? [...lin(0x2f5a3a), 0] : woodDk);
        }
      }
    }
    { const q = [P(-0.6, -h.d / 2 - 0.03, yb), P(0.6, -h.d / 2 - 0.03, yb), P(0.6, -h.d / 2 - 0.03, yb + 2.2), P(-0.6, -h.d / 2 - 0.03, yb + 2.2)]; quad(G, q[0], q[1], q[2], q[3], [-si, 0, -co], woodDk); }
    // a lamp by the door
    const dp = P(h.w / 2 + 0.25, -h.d / 2 + 1.2, yb + 2.2);
    this._lamps.push({ x: dp[0], y: dp[1], z: dp[2], r: 5, w: 0.5 });
  }

  // ------------------------------------------------------------ the viewpoint
  _buildViewpoint() {
    // a paved layby on the drop side (left) behind a low stone wall, with railings at its edge
    // and a bench; the barrier line stays the road's edge
    const c = this.course, P = c.places, s0 = P.viewpoint + 40, s1 = P.viewpoint + 150, side = 1;
    const S = this._samples(s0, s1, 3);
    let prev = null;
    for (const s of S) {
      const ey = this._edgeY(s, side), w = 7 + 9 * Math.min(smooth(s0, s0 + 25, s), 1 - smooth(s1 - 25, s1, s));
      const row = [];
      for (const lat of [7.0, 7.0 + w]) { c.toWorld(s, side * lat, _o); row.push([_o.x, ey + 0.05, _o.z]); }
      c.toWorld(s, side * (7.0 + w + 0.3), _o); row.push([_o.x, ey - 4, _o.z]);
      const G = this._use('conc', row[0][0], row[0][2]);
      const idx = row.map((q, k) => G.v(q[0], q[1], q[2], 0, k === 2 ? 0.5 : 1, 0, 0.55, 0.53, 0.5, 0, s, 0));
      if (prev && prev.G === G) for (let k = 0; k < 2; k++) G.i.push(prev[k], idx[k], idx[k + 1], prev[k], idx[k + 1], prev[k + 1]);
      idx.G = G; prev = idx;
      // railings at the outer edge
      if (Math.round(s) % 3 === 0 && w > 7.5) {
        c.toWorld(s, side * (6.8 + w), _o);
        const M = this._use('metal', _o.x, _o.z);
        box(M, _o.x, ey, _o.z, 0.06, 1.05, 0.06, _o.heading, [...lin(0x3a3f44), 0]);
      }
    }
    // the rails: two bars along the edge
    const S2 = this._samples(s0 + 22, s1 - 22, 3);
    for (const hh of [0.55, 1.02]) {
      let pv = null;
      for (const s of S2) {
        const ey = this._edgeY(s, side), w = 7 + 9 * Math.min(smooth(s0, s0 + 25, s), 1 - smooth(s1 - 25, s1, s));
        c.toWorld(s, side * (6.8 + w), _o);
        const p = [_o.x, ey + hh, _o.z];
        if (pv) { const M = this._use('metal', p[0], p[2]); const dx = p[0] - pv[0], dz = p[2] - pv[2], l = Math.hypot(dx, dz); box(M, (p[0] + pv[0]) / 2, (p[1] + pv[1]) / 2 - 0.03, (p[2] + pv[2]) / 2, 0.05, 0.05, l, Math.atan2(dx, dz), [...lin(0x3a3f44), 0]); }
        pv = p;
      }
    }
    // benches
    for (const s of [P.viewpoint + 80, P.viewpoint + 104]) {
      c.toWorld(s, side * 12, _o);
      const ey = this._edgeY(s, side), G = this._use('paint', _o.x, _o.z);
      box(G, _o.x, ey + 0.42, _o.z, 0.45, 0.06, 1.8, _o.heading, [...lin(0x6e4426), 0]);
      box(G, _o.x, ey, _o.z, 0.4, 0.42, 0.12, _o.heading, [...lin(0x2a2c2e), 0]);
    }
  }

  // ------------------------------------------------------------ trees
  // Plants for the forest zone's tree kit (cells: 0 oak, 1 maple, 2 birch, 3 beech, 4 spruce,
  // 5 pine, 6 bracken, 7 bush), where the land is wooded, out to TREE_R from the road.
  _plantTrees() {
    const L = this.land, near = new TreeList(), wood = new TreeList(), r = lcg(9090);
    const step = 8.5, TREE_R = 420;
    const E = this.course.extent;
    for (let z = E.z0 - TREE_R; z < E.z1 + TREE_R; z += step) {
      for (let x = E.x0 - TREE_R; x < E.x1 + TREE_R; x += step) {
        const jx = x + (r() - 0.5) * step * 0.9, jz = z + (r() - 0.5) * step * 0.9;
        const d = L.nearRoad(jx, jz);
        if (d > TREE_R || d < 13) continue;
        const h = L.surface(jx, jz);
        const e = 3, hx = L.surface(jx + e, jz) - h, hz = L.surface(jx, jz + e) - h, slope = 1 - 1 / Math.hypot(hx / e, 1, hz / e);
        const f = this._forest(jx, jz, h, slope, d);
        if (r() > f * (d < 60 ? 0.85 : 0.75)) continue;
        if (h < L.lake.y + 0.6 && L.lakeDist(jx, jz) < 15) continue;
        // species by height: broadleaves and spruce low, spruce and pine higher, pine alone near the top
        const u = r(), hh = h + (r() - 0.5) * 60;
        let cell = hh < 520 ? (u < 0.3 ? 4 : u < 0.5 ? 3 : u < 0.65 ? 0 : u < 0.8 ? 2 : u < 0.9 ? 1 : 5)
          : hh < 640 ? (u < 0.55 ? 4 : u < 0.85 ? 5 : u < 0.95 ? 2 : 3) : (u < 0.7 ? 5 : 4);
        const ht = (cell === 4 || cell === 5 ? 15 : 12) * (0.75 + r() * 0.5);
        this._plant(d < 100 ? near : wood, cell, jx, h - 0.15, jz, ht);
        // undergrowth at the wood's edge near the road
        if (d < 40 && r() < 0.35) this._plant(near, r() < 0.6 ? 6 : 7, jx + (r() - 0.5) * 5, L.surface(jx, jz) - 0.05, jz + (r() - 0.5) * 5, 1.1);
      }
    }
    // the woods by squares of WCELL m, so the ones in view can be gathered quickly
    const cells = new Map(), WCELL = 128;
    for (let i = 0; i < wood.n; i++) {
      const o = i * TREE_STRIDE, key = Math.floor(wood.f[o + 1] / WCELL) + ':' + Math.floor(wood.f[o + 3] / WCELL);
      let c = cells.get(key);
      if (!c) { c = { x: (Math.floor(wood.f[o + 1] / WCELL) + 0.5) * WCELL, z: (Math.floor(wood.f[o + 3] / WCELL) + 0.5) * WCELL, idx: [] }; cells.set(key, c); }
      c.idx.push(i);
    }
    return { near, wood, cells: [...cells.values()], nearQ: new TreeList(), woodVis: new TreeList(), vx: 1e9, vz: 1e9, vfx: 0, vfz: 0 };
  }
  // the near plants kept at this quality (each plant's own random number against the share)
  _treeQuality() {
    const P = this._plants, k = this._q.trees, A = P.near, B = P.nearQ;
    B.n = 0; B.reserve(A.n);
    for (let i = 0; i < A.n; i++) {
      const o = i * TREE_STRIDE;
      if (A.f[o + 15] < k) { B.f.set(A.f.subarray(o, o + TREE_STRIDE), B.n * TREE_STRIDE); B.n++; }
    }
    P.vx = 1e9;
  }
  // the woods in view: within the quality's distance of the camera and not behind it, thinning
  // out with distance; rebuilt when the camera has moved 30 m or turned
  _woodInView(cx, cz, fx, fz) {
    const P = this._plants;
    if (Math.hypot(cx - P.vx, cz - P.vz) < 30 && fx * P.vfx + fz * P.vfz > 0.97) return false;
    P.vx = cx; P.vz = cz; P.vfx = fx; P.vfz = fz;
    const W = P.wood, V = P.woodVis, F = this._q.wood, T = this._q.thin, f = W.f;
    V.n = 0;
    for (const c of P.cells) {
      const dx = c.x - cx, dz = c.z - cz, dc = Math.hypot(dx, dz);
      if (dc > F + 91 || (dx * fx + dz * fz < -91 && dc > 91)) continue;
      V.reserve(c.idx.length);
      for (const i of c.idx) {
        const o = i * TREE_STRIDE, d = Math.hypot(f[o + 1] - cx, f[o + 3] - cz);
        if (d > F) continue;
        if (d > T && f[o + 15] > Math.pow(T / d, 1.3) * (1 - smooth(F * 0.85, F, d))) continue;
        V.f.set(f.subarray(o, o + TREE_STRIDE), V.n * TREE_STRIDE); V.n++;
      }
    }
    return true;
  }
  _plant(list, cell, x, y, z, h) {
    list.reserve(1);
    const u1 = hash01(x, z, 1), u2 = hash01(x, z, 2), u3 = hash01(x, z, 3);
    const f = list.f, o = list.n * TREE_STRIDE, t = 0.9 + 0.2 * u3;
    f[o] = cell; f[o + 1] = x; f[o + 2] = y; f[o + 3] = z; f[o + 4] = u1 * TWO_PI;
    f[o + 5] = h * (0.9 + 0.2 * u2); f[o + 6] = h * (0.92 + 0.16 * u1);
    f[o + 7] = t * (0.86 + 0.24 * u2); f[o + 8] = t * (0.95 + 0.1 * u1); f[o + 9] = t * (0.82 + 0.26 * u1);
    f[o + 10] = 0; f[o + 11] = 0; f[o + 12] = 0; f[o + 13] = 0; f[o + 14] = Math.floor(u2 * 6); f[o + 15] = hash01(x, z, 4);
    list.n++;
  }
  _loadTrees() {
    this._treeState = 1;
    setTimeout(() => {
      if (this._disposed) return;
      new TreeKit(this.group).load(new URL('../assets/env/zones/forest/trees/', import.meta.url).href).then((kit) => {
        if (this._disposed) { kit.dispose(); return; }
        this._treeMats = makeTreeMaterials(kit, this._shared, this.quality === 'high');
        kit.build(this._treeMats);
        this._treeKit = kit; this._treeState = 2;
        this._treeTier();
      }).catch((e) => { this._treeState = -1; console.warn('[pass] tree kit not loaded', e); });
    }, 1300);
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
    // the pass's woods are deeper than the oval's: the full models end sooner (the far cards
    // carry them), for the frame cost (the kit keeps its ranges in _r and the uLodR uniform)
    const lr = PASS_TREE_LOD[this.quality] || PASS_TREE_LOD.high;
    kit._r = lr; kit.uniforms.uLodR.value.set(lr[0], lr[1], lr[2], lr[3]);
    this._treeSig = (this._treeSig || 0) + 1;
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
    if (this._woodInView(_cam.x, _cam.z, fx, fz)) this._treeSig = (this._treeSig || 0) + 1;
    kit.update([P.nearQ, P.woodVis], this._treeSig, _cam, fx, fz, 0);
  }

}

// ---------------------------------------------------------------- tree materials
// As the oval's (oval.js makeTreeMaterials): Lambert with the kit's leaf atlas and normal map,
// both faces with the leaf normals kept, the sun wrapped round a card and through a leaf lit
// from behind, sway, darker when wet, levels cross-faded by a screen-door pattern, alpha to
// coverage on high. At night the lamps' pools light plants near them; a floor of sky light
// keeps a crown from going black.
const OT_VERT_PARS = /* glsl */`attribute vec4 tk, tkT, tkL;
uniform float uLodL, uLodB;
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
  float sw = tk.g, amp = 1.0 + 0.8 * uRainV, ph = hsIp.x * 0.31 + hsIp.z * 0.17;
  transformed.x += sw * sw * 0.10 * amp * sin(uTimeV * 1.7 + ph);
  transformed.z += sw * sw * 0.07 * amp * sin(uTimeV * 1.3 + ph * 0.9 + 1.3);
  transformed += normal * (tk.b * sw * 0.03 * amp * sin(uTimeV * 6.0 + tk.a * 6.2832));
}
`;
const OT_CULL = '#include <project_vertex>\nif (vLod.x <= 0.0 || vLod.y >= 1.0) gl_Position = vec4(0.0, 0.0, 2.0, 1.0);';
const OT_IGN = 'float hsIGN(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }\n';
const OT_FRAG_PARS = /* glsl */`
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
  vec3 gN = cross(dFdx(vPW), dFdy(vPW));
  float ef = abs(dot(gN, normalize(cameraPosition - vPW))) / max(length(gN), 1e-12);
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
// The forest kit's broadleaves and bracken are painted in autumn (oak and maple orange and red,
// birch yellow). An alpine valley in season is green: leaves and far cards (vTk.b 1 and 0.5, not
// the wood at 0) that are warm take a summer green of a little less than their brightness, darker
// for red leaves and lighter for yellow ones, so the crowns keep their variety. The conifers and
// the kit's green bush are cool already and keep their own colour.
const OT_SUMMER = /* glsl */`
{
  vec3 c = diffuseColor.rgb;
  float warm = smoothstep(0.015, 0.09, c.r - c.g * 0.9) * step(0.25, vTk.b);
  float yl = clamp(c.g / max(c.r, 1e-4), 0.0, 1.0);
  vec3 g = mix(vec3(0.16, 0.30, 0.07), vec3(0.26, 0.40, 0.09), yl);
  float lum = dot(c, vec3(0.2126, 0.7152, 0.0722));
  g *= lum * (0.68 + 0.16 * yl) / dot(g, vec3(0.2126, 0.7152, 0.0722));
  diffuseColor.rgb = mix(c, g, warm);
}
`;
const OT_COLOR = OT_SUMMER + /* glsl */`
hsLift = 0.8 * (1.0 - vTk.r) * step(0.75, vTk.b); hsWrap = 0.5 * step(0.75, vTk.b); hsTrans = 0.0;
diffuseColor.rgb *= vTkT * mix(1.0, vTk.r, 0.75);
diffuseColor.rgb *= 1.0 - (0.2 + 0.1 * (1.0 - vTk.b)) * uWet;
`;
const OT_EMIT = /* glsl */`#include <emissivemap_fragment>
{
  vec3 nW = inverseTransformDirection(normal, viewMatrix);
  vec3 fill = mix(uSkyZen, uHzHor, 0.5) * 0.22 * (1.0 - uNight) + vec3(0.06, 0.068, 0.09) * uNight;
  totalEmissiveRadiance += diffuseColor.rgb * fill * (0.6 + 0.4 * max(nW.y, 0.0));
  if (uLampC.r > 0.0) {
    vec2 pl = pvPools();
    totalEmissiveRadiance += diffuseColor.rgb * uLampC * (0.02 + 0.5 * pl.x + 0.25 * pl.y) * (0.7 + 0.3 * vTk.r);
  }
}`;

function makeTreeMaterials(kit, shared, a2c) {
  const U = Object.assign({ uTimeV: shared.uTime, uRainV: shared.uRain }, kit.uniforms);
  const defines = a2c ? { OT_A2C: 1 } : {};
  const vpars = OT_VERT_PARS + 'uniform float uTimeV, uRainV;\n';
  const lod = [0, 1].map((l) => pvPatch(Object.assign(new THREE.MeshLambertMaterial({
    map: kit.tex.albedo, normalMap: kit.tex.normal, side: THREE.DoubleSide, alphaTest: 0.5, alphaToCoverage: a2c,
  }), { defines: Object.assign({}, defines) }), 'pv-tree', shared, {
    uniforms: Object.assign({ uLodL: { value: l } }, U), pars: OT_FRAG_PARS, pools: false,
    vert: [
      ['void main() {', vpars + 'void main() {'],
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
      Object.assign(sh.uniforms, U, { uLodL: { value: l } });
      sh.vertexShader = sh.vertexShader.replace('void main() {', vpars + 'void main() {')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\n' + OT_LOD + OT_SWAY)
        .replace('#include <project_vertex>', OT_CULL);
      sh.fragmentShader = sh.fragmentShader.replace('void main() {', 'varying vec2 vLod;\n' + OT_IGN + 'void main() {')
        .replace('#include <alphatest_fragment>', '#include <alphatest_fragment>\n{ float hd = hsIGN(gl_FragCoord.xy); if (hd >= vLod.x || hd < vLod.y) discard; }');
    };
    d.customProgramCacheKey = () => 'pv-tree-depth';
    return d;
  });
  const imp = pvPatch(Object.assign(new THREE.MeshLambertMaterial({
    map: kit.tex.imp, side: THREE.DoubleSide, alphaTest: 0.5, alphaToCoverage: a2c,
  }), { defines: Object.assign({}, defines) }), 'pv-tree-imp', shared, {
    uniforms: Object.assign({ uLodL: { value: 2 } }, U), pars: OT_FRAG_PARS, pools: false,
    vert: [
      ['void main() {', vpars + 'attribute vec4 tkR, tkS;\nvoid main() {'],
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
