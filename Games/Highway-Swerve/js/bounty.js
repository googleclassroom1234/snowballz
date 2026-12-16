// Bounty (Steal the Heat trial, stage 2; spec section 5): AI drivers share the road and stand
// in for other players, so the steal loop can be tested solo. Each carries hot cash of its own
// (a steady rate plus bursts), banks at safehouse exits, and is WANTED while it carries
// HEAT.wantedAt or more. Tail a WANTED driver within HEAT.stealRange for HEAT.stealTime and
// you take HEAT.stealShare of its hot cash, and the heat with it. While you are WANTED, one or
// two drivers hunt you by the same rule. Logic only, no three.js: heatmode.js wires it in,
// heatview.js draws the cars, heathud.js the tags and the lock ring.
import { CARS, PAINTS } from './data.js';
import { Vehicle } from './vehicle.js';
import { HEAT, starsFor } from './heat.js';
import { wayIn } from './route.js';
import { contact } from './race.js';

const NAMES = ['Vega', 'Okafor', 'Lindqvist', 'Marlowe', 'Tanaka', 'Reyes', 'Novak', 'Adeyemi', 'Castell', 'Moreau', 'Iyer', 'Brandt'];
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const rnd = (a, b) => a + Math.random() * (b - a);

const SEEN = 260;            // metres off that a driver need not be seen to leave the road

export class Bounty {
  constructor(road) {
    this.road = road;
    this.drivers = [];
    this.events = [];          // drained by heatmode.js
    this.lock = null;          // the player's lock on a driver: { d, t, held }
    this.robbing = new Map();  // hunter id -> lock time on the player
    this.nextId = 1;
    this.input = { throttle: 0, brake: 0, steer: 0, handbrake: false, analogSteer: true, nitro: false };
  }

  // carDef, up: the player's car and upgrades (the drivers perform like it, as race rivals do).
  // opts: { count (drivers on the road), hunters (whether they hunt the player), startHot: [a, b] (share of wantedAt) }
  setup(carDef, up, dimsFor, opts = {}) {
    this.carDef = carDef; this.up = up; this.dimsFor = dimsFor;
    this.count = opts.count ?? HEAT.drivers;
    this.huntersOn = opts.hunters ?? true;
    this.startHot = opts.startHot || HEAT.driverStartHot;
    this.supply = this.huntersOn;                 // Bounty keeps a WANTED driver in reach (the Heat Run runner earns at its own pace)
  }

  clear() { this.drivers.length = 0; this.lock = null; this.robbing.clear(); this.events.length = 0; this.playerImmune = 0; this.dealIn = 0; }

  // Models the drivers will use, for loading ahead.
  models() {
    const at = Math.max(0, CARS.indexOf(this.carDef));
    return [CARS[at], CARS[Math.max(0, at - 1)], CARS[Math.min(CARS.length - 1, at + 1)], CARS[Math.min(CARS.length - 1, at + 2)]].map((c) => c.model);
  }

  // The first drivers, round the player when the run starts counting.
  start(player, traffic) {
    this.clear();
    const used = new Set();
    for (let i = 0; i < this.count; i++) {
      let name = NAMES[Math.floor(Math.random() * NAMES.length)];
      for (let k = 0; used.has(name) && k < 20; k++) name = NAMES[Math.floor(Math.random() * NAMES.length)];
      used.add(name);
      this.spawn(player, traffic, name, i % 2 ? -rnd(160, 260) : rnd(220, 520), rnd(this.startHot[0], this.startHot[1]) * HEAT.wantedAt);
    }
  }

  // A lane with no traffic car within 40 m of z (and open there), or undefined.
  freeLane(z, traffic) {
    const road = this.road;
    const lanes = [0, 1, 2, 3, 4].filter((l) => l < road.laneCount && !road.laneClosed(l, z) && !road.laneClosed(l, z + 60)).sort(() => Math.random() - 0.5);
    return lanes.find((l) => !traffic.cars.some((c) => Math.abs(c.lat - road.laneOffset(l)) < 2.5 && Math.abs(c.z - z) < 40));
  }

  // Put a driver back at dz from the player, in a free lane, repaired, at about the player's speed.
  putBack(d, player, traffic, dz) {
    const z = player.z + dz, lane = this.freeLane(z, traffic);
    if (lane === undefined) return false;
    const v = d.vehicle;
    v.damage.reset();
    v.reset(z, lane, clamp(Math.max(player.alongSpeed(), HEAT.driverCruise), 20, v.topSpeed * 0.9));
    d.lane = lane; d.stuck = 0; d.gap = rnd(60, 300);
    return true;
  }

