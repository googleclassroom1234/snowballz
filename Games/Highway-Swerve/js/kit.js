// Body kits drawn (2026-12-11; the rules and prices are in parts.js): the spoiler, front bumper, side
// skirts and rear bumper of one PlayerCar, for js/fit.js (CarFit makes one of these the first time a car
// has a kit part). Ported from the Roblox version's Kit.body.
//  - The pieces made for each car are in assets/cars/kits/<model>.glb (tools/models/kits/build.mjs): lips,
//    splitters and dams, skirts, diffusers and the lip and ducktail spoilers, measured off the car's own
//    bodywork. The big wings, which go on any car, are in kits/wings.glb, and kits/kits.json says where on
//    each car one stands (and that a hatchback's stands on its roof, on short legs).
//  - Files load the first time a car wants one, and stay: every car of that model shares the geometry,
//    as all cars share the wheels'. A car's own meshes and materials go when the part does or the car does.
//  - Body Color is the car's own paint material, so it follows the paint, its finish, a livery, the dirt and
//    the rain. Carbon is a woven sheet drawn in the shader from where the pixel is on the piece (the models
//    have no UVs); the other colors are a plain gloss, or a pearl for silver and gold.
//  - A car that comes with a wing of its own (kits.json `stock`) loses it while a spoiler is on: its
//    triangles are left out of the drawing, as cutLiners does in fit.js, and the 930's hole is painted over.
import * as THREE from 'three';
import { modelLoader, plainFloats } from './models.js';
import { partOf, colorOf } from './parts.js';

export const KIT_SLOTS = ['wing', 'front', 'side', 'rear'];
const DIR = new URL('../assets/cars/kits/', import.meta.url).href;
const WIDE = 1.4;                    // metres the shared wings were made wide
// how each kit color takes the light: [roughness, metalness]
const SHINE = { gloss: [0.26, 0.05], pearl: [0.3, 0.62], carbon: [0.32, 0.15] };

// ---------------------------------------------------------------- the files

let _meta = null;
const _files = new Map();
function loadMeta() {
  if (!_meta) _meta = fetch(DIR + 'kits.json').then((r) => (r.ok ? r.json() : null)).catch(() => null).then((m) => { if (!m) _meta = null; return m; });
  return _meta;
}
// The meshes of one kit file, by node name, each in the frame of the car (or of the wing): geometries.
function loadFile(name) {
  if (!_files.has(name)) {
    _files.set(name, modelLoader().loadAsync(DIR + name + '.glb').then((gltf) => {
      plainFloats(gltf.scene);
      gltf.scene.updateMatrixWorld(true);
      const out = new Map();
      for (const node of gltf.scene.children) node.traverse((o) => {
        if (!o.isMesh) return;
        const g = o.geometry.clone().applyMatrix4(o.matrixWorld);
        g.computeBoundingBox(); g.computeBoundingSphere();
        out.set(node.name, g);
      });
      return out;
    }).catch((e) => { _files.delete(name); console.warn('[kit] not loaded', name, e && e.message); return null; }));
  }
  return _files.get(name);
}

// ---------------------------------------------------------------- carbon

