// Police for the Steal the Heat modes (heat.js): patrol cars and interceptors that run
// the same Vehicle physics as the player and steer themselves (after race.js's rivals),
// roadblocks across the road, spike strips in a lane, and a helicopter. Logic only, no
// three.js: heatview.js draws whatever is in `units`, `blocks`, `spikes` and `heli`.
//
// Every number is in HEAT (heat.js).
import { CARS } from './data.js';
import { Vehicle } from './vehicle.js';
import { HEAT } from './heat.js';
import { CRASH } from './crash.js';

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const rnd = (a, b) => a + Math.random() * (b - a);

export class Police {
  constructor(road) {
    this.road = road;
    this.units = [];          // moving police: { id, kind, role, vehicle, ghost, lane, ... }
    this.blocks = [];         // roadblocks: { z, gap, units: [...], warned, passed }
    this.spikes = [];         // spike strips: { z, lane, lat, hit }
    this.heli = { on: false, x: 0, y: 0, z: 0, k: 0 };
    this.others = [];         // what traffic must treat as cars on the road (traffic.others)
    this.nextId = 1;
    this.spawnClock = 0;
    this.nextBlockZ = null;
    this.nextSpikeZ = null;
  }

  // player: the player's Vehicle. carDef / up: the player's car and upgrades, which the
  // police perform like (as race rivals do). dimsFor(model): a model's manifest dimensions.
  setup(carDef, up, dimsFor) { this.carDef = carDef; this.up = up; this.dimsFor = dimsFor; }

  clear() {
    this.units.length = 0; this.blocks.length = 0; this.spikes.length = 0; this.others.length = 0;
    this.heli.on = false; this.heli.k = 0;
    this.nextBlockZ = null; this.nextSpikeZ = null;
    this.spawnClock = HEAT.dispatch;
  }

  get count() { return this.units.length + this.blocks.reduce((a, b) => a + b.units.length, 0); }

  _vehicle(kind) {
    const body = CARS.find((c) => c.id === (kind === 'interceptor' ? HEAT.interceptorCar : HEAT.patrolCar)) || CARS[0];
    const v = new Vehicle(this.road);
    v.configure(this.carDef, this.up, this.dimsFor(body.model));
    const perf = kind === 'interceptor' ? HEAT.interceptorPerf : HEAT.patrolPerf;
    v.stats.power *= perf; v.topSpeed *= Math.cbrt(perf);
    v.stats.drive = 'AWD';
    return { v, body };
  }

  // A car joins, out of view behind the player, in a lane clear of traffic.
  spawn(kind, player, traffic) {
    const road = this.road;
    const z = player.z - HEAT.spawnBehind;
    const lanes = [0, 1, 2, 3, 4].filter((l) => l < road.laneCount && !road.laneClosed(l, z) && !road.laneClosed(l, z + 60));
    lanes.sort(() => Math.random() - 0.5);
    let lane = null;
    for (const l of lanes) {
      const lat = road.laneOffset(l);
      if (traffic.cars.some((c) => Math.abs(c.lat - lat) < 2.5 && c.z - z > -30 && c.z - z < 90)) continue;     // room ahead to get going
      if (this.units.some((u) => Math.abs(u.vehicle.lat - lat) < 2.5 && Math.abs(u.vehicle.z - z) < 20)) continue;
      lane = l; break;
    }
    if (lane === null) return null;
    const { v, body } = this._vehicle(kind);
    v.reset(z, lane, clamp(player.alongSpeed() + HEAT.spawnPace, 25, v.topSpeed * 1.1));
    const u = {
      id: this.nextId++, kind, role: 'chase', vehicle: v, body, lane, nextLook: 0, room: 999,
      respond: HEAT.respond, lost: false, basePower: v.stats.power, baseTop: v.topSpeed, baseDrag: v.stats.drag, outT: 0, yieldT: 0,
      maneuver: null, maneuverTime: 0,
      ghost: { z: v.z, lat: v.lat, length: v.length, width: v.width, v: v.speed, police: true },
    };
    this.units.push(u);
    return u;
  }

