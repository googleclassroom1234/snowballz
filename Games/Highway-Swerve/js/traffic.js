// AI traffic: spawning, lane keeping, lane changes, and collisions with the
// player. Logic only, no three.js; cars.js draws whatever is in `cars`.
//
// Each car lives in road space: `z` along the road, `lat` across it (+ is the
// driver's left), and `yaw` relative to the road direction.

import { impactAmount } from './damage.js';
import { CRASH } from './crash.js';

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
// Crashes (2026-11-21): a traffic car spins by this share of the rigid-body yaw impulse
// (r x J) / I of a contact (more than a driven car: nobody is countersteering it), and a hit
// that leaves the contact off-centre deflects both cars sideways by this share of the delta-v.
const NPC_SPIN = 0.8, DEFLECT = 0.16;
const smooth = (t) => t * t * (3 - 2 * t);

// Small seeded generator so a given seed always produces the same traffic.
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Defaults; the game overrides sizes from the model manifest.
export const TRAFFIC_TYPES = [
  { model: 't_sedan', weight: 5, length: 4.7, width: 1.85, height: 1.45, mass: 1500, lanes: [0, 4], speed: [26, 35] },
  { model: 't_sedan2', weight: 4, length: 4.8, width: 1.86, height: 1.45, mass: 1550, lanes: [0, 4], speed: [27, 36] },
  { model: 't_hatch', weight: 4, length: 4.1, width: 1.78, height: 1.48, mass: 1250, lanes: [0, 4], speed: [26, 34] },
  { model: 't_suv', weight: 4, length: 4.9, width: 1.95, height: 1.75, mass: 2100, lanes: [0, 4], speed: [26, 34] },
  { model: 't_pickup', weight: 3, length: 5.6, width: 2.0, height: 1.85, mass: 2400, lanes: [0, 3], speed: [25, 32] },
  { model: 't_van', weight: 2, length: 5.4, width: 2.0, height: 2.3, mass: 2600, lanes: [0, 3], speed: [24, 30] },
  { model: 't_taxi', weight: 2, length: 4.7, width: 1.85, height: 1.6, mass: 1550, lanes: [0, 4], speed: [27, 35] },
  { model: 't_boxtruck', weight: 1.5, length: 8.0, width: 2.4, height: 3.5, mass: 9000, lanes: [0, 2], speed: [23, 28] },
  { model: 't_semi', weight: 1.5, length: 16.0, width: 2.55, height: 4.0, mass: 22000, lanes: [0, 1], speed: [22, 27], underpass: true },
  // added 2026-11-18 with the sourced traffic models (new types go at the end: a car's type is its index here)
  { model: 't_compact', weight: 3, length: 3.75, width: 1.69, height: 1.51, mass: 1100, lanes: [0, 4], speed: [25, 33] },
  { model: 't_offroad', weight: 2, length: 4.3, width: 1.98, height: 1.71, mass: 1900, lanes: [0, 3], speed: [25, 32] },
  { model: 't_sport', weight: 1, length: 4.45, width: 1.85, height: 1.18, mass: 1400, lanes: [2, 4], speed: [30, 38] },
];

// The last entry is taxi yellow: only taxis get it, and taxis get nothing else.
export const TRAFFIC_COLORS = [0xd9dde2, 0xb9bec6, 0x8d939c, 0x2a2d33, 0x15171a, 0xf2f0ea, 0x9c1f1a, 0x1d3f8f, 0x24553a, 0x6e5a3c, 0xc7a23a, 0x5b6f86, 0xe9b318];
const TAXI_COLOR = TRAFFIC_COLORS.length - 1;
const DENSITY = { light: 15, normal: 25, heavy: 37 };   // cars per km of road
const BEHIND = 260, AHEAD = 950;
const PACE_REF = 80.47;          // 180 mph in m/s: from this top speed up, traffic runs at the table's speeds

export class Traffic {
  constructor(road, seed = 7) {
    this.road = road;
    this.rand = rng(seed);
    this.types = TRAFFIC_TYPES.map((t) => ({ ...t }));
    this.cars = [];
    this.nextId = 1;
    this.density = 'normal';
    this.spawnOff = false;       // true: no new cars (an empty road for a drag race)
    this.pool = [];
    this.pace = 1;               // traffic speed relative to the table: follows the player car's top speed (setPace)
    // Other cars on the road that traffic must brake for and not change lanes into: the
    // police of the Steal the Heat modes (police.js), as { z, lat, length, width, v }. Null otherwise.
    this.others = null;
  }

