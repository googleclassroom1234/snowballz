// The Steal the Heat modes' interface (heat.js): wanted stars and the eye at top centre,
// HOT and BANKED money top right, the bust meter, signs for the next safehouse or
// roadblock, the big moments (BANKED, BUSTED, a crash's loss), and the run-end screen
// with the run stats. Styles: css/heat.css.
import { loadRuns, summarize } from './heat.js';

const money = (n) => (n < 0 ? '-$' : '$') + Math.round(Math.abs(n)).toLocaleString('en-US');
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const secs = (s) => (s == null ? '–' : s < 60 ? `${Math.round(s)} s` : `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`);
// The names over the other drivers (tags): out to far metres (fading over the last fade), what they
// carry inside near, at most this many at once.
export const TAG = { far: 150, near: 60, fade: 30, most: 5 };
const REDUCED = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };

const EYE_OPEN = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12c2.6-4.6 6-7 10-7s7.4 2.4 10 7c-2.6 4.6-6 7-10 7s-7.4-2.4-10-7Z" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="12" cy="12" r="3.4" fill="currentColor"/></svg>';
const EYE_SHUT = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 10c2.6 4 6 6 10 6s7.4-2 10-6" fill="none" stroke="currentColor" stroke-width="2"/><path d="M5 13.5 3.5 16M9 15.4 8.4 18M15 15.4l.6 2.6M19 13.5l1.5 2.5" stroke="currentColor" stroke-width="2"/></svg>';

export class HeatHud {
  constructor(hudRoot) {
    this.root = hudRoot;
    const el = document.createElement('div');
    el.className = 'hsh';
    el.innerHTML = `
      <div class="hsh-top">
        <div class="hsh-stars" aria-label="Wanted stars">${'<i>★</i>'.repeat(5)}</div>
        <div class="hsh-eye" title="Seen or unseen"><svg class="hsh-ring" viewBox="0 0 40 40"><circle cx="20" cy="20" r="17"/></svg><span class="hsh-eye__i"></span></div>
      </div>
      <div class="hsh-money">
        <div class="hsh-hot"><small>Hot</small><b>$0</b></div>
        <div class="hsh-bank"><small>Banked</small><b>$0</b></div>
        <div class="hsh-wanted"></div>
      </div>
      <div class="hsh-bust"><span>Busted in</span><i><b></b></i></div>
      <div class="hsh-sign"><b></b><span></span></div>
      <div class="hsh-big"><small></small><b></b></div>
      <div class="hsh-note"></div>
      <div class="hsh-tags"></div>
      <div class="hsh-lock"><span class="hsh-lock__t"></span><i><b></b></i></div>`;
    hudRoot.appendChild(el);
    const q = (s) => el.querySelector(s);
    this.el = {
      wrap: el, stars: [...el.querySelectorAll('.hsh-stars i')], starsBox: q('.hsh-stars'), eye: q('.hsh-eye'), eyeI: q('.hsh-eye__i'), ring: q('.hsh-ring circle'),
      hot: q('.hsh-hot b'), hotBox: q('.hsh-hot'), bank: q('.hsh-bank b'), wanted: q('.hsh-wanted'),
      bust: q('.hsh-bust'), bustBar: q('.hsh-bust b'), sign: q('.hsh-sign'), signT: q('.hsh-sign b'), signS: q('.hsh-sign span'),
      big: q('.hsh-big'), bigK: q('.hsh-big small'), bigV: q('.hsh-big b'), note: q('.hsh-note'),
    };
    this.el.tags = el.querySelector('.hsh-tags');
    this.el.lock = el.querySelector('.hsh-lock'); this.el.lockT = el.querySelector('.hsh-lock__t'); this.el.lockBar = el.querySelector('.hsh-lock b');
    this.tagEls = new Map();
    this.last = {};
    this.show(false);
  }

  show(on, mode) {
    this.on = on;
    if (!on && this.tagEls) { for (const n of this.tagEls.values()) n.remove(); this.tagEls.clear(); this.lock(null); }
    this.el.wrap.style.display = on ? '' : 'none';
    this.root.classList.toggle('hs-hud--heat', !!on);
    this.el.wrap.dataset.mode = mode || '';
  }

