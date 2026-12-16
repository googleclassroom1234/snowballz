// Steal the Heat trial (2026-11-21): the rules of Heat Run and Bounty. Swerving earns
// HOT CASH that is not yours yet; carrying it raises WANTED STARS and brings police;
// it is only kept by driving through a SAFEHOUSE while no police car can see you.
// Pinned by police long enough, you are BUSTED and lose the hot cash (never cars or
// banked money). The spec is the roblox-dev vault's "Highway Swerve trial spec.md".
//
// Logic only: no DOM, no three.js. Every number that tunes these modes is in HEAT
// below, so the trial can be balanced in one place. police.js drives the police,
// heatmode.js wires this into the game, heathud.js draws it.

// ------------------------------------------------------------------ tuning

export const HEAT = {
  // Money.
  crashLoss: 0.05,          // share of hot cash a crash costs at 1 star or more (0.25, then 0.1, until the owner asked for less, 2026-11-22)
  crashMinHit: 6,           // m/s of closing speed for a hit to count as a crash for the money (a bump does not)

  // More ways to earn hot cash (owner, 2026-11-22), each times the level's multiplier, adding no heat:
  tierBonus: 15,            // reaching a streak tier pays its multiplier times this at once (x10: $150)
  escapeBonus: 400,         // losing a star by getting away pays this times the stars you had
  roadblockBonus: 600,      // through a roadblock's gap without crashing
  spikeDodge: 200,          // past a spike strip without touching it
  slipBonus: 500,           // the bust meter past slipFrom, then back to empty: slipped the box-in
  slipFrom: 0.5,
  crashCooldown: 1.0,       // seconds: one collision costs once, however many steps it lasts

  // Wanted stars: heat needed for each (index = stars). Heat = the cash of every scoring move
// made (as it is made, the running streak included) plus speed trap, zone and board cash, plus bumps.
  // Tuned from the trial's own bot runs (README, "Steal the Heat"): the first star about
  // 20 to 30 s into a run in the starter car.
  stars: [0, 150, 1500, 5000, 12000, 30000],
  trapBump: 1500,           // flashing a speed trap (80 mph or more)
  touchBump: 1000,          // touching a police car
  spikeBump: 1000,          // running over a spike strip
  coolTime: 20,             // seconds unseen to drop one star

  // Seen and unseen.
  sightRange: 180,          // metres along the road, ahead or behind, a police car can see you
  tunnelSight: 60,          // ...in a tunnel (review: the tunnel breaks line of sight)
  copNearMiss: 500,         // heat for a near miss on a police car, which also pays double (review)

  // Busted.
  bustSpeed: 20,            // m/s: slower than this with a police car close is being pinned
  bustNear: 6,              // metres (centre to centre) a police car counts as close
  bustBox: 5,               // metres: police on both sides, or ahead, within this pins you at any speed
  bustFill: 3.0,            // seconds of pinning to be busted
  bustDrain: 2,             // the meter drains this many times faster than it fills
  freeze: 2.0,              // seconds of freeze-frame on a bust

  // Police (police.js).
  maxPolice: 6,             // cars on the road at once, roadblocks included
  // Who chases you at each star level (index = stars).
  units: [
    { patrol: 0, interceptor: 0 },
    { patrol: 1, interceptor: 0 },
    { patrol: 2, interceptor: 0 },
    { patrol: 2, interceptor: 2 },
    { patrol: 1, interceptor: 2 },
    { patrol: 1, interceptor: 2 },
  ],
  patrolCar: 'halvard',     // the body each kind uses (CARS id); performance comes from the player's car
  interceptorCar: 'raijin',
  patrolPerf: 1.06,         // power relative to the player's car (top speed goes with its cube root)
  interceptorPerf: 1.2,
  catchUp: 1.0,             // extra power, at most, for a chasing car far behind you (a rubber band)
  topBoost: 0.22,           // ... and extra top speed (and that share less drag), so it closes even at your top speed
  loseTime: 5,              // seconds out of sight (and done responding) before a car has lost you
  yieldEvery: 0.8,          // seconds between a chasing car's siren clearing the car ahead of it (traffic pulls over)
  dispatch: 1.5,            // seconds from a new star to the first car of it
  spawnGap: 3.0,            // seconds between two cars joining
  respond: 14,              // seconds a new car chases from out of sight before it can lose you
  spawnBehind: 150,         // metres behind the player a car joins (out of view: the chase camera looks ahead)
  spawnPace: 10,            // m/s faster than you when it joins
  despawnBehind: 420,       // metres behind (and unseen) where a car leaves
  followGap: 9,             // metres a chasing car keeps behind you in your lane
  pinGap: 6.5,              // ... and closes to while you are slow
  blockAhead: 13,           // metres ahead an interceptor gets before it brakes in front of you
  blockBrake: 18,           // m/s under the player's speed the cop aims for during a brake check
  brakeCheckRange: 26,      // metres ahead of the player that a brake check can start
  brakeCheckTime: 0.8,      // seconds a cop holds the brake check before recovering
  pitGap: 2.8,              // metres behind the player's centre a flanker aims for before a PIT
  pitAlign: 1.8,            // how far off that gap a flanker can be and still turn in
  pitTime: 1.05,            // seconds a flanker aims into the player's lane
  maneuverCooldown: 2.5,   // seconds before the same unit tries another maneuver
  // Roadblocks and spike strips (4 stars and up).
  roadblockStars: 4,
  roadblockEvery: [1500, 2500],   // metres between roadblocks
  roadblockWarn: 300,       // the sign shows this far ahead
  roadblockCars: 3,         // across 4 of the 5 lanes, one edge lane left open
  spikeEvery: [900, 1400],  // metres between spike strips
  spikeAhead: 380,          // a strip is laid this far ahead of you, in your lane then
  spikeGrip: 0.6,           // grip multiplier while spiked (-40 %)
  spikeSeconds: 8,
  // Helicopter (5 stars): sees you everywhere but in a tunnel.
  heliStars: 5,

  // Safehouses: exit ramps off the slow lane to a garage (exits.js), driven into unseen.
  safeFirst: 1300,          // metres after the start to the first one (at least 1.2 km ahead: the world must not have built it yet)
  safeGap: [1500, 2000],    // metres between them
  safeWarn: 500,            // the HUD sign shows this far before the exit lane opens
  safeWatch: 0,             // metres: a police car this close shuts the door; 0, always open (owner, 2026-11-21:
                            // with police on you the door was always shut; the police cannot follow you off the highway)

  // Bounty (stage 2, bounty.js). The spec's wantedAt of 8,000 is scaled to this game's
  // earnings like the stars (a few thousand an hour's driving in the starter car): Normal 3,000.
  wantedAt: 3000,           // hot cash at which any driver, the player included, is WANTED
  stealRange: 15,           // metres: tail a WANTED driver this close...
  stealTime: 3.0,           // ...for this long to steal
  stealBreak: 25,           // metres: past this the lock empties at once
  stealFade: 3,             // seconds a full ring takes to empty without contact (review: it fades, not resets)
  stealCone: 0.6,           // radians either side of straight ahead the target must be in (review: a forward cone)
  lockMargin: 2,            // m/s over the player's speed an AI hunter can target while locked on
  stealShare: 0.5,          // of the victim's hot cash, and the heat with it
  stealImmunity: 30,        // seconds a driver just robbed cannot be robbed again
  hunterGrace: 60,          // seconds into a run before a hunter may go for the player
  drivers: 4,               // AI drivers on the road
  hunters: 1,               // of them hunting the player at once while the player is WANTED
  hunterCatchUp: 1.2,       // a hunter's rubber band (extra power at most), as the police's
  fleePace: 0.92,           // share of its top speed a WANTED driver flees at with you behind it (catchable with skill and traffic)
  aiRate: 6,                // an AI driver's hot cash per second (times the level's multiplier)...
  aiBurst: [100, 450],      // ...plus a burst like this every 7 to 18 s (about $40 a second in all on Normal: WANTED in a minute or so)
  // Keeping a driver to steal from in reach (owner playtest 2026-11-22: "no one for me to get"), and keeping the drivers racing.
  driverStartHot: [0.4, 1.1],    // the first drivers start this share of wantedAt (some already WANTED)
  respawnHot: [0.2, 0.8],       // a fresh driver (after a bank, or put back near you) starts this share of wantedAt
  bankMark: [1.2, 2.0],           // a driver banks once over this many times wantedAt (it stays WANTED a good while)
  // Somebody to rob up ahead (the Roblox version's Heat.luau and Rivals.luau, ported 2026-12-11 in
  // place of the hottest driver earning 3 times faster): a WANTED driver keeps close in front, and one
  // you have passed makes way for a fresh WANTED one further on, joining out of view.
  driverMost: 3,                  // times wantedAt: a driver earns no more than this
  wantedMin: 2,                   // with fewer WANTED drivers than this ahead of you (within wantedReach), another joins there
  wantedReach: 450,               // metres ahead that count
  wantedGap: [20, 50],            // metres ahead of you a WANTED driver keeps to...
  wantedEase: 16,                 // ...dropping to this many m/s under your speed when it is further ahead
  passed: 80,                     // metres behind you at which a driver can make way for one in front...
  dealAhead: [300, 400],          // ...which joins this far ahead (metres), where it cannot be seen...
  dealHot: [1.05, 1.6],           // ...carrying this share of wantedAt (WANTED already)
  dealEvery: 1.5,                 // seconds between two of them
  driverCruise: 28,               // m/s: the least a driver keeps while within farAhead of you (you stopped or slow: it does not stall behind you)
  bandFrom: 120,                  // metres behind you where a driver's rubber band starts (it catches up, as the rivals do)...
  bandSpan: 260,                  // ...and is at full strength this many metres further
  farBehind: 450,                 // metres behind you a driver is put back ahead of you, out of view...
  farAhead: 900,                  // ...and metres ahead it is put back behind
  putAhead: [300, 520],           // where a driver put back ahead of you lands (metres ahead)
  putBehind: [170, 260],          // ...and behind
  stuckTime: 5,                   // seconds below 3 m/s (wedged on a wall or a wreck) before a driver is set straight
};

