// Pause menu, settings, controls reference, and the loading screen.
// Keyboard and gamepad (forwarded as arrow / Enter / Escape key events) drive
// the same focus list as the mouse: Up / Down move, Left / Right change the
// focused setting, Enter activates, Escape goes back.

import { credits } from './credits.js';
import { invite, inviteNote, shareLink } from './invite.js';     // the Players screen's Invite friends
import { makeLoading } from './loading.js';

const KEYS = {
  ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right',
  w: 'up', s: 'down', a: 'left', d: 'right', W: 'up', S: 'down', A: 'left', D: 'right',
  Enter: 'ok', Escape: 'back',
};

const ON_OFF = [[true, 'On'], [false, 'Off']];

// Every key in DEFAULT_SETTINGS has a row here.
const SETTINGS = [
  { group: 'Display' },
  { key: 'units', label: 'Speed units', opts: [['mph', 'MPH'], ['kmh', 'KM/H']] },
  { key: 'hud', label: 'HUD', opts: [['full', 'Full'], ['low', 'Minimal'], ['none', 'Off']] },
  { key: 'vignette', label: 'Vignette', opts: ON_OFF },
  { key: 'chat', label: 'Chat', note: 'What other players on the highway say', opts: ON_OFF },
  { key: 'calls', label: 'Race invites', note: 'The blue sign when a public lobby is open', opts: ON_OFF },
  { group: 'Driving' },
  { key: 'gearbox', label: 'Gearbox', note: 'Manual shifts with E and Q', opts: [['auto', 'Automatic'], ['manual', 'Manual']] },
  { group: 'Camera' },
  { key: 'camStyle', label: 'Camera style', opts: [['dynamic', 'Dynamic'], ['standard', 'Standard']] },
  { group: 'Sound' },
  { key: 'master', label: 'Master volume', range: true, step: 0.05 },
  { key: 'music', label: 'Radio volume', range: true, step: 0.05 },
  { key: 'radio', label: 'Radio station', note: 'Change it while driving with N', opts: [['neon', 'Neon FM'], ['redline', 'Redline 165'], ['cruise', 'Coast Road'], ['off', 'Off']] },
  { group: 'Graphics and road' },
  { key: 'quality', label: 'Quality', opts: [['auto', 'Auto'], ['low', 'Low'], ['medium', 'Medium'], ['high', 'High']] },
  { key: 'shadows', label: 'Shadows', opts: ON_OFF },
  { key: 'timeOfDay', label: 'Time of day', opts: [['cycle', 'Cycle'], ['day', 'Day'], ['sunset', 'Sunset'], ['night', 'Night']] },
  { key: 'weather', label: 'Weather', opts: [['dynamic', 'Changing'], ['clear', 'Clear'], ['rain', 'Rain']] },
  { key: 'traffic', label: 'Traffic', opts: [['light', 'Light'], ['normal', 'Normal'], ['heavy', 'Heavy']] },
];

