// Races: the player against three rivals over a set distance of open highway,
// traffic included. Rivals run the same physics as the player (Vehicle) and
// steer themselves. Logic only: main.js draws the rival cars from `rivals`.
import { CARS, RACE_DIFFICULTIES, PAINTS, GHOST, racePrize } from './data.js';
import { Vehicle, brakeG } from './vehicle.js';

const NAMES = ['Vega', 'Okafor', 'Lindqvist', 'Marlowe', 'Tanaka', 'Reyes', 'Novak', 'Adeyemi', 'Castell', 'Moreau', 'Iyer', 'Brandt'];
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const AHEAD = [0, 30, 60, 100, 140, 190, 250];   // meters ahead a rival reads the track
const PASS_TIME = 1.8;                         // seconds to clear a lane at race speed
const CROSS_TIME = 0.8;                        // seconds to cross a lane on the way to another
const NO_TRAFFIC = { cars: [] };

export class Race {
  constructor(road) {
    this.road = road;
    this.active = false;
    this.rivals = [];
    this.events = [];           // drained by the game: { type: 'count', n } | { type: 'go' } | { type: 'finish', position, prize, won }
    this.input = { throttle: 0, brake: 0, steer: 0, handbrake: false, analogSteer: true, nitro: false };
  }

  // def: a RACES entry. car: the player's CARS entry. up: the player's upgrade levels.
  start(def, player, car, up, dimsFor) {
    const road = this.road;
    this.def = def;
    this.car = car;
    this.active = true;
    this.phase = 'countdown';
    this.clock = 0;
    this.count = 3;
    this.time = 0;
    this.startZ = player.z;
    this.finishZ = player.z + def.length;
    this.finished = 0;          // rivals over the line before the player
    this.position = 1;
    this.result = null;
    this.endTimer = 0;
    this.events.length = 0;

    // Rivals drive the player's car or its neighbours in the lineup, with the
    // same upgrades, so the race is about driving rather than the garage.
    const at = CARS.indexOf(car);
    const picks = [CARS[at], CARS[Math.max(0, at - 1)], CARS[Math.min(CARS.length - 1, at + 1)]].slice(0, def.rivals || 3);
    // Nearest lanes first, so a single rival lines up right alongside.
    const lanes = [3, 1, 4, 0, 2].filter((l) => l < road.laneCount && Math.abs(road.laneOffset(l) - player.lat) > 1.5).slice(0, picks.length);
    const names = NAMES.slice().sort(() => Math.random() - 0.5);
    this.skill = RACE_DIFFICULTIES.find(d => d.id === def.difficulty) || RACE_DIFFICULTIES[0];
    this.rivals = picks.map((rc, i) => {
      const v = new Vehicle(road);
      v.configure(car, up, dimsFor(rc.model));
      v.manual = true;
      v.reset(this.startZ, lanes[i], 0);
      const paints = PAINTS.filter((p) => !p.crate);
      return {
        vehicle: v, car: rc, name: names[i], paint: paints[Math.floor(Math.random() * paints.length)].hex,
        lane: lanes[i], nextLook: 0, done: false, finishTime: 0,
        launch: this.skill.launch + Math.random() * this.skill.reaction * 0.25,
        lanes: Array.from({ length: road.laneCount }, () => ({})),
        closure: null,
        ghostT: 0,               // > 0: passing through traffic (Hardcore: after a crash, or catching up out of sight)
        base: { power: v.stats.power, top: v.topSpeed },
      };
    });
    this.events.push({ type: 'count', n: 3 });       // the first light
    return this.rivals;
  }

  cancel() { this.active = false; this.rivals = []; this.phase = null; }

  // True while the player must be held on the line.
  get holding() { return this.active && this.phase === 'countdown'; }

