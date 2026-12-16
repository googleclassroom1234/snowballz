// Volumetric clouds for the sky dome (medium and high).
//
// Heaped cloud in a slab of air a few hundred metres to a couple of kilometres
// up, fixed in the world: it slides past overhead and to the sides as the car
// moves, the near cloud faster than the far (parallax), and drifts with the wind.
// The cloud is a 2D-plus-height field: a coverage map (two bands of the shared
// noise texture) says how much cloud stands over each spot of ground, and the
// cloud there reaches up to a height that grows with that amount, narrowing as
// it goes, so every cloud has a flat base and a rounded top. A small tileable 3D
// noise of rounded heaps roughens the sides and the tops.
//
// Each frame the slab is ray-marched at about half the window's size in points
// (one third on medium), before the scene is drawn: from the camera through
// every low-resolution pixel, a few dozen steps through the slab, each step lit
// by the cloud that lies between it and the sun or the moon (Beer's law, with a
// floor for the light that scatters on through the cloud), plus light from the
// sky above and the ground below (the city's glow at night). With the light high
// that cloud is the cloud standing over the step, known from the same look-up;
// a low light takes two steps toward it. The steps start at a different offset
// in every pixel and every frame, and each frame is blended into the last one,
// moved to where the same bit of cloud was then (reprojection), so a few dozen
// steps add up to a few hundred. The dome (sky.js) then lays the result over
// its own colour, full size: it reads the texture at its pixel's place on screen.
//
// Distant cloud sinks into the sky's haze in that direction (hsHaze, the
// colour the World's fog uses too), and the dome fades it out over the last
// degree or two above the horizon, so the horizon is the haze exactly and
// fogged geometry still meets the sky there.
//
// The march runs only for the camera the scene is being drawn for (never the
// reflection probe's cube faces, which keep the dome's old flat clouds), and
// only on medium and high: 'low' keeps the dome's flat layer and pays nothing.
//
// Cost (Apple M5, Chrome, 1944 x 1257 canvas): 0.0 to 0.2 ms a frame on high.
// Every look-up counts: the first version read the shared RGBA noise texture
// (anisotropic filtering on) twice a step and cost 0.26 to 0.46 ms.

import * as THREE from 'three';
import { FullScreenQuad } from '../lib/postprocessing/Pass.js';

const TILE = 16000;            // metres of ground one repeat of the noise texture covers
const DET_TILE = 1200;         // metres one repeat of the 3D detail covers (32 voxels of 37.5 m)