  spawn(player, traffic, name, dz, hot, at) {
    const road = this.road, z = player.z + dz;
    const lane = at ?? this.freeLane(z, traffic);
    if (lane === undefined) return null;
    const models = this.models(), body = CARS.find((c) => c.model === models[Math.floor(Math.random() * models.length)]) || this.carDef;
    const v = new Vehicle(road);
    v.configure(this.carDef, this.up, this.dimsFor(body.model));
    const form = rnd(0.95, 1.02);
    v.stats.power *= form; v.topSpeed *= Math.cbrt(form); v.stats.drive = 'AWD';
    v.reset(z, lane, clamp(player.alongSpeed(), 20, v.topSpeed * 0.9));
    const paints = PAINTS.filter((p) => !p.crate);
    const d = {
      id: this.nextId++, name, body, paint: paints[Math.floor(Math.random() * paints.length)].hex, vehicle: v, lane, nextLook: 0, room: 999,
      basePower: v.stats.power, baseTop: v.topSpeed,
      hot: hot || 0, rate: rnd(0.7, 1.3), burst: rnd(6, 16), bankAt: HEAT.wantedAt * rnd(HEAT.bankMark[0], HEAT.bankMark[1]), stuck: 0,
      gap: dz, gapClock: rnd(6, 14), immune: 0, role: 'cruise', banking: null,
      ghost: { z, lat: v.lat, length: v.length, width: v.width, v: v.speed },
    };
    this.drivers.push(d);
    return d;
  }

  isWanted(hot) { return hot >= HEAT.wantedAt; }

  // A place in a free lane dz (within range) metres from the player that the player cannot see, or
  // null. seen(z, lat): whether a car there would be in view (heatmode.js inView); without it, anywhere.
  hiddenSpot(player, traffic, range, seen) {
    const road = this.road;
    for (let i = 0; i < 6; i++) {
      const dz = rnd(range[0], range[1]), z = player.z + dz;
      for (let l = 0; l < road.laneCount; l++) {
        const lat = road.laneOffset(l);
        if (road.laneClosed(l, z) || road.laneClosed(l, z + 60) || traffic.cars.some((c) => Math.abs(c.lat - lat) < 2.5 && Math.abs(c.z - z) < 40)) continue;
        if (!(seen && seen(z, lat))) return { dz, lane: l };
      }
    }
    return null;
  }

  // A name nobody on the road has.
  freshName() {
    const free = NAMES.filter((n) => !this.drivers.some((d) => d.name === n));
    return free.length ? free[Math.floor(Math.random() * free.length)] : 'Rook';
  }

  // Off the road at once (made way for another, or too many about).
  drop(d) {
    const i = this.drivers.indexOf(d);
    if (i >= 0) this.drivers.splice(i, 1);
    if (this.lock && this.lock.d === d) this.lock = null;
    this.robbing.delete(d.id);
  }

  // ---------------------------------------------------------------- per physics step

  // Returns the player's hardest contact with a driver this step (race.js contact's shape), or null.
  step(dt, player, traffic) {
    for (const d of this.drivers) {
      this.drive(d, dt, player, traffic);
      const g = d.ghost; g.z = d.vehicle.z; g.lat = d.vehicle.lat; g.v = d.vehicle.alongSpeed();
    }
    // nobody drives through anybody: solid, with the momentum shared by mass (race.js contact, as the
    // race rivals and the Roblox version's drivers have it; until 2026-12-11 only pushed apart), the player included
    let hit = null;
    for (let i = 0; i < this.drivers.length; i++) {
      if (!this.ghost) {       // (a ghost after a crash passes through)
        const c = contact(this.road, player, this.drivers[i].vehicle);
        if (c && (!hit || c.intensity > hit.intensity)) hit = c;
      }
      for (let j = i + 1; j < this.drivers.length; j++) contact(this.road, this.drivers[i].vehicle, this.drivers[j].vehicle);
    }
    return hit;
  }

