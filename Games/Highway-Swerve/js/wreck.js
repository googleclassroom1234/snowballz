// A vehicle out of its driver's hands: a box on wheels that flies, tumbles, slides and comes to
// rest (crash.js throws it). Plain numbers, no three.js and no DOM, like vehicle.js. Ported from
// the Roblox version (src/shared/Wreck.luau, its decision D-079), with its numbers.
//
// It lives in the road's own space: x across the road (+ to the left), y up from its surface, z
// along it. The road is flat and straight there, with a wall at x = +wall and x = -wall. The
// vehicle's own frame is the same way up: +x its left, +y its roof, +z its nose, about its middle.

const { abs, sqrt, max, min, sin, cos, atan2, asin, exp } = Math;

const G = 12;                                    // m/s2: a little more than the real one, so that a tumble is over sooner
const SCRAPE = 0.85, ROLL = 0.06, GRIP = 1;      // friction: of bodywork, and of tyres along and across
const WALL = 0.4;                                // and of bodywork on a wall
const BOUNCE = 0.14, SPRING = 0.05, REBOUND = 0.3;   // restitution: of bodywork, of tyres, and of a wall
const MOST = 9;                                  // rad/s it spins at most
const FELT = 2.2;                                // m/s: a gentler knock is not told of
const PASSES = 3;

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

export class Wreck {
  // Where its middle is above the ground, as it stands on its wheels.
  static middle(height) { return clamp(height * 0.37, 0.42, 1.3); }

  // A vehicle standing on the road at (x, z), its nose `yaw` to the left of straight on.
  constructor(length, width, height, wheelbase, x, z, yaw) {
    const com = Wreck.middle(height), tall = height * 0.7;
    const w = width / 2, l = length / 2, top = height - com, half = wheelbase / 2;
    const sill = min(0.3, height * 0.22) - com;
    // the points that can touch something: [x, y, z, a wheel?]
    const points = [];
    for (const s of [1, -1]) {
      points.push([s * w * 0.86, -com, half, true], [s * w * 0.86, -com, -half, true]);
      points.push([s * w * 0.92, sill, l, false], [s * w * 0.92, sill, -l, false]);
      if (height > 2.2) {      // a van or a lorry is a box to its roof
        points.push([s * w * 0.95, top, l * 0.86, false], [s * w * 0.95, top, -l * 0.98, false]);
      } else {
        points.push([s * w * 0.9, height * 0.6 - com, l * 0.94, false], [s * w * 0.9, height * 0.64 - com, -l * 0.94, false]);
        points.push([s * w * 0.66, top, l * 0.06, false], [s * w * 0.66, top, -l * 0.34, false]);
      }
      points.push([s * w, height * 0.5 - com, 0, false]);
    }
    this.com = com;
    this.points = points;
    this.x = x; this.y = com; this.z = z;
    this.vx = 0; this.vy = 0; this.vz = 0;
    // which way it is turned, as a quaternion
    this.qw = cos(yaw / 2); this.qx = 0; this.qy = sin(yaw / 2); this.qz = 0;
    // how it spins, about the road's axes, rad/s
    this.wx = 0; this.wy = 0; this.wz = 0;
    // its moments of inertia for each kilogram, about its own axes
    this.ix = (length * length + tall * tall) / 12;
    this.iy = (length * length + width * width) / 12;
    this.iz = (width * width + tall * tall) / 12;
    this.grip = GRIP;          // how its tyres dig in, sideways
    this.r = new Float64Array(9);      // the same turn as a matrix, by rows
    // the hardest knock of the last step, or null: { px, py, pz (where on it, in its own frame),
    // nx, ny, nz (the way it was pushed, in the same), speed (m/s), wall, wheel }
    this.hit = null;
    this.wheels = 4;           // on the ground
    this.scraping = false;     // bodywork is on the ground
    this.t = 0;                // seconds since it began
    this.still = 0;            // seconds it has hardly moved
    this.stood = 0;            // seconds it has been on its wheels again
    this._turned();
  }

