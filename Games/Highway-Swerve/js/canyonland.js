// The desert canyon's land (canyon.js): the ground round the course as a height function on a
// 4 m lattice, with no three.js, so the tests can check it against the road. The lattice, its
// blocks and the grading to the road work as the mountain pass's (passland.js), and the methods
// that read them are passland.js's own (borrowed below).
//
// What the ground is made of (all fields on the 16 m grid, the shapes applied per lattice point
// so cliffs stay sharp):
//  - The desert floor: about 0 m, rolling a few metres, with badlands (terraced buttes and low
//    mesas) beyond 600 m from the road and tiers of cliffs rising round the area's rim. Near the
//    road it follows the road's height (smoothed), so the crests of the open desert stand on the
//    land, not on banks.
//  - The riverbed: a dry wash under the road from where it drops off the desert floor to the
//    slot's head, its bed a little under the road, its banks stepped and steep, 13 m and more
//    high; downstream of the confluence before the arch it leaves the road and winds away east,
//    deepening. Through the slot it narrows to the slot itself: walls rising almost sheer from
//    10 m off the road.
//  - The reef: a sandstone plateau about 28 m over the desert that the slot cuts through, its
//    cliffs facing the wash at the slot's mouth and the basin at its head.
//  - The mesa: a plateau 100 m and more up in the north-west, the switchbacks climbing its face
//    (the ground there is the road's own smoothed height), the rim road along its edge with the
//    drop on the right, and the viewpoint's promontory with drops either side to its tip.
//  - A mound under the butte inside the tightening bend of the open desert (the butte itself is
//    the canyon kit's, canyon.js).
//  - Graded to the road as on the pass (cut CUT_K, fill FILL_K, flat to FLAT_W), but steeper in
//    the slot (the walls), and with no fill on the drop side of the rim and the promontory, so
//    the cliff falls from just past the parapet.
//
// World axes as the course's (canyoncourse.js): Y up, heading 0 faces +Z, +lat is the driver's left.
import { CanyonCourse } from './canyoncourse.js';
import { PassLand, LAND, LEVEL_STEP, fbm, ridged, blur } from './passland.js';

const { CELL, LAT, BLOCK, SINK, FLAT_W, CUT_W, CUT_K, FILL_W, FILL_K, CON_R } = LAND;
export const DESERT = Object.freeze({
  MARGIN: 2640,        // land round the course's box (m)
  REEF: 28,            // the reef's top over the desert floor (m)
  MESA: 100,           // the mesa's top at its edge by the rim road, roughly (it follows the road)
  SLOT_W: 9.8,         // the slot's floor half width (m): its walls' toes
  SLOT_K: 3.4,         // the slot walls' rise per metre (heightfield; the kit's walls stand on the toe)
  CONF: 780,           // the confluence, wash + this: the riverbed leaves the road there, downstream
  BUTTE: [660, 132],   // the butte's middle: [flats + s, lat] (inside the tightening bend)
  POST: [50, 190, 15, 70],     // the trading post's yard: [s from, s to, lat from, lat to]
  PAD: 36,             // the overlook's pad past the road's end (m)
});

const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const lerp = (a, b, t) => a + (b - a) * t;
// a rise taken in steps of `st` m, near sheer between flat ledges
const ledges = (h, st, k = 1) => { const u = h / st, f = u - Math.floor(u); return h + (st * (Math.floor(u) + smooth(0.35, 1, f)) - h) * k; };

export class CanyonLand {
  constructor(course = new CanyonCourse()) {
    this.course = course;
    const E = course.extent, P = course.places, M = DESERT.MARGIN;
    this.x0 = Math.floor((E.x0 - M) / BLOCK) * BLOCK; this.x1 = Math.ceil((E.x1 + M) / BLOCK) * BLOCK;
    this.z0 = Math.floor((E.z0 - M) / BLOCK) * BLOCK; this.z1 = Math.ceil((E.z1 + M) / BLOCK) * BLOCK;
    this.nbx = (this.x1 - this.x0) / BLOCK; this.nbz = (this.z1 - this.z0) / BLOCK;
    // the stretches the grading treats its own way, and the fields leave out of the road's height
    this.slot = [P.slot + 20, P.basin - 5];                        // steep walls
    this.inBed = [P.wash + 60, P.basin];                           // the road in the riverbed
    this.sw = [P.mesa - 30, P.rim + 60];                           // the switchbacks
    this.rim = [P.rim + 20, course.length];                        // the drop on the right
    this.point = [P.viewpoint - 40, course.length];                // and on the left
    const o = {};
    const n4 = Math.floor(course.length / 4) + 1;
    this.r4 = new Float64Array(n4 * 4);
    for (let i = 0; i < n4; i++) { const s = i * 4; course.centre(s, o); this.r4.set([o.x, o.z, o.y, s], i * 4); }
    this.n4 = n4;
    this._places();
    this._channels();
    this._outlines();
    this._fields();
    this._grade();
    this._blocks();
  }

