/*
 * Highway Swerve in-car radio. Streams the station playlists listed in
 * assets/music/stations.json through two <audio> elements ("decks") so one
 * track can crossfade into the next. Nothing is fetched or created until it
 * is needed: the constructor is silent and offline, load() fetches only the
 * station list, and the first track is requested when a station first plays.
 *
 *   const radio = new Radio({ volume: 0.6 });
 *   await radio.load();          // restores the last station, does not play
 *   radio.setPlaying(true);      // while driving; false when paused or hidden
 *   radio.next();                // Off -> station 1 -> station 2 -> ... -> Off
 *   radio.duck(0.6, 1.2);        // dip 60% for 1.2 s on a crash
 *
 * Browsers may refuse play() before the first user gesture. The radio keeps
 * its place and tries again on the next setPlaying(true), setStation() or
 * user gesture. Volume and ducking use HTMLMediaElement.volume, which iOS
 * Safari ignores (the hardware buttons set the level there).
 */

const STORAGE_KEY = 'hs.radio';
const XFADE = 1.6; // seconds of overlap when one track runs into the next
const SKIP_FADE = 0.6; // when the player skips or changes station
const RESUME_FADE = 0.25; // fade-in after setPlaying(true), avoids a click
const PRELOAD_AHEAD = 20; // start buffering the next track this many seconds before the end
const TICK_MS = 30;

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const now = () => performance.now() / 1000;
const ease = (t) => t * t * (3 - 2 * t);

function shuffled(n, avoidFirst) {
  const a = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  if (n > 1 && a[0] === avoidFirst) [a[0], a[1]] = [a[1], a[0]];
  return a;
}

function storageGet() {
  try { return localStorage.getItem(STORAGE_KEY); } catch (e) { return null; }
}
function storageSet(v) {
  try { localStorage.setItem(STORAGE_KEY, v); } catch (e) { /* private mode or blocked storage */ }
}

export class Radio {
  /**
   * @param {{ volume?: number, base?: string | URL }} [opts]
   *   base: folder holding stations.json and the tracks. Defaults to
   *   ../assets/music/ relative to this module.
   */
  constructor({ volume = 0.6, base } = {}) {
    this._base = new URL(base || '../assets/music/', import.meta.url);
    this._volume = clamp(+volume || 0, 0, 1);
    this._stations = []; // [{ id, name, blurb, tracks: [{ file, title, artist, seconds }] }]
    this._station = -1; // index into _stations, -1 is off
    this._track = -1; // index into the station's tracks, -1 is none staged
    this._queue = []; // upcoming track indices for the current station
    this._allowed = true; // the game's setPlaying flag
    this._blocked = false; // the last play() was refused for lack of a user gesture
    this._errors = 0; // consecutive track failures on this station
    this._decks = null; // created on first use
    this._cur = 0; // index of the live deck
    this._duckState = null;
    this._timer = 0;
    this._listeners = new Set();
    this._disposed = false;
    this._onGesture = () => {
      if (this._blocked && this._allowed) this._resume();
    };
  }

  /** Fetches stations.json. Always resolves; on failure the radio has no stations. */
  async load() {
    try {
      const res = await fetch(new URL('stations.json', this._base));
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      this._stations = (Array.isArray(data) ? data : [])
        .filter((s) => s && s.id && Array.isArray(s.tracks) && s.tracks.length)
        .map((s) => ({
          id: String(s.id),
          name: String(s.name || s.id),
          blurb: String(s.blurb || ''),
          tracks: s.tracks.filter((t) => t && t.file).map((t) => ({
            file: String(t.file),
            title: String(t.title || t.file),
            artist: String(t.artist || ''),
            seconds: +t.seconds || 0,
          })),
        }))
        .filter((s) => s.tracks.length);
    } catch (e) {
      console.warn('[radio] could not load stations.json:', e.message);
      this._stations = [];
    }
    // Restore the last station without starting it. setPlaying(true) starts it.
    const saved = storageGet();
    const idx = this._stations.findIndex((s) => s.id === saved);
    if (idx !== this._station) {
      this._stopAll(0);
      this._station = idx;
      this._track = -1;
      this._queue = [];
      this._emit();
    }
    return this.stations;
  }

  /** Off first (id null), then every station in order. */
  get stations() {
    return [{ id: null, name: 'Off', blurb: 'Radio off' }].concat(
      this._stations.map(({ id, name, blurb }) => ({ id, name, blurb })),
    );
  }