// [action, note, keyboard tokens, gamepad tokens]. Token: 'k:W' key cap,
// 'f:A' round face button, 'p:RT' pill button, anything else plain text.
const CONTROLS = [
  ['Throttle', '', ['k:W', 'or', 'k:↑'], ['p:RT']],
  ['Brake', 'reverse when stopped', ['k:S', 'or', 'k:↓'], ['p:LT']],
  ['Steer', '', ['k:A', 'k:D', 'or', 'k:←', 'k:→'], ['p:Left stick']],
  ['Handbrake', '', ['k:Space'], ['f:A']],
  ['Nitrous', 'hold', ['k:Shift'], ['f:X']],
  ['Shift up', 'manual gearbox', ['k:E'], ['f:B']],
  ['Shift down', 'manual gearbox', ['k:Q'], ['p:LB']],
  ['Change camera', '', ['k:C'], ['f:Y']],
  ['Look back', '', ['hold', 'k:B'], ['hold', 'p:RB']],
  ['Look around', 'the car, in the chase cameras', ['hold', 'k:Mouse drag'], ['p:Right stick']],
  ['Repair car', 'while driving', ['k:R'], ['p:Select']],
  ['Reset car', 'return to the lane', ['k:Backspace'], ['p:D-pad up']],
  ['Horn', 'the one bought in Customise, Extras', ['k:H'], ['p:Left stick', 'click']],
  ['Siren', 'on or off, with one bought in Customise', ['k:L'], ['p:D-pad down', 'with the heat on']],
  ['Radio station', '', ['k:N'], ['p:D-pad right']],
  ['Skip track', '', ['k:J'], ['p:D-pad left']],
  ['Rewind', '3 seconds, free roam only; drops the streak', ['k:X'], ['p:D-pad down']],
  ['Fast travel', 'to the next zone, free drive only', ['k:T'], []],
  ['Chat', 'with everybody on the highway', ['k:Enter', 'or', 'k:T'], []],
  ['Join a lobby', 'while one is open: the blue sign', ['k:K'], []],
  ['Photo mode', 'freeze and frame a shot', ['k:F'], ['p:Right stick', 'click']],
  ['Return to garage', '', ['k:G'], []],
  ['Pause', '', ['k:Esc', 'or', 'k:P'], ['p:Start']],
  ['Mute', '', ['k:M'], []],
  ['Frame rate readout', '', ['k:F3'], []],
];

// The report reasons (the server's REASONS, tools/online/rules.mjs), as the menu says them
const REPORT_REASONS = [['ramming', 'Ramming on purpose'], ['name', 'Offensive name'], ['afk', 'Not playing'], ['cheating', 'Cheating'], ['other', 'Something else']];
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const BRAND_HTML = `
<div class="hs-brand hs-sign" role="img" aria-label="Highway Swerve">
  <svg viewBox="0 0 40 40" aria-hidden="true"><path d="M11 37V30C11 21 27 22 27 12V9" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round"/><path d="M18.5 12.5L27 3L35.5 12.5Z" fill="#fff"/></svg>
  <div class="hs-brand__txt"><span class="hs-brand__a">HIGHWAY</span><span class="hs-brand__b">SWERVE</span></div>
</div>`;

const HINT_LIST = '<div class="hs-hint"><kbd class="hs-key">↑</kbd><kbd class="hs-key">↓</kbd><span>Move</span><kbd class="hs-key">Enter</kbd><span>Select</span><kbd class="hs-key">Esc</kbd><span>Back</span></div>';
const HINT_SET = '<div class="hs-hint"><kbd class="hs-key">↑</kbd><kbd class="hs-key">↓</kbd><span>Move</span><kbd class="hs-key">←</kbd><kbd class="hs-key">→</kbd><span>Change</span><kbd class="hs-key">Esc</kbd><span>Back</span></div>';

function tokens(list) {
  if (!list.length) return '<span class="hs-ctl__none">—</span>';
  return list.map((t) => {
    if (t.startsWith('k:')) return `<kbd class="hs-key">${esc(t.slice(2))}</kbd>`;
    if (t.startsWith('f:')) return `<span class="hs-pad hs-pad--face">${esc(t.slice(2))}</span>`;
    if (t.startsWith('p:')) return `<span class="hs-pad">${esc(t.slice(2))}</span>`;
    return `<i>${esc(t)}</i>`;
  }).join('');
}

export class Menu {
  constructor(root, { save, audio = null, onResume, onGarage, onRestart, onPhoto, onSettingsChanged, onReport, onKick, onMute, tools = null, onTool = null } = {}) {
    this.root = root;
    this.save = save;
    this.audio = audio;
    this.onResume = onResume;
    this.onGarage = onGarage;
    this.onRestart = onRestart;
    this.onPhoto = onPhoto;
    this.onSettingsChanged = onSettingsChanged;
    this.onReport = onReport;   // the shared highway: (playerId, reason) and (playerId), from the Players screen
    this.onKick = onKick;
    this.onMute = onMute;       // (name): mutes a player's chat, or not; returns which
    // The owner's test tools at the end of Settings (ownertools.js): [[id, label]] on a local host
    // only, else null; onTool(id) runs one and returns { ok, text }. Start over asks twice.
    this.tools = tools;
    this.onTool = onTool;
    this.toolAsk = 0;         // when Start over was pressed once (ms), for the second press
    this.players = null;      // the others on the highway [{ id, name, guest, muted }] (main.js sets it on pause), else null
    this.guest = false;       // this player is a guest there: no reports and no votes
    this.voted = new Set();   // players this run's vote to remove has gone to
    this.reportOn = null;     // the player the Report screen is for
    this.stack = [];          // screens, bottom first: 'pause' | 'settings' | 'controls'
    this.returnFocus = null;  // what had focus before the menu opened
    this.pauseIndex = 0;
    this.ghost = null;        // a time trial's ghost switch { show(), on(), set(on) } (trial.js), or null

    root.classList.add('hs-layer', 'hs-menu');
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'true');
    this.panel = document.createElement('div');
    this.panel.className = 'hs-mpanel';
    root.appendChild(this.panel);

