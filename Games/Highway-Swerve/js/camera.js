// Camera rig: chase, far chase, hood, cockpit, cinematic, and the helicopter
// tracking shot. One update per rendered frame.
import * as THREE from 'three';

export const CAMERA_MODES = ['chase', 'far', 'hood', 'cockpit', 'cinematic', 'heli'];
export const CAMERA_LABELS = { chase: 'Chase', far: 'Far chase', hood: 'Hood', cockpit: 'Cockpit', cinematic: 'Cinematic', heli: 'Helicopter' };

const _pos = new THREE.Vector3();
const _look = new THREE.Vector3();
const _tmp = new THREE.Vector3();
const _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion();
const _e = new THREE.Euler();
const UP = new THREE.Vector3(0, 1, 0);
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const lerpAngle = (a, b, t) => a + Math.atan2(Math.sin(b - a), Math.cos(b - a)) * t;

export class CameraRig {
  constructor(camera) {
    this.camera = camera;
    this.mode = 'chase';
    this.dynamic = true;
    this.yaw = 0;                 // smoothed direction the chase camera looks along
    this.trauma = 0;              // 0..1, decays; drives the shake
    this.strip = 0;               // 0..1, tyres on the rumble strip: a fast, fine judder
    this.kickX = 0;               // sideways shove from a near miss
    this.sway = 0;                // 0..1, eased: the high-speed sway
    this.pull = 0;                // how far the car has pulled ahead of the chase camera
    this.roll = 0;
    this.time = 0;
    this.shot = 0; this.shotTime = 0; this.shotAnchor = new THREE.Vector3(); this.orbit = 0;
    this.heli = { alt: 0, hdg: 0, zoom: 1.4 };
    this.fov = 62;
    this.snap = true;             // next update jumps instead of easing
    this.introT = 0; this.introLen = 0;   // fly-in at the start of a run
    this.swingT = 0; this.swingLen = 0; this.swingFrom = null;   // or a swing round from the garage screen's camera (swing)
    this.freeYaw = 0; this.freePitch = 0; // free look around the car (chase cameras), eased
  }

  setMode(mode) { if (CAMERA_MODES.includes(mode)) { this.mode = mode; this.snap = true; this.shotTime = 0; } }
  next() { this.setMode(CAMERA_MODES[(CAMERA_MODES.indexOf(this.mode) + 1) % CAMERA_MODES.length]); return this.mode; }
  setStyle(style) { this.dynamic = style !== 'standard'; }
  // No camera shake (removed 2026-11-20 on player feedback: it read as the car being
  // shaky). Callers still report bumps; the camera ignores them.
  shake() {}
  // The near-miss shove is gone too: passing close to a car jolted the chase camera sideways.
  kick() {}
  reset() { this.snap = true; this.trauma = 0; this.kickX = 0; this.sway = 0; this.introT = 0; this.swingT = 0; }

  // Sweep in from a low front quarter to the driving view over `seconds`.
  // lift: extra height at the start of the swing, to clear the cars alongside on a race grid.
  intro(seconds = 2.4, lift = 0) { this.introLen = seconds; this.introT = seconds; this.introLift = lift; this.snap = true; }

  // Swing round behind the car from where another camera was: the garage screen's, when DRIVE is
  // pressed (after the Roblox version's CameraRig.swing, 2026-12-11). from: { pos, look } in the
  // car's own frame (x to its left, y up, z ahead, from the middle of its footprint on the ground),
  // and fov, that camera's lens. The arc goes round the car, from there to the driving view, eased.
  swing(from, seconds = 1.5) { this.swingFrom = from; this.swingLen = this.swingT = seconds; this.introT = 0; this.snap = true; }

