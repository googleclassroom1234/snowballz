// What is seen of the car park (route.js carParkLayout) besides the asphalt, the lamps, the garage
// and the ramp, which entry.js's buildLot makes as it does for every lot: the paint on the ground
// (the bays, the way to the highway), the wall round it, the big screen, the sign over the ramp, and
// the gate that shuts the ramp behind a car that has merged. (No race boxes since 2026-12-14: races
// start from the menu, docs/lobbies-plan.md.)
//
// Entry (entry.js) holds one LotView and builds it with the lot: build(ctx) is called in the middle
// of buildLot and puts most of it into that lot's own batches. The open public lobbies go on the big
// screen: setAds(list).
import * as THREE from 'three';
import { Geo, block2 } from './entry.js';
import { SCREEN, SCREEN_BOARDS, screenPage, screenContent, screenKey, drawScreen } from './bigscreen.js';     // the big screen

const W = 10.85;
const screenBoardId = (page) => SCREEN_BOARDS[page - 1].id;
const smooth = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

// ---------------------------------------------------------------- lettering on the ground

// Road lettering, in strokes: a letter's lines in a box as wide as its first number and 1 tall.
const c = 0.14;
const GLYPHS = {
  A: [0.6, [[0, 0], [0, 1 - c], [c, 1], [0.6 - c, 1], [0.6, 1 - c], [0.6, 0]], [[0, 0.42], [0.6, 0.42]]],
  D: [0.6, [[0, 0], [0, 1], [0.6 - c, 1], [0.6, 1 - c], [0.6, c], [0.6 - c, 0], [0, 0]]],
  E: [0.55, [[0.55, 1], [0, 1], [0, 0], [0.55, 0]], [[0, 0.52], [0.48, 0.52]]],
  G: [0.6, [[0.6, 1 - c], [0.6 - c, 1], [c, 1], [0, 1 - c], [0, c], [c, 0], [0.6 - c, 0], [0.6, c], [0.6, 0.48], [0.32, 0.48]]],
  H: [0.6, [[0, 0], [0, 1]], [[0.6, 0], [0.6, 1]], [[0, 0.52], [0.6, 0.52]]],
  I: [0, [[0, 0], [0, 1]]],
  L: [0.52, [[0, 1], [0, 0], [0.52, 0]]],
  M: [0.8, [[0, 0], [0, 1], [0.4, 0.42], [0.8, 1], [0.8, 0]]],
  N: [0.64, [[0, 0], [0, 1], [0.64, 0], [0.64, 1]]],
  O: [0.6, [[c, 0], [0, c], [0, 1 - c], [c, 1], [0.6 - c, 1], [0.6, 1 - c], [0.6, c], [0.6 - c, 0], [c, 0]]],
  P: [0.58, [[0, 0], [0, 1], [0.58 - c, 1], [0.58, 1 - c], [0.58, 0.44 + c], [0.58 - c, 0.44], [0, 0.44]]],
  R: [0.6, [[0, 0], [0, 1], [0.6 - c, 1], [0.6, 1 - c], [0.6, 0.46 + c], [0.6 - c, 0.46], [0, 0.46]], [[0.3, 0.46], [0.6, 0]]],
  S: [0.58, [[0.58, 1 - c], [0.58 - c, 1], [c, 1], [0, 1 - c], [0, 0.52 + c], [c, 0.52], [0.58 - c, 0.52], [0.58, 0.52 - c], [0.58, c], [0.58 - c, 0], [c, 0], [0, c]]],
  T: [0.6, [[0, 1], [0.6, 1]], [[0.3, 0], [0.3, 1]]],
  U: [0.6, [[0, 1], [0, c], [c, 0], [0.6 - c, 0], [0.6, c], [0.6, 1]]],
  V: [0.62, [[0, 1], [0.31, 0], [0.62, 1]]],
  W: [0.9, [[0, 1], [0.22, 0], [0.45, 0.62], [0.68, 0], [0.9, 1]]],
  Y: [0.62, [[0, 1], [0.31, 0.5], [0.62, 1]], [[0.31, 0.5], [0.31, 0]]],
};
const GAP = 0.3, SPACE = 0.32;
// Words across the lot, read by a car that faces the front: tall metres from z up, in the middle of
// lat and at most `wide` metres.
function words(paint, at, text, z, lat, tall, wide, rel, col, thick = 0.3) {
  let units = -GAP;
  for (const ch of text) units += (GLYPHS[ch] ? GLYPHS[ch][0] : SPACE) + GAP;
  const k = Math.min(wide / units, tall * 0.42), stroke = Math.min(thick, k * 0.2);
  let x = -units * k / 2;
  const P = (p) => at(z + p[1], lat - p[0], rel);
  for (const ch of text) {
    const g = GLYPHS[ch];
    if (g) for (const line of g.slice(1)) {
      const pts = line.map(([u, v]) => [x + u * k, v * tall]), n = pts.length, closed = n > 2 && line[0][0] === line[n - 1][0] && line[0][1] === line[n - 1][1];
      const dir = (i) => { const a = pts[i], b = pts[i + 1], l = Math.hypot(b[0] - a[0], b[1] - a[1]); return [(b[0] - a[0]) / l, (b[1] - a[1]) / l]; };
      // each point's two sides, mitred where the line turns
      const side = pts.map((p, i) => {
        const a = i > 0 ? dir(i - 1) : closed ? dir(n - 2) : dir(0), b = i < n - 1 ? dir(i) : closed ? dir(0) : dir(n - 2);
        let mx = -(a[1] + b[1]), my = a[0] + b[0];
        const l = Math.hypot(mx, my) || 1; mx /= l; my /= l;
        const m = (stroke / 2) / Math.max(0.45, mx * -a[1] + my * a[0]);
        const e = closed ? 0 : i === 0 ? -stroke / 2 : i === n - 1 ? stroke / 2 : 0;         // its ends run on half a stroke
        const q = [p[0] + (i === 0 ? b : a)[0] * e, p[1] + (i === 0 ? b : a)[1] * e];
        return [[q[0] + mx * m, q[1] + my * m], [q[0] - mx * m, q[1] - my * m]];
      });
      for (let i = 0; i < n - 1; i++) paint.quad(P(side[i][0]), P(side[i][1]), P(side[i + 1][1]), P(side[i + 1][0]), col, [0, 1, 0]);
    }
    x += ((g ? g[0] : SPACE) + GAP) * k;
  }
}

