// Route: what a free drive looks like before the road is built. No three.js and no DOM
// (localStorage only, guarded), so the rules run under the tests.
//
//  - Zone order. Zone kinds come in shuffled bags (one of each kind) per seed, so every kind
//    turns up within any bag's length of zones and no kind ever follows itself; the start
//    kind is dealt first.
//    World._bag and _zoneId (world.js) call these, so the world and the tests agree.
//  - The start setting of each drive: a cycle through all the kinds in a new random order
//    each round, never the kind of the drive before (remembered in localStorage).
//  - The entry: where the garage, the parking lot and the on-ramp stand for a start, in road
//    space (z along the road, lat across it, + the driver's left), and the car's physics
//    there: the walls of the drivable area as a polygon and the surface's height.
//
// Conventions as world.js: metres, the road runs toward +Z, our carriageway's right edge is
// at lat -W. Everything on the right of the road has a negative lat.

// The five kinds the road always had, then the open-country zones (2026-12-05: js/zones/).
// Seed 1 (the races' fixed road) still deals only the first five, so its layout is unchanged.
export const LEGACY_IDS = ['city', 'tunnel', 'bridge', 'port', 'trench'];
export const NEW_IDS = ['forest', 'coast', 'canyon', 'alpine', 'jungle'];
export const ZONE_IDS = [...LEGACY_IDS, ...NEW_IDS];
export const LAND = ['city', 'port', 'trench', ...NEW_IDS];      // a garage and its lot stand on these
// The kinds a seed deals from (seed 1 with a start among the old five: those five only).
export function zoneKinds(seed, start = 'city') { return (seed | 0) === 1 && LEGACY_IDS.includes(start) ? LEGACY_IDS : ZONE_IDS; }

// ---------------------------------------------------------------- zone order

// The same hash and generator as world.js (hash32, zrnd): seed 1 with a city start deals
// exactly the zones the game always had.
export function hash32(a, b) {
  let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul((b | 0) + 0x7f4a7c15, 0xc2b2ae35);
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
  return (h ^ (h >>> 16)) >>> 0;
}
function gen(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Bag g of the zone sequence (zones ng .. ng + n - 1, n the number of kinds). The start kind leads bag 0; the zone
// before it (the last of bag -1) is never the start kind, and before a tunnel or bridge start
// it is land, where the garage stands.
export function zoneBag(seed, g, start = 'city') {
  const r = gen(hash32(seed | 0, g * 977 + 5));
  const p = zoneKinds(seed, start).slice(), n = p.length;
  for (let i = p.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)), t = p[i]; p[i] = p[j]; p[j] = t; }
  if (g === 0) { const k = p.indexOf(start); p[k] = p[0]; p[0] = start; }
  if (g === -1) {
    const ok = (id) => id !== start && (LAND.includes(start) || LAND.includes(id));
    if (!ok(p[n - 1])) for (let k = n - 2; k >= 0; k--) if (ok(p[k])) { const t = p[n - 1]; p[n - 1] = p[k]; p[k] = t; break; }
  }
  return p;
}

// Kind of zone `index` (0: the start zone, negative: behind it). A pure function of the seed.
export function zoneKind(seed, index, start = 'city') {
  const n = zoneKinds(seed, start).length, g = Math.floor(index / n), p = zoneBag(seed, g, start);
  if (g !== 0 && p[0] === zoneBag(seed, g - 1, start)[n - 1]) { const t = p[0]; p[0] = p[1]; p[1] = t; }
  return p[index - g * n];
}

// ---------------------------------------------------------------- the loop

// The highway everybody shares (2026-12-11) is a loop: one bag of zones, all the kinds once, the
// city first, and then the same again, for ever. Every client and the room server work it out from
// the seed alone. z still runs on past the end of a lap (so the car never jumps); a place on the
// loop is z less whole laps. The road is straight and level at the seam (z = 0, and every lap).
export const CHUNK = 120;                 // metres: the world's chunk, which zone lengths are whole numbers of
// A zone's length, its first draw (World._makeZone).
export function zoneLength(seed, index) { return CHUNK * (13 + Math.floor(gen(hash32(seed | 0, index * 7919 + 13))() * 12)); }
// { zones (how many), length (m) } of the loop for a seed.
export function loopPlan(seed) {
  const zones = zoneKinds(seed, 'city').length;
  let length = 0;
  for (let i = 0; i < zones; i++) length += zoneLength(seed, i);
  return { zones, length };
}
// From a to b the short way round a loop of that length: -length/2 .. length/2.
export function loopDelta(a, b, length) { const d = b - a; return d - length * Math.round(d / length); }
// A place on the loop: 0 <= z < length.
export function loopZ(z, length) { return z - length * Math.floor(z / length); }

// The kind of land the garage stands on: the start zone itself, or for a tunnel or a bridge
// the zone before it.
export function lotKind(seed, start) { return LAND.includes(start) ? start : zoneKind(seed, -1, start); }

// Where zone 0 begins: 600 m behind the start, or for a tunnel or bridge start 350 m ahead of
// the merge, so the garage, the lot and the ramp are on the land before it and the tunnel's
// mouth or the bridge's end is seen whole from the highway.
export function zoneStart(start) { return LAND.includes(start) ? -600 : 350; }

// ---------------------------------------------------------------- start settings

const KEY = 'hs.route';

// A new world seed for a drive (never 1, the races' fixed world).
export function driveSeed(rand = Math.random) { return 2 + Math.floor(rand() * 2147483000); }

// The start kinds in cycles: each cycle deals all the kinds in a random order whose first
// is not the last kind driven. state: { bag: [...kinds left this cycle], last: kind | null }.
export function nextStart(state, rand = Math.random) {
  const s = { bag: Array.isArray(state && state.bag) ? state.bag.filter((k) => ZONE_IDS.includes(k)) : [], last: state && ZONE_IDS.includes(state.last) ? state.last : null };
  if (s.bag.length && s.bag[0] === s.last) s.bag.push(s.bag.shift());       // a stale or edited bag
  if (s.bag.length && s.bag[0] === s.last) s.bag = [];
  if (!s.bag.length) {
    const p = ZONE_IDS.slice();
    for (let i = p.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)), t = p[i]; p[i] = p[j]; p[j] = t; }
    if (p[0] === s.last) { const j = 1 + Math.floor(rand() * (p.length - 1)), t = p[0]; p[0] = p[j]; p[j] = t; }
    s.bag = p;
  }
  return { kind: s.bag[0], state: { bag: s.bag.slice(1), last: s.bag[0] } };
}