  get current() {
    const s = this._stations[this._station];
    const t = s && s.tracks[this._track];
    return {
      station: s ? { id: s.id, name: s.name } : null,
      track: t ? { title: t.title, artist: t.artist } : null,
    };
  }

  /** True while audio is actually playing (not paused, blocked or off). */
  get playing() {
    const d = this._decks && this._decks[this._cur];
    return !!(d && d.track && !d.el.paused);
  }

  /** Position in the live track, in seconds. */
  get position() {
    const d = this._decks && this._decks[this._cur];
    if (!d || !d.track) return { time: 0, duration: 0 };
    const dur = d.el.duration;
    return { time: d.el.currentTime || 0, duration: isFinite(dur) && dur > 0 ? dur : d.track.seconds };
  }

  /** Station id, or null for off. Starts the station at a random track and plays its list in shuffled order. */
  setStation(id) {
    if (this._disposed) return this.current;
    const idx = id == null ? -1 : this._stations.findIndex((s) => s.id === String(id));
    if (id != null && idx < 0) return this.current;
    storageSet(idx < 0 ? 'off' : this._stations[idx].id);
    if (idx === this._station) {
      // Same station: keep its place, but use the call to retry a refused play().
      if (idx >= 0) this._resume();
      return this.current;
    }
    this._station = idx;
    this._errors = 0;
    if (idx < 0) {
      this._track = -1;
      this._queue = [];
      this._stopAll(SKIP_FADE);
      this._emit();
      return this.current;
    }
    const n = this._stations[idx].tracks.length;
    this._queue = shuffled(n);
    this._track = this._queue.shift();
    this._startTrack(SKIP_FADE);
    return this.current;
  }

  /** Off -> station 1 -> station 2 -> ... -> Off. */
  next() {
    if (!this._stations.length) return this.current;
    const i = this._station + 1;
    return this.setStation(i < this._stations.length ? this._stations[i].id : null);
  }

  /** Next track on the current station. */
  skip() {
    if (this._station < 0 || this._disposed) return this.current;
    this._errors = 0;
    this._advance(SKIP_FADE);
    return this.current;
  }

  setVolume(v) {
    this._volume = clamp(+v || 0, 0, 1);
    this._apply();
  }

  get volume() {
    return this._volume;
  }

  /** false pauses in place (pause menu, garage, hidden tab); true resumes or starts. */
  setPlaying(on) {
    if (this._disposed) return;
    this._allowed = !!on;
    if (this._allowed) {
      this._resume();
    } else if (this._decks) {
      for (const d of this._decks) {
        if (d.fadeTo === 0 && d.unloadAtZero) this._unload(d);
        else {
          d.fade = d.fadeTo; // finish any fade-in so the resume picks up cleanly
          d.fadeDur = 0;
          d.el.pause();
        }
      }
      this._apply();
    }
  }

  /**
   * Briefly lowers the music. amount is the depth (0 = no change, 1 = silent);
   * the dip holds for `seconds`, then eases back. Overlapping ducks keep the deeper one.
   */
  duck(amount = 0.5, seconds = 1) {
    const depth = clamp(+amount || 0, 0, 1);
    const hold = Math.max(0, +seconds || 0);
    const g = this._duckGain(); // where the level is right now; clears an expired duck
    const prev = this._duckState;
    const t = now();
    const attack = 0.08;
    const to = Math.min(1 - depth, g);
    this._duckState = {
      from: g,
      to,
      start: t,
      attack,
      holdEnd: Math.max(t + attack + hold, prev ? prev.holdEnd : 0),
      release: 0.7,
    };
    this._tickOn();
  }

  /** fn(current) whenever the station or the track changes. Returns an unsubscribe function. */
  onChange(fn) {
    if (typeof fn !== 'function') return () => {};
    this._listeners.add(fn);
    return () => this._listeners.delete(fn);
  }

  dispose() {
    if (this._disposed) return;
    this._disposed = true;
    this._stopAll(0);
    clearInterval(this._timer);
    this._timer = 0;
    this._listeners.clear();
    if (typeof window !== 'undefined') {
      window.removeEventListener('pointerdown', this._onGesture, true);
      window.removeEventListener('keydown', this._onGesture, true);
    }
    if (this._decks) {
      for (const d of this._decks) for (const [type, fn] of d.handlers) d.el.removeEventListener(type, fn);
    }
    this._decks = null;
  }

