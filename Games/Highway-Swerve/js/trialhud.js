// The time trial's HUD (css/trial.css), inside the game's HUD layer (#hud): the start lights,
// the clock at the bottom centre, the Target / Best / Time box at the top left, the floating
// checkpoint marker over the road, the split pop-ups, and the results screen at the finish.
// trial.js owns the timing; this file only draws what it is given.
import { MEDALS, fmt, fmtDelta } from './trialdata.js';

const REDUCED = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };
const NAV = {
  ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right',
  w: 'up', s: 'down', a: 'left', d: 'right', W: 'up', S: 'down', A: 'left', D: 'right',
  Enter: 'ok', ' ': 'ok', Escape: 'back',
};
const POP_LIFE = 2600;          // ms a split stays up
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const medalDot = (rank) => (rank > 0 ? `<i class="hs-tt-medal hs-tt-medal--${MEDALS[rank - 1].id}" aria-hidden="true"></i>` : '<i class="hs-tt-medal hs-tt-medal--none" aria-hidden="true"></i>');
const M_TO_FT = 3.28084;

export class TrialHud {
  // on: { retry(), garage(), ghost() -> new state }
  constructor(root, on) {
    this.root = root;
    this.on = on;
    this.backLabel = 'Garage';        // the results screen's way out (trial.js start: 'Car park' from the car park)
    const el = document.createElement('div');
    el.className = 'hs-tt';
    el.innerHTML = `
      <div class="hs-tt-lights" data-lit="0" aria-hidden="true"><div class="hs-tt-lights__box"><i></i><i></i><i></i></div><div class="hs-tt-lights__n"></div></div>
      <div class="hs-tt-box" aria-hidden="true">
        <div class="hs-tt-box__title"><b class="hs-tt-route"></b><span class="hs-tt-tier"></span></div>
        <div class="hs-tt-row hs-tt-row--lap"><span>Lap</span><b class="hs-tt-lap">1/1</b></div>
        <div class="hs-tt-row hs-tt-row--target"><span>${medalDot(0)}Target</span><b class="hs-tt-target">--:--.---</b></div>
        <div class="hs-tt-row"><span>Best</span><b class="hs-tt-best">--:--.---</b></div>
        <div class="hs-tt-row hs-tt-row--time"><span>Time</span><b class="hs-tt-time">00:00.000</b></div>
        <div class="hs-tt-row hs-tt-row--split"><span class="hs-tt-splitl">Split</span><b class="hs-tt-split"></b></div>
      </div>
      <div class="hs-tt-mark" aria-hidden="true"><div class="hs-tt-mark__d"></div><div class="hs-tt-mark__l"></div><i class="hs-tt-mark__pole"></i></div>
      <div class="hs-tt-pop" aria-live="polite"><span class="hs-tt-pop__l"></span><b class="hs-tt-pop__d"></b></div>
      <div class="hs-tt-clock" aria-hidden="true">
        <div class="hs-tt-clock__best"><span>Current best</span><b class="hs-tt-cbest">--:--.---</b></div>
        <div class="hs-tt-clock__mode"><i class="hs-tt-flag"></i>Time Trial</div>
        <div class="hs-tt-clock__t">00:00.000</div>
      </div>
      <div class="hs-tt-res" role="dialog" aria-label="Time trial result"></div>`;
    root.appendChild(el);
    this.el = el;
    const q = (s) => el.querySelector(s);
    this.$ = {
      lights: q('.hs-tt-lights'), lightsN: q('.hs-tt-lights__n'),
      route: q('.hs-tt-route'), tier: q('.hs-tt-tier'), target: q('.hs-tt-target'), targetRow: q('.hs-tt-row--target'),
      lapRow: q('.hs-tt-row--lap'), lap: q('.hs-tt-lap'),
      best: q('.hs-tt-best'), time: q('.hs-tt-time'), splitRow: q('.hs-tt-row--split'), splitL: q('.hs-tt-splitl'), split: q('.hs-tt-split'),
      mark: q('.hs-tt-mark'), markD: q('.hs-tt-mark__d'), markL: q('.hs-tt-mark__l'), pole: q('.hs-tt-mark__pole'),
      pop: q('.hs-tt-pop'), popL: q('.hs-tt-pop__l'), popD: q('.hs-tt-pop__d'),
      cbest: q('.hs-tt-cbest'), clock: q('.hs-tt-clock__t'), res: q('.hs-tt-res'),
    };
    this.last = {};
    this._onKey = this._onKey.bind(this);
    this.$.res.addEventListener('click', (e) => { const b = e.target.closest('[data-tt]'); if (b) this._act(b.dataset.tt); });
    this.$.res.addEventListener('pointerover', (e) => { const b = e.target.closest('[data-tt]'); if (b && e.pointerType !== 'touch') b.focus({ preventScroll: true }); });
    this.show(false);
  }