    this._onKey = this._onKey.bind(this);
    root.addEventListener('click', (e) => this._onClick(e));
    root.addEventListener('pointerover', (e) => {
      const t = e.target.closest('[data-hs-nav]');
      if (t && t !== document.activeElement && e.pointerType !== 'touch') t.focus({ preventScroll: true });
    });
    root.addEventListener('pointerdown', (e) => this._onDrag(e));
    root.addEventListener('pointermove', (e) => { if (this.dragging) this._onDrag(e); });
    const end = () => { this.dragging = null; };
    root.addEventListener('pointerup', end);
    root.addEventListener('pointercancel', end);
  }

  get isOpen() { return this.stack.length > 0; }

  openPause() { this._openRoot('pause'); }

  // Opened over the pause menu these go back to it; opened on their own (from
  // the garage, say) Back closes the menu and hands focus back.
  openSettings() { this._push('settings'); }
  openControls() { this._push('controls'); }
  openCredits() { this._push('credits'); }

  close() {
    if (!this.isOpen) return;
    this.stack = [];
    this.root.classList.remove('hs-menu--open');
    window.removeEventListener('keydown', this._onKey, true);
    this.panel.innerHTML = '';
    const back = this.returnFocus;
    this.returnFocus = null;
    if (back && back.isConnected && back.offsetParent !== null) back.focus({ preventScroll: true });
    else if (document.activeElement && this.root.contains(document.activeElement)) document.activeElement.blur();
  }

  // Screens --------------------------------------------------------------------

  _openRoot(screen) {
    if (!this.isOpen) this._show();
    this.stack = [screen];
    this.pauseIndex = 0;
    this._draw();
  }

  _push(screen) {
    if (!this.isOpen) this._show();
    if (this.stack[this.stack.length - 1] !== screen) this.stack.push(screen);
    this._draw();
  }

  _show() {
    const a = document.activeElement;
    this.returnFocus = a && a !== document.body && !this.root.contains(a) ? a : null;
    this.root.classList.add('hs-menu--open');
    window.addEventListener('keydown', this._onKey, true);
  }

  _back() {
    this._sound('back');
    const top = this.stack[this.stack.length - 1];
    if (this.stack.length > 1) {
      this.stack.pop();
      this._draw();
    } else if (top === 'pause') {
      this.close();
      if (this.onResume) this.onResume();
    } else {
      this.close();
    }
  }

  _draw() {
    const screen = this.stack[this.stack.length - 1];
    this.panel.className = 'hs-mpanel hs-mpanel--' + screen;
    this.root.setAttribute('aria-label', screen === 'pause' ? 'Paused' : screen === 'settings' ? 'Settings' : screen === 'credits' ? 'Credits' : screen === 'players' ? 'Players' : screen === 'report' ? 'Report a player' : 'Controls');
    if (screen === 'pause') this._drawPause();
    else if (screen === 'players') this._drawPlayers();
    else if (screen === 'report') this._drawReport();
    else if (screen === 'settings') this._drawSettings();
    else if (screen === 'credits') this._drawCredits();
    else this._drawControls();
  }

  _drawPause() {
    this.panel.innerHTML = `
      <div class="hs-mhead"><h2 class="hs-mtitle hs-sign">Paused</h2></div>
      ${this.pauseNote ? `<p class="hs-mnote">${esc(this.pauseNote)}</p>` : ''}
      <div class="hs-mlist">
        <button class="hs-mitem hs-mitem--go" data-hs-nav data-act="resume">Resume</button>
        <button class="hs-mitem" data-hs-nav data-act="restart">Restart run</button>
        ${this.players ? `<button class="hs-mitem" data-hs-nav data-act="players">Players (${this.players.length + 1})</button>` : ''}
        ${this.ghost && this.ghost.show() ? `<button class="hs-mitem" data-hs-nav data-act="ghost" aria-pressed="${this.ghost.on()}">Ghost: ${this.ghost.on() ? 'On' : 'Off'}</button>` : ''}
        <button class="hs-mitem" data-hs-nav data-act="photo">Photo mode</button>
        <button class="hs-mitem" data-hs-nav data-act="garage">Garage</button>
        <button class="hs-mitem" data-hs-nav data-act="settings">Settings</button>
        <button class="hs-mitem" data-hs-nav data-act="controls">Controls</button>
        <button class="hs-mitem" data-hs-nav data-act="credits">Credits</button>
      </div>
      <div class="hs-mfoot">${HINT_LIST}</div>`;
    const items = this._items();
    (items[this.pauseIndex] || items[0]).focus({ preventScroll: true });
  }

  // The others on the highway, each with Mute, Report and Vote to remove.
  _drawPlayers() {
    const list = this.players || [];
    const rows = list.map((p) => {
      const voted = this.voted.has(p.id);
      return `<div class="hs-prow"><span class="hs-prow__n">${esc(p.name)}</span>
        ${p.guest ? '' : `<button class="hs-mback hs-mback--plain" data-hs-nav data-act="mute" data-id="${p.id}" aria-pressed="${!!p.muted}">${p.muted ? 'Muted' : 'Mute'}</button>`}
        ${p.guest || this.guest ? '' : `<button class="hs-mback hs-mback--plain" data-hs-nav data-act="report" data-id="${p.id}">Report</button>`}
        ${this.guest ? '' : `<button class="hs-mback hs-mback--plain" data-hs-nav data-act="kick" data-id="${p.id}"${voted ? ' aria-pressed="true"' : ''}>${voted ? 'Voted' : 'Vote to remove'}</button>`}</div>`;
    }).join('');
    this.panel.innerHTML = `
      <div class="hs-mhead"><h2 class="hs-mtitle hs-sign">Players</h2><span class="hs-mnote">You and ${list.length} other${list.length === 1 ? '' : 's'} on the highway</span></div>
      <div class="hs-mbody">${rows || '<p class="hs-mnote">Nobody else is on the highway yet.</p>'}
        <p class="hs-mnote">${this.guest ? 'Sign in to Kerro to chat and to report players.' : 'Reports go to the people who run Kerro, with what the player said last.'}</p>
        ${shareLink() ? '<button class="hs-mitem hs-mitem--invite" data-hs-nav data-act="invite">Invite friends</button><p class="hs-mnote hs-minvite" role="status" aria-live="polite"></p>' : ''}</div>
      <div class="hs-mfoot"><button class="hs-mback" data-hs-nav data-act="back">Back</button>${HINT_LIST}</div>`;
    this._items()[0].focus({ preventScroll: true });
  }

  _drawReport() {
    const p = (this.players || []).find((x) => x.id === this.reportOn);
    const items = REPORT_REASONS.map(([id, label]) => `<button class="hs-mitem" data-hs-nav data-act="reason" data-reason="${id}">${esc(label)}</button>`).join('');
    this.panel.innerHTML = `
      <div class="hs-mhead"><h2 class="hs-mtitle hs-sign">Report</h2><span class="hs-mnote">${esc(p ? p.name : 'Player')}: what is wrong?</span></div>
      <div class="hs-mlist">${items}</div>
      <div class="hs-mfoot"><button class="hs-mback" data-hs-nav data-act="back">Back</button>${HINT_LIST}</div>`;
    this._items()[0].focus({ preventScroll: true });
  }

  _drawSettings() {
    const s = this.save.settings;
    let rows = '';
    for (const def of SETTINGS) {
      if (def.group) { rows += `<h3 class="hs-h"><span>${esc(def.group)}</span></h3>`; continue; }
      let control;
      if (def.range) {
        control = `<div class="hs-range" data-range="${def.key}"><div class="hs-range__track"><div class="hs-range__fill"></div></div><span class="hs-range__v"></span></div>`;
      } else {
        control = `<div class="hs-seg">${def.opts.map(([v, label], i) =>
          `<button type="button" tabindex="-1" role="radio" data-set="${def.key}" data-i="${i}" aria-checked="${s[def.key] === v}">${esc(label)}</button>`).join('')}</div>`;
      }
      rows += `<div class="hs-set" data-hs-nav tabindex="0" data-key="${def.key}" role="${def.range ? 'slider' : 'radiogroup'}" aria-label="${esc(def.label)}">
        <span class="hs-set__l">${esc(def.label)}${def.note ? `<small>${esc(def.note)}</small>` : ''}</span>${control}</div>`;
    }
    if (this.tools && this.tools.length) {
      rows += `<h3 class="hs-h"><span>Owner tools</span></h3><p class="hs-tools__note" aria-live="polite">On this machine only: these change the save in this browser and never reach the site.</p>`;
      for (const [id, label] of this.tools) rows += `<button type="button" class="hs-tool${id === 'reset' ? ' hs-tool--warn' : ''}" data-hs-nav data-act="tool" data-tool="${esc(id)}">${esc(label)}</button>`;
    }
    this.panel.innerHTML = `
      <div class="hs-mhead"><h2 class="hs-mtitle hs-sign">Settings</h2><span class="hs-mnote">Changes apply straight away</span></div>
      <div class="hs-mbody"><div class="hs-sets">${rows}</div></div>
      <div class="hs-mfoot"><button class="hs-mback" data-hs-nav data-act="back">Back</button><button class="hs-mback hs-mback--plain" data-hs-nav data-act="credits">Credits</button>${HINT_SET}</div>`;
    this._syncRange('master'); this._syncRange('music');
    this._items()[0].focus({ preventScroll: true });
  }

  _drawControls() {
    let rows = `<div class="hs-ctl__h">Action</div><div class="hs-ctl__h">Keyboard</div><div class="hs-ctl__h">Gamepad</div>`;
    CONTROLS.forEach(([action, note, keys, pad], i) => {
      const odd = i % 2 === 0 ? ' hs-odd' : '';
      rows += `<div class="hs-ctl__a${odd}"><span>${esc(action)}</span>${note ? `<small>${esc(note)}</small>` : ''}</div>`
        + `<div class="${odd}">${tokens(keys)}</div><div class="hs-ctl__g${odd}">${tokens(pad)}</div>`;
    });
    this.panel.innerHTML = `
      <div class="hs-mhead"><h2 class="hs-mtitle hs-sign">Controls</h2></div>
      <div class="hs-mbody"><div class="hs-ctl">${rows}</div></div>
      <div class="hs-mfoot"><button class="hs-mback" data-hs-nav data-act="back">Back</button></div>`;
    this._items()[0].focus({ preventScroll: true });
  }

  // Who made the models, pictures, music, sounds, type and code (credits.js).
  _drawCredits() {
    const frame = (body) => `
      <div class="hs-mhead"><h2 class="hs-mtitle hs-sign">Credits</h2><span class="hs-mnote">Highway Swerve, made for Kerro</span></div>
      <div class="hs-mbody"><div class="hs-cred" tabindex="-1">${body}</div></div>
      <div class="hs-mfoot"><button class="hs-mback" data-hs-nav data-act="back">Back</button></div>`;
    this.panel.innerHTML = frame('');
    this._items()[0].focus({ preventScroll: true });
    credits().then((list) => {
      if (this.stack[this.stack.length - 1] !== 'credits') return;
      const body = list.map(([title, rows]) => `<h3 class="hs-h"><span>${esc(title)}</span></h3>` + rows.map(([what, who, lic]) =>
        `<div class="hs-cred__row"><span class="hs-cred__what">${esc(what)}</span><span class="hs-cred__who">${esc(who)}</span><span class="hs-cred__lic">${esc(lic)}</span></div>`).join('')).join('');
      this.panel.querySelector('.hs-cred').innerHTML = body;
    });
  }

  // Settings -------------------------------------------------------------------

  _set(key, value) {
    if (this.save.settings[key] === value) return;
    this.save.setSetting(key, value);
    this._sound('move');
    const def = SETTINGS.find((d) => d.key === key);
    if (def.range) this._syncRange(key);
    else {
      for (const b of this.panel.querySelectorAll(`[data-set="${key}"]`)) {
        b.setAttribute('aria-checked', String(def.opts[+b.dataset.i][0] === value));
      }
    }
    if (this.onSettingsChanged) this.onSettingsChanged(this.save.settings);
  }

  _syncRange(key) {
    const el = this.panel.querySelector(`[data-range="${key}"]`);
    if (!el) return;
    const v = Math.max(0, Math.min(1, +this.save.settings[key] || 0));
    el.querySelector('.hs-range__fill').style.transform = `scaleX(${v})`;
    el.querySelector('.hs-range__v').textContent = Math.round(v * 100) + '%';
    const row = el.closest('.hs-set');
    row.setAttribute('aria-valuemin', '0');
    row.setAttribute('aria-valuemax', '100');
    row.setAttribute('aria-valuenow', String(Math.round(v * 100)));
  }

  // dir: -1 / +1 from Left / Right; Enter passes +1 with wrap.
  _adjust(row, dir, wrap) {
    const def = SETTINGS.find((d) => d.key === row.dataset.key);
    const cur = this.save.settings[def.key];
    if (def.range) {
      const v = Math.round((Math.max(0, Math.min(1, (+cur || 0) + dir * def.step))) * 100) / 100;
      this._set(def.key, v);
      return;
    }
    let i = def.opts.findIndex(([v]) => v === cur) + dir;
    if (wrap) i = (i + def.opts.length) % def.opts.length;
    i = Math.max(0, Math.min(def.opts.length - 1, i));
    this._set(def.key, def.opts[i][0]);
  }

  // An owner tool (ownertools.js). Start over wipes this browser's save, so it asks first: the
  // first press only changes its words, a second within 5 s does it.
  _tool(btn) {
    const id = btn.dataset.tool, note = this.panel.querySelector('.hs-tools__note');
    if (!this.onTool) return;
    if (id === 'reset' && !(this.toolAsk && performance.now() - this.toolAsk < 5000)) {
      this.toolAsk = performance.now();
      btn.textContent = 'Sure? Press again to wipe this browser\'s save';
      btn.setAttribute('aria-pressed', 'mixed');
      setTimeout(() => { if (btn.isConnected && performance.now() - this.toolAsk >= 4900) { btn.textContent = 'Start over'; btn.removeAttribute('aria-pressed'); this.toolAsk = 0; } }, 5000);
      return;
    }
    this.toolAsk = 0;
    const r = this.onTool(id) || {};
    if (note) note.textContent = r.text || '';
  }

  // Input ----------------------------------------------------------------------

  _items() { return [...this.panel.querySelectorAll('[data-hs-nav]')]; }
  _sound(kind) { if (this.audio) this.audio.play('ui', { kind }); }

  _onClick(e) {
    const seg = e.target.closest('[data-set]');
    if (seg) {
      const def = SETTINGS.find((d) => d.key === seg.dataset.set);
      seg.closest('.hs-set').focus({ preventScroll: true });
      this._set(def.key, def.opts[+seg.dataset.i][0]);
      return;
    }
    const t = e.target.closest('[data-act]');
    if (!t) return;
    const act = t.dataset.act;
    if (act === 'back') return this._back();
    this._sound('select');
    if (act === 'resume') { this.close(); if (this.onResume) this.onResume(); }
    else if (act === 'restart') { this.close(); if (this.onRestart) this.onRestart(); }
    else if (act === 'garage') { this.close(); if (this.onGarage) this.onGarage(); }
    else if (act === 'photo') { this.close(); if (this.onPhoto) this.onPhoto(); }
    // a time trial's ghost (main.js sets this.ghost to trial.js ghostSwitch): on or off, kept
    else if (act === 'ghost' && this.ghost) {
      this.ghost.set(!this.ghost.on());
      t.textContent = `Ghost: ${this.ghost.on() ? 'On' : 'Off'}`;
      t.setAttribute('aria-pressed', String(this.ghost.on()));
    }
    else if (act === 'invite') {
      const note = this.panel.querySelector('.hs-minvite');
      invite().then((r) => { if (note && note.isConnected) note.textContent = inviteNote(r) || ''; });
    }
    else if (act === 'tool') this._tool(t);
    else if (act === 'players') { this.pauseIndex = this._items().indexOf(t); this.stack.push('players'); this._draw(); }
    else if (act === 'report') { this.reportOn = +t.dataset.id; this.stack.push('report'); this._draw(); }
    else if (act === 'reason') { if (this.onReport && this.reportOn != null) this.onReport(this.reportOn, t.dataset.reason); this.stack.pop(); this._draw(); }
    else if (act === 'mute') {
      const p = (this.players || []).find((x) => x.id === +t.dataset.id);
      if (!p || !this.onMute) return;
      p.muted = this.onMute(p.name);
      t.textContent = p.muted ? 'Muted' : 'Mute'; t.setAttribute('aria-pressed', String(p.muted));
    }
    else if (act === 'kick') {
      const id = +t.dataset.id;
      if (this.voted.has(id)) return;
      this.voted.add(id);
      if (this.onKick) this.onKick(id);
      t.textContent = 'Voted'; t.setAttribute('aria-pressed', 'true');
    }
    else if (act === 'settings' || act === 'controls' || act === 'credits') {
      this.pauseIndex = this._items().indexOf(t);
      this.stack.push(act);
      this._draw();
    }
  }

  _onDrag(e) {
    const range = e.type === 'pointerdown' ? e.target.closest('[data-range]') : this.dragging;
    if (!range) return;
    if (e.type === 'pointerdown') {
      this.dragging = range;
      range.closest('.hs-set').focus({ preventScroll: true });
      e.preventDefault();
    }
    const r = range.querySelector('.hs-range__track').getBoundingClientRect();
    const v = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
    this._set(range.dataset.range, Math.round(v * 20) / 20);
  }

  _onKey(e) {
    if (!this.isOpen || e.metaKey || e.ctrlKey || e.altKey) return;
    const act = KEYS[e.key];
    if (!act) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (act === 'back') { if (!e.repeat) this._back(); return; }

    // a screen that is one long list with a single button (Credits): the arrows scroll it
    const body = this.panel.querySelector('.hs-mbody');
    if (body && this.stack[this.stack.length - 1] === 'credits' && (act === 'up' || act === 'down')) {
      body.scrollBy({ top: (act === 'down' ? 1 : -1) * body.clientHeight * 0.35, behavior: 'smooth' });
      return;
    }
    const items = this._items();
    if (!items.length) return;
    let i = items.indexOf(document.activeElement);
    if (i < 0) { items[0].focus({ preventScroll: true }); return; }
    const cur = items[i];
    const isSetting = cur.classList.contains('hs-set');

    if (act === 'up' || act === 'down') {
      i = (i + (act === 'down' ? 1 : -1) + items.length) % items.length;
      items[i].focus({ preventScroll: true });
      items[i].scrollIntoView({ block: 'nearest' });
      this._sound('move');
    } else if (act === 'left' || act === 'right') {
      if (isSetting) this._adjust(cur, act === 'right' ? 1 : -1, false);
    } else if (act === 'ok') {
      if (e.repeat) return;
      if (isSetting) {
        const def = SETTINGS.find((d) => d.key === cur.dataset.key);
        if (!def.range) this._adjust(cur, 1, true);
      } else {
        cur.click();
      }
    }
  }
}

// Loading screen (loading.js): the sign and the bar, then the instrument cluster. Appends itself to
// `root`; done() starts the engine and fades it out. opts: loading.js makeLoading's.
export function createLoading(root, opts) { return makeLoading(root, BRAND_HTML, opts); }
