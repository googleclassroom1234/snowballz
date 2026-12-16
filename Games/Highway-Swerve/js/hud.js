// Driving HUD. Streak (the skill chain) top centre; cash, level and boost top
// left; run distance or race position top right; rev counter, speed, gear and
// nitrous bottom right. On top of those, the feedback for the moment things
// happen: the scoring lines, tier-ups, near-miss edge flashes, payouts flying
// into the cash, the end-of-streak payoff, race lights and result, challenge
// and level banners, toasts, and the helicopter-camera overlay.
//
// Plain DOM over the 3D canvas. frame() is the hot path: it compares against
// the last value it displayed and writes to the DOM only when that changes,
// never reads layout, allocates nothing, and moves things with transform and
// opacity only (the rev sweep and the nitrous arc are SVG stroke offsets, picked
// from precomputed strings). One-off feedback runs on the Web Animations API
// from the event methods, never from frame().
import { MPS_TO_MPH, MPS_TO_KMH, TIERS } from './data.js';

const REDUCED = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };
const EVENT_LIFE = 2400;   // ms a feed line stays up after its last hit
const FEED_ROWS = 3;       // feed lines shown at once
const OVER_LIFE = 3700;    // ms the payoff stays up
const OVER_MIN = 2050;     // a new streak may cut the payoff short, but not before its money has landed
const COUNT_MS = 800;      // payoff count-up
const FLY_AT = 1450;       // ms after a payout before the money leaves for the cash readout
const FLY_MS = 420;
const NOTE_LIFE = 3800;
const TOAST_LIFE = 1800;
const GO_LIFE = 950;
const TICKS = 40;          // rev counter minor ticks; a numeral every fifth
const SWEEP = 270;         // degrees of dial between idle and the limiter
const REDLINE = 0.86;      // where the red zone starts
const HOT = 0.95;          // the whole counter turns red from here (an automatic shifts at 0.985)
const SHIFT_AT = 0.9;      // manual gearbox: shift cue from here
const TOP = 98;            // m/s where the speed effects top out (about 220 mph)
const PUSH_STEPS = 8;

const clamp01 = (v) => (v > 1 ? 1 : v > 0 ? v : 0);
const easeOut = (t) => 1 - (1 - t) * (1 - t) * (1 - t);

function commas(n) {
  const s = String(Math.round(Math.abs(n)));
  let out = '';
  for (let i = 0; i < s.length; i++) {
    if (i && (s.length - i) % 3 === 0) out += ',';
    out += s[i];
  }
  return out;
}
const ORD = ['TH', 'ST', 'ND', 'RD'];
const ordinal = (n) => (n % 100 >= 11 && n % 100 <= 13 ? 'TH' : ORD[n % 10] || 'TH');

function clock(sec) {
  const t = Math.max(0, Math.floor(sec * 10));
  const m = (t / 600) | 0;
  const s = ((t / 10) | 0) % 60;
  return m + ':' + (s < 10 ? '0' : '') + s + '.' + (t % 10);
}

function tierIndex(mult) {
  for (let i = TIERS.length - 1; i > 0; i--) if (mult >= TIERS[i].mult) return i;
  return 0;
}

// A tier's colours as custom properties on `node`: --hs-tier, and for the
// top tiers --hs-tier-grad (a gradient that repeats seamlessly) with data-grad set.
function paintTier(node, i) {
  const t = TIERS[i];
  node.style.setProperty('--hs-tier', t.color);
  if (t.grad) {
    node.style.setProperty('--hs-tier-grad', 'linear-gradient(100deg, ' + t.grad.concat(t.grad[0]).join(', ') + ')');
    node.dataset.grad = '';
  } else delete node.dataset.grad;
}

// Speed pushes the corner groups outward a little, like the field of view
// opening up. Precomputed so frame() only picks a string.
const PUSH = { tl: [], tr: [], br: [] };
for (let k = 0; k <= PUSH_STEPS; k++) {
  const p = (k / PUSH_STEPS) * 1.1;
  const u = (f) => `calc(var(--hs-u) * ${(f * p).toFixed(3)})`;
  PUSH.tl.push(k ? `translate(${u(-1)}, ${u(-0.6)})` : 'none');
  PUSH.tr.push(k ? `translate(${u(1)}, ${u(-0.6)})` : 'none');
  PUSH.br.push(k ? `translate(${u(1)}, ${u(0.8)})` : 'none');
}

// Style strings for the per-frame readouts, built once so frame() only looks
// them up: scale steps of 1/200, needle angles and the rev sweep in half
// degrees, timer steps of 1/300, vignette steps of 1/20.
const SCALE_X = [];
const SCALE_Y = [];
const NOS_OFF = [];        // nitrous arc stroke offsets (path length 1)
for (let i = 0; i <= 200; i++) {
  SCALE_X.push(`scaleX(${i / 200})`);
  SCALE_Y.push(`scaleY(${i / 200})`);
  NOS_OFF.push((1 - i / 200).toFixed(3));
}
const NEEDLE = [];
const REV_OFF = [];        // rev sweep stroke offsets (path length 1)
for (let i = 0; i <= SWEEP * 2; i++) {
  NEEDLE.push(`rotate(${i / 2 - SWEEP / 2}deg)`);
  REV_OFF.push((1 - i / (SWEEP * 2)).toFixed(4));
}
const TIMER = [];
for (let i = 0; i <= 300; i++) TIMER.push(`scaleX(${(i / 300).toFixed(4)})`);
const VIG = [];
for (let i = 0; i <= 20; i++) VIG.push((0.3 + i * 0.035).toFixed(3));
const step200 = (v) => Math.round(clamp01(v) * 200);
const TAPE = [];           // heading tape offsets, half-degree steps over one turn
for (let i = 0; i < 720; i++) TAPE.push(`translateX(${(-((i / 2 + 60) / 480) * 100).toFixed(3)}%)`);