  show(on) {
    this.el.style.display = on ? '' : 'none';
    this.root.classList.toggle('hs-hud--trial', !!on);
    if (!on) this.results(null);
  }

  // A new run on the line: { route, tier, best, laps (0: not a circuit) }.
  start({ routeName, tier, best, laps = 0 }) {
    this.show(true);
    this.last = {};
    this.laps = laps;
    this.$.lapRow.style.display = laps > 0 ? '' : 'none';
    this.$.lap.textContent = `1/${laps}`;
    this.$.route.textContent = routeName;
    this.$.tier.textContent = tier;
    this.$.best.textContent = fmt(best);
    this.$.cbest.textContent = best ? fmt(best) : 'No time set';
    this.$.splitRow.classList.remove('hs-tt-row--on');
    this.$.pop.classList.remove('hs-tt-pop--on');
    this.$.lights.dataset.lit = '0';
    this.$.lightsN.textContent = '';
    this.worldState = null;
    this.el.classList.add('hs-tt--count');
    this.el.classList.remove('hs-tt--go', 'hs-tt--done');
    clearTimeout(this.goTimer); clearTimeout(this.popTimer);
    this.results(null);
  }

  // The best after a finish (a new one shows at once in the boxes).
  setBest(best) {
    this.$.best.textContent = fmt(best);
    this.$.cbest.textContent = best ? fmt(best) : 'No time set';
  }

  // The lights: n = 3, 2, 1, then 0 for GO.
  count(n) {
    const L = this.$.lights;
    if (n > 0) {
      L.dataset.lit = String(4 - n);
      this.$.lightsN.textContent = n;
    } else {
      L.dataset.lit = 'go';
      this.$.lightsN.textContent = 'GO';
      this.el.classList.remove('hs-tt--count');
      this.el.classList.add('hs-tt--go');
      clearTimeout(this.goTimer);
      this.goTimer = setTimeout(() => this.el.classList.remove('hs-tt--go'), 1100);
    }
    if (!REDUCED.matches) this.$.lightsN.animate([{ transform: 'scale(1.5)', opacity: 0 }, { transform: 'scale(1)', opacity: 1 }], { duration: 260, easing: 'cubic-bezier(.2,.8,.3,1)' });
  }

  // A checkpoint: { i, n, time, delta (null: no best yet), label, short (its names), lap (on a
  // circuit's lap line: { n, time } the lap just done) }.
  split({ i, n, time, delta, label = null, short = null, lap = null }) {
    const cls = delta == null ? '' : delta <= 0 ? 'hs-tt--ahead' : 'hs-tt--behind';
    const text = delta == null ? fmt(time) : fmtDelta(delta);
    this.$.popL.textContent = lap ? `Lap ${lap.n} · ${fmt(lap.time)}` : label || `Checkpoint ${i + 1}/${n}`;
    this.$.popD.textContent = text;
    this.$.pop.className = `hs-tt-pop hs-tt-pop--on ${cls}`;
    this.$.splitL.textContent = short || `Split ${i + 1}/${n}`;
    this.$.split.textContent = text;
    this.$.split.className = `hs-tt-split ${cls}`;
    this.$.splitRow.classList.add('hs-tt-row--on');
    if (!REDUCED.matches) this.$.pop.animate([{ transform: 'translate(-50%, 30%) scale(0.9)', opacity: 0 }, { transform: 'translate(-50%, 0) scale(1)', opacity: 1 }], { duration: 220, easing: 'cubic-bezier(.2,.8,.3,1)' });
    clearTimeout(this.popTimer);
    this.popTimer = setTimeout(() => this.$.pop.classList.remove('hs-tt-pop--on'), POP_LIFE);
  }

