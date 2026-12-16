// The time-trial courses' shared track space, with no three.js, so the tests and the physics can
// use it as they are. Each venue writes its course as data (passcourse.js and its siblings) and
// builds its scene round it.
//
// Track space as on the highway and the oval (oval.js): `s` metres along the centreline, `lat`
// metres across it, +lat the driver's LEFT. In track space a course is a straight road; how it
// bends (curvature), tilts across (banking) and climbs (grade) reaches the physics through
// curvature(s), banking(s) and grade(s), and the renderer through toWorld(s, lat).
//
// A course is one road from s = 0 to s = length. A route drives a stretch of it in either
// direction: driven backwards (dir -1) the same road is mirrored into its own track space,
// s' = length - s, lat' = -lat, so the physics only ever drives toward +s.
//
// A closed course (spec.loop, the street circuit) ends where it began: its s wraps, so a run of
// laps is one straight stretch of track space (lap k from start + k * length) and every query
// past either end reads the road again from the other. Its plan must close (position, heading
// and height; streetcourse.js and its test check it).
//
// World axes as the oval's: Y up, heading 0 faces +Z, positive heading turns toward +X (a left
// turn, +curvature). s = 0 is at the origin facing +Z.

const STEP = 0.5;                         // table resolution (metres)
const DEG = Math.PI / 180;

// Curvature pieces: [length m, curvature at start, at end] (1/m, + left), linear along each.
// turn(angle deg, radius m, ramp m): a ramp in, a constant arc, a ramp out, turning `angle`
// (+ left) in all.
export function turn(angleDeg, radius, ramp) {
  const k = Math.sign(angleDeg) / radius, a = Math.abs(angleDeg) * DEG;
  const arc = a * radius - ramp;          // the two half-ramps make up the rest of the angle
  if (arc < 0) throw new Error(`turn ${angleDeg} at ${radius} m: ramp ${ramp} too long`);
  return [[ramp, 0, k], [arc, k, k], [ramp, k, 0]];
}
export const straight = (len) => [[len, 0, 0]];

// spec: {
//   plan: [[place name, pieces], ...]   the road in order; a place's s is where its pieces begin
//   grade: [[place, offset m, rise per metre], ...]   linear between, so each change is a vertical curve
//   bankMax, bankK: corners lean in by bankMax * tanh(curvature * bankK) (radians)
//   offCamber: [[place a, offset a, place b, offset b, share], ...]   stretches that lean out instead
//   startElev: height of s = 0 (m)
//   loop: true for a closed course (s wraps at length)
// }
export class Course {
  constructor(spec) {
    this.spec = spec;
    const pieces = [], places = {};
    let s = 0;
    for (const [name, list] of spec.plan) {
      places[name] = s;
      for (const [len, k0, k1] of list) { if (len > 1e-6) pieces.push([s, len, k0, k1]); s += len; }
    }
    this.length = s;
    this.places = places;
    const n = pieces.length;
    this._p0 = new Float64Array(n); this._pl = new Float64Array(n); this._k0 = new Float64Array(n); this._k1 = new Float64Array(n); this._h0 = new Float64Array(n);
    let h = 0;
    for (let i = 0; i < n; i++) {
      const [a, len, k0, k1] = pieces[i];
      this._p0[i] = a; this._pl[i] = len; this._k0[i] = k0; this._k1[i] = k1; this._h0[i] = h;
      h += (k0 + k1) / 2 * len;
    }
    const grade = spec.grade && spec.grade.length ? spec.grade : [[spec.plan[0][0], 0, 0]];
    this._gs = grade.map(([p, o]) => places[p] + o);
    this._gv = grade.map((g) => g[2]);
    this._bankMax = spec.bankMax ?? 0.085;
    this._bankK = spec.bankK ?? 22;
    this._off = (spec.offCamber || []).map(([pa, oa, pb, ob, f]) => [places[pa] + oa, places[pb] + ob, f]);
    this._startElev = spec.startElev || 0;
    this.loop = !!spec.loop;
    this._table();
  }

