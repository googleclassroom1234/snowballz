// The streak: every scoring move adds cash and keeps a timer alive; enough
// moves climb the multiplier ladder. When the timer runs out, or the player
// hits something, the streak ends and its cash is banked.
import { TIERS, EVENTS, FAST_SPEED, WARP_SPEED } from './data.js';

const WINDOW = 5.0;        // seconds a streak survives without a new move

export class Scoring {
  // hooks: onEvent({id,label,cash,count}), onTier({mult,tierName,tierColor,level}),
  //        onOver({earned,best,crashed}), all optional.
  constructor(hooks = {}) {
    this.hooks = hooks;
    // A mode's cash multiplier stacked on the streak's (the Heat Run difficulty: x1, x2, x3).
    // 1 everywhere else, which is the game as it always was.
    this.boost = 1;
    this.reset();
  }

  reset() {
    this.active = false;
    this.moves = 0;
    this.tier = 0;
    this.pending = 0;
    this.paid = 0;           // what the running streak has paid the player so far (main.js onEvent: with the cash boost)
    this.timer = 0;
    this.best = 1;
    this.lastId = null; this.lastCount = 0; this.lastAt = 0;
    this.clock = 0;
    // Per-run trackers for the moves that are measured over time.
    this.fastT = 0; this.warpT = 0; this.driftT = 0; this.wallT = 0;
    this.lane = null; this.lastSwitchAt = -99; this.lastSwitchDir = 0; this.weave = 0;
    this.spinDone = false;
    this.runBestMult = 1; this.runEarned = 0; this.runBestStreak = 0;
  }

  get mult() { return TIERS[this.tier].mult; }

  // What the HUD shows, or null with no streak running.
  view() {
    if (!this.active) return null;
    const t = TIERS[this.tier], next = TIERS[this.tier + 1];
    return {
      mult: t.mult, tierName: t.name, tierColor: t.color,
      timer: Math.max(0, this.timer / WINDOW), pending: this.pending, boost: this.boost,
      progress: next ? (this.moves - t.need) / (next.need - t.need) : 1,
    };
  }

  add(id, times = 1) {
    const ev = EVENTS[id];
    if (!ev) return;
    if (!this.active) { this.active = true; this.moves = 0; this.tier = 0; this.pending = 0; this.paid = 0; this.best = 1; }
    this.moves += times;
    while (this.tier < TIERS.length - 1 && this.moves >= TIERS[this.tier + 1].need) {
      this.tier++;
      const t = TIERS[this.tier];
      this.best = Math.max(this.best, t.mult);
      this.runBestMult = Math.max(this.runBestMult, t.mult);
      if (this.hooks.onTier) this.hooks.onTier({ mult: t.mult, tierName: t.name, tierColor: t.color, level: this.tier });
    }
    const cash = ev.cash * this.mult * this.boost * times;
    this.pending += cash;
    this.timer = WINDOW;
    // The same move repeated quickly stacks on one HUD line.
    if (this.lastId === id && this.clock - this.lastAt < 1.6) this.lastCount += times;
    else this.lastCount = times;
    this.lastId = id; this.lastAt = this.clock;
    if (this.hooks.onEvent) this.hooks.onEvent({ id, label: ev.label, cash, count: this.lastCount });
  }

  end(crashed) {
    if (!this.active) return 0;
    const earned = this.pending, best = this.best;
    this.active = false;
    this.pending = 0; this.moves = 0; this.tier = 0; this.timer = 0;
    this.weave = 0;
    this.runEarned += earned;
    this.runBestStreak = Math.max(this.runBestStreak, earned);
    if (this.hooks.onOver) this.hooks.onOver({ earned, best, crashed: !!crashed });
    return earned;
  }

  crash() { return this.end(true); }

  // Called every frame with the car and whether traffic is close by.
  update(dt, car, road, trafficNear) {
    this.clock += dt;
    if (this.active) {
      this.timer -= dt;
      if (this.timer <= 0) this.end(false);
    }
    const v = car.speed;

    // Speed held, but only among traffic: an empty road is not a risk.
    if (!trafficNear) { this.warpT = 0; this.fastT = 0; }
    else if (v > WARP_SPEED) { this.warpT += dt; if (this.warpT >= 2) { this.warpT = 0; this.add('warp'); } }
    else {
      this.warpT = 0;
      if (v > FAST_SPEED) { this.fastT += dt; if (this.fastT >= 2.5) { this.fastT = 0; this.add('fast'); } }
      else this.fastT = 0;
    }

    // Drifting: one tick per second of holding a slide.
    if (Math.abs(car.slipAngle) > 0.21 && v > 14 && car.wallSide === 0) {
      this.driftT += dt;
      if (this.driftT >= 1) { this.driftT -= 1; this.add('drift'); }
    } else this.driftT = Math.max(0, this.driftT - dt * 2);

    // A full rotation without hitting anything.
    if (Math.abs(car.spun) > Math.PI * 1.9) { if (!this.spinDone) { this.spinDone = true; this.add('spin'); } }
    else if (Math.abs(car.spun) < 0.5) this.spinDone = false;

    // Riding the barrier at speed.
    if (car.wallSide !== 0 && car.scrape > 0.4 && v > 24) {
      this.wallT += dt;
      if (this.wallT >= 1) { this.wallT -= 1; this.add('wallRide'); }
    } else this.wallT = 0;

    // Lane changes near traffic. Two quick ones in opposite directions is a weave.
    const laneF = car.lat / road.laneWidth + (road.laneCount - 1) / 2;
    const lane = Math.round(laneF);
    if (this.lane === null) this.lane = lane;
    else if (lane !== this.lane && Math.abs(laneF - lane) < 0.3) {
      const dir = Math.sign(lane - this.lane);
      this.lane = lane;
      if (v > 25 && trafficNear && Math.abs(car.slipAngle) < 0.2) {
        const quick = this.clock - this.lastSwitchAt < 2.4;
        this.weave = quick && dir !== this.lastSwitchDir ? this.weave + 1 : 0;
        this.add(this.weave >= 1 ? 'weaving' : 'cleanSwitch');
        this.lastSwitchAt = this.clock; this.lastSwitchDir = dir;
      }
    }
  }
}
