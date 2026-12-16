// The coast road's land (coast.js): the ground round the course and the sea bed under the water,
// as a height function on a 4 m lattice, with no three.js, so the tests can check it against the
// road. The lattice, its blocks and the grading to the road work as the mountain pass's
// (passland.js), and the methods that read them are passland.js's own (borrowed below).
//
// How the ground is made:
//  - The coastline: the road offset toward the sea (+lat, the driver's left from the harbour) by
//    COAST's waterline distance per place, smoothed into one curve that runs off both ends of the
//    area. The signed distance to it (+ inland) is rasterized on a 16 m grid within RC of the
//    line and carried out to the whole area by a chamfer transform that takes its sign along.
//  - Inland the ground is the road's height smoothed outward plus hills growing with the
//    distance from the coast; toward the sea it is held under the coast's profile (a beach or a
//    rock shelf bw wide, then a cliff rising K per metre), the two joined by a smooth minimum,
//    so a cliff edge forms where the profile meets the cliff top. Seaward of the waterline the
//    bed shelves down, with rocks breaking the surface off the rocky shores. The harbour's
//    breakwater is a ridge of rock armour on the bed.
//  - Graded to the road as on the pass (cut CUT_K, fill FILL_K, flat to FLAT_W under the paved
//    width and verge), except on the bridge (no fill: the cove stays open under the deck, the
//    ground held below it) and in the gallery (the cliff face kept standing over its land side).
//
// Sea level is y = 0. World axes as the course's (coastcourse.js).
import { CoastCourse } from './coastcourse.js';
import { PassLand, LAND, LEVEL_STEP, fbm, ridged, blur } from './passland.js';

const { CELL, LAT, BLOCK, SINK, FLAT_W, CUT_W, CUT_K, FILL_W, FILL_K, CON_R } = LAND;
export const SEA = Object.freeze({
  DS: 1.6,             // the sea's sheet lies this far under sea level; the ground between is drawn as shallows
  MARGIN: 2400,        // land round the course's box (m)
  RC: 420,             // the coastline's signed distance is exact within this (m)
  GALLERY_ROCK: 16,    // the cliff face over the gallery's land side, above the road (m)
});

// The waterline per place: [place, offset, lat (from the centreline, + the sea side), K (the cliff's
// rise per metre), bw (the beach or rock shelf's width), rock (0 sand .. 1 rock), dp (the drop at
// the shore: a quay's depth)]. Linear between; the curve is smoothed afterwards.
const COAST = [
  ['harbour', -2400, 70, 1.2, 10, 0.8, 0],
  ['harbour', -700, 45, 1.6, 6, 0.8, 0],
  ['harbour', -280, 12, 12, 0, 0.6, 3.5],
  ['harbour', 440, 12, 12, 0, 0.6, 3.5],
  ['climb', 30, 30, 2.0, 4, 1, 0],
  ['climb', 250, 34, 2.4, 4, 1, 0],
  ['climb', 600, 40, 3.0, 5, 1, 0],
  ['cliffs', 100, 36, 3.2, 5, 1, 0],
  ['cliffs', 400, 48, 2.8, 7, 1, 0],
  ['cliffs', 700, 33, 3.5, 4, 1, 0],
  ['cliffs', 1000, 42, 3.0, 5, 1, 0],
  ['cliffs', 1300, 36, 3.4, 4, 1, 0],
  ['headland', 60, 60, 3.2, 5, 1, 0],
  ['headland', 200, 290, 3.0, 5, 1, 0],
  ['headland', 330, 370, 3.0, 5, 1, 0],
  ['headland', 480, 210, 3.2, 5, 1, 0],
  ['headland', 620, 44, 3.6, 4, 1, 0],
  ['gallery', 40, 32, 4.5, 3, 1, 0],
  ['gallery', 240, 34, 4.5, 3, 1, 0],
  ['descent', 100, 38, 3.0, 5, 1, 0],
  ['descent', 430, 34, 2.6, 5, 1, 0],
  ['descent', 600, 46, 2.4, 6, 1, 0],
  ['descent', 700, 36, 2.2, 5, 1, 0],
  ['bridge', -20, 30, 2.0, 4, 1, 0],
  ['bridge', 105, -140, 1.8, 9, 0.6, 0],        // the cove under the bridge
  ['bridge', 230, 32, 2.0, 4, 1, 0],
  ['cove', 200, 55, 1.4, 10, 0.7, 0],
  ['cove', 480, 70, 0.6, 25, 0.4, 0],
  ['beach', 100, 78, 0.12, 45, 0.1, 0],
  ['beach', 3200, 78, 0.12, 45, 0.1, 0],
];
// The harbour's breakwater: [place, offset, lat] points from the shore out and along (its head
// with the harbour light at the end).
const MOLE = [['harbour', -170, 14], ['harbour', -130, 70], ['harbour', -40, 128], ['harbour', 120, 150], ['harbour', 250, 140]];
export const MOLE_TOP = 2.6;

