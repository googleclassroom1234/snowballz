// The time-attack dressing of a time-trial venue (pass.js, coast.js; trackkit.js TrackWorld): what
// follows the route being driven.
// A lit start gantry, a finish gantry with the big screen on it, a second screen gantry a little
// after the start, checkpoint arches (a board hung from the vault where a checkpoint falls in the
// tunnel: the world's tunnelSpan, [s0, s1] in course s, or none), painted chevrons on the road before the tight corners and chevron boards round their
// outsides, and the start and finish lines.
//
// The gantries and arches are built once, each a group in its own space (x across, + the
// driver's left; y up; z along the way the route is driven), and only moved by setRoute. The
// chevrons and lines are one small mesh rebuilt per route (they depend on its direction).
// setBoard draws the screens' text on one canvas both screens show.
// On a closed circuit (the world's course.loop: the street circuit) the start and the finish are
// one line: the finish gantry with its screen stands on it, the start gantry is not used, and
// the arches stand at each lap's sector points (the same places every lap).
import * as THREE from 'three';
import { Geo, quad, box, sprite, toGeometry, lin } from './passgeo.js';
import { R, atlasUV } from './passmats.js';

const C_TRUSS = [...lin(0xb8bcc2), 0], C_DARK = [...lin(0x1e2125), 0], C_FRAME = [...lin(0x2b2e33), 0];
const LIGHT = [1, 0.92, 0.78, 1];
const SCREEN_W = 1024, SCREEN_H = 576;
const _o = { x: 0, y: 0, z: 0, heading: 0, bank: 0, grade: 0 };
const _q = { x: 0, y: 0, z: 0, heading: 0, bank: 0, grade: 0 };

// a truss of four chords from a to b (local; a vertical or a horizontal run along x), w wide
function truss(G, ax, ay, bx, by, w, col) {
  const vertical = ax === bx, len = vertical ? by - ay : bx - ax, h = w / 2, t = 0.11;
  for (const [u, v] of [[-h, -h], [h, -h], [h, h], [-h, h]]) {
    if (vertical) box(G, ax + u, ay, v, t, len, t, 0, col);
    else box(G, (ax + bx) / 2, ay + h + u, v, len, t, t, 0, col);
  }
  // rungs and diagonals every 1.1 m on the two faces seen from the road
  const n = Math.max(1, Math.round(len / 1.1));
  for (let k = 0; k <= n; k++) {
    const f = k / n;
    for (const v of [-h, h]) {
      if (vertical) box(G, ax, ay + f * len - t / 2, v, w, t * 0.7, t * 0.7, 0, col);
      else box(G, ax + f * len, ay + h - h, v, t * 0.7, w, t * 0.7, 0, col);
    }
    if (k < n) for (const v of [-h, h]) {
      // a diagonal: a thin box from one rung to the next, tilted (written as a quad strip)
      const y0 = ay + f * len, y1 = ay + (k + 1) / n * len, x0 = ax + f * len, x1 = ax + (k + 1) / n * len;
      if (vertical) diag(G, [ax - h, y0, v], [ax + h, y1, v], col);
      else diag(G, [x0, ay, v], [x1, ay + w, v], col);
    }
  }
}
function diag(G, a, b, col) {
  const t = 0.04;
  for (const [nx, nz] of [[0, 1], [0, -1]]) {
    quad(G, [a[0], a[1] - t, a[2] + nz * t], [b[0], b[1] - t, b[2] + nz * t], [b[0], b[1] + t, b[2] + nz * t], [a[0], a[1] + t, a[2] + nz * t], [nx, 0, nz], col);
  }
}
// a board both faces: front (facing -z, read by a driver coming along +z) and back
function board(G, x0, x1, y0, y1, z, uv, col = [1, 1, 1, 0]) {
  quad(G, [x1, y0, z - 0.02], [x0, y0, z - 0.02], [x0, y1, z - 0.02], [x1, y1, z - 0.02], [0, 0, -1], col, uv);
  quad(G, [x0, y0, z + 0.02], [x1, y0, z + 0.02], [x1, y1, z + 0.02], [x0, y1, z + 0.02], [0, 0, 1], col, uv);
}