  drive(d, dt, player, traffic) {
    const v = d.vehicle, road = this.road, input = this.input;
    const pz = player.z, pv = player.alongSpeed();
    const pLane = clamp(Math.round(player.lat / road.laneWidth + (road.laneCount - 1) / 2), 0, road.laneCount - 1);
    // on its way into a safehouse: off the highway, inside that exit's walls (route.js EntryPhysics)
    const ex = d.banking, off = !!ex && v.z > ex.layout.zDiverge;
    v.entry = off ? ex.phys : null;
    // where it wants to be: a hunter on your tail, a WANTED driver with you close behind it
    // flat out, a banker heading for the exit lane, the rest drifting about you
    let tLane = d.lane, target;
    const behindMe = v.z - pz;                     // + : the driver is ahead of the player
    if (d.role === 'hunt') {
      tLane = pLane;
      const err = pz - 9 - v.z;
      target = pv + clamp(err * 0.6, -12, 22);
      if (this.robbing.has(d.id)) target = Math.min(target, pv + HEAT.lockMargin);     // locked: no faster than you plus a margin
    } else if (off) {
      target = clamp(30 - (v.z - ex.layout.zNose + 60) * 0.135, 8, 30);
    } else if (d.role === 'bank' && d.banking) {
      tLane = 0;
      target = Math.min(v.topSpeed * 0.8, 34);
    } else if (this.isWanted(d.hot) && behindMe > 0 && behindMe < 90) {
      target = v.topSpeed * HEAT.fleePace;          // fleeing: flat out
    } else {
      // a WANTED driver keeps close in front (wantedGap) and, further ahead, drops back to you (wantedEase)
      const rich = this.isWanted(d.hot), gap = rich ? clamp(d.gap, HEAT.wantedGap[0], HEAT.wantedGap[1]) : d.gap;
      target = pv + clamp((pz + gap - v.z) * (rich ? 0.4 : 0.15), rich ? -HEAT.wantedEase : -9, 9);
      // a racer holds highway speed: you slowing or stopping does not park it behind you. Out of reach ahead
      // it eases off to your speed and no less than a crawl, so it does not run off or wait for you.
      const reach = HEAT.wantedReach;
      if (behindMe < reach) target = Math.max(target, Math.min(HEAT.driverCruise, v.topSpeed * 0.9));
      else target = Math.max(Math.min(target, pv), HEAT.driverCruise * 0.4);
    }
    d.nextLook -= dt;
    if (d.nextLook <= 0 && !off) {
      d.nextLook = 0.3;
      let best = d.lane, bs = -1e9;
      for (let l = 0; l < road.laneCount; l++) {
        if (road.laneClosed(l, v.z + 40) || road.laneClosed(l, v.z + 140)) continue;
        const lat = road.laneOffset(l);
        let room = 220;
        for (const c of traffic.cars) { const dd = c.z - v.z; if (dd > -8 && dd < room && Math.abs(c.lat - lat) < 2.5) room = dd; }
        if (d.role !== 'hunt') { const dp = pz - v.z; if (dp > -7 && dp < room && Math.abs(player.lat - lat) < 2.4) room = Math.min(room, dp + 25); }
        const score = Math.min(room, 150) - Math.abs(l - tLane) * (d.role === 'hunt' || d.role === 'bank' ? 40 : 6) - Math.abs(l - d.lane) * 14;
        if (score > bs) { bs = score; best = l; }
      }
      d.lane = best; d.room = 999;
      const lat = road.laneOffset(best);
      for (const c of traffic.cars) { const dd = c.z - v.z; if (dd > -4 && dd < d.room && Math.abs(c.lat - lat) < 2.4) d.room = dd; }
    }
    // a hunter far behind closes the gap (as the police do), the others keep up with the player (rubber band)
    const help = d.role === 'hunt' ? clamp((pz - v.z - 15) / 120, 0, 1) : clamp((pz - v.z - HEAT.bandFrom) / HEAT.bandSpan, 0, 1);
    v.stats.power = d.basePower * (1 + (d.role === 'hunt' ? HEAT.hunterCatchUp : 0.6) * help);
    v.topSpeed = d.baseTop * (1 + 0.18 * help);
    if (d.room < 14 && !off) target = Math.min(target, Math.max(8, v.speed - 3));
    target = clamp(target, 0, v.topSpeed);
    const look = Math.max(off ? 8 : 12, v.speed * 0.6), err = (off ? wayIn(ex.layout, v.z + look) : road.laneOffset(d.lane)) - v.lat;
    const want = road.heading(v.z + look) + Math.atan2(err, look);
    const turn = off ? clamp(24 / Math.max(v.speed, 1), 1, 3) : 1;      // slow, it takes more wheel
    input.steer = clamp(((want - v.yaw - v.yawRate * 0.25) * 0.26 * turn) / v.lock, -1, 1);
    input.throttle = v.speed < target ? 1 : 0;
    input.brake = v.speed > target * 1.03 + 0.5 ? clamp((v.speed - target) / 6, 0.2, 1) : 0;
    input.nitro = false;
    v.step(dt, input);
    traffic.collide(v, false);
    v.events.length = 0;
    // A wrecked driver does what a race rival does: repaired at once (a limping car at a third of its top speed fell
    // far behind and stayed there), and one wedged on a wall or a wreck is set straight.
    if (v.damage.wrecked) { v.damage.reset(); v.setRoadVelocity(Math.min(v.alongSpeed(), 12), 0); v.yaw = road.heading(v.z); v.yawRate = 0; v.knock = 0; }
    d.stuck = v.speed < 3 && (pv > 8 || off) ? d.stuck + dt : 0;      // slow beside a slow player (a hunter on your tail) is not stuck
    if (d.stuck > HEAT.stuckTime && !off) {
      d.stuck = 0; v.damage.reset();
      const lane = this.freeLane(v.z, traffic);
      v.reset(v.z, lane === undefined ? d.lane : lane, clamp(pv, 15, v.topSpeed * 0.9));
    }
  }

