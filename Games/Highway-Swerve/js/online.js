// The shared highway, the client side (docs/shared-highway-plan.md): the connection to the game server
// (tools/online/server.mjs at wss://bounty.kerro.dev/room), the other players' cars drawn 100 ms in
// the past between the server's snapshots, and the hot cash kept in step with the server, which
// owns it. heatmode.js runs the mode on top of this, sharedroad.js the traffic everybody shares,
// chat.js what people say: this file knows nothing of the HUD.
//
// Everybody who plays is on one highway: with their Kerro name if they are signed in (the server
// checks the site's own session, cloud.js), else as a guest.
//
// The road is a loop (route.js loopPlan). In this game z runs on lap after lap; the server's z is a
// place on the loop, from 0 to its length. Every z that comes in is put on the lap this player is on
// (local), every z that goes out is brought back onto the loop by the server.
//
// On localhost the game talks to a local server (`node tools/online/server.mjs --dev`), which
// takes the leaderboards' made-up ?lbmock=signin accounts. Nowhere else can the address change.
import { session, liveSession } from './cloud.js';
import { Vehicle } from './vehicle.js';
import { CARS, PAINTS } from './data.js';
import { loopPlan, loopDelta, loopZ } from './route.js';
import { decodeFit, plateWord } from './parts.js';

export const PROTOCOL = 3;
const LOCAL = typeof location !== 'undefined' && /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
const LIVE = 'bounty.kerro.dev';
export const SERVER = LOCAL ? 'http://127.0.0.1:8790' : 'https://' + LIVE;
const WS_URL = LOCAL ? 'ws://127.0.0.1:8790/room' : 'wss://' + LIVE + '/room';
export const DELAY = 0.1;                 // others are drawn this far in the past (s)
const SEND_HZ = 20;
const STALE = 1.6;                        // s without word of a car before it is not drawn
const HOT_EVERY = 200;                    // ms between two reports of the hot cash
export const DRAWN = { most: 10, far: 450 };     // other players' cars drawn at once, and how far off (m)
// the server's flags in a snapshot row (horn, siren: 2026-12-11; a server from before sends neither)
export const F = { protect: 1, immune: 2, ping: 4, brake: 8, nitro: 16, off: 32, lot: 64, horn: 128, siren: 256 };
export const EAR = 170;                   // metres off that another player's horn or siren is heard (the Roblox version's Horns.EAR)

// Is the player signed in to Kerro (no network)?
export function signedIn() { const s = session(); return !!(s && s.user); }

// Is the server up, and which road is everybody on? { ok, players, seed, ... } or { ok: false }.
// Cached for ten seconds.
let healthAt = 0, healthP = null;
export function checkServer({ fresh = false } = {}) {
  if (!fresh && healthP && Date.now() - healthAt < 10000) return healthP;
  healthAt = Date.now();
  healthP = fetch(SERVER + '/health', { cache: 'no-store', signal: AbortSignal.timeout(5000) })
    .then((r) => (r.ok ? r.json() : { ok: false }))
    .then((j) => (j && j.ok && j.v === PROTOCOL ? j : { ok: false, old: !!(j && j.ok), newer: !!(j && j.ok && j.v > PROTOCOL) }))
    .catch(() => ({ ok: false }));
  return healthP;
}

const lerp = (a, b, k) => a + (b - a) * k;
const angLerp = (a, b, k) => { let d = b - a; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI; return a + d * k; };
const wrapAngle = (a) => a - 2 * Math.PI * Math.round(a / (2 * Math.PI));