  // s: { stars, seen, cool, hot, banked, bust, sign: { kind, title, sub } | null, wanted }
  frame(s) {
    if (!this.on) return;
    const L = this.last, E = this.el;
    if (L.stars !== s.stars) {
      E.stars.forEach((n, i) => n.classList.toggle('hsh-on', i < s.stars));
      if (s.stars > (L.stars || 0) && !REDUCED.matches) E.starsBox.animate([{ transform: 'scale(1.35)', filter: 'brightness(2)' }, { transform: 'none', filter: 'none' }], { duration: 520, easing: 'cubic-bezier(.2,.8,.3,1)' });
      E.starsBox.classList.toggle('hsh-stars--flash', s.stars > (L.stars || 0));
      clearTimeout(this.flashT); this.flashT = setTimeout(() => E.starsBox.classList.remove('hsh-stars--flash'), 2600);
      L.stars = s.stars;
    }
    const seen = s.stars > 0 && s.seen;
    if (L.seen !== seen || L.active !== s.stars > 0) {
      E.eye.classList.toggle('hsh-eye--seen', seen);
      E.eye.classList.toggle('hsh-eye--off', s.stars === 0);
      E.eyeI.innerHTML = seen ? EYE_OPEN : EYE_SHUT;
      E.eye.title = seen ? 'Seen: police can see you' : s.stars ? 'Unseen: cooling off' : 'Not wanted';
      L.seen = seen; L.active = s.stars > 0;
    }
    const cool = Math.round((s.cool || 0) * 100);
    if (L.cool !== cool) { E.ring.style.strokeDashoffset = String(107 * (1 - cool / 100)); L.cool = cool; }
    const hot = Math.round(s.hot);
    if (L.hot !== hot) { E.hot.textContent = money(hot); E.hotBox.classList.toggle('hsh-hot--on', hot > 0); L.hot = hot; }
    const banked = Math.round(s.banked);
    if (L.banked !== banked) { E.bank.textContent = money(banked); L.banked = banked; }
    const bust = Math.round(s.bust * 200) / 200;
    if (L.bust !== bust) {
      E.bust.classList.toggle('hsh-bust--on', bust > 0);
      E.bustBar.style.transform = `scaleX(${bust})`;
      L.bust = bust;
    }
    const sk = s.sign ? `${s.sign.kind}|${s.sign.title}|${s.sign.sub}` : '';
    if (L.sign !== sk) {
      E.sign.className = 'hsh-sign' + (s.sign ? ` hsh-sign--on hsh-sign--${s.sign.kind}` : '');
      if (s.sign) { E.signT.textContent = s.sign.title; E.signS.textContent = s.sign.sub || ''; }
      L.sign = sk;
    }
    const w = s.wanted || '';
    if (L.wanted !== w) { E.wanted.textContent = w; L.wanted = w; }
  }

  // A big moment: a compact banner high on the screen (BUSTED is large, in the middle). kind: 'bank' | 'bust' | 'loss' | 'star' | 'steal' | 'robbed'.
  big(kind, key, value) {
    const E = this.el;
    E.big.className = `hsh-big hsh-big--on hsh-big--${kind}`;
    E.bigK.textContent = key; E.bigV.textContent = value;
    clearTimeout(this.bigT);
    const at = kind === 'bust' ? 'translate(-50%, -50%)' : 'translateX(-50%)';   // BUSTED is centred, the rest hang from the top
    if (!REDUCED.matches) E.big.animate([{ opacity: 0, transform: `${at} scale(${kind === 'bust' ? 1.4 : 1.15}) skewX(-8deg)` }, { opacity: 1, transform: at }], { duration: 260, easing: 'cubic-bezier(.2,.8,.3,1)' });
    this.bigT = setTimeout(() => { E.big.className = 'hsh-big'; }, kind === 'bust' ? 2300 : 2000);
  }

