// One road for everybody (docs/shared-highway-plan.md): the traffic, and other players' police. Each car
// of the traffic is driven by one player's computer, which tells the others' near it where it is a few
// times a second (online.js, 'road' messages); there it is `foreign` (traffic.js leaves it alone)
// and is carried on from that. A foreign car that this player touches, or whose own player has gone and
// left it nearest to this one, is taken over and driven here. Ported from the Roblox version
// (src/client/SharedRoad.luau, its decision D-084), with its numbers.
//
// Logic only: no three.js and no DOM (the tests drive it). heatmode.js calls update() and say() once a
// frame on the highway. What other computers say is believed only as far as it can be drawn.
import { TRAFFIC_TYPES, TRAFFIC_COLORS } from './traffic.js';
import { CARS } from './data.js';
import { HEAT } from './heat.js';

export const ROAD = {
  range: 1400,               // metres off that another player need not be told
  every: 0.1,                // seconds between two words about a car that is near somebody or up to something,
  seldom: 3,                 // and how many of those between two about any other
  close: 140,                // metres that is near
  late: 1.6, lost: 3.5,      // seconds without word before a car is taken over here, or given up
  catch: 8,                  // how fast a car in the wrong place is put right, a second
  snap: 30,                  // metres wrong that it is put right at once
  behind: 290, ahead: 1000,  // what this player keeps of the road (traffic.js BEHIND and AHEAD, and a little)
  drawnBehind: 60, drawnAhead: 560,      // what a player sees of it
  most: 40, units: 10, spikes: 6,        // in one word
  police: 900,               // metres off that another player's police are kept
};

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const turnTo = (a, b) => Math.atan2(Math.sin(b - a), Math.cos(b - a));
const r1 = (x) => Math.round(x * 10) / 10, r2 = (x) => Math.round(x * 100) / 100, r3 = (x) => Math.round(x * 1000) / 1000;
// Is one epoch later than another? (They are a byte, and go round.)
const later = (a, b) => { const d = (a - b + 256) % 256; return d > 0 && d < 128; };
const SLOT = 65536;                       // a car's key: the id of the player whose computer made it x this + its number

// ---------------------------------------------------------------- the words
// { t: the server's clock (ms), c: [car...], u: [police car...], s: [[z, lat]...] }
// car: [key, epoch, type, colour, z, lat, turn, speed, flags, lane (, nose, tail, flanks crushed
//       (, quaternion x y z w, height, middle))]       flags: 1 hit, 2 braking, 4 changing lanes, 8 blinking left, 16 right
//       (of a car that was hit, 8 and 16 say which shoulder it is pulling over to: traffic.js knock)
// police car: [tag, flags, z, lat, turn, speed]        flags: 1 an interceptor, 2 braking

export function carWord(c) {
  const side = c.state === 1 ? c.pull || 0 : c.blink;          // a car that was hit: the shoulder it is making for
  const w = [c.key, c.epoch, c.type, c.color, r1(c.z), r2(c.lat), r3(c.yaw), r1(c.v),
    (c.state === 1 ? 1 : 0) | (c.braking ? 2 : 0) | (c.change < 1 ? 4 : 0) | (side > 0 ? 8 : side < 0 ? 16 : 0), c.toLane];
  const B = c.body;
  if (B || c.dmg > 0) w.push(r2(c.crushF), r2(c.crushR), r2(c.crushS));
  if (B) w.push(r3(B.qx), r3(B.qy), r3(B.qz), r3(B.qw), r2(B.y), r2(B.com));
  return w;
}
// What another computer said of a car, or null if it makes no sense.
export function readCar(w, lanes) {
  if (!Array.isArray(w) || ![10, 13, 19].includes(w.length)) return null;
  for (let i = 0; i < w.length; i++) if (!Number.isFinite(w[i])) return null;
  const [key, epoch, type, color, z, lat, yaw, v, f, lane] = w;
  if (!Number.isInteger(key) || key < SLOT || !Number.isInteger(type) || type < 0 || type >= TRAFFIC_TYPES.length || !Number.isInteger(color) || color < 0 || color >= TRAFFIC_COLORS.length
    || !Number.isInteger(lane) || lane < 0 || lane >= lanes || Math.abs(lat) > 14 || v < 0 || v > 90) return null;
  return { key, epoch: epoch & 255, type, color, z, lat, yaw, v, hit: !!(f & 1), braking: !!(f & 2), changing: !!(f & 4), blink: f & 8 ? 1 : f & 16 ? -1 : 0, lane,
    crush: w.length > 10 ? [clamp(w[10], 0, 1), clamp(w[11], 0, 1), clamp(w[12], 0, 1)] : null, body: w.length > 13 ? w.slice(13).map((x) => clamp(x, -9, 9)) : null };
}