// A 2x2 twill of tows about 9 mm wide, in the piece's own frame (metres), on whichever face of a box the
// surface faces most: tows in one direction a shade brighter than in the other, each rounded across, the
// lot under a gloss coat. Past the distance where a tow is under a pixel it evens out to the mean.
function carbonShader(shader) {
  shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vHsK, vHsKN;')
    .replace('#include <begin_vertex>', '#include <begin_vertex>\n\tvHsK = position; vHsKN = normal;');
  shader.fragmentShader = shader.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vHsK, vHsKN;\nfloat hsWeave = 1.0;')
    .replace('#include <color_fragment>', `#include <color_fragment>
	{
		vec3 n = abs( normalize( vHsKN ) );
		vec2 q = ( n.x > n.y && n.x > n.z ? vHsK.zy : n.y > n.z ? vHsK.xz : vHsK.xy ) / 0.009;
		vec2 c = floor( q ), f = fract( q );
		float way = mod( floor( ( c.x + mod( c.y, 4.0 ) ) / 2.0 ), 2.0 );
		float across = way < 0.5 ? f.y : f.x, along = way < 0.5 ? f.x : f.y;
		float tow = sin( across * 3.14159 ), seen = 1.0 - smoothstep( 0.4, 1.2, length( fwidth( q ) ) );
		hsWeave = mix( 0.82, ( way < 0.5 ? 0.62 : 1.0 ) * ( 0.55 + 0.45 * tow ) * ( 0.9 + 0.1 * sin( along * 6.2832 ) ), seen );
		diffuseColor.rgb *= hsWeave;
	}`)
    .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\n\troughnessFactor = mix( roughnessFactor, roughnessFactor * ( 1.35 - 0.6 * hsWeave ), 0.8 );');
}

// ---------------------------------------------------------------- a car's kit

export class CarKit {
  constructor(fit) {
    this.fit = fit;                 // the CarFit it is a part of
    this.car = fit.car;
    this.on = {};                   // slot -> its mesh on the car
    this.mats = {};                 // slot -> { solid, carbon }: its own materials, made once
    this.stock = null;              // [mesh, its own geometry, without its wing] of a car with a wing of its own
    this.cap = null;                // the 930's patch over where its whale tail was
  }

  // Put the kit parts of fit f on (only those that differ from what is on are touched).
  set(f, was) {
    for (const slot of KIT_SLOTS) if (was[slot] !== f[slot] || was[slot + 'Color'] !== f[slot + 'Color']) this.part(slot, f[slot], f[slot + 'Color']);
  }

  part(slot, id, colorId) {
    const item = partOf(slot, id), car = this.car;
    this.strip(slot);
    if (slot === 'wing') this.ownWing(!!item);
    if (!item || car.bike || !car.modelId) return;
    const color = colorOf(slot, colorId);
    loadMeta().then((meta) => {
      const at = meta && meta.cars[car.modelId];
      if (!at || !this.car) return null;
      return loadFile(item.own ? car.modelId : 'wings').then((file) => [at, file]);
    }).then((got) => {
      // still on the car, and still what it should wear there?
      if (!got || !got[1] || !this.car || this.fit.now[slot] !== id || (this.fit.now[slot + 'Color'] || null) !== (colorId || null) || this.on[slot]) return;
      const [at, file] = got, g = file.get(item.own ? item.mesh : item.mesh + (at.roof ? '_roof' : ''));
      if (!g) return;
      const o = new THREE.Mesh(g, this.material(slot, color));
      if (!item.own) {
        o.position.set(0, at.wing.y, at.wing.z);
        o.scale.x = THREE.MathUtils.clamp(at.wing.w / WIDE, 0.75, 1.1);
      }
      o.castShadow = true; o.receiveShadow = false; o.layers.mask = this.fit.layers();
      o.name = 'kit_' + slot;
      o.userData.hsDress = o.userData.hsKit = true;       // (walks over the body in fit.js and dress.js pass it by)
      car.model.add(o);
      this.on[slot] = o;
      if (slot !== 'wing') this.fit.kitMoved();
    });
  }

  strip(slot) {
    const o = this.on[slot];
    if (!o) return;
    o.removeFromParent();
    delete this.on[slot];
    if (slot !== 'wing') this.fit.kitMoved();
  }

  // The material of a slot in this color: the car's own paint, or one of the slot's own two.
  material(slot, color) {
    if (color.match) return this.car.paint;
    const m = this.mats[slot] || (this.mats[slot] = {}), car = this.car, carbon = !!color.carbon, key = carbon ? 'carbon' : 'solid';
    if (!m[key]) {
      const mat = m[key] = new THREE.MeshStandardMaterial({ envMap: car.paint.envMap, envMapIntensity: 0.85 });
      if (carbon) { mat.onBeforeCompile = carbonShader; mat.customProgramCacheKey = () => 'hs-carbon'; }
      car.trimMats.push(mat);
    }
    const mat = m[key], [rough, metal] = SHINE[color.shine] || SHINE.gloss;
    mat.color.set(color.hex); mat.roughness = rough; mat.metalness = metal;
    return mat;
  }