  // Plan one reachable lane change at a time. A fast car behind can reach a
  // gap before us, and traffic already changing lanes occupies both corridors.
  planLine(r, player, traffic) {
    const road = this.road, v = r.vehicle, skill = this.skill;
    const along = v.alongSpeed();
    const mergeRoom = Math.max(15, along * PASS_TIME);
    const horizon = Math.max(skill.horizon, mergeRoom + along * skill.reaction);
    const current = clamp(Math.round((v.lat - road.laneOffset(0)) / road.laneWidth), 0, road.laneCount - 1);
    const samples = [0, 15, horizon * 0.5, horizon];
    for (let i = 0; i < r.lanes.length; i++) {
      const l = r.lanes[i];
      l.lat = road.laneOffset(i);
      l.closedAt = Infinity;
      let open = v.z;
      for (const d of samples) {
        let closed = v.z + d;
        if (!road.laneClosed(i, closed)) { open = closed; continue; }
        while (closed - open > 2) {
          const mid = (closed + open) * 0.5;
          if (road.laneClosed(i, mid)) closed = mid;
          else open = mid;
        }
        l.closedAt = closed;
        break;
      }
      l.room = Math.min(horizon, l.closedAt - v.z);
      l.projected = Math.min(horizon, Math.max(0, l.closedAt - v.z - mergeRoom));
      l.blocked = l.closedAt - v.z < mergeRoom;
      l.occupied = false;
      l.besideV = Infinity;      // slowest car alongside in this lane (gap seeking)
      l.crossing = false;        // taken even for the moment it takes to cross this lane
    }
    const observe = (lat, nextLat, z, speed, length, width) => {
      const dz = z - v.z, relative = speed - along;
      const half = (length + v.length) * 0.5;
      const predicted = dz + relative * skill.forecast;
      if (dz > horizon + half || Math.max(dz, predicted) < -half - 5) return;
      for (const l of r.lanes) {
        const margin = (width + v.width) * 0.5 + 0.25;
        if (l.lat < Math.min(lat, nextLat) - margin || l.lat > Math.max(lat, nextLat) + margin) continue;
        if (Math.min(dz, predicted) < half + 4 && Math.max(dz, predicted) > -half - 3) {
          l.occupied = true;
          if (Math.abs(dz) < half + 4) l.besideV = Math.min(l.besideV, speed);
        }
        const brief = dz + relative * CROSS_TIME;
        if (Math.min(dz, brief) < half + 4 && Math.max(dz, brief) > -half - 3) l.crossing = true;
        if (dz <= 0) continue;
        l.room = Math.min(l.room, Math.max(0, dz - half));
        // Look at the gap after time to move sideways as well as time to react.
        const passGap = dz - half + Math.min(0, relative) * (1 + skill.forecast);
        l.projected = Math.min(l.projected, Math.max(0, passGap));
      }
    };
    for (const c of traffic.cars) {
      const merging = skill.forecast > 0 && c.state !== 1 && c.change < 1 && Number.isInteger(c.toLane);
      observe(c.lat, merging ? road.laneOffset(c.toLane) : c.lat, c.z, c.v, c.length, c.width);
    }
    for (const other of this.rivals) {
      if (other === r) continue;
      const o = other.vehicle;
      observe(o.lat, skill.forecast ? road.laneOffset(other.lane) : o.lat, o.z, o.alongSpeed(), o.length, o.width);
    }
    if (!this.ghost) observe(player.lat, player.lat, player.z, player.alongSpeed(), player.length, player.width);

    // On the oval, set up wide before turn-in and favor the inside through the bend.
    const bend = road.curvature?.(v.z) || 0;
    const nextBend = road.curvature?.(v.z + skill.horizon * 0.45) || 0;
    // (Wide means one lane in from the wall: from the outside lane a car drifts onto the wall
    // at turn-in and sticks there at a crawl for the whole bend.)
    const line = bend > 0.001 ? road.laneCount - 1 : nextBend > 0.001 ? 1 : current;
    // Hardcore looks across the whole road for the best lane, not just the next one over,
    // and steps toward it through the lanes between.
    let goal = current;
    if (skill.seek) {
      let goalScore = r.lanes[current].projected;
      for (const dir of [-1, 1]) {
        for (let i = current + dir; i >= 0 && i < road.laneCount; i += dir) {
          if (r.lanes[i].blocked) break;
          const s = r.lanes[i].projected - Math.abs(i - current) * 12 - Math.abs(i - line) * (road.curvature ? 18 * skill.forecast : 0);
          if (s > goalScore + 25) { goal = i; goalScore = s; }
        }
      }
    }
    const toward = Math.sign(goal - current);
    const gain = goal !== current ? r.lanes[goal].projected - r.lanes[current].projected : 0;
    let best = current, bestScore = -Infinity;
    for (let i = Math.max(0, current - 1); i <= Math.min(current + 1, road.laneCount - 1); i++) {
      const l = r.lanes[i];
      // On the way to a better lane (Hardcore), a lane only has to be clear for the
      // moment it takes to cross it.
      const passing = toward && i - current === toward && i !== goal;
      if (l.blocked || (i !== current && (passing ? l.crossing : l.occupied))) continue;
      // Mid-bend at the limit of grip, a move to the outside runs wide into the wall.
      if (Math.abs(bend) > 0.001 && (i - current) * bend < 0) continue;
      // and the outside lane into a bend leaves no room to run wide.
      const turning = Math.abs(bend) > 0.001 ? bend : nextBend;
      if (Math.abs(turning) > 0.001 && i === (turning > 0 ? 0 : road.laneCount - 1) && i !== current) continue;
      const exit = r.lanes[i + Math.sign(i - current)];
      // A skilled driver can start threading past two queues before reaching
      // the first one. Only credit the second opening if the first is usable.
      const escape = exit && !exit.blocked && !exit.occupied && l.room > 20
        ? Math.max(0, exit.projected - l.projected) * skill.forecast * 0.22 : 0;
      const score = l.projected + escape - Math.abs(i - r.lane) * (8 + 15 * skill.reaction)
        - Math.abs(i - line) * (road.curvature ? 18 * skill.forecast : 0)
        + (toward && i - current === toward ? gain * 0.5 : 0);
      if (score > bestScore) { best = i; bestScore = score; }
    }
    // Boxed in behind a slower car with the way over taken: drop back behind the car
    // alongside and swing out, instead of sitting in the queue.
    r.seek = Infinity;
    if (toward && best === current && r.lanes[current].room < 45 && gain > 40) {
      const next = r.lanes[current + toward];
      if (next.occupied && !next.blocked && Number.isFinite(next.besideV)) r.seek = Math.max(0, next.besideV - 5);
    }
    r.lane = best;
    r.closure = r.lanes[current];
  }

