// Player car physics. No three.js: plain numbers in, plain numbers out, so the
// same step can run for a remote player or on a server later.
//
// Frame: Y up, road runs toward +Z, +X is the driver's left. `yaw` is the
// car's rotation about Y (0 faces +Z, positive turns left). Velocity is kept
// in world space and split into forward and sideways parts each step: the
// tires can only push sideways with a limited force, and that limit is what
// makes the car slide.
//
// A closed circuit (the oval) is driven in "track space": the same straight
// channel, with the venue reporting how the real track bends (curvature) and
// tilts (banking). The bend is applied here as a rotation of the car and its
// velocity against the track, so holding a line through a turn takes real
// steering and real grip.
import { carStats } from './data.js';
import { Damage } from './damage.js';

const G = 9.81;
const MAX_STEER = 0.65;        // road-wheel lock, about 37 degrees at parking speed
// Cutting up through traffic (owner, 2026-12-11: "turning is still too slow at high speeds, you can
// barely cut up"). Real tyres hold about 1 g, so a lane change took 1.35 s at any speed. Above
// `from` m/s the cornering grip grows by up to `add` g, but never past `cap` g in all (not with the
// handbrake on, so drifts are as they were), and the car answers the wheel quicker: the steering
// keys turn it in `keys` times as fast and the body follows `answer` times as fast. On the highway
// only: the circuits (a road with curvature: the oval, the time-trial tracks) keep real grip, so
// their medal times and braking points stand. (Measured 2026-12-11: a x1.7 lift gave street cars
// 1.6 to 1.75 g and the fastest 2.6 to 2.9 g, race-car grip; a capped lift keeps street cars at 1.3 to
// 1.45 g and the fastest at 1.9 g, for lane changes only 0.03 to 0.1 s slower: Kestrel 1.19 s.)
export const TURN = { add: 0.4, cap: 1.9, keys: 1.4, answer: 1.6, from: 12, full: 38 };
function turnT(speed, road) { if (road && road.curvature) return 0; const t = Math.min(1, Math.max(0, (speed - TURN.from) / (TURN.full - TURN.from))); return t * t * (3 - 2 * t); }
// The highway's lift as a multiplier of a car's own cornering grip cg: up to +add g, never past cap g.
export function turnGrip(speed, road, cg = 1) { const lift = Math.max(0, Math.min(TURN.add, TURN.cap - cg)); return 1 + (lift / cg) * turnT(speed, road); }
const ARCADE = 1.7;            // drive force and drag scaled together: same top speed, reached sooner
// Brakes get a smaller arcade lift than the engine (owner, 2026-12-07): the cars' rated brake g
// is real-world, which felt weak next to 1.7x acceleration. 1.2x, capped by grip a little higher.
const BRAKE_ARCADE = 1.2;
export function brakeG(s) { return Math.min(s.brake * BRAKE_ARCADE, s.grip * 1.35); }
const GEAR_TOPS = [0.19, 0.32, 0.47, 0.63, 0.81, 1.03];   // each gear's redline as a fraction of top speed
const IDLE = 0.12;
const DRIVE_FRACTION = { AWD: 1.0, RWD: 0.66, FWD: 0.58 };  // share of grip available to the driven wheels

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
// Crashes (2026-11-21): the share of a contact's yaw impulse, (r x J) / I, that survives the
// tyres' grip and the contact being a patch rather than a point. A swipe spins far less.
const SPIN = 0.35, SPIN_SWIPE = 0.15;

export class Vehicle {
  constructor(road) {
    this.road = road;
    this.surface = 1;          // grip of the road surface: 1 dry, lower in the wet (set by the game)
    this.events = [];          // drained by the game each frame: { type: 'wall' | 'shift', ... }
    // Optional: the garage, lot and on-ramp at the start of a free drive (route.js
    // EntryPhysics): on its stretch it supplies the walls, the surface's height and its grade.
    this.entry = null;
    this.damage = new Damage();    // crash damage by zone (damage.js); kept through reset(), cleared by damage.reset()
    this.configure(null, {}, null);
    this.reset(0, 2);
  }

