// TrackWorld: what the time trials' venues share (the mountain pass, pass.js; the coast road,
// coast.js). Each venue is a course in track space (coursekit.js) and a world built round it
// once, at construction, into merged meshes per material, split into squares of ground (CHUNK m;
// the far land in FAR_CHUNK squares) so frustum culling has something to work with.
//
// The base class holds the track-space API every venue has (docs/time-trial-plan.md), the
// geometry along the road (the road ribbon with its kerbs and run-off, the verge, barriers of
// several kinds, the trackside cones, flags, banners and lamps at the tight corners), the ground
// mesh from a land object (passland.js and its siblings: lattice heights on blocks of LAND.BLOCK
// m at LEVEL_STEP spacing), the photo kits, the lamps' pools after dark and the per-frame update.
// A venue subclass builds the rest (its places, water, trees) and answers the hooks:
//   _kindAt(s, side, rel, k)    what lies beyond the barrier: 0 open/drop (armco), 1 hill (concrete),
//                               2 high cut (stone retaining wall), 3 low stone wall with a pavement,
//                               5 tight corner's outside (tyres in front of armco); others its own
//   _fixedKinds                 kinds never smoothed away, however short their run
//   _barrier(side, s0, s1, kind, si)   a kind the base does not build
//   _groundTint(x, z, h, slope, d, out)  the land's vertex colour r, g (out[0], out[1]); b is a cut's face
//   _unmarked(s)                no kerbs or run-off paint here (towns, tunnels)
//   _noVerge(s)                 no verge here (tunnels)
//   _skipApex(s)                no corner dressing here
//   _straightBanners(r)         banners along the straights (r: the trackside's random numbers)
//   _qualityExtra(qi), _updateExtra(dt, focus, night), _disposeExtra()
// Night lighting is baked into shaders and additive sprites: the lamps' pools are a shader term
// for the NLP lamps nearest the car (this._lamps and the dressing's), and there are no real lights.
import * as THREE from 'three';
import { Track } from './coursekit.js';
import { LAND, LEVEL_STEP, diagSplit } from './passland.js';
import { loadOvalKit } from './ovalkit.js';
import { loadZoneTex } from './envkit.js';
import { KINDS, R, atlasUV, PZ, NLP } from './passmats.js';
import { Geo, quad, box, cyl, sprite, lin, toGeometry } from './passgeo.js';

export const CHUNK = 384, FAR_CHUNK = 1536;
export const LAMP_COL = [1.0, 0.8, 0.55];
const TWO_PI = Math.PI * 2;
export const smooth01 = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
export const smooth = (a, b, x) => smooth01((x - a) / (b - a));
export function lcg(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }
export function hash01(x, z, k) {
  let h = (Math.imul(Math.round(x * 8) | 0, 73856093) ^ Math.imul(Math.round(z * 8) | 0, 19349663) ^ Math.imul(k, 83492791)) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 2246822519) >>> 0; h = Math.imul(h ^ (h >>> 13), 3266489917) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

export const C_ARMCO = [...lin(0xa9adb2), 0], C_POST = [...lin(0x7d8186), 0], C_CONC = [...lin(0xb9b6ae), 0], C_CONC_DK = [...lin(0x8e8b84), 0];
export const C_RED = [...lin(0xc4271c), 0], C_WHITE = [...lin(0xe9e7e1), 0], C_STONE = [...lin(0x9a948a), 0], C_TYRE = [...lin(0x1c1c1e), 0];

const _o = { x: 0, y: 0, z: 0, heading: 0, bank: 0, grade: 0 };
const _p = { x: 0, y: 0, z: 0, heading: 0, bank: 0, grade: 0 };
const _tint = [0, 0];
// the verge each side: [lat, drop below the edge] (gravel, grass, then a skirt into the ground)
const VERGE_PROF = [[6.5, -0.02], [8.5, -0.06], [11.2, -4.2]];

// ---------------------------------------------------------------- TrackWorld
export class TrackWorld {
  // ------------------------------------------------------------ track space (same names as World)
  centerX() { return 0; }
  height() { return 0; }
  heading() { return 0; }
  grade(s) { return this.track.grade(s); }
  curvature(s) { return this.track.curvature(s); }
  banking(s) { return this.track.banking(s); }
  toWorld(s, lat, out) { return this.track.toWorld(s, lat, out); }
  laneOffset(i) { return (i - (this.laneCount - 1) / 2) * this.laneWidth; }
  laneClosed() { return false; }
  collideProps() { return 0; }
  get viewDistance() { return this._q.view; }

  // ------------------------------------------------------------ routes and dressing
  // route: one of the venue's routes (tracks.js); layout: routeLayout() of it (positions in its own track space).
  setRoute(route, layout) {
    this.track = new Track(this.course, route.dir);
    this.route = route; this.layout = layout;
    this.startS = layout.start;
    this.dress.setRoute(route, layout);
  }
  // The start and finish screens: { title, time, car, note } (strings).
  setBoard(b) { this.dress.setBoard(b || {}); }

  // ------------------------------------------------------------ helpers
  _use(key, x, z) {
    const far = key === 'landFar', size = far ? FAR_CHUNK : CHUNK;
    const id = key + ':' + Math.floor(x / size) + ':' + Math.floor(z / size);
    return this._geos[id] || (this._geos[id] = Object.assign(new Geo(), { key: far ? 'land' : key }));
  }
  // the road surface's height at the edge of the paved width on one side (course space)
  _edgeY(s, side) { this.course.toWorld(s, side * 6.5, _p); return _p.y; }
  // s samples along the course: closer in the tight corners
  _samples(s0, s1, base = 3) {
    const out = [];
    let s = s0;
    while (s < s1) {
      out.push(s);
      const k = Math.abs(this.course.curvature(s));
      s += k > 0.03 ? Math.min(base, 0.8) : k > 0.01 ? Math.min(base, 1.6) : base;
    }
    out.push(s1);
    return out;
  }