export class PassDress {
  constructor(world) {
    this.world = world;
    this.lamps = [];
    this._groups = [];
    this._mats = [];
    this._screenTex = this._makeScreen();
    this._screenMat = new THREE.MeshBasicMaterial({ map: this._screenTex, toneMapped: false, color: 0xd8d8d8 });
    this._mats.push(this._screenMat);
    this.start = this._gantry('start');
    this.finish = this._gantry('finish');
    this.screen = this._gantry('screen');
    this.arches = [];
    for (let i = 0; i < 6; i++) this.arches.push({ legs: this._gantry('check'), hung: this._gantry('hung') });
    this._route = null;
    this._lines = null;
    this._board = { title: world.boardTitle || 'PASS ATTACK', time: '--:--.---', car: '', note: 'TIME TRIAL' };
    this._draw();
    for (const g of this._groups) g.visible = false;
  }

  // ------------------------------------------------------------ pieces
  _mesh(group, G, mat, order = 0) {
    const geo = toGeometry(G);
    if (!geo) return;
    if (mat === this.world._mat.glow) geo.boundingSphere.radius += 10;
    const m = new THREE.Mesh(geo, mat);
    m.castShadow = mat === this.world._mat.metal || mat === this.world._mat.sign;
    m.receiveShadow = true;
    m.renderOrder = order;
    group.add(m);
    return m;
  }
  // kind: start, finish (beam, board, lights; the finish carries the screen), screen (the
  // screen alone over the road), check (an arch), hung (a board under the tunnel's vault)
  _gantry(kind) {
    const W = this.world, grp = new THREE.Group();
    grp.matrixAutoUpdate = false;
    const T = new Geo(), S = new Geo(), L = new Geo(), Gl = new Geo(), Sc = new Geo();
    const tall = kind !== 'check', span = kind === 'check' ? 8.2 : 8.9;
    const yb = kind === 'check' ? 5.6 : 6.4;           // the beam's foot over the road
    if (kind === 'hung') {
      board(S, -4, 4, 4.5, 5.5, 0, atlasUV(R.check));
      box(T, 0, 5.5, 0, 8.2, 0.14, 0.2, 0, C_DARK);
      for (const x of [-3.2, 3.2]) box(T, x, 5.5, 0, 0.06, 2.0, 0.06, 0, C_DARK);
      for (let x = -3.5; x <= 3.6; x += 1.4) { box(L, x, 4.36, -0.08, 0.5, 0.1, 0.22, 0, LIGHT); sprite(Gl, x, 4.32, -0.2, 0.9, 1, 0.85, 0.6, 0.003); }
    } else {
      for (const x of [-span, span]) truss(T, x, -10, x, yb + 1.3, 1.0, C_TRUSS);
      truss(T, -span - 0.5, yb, span + 0.5, yb, 1.3, C_TRUSS);
      if (kind !== 'screen') {
        const uv = atlasUV(kind === 'start' ? R.start : kind === 'finish' ? R.finish : R.check);
        board(S, -7.4, 7.4, yb - 0.05, yb + 1.35, -0.72, uv);
        board(S, -7.4, 7.4, yb - 0.05, yb + 1.35, 0.72, uv);
      } else {
        // a sponsor's banner along the beam
        board(S, -7.4, 7.4, yb + 0.1, yb + 1.2, -0.72, atlasUV(R.banner(0)));
        board(S, -7.4, 7.4, yb + 0.1, yb + 1.2, 0.72, atlasUV(R.banner(0)));
      }
      // lights under the beam, facing the road
      for (let x = -7.2; x <= 7.3; x += 1.6) {
        box(L, x, yb - 0.2, -0.3, 0.55, 0.14, 0.3, 0, LIGHT);
        sprite(Gl, x, yb - 0.25, -0.45, 1.3, 1, 0.88, 0.68, 0.004);
      }
      // feet: concrete blocks the trusses stand on (they run on down out of sight)
      for (const x of [-span, span]) box(T, x, -10, 0, 1.6, 10, 1.6, 0, [0.55, 0.54, 0.5, 0]);
      if (kind === 'finish' || kind === 'screen') {
        // the screen: 11 x 6.2 m over the beam, its frame and back box
        const y0 = yb + 1.9, y1 = y0 + 6.2;
        quad(Sc, [5.5, y0, -0.62], [-5.5, y0, -0.62], [-5.5, y1, -0.62], [5.5, y1, -0.62], [0, 0, -1], [1, 1, 1, 1], [0, 0, 1, 1]);
        box(T, 0, y0 - 0.25, -0.1, 11.6, 6.7, 1.0, 0, C_FRAME, true);
        for (const x of [-3.5, 3.5]) box(T, x, yb + 1.3, 0, 0.3, 0.7, 0.3, 0, C_FRAME);
      }
    }
    if (kind === 'check') {
      // the arch's own bunting: chequer strips down the legs
      for (const x of [-span, span]) for (const z of [-0.53, 0.53]) quad(S, [x - 0.45, 0, z], [x + 0.45, 0, z], [x + 0.45, yb, z], [x - 0.45, yb, z], [0, 0, Math.sign(z)], [1, 1, 1, 0], atlasUV(R.stripe));
    }
    void tall;
    this._mesh(grp, T, W._mat.metal);
    this._mesh(grp, S, W._mat.sign);
    this._mesh(grp, L, W._litMat());
    const gm = this._mesh(grp, Gl, W._mat.glow, 5);
    if (gm) (W._glowMeshes || (W._glowMeshes = [])).push(gm);
    this._mesh(grp, Sc, this._screenMat);
    grp.userData.kind = kind;
    W.group.add(grp);
    this._groups.push(grp);
    return grp;
  }

