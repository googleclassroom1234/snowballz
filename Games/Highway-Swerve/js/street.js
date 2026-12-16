// The street circuit (tracks.js 'street'): Port Lumen at night, a closed loop of its streets run
// as laps (streetcourse.js: a figure eight whose second lobe passes over the start straight on a
// flyover). A TrackWorld (trackkit.js) with no land object: the ground is a grid whose heights
// follow the streets' own (each point the streets' heights round it, weighted by nearness), the
// bay a sheet of water to the south and east, and the city boxes whose walls the shader fills
// with storeys of lit windows and shop fronts (streetmats.js), the modelled building kit
// (buildings.js CityKit) standing in for the boxes along the circuit near the car.
//
// Along the road: concrete blocks with catch fences on them both sides (the tight corners' blocks
// in red and white), pavements behind, tall street lamps every 34 m, neon signs on the shop
// fronts whose colours light the street round them (streetmats.js NNL), a grandstand on the start
// straight, the harbour's quay and promenade, and the flyover: walled ramps up from the quay and
// down into the old town, a deck over the start straight on abutments.
//
// Districts: the old town in the west lobe (low brick and rendered houses), the towers of the
// centre inside the east lobe, warehouses and offices on the harbour, the far shore's skyline
// across the bay.
import * as THREE from 'three';
import { StreetCourse, StreetTrack, STREET_LANES, STREET_LANE_W, STREET_WALL } from './streetcourse.js';
import { noiseTexture } from './sky.js';
import { sharedUniforms, makeMaterials, makeAtlas, makeGlow, makeWaterNormal, R, atlasUV } from './passmats.js';
import { makeStreetMaterials, NNL, NR, NEON_H, NEON_V, NEON_COL } from './streetmats.js';
import { PassDress } from './passdress.js';
import { Geo, quad, box, cyl, sprite, lin, toGeometry } from './passgeo.js';
import { TrackWorld, LAMP_COL, smooth, smooth01, lcg, hash01, C_RED, C_WHITE } from './trackkit.js';
import { CityKit, KitList, KIT_BAY, KIT_ST, KIT_GH, KIT_INSET, KIT_STYLES } from './buildings.js';

const ZONE = Object.freeze({ id: 'street', tunnel: false, index: 0, start: -Infinity, end: Infinity });
const ZONE_UNDER = Object.freeze({ id: 'street', tunnel: true, index: 0, start: -Infinity, end: Infinity });
const QUALITY = {
  // kit: how far the modelled buildings reach (0: the boxes only)
  low:    { view: 1100, kit: 0 },
  medium: { view: 1400, kit: 160 },
  high:   { view: 1800, kit: 220 },
};
const NAMES = {
  sponsors: ['CITY NIGHTS', 'LUMEN ENERGY', 'NEONIX', 'HARBOUR BANK', 'GRIPLINE', 'VOLTARA', 'NIGHTOWL', 'SWERVE'],
  brand: 'CITY NIGHTS',
  tunnel: ['PORT LUMEN', 'CITY CIRCUIT'],
};
const TWO_PI = Math.PI * 2;
const FRONT = 14;                      // the building line, from the centreline
const PAVE = 13.6;                     // the pavement's outer edge
const QUAY_LAT = 16;                   // the quay's edge on the harbour side
const WATER_Y = -1.2;                  // the bay's surface
const GRID = { x0: -900, z0: -700, x1: 1250, z1: 1000, step: 10 };     // the ground mesh
const OCC = { x0: -1000, z0: -800, n: 1150, m: 1000, cs: 2 };           // the building plot grid (2 m cells)

const C_CONC = [...lin(0xa9a69f), 0], C_CONC_DK = [...lin(0x6f6d68), 0], C_BLUE = [...lin(0x1d4fa3), 0];
const C_DARK = [...lin(0x24272b), 0], C_POLE = [...lin(0x34383d), 0], C_SEAT = [...lin(0x2a3f66), 0], C_STONE = [...lin(0x6e675c), 0];
const C_PAVE = [1, 1, 1, 1], C_ROAD = [1, 1, 1, 0], C_SETTS = [0.95, 0.9, 0.85, 2];
const OLD = [0xb7a58d, 0xa8826a, 0xc9b79a, 0x8f6f5a, 0xbfae95, 0x9b8774, 0xd0c2a8, 0x7e6a5a].map((h) => lin(h));
const NEW = [0x8b9097, 0x6d737b, 0xa3a29d, 0x5d636b, 0x9aa1a8, 0x7c7a75, 0xb3b0a8, 0x4e555d].map((h) => lin(h));
const WARE = [0x6b5a4c, 0x7d7468, 0x5e6266, 0x8a6d55].map((h) => lin(h));

const _o = { x: 0, y: 0, z: 0, heading: 0, bank: 0, grade: 0 };
const _p = { x: 0, y: 0, z: 0, heading: 0, bank: 0, grade: 0 };
const _cam = new THREE.Vector3();

export class StreetWorld extends TrackWorld {
  constructor({ scene, quality = 'high' }) {
    super();
    const t0 = performance.now();
    this.zoneId = 'street';
    // Port Lumen's light in the night air: white LED streets and neon, not sodium orange (sky.js glow)
    this.skyGlow = { tint: 0x37343f, k: 1 };
    this.boardTitle = 'CITY NIGHTS';
    this._qualities = QUALITY;
    this._fixedKinds = new Set([4, 6, 7]);
    this._joinStrips = true;
    this.scene = scene;
    this.course = new StreetCourse();
    this.laneCount = STREET_LANES;
    this.laneWidth = STREET_LANE_W;
    this.wallOffset = STREET_WALL;
    this.length = this.course.length;
    this.lapLength = this.course.length;
    this.ends = null;                                   // a loop: no ends to stop against
    this.startS = 0;
    this.track = new StreetTrack(this.course, 1);
    this.wet = 0; this.rain = 0; this._time = 0;
    this.quality = 'high'; this._q = QUALITY.high; this._night = 1;
    this.group = new THREE.Group();
    this.group.matrixAutoUpdate = false;
    scene.add(this.group);

    this._tex = { noise: noiseTexture(), atlas: makeAtlas(NAMES), glow: makeGlow(), waterN: makeWaterNormal() };
    this._shared = sharedUniforms(this._tex.noise);
    this._mat = makeStreetMaterials(makeMaterials(this._tex, this._shared), this._tex, this._shared);
    this._mat.water.color.setHex(0x060b10);
    this._mat.water.roughness = 0.16;                  // the moon's glitter spread, not a blaze
    this._patchNeon();
    this._geos = {};
    this._meshes = [];
    this._lamps = [];
    this._neon = [];
    this._stats = { buildMs: 0, landMs: 0, meshes: 0, triangles: 0, buildings: 0, kitBuildings: 0, signs: 0 };

    const tl = performance.now();
    this._sampleRoad();
    this._planWater();
    this._buildGround();
    this._stats.landMs = performance.now() - tl;
    this.tunnelSpan = null;
    const ph = this._stats.phases = {};
    let tp = performance.now();
    const lap = (k) => { const n = performance.now(); ph[k] = Math.round(n - tp); tp = n; };
    this._classify(); lap('classify');
    this._buildRoad();
    this._buildBarriers();
    this._buildPavements();
    this._buildFlyover();
    this._buildHarbour(); lap('road');
    this._occ = new Uint8Array(OCC.n * OCC.m);
    this._markRoads(); lap('plots');
    this._buildGrandstand();
    this._kitLists = new Map();
    this._buildFrontage(); lap('frontage');
    this._buildFill();
    this._buildFarShore(); lap('fill');
    this._buildLamps();
    this._buildFestoons();
    this._buildTrackside();
    this._finishMeshes();
    this._buildWater(); lap('meshes');
    this._occ = null;
    this.dress = new PassDress(this);
    this._stats.buildMs = performance.now() - t0;
    this._kitState = 2; this._zoneState = 2;           // no surface or ground photo kits here
    this._cityState = 0; this._kitSig = '';
    this.setQuality(quality);
  }

  // Under the flyover the lower road is roofed for a moment (no rain on it).
  zoneAt(s) {
    const c = this.course, cs = c.wrap(this.track.dir > 0 ? s : this.length - s);
    return Math.abs(cs - c.cross.lower) < 7 ? ZONE_UNDER : ZONE;
  }