export class SharedRoad {
  // net: the OnlineSession (its roadWords, players, serverNow, local, send, you)
  constructor(road, traffic, net) {
    this.road = road; this.traffic = traffic; this.net = net;
    this.keyed = new Map();                 // the cars on the road, by their keys
    this.units = [];                        // other players' police: { key, t, said, body, vehicle, placed }
    this.spikes = [];                       // and their spike strips: { z, lat }
    this.spikesFrom = null; this.spikesAt = -1e9;
    this.since = 0; this.turn = 0; this.trim = 0; this.tag = 0;
    this.make = null;                       // (body) -> a Vehicle to draw a police car with (heatmode.js)
  }

  get mine() { return this.net.you ? this.net.you.id : 0; }

  // Where the other players on the highway are, along this player's road (z). `at`: this player's z.
  others(at) {
    const out = [];
    for (const p of this.net.players.values()) {
      const b = p.buf[p.buf.length - 1];
      if (b) out.push(this.net.local(b.z, at));
    }
    return out;
  }

  // Are there others near enough to share the road with?
  shared(z) { return this.others(z).some((o) => Math.abs(o - z) < ROAD.range); }

  drop(c) {
    const cars = this.traffic.cars, i = cars.indexOf(c);
    if (i >= 0) { cars.splice(i, 1); this.traffic.pool.push(c); }
  }

  // Drive a foreign car here from now on.
  claim(c) {
    const road = this.road;
    c.foreign = 0; c.said = null;
    c.epoch = (c.epoch + 1) & 255;
    c.fast = true;                         // say so at once
    const lane = clamp(Math.floor(c.lat / road.laneWidth + (road.laneCount - 1) / 2 + 0.5), 0, road.laneCount - 1);
    const middle = road.laneOffset(lane);
    c.lane = c.fromLane = c.toLane = lane; c.change = 1; c.blink = 0; c.blinkTime = 0;
    c.body = null;                         // (thrown on another's computer: it only slides here)
    if (c.state === 0) {
      c.yaw = 0; c.vlat = 0;
      const off = Math.abs(c.lat - middle), to = lane + (c.lat > middle ? 1 : -1);
      if (off > 0.15 && to >= 0 && to < road.laneCount) {
        // between two lanes: back into the nearer, as the end of a change from the other
        const k = 1 - off / road.laneWidth;
        c.fromLane = to; c.toLane = lane; c.lane = to;
        c.change = 0.5 - Math.sin(Math.asin(1 - 2 * k) / 3);        // where that is on the way (traffic.js smooth)
      }
    } else { c.hitAge = 0; c.yawRate = 0; c.vlat = 0; }
    c.cruise = Math.max(c.v, 18);
    c.nextChange = 5 + Math.random() * 12; c.stuck = 0;
  }

