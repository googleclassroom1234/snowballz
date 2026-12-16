// The street circuit of the time trials: a closed loop through the city of Port Lumen at night,
// as data on coursekit.js's track space (a closed course: s wraps, routes run laps), with no
// three.js, so the tests and the physics can use it as they are. street.js builds the venue
// round it.
//
// A figure of eight, 3.5 km (owner, 2026-12-06: about 3.5 km, distinct sections, a short
// start-finish straight, gentle city slopes and one overpass). Lap order, s = 0 at the foot of
// the start-finish straight (facing +Z):
//   grid       the start-finish straight; it runs under the Flyover (the crossing, CROSS)
//   turn1      a 90 left (r 32) up onto the Esplanade
//   esplanade  the fast section: four sweepers along the heights over the bay, 2 m up and down
//   point      a long 180 left (r 45) round the Point, down 5 m to the water
//   harbour    the harbour front: two kinks along the quay wall, the water on the right
//   chicane    left, right, left (r 30, 28, 30) round the fountain square
//   quay       two pairs of sweepers along the docks, climbing 10.5 m onto the Flyover
//   flyover    (a few metres of it) then
//   bridge     the bridge over the start-finish straight, 120 m, level, its middle at CROSS
//   ramp       down again, into
//   turn4      a sweeping 90 right (r 70) as it lands in the Old Town
//   oldtown    the tight section: a left and a right at r 18 a block apart
//   turn5      a 90 right (r 22)
//   bottom     a quick left-right, then an S (r 90)
//   turn6      a 90 right (r 26)
//   square     a right-left round the Market Square, onto the start-finish straight
// Left and right turns cancel (it crosses itself once). The lengths of `flyover`, `bottom`'s
// last straight and `square`'s first were solved so the loop closes (position to well under a
// millimetre) and the bridge's middle sits on the start-finish straight's line (x = 0); the rises
// and falls cancel, so the height closes too. The town sits at 3 m, the harbour at 0, the
// bridge's deck at 10.5 m over the straight at 3 m.

import { Course, Track, routeLayout, turn, straight } from './coursekit.js';

export const STREET_LANES = 2;
export const STREET_LANE_W = 4.0;
export const STREET_WALL = 6.5;          // centreline to the barriers' face (kerbs inside it)
export const STREET_DECK = 10.5;         // the bridge's road over the town's 3 m

const F1 = 5.180891235911943, W = 9.105896300060834, B = 61.079758421833844;
const PLAN = [
  ['grid', straight(250)],
  ['turn1', turn(90, 32, 12)],
  ['esplanade', [...straight(90), ...turn(-30, 220, 30), ...straight(70), ...turn(30, 180, 30), ...straight(60), ...turn(30, 200, 30), ...straight(90), ...turn(-30, 260, 30), ...straight(70)]],
  ['point', turn(180, 45, 30)],
  ['harbour', [...straight(70), ...turn(-12, 260, 26), ...straight(40), ...turn(12, 260, 26), ...straight(40)]],
  ['chicane', [...turn(42, 30, 10), ...straight(8), ...turn(-84, 28, 10), ...straight(8), ...turn(42, 30, 10)]],
  ['quay', [...straight(50), ...turn(-20, 200, 30), ...turn(20, 200, 30), ...straight(30), ...turn(14, 240, 30), ...turn(-14, 240, 30)]],
  ['flyover', straight(F1)],
  ['bridge', straight(120)],
  ['ramp', straight(60)],
  ['turn4', turn(-90, 70, 25)],
  ['oldtown', [...straight(90), ...turn(90, 18, 8), ...straight(45), ...turn(-90, 18, 8), ...straight(105)]],
  ['turn5', turn(-90, 22, 10)],
  ['bottom', [...straight(50), ...turn(30, 24, 8), ...straight(6), ...turn(-30, 24, 8), ...straight(40), ...turn(-25, 90, 20), ...straight(10), ...turn(25, 90, 20), ...straight(W)]],
  ['turn6', turn(-90, 26, 10)],
  ['square', [...straight(B), ...turn(-40, 40, 12), ...straight(10), ...turn(40, 40, 12), ...straight(20)]],
];

// Grade (rise per metre), linear between: 2 m up along the Esplanade, 5 m down round the Point
// to the harbour, 10.5 m up the docks onto the bridge, 7.5 m down off it into the Old Town.
const GRADE = [
  ['esplanade', 100, 0], ['esplanade', 130, 0.02], ['esplanade', 200, 0.02], ['esplanade', 230, 0],
  ['point', -60, 0], ['point', -30, -0.035], ['point', 82.85714285714286, -0.035], ['point', 112.85714285714286, 0],
  ['bridge', -263.3333333333333, 0], ['bridge', -233.3333333333333, 0.045], ['bridge', -30, 0.045], ['bridge', 0, 0],
  ['ramp', 0, 0], ['ramp', 30, -0.045], ['ramp', 166.66666666666666, -0.045], ['ramp', 196.66666666666666, 0],
];
// Streets are near flat across: corners lean in a little.
const BANK_MAX = 0.03, BANK_K = 22;
const START_ELEV = 3;

export const STREET_SPEC = { plan: PLAN, grade: GRADE, bankMax: BANK_MAX, bankK: BANK_K, startElev: START_ELEV, loop: true };

export class StreetCourse extends Course {
  constructor() {
    super(STREET_SPEC);
    // where the bridge crosses the start-finish straight: s on each, and the point in the world
    this.cross = { upper: this.places.bridge + 60, lower: 0, x: 0, z: 0 };
    const o = {};
    this.centre(this.cross.upper, o);
    this.cross.lower = o.z;                     // the straight runs up x = 0 from s = 0, so its s is z
    this.cross.x = o.x; this.cross.z = o.z;
  }
}
// One direction round the circuit (coursekit.js Track; the course wraps): dir +1 the lap as
// written, -1 the other way round.
export const StreetTrack = Track;

// The time-trial routes: laps from the line on the start-finish straight, three sector points a
// lap (the Esplanade, the docks, the Old Town), in the course's own s. Never rename an id:
// players' best times are kept under them (trialdata.js, 'hs.tt.v1').
const SECTORS = [['esplanade', 520], ['quay', 120], ['oldtown', 160]];
export const STREET_ROUTES = [
  { id: 'street-sprint', name: 'Neon Sprint', short: 'Sprint', dir: 1, laps: 1, from: ['grid', 40], cps: SECTORS },
  { id: 'street-gp', name: 'Harbour Grand Prix', short: 'Grand Prix', dir: 1, laps: 2, from: ['grid', 40], cps: SECTORS },
  { id: 'street-reverse', name: 'Midnight Reverse', short: 'Reverse', dir: -1, laps: 2, from: ['grid', 40], cps: SECTORS },
];

export { routeLayout };