// Keyframes and timings are built once. Every move is short (120 to 260 ms),
// transform and opacity only, with a slight slide or skew.
const A = {
  multIn: [{ transform: 'scale(1.45) skewX(-10deg)', opacity: 0 }, { transform: 'scale(0.97)', opacity: 1, offset: 0.6 }, { transform: 'scale(1)', opacity: 1 }],
  flash: [{ opacity: 1 }, { opacity: 0 }],
  tapeIn: [{ transform: 'translateX(-18%) skewX(-16deg)', opacity: 0 }, { transform: 'translateX(0) skewX(0deg)', opacity: 1 }],
  sweep: [{ transform: 'translateX(-40%)', opacity: 0 }, { opacity: 1, offset: 0.3 }, { transform: 'translateX(40%)', opacity: 0 }],
  edge: [{ opacity: 0 }, { opacity: 1, offset: 0.25 }, { opacity: 0 }],
  burstL: [{ transform: 'scaleX(0.05)', opacity: 1 }, { transform: 'scaleX(1)', opacity: 0 }],
  burstR: [{ transform: 'scaleX(0.05)', opacity: 1 }, { transform: 'scaleX(1)', opacity: 0 }],
  popIn: [{ transform: 'translateX(-14%) skewX(-14deg)', opacity: 0 }, { transform: 'translateX(0) skewX(0deg)', opacity: 1 }],
  popN: [{ transform: 'scale(1.3)' }, { transform: 'scale(1)' }],
  fade: [{ opacity: 0 }, { opacity: 1 }],
  fadeOut: [{ opacity: 1 }, { opacity: 0 }],
  nmGlow: [{ opacity: 0 }, { opacity: 1, offset: 0.2 }, { opacity: 0 }],
  nmChev: [{ transform: 'translateX(-30%)', opacity: 0 }, { opacity: 1, offset: 0.2 }, { transform: 'translateX(40%)', opacity: 0 }],
  joltL: [{ transform: 'translateX(0)' }, { transform: 'translateX(0.8%)', offset: 0.3 }, { transform: 'translateX(0)' }],
  joltR: [{ transform: 'translateX(0)' }, { transform: 'translateX(-0.8%)', offset: 0.3 }, { transform: 'translateX(0)' }],
  overIn: [{ transform: 'translateX(-50%) translateY(-25%) skewX(-10deg)', opacity: 0 }, { transform: 'translateX(-50%) translateY(0) skewX(0deg)', opacity: 1 }],
  overCrash: [
    { transform: 'translateX(-50%) scale(1.1)', opacity: 0 }, { transform: 'translateX(-51.6%) scale(1)', opacity: 1, offset: 0.35 },
    { transform: 'translateX(-48.8%)', offset: 0.65 }, { transform: 'translateX(-50%)' }],
  overOut: [{ transform: 'translateX(-50%) translateY(0)', opacity: 1 }, { transform: 'translateX(-50%) translateY(-20%)', opacity: 0 }],
  punch: [{ transform: 'scale(1)' }, { transform: 'scale(1.08)', offset: 0.35 }, { transform: 'scale(1)' }],
  noteIn: [{ transform: 'translateX(-10%) skewX(-12deg)', opacity: 0 }, { transform: 'translateX(0) skewX(0deg)', opacity: 1 }],
  noteOut: [{ transform: 'translateX(0)', opacity: 1 }, { transform: 'translateX(-8%)', opacity: 0 }],
  goIn: [{ transform: 'scale(1.35) skewX(-8deg)', opacity: 0 }, { transform: 'scale(1) skewX(0deg)', opacity: 1 }],
  detach: [{ opacity: 1 }, { opacity: 0.18, offset: 0.12 }, { opacity: 0.18 }],
};
const T = {
  multIn: { duration: 240, easing: 'cubic-bezier(.2,.9,.3,1)' },
  flash: { duration: 220, easing: 'ease-out' },
  tapeIn: { duration: 220, delay: 40, easing: 'cubic-bezier(.2,.9,.3,1)', fill: 'backwards' },
  sweep: { duration: 260, easing: 'cubic-bezier(.3,.6,.4,1)' },
  edge: { duration: 260, easing: 'ease-out' },
  burst: { duration: 260, easing: 'cubic-bezier(.1,.8,.3,1)' },
  popIn: { duration: 200, easing: 'cubic-bezier(.2,.9,.3,1)' },
  popN: { duration: 180, easing: 'cubic-bezier(.2,.9,.3,1)' },
  nm: { duration: 220, easing: 'ease-out' },
  nmHot: { duration: 260, easing: 'ease-out' },
  jolt: { duration: 160, easing: 'ease-out' },
  overIn: { duration: 240, easing: 'cubic-bezier(.2,.9,.3,1)' },
  overCrash: { duration: 260, easing: 'cubic-bezier(.2,.9,.3,1)' },
  overOut: { duration: 200, easing: 'ease-in', fill: 'forwards' },
  punch: { duration: 220, easing: 'ease-out' },
  landFlash: { duration: 260, easing: 'ease-out' },
  noteIn: { duration: 220, easing: 'cubic-bezier(.2,.9,.3,1)' },
  noteOut: { duration: 180, easing: 'ease-in', fill: 'forwards' },
  goIn: { duration: 220, easing: 'cubic-bezier(.2,.9,.3,1)' },
  detach: { duration: 2400, easing: 'ease-out' },
  quick: { duration: 140, easing: 'ease-out' },
  quickOut: { duration: 140, easing: 'ease-in', fill: 'forwards' },
};

function polar(r, deg) {
  const a = (deg * Math.PI) / 180;
  return [100 + r * Math.sin(a), 100 - r * Math.cos(a)];
}
const f1 = (v) => v.toFixed(2);

// Arc from angle a0 to a1 (degrees clockwise from the top) at radius r.
function arcPath(r, a0, a1) {
  const [x0, y0] = polar(r, a0);
  const [x1, y1] = polar(r, a1);
  return `M${f1(x0)} ${f1(y0)}A${r} ${r} 0 ${a1 - a0 > 180 ? 1 : 0} 1 ${f1(x1)} ${f1(y1)}`;
}

// Rev counter: an open arc with fine ticks and small numerals (thousands of
// revs, 0 to 8), the red zone outside the arc from the redline on, the sweep
// drawn over the arc up to the revs, and a thin nitrous arc inside it.
const R_ARC = 90;
const NOS_A0 = -SWEEP / 2;
const NOS_A1 = -SWEEP / 2 + 84;
function arcSvg() {
  const a0 = -SWEEP / 2;
  const a1 = SWEEP / 2;
  let ticks = '';
  let nums = '';
  for (let i = 0; i <= TICKS; i++) {
    const a = a0 + (SWEEP * i) / TICKS;
    const major = i % 5 === 0;
    const red = i / TICKS >= REDLINE;
    const [x0, y0] = polar(R_ARC - 2.5, a);
    const [x1, y1] = polar(R_ARC - (major ? 10 : 6), a);
    ticks += `<path class="hs-tick${major ? ' hs-tick--maj' : ''}${red ? ' hs-tick--red' : ''}" d="M${f1(x0)} ${f1(y0)}L${f1(x1)} ${f1(y1)}"/>`;
    if (major) {
      const [tx, ty] = polar(R_ARC - 19, a);
      nums += `<text class="${red ? 'hs-tick--red' : ''}" x="${f1(tx)}" y="${f1(ty + 3.4)}">${i / 5}</text>`;
    }
  }
  const redA = a0 + SWEEP * REDLINE;
  return `<svg class="hs-arc" viewBox="0 0 200 200" aria-hidden="true">
    <path class="hs-arc__track" d="${arcPath(R_ARC, a0, a1)}"/>
    <path class="hs-arc__red" d="${arcPath(R_ARC + 4.5, redA, a1)}"/>
    <path class="hs-arc__rev" pathLength="1" d="${arcPath(R_ARC, a0, a1)}"/>
    <g class="hs-arc__ticks">${ticks}</g><g class="hs-arc__nums">${nums}</g>
    <path class="hs-nosarc hs-nosarc__track" d="${arcPath(R_ARC - 30, NOS_A0, NOS_A1)}"/>
    <path class="hs-nosarc hs-nosarc__fill" pathLength="1" d="${arcPath(R_ARC - 30, NOS_A0, NOS_A1)}"/>
  </svg>`;
}

function tapeHtml() {
  // -60..420 degrees so the strip never runs out either side of a full turn.
  const names = { 0: 'N', 90: 'E', 180: 'S', 270: 'W' };
  let out = '';
  for (let d = -60; d <= 420; d += 5) {
    const left = ((d + 60) / 480) * 100;
    const norm = ((d % 360) + 360) % 360;
    const major = d % 15 === 0;
    out += `<i class="${major ? 'hs-maj' : ''}" style="left:${left.toFixed(3)}%"></i>`;
    if (d % 30 === 0) out += `<em style="left:${left.toFixed(3)}%">${names[norm] || String(norm).padStart(3, '0')}</em>`;
  }
  return out;
}

