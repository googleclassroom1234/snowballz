// Garage: the game's front door, laid out after the Roblox version's (2026-12-11). Type is set
// on the picture with no boxes: the game's sign, the level on a route plate and the cash along
// the top; a numbered menu of words down the left (Play, Customise, Race, Crates, Challenges,
// Daily, Leaderboards, Settings) with the records under it; the shown car's details on the
// right (class, rarity and level, its name, the stats as dashed lane lines, top speed and 0 to
// 60, and its build); every car on a rail along the bottom; DRIVE, a highway sign, bottom
// right (or, for a car not yet won, a white plate that opens the car crates). The middle of
// the screen stays clear for the car in the garage. The shared look is the garage kit in
// css/ui.css; this screen's layout is css/garage.css.
//
// One focus system serves mouse, keyboard and gamepad: every control is a
// real <button data-hs-nav>, arrows / WASD move focus spatially, Enter
// activates, Escape steps back to the car rail.
import {
  CARS, UPGRADES, PAINTS, RARITIES, TIER_ORDER, MPS_TO_MPH, MPS_TO_KMH,
  carStats, statBars, carRarity, CAR_LEVELS, metresFor,
} from './data.js';
import { invite, inviteNote, INVITE_SVG } from './invite.js';      // the Invite button: the game's link

const REDUCED = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };
const NOTE_LIFE = 2800;
const KEYS = {
  ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right',
  w: 'up', s: 'down', a: 'left', d: 'right', W: 'up', S: 'down', A: 'left', D: 'right',
  Enter: 'ok', Escape: 'back', u: 'custom', U: 'custom',
};
const DOT = '<i class="hs-gdot" aria-hidden="true">·</i>';
const BARS = [['speed', 'Speed'], ['accel', 'Accel'], ['handling', 'Handling'], ['braking', 'Brakes']];
// The menu: what it opens (a progression screen of meta.js, or the garage's own Customise and
// Settings), its word and its key (meta.js HOTKEYS; U is this file's).
const MENU = [
  ['modes', 'Play', 'M'], ['custom', 'Customise', 'U'], ['races', 'Race', 'R'], ['crates', 'Crates', 'C'],
  ['challenges', 'Challenges', 'H'], ['login', 'Daily', 'L'], ['boards', 'Leaderboards', 'B'], ['settings', 'Settings', ''],
];

const rarityOf = (car) => RARITIES[carRarity(car)] || RARITIES[0];
const rarGrad = (rar) => `linear-gradient(100deg, ${rar.grad.join(', ')})`;
const money = (n) => (n < 0 ? '-$' : '$') + String(Math.round(Math.abs(n))).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const num = (n) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const cardSrc = (id) => 'assets/cars/cards/' + encodeURIComponent(id) + '.webp';

// The swerve arrow from the logo.
const SWERVE_SVG = '<svg viewBox="0 0 40 40" aria-hidden="true"><path d="M11 37V30C11 21 27 22 27 12V9" fill="none" stroke="currentColor" stroke-width="5" stroke-linecap="round"/><path d="M18.5 12.5L27 3L35.5 12.5Z" fill="currentColor"/></svg>';
const BRAND_HTML = `
<div class="hs-brand hs-sign" role="img" aria-label="Highway Swerve">
  ${SWERVE_SVG.replace('currentColor', '#fff').replace('currentColor', '#fff')}
  <div class="hs-brand__txt"><span class="hs-brand__a">HIGHWAY</span><span class="hs-brand__b">SWERVE</span></div>
</div>`;

