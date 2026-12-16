// Where crates are opened (2026-12-11; the Roblox version's Stage.luau and Crates.luau): a turntable in
// the dark under a ring of lamps, a gantry over it with a highway sign and traffic lights, concrete walls
// with tubes of light, and the crate on the table. While the reel runs the crate shivers in the colour of
// the card under the pointer and the lights go from red to amber; at the prize they go green, the crate's
// walls fall open, a flash and confetti go up, and the prize turns quickly on the table before it slows.
//
// Only the presentation: the crate's rules, odds and saves are progress.js's, and meta.js drives this
// through main.js (onStage). Its own scene, rendered instead of the showroom's while the Crates screen
// is open; built when that opens, freed (geometry, materials, textures) when it shuts. The props are
// assets/stage/stage.glb (tools/blender/stage.py). The camera eases between three shots and never shakes.
// With reduced motion the crate does not shiver, its walls fade instead of falling, and no confetti flies.
import * as THREE from 'three';
import { modelLoader, plainFloats } from './models.js';

const URL_GLB = new URL('../assets/stage/stage.glb', import.meta.url).href;
const REDUCED = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };

// A crate's own colour, cheapest first in each line (tools/blender/prizes.py has the same).
export const CRATE_ACCENT = {
  street: '#b9c0c8', pro: '#4aa3ff', elite: '#b46bff', exotic: '#ff3fb4',
  spray: '#b9c0c8', custom: '#4aa3ff', show: '#b46bff', prism: '#ff3fb4',
};
export const STAGE = {
  top: 0.46,              // the turntable's plate, metres up
  turn: 0.32, whirl: 3.4, // radians a second: at rest, and as a prize comes out
  open: 0.95,             // seconds for a crate to come apart
  fov: 34,
};
// How it is seen. far: metres off. up: degrees. look: metres over the plate. x, y: where on the screen the
// turntable is, from -1 to 1 (the reel is at the top, the prize's card at the foot). While the reel runs the
// stage stands back and low, so the sign and its lights sit whole under the reel and the crate under them.
export const SHOTS = {
  browse: { far: 15.2, up: 8.5, look: 1.15, x: 0, y: 0.06 },
  spin: { far: 18.5, up: 7, look: 1.2, x: 0, y: -0.45 },
  prize: { far: 12.4, up: 9, look: 1.05, x: 0, y: 0.18 },
};
// The look the post pipeline draws it with (main.js post.render): the tubes of light bloom.
export const STAGE_LOOK = { blur: 0, fringe: 0, vignette: 0.3, bloom: 0.42, threshold: 2.2, exposure: 1, golden: 0, night: 0, sunAmt: 0, sharp: 0.3,
  dof: { focus: 14, aperture: 0.0002, maxblur: 0.004 } };
const LAMPS = { red: '#ff2a22', amber: '#ffb01f', green: '#2dff6a' };
// While browsing the stage is quieter, so the Crates screen's panels read over it: the tubes of light and the
// lamps by the walls dimmer, the traffic lights darker. Opening a crate brings them up.
const CALM = { tube: 1.7, glow: 5, lamp: 0.012 };
const FULL = { tube: 3.2, glow: 12, lamp: 0.04 };
const CONFETTI = ['#ff3b5c', '#ffd21f', '#2fe06a', '#38b6ff', '#b46bff', '#ffffff'];
const PIECES = 240;

// A lamp's colour: deep, since a pale one only shines white.
function deep(hex, k = 1) {
  const c = new THREE.Color(hex), hsl = {};
  c.getHSL(hsl);
  return new THREE.Color().setHSL(hsl.h, Math.min(1, hsl.s * 1.15), Math.min(0.62, hsl.l)).multiplyScalar(k);
}

