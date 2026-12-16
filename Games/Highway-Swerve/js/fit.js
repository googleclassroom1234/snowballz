// A car's fit drawn (2026-12-11; the rules and prices are in parts.js): the wheels, the livery,
// the underglow, the window tint and the ride height of one PlayerCar (cars.js setFit, which
// makes one of these the first time a car has anything to show). The plates are cars.js's own.
//  - Wheels: the rim meshes of assets/cars/rims.glb (tools/blender/rims.py), scaled into each of
//    the car's own tires; its own rims are hidden, and its brakes moved in clear of the spokes.
//  - Livery: drawn in the paint shader from where a pixel sits on the body (HS_LIV_F), since the
//    models carry no UVs. The define HS_LIV turns it on, so a car without one keeps its program.
//  - Underglow: a lit pool on the road, one additive quad under the car. No light: adding one to
//    the scene would rebuild every shader in it.
//  - Tint: the glass's own material numbers.
//  - Ride height: PlayerCar.ride, the node that carries the body, moves; the wheels are put back.
// The lights, the tires' sidewalls, the calipers, the camber, the banner and the siren are js/dress.js's
// (this.dress), which tags what it adds (userData.hsDress) so that the walks over the wheels here pass it by.
// The body kit (spoiler, bumpers, side skirts) is js/kit.js's (this.kit); a lowered car leaves its lowest piece
// KIT_CLEAR over the road.
import * as THREE from 'three';
import { modelLoader, plainFloats } from './models.js';
import { partOf, colorOf, slotOf } from './parts.js';
import { Dress } from './dress.js';
import { CarKit, KIT_SLOTS } from './kit.js';

const RIMS = new URL('../assets/cars/rims.glb', import.meta.url).href;
const RIM_R = 0.735, RIM_X = 0.36;         // the rim meshes' radius and the x of their lip
const LOWEST = Math.max(...slotOf('ride').items.map((i) => i.drop));
const KIT_CLEAR = 0.015;
const CLEARANCE = 0.04, LEAST = 0.02;      // metres: the body's height over the road however low it is; but it goes down this far even so
const BRAKES = ['brake_fl', 'brake_fr', 'brake_rl', 'brake_rr'];
const isTire = (name) => name === 'tire' || name === 'tire_wall';

const _m = new THREE.Matrix4(), _inv = new THREE.Matrix4(), _v = new THREE.Vector3(), _c = new THREE.Color();