  // Per side and every 2 m: what lies beyond the barrier (_kindAt, the kinds in the header).
  // rel: the ground 13 m out against the road edge.
  _classify() {
    const c = this.course, L = this.land, n = Math.floor(c.length / 2) + 1, fixed = this._fixedKinds;
    this._side = [new Uint8Array(n), new Uint8Array(n)];
    this._rel = [new Float32Array(n), new Float32Array(n)];
    for (let k = 0; k < n; k++) {
      const s = Math.min(c.length, k * 2), kc = c.curvature(s);
      for (let si = 0; si < 2; si++) {
        const side = si ? 1 : -1;
        const ey = this._edgeY(s, side);
        c.toWorld(s, side * 13, _o);
        const rel = L.height(_o.x, _o.z) - ey;
        this._rel[si][k] = rel;
        this._side[si][k] = this._kindAt(s, side, rel, kc);
      }
    }
    // smooth out flicker: runs shorter than 12 m take their neighbours' kind
    for (const A of this._side) {
      for (let pass = 0; pass < 2; pass++) {
        let k = 0;
        while (k < n) {
          let e = k;
          while (e + 1 < n && A[e + 1] === A[k]) e++;
          if (e - k < 6 && !fixed.has(A[k]) && k > 0 && e < n - 1) for (let q = k; q <= e; q++) A[q] = A[k - 1];
          k = e + 1;
        }
      }
    }
  }
  sideKind(s, side) { const k = Math.max(0, Math.min(this._side[0].length - 1, Math.round(s / 2))); return this._side[side > 0 ? 1 : 0][k]; }