export class Garage {
  // progress: the player's level, crates, challenges and daily rewards (progress.js), for the top
  // bar and the menu's counts. onOpen(name): open a progression screen (meta.js: 'modes', 'races',
  // 'crates', 'challenges', 'login', 'boards'). onCrates(carId): open the car crates, from the
  // plate of a car not yet won. onCustomise(tab): open the Customise screen for the car driven.
  constructor(root, { save, progress = null, audio = null, onPreview, onDrive, onSettings, onCrates, onCustomise, onOpen } = {}) {
    this.root = root;
    this.save = save;
    this.progress = progress;
    this.audio = audio;
    this.onPreview = onPreview;
    this.onDrive = onDrive;
    this.onSettings = onSettings;
    this.onCrates = onCrates;
    this.onCustomise = onCustomise;
    this.onOpen = onOpen;
    this._open = false;
    this.shownId = save.carId;
    this.lastFocus = null;
    this.lastPreview = '';
    this.cashShown = null;
    this.noteTimer = 0;

    root.classList.add('hs-layer', 'hs-garage');
    this._build();

    root.addEventListener('click', (e) => this._onClick(e));
    root.addEventListener('pointerover', (e) => {
      const t = e.target.closest('[data-hs-nav]');
      if (t && t !== document.activeElement && e.pointerType !== 'touch') t.focus({ preventScroll: true });
    });
    root.addEventListener('focusin', (e) => this._onFocus(e.target.closest('[data-hs-nav]')));
    root.addEventListener('focusout', (e) => { if (!root.contains(e.relatedTarget)) this._onFocus(null); });
    // the rail scrolls sideways under a mouse wheel
    this.el.rail.addEventListener('wheel', (e) => {
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
      e.preventDefault();
      this.el.rail.scrollLeft += e.deltaY;
    }, { passive: false });
    this._onKey = this._onKey.bind(this);
    save.onChange(() => { if (this._open) this._render(); });
  }

  get isOpen() { return this._open; }

  open() {
    if (this._open) return;
    this._open = true;
    this.shownId = this.save.carId;
    this.cashShown = null;
    this.lastPreview = '';
    this.root.classList.add('hs-garage--open');
    window.addEventListener('keydown', this._onKey, true);
    this._render();
    this._preview();
    this.el.go.focus({ preventScroll: true });
    requestAnimationFrame(() => this._keepInView(this.shownId, true));      // after the layer has laid out
  }

  close() {
    if (!this._open) return;
    this._open = false;
    this.root.classList.remove('hs-garage--open');
    window.removeEventListener('keydown', this._onKey, true);
    clearTimeout(this.noteTimer);
    cancelAnimationFrame(this.cashRaf);
    this.el.note.classList.remove('hs-note--on');
    if (this.root.contains(document.activeElement)) document.activeElement.blur();
  }

  // The menu's counts and the level, again (meta.js calls this when progress changes).
  refresh() { if (this._open) { this._renderTop(); this._renderMenu(); } }