function dms(v, pos, neg) {
  if (typeof v !== 'number' || !isFinite(v)) return v == null ? '' : String(v);
  const a = Math.abs(v);
  const d = Math.floor(a);
  const m = (a - d) * 60;
  return `${String(d).padStart(pos === 'E' ? 3 : 2, '0')}°${m.toFixed(3).padStart(6, '0')}' ${v < 0 ? neg : pos}`;
}

const TEMPLATE = `
<div class="hs-vig"></div>
<div class="hs-nosedge"></div>
<div class="hs-edge"></div>
<div class="hs-sweep"></div>
<div class="hs-nm hs-nm--l"><i class="hs-nm__glow"></i><i class="hs-nm__chev"></i></div>
<div class="hs-nm hs-nm--r"><i class="hs-nm__glow"></i><i class="hs-nm__chev"></i></div>
<div class="hs-heli">
  <div class="hs-heli__br hs-heli__br--tl"></div><div class="hs-heli__br hs-heli__br--tr"></div>
  <div class="hs-heli__br hs-heli__br--bl"></div><div class="hs-heli__br hs-heli__br--br"></div>
  <div class="hs-heli__ret"><svg viewBox="0 0 100 100"><path d="M50 8V36M50 64V92M8 50H36M64 50H92M30 22H22V30M70 22H78V30M30 78H22V70M70 78H78V70"/><circle cx="50" cy="50" r="1.6"/></svg></div>
  <div class="hs-heli__blk hs-heli__blk--bl">
    <b><i class="hs-heli__rec"></i>REC</b><span data-h="clock">00:00:00</span>
    <b>ZOOM</b><span data-h="zoom">1.0x</span>
  </div>
  <div class="hs-heli__blk hs-heli__blk--br">
    <b>TARGET</b><span data-h="tgt">0 MPH</span>
    <b>LAT</b><span data-h="lat"></span>
    <b>LON</b><span data-h="lon"></span>
  </div>
  <div class="hs-heli__alt"><b>ALT FT</b><span data-h="alt">0</span></div>
  <div class="hs-heli__hdg">
    <div class="hs-heli__hdgv" data-h="hdg">000°</div>
    <div class="hs-heli__tape"><div class="hs-heli__strip">${tapeHtml()}</div></div>
  </div>
</div>
<div class="hs-tl">
  <div class="hs-cashrow">
    <div class="hs-cash"><i class="hs-cash__flash"></i><span class="hs-cash__tag">$</span><span class="hs-cash__v">0</span></div>
    <div class="hs-boost"><b>2×</b><span>Cash</span><em>0:00</em></div>
  </div>
  <div class="hs-lvl"><span class="hs-lvl__n"><small>LV</small><b>1</b></span><span class="hs-lvl__bar"><i></i></span></div>
  <div class="hs-bans"></div>
  <div class="hs-goals" aria-label="Challenges"><div class="hs-goals__h">Challenges</div></div>
</div>
<div class="hs-tr">
  <div class="hs-dist"><span class="hs-dist__l">Run</span><span class="hs-dist__v">0.00</span><span class="hs-dist__u">mi</span></div>
  <div class="hs-race">
    <div class="hs-race__pos"><small class="hs-race__k">Position</small><b>1</b><span>/4</span></div>
    <div class="hs-race__info">
      <div class="hs-race__top"><span class="hs-race__name">Race</span><span class="hs-race__time">0:00.0</span></div>
      <div class="hs-race__bar"><i></i></div>
      <div class="hs-race__left"><b>0.00</b><span>km to go</span></div>
    </div>
  </div>
</div>
<div class="hs-streak" data-tier="0">
  <div class="hs-tape">Streak</div>
  <div class="hs-streak__row">
    <span class="hs-stake__v">$0</span>
    <div class="hs-mult">
      <div class="hs-mult__beat"><div class="hs-mult__in"><span class="hs-mult__x">×</span><span class="hs-mult__n">1</span></div></div>
      <div class="hs-mult__flash" aria-hidden="true"><span class="hs-mult__x">×</span><span class="hs-mult__n">1</span></div>
    </div>
  </div>
  <div class="hs-timer"><i class="hs-timer__fill"></i><i class="hs-burst hs-burst--l"></i><i class="hs-burst hs-burst--r"></i></div>
  <div class="hs-next"><span class="hs-next__bar"><i></i></span><span class="hs-next__m">×2</span></div>
  <div class="hs-feed"></div>
</div>
<div class="hs-over">
  <div class="hs-over__head"><span class="hs-over__tag">Streak banked</span></div>
  <div class="hs-over__cash hs-plus">$0</div>
  <div class="hs-over__best"><span>Best</span><i class="hs-dot">·</i><b class="hs-over__bestv">×1</b></div>
</div>
<div class="hs-lights" data-lit="0">
  <div class="hs-lights__box"><i></i><i></i><i></i></div>
  <div class="hs-lights__n">3</div>
</div>
<div class="hs-res">
  <div class="hs-res__tag">Finished</div>
  <div class="hs-res__pos"><b>1</b><span>ST</span></div>
  <div class="hs-res__row"><span class="hs-res__time">0:00.0</span><span class="hs-res__prize hs-plus">$0</span></div>
</div>
<div class="hs-br">
  <div class="hs-inst">
    <div class="hs-inst__shade"></div>
    <div class="hs-inst__glow"></div>
    ${arcSvg()}
    <div class="hs-needle"></div>
    <div class="hs-gear">N</div>
    <div class="hs-unit">MPH</div>
    <div class="hs-shift">Shift</div>
    <div class="hs-nos"><span class="hs-nos__l">Nitro</span><span class="hs-nos__bar"><i></i></span></div>
    <div class="hs-speed"><i></i><i></i><i>0</i></div>
  </div>
</div>
<div class="hs-fly hs-plus"></div><div class="hs-fly hs-plus"></div>
<div class="hs-toast"></div>
<div class="hs-zone" role="status"><span class="hs-zone__t">Speed zone</span><b class="hs-zone__v"></b><span class="hs-zone__u"></span><i class="hs-zone__bar"><i></i></i></div>
<div class="hs-hint" role="status"></div>`;