// A tumbling car's turn (Ry(yaw) Rx(pitch) Rz(roll), as cars.js draws it) between two of them: by
// way of quaternions, since the angles themselves jump where the car points straight up.
function quat([yaw, pitch, roll]) {
  const a = Math.cos(yaw / 2), b = Math.sin(yaw / 2), c = Math.cos(pitch / 2), d = Math.sin(pitch / 2), e = Math.cos(roll / 2), f = Math.sin(roll / 2);
  return [a * d * e + b * c * f, b * c * e - a * d * f, a * c * f - b * d * e, a * c * e + b * d * f];
}
export function turnBetween(p, q, k) {
  const A = quat(p), B = quat(q);
  let dot = A[0] * B[0] + A[1] * B[1] + A[2] * B[2] + A[3] * B[3];
  const s = dot < 0 ? -1 : 1; dot *= s;
  let ka = 1 - k, kb = k;
  if (dot < 0.9995) { const t = Math.acos(dot), n = Math.sin(t); ka = Math.sin((1 - k) * t) / n; kb = Math.sin(k * t) / n; }
  const x = A[0] * ka + B[0] * kb * s, y = A[1] * ka + B[1] * kb * s, z = A[2] * ka + B[2] * kb * s, w = A[3] * ka + B[3] * kb * s;
  const sp = Math.max(-1, Math.min(1, 2 * (w * x - y * z))), pitch = Math.asin(sp);
  if (Math.abs(sp) > 0.99999) return [Math.atan2(2 * (w * y - x * z), 1 - 2 * (y * y + z * z)), pitch, 0];
  return [Math.atan2(2 * (x * z + w * y), 1 - 2 * (x * x + y * y)), pitch, Math.atan2(2 * (x * y + w * z), 1 - 2 * (x * x + z * z))];
}

export class OnlineSession {
  // world: the game's road (World); dims(model): the car's size (library.dims); url: the server (tests)
  constructor({ world, dims, url = WS_URL }) {
    this.world = world; this.dims = dims; this.url = url;
    this.ws = null; this.state = 'idle';        // idle | connecting | live | closed
    this.players = new Map();                   // id -> remote { id, name, guest, body, paint, fit, vehicle, buf, hot, flags, ghost, ... }
    this.events = [];                           // drained by heatmode.js
    this.offset = null;                         // server clock minus ours (ms)
    this.seq = 0; this.base = 0; this.pending = []; this.serverHot = 0; this.ack = 0; this.haveMe = false; this.hotAt = -1e9;
    this.sendClock = 0; this.locks = { mine: null, onMe: null };
    this.length = 0;                            // metres round the loop
    this.group = 0;                             // the race this player is in, or 0: on the highway
    this.lobby = null;                          // in a lobby (docs/lobbies-plan.md): { code, host, open, ev, seats, race }; null on a highway
    this.ads = [];                              // on a highway: the public lobbies, [{ code, name, ev, players, seats, race }]
    this.roadWords = [];                        // word of the traffic, for sharedroad.js: [{ from, d }]
    this.ground = null;                         // (z, lat) -> { y, grade } off the road, set by heatmode.js; null: the road's
  }

  // Join the highway: resolves with the welcome ({ room, seed, you, players, quick, reasons, lobby }),
  // rejects with { code } ('offline' | 'full' | 'banned' | 'reload' | 'kicked' | 'nolobby' | ...).
  // word: the words on the player's plates; sent only when signed in, and the others see them only
  // once the server has had them checked (tools/online/rules.mjs plate).
  // lobby: instead of the highway, a lobby: { host: { open, ev } } to make one, { code } to join one.
  async connect({ car, paint, fit = '', word = '', lobby = null }) {
    this.state = 'connecting';
    const s = signedIn() ? await liveSession() : null;
    if (this.state !== 'connecting') throw { code: 'left' };
    return new Promise((resolve, reject) => {
      let done = false, ws = null;
      const fail = (code) => { if (!done) { done = true; this.state = 'closed'; try { if (ws) ws.close(); } catch (e) { /* gone */ } reject({ code }); } };
      try { ws = new WebSocket(this.url); } catch (e) { fail('offline'); return; }
      this.ws = ws;
      const timer = setTimeout(() => fail('offline'), 10000);
      const w = s ? plateWord(word) : '';
      ws.onopen = () => ws.send(JSON.stringify({ t: 'hello', v: PROTOCOL, ...(s ? { token: s.token } : { guest: true }), car, paint, fit, ...(w ? { w } : {}), ...(lobby ? { lobby } : {}) }));
      ws.onerror = () => fail('offline');
      ws.onclose = (e) => {
        clearTimeout(timer);
        if (!done) { fail(this.lastErr || 'offline'); return; }
        if (this.state !== 'closed') { this.state = 'closed'; this.events.push({ type: 'closed', why: this.byeWhy || (e && e.reason) || 'lost' }); }
      };
      ws.onmessage = (e) => {
        let m;
        try { m = JSON.parse(e.data); } catch (err) { return; }
        if (!done) {
          if (m.t === 'welcome') { done = true; clearTimeout(timer); this.state = 'live'; this.welcome(m); resolve(m); }
          else if (m.t === 'err') this.lastErr = m.code;
          else if (m.t === 'reload') this.lastErr = m.v > PROTOCOL ? 'reload' : 'old';      // (old: the server is the older one, mid-update)
          return;
        }
        this.onMessage(m);
      };
    });
  }

