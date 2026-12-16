/*
 * Highway Swerve audio. Everything you hear is a real recording or a
 * professionally made sample (see assets/audio/CREDITS.md), except the rumble
 * strip's buzz and the garage's roller door (door(): synthesized, as no
 * recording of one was to be had), the sirens (siren(), wail()) and the horns
 * Customise sells (horns.mp3, synthesized by tools/audio/horn_sounds.py). The files are a handful of mp3 "sprites" listed in
 * assets/audio/manifest.json, fetched and decoded by load().
 *
 * Engine: each car has a set of short steady-rpm loops cut from a real engine
 * recording (dyno pulls and steady idles), each pitch-flattened and made
 * seamless offline. At run time the loops either side of the current rpm play
 * together, crossfaded by rpm, with playbackRate following rpm inside the band.
 * Off-throttle uses loops cut from the same recordings' coast-downs where they
 * exist; elsewhere the on-load loops are low-passed and turned down.
 *
 * Signal flow
 *
 *   engine voice ─ tone ─ level ─ duck ─ cut ─┐
 *   road, wind, tires, scrape, nitro hiss, ───┴ drive gate ─ tunnel EQ ─┐
 *   wet-road spray                                                      │
 *   crash, pass, horn, shift … ─ sfx bus ───────────────────────────────┤
 *   rain beds, thunder ─ weather gate ─┬─ open sky ─────────────────────┼─ glue comp ─┐
 *                                      └─ covered: low-pass ─┬──────────┤             │
 *                                                            └ reverb in│             │
 *   tunnel reverb return ───────────────────────────────────────────────┘             ├─ limiter ─ safety clip ─ master ─ pause ─ out
 *   UI and scoring sounds ─ ui bus ───────────────────────────────────────────────────┘
 *
 * Weather (setWeather, thunder): rain is four looped recordings (light drops,
 * drops on the roof, hard rain drumming on the roof, a dense wash on the
 * windscreen) cross-faded by how hard it rains, and turned down as speed builds
 * so they sit under the engine. A wet-road hiss on the drive bus follows the
 * road's wetness and the speed. In a tunnel the beds go
 * through a low-pass into the level and the tunnel reverb instead: the rain
 * outside, muffled and echoing. Thunder rolls are one-shots; the delay after
 * the flash stands for distance (quieter, duller, softer onset).
 *
 * The graph is built by _build(ctx). The constructor never creates an
 * AudioContext; resume() does, from a user gesture. Passing { context } to the
 * constructor builds the same graph on any BaseAudioContext instead, which is
 * how dev/audio.html renders it on an OfflineAudioContext for tests.
 * Decoded samples are shared by every GameAudio instance in the page.
 */

import { SLOTS } from './parts.js';

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const smoothstep = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const num = (v, d) => (typeof v === 'number' && v === v ? v : d);
const HALF_PI = Math.PI / 2;

const BASE = new URL('../assets/audio/', import.meta.url);

// Cancel future automation on a param but keep its current value, so a new
// envelope starts where the old one was instead of jumping (which clicks).
function hold(p, t) {
  if (p.cancelAndHoldAtTime) p.cancelAndHoldAtTime(t);
  else {
    const v = p.value;
    p.cancelScheduledValues(t);
    p.setValueAtTime(v, t);
  }
}

// Concrete tunnel: short pre-delay, flutter echoes between the walls, bright decaying tail.
// (A generated impulse response; the only generated material left.)
function rng32(seed) {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function makeTunnelIR(ctx) {
  const sr = ctx.sampleRate, dur = 1.6, n = Math.floor(sr * dur), buf = ctx.createBuffer(2, n, sr);
  const r = rng32(9001);
  const early = [0.009, 0.017, 0.026, 0.034, 0.047, 0.058, 0.071, 0.088, 0.104];
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    let y = 0;
    const pre = Math.floor(sr * 0.008);
    for (let i = pre; i < n; i++) {
      const t = (i - pre) / sr;
      const c = 0.85 - 0.7 * (t / dur);
      y += c * (r() * 2 - 1 - y);
      d[i] = y * Math.pow(10, (-3 * t) / dur) * 0.5;
    }
    early.forEach((e, k) => {
      const i = Math.floor(sr * (e + (ch ? 0.0013 : 0) * (k % 2)));
      if (i < n) d[i] += 0.7 * Math.pow(0.82, k) * (k % 2 ? -1 : 1);
    });
  }
  return buf;
}

// Soft clip curve over the input range [-2, 2]: linear to 0.7, then eases to 0.98.
function safetyCurve() {
  const n = 4096, c = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = ((i / (n - 1)) * 2 - 1) * 2, a = Math.abs(x);
    const y = a < 0.7 ? a : 0.7 + 0.28 * Math.tanh((a - 0.7) / 0.28);
    c[i] = x < 0 ? -y : y;
  }
  return c;
}

/* ------------------------------------------------------------ samples */

// Per engine: how the game's rpm (0.12 idle .. 1 redline) maps onto the
// recording's ridge frequency, plus a trim so the four cars sit at one level.
//   top   ridge frequency at rpm 1, as a multiple of the highest load loop
//   trim  overall level
//   tone  low-pass at full throttle [Hz]
const CHARACTER = {
  i4: { top: 1.06, trim: 1.0, tone: 9000 },
  v6: { top: 1.06, trim: 0.95, tone: 9000 },
  v8: { top: 1.05, trim: 1.05, tone: 9000 },
  v12: { top: 1.24, trim: 1.0, tone: 10000 },
};
const ENGINE_NAMES = Object.keys(CHARACTER);

function decode(ctx, data) {
  return new Promise((resolve, reject) => {
    const p = ctx.decodeAudioData(data, resolve, reject);
    if (p && p.then) p.then(resolve, reject);
  });
}

// Sprites heard only on the road in rain: with deferred loading they are fetched
// in the background once everything else has arrived.
const LATER = ['weather', 'thunder', 'horns'];

// One fetch and decode per file per page, shared by every GameAudio.
//   st.promise   resolves true once the first set of files is decoded (all of
//                them, or with { defer } the ones the first run needs), false if
//                any of those failed (the game then runs silent). Never rejects.
//   st.buffers   grows as files arrive; a sound whose file is not here is silent.
//   st.arrivals  callbacks told the name of each file as it arrives.
let shared = null;
function loadShared(decodeCtx, opts) {
  if (shared) return shared;
  const st = shared = {
    ready: false, failed: false, manifest: null, buffers: {}, shift: {}, expected: {}, fraction: 0,
    listeners: new Set(), arrivals: new Set(), files: new Map(), decodeCtx,
  };
  const report = (f) => { st.fraction = f; for (const l of st.listeners) { try { l(f); } catch { /* caller's problem */ } } };
  st.promise = (async () => {
    try {
      const res = await fetch(new URL('manifest.json', BASE));
      if (!res.ok) throw new Error(`manifest ${res.status}`);
      const man = await res.json();
      st.manifest = man;
      for (const e of [...Object.values(man.engines), ...Object.values(man.sprites)]) st.expected[e.file] = e.n / 48000;
      const later = new Set(), first = new Set();
      for (const [k, e] of Object.entries(man.sprites)) (opts.defer && LATER.includes(k) ? later : first).add(e.file);
      const engine = opts.defer && man.engines[opts.engine] ? opts.engine : null;
      for (const [k, e] of Object.entries(man.engines)) if (!engine || k === engine) first.add(e.file);
      for (const f of first) later.delete(f);
      st.all = [...new Set([...Object.values(man.engines), ...Object.values(man.sprites)].map((e) => e.file))];
      report(0.02);
      let got = 0;
      const oks = await Promise.all([...first].map((f) => fetchFile(st, f, true).then((ok) => {
        report(0.02 + 0.98 * (++got / first.size));
        return ok;
      })));
      if (oks.includes(false)) throw new Error('a sound file did not load');
      st.ready = true;
      // The rest arrives in the background, one file at a time, after the game has started.
      if (later.size) setTimeout(async () => { for (const f of later) await fetchFile(st, f); }, 0);
    } catch (e) {
      st.failed = true;
      console.warn('Highway Swerve audio did not load; playing silent.', e);
    }
    report(1);
    return st.ready;
  })();
  return st;
}

// Fetch and decode one file, once. Resolves true when its buffer is in
// st.buffers, false if it could not be had (that sound then stays silent).
function fetchFile(st, file, quiet) {
  let p = st.files.get(file);
  if (p) return p;
  p = (async () => {
    try {
      const r = await fetch(new URL(file, BASE));
      if (!r.ok) throw new Error(`${file} ${r.status}`);
      const raw = await r.arrayBuffer();
      let ctx = st.decodeCtx;
      if (!ctx || ctx.state === 'closed') {
        const AC = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext;
        ctx = st.decodeCtx = new AC(1, 1, 48000);
      }
      const buf = await decode(ctx, raw);
      // Chrome and Firefox trim the mp3 encoder delay; CoreAudio (Safari) keeps
      // 576 samples of it, which shows as a longer buffer. Loops do not care
      // (their roll is periodic); one-shots are shifted back into place.
      const want = st.expected[file];
      st.shift[file] = want && buf.duration - want > 0.006 ? 576 / 48000 : 0;
      st.buffers[file] = buf;
      for (const l of st.arrivals) { try { l(file); } catch (e) { console.warn('Highway Swerve audio:', e); } }
      return true;
    } catch (e) {
      if (!quiet) console.warn(`Highway Swerve audio: ${file} did not load; it stays silent.`, e);
      return false;
    }
  })();
  st.files.set(file, p);
  return p;
}

/* ------------------------------------------------------------ mix */