  // ------------------------------------------------------------ places
  _places() {
    const c = this.course, P = c.places, o = {};
    // the butte inside the tightening bend
    const [bs, bl] = DESERT.BUTTE;
    c.toWorld(P.flats + bs, bl, o);
    this.butte = { x: o.x, z: o.z, r: 46 };
    // the trading post's yard: a level rectangle left of the start straight
    const [s0, s1, a0, a1] = DESERT.POST;
    c.centre((s0 + s1) / 2, o);
    this.post = { x: o.x, z: o.z, fx: Math.sin(o.heading), fz: Math.cos(o.heading), lx: Math.cos(o.heading), lz: -Math.sin(o.heading), f0: s0 - (s0 + s1) / 2, f1: s1 - (s0 + s1) / 2, a0, a1, y: o.y + 0.05 };
    // the overlook's pad: past the road's end, as wide as the promontory allows
    c.centre(c.length, o);
    this.pad = { x: o.x, z: o.z, fx: Math.sin(o.heading), fz: Math.cos(o.heading), lx: Math.cos(o.heading), lz: -Math.sin(o.heading), y: o.y - 0.02 };
    // the switchbacks' top leg: the straight before the turn onto the rim
    let s = P.rim - 2;
    while (s > P.mesa && Math.abs(c.curvature(s)) > 1e-5) s -= 2;
    const l1 = s;
    while (s > P.mesa && Math.abs(c.curvature(s)) <= 1e-5) s -= 2;
    this.leg4 = [s + 2, l1];
  }
  // how far (x, z) is outside the trading post's yard (negative inside), m
  postDist(x, z) {
    const q = this.post, dx = x - q.x, dz = z - q.z, f = dx * q.fx + dz * q.fz, a = dx * q.lx + dz * q.lz;
    return Math.max(q.f0 - f, f - q.f1, q.a0 - a, a - q.a1);
  }
  // the same for the overlook's pad
  padDist(x, z) {
    const q = this.pad, dx = x - q.x, dz = z - q.z, f = dx * q.fx + dz * q.fz, a = dx * q.lx + dz * q.lz;
    return Math.max(-2 - f, f - DESERT.PAD, Math.abs(a) - 15);
  }

  // ------------------------------------------------------------ the riverbed
  // Points [x, z, bed y, half width, bank rise per metre, depth share] along the bed's middle:
  // under the road from the wash to the basin, then downstream from the confluence away east.
  _channels() {
    const c = this.course, P = c.places, o = {}, pts = [];
    const sC = P.wash + DESERT.CONF;
    for (let s = P.wash + 40; s <= P.basin + 50; s += 4) {
      const slot = smooth(P.slot + 5, P.slot + 45, s) * (1 - smooth(P.basin - 25, P.basin + 20, s));
      const gate = smooth(P.arch + 15, P.arch + 85, s);                    // the arch's narrows to the slot's mouth
      const wash = 1 - smooth(P.arch - 60, P.arch + 20, s);
      const hwW = 25 + 9 * Math.sin(s / 130 + 0.7) + 3 * Math.sin(s / 41);
      let hw = lerp(hwW, 17, 1 - wash);
      hw = lerp(hw, 13, gate);
      hw = lerp(hw, DESERT.SLOT_W + 0.6 * Math.sin(s / 37), slot);
      // the bed's middle wanders off the road in the wash (the road kept well inside it)
      const fade = smooth(P.wash + 50, P.wash + 200, s) * (1 - smooth(P.basin - 15, P.basin + 45, s));
      const off = 9 * Math.sin(s / 97 + 1.3) * wash * smooth(P.wash + 120, P.wash + 260, s);
      c.centre(s, o); const y = o.y - SINK;
      c.toWorld(s, off, o);
      pts.push([o.x, o.z, y, hw, lerp(1.7, DESERT.SLOT_K, Math.max(slot, gate * 0.6)), fade, 0]);
    }
    // downstream: from the confluence, out to the left and winding off east, deepening
    c.centre(sC, o);
    let hd = o.heading + Math.PI / 2 - 0.25, x = o.x, z = o.z, y = o.y - SINK - 0.3;
    for (let k = 1; k <= 520; k++) {
      const st = 6;
      hd += 0.004 * Math.sin(k / 23) + 0.0016 * Math.sin(k / 7.3) - (hd - (Math.PI / 2 + 0.15)) * 0.004;
      x += Math.sin(hd) * st; z += Math.cos(hd) * st; y -= st * 0.0032;
      const hw = 28 + 8 * Math.sin(k / 31) + 4 * Math.sin(k / 11);
      pts.push([x, z, y, hw, 1.5, 1, 1]);
    }
    this.channel = pts;
  }