const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const smin = (a, b, k) => { const h = Math.max(k - Math.abs(a - b), 0) / k; return Math.min(a, b) - h * h * k * 0.25; };

export class CoastLand {
  constructor(course = new CoastCourse()) {
    this.course = course;
    const E = course.extent, P = course.places, M = SEA.MARGIN;
    this.x0 = Math.floor((E.x0 - M) / BLOCK) * BLOCK; this.x1 = Math.ceil((E.x1 + M) / BLOCK) * BLOCK;
    this.z0 = Math.floor((E.z0 - M) / BLOCK) * BLOCK; this.z1 = Math.ceil((E.z1 + M) / BLOCK) * BLOCK;
    this.nbx = (this.x1 - this.x0) / BLOCK; this.nbz = (this.z1 - this.z0) / BLOCK;
    this.bridge = [P.bridge + 4, P.bridge + 206];         // the open span (no fill under it)
    this.gallery = [P.gallery, P.descent];
    const o = {};
    const n4 = Math.floor(course.length / 4) + 1;
    this.r4 = new Float64Array(n4 * 4);
    for (let i = 0; i < n4; i++) { const s = i * 4; course.centre(s, o); this.r4.set([o.x, o.z, o.y, s], i * 4); }
    this.n4 = n4;
    this._coastLine();
    this._moleDef();
    this._fields();
    this._grade();
    this._blocks();
  }

