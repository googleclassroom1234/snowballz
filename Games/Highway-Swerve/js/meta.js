// Progression screens over the garage: the full screens that open from the garage's
// menu (garage.js) or their keys, and the level-up moment. Logic lives in progress.js; this file only draws it.
//
// Every class is prefixed hsm-. Every control on a full screen is a real
// <button data-hsm-nav>: arrows / WASD move focus spatially, Enter activates,
// Escape steps back, the mouse works on everything.
import { CARS, RARITIES, CRATES, RACE_DIFFICULTIES, RACES, racePrize, MPS_TO_MPH, MPS_TO_KMH } from './data.js';
import { chipAttrs, paintKind } from './paintchip.js';
import { routeLayout } from './coursekit.js';
import { TRIAL_TRACKS, DEFAULT_ROUTE, trialTrack, trialRoute, trialCourse } from './tracks.js';
import { loadStore, writeStore, entryFor, medalTimes, MEDALS as TT_MEDALS, fmt as ttTime } from './trialdata.js';
import { BoardsView } from './boards.js';
import { trialBoard, signInUrl } from './lbapi.js';
import { checkServer } from './online.js';     // the shared highway (2026-12-11)
import { tripHtml, tripAcross, tripReached, TRIP } from './trip.js';     // the Daily screen's road trip
import { LOBBY, LOBBY_EVENTS, DEFAULT_EVENT, eventName, eventSeats, trialOf, cleanCode } from './lobby.js';     // lobbies (2026-12-14)
import { invite, inviteNote } from './invite.js';

const REDUCED = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };
const TOUCH = typeof matchMedia === 'function' ? matchMedia('(pointer: coarse)') : { matches: false };     // (no field focused for them: it would raise the keyboard)
const NAV = {
  ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right',
  w: 'up', s: 'down', a: 'left', d: 'right', W: 'up', S: 'down', A: 'left', D: 'right',
  Enter: 'ok', ' ': 'ok', Escape: 'back',
};
const HOTKEYS = { m: 'modes', b: 'boards', r: 'races', c: 'crates', h: 'challenges', l: 'login' };
const SCREENS = {
  modes: { title: 'Choose your mode', key: 'M', crumb: ['Garage', 'Play'] },
  // the online leaderboards (boards.js draws the body; lbapi.js talks to the site)
  boards: { title: 'Leaderboards', key: 'B', crumb: ['Garage', 'Everyone who plays'] },
  races: { title: 'Race', key: 'R', sub: 'Choose an event, then pick your rivals’ driving skill.' },
  raceDifficulty: { title: 'Race difficulty', sub: 'Choose how skilled the rivals are.' },
  crates: { title: 'Crates', key: 'C' },
  challenges: { title: 'Challenges', key: 'H', sub: 'Rewards pay out the moment a challenge is done. Nothing to claim.' },
  login: { title: 'Daily', key: 'L', sub: 'Drop in every day to move along the track. Miss a day and it starts over.' },
  // a lobby (docs/lobbies-plan.md, 2026-12-14): its code, its event, its players; Esc leaves it
  lobby: { title: 'Lobby', crumb: ['Garage', 'Online'] },
};
// The card the Play screen focuses: the mode picked last, so Enter twice repeats it. What is kept
// is what was played ('highway', 'free', 'races', 'oval', 'trial', 'host', 'join'); PICKS turns it,
// or a value an older game kept ('heat', 'bounty', 'online': the highway modes before 2026-12-11),
// into the card and the choice in its panel. Anything else is the Highway.
const LAST_KEY = 'hs.mode.last';
const PICKS = {
  highway: ['highway', 'shared'], heat: ['highway', 'shared'], bounty: ['highway', 'shared'], online: ['highway', 'shared'],
  free: ['highway', 'free'], host: ['lobbies', 'host'], join: ['lobbies', 'join'], lobbies: ['lobbies', 'host'],
  races: ['races', null], oval: ['races', 'oval'], trial: ['trials', null], trials: ['trials', null],
};
const pickOf = (v) => (typeof v === 'string' && Object.prototype.hasOwnProperty.call(PICKS, v) ? PICKS[v] : PICKS.highway);
function loadLastMode() {
  try { const v = localStorage.getItem(LAST_KEY); if (typeof v === 'string' && Object.prototype.hasOwnProperty.call(PICKS, v)) return v; } catch (e) { /* storage blocked */ }
  return 'highway';
}
function saveLastMode(id) { try { localStorage.setItem(LAST_KEY, id); } catch (e) { /* storage blocked */ } }
// The Play screen (owner's choice, 2026-12-14: four big cards, after the rows of ten tiles looked
// cluttered): Highway, Online, Races and Time Trials in a 2x2 grid over a dark backdrop. A card is
// its picture, name, one line and at most one small readout; picking it opens its options in a side
// panel with PLAY. A card's picture is assets/ui/modes/<art>.webp (tools/browser/mode-cards.mjs),
// over a gradient in its colours (meta.css) that stands alone until the picture loads.
const MODE_ART = 'assets/ui/modes/', MODE_ART_V = 5;      // raise it when a picture changes: they are cached for a day
// line: the one line on the card. about: the panel's text. opts: what the panel offers.
const MODES = [
  // Heat Run and Bounty are one mode on one highway that everybody shares (owner, 2026-12-11); Free Drive alone
  { id: 'highway', name: 'Highway', line: 'Heat Run and Bounty with everyone', tag: 'Recommended', opts: 'highway',
    about: 'Rob rivals, outrun the police and bank your cash on the highway everyone shares. Or drive it alone.' },
  // Lobbies (docs/lobbies-plan.md, 2026-12-14): a few players race or run a time trial together.
  // Only with a lobby to talk to (main.js); the tests have none.
  { id: 'lobbies', name: 'Online', art: 'online', line: 'Host or join a lobby', opts: 'lobby', lobby: true,
    about: 'Race or run a time trial with up to 8 players. Host your own, or join one with a code or from the list.' },
  { id: 'races', name: 'Races', line: 'Sprint, Long Run, Drag and Oval', opts: 'race',
    about: 'Race rivals in cars like yours. Prizes scale with your car and the rivals’ skill.' },
  // one track, then one of its routes (TRIAL_TRACKS)
  { id: 'trials', name: 'Time Trials', line: 'Four tracks against the clock', opts: 'trial' },
];
// The Highway panel's two choices.
const HIGHWAY_PICKS = ['shared', 'free'];
// The Time Trials panel: a track, then its routes. The route last driven is kept in the time
// trials' store (trialdata.js 'hs.tt.v1', its `sel`) and is chosen when the panel opens.
const TRACK_ART = 'assets/ui/tracks/', TRACK_ART_V = 5;   // a track's picture (the panel's); raise V when one changes
const routeKm = (route) => routeLayout(trialCourse(route.track), route).distance / 1000;
// A track's main route: its '-full' one, else its first.
const mainRoute = (track) => track.routes.find((r) => r.id.endsWith('-full')) || track.routes[0];
// The highway races, in data order (Sprint, Long Run, Drag); the Races panel adds the Oval after them.
const ROAD_RACES = RACES.filter((r) => !r.venue);
const PANEL_RACES = [...ROAD_RACES, ...RACES.filter((r) => r.id === 'oval')];
const LOBBY_LIST_MS = 4000;     // the Join panel asks for the public lobbies this often
const SPIN_MS = 5600;          // full reel run
const SPIN_REDUCED_MS = 650;   // reduced motion: a short settle onto the prize
const PREVIEW_GAP = 110;       // ms between turntable swaps while the reel runs
const STAGE_SWAP = 2600;       // ms each prize stands on the 3D stage's table while browsing
const LEVEL_MS = 2000;         // one level-up moment
const LEVEL_MAX_MS = 3900;     // several levels at once, all in

const money = (n) => (n < 0 ? '-$' : '$') + String(Math.round(Math.abs(n))).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const num = (n) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

function duration(ms) {
  const m = Math.max(0, Math.floor(ms / 60000));
  const d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), mm = m % 60;
  if (d) return `${d}d ${h}h`;
  if (h) return `${h}h ${mm}m`;
  if (mm) return `${mm}m`;
  return 'under a minute';
}

const CAR_SVG = '<svg class="hsm-carsil" viewBox="0 0 64 26" aria-hidden="true"><path d="M3 18.5V15c0-1.6 1-2.7 2.6-3l7.2-1.4 7.4-5.3C22 4 24 3.4 26.6 3.4h10c2.4 0 4.3.6 6 2l5.6 4.5 7.6 1.4c2.9.6 4.9 2.6 5.2 5.3l.3 1.9c.1 1-.6 1.8-1.6 1.8H4.4c-.8 0-1.4-.6-1.4-1.3Z" fill="currentColor"/><path d="M22.5 10.2 27 6.6c.6-.4 1.3-.6 2-.6h3.6v4.2Zm13.4 0V6h1.6c1.5 0 2.8.4 3.9 1.3l3.5 2.9Z" fill="rgba(5,8,12,.55)"/><circle cx="15.5" cy="19.5" r="4.6" fill="#0a0e13" stroke="currentColor" stroke-width="1.6"/><circle cx="48.5" cy="19.5" r="4.6" fill="#0a0e13" stroke="currentColor" stroke-width="1.6"/></svg>';
// A car's picture on a crate card: rendered from its model in its stock paint
// (tools/browser/car-cards.mjs). The outline stands in if the picture fails.
const CARD_DIR = 'assets/cars/cards/';
const carArt = (id) => `<img class="hsm-pc__car" src="${CARD_DIR}${encodeURIComponent(id)}.webp" alt="" decoding="async" draggable="false" onerror="this.replaceWith(Object.assign(document.createElement('span'),{innerHTML:this.dataset.sil}))" data-sil='${CAR_SVG}'>`;
let cardsLoaded = false;
// Fetch every card picture once, when the crates first open, so none pops in mid-spin.
function preloadCards() {
  if (cardsLoaded) return;
  cardsLoaded = true;
  for (const c of CARS) { const im = new Image(); im.decoding = 'async'; im.src = CARD_DIR + encodeURIComponent(c.id) + '.webp'; }
}
const CRATE_SVG = '<svg viewBox="0 0 32 32" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linejoin="round"><path d="M4 10.5 16 5l12 5.5v12L16 28 4 22.5Z"/><path d="M4 10.5 16 16l12-5.5M16 16v12"/><path d="m10 7.8 12 5.5" stroke-width="1.6"/></svg>';
const SHIELD_PATH = 'M4 7.5C10 3.2 26 3.2 32 7.5V22c0 7.8-6.6 13.4-14 16.4C10.6 35.4 4 29.8 4 22Z';
const DOT = '<i class="hsm-dot" aria-hidden="true">·</i>';
const TICK_SVG = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="m4.5 10.5 3.6 3.6 7.4-8" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';

const shield = (n, cls) => `<span class="${cls}"><svg viewBox="0 0 36 42" aria-hidden="true"><path d="${SHIELD_PATH}"/></svg><b>${n}</b></span>`;

function rewardIcon(reward) {
  if (reward.cash) return '<i class="hsm-ri hsm-ri--cash" aria-hidden="true">$</i>';
  if (reward.boost) return '<i class="hsm-ri hsm-ri--boost" aria-hidden="true">2x</i>';
  if (reward.roll) return `<i class="hsm-ri hsm-ri--roll" aria-hidden="true">${CRATE_SVG}</i>`;
  return '';
}

function crateName(id) { return (CRATES.find((c) => c.id === id) || {}).name || 'Crate'; }
const CRATE_TABS = [['car', 'Cars'], ['paint', 'Paints']];

// A focusable that is a choice: focusing it picks it (_onFocus, boards.js focus).
function isChoice(t) {
  const d = t.dataset;
  return d.act === 'opt' || !!d.race || !!d.crate || /^lb-(board|track|route|tier|period)$/.test(d.act || '') || /^lob-(hvis|hev|tab)$/.test(d.act || '') || d.act === 'tt-track';
}

export class Meta {
  constructor(root, { save, progress, audio = null, boards = null, lobby = null, onPreview, onOverlay, onRace, onRacePlayers, onMode, onStage, onCarShot, onProgress } = {}) {
    this.root = root;
    this.save = save;
    this.progress = progress;
    this.audio = audio;
    this.onPreview = onPreview || (() => {});
    this.onOverlay = onOverlay || (() => {});
    // Progress changed (a level, a claim, a free roll): the garage's top bar and menu show it (garage.js refresh).
    this.onProgress = onProgress || (() => {});
    // The Crates screen's 3D stage (main.js stageEvent, cratestage.js): (event, details). Without it the
    // crates open over the showroom as before.
    this.onStage = onStage || null;
    this.onCarShot = onCarShot || (() => null);      // the player's car side on, for the road trip: { src } or null
    this.staged = false;
    this.stageCycle = null;        // browsing: what the stage's table shows next { id, i, timer }
    this.onRace = onRace || (() => {});
    this.onRacePlayers = onRacePlayers || (() => {});     // (race id): a lobby for that race (main.js hostLobby)
    // Lobbies (docs/lobbies-plan.md, 2026-12-14): main.js's { view, host, join, leave, setEvent, setOpen, start,
    // boot, list }, or null where there are none (the tests): then the Play screen has no Online row.
    this.lobby = lobby;
    this.hostOpen = true;          // the Host panel's choices: public, and the event
    this.hostEv = DEFAULT_EVENT;
    this.lobbies = null;           // the public lobbies, as lobby.list() last said (null: not asked yet)
    this.lobbyTimer = 0;           // the Join panel asks again every few seconds
    this.lobbyFrom = null;         // the panel the lobby screen came from ('host' | 'join'), for a lobby that never opens
    this.lobbyTab = 'host';        // the Online panel's half: 'host' | 'join'
    this.lobbyNote = '';           // what the Invite button did
    this.onMode = onMode || (() => {});   // ('highway') | ('free') | ('trial', { route })
    // The online leaderboards (lbapi.js Leaderboards), or null where there are none (the tests).
    this.boards = boards;
    this.boardsView = boards ? new BoardsView({ save, boards, sound: (k) => this._sound(k) }) : null;
    // signed in (or out) in the site's tab: the Bounty Online panel, if open, offers Play from here
    this.boardsAt = null;          // the board the Leaderboards screen opens on (else the last one looked at)
    this.boardsBack = null;        // { tile, panel }: opened from a time-trial panel, Back goes there

    this.garageOpen = false;
    this.sessionStarted = false;   // first garage open of the session shows the login screen
    this.screen = null;
    this.overlay = false;          // what onOverlay last said
    this.previewed = false;        // the turntable shows something other than the player's car
    this.crate = null;             // crate screen: { phase: 'browse' | 'spin' | 'reveal', ... }
    this.focusCrate = null;        // crate id whose contents the left panel lists
    this.crateTab = 'car';         // crate line shown: 'car' | 'paint'
    this.wantCar = null;           // car marked in the contents (opened from the garage for it)
    this.focusRace = null;         // race id whose details the left panel shows
    this.modeRace = ROAD_RACES[0].id;   // race the Play screen's Races panel starts
    const sel = loadStore().sel;
    this.modeTrial = trialRoute(sel) ? sel : DEFAULT_ROUTE;   // route last picked: chosen first in the Time Trials panel
    this.lastMode = loadLastMode();     // what was played last: its card gets focus when the Play screen opens
    const pick = pickOf(this.lastMode)[1];
    this.highwayPick = pick === 'free' ? 'free' : 'shared';     // the Highway panel's choice
    if (pick === 'join') this.lobbyTab = 'join';
    if (pick === 'oval') this.modeRace = 'oval';
    this.modePanel = null;         // Play screen: the card whose options panel is open
    this.panelTrack = null;        // the track chosen in the open Time Trials panel
    this.panelRoute = null;        // and its route
    this.modeReturn = null;        // { tile, panel } to show when the Play screen opens again (back from the rivals' skill)
    this.raceReturn = null;
    this.loginResult = null;       // what the last claim gave, until the screen closes
    this.seenDone = null;          // challenge ids already shown as done this session
    this.cele = null;              // level-up in progress
    this.celeQueue = Promise.resolve();
    this.lastFocus = null;
    this.pendingLogin = false;     // show the login screen once the level-up ends
    this.timer = 0;

    root.classList.add('hsm-root');
    root.innerHTML = `
      <section class="hsm-screen" role="dialog" aria-modal="true" aria-labelledby="hsm-title"></section>
      <div class="hsm-cele" aria-live="assertive"></div>`;
    const q = (s) => root.querySelector(s);
    this.el = {
      screen: q('.hsm-screen'), cele: q('.hsm-cele'),
    };

    root.addEventListener('click', (e) => this._onClick(e));
    // The mouse highlights by hover (CSS) and moves focus with it, except onto a choice: there focus
    // is the choice (a route, difficulty, race, crate or board follows it, for keys and pads), so
    // passing over one on the way to Start must not change it. A click picks it (owner, 2026-12-07).
    root.addEventListener('pointerover', (e) => {
      const t = e.target.closest('[data-hsm-nav]');
      if (!t || t === document.activeElement || e.pointerType === 'touch' || t.tagName === 'INPUT' || isChoice(t)) return;
      t.focus({ preventScroll: true });
    });
    // The lobby code field: capitals, letters and digits only, 6 at most.
    root.addEventListener('input', (e) => { if (e.target.dataset && e.target.dataset.act === 'lob-code') this._codeTyped(e.target); });
    this.el.screen.addEventListener('focusin', (e) => this._onFocus(e.target.closest('[data-hsm-nav]')));
    this._onKey = this._onKey.bind(this);
    window.addEventListener('keydown', this._onKey, true);
    this._onResize = () => { this._placeReel(true); this._fitPools(); };
    window.addEventListener('resize', this._onResize);
  }

