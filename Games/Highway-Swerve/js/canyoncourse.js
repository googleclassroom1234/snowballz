// The desert canyon of the time trials: its course as data on coursekit.js's track space, with
// no three.js, so the tests and the physics can use it as they are. canyon.js builds the venue
// round it.
//
// One road from the trading post on the desert floor (s = 0), out across the open desert's fast
// sweepers and dips, down a ramp into the dry riverbed (the wash) and along its bends, under the
// natural rock arch, through the slot canyon's twists, across the basin to the foot of the mesa,
// up its face by switchbacks, along the rim and out to the viewpoint at the end (s = length).
// Driven back from the viewpoint (dir -1) the same road is mirrored into its own track space
// (coursekit.js): down the switchbacks first. The trading post is at the origin facing +Z.

import { Course, Track, routeLayout, turn, straight } from './coursekit.js';

export const CANYON_LANES = 2;
export const CANYON_LANE_W = 4.0;
export const CANYON_WALL = 6.5;          // centreline to the barriers' face (kerbs and run-off inside it)

// A bend that tightens: in at radius r0 (held for len0), then tightening over `mid` to r1 (held
// for len1); ramps `rin` in and `rout` out. side +1 left.
function tighten(side, [r0, len0], [r1, len1], rin, mid, rout) {
  const k0 = side / r0, k1 = side / r1;
  return [[rin, 0, k0], [len0, k0, k0], [mid, k0, k1], [len1, k1, k1], [rout, k1, 0]];
}

// The road, trading post to viewpoint. The names mark the places the venue dresses (canyon.js)
// and the routes start and finish at; their `s` is where the piece after them begins.
const PLAN = [
  ['post', straight(220)],
  // the open desert: a right-hander, a fast kink over a crest, a left that tightens round the
  // butte, a right and a left, the long run for top speed over the second crest, a kink, and a
  // right-hander down to the riverbed
  ['flats', [...turn(-75, 95, 30), ...straight(100), ...turn(14, 400, 40), ...straight(130),
    ...tighten(1, [170, 70], [65, 45], 35, 50, 28), ...straight(120),
    ...turn(-95, 70, 28), ...straight(90), ...turn(48, 120, 35), ...straight(400),
    ...turn(-16, 350, 40), ...straight(140), ...turn(34, 230, 40), ...straight(90), ...turn(-60, 110, 32)]],
  // down a ramp into the dry riverbed, then along its meanders
  ['wash', [...straight(40), ...turn(55, 110, 30), ...straight(60), ...turn(-82, 84, 28), ...straight(50), ...turn(66, 95, 28), ...straight(70), ...turn(-42, 140, 30), ...straight(60)]],
  // the natural arch spans the road at arch + 50
  ['arch', straight(100)],
  // the slot canyon: walls close on both sides, the road twisting between them
  ['slot', [...turn(-36, 70, 22), ...straight(30), ...turn(52, 55, 20), ...straight(25), ...turn(-62, 50, 20), ...straight(30), ...turn(46, 60, 20), ...straight(35), ...turn(-40, 72, 22), ...straight(30), ...turn(34, 80, 24), ...straight(40)]],
  // out of the slot across the basin to the mesa's foot
  ['basin', [...straight(90), ...turn(-64, 120, 32), ...straight(120)]],
  // up the mesa's face: across it and back four times, each hairpin a level up
  ['mesa', [...turn(80, 50, 20), ...straight(140), ...turn(-180, 21, 14), ...straight(150), ...turn(180, 21, 14), ...straight(150), ...turn(-180, 21, 14), ...straight(130), ...turn(90, 48, 20)]],
  // along the rim, the desert below on one side
  ['rim', [...straight(70), ...turn(-26, 300, 40), ...straight(120), ...turn(42, 190, 40), ...straight(90), ...turn(-32, 240, 40), ...straight(80)]],
  // the viewpoint: out along the mesa's point to the overlook
  ['viewpoint', [...straight(120), ...turn(18, 380, 35), ...straight(220)]],
];

// Grade (rise per metre) at named points; linear between, so each change is a vertical curve.
const GRADE = [
  ['post', 0, 0], ['post', 200, 0],
  // low crests and hollows; the two kinks (flats + 255 and + 1640) are taken over crests
  ['flats', 110, -0.015], ['flats', 230, 0.03], ['flats', 285, 0.03], ['flats', 365, -0.03], ['flats', 430, -0.02],
  ['flats', 560, 0], ['flats', 720, 0.015], ['flats', 880, -0.01], ['flats', 1060, 0.01], ['flats', 1200, 0],
  ['flats', 1300, -0.02], ['flats', 1460, 0.025], ['flats', 1660, 0.025], ['flats', 1750, -0.03], ['flats', 1860, -0.01],
  ['flats', 2000, 0.01], ['flats', 2150, 0], ['flats', 2270, 0],
  // the ramp down into the riverbed, then its gentle fall
  ['wash', 50, -0.06], ['wash', 140, -0.06], ['wash', 200, -0.01], ['wash', 600, -0.01],
  ['arch', 0, -0.004], ['arch', 100, 0.01],
  ['slot', 60, 0.028], ['slot', 500, 0.03],
  ['basin', 40, 0.02], ['basin', 260, 0.035],
  ['mesa', 30, 0.08], ['mesa', 950, 0.085], ['mesa', 1080, 0.04],
  ['rim', 40, 0.01], ['rim', 200, -0.015], ['rim', 380, 0.015], ['rim', 520, 0],
  ['viewpoint', 60, 0.008], ['viewpoint', 360, 0],
];
// Corners lean in by up to BANK_MAX, more the tighter they are; on these stretches they lean
// out instead (off-camber), by this share.
const BANK_MAX = 0.08, BANK_K = 24;
const OFF_CAMBER = [['wash', 120, 'wash', 260, 0.4], ['rim', 260, 'rim', 380, 0.3]];
const START_ELEV = 0;

export const CANYON_SPEC = { plan: PLAN, grade: GRADE, bankMax: BANK_MAX, bankK: BANK_K, offCamber: OFF_CAMBER, startElev: START_ELEV };

export class CanyonCourse extends Course {
  constructor() { super(CANYON_SPEC); }
}
// One direction over the canyon road (coursekit.js Track): dir +1 from the trading post, -1 from the viewpoint.
export const CanyonTrack = Track;

// The time-trial routes on the canyon road, in the course's own s; checkpoints too, in driving
// order. Never rename an id: players' best times are kept under them (trialdata.js, 'hs.tt.v1').
export const CANYON_ROUTES = [
  { id: 'canyon-sprint', name: 'Slot Sprint', short: 'Sprint', dir: 1, from: ['arch', 20], to: ['rim', 80], cps: [['slot', 320], ['mesa', 420]] },
  { id: 'canyon-full', name: 'Mesa Run', short: 'Mesa Run', dir: 1, from: ['post', 180], to: ['viewpoint', 300], cps: [['flats', 1300], ['wash', 0], ['slot', 0], ['mesa', 0], ['rim', 0]] },
  { id: 'canyon-reverse', name: 'Desert Descent', short: 'Descent', dir: -1, from: ['viewpoint', 300], to: ['post', 180], cps: [['rim', 0], ['mesa', 0], ['slot', 0], ['wash', 0], ['flats', 1300]] },
];

export { routeLayout };