  // ------------------------------------------------------------ the plateaus' outlines
  // Polygons [[x, z], ...] for the reef round the slot and the mesa in the north-west.
  _outlines() {
    const c = this.course, P = c.places, o = {};
    const at = (s, lat) => { c.toWorld(s, lat, o); return [o.x, o.z]; };
    // the reef: round the slot, its edges crossing the road at the slot's mouth and its head
    const R = [];
    for (const [s, l] of [[P.slot + 35, 0], [P.slot + 40, 70], [P.slot + 70, 190], [P.slot + 200, 240], [P.slot + 330, 215], [P.slot + 470, 230], [P.basin - 60, 160], [P.basin - 30, 70], [P.basin - 12, 0]]) R.push(at(s, l));
    for (const [s, l] of [[P.basin - 30, -70], [P.basin - 70, -190], [P.slot + 450, -250], [P.slot + 300, -230], [P.slot + 160, -260], [P.slot + 70, -200], [P.slot + 40, -70]]) R.push(at(s, l));
    this.reef = R;
    // the mesa: along the top leg's left, across the turn onto the rim, along the rim's right
    // (the drop), round the promontory's tip, back along its left, then out round the plateau
    const M = [];
    const [a, b] = this.leg4, Lc = c.length;
    c.centre(a, o); const fx = Math.sin(o.heading), fz = Math.cos(o.heading);
    const top = at(a - 6, 19);
    M.push([top[0] - fx * 700, top[1] - fz * 700]);
    for (let s = a - 6; s <= b; s += 10) M.push(at(s, 19));
    M.push(at(P.rim + 2, 12), at(P.rim + 22, -15));
    for (let s = P.rim + 40; s < Lc - 4; s += 20) M.push(at(s, -15.5 - 1.5 * Math.sin(s / 61)));
    M.push(at(Lc - 4, -15), at(Lc + DESERT.PAD - 6, -16), at(Lc + DESERT.PAD + 6, -6), at(Lc + DESERT.PAD + 8, 4), at(Lc + DESERT.PAD - 4, 16), at(Lc - 4, 16));
    for (let s = Lc - 24; s > P.viewpoint - 30; s -= 20) M.push(at(s, 16.5 + 1.5 * Math.sin(s / 53)));
    M.push(at(P.viewpoint - 80, 70), at(P.viewpoint - 160, 260), at(P.rim + 500, 650));
    // far out: the plateau runs on north-west past the area's edge
    const [px, pz] = M[M.length - 1];
    M.push([px - 1400, pz + 900], [this.x0 - 500, this.z1 + 500], [top[0] - fx * 700 + 400, this.z1 + 500]);
    this.mesa = M;
  }
  // signed distance (+ inside) from a polygon, exact
  static polyDist(poly, x, z) {
    let best = 1e18, inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [ax, az] = poly[j], [bx, bz] = poly[i];
      if ((az > z) !== (bz > z) && x < ax + (bx - ax) * (z - az) / (bz - az)) inside = !inside;
      const dx = bx - ax, dz = bz - az, t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
      const ex = x - ax - dx * t, ez = z - az - dz * t, d2 = ex * ex + ez * ez;
      if (d2 < best) best = d2;
    }
    return inside ? Math.sqrt(best) : -Math.sqrt(best);
  }

  // ------------------------------------------------------------ coarse fields
  _fields() {
    const nx = (this.x1 - this.x0) / CELL + 1, nz = (this.z1 - this.z0) / CELL + 1, N = nx * nz;
    this.fx = nx; this.fz = nz;
    const R = this.r4, n4 = this.n4, X0 = this.x0, Z0 = this.z0, P = this.course.places;
    const near = (arr, carry, carry2, x, z, rr, v, v2) => {
      const ci = Math.round((x - X0) / CELL), cj = Math.round((z - Z0) / CELL);
      for (let j = Math.max(0, cj - rr); j <= Math.min(nz - 1, cj + rr); j++) for (let i = Math.max(0, ci - rr); i <= Math.min(nx - 1, ci + rr); i++) {
        const dx = X0 + i * CELL - x, dz = Z0 + j * CELL - z, d = Math.sqrt(dx * dx + dz * dz), q = j * nx + i;
        if (d < arr[q]) { arr[q] = d; if (carry) carry[q] = v; if (carry2) carry2[q] = v2; }
      }
    };
    const cell = (x, z) => { const i = Math.round((x - X0) / CELL), j = Math.round((z - Z0) / CELL); return i >= 0 && j >= 0 && i < nx && j < nz ? j * nx + i : -1; };
    // the road: distance and nearest s; the generic stretches' heights (not in the riverbed, the
    // switchbacks or on the mesa); the switchbacks' own; the rim's carried out over the mesa
    const D = new Float32Array(N).fill(1e9), DS = new Float32Array(N);
    const DG = new Float32Array(N).fill(1e9), YG = new Float32Array(N), WG = new Float32Array(N);
    const DW = new Float32Array(N).fill(1e9), YW = new Float32Array(N), WW = new Float32Array(N);
    const DR = new Float32Array(N).fill(1e9), TY = new Float32Array(N);
    const [b0, b1] = this.inBed, [w0, w1] = this.sw;
    for (let k = 0; k < n4; k++) {
      const x = R[k * 4], z = R[k * 4 + 1], y = R[k * 4 + 2], s = R[k * 4 + 3];
      near(D, DS, null, x, z, 10, s, 0);
      const q = cell(x, z);
      if (s >= w0 && s <= w1) { near(DW, null, null, x, z, 8, 0, 0); if (q >= 0) { YW[q] += y; WW[q] += 1; } }
      if (s >= P.rim - 10) near(DR, TY, null, x, z, 10, y, 0);
      if ((s < b0 || s > b1) && s < w0) { near(DG, null, null, x, z, 14, 0, 0); if (q >= 0) { YG[q] += y; WG[q] += 1; } }
    }
    chamfer(D, DS, null, nx, nz); chamfer(DG, null, null, nx, nz); chamfer(DW, null, null, nx, nz); chamfer(DR, TY, null, nx, nz);
    const YGf = YG.slice(), WGf = WG.slice();
    blur(YG, nx, nz, 4, 3); blur(WG, nx, nz, 4, 3);
    blur(YGf, nx, nz, 20, 3); blur(WGf, nx, nz, 20, 3);
    blur(YW, nx, nz, 4, 3); blur(WW, nx, nz, 4, 3);
    // the riverbed: distance to its middle and the bed's shape where nearest
    const C = this.channel, DC = new Float32Array(N).fill(1e9), CI = new Int32Array(N).fill(-1);
    for (let k = 0; k < C.length; k++) near(DC, CI, null, C[k][0], C[k][1], 9, k, 0);
    chamfer(DC, null, CI, nx, nz);
    const CY = new Float32Array(N), CW = new Float32Array(N), CK = new Float32Array(N), CF = new Float32Array(N);
    // the plateaus' signed distances (exact near their outlines, chamfered beyond)
    const RS = polyField(this.reef, X0, Z0, nx, nz), MS = polyField(this.mesa, X0, Z0, nx, nz), FC = new Float32Array(N);
    let ym = 0;
    for (let k = 0; k < n4; k++) ym += R[k * 4 + 2];
    ym /= n4;
    const ex0 = this.x0, ex1 = this.x1, ez0 = this.z0, ez1 = this.z1;
    const NC = new Float32Array(N), SW = new Float32Array(N), WS = new Float32Array(N);
    for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
      const q = j * nx + i, x = X0 + i * CELL, z = Z0 + j * CELL;
      const ch = C[Math.max(0, CI[q])];
      CY[q] = ch[2]; CW[q] = ch[3]; CK[q] = ch[4]; CF[q] = ch[5];
      // the outlines wander: bays and buttresses, kept where they run beside the road
      const wv = smooth(30, 140, D[q]);
      if (wv > 0) {
        const n = wv * (26 * (fbm(x / 170, z / 170, 2, 61) - 0.5) + 9 * (fbm(x / 47, z / 47, 2, 62) - 0.5));
        RS[q] += n; MS[q] += n;
      }
      // the desert floor: rolling, badlands far off, tiers of cliffs round the area's rim
      const d = D[q];
      let f = 3.4 * (fbm(x / 430, z / 430, 3, 11) - 0.5) + 2 * (fbm(x / 160, z / 160, 2, 12) - 0.5);
      const t = fbm(x / 1250, z / 1250, 3, 7) + 0.07 * (fbm(x / 190, z / 190, 2, 8) - 0.5);
      const g = smooth(550, 1000, d);
      f += g * (30 * smooth(0.6, 0.625, t) + 24 * smooth(0.685, 0.705, t) + 4 * (ridged(x / 700, z / 700, 3, 9) - 0.3));
      const de = Math.min(x - ex0, ex1 - x, z - ez0, ez1 - z);
      const hm = 150 * (1 - smooth(0, 1300, de)) * (0.7 + 0.5 * fbm(x / 600, z / 600, 2, 13));
      f += ledges(hm, 30, 0.85);
      FC[q] = f;
      // near the road the floor follows the road's height (the generic stretches only)
      const far = WGf[q] > 1e-9 ? ym + (YGf[q] / WGf[q] - ym) * (1 - smooth(400, 900, DG[q])) : ym;
      const nr = WG[q] > 1e-6 ? YG[q] / WG[q] : far;
      const S = far + (nr - far) * smooth(0.0015, 0.02, WG[q]);
      const w = 1 - smooth(40, 260, DG[q]);
      NC[q] = f + (S - f) * w;
      // the switchbacks: the smoothed road itself, fading out from 30 to 150 m off the legs (a
      // broad spur of talus the road climbs against the mesa's face)
      SW[q] = WW[q] > 1e-6 ? YW[q] / WW[q] : 0;
      WS[q] = WW[q] > 1e-6 ? (1 - smooth(30, 150, DW[q])) * smooth(0.0004, 0.01, WW[q]) : 0;
    }
    this._D = D; this._DS = DS; this._NC = NC; this._SW = SW; this._WS = WS; this._DR = DR; this._TY = TY;
    this._DC = DC; this._CY = CY; this._CW = CW; this._CK = CK; this._CF = CF; this._RS = RS; this._MS = MS; this._FC = FC;
  }
  // signed distances from the plateaus' outlines (m, + inside), coarse
  reefDist(x, z) { return this._coarse(this._RS, x, z); }
  mesaDist(x, z) { return this._coarse(this._MS, x, z); }
  // the riverbed at (x, z): { d: from its middle, hw: its floor's half width, y: the bed, f: depth share }
  bedAt(x, z, out = {}) {
    out.d = this._coarse(this._DC, x, z); out.hw = this._coarse(this._CW, x, z); out.y = this._coarse(this._CY, x, z); out.f = this._coarse(this._CF, x, z);
    return out;
  }

  // The natural ground at (x, z): before the grading to the road.
  natural(x, z) {
    const d = this._coarse(this._D, x, z);
    let h = this._coarse(this._NC, x, z);
    // the reef (about 28 m up, its cliffs stepped) and the mesa (following the rim road's height)
    const rs = this._coarse(this._RS, x, z);
    if (rs > -60) {
      const top = DESERT.REEF + 3 * (fbm(x / 140, z / 140, 2, 21) - 0.5) + 2.5 * smooth(0, 160, rs);
      const u = Math.max(0, -rs), dr = u < 8.5 ? ledges(3.3 * u, 7, 0.8) : 28 + 0.7 * (u - 8.5);
      h = Math.max(h, top - dr);
    }
    const ms = this._coarse(this._MS, x, z);
    if (ms > -140) {
      const dr0 = this._coarse(this._DR, x, z), ty = this._coarse(this._TY, x, z);
      const top = ty - SINK - 0.4 + (14 * smooth(40, 1600, dr0) + 4 * smooth(30, 300, dr0)) * (0.6 + 0.8 * fbm(x / 500, z / 500, 2, 22)) + 1.5 * (fbm(x / 90, z / 90, 2, 23) - 0.5) * smooth(15, 60, dr0);
      const u = Math.max(0, -ms), rag = 1 + 0.25 * (fbm(x / 31, z / 31, 2, 24) - 0.5);
      const dr = u < 24 ? ledges(3.9 * rag * u, 16, 0.75) : 3.9 * 24 + 0.75 * (u - 24);
      h = Math.max(h, top - dr);
    }
    // the switchbacks: the road's own height between the legs
    const ws = this._coarse(this._WS, x, z);
    if (ws > 0) h += (this._coarse(this._SW, x, z) - h) * ws;
    // the riverbed: the bed a little under the road, banks in steps either side
    const dc = this._coarse(this._DC, x, z);
    if (dc < 200) {
      const f = this._coarse(this._CF, x, z);
      if (f > 0.001) {
        const hw = this._coarse(this._CW, x, z), K = this._coarse(this._CK, x, z), by = this._coarse(this._CY, x, z);
        const u = dc - hw - 1.2 * (fbm(x / 23, z / 23, 2, 31) - 0.5) * smooth(0, 6, dc - hw + 3);
        const bank = u <= 0 ? 0 : ledges(K * u, 4.5, 0.55);
        const bed = by - 0.25 * smooth(0.6, 0.95, fbm(x / 9, z / 9, 2, 32)) * (1 - smooth(-6, 0, u));
        const cv = bed + bank;
        if (cv < h) h += (cv - h) * f;
      }
    }
    // the mound the butte stands on
    const B = this.butte, br = Math.hypot(x - B.x, z - B.z);
    if (br < 120) h = Math.max(h, this._coarse(this._FC, B.x, B.z) + 9 * Math.pow(1 - smooth(10, 120, br), 1.4) + 1.5 * (fbm(x / 17, z / 17, 2, 41) - 0.5));
    // detail: hummocks and gullies, less near the road
    const k = smooth(10, 50, d);
    if (k > 0) h += k * (1.6 * (fbm(x / 41, z / 41, 3, 3) - 0.5) + 0.8 * (fbm(x / 11, z / 11, 2, 8) - 0.5));
    // the trading post's yard and the overlook's pad: level, blending back over 12 m
    const pd = this.postDist(x, z);
    if (pd < 12) h += (this.post.y - 0.1 - h) * (1 - smooth(0, 12, pd));
    const qd = this.padDist(x, z);
    if (qd < 6) h += (this.pad.y - 0.3 - h) * (1 - smooth(0, 6, qd));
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
    const [q0, q1] = this.slot, [r0, r1] = this.rim, [p0, p1] = this.point, o = {}, rr = Math.ceil(CON_R / LAT);
    const nS = Math.floor(c.length) + 1;
    for (let k = 0; k < nS; k++) {
      const s = Math.min(c.length, k);
      c.centre(s, o);
      const x = o.x, z = o.z, y = o.y, Lx = Math.cos(o.heading), Lz = -Math.sin(o.heading), sb = Math.sin(o.bank);
      const inSlot = s > q0 && s < q1;
      const cutK = inSlot ? DESERT.SLOT_K : CUT_K, cutW = inSlot ? DESERT.SLOT_W : CUT_W;
      const dropR = s > r0 && s <= r1, dropL = s > p0 && s <= p1;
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
          if (d < dmin[q]) { dmin[q] = d; ns[q] = s; bn[q] = base; }
          const hv = base + cutK * (d - cutW);
          if (hv < hi[q]) { hi[q] = hv; dhi[q] = d; }
          // the drop: no fill past the edge (the ground held level to it, then free to fall)
          const drop = (dropR && latR < -9) || (dropL && latR > 9);
          const lv = drop ? base - 8 * Math.max(0, d - 12.5) : base - FILL_K * (d - FILL_W);
          if (lv > lo[q]) { lo[q] = lv; dlo[q] = d; }
        }
      }
    }
    this._g = { x0, z0, nx, nz, hi, lo, dhi, dlo, dmin, hole, ns, bn };
  }

  // ------------------------------------------------------------ blocks
  // Level per 48 m block: 0 (4 m cells) near the road, 1 (12 m) further and along the plateaus'
  // edges and the riverbed in view of the road, 2 (48 m) far.
  _blocks() {
    const nbx = this.nbx, nbz = this.nbz, lv = new Int8Array(nbx * nbz), hb = BLOCK * 0.71;
    for (let j = 0; j < nbz; j++) for (let i = 0; i < nbx; i++) {
      const cx = this.x0 + (i + 0.5) * BLOCK, cz = this.z0 + (j + 0.5) * BLOCK;
      const d = this.roadDist(cx, cz) - hb;
      const edge = (Math.abs(this.mesaDist(cx, cz) + 20) < 60 + hb || Math.abs(this.reefDist(cx, cz)) < 30 + hb) && d < 1400;
      const bed = this._coarse(this._DC, cx, cz) < 80 + hb && d < 900;
      const bt = Math.hypot(cx - this.butte.x, cz - this.butte.z) < 140;
      lv[j * nbx + i] = d < 46 ? 0 : d < 380 || edge || bed || bt ? 1 : 2;
    }
    this.level = lv;
  }
}
// The lattice's readers, as the pass's land has them (they use only the fields above).
for (const k of ['_coarse', 'roadDist', 'lattice', 'nearRoad', 'nearS', 'height', 'surface', 'blockLevel']) CanyonLand.prototype[k] = PassLand.prototype[k];