const MAX_PASS = 5;
const DRIVE_LEVEL = 0.3;
const SFX_LEVEL = 0.62;
const UI_LEVEL = 1.5;
const ENGINE_LEVEL = 1.0;
const WEATHER_LEVEL = 0.19;
const DOOR_LEVEL = 0.34;              // the garage's roller door (door()), into the sfx bus
const DOOR_SLATS = 42;                // 0.1 m slats over its 4.2 m
const THUNDER_LEVEL = 2.2;            // thunder shares the weather out level: 0.42 overall
const BEDS = ['light', 'roof', 'heavy', 'wash'];
// Horns and sirens (2026-12-11; parts.js 'horn' and 'siren'), the player's and the nearest other player's.
const HORN_LEVEL = 0.42;              // the horn the cars come with (drive.mp3)
const HORNS_LEVEL = 0.3;              // the ones Customise sells (horns.mp3, tools/audio/horn_sounds.py): louder in the file
const TRY_HORN = 0.7;                 // s a horn is heard for when it is picked in Customise
const WAIL_LEVEL = 0.075;             // a siren at full strength: well under the horns, as the Roblox version's
const HORN_ITEMS = new Map((SLOTS.find((s) => s.id === 'horn') || { items: [] }).items.map((i) => [i.id, i]));
const SIREN_SOUND = new Map((SLOTS.find((s) => s.id === 'siren') || { items: [] }).items.map((i) => [i.id, i.sound]));
// The sirens' sounds, synthesized: an oscillator pair whose pitch an LFO sweeps. f: the middle pitch;
// depth: how far either side; lfo, rate: the sweep's shape and speed.
export const SIRENS = {
  wail: { id: 'wail', f: 1050, depth: 400, lfo: 'triangle', rate: 0.33 },     // 650 to 1450 Hz and back every 3 s (the Roblox version's siren.py)
  yelp: { id: 'yelp', f: 1050, depth: 400, lfo: 'triangle', rate: 3.1 },
  hilo: { id: 'hilo', f: 720, depth: 150, lfo: 'square', rate: 0.95 },       // two tones, turn about
  whoop: { id: 'whoop', f: 820, depth: 380, lfo: 'sawtooth', rate: 0.75 },   // a rising sweep, over and over
  phaser: { id: 'phaser', f: 1250, depth: -520, lfo: 'sawtooth', rate: 7.5 }, // quick falling sweeps
};

export class GameAudio {
  /**
   * @param {{context?: BaseAudioContext, safetyClip?: boolean, master?: number}} [opts]
   *   context: build on this context now (tests use an OfflineAudioContext).
   *   Without it nothing touches Web Audio until resume().
   */
  constructor(opts = {}) {
    this.ctx = null;
    this.output = null;
    this._own = false;
    this._offline = false;
    this._disposed = false;
    this._paused = false;
    this._masterVol = clamp(num(opts.master, 1), 0, 1);
    this._muted = false;
    this._safetyClip = opts.safetyClip !== false;
    this._suspT = 0;
    this._watchT = 0;
    this._smp = null;
    this._wantEngine = 'v8';
    if (opts.context) this._build(opts.context);
  }

  /**
   * Fetch and decode the samples. Safe before resume(): decoding then uses an
   * OfflineAudioContext. Resolves true when the samples are ready, false if they
   * could not be loaded (the game then runs silent). Never rejects.
   *
   * load(onProgress) or load({ onProgress, defer, engine }). By default every
   * file is fetched before the promise resolves. With defer: true it resolves
   * once the files the first run needs are in (drive, impacts, pass, ui and the
   * `engine` named, or every engine if none is named); the weather and thunder
   * sprites follow in the background, and another engine set is fetched the
   * first time update() asks for it. Until a file arrives its sounds are silent.
   * The first call on a page decides; a later call without defer still waits
   * for everything.
   */
  load(onProgress, opts) {
    if (onProgress && typeof onProgress === 'object') { opts = onProgress; onProgress = opts.onProgress; }
    opts = opts || {};
    if (this._disposed) return Promise.resolve(false);
    if (opts.engine && CHARACTER[opts.engine] !== undefined) this._wantEngine = opts.engine;
    const st = loadShared(this.ctx && !this._offline ? this.ctx : null, { defer: !!opts.defer, engine: opts.engine });
    if (onProgress) {
      st.listeners.add(onProgress);
      try { onProgress(st.fraction); } catch { /* ignore */ }
    }
    return st.promise.then(async (ok) => {
      if (ok && !opts.defer) await Promise.all(st.all.map((f) => fetchFile(st, f)));
      if (onProgress) st.listeners.delete(onProgress);
      if (ok) this._useSamples(st);
      return ok;
    });
  }

  get loaded() { return !!this._smp; }

  resume() {
    if (this._disposed) return Promise.resolve();
    if (!this.ctx) {
      const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
      if (!AC) return Promise.resolve();
      let ctx;
      try { ctx = new AC({ latencyHint: 'interactive' }); } catch { ctx = new AC(); }
      this._own = true;
      this._build(ctx);
    }
    if (this._suspT) { clearTimeout(this._suspT); this._suspT = 0; }
    const ctx = this.ctx, t = ctx.currentTime, g = this._pause.gain;
    this._paused = false;
    hold(g, t);
    g.setTargetAtTime(1, t, 0.02);
    if (ctx.state !== 'running' && ctx.resume && !this._offline) return ctx.resume().catch(() => {});
    return Promise.resolve();
  }

  suspend() {
    if (!this.ctx || this._paused) return;
    this._paused = true;
    const ctx = this.ctx, t = ctx.currentTime, g = this._pause.gain;
    hold(g, t);
    g.setTargetAtTime(0, t, 0.012);
    this.horn(false);
    if (this._own) {
      this._suspT = setTimeout(() => {
        this._suspT = 0;
        if (this._paused && ctx.state === 'running') ctx.suspend().catch(() => {});
      }, 120);
    }
  }

  setMaster(v) {
    this._masterVol = clamp(num(v, 1), 0, 1);
    this._applyMaster();
  }

  setMuted(b) {
    this._muted = !!b;
    this._applyMaster();
  }

  _applyMaster() {
    if (!this.ctx) return;
    const g = this._masterGain.gain, t = this.ctx.currentTime;
    hold(g, t);
    g.setTargetAtTime(this._muted ? 0 : this._masterVol, t, 0.02);
  }

  /* ------------------------------------------------------------ graph */

  _build(ctx) {
    this.ctx = ctx;
    this._offline = typeof OfflineAudioContext !== 'undefined' && ctx instanceof OfflineAudioContext;
    const G = (v, dest) => { const g = ctx.createGain(); g.gain.value = v; if (dest) g.connect(dest); return g; };
    const F = (type, f, q, dest) => {
      const n = ctx.createBiquadFilter(); n.type = type; n.frequency.value = Math.min(f, n.frequency.maxValue);      // a low sample rate lowers the ceiling
      if (q != null) n.Q.value = q;
      if (dest) n.connect(dest);
      return n;
    };
    this._G = G; this._F = F;

    // ---- master chain
    this._pause = G(1, ctx.destination);
    this.output = this._pause;
    this._masterGain = G(this._muted ? 0 : this._masterVol, this._pause);
    let tail = this._masterGain;
    if (this._safetyClip) {
      const clip = ctx.createWaveShaper(); clip.curve = safetyCurve(); clip.connect(this._masterGain);
      tail = G(0.5, clip);
    }
    const lim = ctx.createDynamicsCompressor();
    lim.threshold.value = -3; lim.knee.value = 0; lim.ratio.value = 20; lim.attack.value = 0.001; lim.release.value = 0.12;
    lim.connect(tail);
    this._preLim = G(1, lim);
    const glue = ctx.createDynamicsCompressor();
    glue.threshold.value = -18; glue.knee.value = 10; glue.ratio.value = 3; glue.attack.value = 0.006; glue.release.value = 0.25;
    glue.connect(this._preLim);
    this._mix = G(1, glue);
    const driveOut = G(DRIVE_LEVEL, this._mix);
    const sfxOut = G(SFX_LEVEL, this._mix);
    this._ui = G(UI_LEVEL, this._preLim);
    this._sfx = G(1, sfxOut);
    this._passBus = G(1, this._sfx);

    // ---- tunnel reverb
    const conv = ctx.createConvolver(); conv.buffer = makeTunnelIR(ctx);
    conv.connect(G(0.6, this._mix));
    this._revIn = G(1, conv);
    this._revDrive = G(0, this._revIn);
    this._revSfx = G(0, this._revIn);
    sfxOut.connect(this._revSfx);

    // ---- drive bus: everything update() controls
    this._boxy = F('peaking', 320, 1.1, driveOut); this._boxy.gain.value = 0;
    driveOut.connect(this._revDrive);
    this._gate = G(0, this._boxy);
    this._gateOpen = false;
    const drive = G(1, this._gate);
    this._drive = drive;

    // engine: voices feed _engIn; tone and level are shared by all voices
    this._cut = G(1, drive);
    this._duck = G(1, this._cut);
    this._engLevel = G(0, this._duck);
    this._engShelf = F('highshelf', 4500, null, this._engLevel); this._engShelf.gain.value = -3;
    this._engTone = F('lowpass', 6000, 0.6, this._engShelf);
    this._engIn = G(ENGINE_LEVEL, this._engTone);

    // tires, road, wind, scrape, nitro hiss: gains now, sources once samples load
    this._squealG = G(0, drive);
    this._skidG = G(0, drive);
    this._roadLP = F('lowpass', 600, 0.5, drive);
    this._roadDry = G(1, this._roadLP);           // gives way to the spray on a wet road
    this._roadG = G(0, this._roadDry);
    // rumble strip: a buzz at the rate the tyres cross its grooves (setRumble)
    this._stripG = G(0, drive);
    this._stripLP = F('lowpass', 420, 0.9, this._stripG);
    this._stripOsc = ctx.createOscillator(); this._stripOsc.type = 'sawtooth'; this._stripOsc.frequency.value = 60;
    this._stripOsc.connect(this._stripLP); this._stripOsc.start();
    this._windHP = F('highpass', 250, 0.6, drive);
    this._windG = G(0, this._windHP);
    this._scrapeG = G(0, drive);
    this._hissG = G(0, drive);
    this._hornG = G(0, this._sfx);
    this._wetHP = F('highpass', 380, 0.6, drive);
    this._wetG = G(0, this._wetHP);

    // ---- weather: its own gate, closed with the drive gate when update() stops
    // (pause, garage). Open sky: the beds as recorded. Covered: what gets into a
    // tunnel is low-passed, quieter and mostly reverb.
    const wxOut = G(WEATHER_LEVEL, this._mix);
    this._wxGate = G(0);
    this._wxOpen = false;
    this._rainSky = G(1, wxOut);
    this._wxGate.connect(this._rainSky);
    this._rainTunLP = F('lowpass', 900, 0.7);   // dull, but still the hiss of rain rather than a rumble
    this._wxGate.connect(this._rainTunLP);
    this._rainTun = G(0, wxOut);
    this._rainTunLP.connect(this._rainTun);
    this._rainTunRev = G(0, this._revIn);
    this._rainTunLP.connect(this._rainTunRev);
    // the beds share one gain that gives way to the engine and road as speed builds; thunder does not
    this._rainBus = G(1, this._wxGate);
    this._beds = BEDS.map(() => G(0, this._rainBus));
    this._thunderIn = G(THUNDER_LEVEL, this._wxGate);

    // per-frame state
    this._voice = null;
    this._engName = '';
    this._load = 0; this._tun = 0; this._nitro = 0;
    this._speed = 0; this._ridge = 0;
    this._lastUpdate = -1;
    this._ignCatch = -1; this._ignHold = -1;
    this._blipT = -10; this._blipA = 0;
    this._passVoices = [];
    this._evStep = 0; this._evLast = -1;
    this._wet = 0;
    this._last = new Map();
    this._recent = {};
    this._rolls = new Set();          // thunder sources scheduled or playing
    this._attached = false;
    this._wxAttached = false;
    this._onFile = null;

    if (shared && shared.ready) this._useSamples(shared);
    if (this._own) this._watchT = setInterval(() => this._watch(), 200);
  }

