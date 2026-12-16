// CanyonWorld: the desert canyon of the time trials, the fourth venue (beside the pass, pass.js;
// the coast, coast.js; the city circuit, street.js). The course itself (track space, routes) is
// canyoncourse.js; the ground round it canyonland.js; its own materials (the land, the verge, the
// canyon kit's rock and plants) canyonmats.js beside the pass's shared ones (passmats.js); the
// time-attack dressing that follows the route passdress.js; what every venue shares (the
// track-space API, the road, verge, barriers, trackside, ground mesh, kits, lamps, the per-frame
// update) trackkit.js's TrackWorld, which this extends.
//
// The places, start to finish: the Copper Wash trading post (its fuel canopy, the store with its
// porch and sign, a windmill and a water tank) at the start of the open desert; the sweepers and
// kinks across the desert floor, with the butte standing inside the tightening bend; the drop
// into the dry riverbed, its banks stepped and 13 m high; Sunbridge Arch, a natural arch of red
// sandstone over the road where the riverbed narrows; the slot through the reef, its walls
// almost sheer from 10 m off the road; the basin at the slot's head; the switchbacks up the
// mesa's face; the rim road along the mesa's edge, the drop on the right behind a stone
// parapet; and the promontory to Ravenrock Point, its overlook past the road's end.
//
// Rendering as the pass: merged meshes per material in squares of ground, night lighting baked
// into shaders and additive sprites. Kits fetched a moment after the build: the scanned asphalt,
// the zones' photo sets (not on 'low'), and the canyon zone's model kit (cliff walls, the butte,
// far mesas, fins, pillars, boulders, cacti, agaves, scrub; tools/blender/zonekit/canyon/),
// merged into the squares of ground as it arrives.
import * as THREE from 'three';
import { CanyonCourse, CanyonTrack, CANYON_LANES, CANYON_LANE_W, CANYON_WALL } from './canyoncourse.js';
import { CanyonLand, DESERT } from './canyonland.js';
import { fbm, LEVEL_STEP } from './passland.js';
import { noiseTexture } from './sky.js';
import { sharedUniforms, makeMaterials, makeAtlas, makeGlow, makeWaterNormal, R, atlasUV } from './passmats.js';
import { makeCanyonMaterials, CANYON_PZ, CANYON_NAMES } from './canyonmats.js';
import { PassDress } from './passdress.js';
import { Geo, quad, box, cyl, sprite, lin, toGeometry } from './passgeo.js';
import { TrackWorld, CHUNK, LAMP_COL, smooth, lcg, hash01 } from './trackkit.js';
import { modelLoader, plainFloats } from './models.js';

const ZONE = Object.freeze({ id: 'canyon', tunnel: false, index: 0, start: -Infinity, end: Infinity });
const WALL_NEAR = 190;   // m from the car to a 128 m cell's middle: its cliff walls at full detail
const QUALITY = {
  // plants: the scrub, agaves and small cacti near the road drawn (off on low)
  // low also leaves out the far cacti and scrub and the cliff walls past 150 m, and keeps the rest at their far level
  // view: where the land's fog (passmats PV_FOG) starts and how fast it closes. Only the fog: nothing
  // is culled by it here. Desert air is clear, so it is longer than the pass's, and the post pass's
  // aerial perspective is thinned too (airK, read by main.js), or the far mesas wash out.
  low:    { view: 1800, plants: false, scrub: false, nearWalls: false, farWalls: false },
  medium: { view: 3000, plants: true },
  high:   { view: 3800, plants: true },
};
const TWO_PI = Math.PI * 2;
const ARCH = { at: 50, a: 13.5, b: 15, e: 2.6 };      // the arch: arch + at; the opening's half width and height over the road

const C_SAND_STONE = [...lin(0xd8a47a), 0], C_DARK = [...lin(0x2a2c2e), 0], C_WOOD = [...lin(0x7a5a3a), 0], C_WOOD_DK = [...lin(0x4e3826), 0];
const C_ADOBE = [...lin(0xc58f63), 0], C_ADOBE_DK = [...lin(0xa8714a), 0], C_SLAB = [...lin(0xa79d90), 0], C_ASPH = [...lin(0x4a4540), 0];
const C_WHITE = [...lin(0xeeeae0), 0], C_RED = [...lin(0xb3362a), 0], C_TANK = [...lin(0x9da3a6), 0], C_RUST = [...lin(0x7b4a2c), 0];
// the sandstone's beds (the kit's palette: tools/blender/zonekit/canyon/ck_geom.py ROCK)
const ROCK = [0x96402a, 0xb0562e, 0x96402a, 0xc07646, 0xb0562e, 0xc8805f, 0xb0562e, 0xce9c70, 0x96402a, 0xd6b28a, 0x70382c, 0xb0562e].map((h) => lin(h));
const DUST = lin(0xc4966c);
const rockCol = (y, x, z, k = 1) => {
  const b = Math.floor((y + 3 * fbm(x / 40, z / 40, 2, 81)) / 2.3), c = ROCK[((b % ROCK.length) + ROCK.length) % ROCK.length];
  const v = (0.78 + 0.3 * fbm(x / 6, (z + y) / 6, 2, 82)) * k;
  return [c[0] * v, c[1] * v, c[2] * v, 0];
};

const _o = { x: 0, y: 0, z: 0, heading: 0, bank: 0, grade: 0 };
const _p = { x: 0, y: 0, z: 0, heading: 0, bank: 0, grade: 0 };
const _bed = {};

// ---------------------------------------------------------------- CanyonWorld
export class CanyonWorld extends TrackWorld {
  constructor({ scene, quality = 'high' }) {
    super();
    const t0 = performance.now();
    this.zoneId = 'canyon';
    // open desert at night: only a faint cool airglow under the clouds (sky.js glow)
    this.skyGlow = { tint: 0x1a1f2b, k: 0.75 };
    this.airK = 0.5;                 // the post pass's aerial perspective at half the sky's (post.js uAir)
    this.boardTitle = 'CANYON ATTACK';
    this._qualities = QUALITY;
    this._fixedKinds = new Set([3, 8, 9]);
    this._pz = CANYON_PZ;
    this._joinStrips = true;
    this.scene = scene;
    this.course = new CanyonCourse();
    this.laneCount = CANYON_LANES;
    this.laneWidth = CANYON_LANE_W;
    this.wallOffset = CANYON_WALL;
    this.length = this.course.length;
    this.ends = { min: 0, max: this.course.length };
    this.startS = 0;
    this.track = new CanyonTrack(this.course, 1);
    this.wet = 0; this.rain = 0; this._time = 0;
    this.quality = 'high'; this._q = QUALITY.high; this._night = 0;
    this.group = new THREE.Group();
    this.group.matrixAutoUpdate = false;
    scene.add(this.group);

    this._tex = { noise: noiseTexture(), atlas: makeAtlas(CANYON_NAMES), glow: makeGlow(), waterN: makeWaterNormal() };
    this._shared = sharedUniforms(this._tex.noise);
    this._mat = makeCanyonMaterials(makeMaterials(this._tex, this._shared), this._tex, this._shared);
    this._geos = {};
    this._meshes = [];
    this._lamps = [];
    this._stats = { buildMs: 0, landMs: 0, meshes: 0, triangles: 0 };

    const tl = performance.now();
    this.land = new CanyonLand(this.course);
    this._stats.landMs = performance.now() - tl;
    this.tunnelSpan = null;
    this._classify();
    this._buildLand();
    this._buildRoad();
    this._buildBarriers();
    this._buildArch();
    this._buildPost();
    this._buildOverlook();
    this._buildEnds();
    this._buildTrackside();
    this._finishMeshes();
    // the venue's own rock (the arch, the slot's ledges) takes and casts shadows
    for (const m of this._meshes) if (m.material === this._mat.krock) { m.castShadow = true; m.receiveShadow = true; }
    this.dress = new PassDress(this);
    this._kit = { plan: this._planKit(), state: 0, meshes: [] };
    this._stats.buildMs = performance.now() - t0;
    this._kitState = 0; this._zoneState = 0;
    this.setQuality(quality);
  }

