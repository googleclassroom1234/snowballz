// Car models: loading, the player's car (full detail, deformable), and
// traffic (instanced, a handful of draw calls for the whole road).
import * as THREE from 'three';
import { modelLoader, plainFloats } from './models.js';
import { mergeGeometries } from '../lib/utils/BufferGeometryUtils.js';
import { TRAFFIC_COLORS } from './traffic.js';
import { FINISHES, PAINTS } from './data.js';
import { PROBE, CAR_LAYER } from './reflect.js';
import { CarFit, HS_LIV_F, poolGeometry, poolMaterial } from './fit.js';      // wheels, liveries, underglow, tint, ride height (parts.js)
import { kitWarmer } from './kit.js';
import { dressWarmers } from './dress.js';
import { fitFor, partOf, plateWord } from './parts.js';
import { Wreck } from './wreck.js';

const ASSETS = new URL('../assets/cars/', import.meta.url).href;
const WHEEL_NAMES = ['wheel_fl', 'wheel_fr', 'wheel_rl', 'wheel_rr'];

const _m = new THREE.Matrix4(), _m2 = new THREE.Matrix4();
const _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);
const _e = new THREE.Euler(0, 0, 0, 'YXZ');
const _c = new THREE.Color();
const _v = new THREE.Vector3();
const _xAxis = new THREE.Vector3(1, 0, 0);
const _yAxis = new THREE.Vector3(0, 1, 0);
const _zAxis = new THREE.Vector3(0, 0, 1);
const _spinQ = new THREE.Quaternion(), _camQ = new THREE.Quaternion();

// Blend the driver's two baked arm poses either side of wheel angle a (the
// rest pose counts as angle 0), so the hands stay on the rim as it turns.
function poseArms(mesh, a) {
  const w = mesh.morphTargetInfluences;
  let keys = mesh.userData.steerKeys;
  if (!keys) {
    keys = [[0, -1]];
    for (const [name, i] of Object.entries(mesh.morphTargetDictionary)) if (name.startsWith('steer:')) keys.push([parseFloat(name.slice(6)), i]);
    mesh.userData.steerKeys = keys = keys.sort((p, q) => p[0] - q[0]);
  }
  w.fill(0);
  a = THREE.MathUtils.clamp(a, keys[0][0], keys[keys.length - 1][0]);
  for (let k = 1; k < keys.length; k++) {
    const [a0, i0] = keys[k - 1], [a1, i1] = keys[k];
    if (a > a1) continue;
    const t = (a - a0) / (a1 - a0);
    if (i0 >= 0) w[i0] = 1 - t;
    if (i1 >= 0) w[i1] = t;
    break;
  }
}

// A plain car built from boxes, with the same node and material names as the
// real models. Stands in for any model that failed to load.
function proceduralCar(dims) {
  const { length: L, width: W, height: H } = dims;
  const root = new THREE.Group();
  const body = new THREE.Group(); body.name = 'body'; root.add(body);
  const mat = (name, color, o = {}) => { const m = new THREE.MeshStandardMaterial({ color, roughness: 0.5, metalness: 0.3, ...o }); m.name = name; return m; };
  const paint = mat('paint', 0xcc3322), glass = mat('glass', 0x10161c), trim = mat('trim', 0x111111);
  const head = mat('light_head', 0xfff4d6), tail = mat('light_tail', 0xff2010), tire = mat('tire', 0x0c0c0c), rim = mat('rim', 0x9aa0a6);
  const r = Math.min(0.38, H * 0.24);
  const box = (w, h, l, m, x, y, z) => { const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, l), m); b.position.set(x, y, z); body.add(b); return b; };
  const lowerH = Math.max(0.4, H * 0.42);
  box(W, lowerH, L, paint, 0, r * 0.7 + lowerH / 2, 0);
  const cabL = L * (H > 2 ? 0.86 : 0.5);
  box(W * 0.88, H - lowerH - r * 0.7, cabL, H > 2 ? paint : glass, 0, r * 0.7 + lowerH + (H - lowerH - r * 0.7) / 2, H > 2 ? -L * 0.05 : -L * 0.06);
  box(W * 0.9, 0.12, 0.06, head, 0, r * 0.7 + lowerH * 0.7, L / 2);
  box(W * 0.9, 0.12, 0.06, tail, 0, r * 0.7 + lowerH * 0.7, -L / 2);
  box(W * 0.96, 0.1, L * 0.98, trim, 0, r * 0.7 + 0.05, 0);
  const wb = dims.wheelbase || L * 0.6, tr = (dims.track || W * 0.84) / 2;
  const wheelGeo = new THREE.CylinderGeometry(r, r, 0.24, 14); wheelGeo.rotateZ(Math.PI / 2);
  const rimGeo = new THREE.CylinderGeometry(r * 0.6, r * 0.6, 0.25, 10); rimGeo.rotateZ(Math.PI / 2);
  [[tr, wb / 2], [-tr, wb / 2], [tr, -wb / 2], [-tr, -wb / 2]].forEach(([x, z], i) => {
    const w = new THREE.Group(); w.name = WHEEL_NAMES[i]; w.position.set(x, r, z);
    w.add(new THREE.Mesh(wheelGeo, tire), new THREE.Mesh(rimGeo, rim));
    root.add(w);
  });
  return root;
}

export class CarLibrary {
  constructor() {
    this.byId = {};          // manifest entries by model id
    this.scenes = {};        // loaded glTF scenes by model id
    this.pending = {};       // model id -> Promise while it loads
    this.defaults = {};
    this.activeCars = new Set();
    this.shadowGeometry = new Map();
    this.loader = modelLoader();
  }

  // Loads the manifest and the models named in `wanted`: enough to start.
  // The rest load on demand through ensure(). A model that fails falls back
  // to boxes, so the game always starts. onProgress(fraction).
  async load(wanted, defaults, onProgress) {
    this.defaults = defaults || {};
    let manifest = { cars: [] };
    try {
      const res = await fetch(ASSETS + 'manifest.json', { cache: 'no-cache' });
      if (res.ok) manifest = await res.json();
    } catch (e) { /* no manifest yet */ }
    for (const m of manifest.cars || []) this.byId[m.id] = m;
    let done = 0;
    await Promise.all(wanted.map((id) => this.ensure(id).then(() => { done++; if (onProgress) onProgress(done / wanted.length); })));
  }

  has(id) { return !!this.scenes[id]; }

  // Resolves once the model is ready to use (loading it first if needed).
  ensure(id) {
    if (this.scenes[id]) return Promise.resolve();
    if (!this.pending[id]) this.pending[id] = this.loadOne(id).finally(() => { delete this.pending[id]; });
    return this.pending[id];
  }

  async loadOne(id) {
    const m = this.byId[id];
    if (m && !m.fallback) {
      try {
        const gltf = await this.loader.loadAsync(ASSETS + m.file + (m.version ? `?v=${m.version}` : ''));
        plainFloats(gltf.scene);
        gltf.scene.updateMatrixWorld(true);
        this.scenes[id] = gltf.scene;
        return;
      } catch (e) { console.warn('[cars] model failed, using fallback:', id, e.message); }
    }
    const d = { ...(this.defaults[id] || { length: 4.5, width: 1.85, height: 1.4 }), ...(m || {}) };
    if (!this.byId[id]) this.byId[id] = { id, wheelbase: d.length * 0.6, track: d.width * 0.84, wheelRadius: Math.min(0.38, d.height * 0.24), ...d, fallback: true };
    this.scenes[id] = proceduralCar(this.byId[id]);
    this.scenes[id].updateMatrixWorld(true);
  }

  dims(id) { return this.byId[id] || null; }

  createPlayer(id, paintHex) {
    const car = new PlayerCar(this.scenes[id], this.byId[id], paintHex);
    car.modelId = id;
    this.activeCars.add(car);
    car.onDispose = () => this.activeCars.delete(car);
    car.setShadowBody(this.simpleShadows && this.shadowGeometry.get(id));
    return car;
  }

  setQuality(q) {
    this.simpleShadows = q !== 'high';
    const refresh = () => {
      for (const car of this.activeCars) car.setShadowBody(this.simpleShadows && this.shadowGeometry.get(car.modelId));
    };
    refresh();
    if (!this.simpleShadows || this.shadowLoad) return;
    this.shadowLoad = this.loader.loadAsync(ASSETS + 'car-shadows.glb').then(({ scene }) => {
      scene.updateMatrixWorld(true);
      plainFloats(scene);
      scene.traverse(node => {
        if (node.isMesh) this.shadowGeometry.set(node.name, node.geometry.clone().applyMatrix4(node.matrixWorld));
      });
      refresh();
    }).catch(e => console.warn('[cars] using full shadow geometry', e));
  }
}


// ---------------------------------------------------------------- car paint
//
// The player's paint (and the rivals', and the showroom's) is a
// MeshPhysicalMaterial with these additions, all procedural (the models carry
// no UVs), in the car's own space so they stay on the body as it moves:
//  - metallic flake: 3 mm cells, each a small mirror tilted its own way, under
//    the clear coat. Close up the sun and lamps glitter in it; once a cell is
//    smaller than a pixel the tilt fades out and the base layer keeps the
//    broad sheen the flakes add up to (it would only shimmer otherwise).
//  - orange peel: a faint long-wave ripple in the clear coat's normal, so
//    straight lines in the reflection waver a little, as on a real car.
//  - rain: beads of water on the coat when the road is wet, and a glossier,
//    slightly darker coat (a matte finish shines when wet).
//  - reflections: each ray is projected onto the road plane and a 26 m sphere
//    round the point the live cube map was drawn from (reflect.js PROBE), so
//    the road reflects where it is under the sills and slides past with the
//    car's motion; and a horizon fade on the unbumped normal, so flake or
//    bead tilts never pull in a reflection from behind the surface.
//  - the base layer's own Fresnel stops at 0.3 instead of white: the colour
//    sits under the coat, so at a glancing angle the coat's white reflection
//    rides on paint that keeps its hue.
//  - street lamps after dark: the same lamps the traffic shader adds (T_LIGHT),
//    lighting the base and the coat, so lamp highlights run over the body.
// Cabin occlusion for interior materials: indirect light falls off on faces that turn
// down (roof lining, the undersides of seats and dash), which see the roof, not the sky.
const CABIN_MATS = new Set(['seat', 'interior', 'interior_hi', 'headliner']);
function cabinShader(shader) {
  // Some sourced cabins carry normals that point away from the side you see (one roof lining
  // was lit by the sun from above, white across the cockpit view): seen from inside, a cabin
  // surface always faces the eye.
  shader.fragmentShader = shader.fragmentShader.replace('#include <normal_fragment_begin>',
    `#include <normal_fragment_begin>
	if ( dot( normal, vViewPosition ) < 0.0 ) { normal = -normal; nonPerturbedNormal = normal; }`);
  shader.fragmentShader = shader.fragmentShader.replace('#include <lights_fragment_end>',
    `{
		float hsUp = dot( normal, viewMatrix[ 1 ].xyz );          // world up, in view space
		float hsOcc = mix( 0.2, 0.85, smoothstep( -0.7, 0.75, hsUp ) );
	#if defined( RE_IndirectDiffuse )
		irradiance *= hsOcc; iblIrradiance *= hsOcc;
	#endif
	#if defined( RE_IndirectSpecular )
		radiance *= hsOcc;
	#endif
	}
	#include <lights_fragment_end>`);
}
const HS_PAINT_V = `varying vec3 vHsW, vHsO, vHsX, vHsY, vHsZ;
`;
const HS_PAINT_VW = `
	{
		vec4 hsW = modelMatrix * vec4( transformed, 1.0 );
		vHsW = hsW.xyz;
		vec3 hsS = vec3( length( modelMatrix[ 0 ].xyz ), length( modelMatrix[ 1 ].xyz ), length( modelMatrix[ 2 ].xyz ) );
		vHsO = transformed * hsS;                       // metres, in the part's own frame
		mat3 hsR = mat3( viewMatrix ) * mat3( modelMatrix[ 0 ].xyz / hsS.x, modelMatrix[ 1 ].xyz / hsS.y, modelMatrix[ 2 ].xyz / hsS.z );
		vHsX = hsR[ 0 ]; vHsY = hsR[ 1 ]; vHsZ = hsR[ 2 ];
	}
`;
// before envmap_physical_pars_fragment (it calls hsReflect)
const HS_PAINT_F = `varying vec3 vHsW, vHsO, vHsX, vHsY, vHsZ;
uniform vec4 uHsProbe;
uniform float uHsLive, uHsFlake, uHsWet, uHsLampOn, uHsDirt;
uniform mat4 uHsCarInv;
vec3 hsGeoN = vec3( 0.0, 0.0, 1.0 );       // view space, before flake, peel or beads
float hsFlakeFade = 0.0;
vec3 hsHash( vec3 p ) {
	uvec3 v = uvec3( ivec3( p ) + 32768 );
	v = v * 1664525u + 1013904223u;
	v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
	v ^= v >> 16u;
	v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
	return vec3( v & 0xffffu ) / 65535.0;
}
float hsVN( vec3 p ) {
	vec3 i = floor( p ), f = fract( p ); f = f * f * ( 3.0 - 2.0 * f );
	float h000 = hsHash( i ).x, h100 = hsHash( i + vec3( 1, 0, 0 ) ).x, h010 = hsHash( i + vec3( 0, 1, 0 ) ).x, h110 = hsHash( i + vec3( 1, 1, 0 ) ).x;
	float h001 = hsHash( i + vec3( 0, 0, 1 ) ).x, h101 = hsHash( i + vec3( 1, 0, 1 ) ).x, h011 = hsHash( i + vec3( 0, 1, 1 ) ).x, h111 = hsHash( i + vec3( 1, 1, 1 ) ).x;
	return mix( mix( mix( h000, h100, f.x ), mix( h010, h110, f.x ), f.y ), mix( mix( h001, h101, f.x ), mix( h011, h111, f.x ), f.y ), f.z );
}
// world-space reflection ray -> the direction to sample the live map in
vec3 hsReflect( vec3 R ) {
	if ( uHsLive < 0.5 ) return R;
	vec3 o = vHsW - uHsProbe.xyz;
	float b = dot( o, R ), c = dot( o, o ) - 676.0;
	float t = - b + sqrt( max( b * b - c, 0.0 ) );
	if ( R.y < - 0.001 ) { float tg = ( uHsProbe.w - vHsW.y ) / R.y; if ( tg > 0.0 ) t = min( t, tg ); }
	return normalize( o + R * t );
}
`;
const HS_PAINT_ENV = THREE.ShaderChunk.envmap_physical_pars_fragment
  .replace('reflectVec = inverseTransformDirection( reflectVec, viewMatrix );',
    'float hsHz = saturate( 1.0 + 1.4 * dot( reflectVec, hsGeoN ) ); hsHz *= hsHz;\n\t\t\treflectVec = hsReflect( inverseTransformDirection( reflectVec, viewMatrix ) );')
  .replace('vec4 envMapColor = textureCubeUV( envMap, reflectVec, roughness );\n\t\t\treturn envMapColor.rgb * envMapIntensity;',
    'vec4 envMapColor = textureCubeUV( envMap, reflectVec, roughness );\n\t\t\treturn envMapColor.rgb * envMapIntensity * hsHz;');
