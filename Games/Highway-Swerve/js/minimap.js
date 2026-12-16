// The map in the corner: the highway ahead drawn from above, turned so the
// way the car is going is up. Lanes, the barriers, traffic (lit red when it
// brakes), race rivals, and the next stretch of road with its distance.
// Drawn into its own small canvas inside the HUD layer, a dozen times a
// second: cheap, and the HUD's own settings hide it with everything else.
import { trialTrack } from './tracks.js';
import { ZONE_DEFS, ZONE_NAMES } from './zones/index.js';

const AHEAD = 160, BEHIND = 50;          // metres drawn in front of and behind the car
const SPAN = 78;                         // metres from the centre of the map to its rim
const PASS_SPAN = 170;                   // the same on the time-trial venues unless tracks.js gives a span: hairpins need the room
// what lies beyond the barriers, by stretch of road: dark glass, faintly tinted
const GROUND = { city: 'rgba(26,29,34,0.74)', tunnel: 'rgba(8,10,14,0.82)', bridge: 'rgba(14,34,54,0.76)', port: 'rgba(18,30,42,0.76)', trench: 'rgba(22,36,28,0.76)' };
for (const id in ZONE_DEFS) GROUND[id] = ZONE_DEFS[id].map;          // the open-country zones (js/zones/)
// the map's palette: road and route in cool cyan and white, as the HUD's theme
const C = {
  road: 'rgba(127,220,255,0.17)', roof: 'rgba(6,9,14,0.6)', edge: 'rgba(170,236,255,0.95)', lane: 'rgba(210,244,255,0.32)',
  zone: 'rgba(90,180,255,0.32)', board: '#3fe0a0', trap: '#ffd21f', car: 'rgba(240,244,248,0.92)', brake: '#ff3b3b',
  rival: '#ffd21f', me: '#ffffff', meLine: 'rgba(0,0,0,0.65)',
};

export class Minimap {
  constructor(hudRoot) {
    const wrap = document.createElement('div');
    wrap.className = 'hs-map';
    wrap.innerHTML = '<canvas aria-hidden="true"></canvas><div class="hs-map__next" role="status"></div>';
    hudRoot.appendChild(wrap);
    this.wrap = wrap;
    this.canvas = wrap.querySelector('canvas');
    this.ctx = this.canvas.getContext('2d');
    this.nextEl = wrap.querySelector('.hs-map__next');
    this.clock = 0;
    this.lastNext = '';
  }