  // Build once; _render() only edits text, classes and transforms after this,
  // so focus survives every change.
  _build() {
    // The rail reads by class, Street to Exotic and then the motorcycles, cheapest
    // first in each; CARS keeps its own order.
    const order = CARS.map((c, i) => [c, i]).sort((a, b) => ((a[0].bike ? 1 : 0) - (b[0].bike ? 1 : 0))
      || (TIER_ORDER.indexOf(a[0].tier) - TIER_ORDER.indexOf(b[0].tier)) || (a[0].price - b[0].price) || (a[1] - b[1])).map((p) => p[0]);
    let group = '';
    const cars = order.map((c) => {
      const rar = rarityOf(c);
      const g = c.bike ? 'Motorcycles' : c.tier;
      const first = g !== group;
      group = g;
      return `<button class="hs-rcar${first ? ' hs-rcar--first' : ''}" data-hs-nav data-car="${c.id}" data-grp="${esc(g)}" style="--rc:${rar.color}${rar.grad ? `;--rg:${rarGrad(rar)}` : ''}">
        <span class="hs-rcar__lv hs-label hs-label--accent"></span>
        <img class="hs-rcar__pic" src="${cardSrc(c.id)}" alt="" loading="lazy" decoding="async" draggable="false">
        <span class="hs-rcar__name hs-label hs-label--white"><i class="hs-sq${rar.grad ? ' hs-sq--grad' : ''}"></i><span>${esc(c.name)}</span></span>
      </button>`;
    }).join('');
    const menu = MENU.map(([id, word, key], i) => {
      const act = id === 'custom' || id === 'settings' ? `data-act="${id}"` : `data-open="${id}"`;
      return `<button class="hs-gmenu__item hs-focusbar" data-hs-nav ${act}>
        <span class="hs-gmenu__n hs-label">${String(i + 1).padStart(2, '0')}</span>
        <span class="hs-gmenu__w">${word}</span>
        <b class="hs-gmenu__c hs-badge hs-badge--yellow"></b><span class="hs-gmenu__x hs-label"></span>
        ${key ? `<kbd class="hs-gmenu__k hs-label" aria-hidden="true">${key}</kbd>` : ''}
      </button>`;
    }).join('');
    const bars = BARS.map(([id, label]) =>
      `<span class="hs-gcar__bl hs-label">${label}</span><span class="hs-lanebar" data-bar="${id}"><i></i></span>`).join('');

    this.root.innerHTML = `
      <i class="hs-shade" aria-hidden="true"></i>
      <div class="hs-gtop">
        ${BRAND_HTML}
        <div class="hs-glevel" role="img">
          <b class="hs-route hs-glevel__n"></b>
          <span class="hs-glevel__t"><span class="hs-glevel__xp hs-label"></span><span class="hs-glevel__bar" aria-hidden="true"><i></i></span></span>
        </div>
        <div class="hs-top">
          <button class="hs-gbtn hs-label hs-label--white" data-hs-nav data-act="invite" title="Share the game's link with a friend">${INVITE_SVG}<span>Invite</span></button>
          <div class="hs-cash" aria-label="Cash"><span class="hs-cash__tag">$</span><span class="hs-cash__v">0</span><span class="hs-cash__delta"></span></div>
        </div>
      </div>
      <div class="hs-note" role="status" aria-live="polite"></div>
      <nav class="hs-gmenu" aria-label="Garage">${menu}</nav>
      <section class="hs-grec" aria-label="Records">
        <span class="hs-label">Records</span>
        <div class="hs-stat hs-stat--sm"><span class="hs-stat__l">Best streak</span><span class="hs-stat__v" data-rec="streak"></span></div>
        <div class="hs-stat hs-stat--sm"><span class="hs-stat__l">Best multiplier</span><span class="hs-stat__v" data-rec="mult"></span></div>
        <div class="hs-stat hs-stat--sm"><span class="hs-stat__l">Top speed</span><span class="hs-stat__v"><span data-rec="top"></span><span class="hs-stat__u" data-rec="topu"></span></span></div>
        <div class="hs-stat hs-stat--sm"><span class="hs-stat__l">Driven</span><span class="hs-stat__v"><span data-rec="dist"></span><span class="hs-stat__u" data-rec="distu"></span></span></div>
      </section>
      <section class="hs-gcar" aria-label="Selected car">
        <p class="hs-gcar__line hs-label"></p>
        <h2 class="hs-gcar__name hs-word"></h2>
        <div class="hs-gcar__bars">${bars}</div>
        <div class="hs-gcar__figs">
          <div class="hs-stat"><span class="hs-stat__l">Top speed</span><span class="hs-stat__v"><span data-fig="top"></span><span class="hs-stat__u" data-fig="topu"></span></span></div>
          <div class="hs-stat"><span class="hs-stat__l" data-fig="zl"></span><span class="hs-stat__v"><span data-fig="z"></span><span class="hs-stat__u">s</span></span></div>
        </div>
        <div class="hs-gcar__lv" hidden><span class="hs-label"></span><span class="hs-gcar__lvbar" aria-hidden="true"><i></i></span></div>
        <div class="hs-build" aria-label="Build">
          <button class="hs-build__row hs-focusbar" data-hs-nav data-act="custom" data-tab="paint">
            <span class="hs-build__l hs-label">Paint</span><span class="hs-build__v hs-label hs-label--white" data-build="paint"></span><i class="hs-build__chip"></i>
          </button>
          ${UPGRADES.map((t) => {
            let pips = '';
            for (let i = 1; i < t.levels.length; i++) pips += '<i></i>';
            return `<button class="hs-build__row hs-focusbar" data-hs-nav data-act="custom" data-tab="ups" data-build-up="${t.id}">
            <span class="hs-build__l hs-label">${esc(t.name)}</span><span class="hs-build__v hs-label hs-label--white"></span><span class="hs-build__pips" aria-hidden="true">${pips}</span>
          </button>`;
          }).join('')}
        </div>
      </section>
      <section class="hs-grail" aria-label="Cars">
        <div class="hs-grail__head"><span class="hs-label">Cars <b class="hs-grail__n"></b></span><span class="hs-grail__hint hs-label"></span></div>
        <div class="hs-grail__list">${cars}</div>
      </section>
      <button class="hs-go hs-signbtn" data-hs-nav data-act="go">
        <span><span class="hs-signbtn__main hs-go__main">DRIVE</span><span class="hs-signbtn__sub hs-go__sub"></span></span>
        ${SWERVE_SVG}
      </button>`;

    const q = (sel) => this.root.querySelector(sel);
    const all = (sel) => [...this.root.querySelectorAll(sel)];
    this.el = {
      note: q('.hs-note'), cash: q('.hs-cash'), cashV: q('.hs-cash__v'), cashDelta: q('.hs-cash__delta'),
      level: q('.hs-glevel'), levelN: q('.hs-glevel__n'), levelXp: q('.hs-glevel__xp'), levelBar: q('.hs-glevel__bar i'),
      menu: Object.fromEntries(all('.hs-gmenu__item').map((b) => [b.dataset.open || b.dataset.act, b])),
      cars: all('.hs-rcar'), rail: q('.hs-grail__list'), railN: q('.hs-grail__n'), railHint: q('.hs-grail__hint'),
      line: q('.hs-gcar__line'), name: q('.hs-gcar__name'),
      lv: q('.hs-gcar__lv'), lvT: q('.hs-gcar__lv .hs-label'), lvBar: q('.hs-gcar__lvbar i'),
      build: q('.hs-build'), buildPaint: q('[data-build="paint"]'), buildChip: q('.hs-build__chip'), buildUps: all('[data-build-up]'),
      go: q('.hs-go'), goMain: q('.hs-go__main'), goSub: q('.hs-go__sub'),
      bars: {}, fig: {}, rec: {},
    };
    for (const n of all('[data-bar]')) this.el.bars[n.dataset.bar] = n;
    for (const n of all('[data-fig]')) this.el.fig[n.dataset.fig] = n;
    for (const n of all('[data-rec]')) this.el.rec[n.dataset.rec] = n;
  }