// The sign's face: green with a white edge, the top line large and the second under it.
function drawSign(g, top, under, color) {
  const W = 1024, H = 302;
  g.fillStyle = color || '#0a6b3c'; g.fillRect(0, 0, W, H);
  g.strokeStyle = '#f4f4f0'; g.lineWidth = 9;
  g.beginPath(); g.roundRect ? g.roundRect(14, 14, W - 28, H - 28, 24) : g.rect(14, 14, W - 28, H - 28); g.stroke();
  g.fillStyle = '#f7f7f2'; g.textAlign = 'center'; g.textBaseline = 'alphabetic';
  g.font = '600 150px "HS Barlow Condensed", "Arial Narrow", sans-serif';
  g.fillText(String(top).toUpperCase(), W / 2, 170, W - 90);
  g.font = '500 66px "HS Barlow Condensed", "Arial Narrow", sans-serif';
  g.fillStyle = 'rgba(247,247,242,0.9)';
  g.fillText(under, W / 2, 252, W - 90);
}

export class CrateStage {
  constructor(renderer) {
    this.renderer = renderer;
    this.on = false;            // open (built or being built)
    this.ready = false;         // built: draw it
    this.camera = new THREE.PerspectiveCamera(STAGE.fov, 16 / 9, 0.1, 120);
    this.look = { ...STAGE_LOOK, dof: { ...STAGE_LOOK.dof } };
  }

  // Build it (the props are fetched each time; the browser keeps the file). env: the showroom's light, for
  // the paint and the metal. Resolves once it can be drawn, or false if it could not be built.
  open(env) {
    if (this.on) return this.loading;
    this.on = true;
    this.env = env || null;
    const visit = this.visit = (this.visit || 0) + 1;
    this.loading = new Promise((res) => modelLoader().load(URL_GLB, (gltf) => {
      if (!this.on || this.visit !== visit) { this._free(gltf.scene); res(false); return; }
      this._build(plainFloats(gltf.scene));
      this.ready = true;
      res(true);
    }, undefined, (err) => { console.warn('[stage] not loaded', err && err.message); this.on = false; res(false); }));
    return this.loading;
  }

  close() {
    if (!this.on) return;
    this.on = false; this.ready = false; this.want = null; this.pendCar = null; this.sayArgs = null;
    if (this.car) { this.car.removeFromParent(); this.car = null; }
    if (this.onCar) this.onCar(null);           // (main.js takes its car back to the showroom)
    if (this.scene) this._free(this.scene);
    for (const t of this.own || []) t.dispose();
    this.scene = null; this.table = null; this.crate = null; this.own = [];
  }