  // ------------------------------------------------------------ hooks (trackkit.js)
  // Beyond the barrier: 6 the street's blocks and fence, 7 the same in red and white on the
  // outside of a tight corner, 4 the flyover's walls (built by _buildFlyover).
  _classify() {
    const c = this.course, n = Math.floor(c.length / 2) + 1;
    this._side = [new Uint8Array(n), new Uint8Array(n)];
    this._rel = [new Float32Array(n), new Float32Array(n)];
    // the flyover: where the road stands clear of the ground under it
    const P = c.places, a = P.bridge - 263.3333333333333, b = P.ramp + 196.66666666666666;
    let e0 = Infinity, e1 = -Infinity;
    for (let s = a; s <= b; s += 1) {
      c.centre(s, _o);
      if (_o.y - this._groundAt(_o.x, _o.z) > 0.55) { e0 = Math.min(e0, s); e1 = Math.max(e1, s); }
    }
    this._elev = [e0 - 6, e1 + 6];
    for (let k = 0; k < n; k++) {
      const s = Math.min(c.length, k * 2);
      for (let si = 0; si < 2; si++) {
        const side = si ? 1 : -1;
        let kk = 0;
        for (let d = -10; d <= 10; d += 5) { const q = c.curvature(s + d); if (Math.sign(q) !== side) kk = Math.max(kk, Math.abs(q)); }
        let kind = kk > 1 / 34 ? 7 : 6;
        if (s > this._elev[0] && s < this._elev[1]) kind = 4;
        this._side[si][k] = kind;
      }
    }
  }
  _kindAt() { return 6; }
  _barrier(side, s0, s1, kind) { if (kind === 6 || kind === 7) this._streetWall(side, s0, s1, kind); }
  _unmarked() { return false; }
  _noVerge() { return true; }
  _skipApex(s) { const c = this.course; return Math.abs(c.wrap(s - c.cross.upper)) < 30 || Math.abs(c.wrap(s - c.cross.lower)) < 20; }
  _cone() {}                                    // the run-off is a pavement behind the blocks here
  _straightBanners(r) {
    const c = this.course;
    for (let s = 20; s < c.length - 20; s += 46) {
      if (Math.abs(c.curvature(s)) > 1 / 120 || Math.abs(c.curvature(s + 12)) > 1 / 120) continue;
      const side = ((s / 46) | 0) % 2 ? 1 : -1;
      if (this.sideKind(s, side) === 6 && this.sideKind(s + 12, side) === 6) this._banner(side, s, (r() * 8) | 0);
    }
  }
  // the sponsors' banners: printed on the blocks' face
  _banner(side, s0, i) {
    const c = this.course, uv = atlasUV(R.banner(i));
    c.toWorld(s0, side * 7, _o);
    const S = this._use('sign', _o.x, _o.z);
    const lat = 6.47, h0 = 0.1, h1 = 0.9;
    c.centre(s0, _p);
    const n = S.nv;
    for (let k = 0; k <= 4; k++) {
      const s = s0 + k * 3, t = k / 4;
      c.toWorld(s, side * lat, _o);
      const ey = this._edgeY(s, side);
      c.centre(s, _p);
      const nx = -Math.cos(_p.heading) * side, nz = Math.sin(_p.heading) * side;
      const u = side > 0 ? uv[0] + (uv[2] - uv[0]) * t : uv[2] - (uv[2] - uv[0]) * t;
      S.v(_o.x, ey + h0, _o.z, nx, 0, nz, 1, 1, 1, 0, u, uv[1]);
      S.v(_o.x, ey + h1, _o.z, nx, 0, nz, 1, 1, 1, 0, u, uv[3]);
    }
    for (let k = 0; k < 4; k++) { const q = n + k * 2; S.i.push(q, q + 2, q + 3, q, q + 3, q + 1); }
  }
  _qualityExtra(qi) {
    this._shared.uKitR.value = this._city && this._q.kit ? this._q.kit : 0;
    this._kitSig = '';
    if (qi > 0 && this._cityState === 0) this._loadCity();
    if (this._city && !this._q.kit) this._city.hide();
  }
  _updateExtra(dt, focus, night) {
    // the whole city's glow in the air
    this._shared.uHzCity.value.multiplyScalar(1.15);
    const cam = this._camera;
    if (cam) _cam.setFromMatrixPosition(cam.matrixWorld); else _cam.set(focus.x, focus.y + 2, focus.z);
    if (this._water) { this._water.position.set(_cam.x, WATER_Y, _cam.z); this._water.updateMatrix(); }
    this._pickNeon(focus, night);
    this._fillKit(_cam);
    // the signs: on after dark, a few flickering
    const on = smooth01(night * 2.2);
    this._shared.uNeonK.value = on;
    if (this._neonMat) {
      this._neonMat.userData.uOn.value = on;
      this._neonMat.userData.uT.value = this._time;
    }
  }
  _disposeExtra() {
    if (this._city) this._city.dispose();
    this._city = null;
  }

  // ------------------------------------------------------------ helpers
  _at(s, lat) { this.course.toWorld(s, lat, _o); return [_o.x, _o.y, _o.z]; }
  // as coast.js: a strip along one side whose profile is given per s: fn(s, ey) -> [[lat, y], ...]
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

  // ------------------------------------------------------------ the ground
  // The road's samples every 4 m in a hash of 32 m cells: x, z, the height the ground takes from
  // it (the flyover's: the ground under it, rising from the quay to the old town), s.
  _sampleRoad() {
    const c = this.course, P = c.places, a = P.bridge - 263.3333333333333, b = P.ramp + 196.66666666666666;
    const ya = (() => { c.centre(a, _o); return _o.y; })(), yb = (() => { c.centre(b, _o); return _o.y; })();
    const pts = [];
    for (let s = 0; s < c.length; s += 4) {
      c.centre(s, _o);
      let y = _o.y, skip = false;
      if (s > a && s < b) {
        y = ya + (yb - ya) * (s - a) / (b - a);
        if (Math.abs(s - c.cross.upper) < 45) skip = true;        // over the start straight: that street's level
      }
      if (!skip) pts.push([_o.x, _o.z, y, s]);
    }
    this._rs = pts;
    const H = new Map();
    for (const p of pts) {
      const k = Math.floor(p[0] / 32) + ':' + Math.floor(p[1] / 32);
      if (!H.has(k)) H.set(k, []);
      H.get(k).push(p);
    }
    this._rh = H;
  }
  // the nearest road sample (within r m): [sample, distance] or null
  _nearRoad(x, z, r = 64) {
    const H = this._rh, n = Math.ceil(r / 32), cx = Math.floor(x / 32), cz = Math.floor(z / 32);
    let best = null, bd = r;
    for (let j = -n; j <= n; j++) for (let i = -n; i <= n; i++) {
      const L = H.get((cx + i) + ':' + (cz + j));
      if (!L) continue;
      for (const p of L) { const d = Math.hypot(p[0] - x, p[1] - z); if (d < bd) { bd = d; best = p; } }
    }
    return best ? [best, bd] : null;
  }
  // The ground's height: the streets' round it, the nearest weighing most (1/d^4), within 160 m;
  // farther off the city's plateau.
  _groundAt(x, z) {
    const H = this._rh, cx = Math.floor(x / 32), cz = Math.floor(z / 32);
    let sw = 0, sy = 0;
    for (let j = -5; j <= 5; j++) for (let i = -5; i <= 5; i++) {
      const L = H.get((cx + i) + ':' + (cz + j));
      if (!L) continue;
      for (const p of L) {
        const q = (p[0] - x) ** 2 + (p[1] - z) ** 2 + 16;
        const w = 1 / (q * q);
        sw += w; sy += w * p[2];
      }
    }
    const far = 3;
    if (!sw) return far;
    const y = sy / sw;
    return y;
  }

  // The bay: inside this polygon (the quay's line 4 m out from the road's centre, round the point
  // and along the harbour to the flyover's foot, then far out) the ground drops under the water.
  _planWater() {
    const c = this.course, P = c.places, s0 = 1236, s1 = 2290, poly = [];
    poly.push([4000, -3000], [75, -3000]);
    for (let s = s1; s >= s0; s -= 4) { c.toWorld(s, -4, _o); poly.push([_o.x, _o.z]); }
    c.toWorld(s0, -4, _o);
    poly.push([_o.x + 30, _o.z + 140], [_o.x + 120, 3000], [4000, 3000]);
    this._waterPoly = poly;
    this._quayS = [s0 + 4, s1];
    void P;
  }

  // per row j of a grid (first point x0, z0, spacing st, m rows): the runs [ia, ib, ...] of
  // column indices whose points lie in the bay
  _waterRuns(x0, z0, st, m) {
    const poly = this._waterPoly, runs = [];
    for (let j = 0; j < m; j++) {
      const z = z0 + j * st, xs = [];
      for (let i = 0, k = poly.length - 1; i < poly.length; k = i++) {
        const [xi, zi] = poly[i], [xk, zk] = poly[k];
        if ((zi > z) !== (zk > z)) xs.push((xk - xi) * (z - zi) / (zk - zi) + xi);
      }
      xs.sort((p, q) => p - q);
      const r = [];
      for (let n = 0; n + 1 < xs.length; n += 2) {
        const ia = Math.ceil((xs[n] - x0) / st), ib = Math.floor((xs[n + 1] - x0) / st);
        if (ib >= ia) r.push(ia, ib);
      }
      runs.push(r);
    }
    return runs;
  }