  // State helpers --------------------------------------------------------------

  _car() { return CARS.find((c) => c.id === this.shownId) || CARS[0]; }
  _owned() { return this.save.owns(this.shownId); }
  _paintHex() {
    const car = this._car();
    const state = this.save.carState(car.id);
    return state ? state.paint : car.paint;
  }
  _units() {
    const kmh = this.save.settings.units === 'kmh';
    return { kmh, k: kmh ? MPS_TO_KMH : MPS_TO_MPH, speed: kmh ? 'km/h' : 'mph', dist: kmh ? 'km' : 'mi' };
  }
  _sound(kind) { if (this.audio) this.audio.play('ui', { kind }); }

  _preview() {
    const car = this._car();
    const hex = this._paintHex();
    const key = car.id + hex;
    if (key === this.lastPreview) return;
    this.lastPreview = key;
    if (this.onPreview) this.onPreview(car.id, hex);
  }

  // The rail scrolls sideways once the roster outgrows it: keep a car in sight, with
  // room either side. Done by hand, not scrollIntoView, which would also scroll the
  // full-screen layers around the rail.
  _keepInView(id, now = false) {
    const list = this.el.rail, card = this.el.cars.find((r) => r.dataset.car === id);
    if (!list || !card || list.scrollWidth <= list.clientWidth + 1) return;
    const lr = list.getBoundingClientRect(), cr = card.getBoundingClientRect(), pad = cr.width * 1.2;
    let dx = 0;
    if (cr.left < lr.left + pad) dx = cr.left - (lr.left + pad);
    else if (cr.right > lr.right - pad) dx = cr.right - (lr.right - pad);
    if (!dx) return;
    if (now || REDUCED.matches) list.scrollLeft += dx;
    else list.scrollBy({ left: dx, behavior: 'smooth' });
  }