  // Samples are decoded: start the looping beds and the engine.
  _useSamples(st) {
    this._smp = st;
    if (!this.ctx || this._disposed || this._attached) return;
    this._attached = true;
    const ctx = this.ctx, t = ctx.currentTime;
    const loop = (key, dest) => this._loopSource('drive', key, dest, 1, t, true);
    this._squeal = loop('squeal', this._squealG);
    this._skid = loop('skid', this._skidG);
    this._road = loop('road', this._roadG);
    this._wind = loop('wind', this._windG);
    this._scrape = loop('scrape', this._scrapeG);
    this._hiss = loop('hiss', this._hissG);
    this._hornSrc = loop('horn', this._hornG);
    // files that arrive later (deferred weather, an engine fetched on demand)
    this._onFile = (file) => this._arrived(file);
    st.arrivals.add(this._onFile);
    this._attachWeather();
    if (this._engName) this._setVoice(this._engName, true);
  }

  // A file fetched after _useSamples has arrived: start what was waiting for it.
  _arrived(file) {
    if (!this.ctx || this._disposed) return;
    const man = this._smp.manifest;
    if (!this._wxAttached && man.sprites.weather && man.sprites.weather.file === file) this._attachWeather();
    const E = man.engines[this._engName];
    if (!this._voice && E && E.file === file) this._setVoice(this._engName, !this._gateOpen);
  }

  // Rain beds and the wet-road hiss: started once, when weather.mp3 is here.
  _attachWeather() {
    if (this._wxAttached || !this._seg('weather', 'wet')) return;
    this._wxAttached = true;
    const ctx = this.ctx, t = ctx.currentTime;
    // rain beds: two copies of each loop half a lap apart, panned apart, for width.
    // Both play at the same rate so the half-lap offset holds: copies that drift
    // apart pass through each other now and then, and that is heard as a flanging sweep.
    BEDS.forEach((key, i) => {
      const seg = this._seg('weather', key);
      if (!seg) return;
      const ph = Math.random();
      for (let k = 0; k < 2; k++) {
        const pan = ctx.createStereoPanner();
        pan.pan.value = k ? 0.55 : -0.55;
        pan.connect(this._beds[i]);
        const s = ctx.createBufferSource();
        s.buffer = seg.buf;
        s.loop = true;
        s.loopStart = seg.s;
        s.loopEnd = seg.s + seg.d;
        s.connect(pan);
        s.start(t, seg.s + ((ph + 0.5 * k) % 1) * seg.d * 0.98);
      }
    });
    this._wetSrc = this._loopSource('weather', 'wet', this._wetG, 1, t, true);
  }

  // A segment of a sprite, or null if it does not exist or its file is not here yet.
  _seg(sprite, key) {
    const st = this._smp;
    if (!st) return null;
    const sp = st.manifest.sprites[sprite];
    const m = sp && sp.seg[key];
    const buf = m && st.buffers[sp.file];
    return buf ? { buf, s: m.s + st.shift[sp.file], d: m.d, m } : null;
  }

  _loopSource(sprite, key, dest, rate, t, randomPhase, sp) {
    const seg = sp || this._seg(sprite, key);
    if (!seg) return null;
    const s = this.ctx.createBufferSource();
    s.buffer = seg.buf;
    s.loop = true;
    s.loopStart = seg.s;
    s.loopEnd = seg.s + seg.d;
    s.playbackRate.value = rate;
    s.connect(dest);
    s.start(t, seg.s + (randomPhase ? Math.random() * seg.d * 0.95 : 0));
    return s;
  }

  // One-shot from a sprite. Returns the gain node (for envelopes) or null.
  _shot(sprite, key, dest, o = {}) {
    const seg = this._seg(sprite, key);
    if (!seg) return null;
    const ctx = this.ctx;
    const t = o.when != null ? o.when : ctx.currentTime + 0.004;
    const rate = o.rate || 1;
    const off = clamp(o.offset || 0, 0, seg.d - 0.01);
    const dur = Math.min(seg.d - off, o.dur || Infinity);
    const g = this._G(o.gain == null ? 1 : o.gain, dest);
    const s = ctx.createBufferSource();
    s.buffer = seg.buf;
    s.playbackRate.value = rate;
    s.connect(g);
    s.start(t, seg.s + off, dur);
    s.onended = () => { s.disconnect(); g.disconnect(); };
    return { g, s, t, end: t + dur / rate };
  }

  // Pick a variation from a group, never the same one twice running.
  _pick(sprite, group) {
    const st = this._smp;
    const sp = st && st.manifest.sprites[sprite];
    const list = sp && sp.groups && sp.groups[group];
    if (!list || !list.length) return null;
    const key = `${sprite}.${group}`;
    let i = Math.floor(Math.random() * list.length);
    if (list.length > 1 && i === this._recent[key]) i = (i + 1 + Math.floor(Math.random() * (list.length - 1))) % list.length;
    this._recent[key] = i;
    return list[i];
  }

  // Set a param toward v unless it is already there (keeps the automation timeline short).
  _tgt(p, v, tc) {
    if (v > p.maxValue) v = p.maxValue;        // e.g. a filter above half the sample rate (some devices run at 24 kHz)
    const last = this._last.get(p);
    if (last !== undefined) {
      const d = v - last;
      if ((d < 0 ? -d : d) <= 0.002 * (v < 0 ? -v : v) + 1e-5) return;
    }
    this._last.set(p, v);
    p.setTargetAtTime(v, this.ctx.currentTime, tc);
  }

  /* ------------------------------------------------------- engine voice */

  _makeVoice(name) {
    const st = this._smp, E = st.manifest.engines[name], C = CHARACTER[name];
    const ctx = this.ctx, t = ctx.currentTime, G = this._G;
    const buf = st.buffers[E.file];
    const out = G(0, this._engIn);
    const loadBus = G(1), coastBus = G(1);
    const gLoad = G(0, out), gDer = G(0, out), gCoast = G(0, out);
    loadBus.connect(gLoad);
    const derLP = this._F('lowpass', 1200, 0.5, gDer);
    loadBus.connect(derLP);
    coastBus.connect(gCoast);
    const slice = (key, bus) => {
      const m = E.seg[key];
      const g = G(0, bus);
      const src = this._loopSource(null, null, g, 1, t, true, { buf, s: m.s + st.shift[E.file], d: m.d });
      return { f: m.f, g, src, w: 0 };
    };
    const load = [slice(E.idle, loadBus), ...E.load.map((k) => slice(k, loadBus))];
    const coast = E.coast.map((k) => slice(k, coastBus));
    const fIdle = load[0].f, fTop = load[load.length - 1].f * C.top;
    return {
      name, out, gLoad, gDer, gCoast, derLP, load, coast, fIdle, fTop, C,
      wl: new Float64Array(load.length), wc: new Float64Array(coast.length),
      cLo: coast.length ? coast[0].f : 0, cHi: coast.length ? coast[coast.length - 1].f : 0,
    };
  }