  // The ground mesh: a grid of GRID.step m (the streets between the blocks, the plazas), its
  // points in the bay down under the water; skirts round its edge.
  _buildGround() {
    const { x0, z0, x1, z1, step } = GRID, nx = Math.round((x1 - x0) / step), nz = Math.round((z1 - z0) / step);
    const W = nx + 1, Hh = new Float32Array(W * (nz + 1)), wet = new Uint8Array(W * (nz + 1)), near = new Float32Array(W * (nz + 1));
    const wr = this._waterRuns(x0, z0, step, nz + 1);
    for (let j = 0; j <= nz; j++) for (let n = 0; n < wr[j].length; n += 2) {
      const ia = Math.max(0, wr[j][n]), ib = Math.min(nx, wr[j][n + 1]);
      if (ib >= ia) wet.fill(1, j * W + ia, j * W + ib + 1);
    }
    for (let j = 0; j <= nz; j++) for (let i = 0; i <= nx; i++) {
      const x = x0 + i * step, z = z0 + j * step, q = j * W + i;
      Hh[q] = wet[q] ? -3.5 : this._groundAt(x, z) - 0.28;
      const nr = this._nearRoad(x, z, 96);
      near[q] = nr ? nr[1] : 96;
    }
    this._gh = { Hh, W, nx, nz };
    // chunks of 160 m: the ground's vertices, kind: slabs by the circuit, asphalt between the blocks
    const CH = 16;
    for (let cj = 0; cj < nz; cj += CH) for (let ci = 0; ci < nx; ci += CH) {
      const G = this._use('pave', x0 + (ci + 1) * step, z0 + (cj + 1) * step);
      const i1 = Math.min(nx, ci + CH), j1 = Math.min(nz, cj + CH), idx = new Map();
      const vtx = (i, j) => {
        const k = j * W + i;
        if (idx.has(k)) return idx.get(k);
        const x = x0 + i * step, z = z0 + j * step, h = Hh[k];
        const hx = (Hh[j * W + Math.min(nx, i + 1)] - Hh[j * W + Math.max(0, i - 1)]) / (2 * step);
        const hz = (Hh[Math.min(nz, j + 1) * W + i] - Hh[Math.max(0, j - 1) * W + i]) / (2 * step);
        const l = Math.hypot(hx, 1, hz);
        const kind = near[k] < 26 ? 1 : 0, tone = 0.85 + 0.3 * hash01(x, z, 5);
        const v = G.v(x, h, z, -hx / l, 1 / l, -hz / l, tone, tone, tone, kind, x, z);
        idx.set(k, v);
        return v;
      };
      for (let j = cj; j < j1; j++) for (let i = ci; i < i1; i++) {
        const q = j * W + i;
        if (wet[q] && wet[q + 1] && wet[q + W] && wet[q + W + 1]) continue;
        const a = vtx(i, j), b = vtx(i + 1, j), cc = vtx(i, j + 1), d = vtx(i + 1, j + 1);
        G.i.push(a, cc, d, a, d, b);
      }
    }
    // the island's edge: a skirt down into the water
    const S = this._use('conc', x0 + 10, z0 + 10);
    const edge = (xa, za, ya, xb, zb, yb, nxv, nzv) => {
      if (ya < -3 && yb < -3) return;
      const n = S.nv;
      S.v(xa, ya, za, nxv, 0, nzv, ...C_STONE, 0, 0); S.v(xb, yb, zb, nxv, 0, nzv, ...C_STONE, 0, 0);
      S.v(xb, -6, zb, nxv, 0, nzv, ...C_STONE, 0, 0); S.v(xa, -6, za, nxv, 0, nzv, ...C_STONE, 0, 0);
      S.i.push(n, n + 2, n + 1, n, n + 3, n + 2, n, n + 1, n + 2, n, n + 2, n + 3);
    };
    for (let i = 0; i < nx; i++) {
      edge(x0 + i * step, z0, Hh[i], x0 + (i + 1) * step, z0, Hh[i + 1], 0, -1);
      edge(x0 + i * step, z1, Hh[nz * W + i], x0 + (i + 1) * step, z1, Hh[nz * W + i + 1], 0, 1);
    }
    for (let j = 0; j < nz; j++) {
      edge(x0, z0 + j * step, Hh[j * W], x0, z0 + (j + 1) * step, Hh[(j + 1) * W], -1, 0);
      edge(x1, z0 + j * step, Hh[j * W + nx], x1, z0 + (j + 1) * step, Hh[(j + 1) * W + nx], 1, 0);
    }
  }
  // the ground mesh's own height at (x, z) (bilinear in its grid)
  _gridY(x, z) {
    const { Hh, W, nx, nz } = this._gh, { x0, z0, step } = GRID;
    const fx = Math.max(0, Math.min(nx - 1e-3, (x - x0) / step)), fz = Math.max(0, Math.min(nz - 1e-3, (z - z0) / step));
    const i = Math.floor(fx), j = Math.floor(fz), u = fx - i, v = fz - j, q = j * W + i;
    // the mesh's triangles: (a, c, d) and (a, d, b)
    const a = Hh[q], b = Hh[q + 1], cc = Hh[q + W], d = Hh[q + W + 1];
    return v > u ? a + (d - cc) * u + (cc - a) * v : a + (b - a) * u + (d - b) * v;
  }