  _showCar(id) {
    if (id !== this.shownId) this.shownId = id;
    this._keepInView(id);
    // The car in the garage is the car you drive, when you own it.
    if (this.save.owns(id) && this.save.carId !== id) this.save.selectCar(id);   // fires onChange -> _render
    else this._render();
    this._preview();
  }

  _note(text, bad, life = 0) {
    const n = this.el.note;
    n.textContent = text;
    n.classList.toggle('hs-note--bad', !!bad);
    n.classList.add('hs-note--on');
    clearTimeout(this.noteTimer);
    this.noteTimer = setTimeout(() => n.classList.remove('hs-note--on'), life || NOTE_LIFE);
  }

  _deny(node, text) {
    this._sound('deny');
    this._note(text, true);
    if (!REDUCED.matches && node) {
      node.animate([{ translate: '0' }, { translate: '-1.2%' }, { translate: '1.2%' }, { translate: '-0.6%' }, { translate: '0' }], { duration: 260 });
    }
  }

  // Rendering ------------------------------------------------------------------

  _render() {
    this._renderCash();
    this._renderTop();
    this._renderMenu();
    this._renderCars();
    this._renderSpec();
    this._renderBuild();
    this._renderAction();
    this._renderRecords();
    this._renderHint();
  }

  _renderCash() {
    const cash = this.save.cash;
    const el = this.el;
    if (this.cashShown === null || REDUCED.matches) {
      if (this.cashShown !== null && cash !== this.cashTarget) this._cashDelta(cash - this.cashTarget);
      this.cashShown = this.cashTarget = cash;
      el.cashV.textContent = money(cash).slice(1);
      return;
    }
    if (cash === this.cashTarget) return;
    this._cashDelta(cash - this.cashTarget);
    this.cashTarget = cash;
    cancelAnimationFrame(this.cashRaf);
    const tick = () => {
      const diff = this.cashTarget - this.cashShown;
      this.cashShown = Math.abs(diff) < 2 ? this.cashTarget : this.cashShown + diff * 0.2;
      el.cashV.textContent = money(this.cashShown).slice(1);
      if (this.cashShown !== this.cashTarget) this.cashRaf = requestAnimationFrame(tick);
    };
    this.cashRaf = requestAnimationFrame(tick);
  }

  _cashDelta(delta) {
    if (!delta) return;
    const d = this.el.cashDelta;
    d.textContent = (delta > 0 ? '+' : '−') + money(Math.abs(delta));
    d.style.color = delta > 0 ? 'var(--hs-green-hi)' : 'var(--hs-red)';
    d.animate(
      [{ opacity: 0, transform: 'translateY(-30%)' }, { opacity: 1, transform: 'none', offset: 0.15 }, { opacity: 1, transform: 'none', offset: 0.75 }, { opacity: 0, transform: 'translateY(30%)' }],
      { duration: 1700, easing: 'ease-out' });
  }

  // The player's level on its route plate, the XP to the next and a thin yellow line for it.
  _renderTop() {
    const p = this.progress, el = this.el;
    el.level.hidden = !p;
    if (!p) return;
    const xp = Math.min(p.d.xp, p.xpNeeded);
    el.levelN.textContent = p.level;
    el.levelXp.textContent = `${num(xp)} / ${num(p.xpNeeded)} XP`;
    el.levelBar.style.transform = `scaleX(${Math.max(0.02, p.xpFraction).toFixed(3)})`;
    el.level.setAttribute('aria-label', `Level ${p.level}, ${num(xp)} of ${num(p.xpNeeded)} XP to level ${p.level + 1}`);
  }