  // Public API ----------------------------------------------------------------

  get isOpen() { return !!this.screen || !!this.cele; }

  setGarage(open) {
    open = !!open;
    if (open === this.garageOpen) return;
    this.garageOpen = open;
    if (!open) {
      this.pendingLogin = false;
      if (this.cele) this._endCele();
      this.close();
      this.root.classList.remove('hsm-root--garage');
      return;
    }
    this.root.classList.add('hsm-root--garage');
    this.refresh();
    if (!this.sessionStarted) {
      this.sessionStarted = true;
      // The lead may call celebrate() straight after this: let it register,
      // then show the login screen once any level-up has played.
      setTimeout(() => {
        if (this.cele) this.pendingLogin = true;   // opened straight from the level-up, no flicker of the garage between
        else if (this.garageOpen && !this.screen && this.progress.login().canClaim) this.openLogin();
      }, 0);
    }
  }

  openModes() { this._open('modes'); }
  // board: a board id to open on (lbapi.js); fromPanel: Back returns to the open time-trial panel.
  openBoards(board = null, fromPanel = false) {
    if (!this.boardsView) return;
    this.boardsAt = board;
    this.boardsBack = fromPanel && this.screen === 'modes' && this.modePanel ? { tile: this.modePanel, panel: this.modePanel } : null;
    this._open('boards');
  }
  openRaces() { this._open('races'); }
  // tab: 'car' | 'paint'; without one, the line holding free rolls if only one does.
  // carId: a car to mark in the car crates' contents.
  openCrates(tab, carId) {
    const rolls = (kind) => CRATES.some((c) => c.kind === kind && (this.progress.d.freeRolls[c.id] || 0) > 0);
    if (tab === 'car' || tab === 'paint') this.crateTab = tab;
    else if (rolls('paint') && !rolls('car')) this.crateTab = 'paint';
    else if (rolls('car') && !rolls('paint')) this.crateTab = 'car';
    this.wantCar = carId || null;
    if (this.screen === 'crates' && this.crate && this.crate.phase === 'browse') { this.focusCrate = null; this._renderCrates(); this._focusDefault(); return; }
    this._open('crates');
  }
  openChallenges() { this._open('challenges'); }
  openLogin() { this._open('login'); }
  // The lobby screen: main.js opens it once a lobby is live, and again after each of its races.
  openLobby() { if (this.lobby) this._open('lobby'); }
  // Something in lobby.view() changed: redraw the lobby screen if it is up, focus kept where it was.
  lobbyChanged() {
    if (this.screen !== 'lobby' || !this.lobby) return;
    if (!this.lobby.view()) { this._lobbyGone(); return; }
    this._keepFocus(() => this._renderLobby());
  }

  close() {
    if (!this.screen) return;
    if (this.boardsView) this.boardsView.close();
    this.boardsBack = null;
    this._stopSpin();
    this._unstage();
    this.screen = null;
    this.crate = null;
    this.loginResult = null;
    this.modePanel = null;
    this.lobbyFrom = null;
    this.lobbyNote = '';
    this._stopLobbies();
    clearInterval(this.timer);
    this.root.classList.remove('hsm-root--screen');
    const s = this.el.screen;
    if (s.contains(document.activeElement)) document.activeElement.blur();
    s.innerHTML = '';
    s.className = 'hsm-screen';
    this._restorePreview();
    if (!this.cele) this._setOverlay(false);
    this.refresh();
  }

  refresh() {
    this.onProgress();
    if (this.screen === 'crates' && this.crate && this.crate.phase === 'browse') this._renderCrates();
    else if (this.screen) this._renderCash();
  }

  // Resolves once every level in `levelUps` has been shown (or skipped).
  celebrate(levelUps) {
    const list = Array.isArray(levelUps) ? levelUps.filter(Boolean) : [];
    const run = () => (list.length ? this._celebrate(list) : Promise.resolve());
    this.celeQueue = this.celeQueue.then(run, run);
    return this.celeQueue;
  }

  // Overlay and preview bookkeeping ---------------------------------------------

  _setOverlay(open) {
    if (open === this.overlay) return;
    this.overlay = open;
    this.onOverlay(open);
  }

  _preview(carId, hex, finish) {
    this.previewed = true;
    this.onPreview(carId, hex, finish);
  }

  _restorePreview() {
    if (!this.previewed) return;
    this.previewed = false;
    this.onPreview(null);
  }

  _sound(kind) { if (this.audio) this.audio.play('ui', { kind }); }
  _play(name, opts) { if (this.audio) this.audio.play(name, opts || {}); }

  // Full screens ----------------------------------------------------------------

  // From the garage's menu or a hotkey: the crates screen picks its tab first.
  openScreen(name) { this._openScreen(name); }
  _openScreen(name) {
    if (name === 'boards' && !this.boardsView) return;
    if (name === 'crates') this.openCrates();
    else this._open(name);
  }

  _open(name) {
    if (!SCREENS[name]) return;
    if (this.screen === 'crates' && this.crate && this.crate.phase === 'spin') return;
    if (this.screen && this.screen !== name) {
      if (this.screen === 'boards' && this.boardsView) this.boardsView.close();
      if (this.screen === 'crates') this._unstage();
      this._stopSpin();
      this._restorePreview();
      clearInterval(this.timer);
    }
    const fresh = this.screen !== name;
    this._stopLobbies();
    if (fresh) this.lobbyNote = '';
    this.screen = name;
    this.lastFocus = null;
    this.loginResult = null;
    this.crate = name === 'crates' ? { phase: 'browse' } : null;
    this.root.classList.add('hsm-root--screen');
    this._setOverlay(true);
    if (fresh) this._sound('select');
    const s = this.el.screen;
    s.className = `hsm-screen hsm-screen--${name}`;
    const meta = SCREENS[name];
    s.innerHTML = `
      <header class="hsm-head">
        <div class="hsm-title">
          ${meta.crumb ? `<p class="hsm-crumb">${meta.crumb.map(esc).join('<i aria-hidden="true">/</i>')}</p>` : ''}
          ${meta.key ? `<span class="hsm-title__key" aria-hidden="true">${meta.key}</span>` : ''}
          <div><h2 id="hsm-title">${meta.title}</h2>${meta.sub ? `<p class="hsm-title__sub">${esc(meta.sub)}</p>` : ''}</div>
        </div>
        <div class="hsm-head__r">
          <div class="hsm-cash" aria-label="Cash"><span class="hsm-cash__tag">$</span><span class="hsm-cash__v"></span></div>
          <button class="hsm-back" data-hsm-nav data-act="close"><kbd class="hsm-key">Esc</kbd><span>${name === 'lobby' ? 'Leave' : 'Back'}</span></button>
        </div>
      </header>
      <div class="hsm-body"></div>
      <footer class="hsm-keys" aria-hidden="true">
        ${name === 'modes' ? '<span class="hsm-keys__hint">Pick a mode</span>' : ''}
        ${name === 'crates'
          ? '<kbd class="hsm-key">↑</kbd><kbd class="hsm-key">↓</kbd><span>Crate</span><kbd class="hsm-key">Enter</kbd><span class="hsm-keys__ok">Open</span>'
          : '<kbd class="hsm-key">↑</kbd><kbd class="hsm-key">↓</kbd><kbd class="hsm-key">←</kbd><kbd class="hsm-key">→</kbd><span>Move</span><kbd class="hsm-key">Enter</kbd><span class="hsm-keys__ok">Select</span>'}<kbd class="hsm-key">Esc</kbd><span class="hsm-keys__back">${name === 'lobby' ? 'Leave' : 'Back'}</span>
      </footer>`;
    this.body = s.querySelector('.hsm-body');
    this._renderCash();
    if (name === 'crates' && this.onStage && !this.staged) { this.staged = true; this.onStage('open'); }
    if (name === 'crates') this._renderCrates();
    else if (name === 'challenges') this._renderChallenges();
    else if (name === 'login') this._renderLogin();
    else if (name === 'races') this._renderRaces();
    else if (name === 'raceDifficulty') this._renderRaceDifficulty();
    else if (name === 'modes') this._renderModes();
    else if (name === 'lobby') this._renderLobby();
    else if (name === 'boards') { this.boardsView.open(this.body, this.boardsAt); this.boardsAt = null; }
    clearInterval(this.timer);
    if (name === 'challenges' || name === 'login') this.timer = setInterval(() => this._tickTimers(), 15000);
    if (!REDUCED.matches && fresh) {
      for (const [i, n] of [...s.querySelectorAll('.hsm-in')].entries()) {
        n.animate([{ opacity: 0, transform: 'translateX(calc(var(--hsm-u) * -2)) skewX(-6deg)' }, { opacity: 1, transform: 'none' }],
          { duration: 240, delay: 30 * i, easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'backwards' });
      }
    }
    this._focusDefault();
  }

  _renderCash(cash = this.save.cash) {
    const v = this.el.screen.querySelector('.hsm-cash__v');
    if (v) v.textContent = num(cash);
  }

  // Controls the keyboard can reach: not inside a panel stepped aside (inert).
  _navNodes() {
    return [...this.el.screen.querySelectorAll('[data-hsm-nav]')].filter((n) => !n.closest('[inert]'));
  }

  // Focus the chosen control inside part of the screen (else its first).
  _focusIn(sel) {
    const box = this.el.screen.querySelector(sel);
    const n = box && (box.querySelector('[data-hsm-nav][data-hsm-default]') || box.querySelector('[data-hsm-nav]:not([aria-disabled="true"])'));
    if (n) n.focus({ preventScroll: true });
  }

  _focusDefault() {
    const nodes = this._navNodes();
    const pick = nodes.find((n) => n.hasAttribute('data-hsm-default')) || nodes.find((n) => n.getAttribute('aria-disabled') !== 'true') || nodes[0];
    if (pick) pick.focus({ preventScroll: true });
  }

  // While the reel runs and its prize shows, the crate list, the details and the tabs step aside.
  _crateListAway(away) {
    for (const n of this.el.screen.querySelectorAll('.hsm-crates, .hsm-contents, .hsm-head .hsm-tabs')) n.inert = away;
  }

  // Rebuild part of a screen and put focus back on the same control.
  _keepFocus(fn) {
    const a = document.activeElement;
    const key = a && this.el.screen.contains(a) ? a.dataset.k : null;
    fn();
    const back = key && this._navNodes().find((n) => n.dataset.k === key);
    if (back) back.focus({ preventScroll: true });
    else if (key || !this.el.screen.contains(document.activeElement)) this._focusDefault();
  }

  // Crates --------------------------------------------------------------------

  // The 3D stage (with onStage only): what it is told, and whether it is up.
  _stage(ev, d) { return this.staged && this.onStage ? this.onStage(ev, d) : undefined; }
  _unstage() {
    this._stopCycle();
    if (!this.staged) return;
    this.staged = false;
    if (this.onStage) this.onStage('close');
  }
  _crateWords(c) { return { top: c.short, under: c.kind === 'car' ? 'Car crate' : 'Paint crate', crate: c.id }; }
  _stopCycle() { if (this.stageCycle) { clearInterval(this.stageCycle.timer); this.stageCycle = null; } }
  // Browsing: the focused crate's name on the sign, and what it can give on the table, one after another
  // (the car asked for first). A car is shown only once its model is in, or while the stage may still
  // fetch a few (main.js stageEvent 'has').
  _stageBrowse(c) {
    if (!this.staged || !c || !this.crate || this.crate.phase !== 'browse') return;
    this._stage('say', this._crateWords(c));
    if (this.stageCycle && this.stageCycle.id === c.id) return;
    this._stopCycle();
    const list = c.prizes.filter((p) => p.kind === 'car' || p.kind === 'paint');
    list.sort((a, b) => (b.carId === this.wantCar) - (a.carId === this.wantCar));
    if (!list.length) return;
    const cyc = this.stageCycle = { id: c.id, i: 0, list, timer: 0 };
    const next = () => {
      if (this.stageCycle !== cyc || !this.crate || this.crate.phase !== 'browse') return;
      for (let k = 0; k < cyc.list.length; k++) {
        const p = cyc.list[(cyc.i + k) % cyc.list.length];
        if (p.kind === 'paint' || this._stage('has', { carId: p.carId })) { cyc.i = (cyc.i + k + 1) % cyc.list.length; this._previewPrize(p); return; }
      }
    };
    next();
    cyc.timer = setInterval(next, STAGE_SWAP);
  }

  // What opening it costs, for the picker and the OPEN button.
  _crateCost(c) {
    return c.free > 0 ? `Free roll${c.free > 1 ? ` <span class="hsm-x">×${c.free}</span>` : ''}` : money(c.price);
  }

  // The cars or paints a roll of it can give: those of a rarity with odds above nothing.
  _winnable(c) {
    return c.prizes.filter((p) => p.kind !== 'boost' && c.odds.some((o) => o.rarity === p.rarity));
  }

  // Chance, 0..1, that the next roll gives something not owned yet (the 2x boost counts as new).
  _newChance(c) {
    let p = 0;
    for (const o of c.odds) {
      const items = c.prizes.filter((x) => x.rarity === o.rarity);
      if (items.length) p += o.chance * items.filter((x) => !x.owned).length / items.length;
    }
    return p;
  }