// Chamfer distance transform of a field d (with values v and w carried from the nearest cell):
// cells past the rasterized reach take their nearest's.
function chamfer(D, V, Wv, nx, nz) {
  const dg = CELL * Math.SQRT2;
  const take = (q, p, step) => { if (D[p] + step < D[q]) { D[q] = D[p] + step; if (V) V[q] = V[p]; if (Wv) Wv[q] = Wv[p]; } };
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

// Signed distance (+ inside) from a polygon on the coarse grid: exact within 7 cells of its
// outline (sampled every 6 m), chamfered beyond; the sign by even-odd scanlines.
function polyField(poly, X0, Z0, nx, nz) {
  const N = nx * nz, D = new Float32Array(N).fill(1e9), rr = 7;
  for (let e = 0, f = poly.length - 1; e < poly.length; f = e++) {
    const [ax, az] = poly[f], [bx, bz] = poly[e], l = Math.hypot(bx - ax, bz - az), n = Math.max(1, Math.ceil(l / 6));
    for (let k = 0; k <= n; k++) {
      const x = ax + (bx - ax) * k / n, z = az + (bz - az) * k / n;
      const ci = Math.round((x - X0) / CELL), cj = Math.round((z - Z0) / CELL);
      if (ci < -rr || cj < -rr || ci > nx + rr || cj > nz + rr) continue;
      for (let j = Math.max(0, cj - rr); j <= Math.min(nz - 1, cj + rr); j++) for (let i = Math.max(0, ci - rr); i <= Math.min(nx - 1, ci + rr); i++) {
        const dx = X0 + i * CELL - x, dz = Z0 + j * CELL - z, d2 = dx * dx + dz * dz, q = j * nx + i;
        if (d2 < D[q]) D[q] = d2;
      }
    }
  }
  for (let q = 0; q < N; q++) if (D[q] < 1e9) D[q] = Math.sqrt(D[q]);
  chamfer(D, null, null, nx, nz);
  const xs = [];
  for (let j = 0; j < nz; j++) {
    const z = Z0 + j * CELL;
    xs.length = 0;
    for (let e = 0, f = poly.length - 1; e < poly.length; f = e++) {
      const [ax, az] = poly[f], [bx, bz] = poly[e];
      if ((az > z) !== (bz > z)) xs.push(ax + (bx - ax) * (z - az) / (bz - az));
    }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const i0 = Math.max(0, Math.ceil((xs[k] - X0) / CELL)), i1 = Math.min(nx - 1, Math.floor((xs[k + 1] - X0) / CELL));
      for (let i = i0; i <= i1; i++) D[j * nx + i] = -D[j * nx + i];
    }
  }
  for (let q = 0; q < N; q++) D[q] = -D[q];
  return D;
}

export { LEVEL_STEP };