  // world: the highway (null or the oval hides the map). v: the player's Vehicle.
  // cars: traffic. rivals: race rivals' vehicles. dt: seconds.
  // trapZ: where the next speed trap is (or null). zone: the next speed zone ({ start, end }) or null.
  // boards: bonus boards still standing nearby ([{ z, lat }]) or null.
  // entry: the garage's lot and on-ramp at the start of a free drive (route.js entryLayout) or null.
  frame(dt, world, v, cars, rivals, trapZ, zone, boards, entry) {
    // a time trial on its venue (main.js sets this.trial to trial.js): its own view of the route
    if (!world && this.trial && this.trial.active && this.trial.world) { this.passFrame(dt, this.trial, v); return; }
    const show = !!(world && !world.curvature && world.centerX);
    this.wrap.style.display = show ? '' : 'none';
    if (!show) return;
    this.clock += dt;
    if (this.clock < 1 / 12) return;
    this.clock = 0;
    const c = this.canvas, dpr = Math.min(2, window.devicePixelRatio || 1);
    if (this.wrap.clientWidth < 20) return;          // hidden by the HUD setting: nothing to draw into
    const size = Math.round(this.wrap.clientWidth * dpr);
    if (c.width !== size) { c.width = size; c.height = size; }
    const g = this.ctx, r = size / 2;
    const scale = r / SPAN;                          // pixels per metre; the car sits below centre
    const heading = world.heading(v.z);
    const cos = Math.cos(heading), sin = Math.sin(heading);
    const ox = v.x, oz = v.z, cy = r * 1.42;
    // world (x, z) to map pixels: rotate by the road's heading so the road runs up
    const px = (x, z) => { const dx = x - ox, dz = z - oz; return r - (dx * cos - dz * sin) * scale; };
    const py = (x, z) => { const dx = x - ox, dz = z - oz; return cy - (dx * sin + dz * cos) * scale; };

    g.clearRect(0, 0, size, size);
    g.save();
    g.beginPath(); g.arc(r, r, r - 1, 0, Math.PI * 2); g.clip();
    g.fillStyle = GROUND[world.zoneAt(v.z).id] || 'rgba(8,11,15,0.78)'; g.fillRect(0, 0, size, size);

    // the carriageway: one polygon from barrier to barrier, then lane lines
    const step = 5, edge = world.wallOffset || 11;
    const left = [], right = [];
    for (let z = oz - BEHIND; z <= oz + AHEAD; z += step) {
      const cx = world.centerX(z);
      left.push([px(cx + edge, z), py(cx + edge, z)]); right.push([px(cx - edge, z), py(cx - edge, z)]);
    }
    let tunnelFrom = null;
    g.beginPath();
    left.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
    for (let i = right.length - 1; i >= 0; i--) g.lineTo(right[i][0], right[i][1]);
    g.closePath();
    g.fillStyle = C.road; g.fill();
    // stretches under a roof drawn darker, so a tunnel reads as one
    for (let z = oz - BEHIND; z <= oz + AHEAD; z += step) {
      const t = world.zoneAt(z).tunnel;
      if (t && tunnelFrom === null) tunnelFrom = z;
      if ((!t || z + step > oz + AHEAD) && tunnelFrom !== null) {
        g.beginPath();
        for (let zz = tunnelFrom; zz <= z; zz += step) { const cx = world.centerX(zz); g.lineTo(px(cx + edge, zz), py(cx + edge, zz)); }
        for (let zz = z; zz >= tunnelFrom; zz -= step) { const cx = world.centerX(zz); g.lineTo(px(cx - edge, zz), py(cx - edge, zz)); }
        g.closePath(); g.fillStyle = C.roof; g.fill();
        tunnelFrom = null;
      }
    }
    g.strokeStyle = C.edge; g.lineWidth = Math.max(1, size / 120);
    for (const side of [left, right]) { g.beginPath(); side.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.stroke(); }
    // the lot and the on-ramp beside the road (its outline in road space)
    const dzE = (entry && entry.shift) || 0;          // (the car park, a lap later)
    if (entry && entry.outline && oz < entry.EB + dzE + AHEAD && oz > entry.EA + dzE - AHEAD) {
      g.beginPath();
      entry.outline.forEach(([z0, lat], i) => { const z = z0 + dzE; const x = world.centerX(z) + lat; i ? g.lineTo(px(x, z), py(x, z)) : g.moveTo(px(x, z), py(x, z)); });
      g.closePath();
      g.fillStyle = C.road; g.fill(); g.stroke();
    }
    g.strokeStyle = C.lane; g.lineWidth = Math.max(1, size / 240);
    g.setLineDash([size / 40, size / 40]);
    for (let l = 0; l < world.laneCount - 1; l++) {
      const off = (world.laneOffset(l) + world.laneOffset(l + 1)) / 2;
      g.beginPath();
      for (let z = oz - BEHIND, i = 0; z <= oz + AHEAD; z += step, i++) { const x = world.centerX(z) + off; i ? g.lineTo(px(x, z), py(x, z)) : g.moveTo(px(x, z), py(x, z)); }
      g.stroke();
    }
    g.setLineDash([]);

    // the next speed zone: the stretch shaded blue between its two signs
    if (zone && zone.start < oz + AHEAD && zone.end > oz - BEHIND) {
      const z0 = Math.max(zone.start, oz - BEHIND), z1 = Math.min(zone.end, oz + AHEAD), n = 16;
      g.fillStyle = C.zone;
      g.beginPath();
      for (let i = 0; i <= n; i++) { const z = z0 + ((z1 - z0) * i) / n, x = world.centerX(z) + edge; i ? g.lineTo(px(x, z), py(x, z)) : g.moveTo(px(x, z), py(x, z)); }
      for (let i = n; i >= 0; i--) { const z = z0 + ((z1 - z0) * i) / n, x = world.centerX(z) - edge; g.lineTo(px(x, z), py(x, z)); }
      g.closePath(); g.fill();
    }
    // bonus boards: small green squares on the shoulder
    if (boards) {
      g.fillStyle = C.board;
      const r = Math.max(2, size / 60);
      for (const b of boards) {
        if (b.z > oz + AHEAD || b.z < oz - BEHIND) continue;
        const x = world.centerX(b.z) + b.lat;
        g.fillRect(px(x, b.z) - r, py(x, b.z) - r, r * 2, r * 2);
      }
    }
    // the next speed trap: a yellow bar across the road
    if (trapZ != null && trapZ < oz + AHEAD) {
      const cxT = world.centerX(trapZ);
      g.strokeStyle = C.trap; g.lineWidth = Math.max(2, size / 80);
      g.beginPath(); g.moveTo(px(cxT + edge, trapZ), py(cxT + edge, trapZ)); g.lineTo(px(cxT - edge, trapZ), py(cxT - edge, trapZ)); g.stroke();
    }
    // vehicles drawn to scale, turned with the road
    const box = (x, z, yaw, w, l, col) => {
      g.save(); g.translate(px(x, z), py(x, z)); g.rotate(-(yaw || 0));
      g.fillStyle = col; const W = Math.max(2, w * scale), Lh = Math.max(3, l * scale);
      g.fillRect(-W / 2, -Lh / 2, W, Lh); g.restore();
    };
    for (const car of cars) {
      if (car.z < oz - BEHIND || car.z > oz + AHEAD) continue;
      box(world.centerX(car.z) + car.lat, car.z, car.yaw, car.width || 2, car.length || 4.5, car.braking || car.state === 1 ? C.brake : C.car);
    }
    for (const rv of rivals || []) box(rv.x, rv.z, rv.yaw - world.heading(rv.z), rv.width || 2, rv.length || 4.5, C.rival);

    // what a mode adds (heatmode.js: safehouse, roadblocks, spikes, police, helicopter); unset otherwise
    if (this.overlay) this.overlay(g, px, py, world, scale, size, oz, AHEAD, BEHIND);
    // the player: an arrow, pointing the way the car is going relative to the road
    const ax = px(v.x, v.z), ay = py(v.x, v.z), yaw = v.yaw - heading, L = Math.max(size / 18, 2.6 * scale);
    g.save(); g.translate(ax, ay); g.rotate(-yaw);
    g.fillStyle = C.me; g.strokeStyle = C.meLine; g.lineWidth = Math.max(1, size / 160);
    g.beginPath(); g.moveTo(0, -L); g.lineTo(L * 0.62, L * 0.7); g.lineTo(0, L * 0.35); g.lineTo(-L * 0.62, L * 0.7); g.closePath(); g.fill(); g.stroke();
    g.restore();
    g.restore();

    // the next stretch of road, and how far it is
    const here = world.zoneAt(oz).id;
    let next = '';
    for (let z = oz; z < oz + 3000; z += 25) {
      const id = world.zoneAt(z).id;
      if (id !== here) { const m = Math.round((z - oz) / 50) * 50; next = `${ZONE_NAMES[id] || id} ${m < 1000 ? m + ' m' : (m / 1000).toFixed(1) + ' km'}`; break; }
    }
    // a speed trap nearer than the next stretch of road takes the label
    if (trapZ != null && trapZ - oz < 1200 && trapZ > oz) {
      const zoneDist = parseFloat(next.split(' ').slice(-2)[0]) * (next.endsWith('km') ? 1000 : 1);
      if (!next || trapZ - oz < zoneDist) {
        // closer than 100 m: count down in tens, never "0 m"
        const d = trapZ - oz, m = d < 100 ? Math.max(10, Math.round(d / 10) * 10) : Math.round(d / 50) * 50;
        next = `Speed trap ${m} m`;
      }
    }
    // a speed zone ahead takes the label the same way
    if (zone && zone.start > oz && zone.start - oz < 1200) {
      const d = zone.start - oz;
      const nextDist = next ? parseFloat(next.split(' ').slice(-2)[0]) * (next.endsWith('km') ? 1000 : 1) : Infinity;
      if (d < nextDist) next = `Speed zone ${d < 100 ? Math.max(10, Math.round(d / 10) * 10) : Math.round(d / 50) * 50} m`;
    }
    if (this.nextOverride && !next.startsWith('Speed')) next = this.nextOverride;
    if (next !== this.lastNext) { this.nextEl.textContent = next; this.lastNext = next; }
  }

