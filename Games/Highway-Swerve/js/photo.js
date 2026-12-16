// Photo mode: the run is frozen and the camera comes off its rig. The player
// orbits the car, picks a lens, an aperture and an hour of the day, and saves
// the frame as a PNG. main.js freezes the game, hands over the camera each
// frame (apply), lets this module set the lens effects (look), and does the
// saving, because that has to happen right after a frame is drawn.

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

// Apertures the player steps through: [label, depth-of-field strength]. The
// first is a small aperture: everything sharp, the effect off.
const STOPS = [['f/16', 0], ['f/8', 0.00007], ['f/4', 0.00015], ['f/2.8', 0.00026], ['f/1.8', 0.00046]];
// Filters the player cycles through: a name and a grade on top of the game's own
// (see Post.render, look.filter). The first is the game's look unchanged.
const FILTERS = [
  ['Natural', null],
  ['Vivid', { sat: 1.28, con: 1.08 }],
  ['Golden', { sat: 1.1, tint: [1.07, 1.0, 0.86], lift: [0.03, 0.018, 0.0] }],
  ['Cool', { sat: 0.92, tint: [0.92, 1.0, 1.1], lift: [0.0, 0.012, 0.03] }],
  ['Film', { sat: 0.82, con: 0.92, tint: [1.03, 1.0, 0.94], lift: [0.05, 0.045, 0.04], vignette: 0.45 }],
  ['Noir', { mono: 1, con: 1.22, vignette: 0.55 }],
];
const KEYS = `
  <div class="hs-hint">
    <kbd class="hs-key">Drag</kbd><span>Orbit</span>
    <kbd class="hs-key">Wheel</kbd><span>Distance</span>
    <kbd class="hs-key">Z</kbd><kbd class="hs-key">X</kbd><span>Lens</span>
    <kbd class="hs-key">[</kbd><kbd class="hs-key">]</kbd><span>Aperture</span>
    <kbd class="hs-key">,</kbd><kbd class="hs-key">.</kbd><span>Time</span>
    <kbd class="hs-key">G</kbd><span>Filter</span>
    <kbd class="hs-key">-</kbd><kbd class="hs-key">=</kbd><span>Exposure</span>
    <kbd class="hs-key">R</kbd><span>Rain</span>
    <kbd class="hs-key">Enter</kbd><span>Save</span>
    <kbd class="hs-key">H</kbd><span>Hide</span>
    <kbd class="hs-key">Esc</kbd><span>Back</span>
  </div>`;

export class PhotoMode {
  // onExit(): the player left. onTime(hours): the player moved the clock.
  // onRain(): the player switched the rain; returns whether it is now raining.
  constructor({ canvas, onExit, onTime, onRain }) {
    this.canvas = canvas;
    this.onExit = onExit;
    this.onTime = onTime;
    this.onRain = onRain;
    this.active = false;
    this.yaw = 2.5; this.pitch = 0.14; this.dist = 6.5; this.fov = 38; this.stop = 3;
    this.time = 12;
    this.filter = 0; this.ev = 0;     // filter index, exposure in stops
    this.filterLook = {};
    this.held = new Set();
    this.drag = null;
    this.wantSave = false;
    this.dofLook = { focus: 6, aperture: 0, maxblur: 0.012 };

    const el = document.createElement('div');
    el.className = 'hs-layer hs-photo';
    el.innerHTML = `<div class="hs-photo__frame" aria-hidden="true"></div>
      <div class="hs-photo__bar"><div class="hs-photo__read" role="status"></div>${KEYS}</div>
      <div class="hs-photo__note" role="status" aria-live="polite"></div>`;
    document.body.appendChild(el);
    this.el = el;
    this.readEl = el.querySelector('.hs-photo__read');
    this.noteEl = el.querySelector('.hs-photo__note');

    this._key = this._key.bind(this);
    this._keyUp = (e) => this.held.delete(e.code);
    this._down = (e) => { this.drag = { x: e.clientX, y: e.clientY }; };
    this._move = (e) => {
      if (!this.drag) return;
      this.yaw -= (e.clientX - this.drag.x) * 0.006;
      this.pitch = clamp(this.pitch + (e.clientY - this.drag.y) * 0.005, -0.04, 1.45);
      this.drag.x = e.clientX; this.drag.y = e.clientY;
    };
    this._up = () => { this.drag = null; };
    this._wheel = (e) => { e.preventDefault(); this.dist = clamp(this.dist * Math.exp(e.deltaY * 0.0012), 2.2, 40); };
  }