export function loadStarts() {
  try { const raw = localStorage.getItem(KEY); return raw ? JSON.parse(raw) : null; } catch (e) { return null; }
}
export function saveStarts(state) {
  try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) { /* private mode or blocked storage */ }
}

// ---------------------------------------------------------------- the entry

const W = 10.85, EDGE = 11.45, LANE = 3.7;
// the lot against the road: street, yard, top of the cutting; the open-country zones keep a
// level verge beside the road (js/zones/: their ground is at the road's level out to 4 m)
const LEVEL = { city: -14, port: -5, trench: 9, forest: 0, coast: 0, canyon: 0, alpine: 0, jungle: 0 };
const smooth = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
const dsmooth = (t) => (t <= 0 || t >= 1 ? 0 : 6 * t * (1 - t));

// The walls of a drivable area: P's edges with their inward normals (open edges left out).
function edgesOf(P) {
  // (the polygon runs clockwise in (z, lat): inside is on the left of z -> lat... computed)
  let area = 0;
  for (let i = 0; i < P.length; i++) { const a = P[i], b = P[(i + 1) % P.length]; area += a.z * b.lat - b.z * a.lat; }
  const sgn = area > 0 ? 1 : -1, edges = [];
  for (let i = 0; i < P.length; i++) {
    const a = P[i], b = P[(i + 1) % P.length];
    if (a.open) continue;
    const dz = b.z - a.z, dl = b.lat - a.lat, len = Math.hypot(dz, dl);
    if (len < 1e-6) continue;
    // left normal of (dz, dl) is (-dl, dz); inside is to the left for a counter-clockwise polygon
    edges.push({ z: a.z, lat: a.lat, tz: dz / len, tl: dl / len, len, nz: -dl / len * sgn, nl: dz / len * sgn });
  }
  return edges;
}

// The layout for a lot on `kind` of land. All z are where the road is straight and level
// (|z| < 300), so the lot and the ramp are square to it.
//   garage: z gB..gF, lat -38..-26 (door 5.5 m wide in its front wall)
//   lot:    z gF..lotEnd, lat lotIn..-58 (the ramp's own lane runs beside it at lot level)
//   ramp:   z lotEnd..0, lat rampIn..rampOut, climbing (or for the cutting falling) to the road
//   merge:  nose at z 0; the lane swings in beside the slow lane by z 48, runs on as an
//           acceleration lane to 108 and tapers into the slow lane at 192
export function entryLayout(kind) {
  const L = LEVEL[kind] ?? -14, cut = L > 0;
  const nose = 0, shiftEnd = 48, accEnd = 108, taperEnd = 192, accOut = -(W + 3.1);
  // the ramp: no steeper than about 8.5% at its middle (a smoothstep's slope is 1.5x the mean)
  const rampLen = Math.max(110, Math.ceil(1.5 * Math.abs(L) / 0.085 / 6) * 6);
  const lotEnd = nose - rampLen, gF = lotEnd - 45, gB = gF - 16;
  // the ramp's own lane: city and port beside the viaduct's fascia (a verge for its lamp posts
  // first); in the cutting on a shelf behind a wall, under the cutting's far edge. 4.4 m
  // between the barriers on every lot (round 2: the cutting's lane was 3.8 m, kept clear of
  // the world's ground at the top of the cutting, which is now cut back behind the ramp's
  // parapet: entryWorldSpec's ground)
  const rampIn = cut ? -(EDGE + 0.61) : -(EDGE + 0.7), rampOut = rampIn - 4.4;
  const lotOut = -58, lotIn = cut ? -15.75 : rampIn, open = Math.floor((lotEnd - 20) / 6) * 6;   // in the cutting the lot opens onto the ramp's lane only near its end (on a 6 m ring)
  const gar = { z0: gB, z1: gF, lat0: -38, lat1: -26, door0: -34.75, door1: -29.25, wall: 0.4, front: 0.3, height: 5.2 };
  const spawn = { z: gF - 5.4, lat: -32 };
  const EA = gB - 20, EB = taperEnd + 18;

  const out = (z) => {                                          // the drivable area's outer edge from the nose on
    if (z <= nose) return rampOut;
    if (z <= shiftEnd) return rampOut + (accOut - rampOut) * smooth((z - nose) / (shiftEnd - nose));
    if (z <= accEnd) return accOut;
    if (z <= taperEnd) return accOut + (-W - accOut) * (z - accEnd) / (taperEnd - accEnd);
    return -W;
  };
  // Height of the entry's surface over the road (lat < -W): the lot's level, then the ramp.
  const level = (z) => (z <= lotEnd ? L : z >= nose ? 0 : L * (1 - smooth((z - lotEnd) / (nose - lotEnd))));
  const slope = (z) => (z <= lotEnd || z >= nose ? 0 : -L * dsmooth((z - lotEnd) / (nose - lotEnd)) / (nose - lotEnd));

  // The drivable area in road space, [z, lat] round its edge; an edge whose first point has
  // open set is not a wall (where the highway runs on past the entry stretch).
  const P = [];
  const pt = (z, lat, o = false) => P.push({ z, lat, open: o });
  pt(EA, W, true);                                 // across the highway at the near end (open)
  pt(EA, -W);
  pt(nose, -W);                                    // our right barrier, up to the nose
  pt(nose, rampIn);                                // the nose's end
  if (cut) { pt(open, rampIn); pt(open, lotIn); }  // the ramp's lane back to where the lot opens onto it
  pt(gF, lotIn);
  pt(gF, gar.door1); pt(gF - gar.front, gar.door1);                        // the garage: door jamb,
  pt(gF - gar.front, gar.lat1 - gar.wall); pt(gB + gar.wall, gar.lat1 - gar.wall);   // inside,
  pt(gB + gar.wall, gar.lat0 + gar.wall); pt(gF - gar.front, gar.lat0 + gar.wall);
  pt(gF - gar.front, gar.door0); pt(gF, gar.door0);                        // the other jamb
  pt(gF, lotOut); pt(lotEnd, lotOut);              // the lot's far side
  pt(lotEnd, rampOut);                             // the lot's front kerb, to the ramp's outer barrier
  for (let z = nose; z < taperEnd; z += 6) pt(z, out(z));
  pt(taperEnd, -W);
  pt(EB, -W, true);                                // across the highway at the far end (open)
  pt(EB, W);                                       // and back along the left barrier
  const edges = edgesOf(P);

  // the part off the highway (garage, lot, ramp, the merge's lane), for the map
  const i0 = P.findIndex((p) => p.z === nose && p.lat === -W), i1 = P.findIndex((p) => p.z === taperEnd && p.lat === -W);
  const outline = P.slice(i0, i1 + 1).map((p) => [p.z, p.lat]);

  return {
    outline,
    kind, level: L, cut, nose, shiftEnd, accEnd, taperEnd, accOut, rampLen, lotEnd, gF, gB, rampIn, rampOut,
    lotIn, lotOut, open, gar, spawn, EA, EB, poly: P, edges, out, surface: level, slope,
    lane: { center: (rampIn + rampOut) / 2, width: Math.abs(rampOut - rampIn) },
    laneW: LANE, W, EDGE,
  };
}