  zoneAt() { return ZONE; }

  // ------------------------------------------------------------ hooks (trackkit.js)
  // Beyond the barrier: armco on the open desert and in the riverbed, a stone retaining wall up a
  // cut, tyres round the outside of the tight corners; a low rock ledge in the slot (9), a stone
  // parapet over the mesa's drop (8), the trading post's wall and pavement (3).
  _kindAt(s, side, rel, kc) {
    const L = this.land;
    let kind = rel > 2.5 ? 2 : 0;
    if (Math.abs(kc) > 1 / 62 && Math.sign(kc) !== side) kind = 5;
    if (s > L.slot[0] - 12 && s < L.slot[1] + 8) kind = 9;
    if ((side < 0 && s > L.rim[0] - 6) || (side > 0 && s > L.point[0])) kind = 8;
    if (side > 0 && s > DESERT.POST[0] - 6 && s < DESERT.POST[1] + 6) kind = 3;
    return kind;
  }
  _barrier(side, s0, s1, kind) {
    if (kind === 8) this._parapet(side, s0, s1);
    if (kind === 9) this._ledge(side, s0, s1);
  }
  _groundTint(x, z, h, slope, d, out) {
    // scrub: clumps, thicker on the flats, none by the road or on the steep ground
    let sc = smooth(0.4, 0.68, fbm(x / 80, z / 80, 3, 31) * 0.8 + fbm(x / 23, z / 23, 2, 32) * 0.3);
    sc *= smooth(10, 24, d) * (1 - smooth(0.25, 0.55, slope));
    out[0] = sc;
    // the riverbed's floor
    const b = this.land.bedAt(x, z, _bed);
    out[1] = b.f * (1 - smooth(b.hw - 4, b.hw + 1, b.d));
  }
  _skipApex(s) { const L = this.land; return s < DESERT.POST[1] + 20 || (s > L.slot[0] - 30 && s < L.slot[1] + 20); }
  _straightBanners(r) {
    const P = this.course.places;
    for (const s of [P.flats + 1290, P.flats + 1420, P.flats + 1560, P.wash + 280, P.basin + 40, P.rim + 140, P.rim + 660, P.viewpoint + 80]) {
      const pref = r() < 0.5 ? 1 : -1;
      const ok = (sd) => [0, 2, 5].includes(this.sideKind(s, sd)) && [0, 2, 5].includes(this.sideKind(s + 12, sd));
      const side = ok(pref) ? pref : ok(-pref) ? -pref : 0;
      if (side) this._banner(side, s, (r() * 8) | 0);
    }
  }
  _qualityExtra() {
    if (this._kit) {
      for (const m of this._kit.meshes) {
        if (m.userData.detail) m.visible = this._q.plants;
        else if (m.material === this._mat.kplant) m.visible = this._q.scrub !== false;
        else if (m.userData.farWalls) m.visible = this._q.farWalls !== false;
      }
      if (this._kit.state === 0) this._loadCanyonKit();
    }
  }
  _updateExtra(dt, focus) {
    // no town's glow in the desert air at night: a little from the trading post only
    this._shared.uHzCity.value.multiplyScalar(0.08);
    this._swapWalls(focus);
  }
  _disposeExtra() {
    if (this._kit) this._kit.disposed = true;
  }

  // ------------------------------------------------------------ helpers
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
  // the ground's lowest and highest point under a footprint (x, z centre; w across, d along yaw)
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
  // a low stone parapet over the mesa's drop: dressed sandstone, a cap, its outer face down the cliff
  _parapet(side, s0, s1) {
    this._sweep('stone', side, s0, s1, (s, ey) => [[6.5, ey - 0.1], [6.52, ey + 0.82], [6.58, ey + 0.92], [7.02, ey + 0.92], [7.08, ey + 0.82], [7.1, ey - 3.5]], C_SAND_STONE, 3);
  }
  // the slot's side: a low ledge of the canyon's own rock, rough along its top, back to the wall's toe
  _ledge(side, s0, s1) {
    this._sweep('krock', side, s0, s1, (s, ey) => {
      const a = fbm(s / 6.3, side * 3.1, 2, 71), b = fbm(s / 2.4, side * 5.3, 2, 72), h = 0.55 + 0.9 * a + 0.35 * b;
      return [[6.5, ey - 0.3], [6.53, ey + h * 0.8], [6.75 + 0.3 * b, ey + h], [7.6 + 0.6 * a, ey + h * 0.85 + 0.2], [8.9 + 0.5 * b, ey + h + 0.9], [10.4, ey + h + 2.6]];
    }, (s) => { this.course.toWorld(s, side * 7, _o); return rockCol(_o.y + 0.6, _o.x, _o.z, 0.95); }, 1.5);
  }