// ---------------------------------------------------------------- the livery's shader
//
// p: metres from the middle of the painted body's box, in the model's frame (x across, y up, z to
// the nose). H: the box's half size. t runs 0 (tail) to 1 (nose), v 0 (top) to 1 (sills). g is
// the way round the body, in metres, from the middle of the roof: |x| plus how far down it is. It
// runs on over the edge of a roof or a bonnet and down the side with no seam, so a pattern in
// (z, g) wraps the car as one sheet of vinyl would. hsCut turns a distance (metres, negative
// inside) into cover, smoothed over a pixel.
export const HS_LIV_F = `#ifdef HS_LIV
#ifndef HS_PAT
varying vec3 vHsB, vHsBN;
uniform vec3 uHsBoxH;
#endif
uniform float uHsLiv;
uniform vec3 uHsLivC;
float hsLiv = 0.0;
float hsCut( float d, float px ) { return clamp( 0.5 - d / px, 0.0, 1.0 ); }
float hsBoxD( vec2 p, vec2 c, vec2 h ) { vec2 q = abs( p - c ) - h; return max( q.x, q.y ); }
float hsSeg( vec2 p, vec2 a, vec2 b ) { vec2 e = b - a, w = p - a; return length( w - e * clamp( dot( w, e ) / dot( e, e ), 0.0, 1.0 ) ); }
const vec2 HS_BOLT[ 11 ] = vec2[ 11 ]( vec2( 0.06, 0.42 ), vec2( 0.40, 0.50 ), vec2( 0.375, 0.60 ), vec2( 0.62, 0.55 ), vec2( 0.60, 0.66 ),
	vec2( 0.97, 0.60 ), vec2( 0.57, 0.80 ), vec2( 0.595, 0.67 ), vec2( 0.335, 0.74 ), vec2( 0.365, 0.60 ), vec2( 0.06, 0.56 ) );
const vec2 HS_BOLT2[ 11 ] = vec2[ 11 ]( vec2( 0.02, 0.42 ), vec2( 0.02, 0.60 ), vec2( 0.36, 0.53 ), vec2( 0.35, 0.63 ), vec2( 0.66, 0.56 ),
	vec2( 0.65, 0.66 ), vec2( 0.99, 0.49 ), vec2( 0.73, 0.50 ), vec2( 0.74, 0.40 ), vec2( 0.43, 0.46 ), vec2( 0.44, 0.36 ) );
// the distance to the zigzag, its points in shares of the sheet S (metres)
float hsBolt( vec2 p, vec2 S, vec2 pts[ 11 ] ) {
	float d = 1e6, s = 1.0;
	vec2 a = pts[ 10 ] * S;
	for ( int i = 0; i < 11; i ++ ) {
		vec2 b = pts[ i ] * S, e = a - b, w = p - b;
		vec2 r = w - e * clamp( dot( w, e ) / dot( e, e ), 0.0, 1.0 );
		d = min( d, dot( r, r ) );
		bvec3 c = bvec3( p.y >= b.y, p.y < a.y, e.x * w.y > e.y * w.x );
		if ( all( c ) || all( not( c ) ) ) s = - s;
		a = b;
	}
	return s * sqrt( d );
}
// a racing number in a ring: q from its middle, in radii, y up
float hsSeven( vec2 q, float px ) {
	float r = length( q );
	float m = hsCut( abs( r - 0.94 ) - 0.06, px ) + hsCut( r - 0.80, px );
	vec2 o = q - vec2( - 0.27, 0.0 );                                   // the nought
	vec2 b = abs( o ) - vec2( 0.06, 0.24 );
	float nought = abs( length( max( b, 0.0 ) ) - 0.13 ) - 0.075;
	vec2 s = q - vec2( 0.28, 0.0 );                                     // the seven
	float seven = min( hsBoxD( s, vec2( 0.0, 0.355 ), vec2( 0.225, 0.09 ) ), hsSeg( s, vec2( 0.13, 0.36 ), vec2( - 0.07, - 0.36 ) ) - 0.085 );
	seven = max( seven, abs( s.y ) - 0.445 );
	return clamp( m, 0.0, 1.0 ) * ( 1.0 - hsCut( min( nought, seven ), px ) );
}
void hsLivery( inout vec3 col ) {
	vec3 p = vHsB, H = max( uHsBoxH, vec3( 0.05 ) ), N = normalize( vHsBN ), w3 = fwidth( p );
	float px = max( max( w3.x, max( w3.y, w3.z ) ), 2e-4 );
	float L = 2.0 * H.z, T = 2.0 * H.y, t = p.z / L + 0.5, v = 0.5 - p.y / T;
	float ax = abs( p.x ), g = ax + H.y - p.y;
	float side = smoothstep( 0.34, 0.42, abs( N.x ) ) * smoothstep( 0.1, 0.16, abs( N.x ) - abs( N.z ) * 0.75 );
	int k = int( uHsLiv + 0.5 );
	float m = 0.0;
	if ( k == 1 ) {
		// Sideline: a broad and a thin line low along each side, breaking up toward the tail
		float lo = hsBoxD( vec2( t * L, v * T ), vec2( 0.80 * L, 0.735 * T ), vec2( 0.50 * L, 0.038 * T ) );
		float hi = hsBoxD( vec2( t * L, v * T ), vec2( 0.83 * L, 0.665 * T ), vec2( 0.50 * L, 0.010 * T ) );
		float x = 0.27, w = 0.04, d = min( lo, hi ), sl = t + ( v - 0.735 ) * 0.16;
		for ( int i = 0; i < 6; i ++ ) {
			d = min( d, hsBoxD( vec2( sl * L, v * T ), vec2( ( x - w * 0.5 ) * L, 0.735 * T ), vec2( w * 0.5 * L, 0.038 * T ) ) );
			x -= w + 0.018; w *= 0.72;
		}
		m = hsCut( d, px ) * side;
	} else if ( k == 2 ) {
		// Twin Stripes, nose to tail over the top
		float W = min( H.x, 1.0 ) * 2.0;
		m = hsCut( abs( ax - 0.105 * W ) - 0.056 * W, px );
	} else if ( k == 3 ) {
		// Center Stripe, with a thin one each side of it
		float W = min( H.x, 1.0 ) * 2.0;
		m = hsCut( min( ax - 0.10 * W, abs( ax - 0.136 * W ) - 0.011 * W ), px );
	} else if ( k == 4 ) {
		// Slash: leaning bars up each side, meeting over the top as arrows to the nose
		float a = t * L - ( 1.0 - g / ( T + H.x ) ) * 0.95, x = 0.0, w = 0.62, d = 1e3;
		for ( int i = 0; i < 7; i ++ ) { d = min( d, abs( a - x - w * 0.5 ) - w * 0.5 ); x += w + 0.12; w *= 0.64; }
		m = hsCut( d * 0.9, px );
	} else if ( k == 5 ) {
		// Bolt: lightning down each side and over the top
		float d = hsBolt( vec2( t * L, v * T ), vec2( L, T ), HS_BOLT );
		m = hsCut( d, px ) * side;
		float e = hsBolt( vec2( t * L, p.x + H.x ), vec2( L, 2.0 * H.x ), HS_BOLT2 );
		m = max( m, hsCut( e, px ) * smoothstep( 0.45, 0.55, N.y ) );
	} else if ( k == 6 ) {
		// Lucky Seven: a number on the doors, the bonnet and the roof, and lines from the doors' along the sides
		float R = min( 0.235 * T, 0.245 ), up = p.y + H.y - min( 0.40 * T, 0.37 );      // up: over the middle of the doors
		vec2 q = vec2( ( p.x > 0.0 ? - 1.0 : 1.0 ) * ( t - 0.49 ) * L, up );
		float ring = length( q ) - R * 1.16;
		float band = min( abs( up - 0.030 ) - 0.026, abs( up + 0.030 ) - 0.010 );
		m = max( hsSeven( q / R, px / R ), hsCut( max( band, - ring ), px ) ) * side;
		float top = smoothstep( 0.5, 0.62, N.y );
		if ( top > 0.0 ) {
			float R2 = min( 0.30, H.x * 0.36 );
			vec2 b = vec2( - p.x, ( t - 0.42 ) * L );
			// the bonnet's reads from in front, the roof's from behind
			m = max( m, top * max( hsSeven( vec2( p.x, ( 0.85 - t ) * L ) / R2, px / R2 ), hsSeven( b / R2, px / R2 ) ) );
		}
	} else if ( k == 7 ) {
		// Dots: a halftone, solid at the tail and gone by the doors
		float c = 0.105;
		vec2 u = vec2( p.z + H.z, g ), a = abs( mod( u, c ) - c * 0.5 ), b = abs( mod( u + c * 0.5, c ) - c * 0.5 );
		float r = c * 0.76 * ( 1.0 - t / 0.66 );
		m = r > 0.004 ? hsCut( min( length( a ), length( b ) ) - r, px ) : 0.0;
	} else if ( k == 8 ) {
		// Checks, breaking up toward the nose
		float c = 0.115;
		vec2 u = abs( N.z ) > 0.72 ? vec2( p.x + 8.0, p.y + 4.0 ) : vec2( p.z + H.z, g );
		vec2 i = floor( u / c ), f = u / c - i;
		float on = mod( i.x + i.y, 2.0 ) < 0.5 && hsHash( vec3( i, p.x > 0.0 ? 3.0 : 8.0 ) ).x < 1.0 - smoothstep( 0.24, 0.66, t ) ? 1.0 : 0.0;
		vec2 e = 0.5 - abs( f - 0.5 );
		m = on * hsCut( - min( e.x, e.y ) * c + px * 0.5, px );
	} else if ( k == 9 ) {
		// Splatter: thrown paint. Balls of it in space, where they meet the body
		vec3 q = p * 2.3 + 11.0, c = floor( q );
		float d = 1.0, big = 1.0;
		for ( int z = - 1; z <= 1; z ++ ) for ( int y = - 1; y <= 1; y ++ ) for ( int x = - 1; x <= 1; x ++ ) {
			vec3 i = c + vec3( float( x ), float( y ), float( z ) ), h = hsHash( i + 5.0 );
			if ( h.z > 0.80 ) continue;
			vec3 e = q - i - 0.2 - 0.6 * h.yzx;
			float r = 0.20 + 0.42 * h.x * h.y, l = length( e );
			big = min( big, l - r );
			if ( l > r * 2.6 ) continue;
			// fingers: how far it flew is by the way it went
			vec3 dir = e / max( l, 1e-3 ) * 3.2 + h * 40.0;
			float f = hsVN( dir ); f *= f;
			d = min( d, l - r * ( 0.62 + 1.25 * f * hsVN( dir * 2.3 + 9.0 ) ) );
		}
		vec3 q2 = p * 14.0 + 3.0, c2 = floor( q2 ), h2 = hsHash( c2 + 77.0 );
		float spot = h2.x < 0.5 ? length( c2 + 0.35 + 0.3 * h2.yzx - q2 ) - ( 0.08 + 0.26 * h2.y ) : 1.0;
		spot = max( spot / 14.0, big / 2.3 - 0.10 );
		m = hsCut( min( d / 2.3, spot ), px );
	} else if ( k == 10 ) {
		// Shards: splinters flying forward, thick at the tail and thinning to the nose
		vec2 u = vec2( p.z + H.z, g ), c = vec2( 0.27, 0.13 ), i0 = floor( u / c );
		float add = 1.0, cut = 1.0;
		for ( int y = - 1; y <= 1; y ++ ) for ( int x = - 3; x <= 0; x ++ ) {
			vec2 i = i0 + vec2( float( x ), float( y ) );
			vec3 h = hsHash( vec3( i, 3.0 ) ), h2 = hsHash( vec3( i, 12.0 ) );
			if ( h.x > 1.08 - 1.25 * ( i.x + 0.5 ) * c.x / L ) continue;
			vec2 q = u - ( i + h2.xy ) * c;
			float len = 0.30 + 0.48 * h.y;
			q.y -= q.x * ( h2.z - 0.5 ) * 0.7;
			float e = max( - q.x - q.y * 0.8, ( abs( q.y ) - ( 0.035 + 0.075 * h.z ) * ( 1.0 - q.x / len ) ) * 0.95 );
			if ( h.x < 0.16 ) cut = min( cut, e ); else add = min( add, e );
		}
		m = hsCut( add, px ) * ( 1.0 - hsCut( cut, px ) );
	} else if ( k == 11 ) {
		// Contour: the lines of a map
		float n = ( 0.7 * hsVN( p * vec3( 1.5, 1.5, 1.1 ) + 7.0 ) + 0.3 * hsVN( p * vec3( 3.1, 3.1, 2.3 ) + 31.0 ) ) * 15.0;
		float slope = max( fwidth( n ) / px, 0.6 ), bold = step( mod( floor( n + 0.5 ), 4.0 ), 0.5 );
		m = hsCut( abs( n - floor( n + 0.5 ) ) / slope - mix( 0.0035, 0.0075, bold ), px );
	} else if ( k == 12 ) {
		// Drip: the top half dipped in paint, running down
		float c = 0.135, q = abs( N.x ) > abs( N.z ) ? p.z + 40.0 : p.x + 80.0;
		float d = ( v - 0.46 ) * T, i0 = floor( q / c );
		for ( int i = - 1; i <= 1; i ++ ) {
			float i1 = i0 + float( i );
			vec3 h = hsHash( vec3( i1, 4.0, 2.0 ) );
			float x = q - ( i1 + 0.3 + 0.4 * h.x ) * c, r = c * ( 0.20 + 0.16 * h.y ), low = ( 0.48 + 0.34 * h.z * h.z ) * T;
			float y = v * T, e = length( vec2( x, max( y - low, 0.0 ) ) ) - r * ( 1.0 + 0.22 * smoothstep( low - 0.2, low, y ) );
			float s = clamp( 0.5 + 0.5 * ( e - d ) / 0.035, 0.0, 1.0 );      // the paint's own round corners
			d = mix( e, d, s ) - 0.035 * s * ( 1.0 - s );
		}
		m = max( hsCut( d, px ), smoothstep( 0.55, 0.66, N.y ) * step( v, 0.72 ) );
	} else if ( k == 13 ) {
		// Flames, off the nose and back along the sides
		float u = H.z - p.z, c = 0.165, d = u - 0.09 * L, i0 = floor( g / c );
		for ( int i = - 2; i <= 2; i ++ ) {
			float i1 = i0 + float( i );
			vec3 h = hsHash( vec3( i1 + 60.0, 6.0, 1.0 ) );
			float reach = L * ( mod( i1, 2.0 ) < 0.5 ? 0.42 + 0.20 * h.x : 0.22 + 0.10 * h.x ), s = clamp( u / reach, 0.0, 1.0 );
			float mid = ( i1 + 0.5 ) * c + c * 0.9 * sin( u * 3.4 + 1.6 * h.y + 0.8 * i1 ) * s * ( 0.4 + 0.6 * s ) - 0.05 * u;
			float half_ = c * 0.60 * pow( 1.0 - s, 0.75 ) * ( 1.0 + 0.35 * sin( s * 9.0 + h.z * 3.0 ) * s );
			d = min( d, max( ( abs( g - mid ) - half_ ) * 0.85, u - reach ) );
		}
		m = hsCut( d, px );
	}
	if ( ! gl_FrontFacing ) m = 0.0;
	hsLiv = m;
	col = mix( col, uHsLivC, m );
}
#endif
`;

