// The Leaderboards screen (2026-12-06): global boards from lbapi.js, drawn inside the Play screens'
// frame (meta.js owns the screen, its header, keys and focus; this file fills its body). Left, the
// boards to pick from in two groups, Highway and Time trials; right, the board picked: its top 50,
// all-time or this week, the player's own place, and, signed out, the prompt to sign in or make an
// account on Kerro so their runs count. Same look as the Play screen (css/boards.css, hsb-).
//
// Every control is a <button data-hsm-nav>, so meta.js's arrows, Enter and Esc work here as on the
// other screens. Picking a board follows focus, as the Play panel's choices do.
import { CARS, MPS_TO_MPH, MPS_TO_KMH } from './data.js';
import { TRIAL_TRACKS, trialRoute, trialTrack } from './tracks.js';
import { TIERS, fmt as ttTime, loadStore } from './trialdata.js';
import { BOARDS, trialBoard, parseTrialBoard, signInUrl } from './lbapi.js';

const LAST_KEY = 'hs.lb.last';       // the board looked at last, and its period: { board, period }
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const num = (n) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const money = (n) => '$' + num(n);
const carName = (id) => { const c = CARS.find((x) => x.id === id); return c ? c.name : ''; };
const DOT = '<i class="hsm-dot" aria-hidden="true">·</i>';
const mainRoute = (track) => track.routes.find((r) => r.id.endsWith('-full')) || track.routes[0];

// A board's score as the player reads it.
export function formatValue(board, v, units = 'mph') {
  if (v == null) return '—';
  if (parseTrialBoard(board)) return ttTime(v / 1000);
  const b = BOARDS.find((x) => x.id === board);
  if (!b) return String(v);
  if (b.kind === 'cash') return money(v);
  if (b.kind === 'speed') return units === 'kmh' ? `${num((v / 100) * MPS_TO_KMH)} km/h` : `${num((v / 100) * MPS_TO_MPH)} mph`;
  if (b.kind === 'distance') { const km = v / 1000; const d = units === 'kmh' ? km : km * 0.621371; return `${d >= 100 ? num(d) : d.toFixed(1)} ${units === 'kmh' ? 'km' : 'mi'}`; }
  return String(v);
}

function loadLast() {
  try { const d = JSON.parse(localStorage.getItem(LAST_KEY) || 'null'); if (d && typeof d.board === 'string') return d; } catch (e) { /* blocked or unreadable */ }
  return null;
}
function saveLast(d) { try { localStorage.setItem(LAST_KEY, JSON.stringify(d)); } catch (e) { /* blocked */ } }

export class BoardsView {
  // host: { save, boards (lbapi Leaderboards), sound(kind), focusDefault() }
  constructor(host) {
    this.host = host;
    this.body = null;
    const last = loadLast();
    this.period = last && last.period === 'week' ? 'week' : 'all';
    this.board = last && this._valid(last.board) ? last.board : 'heat-bank';
    this.req = 0;
    this.pickTimer = 0;
    host.boards.onAccount(() => { if (this.body && this.body.isConnected) { this._renderSide(); this._load(true); } });
  }

  _valid(id) { const t = parseTrialBoard(id); return t ? !!trialRoute(t.route) && TIERS.includes(t.tier) : BOARDS.some((b) => b.id === id); }
  get units() { return this.host.save.settings.units === 'kmh' ? 'kmh' : 'mph'; }
  get carTier() { const c = CARS.find((x) => x.id === this.host.save.carId); return c ? c.tier : 'Street'; }

  // Open on a board (or the last one looked at).
  open(body, board = null) {
    if (board && this._valid(board)) this.board = board;
    this.body = body;
    body.innerHTML = `<div class="hsb">
        <nav class="hsb-side hsm-in" aria-label="Boards"></nav>
        <section class="hsb-main hsm-in" aria-live="polite"></section>
      </div>`;
    this._renderSide();
    this._renderMain();
    this._load();
    this._backlog();
  }