  // ------------------------------------------------------------ Sunbridge Arch
  // A band of red sandstone over the road where the riverbed narrows: its opening ARCH.a either
  // side of the middle and ARCH.b over the road, the lintel 7.5 m deep at the crown thickening to
  // 18 m at its feet, which stand on the bed's edges and lean into the banks; lumpy, in beds of
  // colour, darker underneath. A tube round a superellipse, its rings blocky.
  _buildArch() {
    const c = this.course, P = c.places, sA = P.arch + ARCH.at;
    c.centre(sA, _p);
    const yr = _p.y, cx = _p.x, cz = _p.z, h = _p.heading;
    const Lx = Math.cos(h), Lz = -Math.sin(h), Fx = Math.sin(h), Fz = Math.cos(h);
    const { a, b, e } = ARCH, NU = 64, NV = 18;
    const W = (lat, y, f) => [cx + Lx * lat + Fx * f, y, cz + Lz * lat + Fz * f];
    // the opening's edge at t (-0.5 .. PI + 0.5): below 0 and past PI the legs go down into the ground
    const edge = (t) => {
      if (t < 0) return [a + 1.5 * t * t, yr + 24 * t];
      if (t > Math.PI) { const u = t - Math.PI; return [-(a + 1.5 * u * u), yr - 24 * u]; }
      const co = Math.cos(t), si = Math.sin(t);
      return [a * Math.sign(co) * Math.pow(Math.abs(co), 2 / e), yr + b * Math.pow(si, 2 / e)];
    };
    const grid = [];
    for (let i = 0; i <= NU; i++) {
      const t = -0.42 + (Math.PI + 0.84) * i / NU, tc = Math.min(Math.PI, Math.max(0, t));
      const [la, ya] = edge(t), [lb, yb] = edge(t + 0.01);
      // the in-plane normal, out of the opening
      let nl = yb - ya, ny = -(lb - la);
      const nn = Math.hypot(nl, ny); nl /= nn; ny /= nn;
      if (nl * la + ny * (ya - yr) < 0) { nl = -nl; ny = -ny; }
      const side = Math.pow(1 - Math.sin(tc), 1.4);
      const T = 7.5 + 10.5 * side + 1.5 * (fbm(t * 1.7, 3.3, 2, 91) - 0.5);       // depth of the band, in its plane
      const wf = 5 + 5 * Math.pow(1 - Math.sin(tc), 1.2) + 1.2 * (fbm(t * 2.3, 7.1, 2, 92) - 0.5);   // half width along the road
      const ml = la + nl * T / 2, my = ya + ny * T / 2;
      const row = [];
      for (let j = 0; j <= NV; j++) {
        const ph = TWO_PI * j / NV, cp = Math.cos(ph), sp = Math.sin(ph);
        const u = Math.sign(cp) * Math.pow(Math.abs(cp), 0.7), v = Math.sign(sp) * Math.pow(Math.abs(sp), 0.7);
        // lumps: weathered blocks and hollows, stronger on the outer faces
        const lump = 1 + 0.12 * (fbm(t * 3.1 + u * 0.7, j * 0.37, 2, 93) - 0.5) + 0.06 * (fbm(t * 9, j * 1.1, 2, 94) - 0.5);
        const lat = ml + nl * (T / 2) * u * lump, y = my + ny * (T / 2) * u * lump, f = wf * v * lump;
        row.push(W(lat, y, f));
      }
      grid.push(row);
    }
    const G = this._use('krock', cx, cz), base = G.nv;
    for (let i = 0; i <= NU; i++) for (let j = 0; j <= NV; j++) {
      const p = grid[i][j], pu = grid[Math.min(NU, i + 1)][j], pd = grid[Math.max(0, i - 1)][j];
      const pr = grid[i][(j + 1) % NV], pl = grid[i][(j + NV - 1) % NV];
      const ux = pu[0] - pd[0], uy = pu[1] - pd[1], uz = pu[2] - pd[2], vx = pr[0] - pl[0], vy = pr[1] - pl[1], vz = pr[2] - pl[2];
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const nl = Math.hypot(nx, ny, nz) || 1; nx /= nl; ny /= nl; nz /= nl;
      // the band's middle at this ring: the normal points away from it
      const mx = (grid[i][0][0] + grid[i][NV >> 1][0]) / 2, my = (grid[i][0][1] + grid[i][NV >> 1][1]) / 2, mz = (grid[i][0][2] + grid[i][NV >> 1][2]) / 2;
      if (nx * (p[0] - mx) + ny * (p[1] - my) + nz * (p[2] - mz) < 0) { nx = -nx; ny = -ny; nz = -nz; }
      const cc = rockCol(p[1], p[0], p[2], ny < -0.3 ? 0.62 : ny < 0.2 ? 0.88 : 1.0);
      // dust toward the feet
      const du = 1 - smooth(yr, yr + 4, p[1]);
      for (let k = 0; k < 3; k++) cc[k] += (DUST[k] * 0.8 - cc[k]) * du * 0.5;
      G.v(p[0], p[1], p[2], nx, ny, nz, cc[0], cc[1], cc[2], 0, 0, 0);
    }
    for (let i = 0; i < NU; i++) for (let j = 0; j < NV; j++) {
      const q = base + i * (NV + 1) + j, q2 = q + NV + 1;
      G.i.push(q, q + 1, q2, q + 1, q2 + 1, q2);
    }
    // orient the triangles outward: test one against its normal
    {
      const p0 = grid[NU >> 1][0], p1 = grid[NU >> 1][1], p2 = grid[(NU >> 1) + 1][0];
      const ux = p1[0] - p0[0], uy = p1[1] - p0[1], uz = p1[2] - p0[2], vx = p2[0] - p0[0], vy = p2[1] - p0[1], vz = p2[2] - p0[2];
      const ny = uz * vx - ux * vz;
      const nIdx = base + (NU >> 1) * (NV + 1);
      if (ny * G.n[nIdx * 3 + 1] < 0) for (let k = G.i.length - NU * NV * 6; k < G.i.length; k += 3) { const t = G.i[k + 1]; G.i[k + 1] = G.i[k + 2]; G.i[k + 2] = t; }
      void uy; void vy;
    }
    this.arch = { s: sA, x: cx, z: cz, y: yr, clear: b };
  }

