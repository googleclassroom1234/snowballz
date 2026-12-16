// Online leaderboards (2026-12-06): global boards shared by everyone who plays, kept on the site's
// Supabase (sql/highway-swerve-leaderboards.sql in the site repo). Anyone can read them; a player
// signed in to Kerro posts to them. The sign-in is the site's own (cloud.js): the game runs under the
// site's address, so the site's session is in this localStorage.
//
// What is posted, and when (main.js calls these):
//   trialFinished()  a time-trial finish that set a new best for the route and car tier, or a best
//                    the boards do not have yet: the time, its splits and its ghost (trialdata.js)
//   runEnded()       a drive on the highway or the oval (free drive, races, Heat Run, Bounty): its
//                    length, distance, top speed, best streak and the cash banked in it
// The server checks every post (the SQL's header lists the checks) and keeps the better score.
//
// Names shown are the site's account names only. No other account detail comes back.
//
// Local work: on localhost, ?lbmock points the game at the stand-in (tools/leaderboards/standin.mjs)
// at http://localhost:8732 instead of the live project; ?lbmock=signin signs in a made-up account
// there, ?lbmock=signout signs it out, ?lbmock=off goes back. Nowhere else can the address change,
// so a link cannot send a player's session elsewhere.
import { SUPA_URL, SUPA_KEY, AUTH_KEY, USER_KEY, session, liveSession } from './cloud.js';
import { loadStore, writeStore, entryFor } from './trialdata.js';

export const BOARDS = [
  { id: 'heat-bank', name: 'Heat Run haul', line: 'Most cash banked in one Heat Run', kind: 'cash' },
  { id: 'streak', name: 'Best streak', line: 'Most cash from a single streak', kind: 'cash' },
  { id: 'top-speed', name: 'Top speed', line: 'The fastest anyone has driven', kind: 'speed' },
  { id: 'distance', name: 'Distance', line: 'Driven since the boards opened', kind: 'distance' },
];
export const trialBoard = (routeId, tier) => `tt:${routeId}:${tier}`;
export const parseTrialBoard = (id) => { const m = /^tt:([a-z0-9-]+):([A-Za-z]+)$/.exec(id || ''); return m ? { route: m[1], tier: m[2] } : null; };

const MOCK_KEY = 'hs.lb.mock', MOCK_USER = 'hs.lb.mockuser', MOCK_URL = 'http://localhost:8732';
const LOCAL = typeof location !== 'undefined' && /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
const CACHE_MS = 30000;

const ls = (() => { try { return window.localStorage; } catch (e) { return null; } })();
const get = (k) => { try { return ls ? ls.getItem(k) : null; } catch (e) { return null; } };
const put = (k, v) => { try { if (ls) { if (v == null) ls.removeItem(k); else ls.setItem(k, v); } } catch (e) { /* blocked */ } };

// ?lbmock on localhost: the stand-in, and a made-up account there.
function mockSetup() {
  if (!LOCAL) return false;
  const q = new URLSearchParams(location.search).get('lbmock');
  if (q === 'off') { put(MOCK_KEY, null); put(AUTH_KEY, null); return false; }
  if (q !== null) put(MOCK_KEY, '1');
  if (get(MOCK_KEY) !== '1') return false;
  if (q === 'signin') {
    let id = get(MOCK_USER);
    if (!id) { id = crypto.randomUUID(); put(MOCK_USER, id); }
    put(AUTH_KEY, JSON.stringify({ access_token: 'mock.' + id, expires_at: Math.floor(Date.now() / 1000) + 86400 * 30, user: { id } }));
  } else if (q === 'signout') put(AUTH_KEY, null);
  return true;
}
const MOCK = mockSetup();
const BASE = MOCK ? MOCK_URL : SUPA_URL;
export const API_BASE = BASE;      // (the tests check it is the live project off localhost)

// Where a player signs in or makes an account: the site's profile panel, in a new tab so the run
// in this one is kept. The boards notice the sign-in when that tab stores the session.
export function signInUrl() {
  try { return new URL('/library/?profile', location.origin).href; } catch (e) { return '/library/?profile'; }
}

// The signed-in account, from the stored session (no network): { id } or null.
export function account() {
  const s = session();
  return s && s.user ? { id: s.user } : null;
}

async function rpc(name, body, { signedIn = false, timeout = 9000 } = {}) {
  let token = SUPA_KEY;
  if (signedIn) {
    const s = await liveSession();
    if (!s) { const e = new Error('signed out'); e.signedOut = true; throw e; }
    token = s.token;
  } else {
    const s = session();
    if (s && !s.expired) token = s.token;      // so the board can say where the caller stands
  }
  const res = await fetch(BASE + '/rest/v1/rpc/' + name, {
    method: 'POST',
    headers: { apikey: SUPA_KEY, Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {}),
    signal: AbortSignal.timeout(timeout),
  });
  if (!res.ok) throw new Error(name + ' ' + res.status);
  return res.json();
}

export class Leaderboards {
  constructor() {
    this.cache = new Map();       // 'board|period|who' -> { at, data }
    this.mineCache = null;        // { at, who, data }
    this.listeners = new Set();
    this.mock = MOCK;
    if (typeof addEventListener === 'function') addEventListener('storage', (e) => { if (e.key === AUTH_KEY) this._accountChanged(); });
    this.who = this._who();
  }

