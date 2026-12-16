// Heat Run: the highway everybody drives on (Heat Run, Bounty and Bounty Online were one mode each
// until 2026-12-11, when the owner asked for them as one), wired into a free drive.
// main.js owns the run and calls in at a few points (start, step, frame, render, end and
// the streak, crash and cash hooks); the rules are in heat.js, the police in police.js,
// the scene in heatview.js and the interface in heathud.js. Every number is in HEAT.
import { HEAT, HIGHWAY_LEVEL, Heat, saveRun, setDifficulty } from './heat.js';
import { Police } from './police.js';
import { Bounty } from './bounty.js';
import { HeatView } from './heatview.js';
import { HeatHud, TAG } from './heathud.js';
import { CARS } from './data.js';
import { ExitRamp, exitSite, warmExits } from './exits.js';
import { RoomsPhysics, loopDelta } from './route.js';
import { SharedRoad } from './sharedroad.js';
import { Vehicle } from './vehicle.js';
import * as THREE from 'three';

const money = (n) => '$' + Math.round(n).toLocaleString('en-US');
const hash = (k) => { let x = Math.imul(k + 0x9e37, 0x85ebca6b); x ^= x >>> 13; x = Math.imul(x, 0xc2b2ae35); x ^= x >>> 16; return (x >>> 0) / 4294967296; };

export class HeatMode {
  constructor(game, hudRoot) {
    this.game = game;
    this.heat = new Heat();
    this.police = new Police(game.roadWorld);
    this.bounty = new Bounty(game.roadWorld);      // the AI drivers: rivals to rob, and hunters
    this.view = new HeatView(game.scene, game.library);
    this.hud = new HeatHud(hudRoot);
    warmExits(game.roadWorld, game.scene);
    this.active = false;
    this.mode = null;
    this.freeze = 0;
    this.spiked = 0;
    this.exits = [];              // safehouse exits on the road (exits.js)
    this.net = null;              // the shared highway: the server session (online.js); null when offline
    this.road = null;             // with a session: the traffic and the police everybody shares (sharedroad.js)
    // what is drawn of the police: this player's and the others' (heatview.js update)
    this.drawnPolice = { units: [], blocks: [], spikes: [], heli: this.police.heli };
  }

  get frozen() { return this.active && this.freeze > 0; }
  get grip() { return this.active && this.spiked > 0 ? HEAT.spikeGrip : 1; }
  // hot cash at stake if the run ended now (the running streak's pending would become hot first)
  get atStake() { return this.active ? this.heat.hot + (this.game.scoring.active ? this.game.scoring.pending : 0) : 0; }

  // ---------------------------------------------------------------- run

  // mode: 'highway'. opts.session: the shared highway's server session (online.js), or none: offline,
  // the AI drivers are all there is to rob.
  start(mode, opts = {}) {
    const g = this.game;
    this.active = true;
    this.detach();
    this.mode = mode;
    // everybody plays at one level (Hardcore), so that all the players on the highway earn alike
    this.level = setDifficulty(HIGHWAY_LEVEL);
    g.scoring.boost = HEAT.mult;
    this.heat.reset(mode, { car: g.carDef && g.carDef.id, difficulty: this.level });
    this.police.road = g.roadWorld;
    this.police.setup(g.carDef, g.carUp, (model) => g.library.dims(model));
    this.police.clear();
    g.traffic.others = this.police.others;
    this.view.hide();
    this.freeze = 0; this.spiked = 0; this.touchAt = -9; this.quitArmed = 0;
    this.clearExits(); this.exitN = 0; this.planClock = 0; this.rejoinIn = 0; this.outAt = null; this.firstTried = false; this.startZ = g.vehicle.z;
    // the garage the drive started in and every safehouse exit share the car's room physics
    this.rooms = new RoomsPhysics(g.roadWorld);
    if (g.vehicle.entry) { this.rooms.add(g.vehicle.entry); this.entryPhys = g.vehicle.entry; } else this.entryPhys = null;
    g.vehicle.entry = this.rooms;
    this.prevZ = g.vehicle.z;
    this.counting = false;
    this.recorded = false;
    // the police bodies load now, so the first car is ready when it is needed
    for (const id of [HEAT.patrolCar, HEAT.interceptorCar]) { const c = CARS.find((x) => x.id === id); if (c) g.library.ensure(c.model); }
    this.bounty.road = g.roadWorld;
    // AI drivers who carry hot cash, hunt and can be robbed; fewer of them the more players are about.
    this.bounty.clear();
    this.bountyStarted = false;
    this.bounty.setup(g.carDef, g.carUp, (model) => g.library.dims(model));
    if (opts.session && opts.session.live) this.attach(opts.session);
    for (const m of this.bounty.models()) g.library.ensure(m);
    this.hud.show(true, mode);
  }

  // The connection to everybody else's highway is made (main.js, as the drive starts or soon after).
  attach(net) {
    const g = this.game;
    this.net = net;
    net.ground = (z, lat) => this.ground(z, lat);
    this.heat.stats.online = net.room;
    this.road = new SharedRoad(g.roadWorld, g.traffic, net);
    this.road.make = (body) => { const v = new Vehicle(g.roadWorld); v.configure(body, {}, g.library.dims(body.model)); v.reset(0, 2, 0); return v; };
    for (const p of net.players.values()) g.library.ensure(p.body.model);
    this.road.yield(g.vehicle.z);
  }
  // And it is given up (the session itself is main.js's to close).
  detach() {
    if (this.road) this.road.end();
    if (this.net) this.net.ground = null;
    this.net = null; this.road = null;
  }