  _killVoice(v, t) {
    hold(v.out.gain, t);
    v.out.gain.setTargetAtTime(0, t, 0.02);
    for (const s of [...v.load, ...v.coast]) {
      s.src.stop(t + 0.25);
      s.src.onended = () => { s.src.disconnect(); s.g.disconnect(); };
    }
    for (const n of [v.gLoad, v.gDer, v.gCoast]) this._last.delete(n.gain);
  }

  // Switch engines. While driving the old voice fades out under the new one (no click).
  _setVoice(name, instant) {
    this._engName = name;
    if (!this._smp || !this.ctx) return;
    const t = this.ctx.currentTime;
    const old = this._voice;
    const st = this._smp, E = st.manifest.engines[name];
    if (!E || !st.buffers[E.file]) {
      // Not fetched yet: silent until it arrives (_arrived), never the old car's engine.
      if (old) { this._killVoice(old, t); this._voice = null; }
      if (E) fetchFile(st, E.file);
      return;
    }
    const v = this._makeVoice(name);
    this._voice = v;
    if (old) this._killVoice(old, t);
    if (instant || !this._gateOpen || this._offline && !old) v.out.gain.setValueAtTime(1, t);
    else v.out.gain.setTargetAtTime(1, t, 0.03);
  }

  // Equal-power crossfade between the two loops either side of F (log frequency).
  static _weights(slices, F, out) {
    const n = slices.length;
    out.fill(0);
    if (!n) return;
    if (F <= slices[0].f) { out[0] = 1; return; }
    if (F >= slices[n - 1].f) { out[n - 1] = 1; return; }
    let k = 0;
    while (k < n - 2 && F >= slices[k + 1].f) k++;
    const x = Math.log(F / slices[k].f) / Math.log(slices[k + 1].f / slices[k].f);
    const y = clamp((x - 0.2) / 0.6, 0, 1);
    out[k] = Math.cos(y * HALF_PI);
    out[k + 1] = Math.sin(y * HALF_PI);
  }

  _engineFrame(v, rpm, L, now) {
    const u = clamp((rpm - 0.12) / 0.88, 0, 1.12);
    // rev flares: ignition catch and downshift blips
    let blip = 0;
    const bt = now - this._blipT;
    if (bt >= 0 && bt < 1.5) blip = this._blipA * (bt < 0.09 ? bt / 0.09 : Math.exp(-(bt - 0.09) / 0.22));
    const F = v.fIdle + (v.fTop - v.fIdle) * clamp(u + blip, 0, 1.15);
    this._ridge = F;

    GameAudio._weights(v.load, F, v.wl);
    for (let i = 0; i < v.load.length; i++) {
      const s = v.load[i], w = v.wl[i];
      if (w > 0 || s.w > 0) this._tgt(s.src.playbackRate, clamp(F / s.f, 0.25, 4), 0.02);
      this._tgt(s.g.gain, w, 0.035);
      s.w = w;
    }
    // real coast loops cover [cLo, cHi]; outside it the low-passed load loops stand in
    let cover = 0;
    if (v.coast.length) {
      const lo = Math.log(F / (v.cLo / 1.1)), hi = Math.log((v.cHi * 1.12) / F);
      cover = clamp(1 + Math.min(lo, hi) / 0.18, 0, 1);
      GameAudio._weights(v.coast, F, v.wc);
      for (let i = 0; i < v.coast.length; i++) {
        const s = v.coast[i], w = v.wc[i] * (cover > 0 ? 1 : 0);
        if (w > 0 || s.w > 0) this._tgt(s.src.playbackRate, clamp(F / s.f, 0.25, 4), 0.02);
        this._tgt(s.g.gain, w, 0.035);
        s.w = w;
      }
    }
    const on = Math.sin(L * HALF_PI), off = Math.cos(L * HALF_PI);
    this._tgt(v.gLoad.gain, on, 0.03);
    this._tgt(v.gCoast.gain, off * cover * 0.62, 0.04);
    // at idle the stand-in is the idle itself, so it keeps full level
    this._tgt(v.gDer.gain, off * (1 - cover) * (0.55 + 0.45 * (1 - smoothstep(0.02, 0.3, u))), 0.04);
    // at idle the stand-in is barely filtered; with revs it closes down to a burble
    this._tgt(v.derLP.frequency, 900 + 5200 * (1 - smoothstep(0.02, 0.35, u)), 0.05);
    return u;
  }

  /* ------------------------------------------------------- per frame */

  // Close the drive and weather gates when the game stops calling update() (menus, garage).
  _watch() {
    const ctx = this.ctx;
    if (!ctx || this._paused) return;
    const now = ctx.currentTime;
    if (now - this._lastUpdate <= 0.4) return;
    if (this._doorSet) this.door(0);           // the run stopped with the door still going up
    if (this._siren) this.siren(0);            // and the sirens with it
    if (this._wails) for (const k of Object.keys(this._wails)) if (!(this._wails[k].tryUntil > now)) this.wail(k, null);
    if (this._horns && this._horns.other && this._horns.other.on) this.hornOther(false);
    if (this._wxOpen) {
      this._wxOpen = false;
      this._tgt(this._wxGate.gain, 0, 0.12);
      // a roll still due or still sounding would come back mid-roll when the road returns
      for (const s of this._rolls) { try { s.stop(now + 0.6); } catch { /* not started */ } }
    }
    if (this._gateOpen && now > this._ignHold) {
      this._gateOpen = false;
      this._tgt(this._gate.gain, 0, 0.12);
      this.horn(false);
    }
  }

  update(dt, s) {
    const ctx = this.ctx;
    if (!ctx || !s || this._disposed) return;
    const now = ctx.currentTime;
    this._lastUpdate = now;
    // the weather is heard from the first frame, ignition or not
    this._wxOpen = true;
    this._tgt(this._wxGate.gain, 1, 0.12);
    if (!(dt > 0)) dt = 1 / 60;
    else if (dt > 0.1) dt = 0.1;

    const name = s.engine;
    if (name !== this._engName && CHARACTER[name] !== undefined) this._setVoice(name, false);
    else if (!this._engName) this._setVoice(this._wantEngine, true);

    const rpm = clamp(num(s.rpm, 0.12), 0, 1.15);
    const thr = clamp(num(s.throttle, 0), 0, 1);
    const spd = clamp(num(s.speed, 0), 0, 120);
    const slip = clamp(num(s.slip, 0), 0, 1);
    const scrape = clamp(num(s.scrape, 0), 0, 1);
    this._speed = spd;

    // smoothed controls
    const kUp = 1 - Math.exp(-dt / 0.05), kDn = 1 - Math.exp(-dt / 0.13);
    this._load += (thr - this._load) * (thr > this._load ? kUp : kDn);
    this._tun += ((s.tunnel ? 1 : 0) - this._tun) * (1 - Math.exp(-dt / 0.25));
    this._nitro += ((s.nitro ? 1 : 0) - this._nitro) * (1 - Math.exp(-dt / (s.nitro ? 0.08 : 0.3)));
    const L = this._load, tun = this._tun, nit = this._nitro;

    // engine
    const v = this._voice;
    let u = clamp((rpm - 0.12) / 0.88, 0, 1);
    if (v) u = this._engineFrame(v, rpm, Math.max(L, 0.6 * nit), now);
    const C = CHARACTER[this._engName] || CHARACTER.v8;
    const level = (0.5 + 0.5 * L) * (0.62 + 0.38 * Math.min(1, u * 1.3)) * C.trim * (1 + 0.4 * nit);
    this._tgt(this._engLevel.gain, level, 0.04);
    this._tgt(this._engTone.frequency, clamp(1800 + (C.tone - 1800) * (0.25 + 0.75 * L) * (0.5 + 0.5 * Math.min(u, 1)) + 8000 * nit, 800, 18000), 0.05);

    // road, wind, tires, scrape, nitro
    const sv = spd / 100;
    const moving = Math.min(spd / 3, 1);
    this._tgt(this._roadG.gain, (0.1 + 0.9 * sv) * 0.6 * moving * (1 + 0.5 * tun), 0.08);
    this._tgt(this._roadLP.frequency, 350 + 2600 * sv, 0.1);
    if (this._road) this._tgt(this._road.playbackRate, 0.75 + 0.45 * Math.min(sv, 1.2), 0.1);
    this._tgt(this._windG.gain, sv * sv * 0.7 * (1 - 0.3 * tun), 0.1);
    if (this._wind) this._tgt(this._wind.playbackRate, 0.8 + 0.35 * Math.min(sv, 1.2), 0.1);
    const sq = smoothstep(0.12, 0.8, slip) * clamp(spd / 10, 0, 1);
    const sk = smoothstep(0.45, 1, slip) * clamp(spd / 10, 0, 1);
    this._tgt(this._squealG.gain, sq * 0.75, 0.04);
    this._tgt(this._skidG.gain, sk * 0.5, 0.05);
    if (this._squeal) this._tgt(this._squeal.playbackRate, 0.86 + 0.18 * slip + 0.0015 * spd, 0.06);
    if (this._skid) this._tgt(this._skid.playbackRate, 0.9 + 0.15 * slip, 0.06);
    const sc = scrape * clamp(spd / 8, 0, 1);
    this._tgt(this._scrapeG.gain, sc * 0.9, 0.03);
    if (this._scrape) this._tgt(this._scrape.playbackRate, 0.8 + 0.006 * spd, 0.08);
    this._tgt(this._hissG.gain, nit * 0.75, 0.05);

    // tunnel
    this._tgt(this._boxy.gain, 4 * tun, 0.1);
    this._tgt(this._revDrive.gain, 0.25 * tun, 0.1);
    this._tgt(this._revSfx.gain, 0.35 * tun, 0.1);

    // open the gate, unless ignition is still cranking
    if (now >= this._ignCatch) {
      this._gateOpen = true;
      this._tgt(this._gate.gain, 1, 0.04);
    }
  }

