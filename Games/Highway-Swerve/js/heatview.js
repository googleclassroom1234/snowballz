// What the Steal the Heat modes add to the scene (heat.js, police.js): police cars (an
// existing body in black with white doors, a light bar and POLICE plates), spike strips, and
// the helicopter with its searchlight. No new models: everything here is built in code. The
// safehouses are exit ramps, drawn by exits.js.
import * as THREE from 'three';
import { decodeFit } from './parts.js';

const POLICE_PAINT = '#0c0d10';
const RED = new THREE.Color(5, 0.25, 0.2), BLUE = new THREE.Color(0.35, 0.6, 6);
const DIM_RED = new THREE.Color(0.25, 0.02, 0.02), DIM_BLUE = new THREE.Color(0.02, 0.03, 0.3);

export class HeatView {
  constructor(scene, library) {
    this.scene = scene;
    this.library = library;
    this.cars = new Map();         // unit id -> { car, bar, red, blue }
    this.dcars = new Map();        // Bounty driver id -> PlayerCar
    this._v = new THREE.Vector3();
    this.group = new THREE.Group();
    this.group.name = 'heat';
    scene.add(this.group);
    this.clock = 0;

    // light bar parts, shared
    this.barGeo = new THREE.BoxGeometry(1.25, 0.12, 0.28);
    this.lampGeo = new THREE.BoxGeometry(0.52, 0.11, 0.24);
    this.bandGeo = new THREE.BoxGeometry(0.03, 0.34, 1);
    this.barMat = new THREE.MeshStandardMaterial({ color: 0x15171b, roughness: 0.5, metalness: 0.3 });
    this.bandMat = new THREE.MeshStandardMaterial({ color: 0xf2f2ee, emissive: 0x303030, roughness: 0.4, metalness: 0.1 });
    this.redOn = new THREE.MeshBasicMaterial({ color: RED, toneMapped: false });
    this.blueOn = new THREE.MeshBasicMaterial({ color: BLUE, toneMapped: false });
    this.redOff = new THREE.MeshBasicMaterial({ color: DIM_RED, toneMapped: false });
    this.blueOff = new THREE.MeshBasicMaterial({ color: DIM_BLUE, toneMapped: false });

    // (a car's group) -> a promise: its shaders built, in the background where the browser can (main.js).
    // A police car, a rival or another player's car is shown when they are, so that none stalls the road.
    this.warm = null;
    this._buildSpikes();
    this._buildHeli();
  }

  // ---------------------------------------------------------------- police cars

  _car(u) {
    let e = this.cars.get(u.id);
    if (e) return e;
    if (!this.library.has(u.body.model)) { this.library.ensure(u.body.model); return null; }
    const car = this.library.createPlayer(u.body.model, POLICE_PAINT);
    car.setPlate('POLICE');
    car.noLamp = true; car.lamp.visible = false;
    car.setEnvMap(this.envMap || null);
    const d = car.dims || u.vehicle;
    const bar = new THREE.Group();
    bar.position.set(0, (d.height || 1.4) + 0.04, -0.15 * (d.length || 4.6) / 4.6);
    const base = new THREE.Mesh(this.barGeo, this.barMat); bar.add(base);
    const red = new THREE.Mesh(this.lampGeo, this.redOff); red.position.set(0.32, 0.05, 0); bar.add(red);
    const blue = new THREE.Mesh(this.lampGeo, this.blueOff); blue.position.set(-0.32, 0.05, 0); bar.add(blue);
    car.tilt.add(bar);
    // white doors: a band along each flank
    const L = (d.length || 4.6) * 0.42, W = (d.width || 1.9) - 0.16;
    for (const s of [-1, 1]) {
      const band = new THREE.Mesh(this.bandGeo, this.bandMat);
      band.scale.z = L; band.position.set(s * (W / 2 + 0.005), 0.72, 0.05);
      car.tilt.add(band);
    }
    this._enter(car);
    e = { car, bar, red, blue, phase: Math.random() * 10 };
    this.cars.set(u.id, e);
    return e;
  }

  // A new car comes into the scene, hidden until its shaders are there.
  _enter(car) {
    this.group.add(car.group);
    if (!this.warm) return;
    car.group.visible = false;
    const show = () => { car.group.visible = true; };
    this.warm(car.group).then(show, show);
  }

  setEnvMap(map) { this.envMap = map; for (const e of this.cars.values()) e.car.setEnvMap(map); for (const c of (this.dcars || new Map()).values()) c.setEnvMap(map); }

  // ---------------------------------------------------------------- spikes and helicopter

