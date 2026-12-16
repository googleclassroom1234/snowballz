// Account saves. The game keeps its save in this browser's localStorage (save.js),
// so before this a player who signed in on another computer started over. This
// keeps the same save on their Kerro account as well (sql/highway-swerve-saves.sql
// in the site repo): pullSave() runs before the Save is built and puts the
// account's copy in place, and attach() pushes every change back.
// Time-trial results (trialdata.js, their own key 'hs.tt.v1') ride along in the save as
// `tt`, without ghosts: on launch the account's and this browser's are merged route by
// route (the faster best, the higher medal and paid rank), and a new result pushes.
//
// It uses the site's sign-in: the game runs under the site's own address
// (/vault110/highway-swerve/), so the site's Supabase session is in this
// localStorage. Signed out, or anywhere the session is not (a bare copy of the
// game), nothing here does anything and the game saves locally as it always did.

import { STORE_KEY as TT_KEY, TT_CHANGE, loadStore, writeStore, storeSummary, mergeSummary, summaryBehind } from './trialdata.js';

const SUPA_URL = 'https://dxwjxzmlezfyursysays.supabase.co';
const SUPA_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImR4d2p4em1sZXpmeXVyc3lzYXlzIiwicm9sZSI6ImFub24iLCJpYXQiOjE3Nzg3MTM1MzAsImV4cCI6MjA5NDI4OTUzMH0.BQZdvlRD1ykfSV0bhlxt77Nb90DzvcX4NI2LrMK4n_0';
const AUTH_KEY = 'sb-dxwjxzmlezfyursysays-auth-token';

// Which account this browser's save belongs to, the account copy's time when this
// browser last matched it, and whether there are changes the account lacks.
const USER_KEY = 'hs.cloud.user';
const AT_KEY = 'hs.cloud.at';
const DIRTY_KEY = 'hs.cloud.dirty';

const PULL_MS = 3500;          // longest the game waits for the account's copy
const TOKEN_WAIT_MS = 1500;    // for the site to refresh an expired session
const PUSH_DELAY_MS = 3000;    // changes are gathered this long before a push

let ls = null;
try { ls = window.localStorage; } catch (e) { /* storage blocked: local only */ }

