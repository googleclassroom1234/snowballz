// The cockpit view's extras for the player's car. The bar is Forza Horizon's cockpit
// camera: a dark cabin against a bright outside, sun patches through the glass, live
// mirrors, readable instruments with moving needles, the driver's hands on the wheel.
//
//  - Cabin light. A small depth map of the player's car alone, drawn from the sun
//    (1024 px over the car: about 5 mm a texel), shades everything of the car the
//    sun cannot reach through the glass: the roof over the seats, the pillars across
//    the dash, the dash over the footwell, the driver's arms on their legs. The main
//    shadow map is 8 cm a texel and the car does not receive it. Only in the cockpit
//    view, and none on low (the cabin then takes a flat shade).
//  - Cabin ambient. With the sun shut out, what lights the cabin is the sky's light that
//    came in through the glass and bounced off the trim: greyer than the sky (its blue
//    mostly taken out) and, to read in the dark against the outside, raised (uHsCkAmb).
//    The exposure meter (post.js, look.keepNear) counts the car's own pixels for little,
//    so the outside exposes as in the chase view and the cabin falls dark.
//  - Mirrors. One small view behind the car (a lens at the tail, looking back),
//    drawn every third frame on high and every fourth on medium; every 'mirror' face of
//    the model looks it up along its reflected ray off one flat normal per mirror, so the
//    rear-view mirror and both door mirrors show the road behind whatever their shape.
//    None on low: the mirrors keep their own material.
//  - Instruments. A face drawn by the game (canvas) over each car's own lit dials (or, for
//    a car without, the surface seen through the top of the rim), with needles, digits and
//    the gear drawn by a shader from the vehicle's speed, rpm and gear. Four styles:
//    classic, sport, digital, electric.
//  - Hands. The driver gives way (main.js) to first-person forearms and hands
//    (assets/cars/fp_arms.glb) laid on the wheel and posed to it by morph targets.
//  - Surface detail. In the cockpit view only: grain on leather, suede, soft-touch trim,
//    cloth and carbon, in each mesh's own frame (no UVs needed).
import * as THREE from 'three';
import { modelLoader } from './models.js';

const SUN_LAYER = 7;                 // the car's meshes that cast into the cabin light map
const SKIP = new Set(['glass', 'lens', 'light_head', 'light_tail', 'light_signal', 'plate']);
const CABIN = new Set(['seat', 'seat_accent', 'interior', 'interior_hi', 'headliner', 'carbon']);
const DRIVER = new Set(['driver', 'skin']);

const _v = new THREE.Vector3(), _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _G = new THREE.Matrix4(), _Hm = new THREE.Matrix4(), _Rm = new THREE.Matrix4(), _T1 = new THREE.Matrix4(), _B0 = new THREE.Matrix4(), _B1 = new THREE.Matrix4();
const _eye = new THREE.Vector3(), _eyeM = new THREE.Vector3(), _W = new THREE.Vector3(), _S = new THREE.Vector3(), _E = new THREE.Vector3(), _pn = new THREE.Vector3(), _pn0 = new THREE.Vector3(), _fd = new THREE.Vector3();
const _qa = new THREE.Quaternion(), _qb = new THREE.Quaternion(), _qc = new THREE.Quaternion(), _qd = new THREE.Quaternion(), _qf = new THREE.Quaternion(), _qh = new THREE.Quaternion();
function set(bone, p, q) { bone.position.copy(p); bone.quaternion.copy(q); }
const BIAS = new THREE.Matrix4().set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);

// ---------------------------------------------------------------- shader patch
const CK_V = `varying vec3 vHsCkW, vHsCkO;
`;
const CK_VW = `
	vHsCkW = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;
	vHsCkO = transformed * length( modelMatrix[ 0 ].xyz );     // (the mesh's own frame, in metres: detail that rides with the car)
`;
// Surface detail for the cabin's materials, seen from the driver's seat only: 1 leather (a
// pebbled grain), 2 suede or Alcantara (matte, a fine nap), 3 soft-touch trim (a fine grain
// in the sheen), 4 cloth (headlining, sleeves), 5 carbon (a 2 x 2 twill of 6 mm tows).
const GRAIN = { seat: 1, seat_accent: 2, interior: 3, interior_hi: 3, headliner: 4, driver: 4, carbon: 5 };
const CK_DETAIL = `
	#if HS_GRAIN > 0
	if ( uHsCkCut > 0.5 ) {
		vec3 q = vHsCkO;
	#if HS_GRAIN == 1
		float g = hsCkNoise( q * 260.0 ) * 0.6 + hsCkNoise( q * 85.0 ) * 0.4;
		diffuseColor.rgb *= 0.9 + 0.2 * g;
		roughnessFactor = clamp( roughnessFactor * ( 0.8 + 0.4 * g ), 0.0, 1.0 );
	#elif HS_GRAIN == 2
		diffuseColor.rgb *= 0.92 + 0.12 * hsCkNoise( q * 600.0 );
		roughnessFactor = max( roughnessFactor, 0.92 );
	#elif HS_GRAIN == 3
		roughnessFactor = clamp( roughnessFactor + ( hsCkNoise( q * 420.0 ) - 0.5 ) * 0.18, 0.0, 1.0 );
	#elif HS_GRAIN == 4
		diffuseColor.rgb *= 0.93 + 0.1 * hsCkNoise( q * 520.0 );
		roughnessFactor = max( roughnessFactor, 0.9 );
	#else
		vec2 t = vec2( q.x + q.z, q.y - q.z ) * 160.0;
		float cell = mod( floor( t.x ) + floor( t.y ), 2.0 );
		float along = cell > 0.5 ? fract( t.x ) : fract( t.y );
		diffuseColor.rgb *= mix( 0.72, 1.12, cell ) * ( 0.9 + 0.1 * sin( along * 6.2832 ) );
		roughnessFactor = mix( roughnessFactor, 0.28, 0.6 );
	#endif
	}
	#endif
`;
const CK_F = `varying vec3 vHsCkW, vHsCkO;
uniform float uHsCk, uHsCkAmb, uHsCkCut;
uniform vec3 uHsCkSunDir, uHsCkEye, uHsCkFill, uHsCkFillDir;
uniform sampler2D tHsCkSun;
uniform mat4 uHsCkSunM;
uniform vec2 uHsCkSunPx;
float hsCkHash( vec3 p ) { p = fract( p * 0.3183099 + 0.1 ); p *= 17.0; return fract( p.x * p.y * p.z * ( p.x + p.y + p.z ) ); }
float hsCkNoise( vec3 x ) {
	vec3 i = floor( x ), f = fract( x ); f = f * f * ( 3.0 - 2.0 * f );
	return mix( mix( mix( hsCkHash( i ), hsCkHash( i + vec3( 1, 0, 0 ) ), f.x ), mix( hsCkHash( i + vec3( 0, 1, 0 ) ), hsCkHash( i + vec3( 1, 1, 0 ) ), f.x ), f.y ),
		mix( mix( hsCkHash( i + vec3( 0, 0, 1 ) ), hsCkHash( i + vec3( 1, 0, 1 ) ), f.x ), mix( hsCkHash( i + vec3( 0, 1, 1 ) ), hsCkHash( i + vec3( 1, 1, 1 ) ), f.x ), f.y ), f.z );
}
// 0 where the car itself keeps the sun off this point, 1 in the sun (2 x 2 taps)
float hsCkSunVis() {
	if ( uHsCk < 0.5 ) return 1.0;
	vec4 p = uHsCkSunM * vec4( vHsCkW + uHsCkSunDir * 0.015, 1.0 );
	if ( p.x <= 0.0 || p.x >= 1.0 || p.y <= 0.0 || p.y >= 1.0 || p.z >= 1.0 ) return 1.0;
	float z = p.z - 0.0008, s = 0.0;
	for ( int j = 0; j < 2; j ++ ) for ( int i = 0; i < 2; i ++ )
		s += step( z, texture2D( tHsCkSun, p.xy + ( vec2( float( i ), float( j ) ) - 0.5 ) * uHsCkSunPx * 1.5 ).r );
	return s * 0.25;
}
`;

