// What a hard crash does. Past a certain blow the player's car, and any car of the traffic, is out
// of its driver's hands: it flies, rolls and slides by wreck.js until it is on its wheels again,
// when it is handed back, or at rest, when the player's is put back on the road (main.js). Light
// blows stay as they always were. A thrown car of the traffic takes others with it.
// Ported from the Roblox version (src/client/Crash.luau, its decision D-079), with its numbers.
//
// Logic only: no three.js and no DOM. main.js calls before(), step() and after() in its 120 Hz
// step and passes the sound and the dust as callbacks. Police cars, rivals and AI drivers are
// never thrown: only the player's Vehicle is ever given a body, and the cars of `traffic`.
//
// Off in the game since 2026-12-14 (owner): after the flips, and then the "realistic" rigid-body
// rework of 2026-12-11, were both turned down, a crash only knocks the car, which swerves out of it
// (Vehicle.crash and crashContact), and a car of the traffic swerves off and pulls over onto the
// shoulder with its hazards on (Traffic.knock and stepHit, 2026-12-15).
// Nothing is thrown unless the Crash is made with `throws: true`, as the tests make it.
//
// The drawing reads `vehicle.tumble` ({ pitch, roll, up, rel }, null while it drives; cars.js
// PlayerCar.tumble) and a traffic car's `body` (its Wreck; TrafficRenderer.update).
import { Wreck } from './wreck.js';

export const CRASH = {
  hard: 18,          // m/s knocked off the player's speed at once, for the car to be thrown (40 mph)
  hardest: 34,       // and for it to be thrown as hard as Roblox's ever is;
  wilder: 30,        // ours goes on to a wilder throw still, this much further up (a lorry's tail at 180 mph takes 84)
  thrown: 6,         // the same as `hard`, for a car of the traffic
  high: 1.1,         // metres up that a car goes over others
  least: 0.7, longest: 3.9,      // seconds of it
  again: 1.2,        // seconds before it can happen again
  most: 20,          // m/s at most that a car put back on the road keeps
};

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

export class Crash {
  // o: { vehicle, traffic, and, all optional: throws (true: hard blows throw cars; off in the game),
  //   random (0..1, for the tests),
  //   can()            may the car be thrown where it is now
  //   felt(hit, body, k)   a part of the player's thrown car struck the road or a wall; k 0..1 how hard
  //   slide(body)      it slides along on its bodywork (about 14 times a second)
  //   carFelt(car, hit, k)   the same as felt, for a car of the traffic
  //   pile(car, k) }   a car of the traffic was knocked into another
  constructor(o) {
    this.o = o;
    this.vehicle = o.vehicle;
    this.traffic = o.traffic;
    this.random = o.random || Math.random;
    this.throws = o.throws === true;
    this.body = null;          // the player's car, while it is thrown (a Wreck)
    this.tumble = { pitch: 0, roll: 0, up: 0, rel: 0 };     // what the vehicle is given meanwhile
    this.vx = 0; this.vz = 0;  // the car's velocity as the step began,
    this.from = 0;             // and where it was
    this.lat = 0; this.z = 0;  // where the last step left the thrown car, and how fast
    this.along = 0; this.across = 0;
    this.view = 0;             // which way the camera should look meanwhile, from the road's
    this.scrape = 0;           // seconds till the next sparks
    this.wait = 0;
    this.worn = 0;             // how much more damage this crash may do
    this.plain = o.traffic.stepHit.bind(o.traffic);       // traffic.js's own skid, for cars that are not thrown
    o.traffic.stepHit = (c, dt) => this.carried(c, dt);
  }

  // Is the player's car out of the driver's hands?
  get thrown() { return this.body !== null && this.vehicle.tumble !== null; }
  // Is it so high that it goes over the others?
  get above() { return this.thrown && this.body.y - this.body.com > CRASH.high; }

  // Give up a crash: the car has been put somewhere else.
  stop() { this.body = null; this.vehicle.tumble = null; this.wait = 0; }

  // And stand every thrown car of the traffic on its wheels (a rewind).
  clear() {
    this.stop();
    for (const c of this.traffic.cars) { c.body = null; c.wild = false; }
  }

  // Before each step of the rules. (Vehicle.reset takes the tumble away, so a reset, a fast travel
  // or a safehouse's way back onto the road ends the crash.)
  before() {
    const v = this.vehicle;
    this.vx = v.vx; this.vz = v.vz; this.from = v.z;
    if (this.body ? !v.tumble || Math.abs(v.z - this.z) > 15 : v.tumble) this.stop();
  }

