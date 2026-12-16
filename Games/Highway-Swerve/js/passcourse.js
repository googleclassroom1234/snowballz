// The mountain pass of the time trials: its course as data on coursekit.js's track space, with
// no three.js, so the tests and the physics can use it as they are. pass.js builds the venue round it.
//
// The course is one road from the village in the valley (s = 0), up the river and the forest
// sweepers, up the switchbacks, through the tunnel and along the ridge, and down the far side to
// the lake (s = length). Driven downhill from the lake (dir -1) the same road is mirrored into its
// own track space (coursekit.js). The village start is at the origin facing +Z.

import { Course, Track, routeLayout, turn, straight } from './coursekit.js';

export const PASS_LANES = 2;
export const PASS_LANE_W = 4.0;
export const PASS_WALL = 6.5;            // centreline to the barriers' face (kerbs and run-off inside it)
// The road, valley to lake. The names mark the places the venue dresses (pass.js) and the
// routes start and finish at; their `s` is where the piece after them begins.
const PLAN = [
  ['village', straight(420)],
  ['river', [...turn(-18, 420, 40), ...straight(100), ...turn(24, 380, 40), ...straight(110)]],
  ['sweepers', [...turn(55, 150, 35), ...straight(50), ...turn(-70, 125, 35), ...straight(40), ...turn(35, 180, 35), ...straight(50)]],
  // across the slope and back three times, each hairpin a level up
  ['switchbacks', [...turn(-90, 45, 20), ...straight(150), ...turn(180, 19, 14), ...straight(150), ...turn(-180, 19, 14), ...straight(150), ...turn(180, 19, 14), ...straight(140), ...turn(-90, 45, 20)]],
  ['tunnelApproach', [...straight(60), ...turn(30, 120, 25)]],
  ['tunnel', [...straight(60), ...turn(-16, 300, 25), ...straight(70)]],
  ['ridge', [...straight(40), ...turn(-28, 360, 40), ...straight(120), ...turn(32, 330, 40), ...straight(60)]],
  ['viewpoint', [...straight(80), ...turn(-20, 300, 35), ...straight(60)]],
  ['descent', [...turn(100, 80, 30), ...straight(60), ...turn(-115, 68, 28), ...straight(50), ...turn(70, 48, 22), ...turn(60, 56, 22), ...straight(70), ...turn(-50, 95, 30)]],
  ['lake', straight(460)],
];

// Grade (rise per metre) at named points; linear between, so each change is a vertical curve.
// Keyed by place names (start of that place) plus offsets.
const GRADE = [
  ['village', 0, 0], ['village', 370, 0],
  ['river', 60, 0.04], ['river', 420, 0.045],
  ['sweepers', 0, 0.06], ['sweepers', 380, 0.065],
  ['switchbacks', 60, 0.09], ['switchbacks', 760, 0.09],
  ['tunnelApproach', 40, 0.06], ['tunnel', 40, 0.035],
  ['ridge', 0, 0.02], ['ridge', 120, -0.03], ['ridge', 250, 0.03], ['ridge', 360, -0.02],
  ['viewpoint', 0, 0], ['viewpoint', 120, 0.01],
  ['descent', 0, -0.07], ['descent', 180, -0.085], ['descent', 520, -0.075],
  ['lake', 0, -0.02], ['lake', 100, 0],
];
// Corners lean in by up to BANK_MAX, more the tighter they are; on these stretches they lean
// out instead (off-camber), by this share.
const BANK_MAX = 0.085, BANK_K = 22;
const OFF_CAMBER = [['descent', 280, 'descent', 520, 0.6]];
const START_ELEV = 420;

export const PASS_SPEC = { plan: PLAN, grade: GRADE, bankMax: BANK_MAX, bankK: BANK_K, offCamber: OFF_CAMBER, startElev: START_ELEV };

export class PassCourse extends Course {
  constructor() { super(PASS_SPEC); }
}
// One direction over the pass (coursekit.js Track): dir +1 uphill from the village, -1 from the lake.
export const PassTrack = Track;

// The time-trial routes on the pass. s0 and s1 are in the course's own s; checkpoints too, in
// driving order. Times (seconds) per car tier: [bronze, silver, gold, dev] (set by the medal
// runs in tools/browser/trialbot.mjs; see the README's "Time trials").
export const PASS_ROUTES = [
  { id: 'pass-sprint', name: 'Switchback Sprint', short: 'Sprint', dir: 1, from: ['river', 300], to: ['tunnelApproach', 30], cps: [['sweepers', 120], ['switchbacks', 230]] },
  { id: 'pass-full', name: 'Summit Run', short: 'Summit Run', dir: 1, from: ['village', 300], to: ['lake', 140], cps: [['sweepers', 0], ['switchbacks', 400], ['tunnel', 0], ['viewpoint', 0], ['descent', 300]] },
  { id: 'pass-reverse', name: 'Lakeside Descent', short: 'Descent', dir: -1, from: ['lake', 140], to: ['village', 300], cps: [['descent', 300], ['viewpoint', 0], ['tunnel', 0], ['switchbacks', 400], ['sweepers', 0]] },
];

export { routeLayout };
