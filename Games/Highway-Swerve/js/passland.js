// The mountain pass's land (pass.js): the ground round the course, as a height function on a
// 4 m lattice, with no three.js, so the tests can check it against the road.
//
// How the ground is made:
//  - Coarse fields on a 16 m grid over the whole area (the course's box and 2.6 km round it):
//    the distance to the road; the road's height smoothed outward (a normalized convolution of
//    the road samples, so between the switchbacks' legs it becomes the hillside); a relief offset
//    per place (each side of the road: up for a hillside, down for a drop) smoothed the same way;
//    and the relief itself (rolling near the road, ridged mountains far off, a spur over the
//    tunnel, a rise at the area's edge so its rim is a skyline of peaks).
//  - The natural ground is the smoothed road height plus the relief scaled by the distance to the
//    road, plus a little detail; the river and the lake are carved into it.
//  - Then it is graded to the road on a 4 m lattice round the course: every road sample (1 m
//    apart) bounds the ground near it from above (a cut, CUT_K per metre from CUT_W) and from below
//    (a fill, FILL_K per metre from FILL_W); under the paved width and its verge the ground sits
//    SINK under the road surface. Where two parts of the road disagree (the switchbacks) the nearer
//    one wins. In the tunnel the ground is held TUNNEL_COVER above the road, and the lattice cells
//    over the tube are left out (the tube's own roof covers them).
//
// World axes as the course's (passcourse.js): Y up, heading 0 faces +Z, +lat is the driver's left.
import { PassCourse } from './passcourse.js';

export const SQUARE = [150, 200, 6.6, 34];
export const LAND = Object.freeze({
  CELL: 16,            // coarse field grid (m)
  LAT: 4,              // fine lattice (m)
  BLOCK: 48,           // terrain block (m): 12 fine cells, 4 mid cells or 1 far cell
  MARGIN: 2640,        // land round the course's box (m)
  SINK: 0.6,           // ground under the road surface, under the paved width and verge
  FLAT_W: 9.0,         // ground held at the road (minus SINK) out to here
  CUT_W: 10.8, CUT_K: 2.5,      // cut: from CUT_W, rising CUT_K per metre at most
  FILL_W: 9.0, FILL_K: 1.2,     // fill: from FILL_W, falling FILL_K per metre at most
  CON_R: 64,           // reach of the grading (m)
  TUNNEL_COVER: 10,    // ground over the tunnel's road (m)
  HOLE_W: 11,          // lattice cells this close to the tunnel's road are left out
});
const { CELL, LAT, BLOCK, MARGIN, SINK, FLAT_W, CUT_W, CUT_K, FILL_W, FILL_K, CON_R, TUNNEL_COVER, HOLE_W } = LAND;

// Places: [place, offset from its start, relief bias (both sides), tilt (+ the left side up),
// relief amplitude]. Piecewise constant along s from each entry; the fields smooth them.
const RELIEF = [
  ['village', -600, 0.1, 0, 0.3],
  ['village', 300, 0.15, 0.1, 0.45],
  ['river', 60, 0.3, 0.55, 1],
  ['sweepers', 0, 0.45, 0.15, 1],
  ['switchbacks', 0, 0.05, 0, 0.55],
  ['tunnelApproach', 0, 0.7, 0, 1],
  ['tunnel', 0, 1.0, 0, 1],
  ['ridge', 60, -1.0, 0.25, 1],
  ['viewpoint', -40, -0.7, -1.3, 1],
  ['descent', 0, -0.05, 0.1, 0.8],
  ['lake', -60, 0.35, -0.9, 1],
];