  // put a group at track position s (the route's track space), facing the way it is driven
  _place(grp, s, lamp) {
    const W = this.world;
    W.track.toWorld(s, 0, _o);
    grp.position.set(_o.x, _o.y, _o.z);
    grp.rotation.set(0, _o.heading, 0);
    grp.updateMatrix();
    grp.updateMatrixWorld(true);
    grp.visible = true;
    if (lamp) this.lamps.push({ x: _o.x, y: _o.y + 6, z: _o.z, r: lamp, w: 1 });
  }

  setRoute(route, layout) {
    const W = this.world, T = W.tunnelSpan, L = W.length;
    this._route = route; this.lamps = [];
    for (const g of this._groups) g.visible = false;
    const loop = !!(W.course.loop && layout.laps);
    if (!loop) this._place(this.start, layout.start, 13);
    this._place(this.finish, loop ? layout.start : layout.finish, 13);
    this._place(this.screen, Math.min(layout.finish - 20, layout.start + 48), 0);
    const cs = (s) => { const c = route.dir > 0 ? s : L - s; return loop ? W.course.wrap(c) : c; };
    const arches = loop ? layout.checkpoints.filter((_, i) => layout.marks[i].lap === 1 && layout.marks[i].sector > 0) : layout.checkpoints;
    arches.forEach((s, i) => {
      const a = this.arches[i];
      if (!a) return;
      const c = cs(s), inT = !!T && c > T[0] - 6 && c < T[1] + 6;
      if (inT) {
        // into the tunnel by a few metres, clear of the portal's headwall
        const into = route.dir > 0 ? (c < (T[0] + T[1]) / 2 ? 6 : -6) : (c < (T[0] + T[1]) / 2 ? -6 : 6);
        this._place(a.hung, s + into, 0);
      } else this._place(a.legs, s, 10);
    });
    this._buildLines(route, layout);
    this.setBoard(this._board);
  }