  // A name over each other driver near enough, and what they carry only close up, as the Roblox version's
  // RivalView does (names to FAR, cash to NEAR) but nearer, since the signs (near.js) and the map name
  // the rest (owner, 2026-12-11: "very cluttered ... they pile up"). Plain type on the scene, no box. The
  // nearest go first, and one that would cover a nearer one is left out, so they never stack up.
  // list: [{ id, x, y (CSS px), d (m), name, hot, wanted, hunt, immune, human }]
  tags(list) {
    list.sort((a, b) => a.d - b.d);
    const seen = new Set(), taken = [];
    let shown = 0;
    for (const t of list) {
      let n = this.tagEls.get(t.id);
      if (!n) { n = document.createElement('div'); n.className = 'hsh-tag'; n.innerHTML = '<b></b><span></span>'; this.el.tags.appendChild(n); this.tagEls.set(t.id, n); n._k = ''; n._a = ''; }
      seen.add(t.id);
      const near = t.d < TAG.near;
      const about = !near ? '' : t.hunt ? 'Hunting you' : t.immune ? (t.human ? 'Safe for now' : 'Just robbed') : `${t.wanted ? 'Wanted  ' : ''}${money(Math.floor(t.hot / 50) * 50)}`;
      const k = `${t.name}|${about}|${t.wanted}|${t.hunt}|${t.immune}|${t.human}`;
      if (n._k !== k) {
        n._k = k;
        n.className = 'hsh-tag' + (t.wanted ? ' hsh-tag--wanted' : '') + (t.hunt ? ' hsh-tag--hunt' : '') + (t.human ? ' hsh-tag--human' : '') + (t.immune ? ' hsh-tag--immune' : '');
        n.firstChild.textContent = t.name;
        n.lastChild.textContent = about;
        n._w = n.offsetWidth; n._h = n.offsetHeight;          // measured when the words change, not each frame
      }
      // the box it takes on the screen (it hangs over its point), kept clear of the nearer ones'
      const x0 = t.x - n._w / 2, y0 = t.y - n._h, x1 = x0 + n._w, y1 = t.y, pad = 3;
      const clear = shown < TAG.most && !taken.some((b) => x0 < b[2] + pad && x1 > b[0] - pad && y0 < b[3] + pad && y1 > b[1] - pad);
      const a = clear ? Math.max(0, Math.min(1, (TAG.far - t.d) / TAG.fade)).toFixed(2) : '0';
      if (n._a !== a) { n._a = a; n.style.opacity = a; }
      if (!clear) continue;
      taken.push([x0, y0, x1, y1]); shown++;
      n.style.transform = `translate(${Math.round(t.x)}px, ${Math.round(t.y)}px) translate(-50%, -100%)`;
    }
    for (const [id, n] of this.tagEls) if (!seen.has(id)) { n.remove(); this.tagEls.delete(id); }
  }

  // Bounty: the lock bar. v: { steal: { name, t, amount } | null, robbed: { name, t } | null }
  lock(v) {
    const E = this.el, r = v && v.robbed, st = v && v.steal;
    const on = r || st;
    E.lock.className = 'hsh-lock' + (on ? ' hsh-lock--on' : '') + (r ? ' hsh-lock--robbed' : '');
    if (!on) return;
    E.lockT.textContent = r ? `${r.name} is robbing you · shake them` : `Stealing from ${st.name} · ${money(st.amount)}`;
    E.lockBar.style.transform = `scaleX(${Math.max(0, Math.min(1, (r || st).t)).toFixed(3)})`;
  }

  // A smaller line under the money: a heat bump, a spike, a hunter.
  note(text, bad) {
    const n = this.el.note;
    n.textContent = text; n.className = 'hsh-note hsh-note--on' + (bad ? ' hsh-note--bad' : '');
    clearTimeout(this.noteT);
    this.noteT = setTimeout(() => { n.className = 'hsh-note'; }, 2200);
  }

  // ---------------------------------------------------------------- run-end screen