export class Hud {
  constructor(root, { settings } = {}) {
    this.root = root;
    root.classList.add('hs-layer', 'hs-hud', 'hs-hud--hidden');
    root.setAttribute('aria-hidden', 'true');
    root.innerHTML = TEMPLATE;
    const q = (sel) => root.querySelector(sel);
    const all = (sel) => [...root.querySelectorAll(sel)];

    this.el = {
      vig: q('.hs-vig'), edge: q('.hs-edge'), sweep: q('.hs-sweep'),
      nmL: q('.hs-nm--l'), nmR: q('.hs-nm--r'),
      tl: q('.hs-tl'), tr: q('.hs-tr'), br: q('.hs-br'),
      cash: q('.hs-cash'), cashV: q('.hs-cash__v'), cashFlash: q('.hs-cash__flash'),
      boost: q('.hs-boost'), boostV: q('.hs-boost em'),
      lvl: q('.hs-lvl'), lvlN: q('.hs-lvl__n b'), xp: q('.hs-lvl__bar i'), notes: q('.hs-bans'),
      dist: q('.hs-dist'), distV: q('.hs-dist__v'), distU: q('.hs-dist__u'),
      race: q('.hs-race'), racePos: q('.hs-race__pos b'), raceTot: q('.hs-race__pos span'),
      raceName: q('.hs-race__name'), raceTime: q('.hs-race__time'), raceLeft: q('.hs-race__left b'),
      raceLeftU: q('.hs-race__left span'), raceBar: q('.hs-race__bar i'),
      streak: q('.hs-streak'), mult: q('.hs-mult'), multIn: q('.hs-mult__in'), multFlash: q('.hs-mult__flash'),
      nums: all('.hs-mult__n'), burstL: q('.hs-burst--l'), burstR: q('.hs-burst--r'),
      timer: q('.hs-timer__fill'),
      tape: q('.hs-tape'), stake: q('.hs-stake__v'), next: q('.hs-next__bar i'), nextM: q('.hs-next__m'), feed: q('.hs-feed'),
      over: q('.hs-over'), overTag: q('.hs-over__tag'), overCash: q('.hs-over__cash'), overBest: q('.hs-over__bestv'),
      lights: q('.hs-lights'), lightsN: q('.hs-lights__n'),
      res: q('.hs-res'), resTag: q('.hs-res__tag'), resPos: q('.hs-res__pos b'), resOrd: q('.hs-res__pos span'),
      resTime: q('.hs-res__time'), resPrize: q('.hs-res__prize'),
      nos: q('.hs-nos'), nosBar: q('.hs-nos__bar i'), nosArc: q('.hs-nosarc__fill'), nosL: q('.hs-nos__l'), rev: q('.hs-arc__rev'),
      inst: q('.hs-inst'), needle: q('.hs-needle'), digits: all('.hs-speed i'), unit: q('.hs-unit'), gear: q('.hs-gear'),
      flys: all('.hs-fly'), toast: q('.hs-toast'), zone: q('.hs-zone'), zoneV: q('.hs-zone__v'), zoneU: q('.hs-zone__u'), zoneBar: q('.hs-zone__bar > i'), strip: q('.hs-heli__strip'), hint: q('.hs-hint'),
    };
    this.heliEl = {};
    for (const n of root.querySelectorAll('[data-h]')) this.heliEl[n.dataset.h] = n;

    // Feed lines and banners are pooled: nothing is created while driving.
    this.lines = [];
    for (let i = 0; i < FEED_ROWS + 2; i++) {
      const el = document.createElement('div');
      el.className = 'hs-ev';
      el.innerHTML = '<div class="hs-ev__in"><b class="hs-ev__cash hs-plus"></b><span class="hs-ev__label"></span><span class="hs-ev__n"></span></div>';
      this.el.feed.appendChild(el);
      const inner = el.firstChild;
      this.lines.push({ el, inner, cash: inner.children[0], label: inner.children[1], n: inner.children[2], id: null, count: 0, total: 0, live: false, timer: 0, row: -1 });
    }
    this.live = [];      // live lines, newest first

    this.notePool = [];
    for (let i = 0; i < 3; i++) {
      const el = document.createElement('div');
      el.className = 'hs-ban';
      el.innerHTML = '<span class="hs-ban__k"></span><span class="hs-ban__t"></span><span class="hs-ban__r"></span>';
      this.el.notes.appendChild(el);
      this.notePool.push({ el, k: el.children[0], t: el.children[1], r: el.children[2], live: false, timer: 0, row: -1 });
    }
    this.noteLive = [];
    this.noteQueue = [];

    // The challenges under the banners (goals()): three pooled rows, written only when one changes.
    this.goalRows = [];
    const goalsEl = root.querySelector('.hs-goals');
    for (let i = 0; i < 3; i++) {
      const el = document.createElement('div');
      el.className = 'hs-goal';
      el.hidden = true;
      el.innerHTML = '<span class="hs-goal__t"></span><span class="hs-goal__c"></span><span class="hs-goal__bar"><i></i></span>';
      goalsEl.appendChild(el);
      this.goalRows.push({ el, t: el.children[0], c: el.children[1], bar: el.children[2].firstChild, key: '', id: null, fraction: -1, done: false, timer: 0 });
    }
    this.goalsEl = goalsEl;

    this.flyFree = this.el.flys.slice();
    this.last = {};
    this.cashShown = null;
    this.hold = 0;             // banked cash not yet counted into the readout: it is still flying
    this.pendShown = 0;
    this.tLast = 0;
    this.over = { on: false, at: 0, earned: 0, shown: -1, timer: 0, anim: null };
    this.payTimers = new Set();
    this.toastTimer = 0;
    this.goTimer = 0;
    this.mode = 'hidden';
    this.units = 'mph';
    this.k = MPS_TO_MPH;
    this.distK = 1 / 1609.344;
    this.vignette = true;
    this.manual = false;
    this.tier = 0;
    this.setSettings(settings || {});
  }

  setMode(mode) {
    this.mode = mode === 'drive' ? 'drive' : 'hidden';
    this.root.classList.toggle('hs-hud--hidden', this.mode !== 'drive');
    if (this.mode !== 'drive') {
      this._hideOver(true);
      this._clearEvents();
      this._clearNotes();
      for (const t of this.payTimers) clearTimeout(t);
      this.payTimers.clear();
      for (const f of this.el.flys) { f.getAnimations().forEach((a) => a.cancel()); f.classList.remove('hs-fly--on'); }
      this.flyFree = this.el.flys.slice();
      this.hold = 0;
      this.el.toast.classList.remove('hs-toast--on');
      this.zone(null);
      clearTimeout(this.goTimer);
      this.root.classList.remove('hs-hud--go');
    }
    this.cashShown = null;   // snap cash on the next frame instead of counting up from a stale value
    this.last.cashTarget = undefined;
    this.tLast = 0;
  }

  setSettings(settings = {}) {
    const units = settings.units === 'kmh' ? 'kmh' : 'mph';
    const hud = settings.hud === 'low' || settings.hud === 'none' ? settings.hud : 'full';
    this.units = units;
    this.k = units === 'kmh' ? MPS_TO_KMH : MPS_TO_MPH;
    this.distK = units === 'kmh' ? 1 / 1000 : 1 / 1609.344;
    this.vignette = settings.vignette !== false;
    this.manual = settings.gearbox === 'manual';
    this.el.unit.textContent = units === 'kmh' ? 'KM/H' : 'MPH';
    this.el.distU.textContent = units === 'kmh' ? 'km' : 'mi';
    this.el.raceLeftU.textContent = units === 'kmh' ? 'km to go' : 'mi to go';
    const c = this.root.classList;
    c.toggle('hs-hud--low', hud === 'low');
    this.low = hud === 'low';
    c.toggle('hs-hud--none', hud === 'none');
    c.toggle('hs-hud--novig', !this.vignette);
    // Units changed: force the unit-dependent readouts to redraw.
    this.last.speed = this.last.dist = this.last.hTgt = this.last.rLeft = this.last.rLaps = this.last.ang = this.last.nos = -1;
    this.last.shift = undefined;
  }