  _buildSpikes() {
    const c = document.createElement('canvas'); c.width = 256; c.height = 32;
    const g = c.getContext('2d');
    g.fillStyle = '#1a1b1e'; g.fillRect(0, 0, 256, 32);
    for (let x = 0; x < 256; x += 32) { g.fillStyle = '#f2c21a'; g.fillRect(x, 0, 16, 32); }
    g.fillStyle = '#d9dde2';
    for (let x = 4; x < 256; x += 8) { g.beginPath(); g.moveTo(x, 26); g.lineTo(x + 3, 6); g.lineTo(x + 6, 26); g.fill(); }
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
    this.spikeMat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.6, metalness: 0.4 });
    this.spikeGeo = new THREE.BoxGeometry(3.3, 0.09, 0.55);
    this.spikeMeshes = [];
  }

  _buildHeli() {
    const H = new THREE.Group();
    const body = new THREE.MeshStandardMaterial({ color: 0x1c2026, roughness: 0.45, metalness: 0.4 });
    const white = new THREE.MeshStandardMaterial({ color: 0xe8e8e4, roughness: 0.5 });
    const cab = new THREE.Mesh(new THREE.SphereGeometry(1.3, 16, 12), body); cab.scale.set(1, 0.9, 1.7); H.add(cab);
    const stripe = new THREE.Mesh(new THREE.SphereGeometry(1.31, 16, 6, 0, Math.PI * 2, 1.35, 0.35), white); stripe.scale.set(1, 0.9, 1.7); H.add(stripe);
    const boom = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.38, 5.5, 8), body); boom.rotation.x = Math.PI / 2; boom.position.z = -4.3; H.add(boom);
    const fin = new THREE.Mesh(new THREE.BoxGeometry(0.12, 1.3, 0.8), body); fin.position.set(0, 0.5, -6.9); H.add(fin);
    for (const x of [-0.8, 0.8]) { const skid = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.1, 3.2), body); skid.position.set(x, -1.35, 0); H.add(skid); }
    const rotor = new THREE.Group(); rotor.position.y = 1.35;
    const blade = new THREE.BoxGeometry(0.28, 0.05, 10.5);
    for (const a of [0, Math.PI / 2]) { const b = new THREE.Mesh(blade, body); b.rotation.y = a; rotor.add(b); }
    H.add(rotor);
    const tail = new THREE.Mesh(new THREE.BoxGeometry(0.05, 1.6, 0.18), body); tail.position.set(0.25, 0.5, -6.9); H.add(tail);
    // searchlight: an additive cone and a pool on the road
    this.coneMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.55, 0.58, 0.5), transparent: true, opacity: 0.16, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, toneMapped: false });
    const cone = new THREE.Mesh(new THREE.CylinderGeometry(0.25, 6, 1, 20, 1, true), this.coneMat);
    cone.geometry.translate(0, -0.5, 0);
    this.cone = cone;
    this.group.add(cone);
    const poolTex = (() => {
      const c = document.createElement('canvas'); c.width = c.height = 128;
      const g = c.getContext('2d'); const r = g.createRadialGradient(64, 64, 0, 64, 64, 64);
      r.addColorStop(0, 'rgba(255,255,240,1)'); r.addColorStop(0.6, 'rgba(255,255,240,0.5)'); r.addColorStop(1, 'rgba(255,255,240,0)');
      g.fillStyle = r; g.fillRect(0, 0, 128, 128);
      return new THREE.CanvasTexture(c);
    })();
    this.poolMat = new THREE.MeshBasicMaterial({ map: poolTex, color: new THREE.Color(1.4, 1.4, 1.25), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -6 });
    this.pool = new THREE.Mesh(new THREE.PlaneGeometry(9, 9), this.poolMat);
    this.pool.rotation.x = -Math.PI / 2;
    this.pool.renderOrder = 3;
    this.group.add(this.pool);
    this.heli = H; this.rotor = rotor;
    H.visible = false; cone.visible = false; this.pool.visible = false;
    this.group.add(H);
  }

  // ---------------------------------------------------------------- per frame

  // police: Police. player: Vehicle. (The safehouses are exit ramps: exits.js draws them.)
  // lit: night or tunnel light 0..1. wet: road water 0..1. tunnel: the player is in one.
  update(dt, world, police, player, lit, wet, env) {
    this.clock += dt;
    const live = new Set();
    const draw = (u) => {
      const e = this._car(u);
      if (!e) return;
      live.add(u.id);
      e.car.update(dt, u.vehicle, world.grade(u.vehicle.z), lit, wet);
      e.car.setEnvIntensity(env);
      // a double flash, red then blue, about 1.6 times a second
      const t = (this.clock * 1.6 + e.phase) % 1;
      const rOn = (t < 0.1) || (t > 0.18 && t < 0.28), bOn = (t > 0.5 && t < 0.6) || (t > 0.68 && t < 0.78);
      e.red.material = rOn ? this.redOn : this.redOff;
      e.blue.material = bOn ? this.blueOn : this.blueOff;
    };
    for (const u of police.units) draw(u);
    for (const b of police.blocks) for (const u of b.units) draw(u);
    for (const [id, e] of this.cars) {
      if (live.has(id)) continue;
      e.car.group.removeFromParent(); e.car.dispose(); this.cars.delete(id);
    }

    // spike strips
    while (this.spikeMeshes.length < police.spikes.length) { const m = new THREE.Mesh(this.spikeGeo, this.spikeMat); this.group.add(m); this.spikeMeshes.push(m); }
    this.spikeMeshes.forEach((m, i) => {
      const s = police.spikes[i];
      m.visible = !!s;
      if (!s) return;
      const h = world.heading(s.z);
      m.position.set(world.centerX(s.z) + s.lat, world.height(s.z) + 0.045, s.z);
      m.rotation.y = h;
    });

    // helicopter
    const H = police.heli;
    this.heli.visible = H.k > 0.01;
    if (this.heli.visible) {
      this.heli.position.set(H.x, H.y, H.z);
      this.heli.rotation.set(0.12, world.heading(H.z), 0.05 * Math.sin(this.clock * 0.7));
      this.rotor.rotation.y += dt * 38;
      const on = H.light && H.k > 0.5;
      this.cone.visible = on; this.pool.visible = on;
      if (on) {
        const gx = player.x, gy = world.height(player.z), gz = player.z;
        const dx = gx - H.x, dy = gy - (H.y - 1.4), dz = gz - H.z, len = Math.hypot(dx, dy, dz);
        this.cone.position.set(H.x, H.y - 1.4, H.z);
        this.cone.scale.set(1, len, 1);
        this.cone.quaternion.setFromUnitVectors(new THREE.Vector3(0, -1, 0), new THREE.Vector3(dx / len, dy / len, dz / len));
        this.coneMat.opacity = 0.018 + 0.03 * lit;      // faint: the chase camera sits inside the beam
        this.pool.position.set(gx, gy + 0.05, gz);
        this.poolMat.opacity = 0.08 + 0.3 * lit;
      }
    } else { this.cone.visible = false; this.pool.visible = false; }
  }

  // Bounty's AI drivers (bounty.js): their own bodies and paint, a plate with the name.
  drivers(dt, world, list, lit, wet, env) {
    const live = new Set();
    for (const d of list) {
      let car = this.dcars.get(d.id);
      if (!car) {
        if (!this.library.has(d.body.model)) { this.library.ensure(d.body.model); continue; }
        car = this.library.createPlayer(d.body.model, d.paint);
        car.setPlate(d.name.toUpperCase());
        if (d.fit) car.setFit(decodeFit(d.fit).fit, '');         // another player's parts
        car.netWord = '';
        car.noLamp = true; car.lamp.visible = false;
        car.setEnvMap(this.envMap || null);
        this._enter(car);
        this.dcars.set(d.id, car);
      }
      live.add(d.id);
      // the words on another player's plates, once the server has passed them (online.js); '' their name
      if ((d.word || '') !== car.netWord) { car.netWord = d.word || ''; car.setFit(decodeFit(d.fit || '').fit, car.netWord); }
      if (car.fitted && car.fitted.dress) car.fitted.dress.wailing = !!d.wailing;      // another player's siren (online.js)
      // (a rival on its way into a safehouse is on that exit's ramp or lot: bounty.js, route.js)
      const dv = d.vehicle, room = dv.entry && dv.entry.active(dv.z) ? dv.entry : null;
      car.update(dt, dv, d.grade != null ? d.grade : room ? room.grade(dv.z, dv.lat) : world.grade(dv.z), lit, wet);
      car.setEnvIntensity(env);
    }
    for (const [id, car] of this.dcars) if (!live.has(id)) { car.group.removeFromParent(); car.dispose(); this.dcars.delete(id); }
  }

  // A world point on screen, in CSS pixels, or null behind the camera or off screen.
  project(x, y, z, camera) {
    const p = this._v.set(x, y, z).project(camera);
    if (p.z > 1 || p.z < -1 || p.x < -1.1 || p.x > 1.1 || p.y < -1.1 || p.y > 1.1) return null;
    return { x: (p.x * 0.5 + 0.5) * innerWidth, y: (0.5 - p.y * 0.5) * innerHeight };
  }

  hide() {
    for (const e of this.cars.values()) { e.car.group.removeFromParent(); e.car.dispose(); }
    this.cars.clear();
    for (const car of this.dcars.values()) { car.group.removeFromParent(); car.dispose(); }
    this.dcars.clear();
    for (const m of this.spikeMeshes) m.visible = false;
    this.heli.visible = false; this.cone.visible = false; this.pool.visible = false;
  }

  // the boxes the motion blur keeps sharp: police cars near the camera (main.js blurBoxes)
  poses() { const out = []; for (const e of this.cars.values()) out.push(e.car); return out; }
}
