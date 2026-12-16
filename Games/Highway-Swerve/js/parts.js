// Parts (2026-12-11): what Customise sells besides paint and upgrades. Wheels, liveries,
// underglow, window tint, number plates and ride height, with the Roblox version's parts,
// prices and colors. Rules only: no three.js, no DOM (js/fit.js draws them).
//
// A part is bought once, with the game's own cash, and is then the player's on every car;
// its colors are free. None of them changes how a car drives.
//
// A car's fit is which part it has in each slot: { rims: 'five', rimsColor: 'gold', ... }.
// A slot that is not there is as the car came. It is saved at carState(id).fit; the parts
// owned are save.data.parts ({ 'rims.five': true }); the words on the plates save.data.word.

// metal, rough: how the wheel's metal takes the light (fit.js).
export const METALS = [
  { id: 'silver', name: 'Silver', hex: '#b9bec6', metal: 0.9, rough: 0.3 },
  { id: 'gunmetal', name: 'Gunmetal', hex: '#4b5058', metal: 0.85, rough: 0.34 },
  { id: 'black', name: 'Black', hex: '#121316', metal: 0.3, rough: 0.28 },
  { id: 'white', name: 'White', hex: '#ececea', metal: 0.05, rough: 0.3 },
  { id: 'chrome', name: 'Chrome', hex: '#dfe4ea', metal: 1, rough: 0.18 },
  { id: 'gold', name: 'Gold', hex: '#d2a136', metal: 0.9, rough: 0.28 },
  { id: 'bronze', name: 'Bronze', hex: '#8a5a34', metal: 0.85, rough: 0.34 },
  { id: 'red', name: 'Red', hex: '#c2261d', metal: 0.2, rough: 0.3 },
  { id: 'blue', name: 'Blue', hex: '#1f63e0', metal: 0.2, rough: 0.3 },
  { id: 'green', name: 'Green', hex: '#3ecf3e', metal: 0.2, rough: 0.3 },
  { id: 'purple', name: 'Purple', hex: '#7a3fe0', metal: 0.2, rough: 0.3 },
  { id: 'pink', name: 'Pink', hex: '#ff5fae', metal: 0.2, rough: 0.3 },
];
export const VINYLS = [
  { id: 'white', name: 'White', hex: '#f4f4f2' },
  { id: 'black', name: 'Black', hex: '#0e0f12' },
  { id: 'grey', name: 'Gray', hex: '#83888f' },
  { id: 'red', name: 'Red', hex: '#d3231c' },
  { id: 'orange', name: 'Orange', hex: '#ff7a1a' },
  { id: 'yellow', name: 'Yellow', hex: '#ffd21f' },
  { id: 'green', name: 'Green', hex: '#2fbf4f' },
  { id: 'cyan', name: 'Cyan', hex: '#2fd0ee' },
  { id: 'blue', name: 'Blue', hex: '#1f55d8' },
  { id: 'purple', name: 'Purple', hex: '#7a3fe0' },
  { id: 'pink', name: 'Pink', hex: '#ff4fa0' },
  { id: 'gold', name: 'Gold', hex: '#c9a227' },
];
// A banner is black unless asked to be something else: the vinyls with black first.
export const BANNERS = [VINYLS[1], VINYLS[0], ...VINYLS.slice(2)];
// A body kit's colors (js/kit.js). match: it is the car's own paint, whatever that is; carbon: woven
// carbon fibre. shine: gloss, or pearl for the metals. swatch: what Customise shows in place of hex.
export const KIT_COLORS = [
  { id: 'body', name: 'Body Color', hex: '#9aa0a8', match: true, swatch: 'conic-gradient(from 45deg, #d3231c 0 25%, #f2efe6 0 50%, #1f55d8 0 75%, #141518 0)' },
  { id: 'carbon', name: 'Carbon', hex: '#30333a', carbon: true, shine: 'carbon', swatch: 'repeating-conic-gradient(#1b1d21 0 25%, #4a4e57 0 50%) 0 0 / 0.42em 0.42em' },
  { id: 'black', name: 'Black', hex: '#141518', shine: 'gloss' },
  { id: 'silver', name: 'Silver', hex: '#b9bec6', shine: 'pearl' },
  { id: 'white', name: 'White', hex: '#ececea', shine: 'gloss' },
  { id: 'red', name: 'Red', hex: '#c2261d', shine: 'gloss' },
  { id: 'orange', name: 'Orange', hex: '#f0641e', shine: 'gloss' },
  { id: 'yellow', name: 'Yellow', hex: '#f2c21a', shine: 'gloss' },
  { id: 'green', name: 'Green', hex: '#3ecf3e', shine: 'gloss' },
  { id: 'blue', name: 'Blue', hex: '#1f63e0', shine: 'gloss' },
  { id: 'purple', name: 'Purple', hex: '#7a3fe0', shine: 'gloss' },
  { id: 'pink', name: 'Pink', hex: '#ff5fae', shine: 'gloss' },
  { id: 'gold', name: 'Gold', hex: '#d2a136', shine: 'pearl' },
];