  // How low the kit on the car reaches, in metres over the road as the car came; Infinity with none.
  low() {
    let y = Infinity;
    for (const [slot, o] of Object.entries(this.on)) if (slot !== 'wing') y = Math.min(y, o.geometry.boundingBox.min.y);
    return y;
  }

  // A car that comes with a wing: hidden while there is a spoiler, shown again without one.
  ownWing(off) {
    const car = this.car;
    if (!off && !this.stock) return;
    loadMeta().then((meta) => {
      const list = meta && meta.cars[car.modelId] && meta.cars[car.modelId].stock;
      if (!list || !this.car) return;
      off = !!partOf('wing', this.fit.now.wing);           // as it is now, if the file came late
      if (!this.stock) {
        this.stock = [];
        car.model.traverse((o) => {
          if (!o.isMesh || !o.geometry.index || o.userData.hsDress) return;
          const g = o.geometry, e = list.find((s) => s.mat === o.userData.hsName && s.verts === g.attributes.position.count && s.count === g.index.count);
          if (!e) return;
          const gone = new Uint8Array(g.index.count / 3);
          for (const [a, n] of e.runs) gone.fill(1, a, a + n);
          const keep = [];
          for (let t = 0; t < gone.length; t++) if (!gone[t]) keep.push(g.index.getX(t * 3), g.index.getX(t * 3 + 1), g.index.getX(t * 3 + 2));
          const cut = new THREE.BufferGeometry();
          for (const name of Object.keys(g.attributes)) cut.setAttribute(name, g.attributes[name]);
          cut.setIndex(keep);
          cut.boundingBox = g.boundingBox; cut.boundingSphere = g.boundingSphere;
          this.stock.push([o, g, cut]);
        });
      }
      for (const [o, whole, cut] of this.stock) o.geometry = off ? cut : whole;
      if (off && !this.cap && car.modelId === 'p_930') {
        loadFile(car.modelId).then((file) => {
          const g = file && file.get('stock_cap');
          if (!g || !this.car || this.cap) return;
          this.cap = new THREE.Mesh(g, this.car.paint);
          this.cap.castShadow = true; this.cap.layers.mask = this.fit.layers();
          this.cap.userData.hsDress = this.cap.userData.hsKit = true;
          this.cap.visible = !!partOf('wing', this.fit.now.wing);
          this.car.model.add(this.cap);
        });
      }
      if (this.cap) this.cap.visible = off;
    });
  }

  dispose() {
    const car = this.car;
    for (const slot of KIT_SLOTS) { const o = this.on[slot]; if (o) o.removeFromParent(); }
    this.on = {};
    if (this.stock) for (const [o, whole, cut] of this.stock) { o.geometry = whole; cut.dispose(); }
    if (this.cap) this.cap.removeFromParent();
    const mine = new Set();
    for (const m of Object.values(this.mats)) for (const mat of Object.values(m)) { mine.add(mat); mat.dispose(); }
    if (car && mine.size) car.trimMats = car.trimMats.filter((m) => !mine.has(m));
    this.mats = {}; this.stock = null; this.cap = null; this.car = null;
  }
}

// A mesh in each kit material, for main.js's warm-up (cars.js fitWarmers): carbon is the one program a
// kit adds (Body Color is the paint's, the others the wheels').
export function kitWarmer(envMap) {
  const m = new THREE.MeshStandardMaterial({ envMap });
  m.onBeforeCompile = carbonShader; m.customProgramCacheKey = () => 'hs-carbon';
  return m;
}