// ---------------------------------------------------------------- the rims

let _rims = null, _rimWait = null;

// The rim meshes, by name: { metal, dark, back } of geometries and the x their spokes reach in to.
export function loadRims() {
  if (!_rimWait) {
    _rimWait = modelLoader().loadAsync(RIMS).then((gltf) => {
      plainFloats(gltf.scene);
      gltf.scene.updateMatrixWorld(true);
      const out = {};
      for (const node of gltf.scene.children) {
        const rim = out[node.name] = { metal: null, dark: null, back: (node.userData && node.userData.hs_back) || 0 };
        node.traverse((o) => {
          if (!o.isMesh) return;
          const g = o.geometry.clone().applyMatrix4(o.matrixWorld);
          if (o.material.name === 'rim_dark') rim.dark = g; else rim.metal = g;
        });
      }
      return (_rims = out);
    }).catch((e) => { _rimWait = null; console.warn('[fit] wheels not loaded', e && e.message); return null; });
  }
  return _rimWait;
}

// How a rim goes into wheel i of a car, measured off the wheel's own tire once a model:
// { radius, face, out } in metres from the axle: the radius of the hole, how far out its rim
// stands, and how far out the brakes reach.
const _seats = new Map();
function seatOf(car, i) {
  const key = (car.modelId || car.model.uuid) + ':' + i;
  if (_seats.has(key)) return _seats.get(key);
  const wheel = car.wheels[i], sign = i % 2 === 0 ? 1 : -1;
  wheel.updateWorldMatrix(true, true);
  _inv.copy(wheel.matrixWorld).invert();
  const tires = [], rims = [];
  let R = 0;
  wheel.traverse((o) => {
    if (!o.isMesh || o.userData.hsDress || (car.blurs && car.blurs.includes(o))) return;
    const name = o.userData.hsName, pos = o.geometry.attributes.position;
    _m.multiplyMatrices(_inv, o.matrixWorld);
    const into = isTire(name) ? tires : rims;
    for (let k = 0; k < pos.count; k++) {
      _v.fromBufferAttribute(pos, k).applyMatrix4(_m);
      const r = Math.hypot(_v.y, _v.z);
      into.push(r, _v.x * sign);
      if (isTire(name) && r > R) R = r;
    }
  });
  if (!R) R = (car.dims && car.dims.wheelRadius) || 0.33;
  // the rim's own edge (not the odd vertex past it), kept to what a wheel can be
  const rr = [];
  for (let k = 0; k < rims.length; k += 2) rr.push(rims[k]);
  rr.sort((a, b) => a - b);
  const radius = THREE.MathUtils.clamp(rr.length ? rr[Math.floor(rr.length * 0.97)] : R * 0.72, R * 0.62, R * 0.8);
  // where the tire's outer face is, just round the hole
  let face = 0, wide = 0;
  for (let k = 0; k < tires.length; k += 2) {
    if (tires[k + 1] > wide) wide = tires[k + 1];
    if (tires[k] > radius * 0.94 && tires[k] < radius * 1.16 && tires[k + 1] > face) face = tires[k + 1];
  }
  if (!face) face = wide || R * 0.36;
  // the brakes: the disc and caliper, not a hose or an arm that goes off into the car
  const brake = car.model.getObjectByName(BRAKES[i]);
  let out = -1;
  if (brake) {
    const at = brake.position.x;
    brake.updateWorldMatrix(true, true);
    _inv.copy(brake.matrixWorld).invert();
    brake.traverse((o) => {
      if (!o.isMesh || o.userData.hsDress) return;
      const pos = o.geometry.attributes.position;
      _m.multiplyMatrices(_inv, o.matrixWorld);
      for (let k = 0; k < pos.count; k++) {
        _v.fromBufferAttribute(pos, k).applyMatrix4(_m);
        out = Math.max(out, (_v.x + at - wheel.position.x) * sign);
      }
    });
  }
  const seat = { radius: radius * 1.015, face, R, out };
  _seats.set(key, seat);
  return seat;
}