  // car: an entry from data.js CARS. dims: the model's manifest entry.
  configure(car, up, dims) {
    this.stats = car ? carStats(car, up) : {
      power: 150, mass: 1300, grip: 1, cornerGrip: 1.06, steerResponse: 1, brake: 1, drag: 0.9, topSpeed: 62, drive: 'RWD',
    };
    this.length = dims ? dims.length : 4.4;
    this.width = dims ? dims.width - 0.16 : 1.85;      // manifest width includes the mirrors
    this.height = dims ? dims.height : 1.3;
    this.wheelbase = dims ? dims.wheelbase : 2.6;
    this.topSpeed = this.stats.topSpeed;
    this.nitroSize = this.stats.nitro || 0;     // 0: no bottle fitted
    if (this.manual === undefined) this.manual = false;   // true: the driver shifts (shiftUp / shiftDown)
    this.damage.setCar(car, this.length, this.width, this.wheelbase);
  }

  // Manual gearbox. A downshift that would over-rev the engine is refused.
  shiftUp() {
    if (!this.manual || this.reversing || this.gear >= GEAR_TOPS.length) return false;
    this.gear++; this.shiftTimer = 0.14; this.events.push({ type: 'shift', up: true });
    return true;
  }
  shiftDown() {
    if (!this.manual || this.reversing || this.gear <= 1) return false;
    if (Math.abs(this.vf) > this.topSpeed * GEAR_TOPS[this.gear - 2] * 1.04) return false;
    this.gear--; this.shiftTimer = 0.1; this.events.push({ type: 'shift', up: false });
    return true;
  }

  reset(z, lane, speed = 0) {
    const r = this.road;
    this.z = z;
    this.x = r.centerX(z) + r.laneOffset(lane);
    this.y = r.height(z);
    this.yaw = r.heading(z);
    this.vx = Math.sin(this.yaw) * speed;
    this.vz = Math.cos(this.yaw) * speed;
    this.yawRate = 0;
    this.holdRel = null;       // hands off: the angle to the road the car keeps, radians
    this.steer = 0;            // smoothed steering input, -1..1
    this.steerAngle = 0;       // front wheel angle, radians, for the visuals
    this.lock = MAX_STEER;
    this.gear = 1;
    this.rpm = IDLE;
    this.shiftTimer = 0;
    this.throttle = 0;
    this.braking = 0;
    this.boost = 0;
    this.slide = 0;            // 0 gripping .. 1 fully sideways
    this.scrape = 0;           // 0..1 grinding along a barrier
    this.wallSide = 0;         // -1 right wall, +1 left wall, 0 none
    this.wallTime = 0;         // seconds of continuous barrier contact
    this.slipAngle = 0;        // radians between heading and travel
    this.speed = speed;        // |velocity|, m/s
    this.vf = speed;           // forward speed, negative in reverse
    this.vl = 0;
    this.lat = r.laneOffset(lane);
    this.accelLong = 0;        // m/s^2, for body pitch
    this.accelLat = 0;         // m/s^2, for body roll
    this.spun = 0;             // radians turned relative to travel since the slide began
    this.reversing = false;
    this.nitro = this.nitroSize > 0 ? 1 : 0;    // bottle charge, 0..1
    this.nitroActive = false;
    this.knock = 0;            // seconds left of a hard knock: steering and the tyres have little say (crash())
    this.tumble = null;        // thrown by a hard crash (crash.js): { pitch, roll, up, rel }; null while it drives
    this.events.length = 0;
  }