  // The bay's water: a disc round the camera (as the coast's sea), the haze takes its edge.
  _buildWater() {
    const radii = [0, 40, 100, 200, 360, 600, 950, 1400, 2000, 2800, 3800, 5000], seg = 64;
    const pos = [0, 0, 0], nrm = [0, 1, 0], idx = [];
    for (let i = 1; i < radii.length; i++) for (let k = 0; k < seg; k++) {
      const a = k / seg * TWO_PI;
      pos.push(Math.cos(a) * radii[i], 0, Math.sin(a) * radii[i]); nrm.push(0, 1, 0);
    }
    for (let k = 0; k < seg; k++) idx.push(0, 1 + (k + 1) % seg, 1 + k);
    for (let i = 1; i < radii.length - 1; i++) for (let k = 0; k < seg; k++) {
      const a = 1 + (i - 1) * seg + k, b = 1 + (i - 1) * seg + (k + 1) % seg;
      idx.push(a, b, b + seg, a, b + seg, a + seg);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
    const uv = new Float32Array(pos.length / 3 * 2);
    for (let i = 0; i < pos.length / 3; i++) { uv[i * 2] = pos[i * 3] / 40; uv[i * 2 + 1] = pos[i * 3 + 2] / 40; }
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    g.setIndex(idx);
    const m = new THREE.Mesh(g, this._mat.water);
    m.frustumCulled = false; m.matrixAutoUpdate = false; m.receiveShadow = true; m.name = 'street-bay';
    m.position.set(0, WATER_Y, 0); m.updateMatrix();
    m.renderOrder = -1;
    this.group.add(m);
    this._water = m;
    this._stats.triangles += idx.length / 3;
  }

  // ------------------------------------------------------------ along the road
  // The street's blocks: 3 m concrete blocks to 1.05 m, a catch fence on posts over them leaning
  // in at the top; on the tight corners' outsides the blocks in red and white.
  _streetWall(side, s0, s1, kind) {
    const prof = [[6.5, -0.05], [6.52, 0.92], [6.6, 1.05], [7.0, 1.05], [7.05, -0.05]];
    this._strip('conc', side, s0, s1, prof, kind === 7 ? C_CONC : C_CONC, { step: 2 });
    this._fence(side, s0, s1, 7.0, 1.05);
    // the blocks' faces: joints every 3 m, the corner's in red and white
    const c = this.course;
    for (let s = Math.ceil(s0 / 3) * 3; s + 3 <= s1; s += 3) {
      const col = kind === 7 ? ((Math.floor(s / 3) & 1) ? C_RED : C_WHITE) : ((Math.floor(s / 3) % 6) === 0 ? C_BLUE : null);
      const pts = [];
      for (const [ss, h] of [[s + 0.04, 0.08], [s + 2.96, 0.08], [s + 2.96, 0.9], [s + 0.04, 0.9]]) {
        c.toWorld(ss, side * 6.49, _o); pts.push([_o.x, this._edgeY(ss, side) + h, _o.z]);
      }
      c.centre(s, _p);
      if (col) quad(this._use('paint', pts[0][0], pts[0][2]), pts[0], pts[1], pts[2], pts[3], [-Math.cos(_p.heading) * side, 0, Math.sin(_p.heading) * side], [...col.slice(0, 3), 0]);
    }
  }
  // a catch fence along one side: posts every 4 m, wire mesh between, the top bent in toward the road
  _fence(side, s0, s1, lat, h0) {
    const c = this.course;
    this._strip('fence', side, s0, s1, [[lat - 0.1, h0], [lat - 0.1, h0 + 2.7], [lat - 0.55, h0 + 3.2]], [1, 1, 1, 0], { step: 2, closeEnds: false });
    for (let s = Math.ceil(s0 / 4) * 4; s <= s1; s += 4) {
      c.toWorld(s, side * (lat - 0.1), _o);
      const ey = this._edgeY(s, side), G = this._use('metal', _o.x, _o.z);
      box(G, _o.x, ey + h0 - 0.05, _o.z, 0.09, 2.75, 0.09, _o.heading, C_POLE);
      const [x1, , z1] = this._at(s, side * (lat - 0.55));
      box(G, (x1 + _o.x) / 2, ey + h0 + 2.9, (z1 + _o.z) / 2, 0.07, 0.07, 0.6, Math.atan2(x1 - _o.x, z1 - _o.z), C_POLE);
    }
    // two cables along the top and the middle
    for (const h of [h0 + 1.35, h0 + 2.68]) this._sweep('metal', side, s0, s1, (s, ey) => [[lat - 0.12, ey + h], [lat - 0.08, ey + h], [lat - 0.08, ey + h + 0.04], [lat - 0.12, ey + h + 0.04], [lat - 0.12, ey + h]], C_POLE, 4);
  }
  // pavements behind the blocks, a kerb at the building line, a skirt down to the ground
  _buildPavements() {
    for (let si = 0; si < 2; si++) {
      const side = si ? 1 : -1;
      for (const [s0, s1, kind] of this._runs(si)) {
        if (kind === 4) continue;
        const q = this._quayS, harbour = side < 0;
        // on the harbour side the promenade runs out to the quay's edge (_buildHarbour)
        const segs = harbour ? this._cut(s0, s1, q[0], q[1]) : [[s0, s1]];
        for (const [a, b] of segs) this._strip('pave', side, a, b, [[7.05, 0.12], [PAVE, 0.12], [PAVE + 0.02, -1.8]], C_PAVE, { step: 3, closeEnds: false });
      }
    }
  }
  _cut(s0, s1, a, b) {
    const out = [];
    if (s0 < a) out.push([s0, Math.min(s1, a)]);
    if (s1 > b) out.push([Math.max(s0, b), s1]);
    return out;
  }

  // ------------------------------------------------------------ the flyover
  // From the quay the road climbs between walls on an embankment, crosses the start straight on a
  // deck between two abutments, and comes down walled into the old town. Its sides: a parapet
  // with the fence on it, the wall's face down to the ground (over the deck: the deck's edge).
  _buildFlyover() {
    const c = this.course, [e0, e1] = this._elev, cu = c.cross.upper;
    // the deck: where the road passes over the start straight's corridor
    let d0 = Infinity, d1 = -Infinity;
    for (let s = cu - 60; s <= cu + 60; s += 0.5) {
      for (const lat of [-7.5, 0, 7.5]) {
        c.toWorld(s, lat, _o);
        const nr = this._nearRoadLower(_o.x, _o.z);
        if (nr < 18) { d0 = Math.min(d0, s); d1 = Math.max(d1, s); }
      }
    }
    d0 -= 2; d1 += 2;
    this._deck = [d0, d1];
    const gy = (s, side, lat) => { c.toWorld(s, side * lat, _o); return this._gridY(_o.x, _o.z) - 0.6; };
    const onDeck = (s) => s > d0 && s < d1;
    for (const side of [-1, 1]) {
      for (const [a, b] of [[e0, d0], [d0, d1], [d1, e1]]) {
        const deck = onDeck((a + b) / 2);
        this._sweep('conc', side, a, b, (s, ey) => {
          const bot = deck ? ey - 1.45 : Math.min(ey - 0.3, gy(s, side, 7.3));
          return [[6.5, ey - 0.05], [6.52, ey + 0.92], [6.6, ey + 1.05], [7.25, ey + 1.05], [7.3, ey + 0.9], [7.3, bot]];
        }, C_CONC, 2);
        this._fence(side, a, b, 7.0, 1.05);
      }
    }
    // the deck's underside and its edge beams; the abutments' faces across the gap
    this._sweep('conc', 1, d0, d1, (s, ey) => [[7.3, ey - 1.45], [-7.3, ey - 1.45]], C_CONC_DK, 1);
    this._sweep('conc', 1, d0, d1, (s, ey) => [[-7.3, ey - 1.45], [7.3, ey - 1.45]], C_CONC_DK, 1);
    for (const [s, f] of [[d0, -1], [d1, 1]]) {
      const pts = [];
      c.centre(s, _p);
      const y0 = _p.y;
      for (const lat of [-7.3, 7.3]) { c.toWorld(s, lat, _o); pts.push([_o.x, _o.y, _o.z]); }
      const yb = Math.min(this._gridY(pts[0][0], pts[0][2]), this._gridY(pts[1][0], pts[1][2])) - 0.6;
      const G = this._use('conc', pts[0][0], pts[0][2]);
      quad(G, [pts[0][0], yb, pts[0][2]], [pts[1][0], yb, pts[1][2]], [pts[1][0], y0 - 0.05, pts[1][2]], [pts[0][0], y0 - 0.05, pts[0][2]],
        [Math.sin(_p.heading) * f, 0, Math.cos(_p.heading) * f], C_CONC_DK);
      // a lamp row under the deck's edge
    }
    // lamps under the deck, over the start straight's lanes
    const cl = c.cross.lower;
    for (const ds of [-4, 4]) for (const lat of [-3.5, 3.5]) {
      c.toWorld(cl + ds, lat, _o);
      const yb = 10.5 - 1.5;
      box(this._use('lit', _o.x, _o.z), _o.x, yb - 0.08, _o.z, 1.2, 0.08, 0.25, _o.heading, [1, 0.9, 0.75, 1]);
      this._lamps.push({ x: _o.x, y: yb, z: _o.z, r: 7, w: 0.6 });
    }
  }
  // distance to the start straight's centreline near the crossing (the lower road)
  _nearRoadLower(x, z) {
    const c = this.course, cl = c.cross.lower;
    let bd = Infinity;
    for (let s = cl - 70; s <= cl + 70; s += 1) { c.centre(s, _p); bd = Math.min(bd, Math.hypot(_p.x - x, _p.z - z)); }
    return bd;
  }

  // ------------------------------------------------------------ the harbour
  // The promenade from the road's blocks out to the quay's edge, its stone face down into the
  // water, bollards along it; railings on the quay; moored boats' lights.
  _buildHarbour() {
    const c = this.course, [h0, h1] = this._quayS, r = lcg(9191);
    const segs = [];
    // only where the road is at the quay's level (not on the flyover's walls)
    for (const [s0, s1, kind] of this._runs(0)) if (kind !== 4) { const a = Math.max(s0, h0), b = Math.min(s1, h1); if (b > a) segs.push([a, b]); }
    for (const [a, b] of segs) {
      this._sweep('pave', -1, a, b, (s, ey) => [[7.05, ey + 0.12], [QUAY_LAT, ey + 0.12]], C_PAVE, 3);
      this._sweep('stone', -1, a, b, (s, ey) => [[QUAY_LAT, ey + 0.12], [QUAY_LAT + 0.25, ey - 0.05], [QUAY_LAT + 0.3, WATER_Y - 3]], C_STONE, 3);
      // the railing along the edge and bollards
      for (let s = a + 2; s < b - 2; s += 2.5) {
        c.toWorld(s, -(QUAY_LAT - 0.35), _o);
        const ey = this._edgeY(s, -1) + 0.12;
        box(this._use('metal', _o.x, _o.z), _o.x, ey, _o.z, 0.06, 1.0, 0.06, _o.heading, C_POLE);
      }
      for (const h of [0.55, 1.0]) this._sweep('metal', -1, a + 2, b - 2, (s, ey) => [[QUAY_LAT - 0.38, ey + 0.12 + h], [QUAY_LAT - 0.32, ey + 0.12 + h], [QUAY_LAT - 0.32, ey + 0.17 + h], [QUAY_LAT - 0.38, ey + 0.17 + h], [QUAY_LAT - 0.38, ey + 0.12 + h]], C_POLE, 4);
    }
    // boats moored off the quay (_boat): motor cruisers, yachts and the odd work boat, their lights
    this._mast = [];
    for (const [a, b] of segs) for (let s = a + 15; s < b - 15; s += 22 + r() * 30) {
      if (r() < 0.3) continue;
      const len = 9 + r() * 10;
      c.toWorld(s, -(QUAY_LAT + 2 + len * 0.17 + r() * 2.5), _o);       // a clear gap to the quay's wall
      this._boat(_o.x, _o.z, _o.heading + (r() - 0.5) * 0.08, len, r);
    }
    const G = this._use('glow', 0, 0);
    for (const m of this._mast) sprite(G, m[0], m[1], m[2], 0.8, 1, 0.92, 0.8, 0.002);
  }

  // A moored boat at (x, z), bow toward yaw, len m long, in the materials' merged geometry (no
  // draw calls of its own): a hull lofted through stations from a square transom to a raked
  // stem, its sheer rising to the bow, a dark boot stripe at the water, a pale deck, and by kind
  // a motor cruiser (a cabin with a windscreen and a flybridge), a yacht (a low coachroof, a
  // mast, a boom) or a work boat (a wheelhouse forward). Lit windows on the 'lit' material.
  _boat(x, z, yaw, len, r) {
    const kind = r() < 0.45 ? 0 : r() < 0.75 ? 1 : 2;              // 0 cruiser, 1 yacht, 2 work boat
    const beam = len * (kind === 1 ? 0.3 : 0.34), fx = Math.sin(yaw), fz = Math.cos(yaw), co = Math.cos(yaw), si = Math.sin(yaw);
    const P = (a, b, y) => [x + a * co + b * fx, y, z - a * si + b * fz];      // a across (port -), b along (bow +)
    const G = this._use('paint', x, z), L = this._use('lit', x, z), M = this._use('metal', x, z);
    const HULL = [[0.92, 0.92, 0.9], [0.05, 0.09, 0.17], [0.5, 0.06, 0.05], [0.9, 0.88, 0.82], [0.06, 0.2, 0.13]];
    const hull = [...HULL[kind === 2 ? (r() < 0.5 ? 2 : 4) : r() < 0.6 ? 0 : (1 + ((r() * 2) | 0) * 2) % 4], 0];
    const boot = [0.05, 0.05, 0.06, 0], deckC = kind === 1 ? [0.42, 0.3, 0.18, 0] : [0.78, 0.77, 0.74, 0], wl = WATER_Y - 0.15;
    // stations: [along (fraction of len), half beam at the deck, half beam at the water, deck height]
    const fr = kind === 2 ? 1.25 : 1.0;
    const st = [[-0.5, 0.9, 0.72, 0.95], [-0.3, 1, 0.84, 0.95], [0, 1, 0.82, 1.0], [0.22, 0.9, 0.6, 1.1], [0.36, 0.66, 0.3, 1.22], [0.46, 0.3, 0.06, 1.34], [0.5, 0.02, 0.0, 1.38]]
      .map(([b, w, wW, h]) => [b * len, w * beam / 2, wW * beam / 2, WATER_Y + h * fr * (0.9 + len * 0.02)]);
    for (const side of [-1, 1]) for (let i = 0; i < st.length - 1; i++) {
      const [b0, w0, v0, h0] = st[i], [b1, w1, v1, h1] = st[i + 1];
      const m0 = wl + 0.35, m1 = wl + 0.35, hm0 = w0 + (v0 - w0) * 0.3, hm1 = w1 + (v1 - w1) * 0.3;
      const out = [side * (w0 + w1) * 0.5 * co, 0, -side * (w0 + w1) * 0.5 * si];
      quad(G, P(side * v0, b0, wl - 0.25), P(side * v1, b1, wl - 0.25), P(side * hm1, b1, m1), P(side * hm0, b0, m0), out, boot);
      quad(G, P(side * hm0, b0, m0), P(side * hm1, b1, m1), P(side * w1, b1, h1), P(side * w0, b0, h0), out, hull);
      // the rubbing strake under the gunwale
      quad(G, P(side * (w0 + 0.03), b0, h0 - 0.16), P(side * (w1 + 0.03), b1, h1 - 0.16), P(side * (w1 + 0.03), b1, h1 - 0.06), P(side * (w0 + 0.03), b0, h0 - 0.06), out, [0.12, 0.12, 0.13, 0]);
      // the deck: a strip from the centreline to this side
      quad(G, P(0, b0, h0 - 0.02), P(0, b1, h1 - 0.02), P(side * w1, b1, h1), P(side * w0, b0, h0), [0, 1, 0], deckC);
    }
    const [bt, wt, vt, ht] = st[0];
    quad(G, P(-vt, bt, wl - 0.25), P(vt, bt, wl - 0.25), P(wt, bt, ht), P(-wt, bt, ht), [-fx, 0, -fz], hull);       // the transom
    const cab = (b0, b1, w, y0, h, c) => { const p = P(0, (b0 + b1) / 2, 0); box(G, p[0], y0, p[2], w, h, b1 - b0, yaw, c); };
    // a row of lit windows along the cabin's sides: panes of about 1.2 m with a pillar between
    const win = (b0, b1, w, y) => {
      const n = Math.max(2, Math.round((b1 - b0) / 1.5)), pl = (b1 - b0) / n;
      for (let k = 0; k < n; k++) { const p = P(0, b0 + (k + 0.5) * pl, 0); box(L, p[0], y, p[2], w, 0.32, pl - 0.3, yaw, [1, 0.8, 0.55, 1]); }
    };
    const yd = st[2][3], white = [0.86, 0.86, 0.84, 0], dark = [0.06, 0.07, 0.08, 0];
    if (kind === 0) {
      cab(-0.32 * len, 0.12 * len, beam * 0.78, yd, 1.15, white);
      win(-0.28 * len, 0.06 * len, beam * 0.79, yd + 0.55);
      // the raked windscreen: a dark band sloping forward of the cabin
      quad(G, P(-beam * 0.37, 0.12 * len, yd + 1.15), P(beam * 0.37, 0.12 * len, yd + 1.15), P(beam * 0.37, 0.2 * len, yd + 0.2), P(-beam * 0.37, 0.2 * len, yd + 0.2), [fx, 0.6, fz], dark);
      cab(-0.3 * len, -0.02 * len, beam * 0.66, yd + 1.15, 0.12, white);                       // flybridge deck
      for (const side of [-1, 1]) { const p = P(side * beam * 0.3, -0.06 * len, 0); cyl(M, p[0], yd + 1.27, p[2], 0.025, 0.025, 0.8, 4, C_POLE); }
      quad(G, P(-beam * 0.36, -0.08 * len, yd + 2.05), P(beam * 0.36, -0.08 * len, yd + 2.05), P(beam * 0.36, -0.3 * len, yd + 2.05), P(-beam * 0.36, -0.3 * len, yd + 2.05), [0, 1, 0], [0.2, 0.22, 0.26, 0]);  // the bimini
      this._mast.push(P(0, -0.12 * len, yd + 2.35));
    } else if (kind === 1) {
      cab(-0.28 * len, 0.14 * len, beam * 0.6, yd, 0.55, white);
      win(-0.22 * len, 0.08 * len, beam * 0.61, yd + 0.14);
      const mh = len * 1.25;
      const [mx, , mz] = P(0, 0.12 * len, 0);
      cyl(M, mx, yd, mz, 0.08, 0.05, mh, 5, [0.72, 0.72, 0.7, 0]);
      const [bx0, , bz0] = P(0, 0.12 * len, 0), [bx1, , bz1] = P(0, -0.36 * len, 0);
      box(M, (bx0 + bx1) / 2, yd + 1.25, (bz0 + bz1) / 2, 0.1, 0.12, 0.48 * len, yaw, [0.6, 0.6, 0.58, 0]);   // the boom with its sail furled on it
      box(G, (bx0 + bx1) / 2, yd + 1.37, (bz0 + bz1) / 2, 0.2, 0.18, 0.44 * len, yaw, [0.1, 0.2, 0.35, 0]);
      this._mast.push([mx, yd + mh + 0.2, mz]);
    } else {
      cab(0.0, 0.22 * len, beam * 0.7, yd, 1.9, white);
      win(0.02 * len, 0.2 * len, beam * 0.71, yd + 1.25);
      cab(-0.45 * len, -0.1 * len, beam * 0.9, yd, 0.45, [0.3, 0.3, 0.3, 0]);              // fish boxes and gear aft
      const [mx, , mz] = P(0, 0.16 * len, 0);
      cyl(M, mx, yd + 1.9, mz, 0.06, 0.04, 2.6, 4, C_POLE);
      this._mast.push([mx, yd + 4.6, mz]);
    }
  }

  // ------------------------------------------------------------ building plots
  _cell(x, z) {
    const i = Math.floor((x - OCC.x0) / OCC.cs), j = Math.floor((z - OCC.z0) / OCC.cs);
    return i < 0 || j < 0 || i >= OCC.n || j >= OCC.m ? -1 : j * OCC.n + i;
  }
  _mark(x, z) { const k = this._cell(x, z); if (k >= 0) this._occ[k] = 1; }
  // the road's corridor (and the flyover's), the bay
  _markRoads() {
    const c = this.course;
    for (let s = 0; s < c.length; s += 1) for (let lat = -FRONT + 0.5; lat <= FRONT - 0.5; lat += 1) { c.toWorld(s, lat, _o); this._mark(_o.x, _o.z); }
    for (let j = 0; j < OCC.m; j += 1) for (let i = 0; i < OCC.n; i += 1) {
      const x = OCC.x0 + (i + 0.5) * OCC.cs, z = OCC.z0 + (j + 0.5) * OCC.cs;
      if (x < GRID.x0 + 8 || x > GRID.x1 - 8 || z < GRID.z0 + 8 || z > GRID.z1 - 8) this._occ[j * OCC.n + i] = 1;
    }
    // the bay: each row's runs inside the water polygon (a scanline, not a test per cell), the
    // cells within PAD of them taken too
    const PAD = 2, runs = this._waterRuns(OCC.x0 + OCC.cs / 2, OCC.z0 + OCC.cs / 2, OCC.cs, OCC.m);
    for (let j = 0; j < OCC.m; j++) for (let jj = Math.max(0, j - PAD); jj <= Math.min(OCC.m - 1, j + PAD); jj++) {
      const r = runs[jj];
      for (let n = 0; n < r.length; n += 2) {
        const ia = Math.max(0, r[n] - PAD), ib = Math.min(OCC.n - 1, r[n + 1] + PAD);
        this._occ.fill(1, j * OCC.n + ia, j * OCC.n + ib + 1);
      }
    }
  }
  // a footprint (centre, w along the front, d deep, front facing yaw th) free of everything?
  _free(cx, cz, w, d, th, mark) {
    const co = Math.cos(th), si = Math.sin(th);
    for (let b = -d / 2 + 0.5; b <= d / 2 - 0.5 + 1e-6; b += 1.5) for (let a = -w / 2 + 0.5; a <= w / 2 - 0.5 + 1e-6; a += 1.5) {
      const k = this._cell(cx + a * co + b * si, cz - a * si + b * co);
      if (k < 0) return false;
      if (mark) this._occ[k] = 1; else if (this._occ[k]) return false;
    }
    if (!mark) {
      for (const [a, b] of [[-w / 2 + 0.3, -d / 2 + 0.3], [w / 2 - 0.3, -d / 2 + 0.3], [w / 2 - 0.3, d / 2 - 0.3], [-w / 2 + 0.3, d / 2 - 0.3]]) {
        const k = this._cell(cx + a * co + b * si, cz - a * si + b * co);
        if (k < 0 || this._occ[k]) return false;
      }
    }
    return true;
  }
  // the district at (x, z): 0 the old town, 1 the centre's towers, 2 the harbour, 3 the rest
  _district(x, z) {
    if (x < -40) return 0;
    if (x > 150 && x < 1000 && z > 170 && z < 400) return 1;
    if (z < 200 && x > 100) return 2;
    return 3;
  }

  // ------------------------------------------------------------ the buildings
  // A box with the facade shader: centre (cx, cz) at street level y0, w along the front, d deep,
  // h high, the front facing yaw th; tint, style (0 flats, 1 offices, 2 tower, 3 warehouse), seed.
  _block(cx, cz, y0, w, d, h, th, tint, style, seed) {
    const G = this._use('facade', cx, cz), co = Math.cos(th), si = Math.sin(th);
    const P = (a, b) => [cx + a * co + b * si, cz - a * si + b * co];
    const a = style + Math.min(0.999, Math.max(0, seed));
    const yb = y0 - 1.5, yt = y0 + h;
    // faces counter-clockwise seen from above, each from its left end (seen from outside)
    const C = [P(-w / 2, d / 2), P(w / 2, d / 2), P(w / 2, -d / 2), P(-w / 2, -d / 2)];
    const L = [w, d, w, d];
    for (let f = 0; f < 4; f++) {
      const p0 = C[f], p1 = C[(f + 1) % 4], nx = -(p1[1] - p0[1]), nz = p1[0] - p0[0], nl = Math.hypot(nx, nz);
      const n = G.nv, uo = f * 7;
      G.v(p0[0], yb, p0[1], nx / nl, 0, nz / nl, ...tint, a, uo, yb - y0);
      G.v(p1[0], yb, p1[1], nx / nl, 0, nz / nl, ...tint, a, uo + L[f], yb - y0);
      G.v(p1[0], yt, p1[1], nx / nl, 0, nz / nl, ...tint, a, uo + L[f], h);
      G.v(p0[0], yt, p0[1], nx / nl, 0, nz / nl, ...tint, a, uo, h);
      G.i.push(n, n + 1, n + 2, n, n + 2, n + 3);
    }
    const n = G.nv;
    for (const p of C) G.v(p[0], yt, p[1], 0, 1, 0, ...tint, a, 0, 0);
    G.i.push(n, n + 1, n + 2, n, n + 2, n + 3);
    this._stats.buildings++;
  }

  // Along the circuit both sides: a row of buildings on the building line, the modelled kit's
  // where their sizes fit its grid, shop fronts and neon at street level.
  _buildFrontage() {
    const c = this.course, r = lcg(4242);
    for (const side of [-1, 1]) {
      let s = 2;
      while (s < c.length - 4) {
        const w0 = KIT_BAY * (3 + ((r() * 6) | 0));            // 9..24 m
        let placed = false;
        for (let w = w0; w >= 9 && !placed; w -= KIT_BAY) {
          const d = KIT_BAY * (4 + ((r() * 4) | 0));            // 12..21 m
          c.centre(s + w / 2, _p);
          const th = Math.atan2(-side * Math.cos(_p.heading), side * Math.sin(_p.heading));
          c.toWorld(s + w / 2, side * (FRONT + 0.4 + d / 2), _o);
          const cx = _o.x, cz = _o.z;
          if (!this._free(cx, cz, w, d, th, false)) continue;
          this._free(cx, cz, w, d, th, true);
          this._house(cx, cz, w, d, th, r, true);
          placed = true;
          s += w + (r() < 0.25 ? 6 + r() * 8 : 0.6);
        }
        if (!placed) s += 3;
      }
    }
  }
  // One building of the row: the box (and the kit's pieces round it), its sign.
  _house(cx, cz, w, d, th, r, front) {
    const dist = this._district(cx, cz);
    let floors, style, tint, kitStyle;
    if (dist === 0) { floors = 3 + ((r() * 4) | 0); style = 0; tint = OLD[(r() * OLD.length) | 0]; kitStyle = r() < 0.6 ? 'brick' : 'clad'; }
    else if (dist === 1) { floors = 6 + ((r() * 9) | 0); style = r() < 0.6 ? 1 : 0; tint = NEW[(r() * NEW.length) | 0]; kitStyle = style === 1 ? 'office' : (r() < 0.5 ? 'precast' : 'clad'); }
    else if (dist === 2) { floors = 3 + ((r() * 4) | 0); style = r() < 0.35 ? 3 : r() < 0.5 ? 1 : 0; tint = style === 3 ? WARE[(r() * WARE.length) | 0] : NEW[(r() * NEW.length) | 0]; kitStyle = style === 1 ? 'office' : 'brick'; }
    else { floors = 4 + ((r() * 6) | 0); style = r() < 0.3 ? 1 : 0; tint = (r() < 0.5 ? OLD : NEW)[(r() * 8) | 0]; kitStyle = style === 1 ? 'office' : (r() < 0.5 ? 'precast' : 'brick'); }
    const y0 = this._groundAt(cx, cz) + 0.1;
    const seed = r();
    const ytop = KIT_GH + (floors - 1) * KIT_ST;
    const co = Math.cos(th), si = Math.sin(th);
    const kit = front && style !== 3 && w >= 9 && d >= 9;
    if (kit) {
      // the box inset behind the kit's walls (front and sides), the kit's pieces round it
      const ins = KIT_INSET, bw = w - 2 * ins, bd = d - ins;
      const bcx = cx - (ins / 2) * si, bcz = cz - (ins / 2) * co;
      this._block(bcx, bcz, y0, bw, bd, ytop + 0.9, th, tint, style, seed);
      const ox = cx + (-w / 2) * co + (d / 2) * si, oz = cz - (-w / 2) * si + (d / 2) * co;
      const key = Math.floor(cx / 160) + ':' + Math.floor(cz / 160);
      let L = this._kitLists.get(key);
      if (!L) { L = { list: new KitList(), x: (Math.floor(cx / 160) + 0.5) * 160, z: (Math.floor(cz / 160) + 0.5) * 160, b: [] }; this._kitLists.set(key, L); }
      L.b.push([kitStyle, w / KIT_BAY, d / KIT_BAY, floors, ox, y0, oz, th, tint, seed]);
      this._stats.kitBuildings++;
    } else this._block(cx, cz, y0, w, d, (style === 3 ? 2 : 0) + ytop + 0.9, th, tint, style, seed);
    if (front && style !== 3 && r() < 0.9) this._sign(cx, cz, y0, w, d, th, r, 0);
    if (front && style !== 3 && w >= 12 && r() < 0.45) this._sign(cx, cz, y0, w, d, th, r, 1);
  }

  // A neon sign on a shop front: a long one over the shops, or a blade standing out from the wall
  // at the first floors; its light goes into the list the shaders take their nearest from.
  _sign(cx, cz, y0, w, d, th, r, kind) {
    const co = Math.cos(th), si = Math.sin(th), G = this._use('neon', cx, cz);
    const fx = cx + (d / 2 + 0.32) * si, fz = cz + (d / 2 + 0.32) * co;      // the front's middle, clear of the kit's shop fronts
    const ci = (r() * NEON_COL.length) | 0;
    const col = new THREE.Color(NEON_COL[ci]);
    const k = 2.8;
    if (kind === 0 ? r() < 0.6 : false) {
      // horizontal over the shop fronts: 4.6 .. 8 m by 0.8 .. 1.4 m, at 4.7 .. 5.3 m
      const i = (r() * NEON_H.length) | 0, rr = NR.h(i), uv = [rr[0] / 1024, 1 - (rr[1] + rr[3]) / 1024, (rr[0] + rr[2]) / 1024, 1 - rr[1] / 1024];
      const sw = Math.min(w - 1.5, 4.6 + r() * 3.4), sh = sw * 80 / 512 * 1.15;
      const a0 = (r() - 0.5) * (w - sw - 1), yb = y0 + 4.7 + r() * 0.6;
      const P = (a, y) => [fx + a * co, y, fz - a * si];
      const p0 = P(a0 - sw / 2, yb), p1 = P(a0 + sw / 2, yb), p2 = P(a0 + sw / 2, yb + sh), p3 = P(a0 - sw / 2, yb + sh);
      const n = G.nv;
      G.v(...p0, si, 0, co, k, k, k, 1, uv[0], uv[1]); G.v(...p1, si, 0, co, k, k, k, 1, uv[2], uv[1]);
      G.v(...p2, si, 0, co, k, k, k, 1, uv[2], uv[3]); G.v(...p3, si, 0, co, k, k, k, 1, uv[0], uv[3]);
      G.i.push(n, n + 1, n + 2, n, n + 2, n + 3);
      const hc = new THREE.Color(NEON_COL[i % NEON_COL.length]);
      this._neon.push({ x: fx + a0 * co + si * 1.2, y: yb + sh / 2, z: fz - a0 * si + co * 1.2, c: hc, w: 0.9 * Math.min(1.6, sw / 4), f: r() < 0.08 });
    } else {
      // a blade: 1.25 by 5 m, standing out from the wall, its foot at 5.5 .. 9 m
      const i = (r() * NEON_V.length) | 0, rr = NR.v(i), uv = [rr[0] / 1024, 1 - (rr[1] + rr[3]) / 1024, (rr[0] + rr[2]) / 1024, 1 - rr[1] / 1024];
      const a0 = (kind === 1 ? 1 : -1) * (w / 2 - 1.2), yb = y0 + 5.5 + r() * 3.5, bh = 5, bw = 1.25;
      const bx = fx + a0 * co, bz = fz - a0 * si;
      // the tubes on both faces of its box, each reading the right way round from its side
      for (const f of [1, -1]) {
        const P = (o, y) => [bx + si * o + co * 0.075 * f, y, bz + co * o - si * 0.075 * f];
        const u0 = f > 0 ? uv[2] : uv[0], u1 = f > 0 ? uv[0] : uv[2], n = G.nv;
        G.v(...P(0.25, yb), co * f, 0, -si * f, k, k, k, 1, u0, uv[1]); G.v(...P(0.25 + bw, yb), co * f, 0, -si * f, k, k, k, 1, u1, uv[1]);
        G.v(...P(0.25 + bw, yb + bh), co * f, 0, -si * f, k, k, k, 1, u1, uv[3]); G.v(...P(0.25, yb + bh), co * f, 0, -si * f, k, k, k, 1, u0, uv[3]);
        G.i.push(n, n + 1, n + 2, n, n + 2, n + 3);
      }
      box(this._use('paint', bx, bz), bx + si * (0.25 + bw / 2), yb - 0.05, bz + co * (0.25 + bw / 2), 0.12, bh + 0.1, bw + 0.05, th, [0.02, 0.02, 0.025, 0]);
      const hc = new THREE.Color(NEON_COL[(i + 1) % NEON_COL.length]);
      this._neon.push({ x: bx + si * 0.8, y: yb + bh / 2, z: bz + co * 0.8, c: hc, w: 1.0, f: r() < 0.08 });
    }
    void col;
    this._stats.signs++;
  }

  // The rest of the city: plots on a jittered lattice wherever nothing stands, facing the nearest
  // street, their heights by district (the centre's towers, the old town's houses).
  _buildFill() {
    const r = lcg(8080), step = 26;
    for (let z = GRID.z0 + 20; z < GRID.z1 - 20; z += step) for (let x = GRID.x0 + 20; x < GRID.x1 - 20; x += step) {
      const px = x + (r() - 0.5) * 8, pz = z + (r() - 0.5) * 8;
      const nr = this._nearRoad(px, pz, 300);
      const dR = nr ? nr[1] : 300;
      let th = 0;
      if (nr && dR < 120) { c0(this.course, nr[0][3]); th = _p.heading; }
      else th = Math.round(hash01(px, pz, 9) * 4) * Math.PI / 2 + 0.3;
      const dist = this._district(px, pz);
      const w = 12 + r() * 12, d = 12 + r() * 12;
      if (!this._free(px, pz, w, d, th, false)) {
        if (!this._free(px, pz, w * 0.6, d * 0.6, th, false)) continue;
        this._fillOne(px, pz, w * 0.6, d * 0.6, th, dist, dR, r);
        continue;
      }
      this._fillOne(px, pz, w, d, th, dist, dR, r);
    }
  }
  _fillOne(px, pz, w, d, th, dist, dR, r) {
    this._free(px, pz, w, d, th, true);
    const y0 = this._groundAt(px, pz);
    let h, style, tint;
    if (dist === 0) { h = 8 + r() * 12; style = 0; tint = OLD[(r() * 8) | 0]; }
    else if (dist === 1) {
      // the towers: the tallest in the middle of the east lobe
      const cd = Math.hypot(px - 560, pz - 250);
      h = 20 + r() * 30 + 110 * Math.exp(-(cd * cd) / (180 * 180)) * (0.5 + r());
      style = h > 50 ? 2 : r() < 0.6 ? 1 : 0; tint = NEW[(r() * 8) | 0];
    } else if (dist === 2) { h = 9 + r() * 14; style = r() < 0.5 ? 3 : 1; tint = (style === 3 ? WARE : NEW)[(r() * 4) | 0]; }
    else { h = 12 + r() * 26 + (dR > 200 ? r() * 30 : 0); style = r() < 0.35 ? 1 : 0; tint = (r() < 0.5 ? OLD : NEW)[(r() * 8) | 0]; }
    // storeys: 4.5 m then 3 m
    h = KIT_GH + Math.max(1, Math.round((h - KIT_GH) / 3)) * 3 + 0.9;
    this._block(px, pz, y0, w, d, h, th, tint, style, r());
    // a lit crown on some towers
    if (style === 2 && r() < 0.5) {
      const G = this._use('neon', px, pz), co = Math.cos(th), si = Math.sin(th), k = 1.4;
      const rr = NR.tube, uv = [rr[0] / 1024 + 0.01, 1 - (rr[1] + rr[3]) / 1024, (rr[0] + rr[2]) / 1024 - 0.01, 1 - rr[1] / 1024];
      const ci = new THREE.Color(NEON_COL[(r() * NEON_COL.length) | 0]);
      const P = (a, b) => [px + a * co + b * si, pz - a * si + b * co];
      const C = [P(-w / 2 - 0.05, d / 2 + 0.05), P(w / 2 + 0.05, d / 2 + 0.05), P(w / 2 + 0.05, -d / 2 - 0.05), P(-w / 2 - 0.05, -d / 2 - 0.05)];
      for (let f = 0; f < 4; f++) {
        const p0 = C[f], p1 = C[(f + 1) % 4], y = y0 + h - 0.9, n = G.nv;
        G.v(p0[0], y, p0[1], 0, 0, 1, ci.r * k, ci.g * k, ci.b * k, 1, uv[0], uv[1]);
        G.v(p1[0], y, p1[1], 0, 0, 1, ci.r * k, ci.g * k, ci.b * k, 1, uv[2], uv[1]);
        G.v(p1[0], y + 0.5, p1[1], 0, 0, 1, ci.r * k, ci.g * k, ci.b * k, 1, uv[2], uv[3]);
        G.v(p0[0], y + 0.5, p0[1], 0, 0, 1, ci.r * k, ci.g * k, ci.b * k, 1, uv[0], uv[3]);
        G.i.push(n, n + 1, n + 2, n, n + 2, n + 3);
      }
    }
    // a red light on the tallest, for the aircraft
    if (h > 90) sprite(this._use('glow', px, pz), px, y0 + h + 1.2, pz, 2.2, 1, 0.12, 0.08, 0.004);
  }
  // Across the bay: the far shore's skyline, a low bank and towers on it.
  _buildFarShore() {
    const r = lcg(6060);
    const G = this._use('conc', 1200, -1300);
    box(G, 1100, -4, -1350, 3600, 5, 160, 0, C_DARK);
    box(this._use('conc', 2300, -100), 2400, -4, -100, 160, 5, 2600, 0, C_DARK);
    for (let x = -600; x < 2800; x += 30 + r() * 40) {
      const z = -1330 + (r() - 0.5) * 80, w = 18 + r() * 24, d = 18 + r() * 24, cd = Math.abs(x - 900);
      const h = 15 + r() * 40 + 160 * Math.exp(-(cd * cd) / (500 * 500)) * r();
      this._block(x, z, 1, w, d, KIT_GH + Math.round((h - KIT_GH) / 3) * 3 + 0.9, Math.PI + (r() - 0.5) * 0.3, NEW[(r() * 8) | 0], h > 60 ? 2 : 1, r());
    }
    for (let z = -1200; z < 1000; z += 34 + r() * 40) {
      const x = 2400 + (r() - 0.5) * 80, w = 18 + r() * 24, d = 18 + r() * 24;
      const h = 12 + r() * 50;
      this._block(x, z, 1, w, d, KIT_GH + Math.round((h - KIT_GH) / 3) * 3 + 0.9, -Math.PI / 2, NEW[(r() * 8) | 0], h > 50 ? 2 : 1, r());
    }
  }

  // A grandstand on the start straight's east side, its roof on columns, lit.
  _buildGrandstand() {
    const c = this.course, side = 1, s0 = 8, s1 = 118;      // clear of the flyover (over s 140)
    c.centre((s0 + s1) / 2, _p);
    const th = Math.atan2(-side * Math.cos(_p.heading), side * Math.sin(_p.heading));
    c.toWorld((s0 + s1) / 2, side * (FRONT + 9), _o);
    const cx = _o.x, cz = _o.z, w = s1 - s0, d = 18, y0 = _o.y + 0.12;
    this._free(cx, cz, w, d, th, true);
    const co = Math.cos(th), si = Math.sin(th);
    const P = (a, b) => [cx + a * co + b * si, cz - a * si + b * co];
    // rows of seats rising away from the road, and the crowd on them: one card per row standing
    // at the seats (streetmats.js CROWD_MAIN draws the fans), each row from its own offset
    const rc = lcg(5150);
    for (let k = 0; k < 12; k++) {
      const b = d / 2 - 1 - k * 1.3, y = y0 + 0.6 + k * 0.55;
      const [x, z] = P(0, b);
      box(this._use('conc', x, z), x, y0, z, w, y - y0, 1.3, th, C_CONC_DK);
      box(this._use('paint', x, z), x, y, z - 0.0, w - 1, 0.4, 0.5, th, C_SEAT);
      const hw = (w - 1) / 2, bc = b - 0.12, yc = y + 0.36, uo = 300 + Math.floor(rc() * 4000) * 0.55;
      const [ax, az] = P(-hw, bc), [bx, bz] = P(hw, bc);
      quad(this._use('crowd', x, z), [ax, yc, az], [bx, yc, bz], [bx, yc + 1.5, bz], [ax, yc + 1.5, az], [si, 0, co], [1, 1, 1, 0], [uo, 0, uo + 2 * hw, 1.5]);
    }
    const [xb, zb] = P(0, -d / 2 + 0.3);
    box(this._use('conc', xb, zb), xb, y0, zb, w, 9.5, 0.6, th, C_CONC_DK);
    // the roof and its columns, lamps under it
    const [xr, zr] = P(0, 0);
    box(this._use('metal', xr, zr), xr, y0 + 12, zr, w + 2, 0.5, d + 3, th, C_DARK);
    for (let a = -w / 2; a <= w / 2 + 0.1; a += w / 6) {
      const [x, z] = P(a, -d / 2 + 0.5);
      box(this._use('metal', x, z), x, y0, z, 0.5, 12, 0.5, th, C_DARK);
      const [lx, lz] = P(a, d / 2 - 2);
      box(this._use('lit', lx, lz), lx, y0 + 11.8, lz, 3, 0.15, 0.6, th, [1, 0.95, 0.85, 1]);
      this._lamps.push({ x: lx, y: y0 + 11.7, z: lz, r: 14, w: 0.8 });
    }
    // the stand's name in big letters on its roof's front
    const [xs, zs] = P(0, d / 2 + 1.4);
    const S = this._use('sign', xs, zs), uv = atlasUV(R.banner(0)), n = S.nv;
    const q0 = P(-w / 2 + 6, d / 2 + 1.55), q1 = P(w / 2 - 6, d / 2 + 1.55);
    S.v(q0[0], y0 + 10.3, q0[1], si, 0, co, 1, 1, 1, 0, uv[0], uv[1]); S.v(q1[0], y0 + 10.3, q1[1], si, 0, co, 1, 1, 1, 0, uv[2], uv[1]);
    S.v(q1[0], y0 + 12, q1[1], si, 0, co, 1, 1, 1, 0, uv[2], uv[3]); S.v(q0[0], y0 + 12, q0[1], si, 0, co, 1, 1, 1, 0, uv[0], uv[3]);
    S.i.push(n, n + 1, n + 2, n, n + 2, n + 3);
  }

  // Tall street lamps on the pavements both sides, every 34 m (staggered), their arms over the
  // fence; not under the flyover.
  _buildLamps() {
    const c = this.course, cl = c.cross.lower;
    for (const side of [-1, 1]) for (let s = side > 0 ? 8 : 25; s < c.length - 4; s += 34) {
      if (Math.abs(c.wrap(s - cl)) < 24) continue;
      const kind = this.sideKind(s, side);
      const lat = kind === 4 ? 6.8 : 7.7;
      c.toWorld(s, side * lat, _o);
      const ey = this._edgeY(s, side) + (kind === 4 ? 1.05 : 0.12);
      const x = _o.x, z = _o.z;
      c.centre(s, _p);
      const ix = -Math.cos(_p.heading) * side, iz = Math.sin(_p.heading) * side;     // toward the road
      const G = this._use('metal', x, z), h = 9;
      cyl(G, x, ey, z, 0.13, 0.08, h, 6, C_POLE);
      const ax = x + ix * 2.6, az = z + iz * 2.6;
      box(G, (x + ax) / 2, ey + h - 0.15, (z + az) / 2, 0.08, 0.1, 2.7, Math.atan2(ix, iz), C_POLE);
      box(G, ax, ey + h - 0.3, az, 0.45, 0.2, 0.8, Math.atan2(ix, iz), C_POLE);
      box(this._use('lit', ax, az), ax, ey + h - 0.36, az, 0.36, 0.06, 0.7, Math.atan2(ix, iz), [1, 0.88, 0.7, 1]);
      this._lamps.push({ x: ax, y: ey + h - 0.4, z: az, r: 10, w: 0.8 });
      sprite(this._use('glow', ax, az), ax, ey + h - 0.45, az, 1.8, ...LAMP_COL, 0.004);
    }
  }

  // Strings of bulbs across the old town's streets and the square, from building line to building
  // line, sagging; warm white and a few coloured.
  _buildFestoons() {
    const c = this.course, P = c.places, r = lcg(5353);
    const spans = [[P.oldtown + 10, P.turn5 - 10], [P.bottom + 10, P.bottom + 120], [P.square + 10, P.square + 150]];
    const cols = [[1, 0.78, 0.45], [1, 0.78, 0.45], [1, 0.62, 0.3], [1, 0.35, 0.5], [0.4, 0.8, 1]];
    for (const [a, b] of spans) for (let s = a; s < b; s += 22) {
      const pa = this._at(s, FRONT - 0.5), pb = this._at(s + (r() - 0.5) * 6, -(FRONT - 0.5));
      const ya = this._edgeY(s, 1) + 7.5, yb = this._edgeY(s, -1) + 7.5, n = 22;
      const M = this._use('metal', (pa[0] + pb[0]) / 2, (pa[2] + pb[2]) / 2), G = this._use('glow', (pa[0] + pb[0]) / 2, (pa[2] + pb[2]) / 2);
      let q0 = [pa[0], ya, pa[2]];
      for (let k = 1; k <= n; k++) {
        const t = k / n, sag = 1.6 * 4 * t * (1 - t);
        const q1 = [pa[0] + (pb[0] - pa[0]) * t, ya + (yb - ya) * t - sag, pa[2] + (pb[2] - pa[2]) * t];
        const dx = q1[0] - q0[0], dz = q1[2] - q0[2];
        box(M, (q0[0] + q1[0]) / 2, (q0[1] + q1[1]) / 2 - 0.01, (q0[2] + q1[2]) / 2, 0.025, 0.025, Math.hypot(dx, dz), Math.atan2(dx, dz), C_POLE);
        if (k < n) {
          const col = cols[(r() * cols.length) | 0];
          sprite(G, q1[0], q1[1] - 0.12, q1[2], 0.55, col[0] * 1.4, col[1] * 1.4, col[2] * 1.4, 0.0015);
          box(this._use('lit', q1[0], q1[2]), q1[0], q1[1] - 0.2, q1[2], 0.08, 0.12, 0.08, 0, [col[0], col[1], col[2], 1]);
        }
        q0 = q1;
      }
    }
  }

  // ------------------------------------------------------------ neon
  // The signs' material: on after dark (uOn), a few flicker (vColor.a 2), fading with distance.
  _patchNeon() {
    const m = this._mat.neon;
    m.userData.uOn = { value: 1 }; m.userData.uT = { value: 0 };
    m.onBeforeCompile = (sh) => {
      sh.uniforms.uOn = m.userData.uOn; sh.uniforms.uT = m.userData.uT;
      sh.fragmentShader = sh.fragmentShader
        .replace('void main() {', 'uniform float uOn, uT;\nvoid main() {')
        .replace('#include <opaque_fragment>', `#include <opaque_fragment>
{
  float dz = 1.0 / gl_FragCoord.w;
  float fl = 1.0;
#ifdef USE_COLOR_ALPHA
  if (vColor.a > 1.5) fl = step(0.25, fract(sin(floor(uT * 9.0) * 12.9898) * 43758.5453)) * 0.8 + 0.2;
#endif
  gl_FragColor.rgb *= uOn * fl * mix(1.0, 0.35, smoothstep(250.0, 1200.0, dz));
  gl_FragColor.a = 1.0;
}`);
    };
    m.customProgramCacheKey = () => 'st-neon';
    this._neonMat = m;
  }
  // the NNL signs nearest the car light the shaders (every quarter second)
  _pickNeon(focus, night) {
    const t = this._time;
    if (this._neonT !== undefined && t - this._neonT < 0.25) return;
    this._neonT = t;
    const NL = this._shared.uNL.value, NC = this._shared.uNC.value, best = [];
    for (const l of this._neon) {
      const d = Math.hypot(l.x - focus.x, l.z - focus.z);
      if (d < 140) best.push([d, l]);
    }
    best.sort((a, b) => a[0] - b[0]);
    for (let i = 0; i < NNL; i++) {
      const b = best[i];
      if (b) {
        const l = b[1], fade = 1 - smooth(90, 140, b[0]);
        NL[i].set(l.x, l.y, l.z, l.w * fade);
        NC[i].copy(l.c).multiplyScalar(0.38);
      } else { NL[i].set(0, -1e4, 0, 0); NC[i].setRGB(0, 0, 0); }
    }
    void night;
  }

  // ------------------------------------------------------------ the building kit
  _loadCity() {
    this._cityState = 1;
    setTimeout(() => {
      if (this._disposed) return;
      new CityKit(this.scene, this._mat.kit).load(new URL('../assets/env/citykit.glb', import.meta.url).href).then((city) => {
        if (this._disposed) { city.dispose(); return; }
        this._city = city; this._cityState = 2; this._kitSig = '';
        // the placements, chunk by chunk, now the pieces' names are known
        for (const L of this._kitLists.values()) {
          for (const b of L.b) city.building(L.list, b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7], b[8], b[9]);
          L.b = null;
        }
        this._shared.uKitR.value = this._q.kit || 0;
        const r = this._renderer, cam = this._camera, m0 = city.meshes[0];
        if (r && cam && m0) {
          m0.visible = true;
          try { const p = r.compileAsync ? r.compileAsync(this.scene, cam) : r.compile(this.scene, cam); if (p && p.catch) p.catch(() => {}); } catch (e) { /* compiled on first use */ }
          m0.visible = m0.count > 0;
        }
      }).catch((e) => { this._cityState = -1; console.warn('[street] building kit not loaded; boxes kept', e); });
    }, 600);
  }
  // the chunks within the kit's reach of the camera, refilled when that set changes
  _fillKit(cam) {
    const K = this._city;
    if (!K || !this._q.kit) return;
    const R2 = this._q.kit + 70, sel = [];
    let sig = '';
    for (const [key, L] of this._kitLists) if (Math.hypot(L.x - cam.x, L.z - cam.z) < R2) { sel.push(L.list); sig += key + ','; }
    if (sig === this._kitSig) return;
    this._kitSig = sig;
    K.fill(sel, 0);
  }

  get stats() { return Object.assign({}, this._stats, this._city ? { kit: this._city.stats } : {}); }
}

// the course's centre at s into _p (for the fill's orientation)
function c0(course, s) { course.centre(s, _p); }
void KIT_STYLES; void smooth01;
