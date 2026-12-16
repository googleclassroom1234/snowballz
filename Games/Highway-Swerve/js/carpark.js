// The car park's rules (docs/shared-highway-plan.md, "The car park"; docs/lobbies-plan.md: races
// start from the menu, not from the car park): the way back into the garage, and a car left to roll
// coming to rest. Pure: no three.js and no DOM. The layout is route.js carParkLayout's; what it looks
// like is lotview.js; main.js holds the one CarPark (game.carPark) and runs it each frame that the
// car is in the lot.
//
//   carPark.onHome()                 driven back into the garage, nose first
//   game.entry.layout.park.bay(i)    { z, lat }: where player i (0, 1, ...) is put down in the lot.

export const PARKED = {
  home: 8,           // m/s at most, to be taken back into the garage
  out: 4,            // metres out of the garage's door that the car has been, before it can go back in
  in: 1.5,           // and in past the door that counts as in
  coast: 3.5, rest: 1.5,      // a car left to roll slower than that comes to rest (per second)
};

// How far into the garage, past its door; -Infinity to either side of it.
export function garageDepth(layout, z, lat) {
  const G = layout.gar;
  return lat > G.lat0 && lat < G.lat1 ? G.z1 - z : -Infinity;
}
// Is it on the ramp, or the lane that that comes to?
export function onRamp(layout, z, lat) { return z > layout.lotEnd - 6 && lat > layout.park.mouth - 1; }

export class CarPark {
  constructor() {
    this.layout = null;        // null: the car is not in it
    this.onHome = null;
    this._clear();
  }
  _clear() { this.out = false; this.home = false; }

  // The car is in the lot. out: already out of the garage (put down in a bay).
  enter(layout, { out = false } = {}) { this.leave(); this.layout = layout; this.out = out; }
  // It is on the highway, or the run is over.
  leave() { this.layout = null; this._clear(); }

  // A frame in the lot. v: the Vehicle (z, lat, speed); rel: its heading from the road's.
  update(dt, v, rel) {
    const L = this.layout;
    if (!L) return;
    // back into the garage, nose first
    const past = garageDepth(L, v.z, v.lat);
    if (past < -PARKED.out) this.out = true;
    if (this.out && !this.home && past > PARKED.in && v.speed < PARKED.home && Math.cos(rel) < -0.5) {
      this.home = true;
      if (this.onHome) this.onHome();
    }
  }

  // A car left to roll in the lot comes to rest by itself (per physics step).
  static settle(v, dt) {
    if (v.throttle > 0.05 || v.speed > PARKED.coast) return;
    const k = Math.exp(-dt * PARKED.rest);
    v.vx *= k; v.vz *= k;
  }
}