// after roughnessmap_fragment: how much of the flake detail a pixel resolves
const HS_PAINT_ROUGH = `
	{
		float hsPx = length( fwidth( vHsO ) );          // metres per pixel on the body
		hsFlakeFade = uHsFlake * ( 1.0 - smoothstep( 0.0012, 0.0035, hsPx ) );
		// and gone again closer in: a 3 mm cell is far coarser than real flake, and on the
		// pillars and door tops beside the cockpit camera (under a millimetre a pixel) it showed
		// as glittering speckles the size of sand
		hsFlakeFade *= smoothstep( 0.0011, 0.0024, hsPx );     // (hsPx, a sum of three fwidths, runs about 2.5 pixels)
		// resolved flakes are sharp mirrors; unresolved they add up to the finish's own roughness
		roughnessFactor = mix( roughnessFactor, roughnessFactor * 0.75, hsFlakeFade );
	}
`;
// after clearcoat_normal_fragment_maps: flake on the base, peel and beads on the coat
const HS_PAINT_N = `
	hsGeoN = nonPerturbedNormal;
	{
		mat3 hsR = mat3( vHsX, vHsY, vHsZ );
		vec3 p = vHsO;
		float px = length( fwidth( p ) );
		// (not on the inside of a panel, drawn in the cockpit view as a plain lining)
		if ( hsFlakeFade > 0.001 && gl_FrontFacing ) {
			vec3 f = hsR * ( hsHash( floor( p * 333.0 ) ) * 2.0 - 1.0 );
			normal = normalize( normal + ( f - normal * dot( f, normal ) ) * 0.3 * hsFlakeFade );
		}
	#ifdef USE_CLEARCOAT
		// orange peel: four plane waves 2-3 cm long; their slope tilts the coat
		float peel = gl_FrontFacing ? 1.0 - smoothstep( 0.003, 0.008, px ) : 0.0;
		if ( peel > 0.001 ) {
			const vec3 d1 = vec3( 0.80, 0.36, 0.48 ), d2 = vec3( -0.31, 0.88, 0.36 ), d3 = vec3( 0.42, -0.27, 0.87 ), d4 = vec3( -0.66, -0.52, 0.54 );
			vec3 g = d1 * cos( dot( p, d1 ) * 251.0 ) + d2 * cos( dot( p, d2 ) * 287.0 + 1.3 ) + d3 * cos( dot( p, d3 ) * 223.0 + 2.1 ) + d4 * cos( dot( p, d4 ) * 311.0 + 0.7 );
			vec3 t = hsR * g;
			clearcoatNormal = normalize( clearcoatNormal + ( t - clearcoatNormal * dot( t, clearcoatNormal ) ) * 0.0035 * peel );
		}
		// rain beads: at most one per 14 mm cell, 2-5 mm across, fewer on steep panels
		float bead = gl_FrontFacing ? uHsWet * ( 1.0 - smoothstep( 0.0025, 0.006, px ) ) : 0.0;
		if ( bead > 0.001 ) {
			vec3 cell = floor( p * 71.0 );
			vec3 h = hsHash( cell + 911.0 );
			float up = dot( hsGeoN, viewMatrix[ 1 ].xyz );      // world up, in view space
			if ( h.x < bead * ( 0.25 + 0.4 * saturate( up ) ) ) {
				float r = 0.15 + 0.2 * h.y;
				vec3 c = ( cell + 0.5 + ( hsHash( cell + 37.0 ) - 0.5 ) * ( 1.0 - 2.0 * r ) ) / 71.0;
				vec3 d = ( p - c ) * 71.0 / r;
				vec3 dv = hsR * d;
				dv -= hsGeoN * dot( dv, hsGeoN );
				float l2 = dot( dv, dv );
				if ( l2 < 1.0 ) clearcoatNormal = normalize( clearcoatNormal + dv * 0.9 / sqrt( 1.0 - 0.9 * l2 ) );
			}
		}
	#endif
	}
`;
// after lights_physical_fragment
const HS_PAINT_MAT = `
	material.specularF90 = min( material.specularF90, 0.3 );
	// The inside of a panel (drawn only while the camera sits in the cabin, see
	// PlayerCar.setInside): a dark roof lining, not paint and not the open sky.
	if ( ! gl_FrontFacing ) {
		material.diffuseColor = vec3( 0.03 );
		material.specularColor = vec3( 0.03 );
		material.roughness = 1.0;
	#ifdef USE_CLEARCOAT
		material.clearcoat = 0.0;
	#endif
	}
	// Road grime (2026-11-19): a film of dust and road spray on the lower body and the tail,
	// heaviest along the sills and behind the wheels, broken into patches, duller and browner
	// where it lies; wet weather darkens it. Measured in the car's own frame (uHsCarInv), so it
	// stays on the body. uHsDirt 0 in the showroom: a car on display is clean.
	if ( gl_FrontFacing && uHsDirt > 0.001 ) {
		vec3 hsC = ( uHsCarInv * vec4( vHsW, 1.0 ) ).xyz;                       // y up from the road, z forward
		vec3 hsNc = normalize( mat3( uHsCarInv ) * inverseTransformDirection( nonPerturbedNormal, viewMatrix ) );
		float hsLow = smoothstep( 0.66, 0.18, hsC.y );
		float hsTail = smoothstep( -0.3, -0.85, hsNc.z ) * smoothstep( 0.85, 0.3, hsC.y );
		float hsSide = smoothstep( 0.35, 0.9, abs( hsNc.x ) );
		// smooth patches (value noise, two octaves): hard-edged cells read as squares on the paint
		float hsN = 0.62 * hsVN( hsC * vec3( 3.1, 7.0, 1.6 ) ) + 0.38 * hsVN( hsC * vec3( 8.3, 17.0, 4.4 ) + 31.0 );
		// the underneath, which only a car thrown on its roof shows, is dark whatever the paint
		// (by the face's own slope: some models' normals there point the wrong way)
		vec3 hsFace = mat3( uHsCarInv ) * normalize( cross( dFdx( vHsW ), dFdy( vHsW ) ) );
		float hsUnder = smoothstep( -0.7, -0.9, hsFace.y ) * smoothstep( 0.5, 0.32, hsC.y );
		material.diffuseColor *= 1.0 - 0.94 * hsUnder;
		material.specularColor *= 1.0 - 0.8 * hsUnder;
	#ifdef USE_CLEARCOAT
		material.clearcoat *= 1.0 - hsUnder;
	#endif
		float hsDirt = uHsDirt * saturate( hsLow * ( 0.75 + 0.35 * hsSide ) + hsTail * 0.95 ) * ( 0.6 + 0.7 * hsN );
		hsDirt = saturate( hsDirt );
		vec3 hsMud = mix( vec3( 0.20, 0.18, 0.15 ), vec3( 0.08, 0.07, 0.06 ), uHsWet );
		material.diffuseColor = mix( material.diffuseColor, hsMud, hsDirt );
		material.specularColor = mix( material.specularColor, vec3( 0.03 ), hsDirt );
		material.roughness = mix( material.roughness, mix( 0.85, 0.5, uHsWet ), hsDirt );
	#ifdef USE_CLEARCOAT
		material.clearcoat *= 1.0 - 0.95 * hsDirt;
		material.clearcoatRoughness = mix( material.clearcoatRoughness, 0.45, hsDirt );
	#endif
	}
`;
// after lights_fragment_end
const hsLamps = () => `
	if ( uHsLampOn > 0.5 ) {
		PhysicalMaterial hsM = material;
	#ifdef USE_CLEARCOAT
		hsM.clearcoatRoughness = max( hsM.clearcoatRoughness, 0.07 );   // a lamp head is a disc, not a point
	#endif
		hsM.roughness = max( hsM.roughness, 0.12 );
		for ( int i = 0; i < ${T_LAMPS}; i ++ ) {
			if ( float( i ) >= uTLampN ) break;
			vec3 off = uTLamp[ i ].xyz - vHsW;
			float d2 = dot( off, off );
			if ( d2 > 4900.0 ) continue;
			vec3 Lw = off * inversesqrt( d2 );
			vec3 L = normalize( ( viewMatrix * vec4( Lw, 0.0 ) ).xyz );
			vec3 lc = uTLampCol * ( 210.0 / max( d2, 4.0 ) ) * smoothstep( 0.25, 0.65, Lw.y );
			float nl = saturate( dot( geometryNormal, L ) );
			reflectedLight.directDiffuse += lc * nl * BRDF_Lambert( material.diffuseColor );
			reflectedLight.directSpecular += lc * nl * BRDF_GGX( L, geometryViewDir, geometryNormal, hsM );
	#ifdef USE_CLEARCOAT
			clearcoatSpecularDirect += lc * saturate( dot( geometryClearcoatNormal, L ) ) * BRDF_GGX_Clearcoat( L, geometryViewDir, geometryClearcoatNormal, hsM );
	#endif
		}
	}
`;

// The parallax-corrected, horizon-faded reflection lookup alone (glass).
function reflectShader(shader, u) {
  Object.assign(shader.uniforms, u);
  shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\n' + HS_PAINT_V)
    .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>' + HS_PAINT_VW);
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <envmap_physical_pars_fragment>', HS_PAINT_F + HS_PAINT_ENV)
    .replace('#include <clearcoat_normal_fragment_maps>', '#include <clearcoat_normal_fragment_maps>\n\thsGeoN = nonPerturbedNormal;');
}

// ---------------------------------------------------------------- animated paints
//
// Animated paints (data.js PAINTS with `pat`, 2026-12-05) draw a colour that moves
// or a moving pattern. The models share no UV layout, so every pattern is worked
// out from where the pixel sits on the body: vHsB, metres from the centre of the
// paint's box in the model's own frame (x across, y up, z forward to the nose), so
// a stripe runs nose to tail on every car and a motorcycle alike; uHsBoxH is the
// box's half size, so n = p / H runs -1..1 along each axis. Flat 2D patterns
// (camo, circuit, checker, code rain) are laid on the face the panel turns to most.
// Only the player's and the showroom's car use them: one extra program (HS_PAT),
// the pattern chosen by the uniform uHsPat. Edges are smoothed over a pixel's
// width (px) and fine detail fades to its average colour before it can shimmer.
const HS_PAT_V = `#if defined( HS_PAT ) || defined( HS_LIV )
uniform mat4 uHsBodyInv;
uniform vec3 uHsBoxC;
varying vec3 vHsB, vHsBN;
#endif
`;
const HS_PAT_VW = `
#if defined( HS_PAT ) || defined( HS_LIV )
	{
		vec4 hsBw = modelMatrix * vec4( transformed, 1.0 );
		vHsB = ( uHsBodyInv * hsBw ).xyz - uHsBoxC;
		vHsBN = mat3( uHsBodyInv ) * ( vec4( transformedNormal, 0.0 ) * viewMatrix ).xyz;     // (the parts' own scales are not uniform)
	}
#endif
`;
// before clipping_planes_pars_fragment (after vNormal is declared)
const HS_PAT_F = `#ifdef HS_PAT
varying vec3 vHsB, vHsBN;
uniform float uHsTime, uHsPat;
uniform vec3 uHsC2, uHsC3, uHsBoxH;
uniform vec4 uHsPP;
vec3 hsEmit = vec3( 0.0 );
float hsPatRough = -1.0, hsPatMetal = -1.0;
vec3 hsHue( float h ) {
	vec3 c = clamp( abs( fract( h + vec3( 0.0, 2.0 / 3.0, 1.0 / 3.0 ) ) * 6.0 - 3.0 ) - 1.0, 0.0, 1.0 );
	return c * c;
}
// a -> b -> c -> a as f runs 0..1
vec3 hsPal3( float f, vec3 a, vec3 b, vec3 c ) {
	f = fract( f ) * 3.0;
	return f < 1.0 ? mix( a, b, smoothstep( 0.0, 1.0, f ) ) : f < 2.0 ? mix( b, c, smoothstep( 1.0, 2.0, f ) ) : mix( c, a, smoothstep( 2.0, 3.0, f ) );
}
float hsFbm( vec3 p ) { return 0.55 * hsVN( p ) + 0.3 * hsVN( p * 2.03 + 17.1 ) + 0.15 * hsVN( p * 4.1 + 41.3 ); }
// cellular: nearest and second distance, and the nearest cell's random id; the
// points wander (o) with time t. Only the 2x2x2 cells on the near side of each axis
// are searched (a third of the full 27): the points keep to the middle of their
// cells, so the nearest two are almost always among them.
vec3 hsVor( vec3 p, float o, float t ) {
	vec3 i = floor( p ), f = p - i, s = step( 0.5, f ) * 2.0 - 1.0;
	float d1 = 8.0, d2 = 8.0, id = 0.0;
	for ( int z = 0; z < 2; z ++ ) for ( int y = 0; y < 2; y ++ ) for ( int x = 0; x < 2; x ++ ) {
		vec3 g = vec3( float( x ), float( y ), float( z ) ) * s;
		vec3 h = hsHash( i + g );
		// the wander: a parabola standing in for sin (a third of the cost on the GPU)
		vec3 w = fract( h + t * o * ( 0.6 + h.yzx ) * 0.159 ) * 2.0 - 1.0;
		vec3 c = g + 0.5 + 1.12 * w * ( 1.0 - abs( w ) ) - f;
		float d = dot( c, c );
		if ( d < d1 ) { d2 = d1; d1 = d; id = h.x; } else if ( d < d2 ) d2 = d;
	}
	return vec3( sqrt( d1 ), sqrt( d2 ), id );
}
// the plane a panel faces most: sides (z, y), top (z, x), ends (x, y)
vec2 hsFace( vec3 p, vec3 N ) {
	vec3 a = abs( N );
	return a.x > a.y && a.x > a.z ? p.zy : a.y > a.z ? p.zx : p.xy;
}
// one plane of circuit board, in cells: x trace, y light running along it
vec2 hsCircuit( vec2 u, float pc, float t ) {
	vec2 i = floor( u );
	float m = 0.0, pulse = 0.0, w = max( 0.09, pc * 0.6 );
	float jy = floor( u.y + 0.5 ), jx = floor( u.x + 0.5 );
	vec3 hh = hsHash( vec3( i.x, jy, 5.0 ) ), hv = hsHash( vec3( jx, i.y, 9.0 ) );
	if ( hh.x > 0.58 ) {
		float on = 1.0 - smoothstep( w * 0.5, w * 0.5 + pc, abs( u.y - jy ) );
		m = on; pulse = on * smoothstep( 0.8, 1.0, fract( u.x * 0.11 + hh.y - t * ( 0.35 + 0.5 * hh.z ) ) );
	}
	if ( hv.x > 0.72 ) {
		float on = 1.0 - smoothstep( w * 0.5, w * 0.5 + pc, abs( u.x - jx ) );
		m = max( m, on ); pulse = max( pulse, on * smoothstep( 0.8, 1.0, fract( u.y * 0.11 + hv.y - t * ( 0.35 + 0.5 * hv.z ) ) ) );
	}
	vec2 nd = vec2( jx, jy );
	if ( hsHash( vec3( nd, 13.0 ) ).x > 0.88 ) {
		float d = length( u - nd );
		float pad = ( 1.0 - smoothstep( 0.17, 0.17 + pc, d ) ) * ( 0.25 + 0.75 * smoothstep( 0.06, 0.06 + pc, d ) );
		m = max( m, pad );
	}
	return vec2( m, pulse );
}
void hsPattern( inout vec3 col ) {
	vec3 p = vHsB, H = max( uHsBoxH, vec3( 0.05 ) ), n = p / H;
	vec3 N = normalize( vHsBN );
	float t = uHsTime, px = max( length( fwidth( p ) ), 1e-5 );
	float fr = 1.0 - saturate( abs( dot( normalize( vNormal ), normalize( vViewPosition ) ) ) );
	float wetK = 1.0 - 0.12 * uHsWet;
	vec3 c1 = col, c2 = uHsC2 * wetK, c3 = uHsC3 * wetK;
	vec4 P = uHsPP;
	int k = int( uHsPat + 0.5 );
	if ( k == 1 ) {
		// Spectrum Drift: the whole rainbow, slowly, a little ahead at the nose
		col = hsHue( t * 0.035 + n.z * 0.12 + fr * 0.1 ) * 0.78 + 0.015;
	} else if ( k == 2 ) {
		// Chameleon: the colour turns with the angle you see the panel at, and drifts
		col = hsPal3( fr * 1.25 + 0.1 * sin( t * 0.3 + n.z * 1.7 + n.y ) + t * 0.018, c1, c2, c3 );
	} else if ( k == 3 ) {
		// Heartbeat: a double beat that runs out from the middle of the car
		float ph = fract( t * 0.9 - length( n ) * 0.2 );
		float beat = exp( - ph * 14.0 ) + 0.7 * exp( - abs( ph - 0.21 ) * 16.0 );
		col = c1 * ( 1.0 + 0.45 * beat );
		hsEmit = c2 * beat * ( 0.25 + 1.3 * fr * fr );
	} else if ( k == 4 ) {
		// a crossfade between two colours, washing along the body; the third at the edges
		float s = smoothstep( 0.1, 0.9, 0.5 + 0.5 * sin( t * P.x + n.z * 1.6 + n.y * 0.7 ) );
		col = mix( mix( c1, c2, s ), c3, fr * fr * 0.45 );
	} else if ( k == 5 ) {
		// slow clouds of three colours (heat-tinted metal, sea water); P.z a heat shimmer
		float f = hsFbm( p * P.y + vec3( 0.0, t * 0.1, - t * P.x * 3.0 ) ) * 1.6 + n.z * 0.2 + t * 0.02;
		col = hsPal3( f, c1, c2, c3 ) * ( 1.0 + P.z * 0.07 * sin( dot( p, vec3( 0.0, 34.0, 9.0 ) ) + t * 5.0 + 3.0 * hsVN( p * 4.0 + t ) ) );
	} else if ( k == 6 ) {
		// Neon Cycle: three neon colours in turn, glowing
		vec3 c = hsPal3( t * 0.11 + n.z * 0.16, c1, c2, c3 );
		col = c * 0.55;
		hsEmit = c * ( 0.12 + 0.7 * fr * fr ) * P.x;
	} else if ( k == 7 ) {
		// Oil Slick: a thin rainbow film over black, swirling and turning with the angle
		float f = hsFbm( p * 1.3 + vec3( t * 0.05, 0.0, t * 0.03 ) ) * 2.4 + fr * 0.6 + t * 0.02;
		float m = smoothstep( 0.3, 0.75, hsFbm( p * 0.8 - t * 0.02 + 5.0 ) );
		col = c1 + hsHue( f ) * ( 0.04 + 0.2 * m ) * ( 0.4 + 0.8 * fr );
	} else if ( k == 8 ) {
		// Midnight Flare: near black, its edges lit by a glow that swells along the body
		float pulse = 0.5 + 0.5 * sin( t * 1.5 + n.z * 2.4 );
		hsEmit = mix( c2, c3, 0.5 + 0.5 * sin( t * 0.4 + n.y * 2.0 ) ) * pow( fr, 5.0 ) * ( 0.25 + 1.2 * pulse );
	} else if ( k == 20 ) {
		// Magma Flow: cooled crust in plates, molten cracks between them, the plates
		// drifting back from the nose
		vec3 q = p * 5.0 + vec3( 0.0, 0.0, t * 0.35 );
		float wv = hsVN( p * 2.5 + t * 0.12 );
		q += vec3( 0.5 * wv, 0.3 * sin( q.z * 0.9 + wv * 4.0 - t * 0.3 ), 0.0 );
		vec3 v = hsVor( q, 0.5, t );
		float e = v.y - v.x, aa = px * 5.0 * 1.2;
		float w = 0.08 + 0.04 * sin( t * 1.3 + v.z * 6.28 );
		float crack = 1.0 - smoothstep( w - aa, w + aa, e );
		float flick = 0.75 + 0.25 * sin( t * 2.3 + v.z * 40.0 + q.z );
		vec3 hot = mix( c2, c3, smoothstep( w, 0.0, e ) );
		// crust shade per plate, darker toward its middle: no extra noise to pay for
		vec3 crust = c1 * ( 0.6 + 0.6 * v.z + 0.5 * smoothstep( 0.05, 0.5, v.x ) * ( 0.5 - v.z ) );
		col = mix( crust, hot * 0.35, crack );
		hsEmit = ( hot * crack * 2.6 + c2 * exp( - e * 10.0 ) * 0.3 ) * flick;
		hsPatRough = mix( 0.8, 0.35, crack );
	} else if ( k == 21 ) {
		// Aurora: curtains of green fading to violet, sweeping along the body
		float u = n.z * 1.6 + 0.35 * sin( n.y * 2.6 + t * 0.35 ) + 0.6 * hsFbm( vec3( n.z * 1.4, n.y * 0.5, t * 0.07 ) ) - t * 0.07;
		float band = pow( 0.5 + 0.5 * sin( u * 6.5 ), 3.0 ) * ( 0.45 + 0.55 * hsVN( vec3( u * 24.0, n.y * 1.5, t * 0.25 ) ) );
		vec3 ac = mix( c2, c3, smoothstep( - 0.6, 0.9, n.y + 0.25 * sin( n.z * 3.0 + t * 0.5 ) ) );
		float a = band * ( 0.35 + 0.65 * smoothstep( - 1.0, 0.3, n.y ) );
		col = c1 + ac * a * 0.22;
		hsEmit = ac * a * 1.1;
	} else if ( k == 22 ) {
		// Nebula: violet and blue gas over deep space, and stars that twinkle
		vec3 q = p * 1.2 + vec3( t * 0.02, 0.0, - t * 0.03 );
		float a = hsFbm( q ), b = hsFbm( q * 1.7 + 9.0 );
		float ga = smoothstep( 0.4, 0.85, a ), gb = smoothstep( 0.45, 0.9, b );
		col = c1 + c2 * ga * 0.35 + c3 * gb * 0.3;
		hsEmit = c2 * ga * ga * 0.35 + c3 * gb * gb * 0.3;
		float s = 0.0;
		for ( int l = 0; l < 2; l ++ ) {
			float sc = l == 0 ? 28.0 : 11.0;
			vec3 g = p * sc, ci = floor( g );
			vec3 h = hsHash( ci + 300.0 + float( l ) * 50.0 );
			vec3 sp = ci + 0.25 + 0.5 * hsHash( ci + 77.0 );
			float pc = px * sc, r = l == 0 ? 0.13 : 0.1;
			float core = 1.0 - smoothstep( 0.0, max( r, pc * 0.7 ), length( g - sp ) );
			float tw = 0.5 + 0.5 * sin( t * ( 1.3 + 4.0 * h.y ) + h.z * 6.28 );
			s += step( l == 0 ? 0.55 : 0.7, h.x ) * core * core * tw * min( 1.0, r / max( pc * 0.7, 1e-4 ) ) * ( l == 0 ? 1.0 : 2.5 );
		}
		col += vec3( s * 0.4 );
		hsEmit += vec3( 1.0, 0.96, 0.92 ) * s * 3.0;
	} else if ( k == 23 ) {
		// Holo Foil: fine diffraction bands streaming along the body from the nose, warped a
		// little, shifting a touch with the angle (a panel edge must not jump in colour), and
		// a bright sheen sweeping by. A share of the colour is the foil's own, so it still
		// reads in shadow, where a mirror would only show the dark ground.
		float warp = hsVN( p * vec3( 1.4, 1.8, 0.55 ) + vec3( 0.0, 0.0, - t * 0.15 ) );
		float f = p.y * 2.6 + abs( p.x ) * 0.9 + p.z * 0.3 + warp * 1.3 + 0.06 * sin( p.y * 31.0 + p.z * 4.0 ) + fr * 0.45 - t * 0.08;
		vec3 holo = mix( vec3( 0.55 ), hsHue( f ), 0.85 );
		float sz = mix( 1.5, - 1.5, fract( t * 0.16 ) );
		float band = exp( - pow( ( n.z - sz + n.y * 0.4 ) * 3.2, 2.0 ) );
		col = mix( c1, holo, 0.62 ) * ( 0.9 + 0.5 * band );
		hsEmit = holo * ( 0.04 + band * 0.1 );
		hsPatMetal = 0.95; hsPatRough = 0.14;
	} else if ( k == 24 ) {
		// Circuit: copper traces and pads on a dark board, light running along them
		float pc = px * 16.0;
		vec2 r = hsCircuit( hsFace( p, N ) * 16.0, pc, t );
		r = mix( r, vec2( 0.2, 0.02 ), smoothstep( 0.3, 0.9, pc ) );
		col = mix( c1, c2, r.x * 0.85 );
		hsEmit = c3 * ( r.y * 2.4 + r.x * 0.04 );
	} else if ( k == 25 ) {
		// Chase Stripes: twin stripes over the top with fine pinstripes, a light chasing
		// down them from the nose to the tail
		float sx = clamp( H.x / 0.95, 0.3, 1.2 ), ax = abs( p.x ) / sx, aa = px / sx;
		float stripe = smoothstep( 0.045 - aa, 0.045 + aa, ax ) - smoothstep( 0.215 - aa, 0.215 + aa, ax );
		float pinw = max( 0.006, aa * 0.7 );
		float pin = smoothstep( 0.245 - pinw - aa, 0.245 - pinw + aa, ax ) - smoothstep( 0.245 + pinw - aa, 0.245 + pinw + aa, ax );
		float face = 1.0 - smoothstep( 0.6, 0.85, abs( N.x ) );
		stripe *= face; pin *= face;
		float d = n.z - mix( 1.5, - 1.5, fract( t * 0.3 ) );
		float chase = d > 0.0 ? exp( - d * 3.0 ) : exp( - d * d * 300.0 );
		col = mix( mix( c1, c2, stripe ), c3, pin );
		hsEmit = c3 * ( stripe * 0.9 + pin * 2.0 ) * chase * 1.6;
	} else if ( k == 26 ) {
		// Pixel Camo: square blocks of four colours, the pattern sliding slowly back
		vec2 b = floor( hsFace( p + vec3( 0.0, 0.0, t * 0.12 ), N ) / 0.055 );
		float a = hsVN( vec3( b * 0.17, 3.0 ) ) + 0.4 * hsVN( vec3( b * 0.5, 7.0 ) );
		float c = hsVN( vec3( b * 0.15 + 40.0, 11.0 ) ) + 0.4 * hsVN( vec3( b * 0.45 + 40.0, 5.0 ) );
		vec3 cc = c1;
		if ( a > 0.86 ) cc = c2;
		if ( c > 0.9 ) cc = c3;
		if ( a < 0.5 && c < 0.55 ) cc = mix( c1, c3, 0.6 );
		col = mix( cc, ( c1 * 2.0 + c2 + c3 ) * 0.25, smoothstep( 0.35, 0.9, px / 0.055 ) );
	} else if ( k == 27 ) {
		// Inferno: flames from the nose, licking back along the sides and the bonnet
		float d = 1.0 - n.z;
		// round an axis well below the car, so the tongues run side by side over the bonnet
		// instead of fanning out from its middle
		float th = atan( n.y + 1.3, abs( n.x ) );
		float w = th * 5.0 + 0.22 * sin( d * 6.0 - t * 5.0 ) + 0.08 * sin( d * 15.0 + t * 8.3 );
		float fw = fract( w ) - 0.5;
		vec3 h = hsHash( vec3( floor( w ), 3.0, 1.0 ) );
		float flick = 0.07 * sin( t * ( 6.0 + 4.0 * h.y ) + h.z * 6.28 ) + 0.04 * sin( t * 11.0 + h.x * 9.0 );
		float len = 0.06 + ( 0.5 + 0.6 * h.x + flick ) * ( 1.0 - pow( abs( fw ) * 2.0, 1.4 ) );
		float aa = px / H.z + 0.004;
		float outer = 1.0 - smoothstep( len - aa, len + aa, d );
		float r = saturate( d / len );
		vec3 fc = mix( c3, c2, smoothstep( 0.05, 0.45, r ) );
		fc = mix( fc, c2 * vec3( 0.8, 0.16, 0.1 ), smoothstep( 0.55, 0.95, r ) );
		col = mix( c1, fc, outer );
		hsEmit = fc * outer * ( 0.35 + 0.15 * sin( t * 9.0 + h.x * 20.0 ) ) * ( 1.0 - 0.5 * r );
	} else if ( k == 28 ) {
		// Caustics: rippling light on water, deeper blue low on the body
		vec3 q = p * 3.0 + vec3( 0.0, 0.0, t * 0.08 );
		q += 0.25 * sin( q.yzx * 1.7 + t * 0.9 );
		vec3 v = hsVor( q, 1.0, t * 0.8 );
		float e = v.y - v.x, aa = px * 3.0;
		float line = 1.0 - smoothstep( 0.0, 0.14 + aa, e );
		line *= line * mix( 1.0, 0.5, smoothstep( 0.1, 0.4, aa ) );
		col = mix( c1, c2, smoothstep( - 1.0, 1.0, n.y ) ) + c3 * line * 0.3;
		hsEmit = c3 * line * 0.45;
	} else if ( k == 29 ) {
		// Code Rain: columns of changing glyphs falling down the sides and back over the top
		vec3 a = abs( N );
		vec2 u = a.x > a.y && a.x > a.z ? p.zy : a.y > a.z ? vec2( p.x, p.z ) : p.xy;
		vec2 g = u / vec2( 0.032, 0.042 ), ci = floor( g ), cf = g - ci;
		vec3 hc = hsHash( vec3( ci.x, 0.0, 21.0 ) );
		float head = - t * ( 3.0 + 5.0 * hc.x ) + hc.y * 90.0;
		float rel = mod( ci.y - head, 36.0 );
		float trail = exp( - rel * 0.2 ) * step( 0.25, hc.z );
		vec2 b = floor( ( cf - 0.16 ) / 0.68 * vec2( 3.0, 5.0 ) );
		float inside = step( 0.0, min( b.x, b.y ) ) * step( b.x, 2.0 ) * step( b.y, 4.0 );
		float bit = step( 0.45, hsHash( vec3( ci * vec2( 3.0, 5.0 ) + b, floor( t * ( 1.5 + 5.0 * hc.z ) + hc.x * 7.0 ) ) ).x ) * inside;
		bit = mix( bit, 0.3, smoothstep( 0.25, 0.6, px / 0.011 ) );
		float lit = trail * bit;
		col = c1 + c2 * lit * 0.12;
		hsEmit = c2 * lit * 1.6 + c3 * bit * step( rel, 1.0 ) * 2.0;
	} else if ( k == 30 ) {
		// Checker Wave: a chequerboard that swells, turns over and shrinks as waves run along
		vec2 g = hsFace( p, N ) / 0.11, ci = floor( g ), cf = g - ci - 0.5;
		float par = mod( ci.x + ci.y, 2.0 );
		float wv = 0.5 + 0.5 * sin( n.z * 4.5 + t * 2.0 );
		float s = par > 0.5 ? mix( 0.06, 0.5, wv ) : mix( 0.44, 0.0, wv );
		float aa = px / 0.11, m = max( abs( cf.x ), abs( cf.y ) );
		float sq = 1.0 - smoothstep( s - aa, s + aa, m );
		sq = mix( sq, 0.5, smoothstep( 0.2, 0.5, aa ) );
		col = mix( c1, c2, sq );
		hsEmit = c3 * sq * pow( wv, 6.0 ) * 0.5 * step( 0.5, par );
	}
	if ( ! gl_FrontFacing ) hsEmit = vec3( 0.0 );
}
#endif
`;