// The paint on the lot. o: buildLot's { paint (its batch), at, ln, R, Lv }.
export function parkPaint(L, o) {
  const { paint, at, ln, R, Lv } = o, K = L.park;
  const W1 = [0.62, 0.62, 0.6, 1], DIM = [0.5, 0.5, 0.48, 1];
  const rect = (z0, z1, la, lb, y, col) => paint.quad(at(z0, la, y), at(z0, lb, y), at(z1, lb, y), at(z1, la, y), col, [0, 1, 0]);
  // bays: the lines between them
  const seen = new Set();
  for (const b of K.bays) for (const s of [-1.65, 1.65]) {
    const lat = +(b.lat + s).toFixed(2), key = b.z + ':' + lat;
    if (seen.has(key)) continue;
    seen.add(key);
    ln(b.z - b.len / 2, b.z + b.len / 2, lat, lat, R, W1, 0.12);
  }
  // the line each double row stands nose to nose on, between its islands
  for (const z of new Set(K.islands.filter((i) => !i.way).map((i) => i.z))) {
    const row = K.islands.filter((i) => !i.way && i.z === z);
    for (let i = 1; i < row.length; i++) ln(z, z, row[i - 1].lat - 1.5, row[i].lat + 1.5, R, W1, 0.12);
  }
  // the double row along the front (where the race boxes were): a bar across the end of each bay, at
  // the aisle
  for (const b of K.bays) if (b.side === 'front') {
    const end = b.z + (b.yaw ? -1 : 1) * b.len / 2;
    if (b.yaw) rect(end, end + 0.14, b.lat - 1.65, b.lat + 1.65, Lv + 0.04, DIM);
    else rect(end - 0.14, end, b.lat - 1.65, b.lat + 1.65, Lv + 0.04, DIM);
  }

  // ---- the way to the highway: arrows from the garage to the ramp, and the word before it
  const way = [[L.gF + 3, -32], [L.gF + 14, -31], [L.gF + 28, -25], [L.gF + 42, -19], [L.lotEnd - 12, -16.6], [L.lotEnd + 30, -15.2]];
  const onWay = (z) => { for (let i = 1; i < way.length; i++) if (z <= way[i][0]) { const a = way[i - 1], b = way[i], t = smooth((z - a[0]) / (b[0] - a[0])); return a[1] + (b[1] - a[1]) * t; } return way.at(-1)[1]; };
  const arrow = (z, y = Lv + 0.045) => {
    const lat = onWay(z), ang = Math.atan2(onWay(z + 1.5) - onWay(z - 1.5), 3), ca = Math.cos(ang), sa = Math.sin(ang);
    const P = (u, v) => at(z + u * ca - v * sa, lat + u * sa + v * ca, y);
    paint.quad(P(-2.4, -0.13), P(0.5, -0.13), P(0.5, 0.13), P(-2.4, 0.13), W1, [0, 1, 0]);
    paint.quad(P(0.5, -0.68), P(2, 0), P(2, 0), P(0.5, 0.68), W1, [0, 1, 0]);
  };
  for (const d of [9, 19, 29, 39]) arrow(L.gF + d);
  words(paint, at, 'HIGHWAY', L.lotEnd - 17.5, -17.4, 4.6, 8.6, Lv + 0.045, W1, 0.3);
  arrow(L.lotEnd - 8.5);
  // two lanes' edge into the ramp's mouth, and a hatched corner each side of the garage's door
  ln(L.gF + 1.2, L.gF + 5.6, -28.6, -28.6, R, DIM, 0.12); ln(L.gF + 1.2, L.gF + 5.6, -35.4, -35.4, R, DIM, 0.12);
  // the edges of the way out, in dashes
  for (let z = L.gF + 7; z < L.lotEnd - 4; z += 4.4) for (const s of [-3.7, 3.7]) {
    const la = onWay(z) + s, lb = onWay(z + 2.2) + s;
    if (Math.max(la, lb) < L.rampIn - 0.6) ln(z, z + 2.2, la, lb, R, DIM, 0.13);
  }
  // the aisle's dashes, between the players' bays and the front's
  for (let lat = -51; lat > K.right + 4; lat -= 6) ln(-280, -280, lat, lat - 2.6, R, DIM, 0.12);
}