  // Word of the traffic from another player's computer, so many seconds old.
  hear(from, t, age, cars, z) {
    const T = this.traffic, mine = this.mine;
    for (const w of cars) {
      const r = readCar(w, this.road.laneCount);
      if (!r) continue;
      r.z = this.net.local(r.z, z);
      const at = r.z + r.v * clamp(age, 0, ROAD.late);
      let c = this.keyed.get(r.key);
      if (!c) {
        if (at < z - ROAD.behind || at > z + ROAD.ahead) continue;
        // two computers have each put a car in the same place: the first player's stays
        const o = T.cars.find((x) => !x.foreign && Math.abs(x.z - at) < 8 && Math.abs(x.lat - r.lat) < 2);
        if (o) { if (from < mine) this.drop(o); else continue; }
        if (T.cars.length > 120) continue;
        c = T.make(r.type, at, r.lane);
        c.color = r.color; c.cruise = r.v; c.lat = r.lat; c.yaw = r.yaw;
        c.key = r.key; c.epoch = r.epoch; c.foreign = from; c.t = -Infinity;
        T.cars.push(c);
        this.keyed.set(r.key, c);
      } else if (!c.foreign) {
        // taken over there: the later has it; and of two at once, the first player
        if (!later(r.epoch, c.epoch) && !(r.epoch === c.epoch && from < mine)) continue;
        c.foreign = from; c.t = -Infinity; c.body = null;
      } else if (c.foreign !== from && !later(r.epoch, c.epoch)) continue;
      if (t < c.t) continue;               // out of order
      c.foreign = from; c.epoch = r.epoch; c.t = t;
      c.said = r;
      c.v = r.v; c.lane = c.fromLane = c.toLane = r.lane;
      c.change = r.changing ? 0.5 : 1;
      c.blink = r.hit ? 0 : r.blink; c.braking = r.braking;
      c.state = r.hit ? 1 : 0;
      if (r.hit && r.blink) c.pull = r.blink;           // (so that, taken over here, it goes on to the same shoulder)
      if (r.crush) { [c.crushF, c.crushR, c.crushS] = r.crush; c.dmg = Math.min(1, Math.max(...r.crush) * 0.8 + (r.crush[0] + r.crush[1] + r.crush[2]) * 0.12); }
      if (r.body) {
        const [qx, qy, qz, qw, y, com] = r.body;
        if (!c.body) c.body = { qx, qy, qz, qw, y, com };
      } else c.body = null;
      this.mark(c);
    }
  }

  // How a foreign car is left at the end of update(): anything else by the next was done to it here.
  mark(c) { c.fv = c.v; c.flat = c.lat; c.fstate = c.state; c.fblink = c.blink; }
  touched(c) { return c.v !== c.fv || c.lat !== c.flat || c.state !== c.fstate || c.blink !== c.fblink; }

  hearPolice(from, t, units, spikes, z) {
    for (const w of units.slice(0, ROAD.units)) {
      if (!Array.isArray(w) || w.length !== 6 || w.some((x) => !Number.isFinite(x))) continue;
      const key = from * 256 + (w[0] & 255), at = this.net.local(w[2], z);
      if (Math.abs(at - z) > ROAD.police || Math.abs(w[3]) > 14) continue;
      let u = this.units.find((x) => x.key === key);
      if (!u) {
        const body = CARS.find((c) => c.id === (w[1] & 1 ? HEAT.interceptorCar : HEAT.patrolCar));
        if (!body || !this.make || this.units.length >= 16) continue;
        const v = this.make(body);
        u = { key, id: 'e' + key, body, vehicle: v, t: -Infinity, placed: false, ghost: { z: 0, lat: 0, length: v.length, width: v.width, v: 0 } };
        this.units.push(u);
      }
      if (t > u.t) { u.said = { z: at, lat: w[3], yaw: w[4], v: clamp(w[5], -20, 130), braking: !!(w[1] & 2) }; u.t = t; }
    }
    if (spikes.length || this.spikesFrom === from) {
      this.spikesFrom = from; this.spikesAt = t;
      this.spikes = spikes.slice(0, ROAD.spikes).filter((s) => Array.isArray(s) && Number.isFinite(s[0]) && Number.isFinite(s[1])).map((s) => ({ z: this.net.local(s[0], z), lat: clamp(s[1], -12, 12) }));
    }
  }