  // hours: the time of day at the moment the game froze.
  open(hours) {
    if (this.active) return;
    this.active = true;
    this.time = hours;
    this.yaw = 2.5; this.pitch = 0.14; this.dist = 6.5; this.fov = 38; this.stop = 3; this.ev = 0;
    this.held.clear(); this.drag = null; this.wantSave = false;
    this.padPrev = null;          // buttons held on the way in do not count as presses
    this.el.classList.add('hs-photo--on');
    this.el.classList.remove('hs-photo--bare');
    window.addEventListener('keydown', this._key, true);
    window.addEventListener('keyup', this._keyUp, true);
    this.canvas.addEventListener('pointerdown', this._down);
    window.addEventListener('pointermove', this._move);
    window.addEventListener('pointerup', this._up);
    this.canvas.addEventListener('wheel', this._wheel, { passive: false });
    this._read();
  }

  close() {
    if (!this.active) return;
    this.active = false;
    this.el.classList.remove('hs-photo--on');
    window.removeEventListener('keydown', this._key, true);
    window.removeEventListener('keyup', this._keyUp, true);
    this.canvas.removeEventListener('pointerdown', this._down);
    window.removeEventListener('pointermove', this._move);
    window.removeEventListener('pointerup', this._up);
    this.canvas.removeEventListener('wheel', this._wheel);
  }

  _key(e) {
    // The game turns gamepad buttons into key presses for its menus. Here the
    // pad is read directly (see _pad), so those stand-in presses are dropped.
    if (!e.isTrusted) { e.preventDefault(); e.stopPropagation(); return; }
    const c = e.code;
    let used = true;
    if (c === 'Escape' || c === 'KeyF' || c === 'KeyP') { if (!e.repeat && this.onExit) this.onExit(); }
    else if (c === 'Enter' || c === 'Space') { if (!e.repeat) this.wantSave = true; }
    else if (c === 'KeyH') { if (!e.repeat) this.el.classList.toggle('hs-photo--bare'); }
    else if (c === 'KeyG') { if (!e.repeat) this.stepFilter(e.shiftKey ? -1 : 1); }
    else if (c === 'Minus' || c === 'Equal') this.ev = clamp(this.ev + (c === 'Equal' ? 0.25 : -0.25), -2, 2);
    else if (c === 'KeyR') { if (!e.repeat && this.onRain) this.note(this.onRain() ? 'Rain' : 'Clear'); }
    else if (c === 'BracketLeft') this.stop = Math.max(0, this.stop - 1);
    else if (c === 'BracketRight') this.stop = Math.min(STOPS.length - 1, this.stop + 1);
    else if (c === 'Comma' || c === 'Period') {
      this.time = (this.time + (c === 'Period' ? 0.25 : -0.25) + 24) % 24;
      if (this.onTime) this.onTime(this.time);
    } else if (c === 'ArrowLeft' || c === 'ArrowRight' || c === 'ArrowUp' || c === 'ArrowDown' || c === 'KeyZ' || c === 'KeyX') this.held.add(c);
    else used = e.key.length === 1 || c === 'Backspace' || c === 'Tab';     // swallow the driving keys too
    if (used) { e.preventDefault(); e.stopPropagation(); }
    this._read();
  }