// ---------------------------------------------------------------- the signs' faces

const FONT = (px, w = 600) => `italic ${w} ${px}px "HS Barlow Condensed", "Arial Narrow", sans-serif`;
function roundRect(g, x, y, w, h, r) { g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath(); }
function drawStatic(g) {
  g.fillStyle = '#0d6b3d'; g.fillRect(0, 0, 1024, 256);
  g.strokeStyle = '#f4f4f0'; g.lineWidth = 8; roundRect(g, 12, 12, 1000, 232, 26); g.stroke();
  g.fillStyle = '#f7f7f2'; g.textBaseline = 'alphabetic'; g.textAlign = 'left';
  g.font = FONT(190).replace('italic ', ''); g.fillText('HIGHWAY', 60, 194, 700);
  g.save(); g.translate(884, 128); g.scale(1.75, 1.75);
  g.beginPath(); g.moveTo(0, -48); g.lineTo(34, -8); g.lineTo(12, -8); g.lineTo(12, 46); g.lineTo(-12, 46); g.lineTo(-12, -8); g.lineTo(-34, -8); g.closePath(); g.fill(); g.restore();
  g.fillStyle = '#14181d'; g.fillRect(0, 256, 1024, 256);
  g.fillStyle = '#f2a51d'; g.fillRect(0, 256, 1024, 10); g.fillRect(0, 502, 1024, 10);
  g.fillStyle = '#ffffff'; g.textAlign = 'center';
  g.font = FONT(200); g.fillText('GARAGE', 512, 452);
}