// A tire with everything inside radius r taken out (some models' tires carry a hub, or an inner
// wall that would show in front of the new rim). Null when there is nothing there to take.
const _bored = new WeakMap();
function boredTire(g, matrix, r) {
  let list = _bored.get(g);
  if (!list) _bored.set(g, list = new Map());
  const key = r.toFixed(3);
  if (list.has(key)) return list.get(key);
  const pos = g.attributes.position, n = g.index ? g.index.count : pos.count, inside = new Uint8Array(pos.count), keep = [];
  for (let i = 0; i < pos.count; i++) { _v.fromBufferAttribute(pos, i).applyMatrix4(matrix); inside[i] = Math.hypot(_v.y, _v.z) < r ? 1 : 0; }
  for (let i = 0; i < n; i += 3) {
    const a = g.index ? g.index.getX(i) : i, b = g.index ? g.index.getX(i + 1) : i + 1, c = g.index ? g.index.getX(i + 2) : i + 2;
    if (inside[a] + inside[b] + inside[c] < 2) keep.push(a, b, c);
  }
  let out = null;
  if (keep.length < n) {
    out = new THREE.BufferGeometry();
    for (const name of Object.keys(g.attributes)) out.setAttribute(name, g.attributes[name]);
    out.setIndex(keep);
  }
  list.set(key, out);
  return out;
}

