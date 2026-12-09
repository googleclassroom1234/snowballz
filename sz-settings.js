/* =========================================================
   sz-theme.js  |  Snowballz settings engine
   Put <script src="sz-theme.js"></script> in the <head> of EVERY page.
   It reads the saved settings (this device first, then your Supabase account),
   applies themes, fonts, layout, particles, tab cloak and the panic key,
   and exposes window.szSettings for settings.html.
   ========================================================= */
(function () {
  'use strict';
  if (window.szSettings) return;

  var KEY = 'sz.settings';
  var SUPA_URL = 'https://halogmdtgbepodjnsncr.supabase.co';
  var SUPA_KEY = 'sb_publishable_KvMukwUQ9yXm423hBnPP2A_W3ILJ8aG';
  var D = document, root = D.documentElement;

  /* =====================================================
     DEFAULTS
     ===================================================== */
  var DEFAULTS = {
    _t: 0,
    theme:  { preset: 'midnight', accent: '', bg: '', surface: '', text: '' },
    bgfx:   { style: 'glow', image: '', dim: 55, blur: 0 },
    font:   { family: 'archivo', scale: 100 },
    ui: {
      radius: 'soft', density: 'normal', cols: 0, sidebar: 'full', width: 'full',
      names: true, live: true, colorThumbs: false, hover: true,
      stage: true, newRow: true, starredRow: true, popularRow: true, stats: true,
      scrollbar: 'normal', highContrast: false, reduceMotion: false
    },
    fx:     { on: true, type: 'snow', count: 100, speed: 100, size: 100, opacity: 100, wind: 0, color: '' },
    cloak:  { tab: false, preset: '', title: '', icon: '', onlyBlur: false, autoBlank: false, leave: 'https://www.wikipedia.org', confirmLeave: false },
    panic:  { on: false, key: '`', ctrl: false, alt: false, shift: false, url: 'https://www.wikipedia.org' }
  };

  /* =====================================================
     HELPERS
     ===================================================== */
  function isObj(x) { return x && typeof x === 'object' && !Array.isArray(x); }
  function clone(x) { return JSON.parse(JSON.stringify(x)); }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }

  // Merge saved data onto the defaults. Unknown keys are dropped.
  function merge(base, over) {
    var out = clone(base);
    (function walk(a, b) {
      for (var k in b) {
        if (!Object.prototype.hasOwnProperty.call(b, k)) continue;
        if (k === '_t') { a._t = Number(b._t) || 0; continue; }
        if (!(k in a)) continue;
        if (isObj(a[k]) && isObj(b[k])) walk(a[k], b[k]);
        else if (typeof a[k] === typeof b[k]) a[k] = b[k];
      }
    })(out, over || {});
    return out;
  }

  function hex2rgb(h) {
    h = String(h || '').replace('#', '');
    if (h.length === 3) h = h.replace(/./g, '$&$&');
    var n = parseInt(h, 16);
    if (h.length !== 6 || isNaN(n)) return [0, 0, 0];
    return [n >> 16 & 255, n >> 8 & 255, n & 255];
  }
  function rgb2hex(r) {
    return '#' + r.map(function (v) {
      v = clamp(Math.round(v), 0, 255);
      return (v < 16 ? '0' : '') + v.toString(16);
    }).join('');
  }
  function mix(a, b, t) {
    var x = hex2rgb(a), y = hex2rgb(b);
    return rgb2hex([0, 1, 2].map(function (i) { return x[i] + (y[i] - x[i]) * t; }));
  }
  function lum(h) {
    var c = hex2rgb(h).map(function (v) { v /= 255; return v <= .03928 ? v / 12.92 : Math.pow((v + .055) / 1.055, 2.4); });
    return .2126 * c[0] + .7152 * c[1] + .0722 * c[2];
  }
  function rgbOf(h) { return hex2rgb(h).join(','); }
  function fillFrom(accent) {            // darken until white text is readable
    var f = accent, i = 0;
    while (lum(f) > .2 && i++ < 16) f = mix(f, '#000000', .12);
    return f;
  }

  /* =====================================================
     THEME PRESETS
     ===================================================== */
  var PRESETS = {
    midnight: { name: 'Midnight',  bg: '#0a0b0d', surface: '#14161a', raise: '#1f2227', ink: '#f7f9fb', muted: '#bcc4cd', accent: '#ff4a5c', fill: '#c4122f', hover: '#d81d3b' },
    snow:     { name: 'Snow',      bg: '#eceff3', surface: '#ffffff', raise: '#dfe4ea', ink: '#101317', muted: '#4b535d', accent: '#b3122a', fill: '#b3122a', hover: '#c41a34', snow: '120,134,150' },
    ocean:    { name: 'Ocean',     bg: '#06121c', surface: '#0b1c2b', raise: '#12293d', ink: '#e8f4ff', muted: '#9fb8cc', accent: '#3fb6ff' },
    forest:   { name: 'Forest',    bg: '#0a120d', surface: '#101c14', raise: '#18281d', ink: '#e9f6ec', muted: '#a3bfa9', accent: '#4ade80' },
    sunset:   { name: 'Sunset',    bg: '#140a0f', surface: '#1f1016', raise: '#2c1820', ink: '#fff1ea', muted: '#d4aeb0', accent: '#ff7a45' },
    grape:    { name: 'Grape',     bg: '#0e0a18', surface: '#171027', raise: '#221838', ink: '#f3eeff', muted: '#b7a9d6', accent: '#a46bff' },
    rose:     { name: 'Rose',      bg: '#16090d', surface: '#220e15', raise: '#30151f', ink: '#fff0f4', muted: '#d7aab6', accent: '#ff4d88' },
    cyber:    { name: 'Cyber',     bg: '#05060a', surface: '#0a0d16', raise: '#101626', ink: '#e6fbff', muted: '#8ec9d6', accent: '#00e5ff' },
    nord:     { name: 'Nord',      bg: '#2e3440', surface: '#3b4252', raise: '#434c5e', ink: '#eceff4', muted: '#aeb9cc', accent: '#88c0d0' },
    dracula:  { name: 'Dracula',   bg: '#1e1f29', surface: '#282a36', raise: '#343746', ink: '#f8f8f2', muted: '#b0b4c8', accent: '#bd93f9' },
    mocha:    { name: 'Mocha',     bg: '#14100d', surface: '#1e1814', raise: '#2b231d', ink: '#f5ebe0', muted: '#c4b3a2', accent: '#d9a066' },
    mono:     { name: 'Mono',      bg: '#0b0b0b', surface: '#151515', raise: '#222222', ink: '#f2f2f2', muted: '#a8a8a8', accent: '#cfcfcf' },
    mint:     { name: 'Mint',      bg: '#eaf6f0', surface: '#ffffff', raise: '#d6ebe2', ink: '#10231b', muted: '#486356', accent: '#0f9d6b' },
    sky:      { name: 'Sky',       bg: '#e8f1fb', surface: '#ffffff', raise: '#d5e4f5', ink: '#0f1c2e', muted: '#4a5f7a', accent: '#1d6fe0' },
    blush:    { name: 'Blush',     bg: '#fbeef2', surface: '#ffffff', raise: '#f3d9e1', ink: '#2a1219', muted: '#7a4a58', accent: '#d6336c' }
  };

  var FONTS = {
    archivo:  { name: 'Archivo (default)',      stack: "Archivo,system-ui,sans-serif",            google: 'Archivo:wdth,wght@62..125,100..900' },
    inter:    { name: 'Inter',                  stack: "Inter,system-ui,sans-serif",              google: 'Inter:wght@400;600;800' },
    poppins:  { name: 'Poppins',                stack: "Poppins,system-ui,sans-serif",            google: 'Poppins:wght@400;600;800' },
    space:    { name: 'Space Grotesk',          stack: "'Space Grotesk',system-ui,sans-serif",    google: 'Space+Grotesk:wght@400;600;700' },
    nunito:   { name: 'Nunito (rounded)',       stack: "Nunito,system-ui,sans-serif",             google: 'Nunito:wght@400;600;800' },
    atkinson: { name: 'Atkinson Hyperlegible',  stack: "'Atkinson Hyperlegible',system-ui,sans-serif", google: 'Atkinson+Hyperlegible:wght@400;700' },
    lora:     { name: 'Lora (serif)',           stack: "Lora,Georgia,serif",                      google: 'Lora:wght@400;600;700' },
    jetbrains:{ name: 'JetBrains Mono',         stack: "'JetBrains Mono',ui-monospace,monospace", google: 'JetBrains+Mono:wght@400;600;800' },
    system:   { name: 'System default',         stack: "system-ui,-apple-system,'Segoe UI',Roboto,sans-serif" },
    mono:     { name: 'System monospace',       stack: "ui-monospace,SFMono-Regular,Menlo,Consolas,monospace" }
  };

  /* =====================================================
     TAB CLOAK PRESETS (generic titles and icons, no brand copies)
     ===================================================== */
  function ico(bg, inner) {
    return 'data:image/svg+xml,' + encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="' + bg + '"/>' + inner + '</svg>');
  }
  var CLOAK = {
    newtab:  { name: 'New Tab',           title: 'New Tab',           icon: ico('#5f6672', '<path d="M16 8v16M8 16h16" stroke="#fff" stroke-width="3" stroke-linecap="round"/>') },
    notes:   { name: 'Notes',             title: 'Notes',             icon: ico('#f2c94c', '<path d="M9 11h14M9 16h14M9 21h9" stroke="#5b4600" stroke-width="2.4" stroke-linecap="round"/>') },
    calc:    { name: 'Calculator',        title: 'Calculator',        icon: ico('#2b2f36', '<rect x="8" y="7" width="16" height="6" rx="1.5" fill="#9ad7a8"/><g fill="#e8eaee"><circle cx="11" cy="19" r="1.8"/><circle cx="16" cy="19" r="1.8"/><circle cx="21" cy="19" r="1.8"/><circle cx="11" cy="24" r="1.8"/><circle cx="16" cy="24" r="1.8"/><circle cx="21" cy="24" r="1.8"/></g>') },
    doc:     { name: 'Untitled document', title: 'Untitled document', icon: ico('#e9edf2', '<path d="M10 9h12M10 14h12M10 19h12M10 24h7" stroke="#6b7482" stroke-width="2.2" stroke-linecap="round"/>') },
    weather: { name: 'Weather',           title: 'Weather',           icon: ico('#4aa3e8', '<circle cx="16" cy="16" r="6" fill="#ffd54a"/><path d="M16 5v3M16 24v3M5 16h3M24 16h3" stroke="#ffd54a" stroke-width="2.4" stroke-linecap="round"/>') },
    library: { name: 'Library catalog',   title: 'Library catalog',   icon: ico('#7b4b2a', '<path d="M8 8h6v16H8zM17 8h7v16h-7z" fill="#f5e6cf"/>') }
  };

  /* =====================================================
     STATE
     ===================================================== */
  var cur = load();
  var listeners = [];

  function load() {
    try { return merge(DEFAULTS, JSON.parse(localStorage.getItem(KEY) || '{}')); }
    catch (e) { return clone(DEFAULTS); }
  }
  function persist() {
    try {
      localStorage.setItem(KEY, JSON.stringify(cur));
      localStorage.setItem('sz.motion', cur.fx.on ? 'on' : 'off');
    } catch (e) {}
  }
  function emit(why) {
    listeners.forEach(function (cb) { try { cb(cur, why); } catch (e) {} });
  }

  /* =====================================================
     PALETTE
     ===================================================== */
  function palette(s) {
    var t = s.theme, base = PRESETS[t.preset] || PRESETS.midnight, c = {}, k;
    for (k in base) c[k] = base[k];
    if (t.bg) c.bg = t.bg;
    if (t.surface) { c.surface = t.surface; c.raise = null; }
    if (t.text) { c.ink = t.text; c.muted = null; }
    if (t.accent) { c.accent = t.accent; c.fill = null; c.hover = null; }

    var mode = lum(c.bg) > .4 ? 'light' : 'dark';
    if (!c.raise) c.raise = mix(c.surface, mode === 'light' ? '#000000' : '#ffffff', .07);
    if (!c.muted) c.muted = mix(c.ink, c.bg, .28);

    var hc = s.ui.highContrast;
    if (hc) { c.ink = mode === 'light' ? '#000000' : '#ffffff'; c.muted = mix(c.ink, c.bg, .12); }

    var ink2 = mix(c.ink, c.muted, .4);
    var fill = c.fill || fillFrom(c.accent);
    var hover = c.hover || mix(fill, '#ffffff', .1);
    var wash = rgbOf(c.ink), shade = rgbOf(c.bg);
    var la = hc ? .4 : .09, lb = hc ? .7 : .18;
    var snow = s.fx.color ? rgbOf(s.fx.color) : (c.snow || (mode === 'light' ? '120,134,150' : '247,249,251'));

    var vars = {
      '--bg': c.bg, '--surface': c.surface, '--raise': c.raise,
      '--ink': c.ink, '--ink2': ink2, '--ink-2': ink2, '--muted': c.muted,
      '--red': c.accent, '--red-fill': fill, '--red-hover': hover,
      '--accent': c.accent, '--accent-ink': lum(c.accent) > .4 ? '#0b1020' : '#ffffff',
      '--wash': wash, '--shade': shade, '--snow': snow,
      '--line': 'rgba(' + wash + ',' + la + ')', '--line2': 'rgba(' + wash + ',' + lb + ')', '--line-strong': 'rgba(' + wash + ',' + lb + ')',
      '--pill': mode === 'light' ? 'rgba(' + rgbOf(c.surface) + ',.72)' : 'rgba(' + shade + ',.55)',
      '--pod':  mode === 'light' ? 'rgba(' + rgbOf(c.surface) + ',.7)'  : 'rgba(' + wash + ',.035)',
      '--panel': c.surface, '--panel2': c.raise, '--text': c.ink,
      '--mine': 'rgba(' + rgbOf(c.accent) + ',.14)',
      '--sz-side': mix(c.surface, c.bg, .55)
    };
    return { mode: mode, c: c, vars: vars, snow: snow };
  }

  /* =====================================================
     CSS BUILDER
     ===================================================== */
  function safeUrl(u) { return String(u || '').replace(/["\\\n\r]/g, '').trim(); }

  function buildCss(s, pal) {
    var u = s.ui, css = [], v = [], k;
    for (k in pal.vars) v.push(k + ':' + pal.vars[k]);
    css.push(':root:root:root{' + v.join(';') + '}');

    /* background */
    var b = s.bgfx, accRgb = rgbOf(pal.c.accent);
    css.push('body{background:transparent!important}');
    if (b.style === 'glow') {
      css.push('html{background:radial-gradient(110% 55% at 50% -12%,rgba(var(--wash),.08),transparent 62%) fixed,var(--bg)!important}');
    } else {
      css.push('html{background:var(--bg)!important}');
    }
    var pseudo = 'html::before{content:"";position:fixed;inset:0;z-index:-1;pointer-events:none;';
    if (b.style === 'aurora') {
      css.push(pseudo + 'inset:-20%;background:radial-gradient(40% 40% at 20% 30%,rgba(' + accRgb + ',.35),transparent 70%),radial-gradient(35% 35% at 80% 20%,rgba(' + rgbOf(mix(pal.c.accent, '#4da3ff', .6)) + ',.28),transparent 70%),radial-gradient(45% 45% at 60% 85%,rgba(' + rgbOf(mix(pal.c.accent, '#c77dff', .6)) + ',.25),transparent 70%);filter:blur(30px);animation:sz-aur 22s ease-in-out infinite alternate}');
      css.push('@keyframes sz-aur{to{transform:translate3d(4%,3%,0) rotate(8deg) scale(1.08)}}');
    } else if (b.style === 'grid') {
      css.push(pseudo + 'background-image:linear-gradient(rgba(var(--wash),.06) 1px,transparent 1px),linear-gradient(90deg,rgba(var(--wash),.06) 1px,transparent 1px);background-size:44px 44px;-webkit-mask-image:radial-gradient(80% 70% at 50% 30%,#000,transparent);mask-image:radial-gradient(80% 70% at 50% 30%,#000,transparent)}');
    } else if (b.style === 'dots') {
      css.push(pseudo + 'background-image:radial-gradient(rgba(var(--wash),.16) 1.2px,transparent 1.5px);background-size:26px 26px}');
    } else if (b.style === 'image' && b.image) {
      var d = clamp(b.dim, 0, 95) / 100, bl = clamp(b.blur, 0, 30);
      css.push(pseudo + 'inset:' + (bl ? -bl * 2 : 0) + 'px;background:linear-gradient(rgba(' + rgbOf(pal.c.bg) + ',' + d + '),rgba(' + rgbOf(pal.c.bg) + ',' + d + ')),url("' + safeUrl(b.image) + '") center/cover no-repeat;filter:blur(' + bl + 'px)}');
    }
    css.push('#snow{display:none!important}');   // the old built-in snow canvas; the engine draws particles now

    /* font */
    var f = FONTS[s.font.family] || FONTS.archivo;
    css.push('body,button,input,textarea,select{font-family:' + f.stack + '!important}');
    var sc = clamp(s.font.scale, 80, 130) / 100;
    if (sc !== 1) css.push('body{zoom:' + sc + ';min-height:calc(100vh / ' + sc + ')}');

    /* corners */
    var R = { sharp: [3, 6, 4], square: [8, 12, 8], round: [24, 32, 999] }[u.radius];
    if (R) {
      css.push('.art,.lift,.tile,.feature,.lb-thumb,.pick .art{border-radius:' + R[0] + 'px!important}');
      css.push('.pod,.panel,.modal-box,.pick,.gv-chat,.gv-chat-input-wrap{border-radius:' + R[1] + 'px!important}');
      css.push('.btn,.pill,.chip,.search,.sort,.sort button,.lb-tab,.gv-chat-pill,.gv-chat-send,.field,.gv-chat-search{border-radius:' + R[2] + 'px!important}');
    }

    /* density, columns, sidebar, width */
    if (u.density === 'compact') css.push(':root:root:root{--gap:16px}.section{margin-top:36px}#home{margin-top:32px}');
    if (u.density === 'roomy')   css.push(':root:root:root{--gap:36px}.section{margin-top:76px}#home{margin-top:64px}');
    if (u.cols > 0) css.push('@media(min-width:901px){:root:root:root{--cols:' + clamp(u.cols, 2, 12) + '}}');
    if (u.sidebar === 'icons') {
      css.push('@media(min-width:901px){.side{width:84px!important;padding-right:0!important}.main{margin-left:84px!important}.nav a span,.me>span:last-child{display:none!important}.brand{font-size:0!important;justify-content:center}.nav a{justify-content:center;padding:0!important}.me{padding:6px!important;justify-content:center}}');
    } else if (u.sidebar === 'hidden') {
      css.push('.side{display:none!important}.main{margin-left:0!important}');
    }
    if (u.width === 'boxed') css.push('.top,.stage,.content,.foot-in{max-width:1300px}');

    /* show / hide */
    if (!u.names)      css.push('.cell .name{display:none!important}');
    if (!u.live)       css.push('.live{display:none!important}');
    if (u.colorThumbs) css.push('.art img,.feature-art{filter:none!important}');
    if (!u.hover)      css.push('.tile:hover .lift,.feature:hover{transform:none!important}');
    if (!u.stage)      css.push('.stage,.stage-art{display:none!important}#home{margin-top:24px}');
    if (!u.newRow)     css.push('#new-sec{display:none!important}');
    if (!u.starredRow) css.push('#starred-sec{display:none!important}');
    if (!u.popularRow) css.push('#popular-sec{display:none!important}');
    if (!u.stats)      css.push('.stats{display:none!important}');

    /* scrollbars */
    if (u.scrollbar === 'thin')   css.push('*{scrollbar-width:thin}');
    if (u.scrollbar === 'hidden') css.push('html,*{scrollbar-width:none}::-webkit-scrollbar{display:none}');

    /* accessibility */
    if (u.highContrast) css.push(':focus-visible{outline:3px solid var(--red)!important;outline-offset:3px}');
    if (u.reduceMotion) css.push('*,*::before,*::after{animation-duration:.001ms!important;animation-iteration-count:1!important;transition-duration:.001ms!important;scroll-behavior:auto!important}');

    return css.join('\n');
  }

  var styleEl = D.createElement('style');
  styleEl.id = 'sz-theme-css';
  (D.head || root).appendChild(styleEl);

  var fontLinks = {};
  function loadFont(id) {
    var f = FONTS[id];
    if (!f || !f.google || fontLinks[id]) return;
    var l = D.createElement('link');
    l.rel = 'stylesheet';
    l.href = 'https://fonts.googleapis.com/css2?family=' + f.google + '&display=swap';
    (D.head || root).appendChild(l);
    fontLinks[id] = 1;
  }

  /* =====================================================
     PARTICLES
     ===================================================== */
  var FX = { c: null, x: null, p: [], raf: 0, W: 0, H: 0, dpr: 1, key: '', col: '247,249,251' };
  var MULT = { snow: 1, flakes: .25, stars: .5, rain: .9, bubbles: .2, fireflies: .12, embers: .35, confetti: .3, hearts: .15 };

  function fxWanted() {
    return cur.fx.on && cur.fx.type !== 'none' && !cur.ui.reduceMotion &&
      !(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  function fxMake(type, hx, init) {
    var R = Math.random, sz = cur.fx.size / 100;
    var p = { hx: hx, x: hx, y: init ? R() * FX.H : -20, s: R() * 6.28, d: .3 + R() * .7, amp: 14 + R() * 34, a: R(), rot: R() * 6.28, vr: (R() - .5) * .1 };
    var rises = type === 'bubbles' || type === 'embers' || type === 'hearts';
    if (!init && rises) p.y = FX.H + 20;
    switch (type) {
      case 'rain':      p.r = .6 + R() * .8; p.v = 9 + R() * 8; p.len = 10 + R() * 16; break;
      case 'stars':     p.r = (.6 + R() * 1.6) * sz; p.v = 0; p.y = R() * FX.H; p.tw = .01 + R() * .03; break;
      case 'bubbles':   p.r = (3 + R() * 10) * sz; p.v = .3 + R() * .8; break;
      case 'fireflies': p.r = (1.4 + R() * 2.2) * sz; p.v = 0; p.x = R() * FX.W; p.y = R() * FX.H; p.vx = (R() - .5) * .6; p.vy = (R() - .5) * .6; break;
      case 'embers':    p.r = (.8 + R() * 2) * sz; p.v = .5 + R() * 1.2; break;
      case 'confetti':  p.r = (3 + R() * 4) * sz; p.v = .8 + R() * 1.4; p.hue = Math.floor(R() * 360); break;
      case 'hearts':    p.r = (7 + R() * 10) * sz; p.v = .4 + R() * .9; break;
      case 'flakes':    p.r = (6 + R() * 10) * sz; p.v = .35 + R() * .7; break;
      default:          p.r = (.7 + Math.pow(R(), 2) * 2.6) * sz; p.v = .3 + (p.r / sz) * .3;
    }
    return p;
  }

  function fxBuild() {
    var f = cur.fx, n = Math.round(clamp(FX.W * FX.H / 5200, 120, 420) * (MULT[f.type] || 1) * f.count / 100);
    n = clamp(n, 6, 1000);
    var lanes = [], i, j, t;
    for (i = 0; i < n; i++) lanes.push(i);
    for (i = n - 1; i > 0; i--) { j = Math.floor(Math.random() * (i + 1)); t = lanes[i]; lanes[i] = lanes[j]; lanes[j] = t; }
    FX.p = lanes.map(function (l) { return fxMake(f.type, (l + Math.random()) / n * FX.W, true); });
  }

  function fxResize() {
    if (!FX.c) return;
    FX.dpr = Math.min(window.devicePixelRatio || 1, 2);
    FX.W = innerWidth; FX.H = innerHeight;
    FX.c.width = FX.W * FX.dpr; FX.c.height = FX.H * FX.dpr;
    FX.x.setTransform(FX.dpr, 0, 0, FX.dpr, 0, 0);
    fxBuild();
  }

  function fxFrame() {
    var f = cur.fx, x = FX.x, sp = f.speed / 100, w = f.wind / 100, op = f.opacity / 100, col = FX.col, W = FX.W, H = FX.H;
    x.clearRect(0, 0, W, H);
    for (var i = 0; i < FX.p.length; i++) {
      var p = FX.p[i], a;
      switch (f.type) {
        case 'rain':
          p.y += p.v * sp; p.x += w * 6 * sp + 1.2 * sp * 0;
          if (p.y > H + 20) { p.y = -20; p.x = Math.random() * W; }
          if (p.x > W + 20) p.x = -10; if (p.x < -20) p.x = W + 10;
          x.strokeStyle = 'rgba(' + col + ',' + (.25 * op).toFixed(2) + ')'; x.lineWidth = p.r;
          x.beginPath(); x.moveTo(p.x, p.y); x.lineTo(p.x - w * 6, p.y - p.len); x.stroke();
          continue;
        case 'stars':
          p.s += p.tw * sp; a = (.35 + .65 * Math.abs(Math.sin(p.s))) * op;
          x.fillStyle = 'rgba(' + col + ',' + a.toFixed(2) + ')';
          x.beginPath(); x.arc(p.hx, p.y, p.r, 0, 6.283); x.fill();
          continue;
        case 'fireflies':
          p.s += .03 * sp; p.x += (p.vx + Math.sin(p.s) * .4) * sp; p.y += (p.vy + Math.cos(p.s * .8) * .4) * sp;
          if (p.x < -10) p.x = W + 10; if (p.x > W + 10) p.x = -10; if (p.y < -10) p.y = H + 10; if (p.y > H + 10) p.y = -10;
          a = (.25 + .75 * Math.abs(Math.sin(p.s * .7))) * op;
          var g = x.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.r * 6);
          g.addColorStop(0, 'rgba(' + col + ',' + a.toFixed(2) + ')'); g.addColorStop(1, 'rgba(' + col + ',0)');
          x.fillStyle = g; x.beginPath(); x.arc(p.x, p.y, p.r * 6, 0, 6.283); x.fill();
          continue;
      }

      // drifting sideways keeps the particles evenly spread across the whole width
      p.hx += w * (.8 + p.d) * sp; if (p.hx > W + 30) p.hx -= W + 60; if (p.hx < -30) p.hx += W + 60;
      p.s += .012 * p.d * sp;
      p.x = p.hx + Math.sin(p.s) * p.amp;

      var rises = f.type === 'bubbles' || f.type === 'embers' || f.type === 'hearts';
      p.y += (rises ? -p.v : p.v) * sp;
      if (!rises && p.y > H + 20) { p.y = -20; p.s = Math.random() * 6.28; }
      if (rises && p.y < -30) { p.y = H + 20; p.s = Math.random() * 6.28; }

      a = (.4 + p.r / 3.3 * .5) * op; if (a > 1) a = 1;
      if (f.type === 'snow') {
        x.fillStyle = 'rgba(' + col + ',' + a.toFixed(2) + ')'; x.beginPath(); x.arc(p.x, p.y, p.r, 0, 6.283); x.fill();
      } else if (f.type === 'bubbles') {
        x.strokeStyle = 'rgba(' + col + ',' + (.5 * op).toFixed(2) + ')'; x.lineWidth = 1.2;
        x.beginPath(); x.arc(p.x, p.y, p.r, 0, 6.283); x.stroke();
      } else if (f.type === 'embers') {
        x.fillStyle = 'rgba(255,' + (140 + Math.floor(p.a * 80)) + ',60,' + (.75 * op).toFixed(2) + ')';
        x.beginPath(); x.arc(p.x, p.y, p.r, 0, 6.283); x.fill();
      } else if (f.type === 'confetti') {
        p.rot += p.vr * sp; x.save(); x.translate(p.x, p.y); x.rotate(p.rot);
        x.fillStyle = 'hsla(' + p.hue + ',85%,62%,' + (.85 * op).toFixed(2) + ')'; x.fillRect(-p.r, -p.r / 2, p.r * 2, p.r); x.restore();
      } else {                                           // flakes + hearts (text glyphs)
        p.rot += p.vr * .3 * sp; x.save(); x.translate(p.x, p.y); x.rotate(p.rot);
        x.fillStyle = f.type === 'hearts' ? 'rgba(255,90,140,' + (.8 * op).toFixed(2) + ')' : 'rgba(' + col + ',' + a.toFixed(2) + ')';
        x.font = Math.round(p.r * 1.6) + 'px sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle';
        x.fillText(f.type === 'hearts' ? '\u2665' : '\u2744', 0, 0); x.restore();
      }
    }
    FX.raf = requestAnimationFrame(fxFrame);
  }

  function fxStop() { cancelAnimationFrame(FX.raf); FX.raf = 0; }

  function fxApply(pal) {
    if (!D.body) return;
    if (!fxWanted()) {
      fxStop();
      if (FX.c) { FX.x.clearRect(0, 0, FX.W, FX.H); FX.c.style.display = 'none'; }
      return;
    }
    if (!FX.c) {
      FX.c = D.createElement('canvas');
      FX.c.id = 'sz-fx';
      FX.c.setAttribute('aria-hidden', 'true');
      FX.c.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;z-index:-1;pointer-events:none';
      root.appendChild(FX.c);
      FX.x = FX.c.getContext('2d');
      addEventListener('resize', fxResize);
      D.addEventListener('visibilitychange', function () { if (D.hidden) fxStop(); else if (fxWanted() && !FX.raf) FX.raf = requestAnimationFrame(fxFrame); });
      FX.key = '';
    }
    FX.c.style.display = '';
    FX.col = pal.snow;
    var key = [cur.fx.type, cur.fx.count, cur.fx.size].join('|');
    if (key !== FX.key) { FX.key = key; fxResize(); }
    if (!FX.raf && !D.hidden) FX.raf = requestAnimationFrame(fxFrame);
  }

  /* =====================================================
     TAB CLOAK
     ===================================================== */
  var orig = { title: null, icon: null, iconEl: null };

  function cloakData() {
    var c = cur.cloak, p = CLOAK[c.preset];
    return { title: c.title || (p && p.title) || '', icon: c.icon || (p && p.icon) || '' };
  }
  function iconEl() {
    if (orig.iconEl) return orig.iconEl;
    var el = D.querySelector('link[rel~="icon"]');
    if (!el) { el = D.createElement('link'); el.rel = 'icon'; (D.head || root).appendChild(el); }
    orig.iconEl = el; orig.icon = el.getAttribute('href');
    return el;
  }
  function applyCloak() {
    if (orig.title === null) orig.title = D.title;
    var c = cur.cloak, d = cloakData();
    var active = c.tab && (d.title || d.icon) && (!c.onlyBlur || D.hidden || !D.hasFocus());
    var el = iconEl();
    if (active) {
      if (d.title) D.title = d.title;
      if (d.icon) el.setAttribute('href', d.icon);
    } else {
      D.title = orig.title;
      if (orig.icon !== null) el.setAttribute('href', orig.icon); else el.removeAttribute('href');
    }
  }
  D.addEventListener('visibilitychange', applyCloak);
  addEventListener('blur', applyCloak);
  addEventListener('focus', applyCloak);

  /* leave-page prompt */
  addEventListener('beforeunload', function (e) {
    if (cur.cloak.confirmLeave) { e.preventDefault(); e.returnValue = ''; return ''; }
  });

  /* about:blank launcher */
  function launchBlank(target) {
    var w = window.open('about:blank', '_blank');
    if (!w) return false;
    try {
      var d = cloakData(), doc = w.document;
      doc.title = (cur.cloak.tab && d.title) ? d.title : (D.title || 'Snowballz');
      var href = (cur.cloak.tab && d.icon) ? d.icon : (iconEl().getAttribute('href') || '');
      if (href) { var l = doc.createElement('link'); l.rel = 'icon'; l.href = href; doc.head.appendChild(l); }
      doc.body.style.cssText = 'margin:0;background:#000';
      var f = doc.createElement('iframe');
      f.src = new URL(target || 'index.html', location.href).href;
      f.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;border:0';
      f.setAttribute('allow', 'autoplay; fullscreen; gamepad');
      doc.body.appendChild(f);
    } catch (e) { return false; }
    return true;
  }
  function launchAndLeave(target) {
    var ok = launchBlank(target);
    if (ok && cur.cloak.leave) { try { location.replace(cur.cloak.leave); } catch (e) {} }
    return ok;
  }

  function setupAutoBlank() {
    if (root.hasAttribute('data-sz-no-auto')) return;
    if (!cur.cloak.autoBlank || window.top !== window) return;
    try { if (sessionStorage.getItem('sz.blanked') === '1') return; } catch (e) {}
    function go() {
      removeEventListener('pointerdown', go, true); removeEventListener('keydown', go, true);
      try { sessionStorage.setItem('sz.blanked', '1'); } catch (e) {}
      launchAndLeave(location.href);
    }
    addEventListener('pointerdown', go, true);
    addEventListener('keydown', go, true);
  }

  /* panic key */
  addEventListener('keydown', function (e) {
    var p = cur.panic;
    if (!p.on || !p.key) return;
    var k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (k !== (p.key.length === 1 ? p.key.toLowerCase() : p.key)) return;
    if (e.ctrlKey !== p.ctrl || e.altKey !== p.alt || e.shiftKey !== p.shift) return;
    var t = e.target, typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
    if (typing && !(p.ctrl || p.alt)) return;
    e.preventDefault();
    panicGo();
  }, true);
  function panicGo() {
    var url = cur.panic.url || 'about:blank';
    try { window.top.location.href = url; } catch (e) { location.href = url; }
  }

  /* =====================================================
     APPLY
     ===================================================== */
  function applyAll() {
    var pal = palette(cur);
    styleEl.textContent = buildCss(cur, pal);
    root.dataset.theme = pal.mode;
    try { localStorage.setItem('sz.theme', pal.mode); } catch (e) {}
    loadFont(cur.font.family);
    applyCloak();
    fxApply(pal);
    return pal;
  }
  applyAll();   // runs in <head>, so there is no flash of the wrong theme

  /* =====================================================
     SUPABASE SYNC
     ===================================================== */
  var cloud = { client: null, promise: null, timer: 0, cbs: [], status: { state: 'local', msg: 'Saved on this device.' } };
  function setStatus(state, msg) {
    cloud.status = { state: state, msg: msg };
    cloud.cbs.forEach(function (cb) { try { cb(cloud.status); } catch (e) {} });
  }
  function hasToken() {
    try {
      for (var i = 0; i < localStorage.length; i++) if (/^sb-.*-auth-token$/.test(localStorage.key(i))) return true;
    } catch (e) {}
    return false;
  }
  function loadLib() {
    if (window.supabase && window.supabase.createClient) return Promise.resolve();
    return new Promise(function (res, rej) {
      var s = D.createElement('script');
      s.src = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2';
      s.onload = res; s.onerror = rej;
      (D.head || root).appendChild(s);
    });
  }
  function client() {
    if (cloud.client) return Promise.resolve(cloud.client);
    var ex = window.snowballzSupabase || window.spatiumSupabase;
    if (ex) { cloud.client = ex; return Promise.resolve(ex); }
    if (!cloud.promise) cloud.promise = loadLib().then(function () {
      cloud.client = window.snowballzSupabase || window.supabase.createClient(SUPA_URL, SUPA_KEY);
      window.snowballzSupabase = window.snowballzSupabase || cloud.client;
      return cloud.client;
    });
    return cloud.promise;
  }
  var LOCAL_MSG = 'Saved on this device. Sign in to sync it to your account.';

  function doPush() {
    return client().then(function (c) {
      return c.auth.getSession().then(function (r) {
        if (!(r.data && r.data.session)) { setStatus('local', LOCAL_MSG); return; }
        setStatus('saving', 'Saving to your account…');
        return c.rpc('sz_settings_save', { p_data: cur }).then(function (res) {
          if (res.error) throw res.error;
          setStatus('saved', 'Saved to your account.');
        });
      });
    }).catch(function (e) { console.error('[Snowballz Settings]', e); setStatus('error', 'Could not save to your account: ' + (e.message || e)); });
  }
  function schedulePush() {
    clearTimeout(cloud.timer);
    if (!hasToken()) { setStatus('local', LOCAL_MSG); return; }
    setStatus('saving', 'Saving…');
    cloud.timer = setTimeout(doPush, 900);
  }
  function pull() {
    if (!hasToken()) { setStatus('local', LOCAL_MSG); return Promise.resolve(); }
    return client().then(function (c) {
      return c.auth.getSession().then(function (r) {
        if (!(r.data && r.data.session)) { setStatus('local', LOCAL_MSG); return; }
        return c.rpc('sz_settings_get').then(function (res) {
          if (res.error) throw res.error;
          var remote = res.data && res.data.data;
          if (remote && (remote._t || 0) > (cur._t || 0)) {
            cur = merge(DEFAULTS, remote); persist(); applyAll(); emit('remote');
            setStatus('saved', 'Loaded your saved settings.');
          } else if ((cur._t || 0) > ((remote && remote._t) || 0)) {
            return doPush();
          } else {
            setStatus('saved', 'Saved to your account.');
          }
        });
      });
    }).catch(function (e) { console.error('[Snowballz Settings]', e); setStatus('error', 'Could not sync: ' + (e.message || e)); });
  }

  /* =====================================================
     PUBLIC API
     ===================================================== */
  function getPath(path) {
    return path.split('.').reduce(function (o, k) { return o == null ? o : o[k]; }, cur);
  }
  function change(fn) {
    fn(); cur._t = Date.now(); persist(); applyAll(); emit('local'); schedulePush();
  }
  function setPath(path, val) {
    change(function () {
      var keys = path.split('.'), o = cur;
      for (var i = 0; i < keys.length - 1; i++) o = o[keys[i]];
      o[keys[keys.length - 1]] = val;
    });
  }

  window.szSettings = {
    get: getPath,
    all: function () { return clone(cur); },
    set: setPath,
    setMany: function (obj) { change(function () { for (var k in obj) { var keys = k.split('.'), o = cur; for (var i = 0; i < keys.length - 1; i++) o = o[keys[i]]; o[keys[keys.length - 1]] = obj[k]; } }); },
    reset: function () { change(function () { var t = cur._t; cur = clone(DEFAULTS); cur._t = t; }); },
    toggleMode: function () {
      var dark = palette(cur).mode === 'dark';
      this.setMany({ 'theme.preset': dark ? 'snow' : 'midnight', 'theme.accent': '', 'theme.bg': '', 'theme.surface': '', 'theme.text': '' });
    },
    effective: function () { var p = palette(cur); var o = {}; for (var k in p.c) o[k] = p.c[k]; o.mode = p.mode; return o; },
    presets: PRESETS, fonts: FONTS, cloakPresets: CLOAK, defaults: DEFAULTS,
    onChange: function (cb) { listeners.push(cb); },
    onStatus: function (cb) { cloud.cbs.push(cb); cb(cloud.status); },
    status: function () { return cloud.status; },
    sync: pull,
    user: function () {
      if (!hasToken()) return Promise.resolve(null);
      return client().then(function (c) { return c.auth.getSession(); }).then(function (r) {
        var s = r.data && r.data.session;
        return s ? ((s.user.user_metadata && s.user.user_metadata.username) || (s.user.email || '').split('@')[0]) : null;
      }).catch(function () { return null; });
    },
    watchAuth: function () {
      client().then(function (c) { c.auth.onAuthStateChange(function () { setTimeout(pull, 0); }); }).catch(function () {});
    },
    exportJson: function () { return JSON.stringify(cur, null, 2); },
    importJson: function (text) {
      var obj = JSON.parse(text);
      if (!isObj(obj)) throw new Error('That file is not a settings export.');
      change(function () { cur = merge(DEFAULTS, obj); });
    },
    launchBlank: function (target) { return launchAndLeave(target || 'index.html'); },
    panicTest: panicGo,
    apply: applyAll
  };

  window.szFx = {
    setOn: function (on) { if (cur.fx.on !== on) setPath('fx.on', !!on); }
  };

  /* =====================================================
     START (once the page body exists)
     ===================================================== */
  function start() {
    applyAll();
    setupAutoBlank();
    pull();
  }
  if (D.readyState === 'loading') D.addEventListener('DOMContentLoaded', start, { once: true });
  else start();

})();