  // The ground off the road at a place: the car park at the start of every lap, or a safehouse's exit.
  // { y, grade } or null.
  ground(z, lat) {
    const g = this.game, w = g.roadWorld, phys = g.entry && g.entry.physics, L = phys && phys.lay;
    if (L && w.loop && lat < -L.W) {
      const at = loopDelta(0, z, w.loop);
      if (at >= L.EA && at <= L.EB) return { y: w.height(z) + L.surface(at), grade: w.grade(z) + L.slope(at) };
    }
    const r = this.rooms;
    return r && r.active(z) ? { y: r.surface(z, lat), grade: r.grade(z, lat) } : null;
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    this.detach();
    this.police.clear();
    this.bounty.clear();
    this.view.hide();
    this.hud.show(false);
    this.clearExits();
    if (this.game.vehicle.entry === this.rooms) this.game.vehicle.entry = this.entryPhys && this.entryPhys.on ? this.entryPhys : null;
    this.game.traffic.others = null;
    this.game.scoring.boost = 1;
    this.game.audio.siren && this.game.audio.siren(0);
    this.game.minimap.nextOverride = null;
  }

  // The run is over (garage, restart): hot cash still carried is lost. Returns the stats
  // recorded, or null for a run too short to count.
  end() {
    if (!this.active) return null;
    const lost = this.heat.quit();
    const stats = this.heat.finish(this.game.runDistance);
    this.stop();
    if (this.recorded || stats.runSeconds < 10) return null;
    this.recorded = true;
    saveRun(stats);
    if (lost > 0) stats.quitLoss = lost;
    return stats;
  }

  quitNote() { const s = this.atStake; return s > 0 ? `Leaving now loses ${money(s)} of hot cash` : null; }

  // G on the road with hot cash: the first press warns, a second within 3 s leaves.
  confirmQuit() {
    if (!this.active || this.atStake <= 0) return false;
    const now = this.game.clock;
    if (now - this.quitArmed < 3) return false;
    this.quitArmed = now;
    this.game.hud.toast(`Press G again to leave: you'll lose ${money(this.atStake)} of hot cash`);
    return true;
  }

  // ---------------------------------------------------------------- hooks from main.js

  // A scoring move (its cash, boosted): the heat rises as it is made. The move's cash itself (and
  // its XP) is the player's at once, never hot (owner, 2026-12-12: main.js onEvent), so a crash or a
  // bust takes none of it; what is hot is the tier bonuses, speed traps, zones, boards and steals.
  onMove(cash) { if (this.active && this.counting) this.heat.carry(cash); }

  // A streak tier reached pays a hot bonus at once (owner, 2026-11-22: more ways to earn hot cash).
  onTier(mult) { if (this.active && this.counting) this.heat.earn(HEAT.tierBonus * mult * HEAT.mult, 'bonus'); }

  // A hot cash bonus, with a line on the HUD.
  bonus(base, why) {
    const amount = base * HEAT.mult;
    this.heat.earn(amount, 'bonus');
    this.hud.note(`${why} +${money(amount)} hot`);
    this.game.audio.play('event', {});
  }

  // Cash from a speed trap, a speed zone or a bonus board: hot in these modes. Returns true if taken.
  onCash(amount, source) {
    if (!this.active) return false;
    this.heat.earn(amount * HEAT.mult, source);
    return true;
  }

  // A speed trap flashed you.
  onTrap(stars) { if (this.active && stars > 0) { this.heat.addHeat(HEAT.trapBump, 'Speed camera'); } }

  // An end-on crash or a hard wall.
  onCrash(intensity) { if (this.active && this.counting) this.heat.crash(intensity); }

  // One physics step (120 Hz): the police drive, and touch the player.
  step(dt) {
    if (!this.active || !this.counting) return;
    const g = this.game, v = g.vehicle;
    this.police.step(dt, v, g.traffic);
    if (this.bountyStarted) {
      this.bounty.ghost = g.ghostT > 0 || g.crash.above;
      const vx = v.vx, vz = v.vz, touch = this.bounty.step(dt, v, g.traffic);
      // touching an AI driver is solid, but only a swipe: it never ends the streak, and it throws nobody
      // (the Roblox version's HeatRun.step); a crash with the traffic in the same step still counts
      if (touch) { g.crash.forgive(v.vx - vx, v.vz - vz); g.onHit({ ...touch, kind: 'side' }); }
    }
    if (this.net) this.netStep(dt, v);
    const hit = g.ghostT > 0 ? null : this.police.collide(v);
    // A police car that ran into you costs you nothing (a swipe: no crash loss, no heat, the streak
    // goes on); you running into one is a crash and touches the heat (owner, 2026-11-22).
    if (hit && hit.fault === 'police') g.onHit({ ...hit, kind: 'side' });
    else if (hit) {
      g.onHit(hit);
      if (g.clock - this.touchAt > 1.5) {
        this.touchAt = g.clock;
        this.heat.addHeat(HEAT.touchBump, 'Touched a police car');
        this.heat.stats.policeTouches++;
      }
    }
  }