  // Traffic paced to the player's car (2026-11-19, owner): in a slow car (the 130 mph starter)
  // the table's 60-75 mph traffic was hard to catch and pass. Cruise speeds scale with the
  // car's top speed (upgrades included) over 180 mph, between 0.65 and 1: a car of 180 mph
  // or more meets the traffic as before; the starter meets it at about 0.72.
  static paceFor(topSpeed) { return Math.min(1, Math.max(0.65, topSpeed / PACE_REF)); }
  setPace(topSpeed) {
    const k = Traffic.paceFor(topSpeed);
    if (Math.abs(k - this.pace) < 0.005) return;
    const r = k / this.pace;
    for (const c of this.cars) if (!c.foreign) { c.cruise *= r; c.v *= r; }
    this.pace = k;
  }

  // Take real sizes from the model manifest where a model exists.
  applyManifest(byId) {
    for (const t of this.types) {
      const m = byId[t.model];
      // Manifest widths include the mirrors; the body is what collides.
      if (m) { t.length = m.length; t.width = m.width - 0.16; t.height = m.height; }
    }
  }

  setDensity(d) { this.density = DENSITY[d] ? d : 'normal'; }

  clear() { for (const c of this.cars) this.pool.push(c); this.cars.length = 0; }

  // Fill the road around the player at the start of a run.
  populate(playerZ) {
    this.clear();
    const want = this.wanted();
    let guard = 0;
    while (this.cars.length < want && guard++ < want * 12) {
      const z = playerZ - BEHIND + this.rand() * (BEHIND + AHEAD);
      // Nothing close ahead, and nothing behind near enough to run into a car that is still standing.
      if (z > playerZ - 200 && z < playerZ + 70) continue;
      this.spawn(z);
    }
  }

  pickType() {
    let total = 0;
    for (const t of this.types) total += t.weight;
    let r = this.rand() * total;
    for (let i = 0; i < this.types.length; i++) { r -= this.types[i].weight; if (r <= 0) return i; }
    return 0;
  }

  spawn(z) {
    const ti = this.pickType();
    const t = this.types[ti];
    const road = this.road;
    // A few tries to find an open lane with room.
    for (let attempt = 0; attempt < 4; attempt++) {
      const lane = t.lanes[0] + Math.floor(this.rand() * (t.lanes[1] - t.lanes[0] + 1));
      if (road.laneClosed(lane, z) || road.laneClosed(lane, z + 160)) continue;
      const lat = road.laneOffset(lane);
      let clear = true;
      for (const o of this.cars) {
        if (Math.abs(o.lat - lat) < 2.4 && Math.abs(o.z - z) < 28 + (o.length + t.length) / 2) { clear = false; break; }
      }
      if (!clear) continue;
      const c = this.make(ti, z, lane);
      this.cars.push(c);
      return c;
    }
    return null;
  }