  // Fixed-step update. input: { throttle, brake, steer (+1 left), handbrake, analogSteer }.
  step(dt, input) {
    const r = this.road, s = this.stats;
    // Crash damage (damage.js): less power and top speed, less grip, a pull toward a bent
    // wheel, drag from a crushed nose; a fire keeps eating the engine.
    this.damage.step(dt);
    const dmg = this.damage.f;
    const knocked = this.knock > 0 ? Math.min(1, this.knock / 0.35) : 0;
    if (this.knock > 0) this.knock = Math.max(0, this.knock - dt);
    const sin = Math.sin(this.yaw), cos = Math.cos(this.yaw);
    // forward f = (sin, cos), left l = (cos, -sin)
    let vf = this.vx * sin + this.vz * cos;
    let vl = this.vx * cos - this.vz * sin;
    const speed = Math.hypot(vf, vl);
    let absVf = Math.abs(vf);

    // --- pedals. Brake reverses once stopped; throttle then acts as the brake.
    let throttle = input.throttle, brake = input.brake;
    if (this.reversing) {
      if (vf > -0.5 && input.throttle > 0.1 && input.brake < 0.1) this.reversing = false;
    } else if (vf < 1 && input.brake > 0.1 && input.throttle < 0.1) {
      this.reversing = true;
    }
    if (this.reversing) { const t = throttle; throttle = brake; brake = t; }
    this.throttle = throttle;
    this.braking = brake;

    // --- steering. Keys ramp in and snap back; a stick is followed directly.
    const target = clamp(input.steer, -1, 1);
    if (input.analogSteer) {
      this.steer += (target - this.steer) * Math.min(1, 14 * s.steerResponse * dt);
    } else {
      const returning = target === 0 || target * this.steer < 0;
      const rate = (returning ? 10 : 7 + 2.5 * clamp(1 - speed / 60, 0, 1)) * s.steerResponse * (1 + (TURN.keys - 1) * turnT(speed, r));
      const d = target - this.steer;
      this.steer += clamp(d, -rate * dt, rate * dt);
    }

    // Nitrous: more shove while held, until the bottle is empty. It refills
    // slowly on its own; the game tops it up for every scoring move.
    const wasActive = this.nitroActive;
    this.nitroActive = this.nitroSize > 0 && !!input.nitro && this.nitro > 0 && throttle > 0.5 && !this.reversing && (wasActive || this.nitro > 0.12);
    if (this.nitroActive) {
      this.nitro = Math.max(0, this.nitro - dt / (3.2 + this.nitroSize));
      if (!wasActive) this.events.push({ type: 'nitro' });
    } else if (this.nitroSize > 0) {
      this.nitro = Math.min(1, this.nitro + dt / 30);
    }
    const shove = this.nitroActive ? 1.28 + 0.2 * this.nitroSize : 1;

    const hand = !!input.handbrake && speed > 3;
    let mu = s.cornerGrip * this.surface * dmg.grip * (hand ? 1 : turnGrip(speed, r, s.cornerGrip));
    // Use the physical wheel lock at low speed. At speed, limit the requested
    // turn by tire grip and banking: tan(steer) = wheelbase / turn radius.
    const bankG = r.banking ? G * Math.sin(r.banking(this.z)) : 0;
    const lockAngle = Math.min(MAX_STEER, Math.atan2((1.05 * mu * G + bankG) * this.wheelbase, speed * speed + 1));
    this.lock = lockAngle;      // radians at full steering input, for drivers that steer by angle
    this.steerAngle = this.steer * lockAngle;
    const sliding = Math.abs(this.slipAngle) > 0.14 && speed > 8;
    let yawTarget = (vf * Math.tan(this.steerAngle)) / this.wheelbase;
    let yawResponse = 10 * s.steerResponse * (1 + (TURN.answer - 1) * turnT(speed, r));
    let align = 3.2;
    if (hand) { mu *= 0.42; yawTarget *= 2.3; yawResponse = 5; align = 0.35; }
    else if (sliding) {
      // Countersteer has real authority mid-slide, and throttle on a driven
      // rear axle holds the slide open.
      yawTarget *= 1.7; yawResponse = 5.5;
      if (s.drive !== 'FWD') { mu *= 1 - 0.38 * throttle; align *= 1 - 0.6 * throttle; }
    }
    // Hands off the wheel, the car stops turning: it keeps the angle to the road
    // it had when the key came up (holdRel) and follows the road's bends, so a
    // curve does not carry it into the barrier. It is not pulled back parallel;
    // letting go of a turn key must not steer the car the other way. Not on the
    // entry stretch, where the lot and ramp are driven at any angle.
    let holding = false;
    if (!r.curvature && !knocked && !this.entry?.active(this.z) && Math.abs(target) < 0.05 && Math.abs(this.steer) < 0.25 && !hand && !sliding && vf > 6) {
      const h = r.heading(this.z);
      const rel = Math.atan2(Math.sin(this.yaw - h), Math.cos(this.yaw - h));
      if (Math.abs(rel) < 0.6) {
        const bend = (r.heading(this.z + 6) - h) / 6 * vf;
        // where the turn still under way coasts to as the yaw rate settles
        if (this.holdRel === null) this.holdRel = rel + (this.yawRate - bend) / yawResponse;
        const maxRate = (0.9 * mu * G) / speed;
        yawTarget = clamp(bend - (rel - this.holdRel) * 2.8, -maxRate, maxRate);
        holding = true;
      }
    }
    if (!holding) this.holdRel = null;
    // A bent wheel pulls the car toward its side, more with speed.
    if (dmg.pull !== 0) yawTarget += dmg.pull * clamp(absVf / 20, 0, 1) * (vf >= 0 ? 1 : -1);
    // Knocked by a crash: the spin it gave the car dies away slowly, not at the steering's rate.
    if (knocked) { yawResponse *= 1 - 0.75 * knocked; align *= 1 - 0.6 * knocked; }
    this.yawRate += (yawTarget - this.yawRate) * Math.min(1, yawResponse * dt);
    // Self-aligning: the car wants to point where it is going.
    if (speed > 2) this.yawRate += this.slipAngle * align * dt * (vf >= 0 ? 1 : -1);
    this.yaw += this.yawRate * dt;

    // The body has turned; the velocity has not. Split it again against the
    // new heading, so a turn shows up as sideways speed for the tires to fight.
    const sin2 = Math.sin(this.yaw), cos2 = Math.cos(this.yaw);
    vf = this.vx * sin2 + this.vz * cos2;
    vl = this.vx * cos2 - this.vz * sin2;
    absVf = Math.abs(vf);

    // --- sideways: tires cancel sideways speed, up to their grip.
    const latLimit = mu * G * (1 - 0.3 * knocked);
    const latAcc = clamp(-vl * 18, -latLimit, latLimit);
    vl += latAcc * dt;

    // --- forward: engine, brakes, drag, slope.
    const gearTop = this.topSpeed * GEAR_TOPS[this.gear - 1];
    const governed = absVf > this.topSpeed * dmg.top;        // a damaged engine will not run past this
    let rpm = clamp(absVf / gearTop, IDLE, 1.05);
    let drive = 0;
    if (this.shiftTimer > 0) this.shiftTimer -= dt;
    if (this.reversing) {
      if (vf > -11) drive = -throttle * 0.45 * G * s.mass;
      rpm = clamp(absVf / (this.topSpeed * GEAR_TOPS[0]), IDLE, 1);
    } else if (throttle > 0 && this.shiftTimer <= 0) {
      const curve = clamp(0.45 + 0.75 * rpm - 0.2 * rpm * rpm, 0.45, 1);
      // Past the redline the engine runs out of breath, except in top gear
      // on nitrous, which is how the car beats its normal top speed.
      const overRev = rpm > 1.0 && !(this.nitroActive && this.gear === GEAR_TOPS.length);
      // An automatic shifts before this matters; a manual box hits a hard limiter.
      const power = s.power * 1000 * 0.86 * curve * (overRev ? (this.manual ? 0 : 0.2) : 1) * shove * dmg.power * (governed ? 0 : 1);
      const traction = s.grip * this.surface * dmg.grip * G * s.mass * DRIVE_FRACTION[s.drive] * (hand ? 0.5 : 1);
      const want = (power / Math.max(absVf, 7)) * ARCADE * throttle;
      drive = Math.min(want, traction);
      // Wheelspin off the line shows as revs flaring past road speed.
      if (want > traction * 1.15 && absVf < gearTop * 0.6) rpm = Math.max(rpm, 0.55 + 0.4 * throttle);
    }
    const dragF = (0.5 * 1.2 * s.drag * dmg.drag * vf * absVf) * ARCADE + Math.sign(vf) * 0.014 * s.mass * G * (absVf > 0.2 ? 1 : 0);
    const grade = this.entry ? this.entry.grade(this.z, this.lat) : r.grade(this.z);
    let acc = (drive - dragF) / s.mass - G * grade * cos2;   // slope pulls along +Z or -Z
    const brakeDecel = brakeG(s) * this.surface * G * brake + (hand ? 0.45 * G : 0);
    if (brakeDecel > 0) {
      const dv = brakeDecel * dt;
      if (absVf <= dv) { vf = 0; } else { vf -= Math.sign(vf) * dv; }
    }
    // Engine braking off throttle.
    if (throttle < 0.05 && !this.reversing && absVf > 3) acc -= Math.sign(vf) * (0.35 + 1.2 * rpm);
    vf += acc * dt;
    if (!this.reversing && throttle === 0 && brake === 0 && Math.abs(vf) < 0.15) vf = 0;

    // --- gearbox
    if (!this.reversing && !this.manual) {
      if (rpm > 0.985 && this.gear < GEAR_TOPS.length && throttle > 0.2 && this.shiftTimer <= 0) {
        this.gear++; this.shiftTimer = 0.16; this.events.push({ type: 'shift', up: true });
      } else if (this.gear > 1 && absVf < this.topSpeed * GEAR_TOPS[this.gear - 2] * 0.8) {
        this.gear--; this.events.push({ type: 'shift', up: false });
      }
    }
    this.rpm += (rpm - this.rpm) * Math.min(1, 12 * dt);
    this.boost += ((throttle > 0.5 ? clamp((this.rpm - 0.3) * 1.6, 0, 1) : 0) - this.boost) * Math.min(1, (throttle > 0.5 ? 2.2 : 9) * dt);

    // --- back to world space and move
    this.vx = vf * sin2 + vl * cos2;
    this.vz = vf * cos2 - vl * sin2;
    this.x += this.vx * dt;
    this.z += this.vz * dt;

    if (r.curvature) {
      const k = r.curvature(this.z);
      const lat = this.x - r.centerX(this.z);
      // The track turns under the car: seen from the track, the car and its
      // velocity swing the other way.
      const turn = -this.vz * k * dt;
      if (turn !== 0) {
        const c = Math.cos(turn), sn = Math.sin(turn);
        const nvx = this.vx * c + this.vz * sn, nvz = -this.vx * sn + this.vz * c;
        this.vx = nvx; this.vz = nvz;
        this.yaw += turn;
        // The inside line is the shorter way round.
        this.z += this.vz * dt * (1 / Math.max(0.5, 1 - k * lat) - 1);
      }
      // Banking: the tilted surface pushes the car toward the low side.
      if (r.banking) this.vx += G * Math.sin(r.banking(this.z)) * dt * (this.speed > 1 ? 1 : 0);
    }

    this.collideWalls(dt);

    // --- derived state
    const sin3 = Math.sin(this.yaw), cos3 = Math.cos(this.yaw);
    this.vf = this.vx * sin3 + this.vz * cos3;
    this.vl = this.vx * cos3 - this.vz * sin3;
    this.speed = Math.hypot(this.vx, this.vz);
    const slip = this.speed > 2 ? Math.atan2(this.vl, Math.abs(this.vf)) : 0;
    // 360 detection: total rotation while the slide lasts.
    if (Math.abs(slip) > 0.35 && this.speed > 6) this.spun += this.yawRate * dt;
    else if (Math.abs(slip) < 0.12) this.spun = 0;
    this.slipAngle = slip;
    const slideNow = clamp((Math.abs(slip) - 0.07) / 0.3, 0, 1) * clamp(this.speed / 9, 0, 1);
    const lock = brake > 0.9 && this.speed > 20 ? 0.25 : 0;
    this.slide += (Math.max(slideNow, lock) - this.slide) * Math.min(1, 10 * dt);
    this.accelLong += (acc - brakeDecel * Math.sign(this.vf || 1) - this.accelLong) * Math.min(1, 8 * dt);
    this.accelLat += (this.vf * this.yawRate - this.accelLat) * Math.min(1, 8 * dt);
    this.lat = this.x - r.centerX(this.z);
    this.y = this.entry ? this.entry.surface(this.z, this.lat) : r.height(this.z);
  }