  // The Crates screen (reworked 2026-12-11): the tabs in the top bar; on the left one details panel for
  // the crate picked (odds, what is inside, what a duplicate pays); on the right the crates as small cards
  // (name, price or free rolls, the odds as one bar, one line) and under them one OPEN button for the
  // crate picked. The stage stays the picture in the middle.
  _renderCrates() {
    preloadCards();
    const all = this.progress.crates();
    const list = all.filter((c) => c.kind === this.crateTab);
    if (!this.focusCrate || !list.some((c) => c.id === this.focusCrate)) {
      this.focusCrate = (list.find((c) => c.free > 0) || list.find((c) => c.canAfford) || list[0]).id;
    }
    const tabs = CRATE_TABS.map(([kind, label]) => {
      const free = all.filter((c) => c.kind === kind).reduce((a, c) => a + c.free, 0);
      const on = kind === this.crateTab;
      return `<button class="hsm-tab${on ? ' hsm-tab--on' : ''}" role="tab" aria-selected="${on}" data-hsm-nav data-k="tab-${kind}" data-act="tab" data-tab="${kind}" data-nav-down="crate-${this.focusCrate}">
        <span>${label}</span>${free ? `<b class="hsm-tab__n" aria-label="${free} free roll${free > 1 ? 's' : ''}">${free}</b>` : ''}</button>`;
    }).join('');
    const word = this.crateTab === 'car' ? ['car', 'cars'] : ['paint', 'paints'];
    const cards = list.map((c, i) => {
      const bar = c.odds.map((o) => `<i style="--rc:${o.color};flex-grow:${o.chance}"></i>`).join('');
      const fresh = this._winnable(c).filter((p) => !p.owned).length;
      const line = !c.canAfford ? `<span class="hsm-cc__line hsm-cc__line--bad">Need ${money(c.price - this.save.cash)} more</span>`
        : fresh ? `<span class="hsm-cc__line">${fresh} new ${fresh > 1 ? word[1] : word[0]} to win</span>`
        : '<span class="hsm-cc__line">All owned</span>';
      const on = c.id === this.focusCrate;
      return `<button class="hsm-cc hsm-in${on ? ' hsm-cc--on' : ''}${c.free > 0 ? ' hsm-cc--free' : ''}${c.canAfford ? '' : ' hsm-cc--short'}" data-hsm-nav data-k="crate-${c.id}" data-crate="${c.id}" aria-pressed="${on}"${i === 0 ? ` data-nav-up="tab-${this.crateTab}"` : ''}${on ? ' data-hsm-default' : ''}
        aria-label="${esc(c.name)}, ${c.free > 0 ? `${c.free} free roll${c.free > 1 ? 's' : ''}` : money(c.price)}. Odds: ${c.odds.map((o) => `${o.name} ${pct(o.chance)}`).join(', ')}">
        <span class="hsm-cc__top"><b class="hsm-cc__name">${esc(c.short)}</b><span class="hsm-cc__cost">${this._crateCost(c)}</span></span>
        <span class="hsm-odds" aria-hidden="true">${bar}</span>
        ${line}
      </button>`;
    }).join('');
    const inner = `<div class="hsm-pick" role="group" aria-label="${this.crateTab === 'car' ? 'Car' : 'Paint'} crates">${cards}</div><div class="hsm-open"></div>`;
    const head = this.el.screen.querySelector('.hsm-head');
    let tabBox = head.querySelector('.hsm-tabs');
    if (!tabBox) {
      tabBox = Object.assign(document.createElement('div'), { className: 'hsm-tabs' });
      tabBox.setAttribute('role', 'tablist');
      tabBox.setAttribute('aria-label', 'Crate line');
      head.querySelector('.hsm-title').after(tabBox);
    }
    const html = `
      <aside class="hsm-panel hsm-contents hsm-in" aria-live="polite"></aside>
      <section class="hsm-crates" aria-label="Crates">${inner}</section>
      <div class="hsm-reel" aria-hidden="true"></div>
      <div class="hsm-reveal" role="status" aria-live="assertive"></div>`;
    if (!this.body.querySelector('.hsm-crates')) { tabBox.innerHTML = tabs; this.body.innerHTML = html; }
    else this._keepFocus(() => { tabBox.innerHTML = tabs; this.body.querySelector('.hsm-crates').innerHTML = inner; });
    this._renderContents();
  }

  _setCrateTab(kind) {
    if (kind === this.crateTab || !CRATE_TABS.some(([k]) => k === kind)) return;
    this._sound('select');
    this.crateTab = kind;
    this.focusCrate = null;
    this._renderCrates();
    const tab = this._navNodes().find((n) => n.dataset.tab === kind);
    if (tab) tab.focus({ preventScroll: true });
    if (!REDUCED.matches) {
      for (const [i, n] of [...this.body.querySelectorAll('.hsm-contents, .hsm-cc, .hsm-open')].entries()) {
        n.animate([{ opacity: 0, transform: 'translateX(calc(var(--hsm-u) * 2)) skewX(-6deg)' }, { opacity: 1, transform: 'none' }],
          { duration: 200, delay: 25 * i, easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'backwards' });
      }
    }
  }

  // A card clicked (or focused): that crate is the one shown, and the one OPEN opens.
  _pickCrate(id) {
    if (!this.crate || this.crate.phase !== 'browse' || id === this.focusCrate) return;
    this.focusCrate = id;
    this._renderContents();
  }

  // The OPEN button for the crate picked, and its one line: what the cash leaves, the free roll used,
  // or what is missing.
  _renderOpen(c) {
    const box = this.body && this.body.querySelector('.hsm-open');
    if (!box) return;
    const had = box.contains(document.activeElement);
    const note = c.free > 0 ? `Uses 1 of ${c.free} free roll${c.free > 1 ? 's' : ''}. No cash spent.`
      : c.canAfford ? `Leaves <b>${money(this.save.cash - c.price)}</b>`
      : `You need <b>${money(c.price - this.save.cash)}</b> more for the ${esc(c.short)} crate.`;
    box.innerHTML = `<button class="hsm-go${c.free > 0 ? ' hsm-go--free' : ''}" data-hsm-nav data-k="open" data-act="open" aria-disabled="${c.canAfford ? 'false' : 'true'}"
        aria-label="Open the ${esc(c.name)}, ${c.free > 0 ? 'free roll' : money(c.price)}${c.canAfford ? '' : `, ${money(c.price - this.save.cash)} short`}">
        <span class="hsm-go__t">Open</span><span class="hsm-go__v">${c.free > 0 ? 'Free roll' : money(c.price)}</span></button>
      <p class="hsm-open__note${c.canAfford ? '' : ' hsm-open__note--bad'}">${note}</p>`;
    if (had) box.querySelector('[data-hsm-nav]').focus({ preventScroll: true });
  }

  // The details panel: everything the crate picked can give, rarest first, each rarity with its odds,
  // its prizes by name (owned ones dimmed and ticked) and what a duplicate pays.
  _renderContents() {
    const c = this.progress.crates().find((x) => x.id === this.focusCrate);
    const panel = this.body && this.body.querySelector('.hsm-contents');
    if (!c || !panel) return;
    for (const card of this.body.querySelectorAll('.hsm-cc')) {
      const on = card.dataset.crate === c.id;
      card.classList.toggle('hsm-cc--on', on);
      card.setAttribute('aria-pressed', String(on));
    }
    for (const tab of this.el.screen.querySelectorAll('.hsm-tab')) tab.dataset.navDown = `crate-${c.id}`;
    this._renderOpen(c);
    const tick = '<i class="hsm-own" aria-label="owned">' + TICK_SVG + '</i>';
    const rows = c.odds.slice().reverse().map((o) => {
      const items = c.prizes.filter((p) => p.rarity === o.rarity).map((p) => {
        const own = p.owned ? ' hsm-li--own' : '';
        if (p.kind === 'paint') return `<li class="hsm-li--paint${own}"><i ${chipAttrs(p.paintId)}></i>${esc(p.name)}${p.owned ? tick : ''}</li>`;
        if (p.kind === 'car') return `<li class="${own}${p.carId === this.wantCar ? ' hsm-li--want' : ''}">${esc(p.name)}${p.owned ? tick : ''}</li>`;
        return '<li class="hsm-li--paint"><i class="hsm-ri hsm-ri--boost" aria-hidden="true">2x</i>2x cash, 10 min</li>';
      }).join('');
      const dup = c.kind === 'car' ? `<p class="hsm-pool__dup">Already owned pays <b>${money(o.dup)}</b></p>` : '';
      return `<section class="hsm-pool" style="--rc:${o.color}"><h4><span>${esc(o.name)}</span><b>${pct(o.chance)}</b></h4><ul>${items}</ul>${dup}</section>`;
    }).join('');
    const items = this._winnable(c);
    const owned = items.filter((p) => p.owned).length;
    const what = c.kind === 'car' ? 'car' : 'paint';
    const chance = this._newChance(c);
    const sum = owned === items.length
      ? `You own all ${items.length} ${what}s in it`
      : `<b>${chance > 0 && chance < 0.0005 ? 'Under 0.1%' : pct(chance)}</b> chance of a new ${what}${DOT}${owned} of ${items.length} owned`;
    const fine = c.kind === 'car'
      ? 'Every car of a rarity is as likely as the next. Win one you already own and you get the cash on its row instead.'
      : `Every paint of a rarity is as likely as the next. Win one you already own and you get ${money(c.paintDup)} instead. The 2x boost adds 10 minutes.`;
    // Opened from the garage for one car: its own chance in this crate.
    const wanted = c.kind === 'car' && c.prizes.find((p) => p.carId === this.wantCar);
    let want = '';
    if (wanted) {
      const o = c.odds.find((x) => x.rarity === wanted.rarity);
      const n = c.prizes.filter((p) => p.rarity === wanted.rarity).length;
      want = `<p class="hsm-want" style="--rc:${RARITIES[wanted.rarity].color}"><b>${esc(wanted.name)}</b>${DOT}${esc(RARITIES[wanted.rarity].name)}${DOT}`
        + (o ? `<b>${pct(o.chance / n)}</b> a roll in this crate` : 'not in this crate') + '</p>';
    }
    panel.innerHTML = `<header class="hsm-xd"><h3 class="hsm-xd__name">${esc(c.short)} <span>${c.kind === 'car' ? 'car' : 'paint'} crate</span></h3><p class="hsm-xd__sum">${sum}</p></header>
      ${want}<div class="hsm-pools">${rows}</div><p class="hsm-fine">${fine}</p>`;
    const chip = panel.querySelector('.hsm-li--want');
    const pools = panel.querySelector('.hsm-pools');
    this._fitPools();
    if (chip && pools.scrollHeight > pools.clientHeight) pools.scrollTop = chip.offsetTop - pools.offsetTop - pools.clientHeight / 3;
    this._stageBrowse(c);
  }

  // The details' prizes fade at the foot only when they run past the panel (and scroll).
  _fitPools() {
    const pools = this.body && this.body.querySelector('.hsm-contents .hsm-pools');
    if (!pools) return;
    pools.classList.remove('hsm-pools--more');
    pools.classList.toggle('hsm-pools--more', pools.scrollHeight > pools.clientHeight + 4);
  }

  _openCrate(id) {
    if (!this.crate || this.crate.phase === 'spin') return;
    const info = this.progress.crates().find((c) => c.id === id);
    if (!info) return;
    if (!info.canAfford) {
      this._sound('deny');
      const btn = this.el.screen.querySelector('[data-act="open"], [data-act="again"]');
      if (btn && !REDUCED.matches) btn.animate([{ transform: 'translateX(0)' }, { transform: 'translateX(-4%)' }, { transform: 'translateX(4%)' }, { transform: 'translateX(0)' }], { duration: 240 });
      return;
    }
    const cashBefore = this.save.cash;
    const roll = this.progress.rollCrate(id);
    if (!roll || !roll.ok) { this._sound('deny'); return; }
    this._sound('buy');
    this.focusCrate = id;
    // The header shows what was paid now, and what was won at the reveal.
    this._renderCash(roll.usedFree ? cashBefore : cashBefore - info.price);
    this.crate = { phase: 'spin', id, roll, info, jitter: (Math.random() - 0.5) * 0.56 };
    this._startSpin();
  }

  _prizeCard(p) {
    const r = RARITIES[p.rarity] || RARITIES[0];
    let art, label;
    if (p.kind === 'paint') {
      art = `<i ${chipAttrs(p.paintId, 'hsm-sw--big')}></i>`;
      label = `<b>${esc(p.name)}</b><small>${esc(paintKind(p.paintId))}</small>`;
    } else if (p.kind === 'car') {
      art = p.carId ? carArt(p.carId) : CAR_SVG;
      label = `<b>${esc(p.name)}</b><small>${esc(p.detail || 'Car')}</small>`;
    } else {
      art = '<span class="hsm-pc__big">2x</span>';
      label = '<b>2x Cash</b><small>10 min of driving</small>';
    }
    return `<div class="hsm-pc hsm-pc--${p.kind}" style="--rc:${r.color}"><div class="hsm-pc__art">${art}</div><div class="hsm-pc__lab">${label}</div><span class="hsm-pc__r">${esc(r.name)}</span></div>`;
  }

  _startSpin() {
    const st = this.crate;
    const { roll } = st;
    if (this.staged) {
      this._stopCycle();
      // the prize goes on the table now, out of sight in the crate, so a car has the reel's time to load
      if (roll.item.kind === 'car' || roll.item.kind === 'paint') this._previewPrize(roll.item); else this._restorePreview();
      this._stage('load', { kind: st.info.kind, ...this._crateWords(st.info) });
    }
    const s = this.el.screen;
    s.classList.add('hsm-screen--spin');
    s.classList.remove('hsm-screen--reveal');
    const oldFx = s.querySelector('.hsm-edge');
    if (oldFx) oldFx.remove();
    this._crateListAway(true);
    const reel = this.body.querySelector('.hsm-reel');
    reel.innerHTML = `<div class="hsm-reel__win"><div class="hsm-reel__strip">${roll.reel.map((p) => this._prizeCard(p)).join('')}</div></div>
      <i class="hsm-reel__ptr hsm-reel__ptr--t"></i><i class="hsm-reel__ptr hsm-reel__ptr--b"></i><i class="hsm-reel__line"></i>
      <span class="hsm-reel__skip">Enter or click to skip</span>`;
    reel.style.setProperty('--rc', (RARITIES[roll.item.rarity] || RARITIES[0]).color);
    this.body.querySelector('.hsm-reveal').innerHTML = '';
    if (s.contains(document.activeElement)) document.activeElement.blur();

    st.strip = reel.querySelector('.hsm-reel__strip');
    st.win = reel.querySelector('.hsm-reel__win');
    st.cards = [...st.strip.children];
    this._measureReel();
    const reduced = REDUCED.matches;
    const from = reduced ? Math.max(0, roll.index - 3) : 2;
    st.startX = st.center - (st.left[from] + st.width / 2);
    st.endX = this._endX();
    st.dur = reduced ? SPIN_REDUCED_MS : SPIN_MS;
    st.under = -1;
    st.lastPreview = 0;
    st.t0 = performance.now();
    st.strip.style.transform = `translate3d(${st.startX}px,0,0)`;
    const frame = (now) => {
      if (this.crate !== st || st.phase !== 'spin') return;
      const t = Math.min(1, (now - st.t0) / st.dur);
      // Quick off the mark, a long slow crawl onto the prize.
      const e = reduced ? 1 - Math.pow(1 - t, 3) : 1 - Math.pow(1 - t, 4.2);
      const x = st.startX + (st.endX - st.startX) * e;
      st.strip.style.transform = `translate3d(${x.toFixed(2)}px,0,0)`;
      st.t = t;
      if (this.staged) this._stage('light', { id: t > 0.62 ? 'amber' : 'red' });
      this._underPointer(x, now);
      if (t >= 1) { this._reveal(); return; }
      st.raf = requestAnimationFrame(frame);
    };
    st.raf = requestAnimationFrame(frame);
  }

  // Card positions come from the layout, so the stop is exact at any size.
  _measureReel() {
    const st = this.crate;
    st.center = st.win.clientWidth / 2;
    st.left = st.cards.map((c) => c.offsetLeft);
    st.width = st.cards[0].offsetWidth;
  }

  _endX() {
    const st = this.crate;
    const i = st.roll.index;
    return st.center - (st.left[i] + st.width / 2 + st.jitter * st.width);
  }

  _placeReel(resized) {
    const st = this.crate;
    if (!st || !st.strip) return;
    if (st.phase === 'spin' && resized) { this._reveal(); return; }
    if (st.phase !== 'reveal') return;
    this._measureReel();
    st.endX = this._endX();
    st.strip.style.transform = `translate3d(${st.endX}px,0,0)`;
  }