// ---------------------------------------------------------------- the underglow

let _pool = null, _poolTex = null;
export function poolGeometry() {
  if (!_pool) { _pool = new THREE.PlaneGeometry(1, 1); _pool.rotateX(-Math.PI / 2); }
  return _pool;
}
// Margins of the pool past the car's sides and ends, in metres.
const POOL_X = 0.95, POOL_Z = 0.85;
function poolTexture() {
  if (_poolTex) return _poolTex;
  const W = 96, H = 192, c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d'), img = g.createImageData(W, H);
  const hx = 0.92, hz = 2.2, X = hx + POOL_X, Z = hz + POOL_Z, round = 0.75;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    // the distance from the car's own outline, rounded at the corners: brightest just inside the
    // sills, where the tubes are, falling off outside and toward the middle
    const px = Math.abs((x + 0.5) / W * 2 - 1) * X, pz = Math.abs((y + 0.5) / H * 2 - 1) * Z;
    const qx = px - (hx - round), qz = pz - (hz - round);
    const d = Math.hypot(Math.max(qx, 0), Math.max(qz, 0)) + Math.min(Math.max(qx, qz), 0) - round;
    let a = d < -0.1 ? 0.5 + 0.5 * Math.exp((d + 0.1) * 2.2) : Math.exp(-(d + 0.1) / 0.26);
    // and nothing at the edge of the quad
    const e = Math.min((X - px) / 0.35, (Z - pz) / 0.35, 1);
    a *= e * e * (3 - 2 * e);
    const i = (y * W + x) * 4;
    img.data[i] = img.data[i + 1] = img.data[i + 2] = 255;
    img.data[i + 3] = Math.round(255 * Math.max(0, Math.min(1, a)));
  }
  g.putImageData(img, 0, 0);
  _poolTex = new THREE.CanvasTexture(c);
  return _poolTex;
}
export function poolMaterial() {
  return new THREE.MeshBasicMaterial({ map: poolTexture(), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    toneMapped: false, fog: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 });
}