  // The road is a channel between two barriers. Glancing contact scrapes and
  // straightens the car; a square hit bounces it and costs speed.
  collideWalls(dt) {
    if (this.entry) {
      // the entry stretch has walls of its own (route.js); a hard hit on one damages the car
      // too: the push is the change of velocity, the contact the corner facing against it
      const n0 = this.events.length, vx0 = this.vx, vz0 = this.vz;
      if (this.entry.collide(this, dt)) {
        for (let i = n0; i < this.events.length; i++) {
          const e = this.events[i];
          if (e.type !== 'wall' || !(e.intensity > 2)) continue;
          const h = this.road.heading(this.z), sh = Math.sin(h), ch = Math.cos(h);
          const dx = this.vx - vx0, dz = this.vz - vz0;
          const dA = dx * sh + dz * ch, dC = dx * ch - dz * sh, dl = Math.hypot(dA, dC) || 1;
          const rel = this.yaw - h, cr = Math.cos(rel), sr = Math.sin(rel);
          let bestA = 0, bestC = 0, best = -1e9;
          for (let k = 0; k < 4; k++) {
            const lz = (k < 2 ? 0.5 : -0.5) * this.length, lx = (k % 2 === 0 ? 0.5 : -0.5) * this.width;
            const a = lz * cr - lx * sr, c = lz * sr + lx * cr, d = -(a * dA + c * dC) / dl;
            if (d > best) { best = d; bestA = a; bestC = c; }
          }
          // (as on the highway's barriers: the speed lost along the wall is the grinding's, a third counts)
          const across = Math.abs(dC) >= Math.abs(dA);
          e.amount = this.crash(across ? dA * 0.35 : dA, across ? dC : dC * 0.35, bestA, bestC, false);
        }
        return;
      }
    }
    const r = this.road;
    const h = r.heading(this.z);
    const nx = Math.cos(h), nz = -Math.sin(h);     // across the road, toward +lat
    const tx = Math.sin(h), tz = Math.cos(h);      // along the road
    const rel = this.yaw - h;
    const half = (this.width / 2) * Math.abs(Math.cos(rel)) + (this.length / 2) * Math.abs(Math.sin(rel));
    const limit = r.wallOffset - half;
    const lat = this.x - r.centerX(this.z);
    const side = lat > limit ? 1 : lat < -limit ? -1 : 0;
    if (side === 0) {
      this.scrape = Math.max(0, this.scrape - 6 * dt);
      if (this.scrape === 0) { this.wallSide = 0; this.wallTime = 0; }
      return;
    }
    const pen = Math.abs(lat) - limit;
    this.x -= nx * side * pen;
    this.z -= nz * side * pen;
    const vn = (this.vx * nx + this.vz * nz) * side;   // speed into the wall
    let vt = this.vx * tx + this.vz * tz;
    if (vn > 0) {
      const bounce = vn > 3 ? 0.18 : 0;
      const vt0 = vt;
      vt *= 1 - Math.min(0.45, vn * 0.022);
      const out = -vn * bounce;
      this.vx = tx * vt + nx * side * out;
      this.vz = tz * vt + nz * side * out;
      this.yawRate *= 0.5;
      // Crash damage where the car met the barrier: the corner (or the whole face, square on)
      // nearest the wall, pushed back off it; a hard hit kicks the car's yaw off its lever arm.
      let amount = 0;
      if (vn > 2) {
        const cr = Math.cos(rel), sr = Math.sin(rel);
        let bestA = 0, bestC = -1e9;
        for (let i = 0; i < 4; i++) {
          const lz = (i < 2 ? 0.5 : -0.5) * this.length, lx = (i % 2 === 0 ? 0.5 : -0.5) * this.width;
          const a = lz * cr - lx * sr, c = lz * sr + lx * cr;      // car space to road space (along, across)
          if (c * side > bestC) { bestC = c * side; bestA = a; }
        }
        // (the speed lost along the wall is mostly the grinding's, not the crush's: a third counts)
        amount = this.crash((vt - vt0) * 0.35, -side * (vn + vn * bounce), bestA, bestC * side, false);
      }
      if (vn > 1.2) this.events.push({ type: 'wall', intensity: vn, side, amount });
    }
    // Grinding wears the flank on the wall's side (the car's left if it faces up the road).
    if (this.scrape > 0.05) this.damage.grind(side * (Math.cos(rel) >= 0 ? 1 : -1), this.scrape, dt);
    // Grinding: friction along the barrier and the nose pulled parallel to it.
    const fr = 3.2 * dt;
    if (Math.abs(vt) > fr) {
      this.vx -= tx * Math.sign(vt) * fr;
      this.vz -= tz * Math.sign(vt) * fr;
    }
    let relWrapped = Math.atan2(Math.sin(rel), Math.cos(rel));
    const facing = Math.abs(relWrapped) < Math.PI / 2 ? 0 : Math.PI * Math.sign(relWrapped);
    this.yaw -= (relWrapped - facing) * Math.min(1, 7 * dt);
    this.wallSide = side;
    this.wallTime += dt;
    this.scrape += (clamp(Math.abs(vt) / 12, 0, 1) - this.scrape) * Math.min(1, 10 * dt);
  }

