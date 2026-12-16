// Races and time trials from a lobby (docs/lobbies-plan.md, 2026-12-14): against the other players in
// it, or, with nobody else there, against the computer (a race) or the clock (a trial). The server runs
// the meeting (tools/online/rules.mjs start, startRace, finished): who is in it, when the lights go out,
// and who came home when. Here: MeetRace is race.js's Race with other players for rivals, and RaceMeet
// takes the player from the lobby screen to the line and back again.
import { Race } from './race.js';
import { RACES, RACE_DIFFICULTIES, CARS, UPGRADES, racePrize } from './data.js';
import { SharedRoad } from './sharedroad.js';
import { trialOf, eventName } from './lobby.js';

export const MEET = {
  purse: 1000,               // $ the winner of a race between players gets, times the race's and the car's worth (data.js racePrize)
  xpPurse: 800,              // and the XP (÷ 30, as data.js does for a race's XP); the Roblox version's OnlineRace.SKILL
  shares: [1, 0.5, 0.3, 0.2, 0.15, 0.1, 0.1, 0.1],      // and the others, by place
  crowd: [0.8, 0.1],         // all of it times 0.8 + 0.1 a player in the race (2 to 8 count): 1.0 for two, 1.6 for eight (Roblox's OnlineRace)
  skill: 'hardcore',         // the computer's drivers in a race with nobody else in the lobby (owner, 2026-12-11)
  lights: 0.9,               // s between the lights
  row: 9,                    // m between two rows on the grid
  board: 7,                  // s the results stand before everybody is back in the lobby
  lead: 0.06,                // s: the others are drawn this far on from the last word of them
};
export const BEST = Object.fromEntries(UPGRADES.map((u) => [u.id, u.levels.length - 1]));     // every upgrade

// What a place in a race between players pays: { cash, xp }. players: how many were in it (the more, the more
// it pays; left out, two).
export function meetPrize(race, place, car, players = 2) {
  const hard = RACE_DIFFICULTIES.find((d) => d.id === 'hard'), most = MEET.shares.length;
  const crowd = MEET.crowd[0] + MEET.crowd[1] * Math.min(most, Math.max(2, players || 2));
  const share = (place >= 1 ? MEET.shares[place - 1] ?? MEET.shares[most - 1] : 0) * crowd;
  return {
    cash: Math.round(racePrize(race, { ...hard, purse: MEET.purse }, 1, car) * share / 10) * 10,
    xp: Math.round(racePrize(race, { ...hard, purse: MEET.xpPurse }, 1) / 30 * share),
  };
}

// Where a racer stands on the grid: the lanes from the middle out, then another row behind.
export function gridSlot(i, laneCount) {
  const mid = (laneCount - 1) / 2, lanes = Array.from({ length: laneCount }, (_, l) => l).sort((a, b) => Math.abs(a - mid) - Math.abs(b - mid) || a - b);
  return { lane: lanes[i % laneCount], back: Math.floor(i / laneCount) * MEET.row };
}

export class MeetRace extends Race {
  // e: the server's word ({ id, ids, go }); net: the OnlineSession. The player's car is put on the grid.
  startNet(def, player, car, net, e) {
    const road = this.road, me = net.you.id;
    this.def = def; this.car = car; this.active = true;
    this.phase = 'countdown'; this.clock = 0; this.count = 0; this.time = 0;
    this.startZ = player.z; this.finishZ = player.z + def.length;
    this.finished = 0; this.position = 1; this.result = null; this.endTimer = 0;
    this.events.length = 0;
    this.skill = RACE_DIFFICULTIES[0];
    this.net = net; this.meet = e;
    this.homes = new Map();                  // player id -> seconds, as the server says them
    this.crossed = 0;                        // seconds at which this player crossed the line
    const line = this.startZ;
    const stand = (v, i) => { const s = gridSlot(i, road.laneCount); v.reset(line - s.back, s.lane, 0); };
    stand(player, Math.max(0, e.ids.indexOf(me)));
    this.rivals = [];
    e.ids.forEach((id, i) => {
      const p = net.players.get(id);
      if (id === me || !p) return;
      p.vehicle.road = road;
      stand(p.vehicle, i);
      this.rivals.push({ id, remote: p, vehicle: p.vehicle, car: p.body, name: p.name, paint: p.paint, fit: p.fit, done: false, finishTime: 0, ghostT: 0, lanes: [] });
    });
    this.total = e.ids.length;
    return this.rivals;
  }

  cancel() { super.cancel(); this.net = null; this.meet = null; }

