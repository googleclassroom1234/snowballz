// Customise (2026-12-05; parts and car levels 2026-12-11; the Roblox version's eight tabs 2026-12-11;
// laid out as the Roblox version's Customize.luau, 2026-12-11): the showroom with the car large, opened
// from the garage (CUSTOMISE, or U). No boxes: a row of word tabs along the bottom with a lane line
// under the chosen one, the slots of a tab as plain blocks over it, and what there is in a row of
// tiles under it; what is picked, and the one sign that buys or fits it, stand on the right over
// the car's room. The tabs:
//  - PAINT: every paint in four groups (shop, crate finishes, animated colours,
//    animated designs). Picking a swatch shows it on the car at once, owned or
//    not; the button under the panel applies it, buys it, or says which crates
//    hold it. Leaving without applying puts the car's own paint back.
//  - LIVERY, BODY, WHEELS, GLASS, LIGHTS, EXTRAS: the parts (parts.js), a row of chips over the tiles
//    for the slots of the tab (BODY: spoiler, front, sides, rear; WHEELS: rims, tires, brakes, height,
//    camber; GLASS: tint, banner; LIGHTS: headlights, taillights, underglow; EXTRAS: plate, horn,
//    siren). Each slot has its own camera view (LOOKS). A part is bought once for every car; its
//    colors are free. The plate's slot has a box for its words; a horn or siren picked is heard
//    (and the siren flashes on the car). A tab whose slots parts.js does not have, or this car
//    cannot take, is not shown.
//  - UPGRADES: the car's level, the upgrade tracks with their prices (or the level they need) and
//    what the next stage adds; picking one swings the camera to that part of the car (main.js
//    customiseCamera reads `view`).
// One focus system for mouse, touch, keyboard and gamepad, as in the garage:
// every control is a real <button data-hs-nav>; arrows move focus, Enter
// presses (on what is picked: on to the sign), Q and E change tab, Escape goes back to the garage.
import {
  CARS, UPGRADES, PAINTS, RARITIES, CRATES, DAMAGE, MPS_TO_MPH, MPS_TO_KMH,
  carStats, statBars, upgradePrice, CAR_LEVELS, carLevel, metresFor, unlockLevel, nextOpening, openedAt,
} from './data.js';
import { chipAttrs, paintKind } from './paintchip.js';
import { SLOTS, slotOf, partOf, colorOf, slotFits, plateWord, PLATE_LETTERS } from './parts.js';

const REDUCED = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };
const NOTE_LIFE = 2800;
const KEYS = {
  ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right',
  w: 'up', s: 'down', a: 'left', d: 'right', W: 'up', S: 'down', A: 'left', D: 'right',
  Enter: 'ok', Escape: 'back', q: 'prev', Q: 'prev', e: 'next', E: 'next',
};
const DOT = '<i class="hs-dot">·</i>';
const money = (n) => (n < 0 ? '-$' : '$') + String(Math.round(Math.abs(n))).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const rarGrad = (rar) => `linear-gradient(100deg, ${rar.grad.join(', ')})`;
const BACK_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 4L7 12L15 20" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>';

