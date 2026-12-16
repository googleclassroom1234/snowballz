// The damage panel at the top right of the driving HUD, under the run distance and the Heat Run
// money: a top-down outline of the car (front up, the car's left on the screen's left) split into
// its body panels, the engine and the four wheels, each coloured by how hurt it is (none, light,
// moderate, severe, destroyed), with the condition as a percent, the engine's state in a word and
// the repair line (R, the price, free for minor scrapes, red when it cannot be paid). A motorcycle gets a
// slim two-wheel outline. It fades in once the car is damaged and out when it is repaired, and
// pulses when damage goes up. The damage itself is damage.js; the colours and the layout are
// css/damage.css (classes hsd-; the bands are classes hsd-b0..hsd-b4, never inline colours).
// Added 2026-11-21. No three.js; DOM writes only when something changed.

const BANDS = [0.05, 0.25, 0.5, 0.85];
const SHOW_AT = 0.02;          // fades in at 2% overall damage, out when it is back to nothing
const HIDE_BELOW = 0.0005;
const HIT_STEP = 0.004;        // overall damage jumping by this much in one update is a hit: the panel pulses
const ZONES = ['front', 'rear', 'left', 'right', 'engine', 'fl', 'fr', 'rl', 'rr'];
const ENGINE = ['Engine OK', 'Smoking', 'Heavy smoke', 'On fire', 'Wrecked'];
const money = (n) => '$' + Math.round(Math.max(0, n)).toLocaleString('en-US');

const band = (v, b) => (v >= b[3] ? 4 : v >= b[2] ? 3 : v >= b[1] ? 2 : v >= b[0] ? 1 : 0);

// Both outlines are drawn on a 60 x 100 grid, front at the top. Zones carry data-z; the cabin,
// the handlebars and the seat are neutral (hsd-cab) and never change colour.
function carSvg(rearEngine) {
  const ey = rearEngine ? 78 : 10;
  return `<svg class="hsd-svg" viewBox="0 0 60 100" aria-hidden="true">
    <rect class="hsd-z" data-z="fl" x="3.6" y="13" width="6" height="15" rx="1.8"/>
    <rect class="hsd-z" data-z="fr" x="50.4" y="13" width="6" height="15" rx="1.8"/>
    <rect class="hsd-z" data-z="rl" x="3.6" y="71" width="6" height="15" rx="1.8"/>
    <rect class="hsd-z" data-z="rr" x="50.4" y="71" width="6" height="15" rx="1.8"/>
    <path class="hsd-z" data-z="front" d="M11.6 26 L12 15 C12.4 8.8 16 5.4 23 5.4 L37 5.4 C44 5.4 47.6 8.8 48 15 L48.4 26 Z"/>
    <path class="hsd-z" data-z="left" d="M11.6 27.8 L18.6 27.8 L18.6 72.2 L11.6 72.2 Q10.4 50 11.6 27.8 Z"/>
    <path class="hsd-z" data-z="right" d="M48.4 27.8 L41.4 27.8 L41.4 72.2 L48.4 72.2 Q49.6 50 48.4 27.8 Z"/>
    <path class="hsd-z" data-z="rear" d="M11.6 74 L48.4 74 L48 85 C47.6 91.2 44 94.6 37 94.6 L23 94.6 C16 94.6 12.4 91.2 12 85 Z"/>
    <path class="hsd-cab" d="M21.4 31 Q30 27.6 38.6 31 L39.4 69.4 Q30 71.6 20.6 69.4 Z"/>
    <path class="hsd-cab hsd-ln" d="M22 39.5 Q30 36.8 38 39.5 M21.4 63.5 Q30 65.6 38.6 63.5"/>
    <g class="hsd-z hsd-eng" data-z="engine"><rect x="21.5" y="${ey}" width="17" height="12" rx="1.6"/><path d="M24.5 ${ey + 4} H35.5 M24.5 ${ey + 8} H35.5"/></g>
  </svg>`;
}

function bikeSvg() {
  return `<svg class="hsd-svg hsd-svg--bike" viewBox="0 0 60 100" aria-hidden="true">
    <rect class="hsd-z" data-z="fl" x="26" y="3" width="8" height="20" rx="3.6"/>
    <rect class="hsd-z" data-z="rl" x="25.4" y="76" width="9.2" height="21" rx="4"/>
    <path class="hsd-cab hsd-ln" d="M14 27.5 Q30 24.5 46 27.5"/>
    <path class="hsd-z" data-z="front" d="M23.5 35.5 L24.6 26.5 Q30 21.8 35.4 26.5 L36.5 35.5 Z"/>
    <path class="hsd-z" data-z="left" d="M19 37.5 L24.4 37.5 L24.4 64.5 L20.6 64.5 Q18 51 19 37.5 Z"/>
    <path class="hsd-z" data-z="right" d="M41 37.5 L35.6 37.5 L35.6 64.5 L39.4 64.5 Q42 51 41 37.5 Z"/>
    <path class="hsd-cab" d="M26 37.5 L34 37.5 L34 66 L26 66 Z"/>
    <path class="hsd-z" data-z="rear" d="M24.6 67 L35.4 67 L34.6 74.2 Q30 76.2 25.4 74.2 Z"/>
    <g class="hsd-z hsd-eng" data-z="engine"><rect x="25.6" y="42" width="8.8" height="14" rx="1.4"/><path d="M27.6 46.6 H32.4 M27.6 51.2 H32.4"/></g>
  </svg>`;
}