  _piece(s) {
    const p = this._p0;
    let lo = 0, hi = p.length - 1;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (p[m] <= s) lo = m; else hi = m - 1; }
    return lo;
  }
  _clamp(s) { return s < 0 ? 0 : s > this.length ? this.length : s; }
  // a closed course's s, folded into [0, length)
  wrap(s) { const L = this.length; return s >= 0 && s < L ? s : s - Math.floor(s / L) * L; }

  // 1 / radius, + left. Past either end the road runs on straight (a closed course: wraps).
  curvature(s) {
    if (this.loop) s = this.wrap(s);
    if (s <= 0 || s >= this.length) return 0;
    const i = this._piece(s), t = (s - this._p0[i]) / this._pl[i];
    return this._k0[i] + (this._k1[i] - this._k0[i]) * t;
  }
  _heading(s) {
    const u = this._clamp(s), i = this._piece(u), t = u - this._p0[i], len = this._pl[i];
    return this._h0[i] + this._k0[i] * t + (this._k1[i] - this._k0[i]) * t * t / (2 * len);
  }
  // Rise per metre along +s.
  grade(s) {
    if (this.loop) s = this.wrap(s);
    const S = this._gs, V = this._gv;
    if (s <= S[0]) return V[0];
    if (s >= S[S.length - 1]) return V[V.length - 1];
    let i = 0;
    while (S[i + 1] < s) i++;
    return V[i] + (V[i + 1] - V[i]) * (s - S[i]) / (S[i + 1] - S[i]);
  }
  // Radians, + with the +lat side lower.
  banking(s) {
    if (this.loop) s = this.wrap(s);
    let b = this._bankMax * Math.tanh(this.curvature(s) * this._bankK);
    for (const [a, c, f] of this._off) {
      if (s > a - 40 && s < c + 40) {
        const w = Math.min(1, (s - (a - 40)) / 40, ((c + 40) - s) / 40);
        b *= 1 - (1 + f) * w;
      }
    }
    return b;
  }

  // The centreline, integrated into tables (heading exact, position by Simpson's rule).
  _table() {
    const N = Math.ceil(this.length / STEP), dt = this.length / N;
    this._n = N; this._inv = 1 / dt; this.step = dt;
    const X = this._x = new Float64Array(N + 1), Z = this._z = new Float64Array(N + 1);
    const Y = this._y = new Float64Array(N + 1), H = this._h = new Float64Array(N + 1), B = this._b = new Float64Array(N + 1);
    Y[0] = this._startElev;
    for (let i = 0; i < N; i++) {
      const a = i * dt, ha = this._heading(a), hm = this._heading(a + dt / 2), hb = this._heading(a + dt);
      X[i + 1] = X[i] + dt / 6 * (Math.sin(ha) + 4 * Math.sin(hm) + Math.sin(hb));
      Z[i + 1] = Z[i] + dt / 6 * (Math.cos(ha) + 4 * Math.cos(hm) + Math.cos(hb));
      Y[i + 1] = Y[i] + dt / 6 * (this.grade(a) + 4 * this.grade(a + dt / 2) + this.grade(a + dt));
      H[i] = ha; B[i] = this.banking(a);
    }
    H[N] = this._heading(this.length); B[N] = this.banking(this.length);
    this._turn = H[N] - H[0];             // the net turn of the whole course (a closed one: 2 pi)
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (let i = 0; i <= N; i++) {
      x0 = Math.min(x0, X[i]); x1 = Math.max(x1, X[i]); z0 = Math.min(z0, Z[i]); z1 = Math.max(z1, Z[i]);
      y0 = Math.min(y0, Y[i]); y1 = Math.max(y1, Y[i]);
    }
    this.extent = { x0, x1, z0, z1, y0, y1 };
  }

  // The centreline point at s (clamped to the course; past the ends it carries on straight).
  // out: { x, y, z, heading, bank, grade }.
  centre(s, out) {
    // a closed course: the heading keeps turning lap after lap (+ one full turn a lap), so a
    // car's yaw (heading + its angle to the road) never jumps at the line
    let spin = 0;
    if (this.loop) { const k = Math.floor(s / this.length); spin = k * this._turn; s -= k * this.length; }
    const L = this.length;
    const u = this._clamp(s), over = s - u;
    let f = u * this._inv, i = f | 0;
    if (i >= this._n) i = this._n - 1;
    f -= i;
    const h = this._h[i] + (this._h[i + 1] - this._h[i]) * f;
    out.x = this._x[i] + (this._x[i + 1] - this._x[i]) * f + Math.sin(h) * over;
    out.z = this._z[i] + (this._z[i + 1] - this._z[i]) * f + Math.cos(h) * over;
    const g = this.grade(s);
    out.y = this._y[i] + (this._y[i + 1] - this._y[i]) * f + g * over;
    out.heading = h + spin;
    out.bank = s <= 0 || s >= L ? 0 : this._b[i] + (this._b[i + 1] - this._b[i]) * f;
    out.grade = g;
    return out;
  }

  // World position, yaw, bank and grade of a course point (the course's own direction).
  toWorld(s, lat, out) {
    this.centre(s, out);
    const b = out.bank, d = lat * Math.cos(b);
    out.x += Math.cos(out.heading) * d;
    out.z -= Math.sin(out.heading) * d;
    out.y -= lat * Math.sin(b);
    return out;
  }
}