  /* ---------------------------------------------------------- weather */

  /**
   * Called every frame on the road. rain 0..1: how hard it rains; wet 0..1: how
   * wet the road is; covered: in a tunnel. Only sets targets (no allocation);
   * harmless before the samples load or while the context is suspended. The
   * beds are heard only while update() runs, like every driving sound.
   */
  setWeather(rain, wet, covered) {
    if (!this.ctx || this._disposed) return;
    const r = clamp(num(rain, 0), 0, 1), w = clamp(num(wet, 0), 0, 1), cov = covered ? 1 : 0;
    this._wet = w;
    const sv = Math.min(this._speed / 100, 1.2);
    // Light drops first; the roof fills in; a downpour drums and washes over them.
    // Heavy rain (0.9) at a standstill is about 6.5 dB (K-weighted) over the idling
    // engine, light rain (0.3) about level with it, a first spit (0.05) 11 dB under.
    // Measured offline (render of this graph), 2026-11-16.
    const b = this._beds, tc = 0.3;
    this._tgt(b[0].gain, 0.34 * Math.pow(Math.min(r / 0.2, 1), 0.7) * (1 - 0.45 * smoothstep(0.3, 1, r)), tc);
    this._tgt(b[1].gain, 0.47 * smoothstep(0.05, 0.45, r) * (1 - 0.27 * smoothstep(0.6, 1, r)), tc);
    this._tgt(b[2].gain, 0.62 * smoothstep(0.3, 1, r), tc);
    this._tgt(b[3].gain, 0.48 * smoothstep(0.2, 1, r) * (1 + 0.3 * sv), tc);
    // As speed builds the rain gives way to the engine, road and wind: about 8 dB
    // down by highway speed in the open, less in a tunnel, where there is little left.
    this._tgt(this._rainBus.gain, 1 - (0.62 - 0.25 * cov) * smoothstep(3, 32, this._speed), 0.25);
    // into a tunnel the rain stops in a moment; out of it, it is back within a second
    this._tgt(this._rainSky.gain, 1 - cov, cov ? 0.12 : 0.3);
    this._tgt(this._rainTun.gain, 0.2 * cov, cov ? 0.3 : 0.15);
    this._tgt(this._rainTunRev.gain, 0.35 * cov, cov ? 0.3 : 0.15);
    // Spray off the tires: nothing at a standstill, a steady hiss at highway speed.
    // It takes over from part of the dry road roar rather than piling on top of it:
    // road roar plus spray on a soaked road is about 3 dB louder than the dry roar.
    const go = clamp(this._speed / 32, 0, 1.15);
    this._tgt(this._wetG.gain, 0.19 * Math.pow(w, 0.8) * go * Math.sqrt(go) * (1 - 0.7 * cov), 0.1);
    if (this._wetSrc) this._tgt(this._wetSrc.playbackRate, 0.8 + 0.3 * sv, 0.1);
    this._tgt(this._roadDry.gain, 1 - 0.4 * w * (1 - cov), 0.2);
  }

  /**
   * Tyres on the rumble strip. k 0..1: how much of the car is on it (0.5 one
   * side's wheels, 1 both). The grooves are 0.3 m apart, so the buzz runs at
   * speed / 0.3 Hz: about 100 Hz at highway speed. Silent at a standstill.
   */
  setRumble(k) {
    if (!this.ctx || this._disposed || !this._stripOsc) return;
    const on = clamp(num(k, 0), 0, 1), sp = this._speed || 0;
    this._tgt(this._stripOsc.frequency, clamp(sp / 0.3, 8, 190), 0.03);
    this._tgt(this._stripG.gain, 0.2 * on * smoothstep(1.5, 9, sp), on ? 0.02 : 0.05);
  }

  /** Thunder after a lightning flash, `delaySeconds` later. Longer delay: farther, quieter and duller. */
  thunder(delaySeconds) {
    if (!this.ctx || this._disposed || !this._smp) return;
    const key = this._pick('thunder', 'thunder');
    if (!key) return;
    const d = clamp(num(delaySeconds, 1.5), 0, 15);
    const near = Math.exp(-d / 2.2);                       // 0.5 s: 0.8, 2 s: 0.4, 3.5 s: 0.2
    const t = this.ctx.currentTime + 0.01 + d;
    // duller with distance: 8 kHz overhead, 4 kHz at 0.5 s, 1 kHz at 2 s, 500 Hz at 3.5 s
    const lp = this._F('lowpass', 250 * Math.pow(32, near), 0.5, this._thunderIn);
    const rate = (0.97 + Math.random() * 0.06) * (1 - 0.012 * Math.min(d, 6));
    const sh = this._shot('thunder', key, lp, { when: t, rate, gain: 0 });
    if (!sh) { lp.disconnect(); return; }
    // far away the crack is gone and the roll swells in
    const g = sh.g.gain, peak = 0.32 + 0.68 * near;
    g.setValueAtTime(0, t);
    g.linearRampToValueAtTime(peak, t + 0.01 + 0.18 * Math.min(d, 6));
    this._rolls.add(sh.s);
    sh.s.onended = () => { this._rolls.delete(sh.s); sh.s.disconnect(); sh.g.disconnect(); lp.disconnect(); };
  }

  /* ---------------------------------------------------- the garage door */

