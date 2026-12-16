// Crash damage for one car: the player's, a rival's or a police car's (any Vehicle owns one,
// vehicle.damage). Plain numbers, no three.js and no DOM, like vehicle.js: the same rules can
// run on a server. Added 2026-11-21; the research and the design are in
// _vault-work/highway-swerve-heat/crash-RESEARCH.md, every number in data.js DAMAGE and REPAIR.
//
// Zones run 0 (as new) to 1 (destroyed): the body's front, rear, left and right, the engine,
// and the four wheels with their suspension (fl, fr, rl, rr). An impact comes in car space
// (x to the car's left, z forward, metres from its centre) with the direction it pushes the
// car and the car's own change of speed (delta-v, m/s). The zone the push lands on takes the
// most; the neighbouring side takes a share by how far off-centre the contact is; a wheel by
// how near the contact is to it. The engine sits behind the front (behind the rear for the
// rear- and mid-engined cars, DAMAGE.rearEngine) and takes damage once the crumple zone in
// front of it has started to go.
//
// What the car loses (factors()): engine power and top speed, grip and a pull toward a bent
// wheel's side, drag from a crushed nose; a wreck limps. Engine damage climbs a ladder: light
// smoke, thick smoke, fire, and a fire eats the engine until the car is a wreck.
//
// `events` is a queue the renderer drains (cars.js PlayerCar.syncDamage): { type: 'hit', px,
// pz, nx, nz, amount } for a dent, { type: 'part', id, px, py, pz } for a part coming off,
// { type: 'lamp', id } for a lamp broken. It never holds more than 32.
import { DAMAGE, REPAIR } from './data.js';

export const ZONES = ['front', 'rear', 'left', 'right', 'engine', 'fl', 'fr', 'rl', 'rr'];
export const WHEELS = ['fl', 'fr', 'rl', 'rr'];

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

// Damage one impact does to the zone it lands on, from the car's delta-v (m/s).
export function impactAmount(dv) {
  const d = dv - DAMAGE.dv0;
  return d <= 0 ? 0 : Math.min(1.4, Math.pow(d / DAMAGE.dvFull, DAMAGE.pow));
}

// 0 none, 1 light, 2 moderate, 3 severe, 4 destroyed (the HUD's colours).
export function band(v) {
  const b = DAMAGE.bands;
  return v >= b[3] ? 4 : v >= b[2] ? 3 : v >= b[1] ? 2 : v >= b[0] ? 1 : 0;
}

// The price of a repair for car (a data.js CARS entry) at this overall damage (0..1).
export function repairCost(car, overall) {
  if (!(overall >= REPAIR.min)) return 0;
  const price = car && car.price > 0 ? car.price : 0;
  const raw = REPAIR.base + clamp(overall, 0, 1) * (REPAIR.floor + price * REPAIR.share);
  return Math.round(raw / REPAIR.round) * REPAIR.round;
}

export class Damage {
  constructor() {
    this.events = [];
    this.version = 0;          // bumped on every change: the HUD and the body redraw only then
    this.rearEngine = false;
    this.bike = false;
    this.L = 4.4; this.W = 1.85; this.wheelbase = 2.6;
    this.f = { power: 1, top: 1, drag: 1, grip: 1, pull: 0, limp: false };
    this.reset();
  }

  // car: a data.js CARS entry (or null); the body's length, width and wheelbase in metres.
  setCar(car, length, width, wheelbase) {
    this.rearEngine = !!car && DAMAGE.rearEngine.includes(car.id);
    this.bike = !!(car && car.bike);
    this.L = length || 4.4; this.W = width || 1.85; this.wheelbase = wheelbase || 2.6;
  }

  reset() {
    this.resets = (this.resets || 0) + 1;      // the renderer repairs the body when this moves
    for (const z of ZONES) this[z] = 0;
    this.lost = {};            // parts that have come off, by id
    this.glass = 0;            // 0 clear .. 1 shattered
    this.overall = 0;
    this.events.length = 0;
    this.calc();
    this.version++;
  }