  // Every frame: { time, target {rank, time} | null, marker {x, y, foot, d, label} | null, units }.
  frame({ time, target, marker, units, done, lap = 0 }) {
    const L = this.last, $ = this.$;
    if (lap !== L.lap) { L.lap = lap; if (this.laps > 0) $.lap.textContent = `${lap}/${this.laps}`; }
    const ms = Math.floor(time * 1000);
    if (ms !== L.ms) { L.ms = ms; const t = fmt(time); $.clock.textContent = t; $.time.textContent = t; }
    const tk = target ? target.rank * 1e6 + target.time : -1;
    if (tk !== L.tk) {
      L.tk = tk;
      $.target.textContent = target ? fmt(target.time) : '--:--.---';
      $.targetRow.querySelector('.hs-tt-medal').className = `hs-tt-medal hs-tt-medal--${target ? MEDALS[target.rank - 1].id : 'none'}`;
    }
    if (done !== L.done) { L.done = done; this.el.classList.toggle('hs-tt--done', !!done); }
    // the floating marker: a label over the road with a pole down to it
    if (!marker) { if (L.mk !== false) { L.mk = false; $.mark.style.display = 'none'; } return; }
    if (L.mk !== true) { L.mk = true; $.mark.style.display = 'block'; }
    const W = this.root.clientWidth || innerWidth, H = this.root.clientHeight || innerHeight;
    const x = (marker.x * 0.5 + 0.5) * W, y = (-marker.y * 0.5 + 0.5) * H, fy = (-marker.foot * 0.5 + 0.5) * H;
    $.mark.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
    $.pole.style.height = `${Math.max(0, fy - y).toFixed(1)}px`;
    const dist = units === 'mph' ? `${Math.max(0, Math.round(marker.d * M_TO_FT / 10) * 10)} FT` : `${Math.max(0, Math.round(marker.d))} M`;
    if (dist !== L.dist) { L.dist = dist; $.markD.textContent = dist; }
    if (marker.label !== L.ml) { L.ml = marker.label; $.markL.textContent = marker.label; $.mark.classList.toggle('hs-tt-mark--finish', marker.label === 'Finish'); }
  }

  // The results screen, or null to take it down.
  // r: { routeName, tier, time, prevBest, best, newBest, medal, times[], earnedBefore, cash, xp, splits[], bestSplits[], ghost, hasGhost, carName }
  results(r) {
    const el = this.$.res;
    if (!r) {
      if (this.resOpen) { this.resOpen = false; window.removeEventListener('keydown', this._onKey, true); }
      el.classList.remove('hs-tt-res--on');
      el.innerHTML = '';
      return;
    }
    const medal = r.medal > 0 ? MEDALS[r.medal - 1] : null;
    const ladder = !r.times ? '' : MEDALS.map((m, i) => {      // no table yet: a new track before its medal run
      const got = r.time <= r.times[i];
      return `<li class="hs-tt-lad${got ? ' hs-tt-lad--got' : ''}${r.medal === i + 1 ? ' hs-tt-lad--now' : ''}">${medalDot(i + 1)}<span>${m.name}</span><b>${fmt(r.times[i])}</b>${got ? '<em>✓</em>' : `<em class="hs-tt-gap">+${(r.time - r.times[i]).toFixed(3)}</em>`}</li>`;
    }).join('');
    const rows = r.splits.map((t, i) => {
      const b = r.bestSplits ? r.bestSplits[i] : null, d = b != null ? t - b : null;
      return `<tr><th>${i < r.splits.length - 1 ? esc(r.labels ? r.labels[i] : `CP ${i + 1}`) : 'Finish'}</th><td>${fmt(t)}</td><td>${b != null ? fmt(b) : '—'}</td><td class="${d == null ? '' : d <= 0 ? 'hs-tt--ahead' : 'hs-tt--behind'}">${d == null ? '—' : fmtDelta(d)}</td></tr>`;
    }).join('');
    const paid = r.cash > 0 || r.xp > 0
      ? `<span class="hs-tt-pay__cash">+$${String(r.cash).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}</span><span class="hs-tt-pay__xp">+${r.xp} XP</span>`
      : `<span class="hs-tt-pay__none">${r.medal > 0 ? 'Medal already paid' : 'No medal: no prize'}</span>`;
    el.innerHTML = `
      <div class="hs-tt-res__head">
        <span class="hs-tt-res__tag">${esc(r.routeName)} · ${esc(r.tier)} class</span>
        <div class="hs-tt-res__time">${fmt(r.time)}</div>
        <div class="hs-tt-res__sub">${r.newBest ? `<b class="hs-tt-new">${r.prevBest ? `New best · ${fmtDelta(r.time - r.prevBest)}` : 'First time set'}</b>` : `Best ${fmt(r.best)} · ${fmtDelta(r.time - r.best)}`}</div>
      </div>
      <div class="hs-tt-res__medal${medal ? ` hs-tt-res__medal--${medal.id}` : ''}">${medalDot(r.medal)}<span>${medal ? `${medal.name} medal` : 'No medal'}</span></div>
      <div class="hs-tt-res__cols">
        <ol class="hs-tt-ladder">${ladder}</ol>
        <table class="hs-tt-splits"><thead><tr><th></th><th>Run</th><th>Best</th><th>±</th></tr></thead><tbody>${rows}</tbody></table>
      </div>
      <div class="hs-tt-pay">${paid}</div>
      <div class="hs-tt-res__world">${this._worldHtml()}</div>
      <div class="hs-tt-res__btns">
        <button class="hs-tt-btn hs-tt-btn--go" data-tt="retry" data-tt-default>Retry</button>
        <button class="hs-tt-btn" data-tt="ghost" aria-pressed="${!!r.ghost}">Ghost: ${r.ghost ? 'On' : 'Off'}</button>
        <button class="hs-tt-btn" data-tt="garage">${esc(this.backLabel)}</button>
      </div>
      <div class="hs-tt-res__hint"><kbd class="hs-key">←</kbd><kbd class="hs-key">→</kbd><span>Move</span><kbd class="hs-key">Enter</kbd><span>Select</span><kbd class="hs-key">Esc</kbd><span>${esc(this.backLabel)}</span></div>`;
    el.classList.add('hs-tt-res--on');
    if (!REDUCED.matches) el.animate([{ opacity: 0, transform: 'translate(-50%, -46%)' }, { opacity: 1, transform: 'translate(-50%, -50%)' }], { duration: 320, easing: 'cubic-bezier(.2,.8,.3,1)' });
    if (!this.resOpen) { this.resOpen = true; window.addEventListener('keydown', this._onKey, true); }
    el.querySelector('[data-tt-default]').focus({ preventScroll: true });
  }