  // A car of a type, in a lane at z (not yet one of `cars`).
  make(ti, z, lane) {
    const t = this.types[ti];
    const c = this.pool.pop() || {};
    c.id = this.nextId++;
    c.type = ti; c.model = t.model;
    c.length = t.length; c.width = t.width; c.height = t.height; c.mass = t.mass; c.underpass = !!t.underpass;
    c.z = z; c.lane = lane; c.lat = this.road.laneOffset(lane); c.yaw = 0;
    // Faster lanes to the left.
    const laneBias = (lane / 4) * 4 - 2;
    c.cruise = (t.speed[0] + this.rand() * (t.speed[1] - t.speed[0]) + laneBias) * this.pace;
    c.v = c.cruise;
    c.color = t.model === 't_taxi' ? TAXI_COLOR : Math.floor(this.rand() * (TRAFFIC_COLORS.length - 1));
    c.state = 0;             // 0 driving, 1 hit and out of control
    c.vlat = 0; c.yawRate = 0;
    c.fromLane = lane; c.toLane = lane; c.change = 1;   // lane change progress 0..1
    c.blink = 0; c.blinkTime = 0;                        // -1 right, +1 left
    c.nextChange = 5 + this.rand() * 16;
    c.stuck = 0; c.age = 0; c.hitAge = 0; c.braking = false;
    c.pull = 0; c.jolt = 0;  // hit: the shoulder it makes for (+1 left, -1 right) and how hard it was hit, 0..1 (knock)
    c.give = 0;              // driving: how far it has edged over for a car stopped on the shoulder
    c.ahead = null;          // which side of the player it was on last frame
    c.passGap = 99;          // closest sideways gap while alongside the player
    c.underTruck = false;
    c.scored = false;
    c.yielded = false;       // has moved over for a merging player once already
    // crash damage (cars.js draws it): dmg 0..1 overall, crushF / crushR how far the nose
    // and the tail are pushed in (0..1), crushS the flanks
    c.dmg = 0; c.crushF = 0; c.crushR = 0; c.crushS = 0;
    c.body = null; c.wild = false;                       // thrown by a hard crash (crash.js)
    // the shared highway (sharedroad.js): foreign is the player whose computer drives it, 0 for this one
    c.foreign = 0; c.key = 0; c.epoch = 0; c.said = null; c.fast = false;
    return c;
  }

  // How many cars there should be round the player.
  wanted() { return Math.round(DENSITY[this.density] * (BEHIND + AHEAD) / 1000); }