  // v: Vehicle, car: PlayerCar, opts: { lookBack, tunnel, kickEnabled }
  update(dt, v, car, road, opts) {
    const cam = this.camera;
    this.time += dt;
    let mode = this.mode;
    if (mode === 'heli' && opts.tunnel) mode = 'chase';   // nothing to see through a roof
    if ((mode === 'heli' || mode === 'cinematic') && opts.lookBack) mode = 'chase';   // the look-back button works in every view
    // a car thrown by a hard crash (crash.js) is seen from behind until it is over, whatever the camera
    const thrown = !!opts.thrown;
    if (thrown && mode !== 'far' && mode !== 'heli') mode = 'chase';
    if (thrown !== !!this.wasThrown) { this.wasThrown = thrown; if (this.mode !== 'chase' && this.mode !== 'far' && this.mode !== 'heli') this.snap = true; }
    if (mode === 'cinematic' && opts.entry) mode = 'chase';   // its shots stand on the highway: not while the car is in the lot or on the ramp

    const speed = v.speed;
    const speedF = clamp(speed / 95, 0, 1);
    const travel = speed > 4 && v.vf > 0 ? Math.atan2(v.vx, v.vz) : v.yaw;
    const wantYaw = lerpAngle(v.yaw, travel, this.dynamic ? 0.6 : 0.25);
    this.yaw = this.snap ? wantYaw : lerpAngle(this.yaw, wantYaw, Math.min(1, (this.dynamic ? 5.5 : 9) * dt));
    this.trauma = Math.max(0, this.trauma - dt * 1.4);
    this.kickX *= Math.exp(-5 * dt);

    let fov = 62, near = 0.3;
    let rollTarget = 0;
    this.ckQuat = null;               // set by the cockpit view: the camera's whole orientation

    if (mode === 'chase' || mode === 'far') {
      const far = mode === 'far';
      // The car pulls ahead under power and drifts back under braking, by a
      // fixed amount: easing the camera's world position instead would leave
      // it 6 m further back at 150 mph.
      const pull = thrown ? (far ? 1 : 2.6) : this.dynamic ? clamp(v.accelLong * 0.07, -0.7, 1.1) : 0;       // (thrown, it stands back: the car stands on end)
      this.pull += (pull - this.pull) * Math.min(1, 3 * dt);
      // Keep a similar framing on short city cars and long coupes. Bikes sit closer still.
      const size = car.bike ? 0.66 : clamp((car.dims?.length || 4.4) / 4.4, 0.8, 1.18);
      let dist = ((far ? 9.4 : 5.25) + (this.dynamic ? speedF * (far ? 1.4 : 0.6) : 0)) * size + this.pull;
      // Look back: the eye rides over the car's tail, a little above the roof, facing down the road
      // behind it (from the front the car's own nose hid what was chasing).
      const back = !!opts.lookBack;
      if (back) dist = -2.4 * size;
      // a low car is looked at from a little lower, a tall one from higher
      const tall = car.bike ? 0 : (((car.dims && car.dims.height) || 1.3) - 1.3) * 0.4;
      const height = (far ? 3.0 : 1.58) * (car.bike ? 0.86 : 1) + tall + (back ? (far ? -0.9 : 0.3) : 0);
      // Free look: the right stick or a mouse drag swings the camera round the car
      // and lifts it; let go and it eases back behind.
      const fy = opts.lookYaw || 0, fp = opts.lookPitch || 0;
      const ease = Math.min(1, (opts.looking ? 10 : 3.2) * dt);
      this.freeYaw += Math.atan2(Math.sin(fy - this.freeYaw), Math.cos(fy - this.freeYaw)) * ease;
      this.freePitch += (fp - this.freePitch) * ease;
      const yaw = (opts.lookBack ? this.yaw + Math.PI : this.yaw) + this.freeYaw;
      const sx = Math.sin(yaw), cx = Math.cos(yaw);
      // Sideways offset rides along the camera's own right vector.
      const side = this.kickX;
      const lift = Math.sin(this.freePitch) * dist;
      let reach = Math.cos(this.freePitch);
      // Swung out sideways from an outer lane the camera would sit in the barrier:
      // pull it in toward the car until it is on the road side (from up high it may look over).
      if (Math.abs(this.freeYaw) > 0.3 && road.wallOffset && !opts.track && !opts.entry) {
        const limit = road.wallOffset - 0.6;
        for (let i = 0; i < 8; i++) {
          const pz = v.z - cx * dist * reach - sx * side;
          if (height + lift > 2.6 || Math.abs(v.x - sx * dist * reach + cx * side - road.centerX(pz)) <= limit) break;
          reach *= 0.82;
        }
      }
      _pos.set(v.x - sx * dist * reach + cx * side, v.y + height + lift, v.z - cx * dist * reach - sx * side);
      // looking round the car: aim at it rather than down the road ahead
      const ahead = (back ? 30 : 3) * Math.max(0, Math.cos(this.freeYaw));
      _look.set(v.x + sx * ahead, v.y + (back ? 0.9 + tall : (far ? 0.95 : 0.98) + tall * 0.8), v.z + cx * ahead);
      // A long lens for a racing game's chase view: the car large in the frame and
      // the road ahead undistorted. Speed widens it a little; the blur does the rest.
      fov = (far ? 50 : 49) + (this.dynamic ? speedF * 9 : speedF * 4) + (opts.nitro && this.dynamic ? 5 : 0);
      if (this.dynamic) rollTarget = clamp(-v.accelLat * 0.0016, -0.035, 0.035);
    } else if (mode === 'cockpit' && !car.bike) {
      // The driver's seat, after Forza Horizon's cockpit camera: the eye fixed in the car
      // (it moves with the body on slopes, banking and a crash jolt, so the cabin holds still
      // in the frame), a normal lens of about 48 degrees tall at 16:9 so the road reads at its
      // real size, the horizon a little above the middle. No shake and no sway. Two slow,
      // small movements, dynamic camera style only:
      //  - the head turns a little into a bend: from the car's yaw rate (the path it is on,
      //    not the steering input), eased over about a third of a second, at most 4 degrees;
      //  - the head is carried a few centimetres by the cornering and braking load, eased
      //    the same way (a critically damped follow: it never overshoots or bobs).
      const d = car.dims || {}, views = d.views || {}, back = !!opts.lookBack;
      const eye = views.cockpit || d.cockpit;
      const ck = this.ck || (this.ck = { yaw: 0, yawV: 0, gx: 0, gxV: 0, gz: 0, gzV: 0 });
      const k = this.snap ? 0 : dt;
      const follow = (key, want, w) => {          // critically damped spring, natural frequency w
        const x = ck[key], vel = ck[key + 'V'];
        const a = w * w * (want - x) - 2 * w * vel;
        ck[key + 'V'] = vel + a * k; ck[key] = this.snap ? want : x + ck[key + 'V'] * k;
      };
      const dyn = this.dynamic && !back;
      const yawRate = v.yawRate || 0;
      follow('yaw', dyn ? clamp(yawRate * 0.16 * clamp(speed / 12, 0, 1), -0.07, 0.07) : 0, 5.5);
      follow('gx', dyn ? clamp(-(v.accelLat || 0) * 0.0028, -0.028, 0.028) : 0, 5);
      follow('gz', dyn ? clamp(-(v.accelLong || 0) * 0.0022, -0.024, 0.02) : 0, 5);
      if (eye) _pos.fromArray(eye); else _pos.set(0.35, (d.height || 1.3) * 0.78, (d.length || 4.4) * 0.02);
      _pos.x += ck.gx; _pos.z += ck.gz;
      // looking back, the head turns and leans to the middle: past the seat, through the rear window
      if (back) _pos.set(0, _pos.y + 0.05, _pos.z - 0.05);
      car.tilt.localToWorld(_pos);
      // aim: the car's own frame (it carries the grade and the bank) turned to face its nose
      // (a camera looks down its -Z), then the head's turn and the downward tilt
      car.tilt.getWorldQuaternion(_q);
      const down = THREE.MathUtils.degToRad(back ? 4 : (views.cockpitPitch ?? 3));
      _e.set(back ? down : -down, back ? ck.yaw : Math.PI + ck.yaw, 0, 'YXZ');
      _q2.setFromEuler(_e);
      _q.multiply(_q2);
      this.ckQuat = _q;
      _look.set(0, 0, -20).applyQuaternion(_q).add(_pos);     // (for the fly-in at the start of a run)
      // The lens: 48 degrees tall at 16:9, the same width on a wider screen and
      // the same width (up to 66 degrees tall) on a narrower one: 77 degrees across.
      const aspect = cam.aspect || 16 / 9;
      const across = 2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(24)) * 16 / 9);
      fov = clamp(THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(across / 2) / aspect)), 40, 66);
      fov += speedF * (this.dynamic ? 3 : 1.5);
      near = 0.04;
    } else if (mode === 'hood' || mode === 'cockpit') {
      const d = car.dims || {};
      const views = d.views || {};
      const cockpit = mode === 'cockpit', back = !!opts.lookBack;
      const height = d.height || 1.3, length = d.length || 4.4;
      const eye = cockpit ? (views.cockpit || d.cockpit) : views.hood;
      // For the hood view, look back from above the tail so the cabin and rider clear the frame.
      if (back && !cockpit) _pos.set(0, height + 0.22, -length * 0.44);
      else if (eye) _pos.fromArray(eye);
      else _pos.set(0, height * 0.82, length * (cockpit ? 0.12 : 0.32));
      car.tilt.localToWorld(_pos);
      const yaw = back ? v.yaw + Math.PI : v.yaw;
      const down = back ? 4 : (cockpit ? views.cockpitPitch ?? (car.bike ? 15 : 5) : views.hoodPitch ?? 5);
      const grade = opts.grade !== undefined ? opts.grade : road.grade(v.z);      // (on the on-ramp its own)
      // The view stays on the car's heading: it no longer turns into the steer or rolls
      // with the cornering load, which moved the picture on every tap of A or D.
      const pitch = Math.atan(back ? -grade : grade) - THREE.MathUtils.degToRad(down);
      _look.set(_pos.x + Math.sin(yaw) * 20, _pos.y + Math.tan(pitch) * 20, _pos.z + Math.cos(yaw) * 20);
      fov = (cockpit ? 66 : 60) + speedF * (this.dynamic ? 8 : 4);
      near = cockpit ? 0.045 : 0.08;
    } else if (mode === 'cinematic') {
      this.shotTime -= dt;
      if (this.shotTime <= 0) {
        this.shot = (this.shot + 1) % 4; this.shotTime = 5.5; this.snap = true;
        if (this.shot === 2 && opts.track) this.shot = 3;     // the roadside shot needs the highway's geometry
        // and daylight: after dark its long lens looks straight into the car's headlamps,
        // which fill the frame and bloom over half the picture
        if (this.shot === 2 && (opts.night || 0) > 0.4) this.shot = 3;
        if (this.shot === 2) {
          // one pass per shot: it ends a moment after the car has gone by (re-placing within
          // the shot cut every second or two)
          this.placeRoadside(v, road, opts.traffic);
          this.shotTime = clamp((this.shotAnchor.z - v.z) / Math.max(8, v.speed) + 0.45, 2.2, 5.5);
        }
      }
      const sx = Math.sin(v.yaw), cx = Math.cos(v.yaw);
      // The side shots sit on the side of the car away from the nearer barrier: beside it
      // they were behind the concrete, which filled the picture and hid the car.
      const wall = road.wallOffset && !opts.track ? road.wallOffset : 0;
      const away = wall && v.x - road.centerX(v.z) > 0 ? -1 : 1;
      if (this.shot === 0) {           // slow low orbit
        this.orbit += dt * 0.42;
        const a = v.yaw + this.orbit;
        _pos.set(v.x + Math.sin(a) * 6.4, v.y + 1.25, v.z + Math.cos(a) * 6.4);
        _look.set(v.x, v.y + 0.7, v.z);
        fov = 48;
      } else if (this.shot === 1) {    // ahead of the nose, looking back
        // (7.5 m out with a 44 degree lens the car was a fifth of the picture wide)
        _pos.set(v.x + sx * 7.2 + cx * 2.3 * away, v.y + 0.8, v.z + cx * 7.2 - sx * 2.3 * away);
        _look.set(v.x, v.y + 0.62, v.z);
        fov = 31;
      } else if (this.shot === 2) {    // fixed at the roadside, car sweeps past
        // the shot ends as the car goes by; a new spot only if it somehow stays on (at 45 m past the shot ended on a small car driving off)
        if (v.z > this.shotAnchor.z + 60 || v.z < this.shotAnchor.z - 220) this.placeRoadside(v, road, opts.traffic);
        _pos.copy(this.shotAnchor);
        _look.set(v.x, v.y + 0.7, v.z);
        // a long lens that keeps the car about a quarter of the picture wide (fov is vertical;
        // 1500/d with a 50 degree cap left it a tenth of the width as it went by)
        // once past, only the car's tail faces the lens (its width, not its length): tighter
        // still, or the last moment of the shot showed a small car driving off
        fov = clamp((v.z > this.shotAnchor.z ? 380 : 640) / Math.max(10, _pos.distanceTo(_look)), 8, 34);
      } else {                         // low rear three-quarter, the car filling the middle of the picture
        // (it looked 12 m past the car with a wide lens, which left the car cut off at the edge)
        // Aimed a little behind the middle: from this low corner the near tail looms large
        // on one side and the nose recedes on the other, and aimed at the middle the car
        // sat off-centre with its tail cut by the edge.
        const len = (car.dims && car.dims.length) || 4.4;
        const back = 3.0 + len * 0.62, wide = 1.9 + len * 0.2;
        _pos.set(v.x - sx * back + cx * wide * away, v.y + 0.42, v.z - cx * back - sx * wide * away);
        _look.set(v.x - sx * len * 0.2, v.y + 0.5, v.z - cx * len * 0.2);
        fov = 38 + speedF * 6;
      }
      // and never outside the barriers (the orbit swings wide of the car)
      if (wall && this.shot !== 2) {
        const off = _pos.x - road.centerX(_pos.z), lim = wall - 0.7;
        if (Math.abs(off) > lim) _pos.x -= off - Math.sign(off) * lim;
      }
    } else {                           // helicopter
      const h = road.heading(v.z);
      const alt = 62 + Math.sin(this.time * 0.17) * 4;
      const zoom = 1.4 + Math.sin(this.time * 0.11) * 0.15;
      const drift = Math.sin(this.time * 0.23) * 5;
      _pos.set(v.x - Math.sin(h) * 20 + Math.cos(h) * drift, v.y + alt, v.z - Math.cos(h) * 20 - Math.sin(h) * drift);
      _look.set(v.x + Math.sin(h) * 2, v.y, v.z + Math.cos(h) * 2);
      fov = 34 / zoom;
      this.heli.alt = alt * 3.281 * 36;       // reads like a real news helicopter
      this.heli.hdg = ((-h * 180 / Math.PI) % 360 + 360 + 270 + Math.sin(this.time * 0.2) * 3) % 360;
      this.heli.zoom = zoom;
    }

    if (this.introT > 0) {
      // Start low off the front corner and swing round behind the car.
      this.introT = Math.max(0, this.introT - dt);
      const u = this.introT / this.introLen, k = u * u * (3 - 2 * u);       // 1 at the start, 0 at the end
      const a = v.yaw + Math.PI * 0.82 * k;
      const d = 5.2 + 2.2 * k;
      _tmp.set(v.x - Math.sin(a) * d, v.y + 1.0 + 1.1 * (1 - k) + (this.introLift || 0) * k, v.z - Math.cos(a) * d);
      _pos.lerp(_tmp, k);
      _look.set(_look.x + (v.x - _look.x) * k, _look.y + (v.y + 0.7 - _look.y) * k, _look.z + (v.z - _look.z) * k);
      fov += (40 - fov) * k;
    } else if (this.swingT > 0) {
      this.swingT = Math.max(0, this.swingT - dt);
      const u = this.swingT / this.swingLen, k = u * u * (3 - 2 * u);       // 1 at the start, 0 at the end
      const f = this.swingFrom, c = Math.cos(v.yaw), sn = Math.sin(v.yaw);
      const ax = f.pos.x * c + f.pos.z * sn, az = -f.pos.x * sn + f.pos.z * c, ay = f.pos.y;      // where it was, round the car now
      const bx = _pos.x - v.x, by = _pos.y - v.y, bz = _pos.z - v.z;                          // where the driving view is
      const turn = lerpAngle(Math.atan2(bx, bz), Math.atan2(ax, az), k);
      const far = Math.hypot(bx, bz) + (Math.hypot(ax, az) - Math.hypot(bx, bz)) * k;
      _pos.set(v.x + Math.sin(turn) * far, v.y + by + (ay - by) * k, v.z + Math.cos(turn) * far);
      _tmp.set(v.x + f.look.x * c + f.look.z * sn, v.y + f.look.y, v.z - f.look.x * sn + f.look.z * c);
      _look.lerp(_tmp, k);
      fov += (f.fov - fov) * k;
    }
    if (this.snap) { this.fov = fov; this.roll = rollTarget; this.snap = false; }
    // inside the garage at the start of a drive the camera stays inside its walls (entry.js)
    if (opts.clamp) opts.clamp(_pos);
    cam.position.copy(_pos);

    // High speed: a gentle sway, not a shake. It starts at about 90 mph (40 m/s), is full by
    // about 170 mph (75 m/s), a little more on nitrous, and moves slowly (7 to 14 Hz) by about
    // a centimetre at 140 mph: two thirds of the old speed rumble there, which buzzed at 70 to
    // 130 Hz and read as the car shaking. Half as much from the driver's seat. Dynamic
    // camera style only.
    // (none from the driver's or rider's seat: the owner's rule is no camera shake, and from
    // inside the car, or over a bike's bars, any vibration of the view reads as one)
    const swayOn = this.dynamic && mode !== 'heli' && mode !== 'cinematic' && mode !== 'cockpit' && !this.ckQuat && !this.introT && !this.swingT;
    const swayTo = swayOn ? clamp((speed - 40) / 35, 0, 1) * (opts.nitro ? 1.35 : 1) : 0;
    this.sway += (swayTo - this.sway) * Math.min(1, 1.5 * dt);
    let swayRoll = 0;
    if (this.sway > 0.002) {
      const a = this.sway * (mode === 'cockpit' || mode === 'hood' ? 0.5 : 1), t = this.time;
      const sx = (Math.sin(t * 7.3) + 0.6 * Math.sin(t * 11.9 + 1.7)) / 1.6;
      const sy = (Math.sin(t * 9.1 + 0.4) + 0.5 * Math.sin(t * 13.7 + 2.2)) / 1.5;
      cam.position.x += sx * 0.016 * a;
      cam.position.y += sy * 0.011 * a;
      swayRoll = sx * 0.003 * a;
    }

    if (mode === 'heli') { cam.up.set(Math.sin(road.heading(v.z)), 0, Math.cos(road.heading(v.z))); } else cam.up.copy(UP);
    this.roll += (rollTarget - this.roll) * Math.min(1, 6 * dt);
    if (this.ckQuat && !this.introT && !this.swingT) cam.quaternion.copy(this.ckQuat);
    else {
      cam.lookAt(_look);
      if (mode !== 'heli') cam.rotateZ(this.roll + swayRoll);
    }

    this.fov += (fov - this.fov) * Math.min(1, 4 * dt);
    if (Math.abs(cam.fov - this.fov) > 0.01 || cam.near !== near) {
      cam.fov = this.fov; cam.near = near; cam.updateProjectionMatrix();
    }
    return mode;
  }

  placeRoadside(v, road, cars) {
    // Close enough that the car is large within a second or two (at 30 + 1.6 s of travel it
    // spent most of the shot as a speck 80 to 90 m off), and on the side of the road where
    // no traffic stands in the line of sight; on a tie, the car's own side.
    const z = v.z + 20 + v.speed * 1.2;
    const carLat = v.x - road.centerX(v.z);
    let side = Math.abs(carLat) > 1.5 ? Math.sign(carLat) : (Math.random() < 0.5 ? -1 : 1);
    if (cars && cars.length) {
      const blocked = (sd) => {
        const camLat = sd * (road.wallOffset - 1.0); let n = 0;
        for (const c of cars) {
          if (c.z < v.z + 3 || c.z > z - 2) continue;
          const lineLat = carLat + (camLat - carLat) * (c.z - v.z) / (z - v.z);
          if (Math.abs(c.lat - lineLat) < 1.4) n++;
        }
        return n;
      };
      const a = blocked(side), b = blocked(-side);
      if (b < a) side = -side;
    }
    const lat = side * (road.wallOffset - 1.0);
    const h = road.heading(z);
    this.shotAnchor.set(road.centerX(z) + lat * Math.cos(h), road.height(z) + 1.5, z - lat * Math.sin(h));
  }
}