  // Roles: at 1 star the patrol tails you; from 2 stars one patrol pulls alongside;
  // interceptors pair up, one getting ahead and braking, one attacking from alongside.
  assignRoles(stars) {
    let flank = stars >= 2 ? 1 : 0, block = 0;
    for (const u of this.units) {
      if (u.lost) { u.role = 'search'; continue; }
      if (u.kind === 'interceptor') { u.role = block === 0 ? 'block' : 'flank'; block++; }
      else if (flank > 0 && stars < 3) { u.role = 'flank'; flank--; }
      else u.role = 'chase';
    }
  }

  // Once a frame: who should be on the road at this star level, roadblocks and
  // spikes ahead, the helicopter, and cars that have dropped out. seen: from last frame.
  manage(dt, stars, player, traffic, seen, tunnel) {
    const want = HEAT.units[stars] || HEAT.units[0];
    // Cars far behind and out of sight leave; at 0 stars they all go once out of sight.
    for (let i = this.units.length - 1; i >= 0; i--) {
      const u = this.units[i], d = player.z - u.vehicle.z;
      const gone = (d > HEAT.despawnBehind) || (stars === 0 && Math.abs(d) > HEAT.sightRange) || d < -900;
      if (gone && u.respond <= 0) this.units.splice(i, 1);
    }
    // Reinforcements come while you are seen (or right after a new star): unseen, they have lost you.
    this.spawnClock -= dt;
    const kinds = { patrol: 0, interceptor: 0 };
    for (const u of this.units) if (!u.lost) kinds[u.kind]++;
    if (this.spawnClock <= 0 && (seen || this.units.length === 0 || this.fresh) && this.count < HEAT.maxPolice) {
      const need = kinds.interceptor < want.interceptor ? 'interceptor' : kinds.patrol < want.patrol ? 'patrol' : null;
      if (need && this.spawn(need, player, traffic)) { this.spawnClock = HEAT.spawnGap; this.fresh = false; }
    }
    this.assignRoles(stars);

    // Roadblocks (signposted) and spike strips ahead, from 4 stars.
    const road = this.road;
    if (stars >= HEAT.roadblockStars) {
      if (this.nextBlockZ === null || this.nextBlockZ < player.z + HEAT.roadblockWarn) this.nextBlockZ = player.z + rnd(HEAT.roadblockWarn + 350, HEAT.roadblockEvery[0]);
      if (this.nextBlockZ - player.z < 650 && this.blocks.length === 0) {
        const b = this.placeBlock(this.nextBlockZ, traffic);
        this.nextBlockZ = b ? b.z + rnd(HEAT.roadblockEvery[0], HEAT.roadblockEvery[1]) : this.nextBlockZ + 100;
      }
      if (this.nextSpikeZ === null) this.nextSpikeZ = player.z + rnd(HEAT.spikeEvery[0], HEAT.spikeEvery[1]) * 0.5;
      if (player.z > this.nextSpikeZ - HEAT.spikeAhead) {
        const z = this.nextSpikeZ;
        let lane = clamp(Math.round(player.lat / road.laneWidth + (road.laneCount - 1) / 2), 0, road.laneCount - 1);
        if (road.laneClosed(lane, z) || this.blocks.some((b) => Math.abs(b.z - z) < 120)) lane = -1;
        if (lane >= 0 && !road.zoneAt(z).tunnel) this.spikes.push({ z, lane, lat: road.laneOffset(lane), hit: false });
        this.nextSpikeZ = z + rnd(HEAT.spikeEvery[0], HEAT.spikeEvery[1]);
      }
    } else { this.nextBlockZ = null; this.nextSpikeZ = null; }
    for (let i = this.blocks.length - 1; i >= 0; i--) if (player.z - this.blocks[i].z > 220) this.blocks.splice(i, 1);
    for (let i = this.spikes.length - 1; i >= 0; i--) if (player.z - this.spikes[i].z > 150) this.spikes.splice(i, 1);

    // The helicopter: over and a little behind you from 5 stars.
    const H = this.heli;
    const on = stars >= HEAT.heliStars;
    if (on && !H.on) { H.z = player.z - 160; H.x = road.centerX(H.z) + 30; H.y = road.height(player.z) + 70; }
    H.on = on;
    H.k = clamp(H.k + (on ? dt : -dt) / 2, 0, 1);
    if (H.k > 0) {
      const tz = player.z - 22, tx = player.x + Math.cos(road.heading(player.z)) * 6, ty = road.height(player.z) + 42;
      const a = Math.min(1, dt * 1.1);
      H.z += (tz - H.z) * a; H.x += (tx - H.x) * a; H.y += (ty - H.y) * a;
      H.light = !tunnel;
    }
    this.others.length = 0;
    for (const u of this.units) this.others.push(u.ghost);
    for (const b of this.blocks) for (const u of b.units) this.others.push(u.ghost);
  }

