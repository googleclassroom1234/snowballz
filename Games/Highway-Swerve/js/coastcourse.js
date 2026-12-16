// The coast road of the time trials: its course as data on coursekit.js's track space, with no
// three.js, so the tests and the physics can use it as they are. coast.js builds the venue round it.
//
// One road from the harbour of Porto Vela (s = 0) up out of the town onto the cliffs, along the
// cliff tops to the headland of Capo Vela and its lighthouse, through the rock gallery in the
// cliff face, down the off-camber bends to the bridge over the cove and along the beach to the
// end (s = length). The sea is on the driver's left (+lat) driven from the harbour; driven back
// from the beach (dir -1) the same road is mirrored into its own track space (coursekit.js).
// The harbour start is at the origin facing +Z.

import { Course, Track, routeLayout, turn, straight } from './coursekit.js';

export const COAST_LANES = 2;
export const COAST_LANE_W = 4.0;
export const COAST_WALL = 6.5;           // centreline to the barriers' face (kerbs and run-off inside it)

// The road, harbour to beach. The names mark the places the venue dresses (coast.js) and the
// routes start and finish at; their `s` is where the piece after them begins.
const PLAN = [
  ['harbour', [...straight(330), ...turn(-10, 600, 40), ...straight(110)]],
  // out of the town: a left and a tight right up the hillside, then up onto the cliff
  ['climb', [...straight(40), ...turn(62, 58, 22), ...straight(90), ...turn(-78, 46, 20), ...straight(150), ...turn(24, 260, 40), ...straight(120)]],
  ['cliffs', [...turn(-28, 300, 40), ...straight(130), ...turn(42, 190, 40), ...straight(90), ...turn(-50, 150, 35), ...straight(70), ...turn(26, 330, 40), ...straight(160), ...turn(-22, 380, 40), ...straight(110)]],
  // across the headland's neck, the lighthouse out on its tip on the left
  ['headland', [...turn(48, 125, 35), ...straight(110), ...turn(-92, 58, 24), ...straight(80), ...turn(36, 200, 35), ...straight(60)]],
  // the half-open gallery in the cliff face, its arches open to the sea
  ['gallery', [...straight(70), ...turn(-12, 450, 30), ...straight(80)]],
  ['descent', [...straight(40), ...turn(70, 72, 26), ...straight(70), ...turn(-96, 44, 20), ...straight(60), ...turn(78, 56, 22), ...straight(90), ...turn(-34, 170, 35), ...straight(30)]],
  // the stone bridge over the cove
  ['bridge', [...straight(210)]],
  ['cove', [...straight(30), ...turn(26, 230, 40), ...straight(140), ...turn(-30, 260, 40), ...straight(120)]],
  ['beach', straight(760)],
];

// Grade (rise per metre) at named points; linear between, so each change is a vertical curve.
const GRADE = [
  ['harbour', 0, 0], ['harbour', 380, 0.005],
  ['climb', 30, 0.075], ['climb', 250, 0.09], ['climb', 600, 0.085],
  ['cliffs', 60, 0.05], ['cliffs', 260, 0.065], ['cliffs', 420, -0.015], ['cliffs', 540, 0.055], ['cliffs', 760, 0.06], ['cliffs', 900, -0.02], ['cliffs', 1040, 0.045], ['cliffs', 1300, 0.04],
  ['headland', 40, 0.03], ['headland', 220, 0.005], ['headland', 340, -0.03],
  ['gallery', 0, -0.045], ['gallery', 180, -0.055],
  ['descent', 30, -0.07], ['descent', 300, -0.085], ['descent', 560, -0.075],
  ['bridge', 0, -0.015], ['bridge', 200, -0.015],
  ['cove', 40, -0.08], ['cove', 380, -0.085],
  ['beach', 0, -0.012], ['beach', 120, 0],
];
// Corners lean in by up to BANK_MAX, more the tighter they are; on these stretches they lean
// out instead (off-camber), by this share.
const BANK_MAX = 0.08, BANK_K = 24;
const OFF_CAMBER = [['descent', 60, 'descent', 240, 0.5], ['cliffs', 380, 'cliffs', 500, 0.35]];
const START_ELEV = 2.0;

export const COAST_SPEC = { plan: PLAN, grade: GRADE, bankMax: BANK_MAX, bankK: BANK_K, offCamber: OFF_CAMBER, startElev: START_ELEV };

export class CoastCourse extends Course {
  constructor() { super(COAST_SPEC); }
}
// One direction over the coast road (coursekit.js Track): dir +1 from the harbour, -1 from the beach.
export const CoastTrack = Track;

// The time-trial routes on the coast road, in the course's own s; checkpoints too, in driving order.
// Never rename an id: players' best times are kept under them (trialdata.js, 'hs.tt.v1').
export const COAST_ROUTES = [
  { id: 'coast-sprint', name: 'Lighthouse Sprint', short: 'Sprint', dir: 1, from: ['cliffs', 560], to: ['gallery', 120], cps: [['cliffs', 1060], ['headland', 160]] },
  { id: 'coast-full', name: 'Cliff Top Run', short: 'Cliff Top', dir: 1, from: ['harbour', 300], to: ['beach', 340], cps: [['climb', 400], ['cliffs', 560], ['headland', 0], ['gallery', 60], ['bridge', 100]] },
  { id: 'coast-reverse', name: 'Harbour Return', short: 'Return', dir: -1, from: ['beach', 340], to: ['harbour', 300], cps: [['bridge', 100], ['gallery', 60], ['headland', 0], ['cliffs', 560], ['climb', 400]] },
];

export { routeLayout };