// bikes: whether the two motorcycles take it. n (liveries): its number in the paint shader
// (fit.js HS_LIV_F). mesh (wheels): its mesh in assets/cars/rims.glb.
export const SLOTS = [
  { id: 'livery', name: 'Livery', bikes: false, colors: VINYLS, items: [
    { id: 'sideline', name: 'Sideline', price: 5000, n: 1 },
    { id: 'twin', name: 'Twin Stripes', price: 8000, n: 2 },
    { id: 'center', name: 'Center Stripe', price: 8000, n: 3 },
    { id: 'slash', name: 'Slash', price: 12000, n: 4 },
    { id: 'bolt', name: 'Bolt', price: 14000, n: 5 },
    { id: 'number', name: 'Lucky Seven', price: 15000, n: 6 },
    { id: 'dots', name: 'Dots', price: 18000, n: 7 },
    { id: 'checker', name: 'Checks', price: 20000, n: 8 },
    { id: 'splatter', name: 'Splatter', price: 24000, n: 9 },
    { id: 'shards', name: 'Shards', price: 28000, n: 10 },
    { id: 'contour', name: 'Contour', price: 32000, n: 11 },
    { id: 'drip', name: 'Drip', price: 40000, n: 12 },
    { id: 'flames', name: 'Flames', price: 50000, n: 13 },
  ] },
  { id: 'rims', name: 'Wheels', bikes: false, colors: METALS, items: [
    { id: 'steelie', name: 'Steelie', price: 5000, mesh: 'Steelie' },
    { id: 'five', name: 'Five', price: 6000, mesh: 'Five' },
    { id: 'needle', name: 'Needle', price: 8000, mesh: 'Needle' },
    { id: 'split', name: 'Split Ten', price: 10000, mesh: 'Split' },
    { id: 'fork', name: 'Fork', price: 14000, mesh: 'Fork' },
    { id: 'cyclone', name: 'Cyclone', price: 18000, mesh: 'Cyclone' },
    { id: 'dish', name: 'Deep Dish', price: 22000, mesh: 'Dish' },
    { id: 'wire', name: 'Wire', price: 26000, mesh: 'Wire' },
    { id: 'lattice', name: 'Lattice', price: 35000, mesh: 'Lattice' },
    { id: 'aero', name: 'Aero', price: 45000, mesh: 'Aero' },
    // The Roblox version sells these only for real money; here they cost game cash.
    { id: 'neon', name: 'Neon', price: 90000, mesh: 'Neon', lit: true },
  ] },
  // opacity, rough, metal, shine: the glass (fit.js): how much it hides, and how it mirrors.
  { id: 'tint', name: 'Tint', bikes: false, items: [
    { id: 'smoke', name: 'Smoke', price: 3000, hex: '#14181c', opacity: 0.8, rough: 0.04, metal: 0.2, shine: 1 },
    { id: 'limo', name: 'Limo', price: 6000, hex: '#050607', opacity: 0.96, rough: 0.04, metal: 0.2, shine: 1 },
    { id: 'ice', name: 'Ice', price: 9000, hex: '#8fd2f2', opacity: 0.5, rough: 0.05, metal: 0.6, shine: 1.15 },
    { id: 'emerald', name: 'Emerald', price: 9000, hex: '#0f8a50', opacity: 0.66, rough: 0.05, metal: 0.5, shine: 1.15 },
    { id: 'ruby', name: 'Ruby', price: 12000, hex: '#a0121e', opacity: 0.66, rough: 0.05, metal: 0.5, shine: 1.15 },
    { id: 'violet', name: 'Violet', price: 12000, hex: '#5b2bb0', opacity: 0.66, rough: 0.05, metal: 0.5, shine: 1.15 },
    { id: 'amber', name: 'Amber', price: 15000, hex: '#d8941c', opacity: 0.6, rough: 0.05, metal: 0.55, shine: 1.15 },
    { id: 'mirror', name: 'Mirror', price: 25000, hex: '#cfd8e0', opacity: 0.95, rough: 0.02, metal: 1, shine: 1.3 },
  ] },
  { id: 'glow', name: 'Underglow', bikes: true, items: [
    { id: 'white', name: 'White', price: 8000, hex: '#dfe8ff' },
    { id: 'red', name: 'Red', price: 10000, hex: '#ff2a22' },
    { id: 'orange', name: 'Orange', price: 10000, hex: '#ff7a1a' },
    { id: 'yellow', name: 'Yellow', price: 10000, hex: '#ffd21f' },
    { id: 'green', name: 'Green', price: 10000, hex: '#2fff5a' },
    { id: 'cyan', name: 'Cyan', price: 12000, hex: '#22e0ff' },
    { id: 'blue', name: 'Blue', price: 12000, hex: '#2a5cff' },
    { id: 'purple', name: 'Purple', price: 12000, hex: '#9a3dff' },
    { id: 'pink', name: 'Pink', price: 12000, hex: '#ff3fa4' },
    { id: 'rainbow', name: 'Rainbow', price: 60000, hex: null },
  ] },
  // paper, band, ink, mark: the plate, the band at its left end, the letters, and the chevrons on the band
  { id: 'plate', name: 'Plate', bikes: true, items: [
    { id: 'night', name: 'Night', price: 2500, paper: '#111317', band: '#111317', ink: '#f2f2f2', mark: '#f2f2f2' },
    { id: 'cab', name: 'Yellow', price: 2500, paper: '#f7c01c', band: '#17191d', ink: '#17191d', mark: '#f7c01c' },
    { id: 'cobalt', name: 'Cobalt', price: 4000, paper: '#1c46c8', band: '#0f2a80', ink: '#ffffff', mark: '#ffffff' },
    { id: 'signal', name: 'Signal', price: 4000, paper: '#c4261d', band: '#7d1210', ink: '#ffffff', mark: '#ffffff' },
    { id: 'mint', name: 'Mint', price: 4000, paper: '#bff0d8', band: '#0f6b44', ink: '#0f3d2a', mark: '#bff0d8' },
    { id: 'bullion', name: 'Bullion', price: 15000, paper: '#111317', band: '#c9a227', ink: '#e5bd3e', mark: '#111317' },
  ] },
  // drop: how far down the body goes, in metres (less where it would meet the road or the tires)
  { id: 'ride', name: 'Ride height', bikes: false, items: [
    { id: 'low', name: 'Low', price: 4000, drop: 0.045 },
    { id: 'slammed', name: 'Slammed', price: 8000, drop: 0.085 },
    { id: 'lifted', name: 'Lifted', price: 8000, drop: -0.06 },
  ] },
  // ---- body kits (2026-12-11; js/kit.js draws them). mesh: its node in assets/cars/kits/; own: made for
  // each car (kits/<model>.glb), otherwise one of the wings every car shares (kits/wings.glb), which stands
  // at the place measured on the car. A spoiler takes the place of a wing the car came with.
  { id: 'wing', name: 'Spoiler', bikes: false, colors: KIT_COLORS, items: [
    { id: 'lip', name: 'Lip', price: 6000, mesh: 'wing_lip', own: true },
    { id: 'duck', name: 'Ducktail', price: 9000, mesh: 'wing_duck', own: true },
    { id: 'street', name: 'Street', price: 12000, mesh: 'wing_street' },
    { id: 'gt', name: 'GT Wing', price: 18000, mesh: 'wing_gt' },
    { id: 'swan', name: 'Swan Neck', price: 26000, mesh: 'wing_swan' },
    { id: 'twin', name: 'Double Deck', price: 32000, mesh: 'wing_twin' },
    { id: 'drag', name: 'Drag Wing', price: 40000, mesh: 'wing_drag' },
  ] },
  { id: 'front', name: 'Front Bumper', bikes: false, colors: KIT_COLORS, items: [
    { id: 'lip', name: 'Street Lip', price: 6000, mesh: 'front_lip', own: true },
    { id: 'split', name: 'Splitter', price: 14000, mesh: 'front_split', own: true },
    { id: 'track', name: 'Track', price: 28000, mesh: 'front_track', own: true },
  ] },
  { id: 'side', name: 'Side Skirts', bikes: false, colors: KIT_COLORS, items: [
    { id: 'lip', name: 'Street', price: 5000, mesh: 'side_lip', own: true },
    { id: 'blade', name: 'Blades', price: 12000, mesh: 'side_blade', own: true },
    { id: 'fin', name: 'Track', price: 24000, mesh: 'side_fin', own: true },
  ] },
  { id: 'rear', name: 'Rear Bumper', bikes: false, colors: KIT_COLORS, items: [
    { id: 'lip', name: 'Street', price: 5000, mesh: 'rear_lip', own: true },
    { id: 'fins', name: 'Diffuser', price: 14000, mesh: 'rear_fins', own: true },
    { id: 'track', name: 'Track', price: 28000, mesh: 'rear_track', own: true },
  ] },
  // ---- the rest of the Roblox version's (2026-12-11): wheel details, the banner, the lights, the
  // horn and the siren (js/dress.js draws them; audio.js sounds the horns and sirens).
  // Tires: what is on the sidewalls, in a vinyl color (dress.js TIRE_ART draws each).
  { id: 'tire', name: 'Tires', bikes: false, colors: VINYLS, items: [
    { id: 'line', name: 'Pinstripe', price: 3000 },
    { id: 'twin', name: 'Twin Line', price: 4000 },
    { id: 'wall', name: 'Whitewall', price: 6000 },
    { id: 'dash', name: 'Dashes', price: 8000 },
    { id: 'letters', name: 'Letters', price: 10000 },
    { id: 'race', name: 'Race', price: 14000 },
    { id: 'bolts', name: 'Bolts', price: 18000 },
  ] },
  // Brakes: the calipers' color. chrome: polished metal rather than paint.
  { id: 'caliper', name: 'Brakes', bikes: false, items: [
    { id: 'red', name: 'Red', price: 3000, hex: '#d0201a' },
    { id: 'yellow', name: 'Yellow', price: 3000, hex: '#f5c518' },
    { id: 'blue', name: 'Blue', price: 4000, hex: '#1f63e0' },
    { id: 'orange', name: 'Orange', price: 4000, hex: '#ff6a13' },
    { id: 'green', name: 'Green', price: 5000, hex: '#38d430' },
    { id: 'purple', name: 'Purple', price: 5000, hex: '#7a3fe0' },
    { id: 'pink', name: 'Pink', price: 6000, hex: '#ff4fa0' },
    { id: 'white', name: 'White', price: 6000, hex: '#f0f0ee' },
    { id: 'gold', name: 'Gold', price: 12000, hex: '#d2a136', chrome: true },
  ] },
  // lean: how far in the tops of the wheels lean, in degrees (looks only, like the ride height)
  { id: 'camber', name: 'Camber', bikes: false, items: [
    { id: 'mild', name: 'Mild', price: 3000, lean: 4 },
    { id: 'show', name: 'Show', price: 6000, lean: 9 },
    { id: 'max', name: 'Maxed', price: 10000, lean: 15 },
  ] },
  // What the windscreen's banner says (dress.js BANNER_ART). Black unless asked to be another color.
  { id: 'banner', name: 'Banner', bikes: false, colors: BANNERS, items: [
    { id: 'plain', name: 'Plain', price: 2500 },
    { id: 'swerve', name: 'Highway Swerve', price: 2500 },
    { id: 'late', name: 'Late Again', price: 3000 },
    { id: 'student', name: 'Student Driver', price: 3000 },
    { id: 'send', name: 'Send It', price: 4000 },
    { id: 'mom', name: 'Mom\'s Taxi', price: 4000 },
    { id: 'brakes', name: 'No Brakes', price: 5000 },
    { id: 'dust', name: 'Eat My Dust', price: 5000 },
    { id: 'lane', name: 'Fast Lane', price: 6000 },
    { id: 'low', name: 'Low and Slow', price: 6000 },
    { id: 'stripes', name: 'Hazard', price: 7000 },
    { id: 'checks', name: 'Checks', price: 7000 },
    { id: 'night', name: 'Night Shift', price: 8000 },
    { id: 'drive', name: 'Overdrive', price: 10000 },
    { id: 'drip', name: 'One More Run', price: 12000 },
  ] },
  { id: 'lamp', name: 'Headlights', bikes: true, items: [
    { id: 'warm', name: 'Classic', price: 4000, hex: '#ffcf6b' },
    { id: 'ice', name: 'Ice', price: 6000, hex: '#a9d8ff' },
    { id: 'blue', name: 'Blue', price: 10000, hex: '#2f6bff' },
    { id: 'cyan', name: 'Cyan', price: 10000, hex: '#22e0ff' },
    { id: 'green', name: 'Green', price: 10000, hex: '#3cff5a' },
    { id: 'red', name: 'Red', price: 12000, hex: '#ff2f24' },
    { id: 'purple', name: 'Purple', price: 12000, hex: '#9a3dff' },
    { id: 'pink', name: 'Pink', price: 12000, hex: '#ff4fb0' },
  ] },
  // dim, hex: the lens with the brakes off, and lit
  { id: 'tail', name: 'Taillights', bikes: true, items: [
    { id: 'smoked', name: 'Smoked', price: 4000, dim: '#22080a', hex: '#e02020' },
    { id: 'orange', name: 'Orange', price: 6000, dim: '#7a3305', hex: '#ff8a1f' },
    { id: 'pink', name: 'Pink', price: 8000, dim: '#7a1048', hex: '#ff4fb0' },
    { id: 'purple', name: 'Purple', price: 8000, dim: '#3f1480', hex: '#a04dff' },
    { id: 'blue', name: 'Blue', price: 8000, dim: '#10307e', hex: '#3f7dff' },
    { id: 'cyan', name: 'Cyan', price: 10000, dim: '#0d5a70', hex: '#2fe4ff' },
    { id: 'green', name: 'Green', price: 10000, dim: '#0f5c1c', hex: '#45ff62' },
    { id: 'white', name: 'Ghost', price: 12000, dim: '#5c646c', hex: '#f4f8ff' },
  ] },
  // A light bar that flashes (L), a, b: its two colors. sound: how it sounds (audio.js SIRENS).
  { id: 'siren', name: 'Siren', bikes: true, items: [
    { id: 'amber', name: 'Tow Truck', price: 20000, a: '#ffa514', b: '#ffa514', sound: 'whoop' },
    { id: 'police', name: 'Police', price: 40000, a: '#ff2a2a', b: '#2f7bff', sound: 'wail' },
    { id: 'blue', name: 'Blue', price: 40000, a: '#2f7bff', b: '#e8f1ff', sound: 'yelp' },
    { id: 'green', name: 'Green', price: 50000, a: '#2fff5a', b: '#e8ffe9', sound: 'hilo' },
    { id: 'pink', name: 'Pink', price: 50000, a: '#ff4fb0', b: '#9a3dff', sound: 'phaser' },
  ] },
  // The horn on H (audio.js, assets/audio/horns.mp3). short: it plays through, however quickly it is let go.
  { id: 'horn', name: 'Horn', bikes: true, items: [
    { id: 'deep', name: 'Deep', price: 3000 },
    { id: 'clown', name: 'Clown', price: 5000, short: true },
    { id: 'truck', name: 'Big Rig', price: 8000 },
    { id: 'boat', name: 'Foghorn', price: 8000 },
    { id: 'ahooga', name: 'Ahooga', price: 10000, short: true },
    { id: 'goose', name: 'Goose', price: 12000, short: true },
    { id: 'laser', name: 'Laser', price: 12000 },
    { id: 'train', name: 'Train', price: 15000 },
    { id: 'shave', name: 'Two Bits', price: 18000, short: true },
    { id: 'roach', name: 'Cucaracha', price: 20000, short: true },
    { id: 'icecream', name: 'Ice Cream', price: 25000, short: true },
  ] },
];