  // Once a frame after the physics (not while paused or frozen).
  frame(dt) {
    if (!this.active) return;
    const g = this.game, v = g.vehicle, w = g.world, H = this.heat, P = this.police;
    // the rules start on the highway (the connection to the others runs from the car park on: they
    // are drawn, this car is sent as off the road, and the news comes in)
    if (!g.merged) { this.prevZ = v.z; if (this.net) this.netFrame(dt, v, null); return; }
    if (!this.counting) { this.counting = true; this.mergedAt = g.clock; this.prevZ = v.z; this.startZ = v.z; }
    const tunnel = !!w.zoneAt(v.z).tunnel;
    const near = P.nearest(v), sight = tunnel ? HEAT.tunnelSight : HEAT.sightRange;      // the tunnel breaks line of sight (review)
    if (near <= sight) H.policeSeen();
    const seen = near <= sight || (P.heli.on && P.heli.k > 0.5 && !tunnel);
    // a near miss on a police car pays double and adds heat (review)
    for (const u of P.units) {
      const c = u.vehicle, ahead = c.z > v.z;
      if (u.wasAhead && !ahead && v.alongSpeed() > c.alongSpeed() + 3) {
        const gap = Math.abs(c.lat - v.lat) - (c.width + v.width) / 2;
        if (gap > 0 && gap < 1.25) { g.scoring.add('nearMiss', 2); H.addHeat(HEAT.copNearMiss, 'Near miss on police'); }
      }
      u.wasAhead = ahead;
    }
    const blocks = P.blocks.length;
    P.manage(dt, H.stars, v, g.traffic, seen, tunnel);
    if (!this.bountyStarted) { this.bountyStarted = true; this.bounty.start(v, g.traffic); }
    this.bounty.frame(dt, v, { heat: H, traffic: g.traffic, exits: this.exits, clock: H.clock, seen: this.seen || (this.seen = (z, lat) => this.inView(z, lat)) });
    for (const d of this.bounty.drivers) P.others.push(d.ghost);      // traffic brakes for them too
    this.drainBounty();
    if (this.net) this.netFrame(dt, v, P);
    if (P.blocks.length > blocks) H.stats.roadblocks++;
    H.update(dt, seen, P.pinned(v));

    // bonuses: through a roadblock's gap, past a spike strip, out of a box-in (owner, 2026-11-22)
    const clean = H.clock - H.lastCrashAt > 2;
    for (const b of P.blocks) {
      if (b.scored || !(this.prevZ < b.z && v.z >= b.z)) continue;
      b.scored = true;
      if (clean) this.bonus(HEAT.roadblockBonus, 'Through the roadblock');
    }
    for (const s of P.spikes) {
      if (s.hit || s.dodged || !(this.prevZ < s.z && v.z >= s.z) || Math.abs(v.lat - s.lat) <= w.laneWidth / 2 + 0.4) continue;
      s.dodged = true;
      this.bonus(HEAT.spikeDodge, 'Dodged the spikes');
    }
    this.bustPeak = Math.max(this.bustPeak || 0, H.bust);
    if (H.bust === 0 && this.bustPeak >= HEAT.slipFrom) { this.bustPeak = 0; this.bonus(HEAT.slipBonus, 'Slipped the box-in'); }
    else if (H.bust === 0) this.bustPeak = 0;

    // spike strips
    this.spiked = Math.max(0, this.spiked - dt);
    for (const s of P.spikes) {
      if (s.hit || !(this.prevZ < s.z && v.z >= s.z) || Math.abs(v.lat - s.lat) > w.laneWidth / 2 + 0.4) continue;
      s.hit = true;
      this.spiked = HEAT.spikeSeconds;
      H.stats.spikesHit++;
      H.addHeat(HEAT.spikeBump, null);
      g.audio.play('bump', { intensity: 0.8 });
      g.rig.shake(0.3);
      this.hud.note(`Spikes: grip down ${Math.round((1 - HEAT.spikeGrip) * 100)}% for ${HEAT.spikeSeconds} s`, true);
    }

    this.safehouses(v, w, dt);
    this.drain();
    if (this.net) this.net.syncHot(H);          // after every change this frame made to the hot cash
    this.prevZ = v.z;
  }

  // Ticks the bust freeze-frame (the run is held still while it lasts).
  tickFreeze(dt) {
    if (!this.active || this.freeze <= 0) return;
    this.freeze = Math.max(0, this.freeze - dt);
  }

  drain() {
    const g = this.game, H = this.heat;
    for (const e of H.events) {
      if (e.type === 'star') {
        this.police.fresh = true;
        if (this.police.spawnClock > HEAT.dispatch) this.police.spawnClock = HEAT.dispatch;
        this.hud.note(`Police ${'★'.repeat(e.stars)}`, true);      // (WANTED means carrying a bounty: spec 5)      // the stars at the top flash; nothing over the road
        g.audio.play('tier', { level: 3 + e.stars });
      } else if (e.type === 'cool') {
        const bonus = HEAT.escapeBonus * (e.stars + 1) * HEAT.mult;
        this.heat.earn(bonus, 'bonus');
        this.hud.note(`Got away +${money(bonus)} hot · ${e.stars ? 'down to ' + '★'.repeat(e.stars) : 'not wanted'}`);
        g.audio.play('challenge', {});
      } else if (e.type === 'starDown') {
        this.hud.note(e.stars ? `Heat split · down to ${'★'.repeat(e.stars)}` : 'Heat split · not wanted', true);
      } else if (e.type === 'bump') {
        this.hud.note(`${e.why} · heat +${money(e.amount).slice(1)}`, true);
      } else if (e.type === 'crashLoss') {
        this.hud.note(`Crash · hot cash -${money(e.amount)}`, true);
      } else if (e.type === 'busted') {
        this.freeze = HEAT.freeze;
        g.scoring.reset();
        this.police.clear();
        this.bustPeak = 0;
        this.bounty.lock = null; this.bounty.robbing.clear();
        this.spiked = 0;
        g.vehicle.vx *= 0.2; g.vehicle.vz *= 0.2;
        this.hud.big('bust', e.amount > 0 ? `Lost ${money(e.amount)}` : 'Clean, nothing to lose', 'Busted');
        g.audio.play('crash', { intensity: 0.6 }); g.audio.play('lost', {});
        g.rig.shake(0.4);
      } else if (e.type === 'banked') {
        // paid in safehouses()
      }
    }
    H.events.length = 0;
  }

  drainBounty() {
    const g = this.game;
    for (const e of this.bounty.events) {
      if (e.type === 'steal') { this.hud.big('steal', `Stolen from ${e.name}`, '+' + money(e.amount)); g.audio.play('bank', { amount: e.amount }); }
      else if (e.type === 'robbed') { this.hud.big('robbed', `Robbed by ${e.name}`, '-' + money(e.amount)); g.audio.play('lost', {}); g.rig.shake && g.rig.shake(0.2); }
      else if (e.type === 'hunt') this.hud.note(`${e.name} is hunting you`, true);
      else if (e.type === 'huntLock') this.hud.note(`${e.name} is on your tail · shake them`, true);
      else if (e.type === 'shaken') this.hud.note(`Shook ${e.name} off`);
      else if (e.type === 'lockOn') this.hud.note(`Tailing ${e.name} · stay close`);
      else if (e.type === 'lockBroken') this.hud.note(`Lost the lock on ${e.name}`, true);
      else if (e.type === 'aiBank') this.hud.note(`${e.name} banked ${money(e.amount)}`);
    }
    this.bounty.events.length = 0;
  }

