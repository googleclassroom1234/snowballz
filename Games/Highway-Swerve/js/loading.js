// The loading screen (after the Roblox version's Loading.client.luau, 2026-12-11), in two parts. First
// the game's sign on black over a thin bar, as before. Then, once its pictures are in, the car's
// instrument cluster at night: the backlight comes on, the needles sweep, and the rev needle follows
// the loading. When the game is ready the engine starts: the needle drops, cranks and catches, the
// warning lamps go out and the gear goes from P to D; then it fades into the garage. A glass card
// names the car being started, what is loading and how far it has got.
//
// Everything that moves is a transform or an opacity run by the compositor (CSS transitions and the
// Web Animations API), so it keeps moving while the main thread is held building the road's shaders;
// the script only starts each part. The pictures (assets/ui/loading, made by tools/loading) are about
// 180 KB and are asked for first (index.html preloads them).
//
// It never holds the game back for long. It ends on the sign if the game is ready before the cluster's
// pictures are; the engine start adds 1.5 s, and any key, click or tap cuts it short. SKIP appears
// after 12 s once the road is built (skippable()), and from then on the screen goes by itself 40 s
// after it opened: main.js then stops warming the road (cut). The engine start's sound plays only once
// the browser lets the page play sound (after a key or click); without it the screen looks the same.
// With prefers-reduced-motion nothing sweeps, flickers or cranks: the cluster lights, the rev needle
// stands at the loading, and at the end the lamps go out and it fades.

const ART = new URL('../assets/ui/loading/', import.meta.url).href;
// assets/ui/loading/layout.json, in the 1920 x 1080 frame the cluster is drawn in
const FW = 1920, FH = 1080, R = 288, CROP = 702, HUB = 64;
const TACH = { cx: 615, cy: 500, max: 8 }, SPEED = { cx: 1305, cy: 500, max: 240 };
const LCD = { cx: 1305, cy: 615.2, w: 126.72, h: 46.08 };
const FROM = -125, SWEEP = 250;     // degrees from straight up, clockwise: a dial's nought, and its top
const IDLE = 0.85;                  // thousand revs
const SIGN_FOR = 700, SWEEP_FOR = 1100, START_FOR = 1500, SKIP_AT = 12000, LAST = 40000, LIGHT_AT = 450;
// lamps.webp has six cells: battery, oil, engine, ABS, traction, a police beacon. Where across its
// dial (of the radius) each sits, its colour, and when it goes out: as the key turns to start, or
// once the engine has caught.
const LAMPS = [
  { dial: TACH, x: -0.3, color: '#ff3b3b', out: 'caught' },
  { dial: TACH, x: 0, color: '#ff3b3b', out: 'caught' },
  { dial: TACH, x: 0.3, color: '#ffb21f', out: 'start' },
  { dial: SPEED, x: -0.3, color: '#ffb21f', out: 'start' },
  { dial: SPEED, x: 0, color: '#ffb21f', out: 'start' },
  { dial: SPEED, x: 0.3, color: '#3fa9ff', out: 'start' },
];
const LAMP_Y = 0.62, LAMP_SIZE = 0.2;   // below a dial's middle, and across, of its radius
export const LOADING_ART = ['bg.webp', 'tach_off.webp', 'tach_lit.webp', 'speed_off.webp', 'speed_lit.webp', 'needle.webp', 'hub.webp', 'lamps.webp'];

const ease = (t) => { t = Math.min(1, Math.max(0, t)); return t * t * (3 - 2 * t); };
const pc = (v, of) => `${+(v / of * 100).toFixed(4)}%`;
export const needleAngle = (v, max) => FROM + SWEEP * Math.min(1.02, Math.max(-0.02, v / max));
// The rev needle while loading: from 600 revs to 6,200 as the bar fills.
export const loadRevs = (f) => 0.6 + 5.6 * Math.min(1, Math.max(0, +f || 0));
// Both needles as the key turns: up to the top and back, over the sweep.
export function sweepUp(u) { return u < 0.5 ? ease(u * 2) : 1 - ease((u - 0.5) * 2); }
// The rev needle as the engine starts, t s in (Loading.client.luau's): it drops from where the loading
// left it, the starter turns it over, it catches, flares and settles at idle.
export function startRevs(t, from) {
  if (t < 0.3) return from + (0.3 - from) * ease(t / 0.3);
  if (t < 0.6) return 0.3 + 0.12 * Math.abs(Math.sin(t * 40));
  if (t < 0.78) return 0.35 + 2.6 * ease((t - 0.6) / 0.18);
  const u = t - 0.78;
  return IDLE + (2.95 - IDLE) * Math.exp(-u * 5) * Math.cos(u * 7);
}
// When the lamp at index i goes out, in s after the engine start begins.
export const lampOut = (i) => (LAMPS[i].out === 'start' ? 0.1 + (i + 1) * 0.06 : 0.72);