  _who() { const a = account(); return a ? a.id : ''; }
  _accountChanged() {
    const now = this._who();
    if (now === this.who) return;
    this.who = now;
    this.cache.clear(); this.mineCache = null;
    for (const fn of this.listeners) fn(account());
  }
  // fn(account | null) when the player signs in or out (in another tab, too).
  onAccount(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  get signedIn() { return !!account(); }

  // A board: { rows: [{ rank, name, value, car, day, me }], of, me: { rank, value, car, hidden } | null }.
  // period: 'all' | 'week'. Cached for half a minute.
  async board(id, period = 'all', { fresh = false } = {}) {
    this._accountChanged();
    const key = `${id}|${period}|${this.who}`, hit = this.cache.get(key);
    if (!fresh && hit && Date.now() - hit.at < CACHE_MS) return hit.data;
    const data = await rpc('hs_lb_board', { p_board: id, p_period: period, p_limit: 50 });
    this.cache.set(key, { at: Date.now(), data });
    return data;
  }

  // Signed in: { board: { value, rank, of } } for every board the player is on; null signed out.
  async mine({ fresh = false } = {}) {
    this._accountChanged();
    if (!this.who) return null;
    const c = this.mineCache;
    if (!fresh && c && c.who === this.who && Date.now() - c.at < CACHE_MS) return c.data;
    const data = await rpc('hs_lb_mine', {}, { signedIn: true });
    this.mineCache = { at: Date.now(), who: this.who, data };
    return data;
  }
  // What mine() last had, without waiting (null when it has not been asked yet).
  mineNow() { return this.mineCache && this.mineCache.who === this.who ? this.mineCache.data : null; }

  _posted() { this.cache.clear(); this.mineCache = null; }

  // This browser's times may be posted by the signed-in account: the game's save here is that
  // account's (cloud.js keeps it), or not yet anyone's. A browser shared with another account
  // keeps its times off this one's boards.
  _ownsBrowser() {
    const owner = get(USER_KEY);
    return !owner || owner === this.who;
  }

  // After a time-trial finish (trial.js has already kept it in 'hs.tt.v1'): post the best of this
  // route and tier when the boards do not have it yet. Resolves to { posted, result } or
  // { signedOut } or { skipped }, never throws.
  async trialFinished(routeId, tier, carId) {
    this._accountChanged();
    if (!this.who) return { signedOut: true };
    if (!this._ownsBrowser()) return { skipped: 'another account' };
    const e = entryFor(loadStore(), routeId, tier);
    if (!e || !(e.best > 0) || !e.gh || !Array.isArray(e.splits)) return { skipped: 'no best' };
    const ms = Math.round(e.best * 1000);
    if (e.up === ms && e.upBy === this.who) return { skipped: 'already posted', result: await this._standing(trialBoard(routeId, tier)) };
    if (e.noUp === ms) return { skipped: 'refused before' };
    try {
      const splits = e.splits.map((s) => Math.round(s * 1000));
      splits[splits.length - 1] = ms;
      const result = await rpc('hs_lb_post_trial', { p_route: routeId, p_car: e.car || carId, p_ms: ms, p_splits: splits, p_ghost: e.gh }, { signedIn: true });
      this._posted();
      // Kept: marked as posted by this account. Refused for good (not just too soon): marked so it is
      // not sent again (noUp); a new best clears both, being another time.
      const passing = result && !result.ok && /^too (soon|many)/.test(result.reason || '');
      if (result && !passing) {
        const store = loadStore(), cur = entryFor(store, routeId, tier);
        if (cur && Math.round(cur.best * 1000) === ms) {
          if (result.ok) { cur.up = ms; cur.upBy = this.who; } else cur.noUp = ms;
          writeStore(store);
        }
      }
      if (result && !result.ok) console.warn('[boards] time not kept:', result.reason);
      return { posted: true, result };
    } catch (err) {
      return err.signedOut ? { signedOut: true } : { error: String(err.message || err) };
    }
  }

  // Bests from before the player signed in (or from before the boards): posted one at a time, the
  // server's rate limit in mind. routes: [{ route, tier }].
  async postBacklog(list) {
    for (const { route, tier } of list) {
      const r = await this.trialFinished(route, tier, null);
      if (r.signedOut || r.error) return;
      if (r.posted) await new Promise((ok) => setTimeout(ok, 2200));
    }
  }

  async _standing(board) {
    try { const m = await this.mine(); return m && m[board] ? { ok: true, board, ...m[board] } : null; } catch (e) { return null; }
  }

  // After a drive on the highway or the oval: { mode, difficulty, car, seconds, distance, top, streak,
  // banked }. Never throws; resolves to the server's answer or null.
  async runEnded(run) {
    this._accountChanged();
    if (!this.who || !this._ownsBrowser() || !(run.seconds >= 10)) return null;
    try {
      const result = await rpc('hs_lb_post_run', {
        p_mode: run.mode, p_difficulty: run.mode === 'free' ? null : run.difficulty || 'normal', p_car: run.car,
        p_seconds: Math.round(run.seconds * 10) / 10, p_distance: Math.round(run.distance), p_top: Math.round(run.top * 100) / 100,
        p_streak: Math.round(run.streak), p_banked: Math.round(run.banked || 0),
      }, { signedIn: true });
      this._posted();
      if (result && !result.ok) console.warn('[boards] run not kept:', result.reason);
      return result;
    } catch (e) { return null; }
  }
}