  // ------------------------------------------------------------ the trading post
  // Left of the start straight on its level yard: the fuel canopy over two pump islands, the
  // store (adobe, a porch of timber, its sign on the parapet), a windmill and a water tank on legs,
  // a pylon by the road with the fuel's brand.
  _buildPost() {
    const c = this.course, L = this.land, q = L.post, y0 = q.y, r = lcg(6161);
    const yaw = Math.atan2(q.fx, q.fz);
    const P = (s, lat, y) => { c.toWorld(s, lat, _o); return [_o.x, y, _o.z]; };
    // the forecourt: a concrete slab from the road's pavement to the store
    this._sweep('conc', 1, 78, 176, () => [[9.3, y0 + 0.1], [33, y0 + 0.1], [33.2, y0 - 0.6]], C_SLAB, 4);
    // the canopy: four posts, a deep fascia, lamp strips under it
    const cs0 = 92, cs1 = 126, cl0 = 14, cl1 = 27, ch = 5.2;
    for (const s of [cs0 + 2, cs1 - 2]) for (const l of [cl0 + 1.5, cl1 - 1.5]) { const p = P(s, l, 0); cyl(this._use('metal', p[0], p[2]), p[0], y0, p[2], 0.22, 0.22, ch, 8, C_WHITE); }
    {
      const p = P((cs0 + cs1) / 2, (cl0 + cl1) / 2, 0), G = this._use('paint', p[0], p[2]);
      box(G, p[0], y0 + ch, p[2], cl1 - cl0, 0.9, cs1 - cs0, yaw, C_WHITE);
      box(G, p[0], y0 + ch + 0.6, p[2], cl1 - cl0 + 0.1, 0.3, cs1 - cs0 + 0.1, yaw, C_RED);
      for (const l of [cl0 + 4, cl1 - 4]) {
        const pl = P((cs0 + cs1) / 2, l, 0);
        box(this._use('lit', pl[0], pl[2]), pl[0], y0 + ch - 0.12, pl[2], 0.5, 0.12, cs1 - cs0 - 6, yaw, [1, 0.95, 0.85, 1]);
      }
      this._lamps.push({ x: p[0], y: y0 + ch, z: p[2], r: 16, w: 0.9 });
    }
    // the pump islands, three pumps on each
    for (const l of [17.5, 23.5]) {
      const p = P((cs0 + cs1) / 2, l, 0);
      box(this._use('conc', p[0], p[2]), p[0], y0 + 0.1, p[2], 1.4, 0.22, 18, yaw, C_SLAB);
      for (const ds of [-6, 0, 6]) {
        const pp = P((cs0 + cs1) / 2 + ds, l, 0), G = this._use('paint', pp[0], pp[2]);
        box(G, pp[0], y0 + 0.32, pp[2], 0.75, 1.6, 0.55, yaw, C_RED);
        box(G, pp[0], y0 + 1.92, pp[2], 0.8, 0.28, 0.6, yaw, C_WHITE);
        box(this._use('lit', pp[0], pp[2]), pp[0], y0 + 1.2, pp[2], 0.77, 0.35, 0.3, yaw, [1, 0.92, 0.7, 1]);
      }
    }
    // the store: adobe walls, a parapet with the beam ends showing, a porch to the road
    const ss = 158, sl = 42, sw = 16, sd = 26, sh = 4.8;
    {
      const p = P(ss, sl, 0), G = this._use('paint', p[0], p[2]), Gw = this._use('glass', p[0], p[2]);
      const [lo] = this._footing(p[0], p[2], sw, sd, yaw);
      box(G, p[0], Math.min(lo, y0) - 0.4, p[2], sw, sh + 0.4 + (y0 - Math.min(lo, y0)), sd, yaw, C_ADOBE);
      box(G, p[0], y0 + sh, p[2], sw + 0.3, 0.9, sd + 0.3, yaw, C_ADOBE_DK);
      // beam ends under the parapet on the road's face
      for (let k = 0; k < 9; k++) {
        const pb = P(ss - sd / 2 + 1.5 + k * (sd - 3) / 8, sl - sw / 2 - 0.25, 0);
        box(G, pb[0], y0 + sh - 0.55, pb[2], 0.5, 0.3, 0.3, yaw, C_WOOD_DK);
      }
      // windows and the door on the porch face (lat sl - sw/2), lit after dark
      const fl = sl - sw / 2 - 0.03;
      const nfx = -q.lx, nfz = -q.lz;
      for (const ds of [-9, -5, 5, 9]) quad(Gw, P(ss + ds - 1.1, fl, y0 + 1.0), P(ss + ds + 1.1, fl, y0 + 1.0), P(ss + ds + 1.1, fl, y0 + 2.6), P(ss + ds - 1.1, fl, y0 + 2.6), [nfx, 0, nfz], [0.55, 0.42, 0.25, 1]);
      quad(Gw, P(ss - 1.0, fl, y0), P(ss + 1.0, fl, y0), P(ss + 1.0, fl, y0 + 2.5), P(ss - 1.0, fl, y0 + 2.5), [nfx, 0, nfz], [0.5, 0.36, 0.2, 1]);
      // the porch: posts and a timber roof sloping out
      for (let k = 0; k <= 5; k++) {
        const pp = P(ss - sd / 2 + 1 + k * (sd - 2) / 5, sl - sw / 2 - 3.2, 0);
        cyl(this._use('metal', pp[0], pp[2]), pp[0], y0, pp[2], 0.13, 0.13, 3.3, 6, C_WOOD);
      }
      const a = P(ss - sd / 2, sl - sw / 2, y0 + 3.6), bq = P(ss + sd / 2, sl - sw / 2, y0 + 3.6), cq = P(ss + sd / 2, sl - sw / 2 - 3.6, y0 + 3.2), dq = P(ss - sd / 2, sl - sw / 2 - 3.6, y0 + 3.2);
      quad(G, a, bq, cq, dq, [nfx * 0.1, 1, nfz * 0.1], C_WOOD);
      quad(G, [a[0], a[1] - 0.15, a[2]], [dq[0], dq[1] - 0.15, dq[2]], [cq[0], cq[1] - 0.15, cq[2]], [bq[0], bq[1] - 0.15, bq[2]], [0, -1, 0], C_WOOD_DK);
      this._lamps.push({ ...(([x, y, z]) => ({ x, y, z }))(P(ss, sl - sw / 2 - 2, y0 + 3)), r: 9, w: 0.6 });
      // the sign along the parapet: the trading post's board
      const S = this._use('sign', p[0], p[2]), uv = atlasUV(R.tunnelSign), u = [uv[2], uv[1], uv[0], uv[3]];
      const sf = sl - sw / 2 - 0.2;
      quad(S, P(ss + 8, sf, y0 + sh + 0.6), P(ss - 8, sf, y0 + sh + 0.6), P(ss - 8, sf, y0 + sh + 3.2), P(ss + 8, sf, y0 + sh + 3.2), [nfx, 0, nfz], [1, 1, 1, 0], u);
      for (const ds of [-6, 6]) { const pp = P(ss + ds, sf + 0.3, 0); box(this._use('metal', pp[0], pp[2]), pp[0], y0 + sh + 0.4, pp[2], 0.12, 2.6, 0.12, yaw, C_DARK); }
    }
    // the pylon by the road: two posts, the fuel's brand on a board both ways
    {
      const s = 64, l = 11.5, p = P(s, l, 0), M = this._use('metal', p[0], p[2]), S = this._use('sign', p[0], p[2]);
      for (const ds of [-2.2, 2.2]) { const pp = P(s + ds, l, 0); cyl(M, pp[0], y0, pp[2], 0.16, 0.16, 8.4, 6, C_DARK); }
      const uv = atlasUV(R.banner(3));
      for (const [sg, dl] of [[1, -0.08], [-1, 0.08]]) {
        const u = sg > 0 ? uv : [uv[2], uv[1], uv[0], uv[3]];
        quad(S, P(s - 2.8 * sg, l + dl, y0 + 6.2), P(s + 2.8 * sg, l + dl, y0 + 6.2), P(s + 2.8 * sg, l + dl, y0 + 7.9), P(s - 2.8 * sg, l + dl, y0 + 7.9), [-q.lx * sg, 0, -q.lz * sg], [1, 1, 1, 0], u);
      }
      this._lamps.push({ x: p[0], y: y0 + 7, z: p[2], r: 6, w: 0.4 });
    }
    // street lamps along the forecourt's edge
    for (const s of [84, 142]) { const p = P(s, 10.2, 0); this._streetLamp(p[0], y0 + 0.1, p[2], yaw - Math.PI / 2); }
    // the water tank on its legs, the windmill
    {
      const p = P(186, 60, 0), M = this._use('metal', p[0], p[2]), G = this._use('paint', p[0], p[2]);
      const [lo] = this._footing(p[0], p[2], 6, 6, yaw);
      for (const [a, b] of [[-2, -2], [2, -2], [2, 2], [-2, 2]]) { const pp = P(186 + a, 60 + b, 0); cyl(M, pp[0], lo - 0.3, pp[2], 0.12, 0.1, 9.3 + y0 - lo, 5, C_RUST); }
      cyl(G, p[0], y0 + 9, p[2], 2.7, 2.7, 3.6, 14, C_TANK);
      cyl(G, p[0], y0 + 12.6, p[2], 2.8, 0.3, 1.2, 14, C_TANK);
    }
    {
      // the windmill: a steel tower, its wheel of blades facing the road, a vane behind
      const s = 72, l = 64, p = P(s, l, 0), M = this._use('metal', p[0], p[2]);
      const [lo] = this._footing(p[0], p[2], 4, 4, yaw), top = y0 + 12;
      for (const [a, b] of [[-1.1, -1.1], [1.1, -1.1], [1.1, 1.1], [-1.1, 1.1]]) { const pp = P(s + a, l + b, 0); cyl(M, pp[0], lo - 0.3, pp[2], 0.09, 0.06, top - lo + 0.3, 5, C_DARK); }
      for (const yy of [lo + 3.5, lo + 7.5, top - 0.3]) box(M, p[0], yy, p[2], 2.3, 0.08, 2.3, yaw, C_DARK);
      const G = this._use('paint', p[0], p[2]), hub = P(s, l - 1.4, top + 0.6);
      const Fx = q.fx, Fz = q.fz, nl = [-q.lx, 0, -q.lz], nr = [q.lx, 0, q.lz];
      const at = (rr, an) => [hub[0] + Fx * Math.cos(an) * rr, hub[1] + Math.sin(an) * rr, hub[2] + Fz * Math.cos(an) * rr];
      for (let k = 0; k < 16; k++) {
        const an = k / 16 * TWO_PI, a0 = an - 0.09, a1 = an + 0.09;
        const pa = at(0.35, a0), pb = at(0.35, a1), pc = at(1.7, a1 + 0.03), pd = at(1.7, a0 - 0.03);
        quad(G, pa, pb, pc, pd, nl, C_TANK); quad(G, pa, pd, pc, pb, nr, C_TANK);
      }
      box(G, hub[0], hub[1] - 0.2, hub[2], 0.4, 0.4, 0.4, yaw, C_DARK);
      const vn = P(s, l + 1.6, 0);
      box(M, (hub[0] + vn[0]) / 2, top + 0.55, (hub[2] + vn[2]) / 2, 3.2, 0.1, 0.1, yaw, C_DARK);
      box(G, vn[0], top + 0.2, vn[2], 0.06, 0.9, 2.2, yaw + Math.PI / 2, C_TANK);
    }
    void r;
  }