const get = (k) => { try { return ls ? ls.getItem(k) : null; } catch (e) { return null; } };
const set = (k, v) => { try { if (ls) ls.setItem(k, v); } catch (e) { /* full */ } };
const del = (k) => { try { if (ls) ls.removeItem(k); } catch (e) { /* blocked */ } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The site's session: { token, user } while it is valid, else null.
function session() {
  try {
    const s = JSON.parse(get(AUTH_KEY) || 'null');
    const token = s && (s.access_token || (s.currentSession && s.currentSession.access_token));
    const user = s && ((s.user && s.user.id) || (s.currentSession && s.currentSession.user && s.currentSession.user.id));
    const exp = s && (s.expires_at || (s.currentSession && s.currentSession.expires_at));
    if (!token || !user) return null;
    if (exp && exp * 1000 < Date.now() + 30000) return { expired: true, user };
    return { token, user };
  } catch (e) { return null; }
}

// A valid session, waiting briefly when the stored one has just run out (the site
// page around the game refreshes it). Null when signed out.
async function liveSession() {
  let s = session();
  for (let t = 0; s && s.expired && t < TOKEN_WAIT_MS; t += 250) { await sleep(250); s = session(); }
  return s && !s.expired ? s : null;
}

async function rpc(name, body, token, opts = {}) {
  const res = await fetch(SUPA_URL + '/rest/v1/rpc/' + name, {
    method: 'POST',
    headers: { apikey: SUPA_KEY, Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {}),
    keepalive: !!opts.keepalive,
    signal: opts.timeout ? AbortSignal.timeout(opts.timeout) : undefined,
  });
  if (!res.ok) throw new Error(name + ' ' + res.status);
  return res.json();
}

// How far a save has got, to choose between two that both changed.
function score(d) {
  if (!d || typeof d !== 'object') return [-1];
  const st = d.stats || {};
  return [Number(d.level) || 0, Number(d.xp) || 0, Object.keys(d.cars || {}).length, Number(st.distance) || 0, Number(d.cash) || 0];
}
function ahead(a, b) {
  const x = score(a), y = score(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
}

// Before the Save is built: put the account's copy in localStorage when it should
// win. Never throws, and gives up after PULL_MS so a slow network cannot hold the
// game; the account's copy then waits for the next launch.
export async function pullSave(key) {
  try {
    await Promise.race([pull(key), sleep(PULL_MS)]);
  } catch (e) { /* offline or not allowed here: play on the local save */ }
}

async function pull(key) {
  const s = await liveSession();
  if (!s) return;
  const got = await rpc('hs_save_get', {}, s.token, { timeout: PULL_MS });
  const remote = got && got.data && got.data.v === 1 ? got : null;
  let local = null;
  try { local = JSON.parse(get(key) || 'null'); } catch (e) { local = null; }
  if (local && local.v !== 1) local = null;

  const owner = get(USER_KEY), dirty = get(DIRTY_KEY) === '1', at = get(AT_KEY);
  const mine = owner === s.user, other = !!owner && !mine;

  if (other) {
    // This browser's save belongs to another account. Keep it aside rather than
    // hand one player's garage to another, and start from this account's copy.
    if (local) set(key + '.prev', JSON.stringify(local));
    const tt = get(TT_KEY);
    if (tt) { set(TT_KEY + '.prev', tt); del(TT_KEY); }       // the other account's times stay theirs
    if (remote) { take(key, remote, null); syncTrials(remote.data); }
    else { del(key); set(USER_KEY, s.user); del(AT_KEY); del(DIRTY_KEY); }
    return;
  }
  if (!remote) {
    // A first sync for this account: whatever this browser has goes up.
    set(USER_KEY, s.user);
    if (local) set(DIRTY_KEY, '1');
    return;
  }
  // Cars the owner took away from this account (sql/highway-swerve-save-adjust.sql): a local copy
  // that still holds one loses to the account's copy, however far it has got.
  const removed = Array.isArray(got.removed) ? got.removed : [];
  const stale = !!local && !!local.cars && removed.some((id) => Object.prototype.hasOwnProperty.call(local.cars, id));
  let useRemote;
  if (!local || stale) useRemote = true;
  else if (mine && !dirty) useRemote = true;                       // nothing new here: the account's is as new or newer
  else if (mine && dirty && at && at === remote.at) useRemote = false;   // only this browser changed: push it
  else useRemote = !ahead(local, remote.data);                     // both changed, or never synced here: the further one
  if (useRemote) take(key, remote, local);
  else { set(USER_KEY, s.user); set(DIRTY_KEY, '1'); }
  syncTrials(remote.data);
}

// The account's time-trial results into this browser's, and a push when this browser has
// results the account lacks.
function syncTrials(data) {
  if (!ls) return;
  const sum = data && data.tt && typeof data.tt === 'object' ? data.tt : {};
  const store = loadStore(ls);
  if (mergeSummary(store, sum)) writeStore(store, ls);
  if (summaryBehind(store, sum)) set(DIRTY_KEY, '1');
}

// Settings that belong to this machine (graphics, sound) stay as they are here.
function take(key, remote, local) {
  const data = remote.data;
  if (local && local.settings) data.settings = { ...data.settings, ...local.settings };
  set(key, JSON.stringify(data));
  set(USER_KEY, sessionUser());
  set(AT_KEY, remote.at);
  del(DIRTY_KEY);
}
function sessionUser() { const s = session(); return s ? s.user : ''; }

// After the Save is built: push its changes to the account, a few seconds after
// they stop, and at once when the page is hidden or closed.
export function attach(save) {
  let timer = 0, busy = false;
  const push = async (keepalive = false) => {
    clearTimeout(timer); timer = 0;
    if (busy && !keepalive) { timer = setTimeout(push, PUSH_DELAY_MS); return; }
    if (get(DIRTY_KEY) !== '1') return;
    const s = keepalive ? session() : await liveSession();
    if (!s || s.expired || (get(USER_KEY) && get(USER_KEY) !== s.user)) return;
    busy = true;
    try {
      const data = ls ? { ...save.data, tt: storeSummary(loadStore(ls)) } : save.data;
      const at = await rpc('hs_save_put', { p_data: data }, s.token, { keepalive, timeout: keepalive ? 0 : 10000 });
      set(USER_KEY, s.user);
      if (typeof at === 'string') set(AT_KEY, at);
      del(DIRTY_KEY);
    } catch (e) { /* stays dirty: the next change or the next launch tries again */ }
    finally { busy = false; }
  };
  save.onChange(() => {
    if (!session()) return;             // signed out: local only
    set(DIRTY_KEY, '1');
    if (!timer) timer = setTimeout(push, PUSH_DELAY_MS);
  });
  addEventListener(TT_CHANGE, () => {   // a time-trial result (trial.js)
    if (!session()) return;
    set(DIRTY_KEY, '1');
    if (!timer) timer = setTimeout(push, PUSH_DELAY_MS);
  });
  const flush = () => { if (get(DIRTY_KEY) === '1') push(true); };
  addEventListener('pagehide', flush);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(); });
  if (get(DIRTY_KEY) === '1') timer = setTimeout(push, 1000);      // a first sync, or changes left from last time
}

// The online leaderboards (lbapi.js) use the same sign-in.
export { SUPA_URL, SUPA_KEY, AUTH_KEY, USER_KEY, session, liveSession };