const TIPS = `<div class="hs-load__tips" aria-hidden="true">
  <kbd class="hs-key">W</kbd><span>Throttle</span><kbd class="hs-key">A</kbd><kbd class="hs-key">D</kbd><span>Steer</span>
  <kbd class="hs-key">S</kbd><span>Brake</span><kbd class="hs-key">Space</kbd><span>Handbrake</span><kbd class="hs-key">Shift</kbd><span>Nitrous</span><kbd class="hs-key">C</kbd><span>Camera</span>
</div>`;

// root: where it goes; brandHtml: the game's sign (menu.js BRAND_HTML).
// onEngine(delay, crank): the engine start's sound (audio.js startUp); onGesture(): a key or click it
// took for itself, which would otherwise have unlocked the game's sound. calm: reduced motion, else
// from prefers-reduced-motion. now: a clock in ms, for the tests.
export function makeLoading(root, brandHtml, { onEngine = null, onGesture = null, calm = null, now = () => performance.now() } = {}) {
  if (calm == null) calm = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const img = (name, cls, style = '') => `<img class="${cls}" src="${ART}${name}" alt="" draggable="false" decoding="async"${style ? ` style="${style}"` : ''}>`;
  const dial = (name, d) => `<div class="hsld-dial" style="left:${pc(d.cx - CROP / 2, FW)};top:${pc(d.cy - CROP / 2, FH)};width:${pc(CROP, FW)}">
      ${img(`${name}_off.webp`, 'hsld-off')}${img(`${name}_lit.webp`, 'hsld-lit')}
      <div class="hsld-needle hsld-needle--${name}">${img('needle.webp', 'hsld-blade')}</div>
      ${img('hub.webp', 'hsld-hub', `width:${pc(HUB, CROP)}`)}
    </div>`;
  const lamps = LAMPS.map((l, i) => {
    const s = LAMP_SIZE * R;
    return `<i class="hsld-lamp" style="left:${pc(l.dial.cx + l.x * R - s / 2, FW)};top:${pc(l.dial.cy + LAMP_Y * R - s / 2, FH)};width:${pc(s, FW)};--c:${l.color};--cell:${i}"></i>`;
  }).join('');

  const el = document.createElement('div');
  el.className = 'hs-layer hs-loading hsld' + (calm ? ' hsld--calm' : '');
  el.setAttribute('role', 'progressbar');
  el.setAttribute('aria-label', 'Loading Highway Swerve');
  el.setAttribute('aria-valuemin', '0');
  el.setAttribute('aria-valuemax', '100');
  el.innerHTML = `
    <div class="hsld-dash" aria-hidden="true"><div class="hsld-art" style="--lamps:url('${ART}lamps.webp')">
      ${img('bg.webp', 'hsld-bg')}${dial('tach', TACH)}${dial('speed', SPEED)}${lamps}
      <span class="hsld-lcd" style="left:${pc(LCD.cx - LCD.w / 2, FW)};top:${pc(LCD.cy - LCD.h / 2, FH)};width:${pc(LCD.w, FW)};height:${pc(LCD.h, FH)}">P</span>
    </div></div>
    <div class="hsld-sign">${brandHtml}
      <div class="hs-load">
        <div class="hs-load__track"><div class="hs-load__fill"></div><div class="hs-load__dash"></div></div>
        <div class="hs-load__row"><span class="hs-load__label">Loading</span><span class="hs-load__pct">0%</span></div>
      </div>
    </div>
    <div class="hsld-over">
      <div class="hsld-corner">${brandHtml}</div>
      <div class="hsld-card">
        <div class="hs-load__track hsld-line"><div class="hs-load__fill"></div><div class="hs-load__dash"></div></div>
        <div class="hsld-words"><span class="hsld-car"></span><b class="hsld-what">Loading</b></div>
        <span class="hsld-pct">0%</span>
      </div>
    </div>
    ${TIPS}
    <button type="button" class="hsld-skip" hidden>Skip</button>`;
  root.appendChild(el);

  const q = (s) => el.querySelector(s), qa = (s) => [...el.querySelectorAll(s)];
  const fills = qa('.hs-load__fill'), labels = [q('.hs-load__label'), q('.hsld-what')], pcts = [q('.hs-load__pct'), q('.hsld-pct')];
  const tach = q('.hsld-needle--tach'), speed = q('.hsld-needle--speed'), lit = qa('.hsld-lit'), lampEls = qa('.hsld-lamp'), lcd = q('.hsld-lcd');
  const skipBtn = q('.hsld-skip'), carEl = q('.hsld-car');
  for (const n of [tach, speed]) n.style.transform = `rotate(${FROM}deg)`;

  const t0 = now();
  let stage = 'sign', artIn = false, ready = false, ended = false, canSkip = false, cut = false;
  let sweeping = false, following = false, f = 0, last = -1;
  let cutNow; const whenCut = new Promise((r) => { cutNow = r; });
  const timers = [];
  const later = (ms, fn) => { const id = setTimeout(fn, ms); timers.push(id); return id; };
  const animate = (node, frames, opts) => (node && node.animate ? node.animate(frames, opts) : null);

  // Where the bar is drawn now: during a glide the compositor moves it, so read it back.
  const shown = () => { const m = /matrix\(([-\d.e]+)/.exec(getComputedStyle(fills[0]).transform); return m ? +m[1] : 0; };
  const setNeedle = (revs, ms) => {
    tach.style.transition = ms > 0 && !calm ? `transform ${Math.round(ms)}ms cubic-bezier(0.25, 0.6, 0.35, 1)` : 'none';
    tach.style.transform = `rotate(${needleAngle(revs, TACH.max).toFixed(2)}deg)`;
  };
  const say = (p) => {
    for (const n of pcts) n.textContent = p + '%';
    el.setAttribute('aria-valuenow', String(p));
  };

  // The cluster's pictures, all decoded, before it is shown.
  // (the lamps are a CSS mask, fetched with CORS: this picture asks the same way, as the preload does)
  const lampPic = new Image(); lampPic.crossOrigin = 'anonymous'; lampPic.src = ART + 'lamps.webp';
  Promise.all([...qa('.hsld-dash img'), lampPic].map((i) => (i.decode ? i.decode() : Promise.resolve()))).then(() => { artIn = true; toDash(); }, () => { /* a picture failed: it stays on the sign */ });
  later(SIGN_FOR, toDash);

  function toDash() {
    if (stage !== 'sign' || !artIn || ready || ended || now() - t0 < SIGN_FOR - 20) return;
    stage = 'dash';
    el.classList.add('hsld--dash');           // the sign fades, the card comes in (css/loading.css)
    if (calm) {
      el.classList.add('hsld--lit');
      following = true; setNeedle(loadRevs(f), 0);
      return;
    }
    // the key turns: the backlight comes on with a flicker, the lamps light, the needles sweep
    const flicker = [{ opacity: 0, offset: 0 }, { opacity: 0.233, offset: 0.233 }, { opacity: 0.45, offset: 0.234 }, { opacity: 0.45, offset: 0.4 }, { opacity: 0.4, offset: 0.401 }, { opacity: 1, offset: 1 }];
    for (const n of lit) animate(n, flicker, { duration: 300, delay: LIGHT_AT, fill: 'forwards' });
    for (const n of lampEls) animate(n, [{ opacity: 0 }, { opacity: 1 }], { duration: 1, delay: LIGHT_AT + 50, fill: 'forwards' });
    animate(lcd, [{ opacity: 0 }, { opacity: 0.9 }], { duration: 1, delay: LIGHT_AT + 150, fill: 'forwards' });
    const frames = [];
    for (let i = 0; i <= 24; i++) frames.push({ transform: `rotate(${(FROM + SWEEP * sweepUp(i / 24)).toFixed(2)}deg)` });
    const sweep = [tach, speed].map((n) => animate(n, frames, { duration: SWEEP_FOR, delay: LIGHT_AT, easing: 'linear' }));
    sweeping = true;
    const afterSweep = () => {
      sweeping = false;
      if (ended) return;
      following = true;
      el.classList.add('hsld--follow');        // (the rev needle's flicker)
      setNeedle(loadRevs(f), 450);
      if (ready) startEngine();
    };
    if (sweep[0] && sweep[0].finished) sweep[0].finished.then(afterSweep, () => {});
    else later(LIGHT_AT + SWEEP_FOR, afterSweep);
  }

  // The game is ready: the key goes to start.
  function startEngine() {
    if (ended || stage === 'start') return;
    stage = 'start';
    el.classList.add('hsld--start'); el.classList.remove('hsld--follow');
    labels[1].textContent = 'Engine start';
    const from = loadRevs(Math.max(f, shown())), frames = [];
    for (let i = 0; i <= 60; i++) frames.push({ transform: `rotate(${needleAngle(startRevs(i / 60 * START_FOR / 1000, from), TACH.max).toFixed(2)}deg)` });
    animate(tach, frames, { duration: START_FOR, easing: 'linear', fill: 'forwards' });
    lampEls.forEach((n, i) => animate(n, [{ opacity: 1 }, { opacity: 0 }], { duration: 1, delay: lampOut(i) * 1000, fill: 'forwards' }));
    later(720, () => { lcd.textContent = 'D'; });
    if (onEngine) { try { onEngine(0.3, 0.3); } catch (e) { /* no sound */ } }
    later(START_FOR, finish);
  }

  function finish() {
    if (ended) return;
    ended = true;
    for (const id of timers) clearTimeout(id);
    clearInterval(clock);
    removeEventListener('keydown', onKey, true);
    if (calm) el.classList.add('hsld--off');   // (the lamps out, no crank)
    el.classList.add('hs-loading--out');
    setTimeout(() => el.remove(), 450);
  }

  function skip() {
    cut = true; cutNow();
    if (ready) finish();
    else labels[1].textContent = 'Nearly there';
  }

  // SKIP after 12 s once there is a game to go to; by itself at 40 s.
  const clock = setInterval(() => {
    if (ended) return;
    const t = now() - t0, go = canSkip || ready;
    skipBtn.hidden = !(go && t > SKIP_AT);
    if (go && t > LAST && !cut) skip();
  }, 250);
  skipBtn.addEventListener('click', (e) => { e.stopPropagation(); skip(); });
  // Once the game is ready, any key or click ends the engine start; SKIP's keys while it shows. The
  // key is taken, so that the garage under it does not act on it too.
  function onKey(e) {
    if (ended || e.metaKey || e.ctrlKey || e.altKey) return;
    if (!(stage === 'start' || (!skipBtn.hidden && (e.key === 'Enter' || e.key === 'Escape' || e.key === ' ')))) return;
    e.preventDefault(); e.stopImmediatePropagation();
    if (onGesture) onGesture();
    skip();
  }
  addEventListener('keydown', onKey, true);
  el.addEventListener('pointerdown', () => { if (stage === 'start' && !ended) { if (onGesture) onGesture(); skip(); } });

  return {
    progress(fraction, label) {
      // never backwards: a glide may have carried the fill past the next real step
      const glide = !!fills[0].style.transition;
      const v = Math.max(0, Math.min(1, +fraction || 0), glide ? shown() : 0);
      f = v;
      const p = Math.round(v * 100);
      for (const n of fills) { n.style.transition = ''; if (p !== last) n.style.transform = `scaleX(${v})`; }
      if (p !== last) { last = p; say(p); }
      if (label != null && stage !== 'start') for (const n of labels) if (n.textContent !== label) n.textContent = label;
      if (following && stage === 'dash') setNeedle(loadRevs(v), 450);
    },
    // Slide the fill toward `fraction` over `ms` on the compositor, so it keeps moving while the main
    // thread is held (the shader build), and the rev needle with it; the next progress() takes over
    // from where it got to. The figure shows where the glide is headed.
    glide(fraction, ms) {
      const v = Math.max(0, Math.min(1, +fraction || 0));
      for (const n of fills) { n.style.transition = `transform ${Math.round(ms)}ms cubic-bezier(0.25, 0.6, 0.35, 1)`; n.style.transform = `scaleX(${v})`; }
      f = v; last = Math.round(v * 100); say(last);
      if (following && stage === 'dash') setNeedle(loadRevs(v), ms);
    },
    // The car being started, for the card.
    car(name) { carEl.textContent = name ? String(name) : ''; },
    // The road is built: from here the game can go to the garage, so SKIP may show.
    skippable() { canSkip = true; },
    // SKIP was pressed, or 40 s went by: stop warming the road and go.
    get cut() { return cut; },
    whenCut,
    get stage() { return stage; },
    done() {
      if (ready) return;
      ready = true;
      if (ended) return;
      if (cut || calm || stage === 'sign' || now() - t0 > LAST) return finish();
      if (!sweeping) startEngine();          // (else the sweep's end starts it)
    },
    get element() { return el; },
  };
}