  // Brings the matrix up to date with the quaternion.
  _turned() {
    let w = this.qw, x = this.qx, y = this.qy, z = this.qz;
    const l = 1 / sqrt(w * w + x * x + y * y + z * z);
    w *= l; x *= l; y *= l; z *= l;
    this.qw = w; this.qx = x; this.qy = y; this.qz = z;
    const r = this.r;
    r[0] = 1 - 2 * (y * y + z * z); r[1] = 2 * (x * y - w * z); r[2] = 2 * (x * z + w * y);
    r[3] = 2 * (x * y + w * z); r[4] = 1 - 2 * (x * x + z * z); r[5] = 2 * (y * z - w * x);
    r[6] = 2 * (x * z - w * y); r[7] = 2 * (y * z + w * x); r[8] = 1 - 2 * (x * x + y * y);
  }

  // Spin it: about its own axes, rad/s. x + noses it down, y + turns it left, z + lifts its left side.
  spin(x, y, z) {
    const r = this.r;
    this.wx += r[0] * x + r[1] * y + r[2] * z;
    this.wy += r[3] * x + r[4] * y + r[5] * z;
    this.wz += r[6] * x + r[7] * y + r[8] * z;
  }

  // How upright it is: 1 on its wheels, -1 on its roof.
  up() { return this.r[4]; }
  // The same turn as yaw, then pitch, then roll (a three.js Euler in the order YXZ): its nose to
  // the left of straight on, its nose down, its left side up.
  yaw() { return atan2(this.r[2], this.r[8]); }
  pitch() { return asin(clamp(-this.r[5], -1, 1)); }
  roll() { return atan2(this.r[3], this.r[4]); }

  // One push of j (m/s for the whole vehicle) along (nx, ny, nz) at (rx, ry, rz) from its middle.
  push(rx, ry, rz, nx, ny, nz, j) {
    this.vx += nx * j; this.vy += ny * j; this.vz += nz * j;
    // the spin: the inverse of its inertia times r x n
    const tx = ry * nz - rz * ny, ty = rz * nx - rx * nz, tz = rx * ny - ry * nx, r = this.r;
    const a = (r[0] * tx + r[3] * ty + r[6] * tz) / this.ix * j;
    const b = (r[1] * tx + r[4] * ty + r[7] * tz) / this.iy * j;
    const c = (r[2] * tx + r[5] * ty + r[8] * tz) / this.iz * j;
    this.wx += r[0] * a + r[1] * b + r[2] * c;
    this.wy += r[3] * a + r[4] * b + r[5] * c;
    this.wz += r[6] * a + r[7] * b + r[8] * c;
  }

  // How readily a push there moves that point: the speed it gains for each m/s of push.
  _give(rx, ry, rz, nx, ny, nz) {
    const tx = ry * nz - rz * ny, ty = rz * nx - rx * nz, tz = rx * ny - ry * nx, r = this.r;
    const a = r[0] * tx + r[3] * ty + r[6] * tz;
    const b = r[1] * tx + r[4] * ty + r[7] * tz;
    const c = r[2] * tx + r[5] * ty + r[8] * tz;
    return 1 + a * a / this.ix + b * b / this.iy + c * c / this.iz;
  }

  // Rub: slow what slides along (dx, dy, dz) there, by no more than `most`.
  _rub(rx, ry, rz, dx, dy, dz, most) {
    const v = (this.vx + this.wy * rz - this.wz * ry) * dx + (this.vy + this.wz * rx - this.wx * rz) * dy + (this.vz + this.wx * ry - this.wy * rx) * dz;
    this.push(rx, ry, rz, dx, dy, dz, clamp(-v / this._give(rx, ry, rz, dx, dy, dz), -most, most));
  }