  // player: the Vehicle. Returns nothing; the game reads `cars`.
  update(dt, player) {
    if (player.topSpeed) this.setPace(player.topSpeed);
    const road = this.road;
    const cars = this.cars;
    const pz = player.z, plat = player.lat;
    const pv = player.alongSpeed();
    // The player coming up the on-ramp at the start of a drive (main.js sets merge = { nose,
    // end } until the car is on the highway): the slow lane gives way to it, holding back
    // behind it and moving over where it can, so the merge is fair.
    const M = this.merge;
    const merging = !!M && plat < -road.wallOffset + 1.6 && pz > M.nose - 160 && pz < M.end + 10;

    // Despawn outside the window, then top up.
    for (let i = cars.length - 1; i >= 0; i--) {
      const c = cars[i];
      const out = c.z < pz - BEHIND - 40 || c.z > pz + AHEAD + 60 || (c.state === 1 && c.hitAge > 14 && Math.abs(c.z - pz) > 90);
      if (out) { this.pool.push(c); cars[i] = cars[cars.length - 1]; cars.pop(); }
    }
    const want = this.wanted();
    if (cars.length < want && !this.spawnOff) {
      // Ahead when the player is outrunning traffic, otherwise from behind.
      const ahead = pv > 24 || this.rand() < 0.3;
      this.spawn(ahead ? pz + AHEAD - this.rand() * 60 : pz - BEHIND + this.rand() * 30);
    }

    for (let i = 0; i < cars.length; i++) {
      const c = cars[i];
      c.age += dt;
      if (c.foreign) { c.z += c.v * dt; continue; }        // another player's computer drives it (sharedroad.js)
      if (c.state === 1) { this.stepHit(c, dt); continue; }

      // Leader: nearest thing ahead in this car's path, the player included. A car stopped on the
      // shoulder is in the way only if it sticks well into the lane: the others edge past it.
      let gap = 1e9, leadV = 0, give = 0;
      const home = road.laneOffset(c.lane);
      for (let j = 0; j < cars.length; j++) {
        if (j === i) continue;
        const o = cars[j];
        const d = o.z - c.z;
        const aside = this.aside(o);
        if (aside && c.change >= 1 && d > -(o.length + c.length) / 2 - 4 && d < (o.length + c.length) / 2 + 30) {
          const need = (o.width + c.width) / 2 + 0.25 - Math.abs(o.lat - home);
          if (need > 0) give = -Math.sign(o.lat) * Math.min(need, 0.9);
        }
        if (d <= 0 || d > 140) continue;
        if (Math.abs(o.lat - c.lat) > (o.width + c.width) / 2 + (aside ? -0.8 : 0.5)) continue;
        const g = d - (o.length + c.length) / 2;
        if (g < gap) { gap = g; leadV = o.state === 1 ? Math.max(0, o.v) : o.v; }
      }
      const others = this.others;
      if (others) {
        for (let j = 0; j < others.length; j++) {
          const o = others[j];
          const d = o.z - c.z;
          if (d <= 0 || d > 140 || Math.abs(o.lat - c.lat) > (o.width + c.width) / 2 + 0.5) continue;
          const g = d - (o.length + c.length) / 2;
          if (g < gap) { gap = g; leadV = Math.max(0, o.v); }
        }
      }
      const dp = pz - c.z;
      const yields = merging && c.lane === 0 && c.change >= 1;
      if (dp > 0 && dp < 140 && (Math.abs(plat - c.lat) < (player.width + c.width) / 2 + 0.4 || yields)) {
        const g = dp - (player.length + c.length) / 2;
        if (g < gap) { gap = g; leadV = Math.max(0, pv); }
      }
      if (yields && !c.yielded && c.blink === 0 && dp > -40 && dp < 220 && road.laneCount > 1) {
        c.yielded = true;
        if (this.laneFree(c, 1, player)) { c.toLane = 1; c.blink = 1; c.blinkTime = 0.7; c.nextChange = 12 + this.rand() * 8; }
      }

      let target = c.cruise;
      const safe = 7 + c.v * 1.1;
      if (gap < safe) target = Math.min(target, leadV - (safe - gap) * 0.6);
      if (gap < 4) target = Math.min(target, leadV - 3);
      // Never carry more speed than can be shed before reaching what is ahead:
      // this is what stops traffic ploughing into a stopped or crashed car.
      if (gap < 1e8) target = Math.min(target, Math.sqrt(Math.max(0, leadV * leadV + 2 * 5.2 * Math.max(0, gap - 6))));
      target = Math.max(0, target);
      const dv = target - c.v;
      c.braking = dv < -1.5;                 // brake lights
      c.v += clamp(dv, -6.5 * dt, 2.2 * dt);
      if (c.v < 0) c.v = 0;
      c.stuck = (gap < safe && c.v < c.cruise * 0.6) ? c.stuck + dt : 0;

      // Edged over for a car on the shoulder, and back again after it (a lane change starts from there).
      if (c.change >= 1) {
        c.give = c.give || 0;
        const step = clamp(give - c.give, -0.8 * dt, 0.8 * dt);
        if (step) { c.give += step; c.lat = home + c.give; }
      }

      // Lane changes.
      if (c.change < 1) {
        c.change = Math.min(1, c.change + dt / 2.6);
        const t = smooth(c.change);
        const a = road.laneOffset(c.fromLane) + (c.give || 0) * (1 - t), b = road.laneOffset(c.toLane);
        const prev = c.lat;
        c.lat = a + (b - a) * t;
        c.yaw = Math.atan2(c.lat - prev, Math.max(1, c.v * dt));
        if (c.change >= 1) { c.lane = c.toLane; c.blink = 0; c.yaw = 0; c.give = 0; }
      } else if (c.blink !== 0) {
        c.blinkTime += dt;
        if (c.blinkTime > 1.4) {
          if (this.laneFree(c, c.toLane, player)) { c.fromLane = c.lane; c.change = 0; }
          else if (c.blinkTime > 4) { c.blink = 0; c.toLane = c.lane; c.nextChange = 4 + this.rand() * 8; }
        }
      } else {
        c.nextChange -= dt;
        const blocked = road.laneClosed(c.lane, c.z + 30 + c.v * 5);
        if (blocked || c.stuck > 2.5 || c.nextChange <= 0) {
          const t = this.types[c.type];
          const options = [];
          for (const d of [-1, 1]) {
            const l = c.lane + d;
            if (l < 0 || l >= road.laneCount) continue;
            if (!blocked && c.stuck <= 2.5 && (l < t.lanes[0] || l > t.lanes[1])) continue;
            if (road.laneClosed(l, c.z + 30) || road.laneClosed(l, c.z + 30 + c.v * 6)) continue;
            options.push(l);
          }
          if (options.length) {
            const l = options[Math.floor(this.rand() * options.length)];
            c.toLane = l; c.blink = l > c.lane ? 1 : -1; c.blinkTime = blocked ? 0.8 : 0;
          } else if (blocked) {
            c.v = Math.max(0, c.v - 9 * dt);   // nowhere to go: stop before the cones
          }
          c.nextChange = 7 + this.rand() * 18;
        }
      }

      c.z += c.v * dt;
    }
  }