  // Once a frame on the highway or in the car park, after the physics. z: the player's.
  update(dt, z) {
    const T = this.traffic, net = this.net, now = net.serverNow(), cars = T.cars;
    this.keyed.clear();
    for (const c of cars) {
      if (c.key) this.keyed.set(c.key, c);
      if (c.foreign && this.touched(c)) this.claim(c);
    }
    for (const { from, d } of net.roadWords.splice(0)) {
      if (!d || !Number.isFinite(d.t) || Math.abs(now - d.t) > 3000 || !net.players.has(from)) continue;
      if (Array.isArray(d.c)) this.hear(from, d.t, (now - d.t) / 1000, d.c.slice(0, ROAD.most), z);
      this.hearPolice(from, d.t, Array.isArray(d.u) ? d.u : [], Array.isArray(d.s) ? d.s : [], z);
    }

    // the foreign cars, put where they must be by now
    let places = null;
    const k = 1 - Math.exp(-ROAD.catch * dt), kq = 1 - Math.exp(-14 * dt);
    for (let i = cars.length - 1; i >= 0; i--) {
      const c = cars[i], r = c.said;
      if (!c.foreign || !r) continue;
      const age = (now - c.t) / 1000;
      const at = r.z + r.v * clamp(age, 0, ROAD.late), lat = r.lat + (r.changing ? r.v * Math.sin(r.yaw) * clamp(age, 0, 0.3) : 0);
      if (c.z < z - ROAD.behind || c.z > z + ROAD.ahead || age > ROAD.lost) { cars.splice(i, 1); T.pool.push(c); continue; }
      if (age > ROAD.late) {
        // its player has left it: whoever is nearest to it now has it
        places = places || this.others(z);
        if (!places.some((o) => Math.abs(o - c.z) < Math.abs(z - c.z))) { this.claim(c); continue; }
      } else if (Math.abs(at - c.z) > ROAD.snap) { c.z = at; c.lat = lat; c.yaw = r.yaw; }
      else { c.z += (at - c.z) * k; c.lat += (lat - c.lat) * k; c.yaw += turnTo(c.yaw, r.yaw) * k; }
      if (c.body && r.body) {
        const B = c.body, [qx, qy, qz, qw, y, com] = r.body, s = B.qx * qx + B.qy * qy + B.qz * qz + B.qw * qw < 0 ? -1 : 1;
        B.qx += (qx * s - B.qx) * kq; B.qy += (qy * s - B.qy) * kq; B.qz += (qz * s - B.qz) * kq; B.qw += (qw * s - B.qw) * kq;
        const n = Math.hypot(B.qx, B.qy, B.qz, B.qw) || 1;
        B.qx /= n; B.qy /= n; B.qz /= n; B.qw /= n;
        B.y += (y - B.y) * kq; B.com = com;
      }
      this.mark(c);
    }

    // where two players come together there are twice the cars: they are taken away again unseen
    this.trim -= dt;
    if (this.trim <= 0) {
      this.trim = 0.4;
      if (cars.some((c) => c.foreign) && cars.length > T.wanted() * 1.15) {
        places = places || this.others(z);
        const sees = (o, c) => c.z > o - ROAD.drawnBehind && c.z < o + ROAD.drawnAhead;
        const spare = cars.find((c) => !c.foreign && !sees(z, c) && !places.some((o) => sees(o, c)));
        if (spare) this.drop(spare);
      }
    }

    // other players' police
    for (let i = this.units.length - 1; i >= 0; i--) {
      const u = this.units[i], age = (now - u.t) / 1000;
      if (age > 1.2 || Math.abs(u.said.z - z) > ROAD.police) { this.units.splice(i, 1); continue; }
      this.place(u, age, dt);
    }
    if (now - this.spikesAt > 1200) { this.spikes = []; this.spikesFrom = null; }
  }