  /**
   * The roller door of the garage a free drive starts in (entry.js) going up: `time`
   * seconds of travel, `from` (0..1) of that time already gone (resuming after a pause),
   * then a clunk at the top. door(0) stops it (pause, photo mode, the end of the run).
   *
   * Synthesized, the only sound here that is (the sound sets have no door or roller
   * shutter): the motor is a sawtooth through a low-pass with a faint gear whine over it,
   * spinning up at the start and running down at the top; the curtain is filtered noise
   * (a low rumble as it coils, a hiss in the guides) that follows the door's speed, and a
   * tick of noise through two band-passes (the steel's ring and a duller knock) each time
   * one of its slats rolls onto the drum, more often as the door speeds up; at the top a
   * thud, a short metallic ring, the curtain settling and the brake's click. Two short
   * delays stand for the garage's walls. Into the sfx bus, so it follows the volume
   * setting and the mute like every other sound. Needs no samples.
   */
  door(time, from = 0) {
    if (!this.ctx || this._disposed) return;
    const ctx = this.ctx, now = ctx.currentTime;
    if (this._doorSet) {
      const old = this._doorSet;
      this._doorSet = null;
      hold(old.out.gain, now);
      old.out.gain.setTargetAtTime(0, now, 0.015);
      for (const s of old.src) { try { s.stop(now + 0.12); } catch { /* not started */ } }
    }
    const T = num(time, 0), k0 = clamp(num(from, 0), 0, 1);
    if (!(T > 0) || k0 >= 1) return;
    const G = this._G, F = this._F;
    if (!this._noiseBuf || this._noiseBuf.sampleRate !== ctx.sampleRate) {
      const n = Math.floor(ctx.sampleRate * 2), b = ctx.createBuffer(1, n, ctx.sampleRate), d = b.getChannelData(0), r = rng32(4242);
      for (let i = 0; i < n; i++) d[i] = r() * 2 - 1;
      this._noiseBuf = b;
    }
    const r = rng32((Math.random() * 1e9) | 0);
    const t0 = now + 0.01, left = (1 - k0) * T, tTop = t0 + left, tEnd = tTop + 0.9;
    // the door's travel as entry.js moves it: smooth(k) * 0.97 + 0.03 k over k = 0..1
    const pos = (k) => k * k * (3 - 2 * k) * 0.97 + 0.03 * k;
    const vel = (k) => (6 * k * (1 - k) * 0.97 + 0.03) / 1.485;          // 0..1 of its top speed
    const at = (k) => t0 + (k - k0) * T;
    const src = [], nodes = [];
    const noise = (when, off) => {
      const s = ctx.createBufferSource(); s.buffer = this._noiseBuf; s.loop = true;
      s.start(when, off !== undefined ? off : r() * 1.5); s.stop(tEnd); src.push(s); return s;
    };
    const keep = (...n) => { nodes.push(...n); return n[0]; };

    const out = keep(G(DOOR_LEVEL, this._sfx));
    // the room: two early reflections off the blockwork, dulled
    for (const [dt, g] of [[0.013, 0.22], [0.029, 0.14]]) {
      const dl = keep(ctx.createDelay(0.1)); dl.delayTime.value = dt;
      const lp = keep(F('lowpass', 2600, 0.7, keep(G(g, this._sfx))));
      dl.connect(lp); out.connect(dl);
    }

    // speed of the curtain, sampled over the travel (for the rumble and the guides' hiss)
    const N = 48, curve = new Float32Array(N), hiss = new Float32Array(N);
    for (let i = 0; i < N; i++) { const s = vel(k0 + (1 - k0) * i / (N - 1)); curve[i] = 0.24 * Math.pow(s, 0.7); hiss[i] = 0.06 * s; }
    curve[N - 1] = hiss[N - 1] = 0;
    const rumG = keep(G(0, keep(F('lowpass', 260, 0.7, out))));
    noise(t0).connect(rumG);
    rumG.gain.setValueCurveAtTime(curve, t0, left);
    const hisG = keep(G(0, keep(F('bandpass', 1500, 0.9, out))));
    noise(t0).connect(hisG);
    hisG.gain.setValueCurveAtTime(hiss, t0, left);

    // the motor: spins up (unless resumed mid-travel), pulls a little harder at speed, runs down at the top
    const fm = 50, mot = ctx.createOscillator(), whine = ctx.createOscillator();
    mot.type = 'sawtooth'; whine.type = 'triangle';
    for (const [f, x] of [[mot.frequency, 1], [whine.frequency, 7.5]]) {      // (the gear whine at 7.5 times the motor)
      f.setValueAtTime(fm * x * (k0 > 0 ? 1 : 0.55), t0);
      f.setTargetAtTime(fm * x, t0, 0.09);
      f.setTargetAtTime(fm * x * 0.45, tTop, 0.12);
    }
    const motG = keep(G(0, keep(F('lowpass', 360, 0.8, out))));
    const whiG = keep(G(0, keep(F('bandpass', 380, 5, out))));
    mot.connect(motG); whine.connect(whiG);
    for (const [g, peak] of [[motG.gain, 0.2], [whiG.gain, 0.05]]) {
      g.setValueAtTime(0, t0);
      g.setTargetAtTime(peak, t0, 0.05);
      g.setTargetAtTime(0, tTop + 0.02, 0.1);
    }
    for (const o of [mot, whine]) { o.start(t0); o.stop(tEnd); src.push(o); }

    // the slats: one tick each as it rolls onto the drum, and a softer one from the far guide
    const tickG = keep(G(0));
    tickG.connect(keep(F('bandpass', 2800, 1.1, keep(G(0.9, out)))));
    tickG.connect(keep(F('bandpass', 720, 2.2, keep(G(0.75, out)))));
    noise(t0).connect(tickG);
    const ticks = [];
    const inv = (p) => { let a = 0, b = 1; for (let j = 0; j < 30; j++) { const c = (a + b) / 2; if (pos(c) < p) a = c; else b = c; } return (a + b) / 2; };
    let prevK = null;
    for (let i = Math.ceil(pos(k0) * DOOR_SLATS); i <= DOOR_SLATS; i++) {
      const k = inv(i / DOOR_SLATS);
      if (k < k0) continue;
      const amp = (0.5 + 0.5 * r()) * (0.45 + 0.55 * Math.sqrt(vel(k)));
      ticks.push([at(k) + (r() - 0.5) * 0.003, amp, 0.009 + 0.006 * r()]);
      if (prevK !== null) ticks.push([at(prevK + (k - prevK) * 0.38), amp * 0.45, 0.007]);
      prevK = k;
    }
    // the curtain settling against the stops after the clunk
    for (const [d, a] of [[0.06, 0.55], [0.13, 0.3], [0.22, 0.16]]) ticks.push([tTop + d, a, 0.012]);
    ticks.sort((p, q) => p[0] - q[0]);
    let last = -1, lastA = 0, lastTc = 0.01;
    const g = tickG.gain;
    g.setValueAtTime(0, t0);
    for (const [t, a, tc] of ticks) {
      if (t < t0 || t < last + 0.004) continue;
      const cur = last < 0 ? 0 : lastA * Math.exp(-(t - last - 0.0015) / lastTc);
      g.setValueAtTime(cur, t);
      g.linearRampToValueAtTime(a, t + 0.0015);
      g.setTargetAtTime(0, t + 0.0015, tc);
      last = t; lastA = a; lastTc = tc;
    }

    // the clunk at the top: a thud, the bottom rail's knock, a short ring of the steel
    const thud = ctx.createOscillator(); thud.type = 'sine';
    thud.frequency.setValueAtTime(74, tTop);
    thud.frequency.exponentialRampToValueAtTime(42, tTop + 0.16);
    const thG = keep(G(0, out));
    thud.connect(thG);
    thG.gain.setValueAtTime(0, tTop);
    thG.gain.linearRampToValueAtTime(0.75, tTop + 0.004);
    thG.gain.setTargetAtTime(0, tTop + 0.004, 0.07);
    thud.start(tTop); thud.stop(tEnd); src.push(thud);
    const knG = keep(G(0, keep(F('lowpass', 750, 0.8, out))));
    noise(tTop).connect(knG);
    knG.gain.setValueAtTime(0, tTop);
    knG.gain.linearRampToValueAtTime(0.9, tTop + 0.002);
    knG.gain.setTargetAtTime(0, tTop + 0.002, 0.028);
    for (const [f, a, tc] of [[1180, 0.05, 0.09], [2730, 0.03, 0.06], [4310, 0.015, 0.04]]) {
      const o = ctx.createOscillator(); o.frequency.value = f;
      const og = keep(G(0, out));
      o.connect(og);
      og.gain.setValueAtTime(0, tTop);
      og.gain.linearRampToValueAtTime(a, tTop + 0.002);
      og.gain.setTargetAtTime(0, tTop + 0.002, tc);
      o.start(tTop); o.stop(tEnd); src.push(o);
    }
    // the brake drops in
    const clG = keep(G(0, keep(F('highpass', 2500, 0.7, out))));
    noise(tTop).connect(clG);
    const tc = tTop + 0.11;
    clG.gain.setValueAtTime(0, tc);
    clG.gain.linearRampToValueAtTime(0.35, tc + 0.001);
    clG.gain.setTargetAtTime(0, tc + 0.001, 0.004);

    const set = { out, src };
    this._doorSet = set;
    src[0].onended = () => {
      if (this._doorSet === set) this._doorSet = null;
      for (const s of src) { try { s.disconnect(); } catch { /* gone */ } }
      for (const n of nodes) { try { n.disconnect(); } catch { /* gone */ } }
    };
  }

  /* -------------------------------------------------------- one-shots */

  /** Police sirens (the Steal the Heat modes, heatmode.js), synthesized like the door: a
   *  wail that sweeps 650 to 1450 Hz, quickening to a yelp as `level` (0..1, nearness)
   *  rises; 0 silences it. Built on first use; through the sfx bus, so volume and mute apply. */
  siren(level) {
    const ctx = this.ctx;
    if (!ctx || this._disposed || !this._sfx) return;
    const on = clamp(num(level, 0), 0, 1);
    if (!this._siren) {
      if (on <= 0) return;
      const G = this._G, F = this._F;
      const out = G(0, this._sfx);
      const lp = F('lowpass', 2600, 0.7, out);
      const bp = F('peaking', 1100, 1.2, lp); bp.gain.value = 5;
      const osc = ctx.createOscillator(); osc.type = 'sawtooth'; osc.frequency.value = 900;
      const osc2 = ctx.createOscillator(); osc2.type = 'square'; osc2.frequency.value = 900;
      const g2 = G(0.25, bp); osc2.connect(g2); osc.connect(bp);
      const lfo = ctx.createOscillator(); lfo.type = 'triangle'; lfo.frequency.value = 0.33;
      const depth = G(400, null); lfo.connect(depth); depth.connect(osc.frequency); depth.connect(osc2.frequency);
      osc.start(); osc2.start(); lfo.start();
      this._siren = { out, osc, osc2, lfo };
    }
    const S = this._siren;
    this._tgt(S.out.gain, 0.11 * on * on + (on > 0 ? 0.02 : 0), 0.15);
    this._tgt(S.lfo.frequency, 0.3 + 3.2 * smoothstep(0.55, 0.9, on), 0.3);
    this._tgt(S.osc.frequency, 1050, 0.05); this._tgt(S.osc2.frequency, 1052, 0.05);
  }

  /** The player's horn. id: the one bought in Customise (parts.js 'horn'), or none for the one the
   *  car came with (drive.mp3's loop). */
  horn(on, id = null) {
    if (!this.ctx) return;
    const g = this._hornG.gain, t = this.ctx.currentTime, stock = !id || !this._seg('horns', id);
    hold(g, t);
    g.setTargetAtTime(on && stock && this._smp ? HORN_LEVEL : 0, t, on ? 0.01 : 0.035);
    if (!this._horns && !(on && !stock)) return;
    this._blow(this._hornVoice('mine'), stock ? null : id, on && !stock, 1);
  }

  /** The nearest other player's horn: id as horn(), level 0..1 for how near (0: out of earshot). */
  hornOther(on, id = null, level = 0) {
    if (!this.ctx || (!on && !this._horns)) return;
    this._blow(this._hornVoice('other'), id && this._seg('horns', id) ? id : null, !!on && level > 0, clamp(num(level, 0), 0, 1));
  }

  /** Customise: hear a horn for a moment (TRY_HORN s; one that plays through, all of it). */
  tryHorn(id) {
    if (!this.ctx || this._disposed) return;
    const v = this._hornVoice('mine');
    this._blow(v, null, false, 1);
    v.on = false;
    this._blow(v, id && this._seg('horns', id) ? id : null, true, 1);
    clearTimeout(v.tryT);
    v.tryT = setTimeout(() => { if (this.ctx) this._blow(v, v.id, false, 1); }, TRY_HORN * 1000);
  }

  // One car's horn: a gain into the sfx bus (with a low-pass, for distance), and what is playing.
  _hornVoice(key) {
    if (!this._horns) this._horns = {};
    let v = this._horns[key];
    if (!v) {
      const lp = this._F('lowpass', 12000, 0.5, this._sfx);
      v = this._horns[key] = { lp, g: this._G(0, lp), src: null, id: undefined, on: false, over: 0, level: 0, tryT: 0 };
    }
    return v;
  }