  _read() {
    const mm = Math.round(12 / Math.tan((this.fov * Math.PI) / 360));
    const h = Math.floor(this.time), m = Math.floor((this.time - h) * 60);
    const ev = this.ev ? `  ·  ${this.ev > 0 ? '+' : '−'}${+Math.abs(this.ev).toFixed(2)} EV` : '';
    this.readEl.textContent = `${mm} mm  ·  ${STOPS[this.stop][0]}  ·  ${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}  ·  ${FILTERS[this.filter][0]}${ev}`;
  }

  stepFilter(d) {
    this.filter = (this.filter + d + FILTERS.length) % FILTERS.length;
    this.note(FILTERS[this.filter][0]);
    this._read();
  }

  // A line of text that fades by itself ("Saved").
  note(text) {
    this.noteEl.textContent = text;
    this.noteEl.classList.remove('hs-photo__note--on');
    void this.noteEl.offsetWidth;
    this.noteEl.classList.add('hs-photo__note--on');
  }

  // True once after the player asked for a save.
  takeSave() { const w = this.wantSave; this.wantSave = false; return w; }

  // Gamepad: left stick orbits, right stick sets distance (up and down) and
  // lens (left and right), d-pad left and right move the clock, d-pad up and
  // down the aperture, bumpers step the filter, triggers set the exposure,
  // A saves, X switches the rain, Y hides the hints, B or Start goes back.
  _pad(dt) {
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    let p = null;
    for (const g of pads) if (g && g.connected && g.mapping === 'standard') { p = g; break; }
    if (!p) return;
    const dead = (v) => (Math.abs(v) > 0.14 ? v : 0);
    const ax = p.axes;
    this.yaw -= dead(ax[0] || 0) * 1.8 * dt;
    this.pitch = clamp(this.pitch - dead(ax[1] || 0) * 1.1 * dt, -0.04, 1.45);
    this.dist = clamp(this.dist * Math.exp(dead(ax[3] || 0) * 1.2 * dt), 2.2, 40);
    const lens = dead(ax[2] || 0);
    if (lens) { this.fov = clamp(this.fov * Math.exp(-lens * 0.9 * dt), 10, 78); this._read(); }
    const prev = this.padPrev || (this.padPrev = []);
    const hit = (i) => { const on = !!(p.buttons[i] && p.buttons[i].pressed), was = prev[i]; prev[i] = on; return on && was === false; };
    if (hit(0)) this.wantSave = true;
    if (hit(2) && this.onRain) this.note(this.onRain() ? 'Rain' : 'Clear');
    if (hit(3)) this.el.classList.toggle('hs-photo--bare');
    if (hit(4)) this.stepFilter(-1);
    if (hit(5)) this.stepFilter(1);
    const trig = ((p.buttons[7] && p.buttons[7].value) || 0) - ((p.buttons[6] && p.buttons[6].value) || 0);
    if (Math.abs(trig) > 0.1) { this.ev = clamp(this.ev + trig * 1.2 * dt, -2, 2); this._read(); }
    if (hit(12)) { this.stop = Math.min(STOPS.length - 1, this.stop + 1); this._read(); }
    if (hit(13)) { this.stop = Math.max(0, this.stop - 1); this._read(); }
    const step = hit(15) ? 0.25 : hit(14) ? -0.25 : 0;
    if (step) { this.time = (this.time + step + 24) % 24; if (this.onTime) this.onTime(this.time); this._read(); }
    const leave = hit(1), start = hit(9);
    if ((leave || start) && this.onExit) this.onExit();
  }