export class DamageHud {
  constructor(hudRoot) {
    this.root = hudRoot;
    const el = document.createElement('div');
    el.className = 'hsd';
    el.setAttribute('aria-hidden', 'true');
    el.innerHTML = `
      <div class="hsd-read">
        <div class="hsd-cond"><small>Condition</small><b>100%</b></div>
        <div class="hsd-engw">Engine OK</div>
        <div class="hsd-rep"><span class="hs-key hsd-key">R</span><small>Repair</small><b></b></div>
      </div>
      <div class="hsd-car"></div>`;
    hudRoot.appendChild(el);
    const q = (s) => el.querySelector(s);
    this.el = { wrap: el, car: q('.hsd-car'), cond: q('.hsd-cond'), condV: q('.hsd-cond b'), eng: q('.hsd-engw'), rep: q('.hsd-rep'), repV: q('.hsd-rep b') };
    this.zones = {};
    this.last = { bands: {}, shape: null, opts: null };
    this.visible = false;
    this.show(true);
  }

  // false hides it entirely (garage, menus); true lets frame() show it when the car is damaged.
  show(on) {
    if (this.on === !!on) return;      // called every frame: touch the DOM only on a change
    this.on = !!on;
    this.el.wrap.style.display = on ? '' : 'none';
  }

  // view: damage.js's view (front..rr, overall, stage, limp, version). opts: { cost, free, canPay, bike, rearEngine, bands }.
  frame(view, opts = {}) {
    if (!this.on || !view) return;
    const L = this.last, E = this.el;
    const b = opts.bands || BANDS;
    const ok = L.opts;
    const same = ok && L.version === view.version && ok.cost === opts.cost && ok.free === !!opts.free && ok.canPay === (opts.canPay !== false)
      && ok.bike === !!opts.bike && ok.rearEngine === !!opts.rearEngine && ok.b0 === b[0] && ok.b1 === b[1] && ok.b2 === b[2] && ok.b3 === b[3];
    if (same) return;
    L.version = view.version;
    L.opts = { cost: opts.cost, free: !!opts.free, canPay: opts.canPay !== false, bike: !!opts.bike, rearEngine: !!opts.rearEngine, b0: b[0], b1: b[1], b2: b[2], b3: b[3] };

    // The outline: redrawn only when the car changes between car and bike or the engine moves.
    const shape = opts.bike ? 'bike' : opts.rearEngine ? 'rear' : 'front';
    if (L.shape !== shape) {
      E.car.innerHTML = opts.bike ? bikeSvg() : carSvg(!!opts.rearEngine);
      this.zones = {};
      for (const z of E.car.querySelectorAll('[data-z]')) this.zones[z.dataset.z] = z;
      L.bands = {};
      L.shape = shape;
    }

    const overall = Math.min(1, Math.max(0, view.overall || 0));
    const vis = this.visible ? overall > HIDE_BELOW : overall >= SHOW_AT;
    const hit = vis && overall >= (L.overall ?? 0) + HIT_STEP;   // a jump since the last update; a fire's slow burn does not pulse
    L.overall = overall;

    const up = [];
    for (const k of ZONES) {
      const z = this.zones[k];
      if (!z) continue;
      const n = band(view[k] || 0, b);
      if (L.bands[k] === n) continue;
      if (n > (L.bands[k] ?? 0) && vis) up.push(z);
      z.classList.remove('hsd-b' + L.bands[k], 'hsd-up');
      z.classList.add('hsd-b' + n);
      L.bands[k] = n;
    }

    const pct = Math.max(0, Math.round((1 - overall) * 100));
    if (L.pct !== pct) { E.condV.textContent = pct + '%'; L.pct = pct; }
    const ob = band(overall, b);
    if (L.ob !== ob) { E.cond.className = 'hsd-cond hsd-b' + ob; L.ob = ob; }

    const st = view.limp ? 4 : Math.max(0, Math.min(3, view.stage | 0));
    if (L.st !== st) { E.eng.textContent = ENGINE[st]; E.eng.className = 'hsd-engw hsd-engw--s' + st; L.st = st; }

    const rep = opts.free ? 'free' : opts.cost > 0 ? money(opts.cost) + (opts.canPay === false ? '|short' : '') : '';
    if (L.rep !== rep) {
      E.repV.textContent = opts.free ? 'Free' : opts.cost > 0 ? money(opts.cost) : '';
      E.rep.className = 'hsd-rep' + (!rep ? ' hsd-rep--off' : '') + (opts.free ? ' hsd-rep--free' : '') + (rep.endsWith('|short') ? ' hsd-rep--short' : '');
      L.rep = rep;
    }

    if (this.visible !== vis) { E.wrap.classList.toggle('hsd--on', vis); this.visible = vis; }

    // Restart the pulse (panel) and the flash (zones whose band went up): one reflow for all of them.
    if (hit || up.length) {
      if (hit) E.wrap.classList.remove('hsd--hit');
      void E.wrap.offsetWidth;
      if (hit) E.wrap.classList.add('hsd--hit');
      for (const z of up) z.classList.add('hsd-up');
    }
  }
}