  _free(root) {
    const done = new Set();
    root.traverse((o) => {
      if (o.userData && o.userData.hsCar) return;          // a car on the table is the showroom's
      if (o.geometry && !done.has(o.geometry)) { done.add(o.geometry); o.geometry.dispose(); }
      const ms = o.material ? (Array.isArray(o.material) ? o.material : [o.material]) : [];
      for (const m of ms) {
        if (done.has(m)) continue;
        done.add(m);
        for (const k of ['map', 'emissiveMap', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap']) if (m[k] && !done.has(m[k]) && m[k] !== this.env) { done.add(m[k]); m[k].dispose(); }
        m.dispose();
      }
    });
  }

  _build(props) {
    const scene = this.scene = new THREE.Scene();
    scene.background = new THREE.Color('#06080b');
    scene.fog = new THREE.Fog('#06080b', 22, 46);
    this.own = [];
    const nodes = {};
    props.traverse((o) => { if (o.name) nodes[o.name] = nodes[o.name] || o; });
    // materials by name (tools/blender/stage.py): the lit ones made here, so they can be retinted
    const M = this.mats = {
      accent: new THREE.MeshBasicMaterial({ color: deep('#ffffff', 3.2) }),
      amber: new THREE.MeshBasicMaterial({ color: deep('#ffae1f', 2.2) }),
      strip: new THREE.MeshBasicMaterial({ color: deep('#ffffff', 2.6) }),
      skin: new THREE.MeshStandardMaterial({ color: '#4a525c', metalness: 0.65, roughness: 0.38, envMap: this.env, envMapIntensity: 0.6 }),
    };
    for (const id of ['red', 'yellow', 'green']) M[id] = new THREE.MeshStandardMaterial({ color: '#141619', roughness: 0.3, emissive: new THREE.Color(LAMPS[id === 'yellow' ? 'amber' : id]), emissiveIntensity: 0.04 });
    const cv = document.createElement('canvas'); cv.width = 1024; cv.height = 302;
    const signTex = this.signTex = new THREE.CanvasTexture(cv);
    signTex.colorSpace = THREE.SRGBColorSpace; signTex.anisotropy = 4; signTex.flipY = false;     // (glTF's texture coordinates run down)
    this.own.push(signTex);
    M.sign = new THREE.MeshBasicMaterial({ map: signTex, color: new THREE.Color(1.15, 1.15, 1.15) });
    props.traverse((o) => {
      if (!o.isMesh) return;
      o.castShadow = true; o.receiveShadow = true;
      const swap = (m) => {
        const k = m.name === 'yellow' ? 'yellow' : m.name;
        if (M[k]) { m.dispose(); return M[k]; }
        if (m.isMeshStandardMaterial && this.env && (m.metalness > 0.3 || m.name === 'asphalt')) { m.envMap = this.env; m.envMapIntensity = m.name === 'asphalt' ? 0.35 : 0.5; }
        if (m.name === 'asphalt') m.roughness = 0.34;           // wet
        if (m.emissiveIntensity > 0 && m.emissive && m.emissive.getHex() === 0) m.emissiveIntensity = 0;
        return m;
      };
      o.material = Array.isArray(o.material) ? o.material.map(swap) : swap(o.material);
    });
    for (const n of ['walls', 'floor', 'base', 'board']) if (nodes[n]) nodes[n].traverse((o) => { if (o.isMesh) o.castShadow = n === 'base'; });
    scene.add(props);
    // the plate turns: the car and the crate stand on it
    const table = this.table = new THREE.Group();
    table.position.y = STAGE.top;
    scene.add(table);
    if (nodes.top) { nodes.top.position.set(0, 0, 0); table.add(nodes.top); }
    this.crates = {};
    for (const kind of ['car', 'paint']) {
      const c = nodes['crate_' + kind];
      if (!c) continue;
      c.removeFromParent();
      c.visible = false;
      const pieces = {};
      c.traverse((o) => { const m = /^(wall_[pn][xz]|lid)/.exec(o.name); if (m && !pieces[m[1]]) pieces[m[1]] = o; });      // (the second crate's names carry a number)
      for (const p of Object.values(pieces)) { p.userData.at = p.position.clone(); p.userData.rot = p.quaternion.clone(); }
      this.crates[kind] = { root: c, pieces, height: kind === 'car' ? 1.9 : 2 };
      table.add(c);
    }
    // light: four spots from the ring's corners (the first casts the shadow), the accent's two lamps, a dim fill
    const spot = (x, y, z, color, power, angle, shadow) => {
      const l = new THREE.SpotLight(color, power, 30, angle, 0.6, 1.6);
      l.position.set(x, y, z); l.target.position.set(0, 0.8, 0);
      if (shadow) { l.castShadow = true; l.shadow.mapSize.set(1024, 1024); l.shadow.bias = -0.0004; l.shadow.normalBias = 0.02; l.shadow.camera.near = 3; l.shadow.camera.far = 24; }
      scene.add(l, l.target);
      return l;
    };
    spot(-4.5, 7.6, 8, '#fff1de', 110, 0.55, true);
    spot(7, 6.4, 5, '#dfe9ff', 60, 0.55, false);
    spot(5, 7, -7, '#ffe6c6', 80, 0.62, false);
    spot(-7, 6, -6, '#e3ecff', 55, 0.62, false);
    this.glows = [-9, 9].map((x) => { const l = new THREE.PointLight('#ffffff', 12, 22, 1.6); l.position.set(x, 3, -8); scene.add(l); return l; });
    scene.add(new THREE.HemisphereLight('#9fb4d0', '#0b0c0f', 0.25));
    this.flash = new THREE.PointLight('#ffffff', 0, 30, 1.4);
    this.flash.position.set(0, 2.2, 0);
    scene.add(this.flash);
    this._confetti();
    // state
    this.turn = 0.6; this.speed = STAGE.turn; this.shot = 'browse'; this.at = null; this.clock = 0;
    this.crate = null; this.opening = null; this.shaking = 0; this.lit = undefined; this.tintHex = null;
    this.car = null;
    this.calm = true;
    for (const l of this.glows) l.intensity = CALM.glow;
    this.light(null);
    this.tint('#ffffff');
    this.say(...(this.sayArgs || ['Crates', 'Cars and paints']));
    if (this.pendCar) { const g = this.pendCar; this.pendCar = null; this.setCar(g); }
    if (this.want) { const [fn, args] = this.want; this.want = null; this[fn](...args); }
  }

  // Confetti: one instanced mesh of small cards, flown on the CPU (PIECES of them, a matrix each a frame
  // while any is in the air, nothing otherwise).
  _confetti() {
    const geo = new THREE.PlaneGeometry(0.16, 0.09);
    const mat = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, toneMapped: true });
    const m = this.confetti = new THREE.InstancedMesh(geo, mat, PIECES);
    m.frustumCulled = false; m.count = 0;
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    const col = new THREE.Color();
    this.bits = [];
    for (let i = 0; i < PIECES; i++) {
      m.setColorAt(i, col.set(CONFETTI[i % CONFETTI.length]).multiplyScalar(1.3));
      this.bits.push({ p: new THREE.Vector3(), v: new THREE.Vector3(), q: new THREE.Quaternion(), spin: new THREE.Vector3(), life: 0 });
    }
    m.instanceColor.needsUpdate = true;
    this.scene.add(m);
    this.flying = 0;
  }