  // ---------------------------------------------------------------- per frame

  // ctx: { heat (the player's Heat), traffic, exits (heatmode's), clock (s since the run started counting),
  //   seen (z, lat): whether a car there would be in view, optional }
  frame(dt, player, ctx) {
    const H = ctx.heat, traffic = ctx.traffic;
    this.playerImmune = Math.max(0, (this.playerImmune || 0) - dt);
    const playerWanted = this.isWanted(H.hot);
    if (playerWanted) H.stats.wantedSeconds += dt;

    for (let i = this.drivers.length - 1; i >= 0; i--) {
      const d = this.drivers[i], v = d.vehicle;
      d.immune = Math.max(0, d.immune - dt);
      // their own hot cash: a steady rate and bursts (a streak paying), times the level's multiplier, up to driverMost
      let made = HEAT.aiRate * d.rate * dt;
      d.burst -= dt;
      if (d.burst <= 0) { d.burst = rnd(7, 18); made += rnd(HEAT.aiBurst[0], HEAT.aiBurst[1]); }
      if (d.hot < HEAT.driverMost * HEAT.wantedAt) d.hot += made * HEAT.mult;
      d.stars = starsFor(d.hot);
      d.gapClock -= dt;
      if (d.gapClock <= 0) { d.gapClock = rnd(8, 16); d.gap = this.isWanted(d.hot) || Math.random() < 0.6 ? rnd(20, 300) : -rnd(40, 160); }      // a WANTED driver stays ahead (wantedGap); the rest 60 % ahead, 40 % just behind
      // banking: a driver over its mark takes the next safehouse exit, drives down its ramp and into its
      // garage, where you can follow it (owner, 2026-12-11; it used to vanish at the nose)
      if (d.role !== 'hunt' && !d.banking && d.hot >= d.bankAt && !this.drivers.some((o) => o.banking)) {      // one at a time: the road is not emptied of WANTED drivers at once
        const ex = (ctx.exits || []).find((e) => e.layout.zDiverge > v.z + 120 && e.layout.zDiverge < v.z + 900);
        if (ex) { d.banking = ex; d.role = 'bank'; }
      }
      const X = d.banking && d.banking.layout, offRoad = !!X && v.z > X.zDiverge;
      if (X && (X.inside(v.z, v.lat) || v.z > X.gB || (offRoad && (Math.abs(v.z - player.z) > SEEN || d.stuck > 2))
        || player.z - v.z > HEAT.farBehind || !(ctx.exits || []).includes(d.banking))) {
        this.events.push({ type: 'aiBank', name: d.name, amount: d.hot });
        this.drivers.splice(i, 1);
        if (this.lock && this.lock.d === d) this.lock = null;
        this.robbing.delete(d.id);
        this.respawnIn = Math.max(this.respawnIn || 0, rnd(3, 8));
        continue;
      }
      // too far from the player: left behind, it comes back ahead of you; run off ahead, it drops back (out of view both ways)
      if (!d.banking) {
        const far = v.z - player.z, hunt = d.role === 'hunt';
        if (far < -(hunt ? 900 : HEAT.farBehind)) this.putBack(d, player, traffic, rnd(HEAT.putAhead[0], HEAT.putAhead[1]));
        else if (far > (hunt ? 900 : HEAT.farAhead)) this.putBack(d, player, traffic, -rnd(HEAT.putBehind[0], HEAT.putBehind[1]));
      }
    }
    // Always somebody worth robbing up ahead (the Roblox version's rule): with fewer than wantedMin WANTED
    // drivers in front, one the player has passed (or one out of reach ahead) makes way for a fresh one,
    // WANTED already, dealAhead in front. Both happen out of the player's sight (ctx.seen), so nobody
    // pops in or out; with no hidden place free it is tried again soon. Each game has its own AI drivers.
    if (this.supply) {
      const seen = ctx.seen, out = (d) => !(seen && seen(d.vehicle.z, d.vehicle.lat));
      let front = 0, gone = null, goneBy = 0;
      for (const d of this.drivers) {
        const dz = d.vehicle.z - player.z;
        if (dz > 0 && dz < HEAT.wantedReach && this.isWanted(d.hot) && d.immune <= 0) front++;
        const by = Math.max(-dz - HEAT.passed, dz - HEAT.wantedReach);
        if ((d.role === 'cruise' || (d.role === 'bank' && dz < 0)) && by > goneBy && out(d)) { gone = d; goneBy = by; }
      }
      this.dealIn = (this.dealIn || 0) - dt;
      if (gone && this.drivers.length > this.count) this.drop(gone);
      else if (gone && front < HEAT.wantedMin && this.dealIn <= 0) {
        const at = this.hiddenSpot(player, traffic, HEAT.dealAhead, seen);
        const d = at && this.spawn(player, traffic, this.freshName(), at.dz, rnd(HEAT.dealHot[0], HEAT.dealHot[1]) * HEAT.wantedAt, at.lane);
        if (d) { this.drop(gone); this.events.push({ type: 'deal', name: d.name, was: gone.name }); }
        this.dealIn = d ? HEAT.dealEvery : 0.5;
      }
    }
    // drivers that banked come back later, fresh
    if (this.drivers.length < this.count) {
      this.respawnIn = (this.respawnIn || 0) - dt;
      if (this.respawnIn <= 0) {
        const name = NAMES.find((n) => !this.drivers.some((d) => d.name === n)) || 'Rook';
        if (this.spawn(player, traffic, name, Math.random() < 0.6 ? rnd(HEAT.putAhead[0], HEAT.putAhead[1]) : -rnd(HEAT.putBehind[0], HEAT.putBehind[1]), rnd(HEAT.respawnHot[0], HEAT.respawnHot[1]) * HEAT.wantedAt)) this.respawnIn = rnd(2, 5);
        else this.respawnIn = 1;
      }
    }

    // ---- the player steals: tail a WANTED driver (spec 5, with the review's changes): in range
    // and in a forward cone the ring fills; out of contact (range, cone or traffic between) it
    // fades over HEAT.stealFade instead of resetting, and empties at once past stealBreak.
    const L = this.lock;
    if (L) {
      const d = L.d, dist = this.dist(player, d.vehicle);
      const gone = !this.drivers.includes(d) || !this.isWanted(d.hot) || d.immune > 0 || dist > HEAT.stealBreak;
      L.contact = !gone && dist <= HEAT.stealRange && this.cone(player, d.vehicle) && !this.blocked(player, d.vehicle, traffic);
      if (!gone) L.t = L.contact ? L.t + dt : L.t - dt * (HEAT.stealTime / HEAT.stealFade);
      if (gone || L.t <= 0) {
        this.lock = null;
        this.events.push({ type: 'lockBroken', name: d.name });
      } else if (L.t >= HEAT.stealTime) {
        const amount = Math.round(d.hot * HEAT.stealShare);
        d.hot -= amount; d.immune = HEAT.stealImmunity;
        H.steal(amount, d.name);
        this.lock = null;
        this.events.push({ type: 'steal', name: d.name, amount });
      }
    } else {
      let best = null, bd = HEAT.stealRange;
      for (const d of this.drivers) {
        if (!this.isWanted(d.hot) || d.immune > 0) continue;
        const dist = this.dist(player, d.vehicle);
        if (dist < bd && this.cone(player, d.vehicle) && !this.blocked(player, d.vehicle, traffic)) { bd = dist; best = d; }
      }
      if (best) { this.lock = { d: best, t: 0, contact: true }; H.stats.stealAttempts++; this.events.push({ type: 'lockOn', name: best.name }); }
    }

    // ---- hunters: while the player is WANTED (and not in the first minute, nor just robbed).
    // Only one hunter locks the player at a time (review), by the same cone and fading ring.
    const canHunt = this.huntersOn && playerWanted && ctx.clock >= HEAT.hunterGrace && this.playerImmune <= 0;
    const hunters = this.drivers.filter((d) => d.role === 'hunt');
    if (!canHunt) for (const d of hunters) { d.role = 'cruise'; this.robbing.delete(d.id); }
    else if (hunters.length < HEAT.hunters) {
      const pick = this.drivers.filter((d) => d.role === 'cruise').sort((a, b) => Math.abs(a.vehicle.z - player.z) - Math.abs(b.vehicle.z - player.z))[0];
      if (pick) { pick.role = 'hunt'; this.events.push({ type: 'hunt', name: pick.name }); }
    }
    let lockedId = this.robbing.size ? this.robbing.keys().next().value : null;
    for (const d of this.drivers) {
      if (d.role !== 'hunt') continue;
      if (lockedId !== null && lockedId !== d.id) continue;            // somebody else has the lock
      const dist = this.dist(player, d.vehicle);
      const contact = dist <= HEAT.stealRange && this.cone(d.vehicle, player) && !this.blocked(d.vehicle, player, traffic);
      let t = this.robbing.get(d.id);
      if (t === undefined) {
        if (contact) { this.robbing.set(d.id, 0); lockedId = d.id; H.stats.hunterLocks++; this.events.push({ type: 'huntLock', name: d.name }); }
        continue;
      }
      t = dist > HEAT.stealBreak ? 0 : contact ? t + dt : t - dt * (HEAT.stealTime / HEAT.stealFade);
      if (t <= 0) {
        this.robbing.delete(d.id); lockedId = null; H.stats.hunterLocksSurvived++;
        this.events.push({ type: 'shaken', name: d.name });
        continue;
      }
      this.robbing.set(d.id, t);
      if (t >= HEAT.stealTime) {
        const amount = Math.round(H.hot * HEAT.stealShare);
        H.robbed(amount);
        d.hot += amount;
        this.robbing.clear();
        this.playerImmune = HEAT.stealImmunity;
        for (const h of this.drivers) if (h.role === 'hunt') h.role = 'cruise';
        this.events.push({ type: 'robbed', name: d.name, amount });
        break;
      }
    }
  }