// One direction over a course: the track space a route is driven in. dir +1 is the course's
// own; dir -1 runs it from the far end back, mirrored.
export class Track {
  constructor(course, dir = 1) {
    this.course = course;
    this.dir = dir;
    this.length = course.length;
    this._o = { x: 0, y: 0, z: 0, heading: 0, bank: 0, grade: 0 };
  }
  _s(s) { return this.dir > 0 ? s : this.length - s; }
  curvature(s) { return this.dir * this.course.curvature(this._s(s)); }
  banking(s) { return this.dir * this.course.banking(this._s(s)); }
  grade(s) { return this.dir * this.course.grade(this._s(s)); }
  // out: { x, y, z, heading, bank, grade } with heading and bank as the car on this track sees them.
  toWorld(s, lat, out) {
    this.course.toWorld(this._s(s), this.dir * lat, out);
    if (this.dir < 0) { out.heading += Math.PI; out.bank = -out.bank; out.grade = -out.grade; }
    return out;
  }
}

// A route's positions in the track space it is driven in (Track with its dir). A route:
// { id, name, dir, from: [place, offset], to: [place, offset], cps: [[place, offset], ...] },
// all in the course's own s, checkpoints in driving order.
// On a closed course a route runs laps instead: { id, name, dir, laps, from, cps } with no `to`
// and cps one lap's sector points; the layout is unrolled (lap k from start + k * length), its
// checkpoints each lap's sectors and the lap line between laps, the finish the line after the
// last lap. Then the layout also has laps, lapLength and marks (per checkpoint { lap, sector }:
// sector 0 is a lap line, k > 0 the lap's k-th sector point).
export function routeLayout(course, route) {
  const S = ([p, o]) => course.places[p] + o;
  const t = (s) => (route.dir > 0 ? s : course.length - s);
  const start = t(S(route.from));
  if (!(course.loop && route.laps > 0)) {
    const finish = t(S(route.to));
    return { start, finish, distance: finish - start, checkpoints: route.cps.map((c) => t(S(c))) };
  }
  const C = course.length, n = route.laps;
  const into = route.cps.map((c) => course.wrap(t(S(c)) - start)).sort((a, b) => a - b);
  const checkpoints = [], marks = [];
  for (let k = 0; k < n; k++) {
    into.forEach((d, j) => { checkpoints.push(start + k * C + d); marks.push({ lap: k + 1, sector: j + 1 }); });
    if (k < n - 1) { checkpoints.push(start + (k + 1) * C); marks.push({ lap: k + 1, sector: 0 }); }
  }
  const finish = start + n * C;
  return { start, finish, distance: finish - start, checkpoints, laps: n, lapLength: C, marks };
}