// Difficulty (owner, 2026-11-21): each level multiplies every streak's cash (stacked on the
// streak multiplier: an x20 streak on Hardcore pays x60) and makes the police harder. A level
// overrides the HEAT values it names for the run (setDifficulty).
export const DIFFICULTY = {
  easy: {
    name: 'Easy', mult: 1, wantedAt: 1500, drivers: 3, hunterCatchUp: 0.6,
    patrolPerf: 0.98, interceptorPerf: 1.1, catchUp: 0.5, topBoost: 0.1, loseTime: 3,
    bustFill: 3.5, coolTime: 15, sightRange: 160, crashLoss: 0.03,
  },
  normal: { name: 'Normal', mult: 2 },
  hardcore: {
    name: 'Hardcore', mult: 3, wantedAt: 4500, drivers: 5, hunters: 2, hunterCatchUp: 1.8,
    patrolPerf: 1.15, interceptorPerf: 1.32, catchUp: 1.6, topBoost: 0.35, loseTime: 8,
    bustFill: 2.5, coolTime: 30, sightRange: 240, crashLoss: 0.08, maxPolice: 7,
    spawnGap: 2, dispatch: 0.8, roadblockStars: 3, heliStars: 4, spikeEvery: [600, 1000],
    units: [
      { patrol: 0, interceptor: 0 },
      { patrol: 2, interceptor: 0 },
      { patrol: 2, interceptor: 1 },
      { patrol: 2, interceptor: 2 },
      { patrol: 2, interceptor: 2 },
      { patrol: 2, interceptor: 3 },
    ],
  },
};
const BASE = JSON.parse(JSON.stringify(HEAT));

