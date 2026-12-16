// Particles: tire smoke, exhaust flame, barrier sparks, crash debris, tire
// marks, and the streaks of light that rush past at speed. One draw call each.
import * as THREE from 'three';

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

function softDot() {
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, 'rgba(255,255,255,1)'); grad.addColorStop(0.45, 'rgba(255,255,255,0.5)'); grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad; g.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(c);
}

// Four lumpy cloud shapes in a 2 x 2 sheet. Each stays inside a circle, so a
// puff can be turned to any angle without its corners showing.
function puffSheet() {
  const S = 128, c = document.createElement('canvas'); c.width = c.height = S * 2;
  const g = c.getContext('2d');
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let cell = 0; cell < 4; cell++) {
    const ox = (cell % 2) * S + S / 2, oy = (cell >> 1) * S + S / 2;
    for (let i = 0; i < 16; i++) {
      const a = rnd() * Math.PI * 2, d = Math.sqrt(rnd()) * S * 0.25, r = S * (0.12 + rnd() * 0.1);
      const x = ox + Math.cos(a) * d, y = oy + Math.sin(a) * d;
      const grad = g.createRadialGradient(x, y, 0, x, y, r);
      grad.addColorStop(0, 'rgba(255,255,255,0.5)'); grad.addColorStop(0.6, 'rgba(255,255,255,0.18)'); grad.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = grad; g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
    }
  }
  return new THREE.CanvasTexture(c);
}

// A fixed pool of point sprites with per-particle size, alpha and color.
// kind 'puff': smoke and dust (cloud shapes, each turned its own way, lit from
// above). kind 'glow': flame, added to the picture, colours above 1 bloom.
class Puffs {
  constructor(scene, count, kind) {
    const glow = kind === 'glow';
    this.count = count;
    this.pos = new Float32Array(count * 3);
    this.vel = new Float32Array(count * 3);
    this.color = new Float32Array(count * 3);
    this.sizeAlpha = new Float32Array(count * 2);
    this.life = new Float32Array(count);
    this.maxLife = new Float32Array(count);
    this.grow = new Float32Array(count);
    this.size0 = new Float32Array(count);
    this.alpha0 = new Float32Array(count);
    this.gravity = new Float32Array(count);
    this.floor = new Float32Array(count).fill(-1e9);
    this.next = 0;
    const seed = new Float32Array(count * 2);
    for (let i = 0; i < count; i++) { seed[i * 2] = Math.random() * Math.PI * 2; seed[i * 2 + 1] = Math.floor(Math.random() * 4); }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aColor', new THREE.BufferAttribute(this.color, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aSizeAlpha', new THREE.BufferAttribute(this.sizeAlpha, 2).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 2));
    this.material = new THREE.ShaderMaterial({
      uniforms: { map: { value: glow ? softDot() : puffSheet() }, scale: { value: 600 }, uSheet: { value: glow ? 0 : 1 }, uTint: { value: new THREE.Color(1, 1, 1) } },
      vertexShader: `attribute vec3 aColor; attribute vec2 aSizeAlpha; attribute vec2 aSeed; uniform float scale; varying vec4 vColor; varying vec2 vSeed;
        void main(){ vSeed = aSeed; vec4 mv = modelViewMatrix * vec4(position,1.0);
          // A puff the camera drives into (its own car's spray, in rain, every frame)
          // would be drawn as large as the GPU allows: a dark square hundreds of pixels
          // wide, flickering in the middle of the picture. Fade it out before it gets
          // there, and never let one cover more than a third of the view.
          float near = smoothstep(1.6, 5.0, -mv.z);
          vColor = vec4(aColor, aSizeAlpha.y * near);
          gl_PointSize = near <= 0.0 ? 0.0 : min(aSizeAlpha.x * scale / max(0.1, -mv.z), scale * 0.3);
          gl_Position = projectionMatrix * mv; }`,
      fragmentShader: `uniform sampler2D map; uniform float uSheet; uniform vec3 uTint; varying vec4 vColor; varying vec2 vSeed;
        void main(){
          vec2 pc = gl_PointCoord; vec3 col = vColor.rgb; float a;
          if (uSheet > 0.5) {
            vec2 q = pc - 0.5; float sn = sin(vSeed.x), cs = cos(vSeed.x);
            q = vec2(cs * q.x - sn * q.y, sn * q.x + cs * q.y) + 0.5;
            if (q.x < 0.0 || q.x > 1.0 || q.y < 0.0 || q.y > 1.0) discard;
            a = texture2D(map, (q + vec2(mod(vSeed.y, 2.0), floor(vSeed.y * 0.5))) * 0.5).a;
            // Lit from above: the top of a puff catches the light, its underside does not.
            col *= mix(1.14, 0.58, pc.y) * uTint;
          } else a = texture2D(map, pc).a;
          gl_FragColor = vec4(col, vColor.a * a);
          if (gl_FragColor.a < 0.004) discard;
        }`,
      transparent: true, depthWrite: false, blending: glow ? THREE.AdditiveBlending : THREE.NormalBlending,
    });
    this.points = new THREE.Points(geo, this.material);
    this.points.frustumCulled = false;
    this.points.renderOrder = 3;
    scene.add(this.points);
    this.geo = geo;
  }

  // floor: the road height under the particle. A puff is kept from sinking into
  // it, where the road would cut it off in a hard straight line.
  emit(x, y, z, vx, vy, vz, life, size, grow, alpha, r, g, b, gravity = 0, floor = -1e9) {
    const i = this.next; this.next = (i + 1) % this.count;
    this.pos[i * 3] = x; this.pos[i * 3 + 1] = y; this.pos[i * 3 + 2] = z;
    this.vel[i * 3] = vx; this.vel[i * 3 + 1] = vy; this.vel[i * 3 + 2] = vz;
    this.color[i * 3] = r; this.color[i * 3 + 1] = g; this.color[i * 3 + 2] = b;
    this.life[i] = life; this.maxLife[i] = life; this.size0[i] = size; this.grow[i] = grow; this.alpha0[i] = alpha; this.gravity[i] = gravity; this.floor[i] = floor;
  }

  update(dt) {
    const drag = Math.exp(-1.5 * dt);
    for (let i = 0; i < this.count; i++) {
      if (this.life[i] <= 0) { this.sizeAlpha[i * 2 + 1] = 0; continue; }
      this.life[i] -= dt;
      const t = 1 - Math.max(0, this.life[i]) / this.maxLife[i];
      this.vel[i * 3 + 1] -= this.gravity[i] * dt;
      if (this.gravity[i] === 0) { this.vel[i * 3] *= drag; this.vel[i * 3 + 2] *= drag; }
      this.pos[i * 3] += this.vel[i * 3] * dt; this.pos[i * 3 + 1] += this.vel[i * 3 + 1] * dt; this.pos[i * 3 + 2] += this.vel[i * 3 + 2] * dt;
      const size = this.size0[i] + this.grow[i] * t;
      const low = this.floor[i] + size * 0.3;
      if (this.pos[i * 3 + 1] < low) this.pos[i * 3 + 1] = low;
      this.sizeAlpha[i * 2] = size;
      this.sizeAlpha[i * 2 + 1] = this.alpha0[i] * (1 - t) * Math.min(1, t * 8);
    }
    this.geo.attributes.position.needsUpdate = true;
    this.geo.attributes.aColor.needsUpdate = true;
    this.geo.attributes.aSizeAlpha.needsUpdate = true;
  }
}