  // b inside a's forward cone: ahead of it along the road, within HEAT.stealCone of straight on
  cone(a, b) {
    const dz = b.z - a.z;
    return dz > 1 && Math.abs(b.lat - a.lat) <= dz * Math.tan(HEAT.stealCone) + 2;
  }

  // centre to centre, in road space
  dist(a, b) { return Math.hypot(b.z - a.z, b.lat - a.lat); }

  // a traffic car between the two (on the line from one to the other) breaks a lock
  blocked(a, b, traffic) {
    const z0 = Math.min(a.z, b.z), z1 = Math.max(a.z, b.z);
    if (z1 - z0 < 3) return false;
    for (const c of traffic.cars) {
      if (c.z <= z0 + 1 || c.z >= z1 - 1) continue;
      const t = (c.z - a.z) / (b.z - a.z), lat = a.lat + (b.lat - a.lat) * t;
      if (Math.abs(c.lat - lat) < c.width / 2 + 0.6) return true;
    }
    return false;
  }

  // what the HUD shows about the player's lock and the hunters' locks
  lockView() {
    let robbedBy = null, rt = 0;
    for (const [id, t] of this.robbing) { if (t >= rt) { rt = t; robbedBy = this.drivers.find((d) => d.id === id); } }
    return {
      steal: this.lock ? { name: this.lock.d.name, t: this.lock.t / HEAT.stealTime, amount: Math.round(this.lock.d.hot * HEAT.stealShare) } : null,
      robbed: robbedBy ? { name: robbedBy.name, t: rt / HEAT.stealTime } : null,
    };
  }
}