  // ---------------------------------------------------------------- safehouse exits

  // Safehouses are exit ramps (exits.js; owner, 2026-11-21): a deceleration lane off the slow
  // lane, a ramp to a lot and a garage. Each is planned well ahead, before the world builds that
  // stretch (World.roomSiteOk), 1.5 to 2 km apart, at most two alive at once.
  // On the highway everybody shares (the loop) they stand at the same places for everyone: sites.js.
  planExits(v) {
    const sites = this.game.sites;
    if (sites) {
      sites.update(v.z);
      if ((this.planClock = (this.planClock || 0) - 1) > 0) return;
      this.planClock = 10;
      for (const s of sites.ahead(v.z + 260, 2, 2400)) {
        if (s.spec && !this.exits.some((e) => e.layout.zNose === s.zNose)) { this.buildExit(s.kind, s.zNose, s.spec); return; }      // one at a time
      }
      return;
    }
    const w = this.game.world, last = this.exits[this.exits.length - 1];
    if (this.exits.length >= 2 || (this.planClock = (this.planClock || 0) - 1) > 0) return;
    this.planClock = 30;                                   // frames between tries while no site is found
    let from = Math.max(v.z + 1200, last ? last.layout.zNose + HEAT.safeGap[0] + hash(this.exitN * 7 + 3) * (HEAT.safeGap[1] - HEAT.safeGap[0]) : this.startZ + HEAT.safeFirst);
    let site = null;
    // The first one just after the first tunnel's exit where the road allows (review: a scripted
    // first bank; exits stand on land only, and the world must not have built that stretch yet).
    if (!last && !this.firstTried) {
      this.firstTried = true;
      let z = v.z, inT = false, end = null;
      for (; z < v.z + 4000; z += 25) { const t = !!w.zoneAt(z).tunnel; if (t) inT = true; else if (inT) { end = z; break; } }
      if (end !== null && end + 60 >= v.z + 1100) site = exitSite(w, end + 60, end + 600);
    }
    if (!site) site = exitSite(w, from, from + 1800);
    if (!site) return;
    this.buildExit(site.kind, site.zNose);
    this.exitN++;
  }

  // room: the world's room for it, if it already has one (sites.js).
  buildExit(kind, zNose, room = null) {
    const ex = new ExitRamp(this.game.world, this.game.scene, kind, zNose);
    if (room) ex.shared = true; else this.game.world.addRoom(ex.spec);
    this.rooms.add(ex.phys);
    ex.setEnvMap(this.view.envMap || null);
    ex.counted = false; ex.banked = false;
    this.exits.push(ex);
    return ex;
  }

  dropExit(ex) {
    this.rooms.remove(ex.phys);
    if (!ex.shared) this.game.world.removeRoom(ex.spec);
    ex.dispose();
    this.exits.splice(this.exits.indexOf(ex), 1);
  }

  clearExits() { while (this.exits.length) this.dropExit(this.exits[0]); }

  // the exit the car is on or coming to
  nextExit(z) { return this.exits.find((e) => e.layout.EB > z) || null; }
  exitAt(z) { return this.exits.find((e) => e.phys.active(z)) || null; }

  safehouses(v, w, dt) {
    const H = this.heat, g = this.game;
    this.planExits(v);
    for (const ex of this.exits.slice()) if (v.z > ex.layout.EB + 400) this.dropExit(ex);
    const ex = this.nextExit(v.z);
    if (!ex) return;
    const L = ex.layout, stake = this.atStake;
    const off = v.lat < -L.W + 0.3 && ex.phys.active(v.z);          // in the deceleration lane, on the ramp, in the lot
    const inside = L.inside(v.z, v.lat, v.length / 2);
    // Open (HEAT.safeWatch 0): the police cannot follow you off the highway, so getting there is
    // the escape. With safeWatch set, a police car that close shuts the door (never on top of the car).
    const shut = HEAT.safeWatch > 0 && H.stars > 0 && this.police.nearest(v) < HEAT.safeWatch && !inside && !L.inside(v.z, v.lat, -v.length);
    if (shut !== ex.closed) ex.setClosed(shut, true);
    ex.update(dt);
    if (off && shut && stake > 0 && !ex.counted) { ex.counted = true; H.stats.safehouseClosed++; this.hud.note('Safehouse closed: shake the police car on you', true); }
    if (inside && !ex.banked) {
      ex.banked = true;
      // the safehouse fixes the car, free (owner, 2026-11-22)
      if (g.vehicle.damage) g.vehicle.damage.reset();
      g.player.repair();
      if (stake > 0) this.bank();
      else this.hud.note('Nothing hot to bank');
      this.rejoinIn = 0.9;                                  // a moment in the garage, then back on the highway
      this.rejoinExit = ex;
    }
    if (this.rejoinIn > 0) {
      this.rejoinIn -= dt;
      if (this.rejoinIn <= 0) {
        const R = this.rejoinExit.layout.rejoin;
        for (let i = g.traffic.cars.length - 1; i >= 0; i--) { const c = g.traffic.cars[i]; if (Math.abs(c.z - R.z) < 60 && c.lat < -2) { g.traffic.pool.push(c); g.traffic.cars.splice(i, 1); } }
        if (this.net && this.outAt === null) this.net.allowMove();          // (the server: this jump back onto the highway is the run's own)
        v.reset(R.z, 0, 24);
        g.rig.reset();
        this.prevZ = v.z;
        if (this.outAt !== null) { const z = this.outAt; this.outAt = null; g.travelTo(z); }      // (the server's: to the others, when they are far off)
      }
    }
  }