  // Check the actual corridor every physics step. The lane forecast helps pick
  // a pass, but should not brake for a car that is still in a different lane.
  trafficLimit(r, player, traffic) {
    const v = r.vehicle, road = this.road;
    const along = v.alongSpeed(), halfWidth = v.halfWidth(), halfLength = v.halfLength();
    const goal = road.laneOffset(r.lane), side = Math.sign(goal - v.lat);
    const across = v.acrossSpeed() * side;
    const decel = brakeG(v.stats) * v.surface * 9.81 * 0.72;
    const reaction = Math.min(0.35, this.skill.reaction);
    let target = Infinity;
    let room = Infinity;
    const limit = (gap, speed) => {
      // In the time before we react, a moving leader uses up only the closing distance.
      const closing = Math.max(0, along - speed);
      const space = Math.max(0, gap - 4 - Math.max(0, speed) * 0.25 - closing * reaction);
      target = Math.min(target, Math.max(0, speed + Math.sqrt(2 * decel * space)));
      room = Math.min(room, gap);
    };
    const observe = (lat, nextLat, z, speed, length, width) => {
      const margin = halfWidth + width * 0.5 + 0.25;
      if (z <= v.z || Math.abs(lat - v.lat) > margin) return;
      const gap = z - v.z - halfLength - length * 0.5;
      room = Math.min(room, gap);
      // A pass can clear the leader sideways before it needs slowing for.
      const lateralGap = margin - (v.lat - lat) * side;
      const timeToClear = across > 0.35 ? Math.min(PASS_TIME, lateralGap / across + 0.25) : PASS_TIME;
      if ((goal - lat) * side > margin && (goal - nextLat) * side > margin
        && gap > 8 + Math.max(0, along - speed) * timeToClear) return;
      limit(gap, speed);
    };
    for (const c of traffic.cars) {
      const merging = c.state !== 1 && c.change < 1 && Number.isInteger(c.toLane);
      observe(c.lat, merging ? road.laneOffset(c.toLane) : c.lat, c.z, c.v, c.length, c.width);
    }
    for (const other of this.rivals) {
      if (other === r) continue;
      const o = other.vehicle;
      observe(o.lat, road.laneOffset(other.lane), o.z, o.alongSpeed(), o.length, o.width);
    }
    if (!this.ghost) observe(player.lat, player.lat, player.z, player.alongSpeed(), player.length, player.width);
    const closure = r.closure;
    if (closure && Number.isFinite(closure.closedAt) && Math.abs(v.lat - closure.lat) < road.laneWidth * 0.5) {
      limit(closure.closedAt - v.z - halfLength, 0);
    }
    return { target, room };
  }