  frame(s) {
    const L = this.last;
    const el = this.el;
    const now = performance.now();
    const dt = this.tLast ? Math.min(0.1, (now - this.tLast) / 1000) : 0.016;
    this.tLast = now;

    // Speed digits
    const spd = s.speed < 0 ? -s.speed : s.speed;
    const shown = (spd * this.k + 0.5) | 0;
    if (shown !== L.speed) {
      L.speed = shown;
      const d0 = shown >= 100 ? String((shown / 100) | 0) : '';
      const d1 = shown >= 10 ? String(((shown / 10) | 0) % 10) : '';
      const d2 = String(shown % 10);
      if (d0 !== L.d0) { L.d0 = d0; el.digits[0].textContent = d0; }
      if (d1 !== L.d1) { L.d1 = d1; el.digits[1].textContent = d1; }
      if (d2 !== L.d2) { L.d2 = d2; el.digits[2].textContent = d2; }
    }

    // Rev counter: the sweep and the needle, in half-degree steps.
    const rpm = clamp01(s.rpm);
    const ang = Math.round(rpm * SWEEP * 2);
    if (ang !== L.ang) {
      L.ang = ang;
      el.needle.style.transform = NEEDLE[ang];
      if (!this.low) el.rev.style.strokeDashoffset = REV_OFF[ang];
    }
    const hot = rpm >= HOT;
    if (hot !== L.hot) { L.hot = hot; el.inst.classList.toggle('hs-inst--hot', hot); }
    const shift = this.manual && rpm >= SHIFT_AT && typeof s.gear === 'number' && s.gear < 7;
    if (shift !== L.shift) { L.shift = shift; el.inst.classList.toggle('hs-inst--shift', shift); }
    if (s.gear !== L.gear) {
      L.gear = s.gear;
      el.gear.textContent = s.gear;
      el.gear.dataset.g = s.gear;
    }

    // Nitrous
    const nitro = typeof s.nitro === 'number' ? s.nitro : -1;
    const hasNos = nitro >= 0;
    if (hasNos !== L.hasNos) { L.hasNos = hasNos; this.root.classList.toggle('hs-hud--nos', hasNos); }
    if (hasNos) {
      const n = step200(nitro);
      if (n !== L.nos) {
        L.nos = n;
        // Only the readout on screen is written: the arc, or the bar in the minimal HUD.
        if (this.low) el.nosBar.style.transform = SCALE_X[n];
        else el.nosArc.style.strokeDashoffset = NOS_OFF[n];
      }
      const ready = nitro >= 0.12;
      if (ready !== L.nosReady) { L.nosReady = ready; el.nos.classList.toggle('hs-nos--low', !ready); el.inst.classList.toggle('hs-inst--noslow', !ready); }
    }
    const boosting = hasNos && !!s.nitroActive;
    if (boosting !== L.boosting) {
      L.boosting = boosting;
      this.root.classList.toggle('hs-hud--boosting', boosting);
      el.nosL.textContent = boosting ? 'Boost' : 'Nitro';
    }

    // Cash counts toward the banked value instead of jumping. Money still in
    // flight from a payout is held back until it lands.
    const target = (s.cash | 0) - this.hold;
    if (this.cashShown === null) this.cashShown = target;
    if (target !== L.cashTarget) {
      if (L.cashTarget !== undefined && target > L.cashTarget && this.mode === 'drive') this._land();
      L.cashTarget = target;
    }
    if (this.cashShown !== target) {
      const diff = target - this.cashShown;
      const step = diff * Math.min(1, dt * 7);
      this.cashShown = Math.abs(diff) < 1.5 || Math.abs(step) >= Math.abs(diff) ? target : this.cashShown + (diff > 0 ? Math.max(1, step) : Math.min(-1, step));
    }
    const cashInt = Math.round(this.cashShown);
    if (cashInt !== L.cash) { L.cash = cashInt; el.cashV.textContent = commas(cashInt); }

    // Level and progress to the next
    const level = typeof s.level === 'number' ? s.level : -1;
    if (level !== L.level) {
      L.level = level;
      el.lvl.classList.toggle('hs-off', level < 0);
      if (level >= 0) el.lvlN.textContent = level;
    }
    if (level >= 0) {
      const xp = step200(s.xp || 0);
      if (xp !== L.xp) { L.xp = xp; el.xp.style.transform = SCALE_X[xp]; }
    }

    // 2x cash boost
    const boostS = s.boostLeft > 0 ? Math.ceil(s.boostLeft) : 0;
    if (boostS !== L.boostS) {
      if ((boostS > 0) !== (L.boostS > 0)) el.boost.classList.toggle('hs-boost--on', boostS > 0);
      L.boostS = boostS;
      if (boostS > 0) {
        const m = (boostS / 60) | 0;
        const sec = boostS % 60;
        el.boostV.textContent = m + ':' + (sec < 10 ? '0' : '') + sec;
      }
    }

    // Distance, two decimals up to 100 then one
    const dist = (s.distance * this.distK * 100) | 0;
    if (dist !== L.dist) {
      L.dist = dist;
      el.distV.textContent = dist < 10000 ? (dist / 100).toFixed(2) : (dist / 100).toFixed(1);
    }

    this._race(s.race);

    // Streak
    const st = s.streak;
    if (!st) {
      if (L.streakOn) { L.streakOn = false; el.streak.classList.remove('hs-streak--on'); }
    } else {
      if (!L.streakOn) {
        L.streakOn = true;
        this.pendShown = 0;
        L.pend = -1;
        el.streak.classList.add('hs-streak--on');
        if (this.over.on) this._cutOver(now);   // a new streak takes the slot back from the payoff
      }
      this._streakIdentity(st.mult, st.tierName, st.boost || 1);
      const t = Math.round(clamp01(st.timer) * 300);
      if (t !== L.timer) {
        L.timer = t;
        el.timer.style.transform = TIMER[t];
      }
      const low = st.timer < 0.28;
      if (low !== L.low) { L.low = low; el.streak.classList.toggle('hs-streak--low', low); }
      const pend = st.pending > 0 ? st.pending : 0;
      if (this.pendShown !== pend) {
        const diff = pend - this.pendShown;
        this.pendShown = Math.abs(diff) < 1 ? pend : this.pendShown + diff * Math.min(1, dt * 12);
      }
      const pendInt = Math.round(this.pendShown);
      if (pendInt !== L.pend) { L.pend = pendInt; el.stake.textContent = '$' + commas(pendInt); }
      const prog = step200(st.progress);
      if (prog !== L.prog) { L.prog = prog; el.next.style.transform = SCALE_X[prog]; }
    }

    // Payoff count-up
    const o = this.over;
    if (o.on && o.shown !== o.earned) {
      const k = REDUCED.matches ? 1 : clamp01((now - o.at) / COUNT_MS);
      const v = k >= 1 ? o.earned : Math.round(o.earned * easeOut(k));
      if (v !== o.shown) { o.shown = v; el.overCash.textContent = '$' + commas(v); }
    }

    // Aerial camera
    const heli = s.cam === 'heli';
    if (heli !== L.heli) { L.heli = heli; this.root.classList.toggle('hs-hud--heli', heli); }
    if (heli && s.heli) this._heli(s.heli);

    // Speed: the vignette closes in and the corners push outward, in steps.
    const sp = clamp01(spd / TOP);
    if (this.vignette) {
      const v = Math.round(sp * sp * 20);
      if (v !== L.vig) { L.vig = v; el.vig.style.opacity = VIG[v]; }
    }
    const push = REDUCED.matches ? 0 : Math.round(clamp01((spd - 30) / (TOP - 30)) * PUSH_STEPS);
    if (push !== L.push) {
      L.push = push;
      el.tl.style.transform = PUSH.tl[push];
      el.tr.style.transform = PUSH.tr[push];
      el.br.style.transform = PUSH.br[push];
    }
  }