  bank() {
    const g = this.game, H = this.heat;
    g.scoring.end(false);                      // the running streak goes in too
    if (this.net) { this.netBank(); return; }
    const amount = H.bank();
    if (amount <= 0) return;
    const paid = amount * g.progress.cashFactor;
    H.stats.bankedPaid += paid;
    g.save.addCash(paid);
    if (g.hud.payout) g.hud.payout({ amount: paid });
    g.challenge('streakCash', paid, 'max');
    g.challenge('earned', paid);
    this.police.clear();
    this.hud.big('bank', 'Banked', money(paid));
    g.audio.play('bank', { amount: paid });
    g.save.write();
  }

  // ---------------------------------------------------------------- everybody else (online.js)

  // Off the carriageway: the start's garage, lot and ramp, or a safehouse exit (the server checks a
  // bank against it).
  // Would a car at this place on the road be seen now? In the camera's view (and the cockpit mirror's,
  // 200 m deep), short of the fog's end, and not wholly behind a car of the traffic nearer the camera.
  // bounty.js lets a driver join or leave only where it would not be (no car pops in or out).
  inView(z, lat) {
    const g = this.game, cams = [g.camera], fog = g.scene.fog;
    if (g.cockpit && g.cockpit.active && g.cockpit.rearCam) cams.push(g.cockpit.rearCam);
    for (const cam of cams) {
      const me = this.box(cam, z, lat, 4.6, 2.0, 1.4);
      if (!me) continue;                                                        // not in this camera's view
      if (me === true) return true;                                             // (partly behind the camera: count it seen)
      if (me.near > Math.min(cam.far, fog && fog.far ? fog.far : Infinity)) continue;
      let hid = false;
      for (const c of g.traffic.cars) {
        const r = this.box(cam, c.z, c.lat, c.length, c.width, c.height || 1.5);
        if (r && r !== true && r.far < me.near && r.x0 <= me.x0 && r.x1 >= me.x1 && r.y0 <= me.y0 && r.y1 >= me.y1) { hid = true; break; }
      }
      if (!hid) return true;
    }
    return false;
  }

  // A car's box on the road, on a camera's screen: { x0, x1, y0, y1 } (-1 to 1) and its nearest and
  // furthest depth; null off the screen, true if part of it is behind the camera.
  box(cam, z, lat, length, width, height) {
    const w = this.game.roadWorld, P = this._p || (this._p = new THREE.Vector3());
    let x0 = 2, x1 = -2, y0 = 2, y1 = -2, near = Infinity, far = 0, behind = 0;
    for (let i = 0; i < 8; i++) {
      const cz = z + (i & 1 ? 0.5 : -0.5) * length, cl = lat + (i & 2 ? 0.5 : -0.5) * width, h = w.heading(cz);
      P.set(w.centerX(cz) + Math.cos(h) * cl, w.height(cz) + (i & 4 ? height : 0.05), cz - Math.sin(h) * cl).applyMatrix4(cam.matrixWorldInverse);
      const d = -P.z;
      if (d < cam.near) { behind++; continue; }
      near = Math.min(near, d); far = Math.max(far, d);
      P.applyMatrix4(cam.projectionMatrix);
      x0 = Math.min(x0, P.x); x1 = Math.max(x1, P.x); y0 = Math.min(y0, P.y); y1 = Math.max(y1, P.y);
    }
    if (behind) return behind === 8 ? null : true;
    if (x1 < -1 || x0 > 1 || y1 < -1 || y0 > 1) return null;
    return { x0, x1, y0, y1, near, far };
  }

  netOff(v) {
    if (!this.game.merged) return true;
    const ex = this.nextExit(v.z);
    return !!(ex && ex.phys.active(v.z) && v.lat < -ex.layout.W + 0.3);
  }

  // One physics step: the other players' cars push yours aside (players collide; not in the first
  // 10 s on the highway of either player, nor while you blink after a crash), and so do their police.
  netStep(dt, v) {
    const g = this.game, N = this.net;
    const fresh = g.clock - this.mergedAt < 10;
    let pushed = false;
    for (const p of N.players.values()) {
      if (!p.seen || p.hidden || g.ghostT > 0) continue;
      if (g.merged) { if (!fresh && !p.off && !(p.flags & 1)) pushed = shove(g.roadWorld, v, p.vehicle) || pushed; }
      else if (p.lot) pushed = nudge(v, p.vehicle) || pushed;
    }
    if (g.merged && g.ghostT <= 0) for (const u of this.road.units) pushed = shove(g.roadWorld, v, u.vehicle) || pushed;
    if (pushed) g.crash.forgive();          // (being pushed is no crash)
  }

  netFrame(dt, v, P) {
    const N = this.net, g = this.game;
    N.pose(v);
    // a car still in the garage it started in is not seen (everybody starts in the same one)
    const L = g.entry.physics && g.entry.physics.lay, G = L && L.gar;
    if (G) for (const p of N.players.values()) { const at = loopDelta(0, p.vehicle.z, g.roadWorld.loop || 1e9), lat = p.vehicle.lat; p.hidden = p.lot && at > G.z0 - 1 && at < G.z1 && lat > G.lat0 && lat < G.lat1; }
    this.road.update(dt, v.z);
    this.road.say(dt, v.z, P);
    // the AI drivers make up the numbers: four drivers besides you, people near by first
    let near = 0;
    for (const p of N.players.values()) if (p.seen && !p.lot && Math.abs(p.vehicle.z - v.z) < 1500) near++;
    const ai = this.bounty.count = Math.max(0, HEAT.drivers - near);
    if (this.bounty.drivers.length > ai) {
      const d = this.bounty.drivers.find((x) => Math.abs(x.vehicle.z - v.z) > 220 && x.role !== 'hunt' && !(this.bounty.lock && this.bounty.lock.d === x));
      if (d) this.bounty.drivers.splice(this.bounty.drivers.indexOf(d), 1);
    }
    if (P) {      // traffic and police brake for them too (P: on the highway)
      for (const p of N.onRoad()) P.others.push(p.ghost);
      for (const u of this.road.units) P.others.push(u.ghost);
    }
    for (const L of [N.locks.mine, N.locks.onMe]) if (L) L.shown = L.shown === undefined ? L.k : L.shown + (L.k + 0.04 - L.shown) * Math.min(1, dt * 6);
    this.drainNet();
    if (!this.net) return;
    // the thief's own view decides "a traffic car between" for its locks (the server has no traffic)
    const blk = [];
    for (const p of N.onRoad()) { const pv = p.vehicle, dz = pv.z - v.z; if (dz > 3 && dz < 30 && this.bounty.blocked(v, pv, g.traffic)) blk.push(p.id); }
    N.sendState(dt, v, { off: this.netOff(v), merged: g.merged, blk, lot: !g.merged, horn: g.input.horn && !g.paused, siren: !!g.sirenOn && !g.paused });
  }

