// Where the safehouses (and the start's car park) stand on the loop everybody shares: the same places
// for every player, from the road's seed alone (2026-12-11). Pure: no three.js and no DOM.
//
// The highway's World is reseeded as a loop (world.js reseed opts.loop, route.js loopPlan), then
//   const sites = new LoopSites(world, seed, entrySpec);      // before any of its chunks is built
//   sites.update(z);                                          // each frame, and before a jump to z
//   sites.ahead(z, n, within)                                 // the next exits: [{ kind, zNose, spec }]
// The world leaves room for them all (World.addRoom, taken in well before the road there is built),
// and the ramps and garages themselves are built when they are near (heatmode.js planExits).
//
// z runs on past the end of a lap, so an exit stands again every world.loop metres.
import { exitLayout, exitWorldSpec, exitSpan, hash32 } from './route.js';

export const SITES = {
  first: 1300,               // metres after the start to the first safehouse
  gap: [1200, 1600],         // and between them
  last: 900,                 // none this close before the car park at the end of the lap
  behind: 2600, ahead: 5200, // metres round the car that the rooms are kept for (the world builds under 2 km ahead)
};

// The same thing dz metres on: a room the world leaves (route.js entryWorldSpec, exitWorldSpec).
export function shiftSpec(s, dz) {
  const pair = (r) => (r ? [r[0] + dz, r[1] + dz, ...r.slice(2)] : r);
  const second = (c) => { const o = c.slice(); o[1] += dz; return o; };
  return {
    ...s, z0: s.z0 + dz, z1: s.z1 + dz, ...(s.wide ? { wide: pair(s.wide) } : {}), gap: pair(s.gap), wall: pair(s.wall), lamps: pair(s.lamps), ground: pair(s.ground), keep: pair(s.keep),
    foot: s.foot.map(pair), ...(s.boxes ? { boxes: s.boxes.map(pair) } : {}),
    ...(s.trees ? { trees: s.trees.map(second) } : {}), ...(s.heads ? { heads: s.heads.map(second) } : {}),
    cars: s.cars.map(second),
  };
}

export class LoopSites {
  constructor(world, seed, entrySpec = null) {
    this.world = world; this.length = world.loop; this.entrySpec = entrySpec;
    this.exits = [];                     // lap 0's, in order: { kind, zNose }
    this.rooms = new Map();              // what the world has room for now: key -> spec
    const gap = (i) => SITES.gap[0] + (hash32(seed, 5000 + i) / 4294967296) * (SITES.gap[1] - SITES.gap[0]);
    const end = this.length - SITES.last, tried = [];
    for (let z = SITES.first, i = 0; z < end;) {
      const site = this._site(z, Math.min(z + 1800, end));
      if (!site) { z += 1800; continue; }
      this.exits.push(site);
      const spec = this._spec(site, 0);
      world.addRoom(spec); tried.push(spec);          // (so that the next keeps clear of it)
      z = site.zNose + gap(i++);
    }
    for (const s of tried) world.removeRoom(s);
    this.update(0);
  }

  // The first place from zFrom to zTo that an exit can stand: { kind, zNose } or null.
  _site(zFrom, zTo) {
    for (let z = zFrom; z <= zTo; z += 30) {
      const zNose = Math.round(z / 6) * 6, [a, b] = exitSpan(zNose), kind = this.world.roomSiteOk(a, b);
      if (kind) return { kind, zNose };
    }
    return null;
  }

  // (parked cars in its lot are drawn from its place in the lap, so they are the same every lap)
  _spec(site, dz) { const s = exitWorldSpec(exitLayout(site.kind, site.zNose)); return dz ? shiftSpec(s, dz) : s; }

  // Keep the world's rooms to those round z.
  update(z) {
    const P = this.length, lap0 = Math.floor((z - SITES.behind) / P) - 1, lap1 = Math.floor((z + SITES.ahead) / P) + 1;
    const want = new Set();
    const near = (at) => at > z - SITES.behind && at < z + SITES.ahead;
    const take = (key, make) => { want.add(key); if (!this.rooms.has(key)) { const s = make(); this.rooms.set(key, s); this.world.addRoom(s); } };
    for (let lap = lap0; lap <= lap1; lap++) {
      const dz = lap * P;
      if (this.entrySpec && lap !== 0 && near(dz)) take('lot:' + lap, () => shiftSpec({ ...this.entrySpec, gap: null }, dz));      // (lap 0's is the world's own entry; on a later lap the highway's barrier is whole)
      this.exits.forEach((s, i) => { if (near(s.zNose + dz)) take(`exit:${lap}:${i}`, () => this._spec(s, dz)); });
    }
    for (const [key, s] of this.rooms) if (!want.has(key)) { this.world.removeRoom(s); this.rooms.delete(key); }
  }

  // The next n safehouses whose noses are past z and within so many metres: [{ kind, zNose, spec }].
  ahead(z, n, within = Infinity) {
    const out = [], P = this.length, N = this.exits.length;
    if (!N) return out;
    for (let lap = Math.floor(z / P) - 1; out.length < n && lap <= Math.floor(z / P) + 1; lap++) {
      this.exits.forEach((s, i) => {
        const zNose = s.zNose + lap * P;
        if (out.length < n && zNose > z && zNose - z < within) out.push({ kind: s.kind, zNose, spec: this.rooms.get(`exit:${lap}:${i}`) || null });
      });
    }
    return out;
  }
}