  // the route's painted marks: start and finish lines, chevrons on the road before the tight
  // corners and boards round their outsides
  _buildLines(route, layout) {
    const W = this.world, T = W.track, L = W.length, dir = route.dir, loop = !!(W.course.loop && layout.laps);
    const cw = (s) => (loop ? W.course.wrap(s) : s);
    if (this._lines) { this._lines.geometry.dispose(); this._lines.parent.remove(this._lines); this._lines = null; }
    if (this._boards) { this._boards.geometry.dispose(); this._boards.parent.remove(this._boards); this._boards = null; }
    const G = new Geo(), B = new Geo();
    const at = (s, lat, dy = 0.025) => { T.toWorld(s, lat, _q); return [_q.x, _q.y + dy, _q.z]; };
    // a flat mark on the road: from s0 to s1 along, lat0 to lat1 across, uv as given (u across
    // from lat0, v along from s0)
    const mark = (s0, s1, lat0, lat1, uv) => quad(G, at(s0, lat0), at(s0, lat1), at(s1, lat1), at(s1, lat0), [0, 1, 0], [1, 1, 1, 0], uv);
    // start: a white line; finish: a chequered band
    const white = atlasUV(R.lamp);
    if (!loop) mark(layout.start - 0.25, layout.start + 0.25, 6.3, -6.3, white);
    const ch = atlasUV([R.finish[0], R.finish[1], 84, 96]), fin = loop ? layout.start : layout.finish;
    for (let lat = -6.3; lat < 6.29; lat += 2.1) mark(fin - 1.2, fin + 1.2, lat + 2.1, lat, ch);
    // corners: from the world's apexes (course space) into this track space
    const chev = atlasUV(R.chev), cb = atlasUV(R.chevBoard), Tn = W.tunnelSpan;
    for (const [s, sa, sb, , k] of W._apexes) {
      if (k < 1 / 50) continue;
      if (Tn && s > Tn[0] - 30 && s < Tn[1] + 30) continue;
      let ta = dir > 0 ? sa : L - sb, tb = dir > 0 ? sb : L - sa;
      // (a circuit: every corner once, in the lap from the line)
      if (loop) { const d0 = W.course.wrap(ta - layout.start) + layout.start - ta; ta += d0; tb += d0; }
      else if (ta < layout.start - 80 || ta > layout.finish + 10) continue;
      // three arrows in each lane, 60 to 20 m before the turn-in
      for (const d of [62, 44, 26]) {
        const s0 = ta - d;
        if (!loop && s0 < layout.start + 5) continue;
        for (const lane of [-2, 2]) mark(s0, s0 + 4.6, lane + 1.35, lane - 1.35, chev);
      }
      // boards on the outside, every 8 m through the corner, arrows the way it is driven
      const kk = T.curvature((ta + tb) / 2), outside = kk > 0 ? -1 : 1;
      for (let t = ta - 6; t < tb + 4; t += 8) {
        const kind = W.sideKind(cw(dir > 0 ? t : L - t), outside * dir);
        const lat = outside * (kind === 2 ? 6.4 : 7.25), h0 = kind === 2 ? 1.1 : 1.0;
        const p0 = at(t - 1.2, lat, 0), p1 = at(t + 1.2, lat, 0);
        T.toWorld(t, outside * 6.5, _q);
        const ey = _q.y;
        quad(B, [p0[0], ey + h0, p0[2]], [p1[0], ey + h0, p1[2]], [p1[0], ey + h0 + 1.1, p1[2]], [p0[0], ey + h0 + 1.1, p0[2]], [0, 1, 0], [1, 1, 1, 0], cb);
        if (kind !== 2) for (const p of [p0, p1]) box(B, p[0], ey - 0.2, p[2], 0.08, h0 + 0.3, 0.08, 0, [0.15, 0.15, 0.15, 0], false);
      }
    }
    const g = toGeometry(G);
    if (g) { this._lines = new THREE.Mesh(g, W._mat.chev); this._lines.receiveShadow = true; this._lines.matrixAutoUpdate = false; W.group.add(this._lines); }
    const gb = toGeometry(B);
    if (gb) { this._boards = new THREE.Mesh(gb, W._mat.sign); this._boards.castShadow = true; this._boards.receiveShadow = true; this._boards.matrixAutoUpdate = false; W.group.add(this._boards); }
  }