// What the world needs to leave room for the entry (World.reseed): z ranges and boxes in road
// space (lat negative on our right, heights over the road).
export function entryWorldSpec(lay, cars) {
  if (lay.park) return parkWorldSpec(lay, cars);
  const L = lay.level;
  return {
    level: L,
    z0: lay.gB - 14, z1: lay.taperEnd + 14,                      // nothing of the world's on our right in here...
    far: 70,                                                     // ...out to this far from the centreline,
    yLo: Math.min(L, 0) - 1.5, yHi: Math.max(L, 0) + 40,         // between these heights
    gap: [lay.nose, lay.taperEnd],                               // no barrier
    wall: lay.cut ? [lay.open, lay.taperEnd] : null,              // the cutting's wall taken out (the entry's own walls stand there)
    lamps: lay.cut ? [lay.open - 8, lay.taperEnd + 4] : [lay.nose - 2, lay.taperEnd + 4],   // our right-hand lamp posts left out
    // in the cutting, the world's ground at its top starts this far out (inside the ramp's
    // parapet: its inner edge would otherwise stand over the ramp's lane), for open < z < taperEnd
    ground: lay.cut ? [lay.open, lay.taperEnd, -(lay.rampOut - 0.85)] : null,
    keep: [lay.gB - 60, lay.taperEnd + 60],                      // no flyover or gantry
    // what the entry itself covers, [z0, z1, lat0, lat1] (lat: metres to our right of the
    // centreline): the garage and the lot, and the ramp and the merge. The open-country zones
    // (js/zones/) keep only these clear, so their woods stand round the lot (api.clear)
    foot: [[lay.gB - 4, lay.lotEnd + 3, EDGE, -lay.lotOut + 4], [lay.lotEnd, lay.taperEnd + 6, EDGE, -lay.rampOut + 3]],
    cars: cars || [],                                            // parked cars for the lot: [lat, z, yaw, model, r, g, b]
  };
}

// The lot's bays (entry.js draws their lines and parks cars in them): a row along its far side
// (cars nose to the fence), and a short row each side of the garage along the back. { lat, z,
// yaw, side } of each bay's middle. (Entry._bays until the exits came, 2026-11-21.)
export function lotBays(L) {
  if (L.park) return L.park.bays;
  const B = [];
  for (let z = L.gF + 7.5; z < L.lotEnd - 4; z += 2.7) B.push({ lat: L.lotOut + 2.9, z, yaw: -Math.PI / 2, side: 'far' });
  for (let lat = L.gar.lat0 - 2.4; lat > L.lotOut + 7.5; lat -= 2.7) B.push({ lat, z: L.gF + 2.9, yaw: Math.PI, side: 'back' });
  const nearIn = Math.min(L.lotIn, -16.5) - 1.6;
  for (let lat = L.gar.lat1 + 2.4; lat < nearIn; lat += 2.7) B.push({ lat, z: L.gF + 2.9, yaw: Math.PI, side: 'back' });
  return B;
}
// Parked cars for the lot's bays, from a seed: [lat, z, yaw, model, r, g, b, seed] (entryWorldSpec's cars).
export function lotCars(L, seed) {
  let s = (seed ^ 0x5bd1e995) >>> 0;
  const r = () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
  const cols = [[0.82, 0.83, 0.85], [0.6, 0.62, 0.65], [0.1, 0.1, 0.11], [0.03, 0.03, 0.035], [0.45, 0.06, 0.05], [0.06, 0.12, 0.32], [0.3, 0.32, 0.3], [0.85, 0.84, 0.8]];
  const out = [];
  for (const b of lotBays(L)) {
    if (r() > 0.55 || b.free) continue;
    const c = cols[Math.floor(r() * cols.length)];
    out.push([b.lat, b.z, b.yaw + (r() < 0.15 ? Math.PI : 0) + (r() - 0.5) * 0.06, Math.floor(r() * 6), c[0], c[1], c[2], r()]);
  }
  return out;
}

// ---------------------------------------------------------------- the car park