// The level of the highway everybody shares: one for all, so that all the players earn alike and
// the server (tools/online/rules.mjs) judges by the same values. Hardcore (owner, 2026-12-11).
export const HIGHWAY_LEVEL = 'hardcore';

// Put a level's values into HEAT for the run (the base values for anything it does not name).
export function setDifficulty(id) {
  const lv = DIFFICULTY[id] ? id : 'normal';
  for (const k of Object.keys(BASE)) HEAT[k] = JSON.parse(JSON.stringify(BASE[k]));
  for (const [k, v] of Object.entries(DIFFICULTY[lv])) if (k !== 'name' && k !== 'mult') HEAT[k] = v;
  HEAT.level = lv;
  HEAT.mult = DIFFICULTY[lv].mult;
  return lv;
}

// The settings a run was played with, recorded beside its stats.
export function tuningSnapshot() {
  const H = HEAT;
  return {
    difficulty: H.level || 'normal', mult: H.mult || 1,
    stars: H.stars, crashLoss: H.crashLoss, coolTime: H.coolTime, sightRange: H.sightRange,
    bustFill: H.bustFill, patrolPerf: H.patrolPerf, interceptorPerf: H.interceptorPerf,
    safeGap: H.safeGap, roadblockEvery: H.roadblockEvery, spikeGrip: H.spikeGrip,
  };
}