  // ------------------------------------------------------------ the screens
  _makeScreen() {
    const c = document.createElement('canvas');
    c.width = SCREEN_W; c.height = SCREEN_H;
    this._canvas = c;
    // the LED grid laid over the text (drawn once)
    const g = document.createElement('canvas');
    g.width = 8; g.height = 8;
    const x = g.getContext('2d');
    x.fillStyle = 'rgba(0,0,0,0)'; x.fillRect(0, 0, 8, 8);
    x.fillStyle = 'rgba(0,0,0,0.45)'; x.fillRect(0, 6, 8, 2); x.fillRect(6, 0, 2, 8);
    this._grid = g;
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 4;
    return t;
  }
  setBoard(b) {
    this._board = { title: '', time: '', car: '', note: '', ...this._board, ...b };
    this._draw();
  }
  _draw() {
    const c = this._canvas, g = c.getContext('2d'), b = this._board, W = SCREEN_W, H = SCREEN_H;
    const font = (px, w = 800) => `${w} ${px}px "Arial Narrow", "Helvetica Neue", Arial, sans-serif`;
    const fit = (t, px, maxW, w = 800) => {
      g.font = font(px, w);
      const m = g.measureText(t).width;
      return m > maxW ? font(Math.floor(px * maxW / m), w) : g.font;
    };
    g.fillStyle = '#05070a'; g.fillRect(0, 0, W, H);
    // a band of colour along the top with the title
    const grad = g.createLinearGradient(0, 0, W, 0);
    grad.addColorStop(0, '#e8432e'); grad.addColorStop(1, '#f3a514');
    g.fillStyle = grad; g.fillRect(0, 0, W, 112);
    g.textBaseline = 'middle';
    g.fillStyle = '#fff'; g.textAlign = 'left';
    g.font = fit(String(b.title || '').toUpperCase(), 72, W - 80, 900);
    g.fillText(String(b.title || '').toUpperCase(), 40, 60);
    g.textAlign = 'center';
    g.fillStyle = '#ffffff';
    g.font = fit(String(b.time || ''), 210, W - 60, 800);
    g.fillText(String(b.time || ''), W / 2, 262);
    g.fillStyle = '#38e1d0';
    g.font = fit(String(b.car || '').toUpperCase(), 60, W - 80, 700);
    g.fillText(String(b.car || '').toUpperCase(), W / 2, 418);
    g.fillStyle = '#f3c614';
    g.font = fit(String(b.note || '').toUpperCase(), 48, W - 80, 700);
    g.fillText(String(b.note || '').toUpperCase(), W / 2, 506);
    g.fillStyle = g.createPattern(this._grid, 'repeat');
    g.fillRect(0, 0, W, H);
    this._screenTex.needsUpdate = true;
  }

  update(dt, focus, night) {
    // the screens a little dimmer by day (the sun is on them), full at night
    const k = 0.78 + 0.22 * night;
    this._screenMat.color.setScalar(k);
  }
  setQuality() {}

  dispose() {
    for (const g of this._groups) g.traverse((o) => { if (o.geometry) o.geometry.dispose(); });
    if (this._lines) this._lines.geometry.dispose();
    if (this._boards) this._boards.geometry.dispose();
    for (const m of this._mats) m.dispose();
    this._screenTex.dispose();
  }
}