  // A crash impulse (traffic.js, police contacts, the barriers). Road space: (dAlong, dAcross)
  // is the change of velocity the contact gave the car (m/s), (rA, rC) where it landed from
  // the car's centre (m, along the road and across it, + left). Damages the zones there
  // (damage.js, from this car's own delta-v) and kicks the yaw by the lever arm: the rigid
  // body rule (r x J) / I with I = m (L^2 + W^2) / 12, scaled by SPIN for the tyres' hold. A
  // hard one leaves the car knocked for a moment, so it slides and turns instead of snapping
  // back to the steering. Returns the damage done to the zone hit.
  crash(dAlong, dAcross, rA, rC, swipe) {
    const dv = Math.hypot(dAlong, dAcross);
    if (!(dv > 0.05) || !Number.isFinite(dv + rA + rC)) return 0;
    const rel = this.yaw - this.road.heading(this.z), c = Math.cos(rel), s = Math.sin(rel);
    // road space to car space: z forward, x to the car's left
    const px = -rA * s + rC * c, pz = rA * c + rC * s;
    const nx = (-dAlong * s + dAcross * c) / dv, nz = (dAlong * c + dAcross * s) / dv;
    const amount = this.damage.hit(px, pz, nx, nz, dv, swipe);
    const L = this.length, W = this.width;
    const dw = clamp((12 * (rA * dAcross - rC * dAlong)) / (L * L + W * W) * (swipe ? SPIN_SWIPE : SPIN), -2.2, 2.2);
    this.yawRate += dw;
    if (!swipe && (Math.abs(dw) > 0.35 || amount > 0.15)) this.knock = Math.max(this.knock, clamp(0.12 + Math.abs(dw) * 0.15 + amount * 0.45, 0, 0.6));
    return amount;
  }