  // One step. wall: how far off the walls are.
  step(dt, wall) {
    this.t += dt;
    this.hit = null;
    this.vy = min(6, this.vy - G * dt);
    const slow = exp(-0.35 * dt);
    let wx = this.wx * slow, wy = this.wy * slow, wz = this.wz * slow;
    const w = sqrt(wx * wx + wy * wy + wz * wz);
    if (w > MOST) { const k = MOST / w; wx *= k; wy *= k; wz *= k; }
    this.wx = wx; this.wy = wy; this.wz = wz;
    this.x += this.vx * dt; this.y += this.vy * dt; this.z += this.vz * dt;
    const { qw, qx, qy, qz } = this, h = dt / 2;
    this.qw = qw - h * (wx * qx + wy * qy + wz * qz);
    this.qx = qx + h * (wx * qw + wy * qz - wz * qy);
    this.qy = qy + h * (wy * qw + wz * qx - wx * qz);
    this.qz = qz + h * (wz * qw + wx * qy - wy * qx);
    this._turned();

    const r = this.r;
    let deep = 0, deepL = 0, deepR = 0, wheels = 0, scraping = false;
    // the hardest knock: its point, its speed, and the side of the wall (0: the road)
    let hard = null, hardest = FELT, hardSide = 0;
    for (let pass = 0; pass < PASSES; pass++) {
      const first = pass === 0;
      for (let i = 0; i < this.points.length; i++) {
        const p = this.points[i], px = p[0], py = p[1], pz = p[2], wheel = p[3];
        const rx = r[0] * px + r[1] * py + r[2] * pz;
        const ry = r[3] * px + r[4] * py + r[5] * pz;
        const rz = r[6] * px + r[7] * py + r[8] * pz;
        const low = this.y + ry;
        if (low < 0.01) {
          if (first) { deep = max(deep, -low); if (wheel) wheels++; else scraping = true; }
          const vn = this.vy + this.wz * rx - this.wx * rz;
          if (vn < 0) {
            if (first && -vn > hardest) { hard = p; hardest = -vn; hardSide = 0; }
            const e = first && vn < -1.5 ? (wheel ? SPRING : BOUNCE) : 0;
            const j = -vn * (1 + e) / this._give(rx, ry, rz, 0, 1, 0);
            this.push(rx, ry, rz, 0, 1, 0, j);
            if (wheel && r[4] > 0.45) {
              // it rolls along and grips across
              let fx = r[2], fz = r[8];
              const l = sqrt(fx * fx + fz * fz);
              if (l > 0.1) {
                fx /= l; fz /= l;
                this._rub(rx, ry, rz, fx, 0, fz, ROLL * j);
                this._rub(rx, ry, rz, fz, 0, -fx, this.grip * j);
              }
            } else {
              const sx = this.vx + this.wy * rz - this.wz * ry, sz = this.vz + this.wx * ry - this.wy * rx;
              const l = sqrt(sx * sx + sz * sz);
              if (l > 0.01) this._rub(rx, ry, rz, sx / l, 0, sz / l, SCRAPE * j);
            }
          }
        }
        const out = abs(this.x + rx) - wall;
        if (out > 0) {
          const side = this.x + rx > 0 ? 1 : -1;
          if (first) { if (side > 0) deepL = max(deepL, out); else deepR = max(deepR, out); }
          const vn = -side * (this.vx + this.wy * rz - this.wz * ry);
          if (vn < 0) {
            if (first && -vn > hardest) { hard = p; hardest = -vn; hardSide = side; }
            const e = first && vn < -1.5 ? REBOUND : 0;
            const j = -vn * (1 + e) / this._give(rx, ry, rz, 1, 0, 0);
            this.push(rx, ry, rz, -side, 0, 0, j);
            const sy = this.vy + this.wz * rx - this.wx * rz, sz = this.vz + this.wx * ry - this.wy * rx;
            const l = sqrt(sy * sy + sz * sz);
            if (l > 0.01) this._rub(rx, ry, rz, 0, sy / l, sz / l, WALL * j);
          }
        }
      }
    }
    if (hard) {
      const o = hardSide === 0 ? 3 : 0, k = hardSide === 0 ? 1 : -hardSide;      // up off the road, or in from the wall
      this.hit = { px: hard[0], py: hard[1], pz: hard[2], nx: k * r[o], ny: k * r[o + 1], nz: k * r[o + 2], speed: hardest, wall: hardSide !== 0, wheel: hard[3] };
    }
    if (deep > 0.004) this.y += (deep - 0.004) * 0.3;
    this.x += (deepR - deepL) * 0.5;
    this.wheels = wheels; this.scraping = scraping;

    const speed2 = this.vx * this.vx + this.vy * this.vy + this.vz * this.vz;
    const spin2 = this.wx * this.wx + this.wy * this.wy + this.wz * this.wz;
    this.still = speed2 < 1.5 && spin2 < 0.5 ? this.still + dt : 0;
    const level = r[4] > 0.94 && wheels >= 3 && abs(this.vy) < 0.8 && this.wx * this.wx + this.wz * this.wz < 0.5;
    this.stood = level ? this.stood + dt : 0;
  }
}