  get stage() { const e = this.engine; return e >= DAMAGE.fire ? 3 : e >= DAMAGE.thick ? 2 : e >= DAMAGE.smoke ? 1 : 0; }
  get onFire() { return this.engine >= DAMAGE.fire; }
  get wrecked() { return this.f.limp; }

  // One impact. (px, pz): the contact in car space; (nx, nz): the unit push on the car;
  // dv: the car's delta-v in m/s; swipe: a flank-to-flank rub (does DAMAGE.swipe as much).
  // Returns the damage done to the zone hit (0..1.4).
  hit(px, pz, nx, nz, dv, swipe = false) {
    if (!(dv > 0) || !Number.isFinite(px + pz + nx + nz)) return 0;
    const a = impactAmount(dv) * (swipe ? DAMAGE.swipe : 1);
    if (a <= 0) return 0;
    const L = this.L, W = this.W;
    const n = Math.abs(nx) + Math.abs(nz) || 1;
    // which faces the push lands on: pushed back = hit in the front, pushed right = hit on the left
    const wF = Math.max(0, -nz) / n, wR = Math.max(0, nz) / n, wLe = Math.max(0, -nx) / n, wRi = Math.max(0, nx) / n;
    const ex = clamp(px / (W / 2), -1, 1), ez = clamp(pz / (L / 2), -1, 1);
    const endOn = wF + wR, sideOn = wLe + wRi;
    const crushFront = this.front, crushRear = this.rear;
    this.add('front', a * (wF + 0.4 * sideOn * Math.max(0, ez) ** 2));
    this.add('rear', a * (wR + 0.4 * sideOn * Math.max(0, -ez) ** 2));
    this.add('left', a * (wLe + 0.4 * endOn * Math.max(0, ex) ** 2));
    this.add('right', a * (wRi + 0.4 * endOn * Math.max(0, -ex) ** 2));
    // wheels and suspension: by the contact's distance from each hub
    const hx = W / 2 * 0.86, hz = this.wheelbase / 2;
    for (let i = 0; i < 4; i++) {
      const wx = i % 2 === 0 ? hx : -hx, wz = i < 2 ? hz : -hz;
      const d = Math.hypot(px - wx, pz - wz);
      const k = Math.max(0, 1 - d / 1.6);
      if (k > 0) this.add(WHEELS[i], a * 0.9 * k * k);
    }
    // the engine, behind its crumple zone; a small share of any hard knock reaches it
    const wEng = this.rearEngine ? wR : wF, crush = this.rearEngine ? crushRear : crushFront;
    this.add('engine', a * (wEng * (0.25 + 0.75 * Math.min(1, crush / 0.4)) * 0.95 + 0.06));
    this.parts(px, pz, ex, ez, wF, wR);
    this.calc();
    this.version++;
    this.push({ type: 'hit', px, pz, nx, nz, amount: a, swipe });
    return a;
  }

  // Grinding along a barrier: side +1 the car's left, -1 its right; scrape 0..1.
  grind(side, scrape, dt) {
    if (!(scrape > 0.05)) return;
    this.add(side > 0 ? 'left' : 'right', DAMAGE.grind * scrape * dt);
    this.calc();
    this.version++;
  }

  // Once per physics step: a fire keeps eating the engine.
  step(dt) {
    if (this.engine >= DAMAGE.fire && this.engine < 1) {
      this.engine = Math.min(1, this.engine + DAMAGE.burn * dt);
      this.calc();
      this.version++;
    }
  }

  add(zone, v) { if (v > 0) this[zone] = Math.min(1, this[zone] + v); }

  push(e) { if (this.events.length >= 32) this.events.shift(); this.events.push(e); }