// Maps, not plain objects: an id from the network may be '__proto__' or 'constructor'.
const slots = new Map(SLOTS.map((s) => [s.id, s]));
const items = new Map(SLOTS.map((s) => [s.id, new Map(s.items.map((i) => [i.id, i]))]));
const colors = new Map(SLOTS.filter((s) => s.colors).map((s) => [s.id, new Map(s.colors.map((c) => [c.id, c]))]));

export function slotOf(id) { return slots.get(id) || null; }
// The part of that name, or null.
export function partOf(slot, id) { const m = items.get(slot); return (m && m.get(id)) || null; }
// Its color of that name; a slot's first color is the one a part comes in. Null for a slot without colors.
export function colorOf(slot, id) { const m = colors.get(slot); return m ? m.get(id) || slots.get(slot).colors[0] : null; }
// Can this car (an entry of CARS) have anything in that slot?
export function slotFits(slot, car) { const s = typeof slot === 'string' ? slots.get(slot) : slot; return !!s && (s.bikes || !(car && car.bike)); }
// What the save calls a part that is owned.
export function partKey(slot, id) { return slot + '.' + id; }

// A fit with anything the game does not know taken out. Always a new object.
export function tidyFit(fit) {
  const out = {};
  if (!fit || typeof fit !== 'object') return out;
  for (const s of SLOTS) {
    if (!Object.prototype.hasOwnProperty.call(fit, s.id) || !partOf(s.id, fit[s.id])) continue;
    out[s.id] = fit[s.id];
    if (s.colors) out[s.id + 'Color'] = colorOf(s.id, fit[s.id + 'Color']).id;
  }
  return out;
}