// Tileable 3D "billow" noise for the cloud's surface: one minus the distance to the
// nearest of a set of random points (Worley), three octaves (4, 8 and 16 cells a
// tile), so the cloud bulges in rounded heaps of 300, 150 and 75 m. 32^3, built once.
function makeDetail3D() {
  const N = 32, out = new Uint8Array(N * N * N), acc = new Float32Array(N * N * N);
  let seed = 9173;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const octave = (C, amp) => {
    const pts = new Float32Array(C * C * C * 3);
    for (let i = 0; i < pts.length; i++) pts[i] = rnd();
    const k = C / N;
    for (let z = 0; z < N; z++) for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const fx = (x + 0.5) * k, fy = (y + 0.5) * k, fz = (z + 0.5) * k;
      const cx = Math.floor(fx), cy = Math.floor(fy), cz = Math.floor(fz);
      let best = 9;
      for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const ix = cx + dx, iy = cy + dy, iz = cz + dz;
        const j = ((((iz % C) + C) % C) * C * C + (((iy % C) + C) % C) * C + (((ix % C) + C) % C)) * 3;
        const ex = ix + pts[j] - fx, ey = iy + pts[j + 1] - fy, ez = iz + pts[j + 2] - fz;
        const dd = ex * ex + ey * ey + ez * ez;
        if (dd < best) best = dd;
      }
      acc[(z * N + y) * N + x] += amp * (1 - Math.min(1, Math.sqrt(best)));
    }
  };
  octave(4, 0.6); octave(8, 0.27); octave(16, 0.13);
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < acc.length; i++) { if (acc[i] < lo) lo = acc[i]; if (acc[i] > hi) hi = acc[i]; }
  for (let i = 0; i < acc.length; i++) out[i] = Math.round((acc[i] - lo) / (hi - lo) * 255);
  const t = new THREE.Data3DTexture(out, N, N, N);
  t.format = THREE.RedFormat; t.type = THREE.UnsignedByteType;
  t.wrapS = t.wrapT = t.wrapR = THREE.RepeatWrapping;
  t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter;
  t.generateMipmaps = true; t.unpackAlignment = 1;
  t.needsUpdate = true;
  return t;
}
const QUAD_VERT = /* glsl */`
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

const fragment = (haze) => /* glsl */`
uniform sampler2D uHist;
uniform highp sampler3D uDet;
uniform mat4 uInvVP, uPrevVP;
uniform vec3 uCamDelta;
uniform float uCamY, uInvT;
uniform sampler2D uCov;
uniform vec2 uO1;
uniform vec3 uO3;
uniform float uBase, uThick, uCover, uSpan, uGain, uSigma, uPixAng, uHazeK, uFrame, uBlend, uMs, uL1, uL2, uSag, uColW, uSigmaL, uUnder;
uniform vec3 uLDir, uLCol, uAmbT, uAmbB;
uniform vec3 uHzAway, uHzHor, uHzGlow, uHzCity, uSunDir;
varying vec2 vUv;
${haze}
// how much cloud stands over this spot (rel: metres from the camera; lod: mip level, unclamped)
float coarse(vec2 rel, float lod) {
  return textureLod(uCov, uO1 + rel * uInvT, max(lod, 0.0)).r * 0.85 + 0.03;
}
// density from the amount n and the height h (0 at the base, 1 at the slab's top):
// the cloud narrows upward (a rounded top) and starts all at once (a flat base)
// (a thick deck's base sags where it is thickest: uSag, as a fraction of the slab)
float shape(float n, float h) {
  float hb = uSag * clamp(1.0 - (n - uCover) * 5.0, 0.0, 1.0);
  float inSlab = step(hb, h) * step(h, 1.0);
  return clamp((n - uCover - uSpan * h * h - 0.12 * (1.0 - smoothstep(hb, hb + 0.05, h))) * uGain, 0.0, 1.0) * inSlab;
}
float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
void main() {
  vec4 cp = uInvVP * vec4(vUv * 2.0 - 1.0, 1.0, 1.0);
  vec3 d = normalize(cp.xyz / cp.w);
  if (d.y < 0.004) { gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0); return; }
  float iy = 1.0 / d.y;
  float t0 = max(0.0, (uBase - uCamY) * iy);
  float t1 = min(min((uBase + uThick - uCamY) * iy, t0 + LMAX), TMAX);
  vec3 acc = vec3(0.0);
  float tr = 1.0;
  if (t1 > t0) {
    float dt = (t1 - t0) / float(STEPS);
    float t = t0 + dt * fract(ign(gl_FragCoord.xy) + uFrame * 0.618034);
    vec3 hz = hsHaze(d, uHzAway, uHzHor, uSunDir, uHzGlow, uHzCity);
    // Phase: cloud seen toward the light glows at its thin edges (silver lining).
    float c = max(dot(d, uLDir), 0.0), c2 = c * c, c4 = c2 * c2, c8 = c4 * c4, c16 = c8 * c8;
    float ph = 0.7 + 0.3 * c2 + 1.5 * c16;
    float lodK = uPixAng * uInvT * 512.0;
    for (int i = 0; i < STEPS; i++) {
      vec3 p = d * t;
      float h = (p.y + uCamY - uBase) / uThick;
      float lod = log2(t * lodK);
      float n = coarse(p.xz, lod);
      if (n > uCover + uSpan * h * h - 0.16) {
#if DETAIL
        // the rounded heaps on the cloud's sides and top (3D, so they are heaps and not
        // the 2D field drawn out upward into columns); the base stays flat
        vec3 u3 = uO3 + vec3(p.x, p.y + uCamY, p.z) * (1.0 / DET_TILE);
        float dn = textureLod(uDet, u3, max(log2(t * uPixAng / (DET_TILE / 32.0)), 0.0)).r;
        n += (dn - 0.55) * 0.3 * smoothstep(0.0, 0.15, h);
#endif
        float den = shape(n, h);
        if (den > 0.002) {
          // Light: how much cloud lies toward the sun. With the light high (or
          // coming down through a rain deck) that is the cloud standing above this
          // point, known from n without a look-up: the top is where the cloud's
          // narrowing meets it. A low light needs two short steps toward it.
          float hTop = sqrt(max(n - uCover, 0.0) / uSpan);
          float od = max(hTop - h, 0.0) * uThick / max(uLDir.y, 0.25) * uColW;
          if (uColW < 1.0) {
            vec3 q = p + uLDir * uL1;
            float odT = shape(coarse(q.xz, lod + 0.5), (q.y + uCamY - uBase) / uThick) * uL1;
#if LIGHT2
            q = p + uLDir * uL2;
            odT += shape(coarse(q.xz, lod + 1.0), (q.y + uCamY - uBase) / uThick) * (uL2 - uL1);
#endif
            od += odT * 2.0 * (1.0 - uColW);
          }
          od *= uSigmaL;
          // single scattering keeps the phase (bright thin edges toward the light);
          // light scattered many times inside is softer and goes every way
          // (uUnder: the sun just under the horizon lights the cloud from below, the
          // base more than the top, and the top is the shaded side)
          vec3 s = mix(uAmbB, uAmbT, mix(h, 1.0 - h, uUnder * 0.6))
                 + uLCol * ((exp(-od) * ph + uMs * exp(-od * 0.3)) * (1.0 + uUnder * (0.7 - 1.4 * h)));
          s = mix(hz, s, exp(-t * uHazeK));
          float a = 1.0 - exp(-den * uSigma * dt);
          acc += tr * a * s;
          tr *= 1.0 - a;
          if (tr < 0.01) break;
        }
      }
      t += dt;
    }
  }
  // Last frame's result at the place this bit of cloud was then (wind and the
  // camera's move both counted), weighed against this frame's.
  float tm = (uBase + 0.35 * uThick - uCamY) * iy;
  vec4 pc = uPrevVP * vec4(d * tm + uCamDelta, 1.0);
  vec2 puv = pc.xy / pc.w * 0.5 + 0.5;
  float w = uBlend;
  if (pc.w <= 0.0 || puv.x < 0.0 || puv.y < 0.0 || puv.x > 1.0 || puv.y > 1.0) w = 1.0;
  vec4 cur = vec4(acc, tr);
  gl_FragColor = w >= 1.0 ? cur : mix(texture2D(uHist, puv), cur, w);
}`;

// The amount of cloud over the ground, one channel: the shared noise texture's
// broad band (r) plus its next band at twice the scale (g), worked out once into
// 512 x 512 so the march reads it in one look-up a step instead of two.
function makeCoverage(noise) {
  const src = noise.image.data, S = noise.image.width, N = 512, out = new Uint8Array(N * N);
  const at = (x, y, ch) => {
    const x0 = Math.floor(x), y0 = Math.floor(y), tx = x - x0, ty = y - y0;
    const i = (a, b) => src[((((b % S) + S) % S) * S + (((a % S) + S) % S)) * 4 + ch];
    return (i(x0, y0) * (1 - tx) + i(x0 + 1, y0) * tx) * (1 - ty) + (i(x0, y0 + 1) * (1 - tx) + i(x0 + 1, y0 + 1) * tx) * ty;
  };
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const u = (x + 0.5) / N * S - 0.5, v = (y + 0.5) / N * S - 0.5;
    out[y * N + x] = Math.round(at(u, v, 0) * 0.3 / 0.85 + at(u * 2 + 79, v * 2 + 182, 1) * 0.55 / 0.85);
  }
  const t = new THREE.DataTexture(out, N, N, THREE.RedFormat, THREE.UnsignedByteType);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter;
  t.generateMipmaps = true; t.unpackAlignment = 1;
  t.needsUpdate = true;
  return t;
}

let _detail = null;
const detail3D = () => _detail || (_detail = makeDetail3D());     // about 20 ms, once

const _rot = new THREE.Matrix4(), _rotInv = new THREE.Matrix4(), _pos = new THREE.Vector3();
const fract = (x) => x - Math.floor(x);

export class Clouds {
  constructor(noise, hazeGLSL) {
    this._haze = hazeGLSL;
    this._noise = noise;
    this.enabled = true;
    this.blend = 0.1;                       // weight of each new frame against the history
    this._q = '';
    this._targets = null;
    this._read = 0;
    this._frame = 0;
    this._fresh = true;
    this._prevVP = new THREE.Matrix4();
    this._prevCam = new THREE.Vector3();
    this._prevWind = new THREE.Vector2();
    this.wind = new THREE.Vector2();         // metres the cloud has drifted (set by the Sky)
    this.camera = null;                      // the camera the last march was for
    this.texture = null;                     // the latest result: rgb cloud light (premultiplied), a = sky let through
    this.size = new THREE.Vector2(1, 1);     // the picture size it was made for
    this.uniforms = {
      uHist: { value: null }, uDet: { value: detail3D() },
      uInvVP: { value: new THREE.Matrix4() }, uPrevVP: { value: new THREE.Matrix4() },
      uCamDelta: { value: new THREE.Vector3() }, uCamY: { value: 0 }, uInvT: { value: 1 / TILE },
      uO1: { value: new THREE.Vector2() }, uO3: { value: new THREE.Vector3() }, uCov: { value: null },
      uBase: { value: 800 }, uThick: { value: 1400 }, uCover: { value: 0.55 }, uSpan: { value: 0.3 }, uGain: { value: 5 },
      uSigma: { value: 0.006 }, uPixAng: { value: 0.005 }, uHazeK: { value: 1 / 9000 }, uFrame: { value: 0 }, uBlend: { value: 1 }, uMs: { value: 0.3 },
      uL1: { value: 90 }, uL2: { value: 320 }, uSag: { value: 0 }, uColW: { value: 1 }, uSigmaL: { value: 0.004 }, uUnder: { value: 0 },
      uLDir: { value: new THREE.Vector3(0, 1, 0) }, uLCol: { value: new THREE.Color(1, 1, 1) },
      uAmbT: { value: new THREE.Color(0.5, 0.5, 0.5) }, uAmbB: { value: new THREE.Color(0.3, 0.3, 0.3) },
      uHzAway: { value: new THREE.Color() }, uHzHor: { value: new THREE.Color() }, uHzGlow: { value: new THREE.Color() }, uHzCity: { value: new THREE.Color() },
      uSunDir: { value: new THREE.Vector3(0, 1, 0) },
    };
    this._quad = null;
  }

  // Start over (a jump in time of day or weather, a new place): no history.
  reset() { this._fresh = true; }

  _build(q) {
    this._q = q;
    if (this._quad && this._matQ === q) return;
    this._matQ = q;
    if (this._quad) this._quad.material.dispose();
    const high = q === 'high';
    this._high = high;
    this._quad = new FullScreenQuad(new THREE.ShaderMaterial({
      uniforms: this.uniforms, vertexShader: QUAD_VERT, fragmentShader: fragment(this._haze),
      defines: { STEPS: high ? 32 : 16, LIGHT2: 1, DETAIL: 1, LMAX: '5500.0', TMAX: '42000.0', DET_TILE: DET_TILE.toFixed(1) },
      depthTest: false, depthWrite: false, toneMapped: false,
    }));
    this._fresh = true;
  }

  _size(w, h, ratio) {
    // about half the window's size in points on high (a quarter of the pixels at a
    // ratio of 2), one third on medium
    this._div = Math.max(2, (this._high ? 2 : 3) * ratio);
    const lw = Math.max(2, Math.ceil(w / this._div)), lh = Math.max(2, Math.ceil(h / this._div));
    if (this._targets && this._targets[0].width === lw && this._targets[0].height === lh) return;
    if (this._targets) for (const t of this._targets) t.dispose();
    const mk = () => new THREE.WebGLRenderTarget(lw, lh, { type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
    this._targets = [mk(), mk()];
    this._fresh = true;
  }

  // March the clouds for this camera into a low-resolution texture. Called just
  // before the scene is drawn (Sky's scene.onBeforeRender); w x h: the size of the
  // picture the scene goes to. Returns false when there is nothing to draw.
  // q: the quality tier ('low' frees the buffers); skip: none this frame (under a roof).
  render(renderer, camera, w, h, q, skip) {
    if (q === 'low' && this._targets) { for (const t of this._targets) t.dispose(); this._targets = null; this._q = ''; }
    if (!this.enabled || skip || q === 'low' || !renderer.capabilities.isWebGL2) { this.camera = null; return false; }
    if (q !== this._q || !this._quad) this._build(q);
    if (!this.uniforms.uCov.value) this.uniforms.uCov.value = makeCoverage(this._noise);
    this._size(w, h, renderer.getPixelRatio());
    const u = this.uniforms;
    _pos.setFromMatrixPosition(camera.matrixWorld);
    _rot.copy(camera.matrixWorld).setPosition(0, 0, 0);
    u.uInvVP.value.multiplyMatrices(_rot, camera.projectionMatrixInverse);
    // Ground offsets, wrapped per octave here in double precision: the car may be
    // a hundred kilometres down the road, too far for the GPU's floats.
    const ix = (_pos.x + this.wind.x) / TILE, iz = (_pos.z + this.wind.y) / TILE;
    u.uO1.value.set(fract(ix), fract(iz));
    // the heaps drift a little faster than the cloud and rise slowly, so the shapes change as they go
    u.uO3.value.set(fract((_pos.x + this.wind.x * 1.3) / DET_TILE), fract(this.wind.x * 0.05 / DET_TILE), fract((_pos.z + this.wind.y * 1.3) / DET_TILE));
    u.uCamY.value = _pos.y;
    const t = this._targets[0];
    u.uPixAng.value = 2 * Math.atan(1 / camera.projectionMatrix.elements[5]) / t.height;
    // reprojection: where this frame's cloud was, seen from last frame's camera
    const dx = _pos.x - this._prevCam.x - (this.wind.x - this._prevWind.x), dz = _pos.z - this._prevCam.z - (this.wind.y - this._prevWind.y);
    u.uCamDelta.value.set(dx, _pos.y - this._prevCam.y, dz);
    u.uPrevVP.value.copy(this._prevVP);
    const jump = dx * dx + dz * dz > 200 * 200 || this._camera !== camera;
    u.uBlend.value = this._fresh || jump ? 1 : this.blend;
    u.uFrame.value = this._frame = (this._frame + 1) % 4096;
    const read = this._targets[this._read], write = this._targets[1 - this._read];
    u.uHist.value = read.texture;
    const prevTarget = renderer.getRenderTarget(), face = renderer.getActiveCubeFace(), mip = renderer.getActiveMipmapLevel();
    renderer.setRenderTarget(write);
    this._quad.render(renderer);
    renderer.setRenderTarget(prevTarget, face, mip);
    this._read = 1 - this._read;
    this.texture = write.texture;
    this.size.set(w, h);
    this.camera = camera;
    this._camera = camera;
    this._fresh = false;
    this._prevCam.copy(_pos);
    this._prevWind.copy(this.wind);
    _rotInv.copy(_rot).invert();
    this._prevVP.multiplyMatrices(camera.projectionMatrix, _rotInv);
    return true;
  }

  dispose() {
    if (this._targets) for (const t of this._targets) t.dispose();
    if (this._quad) this._quad.material.dispose();
    if (this.uniforms.uCov.value) this.uniforms.uCov.value.dispose();
    this._targets = null; this._quad = null; this.uniforms.uCov.value = null;        // (the 3D detail is shared by every Sky: kept)
  }
}
