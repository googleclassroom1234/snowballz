// The time trials' tracks: one entry per venue. A venue is a course (render-free, coursekit.js)
// and a world module that builds its scene round it, loaded when first driven (main.useVenue).
// Every world has PassWorld's API (pass.js; docs/time-trial-plan.md).
//
// Route ids are kept in the players' stores ('hs.tt.v1', trialdata.js): never rename one.
// A track entry:
//   id          venue id (main.venues), also the routes' prefix
//   name, short the Play screen's names (short on the card's toggle)
//   blurb       one line for the route screen
//   course      the course class (no three.js)
//   routes      [{ id, name, short, dir, from, to, cps }] (coursekit.js routeLayout)
//   world()     resolves to the world class
//   weather     true: the game's rain reaches it (the oval stays dry)
//   hour        a fixed time of day (hours) on this venue whatever the setting (the street circuit: night)
//   span        the corner map's half width in metres (minimap.js)
//   lanes, laneW, wall   lane count, lane width and centreline-to-barrier distance (m), the same
//               as the world's laneCount, laneWidth and wallOffset (the bot's simulation uses them)
import { PassCourse, PASS_ROUTES, PASS_LANES, PASS_LANE_W, PASS_WALL } from './passcourse.js';
import { CoastCourse, COAST_ROUTES, COAST_LANES, COAST_LANE_W, COAST_WALL } from './coastcourse.js';
import { StreetCourse, STREET_ROUTES, STREET_LANES, STREET_LANE_W, STREET_WALL } from './streetcourse.js';
import { CanyonCourse, CANYON_ROUTES, CANYON_LANES, CANYON_LANE_W, CANYON_WALL } from './canyoncourse.js';

export const TRIAL_TRACKS = [
  {
    id: 'pass', name: 'Mountain Pass', short: 'Pass', blurb: 'Hairpins, a tunnel and a long descent',
    course: PassCourse, routes: PASS_ROUTES,
    world: () => import('./pass.js').then((m) => m.PassWorld), weather: true, span: 170,
    lanes: PASS_LANES, laneW: PASS_LANE_W, wall: PASS_WALL,
  },
  {
    id: 'coast', name: 'Coast Road', short: 'Coast', blurb: 'Cliff-top sweepers, a lighthouse and a beach finish',
    course: CoastCourse, routes: COAST_ROUTES,
    world: () => import('./coast.js').then((m) => m.CoastWorld), weather: true, span: 200,
    lanes: COAST_LANES, laneW: COAST_LANE_W, wall: COAST_WALL,
  },
  {
    // a closed circuit: its routes run laps (coursekit.js routeLayout)
    id: 'street', name: 'City Circuit', short: 'City', blurb: 'Night laps of Port Lumen: old-town corners, a harbour chicane and a flyover',
    course: StreetCourse, routes: STREET_ROUTES,
    world: () => import('./street.js').then((m) => m.StreetWorld), weather: true, hour: 23, span: 150,
    lanes: STREET_LANES, laneW: STREET_LANE_W, wall: STREET_WALL,
  },
  {
    // point to point, the time of day as the player sets it
    id: 'canyon', name: 'Desert Canyon', short: 'Canyon', blurb: 'Desert sweepers, a slot canyon under a rock arch, switchbacks up a mesa',
    course: CanyonCourse, routes: CANYON_ROUTES,
    world: () => import('./canyon.js').then((m) => m.CanyonWorld), weather: true, span: 200,
    lanes: CANYON_LANES, laneW: CANYON_LANE_W, wall: CANYON_WALL,
  },
];

// Every route with its track id, in card order.
export const TRIAL_ROUTES = TRIAL_TRACKS.flatMap((t) => t.routes.map((r) => ({ ...r, track: t.id })));
export const DEFAULT_ROUTE = 'pass-full';

export const trialTrack = (id) => TRIAL_TRACKS.find((t) => t.id === id) || null;
export const trialRoute = (id) => TRIAL_ROUTES.find((r) => r.id === id) || null;
export const isTrialVenue = (id) => TRIAL_TRACKS.some((t) => t.id === id);

const courses = {};
// One course per track, built on first use (a few ms) and shared.
export function trialCourse(trackId) {
  const t = trialTrack(trackId);
  if (!t) return null;
  return courses[trackId] || (courses[trackId] = new t.course());
}