export function starsFor(heat) {
  let s = 0;
  while (s < HEAT.stars.length - 1 && heat >= HEAT.stars[s + 1]) s++;
  return s;
}

// ------------------------------------------------------------------ stats

export const STATS_KEY = 'hs.heat.stats.v1';
const STATS_MAX = 300;

export function loadRuns() {
  try { const a = JSON.parse(localStorage.getItem(STATS_KEY) || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; }
}

export function saveRun(run) {
  const runs = loadRuns();
  runs.push(run);
  while (runs.length > STATS_MAX) runs.shift();
  try { localStorage.setItem(STATS_KEY, JSON.stringify(runs)); } catch (e) { /* storage full or blocked */ }
  return runs;
}

// What the owner's targets read off a set of runs (spec section 6).
export function summarize(runs) {
  const n = runs.length;
  if (!n) return null;
  const sum = (k) => runs.reduce((a, r) => a + (r[k] || 0), 0);
  const earned = sum('hotEarned'), banked = sum('banked');
  const lens = runs.map((r) => r.runSeconds || 0).sort((a, b) => a - b);
  const median = n % 2 ? lens[(n - 1) / 2] : (lens[n / 2 - 1] + lens[n / 2]) / 2;
  const firsts = (k) => runs.map((r) => r[k]).filter((v) => v != null);
  const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
  const minutes = sum('runSeconds') / 60;
  return {
    runs: n, bankedShare: earned > 0 ? banked / earned : null, medianRunSeconds: median,
    firstHot: avg(firsts('firstHot')), firstPolice: avg(firsts('firstPolice')), firstBank: avg(firsts('firstBank')),
    stealAttemptsPer3Min: minutes > 0 ? (sum('stealAttempts') / minutes) * 3 : null,
  };
}

function newStats(mode, meta = {}) {
  return {
    mode, difficulty: meta.difficulty || 'normal', version: 1, startedAt: new Date().toISOString(), car: meta.car || null,
    runSeconds: 0, distance: 0,
    firstHot: null, firstPolice: null, firstBank: null,
    hotEarned: 0, banked: 0, bankedPaid: 0, lostBust: 0, lostCrash: 0, lostQuit: 0, lostStolen: 0,
    banks: 0, busts: 0, crashesStarred: 0, highestStars: 0, starSeconds: [0, 0, 0, 0, 0, 0],
    safehouseClosed: 0, policeTouches: 0, spikesHit: 0, roadblocks: 0,
    // Bounty only (zero in Heat Run).
    stealAttempts: 0, steals: 0, stolenCash: 0, stealsSuffered: 0, wantedSeconds: 0, hunterLocks: 0, hunterLocksSurvived: 0,
    tuning: tuningSnapshot(),
  };
}

// ------------------------------------------------------------------ rules

export class Heat {
  constructor() { this.reset('heat'); }

  // mode: 'heat' | 'bounty'. meta: { car } for the stats.
  reset(mode, meta) {
    this.mode = mode;
    this.hot = 0;             // hot cash carried
    this.heat = 0;
    this.stars = 0;
    this.seen = false;
    this.unseen = 0;          // seconds unseen with a star or more
    this.bust = 0;            // 0..1
    this.clock = 0;           // seconds since the run started counting (on the highway)
    this.lastCrashAt = -99;
    this.events = [];         // drained by heatmode.js: { type, ... }
    this.stats = newStats(mode, meta);
  }

  get coolFraction() { return this.stars > 0 && !this.seen ? Math.min(1, this.unseen / HEAT.coolTime) : 0; }

  // Cash that is hot, not yet yours: speed trap, zone and board cash, tier and escape bonuses,
  // steals. A streak's cash is never hot now (owner, 2026-12-12: it is paid move by move, main.js);
  // it raises the heat move by move (carry) all the same.
  earn(amount, source = 'cash') {
    if (!(amount > 0)) return;
    this.hot += amount;
    this.stats.hotEarned += amount;
    if (this.stats.firstHot === null) this.stats.firstHot = round1(this.clock);
    this.events.push({ type: 'hot', amount, source });
    if (source !== 'streak' && source !== 'bonus') this.addHeat(amount);      // (a bonus adds no heat: an escape bonus must not bring the star back)
  }

  // A scoring move's cash, as it is made: the heat rises with what you are carrying, the
  // running streak included (a long unbroken streak would otherwise never draw the police).
  carry(amount) { this.addHeat(amount); }

  addHeat(n, why) {
    if (!(n > 0)) return;
    this.heat += n;
    if (why) this.events.push({ type: 'bump', amount: n, why });
    const s = starsFor(this.heat);
    if (s > this.stars) {
      this.stars = s;
      this.unseen = 0;
      this.events.push({ type: 'star', stars: s });
    }
    this.stats.highestStars = Math.max(this.stats.highestStars, this.stars);
  }

  // A crash (end-on hit or a hard wall). Returns the hot cash it cost.
  crash(intensity) {
    if (intensity < HEAT.crashMinHit) return 0;
    if (this.clock - this.lastCrashAt < HEAT.crashCooldown) return 0;
    this.lastCrashAt = this.clock;
    if (this.stars < 1 || this.hot <= 0) return 0;
    const lost = Math.round(this.hot * HEAT.crashLoss);
    this.hot -= lost;
    this.stats.lostCrash += lost;
    this.stats.crashesStarred++;
    this.events.push({ type: 'crashLoss', amount: lost });
    return lost;
  }

  // Once a frame. seen: a police car (or the helicopter) can see you. pinned: the
  // bust rule holds this frame.
  update(dt, seen, pinned) {
    this.clock += dt;
    this.stats.starSeconds[this.stars] += dt;
    this.seen = seen;
    if (this.stars > 0 && !seen) {
      this.unseen += dt;
      if (this.unseen >= HEAT.coolTime) {
        this.unseen = 0;
        this.stars--;
        this.heat = HEAT.stars[this.stars];
        this.events.push({ type: 'cool', stars: this.stars });
      }
    } else this.unseen = 0;
    if (pinned) this.bust += dt / HEAT.bustFill;
    else this.bust -= (dt * HEAT.bustDrain) / HEAT.bustFill;
    this.bust = Math.max(0, Math.min(1, this.bust));
    if (this.bust >= 1) this.busted();
  }

  busted() {
    const lost = this.hot;
    this.stats.lostBust += lost;
    this.stats.busts++;
    this.hot = 0; this.heat = 0; this.stars = 0; this.bust = 0; this.unseen = 0;
    this.events.push({ type: 'busted', amount: lost });
  }

  // Through an open safehouse: everything hot is banked. Returns the amount (before the cash boost).
  bank() {
    const amount = this.hot;
    if (amount <= 0) return 0;
    this.stats.banked += amount;
    this.stats.banks++;
    if (this.stats.firstBank === null) this.stats.firstBank = round1(this.clock);
    this.hot = 0; this.heat = 0; this.stars = 0; this.bust = 0; this.unseen = 0;
    this.events.push({ type: 'banked', amount });
    return amount;
  }

  // Bounty: you stole `amount` from a driver: it is hot, and the heat comes with it.
  steal(amount) {
    if (!(amount > 0)) return;
    this.stats.steals++; this.stats.stolenCash += amount;
    this.earn(amount, 'steal');
  }

  // Bounty: a hunter took `amount` of your hot cash. You keep half your heat (review: the heat
  // splits, so a victim cannot bank at once); the thief gains heat equal to the amount.
  robbed(amount) {
    if (!(amount > 0)) return;
    this.hot = Math.max(0, this.hot - amount);
    this.stats.stealsSuffered++; this.stats.lostStolen += amount;
    this.heat = this.heat * 0.5;
    const s = starsFor(this.heat);
    if (s < this.stars) { this.stars = s; this.unseen = 0; this.events.push({ type: 'starDown', stars: s }); }
  }

  policeSeen() { if (this.stats.firstPolice === null) this.stats.firstPolice = round1(this.clock); }

  // Leaving the run: whatever is still hot is lost.
  quit() {
    const lost = this.hot;
    this.stats.lostQuit += lost;
    this.hot = 0;
    return lost;
  }

  // The run's stats, rounded for the record.
  finish(distance) {
    const s = this.stats;
    s.runSeconds = round1(this.clock);
    s.distance = Math.round(distance || 0);
    s.starSeconds = s.starSeconds.map(round1);
    s.wantedSeconds = round1(s.wantedSeconds);
    for (const k of ['hotEarned', 'banked', 'bankedPaid', 'lostBust', 'lostCrash', 'lostQuit', 'lostStolen', 'stolenCash']) s[k] = Math.round(s[k]);
    return s;
  }
}

const round1 = (v) => Math.round(v * 10) / 10;
