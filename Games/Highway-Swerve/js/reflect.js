// Live reflections: a small cube map of the scene around the player's car,
// redrawn one face at a time, so paint and glass mirror the real sky, road,
// buildings and traffic. The player's own car sits on layer 1 and is left out.
import * as THREE from 'three';

export const CAR_LAYER = 1;

// Where the cube map now on the materials was captured: xyz the probe, w the
// road height under it (the probe sits PROBE_LIFT above the car's road point).
// The paint shader in cars.js projects each reflection ray onto a ground plane
// at w and a sphere round xyz before it samples the map, so the road and the
// lane lines reflect at the right place on the sills and slide past as the car
// moves, instead of standing still between captures.
export const PROBE_LIFT = 0.9;
export const PROBE = { value: new THREE.Vector4(0, -1e4, 0, 0) };

export class Reflections {
  constructor(renderer) {
    this.renderer = renderer;
    this.enabled = false;
    this.size = 0;
    this.every = 1;          // frames between face updates
    this.face = 0;
    this.tick = 0;
    this.target = null;
    this.camera = null;
    this.primed = false;
  }

  // Smaller probes update less often. A face spans 90 degrees at every size.
  setQuality(q) {
    const size = Reflections.SIZES[q] || 0;
    this.every = q === 'high' ? 1 : q === 'medium' ? 4 : 8;
    if (size === this.size) return;
    this.size = size;
    if (this.target) { this.target.dispose(); this.target = null; this.camera = null; }
    this.enabled = size > 0;
    if (!this.enabled) return;
    this.target = new THREE.WebGLCubeRenderTarget(size, { type: THREE.HalfFloatType, generateMipmaps: false });
    this.camera = new THREE.CubeCamera(0.6, q === 'high' ? 900 : 450, this.target);
    this.camera.layers.set(0);
    for (const c of this.camera.children) c.layers.set(0);
    this.primed = false;
    this.face = 0;
  }

  // Face size per quality. 256 on high: the clear coat samples the sharpest
  // level, and at 128 a 90 degree face spread over a car's roof was visibly
  // soft. Measured cost in README (Rendering).
  // 'low': none, the static studio map (main.js applyEnv). Its 32 px probe (24 November release) drew the road
  // into a target of its own, so every road shader was compiled twice while loading (173 programs
  // against 136 without it; the load a third longer on a software GPU) and the scene was drawn
  // again every eighth frame. Taken off 2026-12-16 for slow machines.
  static SIZES = { high: 256, medium: 64 };

  get texture() { return this.target ? this.target.texture : null; }

  // Call once per frame, before the main render. position: the car, a little above the road.
  update(scene, position) {
    if (!this.enabled) return;
    const r = this.renderer, cam = this.camera;
    if (!this.primed) {
      // The first draw fills all six faces and lets three.js set up the face cameras.
      cam.position.copy(position);
      const shadows = r.shadowMap.autoUpdate;
      if (this.every > 1) r.shadowMap.autoUpdate = false;
      try { cam.update(r, scene); } finally { r.shadowMap.autoUpdate = shadows; }
      this.target.texture.needsPMREMUpdate = true;
      PROBE.value.set(position.x, position.y, position.z, position.y - PROBE_LIFT);
      this.primed = true;
      return;
    }
    if (++this.tick % this.every !== 0) return;
    if (this.face === 0) { cam.position.copy(position); cam.updateMatrixWorld(true); }
    const prevTarget = r.getRenderTarget();
    const prevXr = r.xr.enabled, prevShadows = r.shadowMap.autoUpdate;
    r.xr.enabled = false;
    r.shadowMap.autoUpdate = false;        // reuse the shadow maps the main view drew last frame
    r.setRenderTarget(this.target, this.face);
    r.render(scene, cam.children[this.face]);
    r.setRenderTarget(prevTarget);
    r.xr.enabled = prevXr;
    r.shadowMap.autoUpdate = prevShadows;
    this.face = (this.face + 1) % 6;
    // Once round all six: let the materials rebuild their blurred copies.
    // The probe position goes with it: the map the materials see from now on was
    // drawn from cam.position (set when face 0 began).
    if (this.face === 0) {
      this.target.texture.needsPMREMUpdate = true;
      PROBE.value.set(cam.position.x, cam.position.y, cam.position.z, cam.position.y - PROBE_LIFT);
    }
  }

  // Start over at a new place (after a teleport or a venue change).
  reset() { this.primed = false; this.face = 0; }
}