  drainNet() {
    const N = this.net, g = this.game, H = this.heat, hud = this.hud, v = g.vehicle;
    const events = N.events.splice(0);
    for (const e of events) {
      if (e.type === 'join') { if (N.players.size < 12) hud.note(`${e.name} joined`); for (const p of N.players.values()) g.library.ensure(p.body.model); }
      else if (e.type === 'leave') { if (N.players.size < 12 || e.why === 'kicked') hud.note(`${e.name} ${e.why === 'kicked' ? 'was voted off' : 'left'}`); }
      else if (e.type === 'lockOn') {
        if (e.mine) { H.stats.stealAttempts++; hud.note(`Tailing ${e.name} · stay close`); }
        else if (e.onMe) { H.stats.hunterLocks++; hud.note(`${e.name} is on your tail · shake them`, true); }
      } else if (e.type === 'lockBroken') {
        if (e.mine && e.why !== 'immune') hud.note(`Lost the lock on ${e.name}`, true);
        else if (e.onMe) { H.stats.hunterLocksSurvived++; hud.note(`Shook ${e.name} off`); }
      } else if (e.type === 'steal') {
        if (e.mine) {
          H.steal(e.amount); N.applied(e.amount);
          hud.big('steal', `Stolen from ${e.on}`, '+' + money(e.amount)); g.audio.play('bank', { amount: e.amount });
        } else if (e.onMe) {
          const before = H.hot;
          H.robbed(e.amount); N.applied(H.hot - before);
          hud.big('robbed', `Robbed by ${e.by}`, '-' + money(e.amount)); g.audio.play('lost', {});
        } else hud.note(`${e.by} robbed ${e.on} of ${money(e.amount)}`);
      } else if (e.type === 'ram') H.addHeat(e.heat, `Rammed ${e.name}`);
      // out of a safehouse, near the others (after the moment in the garage: safehouses)
      else if (e.type === 'out') { const z = N.local(e.z, v.z); hud.note(`Coming out near ${e.name}`); if (this.rejoinIn > 0) this.outAt = z; else g.travelTo(z); }
      else if (e.type === 'back') g.snapBack(N.local(e.z, v.z), e.lat);
      else if (e.type === 'banked') {
        const paid = e.amount * g.progress.cashFactor;
        H.stats.bankedPaid += paid;
        g.save.addCash(paid);
        if (g.hud.payout) g.hud.payout({ amount: paid });
        g.challenge('streakCash', paid, 'max');
        g.challenge('earned', paid);
        hud.big('bank', 'Banked', money(paid));
        g.audio.play('bank', { amount: paid });
        g.save.write();
      } else if (e.type === 'bankFail') {
        if (e.amount > 0) { H.stats.banked -= e.amount; H.stats.banks = Math.max(0, H.stats.banks - 1); }
        if (e.reason !== 'nothing') hud.note(e.amount > 0 ? `Could not bank (${e.reason}): the cash is still hot` : `Could not bank: ${e.reason}`, true);
      }
      else if (e.type === 'votes') hud.note(`Vote to remove ${e.onMe ? 'you' : e.name}: ${e.n} of ${e.need}`, e.onMe);
      else if (e.type === 'reported') g.hud.toast(e.ok ? 'Report sent' : 'Report not sent: try again later');
      else if (e.type === 'closed') { this.netClosed(e.why); return; }
      else if (g.netEvent) g.netEvent(e);          // chat and races (main.js)
    }
  }

  // Into a safehouse garage online: the heat, stars and police reset here and now; the cash is
  // the server's to bank, and is paid when it says so ('banked').
  netBank() {
    const H = this.heat, amount = Math.round(H.hot);
    if (amount <= 0) return;
    H.bank();
    this.net.bank(H, amount);
    this.police.clear();
    this.hud.note('Banking…');
  }

  // The connection ended under the run: the drive goes on alone.
  netClosed(why) {
    const g = this.game;
    const text = { kicked: 'You were voted off the highway: driving alone', moves: 'Disconnected: your car’s moves did not add up. Driving alone', elsewhere: 'You are driving somewhere else now: this one goes on alone',
      idle: 'Away for too long: driving alone', reload: 'Highway Swerve has been updated: it reloads when you are back in the garage' }[why] || 'Lost the connection: driving alone';
    this.detach();
    this.bounty.count = HEAT.drivers;
    if (g.netGone) g.netGone(why);
    g.hud.toast(text);
  }

  netTags(tags, v) {
    const N = this.net, g = this.game, onMe = N.locks.onMe;
    if (!g.merged) return;          // still in the garage or the lot: the walls are between
    for (const p of N.drawn(v)) {
      const pv = p.vehicle;
      const dist = Math.hypot(pv.x - v.x, pv.z - v.z);
      if (dist > TAG.far) continue;
      const s = this.view.project(pv.x, pv.y + 1.8, pv.z, g.camera);
      if (!s) continue;
      tags.push({ id: 'p' + p.id, x: s.x, y: s.y, d: dist, name: p.name, hot: p.hot, human: true,
        wanted: p.hot >= HEAT.wantedAt, hunt: !!(onMe && onMe.by === p.id), immune: !!(p.flags & 2) });
    }
  }