  _underPointer(x, now) {
    const st = this.crate;
    const at = st.center - x;
    let i = Math.max(0, st.under);
    while (i < st.left.length - 1 && st.left[i + 1] <= at) i++;
    while (i > 0 && st.left[i] > at) i--;
    if (i === st.under) return;
    st.under = i;
    this._play('crate', { phase: 'tick' });
    const p = st.roll.reel[i];
    // on the stage the crate shivers in the card's colour instead, harder as the reel slows
    if (this.staged) { this._stage('stir', { color: (RARITIES[p.rarity] || RARITIES[0]).color, shaking: 0.25 + 0.75 * (st.t || 0) }); return; }
    if ((p.kind === 'car' || p.kind === 'paint') && now - st.lastPreview >= PREVIEW_GAP) {
      st.lastPreview = now;
      this._previewPrize(p);
    }
  }

  _previewPrize(p) {
    if (p.kind === 'car') {
      const car = CARS.find((c) => c.id === p.carId);
      if (car) this._preview(car.id, car.paint);
    } else if (p.kind === 'paint') {
      this._preview(this.save.carId, p.hex, p.finish);
    }
  }

  _stopSpin() {
    if (this.crate && this.crate.raf) cancelAnimationFrame(this.crate.raf);
  }

  _reveal() {
    const st = this.crate;
    if (!st || st.phase !== 'spin') return;
    this._stopSpin();
    st.phase = 'reveal';
    const { roll } = st;
    const item = roll.item;
    this._measureReel();
    st.endX = this._endX();
    st.strip.style.transform = `translate3d(${st.endX}px,0,0)`;
    st.under = roll.index;
    if (item.kind === 'car' || item.kind === 'paint') this._previewPrize(item);
    else this._restorePreview();

    const r = RARITIES[item.rarity] || RARITIES[0];
    this._play('crate', { phase: 'reveal', rarity: item.rarity });
    this._stage('burst', { color: r.color, rarity: item.rarity, top: item.kind === 'boost' ? '2x Cash' : item.name, under: r.name });
    const s = this.el.screen;
    s.classList.remove('hsm-screen--spin');
    s.classList.add('hsm-screen--reveal');
    s.dataset.rarity = item.rarity;
    st.cards.forEach((c, i) => c.classList.toggle('hsm-pc--won', i === roll.index));
    this._renderCash();

    const again = this.progress.crates().find((c) => c.id === st.id);
    const reasonAgain = again.canAfford ? (again.free > 0 ? 'Free roll' : money(again.price)) : `Need ${money(again.price - this.save.cash)} more`;
    const kind = item.kind === 'car' ? (item.bike ? 'New motorcycle' : 'New car') : item.kind === 'paint' ? 'New paint' : item.kind === 'boost' ? 'Cash boost' : 'Cash';
    // A new car ends on the car: Go to garage selects it and the showroom opens on it.
    const newCar = item.kind === 'car' && roll.result.isNew;
    const newPaint = item.kind === 'paint' && roll.result.isNew;
    const driven = (CARS.find((c) => c.id === this.save.carId) || CARS[0]).name;
    const lead = newCar
      ? `<button class="hsm-btn hsm-btn--go" data-hsm-nav data-k="garage" data-act="garage" data-car-id="${esc(item.carId)}" data-hsm-default>
            <span>Go to garage</span><span class="hsm-btn__sub">Drive the ${esc(item.name)}</span></button>`
      : newPaint
      ? `<button class="hsm-btn" data-hsm-nav data-k="usepaint" data-act="usepaint" data-paint-id="${esc(item.paintId)}">
            <span>Paint my car</span><span class="hsm-btn__sub">${esc(driven)}</span></button>`
      : '';
    const box = this.body.querySelector('.hsm-reveal');
    box.style.setProperty('--rc', r.color);
    if (r.grad) box.style.setProperty('--rg', `linear-gradient(100deg, ${r.grad.join(', ')})`);
    else box.style.removeProperty('--rg');
    box.innerHTML = `
      <div class="hsm-rv hsm-rv--r${item.rarity}">
        <span class="hsm-rv__rarity">${esc(r.name)}</span>
        <h3 class="hsm-rv__name">${esc(item.kind === 'boost' ? '2x Cash' : item.name)}</h3>
        <p class="hsm-rv__kind">${roll.result.duplicate ? (item.kind === 'car' ? 'Already in your garage' : 'Already in your paints') : kind}</p>
        <p class="hsm-rv__text">${roll.result.duplicate ? `${esc(item.name)} is already yours, so you get <b class="hsm-money">${money(roll.result.refund)}</b> instead.` : esc(this._resultLine(item, roll.result))}</p>
        <div class="hsm-rv__act">
          ${lead}
          <button class="hsm-btn${newCar ? '' : ' hsm-btn--go'}" data-hsm-nav data-k="again" data-act="again" aria-disabled="${again.canAfford ? 'false' : 'true'}"${again.canAfford && !newCar ? ' data-hsm-default' : ''}>
            <span>Open another</span><span class="hsm-btn__sub">${reasonAgain}</span></button>
          <button class="hsm-btn hsm-btn--quiet" data-hsm-nav data-k="tolist" data-act="tolist" ${again.canAfford || newCar ? '' : 'data-hsm-default'}><span>Back to crates</span></button>
        </div>
      </div>`;
    const reelEl = this.body.querySelector('.hsm-reel');
    reelEl.querySelector('.hsm-burst')?.remove();
    if (item.rarity >= 2 && !this.staged) {       // (the stage throws its own confetti)
      const prism = r.grad ? ` style="--rc2:${r.grad[1]};--rc3:${r.grad[2] || r.grad[0]}"` : '';
      reelEl.insertAdjacentHTML('afterbegin', `<div class="hsm-burst hsm-burst--r${item.rarity}"${prism} aria-hidden="true">${'<i></i>'.repeat(item.rarity >= 5 ? 9 : item.rarity >= 3 ? 6 : 3)}</div>`);
    }
    const fx = s.querySelector('.hsm-edge') || Object.assign(document.createElement('i'), { className: 'hsm-edge' });
    fx.style.setProperty('--rc', r.color);
    s.appendChild(fx);
    this._revealMotion(item.rarity, box, fx);
    this._focusDefault();
  }

  _resultLine(item, result) {
    if (result.duplicate || result.text !== item.name) return result.text;
    if (item.kind === 'car') return `Added to your garage, with its own upgrades to buy.`;
    if (item.kind === 'paint') return 'Added to your paints. Apply it to any car you own.';
    return result.text;
  }