  // Parts that come off, lamps that break, glass that cracks.
  parts(px, pz, ex, ez, wF, wR) {
    const L = this.L, W = this.W, lost = this.lost;
    const off = (id, x, y, z) => { if (lost[id]) return; lost[id] = true; this.push({ type: 'part', id, px: x, py: y, pz: z }); };
    if (!this.bike) {
      if (this.left >= 0.22) off('mirror_l', W / 2 + 0.08, 0.95, L * 0.12);
      if (this.right >= 0.22) off('mirror_r', -W / 2 - 0.08, 0.95, L * 0.12);
      if (this.front >= 0.35) off('plate_f', 0, 0.4, L / 2);
      if (this.rear >= 0.35) off('plate_r', 0, 0.5, -L / 2);
      if (this.front >= 0.55) off('bumper_f', ex * W * 0.25, 0.4, L / 2);
      if (this.rear >= 0.55) off('bumper_r', ex * W * 0.25, 0.45, -L / 2);
      if (this.front >= 0.82) off('bonnet', 0, 0.85, L * 0.32);
      if (this.rear >= 0.85) off('bootlid', 0, 0.9, -L * 0.36);
      for (let i = 0; i < 4; i++) if (this[WHEELS[i]] >= 0.55) off('trim_' + WHEELS[i], (i % 2 === 0 ? 1 : -1) * W / 2, 0.33, (i < 2 ? 1 : -1) * this.wheelbase / 2);
    }
    // lamps: a corner's lamp goes when that end is crushed and the hit was on that corner,
    // or the corner's wheel is badly hit
    const lamp = (id, end, endHit, sideOk, wheel) => {
      if (lost[id]) return;
      if ((end >= 0.3 && endHit > 0.3 && sideOk) || wheel >= 0.45) { lost[id] = true; this.push({ type: 'lamp', id }); }
    };
    lamp('lamp_fl', this.front, wF, ex > -0.3, this.fl);
    lamp('lamp_fr', this.front, wF, ex < 0.3, this.fr);
    lamp('lamp_rl', this.rear, wR, ex > -0.3, this.rl);
    lamp('lamp_rr', this.rear, wR, ex < 0.3, this.rr);
    const body = Math.max(this.front, this.rear, this.left, this.right);
    this.glass = clamp((body - 0.35) / 0.5, 0, 1);
  }

  // Overall damage and what it does to the car's driving.
  calc() {
    const body = Math.max(this.front, this.rear, this.left, this.right);
    const bodyAvg = (this.front + this.rear + this.left + this.right) / 4;
    const wAvg = (this.fl + this.fr + this.rl + this.rr) / 4;
    const wMax = Math.max(this.fl, this.fr, this.rl, this.rr);
    this.overall = clamp(0.4 * this.engine + 0.25 * body + 0.15 * bodyAvg + 0.2 * wMax, 0, 1);
    const D = DAMAGE, f = this.f, nose = this.rearEngine ? this.front : Math.max(this.front, 0);
    f.power = 1 - D.power * Math.pow(this.engine, 1.3);
    f.top = 1 - D.top * this.engine - D.frontTop * nose;
    f.drag = 1 + D.frontDrag * this.front;
    f.grip = 1 - D.grip * wAvg;
    f.pull = D.pull * ((this.fl - this.fr) + 0.5 * (this.rl - this.rr));     // + turns left
    f.limp = this.engine >= 0.999 || this.overall >= D.wreck;
    if (f.limp) { f.power = Math.min(f.power, D.limpPower); f.top = Math.min(f.top, D.limpTop); }
    return f;
  }

  factors() { return this.f; }

  // Everything the HUD shows: zones, overall, the engine's stage.
  view() {
    const v = this._view || (this._view = {});      // one object, refilled: it is read every frame
    v.overall = this.overall; v.stage = this.stage; v.limp = this.f.limp; v.version = this.version;
    for (const z of ZONES) v[z] = this[z];
    return v;
  }

  cost(car) { return repairCost(car, this.overall); }
}