  // What has just happened to the car's speed is not to throw it; or only this much of it (dvx, dvz).
  forgive(dvx, dvz) {
    if (dvx === undefined) { this.vx = this.vehicle.vx; this.vz = this.vehicle.vz; } else { this.vx += dvx; this.vz += dvz; }
  }

  // A step of the thrown car, in place of the Vehicle's own.
  step(dt) {
    const b = this.body, v = this.vehicle;
    b.step(dt, v.road.wallOffset);
    if (b.hit) this._felt(b.hit);
    const roof = b.scraping && b.wheels < 3, travel = Math.hypot(b.vx, b.vz);
    if (roof) {
      this.scrape -= dt;
      if (this.scrape <= 0 && travel > 5) { this.scrape = 0.07; if (this.o.slide) this.o.slide(b); }
    }
    v.throttle = 0; v.braking = 0; v.nitroActive = false;
    v.rpm += (0.12 - v.rpm) * Math.min(1, 2 * dt);
    v.knock = 0;
    v.steer -= v.steer * Math.min(1, 6 * dt);
    v.steerAngle -= v.steerAngle * Math.min(1, 6 * dt);
    v.scrape += ((roof ? clamp(travel / 12, 0, 1) : 0) - v.scrape) * Math.min(1, 12 * dt);      // the sound of it (audio.js)
    v.wallSide = 0; v.wallTime = 0;
    v.damage.step(dt);
    if (!Number.isFinite(b.x + b.y + b.z + b.qw + b.vx + b.vz)) {      // it should not happen
      this.stop();
      v.reset(this.z, 2, 0);
      return;
    }
    this._write();
    if (travel > 3 && b.vz > 0) this.view = Math.atan2(b.vx, b.vz) * 0.6;
  }

  // The thrown car, to the player's Vehicle.
  _write() {
    const b = this.body, v = this.vehicle, road = v.road;
    const h = road.heading(b.z), s = Math.sin(h), c = Math.cos(h);
    v.z = b.z;
    v.x = road.centerX(b.z) + b.x;
    v.y = road.height(b.z);
    v.lat = b.x;
    v.vx = s * b.vz + c * b.vx; v.vz = c * b.vz - s * b.vx;
    const rel = b.yaw();
    v.yaw = h + rel; v.yawRate = b.wy;
    v.speed = Math.hypot(v.vx, v.vz);
    const sy = Math.sin(v.yaw), cy = Math.cos(v.yaw);
    v.vf = v.vx * sy + v.vz * cy; v.vl = v.vx * cy - v.vz * sy;
    v.slipAngle = 0; v.accelLat = 0; v.accelLong = 0; v.spun = 0;
    v.slide = b.wheels >= 3 && b.up() > 0.45 && Math.abs(v.vl) > 3 ? Math.min(1, Math.abs(v.vl) / 9) : 0;
    v.holdRel = null;
    const t = this.tumble;
    t.pitch = b.pitch(); t.roll = b.roll(); t.up = b.y - b.com; t.rel = rel;
    v.tumble = t;
    this.lat = b.x; this.z = b.z;
    this.along = b.vz; this.across = b.vx;
  }

  // A part of the thrown car strikes the road or a wall: noise, dust, and a little more damage.
  _felt(hit) {
    const k = clamp((hit.speed - 2) / 13, 0, 1), b = this.body;
    if (this.o.felt) this.o.felt(hit, b, k);
    if (hit.wheel || k < 0.04) return;
    const d = this.vehicle.damage;
    const endOn = Math.abs(hit.pz) / d.L > Math.abs(hit.px) / d.W * 0.62;
    const zone = endOn ? (hit.pz > 0 ? 'front' : 'rear') : (hit.px > 0 ? 'left' : 'right');
    const more = Math.min(this.worn, k * 0.14);
    this.worn -= more;
    d.add(zone, more);
    d.parts(hit.px, hit.pz, clamp(hit.px / d.W * 2, -1, 1), clamp(hit.pz / d.L * 2, -1, 1), zone === 'front' ? k : 0, zone === 'rear' ? k : 0);
    d.calc();
    d.version++;
    d.push({ type: 'hit', px: hit.px, py: hit.py + b.com, pz: hit.pz, nx: hit.nx, ny: hit.ny, nz: hit.nz, amount: 0.15 + 0.85 * k, soft: true });
  }