function patchShader(shader, U, flags) {
  Object.assign(shader.uniforms, U);
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', '#include <common>\n' + CK_V)
    .replace('#include <project_vertex>', '#include <project_vertex>' + CK_VW);
  let f = shader.fragmentShader.replace('#include <common>', '#define HS_GRAIN ' + (flags.grain || 0) + '\n#include <common>\n' + CK_F);
  if (flags.grain) f = f.replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>' + CK_DETAIL);
  if (flags.cut) {
    // the driver's head, neck and shoulders round the camera
    f = f.replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
	if ( uHsCkCut > 0.5 && distance( vHsCkW, uHsCkEye ) < 0.27 ) discard;`);
  }
  const a = 'getDirectionalLightInfo( directionalLight, directLight );';
  let begin = THREE.ShaderChunk.lights_fragment_begin.replace(a, a + '\n\t\tdirectLight.color *= hsCkSun;');
  if (flags.skin) {
    // skin: light bleeds a little past the terminator, reddened (a cheap stand-in for scattering under the skin)
    const at = begin.indexOf('RE_Direct(', begin.indexOf(a));
    begin = begin.slice(0, at) + `{ float hsNl = dot( geometryNormal, directLight.direction );
			hsCkWrap += directLight.color * ( max( 0.0, ( hsNl + 0.5 ) / 1.5 ) - max( 0.0, hsNl ) ); }
		` + begin.slice(at);
  }
  f = f.replace('#include <lights_fragment_begin>', 'float hsCkSun = hsCkSunVis();\nvec3 hsCkWrap = vec3( 0.0 );\n' + begin);
  if (flags.cabin) {
    // the sky reaches the cabin only through the windows
    f = f.replace('#include <lights_fragment_end>', `{
		float hsK = mix( 1.0, uHsCkAmb, uHsCk );
	#if defined( RE_IndirectDiffuse )
		// (and what light there is has bounced off the trim: less of the sky's blue)
		irradiance = mix( irradiance, vec3( dot( irradiance, vec3( 0.3, 0.59, 0.11 ) ) ), 0.8 * uHsCk ) * hsK;
		iblIrradiance = mix( iblIrradiance, vec3( dot( iblIrradiance, vec3( 0.3, 0.59, 0.11 ) ) ), 0.8 * uHsCk ) * hsK;
	#endif
	#if defined( RE_IndirectSpecular )
		radiance *= mix( 1.0, uHsCkAmb * 1.2, uHsCk );
	#endif
	}
	#include <lights_fragment_end>`);
  }
  if (flags.arms) {
    // the driver's arms: at night the instruments and the dash's glow light them from in front and below
    f = f.replace('#include <lights_fragment_end>', `#if defined( RE_IndirectDiffuse )
		irradiance += uHsCkFill * ( 0.35 + 0.65 * max( 0.0, dot( normal, uHsCkFillDir ) ) );
	#endif
	#include <lights_fragment_end>`);
  }
  if (flags.skin) {
    f = f.replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
	reflectedLight.directDiffuse += hsCkWrap * vec3( 0.9, 0.42, 0.3 ) * BRDF_Lambert( material.diffuseColor );`);
  }
  shader.fragmentShader = f;
}

function wrapMaterial(m, U, flags) {
  if (m.userData.hsCk) return;
  m.userData.hsCk = true;
  const prev = m.onBeforeCompile, own = Object.prototype.hasOwnProperty.call(m, 'customProgramCacheKey');
  const prevKey = m.customProgramCacheKey;
  const tag = '|hs-ck' + (flags.cut ? 'c' : '') + (flags.cabin ? 'a' : '') + (flags.arms ? 'm' : '') + (flags.skin ? 's' : '') + (flags.grain || '');
  const base = own ? null : String(prev);
  m.onBeforeCompile = function (shader, renderer) {
    if (prev) prev.call(this, shader, renderer);
    patchShader(shader, U, flags);
  };
  m.customProgramCacheKey = function () { return (own ? prevKey.call(this) : base) + tag; };
  m.needsUpdate = true;
}

// ---------------------------------------------------------------- mirrors
// The ray from the eye to the glass is taken from modelViewMatrix (made on the CPU in double
// precision, so its translation is the small eye-to-mirror offset), turned back to world axes.
// Subtracting cameraPosition from the world position in the shader, as before, lost the ray
// to float32 rounding far down the highway (about 2 mm steps at 13 km): the reflection jumped
// a texel or more from pixel to pixel, and posts and edges behind showed as dark wavy lines.
const MIRROR_V = `attribute vec3 hsMirN;
varying vec3 vI, vN;
#include <common>
#include <logdepthbuf_pars_vertex>
void main() {
	vec4 mv = modelViewMatrix * vec4( position, 1.0 );
	vI = mv.xyz * mat3( viewMatrix );                     // eye to glass, world axes (transpose: view back to world)
	vN = mat3( modelMatrix ) * hsMirN;                    // (zero: not a mirror, see mirrorNormals)
	gl_Position = projectionMatrix * mv;
	#include <logdepthbuf_vertex>
}`;
const MIRROR_F = `varying vec3 vI, vN;
uniform sampler2D tRear;
uniform mat4 uRearView;
uniform vec2 uRearP;          // the rear lens: x and y scale of its projection
uniform float uGain;
#include <common>
#include <logdepthbuf_pars_fragment>
void main() {
	#include <logdepthbuf_fragment>
	// one flat face per mirror (see mirrorNormals: the glass in the models is not flat)
	if ( dot( vN, vN ) < 1e-12 ) { gl_FragColor = vec4( 0.0, 0.0, 0.0, 1.0 ); return; }
	vec3 n = normalize( vN );
	vec3 i = normalize( vI );
	if ( dot( n, i ) > 0.0 ) n = -n;
	vec3 r = reflect( i, n );
	vec3 d = mat3( uRearView ) * r;                // into the rear camera's frame (it looks down -z)
	// (aimed for the eye by aimMirrors: one degree of view in the glass is one in the picture.
	// Squeezing the height, as the mirrors did before they were aimed, magnified the rear
	// view about three times upward and left it soft.)
	vec3 col = vec3( 0.0 );
	if ( d.z < -0.05 ) {
		vec2 uv = vec2( d.x * uRearP.x, d.y * uRearP.y ) / -d.z * 0.5 + 0.5;
		vec2 e = smoothstep( vec2( 0.0 ), vec2( 0.06 ), uv ) * smoothstep( vec2( 0.0 ), vec2( 0.06 ), 1.0 - uv );
		col = texture2D( tRear, clamp( uv, 0.002, 0.998 ) ).rgb * mix( 0.35, 1.0, e.x * e.y );
	}
	// a mirror returns most of the light, a little dimmer and cooler than the scene
	gl_FragColor = vec4( col * uGain * vec3( 0.86, 0.89, 0.92 ), 1.0 );
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}`;

// ---------------------------------------------------------------- instruments
// Per car: the cluster's style and the speedometer's top mark (mph; km/h dials read 1.6x).
const STYLE = {
  kestrel: 'sport', marlow: 'sport', brawler: 'classic', vanta: 'sport', solace: 'digital', apex: 'digital',
  nordling: 'sport', drifter: 'classic', wren: 'classic', havoc: 'sport', pip: 'classic', jackal: 'classic',
  ironside: 'classic', serafina: 'sport', scorpia: 'digital', mote: 'ev', shiro: 'sport', ardent: 'sport',
  wisp: 'sport', halvard: 'digital', ampere: 'ev', raijin: 'digital', suzu: 'classic', vela: 'classic',
  kenji: 'classic', bramble: 'classic', zarya: 'classic', nyx: 'ev', arashi: 'digital', halcyon: 'digital',
  corvid: 'digital', skald: 'digital', zenith: 'ev', tempest: 'digital',
};
export function clusterStyle(id) { return STYLE[id] || 'sport'; }

// The dial's face: ticks and numbers, drawn once per car. The needles, the gear and the
// digital speed are the shader's (the bottom strip holds the digits it looks up).
function faceTexture(style, topMark, metric, redline) {
  const W = 1024, H = 640, c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d');
  const font = (px, w = 600) => `${w} ${px}px "Barlow Condensed", "Arial Narrow", Arial, sans-serif`;
  const classic = style === 'classic', screen = style === 'digital' || style === 'ev';
  const ink = classic ? '#1b1a17' : '#e9eef2';
  g.fillStyle = '#000'; g.fillRect(0, 0, W, H);
  const dial = (cx, cy, r, max, step, minor, label, red) => {
    // face
    const grad = g.createRadialGradient(cx, cy - r * 0.2, r * 0.1, cx, cy, r);
    if (classic) { grad.addColorStop(0, '#f1ece0'); grad.addColorStop(1, '#cfc8b6'); } else { grad.addColorStop(0, '#16191d'); grad.addColorStop(1, '#07080a'); }
    g.fillStyle = grad; g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); g.fill();
    // bezel
    g.lineWidth = r * 0.07; g.strokeStyle = classic ? '#9a9da2' : '#2b2f35'; g.beginPath(); g.arc(cx, cy, r * 0.965, 0, Math.PI * 2); g.stroke();
    const a0 = Math.PI * 0.75, a1 = Math.PI * 2.25;
    const at = (u) => a0 + (a1 - a0) * u;
    if (red) { g.lineWidth = r * 0.07; g.strokeStyle = '#d0201a'; g.beginPath(); g.arc(cx, cy, r * 0.84, at(red), at(1)); g.stroke(); }
    for (let x = 0; x <= max + 1e-6; x += minor) {
      const u = x / max, a = at(u), major = Math.abs(x / step - Math.round(x / step)) < 1e-6;
      const r0 = r * (major ? 0.74 : 0.8), r1 = r * 0.88;
      g.lineWidth = major ? r * 0.028 : r * 0.012; g.strokeStyle = red && u >= red ? '#e02a20' : ink;
      g.beginPath(); g.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0); g.lineTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1); g.stroke();
      if (major) {
        g.fillStyle = red && u >= red ? '#e02a20' : ink; g.font = font(r * 0.17); g.textAlign = 'center'; g.textBaseline = 'middle';
        g.fillText(String(Math.round(x)), cx + Math.cos(a) * r * 0.6, cy + Math.sin(a) * r * 0.6);
      }
    }
    g.fillStyle = classic ? '#4a463e' : '#8b949c'; g.font = font(r * 0.1, 500); g.textAlign = 'center';
    g.fillText(label, cx, cy + r * 0.36);
  };
  const unit = metric ? 'km/h' : 'mph';
  const top = metric ? Math.ceil(topMark * 1.609 / 20) * 20 : topMark;
  const sstep = top > 200 ? (metric ? 40 : 20) : 20, sminor = sstep / (top > 200 ? 4 : 2);
  if (!screen) {
    dial(256, 256, 236, 8, 1, 0.5, 'x1000 rpm', redline / 8);
    dial(768, 256, 236, top, sstep, sminor, unit, 0);
  } else {
    // a screen: a sweeping rev arc on the left, the speed in the middle, a strip of status
    const glass = g.createLinearGradient(0, 0, 0, 512);
    glass.addColorStop(0, '#0b1016'); glass.addColorStop(1, '#05070a');
    g.fillStyle = glass; g.fillRect(0, 0, W, 512);
    const ev = style === 'ev';
    const accent = ev ? '#3fd6ff' : '#ff4a1c';
    g.lineWidth = 22; g.strokeStyle = '#1a222b';
    g.beginPath(); g.arc(300, 290, 210, Math.PI * 0.8, Math.PI * 2.2); g.stroke();
    if (!ev) for (let i = 0; i <= 8; i++) {
      const a = Math.PI * 0.8 + Math.PI * 1.4 * i / 8;
      g.fillStyle = i >= redline ? '#ff3a2a' : '#c9d3dc'; g.font = font(40); g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(String(i), 300 + Math.cos(a) * 160, 290 + Math.sin(a) * 160);
    } else {
      g.fillStyle = '#8fa3b3'; g.font = font(34, 500); g.textAlign = 'center'; g.fillText('POWER', 300, 400);
    }
    g.fillStyle = '#7d8a96'; g.font = font(40, 500); g.textAlign = 'center'; g.fillText(unit, 760, 340);
    g.strokeStyle = accent; g.lineWidth = 4; g.beginPath(); g.moveTo(600, 430); g.lineTo(920, 430); g.stroke();
    g.fillStyle = '#5c6873'; g.font = font(30, 500); g.fillText(ev ? 'RANGE 412 km' : 'SPORT', 760, 470);
  }
  // the digit strip the shader reads: 0-9, N, R, blank, at y 512..640
  g.fillStyle = '#000'; g.fillRect(0, 512, W, 128);
  g.fillStyle = '#fff'; g.font = font(92, 600); g.textAlign = 'center'; g.textBaseline = 'middle';
  const glyphs = '0123456789NR';
  for (let i = 0; i < glyphs.length; i++) g.fillText(glyphs[i], 64 * i + 32, 578);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter;
  return t;
}

const GAUGE_V = `varying vec2 vUv;
#include <common>
#include <logdepthbuf_pars_vertex>
void main() {
	vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
	#include <logdepthbuf_vertex>
}`;
const GAUGE_F = `varying vec2 vUv;
uniform sampler2D tFace;
uniform float uRpm, uSpeed, uGear, uLight, uScreen, uEv, uShade;
uniform vec3 uNeedle, uGlow;
#include <common>
#include <logdepthbuf_pars_fragment>
float seg( vec2 p, vec2 a, vec2 b, float w ) {
	vec2 pa = p - a, ba = b - a; float h = clamp( dot( pa, ba ) / dot( ba, ba ), 0.0, 1.0 );
	return 1.0 - smoothstep( w * 0.6, w, length( pa - ba * h ) );
}
// one glyph of the digit strip (index 0-9, 10 N, 11 R), cell coordinates 0..1 with y down
float glyph( float i, vec2 c ) {
	if ( c.x < 0.0 || c.x > 1.0 || c.y < 0.0 || c.y > 1.0 || i < 0.0 ) return 0.0;
	// (inset from the cell's edges, so the filtering never reaches a neighbour or the face)
	// (and cut at a threshold: seen small, the blurred levels of the texture would fill the cell with a haze)
	return smoothstep( 0.22, 0.6, texture2D( tFace, vec2( ( i + 0.1 + c.x * 0.8 ) * 64.0 / 1024.0, ( 0.92 - c.y * 0.84 ) * 128.0 / 640.0 ) ).r );
}
void main() {
	#include <logdepthbuf_fragment>
	vec2 px = vec2( vUv.x * 1024.0, ( 1.0 - vUv.y ) * 512.0 );          // face pixels, y down
	vec3 face = texture2D( tFace, vec2( vUv.x, 1.0 - ( 1.0 - vUv.y ) * 512.0 / 640.0 ) ).rgb;
	face = face * face;                                                  // sRGB-ish to linear
	vec3 col = face * mix( uShade, 1.0, uScreen );
	float lit = 0.0;
	if ( uScreen < 0.5 ) {
		// two needles: rpm on the left dial, speed on the right; 270 degrees from bottom left
		for ( int k = 0; k < 2; k ++ ) {
			vec2 c = k == 0 ? vec2( 256.0, 256.0 ) : vec2( 768.0, 256.0 );
			float u = k == 0 ? uRpm : uSpeed;
			float a = PI * 0.75 + PI * 1.5 * clamp( u, 0.0, 1.04 );
			vec2 tip = c + vec2( cos( a ), sin( a ) ) * 200.0, tail = c - vec2( cos( a ), sin( a ) ) * 36.0;
			float n = seg( px, tail, tip, 7.0 );
			col = mix( col, uNeedle * mix( 0.6, 1.0, uShade ), n );
			lit = max( lit, n );
			float hub = 1.0 - smoothstep( 20.0, 23.0, length( px - c ) );
			col = mix( col, vec3( 0.02 ), hub );
		}
		// the gear in a small window under the rev counter
		vec2 gc = ( px - vec2( 226.0, 352.0 ) ) / vec2( 60.0, 110.0 );
		float gl = glyph( uGear, gc );
		col = mix( col, uGlow * 1.5, gl ); lit = max( lit, gl );
	} else {
		// the rev arc fills from the left, the speed in big digits, the gear beside it
		vec2 d = px - vec2( 300.0, 290.0 );
		float ang = atan( d.y, d.x ); if ( ang < 0.0 ) ang += 2.0 * PI;
		float u = ( ang - PI * 0.8 ) / ( PI * 1.4 );
		float band = smoothstep( 222.0, 218.0, length( d ) ) * smoothstep( 198.0, 202.0, length( d ) );
		float on = band * step( 0.0, u ) * step( u, clamp( uRpm, 0.0, 1.0 ) );
		vec3 arc = mix( uGlow, vec3( 1.0, 0.18, 0.08 ), uEv > 0.5 ? 0.0 : smoothstep( 0.82, 0.9, u ) );
		col = mix( col, arc * 1.4, on ); lit = max( lit, on );
		float s = floor( uSpeed + 0.5 );
		float d0 = mod( s, 10.0 ), d1 = mod( floor( s / 10.0 ), 10.0 ), d2 = floor( s / 100.0 );
		vec2 q = ( px - vec2( 620.0, 160.0 ) ) / vec2( 96.0, 170.0 );
		float g = glyph( d2 > 0.0 ? d2 : -1.0, q ) + glyph( s >= 10.0 ? d1 : -1.0, q - vec2( 1.0, 0.0 ) ) + glyph( d0, q - vec2( 2.0, 0.0 ) );
		col = mix( col, vec3( 1.6 ), clamp( g, 0.0, 1.0 ) ); lit = max( lit, g );
		vec2 gq = ( px - vec2( 268.0, 240.0 ) ) / vec2( 64.0, 110.0 );
		float gg = glyph( uGear, gq );
		col = mix( col, vec3( 1.5 ), gg ); lit = max( lit, gg );
	}
	// backlight: a screen and the lit marks glow (more after dark); a classic face is lit by the cabin
	vec3 glow = uScreen > 0.5 ? col * uLight : col * uLight * ( lit + dot( face, vec3( 0.33 ) ) * 0.6 * ( 1.0 - uShade ) );
	gl_FragColor = vec4( col * ( uScreen > 0.5 ? 0.0 : 1.0 ) * uShade + glow, 1.0 );
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}`;

// ---------------------------------------------------------------- the arms
// tools/blender/fparms/build_fparms.py: skinned forearms and hands (Blender Studio's CC0 human
// base mesh) in the driver's frame (metres, origin at the eye, +X left, +Y up, +Z forward),
// holding a reference rim. Bones upper, fore, twist and hand a side, all children of the rig
// root; the rig's extras (hs_grips) hold the reference rim's grip frames (X out along the
// wheel's radius, Y up along the rim, Z = X x Y). Each frame the hands are carried rigidly round with
// the wheel at grips found on this car's own rim (yokes included); the elbows follow by IK.
const ARM_SIDES = ['L', 'R'];
const SHOULDER = new THREE.Vector3(0.19, -0.22, -0.07);       // the left shoulder joint from the eye (x mirrored for the right)
const ELBOW_POLE = new THREE.Vector3(0.9, -1, -0.25);         // the left elbow's way out and down
const REF_RHO = 0.02;                                         // the section radius the asset's fingers close round (morphs for 0.012 and 0.028)
const ARMS_FILL = 1.2;                                        // the arms' fill light at full night
let armsAsset = null, armsLoading = null;
function loadArms() {
  if (!armsLoading) {
    armsLoading = modelLoader().loadAsync(new URL('../assets/cars/fp_arms.glb', import.meta.url).href).then((gltf) => {
      const root = gltf.scene;
      root.updateMatrixWorld(true);
      const bones = {}, rest = {}, grips = {}, meshes = [];
      root.traverse((o) => {
        if (o.isBone) bones[o.name] = o;
        else if (o.isSkinnedMesh) meshes.push(o);
        if (o.userData && o.userData.hs_grips) {
          for (const [k, g] of Object.entries(o.userData.hs_grips)) {
            const r = new THREE.Vector3().fromArray(g.r), t = new THREE.Vector3().fromArray(g.t);
            grips[k] = new THREE.Matrix4().makeBasis(r, t, new THREE.Vector3().crossVectors(r, t)).setPosition(new THREE.Vector3().fromArray(g.o));
          }
        }
      });
      const rootInv = new THREE.Matrix4().copy(root.matrixWorld).invert();
      for (const [name, b] of Object.entries(bones)) rest[name] = new THREE.Matrix4().multiplyMatrices(rootInv, b.matrixWorld);
      const side = {};
      for (const s of ARM_SIDES) {
        const R = (n) => rest[n + '_' + s], P = (n) => new THREE.Vector3().setFromMatrixPosition(R(n));
        if (!R('upper') || !R('fore') || !R('twist') || !R('hand') || !grips[s]) return null;
        const S0 = P('upper'), E0 = P('fore'), M0 = P('twist'), W0 = P('hand');
        side[s] = {
          L1: S0.distanceTo(E0), L2: E0.distanceTo(W0), mid: E0.distanceTo(M0),
          // the hand's place on its grip frame
          H: new THREE.Matrix4().copy(grips[s]).invert().multiply(R('hand')),
          // each bone's rest rotation, and the arm's rest frames (its bend plane)
          q: Object.fromEntries(['upper', 'fore', 'twist', 'hand'].map((n) => [n, new THREE.Quaternion().setFromRotationMatrix(R(n))])),
          S0, E0, W0,
          bones: Object.fromEntries(['upper', 'fore', 'twist', 'hand'].map((n) => [n, bones[n + '_' + s]])),
        };
      }
      // renderOrder 1: drawn after the rest of the opaque scene. Drawn first (the default order puts
      // them early), they cost three times as much on 'low' (0.25 ms against 0.07 at DPR 2, M-series GPU).
      for (const m of meshes) { m.frustumCulled = false; m.castShadow = false; m.receiveShadow = false; m.renderOrder = 1; m.layers.set(1); m.layers.enable(SUN_LAYER); }
      return (armsAsset = { root, side, meshes });
    }, () => null);
  }
  return armsLoading;
}

// An orthonormal basis from a main direction f and a second direction k: (f, k', f x k') as a matrix.
const _fa = new THREE.Vector3(), _fb = new THREE.Vector3(), _fc = new THREE.Vector3();
function basis(out, f, k) {
  _fa.copy(f).normalize();
  _fb.copy(k).addScaledVector(_fa, -k.dot(_fa)).normalize();
  _fc.crossVectors(_fa, _fb);
  return out.makeBasis(_fa, _fb, _fc);
}
// Two-bone IK: the elbow between shoulder a and wrist c (lengths l1, l2), bent toward pole.
function ik2(out, a, c, l1, l2, pole) {
  const d = _fa.subVectors(c, a), L = Math.min(d.length(), (l1 + l2) * 0.999);
  d.normalize();
  const x = (l1 * l1 - l2 * l2 + L * L) / (2 * L), h = Math.sqrt(Math.max(0, l1 * l1 - x * x));
  const p = _fb.copy(pole).addScaledVector(d, -pole.dot(d)).normalize();
  return out.copy(a).addScaledVector(d, x).addScaledVector(p, h);
}

// Where the hands hold this car's wheel. In the rig's frame at the wheel's rest: the hub, the
// column axis and, a side, the grip frame (X out along the radius, Y up along the rim, Z = X x Y)
// on the middle of the rim's section. A full rim is held at GRIP_UP above level; a yoke or a
// rim cut away there is held at the nearest height where it has a grip. Also the section's
// radius, which picks the hands' grip morphs.
function findGrips(car, rigInv) {
  const sw = car.steeringWheel;
  if (!sw) return null;
  sw.updateWorldMatrix(true, true);
  const toRig = new THREE.Matrix4().multiplyMatrices(rigInv, sw.matrixWorld);
  // (the wheel as it would be at rest: undo its turn about its own +Z)
  toRig.multiply(new THREE.Matrix4().makeRotationZ(-(car.steeringTurn || 0)));
  const hub = new THREE.Vector3().setFromMatrixPosition(toRig);
  const axis = new THREE.Vector3(0, 0, 1).transformDirection(toRig);
  const up = new THREE.Vector3(0, 1, 0).addScaledVector(axis, -axis.y).normalize();
  const right = new THREE.Vector3(-1, 0, 0).addScaledVector(axis, axis.x);
  right.addScaledVector(up, -right.dot(up)).normalize();
  // every vertex of the wheel: angle round the column, distance out, depth along it
  const pts = [];
  const M = new THREE.Matrix4(), inv = new THREE.Matrix4().copy(sw.matrixWorld).invert();
  sw.traverse((o) => {
    if (!o.isMesh) return;
    M.multiplyMatrices(toRig, inv).multiply(o.matrixWorld);
    const a = o.geometry.attributes.position;
    for (let i = 0; i < a.count; i++) {
      _v.fromBufferAttribute(a, i).applyMatrix4(M).sub(hub);
      const z = _v.dot(axis), x = _v.dot(right), y = _v.dot(up);
      pts.push(Math.atan2(y, x), Math.hypot(x, y), z);
    }
  });
  const n = pts.length / 3;
  if (!n) return null;
  const rs = []; for (let i = 0; i < n; i++) rs.push(pts[i * 3 + 1]);
  rs.sort((p, q) => p - q);
  const R = rs[Math.floor(n * 0.995)];
  // the rim's section at angle phi (radians from the right, up positive): its middle and radius
  const section = (phi) => {
    let out = 0;
    for (let i = 0; i < n; i++) {
      let d = pts[i * 3] - phi; d = Math.atan2(Math.sin(d), Math.cos(d));
      if (Math.abs(d) < 0.07 && pts[i * 3 + 1] > out) out = pts[i * 3 + 1];
    }
    if (out < R * 0.72) return null;
    let z0 = 1e9, z1 = -1e9, r0 = 1e9, c = 0;
    for (let i = 0; i < n; i++) {
      let d = pts[i * 3] - phi; d = Math.atan2(Math.sin(d), Math.cos(d));
      const r = pts[i * 3 + 1];
      if (Math.abs(d) < 0.07 && r > out - 0.05) { z0 = Math.min(z0, pts[i * 3 + 2]); z1 = Math.max(z1, pts[i * 3 + 2]); r0 = Math.min(r0, r); c++; }
    }
    if (c < 6) return null;
    const rho = THREE.MathUtils.clamp(Math.min((z1 - z0) / 2, (out - r0) / 2 + 0.004), 0.011, 0.03);
    return { r: out - rho, z: (z0 + z1) / 2, rho };
  };
  const at = (phi, s) => {
    const p = new THREE.Vector3().addScaledVector(right, Math.cos(phi) * s.r).addScaledVector(up, Math.sin(phi) * s.r).addScaledVector(axis, s.z).add(hub);
    return p;
  };
  const out = { hub, axis, R, sides: {} };
  for (const side of ARM_SIDES) {
    const sgn = side === 'L' ? -1 : 1;        // the driver's left hand is on the car's left: -right
    let best = null;
    // (20 degrees above level, as the asset; else the nearest height with rim either side of the hand)
    for (const deg of [20, 12, 28, 4, 36, -4, -12, 44, -20, -28, -36, -44, -52, -60]) {
      const a = deg * Math.PI / 180, phi = sgn < 0 ? Math.PI - a : a;
      const s = section(phi);
      if (!s) continue;
      // and the rim must carry on either side of the hand (not a stub end)
      const d = 0.09, s0 = section(phi - d), s1 = section(phi + d);
      if (!s0 || !s1) continue;
      best = { phi, s, s0, s1, deg };
      break;
    }
    if (!best) continue;
    const { phi, s, s0, s1 } = best;
    const o = at(phi, s);
    // up along the rim, from its own shape (a yoke's grips run up and down)
    const T = new THREE.Vector3().subVectors(at(phi + 0.09, s1), at(phi - 0.09, s0)).multiplyScalar(sgn < 0 ? -1 : 1).normalize();
    const r = new THREE.Vector3().crossVectors(T, axis).normalize();
    if (r.dot(_v.subVectors(o, hub)) < 0) r.negate();
    T.copy(axis).cross(r).multiplyScalar(-1).normalize();             // (square to r and the column)
    if (T.dot(up) < 0) T.negate();
    const Z = new THREE.Vector3().crossVectors(r, T);
    out.sides[side] = { G: new THREE.Matrix4().makeBasis(r, T, Z).setPosition(o), deg: best.deg, rho: s.rho };
  }
  return out;
}

// Each mirror's glass as one flat face: the models' mirror surfaces are lumpy, and a
// reflection off them breaks up. The mirror mesh's triangles are grouped by side of the car
// (left door, the middle, right door); each group keeps its area-weighted middle (car frame),
// and aimMirrors writes the flat normal the shader reflects off as a vertex attribute.
// A connected piece bigger than any mirror glass (MIRROR_MAX_AREA: the Suzu 800's reflective
// band along the top of its windscreen is on the same material) is no mirror: it gets no
// normal, and the shader draws it dark, as it was.
const MIRROR_MAX_AREA = 0.05;        // square metres
function mirrorNormals(car, mesh) {
  const g = mesh.geometry;
  if (g.userData.hsMir) return g.userData.hsMir;
  const M = new THREE.Matrix4().multiplyMatrices(new THREE.Matrix4().copy(car.tilt.matrixWorld).invert(), mesh.matrixWorld);
  const pos = g.attributes.position, idx = g.index, tri = (idx ? idx.count : pos.count) / 3;
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), n = new THREE.Vector3(), e = new THREE.Vector3();
  const vi = (t, k) => (idx ? idx.getX(3 * t + k) : 3 * t + k);
  // connected pieces: vertices joined by triangles and by position (a piece's vertices are
  // split where its shading normals are)
  const root = new Int32Array(pos.count).map((_, i) => i);
  const find = (i) => { while (root[i] !== i) i = root[i] = root[root[i]]; return i; };
  const join = (i, j) => { i = find(i); j = find(j); if (i !== j) root[i] = j; };
  const at = new Map();
  for (let i = 0; i < pos.count; i++) {
    const key = Math.round(pos.getX(i) * 2000) + ',' + Math.round(pos.getY(i) * 2000) + ',' + Math.round(pos.getZ(i) * 2000);
    const j = at.get(key); if (j === undefined) at.set(key, i); else join(i, j);
  }
  for (let t = 0; t < tri; t++) { join(vi(t, 0), vi(t, 1)); join(vi(t, 0), vi(t, 2)); }
  const triArea = new Float32Array(tri), pieceArea = new Map();
  for (let t = 0; t < tri; t++) {
    a.fromBufferAttribute(pos, vi(t, 0)).applyMatrix4(M); b.fromBufferAttribute(pos, vi(t, 1)).applyMatrix4(M); c.fromBufferAttribute(pos, vi(t, 2)).applyMatrix4(M);
    triArea[t] = n.subVectors(b, a).cross(e.subVectors(c, a)).length() / 2;
    const r = find(vi(t, 0)); pieceArea.set(r, (pieceArea.get(r) || 0) + triArea[t]);
  }
  const mid = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()], area = [0, 0, 0];
  const side = new Uint8Array(pos.count).fill(3);              // 3: not a mirror
  const group = (x) => (x < -0.35 ? 0 : x > 0.35 ? 2 : 1);
  for (let t = 0; t < tri; t++) {
    if (pieceArea.get(find(vi(t, 0))) > MIRROR_MAX_AREA) continue;
    const i0 = vi(t, 0), i1 = vi(t, 1), i2 = vi(t, 2);
    a.fromBufferAttribute(pos, i0).applyMatrix4(M); b.fromBufferAttribute(pos, i1).applyMatrix4(M); c.fromBufferAttribute(pos, i2).applyMatrix4(M);
    const s = group((a.x + b.x + c.x) / 3);
    mid[s].addScaledVector(e.copy(a).add(b).add(c), triArea[t] / 3); area[s] += triArea[t];
    side[i0] = side[i1] = side[i2] = s;
  }
  const groups = mid.map((v, s) => area[s] > 0 ? { c: v.multiplyScalar(1 / area[s]) } : null);
  const toMesh = new THREE.Matrix3().getNormalMatrix(M).invert();   // car frame back to the mesh's
  g.setAttribute('hsMirN', new THREE.BufferAttribute(new Float32Array(pos.count * 3), 3));
  return (g.userData.hsMir = { groups, side, toMesh, eye: null, pieces: [...pieceArea.values()] });
}

// Aim each mirror for this eye (car frame), as a driver sets them: the middle of its
// reflection a touch under level, the rear-view mirror straight back down the car, each door
// mirror back along its own side, turned a little out. (The models' glass was set for other
// seats: up into the sky, and on many cars far out to the side, past the edge of the rear
// view.) Done again when the eye moves (looking back), not per frame.
const MIRROR_DIP = -0.016;           // radians: the reflected ray, under level (the horizon a little over the middle)
const MIRROR_OUT = 0.17;             // radians: a door mirror's reflected ray, out from straight back
// The rear view only has to cover what the aimed mirrors reflect: about 20 degrees either side
// of straight back and 7 up or down (every car with mirrors measured), with a margin for the head's lean.
// (It was 81 x 30 degrees in 512 x 160: a door mirror got some 60 texels across.)
const REAR_FOV = 16, REAR_ASPECT = 3.47;     // degrees tall; 52 degrees across
function aimMirrors(mesh, eye) {
  const info = mesh.geometry.userData.hsMir, attr = mesh.geometry.attributes.hsMirN;
  const local = info.groups.map((gr, s) => {
    if (!gr) return null;
    const i = _v.subVectors(gr.c, eye).normalize();
    const out = s === 1 ? 0 : Math.sign(gr.c.x) * MIRROR_OUT;
    const r = _v2.set(Math.sin(out) * Math.cos(MIRROR_DIP), Math.sin(MIRROR_DIP), -Math.cos(out) * Math.cos(MIRROR_DIP));
    return _v3.subVectors(i, r).normalize().applyMatrix3(info.toMesh).normalize().clone();
  });
  for (let k = 0; k < info.side.length; k++) { const l = local[info.side[k]]; if (l) l.toArray(attr.array, k * 3); }   // (side 3 stays 0)
  attr.needsUpdate = true;
  info.eye = eye.clone();
}

// ---------------------------------------------------------------- the rig
export class Cockpit {
  constructor(renderer) {
    this.renderer = renderer;
    this.car = null;
    this.active = false;
    this.quality = 'high';
    this.U = {
      uHsCk: { value: 0 }, uHsCkAmb: { value: 0.5 }, uHsCkCut: { value: 0 },
      uHsCkSunDir: { value: new THREE.Vector3(0, 1, 0) }, uHsCkEye: { value: new THREE.Vector3() },
      uHsCkFill: { value: new THREE.Vector3() }, uHsCkFillDir: { value: new THREE.Vector3(0, 0, 1) },
      tHsCkSun: { value: null }, uHsCkSunM: { value: new THREE.Matrix4() }, uHsCkSunPx: { value: new THREE.Vector2(1 / 1024, 1 / 1024) },
    };
    // the cabin light map
    this.sunCam = new THREE.OrthographicCamera(-3, 3, 3, -3, 0.1, 14);
    this.sunCam.layers.set(SUN_LAYER);
    this.sunMat = new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.DoubleSide });
    this.sunRT = null;
    // the mirrors' view behind the car
    this.rearHolder = new THREE.Object3D();
    this.rearHolder.isCubeCamera = true;        // (sky.js and world.js skip their per-camera work for it, as for the probe)
    this.rearCam = new THREE.PerspectiveCamera(REAR_FOV, REAR_ASPECT, 0.5, 200);
    this.rearCam.layers.set(0); this.rearCam.layers.enable(1);
    this.rearHolder.add(this.rearCam);
    this.rearRT = null;
    this.rearTick = 0;
    this.mirrorU = { tRear: { value: null }, uRearView: { value: new THREE.Matrix4() }, uRearP: { value: new THREE.Vector2(1, 1) }, uGain: { value: 1 } };
    this.mirrorMat = new THREE.ShaderMaterial({ uniforms: this.mirrorU, vertexShader: MIRROR_V, fragmentShader: MIRROR_F });
    this.mirrorMat.name = 'hs-mirror-live';
  }

  setQuality(q) {
    this.quality = q;
    const sun = q === 'low' ? 0 : q === 'medium' ? 512 : 1024;
    if (!sun) { if (this.sunRT) { this.sunRT.dispose(); this.sunRT = null; } }
    else if (!this.sunRT || this.sunRT.width !== sun) {
      if (this.sunRT) this.sunRT.dispose();
      this.sunRT = new THREE.WebGLRenderTarget(sun, sun, { depthBuffer: true });
      this.sunRT.depthTexture = new THREE.DepthTexture(sun, sun);
      this.sunRT.depthTexture.type = THREE.UnsignedIntType;
      this.sunRT.depthTexture.minFilter = this.sunRT.depthTexture.magFilter = THREE.NearestFilter;
      this.U.uHsCkSunPx.value.set(1 / sun, 1 / sun);
    }
    this.U.tHsCkSun.value = this.sunRT ? this.sunRT.depthTexture : null;
    const rw = q === 'high' ? 1024 : q === 'medium' ? 640 : 0;
    if (!rw) { if (this.rearRT) { this.rearRT.dispose(); this.rearRT = null; } }
    else if (!this.rearRT || this.rearRT.width !== rw) {
      if (this.rearRT) this.rearRT.dispose();
      this.rearRT = new THREE.WebGLRenderTarget(rw, Math.round(rw / REAR_ASPECT), { type: THREE.HalfFloatType, depthBuffer: true });
      this.rearTick = 0;
    }
    this.mirrorU.tRear.value = this.rearRT ? this.rearRT.texture : null;
  }

  // The player's car (a PlayerCar from cars.js), on each new model.
  attach(car, carId) {
    if (this.car === car) return;
    if (this.gauge) { this.gauge.removeFromParent(); this.gauge.geometry.dispose(); this.gauge.material.dispose(); this.gaugeU.tFace.value.dispose(); }
    if (this.arms) this.arms.removeFromParent();          // (one rig for every car; kept)
    this.car = car; this.carId = carId;
    this.mirrors = []; this.gauge = null; this.arms = null; this.found = false;
    this.active = false;                                   // (the next update switches the new car's parts on)
    if (!car || car.bike) return;
    const U = this.U, seen = new Set();
    car.model.traverse((o) => {
      if (!o.isMesh || !o.material) return;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      const name = mats[0].name || '';
      const isBlur = mats[0] === car.blurMat;
      if (!SKIP.has(name) && !isBlur && !name.startsWith('glow_')) o.layers.enable(SUN_LAYER);
      if (name === 'mirror') { car.group.updateMatrixWorld(true); mirrorNormals(car, o); this.mirrors.push({ mesh: o, own: o.material }); }
      for (const m of mats) {
        if (seen.has(m) || SKIP.has(m.name) || m === car.blurMat || (m.name || '').startsWith('glow_') || m.isShaderMaterial) continue;
        seen.add(m);
        wrapMaterial(m, U, { cut: DRIVER.has(m.name), cabin: CABIN.has(m.name) || DRIVER.has(m.name), grain: (m.isMeshStandardMaterial && GRAIN[m.name]) || 0 });
      }
    });
    if (car.steeringWheel) loadArms().then((asset) => { if (asset && this.car === car) this.addArms(car, asset); });
  }

  // The first-person arms on this car: one rig (a single player car at a time), put in the
  // car's frame at metre scale, with this car's grips found on its rim.
  addArms(car, asset) {
    const rig = asset.root;
    rig.removeFromParent();
    car.tilt.add(rig);
    rig.position.set(0, 0, 0); rig.quaternion.identity();
    car.tilt.updateWorldMatrix(true, false);
    rig.scale.setScalar(1 / car.tilt.matrixWorld.getMaxScaleOnAxis());
    rig.updateMatrixWorld(true);
    const grips = findGrips(car, new THREE.Matrix4().copy(rig.matrixWorld).invert());
    if (!grips || !grips.sides.L || !grips.sides.R) { rig.removeFromParent(); return; }
    for (const m of asset.meshes) {
      const mats = Array.isArray(m.material) ? m.material : [m.material];
      for (const mat of mats) wrapMaterial(mat, this.U, { cut: true, cabin: true, arms: true, skin: mat.name === 'fp_skin' });
    }
    // the fingers closed round this rim's section (morph targets for a thin and a thick one)
    const rho = (grips.sides.L.rho + grips.sides.R.rho) / 2;
    for (const m of asset.meshes) {
      const dict = m.morphTargetDictionary, w = m.morphTargetInfluences;
      if (!dict || !w) continue;
      if (dict.grip_thin !== undefined) w[dict.grip_thin] = THREE.MathUtils.clamp((REF_RHO - rho) / 0.008, 0, 1);
      if (dict.grip_thick !== undefined) w[dict.grip_thick] = THREE.MathUtils.clamp((rho - REF_RHO) / 0.008, 0, 1);
    }
    rig.visible = this.active;
    this.arms = rig; this.armsAsset = asset; this.grips = grips;
  }

  // Each hand rides on the wheel at its grip; the elbow follows by IK from a shoulder beside the eye.
  poseArms(camera) {
    const A = this.armsAsset, g = this.grips, car = this.car, rig = this.arms;
    rig.updateWorldMatrix(true, false);
    const inv = _m.copy(rig.matrixWorld).invert();
    const eye = camera.getWorldPosition(_eye).applyMatrix4(inv);
    const turn = _q.setFromAxisAngle(g.axis, car.steeringTurn || 0);
    for (const side of ARM_SIDES) {
      const d = A.side[side], gs = g.sides[side], k = side === 'L' ? 1 : -1;
      // the hand: the grip frame, turned with the wheel about its hub
      const G = _G.copy(gs.G);
      _Rm.makeRotationFromQuaternion(turn);
      G.premultiply(_T1.makeTranslation(-g.hub.x, -g.hub.y, -g.hub.z)).premultiply(_Rm).premultiply(_T1.makeTranslation(g.hub.x, g.hub.y, g.hub.z));
      const hand = _Hm.multiplyMatrices(G, d.H);
      const W = _W.setFromMatrixPosition(hand);
      _qh.setFromRotationMatrix(hand);
      // the shoulder: beside and under the eye, leaning in when the wheel is out of reach
      const S = _S.set(SHOULDER.x * k, SHOULDER.y, SHOULDER.z).add(eye);
      const reach = (d.L1 + d.L2) * 0.97, far = S.distanceTo(W);
      if (far > reach) S.addScaledVector(_v.subVectors(W, S).normalize(), far - reach);
      const E = ik2(_E, S, W, d.L1, d.L2, _v2.set(ELBOW_POLE.x * k, ELBOW_POLE.y, ELBOW_POLE.z));
      // the arm's bend plane, now and at rest
      const pn = _pn.subVectors(E, S).cross(_v.subVectors(W, E));
      if (pn.lengthSq() < 1e-10) pn.set(0, 1, 0);
      const pn0 = _pn0.subVectors(d.E0, d.S0).cross(_v.subVectors(d.W0, d.E0));
      // upper and fore: the rest frames (along the bone, the bend plane's normal) turned onto the new
      basis(_B1, _v.subVectors(E, S), pn); basis(_B0, _v2.subVectors(d.E0, d.S0), pn0);
      _qa.setFromRotationMatrix(_B1.multiply(_B0.transpose()));
      set(d.bones.upper, S, _qb.multiplyQuaternions(_qa, d.q.upper));
      const fd = _fd.subVectors(W, E).normalize();
      basis(_B1, fd, pn); basis(_B0, _v2.subVectors(d.W0, d.E0), pn0);
      const qf = _qf.setFromRotationMatrix(_B1.multiply(_B0.transpose()));
      set(d.bones.fore, E, _qb.multiplyQuaternions(qf, d.q.fore));
      // the twist bone takes half the hand's roll about the forearm
      const h = _v.copy(pn0).normalize().applyQuaternion(_qc.multiplyQuaternions(_qh, _qd.copy(d.q.hand).invert()));
      h.addScaledVector(fd, -h.dot(fd));
      const p1 = _v2.copy(pn0).normalize().applyQuaternion(qf);
      const tw = Math.atan2(fd.dot(_v3.crossVectors(p1, h)), p1.dot(h));
      _qa.setFromAxisAngle(fd, tw * 0.5).multiply(qf);
      set(d.bones.twist, _v.copy(E).addScaledVector(fd, d.mid), _qb.multiplyQuaternions(_qa, d.q.twist));
      set(d.bones.hand, W, _qh);
    }
  }

  // Once per frame before the main render. on: the cockpit camera is in use (not photo mode).
  // vehicle: speed (m/s), rpm 0..1, gear; sun: the DirectionalLight; night 0..1; metric: km/h dials.
  update(dt, on, camera, scene, vehicle, sun, night, metric) {
    const car = this.car;
    on = !!(on && car && !car.bike);
    if (on !== this.active) {
      this.active = on;
      for (const m of this.mirrors) m.mesh.material = on && this.rearRT ? this.mirrorMat : m.own;
      if (this.gauge) this.gauge.visible = on;
    }
    if (this.arms) { this.arms.visible = on; if (on) this.poseArms(camera); }
    const U = this.U;
    U.uHsCk.value = on && this.sunRT ? 1 : 0;
    U.uHsCkCut.value = on ? 1 : 0;
    if (!on) return;
    if (this.gauge && !!metric !== this.metric) {          // the units changed: a new face
      this.gauge.removeFromParent(); this.gauge.geometry.dispose(); this.gauge.material.dispose(); this.gaugeU.tFace.value.dispose();
      this.gauge = null; this.found = false;
    }
    if (!this.found) this.findParts(camera, metric, vehicle);
    camera.getWorldPosition(U.uHsCkEye.value);
    if (this.rearRT && this.mirrors.length) {
      const eyeL = car.tilt.worldToLocal(_eyeM.copy(U.uHsCkEye.value));
      for (const m of this.mirrors) {
        const info = m.mesh.geometry.userData.hsMir;
        if (!info.eye || info.eye.distanceToSquared(eyeL) > 0.0025) aimMirrors(m.mesh, eyeL);
      }
    }
    // cabin ambient: the share of the sky's light that gets in through the glass
    U.uHsCkAmb.value = 2.2;
    // the arms' fill after dark: the instruments' and the dash's glow, from in front of and under the hands
    U.uHsCkFill.value.set(0.62, 0.66, 0.75).multiplyScalar(ARMS_FILL * night);
    U.uHsCkFillDir.value.set(0, -0.45, 1).transformDirection(car.tilt.matrixWorld).transformDirection(camera.matrixWorldInverse);
    const r = this.renderer;
    if (this.sunRT && sun) this.drawSun(r, scene, sun);
    if (this.rearRT) {
      const every = this.quality === 'high' ? 3 : 4;
      if (this.rearTick++ % every === 0) this.drawRear(r, scene, vehicle);
    }
    if (this.gauge) this.updateGauge(vehicle, night);
  }

  drawSun(r, scene, sun) {
    const car = this.car, cam = this.sunCam;
    const L = (car.dims && car.dims.length) || 4.4;
    const half = L * 0.5 + 0.25;
    cam.left = -half; cam.right = half; cam.top = half; cam.bottom = -half; cam.near = 0.1; cam.far = 2 * half + 6;
    cam.updateProjectionMatrix();
    car.tilt.getWorldPosition(_v);
    _v.y += 0.7;
    _v2.copy(sun.position).sub(sun.target.position).normalize();
    this.U.uHsCkSunDir.value.copy(_v2);
    cam.position.copy(_v).addScaledVector(_v2, half + 3);
    cam.up.set(0, 1, 0); if (Math.abs(_v2.y) > 0.99) cam.up.set(0, 0, 1);
    cam.lookAt(_v);
    cam.updateMatrixWorld();
    this.U.uHsCkSunM.value.multiplyMatrices(BIAS, cam.projectionMatrix).multiply(cam.matrixWorldInverse);
    const prevT = r.getRenderTarget(), prevS = r.shadowMap.autoUpdate, prevO = scene.overrideMaterial, prevBg = scene.background, prevC = r.autoClear;
    r.shadowMap.autoUpdate = false; scene.overrideMaterial = this.sunMat; scene.background = null; r.autoClear = false;
    r.setRenderTarget(this.sunRT); r.clear(false, true, false);
    r.render(scene, cam);
    r.setRenderTarget(prevT); r.shadowMap.autoUpdate = prevS; scene.overrideMaterial = prevO; scene.background = prevBg; r.autoClear = prevC;
  }

  drawRear(r, scene) {
    const car = this.car, cam = this.rearCam;
    const d = car.dims || {}, L = d.length || 4.4, H = d.height || 1.3;
    // at the tail, a little above the roof, looking back down the road
    _v.set(0, H * 0.92, -L * 0.5 - 0.4);
    car.tilt.localToWorld(_v);
    cam.position.copy(_v);
    car.tilt.getWorldQuaternion(_q);
    cam.quaternion.copy(_q);              // the car faces +z; a camera looks down -z: so it looks back
    cam.updateMatrixWorld();
    this.mirrorU.uRearView.value.copy(cam.matrixWorldInverse);
    const ty = Math.tan(THREE.MathUtils.degToRad(cam.fov / 2));
    this.mirrorU.uRearP.value.set(1 / (ty * cam.aspect), 1 / ty);
    const prevT = r.getRenderTarget(), prevS = r.shadowMap.autoUpdate, prevC = r.autoClear;
    r.shadowMap.autoUpdate = false; r.autoClear = true;
    r.setRenderTarget(this.rearRT);
    r.render(scene, cam);
    r.setRenderTarget(prevT); r.shadowMap.autoUpdate = prevS; r.autoClear = prevC;
  }

  // Lay the instrument face on the cluster: over the model's own lit dials in front of the
  // driver, or else on the nearest surface facing him seen through the top of the rim.
  findParts(camera, metric, vehicle) {
    this.found = true;
    const car = this.car;
    if (!car.steeringWheel) return;
    car.group.updateMatrixWorld(true);
    const inv = _m.copy(car.tilt.matrixWorld).invert();
    const box = new THREE.Box3(), part = new THREE.Box3();
    car.steeringWheel.traverse((o) => { if (o.isMesh) { if (!o.geometry.boundingBox) o.geometry.computeBoundingBox(); box.union(part.copy(o.geometry.boundingBox).applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld))); } });
    if (box.isEmpty()) return;
    const eye = camera.getWorldPosition(new THREE.Vector3());
    const eyeL = car.tilt.worldToLocal(eye.clone());
    const hub = box.getCenter(new THREE.Vector3());
    const rimR = (box.max.x - box.min.x) / 2;
    const inWheel = (o) => { for (let p = o; p; p = p.parent) if (p === car.steeringWheel || p.name === 'driver') return true; return false; };
    // 1. The model's own lit cluster ('glow_dial' faces in front of the driver, facing him):
    //    the face goes over it, at its area-weighted middle, square to its mean normal.
    let centre = null, normal = null, width = 0;
    {
      const c = new THREE.Vector3(), n = new THREE.Vector3(), a = new THREE.Vector3(), b = new THREE.Vector3(), d = new THREE.Vector3();
      const sumC = new THREE.Vector3(), sumN = new THREE.Vector3(); let sumA = 0, x0 = 1e9, x1 = -1e9;
      car.model.traverse((o) => {
        if (!o.isMesh || o.material.name !== 'glow_dial' || inWheel(o)) return;
        const M = new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld), pos = o.geometry.attributes.position, idx = o.geometry.index;
        const tri = idx ? idx.count / 3 : pos.count / 3;
        for (let t = 0; t < tri; t++) {
          const i0 = idx ? idx.getX(t * 3) : t * 3, i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1, i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
          a.fromBufferAttribute(pos, i0).applyMatrix4(M); b.fromBufferAttribute(pos, i1).applyMatrix4(M); d.fromBufferAttribute(pos, i2).applyMatrix4(M);
          c.copy(a).add(b).add(d).multiplyScalar(1 / 3);
          n.subVectors(b, a).cross(_v.subVectors(d, a));
          const area = n.length() / 2; if (area < 1e-9) continue;
          n.normalize();
          // (in front of the driver and under the rim's top: a lit screen up on the dash is not the cluster)
          if (Math.abs(c.x - hub.x) > rimR * 0.9 || c.z < eyeL.z + 0.25 || c.y > box.max.y + 0.03) continue;
          _v.subVectors(eyeL, c).normalize();
          const f = n.dot(_v); if (Math.abs(f) < 0.3) continue;
          if (f < 0) n.negate();
          sumC.addScaledVector(c, area); sumN.addScaledVector(n, area); sumA += area; x0 = Math.min(x0, c.x); x1 = Math.max(x1, c.x);
        }
      });
      if (sumA > 0) { centre = sumC.multiplyScalar(1 / sumA); normal = sumN.normalize(); width = 2 * Math.max(x1 - hub.x, hub.x - x0) + 0.04; }
    }
    // 2. Otherwise a few rays from the eye through the top half of the rim: the nearest
    //    surface that faces the driver (not the hood over it, which faces up).
    if (!centre) {
      const solid = [];
      car.model.traverse((o) => { if (o.isMesh && !SKIP.has(o.material.name) && o.material.name !== 'mirror' && !inWheel(o)) solid.push(o); });
      const saved = solid.map((o) => o.material.side);
      for (const o of solid) o.material.side = THREE.DoubleSide;
      const ray = new THREE.Raycaster(); ray.layers.enableAll();          // (the player's car is on its own layer)
      let best = null;
      for (const dy of [0.02, 0.06, 0.1]) for (const dx of [-0.05, 0, 0.05]) {
        const t = car.tilt.localToWorld(new THREE.Vector3(hub.x + dx, hub.y + rimR * 0.2 + dy, hub.z + 0.04));
        ray.set(eye, t.sub(eye).normalize()); ray.near = 0.2; ray.far = 1.6;
        const h = ray.intersectObjects(solid, false)[0];
        if (!h || !h.face) continue;
        const nl = h.face.normal.clone().transformDirection(h.object.matrixWorld).transformDirection(inv);
        const toEye = car.tilt.worldToLocal(h.point.clone()).sub(eyeL).negate().normalize();
        if (nl.dot(toEye) < 0) nl.negate();
        if (nl.dot(toEye) < 0.55 || nl.y > 0.7) continue;
        if (!best || h.distance < best.d) best = { d: h.distance, p: car.tilt.worldToLocal(h.point.clone()), n: nl };
      }
      solid.forEach((o, i) => { o.material.side = saved[i]; });
      if (best) { centre = best.p; normal = best.n; width = rimR * 1.5; }
    }
    if (!centre) return;
    // centred on the column, whatever else the cluster's lit faces reach to
    centre.addScaledVector(_v.set(1, 0, 0), hub.x - centre.x);
    const style = clusterStyle(this.carId);
    // the speedometer's top mark: the car's top speed and a little more, in whole twenties
    const top = Math.max(100, Math.ceil(((vehicle && vehicle.topSpeed) || 70) * 2.23694 * 1.08 / 20) * 20);
    const face = faceTexture(style, top, !!metric, style === 'ev' ? 9 : 6.6);
    const U = {
      tFace: { value: face }, uRpm: { value: 0 }, uSpeed: { value: 0 }, uGear: { value: 1 }, uLight: { value: 0.5 },
      uScreen: { value: style === 'digital' || style === 'ev' ? 1 : 0 }, uEv: { value: style === 'ev' ? 1 : 0 },
      uShade: { value: 0.3 }, uNeedle: { value: new THREE.Color(style === 'classic' ? 0xf05a14 : 0xff3a1e) },
      uGlow: { value: new THREE.Color(style === 'ev' ? 0x3fd6ff : style === 'digital' ? 0xff6a2a : 0xffb060) },
    };
    const mat = new THREE.ShaderMaterial({ uniforms: U, vertexShader: GAUGE_V, fragmentShader: GAUGE_F });
    const w = THREE.MathUtils.clamp(width, 0.2, 0.34);
    // keep the face's top edge under the rim's top (the road shows over the wheel): slide it
    // down in its own plane where it would stick up
    const up = _v2.set(0, 1, 0).addScaledVector(normal, -normal.y).normalize();
    const over = centre.y + up.y * w / 4 - (box.max.y - 0.015);
    if (over > 0 && up.y > 0.2) centre.addScaledVector(up, -over / up.y);
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, w / 2), mat);
    mesh.name = 'hs-cluster';
    // in the car's frame: just proud of the cluster, square to it, upright
    mesh.position.copy(centre).addScaledVector(normal, 0.006);
    mesh.up.set(0, 1, 0);
    mesh.lookAt(_v.copy(centre).add(normal));       // (the plane faces +z; the car's frame is the parent's)
    mesh.layers.set(1);
    car.tilt.add(mesh);
    this.gauge = mesh; this.gaugeU = U; this.gaugeTop = metric ? Math.ceil(top * 1.609 / 20) * 20 : top; this.metric = !!metric;
  }

  updateGauge(v, night) {
    const U = this.gaugeU;
    const sp = Math.abs(v.speed || 0) * (this.metric ? 3.6 : 2.23694);
    U.uSpeed.value = U.uScreen.value > 0.5 ? sp : sp / this.gaugeTop;
    U.uRpm.value = U.uScreen.value > 0.5 ? (v.rpm || 0) : (v.rpm || 0) * 6.6 / 8 * 1.0;
    U.uGear.value = v.reversing ? 11 : Math.max(1, v.gear || 1);
    U.uLight.value = 0.35 + 0.55 * night;
    U.uShade.value = 0.25 * (1 - night) + 0.04;
  }

  dispose() {
    if (this.sunRT) this.sunRT.dispose();
    if (this.rearRT) this.rearRT.dispose();
    this.mirrorMat.dispose(); this.sunMat.dispose();
  }
}