  // What is waiting behind each word: free crate rolls and a daily reward to claim as a yellow
  // count; the challenges done as a plain count.
  _renderMenu() {
    const p = this.progress, m = this.el.menu;
    const set = (id, count, extra, label) => {
      const b = m[id];
      if (!b) return;
      b.querySelector('.hs-gmenu__c').textContent = count;
      b.querySelector('.hs-gmenu__x').textContent = extra;
      b.setAttribute('aria-label', label);
    };
    if (!p) return;
    const free = Object.values(p.d.freeRolls || {}).reduce((a, b) => a + (b || 0), 0);
    set('crates', free ? String(free) : '', '', free ? `Crates, ${free} free roll${free > 1 ? 's' : ''} held` : 'Crates');
    const ch = p.challenges(), list = ch.daily.concat(ch.weekly), done = list.filter((c) => c.done).length;
    set('challenges', '', `${done}/${list.length}`, `Challenges, ${done} of ${list.length} done`);
    m.challenges.classList.toggle('hs-gmenu__item--full', done === list.length);
    const claim = p.login().canClaim;
    set('login', claim ? '1' : '', '', claim ? 'Daily reward ready to claim' : 'Daily rewards');
  }

  // Cars are won from car crates, not bought: a car not owned yet is dimmed on the rail.
  _renderCars() {
    let owned = 0;
    for (const card of this.el.cars) {
      const id = card.dataset.car, car = CARS.find((c) => c.id === id);
      const own = this.save.owns(id), shown = id === this.shownId;
      if (own) owned++;
      card.classList.toggle('hs-rcar--shown', shown);
      card.classList.toggle('hs-rcar--locked', !own);
      card.setAttribute('aria-pressed', shown ? 'true' : 'false');
      const lv = own ? this.save.carLevel(id) : 0;
      const tag = shown ? (own ? `Lv ${lv}` : 'Crates') : '';
      const lvEl = card.firstElementChild;
      if (lvEl.textContent !== tag) lvEl.textContent = tag;
      const label = `${car.name}, ${car.kind}, ${rarityOf(car).name}, ${own ? `owned, level ${lv}` : 'from car crates'}`;
      if (card.getAttribute('aria-label') !== label) card.setAttribute('aria-label', label);
    }
    this.el.railN.textContent = `${owned} / ${this.el.cars.length}`;
  }

  _renderSpec() {
    const car = this._car();
    const owned = this._owned();
    const up = owned ? this.save.carState(car.id).up : {};
    const u = this._units();
    const el = this.el;
    const rar = rarityOf(car);
    const lv = owned ? this.save.carLevel(car.id) : 0;
    el.line.innerHTML = `${esc(car.kind)}${DOT}${esc(car.tier)}${DOT}<span class="hs-gcar__rar${rar.grad ? ' hs-gcar__rar--grad' : ''}" style="--rc:${rar.color}${rar.grad ? `;--rg:${rarGrad(rar)}` : ''}">${esc(rar.name)}</span>${owned ? `${DOT}Level ${lv}` : ''}`;
    el.name.textContent = car.name;

    // The car's level, from the miles driven in it: it unlocks upgrades (data.js "car levels").
    el.lv.hidden = !owned;
    if (owned) {
      const m = this.save.carMetres(car.id), top = lv >= CAR_LEVELS;
      const left = top ? 0 : Math.max(0.1, (metresFor(lv + 1) - m) / (u.kmh ? 1000 : 1609.344));
      el.lvT.textContent = top ? 'Top level: every upgrade open' : `${left.toFixed(1)} ${u.dist} to level ${lv + 1}`;
      el.lvBar.style.transform = `scaleX(${top ? 1 : Math.max(0.01, (m - metresFor(lv)) / (metresFor(lv + 1) - metresFor(lv))).toFixed(3)})`;
      el.lv.title = top ? 'Every upgrade is unlocked' : 'Drive this car to unlock its upgrades';
    }

    const now = carStats(car, up);
    const bars = statBars(car, up);
    for (const [id] of BARS) el.bars[id].style.setProperty('--k', bars[id].toFixed(3));
    const zk = u.kmh ? 100 / 96.56 : 1;   // 0-60 mph time stretched to 0-100 km/h
    el.fig.top.textContent = Math.round(now.topSpeed * u.k);
    el.fig.topu.textContent = u.speed;
    el.fig.zl.textContent = u.kmh ? '0 to 100 km/h' : '0 to 60 mph';
    el.fig.z.textContent = (now.zeroSixty * zk).toFixed(1);
  }