// The lot of the highway everybody shares (the loop, always in the city): where a drive begins and
// people meet (docs/shared-highway-plan.md, "The car park"; the plan of it is the Roblox version's
// Lot.luau). The garage at the back, left of the middle; the ramp ahead, on the left; rows of bays
// (races start from the menu now, not from boxes along the front: docs/lobbies-plan.md). It is an
// entryLayout (the same ramp, merge and garage) with a bigger lot, and what stands in it:
//   park.bays    as lotBays; `free` ones are kept empty, for the players (park.bay(i))
//   park.back, park.side, park.right, park.mouth, park.mouthEnd: its edges (below)
//   solids       [{ z, lat, hz, hl }]: what can be run into, on the lot (posts, islands; and the
//                parked cars, parkSolids), half sizes along the road and across it
const PARK = {
  back: -348,          // z of its back edge, right of `side`
  side: -50,           // lat: the edge steps back there, behind the garage's front
  right: -134,         // lat of its far edge
  face: -322,          // z of the garage's front, and of the edge left of `side`
  mouth: -20,          // lat of the ramp's right side where it leaves the lot
  mouthLen: 48,        // metres over which it narrows to the ramp's own width
  front: -263,         // z of the double row along the front, where the race boxes were (nose to nose there)
  lamps: [-58.5, -74, -89.5, -105, -120.5],      // lat of the front's lamps, 7.75 m to each side of these
};
export function carParkLayout() {
  const B = entryLayout('city'), p = PARK;
  const { nose, lotEnd, rampIn, rampOut, taperEnd, EB } = B;
  const gF = p.face, gB = gF - 16, EA = p.back - 20, mouthEnd = lotEnd + p.mouthLen;
  const gar = { ...B.gar, z0: gB, z1: gF }, spawn = { z: gF - 5.4, lat: -32 };
  const right = (z) => (z >= mouthEnd ? rampOut : z <= lotEnd ? p.mouth : p.mouth + (rampOut - p.mouth) * smooth((z - lotEnd) / p.mouthLen));      // the ramp's right side
  const out = (z) => (z <= nose ? right(z) : B.out(z));

  const P = [], pt = (z, lat, o = false) => P.push({ z, lat, open: o });
  pt(EA, W, true);
  pt(EA, -W);
  pt(nose, -W);
  pt(nose, rampIn);
  pt(gF, rampIn);
  pt(gF, gar.door1); pt(gF - gar.front, gar.door1);                        // the garage, as entryLayout
  pt(gF - gar.front, gar.lat1 - gar.wall); pt(gB + gar.wall, gar.lat1 - gar.wall);
  pt(gB + gar.wall, gar.lat0 + gar.wall); pt(gF - gar.front, gar.lat0 + gar.wall);
  pt(gF - gar.front, gar.door0); pt(gF, gar.door0);
  pt(gF, p.side); pt(p.back, p.side);              // back beside it
  pt(p.back, p.right); pt(lotEnd, p.right);        // the far corner, the front
  pt(lotEnd, p.mouth);
  for (let z = lotEnd + 6; z < mouthEnd; z += 6) pt(z, right(z));
  for (let z = mouthEnd; z < nose; z += 60) pt(z, rampOut);
  for (let z = nose; z < taperEnd; z += 6) pt(z, out(z));
  pt(taperEnd, -W);
  pt(EB, -W, true);
  pt(EB, W);
  const i0 = P.findIndex((q) => q.z === nose && q.lat === -W), i1 = P.findIndex((q) => q.z === taperEnd && q.lat === -W);

  // ---- bays: a row of empty ones for the players facing the front, two double rows, and one along the back
  const bays = [], islands = [];
  const col = (i) => -62 - 3.3 * i;
  for (let i = 0; i < 20; i++) bays.push({ lat: col(i), z: -291.4, yaw: 0, side: 'free', free: true, len: 5.6 });
  // (the front's islands have no lamps of their own: the lamps along the front wall light them)
  for (const [z, side] of [[-320, 'mid'], [p.front, 'front']]) for (let i = 0; i < 20; i++) {
    if (i === 0 || i === 10 || i === 19) { islands.push({ z, lat: col(i), hz: 5.9, hl: 1.5, ...(side === 'front' ? { front: true } : {}) }); continue; }
    bays.push({ lat: col(i), z: z + 2.8, yaw: 0, side, len: 5.6 }, { lat: col(i), z: z - 2.8, yaw: Math.PI, side, len: 5.6 });
  }
  for (let i = 0; i < 21; i++) bays.push({ lat: col(i) + 1.65, z: p.back + 2.9, yaw: Math.PI, side: 'rear', len: 5.8 });
  islands.push({ z: -298, lat: -54.6, hz: 7, hl: 1.5, way: true });          // and between the way out and the bays
  // the islands, and bollards on the corners that stick out into it
  const solids = islands.map((s) => ({ ...s }));
  for (const [z, lat] of [[lotEnd - 0.1, p.mouth - 0.2], [gF - 0.1, p.side + 0.1], [gF + 0.15, gar.door0 - 0.45], [gF + 0.15, gar.door1 + 0.45]]) solids.push({ z, lat, hz: 0.22, hl: 0.22, bollard: true });

  return {
    ...B, gF, gB, gar, spawn, EA, poly: P, edges: edgesOf(P), out, outline: P.slice(i0, i1 + 1).map((q) => [q.z, q.lat]),
    lotOut: p.right, lotIn: rampIn, solids,
    // across the top of the ramp once the car has merged (EntryPhysics.shutRamp): facing the highway
    gate: { z: nose, lat: -W, tz: 0, tl: -1, len: -rampOut - W, nz: 1, nl: 0 },
    park: {
      back: p.back, side: p.side, right: p.right, mouth: p.mouth, mouthEnd, rampRight: right, bays, islands, lamps: p.lamps,
      // where the player with that number (0, 1, ...) is put down, nose to the front: { z, lat }
      bay: (i) => { const b = bays[((i % 20) + 20) % 20]; return { z: b.z, lat: b.lat }; },
    },
  };
}
// What can be run into there, with the parked cars (lotCars) in their bays.
export function parkSolids(lay, cars) {
  return lay.solids.concat(cars.map((c) => { const across = Math.abs(Math.sin(c[2])) > 0.7; return { z: c[1], lat: c[0], hz: across ? 0.95 : 2.25, hl: across ? 2.25 : 0.95, car: true }; }));
}
// What the world leaves room for (World.reseed): more of it beside the lot than beside the ramp, so
// that the city stands close to the ramp. trees: [lat, z, height, cell], heads: the lamps that light
// them, [lat, z, height over the road].
function parkWorldSpec(lay, cars) {
  const K = lay.park, L = lay.level;
  return {
    level: L, z0: K.back - 14, z1: lay.taperEnd + 14, far: 42,
    wide: [K.back - 14, lay.lotEnd + 14, -K.right + 5],            // (z0, z1, far): out to there beside the lot
    yLo: Math.min(L, 0) - 1.5, yHi: 40,
    gap: [lay.nose, lay.taperEnd], wall: null, lamps: [lay.nose - 2, lay.taperEnd + 4], ground: null,
    keep: [K.back - 60, lay.taperEnd + 60],
    foot: [[K.back - 4, lay.lotEnd + 3, EDGE, -K.right + 4], [lay.lotEnd, lay.taperEnd + 6, EDGE, -lay.rampOut + 3]],
    cars: cars || [], trees: parkTrees(lay), heads: parkLamps(lay).map((h) => [h.hx, h.hz === undefined ? h.z : h.hz, L + h.H]),
  };
}
// The lamps of the lot: { z, lat } of the post, (hz, hx) of the head over the ground, H its height.
export function parkLamps(lay) {
  const K = lay.park, out = [], lats = K.lamps;
  // along the front, every 15.5 m: a post behind the kerb, its arm out over the lot
  for (const lat of [lats[0] + 7.75, ...lats.map((l) => l - 7.75)]) out.push({ z: lay.lotEnd + 0.75, lat, hx: lat, hz: lay.lotEnd - 2.6, H: 9.5 });
  // on the islands, a head each way (but the front's)
  for (const i of K.islands) if (!i.front) for (const d of [-1, 1]) out.push({ z: i.z, lat: i.lat, hx: i.lat, hz: i.z + d * 3, H: 10.5, post: d < 0 });
  // along the back, and by the garage's corner
  for (const lat of [-72, -112]) out.push({ z: K.back - 0.75, lat, hx: lat, hz: K.back + 2.6, H: 9.5 });
  out.push({ z: lay.gF - 0.75, lat: -17.5, hx: -17.5, hz: lay.gF + 2.6, H: 9.5 }, { z: -286, lat: -11.85, hx: -15, H: 9.5 });
  return out;
}
// Its planting: [lat, z, height, cell of the world's tree kit (0, 1 street trees, 8, 10, 11 shrubs), tint].
export function parkTrees(lay) {
  const K = lay.park, out = [];
  let s = 1234567;
  const r = () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
  const tree = (lat, z, h) => out.push([lat, z, h, r() < 0.6 ? 0 : 1, 0.85 + r() * 0.25]);
  const bush = (lat, z, h) => out.push([lat, z, h * (0.85 + r() * 0.3), r() < 0.5 ? 10 : 11, 0.8 + r() * 0.25]);
  // a hedge with trees in it, outside the wall, all round
  const hedge = (za, la, zb, lb, every, h = 2.1) => {
    const len = Math.hypot(zb - za, lb - la), n = Math.round(len / 1.5);
    for (let i = 0; i <= n; i++) bush(la + (lb - la) * i / n + (r() - 0.5) * 0.4, za + (zb - za) * i / n + (r() - 0.5) * 0.4, h);
    for (let d = every / 2; every && d < len; d += every) tree(la + (lb - la) * d / len + (r() - 0.5), za + (zb - za) * d / len + (r() - 0.5), 8 + r() * 4);
  };
  hedge(lay.lotEnd + 3, K.mouth - 4, lay.lotEnd + 3, K.right - 3, 0, 2.9);          // (no trees in it: they stand behind it)
  for (let lat = K.mouth - 8; lat > K.right; lat -= 9) tree(lat + (r() - 0.5) * 3, lay.lotEnd + 9 + r() * 2, 8 + r() * 4);
  hedge(lay.gF - 2, lay.lotIn - 1.6, lay.gF - 2, lay.gar.lat1 + 1.6, 0); hedge(lay.gF - 2, lay.gar.lat0 - 1.6, lay.gF - 2, K.side + 2, 0);
  hedge(lay.gF - 2, K.side + 2, K.back - 2, K.side + 2, 12);
  hedge(lay.lotEnd + 1, K.right - 3, K.back - 3, K.right - 3, 13, 2.8);
  hedge(K.back - 3, K.right, K.back - 3, K.side + 0.5, 14, 2.8);
  for (const i of K.islands) { for (const d of [-4, 4]) tree(i.lat, i.z + d * 0.95, 7 + r() * 2); for (const d of [-2.4, -1.1, 1.1, 2.4]) bush(i.lat + (r() - 0.5) * 0.6, i.z + d, 0.8); }
  return out;
}