// Sparks: each one a thin bright streak drawn along its own path, the way a
// camera sees a glowing grain of metal move during one frame. They fall,
// bounce off the road, and cool from white-yellow to dull red. Colours run far
// above 1, so they bloom.
class Streaks {
  constructor(scene, count) {
    this.count = count;
    this.p = new Float32Array(count * 3); this.v = new Float32Array(count * 3); this.c = new Float32Array(count * 3);
    this.life = new Float32Array(count); this.maxLife = new Float32Array(count);
    this.gravity = new Float32Array(count); this.floor = new Float32Array(count);
    this.next = 0;
    const n = count * 4;
    this.pos = new Float32Array(n * 3); this.vel = new Float32Array(n * 3); this.col = new Float32Array(n * 4);
    const corner = new Float32Array(n * 2), index = new Uint16Array(count * 6);
    for (let i = 0; i < count; i++) {
      corner.set([-1, -1, 1, -1, -1, 1, 1, 1], i * 8);
      const k = i * 4; index.set([k, k + 1, k + 2, k + 2, k + 1, k + 3], i * 6);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aVel', new THREE.BufferAttribute(this.vel, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aColor', new THREE.BufferAttribute(this.col, 4).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aCorner', new THREE.BufferAttribute(corner, 2));
    geo.setIndex(new THREE.BufferAttribute(index, 1));
    this.material = new THREE.ShaderMaterial({
      vertexShader: `attribute vec3 aVel; attribute vec4 aColor; attribute vec2 aCorner; varying vec4 vColor; varying vec2 vCorner;
        void main(){
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          vec3 along = mat3(modelViewMatrix) * aVel * 0.03;          // how far it travels while the shutter is open
          float w = max(0.011, -mv.z * 0.0015);                      // never thinner than about a pixel
          float len = length(along.xy);
          vec2 dir = len > 0.0001 ? along.xy / len : vec2(1.0, 0.0);
          mv.xy += dir * max(len, w * 1.6) * aCorner.x * 0.5 + vec2(-dir.y, dir.x) * w * aCorner.y;
          mv.z += along.z * aCorner.x * 0.5;
          vColor = aColor; vCorner = aCorner;
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: `varying vec4 vColor; varying vec2 vCorner;
        void main(){
          // bright at the head, fading down the tail, soft across
          float a = vColor.a * (1.0 - vCorner.y * vCorner.y) * smoothstep(-1.0, 0.5, vCorner.x);
          if (a < 0.004) discard;
          gl_FragColor = vec4(vColor.rgb, a);
        }`,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    });
    this.mesh = new THREE.Mesh(geo, this.material);
    this.mesh.frustumCulled = false; this.mesh.renderOrder = 4;
    scene.add(this.mesh);
    this.geo = geo;
  }

  emit(x, y, z, vx, vy, vz, life, r, g, b, gravity, floor) {
    const i = this.next; this.next = (i + 1) % this.count;
    this.p[i * 3] = x; this.p[i * 3 + 1] = y; this.p[i * 3 + 2] = z;
    this.v[i * 3] = vx; this.v[i * 3 + 1] = vy; this.v[i * 3 + 2] = vz;
    this.c[i * 3] = r; this.c[i * 3 + 1] = g; this.c[i * 3 + 2] = b;
    this.life[i] = life; this.maxLife[i] = life; this.gravity[i] = gravity; this.floor[i] = floor;
  }

  update(dt) {
    const { p, v, c, pos, vel, col } = this;
    for (let i = 0; i < this.count; i++) {
      const o = i * 3;
      let fade = 0, t = 1;
      if (this.life[i] > 0) {
        this.life[i] -= dt;
        t = 1 - Math.max(0, this.life[i]) / this.maxLife[i];
        v[o + 1] -= this.gravity[i] * dt;
        p[o] += v[o] * dt; p[o + 1] += v[o + 1] * dt; p[o + 2] += v[o + 2] * dt;
        const ground = this.floor[i] + 0.02;
        if (p[o + 1] < ground && v[o + 1] < 0) { p[o + 1] = ground; v[o + 1] *= -0.38; v[o] *= 0.7; v[o + 2] *= 0.7; }
        fade = Math.sqrt(1 - t);
      }
      // cooling: green and blue go first
      const r = c[o], g = c[o + 1] * (1 - 0.6 * t), b = c[o + 2] * (1 - 0.92 * t);
      for (let k = 0; k < 4; k++) {
        const q = (i * 4 + k) * 3, w = (i * 4 + k) * 4;
        pos[q] = p[o]; pos[q + 1] = p[o + 1]; pos[q + 2] = p[o + 2];
        vel[q] = fade > 0 ? v[o] : 0; vel[q + 1] = fade > 0 ? v[o + 1] : 0; vel[q + 2] = fade > 0 ? v[o + 2] : 0;
        col[w] = r; col[w + 1] = g; col[w + 2] = b; col[w + 3] = fade;
      }
    }
    this.geo.attributes.position.needsUpdate = true;
    this.geo.attributes.aVel.needsUpdate = true;
    this.geo.attributes.aColor.needsUpdate = true;
  }
}

// Rain: a box of falling drops that travels with the camera. Every drop is a
// short line drawn along the way it appears to move, which at speed is mostly
// toward the camera. The drops are fixed in the world and wrap round the box,
// so driving through them looks like driving through rain, not dragging it along.
// After dark the drops catch the light: the street lamps (scene.userData.hsRainLamps,
// from the World) and the player's headlamp (a SpotLight handed to update) light the
// ones in their cones, and a second set of drops falls in the cone under each lamp
// near the road out to a hundred metres or so, so the rain shows in the lamplight
// far ahead, as it does on a wet night, where the box round the camera does not reach.
const LAMPS_MAX = 12;
const RAIN_LIGHT = `
  uniform vec3 uLamps[${LAMPS_MAX}], uLampCol;
  uniform float uLampN;
  uniform vec4 uHead, uHeadDir;     // headlamp: position, strength; direction, cos of its cone
  vec3 hsDropLight(vec3 w) {
    vec3 c = vec3(0.0);
    for (int i = 0; i < ${LAMPS_MAX}; i++) {
      if (float(i) >= uLampN) break;
      vec3 d = w - uLamps[i];
      float dd = dot(d, d);
      // the lantern faces down: its light reaches the drops under it, a wide cone
      c += uLampCol * (smoothstep(0.15, 0.55, -d.y * inversesqrt(dd + 0.01)) * 24.0 / (dd + 2.0));
    }
    if (uHead.w > 0.0) {
      vec3 h = w - uHead.xyz;
      float hh = dot(h, h), cs = dot(h, uHeadDir.xyz) * inversesqrt(hh + 1e-4);
      c += vec3(1.0, 0.94, 0.85) * (uHead.w * smoothstep(uHeadDir.w, uHeadDir.w + 0.06, cs) / (hh * sqrt(hh) + 1.0));
    }
    return c;
  }`;
class Rain {
  constructor(scene, count = 1600, coneDrops = 110) {
    this.scene = scene;
    const seed = new Float32Array(count * 2 * 4), end = new Float32Array(count * 2);
    for (let i = 0; i < count; i++) {
      const a = Math.random(), b = Math.random(), c = Math.random(), d = Math.random();
      for (let k = 0; k < 2; k++) { seed.set([a, b, c, d], (i * 2 + k) * 4); end[i * 2 + k] = k; }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(count * 6), 3));     // unused: the shader places every drop
    geo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 4));
    geo.setAttribute('aEnd', new THREE.BufferAttribute(end, 1));
    const light = {
      uLamps: { value: Array.from({ length: LAMPS_MAX }, () => new THREE.Vector3()) }, uLampCol: { value: new THREE.Color(0, 0, 0) }, uLampN: { value: 0 },
      uHead: { value: new THREE.Vector4() }, uHeadDir: { value: new THREE.Vector4(0, 0, 1, 0.9) },
    };
    this.lightU = light;           // the lamps' and headlamp's uniforms, shared by both sets of drops
    this.material = new THREE.ShaderMaterial({
      uniforms: Object.assign({
        uCam: { value: new THREE.Vector3() }, uFall: { value: new THREE.Vector3(1.2, -9.5, 0.4) }, uSlant: { value: new THREE.Vector3(0, -9.5, 0) },
        uTime: { value: 0 }, uAmount: { value: 0 }, uColor: { value: new THREE.Color(0.8, 0.85, 0.92) }, uBox: { value: new THREE.Vector3(34, 20, 34) },
      }, light),
      vertexShader: `attribute vec4 aSeed; attribute float aEnd;
        uniform vec3 uCam, uFall, uSlant, uBox; uniform float uTime, uAmount;
        varying float vAlpha; varying vec3 vLit;
        ${RAIN_LIGHT}
        void main(){
          vec3 p = aSeed.xyz * uBox + uFall * uTime;
          p = mod(p - uCam + uBox * 0.5, uBox) - uBox * 0.5;        // wrapped into the box round the camera
          float d = length(p.xz);
          // how far a drop travels across the picture while the shutter is open
          float speed = length(uSlant);
          vec3 streak = uSlant / max(speed, 0.001) * clamp(speed * 0.02, 0.22, 1.9);
          vec3 p0 = p;
          p -= streak * aEnd;
          // (and none within a couple of metres of the lens, where a streak crosses the whole picture)
          vAlpha = step(aSeed.w, uAmount) * smoothstep(uBox.x * 0.5, uBox.x * 0.32, d) * smoothstep(0.5, 2.5, d) * smoothstep(1.6, 3.2, length(p0)) * (1.0 - 0.75 * aEnd);
          vLit = uLampN > 0.0 || uHead.w > 0.0 ? hsDropLight(p + uCam) * 0.09 : vec3(0.0);
          gl_Position = projectionMatrix * viewMatrix * vec4(p + uCam, 1.0);
        }`,
      fragmentShader: `uniform vec3 uColor; varying float vAlpha; varying vec3 vLit;
        void main(){ if (vAlpha < 0.004) discard; float l = max(vLit.r, max(vLit.g, vLit.b)); gl_FragColor = vec4(uColor + vLit, vAlpha * (0.34 + 0.4 * min(l, 1.0))); }`,
      transparent: true, depthWrite: false,
    });
    this.lines = new THREE.LineSegments(geo, this.material);
    this.lines.frustumCulled = false; this.lines.renderOrder = 4; this.lines.visible = false;
    scene.add(this.lines);

    // Drops in the lamps' cones: coneDrops per lamp, each with its place in the cone,
    // its phase in the fall and its brightness; drawn added to the picture (the alpha
    // is left alone: the wet road's mirror reads it, post.js).
    const n = LAMPS_MAX * coneDrops, cs = new Float32Array(n * 2 * 4), ce = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) {
      const a = Math.random(), b = Math.random(), c = Math.random(), lamp = Math.floor(i / coneDrops);
      for (let k = 0; k < 2; k++) { cs.set([a, b, c, lamp], (i * 2 + k) * 4); ce[i * 2 + k] = k; }
    }
    const cg = new THREE.BufferGeometry();
    cg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 6), 3));
    cg.setAttribute('aSeed', new THREE.BufferAttribute(cs, 4));
    cg.setAttribute('aEnd', new THREE.BufferAttribute(ce, 1));
    this.coneMaterial = new THREE.ShaderMaterial({
      uniforms: Object.assign({ uFall: this.material.uniforms.uFall, uSlant: this.material.uniforms.uSlant, uTime: this.material.uniforms.uTime, uAmount: this.material.uniforms.uAmount, uCam: this.material.uniforms.uCam }, light),
      vertexShader: `attribute vec4 aSeed; attribute float aEnd;
        uniform vec3 uFall, uSlant, uCam; uniform float uTime, uAmount;
        uniform vec3 uLamps[${LAMPS_MAX}], uLampCol; uniform float uLampN;
        varying vec3 vLit;
        void main(){
          vLit = vec3(0.0);
          if (aSeed.w >= uLampN) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
          vec3 L = uLamps[int(aSeed.w)];
          // falling from the lantern to the ground (9 m), wrapping; spread over a cone
          // that widens as it goes down, drifting with the wind as the other drops do
          float h = fract(aSeed.y - uTime * -uFall.y / 9.0) * 9.0 + 0.4;
          float r = (0.25 + 0.62 * h) * sqrt(aSeed.x), a = aSeed.z * 6.2832 + h * 0.3;
          vec3 p = L + vec3(cos(a) * r, -h, sin(a) * r) + vec3(uFall.x, 0.0, uFall.z) * (h / -uFall.y);
          // its streak: the fall, and only some of the camera's own motion (a lamp's cone is
          // seen from afar, where the fall is what the eye follows)
          vec3 sl = uFall - (uFall - uSlant) * 0.3;
          float speed = length(sl);
          p -= sl / max(speed, 0.001) * clamp(speed * 0.045, 0.3, 1.0) * aEnd;
          // the light on it: the lamp's (falling off with distance and toward the cone's edge),
          // thinned out with the rain, and fading in past the box of drops round the camera
          float far = smoothstep(9.0, 18.0, length(p.xz - uCam.xz));
          float k = step(aSeed.x * 0.85, uAmount) * (1.0 - aSeed.x * aSeed.x) * 24.0 / (h * h + 2.0) * far * (1.0 - 0.7 * aEnd);
          vLit = uLampCol * k * 0.09;
          gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
        }`,
      fragmentShader: `varying vec3 vLit; void main(){ if (max(vLit.r, max(vLit.g, vLit.b)) < 0.002) discard; gl_FragColor = vec4(vLit, 1.0); }`,
      transparent: true, depthWrite: false,
      blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
    });
    this.cones = new THREE.LineSegments(cg, this.coneMaterial);
    this.cones.frustumCulled = false; this.cones.renderOrder = 4; this.cones.visible = false;
    scene.add(this.cones);
    this.time = 0;
    this.amount = 0;
    this.last = new THREE.Vector3();
    this.camVel = new THREE.Vector3();
    this.primed = false;
  }

  // amount 0..1: how hard it rains here (0 under cover). light 0 night .. 1 day.
  // headlamp: the player's SpotLight (optional), lighting the drops in its beam.
  update(dt, camera, amount, light, headlamp) {
    this.amount += (amount - this.amount) * Math.min(1, 3 * dt);
    const u = this.material.uniforms;
    const pos = camera.position;
    // The camera's own speed, smoothed: a cut or a teleport must not smear the rain.
    if (this.primed && dt > 0) {
      const jump = pos.distanceTo(this.last);
      if (jump < 12) this.camVel.lerp(_rv.copy(pos).sub(this.last).divideScalar(dt), Math.min(1, 8 * dt));
    }
    this.last.copy(pos); this.primed = true;
    if (this.amount < 0.01) { this.lines.visible = false; this.cones.visible = false; return; }
    this.lines.visible = true;
    this.time += dt;
    u.uTime.value = this.time % 600;
    u.uCam.value.copy(pos);
    u.uSlant.value.copy(u.uFall.value).sub(this.camVel);
    u.uAmount.value = this.amount;
    const k = 0.22 + 0.78 * light;
    u.uColor.value.setRGB(0.8 * k, 0.85 * k, 0.92 * k);
    // the lamps near the camera (the World's list), and the headlamp
    const L = this.lightU, R = this.scene.userData && this.scene.userData.hsRainLamps;
    const n = R ? Math.min(R.n, LAMPS_MAX) : 0;
    for (let i = 0; i < n; i++) L.uLamps.value[i].set(R.pos[i * 3], R.pos[i * 3 + 1], R.pos[i * 3 + 2]);
    L.uLampN.value = n;
    if (n) L.uLampCol.value.copy(R.col);
    this.cones.visible = n > 0;
    L.uHead.value.w = 0;
    if (headlamp && headlamp.intensity > 0 && headlamp.parent) {
      headlamp.getWorldPosition(_hp); headlamp.target.getWorldPosition(_ht);
      _ht.sub(_hp).normalize();
      // its strength as three lights a surface (decay 1.5), so the beam lights drops as it lights the road
      L.uHead.value.set(_hp.x, _hp.y, _hp.z, headlamp.intensity * 0.5);
      L.uHeadDir.value.set(_ht.x, _ht.y, _ht.z, Math.cos(headlamp.angle));
    }
  }
}
const _hp = new THREE.Vector3(), _ht = new THREE.Vector3();
const _rv = new THREE.Vector3();

// Crash debris: a handful of small shards of trim and paint that tumble away,
// bounce on the road and lie there a moment before they are cleared.
const _dm = new THREE.Matrix4(), _dq = new THREE.Quaternion(), _de = new THREE.Euler(), _dp = new THREE.Vector3(), _ds = new THREE.Vector3(), _dc = new THREE.Color();
class Debris {
  constructor(scene, count = 40) {
    this.count = count;
    this.p = new Float32Array(count * 3); this.v = new Float32Array(count * 3);
    this.rot = new Float32Array(count * 3); this.spin = new Float32Array(count * 3);
    this.life = new Float32Array(count); this.size = new Float32Array(count); this.floor = new Float32Array(count);
    this.next = 0; this.live = 0;
    this.mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(0.17, 0.022, 0.09), new THREE.MeshStandardMaterial({ roughness: 0.5, metalness: 0.25 }), count);
    this.mesh.frustumCulled = false; this.mesh.castShadow = false; this.mesh.receiveShadow = false;
    _dm.makeScale(0, 0, 0);
    for (let i = 0; i < count; i++) { this.mesh.setMatrixAt(i, _dm); this.mesh.setColorAt(i, _dc.set(0x111111)); }
    this.mesh.visible = false;
    scene.add(this.mesh);
  }

  emit(x, y, z, vx, vy, vz, life, size, color, floor) {
    const i = this.next; this.next = (i + 1) % this.count;
    this.p[i * 3] = x; this.p[i * 3 + 1] = y; this.p[i * 3 + 2] = z;
    this.v[i * 3] = vx; this.v[i * 3 + 1] = vy; this.v[i * 3 + 2] = vz;
    for (let k = 0; k < 3; k++) { this.rot[i * 3 + k] = Math.random() * 6.28; this.spin[i * 3 + k] = (Math.random() - 0.5) * 26; }
    this.life[i] = life; this.size[i] = size; this.floor[i] = floor;
    this.mesh.setColorAt(i, color);
    this.mesh.instanceColor.needsUpdate = true;
  }

  update(dt) {
    let live = 0;
    const { p, v, rot, spin } = this;
    for (let i = 0; i < this.count; i++) {
      if (this.life[i] <= 0) continue;
      const o = i * 3;
      this.life[i] -= dt;
      if (this.life[i] <= 0) { _dm.makeScale(0, 0, 0); this.mesh.setMatrixAt(i, _dm); live++; continue; }
      v[o + 1] -= 14 * dt;
      p[o] += v[o] * dt; p[o + 1] += v[o + 1] * dt; p[o + 2] += v[o + 2] * dt;
      const ground = this.floor[i] + 0.02;
      if (p[o + 1] < ground) {
        p[o + 1] = ground;
        if (v[o + 1] < -1.2) { v[o + 1] *= -0.32; v[o] *= 0.62; v[o + 2] *= 0.62; for (let k = 0; k < 3; k++) spin[o + k] *= 0.5; }
        else { v[o + 1] = 0; const f = Math.exp(-5 * dt); v[o] *= f; v[o + 2] *= f; for (let k = 0; k < 3; k++) spin[o + k] *= f; }
      }
      for (let k = 0; k < 3; k++) rot[o + k] += spin[o + k] * dt;
      const s = this.size[i] * Math.min(1, this.life[i] / 0.35);       // shrink away at the end
      _dm.compose(_dp.set(p[o], p[o + 1], p[o + 2]), _dq.setFromEuler(_de.set(rot[o], rot[o + 1], rot[o + 2])), _ds.set(s, s, s));
      this.mesh.setMatrixAt(i, _dm);
      live++;
    }
    if (live > 0 || this.live > 0) this.mesh.instanceMatrix.needsUpdate = true;
    this.live = live;
    this.mesh.visible = live > 0;
  }
}

// Parts that come off in a crash (2026-11-21; damage.js decides which): bumper pieces, a
// bonnet, mirrors, number plates, wheel trims. Larger than the shards, they fly with the
// car's momentum, tumble, bounce, slide to a stop and lie on the road for half a minute.
// One instanced mesh per shape, a few draw calls in all, nothing drawn while none are out.
const PART_SHAPES = {
  bumper: () => new THREE.BoxGeometry(1.3, 0.26, 0.16),
  panel: () => new THREE.BoxGeometry(1.25, 0.045, 0.95),
  small: () => new THREE.BoxGeometry(0.22, 0.13, 0.12),
  plate: () => new THREE.BoxGeometry(0.52, 0.12, 0.012),
  disc: () => new THREE.CylinderGeometry(0.2, 0.2, 0.035, 14).rotateZ(Math.PI / 2),
};
class Parts {
  constructor(scene, perShape = 10) {
    this.sets = {};
    this.n = perShape;
    for (const k of Object.keys(PART_SHAPES)) {
      const mat = new THREE.MeshStandardMaterial({ roughness: k === 'plate' ? 0.45 : 0.38, metalness: k === 'disc' ? 0.7 : 0.3 });
      const mesh = new THREE.InstancedMesh(PART_SHAPES[k](), mat, perShape);
      mesh.frustumCulled = false; mesh.castShadow = false; mesh.receiveShadow = false;
      _dm.makeScale(0, 0, 0);
      for (let i = 0; i < perShape; i++) { mesh.setMatrixAt(i, _dm); mesh.setColorAt(i, _dc.set(0x111111)); }
      // kept visible with no instances drawn (count 0) rather than hidden, so its shader is built
      // with the rest at load: hidden, the first part to fly off cost a frame to compile it
      mesh.count = 0;
      scene.add(mesh);
      this.sets[k] = { mesh, next: 0, live: 0, p: new Float32Array(perShape * 3), v: new Float32Array(perShape * 3), rot: new Float32Array(perShape * 3), spin: new Float32Array(perShape * 3),
        life: new Float32Array(perShape), floor: new Float32Array(perShape), size: new Float32Array(perShape), rest: new Uint8Array(perShape) };
    }
  }

  emit(shape, x, y, z, vx, vy, vz, color, floor, size = 1, yaw = 0) {
    const S = this.sets[shape];
    if (!S) return;
    const i = S.next; S.next = (i + 1) % this.n;
    const o = i * 3;
    S.p[o] = x; S.p[o + 1] = y; S.p[o + 2] = z;
    S.v[o] = vx; S.v[o + 1] = vy; S.v[o + 2] = vz;
    S.rot[o] = (Math.random() - 0.5) * 0.6; S.rot[o + 1] = yaw; S.rot[o + 2] = (Math.random() - 0.5) * 0.6;
    for (let k = 0; k < 3; k++) S.spin[o + k] = (Math.random() - 0.5) * (shape === 'panel' ? 9 : 16);
    S.life[i] = 28 + Math.random() * 6; S.floor[i] = floor; S.size[i] = size; S.rest[i] = 0;
    S.mesh.setColorAt(i, color);
    S.mesh.instanceColor.needsUpdate = true;
  }

  clear() { for (const S of Object.values(this.sets)) { S.life.fill(0); S.live = 1; } }

  update(dt) {
    for (const S of Object.values(this.sets)) {
      let live = 0, moved = false;
      const { p, v, rot, spin } = S;
      for (let i = 0; i < this.n; i++) {
        if (S.life[i] <= 0) continue;
        const o = i * 3;
        S.life[i] -= dt;
        if (S.life[i] <= 0) { _dm.makeScale(0, 0, 0); S.mesh.setMatrixAt(i, _dm); moved = true; continue; }
        live++;
        if (S.rest[i] && S.life[i] > 1) continue;        // lying still: nothing to redraw
        v[o + 1] -= 9.81 * dt;
        p[o] += v[o] * dt; p[o + 1] += v[o + 1] * dt; p[o + 2] += v[o + 2] * dt;
        const ground = S.floor[i] + 0.03;
        if (p[o + 1] < ground) {
          p[o + 1] = ground;
          if (v[o + 1] < -1.5) {
            v[o + 1] *= -0.3; v[o] *= 0.7; v[o + 2] *= 0.7;
            for (let k = 0; k < 3; k++) spin[o + k] *= 0.55;
          } else {
            // sliding on the tarmac: friction, and it settles flat
            v[o + 1] = 0;
            const f = Math.exp(-2.6 * dt);
            v[o] *= f; v[o + 2] *= f; spin[o + 1] *= f; spin[o] = 0; spin[o + 2] = 0;
            rot[o] *= Math.exp(-10 * dt); rot[o + 2] *= Math.exp(-10 * dt);
            if (Math.hypot(v[o], v[o + 2]) < 0.15) { S.rest[i] = 1; v[o] = 0; v[o + 2] = 0; }
          }
        }
        for (let k = 0; k < 3; k++) rot[o + k] += spin[o + k] * dt;
        const sz = S.size[i] * Math.min(1, S.life[i]);
        _dm.compose(_dp.set(p[o], p[o + 1], p[o + 2]), _dq.setFromEuler(_de.set(rot[o], rot[o + 1], rot[o + 2])), _ds.set(sz, sz, sz));
        S.mesh.setMatrixAt(i, _dm);
        moved = true;
      }
      if (moved) S.mesh.instanceMatrix.needsUpdate = true;
      S.live = live;
      S.mesh.count = live > 0 ? this.n : 0;
    }
  }
}

// Tire marks: a strip of dark quads laid on the road behind sliding tires.
// A fixed ring of segments: the oldest are overwritten, so nothing grows.
class SkidMarks {
  constructor(scene, max = 480) {
    this.max = max;
    this.pos = new Float32Array(max * 12);
    this.col = new Float32Array(max * 16);
    const index = new Uint16Array(max * 6);
    for (let i = 0; i < max; i++) { const v = i * 4; index.set([v, v + 1, v + 2, v + 2, v + 1, v + 3], i * 6); }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('color', new THREE.BufferAttribute(this.col, 4).setUsage(THREE.DynamicDrawUsage));
    geo.setIndex(new THREE.BufferAttribute(index, 1));
    this.mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 }));
    this.mesh.frustumCulled = false; this.mesh.renderOrder = 1;
    scene.add(this.mesh);
    this.geo = geo;
    this.head = 0;
    this.prev = [null, null];        // last edge points per wheel: [lx, ly, lz, rx, ry, rz]
    this.store = [new Float32Array(6), new Float32Array(6)];
  }

  // One wheel's contact patch this frame. alpha 0 lifts the pen.
  lay(wheel, x, y, z, px, pz, half, alpha) {
    const cur = this.store[wheel];
    const lx = x + px * half, lz = z + pz * half, rx = x - px * half, rz = z - pz * half;
    const prev = this.prev[wheel];
    if (alpha <= 0) { this.prev[wheel] = null; return; }
    if (prev) {
      const dx = lx - prev[0], dz = lz - prev[2], d2 = dx * dx + dz * dz;
      if (d2 < 0.2) return;                               // wait until the car has moved enough
      if (d2 < 60) {
        const i = this.head; this.head = (i + 1) % this.max;
        const p = this.pos, c = this.col, o = i * 12, q = i * 16;
        p[o] = prev[0]; p[o + 1] = prev[1]; p[o + 2] = prev[2];
        p[o + 3] = prev[3]; p[o + 4] = prev[4]; p[o + 5] = prev[5];
        p[o + 6] = lx; p[o + 7] = y; p[o + 8] = lz;
        p[o + 9] = rx; p[o + 10] = y; p[o + 11] = rz;
        for (let k = 0; k < 4; k++) { c[q + k * 4] = 0.02; c[q + k * 4 + 1] = 0.02; c[q + k * 4 + 2] = 0.02; c[q + k * 4 + 3] = alpha; }
        this.geo.attributes.position.needsUpdate = true;
        this.geo.attributes.color.needsUpdate = true;
      }
    }
    cur[0] = lx; cur[1] = y; cur[2] = lz; cur[3] = rx; cur[4] = y; cur[5] = rz;
    this.prev[wheel] = cur;
  }
}

export class Effects {
  constructor(scene) {
    this.marks = new SkidMarks(scene);
    this.smoke = new Puffs(scene, 440, 'puff');
    this.rain = new Rain(scene);
    this.sprayAcc = 0;
    this.flame = new Puffs(scene, 160, 'glow');      // 48 until 2026-11-21: engine fires share it now
    this.sparks = new Streaks(scene, 200);
    this.debris = new Debris(scene, 40);
    this.parts = new Parts(scene);
    this.burnAcc = new Map();      // per burning or smoking car: the fraction of a puff owed
    this.fireAcc = new Map();      // and of a flame
    this.smokeAcc = 0;
    this.clock = 0; this.lastImpact = -10;
    this.light = 1;       // 0 night .. 1 day: smoke takes the ambient brightness

    // Speed streaks: thin additive lines that fly past the camera.
    const N = 36;
    this.streakN = N;
    this.streakPos = new Float32Array(N * 6);
    this.streakSeed = new Float32Array(N * 3);
    for (let i = 0; i < N; i++) {
      this.streakSeed[i * 3] = (-0.25 + Math.random() * 1.5) * Math.PI;   // angle: sides and top, never under the car
      this.streakSeed[i * 3 + 1] = 5 + Math.random() * 9;                  // distance from the view axis
      this.streakSeed[i * 3 + 2] = Math.random();                          // phase
    }
    const sg = new THREE.BufferGeometry();
    sg.setAttribute('position', new THREE.BufferAttribute(this.streakPos, 3).setUsage(THREE.DynamicDrawUsage));
    this.streakMat = new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, depthTest: false });
    this.streaks = new THREE.LineSegments(sg, this.streakMat);
    this.streaks.frustumCulled = false; this.streaks.renderOrder = 4;
    scene.add(this.streaks);
    this.streakPhase = 0;
  }

  setPixelScale(heightPx, fovDeg) {
    const s = heightPx / (2 * Math.tan((fovDeg * Math.PI) / 360));
    this.smoke.material.uniforms.scale.value = s;
    this.flame.material.uniforms.scale.value = s;
  }

  // Smoke from the rear tires while sliding.
  tireSmoke(dt, v, amount) {
    if (amount <= 0.05) return;
    this.smokeAcc += dt * (18 + 50 * amount);
    const sin = Math.sin(v.yaw), cos = Math.cos(v.yaw);
    const shade = 0.05 + 0.68 * this.light;     // unlit puffs: nearly black at night, pale grey by day
    while (this.smokeAcc >= 1) {
      this.smokeAcc -= 1;
      const side = Math.random() < 0.5 ? -1 : 1;
      const lx = side * (v.width / 2 - 0.15), lz = -v.wheelbase / 2;
      const x = v.x + cos * lx + sin * lz, z = v.z - sin * lx + cos * lz;
      this.smoke.emit(x, v.y + 0.15, z,
        v.vx * 0.18 + (Math.random() - 0.5) * 1.5, 0.7 + Math.random() * 0.9, v.vz * 0.18 + (Math.random() - 0.5) * 1.5,
        0.9 + Math.random() * 0.8, 0.6, 2.8 + amount * 2.2, 0.1 + 0.16 * amount, shade, shade, shade * 1.02, 0, v.y);
    }
  }

  // Spray thrown up behind the wheels on a wet road. v: any moving thing with
  // x, y, z, vx, vz, yaw, width, wheelbase (the player's pose, a rival, a
  // traffic car through sprayAt). wet 0..1.
  spray(dt, v, wet) {
    const speed = Math.hypot(v.vx, v.vz);
    if (wet < 0.15 || speed < 9) return;
    this.sprayAcc += dt * Math.min(46, speed * 0.9) * wet;
    const sin = Math.sin(v.yaw), cos = Math.cos(v.yaw);
    while (this.sprayAcc >= 1) {
      this.sprayAcc -= 1;
      const lx = (Math.random() < 0.5 ? -1 : 1) * (v.width / 2 - 0.2), lz = -v.wheelbase / 2 - 0.3;
      this.sprayAt(v.x + cos * lx + sin * lz, v.y, v.z - sin * lx + cos * lz, v.vx, v.vz, wet);
    }
  }

  // One puff of spray at a point on the road, from something moving at (vx, vz).
  // car (optional): the traffic car throwing it ({ z, length, width, height, v });
  // a lorry throws a wall of it, from every axle up past its mudflaps, that
  // hangs a while. After dark the spray behind a car takes a little of its tail
  // lights' red.
  sprayAt(x, y, z, vx, vz, wet, car) {
    const dark = 1 - this.light;
    const shade = (0.1 + 0.62 * this.light) * (0.9 + Math.random() * 0.2);
    const r = shade + 0.16 * dark, g = shade * 1.02 + 0.02 * dark, b = shade * 1.06 + 0.02 * dark;
    this.smoke.emit(x, y + 0.2, z, vx * 0.42 + (Math.random() - 0.5) * 1.6, 0.9 + Math.random() * 1.3, vz * 0.42 + (Math.random() - 0.5) * 1.6,
      0.55 + Math.random() * 0.5, 0.5, 2.6 + Math.random() * 1.4, (0.05 + 0.07 * Math.random()) * wet, r, g, b, 0, y);
    if (!car || car.length < 6) return;
    // a lorry: three more puffs, larger, denser and higher, from along its wheels and
    // behind its tail, where the wake rolls them up and holds them
    const sp = Math.hypot(vx, vz), hx = sp > 0.1 ? vx / sp : 0, hz = sp > 0.1 ? vz / sp : 1;
    for (let i = 0; i < 3; i++) {
      const back = 2.2 - car.length * (i === 0 ? 0.5 + 0.12 * Math.random() : i === 1 ? 0.5 : 0.15 + 0.3 * Math.random()), side = (Math.random() - 0.5) * ((car.width || 2.4) + 0.6);
      const px = x + hx * back + hz * side, pz = z + hz * back - hx * side;
      this.smoke.emit(px, y + 0.4 + Math.random() * (i === 0 ? 2.2 : 0.9), pz, vx * (i === 0 ? 0.7 : 0.55) + (Math.random() - 0.5) * 2, 0.7 + Math.random() * 1.8, vz * (i === 0 ? 0.7 : 0.55) + (Math.random() - 0.5) * 2,
        1.1 + Math.random() * 0.9, 1.5, 6 + Math.random() * 3, (0.09 + 0.09 * Math.random()) * wet, r, g, b, 0, y);
    }
  }

  // Rain round the camera. amount 0..1 (0 under a roof).
  // headlamp: the player's SpotLight, if any (it lights the drops in its beam after dark).
  rainfall(dt, camera, amount, headlamp) { this.rain.update(dt, camera, amount, this.light, headlamp); }

  // Rubber on the road under the rear tires while they slide. amount 0..1.
  skid(v, amount) {
    const speed = Math.hypot(v.vx, v.vz);
    const alpha = speed > 4 ? Math.min(0.62, amount * 0.75) : 0;
    const sin = Math.sin(v.yaw), cos = Math.cos(v.yaw);
    // Across the direction of travel, so a sideways car still leaves tire-width lines.
    const px = speed > 0.5 ? v.vz / speed : cos, pz = speed > 0.5 ? -v.vx / speed : -sin;
    const lz = -v.wheelbase / 2;
    const track = v.width > 1.2 ? v.width / 2 - 0.2 : 0;       // a bike leaves one line
    for (let i = 0; i < 2; i++) {
      if (i === 1 && track === 0) { this.marks.lay(1, 0, 0, 0, 0, 0, 0, 0); break; }
      const lx = (i === 0 ? 1 : -1) * track;
      this.marks.lay(i, v.x + cos * lx + sin * lz, v.y + 0.025, v.z - sin * lx + cos * lz, px, pz, 0.13, alpha);
    }
  }

  // A pop of flame from the exhausts when the throttle snaps shut at high revs.
  backfire(v) {
    const sin = Math.sin(v.yaw), cos = Math.cos(v.yaw);
    for (const side of [-0.42, 0.42]) {
      const lz = -v.length / 2 - 0.05;
      const x = v.x + cos * side + sin * lz, z = v.z - sin * side + cos * lz;
      for (let i = 0; i < 2; i++) {
        this.flame.emit(x, v.y + 0.33, z, v.vx * 0.94 - sin * (1.5 + Math.random() * 2.5), 0.1 + Math.random() * 0.3, v.vz * 0.94 - cos * (1.5 + Math.random() * 2.5),
          0.07 + Math.random() * 0.05, 0.16, 0.22, 0.8, 3.6, 1.7 + Math.random() * 0.7, 0.4, 0);
      }
    }
  }

  // Blue flame out of the exhausts while the nitrous is open.
  nitroFlame(v) {
    const sin = Math.sin(v.yaw), cos = Math.cos(v.yaw);
    for (const side of [-0.45, 0.45]) {
      const lz = -v.length / 2 - 0.05;
      const x = v.x + cos * side + sin * lz, z = v.z - sin * side + cos * lz;
      this.flame.emit(x, v.y + 0.34, z, v.vx * 0.9 - sin * 3, 0.1, v.vz * 0.9 - cos * 3,
        0.09 + Math.random() * 0.06, 0.34, 0.5, 0.9, 1.1, 1.9, 3.2, 0);
    }
  }

  // Sparks where the body grinds a barrier.
  scrape(v, road, side, amount) {
    if (amount < 0.15 || Math.random() > amount * 0.9) return;
    const h = road.heading(v.z);
    const x = road.centerX(v.z) + side * (road.wallOffset - 0.05) * Math.cos(h) + Math.sin(h) * (Math.random() - 0.5) * v.length;
    const z = v.z - side * (road.wallOffset - 0.05) * Math.sin(h) + Math.cos(h) * (Math.random() - 0.5) * v.length;
    // Thrown back and away from the wall: the car moves on, the sparks do not keep up.
    for (let i = 0; i < 3; i++) {
      const hot = (3.5 + Math.random() * 4) * (0.5 + 0.5 * this.light);
      this.sparks.emit(x, v.y + 0.3 + Math.random() * 0.45, z,
        v.vx * 0.5 - side * Math.cos(h) * (1.5 + Math.random() * 5), 0.5 + Math.random() * 3.5, v.vz * 0.5 + (Math.random() - 0.5) * 6,
        0.3 + Math.random() * 0.45, hot, hot * (0.62 + Math.random() * 0.2), hot * 0.28, 11, v.y);
    }
  }

  // Two cars rubbing flanks: a short spray of sparks from between them, nothing more.
  swipe(x, y, z, vx, vz) {
    const glare = 0.5 + 0.5 * this.light;
    for (let i = 0; i < 7; i++) {
      const hot = (3 + Math.random() * 3.5) * glare;
      this.sparks.emit(x + (Math.random() - 0.5) * 0.3, y + 0.35 + Math.random() * 0.5, z + (Math.random() - 0.5) * 2.2,
        vx * 0.55 + (Math.random() - 0.5) * 3, 0.5 + Math.random() * 2.5, vz * 0.55 + (Math.random() - 0.5) * 5,
        0.25 + Math.random() * 0.4, hot, hot * 0.66, hot * 0.27, 12, y);
    }
  }

  // A burst at a point of impact: sparks, a few glints of glass, dust and
  // smoke, and shards of trim. paint: the hitting car's colour (a THREE.Color), for some of the shards.
  impact(x, y, z, vx, vz, intensity, paint) {
    // Two cars stay in contact for many physics steps and each one reports a
    // hit. Only the first throws the full burst; the rest, until the contact
    // has been over for a moment, add a few grinding sparks. Stacked, the
    // bursts are one white blob after dark.
    const fresh = this.clock - this.lastImpact > 0.35;
    this.lastImpact = this.clock;
    if (!fresh) {
      const hot = (3 + Math.random() * 3) * (0.5 + 0.5 * this.light);
      if (Math.random() < 0.35) this.sparks.emit(x + (Math.random() - 0.5), y + 0.3 + Math.random() * 0.4, z + (Math.random() - 0.5), vx * 0.6 + (Math.random() - 0.5) * 6, 0.5 + Math.random() * 3, vz * 0.6 + (Math.random() - 0.5) * 6,
        0.3 + Math.random() * 0.4, hot, hot * 0.68, hot * 0.26, 12, y);
      return;
    }
    const n = Math.round(clamp(intensity * 3, 8, 46));
    // In the dark the same sparks bloom far wider: turn them down so a crash is a
    // shower of sparks, not a white flash.
    const glare = 0.5 + 0.5 * this.light;
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, s = 2 + Math.random() * (5 + intensity * 0.5), hot = (3 + Math.random() * 4.5) * glare;
      this.sparks.emit(x + (Math.random() - 0.5) * 0.7, y + 0.3 + Math.random() * 0.5, z + (Math.random() - 0.5) * 0.7, vx * 0.6 + Math.cos(a) * s, 1 + Math.random() * 6, vz * 0.6 + Math.sin(a) * s,
        0.35 + Math.random() * 0.6, hot, hot * (0.6 + Math.random() * 0.22), hot * 0.26, 12, y);
    }
    for (let i = 0; i < 7; i++) {                       // glass: small cold glints
      const a = Math.random() * Math.PI * 2, s = 1 + Math.random() * 5;
      this.sparks.emit(x, y + 0.6 + Math.random() * 0.5, z, vx * 0.7 + Math.cos(a) * s, 1.5 + Math.random() * 3, vz * 0.7 + Math.sin(a) * s,
        0.5 + Math.random() * 0.5, 2.2 * glare, 2.6 * glare, 3.0 * glare, 13, y);
    }
    const shade = 0.06 + 0.7 * this.light;
    for (let i = 0; i < 10; i++) {
      const dust = i % 3 === 0 ? 1 : 0;                 // every third puff is road dust, the rest smoke
      const k = shade * (dust ? 1.05 : 0.62 + Math.random() * 0.25);
      this.smoke.emit(x + (Math.random() - 0.5) * 1.4, y + 0.4 + Math.random() * 0.5, z + (Math.random() - 0.5) * 1.4,
        vx * 0.32 + (Math.random() - 0.5) * 4, 0.8 + Math.random() * 2.2, vz * 0.32 + (Math.random() - 0.5) * 4,
        1.1 + Math.random() * 1.1, 0.7 + Math.random() * 0.5, 2.2 + Math.random() * 1.6, 0.2 + Math.random() * 0.12, k, k * (dust ? 0.93 : 1), k * (dust ? 0.82 : 1.02), 0, y);
    }
    const shards = Math.round(clamp(intensity * 0.7, 3, 12));
    for (let i = 0; i < shards; i++) {
      const a = Math.random() * Math.PI * 2, s = 1.5 + Math.random() * 6;
      if (paint && i % 2 === 0) _dc.copy(paint).multiplyScalar(0.8); else _dc.setScalar(0.02 + Math.random() * 0.05);
      this.debris.emit(x + (Math.random() - 0.5) * 0.8, y + 0.4 + Math.random() * 0.5, z + (Math.random() - 0.5) * 0.8,
        vx * 0.75 + Math.cos(a) * s, 2 + Math.random() * 4.5, vz * 0.75 + Math.sin(a) * s,
        2.2 + Math.random() * 1.6, 0.6 + Math.random() * 1.1, _dc, y);
    }
  }

  // A part coming off a car (damage.js): shape 'bumper' | 'panel' | 'small' | 'plate' |
  // 'disc', at (x, y, z) with the velocity it leaves with; color a THREE.Color; floor the
  // road's height there; size a scale; yaw the car's heading (so a bumper leaves square to it).
  part(shape, x, y, z, vx, vy, vz, color, floor, size = 1, yaw = 0) { this.parts.emit(shape, x, y, z, vx, vy, vz, color, floor, size, yaw); }

  // Smoke and fire from a damaged engine (damage.js's ladder): light grey smoke from stage 1,
  // thick dark smoke from 2, flames licking out of the engine bay at 3. v: the car's pose
  // (x, y, z, vx, vz, yaw, length); key: anything that names the car (its puff budget);
  // engine 0..1; rear: the engine is behind the driver; bike: a motorcycle (smaller, lower);
  // length: the car's, in metres (the oval's world pose carries none).
  engineSmoke(dt, v, key, engine, stage, rear, bike, length) {
    if (stage <= 0 || dt <= 0) { if (stage <= 0) { this.burnAcc.delete(key); this.fireAcc.delete(key); } return; }
    const sin = Math.sin(v.yaw), cos = Math.cos(v.yaw), len = length || v.length || 4.4;
    const lz = (rear ? -1 : 1) * (len / 2 - (bike ? 0.7 : 0.85)), ly = bike ? 0.55 : 0.8;
    const ex = v.x + sin * lz, ez = v.z + cos * lz, ey = v.y + ly + (v.tumble ? Math.max(0, v.tumble.up) : 0);
    const speed = Math.hypot(v.vx, v.vz);
    const fire = stage >= 3;
    // puffs a second: few and pale at first, a steady dark column on fire; fewer at speed,
    // where each is stretched along the road anyway
    const rate = (stage === 1 ? 5 + 10 * engine : stage === 2 ? 16 + 10 * engine : 24) * (bike ? 0.6 : 1) * (speed > 30 ? 0.7 : 1);
    let acc = (this.burnAcc.get(key) || 0) + dt * rate;
    const day = this.light;
    while (acc >= 1) {
      acc -= 1;
      const dark = stage === 1 ? 0.1 : stage === 2 ? 0.7 : 0.92;
      const shade = (0.06 + 0.62 * day) * (1 - dark * 0.85) + (stage === 1 ? 0.08 * day : 0);
      const big = stage === 1 ? 0.55 : stage === 2 ? 0.9 : 1.15;
      this.smoke.emit(ex + (Math.random() - 0.5) * 0.7, ey + Math.random() * 0.2, ez + (Math.random() - 0.5) * 0.5,
        v.vx * 0.55 + (Math.random() - 0.5) * 0.8, 1.4 + Math.random() * 1.4 + (fire ? 1.8 : 0), v.vz * 0.55 + (Math.random() - 0.5) * 0.8,
        1.8 + Math.random() * 1.4 + (fire ? 1.4 : 0), 0.55 * big, (2.4 + Math.random() * 2) * big * (bike ? 0.7 : 1), (stage === 1 ? 0.13 : stage === 2 ? 0.36 : 0.5),
        shade, shade * 0.98, shade * 0.97, 0, v.y);
    }
    this.burnAcc.set(key, acc);
    if (fire) {
      // flames: many small, short-lived tongues out of the bay, rising and blown back with the
      // car's speed; dimmer by day (bloomed at full strength, a few large ones read as a lamp)
      let fa = (this.fireAcc.get(key) || 0) + dt * (bike ? 70 : 140);
      const hot = 0.75 + 0.6 * day;         // after dark the bloom threshold is lower: dimmer flames read the same
      while (fa >= 1) {
        fa -= 1;
        // a third are the hot yellow-white cores low in the bay, the rest orange tongues that rise
        const core = Math.random() < 0.33, k = 0.7 + Math.random() * 0.6;
        this.flame.emit(ex + (Math.random() - 0.5) * (bike ? 0.3 : 1.0), ey - 0.2 + Math.random() * (core ? 0.1 : 0.25), ez + (Math.random() - 0.5) * 0.7,
          v.vx * 0.85 + (Math.random() - 0.5) * 0.4, (core ? 1.2 : 2.4) + Math.random() * 2.4, v.vz * 0.85 + (Math.random() - 0.5) * 0.4,
          (core ? 0.1 : 0.16) + Math.random() * 0.14, (bike ? 0.09 : 0.13) * k, core ? 0.04 : 0.1, 0.9,
          (core ? 3.2 : 2.6) * k * hot, (core ? 2.3 : 0.95) * k * hot, (core ? 0.7 : 0.18) * k * hot, core ? -1 : -4);
      }
      this.fireAcc.set(key, fa);
    }
  }

  // Smoke over wrecked traffic cars near the camera (traffic.js dmg > 0.55; a light haze
  // from half that). cars: the traffic list; road: the world (centerX, height, heading).
  wrecks(dt, cars, road, focusZ) {
    if (dt <= 0) return;
    for (let i = 0; i < cars.length; i++) {
      const c = cars[i];
      if (!(c.dmg > 0.3) || Math.abs(c.z - focusZ) > 160) continue;
      const stage = c.dmg > 0.85 ? 3 : c.dmg > 0.55 ? 2 : 1;
      const h = road.heading(c.z) + (c.yaw || 0);
      const pose = this._wp || (this._wp = { x: 0, y: 0, z: 0, vx: 0, vz: 0, yaw: 0, length: 4.5 });
      pose.x = road.centerX(c.z) + c.lat; pose.y = road.height(c.z) + (c.body ? Math.max(0, c.body.y - c.body.com) : 0); pose.z = c.z;
      pose.vx = Math.sin(h) * c.v; pose.vz = Math.cos(h) * c.v; pose.yaw = h; pose.length = c.length;
      this.engineSmoke(dt * (stage === 3 ? 0.7 : 0.5), pose, c, c.dmg, stage, false, false);
    }
    // forget cars that left the road (the budget map is keyed by them)
    if (this.burnAcc.size > 24) for (const k of this.burnAcc.keys()) if (typeof k === 'object' && k && !cars.includes(k) && !k.damage) { this.burnAcc.delete(k); this.fireAcc.delete(k); }
  }

  // A bonus board driven through: panel shards in its colours flung ahead with
  // the car, a puff of dust, a few glints. cols: THREE.Colors to pick shards from.
  shatter(x, y, z, vx, vz, cols) {
    for (let i = 0; i < 16; i++) {
      const a = Math.random() * Math.PI * 2, s = 1 + Math.random() * 5;
      _dc.copy(cols[i % cols.length]);
      this.debris.emit(x + (Math.random() - 0.5) * 1.2, y + 0.5 + Math.random() * 0.9, z + (Math.random() - 0.5) * 0.4,
        vx * 0.7 + Math.cos(a) * s, 2.5 + Math.random() * 4, vz * 0.7 + Math.sin(a) * s,
        1.8 + Math.random() * 1.4, 1.2 + Math.random() * 1.6, _dc, y);
    }
    const glare = 0.5 + 0.5 * this.light;
    for (let i = 0; i < 8; i++) {
      const a = Math.random() * Math.PI * 2, s = 1 + Math.random() * 4;
      this.sparks.emit(x, y + 0.8 + Math.random() * 0.6, z, vx * 0.7 + Math.cos(a) * s, 1.5 + Math.random() * 3, vz * 0.7 + Math.sin(a) * s,
        0.4 + Math.random() * 0.4, 2.4 * glare, 2.4 * glare, 2.2 * glare, 13, y);
    }
    const k = 0.06 + 0.7 * this.light;
    for (let i = 0; i < 5; i++) {
      this.smoke.emit(x + (Math.random() - 0.5) * 1.2, y + 0.4 + Math.random() * 0.6, z,
        vx * 0.3 + (Math.random() - 0.5) * 3, 0.8 + Math.random() * 1.5, vz * 0.3 + (Math.random() - 0.5) * 3,
        0.9 + Math.random() * 0.8, 0.6 + Math.random() * 0.4, 2 + Math.random() * 1.2, 0.16, k, k * 0.94, k * 0.84, 0, y);
    }
  }

  // Streaks sit in a ring around the view axis and stream toward the camera.
  speedLines(dt, camera, speed, enabled) {
    const strength = enabled ? clamp((speed - 45) / 45, 0, 1) : 0;
    this.streakMat.opacity += (strength * 0.22 - this.streakMat.opacity) * Math.min(1, 5 * dt);
    if (this.streakMat.opacity < 0.01) { this.streaks.visible = false; return; }
    this.streaks.visible = true;
    this.streakPhase += dt * (0.8 + speed * 0.035);
    const m = camera.matrixWorld.elements;
    const p = this.streakPos;
    for (let i = 0; i < this.streakN; i++) {
      const a = this.streakSeed[i * 3], rad = this.streakSeed[i * 3 + 1];
      const t = (this.streakSeed[i * 3 + 2] + this.streakPhase) % 1;
      const depth = -60 + t * 58;                    // camera space z: far to near
      const len = 3 + speed * 0.09;
      const cx = Math.cos(a) * rad, cy = Math.sin(a) * rad * 0.62 + 1.2;
      for (let k = 0; k < 2; k++) {
        const z = depth - k * len;
        p[i * 6 + k * 3] = m[0] * cx + m[4] * cy + m[8] * z + m[12];
        p[i * 6 + k * 3 + 1] = m[1] * cx + m[5] * cy + m[9] * z + m[13];
        p[i * 6 + k * 3 + 2] = m[2] * cx + m[6] * cy + m[10] * z + m[14];
      }
    }
    this.streaks.geometry.attributes.position.needsUpdate = true;
  }

  // light: 0 night .. 1 day. tint: the colour of the light on the scene (a
  // THREE.Color or nothing): smoke at sunset is orange, not grey.
  update(dt, light, tint) {
    this.light = light;
    this.clock += dt;
    const u = this.smoke.material.uniforms.uTint.value;
    if (tint) { const m = Math.max(tint.r, tint.g, tint.b, 0.001); u.setRGB(0.55 + 0.45 * tint.r / m, 0.55 + 0.45 * tint.g / m, 0.55 + 0.45 * tint.b / m); }
    else u.setRGB(1, 1, 1);
    this.smoke.update(dt);
    this.flame.update(dt);
    this.sparks.update(dt);
    this.debris.update(dt);
    this.parts.update(dt);
  }
}