// The tabs, in the rail's order (the Roblox version's). slots: the parts.js slots under it.
const svg = (d) => `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
export const TABS = [
  { id: 'paint', name: 'Paint', icon: svg('<path d="M9 10h6l1.5 3v7.5h-9V13z"/><path d="M10 10V7h4v3M10 4.2v.1M6.6 3v.1M6.6 5.6v.1M3.4 4.2v.1"/>') },
  { id: 'livery', name: 'Livery', slots: ['livery'], icon: svg('<path d="M4 18L9.5 6h4L8 18zM11 18L16.5 6h2L13 18zM16 18l4.5-10"/>') },
  { id: 'body', name: 'Body', slots: ['wing', 'front', 'side', 'rear'], icon: svg('<path d="M2.5 15.5v-2.6l3-1.2 3-3.7h6.6l3.4 3.6 2.9.9v3z"/><path d="M15.5 6.2h5.5M18.3 6.2v2.4"/><circle cx="7" cy="16" r="1.7"/><circle cx="17" cy="16" r="1.7"/>') },
  { id: 'wheels', name: 'Wheels', slots: ['rims', 'tire', 'caliper', 'ride', 'camber'], icon: svg('<circle cx="12" cy="12" r="8.6"/><circle cx="12" cy="12" r="5.6"/><circle cx="12" cy="12" r="1.2"/><path d="M12 10.8V6.4M13.1 11.6l4.2-1.3M12.7 13l2.6 3.5M11.3 13l-2.6 3.5M10.9 11.6l-4.2-1.3"/>') },
  { id: 'glass', name: 'Glass', slots: ['tint', 'banner'], icon: svg('<path d="M3.5 17L7 7h10l3.5 10z"/><path d="M6 10.5h12M9 14l2.6-2.6M13.5 14l1.8-1.8"/>') },
  { id: 'lights', name: 'Lights', slots: ['lamp', 'tail', 'glow'], icon: svg('<path d="M10.5 6.5C6.5 6.5 4 9 4 12s2.5 5.5 6.5 5.5z"/><path d="M14 8.5h6.5M14 12h6.5M14 15.5h6.5"/>') },
  { id: 'extras', name: 'Extras', slots: ['plate', 'horn', 'siren'], icon: svg('<path d="M4 10v4h3l5 4V6L7 10z"/><path d="M15.5 9.2a4 4 0 0 1 0 5.6M18 6.8a7.4 7.4 0 0 1 0 10.4"/>') },
  { id: 'ups', name: 'Upgrades', icon: svg('<path d="M5 12l7-7 7 7M5 18.5l7-7 7 7"/>') },
];
// Each slot: its chip's name, and where the camera goes (main.js customiseCamera), as the Roblox
// version's LOOKS: 'quarter' the front three-quarter, 'nose' the front low down, 'wing' the rear
// three-quarter from high, 'rear' from behind, 'bumper' the back low down, 'side', 'wheel' the front
// wheel, 'brow' the top of the windscreen, 'plate' the back plate.
export const LOOKS = {
  livery: { name: 'Livery', view: 'quarter' },
  wing: { name: 'Spoiler', view: 'wing' }, front: { name: 'Front', view: 'nose' }, side: { name: 'Sides', view: 'side' }, rear: { name: 'Rear', view: 'bumper' },
  rims: { name: 'Wheels', view: 'wheel' }, tire: { name: 'Tires', view: 'wheel' }, caliper: { name: 'Brakes', view: 'wheel' }, ride: { name: 'Height', view: 'side' }, camber: { name: 'Camber', view: 'nose' },
  tint: { name: 'Tint', view: 'quarter' }, banner: { name: 'Banner', view: 'brow' },
  lamp: { name: 'Front', view: 'nose' }, tail: { name: 'Rear', view: 'rear' }, glow: { name: 'Glow', view: 'quarter' },
  plate: { name: 'Plate', view: 'plate' }, horn: { name: 'Horn', view: 'quarter' }, siren: { name: 'Siren', view: 'quarter' },
};
// The tab a slot is under.
export function tabOf(slotId) { const t = TABS.find((x) => x.slots && x.slots.includes(slotId)); return t ? t.id : null; }
// The folder of each slot's tile pictures under assets/ui/ (its own id where not named here): rendered
// in the game itself (tools/browser/livery-tiles.mjs, part-tiles.mjs, kit-tiles.mjs), the wheels in Blender
// (tools/blender/rims.py). The Stock tile's picture is assets/ui/stock/<slot>.webp. A picture that is
// not there leaves the tile with its name only.
const PICS = { livery: 'liveries' };
// What a slot's panel says under its tiles.
const HINTS = {
  ride: 'Looks only: the car drives the same at any height.',
  camber: 'Looks only: the car drives the same however the wheels lean.',
  horn: 'Press H on the road. Players near by hear it too.',
  siren: 'Press L on the road to turn it on and off. Players near by see and hear it. Traffic does not pull over for it.',
};

// The picture on a part's tile (id '' is the car as it came).
function art(slot, p, word) {
  if (slot === 'plate') {
    const c = p || { paper: '#f3f3ee', band: '#1c7a4c', ink: '#15171b', mark: '#ffffff' };
    return `<span class="hs-cu__plate" style="--pp:${c.paper};--pb:${c.band};--pi:${c.ink};--pm:${c.mark}"><i></i><b>${esc(word)}</b></span>`;
  }
  const src = p ? `assets/ui/${PICS[slot] || slot}/${p.id}.webp` : `assets/ui/stock/${slot}.webp`;
  return `<img src="${src}" alt="" loading="lazy" decoding="async">`;
}

// The paint groups, in order, and what each holds.
export const PAINT_GROUPS = [
  { id: 'shop', name: 'Shop', has: (p) => !p.crate },
  { id: 'crate', name: 'Crate finishes', has: (p) => p.crate && !p.pat },
  { id: 'colour', name: 'Animated colours', has: (p) => !!p.pat && p.anim === 'colour' },
  { id: 'design', name: 'Animated designs', has: (p) => !!p.pat && p.anim === 'design' },
];

// The paint crates a crate-only paint can come out of (its rarity has odds there).
export function cratesFor(paint) {
  if (!paint || !paint.crate) return [];
  return CRATES.filter((c) => c.kind === 'paint' && c.odds[paint.rarity] > 0);
}

// Where the camera goes for an upgrade track: the front wheel for tyres, brakes and
// handling, the engine (over the rear deck of a mid- or rear-engined car, else the
// bonnet) for engine and turbo, the side for weight, the tail for nitrous.
export function viewFor(trackId, carId) {
  switch (trackId) {
    case 'tires': case 'brakes': case 'handling': return 'wheel';
    case 'engine': case 'turbo': return DAMAGE.rearEngine.includes(carId) ? 'deck' : 'hood';
    case 'weight': return 'side';
    case 'nitro': return 'rear';
    default: return 'overview';
  }
}

// And for a part's slot.
export function slotView(slotId) {
  return (LOOKS[slotId] && LOOKS[slotId].view) || 'overview';
}

export class Customise {
  // onPreview(carId, hex, finish): show a paint on the showroom car.
  // onFit(carId, fit, word): show a fit (parts.js) on it, and the words on its plates; fit null for its own.
  // onTry(slot, id): a part that does something has been picked (the siren: flash it on the car).
  // onClose(): the screen has closed (main.js reopens the garage).
  constructor(root, { save, audio = null, onPreview, onFit, onTry, onClose } = {}) {
    this.root = root;
    this.save = save;
    this.audio = audio;
    this.onPreview = onPreview;
    this.onFit = onFit;
    this.onTry = onTry;
    this.onClose = onClose;
    this._open = false;
    this.tab = 'paint';
    this.slot = null;          // the slot shown in a tab of parts
    this.subOf = {};           // tab -> the slot last shown in it
    this.carId = save.carId;
    this.selPaint = null;      // paint picked (shown on the car)
    this.selTrack = null;      // upgrade picked (camera on its part)
    this.sel = {};             // slot -> the part picked in it ('' the car as it came)
    this.selColor = {};        // slot -> the color picked for it
    this.word = '';            // the words on the plates, as they are being typed
    this.view = 'overview';
    this.noteTimer = 0;
    root.classList.add('hs-layer', 'hs-cu');
    this._build();
    root.addEventListener('click', (e) => this._onClick(e));
    this.el.word.addEventListener('input', () => this._typed());
    this.el.word.addEventListener('blur', () => this._endTyping(true));
    this.el.word.addEventListener('focus', () => { if (!this._viaArrow) this._startTyping(); this._viaArrow = false; });
    this.el.word.addEventListener('pointerdown', () => this._startTyping());
    root.addEventListener('focusin', (e) => { const t = e.target.closest('[data-hs-nav]'); if (t) this.lastFocus = t; });
    // a tile whose picture is not there (yet) keeps its name only
    root.addEventListener('error', (e) => { if (e.target && e.target.tagName === 'IMG') e.target.parentElement.classList.add('hs-cu__art--none'); }, true);
    // the row of tiles runs sideways: a mouse wheel turned over it scrolls it along
    root.addEventListener('wheel', (e) => {
      const b = e.target.closest('.hs-cu__body, .hs-cu__rail');
      if (!b || b.scrollWidth <= b.clientWidth + 1 || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
      b.scrollLeft += e.deltaY;
      e.preventDefault();
    }, { passive: false });
    this._onKey = this._onKey.bind(this);
    save.onChange(() => { if (this._open) this._render(); });
  }

  get isOpen() { return this._open; }

  open(carId, tab = 'paint') {
    if (this._open) return;
    this._open = true;
    this.carId = carId || this.save.carId;
    const st = this.save.carState(this.carId);
    const cur = st && PAINTS.find((p) => p.hex.toLowerCase() === String(st.paint).toLowerCase());
    this.selPaint = cur ? cur.id : null;
    this.selTrack = null;
    const fit = this.save.carFit(this.carId);
    for (const s of SLOTS) { this.sel[s.id] = fit[s.id] || ''; this.selColor[s.id] = s.colors ? fit[s.id + 'Color'] || s.colors[0].id : null; }
    this.word = this.save.word;
    this.el.word.value = this.word;
    const car = this._car();
    // the slots this car takes, and the tabs with any of them
    for (const c of this.el.subs) c.hidden = !slotFits(c.dataset.sub, car);
    for (const t of this.el.tabs) { const T = TABS.find((x) => x.id === t.dataset.tab); t.hidden = !!T.slots && !this._slotsOf(T.id).length; }
    this.root.classList.add('hs-cu--open');
    window.addEventListener('keydown', this._onKey, true);
    this._setTab(tab, true);
    this._focusTab();
  }

  // The tabs this car has.
  _tabs() { return this.el.tabs.filter((t) => !t.hidden).map((t) => t.dataset.tab); }
  // The slots of a tab that parts.js has and this car takes.
  _slotsOf(tab) { const T = TABS.find((x) => x.id === tab), car = this._car(); return T && T.slots ? T.slots.filter((id) => slotOf(id) && slotFits(id, car)) : []; }
  // The slot shown, or null in the paint and upgrade tabs.
  _slot() { return this.slot ? slotOf(this.slot) : null; }

  // The control a tab opens on: what is picked in it.
  _picked() {
    const q = (x) => this.root.querySelector(x);
    if (this.tab === 'paint') return (this.selPaint && q(`[data-paint="${this.selPaint}"]`)) || q('[data-paint]');
    if (this.tab === 'ups') return (this.selTrack && q(`[data-track="${this.selTrack}"]`)) || q('[data-track]');
    return q(`[data-slot="${this.slot}"][data-part="${this.sel[this.slot]}"]`);
  }
  _focusTab() { const n = this._picked(); if (n) { n.focus({ preventScroll: true }); this._scrollTo(n); } }

  // Leaves for the garage; the car's own paint goes back on.
  close() {
    if (!this._open) return;
    this._endTyping(true);
    this._open = false;
    this.view = 'overview';
    this.root.classList.remove('hs-cu--open');
    window.removeEventListener('keydown', this._onKey, true);
    clearTimeout(this.noteTimer);
    this.el.note.classList.remove('hs-note--on');
    if (this.root.contains(document.activeElement)) document.activeElement.blur();
    this._ownPaint();
    if (this.onFit) this.onFit(this.carId, null);
    if (this.onClose) this.onClose();
  }

  // Build once; _render() edits text and classes after this, so focus survives.
  _build() {
    const sw = (p) => `<button class="hs-cu__sw" data-hs-nav data-paint="${p.id}" aria-label="${esc(p.name)}"><i ${chipAttrs(p, 'hs-cu__chip')}></i></button>`;
    const groups = PAINT_GROUPS.map((g) => {
      const list = PAINTS.filter(g.has);
      if (g.id === 'colour' || g.id === 'design') list.sort((a, b) => a.rarity - b.rarity);
      return `<div class="hs-cu__grp"><h3 class="hs-label hs-cu__gl">${esc(g.name)} <b>${list.length}</b></h3><div class="hs-cu__grid">${list.map(sw).join('')}</div></div>`;
    }).join('');
    const ups = UPGRADES.map((t) => {
      let pips = '';
      for (let i = 1; i < t.levels.length; i++) pips += '<i></i>';
      return `<button class="hs-focusbar hs-cu__up" data-hs-nav data-track="${t.id}">
        <span class="hs-cu__upn">${esc(t.name)}</span>
        <span class="hs-cu__upp"></span>
        <span class="hs-cu__ups"></span>
        <span class="hs-up__pips" aria-hidden="true">${pips}</span>
      </button>`;
    }).join('');
    const tile = (slot, p) => `<button class="hs-focusbar hs-cu__tile${p ? '' : ' hs-cu__tile--stock'}" data-hs-nav data-slot="${slot.id}" data-part="${p ? p.id : ''}">
        <span class="hs-cu__art hs-cu__art--${slot.id}">${art(slot.id, p, 'SWERVE')}</span>
        <span class="hs-cu__tn">${p ? esc(p.name) : 'Stock'}</span><span class="hs-cu__tp"></span>
      </button>`;
    const slots = SLOTS.map((s) => `<div class="hs-cu__body hs-cu__tiles hs-cu__tiles--${s.id}" data-body="${s.id}">${[null, ...s.items].map((p) => tile(s, p)).join('')}</div>`).join('');
    const colors = SLOTS.filter((s) => s.colors).map((s) => `<div class="hs-cu__colors" data-colors="${s.id}" role="group" aria-label="Color">
        <span class="hs-label hs-cu__cl">Color</span><span class="hs-label hs-label--white hs-cu__cn"></span>
        <div class="hs-cu__crow">${s.colors.map((c) => `<button class="hs-cu__col" data-hs-nav data-cslot="${s.id}" data-color="${c.id}" aria-label="${esc(c.name)}" style="--c:${c.swatch || c.hex}"><i></i></button>`).join('')}</div>
      </div>`).join('');
    // the chips of each tab's slots (those parts.js has; a tab of one slot has none)
    const subs = TABS.filter((t) => t.slots).map((t) => {
      const list = t.slots.filter((id) => slotOf(id));
      return list.length > 1 ? `<div class="hs-cu__subs" data-subs="${t.id}" role="tablist" aria-label="${esc(t.name)}">${list.map((id) => `<button class="hs-focusbar hs-cu__sub" role="tab" data-hs-nav data-sub="${id}">${esc(LOOKS[id] ? LOOKS[id].name : slotOf(id).name)}</button>`).join('')}</div>` : '';
    }).join('');
    const TICK = '<svg class="hs-cu__acti hs-cu__acti--tick" viewBox="0 0 24 24" aria-hidden="true"><path d="M4.5 12.5l5 5L19.5 7" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="square"/></svg>';
    const LOCK = '<svg class="hs-cu__acti hs-cu__acti--lock" viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="10.5" width="14" height="10" fill="currentColor"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5" fill="none" stroke="currentColor" stroke-width="2.4"/></svg>';
    this.root.innerHTML = `
      <div class="hs-note" role="status" aria-live="polite"></div>
      <div class="hs-cu__top">
        <button class="hs-cu__back" data-hs-nav data-act="back" aria-label="Back to the garage">${BACK_SVG}<span>Garage</span><kbd class="hs-key">Esc</kbd></button>
        <div class="hs-cu__title"><span class="hs-label hs-label--accent hs-cu__eyebrow">Customise</span><h2 class="hs-word hs-cu__car"></h2></div>
        <div class="hs-cash hs-plate hs-cu__cash" aria-label="Cash"><span class="hs-cash__tag">$</span><span class="hs-cash__v">0</span></div>
      </div>
      <aside class="hs-cu__side" aria-label="Picked">
        <div class="hs-cu__lv">
          <span class="hs-stat hs-cu__lvn"><span class="hs-stat__l">Car level</span><b class="hs-stat__v"></b></span>
          <span class="hs-cu__lvt"></span>
          <span class="hs-thin"><i></i></span>
          <span class="hs-label hs-cu__lvm"></span><span class="hs-cu__lvo"></span>
        </div>
        <div class="hs-cu__det">
          <div class="hs-cu__head"><h3 class="hs-label hs-label--white hs-cu__hn"></h3><span class="hs-label hs-cu__hc"></span></div>
          <div class="hs-cu__info"></div>
          ${colors}
          <label class="hs-cu__word"><span class="hs-label hs-cu__wl">Words on your plates</span>
            <span class="hs-label hs-cu__wn"></span>
            <input class="hs-cu__wi" data-hs-nav type="text" maxlength="24" spellcheck="false" autocomplete="off" autocapitalize="characters" enterkeyhint="done" aria-label="Words on your plates, ${PLATE_LETTERS} at most"></label>
          <button class="hs-signbtn hs-cu__act" data-hs-nav data-act="do"><span class="hs-badge hs-badge--yellow hs-cu__actp"></span>${TICK}${LOCK}<span class="hs-cu__actw"><span class="hs-signbtn__main hs-cu__actm"></span><span class="hs-signbtn__sub hs-cu__acts"></span></span></button>
        </div>
      </aside>
      <section class="hs-cu__panel" aria-label="Customise">
        ${subs}
        <div class="hs-cu__rail" role="tablist">
          <kbd class="hs-key hs-cu__tk" aria-hidden="true">Q</kbd>
          ${TABS.map((t) => `<button class="hs-gtab hs-cu__tab" role="tab" data-hs-nav data-tab="${t.id}">${t.icon}<span>${t.name}</span></button>`).join('')}
          <kbd class="hs-key hs-cu__tk" aria-hidden="true">E</kbd>
        </div>
        <div class="hs-cu__body hs-cu__paints" data-body="paint">${groups}</div>
        ${slots}
        <div class="hs-cu__body hs-cu__ups-list" data-body="ups">${ups}</div>
      </section>`;
    const q = (s) => this.root.querySelector(s);
    const all = (s) => [...this.root.querySelectorAll(s)];
    this.el = {
      note: q('.hs-note'), car: q('.hs-cu__car'), cashV: q('.hs-cu__cash .hs-cash__v'),
      tabs: all('[data-tab]'), bodies: all('[data-body]'), sws: all('[data-paint]'), ups: all('[data-track]'),
      tiles: all('[data-slot]'), colors: all('[data-colors]'), subs: all('[data-sub]'), subRows: all('[data-subs]'), cols: all('[data-color]'), word: q('.hs-cu__wi'), wordN: q('.hs-cu__wn'),
      head: q('.hs-cu__hn'), headC: q('.hs-cu__hc'), lvN: q('.hs-cu__lvn b'), lvT: q('.hs-cu__lvt'), lvM: q('.hs-cu__lvm'), lvO: q('.hs-cu__lvo'), lvBar: q('.hs-cu__lv .hs-thin i'),
      info: q('.hs-cu__info'), act: q('.hs-cu__act'), actM: q('.hs-cu__actm'), actS: q('.hs-cu__acts'), actP: q('.hs-cu__actp'),
    };
  }

  _car() { return CARS.find((c) => c.id === this.carId) || CARS[0]; }
  _paint() { return this.selPaint && PAINTS.find((p) => p.id === this.selPaint); }
  _track() { return this.selTrack && UPGRADES.find((t) => t.id === this.selTrack); }
  _units() {
    const kmh = this.save.settings.units === 'kmh';
    return { kmh, k: kmh ? MPS_TO_KMH : MPS_TO_MPH, speed: kmh ? 'km/h' : 'mph' };
  }
  _sound(kind) { if (this.audio) this.audio.play('ui', { kind }); }

  // tab: a tab's id, or a slot's (its tab, on that slot). slot: the slot to show in it (else the
  // one shown there last, or its first).
  _setTab(tab, quiet, slot) {
    if (slotOf(tab) && tabOf(tab)) { slot = tab; tab = tabOf(tab); }
    const all = this._tabs();
    const was = this.tab, wasSlot = this.slot;
    this.tab = all.includes(tab) ? tab : 'paint';
    const slots = this._slotsOf(this.tab);
    this.slot = !slots.length ? null : slots.includes(slot) ? slot : slots.includes(this.subOf[this.tab]) ? this.subOf[this.tab] : slots[0];
    if (this.slot) this.subOf[this.tab] = this.slot;
    for (const b of this.el.tabs) { const on = b.dataset.tab === this.tab; b.classList.toggle('hs-cu__tab--on', on); b.setAttribute('aria-selected', on ? 'true' : 'false'); }
    for (const b of this.el.bodies) b.hidden = b.dataset.body !== (this.slot || this.tab);
    for (const c of this.el.colors) c.hidden = c.dataset.colors !== this.slot;
    for (const r of this.el.subRows) r.hidden = r.dataset.subs !== this.tab;
    for (const c of this.el.subs) { const on = c.dataset.sub === this.slot; c.classList.toggle('hs-cu__sub--on', on); c.classList.toggle('hs-focusbar--on', on); c.setAttribute('aria-selected', on ? 'true' : 'false'); }
    this.root.dataset.tab = this.tab;
    this.root.dataset.slot = this.slot || '';
    // what was only being tried on in the last tab or slot comes off again
    if (was !== this.tab || wasSlot !== this.slot) {
      if (was === 'paint' && this.tab !== 'paint') this._ownPaint();
      const fit = this.save.carFit(this.carId), s = this._slot();
      if (s) { this.sel[s.id] = fit[s.id] || ''; if (s.colors) this.selColor[s.id] = fit[s.id + 'Color'] || s.colors[0].id; }
    }
    this._tryFit();
    if (this.slot) this.view = slotView(this.slot);
    else this.view = this.tab === 'ups' && this.selTrack ? viewFor(this.selTrack, this.carId) : 'overview';
    const tabNode = this.el.tabs.find((b) => b.dataset.tab === this.tab);
    if (tabNode) tabNode.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    if (!quiet) this._sound('move');
    this._render();
  }

  // Another slot of the tab.
  _setSlot(id, quiet) { if (id !== this.slot) this._setTab(this.tab, quiet, id); }

  // The car's own paint back on it, and picked.
  _ownPaint() {
    const st = this.save.carState(this.carId);
    if (!st) return;
    const cur = PAINTS.find((p) => p.hex.toLowerCase() === String(st.paint).toLowerCase());
    if (cur) this.selPaint = cur.id;
    if (this.onPreview) this.onPreview(this.carId, st.paint, st.finish);
  }

  // Show the car in what is picked in this tab, over what it has.
  _tryFit() {
    if (!this.onFit) return;
    const s = this._slot(), fit = this.save.carFit(this.carId);
    if (s) {
      delete fit[s.id]; delete fit[s.id + 'Color'];
      if (this.sel[s.id]) { fit[s.id] = this.sel[s.id]; if (s.colors) fit[s.id + 'Color'] = this.selColor[s.id]; }
    }
    this.onFit(this.carId, fit, plateWord(this.word));
  }

  pickPart(id) {
    const slot = this.slot;
    if (!this._slot() || (id && !partOf(slot, id))) return;
    this.sel[slot] = id;
    this._tryFit();
    this._try(slot, id);
    this._render();
  }

  // A horn picked is heard; a siren picked flashes on the car and is heard (the Stock tile: the car's own horn).
  _try(slot, id) {
    if (slot === 'horn' && this.audio && this.audio.tryHorn) this.audio.tryHorn(id || null);
    else if (slot === 'siren' && id) { if (this.audio && this.audio.trySiren) this.audio.trySiren(id); if (this.onTry) this.onTry(slot, id); }
  }

  // A color: shown at once, and kept if the part is already on the car (colors are free).
  pickColor(id) {
    const slot = this.slot, fit = this.save.carFit(this.carId);
    if (!slotOf(slot) || !slotOf(slot).colors) return;
    this.selColor[slot] = id;
    if (this.sel[slot] && fit[slot] === this.sel[slot]) this.save.setPart(this.carId, slot, this.sel[slot], id);      // (fires _render)
    this._tryFit();
    this._render();
  }

  pickPaint(id) {
    const p = PAINTS.find((x) => x.id === id);
    if (!p) return;
    this.selPaint = id;
    if (this.onPreview) this.onPreview(this.carId, p.hex, p.finish || 'gloss');
    this._render();
  }

  pickTrack(id) {
    this.selTrack = id;
    this.view = viewFor(id, this.carId);
    this._render();
  }

  // The button under the panel: apply or buy the paint, buy the next upgrade.
  _act() {
    const car = this._car();
    if (this.tab === 'paint') {
      const p = this._paint();
      if (!p) return;
      const st = this.save.carState(car.id);
      if (st && st.paint.toLowerCase() === p.hex.toLowerCase()) return this._deny(`${p.name} is already on the ${car.name}.`);
      if (p.crate && !this.save.ownsPaint(p.id)) {
        const where = cratesFor(p).map((c) => c.short).join(', ');
        return this._deny(`${p.name} is only found in crates: ${where}.`);
      }
      const buying = !this.save.ownsPaint(p.id);
      if (buying && this.save.cash < p.price) return this._deny(`Not enough cash for ${p.name}. You need ${money(p.price - this.save.cash)} more.`);
      const r = this.save.setPaint(car.id, p.id);
      if (!r.ok) return this._deny(r.reason || 'Could not apply that paint.');
      this._done(buying ? `${p.name} bought and applied.` : `${p.name} applied.`, buying);
      return;
    }
    if (this._slot()) return this._actPart(car);
    const t = this._track();
    if (!t) return;
    const lv = this.save.upgradeLevel(car.id, t.id);
    if (lv >= t.levels.length - 1) return this._deny(`${t.name} is already fully upgraded.`);
    const need = unlockLevel(t.id, lv + 1);
    if (this.save.carLevel(car.id) < need) return this._deny(`Drive the ${car.name} to level ${need} for ${t.name} ${t.levels[lv + 1]}. ${this._toGo(need)} to go.`);
    const short = upgradePrice(car, t, lv + 1) - this.save.cash;
    const r = this.save.buyUpgrade(car.id, t.id);
    if (r.ok) this._done(`${t.name} upgraded to ${t.levels[lv + 1]}.`, true);
    else this._deny(short > 0 ? `Not enough cash for ${t.name} ${t.levels[lv + 1]}. You need ${money(short)} more.` : r.reason || 'Could not buy that upgrade.');
  }

  _actPart(car) {
    const slot = this._slot(), id = this.sel[slot.id], p = partOf(slot.id, id), fit = this.save.carFit(car.id);
    if ((fit[slot.id] || '') === id) return this._deny(p ? `${p.name} is already on the ${car.name}.` : `The ${car.name} is as it came.`);
    const short = p && !this.save.ownsPart(slot.id, id) ? p.price - this.save.cash : 0;
    if (short > 0) return this._deny(`Not enough cash for ${p.name}. You need ${money(short)} more.`);
    const r = this.save.setPart(car.id, slot.id, id || null, this.selColor[slot.id]);
    if (!r.ok) return this._deny(r.reason);
    this._tryFit();
    this._done(!p ? 'Back as it came.' : r.bought ? `${p.name} bought. It is yours on every car.` : `${p.name} is on the ${car.name}.`, r.bought);
  }

  // ---- the plate's words

  _startTyping() {
    if (this.typing) return;
    this.typing = true;
    this.word0 = this.save.word;
    this.el.word.parentElement.classList.add('hs-cu__word--on');
    requestAnimationFrame(() => { if (this.typing) this.el.word.setSelectionRange(99, 99); });
  }

  _typed() {
    const el = this.el.word, w = plateWord(el.value, true);
    if (el.value !== w) el.value = w;
    this.word = w;
    this._tryFit();
    this._renderWord();
  }

  // Finished with the box: kept, or (Escape) put back as it was.
  _endTyping(keep) {
    if (!this.typing) return;
    this.typing = false;
    this.el.word.parentElement.classList.remove('hs-cu__word--on');
    this.word = keep ? plateWord(this.el.word.value) : this.word0;
    this.el.word.value = this.word;
    if (this.word !== this.save.word) {
      this.save.setWord(this.word);
      this._sound('select');
      this._note(this.word ? `Your plates now read ${this.word}.` : 'Your plates carry each car\'s own name again.');
    }
    if (this._open) { this._tryFit(); this._render(); }
  }

  // A pad has no letters: up and down turn the one at the end of the word, right adds another, left
  // takes it away.
  _dial(act) {
    const LETTERS = ' ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-', el = this.el.word;
    let w = plateWord(el.value, true);
    if (act === 'left') w = w.slice(0, -1);
    else if (act === 'right') w = w.length < PLATE_LETTERS ? w + 'A' : w;
    else {
      const i = LETTERS.indexOf(w.slice(-1) || ' '), n = LETTERS.length;
      w = w.slice(0, -1) + LETTERS[(i + (act === 'up' ? 1 : n - 1)) % n];
    }
    el.value = w;
    this._typed();
  }

  // How much further the car must be driven to be at a level: '7.0 mi'.
  _toGo(level) {
    const kmh = this._units().kmh, m = Math.max(0, metresFor(level) - this.save.carMetres(this.carId)), d = m / (kmh ? 1000 : 1609.344);
    return `${d >= 99.5 ? Math.round(d) : Math.max(0.1, d).toFixed(1)} ${kmh ? 'km' : 'mi'}`;
  }

  _note(text, bad) {
    const n = this.el.note;
    n.textContent = text;
    n.classList.toggle('hs-note--bad', !!bad);
    n.classList.add('hs-note--on');
    clearTimeout(this.noteTimer);
    this.noteTimer = setTimeout(() => n.classList.remove('hs-note--on'), NOTE_LIFE);
  }

  _deny(text) {
    this._sound('deny');
    this._note(text, true);
    if (!REDUCED.matches) this.el.act.animate([{ translate: '0' }, { translate: '-1.2%' }, { translate: '1.2%' }, { translate: '-0.6%' }, { translate: '0' }], { duration: 260 });
  }

  _done(text, bought) {
    this._sound(bought ? 'buy' : 'select');
    this._note(text, false);
    if (!REDUCED.matches) this.el.act.animate([{ scale: '1.04', opacity: 0.7 }, { scale: '1', opacity: 1 }], { duration: 220, easing: 'ease-out' });
    this._render();
  }

  // Rendering ------------------------------------------------------------------

  _render() {
    const car = this._car();
    this.el.car.textContent = car.name;
    this.el.cashV.textContent = money(this.save.cash).slice(1);
    this._renderHead();
    if (this.tab === 'paint') this._renderPaint();
    else if (this.tab === 'ups') this._renderUps();
    else this._renderPart();
  }

  // The panel's heading, and how much of it is the player's.
  _renderHead() {
    const s = this._slot();
    this.el.head.textContent = s ? s.name : this.tab === 'ups' ? 'Upgrades' : 'Paint';
    let n = 0, of = 0;
    if (s) { of = s.items.length; n = s.items.filter((i) => this.save.ownsPart(s.id, i.id)).length; }
    else if (this.tab === 'paint') { of = PAINTS.length; n = PAINTS.filter((p) => this.save.ownsPaint(p.id)).length; }
    else for (const t of UPGRADES) { of += t.levels.length - 1; n += this.save.upgradeLevel(this.carId, t.id); }
    this.el.headC.innerHTML = `<b>${n}</b> / ${of} ${this.tab === 'ups' ? 'fitted' : 'owned'}`;
  }

  _renderWord() {
    const n = plateWord(this.word, true).length;
    this.el.wordN.textContent = `${n} / ${PLATE_LETTERS}`;
    const shown = plateWord(this.word) || this._car().name.split(' ')[0].toUpperCase().slice(0, PLATE_LETTERS);
    for (const b of this.root.querySelectorAll('.hs-cu__plate b')) b.textContent = shown;
    this.el.word.placeholder = this._car().name.split(' ')[0].toUpperCase().slice(0, PLATE_LETTERS);
  }

  _renderPart() {
    const car = this._car(), slot = this._slot(), fit = this.save.carFit(car.id), cash = this.save.cash;
    const on = fit[slot.id] || '', sel = this.sel[slot.id];
    for (const b of this.el.tiles) {
      if (b.dataset.slot !== slot.id) continue;
      const p = partOf(slot.id, b.dataset.part), isOn = b.dataset.part === on, owned = !p || this.save.ownsPart(slot.id, p.id);
      b.classList.toggle('hs-cu__tile--on', isOn);
      b.classList.toggle('hs-cu__tile--sel', b.dataset.part === sel);
      b.classList.toggle('hs-cu__tile--own', owned);
      b.lastElementChild.innerHTML = isOn ? 'On the car' : owned ? (p ? 'Owned' : 'As it came') : (cash < p.price ? '<i class="hs-lock"></i>' : '') + money(p.price);
      b.setAttribute('aria-label', `${p ? p.name : 'Stock'}, ${isOn ? 'on the car' : owned ? (p ? 'owned' : 'as it came') : money(p.price)}`);
    }
    const p = partOf(slot.id, sel);
    if (slot.colors) {
      const row = this.el.colors.find((c) => c.dataset.colors === slot.id), c = colorOf(slot.id, this.selColor[slot.id]);
      row.classList.toggle('hs-cu__colors--off', !p);
      row.querySelector('.hs-cu__cn').textContent = p ? c.name : '';
      for (const b of row.querySelectorAll('[data-color]')) { b.classList.toggle('hs-cu__col--on', !!p && b.dataset.color === c.id); b.disabled = !p; }
    }
    if (slot.id === 'plate') this._renderWord();
    const isOn = sel === on, owned = !p || this.save.ownsPart(slot.id, sel), c = p && slot.colors ? colorOf(slot.id, this.selColor[slot.id]) : null;
    const state = isOn ? 'On the car' : !p ? `Take off the ${partOf(slot.id, on).name}` : owned ? 'Yours on every car'
      : cash < p.price ? `Need ${money(p.price - cash)} more` : 'For every car you own';
    this.el.info.innerHTML = `<div class="hs-cu__name hs-cu__name--part"><div><b>${p ? esc(p.name) : 'Stock'}</b>
      <span class="hs-cu__meta">${c ? `<i class="hs-cu__cdot" style="--c:${c.swatch || c.hex}"></i>${esc(c.name)}${DOT}` : ''}${state}</span></div></div>
      ${HINTS[slot.id] ? `<p class="hs-cu__hint">${esc(HINTS[slot.id])}</p>` : ''}`;
    if (isOn) this._setAct('On the car', '', 'off');
    else if (!p) this._setAct('Back to stock', 'Enter', '');
    else if (owned) this._setAct('Fit', 'Enter', '');
    else if (cash < p.price) this._setAct('Not enough cash', '', 'short', money(p.price));
    else this._setAct('Buy', 'Enter', 'buy', money(p.price));
  }

  // The car's level (data.js "car levels"), over its upgrades.
  _renderLevel() {
    const car = this._car(), m = this.save.carMetres(car.id), lv = carLevel(m), top = lv >= CAR_LEVELS, el = this.el;
    const u = this._units(), far = m / (u.kmh ? 1000 : 1609.344);
    el.lvN.textContent = lv;
    el.lvT.textContent = top ? 'Top level' : `${this._toGo(lv + 1)} to level ${lv + 1}`;
    el.lvM.textContent = `${far < 100 ? far.toFixed(1) : Math.round(far)} ${u.kmh ? 'km' : 'mi'} driven`;
    el.lvBar.style.transform = `scaleX(${top ? 1 : Math.max(0.01, (m - metresFor(lv)) / (metresFor(lv + 1) - metresFor(lv))).toFixed(3)})`;
    const next = nextOpening(lv);
    el.lvO.textContent = next ? `Level ${next} unlocks ${openedAt(next).map((o) => o.track.name.toLowerCase()).join(', ')}` : 'Every upgrade is unlocked';
  }

  _rarity(rar) {
    if (!rar) return '';
    return `<span class="hs-cu__rar${rar.grad ? ' hs-cu__rar--grad' : ''}" style="--rc:${rar.color}${rar.grad ? `;--rg:${rarGrad(rar)}` : ''}">${esc(rar.name)}</span>`;
  }

  _renderPaint() {
    const car = this._car();
    const st = this.save.carState(car.id);
    const cur = st ? String(st.paint).toLowerCase() : '';
    for (const b of this.el.sws) {
      const p = PAINTS.find((x) => x.id === b.dataset.paint);
      b.classList.toggle('hs-cu__sw--locked', !this.save.ownsPaint(p.id));
      b.classList.toggle('hs-cu__sw--cur', p.hex.toLowerCase() === cur);
      b.classList.toggle('hs-cu__sw--sel', p.id === this.selPaint);
      if (p.crate) b.style.setProperty('--rc', (RARITIES[p.rarity] || RARITIES[0]).color);
    }
    const p = this._paint();
    if (!p) { this.el.info.innerHTML = '<p class="hs-cu__hint">Pick a paint to see it on the car.</p>'; this._setAct('Pick a paint', '', 'off'); return; }
    const owned = this.save.ownsPaint(p.id);
    const isCur = p.hex.toLowerCase() === cur;
    const rar = p.crate ? RARITIES[p.rarity] || RARITIES[0] : null;
    let state;
    if (isCur) state = 'On the car';
    else if (owned) state = p.price || p.crate ? 'Owned' : 'Free';
    else if (p.crate) state = `Found in: ${cratesFor(p).map((c) => esc(c.name)).join(', ')}`;
    else state = `${money(p.price)}${this.save.cash < p.price ? DOT + 'need ' + money(p.price - this.save.cash) + ' more' : ''}`;
    this.el.info.innerHTML = `<div class="hs-cu__name"><i ${chipAttrs(p, 'hs-cu__big')}></i><div><b>${esc(p.name)}</b>
      <span class="hs-cu__meta">${rar ? this._rarity(rar) + DOT : '<span class="hs-cu__rar" style="--rc:#fff">Shop</span>' + DOT}${esc(paintKind(p))}</span></div></div>
      <p class="hs-cu__state${!owned && p.crate ? ' hs-cu__state--lock' : ''}">${!owned && p.crate ? '<i class="hs-lock"></i>' : ''}${state}</p>`;
    if (isCur) this._setAct('On the car', '', 'off');
    else if (owned) this._setAct('Apply', 'Enter', '');
    else if (p.crate) this._setAct('Crates only', '', 'lock');
    else if (this.save.cash < p.price) this._setAct('Not enough cash', '', 'short', money(p.price));
    else this._setAct('Buy', 'Enter', 'buy', money(p.price));
  }

  _renderUps() {
    const car = this._car();
    const cash = this.save.cash;
    const level = this.save.carLevel(car.id);
    this._renderLevel();
    for (const row of this.el.ups) {
      const t = UPGRADES.find((x) => x.id === row.dataset.track);
      const lv = this.save.upgradeLevel(car.id, t.id);
      const max = lv >= t.levels.length - 1;
      const price = max ? 0 : upgradePrice(car, t, lv + 1);
      const need = max ? 1 : unlockLevel(t.id, lv + 1), shut = need > level;
      row.classList.toggle('hs-cu__up--shut', shut);
      row.querySelectorAll('.hs-up__pips i').forEach((p, i) => p.classList.toggle('hs-on', i < lv));
      row.classList.toggle('hs-cu__up--max', max);
      row.classList.toggle('hs-cu__up--sel', t.id === this.selTrack);
      row.children[1].innerHTML = max ? 'Maxed' : shut ? `<i class="hs-lock"></i>Level ${need}` : (cash < price ? '<i class="hs-lock"></i>' : '') + money(price);
      row.children[2].innerHTML = max ? `<b>${esc(t.levels[lv])}</b>` : `${esc(t.levels[lv])} › <b>${esc(t.levels[lv + 1])}</b>`;
      row.setAttribute('aria-label', max ? `${t.name}, ${t.levels[lv]}, fully upgraded` : `${t.name}, ${t.levels[lv]}. Next: ${t.levels[lv + 1]}, ${shut ? `unlocks at car level ${need}` : money(price)}`);
    }
    const t = this._track();
    if (!t) {
      this.el.info.innerHTML = `<p class="hs-cu__hint">Pick an upgrade to see what it adds.</p>${this._deltas(null)}`;
      this._setAct('Pick an upgrade', '', 'off');
      return;
    }
    const lv = this.save.upgradeLevel(car.id, t.id);
    const max = lv >= t.levels.length - 1;
    const price = max ? 0 : upgradePrice(car, t, lv + 1);
    const need = max ? 1 : unlockLevel(t.id, lv + 1), shut = need > level;
    this.el.info.innerHTML = `<div class="hs-cu__name hs-cu__name--up"><div><b>${esc(t.name)}</b>
      <span class="hs-cu__meta">${max ? esc(t.levels[lv]) + DOT + 'fully upgraded' : `${esc(t.levels[lv])} › ${esc(t.levels[lv + 1])}`}</span></div></div>
      <p class="hs-cu__blurb">${esc(t.blurb)}</p>${this._deltas(max ? null : t)}`;
    if (max) this._setAct('Maxed', '', 'off');
    else if (shut) this._setAct(`Reach level ${need}`, `${this._toGo(need)} to go`, 'lock');
    else if (cash < price) this._setAct('Not enough cash', `Need ${money(price - cash)} more`, 'short', money(price));
    else this._setAct('Upgrade', 'Enter', 'buy', money(price));
  }

  // Stats now and after the next level of track `t` (none: now only).
  _deltas(t) {
    const car = this._car();
    const up = (this.save.carState(car.id) || {}).up || {};
    const u = this._units();
    const now = carStats(car, up), bars = statBars(car, up);
    let next = null, nbars = null;
    if (t) { const up2 = { ...up, [t.id]: (up[t.id] || 0) + 1 }; next = carStats(car, up2); nbars = statBars(car, up2); }
    const zk = u.kmh ? 100 / 96.56 : 1;
    // a figure: a small label over a big number, and what it would be
    const row = (label, a, b, unit, better, fmt) => {
      const changed = b !== null && fmt(a) !== fmt(b);
      return `<div class="hs-stat hs-stat--sm hs-cu__dr"><span class="hs-stat__l">${label}</span><b class="hs-stat__v">${fmt(a)}${changed ? `<i class="hs-cu__to">›</i><em class="${better ? 'hs-cu__up1' : 'hs-cu__dn1'}">${fmt(b)}</em>` : ''}<small class="hs-stat__u">${unit}</small></b></div>`;
    };
    // a bar as a lane line of dashes, what the upgrade adds lit beyond it
    const bar = (label, a, b) => `<div class="hs-cu__dr hs-cu__dr--bar"><span class="hs-label">${label}</span><span class="hs-lanebar hs-cu__dash"><i class="hs-cu__dash-to" style="--k:${(b === null ? 0 : Math.max(a, b)).toFixed(3)}"></i><i style="--k:${a.toFixed(3)}"></i></span><small class="hs-label hs-label--white">${Math.round(a * 100)}${b !== null && Math.round(b * 100) !== Math.round(a * 100) ? `<em class="hs-cu__up1"> +${Math.round(b * 100) - Math.round(a * 100)}</em>` : ''}</small></div>`;
    return `<div class="hs-cu__deltas">
      ${row('Top speed', now.topSpeed * u.k, next ? next.topSpeed * u.k : null, u.speed, true, (v) => String(Math.round(v)))}
      ${row(u.kmh ? '0–100' : '0–60', now.zeroSixty * zk, next ? next.zeroSixty * zk : null, 's', true, (v) => v.toFixed(1))}
      ${bar('Handling', bars.handling, nbars ? nbars.handling : null)}
      ${bar('Braking', bars.braking, nbars ? nbars.braking : null)}
    </div>`;
  }

  // The sign: what it does, a word under it (a key, or what is missing), how it looks (kind: '' or
  // 'buy' green; 'short', 'off' and 'lock' grey), and the price on a plate along its top.
  _setAct(main, sub, kind, price = '') {
    const a = this.el.act;
    this.el.actM.textContent = main;
    this.el.actS.textContent = sub;
    this.el.actP.textContent = price;
    a.className = 'hs-signbtn hs-cu__act' + (kind ? ' hs-cu__act--' + kind : '') + (price ? ' hs-cu__act--price' : '');
    a.setAttribute('aria-disabled', kind === 'off' || kind === 'lock' ? 'true' : 'false');
    a.setAttribute('aria-label', price ? `${main}, ${price}` : main);
  }

  // Input ----------------------------------------------------------------------

  _onClick(e) {
    const t = e.target.closest('[data-hs-nav]');
    if (!t) return;
    if (t.dataset.paint) {
      if (t.dataset.paint === this.selPaint && this._viaKey) { this.el.act.focus({ preventScroll: true }); return; }
      this._sound('move');
      this.pickPaint(t.dataset.paint);
    } else if (t.dataset.track) {
      if (t.dataset.track === this.selTrack && this._viaKey) { this.el.act.focus({ preventScroll: true }); return; }
      this._sound('move');
      this.pickTrack(t.dataset.track);
    } else if (t.dataset.slot) {
      if (t.dataset.part === this.sel[this.slot] && this._viaKey) { this.el.act.focus({ preventScroll: true }); return; }
      this._sound('move');
      this.pickPart(t.dataset.part);
    } else if (t.dataset.color) {
      this._sound('move');
      this.pickColor(t.dataset.color);
    } else if (t.dataset.sub) {
      if (t.dataset.sub !== this.slot) this._setSlot(t.dataset.sub);
      if (this._viaKey) this._focusTab();
    } else if (t.dataset.tab) {
      if (t.dataset.tab !== this.tab) this._setTab(t.dataset.tab);
      if (this._viaKey) this._focusTab();
    } else if (t.dataset.act === 'do') {
      this._act();
    } else if (t.dataset.act === 'back') {
      this._sound('back');
      this.close();
    }
  }

  _onKey(e) {
    if (!this._open || e.metaKey || e.ctrlKey || e.altKey) return;
    if (document.querySelector('.hs-menu--open, .hs-loading:not(.hs-loading--out), .hsm-screen--open')) return;
    const act = KEYS[e.key];
    // a letter pressed on the plate's box starts the typing
    if (!this.typing && e.isTrusted && e.key.length === 1 && document.activeElement === this.el.word) this._startTyping();
    // The plate's box is being typed in: the letters are its own, whatever they do elsewhere.
    if (this.typing && document.activeElement === this.el.word) {
      e.stopImmediatePropagation();
      if (e.key === 'Enter' || e.key === 'Escape') {
        e.preventDefault();
        this._endTyping(e.key === 'Enter');
        if (e.key === 'Escape') this._sound('back');
      } else if (!e.isTrusted && act && /^Arrow/.test(e.key)) { e.preventDefault(); this._dial(act); }      // a pad (input.js makes its keys)
      else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); this._dial(act); }
      return;
    }
    if (!act) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (act === 'back') {
      if (e.repeat) return;
      const cur = document.activeElement;
      // from the button, back to the swatch or row it acts on; otherwise out
      if (cur === this.el.act) {
        const sel = this._picked();
        if (sel) { this._sound('back'); sel.focus({ preventScroll: true }); return; }
      }
      this._sound('back');
      this.close();
      return;
    }
    if (act === 'prev' || act === 'next') {
      if (e.repeat) return;
      const all = this._tabs(), i = all.indexOf(this.tab);
      this._setTab(all[(i + (act === 'next' ? 1 : all.length - 1)) % all.length]);
      this._focusTab();
      return;
    }
    let cur = document.activeElement;
    if (!cur || !this.root.contains(cur) || !cur.hasAttribute('data-hs-nav')) {
      cur = (this.lastFocus && this.lastFocus.isConnected && this.lastFocus.offsetParent) ? this.lastFocus : this.el.tabs[0];
      cur.focus({ preventScroll: true });
      return;
    }
    if (act === 'ok') {
      if (e.repeat) return;
      if (cur === this.el.word) { this._startTyping(); this._sound('select'); return; }
      this._viaKey = true;
      try { cur.click(); } finally { this._viaKey = false; }
      return;
    }
    const next = this._neighbour(cur, act);
    if (!next) return;
    this._viaArrow = next === this.el.word;       // (Enter starts the typing)
    next.focus({ preventScroll: true });
    this._scrollTo(next);
    this._sound('move');
    // browsing with the keys or a pad picks as it goes
    if (next.dataset.paint) this.pickPaint(next.dataset.paint);
    else if (next.dataset.track) this.pickTrack(next.dataset.track);
    else if (next.dataset.slot) this.pickPart(next.dataset.part);
    else if (next.dataset.tab && next.dataset.tab !== this.tab) this._setTab(next.dataset.tab, true);
    else if (next.dataset.sub && next.dataset.sub !== this.slot) this._setSlot(next.dataset.sub, true);
  }

  // Keep a focused control in sight inside the row of tiles, which scrolls sideways.
  _scrollTo(node) {
    const body = node.closest('.hs-cu__body');
    if (!body) return;
    const br = body.getBoundingClientRect(), r = node.getBoundingClientRect(), pad = Math.min(r.width * 0.6, br.width * 0.2);
    if (r.left < br.left + pad) body.scrollLeft -= br.left + pad - r.left;
    else if (r.right > br.right - pad) body.scrollLeft += r.right - (br.right - pad);
  }

  // Nearest focusable in a direction (as the garage's): distance along the axis
  // plus a heavier penalty for sideways offset.
  _neighbour(from, dir) {
    const a = from.getBoundingClientRect();
    const ax = a.left + a.width / 2, ay = a.top + a.height / 2;
    const horiz = dir === 'left' || dir === 'right';
    const sign = dir === 'right' || dir === 'down' ? 1 : -1;
    let best = null, bestScore = Infinity;
    for (const node of this.root.querySelectorAll('[data-hs-nav]')) {
      if (node === from || node.disabled || node.closest('[hidden]')) continue;
      const b = node.getBoundingClientRect();
      if (!b.width) continue;
      const along = (horiz ? b.left + b.width / 2 - ax : b.top + b.height / 2 - ay) * sign;
      if (along < 1) continue;
      const edge = horiz ? (sign > 0 ? b.left - a.right : a.left - b.right) : (sign > 0 ? b.top - a.bottom : a.top - b.bottom);
      if (edge < -2) continue;
      const off = horiz ? Math.max(0, b.top - a.bottom, a.top - b.bottom) : Math.max(0, b.left - a.right, a.left - b.right);
      if (off > along * 3 + 40) continue;
      const score = along + off * 3;
      if (score < bestScore) { bestScore = score; best = node; }
    }
    return best;
  }
}