  // Place the camera. pose: the car ({ x, y, z, yaw }). dt: real seconds.
  // road (optional): the highway, so a low camera stays on the driving side of
  // its barriers instead of sinking into the concrete.
  // hold (optional, instead of road while the car is off the highway on the garage's
  // lot or ramp): { reach(x, y, z, dx, dy, dz), floor(x, z) } (main.js, Entry.photoReach
  // and photoFloor): how far the camera may stand from the car along its line of sight
  // (the walls of the garage, the lot and the ramp), and the lowest it may stand.
  apply(camera, pose, dt, road, hold) {
    this._pad(dt);
    if (!this.active) return;
    const h = this.held;
    if (h.size) {
      const turn = 1.4 * dt;
      if (h.has('ArrowLeft')) this.yaw += turn;
      if (h.has('ArrowRight')) this.yaw -= turn;
      if (h.has('ArrowUp')) this.pitch = clamp(this.pitch + turn * 0.6, -0.04, 1.45);
      if (h.has('ArrowDown')) this.pitch = clamp(this.pitch - turn * 0.6, -0.04, 1.45);
      if (h.has('KeyZ')) this.fov = clamp(this.fov * Math.exp(dt * 0.9), 10, 78);       // wider
      if (h.has('KeyX')) this.fov = clamp(this.fov * Math.exp(-dt * 0.9), 10, 78);      // longer
      if (h.has('KeyZ') || h.has('KeyX')) this._read();
    }
    const a = (pose.yaw || 0) + this.yaw;
    const tx = pose.x, ty = pose.y + 0.55, tz = pose.z;
    // Pull the camera in along its own line of sight until it is inside the walls
    // (only while it is low: from above it may look over them).
    let dist = this.dist, pitch = this.pitch;
    if (hold) {
      const reach = (p) => hold.reach(tx, ty, tz, Math.sin(a) * Math.cos(p), Math.sin(p), Math.cos(a) * Math.cos(p));
      let r = reach(pitch);
      // the car close against a wall: rather than inside the car, look down on it from over
      // its shoulder (this frame only; the player's own pitch is kept)
      while (r < Math.min(dist, 2.4) && pitch < 1.4) { pitch = Math.min(1.45, pitch + 0.12); r = reach(pitch); }
      dist = Math.min(dist, r);
    }
    const cp = Math.cos(pitch);
    if (!hold && road && road.wallOffset) {
      const limit = road.wallOffset - 0.55;
      // In a tunnel there is no "above the walls": the camera stays under the roof too.
      const roofed = !!(road.zoneAt && road.zoneAt(tz).tunnel);
      for (let i = 0; i < 12; i++) {
        const px = tx + Math.sin(a) * cp * dist, pz = tz + Math.cos(a) * cp * dist, py = ty + Math.sin(this.pitch) * dist;
        const up = py - road.height(pz), inside = Math.abs(px - road.centerX(pz)) <= limit;
        if (roofed ? (inside && up < 4.3) : (up > 1.7 || inside)) break;
        dist *= 0.82;
      }
    }
    let y = Math.max(pose.y + 0.16, ty + Math.sin(pitch) * dist);      // never under the road
    const cx = tx + Math.sin(a) * cp * dist, cz = tz + Math.cos(a) * cp * dist;
    if (hold) y = Math.max(y, hold.floor(cx, cz));                         // nor under the lot or the ramp
    camera.position.set(cx, y, cz);
    camera.up.set(0, 1, 0);
    camera.lookAt(tx, ty, tz);
    if (camera.fov !== this.fov) { camera.fov = this.fov; camera.updateProjectionMatrix(); }
    camera.updateMatrixWorld();
    this.focus = Math.hypot(camera.position.x - tx, camera.position.y - ty, camera.position.z - tz);
  }

  // Lens effects for the frozen frame: no speed blur, depth of field by the chosen aperture.
  look(look) {
    look.blur = 0; look.fringe = 0; look.drops = 0;        // a photographer wipes the lens
    const f = FILTERS[this.filter][1];
    if (f || this.ev) {
      const fl = this.filterLook;
      for (const k in fl) delete fl[k];
      if (f) Object.assign(fl, f);
      fl.expo = Math.pow(2, this.ev);
      look.filter = fl;
    }
    const ap = STOPS[this.stop][1];
    if (ap > 0) {
      // A long lens throws the background further out of focus than a wide one.
      this.dofLook.focus = this.focus || 6;
      this.dofLook.aperture = ap * clamp(38 / this.fov, 0.6, 2.4);
      look.dof = this.dofLook;
    } else look.dof = null;
  }
}