  // Hardcore keeps its drivers on the player's pace (2026-12-04, owner: Hardcore must beat
  // you no matter what). A driver behind the player, or not yet `lead` meters ahead, gets
  // more power and top speed: `catchup` more power and `catchupTop` more top speed for
  // every 120 m short, up to three times that. Out of sight behind (`ghostBehind` m) it
  // passes through traffic, as the player does after a crash, and its damage is mended.
  // Ahead by `lead` or more it drives on its own.
  pace(r, dt, player) {
    const v = r.vehicle, skill = this.skill;
    if (!skill.catchup) return;
    const ahead = v.z - player.z;
    const short = clamp((skill.lead - ahead) / 120, 0, 3);
    v.stats.power = r.base.power * (1 + skill.catchup * short);
    v.topSpeed = r.base.top * (1 + skill.catchupTop * short);
    if (ahead < -skill.ghostBehind && this.phase === 'racing') {
      r.ghostT = Math.max(r.ghostT, 0.2);
      if (v.damage.overall > 0) v.damage.reset();
    }
    if (skill.nitroFill) v.addNitro(dt / skill.nitroFill);
  }

  drive(r, dt, player, traffic) {
    const v = r.vehicle, road = this.road, input = this.input, skill = this.skill;
    this.pace(r, dt, player);
    if (r.ghostT > 0) { r.ghostT -= dt; traffic = NO_TRAFFIC; }
    r.nextLook -= dt;
    if (r.nextLook <= 0) {
      r.nextLook = skill.reaction;
      this.planLine(r, player, traffic);
    }
    const look = Math.max(12 * (skill.look || 0.6) / 0.6, v.speed * (skill.look || 0.6));      // shorter: quicker lane changes
    const err = road.laneOffset(r.lane) - v.lat;
    const want = road.heading(v.z + look) + Math.atan2(err, look);
    const lock = v.lock;
    // On a circuit the track bends under the car: steer for the bend up front
    // instead of waiting to drift wide.
    const k = road.curvature ? road.curvature(v.z) : 0;
    input.steer = clamp(((want - v.yaw - (v.yawRate - v.vz * k) * 0.25) * 0.26 + k * v.wheelbase) / lock, -1, 1);
    const clearance = this.trafficLimit(r, player, traffic);
    let target = Math.min(clearance.target, r.seek ?? Infinity);
    // Corners: the fastest the tires and the banking allow, braked for in time.
    if (road.curvature) {
      for (let i = 0; i < AHEAD.length; i++) {
        const d = AHEAD[i], kk = Math.abs(road.curvature(v.z + d));
        if (kk < 1e-4) continue;
        const bank = road.banking ? Math.sin(road.banking(v.z + d)) : 0;
        const corner = Math.sqrt((skill.cornerGrip * v.stats.cornerGrip * v.surface * 9.81 + 9.81 * bank) / kk);
        target = Math.min(target, Math.sqrt(corner * corner + 2 * v.stats.brake * 9.81 * skill.cornerBrake * d));
      }
    }
    // Steering at full lock into a bend and still running wide: lift until the car holds its line.
    if (k && Math.abs(input.steer) > 0.98 && input.steer * k > 0 && (road.laneOffset(r.lane) - v.lat) * Math.sign(k) > 0.5 && v.acrossSpeed() * k < 0) target = Math.min(target, v.speed - 1.5);
    const launchThrottle = clamp((this.time - r.launch) / skill.throttleRamp, 0.15, 1);
    input.throttle = v.speed < target ? launchThrottle : 0;
    input.brake = v.speed > target + 0.5 ? clamp((v.speed - target) / 6, 0.12, 1) : 0;
    if (v.shiftTimer <= 0) {
      if (v.rpm >= skill.shiftRpm && input.throttle > 0.5) v.shiftUp();
      else if (v.rpm < 0.46) v.shiftDown();
    }
    input.nitro = input.throttle > 0.9 && !input.brake && Math.abs(err) < 1.2
      && clearance.room > 30 + skill.reaction * 40 && v.speed > 6 + 20 * skill.reaction;
    v.step(dt, input);
    const hit = traffic === NO_TRAFFIC ? null : traffic.collide(v, false);
    // Hardcore: a crash leaves the driver a ghost for a moment, by the player's rule (GHOST).
    if (skill.ghost && hit && hit.intensity >= GHOST.minHit) r.ghostT = GHOST.seconds;
    v.events.length = 0;
    // Get a wrecked AI driver moving again after a crash.
    if (v.damage.wrecked) { v.damage.reset(); v.setRoadVelocity(Math.min(v.alongSpeed(), 4), 0); v.yaw = road.heading(v.z); v.yawRate = 0; v.knock = 0; }
  }