// ---------------------------------------------------------------- exits (safehouses)

// An exit: the entry mirrored along the road (z -> zNose - z), so the car meets it in the order
// diverge (the taper off the slow lane), deceleration lane, nose (where the ramp's lane leaves
// the highway), the ramp down (or, out of the cutting, up) to the land's level, the lot, and the
// garage at its far end with its door toward the arriving car. Every number is the entry's
// (the nose's shift, the lane, the taper, the ramp's length by level, the lot, the garage).
// zNose is put on the world's 6 m ring (the cutting's wall and ground are cut back on its rings).
// Returns what entryLayout returns that the physics and the map use (poly, edges, surface,
// slope, EA, EB, W, outline, level, cut, gar, lane), in absolute z, and:
//   zNose, zDiverge (where the taper starts: the first point the car can leave the slow lane),
//   door { z, lat0, lat1, zOuter } (z: the inside face of the front wall, the plane crossed to be
//   inside), inside(z, lat, margin = 0) (a point in the garage, margin metres past the door),
//   rejoin { z, lat } (the slow lane past the exit), park { z, lat } (a bay inside, facing in),
//   exit: true, base (the entry layout it mirrors, in the entry's own z).
// The entry's names keep their meaning mirrored: nose, shiftEnd (the lane fully beside the
// slow lane from here on, going backwards), accEnd (the deceleration lane's start after the
// taper), taperEnd (= zDiverge), lotEnd (the ramp's foot, where the lot begins), gF (the
// garage's door side), gB (its back), open.
export function exitLayout(kind, zNose) {
  const B = entryLayout(kind), n0 = Math.round(zNose / 6) * 6, Z = (z) => n0 - z;
  const Q = B.poly, n = Q.length, P = [];
  for (let j = 0; j < n; j++) { const q = Q[n - 1 - j]; P.push({ z: Z(q.z), lat: q.lat, open: Q[(n - 2 - j + n) % n].open }); }
  const edges = edgesOf(P);
  const G = B.gar;
  const gar = { z0: Z(G.z1), z1: Z(G.z0), lat0: G.lat0, lat1: G.lat1, door0: G.door0, door1: G.door1, wall: G.wall, front: G.front, height: G.height };
  const door = { z: gar.z0 + gar.front, zOuter: gar.z0, lat0: G.door0, lat1: G.door1 };
  const inside = (z, lat, margin = 0) => z > door.z + margin && z < gar.z1 - gar.wall && lat > gar.lat0 + gar.wall && lat < gar.lat1 - gar.wall;
  // a wall across the door's opening (EntryPhysics.setDoorClosed), facing the lot
  const doorEdge = { z: gar.z0, lat: G.door0, tz: 0, tl: 1, len: G.door1 - G.door0, nz: -1, nl: 0 };
  const EA = Z(B.EB), EB = Z(B.EA);
  return {
    exit: true, base: B, kind, level: B.level, cut: B.cut,
    zNose: n0, zDiverge: Z(B.taperEnd),
    nose: n0, shiftEnd: Z(B.shiftEnd), accEnd: Z(B.accEnd), taperEnd: Z(B.taperEnd), accOut: B.accOut, rampLen: B.rampLen,
    lotEnd: Z(B.lotEnd), gF: Z(B.gF), gB: Z(B.gB), rampIn: B.rampIn, rampOut: B.rampOut, lotIn: B.lotIn, lotOut: B.lotOut, open: Z(B.open),
    gar, door, doorEdge, inside,
    park: { z: Z(B.spawn.z), lat: B.spawn.lat },
    rejoin: { z: EB + 30, lat: -2 * LANE },
    EA, EB, poly: P, edges,
    out: (z) => B.out(Z(z)),
    surface: (z) => B.surface(Z(z)),
    slope: (z) => -B.slope(Z(z)),
    outline: B.outline.map(([z, lat]) => [Z(z), lat]).reverse(),
    lane: B.lane, laneW: LANE, W, EDGE,
  };
}