  _buildLand() {
    const L = this.land, B = LAND.BLOCK, o = {};
    for (let bj = 0; bj < L.nbz; bj++) for (let bi = 0; bi < L.nbx; bi++) {
      const lv = L.blockLevel(bi, bj);
      if (lv < 0) continue;                     // a block the land leaves out (deep under the sea)
      const st = LEVEL_STEP[lv], n = B / st;
      const X0 = L.x0 + bi * B, Z0 = L.z0 + bj * B;
      const G = this._use(lv === 2 ? 'landFar' : 'land', X0 + 1, Z0 + 1);
      // heights with a ring of one cell round the block (normals)
      const m = n + 3, H = new Float32Array(m * m), hole = new Uint8Array(m * m);
      for (let j = 0; j < m; j++) for (let i = 0; i < m; i++) {
        H[j * m + i] = L.lattice(X0 + (i - 1) * st, Z0 + (j - 1) * st);
        hole[j * m + i] = L.lastHole;
      }
      // stitch: along an edge shared with a coarser block, the edge follows the coarser block's
      // straight cell edges (both sample the same lattice at the coarse points), so no crack opens
      for (const [di, dj] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
        const nl = L.blockLevel(bi + di, bj + dj);
        if (nl <= lv) continue;
        const r = LEVEL_STEP[nl] / st;
        for (let k = 0; k <= n; k++) {
          const k0 = Math.floor(k / r) * r, k1 = Math.min(n, k0 + r), f = (k - k0) / r;
          if (f === 0) continue;
          const at = (kk) => (di !== 0 ? (kk + 1) * m + (di < 0 ? 1 : n + 1) : (dj < 0 ? 1 : n + 1) * m + kk + 1);
          H[at(k)] = H[at(k0)] * (1 - f) + H[at(k1)] * f;
        }
      }
      const base = G.nv, idx = new Int32Array((n + 1) * (n + 1));
      for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) {
        const q = (j + 1) * m + (i + 1), x = X0 + i * st, z = Z0 + j * st, h = H[q];
        const dx = (H[q + 1] - H[q - 1]) / (2 * st), dz = (H[q + m] - H[q - m]) / (2 * st), l = Math.hypot(dx, 1, dz);
        const ny = 1 / l, slope = 1 - ny;
        const d = lv === 0 ? L.nearRoad(x, z) : L.roadDist(x, z);
        this._groundTint(x, z, h, slope, d, _tint);
        const fr = _tint[0], damp = _tint[1];
        // a cut's face near the road: bare
        let cut = 0;
        if (lv === 0 && d < 40) {
          const ns = L.nearS(x, z);
          if (ns >= 0) { this.course.centre(ns, o); cut = smooth(1.5, 4, h - o.y) * smooth(0.35, 0.6, slope) * (1 - smooth(24, 40, d)); }
        }
        idx[j * (n + 1) + i] = G.v(x, h, z, -dx / l, ny, -dz / l, fr, damp, cut, 1, x, z);
      }
      for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
        const q = (j + 1) * m + (i + 1);
        if (hole[q] || hole[q + 1] || hole[q + m] || hole[q + m + 1]) continue;
        const a = idx[j * (n + 1) + i], b = idx[j * (n + 1) + i + 1], c = idx[(j + 1) * (n + 1) + i], d = idx[(j + 1) * (n + 1) + i + 1];
        if (diagSplit(H[q], H[q + 1], H[q + m], H[q + m + 1])) G.i.push(a, c, d, a, d, b);
        else G.i.push(a, c, b, b, c, d);
      }
      // skirts where the neighbour is drawn at another level
      const depth = 2 + st * 0.7;
      const edges = [[0, -1, (k) => k, () => 0], [0, 1, (k) => k, () => n], [-1, 0, () => 0, (k) => k], [1, 0, () => n, (k) => k]];
      for (const [di, dj, fi, fj] of edges) {
        const nl = L.blockLevel(bi + di, bj + dj);
        if (nl < 0 || nl === lv) continue;
        for (let k = 0; k < n; k++) {
          const i0 = fi(k), j0 = fj(k), i1 = di === 0 ? fi(k + 1) : i0, j1 = dj === 0 ? fj(k + 1) : j0;
          const a = idx[j0 * (n + 1) + i0], b = idx[j1 * (n + 1) + i1];
          const pa = G.p, ca = G.c, na = G.n;
          const A = G.v(pa[a * 3], pa[a * 3 + 1] - depth, pa[a * 3 + 2], na[a * 3], na[a * 3 + 1], na[a * 3 + 2], ca[a * 4], ca[a * 4 + 1], ca[a * 4 + 2], 1, 0, 0);
          const Bv = G.v(pa[b * 3], pa[b * 3 + 1] - depth, pa[b * 3 + 2], na[b * 3], na[b * 3 + 1], na[b * 3 + 2], ca[b * 4], ca[b * 4 + 1], ca[b * 4 + 2], 1, 0, 0);
          G.i.push(a, b, Bv, a, Bv, A, a, Bv, b, a, A, Bv);       // both faces: the skirt is seen from either side
        }
      }
      void base;
    }
  }

  // ------------------------------------------------------------ the road
  _buildRoad() {
    const c = this.course, Lc = c.length;
    // kerbs and run-off by curvature: kerbs where tighter than 1/110 (both sides), the run-off
    // painted where tighter than 1/55
    const marks = (s) => {
      let kk = 0;
      for (let d = -14; d <= 14; d += 7) kk = Math.max(kk, Math.abs(c.curvature(s + d)));
      const kerb = kk > 1 / 110 ? 1 : 0, run = smooth(1 / 60, 1 / 40, kk);
      return this._unmarked(s) ? [0, 0, 0, 0] : [kerb, kerb, run, run];
    };
    const S = this._samples(0, Lc, 3);
    const lats = [-6.5, 0, 6.5];
    let G = null, prev = null, chunkS = -1;
    for (const s of S) {
      const mk = marks(s);
      const row = [];
      for (const lat of lats) {
        c.toWorld(s, lat, _o);
        row.push([_o.x, _o.y, _o.z, lat]);
      }
      c.centre(s, _p);
      const sb = Math.sin(_p.bank), cb = Math.cos(_p.bank), ch = Math.cos(_p.heading), sh = Math.sin(_p.heading);
      // the surface normal: up, tilted across by the bank and along by the grade
      let nx = ch * sb, ny = cb, nz = -sh * sb;
      nx -= Math.sin(_p.heading) * _p.grade; nz -= Math.cos(_p.heading) * _p.grade;
      const nl = Math.hypot(nx, ny, nz); nx /= nl; ny /= nl; nz /= nl;
      const ck = Math.floor(s / 200);
      if (ck !== chunkS) {
        // a new chunk: repeat the last row so the strips join
        G = this._geos['road:' + ck] || (this._geos['road:' + ck] = Object.assign(new Geo(), { key: 'road' }));
        if (prev) {
          const r0 = prev.map((q) => G.v(q[0], q[1], q[2], q[4], q[5], q[6], q[7], q[8], q[9], q[10], q[3], q[11]));
          prev.idx = r0;
        }
        chunkS = ck;
      }
      const idx = row.map((q) => G.v(q[0], q[1], q[2], nx, ny, nz, mk[0], mk[1], mk[2], mk[3], q[3], s));
      if (prev && prev.idx) for (let k = 0; k < lats.length - 1; k++) G.i.push(prev.idx[k], idx[k + 1], prev.idx[k + 1], prev.idx[k], idx[k], idx[k + 1]);
      const keep = row.map((q) => [q[0], q[1], q[2], q[3], nx, ny, nz, mk[0], mk[1], mk[2], mk[3], s]);
      keep.idx = idx;
      prev = keep;
    }
    this._buildVerge();
  }

  // the verge each side: gravel then grass at the road's height, then a skirt down into the ground
  _buildVerge() {
    const c = this.course;
    const prof = this._vergeProf || VERGE_PROF;
    for (const side of [-1, 1]) {
      const S = this._samples(0, c.length, 3);
      let prev = null, G = null, ck = -1;
      for (const s of S) {
        if (this._noVerge(s)) { prev = null; continue; }
        const ey = this._edgeY(s, side);
        const pts = prof.map(([lat, dy]) => { c.toWorld(s, side * lat, _o); return [_o.x, ey + dy, _o.z, lat]; });
        const k2 = Math.floor(s / 200);
        if (k2 !== ck) { const G0 = G; G = this._use('verge', pts[0][0], pts[0][2]); ck = k2; prev = this._rejoin(G0, prev, G); }
        c.centre(s, _p);
        const idx = pts.map((q, k) => {
          // normals: up on the flat, tipped out on the skirt
          const lx = Math.cos(_p.heading) * side, lz = -Math.sin(_p.heading) * side;
          const t = k === 2 ? 0.8 : 0;
          const ny = 1 - t * 0.4, l = Math.hypot(lx * t, ny, lz * t);
          return G.v(q[0], q[1], q[2], lx * t / l, ny / l, lz * t / l, 1, 1, 1, 1, q[3], s);
        });
        if (prev) for (let k = 0; k < 2; k++) {
          if (side > 0) G.i.push(prev[k], idx[k], idx[k + 1], prev[k], idx[k + 1], prev[k + 1]);
          else G.i.push(prev[k], prev[k + 1], idx[k + 1], prev[k], idx[k + 1], idx[k]);
        }
        prev = idx;
      }
    }
  }

  // A strip's last row where its samples pass into the next chunk: with _joinStrips (a venue's
  // choice) carried on, copied into the new chunk's Geo when that is another, so no gap opens at
  // the boundary; without it the row starts afresh (the mountain pass, as it was built).
  _rejoin(G0, row, G) {
    if (!this._joinStrips || !row || !G0) return null;
    if (G0 === G) return row;
    const P = G0.p, N = G0.n, C = G0.c, U = G0.u;
    return row.map((i) => G.v(P[i * 3], P[i * 3 + 1], P[i * 3 + 2], N[i * 3], N[i * 3 + 1], N[i * 3 + 2], C[i * 4], C[i * 4 + 1], C[i * 4 + 2], C[i * 4 + 3], U[i * 2], U[i * 2 + 1]));
  }

  // ------------------------------------------------------------ barriers
  // Runs of one kind along one side, as [s0, s1, kind].
  _runs(si) {
    const A = this._side[si], out = [];
    let k = 0;
    while (k < A.length) {
      let e = k;
      while (e + 1 < A.length && A[e + 1] === A[k]) e++;
      out.push([k * 2, Math.min(this.course.length, (e + 1) * 2), A[k]]);
      k = e + 1;
    }
    return out;
  }

  // A strip along one side from s0 to s1: profile [[lat, h], ...] (lat out from the paved edge's
  // side, h over the road edge), colour per sample (fn(s, k) or a colour).
  _strip(key, side, s0, s1, prof, col, { step = 2, closeEnds = true } = {}) {
    const c = this.course, S = this._samples(s0, s1, step), np = prof.length;
    let G = null, prev = null, ck = -1;
    const segN = [];
    for (let k = 0; k < np - 1; k++) {
      const dl = prof[k + 1][0] - prof[k][0], dh = prof[k + 1][1] - prof[k][1], l = Math.hypot(dl, dh) || 1;
      segN.push([-dh / l, dl / l]);          // (out, up) of the face: a wall going up faces the road
    }
    const first = [], last = [];
    for (const s of S) {
      const ey = this._edgeY(s, side);
      c.centre(s, _p);
      const lx = Math.cos(_p.heading) * side, lz = -Math.sin(_p.heading) * side;
      const kc = Math.floor(s / 160);
      if (kc !== ck) { c.toWorld(s, side * 7, _o); const G0 = G; G = this._use(key, _o.x, _o.z); ck = kc; prev = this._rejoin(G0, prev, G); }
      const cc = typeof col === 'function' ? col(s) : col;
      const pts = prof.map(([lat, h]) => { c.toWorld(s, side * lat, _o); return [_o.x, ey + h, _o.z]; });
      const row = [];
      for (let k = 0; k < np - 1; k++) {
        const [no, nu] = segN[k], fx = lx * no, fz = lz * no;
        row.push(G.v(pts[k][0], pts[k][1], pts[k][2], fx, nu, fz, cc[0], cc[1], cc[2], cc[3], s, prof[k][1]));
        row.push(G.v(pts[k + 1][0], pts[k + 1][1], pts[k + 1][2], fx, nu, fz, cc[0], cc[1], cc[2], cc[3], s, prof[k + 1][1]));
      }
      if (prev) for (let k = 0; k < np - 1; k++) {
        const a = prev[k * 2], b = prev[k * 2 + 1], d = row[k * 2], e = row[k * 2 + 1];
        if (side > 0) G.i.push(a, e, b, a, d, e); else G.i.push(a, b, e, a, e, d);
      }
      prev = row;
      if (!first.length) first.push(pts, G);
      last.length = 0; last.push(pts, G, s);
    }
    if (closeEnds && first.length && np > 2) {
      for (const [pts, G0] of [first, last]) {
        // an end cap: the profile polygon as a fan
        const ctr = [0, 0, 0];
        for (const p of pts) { ctr[0] += p[0] / np; ctr[1] += p[1] / np; ctr[2] += p[2] / np; }
        const cc = typeof col === 'function' ? col(S[0]) : col;
        for (let k = 0; k < np - 1; k++) {
          const a = pts[k], b = pts[k + 1];
          const n0 = G0.v(ctr[0], ctr[1], ctr[2], 0, 1, 0, cc[0], cc[1], cc[2], cc[3], 0, 0);
          G0.v(a[0], a[1], a[2], 0, 1, 0, cc[0], cc[1], cc[2], cc[3], 0, 0); G0.v(b[0], b[1], b[2], 0, 1, 0, cc[0], cc[1], cc[2], cc[3], 0, 0);
          G0.i.push(n0, n0 + 1, n0 + 2, n0, n0 + 2, n0 + 1);
        }
      }
    }
  }

  _buildBarriers() {
    const c = this.course;
    for (let si = 0; si < 2; si++) {
      const side = si ? 1 : -1;
      for (const [s0, s1, kind] of this._runs(si)) {
        if (kind === 4) continue;
        if (kind === 0 || kind === 5) this._armco(side, s0, s1);
        if (kind === 5) this._tyres(side, s0, s1);
        if (kind === 1) this._concWall(side, s0, s1);
        if (kind === 2) this._retaining(side, s0, s1, si);
        if (kind === 3) this._villageWall(side, s0, s1);
        if (kind > 5) this._barrier(side, s0, s1, kind, si);
      }
    }
    void c;
  }

  // armco: a W-beam rail on posts every 2 m
  _armco(side, s0, s1) {
    const prof = [[6.5, 0.42], [6.58, 0.52], [6.5, 0.61], [6.58, 0.7], [6.5, 0.8], [6.62, 0.82], [6.66, 0.44], [6.5, 0.42]];
    this._strip('metal', side, s0, s1, prof, C_ARMCO, { step: 2, closeEnds: false });
    const c = this.course;
    for (let s = Math.ceil(s0 / 2) * 2; s <= s1; s += 2) {
      c.toWorld(s, side * 6.78, _o);
      const ey = this._edgeY(s, side);
      const G = this._use('metal', _o.x, _o.z);
      box(G, _o.x, ey - 0.3, _o.z, 0.14, 1.12, 0.1, _o.heading, C_POST);
    }
  }
  // concrete wall with a red-and-white band along its top (the hill side)
  _concWall(side, s0, s1) {
    const prof = [[6.5, -0.05], [6.52, 0.7], [6.56, 0.98], [6.86, 0.98], [6.95, -0.3]];
    this._strip('conc', side, s0, s1, prof, C_CONC, { step: 3 });
    // the band: 1.5 m blocks, alternating
    const c = this.course;
    for (let s = Math.ceil(s0 / 3) * 3; s + 3 <= s1; s += 3) {
      const col = (Math.floor(s / 3) & 1) ? C_RED : C_WHITE;
      const pts = [];
      for (const [ss, lat, h] of [[s, 6.505, 0.72], [s + 3, 6.505, 0.72], [s + 3, 6.535, 0.94], [s, 6.535, 0.94]]) {
        c.toWorld(ss, side * lat, _o); pts.push([_o.x, this._edgeY(ss, side) + h, _o.z]);
      }
      c.centre(s, _p);
      const G = this._use('paint', pts[0][0], pts[0][2]);
      quad(G, pts[0], pts[1], pts[2], pts[3], [-Math.cos(_p.heading) * side, 0, Math.sin(_p.heading) * side], [...col.slice(0, 3), 0]);
    }
  }
  // stone retaining wall up a high cut: its face at the road edge, its top a cap back to where
  // the cut's ground rises over it
  _retaining(side, s0, s1, si) {
    const c = this.course, A = this._rel[si];
    const hAt = (s) => {
      let r = 0;
      for (let d = -6; d <= 6; d += 2) r = Math.max(r, A[Math.max(0, Math.min(A.length - 1, Math.round((s + d) / 2)))]);
      return Math.max(1.3, Math.min(5.5, r * 0.55));
    };
    const S = this._samples(s0, s1, 2);
    let prev = null, G = null, ck = -1;
    for (const s of S) {
      const h = hAt(s), back = LAND.CUT_W + (h + 0.6) / LAND.CUT_K + 0.6;
      const prof = [[6.5, -0.1], [6.62, h], [back, h], [back, h - 3]];
      const ey = this._edgeY(s, side);
      const kc = Math.floor(s / 160);
      if (kc !== ck) { c.toWorld(s, side * 7, _o); const G0 = G; G = this._use('stone', _o.x, _o.z); ck = kc; prev = this._rejoin(G0, prev, G); }
      c.centre(s, _p);
      const lx = Math.cos(_p.heading) * side, lz = -Math.sin(_p.heading) * side;
      const pts = prof.map(([lat, hh]) => { c.toWorld(s, side * lat, _o); return [_o.x, ey + hh, _o.z]; });
      const nrm = [[-lx, 0.02, -lz], [0, 1, 0], [lx, 0, lz]];
      const row = [];
      for (let k = 0; k < 3; k++) {
        const n = nrm[k];
        row.push(G.v(pts[k][0], pts[k][1], pts[k][2], n[0], n[1], n[2], ...C_STONE, s, 0));
        row.push(G.v(pts[k + 1][0], pts[k + 1][1], pts[k + 1][2], n[0], n[1], n[2], ...C_STONE, s, 0));
      }
      if (prev) for (let k = 0; k < 3; k++) {
        const a = prev[k * 2], b = prev[k * 2 + 1], d = row[k * 2], e = row[k * 2 + 1];
        if (side > 0) G.i.push(a, e, b, a, d, e); else G.i.push(a, b, e, a, e, d);
      }
      prev = row;
    }
  }
  _villageWall(side, s0, s1) {
    this._strip('stone', side, s0, s1, [[6.5, -0.1], [6.54, 0.62], [7.0, 0.62], [7.04, -0.2]], C_STONE, { step: 3 });
    // a pavement behind it
    this._strip('conc', side, s0, s1, [[7.04, 0.08], [9.2, 0.08], [9.3, -0.4]], C_CONC_DK, { step: 3, closeEnds: false });
  }
  // the outside of a hairpin: a wall of tyres, red and white bands, in front of the armco
  _tyres(side, s0, s1) {
    const c = this.course;
    for (let s = s0 + 0.4; s < s1; s += 0.82) {
      c.toWorld(s, side * 6.95, _o);
      const ey = this._edgeY(s, side), G = this._use('paint', _o.x, _o.z), band = Math.floor(s / 0.82) % 6 < 3;
      for (let k = 0; k < 3; k++) {
        const col = k === 1 ? (band ? C_RED : C_WHITE) : C_TYRE;
        cyl(G, _o.x, ey + k * 0.27, _o.z, 0.4, 0.4, 0.25, 9, col, k === 2);
      }
    }
  }

  // ------------------------------------------------------------ the tunnel
  _patchTunnel() {
    // the tunnel's concrete is lit by its own lamps, day and night (vColor.a); the road inside too
    const m = this._mat;
    const add = (mat) => {
      const ob = mat.onBeforeCompile;
      mat.onBeforeCompile = (sh, r) => {
        ob(sh, r);
        sh.uniforms.uTun = this._shared.uTun; sh.uniforms.uTunL = this._shared.uTunL;
        sh.fragmentShader = sh.fragmentShader.replace('void main() {', 'uniform vec2 uTun;\nuniform vec3 uTunL;\nvoid main() {');
      };
    };
    add(m.conc); add(m.road);
    const oc = m.conc.onBeforeCompile;
    m.conc.onBeforeCompile = (sh, r) => {
      oc(sh, r);
      sh.fragmentShader = sh.fragmentShader.replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += diffuseColor.rgb * uTunL * vColor.a * (0.75 + 0.25 * sin(vPUv.x * 0.785));');
    };
    m.conc.customProgramCacheKey = () => 'pv-conc-t';
    const orr = m.road.onBeforeCompile;
    m.road.onBeforeCompile = (sh, r) => {
      orr(sh, r);
      sh.fragmentShader = sh.fragmentShader.replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\nif (vPUv.y > uTun.x && vPUv.y < uTun.y) totalEmissiveRadiance += diffuseColor.rgb * uTunL * (0.8 + 0.2 * sin(vPUv.y * 0.785)) * (1.0 - 0.25 * smoothstep(3.0, 6.5, abs(vPUv.x)));');
    };
    m.road.customProgramCacheKey = () => 'pv-road-t';
  }

  _streetLamp(x, y, z, yaw) {
    const G = this._use('metal', x, z), dk = [...lin(0x2a2c2e), 0];
    cyl(G, x, y, z, 0.09, 0.07, 4.6, 6, dk);
    const ax = x + Math.sin(yaw) * 0.9, az = z + Math.cos(yaw) * 0.9;
    box(G, (x + ax) / 2, y + 4.45, (z + az) / 2, 0.08, 0.08, 0.95, yaw, dk);
    const Lg = this._use('lit', ax, az);
    box(Lg, ax, y + 4.05, az, 0.34, 0.42, 0.34, yaw, [1, 0.85, 0.6, 1]);
    box(G, ax, y + 4.47, az, 0.5, 0.12, 0.5, yaw, dk);
    this._lamps.push({ x: ax, y: y + 4.1, z: az, r: 9, w: 0.75 });
    sprite(this._use('glow', ax, az), ax, y + 4.15, az, 1.6, ...LAMP_COL, 0.004);
  }
  // a tall lamp over the road (start, finish, hairpins, the tunnel's mouths): pos [x, y, z]
  _lamp(pos, h, rad, w) {
    const [x, y, z] = pos, G = this._use('metal', x, z), dk = [...lin(0x5b5f64), 0];
    cyl(G, x, y - 0.5, z, 0.13, 0.09, h + 0.5, 6, dk);
    const Lg = this._use('lit', x, z);
    box(Lg, x, y + h - 0.2, z, 0.6, 0.22, 0.6, 0, [1, 0.9, 0.75, 1]);
    this._lamps.push({ x, y: y + h, z, r: rad, w });
    sprite(this._use('glow', x, z), x, y + h - 0.25, z, 2.4, ...LAMP_COL, 0.004);
  }

  // ------------------------------------------------------------ trackside
  // Lamps at the hairpins, cones, flags and banners along the run-off, chevron boards before the
  // tight corners. (The route's own gantries, arches and screens are passdress.js.)
  _buildTrackside() {
    const c = this.course, r = lcg(777);
    // corners tighter than 1/60: find their apexes
    const apex = [];
    let inC = false, best = 0, bs = 0, st = 0;
    for (let s = 0; s <= c.length; s += 2) {
      const k = Math.abs(c.curvature(s));
      if (k > 1 / 60) { if (!inC) { inC = true; best = 0; st = s; } if (k > best) { best = k; bs = s; } }
      else if (inC) { inC = false; apex.push([bs, st, s, Math.sign(c.curvature(bs)), best]); }
    }
    this._apexes = apex;
    for (const [s, sa, sb, dirK, k] of apex) {
      if (this._skipApex(s)) continue;
      const outside = -dirK;
      // a lamp on the outside at the apex, one on the inside
      c.toWorld(s, outside * 9.5, _o); this._lamp([_o.x, this._edgeY(s, outside), _o.z], 9, 16, 1);
      // flags and banners on the outside, cones on the run-off edge (behind the line)
      for (let ss = sa + 6; ss < sb - 4; ss += 9) {
        c.toWorld(ss, outside * 8.2, _o);
        this._flag(_o.x, this._edgeY(ss, outside), _o.z, (r() * 8) | 0);
      }
      for (let ss = sa - 30; ss < sb + 20; ss += 5) {
        if (this.sideKind(ss, -outside) === 2) continue;
        c.toWorld(ss, -outside * 7.6, _o);
        this._cone(_o.x, this._edgeY(ss, -outside), _o.z);
      }
      // a banner on the armco along the outside before the apex
      this._banner(outside, sa - 4, (r() * 8) | 0);
      if (k > 1 / 25) this._banner(outside, sb - 18, (r() * 8) | 0);
    }
    // banners along the long straights too
    this._straightBanners(r);
  }
  _cone(x, y, z) {
    const G = this._use('paint', x, z);
    box(G, x, y, z, 0.42, 0.04, 0.42, 0, [0.05, 0.05, 0.05, 0]);
    cyl(G, x, y + 0.04, z, 0.17, 0.03, 0.62, 8, [...lin(0xf05a14), 0], false);
    cyl(G, x, y + 0.3, z, 0.105, 0.075, 0.12, 8, [0.85, 0.85, 0.85, 0], false);
  }
  // a feather flag on a pole: the fabric a curved card with a sponsor's colours
  _flag(x, y, z, i) {
    const G = this._use('metal', x, z), S = this._use('sign', x, z), uv = atlasUV(R.flag(i));
    cyl(G, x, y, z, 0.03, 0.02, 4.2, 5, [0.2, 0.2, 0.22, 0]);
    const yaw = hash01(x, z, 3) * TWO_PI, ca = Math.cos(yaw), sa = Math.sin(yaw);
    const n = S.nv;
    for (let k = 0; k <= 6; k++) {
      const t = k / 6, hy = y + 0.7 + t * 3.4, wv = 0.75 * Math.sin(t * Math.PI * 0.8 + 0.3) * (0.4 + 0.6 * t);
      for (const e of [0, 1]) {
        const off = e * wv;
        S.v(x + ca * off, hy, z + sa * off, -sa, 0, ca, 1, 1, 1, 0, uv[0] + (uv[2] - uv[0]) * e, uv[1] + (uv[3] - uv[1]) * t);
      }
    }
    for (let k = 0; k < 6; k++) { const q = n + k * 2; S.i.push(q, q + 1, q + 3, q, q + 3, q + 2); }
  }
  // a sponsor's banner hung on the barrier (or on stakes) along one side, 12 m
  _banner(side, s0, i) {
    const c = this.course, S = this._use('sign', ...(() => { c.toWorld(s0, side * 7, _o); return [_o.x, _o.z]; })()), uv = atlasUV(R.banner(i));
    const kind = this.sideKind(s0, side), lat = kind === 2 ? 6.44 : kind === 1 ? 6.47 : 6.62, h0 = kind === 2 ? 1.0 : kind === 1 ? 1.0 : 0.85, h1 = h0 + 0.85;
    const pts = [];
    for (let k = 0; k <= 4; k++) {
      const s = s0 + k * 3;
      c.toWorld(s, side * lat, _o);
      const ey = this._edgeY(s, side);
      pts.push([_o.x, ey + h0, _o.z, _o.x, ey + h1, _o.z, k / 4]);
    }
    c.centre(s0, _p);
    const nx = -Math.cos(_p.heading) * side, nz = Math.sin(_p.heading) * side;
    const n = S.nv;
    for (const p of pts) {
      const u = side > 0 ? uv[0] + (uv[2] - uv[0]) * p[6] : uv[2] - (uv[2] - uv[0]) * p[6];
      S.v(p[0], p[1], p[2], nx, 0, nz, 1, 1, 1, 0, u, uv[1]);
      S.v(p[3], p[4], p[5], nx, 0, nz, 1, 1, 1, 0, u, uv[3]);
    }
    for (let k = 0; k < 4; k++) { const q = n + k * 2; S.i.push(q, q + 2, q + 3, q, q + 3, q + 1); }
    if (kind === 0 || kind === 5) {
      // on stakes above the armco
      for (const p of [pts[0], pts[4]]) { const G = this._use('metal', p[0], p[2]); cyl(G, p[0], p[1] - h0, p[2], 0.035, 0.035, h1 + 0.05, 5, [0.3, 0.3, 0.32, 0]); }
    }
  }

  // ------------------------------------------------------------ meshes
  _finishMeshes() {
    for (const id in this._geos) {
      const g = this._geos[id];
      if (!g.nv || !g.i.length) continue;
      const key = g.key, kind = KINDS[key] || {};
      const geo = toGeometry(g);
      if (kind.glow) geo.boundingSphere.radius += 10;
      const mat = key === 'lit' ? this._litMat() : this._mat[key];
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = !!kind.cast; mesh.receiveShadow = !!kind.recv;
      mesh.matrixAutoUpdate = false;
      if (kind.glow) mesh.renderOrder = 5;
      mesh.name = this.zoneId + '-' + id;
      this.group.add(mesh);
      this._meshes.push(mesh);
      this._stats.triangles += g.i.length / 3;
      if (key === 'glow') (this._glowMeshes || (this._glowMeshes = [])).push(mesh);
      if (key === 'road' || key === 'land') mesh.onBeforeRender = (r, sc, cam) => {
        this._renderer = r;
        if (cam.isPerspectiveCamera && !(cam.fov === 90 && cam.aspect === 1)) this._camera = cam;
      };
    }
    this._geos = null;
    this._stats.meshes = this._meshes.length;
  }
  // lamp heads and tunnel strips: plain bright colour, on day and night
  _litMat() {
    if (!this._mat.lit) this._mat.lit = new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: true });
    return this._mat.lit;
  }

  // ------------------------------------------------------------ photo kits
  _loadKit(px1) {
    this._kitState = 1;
    setTimeout(() => {
      if (this._disposed) return;
      loadOvalKit(px1, (t) => { if (this._renderer && !this._disposed) this._renderer.initTexture(t); }).then((k) => {
        if (this._disposed) { for (const key in k) k[key].dispose(); return; }
        const S = this._shared;
        for (const key in k) { S['uOk' + key].value.dispose(); S['uOk' + key].value = k[key]; }
        S.uOk.value = 1;
        this._kitState = 2;
      }, (err) => { this._kitState = -1; console.warn(this.zoneId + ' surface kit:', err.message || err); });
    }, 700);
  }
  _loadZone() {
    this._zoneState = 1;
    setTimeout(() => {
      if (this._disposed) return;
      loadZoneTex(this._pz || PZ, '../assets/env/zones/tex/', (t) => { if (this._renderer && !this._disposed) this._renderer.initTexture(t); }).then((z) => {
        if (this._disposed) { for (const key in z) z[key].dispose(); return; }
        const S = this._shared;
        S.uPzC.value.dispose(); S.uPzN.value.dispose(); S.uPzO.value.dispose();
        S.uPzC.value = z.CZ; S.uPzN.value = z.NZ; S.uPzO.value = z.OZ;
        S.uPz.value = 1;
        this._zoneState = 2;
      }, (err) => { this._zoneState = -1; console.warn(this.zoneId + ' ground kit:', err.message || err); });
    }, 1000);
  }

  // ------------------------------------------------------------ per frame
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
    const lampOn = smooth01(night * 2.2), k = 0.75 * lampOn;
    S.uLampC.value.setRGB(LAMP_COL[0] * k, LAMP_COL[1] * k, LAMP_COL[2] * k);
    S.uNight.value = night;
    const m = this._mat;
    m.sign.emissiveIntensity = 0.5 * night;
    m.chev.emissiveIntensity = 0.25 * night;
    m.glow.uniforms.uGain.value = lampOn;
    const lit = lampOn > 0.004;
    if (this._glowMeshes) for (const g of this._glowMeshes) g.visible = lit;
    if (focus) {
      this._pickLamps(focus, lit);
      this._updateExtra(dt, focus, night);
    }
    this.dress.update(dt, focus, night);
  }

  // the NLP lamps nearest the car light the shaders' pools
  _pickLamps(focus, lit) {
    const t = this._time;
    if (this._lampT !== undefined && t - this._lampT < 0.3 && Math.hypot(focus.x - this._lampX, focus.z - this._lampZ) < 15) return;
    this._lampT = t; this._lampX = focus.x; this._lampZ = focus.z;
    const LP = this._shared.uLP.value, all = this._lamps.concat(this.dress.lamps);
    const best = [];
    for (const l of all) {
      const d = Math.hypot(l.x - focus.x, l.z - focus.z);
      if (d > 320) continue;
      best.push([d, l]);
    }
    best.sort((a, b) => a[0] - b[0]);
    for (let i = 0; i < NLP; i++) {
      const b = best[i];
      if (b && lit) LP[i].set(b[1].x, b[1].z, 1 / (b[1].r * b[1].r), b[1].w * (1 - smooth(220, 320, b[0])));
      else LP[i].set(1e5, 1e5, 1e-3, 0);
    }
  }

  setQuality(q) {
    const Q = this._qualities, next = Q[q] || Q.high;
    this.quality = Q[q] ? q : 'high';
    this._q = next;
    this.scene.userData.viewDistance = next.view;
    this.scene.userData.hsQuality = this.quality;
    const qi = this.quality === 'low' ? 0 : this.quality === 'medium' ? 1 : 2;
    for (const k in this._mat) {
      const mt = this._mat[k];
      if (mt.defines && mt.defines.PV_Q !== undefined && mt.defines.PV_Q !== qi) { mt.defines.PV_Q = qi; mt.needsUpdate = true; }
    }
    this._qualityExtra(qi);
    if (qi > 0 && this._kitState === 0) this._loadKit(qi > 1 ? 1024 : 512);
    if (qi > 0 && this._zoneState === 0) this._loadZone();
    if (this.dress) this.dress.setQuality(this.quality);
  }

  dispose() {
    this._disposed = true;
    this._disposeExtra();
    this.dress.dispose();
    this.scene.remove(this.group);
    const S = this._shared;
    for (const key of ['C1', 'N1', 'O1', 'C5', 'N5', 'O5']) S['uOk' + key].value.dispose();
    S.uPzC.value.dispose(); S.uPzN.value.dispose(); S.uPzO.value.dispose();
    this.group.traverse((o) => { if (o.geometry) o.geometry.dispose(); });
    for (const k in this._mat) this._mat[k].dispose();
    for (const k in this._tex) this._tex[k].dispose();
    if (this.scene.userData) { delete this.scene.userData.viewDistance; delete this.scene.userData.hsQuality; }
  }

  // ------------------------------------------------------------ hooks (see the header)
  _kindAt(s, side, rel, k) { return Math.abs(k) > 1 / 30 && Math.sign(k) !== side ? 5 : rel > 4.5 ? 2 : rel > 1.6 ? 1 : 0; }
  _barrier() {}
  _groundTint(x, z, h, slope, d, out) { out[0] = 0; out[1] = 0; }
  _unmarked() { return false; }
  _noVerge() { return false; }
  _skipApex() { return false; }
  _straightBanners() {}
  _qualityExtra() {}
  _updateExtra() {}
  _disposeExtra() {}
}