// What a fit leaves on this car: the two motorcycles take only some slots.
export function fitFor(fit, car) {
  const out = tidyFit(fit);
  for (const s of SLOTS) if (!slotFits(s, car)) { delete out[s.id]; delete out[s.id + 'Color']; }
  return out;
}

// ---------------------------------------------------------------- the words on the plates

export const PLATE_LETTERS = 8;

// What the player typed, as it can go on a plate: capitals, figures, spaces and hyphens, eight at
// most. '' means the car's own name. `typing` keeps a space at the end, for the box it is typed in.
export function plateWord(text, typing = false) {
  if (typeof text !== 'string') return '';
  const s = text.slice(0, 64).toUpperCase().replace(/[^A-Z0-9 -]/g, '').replace(/ +/g, ' ').replace(/^ /, '').slice(0, PLATE_LETTERS);
  return typing ? s : s.trimEnd();
}

// ---------------------------------------------------------------- a fit as words, for the network

// 'rims=five:gold;glow=blue;word=HELLO'. '' for a stock car with no words on its plates.
export function encodeFit(fit, word) {
  const f = tidyFit(fit), out = [];
  for (const s of SLOTS) {
    if (!f[s.id]) continue;
    const c = s.colors && f[s.id + 'Color'] !== s.colors[0].id ? ':' + f[s.id + 'Color'] : '';
    out.push(`${s.id}=${f[s.id]}${c}`);
  }
  const w = plateWord(word);
  if (w) out.push('word=' + w);
  return out.join(';');
}

// Back again, dropping anything it does not know. It never throws, whatever it is given.
// (400: a car with something in every slot runs to about 330; the server takes as many, rules.mjs)
export const FIT_CHARS = 400;
export function decodeFit(s) {
  const raw = {};
  let word = '';
  if (typeof s === 'string') {
    for (const bit of s.slice(0, FIT_CHARS).split(';')) {
      const at = bit.indexOf('=');
      if (at < 1) continue;
      const key = bit.slice(0, at), value = bit.slice(at + 1);
      if (key === 'word') { word = plateWord(value); continue; }
      if (!slots.has(key)) continue;
      const [id, color] = value.split(':');
      raw[key] = id;
      if (color) raw[key + 'Color'] = color;
    }
  }
  return { fit: tidyFit(raw), word };
}