  // A time-trial venue (tracks.js) in a time trial: the route as a line from above, turned so the way the
  // road goes at the car is up, the checkpoints still to come, the finish, and the car.
  // trial: TimeTrial (world, layout, next). v: the Vehicle, in the route's track space.
  passFrame(dt, trial, v) {
    this.wrap.style.display = '';
    this.clock += dt;
    if (this.clock < 1 / 12) return;
    this.clock = 0;
    if (this.wrap.clientWidth < 20) return;
    const c = this.canvas, dpr = Math.min(2, window.devicePixelRatio || 1);
    const size = Math.round(this.wrap.clientWidth * dpr);
    if (c.width !== size) { c.width = size; c.height = size; }
    const w = trial.world, L = trial.layout, o = this.passOut || (this.passOut = {});
    // the route's centreline in the world, every 8 m, built once per route
    const key = trial.route.id;
    if (this.passKey !== key || !this.passPts) {
      // (a circuit's track space runs on lap after lap: every lap of the route, from before the line)
      const a = L.laps ? L.start - 80 : Math.max(0, L.start - 80), b = L.laps ? L.finish + 150 : Math.min(w.length || L.finish + 150, L.finish + 150), pts = [];
      for (let s = a; s <= b; s += 8) { w.toWorld(s, 0, o); pts.push(s, o.x, o.z); }
      this.passPts = pts; this.passKey = key;
    }
    const tt = trialTrack(trial.route.track), g = this.ctx, r = size / 2, scale = r / ((tt && tt.span) || PASS_SPAN);
    w.toWorld(v.z, v.lat, o);
    const heading = o.heading, cos = Math.cos(heading), sin = Math.sin(heading);
    const ox = o.x, oz = o.z, cy = r * 1.3;
    const px = (x, z) => { const dx = x - ox, dz = z - oz; return r - (dx * cos - dz * sin) * scale; };
    const py = (x, z) => { const dx = x - ox, dz = z - oz; return cy - (dx * sin + dz * cos) * scale; };
    g.clearRect(0, 0, size, size);
    g.save();
    g.beginPath(); g.arc(r, r, r - 1, 0, Math.PI * 2); g.clip();
    g.fillStyle = 'rgba(16,26,22,0.78)'; g.fillRect(0, 0, size, size);
    const P = this.passPts, line = (from, to) => {
      g.beginPath();
      let first = true;
      for (let i = 0; i < P.length; i += 3) {
        if (P[i] < from || P[i] > to) continue;
        const X = px(P[i + 1], P[i + 2]), Y = py(P[i + 1], P[i + 2]);
        if (first) { g.moveTo(X, Y); first = false; } else g.lineTo(X, Y);
      }
      g.stroke();
    };
    g.lineJoin = 'round'; g.lineCap = 'round';
    // the road as a band, then the way still to go bright and the way driven dim
    g.strokeStyle = C.road; g.lineWidth = Math.max(3, 13 * scale); line(-Infinity, Infinity);
    g.strokeStyle = 'rgba(170,236,255,0.35)'; g.lineWidth = Math.max(1, size / 110); line(-Infinity, v.z);
    // (a circuit's laps lie over each other: only the rest of this lap is bright)
    const lapEnd = L.laps ? Math.min(L.finish, L.start + Math.max(1, Math.ceil((v.z - L.start) / L.lapLength)) * L.lapLength) : L.finish;
    g.strokeStyle = C.edge; g.lineWidth = Math.max(1.5, size / 70); line(v.z, lapEnd);
    // checkpoints to come (this lap's on a circuit): mint rings; the finish: a chequered square
    const cps = L.checkpoints, dot = Math.max(3, size / 34);
    for (let i = trial.next || 0; i < cps.length && cps[i] <= lapEnd; i++) {
      w.toWorld(cps[i], 0, o);
      g.beginPath(); g.arc(px(o.x, o.z), py(o.x, o.z), dot, 0, Math.PI * 2);
      g.fillStyle = C.board; g.fill(); g.strokeStyle = C.meLine; g.lineWidth = Math.max(1, size / 160); g.stroke();
    }
    w.toWorld(L.finish, 0, o);
    const fx = px(o.x, o.z), fy = py(o.x, o.z), q = dot * 0.9;
    for (let i = 0; i < 4; i++) { g.fillStyle = (i === 0 || i === 3) ? '#ffffff' : '#111111'; g.fillRect(fx - q + (i % 2) * q, fy - q + (i >> 1) * q, q, q); }
    // the best run's ghost: a cyan dot
    const gh = trial.ghostAt ? trial.ghostAt(this.ghostOut || (this.ghostOut = {})) : null;
    if (gh) {
      w.toWorld(gh.z, gh.lat, o);
      g.beginPath(); g.arc(px(o.x, o.z), py(o.x, o.z), dot * 0.85, 0, Math.PI * 2);
      g.fillStyle = 'rgba(127,220,255,0.85)'; g.fill();
    }
    // the car: the arrow, turned by its angle to the road
    const ax = r, ay = cy, A = Math.max(size / 18, 2.6 * scale);
    g.save(); g.translate(ax, ay); g.rotate(-(v.yaw || 0));
    g.fillStyle = C.me; g.strokeStyle = C.meLine; g.lineWidth = Math.max(1, size / 160);
    g.beginPath(); g.moveTo(0, -A); g.lineTo(A * 0.62, A * 0.7); g.lineTo(0, A * 0.35); g.lineTo(-A * 0.62, A * 0.7); g.closePath(); g.fill(); g.stroke();
    g.restore();
    g.restore();
    // the label: the next checkpoint or the finish, and how far along the road
    const n = trial.next || 0, last = n >= cps.length, d = (last ? L.finish : cps[n]) - v.z;
    const m = d < 100 ? Math.max(10, Math.round(d / 10) * 10) : Math.round(d / 50) * 50;
    const next = trial.phase === 'done' ? 'Finished' : `${last ? 'Finish' : trial.cpLabel ? trial.cpLabel(n) : `Checkpoint ${n + 1}/${cps.length}`} ${m < 1000 ? m + ' m' : (m / 1000).toFixed(1) + ' km'}`;
    if (next !== this.lastNext) { this.nextEl.textContent = next; this.lastNext = next; }
  }
}