  // A scoring event. The same id again while its line is still up counts up
  // on that line: the hit count from `count`, the cash summed.
  event({ id, label, cash = 0, count } = {}) {
    if (this.mode !== 'drive') return;
    let line = null;
    for (const l of this.live) if (l.id === id) { line = l; break; }
    if (line) {
      const n = count != null ? count : line.count + 1;
      if (n <= line.count) line.total = 0;   // the game restarted its count: so does the line
      line.count = n;
      line.total += cash;
      this._fillLine(line, label);
      line.n.animate(A.popN, REDUCED.matches ? T.quick : T.popN);
      line.cash.animate(A.popN, REDUCED.matches ? T.quick : T.popN);
      if (line !== this.live[0]) {   // bring it back to the top
        this.live.splice(this.live.indexOf(line), 1);
        this.live.unshift(line);
        this._layoutLines();
      }
    } else {
      line = this.lines.find((l) => !l.live) || this.live[this.live.length - 1];
      if (line.live) this._retire(line);
      line.id = id;
      line.count = count != null ? count : 1;
      line.total = cash;
      line.live = true;
      this._fillLine(line, label);
      this.live.unshift(line);
      while (this.live.length > FEED_ROWS) this._retire(this.live[this.live.length - 1]);
      // Start the new line at the top without sliding in from its old row.
      line.el.style.transition = 'none';
      line.el.style.setProperty('--r', 0);
      line.row = 0;
      line.el.classList.add('hs-ev--on');
      requestAnimationFrame(() => { line.el.style.transition = ''; });
      line.inner.animate(REDUCED.matches ? A.fade : A.popIn, REDUCED.matches ? T.quick : T.popIn);
      this._layoutLines();
    }
    clearTimeout(line.timer);
    line.timer = setTimeout(() => { this._retire(line); this._layoutLines(); }, EVENT_LIFE);
  }

  tierUp({ mult, tierName, tierColor } = {}) {
    const el = this.el;
    this._streakIdentity(mult, tierName, this.last.boost || 1);
    if (this.mode !== 'drive') return;
    if (REDUCED.matches) {
      el.multFlash.animate(A.flash, T.quick);
      el.edge.animate(A.edge, { duration: 360, easing: 'ease-out' });
      return;
    }
    // While the payoff holds the slot, the new tier only shows at the screen edge.
    if (this.over.on) { el.edge.animate(A.edge, T.edge); return; }
    el.multIn.animate(A.multIn, T.multIn);
    el.multFlash.animate(A.flash, T.flash);
    el.tape.animate(A.tapeIn, T.tapeIn);
    el.burstL.animate(A.burstL, T.burst);
    el.burstR.animate(A.burstR, T.burst);
    el.sweep.animate(A.sweep, T.sweep);
    el.edge.animate(A.edge, T.edge);
  }

  // tag: what the payoff says (the heat modes' hot cash); without one, banked or crashed.
  streakOver({ earned = 0, best = 1, crashed = false, tag = null } = {}) {
    if (this.mode !== 'drive') return;
    const el = this.el;
    const o = this.over;
    clearTimeout(o.timer);
    if (o.anim) { o.anim.cancel(); o.anim = null; }
    el.overTag.textContent = tag || (crashed ? 'Crashed' : 'Streak banked');
    el.overBest.textContent = '×' + best;
    paintTier(el.over, tierIndex(best));
    el.over.classList.toggle('hs-over--crash', !!crashed);
    el.over.classList.add('hs-over--on');
    this.root.classList.add('hs-hud--over');
    o.on = true;
    o.at = performance.now();
    o.earned = Math.round(earned);
    o.shown = -1;
    el.overCash.textContent = '$0';
    this._clearEvents();
    if (REDUCED.matches) {
      el.over.animate(A.fade, T.quick);
    } else {
      el.over.animate(crashed ? A.overCrash : A.overIn, crashed ? T.overCrash : T.overIn);
      if (crashed) {
        el.edge.style.setProperty('--hs-edge', 'var(--hs-red)');
        el.edge.animate(A.edge, T.edge).onfinish = () => el.edge.style.removeProperty('--hs-edge');
      }
    }
    o.timer = setTimeout(() => this._hideOver(false), OVER_LIFE);
  }

  // Cash just banked. It shows up in the readout when it lands there: flying
  // from the payoff (or the race result) when one is up, otherwise directly.
  payout({ amount = 0 } = {}) {
    amount = Math.round(amount);
    if (amount <= 0 || this.mode !== 'drive') return;
    this.hold += amount;
    // The payoff or race result that goes with this money appears after this
    // call, so the source is picked when the money leaves, not now.
    const t = setTimeout(() => {
      this.payTimers.delete(t);
      const o = this.over;
      const res = this.last.phase === 'finished';
      const from = res && amount === this.last.rPrize && !(o.on && amount === o.earned) ? this.el.resPrize
        : o.on ? this.el.overCash : res ? this.el.resPrize : null;
      this._fly(amount, from);
    }, FLY_AT);
    this.payTimers.add(t);
  }