// ---------------------------------------------------------------- the view

export class LotView {
  constructor(entry) {
    this.entry = entry;
    this.ads = undefined; this.t = 0;        // the open public lobbies (setAds); undefined: ask the feed
    this.gateT = 0; this.gateTo = 0;          // 0 up, 1 down
    const tex = (w, h) => {
      const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
      const t = new THREE.CanvasTexture(cv);
      t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
      return t;
    };
    this.statics = { tex: tex(1024, 512) };
    this.statics.mat = this._signMat(this.statics.tex);
    // the big screen straight out from the garage (bigscreen.js): lit from within, drawn only when what
    // it says changes. Its feed is main.js's entry.screenFeed: { ads(), people(), board(id), units() }.
    this.screen = { tex: tex(SCREEN.w, SCREEN.h), key: '', t: 0, wait: 0, feed: null };
    this.screen.mat = new THREE.MeshBasicMaterial({ map: this.screen.tex, color: 0xffffff });
    this._draw();
    // the signs are drawn again once the interface's typeface is in
    if (document.fonts && document.fonts.load) Promise.all([document.fonts.load(FONT(100)), document.fonts.load(FONT(100, 500)), document.fonts.load(FONT(100).replace('italic ', ''))]).then(() => this._draw(), () => {});
    this.arm = null; this.wall = null;
  }

  // A sign's face: lit from within a little by day, and well after dark.
  _signMat(tex, lit = { value: 0 }) {
    const m = new THREE.MeshLambertMaterial({ map: tex, emissiveMap: tex, emissive: 0xffffff }), uNight = this.entry.world._shared.uNight;
    m.onBeforeCompile = (sh) => {
      sh.uniforms.uNight = uNight; sh.uniforms.uLit = lit;
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nuniform float uNight, uLit;')
        .replace('#include <lights_fragment_end>', '#include <lights_fragment_end>\nreflectedLight.directDiffuse = min(reflectedLight.directDiffuse, diffuseColor.rgb * mix(4.0, 0.3, uNight));')      // (a car's lamps do not white it out)
        .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance *= 0.2 + 0.28 * uNight + uLit * (0.5 - 0.15 * uNight);');
    };
    m.customProgramCacheKey = () => 'hs-lot-sign';
    return m;
  }

  _draw() {
    drawStatic(this.statics.tex.image.getContext('2d')); this.statics.tex.needsUpdate = true; this.screen.key = '';
  }

  // The big screen, twice a second at most: what it should say, and a redraw only if that changed.
  // Not while the car is far down the highway, where it cannot be seen.
  _screen(dt, v) {
    const S = this.screen, f = S.feed || this.entry.screenFeed, L = this.entry.layout;
    S.t += dt;
    S.wait -= dt;
    if (!f || S.wait > 0 || !L || !L.park) return;
    S.wait = 0.5;
    if (v && Math.abs(v.z - (this.entry.shift || 0) - L.lotEnd) > 700) return;
    const ads = this.ads !== undefined ? this.ads : f.ads ? f.ads() : null, page = screenPage(S.t), board = page > 0 ? f.board(screenBoardId(page)) : null;
    const c = screenContent({ page, ads, people: f.people(), answer: board, units: f.units() });
    const key = screenKey(c);
    if (key === S.key) return;
    S.key = key;
    drawScreen(S.tex.image.getContext('2d'), c);
    S.tex.needsUpdate = true;
  }