  // The same from a contact's geometry (traffic.js, police): kind 'end' (nose or tail) or
  // 'side'; (dz, dlat) the other car's centre from this one's, (ohl, ohw) its half length and
  // half width in road space.
  crashContact(kind, dz, dlat, ohl, ohw, dAlong, dAcross) {
    const hl = this.halfLength(), hw = this.halfWidth();
    let rA, rC;
    if (kind === 'end') {
      rA = (dz >= 0 ? 1 : -1) * hl;
      rC = (Math.max(-hw, dlat - ohw) + Math.min(hw, dlat + ohw)) / 2;
    } else {
      rC = (dlat >= 0 ? 1 : -1) * hw;
      rA = (Math.max(-hl, dz - ohl) + Math.min(hl, dz + ohl)) / 2;
    }
    return this.crash(dAlong, dAcross, rA, rC, kind === 'side');
  }

  addNitro(amount) { if (this.nitroSize > 0) this.nitro = Math.min(1, this.nitro + amount); }

  // Road-relative velocity, for traffic collisions.
  alongSpeed() { const h = this.road.heading(this.z); return this.vx * Math.sin(h) + this.vz * Math.cos(h); }
  acrossSpeed() { const h = this.road.heading(this.z); return this.vx * Math.cos(h) - this.vz * Math.sin(h); }
  setRoadVelocity(along, across) {
    const h = this.road.heading(this.z);
    this.vx = Math.sin(h) * along + Math.cos(h) * across;
    this.vz = Math.cos(h) * along - Math.sin(h) * across;
  }

  // Footprint in road space, widened for how far the car is turned.
  halfLength() { const rel = this.yaw - this.road.heading(this.z); return (this.length / 2) * Math.abs(Math.cos(rel)) + (this.width / 2) * Math.abs(Math.sin(rel)); }
  halfWidth() { const rel = this.yaw - this.road.heading(this.z); return (this.width / 2) * Math.abs(Math.cos(rel)) + (this.length / 2) * Math.abs(Math.sin(rel)); }

  // Everything another client needs to draw this car.
  snapshot() {
    return { x: this.x, y: this.y, z: this.z, yaw: this.yaw, vx: this.vx, vz: this.vz, yawRate: this.yawRate,
      steer: this.steerAngle, rpm: this.rpm, gear: this.gear, brake: this.braking > 0.05, slide: this.slide, nitro: this.nitroActive };
  }
}