  // The build: the paint on the car and every upgrade's level, each a way into Customise.
  _renderBuild() {
    const car = this._car();
    const owned = this._owned();
    const el = this.el;
    const st = this.save.carState(car.id);
    const hex = String(this._paintHex()).toLowerCase();
    const p = PAINTS.find((x) => x.hex.toLowerCase() === hex);
    el.build.classList.toggle('hs-build--locked', !owned);
    el.buildPaint.textContent = p ? p.name : 'Custom';
    el.buildChip.style.background = hex;
    for (const row of el.buildUps) {
      const t = UPGRADES.find((x) => x.id === row.dataset.buildUp);
      const lv = owned && st ? Math.min(st.up[t.id] || 0, t.levels.length - 1) : 0;
      row.querySelector('.hs-build__v').textContent = t.levels[lv];
      row.classList.toggle('hs-build__row--max', lv === t.levels.length - 1);
      row.querySelectorAll('.hs-build__pips i').forEach((pip, i) => pip.classList.toggle('hs-on', i < lv));
    }
    const cust = el.menu.custom;
    if (cust) {
      let have = 0, all = 0;
      for (const t of UPGRADES) { all += t.levels.length - 1; have += owned && st ? (st.up[t.id] || 0) : 0; }
      cust.querySelector('.hs-gmenu__x').textContent = owned ? `${have}/${all}` : '';
      cust.classList.toggle('hs-gmenu__item--off', !owned);
      cust.setAttribute('aria-label', owned ? `Customise the ${car.name}: paint, parts and upgrades, ${have} of ${all}` : `Win the ${car.name} to customise it`);
    }
  }

  // Drive for an owned car; otherwise a white plate that opens the car crates.
  _renderAction() {
    const car = this._car();
    const el = this.el;
    const owned = this._owned();
    el.go.classList.toggle('hs-signbtn--plate', !owned);
    el.go.classList.toggle('hs-go--buy', !owned);
    el.goMain.textContent = owned ? 'DRIVE' : 'CAR CRATES';
    el.goSub.textContent = owned ? car.name : `Win the ${car.name}`;
    el.go.setAttribute('aria-label', owned ? `Drive the ${car.name}` : `Open the car crates to win the ${car.name}`);
  }

  _renderRecords() {
    const st = this.save.data.stats;
    const u = this._units();
    const r = this.el.rec;
    r.streak.textContent = money(st.bestStreak || 0);
    r.mult.textContent = 'x' + (st.bestMult || 1);
    r.top.textContent = Math.round((st.topSpeed || 0) * u.k);
    r.topu.textContent = u.speed;
    const d = (st.distance || 0) / (u.kmh ? 1000 : 1609.344);
    r.dist.textContent = d < 100 ? d.toFixed(1) : num(d);
    r.distu.textContent = u.dist;
  }

  _renderHint() {
    const text = '← → Cars · Enter Select · Esc Back';
    if (this.el.railHint.textContent !== text) this.el.railHint.textContent = text;
  }

  // Input ----------------------------------------------------------------------

  _onFocus(node) {
    if (node) this.lastFocus = node;
  }

  _onClick(e) {
    const t = e.target.closest('[data-hs-nav]');
    if (!t) return;
    const viaKey = this._viaKey;
    if (t.dataset.car) {
      this._sound('select');
      this._showCar(t.dataset.car);
      if (viaKey) this.el.go.focus({ preventScroll: true });   // Enter on a car lands on Drive (or Car crates)
    } else if (t.dataset.open) {
      if (this.onOpen) this.onOpen(t.dataset.open);
    } else if (t.dataset.act === 'custom') {
      this._custom(t.dataset.tab);
    } else if (t.dataset.act === 'go') {
      this._go();
    } else if (t.dataset.act === 'invite') {
      this._sound('select');
      invite().then((r) => { const n = inviteNote(r); if (n) this._note(n, false, r === 'shown' ? 9000 : 0); });
    } else if (t.dataset.act === 'settings') {
      this._sound('select');
      if (this.onSettings) this.onSettings();
    }
  }