  // A police car of another player's, where it must be by now.
  place(u, age, dt) {
    const r = u.said, v = u.vehicle, road = this.road, k = u.placed ? 1 - Math.exp(-ROAD.catch * dt) : 1;
    const z = r.z + r.v * clamp(age, 0, 1), far = Math.abs(z - v.z) > ROAD.snap;
    u.placed = true;
    v.z = far ? z : v.z + r.v * dt * (k < 1 ? 1 : 0) + (z - v.z - r.v * dt * (k < 1 ? 1 : 0)) * k;
    v.lat = far ? r.lat : v.lat + (r.lat - v.lat) * k;
    u.turn = far || u.turn === undefined ? r.yaw : u.turn + turnTo(u.turn, r.yaw) * k;
    const h = road.heading(v.z);
    v.x = road.centerX(v.z) + v.lat; v.y = road.height(v.z);
    v.yaw = h + u.turn; v.yawRate = 0;
    v.vx = Math.sin(v.yaw) * r.v; v.vz = Math.cos(v.yaw) * r.v; v.vf = r.v; v.speed = Math.abs(r.v);
    v.steerAngle = 0; v.steer = 0; v.braking = r.braking ? 1 : 0; v.throttle = r.v > 1 ? 0.6 : 0;
    u.ghost.z = v.z; u.ghost.lat = v.lat; u.ghost.v = r.v;
  }

  // Straight after Traffic.populate: what the other players have on the road already is not put there twice.
  yield(z) {
    const cars = this.traffic.cars, places = this.others(z);
    for (let i = cars.length - 1; i >= 0; i--) {
      if (!cars[i].foreign && places.some((o) => cars[i].z > o - ROAD.behind + 30 && cars[i].z < o + ROAD.ahead - 50)) { this.traffic.pool.push(cars[i]); cars.splice(i, 1); }
    }
  }

  // Once a frame: tell the others near about what is driven here. police: this player's (police.js), on a Heat Run.
  say(dt, z, police) {
    this.since += dt;
    if (this.since < ROAD.every) return;
    this.since = Math.min(this.since - ROAD.every, ROAD.every);
    this.turn = (this.turn + 1) % ROAD.seldom;
    const places = this.others(z).filter((o) => Math.abs(o - z) < ROAD.range), mine = this.mine;
    if (!places.length || !mine) return;
    const c = [];
    for (const car of this.traffic.cars) {
      if (car.foreign) continue;
      const near = places.some((o) => Math.abs(o - car.z) < ROAD.close), wanted = places.some((o) => car.z > o - ROAD.behind && car.z < o + ROAD.ahead);
      const busy = near || car.state === 1 || car.change < 1 || car.fast;
      if (!wanted || (!busy && car.id % ROAD.seldom !== this.turn)) continue;
      if (!car.key) { car.key = mine * SLOT + (car.id % SLOT); car.epoch = 0; }
      car.fast = false;
      if (c.length < ROAD.most * 2) c.push(carWord(car));
    }
    const u = [], s = [];
    if (police) {
      const add = (unit) => {
        if (u.length >= ROAD.units) return;
        if (!unit.tag) unit.tag = this.tag = (this.tag % 255) + 1;
        const v = unit.vehicle;
        u.push([unit.tag, (unit.body.id === HEAT.interceptorCar ? 1 : 0) | (v.braking > 0.05 ? 2 : 0), r1(v.z), r2(v.lat), r3(turnTo(this.road.heading(v.z), v.yaw)), r1(v.alongSpeed())]);
      };
      for (const unit of police.units) add(unit);
      for (const b of police.blocks) for (const unit of b.units) add(unit);
      for (const x of police.spikes) if (s.length < ROAD.spikes && !x.hit) s.push([r1(x.z), r2(x.lat)]);
    }
    if (!c.length && !u.length && !s.length) return;
    const t = Math.round(this.net.serverNow());
    for (let i = 0; i < Math.max(1, c.length); i += ROAD.most) {
      const d = { t };
      const some = c.slice(i, i + ROAD.most);
      if (some.length) d.c = some;
      if (i === 0 && u.length) d.u = u;
      if (i === 0 && s.length) d.s = s;
      this.net.send({ t: 'road', d });
    }
  }

  // The connection has gone: what others drove is driven here.
  end() {
    for (const c of this.traffic.cars) { if (c.foreign) this.claim(c); c.key = 0; }
    this.units.length = 0; this.spikes = [];
  }
}