  // The lock bar: the server's locks (between players) first, else the AI drivers'.
  netLockView() {
    const N = this.net, L = N.locks, own = this.bounty.lockView();
    const mine = L.mine && N.players.get(L.mine.on);
    return {
      steal: L.mine ? { name: N.name(L.mine.on), t: L.mine.shown || 0, amount: Math.round((mine ? mine.hot : 0) * HEAT.stealShare) } : own.steal,
      robbed: L.onMe ? { name: N.name(L.onMe.by), t: L.onMe.shown || 0 } : own.robbed,
    };
  }

  // ---------------------------------------------------------------- drawing

  // After the player's car is placed. lit: night or tunnel light; env: reflection strength.
  render(dt, lit, wet, env) {
    if (!this.active) return;
    const g = this.game, v = g.vehicle;
    const s = this.counting ? this.nextExit(v.z) : null;
    let P = this.police;
    if (this.road && (this.road.units.length || this.road.spikes.length)) {
      P = this.drawnPolice;
      P.units = this.police.units.concat(this.road.units); P.blocks = this.police.blocks; P.spikes = this.police.spikes.concat(this.road.spikes);
    }
    this.view.update(dt, g.world, P, v, lit, wet, env);
    const others = this.net ? this.net.drawn(v) : null;
    this.view.drivers(dt, g.world, others ? this.bounty.drivers.concat(others.map((p) => p.draw)) : this.bounty.drivers, lit, wet, env);
    // the other players' horns and sirens: the nearest of each is heard (online.js heard)
    if (others && g.audio.hornOther) {
      const h = this.net.heard(g.paused ? [] : others);
      g.audio.hornOther(!!h.horn, h.horn && h.horn[0].parts.horn, h.horn ? h.horn[1] : 0);
      g.audio.wail('other', h.siren && h.siren[0].parts.siren, h.siren ? h.siren[1] : 0);
    } else if (g.audio.hornOther) { g.audio.hornOther(false); g.audio.wail('other', null); }
    // sirens: loudest with a car close, faint at the edge of sight
    const near = this.police.nearest(v);
    const siren = this.frozen ? 0 : near < HEAT.sightRange ? Math.max(0.12, 1 - near / HEAT.sightRange) : (this.police.heli.on ? 0.08 : 0);
    if (g.audio.siren) g.audio.siren(g.paused ? 0 : siren);
    this.hudFrame(s, v);
  }

  hudFrame(s, v) {
    const H = this.heat, P = this.police, w = this.game.world;
    let sign = null;
    const block = P.blocks.find((b) => b.z > v.z && b.z - v.z < HEAT.roadblockWarn);
    const spike = P.spikes.find((x) => !x.hit && x.z > v.z && x.z - v.z < 260);
    const step = (d) => (d < 100 ? Math.max(10, Math.round(d / 10) * 10) : Math.round(d / 50) * 50);
    if (block) sign = { kind: 'block', title: 'Roadblock', sub: `${step(block.z - v.z)} m · gap ${block.gap === 0 ? 'right' : 'left'}` };
    else if (spike) sign = { kind: 'spike', title: 'Spike strip', sub: `${step(spike.z - v.z)} m · ${laneName(spike.lane, w.laneCount)}` };
    else if (s && s.layout.zDiverge - v.z < HEAT.safeWarn && s.layout.EB > v.z && !s.banked && (s.closed || v.lat > -s.layout.W || v.z < s.layout.zNose)) {      // (down the ramp the green door says it)
      const d = s.layout.zDiverge - v.z;
      sign = !s.closed
        ? { kind: 'safe', title: 'Safehouse exit', sub: d > 0 ? `${step(d)} m · keep right` : 'into the garage to bank' }
        : { kind: 'closed', title: 'Safehouse closed', sub: 'shake the police car on you' };
    }
    const wantedMe = this.bounty.isWanted(H.hot), others = this.net ? this.net.players.size : 0;
    const who = !this.net ? '' : others ? `${others + 1} players on the highway` : 'Nobody else on the highway';
    this.hud.frame({ stars: H.stars, seen: H.seen, cool: H.coolFraction, hot: H.hot, banked: H.stats.bankedPaid, bust: H.bust, sign, wanted: [wantedMe ? 'WANTED' : '', who].filter(Boolean).join(' · ') });
    // tags over the other drivers, and the lock ring
    const g = this.game, tags = [];
    for (const d of this.bounty.drivers) {
      const dv = d.vehicle;
      const dist = Math.hypot(dv.x - v.x, dv.z - v.z);
      if (dist > TAG.far) continue;
      const p = this.view.project(dv.x, dv.y + 1.8, dv.z, g.camera);
      if (!p) continue;
      tags.push({ id: d.id, x: p.x, y: p.y, d: dist, name: d.name, hot: d.hot, wanted: this.bounty.isWanted(d.hot), hunt: d.role === 'hunt', immune: d.immune > 0 });
    }
    if (this.net) this.netTags(tags, v);
    this.hud.tags(tags);
    this.hud.lock(this.net ? this.netLockView() : this.bounty.lockView());
    // the minimap's label: the next safehouse when nothing nearer is named
    const dz = s ? s.layout.zDiverge - v.z : -1;
    this.game.minimap.nextOverride = dz > 0 && dz < 2500 ? `Safehouse exit ${dz < 1000 ? step(dz) + ' m' : (dz / 1000).toFixed(1) + ' km'}` : null;
  }

