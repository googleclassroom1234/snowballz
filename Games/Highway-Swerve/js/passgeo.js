// Geometry writing for the mountain pass (pass.js, passdress.js): plain arrays of position,
// normal, colour (rgba) and uv, turned into one BufferGeometry per material and square of ground.
import * as THREE from 'three';

const TWO_PI = Math.PI * 2;
export const lin = (hex) => { const c = new THREE.Color(hex); return [c.r, c.g, c.b]; };

// ---------------------------------------------------------------- geometry writer
export class Geo {
  constructor() { this.p = []; this.n = []; this.c = []; this.u = []; this.i = []; this.nv = 0; }
  v(x, y, z, nx, ny, nz, r, g, b, a, u, w) {
    this.p.push(x, y, z); this.n.push(nx, ny, nz); this.c.push(r, g, b, a); this.u.push(u, w);
    return this.nv++;
  }
}
// A flat quad p0..p3 (each [x, y, z]); h says which side is the front. Colour c [r, g, b, a].
export function quad(G, p0, p1, p2, p3, h, c, uv = [0, 0, 1, 1]) {
  const ax = p1[0] - p0[0], ay = p1[1] - p0[1], az = p1[2] - p0[2], bx = p3[0] - p0[0], by = p3[1] - p0[1], bz = p3[2] - p0[2];
  let nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
  const l = Math.hypot(nx, ny, nz);
  if (l < 1e-9) return;
  nx /= l; ny /= l; nz /= l;
  const flip = nx * h[0] + ny * h[1] + nz * h[2] < 0;
  if (flip) { nx = -nx; ny = -ny; nz = -nz; }
  const n = G.v(p0[0], p0[1], p0[2], nx, ny, nz, c[0], c[1], c[2], c[3], uv[0], uv[1]);
  G.v(p1[0], p1[1], p1[2], nx, ny, nz, c[0], c[1], c[2], c[3], uv[2], uv[1]);
  G.v(p2[0], p2[1], p2[2], nx, ny, nz, c[0], c[1], c[2], c[3], uv[2], uv[3]);
  G.v(p3[0], p3[1], p3[2], nx, ny, nz, c[0], c[1], c[2], c[3], uv[0], uv[3]);
  if (flip) G.i.push(n, n + 2, n + 1, n, n + 3, n + 2); else G.i.push(n, n + 1, n + 2, n, n + 2, n + 3);
}
// A box: centre (cx, cz), foot y0, size sx (across), sy (up), sz (along yaw), turned by yaw.
export function box(G, cx, y0, cz, sx, sy, sz, yaw, c, bottom = false) {
  const co = Math.cos(yaw), si = Math.sin(yaw), hx = sx / 2, hz = sz / 2, y1 = y0 + sy;
  const P = (a, b, y) => [cx + a * co + b * si, y, cz - a * si + b * co];
  const c0 = P(-hx, -hz, y0), c1 = P(hx, -hz, y0), c2 = P(hx, hz, y0), c3 = P(-hx, hz, y0);
  const d0 = P(-hx, -hz, y1), d1 = P(hx, -hz, y1), d2 = P(hx, hz, y1), d3 = P(-hx, hz, y1);
  const F = (a, b) => [a * co + b * si, 0, -a * si + b * co];
  quad(G, c0, c1, d1, d0, F(0, -1), c); quad(G, c1, c2, d2, d1, F(1, 0), c);
  quad(G, c2, c3, d3, d2, F(0, 1), c); quad(G, c3, c0, d0, d3, F(-1, 0), c);
  quad(G, d0, d1, d2, d3, [0, 1, 0], c);
  if (bottom) quad(G, c0, c1, c2, c3, [0, -1, 0], c);
}
// An upright cylinder (or cone, r1 at the top), n sides.
export function cyl(G, x, y0, z, r0, r1, h, n, c, cap = true) {
  const b = G.nv;
  for (let k = 0; k <= n; k++) {
    const a = k / n * TWO_PI, ca = Math.cos(a), sa = Math.sin(a), sl = (r0 - r1) / h, l = Math.hypot(1, sl);
    G.v(x + ca * r0, y0, z + sa * r0, ca / l, sl / l, sa / l, c[0], c[1], c[2], c[3], k / n, 0);
    G.v(x + ca * r1, y0 + h, z + sa * r1, ca / l, sl / l, sa / l, c[0], c[1], c[2], c[3], k / n, 1);
  }
  for (let k = 0; k < n; k++) { const q = b + k * 2; G.i.push(q, q + 1, q + 3, q, q + 3, q + 2); }
  if (cap && r1 > 0) {
    const m = G.v(x, y0 + h, z, 0, 1, 0, c[0], c[1], c[2], c[3], 0.5, 0.5), t0 = G.nv;
    for (let k = 0; k <= n; k++) { const a = k / n * TWO_PI; G.v(x + Math.cos(a) * r1, y0 + h, z + Math.sin(a) * r1, 0, 1, 0, c[0], c[1], c[2], c[3], 0, 0); }
    for (let k = 0; k < n; k++) G.i.push(m, t0 + k + 1, t0 + k);
  }
}
// Camera-facing glow (additive); k is the minimum angular size factor.
export function sprite(G, x, y, z, size, r, g, b, k) {
  const h = size / 2, n = G.nv;
  G.v(x, y, z, -h, -h, k, r, g, b, 1, 0, 0); G.v(x, y, z, h, -h, k, r, g, b, 1, 1, 0);
  G.v(x, y, z, h, h, k, r, g, b, 1, 1, 1); G.v(x, y, z, -h, h, k, r, g, b, 1, 0, 1);
  G.i.push(n, n + 1, n + 2, n, n + 2, n + 3);
}

// A Geo as a BufferGeometry (null when empty).
export function toGeometry(g) {
  if (!g.nv || !g.i.length) return null;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(g.p, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(g.n, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(g.c, 4));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(g.u, 2));
  geo.setIndex(g.nv > 65535 ? new THREE.Uint32BufferAttribute(g.i, 1) : new THREE.Uint16BufferAttribute(g.i, 1));
  geo.computeBoundingSphere();
  return geo;
}