  // Police cars across four of the five lanes, angled, leaving one edge lane open.
  placeBlock(z, traffic) {
    const road = this.road, n = road.laneCount;
    for (let tries = 0; tries < 6; tries++, z += 100) {
      if (road.zoneAt(z).tunnel || road.zoneAt(z - 60).tunnel) continue;
      const order = Math.random() < 0.5 ? [0, n - 1] : [n - 1, 0];
      const gap = order.find((g) => !road.laneClosed(g, z) && !road.laneClosed(g, z - 40) && !road.laneClosed(g, z + 40));
      if (gap === undefined) continue;
      // the blocked span: from the gap lane's inner edge to the far barrier
      const w = road.laneWidth, edge = road.wallOffset - 0.15;
      const from = gap === 0 ? road.laneOffset(0) + w / 2 : -edge;
      const to = gap === 0 ? edge : road.laneOffset(n - 1) - w / 2;
      const cars = Math.min(HEAT.roadblockCars, HEAT.maxPolice - this.units.length);
      if (cars < 2) return null;
      const b = { z, gap, gapLat: road.laneOffset(gap), units: [], passed: false, warned: false };
      for (let i = 0; i < cars; i++) {
        const lat = from + ((to - from) * (i + 0.5)) / cars;
        const { v, body } = this._vehicle('patrol');
        v.reset(z, 2, 0);
        v.lat = lat; v.x = road.centerX(z) + lat;
        v.yaw = road.heading(z) + (i % 2 ? 1.2 : -1.2);
        v.stats.mass *= 4;      // parked, chocked: hard to shove
        b.units.push({ id: this.nextId++, kind: 'block', role: 'block', vehicle: v, body, parked: true,
          ghost: { z, lat, length: 5.2, width: (to - from) / cars, v: 0, police: true } });
      }
      // nothing of the traffic's parked in the block
      for (let i = traffic.cars.length - 1; i >= 0; i--) {
        const c = traffic.cars[i];
        if (Math.abs(c.z - z) < 14 && Math.abs(c.lat - b.gapLat) > 2.2) { traffic.pool.push(c); traffic.cars.splice(i, 1); }
      }
      this.blocks.push(b);
      return b;
    }
    return null;
  }

  // One physics step for every moving police car.
  step(dt, player, traffic) {
    for (const u of this.units) {
      this.drive(u, dt, player, traffic);
      const g = u.ghost; g.z = u.vehicle.z; g.lat = u.vehicle.lat; g.v = u.vehicle.alongSpeed();
    }
    const vs = this.units.map((u) => u.vehicle);
    for (let i = 0; i < vs.length; i++) for (let j = i + 1; j < vs.length; j++) separate(this.road, vs[i], vs[j]);
  }