  // stats: this run's (heat.js finish()). onClose(): back to the garage.
  summary(stats, onClose) {
    this.closeSummary();
    const runs = loadRuns(), all = summarize(runs.filter((r) => r.mode === stats.mode)) || {};
    const lost = stats.lostBust + stats.lostCrash + stats.lostQuit + (stats.lostStolen || 0);
    const pct = (v) => (v == null ? '–' : Math.round(v * 100) + '%');
    const row = (k, v, cls = '') => `<li class="${cls}"><span>${esc(k)}</span><b>${esc(v)}</b></li>`;
    const box = document.createElement('div');
    box.className = 'hsh-sum';
    box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true'); box.setAttribute('aria-label', 'Run summary');
    box.innerHTML = `
      <div class="hsh-sum__panel">
        <p class="hsh-sum__k">Heat Run · run over</p>
        <div class="hsh-sum__money">
          <div class="hsh-sum__banked"><small>Banked</small><b>${money(stats.bankedPaid || stats.banked)}</b></div>
          <div class="hsh-sum__lost"><small>Lost</small><b>${money(lost)}</b></div>
        </div>
        <div class="hsh-sum__cols">
          <ul>
            ${row('Run', secs(stats.runSeconds))}
            ${row('Distance', (stats.distance / 1000).toFixed(1) + ' km')}
            ${row('Hot cash earned', money(stats.hotEarned))}
            ${row('Lost to busts', money(stats.lostBust))}
            ${row('Lost to crashes', money(stats.lostCrash))}
            ${row('Lost by quitting', money(stats.lostQuit))}
            ${row('Lost to thieves', money(stats.lostStolen || 0))}
          </ul>
          <ul>
            ${row('Banks · busts', `${stats.banks} · ${stats.busts}`)}
            ${row('Crashes at 1★+', String(stats.crashesStarred))}
            ${row('Highest stars', '★'.repeat(stats.highestStars) || '0')}
            ${row('First hot cash', secs(stats.firstHot))}
            ${row('First police', secs(stats.firstPolice))}
            ${row('First bank', secs(stats.firstBank))}
            ${row('Safehouse closed', String(stats.safehouseClosed))}
            ${row('Steals · tries', `${stats.steals} · ${stats.stealAttempts}`) + row('Robbed', String(stats.stealsSuffered)) + row('Wanted', secs(stats.wantedSeconds)) + row('Hunter locks shaken', `${stats.hunterLocksSurvived} / ${stats.hunterLocks}`)}
          </ul>
        </div>
        <p class="hsh-sum__all">${all.runs || 0} run${all.runs === 1 ? '' : 's'} on this device: banked ${pct(all.bankedShare)} of hot cash · median run ${secs(all.medianRunSeconds)}</p>
        <div class="hsh-sum__btns">
          <button class="hsh-btn hsh-btn--go" data-act="close">Continue</button>
        </div>
      </div>`;
    document.body.appendChild(box);
    this.sum = box;
    const button = box.querySelector('[data-act="close"]');
    let returnFocus;
    const close = () => {
      this.closeSummary();
      if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
      if (onClose) onClose();
    };
    button.addEventListener('click', close);
    this.sumKey = (e) => {
      if (!this.sum) return;
      e.stopImmediatePropagation();       // the garage and its dock wait until this is closed
      const k = e.key;
      if (k === 'Escape' || k === 'Enter' || k === ' ') {
        e.preventDefault();
        close();
      } else if (k === 'Tab' || k.startsWith('Arrow') || k === 'a' || k === 'd') {
        e.preventDefault();
        button.focus({ preventScroll: true });
      }
    };
    window.addEventListener('keydown', this.sumKey, true);
    // The garage opens synchronously after showing the summary and focuses Drive.
    queueMicrotask(() => {
      if (this.sum !== box) return;
      returnFocus = document.activeElement;
      button.focus({ preventScroll: true });
    });
  }

  get summaryOpen() { return !!this.sum; }

  closeSummary() {
    if (!this.sum) return;
    window.removeEventListener('keydown', this.sumKey, true);
    this.sum.remove(); this.sum = null;
  }
}