  // ---- internals ----------------------------------------------------------

  _ensureDecks() {
    if (this._decks) return this._decks;
    this._decks = [0, 1].map(() => {
      const el = new Audio();
      el.preload = 'none';
      const deck = { el, track: null, file: '', fade: 1, fadeFrom: 1, fadeTo: 1, fadeStart: 0, fadeDur: 0, unloadAtZero: false, ended: false, failed: '', handlers: [] };
      const on = (type, fn) => { el.addEventListener(type, fn); deck.handlers.push([type, fn]); };
      on('timeupdate', () => this._onTime(deck));
      on('ended', () => this._onEnded(deck));
      on('error', () => this._onError(deck));
      return deck;
    });
    if (typeof window !== 'undefined') {
      window.addEventListener('pointerdown', this._onGesture, true);
      window.addEventListener('keydown', this._onGesture, true);
    }
    return this._decks;
  }

  _url(file) {
    return new URL(file, this._base).href;
  }

  _loadDeck(deck, track, preload) {
    const url = this._url(track.file);
    deck.track = track;
    deck.ended = false;
    deck.failed = '';
    if (deck.file !== url) {
      deck.file = url;
      deck.el.preload = preload;
      deck.el.src = url;
    } else {
      deck.el.preload = preload;
      try { deck.el.currentTime = 0; } catch (e) { /* not seekable yet */ }
    }
  }

  _unload(deck) {
    deck.track = null;
    deck.file = '';
    deck.fade = deck.fadeFrom = deck.fadeTo = 1;
    deck.fadeDur = 0;
    deck.unloadAtZero = false;
    deck.el.pause();
    deck.el.removeAttribute('src');
    deck.el.preload = 'none';
    try { deck.el.load(); } catch (e) { /* ignore */ }
  }

  _fade(deck, to, dur, unloadAtZero = false) {
    deck.fadeFrom = deck.fade;
    deck.fadeTo = to;
    deck.fadeStart = now();
    deck.fadeDur = dur;
    deck.unloadAtZero = unloadAtZero;
    if (dur <= 0) {
      deck.fade = to;
      if (to === 0 && unloadAtZero) this._unload(deck);
    } else this._tickOn();
    this._apply();
  }

  _stopAll(fade) {
    if (!this._decks) return;
    for (const d of this._decks) {
      if (!d.track) continue;
      if (fade > 0 && this._allowed && !d.el.paused) this._fade(d, 0, fade, true);
      else this._unload(d);
    }
  }

  /** Puts this._track on a fresh deck, fading out whatever was live. */
  _startTrack(fade) {
    const st = this._stations[this._station];
    if (!st) return;
    const track = st.tracks[this._track];
    const decks = this._ensureDecks();
    const out = decks[this._cur];
    const inc = decks[1 - this._cur];
    if (out.track) {
      if (fade > 0 && this._allowed && !out.el.paused) this._fade(out, 0, fade, true);
      else this._unload(out);
    }
    // The incoming deck may still hold a fading track from an earlier switch.
    if (inc.track && inc.track !== track) {
      if (inc.unloadAtZero || inc.el.paused || inc.el.currentTime > 0) this._unload(inc);
    }
    this._cur = 1 - this._cur;
    // Not allowed to play yet (the garage, a pause): take the track's name, not its
    // megabytes. play() fetches it when a run starts.
    this._loadDeck(inc, track, this._allowed ? 'auto' : 'none');
    inc.fade = fade > 0 && out.track ? 0 : 1;
    inc.fadeTo = inc.fade;
    this._emit();
    if (this._allowed) {
      if (inc.fade < 1) this._fade(inc, 1, fade);
      this._play(inc);
    }
    this._apply();
  }

  _advance(fade) {
    const st = this._stations[this._station];
    if (!st) return;
    if (!this._queue.length) this._queue = shuffled(st.tracks.length, this._track);
    this._track = this._queue.shift();
    if (!this._queue.length) this._queue = shuffled(st.tracks.length, this._track);
    this._startTrack(fade);
  }

  _resume() {
    if (this._disposed || !this._allowed || this._station < 0) return;
    const deck = this._decks && this._decks[this._cur];
    if (!deck || !deck.track) {
      // A restored station, or one that gave up after errors: pick a random start.
      const st = this._stations[this._station];
      if (this._track < 0 || !deck) {
        this._queue = shuffled(st.tracks.length);
        this._track = this._queue.shift();
      }
      this._startTrack(0);
      return;
    }
    if (deck.el.paused && !deck.ended) {
      deck.el.preload = 'auto';
      deck.fade = 0;
      this._fade(deck, 1, RESUME_FADE);
      this._play(deck);
    }
  }

