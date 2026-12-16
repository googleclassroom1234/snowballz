// The garage: the room the player's car stands in behind the garage screen, after the Roblox
// version's Workshop.luau (2026-12-11). Painted blockwork with the green and white of a highway
// sign round the walls, a big green GARAGE sign on the back wall, a workbench, tool chests,
// wheels on the wall and tyres in the corner, shelves down the side, a honeycomb of lights
// over the car and a lit floor, and the roller door it is driven out of.
//
// It is the same room as the garage a free drive starts in (entry.js, route.js entryLayout:
// 12 m wide, 16 m deep, the car 5.4 m behind the door), so pressing DRIVE goes on in the place
// the garage screen showed: the dressing here is put in that garage too (Entry.build).
//
// Garage space: x across (+ the driver's left, as the road's lat), y up, z out through the door;
// the origin is the middle of the door's inside face, on the floor. Everything is built once,
// from boxes and cylinders with the light of the room baked into their vertex colours (the
// way entry.js lights the garage it builds), so the room costs a few draw calls and no lights.
import * as THREE from 'three';
import { Geo, makeInterior } from './entry.js';

// The room inside (garage space). car: where the car stands (route.js: spawn 5.4 m behind the
// front wall's outer face, which is 0.3 m thick).
export const ROOM = { half: 5.6, back: -15.3, height: 5.3, door: 2.75, doorH: 4.2, car: -5.1 };

const R = ROOM;
const lin = (hex) => { const c = new THREE.Color(hex); return [c.r, c.g, c.b]; };
const WALL = lin(0x7d838a), DARK = lin(0x22262b), INK = lin(0x111316), WHITE = lin(0xdedcd4), STEEL = lin(0x8d9299);
const GREEN = lin(0x0c7c45), YELLOW = lin(0xe9ae17), RED = lin(0xb3241c), BLUE = lin(0x2a4f86), ORANGE = lin(0xb8742c), WOOD = lin(0xb5895a);
const STRIPS = [-3, 0, 3];          // rows of strip lights along the room (as entry.js's), x
const HEX = { y: R.height - 0.42, r: 1.25 };      // the honeycomb over the car: height, cell size

// The light in the room at a point q with face normal n (0 to about 1.4): a little everywhere,
// the strip lights, and the honeycomb's pool round the car.
function light(q, n) {
  let e = 0.2;
  for (const x of STRIPS) {
    for (let z = R.back + 1.5; z < -1; z += 2.5) {
      const dx = x - q[0], dy = R.height - 0.1 - q[1], dz = z - q[2], d2 = dx * dx + dy * dy + dz * dz + 0.6, d = Math.sqrt(d2);
      const face = n ? Math.max(0, (dx * n[0] + dy * n[1] + dz * n[2]) / d) : 0.6;
      e += 0.62 / d2 * (0.3 + 0.7 * face);
    }
  }
  const dx = -q[0], dy = HEX.y - q[1], dz = R.car - q[2], d2 = dx * dx + dy * dy + dz * dz + 1.2, d = Math.sqrt(d2);
  const face = n ? Math.max(0, (dx * n[0] + dy * n[1] + dz * n[2]) / d) : 0.6;
  e += 9 / d2 * (0.25 + 0.75 * face);
  return Math.min(1.45, e);
}
const lit = (rgb, q, n, k = 1) => { const e = light(q, n) * k; return [rgb[0] * e, rgb[1] * e, rgb[2] * e, 1]; };