  drive(u, dt, player, traffic) {
    const v = u.vehicle, road = this.road, input = this.input || (this.input = { throttle: 0, brake: 0, steer: 0, handbrake: false, analogSteer: true, nitro: false });
    const pz = player.z, pv = player.alongSpeed();
    const pLane = clamp(Math.round(player.lat / road.laneWidth + (road.laneCount - 1) / 2), 0, road.laneCount - 1);
    const behind = pz - v.z;                      // + : the player is ahead of this car
    // A new car keeps coming until it has had you in sight once (and gives up after 45 s);
    // then, out of sight for loseTime and done responding, it has lost you and eases off.
    u.age = (u.age || 0) + dt;
    const out = Math.abs(behind) > HEAT.sightRange;
    if (!u.sighted && !out) u.sighted = true;
    if (u.sighted) u.respond = Math.max(0, u.respond - dt);
    else if (u.age > 45) { u.respond = 0; u.sighted = true; }
    u.outT = out ? u.outT + dt : 0;
    if (!u.lost && u.respond <= 0 && u.outT > HEAT.loseTime) u.lost = true;
    if (u.lost && Math.abs(behind) < HEAT.sightRange * 0.6) { u.lost = false; u.outT = 0; }     // stumbled on you again
    // Sirens: the car ahead of a chasing police car pulls over (traffic.honk's rule).
    u.yieldT -= dt;
    if (!u.lost && u.yieldT <= 0 && behind > 0 && behind < 250) { u.yieldT = HEAT.yieldEvery; traffic.honk(v); }

    // Where it wants to be: a lane, and a place along the road relative to the player.
    let tLane = pLane, tGap = -HEAT.followGap;
    if (u.role === 'flank') {
      const sides = [pLane - 1, pLane + 1].filter((l) => l >= 0 && l < road.laneCount && !road.laneClosed(l, v.z + 40));
      tLane = sides.length ? sides.reduce((a, b) => (Math.abs(b - u.lane) < Math.abs(a - u.lane) ? b : a)) : pLane;
      tGap = pv >= HEAT.bustSpeed && (u.maneuver === 'pit' || u.maneuverTime <= 0) ? -HEAT.pitGap : 0;
    } else if (u.role === 'block') tGap = HEAT.blockAhead;
    else if (pv < HEAT.bustSpeed) tGap = -HEAT.pinGap;
    if (u.role === 'search') { tLane = u.lane; }

    // Lane choice: room ahead, pulled toward the target lane.
    u.nextLook -= dt;
    if (u.nextLook <= 0) {
      u.nextLook = 0.2;
      let best = u.lane, bestScore = -1e9;
      for (let l = 0; l < road.laneCount; l++) {
        if (road.laneClosed(l, v.z + 40) || road.laneClosed(l, v.z + 120)) continue;
        const lat = road.laneOffset(l);
        let room = 200;
        for (const c of traffic.cars) {
          const d = c.z - v.z;
          if (d > -8 && d < room && Math.abs(c.lat - lat) < 2.5) room = d;
        }
        for (const b of this.blocks) { const d = b.z - v.z; if (d > -6 && d < room && Math.abs(b.gapLat - lat) > 2) room = d; }
        // the player is not an obstacle to the car whose job is to get alongside or ahead
        const dp = pz - v.z;
        if (u.role === 'chase' && dp > -6 && dp < room && Math.abs(player.lat - lat) < 2.4) room = Math.max(room * 0.5, dp + 10);
        const score = Math.min(room, 140) - Math.abs(l - tLane) * (u.role === 'search' ? 0 : 34) - Math.abs(l - u.lane) * 12;
        if (score > bestScore) { bestScore = score; best = l; }
      }
      u.lane = best;
      u.room = 999;
      const lat = road.laneOffset(best);
      for (const c of traffic.cars) { const d = c.z - v.z; if (d > -4 && d < u.room && Math.abs(c.lat - lat) < 2.4) u.room = d; }
    }

    const lateralGap = Math.abs(v.lat - player.lat);
    const canAttack = !u.lost && u.role !== 'search' && pv >= HEAT.bustSpeed && u.room >= 14;
    const canBrakeCheck = canAttack && u.role !== 'flank' && u.lane === pLane
      && -behind > HEAT.bustBox && -behind < HEAT.brakeCheckRange && lateralGap < 2.2;
    const canPit = canAttack && u.role === 'flank' && u.lane === tLane && tLane !== pLane
      && Math.abs(behind - HEAT.pitGap) < HEAT.pitAlign && lateralGap < road.laneWidth + 0.5;
    const maneuver = this.chaseManeuver(u, dt, canBrakeCheck, canPit);

    // Speed: close the gap to the target place, never faster than the car can go.
    let target;
    if (u.role === 'search') target = v.topSpeed * 0.62;
    else {
      const err = pz + tGap - v.z;
      target = pv + clamp(err * 0.55, -14, 22);
      if (maneuver === 'brake') target = pv - HEAT.blockBrake;
      // Keep a following gap during ordinary pursuit.
      if (maneuver !== 'pit' && u.role !== 'block' && behind > 0 && lateralGap < 2.2) {
        const gap = behind - (v.length + player.length) / 2;
        target = Math.min(target, pv + Math.max(-6, (gap - (pv < HEAT.bustSpeed ? 1.2 : 3.5)) * 0.8));
      }
    }
    // Behind you and chasing: a rubber band (more power, more top speed, less drag) that
    // grows with the gap, so it closes even at your top speed; traffic is what holds it up.
    const help = !u.lost ? clamp((behind - 15) / 120, 0, 1) : 0;
    v.stats.power = u.basePower * (1 + HEAT.catchUp * help);
    v.topSpeed = u.baseTop * (1 + HEAT.topBoost * help);
    v.stats.drag = u.baseDrag * (1 - 0.25 * help);
    // a car right ahead in its lane: hold back rather than ram it (its siren is clearing it)
    if (u.room < 14) target = Math.min(target, Math.max(10, v.speed - 3));
    target = clamp(target, 0, v.topSpeed);

    const look = Math.max(12, v.speed * 0.6);
    const err = (maneuver === 'pit' ? player.lat : road.laneOffset(u.lane)) - v.lat;
    const want = road.heading(v.z + look) + Math.atan2(err, look);
    input.steer = clamp(((want - v.yaw - v.yawRate * 0.25) * 0.26) / v.lock, -1, 1);
    input.throttle = v.speed < target ? 1 : 0;
    input.brake = v.speed > target * 1.03 + 0.5 ? clamp((v.speed - target) / 6, 0.2, 1) : 0;
    input.nitro = false;
    v.step(dt, input);
    traffic.collide(v, false);
    v.events.length = 0;
  }