  _revealMotion(rarity, box, fx) {
    const won = this.crate.cards[this.crate.roll.index];
    const big = rarity >= 3;
    if (REDUCED.matches) {
      box.firstElementChild.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200 });
      if (rarity >= 2) fx.animate([{ opacity: 0 }, { opacity: 0.9 }, { opacity: 0.45 }], { duration: 600, fill: 'forwards' });
      return;
    }
    won.animate([{ transform: 'scale(1)' }, { transform: `scale(${big ? 1.18 : 1.12})`, offset: 0.5 }, { transform: 'scale(1.08)' }],
      { duration: 260, easing: 'cubic-bezier(.2,.9,.3,1.2)', fill: 'forwards' });
    box.firstElementChild.animate([
      { opacity: 0, transform: `translateY(calc(var(--hsm-u) * 3)) skewX(-6deg) scale(${big ? 0.9 : 0.96})` },
      { opacity: 1, transform: 'none' }], { duration: big ? 260 : 220, easing: 'cubic-bezier(.2,.9,.25,1.1)', fill: 'backwards', delay: 60 });
    const name = box.querySelector('.hsm-rv__name');
    if (big) name.animate([{ transform: 'scale(1.3) skewX(-8deg)', opacity: 0 }, { transform: 'scale(0.98)', opacity: 1, offset: 0.6 }, { transform: 'scale(1)' }], { duration: 260, delay: 120, easing: 'ease-out', fill: 'backwards' });
    if (rarity >= 2) {
      fx.animate([{ opacity: 0 }, { opacity: 1, offset: 0.25 }, { opacity: rarity >= 3 ? 0.5 : 0.28 }], { duration: rarity >= 3 ? 900 : 600, fill: 'forwards' });
      const burst = this.body.querySelector('.hsm-burst');
      if (burst) {
        const n = burst.children.length;
        [...burst.children].forEach((ray, i) => {
          const a = (180 / n) * i;
          ray.animate(
            [{ transform: `rotate(${a}deg) scaleX(0.1)`, opacity: 0 }, { transform: `rotate(${a + 12}deg) scaleX(1)`, opacity: 1, offset: 0.25 }, { transform: `rotate(${a + 40}deg) scaleX(1.15)`, opacity: big ? 0.35 : 0 }],
            { duration: big ? 900 : 600, easing: 'ease-out', fill: 'forwards' });
        });
      }
    } else {
      fx.animate([{ opacity: 0 }, { opacity: 0 }], { duration: 1, fill: 'forwards' });
    }
  }

  // After a new car: drive it. Selecting it makes the garage open on it.
  _toGarage(carId) {
    if (!this.save.owns(carId)) return;
    this._sound('select');
    this.save.selectCar(carId);
    this.close();
  }

  // After a new paint: put it on the car being driven, then back to the garage.
  _usePaint(paintId) {
    const r = this.save.setPaint(this.save.carId, paintId);
    if (!r.ok) { this._sound('deny'); return; }
    this._sound('buy');
    this.close();
  }

  _backToCrateList() {
    if (!this.crate || this.crate.phase !== 'reveal') return;
    this._sound('back');
    this._restorePreview();
    const s = this.el.screen;
    s.classList.remove('hsm-screen--reveal', 'hsm-screen--spin');
    const fx = s.querySelector('.hsm-edge');
    if (fx) fx.remove();
    this.crate = { phase: 'browse' };
    const back = this.progress.crates().find((c) => c.id === this.focusCrate);
    if (back) this._stage('rest', this._crateWords(back));
    this._crateListAway(false);
    this.body.querySelector('.hsm-reel').innerHTML = '';
    this.body.querySelector('.hsm-reveal').innerHTML = '';
    this._renderCrates();
    const btn = s.querySelector('[data-act="open"]');
    if (btn) btn.focus({ preventScroll: true }); else this._focusDefault();
  }

  // Challenges ------------------------------------------------------------------

  _fmtMetric(metric, v) {
    const kmh = this.save.settings.units === 'kmh';
    switch (metric) {
      case 'distance': { const km = v / 1000; return { v: km < 10 ? km.toFixed(1) : num(km), u: 'km' }; }
      case 'topSpeed': return { v: num(v * (kmh ? MPS_TO_KMH : MPS_TO_MPH)), u: kmh ? 'km/h' : 'mph' };
      case 'drift': return { v: v < 10 ? (Math.floor(v * 10) / 10).toFixed(1) : num(Math.floor(v)), u: 's' };
      case 'bestMult': return { v: 'x' + Math.floor(v), u: '' };
      case 'streakCash': case 'earned': return { v: money(Math.floor(v)), u: '' };
      default: return { v: num(Math.floor(v)), u: '' };
    }
  }

  _challengeRow(c, fresh) {
    const a = this._fmtMetric(c.metric, c.value);
    const b = this._fmtMetric(c.metric, c.target);
    const pctDone = Math.round(c.fraction * 100);
    return `<li class="hsm-ch${c.done ? ' hsm-ch--done' : ''}${fresh ? ' hsm-ch--fresh' : ''}">
      <span class="hsm-ch__state" aria-hidden="true">${c.done ? TICK_SVG : `<b>${pctDone}<small>%</small></b>`}</span>
      <span class="hsm-ch__main">
        <span class="hsm-ch__title">${esc(c.title)}</span>
        <span class="hsm-ch__bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pctDone}" aria-label="${esc(c.title)}"><i style="transform:scaleX(${Math.max(0, c.fraction).toFixed(3)})"></i></span>
        <span class="hsm-ch__val">${c.done ? 'Done' : `${a.v} <span class="hsm-dim">/ ${b.v}${b.u ? ' ' + b.u : ''}</span>`}</span>
      </span>
      <span class="hsm-ch__rw">${rewardIcon(c.reward)}<span>${c.done ? '<small>Paid</small>' : ''}${esc(c.rewardText)}</span></span>
    </li>`;
  }

  _renderChallenges() {
    const ch = this.progress.challenges();
    const all = ch.daily.concat(ch.weekly);
    const done = all.filter((c) => c.done);
    const fresh = new Set(this.seenDone ? done.filter((c) => !this.seenDone.has(c.id)).map((c) => c.id) : []);
    this.seenDone = new Set(done.map((c) => c.id));
    const dDone = ch.daily.filter((c) => c.done).length;
    const wDone = ch.weekly.filter((c) => c.done).length;
    this.body.innerHTML = `
      <section class="hsm-panel hsm-chs hsm-chs--day hsm-in" aria-label="Daily challenges">
        <h3 class="hsm-h"><span>Daily</span><em>${dDone}/${ch.daily.length}</em></h3>
        <p class="hsm-reset">New set in <b data-timer="day">${duration(ch.dailyResetsIn)}</b></p>
        <ul class="hsm-chlist">${ch.daily.map((c) => this._challengeRow(c, fresh.has(c.id))).join('')}</ul>
      </section>
      <section class="hsm-panel hsm-chs hsm-chs--week hsm-in" aria-label="Weekly challenges">
        <h3 class="hsm-h"><span>Weekly</span><em>${wDone}/${ch.weekly.length}</em></h3>
        <p class="hsm-reset">New set in <b data-timer="week">${duration(ch.weeklyResetsIn)}</b></p>
        <ul class="hsm-chlist">${ch.weekly.map((c) => this._challengeRow(c, fresh.has(c.id))).join('')}</ul>
      </section>
      <p class="hsm-strip hsm-in">${TICK_SVG}<span>Rewards are paid automatically the moment a challenge is done.</span></p>`;
    this.chTimers = { day: Date.now() + ch.dailyResetsIn, week: Date.now() + ch.weeklyResetsIn };
    if (fresh.size) {
      this._play('challenge', {});
      if (!REDUCED.matches) {
        for (const n of this.body.querySelectorAll('.hsm-ch--fresh')) {
          n.animate([{ transform: 'translateX(-3%) skewX(-6deg)', opacity: 0.4 }, { transform: 'none', opacity: 1 }], { duration: 260, delay: 200, easing: 'cubic-bezier(.2,.9,.3,1.1)', fill: 'backwards' });
        }
      }
    }
  }

  _tickTimers() {
    if (this.screen === 'challenges') {
      const ch = this.progress.challenges();
      const d = this.body.querySelector('[data-timer="day"]');
      const w = this.body.querySelector('[data-timer="week"]');
      if (d) d.textContent = duration(ch.dailyResetsIn);
      if (w) w.textContent = duration(ch.weeklyResetsIn);
    } else if (this.screen === 'login') {
      const n = this.body.querySelector('[data-timer="next"]');
      if (n) n.textContent = duration(this.progress.login().nextIn);
    }
  }

  // Daily login -----------------------------------------------------------------

  // The Daily screen: the claim on the right, the seven days under it as a road trip (trip.js). at: the
  // days to draw the car at, when it is about to drive on from there.
  _renderLogin(at) {
    const L = this.progress.login();
    const got = this.loginResult;
    const today = L.rewards.find((r) => r.today) || L.rewards[0];
    const next = L.rewards[L.day % L.rewards.length];
    // the crate claimed today, if it is still to be opened
    const roll = !L.canClaim && today.reward.roll && (this.progress.d.freeRolls[today.reward.roll] || 0) > 0 ? today.reward.roll : null;
    const crateKind = roll ? (CRATES.find((c) => c.id === roll) || {}).kind : null;
    let action;
    if (L.canClaim) {
      action = `<p class="hsm-claim__lead">Day ${L.day} of ${L.rewards.length}</p>
        <h3 class="hsm-claim__big">${esc(today.text)}</h3>
        <button class="hsm-btn hsm-btn--go hsm-btn--wide" data-hsm-nav data-k="claim" data-act="claim" data-hsm-default><span>Claim</span><span class="hsm-btn__sub">Day ${L.day} reward</span></button>`;
    } else {
      action = `<p class="hsm-claim__lead">${got ? 'You received' : 'Collected today'}</p>
        <h3 class="hsm-claim__big">${esc(got ? got.text : today.text)}</h3>
        ${roll ? `<button class="hsm-btn hsm-btn--go hsm-btn--wide" data-hsm-nav data-k="tocrate" data-act="tocrate" data-kind="${crateKind}" data-hsm-default><span>Open your crate</span><span class="hsm-btn__sub">${esc(crateName(roll))}</span></button>` : ''}
        <p class="hsm-claim__next">Tomorrow: <b>${esc(next.text)}</b></p>
        <p class="hsm-claim__next">Next reward in <b data-timer="next">${duration(L.nextIn)}</b></p>`;
    }
    const car = this.onCarShot();
    this.body.innerHTML = `
      <div class="hsm-claim hsm-panel hsm-in${got ? ' hsm-claim--got' : ''}" role="status">${action}</div>
      ${tripHtml(L, { car, at: at == null ? tripReached(L) : at, reduced: REDUCED.matches })}`;
    if (!this.el.screen.contains(document.activeElement)) this._focusDefault();
  }

  // The car drives on to the sign just claimed (skipped with reduced motion).
  _driveTrip() {
    const lane = this.body && this.body.querySelector('.hsm-trip__lane');
    if (!lane) return;
    const L = this.progress.login();
    const to = tripAcross(tripReached(L), L.rewards.length).toFixed(4);
    if (REDUCED.matches) { lane.style.setProperty('--x', to); return; }
    void lane.offsetWidth;                 // (the old place is laid out before the new one is set)
    lane.classList.add('hsm-trip__lane--go');
    lane.style.setProperty('--x', to);
    clearTimeout(this.tripTimer);
    this.tripTimer = setTimeout(() => lane.classList.remove('hsm-trip__lane--go'), TRIP.drive + 60);
  }

  _claim() {
    const before = tripReached(this.progress.login());
    const r = this.progress.claimLogin();
    if (!r.ok) { this._sound('deny'); return; }
    this.loginResult = r;
    this._sound('buy');
    this._renderLogin(before);
    this._driveTrip();
    this._renderCash();
    this.el.screen.querySelector('.hsm-back').focus({ preventScroll: true });
    if (!REDUCED.matches) {
      const big = this.body.querySelector('.hsm-claim__big');
      big.animate([{ transform: 'scale(1.3) skewX(-8deg)', opacity: 0 }, { transform: 'scale(0.98)', opacity: 1, offset: 0.6 }, { transform: 'scale(1)' }], { duration: 260, easing: 'ease-out' });
      const sign = this.body.querySelectorAll('.hsm-sign--done')[r.day - 1];
      if (sign) sign.querySelector('.hsm-sign__board').animate([{ transform: 'translateY(-8%) scale(1.06)' }, { transform: 'none' }], { duration: 320, delay: TRIP.drive - 120, easing: 'cubic-bezier(.2,.9,.3,1.2)', fill: 'backwards' });
    }
  }

  // Races -----------------------------------------------------------------------

  _raceInfo(race) {
    const car = CARS.find((c) => c.id === this.save.carId) || CARS[0];
    const at = CARS.indexOf(car);
    const rivals = [CARS[at], CARS[Math.max(0, at - 1)], CARS[Math.min(CARS.length - 1, at + 1)]].slice(0, race.rivals || 3);
    const mi = this.save.settings.units !== 'kmh';
    const len = race.laps ? `${race.laps} laps`
      : race.length < 1000
      ? (mi ? `${(race.length / 1609.344).toFixed(2)} mi` : `${race.length} m`)
      : (mi ? `${(race.length / 1609.344).toFixed(1)} mi` : `${(race.length / 1000).toFixed(race.length % 1000 ? 1 : 0)} km`);
    return { car, rivals, len };
  }

  _renderRaces() {
    if (!this.focusRace || !RACES.some((r) => r.id === this.focusRace)) this.focusRace = RACES[0].id;
    const { car } = this._raceInfo(RACES[0]);
    const cards = RACES.map((race, i) => {
      const info = this._raceInfo(race);
      return `<article class="hsm-race hsm-in${race.id === this.focusRace ? ' hsm-race--focus' : ''}" data-race-card="${race.id}">
        <header class="hsm-race__head"><h3>${esc(race.name)}</h3><span class="hsm-race__len">${info.len}</span></header>
        <div class="hsm-race__act">
          <button class="hsm-btn hsm-btn--go" data-hsm-nav data-k="race-${race.id}" data-race="${race.id}"${race.id === this.focusRace ? ' data-hsm-default' : ''}>
            <span>Choose difficulty</span><span class="hsm-btn__sub">${info.rivals.length === 1 ? '1 rival' : info.rivals.length + ' rivals'}</span></button>
          <button class="hsm-btn hsm-btn--players" data-hsm-nav data-k="players-${race.id}" data-act="players" data-players="${race.id}">
            <span>Host a lobby</span><span class="hsm-btn__sub">Race other players</span></button>
          <span class="hsm-race__win"><small>Win up to</small><b>${money(racePrize(race, RACE_DIFFICULTIES[2], 1, info.car))}</b></span>
        </div>
      </article>`;
    }).join('');
    this.body.innerHTML = `
      <aside class="hsm-panel hsm-racedetail hsm-in" aria-live="polite"></aside>
      <section class="hsm-races" aria-label="Races">${cards}</section>
      <p class="hsm-strip hsm-in">${CAR_SVG}<span>You race the <b>${esc(car.name)}</b>. Prizes scale with car value and rival difficulty.</span></p>`;
    this._renderRaceDetail();
  }

  _renderRaceDetail() {
    const race = RACES.find((r) => r.id === this.focusRace);
    const panel = this.body && this.body.querySelector('.hsm-racedetail');
    if (!race || !panel) return;
    for (const card of this.body.querySelectorAll('.hsm-race')) card.classList.toggle('hsm-race--focus', card.dataset.raceCard === race.id);
    const info = this._raceInfo(race);

    panel.innerHTML = `
      <header class="hsm-race__head"><h3>${esc(race.name)}</h3><span class="hsm-race__len">${info.len}</span></header>
      <p class="hsm-race__blurb">${esc(race.blurb)}</p>
      <h4 class="hsm-h"><span>Win by difficulty</span></h4>
      <ol class="hsm-purse">${RACE_DIFFICULTIES.map(d => `<li><span>${esc(d.name)}</span><b>${money(racePrize(race, d, 1, info.car))}</b></li>`).join('')}</ol>
      <div class="hsm-rivals"><h4 class="hsm-h"><span>${info.rivals.length === 1 ? 'Rival' : 'Rivals'}</span></h4><ul>${info.rivals.map((r) => `<li>${CAR_SVG}<span>${esc(r.name)}</span></li>`).join('')}</ul></div>
      <p class="hsm-fine">${race.traffic === false ? 'Empty road: no traffic.' : 'Live traffic on the road.'}</p>`;
  }

  _renderRaceDifficulty() {
    const race = RACES.find(r => r.id === this.selectedRace);
    this.el.screen.querySelector('#hsm-title').textContent = race.name;
    const { car, rivals } = this._raceInfo(race);
    const places = ['1st', '2nd', '3rd', '4th'].slice(0, rivals.length + 1);
    this.body.innerHTML = `<section class="hsm-races hsm-in" aria-label="Race difficulty">
      ${RACE_DIFFICULTIES.map(d => `<article class="hsm-race">
        <button class="hsm-btn hsm-btn--go" data-hsm-nav data-k="skill-${d.id}" data-race-skill="${d.id}" ${d.id === 'easy' ? 'data-hsm-default' : ''}>
          <span>${esc(d.name)}</span><span class="hsm-btn__sub">Start race</span>
        </button><ol class="hsm-purse">${places.map((place, i) => `<li><span>${place}</span><b>${money(racePrize(race, d, i + 1, car))}</b></li>`).join('')}</ol>
      </article>`).join('')}
    </section>`;
  }

  _back() {
    this._sound('back');
    if (this.screen === 'lobby') this._leaveLobby();      // backing out of the lobby screen leaves the lobby
    else if (this.screen === 'modes' && this.modePanel) this._closePanel();
    else if (this.screen === 'boards' && this.boardsBack) { this.modeReturn = this.boardsBack; this.boardsBack = null; this._open('modes'); }
    else if (this.screen === 'raceDifficulty') {
      if (this.raceBack === 'modes') this.modeReturn = this.raceReturn;   // back to the tile, its panel open again
      this._open(this.raceBack);
    } else this.close();
  }

  _startRace(id, difficulty) {
    if (!difficulty) {
      this.selectedRace = id;
      this.raceBack = this.screen;
      if (this.screen === 'modes') this.raceReturn = { tile: this.modePanel || id, panel: this.modePanel };
      this._open('raceDifficulty');
      return;
    }
    this._sound('select');
    this.close();
    this.onRace(id, difficulty);
  }

  // Play: choose a mode -----------------------------------------------------------

  // Four big cards (MODES), two by two. A card is one button with its type over it; picking
  // it opens its options in the panel (_openPanel).
  _renderModes() {
    const ret = this.modeReturn;
    this.modeReturn = null;
    this.modePanel = null;
    const def = (ret && ret.tile) || this._defaultTile();
    const cards = MODES.filter((m) => !m.lobby || this.lobby);
    this.body.innerHTML = `<div class="hsm-cards hsm-cards--${cards.length}">${cards.map((m) => this._tileHtml(m.id, m.id === def)).join('')}</div><div class="hsm-mp-slot"></div>`;
    if (ret && ret.panel) this._openPanel(ret.panel, true);
    this._askHighway();
    this._askLobbies();
  }

  // The card focused when the screen opens: the one of what was played last, so Enter twice repeats it.
  _defaultTile() { return pickOf(this.lastMode)[0]; }

  // What a card is ('highway', 'lobbies', 'races', 'trials'), or null. The Time Trials card carries
  // the track chosen in its panel: its picture (hero) and this car's tier.
  _tile(id) {
    const m = MODES.find((x) => x.id === id);
    if (!m || (m.lobby && !this.lobby)) return null;
    const t = { id, mode: m, name: m.name, line: m.line, tag: m.tag, art: `${MODE_ART}${m.art || m.id}.webp?v=${MODE_ART_V}`, k: `mode-${m.id}` };
    if (m.opts === 'trial') {
      const saved = trialRoute(this.modeTrial), track = trialTrack(this.panelTrack) || (saved && trialTrack(saved.track)) || TRIAL_TRACKS[0];
      Object.assign(t, { track, tier: this._tier(), hero: `${TRACK_ART}${track.id}.webp?v=${TRACK_ART_V}` });
    }
    return t;
  }

  _tier() { const car = CARS.find((c) => c.id === this.save.carId); return car ? car.tier : 'Street'; }

  // This car tier's medal on each route of a track (trialdata.js store).
  _trackRanks(track, store = loadStore()) {
    const tier = this._tier();
    return { tier, ranks: track.routes.map((r) => { const e = entryFor(store, r.id, tier); return e ? e.medal | 0 : 0; }) };
  }

  _pipsHtml(ranks) { return `<span class="hsm-pips">${ranks.map((r) => `<i class="hsm-pip${r ? ' hsm-pip--' + TT_MEDALS[r - 1].id : ''}"></i>`).join('')}</span>`; }

  _tileHtml(id, def) {
    const t = this._tile(id);
    const badge = this._tileBadge(t);
    const label = `${t.name}: ${t.line}${badge.text ? `. ${badge.text}` : ''}`;
    return `<article class="hsm-tile hsm-tile--${t.id} hsm-in" data-tile="${id}">
        <img class="hsm-tile__art" src="${t.art}" alt="" decoding="async" draggable="false" onload="this.classList.add('hsm-tile__art--on')" onerror="this.remove()">
        <button class="hsm-tile__go" data-hsm-nav data-k="${t.k}" data-act="mode" data-tile="${id}" aria-label="${esc(label)}"${def ? ' data-hsm-default' : ''}></button>
        ${t.tag ? `<span class="hsm-tile__tag" aria-hidden="true">${esc(t.tag)}</span>` : ''}
        <div class="hsm-tile__txt" aria-hidden="true">
          <h3 class="hsm-tile__name">${esc(t.name)}</h3>
          <p class="hsm-tile__line">${esc(t.line)}</p>
        </div>
        <span class="hsm-tile__badge" aria-hidden="true">${badge.html}</span>
      </article>`;
  }

  // The one small readout a card carries: players on the highway, lobbies open, medals won.
  _tileBadge(t) {
    // how many are on the shared highway now (online.js checkServer; nothing when it does not answer)
    if (t.id === 'highway' && this.onHighway) {
      const n = this.onHighway, text = n === 1 ? '1 player online' : `${num(n)} players online`;
      return { html: `<span class="hsm-diffchip"><b>${num(n)}</b> online</span>`, text };
    }
    // how many public lobbies are open to join (lobby.list())
    const open = t.id === 'lobbies' && this.lobbies ? this.lobbies.filter((l) => !l.race && l.players < l.seats).length : 0;
    if (open) return { html: `<span class="hsm-diffchip"><b>${num(open)}</b> open</span>`, text: open === 1 ? '1 public lobby open' : `${num(open)} public lobbies open` };
    // this car tier's medals, one at most per route
    if (t.id === 'trials') {
      const store = loadStore();
      let got = 0, all = 0;
      for (const track of TRIAL_TRACKS) { const { ranks } = this._trackRanks(track, store); all += ranks.length; got += ranks.filter((r) => r > 0).length; }
      if (got) return { html: `<span class="hsm-diffchip"><b>${got}/${all}</b> medals</span>`, text: `${t.tier} class medals on ${got} of ${all} routes` };
    }
    return { html: '', text: '' };
  }

  // Put a card's readout up to date (an answer came in).
  _setBadge(id) {
    const tile = this.screen === 'modes' && this.body && this.body.querySelector(`.hsm-tile[data-tile="${id}"]`);
    const t = tile && this._tile(id);
    if (!t) return;
    const badge = this._tileBadge(t);
    tile.querySelector('.hsm-tile__badge').innerHTML = badge.html;
    tile.querySelector('.hsm-tile__go').setAttribute('aria-label', `${t.name}: ${t.line}${badge.text ? `. ${badge.text}` : ''}`);
  }

  // A card picked: its options panel.
  _pickTile(id) { if (this._tile(id)) this._openPanel(id); }

  // The options panel: over the right of the cards (the whole body on a phone), the cards
  // stepped aside (inert) until Esc, Back or a click outside closes it. Focus starts on the
  // current choice: arrows change it (the choice follows focus), Enter plays.
  _openPanel(id, quiet = false) {
    const m = MODES.find((x) => x.id === id);
    if (!m || !this._tile(id)) return;
    // Time Trials: the route played last and its track (back from the boards: as it was left)
    if (m.opts === 'trial' && (!quiet || !trialRoute(this.panelRoute))) {
      const saved = trialRoute(this.modeTrial) || trialRoute(DEFAULT_ROUTE);
      this.panelTrack = saved.track; this.panelRoute = saved.id;
    }
    const t = this._tile(id);
    this.modePanel = id;
    if (t.track) this._fetchWorld();
    this.body.querySelector('.hsm-cards').inert = true;
    this.el.screen.classList.add('hsm-screen--panel');
    const slot = this.body.querySelector('.hsm-mp-slot');
    slot.innerHTML = this._panelHtml(t);
    this._okText();
    this._stopLobbies();
    if (m.opts === 'lobby' && this.lobbyTab === 'join') { this._askLobbies(); this.lobbyTimer = setInterval(() => this._askLobbies(), LOBBY_LIST_MS); }
    if (!quiet) {
      this._sound('select');
      if (!REDUCED.matches) slot.firstElementChild.animate([{ opacity: 0, transform: 'translateX(calc(var(--hsm-u) * 4))' }, { opacity: 1, transform: 'none' }], { duration: 220, easing: 'cubic-bezier(.2,.8,.2,1)' });
      this._focusDefault();
    }
  }

  // The footer's word for Enter: Select on the cards, else what the panel's button does.
  _okText() {
    const ok = this.el.screen.querySelector('.hsm-keys__ok');
    if (!ok) return;
    const t = this.modePanel && this._tile(this.modePanel);
    ok.textContent = !t ? 'Select' : t.mode.opts === 'lobby' ? (this.lobbyTab === 'join' ? 'Join' : 'Host') : 'Play';
  }

  _closePanel() {
    const id = this.modePanel;
    this.modePanel = null;
    this._stopLobbies();
    this.body.querySelector('.hsm-mp-slot').innerHTML = '';
    this.body.querySelector('.hsm-cards').inert = false;
    this.el.screen.classList.remove('hsm-screen--panel');
    this._okText();
    const t = this._tile(id), back = t && this._navNodes().find((n) => n.dataset.k === t.k);
    if (back) back.focus({ preventScroll: true }); else this._focusDefault();
  }

  _panelHtml(t) {
    let body, foot;
    if (t.mode.opts === 'lobby') {
      const l = this._lobbyHalf();
      body = `${this._lobbyTabsHtml()}<div class="hsm-mp__lob">${l.body}</div>`;
      foot = l.foot;
    } else {
      body = `${t.track ? this._tracksHtml(t) : ''}
          <div class="hsm-mp__opts">${this._optsHtml(this._panelOpts(t))}</div>
          <div class="hsm-mp__more">${this._panelMore(t)}</div>`;
      foot = `<button class="hsm-play" data-hsm-nav data-k="mp-play" data-act="panelplay"><span class="hsm-play__go">Play</span><span class="hsm-play__sub">${this._playSub(t)}</span></button>`;
    }
    return `<aside class="hsm-mp hsm-mp--${t.id}" role="group" aria-labelledby="hsm-mp-name">
        <div class="hsm-mp__hero">
          <img class="hsm-mp__art" src="${t.hero || t.art}" alt="" decoding="async" draggable="false" onerror="this.remove()">
          <div class="hsm-mp__title">
            ${t.track ? `<p class="hsm-mp__k">${esc(t.name)}${DOT}${esc(t.tier)} class</p>` : ''}
            <h3 class="hsm-mp__name" id="hsm-mp-name">${esc(t.track ? t.track.name : t.name)}</h3>
          </div>
        </div>
        <div class="hsm-mp__body">
          <p class="hsm-mp__about">${esc(t.track ? t.track.blurb + '.' : t.mode.about)}</p>
          ${body}
        </div>
        <div class="hsm-mp__foot">${foot}</div>
      </aside>`;
  }

  // The Time Trials panel's tracks, two by two, each with a pip per route (this tier's medal there).
  _tracksHtml(t) {
    const store = loadStore();
    return `<h4 class="hsm-h hsm-mp__h"><span>Track</span></h4>
          <div class="hsm-opts hsm-opts--two hsm-trks" role="radiogroup" aria-label="Track">${TRIAL_TRACKS.map((tr) => {
      const on = tr.id === t.track.id, { ranks } = this._trackRanks(tr, store), got = ranks.filter((r) => r > 0).length;
      return `<button class="hsm-opt hsm-trk${on ? ' hsm-opt--on' : ''}" role="radio" aria-checked="${on}" data-hsm-nav data-k="trk-${tr.id}" data-act="tt-track" data-opt="${tr.id}"
              aria-label="${esc(`${tr.name}: ${got ? `medals on ${got} of ${ranks.length} routes` : 'no medals yet'}`)}"><span class="hsm-opt__txt"><b>${esc(tr.name)}</b></span>${this._pipsHtml(ranks)}</button>`;
    }).join('')}</div>`;
  }

  // The panel's one choice: { title, cur, list: [{ id, name, sub, k, v }] }.
  _panelOpts(t) {
    if (t.track) {
      const mi = this.save.settings.units !== 'kmh', store = loadStore();
      return { title: 'Route', cur: this.panelRoute, list: t.track.routes.map((r) => {
        const km = routeKm({ ...r, track: t.track.id }), e = entryFor(store, r.id, t.tier), rank = e ? e.medal | 0 : 0;
        return { id: r.id, name: r.name, sub: `${mi ? `${(km * 0.621371).toFixed(1)} mi` : `${km.toFixed(1)} km`}${DOT}${r.laps ? `${r.laps} lap${r.laps === 1 ? '' : 's'}` : `${r.cps.length} checkpoints`}`,
          k: rank ? TT_MEDALS[rank - 1].name : 'Best', v: e && e.best > 0 ? ttTime(e.best) : '—', medal: rank ? TT_MEDALS[rank - 1].id : null };
      }) };
    }
    if (t.mode.opts === 'race') {
      return { title: 'Race', cur: this.modeRace, list: PANEL_RACES.map((race) => {
        const info = this._raceInfo(race);
        return { id: race.id, name: race.name, sub: `${info.len}${DOT}${info.rivals.length === 1 ? '1 rival' : info.rivals.length + ' rivals'}`, k: 'Win up to', v: money(racePrize(race, RACE_DIFFICULTIES[2], 1, info.car)) };
      }) };
    }
    if (t.mode.opts === 'highway') {
      const n = this.onHighway | 0;
      return { title: 'Drive', cur: this.highwayPick === 'free' ? 'free' : 'shared', list: [
        { id: 'shared', name: 'Shared highway', sub: 'Heat Run and Bounty with everyone', k: n ? 'Online' : '', v: n ? num(n) : '' },
        { id: 'free', name: 'Free drive', sub: 'Alone. No timer, no police', k: '', v: '' },
      ] };
    }
    return { title: '', cur: null, list: [] };
  }

  _optsHtml(o) {
    return o.list.length ? `<h4 class="hsm-h hsm-mp__h"><span>${o.title}</span></h4>
          <div class="hsm-opts" role="radiogroup" aria-label="${o.title}">${o.list.map((x) => this._optHtml(x, x.id === o.cur)).join('')}</div>` : '';
  }

  // One choice: a radio row (name and line left, its figure right). sub is HTML.
  _optHtml(o, on) {
    return `<button class="hsm-opt${on ? ' hsm-opt--on' : ''}${o.hot ? ' hsm-opt--hot' : ''}" role="radio" aria-checked="${on}" data-hsm-nav data-k="opt-${o.id}" data-act="opt" data-opt="${o.id}"${on ? ' data-hsm-default' : ''}>
        <span class="hsm-opt__txt"><b>${esc(o.name)}</b><small>${o.sub}</small></span>
        ${o.k || o.v ? `<span class="hsm-opt__v${o.medal ? ' hsm-opt__v--' + o.medal : ''}"><small>${esc(o.k)}</small><b>${esc(o.v)}</b></span>` : ''}
      </button>`;
  }

  // Under the choice: a route's medal ladder and its ghost; for a race, what comes next.
  _panelMore(t) {
    if (t.track) {
      const store = loadStore(), e = entryFor(store, this.panelRoute, t.tier), rank = e ? e.medal | 0 : 0, times = medalTimes(this.panelRoute, t.tier);
      const ladder = TT_MEDALS.map((md, i) => `<li class="hsm-ttm hsm-ttm--${md.id}${rank > i ? ' hsm-ttm--got' : ''}"><span>${esc(md.name)}</span><b>${times ? ttTime(times[i]) : '—'}</b></li>`).join('');
      const ghost = !(e && e.best > 0) ? 'Set a time and your best run races you as a ghost.'
        : store.ghost === false ? `Best ${ttTime(e.best)}. Ghost is off in the settings.`
        : e.gh ? `Best ${ttTime(e.best)}. Your ghost races you.` : `Best ${ttTime(e.best)}.`;
      return `<h4 class="hsm-h hsm-mp__h"><span>Medals</span><em>Pay once</em></h4><ol class="hsm-purse hsm-mp__ladder">${ladder}</ol><p class="hsm-mp__note">${esc(ghost)}</p>${this._panelWorld(t)}`;
    }
    if (t.mode.opts === 'race') return `<p class="hsm-mp__note">You race the <b>${esc(this._raceInfo(ROAD_RACES[0]).car.name)}</b>. Next, pick the rivals’ skill.</p>`;
    return '';
  }

  // A track panel's line to the online board of the chosen route and this car's tier: the player's
  // world rank there (or the sign-in prompt), and the way into the Leaderboards screen.
  _panelWorld(t) {
    if (!this.boards) return '';
    return `<button class="hsm-mp__lb" data-hsm-nav data-k="mp-lb" data-act="lb-open" data-board="${trialBoard(this.panelRoute, t.tier)}">
        <span class="hsm-mp__lb-txt"><small>World board${DOT}${esc(t.tier)} class</small><b class="hsm-mp__lb-v">${esc(this._worldText(t))}</b></span>
        <span class="hsm-mp__lb-go">Leaderboard</span>
      </button>`;
  }

  _worldText(t) {
    if (!this.boards.signedIn) return 'Sign in / Sign up to save your times';
    const mine = this.boards.mineNow();
    if (!mine) return 'Your rank…';
    const m = mine[trialBoard(this.panelRoute, t.tier)];
    return m && m.rank ? `You are #${num(m.rank)} of ${num(m.of)}` : 'Not on the world board yet';
  }

  // Ask for the player's ranks, then put them in the open Time Trials panel.
  _fetchWorld() {
    if (!this.boards || !this.boards.signedIn) return;
    this.boards.mine().then(() => {
      const t = this.screen === 'modes' && this.modePanel ? this._tile(this.modePanel) : null;
      const v = t && t.track && this.body.querySelector('.hsm-mp__lb-v');
      if (v) v.textContent = this._worldText(t);
    }, () => {});
  }

  _playSub(t) {
    if (t.track) { const r = trialRoute(this.panelRoute); return esc(r ? r.name : ''); }
    if (t.mode.opts === 'highway') return this.highwayPick === 'free' ? 'Free drive' : 'Shared highway';
    const r = RACES.find((x) => x.id === this.modeRace) || ROAD_RACES[0];
    return `${esc(r.name)}${DOT}then rivals`;
  }

  // Pick a choice in the open panel, then redraw what depends on it in place (the picture
  // stays put): the choice rows, the medals and PLAY's line.
  _pickOpt(value) {
    const t = this._tile(this.modePanel);
    if (!t) return;
    const o = this._panelOpts(t);
    if (!o.list.some((x) => x.id === value)) return;
    if (value === o.cur) return;
    if (t.track) this.panelRoute = value;
    else if (t.mode.opts === 'race') this.modeRace = value;
    else if (t.mode.opts === 'highway') this.highwayPick = value;
    const p = this.body.querySelector('.hsm-mp');
    if (!p) return;
    for (const b of p.querySelectorAll('.hsm-opt[data-act="opt"]')) {
      const on = b.dataset.opt === value;
      b.classList.toggle('hsm-opt--on', on);
      b.setAttribute('aria-checked', String(on));
      b.toggleAttribute('data-hsm-default', on);
    }
    p.querySelector('.hsm-mp__more').innerHTML = this._panelMore(t);
    p.querySelector('.hsm-play__sub').innerHTML = this._playSub(t);
  }

  // A track picked in the Time Trials panel: the route last played on it (else its main one),
  // its picture and its routes, redrawn in place.
  _pickTrack(id) {
    const track = trialTrack(id);
    if (!track || this.modePanel !== 'trials' || id === this.panelTrack) return;
    this.panelTrack = id;
    this.panelRoute = track.routes.some((r) => r.id === this.modeTrial) ? this.modeTrial : mainRoute(track).id;
    const t = this._tile('trials'), p = this.body.querySelector('.hsm-mp');
    if (!t || !p) return;
    for (const b of p.querySelectorAll('.hsm-trk')) {
      const on = b.dataset.opt === id;
      b.classList.toggle('hsm-opt--on', on);
      b.setAttribute('aria-checked', String(on));
    }
    const art = p.querySelector('.hsm-mp__art');
    if (art) art.src = t.hero;
    p.querySelector('.hsm-mp__name').textContent = track.name;
    p.querySelector('.hsm-mp__about').textContent = track.blurb + '.';
    p.querySelector('.hsm-mp__opts').innerHTML = this._optsHtml(this._panelOpts(t));
    p.querySelector('.hsm-mp__more').innerHTML = this._panelMore(t);
    p.querySelector('.hsm-play__sub').innerHTML = this._playSub(t);
    this._fetchWorld();
  }

  // PLAY (or Enter on a choice): what the open panel has chosen.
  _panelPlay() {
    const t = this._tile(this.modePanel);
    if (!t) return;
    const o = t.mode.opts;
    if (o === 'highway') this._playMode(this.highwayPick === 'free' ? 'free' : 'highway');
    else if (o === 'race') this._playMode(this.modeRace === 'oval' ? 'oval' : 'races');
    else if (o === 'trial') this._playMode('trial');
    else if (o === 'lobby') {
      if (this.lobbyTab === 'join') this._joinLobby((this.body.querySelector('[data-act="lob-code"]') || {}).value);
      else this._hostLobby();
    }
  }

  // How many players are on the shared highway, put on its card (and the open Highway panel) when the server answers.
  _askHighway() {
    checkServer().then((h) => {
      this.onHighway = h.ok ? h.players | 0 : 0;
      this._setBadge('highway');
      const box = this.screen === 'modes' && this.modePanel === 'highway' && this.body.querySelector('.hsm-mp__opts');
      const t = box && this._tile('highway');
      if (t) this._keepFocus(() => { box.innerHTML = this._optsHtml(this._panelOpts(t)); });
    });
  }

  // Start a mode with the choices made (remembered as the mode picked last): 'highway' (shared),
  // 'free', 'races' (the Races panel's road race), 'oval' or 'trial'.
  _playMode(id) {
    if (!['highway', 'free', 'races', 'oval', 'trial'].includes(id)) return;
    this.lastMode = id; saveLastMode(id);
    if (id === 'races') { this._startRace(this.modeRace); return; }
    if (id === 'oval') { this._startRace('oval'); return; }
    if (id === 'trial') { this._startTrialRoute(this.panelRoute); return; }
    this._sound('select');
    this.close();
    this.onMode(id);
  }

  _startTrialRoute(id) {
    const r = trialRoute(id);
    if (!r) return;
    this.modeTrial = id; const st = loadStore(); st.sel = id; writeStore(st);
    this._sound('select');
    this.close();
    this.onMode('trial', { route: id });
  }

  // Lobbies (docs/lobbies-plan.md, 2026-12-14) ------------------------------------
  // The Play screen's Online card: its panel hosts a lobby (public or private, and the event) or joins
  // one (a code, or one from the public list), by a Host / Join switch at its top. Then the lobby
  // screen: its code and Invite, who can join, the event, the players, Start. The host changes them;
  // the others see them. main.js does the talking.

  // The public lobbies (lobby.list()), for the Online card's count and the Join half's list.
  _askLobbies() {
    if (!this.lobby || typeof this.lobby.list !== 'function') return;
    Promise.resolve(this.lobby.list()).then((l) => {
      this.lobbies = Array.isArray(l) ? l : [];
      if (this.screen !== 'modes') return;
      this._setBadge('lobbies');
      const box = this.modePanel === 'lobbies' && this.lobbyTab === 'join' && this.body.querySelector('.hsm-lobs');
      if (!box) return;
      // redrawn in place: a row that had focus keeps it (or, gone, hands it to the code field)
      const a = document.activeElement, k = a && box.contains(a) ? a.dataset.k : null;
      box.innerHTML = this._lobbyListHtml();
      const back = k && (this._navNodes().find((n) => n.dataset.k === k) || this.body.querySelector('[data-act="lob-code"]'));
      if (back) back.focus({ preventScroll: true });
    }, () => {});
  }
  _stopLobbies() { clearInterval(this.lobbyTimer); this.lobbyTimer = 0; }

  // The Online panel's switch: Host or Join (a choice: it follows focus).
  _lobbyTabsHtml() {
    const list = [{ id: 'host', name: 'Host', sub: 'Your own lobby' }, { id: 'join', name: 'Join', sub: 'A code or the list' }];
    return `<div class="hsm-opts hsm-opts--two hsm-lobtabs" role="radiogroup" aria-label="Host or join">${list.map((o) => this._choiceHtml(o, o.id === this.lobbyTab, 'lob-tab', false)).join('')}</div>`;
  }

  // The Online panel's half under the switch, and its button: { body, foot }.
  _lobbyHalf() {
    if (this.lobbyTab !== 'join') {
      return { body: `<h4 class="hsm-h hsm-mp__h"><span>Who can join</span></h4>
          ${this._visHtml(this.hostOpen, 'lob-hvis', false)}
          <h4 class="hsm-h hsm-mp__h"><span>Event</span></h4>
          ${this._eventsHtml(this.hostEv, 'lob-hev', 0, true)}`,
        foot: `<button class="hsm-play" data-hsm-nav data-k="mp-play" data-act="lob-host"><span class="hsm-play__go">Host</span><span class="hsm-play__sub">${this._hostSub()}</span></button>` };
    }
    return { body: `<label class="hsm-code"><span class="hsm-code__k">Code</span>
            <input class="hsm-code__in" type="text" maxlength="6" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="6 letters" aria-label="Lobby code, 6 letters"
              data-hsm-nav data-k="lob-code" data-act="lob-code"${TOUCH.matches ? '' : ' data-hsm-default'}></label>
          <p class="hsm-mp__note hsm-code__note" role="status"></p>
          <div class="hsm-lobs">${this._lobbyListHtml()}</div>`,
      foot: `<button class="hsm-play" data-hsm-nav data-k="mp-play" data-act="lob-join" aria-disabled="true"><span class="hsm-play__go">Join</span><span class="hsm-play__sub">Type a code</span></button>` };
  }

  // Host or Join picked: the half under the switch and the button redrawn in place (focus stays on the switch).
  _pickLobbyTab(tab) {
    if ((tab !== 'host' && tab !== 'join') || tab === this.lobbyTab) return;
    this.lobbyTab = tab;
    this._stopLobbies();
    const p = this.modePanel === 'lobbies' && this.body.querySelector('.hsm-mp');
    if (!p) return;
    if (tab === 'join') { this._askLobbies(); this.lobbyTimer = setInterval(() => this._askLobbies(), LOBBY_LIST_MS); }
    for (const b of p.querySelectorAll('.hsm-opt[data-act="lob-tab"]')) {
      const on = b.dataset.opt === tab;
      b.classList.toggle('hsm-opt--on', on);
      b.setAttribute('aria-checked', String(on));
    }
    const half = this._lobbyHalf();
    p.querySelector('.hsm-mp__lob').innerHTML = half.body;
    p.querySelector('.hsm-mp__foot').innerHTML = half.foot;
    this._okText();
  }

  // The Join panel's list: host, event, players, Racing. A full lobby cannot be joined.
  _lobbyListHtml() {
    const l = this.lobbies;
    const rows = !l ? '<p class="hsm-mp__note">Looking for lobbies…</p>'
      : !l.length ? '<p class="hsm-mp__note">No public lobbies right now</p>'
      : l.map((x) => {
        const code = cleanCode(x.code);
        if (!code) return '';
        const n = x.players | 0, seats = x.seats | 0, full = seats > 0 && n >= seats;
        const state = full ? 'Full' : x.race ? 'Racing' : 'Players';
        return `<button class="hsm-opt hsm-lob${x.race ? ' hsm-lob--race' : ''}" data-hsm-nav data-k="lob-pick-${code}" data-act="lob-pick" data-code="${code}"${full ? ' aria-disabled="true"' : ''}
            aria-label="${esc(`${x.name || 'Lobby'}, ${eventName(x.ev)}, ${n} of ${seats} players${full ? ', full' : x.race ? ', racing' : ''}`)}">
            <span class="hsm-opt__txt"><b>${esc(x.name || 'Lobby')}</b><small>${esc(eventName(x.ev))}</small></span>
            <span class="hsm-opt__v"><small>${state}</small><b>${n}/${seats}</b></span>
          </button>`;
      }).join('');
    return `<h4 class="hsm-h hsm-mp__h"><span>Public lobbies</span>${l && l.length ? `<em>${l.length}</em>` : ''}</h4><div class="hsm-opts">${rows}</div>`;
  }

  // Public or Private: two choices side by side.
  _visHtml(open, act, def) {
    const list = [{ id: 'public', name: 'Public', sub: 'In the list' }, { id: 'private', name: 'Private', sub: 'Code only' }];
    return `<div class="hsm-opts hsm-opts--two" role="radiogroup" aria-label="Who can join">${list.map((o) => this._choiceHtml(o, (o.id === 'public') === !!open, act, def)).join('')}</div>`;
  }

  // The events a lobby can run (lobby.js LOBBY_EVENTS): the races, then the time trials by track.
  // An event with fewer seats than the players in the lobby is off.
  _eventsHtml(cur, act, players, def) {
    const groups = [['Races', LOBBY_EVENTS.filter((e) => e.kind === 'race')],
      ...TRIAL_TRACKS.map((tr) => [`Time trial${DOT}${esc(tr.name)}`, LOBBY_EVENTS.filter((e) => e.kind === 'trial' && e.track === tr.id)])];
    return `<div class="hsm-evs" role="radiogroup" aria-label="Event">${groups.filter(([, l]) => l.length).map(([h, l]) => `<p class="hsm-evs__h">${h}</p>${l.map((e) =>
      this._choiceHtml({ id: e.ev, name: e.name, sub: this._eventSub(e.ev), off: eventSeats(e.ev) < players }, e.ev === cur, act, def)).join('')}`).join('')}</div>`;
  }

  // An event's one line: a race's length (and its drivers when fewer than a lobby's), a route's length and laps.
  _eventSub(ev) {
    const mi = this.save.settings.units !== 'kmh';
    const route = trialRoute(trialOf(ev) || '');
    if (route) {
      const km = routeKm(route);
      return `${mi ? `${(km * 0.621371).toFixed(1)} mi` : `${km.toFixed(1)} km`}${DOT}${route.laps ? `${route.laps} lap${route.laps === 1 ? '' : 's'}` : `${route.cps.length} checkpoints`}`;
    }
    const race = RACES.find((r) => r.id === ev), seats = eventSeats(ev);
    return race ? `${esc(this._raceInfo(race).len)}${seats < LOBBY.seats ? `${DOT}${seats} drivers` : ''}` : '';
  }

  // What kind of event it is: a race, or a time trial and its track.
  _eventKind(ev) {
    const route = trialRoute(trialOf(ev) || ''), track = route && trialTrack(route.track);
    return route ? `Time trial${track ? `${DOT}${esc(track.name)}` : ''}` : 'Race';
  }

  // A lobby's choice, a radio row as _optHtml's. sub is HTML. def: the chosen one takes focus first.
  _choiceHtml(o, on, act, def) {
    return `<button class="hsm-opt${on ? ' hsm-opt--on' : ''}" role="radio" aria-checked="${on}" data-hsm-nav data-k="${act}-${esc(o.id)}" data-act="${act}" data-opt="${esc(o.id)}"${o.off ? ' aria-disabled="true"' : ''}${on && def ? ' data-hsm-default' : ''}>
        <span class="hsm-opt__txt"><b>${esc(o.name)}</b>${o.sub ? `<small>${o.sub}</small>` : ''}</span>
      </button>`;
  }

  _hostSub() { return `${this.hostOpen ? 'Public' : 'Private'}${DOT}${esc(eventName(this.hostEv))}`; }

  // A choice in the Host panel, as a route in a track's (focus picks it).
  _hostPick(act, value) {
    if (act === 'lob-hvis') {
      const open = value === 'public';
      if (open === this.hostOpen) return;
      this.hostOpen = open;
    } else {
      if (value === this.hostEv || !LOBBY_EVENTS.some((e) => e.ev === value)) return;
      this.hostEv = value;
    }
    const p = this.body.querySelector('.hsm-mp');
    if (!p) return;
    for (const b of p.querySelectorAll(`.hsm-opt[data-act="${act}"]`)) {
      const on = b.dataset.opt === value;
      b.classList.toggle('hsm-opt--on', on);
      b.setAttribute('aria-checked', String(on));
    }
    p.querySelector('.hsm-play__sub').innerHTML = this._hostSub();
  }

  _hostLobby() {
    if (!this.lobby) return;
    this._sound('select');
    this.lobbyFrom = 'host';
    this.lastMode = 'host'; saveLastMode('host');
    this.lobby.host({ open: this.hostOpen, ev: this.hostEv });
    this._open('lobby');
  }

  // The code field: capitals, letters and digits only; Join lights once it is a whole code.
  _codeTyped(field) {
    const v = field.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
    if (v !== field.value) field.value = v;
    const code = cleanCode(v), btn = this.body && this.body.querySelector('[data-act="lob-join"]');
    if (btn) {
      btn.setAttribute('aria-disabled', String(!code));
      btn.querySelector('.hsm-play__sub').textContent = code ? `Code ${v}` : 'Type a code';
    }
    const note = this.body && this.body.querySelector('.hsm-code__note');
    if (note) note.textContent = '';
  }

  _joinLobby(text) {
    const code = cleanCode(text);
    if (!this.lobby || !code) {
      this._sound('deny');
      const note = this.body.querySelector('.hsm-code__note');
      if (note) note.textContent = 'A code is 6 letters and numbers';
      return;
    }
    this._sound('select');
    this.lobbyFrom = 'join';
    this.lastMode = 'join'; saveLastMode('join');
    this.lobby.join(code);
    this._open('lobby');
  }

  // Backing out of the lobby screen leaves the lobby (main.js may close the screen first).
  _leaveLobby() {
    this.lobbyFrom = null;
    if (this.lobby) this.lobby.leave();
    this.close();
  }

  // Not in a lobby any more: one that never opened goes back to its half of the Online panel, else to the garage.
  _lobbyGone() {
    const from = this.lobbyFrom;
    if (!from) { this.close(); return; }
    this.lobbyFrom = null;
    this.lobbyTab = from;
    this.modeReturn = { tile: 'lobbies', panel: 'lobbies' };
    this._open('modes');
  }

  // The lobby screen: on the left the code, Invite, who can join and the event; on the right the
  // players and Start. The car stays in the middle.
  _renderLobby() {
    const v = this.lobby ? this.lobby.view() : null;
    if (!v || v.state !== 'live') {
      const code = v && v.code ? String(v.code).toUpperCase() : '';
      this.body.innerHTML = `<div class="hsm-panel hsm-lob__wait hsm-in" role="status">${code ? `<p class="hsm-lob__k">Lobby ${esc(code)}</p>` : ''}<h3 class="hsm-lob__big">Connecting</h3></div>`;
      return;
    }
    this.lobbyFrom = null;
    const old = this.body.querySelector('.hsm-lob__ev .hsm-evs'), scroll = old ? old.scrollTop : 0;
    const players = Array.isArray(v.players) ? v.players : [];
    const host = !!v.host, n = players.length, seats = v.seats || LOBBY.seats;
    const code = String(v.code || '').toUpperCase();
    const tooMany = eventSeats(v.ev) < n;
    const left = `<div class="hsm-lob__l">
        <section class="hsm-panel hsm-lob__card hsm-in" aria-label="Lobby code">
          <p class="hsm-lob__k">Lobby code</p>
          <p class="hsm-lob__code" aria-label="${esc(code.split('').join(' '))}">${esc(code)}</p>
          <button class="hsm-btn hsm-btn--go hsm-btn--wide" data-hsm-nav data-k="lob-invite" data-act="lob-invite"${host ? '' : ' data-hsm-default'}><span>Invite</span><span class="hsm-btn__sub">Share the link</span></button>
          <p class="hsm-lob__note" role="status">${esc(this.lobbyNote)}</p>
          <h4 class="hsm-h"><span>Who can join</span></h4>
          ${host ? this._visHtml(v.open, 'lob-open', false)
            : `<p class="hsm-lob__vis"><b>${v.open ? 'Public' : 'Private'}</b><span>${v.open ? 'Anyone can join from the list' : 'Only people with the code'}</span></p>`}
        </section>
        <section class="hsm-panel hsm-lob__ev hsm-in" aria-label="Event">
          <h4 class="hsm-h"><span>Event</span></h4>
          ${host ? this._eventsHtml(v.ev, 'lob-ev', n, false)
            : `<p class="hsm-lob__k">${this._eventKind(v.ev)}</p><p class="hsm-lob__evname">${esc(eventName(v.ev))}</p><p class="hsm-lob__evsub">${this._eventSub(v.ev)}</p>`}
        </section>
      </div>`;
    const rows = players.map((p, i) => `<li class="hsm-lp${p.me ? ' hsm-lp--me' : ''}">
          <span class="hsm-lp__n">${i + 1}</span><b class="hsm-lp__name">${esc(p.name || 'Player')}</b>
          ${p.host ? '<span class="hsm-lp__tag hsm-lp__tag--host">Host</span>' : ''}${p.me ? '<span class="hsm-lp__tag">You</span>' : ''}
          ${host && !p.me ? `<button class="hsm-lp__x" data-hsm-nav data-k="lob-boot-${esc(p.id)}" data-act="lob-boot" data-id="${esc(p.id)}" aria-label="Remove ${esc(p.name || 'Player')}">Remove</button>` : ''}
        </li>`).join('');
    const free = Array.from({ length: Math.max(0, seats - n) }, (_, i) => `<li class="hsm-lp hsm-lp--open"><span class="hsm-lp__n">${n + i + 1}</span><span>Open seat</span></li>`).join('');
    const line = v.racing ? 'A race is on. You’re in the next one.'
      : !host ? 'Waiting for the host to start'
      : tooMany ? `${eventName(v.ev)} takes ${eventSeats(v.ev)} drivers. Pick another event.`
      : n < 2 ? 'Invite someone, or start on your own.' : '';
    const right = `<section class="hsm-panel hsm-lob__r hsm-in" aria-label="Players">
        <h4 class="hsm-h"><span>Players</span><em>${n}/${seats}</em></h4>
        <ol class="hsm-lps">${rows}${free}</ol>
        ${line ? `<p class="hsm-lob__line${v.racing ? ' hsm-lob__line--race' : ''}" role="status">${esc(line)}</p>` : ''}
        ${host ? `<button class="hsm-play" data-hsm-nav data-k="lob-start" data-act="lob-start" data-hsm-default${v.racing || tooMany ? ' aria-disabled="true"' : ''}><span class="hsm-play__go">Start</span><span class="hsm-play__sub">${esc(eventName(v.ev))}</span></button>` : ''}
      </section>`;
    this.body.innerHTML = left + right;
    const evs = this.body.querySelector('.hsm-lob__ev .hsm-evs');
    if (evs) evs.scrollTop = scroll;
  }

  // Invite: the browser's share sheet, or the link copied (invite.js), and a line on what happened.
  _inviteLobby() {
    const v = this.lobby && this.lobby.view();
    if (!v || !v.code) return;
    this._sound('select');
    const link = v.link || '';
    invite({ link }).then((r) => {
      this.lobbyNote = link ? inviteNote(r, link) || '' : `Send your friends the code ${String(v.code).toUpperCase()}`;
      const note = this.screen === 'lobby' && this.body.querySelector('.hsm-lob__note');
      if (note) note.textContent = this.lobbyNote;
    });
  }

  // The host's buttons on the lobby screen. The screen redraws when main.js says the lobby changed.
  _lobbyAct(t) {
    const v = this.lobby && this.lobby.view();
    if (!v || v.state !== 'live') return;
    const act = t.dataset.act;
    if (act === 'lob-invite') { this._inviteLobby(); return; }
    if (!v.host) return;
    if (t.getAttribute('aria-disabled') === 'true') { this._sound('deny'); return; }
    if (act === 'lob-open') {
      const open = t.dataset.opt === 'public';
      if (open !== !!v.open) { this._sound('select'); this.lobby.setOpen(open); }
    } else if (act === 'lob-ev') {
      if (t.dataset.opt !== v.ev) { this._sound('select'); this.lobby.setEvent(t.dataset.opt); }
    } else if (act === 'lob-boot') {
      const p = (v.players || []).find((x) => String(x.id) === t.dataset.id);
      if (p && !p.me) { this._sound('back'); this.lobby.boot(p.id); }
    } else if (act === 'lob-start') {
      this._sound('select');
      this.lobby.start();
    }
  }

  // Level-up --------------------------------------------------------------------

  _celebrate(list) {
    return new Promise((resolve) => {
      this.cele = { resolve, anims: [], timer: 0 };
      this._restorePreview();
      this._setOverlay(true);
      this.root.classList.add('hsm-root--cele');
      const first = list[0].level;
      const last = list[list.length - 1].level;
      const cash = list.reduce((a, u) => a + ((u.reward && u.reward.cash) || 0), 0);
      // Rebuilt from the rewards, not the stored text: crate names have changed since some were saved.
      const rolls = list.filter((u) => u.reward && u.reward.roll).map((u) => 'Free ' + crateName(u.reward.roll));
      const many = list.length > 1;
      // a car's level (data.js "car levels"): { level, car: its name, opened: ['Turbo Stage 1', ...] }
      const car = list[0].car || '';
      const rewards = car ? list[0].opened || [] : [cash ? money(cash) : '', ...rolls].filter(Boolean);
      const el = this.el.cele;
      el.innerHTML = `
        <div class="hsm-cele__lines" aria-hidden="true">${'<i></i>'.repeat(9)}</div>
        <div class="hsm-cele__stack">
          <p class="hsm-cele__k">${car ? `${esc(car)} · upgrades unlocked` : many ? `${list.length} levels up` : 'Level up'}</p>
          <div class="hsm-cele__badge"><i class="hsm-cele__ring" aria-hidden="true"></i>${shield(many ? first : last, 'hsm-shield hsm-cele__shield')}<span class="hsm-cele__word">${car ? 'Car level' : 'Level'} <b>${many ? first : last}</b></span></div>
          <ul class="hsm-cele__rw">${rewards.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>
          <p class="hsm-cele__skip"><kbd class="hsm-key">Enter</kbd> Continue</p>
        </div>`;
      el.setAttribute('aria-label', `${car ? `${esc(car)} level` : 'Level'} ${last}. ${rewards.join(', ')}`);
      this._play('levelup', {});

      const total = many ? Math.min(LEVEL_MAX_MS, LEVEL_MS + 400 * (list.length - 1)) : LEVEL_MS;
      const reduced = REDUCED.matches;
      const shieldN = el.querySelector('.hsm-cele__shield b');
      const wordN = el.querySelector('.hsm-cele__word b');
      const anim = (node, frames, opts) => { if (node) this.cele.anims.push(node.animate(frames, { fill: 'both', ...opts })); };
      const stack = el.querySelector('.hsm-cele__stack');
      const badge = el.querySelector('.hsm-cele__badge');
      // Whole moment: in, hold, out.
      anim(stack, [{ opacity: 0 }, { opacity: 1, offset: 0.08 }, { opacity: 1, offset: 0.86 }, { opacity: 0 }], { duration: total });
      if (!reduced) {
        anim(el.querySelector('.hsm-cele__ring'), [{ transform: 'scale(0.7)', opacity: 0 }, { transform: 'scale(0.9)', opacity: 1, offset: 0.3 }, { transform: 'scale(2)', opacity: 0 }],
          { duration: 600, delay: 160, easing: 'cubic-bezier(.2,.7,.3,1)' });
        anim(badge, [{ transform: 'translateX(-6%) skewX(-10deg) scale(1.15)', opacity: 0 }, { transform: 'none', opacity: 1 }],
          { duration: 260, easing: 'cubic-bezier(.2,.8,.3,1)' });
        el.querySelectorAll('.hsm-cele__rw li').forEach((li, i) => anim(li, [{ transform: 'translateY(40%)', opacity: 0 }, { transform: 'none', opacity: 1 }],
          { duration: 220, delay: 240 + i * 80, easing: 'cubic-bezier(.2,.8,.3,1.1)' }));
        el.querySelectorAll('.hsm-cele__lines i').forEach((ln, i) => anim(ln, [{ transform: 'translateX(-100vw)', opacity: 0 }, { opacity: 0.8, offset: 0.4 }, { transform: 'translateX(100vw)', opacity: 0 }],
          { duration: 480 + (i % 3) * 80, delay: i * 35, easing: 'cubic-bezier(.3,0,.2,1)' }));
      }
      // Several levels: the number rolls up to the newest one.
      if (many) {
        const steps = last - first;
        const span = Math.min(1200, 260 * steps);
        for (let k = 1; k <= steps; k++) {
          const t = setTimeout(() => {
            if (!this.cele) return;
            const n = first + k;
            shieldN.textContent = n; wordN.textContent = n;
            if (!reduced) anim(badge, [{ transform: 'scale(1.08)' }, { transform: 'none' }], { duration: 180, easing: 'ease-out' });
            if (n === last) this._play('levelup', {});
          }, 420 + (span / steps) * k);
          this.cele.timers = (this.cele.timers || []).concat(t);
        }
      }
      this.cele.timer = setTimeout(() => this._endCele(), total);
    });
  }

  _endCele() {
    const c = this.cele;
    if (!c) return;
    this.cele = null;
    clearTimeout(c.timer);
    (c.timers || []).forEach(clearTimeout);
    c.anims.forEach((a) => a.cancel());
    this.el.cele.innerHTML = '';
    this.root.classList.remove('hsm-root--cele');
    if (this.pendingLogin) {
      this.pendingLogin = false;
      if (this.garageOpen && !this.screen && this.progress.login().canClaim) this.openLogin();
    }
    if (!this.screen) this._setOverlay(false);
    this.onProgress();
    c.resolve();
  }

  // Input -----------------------------------------------------------------------

  _onFocus(node) {
    if (!node) return;
    this.lastFocus = node;
    if (this.screen === 'crates' && this.crate && this.crate.phase === 'browse') {
      const id = node.dataset.crate;
      if (id && id !== this.focusCrate) { this.focusCrate = id; this._renderContents(); }
    } else if (this.screen === 'modes' && node.dataset.act === 'opt') {
      if (this.modePanel) this._pickOpt(node.dataset.opt);   // a radio group: the choice follows focus
    } else if (this.screen === 'modes' && /^lob-h(vis|ev)$/.test(node.dataset.act || '')) {
      if (this.modePanel) this._hostPick(node.dataset.act, node.dataset.opt);
    } else if (this.screen === 'modes' && node.dataset.act === 'lob-tab') {
      if (this.modePanel) this._pickLobbyTab(node.dataset.opt);
    } else if (this.screen === 'modes' && node.dataset.act === 'tt-track') {
      if (this.modePanel) this._pickTrack(node.dataset.opt);
    } else if (this.screen === 'boards') {
      if (this.boardsView) this.boardsView.focus(node);
    } else if (this.screen === 'races') {
      const id = node.dataset.race || node.dataset.players;
      if (id && id !== this.focusRace) { this.focusRace = id; this._renderRaceDetail(); }
    }
  }

  _onClick(e) {
    if (this.cele) { if (this.el.cele.contains(e.target)) this._endCele(); return; }
    if (this.crate && this.crate.phase === 'spin') { this._reveal(); return; }
    // A click beside the open options panel (on the rows it covers) closes it.
    if (this.screen === 'modes' && this.modePanel && !e.target.closest('.hsm-mp, .hsm-head')) { this._back(); return; }
    const t = e.target.closest('[data-hsm-nav]');
    if (!t) {
      const rc = e.target.closest('[data-race-card]');
      if (rc && rc.dataset.raceCard !== this.focusRace) {
        this.focusRace = rc.dataset.raceCard;
        this._renderRaceDetail();
      }
      return;
    }
    const act = t.dataset.act;
    if (act === 'close') this._back();
    else if (t.dataset.crate) this._pickCrate(t.dataset.crate);
    else if (act === 'open') this._openCrate(this.focusCrate);
    else if (act === 'again') this._openCrate(this.crate.id);
    else if (act === 'tolist') this._backToCrateList();
    else if (act === 'tab') this._setCrateTab(t.dataset.tab);
    else if (act === 'garage') this._toGarage(t.dataset.carId);
    else if (act === 'usepaint') this._usePaint(t.dataset.paintId);
    else if (act === 'claim') this._claim();
    else if (act === 'tocrate') this.openCrates(t.dataset.kind);
    else if (act === 'mode') this._pickTile(t.dataset.tile);
    else if (act === 'opt') this._pickOpt(t.dataset.opt);
    else if (act === 'panelplay') this._panelPlay();
    else if (act === 'players') { this._sound('select'); this.onRacePlayers(t.dataset.players); }
    else if (act === 'tt-track') this._pickTrack(t.dataset.opt);
    else if (act === 'lob-tab') this._pickLobbyTab(t.dataset.opt);
    else if (act === 'lob-hvis' || act === 'lob-hev') this._hostPick(act, t.dataset.opt);
    else if (act === 'lob-host') this._hostLobby();
    else if (act === 'lob-join') this._joinLobby((this.body.querySelector('[data-act="lob-code"]') || {}).value);
    else if (act === 'lob-pick') { if (t.getAttribute('aria-disabled') === 'true') this._sound('deny'); else this._joinLobby(t.dataset.code); }
    else if (act && act.startsWith('lob-') && act !== 'lob-code') this._lobbyAct(t);
    else if (act === 'lb-open') this.openBoards(t.dataset.board, true);
    else if (act && act.startsWith('lb-') && this.boardsView) this.boardsView.act(t);
    else if (t.dataset.raceSkill) this._startRace(this.selectedRace, t.dataset.raceSkill);
    else if (t.dataset.race) this._startRace(t.dataset.race);
  }

  _onKey(e) {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const k = e.key && e.key.length === 1 ? e.key.toLowerCase() : e.key;
    const swallow = () => { e.preventDefault(); e.stopImmediatePropagation(); };

    if (this.cele) {
      if (k === 'Enter' || k === 'Escape' || k === ' ') { swallow(); if (!e.repeat) this._endCele(); }
      else if (NAV[e.key] || HOTKEYS[k]) swallow();
      return;
    }

    if (this.screen) {
      // A modal someone else opened on top (the settings menu) owns the keys.
      if (this._foreignModal()) return;
      // Typing a lobby code: the keys are the field's (no hotkeys, no WASD, and nothing else in the game
      // hears them), but for Enter, Esc, and up and down to leave it.
      const field = document.activeElement;
      if (field && field.tagName === 'INPUT' && this.el.screen.contains(field) && !/^(Enter|Escape|ArrowUp|ArrowDown)$/.test(e.key)) { e.stopImmediatePropagation(); return; }
      const spinning = this.crate && this.crate.phase === 'spin';
      if (HOTKEYS[k]) {
        swallow();
        if (this.screen === 'lobby') return;     // (a lobby is left with Esc only)
        if (!e.repeat && !spinning) { if (HOTKEYS[k] === this.screen) { this._sound('back'); this.close(); } else this._openScreen(HOTKEYS[k]); }
        return;
      }
      const act = NAV[e.key];
      if (!act) return;
      swallow();
      if (spinning) { if ((act === 'ok' || act === 'back') && !e.repeat) this._reveal(); return; }
      if (act === 'back') {
        if (e.repeat) return;
        if (this.crate && this.crate.phase === 'reveal') this._backToCrateList();
        else this._back();
        return;
      }
      const s = this.el.screen;
      let cur = document.activeElement;
      if (!cur || !s.contains(cur) || !cur.hasAttribute('data-hsm-nav')) {
        cur = this.lastFocus && this.lastFocus.isConnected ? this.lastFocus : null;
        if (cur) cur.focus({ preventScroll: true }); else this._focusDefault();
        return;
      }
      if (act === 'ok') {
        if (e.repeat) return;
        // Enter on a choice in the options panel plays it (a click only picks it).
        if (cur.dataset.act === 'opt' && this.modePanel) { this._pickOpt(cur.dataset.opt); this._panelPlay(); return; }
        // Enter on an event in the Host panel hosts it; Enter in the code field joins.
        if (cur.dataset.act === 'lob-hev' && this.modePanel) { this._hostPick('lob-hev', cur.dataset.opt); this._hostLobby(); return; }
        if (cur.dataset.act === 'lob-code') { this._joinLobby(cur.value); return; }
        // Enter on a track, or on Host / Join, goes on to what it chose: the route, or the half's first choice.
        if (cur.dataset.act === 'tt-track' && this.modePanel) { this._pickTrack(cur.dataset.opt); this._focusIn('.hsm-mp__opts'); return; }
        if (cur.dataset.act === 'lob-tab' && this.modePanel) { this._pickLobbyTab(cur.dataset.opt); this._focusIn('.hsm-mp__lob'); return; }
        // Enter on a crate card opens it (a click only picks it).
        if (cur.dataset.crate && this.crate && this.crate.phase === 'browse') { this._pickCrate(cur.dataset.crate); this._openCrate(cur.dataset.crate); return; }
        cur.click();
        return;
      }
      // A control can name its neighbour in a direction (data-nav-up and so on) where
      // spatial search would pick wrong.
      const jump = cur.dataset['nav' + act[0].toUpperCase() + act.slice(1)];
      const next = (jump && this._navNodes().find((n) => n.dataset.k === jump)) || this._neighbour(cur, act);
      if (next) {
        next.focus({ preventScroll: true });
        this._sound('move');
        if (this.screen === 'modes' && this.modePanel && next.dataset.act === 'opt') this._pickOpt(next.dataset.opt);   // the choice follows focus
        // The Play screen scrolls on a small window: keep the focused tile (or choice) in view.
        if (this.screen === 'modes' || this.screen === 'lobby') (next.closest('.hsm-tile') || next).scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: REDUCED.matches ? 'auto' : 'smooth' });
      }
      return;
    }

    if (this.garageOpen && HOTKEYS[k] && !e.repeat && !this._foreignModal()) {
      const tag = e.target && e.target.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      swallow();
      this._openScreen(HOTKEYS[k]);
    }
  }

  // Focus sits in some other dialog (the settings menu over the garage).
  _foreignModal() {
    const a = document.activeElement;
    const modal = a && a.closest && a.closest('[aria-modal="true"]');
    return !!modal && !this.root.contains(modal);
  }

  // Nearest focusable in a direction (same rule as the garage): distance along
  // the axis plus a heavier penalty for sideways offset, inside a wide cone.
  _neighbour(from, dir) {
    const a = from.getBoundingClientRect();
    const ax = a.left + a.width / 2;
    const ay = a.top + a.height / 2;
    const horiz = dir === 'left' || dir === 'right';
    const sign = dir === 'right' || dir === 'down' ? 1 : -1;
    let best = null;
    let bestScore = Infinity;
    for (const node of this._navNodes()) {
      if (node === from) continue;
      const b = node.getBoundingClientRect();
      if (!b.width) continue;
      const along = (horiz ? b.left + b.width / 2 - ax : b.top + b.height / 2 - ay) * sign;
      if (along < 1) continue;
      const edge = horiz ? (sign > 0 ? b.left - a.right : a.left - b.right) : (sign > 0 ? b.top - a.bottom : a.top - b.bottom);
      if (edge < -2) continue;
      const off = horiz
        ? Math.max(0, b.top - a.bottom, a.top - b.bottom)
        : Math.max(0, b.left - a.right, a.left - b.right);
      if (off > along * 3 + 40) continue;
      const score = along + off * 3;
      if (score < bestScore) { bestScore = score; best = node; }
    }
    return best;
  }
}

function pct(f) {
  const v = f * 100;
  return (v < 1 ? v.toFixed(1) : v < 10 && v % 1 ? v.toFixed(1) : Math.round(v)) + '%';
}