// ---------------------------------------------------------------- a car's fit

export class CarFit {
  constructor(car) {
    this.car = car;
    this.now = {};                 // what is on it
    this.drop = 0;
    this.smear = 0.5;              // how thick the wheels' blur gets at speed (cars.js); thicker over our own broader spokes
    this.night = 0.75;             // the showroom's dusk, until the road says (update)
    this.rims = [];                // the rim groups on the wheels
    this.hidden = [];              // the car's own rims, while ours are on
    this.tires = [];               // [mesh, its own geometry] of tires that are bored out
    this.shifted = [];             // [brake node, metres moved]
    this.moved = [];               // [blur disc, its own x]
    this.stockWheel = [];          // [node, y] of the wheels and brakes, for the ride height
    this.liners = null;            // [mesh, its own geometry, cut geometry] of the underside, where it is cut on a lowered car
    this.glass0 = null;
  }

  // Put this fit on. Only what differs from what is on is touched.
  set(fit) {
    const was = this.now, f = this.now = { ...fit };
    const differs = (s) => was[s] !== f[s] || was[s + 'Color'] !== f[s + 'Color'];
    if (differs('rims')) this.wheels(f.rims, f.rimsColor);
    if (differs('livery')) this.livery(f.livery, f.liveryColor);
    if (differs('tint')) this.tint(f.tint);
    if (differs('ride')) this.ride(f.ride);
    if (differs('glow')) this.glow(f.glow);
    if (KIT_SLOTS.some(differs)) (this.kit || (this.kit = new CarKit(this))).set(f, was);
    if (!this.dress) this.dress = new Dress(this);
    this.dress.set(f);
  }

  // ---- wheels

  wheels(id, colorId) {
    this.stripWheels();
    const item = partOf('rims', id), car = this.car;
    if (!item || car.bike) return;
    if (!_rims) { loadRims().then((ok) => { if (ok && this.car && this.now.rims === id) this.wheels(id, this.now.rimsColor); }); return; }
    const rim = _rims[item.mesh];
    if (!rim) return;
    const color = colorOf('rims', colorId);
    if (!this.metal) {
      this.metal = new THREE.MeshStandardMaterial();
      this.dark = new THREE.MeshStandardMaterial({ color: 0x060607, roughness: 0.75, metalness: 0 });
      for (const m of [this.metal, this.dark]) { m.envMap = car.paint.envMap; m.envMapIntensity = m === this.metal ? 0.9 : 0.25; car.trimMats.push(m); }
    }
    this.metal.color.set(item.lit ? '#050506' : color.hex);
    this.metal.metalness = item.lit ? 0 : color.metal; this.metal.roughness = item.lit ? 0.5 : color.rough;
    this.metal.emissive.set(item.lit ? color.hex : '#000000');
    this.metal.emissiveIntensity = item.lit ? 1.15 : 0;
    const layers = this.layers();
    for (let i = 0; i < 4; i++) {
      const wheel = car.wheels[i];
      if (!wheel) continue;
      const seat = seatOf(car, i), side = i % 2 === 0 ? 1 : -1, sx = (seat.face + 0.002) / RIM_X, sr = seat.radius / RIM_R;
      wheel.updateWorldMatrix(true, true);
      _inv.copy(wheel.matrixWorld).invert();
      wheel.traverse((o) => {
        if (!o.isMesh || o.userData.hsDress || (car.blurs && car.blurs.includes(o))) return;
        if (!isTire(o.userData.hsName)) { if (o.visible) { o.visible = false; this.hidden.push(o); } return; }
        const bored = boredTire(o.geometry, _m.multiplyMatrices(_inv, o.matrixWorld), seat.radius * 0.97);
        if (bored) { this.tires.push([o, o.geometry]); o.geometry = bored; }
      });
      const group = new THREE.Group();
      group.scale.set(side * sx, sr, sr);             // (mirrored on the right: three.js turns the faces round)
      for (const [g, mat] of [[rim.metal, this.metal], [rim.dark, this.dark]]) {
        if (!g) continue;
        const o = new THREE.Mesh(g, mat);
        o.castShadow = false; o.receiveShadow = false; o.layers.mask = layers;
        group.add(o);
      }
      wheel.add(group);
      this.rims.push(group);
      // the blur at speed just outside the new rim
      const blur = car.blurs && car.blurs[i];
      if (blur) { this.moved.push([blur, blur.position.x]); blur.position.x = side * Math.max(Math.abs(blur.position.x), seat.face + 0.006); }
      // the brakes clear of the spokes
      const brake = car.model.getObjectByName(BRAKES[i]);
      if (brake && seat.out > -1) {
        const by = Math.min(0, rim.back * sx - 0.004 - seat.out) * side;
        if (by) { brake.position.x += by; this.shifted.push([brake, by]); }
      }
    }
    // the smear of a wheel at speed takes the color it is made of
    this.smear = 0.74;
    if (car.blurMat) { _c.set(color.hex); car.blurMat.color.setRGB(Math.min(1.5, _c.r * 1.7 + 0.04), Math.min(1.5, _c.g * 1.7 + 0.04), Math.min(1.5, _c.b * 1.7 + 0.04)); }
  }