  // The player sounded the horn: the nearest car ahead in the player's path,
  // 12 to 90 m away and holding its lane, signals and moves over to a free
  // neighbouring lane (the slower side first) after a short reaction. Returns
  // the car, or null if nobody can move.
  honk(player) {
    const road = this.road;
    let best = null, bd = 1e9;
    for (const c of this.cars) {
      if (c.state === 1 || c.change < 1 || c.blink !== 0) continue;
      const d = c.z - player.z;
      if (d < 12 || d > 90) continue;
      if (Math.abs(c.lat - player.lat) > (c.width + player.width) / 2 + 0.3) continue;
      if (d < bd) { bd = d; best = c; }
    }
    if (!best) return null;
    for (const dl of [-1, 1]) {
      const l = best.lane + dl;
      if (l < 0 || l >= road.laneCount || road.laneClosed(l, best.z + 30)) continue;
      if (!this.laneFree(best, l, player)) continue;
      best.toLane = l; best.blink = dl > 0 ? 1 : -1; best.blinkTime = 0.9;       // moves after about half a second
      best.nextChange = 10 + this.rand() * 10;
      return best;
    }
    return null;
  }

  laneFree(c, lane, player) {
    const lat = this.road.laneOffset(lane);
    for (const o of this.cars) {
      if (o === c) continue;
      if (this.aside(o) && Math.abs(o.lat - lat) > (o.width + c.width) / 2 - 0.8) continue;
      const oLat = o.change < 1 ? this.road.laneOffset(o.toLane) : o.lat;
      if (Math.abs(oLat - lat) > 2.4 && Math.abs(o.lat - lat) > 2.4) continue;
      const d = o.z - c.z;
      const room = (o.length + c.length) / 2;
      if (d > -(18 + room + Math.max(0, o.v - c.v) * 2.5) && d < 22 + room + Math.max(0, c.v - o.v) * 2.5) return false;
    }
    if (this.others) {
      for (const o of this.others) {
        if (Math.abs(o.lat - lat) > 2.4) continue;
        const d = o.z - c.z, room = (o.length + c.length) / 2;
        if (d > -(18 + room + Math.max(0, o.v - c.v) * 2.5) && d < 22 + room + Math.max(0, c.v - o.v) * 2.5) return false;
      }
    }
    if (Math.abs(player.lat - lat) < 2.6) {
      const d = player.z - c.z;
      const closing = player.alongSpeed() - c.v;
      if (d > -(20 + Math.max(0, closing) * 2.8) && d < 26 + Math.max(0, -closing) * 2.5) return false;
    }
    return true;
  }

  // A car knocked out of its driver's hands (2026-12-15, owner): so that a crash leaves no jam
  // behind it, on this computer or on anybody else's on the shared road, it swerves off toward the
  // shoulder on the side it was pushed, harder and wilder the harder it was hit, puts its hazard
  // lights on (cars.js) and stops there against the barrier, out of the lanes (stepHit).
  // side: +1 pushed to its left, -1 to its right. jolt: 0..1, how hard. spin: rad/s from the contact.
  knock(c, side, jolt, spin = 0) {
    const heavy = clamp(1400 / c.mass, 0.15, 1.6);
    c.jolt = c.state === 1 ? Math.max(c.jolt || 0, jolt) : jolt;
    c.state = 1; c.hitAge = 0; c.pull = side;
    c.blink = 0; c.change = 1; c.fromLane = c.toLane = c.lane; c.give = 0;
    c.vlat += side * (0.6 + 3.4 * jolt) * heavy;                      // the shove
    c.yawRate = clamp(spin, -2.5, 2.5) * heavy + side * (0.3 + 1.6 * jolt) * heavy;     // and the twitch
  }

  // Has a car that was hit got off the lanes, onto a shoulder? (Then traffic edges past it.)
  aside(o) {
    if (o.state !== 1) return false;
    const road = this.road, edge = road.laneWidth * 0.45;
    return o.lat > road.laneOffset(road.laneCount - 1) + edge || o.lat < road.laneOffset(0) - edge;
  }