  // The server says a racer is home (netrace's RaceMeet passes it on).
  home(id, time) {
    this.homes.set(id, time);
    const r = this.rivals.find((x) => x.id === id);
    if (r && !r.done) { r.done = true; r.finishTime = time; this.finished++; }
  }
  place(id) { const t = this.homes.get(id); let n = 1; for (const [o, s] of this.homes) if (o !== id && (s < t || (s === t && o < id))) n++; return n; }

  update(dt, player, traffic) {
    if (!this.net) return super.update(dt, player, traffic);
    if (!this.active) return null;
    const left = (this.meet.go - this.net.serverNow()) / 1000;
    if (this.phase === 'countdown') {
      const n = left > 3 * MEET.lights ? 0 : Math.max(1, Math.ceil(left / MEET.lights));
      if (n && n !== this.count) { this.count = n; this.events.push({ type: 'count', n }); }
      if (left <= 0) { this.phase = 'racing'; this.count = 0; this.events.push({ type: 'go' }); }
      return null;
    }
    if (this.phase === 'finished') return null;
    this.time = -left;
    let ahead = 0;
    for (const r of this.rivals) if (r.done || r.vehicle.z > player.z) ahead++;
    this.position = 1 + ahead;
    const me = this.net.you.id;
    if (!this.crossed && player.z >= this.finishZ) { this.crossed = this.time; this.events.push({ type: 'crossed', time: this.time }); }
    if (this.crossed && (this.homes.has(me) || this.time - this.crossed > 1.5)) {
      if (!this.homes.has(me)) this.home(me, this.crossed);          // (no word from the server: as it was here)
      const place = this.place(me), prize = meetPrize(this.def, place, this.car, this.total);
      this.position = place;
      this.result = { position: place, prize: prize.cash, won: place === 1, time: this.homes.get(me) };
      this.time = this.result.time;
      this.phase = 'finished';
      this.events.push({ type: 'finish', position: place, prize: prize.cash, xp: prize.xp, won: place === 1 && this.total > 1, time: this.time });
    }
    return null;
  }

  view(player) {
    const v = super.view(player);
    if (v && this.net) { v.total = this.total; if (this.phase === 'countdown') v.remaining = this.def.length; }
    return v;
  }
}

const clock = (s) => `${Math.floor(s / 60)}:${(s % 60).toFixed(2).padStart(5, '0')}`;
const money = (n) => '$' + Math.round(n).toLocaleString('en-US');

export class RaceMeet {
  // game: main.js's Game. It asks of it: party (the lobby's OnlineSession), net, race, trial, vehicle,
  // traffic, roadWorld, hud, curtain(), lobbyRace(), lobbyTrial(), toLobby(), state.
  constructor(game, hudRoot) {
    this.g = game;
    this.on = false;                  // from the lobby's start to the way back to it
    this.ev = null;                   // the event (lobby.js): a race id, or 'tt:' and a route
    this.id = 0;                      // the server's race id (0: alone, against the computer or the clock)
    this.road = null;                 // the traffic the racers share (sharedroad.js)
    this.token = 0;
    this.left = 0;
    this.hint = null;                 // what the HUD's standing hint says (main.js)
    const el = this.el = document.createElement('div');
    el.className = 'hs-rr';
    el.setAttribute('role', 'status');
    hudRoot.appendChild(el);
  }

  def(id) { return RACES.find((r) => r.id === id) || null; }
  get net() { const n = this.g.net; return n && n.live ? n : null; }
  get trialNet() { return this.on && !!trialOf(this.ev) && !!this.id; }

  // The host started the lobby's event (main.js partyEvent): from the lobby screen to the line. With
  // nobody else in it, a race against the computer, or the time trial alone.
  begin(e) {
    const g = this.g, party = g.party;
    if (!party || !party.live) return;
    this.token++;
    this.clear();
    this.on = true; this.ev = e.race; this.left = 0;
    const alone = e.ids.length < 2;
    if (alone) party.quitRace();
    this.id = alone ? 0 : e.id; this.go = alone ? 0 : e.go;
    const route = trialOf(e.race);
    if (route) { g.lobbyTrial(route, alone ? null : e); return; }
    if (!this.def(e.race)) { this.back(); return; }
    g.lobbyRace(e.race, alone ? { id: e.race, difficulty: MEET.skill } : { id: e.race, net: e });
  }