// A box from x0..x1, y0..y1, z0..z1, every face lit where it faces. skip: faces left out
// (1 bottom, 2 top, 4 -x, 8 +x, 16 -z, 32 +z).
function box(g, x0, x1, y0, y1, z0, z1, rgb, skip = 1) {
  const F = [
    [1, [x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], [0, -1, 0]],
    [2, [x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [0, 1, 0]],
    [4, [x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], [-1, 0, 0]],
    [8, [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1], [1, 0, 0]],
    [16, [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [x1, y0, z0], [0, 0, -1]],
    [32, [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], [0, 0, 1]],
  ];
  for (const [bit, a, b, c, d, n] of F) {
    if (skip & bit) continue;
    g.quad(a, b, c, d, [lit(rgb, a, n), lit(rgb, b, n), lit(rgb, c, n), lit(rgb, d, n)], n);
  }
}
// A cylinder along an axis ('x', 'y' or 'z') round centre c, radius r, length len.
function cyl(g, axis, c, r, len, rgb, seg = 14, caps = true) {
  const P = (a, t) => {
    const u = Math.cos(a) * r, v = Math.sin(a) * r;
    return axis === 'x' ? [c[0] + t, c[1] + u, c[2] + v] : axis === 'y' ? [c[0] + u, c[1] + t, c[2] + v] : [c[0] + u, c[1] + v, c[2] + t];
  };
  const N = (a) => { const u = Math.cos(a), v = Math.sin(a); return axis === 'x' ? [0, u, v] : axis === 'y' ? [u, 0, v] : [u, v, 0]; };
  const h = len / 2;
  for (let i = 0; i < seg; i++) {
    const a0 = (i / seg) * Math.PI * 2, a1 = ((i + 1) / seg) * Math.PI * 2, am = (a0 + a1) / 2, n = N(am);
    const p = [P(a0, -h), P(a1, -h), P(a1, h), P(a0, h)];
    g.quad(p[0], p[1], p[2], p[3], p.map((q) => lit(rgb, q, n)), n);
    if (caps) for (const s of [-1, 1]) {
      const ax = axis === 'x' ? [s, 0, 0] : axis === 'y' ? [0, s, 0] : [0, 0, s];
      const m = [c[0] + ax[0] * h, c[1] + ax[1] * h, c[2] + ax[2] * h], e0 = P(a0, s * h), e1 = P(a1, s * h);
      g.quad(m, e0, e1, e1, [lit(rgb, m, ax, 0.9), lit(rgb, e0, ax, 0.9), lit(rgb, e1, ax, 0.9), lit(rgb, e1, ax, 0.9)], ax);
    }
  }
}
// A flat quad painted on the floor (a mark), just above it.
function mark(g, x0, x1, z0, z1, rgb, y = 0.012) {
  const a = [x0, y, z0], b = [x0, y, z1], c = [x1, y, z1], d = [x1, y, z0], n = [0, 1, 0];
  g.quad(a, b, c, d, [lit(rgb, a, n), lit(rgb, b, n), lit(rgb, c, n), lit(rgb, d, n)], n);
}

// The words on the walls: the GARAGE sign and three framed route plates, drawn once on a canvas
// in the game's road-sign letters (Barlow Condensed, upright: the garage kit's, css/ui.css).
let words = null;
function wordsTexture() {
  if (words) return words;
  const c = document.createElement('canvas'); c.width = 1024; c.height = 512;
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  const draw = () => {
    const g = c.getContext('2d');
    g.clearRect(0, 0, 1024, 512);
    // the sign: 1024 x 256, green, a white keyline set in, rounded
    const rr = (x, y, w, h, r) => { g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath(); };
    g.fillStyle = '#0c7c45'; rr(0, 0, 1024, 256, 30); g.fill();
    g.strokeStyle = '#ffffff'; g.lineWidth = 12; rr(18, 18, 988, 220, 20); g.stroke();
    g.fillStyle = '#ffffff'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.font = '600 172px "HS Barlow Condensed", "Arial Narrow", sans-serif';
    g.fillText('GARAGE', 512, 140);
    // three route plates: 256 x 256 each, white with a black keyline
    ['I-95', '66', '101'].forEach((s, i) => {
      const x = 32 + i * 330, y = 272;
      g.fillStyle = '#f2f1ec'; rr(x, y, 220, 220, 22); g.fill();
      g.strokeStyle = '#111316'; g.lineWidth = 10; rr(x + 14, y + 14, 192, 192, 14); g.stroke();
      g.fillStyle = '#111316'; g.font = `600 ${s.length > 3 ? 92 : 120}px "HS Barlow Condensed", "Arial Narrow", sans-serif`;
      g.fillText(s, x + 110, y + 118);
    });
    t.needsUpdate = true;
  };
  draw();
  // drawn again once the lettering has loaded (it may not have on the first draw)
  if (document.fonts && document.fonts.load) document.fonts.load('600 100px "HS Barlow Condensed"').then(draw, () => {});
  words = new THREE.MeshBasicMaterial({ map: t, transparent: true, alphaTest: 0.5 });
  return words;
}
// A picture from the canvas: uv0..uv1 (0 to 1, from the canvas's top left) on a quad facing +z
// at the origin, w by h.
function picture(u0, v0, u1, v1, w, h) {
  const g = new THREE.PlaneGeometry(w, h);
  const uv = g.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) ? u1 : u0, uv.getY(i) ? 1 - v0 : 1 - v1);
  return new THREE.Mesh(g, wordsTexture());
}