  // ------------------------------------------------------------ Ravenrock Point's overlook
  // Past the road's end on the promontory's tip: a paved pad with a stone wall round its edge,
  // two coin telescopes looking out, a shade ramada with a bench, lamps.
  _buildOverlook() {
    const L = this.land, q = L.pad, y = q.y + 0.04, PAD = DESERT.PAD;
    const yaw = Math.atan2(q.fx, q.fz);
    const P = (f, a, yy) => [q.x + q.fx * f + q.lx * a, yy, q.z + q.fz * f + q.lz * a];
    const G = this._use('conc', q.x, q.z);
    for (let f = -0.5; f < PAD - 1.5; f += 6) {
      const f1 = Math.min(PAD - 1.5, f + 6);
      quad(G, P(f, -14.5, y), P(f1, -14.5, y), P(f1, 14.5, y), P(f, 14.5, y), [0, 1, 0], C_ASPH);
    }
    // the pad's edge, a kerb face down to the ground round it
    for (const [f0, a0, f1, a1] of [[-0.5, -14.5, PAD - 1.5, -14.5], [PAD - 1.5, -14.5, PAD - 1.5, 14.5], [PAD - 1.5, 14.5, -0.5, 14.5]]) {
      quad(G, P(f0, a0, y), P(f1, a1, y), P(f1, a1, y - 2), P(f0, a0, y - 2), [0, 0, 1], C_ASPH);
    }
    // bays painted for a few cars
    const Gp = this._use('paint', q.x, q.z);
    for (let k = 0; k < 5; k++) { const p = P(5 + k * 3, 11.5, y + 0.01); box(Gp, p[0], y, p[2], 5, 0.02, 0.12, yaw, C_WHITE); }
    // the wall round the edge
    const S = this._use('stone', q.x, q.z);
    const wall = (f0, a0, f1, a1) => {
      const p0 = P(f0, a0, 0), p1 = P(f1, a1, 0), dx = p1[0] - p0[0], dz = p1[2] - p0[2], l = Math.hypot(dx, dz);
      box(S, (p0[0] + p1[0]) / 2, y - 1.5, (p0[2] + p1[2]) / 2, 0.55, 2.45, l, Math.atan2(dx, dz), C_SAND_STONE);
    };
    wall(-0.2, -14.8, PAD - 1.2, -14.8); wall(PAD - 1.2, -14.8, PAD - 1.2, 14.8); wall(PAD - 1.2, 14.8, -0.2, 14.8);
    // telescopes at the far wall
    const M = this._use('metal', q.x, q.z);
    for (const a of [-5, 5]) {
      const p = P(PAD - 3, a, 0);
      cyl(M, p[0], y, p[2], 0.1, 0.1, 1.2, 6, C_DARK);
      box(M, p[0], y + 1.25, p[2], 0.3, 0.35, 0.7, yaw, [...lin(0x3c6e9a), 0]);
    }
    // the ramada: timber posts, a slatted roof, a bench under it
    {
      const f = 15, a = -9.5, W = this._use('paint', q.x, q.z);
      for (const [df, da] of [[-3, -2.2], [3, -2.2], [3, 2.2], [-3, 2.2]]) { const p = P(f + df, a + da, 0); box(W, p[0], y, p[2], 0.22, 2.7, 0.22, yaw, C_WOOD); }
      for (let k = 0; k < 9; k++) { const p = P(f - 3.4 + k * 0.85, a, 0); box(W, p[0], y + 2.7, p[2], 5.4, 0.12, 0.3, yaw, C_WOOD_DK); }
      const pb = P(f, a + 1.2, 0);
      box(W, pb[0], y + 0.45, pb[2], 0.45, 0.08, 4, yaw, C_WOOD);
      box(W, pb[0], y, pb[2], 0.1, 0.45, 3.4, yaw, C_DARK);
    }
    // lamps at the pad's corners
    for (const [f, a, yw] of [[6, 13.6, -Math.PI / 2], [PAD - 6, -13.6, Math.PI / 2]]) { const p = P(f, a, 0); this._streetLamp(p[0], y, p[2], yaw + yw); }
  }