  // Throw the player's car. dAlong, dAcross: what the blow did to its velocity.
  _throw(dAlong, dAcross) {
    const v = this.vehicle, road = v.road, rnd = this.random;
    const h = road.heading(v.z), s = Math.sin(h), c = Math.cos(h), rel = v.yaw - h;
    const b = new Wreck(v.length, v.width, v.height, v.wheelbase, v.x - road.centerX(v.z), v.z, rel);
    b.vx = v.vx * c - v.vz * s; b.vz = v.vx * s + v.vz * c;
    const dv = Math.hypot(dAlong, dAcross);
    const k = 0.35 + 0.65 * clamp((dv - CRASH.hard) / (CRASH.hardest - CRASH.hard), 0, 1);
    const x = clamp((dv - CRASH.hardest) / CRASH.wilder, 0, 1);
    // the way the blow pushed it, in its own frame
    const nx = (dAcross * Math.cos(rel) - dAlong * Math.sin(rel)) / dv, nz = (dAlong * Math.cos(rel) + dAcross * Math.sin(rel)) / dv;
    b.spin(0, v.yawRate * 1.5, 0);
    // stopped short, its tail lifts; struck from behind, its nose does; pushed sideways, it trips
    b.spin(
      (nz < 0 ? 1 : 0.45) * -nz * (0.5 + 2.6 * k + 0.8 * x) * (0.6 + 0.8 * rnd()),
      (rnd() - 0.5) * 2 * k,
      -nx * (0.9 + 2.6 * k) * (0.6 + 0.8 * rnd()) + (rnd() - 0.5) * (0.7 + 2.6 * k + 3 * x),
    );
    b.vy = 0.6 + (0.6 + 3 * k) * rnd() + 2.2 * x;
    b.grip = 0.9 + 1.3 * k * rnd();
    this.body = b;
    this.worn = 0.12 + 0.2 * k;
    this.scrape = 0;
    this.view = 0;
    this._write();
  }

  // Throw a car of the traffic. dv: m/s the blow knocked into it. from: 1 if it was struck from
  // behind, -1 from in front, 0 from the side. side: 1 if it was pushed left, -1 right.
  _throwCar(c, dv, from, side) {
    const rnd = this.random, k = clamp((dv - CRASH.thrown) / 18, 0, 1);
    const b = new Wreck(c.length, c.width, c.height, c.length * 0.6, c.lat, c.z, c.yaw);
    b.vx = c.vlat; b.vz = c.v;
    b.vy = 0.5 + (0.8 + 3.2 * k) * rnd();
    b.spin(
      from * (0.7 + 2.8 * k) * (0.4 + 0.9 * rnd()),
      c.yawRate * 1.2,
      -side * (from === 0 ? 1.4 + 2 * k : (0.4 + 2.2 * k) * rnd()),
    );
    b.grip = 0.9 + 1.1 * rnd();
    c.body = b; c.state = 1; c.hitAge = 0; c.wild = true;
    c.sv = c.v; c.svlat = c.vlat; c.sz = c.z; c.slat = c.lat;
  }

  // After each step of the rules. hit: what the player's car ran into (Traffic.collide), if
  // anything. Returns 'thrown' as a crash begins, 'up' as it ends on its wheels, 'over' as it ends
  // any other way (the game then puts the car back on the road), else null.
  after(dt, hit) {
    const v = this.vehicle, road = v.road, b = this.body;
    this.wait -= dt;
    const h = road.heading(v.z), s = Math.sin(h), c = Math.cos(h), rnd = this.random;
    if (b && v.tumble) {
      // what the others have done to it
      const dz = v.vx * s + v.vz * c - this.along, dx = v.vx * c - v.vz * s - this.across, d = Math.abs(dz) + Math.abs(dx);
      b.z += v.z - this.z;
      b.x += v.x - road.centerX(v.z) - this.lat;
      b.vz += dz; b.vx += dx;
      if (d > 2) {
        b.vy += 0.05 * d;
        b.spin((rnd() - 0.3) * 0.08 * Math.abs(dz), (rnd() - 0.5) * 0.15 * Math.abs(dz), (rnd() - 0.5) * 0.12 * Math.abs(dz));
      }
      if (hit) this._struck(hit, Math.hypot(dz, dx));
      if (b.t > CRASH.least) {
        const up = b.stood > 0.12;
        if (up || b.still > 0.5 || b.t > CRASH.longest) {
          this.stop();
          this.wait = CRASH.again;
          if (!up) return 'over';
          v.yawRate = clamp(b.wy, -1.6, 1.6);
          v.knock = 0.4;
          v.reversing = false;
          return 'up';
        }
      }
      return null;
    }
    const dvx = v.vx - this.vx, dvz = v.vz - this.vz, dv = Math.hypot(dvx, dvz);
    if (dv < 3 || Math.abs(v.z - this.from) > 5) return null;
    if (this.o.can && !this.o.can()) return null;
    if (hit) this._struck(hit, dv);
    if (!this.throws || dv < CRASH.hard || this.wait > 0) return null;
    // not off the highway: a wall in the lot, on the ramp, in a safehouse's exit or its garage
    const lat = v.x - road.centerX(v.z);
    if (Math.abs(lat) > road.wallOffset || (v.entry && v.entry.active(v.z) && lat < -road.wallOffset + 0.5)) return null;
    this._throw(dvx * s + dvz * c, dvx * c - dvz * s);
    return 'thrown';
  }