  // ------------------------------------------------------------ what main.js and meta.js say

  // What the sign says. color: of the board, or green.
  say(top, under, color) {
    this.sayArgs = [top, under, color];
    if (!this.signTex) return;
    drawSign(this.signTex.image.getContext('2d'), top || '', under || '', color);
    this.signTex.needsUpdate = true;
  }

  // The colour of the tubes of light and of the lamps by the walls.
  tint(hex) {
    if (!this.mats || hex === this.tintHex) return;
    this.tintHex = hex;
    this.mats.accent.color.copy(deep(hex, (this.calm ? CALM : FULL).tube));
    for (const l of this.glows) l.color.set(hex);
  }

  // Which traffic light is lit: 'red', 'amber', 'green' or none.
  light(id) {
    if (!this.mats || id === this.lit) return;
    this.lit = id;
    const idle = (this.calm ? CALM : FULL).lamp;
    for (const [k, m] of [['red', this.mats.red], ['amber', this.mats.yellow], ['green', this.mats.green]]) m.emissiveIntensity = k === id ? 7 : idle;
  }

  // Quiet (browsing) or full (a crate on the table).
  _calm(on) {
    if (!this.mats || this.calm === on) return;
    this.calm = on;
    for (const l of this.glows) l.intensity = (on ? CALM : FULL).glow;
    const hex = this.tintHex, lit = this.lit;
    this.tintHex = null; this.lit = undefined;
    if (hex) this.tint(hex);
    this.light(lit);
  }

  // A crate on the table in place of the car. kind: 'car' or 'paint'.
  load(kind, hex, top, under) {
    if (!this.ready) { this.want = ['load', [kind, hex, top, under]]; return; }
    for (const c of Object.values(this.crates)) c.root.visible = false;
    const c = this.crate = this.crates[kind] || this.crates.car;
    if (!c) return;
    this._mend(c);
    c.root.visible = true;
    c.root.position.set(0, 0, 0); c.root.rotation.set(0, 0, 0);
    this.mats.skin.color.copy(new THREE.Color(hex).lerp(new THREE.Color('#0d0f12'), 0.45));
    this.mats.strip.color.copy(deep(hex, 2.6));
    this.opening = null; this.shot = 'spin'; this.turn = 0.75; this.speed = STAGE.turn;
    this._calm(false);
    this.tint(hex);
    this.light('red');
    if (top) this.say(top, under);
    if (this.car) this.car.visible = false;
  }

