// Post-processing: the scene is rendered in HDR, bright parts bloom, and a
// final pass tone-maps, grades, and adds the lens effects (speed blur,
// chromatic fringe, vignette, grain). 'low' quality skips all of it and draws
// straight to the screen. The final pass also sets its own exposure from how
// bright the frame is (see "Eye adaptation" below).
import * as THREE from 'three';
import { EffectComposer } from '../lib/postprocessing/EffectComposer.js';
import { ShaderPass } from '../lib/postprocessing/ShaderPass.js';
import { Pass, FullScreenQuad } from '../lib/postprocessing/Pass.js';
import { UnrealBloomPass } from '../lib/postprocessing/UnrealBloomPass.js';
import { GTAOPass } from '../lib/postprocessing/GTAOPass.js';
import { BokehShader } from '../lib/shaders/BokehShader.js';
import { HAZE_GLSL } from './sky.js';

// Eye adaptation. Each frame the HDR image is metered into a 32 x 32 grid of
// log brightness, the grid is averaged into one value that eases toward the new
// reading, and the final pass opens or closes the exposure against it. No
// read-back to the CPU: the value stays in a 1 x 1 texture.
const QUAD_VERT = `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
const METER_FRAG = `
  uniform sampler2D tDiffuse, tDepth;
  uniform float uKeepNear, uNear, uFar;
  varying vec2 vUv;
  void main(){
    float sum = 0.0;
    for (int j = 0; j < 4; j++) for (int i = 0; i < 4; i++) {
      vec2 uv = vUv + (vec2(float(i), float(j)) - 1.5) / 128.0;
      float l = dot(texture2D(tDiffuse, uv).rgb, vec3(0.2126, 0.7152, 0.0722));
      sum += log2(min(max(l, 0.002), 16.0));
    }
    // The middle of the frame counts for more than its edges.
    float w = 1.0 - 0.6 * smoothstep(0.15, 0.6, length(vUv - vec2(0.5, 0.45)));
    // From the cockpit the eye sets itself by the road, not the dark cabin round it:
    // the car's own pixels (nearer than keepNear) count for little.
    if (uKeepNear > 0.0) {
      float z = texture2D(tDepth, vUv).x;
      w *= 0.12 + 0.88 * smoothstep(uKeepNear, uKeepNear * 1.5, (uNear * uFar) / (uFar - z * (uFar - uNear)));
    }
    gl_FragColor = vec4(sum / 16.0 * w, w, 0.0, 1.0);
  }`;
const ADAPT_FRAG = `
  uniform sampler2D tMeter, tPrev;
  uniform float uDt, uReset;
  void main(){
    vec2 acc = vec2(0.0);
    for (int j = 0; j < 16; j++) for (int i = 0; i < 16; i++)
      acc += texture2D(tMeter, (vec2(float(i), float(j)) * 2.0 + 1.0) / 32.0).rg;
    float now = acc.r / max(acc.g, 0.0001);
    float prev = texture2D(tPrev, vec2(0.5)).r;
    // Eyes close against the light faster than they open up in the dark. Like a
    // camera's metering, it holds steady through the small swings of a passing
    // view (under a third of a stop it follows at a third of the speed) and
    // moves with a real change of light (a tunnel, a turn into the sun).
    float rate = (now > prev ? 2.4 : 1.1) * mix(0.33, 1.0, smoothstep(0.12, 0.5, abs(now - prev)));
    float k = 1.0 - exp(-uDt * rate);
    gl_FragColor = vec4(mix(prev, now, max(k, uReset)), 0.0, 0.0, 1.0);
  }`;

// The wet road's mirror (screen-space reflection), on medium and high in rain.
// The road shader hands over a share of its reflected light in the scene's alpha
// (alpha = 1 - share, see ROAD_RADIANCE in world.js; every other opaque surface
// writes 1, and smoke, spray and rain drawn over the road lower the share, as they
// hide the reflection). For each such pixel a ray is reflected off the road plane
// (world up, tilted by the rings where drops land near the camera) and marched
// through the depth buffer in screen space, at reduced size: where it passes behind
// a surface between two steps, that surface is what the water mirrors. A ray that
// leaves through the far end without a hit sees what lies beyond its last step, the
// sky or the far city, at its vanishing point. Where the ray finds nothing (it left
// the picture), and on every pixel that is not wet road, the sky by direction, as the
// road shader draws it, a little darker toward the horizon where walls and cars
// stand; so the compose pass only adds what it reads here, filtered.
// The pass is bound by memory, not arithmetic (its reads of the full-size colour and
// depth cost more than its steps): it reads nothing above the horizon, and the depth
// only under wet road.
const MIRROR_FRAG = `
  uniform sampler2D tColor, tDepth;
  uniform vec2 uTan, uPx;
  uniform mat3 uCamRot;
  uniform vec3 uCamPos;
  uniform float uNear, uFar, uTop, uRain, uRipT;
  uniform vec3 uHzAway, uHzHor, uHzGlow, uHzCity, uSunDirW, uSkyZen;
  varying vec2 vUv;
  ${HAZE_GLSL}
  float hsLin(float d){ return (uNear * uFar) / (uFar - d * (uFar - uNear)); }
  vec2 hsScr(vec3 p){ return p.xy / (-p.z * uTan) * 0.5 + 0.5; }
  // Rain landing on the water: expanding rings, one drop per cell at a time (as the
  // road shader's hsRipples), as the slope of the water at world (x, z).
  float hsHash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  vec2 hsRings(vec2 q){
    vec2 s = vec2(0.0);
    for (int L = 0; L < 2; L++) {
      vec2 p = q * 3.1 + float(L) * vec2(0.37, 0.61);
      vec2 c = mod(floor(p), 256.0) + float(L) * 17.0, f = fract(p) - 0.5;
      float h = hsHash(c);
      vec2 d = f - (vec2(hsHash(c.yx + 3.7), h) - 0.5) * 0.4;
      float age = fract(uRipT * 1.3 + h * 9.0), dl = length(d), x = (dl - age * 0.48) * 26.0;
      s += d * (sin(x) * (1.0 - smoothstep(1.4, 3.1, abs(x))) * (1.0 - age) * (1.0 - age) / max(dl, 0.02));
    }
    return s;
  }
  void main(){
    vec3 V = normalize(vec3((vUv * 2.0 - 1.0) * uTan, -1.0)), wd = uCamRot * V, rw = vec3(wd.x, abs(wd.y), wd.z);
    vec3 hz = hsHaze(rw, uHzAway, uHzHor, uSunDirW, uHzGlow, uHzCity);
    vec3 sky = mix(hz, uSkyZen, smoothstep(0.0, 0.75, sqrt(rw.y))) * mix(0.6, 1.0, smoothstep(0.0, 0.3, rw.y));
    gl_FragColor = vec4(sky, 1.0);
    if (vUv.y > uTop) return;
    float k = 1.0 - texture2D(tColor, vUv).a;
    if (k < 0.004) return;
    float d = texture2D(tDepth, vUv).x;
    if (d > 0.999999) return;
    float zv = hsLin(d);
    vec3 P = vec3((vUv * 2.0 - 1.0) * uTan, -1.0) * zv;
    // the water's slope where a drop has landed, within about 20 m (further off a ring is
    // smaller than a pixel); the normal goes to view space (N * M: M is a rotation)
    vec3 N = vec3(0.0, 1.0, 0.0);
    float dist = length(P), rk = uRain * (1.0 - smoothstep(6.0, 22.0, dist));
    if (rk > 0.01) { vec2 sl = hsRings(uCamPos.xz + wd.xz * dist) * (rk * 0.035); N = normalize(vec3(sl.x, 1.0, sl.y)); }
    vec3 R = reflect(V, N * uCamRot);
    // the ray to 400 m, or until it comes within a metre of the camera
    float L = 400.0;
    if (R.z > 0.0) L = min(L, (-1.0 - P.z) / R.z);
    vec3 E = P + R * L;
    vec2 u0 = hsScr(P), u1 = hsScr(E), du = u1 - u0;
    float w0 = 1.0 / zv, w1 = -1.0 / E.z;              // 1 / distance: linear across the screen
    // clip to the picture
    float tEnd = 1.0;
    if (abs(du.x) > 1e-6) tEnd = min(tEnd, ((du.x > 0.0 ? 1.0 : 0.0) - u0.x) / du.x);
    if (abs(du.y) > 1e-6) tEnd = min(tEnd, ((du.y > 0.0 ? 1.0 : 0.0) - u0.y) / du.y);
    float px = length(du * tEnd / uPx);                // its length in this buffer's pixels
    float n = clamp(px * 0.34, 3.0, float(STEPS));
    float jit = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
    float tA = 0.0, rA = zv, tH = -1.0;
    for (int i = 0; i < STEPS; i++) {
      if (float(i) >= n) break;
      float t = tEnd * (float(i) + 0.35 + 0.65 * jit) / n;
      float rz = 1.0 / mix(w0, w1, t);
      float sz = hsLin(texture2D(tDepth, u0 + du * t).x);
      // the surface there lies between the ray's last step and this one (a little slack in front)
      if (sz < rz && sz > rA - 0.25 - 0.02 * rA) { tH = t; break; }
      tA = t; rA = rz;
    }
    if (tH < 0.0) {
      // no hit: where it ran out at the far end, the vanishing point; else the sky
      if (tEnd > 0.999 && R.z < -0.02) gl_FragColor = vec4(min(texture2D(tColor, hsScr(R * 1e4)).rgb, vec3(24.0)), 1.0);
      return;
    }
    // refine between the last step in front and the first behind
    float tB = tH;
    for (int j = 0; j < 4; j++) {
      float t = 0.5 * (tA + tB), rz = 1.0 / mix(w0, w1, t);
      float sz = hsLin(texture2D(tDepth, u0 + du * t).x);
      if (sz < rz) tB = t; else tA = t;
    }
    vec2 uv = u0 + du * tB;
    // fade out toward the picture's edges, where the next pixel over would have been off it
    vec2 e = min(uv, 1.0 - uv);
    float conf = smoothstep(0.0, 0.06, e.x) * smoothstep(0.0, 0.04, e.y);
    gl_FragColor = vec4(mix(sky, min(texture2D(tColor, uv).rgb, vec3(24.0)), conf), 1.0);
  }`;

// The scene itself. It is drawn once into a multisampled HDR target that keeps
// its depth, and resolved once. Ambient occlusion is worked out from that
// depth at half size, and one full-screen draw then lays the scene, darkened
// by the occlusion, into the plain buffer every later pass works on. (Run on
// multisampled buffers instead, every pass after this one would be drawn and
// resolved at four samples a pixel; and an occlusion pass that makes its own
// depth draws the whole scene a second time.)
//
// Aerial perspective is laid on here too, from the same depth (see below).
const COMPOSE_FRAG = `
  uniform sampler2D tDiffuse, tAo, tDepth, tMir, tCov;
  uniform float uCloudSh, uCovInvT, uCovCover, uCovGain, uCovLift;
  uniform vec2 uCovO;
  uniform vec3 uCamPosW, uSunW;
  uniform float uAo, uMirage, uHorizon, uNear, uFar, uTime, uMir;
  uniform vec2 uMirPx;
  uniform float uAir, uAirFall;      // uAir: extinction per metre at the camera's height
  uniform float uGH, uGCam;          // ground haze: extinction per metre at road level; the camera's height above the road
  uniform mat3 uCamRot;
  uniform vec2 uTan;
  uniform vec3 uHzAway, uHzHor, uHzGlow, uHzCity, uSunDirW;
  varying vec2 vUv;
  uniform vec2 uPx;
  ${HAZE_GLSL}
  // A pixel that is not a number (a shader divided by zero somewhere) or is
  // absurdly bright. Left in, the bloom blur spreads it over its coarse levels
  // and a black square many pixels wide flashes on screen for a frame.
  #if __VERSION__ >= 300
  bool hsBad(vec3 v){ return any(isnan(v)) || any(isinf(v)) || max(v.r, max(v.g, v.b)) > 6.0e4 || min(v.r, min(v.g, v.b)) < -1.0; }
  #else
  bool hsBad(vec3 v){ return !(v.r == v.r && v.g == v.g && v.b == v.b) || max(v.r, max(v.g, v.b)) > 6.0e4; }
  #endif
  void main(){
    vec4 c = texture2D(tDiffuse, vUv);
    if (hsBad(c.rgb)) {
      // patch it from whichever neighbours are sound
      vec3 sum = vec3(0.0); float n = 0.0;
      for (int i = 0; i < 4; i++) {
        vec2 o = i == 0 ? vec2(uPx.x, 0.0) : i == 1 ? vec2(-uPx.x, 0.0) : i == 2 ? vec2(0.0, uPx.y) : vec2(0.0, -uPx.y);
        vec3 t = texture2D(tDiffuse, vUv + o).rgb;
        if (!hsBad(t)) { sum += t; n += 1.0; }
      }
      c.rgb = n > 0.0 ? sum / n : vec3(0.0);
    }
    c.rgb = clamp(c.rgb, 0.0, 64.0);
    // ambient occlusion, faded out with distance: at a few hundred metres the half-size pass
    // finds only noise on big open faces (far snowfields and peaks went dotted)
    float ao = 1.0;
    if (uAo > 0.0) {
      float zd0 = texture2D(tDepth, vUv).x;
      float vz0 = (uNear * uFar) / (uFar - zd0 * (uFar - uNear));
      ao = mix(1.0, texture2D(tAo, vUv).r, uAo * (1.0 - smoothstep(160.0, 420.0, vz0)));
    }
    c.rgb *= ao;
    // The wet road's mirror (MIRROR_FRAG): what the reflected ray found (or the sky),
    // drawn out a little toward and away from the camera on the film (a film of water
    // on asphalt stretches reflections along the line of sight), sharp in standing
    // water: told apart by the share against what smooth water reflects at this angle
    // (the road shader hands over all of a puddle's light and 85% of a film's, see
    // ROAD_RADIANCE).
    if (uMir > 0.5) {
      float k = clamp(1.0 - c.a, 0.0, 1.0);
      if (k > 0.004) {
        vec3 rv = vec3((vUv * 2.0 - 1.0) * uTan, -1.0);
        float nv = abs((uCamRot * rv).y) / length(rv);
        float eS = min(0.9, exp2(-9.28 * nv)) * 0.95 + 0.04;
        eS = 0.04 * (1.0 - 1.04 * eS) + 1.04 * eS - 0.04;       // DFGApprox at roughness 0.05, dielectric
        vec2 o1 = vec2(0.0, uMirPx.y * mix(2.2, 0.35, smoothstep(0.82, 0.96, k / max(eS, 0.02))));
        vec3 m = texture2D(tMir, vUv).rgb * 0.4 + (texture2D(tMir, vUv + o1).rgb + texture2D(tMir, vUv - o1).rgb) * 0.3;
        c.rgb += k * m * mix(1.0, ao, 0.5);
      }
      c.a = 1.0;
    }
    // Heat haze on a hot clear day: in a thin strip just under the horizon, far
    // road (and ground) shows the sky above it, mirrored and shimmering, the way
    // hot asphalt looks wet in the distance. Only what is far away takes it.
    if (uMirage > 0.001) {
      float dy = uHorizon - vUv.y;
      if (dy > 0.0 && dy < 0.03) {
        float d = texture2D(tDepth, vUv).x;
        float dist = (uNear * uFar) / (uFar - d * (uFar - uNear));
        float w = uMirage * smoothstep(140.0, 450.0, dist) * (1.0 - smoothstep(0.004, 0.03, dy));
        if (w > 0.002) {
          float wob = sin(vUv.y * 900.0 + uTime * 7.0) * 0.0007 + sin(vUv.x * 180.0 - uTime * 3.0) * 0.0004;
          vec3 above = texture2D(tDiffuse, vec2(vUv.x + wob, uHorizon + dy * 0.8 + 0.001)).rgb;
          if (!hsBad(above)) c.rgb = mix(c.rgb, clamp(above, 0.0, 64.0) * 0.9, w * 0.55);
        }
      }
    }
    // Cloud shadows. The heaped cloud (clouds.js) stands in a slab of air over
    // the ground; where the line from a point on the ground to the sun passes
    // through cloud, the sun is off that point. Read from the clouds' own coverage
    // map, so a shadow lies under the cloud that casts it and drifts with it.
    // Applied to the finished picture: what was in direct sun loses most of its
    // light, and so, a little wrongly, does what was already in shade, which under
    // a cloud is darker too (the sky's light comes from fewer directions).
    if (uCloudSh > 0.001) {
      float zs = texture2D(tDepth, vUv).x;
      if (zs < 0.999999) {
        float vzs = (uNear * uFar) / (uFar - zs * (uFar - uNear));
        vec3 rvs = vec3((vUv * 2.0 - 1.0) * uTan, -1.0);
        vec3 rel = (uCamRot * rvs) * vzs;                       // metres from the camera, world axes
        float up = uCovLift - (uCamPosW.y + rel.y);              // up to the middle of the cloud's base layer
        vec2 at = rel.xz + uSunW.xz * (up / max(uSunW.y, 0.08));
        vec2 cuv = uCovO + at * uCovInvT;
        float n = texture2D(tCov, cuv).r * 0.85 + 0.03;
        // the cloud's edge is heaped, not smooth: the same map again, seven times finer, breaks the shadow's edge up
        n += (texture2D(tCov, cuv * 7.0 + 0.37).r - 0.5) * 0.09;
        float shade = smoothstep(0.0, 1.0, (n - uCovCover) * uCovGain * 0.5) * uCloudSh;
        shade *= 1.0 - smoothstep(2500.0, 6000.0, length(rel));
        c.rgb *= 1.0 - 0.46 * shade;
      }
    }
    // Aerial perspective. The air between the camera and what it sees dims what
    // lies behind it and scatters the sky's light in, more with distance and in
    // the denser air near the ground (exponential height fall-off, integrated
    // along the ray), so the middle distance pales and cools by day and warms
    // toward a low sun. The colour it tends to is the sky's own haze in that
    // direction, the one the World's fog and the dome use, so far geometry still
    // meets the sky exactly. The sky itself (at the far plane) is left alone.
    if (uAir > 0.0) {
      float zd = texture2D(tDepth, vUv).x;
      if (zd < 0.999999) {
        float vz = (uNear * uFar) / (uFar - zd * (uFar - uNear));
        vec3 rv = vec3((vUv * 2.0 - 1.0) * uTan, -1.0);
        float dist = vz * length(rv);
        if (dist > 15.0) {                    // nearer than that the air adds well under a thousandth
          vec3 wd = normalize(uCamRot * rv);
          float k = uAirFall * wd.y * dist;
          float od = uAir * dist * (abs(k) > 0.001 ? (1.0 - exp2(-1.442695 * k)) / k : 1.0 - 0.5 * k);
          od *= dist / (dist + 120.0);        // the first hundred metres stay crisp: the haze is for the distance
          // A thin layer of dust and exhaust over the road by day (7 m deep): it pales the
          // far carriageway and the streets below the deck, not the roofs, nothing near
          if (uGH > 0.0) {
            float k2 = wd.y * dist / 7.0;
            float od2 = uGH * exp(-uGCam / 7.0) * dist * (abs(k2) > 0.001 ? (1.0 - exp(-clamp(k2, -12.0, 40.0))) / k2 : 1.0 - 0.5 * k2);
            od += od2 * dist / (dist + 250.0);
          }
          float tr = exp2(-1.442695 * od);
          c.rgb = c.rgb * tr + hsHaze(wd, uHzAway, uHzHor, uSunDirW, uHzGlow, uHzCity) * (1.0 - tr);
        }
      }
    }
    gl_FragColor = c;
  }`;

const _hz = new THREE.Vector3(), _sc = new THREE.Vector3(), _fw = new THREE.Vector3();
const _vp = new THREE.Matrix4(), _inv = new THREE.Matrix4(), _camNow = new THREE.Vector3();

// Bloom is a soft halo. Medium can extract it at quarter width while retaining
// the full scene resolution for the bodywork, lane markings and final grade.
class MediumBloom extends UnrealBloomPass {
  setSize(width, height) {
    super.setSize(Math.max(32, width / 2), Math.max(32, height / 2));
  }
}

class ScenePass extends Pass {
  constructor(post) {
    super();
    this.post = post;
    this.needsSwap = false;
    this.scene = null; this.camera = null;
    this.aoOn = true;
    this.quad = new FullScreenQuad(new THREE.ShaderMaterial({
      uniforms: { tDiffuse: { value: null }, tAo: { value: null }, uAo: { value: 0 }, uPx: { value: new THREE.Vector2(1 / 1280, 1 / 720) },
        tDepth: { value: null }, uMirage: { value: 0 }, uHorizon: { value: 0.5 }, uNear: { value: 0.3 }, uFar: { value: 2000 }, uTime: { value: 0 },
        uAir: { value: 0 }, uAirFall: { value: 1 / 160 }, uGH: { value: 0 }, uGCam: { value: 1.6 }, uCamRot: { value: new THREE.Matrix3() }, uTan: { value: new THREE.Vector2(1, 1) },
        tCov: { value: null }, uCloudSh: { value: 0 }, uCovInvT: { value: 1 / 16000 }, uCovCover: { value: 0.55 }, uCovGain: { value: 5 }, uCovLift: { value: 1000 }, uCovO: { value: new THREE.Vector2() }, uCamPosW: { value: new THREE.Vector3() }, uSunW: { value: new THREE.Vector3(0, 1, 0) },
        uHzAway: { value: new THREE.Color() }, uHzHor: { value: new THREE.Color() }, uHzGlow: { value: new THREE.Color() }, uHzCity: { value: new THREE.Color() }, uSunDirW: { value: new THREE.Vector3(0, 1, 0) },
        tMir: { value: null }, uMir: { value: 0 }, uMirPx: { value: new THREE.Vector2(1, 1) } },
      vertexShader: QUAD_VERT, fragmentShader: COMPOSE_FRAG, toneMapped: false, depthTest: false, depthWrite: false,
    }));
  }

  setSize(width, height) {
    const post = this.post;
    post.sceneTarget.setSize(width, height);
    if (post.ao) {
      // Occlusion at half the window's size in points, whatever the pixel ratio:
      // soft shading gains nothing from a retina screen's extra pixels.
      const k = 2 * Math.max(1, post.ratio);
      post.ao.setSize(Math.max(2, Math.round(width / k)), Math.max(2, Math.round(height / k)));
      post.ao.normalRenderTarget.setSize(2, 2);        // unused: the scene's own depth is read instead
    }
    if (post.mirrorTarget) {
      // the wet road's mirror: half the window's size in points on high (as the occlusion),
      // a third on medium; the compose pass draws it out along the line of sight anyway
      const k = (post.quality === 'high' ? 2 : 3) * Math.max(1, post.ratio);
      post.mirrorTarget.setSize(Math.max(2, Math.round(width / k)), Math.max(2, Math.round(height / k)));
    }
  }

  render(renderer, writeBuffer, readBuffer) {
    const post = this.post, target = post.sceneTarget, cam = this.camera;
    const autoClear = renderer.autoClear;
    renderer.autoClear = false;
    renderer.setRenderTarget(target);
    renderer.clear();
    // The wet road's mirror: only after rain (the World's hsMirror.wet), only for this
    // view (the switch is off again for the reflection probe's cube faces).
    const mir = post.mirror && post.mirrorTarget && target.depthTexture && cam.isPerspectiveCamera && this.scene.userData && this.scene.userData.hsMirror;
    // (none under a tunnel's roof: the road in there is dry)
    const mirOn = !!mir && mir.wet.value > 0.001 && !(this.scene.userData.hsSky && this.scene.userData.hsSky.covered > 0.97);
    if (mirOn) mir.ssr.value = 1;
    renderer.render(this.scene, cam);
    if (mirOn) { mir.ssr.value = 0; this.drawMirror(renderer, cam, mir); }
    const ao = this.aoOn ? post.ao : null;
    if (ao) {
      const g = ao.gtaoMaterial.uniforms;
      g.cameraNear.value = cam.near; g.cameraFar.value = cam.far;
      g.cameraProjectionMatrix.value.copy(cam.projectionMatrix);
      g.cameraProjectionMatrixInverse.value.copy(cam.projectionMatrixInverse);
      g.cameraWorldMatrix.value.copy(cam.matrixWorld);
      ao.renderPass(renderer, ao.gtaoMaterial, ao.gtaoRenderTarget, 0xffffff, 1.0);
      ao.pdMaterial.uniforms.cameraProjectionMatrixInverse.value.copy(cam.projectionMatrixInverse);
      ao.renderPass(renderer, ao.pdMaterial, ao.pdRenderTarget, 0xffffff, 1.0);
    }
    const u = this.quad.material.uniforms;
    u.tDiffuse.value = target.texture;
    u.uPx.value.set(1 / target.width, 1 / target.height);
    u.tAo.value = ao ? ao.pdRenderTarget.texture : null;
    u.uAo.value = ao ? ao.blendIntensity : 0;
    // the horizon: where a level line from the camera meets the far distance
    u.uMirage.value = 0;
    if (post.mirage > 0.001 && target.depthTexture) {
      _hz.set(0, 0, -1).applyQuaternion(cam.quaternion); _hz.y = 0;
      if (_hz.lengthSq() > 1e-6) {
        _hz.normalize().multiplyScalar(3000).add(cam.position).project(cam);
        const v = (_hz.y + 1) * 0.5;
        if (v > 0.02 && v < 0.98 && _hz.z < 1) {
          u.uMirage.value = post.mirage; u.uHorizon.value = v;
          u.tDepth.value = target.depthTexture; u.uNear.value = cam.near; u.uFar.value = cam.far; u.uTime.value = post.time % 100;
        }
      }
    }
    // Aerial perspective: the Sky publishes the air's density and the haze it
    // tends to (scene.userData.hsSky). None under a roof, none in the showroom.
    const sky = post.air && this.scene.userData && this.scene.userData.hsSky;
    const air = sky && target.depthTexture && cam.isPerspectiveCamera ? (sky.air || 0) * (1 - (sky.covered || 0)) * (post.airK ?? 1) : 0;
    u.uAir.value = 0;
    if (air > 1e-7 || mirOn || (u.uAo.value > 0 && target.depthTexture)) {
      u.tDepth.value = target.depthTexture; u.uNear.value = cam.near; u.uFar.value = cam.far;
      u.uCamRot.value.setFromMatrix4(cam.matrixWorld);
      const pm = cam.projectionMatrix.elements;
      u.uTan.value.set(1 / pm[0], 1 / pm[5]);
    }
    if (air > 1e-7) {
      u.uHzAway.value.copy(sky.away); u.uHzHor.value.copy(sky.hor); u.uHzGlow.value.copy(sky.glow); u.uHzCity.value.copy(sky.city);
      u.uSunDirW.value.copy(sky.sunDir);
      u.uAirFall.value = sky.airFall || 1 / 160;
      u.uAir.value = air * Math.exp(-u.uAirFall.value * Math.max(0, cam.position.y));      // thinner air around a raised camera
      // the ground haze, by day (main.js sets post.ground: the road's height at the car, how strong)
      const gr = post.ground;
      u.uGH.value = gr ? 6e-4 * gr.k : 0;
      u.uGCam.value = gr ? Math.max(0, cam.position.y - gr.y) : 1.6;
    } else u.uGH.value = 0;
    // Cloud shadows (the Sky publishes the clouds and how strong their shadows are now).
    const pub = this.scene.userData && this.scene.userData.hsSky, cl = pub && pub.clouds;
    u.uCloudSh.value = 0;
    if (post.cloudShadows && cl && cl.camera === cam && cl.uniforms.uCov.value && target.depthTexture && cam.isPerspectiveCamera && (pub.cloudShade || 0) > 0.01 && (pub.covered || 0) < 0.5) {
      const cu = cl.uniforms;
      u.tDepth.value = target.depthTexture; u.uNear.value = cam.near; u.uFar.value = cam.far;
      u.uCamRot.value.setFromMatrix4(cam.matrixWorld);
      const pm2 = cam.projectionMatrix.elements;
      u.uTan.value.set(1 / pm2[0], 1 / pm2[5]);
      u.tCov.value = cu.uCov.value; u.uCovO.value.copy(cu.uO1.value); u.uCovInvT.value = cu.uInvT.value;
      u.uCovCover.value = cu.uCover.value; u.uCovGain.value = cu.uGain.value;
      u.uCovLift.value = cu.uBase.value + 0.2 * cu.uThick.value;
      u.uCamPosW.value.copy(cam.position); u.uSunW.value.copy(pub.sunDir);
      u.uCloudSh.value = pub.cloudShade * (1 - (pub.covered || 0));
    }
    u.uMir.value = 0;
    if (mirOn) {
      u.tMir.value = post.mirrorTarget.texture; u.uMir.value = 1;
      u.uMirPx.value.set(1 / post.mirrorTarget.width, 1 / post.mirrorTarget.height);
    }
    renderer.setRenderTarget(readBuffer);
    this.quad.render(renderer);
    renderer.autoClear = autoClear;
  }

  // The wet road's mirror (MIRROR_FRAG) into post.mirrorTarget.
  // mir: the World's scene.userData.hsMirror (its rain and clock for the rings).
  drawMirror(renderer, cam, mir) {
    const post = this.post, target = post.sceneTarget, mt = post.mirrorTarget, mu = post.mirrorQuad.material.uniforms;
    const pm = cam.projectionMatrix.elements, sky = this.scene.userData.hsSky;
    mu.tColor.value = target.texture; mu.tDepth.value = target.depthTexture;
    mu.uNear.value = cam.near; mu.uFar.value = cam.far; mu.uTan.value.set(1 / pm[0], 1 / pm[5]);
    mu.uPx.value.set(1 / mt.width, 1 / mt.height);
    mu.uCamRot.value.setFromMatrix4(cam.matrixWorld); mu.uCamPos.value.copy(cam.position);
    mu.uRain.value = mir.rain ? mir.rain.value : 0; mu.uRipT.value = mir.time ? mir.time.value : post.time % 3600;
    if (sky) {
      mu.uHzAway.value.copy(sky.away); mu.uHzHor.value.copy(sky.hor); mu.uHzGlow.value.copy(sky.glow); mu.uHzCity.value.copy(sky.city);
      mu.uSunDirW.value.copy(sky.sunDir); mu.uSkyZen.value.copy(sky.zen);
    } else for (const c of [mu.uHzAway, mu.uHzHor, mu.uHzGlow, mu.uHzCity, mu.uSkyZen]) c.value.setRGB(0, 0, 0);
    // the highest the road can stand in the picture: the horizon (level lines from the
    // camera, a kilometre out, to either side and ahead), plus a margin for a road
    // climbing ahead; everywhere if the camera looks steeply down or rolls over
    let top = 0;
    _fw.set(0, 0, -1).applyQuaternion(cam.quaternion); _fw.y = 0;
    if (_fw.lengthSq() < 1e-4) top = 1;
    else {
      _fw.normalize();
      for (let i = -1; i <= 1 && top < 1; i++) {
        _hz.set(_fw.x * 0.7 - _fw.z * 0.7 * i, 0, _fw.z * 0.7 + _fw.x * 0.7 * i).normalize().multiplyScalar(1000).add(cam.position).project(cam);
        top = _hz.z > 1 ? 1 : Math.max(top, (_hz.y + 1) * 0.5);
      }
    }
    mu.uTop.value = Math.min(1, top + 0.12);
    renderer.setRenderTarget(mt);
    post.mirrorQuad.render(renderer);
  }

  dispose() { this.quad.material.dispose(); }
}

// Sun shafts are soft and wide: gathered at a quarter of the picture's size
// and stretched back up, they look the same for a sixteenth of the work.
const RAYS_FRAG = `
  uniform sampler2D tDiffuse;
  uniform vec2 uSun;
  uniform float uAspect;
  varying vec2 vUv;
  void main(){
    vec2 toSun = uSun - vUv;
    vec2 stride = toSun * (0.94 / 16.0);
    // a fixed dither pattern, so the shafts do not boil from frame to frame
    float jit = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
    vec2 p = vUv + stride * jit;
    float shaft = 0.0, w = 1.0;
    for (int i = 0; i < 16; i++) {
      p += stride;
      vec3 smp = texture2D(tDiffuse, clamp(p, 0.0, 1.0)).rgb;
      // only what lies near the sun counts: lamps and tail lights must not throw shafts
      float near = 1.0 - smoothstep(0.08, 0.42, length((p - uSun) * vec2(uAspect, 1.0)));
      shaft += smoothstep(1.7, 3.4, max(smp.r, max(smp.g, smp.b))) * near * w;
      w *= 0.95;
    }
    float reach = length(toSun * vec2(uAspect, 1.0));
    gl_FragColor = vec4(vec3(shaft / 16.0 * exp(-reach * 1.5)), 1.0);
  }`;

// Lens streaks: at night a strong light (a street lamp, oncoming headlights)
// draws a faint horizontal line through itself, as a camera lens does. What is
// past a brightness threshold is taken at an eighth of the picture's size and
// smeared sideways in two widening passes, then added in the final pass.
const STREAK_BRIGHT_FRAG = `
  uniform sampler2D tDiffuse;
  uniform float uThreshold;
  varying vec2 vUv;
  void main(){
    vec3 c = texture2D(tDiffuse, vUv).rgb;
    float l = max(c.r, max(c.g, c.b));
    gl_FragColor = vec4(min(c * max(0.0, l - uThreshold) / max(l, 0.001), vec3(6.0)), 1.0);
  }`;
const STREAK_BLUR_FRAG = `
  uniform sampler2D tDiffuse;
  uniform float uStep;
  varying vec2 vUv;
  void main(){
    vec3 sum = texture2D(tDiffuse, vUv).rgb;
    float wsum = 1.0;
    for (int i = 1; i <= 7; i++) {
      float w = exp(-float(i) * 0.42);
      sum += (texture2D(tDiffuse, vUv + vec2(uStep * float(i), 0.0)).rgb + texture2D(tDiffuse, vUv - vec2(uStep * float(i), 0.0)).rgb) * w;
      wsum += 2.0 * w;
    }
    gl_FragColor = vec4(sum / wsum, 1.0);
  }`;

const FinalShader = {
  uniforms: {
    tDiffuse: { value: null },
    tAdapt: { value: null },        // 1 x 1: log2 of the frame's average brightness
    tRays: { value: null },         // quarter size: how much sun-shaft light reaches each pixel
    uAuto: { value: 0 },            // 0..1 how far the exposure follows the metered brightness
    uRef: { value: 0.5 },           // the average brightness that needs no correction
    uExposure: { value: 1.0 },
    uBlur: { value: 0 },            // 0..1 radial speed blur
    uFringe: { value: 0 },          // chromatic aberration toward the edges
    uVignette: { value: 0.25 },
    uGrain: { value: 0.012 },
    uTime: { value: 0 },
    uSaturation: { value: 1.08 },
    uContrast: { value: 1.06 },
    uShadowTint: { value: new THREE.Vector3(0.96, 1.0, 1.05) },     // cool shadows
    uHighlightTint: { value: new THREE.Vector3(1.04, 1.0, 0.95) },  // warm highlights
    uFlash: { value: new THREE.Vector3(0, 0, 0) },                  // additive screen flash
    uSharp: { value: 0.3 },                                         // unsharp amount
    uMono: { value: 0 },                                            // 0..1 toward black and white (photo filters)
    uTintMul: { value: new THREE.Vector3(1, 1, 1) },                // photo filter colour balance
    uLift: { value: new THREE.Vector3(0, 0, 0) },                   // photo filter: raised blacks, coloured
    uTexel: { value: new THREE.Vector2(1 / 1280, 1 / 720) },
    uSun: { value: new THREE.Vector2(0.5, 0.5) },                   // the sun's place on screen, uv
    uSunAmt: { value: 0 },                                          // 0 when it is off screen or below the horizon
    uSunColor: { value: new THREE.Vector3(1, 0.9, 0.75) },
    uAspect: { value: 16 / 9 },
    uDrops: { value: 0 },
    uStreak: { value: 0 },                                          // 0..1 horizontal lens streaks through strong lights
    tStreak: { value: null },
    uRays: { value: 0 },                                            // 0..1 shafts of light from a low sun                                           // 0..1 rain on the lens
    uScreen: { value: 0 },                                          // 0..1 rain on the windscreen (cockpit camera)
    uPush: { value: 0 },                                            // how far the airflow has pushed the drops up the glass (cells)
    tDepth: { value: null }, uNear: { value: 0.1 }, uFar: { value: 2000 },
    // Motion blur from the camera's own movement: each pixel is put back where it
    // was a shutter-time ago (uReproj: last frame's view-projection times the
    // inverse of this one) and the picture is smeared along that path. The road
    // by the lens streaks, the skyline stays sharp. uBox: screen boxes (centre,
    // half size, in uv) of the cars that travel with the camera, uBoxK how much
    // of the blur each keeps (0 for the player's own car).
    uMb: { value: 0 }, uReproj: { value: new THREE.Matrix4() }, uKeepNear: { value: 0 },
    uBox: { value: [0, 1, 2, 3, 4, 5].map(() => new THREE.Vector4(-9, -9, 0.001, 0.001)) },
    uBoxK: { value: [1, 1, 1, 1, 1, 1] },
    uBoxY: { value: [0, 0, 0, 0, 0, 0] },                           // the road's height under each (a car is what stands above it)
    uInvVp: { value: new THREE.Matrix4() },
    uFxaa: { value: 0 },                                            // 1 on 'medium': edge smoothing in place of multisampling
  },
  vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: `
    uniform sampler2D tDiffuse, tAdapt, tRays, tStreak;
    uniform float uStreak;
    uniform float uAuto, uRef;
    uniform float uExposure, uBlur, uFringe, uVignette, uGrain, uTime, uSaturation, uContrast;
    uniform vec3 uShadowTint, uHighlightTint, uFlash, uSunColor, uTintMul, uLift;
    uniform float uMono;
    uniform float uSharp, uSunAmt, uAspect, uDrops, uRays;
    uniform float uScreen, uPush, uNear, uFar;
    uniform sampler2D tDepth;
    uniform vec2 uTexel, uSun;
    uniform mat4 uReproj;
    uniform float uMb, uKeepNear;
    uniform vec4 uBox[6];
    uniform float uBoxK[6], uBoxY[6];
    uniform mat4 uInvVp;
    varying vec2 vUv;
    uniform float uFxaa;
    float hsMax3(vec3 c){ return max(c.r, max(c.g, c.b)); }
    float hsEdgeLuma(vec3 c){ float l = dot(c, vec3(0.2126, 0.7152, 0.0722)); return l / (1.0 + l); }
    float hsInBox(vec2 uv, vec4 b){ vec2 q = abs(uv - b.xy) / b.zw; return 1.0 - smoothstep(0.9, 1.05, max(q.x, q.y)); }
    // how far the point seen at uv (depth z) stands above the world height y0
    float hsAbove(vec2 uv, float z, float y0){ vec4 w = uInvVp * vec4(uv * 2.0 - 1.0, z * 2.0 - 1.0, 1.0); return w.y / w.w - y0; }

    // ACES filmic fit (Stephen Hill), as three.js uses. Names carry a prefix:
    // three.js injects its own tone-mapping functions into every shader.
    vec3 hsFilmFit(vec3 v){ vec3 a = v * (v + 0.0245786) - 0.000090537; vec3 b = v * (0.983729 * v + 0.4329510) + 0.238081; return a / b; }
    vec3 hsFilm(vec3 color, float exposure){
      const mat3 inM = mat3(0.59719, 0.07600, 0.02840, 0.35458, 0.90834, 0.13383, 0.04823, 0.01566, 0.83777);
      const mat3 outM = mat3(1.60475, -0.10208, -0.00327, -0.53108, 1.10813, -0.07276, -0.07367, -0.00605, 1.07602);
      color *= exposure / 0.6;
      color = inM * color; color = hsFilmFit(color); color = outM * color;
      return clamp(color, 0.0, 1.0);
    }
    vec3 hsEncode(vec3 c){ return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
    float hsNoise(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233)) + uTime * 43.0) * 43758.5453); }

    // Rain on the lens: the picture is cut into cells, a share of them (more as
    // the rain gets heavier) holds one drop that sits a while, some sliding
    // down, then gives way to the next. Returns how far the drop bends the view.
    float hsHash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
    vec3 hsDrop(vec2 uv, float cells, float t){
      vec2 g = uv * vec2(uAspect, 1.0) * cells;
      vec2 id = floor(g), f = fract(g) - 0.5;
      float h = hsHash(id), h2 = hsHash(id + 17.3);
      float life = fract(t * (0.1 + 0.16 * h) + h2);
      float on = step(h, uDrops * 0.8);
      vec2 c = (vec2(h2, fract(h * 7.31)) - 0.5) * 0.46;
      c.y -= life * life * 0.3 * step(0.55, h2);
      float r = 0.07 + 0.11 * fract(h * 13.7);
      vec2 q = f - c;
      float m = smoothstep(r, r * 0.5, length(q)) * on * smoothstep(1.0, 0.82, life) * smoothstep(0.0, 0.03, life);
      return vec3(q * m, m);
    }

    // Rain on the windscreen, seen from the driver's seat. Two wiper blades sweep
    // arcs from pivots at the foot of the glass; hsWiped is how long ago a blade last
    // passed this point (seconds; 99 where they never reach). p: uv, aspect-scaled.
    float hsWiped(vec2 p, float px, float P){
      vec2 d = p - vec2(px * uAspect, 0.36);
      float a = atan(d.y, d.x);
      if (length(d) > 0.68 || a < 0.12 || a > 3.02) return 99.0;
      float c1 = acos(clamp((a - 1.57) / 1.45, -1.0, 1.0)) * (P / 6.2832), c2 = P - c1, tc = mod(uTime, P);
      return tc >= c2 ? tc - c2 : tc >= c1 ? tc - c1 : tc + P - c2;
    }
    // One layer of beads: a share of the cells holds one, which lands some time after the
    // blade has passed (the heavier the rain, the sooner) and is pushed up the glass by
    // the airflow at speed, each column at its own rate. Returns how the bead bends the view.
    // (xy: the bend, z: the bead, w: its dark rim, where the glass-water edge turns light away)
    vec4 hsBead(vec2 uv, float cells, float seed, float age, float push){
      vec2 g = uv * vec2(uAspect, 1.0) * cells;
      float col = floor(g.x);
      g.y -= push * (0.4 + 0.6 * hsHash(vec2(col, seed)));
      vec2 id = floor(g), f = fract(g) - 0.5;
      float h = hsHash(id + seed), h2 = hsHash(id + seed + 17.3);
      float on = step(h * (2.4 - 1.6 * uScreen), age) * step(0.2, h2);
      vec2 c = (vec2(h2, fract(h * 7.31)) - 0.5) * 0.4;
      float r = 0.13 + 0.22 * fract(h * 13.7);
      vec2 q = (f - c) / r;
      float l = length(q);
      float m = smoothstep(1.0, 0.7, l) * on;
      return vec4(q * r * m, m, smoothstep(0.55, 0.95, l) * m);
    }

    void main(){
      vec2 dir = vUv - 0.5;
      float d = length(dir);
      float edge = smoothstep(0.12, 0.75, d);
      vec3 col = vec3(0.0);
      vec2 base = vUv;
      float wetLens = 0.0, beadRim = 0.0;
      if (uDrops > 0.01) {
        vec3 d1 = hsDrop(vUv, 7.0, uTime), d2 = hsDrop(vUv + 3.7, 15.0, uTime * 1.3);
        base -= (d1.xy * 0.085 + d2.xy * 0.04) / vec2(uAspect, 1.0);       // a drop shows the scene upside down and small
        wetLens = max(d1.z, d2.z);
      }
      if (uScreen > 0.01) {
        // only on the glass: what is seen through it lies more than about a metre away
        float z = texture2D(tDepth, vUv).x;
        float glass = smoothstep(0.85, 1.4, (uNear * uFar) / (uFar - z * (uFar - uNear)));
        if (glass > 0.0) {
          vec2 p = vUv * vec2(uAspect, 1.0);
          float P = mix(2.4, 1.2, uScreen);
          float age = min(hsWiped(p, 0.3, P), hsWiped(p, 0.7, P));
          float push = uPush;
          vec4 b1 = hsBead(vUv, 11.0, 1.7, age, push), b2 = hsBead(vUv + 0.37, 24.0, 5.3, age, push * 1.6);
          // a bead is a small lens: it shows the view upside down (its top sees the road)
          vec2 bent = base - (b1.xy * 0.2 + b2.xy * 0.11) / vec2(uAspect, 1.0) * glass;
          // not where the bent ray would see the car's own roof or pillars
          base = mix(base, bent, smoothstep(0.85, 1.4, (uNear * uFar) / (uFar - texture2D(tDepth, bent).x * (uFar - uNear))));
          wetLens = max(wetLens, max(b1.z, b2.z) * glass);
          beadRim = max(b1.w, b2.w) * glass;
        }
      }
      // Motion blur. The smear at each pixel is how far that point of the scene
      // moved across the screen during the shutter, found from its depth; a
      // radial push toward the edges is added on top for nitrous (uBlur).
      vec2 vel = -dir * (uBlur * 0.05 * edge);
      float own = 0.0;
      if (uMb > 0.001) {
        float z = texture2D(tDepth, base).x;
        vec4 was = uReproj * vec4(base * 2.0 - 1.0, z * 2.0 - 1.0, 1.0);
        if (was.w > 0.0001) vel += (base - (was.xy / was.w * 0.5 + 0.5)) * uMb;
        float keep = 1.0;
        // inside a car's box, only what stands above the road is the car
        for (int i = 0; i < 6; i++) {
          float in1 = hsInBox(base, uBox[i]);
          if (in1 > 0.0) keep = min(keep, mix(1.0, uBoxK[i], in1 * smoothstep(0.025, 0.08, hsAbove(base, z, uBoxY[i]))));
        }
        own = hsInBox(base, uBox[0]) * smoothstep(0.025, 0.08, hsAbove(base, z, uBoxY[0]));
        // what is within arm's reach of the lens is the car the camera rides in
        keep *= smoothstep(uKeepNear, uKeepNear * 1.5 + 0.001, (uNear * uFar) / (uFar - z * (uFar - uNear)));
        vel *= keep;
        float vl = length(vel);
        if (vl > 0.034) vel *= 0.034 / vl;
      }
      if (length(vel * vec2(uAspect, 1.0)) > uTexel.y * 1.5) {
        float jit = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5;
        float wsum = 0.0;
        for (int i = 0; i < BLUR_SAMPLES; i++) {
          vec2 uv = base + vel * ((float(i) + jit) / float(BLUR_SAMPLES - 1) - 0.5);
          // the road's smear must not pick up the player's car, which is sharp
          float in0 = hsInBox(uv, uBox[0]);
          if (in0 > 0.0) in0 *= smoothstep(0.025, 0.08, hsAbove(uv, texture2D(tDepth, uv).x, uBoxY[0]));
          float wt = 1.0 - 0.96 * in0 * (1.0 - own);
          // nor, from the cockpit or the hood, the car's own bonnet, pillars and mirrors:
          // the street seen past them smeared their paint across the glass as an amber haze
          if (uKeepNear > 0.0) wt *= 0.01 + 0.99 * smoothstep(uKeepNear, uKeepNear * 1.5 + 0.001, (uNear * uFar) / (uFar - texture2D(tDepth, uv).x * (uFar - uNear)));
          col += texture2D(tDiffuse, uv).rgb * wt; wsum += wt;
        }
        col /= max(wsum, 0.001);
      } else {
        col = texture2D(tDiffuse, base).rgb;
        if (uFxaa > 0.5) {
          // 'medium' has no multisampling: soften stair-stepped edges here instead (FXAA,
          // the short console form), judged on brightness as the eye will see it.
          vec3 cNW = texture2D(tDiffuse, base + vec2(-uTexel.x, uTexel.y)).rgb, cNE = texture2D(tDiffuse, base + uTexel).rgb;
          vec3 cSW = texture2D(tDiffuse, base - uTexel).rgb, cSE = texture2D(tDiffuse, base + vec2(uTexel.x, -uTexel.y)).rgb;
          float lM = hsEdgeLuma(col), lNW = hsEdgeLuma(cNW), lNE = hsEdgeLuma(cNE), lSW = hsEdgeLuma(cSW), lSE = hsEdgeLuma(cSE);
          float lMin = min(lM, min(min(lNW, lNE), min(lSW, lSE))), lMax = max(lM, max(max(lNW, lNE), max(lSW, lSE)));
          if (lMax - lMin > max(0.03, lMax * 0.1)) {
            vec2 dr = vec2(-((lNW + lNE) - (lSW + lSE)), (lNW + lSW) - (lNE + lSE));
            float reduce = max((lNW + lNE + lSW + lSE) * 0.03125, 0.0078125);
            dr = clamp(dr / (min(abs(dr.x), abs(dr.y)) + reduce), -8.0, 8.0) * uTexel;
            vec3 a1 = texture2D(tDiffuse, base - dr * 0.16667).rgb, a2 = texture2D(tDiffuse, base + dr * 0.16667).rgb;
            vec3 b1 = texture2D(tDiffuse, base - dr * 0.5).rgb, b2 = texture2D(tDiffuse, base + dr * 0.5).rgb;
            // each sample weighed by its brightness, so one very bright pixel does not fatten the edge
            float wa1 = 1.0 / (1.0 + hsMax3(a1)), wa2 = 1.0 / (1.0 + hsMax3(a2)), wb1 = 1.0 / (1.0 + hsMax3(b1)), wb2 = 1.0 / (1.0 + hsMax3(b2));
            vec3 rA = (a1 * wa1 + a2 * wa2) / (wa1 + wa2);
            vec3 rB = (a1 * wa1 + a2 * wa2 + b1 * wb1 + b2 * wb2) / (wa1 + wa2 + wb1 + wb2);
            float lB = hsEdgeLuma(rB);
            col = lB < lMin || lB > lMax ? rA : rB;
          }
        } else
        // Sharpen against the four neighbours, held inside their range so edges do not ring.
        if (uSharp > 0.0) {
          vec3 n = texture2D(tDiffuse, base + vec2(0.0, uTexel.y)).rgb, s2 = texture2D(tDiffuse, base - vec2(0.0, uTexel.y)).rgb;
          vec3 e = texture2D(tDiffuse, base + vec2(uTexel.x, 0.0)).rgb, w = texture2D(tDiffuse, base - vec2(uTexel.x, 0.0)).rgb;
          vec3 lo = min(col, min(min(n, s2), min(e, w))), hi = max(col, max(max(n, s2), max(e, w)));
          col = clamp(col + (col - (n + s2 + e + w) * 0.25) * uSharp, lo, hi);
        }
      }
      if (uFringe > 0.0005) {
        vec2 off = dir * uFringe * edge * 0.006;
        col.r = mix(col.r, texture2D(tDiffuse, vUv + off).r, 0.85);
        col.b = mix(col.b, texture2D(tDiffuse, vUv - off).b, 0.85);
      }
      col *= 1.0 + 0.12 * wetLens;      // a drop gathers a little light
      col *= 1.0 - 0.45 * beadRim;
      // Sun shafts: light from a low sun streaming through the gaps between
      // buildings, gathered at quarter size just before this pass (see RAYS_FRAG).
      if (uStreak > 0.01) col += texture2D(tStreak, vUv).rgb * vec3(0.62, 0.8, 1.15) * uStreak;      // a lens streak runs a little blue
      if (uRays > 0.01 && uSunAmt > 0.001) col += uSunColor * (texture2D(tRays, vUv).r * uRays * uSunAmt * 1.28);
      // Lens flare: only when the sun itself is what the camera sees at that
      // spot (a bright pixel there), so it disappears behind buildings.
      if (uSunAmt > 0.001) {
        float sunLum = dot(texture2D(tDiffuse, clamp(uSun, 0.0, 1.0)).rgb, vec3(0.2126, 0.7152, 0.0722));
        float seen = uSunAmt * smoothstep(1.2, 4.5, sunLum);
        if (seen > 0.001) {
          vec2 dv = (vUv - uSun) * vec2(uAspect, 1.0);
          float r = length(dv);
          float glow = exp(-r * 4.5) * 0.22 + exp(-r * 16.0) * 0.45;
          float streak = exp(-abs(dv.y) * 70.0) * exp(-abs(dv.x) * 2.4) * 0.32;
          vec2 axis = vec2(0.5) - uSun;
          float ghosts = 0.0;
          for (int i = 0; i < 3; i++) {
            float t = 0.7 + float(i) * 0.55;
            float gr = length((vUv - (uSun + axis * t)) * vec2(uAspect, 1.0));
            float size = 0.035 + float(i) * 0.03;
            ghosts += smoothstep(size, size * 0.55, gr) * 0.035;
          }
          col += uSunColor * seen * (glow + streak + ghosts);
        }
      }
      // Open up for a dark frame and close down for a bright one, part of the way:
      // shade still reads darker than sunlight, and neither loses its detail.
      float avg = exp2(texture2D(tAdapt, vec2(0.5)).r);
      float fit = mix(1.0, clamp(pow(uRef / max(avg, 0.001), 0.6), 0.82, 1.7), uAuto);
      col = hsFilm(col, uExposure * fit);
      // Grade in display-linear: saturation, contrast, split tone.
      float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col = max(mix(vec3(luma), col, uSaturation), 0.0);
      // Contrast about mid grey. Above it a straight line; below it a parabola that
      // meets the line smoothly at 0.18 (same slope) and reaches black only at
      // black, so shadows deepen without the darkest tenth of the range clipping
      // to black as a straight line through 0.18 made it.
      vec3 cLo = col + (uContrast - 1.0) / 0.18 * col * (col - 0.18);
      vec3 cHi = (col - 0.18) * uContrast + 0.18;
      col = mix(cLo, cHi, step(0.18, col));
      col *= mix(uShadowTint, uHighlightTint, smoothstep(0.05, 0.75, luma));
      col = max(col, 0.0);
      // Photo filters (identity outside photo mode): toward black and white, a colour balance, lifted blacks.
      col = mix(col, vec3(dot(col, vec3(0.2126, 0.7152, 0.0722))), uMono);
      col = col * uTintMul + uLift * (1.0 - clamp(col, 0.0, 1.0));
      col *= 1.0 - uVignette * smoothstep(0.35, 0.95, d);
      col += uFlash * (0.35 + 0.65 * edge);
      col = hsEncode(clamp(col, 0.0, 1.0));
      col += (hsNoise(gl_FragCoord.xy) - 0.5) * uGrain;
      gl_FragColor = vec4(col, 1.0);
    }`,
};

export class Post {
  constructor(renderer) {
    this.renderer = renderer;
    this.enabled = false;
    this.quality = 'low';
    this.width = 1; this.height = 1; this.ratio = 1;
    this.time = 0;
    this.mirage = 0;          // heat haze strength, from look.mirage
    this.cloudShadows = true; // shadows of the heaped cloud on the ground (needs the Sky's scene.userData.hsSky.clouds); false to time the frame without them
    this.air = true;          // aerial perspective (needs the Sky's scene.userData.hsSky); false to time the frame without it
    this.mirror = true;       // the wet road's mirror (needs the World's scene.userData.hsMirror); false to time the frame without it
    this.blur = 0; this.fringe = 0; this.drops = 0; this.screen = 0;
    this.msaa = 4;              // samples a pixel for the scene on 'high'
    this.flash = new THREE.Vector3();
    this.composer = null;
    this.camera = null;         // any camera of the game's kind; the occlusion pass needs one to set itself up
  }

  build() {
    const r = this.renderer;
    const size = r.getDrawingBufferSize(new THREE.Vector2());
    const samples = this.quality === 'high' && r.capabilities.isWebGL2 ? this.msaa : 0;
    this.release();
    // The scene: multisampled on 'high', with a depth texture the occlusion reads.
    const depth = new THREE.DepthTexture(size.x, size.y);
    depth.type = THREE.UnsignedIntType;
    this.sceneTarget = new THREE.WebGLRenderTarget(size.x, size.y, { type: THREE.HalfFloatType, samples, depthTexture: depth });
    // Everything after the scene works on plain buffers.
    const composer = new EffectComposer(r, new THREE.WebGLRenderTarget(size.x, size.y, { type: THREE.HalfFloatType, depthBuffer: false }));
    composer.setPixelRatio(1);     // targets are already sized in physical pixels
    // Ambient occlusion ('high' only). Darkens creases and contact points: under
    // cars, along barriers, between buildings. It reads the scene's own depth,
    // so see-through decals, glows and light pools, which write none, cast nothing.
    this.ao = null;
    if (this.quality === 'high' && this.camera) {
      this.ao = new GTAOPass(null, this.camera, size.x / 2, size.y / 2, undefined,
        { radius: 1.5, distanceExponent: 1.3, thickness: 1.4, scale: 1.1, samples: 8, distanceFallOff: 1, screenSpaceRadius: false },
        { lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 5, radiusExponent: 1.4, rings: 2, samples: 8 });
      this.ao.blendIntensity = 0.85;
      this.ao.setGBuffer(depth, undefined);          // normals are rebuilt from the depth
      this.ao.gtaoMaterial.needsUpdate = true; this.ao.pdMaterial.needsUpdate = true;
    }
    // The wet road's mirror (medium and high): its own buffer, at reduced size (ScenePass.setSize).
    this.mirrorTarget = null; this.mirrorQuad = null;
    if (this.camera && r.capabilities.isWebGL2) {
      this.mirrorTarget = new THREE.WebGLRenderTarget(2, 2, { type: THREE.HalfFloatType, depthBuffer: false });
      this.mirrorQuad = new FullScreenQuad(new THREE.ShaderMaterial({
        defines: { STEPS: this.quality === 'high' ? 20 : 12 },
        uniforms: { tColor: { value: null }, tDepth: { value: null }, uTan: { value: new THREE.Vector2(1, 1) }, uPx: { value: new THREE.Vector2(1, 1) },
          uCamRot: { value: new THREE.Matrix3() }, uCamPos: { value: new THREE.Vector3() }, uNear: { value: 0.3 }, uFar: { value: 2000 }, uTop: { value: 1 },
          uRain: { value: 0 }, uRipT: { value: 0 },
          uHzAway: { value: new THREE.Color() }, uHzHor: { value: new THREE.Color() }, uHzGlow: { value: new THREE.Color() }, uHzCity: { value: new THREE.Color() },
          uSunDirW: { value: new THREE.Vector3(0, 1, 0) }, uSkyZen: { value: new THREE.Color() } },
        vertexShader: QUAD_VERT, fragmentShader: MIRROR_FRAG, toneMapped: false, depthTest: false, depthWrite: false,
      }));
    }
    this.scenePass = new ScenePass(this);
    composer.addPass(this.scenePass);
    // Depth of field, switched on only for the showroom and the cinematic
    // camera: the car stays sharp, what is behind it softens.
    this.dof = null;
    if (this.camera) {
      // It reads the scene's own depth. (The stock pass draws the whole scene
      // again, into a depth buffer of its own, every frame it is on.)
      this.dof = new ShaderPass(BokehShader, 'tColor');
      this.dof.material.defines.DEPTH_PACKING = 0;
      this.dof.uniforms.tDepth.value = depth;
      this.dof.uniforms.aspect.value = size.x / Math.max(1, size.y);
      this.dof.enabled = false;
      composer.addPass(this.dof);
    }
    // Bloom at half resolution. The threshold sits well above sunlit white
    // paint (about 1.5 in this scene's HDR), so only light sources, the sun
    // and hard highlights glow.
    const Bloom = this.quality === 'medium' ? MediumBloom : UnrealBloomPass;
    this.bloom = new Bloom(new THREE.Vector2(size.x / 2, size.y / 2), 0.3, 0.5, 2.0);
    composer.addPass(this.bloom);
    this.final = new ShaderPass(FinalShader);
    this.final.material.defines.BLUR_SAMPLES = this.quality === 'medium' ? 5 : 9;
    composer.addPass(this.final);
    this.composer = composer;
    // Eye adaptation: meter what the final pass is about to show, just before it draws.
    const tiny = (w, filter) => new THREE.WebGLRenderTarget(w, w, { type: THREE.HalfFloatType, minFilter: filter, magFilter: filter, depthBuffer: false });
    this.meter = tiny(32, THREE.LinearFilter);
    this.adapt = [tiny(1, THREE.NearestFilter), tiny(1, THREE.NearestFilter)];
    this.meterQuad = new FullScreenQuad(new THREE.ShaderMaterial({ uniforms: { tDiffuse: { value: null }, tDepth: { value: null }, uKeepNear: { value: 0 }, uNear: { value: 0.1 }, uFar: { value: 2000 } }, vertexShader: QUAD_VERT, fragmentShader: METER_FRAG, toneMapped: false, depthTest: false, depthWrite: false }));
    this.adaptQuad = new FullScreenQuad(new THREE.ShaderMaterial({ uniforms: { tMeter: { value: this.meter.texture }, tPrev: { value: null }, uDt: { value: 0 }, uReset: { value: 1 } }, vertexShader: QUAD_VERT, fragmentShader: ADAPT_FRAG, toneMapped: false, depthTest: false, depthWrite: false }));
    this.adaptFresh = true;
    this.meterElapsed = 0;
    // Sun shafts, at a quarter of the picture's size.
    this.raysTarget = new THREE.WebGLRenderTarget(Math.max(2, size.x >> 2), Math.max(2, size.y >> 2), { depthBuffer: false });
    const eighth = () => new THREE.WebGLRenderTarget(Math.max(2, size.x >> 3), Math.max(2, size.y >> 3), { type: THREE.HalfFloatType, depthBuffer: false });
    this.streak = [eighth(), eighth()];
    this.streakBright = new FullScreenQuad(new THREE.ShaderMaterial({ uniforms: { tDiffuse: { value: null }, uThreshold: { value: 2.2 } }, vertexShader: QUAD_VERT, fragmentShader: STREAK_BRIGHT_FRAG, toneMapped: false, depthTest: false, depthWrite: false }));
    this.streakBlur = new FullScreenQuad(new THREE.ShaderMaterial({ uniforms: { tDiffuse: { value: null }, uStep: { value: 0 } }, vertexShader: QUAD_VERT, fragmentShader: STREAK_BLUR_FRAG, toneMapped: false, depthTest: false, depthWrite: false }));
    this.raysQuad = new FullScreenQuad(new THREE.ShaderMaterial({ uniforms: { tDiffuse: { value: null }, uSun: { value: new THREE.Vector2(0.5, 0.5) }, uAspect: { value: 16 / 9 } }, vertexShader: QUAD_VERT, fragmentShader: RAYS_FRAG, toneMapped: false, depthTest: false, depthWrite: false }));
    this.final.uniforms.tRays.value = this.raysTarget.texture;
    const draw = this.final.render.bind(this.final);
    this.final.render = (renderer, writeBuffer, readBuffer, dt, mask) => {
      this.meterElapsed += dt || 0.016;
      if (this.quality === 'high' || this.adaptFresh || this.meterElapsed >= 0.1) {
        this.measure(renderer, readBuffer.texture, this.meterElapsed);
        this.meterElapsed = 0;
      }
      const fu = this.final.uniforms;
      if (fu.uRays.value > 0.01 && fu.uSunAmt.value > 0.001) {
        const ru = this.raysQuad.material.uniforms;
        ru.tDiffuse.value = readBuffer.texture; ru.uSun.value.copy(fu.uSun.value); ru.uAspect.value = fu.uAspect.value;
        renderer.setRenderTarget(this.raysTarget);
        this.raysQuad.render(renderer);
      }
      if (fu.uStreak.value > 0.01) this.drawStreaks(renderer, readBuffer.texture);
      draw(renderer, writeBuffer, readBuffer, dt, mask);
    };
  }

  drawStreaks(renderer, texture) {
    const [a, b] = this.streak;
    this.streakBright.material.uniforms.tDiffuse.value = texture;
    renderer.setRenderTarget(a);
    this.streakBright.render(renderer);
    const u = this.streakBlur.material.uniforms, px = 1 / a.width;
    let src = a, dst = b;
    for (const k of [2, 11]) {                    // two widening passes: about a quarter of the picture's width in all
      u.tDiffuse.value = src.texture; u.uStep.value = px * k;
      renderer.setRenderTarget(dst);
      this.streakBlur.render(renderer);
      [src, dst] = [dst, src];
    }
    this.final.uniforms.tStreak.value = src.texture;
  }

  measure(renderer, texture, dt) {
    const back = renderer.getRenderTarget();
    const mu = this.meterQuad.material.uniforms, fu = this.final.uniforms;
    mu.tDiffuse.value = texture;
    mu.tDepth.value = fu.tDepth.value; mu.uKeepNear.value = fu.tDepth.value ? fu.uKeepNear.value : 0;
    mu.uNear.value = fu.uNear.value; mu.uFar.value = fu.uFar.value;
    renderer.setRenderTarget(this.meter);
    this.meterQuad.render(renderer);
    const [prev, next] = this.adapt;
    const u = this.adaptQuad.material.uniforms;
    u.tPrev.value = prev.texture; u.uDt.value = dt || 0.016; u.uReset.value = this.adaptFresh ? 1 : 0;
    renderer.setRenderTarget(next);
    this.adaptQuad.render(renderer);
    renderer.setRenderTarget(back);
    this.adapt[0] = next; this.adapt[1] = prev;
    this.adaptFresh = false;
    this.final.uniforms.tAdapt.value = next.texture;
  }

  // Forget the adapted brightness: the next frame starts from its own reading
  // (a change of scene, where easing over from the old one would show).
  resetAdapt() { this.adaptFresh = true; }

  // The adapted average brightness, read back from the GPU. Slow: for tuning and tests only.
  measured() {
    if (!this.adapt) return 0;
    const px = new Uint16Array(4);
    this.renderer.readRenderTargetPixels(this.adapt[0], 0, 0, 1, 1, px);
    return Math.pow(2, THREE.DataUtils.fromHalfFloat(px[0]));
  }

  // Free the composer and every pass on it: the composer frees only its own
  // buffers, and the bloom pass alone holds ten render targets.
  release() {
    if (!this.composer) return;
    for (const p of this.composer.passes) if (p.dispose) p.dispose();
    this.composer.dispose();
    if (this.ao) this.ao.dispose();                 // not on the composer: the scene pass drives it
    if (this.mirrorTarget) { this.mirrorTarget.dispose(); this.mirrorQuad.material.dispose(); this.mirrorTarget = null; this.mirrorQuad = null; }
    this.sceneTarget.dispose();
    if (this.sceneTarget.depthTexture) this.sceneTarget.depthTexture.dispose();
    this.raysTarget.dispose(); this.raysQuad.material.dispose();
    this.streak[0].dispose(); this.streak[1].dispose(); this.streakBright.material.dispose(); this.streakBlur.material.dispose();
    this.composer = null; this.ao = null; this.dof = null; this.sceneTarget = null; this.scenePass = null;
    if (this.meter) {
      this.meter.dispose(); this.adapt[0].dispose(); this.adapt[1].dispose();
      this.meterQuad.material.dispose(); this.adaptQuad.material.dispose();
      this.meter = null; this.adapt = null;
    }
  }

  setQuality(q) {
    const enabled = q !== 'low';
    if (q === this.quality && this.composer && enabled) return;
    this.quality = q;
    this.enabled = enabled;
    if (enabled) { this.build(); this.sizeBuffers(); this.sizeFinal(); }
    else this.release();
  }

  setSize(width, height, ratio) {
    this.width = width; this.height = height; this.ratio = ratio;
    if (this.composer) { this.sizeBuffers(); this.sizeFinal(); }
  }

  // Whole pixels: a window 1117 points tall at 1.5x is 1675.5, and half a pixel
  // must not reach the render targets.
  sizeBuffers() {
    this.composer.setSize(Math.max(2, Math.floor(this.width * this.ratio)), Math.max(2, Math.floor(this.height * this.ratio)));
  }

  sizeFinal() {
    if (!this.final) return;
    const u = this.final.uniforms;
    u.uTexel.value.set(1 / Math.max(1, this.width * this.ratio), 1 / Math.max(1, this.height * this.ratio));
    if (this.streak) for (const t of this.streak) t.setSize(Math.max(2, Math.round(this.width * this.ratio / 8)), Math.max(2, Math.round(this.height * this.ratio / 8)));
    if (this.raysTarget) this.raysTarget.setSize(Math.max(2, Math.round(this.width * this.ratio / 4)), Math.max(2, Math.round(this.height * this.ratio / 4)));
    u.uAspect.value = this.width / Math.max(1, this.height);
    if (this.dof) this.dof.uniforms.aspect.value = u.uAspect.value;
  }

  // A brief colored pulse at the screen edges (near miss, tier up, crash).
  pulse(r, g, b) { this.flash.set(Math.max(this.flash.x, r), Math.max(this.flash.y, g), Math.max(this.flash.z, b)); }

  // look: { blur 0..1, fringe 0..1, vignette 0..1, exposure, bloom, threshold, golden 0..1, night 0..1,
  //         sharp, sunAmt 0..1 with sunX, sunY (uv) and sunR, sunG, sunB (taken halfway to scene.userData.hsSky.sunCol when there is one),
  //         auto 0..1 (eye adaptation) with ref (the average brightness left alone), rain 0..1, drops 0..1 (rain on the lens), rays 0..1 (sun shafts), streak 0..1 (lens streaks), mirage 0..1 (heat haze on the far road),
  //         screen 0..1 (rain on the windscreen, cockpit camera) with speed (m/s) } - any may be omitted.
  render(scene, camera, dt, look) {
    if (!this.enabled) {
      // 'low': straight to the screen through the renderer's own tone mapping. Its
      // exposure is set to match the post-processed tiers (they expose 1 / 0.6 up)
      // and follows the same day, night and tunnel exposure.
      this.renderer.toneMappingExposure = 1.3 * (look?.exposure || 1) * (1 - 0.22 * (look?.night || 0));
      this.renderer.render(scene, camera);
      return;
    }
    this.time += dt;
    const u = this.final.uniforms;
    const k = Math.min(1, dt * 6);
    this.blur += ((look && look.blur) || 0) * k - this.blur * k;
    this.fringe += ((look && look.fringe) || 0) * k - this.fringe * k;
    this.drops += (((look && look.drops) || 0) - this.drops) * Math.min(1, dt * 1.2);
    u.uDrops.value = this.drops < 0.01 ? 0 : this.drops;
    // the windscreen: builds up over a second or so, gone at once when the camera leaves the seat
    const scr = (look && look.screen) || 0;
    this.screen = scr > 0 ? this.screen + (scr - this.screen) * Math.min(1, dt * 1.5) : 0;
    u.uScreen.value = this.screen < 0.01 || !this.sceneTarget.depthTexture ? 0 : this.screen;
    if (u.uScreen.value > 0) {
      u.tDepth.value = this.sceneTarget.depthTexture; u.uNear.value = camera.near; u.uFar.value = camera.far;
      this.push = ((this.push || 0) + dt * Math.max(0, ((look && look.speed) || 0) - 8) * 0.06) % 1000;
      u.uPush.value = this.push;
    }
    u.uBlur.value = this.blur;
    u.uFringe.value = this.fringe;
    u.uFxaa.value = this.quality === 'medium' ? 1 : 0;
    // Motion blur: where every pixel was one shutter-time ago.
    camera.updateMatrixWorld();
    _vp.multiplyMatrices(camera.projectionMatrix, _inv.copy(camera.matrixWorld).invert());
    const mb = (look && look.mb) || 0, depthTex = this.sceneTarget.depthTexture;
    // a cut (the camera somewhere else entirely) must not smear across the screen
    const cut = !this.prevVp || _camNow.setFromMatrixPosition(camera.matrixWorld).distanceTo(this.prevCam) > 12;
    if (mb > 0.001 && depthTex && dt > 0.0005 && !cut) {
      u.uMb.value = mb * Math.min(1.0, (1 / 125) / dt);      // shutter 1/125 s (1/90 until 2026-11-18: the road by the lens lost all its texture)
      u.uReproj.value.multiplyMatrices(this.prevVp, _inv.copy(_vp).invert());
      u.uInvVp.value.copy(_inv);
      u.tDepth.value = depthTex; u.uNear.value = camera.near; u.uFar.value = camera.far;
      u.uKeepNear.value = look.keepNear || 0;
      const bx = look.boxes, bk = look.boxK;
      for (let i = 0; i < 6; i++) {
        if (bx && i < (look.boxCount || 0)) { u.uBox.value[i].set(bx[i * 4], bx[i * 4 + 1], bx[i * 4 + 2], bx[i * 4 + 3]); u.uBoxK.value[i] = bk[i]; u.uBoxY.value[i] = look.boxY ? look.boxY[i] : 0; }
        else { u.uBox.value[i].set(-9, -9, 0.001, 0.001); u.uBoxK.value[i] = 1; }
      }
    } else u.uMb.value = 0;
    (this.prevVp || (this.prevVp = new THREE.Matrix4())).copy(_vp);
    (this.prevCam || (this.prevCam = new THREE.Vector3())).setFromMatrixPosition(camera.matrixWorld);
    u.uTime.value = this.time % 100;
    if (look) {
      if (look.vignette !== undefined) u.uVignette.value = look.vignette;
      if (look.exposure !== undefined) u.uExposure.value = look.exposure;
      if (look.bloom !== undefined) this.bloom.strength = look.bloom;
      if (look.threshold !== undefined) this.bloom.threshold = look.threshold;
      u.uAuto.value = look.auto || 0;
      if (look.ref !== undefined) u.uRef.value = look.ref;
      u.uSunAmt.value = look.sunAmt || 0;
      u.uRays.value = look.rays || 0;
      u.uStreak.value = look.streak || 0;
      this.mirage = look.mirage || 0;
      if (look.sunAmt) {
        u.uSun.value.set(look.sunX, look.sunY); u.uSunColor.value.set(look.sunR, look.sunG, look.sunB);
        // halfway to the colour of the Sky's own sun, the light the scene is lit by
        const s = scene.userData && scene.userData.hsSky && scene.userData.hsSky.sunCol;
        if (s) { const m = Math.max(s.r, s.g, s.b, 1e-4); u.uSunColor.value.lerp(_sc.set(s.r / m, s.g / m, s.b / m), 0.5); }
      }
      // Grade by time of day: golden hour runs warm, night runs cool and a touch harder.
      const gold = look.golden || 0, nt = look.night || 0;
      u.uHighlightTint.value.set(1.04 + 0.07 * gold - 0.03 * nt, 1.0 + 0.01 * gold, 0.95 - 0.08 * gold + 0.06 * nt);
      u.uShadowTint.value.set(0.96 + 0.03 * gold - 0.05 * nt, 1.0 - 0.02 * gold, 1.05 + 0.03 * gold + 0.08 * nt);
      // Rain takes the colour out of the day.
      // (less than it did: the wet road's mirror keeps the lights and the sky's colour)
      u.uSaturation.value = 1.17 + 0.0 * gold - 0.11 * nt - 0.07 * (look.rain || 0);
      // (the contrast curve no longer clips the darkest tenth to black, so it can run a little harder)
      u.uContrast.value = 1.21 - 0.1 * nt;
      u.uSharp.value = look.sharp === undefined ? 0.3 : look.sharp;
      // A photo filter adjusts the grade on top: { sat, con, mono, tint: [r,g,b], lift: [r,g,b], expo, vignette }.
      const f = look.filter;
      if (f) {
        u.uSaturation.value *= f.sat ?? 1; u.uContrast.value *= f.con ?? 1;
        u.uMono.value = f.mono || 0;
        if (f.tint) u.uTintMul.value.fromArray(f.tint); else u.uTintMul.value.set(1, 1, 1);
        if (f.lift) u.uLift.value.fromArray(f.lift); else u.uLift.value.set(0, 0, 0);
        u.uExposure.value = (look.exposure ?? u.uExposure.value) * (f.expo ?? 1);
        if (f.vignette !== undefined) u.uVignette.value = f.vignette;
      } else { u.uMono.value = 0; u.uTintMul.value.set(1, 1, 1); u.uLift.value.set(0, 0, 0); }
    }
    this.flash.multiplyScalar(Math.exp(-7 * dt));
    u.uFlash.value.copy(this.flash);
    this.scenePass.scene = scene;
    this.scenePass.camera = camera;
    this.scenePass.aoOn = !(look && look.ao === false);
    if (this.ao) this.ao.camera = camera;
    if (this.dof) {
      const d = look && look.dof;
      this.dof.enabled = !!d;
      if (d) {
        this.dof.uniforms.nearClip.value = camera.near; this.dof.uniforms.farClip.value = camera.far;
        this.dof.uniforms.focus.value = d.focus; this.dof.uniforms.aperture.value = d.aperture; this.dof.uniforms.maxblur.value = d.maxblur || 0.006;
      }
    }
    this.composer.render(dt);
  }
}