  // Drawn on the minimap (minimap.js overlay): the safehouse, roadblocks, spikes, police, the helicopter.
  drawMap(g, px, py, world, scale, size, oz, ahead, behind) {
    if (!this.active) return;
    const P = this.police, v = this.game.vehicle;
    const lane = (z0, z1, lat, w, col) => {
      if (z1 < oz - behind || z0 > oz + ahead) return;
      const a = Math.max(z0, oz - behind), b = Math.min(z1, oz + ahead);
      g.fillStyle = col; g.beginPath();
      for (let i = 0; i <= 8; i++) { const z = a + ((b - a) * i) / 8, x = world.centerX(z) + lat + w / 2; i ? g.lineTo(px(x, z), py(x, z)) : g.moveTo(px(x, z), py(x, z)); }
      for (let i = 8; i >= 0; i--) { const z = a + ((b - a) * i) / 8, x = world.centerX(z) + lat - w / 2; g.lineTo(px(x, z), py(x, z)); }
      g.closePath(); g.fill();
    };
    for (const ex of this.exits) {
      const L = ex.layout;
      if (L.EB < oz - behind || L.EA > oz + ahead || !L.outline) continue;
      g.beginPath();
      L.outline.forEach(([z, lat], i) => { const x = world.centerX(z) + lat; i ? g.lineTo(px(x, z), py(x, z)) : g.moveTo(px(x, z), py(x, z)); });
      g.closePath();
      g.fillStyle = ex.closed ? 'rgba(255,59,59,0.7)' : 'rgba(63,224,160,0.7)'; g.fill();
    }
    for (const b of P.blocks) lane(b.z - 3, b.z + 3, b.gap === 0 ? world.laneWidth / 2 : -world.laneWidth / 2, world.laneWidth * 4, 'rgba(61,123,255,0.95)');
    for (const sp of P.spikes) if (!sp.hit) lane(sp.z - 1.5, sp.z + 1.5, sp.lat, world.laneWidth, 'rgba(255,210,31,0.95)');
    const flash = (performance.now() / 250) % 2 < 1;
    const r = Math.max(3, size / 42);
    for (const d of this.bounty.drivers) {
      const c = d.vehicle;
      if (c.z < oz - behind || c.z > oz + ahead) continue;
      const wanted = this.bounty.isWanted(d.hot), rr = wanted ? r * 1.5 : r;
      g.fillStyle = d.role === 'hunt' ? '#c58bff' : wanted ? '#ffd21f' : 'rgba(255,255,255,0.8)';
      g.beginPath(); g.arc(px(c.x, c.z), py(c.x, c.z), rr, 0, Math.PI * 2); g.fill();
      if (wanted) { g.strokeStyle = '#ff8a2a'; g.lineWidth = Math.max(1.5, size / 120); g.stroke(); }
    }
    if (this.net) {
      for (const p of this.net.onRoad()) {
        const c = p.vehicle;
        if (c.z < oz - behind || c.z > oz + ahead) continue;
        const wanted = p.hot >= HEAT.wantedAt, rr = wanted ? r * 1.6 : r * 1.25;
        g.fillStyle = wanted ? '#ffd21f' : '#4fd1ff';
        g.beginPath(); g.arc(px(c.x, c.z), py(c.x, c.z), rr, 0, Math.PI * 2); g.fill();
        g.strokeStyle = wanted ? '#ff8a2a' : '#ffffff'; g.lineWidth = Math.max(1.5, size / 120); g.stroke();
      }
    }
    for (const u of P.units) {
      const c = u.vehicle;
      if (c.z < oz - behind || c.z > oz + ahead) continue;
      g.fillStyle = (flash ^ (u.id % 2 === 0)) ? '#ff3b3b' : '#3d7bff';
      g.beginPath(); g.arc(px(c.x, c.z), py(c.x, c.z), r, 0, Math.PI * 2); g.fill();
    }
    if (P.heli.k > 0.3) {
      g.strokeStyle = flash ? '#ff3b3b' : '#3d7bff'; g.lineWidth = Math.max(2, size / 90);
      const hx = px(P.heli.x, Math.min(P.heli.z, oz + ahead)), hy = py(P.heli.x, Math.min(P.heli.z, oz + ahead));
      g.beginPath(); g.arc(hx, hy, size / 9, 0, Math.PI * 2); g.stroke();
    }
  }
}

function laneName(lane, n) {
  if (lane === 0) return 'right lane';
  if (lane === n - 1) return 'left lane';
  return lane === (n - 1) / 2 ? 'middle lane' : lane < (n - 1) / 2 ? 'right of centre' : 'left of centre';
}

// The same in the car park, where cars point any way: yours is pushed clear of theirs (two discs to a car).
function nudge(a, b) {
  const ra = a.width * 0.52, rb = b.width * 0.52, la = a.length / 2 - ra, lb = b.length / 2 - rb;
  if (Math.hypot(b.x - a.x, b.z - a.z) > (a.length + b.length) / 2) return false;
  let hit = false;
  const sa = Math.sin(a.yaw), ca = Math.cos(a.yaw), sb = Math.sin(b.yaw), cb = Math.cos(b.yaw);
  for (const i of [1, 0, -1]) for (const j of [1, 0, -1]) {
    const dx = (a.x + sa * la * i) - (b.x + sb * lb * j), dz = (a.z + ca * la * i) - (b.z + cb * lb * j), d = Math.hypot(dx, dz), over = ra + rb - d;
    if (over <= 0 || d < 1e-3) continue;
    const nx = dx / d, nz = dz / d, into = a.vx * nx + a.vz * nz;
    a.x += nx * over; a.z += nz * over;
    if (into < 0) { a.vx -= nx * into; a.vz -= nz * into; }
    hit = true;
  }
  return hit;
}

// Another player's car against yours: yours is pushed aside, sideways along the road (race.js's
// rule, but only your car moves: theirs is where their own game says it is).
function shove(road, a, b) {
  const dz = b.z - a.z;
  if (Math.abs(dz) > ((a.length + b.length) / 2) * 0.92) return false;
  const dl = b.lat - a.lat;
  const over = (a.width + b.width) / 2 - Math.abs(dl);
  if (over <= 0) return false;
  const h = road.heading(a.z), dir = dl >= 0 ? 1 : -1;
  a.x -= Math.cos(h) * dir * over; a.z += Math.sin(h) * dir * over;
  const across = a.acrossSpeed();
  if (across * dir > 0) { a.vx -= Math.cos(h) * across * 0.8; a.vz += Math.sin(h) * across * 0.8; }
  return true;
}