  // Once a frame while driving (not paused).
  frame(dt) {
    const g = this.g, net = this.net;
    if (!this.on) return;
    const race = g.race, T = g.trial;
    if (race.net && net) {
      net.pose(g.vehicle, MEET.lead);
      for (const r of race.rivals) if (!net.players.has(r.id) && !r.gone) { r.gone = true; r.vehicle.z -= 4000; }      // left: out of sight
      net.sendState(dt, g.vehicle, { off: false, merged: true, blk: [] });
      if (this.road) { this.road.update(dt, g.vehicle.z); this.road.say(dt, g.vehicle.z, null); }
      if (race.phase === 'racing' && this.held) { this.held = false; g.traffic.spawnOff = false; }
    }
    // a time trial together: the others as ghosts (main.js lobbyGhosts), and the lights on the server's clock
    if (this.trialNet && net && T.active) {
      net.pose(g.vehicle);
      net.sendState(dt, g.vehicle, { off: false, merged: true, blk: [] });
      if (T.holding) T.goIn((this.go - net.serverNow()) / 1000);
    }
    const left = this.go && net ? Math.ceil((this.go - net.serverNow()) / 1000) : 0;
    if ((race.net && race.phase === 'countdown') || (this.trialNet && T.holding)) this.hint = left > 3 ? `${eventName(this.ev)} · starts in ${left} s` : null;
    else this.hint = null;
    if (this.left > 0) {
      this.left -= dt;
      if (this.left <= 0) this.back();
    }
    if (this.id && !net && !this.left) { this.left = MEET.board; }        // the connection went: back to the garage
  }

  // News from the server (main.js netEvent).
  event(e) {
    const race = this.g.race;
    if (e.type === 'raceNo' && e.why === 'time') { if (this.on && !this.left) this.left = MEET.board; }      // (the server does not believe it)
    else if (e.type === 'home') { if (race.net) race.home(e.id, e.time); }
    else if (e.type === 'raceOver') { if (this.on && this.id === e.id) this.results(e); }
  }

  // The lights go out at this time (the server's clock): main.js says so once the car is on the line.
  started(def, e) {
    const g = this.g;
    this.go = e.go;
    if (!def) return;            // (a time trial: no traffic)
    this.road = def.traffic === false ? null : new SharedRoad(g.roadWorld, g.traffic, g.net);
    this.held = false;
    if (this.road && e.ids[0] !== g.net.you.id) { g.traffic.clear(); g.traffic.spawnOff = true; this.held = true; }      // the first of them puts it there
  }

  // The player is over the line (a race's 'crossed', a trial's 'finish').
  crossed(time) { const net = this.net; if (net && this.id) net.finish(time); }

  // It is over: who came where, for a moment, and back to the lobby.
  results(e) {
    const g = this.g, race = g.race, net = this.net, me = net && net.you ? net.you.id : 0, trial = !!trialOf(this.ev);
    const pay = (i) => (!trial && race.def ? money(meetPrize(race.def, i + 1, race.car, e.of || race.total).cash) : '');
    const rows = e.places.map((p, i) => ({ n: i + 1, name: p.id === me ? 'You' : net ? net.name(p.id) : 'Driver', time: clock(p.time), prize: pay(i), me: p.id === me }));
    this.el.textContent = '';
    const h = document.createElement('h3');
    h.textContent = `${eventName(this.ev)} results`;
    const ol = document.createElement('ol');
    for (const r of rows) {
      const li = document.createElement('li');
      if (r.me) li.className = 'hs-rr__me';
      for (const [c, t] of [['n', r.n], ['name', r.name], ['t', r.time], ['p', r.me ? r.prize : '']]) { const s = document.createElement('span'); s.className = 'hs-rr__' + c; s.textContent = t; li.append(s); }
      ol.append(li);
    }
    if (!rows.length) { const li = document.createElement('li'); li.textContent = 'Nobody finished'; ol.append(li); }
    this.el.append(h, ol);
    this.el.classList.add('hs-rr--on');
    if (race.net && race.phase !== 'finished') race.phase = 'finished';
    this.left = MEET.board;
  }

  // Back to the lobby.
  back() {
    const g = this.g, token = ++this.token;
    this.left = 0;
    if (g.state !== 'drive') return;
    g.curtain(async () => { if (this.token === token && g.state === 'drive') g.toLobby(); });
  }
  // Out of it before its end.
  quit() { const net = this.net; if (net && this.id) net.quitRace(); this.back(); }

  // Everything put away (back in the lobby, or in the garage).
  clear() {
    this.on = false; this.ev = null; this.id = 0; this.go = 0; this.left = 0; this.road = null; this.held = false;
    this.el.classList.remove('hs-rr--on');
    this.hint = null;
  }
  reset() { this.token++; this.clear(); }
}