  chaseManeuver(u, dt, canBrakeCheck, canPit) {
    u.maneuverTime = Math.max(0, u.maneuverTime - dt);
    if (u.maneuver) {
      const aligned = u.maneuver === 'brake' ? canBrakeCheck : canPit;
      if (!aligned || u.maneuverTime === 0) {
        u.maneuver = null;
        u.maneuverTime = HEAT.maneuverCooldown;
      }
    } else if (u.maneuverTime === 0 && (canBrakeCheck || canPit)) {
      u.maneuver = canBrakeCheck ? 'brake' : 'pit';
      u.maneuverTime = canBrakeCheck ? HEAT.brakeCheckTime : HEAT.pitTime;
    }
    return u.maneuver;
  }

  // The player against every police car, moving or parked. Returns the hardest contact:
  // { kind: 'end' | 'side', intensity, car, side, dz, unit } or null (traffic.collide's rules).
  collide(player) {
    let worst = null;
    if (player.tumble && player.tumble.up > CRASH.high) return null;      // thrown clean over them (crash.js)
    const each = (u) => {
      const c = u.vehicle;
      const dz = c.z - player.z, dlat = c.lat - player.lat;
      const oz = player.halfLength() * 0.94 + c.halfLength() * 0.94 - Math.abs(dz);
      if (oz <= 0) return;
      const ol = player.halfWidth() * 0.92 + c.halfWidth() * 0.92 - Math.abs(dlat);
      if (ol <= 0) return;
      const h = this.road.heading(player.z);
      const pA = player.alongSpeed(), pX = player.acrossSpeed(), cA = c.alongSpeed(), cX = c.acrossSpeed();
      const mp = player.stats.mass, mc = c.stats.mass, share = mc / (mp + mc);
      let intensity, kind = 'end';
      if (oz < ol) {
        const dir = dz > 0 ? 1 : -1;
        const closing = (pA - cA) * dir;
        intensity = Math.max(0, closing);
        if (closing > 0) {
          const e = 0.12;
          player.setRoadVelocity((mp * pA + mc * cA - mc * e * (pA - cA)) / (mp + mc), pX);
          if (!u.parked) c.setRoadVelocity((mp * pA + mc * cA + mp * e * (pA - cA)) / (mp + mc), cX);
        }
        player.x -= Math.sin(h) * dir * oz * share; player.z -= Math.cos(h) * dir * oz * share;
        if (!u.parked) { c.x += Math.sin(h) * dir * oz * (1 - share); c.z += Math.cos(h) * dir * oz * (1 - share); }
      } else {
        kind = 'side';
        const dir = dlat > 0 ? 1 : -1;
        const closing = (pX - cX) * dir, rub = Math.abs(pA - cA);
        intensity = Math.max(0, closing) * 1.6 + rub * 0.06;
        if (closing > 0) {
          const e = 0.3;
          player.setRoadVelocity(pA, pX - (1 + e) * closing * dir * share);
          if (!u.parked) c.setRoadVelocity(cA, cX + (1 + e) * closing * dir * (1 - share));
        }
        player.x -= Math.cos(h) * dir * ol * share; player.z += Math.sin(h) * dir * ol * share;
        if (!u.parked) { c.x += Math.cos(h) * dir * ol * (1 - share); c.z -= Math.sin(h) * dir * ol * (1 - share); }
      }
      // whose fault: end on, the car behind ran into the one ahead; side on, the car that moved
      // across into the other (a parked roadblock car is never at fault)
      const sd = dlat > 0 ? 1 : -1;
      const fault = u.parked ? 'player' : kind === 'end' ? (dz > 0 ? 'player' : 'police') : (pX * sd >= -cX * sd ? 'player' : 'police');
      if (!worst || (kind === 'end' && worst.kind === 'side') || (kind === worst.kind && intensity > worst.intensity)) {
        worst = { kind, intensity, car: c, side: sd, dz, unit: u, fault };
      }
    };
    for (const u of this.units) each(u);
    for (const b of this.blocks) for (const u of b.units) each(u);
    return worst;
  }