  // The player has run into something. dv: how much it changed their own speed. Only a car of the
  // traffic is thrown for it (a police car and a rival are Vehicles, which have no `state`).
  _struck(hit, dv) {
    const car = hit.car;
    if (!this.throws || hit.unit || car.state === undefined || car.body) return;
    const blow = dv * this.vehicle.stats.mass / car.mass;
    if (blow < CRASH.thrown) return;
    this._throwCar(car, blow, hit.kind === 'side' ? 0 : hit.dz > 0 ? 1 : -1, car.lat > this.vehicle.lat ? 1 : -1);
  }

  // A step of a car of the traffic that has been hit.
  carried(c, dt) {
    const b = c.body;
    if (!b) this.plain(c, dt);
    else {
      c.hitAge += dt;
      // what others have done to it
      b.vz += c.v - c.sv; b.vx += c.vlat - c.svlat;
      b.z += c.z - c.sz; b.x += c.lat - c.slat;
      if (b.still < 1.5) {
        b.step(dt, this.traffic.road.wallOffset);
        const hit = b.hit;
        if (hit) {
          const k = clamp((hit.speed - 2) / 13, 0, 1);
          if (this.o.carFelt) this.o.carFelt(c, hit, k);
          if (!hit.wheel) {
            const end = Math.abs(hit.pz) > c.length * 0.3 ? (hit.pz > 0 ? 'crushF' : 'crushR') : 'crushS';
            c[end] = Math.min(1, c[end] + k * 0.35);
            c.dmg = Math.min(1, Math.max(c.dmg, Math.max(c.crushF, c.crushR, c.crushS) * 0.8 + 0.1));
          }
        }
        if (!Number.isFinite(b.x + b.y + b.z + b.qw + b.vx + b.vz)) { c.body = null; c.v = 0; c.vlat = 0; c.yawRate = 0; c.z = c.sz; c.lat = c.slat; c.yaw = 0; return; }
      } else { b.vx = 0; b.vy = 0; b.vz = 0; }
      c.z = b.z; c.lat = b.x;
      c.v = Math.max(0, b.vz); c.vlat = b.vx;
      c.yaw = b.yaw(); c.yawRate = b.wy;
      c.sv = c.v; c.svlat = c.vlat; c.sz = c.z; c.slat = c.lat;
    }
    if (c.wild && (c.v > 2.5 || Math.abs(c.vlat) > 2.5)) this._pile(c);
  }

  // A thrown car of the traffic (or one that such a car knocked) runs into another.
  _pile(c) {
    const T = this.traffic;
    if (c.body && c.body.y - c.body.com > CRASH.high) return;
    for (const o of T.cars) {
      const dz = o.z - c.z, reach = (c.length + o.length) / 2;
      if (o === c || Math.abs(dz) > reach) continue;
      const dlat = o.lat - c.lat;
      if (Math.abs(dlat) > (c.width + o.width) / 2 || (o.body && o.body.y - o.body.com > CRASH.high)) continue;
      const dir = dz > 0 ? 1 : -1, closing = (c.v - o.v) * dir, over = Math.min(reach - Math.abs(dz), 0.2);
      const share = o.mass / (c.mass + o.mass);
      c.z -= dir * over * share;
      o.z += dir * over * (1 - share);
      if (closing < 1) continue;
      const dc = -1.1 * closing * dir * share, d = 1.1 * closing * dir * (1 - share);
      c.v = Math.max(0, c.v + dc); o.v = Math.max(0, o.v + d);
      T.damageCar(c, Math.abs(dc), dir > 0 ? 'front' : 'rear');
      T.damageCar(o, Math.abs(d), dir > 0 ? 'rear' : 'front');
      o.scored = true;                     // no near-miss money for a car that was touched
      o.wild = true;
      const side = dlat >= 0 ? 1 : -1;
      o.vlat += side * Math.min(3, Math.abs(d) * 0.15);
      o.yawRate = -side * dir * Math.min(2.4, 0.2 + Math.abs(d) * 0.1);
      if (o.state === 0) { o.state = 1; o.hitAge = 0; }
      if (Math.abs(d) > CRASH.thrown && !o.body) this._throwCar(o, Math.abs(d), dir, side);
      if (this.o.pile) this.o.pile(o, clamp(closing / 22, 0.1, 1));
    }
  }
}