  // A car that has been hit: the knock carries it a moment, fishtailing, then its driver steers
  // it across to the shoulder, waiting for a gap beside it, and stops there.
  stepHit(c, dt) {
    c.hitAge += dt;
    const road = this.road, jolt = c.jolt || 0;
    if (!c.pull) c.pull = c.lat >= 0 ? 1 : -1;        // (hit with no side given: the nearer shoulder)
    const side = c.pull;
    // where it stops: against the barrier, its nose turned a little toward it
    const tilt = Math.min(0.07, 0.5 / c.length), rest = side * tilt;           // (a lorry hardly: it is long)
    const half = (c.length / 2) * Math.abs(Math.sin(c.yaw)) + (c.width / 2) * Math.cos(c.yaw);
    const limit = road.wallOffset - half - 0.03, goal = side * (road.wallOffset - (c.length / 2) * Math.sin(tilt) - c.width / 2 - 0.12);
    const off = goal - c.lat, there = Math.abs(off) < 0.35;
    // out of control for a moment (longer the harder the hit), then steered
    const grip = smooth(clamp((c.hitAge - 0.25 - 0.9 * jolt) / 0.7, 0, 1));
    let room = true;
    if (grip > 0 && !there) {
      // a car alongside on the way over: wait for it to go by
      for (const o of this.cars) {
        if (o === c || o.state === 1 || Math.abs(o.z - c.z) > (o.length + c.length) / 2 + 2.5) continue;
        const across = (o.lat - c.lat) * side;
        if (across > 0 && across < (o.width + c.width) / 2 + 1.4) { room = false; break; }
      }
    }
    const most = Math.min(1.8 + 3.6 * jolt, 0.6 + 0.45 * c.v);
    const want = room ? clamp(off * 1.5, -most, most) : 0;
    c.vlat += (want - c.vlat) * Math.min(1, (0.5 + 3 * grip) * dt);
    // speed: shed while it gets across, then pulled up on the shoulder; it rolls on at a crawl
    // rather than stop in a lane
    const crawl = Math.min(4.5, Math.max(2.5, (c.cruise || 20) * 0.2));
    if (there) c.v = Math.max(0, c.v - (5.5 + Math.abs(c.vlat) * 0.5) * dt);
    else if (c.v > crawl) c.v = Math.max(crawl, c.v - (2 + 3.5 * jolt + (room ? 0 : 3) + Math.abs(c.vlat) * 0.4) * dt);
    else c.v = Math.min(crawl, c.v + 2 * dt);
    // its nose: turned by the knock, then sprung back toward the way it is going (a fishtail after
    // a hard hit), and at rest a little toward the barrier
    const aim = c.v > 0.5 ? clamp(Math.atan2(c.vlat, Math.max(5, c.v)), -0.6, 0.6) : rest;
    const k = 4 + 5 * grip, damp = 2.8 - 1.3 * jolt * (1 - grip);
    c.yawRate += (k * (aim - c.yaw) - damp * c.yawRate) * dt;
    c.lat += c.vlat * dt;
    c.yaw += c.yawRate * dt;
    if (c.lat > limit) { c.lat = limit; c.vlat = -Math.abs(c.vlat) * 0.3; c.v *= 0.97; }
    if (c.lat < -limit) { c.lat = -limit; c.vlat = Math.abs(c.vlat) * 0.3; c.v *= 0.97; }
    c.braking = true;
    c.z += c.v * dt;
  }