function paintShader(shader, u) {
  Object.assign(shader.uniforms, u, sharedLamps());
  shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\n' + HS_PAINT_V)
    .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>' + HS_PAINT_VW + HS_PAT_VW)
    .replace('#include <common>', '#include <common>\n' + HS_PAT_V);
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <clipping_planes_pars_fragment>', HS_PAT_F + HS_LIV_F + '#include <clipping_planes_pars_fragment>')
    .replace('#include <color_fragment>', '#include <color_fragment>\n#ifdef HS_PAT\n\thsPattern( diffuseColor.rgb );\n#endif\n#ifdef HS_LIV\n\thsLivery( diffuseColor.rgb );\n#endif')
    .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\n#ifdef HS_PAT\n\tif ( hsPatRough >= 0.0 ) roughnessFactor = hsPatRough;\n\tif ( hsPatMetal >= 0.0 ) metalnessFactor = hsPatMetal;\n#endif\n#ifdef HS_LIV\n\troughnessFactor = mix( roughnessFactor, 0.42, hsLiv ); metalnessFactor *= 1.0 - hsLiv; hsFlakeFade *= 1.0 - hsLiv;\n#endif')
    .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n#ifdef HS_PAT\n\t#ifdef HS_LIV\n\thsEmit *= 1.0 - hsLiv;\n\t#endif\n\ttotalEmissiveRadiance += hsEmit;\n#endif')
    .replace('#include <envmap_physical_pars_fragment>', HS_PAINT_F + 'uniform float uTLampN;\nuniform vec4 uTLamp[' + T_LAMPS + '];\nuniform vec3 uTLampCol;\n' + HS_PAINT_ENV)
    .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>' + HS_PAINT_ROUGH)
    .replace('#include <clearcoat_normal_fragment_maps>', '#include <clearcoat_normal_fragment_maps>' + HS_PAINT_N)
    .replace('#include <lights_physical_fragment>', '#include <lights_physical_fragment>\n#if defined( HS_LIV ) && defined( USE_IRIDESCENCE )\n\tmaterial.iridescence *= 1.0 - hsLiv;\n#endif' + HS_PAINT_MAT)
    .replace('#include <lights_fragment_end>', '#include <lights_fragment_end>' + hsLamps());
}