  _go() {
    const car = this._car();
    const btn = this.el.go;
    if (this._owned()) {
      this._sound('select');
      if (this.onDrive) this.onDrive();
      return;
    }
    if (this.onCrates) { this._sound('select'); this.onCrates(car.id); }
    else this._deny(btn, `The ${car.name} comes from car crates. Press C to open them.`);
  }

  _custom(tab) {
    const car = this._car();
    if (!this._owned()) return this._deny(this.el.menu.custom, `Win the ${car.name} from a car crate before customising it.`);
    this._sound('select');
    if (this.onCustomise) this.onCustomise(tab);
  }

  _onKey(e) {
    if (!this._open || e.metaKey || e.ctrlKey || e.altKey) return;
    // A menu or the loading screen on top owns the keyboard.
    if (document.querySelector('.hs-menu--open, .hs-loading:not(.hs-loading--out)')) return;
    const act = KEYS[e.key];
    if (!act) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (act === 'custom') { if (!e.repeat) this._custom(); return; }

    let cur = document.activeElement;
    if (!cur || !this.root.contains(cur) || !cur.hasAttribute('data-hs-nav')) {
      // Focus was lost (a menu closed, the page was clicked): put it back first.
      cur = (this.lastFocus && this.lastFocus.isConnected) ? this.lastFocus : this.el.go;
      cur.focus({ preventScroll: true });
      if (act !== 'back') return;
    }

    if (act === 'ok') {
      if (e.repeat) return;
      this._viaKey = true;
      try { cur.click(); } finally { this._viaKey = false; }
      return;
    }
    if (act === 'back') {
      if (!cur.dataset.car) {
        this._sound('back');
        const card = this.el.cars.find((r) => r.dataset.car === this.shownId) || this.el.cars[0];
        card.focus({ preventScroll: true });
        this._keepInView(card.dataset.car);
      }
      return;
    }
    // Along the rail, left and right go car by car (also onto cars scrolled out of sight).
    let next = null;
    if (cur.dataset.car && (act === 'left' || act === 'right')) {
      const i = this.el.cars.indexOf(cur) + (act === 'right' ? 1 : -1);
      next = this.el.cars[i] || (act === 'right' ? this.el.go : null);
    } else if (cur === this.el.go && act === 'left') {
      next = this.el.cars.find((r) => r.dataset.car === this.shownId) || null;
    }
    next = next || this._neighbour(cur, act);
    if (!next) return;
    next.focus({ preventScroll: true });
    this._sound('move');
    if (next.dataset.car) this._showCar(next.dataset.car);   // browsing the rail changes the car in the garage
  }

  // Nearest focusable in a direction: distance along the axis plus a heavier
  // penalty for sideways offset, ignoring anything outside a wide cone, and
  // cars scrolled out of the rail's sight.
  _neighbour(from, dir) {
    const a = from.getBoundingClientRect();
    const ax = a.left + a.width / 2;
    const ay = a.top + a.height / 2;
    const horiz = dir === 'left' || dir === 'right';
    const sign = dir === 'right' || dir === 'down' ? 1 : -1;
    const rail = this.el.rail.getBoundingClientRect();
    let best = null;
    let bestScore = Infinity;
    for (const node of this.root.querySelectorAll('[data-hs-nav]')) {
      if (node === from) continue;
      const b = node.getBoundingClientRect();
      if (!b.width) continue;
      if (node.dataset.car && (b.right < rail.left || b.left > rail.right)) continue;
      const along = ((horiz ? b.left + b.width / 2 - ax : b.top + b.height / 2 - ay)) * sign;
      if (along < 1) continue;
      // Past the near edge, not merely a later centre (keeps tall neighbours out).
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