  // A car against every nearby traffic car. Moves both, and returns the hardest
  // contact this step: { intensity, car, side, dz } or null. `scoring` is true
  // for the player and false for a rival, whose trip under a trailer must not
  // score for the player.
  collide(player, scoring = true) {
    const pz = player.z, plat = player.lat;
    const phl = player.halfLength() * 0.94, phw = player.halfWidth() * 0.92;
    // What comes back: the hardest contact of this step, { intensity, car, side, dz, kind }.
    // kind 'end': the player's nose or tail met a car's tail or nose (a crash).
    // kind 'side': flank against flank (a swipe: the cars are pushed apart, no more).
    // An end-on contact outranks any swipe in the same step.
    let worst = null;
    for (let i = 0; i < this.cars.length; i++) {
      const c = this.cars[i];
      const dz = c.z - pz;
      const cy = Math.abs(Math.cos(c.yaw)), sy = Math.abs(Math.sin(c.yaw));
      const chl = (c.length / 2) * cy + (c.width / 2) * sy;
      const chw = (c.width / 2) * cy + (c.length / 2) * sy;
      const oz = phl + chl - Math.abs(dz);
      if (oz <= 0) continue;
      const dlat = c.lat - plat;
      const ol = phw + chw - Math.abs(dlat);
      if (ol <= 0) continue;
      if (c.body && c.body.y - c.body.com > CRASH.high) continue;      // thrown clean over (crash.js)

      // A low car fits under a trailer between its axles.
      if (c.underpass && c.state === 0 && player.height <= 1.29) {
        const local = -dz;                    // player position along the truck, + toward its nose
        const front = c.length / 2 - 6.4, rear = -c.length / 2 + 3.4;
        if (local < front - phl && local > rear + phl) {
          if (scoring && Math.abs(dlat) < c.width / 2) c.underTruck = true;
          continue;
        }
      }

      const pAlong = player.alongSpeed(), pAcross = player.acrossSpeed();
      const mp = player.stats.mass, mc = c.mass;
      let intensity, kind = 'end';
      if (oz < ol) {
        // Nose to tail.
        const dir = dz > 0 ? 1 : -1;          // +1: the car is ahead of the player
        const closing = (pAlong - c.v) * dir;
        intensity = Math.max(0, closing);
        if (closing > 0) {
          // Momentum shared by mass, a little bounce (e). Both cars are damaged by their own
          // delta-v at the contact, and spun by its lever arm (Vehicle.crash).
          const e = 0.12;
          const vp = (mp * pAlong + mc * c.v - mc * e * (pAlong - c.v)) / (mp + mc);
          const vc = (mp * pAlong + mc * c.v + mp * e * (pAlong - c.v)) / (mp + mc);
          const lo = Math.max(plat - phw, c.lat - chw), hi = Math.min(plat + phw, c.lat + chw), mid = (lo + hi) / 2;
          // off-centre: the cars glance off each other sideways
          const off = clamp((mid - plat) / Math.max(0.3, phw), -1, 1), offC = clamp((mid - c.lat) / Math.max(0.3, chw), -1, 1);
          const dAcrossP = -off * Math.abs(vp - pAlong) * DEFLECT, dAcrossC = -offC * Math.abs(vc - c.v) * DEFLECT;
          player.setRoadVelocity(vp, pAcross + dAcrossP);
          if (player.crash) player.crash(vp - pAlong, dAcrossP, dir * phl, mid - plat, false);
          const dvc = vc - c.v;
          c.v = Math.max(0, vc);
          c.vlat += dAcrossC;
          this.damageCar(c, Math.hypot(dvc, dAcrossC), dir > 0 ? 'rear' : 'front');
          // the traffic car's own spin from where it was struck
          const rA = -dir * chl, rC = mid - c.lat;
          const spin = (12 * (rA * dAcrossC - rC * dvc)) / (c.length * c.length + c.width * c.width) * NPC_SPIN;
          c.pendingSpin = clamp(spin, -3, 3);
        }
        // Separate along the road, heavier car moves less.
        const share = mc / (mp + mc);
        const h = player.road.heading(pz);
        player.x -= Math.sin(h) * dir * oz * share;
        player.z -= Math.cos(h) * dir * oz * share;
        c.z += dir * oz * (1 - share);
        if (intensity > 4) {
          // Out of control: off to the shoulder on the side it was struck toward (the nearer one
          // for a hit square on), harder the faster the hit (knock, stepHit).
          const side = Math.abs(dlat) > 0.3 ? (dlat > 0 ? 1 : -1) : (c.lat >= 0 ? 1 : -1);
          this.knock(c, side, clamp((intensity - 4) / 22, 0, 1), c.pendingSpin || 0);
        }
        c.pendingSpin = 0;
      } else {
        // Side to side.
        kind = 'side';
        c.scored = true;                       // no near-miss money for a car that was touched
        const dir = dlat > 0 ? 1 : -1;        // +1: the car is to the player's left
        const closing = (pAcross - c.vlat) * dir;
        const rub = Math.abs(pAlong - c.v);
        intensity = Math.max(0, closing) * 1.6 + rub * 0.06;
        const share = mc / (mp + mc);
        if (closing > 0) {
          const e = 0.3;
          const vp = pAcross - (1 + e) * closing * dir * share;
          const vc = c.vlat + (1 + e) * closing * dir * (1 - share);
          const dAlongP = -Math.sign(pAlong - c.v) * Math.min(rub, 2.5) * share;
          player.setRoadVelocity(pAlong + dAlongP, vp);
          // a swipe: some damage to both flanks, a little spin, the streak lives on (main.js)
          // (the scrape counts too: a share of the flanks' speed difference, as if it were a push)
          const scrape = -Math.sign(pAlong - c.v) * Math.min(rub, 15) * 0.3;
          if (player.crashContact) player.crashContact('side', dz, dlat, chl, chw, dAlongP + scrape, vp - pAcross);
          this.damageCar(c, Math.hypot(vc - c.vlat, scrape) * 0.6, 'side');
          c.vlat = vc;
        }
        const h = player.road.heading(pz);
        player.x -= Math.cos(h) * dir * ol * share;
        player.z += Math.sin(h) * dir * ol * share;
        c.lat += dir * ol * (1 - share);
        if (closing > 1.2 || (c.state === 0 && rub > 14)) {
          // Shoved off to the shoulder it was pushed toward: the harder the player turned into it,
          // the more violently (knock, stepHit).
          const jolt = clamp((closing - 1.2) / 6, 0, 0.85) + clamp(rub / 100, 0, 0.15);
          this.knock(c, dir, jolt, dir * (dz > 0 ? -1 : 1) * (0.3 + 1.2 * jolt));
        }
      }
      if (!worst || (kind === 'end' && worst.kind === 'side') || (kind === worst.kind && intensity > worst.intensity)) worst = { intensity, car: c, side: dlat > 0 ? 1 : -1, dz, kind };
    }
    return worst;
  }