  // The colour showing through the crate and on the tubes, and how hard it shivers (0 to 1).
  stir(hex, shaking) {
    if (!this.ready) return;
    this.mats.strip.color.copy(deep(hex, 2.6));
    this.tint(hex);
    this.shaking = REDUCED.matches ? 0 : shaking;
  }

  // It bursts. hex: the prize's rarity's colour; rarity 0 to 5.
  burst(hex, rarity, top, under) {
    if (!this.ready) { this.want = ['burst', [hex, rarity, top, under]]; return; }
    this.shaking = 0;
    this.opening = this.crate ? 0 : null;
    this.speed = REDUCED.matches ? STAGE.turn : STAGE.whirl;
    this.shot = 'prize';
    this._calm(false);
    this.tint(hex);
    this.light('green');
    if (top) this.say(top, under);
    if (this.car) this.car.visible = true;
    this.flash.color.copy(new THREE.Color(hex).lerp(new THREE.Color('#ffffff'), 0.4));
    this.flash.intensity = REDUCED.matches ? 20 : 90;
    if (!REDUCED.matches) this._throw(Math.min(PIECES, 70 + 34 * rarity));
  }

  // Back to looking at what may be won.
  rest(top, under) {
    if (!this.ready) { this.want = ['rest', [top, under]]; return; }
    for (const c of Object.values(this.crates)) c.root.visible = false;
    this.crate = null; this.opening = null; this.shaking = 0;
    this.shot = 'browse';
    this._calm(true);
    this.light(null);
    if (top) this.say(top, under);
    if (this.car) this.car.visible = true;
  }

  // The showroom's car (a PlayerCar's group) onto the plate, or none.
  setCar(group) {
    if (!this.table) { this.pendCar = group || null; return; }
    if (this.car === group) return;
    if (this.car && this.car.parent === this.table) this.table.remove(this.car);
    this.car = group || null;
    if (this.car && this.table) {
      this.car.userData.hsCar = true;
      this.car.position.set(0, 0, 0);
      this.car.visible = !this.crate || this.opening != null;
      this.table.add(this.car);
    }
  }

  // ------------------------------------------------------------ each frame

  _mend(c) {
    for (const p of Object.values(c.pieces)) {
      p.position.copy(p.userData.at); p.quaternion.copy(p.userData.rot);
      p.traverse((o) => { if (o.isMesh) o.visible = true; });
    }
    this.fade(c, 1);
  }
  fade(c, k) {
    for (const m of [this.mats.skin, this.mats.strip]) { m.transparent = k < 1; m.opacity = k; }
  }

  // open: how far the crate has come apart, 0 to 1. Its walls fall outward on their hinges, the lid flies
  // up and back, and the lot fades in the last half; with reduced motion it only fades.
  _place(c, open) {
    const k = 1 - (1 - open) ** 2, gone = Math.min(1, Math.max(0, (open - 0.5) / 0.5));
    const reduced = REDUCED.matches;
    for (const [name, p] of Object.entries(c.pieces)) {
      p.position.copy(p.userData.at); p.quaternion.copy(p.userData.rot);
      if (reduced) continue;
      if (name === 'lid') {
        p.position.y += 5 * k; p.position.z -= 3 * k;
        p.rotateX(-2.4 * k); p.rotateY(0.4 * k); p.rotateZ(0.5 * k);
      } else p.rotateX(1.68 * k * k);                // (local +Z is outward: the top falls out)
    }
    this.fade(c, 1 - gone);
  }

  _throw(n) {
    const m = this.confetti;
    for (let i = 0; i < n; i++) {
      const b = this.bits[i], a = Math.random() * Math.PI * 2, up = 0.55 + Math.random() * 0.45, sp = 6 + Math.random() * 9;
      const from = i % 3 === 0 ? 0 : i % 3 === 1 ? -5 : 5;
      b.p.set(from + (Math.random() - 0.5) * 0.6, from ? 1.5 : 1.2, from ? 1 : 0);
      b.v.set(Math.cos(a) * sp * (1 - up) * 0.9, sp * up, Math.sin(a) * sp * (1 - up) * 0.9);
      b.q.setFromEuler(new THREE.Euler(Math.random() * 6, Math.random() * 6, Math.random() * 6));
      b.spin.set((Math.random() - 0.5) * 8, (Math.random() - 0.5) * 8, (Math.random() - 0.5) * 8);
      b.life = 2.4 + Math.random() * 1.8;
    }
    m.count = n; this.flying = n;
  }