  // ------------------------------------------------------------ the coastline
  coastAt(s) {
    const P = this.course.places, K = this._ck || (this._ck = COAST.map(([p, off, ...v]) => [P[p] + off, ...v]));
    if (s <= K[0][0]) return K[0].slice(1);
    for (let i = 0; i < K.length - 1; i++) {
      if (s <= K[i + 1][0]) {
        const t = (s - K[i][0]) / (K[i + 1][0] - K[i][0]);
        return K[i].slice(1).map((v, j) => v + (K[i + 1][j + 1] - v) * t);
      }
    }
    return K[K.length - 1].slice(1);
  }
  _coastLine() {
    const c = this.course, o = {}, pts = [];
    const sA = -SEA.MARGIN - 600, sB = c.length + SEA.MARGIN + 600, st = 4;
    for (let s = sA; s <= sB; s += st) {
      const [lat, K, bw, rock, dp] = this.coastAt(s);
      c.centre(s, o);
      pts.push([o.x + Math.cos(o.heading) * lat, o.z - Math.sin(o.heading) * lat, K, bw, rock, dp]);
    }
    // smoothed (a moving average, three times over 48 m) so the offset never folds in a bend
    const n = pts.length, w = 6;
    for (let pass = 0; pass < 3; pass++) {
      const cp = pts.map((p) => p.slice());
      for (let i = 0; i < n; i++) {
        const acc = [0, 0, 0, 0, 0, 0];
        let m = 0;
        for (let j = Math.max(0, i - w); j <= Math.min(n - 1, i + w); j++, m++) for (let k = 0; k < 6; k++) acc[k] += cp[j][k];
        for (let k = 0; k < 6; k++) pts[i][k] = acc[k] / m;
      }
    }
    // normals toward the sea (the curve's left: it runs the course's way)
    for (let i = 0; i < n; i++) {
      const a = pts[Math.max(0, i - 1)], b = pts[Math.min(n - 1, i + 1)];
      const dx = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dx, dz) || 1;
      pts[i].push(dz / l, -dx / l);            // left of (dx, dz) with heading = atan2(dx, dz): (cos h, -sin h)
    }
    this.coast = pts;
  }
  _moleDef() {
    const c = this.course, P = c.places, o = {};
    this.mole = MOLE.map(([p, off, lat]) => { c.toWorld(P[p] + off, lat, o); return [o.x, o.z]; });
  }
  // distance to the breakwater's line (m)
  moleDist(x, z) {
    const M = this.mole;
    let best = 1e9;
    for (let i = 0; i < M.length - 1; i++) {
      const [ax, az] = M[i], [bx, bz] = M[i + 1], dx = bx - ax, dz = bz - az;
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz)));
      best = Math.min(best, Math.hypot(x - ax - dx * t, z - az - dz * t));
    }
    return best;
  }

  // ------------------------------------------------------------ coarse fields
  _fields() {
    const nx = (this.x1 - this.x0) / CELL + 1, nz = (this.z1 - this.z0) / CELL + 1, N = nx * nz;
    this.fx = nx; this.fz = nz;
    const D = new Float32Array(N).fill(1e9), DS = new Float32Array(N);
    const YW = new Float32Array(N), W = new Float32Array(N);
    const R = this.r4, n4 = this.n4, X0 = this.x0, Z0 = this.z0;
    const cell = (x, z) => { const i = Math.round((x - X0) / CELL), j = Math.round((z - Z0) / CELL); return i >= 0 && j >= 0 && i < nx && j < nz ? j * nx + i : -1; };
    for (let k = 0; k < n4; k++) {
      const x = R[k * 4], z = R[k * 4 + 1], y = R[k * 4 + 2], s = R[k * 4 + 3];
      const ci = Math.round((x - X0) / CELL), cj = Math.round((z - Z0) / CELL), rr = 10;
      for (let j = Math.max(0, cj - rr); j <= Math.min(nz - 1, cj + rr); j++) for (let i = Math.max(0, ci - rr); i <= Math.min(nx - 1, ci + rr); i++) {
        const dx = X0 + i * CELL - x, dz = Z0 + j * CELL - z, d = Math.sqrt(dx * dx + dz * dz), q = j * nx + i;
        if (d < D[q]) { D[q] = d; DS[q] = s; }
      }
      const q = cell(x, z);
      if (q >= 0) { YW[q] += y; W[q] += 1; }
    }
    chamfer(D, DS, null, nx, nz);
    // the coastline: signed distance (+ inland) within RC, and its shape where nearest
    const DC = new Float32Array(N).fill(1e9), SG = new Float32Array(N), CI = new Int32Array(N).fill(-1);
    const C = this.coast, rc = Math.ceil(SEA.RC / CELL);
    for (let k = 0; k < C.length; k++) {
      const [x, z] = C[k], nxs = C[k][6], nzs = C[k][7];
      const ci = Math.round((x - X0) / CELL), cj = Math.round((z - Z0) / CELL);
      if (ci < -rc || cj < -rc || ci > nx + rc || cj > nz + rc) continue;
      for (let j = Math.max(0, cj - rc); j <= Math.min(nz - 1, cj + rc); j++) for (let i = Math.max(0, ci - rc); i <= Math.min(nx - 1, ci + rc); i++) {
        const dx = X0 + i * CELL - x, dz = Z0 + j * CELL - z, d2 = dx * dx + dz * dz, q = j * nx + i;
        if (d2 < DC[q]) { DC[q] = d2; SG[q] = dx * nxs + dz * nzs > 0 ? -1 : 1; CI[q] = k; }
      }
    }
    for (let q = 0; q < N; q++) if (DC[q] < 1e9) DC[q] = Math.sqrt(DC[q]);
    chamfer(DC, SG, CI, nx, nz);
    // smoothed road height, near (about 60 m) and far (about 400 m), as the pass's
    const YWf = YW.slice(), Wf = W.slice();
    blur(YW, nx, nz, 4, 3); blur(W, nx, nz, 4, 3);
    blur(YWf, nx, nz, 24, 3); blur(Wf, nx, nz, 24, 3);
    let ym = 0;
    for (let k = 0; k < n4; k++) ym += R[k * 4 + 2];
    ym /= n4;
    const NC = new Float32Array(N), CD = new Float32Array(N), PK = new Float32Array(N), PB = new Float32Array(N), PR = new Float32Array(N), PD = new Float32Array(N);
    for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
      const q = j * nx + i, x = X0 + i * CELL, z = Z0 + j * CELL;
      // (the far mean fades to the course's mean where the blur's reach ends, with no step)
      const far = Wf[q] > 1e-9 ? ym + (YWf[q] / Wf[q] - ym) * (1 - smooth(500, 1000, D[q])) : ym;
      const near = W[q] > 1e-6 ? YW[q] / W[q] : far;
      const S = far + (near - far) * smooth(0.0015, 0.02, W[q]);
      const dc = CD[q] = DC[q] * SG[q];
      const p = C[Math.max(0, CI[q])];
      PK[q] = p[2]; PB[q] = p[3]; PR[q] = p[4]; PD[q] = p[5];
      // inland: the road's height carried out, hills growing away from the coast
      const d = D[q], inl = Math.max(0, dc);
      const rn = (fbm(x / 260, z / 260, 3, 11) - 0.5) * 0.7;
      const wx = x + 200 * (fbm(x / 900, z / 900, 2, 5) - 0.5), wz = z + 200 * (fbm(x / 900 + 7, z / 900, 2, 6) - 0.5);
      const rf = 0.1 + 1.1 * ridged(wx / 1600, wz / 1600, 4, 21) + 0.2 * (fbm(x / 420, z / 420, 3, 9) - 0.5);
      const rel = 0.25 + rn + (rf - 0.25 - rn) * smooth(150, 1100, inl);
      const A = 0.3 * Math.min(Math.max(0, d - 12), 100) + 290 * Math.pow(smooth(120, 2600, inl), 1.1);
      NC[q] = S + A * rel;
    }
    this._D = D; this._DS = DS; this._NC = NC; this._CD = CD; this._PK = PK; this._PB = PB; this._PR = PR; this._PD = PD;
  }
  // signed distance from the coastline (m, + inland), coarse
  coastDist(x, z) { return this._coarse(this._CD, x, z); }
  // the shore's rock share (0 a sand beach .. 1 rock) where (x, z) is nearest
  rockAt(x, z) { return this._coarse(this._PR, x, z); }

  // The natural ground at (x, z): before the grading to the road.
  natural(x, z) {
    const d = this._coarse(this._D, x, z), K = this._coarse(this._PK, x, z), bw = this._coarse(this._PB, x, z);
    const rock = this._coarse(this._PR, x, z), dp = this._coarse(this._PD, x, z);
    // the rocky shores wander in and out of the smoothed line: points and bays, buttresses and gullies
    const rw = smooth(0.75, 0.95, rock);
    const dc = this._coarse(this._CD, x, z) + (rw > 0 ? rw * (16 * (fbm(x / 70, z / 70, 2, 51) - 0.5) + 6 * (fbm(x / 19, z / 19, 2, 52) - 0.5)) : 0);
    let land = this._coarse(this._NC, x, z);
    const kd = smooth(10, 60, d);
    if (kd > 0) land += kd * (5 * (fbm(x / 47, z / 47, 3, 3) - 0.5) + 2 * (fbm(x / 13, z / 13, 2, 8) - 0.5));
    let h;
    if (dc >= 0) {
      // the coast's profile: a beach or shelf, then the cliff (ragged along its face)
      const bh = 1.0 + 1.2 * (1 - rock);
      const rag = 1 + 0.35 * (fbm(x / 23, z / 23, 2, 41) - 0.5) * rock;
      const over = Math.max(0, dc - bw - 70);          // past its reach the profile gives way to the land
      let ch = K * rag * Math.max(0, dc - bw);
      if (rw > 0) {
        // ledges: the rise taken in steps of about 18 m, sheer between
        const u = ch / 18, st = 18 * (Math.floor(u) + smooth(0.3, 1, u - Math.floor(u)));
        ch += (st - ch) * rw;
      }
      const cp = bh * smooth(0, Math.max(1, bw), dc) + ch + 0.03 * over * over - dp * (1 - smooth(0, 1.5, dc));
      h = smin(land, cp, 10);
    } else {
      // the sea bed: shelving down, rocks breaking the surface off the rocky shores
      const a = -dc;
      h = -0.06 * a - 0.3 * Math.max(0, a - 25) - dp * smooth(0, 3, a);
      if (h < -38) h = -38 - 0.02 * (a - 300);
      const nr = fbm(x / 11, z / 11, 2, 5) - 0.42;
      h += rock * Math.max(0, nr) * 7 * (1 - smooth(6, 40, a));
    }
    // the breakwater: rock armour sloping off a flat top
    const md = this.moleDist(x, z);
    if (md < 30) h = Math.max(h, MOLE_TOP - 0.85 * Math.max(0, md - 4) + 0.5 * (fbm(x / 3, z / 3, 2, 17) - 0.5) * smooth(4, 6, md));
    return h;
  }

  // ------------------------------------------------------------ grading (as passland.js _grade)
  _grade() {
    const c = this.course, E = c.extent, m = CON_R + 140;
    const x0 = Math.floor((E.x0 - m) / LAT) * LAT, z0 = Math.floor((E.z0 - m) / LAT) * LAT;
    const nx = Math.ceil((E.x1 + m - x0) / LAT) + 1, nz = Math.ceil((E.z1 + m - z0) / LAT) + 1, N = nx * nz;
    const hi = new Float32Array(N).fill(Infinity), lo = new Float32Array(N).fill(-Infinity);
    const dhi = new Float32Array(N).fill(Infinity), dlo = new Float32Array(N).fill(Infinity), dmin = new Float32Array(N).fill(1e9);
    const hole = new Uint8Array(N), ns = new Float32Array(N), bn = new Float32Array(N);
    const [b0, b1] = this.bridge, [g0, g1] = this.gallery, o = {}, rr = Math.ceil(CON_R / LAT);
    const nS = Math.floor(c.length) + 1;
    for (let k = 0; k < nS; k++) {
      const s = Math.min(c.length, k);
      c.centre(s, o);
      const x = o.x, z = o.z, y = o.y, Lx = Math.cos(o.heading), Lz = -Math.sin(o.heading), sb = Math.sin(o.bank);
      const onB = s > b0 && s < b1, inG = s > g0 - 25 && s < g1 + 25;
      const rock = inG ? SEA.GALLERY_ROCK * smooth(g0 - 25, g0 + 5, s) * (1 - smooth(g1 - 5, g1 + 25, s)) : 0;
      const ci = Math.round((x - x0) / LAT), cj = Math.round((z - z0) / LAT);
      for (let j = Math.max(0, cj - rr); j <= Math.min(nz - 1, cj + rr); j++) {
        const dz = z0 + j * LAT - z;
        for (let i = Math.max(0, ci - rr); i <= Math.min(nx - 1, ci + rr); i++) {
          const dx = x0 + i * LAT - x, d2 = dx * dx + dz * dz;
          if (d2 > CON_R * CON_R) continue;
          const d = Math.sqrt(d2), q = j * nx + i;
          const latR = dx * Lx + dz * Lz;
          let lat = latR;
          if (lat > 6.5) lat = 6.5; else if (lat < -6.5) lat = -6.5;
          const base = y - lat * sb - SINK;
          if (onB) {
            // the bridge: the ground kept well under the deck, nothing filled in
            if (d < dmin[q]) { dmin[q] = d; ns[q] = s; bn[q] = NaN; }
            const hv = base - 5 + CUT_K * Math.max(0, d - 9);
            if (hv < hi[q]) { hi[q] = hv; dhi[q] = d; }
            continue;
          }
          if (d < dmin[q]) { dmin[q] = d; ns[q] = s; bn[q] = base; }
          if (rock > 0 && latR < -9.4 && d < 40) {
            // the gallery: the cliff face stands over its land side
            const lv = y + rock - 0.2 * (d - 9.4);
            if (lv > lo[q]) { lo[q] = lv; dlo[q] = d * 0.5; }
            continue;
          }
          const hv = base + CUT_K * (d - CUT_W), lv = base - FILL_K * (d - FILL_W);
          if (hv < hi[q]) { hi[q] = hv; dhi[q] = d; }
          if (lv > lo[q]) { lo[q] = lv; dlo[q] = d; }
        }
      }
    }
    this._g = { x0, z0, nx, nz, hi, lo, dhi, dlo, dmin, hole, ns, bn };
  }

  // ------------------------------------------------------------ blocks
  // Level per 48 m block: 0 (4 m cells) near the road and along the shore near it, 1 (12 m)
  // further, 2 (48 m) far; -1 (left out) deep under the sea, where the sea's sheet covers all.
  _blocks() {
    const nbx = this.nbx, nbz = this.nbz, lv = new Int8Array(nbx * nbz);
    for (let j = 0; j < nbz; j++) for (let i = 0; i < nbx; i++) {
      const cx = this.x0 + (i + 0.5) * BLOCK, cz = this.z0 + (j + 0.5) * BLOCK, hb = BLOCK * 0.71;
      const d = this.roadDist(cx, cz) - hb, dc = this.coastDist(cx, cz), md = this.moleDist(cx, cz) - hb;
      let l = d < 46 || md < 30 || (Math.abs(dc) < 46 + hb && d < 260) ? 0 : d < 380 || (Math.abs(dc) < 120 + hb && d < 1300) ? 1 : 2;
      if (l > 0 && dc < -60 && md > 40) {
        let top = -Infinity;
        for (const [a, b] of [[0, 0], [1, 0], [0, 1], [1, 1], [0.5, 0.5]]) top = Math.max(top, this.natural(this.x0 + (i + a) * BLOCK, this.z0 + (j + b) * BLOCK));
        if (top < -SEA.DS - 4) l = -1;
      }
      lv[j * nbx + i] = l;
    }
    this.level = lv;
  }
}
// The lattice's readers, as the pass's land has them (they use only the fields above).
for (const k of ['_coarse', 'roadDist', 'lattice', 'nearRoad', 'nearS', 'height', 'surface', 'blockLevel']) CoastLand.prototype[k] = PassLand.prototype[k];

// Chamfer distance transform of a field d (with a value v carried from the nearest cell and,
// optionally, a second w): cells past the rasterized reach take their nearest's.
function chamfer(D, V, Wv, nx, nz) {
  const dg = CELL * Math.SQRT2;
  const take = (q, p, step) => { if (D[p] + step < D[q]) { D[q] = D[p] + step; V[q] = V[p]; if (Wv) Wv[q] = Wv[p]; } };
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const q = j * nx + i;
    if (i > 0) take(q, q - 1, CELL);
    if (j > 0) take(q, q - nx, CELL);
    if (i > 0 && j > 0) take(q, q - nx - 1, dg);
    if (i < nx - 1 && j > 0) take(q, q - nx + 1, dg);
  }
  for (let j = nz - 1; j >= 0; j--) for (let i = nx - 1; i >= 0; i--) {
    const q = j * nx + i;
    if (i < nx - 1) take(q, q + 1, CELL);
    if (j < nz - 1) take(q, q + nx, CELL);
    if (i < nx - 1 && j < nz - 1) take(q, q + nx + 1, dg);
    if (i > 0 && j < nz - 1) take(q, q + nx - 1, dg);
  }
}

export { LEVEL_STEP };