  toast(text) {
    const t = this.el.toast;
    t.textContent = text;
    t.classList.add('hs-toast--on');
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => t.classList.remove('hs-toast--on'), TOAST_LIFE);
  }

  // A standing hint over the toast line (the start of a free drive: "Merge onto the
  // highway"). null hides it.
  hint(text) {
    if ((text || null) === (this.hintText || null)) return;
    this.hintText = text || null;
    if (text) this.el.hint.textContent = text;
    this.el.hint.classList.toggle('hs-hint--on', !!text);
  }

  // Speed zone readout: the average so far and how much of the stretch is done.
  // null hides it. avg is in the player's units already; unit is 'mph' or 'km/h'.
  zone(info) {
    const z = this.el.zone;
    if (!info) { if (this.zoneOn) { z.classList.remove('hs-zone--on'); this.zoneOn = false; } return; }
    if (!this.zoneOn) { z.classList.add('hs-zone--on'); this.zoneOn = true; }
    const v = String(Math.round(info.avg));
    if (v !== this.zoneLastV) { this.el.zoneV.textContent = v; this.zoneLastV = v; }
    if (info.unit !== this.zoneLastU) { this.el.zoneU.textContent = info.unit; this.zoneLastU = info.unit; }
    this.el.zoneBar.style.transform = `scaleX(${Math.max(0, Math.min(1, info.frac)).toFixed(3)})`;
  }

  // side: +1 the other car was on the left, -1 on the right.
  nearMiss({ side = 1, kind = 'nearMiss' } = {}) {
    if (this.mode !== 'drive') return;
    const n = side > 0 ? this.el.nmL : this.el.nmR;
    const hot = kind === 'inches';
    n.classList.toggle('hs-nm--hot', hot);
    const glow = n.firstChild;
    const chev = n.lastChild;
    if (REDUCED.matches) {
      glow.animate(A.nmGlow, { duration: hot ? 360 : 260, easing: 'ease-out' });
      return;
    }
    glow.animate(A.nmGlow, hot ? T.nmHot : T.nm);
    chev.animate(A.nmChev, hot ? T.nmHot : T.nm);
    if (hot) this.el.streak.animate(side > 0 ? A.joltL : A.joltR, T.jolt);   // the pass shoves the streak sideways
  }

  // The challenges on the driving screen: goals.js goalList(), at most three lines. A line that has moved
  // on since it was last shown lights up for a moment. Called on a change only, never from frame().
  goals(list = []) {
    this.goalsEl.classList.toggle('hs-goals--on', list.length > 0);
    this.goalRows.forEach((r, i) => {
      const g = list[i];
      r.el.hidden = !g;
      if (!g) { r.key = ''; r.id = null; return; }
      const key = `${g.id}|${g.count}|${g.done}`;
      if (key === r.key) return;
      const moved = r.id === g.id && (g.fraction > r.fraction || g.done !== r.done);
      r.key = key; r.id = g.id; r.fraction = g.fraction; r.done = g.done;
      r.t.textContent = g.title;
      r.t.dataset.short = g.short;
      r.c.textContent = g.count;
      r.bar.style.transform = `scaleX(${g.fraction.toFixed(3)})`;
      r.el.classList.toggle('hs-goal--done', g.done);
      r.el.classList.toggle('hs-goal--week', g.period === 'week');
      if (moved) {
        r.el.classList.add('hs-goal--lit');
        clearTimeout(r.timer);
        r.timer = setTimeout(() => r.el.classList.remove('hs-goal--lit'), 2500);
      }
    });
  }

  challengeDone({ title = '', reward = '' } = {}) {
    this._note('challenge', 'Challenge', title, reward);
  }

  levelUp({ level } = {}) {
    this._note('level', 'Level up', 'Level ' + level, '');
    if (this.mode === 'drive' && !REDUCED.matches) this.el.lvl.animate(A.punch, T.punch);
  }

  // The car being driven has gone up a level (progress.js drove): what it opened, if anything.
  carLevel({ name = '', level, opened = [] } = {}) {
    const open = opened.length ? `${opened.join(', ')} unlocked` : '';
    this._note('car', `Car level ${level}`, open || name, '');
  }

  // Internals ----------------------------------------------------------------

  // boost: a mode's multiplier stacked on the streak's (Heat Run difficulty): the figure shows
  // the product, the colours stay the streak tier's.
  _streakIdentity(mult, tierName, boost = 1) {
    const L = this.last;
    const el = this.el;
    if (mult !== L.mult || boost !== L.boost) {
      L.mult = mult; L.boost = boost;
      el.nums[0].textContent = mult * boost;
      el.nums[1].textContent = mult * boost;
      const i = tierIndex(mult);
      this.tier = i;
      el.streak.dataset.tier = i;
      paintTier(this.root, i);   // on the HUD root: the edge pulse and the sweep take the colour too
      const next = TIERS[i + 1];
      el.nextM.textContent = next ? '×' + next.mult * boost : 'Max';
    }
    const name = tierName || 'Streak';
    if (name !== L.tierName) { L.tierName = name; el.tape.textContent = name; }
  }

  _race(r) {
    const L = this.last;
    const el = this.el;
    const phase = r ? r.phase : null;
    if (phase !== L.phase) {
      const c = this.root.classList;
      const prev = L.phase;
      L.phase = phase;
      c.toggle('hs-hud--race', phase === 'racing' || phase === 'finished');
      c.toggle('hs-hud--count', phase === 'countdown');
      c.toggle('hs-hud--result', phase === 'finished');
      if (phase === 'racing' && prev === 'countdown') {
        el.lights.dataset.lit = 'go';
        el.lightsN.textContent = 'GO';
        c.add('hs-hud--go');
        if (!REDUCED.matches) el.lightsN.animate(A.goIn, T.goIn);
        clearTimeout(this.goTimer);
        this.goTimer = setTimeout(() => c.remove('hs-hud--go'), GO_LIFE);
      }
      if (phase === 'finished') {
        const p = r.position | 0;
        el.resPos.textContent = p;
        el.resOrd.textContent = ordinal(p);
        el.resTag.textContent = (r.won ? 'You won' : 'Finished') + (r.name ? ' · ' + r.name : '');
        el.resTime.textContent = clock(r.time || 0);
        L.rPrize = Math.round(r.prize || 0);
        el.resPrize.textContent = r.prize > 0 ? '$' + commas(r.prize) : 'No prize';
        el.resPrize.classList.toggle('hs-plus', r.prize > 0);
        el.res.classList.toggle('hs-res--won', !!r.won);
        if (!REDUCED.matches) el.res.animate(A.overIn, T.overIn);
      }
      if (phase === 'countdown') L.count = -1;
      if (phase === 'countdown' || !phase) { L.rPos = -1; L.rMax = 0; }
      if (r && r.name !== L.raceName) { L.raceName = r.name; el.raceName.textContent = r.name || 'Race'; }
    }
    if (!r) return;
    if (phase === 'countdown') {
      const n = r.count | 0;
      if (n !== L.count) {
        L.count = n;
        el.lights.dataset.lit = n > 0 ? String(4 - n) : '0';
        el.lightsN.textContent = n > 0 ? n : '';
        if (n > 0 && !REDUCED.matches) el.lightsN.animate(A.goIn, T.goIn);
      }
      return;
    }
    const pos = r.position | 0;
    if (pos !== L.rPos) {
      const first = L.rPos === undefined || L.rPos < 0;
      L.rPos = pos;
      el.racePos.textContent = pos;
      el.race.classList.toggle('hs-race--lead', pos === 1);
      if (!first && !REDUCED.matches) el.racePos.animate(A.popN, T.popN);
    }
    const tot = r.total | 0;
    if (tot !== L.rTot) { L.rTot = tot; el.raceTot.textContent = '/' + tot; }
    // Lap races count laps; the rest count distance to the line.
    const laps = r.laps > 0 ? r.laps | 0 : 0;
    if (laps !== L.rLaps) {
      L.rLaps = laps;
      L.rLeft = -1;
      el.raceLeftU.textContent = laps ? 'lap' : this.units === 'kmh' ? 'km to go' : 'mi to go';
    }
    const left = laps ? (r.lap | 0) * 100 + laps : Math.round((r.remaining || 0) * this.distK * 100);
    if (left !== L.rLeft) { L.rLeft = left; el.raceLeft.textContent = laps ? (r.lap | 0) + '/' + laps : (left / 100).toFixed(2); }
    if (!(L.rMax >= r.remaining)) L.rMax = r.remaining;   // lap races give no length: measure from the start
    const span = r.length > 0 ? r.length : L.rMax;
    const prog = span > 0 ? step200(1 - r.remaining / span) : 0;
    if (prog !== L.rProg) { L.rProg = prog; el.raceBar.style.transform = SCALE_X[prog]; }
    const tenth = Math.floor((r.time || 0) * 10);
    if (tenth !== L.rTime) { L.rTime = tenth; el.raceTime.textContent = clock(r.time || 0); }
  }

  _fillLine(line, label) {
    line.cash.textContent = line.total ? '$' + commas(line.total) : '';
    if (line.label.textContent !== label) line.label.textContent = label || '';
    line.n.textContent = line.count > 1 ? '×' + line.count : '';
  }

  _retire(line) {
    if (!line.live) return;
    line.live = false;
    line.id = null;
    clearTimeout(line.timer);
    line.el.classList.remove('hs-ev--on');
    const i = this.live.indexOf(line);
    if (i >= 0) this.live.splice(i, 1);
  }

  _layoutLines() {
    for (let i = 0; i < this.live.length; i++) {
      const l = this.live[i];
      if (l.row !== i) { l.row = i; l.el.style.setProperty('--r', i); }
    }
  }

  _clearEvents() {
    for (const l of this.lines) this._retire(l);
  }

  // A new streak began while the payoff was up: let it finish counting, then go.
  _cutOver(now) {
    const o = this.over;
    const left = Math.max(0, OVER_MIN - (now - o.at));
    clearTimeout(o.timer);
    o.timer = setTimeout(() => this._hideOver(false), left);
  }

  _hideOver(instant) {
    const o = this.over;
    clearTimeout(o.timer);
    if (!o.on) return;
    o.on = false;
    // Money still waiting to fly out of the payoff goes now.
    const el = this.el;
    if (o.shown !== o.earned) el.overCash.textContent = '$' + commas(o.earned);
    o.shown = o.earned;
    if (instant || REDUCED.matches) {
      el.over.classList.remove('hs-over--on');
      this.root.classList.remove('hs-hud--over');
      return;
    }
    // The streak gets its slot back once the payoff has left it.
    o.anim = el.over.animate(A.overOut, T.overOut);
    o.anim.onfinish = () => {
      o.anim = null;
      if (o.on) return;
      el.over.classList.remove('hs-over--on');
      this.root.classList.remove('hs-hud--over');
      el.over.getAnimations().forEach((a) => a.cancel());
    };
  }

  // Money leaves `from` (an element, or null for no flight) and lands in the cash readout.
  _fly(amount, from) {
    const fly = this.flyFree.pop();
    if (!from || !fly || this.mode !== 'drive' || REDUCED.matches || this.root.classList.contains('hs-hud--none')) {
      if (fly) this.flyFree.push(fly);
      this.hold = Math.max(0, this.hold - amount);
      return;
    }
    fly.textContent = '$' + commas(amount);
    fly.classList.add('hs-fly--on');
    from.animate(A.detach, T.detach);   // the figure lets go of its money
    // Event path, not frame(): measuring here is fine.
    const a = from.getBoundingClientRect();
    const b = this.el.cash.getBoundingClientRect();
    const w = fly.offsetWidth;
    const h = fly.offsetHeight;
    const x0 = a.left + a.width / 2 - w / 2;
    const y0 = a.top + a.height / 2 - h / 2;
    const x1 = b.left + b.width / 2 - w / 2;
    const y1 = b.top + b.height / 2 - h / 2;
    const anim = fly.animate([
      { transform: `translate(${x0}px, ${y0}px) scale(1.25)`, opacity: 0 },
      { transform: `translate(${x0}px, ${y0 - h * 0.4}px) scale(1.3)`, opacity: 1, offset: 0.12 },
      { transform: `translate(${x1}px, ${y1}px) scale(0.55)`, opacity: 0.9 },
    ], { duration: FLY_MS, easing: 'cubic-bezier(.55,0,.75,.4)' });
    anim.onfinish = () => {
      fly.classList.remove('hs-fly--on');
      this.flyFree.push(fly);
      this.hold = Math.max(0, this.hold - amount);
    };
  }

  // The cash readout just went up.
  _land() {
    this.el.cashFlash.animate(A.fadeOut, REDUCED.matches ? T.quick : T.landFlash);
    if (!REDUCED.matches) this.el.cash.animate(A.punch, T.punch);
  }

  _note(kind, key, title, reward) {
    if (this.mode !== 'drive') return;
    const free = this.notePool.find((n) => !n.live);
    if (!free || this.noteLive.length >= 2) { this.noteQueue.push([kind, key, title, reward]); return; }
    const n = free;
    n.live = true;
    n.el.className = 'hs-ban hs-ban--' + kind;
    n.k.textContent = key;
    n.t.textContent = title;
    n.r.textContent = reward || '';
    this.noteLive.push(n);
    this._layoutNotes();
    n.el.classList.add('hs-ban--on');
    n.el.animate(REDUCED.matches ? A.fade : A.noteIn, REDUCED.matches ? T.quick : T.noteIn);
    clearTimeout(n.timer);
    n.timer = setTimeout(() => {
      const out = n.el.animate(REDUCED.matches ? A.fadeOut : A.noteOut, REDUCED.matches ? T.quickOut : T.noteOut);
      out.onfinish = () => {
        out.cancel();
        n.el.classList.remove('hs-ban--on');
        n.live = false;
        const i = this.noteLive.indexOf(n);
        if (i >= 0) this.noteLive.splice(i, 1);
        this._layoutNotes();
        const q = this.noteQueue.shift();
        if (q) this._note(q[0], q[1], q[2], q[3]);
      };
    }, NOTE_LIFE);
  }

  _layoutNotes() {
    for (let i = 0; i < this.noteLive.length; i++) {
      const n = this.noteLive[i];
      if (n.row !== i) { n.row = i; n.el.style.setProperty('--r', i); }
    }
  }

  _clearNotes() {
    this.noteQueue.length = 0;
    for (const n of this.notePool) {
      clearTimeout(n.timer);
      n.el.getAnimations().forEach((a) => a.cancel());
      n.el.classList.remove('hs-ban--on');
      n.live = false;
      n.row = -1;
    }
    this.noteLive.length = 0;
  }

  _heli(h) {
    const L = this.last;
    const H = this.heliEl;
    if (h.clock !== L.hClock) { L.hClock = h.clock; H.clock.textContent = h.clock; }
    const alt = Math.round(h.alt);
    if (alt !== L.hAlt) { L.hAlt = alt; H.alt.textContent = commas(alt); }
    const hdg = ((Math.round(h.hdg * 2) / 2) % 360 + 360) % 360;
    if (hdg !== L.hHdg) {
      L.hHdg = hdg;
      this.el.strip.style.transform = TAPE[Math.round(hdg * 2) % 720];
      const whole = Math.round(hdg) % 360;
      if (whole !== L.hHdgI) { L.hHdgI = whole; H.hdg.textContent = String(whole).padStart(3, '0') + '°'; }
    }
    const zoom = Math.round(h.zoom * 10);
    if (zoom !== L.hZoom) { L.hZoom = zoom; H.zoom.textContent = (zoom / 10).toFixed(1) + 'x'; }
    const tgt = Math.round(h.tgtSpeed);
    if (tgt !== L.hTgt) { L.hTgt = tgt; H.tgt.textContent = tgt + (this.units === 'kmh' ? ' KM/H' : ' MPH'); }
    // Compare at the displayed precision (a thousandth of a minute) so a moving car does not rewrite every frame.
    const lat = typeof h.lat === 'number' ? Math.round(h.lat * 60000) : h.lat;
    if (lat !== L.hLat) { L.hLat = lat; H.lat.textContent = dms(h.lat, 'N', 'S'); }
    const lon = typeof h.lon === 'number' ? Math.round(h.lon * 60000) : h.lon;
    if (lon !== L.hLon) { L.hLon = lon; H.lon.textContent = dms(h.lon, 'E', 'W'); }
  }
}