// ---------------------------------------------------------------- noise
function hash(i, j, s) {
  let h = (Math.imul(i, 374761393) + Math.imul(j, 668265263) + Math.imul(s, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}
// gradient noise, about 0..1 (0.5 on average); each octave turned, so no grid lines show
const GR = [];
for (let k = 0; k < 16; k++) GR.push([Math.cos(k * Math.PI / 8 + 0.3), Math.sin(k * Math.PI / 8 + 0.3)]);
export function vnoise(x, z, s) {
  const i = Math.floor(x), j = Math.floor(z), fx = x - i, fz = z - j;
  const u = fx * fx * fx * (fx * (fx * 6 - 15) + 10), v = fz * fz * fz * (fz * (fz * 6 - 15) + 10);
  const g = (a, b) => GR[(hash(a, b, s) * 16) | 0];
  const ga = g(i, j), gb = g(i + 1, j), gc = g(i, j + 1), gd = g(i + 1, j + 1);
  const a = ga[0] * fx + ga[1] * fz, b = gb[0] * (fx - 1) + gb[1] * fz, c = gc[0] * fx + gc[1] * (fz - 1), d = gd[0] * (fx - 1) + gd[1] * (fz - 1);
  const n = a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  return 0.5 + n * 0.75;
}
const ROT = [[1, 0], [Math.cos(0.9), Math.sin(0.9)], [Math.cos(2.1), Math.sin(2.1)], [Math.cos(-1.3), Math.sin(-1.3)]];
export function fbm(x, z, oct, s) {
  let a = 0.5, f = 1, sum = 0, norm = 0;
  for (let k = 0; k < oct; k++) {
    const c = ROT[k & 3][0], sn = ROT[k & 3][1];
    sum += a * vnoise((x * c - z * sn) * f, (x * sn + z * c) * f, s + k * 17); norm += a; a *= 0.5; f *= 2.03;
  }
  return sum / norm;
}
// ridged: sharp crests, 0..1
export function ridged(x, z, oct, s) {
  let a = 0.5, f = 1, sum = 0, norm = 0, w = 1;
  for (let k = 0; k < oct; k++) {
    const c = ROT[k & 3][0], sn = ROT[k & 3][1];
    let n = 1 - Math.min(1, Math.abs(2 * vnoise((x * c - z * sn) * f, (x * sn + z * c) * f, s + k * 31) - 1));
    n *= n;
    sum += n * a * w; norm += a;
    w = Math.min(1, n * 1.8);
    a *= 0.5; f *= 2.1;
  }
  return sum / norm;
}
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

// Separable box blur of a w x h array (in place, `it` times each way, radius r).
export function blur(a, w, h, r, it) {
  const tmp = new Float32Array(Math.max(w, h)), inv = 1 / (2 * r + 1);
  for (let n = 0; n < it; n++) {
    for (let j = 0; j < h; j++) {
      const o = j * w;
      let acc = 0;
      for (let i = -r; i <= r; i++) acc += a[o + Math.min(w - 1, Math.max(0, i))];
      for (let i = 0; i < w; i++) {
        tmp[i] = acc * inv;
        acc += a[o + Math.min(w - 1, i + r + 1)] - a[o + Math.max(0, i - r)];
      }
      for (let i = 0; i < w; i++) a[o + i] = tmp[i];
    }
    for (let i = 0; i < w; i++) {
      let acc = 0;
      for (let j = -r; j <= r; j++) acc += a[Math.min(h - 1, Math.max(0, j)) * w + i];
      for (let j = 0; j < h; j++) {
        tmp[j] = acc * inv;
        acc += a[Math.min(h - 1, j + r + 1) * w + i] - a[Math.max(0, j - r) * w + i];
      }
      for (let j = 0; j < h; j++) a[j * w + i] = tmp[j];
    }
  }
}

// A cell's two triangles: split along the diagonal whose ends differ least in height (the mesh
// does the same: diagSplit), so a cell across a cut's toe bends along the toe, not across it.
// a (0,0), b (1,0), c (0,1), d (1,1); u, v in the cell.
export const diagSplit = (a, b, c, d) => Math.abs(a - d) <= Math.abs(b - c);
export function tri(a, b, c, d, u, v) {
  if (diagSplit(a, b, c, d)) return u > v ? a + (b - a) * u + (d - b) * v : a + (d - c) * u + (c - a) * v;
  // split b-c: triangles (a, b, c) and (b, d, c)
  return u + v < 1 ? a + (b - a) * u + (c - a) * v : d + (c - d) * (1 - u) + (b - d) * (1 - v);
}

// ---------------------------------------------------------------- the land
export class PassLand {
  constructor(course = new PassCourse()) {
    this.course = course;
    const E = course.extent, P = course.places;
    this.tunnel = [P.tunnel, P.ridge];
    // the area, snapped to blocks
    this.x0 = Math.floor((E.x0 - MARGIN) / BLOCK) * BLOCK; this.x1 = Math.ceil((E.x1 + MARGIN) / BLOCK) * BLOCK;
    this.z0 = Math.floor((E.z0 - MARGIN) / BLOCK) * BLOCK; this.z1 = Math.ceil((E.z1 + MARGIN) / BLOCK) * BLOCK;
    this.nbx = (this.x1 - this.x0) / BLOCK; this.nbz = (this.z1 - this.z0) / BLOCK;
    const o = {};
    // road samples, 4 m (fields) and 1 m (grading)
    const n4 = Math.floor(course.length / 4) + 1;
    this.r4 = new Float64Array(n4 * 4);           // x, z, y, s
    for (let i = 0; i < n4; i++) { const s = i * 4; course.centre(s, o); this.r4.set([o.x, o.z, o.y, s], i * 4); }
    this.n4 = n4;
    this._relief = RELIEF.map(([p, off, b, t, a]) => [P[p] + off, b, t, a]);
    this._lakeDef();
    this._squareDef();
    this._riverDef();
    this._fields();
    this._grade();
    this._riverGrid();
    this._blocks();
  }

  reliefAt(s) {
    const R = this._relief;
    let k = 0;
    for (let i = 0; i < R.length; i++) if (s >= R[i][0]) k = i;
    return R[k];
  }

  // ------------------------------------------------------------ the lake and the river
  _lakeDef() {
    // south of the finish straight (the driver's left there), clear of the descent
    const P = this.course.places, o = {};
    this.course.centre(P.lake + 240, o);
    this.lake = { x: o.x + 40, z: o.z - 218, rx: 360, rz: 182, y: o.y - 2.7 };
  }
  // signed distance (m, approximate) from the lake's shoreline ellipse; negative inside
  lakeDist(x, z) {
    const L = this.lake, wx = x - L.x, wz = z - L.z, dx = wx / L.rx, dz = wz / L.rz, r = Math.sqrt(dx * dx + dz * dz);
    const w = Math.hypot(wx, wz) || 1, ux = wx / w, uz = wz / w;
    return (r - 1) * (L.rx * L.rz) / Math.hypot(L.rz * ux, L.rx * uz);
  }
  // the village square: a level paved rectangle on the left of the road (SQUARE: s from, s to,
  // lat from, lat to); the ground under it is levelled to its height
  _squareDef() {
    const c = this.course, o = {}, [s0, s1, a0, a1] = SQUARE;
    c.centre((s0 + s1) / 2, o);
    const fx = Math.sin(o.heading), fz = Math.cos(o.heading), lx = Math.cos(o.heading), lz = -Math.sin(o.heading);
    c.toWorld(s0, 6.5, o); const ya = o.y; c.toWorld(s1, 6.5, o);
    c.centre((s0 + s1) / 2, o);
    this.square = { x: o.x, z: o.z, fx, fz, lx, lz, f0: s0 - (s0 + s1) / 2, f1: s1 - (s0 + s1) / 2, a0, a1, y: Math.max(ya, o.y) + 0.12 };
  }
  // how far (x, z) is outside the square (negative inside), m
  squareDist(x, z) {
    const q = this.square, dx = x - q.x, dz = z - q.z, f = dx * q.fx + dz * q.fz, a = dx * q.lx + dz * q.lz;
    return Math.max(q.f0 - f, f - q.f1, q.a0 - a, a - q.a1);
  }
  _riverDef() {
    // along the river straight on the driver's right, on into the mountains upstream (past the
    // sweepers) and down the valley past the village
    const c = this.course, P = c.places, o = {}, pts = [];
    const latAt = (s) => -46 + 16 * smooth(250, 520, s);
    const yAt = (s) => { c.centre(s, o); return o.y - 4.6 - 0.8 * smooth(500, 900, s); };
    // downstream: south from the village
    c.centre(0, o);
    let x = o.x + Math.cos(o.heading) * latAt(0), z = o.z - Math.sin(o.heading) * latAt(0), y = yAt(0);
    const down = [];
    for (let k = 1; k <= 150; k++) {
      const d = k * 6, h = Math.PI + 0.25 * Math.sin(d / 260);
      down.push([x + Math.sin(h) * d * 0.98, z + Math.cos(h) * d, y - d * 0.006]);
    }
    for (let k = down.length - 1; k >= 0; k--) pts.push(down[k]);
    const sEnd = P.sweepers + 20;
    for (let s = 0; s <= sEnd; s += 6) {
      c.centre(s, o);
      const lat = latAt(s);
      pts.push([o.x + Math.cos(o.heading) * lat, o.z - Math.sin(o.heading) * lat, yAt(s)]);
    }
    // upstream: on north, bending away to the west
    c.centre(sEnd, o);
    let px = pts[pts.length - 1][0], pz = pts[pts.length - 1][1], py = pts[pts.length - 1][2], h = 0.05;
    for (let k = 1; k <= 160; k++) {
      h -= 0.0045 * (k < 90 ? 1 : 0.3);
      const hh = h + 0.12 * Math.sin(k / 9);
      px += Math.sin(hh) * 6; pz += Math.cos(hh) * 6; py += 6 * (0.022 + 0.03 * smooth(40, 140, k));
      pts.push([px, pz, py]);
    }
    this.river = { pts, half: 7.5 };
  }
  // the river's water level and distance from its middle at (x, z), from the 4 m river grid
  riverAt(x, z) {
    const R = this._rg;
    if (!R) return null;
    const i = Math.round((x - R.x0) / LAT), j = Math.round((z - R.z0) / LAT);
    if (i < 0 || j < 0 || i >= R.nx || j >= R.nz) return null;
    const k = j * R.nx + i;
    return R.d[k] < 40 ? { d: R.d[k], y: R.y[k] } : null;
  }
  _riverGrid() {
    const pts = this.river.pts;
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (const p of pts) { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); z0 = Math.min(z0, p[1]); z1 = Math.max(z1, p[1]); }
    const m = 44;
    x0 = Math.floor((x0 - m) / LAT) * LAT; z0 = Math.floor((z0 - m) / LAT) * LAT;
    const nx = Math.ceil((x1 + m - x0) / LAT) + 1, nz = Math.ceil((z1 + m - z0) / LAT) + 1;
    const d = new Float32Array(nx * nz).fill(1e9), y = new Float32Array(nx * nz);
    const rr = 40 / LAT;
    for (let k = 0; k < pts.length - 1; k++) {
      const a = pts[k], b = pts[k + 1];
      for (let t = 0; t < 3; t++) {
        const f = t / 3, px = a[0] + (b[0] - a[0]) * f, pz = a[1] + (b[1] - a[1]) * f, py = a[2] + (b[2] - a[2]) * f;
        const ci = Math.round((px - x0) / LAT), cj = Math.round((pz - z0) / LAT);
        for (let j = Math.max(0, cj - rr - 1); j <= Math.min(nz - 1, cj + rr + 1); j++) {
          for (let i = Math.max(0, ci - rr - 1); i <= Math.min(nx - 1, ci + rr + 1); i++) {
            const dx = x0 + i * LAT - px, dz = z0 + j * LAT - pz, dd = Math.sqrt(dx * dx + dz * dz), q = j * nx + i;
            if (dd < d[q]) { d[q] = dd; y[q] = py; }
          }
        }
      }
    }
    this._rg = { x0, z0, nx, nz, d, y };
  }

  // ------------------------------------------------------------ coarse fields
  _fields() {
    const nx = (this.x1 - this.x0) / CELL + 1, nz = (this.z1 - this.z0) / CELL + 1, N = nx * nz;
    this.fx = nx; this.fz = nz;
    const D = new Float32Array(N).fill(1e9), DS = new Float32Array(N);
    const YW = new Float32Array(N), W = new Float32Array(N), QW = new Float32Array(N), QN = new Float32Array(N), AW = new Float32Array(N);
    const R = this.r4, n4 = this.n4, X0 = this.x0, Z0 = this.z0;
    const cell = (x, z) => { const i = Math.round((x - X0) / CELL), j = Math.round((z - Z0) / CELL); return i >= 0 && j >= 0 && i < nx && j < nz ? j * nx + i : -1; };
    const o = {};
    for (let k = 0; k < n4; k++) {
      const x = R[k * 4], z = R[k * 4 + 1], y = R[k * 4 + 2], s = R[k * 4 + 3];
      const ci = Math.round((x - X0) / CELL), cj = Math.round((z - Z0) / CELL), rr = 10;
      for (let j = Math.max(0, cj - rr); j <= Math.min(nz - 1, cj + rr); j++) for (let i = Math.max(0, ci - rr); i <= Math.min(nx - 1, ci + rr); i++) {
        const dx = X0 + i * CELL - x, dz = Z0 + j * CELL - z, d = Math.sqrt(dx * dx + dz * dz), q = j * nx + i;
        if (d < D[q]) { D[q] = d; DS[q] = s; }
      }
      const q = cell(x, z);
      if (q >= 0) { YW[q] += y; W[q] += 1; }
      // relief offset: either side, near and further out
      this.course.centre(s, o);
      const [, b, t, a] = this.reliefAt(s), cx = Math.cos(o.heading), sz = -Math.sin(o.heading);
      for (const [lat, v] of [[24, b + t], [-24, b - t], [64, b + t], [-64, b - t]]) {
        const q2 = cell(x + cx * lat, z + sz * lat);
        if (q2 >= 0) { QW[q2] += v; QN[q2] += 1; }
      }
      if (q >= 0) AW[q] += a;
    }
    // distance beyond the rasterized reach: a chamfer transform
    const dg = CELL * Math.SQRT2;
    for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
      const q = j * nx + i;
      if (i > 0 && D[q - 1] + CELL < D[q]) { D[q] = D[q - 1] + CELL; DS[q] = DS[q - 1]; }
      if (j > 0 && D[q - nx] + CELL < D[q]) { D[q] = D[q - nx] + CELL; DS[q] = DS[q - nx]; }
      if (i > 0 && j > 0 && D[q - nx - 1] + dg < D[q]) { D[q] = D[q - nx - 1] + dg; DS[q] = DS[q - nx - 1]; }
      if (i < nx - 1 && j > 0 && D[q - nx + 1] + dg < D[q]) { D[q] = D[q - nx + 1] + dg; DS[q] = DS[q - nx + 1]; }
    }
    for (let j = nz - 1; j >= 0; j--) for (let i = nx - 1; i >= 0; i--) {
      const q = j * nx + i;
      if (i < nx - 1 && D[q + 1] + CELL < D[q]) { D[q] = D[q + 1] + CELL; DS[q] = DS[q + 1]; }
      if (j < nz - 1 && D[q + nx] + CELL < D[q]) { D[q] = D[q + nx] + CELL; DS[q] = DS[q + nx]; }
      if (i < nx - 1 && j < nz - 1 && D[q + nx + 1] + dg < D[q]) { D[q] = D[q + nx + 1] + dg; DS[q] = DS[q + nx + 1]; }
      if (i > 0 && j < nz - 1 && D[q + nx - 1] + dg < D[q]) { D[q] = D[q + nx - 1] + dg; DS[q] = DS[q + nx - 1]; }
    }
    // smoothed road height: near (about 60 m) and far (about 400 m), normalized
    const YWf = YW.slice(), Wf = W.slice();
    blur(YW, nx, nz, 4, 3); blur(W, nx, nz, 4, 3);
    blur(QW, nx, nz, 4, 3); blur(QN, nx, nz, 4, 3);
    const AWb = AW.slice(), Wb = Wf.slice();
    blur(AWb, nx, nz, 6, 3); blur(Wb, nx, nz, 6, 3);
    blur(YWf, nx, nz, 24, 3); blur(Wf, nx, nz, 24, 3);
    let ym = 0;
    for (let k = 0; k < n4; k++) ym += R[k * 4 + 2];
    ym /= n4;
    const NC = new Float32Array(N), SY = new Float32Array(N);
    const P = this.course.places, tm = (P.tunnel + P.ridge) / 2;
    this.course.centre(tm, o);
    const bx = o.x, bz = o.z, by = o.y;
    const ex0 = this.x0, ex1 = this.x1, ez0 = this.z0, ez1 = this.z1;
    for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
      const q = j * nx + i, x = X0 + i * CELL, z = Z0 + j * CELL;
      const far = Wf[q] > 1e-7 ? YWf[q] / Wf[q] : ym;
      const near = W[q] > 1e-6 ? YW[q] / W[q] : far;
      const S = far + (near - far) * smooth(0.0015, 0.02, W[q]);
      SY[q] = S;
      const d = D[q];
      const qv = QN[q] > 1e-6 ? (QW[q] / QN[q]) * smooth(0.002, 0.03, QN[q]) : 0;
      const ak = Wb[q] > 1e-6 ? 0.25 + 0.75 * ((AWb[q] / Wb[q]) * smooth(0.001, 0.01, Wb[q]) + (1 - smooth(0.001, 0.01, Wb[q]))) : 1;
      const akk = Math.min(1, ak + smooth(150, 600, d));
      // relief: rolling near the road, ridged mountains further off
      const rn = (fbm(x / 210, z / 210, 3, 11) - 0.5) * 0.7;
      const wx = x + 180 * (fbm(x / 900, z / 900, 2, 5) - 0.5), wz = z + 180 * (fbm(x / 900 + 7, z / 900, 2, 6) - 0.5);
      const rf = -0.25 + 1.45 * ridged(wx / 1500, wz / 1500, 5, 21) + 0.2 * (fbm(x / 420, z / 420, 3, 9) - 0.5);
      const rel = rn + (rf - rn) * smooth(120, 900, d);
      const A = 0.5 * Math.min(Math.max(0, d - 10), 120) + 880 * Math.pow(Math.min(1, Math.max(0, (d - 130) / 1500)), 1.25);
      let h = S + A * akk * (rel + qv * (1 - smooth(200, 700, d)));
      // the spur the tunnel runs through
      const bd2 = ((x - bx) * (x - bx) + (z - bz) * (z - bz)) / (170 * 170);
      h += 80 * Math.exp(-bd2);
      // the rim of the area rises to a skyline of peaks
      const de = Math.min(x - ex0, ex1 - x, z - ez0, ez1 - z);
      h += 520 * (1 - smooth(0, 1100, de)) * (0.6 + 0.4 * ridged(x / 700, z / 700, 3, 44));
      NC[q] = h;
    }
    this._D = D; this._DS = DS; this._NC = NC; this._SY = SY;
  }

  // bilinear on the coarse grid
  _coarse(a, x, z) {
    const fx = (x - this.x0) / CELL, fz = (z - this.z0) / CELL, nx = this.fx, nz = this.fz;
    let i = Math.floor(fx), j = Math.floor(fz);
    if (i < 0) i = 0; if (j < 0) j = 0; if (i > nx - 2) i = nx - 2; if (j > nz - 2) j = nz - 2;
    const u = Math.min(1, Math.max(0, fx - i)), v = Math.min(1, Math.max(0, fz - j)), q = j * nx + i;
    return (a[q] * (1 - u) + a[q + 1] * u) * (1 - v) + (a[q + nx] * (1 - u) + a[q + nx + 1] * u) * v;
  }
  roadDist(x, z) { return this._coarse(this._D, x, z); }

  // The natural ground at (x, z): before the grading to the road.
  natural(x, z) {
    let h = this._coarse(this._NC, x, z);
    const d = this._coarse(this._D, x, z);
    // detail: banks and hollows, less near the road
    const k = smooth(10, 60, d);
    if (k > 0) h += k * (6 * (fbm(x / 47, z / 47, 3, 3) - 0.5) + 2.2 * (fbm(x / 13, z / 13, 2, 8) - 0.5));
    // the river
    const r = this.riverAt(x, z);
    if (r) {
      const hw = this.river.half;
      const bed = r.d < hw - 3 ? r.y - 1.7 : r.d < hw + 0.5 ? r.y - 1.7 + 1.9 * smooth(hw - 3, hw + 0.5, r.d) : r.y + 0.2 + 0.55 * (r.d - hw - 0.5);
      h = Math.min(h, bed);
    }
    // the village square: level ground under the paving, blending back over 14 m
    const qd = this.squareDist(x, z);
    if (qd < 14) h += (this.square.y - 0.1 - h) * (1 - smooth(0, 14, qd));
    // the lake: a low shore shelving into deep water, natural ground again 100 m out (low enough
    // near the road that the water is seen from a car on the lakeside straight)
    const ld = this.lakeDist(x, z);
    if (ld < 100) {
      const L = this.lake;
      const p = ld < -40 ? L.y - 3.6 - 6 * smooth(-40, -160, ld) : L.y - 0.5 + 0.08 * ld;
      const w = 1 - smooth(50, 100, ld);
      h = ld < 0 ? Math.min(h, p) : h + (Math.min(h, p) - h) * w;
    }
    return h;
  }

  // ------------------------------------------------------------ grading
  _grade() {
    const c = this.course, E = c.extent, m = CON_R + 140;
    const x0 = Math.floor((E.x0 - m) / LAT) * LAT, z0 = Math.floor((E.z0 - m) / LAT) * LAT;
    const nx = Math.ceil((E.x1 + m - x0) / LAT) + 1, nz = Math.ceil((E.z1 + m - z0) / LAT) + 1, N = nx * nz;
    const hi = new Float32Array(N).fill(Infinity), lo = new Float32Array(N).fill(-Infinity);
    const dhi = new Float32Array(N).fill(Infinity), dlo = new Float32Array(N).fill(Infinity), dmin = new Float32Array(N).fill(1e9);
    const hole = new Uint8Array(N), ns = new Float32Array(N), bn = new Float32Array(N);
    const [t0, t1] = this.tunnel, o = {}, rr = Math.ceil(CON_R / LAT);
    const nS = Math.floor(c.length) + 1;
    for (let k = 0; k < nS; k++) {
      const s = Math.min(c.length, k);
      c.centre(s, o);
      const x = o.x, z = o.z, y = o.y, Lx = Math.cos(o.heading), Lz = -Math.sin(o.heading), sb = Math.sin(o.bank);
      const inT = s > t0 + 3 && s < t1 - 3, holeS = s > t0 - 1 && s < t1 + 1;
      const ci = Math.round((x - x0) / LAT), cj = Math.round((z - z0) / LAT);
      for (let j = Math.max(0, cj - rr); j <= Math.min(nz - 1, cj + rr); j++) {
        const dz = z0 + j * LAT - z;
        for (let i = Math.max(0, ci - rr); i <= Math.min(nx - 1, ci + rr); i++) {
          const dx = x0 + i * LAT - x, d2 = dx * dx + dz * dz;
          if (d2 > CON_R * CON_R) continue;
          const d = Math.sqrt(d2), q = j * nx + i;
          if (holeS && d < HOLE_W) hole[q] = 1;
          let lat = dx * Lx + dz * Lz;
          if (lat > 6.5) lat = 6.5; else if (lat < -6.5) lat = -6.5;
          const base = y - lat * sb - SINK;
          if (d < dmin[q]) { dmin[q] = d; ns[q] = s; bn[q] = inT ? NaN : base; }
          if (inT) {
            const lv = y + TUNNEL_COVER - (d > 16 ? FILL_K * (d - 16) : 0);
            if (lv > lo[q]) { lo[q] = lv; dlo[q] = d; }
            continue;
          }
          // pure cones (no flat top): the envelope of many samples is then the cone of the
          // road line itself, whatever the grade; under the road the nearest sample rules
          const hv = base + CUT_K * (d - CUT_W), lv = base - FILL_K * (d - FILL_W);
          if (hv < hi[q]) { hi[q] = hv; dhi[q] = d; }
          if (lv > lo[q]) { lo[q] = lv; dlo[q] = d; }
        }
      }
    }
    this._g = { x0, z0, nx, nz, hi, lo, dhi, dlo, dmin, hole, ns, bn };
  }

  // Ground height at a lattice point (x, z multiples of LAT). Also sets this.lastHole.
  lattice(x, z) {
    const G = this._g;
    let h = this.natural(x, z);
    this.lastHole = 0;
    const i = Math.round((x - G.x0) / LAT), j = Math.round((z - G.z0) / LAT);
    if (i >= 0 && j >= 0 && i < G.nx && j < G.nz) {
      const q = j * G.nx + i, a = G.lo[q], b = G.hi[q];
      this.lastHole = G.hole[q];
      const bn = G.bn[q], dm = G.dmin[q];
      if (dm < FLAT_W && bn === bn) h = bn;
      // the ditch out to the cut's toe: the nearest road alone (its own cones dip in here)
      else if (dm < CUT_W && bn === bn) h = h > bn ? bn : Math.max(h, bn - FILL_K * Math.max(0, dm - FILL_W));
      else if (a > b) h = G.dlo[q] < G.dhi[q] ? a : b;
      else if (h < a) h = a;
      else if (h > b) h = b;
    }
    return h;
  }
  // distance to the road (exact near it, from the grading lattice; coarse further out)
  nearRoad(x, z) {
    const G = this._g, i = Math.round((x - G.x0) / LAT), j = Math.round((z - G.z0) / LAT);
    if (i >= 0 && j >= 0 && i < G.nx && j < G.nz) { const d = G.dmin[j * G.nx + i]; if (d < 1e8) return d; }
    return this.roadDist(x, z);
  }
  // nearest course s (grading lattice), or -1 out of its reach
  nearS(x, z) {
    const G = this._g, i = Math.round((x - G.x0) / LAT), j = Math.round((z - G.z0) / LAT);
    if (i >= 0 && j >= 0 && i < G.nx && j < G.nz) { const q = j * G.nx + i; if (G.dmin[q] < 1e8) return G.ns[q]; }
    return -1;
  }

  // Ground height anywhere: the lattice's two triangles (the diagonal the mesh uses).
  height(x, z) {
    const fx = x / LAT, fz = z / LAT, i = Math.floor(fx), j = Math.floor(fz);
    return tri(this.lattice(i * LAT, j * LAT), this.lattice(i * LAT + LAT, j * LAT), this.lattice(i * LAT, j * LAT + LAT), this.lattice(i * LAT + LAT, j * LAT + LAT), fx - i, fz - j);
  }

  // Ground height as drawn: the lattice of the block's own level (a far block's ground lies a
  // little off the fine lattice's), the same diagonal.
  surface(x, z) {
    const lv = this.blockLevel(Math.floor((x - this.x0) / BLOCK), Math.floor((z - this.z0) / BLOCK));
    if (lv <= 0) return this.height(x, z);
    const st = LEVEL_STEP[lv], fx = x / st, fz = z / st, i = Math.floor(fx), j = Math.floor(fz), X = i * st, Z = j * st;
    return tri(this.lattice(X, Z), this.lattice(X + st, Z), this.lattice(X, Z + st), this.lattice(X + st, Z + st), fx - i, fz - j);
  }

  // ------------------------------------------------------------ blocks
  // Level per 48 m block: 0 (4 m cells) near the road and the river, 1 (12 m) further, 2 (48 m) far.
  _blocks() {
    const nbx = this.nbx, nbz = this.nbz, lv = new Uint8Array(nbx * nbz);
    for (let j = 0; j < nbz; j++) for (let i = 0; i < nbx; i++) {
      const cx = this.x0 + (i + 0.5) * BLOCK, cz = this.z0 + (j + 0.5) * BLOCK;
      const d = this.roadDist(cx, cz) - BLOCK * 0.71;
      const r = this.riverAt(cx, cz);
      const ld = this.lakeDist(cx, cz);
      lv[j * nbx + i] = d < 46 || (r && r.d < 40) ? 0 : d < 380 || Math.abs(ld) < 80 ? 1 : 2;
    }
    // a river that runs outside the river grid's 40 m still needs fine blocks: walk its points
    for (const p of this.river.pts) {
      const i = Math.floor((p[0] - this.x0) / BLOCK), j = Math.floor((p[1] - this.z0) / BLOCK);
      for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) {
        const ii = i + a, jj = j + b;
        if (ii >= 0 && jj >= 0 && ii < nbx && jj < nbz) {
          const cx = this.x0 + (ii + 0.5) * BLOCK, cz = this.z0 + (jj + 0.5) * BLOCK;
          if (Math.hypot(cx - p[0], cz - p[1]) < 40 + BLOCK * 0.71) lv[jj * nbx + ii] = 0;
        }
      }
    }
    this.level = lv;
  }
  blockLevel(i, j) { return i < 0 || j < 0 || i >= this.nbx || j >= this.nbz ? -1 : this.level[j * this.nbx + i]; }
}

export const LEVEL_STEP = [LAT, 12, BLOCK];