  _fly(dt) {
    if (!this.flying) return;
    const m = this.confetti, mx = new THREE.Matrix4(), dq = new THREE.Quaternion(), e = new THREE.Euler(), s = new THREE.Vector3();
    let alive = 0;
    const drag = Math.exp(-dt * 1.6);
    for (let i = 0; i < m.count; i++) {
      const b = this.bits[i];
      b.life -= dt;
      if (b.life > 0) {
        alive++;
        b.v.multiplyScalar(drag); b.v.y -= 5.5 * dt;
        b.p.addScaledVector(b.v, dt);
        if (b.p.y < 0.02) { b.p.y = 0.02; b.v.set(0, 0, 0); b.spin.multiplyScalar(0.9); }
        b.q.multiply(dq.setFromEuler(e.set(b.spin.x * dt, b.spin.y * dt, b.spin.z * dt)));
      }
      const k = b.life > 0 ? Math.min(1, b.life / 0.5) : 0;
      mx.compose(b.p, b.q, s.set(k, k, k));
      m.setMatrixAt(i, mx);
    }
    m.instanceMatrix.needsUpdate = true;
    if (!alive) { this.flying = 0; m.count = 0; }
  }

  // Each frame while it is open: the plate, the crate, the confetti and the camera. aspect: the canvas's.
  frame(dt, aspect) {
    if (!this.ready) return null;
    this.clock += dt;
    const reduced = REDUCED.matches;
    if (!this.crate || this.opening != null) {
      this.speed += (STAGE.turn - this.speed) * (1 - Math.exp(-dt * 2.2));
      this.turn = (this.turn + this.speed * dt) % (Math.PI * 2);
    }
    this.table.rotation.y = this.turn;
    const c = this.crate;
    if (c) {
      if (this.opening != null) {
        this.opening += dt / STAGE.open;
        if (this.opening >= 1) { c.root.visible = false; this.crate = null; this.opening = null; this.fade(c, 1); }
        else this._place(c, this.opening);
      } else {
        const k = reduced ? 0 : this.shaking, t = this.clock;
        c.root.position.set(0, 0.05 * k * Math.abs(Math.sin(t * 23)), 0);
        c.root.rotation.set(0.016 * k * Math.sin(t * 31), 0.02 * k * Math.sin(t * 17), 0.02 * k * Math.sin(t * 27));
      }
    }
    this.flash.intensity *= Math.exp(-dt * 3.2);
    this._fly(dt);
    // the camera: eased toward the shot, a slow sway from side to side, never a shake
    const want = SHOTS[this.shot] || SHOTS.browse;
    const w = [want.far, want.up * Math.PI / 180, want.look, want.x, want.y];
    if (!this.at) this.at = w.slice();
    const e = 1 - Math.exp(-dt * 3.2);
    for (let i = 0; i < 5; i++) this.at[i] += (w[i] - this.at[i]) * e;
    const [far0, up, look, sx, sy] = this.at, cam = this.camera;
    if (cam.aspect !== aspect) { cam.aspect = aspect; cam.updateProjectionMatrix(); }
    const far = far0 * Math.max(1, 1.5 / aspect), yaw = reduced ? 0 : 0.1 * Math.sin(this.clock * 0.21);
    const target = new THREE.Vector3(0, look + STAGE.top, 0);
    cam.position.set(Math.sin(yaw) * Math.cos(up), Math.sin(up), Math.cos(yaw) * Math.cos(up)).multiplyScalar(far).add(target);
    cam.lookAt(target);
    const halfH = Math.tan(STAGE.fov * Math.PI / 360) * far;
    cam.translateX(-sx * halfH * aspect); cam.translateY(-sy * halfH);
    this.look.dof.focus = far;
    return cam;
  }
}