  // the course's two ends: red and white blocks and a stack of tyres across the road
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

  // ------------------------------------------------------------ the kit
  // Placements [name, x, y, z, yaw, sx, sy, sz, class (0 rock, 1 plant, 2 plant drawn only from
  // medium up), road distance].
  _planKit() {
    const c = this.course, L = this.land, P = c.places, out = [], r = lcg(4242);
    const put = (name, x, y, z, yaw, sx, sy, sz, cls) => out.push([name, x, y, z, yaw, sx, sy, sz, cls, L.roadDist(x, z)]);
    const WALLS = ['wall_a', 'wall_b', 'wall_c'], BOULDERS = ['boulder_a', 'boulder_b', 'boulder_c', 'boulder_d'];
    const walls = [];
    const wallAt = (x, y, z, yaw, sy, sz) => { put(WALLS[(r() * 3) | 0], x, y, z, yaw, 1, sy, sz, 0); walls.push([x, z, y]); };
    // 1. the slot's walls: on the toe either side, as tall as the reef over the road
    for (let s = L.slot[0] + 4; s < L.slot[1] + 10; s += 20) {
      c.centre(s, _p);
      const k = c.curvature(s);
      for (const side of [-1, 1]) {
        const outside = Math.abs(k) > 1 / 120 && Math.sign(k) !== side;
        const toe = DESERT.SLOT_W + (outside ? 0.9 : 0.25) + 0.4 * r();
        c.toWorld(s, side * 26, _o);
        const H = L.height(_o.x, _o.z) - _p.y;
        if (H < 7) continue;
        c.toWorld(s, side * toe, _o);
        const sy = Math.min(1.35, (H + 4) / 40), sz = Math.abs(k) > 1 / 90 ? 0.7 : 0.92;
        wallAt(_o.x, _p.y - 0.5, _o.z, _p.heading + (side > 0 ? 0 : Math.PI) + (r() - 0.5) * 0.06, sy, sz);
      }
    }
    // 2. cliffs everywhere near the road: wall segments on their toes, facing down the slope;
    // the tallest (the mesa's) with the wall at the top and a second tier under it
    const E = c.extent, nat = (x, z) => L.natural(x, z), st = 15;
    const BK = LEVEL_STEP[2], lvAt = (x, z) => L.blockLevel(Math.floor((x - L.x0) / BK), Math.floor((z - L.z0) / BK));
    const inSlot = (x, z) => { const ns = L.nearS(x, z); return ns > L.slot[0] - 40 && ns < L.slot[1] + 30 && L.nearRoad(x, z) < 45; };
    for (let z = E.z0 - 700; z < E.z1 + 700; z += st) for (let x = E.x0 - 700; x < E.x1 + 700; x += st) {
      const px = x + (r() - 0.5) * st * 0.8, pz = z + (r() - 0.5) * st * 0.8, d = L.roadDist(px, pz);
      if (d < 15 || d > 650 || inSlot(px, pz) || lvAt(px, pz) !== 0 && lvAt(px, pz) !== 1) continue;
      // the rock's own cliffs (the reef, the mesa, the bed's banks) and the near badlands, not lone steps far out
      if (d > 380 && Math.abs(L.mesaDist(px, pz)) > 150 && Math.abs(L.reefDist(px, pz)) > 120 && L.bedAt(px, pz, _bed).d > 150) continue;
      const gx = (nat(px + 4, pz) - nat(px - 4, pz)) / 8, gz = (nat(px, pz + 4) - nat(px, pz - 4)) / 8, g = Math.hypot(gx, gz);
      if (g < 1.05) continue;
      const ux = gx / g, uz = gz / g;
      // the toe: down the slope until it eases; the top: up it until it eases
      let tx = px, tz = pz, th = nat(px, pz), bx = px, bz = pz, bh = th;
      for (let k = 0; k < 40; k++) { const h2 = nat(tx + ux * 3, tz + uz * 3); if (h2 - th < 1.6) break; tx += ux * 3; tz += uz * 3; th = h2; }
      for (let k = 0; k < 40; k++) { const h2 = nat(bx - ux * 3, bz - uz * 3); if (bh - h2 < 1.6) break; bx -= ux * 3; bz -= uz * 3; bh = h2; }
      const H = th - bh;
      if (H < 9) continue;
      if (walls.some((w) => Math.abs(w[0] - bx) < 24 && Math.abs(w[1] - bz) < 24 && Math.hypot(w[0] - bx, w[1] - bz) < 24)) continue;
      // keep its ends off the road
      const ax = -uz, az = ux;
      if (L.nearRoad(bx + ax * 15, bz + az * 15) < 12 || L.nearRoad(bx - ax * 15, bz - az * 15) < 12 || L.nearRoad(bx, bz) < 12) continue;
      // the wall's body runs 22 m into the slope: skip a ridge the body would stand out of
      const topY = bh + Math.min(0.9 * H + 1, 0.9 * 60);
      let thin = false;
      for (const [f, a] of [[12, 0], [22, 0], [12, 14], [12, -14]]) if (nat(tx + ux * f + ax * a, tz + uz * f + az * a) < topY - 1.5) { thin = true; break; }
      if (thin) continue;
      const yaw = Math.atan2(-uz, ux);
      if (H <= 62) wallAt(bx + ux * 0.8, bh - 0.8, bz + uz * 0.8, yaw, Math.min(1.5, (H + 2) / 40), 1);
      else {
        // the upper tier from the cliff's top down, a lower one on its toe
        wallAt(tx - ux * 6, th - 60, tz - uz * 6, yaw, 1.5, 1);
        if (H - 60 > 12) put(WALLS[(r() * 3) | 0], bx + ux * 0.8, bh - 0.8, bz + uz * 0.8, yaw, 1, Math.min(1.5, (H - 52) / 40), 1, 0);
      }
      // talus at the foot
      for (let b = 0; b < 2; b++) {
        if (r() < 0.35) continue;
        const o2 = 2 + r() * 6, sd = (r() - 0.5) * 20, qx = bx - ux * o2 + ax * sd, qz = bz - uz * o2 + az * sd, s2 = 0.6 + 2.2 * r() * r();
        if (L.nearRoad(qx, qz) > 10 + s2 * 1.5) put(BOULDERS[(r() * 4) | 0], qx, L.height(qx, qz) - 0.25 * s2, qz, r() * TWO_PI, s2, s2 * (0.8 + 0.4 * r()), s2, 0);
      }
    }
    // 3. the butte inside the tightening bend, on its mound
    {
      const B = L.butte, s = 1.12, yaw = 0.5;
      let lo = Infinity;
      for (const [a, b] of [[0, 0], [30, 0], [-30, 0], [0, 25], [0, -25]]) lo = Math.min(lo, L.height(B.x + a, B.z + b));
      put('butte_a', B.x, lo - 3, B.z, yaw, s, s * 1.05, s, 0);
      for (let k = 0; k < 14; k++) {
        const an = r() * TWO_PI, rr = 44 + r() * 30, qx = B.x + Math.cos(an) * rr, qz = B.z + Math.sin(an) * rr, s2 = 0.8 + 2.6 * r() * r();
        if (L.nearRoad(qx, qz) > 14) put(BOULDERS[(r() * 4) | 0], qx, L.height(qx, qz) - 0.3 * s2, qz, r() * TWO_PI, s2, s2, s2, 0);
      }
    }
    // 4. far mesas and buttes on the desert floor, for the skyline
    {
      const far = [], FAR = ['butte_a', 'mesa_a', 'mesa_b'], reach = [82, 175, 138];
      for (let t = 0; t < 400 && far.length < 16; t++) {
        const x = L.x0 + 300 + r() * (L.x1 - L.x0 - 600), z = L.z0 + 300 + r() * (L.z1 - L.z0 - 600);
        const pc = r() < 0.35 ? 0 : r() < 0.55 ? 1 : 2, s = 0.9 + 0.8 * r(), rch = reach[pc] * s;
        const d = L.roadDist(x, z);
        if (d < 450 + rch || d > 3000 || L.mesaDist(x, z) > -150 - rch || L.reefDist(x, z) > -100 - rch || Math.hypot(x - L.butte.x, z - L.butte.z) < 400) continue;
        if (L.bedAt(x, z, _bed).d < 120 + rch || far.some((f) => Math.hypot(f[0] - x, f[1] - z) < 450 + rch)) continue;
        let lo = Infinity;
        for (const [a, b] of [[0, 0], [0.7, 0], [-0.7, 0], [0, 0.7], [0, -0.7]]) lo = Math.min(lo, L.natural(x + a * rch, z + b * rch));
        far.push([x, z]);
        put(FAR[pc], x, lo - 3 * s, z, r() * TWO_PI, s, s * (0.8 + 0.5 * r()), s, 0);
      }
    }
    // 5. plants, boulders, fins and pillars over the ground near the road
    const STANDS = ['fin_a', 'fin_b', 'pillar_a', 'pillar_b'], CACTI = ['cactus_a', 'cactus_b', 'cactus_c'];
    const gs = 8;
    for (let z = E.z0 - 320; z < E.z1 + 320; z += gs) for (let x = E.x0 - 320; x < E.x1 + 320; x += gs) {
      const jx = x + (r() - 0.5) * gs * 0.9, jz = z + (r() - 0.5) * gs * 0.9;
      const u = r(), v = r(), w = r();
      const d = L.roadDist(jx, jz);
      if (d > 300) continue;
      const dn = L.nearRoad(jx, jz);
      if (dn < 10.8) continue;
      const far = dn > 60;
      if (far && ((Math.floor(x / gs) + Math.floor(z / gs)) & 1)) continue;
      if (L.postDist(jx, jz) < 4 || L.padDist(jx, jz) < 3) continue;
      const h = L.surface(jx, jz);
      const e = 2.5, hx = L.surface(jx + e, jz) - h, hz = L.surface(jx, jz + e) - h, slope = 1 - 1 / Math.hypot(hx / e, 1, hz / e);
      const bed = L.bedAt(jx, jz, _bed), inBed = bed.f > 0.4 && bed.d < bed.hw - 1;
      if (slope > 0.4) {
        // talus: boulders on the steep ground near the road
        if (u < 0.03 && !far) { const s = 0.5 + 1.6 * v * v; put(BOULDERS[(w * 4) | 0], jx, h - 0.3 * s, jz, v * TWO_PI, s, s, s, 0); }
        continue;
      }
      if (inBed) {
        // the riverbed: rounded boulders and the odd bush
        if (u < 0.03) { const s = 0.4 + 1.3 * v * v; put(BOULDERS[(w * 4) | 0], jx, h - 0.25 * s, jz, v * TWO_PI, s, s * 0.8, s, 0); }
        else if (u < 0.045) put(w < 0.5 ? 'scrub_a' : 'scrub_b', jx, h - 0.1, jz, v * TWO_PI, 0.8 + 0.4 * v, 0.7 + 0.4 * w, 0.8 + 0.4 * v, 2);
        continue;
      }
      const scrub = smooth(0.4, 0.68, fbm(jx / 80, jz / 80, 3, 31) * 0.8 + fbm(jx / 23, jz / 23, 2, 32) * 0.3);
      const top = h > 70;
      // fins and pillars only round the rock: the reef, the mesa's foot and the butte
      const rocky = Math.abs(L.mesaDist(jx, jz)) < 220 || Math.abs(L.reefDist(jx, jz)) < 180 || Math.hypot(jx - L.butte.x, jz - L.butte.z) < 260;
      if (!far) {
        if (u < 0.04 + 0.16 * scrub) { const s = 0.7 + 0.6 * v; put(w < 0.5 ? 'scrub_a' : 'scrub_b', jx, h - 0.12, jz, v * TWO_PI, s * (0.9 + 0.3 * w), s, s * (0.9 + 0.3 * v), 2); }
        else if (u < 0.24 && !top) { put(CACTI[(w * 3) | 0], jx, h - 0.05, jz, v * TWO_PI, 0.55 + 0.6 * v, 0.55 + 0.6 * v, 0.55 + 0.6 * v, w < 0.6 ? 1 : 2); }
        else if (u < 0.27) put('agave', jx, h - 0.05, jz, v * TWO_PI, 0.7 + 0.6 * v, 0.7 + 0.6 * v, 0.7 + 0.6 * v, 2);
        else if (u < 0.29) put('barrel', jx, h - 0.05, jz, v * TWO_PI, 0.7 + 0.7 * v, 0.7 + 0.7 * v, 0.7 + 0.7 * v, 2);
        else if (u < 0.31) { const s = 0.3 + 1.3 * v * v; put(BOULDERS[(w * 4) | 0], jx, h - 0.2 * s, jz, v * TWO_PI, s, s, s, 0); }
        else if (u > 0.997 && dn > 22 && rocky) {
          const s = 0.8 + 0.6 * v;
          put(STANDS[(w * 4) | 0], jx, h - 0.6, jz, v * TWO_PI, s, s * (0.85 + 0.4 * w), s, 0);
        }
      } else {
        const ps = 0.015 + 0.08 * scrub, pc = top ? 0.004 : 0.012;
        if (u < ps) { const s = 0.8 + 0.6 * v; put(w < 0.5 ? 'scrub_a' : 'scrub_b', jx, h - 0.12, jz, v * TWO_PI, s * 1.2, s, s * 1.2, 1); }
        else if (u < ps + pc) put(CACTI[(w * 3) | 0], jx, h - 0.05, jz, v * TWO_PI, 0.7 + 0.6 * v, 0.7 + 0.6 * v, 0.7 + 0.6 * v, 1);
        else if (u < ps + pc + 0.01) { const s = 0.5 + 1.6 * v * v; put(BOULDERS[(w * 4) | 0], jx, h - 0.25 * s, jz, v * TWO_PI, s, s, s, 0); }
        else if (u > 0.995 && rocky) { const s = 0.8 + 0.6 * v; put(STANDS[(w * 4) | 0], jx, h - 0.6, jz, v * TWO_PI, s, s * (0.85 + 0.5 * w), s, 0); }
      }
    }
    // 6. rubble round the arch's feet
    if (this.arch) {
      for (let k = 0; k < 10; k++) {
        const side = k & 1 ? 1 : -1, s = this.arch.s + (r() - 0.5) * 30, lat = side * (15 + r() * 8);
        c.toWorld(s, lat, _o);
        const s2 = 0.6 + 1.8 * r() * r();
        put(BOULDERS[(r() * 4) | 0], _o.x, L.height(_o.x, _o.z) - 0.3 * s2, _o.z, r() * TWO_PI, s2, s2, s2, 0);
      }
    }
    return out;
  }