  // Press, hold or let go of a horn voice. id: a horn of horns.mp3, or null for drive.mp3's. A held
  // horn loops while it is down; a short one (parts.js short) plays through once, however soon it is let go.
  _blow(v, id, on, level) {
    const ctx = this.ctx, t = ctx.currentTime;
    const which = on ? id : v.id, item = which ? HORN_ITEMS.get(which) : null, short = !!(item && item.short);
    const peak = (id ? HORNS_LEVEL : HORN_LEVEL) * level;
    if (on && (!v.on || v.id !== id)) {
      if (v.src) { const old = v.src; try { old.stop(t + 0.03); } catch { /* not started */ } }
      v.src = null;
      const seg = id ? this._seg('horns', id) : this._seg('drive', 'horn');
      if (seg) {
        const s = ctx.createBufferSource();
        s.buffer = seg.buf;
        if (!short) { s.loop = true; s.loopStart = seg.s; s.loopEnd = seg.s + seg.d; }
        s.connect(v.g);
        s.start(t, seg.s, short ? seg.d : undefined);
        s.onended = () => { try { s.disconnect(); } catch { /* gone */ } if (v.src === s) v.src = null; };
        v.src = s;
        v.over = short ? t + seg.d : t;
        hold(v.g.gain, t);
        v.g.gain.setValueAtTime(0, t);
        v.g.gain.linearRampToValueAtTime(peak, t + 0.012);
        v.level = peak;
      }
      v.id = id;
    } else if (on && Math.abs(v.level - peak) > 0.004) {
      hold(v.g.gain, t); v.g.gain.setTargetAtTime(peak, t, 0.05); v.level = peak;
    } else if (!on && v.on && v.src && !(short && t < v.over)) {
      hold(v.g.gain, t); v.g.gain.setTargetAtTime(0, t, 0.035);
      try { v.src.stop(t + 0.3); } catch { /* not started */ }
      v.src = null;
    }
    this._tgt(v.lp.frequency, 1400 + 10600 * level * level, 0.08);       // further off, duller
    v.on = on;
  }

  /** The player's siren (parts.js 'siren'), or the nearest other player's: id null for off. level 0..1. */
  wail(key, id, level = 1) {
    if (!this.ctx || this._disposed || !this._sfx) return;
    const p = id ? SIRENS[SIREN_SOUND.get(id)] : null, on = p ? clamp(num(level, 0), 0, 1) : 0;
    let w = this._wails && this._wails[key];
    if (!w) {
      if (!on) return;
      if (!this._wails) this._wails = {};
      const ctx = this.ctx, G = this._G, F = this._F;
      const out = G(0, this._sfx);
      const lp = F('lowpass', 2600, 0.7, out);
      const bp = F('peaking', 1100, 1.2, lp); bp.gain.value = 5;
      const osc = ctx.createOscillator(); osc.type = 'sawtooth'; osc.frequency.value = 900;
      const osc2 = ctx.createOscillator(); osc2.type = 'square'; osc2.frequency.value = 900;
      const g2 = G(0.25, bp); osc2.connect(g2); osc.connect(bp);
      const lfo = ctx.createOscillator(); lfo.type = 'triangle'; lfo.frequency.value = 0.33;
      const depth = G(400, null); lfo.connect(depth); depth.connect(osc.frequency); depth.connect(osc2.frequency);
      osc.start(); osc2.start(); lfo.start();
      w = this._wails[key] = { out, lp, osc, osc2, lfo, depth, sound: '', tryUntil: 0 };
    }
    if (p && w.sound !== p.id) {
      // a new sound: its sweep, from the start of it
      w.sound = p.id;
      const t = this.ctx.currentTime;
      w.lfo.type = p.lfo; w.lfo.frequency.setValueAtTime(p.rate, t);
      w.depth.gain.setValueAtTime(p.depth, t);
      for (const o of [w.osc, w.osc2]) o.frequency.setValueAtTime(p.f, t);
      this._last.delete(w.lfo.frequency); this._last.delete(w.depth.gain); this._last.delete(w.osc.frequency); this._last.delete(w.osc2.frequency);
    }
    this._tgt(w.out.gain, WAIL_LEVEL * on * (key === 'other' ? on : 1), 0.12);
    this._tgt(w.lp.frequency, 900 + 1700 * (key === 'other' ? on : 1), 0.12);
  }

  /** Customise: hear a siren for a moment. */
  trySiren(id, seconds = 2.4) {
    if (!this.ctx || this._disposed) return;
    this.wail('mine', id, 1);
    const w = this._wails && this._wails.mine;
    if (!w) return;
    w.tryUntil = this.ctx.currentTime + seconds;
    clearTimeout(w.tryT);
    w.tryT = setTimeout(() => { if (this.ctx && this._wails) this.wail('mine', null); }, seconds * 1000);
  }

  play(name, opts) {
    if (!this.ctx || this._disposed || !this._smp) return;
    const o = opts || {};
    switch (name) {
      case 'pass': return this._pass(o);
      case 'crash': return this._crash(o);
      case 'bump': return this._bump(o);
      case 'prop': return this._prop();
      case 'event': return this._event();
      case 'tier': return this._tier(o);
      case 'bank': return this._bank(o);
      case 'lost': return this._uiShot('j_down', { gain: 0.9 });
      case 'shift': return this._shift(o);
      case 'ui': return this._uiSound(o);
      case 'ignition': return this._ignition();
      case 'nitro': return this._shot('drive', 'nitro', this._sfx, { gain: 0.7 });
      case 'levelup': return this._levelup();
      case 'crate': return this._crate(o);
      case 'countdown': return this._countdown(o);
      case 'challenge': return this._challenge();
    }
  }

  _uiShot(key, o) { return this._shot('ui', key, this._ui, o); }

  _pass(o) {
    const ctx = this.ctx, t = ctx.currentTime + 0.004;
    const side = clamp(num(o.side, 0), -1, 1);
    const close = clamp(num(o.closeness, 0.5), 0, 1);
    const spd = clamp(num(o.speed, this._speed), 0, 120);
    const v = Math.min(spd / 100, 1.2);
    const loud = (0.15 + 0.85 * close * close) * (0.3 + 0.7 * Math.min(v * 1.2, 1));
    if (loud < 0.03) return;

    // voice cap: retire finished voices, then skip or steal so dense traffic never stacks up
    const vs = this._passVoices;
    for (let i = vs.length - 1; i >= 0; i--) if (vs[i].end <= t) vs.splice(i, 1);
    if (vs.length >= MAX_PASS) {
      let minLoud = Infinity;
      for (let i = 0; i < vs.length; i++) if (vs[i].loud < minLoud) minLoud = vs[i].loud;
      if (loud <= minLoud) return;
      const old = vs.shift();
      for (const og of [old.g, old.gw]) {
        if (!og) continue;
        hold(og.gain, t);
        og.gain.setTargetAtTime(0, t, 0.03);
      }
    }

    const key = this._pick('pass', 'pass');
    const seg = this._seg('pass', key);
    const rate = (0.9 + 0.22 * Math.min(v, 1.2)) * (0.96 + Math.random() * 0.08);
    // start a little before the recording's loudest moment, sooner when closing fast
    const lead = 0.12 + 0.2 * (1 - Math.min(v, 1));
    const off = Math.max(0, seg.m.peak - lead * rate);
    const dur = Math.min(seg.d - off, (0.55 + 0.45 * (1 - Math.min(v, 1)) + 0.35) * rate);
    const pan = ctx.createStereoPanner();
    const lp = this._F('lowpass', 1800 + 12000 * close * close, 0.6, pan);
    pan.connect(this._passBus);
    pan.pan.setValueAtTime(side * 0.35, t);
    pan.pan.linearRampToValueAtTime(side * 0.9, t + lead);
    pan.pan.linearRampToValueAtTime(side * 0.5, t + dur / rate);
    // On a wet road a recording of a car passing through spray takes over from the dry one.
    const wet = this._wet;
    const wkey = wet > 0.08 ? this._pick('weather', 'passWet') : null;
    const sw = wkey && this._seg('weather', wkey);
    const env = (gp, lvl) => {
      gp.setValueAtTime(0, t);
      gp.linearRampToValueAtTime(lvl, t + 0.03);
      gp.setValueAtTime(lvl, t + Math.max(0.05, dur / rate - 0.25));
      gp.linearRampToValueAtTime(0, t + dur / rate);
    };
    const sh = this._shot('pass', key, lp, { when: t, rate, offset: off, dur, gain: 0 });
    env(sh.g.gain, loud * (sw ? 1 - 0.6 * wet : 1));
    let shw = null;
    if (sw) {
      shw =this._shot('weather', wkey, lp, { when: t, rate, offset: Math.max(0, sw.m.peak - lead * rate), dur, gain: 0 });
      if (shw) {
        env(shw.g.gain, loud * 0.85 * wet);
        shw.s.onended = () => { shw.s.disconnect(); shw.g.disconnect(); };
      }
    }
    sh.s.onended = () => { sh.s.disconnect(); sh.g.disconnect(); lp.disconnect(); pan.disconnect(); };
    vs.push({ g: sh.g, gw: shw && shw.g, end: sh.end, loud });
    this._passBus.gain.setTargetAtTime(1 / Math.sqrt(Math.max(1, vs.length * 0.7)), t, 0.06);
  }

  _crash(o) {
    const t = this.ctx.currentTime + 0.003;
    const I = clamp(num(o.intensity, 1), 0, 1), lvl = 0.35 + 0.65 * I, sfx = this._sfx;
    const r = () => 0.94 + Math.random() * 0.12;
    this._shot('impacts', this._pick('impacts', 'crash'), sfx, { when: t, gain: lvl, rate: r() - 0.06 * (1 - I) });
    this._shot('impacts', this._pick('impacts', 'thump'), sfx, { when: t, gain: 0.8 * lvl, rate: 0.8 + 0.1 * Math.random() });
    if (I > 0.3) this._shot('impacts', this._pick('impacts', 'glass'), sfx, { when: t + 0.015, gain: 0.25 + 0.5 * (I - 0.3), rate: r() });
    const n = 1 + Math.round(I * 2);
    for (let i = 0; i < n; i++) {
      this._shot('impacts', this._pick('impacts', 'debris'), sfx, { when: t + 0.2 + Math.random() * 0.45, gain: (0.15 + 0.3 * Math.random()) * lvl, rate: r() });
    }
    // duck the engine under the impact
    const d = this._duck.gain;
    hold(d, t);
    d.setTargetAtTime(0.35, t, 0.01);
    d.setTargetAtTime(1, t + 0.25, 0.4);
  }

