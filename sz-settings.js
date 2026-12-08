/* =========================================================
   SNOWBALLZ SETTINGS RUNTIME
   Include this in the <head> of every page:
     <script src="sz-settings.js"></script>
   It applies the saved theme, UI tweaks, effects and cloak to the page,
   keeps every open page in sync, and saves to Supabase (table: user_settings).
   ========================================================= */
(function () {
  'use strict';
  if (window.szSettings) return;

  var KEY = 'sz.settings';
  var SUPA_URL = 'https://halogmdtgbepodjnsncr.supabase.co';
  var SUPA_KEY = 'sb_publishable_KvMukwUQ9yXm423hBnPP2A_W3ILJ8aG';
  var CDN = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2';

  var REDUCED = false;
  try { REDUCED = matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) {}

  /* ---------------------------------------------------------
     DATA
     --------------------------------------------------------- */
  var THEMES = {
    dark:     { name: 'Snowballz Dark',  mode: 'dark',  bg: '#0a0b0d', surface: '#14161a', raise: '#1f2227', ink: '#f7f9fb', ink2: '#dde3ea', muted: '#bcc4cd', accent: '#ff4a5c', fill: '#c4122f' },
    light:    { name: 'Snowballz Light', mode: 'light', bg: '#eceff3', surface: '#ffffff', raise: '#dfe4ea', ink: '#101317', ink2: '#262b32', muted: '#4b535d', accent: '#b3122a', fill: '#b3122a' },
    midnight: { name: 'Midnight',        mode: 'dark',  bg: '#05060f', surface: '#0d1024', raise: '#181c3a', ink: '#eef0ff', ink2: '#cfd3f5', muted: '#a3a9d6', accent: '#7c8cff' },
    ocean:    { name: 'Ocean',           mode: 'dark',  bg: '#04141c', surface: '#082633', raise: '#0e3a4d', ink: '#e6f6fb', ink2: '#c4e4ee', muted: '#8fbccb', accent: '#2ec4f1' },
    forest:   { name: 'Forest',          mode: 'dark',  bg: '#07110b', surface: '#0f1e15', raise: '#18301f', ink: '#e8f5ea', ink2: '#c9e3cd', muted: '#92b79a', accent: '#4ade80' },
    sunset:   { name: 'Sunset',          mode: 'dark',  bg: '#140a0c', surface: '#241216', raise: '#3a1c20', ink: '#fff1e8', ink2: '#f1d3c2', muted: '#c9a08c', accent: '#ff8a3d' },
    rose:     { name: 'Rose',            mode: 'dark',  bg: '#150a10', surface: '#25121c', raise: '#3b1c2c', ink: '#ffeef6', ink2: '#f2cfe0', muted: '#c995b1', accent: '#ff5fa2' },
    grape:    { name: 'Grape',           mode: 'dark',  bg: '#0e0715', surface: '#1a0f2a', raise: '#2b1946', ink: '#f3eaff', ink2: '#dccaf5', muted: '#b19ad3', accent: '#b36bff' },
    cyber:    { name: 'Cyber',           mode: 'dark',  bg: '#0a0014', surface: '#16002a', raise: '#280047', ink: '#f5e9ff', ink2: '#e2c8ff', muted: '#b88fe0', accent: '#ff2bd6' },
    nord:     { name: 'Nord',            mode: 'dark',  bg: '#2e3440', surface: '#3b4252', raise: '#434c5e', ink: '#eceff4', ink2: '#d8dee9', muted: '#aab3c5', accent: '#88c0d0' },
    dracula:  { name: 'Dracula',         mode: 'dark',  bg: '#282a36', surface: '#343746', raise: '#44475a', ink: '#f8f8f2', ink2: '#e0e0da', muted: '#b4b7c9', accent: '#ff79c6' },
    hacker:   { name: 'Terminal',        mode: 'dark',  bg: '#000000', surface: '#04110a', raise: '#082015', ink: '#c8ffd9', ink2: '#a5f0bd', muted: '#6fbf8b', accent: '#00ff6a' },
    mono:     { name: 'Monochrome',      mode: 'dark',  bg: '#000000', surface: '#0c0c0c', raise: '#1a1a1a', ink: '#ffffff', ink2: '#dddddd', muted: '#aaaaaa', accent: '#ffffff' },
    arctic:   { name: 'Arctic',          mode: 'light', bg: '#e8f1f8', surface: '#ffffff', raise: '#d6e6f2', ink: '#0d2233', ink2: '#1f3a4f', muted: '#4a6578', accent: '#1f7acb' },
    paper:    { name: 'Paper',           mode: 'light', bg: '#f4ecd8', surface: '#fbf6e9', raise: '#ece1c6', ink: '#3b2f1e', ink2: '#54442c', muted: '#7a6746', accent: '#b5651d' },
    mint:     { name: 'Mint',            mode: 'light', bg: '#e9f6ef', surface: '#ffffff', raise: '#d4ecde', ink: '#0f2a1c', ink2: '#1f4630', muted: '#4a6b58', accent: '#12a150' }
  };

  var GRADIENTS = {
    aurora:  ['Aurora',  'linear-gradient(135deg,#0f2027,#203a43,#2c5364)'],
    sunset:  ['Sunset',  'linear-gradient(135deg,#2b1055,#7597de 120%)'],
    ember:   ['Ember',   'linear-gradient(135deg,#200122,#6f0000)'],
    mintsea: ['Sea',     'linear-gradient(135deg,#03363d,#0b7a75 90%,#17b890)'],
    candy:   ['Candy',   'linear-gradient(135deg,#3a1c71,#d76d77 60%,#ffaf7b)'],
    noir:    ['Noir',    'linear-gradient(160deg,#000,#1c1c24 70%,#2a2a35)'],
    frost:   ['Frost',   'radial-gradient(120% 80% at 50% -10%,#3a4c6b,#0a0b0d 70%)'],
    dawn:    ['Dawn',    'linear-gradient(180deg,#355c7d,#6c5b7b 55%,#c06c84)']
  };

  var FONTS = {
    'default':  { name: 'Archivo (site default)', css: 'Archivo,ui-sans-serif,system-ui,sans-serif' },
    system:     { name: 'System UI',              css: 'system-ui,-apple-system,"Segoe UI",Roboto,sans-serif' },
    inter:      { name: 'Inter',                  css: 'Inter,system-ui,sans-serif', g: 'Inter:wght@400;600;800' },
    poppins:    { name: 'Poppins',                css: 'Poppins,system-ui,sans-serif', g: 'Poppins:wght@400;600;800' },
    nunito:     { name: 'Nunito (rounded)',       css: 'Nunito,system-ui,sans-serif', g: 'Nunito:wght@400;700;900' },
    space:      { name: 'Space Grotesk',          css: '"Space Grotesk",system-ui,sans-serif', g: 'Space+Grotesk:wght@400;600;700' },
    mono:       { name: 'JetBrains Mono',         css: '"JetBrains Mono",ui-monospace,monospace', g: 'JetBrains+Mono:wght@400;700' },
    serif:      { name: 'Playfair Display',       css: '"Playfair Display",Georgia,serif', g: 'Playfair+Display:wght@400;700' },
    atkinson:   { name: 'Atkinson Hyperlegible',  css: '"Atkinson Hyperlegible",system-ui,sans-serif', g: 'Atkinson+Hyperlegible:wght@400;700' },
    comic:      { name: 'Comic Neue',             css: '"Comic Neue","Comic Sans MS",cursive', g: 'Comic+Neue:wght@400;700' }
  };

  var CLOAKS = {
    classroom: { name: 'Google Classroom', title: 'Classes',                  icon: 'https://ssl.gstatic.com/classroom/favicon.png' },
    docs:      { name: 'Google Docs',      title: 'Untitled document - Google Docs', icon: 'https://ssl.gstatic.com/docs/documents/images/kix-favicon7.ico' },
    slides:    { name: 'Google Slides',    title: 'Untitled presentation - Google Slides', icon: 'https://ssl.gstatic.com/docs/presentations/images/favicon5.ico' },
    drive:     { name: 'Google Drive',     title: 'My Drive - Google Drive',  icon: 'https://ssl.gstatic.com/images/branding/product/1x/drive_2020q4_32dp.png' },
    gmail:     { name: 'Gmail',            title: 'Inbox - Gmail',            icon: 'https://ssl.gstatic.com/ui/v1/icons/mail/rfr/gmail.ico' },
    khan:      { name: 'Khan Academy',     title: 'Khan Academy',             icon: 'https://cdn.kastatic.org/images/favicon.ico' },
    desmos:    { name: 'Desmos',           title: 'Desmos | Graphing Calculator', icon: 'https://www.desmos.com/favicon.ico' },
    wiki:      { name: 'Wikipedia',        title: 'Wikipedia',                icon: 'https://en.wikipedia.org/static/favicon/wikipedia.ico' },
    clever:    { name: 'Clever',           title: 'Clever | Portal',          icon: 'https://clever.com/favicon.ico' },
    custom:    { name: 'Custom',           title: '',                         icon: '' }
  };

  var CURSORS = { 'default': '', crosshair: 'crosshair', snow: '\u2744', target: '\uD83C\uDFAF', bolt: '\u26A1', fire: '\uD83D\uDD25', star: '\u2B50' };
  var RADII = { sharp: 0, soft: 10, round: 18, extra: 28, pill: 999 };

  var DEFAULTS = {
    /* look */
    theme: 'dark', accent: '', cMode: 'dark', cBg: '#0a0b0d', cSurface: '#14161a', cInk: '#f7f9fb',
    bgType: 'theme', bgColor: '#0a0b0d', bgGradient: 'aurora', bgImage: '', bgBlur: 0, bgDim: 35,
    panelOpacity: 100, glassBlur: 14,
    font: 'default', uiScale: 100, radius: 'default',
    /* effects */
    fxOn: true, fx: 'snow', fxDensity: 1, fxSpeed: 1, fxSize: 1, fxColor: '',
    cursor: 'default', cursorGlow: false, glowSize: 280, scrollbars: false,
    /* interface */
    compactSidebar: false, noLift: false,
    cardSize: 'default', colorThumbs: false, hideNames: false, hideLive: false, hideStats: false,
    hideStage: false, hideNew: false, hidePopular: false,
    chatCompact: false, chatHideTimes: false,
    /* accessibility */
    reduceMotion: false, highContrast: false, dyslexia: false, underlineLinks: false, bigFocus: false,
    /* cloak */
    cloakOn: false, cloakPreset: 'classroom', cloakTitle: '', cloakIcon: '', cloakMode: 'always',
    blankAuto: false, blankRedirect: 'https://classroom.google.com',
    panicKey: '', panicUrl: 'https://classroom.google.com', antiClose: false,
    _t: 0
  };

  /* ---------------------------------------------------------
     COLOUR HELPERS
     --------------------------------------------------------- */
  function h2r(h) {
    h = String(h || '').replace('#', '');
    if (h.length === 3) h = h.replace(/(.)/g, '$1$1');
    var n = parseInt(h, 16);
    if (h.length !== 6 || isNaN(n)) return [0, 0, 0];
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  function r2h(a) {
    return '#' + a.map(function (x) { return ('0' + Math.max(0, Math.min(255, Math.round(x))).toString(16)).slice(-2); }).join('');
  }
  function rgba(h, a) { var c = h2r(h); return 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',' + a + ')'; }
  function rgbStr(h) { return h2r(h).join(','); }
  function mix(a, b, t) {
    var x = h2r(a), y = h2r(b);
    return r2h([x[0] + (y[0] - x[0]) * t, x[1] + (y[1] - x[1]) * t, x[2] + (y[2] - x[2]) * t]);
  }
  function lum(h) {
    var c = h2r(h).map(function (v) { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  }

  /* ---------------------------------------------------------
     STATE
     --------------------------------------------------------- */
  var S = load();
  var listeners = [];
  var statusListeners = [];
  var status = { state: 'local', msg: '', user: '' };
  var pal = null;

  function load() {
    var raw = null;
    try { raw = JSON.parse(localStorage.getItem(KEY)); } catch (e) {}
    var o = Object.assign({}, DEFAULTS, raw && typeof raw === 'object' ? raw : {});
    if (!raw && REDUCED) o.fxOn = false;
    return o;
  }
  function save() { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) {} }

  function get(k) { return S[k]; }
  function all() { return Object.assign({}, S); }

  function setMany(obj, quiet) {
    var changed = false;
    Object.keys(obj).forEach(function (k) {
      if (k in DEFAULTS && k !== '_t' && S[k] !== obj[k]) { S[k] = obj[k]; changed = true; }
    });
    if (!changed) return;
    S._t = Date.now();
    save();
    apply();
    if (!quiet) schedulePush();
    emit();
  }
  function set(k, v) { var o = {}; o[k] = v; setMany(o); }

  function reset() {
    S = Object.assign({}, DEFAULTS, { fxOn: !REDUCED });
    S._t = Date.now();
    save(); apply(); emit(); schedulePush();
  }

  function on(cb) { listeners.push(cb); return function () { listeners = listeners.filter(function (x) { return x !== cb; }); }; }
  function emit() { listeners.slice().forEach(function (cb) { try { cb(S); } catch (e) { console.error(e); } }); }
  function onStatus(cb) { statusListeners.push(cb); cb(status); }
  function setStatus(state, msg) {
    status = { state: state, msg: msg || '', user: status.user };
    statusListeners.slice().forEach(function (cb) { try { cb(status); } catch (e) {} });
  }

  /* ---------------------------------------------------------
     PALETTE -> CSS VARIABLES
     --------------------------------------------------------- */
  function themeObj() {
    if (S.theme === 'custom') {
      return {
        name: 'Custom', mode: S.cMode, bg: S.cBg, surface: S.cSurface,
        raise: mix(S.cSurface, S.cInk, 0.1), ink: S.cInk, ink2: mix(S.cInk, S.cBg, 0.12),
        muted: mix(S.cInk, S.cBg, 0.32), accent: '#ff4a5c', fill: '#c4122f'
      };
    }
    return THEMES[S.theme] || THEMES.dark;
  }

  function computePalette() {
    var th = themeObj(), mode = th.mode, hc = S.highContrast;
    var accent = S.accent || th.accent;
    var fill = S.accent || th.fill || th.accent;
    var ink = th.ink, ink2 = th.ink2, muted = th.muted;
    if (hc) { ink = ink2 = muted = mode === 'dark' ? '#ffffff' : '#000000'; }
    var wash = mode === 'dark' ? '235,242,250' : '20,20,40';
    var op = Math.max(0.3, Math.min(1, S.panelOpacity / 100));
    var surfaceA = op >= 1 ? th.surface : rgba(th.surface, op);
    var onAccent = lum(fill) > 0.45 ? '#0b0d10' : '#ffffff';
    var snow = mode === 'dark' ? '247,249,251' : '120,134,150';

    var v = {
      '--bg': th.bg, '--surface': surfaceA, '--raise': th.raise,
      '--ink': ink, '--ink2': ink2, '--ink-2': ink2, '--muted': muted,
      '--red': accent, '--red-fill': fill,
      '--red-hover': mix(fill, mode === 'dark' ? '#ffffff' : '#000000', 0.12),
      '--wash': wash, '--shade': rgbStr(th.bg),
      '--line': 'rgba(' + wash + ',' + (hc ? 0.35 : 0.09) + ')',
      '--line2': 'rgba(' + wash + ',' + (hc ? 0.6 : 0.18) + ')',
      '--line-strong': 'rgba(' + wash + ',' + (hc ? 0.6 : 0.18) + ')',
      '--pill': rgba(th.surface, 0.6),
      '--pod': mode === 'dark' ? 'rgba(255,255,255,.035)' : 'rgba(255,255,255,.7)',
      '--snow': snow,
      /* leaderboard page names */
      '--panel': surfaceA, '--panel2': th.raise, '--text': ink,
      '--accent': accent, '--accent-ink': onAccent, '--mine': rgba(fill, 0.16),
      '--sz-on-accent': onAccent, '--sz-accent': accent
    };
    pal = { vars: v, mode: mode, th: th, accent: accent, fill: fill, onAccent: onAccent, snow: snow };
    return pal;
  }

  /* ---------------------------------------------------------
     INJECTED CSS
     --------------------------------------------------------- */
  var styleEl = null;
  function ensureStyle() {
    if (styleEl && styleEl.isConnected) return styleEl;
    styleEl = document.createElement('style');
    styleEl.id = 'sz-css';
    (document.head || document.documentElement).appendChild(styleEl);
    return styleEl;
  }

  function cursorCss() {
    var c = CURSORS[S.cursor];
    if (!c) return '';
    if (c === 'crosshair') return '*{cursor:crosshair!important}';
    var svg = "<svg xmlns='http://www.w3.org/2000/svg' width='32' height='32'><text x='2' y='24' font-size='22'>" + c + '</text></svg>';
    return '*{cursor:url("data:image/svg+xml;utf8,' + encodeURIComponent(svg) + '") 4 4,auto!important}';
  }

  function buildCss() {
    var p = pal, css = '';
    var r = RADII[S.radius];

    css += '::selection{background:' + p.fill + ';color:' + p.onAccent + '}';
    css += '.btn-red,.gv-chat-send,.gv-chat-pill.primary,.feature-tag,.gv-unread{color:' + p.onAccent + '!important}';
    css += '.gv-chat-side{background:' + p.th.bg + '!important}';
    css += '#snow{display:none!important}';

    var f = FONTS[S.font] || FONTS['default'];
    if (S.dyslexia) f = FONTS.atkinson;
    if (S.font !== 'default' || S.dyslexia) {
      css += 'body,button,input,textarea,select{font-family:' + f.css + '!important}';
    }
    if (S.dyslexia) css += 'body{letter-spacing:.025em!important;word-spacing:.08em!important}.gv-msg-body{line-height:1.8!important}';
    if (S.uiScale !== 100) css += 'html{zoom:' + (S.uiScale / 100) + '}';

    if (r !== undefined) {
      css += '.art,.feature,.tile,.lift,.pick,.modal-box,.pod,.panel,.gv-chat,.gv-chat-row,.gv-chat-input-wrap,.lb-thumb,.field,.stage-art,.game-wrap,.lb-me,.sz-card{border-radius:' + (r === 999 ? 20 : r) + 'px!important}';
      css += '.btn,.pill,.chip,.search,.sort,.sort button,.lb-tab,.gv-chat-pill,.gv-chat-send,.gv-chat-search,.arrow,.star,.icon-btn,.me,.live,.feature-tag,.gv-unread{border-radius:' + (r === 999 ? 999 : Math.round(r * 0.6)) + 'px!important}';
    }

    if (S.panelOpacity < 100 && S.glassBlur > 0) {
      css += '.panel,.gv-chat,.modal-box,.pod,.pick,.lb-me,.sz-card{-webkit-backdrop-filter:blur(' + S.glassBlur + 'px);backdrop-filter:blur(' + S.glassBlur + 'px)}';
    }

    if (S.scrollbars) css += '*{scrollbar-width:thin;scrollbar-color:' + p.accent + ' transparent}';
    css += cursorCss();

    if (S.compactSidebar) {
      css += '.side .brand{font-size:0;justify-content:center;padding:0}.side .nav a{justify-content:center;padding:0}';
      css += '.side .nav a span,.side .me span:last-child{display:none}.side .me{padding:6px;justify-content:center}';
    }
    if (S.noLift) css += '.tile:hover .lift,.feature:hover{transform:none!important}';
    if (S.colorThumbs) css += '.art img,.feature-art,.feature-bg{filter:none!important}';
    if (S.hideNames) css += '.cell .name{display:none!important}';
    if (S.hideLive) css += '.live{display:none!important}';
    if (S.hideStats) css += '.stats{display:none!important}';
    if (S.hideStage) css += '.stage,.stage-art{display:none!important}';
    if (S.hideNew) css += '#new-sec{display:none!important}';
    if (S.hidePopular) css += '#popular-sec{display:none!important}';

    if (S.cardSize === 'large') {
      css += ':root{--cols:6!important}@media(max-width:1280px){:root{--cols:5!important}}@media(max-width:1100px){:root{--cols:4!important}}@media(max-width:760px){:root{--cols:3!important}}@media(max-width:640px){:root{--cols:2!important}}';
    } else if (S.cardSize === 'small') {
      css += ':root{--cols:11!important}@media(max-width:1600px){:root{--cols:10!important}}@media(max-width:1280px){:root{--cols:8!important}}@media(max-width:1100px){:root{--cols:7!important}}@media(max-width:760px){:root{--cols:5!important}}@media(max-width:640px){:root{--cols:4!important}}';
    }

    if (S.chatCompact) css += '.gv-chat-log{gap:10px!important;padding:14px 18px!important}.gv-msg-head{margin-bottom:0!important}.gv-msg-body{font-size:14px!important;line-height:1.45!important}';
    if (S.chatHideTimes) css += '.gv-msg-time{display:none!important}';

    if (S.reduceMotion) css += '*,*::before,*::after{animation-duration:.001ms!important;animation-iteration-count:1!important;transition-duration:.001ms!important;scroll-behavior:auto!important}';
    if (S.underlineLinks) css += 'a{text-decoration:underline!important}';
    if (S.bigFocus) css += ':focus-visible{outline:3px solid ' + p.accent + '!important;outline-offset:3px!important}';
    if (S.highContrast) css += '.art::after,.feature{box-shadow:inset 0 0 0 2px rgba(' + (p.mode === 'dark' ? '255,255,255' : '0,0,0') + ',.5)!important}';

    return css;
  }

  /* ---------------------------------------------------------
     FONT LOADING
     --------------------------------------------------------- */
  function ensureFont() {
    var key = S.dyslexia ? 'atkinson' : S.font;
    var f = FONTS[key];
    var id = 'sz-font';
    var old = document.getElementById(id);
    if (!f || !f.g) { if (old) old.remove(); return; }
    var href = 'https://fonts.googleapis.com/css2?family=' + f.g + '&display=swap';
    if (old && old.getAttribute('href') === href) return;
    if (old) old.remove();
    var l = document.createElement('link');
    l.id = id; l.rel = 'stylesheet'; l.href = href;
    document.head.appendChild(l);
  }

  /* ---------------------------------------------------------
     BACKGROUND LAYER, CURSOR GLOW
     --------------------------------------------------------- */
  var bgEl = null, bgDim = null, glowEl = null;

  function ensureDom() {
    if (!document.body) return false;
    if (!bgEl || !bgEl.isConnected) {
      bgEl = document.createElement('div');
      bgEl.id = 'sz-bg';
      bgEl.setAttribute('aria-hidden', 'true');
      bgEl.style.cssText = 'position:fixed;inset:0;z-index:-1;pointer-events:none;display:none';
      bgDim = document.createElement('div');
      bgDim.style.cssText = 'position:absolute;inset:0';
      bgEl.appendChild(bgDim);
      document.body.insertBefore(bgEl, document.body.firstChild);
    }
    if (!glowEl || !glowEl.isConnected) {
      glowEl = document.createElement('div');
      glowEl.id = 'sz-glow';
      glowEl.setAttribute('aria-hidden', 'true');
      glowEl.style.cssText = 'position:fixed;left:0;top:0;z-index:2147483000;pointer-events:none;display:none;border-radius:50%;will-change:transform';
      document.body.appendChild(glowEl);
    }
    if (!fxCv || !fxCv.isConnected) {
      fxCv = document.createElement('canvas');
      fxCv.id = 'sz-fx';
      fxCv.setAttribute('aria-hidden', 'true');
      fxCv.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;z-index:-1;pointer-events:none';
      fxCx = fxCv.getContext('2d');
      document.body.insertBefore(fxCv, bgEl.nextSibling);
    }
    return true;
  }

  function applyBg() {
    if (!ensureDom()) return;
    var t = S.bgType;
    if (t === 'theme') { bgEl.style.display = 'none'; return; }
    bgEl.style.display = 'block';
    bgEl.style.filter = '';
    bgEl.style.inset = '0';
    bgEl.style.transform = '';
    bgDim.style.background = 'transparent';
    if (t === 'color') {
      bgEl.style.background = S.bgColor;
    } else if (t === 'gradient') {
      bgEl.style.background = (GRADIENTS[S.bgGradient] || GRADIENTS.aurora)[1];
    } else if (t === 'image' && S.bgImage) {
      bgEl.style.background = 'url("' + String(S.bgImage).replace(/"/g, '%22') + '") center/cover no-repeat';
      if (S.bgBlur > 0) { bgEl.style.filter = 'blur(' + S.bgBlur + 'px)'; bgEl.style.inset = '-' + (S.bgBlur * 2) + 'px'; }
      bgDim.style.background = 'rgba(0,0,0,' + (S.bgDim / 100) + ')';
    } else {
      bgEl.style.display = 'none';
    }
  }

  var mx = -999, my = -999, glowRaf = 0, glowBound = false;
  function glowMove(e) { mx = e.clientX; my = e.clientY; if (!glowRaf) glowRaf = requestAnimationFrame(glowPaint); }
  function glowPaint() {
    glowRaf = 0;
    if (!glowEl) return;
    glowEl.style.transform = 'translate(' + (mx - S.glowSize / 2) + 'px,' + (my - S.glowSize / 2) + 'px)';
  }
  function applyGlow() {
    if (!ensureDom()) return;
    if (!S.cursorGlow) { glowEl.style.display = 'none'; return; }
    glowEl.style.display = 'block';
    glowEl.style.width = glowEl.style.height = S.glowSize + 'px';
    glowEl.style.background = 'radial-gradient(circle,' + rgba(pal.accent, 0.22) + ',transparent 65%)';
    if (!glowBound) { glowBound = true; addEventListener('mousemove', glowMove, { passive: true }); }
    glowPaint();
  }

  /* ---------------------------------------------------------
     PARTICLE EFFECTS
     --------------------------------------------------------- */
  var fxCv = null, fxCx = null, W = 0, H = 0, dpr = 1, parts = [], fxRaf = 0, fxKey = '', fxCol = '255,255,255';
  var MATRIX = '01アイウエオカキクケコサシスセソタチツテトナニヌネノ';

  var FXCOL = {
    dark:  { snow: null, rain: '174,194,224', stars: '255,255,255', fireflies: '255,226,110', bubbles: '150,210,255', petals: '255,183,197', embers: '255,140,60', matrix: '0,255,106' },
    light: { snow: null, rain: '70,100,150',   stars: '60,70,110',   fireflies: '170,130,0',   bubbles: '60,130,200',  petals: '230,110,150', embers: '220,90,20', matrix: '0,140,60' }
  };

  function fxActive() { return S.fxOn && !S.reduceMotion && S.fx !== 'none' && !document.hidden; }

  function fxCount() {
    var a = W * H, d = S.fxDensity, n = 0;
    switch (S.fx) {
      case 'snow': n = a / 5200 * d; break;
      case 'rain': n = a / 9000 * d; break;
      case 'stars': n = a / 6000 * d; break;
      case 'fireflies': n = a / 42000 * d; break;
      case 'bubbles': n = a / 26000 * d; break;
      case 'petals': n = a / 30000 * d; break;
      case 'embers': n = a / 16000 * d; break;
      case 'matrix': n = W / 16 * d * 0.6; break;
    }
    return Math.max(8, Math.min(900, Math.round(n)));
  }

  function make(i, n, init) {
    var e = S.fx, sz = S.fxSize, hx = (i + Math.random()) / n * W, r;
    switch (e) {
      case 'snow':
        r = 0.7 + Math.pow(Math.random(), 2) * 2.6;
        return { hx: hx, x: hx, y: init ? Math.random() * H : -10 - Math.random() * 40, r: r * sz, v: 0.3 + r * 0.3, s: Math.random() * 6.28, d: 0.3 + Math.random() * 0.7, amp: 14 + Math.random() * 34 };
      case 'rain':
        return { x: hx, y: init ? Math.random() * H : -30, len: (10 + Math.random() * 16) * sz, v: 11 + Math.random() * 9, a: 0.25 + Math.random() * 0.4 };
      case 'stars':
        return { x: Math.random() * W, y: Math.random() * H, r: (0.4 + Math.random() * 1.3) * sz, s: Math.random() * 6.28, d: 0.01 + Math.random() * 0.03 };
      case 'fireflies':
        return { x: Math.random() * W, y: Math.random() * H, r: (6 + Math.random() * 8) * sz, s: Math.random() * 6.28, t: Math.random() * 6.28, d: 0.2 + Math.random() * 0.6 };
      case 'bubbles':
        r = (3 + Math.random() * 12) * sz;
        return { hx: hx, x: hx, y: init ? Math.random() * H : H + r + Math.random() * 60, r: r, v: 0.3 + Math.random() * 0.8, s: Math.random() * 6.28, d: 0.4 + Math.random() * 0.6, amp: 8 + Math.random() * 22 };
      case 'petals':
        r = (3 + Math.random() * 3) * sz;
        return { hx: hx, x: hx, y: init ? Math.random() * H : -12, r: r, v: 0.5 + Math.random() * 0.8, s: Math.random() * 6.28, d: 0.4 + Math.random() * 0.8, amp: 20 + Math.random() * 50, rot: Math.random() * 6.28 };
      case 'embers':
        r = (0.8 + Math.random() * 2) * sz;
        return { hx: hx, x: hx, y: init ? Math.random() * H : H + 10, r: r, v: 0.6 + Math.random() * 1.2, s: Math.random() * 6.28, d: 0.5 + Math.random(), amp: 10 + Math.random() * 30 };
      case 'matrix':
        var fs = 15 * sz, len = 8 + Math.floor(Math.random() * 14), c = [], k;
        for (k = 0; k < len; k++) c.push(MATRIX.charAt(Math.floor(Math.random() * MATRIX.length)));
        return { x: (i + 0.5) / n * W, y: init ? Math.random() * H : -Math.random() * H, v: 2 + Math.random() * 4, len: len, c: c, fs: fs };
    }
    return { x: 0, y: 0 };
  }

  function fxResize() {
    if (!fxCv) return;
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    W = innerWidth; H = innerHeight;
    fxCv.width = W * dpr; fxCv.height = H * dpr;
    fxCx.setTransform(dpr, 0, 0, dpr, 0, 0);
    fxKey = '';
    fxBuild();
  }

  function fxBuild() {
    var key = [S.fx, S.fxDensity, S.fxSize, W, H].join('|');
    if (key === fxKey) return;
    fxKey = key;
    var n = fxCount(), i;
    parts = [];
    for (i = 0; i < n; i++) parts.push(make(i, n, true));
  }

  function fxColor() {
    if (S.fxColor) return rgbStr(S.fxColor);
    var set = FXCOL[pal.mode] || FXCOL.dark;
    return set[S.fx] || pal.snow;
  }

  function fxFrame() {
    var x = fxCx, sp = S.fxSpeed, e = S.fx, col = fxCol, i, p, a, g, k;
    x.clearRect(0, 0, W, H);
    if (e === 'matrix') x.font = 'bold ' + (15 * S.fxSize) + 'px monospace';
    for (i = 0; i < parts.length; i++) {
      p = parts[i];
      switch (e) {
        case 'snow':
          p.y += p.v * sp; p.s += 0.012 * p.d * sp; p.x = p.hx + Math.sin(p.s) * p.amp;
          if (p.y > H + 10) { p.y = -10; p.s = Math.random() * 6.28; }
          x.beginPath(); x.fillStyle = 'rgba(' + col + ',' + (0.4 + Math.min(p.r, 3.3) / 3.3 * 0.5).toFixed(2) + ')';
          x.arc(p.x, p.y, p.r, 0, 6.283); x.fill();
          break;
        case 'rain':
          p.y += p.v * sp; p.x -= p.v * sp * 0.12;
          if (p.y > H + 30) { p.y = -30; p.x = Math.random() * W; }
          x.beginPath(); x.strokeStyle = 'rgba(' + col + ',' + p.a.toFixed(2) + ')'; x.lineWidth = 1;
          x.moveTo(p.x, p.y); x.lineTo(p.x - p.len * 0.12, p.y + p.len); x.stroke();
          break;
        case 'stars':
          p.s += p.d * sp; a = 0.25 + 0.75 * Math.abs(Math.sin(p.s));
          x.beginPath(); x.fillStyle = 'rgba(' + col + ',' + a.toFixed(2) + ')'; x.arc(p.x, p.y, p.r, 0, 6.283); x.fill();
          break;
        case 'fireflies':
          p.t += 0.015 * sp * p.d; p.s += (Math.random() - 0.5) * 0.12;
          p.x += Math.cos(p.s) * 0.5 * p.d * sp; p.y += Math.sin(p.s) * 0.5 * p.d * sp;
          if (p.x < -20) p.x = W + 20; if (p.x > W + 20) p.x = -20;
          if (p.y < -20) p.y = H + 20; if (p.y > H + 20) p.y = -20;
          a = 0.2 + 0.7 * Math.abs(Math.sin(p.t));
          g = x.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.r);
          g.addColorStop(0, 'rgba(' + col + ',' + a.toFixed(2) + ')'); g.addColorStop(1, 'rgba(' + col + ',0)');
          x.fillStyle = g; x.beginPath(); x.arc(p.x, p.y, p.r, 0, 6.283); x.fill();
          break;
        case 'bubbles':
          p.y -= p.v * sp; p.s += 0.02 * p.d * sp; p.x = p.hx + Math.sin(p.s) * p.amp;
          if (p.y < -p.r - 10) p.y = H + p.r + 10;
          x.beginPath(); x.strokeStyle = 'rgba(' + col + ',0.45)'; x.lineWidth = 1.2; x.arc(p.x, p.y, p.r, 0, 6.283); x.stroke();
          x.beginPath(); x.fillStyle = 'rgba(' + col + ',0.12)'; x.arc(p.x, p.y, p.r, 0, 6.283); x.fill();
          x.beginPath(); x.fillStyle = 'rgba(255,255,255,0.35)'; x.arc(p.x - p.r * 0.35, p.y - p.r * 0.35, Math.max(1, p.r * 0.18), 0, 6.283); x.fill();
          break;
        case 'petals':
          p.y += p.v * sp; p.s += 0.015 * p.d * sp; p.rot += 0.02 * sp; p.x = p.hx + Math.sin(p.s) * p.amp;
          if (p.y > H + 12) { p.y = -12; p.s = Math.random() * 6.28; }
          x.save(); x.translate(p.x, p.y); x.rotate(p.rot);
          x.fillStyle = 'rgba(' + col + ',0.8)'; x.beginPath(); x.ellipse(0, 0, p.r * 1.6, p.r, 0, 0, 6.283); x.fill();
          x.restore();
          break;
        case 'embers':
          p.y -= p.v * sp; p.s += 0.03 * p.d * sp; p.x = p.hx + Math.sin(p.s) * p.amp;
          if (p.y < -10) { p.y = H + 10; p.s = Math.random() * 6.28; }
          a = 0.3 + 0.6 * Math.abs(Math.sin(p.s * 2));
          x.beginPath(); x.fillStyle = 'rgba(' + col + ',' + a.toFixed(2) + ')'; x.arc(p.x, p.y, p.r, 0, 6.283); x.fill();
          break;
        case 'matrix':
          p.y += p.v * sp;
          if (Math.random() < 0.05) p.c[Math.floor(Math.random() * p.len)] = MATRIX.charAt(Math.floor(Math.random() * MATRIX.length));
          for (k = 0; k < p.len; k++) {
            var cy = p.y - k * p.fs;
            if (cy < -p.fs || cy > H + p.fs) continue;
            x.fillStyle = k === 0 ? 'rgba(255,255,255,0.95)' : 'rgba(' + col + ',' + ((1 - k / p.len) * 0.8).toFixed(2) + ')';
            x.fillText(p.c[k], p.x, cy);
          }
          if (p.y - p.len * p.fs > H) { p.y = -Math.random() * H * 0.3; p.v = 2 + Math.random() * 4; }
          break;
      }
    }
    fxRaf = requestAnimationFrame(fxFrame);
  }

  function applyFx() {
    if (!ensureDom() || !fxCv) return;
    var active = fxActive();
    fxCv.style.display = active ? 'block' : 'none';
    window.szFxOwned = true;
    if (!active) {
      if (fxRaf) { cancelAnimationFrame(fxRaf); fxRaf = 0; }
      if (fxCx) fxCx.clearRect(0, 0, W, H);
      return;
    }
    if (!W) { W = innerWidth; H = innerHeight; fxResize(); }
    fxCol = fxColor();
    fxBuild();
    if (!fxRaf) fxRaf = requestAnimationFrame(fxFrame);
  }

  addEventListener('resize', function () { if (fxCv) fxResize(); });
  document.addEventListener('visibilitychange', function () { applyFx(); cloakApply(); });

  /* ---------------------------------------------------------
     TAB CLOAK + ABOUT:BLANK + PANIC KEY
     --------------------------------------------------------- */
  var origTitle = '', origIcons = null, applying = false, obs = null;

  function cloakWanted() {
    if (!S.cloakOn) return null;
    if (S.cloakMode === 'away' && !document.hidden) return null;
    var c = CLOAKS[S.cloakPreset] || CLOAKS.classroom;
    if (S.cloakPreset === 'custom') return { title: S.cloakTitle || 'Document', icon: S.cloakIcon };
    return c;
  }

  function setIcon(url) {
    document.querySelectorAll('link[rel~="icon"]').forEach(function (l) { l.remove(); });
    if (url) {
      var l = document.createElement('link');
      l.rel = 'icon'; l.href = url;
      document.head.appendChild(l);
    }
  }

  function cloakApply() {
    if (!document.head || !document.body && document.readyState === 'loading') return;
    if (origIcons === null) {
      origTitle = document.title;
      origIcons = Array.prototype.map.call(document.querySelectorAll('link[rel~="icon"]'), function (l) { return l.getAttribute('href'); });
    }
    applying = true;
    var w = cloakWanted();
    if (w) {
      if (document.title !== w.title) document.title = w.title;
      setIcon(w.icon);
    } else {
      if (document.title !== origTitle) document.title = origTitle;
      setIcon(null);
      origIcons.forEach(function (h) { var l = document.createElement('link'); l.rel = 'icon'; l.href = h; document.head.appendChild(l); });
    }
    if (obs) obs.takeRecords();
    applying = false;
  }

  function watchTitle() {
    if (obs || !window.MutationObserver || !document.head) return;
    obs = new MutationObserver(function () {
      if (applying) return;
      var w = cloakWanted();
      if (w && document.title !== w.title) cloakApply();
      else if (!w && origIcons !== null && document.title !== origTitle) origTitle = document.title;
    });
    obs.observe(document.head, { childList: true, subtree: true, characterData: true });
  }

  function cloakInfo() {
    var c = CLOAKS[S.cloakPreset] || CLOAKS.classroom;
    if (S.cloakPreset === 'custom') return { title: S.cloakTitle || document.title, icon: S.cloakIcon };
    return c;
  }

  /* Opens this site inside an about:blank tab so the address bar and history never show it. */
  function launchBlank(target) {
    var url;
    try { url = new URL(target || 'index.html', location.href).href; } catch (e) { return null; }
    var w = null;
    try { w = window.open('about:blank', '_blank'); } catch (e) {}
    if (!w) return null;
    var info = S.cloakOn ? cloakInfo() : { title: document.title, icon: '' };
    try {
      var d = w.document;
      d.open();
      d.write('<!doctype html><html><head><meta charset="utf-8"><title></title></head><body></body></html>');
      d.close();
      d.title = info.title || 'Document';
      if (info.icon) {
        var l = d.createElement('link');
        l.rel = 'icon'; l.href = info.icon;
        d.head.appendChild(l);
      }
      d.body.style.cssText = 'margin:0;height:100vh;overflow:hidden;background:#000';
      var f = d.createElement('iframe');
      f.src = url;
      f.setAttribute('allow', 'fullscreen; autoplay; gamepad; clipboard-write');
      f.setAttribute('allowfullscreen', '');
      f.style.cssText = 'border:0;width:100%;height:100%;display:block';
      d.body.appendChild(f);
      localStorage.setItem('sz.blankAt', String(Date.now()));
    } catch (e) { console.error('[Snowballz cloak]', e); }
    return w;
  }

  function panic() {
    var url = S.panicUrl || 'https://classroom.google.com';
    try { window.top.location.replace(url); } catch (e) { location.replace(url); }
  }

  function comboOf(e) {
    var parts = [];
    if (e.ctrlKey) parts.push('Ctrl');
    if (e.altKey) parts.push('Alt');
    if (e.shiftKey) parts.push('Shift');
    if (e.metaKey) parts.push('Meta');
    var code = e.code || e.key;
    if (/^(Control|Shift|Alt|Meta)(Left|Right)?$/.test(code)) return '';
    parts.push(code);
    return parts.join('+');
  }

  document.addEventListener('keydown', function (e) {
    if (!S.panicKey || e.repeat) return;
    if (comboOf(e) === S.panicKey) { e.preventDefault(); panic(); }
  }, true);

  addEventListener('beforeunload', function (e) {
    if (S.antiClose && !window.szAllowLeave) { e.preventDefault(); e.returnValue = ''; return ''; }
  });

  function maybeAutoBlank() {
    if (!S.blankAuto || window.top !== window) return;
    var last = Number(localStorage.getItem('sz.blankAt') || 0);
    if (Date.now() - last < 10000) return;

    function go() {
      window.szAllowLeave = true;
      location.replace(S.blankRedirect || 'https://classroom.google.com');
    }
    var w = launchBlank('index.html');
    if (w) { go(); return; }

    var ov = document.createElement('div');
    ov.style.cssText = 'position:fixed;inset:0;z-index:2147483647;display:grid;place-items:center;background:#000;color:#fff;font:600 16px system-ui,sans-serif;text-align:center;cursor:pointer;padding:24px';
    ov.innerHTML = '<div>Click anywhere to open in about:blank<br><small style="opacity:.65;font-weight:400">If nothing happens, allow pop-ups for this site.</small></div>';
    ov.addEventListener('click', function () {
      var w2 = launchBlank('index.html');
      if (w2) go(); else ov.firstChild.firstChild.nodeValue = 'Pop-ups are blocked. Allow them for this site, then click again.';
    });
    document.body.appendChild(ov);
  }

  /* ---------------------------------------------------------
     APPLY EVERYTHING
     --------------------------------------------------------- */
  function apply() {
    computePalette();
    var root = document.documentElement;
    Object.keys(pal.vars).forEach(function (k) { root.style.setProperty(k, pal.vars[k]); });
    if (S.compactSidebar) root.style.setProperty('--side', '84px', 'important');
    else root.style.removeProperty('--side');
    root.dataset.theme = pal.mode;
    root.style.colorScheme = pal.mode;
    ensureStyle().textContent = buildCss();
    ensureFont();
    if (document.body) {
      applyBg();
      applyGlow();
      applyFx();
      cloakApply();
    }
  }

  /* ---------------------------------------------------------
     SUPABASE SYNC
     --------------------------------------------------------- */
  var client = null, pushTimer = 0, syncing = false, authBound = false;

  function ensureLib(cb) {
    if (window.supabase && window.supabase.createClient) { cb(); return; }
    var s = document.createElement('script');
    s.src = CDN; s.onload = cb; s.onerror = function () { setStatus('local', ''); };
    document.head.appendChild(s);
  }

  function getClient() {
    if (client) return client;
    var ex = window.snowballzSupabase || window.spatiumSupabase;
    if (ex) { client = ex; return client; }
    if (window.supabase && window.supabase.createClient) {
      client = window.supabase.createClient(SUPA_URL, SUPA_KEY);
      return client;
    }
    return null;
  }

  function userName(u) {
    return (u.user_metadata && u.user_metadata.username) || (u.email || '').split('@')[0] || 'you';
  }

  function schedulePush() {
    clearTimeout(pushTimer);
    setStatus('saving');
    pushTimer = setTimeout(push, 900);
  }

  async function currentSession() {
    var c = getClient();
    if (!c) return null;
    try { var r = await c.auth.getSession(); return r.data && r.data.session; } catch (e) { return null; }
  }

  async function push() {
    var c = getClient();
    var session = await currentSession();
    if (!c || !session) { status.user = ''; setStatus('local'); return; }
    status.user = userName(session.user);
    var res = await c.from('user_settings').upsert({
      user_id: session.user.id,
      data: Object.assign({}, S),
      updated_at: new Date(S._t || Date.now()).toISOString()
    });
    if (res.error) {
      console.error('[Snowballz settings] save failed:', res.error);
      setStatus('error', res.error.message);
    } else {
      setStatus('cloud');
    }
  }

  async function pull() {
    if (syncing) return;
    syncing = true;
    try {
      var c = getClient();
      var session = await currentSession();
      if (!c || !session) { status.user = ''; setStatus('local'); return; }
      status.user = userName(session.user);

      var res = await c.from('user_settings').select('data,updated_at').eq('user_id', session.user.id).maybeSingle();
      if (res.error) { console.error('[Snowballz settings]', res.error); setStatus('error', res.error.message); return; }

      if (res.data) {
        var remoteT = Date.parse(res.data.updated_at) || 0;
        if (remoteT > (S._t || 0)) {
          S = Object.assign({}, DEFAULTS, res.data.data || {});
          S._t = remoteT;
          save(); apply(); emit();
          setStatus('cloud');
        } else if ((S._t || 0) > remoteT) {
          await push();
        } else {
          setStatus('cloud');
        }
      } else if ((S._t || 0) > 0) {
        await push();
      } else {
        setStatus('cloud');
      }
    } finally { syncing = false; }
  }

  function startSync() {
    ensureLib(function () {
      var c = getClient();
      if (!c) return;
      if (!authBound) {
        authBound = true;
        c.auth.onAuthStateChange(function (ev) {
          if (ev === 'SIGNED_OUT') { status.user = ''; setStatus('local'); }
          else if (ev === 'SIGNED_IN' || ev === 'INITIAL_SESSION') setTimeout(pull, 0);
        });
      }
      pull();
    });
  }

  /* ---------------------------------------------------------
     EXPORT / IMPORT
     --------------------------------------------------------- */
  function exportJSON() {
    var o = Object.assign({}, S); delete o._t;
    return JSON.stringify(o, null, 2);
  }
  function importJSON(text) {
    var o = JSON.parse(text);
    if (!o || typeof o !== 'object') throw new Error('Not a settings file.');
    var clean = {};
    Object.keys(o).forEach(function (k) { if (k in DEFAULTS && k !== '_t') clean[k] = o[k]; });
    setMany(clean);
  }

  /* ---------------------------------------------------------
     CROSS-TAB LIVE SYNC
     --------------------------------------------------------- */
  addEventListener('storage', function (e) {
    if (e.key !== KEY) return;
    S = load();
    apply(); emit();
  });

  /* ---------------------------------------------------------
     BOOT
     --------------------------------------------------------- */
  apply();

  function ready() {
    apply();
    watchTitle();
    maybeAutoBlank();
    setTimeout(startSync, 250);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ready, { once: true });
  else ready();

  window.szSettings = {
    get: get, all: all, set: set, setMany: setMany, reset: reset,
    on: on, onStatus: onStatus, status: function () { return status; },
    mode: function () { return pal ? pal.mode : 'dark'; },
    palette: function () { return pal; },
    sync: function () { return pull(); },
    exportJSON: exportJSON, importJSON: importJSON,
    launchBlank: launchBlank, panic: panic, comboOf: comboOf,
    THEMES: THEMES, GRADIENTS: GRADIENTS, FONTS: FONTS, CLOAKS: CLOAKS, CURSORS: CURSORS, RADII: RADII,
    DEFAULTS: DEFAULTS
  };
})();