  // Nearest police car along the road (metres, either way), or Infinity.
  nearest(player) {
    let d = Infinity;
    for (const u of this.units) d = Math.min(d, Math.abs(u.vehicle.z - player.z));
    for (const b of this.blocks) for (const u of b.units) d = Math.min(d, Math.abs(u.vehicle.z - player.z));
    return d;
  }

  // The bust rule (spec 4.5): slow with a police car close, or boxed in at any speed.
  pinned(player) {
    if (player.tumble) return false;          // out of the driver's hands (crash.js): nobody is busted in mid-air
    let left = false, right = false, ahead = false, close = false;
    const slow = player.speed < HEAT.bustSpeed;
    const check = (c) => {
      const dz = c.z - player.z, dlat = c.lat - player.lat;
      if (slow && Math.hypot(dz, dlat) < HEAT.bustNear) close = true;
      const gapZ = Math.abs(dz) - (c.length + player.length) / 2;
      if (Math.abs(dz) < (c.length + player.length) / 2 + 1 && Math.abs(dlat) > 1.2) {
        const gapLat = Math.abs(dlat) - (c.width + player.width) / 2;
        if (gapLat < HEAT.bustBox) { if (dlat > 0) left = true; else right = true; }
      }
      if (dz > 0 && Math.abs(dlat) < (c.width + player.width) / 2 && gapZ < HEAT.bustBox) ahead = true;
    };
    for (const u of this.units) check(u.vehicle);
    for (const b of this.blocks) for (const u of b.units) check(u.vehicle);
    return close || (left && right) || ahead;
  }
}

// Two cars side by side shoved apart sideways (race.js's rule).
function separate(road, a, b) {
  const dz = b.z - a.z;
  if (Math.abs(dz) > (a.length + b.length) / 2 * 0.92) return;
  const dl = b.lat - a.lat;
  const over = (a.width + b.width) / 2 - Math.abs(dl);
  if (over <= 0) return;
  const h = road.heading(a.z), dir = dl >= 0 ? 1 : -1, push = over * 0.5;
  a.x -= Math.cos(h) * dir * push; a.z += Math.sin(h) * dir * push;
  b.x += Math.cos(h) * dir * push; b.z -= Math.sin(h) * dir * push;
}