  _bump(o) {
    const t = this.ctx.currentTime + 0.003;
    const I = clamp(num(o.intensity, 0.5), 0, 1), lvl = (0.3 + 0.7 * I) * 0.8;
    this._shot('impacts', this._pick('impacts', 'bump'), this._sfx, { when: t, gain: lvl, rate: 0.94 + Math.random() * 0.14 });
    if (I > 0.45) this._shot('impacts', this._pick('impacts', 'thump'), this._sfx, { when: t, gain: 0.5 * lvl, rate: 0.9 + Math.random() * 0.15 });
  }

  _prop() {
    const t = this.ctx.currentTime + 0.003, sfx = this._sfx;
    this._shot('impacts', this._pick('impacts', 'prop'), sfx, { when: t, gain: 0.8, rate: 0.9 + Math.random() * 0.25 });
    // the cone tumbles away: a couple of smaller knocks
    let tt = t + 0.12 + Math.random() * 0.08, g = 0.45;
    for (let i = 0; i < 2; i++) {
      this._shot('impacts', this._pick('impacts', 'bonk'), sfx, { when: tt, gain: g, rate: 0.95 + Math.random() * 0.3 });
      tt += 0.13 + Math.random() * 0.1; g *= 0.5;
    }
  }

  // Scoring tick: each quick repeat steps up a semitone.
  _event() {
    const t = this.ctx.currentTime + 0.002;
    this._evStep = t - this._evLast < 0.9 ? Math.min(this._evStep + 1, 12) : 0;
    this._evLast = t;
    this._uiShot('pluck', { when: t, gain: 0.92, rate: Math.pow(2, this._evStep / 12) });
    this._uiShot('tick', { when: t + 0.012, gain: 0.4 });
  }

  // Multiplier stingers: the same rising phrase climbs in pitch, then bigger phrases take over.
  _tier(o) {
    const t = this.ctx.currentTime + 0.01;
    const L = clamp(Math.round(num(o.level, 1)), 1, 7);
    const st = (n) => Math.pow(2, n / 12);
    if (L <= 3) this._uiShot('j_up_s', { when: t, gain: 0.8, rate: st((L - 1) * 2) });
    else if (L <= 5) this._uiShot('j_up_m', { when: t, gain: 0.85, rate: st((L - 4) * 2) });
    else {
      this._uiShot('j_up_l', { when: t, gain: 0.9, rate: st((L - 6) * 2) });
      if (L === 7) this._uiShot('j_up_m', { when: t + 0.05, gain: 0.4, rate: st(12) });
    }
    if (L >= 4) this._uiShot('coins', { when: t + 0.02, gain: 0.25 + 0.05 * L, rate: 1 + 0.03 * L });
  }

  _bank(o) {
    const t = this.ctx.currentTime + 0.005;
    const amount = Math.max(0, num(o.amount, 0));
    this._uiShot('register', { when: t, gain: 0.85 });
    // coins, more for bigger payouts
    const coins = clamp(1 + Math.round(Math.log10(amount + 1)), 1, 6);
    for (let i = 0; i < coins; i++) {
      this._uiShot(i % 2 ? 'coins' : 'chips', { when: t + 0.12 + i * (0.07 + Math.random() * 0.05), gain: 0.35, rate: 0.95 + Math.random() * 0.15 });
    }
  }

  _levelup() {
    const t = this.ctx.currentTime + 0.01;
    this._uiShot('j_up_l', { when: t, gain: 0.95 });
    this._uiShot('ok', { when: t, gain: 0.5, rate: 1.5 });
    this._uiShot('chipsHandle', { when: t + 0.35, gain: 0.35 });
  }

  _crate(o) {
    const t = this.ctx.currentTime + 0.003;
    if (o.phase === 'reveal') {
      const r = clamp(Math.round(num(o.rarity, 0)), 0, 5);
      const key = ['ok', 'j_small', 'j_up_s', 'j_up_m', 'j_up_l', 'j_up_l'][r];
      this._uiShot(key, { when: t, gain: Math.min(1, 0.75 + 0.05 * r) });
      if (r >= 3) this._uiShot('coins', { when: t + 0.05, gain: 0.3 + 0.1 * Math.min(r - 3, 1) });
      if (r >= 4) this._uiShot('chipsHandle', { when: t + 0.3, gain: 0.4 });
      // Exotic: the fanfare again, a fifth up, on the heels of the first
      if (r === 5) this._uiShot('j_up_l', { when: t + 0.42, gain: 0.7, rate: 1.5 });
    } else {
      this._uiShot('tick', { when: t, gain: 0.8, rate: 0.95 + Math.random() * 0.1 });
      this._uiShot('chips', { when: t, gain: 0.12, rate: 1.4 + Math.random() * 0.2, dur: 0.06 });
    }
  }

  _countdown(o) {
    const t = this.ctx.currentTime + 0.003;
    if (o.go) {
      this._uiShot('tone', { when: t, gain: 0.85, rate: 2 });
      this._uiShot('tone', { when: t + 0.1, gain: 0.5, rate: 2 });
    } else this._uiShot('tone', { when: t, gain: 0.75, rate: 1 });
  }

  _challenge() {
    const t = this.ctx.currentTime + 0.005;
    this._uiShot('j_win', { when: t, gain: 0.85 });
    this._uiShot('confirm', { when: t, gain: 0.45 });
  }

  _shift(o) {
    const t = this.ctx.currentTime + 0.002, c = this._cut.gain;
    hold(c, t);
    if (o.up !== false) {
      // the engine note drops out while the clutch is in
      c.setTargetAtTime(0.25, t, 0.012);
      c.setTargetAtTime(1, t + 0.08, 0.05);
    } else {
      // throttle blip to match revs
      c.setTargetAtTime(0.55, t, 0.01);
      c.setTargetAtTime(1, t + 0.04, 0.03);
      this._blipT = t + 0.02; this._blipA = 0.12;
    }
  }

  _uiSound(o) {
    const t = this.ctx.currentTime + 0.002;
    switch (o.kind) {
      case 'move': this._uiShot('move', { when: t, gain: 0.8 }); break;
      case 'select': this._uiShot('select', { when: t, gain: 0.8 }); break;
      case 'back': this._uiShot('back', { when: t, gain: 0.8 }); break;
      case 'buy':
        this._uiShot('chips', { when: t, gain: 0.6 });
        this._uiShot('confirm', { when: t + 0.05, gain: 0.7 });
        break;
      case 'deny': this._uiShot('deny', { when: t, gain: 0.75 }); break;
    }
  }

  _ignition() {
    const ctx = this.ctx, t = ctx.currentTime + 0.01, sfx = this._sfx;
    const crank = 0.7 + Math.random() * 0.2, tc = t + crank;
    // the starter: a slice of a real crank, cut off as the engine fires
    const sh = this._shot('drive', 'crank', sfx, { when: t, offset: Math.random() * 0.3, dur: crank + 0.06, gain: 0.8 });
    if (sh) {
      sh.g.gain.setValueAtTime(0.8, tc - 0.02);
      sh.g.gain.linearRampToValueAtTime(0, tc + 0.05);
    }
    this._shot('drive', 'catch', sfx, { when: tc - 0.01, gain: 0.3, dur: 0.5 });
    // the engine catches: open the gate and flare the revs
    const gate = this._gate.gain;
    hold(gate, t);
    gate.setTargetAtTime(0, t, 0.03); // if it was already running, it stops while cranking
    gate.setTargetAtTime(1, tc, 0.015);
    this._last.delete(gate);
    this._blipT = tc; this._blipA = 0.32;
    this._gateOpen = true;
    this._ignCatch = tc;
    this._ignHold = tc + 1.2;
  }

  // The loading screen's engine start (loading.js): the starter for `crank` s from `delay` s on, cut
  // off as the engine fires, and its catch. Only the two sounds: the engine's own voice is not
  // opened, as nothing drives it in the garage. Silent (false) before the first key or click lets
  // the browser play sound, or before the drive sounds are in.
  startUp(delay = 0.3, crank = 0.3) {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running' || this._disposed || !this._smp) return false;
    const t = ctx.currentTime + Math.max(0, delay), tc = t + crank, sfx = this._sfx;
    const sh = this._shot('drive', 'crank', sfx, { when: t, offset: Math.random() * 0.3, dur: crank + 0.06, gain: 0.8 });
    if (sh) {
      sh.g.gain.setValueAtTime(0.8, tc - 0.02);
      sh.g.gain.linearRampToValueAtTime(0, tc + 0.05);
    }
    this._shot('drive', 'catch', sfx, { when: tc - 0.01, gain: 0.3, dur: 0.5 });
    return true;
  }

  dispose() {
    if (this._disposed) return;
    this._disposed = true;
    clearInterval(this._watchT);
    clearTimeout(this._suspT);
    if (this._onFile && this._smp) this._smp.arrivals.delete(this._onFile);
    const ctx = this.ctx;
    this.ctx = null;
    if (!ctx) return;
    try { this._pause.disconnect(); } catch { /* already gone */ }
    if (this._own && ctx.close) ctx.close().catch(() => {});
  }
}

GameAudio.ENGINES = ENGINE_NAMES;