// The way off the highway and into a safehouse (an exitLayout): the middle of it across the road at
// z, from the slow lane, along the exit lane, down the ramp and across the lot to the garage's door.
// The rivals drive it (bounty.js) and the arrows on the road point along it (exits.js).
export function wayIn(L, z) {
  const door = (L.gar.door0 + L.gar.door1) / 2;
  const way = [[L.zDiverge + 8, -2 * LANE], [L.accEnd + 8, -12.4], [L.shiftEnd, -12.4], [L.zNose, L.lane.center], [L.lotEnd, L.lane.center], [L.gF - 12, door], [L.gB, door]];
  if (z <= way[0][0]) return way[0][1];
  for (let i = 1; i < way.length; i++) {
    const a = way[i - 1], b = way[i];
    if (z < b[0]) return a[1] + (b[1] - a[1]) * (z - a[0]) / (b[0] - a[0]);
  }
  return door;
}

// Parked cars for an exit's lot (the entry's bays mirrored; yaw turned with them), from a seed
// (default: from where the nose is). Absolute z, as exitWorldSpec wants them.
export function exitCars(lay, seed = (lay.zNose * 2654435761) >>> 0) {
  const n0 = lay.zNose;
  return lotCars(lay.base, seed).map((c) => { const o = c.slice(); o[1] = n0 - c[1]; o[2] = Math.PI - c[2]; return o; });
}

// What the world needs to leave room for an exit (World.addRoom): entryWorldSpec's shape, in
// absolute z, mirrored, plus `boxes`: over the deceleration lane, whatever of the world's stands
// over our shoulder and barrier (a direction sign on its cantilever, a phone, a top rail) goes
// with the barrier. cars: as exitCars (the default).
export function exitWorldSpec(lay, cars) {
  const b = entryWorldSpec(lay.base, []), Z = (z) => lay.zNose - z, flip = (r) => (r ? [Z(r[1]), Z(r[0])] : null);
  return {
    level: b.level, exit: true,
    z0: Z(b.z1), z1: Z(b.z0), far: b.far, yLo: b.yLo, yHi: b.yHi,
    gap: flip(b.gap), wall: flip(b.wall), lamps: flip(b.lamps),
    ground: b.ground ? [Z(b.ground[1]), Z(b.ground[0]), b.ground[2]] : null,
    keep: flip(b.keep),
    foot: b.foot.map((f) => [Z(f[1]), Z(f[0]), f[2], f[3]]),
    // [z0, z1, lat0, lat1, y0, y1] in the world's terms (lat: metres to our right of the centreline)
    boxes: [[Z(b.gap[1]) - 6, Z(b.gap[0]) + 6, 6.9, EDGE + 0.95, -1, 9.5]],
    cars: cars || exitCars(lay),
  };
}

// The z range an exit with its nose at zNose takes (exitWorldSpec's z0, z1) on `kind` of land,
// or, without a kind, on whichever land needs the most (for World.roomSiteOk before the land is known).
export function exitSpan(zNose, kind) {
  const kinds = kind ? [kind] : LAND;
  let a = Infinity, b = -Infinity;
  for (const k of kinds) { const s = exitWorldSpec(exitLayout(k, zNose), []); a = Math.min(a, s.z0); b = Math.max(b, s.z1); }
  return [a, b];
}