// What is in the room, without its shell: the wall bands, the props, the honeycomb, the signs and
// the marks on the floor. Meshes in garage space, sharing their geometry and materials (built
// once, kept for the page's life: the room is small). Put in the garage the drive starts in.
let dressing = null;
export function buildDressing() {
  if (dressing) return dressing.clone();
  const g = new Geo(), glow = new Geo();
  const B = R.back, H = R.height, X = R.half;

  // the walls' bands: a dark dado, the green and white of a highway sign, a dark beam at the top
  // with a warm line of light under it. Each wall seen from inside: (from, to) along it, and how
  // to place a point (s along it, y up, o off the wall into the room).
  const walls = [
    { len: [-X, X], at: (s, y, o) => [s, y, B + o], n: [0, 0, 1] },
    { len: [B, -0.05], at: (s, y, o) => [-X + o, y, s], n: [1, 0, 0] },
    { len: [B, -0.05], at: (s, y, o) => [X - o, y, s], n: [-1, 0, 0] },
    { len: [-X, -R.door], at: (s, y, o) => [s, y, -o], n: [0, 0, -1] },
    { len: [R.door, X], at: (s, y, o) => [s, y, -o], n: [0, 0, -1] },
  ];
  const band = (w, y0, y1, o, rgb, k = 1) => {
    const [s0, s1] = w.len, a = w.at(s0, y0, o), b = w.at(s1, y0, o), c = w.at(s1, y1, o), d = w.at(s0, y1, o);
    g.quad(a, b, c, d, [lit(rgb, a, w.n, k), lit(rgb, b, w.n, k), lit(rgb, c, w.n, k), lit(rgb, d, w.n, k)], w.n);
  };
  for (const w of walls) {
    band(w, 0, 1.15, 0.02, DARK);
    band(w, 1.17, 1.67, 0.03, GREEN, 1.15);
    band(w, 1.11, 1.17, 0.035, WHITE);
    band(w, 1.67, 1.73, 0.035, WHITE);
    band(w, H - 0.75, H - 0.45, 0.04, DARK);
  }
  // the warm line under the top beam (light), back wall and both sides
  for (const w of walls.slice(0, 3)) {
    const [s0, s1] = w.len, a = w.at(s0 + 0.3, H - 0.8, 0.06), b = w.at(s1 - 0.3, H - 0.8, 0.06), c = w.at(s1 - 0.3, H - 0.76, 0.06), d = w.at(s0 + 0.3, H - 0.76, 0.06);
    glow.quad(a, b, c, d, [1.0, 0.86, 0.66, 1], w.n);
  }
  // steel columns down the sides and in the corners
  for (const s of [-1, 1]) {
    for (const z of [B + 0.2, B + (0 - B) / 3, B + (0 - B) * 2 / 3, -0.25]) box(g, s * X - (s > 0 ? 0.32 : 0), s * X + (s < 0 ? 0.32 : 0), 0, H, z - 0.26, z + 0.26, DARK, 1 | 2);
  }

  // ---- the back wall
  const z0 = B;
  // a workbench, with paint and a vice and a red toolbox on it
  box(g, -5.0, -1.2, 0.9, 0.98, z0, z0 + 0.9, WOOD, 0);
  for (const x of [-4.9, -1.3]) box(g, x - 0.05, x + 0.05, 0, 0.9, z0 + 0.05, z0 + 0.85, STEEL);
  box(g, -4.9, -1.3, 0.26, 0.31, z0 + 0.1, z0 + 0.85, STEEL);
  box(g, -4.6, -3.8, 0.31, 0.68, z0 + 0.15, z0 + 0.7, lin(0x2b5f9e));
  box(g, -3.6, -2.9, 0.31, 0.6, z0 + 0.2, z0 + 0.7, lin(0xc7a13a));
  box(g, -4.7, -4.4, 0.98, 1.2, z0 + 0.25, z0 + 0.6, lin(0x2f5d46));
  box(g, -3.9, -3.3, 0.98, 1.27, z0 + 0.2, z0 + 0.5, RED);
  [0xd7d3c8, 0x2e6fb5, 0xc23b2c, 0xe0a41e].forEach((hex, i) => cyl(g, 'y', [-2.9 + i * 0.32, 1.08, z0 + 0.4], 0.11, 0.2, lin(hex), 10));
  // three tool chests: a cabinet and a top box each, drawers marked in steel
  [[0.2, RED], [1.95, lin(0x2a2d31)], [3.7, RED]].forEach(([x, rgb]) => {
    box(g, x - 0.82, x + 0.82, 0.1, 1.05, z0, z0 + 0.78, rgb);
    box(g, x - 0.75, x + 0.75, 1.05, 1.6, z0, z0 + 0.6, rgb);
    box(g, x - 0.78, x + 0.78, 0, 0.1, z0 + 0.05, z0 + 0.7, INK);
    for (const y of [0.3, 0.52, 0.74, 0.96]) box(g, x - 0.7, x + 0.7, y - 0.016, y + 0.016, z0 + 0.78, z0 + 0.8, STEEL);
    for (const y of [1.25, 1.45]) box(g, x - 0.62, x + 0.62, y - 0.016, y + 0.016, z0 + 0.6, z0 + 0.62, STEEL);
  });
  // wheels on the wall: a tyre and a rim each
  [0xc9a24a, 0xd7dade, 0x1b1d20, 0xa3231d, 0xe8e6df, 0x8c6a3f].forEach((hex, i) => {
    const col = i % 3, row = Math.floor(i / 3), x = 0.9 + col * 0.92, y = 3.55 - row * 0.95;
    cyl(g, 'z', [x, y, z0 + 0.2], 0.42, 0.28, INK, 18);
    cyl(g, 'z', [x, y, z0 + 0.22], 0.27, 0.3, lin(hex), 14);
    box(g, x - 0.03, x + 0.03, y - 0.03, y + 0.03, z0, z0 + 0.06, STEEL);
  });
  // ---- the left side: shelves of boxes, tyres in piles
  const sx = -X + 0.5;
  for (const z of [-13.6, -11.0, -8.4]) for (const x of [sx - 0.42, sx + 0.42]) box(g, x - 0.04, x + 0.04, 0, 3.1, z - 0.04, z + 0.04, BLUE);
  [0.35, 1.25, 2.15, 3.05].forEach((y, k) => {
    box(g, sx - 0.46, sx + 0.46, y - 0.03, y + 0.03, -13.65, -8.35, ORANGE, 0);
    if (k === 3) return;
    for (let i = 0; i < 5; i++) {
      if ((i + k) % 4 === 0) continue;
      const h = 0.36 + ((i * 7 + k * 3) % 4) * 0.09, z = -13.2 + i * 1.05;
      box(g, sx - 0.3, sx + 0.3, y + 0.03, y + 0.03 + h, z - 0.4, z + 0.4, lin([0xa68a64, 0x8f7653, 0x3a5f7d, 0x7b2f2a][(i * 3 + k) % 4]));
    }
  });
  for (const [x, z, n] of [[-4.3, B + 1.0, 4], [-3.4, B + 1.25, 3]]) for (let i = 0; i < n; i++) cyl(g, 'y', [x, 0.15 + i * 0.3, z], 0.42, 0.28, INK, 16);
  // ---- the right side: oil drums in the corner, the framed route plates on the wall
  [0x1f4f94, 0xa8291f, 0x2b2e32].forEach((hex, i) => cyl(g, 'y', [X - 0.6, 0.45, B + 0.8 + i * 0.75], 0.32, 0.9, lin(hex), 14));
  // a jack left out
  box(g, 3.0, 3.4, 0.02, 0.18, -9.0, -7.7, RED);
  box(g, 3.09, 3.31, 0.18, 0.3, -7.9, -7.4, STEEL);

  // ---- the floor: where the car stands (white corners), the way out (yellow), hazard stripes at the door
  for (const sx2 of [-1, 1]) {
    for (const sz of [-1, 1]) {
      mark(g, sx2 * 1.75 - 0.35, sx2 * 1.75 + 0.35, R.car + sz * 3.2 - 0.06, R.car + sz * 3.2 + 0.06, WHITE);
      mark(g, sx2 * 2.04 - 0.06, sx2 * 2.04 + 0.06, R.car + sz * 2.9 - 0.36, R.car + sz * 2.9 + 0.36, WHITE);
    }
    mark(g, sx2 * 2.6 - 0.07, sx2 * 2.6 + 0.07, R.car + 3.8, -0.7, YELLOW);
  }
  for (let i = 0; i < 10; i++) mark(g, -R.door + i * 0.55, -R.door + (i + 1) * 0.55, -0.55, -0.05, i % 2 ? INK : YELLOW, 0.014);

  // ---- the honeycomb of lights over the car: seven cells
  const cells = [[0, 0]];
  for (let i = 0; i < 6; i++) { const a = (Math.PI / 3) * i; cells.push([Math.cos(a) * HEX.r * Math.sqrt(3), Math.sin(a) * HEX.r * Math.sqrt(3)]); }
  const seen = new Set();
  for (const [cx, cz] of cells) {
    for (let i = 0; i < 6; i++) {
      const a = (Math.PI / 3) * i + Math.PI / 6, b = a + Math.PI / 3;
      const p0 = [cx + Math.cos(a) * HEX.r, cz + Math.sin(a) * HEX.r], p1 = [cx + Math.cos(b) * HEX.r, cz + Math.sin(b) * HEX.r];
      const key = [p0, p1].map((p) => p.map((v) => v.toFixed(2)).join(',')).sort().join('|');
      if (seen.has(key)) continue;
      seen.add(key);
      const dx = p1[0] - p0[0], dz = p1[1] - p0[1], l = Math.hypot(dx, dz), nx = -dz / l * 0.045, nz = dx / l * 0.045;
      const y = HEX.y, zc = R.car;
      const q = (p, s) => [p[0] + nx * s, y, zc + p[1] + nz * s];
      glow.quad(q(p0, -1), q(p1, -1), q(p1, 1), q(p0, 1), [1, 1, 1, 1], [0, -1, 0]);
    }
  }
  // its frame, dark, just above
  box(g, -3.6, 3.6, HEX.y + 0.04, HEX.y + 0.1, R.car - 3.4, R.car + 3.4, INK, 2);
  // the two lamps over the sign
  for (const x of [-4.6, -2.3]) box(g, x - 0.25, x + 0.25, 3.62, 3.72, B, B + 0.5, DARK, 0);

  const group = new THREE.Group();
  group.name = 'workshop-dressing';
  // (the lights are bright enough to bloom; the warm line takes its colour from its vertices)
  const m = new THREE.Mesh(g.geometry(0), new THREE.MeshBasicMaterial({ vertexColors: true }));
  const gl = new THREE.Mesh(glow.geometry(0), new THREE.MeshBasicMaterial({ color: new THREE.Color(4.2, 4.3, 4.6), vertexColors: true, side: THREE.DoubleSide }));
  group.add(m, gl);
  // the signs: GARAGE on the back wall (toward the left, where the garage screen's camera sees it
  // over the car), the route plates high on the right wall
  const sign = picture(0, 0, 1, 0.5, 4.0, 1.0);
  sign.position.set(-3.45, 2.8, B + 0.06);
  group.add(sign);
  for (let i = 0; i < 3; i++) {
    const p = picture((32 + i * 330) / 1024, 272 / 512, (252 + i * 330) / 1024, 492 / 512, 0.95, 0.95);
    p.position.set(X - 0.05, 2.9, -12.4 + i * 1.5); p.rotation.y = -Math.PI / 2;
    group.add(p);
  }
  group.traverse((o) => { if (o.isMesh) { o.matrixAutoUpdate = false; o.updateMatrix(); } });
  dressing = group;
  return group.clone();
}