  // Two cars in the race touching (the player and a rival, or two rivals). Until 2026-11-21
  // they were only shoved apart sideways; now a nose into a tail is a crash with momentum
  // shared by mass, and both cars take damage and spin by the rules of traffic.js
  // (Vehicle.crashContact). Returns the contact for the game's feedback, { kind: 'end' |
  // 'side', intensity, car, side, dz, rival: true } (traffic.collide's shape), or null.
  separate(a, b) { return contact(this.road, a, b); }

  // One physics step. Call after the player's own step. Returns the player's hardest contact
  // with a rival this step (separate()), or null.
  update(dt, player, traffic) {
    if (!this.active) return null;
    this.clock += dt;
    if (this.phase === 'countdown') {
      const n = 3 - Math.floor(this.clock / 0.9);
      if (n !== this.count && n >= 1) { this.count = n; this.events.push({ type: 'count', n }); }
      if (this.clock >= 2.7) { this.phase = 'racing'; this.count = 0; this.time = 0; this.events.push({ type: 'go' }); }
      return null;
    }
    if (this.phase === 'finished') {
      this.endTimer -= dt;
      for (const r of this.rivals) this.drive(r, dt, player, traffic);
      if (this.endTimer <= 0) { this.active = false; this.events.push({ type: 'end' }); }
      return null;
    }
    this.time += dt;
    let ahead = 0;
    for (const r of this.rivals) {
      // A slower reaction off the line for each driver.
      if (this.time >= r.launch) this.drive(r, dt, player, traffic);
      if (!r.done && r.vehicle.z >= this.finishZ) { r.done = true; r.finishTime = this.time; this.finished++; }
      if (r.vehicle.z > player.z) ahead++;
    }
    let hit = null;
    for (let i = 0; i < this.rivals.length; i++) {
      const ri = this.rivals[i];
      const c = this.ghost || ri.ghostT > 0 ? null : this.separate(player, ri.vehicle);      // (main.js: a ghost after a crash passes through)
      if (c && (!hit || (c.kind === 'end' && hit.kind === 'side') || (c.kind === hit.kind && c.intensity > hit.intensity))) hit = c;
      for (let j = i + 1; j < this.rivals.length; j++) if (!(ri.ghostT > 0) && !(this.rivals[j].ghostT > 0)) this.separate(ri.vehicle, this.rivals[j].vehicle);
    }
    this.position = 1 + ahead;
    if (player.z >= this.finishZ) {
      const position = 1 + this.finished;
      const prize = racePrize(this.def, this.skill, position, this.car);
      const xp = Math.round(racePrize(this.def, { ...this.skill, purse: this.skill.xpPurse }, position) / 30);
      this.position = position;
      this.result = { position, prize, won: position === 1, time: this.time };
      this.phase = 'finished';
      this.endTimer = 6;
      this.events.push({ type: 'finish', position, prize, xp, won: position === 1, time: this.time });
    }
    return hit;
  }