// Tail and signal lamps: reflector facets about 16 mm across, in the part's own
// space so they stay put on the lens (in metres: a compressed model keeps its
// positions in other units under a scaled node, and unscaled the facets came
// out 2.2 to 2.5 times too large, a coarse red net over the lamp). Each facet is brightest at its centre;
// past the distance where a facet is smaller than a pixel they average out.
function lampShader(shader) {
  shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vHsLamp;')
    .replace('#include <begin_vertex>', '#include <begin_vertex>\n\tvHsLamp = position * length( modelMatrix[ 0 ].xyz ) * 62.0;');
  shader.fragmentShader = shader.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vHsLamp;')
    .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
	{
		vec3 hsC = abs( fract( vHsLamp ) - 0.5 );
		float hsFacet = 1.0 - smoothstep( 0.18, 0.5, max( hsC.x, max( hsC.y, hsC.z ) ) );
		float hsSeen = 1.0 - smoothstep( 0.35, 1.1, length( fwidth( vHsLamp ) ) );
		float hsK = mix( 1.0, 0.45 + 0.95 * hsFacet, hsSeen );
		diffuseColor.rgb *= hsK;
		totalEmissiveRadiance *= hsK;
	}`);
}

// The lamp uniforms the traffic shader and the paint share (TrafficRenderer.nightLight fills them).
let _lamps = null;
function sharedLamps() {
  if (!_lamps) _lamps = { uTLampN: { value: 0 }, uTLamp: { value: Array.from({ length: T_LAMPS }, () => new THREE.Vector4()) }, uTLampCol: { value: new THREE.Color(0, 0, 0) } };
  return _lamps;
}

// Number plates. The models' plates are small plain boxes with no UVs: lay the
// picture across the face (x across, y up), turned so it reads from outside
// whichever way the plate faces. Done once per geometry (the cars share them).
function plateUvs(g) {
  if (g.userData.hsPlate || !g.attributes.position) return;
  g.userData.hsPlate = true;
  if (!g.boundingBox) g.computeBoundingBox();
  const pos = g.attributes.position, nor = g.attributes.normal, midZ = (g.boundingBox.max.z + g.boundingBox.min.z) / 2;
  // front and rear plates share one mesh: each end of the car is measured on its own
  const box = [[1e9, -1e9, 1e9, -1e9], [1e9, -1e9, 1e9, -1e9]];
  const end = (i) => (g.boundingBox.max.z - g.boundingBox.min.z > 1 && pos.getZ(i) < midZ ? 1 : 0);
  for (let i = 0; i < pos.count; i++) {
    const b = box[end(i)], x = pos.getX(i), y = pos.getY(i);
    if (x < b[0]) b[0] = x; if (x > b[1]) b[1] = x; if (y < b[2]) b[2] = y; if (y > b[3]) b[3] = y;
  }
  const uv = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    const b = box[end(i)], u = (pos.getX(i) - b[0]) / Math.max(1e-4, b[1] - b[0]), back = nor && nor.getZ(i) < 0;
    uv[i * 2] = back ? 1 - u : u; uv[i * 2 + 1] = (pos.getY(i) - b[2]) / Math.max(1e-4, b[3] - b[2]);
  }
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
}

// One picture per word: a white plate with a dark rim, a green band with the
// game's chevron at the left, the word in heavy dark letters.
const _plates = new Map();
// style: a plate of parts.js ({ paper, band, ink }), or null for the one cars come with.
function plateTexture(text, style = null) {
  const key = style ? `${text}|${style.id}` : text;
  if (_plates.has(key)) return _plates.get(key);
  const c = document.createElement('canvas'); c.width = 512; c.height = 116;
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8;
  const draw = () => {
    const x = c.getContext('2d'), W = c.width, H = c.height;
    x.fillStyle = style ? style.ink : '#16181c'; x.fillRect(0, 0, W, H);
    x.fillStyle = style ? style.paper : '#f3f3ee'; x.beginPath(); x.roundRect(5, 5, W - 10, H - 10, 12); x.fill();
    x.fillStyle = style ? style.band : '#1c7a4c'; x.beginPath(); x.roundRect(5, 5, 58, H - 10, [12, 0, 0, 12]); x.fill();
    x.strokeStyle = style ? style.mark : '#ffffff'; x.lineWidth = 7; x.lineCap = 'round'; x.lineJoin = 'round';
    for (const y of [52, 76]) { x.beginPath(); x.moveTo(20, y); x.lineTo(34, y - 18); x.lineTo(48, y); x.stroke(); }
    x.fillStyle = style ? style.ink : '#15171b'; x.textAlign = 'center'; x.textBaseline = 'middle';
    x.font = '800 84px "Overpass Mono", "Overpass", "Arial Narrow", sans-serif';
    const tw = x.measureText(text).width, room = W - 58 - 36, sx = Math.min(1, room / Math.max(1, tw));
    x.save(); x.translate(58 + (W - 58) / 2, H / 2 + 5); x.scale(sx, 1); x.fillText(text, 0, 0); x.restore();
    tex.needsUpdate = true;
  };
  draw();
  if (typeof document !== 'undefined' && document.fonts && document.fonts.ready) document.fonts.ready.then(draw);
  _plates.set(key, tex);
  return tex;
}

// Per finish: how much flake shows (none in a flat or a mirror finish).
const FLAKE = { gloss: 1, pearl: 0.8, candy: 0.6, chrome: 0, matte: 0 };

// The shaders that only a fit, or another player's finish, needs on the road: one small mesh for
// each, drawn behind the loading screen (main.js warmRoad) so that none is built mid-drive. `car`
// lends its paint's numbers. The caller keeps the group, hidden, for as long as the scene lives.
export function fitWarmers(car) {
  const group = new THREE.Group(), box = new THREE.BoxGeometry(1, 1, 1);
  box.deleteAttribute('uv');
  for (const [livery, shimmer] of [[true, 0], [true, 0.45], [false, 0.45]]) {
    const m = new THREE.MeshPhysicalMaterial({ metalness: 0.5, roughness: 0.4, clearcoat: 1, clearcoatRoughness: 0.06, iridescence: shimmer, iridescenceIOR: 1.6, envMap: car.paint.envMap });
    if (livery) m.defines.HS_LIV = '';
    m.onBeforeCompile = (shader) => paintShader(shader, car.hsU);
    m.customProgramCacheKey = () => 'hs-paint';
    group.add(new THREE.Mesh(box, m));
  }
  group.add(new THREE.Mesh(poolGeometry(), poolMaterial()));
  group.add(new THREE.Mesh(box, new THREE.MeshStandardMaterial({ envMap: car.paint.envMap })));      // the wheels
  group.add(new THREE.Mesh(box, kitWarmer(car.paint.envMap)));      // a carbon body kit (the other kit colors are the wheels' and the paint's)
  for (const o of dressWarmers(car.paint.envMap).children.slice()) group.add(o);      // the lights, sidewalls, calipers, banner and siren (dress.js)
  for (const o of group.children) { o.frustumCulled = false; o.castShadow = false; }
  group.scale.setScalar(0.001);
  return group;
}

// ---------------------------------------------------------------- player car

// A lamp broken in a crash (damage.js 'lamp' events): its lens goes dark and unlit where the
// vertex attribute hsBroken is 1 (PlayerCar.breakLamp sets it per corner). Chained after
// the material's own onBeforeCompile (lampShader), so the facets still apply to the rest.
function brokenLamp(m) {
  const prev = m.onBeforeCompile, key = m.customProgramCacheKey;
  m.onBeforeCompile = (shader, renderer) => {
    prev.call(m, shader, renderer);
    shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nattribute float hsBroken;\nvarying float vHsBroken;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n\tvHsBroken = hsBroken;');
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vHsBroken;')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n\ttotalEmissiveRadiance *= 1.0 - vHsBroken;\n\tdiffuseColor.rgb *= 1.0 - 0.82 * vHsBroken;');
  };
  const k = key.call(m);
  m.customProgramCacheKey = () => k + '-broken';
}

// Which shape of debris (effects.js part()) each part that comes off flies as, and its colour:
// 'paint' the car's paint, otherwise a hex.
const PART_LOOK = {
  bumper_f: ['bumper', 'paint', 1], bumper_r: ['bumper', 'paint', 1], bonnet: ['panel', 'paint', 1], bootlid: ['panel', 'paint', 0.85],
  mirror_l: ['small', 'paint', 1], mirror_r: ['small', 'paint', 1], plate_f: ['plate', 0xe9e6dc, 1], plate_r: ['plate', 0xe9e6dc, 1],
  trim_fl: ['disc', 0x8a8f96, 1], trim_fr: ['disc', 0x8a8f96, 1], trim_rl: ['disc', 0x8a8f96, 1], trim_rr: ['disc', 0x8a8f96, 1],
};
const _pc = new THREE.Color();

export class PlayerCar {
  constructor(source, dims, paintHex) {
    this.dims = dims;
    this.group = new THREE.Group();          // position and heading
    this.tilt = new THREE.Group();           // pitch and roll
    this.ride = new THREE.Group();           // the ride height (fit.js); at 0 for a stock car
    this.group.add(this.ride);
    this.ride.add(this.tilt);
    const model = source.clone(true);
    this.tilt.add(model);
    this.model = model;

    this.paint = new THREE.MeshPhysicalMaterial({ color: paintHex, metalness: 0.55, roughness: 0.36, clearcoat: 1, clearcoatRoughness: 0.06 });
    // See "car paint" above. uHsLive: the map is the live probe and this is the
    // car it was drawn round; uHsLampOn: on the road (the showroom has no lamps).
    this.hsU = { uHsProbe: PROBE, uHsLive: { value: 0 }, uHsFlake: { value: 1 }, uHsWet: { value: 0 }, uHsLampOn: { value: 0 }, uHsDirt: { value: 0 }, uHsCarInv: { value: new THREE.Matrix4() } };
    // Animated paints (see "animated paints" above): the pattern, its colours and numbers,
    // the clock, and the paint's box in the model's own frame.
    Object.assign(this.hsU, { uHsPat: { value: 0 }, uHsTime: { value: 0 }, uHsC2: { value: new THREE.Color() }, uHsC3: { value: new THREE.Color() },
      uHsPP: { value: new THREE.Vector4() }, uHsBodyInv: { value: new THREE.Matrix4() }, uHsBoxC: { value: new THREE.Vector3() }, uHsBoxH: { value: new THREE.Vector3(1, 0.7, 2.2) } });
    Object.assign(this.hsU, { uHsLiv: { value: 0 }, uHsLivC: { value: new THREE.Color() } });      // a livery (fit.js HS_LIV_F)
    this.livery = false; this.fitted = null; this.plateName = ''; this.plateWord = ''; this.plateStyle = null; this.glassShine = 1;
    this.pattern = null;
    this.dirt = 0;          // road grime, 0 clean (showroom) to 1; set by the game (main.js)
    this.paint.onBeforeCompile = (shader) => paintShader(shader, this.hsU);
    this.paint.customProgramCacheKey = () => (this.pattern ? 'hs-paint-pat' : 'hs-paint');
    // Each frame a pattern is drawn, the clock and the model's frame (it turns on the
    // showroom table, leans on a bike) are brought up to date before the body draws.
    const patTick = () => {
      if (!this.pattern && !this.livery) return;
      this.hsU.uHsTime.value = (performance.now() / 1000) % 3600;
      this.hsU.uHsBodyInv.value.copy(this.model.matrixWorld).invert();
    };
    this.finish = FINISHES.gloss; this.baseColor = new THREE.Color(paintHex); this.wet = 0;
    this.glass = new THREE.MeshPhysicalMaterial({ color: 0x0b1116, metalness: 0.2, roughness: 0.04, transparent: true, opacity: 0.6, depthWrite: false });
    this.glassInside = { value: 0 };
    // Tinted glass lets the cabin show through, but what it reflects sits on top
    // at full strength: where the sky or a lamp glances off the screen, the
    // reflection hides what is behind it, as on a real car.
    this.glass.onBeforeCompile = (shader) => {
      reflectShader(shader, this.hsU);
      shader.uniforms.uHsGlassInside = this.glassInside;
      shader.fragmentShader = 'uniform float uHsGlassInside;\n' + shader.fragmentShader;
      shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>',
        '#include <opaque_fragment>\n\tgl_FragColor.a = clamp(gl_FragColor.a + dot(totalSpecular, vec3(0.2126, 0.7152, 0.0722)) * 1.4, 0.0, 1.0);' +
        // Double-walled windshield meshes can have front faces toward the cabin too.
        '\n\tif (uHsGlassInside > 0.5) gl_FragColor.a = 0.09 + clamp(dot(totalSpecular, vec3(0.2126, 0.7152, 0.0722)) * 0.25, 0.0, 0.12);');
    };
    this.glass.customProgramCacheKey = () => 'hs-glass';
    this.headMat = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xfff1d0, emissiveIntensity: 0.4, roughness: 0.2 });
    // A motorcycle's headlamp is one round lens with nothing modelled behind it: the
    // reflector facets keep it from reading as a flat white disc by day.
    if (dims && dims.kind === 'bike') { this.headMat.onBeforeCompile = lampShader; this.headMat.customProgramCacheKey = () => 'hs-lamp-head'; }
    // A lamp is a moulded lens over reflector facets, not a painted patch: the
    // facets break the colour and the glow into small cells (lampShader), and a
    // clear coat gives the lens its own gloss.
    this.tailMat = new THREE.MeshPhysicalMaterial({ color: 0x5a0606, emissive: 0xff1a08, emissiveIntensity: 0.5, roughness: 0.3, clearcoat: 1, clearcoatRoughness: 0.05 });
    this.tailMat.onBeforeCompile = lampShader; this.tailMat.customProgramCacheKey = () => 'hs-lamp';
    // Clear covers over the lamps: thin, glossy, mostly see-through.
    this.lens = new THREE.MeshPhysicalMaterial({ color: 0xffffff, metalness: 0, roughness: 0.03, transparent: true, opacity: 0.18, depthWrite: false });
    this.signalMat = new THREE.MeshPhysicalMaterial({ color: 0x7a3c00, emissive: 0xff8a00, emissiveIntensity: 0.25, roughness: 0.3, clearcoat: 1, clearcoatRoughness: 0.05 });
    this.signalMat.onBeforeCompile = lampShader; this.signalMat.customProgramCacheKey = () => 'hs-lamp';
    brokenLamp(this.headMat); brokenLamp(this.tailMat); brokenLamp(this.signalMat);
    this.glass0 = { color: this.glass.color.clone(), roughness: this.glass.roughness, opacity: this.glass.opacity };
    this.lampMeshes = [];      // lamps that can break (hsBroken per vertex)
    this.allMeshes = [];       // every mesh of the car: parts that come off are collapsed out of them

    this.deformable = [];
    this.trimMats = [];        // rims, trim, interior: the materials the model came with
    const onRider = (o) => { for (let p = o.parent; p; p = p.parent) if (p.name === 'driver') return true; return false; };
    model.traverse((o) => {
      if (!o.isMesh) return;
      o.castShadow = true; o.receiveShadow = false;
      const name = o.material && o.material.name;
      o.userData.hsName = name;             // (the materials change below; fit.js goes by the names)
      this.allMeshes.push({ mesh: o, name, own: null });
      if (name === 'light_head' || name === 'light_tail' || name === 'light_signal') {
        o.geometry = o.geometry.clone();
        o.geometry.setAttribute('hsBroken', new THREE.BufferAttribute(new Float32Array(o.geometry.attributes.position.count), 1));
        this.lampMeshes.push(o);
      }
      if (name === 'paint' && onRider(o)) {
        // The rider's leathers and helmet take the bike's colour, but not its
        // metallic flake and deep lacquer: semi-gloss, no metal.
        if (!this.riderPaint) { this.riderPaint = new THREE.MeshPhysicalMaterial({ color: paintHex, metalness: 0, roughness: 0.42, clearcoat: 0.5, clearcoatRoughness: 0.22, envMapIntensity: 0.8 }); this.trimMats.push(this.riderPaint); }
        o.material = this.riderPaint;
      }
      else if (name === 'paint') { o.material = this.paint; o.onBeforeRender = patTick; }
      else if (name === 'glass') { o.material = this.glass; o.castShadow = false; o.renderOrder = 2; }
      else if (name === 'light_head') o.material = this.headMat;
      else if (name === 'light_tail') o.material = this.tailMat;
      else if (name === 'lens') { o.material = this.lens; o.castShadow = false; o.renderOrder = 3; }
      else if (name === 'light_signal') o.material = this.signalMat;
      else if (name === 'plate') {
        // The number plate carries the car's name (setPlate), drawn by the game.
        if (!this.plateMat) { this.plateMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.42, metalness: 0, envMapIntensity: 0.6 }); this.trimMats.push(this.plateMat); }
        plateUvs(o.geometry);
        o.material = this.plateMat;
      }
      else if (o.material) {
        o.material = o.material.clone(); o.material.envMapIntensity = 0.8; this.trimMats.push(o.material);
        // The cabin sits in the body's shade: the sky and the sunlit road reach it only through
        // the windows. With no occlusion a roof lining (whatever its material: the 'seat' grey
        // on several sourced cabins) came out white across the top of the cockpit view by day.
        if (CABIN_MATS.has(name)) {
          o.material.onBeforeCompile = cabinShader; o.material.customProgramCacheKey = () => 'hs-cabin';
        }
        // Tailpipes: heat-dulled steel, not a mirror. Polished, a pair of large outlets (the
        // hypercar's) caught the whole sky and read as two bright chrome pillows from behind.
        if (name === 'exhaust') {
          o.material.roughness = Math.max(o.material.roughness, 0.36);
          if (o.material.color) o.material.color.multiplyScalar(0.62).multiply(_c.setRGB(1, 0.94, 0.86));
        }
        // A self-lit screen or dial is lit on its face only. Drawn both sides, the
        // back of the dashboard screen showed its map as a bright blue V through
        // the rear window in the chase view.
        if (name && name.startsWith('glow_')) {
          o.material.side = THREE.FrontSide;
          (this.glowMats || (this.glowMats = [])).push([o.material, o.material.emissiveIntensity]);
        } else if (o.material.emissive && (o.material.emissiveMap || o.material.emissive.getHex() !== 0)) {
          // a screen the model carries itself (a motorcycle's dash): dimmed after dark as a
          // real one is, or the night exposure washes its picture out to a pale card
          (this.screenMats || (this.screenMats = [])).push([o.material, o.material.emissiveIntensity]);
        }
      }
      // Panels that crumple: own copy of the geometry, original kept for repairs.
      if (name === 'paint' || name === 'trim' || name === 'glass') {
        o.geometry = o.geometry.clone();
        const pos = o.geometry.attributes.position;
        this.deformable.push({ mesh: o, original: pos.array.slice(), dirty: false });
      }
    });

    this.wheels = WHEEL_NAMES.map((n) => model.getObjectByName(n) || null);
    this.frontBrakes = ['brake_fl', 'brake_fr'].map((n) => model.getObjectByName(n) || null);
    for (let i = 0; i < 2; i++) {
      const correction = dims?.frontWheelYaw?.[i];
      if (!correction || !this.wheels[i]) continue;
      // Some donor models were exported mid-turn. Align the geometry inside the spin node.
      const wheel = this.wheels[i], straight = new THREE.Group();
      straight.rotation.y = THREE.MathUtils.degToRad(correction);
      straight.add(...wheel.children.slice());
      wheel.add(straight);
      this.frontBrakes[i]?.rotateY(straight.rotation.y);
    }
    this.wheelRest = this.wheels.map((w) => w?.quaternion.clone());
    this.brakeRest = this.frontBrakes.map((b) => b?.quaternion.clone());

    // The crumple zones use the corrected neutral geometry in car space.
    model.updateMatrixWorld(true);
    for (const d of this.deformable) this.carSpace(d);
    // The painted body's box in the model's frame: animated paints are laid out on it.
    {
      const box = new THREE.Box3(), part = new THREE.Box3();
      _m.copy(model.matrixWorld).invert();
      model.traverse((o) => {
        if (!o.isMesh || o.material !== this.paint) return;
        if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
        box.union(part.copy(o.geometry.boundingBox).applyMatrix4(_m2.multiplyMatrices(_m, o.matrixWorld)));
      });
      if (!box.isEmpty()) { box.getCenter(this.hsU.uHsBoxC.value); box.getSize(this.hsU.uHsBoxH.value).multiplyScalar(0.5); }
    }
    // one material for all four, so one opacity drives them
    this.blurMat = new THREE.MeshStandardMaterial({ map: blurTexture(), transparent: true, opacity: 0, depthWrite: false, metalness: 0.55, roughness: 0.4, side: THREE.DoubleSide });
    // The smear belongs to the wheel's face. Seen from behind or in front the disc is a
    // thin plate standing proud of the tire, and beside a narrow cabin the front pair
    // showed as grey blobs in the chase view: it fades out as the view turns edge-on.
    this.blurMat.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader.replace('#include <color_fragment>',
        '#include <color_fragment>\n\tdiffuseColor.a *= smoothstep( 0.3, 0.72, abs( dot( normalize( vViewPosition ), normalize( vNormal ) ) ) );');
    };
    this.blurMat.customProgramCacheKey = () => 'hs-wheelblur';
    this.blurs = this.wheels.map((w, i) => (w ? wheelBlur(w, i % 2 === 0 ? 1 : -1, this.blurMat, dims && dims.wheelRadius) : null));
    if (!this.blurs.some(Boolean)) { this.blurMat.dispose(); this.blurMat = null; }
    // Motorcycles: two wheels, a fork that steers about its own raked axis, and a lean.
    this.bike = !!(dims && dims.kind === 'bike');
    this.bikeWheels = this.bike ? [model.getObjectByName('wheel_f'), model.getObjectByName('wheel_r')] : null;
    this.bikeWheelRest = this.bikeWheels?.map((w) => w?.quaternion.clone());
    this.fork = this.bike ? model.getObjectByName('fork') || null : null;
    this.forkRest = this.fork ? this.fork.quaternion.clone() : null;
    this.lean = 0; this.wheelie = 0;
    this.steeringWheel = model.getObjectByName('steering_wheel') || null;
    this.steeringRest = this.steeringWheel?.quaternion.clone();
    this.steeringTurn = 0;
    this.driver = model.getObjectByName('driver') || null;     // the seated figure; main.js hides it in the cockpit view
    this.arms = [];        // the driver's meshes: morph targets 'steer:<radians>' turn the hands with the wheel
    if (this.driver) this.driver.traverse((o) => { if (o.morphTargetDictionary) this.arms.push(o); });
    this.wheelRadius = (dims && dims.wheelRadius) || 0.33;
    this.spin = 0;
    this.damageLevel = 0;
    // Crash damage drawn (syncDamage): the jolt of a hit on the body (pitch, roll, lift, each
    // with its rate), the damage's reset count last seen, the headlamps left working.
    this.jolt = new Float32Array(6);
    this.dmgResets = -1;
    this.headK = 1;

    // Headlights: one real spotlight, enough to light the road ahead at night.
    // Falls off steeply enough that a wall or a bridge face 80 m off is lit, not
    // whited out, while the road just ahead stays as bright as before.
    this.lamp = new THREE.SpotLight(0xfff0d8, 0, 130, 0.42, 0.55, 1.5);
    // The lamp sits well above the real headlights. From bumper height its light
    // strikes the road at a glancing angle and anything upright (the back of a car
    // ahead, a barrier on a bend) square on, so lighting the road enough turned
    // every car within 30 m white. From up here the road takes the light more
    // squarely, the same pool needs a third of the power, and what stands in the
    // beam is lit instead of bleached. It casts no shadow, so its height is not seen.
    this.lamp.position.set(0, 2.6, (dims ? dims.length : 4.4) / 2 - 0.3);
    this.lamp.target.position.set(0, -0.8, 40);
    this.group.add(this.lamp, this.lamp.target);
    this.lamp.castShadow = false;

    // Contact shadow: a soft dark patch under the car that grounds it in any light.
    const L = dims ? dims.length : 4.4, W = dims ? dims.width : 1.9;
    this.blob = new THREE.Mesh(blobGeometry(), blobMaterial());
    this.blob.scale.set(W * (dims && dims.kind === 'bike' ? 1.7 : 1.25), 1, L * 1.12);
    this.blob.position.y = 0.03;
    this.blob.renderOrder = 1;
    this.group.add(this.blob);
    // A floor, shown only while the car is thrown about (drawTumble): some models have none.
    if (!this.bike) {
      this.floor = new THREE.Mesh(floorGeometry(), floorMaterial());
      this.floor.scale.set(W * 0.62, 0.03, L * 0.84); this.floor.position.y = 0.22;
      this.floor.visible = false;
      this.tilt.add(this.floor);
    }
  }

  // One simplified exterior casts the distant sun or showroom shadow. The visible
  // car retains its original panels, glass, materials and animated wheels.
  setShadowBody(geometry) {
    this.simpleShadow = !!geometry;
    if (geometry && !this.shadowBody) {
      this.shadowCasters = this.allMeshes.map(rec => rec.mesh).filter(mesh => mesh.castShadow);
      const material = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false });
      this.shadowBody = new THREE.Mesh(geometry, material);
      this.shadowBody.layers.mask = this.shadowCasters[0]?.layers.mask ?? 1;
      this.shadowBody.castShadow = true;
      this.tilt.add(this.shadowBody);
    }
    this.updateShadowBody();
  }

  updateShadowBody() {
    if (!this.shadowBody) return;
    // After a crash, the dented body and remaining parts cast their actual shape.
    const simple = this.simpleShadow && !this.damageLevel && !this.brokenSome;
    this.shadowBody.visible = simple;
    this.shadowBody.castShadow = simple;
    for (const mesh of this.shadowCasters) mesh.castShadow = !simple;
  }

  // Camera in the cabin: the paint and the glass are drawn on both sides, the
  // paint's inside as a dark lining (HS_PAINT_MAT), the glass's as a light tint. Sourced bodies are shells with no roof lining, and
  // drawn one-sided their roof showed the sky from the driver's seat. Shadows
  // keep the side they had (a one-sided material casts from its back faces).
  setInside(on) {
    if (this.inside === !!on) return;
    this.inside = !!on;
    this.glassInside.value = on ? 1 : 0;
    this.paint.side = on ? THREE.DoubleSide : THREE.FrontSide;
    this.paint.shadowSide = THREE.BackSide;
    this.paint.needsUpdate = true;
    this.glass.side = on ? THREE.DoubleSide : THREE.FrontSide;
    this.glass.needsUpdate = true;
  }

  // The word on the number plates, front and rear.
  // (a player's own words, setFit, go over it)
  setPlate(text) {
    this.plateName = text;
    if (!this.plateMat) return;
    const old = this.plateMat.map;
    this.plateMat.map = plateTexture(this.plateWord || String(text || 'SWERVE').toUpperCase().slice(0, 8), this.plateStyle);
    if (this.plateMat.emissiveMap) this.plateMat.emissiveMap = this.plateMat.map;     // lit at night (lights)
    this.plateMat.needsUpdate = !old;
  }

  // What Customise has put on the car (parts.js: { rims, rimsColor, livery, ... }; null or {} for
  // a stock car) and the words on its plates ('' for its own name). On any PlayerCar.
  setFit(fit, word) {
    const f = fitFor(fit, this), style = partOf('plate', f.plate), w = plateWord(word);
    if (style !== this.plateStyle || w !== this.plateWord) { this.plateStyle = style; this.plateWord = w; this.setPlate(this.plateName); }
    delete f.plate;
    if (!this.fitted) { if (!Object.keys(f).length) return; this.fitted = new CarFit(this); }
    this.fitted.set(f);
  }

  // finish: a FINISHES entry ({ metalness, roughness, clearcoat, clearcoatRoughness }) or its key.
  setPaint(hex, finish) {
    this.baseColor.set(hex);
    const f = typeof finish === 'string' ? FINISHES[finish] : finish;
    if (f) {
      this.finish = f;
      const key = typeof finish === 'string' ? finish : Object.keys(FINISHES).find((k) => FINISHES[k] === f);
      this.hsU.uHsFlake.value = FLAKE[key] ?? (f.metalness > 0.95 || f.roughness > 0.7 ? 0 : 1);
      const shimmer = f.iridescence || 0;
      if ((this.paint.iridescence > 0) !== (shimmer > 0)) this.paint.needsUpdate = true;     // the shader changes when it turns on or off
      this.paint.iridescence = shimmer; this.paint.iridescenceIOR = 1.6;
    }
    // An animated paint (data.js `pat`), found by its hex: every hex in PAINTS is unique.
    const key = typeof hex === 'string' ? hex.toLowerCase() : null;
    const pat = (key && PAINTS.find((p) => p.pat && p.hex.toLowerCase() === key)) || null;
    if (!!pat !== !!this.pattern) {
      if (pat) this.paint.defines.HS_PAT = ''; else delete this.paint.defines.HS_PAT;
      this.paint.needsUpdate = true;
    }
    this.pattern = pat;
    if (pat) {
      const u = this.hsU;
      u.uHsPat.value = pat.pat;
      u.uHsC2.value.set(pat.c2 || pat.hex); u.uHsC3.value.set(pat.c3 || pat.c2 || pat.hex);
      const pp = pat.pp || [];
      u.uHsPP.value.set(pp[0] ?? 1, pp[1] ?? 1, pp[2] ?? 0, pp[3] ?? 0);
    }
    this.applyWet(this.wet);
  }

  // Rain on the paint (wet 0..1): the water is a second, glassy coat. A matte
  // finish keeps a trace of clear coat (0.001) so the shader never has to be
  // rebuilt when rain starts.
  applyWet(wet) {
    this.wet = wet;
    const f = this.finish, p = this.paint;
    p.color.copy(this.baseColor).multiplyScalar(1 - 0.12 * wet);
    if (this.riderPaint) this.riderPaint.color.copy(p.color);
    p.metalness = f.metalness; p.roughness = f.roughness;
    p.clearcoat = Math.max(f.clearcoat, 0.001, 0.9 * wet);
    p.clearcoatRoughness = f.clearcoatRoughness + (Math.min(f.clearcoatRoughness, 0.03) - f.clearcoatRoughness) * wet;
    this.hsU.uHsWet.value = wet;
  }

  setEnvMap(map) {
    if (this.paint.envMap === map) return;
    this.paint.envMap = map; this.glass.envMap = map; this.lens.envMap = map;
    this.paint.needsUpdate = true; this.glass.needsUpdate = true; this.lens.needsUpdate = true;
    for (const m of this.trimMats) { m.envMap = map; m.needsUpdate = true; }
  }

  setEnvIntensity(v) {
    this.paint.envMapIntensity = v; this.glass.envMapIntensity = v * 1.6 * this.glassShine;
  }

  // v: the Vehicle. grade: road slope at the car. night: 0..1. wet: 0..1, the
  // road's water; when not given it is read back from the grip the weather
  // left on the vehicle (main.js sets v.surface = 1 - 0.2 * wet).
  update(dt, v, grade, night, wet) {
    if (wet === undefined) wet = v.surface === undefined ? 0 : THREE.MathUtils.clamp((1 - v.surface) / 0.2, 0, 1);
    if (Math.abs(wet - this.wet) > 0.004 || (wet === 0) !== (this.wet === 0)) this.applyWet(wet);
    const env = this.paint.envMap;
    const own = this.deformable.length && this.deformable[0].mesh.layers.isEnabled(CAR_LAYER);     // main.js moves the player's meshes there
    this.hsU.uHsLive.value = env && env.mapping === THREE.CubeReflectionMapping && own ? 1 : 0;
    this.hsU.uHsLampOn.value = 1;
    this.group.position.set(v.x, v.y, v.z);
    this.group.rotation.y = v.yaw;
    this.hsU.uHsDirt.value = this.dirt;
    this.roadGrade = grade;
    if (this.dirt > 0) { this.group.updateMatrixWorld(); this.hsU.uHsCarInv.value.copy(this.group.matrixWorld).invert(); }
    const rate = this.wheelRate = v.tumble ? (this.wheelRate || 0) * Math.exp(-0.8 * dt) : v.vf / this.wheelRadius;      // (thrown by a crash, they run down)
    // Keep spokes from jumping by large angles between frames at highway speeds.
    this.spin = (this.spin + THREE.MathUtils.clamp(rate * dt, -0.22, 0.22)) % (2 * Math.PI);
    _spinQ.setFromAxisAngle(_xAxis, this.spin);
    if (this.bike) { this.updateBike(dt, v, grade); if (v.tumble || this.tumbling) this.drawTumble(v, grade); return this.lights(v, night); }
    // The body follows the road only: its slope, and the tilt of a banked track (bank > 0:
    // the car's left side is lower). Pitch under acceleration and roll in corners were
    // taken out on 2026-11-20: players read them as the car shaking.
    this.tilt.rotation.x = -Math.atan(grade);
    this.tilt.rotation.z = -(v.bank || 0);
    this.stepJolt(dt);
    if (v.tumble || this.tumbling) this.drawTumble(v, grade);
    // A spinning rim. Past a few turns a second the spokes would strobe (the
    // picture samples them once a frame and they seem to stand or run back), so
    // the visible step is held under a quarter of a spoke gap and a blurred disc
    // fades in over the outer face, as a camera's shutter would see it.
    if (this.blurMat) {
      // (half see-through: a shutter leaves the brake and caliper showing behind the smear;
      // near opaque, the disc read as a plate bolted over a modelled rim)
      const want = THREE.MathUtils.smoothstep(Math.abs(rate), 14, 55) * (this.fitted ? this.fitted.smear : 0.5);
      this.blurMat.opacity += (want - this.blurMat.opacity) * Math.min(1, dt * 8);
      const on = this.blurMat.opacity > 0.02;
      for (const b of this.blurs) if (b) b.visible = on;
    }
    _q.setFromAxisAngle(_yAxis, v.steerAngle);
    // camber (fit.js, dress.js): the tops of the wheels lean in, about the car's length
    const camber = this.fitted ? this.fitted.camber : 0;
    for (let i = 0; i < this.wheels.length; i++) {
      const w = this.wheels[i];
      if (!w) continue;
      w.quaternion.copy(this.wheelRest[i]).multiply(_spinQ);
      if (i < 2) {
        w.quaternion.premultiply(_q);
        this.frontBrakes[i]?.quaternion.copy(this.brakeRest[i]).premultiply(_q);
      }
      if (camber) {
        this.fitted.dress.camberOf(i, _camQ);
        w.quaternion.premultiply(_camQ);
        if (i < 2) this.frontBrakes[i]?.quaternion.premultiply(_camQ);
      }
    }
    if (this.steeringWheel) {
      const turn = THREE.MathUtils.clamp(v.steerAngle * 10, -1.6, 1.6);
      this.steeringTurn += (turn - this.steeringTurn) * (1 - Math.exp(-14 * dt));
      this.steeringWheel.quaternion.copy(this.steeringRest).multiply(_q.setFromAxisAngle(_zAxis, this.steeringTurn));
    }
    for (const m of this.arms) poseArms(m, this.steeringTurn);
    this.lights(v, night);
  }

  // Thrown by a hard crash (crash.js): v.tumble = { pitch, roll, up, rel } on any Vehicle-like v
  // turns the body about its middle and lifts it, over the turn v.yaw gives the group (together a
  // three.js Euler in the order YXZ). rel, if given, is the car's yaw from the road's, so that the
  // road's slope and bank lean it the right way. The contact shadow stays on the road and shrinks
  // as the car leaves it; the headlamp's beam swings about with the car. Without a tumble it puts
  // everything back, once.
  drawTumble(v, grade) {
    const t = v.tumble, tilt = this.tilt, lamp = this.lamp, L = this.dims ? this.dims.length : 4.4, W = this.dims ? this.dims.width : 1.9, H = this.dims ? this.dims.height : 1.3;
    if (!t) {
      this.tumbling = false;
      if (this.floor) this.floor.visible = false;
      tilt.rotation.y = 0; tilt.position.x = 0; tilt.position.z = 0;
      if (this.jolt[2] <= 0) tilt.position.y = 0;
      lamp.position.copy(this.rest.lamp); lamp.target.position.copy(this.rest.aim); this.blob.scale.copy(this.rest.blob);
      return;
    }
    if (!this.tumbling) {
      this.tumbling = true;
      if (this.floor) this.floor.visible = true;
      this.jolt.fill(0);
      if (!this.rest) this.rest = { lamp: lamp.position.clone(), aim: lamp.target.position.clone(), blob: this.blob.scale.clone() };
    }
    // the road's slope and bank, seen from the car's own heading
    const rel = t.rel || 0;
    _q.setFromAxisAngle(_yAxis, -rel);
    _e.set(-Math.atan(grade || 0), 0, -(v.bank || 0)); _q.multiply(_q2.setFromEuler(_e));
    _q.multiply(_q2.setFromAxisAngle(_yAxis, rel));
    _e.set(t.pitch, 0, t.roll); _q.multiply(_q2.setFromEuler(_e));
    tilt.quaternion.copy(_q);
    const com = Wreck.middle(H);
    tilt.position.set(0, -com, 0).applyQuaternion(_q); tilt.position.y += com + t.up;
    const cp = Math.abs(Math.cos(t.pitch)), sp = Math.abs(Math.sin(t.pitch)), cr = Math.abs(Math.cos(t.roll)), sr = Math.abs(Math.sin(t.roll));
    const k = THREE.MathUtils.clamp(1 - t.up / 2, 0, 1), rest = this.rest.blob;
    this.blob.scale.set(rest.x / W * (W * cr + H * sr) * k, 1, rest.z / L * (L * cp + H * sp) * k);
    lamp.position.set(0, 0.8, L / 2 - 0.3).applyQuaternion(_q).add(tilt.position);
    lamp.target.position.set(0, 0.2, 40).applyQuaternion(_q).add(tilt.position);
    // the grime stays on the body (it is worked out from the height in the group's frame otherwise)
    if (this.dirt > 0) { tilt.updateWorldMatrix(true, false); this.hsU.uHsCarInv.value.copy(tilt.matrixWorld).invert(); }
  }

  // A bike balances by leaning: the faster it turns, the further over it goes.
  updateBike(dt, v, grade) {
    const want = THREE.MathUtils.clamp(Math.atan(v.accelLat / 9.81) * 0.95, -0.82, 0.82);
    this.lean += (want - this.lean) * Math.min(1, 7 * dt);
    // Hard on the gas at low speed lifts the front.
    // (from 5.5 and x0.08 the bikes, whose launch peaks at 6.2 to 6.7 m/s2, lifted 3 to 5 degrees: no wheelie to see)
    const lift = v.accelLong > 4.5 && v.speed < 45 && v.speed > 4 ? THREE.MathUtils.clamp((v.accelLong - 4.5) * 0.12, 0, 0.3) : 0;
    this.wheelie += (lift - this.wheelie) * Math.min(1, (lift > this.wheelie ? 3 : 6) * dt);
    this.tilt.rotation.x = -Math.atan(grade) - this.wheelie - THREE.MathUtils.clamp(v.accelLong * 0.004, -0.06, 0);
    this.tilt.rotation.z = -this.lean - (v.bank || 0);       // turning left leans the left side down
    this.stepJolt(dt);
    this.bikeWheels.forEach((w, i) => { if (w) w.quaternion.copy(this.bikeWheelRest[i]).multiply(_spinQ); });
    const turn = v.steerAngle * 2 + v.steer * 0.12;
    if (this.fork) { _q.setFromAxisAngle(_yAxis, turn); this.fork.quaternion.copy(this.forkRest).multiply(_q); }
    // the rider's hands stay on the bars (morph targets 'steer:<radians>' of the fork's turn)
    for (const m of this.arms) poseArms(m, turn);
  }

  lights(v, night) {
    if (this.fitted) this.fitted.update(v, this.roadGrade, night);
    // Bright enough to bloom: brake lights always, running lights and headlights after dark.
    this.tailMat.emissiveIntensity = (v.braking > 0.05 ? 7 : 0.6 + night * 2.2);
    this.headMat.emissiveIntensity = 0.5 + night * 7;
    this.lamp.intensity = !this.noLamp && night > 0.25 ? (night - 0.25) * 1050 * this.headK * (this.tumbling ? 0.4 : 1) : 0;     // headK: lamps broken in a crash (thrown about, the beam starts far lower)
    // Screens and dials are faint in daylight: at full strength the dashboard's map
    // showed through the rear window from the chase camera as a bright white mark.
    if (this.glowMats) for (const [m, k] of this.glowMats) m.emissiveIntensity = k * (0.35 + 0.65 * night);
    if (this.screenMats) for (const [m, k] of this.screenMats) m.emissiveIntensity = k * (1 - 0.75 * night);
    // The plate lamps: after dark the plate is lit, not a dark slab.
    if (this.plateMat) {
      if (!this.plateMat.emissiveMap) { this.plateMat.emissive.set(0xffffff); this.plateMat.emissiveMap = this.plateMat.map; this.plateMat.needsUpdate = true; }
      this.plateMat.emissiveIntensity = night * 0.32;
    }
  }

  // Crumple the body around a point. localPoint and dir are in car space
  // (dir points the way the panel is pushed); depth in meters.
  dent(localPoint, dir, radius, depth) { this.dents([{ p: localPoint, dir, radius, depth }]); }

  // A crumple zone's vertices in car space (d.local) and its box there (d.box).
  carSpace(d) {
    const mesh = d.mesh, pos = mesh.geometry.attributes.position;
    _m.copy(this.model.matrixWorld).invert().multiply(mesh.matrixWorld);
    if (!d.bent) { d.bent = new Float32Array(pos.count); const n0 = mesh.geometry.attributes.normal; d.normal0 = n0 ? n0.array.slice() : null; d.mark = new Uint8Array(pos.count); }
    const L = d.local || (d.local = new Float32Array(pos.count * 3)), b = d.box = [1e9, 1e9, 1e9, -1e9, -1e9, -1e9];
    for (let i = 0, j = 0; i < pos.count; i++, j += 3) {
      _v.fromBufferAttribute(pos, i).applyMatrix4(_m);
      L[j] = _v.x; L[j + 1] = _v.y; L[j + 2] = _v.z;
      if (_v.x < b[0]) b[0] = _v.x; if (_v.y < b[1]) b[1] = _v.y; if (_v.z < b[2]) b[2] = _v.z;
      if (_v.x > b[3]) b[3] = _v.x; if (_v.y > b[4]) b[4] = _v.y; if (_v.z > b[5]) b[5] = _v.z;
    }
  }

  // Several dents in one pass (a crash's dent and the panel above it; 2026-11-21). Each mesh's
  // vertices are visited once for all of them, a mesh whose box in car space misses every dent
  // is skipped, and the normals are rebuilt only round the vertices that moved: rebuilding
  // the whole body's (computeVertexNormals) made a hit cost 16 to 23 ms at two dents a hit.
  dents(list) {
    for (const d0 of list) this.damageLevel = Math.min(1, this.damageLevel + d0.depth * 0.8);
    for (const d of this.deformable) {
      const mesh = d.mesh;
      // Work in car space: mesh world matrix relative to the model root.
      _m.copy(this.model.matrixWorld).invert().multiply(mesh.matrixWorld);
      const inv = _m.clone().invert();
      const pos = mesh.geometry.attributes.position;
      // How far each vertex has been pushed in all (0..1), and the normals the
      // model came with: a modelled body's shading lives in its authored normals,
      // so only the dented part takes recomputed ones (below).
      if (!d.bent) { d.bent = new Float32Array(pos.count); const n0 = mesh.geometry.attributes.normal; d.normal0 = n0 ? n0.array.slice() : null; d.mark = new Uint8Array(pos.count); }
      if (!d.local) this.carSpace(d);
      const L = d.local;
      const b = d.box, near = list.filter((q) => q.p.x + q.radius > b[0] - 0.5 && q.p.x - q.radius < b[3] + 0.5 && q.p.z + q.radius > b[2] - 0.5 && q.p.z - q.radius < b[5] + 0.5
        && q.p.y + q.radius * 1.5 > b[1] - 0.5 && q.p.y - q.radius * 1.5 < b[4] + 0.5);
      if (!near.length) continue;
      const mark = d.mark;
      let touched = 0;
      for (let i = 0, j = 0; i < pos.count; i++, j += 3) {
        let moved = false;
        for (const q of near) {
          const dx = L[j] - q.p.x, dz = L[j + 2] - q.p.z, r2 = q.radius * q.radius;
          if (dx * dx > r2 || dz * dz > r2) continue;
          const dy = L[j + 1] - q.p.y;
          const dist2 = dx * dx + dy * dy * 0.5 + dz * dz;
          if (dist2 > r2) continue;
          if (!moved) _v.set(L[j], L[j + 1], L[j + 2]);
          const f = 1 - dist2 / r2;
          // Vertices close together move together so the mesh stays closed.
          const n = Math.sin(_v.x * 9.1 + _v.y * 13.7 + _v.z * 7.3) * 0.5 + 0.5;
          const push = q.depth * f * f * (0.55 + 0.45 * n);
          _v.x += q.dir.x * push; _v.y += q.dir.y * push * 0.3; _v.z += q.dir.z * push;
          d.bent[i] = Math.min(1, d.bent[i] + push * 14);
          moved = true;
        }
        if (!moved) continue;
        L[j] = _v.x; L[j + 1] = _v.y; L[j + 2] = _v.z;
        _v.applyMatrix4(inv);
        pos.setXYZ(i, _v.x, _v.y, _v.z);
        mark[i] = 1; touched++;
      }
      if (!touched) continue;
      pos.needsUpdate = true; d.dirty = true;
      const nor = mesh.geometry.attributes.normal, n0 = d.normal0;
      if (nor && n0) this.renormal(mesh.geometry, mark, d.bent, n0);
      else mesh.geometry.computeVertexNormals();
      mark.fill(0);
    }
  }

  // Face normals summed into the marked vertices only, then blended with the authored
  // normals by how far each vertex has been pushed (bent).
  renormal(geo, mark, bent, n0) {
    const p = geo.attributes.position.array, nor = geo.attributes.normal, a = nor.array, idx = geo.index ? geo.index.array : null;
    const tris = idx ? idx.length / 3 : p.length / 9;
    for (let i = 0; i < mark.length; i++) if (mark[i]) { a[i * 3] = 0; a[i * 3 + 1] = 0; a[i * 3 + 2] = 0; }
    for (let t = 0; t < tris; t++) {
      const i0 = idx ? idx[t * 3] : t * 3, i1 = idx ? idx[t * 3 + 1] : t * 3 + 1, i2 = idx ? idx[t * 3 + 2] : t * 3 + 2;
      if (!(mark[i0] | mark[i1] | mark[i2])) continue;
      const ax = p[i0 * 3], ay = p[i0 * 3 + 1], az = p[i0 * 3 + 2];
      const ux = p[i1 * 3] - ax, uy = p[i1 * 3 + 1] - ay, uz = p[i1 * 3 + 2] - az;
      const vx = p[i2 * 3] - ax, vy = p[i2 * 3 + 1] - ay, vz = p[i2 * 3 + 2] - az;
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      for (const k of [i0, i1, i2]) if (mark[k]) { a[k * 3] += nx; a[k * 3 + 1] += ny; a[k * 3 + 2] += nz; }
    }
    for (let i = 0, j = 0; i < mark.length; i++, j += 3) {
      if (!mark[i]) continue;
      let x = a[j], y = a[j + 1], z = a[j + 2];
      const l0 = Math.hypot(x, y, z) || 1; x /= l0; y /= l0; z /= l0;
      const k = bent[i], u = 1 - k;
      x = n0[j] * u + x * k; y = n0[j + 1] * u + y * k; z = n0[j + 2] * u + z * k;
      const l = Math.hypot(x, y, z) || 1;
      a[j] = x / l; a[j + 1] = y / l; a[j + 2] = z / l;
    }
    nor.needsUpdate = true;
  }

  // ---- crash damage (2026-11-21). The rules are in damage.js; this draws them.

  // A hit's jolt on the body: a damped spring on pitch, roll and a small lift, added on top
  // of the road's tilt (the physics has no pitch or roll of its own).
  stepJolt(dt) {
    const j = this.jolt;
    if (j[0] === 0 && j[1] === 0 && j[2] === 0 && j[3] === 0 && j[4] === 0 && j[5] === 0) return;
    const h = Math.min(dt, 1 / 30);
    for (let i = 0; i < 3; i++) {
      const k = i === 2 ? 90 : 70, c = i === 2 ? 11 : 8.5;
      j[i + 3] += (-k * j[i] - c * j[i + 3]) * h;
      j[i] += j[i + 3] * h;
      if (Math.abs(j[i]) < 1e-4 && Math.abs(j[i + 3]) < 1e-3) { j[i] = 0; j[i + 3] = 0; }
    }
    this.tilt.rotation.x += j[0];
    this.tilt.rotation.z += j[1];
    this.tilt.position.y = Math.max(0, j[2]);
  }

  // Bring the drawn car in line with vehicle.damage (damage.js): drain its events into
  // dents, broken lamps and parts that come off (thrown as debris through fx, the Effects),
  // and craze the glass. pose: where the car is drawn (x, y, z, vx, vz, yaw: the oval's world
  // pose or the vehicle itself). A reset of the damage (a repair) repairs the body too.
  syncDamage(vehicle, fx, pose) {
    const d = vehicle && vehicle.damage;
    if (!d) return;
    if (d.resets !== this.dmgResets) { if (this.dmgResets !== -1) this.repair(); this.dmgResets = d.resets; }
    if (!d.events.length) return;
    const L = this.dims ? this.dims.length : vehicle.length, W = vehicle.width;
    for (const e of d.events) {
      if (e.type === 'hit') {
        const a = e.amount;
        const x = Math.max(-W / 2, Math.min(W / 2, e.px)), z = Math.max(-L / 2, Math.min(L / 2, e.pz));
        const depth = Math.min(e.swipe ? 0.1 : 0.46, (e.swipe ? 0.015 : 0.04) + a * (e.swipe ? 0.14 : 0.44));
        const radius = e.swipe ? 1.2 : 1.3 + Math.min(1, a * 1.2);
        // (thrown about, it lands on any part of itself: e.soft, with the height and the way up or down it was pushed)
        const list = e.soft ? [{ p: { x, y: e.py, z }, dir: { x: e.nx, y: e.ny * 3, z: e.nz }, radius: radius * 0.8, depth: depth * 0.5 }]
          : [{ p: { x, y: 0.55, z }, dir: { x: e.nx, y: a > 0.4 ? -0.4 : 0, z: e.nz }, radius, depth }];
        // the panel above folds: a bonnet or a boot lid tents up, a door's top edge is pushed in
        if (a > 0.25 && !e.swipe && !e.soft) {
          const endOn = Math.abs(e.nz) > Math.abs(e.nx);
          list.push({ p: { x: x * 0.5, y: 0.95, z: z * 0.72 }, dir: endOn ? { x: e.nx * 0.3, y: 2.2, z: e.nz * 0.4 } : { x: e.nx * 0.7, y: -0.6, z: 0 }, radius: radius * 0.75, depth: depth * (endOn ? 0.45 : 0.5) });
        }
        this.dents(list);
        // the jolt: nose-on hits pitch the body, side hits roll it, hard ones lift it
        if (!e.swipe && !e.soft) {
          const j = this.jolt, k = Math.min(1, a * 1.6);
          j[3] += -e.nz * 1.1 * k; j[4] += e.nx * 1.3 * k; j[5] += a > 0.25 ? 1.6 * k : 0;
        }
      } else if (e.type === 'lamp') this.breakLamp(e.id);
      else if (e.type === 'part') this.detach(e, vehicle, fx, pose);
    }
    d.events.length = 0;
    this.crackGlass(d.glass);
    this.updateShadowBody();
  }

  // A corner's lamp out: lamp_fl, lamp_fr, lamp_rl, lamp_rr (car space: +x left, +z front).
  breakLamp(id) {
    const sx = id[6] === 'l' ? 1 : -1, sz = id[5] === 'f' ? 1 : -1;
    for (const o of this.lampMeshes) {
      _m.copy(this.model.matrixWorld).invert().multiply(o.matrixWorld);
      const pos = o.geometry.attributes.position, br = o.geometry.attributes.hsBroken;
      let hit = false;
      for (let i = 0; i < pos.count; i++) {
        _v.fromBufferAttribute(pos, i).applyMatrix4(_m);
        if (_v.z * sz <= 0) continue;
        if (this.bike || _v.x * sx > -0.12) { br.array[i] = 1; hit = true; }
      }
      if (hit) br.needsUpdate = true;
    }
    if (sz > 0) this.headK = Math.max(0, this.headK - (this.bike ? 1 : 0.5));
    this.brokenSome = true;
  }

  // Squash the vertices of a part out of the meshes that carry it: test(v) on each vertex in
  // car space returns false to keep it, or true to move it (to `to(v)`, in place). box: the
  // part's reach in car space [x0, y0, z0, x1, y1, z1]; meshes whose box misses it are skipped.
  collapse(names, test, to, box) {
    let any = false;
    for (const rec of this.allMeshes) {
      if (names && !names.includes(rec.name)) continue;
      const o = rec.mesh;
      _m.copy(this.model.matrixWorld).invert().multiply(o.matrixWorld);
      if (box) {
        if (!rec.box) {
          const g = o.geometry;
          if (!g.boundingBox) g.computeBoundingBox();
          const bb = g.boundingBox, r = rec.box = [1e9, 1e9, 1e9, -1e9, -1e9, -1e9];
          for (let k = 0; k < 8; k++) {
            _v.set(k & 1 ? bb.max.x : bb.min.x, k & 2 ? bb.max.y : bb.min.y, k & 4 ? bb.max.z : bb.min.z).applyMatrix4(_m);
            r[0] = Math.min(r[0], _v.x); r[1] = Math.min(r[1], _v.y); r[2] = Math.min(r[2], _v.z);
            r[3] = Math.max(r[3], _v.x); r[4] = Math.max(r[4], _v.y); r[5] = Math.max(r[5], _v.z);
          }
        }
        const r = rec.box;
        if (r[3] < box[0] || r[0] > box[3] || r[4] < box[1] || r[1] > box[4] || r[5] < box[2] || r[2] > box[5]) continue;
      }
      const inv = _m.clone().invert();
      let pos = o.geometry.attributes.position, touched = false;
      if (rec.def === undefined) rec.def = this.deformable.find((d) => d.mesh === o) || null;
      const local = rec.def && rec.def.local;      // a crumple zone's car-space copy: no matrix per vertex
      for (let i = 0; i < pos.count; i++) {
        if (local) _v.set(local[i * 3], local[i * 3 + 1], local[i * 3 + 2]);
        else _v.fromBufferAttribute(pos, i).applyMatrix4(_m);
        if (!test(_v)) continue;
        if (!touched) {
          touched = true;
          // the model's geometry is shared with the library: copy it before the first change
          const def = rec.def;
          if (def) def.dirty = true;
          else if (!rec.own) { rec.own = o.geometry; o.geometry = o.geometry.clone(); pos = o.geometry.attributes.position; }
        }
        to(_v);
        if (rec.def && rec.def.local) { const L = rec.def.local; L[i * 3] = _v.x; L[i * 3 + 1] = _v.y; L[i * 3 + 2] = _v.z; }
        _v.applyMatrix4(inv);
        pos.setXYZ(i, _v.x, _v.y, _v.z);
      }
      if (touched) { pos.needsUpdate = true; any = true; }
    }
    return any;
  }

  // A part comes off (damage.js 'part' event): squashed out of the body where it is a part of
  // the model of its own (mirrors, number plates), and thrown as a piece of debris.
  detach(e, vehicle, fx, pose) {
    const id = e.id, W = this.dims ? this.dims.width : vehicle.width + 0.16, L = this.dims ? this.dims.length : vehicle.length;
    if (id === 'mirror_l' || id === 'mirror_r') {
      // the manifest's width is the mirrors' tips; the body is 8 cm inside each
      const sx = id === 'mirror_l' ? 1 : -1, cut = W / 2 - 0.075;
      const bx = sx > 0 ? [W / 2 - 0.4, 0.6, -0.6, 9, 1.45, L * 0.42] : [-9, 0.6, -0.6, -W / 2 + 0.4, 1.45, L * 0.42];
      this.collapse(null, (v) => v.x * sx > cut && v.y > 0.6 && v.y < 1.45 && v.z > -0.6 && v.z < L * 0.42, (v) => { v.x = cut * sx; }, bx);
      this.collapse(['mirror'], (v) => v.x * sx > W / 2 - 0.4 && v.y > 0.6, (v) => { v.x = (W / 2 - 0.1) * sx; v.y = 0.9; v.z = L * 0.12; }, bx);
    } else if (id === 'plate_f' || id === 'plate_r') {
      const sz = id === 'plate_f' ? 1 : -1;
      this.collapse(['plate'], (v) => v.z * sz > 0, (v) => { v.set(0, 0.4, sz * (L / 2 - 0.3)); }, sz > 0 ? [-9, -9, 0, 9, 9, 9] : [-9, -9, -9, 9, 9, 0]);
    }
    this.brokenSome = true;
    if (!fx || !pose) return;
    const look = PART_LOOK[id];
    if (!look) return;
    const sin = Math.sin(pose.yaw), cos = Math.cos(pose.yaw);
    const x = pose.x + cos * e.px + sin * e.pz, z = pose.z - sin * e.px + cos * e.pz;
    // it leaves with the car's speed and a kick out of the side it was on
    const ox = e.px / (W / 2 + 0.01), oz = e.pz / (L / 2 + 0.01);
    const kx = cos * ox * 3 + sin * oz * 2.5, kz = -sin * ox * 3 + cos * oz * 2.5;
    if (look[1] === 'paint') _pc.copy(this.paint.color); else _pc.set(look[1]);
    const vx = (pose.vx || 0) * 0.85 + kx + (Math.random() - 0.5) * 2, vz = (pose.vz || 0) * 0.85 + kz + (Math.random() - 0.5) * 2;
    fx.part(look[0], x, pose.y + e.py, z, vx, 2.2 + Math.random() * 3, vz, _pc, pose.y, look[2] * (look[0] === 'bumper' ? Math.min(1.25, W / 1.8) : 1), pose.yaw);
  }

  // Crazed glass: paler, rougher and less see-through as the body around it is crushed.
  crackGlass(k) {
    k = Math.max(0, Math.min(1, k || 0));
    if (Math.abs(k - (this.glassK || 0)) < 0.01) return;
    this.glassK = k;
    const g0 = this.glass0;
    this.glass.color.copy(g0.color).lerp(_pc.set(0x8d969c), k * 0.55);
    this.glass.roughness = g0.roughness + k * 0.5;
    this.glass.opacity = g0.opacity + (0.9 - g0.opacity) * k;
  }

  repair() {
    this.damageLevel = 0;
    // parts and lamps back on, glass clear, the jolt settled
    for (const rec of this.allMeshes) if (rec.own) { rec.mesh.geometry.dispose(); rec.mesh.geometry = rec.own; rec.own = null; }
    if (this.brokenSome) for (const o of this.lampMeshes) { const b = o.geometry.attributes.hsBroken; b.array.fill(0); b.needsUpdate = true; }
    this.brokenSome = false; this.headK = 1;
    this.updateShadowBody();
    if (this.glass0) this.crackGlass(0);
    if (this.jolt) { this.jolt.fill(0); this.tilt.position.y = 0; }
    for (const d of this.deformable) {
      if (!d.dirty) continue;
      const pos = d.mesh.geometry.attributes.position;
      pos.array.set(d.original); pos.needsUpdate = true;
      const nor = d.mesh.geometry.attributes.normal;
      if (d.normal0 && nor) { nor.array.set(d.normal0); nor.needsUpdate = true; } else d.mesh.geometry.computeVertexNormals();
      if (d.bent) d.bent.fill(0);
      if (d.local) this.carSpace(d);
      d.dirty = false;
    }
  }

  dispose() {
    this.onDispose?.();
    if (this.fitted) this.fitted.dispose();
    this.shadowBody?.material.dispose();
    for (const d of this.deformable) d.mesh.geometry.dispose();
    if (this.blurMat) { this.blurMat.dispose(); for (const b of this.blurs) if (b) b.geometry.dispose(); }
    this.paint.dispose(); this.glass.dispose(); this.headMat.dispose(); this.tailMat.dispose(); this.lens.dispose(); this.signalMat.dispose();
  }
}

// ---------------------------------------------------------------- traffic

// Flatten a model into four geometries: paint (tinted per car), the lights,
// glass and lamp lenses (see-through, vertex alpha), and everything else with
// its material's colour baked into vertex colours and its metalness and
// roughness into `mr`, so chrome, rims, tyres and the dark cabin each shine
// as they should under one material.
// A model may carry pictures (the sourced traffic cars do: tools/models/traffic-pack.mjs).
// Then three of its classes keep their texture coordinates and are returned with
// their picture: `paint` (paintMap: the body's sheet, its alpha marking what is
// paint), `light_head` and `light_tail` (lamps, lampMap: one mesh, the attribute
// `lampHead` telling the two ends apart) and `wheel` (wheels, wheelMap).
function flatten(scene) {
  const paint = [], rest = [], glass = [], lights = [], cabin = [], lamps = [], wheels = [], cargo = [];
  let paintMap = null, lampMap = null, wheelMap = null;
  scene.updateMatrixWorld(true);
  scene.traverse((o) => {
    if (!o.isMesh || !o.geometry) return;
    const m = o.material || {}, name = m.name || '';
    const pictured = !!(m.map && o.geometry.attributes.uv) && (name === 'paint' || name === 'light_head' || name === 'light_tail' || name === 'wheel');
    let g = o.geometry.clone();
    for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal' && !(pictured && k === 'uv')) g.deleteAttribute(k);
    g.morphAttributes = {};
    if (g.index) g = g.toNonIndexed();
    if (!g.attributes.normal) g.computeVertexNormals();
    g.applyMatrix4(o.matrixWorld);
    if (pictured) {
      // a picture's own placement on the sheet (set when the file was packed) goes into the coordinates
      if (m.map.matrixAutoUpdate) m.map.updateMatrix();
      const uv = g.attributes.uv, e = m.map.matrix.elements;
      for (let i = 0; i < uv.count; i++) { const u = uv.getX(i), v = uv.getY(i); uv.setXY(i, e[0] * u + e[3] * v + e[6], e[1] * u + e[4] * v + e[7]); }
      const k = g.attributes.position.count;
      if (name === 'paint') { paint.push(g); paintMap = m.map; return; }
      if (name === 'wheel') { wheels.push(g); wheelMap = m.map; return; }
      g.setAttribute('lampHead', new THREE.BufferAttribute(new Float32Array(k).fill(name === 'light_head' ? 1 : 0), 1));
      lamps.push(g); lampMap = m.map;
      return;
    }
    if (name === 'paint') { paint.push(g); return; }
    if (name === 'cargo') { cargo.push(g); return; }      // a lorry's box: its livery is drawn by the shader (cargoShader)
    const n = g.attributes.position.count;
    if (name === 'glass' || name === 'lens') {
      // tinted glass over the cabin; a lens is a clear cover over its lamp
      const c = name === 'glass' ? [0.006, 0.009, 0.012, 0.72] : [0.86, 0.88, 0.9, 0.1];
      const colors = new Float32Array(n * 4);
      for (let i = 0; i < n; i++) colors.set(c, i * 4);
      g.setAttribute('color', new THREE.BufferAttribute(colors, 4));
      glass.push(g);
      return;
    }
    const col = name === 'light_head' ? _c.set(0xfff2d4) : name === 'light_tail' ? _c.set(0xff2a12)
      : name === 'sign_taxi' ? _c.set(0xffd23f) : name === 'light_signal' ? _c.set(0x6b3a06)
      : (m.color ? _c.copy(m.color) : _c.set(0x555555));
    const colors = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { colors[i * 3] = col.r; colors[i * 3 + 1] = col.g; colors[i * 3 + 2] = col.b; }
    g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    if (name === 'light_head' || name === 'light_tail' || name === 'sign_taxi') { lights.push(g); return; }
    // full metal reads black at night without a bright reflection: keep some diffuse
    const mr = new Float32Array(n * 2), met = Math.min(0.7, m.metalness ?? 0.25), rough = Math.max(0.12, m.roughness ?? 0.6);
    for (let i = 0; i < n; i++) { mr[i * 2] = met; mr[i * 2 + 1] = rough; }
    g.setAttribute('mr', new THREE.BufferAttribute(mr, 2));
    (name === 'interior' ? cabin : rest).push(g);
  });
  const merge = (list) => (list.length ? mergeGeometries(list, false) : null);
  const box = merge(cargo);
  if (box) {
    // the box's extent along the lorry and up, for laying out the livery
    box.computeBoundingBox();
    const b = box.boundingBox, n = box.attributes.position.count, a = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) a.set([b.min.z, b.max.z, b.min.y, b.max.y], i * 4);
    box.setAttribute('cargoBox', new THREE.BufferAttribute(a, 4));
  }
  return { paint: merge(paint), rest: merge(rest), glass: merge(glass), lights: merge(lights), cabin: merge(cabin),
    lamps: merge(lamps), wheels: merge(wheels), cargo: box, paintMap, lampMap, wheelMap };
}

// Lorry liveries. The boxes are plain white in the models and have no texture
// coordinates, so the side, rear and roof are told apart by the normal and laid
// out from the model-space position. Each lorry's livery follows from its own
// traffic colour (stable for the car's life): one of eight invented fleets, a
// name from LIVERY_NAMES on both sides (reading front to back on each), bands,
// red and white reflective tape along the foot of the sides and round the rear
// doors (lit by headlamps after dark), road dirt along the bottom, streaks from
// the roof rail. No real company is named.
const LIVERY_NAMES = [
  ['NORTHLINE FREIGHT', 'italic 800 104px "HS Barlow Condensed", sans-serif'],
  ['BLUEWATER CARGO', '900 92px "HS Overpass", sans-serif'],
  ['MERIDIAN HAULAGE', '700 106px "HS Barlow Condensed", sans-serif'],
  ['', ''],
  ['OAKRIDGE FOODS', '800 96px "HS Anybody", sans-serif'],
  ['VOLTA EXPRESS', 'italic 900 108px "HS Barlow Condensed", sans-serif'],
  ['GRANITE MOVERS', '800 92px "HS Overpass", sans-serif'],
  ['SWIFTCOLD', 'italic 900 104px "HS Anybody", sans-serif'],
];
let _livery = null;
function liveryTexture() {
  if (_livery) return _livery;
  const c = document.createElement('canvas'); c.width = 1024; c.height = 1024;
  const tex = new THREE.CanvasTexture(c);
  tex.anisotropy = 8;
  const draw = () => {
    const x = c.getContext('2d');
    x.clearRect(0, 0, 1024, 1024);
    x.fillStyle = '#fff'; x.textAlign = 'center'; x.textBaseline = 'middle';
    LIVERY_NAMES.forEach(([name, font], r) => {
      if (!name) return;
      x.font = font;
      const w = x.measureText(name).width, k = Math.min(1, 960 / Math.max(1, w));
      x.save(); x.translate(512, r * 128 + 66); x.scale(k, 1); x.fillText(name, 0, 0); x.restore();
    });
    tex.needsUpdate = true;
  };
  draw();
  if (typeof document !== 'undefined' && document.fonts) {
    Promise.all(LIVERY_NAMES.filter((l) => l[0]).map((l) => document.fonts.load(l[1], l[0]).catch(() => null))).then(draw);
  }
  _livery = tex;
  return tex;
}
const CARGO_V = `attribute vec4 cargoBox;
varying vec3 vCP, vCN;
varying vec4 vCB;
`;
const CARGO_F = `varying vec3 vCP, vCN;
varying vec4 vCB;
uniform sampler2D tLivery;
float hsTape = 0.0;
vec3 hsTapeCol = vec3( 0.0 );
`;
const CARGO_COLOR = `
	{
		vec3 P = vCP, N = normalize( vCN );
		float zmin = vCB.x, zmax = vCB.y, ymin = vCB.z, ymax = vCB.w;
		float H = ymax - ymin, L = zmax - zmin;
		float hy = clamp( ( P.y - ymin ) / H, 0.0, 1.0 );
#if defined( USE_INSTANCING_COLOR ) || defined( USE_COLOR )
		vec3 ic = vColor;
#else
		vec3 ic = vec3( 0.5 );
#endif
		float lv = floor( fract( sin( dot( ic, vec3( 12.9898, 78.233, 37.719 ) ) ) * 43758.5453 ) * 8.0 );
		vec3 body = vec3( 0.86, 0.86, 0.84 ), ink = vec3( 0.62, 0.05, 0.04 ), band = ink;
		float bands = 1.0, named = 1.0;
		if ( lv > 0.5 && lv < 1.5 ) { ink = vec3( 0.03, 0.17, 0.48 ); band = vec3( 0.05, 0.35, 0.7 ); bands = 2.0; }
		else if ( lv < 2.5 && lv > 1.5 ) { body = vec3( 0.04, 0.09, 0.26 ); ink = vec3( 0.9 ); band = vec3( 0.85, 0.6, 0.08 ); }
		else if ( lv < 3.5 && lv > 2.5 ) { named = 0.0; bands = 0.0; }
		else if ( lv < 4.5 && lv > 3.5 ) { body = vec3( 0.6, 0.62, 0.64 ); ink = vec3( 0.05, 0.3, 0.12 ); bands = 0.0; }
		else if ( lv < 5.5 && lv > 4.5 ) { body = vec3( 0.52, 0.05, 0.04 ); ink = vec3( 0.92 ); band = vec3( 0.92 ); bands = 2.0; }
		else if ( lv < 6.5 && lv > 5.5 ) { ink = vec3( 0.04 ); band = vec3( 0.85, 0.36, 0.03 ); }
		else if ( lv > 6.5 ) { ink = vec3( 0.05, 0.32, 0.62 ); band = vec3( 0.55, 0.78, 0.95 ); bands = 3.0; }
		vec3 col = body;
		float side = abs( N.x ) > 0.6 ? sign( N.x ) : 0.0;
		// the name, sampled outside any branch so its mip level stays steady
		float zc = ( zmin + zmax ) * 0.5, Wt = 0.74 * L, Ht = Wt / 8.0;
		if ( Ht > 0.36 * H ) { Ht = 0.36 * H; Wt = Ht * 8.0; }
		float u = 0.5 - ( side == 0.0 ? 1.0 : side ) * ( P.z - zc ) / Wt, v = ( P.y - ( ymin + 0.6 * H ) ) / Ht + 0.5;
		float ta = texture2D( tLivery, vec2( clamp( u, 0.0, 1.0 ), 1.0 - ( lv + 1.0 - clamp( v, 0.02, 0.98 ) ) / 8.0 ) ).a;
		if ( side != 0.0 ) {
			if ( bands > 0.5 && bands < 1.5 ) col = mix( col, band, step( 0.16, hy ) * step( hy, 0.24 ) );
			if ( bands > 1.5 && bands < 2.5 ) col = mix( col, band, max( step( 0.14, hy ) * step( hy, 0.17 ), step( 0.2, hy ) * step( hy, 0.225 ) ) );
			if ( bands > 2.5 ) col = mix( col, band, step( hy, 0.3 ) );
			col = mix( col, ink, ta * named * step( 0.0, u ) * step( u, 1.0 ) * step( 0.0, v ) * step( v, 1.0 ) );
			hsTape = step( 0.03, P.y - ymin ) * step( P.y - ymin, 0.085 );
			hsTapeCol = fract( P.z / 0.6 ) < 0.5 ? vec3( 0.75, 0.04, 0.03 ) : vec3( 0.9 );
		} else if ( N.z < - 0.6 ) {
			float ax = abs( P.x ), hb = step( 0.16, P.y - ymin ) * step( P.y - ymin, 0.21 );
			float vb = step( 1.06, ax ) * step( ax, 1.11 ) * step( P.y - ymin, H - 0.15 );
			hsTape = max( hb, vb );
			hsTapeCol = fract( ( hb > 0.5 ? P.x : P.y ) / 0.6 ) < 0.5 ? vec3( 0.75, 0.04, 0.03 ) : vec3( 0.9 );
		}
		col = mix( col, hsTapeCol, hsTape );
		// road dirt thrown up along the foot, streaks from the roof rail, a grey roof
		float st = fract( sin( floor( P.z * 5.0 + P.x * 3.1 ) * 91.7 ) * 4375.5 );
		float grime = 0.22 * smoothstep( 0.32, 0.0, hy ) + 0.12 * st * smoothstep( 0.7, 1.0, hy ) * abs( side );
		if ( N.y > 0.6 ) grime = 0.3;
		grime *= 1.0 - 0.6 * hsTape;
		col = mix( col * ( 1.0 - grime ), col * ( 1.0 - grime ) * vec3( 1.0, 0.93, 0.84 ), smoothstep( 0.0, 0.25, grime ) );
		diffuseColor.rgb *= col;
	}
`;

// Street lamps the traffic shader lights cars with: the same lattice as the
// road's lamps in world.js (a head every 40 m on each side, the median row
// offset by 20 m, LAMP_REACH 7.2 m in from the centre line, the oncoming
// carriageway's centre line 25.9 m over), none under a tunnel roof.
const T_CABIN_FAR = 150;
const T_LAMPS = 20, LAMP_REACH = 7.2, LAMP_D2 = 25.9, LAMP_Y = 11.2 - 0.45;

// Light traffic receives that three.js lights cannot give it cheaply, added
// to every traffic material (paint, the rest, glass):
//  - the street lamps (uTLamp, world space; Lambert and GGX like the road's)
//  - a soft fill from the night sky and the city (uTFill)
//  - a reflection of the sky by direction (uTZen, uTHor), so paint and glass
//    read as glossy at night when the reflection map is nearly black
//  - a soft cap on what comes back (uCap), keeping the hue: a car right in the
//    player's headlamp is lit, not turned into a white bloom blob
const T_PARS_V = 'varying vec3 vTW;\n';
const T_PARS_F = `varying vec3 vTW;
uniform float uCap, uTSky, uTLampN;
uniform vec4 uTLamp[${T_LAMPS}];
uniform vec3 uTLampCol, uTFill, uTZen, uTHor;
`;
const T_LIGHT = `
{
  vec3 tN = inverseTransformDirection(normal, viewMatrix), tV = normalize(cameraPosition - vTW);
  // fill: from above, a little from the sides
  reflectedLight.indirectDiffuse += uTFill * (0.55 + 0.45 * tN.y) * BRDF_Lambert(material.diffuseColor);
  for (int i = 0; i < ${T_LAMPS}; i++) {
    if (float(i) >= uTLampN) break;
    vec3 off = uTLamp[i].xyz - vTW;
    float d2 = dot(off, off);
    if (d2 > 4900.0) continue;
    vec3 L = off * inversesqrt(d2);
    float nl = saturate(dot(tN, L));
    vec3 lc = uTLampCol * (210.0 / max(d2, 4.0)) * smoothstep(0.25, 0.65, L.y) * nl;
    reflectedLight.directDiffuse += lc * BRDF_Lambert(material.diffuseColor);
    reflectedLight.directSpecular += lc * BRDF_GGX(L, tV, tN, material);
  }
  vec3 R = reflect(-tV, tN);
  vec3 sky = mix(uTHor, uTZen, smoothstep(0.0, 0.7, sqrt(max(R.y, 0.0)))) * mix(0.2, 1.0, smoothstep(-0.1, 0.3, R.y));
  float fr = pow(1.0 - saturate(dot(tN, tV)), 5.0);
  vec3 F = material.specularColor + (vec3(material.specularF90) - material.specularColor) * fr;
#ifdef T_GLASS
  float tSky = max(uTSky, 0.45);
#else
  float tSky = uTSky;
#endif
  reflectedLight.indirectSpecular += sky * F * tSky * (1.0 - material.roughness) * (1.0 - material.roughness);
}
`;
// a soft knee: under half the cap nothing changes, above it the brightest
// channel rolls off toward the cap and the others keep their ratio to it
const T_CAP = `
{
  float tl = max(max(outgoingLight.r, outgoingLight.g), outgoingLight.b), k = 0.5 * uCap;
  if (tl > k) outgoingLight *= (k + k * (1.0 - exp(-(tl - k) / k))) / tl;
}
`;

export class TrafficRenderer {
  constructor(scene, library, types, perType = 22) {
    this.scene = scene;
    this.perType = perType;
    this.types = types;
    this.counts = new Uint16Array(types.length);
    this.fine = new Uint16Array(types.length);
    this.close = new Uint16Array(types.length);
    this.distant = new Uint16Array(types.length);
    this.distanceRange = Infinity;
    this.sets = [];
    // Clear-coated like the player's car, so traffic catches the sky and the lamps too.
    this.paintMat = new THREE.MeshPhysicalMaterial({ metalness: 0.5, roughness: 0.4, clearcoat: 0.9, clearcoatRoughness: 0.08 });
    this.restMat = new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0.25, roughness: 0.6 });
    // Glass and lamp lenses: see-through over the dark cabin and the lamps. What
    // the glass reflects sits on top at full strength, as on the player's car.
    this.glassMat = new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0, roughness: 0.05, transparent: true, depthWrite: false });
    this.lightMat = new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false });
    // Uniforms shared by the three lit materials (see T_LIGHT).
    this.cap = { value: 6 };
    this.u = {
      uCap: this.cap, uTSky: { value: 0 }, ...sharedLamps(),       // the lamps light the player's paint too
      uTFill: { value: new THREE.Color(0, 0, 0) },
      uTZen: { value: new THREE.Color(0, 0, 0) }, uTHor: { value: new THREE.Color(0, 0, 0) },
    };
    // kind: 'paint' | 'rest' | 'glass' | 'wheel'. A material with a picture
    // (USE_MAP) reads it as described at TrafficRenderer.pictured.
    const lit = (m, kind) => {
      const rest = kind === 'rest', glass = kind === 'glass';
      m.onBeforeCompile = (shader) => {
        Object.assign(shader.uniforms, this.u);
        let v = T_PARS_V + (rest ? 'attribute vec2 mr;\nvarying vec2 vMR;\n' : '') + shader.vertexShader;
        v = v.replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\n'
          + '\tvec4 tW = vec4(transformed, 1.0);\n#ifdef USE_INSTANCING\n\ttW = instanceMatrix * tW;\n#endif\n\tvTW = (modelMatrix * tW).xyz;\n'
          + (rest ? '\tvMR = mr;\n' : ''));
        let f = (glass ? '#define T_GLASS\n' : '') + T_PARS_F + (rest ? 'varying vec2 vMR;\n' : '') + shader.fragmentShader;
        if (rest) {
          f = f.replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\n\tmetalnessFactor = vMR.x;')
            .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\n\troughnessFactor = vMR.y;');
        }
        if (kind === 'paint') {
          // the sheet's alpha marks the paint: only there does the car's own colour go
          // on, and only there is the surface glossy lacquer; the rest (grille, bumpers,
          // trim, shut lines) stays as painted in the picture, matt
          f = f.replace('#include <map_fragment>', '#include <map_fragment>\n\tfloat hsMask = 1.0;\n#ifdef USE_MAP\n\thsMask = sampledDiffuseColor.a;\n\tdiffuseColor.a = 1.0;\n#endif')
            .replace('#include <color_fragment>', '#if defined( USE_MAP ) && defined( USE_COLOR )\n\tdiffuseColor.rgb *= mix( vec3( 1.0 ), vColor, hsMask );\n#else\n#include <color_fragment>\n#endif')
            .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\n\troughnessFactor = mix( 0.62, roughnessFactor, hsMask );')
            .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\n\tmetalnessFactor *= hsMask;')
            .replace('#include <lights_physical_fragment>', '#include <lights_physical_fragment>\n#ifdef USE_CLEARCOAT\n\tmaterial.clearcoat *= hsMask;\n#endif');
        }
        f = f.replace('#include <lights_fragment_end>', '#include <lights_fragment_end>\n' + T_LIGHT)
          .replace('#include <opaque_fragment>', T_CAP + '#include <opaque_fragment>'
            + (glass ? '\n\tgl_FragColor.a = clamp(gl_FragColor.a + dot(totalSpecular, vec3(0.2126, 0.7152, 0.0722)) * 1.4, 0.0, 1.0);' : ''));
        shader.vertexShader = v; shader.fragmentShader = f;
      };
      m.customProgramCacheKey = () => 'hs-traffic-' + kind;
      return m;
    };
    lit(this.paintMat, 'paint'); lit(this.restMat, 'rest'); lit(this.glassMat, 'glass');
    // Lorry boxes (see LIVERY_NAMES): lit like the rest, coloured by cargoShader.
    this.cargoMat = lit(new THREE.MeshStandardMaterial({ metalness: 0.1, roughness: 0.5 }), 'cargo');
    {
      const base = this.cargoMat.onBeforeCompile, tLivery = { value: liveryTexture() };
      this.cargoMat.onBeforeCompile = (shader) => {
        base(shader);
        shader.uniforms.tLivery = tLivery;
        shader.vertexShader = CARGO_V + shader.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n\tvCP = position; vCN = normal; vCB = cargoBox;');
        shader.fragmentShader = CARGO_F + shader.fragmentShader
          .replace('#include <color_fragment>', CARGO_COLOR)
          .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n\ttotalEmissiveRadiance += hsTapeCol * hsTape * uTSky * 1.2;');
      };
    }
    // Pictured models (see flatten): each gets materials of its own that carry
    // its pictures. They follow paintMat's reflection map and strength (nightLight).
    this.pictured = [];
    const paintWith = (map) => { const m = lit(new THREE.MeshPhysicalMaterial({ map, metalness: 0.5, roughness: 0.4, clearcoat: 0.9, clearcoatRoughness: 0.08 }), 'paint'); this.pictured.push([m, 1]); return m; };
    const wheelWith = (map) => { const m = lit(new THREE.MeshStandardMaterial({ map, metalness: 0.2, roughness: 0.6 }), 'wheel'); this.pictured.push([m, 0.6]); return m; };
    // Lamps from a picture. The lamp sheet has clear, amber and red lenses side by
    // side, so brightness is worked out per texel: the front lamps follow the hour
    // (lightMat's colour, set in update: about 0.9 by day, 4 at night); at the tail
    // the red lenses glow a little at night and flare when the car brakes (the
    // instance colour), the clear and amber ones stay as lit glass.
    const lampWith = (map) => {
      const m = new THREE.MeshBasicMaterial({ map, toneMapped: false });
      m.onBeforeCompile = (shader) => {
        shader.vertexShader = 'attribute float lampHead;\nvarying float vHsHead;\n' + shader.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n\tvHsHead = lampHead;');
        shader.fragmentShader = 'varying float vHsHead;\n' + shader.fragmentShader.replace('#include <color_fragment>', `
#if defined( USE_MAP ) && defined( USE_COLOR )
	{
		vec3 t = sampledDiffuseColor.rgb;
		float red = clamp( ( t.r - max( t.g, t.b ) ) * 4.0, 0.0, 1.0 );
		float hour = diffuse.r - 0.9;
		float brake = smoothstep( 0.6, 2.3, vColor.r );
		float kHead = 0.62 + hour * 0.55;
		float kTail = 0.62 + red * ( hour * 0.3 + brake * 2.4 );
		diffuseColor.rgb = t * mix( kTail, kHead, vHsHead );
	}
#else
#include <color_fragment>
#endif`);
      };
      m.customProgramCacheKey = () => 'hs-traffic-lamp';
      this.lampMats.push(m);
      return m;
    };
    this.lampMats = [];
    for (const t of types) {
      const g = flatten(library.scenes[t.model]);
      const make = (geo, mat, shadow) => {
        if (!geo) return null;
        const mesh = new THREE.InstancedMesh(geo, mat, perType);
        mesh.count = 0; mesh.frustumCulled = false; mesh.castShadow = shadow; mesh.receiveShadow = false;
        mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        scene.add(mesh);
        return mesh;
      };
      // the cabin (seats, dashboard, headliner) is only drawn close up: past
      // T_CABIN_FAR it is a few dark pixels behind tinted glass
      const set = { paint: make(g.paint, g.paintMap ? paintWith(g.paintMap) : this.paintMat, true), rest: make(g.rest, this.restMat, true), glass: make(g.glass, this.glassMat, false), lights: make(g.lights, this.lightMat, false),
        lamps: make(g.lamps, g.lampMap ? lampWith(g.lampMap) : this.lightMat, false), wheels: make(g.wheels, g.wheelMap ? wheelWith(g.wheelMap) : this.restMat, true), cabin: make(g.cabin, this.restMat, false),
        cargo: make(g.cargo, this.cargoMat, true) };
      if (set.cargo) { set.cargo.setColorAt(0, _c.set(0xffffff)); set.cargo.instanceColor.setUsage(THREE.DynamicDrawUsage); }
      if (set.glass) set.glass.renderOrder = 2;
      if (set.paint) { set.paint.setColorAt(0, _c.set(0xffffff)); set.paint.instanceColor.setUsage(THREE.DynamicDrawUsage); }
      if (set.lights) { set.lights.setColorAt(0, _c.set(0xffffff)); set.lights.instanceColor.setUsage(THREE.DynamicDrawUsage); }
      if (set.lamps) { set.lamps.setColorAt(0, _c.set(0xffffff)); set.lamps.instanceColor.setUsage(THREE.DynamicDrawUsage); }
      this.sets.push(set);
    }
    this.colors = TRAFFIC_COLORS.map((h) => new THREE.Color(h));
    // Lamps run dim and flare when a car brakes (or has been hit).
    this.lampDim = new THREE.Color(0.55, 0.55, 0.55); this.lampBright = new THREE.Color(2.4, 2.4, 2.4);
    this.scorch = new THREE.Color(0x26231f);      // the colour a wreck's paint fades toward

    // Turn signals: small amber blocks at the corners of a signalling car.
    const blinkGeo = new THREE.BoxGeometry(0.22, 0.14, 0.22);
    this.blinkers = new THREE.InstancedMesh(blinkGeo, new THREE.MeshBasicMaterial({ color: 0xffa200, toneMapped: false }), 128);
    this.blinkers.count = 0; this.blinkers.frustumCulled = false;
    this.blinkers.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    scene.add(this.blinkers);

    // Headlight pools on the road in front of each car at night.
    const poolTex = glowTexture();
    const poolGeo = new THREE.PlaneGeometry(1, 1); poolGeo.rotateX(-Math.PI / 2);
    this.poolMat = new THREE.MeshBasicMaterial({ map: poolTex, color: 0xfff0d0, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false });
    this.pools = new THREE.InstancedMesh(poolGeo, this.poolMat, 96);
    this.pools.count = 0; this.pools.frustumCulled = false; this.pools.renderOrder = 1;
    this.pools.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    scene.add(this.pools);
    // Contact shadows, one soft patch per car.
    this.blobs = new THREE.InstancedMesh(blobGeometry(), blobMaterial(), 96);
    this.blobs.count = 0; this.blobs.frustumCulled = false; this.blobs.renderOrder = 1;
    this.blobs.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    scene.add(this.blobs);
    this.clock = 0;
  }

  // The lamps, fill and sky the traffic shader adds (T_LIGHT), for this frame.
  // The road's own lamp colour and sky colours are used when the world has
  // them (world.js shares them with its materials); the oval has neither.
  // The reflection map of every lit traffic material (main.js applyEnv). Set before the loading
  // screen compiles the road, so these are not compiled once without it and again with it.
  setEnvMap(env) {
    for (const m of [this.paintMat, this.restMat, this.glassMat, this.cargoMat]) if (m && m.envMap !== env) { m.envMap = env; m.needsUpdate = true; }
    for (const [m] of this.pictured) if (m.envMap !== env) { m.envMap = env; m.needsUpdate = true; }
  }

  nightLight(road, night, focusZ) {
    const u = this.u, sh = road && road._shared;
    // the other materials follow the paint's reflection map (main.js sets that one)
    this.setEnvMap(this.paintMat.envMap);
    for (const [m, k] of this.pictured) m.envMapIntensity = this.paintMat.envMapIntensity * k;
    this.restMat.envMapIntensity = this.paintMat.envMapIntensity * 0.8;
    this.cargoMat.envMapIntensity = this.paintMat.envMapIntensity * 0.6;
    this.glassMat.envMapIntensity = this.paintMat.envMapIntensity * 1.4;
    if (sh && sh.uLamp) u.uTLampCol.value.copy(sh.uLamp.value);
    else u.uTLampCol.value.setRGB(1.5, 1.11, 0.66).multiplyScalar(THREE.MathUtils.smoothstep(night * 3, 0, 1));
    if (sh && sh.uSkyZen) { u.uTZen.value.copy(sh.uSkyZen.value); u.uTHor.value.copy(sh.uHzHor.value); }
    const lamp = u.uTLampCol.value, on = lamp.r > 0.002;
    const tunnel = !!(road && road.zoneAt && road.zoneAt(focusZ).tunnel);
    // fill: a little of the lamps' colour (light bounced off the road and the
    // walls) and of the sky; under a roof, the tunnel's own strip lights
    u.uTFill.value.copy(lamp).multiplyScalar(0.05).add(_c.copy(u.uTZen.value).multiplyScalar(0.6 * night));
    if (tunnel) u.uTFill.value.add(_c.setRGB(0.12, 0.1, 0.075));
    u.uTSky.value = 0.9 * night;
    let n = 0;
    if (on && road && road.centerX) {
      const z0 = Math.floor((focusZ - 60) / 20) * 20;
      for (let zl = z0; zl <= z0 + 160 && n < T_LAMPS - 1; zl += 20) {
        if (road.zoneAt && road.zoneAt(zl).tunnel) continue;
        const cx = road.centerX(zl), y = road.height(zl) + LAMP_Y, edge = ((zl % 40) + 40) % 40 === 0;
        u.uTLamp.value[n++].set(edge ? cx - LAMP_REACH : cx + LAMP_REACH, y, zl, 1);
        u.uTLamp.value[n++].set(edge ? cx + LAMP_D2 + LAMP_REACH : cx + LAMP_D2 - LAMP_REACH, y, zl, 1);
      }
    }
    u.uTLampN.value = n;
  }

  setQuality(q) {
    this.distanceRange = q === 'low' ? 85 : q === 'medium' ? 135 : Infinity;
    // The small probes spend their faces on the sky, pavement and buildings.
    // Layer 1 is already visible to the driving camera and excluded by the probe.
    const layer = q === 'high' ? 0 : CAR_LAYER;
    for (const set of this.sets) for (const mesh of Object.values(set)) if (mesh) mesh.layers.set(layer);
    for (const mesh of [this.blobs, this.blinkers, this.pools]) mesh.layers.set(layer);
    if (!Number.isFinite(this.distanceRange)) {
      for (const set of this.sets) if (set.distance) set.distance.visible = false;
      return;
    }
    if (this.distanceLoad) return;
    // Keep drawing the regular cars until the optional pack is ready.
    this.distanceLoad = modelLoader().loadAsync(ASSETS + 'traffic-distance.glb').then(({ scene }) => {
      scene.updateMatrixWorld(true);
      plainFloats(scene);
      const material = new THREE.MeshLambertMaterial({ vertexColors: true });
      material.onBeforeCompile = (shader) => {
        // Vertex alpha marks painted panels. Glass, wheels and trim keep their own colour.
        shader.vertexShader = shader.vertexShader.replace('#include <color_vertex>',
          'vColor = vec4(color.rgb * mix(vec3(1.0), instanceColor, color.a), 1.0);');
      };
      scene.traverse((node) => {
        if (!node.isMesh) return;
        const type = this.types.findIndex(t => t.model === node.name);
        if (type < 0) return;
        // Types with the same body (sedan, taxi) share one geometry in the file: scaling it
        // in place once per node made the second one over twice its size.
        const geometry = node.geometry.clone().applyMatrix4(node.matrixWorld);
        geometry.computeVertexNormals();
        const mesh = new THREE.InstancedMesh(geometry, material, this.perType);
        mesh.setColorAt(0, _c.set(0xffffff));
        mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
        mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        mesh.frustumCulled = false;
        mesh.layers.set(CAR_LAYER);
        mesh.count = 0;
        mesh.visible = false;
        this.sets[type].distance = mesh;
        this.scene.add(mesh);
      });
    }).catch(e => console.warn('[cars] distant traffic mesh unavailable', e));
  }

  setShadows(on) { for (const s of this.sets) { if (s.paint) s.paint.castShadow = on; if (s.rest) s.rest.castShadow = on; if (s.wheels) s.wheels.castShadow = on; if (s.cargo) s.cargo.castShadow = on; } }

  // camera (optional): cars well behind it are not drawn at all, and cars far
  // ahead are drawn as body and lamps only. At that range a car is a few pixels
  // wide; its wheels, glass and trim are most of its triangles and none of what
  // can be seen. farDetail: the distance (m) past which the detail is dropped.
  update(dt, cars, road, night, focusZ, camera, farDetail = 480) {
    this.clock += dt;
    const { counts, fine, close, distant } = this;
    counts.fill(0); fine.fill(0); close.fill(0); distant.fill(0);
    let cx = 0, cy = 0, cz = 0, fx = 0, fz = 0;
    if (camera) {
      const e = camera.matrixWorld.elements;
      cx = e[12]; cy = e[13]; cz = e[14]; fx = -e[8]; fz = -e[10];
      const fl = Math.hypot(fx, fz) || 1; fx /= fl; fz /= fl;
    }
    // Keep detailed cars longer with a zoom lens. Compare squared world distances.
    const range = camera ? this.distanceRange * camera.projectionMatrix.elements[5] / 1.66 : Infinity;
    const rangeSq = range * range;
    let blink = 0, pool = 0, blob = 0;
    const blinkOn = (this.clock % 0.7) < 0.36;
    this.lightMat.color.setScalar(0.9 + night * 3.2);      // past the bloom threshold after dark
    for (const m of this.lampMats) m.color.copy(this.lightMat.color);
    this.cap.value = 6 - 4.5 * Math.min(1, night * 1.6);
    this.nightLight(road, night, focusZ);
    this.poolMat.opacity = Math.max(0, night - 0.2) * 0.5;
    for (let i = 0; i < cars.length; i++) {
      const c = cars[i];
      const set = this.sets[c.type];
      const n = counts[c.type];
      if (!set || n >= this.perType) continue;
      const h = road.heading(c.z);
      const x = road.centerX(c.z) + c.lat;
      const y = road.height(c.z);
      let near = true, inside = true, useDistance = false;
      if (camera) {
        const dx = x - cx, dz = c.z - cz, along = dx * fx + dz * fz;
        if (along < -45 && cy - y < 60) continue;          // behind the lens (the helicopter looks down on all of them)
        const d2 = dx * dx + dz * dz + (cy - y) * (cy - y);
        if (c.state === 1 && dx * dx + dz * dz + (cy - y - (c.body ? c.body.y : 0)) ** 2 < (c.body ? 25 : 8)) continue;       // a wreck right at the lens, which it would fill
        near = d2 < farDetail * farDetail;
        inside = d2 < T_CABIN_FAR * T_CABIN_FAR;
        useDistance = !!set.distance && d2 > rangeSq;
      }
      const yaw = h + c.yaw;
      // A crashed car (traffic.js crushF / crushR / crushS, dmg): its crushed end pulled in
      // and dipped, the flanks pushed in, the paint scuffed and scorched toward grey.
      const dmg = c.dmg || 0;
      _e.set(-Math.atan(road.grade(c.z)) + (dmg > 0 ? 0.035 * (c.crushF - c.crushR) : 0), yaw, dmg > 0 ? 0.03 * c.crushS * (c.id % 2 ? 1 : -1) : 0);
      _q.setFromEuler(_e);
      _p.set(x, y, c.z);
      const B = c.body;
      if (B) {          // thrown by a hard crash (crash.js): its Wreck has the turn, in the road's space
        _e.set(-Math.atan(road.grade(c.z)), h, 0);
        _q.setFromEuler(_e).multiply(_q2.set(B.qx, B.qy, B.qz, B.qw));
        _v.set(0, -B.com, 0).applyQuaternion(_q);
        _p.set(x + _v.x, y + B.y + _v.y, c.z + _v.z);
      }
      let col = this.colors[c.color];
      if (dmg > 0) {
        const short = 0.13 * c.crushF + 0.11 * c.crushR, back = (0.13 * c.crushF - 0.11 * c.crushR) * c.length * 0.5;
        const sy = Math.sin(yaw), cy2 = Math.cos(yaw);
        if (B) _p.add(_v.set(0, 0, -back).applyQuaternion(_q)); else { _p.x -= sy * back; _p.z -= cy2 * back; }
        _v.set(1 - 0.06 * c.crushS, 1 - 0.05 * dmg, 1 - short);
        _m.compose(_p, _q, _v);
        col = _c.copy(col).lerp(this.scorch, 0.5 * dmg);
      } else _m.compose(_p, _q, _s);
      if (useDistance) {
        const index = distant[c.type]++;
        set.distance.setMatrixAt(index, _m);
        set.distance.setColorAt(index, col);
      } else if (set.paint) {
        const index = n - distant[c.type];
        set.paint.setMatrixAt(index, _m);
        set.paint.setColorAt(index, col);
      }
      if (set.cargo) { set.cargo.setMatrixAt(n, _m); set.cargo.setColorAt(n, col); }
      if (near && !useDistance) {
        if (set.rest) set.rest.setMatrixAt(fine[c.type], _m);
        if (set.glass) set.glass.setMatrixAt(fine[c.type], _m);
        if (set.wheels) set.wheels.setMatrixAt(fine[c.type], _m);
        fine[c.type]++;
      }
      if (inside && !useDistance && set.cabin) set.cabin.setMatrixAt(close[c.type]++, _m);
      if (set.lights) { set.lights.setMatrixAt(n, _m); set.lights.setColorAt(n, c.braking || c.state === 1 ? this.lampBright : this.lampDim); }
      if (set.lamps) { set.lamps.setMatrixAt(n, _m); set.lamps.setColorAt(n, c.braking || c.state === 1 ? this.lampBright : this.lampDim); }
      counts[c.type] = n + 1;
      if (blob < 96) {
        _p.set(x, y + 0.03, c.z);
        const flat = B ? Math.max(0, 1 - Math.max(0, B.y - B.com) / 2) : 1;      // (thrown: on the road under it, less of it as it leaves)
        if (B) _q.setFromEuler(_e.set(-Math.atan(road.grade(c.z)), yaw, 0));
        _v.set(c.width * 1.3 * flat, 1, c.length * 1.1 * flat);
        _m.compose(_p, _q, _v);
        this.blobs.setMatrixAt(blob++, _m);
        _p.set(x, y, c.z);
      }

      // the indicator it signals with, or both (hazard lights) once it has been hit (traffic.js knock)
      const hazard = c.state === 1 && !B;
      if ((hazard || (c.blink !== 0 && c.state === 0)) && blinkOn && blink < 124) {
        const sin = Math.sin(yaw), cos = Math.cos(yaw);
        for (const s of hazard ? [1, -1] : [c.blink]) {
          const sx = s * (c.width / 2 - 0.05);
          for (const fz of [c.length / 2 - 0.1, -c.length / 2 + 0.1]) {
            _p.set(x + cos * sx + sin * fz, y + 0.72, c.z - sin * sx + cos * fz);
            _m.compose(_p, _q, _s);
            this.blinkers.setMatrixAt(blink++, _m);
          }
        }
      }
      if (night > 0.2 && pool < 96 && Math.abs(c.z - focusZ) < 420 && !B) {
        const sin = Math.sin(yaw), cos = Math.cos(yaw), d = c.length / 2 + 9;
        _p.set(x + sin * d, y + 0.04, c.z + cos * d);
        _v.set(c.width * 2.6, 1, 22);
        _m.compose(_p, _q, _v);
        this.pools.setMatrixAt(pool++, _m);
      }
    }
    for (let t = 0; t < this.sets.length; t++) {
      const set = this.sets[t];
      if (set.distance) {
        set.distance.count = distant[t];
        set.distance.visible = distant[t] > 0;
        if (distant[t]) {
          set.distance.instanceMatrix.needsUpdate = true;
          set.distance.instanceColor.needsUpdate = true;
        }
      }
      for (const k of ['paint', 'rest', 'glass', 'lights', 'cabin', 'lamps', 'wheels', 'cargo']) {
        const mesh = set[k];
        if (!mesh) continue;
        mesh.count = k === 'cabin' ? close[t] : k === 'rest' || k === 'glass' || k === 'wheels' ? fine[t] : k === 'paint' ? counts[t] - distant[t] : counts[t];
        mesh.visible = mesh.count > 0;
        mesh.instanceMatrix.needsUpdate = true;
      }
      if (set.paint && set.paint.instanceColor) set.paint.instanceColor.needsUpdate = true;
      if (set.cargo && set.cargo.instanceColor) set.cargo.instanceColor.needsUpdate = true;
      if (set.lights && set.lights.instanceColor) set.lights.instanceColor.needsUpdate = true;
      if (set.lamps && set.lamps.instanceColor) set.lamps.instanceColor.needsUpdate = true;
    }
    this.blinkers.count = blink; this.blinkers.instanceMatrix.needsUpdate = true;
    this.pools.count = pool; this.pools.instanceMatrix.needsUpdate = true;
    this.blobs.count = blob; this.blobs.instanceMatrix.needsUpdate = true;
  }
}

function glowTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, 'rgba(255,255,255,1)'); grad.addColorStop(0.5, 'rgba(255,255,255,0.35)'); grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad; g.fillRect(0, 0, 64, 64);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// A soft-edged dark rectangle, shared by every car's contact shadow.
let _blobGeo = null, _blobMat = null;

// The look of a rim spinning fast: the spokes smeared into an even grey band
// between a bright hub and a bright lip, a little see-through so the brake
// disc and caliper still show. Drawn once, shared by every car.
let _blurTex = null;
function blurTexture() {
  if (_blurTex) return _blurTex;
  const S = 128, c = document.createElement('canvas'); c.width = c.height = S;
  const g = c.getContext('2d'), r = S / 2;
  const grad = g.createRadialGradient(r, r, 0, r, r, r);
  grad.addColorStop(0.0, 'rgba(176,180,186,1)');      // centre cap
  grad.addColorStop(0.15, 'rgba(150,154,160,1)');
  grad.addColorStop(0.19, 'rgba(90,92,96,0.97)');     // lug circle
  grad.addColorStop(0.27, 'rgba(160,164,170,0.9)');   // spokes smeared into a silver band, thinning outward
  grad.addColorStop(0.6, 'rgba(146,150,156,0.86)');
  grad.addColorStop(0.83, 'rgba(126,130,136,0.8)');
  grad.addColorStop(0.89, 'rgba(196,200,206,0.97)');  // the lip catches the light
  grad.addColorStop(0.97, 'rgba(140,144,150,0.92)');
  grad.addColorStop(1.0, 'rgba(140,144,150,0)');
  g.fillStyle = grad; g.fillRect(0, 0, S, S);
  // faint rings: what is left of the spokes' edges in a smear
  g.globalCompositeOperation = 'source-atop';
  for (let i = 0; i < 9; i++) {
    const rr = r * (0.3 + i * 0.06);
    g.strokeStyle = i % 2 ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.07)';
    g.lineWidth = 1.5; g.beginPath(); g.arc(r, r, rr, 0, Math.PI * 2); g.stroke();
  }
  g.globalCompositeOperation = 'source-over';
  _blurTex = new THREE.CanvasTexture(c);
  _blurTex.colorSpace = THREE.SRGBColorSpace;
  return _blurTex;
}