  // Damage to a traffic car from its delta-v (m/s) at a contact on its 'front', 'rear' or
  // 'side' (damage.js's rule, one zone per end): it crumples there and darkens (cars.js).
  damageCar(c, dv, where) {
    const a = impactAmount(dv);
    if (a <= 0) return;
    if (where === 'front') c.crushF = Math.min(1, c.crushF + a);
    else if (where === 'rear') c.crushR = Math.min(1, c.crushR + a);
    else c.crushS = Math.min(1, c.crushS + a * 0.6);
    c.dmg = Math.min(1, Math.max(c.crushF, c.crushR, c.crushS) * 0.8 + (c.crushF + c.crushR + c.crushS) * 0.12);
  }

  // Scoring hooks: the player getting past cars. Calls back with
  // (kind, car) where kind is 'overtake' | 'nearMiss' | 'inches' | 'underTruck'.
  // `pass(car, gap, closing)` fires for every car passed, for the whoosh.
  trackPasses(player, onScore, onPass) {
    const pz = player.z, plat = player.lat;
    const pv = player.alongSpeed();
    const phw = player.halfWidth();
    for (let i = 0; i < this.cars.length; i++) {
      const c = this.cars[i];
      const dz = c.z - pz;
      const ahead = dz > 0;
      const reach = (c.length + player.length) / 2;
      if (Math.abs(dz) < reach + 2) {
        const gap = Math.abs(c.lat - plat) - phw - c.width / 2;
        if (gap < c.passGap) c.passGap = gap;
      }
      if (c.ahead === true && !ahead && c.state === 0) {
        const closing = pv - c.v;
        const gap = c.passGap;
        if (onPass && gap < 7) onPass(c, gap, closing);
        if (!c.scored && closing > 5) {
          c.scored = true;
          if (c.underTruck) onScore('underTruck', c);
          else if (gap < 0.45) onScore('inches', c);
          else if (gap < 1.25) onScore('nearMiss', c);
          else if (gap < 4.6) onScore('overtake', c);
        }
      }
      if (c.ahead === false && ahead) { c.scored = false; c.passGap = 99; c.underTruck = false; }
      if (dz > reach + 30) c.passGap = 99;
      c.ahead = ahead;
    }
  }

  // Is there traffic close enough for a lane change to count as a move?
  nearby(pz, range) {
    for (let i = 0; i < this.cars.length; i++) {
      if (Math.abs(this.cars[i].z - pz) < range && this.cars[i].state === 0) return true;
    }
    return false;
  }
}