  stripWheels() {
    for (const g of this.rims) g.removeFromParent();
    for (const o of this.hidden) o.visible = true;
    for (const [o, g] of this.tires) o.geometry = g;
    for (const [b, by] of this.shifted) b.position.x -= by;
    for (const [b, x] of this.moved) b.position.x = x;
    this.smear = 0.5;
    this.rims.length = this.hidden.length = this.tires.length = this.shifted.length = this.moved.length = 0;
    if (this.car.blurMat) this.car.blurMat.color.set(0xffffff);
  }

  // The layers the car's meshes are on (the player's own car is kept out of its reflections).
  layers() { const d = this.car.deformable[0]; return d ? d.mesh.layers.mask : 1; }
  // How a rim goes into wheel i (seatOf), for dress.js.
  seat(i) { return seatOf(this.car, i); }
  // Radians the tops of the wheels lean in (camber, dress.js): cars.js keeps it on as they turn.
  get camber() { return this.dress ? this.dress.camber : 0; }

  // ---- livery

  livery(id, colorId) {
    const item = partOf('livery', id), car = this.car, on = !!item && !car.bike, u = car.hsU;
    if (on) { u.uHsLiv.value = item.n; u.uHsLivC.value.set(colorOf('livery', colorId).hex); }
    if (on === !!car.livery) return;
    car.livery = on;
    if (on) car.paint.defines.HS_LIV = ''; else delete car.paint.defines.HS_LIV;
    car.paint.needsUpdate = true;
  }

  // ---- window tint

  tint(id) {
    const item = partOf('tint', id), car = this.car, g = car.glass;
    if (car.bike) return;
    if (!this.glass0) this.glass0 = { ...car.glass0, metalness: g.metalness };
    const s = this.glass0;
    car.glass0 = item ? { color: new THREE.Color(item.hex), roughness: item.rough, opacity: item.opacity } : { color: s.color, roughness: s.roughness, opacity: s.opacity };
    g.metalness = item ? item.metal : s.metalness;
    car.glassShine = item ? item.shine : 1;
    car.setEnvIntensity(car.paint.envMapIntensity);
    const cracked = car.glassK || 0;
    car.glassK = -1;                       // so that it is drawn again
    car.crackGlass(cracked);
  }

  // ---- ride height

  ride(id) {
    const item = partOf('ride', id), car = this.car;
    if (car.bike) return;
    if (!this.stockWheel.length) {
      const nodes = [...car.wheels, ...BRAKES.map((n) => car.model.getObjectByName(n))];
      for (const n of nodes) if (n) this.stockWheel.push([n, n.position.y]);
    }
    let drop = item ? item.drop : 0;
    // a car with less room than the lowest setting wants goes down less at each of them
    if (drop > 0) drop *= Math.min(1, Math.max(LEAST, Math.min(this.room(), this.kit ? this.kit.low() - KIT_CLEAR : Infinity)) / LOWEST);
    this.drop = drop;
    car.ride.position.y = -drop;
    for (const [n, y] of this.stockWheel) n.position.y = y + drop;
    if (drop > 0 && !this.liners) this.liners = this.cutLiners();
    if (this.liners) for (const [o, whole, cut] of this.liners) o.geometry = drop > 0 ? cut : whole;
  }

  // Some models' undersides run on round the tires, down to the road: as the car comes it is hidden
  // in them, but on a lowered one it would show under the wheel. What lies there is cut out.
  cutLiners() {
    const car = this.car, out = [];
    car.model.updateMatrixWorld(true);
    _inv.copy(car.model.matrixWorld).invert();
    const wheels = car.wheels.map((w, i) => (w ? { x: w.position.x, y: this.restY(w), z: w.position.z, R: seatOf(car, i).R } : null)).filter(Boolean);
    car.model.traverse((o) => {
      if (!o.isMesh || o.userData.hsName !== 'underbody') return;
      const g = o.geometry, pos = g.attributes.position, n = g.index ? g.index.count : pos.count, under = new Uint8Array(pos.count), keep = [];
      _m.multiplyMatrices(_inv, o.matrixWorld);
      for (let i = 0; i < pos.count; i++) {
        _v.fromBufferAttribute(pos, i).applyMatrix4(_m);
        for (const w of wheels) if (Math.abs(_v.x - w.x) < 0.22 && _v.y < w.y - 0.3 * w.R && Math.hypot(_v.y - w.y, _v.z - w.z) < w.R * 1.2) under[i] = 1;
      }
      for (let i = 0; i < n; i += 3) {
        const a = g.index ? g.index.getX(i) : i, b = g.index ? g.index.getX(i + 1) : i + 1, c = g.index ? g.index.getX(i + 2) : i + 2;
        if (!under[a] && !under[b] && !under[c]) keep.push(a, b, c);
      }
      if (keep.length === n) return;
      const cut = new THREE.BufferGeometry();
      for (const name of Object.keys(g.attributes)) cut.setAttribute(name, g.attributes[name]);
      cut.setIndex(keep);
      cut.boundingBox = g.boundingBox; cut.boundingSphere = g.boundingSphere;
      out.push([o, g, cut]);
    });
    return out;
  }