// The car's physics on the entry stretch (Vehicle.entry). Pure numbers: a Vehicle-like v
// with x, z, yaw, vx, vz, width, length, yawRate, events, and the road (centerX, heading,
// height, grade).
export class EntryPhysics {
  constructor(layout, road) {
    this.lay = layout; this.road = road;
    this.on = true;
    this.doorClosed = false; this._walls = null;
    this.loop = 0;             // the car park's: the loop's length, so that surface() knows it a lap later too
    this.soft = false;         // and while the car is in it: what it runs into does it no harm ('bump', not 'wall')
    this.solids = layout.solids || null;
  }
  // The car has merged: the ramp is shut behind it (the car park; layout.gate).
  shutRamp() { this._walls = this.lay.edges.concat([this.lay.gate]); this.doorClosed = true; this.soft = false; this.solids = null; }
  // A wall across the garage's door opening (a safehouse shut while the police can see the
  // car). Default open. The car already inside is not affected (it is behind the wall).
  setDoorClosed(closed) {
    this.doorClosed = !!closed;
    if (this.doorClosed && !this._walls) {
      const L = this.lay, G = L.gar;
      const d = L.doorEdge || { z: G.z1, lat: G.door0, tz: 0, tl: 1, len: G.door1 - G.door0, nz: 1, nl: 0 };
      this._walls = L.edges.concat([d]);
    }
  }
  active(z) { return this.on && z >= this.lay.EA && z <= this.lay.EB; }
  // height of the drivable surface over the road at (z, lat)
  rel(z, lat) { return lat < -this.lay.W ? this.lay.surface(z) : 0; }
  surface(z, lat) {
    const h = this.road.height(z);
    if (this.loop) { const q = z - this.loop * Math.round(z / this.loop); return q >= this.lay.EA && q <= this.lay.EB ? h + this.rel(q, lat) : h; }
    return this.active(z) ? h + this.rel(z, lat) : h;
  }
  grade(z, lat) { const g = this.road.grade(z); return this.active(z) && lat < -this.lay.W ? g + this.lay.slope(z) : g; }

  // The walls: every edge of the drivable area, as Vehicle.collideWalls treats the barriers.
  // Returns false off the entry stretch (the car then meets the highway's own barriers).
  collide(v, dt) {
    if (!this.active(v.z)) return false;
    if (!this.soft) return this._walled(v, dt);
    const n = v.events.length, off = v.x - this.road.centerX(v.z) < -this.lay.W + 2;
    if (this.solids) this._solid(v, dt);
    this._walled(v, dt);
    if (off) for (let i = n; i < v.events.length; i++) if (v.events[i].type === 'wall') v.events[i].type = 'bump';
    return true;
  }
  // What stands on the lot (the car park's posts, islands and parked cars): the car, a box turned as
  // it is, is pushed out of each the shortest way and loses its speed into it.
  _solid(v, dt) {
    const r = this.road, h = r.heading(v.z), ch = Math.cos(h), sh = Math.sin(h), rel = v.yaw - h;
    const fz = Math.cos(rel), fl = Math.sin(rel), hl = v.length / 2, hw = v.width / 2;
    const ez = hl * Math.abs(fz) + hw * Math.abs(fl), el = hl * Math.abs(fl) + hw * Math.abs(fz);      // the car's reach along the road, across it
    let lat = v.x - r.centerX(v.z);
    for (const s of this.solids) {
      const dz = v.z - s.z, dl = lat - s.lat;
      const oz = ez + s.hz - Math.abs(dz), ol = el + s.hl - Math.abs(dl);
      if (oz <= 0 || ol <= 0) continue;
      // and along the car's own two ways
      const df = dz * fz + dl * fl, ds = -dz * fl + dl * fz;
      const of = hl + s.hz * Math.abs(fz) + s.hl * Math.abs(fl) - Math.abs(df), os = hw + s.hz * Math.abs(fl) + s.hl * Math.abs(fz) - Math.abs(ds);
      if (of <= 0 || os <= 0) continue;
      const m = Math.min(oz, ol, of, os);
      let nz, nl;
      if (m === oz) { nz = Math.sign(dz) || 1; nl = 0; } else if (m === ol) { nz = 0; nl = Math.sign(dl) || 1; }
      else if (m === of) { const g = Math.sign(df) || 1; nz = fz * g; nl = fl * g; } else { const g = Math.sign(ds) || 1; nz = -fl * g; nl = fz * g; }
      const pz = nz * m, pl = nl * m;
      v.z += pz * ch - pl * sh; v.x += pz * sh + pl * ch;
      lat = v.x - r.centerX(v.z);
      const along = v.vx * sh + v.vz * ch, across = v.vx * ch - v.vz * sh, vn = -(along * nz + across * nl);
      if (vn <= 0) continue;
      const k = vn * (vn > 3 ? 1.15 : 1), a = along + nz * k, c = across + nl * k, g = Math.max(0, 1 - 2.5 * dt);
      v.vx = (a * sh + c * ch) * g; v.vz = (a * ch - c * sh) * g;
      v.yawRate *= 0.6;
      if (vn > 1.2) v.events.push({ type: 'wall', intensity: vn, side: nl < -0.5 ? 1 : nl > 0.5 ? -1 : 0 });
    }
  }
  _walled(v, dt) {
    const r = this.road, h = r.heading(v.z), ch = Math.cos(h), sh = Math.sin(h);
    let lat = v.x - r.centerX(v.z);
    const rel = v.yaw - h, fz = Math.cos(rel), fl = Math.sin(rel);           // forward in road space
    const hl = v.length / 2, hw = v.width / 2;
    let hit = 0, side = 0, scr = 0;
    for (const e of (this.doorClosed ? this._walls : this.lay.edges)) {
      const dz = v.z - e.z, dl = lat - e.lat;
      const d = dz * e.nz + dl * e.nl;                                 // into the area from the edge
      if (d < -0.5) continue;                                        // well behind it: a wall facing elsewhere
      const ext = hl * Math.abs(fz * e.nz + fl * e.nl) + hw * Math.abs(-fl * e.nz + fz * e.nl);
      if (d >= ext) continue;
      const t = dz * e.tz + dl * e.tl;
      if (t < -0.2 || t > e.len + 0.2) continue;
      const pen = ext - d;
      // push out along the normal (road space to world: z along the heading, lat across it)
      const pz = e.nz * pen, pl = e.nl * pen;
      v.z += pz * ch - pl * sh; v.x += pz * sh + pl * ch;
      lat = v.x - r.centerX(v.z);
      // speed into the wall, in road space
      const along = v.vx * sh + v.vz * ch, across = v.vx * ch - v.vz * sh;
      const vn = -(along * e.nz + across * e.nl);
      let vt = along * e.tz + across * e.tl;
      if (vn > 0) {
        const bounce = vn > 3 ? 0.18 : 0;
        vt *= 1 - Math.min(0.45, vn * 0.022);
        const vnOut = vn * bounce;
        const na = e.tz * vt + e.nz * vnOut, nc = e.tl * vt + e.nl * vnOut;
        v.vx = na * sh + nc * ch; v.vz = na * ch - nc * sh;
        if (vn > 1.2) v.events.push({ type: 'wall', intensity: vn, side: e.nl < -0.5 ? 1 : e.nl > 0.5 ? -1 : 0, lat: e.lat + e.tl * Math.max(0, Math.min(e.len, t)) });
        v.yawRate *= 0.5;
      }
      // grinding: friction along the wall and the nose pulled parallel to it
      const fr = 3.2 * dt;
      if (Math.abs(vt) > fr) { const a2 = -e.tz * Math.sign(vt) * fr, c2 = -e.tl * Math.sign(vt) * fr; v.vx += a2 * sh + c2 * ch; v.vz += a2 * ch - c2 * sh; }
      const wa = Math.atan2(e.tl, e.tz), wr = Math.atan2(Math.sin(rel - wa), Math.cos(rel - wa));
      const facing = Math.abs(wr) < Math.PI / 2 ? 0 : Math.PI * Math.sign(wr);
      if (Math.abs(wr - facing) < 0.7) v.yaw -= (wr - facing) * Math.min(1, 7 * dt);     // not when it meets the wall head on
      hit++; scr = Math.max(scr, Math.min(1, Math.abs(vt) / 12));
      side = e.nl < -0.5 ? 1 : e.nl > 0.5 ? -1 : side;
      v.wallLat = e.lat + e.tl * Math.max(0, Math.min(e.len, t));
    }
    if (hit) {
      v.wallSide = side || v.wallSide || -1; v.wallTime += dt;
      v.scrape += (scr - v.scrape) * Math.min(1, 10 * dt);
    } else {
      v.scrape = Math.max(0, v.scrape - 6 * dt);
      if (v.scrape === 0) { v.wallSide = 0; v.wallTime = 0; }
    }
    return true;
  }