  _loadCanyonKit() {
    const K = this._kit;
    K.state = 1;
    setTimeout(() => {
      if (this._disposed) return;
      modelLoader().loadAsync(new URL('../assets/env/zones/canyon/kit.glb', import.meta.url).href).then((gltf) => {
        if (this._disposed) return;
        plainFloats(gltf.scene);
        this._buildKit(gltf.scene);
        K.state = 2;
      }).catch((e) => { K.state = -1; console.warn('[canyon] kit not loaded', e); });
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
        const Pa = g.attributes.position, N = g.attributes.normal, Cc = g.attributes.color, I = g.index;
        const v = new THREE.Vector3(), w = new THREE.Vector3();
        for (const gr of groups) {
          const mt = mats[gr.materialIndex] || mats[0], mc = mt.color || new THREE.Color(1, 1, 1);
          const base = p.length / 3, map = new Map();
          for (let k = gr.start; k < gr.start + gr.count; k++) {
            const vi = I ? I.getX(k) : k;
            let j = map.get(vi);
            if (j === undefined) {
              j = base + map.size; map.set(vi, j);
              v.fromBufferAttribute(Pa, vi).applyMatrix4(M); p.push(v.x, v.y, v.z);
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
    const reach = {
      wall_a: 60, wall_b: 60, wall_c: 60, fin_a: 120, fin_b: 120, pillar_a: 120, pillar_b: 120,
      boulder_a: 45, boulder_b: 45, boulder_c: 45, boulder_d: 45, cactus_a: 35, cactus_b: 35, cactus_c: 35,
      agave: 22, barrel: 22, scrub_a: 28, scrub_b: 28,
    };
    // the cliff walls near the road are many (the banks, the cuts, the slot): each 128 m cell of
    // them is built twice, full and at its far level, and the full one shown only near the car
    const geos = {}, WALL_CELL = 128;
    const add = (key, pc, x, y, z, yaw, sx, sy, sz, cls) => {
      const G = geos[key] || (geos[key] = Object.assign(new Geo(), { mat: cls === 0 ? 'krock' : 'kplant', detail: cls === 2 }));
      const co = Math.cos(yaw), si = Math.sin(yaw), b = G.nv;
      const Pp = pc.p, N = pc.n, C = pc.c;
      for (let k = 0; k < Pp.length; k += 3) {
        const px = Pp[k] * sx, py = Pp[k + 1] * sy, pz = Pp[k + 2] * sz;
        let nx = N[k] / sx, ny = N[k + 1] / sy, nz = N[k + 2] / sz;
        const nl = Math.hypot(nx, ny, nz) || 1; nx /= nl; ny /= nl; nz /= nl;
        G.v(x + px * co + pz * si, y + py, z - px * si + pz * co, nx * co + nz * si, ny, -nx * si + nz * co, C[k], C[k + 1], C[k + 2], 0, 0, 0);
      }
      for (const j of pc.i) G.i.push(b + j);
    };
    for (const [name, x, y, z, yaw, sx, sy, sz, cls, d] of this._kit.plan) {
      const far = d > (reach[name] ?? 1e9);
      if (!far && name.startsWith('wall_') && pieces[name + '_lod1']) {
        const cell = Math.floor(x / WALL_CELL) + ':' + Math.floor(z / WALL_CELL);
        add('kwallN:' + cell, pieces[name], x, y, z, yaw, sx, sy, sz, cls);
        add('kwallF:' + cell, pieces[name + '_lod1'], x, y, z, yaw, sx, sy, sz, cls);
        continue;
      }
      const pc = (far && pieces[name + '_lod1']) || pieces[name];
      if (!pc) continue;
      // the far cliff walls (the mesa's and the reef's faces seen across the desert) apart: low leaves them out
      const kind = name.startsWith('wall_') && d > 150 ? 'kwallX' : cls === 0 ? 'krock' : cls === 1 ? 'kplant' : 'kplantD';
      add(kind + ':' + Math.floor(x / CHUNK) + ':' + Math.floor(z / CHUNK), pc, x, y, z, yaw, sx, sy, sz, cls);
    }
    const swap = new Map();
    for (const key in geos) {
      const G = geos[key], geo = toGeometry(G);
      if (!geo) continue;
      const m = new THREE.Mesh(geo, this._mat[G.mat]);
      m.matrixAutoUpdate = false; m.receiveShadow = true; m.castShadow = G.detail;   // only the small plants by the road: the shadow map is short
      m.name = 'canyon-' + key; m.userData.detail = G.detail;
      if (G.detail) m.visible = this._q.plants;
      else if (G.mat === 'kplant') m.visible = this._q.scrub !== false;
      if (key.startsWith('kwallX')) { m.userData.farWalls = true; m.visible = this._q.farWalls !== false; }
      this.group.add(m);
      this._kit.meshes.push(m); this._meshes.push(m);
      const kk = key.split(':')[0], ks = this._stats.kit || (this._stats.kit = {});
      ks[kk] = (ks[kk] || 0) + G.i.length / 3;
      if (kk === 'kwallN' || kk === 'kwallF') {
        const [, i, j] = key.split(':'), cell = i + ':' + j;
        const w = swap.get(cell) || { x: (+i + 0.5) * WALL_CELL, z: (+j + 0.5) * WALL_CELL, near: null, far: null };
        w[kk === 'kwallN' ? 'near' : 'far'] = m; swap.set(cell, w);
        if (kk === 'kwallN') m.visible = false;
        else this._stats.triangles += G.i.length / 3;
      } else this._stats.triangles += G.i.length / 3;
    }
    this._kit.swap = [...swap.values()];
    this._stats.meshes = this._meshes.length;
  }

  // the near cells of cliff walls at full detail within WALL_NEAR of the car, the rest at their far level
  _swapWalls(focus) {
    const K = this._kit;
    if (!K || !K.swap || !focus) return;
    for (const w of K.swap) {
      const close = this._q.nearWalls !== false && Math.hypot(focus.x - w.x, focus.z - w.z) < WALL_NEAR;
      if (w.near) w.near.visible = close;
      if (w.far) w.far.visible = !close || !w.near;
    }
  }
}