  // How far the body can come down: until it is CLEARANCE over the road, or the arch meets the tire.
  room() {
    const car = this.car, key = (car.modelId || car.model.uuid) + ':room';
    if (_seats.has(key)) return _seats.get(key);
    car.model.updateMatrixWorld(true);
    _inv.copy(car.model.matrixWorld).invert();
    const wheels = car.wheels.map((w, i) => (w ? { x: w.position.x, y: this.restY(w), z: w.position.z, R: seatOf(car, i).R, half: seatOf(car, i).face } : null)).filter(Boolean);
    let low = 9, gap = 9;
    for (const d of car.deformable) {
      if (d.mesh.material !== car.paint) continue;
      const all = d.original;               // (as it was made, whatever has been dented since)
      const nor = d.normal0, e = _m.elements;
      _m.multiplyMatrices(_inv, d.mesh.matrixWorld);
      for (let i = 0; i < all.length; i += 3) {
        _v.fromArray(all, i).applyMatrix4(_m);
        if (_v.y < low) low = _v.y;
        for (const w of wheels) {
          const dx = Math.abs(_v.x - w.x), dz = Math.abs(_v.z - w.z);
          if (dx > w.half * 0.7 || dz > w.R * 0.55 || _v.y < w.y + w.R * 0.7) continue;
          // the top of a wing, not the underside over the wheel, which cannot be seen
          if (nor && nor[i] * e[1] + nor[i + 1] * e[5] + nor[i + 2] * e[9] < 0.25) continue;
          const g = _v.y - (w.y + Math.sqrt(w.R * w.R - dz * dz));
          if (g < gap) gap = g;
        }
      }
    }
    const room = Math.min(low - CLEARANCE, gap - 0.012);
    _seats.set(key, room);
    return room;
  }
  // A kit piece under the body has gone on or come off: a lowered car comes down as far as it now can.
  kitMoved() { if (this.car && partOf('ride', this.now.ride)) this.ride(this.now.ride); }
  restY(node) { const e = this.stockWheel.find(([n]) => n === node); return e ? e[1] : node.position.y; }

  // ---- underglow

  glow(id) {
    const item = partOf('glow', id), car = this.car;
    if (!item) { if (this.pool) { this.pool.removeFromParent(); this.pool.material.dispose(); this.pool = null; } return; }
    if (!this.pool) {
      const d = car.dims || {}, bike = car.bike, p = this.pool = new THREE.Mesh(poolGeometry(), poolMaterial());
      // (the texture's own outline is 1.84 by 4.4 m, with the margins round it)
      p.scale.set((bike ? 0.9 : Math.min(d.width || 1.9, 2.05)) * (1 + POOL_X / 0.92), 1, (d.length || 4.4) * (1 + POOL_Z / 2.2));
      p.position.y = 0.035;
      p.renderOrder = 1.5;                            // over the contact shadow
      p.layers.mask = this.layers();
      p.castShadow = false; p.receiveShadow = false;
      p.onBeforeRender = () => this.shine();
      car.group.add(p);
    }
    this.rainbow = !item.hex;
    if (item.hex) this.pool.material.color.set(item.hex);
    this.shine();
  }

  // The pool just now: strong after dark, faint by day, none under a car that is off the road.
  shine() {
    const mat = this.pool.material;
    if (this.rainbow) mat.color.setHSL((performance.now() / 5000) % 1, 0.9, 0.55);
    mat.opacity = this.up ? 0 : 0.07 + 0.27 * this.night;
  }

  // Each frame on the road. v: the Vehicle-like object drawn. grade: the road's slope.
  update(v, grade, night) {
    if (this.dress) this.dress.update(v, night);
    if (!this.pool) return;
    this.night = night;
    this.up = !!v.tumble;
    this.pool.rotation.set(-Math.atan(grade || 0), 0, -(v.bank || 0));
  }

  dispose() {
    this.stripWheels();
    if (this.pool) { this.pool.removeFromParent(); this.pool.material.dispose(); }
    if (this.metal) { this.metal.dispose(); this.dark.dispose(); }
    if (this.liners) for (const [o, whole, cut] of this.liners) { o.geometry = whole; cut.dispose(); }
    if (this.dress) this.dress.dispose();
    if (this.kit) this.kit.dispose();
    this.car = null;
  }
}