  // What the HUD shows, or null with no race on.
  view(player) {
    if (!this.active) return null;
    return {
      phase: this.phase, count: this.count, position: this.position, total: this.rivals.length + 1,
      remaining: Math.max(0, this.finishZ - player.z), time: this.time, length: this.def.length, name: this.def.name,
      // Lap races: which lap the player is on, out of how many.
      lap: this.def.laps ? Math.min(this.def.laps, Math.floor(Math.max(0, player.z - this.startZ) / this.def.lapLength) + 1) : 0, laps: this.def.laps || 0,
      won: this.result ? this.result.won : false, prize: this.result ? this.result.prize : 0,
    };
  }
}

// The contact of two cars in a race (Race.separate), and of the highway's AI drivers with you and
// with each other (bounty.js; the Roblox version's Rivals does the same). road: for its heading.
export function contact(road, a, b) {
  const dz = b.z - a.z, dl = b.lat - a.lat;
  const ahl = a.halfLength() * 0.94, bhl = b.halfLength() * 0.94, ahw = a.halfWidth() * 0.92, bhw = b.halfWidth() * 0.92;
  const oz = ahl + bhl - Math.abs(dz);
  if (oz <= 0) return null;
  const ol = ahw + bhw - Math.abs(dl);
  if (ol <= 0) return null;
  const h = road.heading(a.z);
  const aA = a.alongSpeed(), aX = a.acrossSpeed(), bA = b.alongSpeed(), bX = b.acrossSpeed();
  const ma = a.stats.mass, mb = b.stats.mass, share = mb / (ma + mb);
  let kind = 'end', intensity;
  if (oz < ol) {
    const dir = dz > 0 ? 1 : -1;
    const closing = (aA - bA) * dir;
    intensity = Math.max(0, closing);
    if (closing > 0) {
      const e = 0.12;
      const va = (ma * aA + mb * bA - mb * e * (aA - bA)) / (ma + mb), vb = (ma * aA + mb * bA + ma * e * (aA - bA)) / (ma + mb);
      a.setRoadVelocity(va, aX); b.setRoadVelocity(vb, bX);
      a.crashContact('end', dz, dl, bhl, bhw, va - aA, 0);
      b.crashContact('end', -dz, -dl, ahl, ahw, vb - bA, 0);
    }
    a.x -= Math.sin(h) * dir * oz * share; a.z -= Math.cos(h) * dir * oz * share;
    b.x += Math.sin(h) * dir * oz * (1 - share); b.z += Math.cos(h) * dir * oz * (1 - share);
  } else {
    kind = 'side';
    const dir = dl >= 0 ? 1 : -1;
    const closing = (aX - bX) * dir;
    intensity = Math.max(0, closing) * 1.6 + Math.abs(aA - bA) * 0.06;
    if (closing > 0) {
      const e = 0.3;
      const va = aX - (1 + e) * closing * dir * share, vb = bX + (1 + e) * closing * dir * (1 - share);
      a.setRoadVelocity(aA, va); b.setRoadVelocity(bA, vb);
      a.crashContact('side', dz, dl, bhl, bhw, 0, va - aX);
      b.crashContact('side', -dz, -dl, ahl, ahw, 0, vb - bX);
    }
    const push = ol * 0.5;
    a.x -= Math.cos(h) * dir * push; a.z += Math.sin(h) * dir * push;
    b.x += Math.cos(h) * dir * push; b.z -= Math.sin(h) * dir * push;
  }
  return { kind, intensity, car: b, side: dl > 0 ? 1 : -1, dz, rival: true };
}