  // Where a reset puts the car: in the lot ahead of the garage, on the ramp's lane, or after
  // the nose in the slow lane. { z, lat }, or null when the car is on the highway.
  resetPose(z, lat) {
    const L = this.lay;
    if (!this.active(z) || lat >= -L.W) return null;
    if (L.exit) {
      // an exit: in the deceleration lane where it is a lane wide (else the slow lane), on the
      // ramp's lane, or in the lot short of the garage
      if (z <= L.nose) {
        const B = L.base, bz = L.zNose - z, o = L.out(z);
        const inner = B.rampIn - 0.3 + (-9.25 - (B.rampIn - 0.3)) * smooth(bz / B.shiftEnd);   // the lane's left line (entry.js)
        return o < -12.6 ? { z, lat: (o + inner) / 2 } : { z, lat: -2 * LANE };
      }
      if (z > L.lotEnd) return { z: Math.min(z, L.gF - 6), lat: (Math.min(L.lotIn, -16.5) + L.lotOut) / 2 };
      return { z, lat: L.lane.center };
    }
    if (z >= L.nose) return { z, lat: -2 * LANE };
    if (L.park && z < L.lotEnd + 4) {        // the car park: where it is, clear of the edges; in the garage, or behind its line, out in front of that
      const K = L.park, z0 = lat > K.side - 3 ? L.gF + 4 : K.back + 10;
      return { z: Math.max(z0, Math.min(L.lotEnd - 4, z)), lat: Math.max(K.right + 4, Math.min(L.rampIn - 4, lat)) };
    }
    if (z < L.lotEnd) return { z: Math.max(z, L.gF + 6), lat: (Math.min(L.lotIn, -16.5) + L.lotOut) / 2 };
    return { z, lat: L.lane.center };
  }
}

// Several rooms off the highway at once (the entry and the exits ahead): the same interface as
// EntryPhysics (Vehicle.entry), handed to whichever member is active at z (at most one is: the
// rooms never overlap). Members are EntryPhysics (or anything with that interface).
export class RoomsPhysics {
  constructor(road) { this.road = road; this.list = []; this.on = true; }
  add(phys) { if (phys && !this.list.includes(phys)) this.list.push(phys); return phys; }
  remove(phys) { const i = this.list.indexOf(phys); if (i >= 0) this.list.splice(i, 1); }
  clear() { this.list.length = 0; }
  at(z) {
    if (!this.on) return null;
    for (let i = 0; i < this.list.length; i++) if (this.list[i].active(z)) return this.list[i];
    return null;
  }
  active(z) { return !!this.at(z); }
  rel(z, lat) { const p = this.at(z); return p ? p.rel(z, lat) : 0; }
  surface(z, lat) { const p = this.at(z); return p ? p.surface(z, lat) : this.road.height(z); }
  grade(z, lat) { const p = this.at(z); return p ? p.grade(z, lat) : this.road.grade(z); }
  collide(v, dt) { const p = this.at(v.z); return p ? p.collide(v, dt) : false; }
  resetPose(z, lat) { const p = this.at(z); return p ? p.resetPose(z, lat) : null; }
  setDoorClosed(phys, closed) { phys.setDoorClosed(closed); }
}
