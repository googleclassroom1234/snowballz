// Open-country highway zones (2026-12-05): forest, coast, canyon, alpine, jungle. Each kind is
// one module in this folder, default-exporting a plain definition object that World (world.js)
// reads. No three.js and no DOM in these modules: route.js and the tests import them in node.
//
// ---------------------------------------------------------------- the contract
//
// Conventions as world.js: metres, Y up, the road runs toward +Z, +X is the driver's left.
// `side` -1 is our right (beyond our carriageway's barrier, lateral offsets from the
// centreline start at EDGE = 11.45), +1 the far left (beyond the oncoming carriageway, from
// EDGE_L = 37.35). Lateral offset `lat` is always positive, measured from the centreline.
//
// def = {
//   id, name                    the zone's id (route.js NEW_IDS) and its name on the map and fast travel
//   style                       ground-shader slot (fixed by the lead: forest 1.0, coast 1.2,
//                               canyon 1.4, alpine 1.6, jungle 1.8; never change it)
//   ground: 0xRRGGBB            plain ground colour (sRGB), what the ground fades to far away
//   map: 'rgba(...)'            the minimap's ground colour here
//   lamps: false                street lamps along the road (false: none, nights by headlight)
//   skyline: 0..1               how much of the distant city skyline band shows here
//   bump(len, rnd)              optional: road height bump over the zone in metres (sin^2 over its
//                               length, + a crest, - a dip); clamped so the grade stays under 3.5 %
//   make(zone, rnd)             optional: once per zone instance, lay out zone-wide features
//                               (bays, cliffs, river bends) into zone.data (a plain object);
//                               zone = { index, id, start, end, len, data }; rnd() is seeded
//   profile(side, z, H, zone)   terrain: fill H[1..PROFILE_U.length-1] with the ground's height
//                               over the road surface at z, at PROFILE_U[i] metres beyond the edge
//                               (H[0] is set by the world: the verge, at road level). Keep H[1]
//                               (4 m out) at 0: a level verge (phones, signs and rooms stand there).
//                               Cheap and pure: called for every 6 m ring and every placement.
//   build(api, z0, z1)          scenery for one 120 m chunk (z0..z1): see the api below
//   kit: true                   load assets/env/zones/<id>/kit.glb (ZoneKit, js/zonekit.js)
//   kitLod: 140                 metres past which a kit piece shows its <piece>_lod1 far level
//   kitLods: { piece: metres }  per-piece exceptions to kitLod
//   water: { tint, rough, refl } optional: the water's body colour (linear rgb, e.g. [0.02, 0.05,
//                               0.035] jade), roughness and a tint on its sky reflection (rgb
//                               multiplier, default [1, 1, 1]) while the camera is in this zone
//   haze: 1                     scale on the air's density (aerial perspective, post.js) while
//                               the camera is in this zone: under 1 for clear desert or mountain air
//   trees: true                 load assets/env/zones/<id>/trees/ (TreeKit format: treekit.glb,
//                               kit.json, leaf_albedo.webp, leaf_normal.webp, impostor.webp)
//   textures: ['<id>_rock', ...] photo sets in assets/env/zones/tex/<name>_{c,n,orm}.jpg (512 px,
//                               the envkit format); GLSL sees each as a layer: ZT_<NAME upper>
//   groundGLSL: `...`           the open ground's look for this style (see GROUND below)
// }
//
// api (build only; valid during the call):
//   api.zone                    this zone ({ index, id, start, end, len, data })
//   api.rnd(), api.rr(a, b)     the chunk's seeded random stream
//   api.hash(a, b)              a 32-bit hash (stable placement jitter without the stream)
//   api.centerX(z), api.height(z), api.heading(z)   the road
//   api.EDGE, api.EDGE_L        lateral offsets of the two outer barriers' feet
//   api.groundY(side, lat, z)   absolute Y of the ground at lateral offset lat on that side
//   api.x(side, lat, z)         world X of lateral offset lat on that side
//   api.clear(x, z, rad)        false inside a room (the garage lot, an exit) or its margin
//   api.place(piece, x, y, z, yaw, s, tint, extra)   one piece of the zone's kit. s: number or
//                               [sx, sy, sz]; tint [r, g, b] (1 = as modelled); extra
//                               [layer + 1 (0: no photo), cover 0..1, tile m, cover kind (0 snow,
//                               1 moss, 2 sand, 3 dust)] for the kit shader's rock role
//   api.tree(x, y, z, h, cell, tint)    a plant of the highway's tree kit (cells: 0 round street
//                               tree, 1 spreading tree, 2 conifer, 9 poplar; 3, 8, 10, 11 shrubs)
//   api.ztree(x, y, z, h, cell, tint)   a plant of this zone's own tree kit (its kit.json game_cell)
//   api.water(y, xa, xb, za, zb, yb)    a sheet of the world's water (absolute y at za; yb at zb, default y)
//   api.quality                 'low' | 'medium' | 'high'; api.density 0.55 .. 1
//
// GROUND (groundGLSL) runs in the concrete material's open-ground branch for this style, for
// every slope (not only flat ground). In: vec2 gp (world x, z), gf (its fwidth), float dist (to
// the camera), vec3 n (world normal), vec3 tx (concrete canvas texture), vec4 nz (large noise),
// vec3 g (vertex colour, the plain ground), float hRel (the ground's height over the road),
// float lat (lateral distance from the centreline), float side (-1 on our right, +1 on the
// left), vHsW (world position; z is vHsZ).
// Out: vec3 lotC (albedo), float gr (roughness), and optionally a photo set: gA = 6.0 (the zone
// arrays), gL (layer, ZT_*), gT (tile metres), gW (weight), gH (hue share), gM (the set's mean
// colour, vec3), and vec3 hsGEmit. The world fades all of it to gFarC (default g) between
// gFar0 and gFar1 metres (default 260 and 900); GROUND may set all three, e.g. a far colour by
// height or slope so distant hills keep their bands.
// Photo sets on steep faces: hsKitS(6.0, vec3(uv / T, layer), dx / T, dy / T, c, o, nxy) with
// gradients from wdx = dFdx(vHsW), wdy = dFdy(vHsW).
//
// Placement rules: nothing within 1.5 m of the barrier feet (lat > EDGE + 1.5 on the right,
// > EDGE_L + 1.5 on the left); nothing over the road. Use api.clear on the right side.

import forest from './forest.js';
import coast from './coast.js';
import canyon from './canyon.js';
import alpine from './alpine.js';
import jungle from './jungle.js';

export const ZONE_DEFS = { forest, coast, canyon, alpine, jungle };

// Metres beyond the barrier foot of each terrain sample (the last reaches the world's edge, FAR).
export const PROFILE_U = [0, 4, 9, 16, 26, 40, 60, 90, 135, 200, 300, 450, 700, 1050, 1690];

// Photo sets of all the zones, in one texture array (layer = index here).
export const ZONE_TEX = [];
for (const id of Object.keys(ZONE_DEFS)) for (const t of ZONE_DEFS[id].textures || []) if (!ZONE_TEX.includes(t)) ZONE_TEX.push(t);

// Names for the map and fast travel, the legacy kinds included.
export const ZONE_NAMES = { city: 'City', tunnel: 'Tunnel', bridge: 'Bridge', port: 'Port', trench: 'Cutting' };
for (const id of Object.keys(ZONE_DEFS)) ZONE_NAMES[id] = ZONE_DEFS[id].name;