  close() {
    this.state = 'closed';
    if (this.ws) { try { this.ws.send(JSON.stringify({ t: 'bye' })); } catch (e) { /* gone */ } try { this.ws.close(); } catch (e) { /* gone */ } }
    this.ws = null;
    this.players.clear();
  }

  get live() { return this.state === 'live'; }
  get guest() { return !!(this.you && this.you.guest); }
  send(m) { if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(m)); }

  welcome(m) {
    this.room = m.room; this.seed = m.seed; this.you = m.you;
    this.length = loopPlan(m.seed).length;
    this.quickList = m.quick || []; this.reasons = m.reasons || [];
    this.lobby = m.lobby || null;
    this.joinedAt = performance.now();
    for (const p of m.players) this.addPlayer(p);
  }

  addPlayer(p) {
    if (!p || p.id === (this.you && this.you.id) || this.players.has(p.id)) return;
    const body = CARS.find((c) => c.id === p.car) || CARS[0];
    const paint = p.paint || (PAINTS.find((x) => !x.crate) || PAINTS[0]).hex;
    const v = new Vehicle(this.world);
    v.configure(body, {}, this.dims(body.model));
    v.reset(0, 2, 0);
    const r = { id: p.id, name: p.name, guest: !!p.guest, body, paint, fit: p.fit || '', word: p.guest ? '' : plateWord(p.w), vehicle: v, buf: [], hot: 0, flags: 0, seen: false, off: false, lot: false,
      ghost: { z: 0, lat: 0, length: v.length, width: v.width, v: 0 } };
    r.parts = decodeFit(r.fit).fit;                                                   // (its horn and siren)
    r.draw = { id: 'p' + p.id, name: p.name, body, paint, fit: r.fit, word: r.word, vehicle: v, wailing: false };      // what heatview.js drivers() draws
    this.players.set(p.id, r);
  }

  name(id) { if (this.you && id === this.you.id) return 'you'; const p = this.players.get(id); return p ? p.name : 'a driver'; }

  onMessage(m) {
    const me = this.you && this.you.id;
    switch (m.t) {
      case 'snap': {
        const now = performance.now(), sample = m.s - now;
        this.offset = this.offset === null || sample > this.offset ? sample : this.offset + (sample - this.offset) * 0.02;
        for (const row of m.p) {
          const [id, z, lat, h, v, w, st, flags, hot, pitch, roll, up] = row;
          if (id === me) continue;
          const p = this.players.get(id);
          if (!p) continue;
          p.buf.push({ s: m.s, z, lat, h, v, w, st, flags, hot, tb: pitch === undefined ? null : [h, pitch, roll], up: up || 0 });
          while (p.buf.length > 30) p.buf.shift();
          p.hot = hot; p.flags = flags;
        }
        this.serverHot = m.me[0]; this.ack = m.me[1]; this.haveMe = true;
        break;
      }
      case 'road': if (this.roadWords.length < 60) this.roadWords.push({ from: m.from, d: m.d }); break;
      case 'ping': this.send({ t: 'pong', s: m.s }); break;
      case 'join': if (m.p.id !== me) { this.addPlayer(m.p); this.events.push({ type: 'join', name: m.p.name }); } break;
      case 'leave': { const p = this.players.get(m.id); if (p) { this.players.delete(m.id); this.events.push({ type: 'leave', id: m.id, name: p.name, why: m.why }); } break; }
      case 'lockOn':
        if (m.by === me) this.locks.mine = { on: m.on, k: 0 };
        else if (m.on === me) this.locks.onMe = { by: m.by, k: 0 };
        this.events.push({ type: 'lockOn', mine: m.by === me, onMe: m.on === me, name: this.name(m.by === me ? m.on : m.by) });
        break;
      case 'lockProg':
        if (m.by === me && this.locks.mine) this.locks.mine.k = m.k;
        else if (m.on === me && this.locks.onMe) this.locks.onMe.k = m.k;
        break;
      case 'lockBroken':
        if (m.by === me) this.locks.mine = null;
        if (m.on === me) this.locks.onMe = null;
        this.events.push({ type: 'lockBroken', mine: m.by === me, onMe: m.on === me, name: this.name(m.by === me ? m.on : m.by), why: m.why });
        break;
      case 'steal':
        if (m.by === me) this.locks.mine = null;
        if (m.on === me) this.locks.onMe = null;
        this.events.push({ type: 'steal', mine: m.by === me, onMe: m.on === me, by: this.name(m.by), on: this.name(m.on), amount: m.amount });
        break;
      case 'ram': this.events.push({ type: 'ram', name: this.name(m.on), heat: m.heat }); break;
      case 'out': this.events.push({ type: 'out', z: m.z, name: this.name(m.to) }); break;
      case 'back': this.events.push({ type: 'back', z: m.z, lat: m.lat }); break;
      case 'banked': this.events.push({ type: 'banked', amount: m.amount }); break;
      case 'bankFail': this.events.push({ type: 'bankFail', amount: m.amount, reason: m.reason }); break;
      case 'quick': this.events.push({ type: 'quick', name: this.name(m.from), mine: m.from === me, text: this.quickList[m.id] || '' }); break;
      case 'chat': this.events.push({ type: 'chat', name: this.name(m.from), mine: m.from === me, text: String(m.text) }); break;
      case 'chatNo': this.events.push({ type: 'chatNo', why: String(m.why) }); break;
      // the words on another player's plates, checked by the server ('' for the car's own name)
      case 'plate': { const p = this.players.get(m.id); if (p && !p.guest) { p.word = plateWord(m.w); p.draw.word = p.word; } break; }
      case 'plateNo': this.events.push({ type: 'plateNo', why: String(m.why) }); break;
      case 'votes': this.events.push({ type: 'votes', name: this.name(m.id), onMe: m.id === me, n: m.n, need: m.need }); break;
      case 'reported': this.events.push({ type: 'reported', ok: m.ok }); break;
      // races (the races piece: docs/shared-highway-plan.md)
      case 'lobby': this.lobby = m.l; this.events.push({ type: 'lobby', l: m.l }); break;
      case 'ads': this.ads = Array.isArray(m.l) ? m.l : []; this.events.push({ type: 'ads', l: this.ads }); break;
      case 'race': this.group = m.id; for (const p of this.players.values()) { p.buf.length = 0; p.seen = false; } this.events.push({ type: 'race', ...m }); break;
      case 'home': this.events.push({ type: 'home', id: m.id, time: m.time, mine: m.id === me, name: this.name(m.id) }); break;
      case 'raceOver': if (this.group === m.id) this.group = 0; for (const p of this.players.values()) { p.buf.length = 0; p.seen = false; } this.events.push({ type: 'raceOver', ...m }); break;
      case 'raceNo': this.events.push({ type: 'raceNo', race: m.race, why: m.why }); break;
      case 'reload': this.byeWhy = 'reload'; break;
      case 'bye': this.byeWhy = m.why; break;
      default: break;
    }
  }

  // ---------------------------------------------------------------- every frame

  // The server's clock now (ms).
  serverNow() { return performance.now() + (this.offset || 0); }
  // A place on the loop, on the lap of a car at z.
  local(at, z) { return this.group || !this.length ? at : z + loopDelta(loopZ(z, this.length), at, this.length); }

  // Pose every other player's car where it was DELAY seconds ago (between two snapshots). me: the
  // player's own car (whose lap they are put on). lead: instead, where it must be so many seconds
  // from now, carried on from the last word of it (a race, where a car length matters).
  pose(me, lead = null) {
    const t = this.serverNow() + (lead === null ? -DELAY : lead) * 1000, w = this.world, mz = me ? me.z : 0;
    for (const p of this.players.values()) {
      const b = p.buf;
      if (!b.length || t - b[b.length - 1].s > STALE * 1000) { p.seen = false; continue; }
      let a = b[0], c = b[0];
      for (let i = b.length - 1; i >= 0; i--) { if (b[i].s <= t) { a = b[i]; c = b[Math.min(i + 1, b.length - 1)]; break; } }
      if (t < b[0].s) { a = c = b[0]; }
      const k = c.s > a.s ? Math.min(1, Math.max(0, (t - a.s) / (c.s - a.s))) : 0;
      const az = this.local(a.z, mz), cz = az + (this.group || !this.length ? c.z - a.z : loopDelta(a.z, c.z, this.length));
      // a big jump (back on the road after a bank, back in the car park) is not smeared across the road
      const jump = Math.abs(cz - az) > 120 || Math.abs(c.lat - a.lat) > 12;
      const s = jump ? (k < 0.5 ? a : c) : null;
      let z = s ? (s === a ? az : cz) : lerp(az, cz, k), lat = s ? s.lat : lerp(a.lat, c.lat, k);
      if (lead !== null && t > c.s) { const on = Math.min(0.35, (t - c.s) / 1000); z += c.v * on; lat += c.w * on; }
      let h = s ? s.h : angLerp(a.h, c.h, k);
      const along = s ? s.v : lerp(a.v, c.v, k), across = s ? s.w : lerp(a.w, c.w, k), st = s ? s.st : lerp(a.st, c.st, k);
      const flags = (k < 0.5 ? a : c).flags;
      const v = p.vehicle, hd = w.heading(z);
      let tumble = null;
      if (a.tb || c.tb) {
        const turn = s ? s.tb || [s.h, 0, 0] : turnBetween(a.tb || [a.h, 0, 0], c.tb || [c.h, 0, 0], k);
        h = turn[0];
        tumble = p.tumble || (p.tumble = {});
        tumble.pitch = turn[1]; tumble.roll = turn[2]; tumble.up = s ? s.up : lerp(a.up, c.up, k); tumble.rel = h;
      }
      p.off = !!(flags & F.off); p.lot = !!(flags & F.lot);
      const g0 = p.off && this.ground ? this.ground(z, lat) : null;
      v.z = z; v.lat = lat; v.x = w.centerX(z) + lat; v.y = g0 ? g0.y : w.height(z);
      p.draw.grade = g0 ? g0.grade : null;
      v.yaw = hd + h; v.yawRate = 0; v.tumble = tumble;
      v.vx = along * Math.sin(hd) + across * Math.cos(hd); v.vz = along * Math.cos(hd) - across * Math.sin(hd);
      v.speed = Math.hypot(along, across); v.vf = along;
      v.steerAngle = st; v.steer = st; v.braking = flags & F.brake ? 1 : 0; v.nitroActive = !!(flags & F.nitro);
      v.throttle = along > 1 ? 0.6 : 0;
      p.flags = flags;
      p.honking = !!(flags & F.horn); p.draw.wailing = !!(flags & F.siren) && !!p.parts.siren;
      p.seen = true;
      const g = p.ghost; g.z = z; g.lat = lat; g.v = along;
    }
  }

  // The others on the road (not off it), for tags, traffic and collisions.
  onRoad() { const out = []; for (const p of this.players.values()) if (p.seen && !p.off) out.push(p); return out; }

  // The others to be drawn: the nearest few, wherever they are but in their own garage (hidden).
  drawn(me) {
    const out = [];
    for (const p of this.players.values()) {
      if (!p.seen || p.hidden) continue;
      p.away = Math.hypot(p.vehicle.z - me.z, p.vehicle.x - me.x);
      if (p.away < DRAWN.far) out.push(p);
    }
    if (out.length > DRAWN.most) { out.sort((a, b) => a.away - b.away); out.length = DRAWN.most; }
    return out;
  }

  // The nearest other player honking, and the nearest with a siren on, among those drawn (`drawn`
  // gives each its `away`): { horn: [player, level] | null, siren: [player, level] | null }, level 0..1
  // falling off to nothing at EAR metres.
  heard(list) {
    let horn = null, siren = null, hd = EAR, sd = EAR;
    for (const p of list) {
      if (p.honking && p.away < hd) { hd = p.away; horn = p; }
      if (p.draw.wailing && p.away < sd) { sd = p.away; siren = p; }
    }
    const k = (d) => (1 - d / EAR) ** 2;
    return { horn: horn && [horn, k(hd)], siren: siren && [siren, k(sd)] };
  }

  // Send the player's car (20 a second). v: the player's Vehicle; off: not on the carriageway
  // (garage, lot, ramp, an exit); lot: in the car park; merged: on the highway since the start; blk:
  // ids of players with a traffic car between (this player's own view of its traffic); horn: H is
  // held; siren: the siren is on. (hn, sr: sent only when on; the server checks and passes them on.)
  sendState(dt, v, { off, merged, blk, lot = false, horn = false, siren = false }) {
    this.sendClock += dt;
    if (this.sendClock < 1 / SEND_HZ || !this.live) return;
    this.sendClock = 0;
    const w = this.world, hd = w.heading(v.z), r = (x, n) => Math.round(x * n) / n, T = v.tumble;
    const m = { t: 's', z: r(v.z, 100), lat: r(v.x - w.centerX(v.z), 100), h: r(wrapAngle(v.yaw - hd), 1000), v: r(v.alongSpeed(), 10), w: r(v.acrossSpeed(), 10),
      st: r(v.steerAngle || 0, 100), b: (v.braking || 0) > 0.05, n: !!v.nitroActive, off: !!off, m: !!merged, blk, g: this.group };
    if (lot) m.lot = true;
    if (horn) m.hn = 1;
    if (siren) m.sr = 1;
    if (T) { m.h = r(wrapAngle(T.rel === undefined ? v.yaw - hd : T.rel), 1000); m.tb = [r(wrapAngle(T.pitch), 100), r(wrapAngle(T.roll), 100), r(T.up, 100)]; }
    this.send(m);
  }

  // ---------------------------------------------------------------- hot cash

  // Once a frame: report what the run did to the hot cash since last time (earned or lost), and
  // take the server's figure (its own changes: steals, a cut for earning too fast, a bank).
  syncHot(H) {
    const d = H.hot - this.base, now = performance.now();
    if (Math.abs(d) >= 1 && this.live && now - this.hotAt >= HOT_EVERY) {
      this.hotAt = now;
      this.sayHot(d);
      this.base = H.hot;
    }
    if (!this.haveMe) return;
    const unsaid = H.hot - this.base;
    this.pending = this.pending.filter((p) => p.seq > this.ack);
    const target = Math.max(0, this.serverHot + this.pending.reduce((s, p) => s + p.d, 0) + unsaid);
    if (Math.abs(H.hot - target) >= 1) { H.hot = target; }
    this.base = H.hot - unsaid;
  }
  sayHot(d) {
    const seq = ++this.seq;
    this.send({ t: d > 0 ? 'earn' : 'lose', a: Math.round(Math.abs(d)), seq });
    this.pending.push({ seq, d });
  }

  // A change the server made and already counts (a steal either way): keep the baseline with it. The
  // server sends such an event before the snapshot that counts it, so its figure moves now too (else
  // the old one would come back for a frame).
  applied(delta) { this.base += delta; this.serverHot = Math.max(0, this.serverHot + delta); }

  // Into a safehouse garage: the server banks what it holds. H has just been banked locally (zero).
  bank(H, amount) {
    if (Math.abs(amount - this.base) >= 1) this.sayHot(amount - this.base);      // what it had not been told of yet
    const seq = ++this.seq;
    this.send({ t: 'bank', seq });
    this.pending.push({ seq, d: -amount });
    this.base = H.hot;
  }

  allowMove() { this.send({ t: 'allow' }); }
  toLot() { this.send({ t: 'lot' }); this.pending.length = 0; this.serverHot = 0; this.base = 0; }
  quick(i) { this.send({ t: 'quick', id: i }); }
  chat(text) { this.send({ t: 'chat', x: text }); }
  kick(id) { this.send({ t: 'kick', who: id }); }
  report(id, reason) { this.send({ t: 'report', who: id, reason }); }
  // a lobby's (the host's only: the server ignores the rest)
  setEvent(ev) { this.send({ t: 'ev', ev }); }
  setOpen(open) { this.send({ t: 'open', open: !!open }); }
  start() { this.send({ t: 'start' }); }
  boot(id) { this.send({ t: 'boot', who: id }); }
  get host() { return !!(this.lobby && this.you && this.lobby.host === this.you.id); }
  finish(s) { this.send({ t: 'finish', s }); }
  quitRace() { this.send({ t: 'quitrace' }); this.group = 0; }
}

// What a failed join says (connect's { code }), or null: nothing worth saying, the drive goes on alone.
export function onlineError(code) {
  return {
    full: 'The highway is full: you are driving alone',
    banned: 'This account cannot play with others',
    reload: 'Highway Swerve has been updated: reloading',
    old: 'The game server is being updated: you are driving alone for now',
    kicked: 'You were voted off the highway: try again later',
    nolobby: 'No lobby has that code. It may have closed',
    lobbies: 'Too many lobbies are open right now: try again soon',
  }[code] || null;
}
