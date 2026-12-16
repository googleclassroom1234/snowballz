// Lobbies (docs/lobbies-plan.md, 2026-12-14): a room anyone can host, public or private, where a few
// players race each other or run a time trial together. The server runs them (tools/online/rules.mjs,
// Room with kind 'lobby'); this file is what both sides agree on about the events. Pure: no three.js
// and no DOM, so the server and the tests use it too.
//
// An event is a string: a race id ('sprint', 'run', 'oval', 'drag') or 'tt:' and a time trial route id.
import { RACES } from './data.js';
import { TRIAL_ROUTES, trialRoute, trialCourse } from './tracks.js';
import { routeLayout } from './coursekit.js';

export const LOBBY = {
  seats: 8,                    // players in a lobby at most
  code: /^[a-z2-9]{6}$/,       // a join code (rules.mjs roomCode's letters)
};

// The races a lobby can run, and how many can be in each (Drag: its lanes).
export const RACE_SEATS = { sprint: 8, run: 8, oval: 8, drag: 5 };
export const TRIAL_PREFIX = 'tt:';

export const isTrialEvent = (ev) => typeof ev === 'string' && ev.startsWith(TRIAL_PREFIX) && !!trialRoute(ev.slice(TRIAL_PREFIX.length));
export const trialOf = (ev) => (isTrialEvent(ev) ? ev.slice(TRIAL_PREFIX.length) : null);
export const trialEvent = (routeId) => TRIAL_PREFIX + routeId;
export const isEvent = (ev) => (typeof ev === 'string' && Object.hasOwn(RACE_SEATS, ev)) || isTrialEvent(ev);

// Every event a lobby can pick, in the order the menu lists them: { ev, name, kind: 'race' | 'trial', track }
export const LOBBY_EVENTS = [
  ...Object.keys(RACE_SEATS).map((id) => ({ ev: id, name: RACES.find((r) => r.id === id).name, kind: 'race', track: null })),
  ...TRIAL_ROUTES.map((r) => ({ ev: trialEvent(r.id), name: r.name, kind: 'trial', track: r.track })),
];
export const DEFAULT_EVENT = 'sprint';

export function eventName(ev) {
  const t = trialOf(ev);
  if (t) return trialRoute(t).name;
  const r = RACES.find((x) => x.id === ev);
  return r ? r.name : 'Race';
}
// How many can run it at once (a time trial: the lobby's seats, since the others are ghosts).
export function eventSeats(ev) { return isTrialEvent(ev) ? LOBBY.seats : RACE_SEATS[ev] || 0; }

// How far a time trial route runs, in metres (laps included).
const lengths = new Map();
export function trialLength(routeId) {
  if (lengths.has(routeId)) return lengths.get(routeId);
  const r = trialRoute(routeId), c = r && trialCourse(r.track);
  const d = c ? routeLayout(c, r).distance : 0;
  lengths.set(routeId, d);
  return d;
}

// The link that opens the game in a lobby: this page's own address with ?lobby=CODE (nothing else of
// the address goes with it). loc: a Location, or anything with origin and pathname.
export function inviteLink(code, loc = (typeof location !== 'undefined' ? location : null)) {
  if (!loc || !loc.origin || loc.origin === 'null' || !LOBBY.code.test(code || '')) return '';
  return `${loc.origin}${loc.pathname || '/'}?lobby=${code}`;
}
// The lobby code in an address, or null.
export function lobbyFromUrl(loc = (typeof location !== 'undefined' ? location : null)) {
  if (!loc || typeof loc.search !== 'string') return null;
  const c = new URLSearchParams(loc.search).get('lobby');
  return c && LOBBY.code.test(c.toLowerCase()) ? c.toLowerCase() : null;
}
// What a typed code becomes (spaces and capitals forgiven), or null.
export function cleanCode(text) {
  const c = String(text || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  return LOBBY.code.test(c) ? c : null;
}