// The whole room: the dressing, and its shell (floor, ceiling, walls with the door opening, the
// strip lights and, for the garage screen, the roller door: withDoor; the garage a drive starts in
// has a door of its own, entry.js). door(k): that door, 0 shut to 1 up.
export function buildRoom({ withDoor = true } = {}) {
  const tex = makeInterior();
  const floor = new Geo(), walls = new Geo(), strip = new Geo(), door = new Geo();
  const B = R.back, H = R.height, X = R.half;
  // a patch in a grid, so the baked light varies over it; uv in metres / 3
  const grid = (g, corner, du, dv, nu, nv, n, rgb) => {
    for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) {
      const P = (a, b) => [corner[0] + du[0] * a + dv[0] * b, corner[1] + du[1] * a + dv[1] * b, corner[2] + du[2] * a + dv[2] * b];
      const p = [P(i / nu, j / nv), P((i + 1) / nu, j / nv), P((i + 1) / nu, (j + 1) / nv), P(i / nu, (j + 1) / nv)];
      const uv = p.map((q) => (n[1] ? [q[0] / 3, q[2] / 3] : n[0] ? [q[2] / 3, q[1] / 3] : [q[0] / 3, q[1] / 3]));
      g.quad(p[0], p[1], p[2], p[3], p.map((q) => lit(rgb, q, n)), n, uv);
    }
  };
  const FLOOR = lin(0x8c8e92), CEIL = lin(0x2c3036);
  grid(floor, [-X, 0, B], [2 * X, 0, 0], [0, 0, -B + 0.6], 12, 16, [0, 1, 0], FLOOR);
  grid(floor, [-X, H, B], [2 * X, 0, 0], [0, 0, -B], 6, 8, [0, -1, 0], CEIL);
  grid(walls, [-X, 0, B], [2 * X, 0, 0], [0, H, 0], 12, 5, [0, 0, 1], WALL);
  grid(walls, [-X, 0, B], [0, 0, -B], [0, H, 0], 14, 5, [1, 0, 0], WALL);
  grid(walls, [X, 0, B], [0, 0, -B], [0, H, 0], 14, 5, [-1, 0, 0], WALL);
  grid(walls, [-X, 0, 0], [X - R.door, 0, 0], [0, H, 0], 3, 5, [0, 0, -1], WALL);
  grid(walls, [R.door, 0, 0], [X - R.door, 0, 0], [0, H, 0], 3, 5, [0, 0, -1], WALL);
  grid(walls, [-R.door, R.doorH, 0], [2 * R.door, 0, 0], [0, H - R.doorH, 0], 4, 1, [0, 0, -1], WALL);
  // beams across the ceiling
  for (let k = 1; k < 5; k++) box(floor, -X, X, H - 0.32, H, B + (-B) * k / 5 - 0.1, B + (-B) * k / 5 + 0.1, DARK, 2);
  // the strip lights
  for (const x of STRIPS) box(strip, x - 0.07, x + 0.07, H - 0.08, H - 0.02, B + 1, -0.8, [1, 1, 1], 2 | 4 | 8 | 16 | 32);
  // the door frame and the roller's housing
  box(walls, -R.door - 0.18, -R.door, 0, R.doorH + 0.18, -0.08, 0, DARK);
  box(walls, R.door, R.door + 0.18, 0, R.doorH + 0.18, -0.08, 0, DARK);
  box(walls, -R.door - 0.3, R.door + 0.3, R.doorH + 0.1, R.doorH + 0.7, -0.62, -0.02, DARK);
  // the door: slats, the bottom one dark (in its own mesh, which rolls up)
  const SL = 14, sh = R.doorH / SL;
  for (let i = 0; i < SL; i++) {
    const y0 = i * sh, rgb = i === 0 ? INK : i % 2 ? lin(0x6c737b) : lin(0x5e656d);
    box(door, -R.door, R.door, y0, y0 + sh, -0.14, -0.06, rgb, 1 | 2 | 4 | 8 | 32);
  }

  const group = new THREE.Group();
  group.name = 'workshop';
  const add = (g, mat) => { const m = new THREE.Mesh(g.geometry(0), mat); m.matrixAutoUpdate = false; m.updateMatrix(); group.add(m); return m; };
  add(floor, tex.slab);
  add(walls, tex.walls);
  add(strip, new THREE.MeshBasicMaterial({ color: new THREE.Color(4.2, 4.3, 4.6) }));
  const doorMesh = withDoor ? add(door, new THREE.MeshBasicMaterial({ vertexColors: true })) : null;
  if (doorMesh) doorMesh.matrixAutoUpdate = true;
  group.add(buildDressing());
  return {
    group,
    // 0 shut, 1 up: the slats slide up into the housing
    door(k) { if (doorMesh) { doorMesh.position.y = Math.max(0, Math.min(1, k)) * R.doorH; doorMesh.visible = k < 0.999; } },
    // a point kept inside the room, `keep` metres from every wall (garage space)
    keepIn(p, keep = 0.35) {
      p.x = Math.max(-X + keep, Math.min(X - keep, p.x));
      p.y = Math.max(0.25, Math.min(H - keep, p.y));
      p.z = Math.max(B + keep, Math.min(-keep, p.z));
      return p;
    },
  };
}