  get resultsOpen() { return !!this.resOpen; }

  // The online board's line on the results (main.js postTrial, lbapi.js): null hides it, else
  // { state: 'posting' | 'rank' (rank, of, improved, tier) | 'signedout' | 'later' | 'refused' | 'offline' }.
  world(w) {
    this.worldState = w;
    const el = this.$.res.querySelector('.hs-tt-res__world');
    if (!el) return;
    const had = el.contains(document.activeElement);
    el.innerHTML = this._worldHtml();
    if (had) { const b = this.$.res.querySelector('[data-tt-default]'); if (b) b.focus({ preventScroll: true }); }
  }

  _worldHtml() {
    const w = this.worldState;
    if (!w) return '';
    const num = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    if (w.state === 'posting') return '<span class="hs-tt-world">Posting to the world board…</span>';
    if (w.state === 'rank' && w.rank) return `<span class="hs-tt-world hs-tt-world--rank"><small>World board · ${esc(w.tier)} class</small><b>#${num(w.rank)}</b><span>of ${num(w.of)}</span>${w.improved ? '<em>New best posted</em>' : ''}</span>`;
    if (w.state === 'signedout') return '<button class="hs-tt-btn hs-tt-btn--signin" data-tt="signin">Sign in / Sign up to save your times</button>';
    if (w.state === 'later') return '<span class="hs-tt-world">The world board is busy: this time posts next time you open the boards.</span>';
    if (w.state === 'refused') return '<span class="hs-tt-world">The world board did not take this time.</span>';
    if (w.state === 'offline') return '<span class="hs-tt-world">The world board could not be reached.</span>';
    return '';
  }

  _act(a) {
    if (a === 'retry') this.on.retry();
    else if (a === 'garage') this.on.garage();
    else if (a === 'signin') { if (this.on.signin) this.on.signin(); }
    else if (a === 'ghost') {
      const now = this.on.ghost();
      const b = this.$.res.querySelector('[data-tt="ghost"]');
      if (b) { b.textContent = `Ghost: ${now ? 'On' : 'Off'}`; b.setAttribute('aria-pressed', String(now)); }
    }
  }

  // Keyboard and gamepad (forwarded as keys while main has the input in menu mode).
  _onKey(e) {
    if (!this.resOpen || e.metaKey || e.ctrlKey || e.altKey) return;
    const act = NAV[e.key];
    if (!act) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.repeat && (act === 'ok' || act === 'back')) return;
    if (act === 'back') { this._act('garage'); return; }
    const btns = [...this.$.res.querySelectorAll('[data-tt]')];
    let i = btns.indexOf(document.activeElement);
    if (act === 'ok') { (btns[i] || btns[0]).click(); return; }
    if (i < 0) i = 0;
    else i = (i + (act === 'right' || act === 'down' ? 1 : -1) + btns.length) % btns.length;
    btns[i].focus({ preventScroll: true });
    if (this.on.move) this.on.move();
  }
}