  close() { clearTimeout(this.pickTimer); this.body = null; this.req++; }

  // ------------------------------------------------------------ the picker

  _renderSide() {
    const side = this.body && this.body.querySelector('.hsb-side');
    if (!side) return;
    const mine = this.host.boards.mineNow() || {};
    const cur = parseTrialBoard(this.board);
    const rank = (id) => (mine[id] && mine[id].rank ? `<span class="hsb-pk__rank">#${num(mine[id].rank)}</span>` : '');
    const highway = BOARDS.map((b) => `<button class="hsb-pk${b.id === this.board ? ' hsb-pk--on' : ''}" data-hsm-nav data-k="lb-${b.id}" data-act="lb-board" data-board="${b.id}"${b.id === this.board ? ' data-hsm-default aria-current="true"' : ''}>
        <span class="hsb-pk__txt"><b>${esc(b.name)}</b><small>${esc(b.line)}</small></span>${rank(b.id)}
      </button>`).join('');
    const tracks = TRIAL_TRACKS.map((t) => {
      const on = cur && trialRoute(cur.route).track === t.id;
      const best = t.routes.map((r) => mine[trialBoard(r.id, cur ? cur.tier : this.carTier)]).filter(Boolean).map((m) => m.rank).filter(Boolean);
      return `<button class="hsb-pk hsb-pk--tt${on ? ' hsb-pk--on' : ''}" data-hsm-nav data-k="lb-tt-${t.id}" data-act="lb-track" data-track="${t.id}"${on ? ' data-hsm-default aria-current="true"' : ''}>
        <span class="hsb-pk__txt"><b>${esc(t.name)}</b><small>${t.routes.length} routes${DOT}5 classes</small></span>${best.length ? `<span class="hsb-pk__rank">#${num(Math.min(...best))}</span>` : ''}
      </button>`;
    }).join('');
    side.innerHTML = `
      <h3 class="hsm-row__h"><span>Highway</span><em>${BOARDS.length}</em></h3>
      <div class="hsb-pks">${highway}</div>
      <h3 class="hsm-row__h"><span>Time trials</span><em>${TRIAL_TRACKS.length}</em></h3>
      <div class="hsb-pks hsb-pks--tt">${tracks}</div>`;
  }

  // ------------------------------------------------------------ the board

  _renderMain() {
    const main = this.body && this.body.querySelector('.hsb-main');
    if (!main) return;
    const tt = parseTrialBoard(this.board);
    let kicker, name, line, choose = '';
    if (tt) {
      const route = trialRoute(tt.route), track = trialTrack(route.track);
      kicker = `Time trial${DOT}${esc(track.name)}`;
      name = esc(route.name);
      line = `${esc(tt.tier)} class${DOT}fastest time`;
      choose = `
        <div class="hsb-chips" role="radiogroup" aria-label="Route">${track.routes.map((r) => this._chip('lb-route', r.id, r.short || r.name, r.id === tt.route, `lb-r-${r.id}`)).join('')}</div>
        <div class="hsb-chips hsb-chips--tier" role="radiogroup" aria-label="Car class">${TIERS.map((t) => this._chip('lb-tier', t, t, t === tt.tier, `lb-t-${t}`, t === this.carTier ? 'Your car' : '')).join('')}</div>`;
    } else {
      const b = BOARDS.find((x) => x.id === this.board);
      kicker = 'Highway';
      name = esc(b.name);
      line = esc(b.line);
    }
    main.innerHTML = `
      <header class="hsb-head">
        <div class="hsb-title">
          <p class="hsm-mp__k">${kicker}</p>
          <h3 class="hsb-name">${name}</h3>
          <p class="hsb-line">${line}</p>
        </div>
        <div class="hsb-chips hsb-chips--period" role="radiogroup" aria-label="Period">
          ${this._chip('lb-period', 'all', 'All time', this.period === 'all', 'lb-p-all')}${this._chip('lb-period', 'week', 'This week', this.period === 'week', 'lb-p-week')}
        </div>
      </header>
      ${choose}
      <div class="hsb-you"></div>
      <div class="hsb-table"><p class="hsb-msg">Loading the board…</p></div>`;
  }

  _chip(act, value, label, on, k, note = '') {
    return `<button class="hsb-chip${on ? ' hsb-chip--on' : ''}" role="radio" aria-checked="${on}" data-hsm-nav data-k="${k}" data-act="${act}" data-v="${esc(value)}">${esc(label)}${note ? `<small>${esc(note)}</small>` : ''}</button>`;
  }

  async _load(fresh = false) {
    const id = ++this.req, board = this.board, period = this.period;
    saveLast({ board, period });
    const B = this.host.boards;
    let data = null, error = null;
    try {
      [data] = await Promise.all([B.board(board, period, { fresh }), B.signedIn ? B.mine({ fresh }).catch(() => null) : null]);
    } catch (e) { error = e; }
    if (id !== this.req || !this.body || !this.body.isConnected) return;
    if (B.signedIn) this._renderSide();
    this._renderYou(data);
    this._renderTable(data, error);
  }

  // The player's place, or the sign-in prompt.
  _renderYou(data) {
    const el = this.body.querySelector('.hsb-you');
    if (!el) return;
    if (!this.host.boards.signedIn) {
      el.innerHTML = `<div class="hsb-cta">
          <div class="hsb-cta__txt"><b>Sign in / Sign up to save your times</b>
          <small>The boards are open to everyone. With a Kerro account your runs post here by themselves, under your Kerro name.</small></div>
          <button class="hsb-cta__go" data-hsm-nav data-k="lb-signin" data-act="lb-signin">Sign in / Sign up</button>
        </div>`;
      return;
    }
    const me = data && data.me, tt = parseTrialBoard(this.board);
    let txt;
    if (me && me.hidden) txt = `<b>You are hidden from the boards</b><small>Your best here is ${esc(formatValue(this.board, me.value, this.units))}. Turn the boards back on in your Kerro profile.</small>`;
    else if (me && me.rank) txt = `<b>You are #${num(me.rank)} of ${num(data.of)}</b><small>Your best: ${esc(formatValue(this.board, me.value, this.units))}${me.car ? ` in the ${esc(carName(me.car))}` : ''}</small>`;
    else txt = `<b>Not on this board yet</b><small>${tt ? `Set a time on ${esc(trialRoute(tt.route).name)} in a ${esc(tt.tier)} class car and it posts here.` : this.board === 'distance' ? 'Drive on the highway and every kilometre counts.' : 'Finish a run on the highway and your best posts here.'}${this.period === 'week' ? ' The weekly board starts over every Monday.' : ''}</small>`;
    el.innerHTML = `<div class="hsb-me">${txt}</div>`;
  }

  _renderTable(data, error) {
    const el = this.body.querySelector('.hsb-table');
    if (!el) return;
    if (error || !data) {
      el.innerHTML = `<p class="hsb-msg">The boards could not be reached. Check the connection and try again.</p>
        <button class="hsb-chip hsb-retry" data-hsm-nav data-k="lb-retry" data-act="lb-retry">Try again</button>`;
      return;
    }
    if (!data.rows.length) {
      el.innerHTML = `<p class="hsb-msg">${this.period === 'week' ? 'Nobody has posted here this week yet.' : 'Nobody is on this board yet.'} ${this.host.boards.signedIn ? 'Be the first.' : 'Sign in and be the first.'}</p>`;
      return;
    }
    const row = (r) => `<li class="hsb-row${r.me ? ' hsb-row--me' : ''}${r.rank <= 3 ? ' hsb-row--p' + r.rank : ''}">
        <span class="hsb-row__rank">${num(r.rank)}</span>
        <span class="hsb-row__name">${esc(r.name)}${r.me ? '<em>You</em>' : ''}</span>
        <span class="hsb-row__car">${esc(carName(r.car))}</span>
        <span class="hsb-row__v">${esc(formatValue(this.board, r.value, this.units))}</span>
      </li>`;
    let rows = data.rows.map(row).join('');
    const me = data.me;
    if (me && me.rank && !data.rows.some((r) => r.me)) {
      rows += `<li class="hsb-gap" aria-hidden="true">···</li>` + row({ rank: me.rank, name: 'You', value: me.value, car: me.car, me: false }).replace('hsb-row"', 'hsb-row hsb-row--me"');
    }
    el.innerHTML = `<div class="hsb-thead" aria-hidden="true"><span>#</span><span>Driver</span><span class="hsb-row__car">Car</span><span>${parseTrialBoard(this.board) ? 'Time' : 'Score'}</span></div>
      <ol class="hsb-list" aria-label="Top ${data.rows.length} of ${num(data.of)}">${rows}</ol>
      <p class="hsb-foot">${num(data.of)} driver${data.of === 1 ? '' : 's'} on this board${this.period === 'week' ? ` · week ${esc(String(data.week || '').split('-W')[1] || '')}` : ''}</p>`;
  }

  // Bests set before signing in (or before the boards) go up when the boards open.
  _backlog() {
    const B = this.host.boards;
    if (!B.signedIn) return;
    const store = loadStore(), list = [];
    for (const [route, tiers] of Object.entries(store.r || {})) {
      if (!trialRoute(route)) continue;
      for (const [tier, e] of Object.entries(tiers)) {
        if (e && e.best > 0 && e.gh && !(e.up === Math.round(e.best * 1000) && e.upBy === B.who) && e.noUp !== Math.round(e.best * 1000)) list.push({ route, tier });
      }
    }
    if (list.length) B.postBacklog(list).then(() => { if (this.body && this.body.isConnected) this._load(true); });
  }

  // ------------------------------------------------------------ input (from meta.js)

  // A control was clicked or Enter pressed on it.
  act(t) {
    const a = t.dataset.act, v = t.dataset.v;
    if (a === 'lb-signin') { this.host.sound('select'); window.open(signInUrl(), '_blank', 'noopener'); return; }
    if (a === 'lb-retry') { this.host.sound('select'); this._renderTable(null, null); this.body.querySelector('.hsb-table').innerHTML = '<p class="hsb-msg">Loading the board…</p>'; this._load(true); return; }
    this._pick(t, true);
  }

  // Focus moved onto a control: a board, route, class or period choice follows it (after a beat, so
  // running the arrows through the list does not ask for every board on the way).
  focus(t) {
    if (!t || !t.dataset.act || !/^lb-(board|track|route|tier|period)$/.test(t.dataset.act)) return;
    clearTimeout(this.pickTimer);
    this.pickTimer = setTimeout(() => this._pick(t, false), 140);
  }

  _pick(t, clicked) {
    clearTimeout(this.pickTimer);
    const a = t.dataset.act;
    const tt = parseTrialBoard(this.board);
    let board = this.board, period = this.period;
    if (a === 'lb-board') board = t.dataset.board;
    else if (a === 'lb-track') {
      const track = trialTrack(t.dataset.track);
      if (tt && trialRoute(tt.route).track === track.id) board = this.board;
      else board = trialBoard(mainRoute(track).id, tt ? tt.tier : this.carTier);
    } else if (a === 'lb-route' && tt) board = trialBoard(t.dataset.v, tt.tier);
    else if (a === 'lb-tier' && tt) board = trialBoard(tt.route, t.dataset.v);
    else if (a === 'lb-period') period = t.dataset.v === 'week' ? 'week' : 'all';
    if (board === this.board && period === this.period) return;
    const sideChange = (a === 'lb-board' || a === 'lb-track');
    this.board = board; this.period = period;
    if (clicked) this.host.sound('select');
    // redraw what changed, keeping focus on the same control
    const k = t.dataset.k;
    if (sideChange) this._renderSide();
    this._renderMain();
    this._load();
    const back = this.body.querySelector(`[data-k="${k}"]`);
    if (back && document.activeElement !== back) back.focus({ preventScroll: true });
  }
}