// A blur disc on the outer face of one wheel. side: +1 for a wheel on the car's
// left (+X), -1 on the right. Sized from the wheel's own geometry: the rim is
// taken as two thirds of the tire's radius.
const _wb = new THREE.Box3(), _wm = new THREE.Matrix4();
function wheelBlur(wheel, side, mat, known) {
  wheel.updateWorldMatrix(true, true);
  const inv = _wm.copy(wheel.matrixWorld).invert();
  const box = new THREE.Box3();
  wheel.traverse((o) => {
    if (!o.isMesh || !o.geometry) return;
    if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
    _wb.copy(o.geometry.boundingBox).applyMatrix4(_m.multiplyMatrices(inv, o.matrixWorld));
    box.union(_wb);
  });
  if (box.isEmpty()) return null;
  // On the axle (the node's own origin), just off the tire's outer face. The
  // size comes from the car's stated wheel radius where there is one: a wheel
  // node that carries more than the wheel (a hub, a brake line) has a box that
  // says nothing about the tire.
  const radius = known || Math.max(box.max.y - box.min.y, box.max.z - box.min.z) / 2;
  const disc = new THREE.Mesh(new THREE.CircleGeometry(radius * 0.68, 40), mat);
  disc.rotation.y = side > 0 ? Math.PI / 2 : -Math.PI / 2;
  const face = Math.min(side > 0 ? box.max.x : -box.min.x, radius * 0.62);
  disc.position.set(side * (face - 0.004), known ? 0 : (box.min.y + box.max.y) / 2, known ? 0 : (box.min.z + box.max.z) / 2);
  disc.renderOrder = 2; disc.visible = false; disc.castShadow = false;
  wheel.add(disc);
  return disc;
}
let _floorGeo = null, _floorMat = null;
function floorGeometry() { return _floorGeo || (_floorGeo = new THREE.BoxGeometry(1, 1, 1)); }
function floorMaterial() { return _floorMat || (_floorMat = new THREE.MeshStandardMaterial({ color: 0x141517, roughness: 0.95, metalness: 0 })); }
function blobGeometry() {
  if (!_blobGeo) { _blobGeo = new THREE.PlaneGeometry(1, 1); _blobGeo.rotateX(-Math.PI / 2); }
  return _blobGeo;
}
function blobMaterial() {
  if (_blobMat) return _blobMat;
  const c = document.createElement('canvas'); c.width = 64; c.height = 128;
  const g = c.getContext('2d');
  const img = g.createImageData(64, 128);
  for (let y = 0; y < 128; y++) for (let x = 0; x < 64; x++) {
    // Distance to the edge of a rounded rectangle, 0 at the border, 1 deep inside.
    const dx = Math.min(x, 63 - x) / 20, dy = Math.min(y, 127 - y) / 24;
    const a = Math.min(1, Math.min(dx, dy));
    const i = (y * 64 + x) * 4;
    img.data[i] = img.data[i + 1] = img.data[i + 2] = 0;
    img.data[i + 3] = Math.round(255 * 0.62 * a * a * (3 - 2 * a));
  }
  g.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  _blobMat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  return _blobMat;
}