  _play(deck) {
    const file = deck.file;
    let p;
    try { p = deck.el.play(); } catch (e) { p = Promise.reject(e); }
    if (!p || typeof p.then !== 'function') return;
    p.then(() => {
      if (deck.file === file) this._blocked = false;
    }, (err) => {
      if (this._disposed || deck.file !== file) return;
      const name = err && err.name;
      if (name === 'NotAllowedError') {
        // No user gesture yet. Keep the place; setPlaying(true), setStation or a gesture retries.
        this._blocked = true;
      } else if (name !== 'AbortError') {
        this._onError(deck, true);
      }
    });
  }

  _onTime(deck) {
    if (!this._decks || deck !== this._decks[this._cur] || !deck.track) return;
    const dur = deck.el.duration;
    if (!isFinite(dur) || dur <= 0) return;
    if (deck.el.currentTime > 1) this._errors = 0;
    const left = dur - deck.el.currentTime;
    const other = this._decks[1 - this._cur];
    if (left < PRELOAD_AHEAD && !other.track && this._station >= 0) {
      const st = this._stations[this._station];
      if (!this._queue.length) this._queue = shuffled(st.tracks.length, this._track);
      // Buffer the next track on the idle deck so the crossfade starts on time.
      this._loadDeck(other, st.tracks[this._queue[0]], 'auto');
      other.fade = other.fadeTo = 0;
      this._apply();
    }
    if (left <= XFADE && !deck.unloadAtZero && this._allowed && !deck.el.paused) {
      this._advance(XFADE);
    }
  }

  _onEnded(deck) {
    deck.ended = true;
    if (!this._decks || deck !== this._decks[this._cur] || !deck.track) return;
    this._advance(0);
  }

  _onError(deck, fromPlay = false) {
    if (this._disposed || !this._decks || !deck.track || !deck.file) return;
    const err = deck.el.error;
    if (!err && !fromPlay) return; // a stale event from an element that was since emptied
    // A failed play() and the element's error event can both report the same load.
    if (deck.failed === deck.file) return;
    deck.failed = deck.file;
    console.warn('[radio] track failed:', deck.track.file, err ? 'code ' + err.code : '');
    if (deck !== this._decks[this._cur]) {
      this._unload(deck); // a preload failed; the advance will try it again or move on
      return;
    }
    const st = this._stations[this._station];
    this._errors++;
    if (!st || this._errors >= st.tracks.length) {
      // Every track on the station failed in a row: go quiet but stay tuned.
      this._unload(deck);
      this._track = -1;
      this._emit();
      return;
    }
    this._advance(0);
  }

  _duckGain() {
    const d = this._duckState;
    if (!d) return 1;
    const t = now();
    if (t < d.start + d.attack) return d.from + (d.to - d.from) * ease((t - d.start) / d.attack);
    if (t < d.holdEnd) return d.to;
    if (t < d.holdEnd + d.release) return d.to + (1 - d.to) * ease((t - d.holdEnd) / d.release);
    this._duckState = null;
    return 1;
  }

  _apply() {
    if (!this._decks) return;
    const g = this._volume * this._duckGain();
    for (const d of this._decks) d.el.volume = clamp(g * d.fade, 0, 1);
  }

  _tickOn() {
    if (this._timer || this._disposed) return;
    this._timer = setInterval(() => this._tick(), TICK_MS);
  }

  _tick() {
    let busy = !!this._duckState;
    if (this._decks) {
      const t = now();
      for (const d of this._decks) {
        if (d.fadeDur <= 0) continue;
        const k = clamp((t - d.fadeStart) / d.fadeDur, 0, 1);
        d.fade = d.fadeFrom + (d.fadeTo - d.fadeFrom) * k;
        if (k >= 1) {
          d.fadeDur = 0;
          if (d.fadeTo === 0 && d.unloadAtZero) this._unload(d);
        } else busy = true;
      }
    }
    this._apply();
    if (!busy && !this._duckState) {
      clearInterval(this._timer);
      this._timer = 0;
    }
  }

  _emit() {
    const cur = this.current;
    for (const fn of this._listeners) {
      try { fn(cur); } catch (e) { console.error('[radio] onChange listener failed', e); }
    }
  }
}