  // The open public lobbies (the server's `ads`: [{ code, name, ev, players, seats }], at most 5), or
  // null: on the big screen's first page while there are any, from its next look (twice a second).
  setAds(list) {
    this.ads = Array.isArray(list) ? list : null;
    this.screen.wait = 0;
  }

  // ---- built with the lot (entry.js buildLot). o: its helpers and batches.
  build(o) {
    const { L, at, block, cc, conc, barrier, base, Lv, kinds: k, colors: C } = o, K = L.park, E = this.entry;
    const add = (geo, mat, opts = {}) => {
      const m = new THREE.Mesh(geo.geometry(base), mat);
      m.matrixAutoUpdate = false; m.matrix.makeTranslation(0, 0, base); m.matrixWorldNeedsUpdate = true;
      m.castShadow = !!opts.cast; m.receiveShadow = opts.recv !== false;
      E.group.add(m); E.meshes.push(m);
      return m;
    };
    const steel = (q) => cc([0.045, 0.05, 0.058], k.K_PAINT + 0.25, q), metal = (q) => cc(C.C_METAL, k.K_STEEL + 0.35, q);

    // ---- round the edge: a low wall with a rail on it
    const along = (za, la, zb, lb, dz, dl) => {          // (dz, dl: which way its thickness goes, outward)
      const len = Math.hypot(zb - za, lb - la), n = Math.max(1, Math.round(len / 4)), acrossZ = za === zb, T = 0.3;
      const y0 = Lv - 0.1, y1 = Lv + 0.72, side = acrossZ ? 1 | 2 | 4 : 1 | 8 | 16;
      for (let i = 0; i < n; i++) {
        const z0 = za + (zb - za) * i / n, z1 = za + (zb - za) * (i + 1) / n, l0 = la + (lb - la) * i / n, l1 = la + (lb - la) * (i + 1) / n;
        const ends = (i === 0 || i === n - 1) ? 31 : side;
        const bx = (t0, t1, a, b, col, f) => block(conc, Math.min(z0, z1) + dz * t0 * (dz > 0 ? 1 : 0) + (dz < 0 ? dz * t1 : 0), Math.max(z0, z1) + (dz > 0 ? dz * t1 : 0) + (dz < 0 ? dz * t0 : 0),
          Math.min(l0, l1) + (dl > 0 ? dl * t0 : 0) + (dl < 0 ? dl * t1 : 0), Math.max(l0, l1) + (dl > 0 ? dl * t1 : 0) + (dl < 0 ? dl * t0 : 0), a, b, col, f);
        bx(0, T, y0, y1, (q) => cc(C.C_WALL_HI, k.K_CAST, q), ends);
        bx(-0.04, T + 0.04, y1, y1 + 0.09, (q) => cc(C.C_CAP, k.K_CAST, q), ends | 32);
        // the rail: a post to each length, two bars
        bx(0.11, 0.17, y1 + 0.46, y1 + 0.52, metal, side | 32); bx(0.11, 0.17, y1 + 0.88, y1 + 0.95, metal, side | 32);
        const pz = z0 + dz * 0.14, pl = l0 + dl * 0.14;
        block(conc, pz - 0.035, pz + 0.035, pl - 0.035, pl + 0.035, y1 + 0.08, y1 + 0.93, metal, 2 | 4 | 8 | 16);
      }
    };
    const G = L.gar;
    along(L.gF, L.lotIn, L.gF, G.lat1 + 0.06, -1, 0);
    along(L.gF, G.lat0 - 0.06, L.gF, K.side, -1, 0);
    along(L.gF, K.side, K.back, K.side, 0, 1);
    along(K.back, K.side + 0.3, K.back, K.right - 0.3, -1, 0);
    along(K.back, K.right, L.lotEnd, K.right, 0, -1);
    along(L.lotEnd, K.right - 0.3, L.lotEnd, K.mouth - 0.6, 1, 0);

    // ---- islands in the bays: a kerb, and earth for the planting (route.js parkTrees)
    for (const i of K.islands) {
      const z0 = i.z - i.hz, z1 = i.z + i.hz, l0 = i.lat - i.hl, l1 = i.lat + i.hl, t = 0.2, kerb = (q) => cc(C.C_WALL_HI, k.K_CAST, q);
      block(conc, z0, z0 + t, l0, l1, Lv, Lv + 0.2, kerb, 31); block(conc, z1 - t, z1, l0, l1, Lv, Lv + 0.2, kerb, 31);
      block(conc, z0 + t, z1 - t, l0, l0 + t, Lv, Lv + 0.2, kerb, 31); block(conc, z0 + t, z1 - t, l1 - t, l1, Lv, Lv + 0.2, kerb, 31);
      block(conc, z0 + t, z1 - t, l0 + t, l1 - t, Lv, Lv + 0.15, (q) => cc([0.05, 0.062, 0.028], k.K_CONC, q), 1);
    }
    // bollards
    for (const s of L.solids) if (s.bollard) {
      block(conc, s.z - 0.13, s.z + 0.13, s.lat - 0.13, s.lat + 0.13, Lv, Lv + 1.0, (q) => cc([0.72, 0.5, 0.03], k.K_PAINT + 0.1, q), 31);
      for (const y of [0.35, 0.68]) block(conc, s.z - 0.135, s.z + 0.135, s.lat - 0.135, s.lat + 0.135, Lv + y, Lv + y + 0.13, (q) => cc([0.02, 0.02, 0.02], k.K_PAINT + 0.1, q), 30);
    }

    // ---- a sign's face, at z, facing back (d -1: read by a car that faces the front) or forward
    const face = (g, z, la, lb, y0, y1, d, u0 = 0, u1 = 1, v0 = 0, v1 = 1) => {
      const l = d < 0 ? Math.max(la, lb) : Math.min(la, lb), r = d < 0 ? Math.min(la, lb) : Math.max(la, lb);      // its left and right, as read
      g.quad(at(z, l, y0), at(z, r, y0), at(z, r, y1), at(z, l, y1), [1, 1, 1, 1], [0, 0, d], [[u0, v0], [u1, v0], [u1, v1], [u0, v1]]);
    };
    // ---- the big screen, on two posts behind the front wall, straight out from the garage's door
    {
      const z = L.lotEnd + 0.62, mid = -36.5, wd = 14, ht = wd * SCREEN.h / SCREEN.w, y0 = Lv + 3.4, y1 = y0 + ht, S = new Geo();
      for (const lat of [mid - 5.6, mid + 5.6]) {
        block(conc, z + 0.1, z + 0.5, lat - 0.2, lat + 0.2, Lv, y0 + 0.4, steel, 31);
        block(conc, z, z + 0.6, lat - 0.35, lat + 0.35, Lv, Lv + 0.3, (q) => cc(C.C_BAR_HI, k.K_CONC, q), 31);
      }
      block(conc, z + 0.04, z + 0.42, mid - wd / 2 - 0.22, mid + wd / 2 + 0.22, y0 - 0.22, y1 + 0.22, steel, 63);
      face(S, z + 0.02, mid - wd / 2, mid + wd / 2, y0, y1, -1);
      this.screen.mesh = add(S, this.screen.mat, { recv: false });
    }

    // ---- over the ramp's mouth
    {
      const z = L.lotEnd + 7, S = new Geo(), r = L.out(z) - 1.0, l = -11.8, y0 = Lv + 5.3, cw = 8.4, ch = cw / 4, mid = (l + r) / 2;
      block(conc, z, z + 0.34, l - 0.17, l + 0.17, Lv, y0 + ch + 0.2, steel, 31); block(conc, z, z + 0.34, r - 0.17, r + 0.17, Lv - 0.3, y0 + ch + 0.2, steel, 31);
      for (const y of [y0 + 0.45, y0 + ch - 0.45]) block(conc, z + 0.06, z + 0.26, r, l, y - 0.1, y + 0.1, steel, 63);
      block(conc, z - 0.06, z + 0.06, mid - cw / 2 + 0.02, mid + cw / 2 - 0.02, y0, y0 + ch, steel, 63);
      face(S, z - 0.075, mid - cw / 2, mid + cw / 2, y0, y0 + ch, -1, 0, 1, 0.5, 1);
      // and on the garage's roof
      const gm = (G.lat0 + G.lat1) / 2, gw = 5.6, gh = gw / 4, gy = Lv + 5.62, gz = G.z1 + 0.34;
      block(conc, gz - 0.2, gz, gm - gw / 2, gm + gw / 2, gy, gy + gh, steel, 63);
      face(S, gz + 0.02, gm - gw / 2, gm + gw / 2, gy, gy + gh, 1, 0, 1, 0, 0.5);
      add(S, this.statics.mat);
      for (const d of [-1, 1]) block(conc, gz - 1.4, gz - 0.2, gm + d * gw * 0.4 - 0.05, gm + d * gw * 0.4 + 0.05, gy - 0.05, gy + 0.06, steel, 63);
    }

    // ---- the gate at the top of the ramp: its box on the verge, and the arm
    {
      const z = L.nose - 1.15, lat = -11.85;
      block(conc, z - 0.25, z + 0.25, lat - 0.22, lat + 0.22, 0.1, 1.2, (q) => cc([0.62, 0.62, 0.6], k.K_PAINT + 0.2, q), 31);
      const g = new Geo(), n = 8, a = (lat - L.rampOut - 0.35) / n;
      for (let i = 0; i < n; i++) block2(g, [-(i + 1) * a - 0.2, -0.07, -0.04], [-i * a - 0.2, 0.07, 0.04], i % 2 ? [0.72, 0.72, 0.7, k.K_PAINT + 0.2] : [0.5, 0.02, 0.015, k.K_PAINT + 0.2]);
      const m = this.arm = new THREE.Mesh(g.geometry(0), E.mat.conc), p = at(z, lat, 1.08);
      m.position.set(p[0], p[1], p[2]);
      m.castShadow = true; m.receiveShadow = true;
      E.group.add(m); E.meshes.push(m);
    }
    // and the highway's barrier over the gap the ramp comes through, for when it is out of sight (bar)
    {
      const g = new Geo();
      barrier(L.nose, L.taperEnd, () => -W, () => 0, -1, 3, g);
      this.wall = add(g, E.mat.conc, { cast: true });
      this.wall.visible = false;
    }
  }

  // As a run begins. on: this lot is the car park (else there is nothing of it to see).
  begin(on) {
    this.gateT = this.gateTo = 0;
    if (!on) return;
    this._arm();
    this.bar(false);
    this.ads = undefined;
  }
  shut() { this.gateTo = 1; }
  bar(on) { if (this.wall) this.wall.visible = !!on; }
  _arm() { if (this.arm) this.arm.rotation.z = -1.5 * (1 - smooth(this.gateT)); }
  // Each frame of a run on the shared highway.
  update(dt, v) {
    this.t += dt;
    if (this.gateT !== this.gateTo) { this.gateT = Math.max(0, Math.min(1, this.gateT + Math.sign(this.gateTo - this.gateT) * dt / 0.9)); this._arm(); }
    this._screen(dt, v);
  }

  // (the meshes themselves are the Entry's: Entry.clear)
  clear() {
    this.arm = this.wall = null; this.screen.mesh = null;
  }
  dispose() {
    this.statics.tex.dispose(); this.statics.mat.dispose();
    this.screen.tex.dispose(); this.screen.mat.dispose();
  }
}
