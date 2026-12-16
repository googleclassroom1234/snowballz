// Static game data: cars, upgrades, scoring tiers. No DOM, no three.js, so the
// garage UI, the physics and a future multiplayer server can all import it.

export const MPS_TO_MPH = 2.236936;
export const MPS_TO_KMH = 3.6;

// Player cars. `model` is an id in assets/cars/manifest.json. Stats are the
// stock values; upgrades scale them through carStats().
//   power  kW at the wheels      mass  kg
//   grip   lateral g on a dry road
//   brake  peak deceleration in g
//   drag   aero coefficient, set so stock top speeds run 130 mph (Kestrel)
//          to 225 mph (Apex); top speed falls out of power and drag
export const CARS = [
  { id: 'kestrel', name: 'Kestrel 1.6', kind: 'Hot hatch', tier: 'Street', price: 0,
    model: 'p_hatch', engine: 'i4', drive: 'FWD', power: 118, mass: 1120, grip: 0.92, brake: 1.00, drag: 0.87,
    paint: '#f2efe6' },
  { id: 'marlow', name: 'Marlow GT', kind: 'Coupe', tier: 'Street', price: 18000,
    model: 'p_coupe', engine: 'v6', drive: 'RWD', power: 205, mass: 1380, grip: 0.98, brake: 1.05, drag: 0.89,
    paint: '#1f4fd1' },
  { id: 'brawler', name: 'Brawler 427', kind: 'Muscle', tier: 'Sport', price: 46000,
    model: 'p_muscle', engine: 'v8', drive: 'RWD', power: 335, mass: 1690, grip: 0.95, brake: 1.02, drag: 1.09,
    paint: '#c2261d' },
  { id: 'vanta', name: 'Vanta RS', kind: 'Sports', tier: 'Sport', price: 98000,
    model: 'p_sport', engine: 'v6', drive: 'AWD', power: 395, mass: 1520, grip: 1.10, brake: 1.18, drag: 0.99,
    paint: '#e8a614' },
  { id: 'solace', name: 'Solace V12', kind: 'Supercar', tier: 'Super', price: 240000,
    model: 'p_super', engine: 'v12', drive: 'RWD', power: 560, mass: 1490, grip: 1.20, brake: 1.28, drag: 1.03,
    paint: '#f2efe6' },
  { id: 'apex', name: 'Apex Zero', kind: 'Hypercar', tier: 'Hyper', price: 620000,
    model: 'p_hyper', engine: 'v8', drive: 'AWD', power: 820, mass: 1410, grip: 1.32, brake: 1.40, drag: 1.175,
    paint: '#2b2f36' },
  // The fleet added on 18 November 2026 (sourced models, see assets/cars/CREDITS.md).
  { id: 'nordling', name: 'Nordling 2.3T', kind: 'Saloon', tier: 'Street', price: 6000,
    model: 'p_saab', engine: 'i4', drive: 'FWD', power: 140, mass: 1450, grip: 0.90, brake: 0.98, drag: 0.92,
    paint: '#9fd3e6' },
  { id: 'drifter', name: 'Drifter 253', kind: 'Panel wagon', tier: 'Street', price: 9000,
    model: 'p_wagon', engine: 'v8', drive: 'RWD', power: 150, mass: 1500, grip: 0.88, brake: 0.92, drag: 1.05,
    paint: '#e8a614' },
  { id: 'wren', name: 'Wren 2500', kind: 'Classic roadster', tier: 'Street', price: 5000,
    model: 'p_tr', engine: 'v6', drive: 'RWD', power: 105, mass: 1100, grip: 0.88, brake: 0.90, drag: 0.95,
    paint: '#1f6b43' },
  { id: 'havoc', name: 'Havoc Z7', kind: 'Sports', tier: 'Super', price: 165000,
    model: 'p_vette', engine: 'v8', drive: 'RWD', power: 470, mass: 1530, grip: 1.14, brake: 1.22, drag: 1.00,
    paint: '#1f4fd1' },
  { id: 'pip', name: 'Pip 1275', kind: 'Classic mini', tier: 'Street', price: 3000,
    model: 'p_cub', engine: 'i4', drive: 'FWD', power: 70, mass: 700, grip: 0.95, brake: 0.90, drag: 0.75,
    paint: '#7fe0b0' },
  { id: 'jackal', name: 'Jackal 390', kind: 'Pony car', tier: 'Sport', price: 38000,
    model: 'p_pony', engine: 'v8', drive: 'RWD', power: 300, mass: 1450, grip: 0.96, brake: 1.00, drag: 1.05,
    paint: '#2b2f36' },
  { id: 'ironside', name: 'Ironside 440', kind: 'Muscle', tier: 'Sport', price: 52000,
    model: 'p_brute', engine: 'v8', drive: 'RWD', power: 350, mass: 1700, grip: 0.94, brake: 0.98, drag: 1.10,
    paint: '#f0641e' },
  { id: 'serafina', name: 'Serafina V6', kind: 'Grand tourer', tier: 'Super', price: 140000,
    model: 'p_gtc', engine: 'v6', drive: 'RWD', power: 450, mass: 1450, grip: 1.12, brake: 1.18, drag: 1.02,
    paint: '#c2261d' },
  { id: 'scorpia', name: 'Scorpia V10', kind: 'Supercar', tier: 'Super', price: 200000,
    model: 'p_wedge', engine: 'v12', drive: 'AWD', power: 470, mass: 1420, grip: 1.18, brake: 1.25, drag: 1.00,
    paint: '#e8a614' },
  { id: 'mote', name: 'Mote EV', kind: 'City car', tier: 'Street', price: 7000,
    model: 'p_ecity', engine: 'i4', drive: 'RWD', power: 113, mass: 1530, grip: 0.90, brake: 0.95, drag: 0.82,
    paint: '#f2efe6' },
  { id: 'shiro', name: 'Shiro 1600', kind: 'Sports coupe', tier: 'Street', price: 11000,
    model: 'p_levin', engine: 'i4', drive: 'RWD', power: 100, mass: 950, grip: 0.92, brake: 0.95, drag: 0.78,
    paint: '#f2efe6' },
  { id: 'ardent', name: 'Ardent R6', kind: 'Sports coupe', tier: 'Sport', price: 30000,
    model: 'p_sport4', engine: 'v6', drive: 'RWD', power: 250, mass: 1570, grip: 1.00, brake: 1.08, drag: 0.95,
    paint: '#1f4fd1' },
  { id: 'wisp', name: 'Wisp S1', kind: 'Roadster', tier: 'Sport', price: 32000,
    model: 'p_spyder', engine: 'i4', drive: 'RWD', power: 140, mass: 760, grip: 1.08, brake: 1.10, drag: 0.82,
    paint: '#6a3fd6' },
  { id: 'halvard', name: 'Halvard E8', kind: 'Executive saloon', tier: 'Sport', price: 60000,
    model: 'p_nord', engine: 'i4', drive: 'AWD', power: 300, mass: 2000, grip: 0.98, brake: 1.02, drag: 1.00,
    paint: '#2b2f36' },
  { id: 'ampere', name: 'Ampere R', kind: 'Electric GT', tier: 'Hyper', price: 520000,
    model: 'p_volt', engine: 'v8', drive: 'AWD', power: 750, mass: 1900, grip: 1.25, brake: 1.30, drag: 1.15,
    paint: '#c2261d' },
  { id: 'raijin', name: 'Raijin GT', kind: 'Supercar', tier: 'Super', price: 150000,
    model: 'p_gtr', engine: 'v6', drive: 'AWD', power: 480, mass: 1740, grip: 1.15, brake: 1.22, drag: 1.03,
    paint: '#2b2f36' },
  { id: 'suzu', name: 'Suzu 800', kind: 'Classic roadster', tier: 'Street', price: 8000,
    model: 'p_s800', engine: 'i4', drive: 'RWD', power: 70, mass: 720, grip: 0.92, brake: 0.90, drag: 0.80,
    paint: '#c2261d' },
  { id: 'vela', name: 'Vela GT', kind: 'Classic coupe', tier: 'Sport', price: 24000,
    model: 'p_giulia', engine: 'i4', drive: 'RWD', power: 120, mass: 1000, grip: 0.95, brake: 0.98, drag: 0.88,
    paint: '#c2261d' },
  { id: 'kenji', name: 'Kenji 2000', kind: 'Classic coupe', tier: 'Sport', price: 42000,
    model: 'p_c110', engine: 'v6', drive: 'RWD', power: 160, mass: 1150, grip: 1.00, brake: 1.00, drag: 0.95,
    paint: '#9fd3e6' },
  { id: 'bramble', name: 'Bramble Turbo', kind: 'Classic sports', tier: 'Super', price: 120000,
    model: 'p_930', engine: 'v6', drive: 'RWD', power: 300, mass: 1200, grip: 1.08, brake: 1.12, drag: 1.02,
    paint: '#c2261d' },
  { id: 'zarya', name: 'Zarya 101', kind: 'Classic roadster', tier: 'Sport', price: 28000,
    model: 'p_zis', engine: 'v8', drive: 'RWD', power: 140, mass: 1700, grip: 0.86, brake: 0.88, drag: 1.00,
    paint: '#1f6b43' },
  { id: 'nyx', name: 'Nyx E', kind: 'Electric hypercar', tier: 'Hyper', price: 460000,
    model: 'p_gbx', engine: 'v8', drive: 'AWD', power: 720, mass: 1750, grip: 1.26, brake: 1.32, drag: 1.12,
    paint: '#0c0d10' },
  // Added 2026-12-05: two more Legendary cars and the Exotic rarity's cars
  // (tier 'Exotic'). Every Exotic car is AWD and beats every Legendary car on
  // top speed, 0-60, grip (handling) and brakes; tests hold it to that.
  { id: 'arashi', name: 'Arashi R', kind: 'Hybrid roadster', tier: 'Hyper', price: 490000,
    model: 'p_nsxr', engine: 'v6', drive: 'AWD', power: 640, mass: 1560, grip: 1.27, brake: 1.32, drag: 1.08,
    paint: '#c2261d' },
  { id: 'halcyon', name: 'Halcyon X', kind: 'Hypercar', tier: 'Exotic', price: 1100000,
    model: 'p_selva', engine: 'v12', drive: 'AWD', power: 900, mass: 1450, grip: 1.38, brake: 1.46, drag: 1.19,
    paint: '#f0641e' },
  { id: 'corvid', name: 'Corvid GT', kind: 'Grand tourer', tier: 'Hyper', price: 540000,
    model: 'p_amggt', engine: 'v8', drive: 'RWD', power: 700, mass: 1620, grip: 1.24, brake: 1.30, drag: 1.10,
    paint: '#9fd3e6' },
  { id: 'skald', name: 'Skald R', kind: 'Megacar', tier: 'Exotic', price: 1350000,
    model: 'p_regera', engine: 'v8', drive: 'AWD', power: 950, mass: 1470, grip: 1.37, brake: 1.44, drag: 1.22,
    paint: '#6a3fd6' },
  { id: 'zenith', name: 'Zenith E', kind: 'Electric concept', tier: 'Exotic', price: 1250000,
    model: 'p_terzo', engine: 'v8', drive: 'AWD', power: 920, mass: 1500, grip: 1.40, brake: 1.48, drag: 1.20,
    paint: '#f2efe6' },
  { id: 'tempest', name: 'Tempest VR', kind: 'Track hypercar', tier: 'Exotic', price: 1500000,
    model: 'p_vgt', engine: 'v12', drive: 'AWD', power: 960, mass: 1400, grip: 1.45, brake: 1.55, drag: 1.20,
    paint: '#1f4fd1' },
  // Motorcycles. `bike: true` makes the model lean into turns; they are narrow
  // enough to split lanes. mass includes the rider.
  { id: 'wraith', name: 'Wraith 600', kind: 'Sport bike', tier: 'Sport', price: 38000, bike: true,
    model: 'p_bike_naked', engine: 'i4', drive: 'RWD', power: 92, mass: 270, grip: 1.0, brake: 1.0, drag: 0.328,
    paint: '#1f4fd1' },
  { id: 'talon', name: 'Talon 1000', kind: 'Superbike', tier: 'Super', price: 165000, bike: true,
    model: 'p_bike_sport', engine: 'i4', drive: 'RWD', power: 150, mass: 285, grip: 1.08, brake: 1.08, drag: 0.324,
    paint: '#c2261d' },
];

export const TIER_ORDER = ['Street', 'Sport', 'Super', 'Hyper', 'Exotic'];

// Upgrade tracks. Level 0 is stock; cost[i] is the price of level i + 1 as a
// fraction of the car's price (floored at BASE_UPGRADE_PRICE for the free car).
export const BASE_UPGRADE_PRICE = 12000;
export const UPGRADES = [
  { id: 'engine', name: 'Engine', blurb: 'More power everywhere in the rev range.',
    levels: ['Stock', 'Stage 1', 'Stage 2', 'Stage 3'], cost: [0.10, 0.18, 0.30], power: [1, 1.06, 1.13, 1.21] },
  { id: 'turbo', name: 'Turbo', blurb: 'Big top-end shove. Pulls hardest past 100 mph.',
    levels: ['None', 'Stage 1', 'Stage 2', 'Stage 3'], cost: [0.12, 0.22, 0.36], power: [1, 1.05, 1.11, 1.18], drag: [1, 0.99, 0.98, 0.97] },
  { id: 'tires', name: 'Tires', blurb: 'More grip in corners and under braking.',
    levels: ['Road', 'Sport', 'Semi-slick'], cost: [0.08, 0.16], grip: [1, 1.08, 1.17] },
  { id: 'handling', name: 'Handling', blurb: 'Quicker steering response and more cornering grip.',
    levels: ['Stock', 'Sport', 'Track'], cost: [0.07, 0.15], steerResponse: [1, 1.14, 1.28], cornerGrip: [1, 1.05, 1.10] },
  { id: 'brakes', name: 'Brakes', blurb: 'Shorter stops from high speed.',
    levels: ['Stock', 'Sport', 'Race'], cost: [0.06, 0.12], brake: [1, 1.12, 1.25] },
  { id: 'weight', name: 'Weight', blurb: 'Strip it out. Quicker to turn and accelerate.',
    levels: ['Stock', 'Stripped', 'Carbon'], cost: [0.07, 0.15], mass: [1, 0.94, 0.88] },
  { id: 'nitro', name: 'Nitrous', blurb: 'Hold Shift for a hard shove. Refills over time and with every scoring move.',
    levels: ['None', '50 shot', '100 shot', '150 shot'], cost: [0.14, 0.20, 0.30], nitro: [0, 1, 1.5, 2.1] },
];

export const PAINTS = [
  { id: 'chalk', name: 'Chalk', hex: '#f2efe6', price: 0 },
  { id: 'graphite', name: 'Graphite', hex: '#2b2f36', price: 0 },
  { id: 'signal', name: 'Signal Red', hex: '#c2261d', price: 1500 },
  { id: 'cobalt', name: 'Cobalt', hex: '#1f4fd1', price: 1500 },
  { id: 'amber', name: 'Amber', hex: '#e8a614', price: 1500 },
  { id: 'forest', name: 'Forest', hex: '#1f6b43', price: 1500 },
  { id: 'ice', name: 'Ice Blue', hex: '#9fd3e6', price: 2500 },
  { id: 'violet', name: 'Violet', hex: '#6a3fd6', price: 2500 },
  { id: 'tangerine', name: 'Tangerine', hex: '#f0641e', price: 2500 },
  { id: 'mint', name: 'Mint', hex: '#7fe0b0', price: 2500 },
  { id: 'obsidian', name: 'Obsidian', hex: '#0c0d10', price: 4000 },
  { id: 'gold', name: 'Bullion', hex: '#c9a227', price: 8000 },
  // Crate-only finishes: never sold, only won. `finish` changes how the paint
  // catches light (see FINISHES).
  { id: 'c_slate', name: 'Matte Slate', hex: '#4a5560', finish: 'matte', crate: true, rarity: 1 },
  { id: 'c_olive', name: 'Matte Olive', hex: '#5d6b3a', finish: 'matte', crate: true, rarity: 1 },
  { id: 'c_coral', name: 'Coral Pearl', hex: '#ff6f61', finish: 'pearl', crate: true, rarity: 2 },
  { id: 'c_lagoon', name: 'Lagoon Pearl', hex: '#1fb5b0', finish: 'pearl', crate: true, rarity: 2 },
  { id: 'c_plum', name: 'Midnight Plum', hex: '#3b1d5e', finish: 'pearl', crate: true, rarity: 2 },
  { id: 'c_blackout', name: 'Blackout', hex: '#050506', finish: 'matte', crate: true, rarity: 3 },
  { id: 'c_candy', name: 'Candy Red', hex: '#b80f2a', finish: 'candy', crate: true, rarity: 3 },
  { id: 'c_chrome', name: 'Chrome', hex: '#d5dadf', finish: 'chrome', crate: true, rarity: 4 },
  { id: 'c_goldchrome', name: 'Gold Chrome', hex: '#e2b53c', finish: 'chrome', crate: true, rarity: 4 },
  // Animated paints (2026-12-05), crate-only, Rare to Exotic. They move while they are on
  // the car: `anim` 'colour' is one colour (or a blend) that shifts over time, 'design'
  // a pattern that moves. `pat` picks the pattern in the paint shader (cars.js
  // HS_PAT_F), drawn from the body's own shape (the models carry no UVs); `hex` is
  // the base colour, `c2` and `c3` the others it uses, `pp` its numbers (speed,
  // scale, shimmer...). Every hex is unique: a car's saved paint is its hex.
  // `swa` is how the garage and crate swatch moves (ui.css .hsx).
  { id: 'a_sunset', name: 'Sunset Fade', hex: '#f2662a', c2: '#6a2c9e', c3: '#ff9ec4', pp: [0.45], finish: 'pearl', crate: true, rarity: 2, anim: 'colour', pat: 4, swa: 'pan' },
  { id: 'a_glacier', name: 'Glacier Fade', hex: '#cfe9f5', c2: '#138c8c', c3: '#ffffff', pp: [0.4], finish: 'pearl', crate: true, rarity: 2, anim: 'colour', pat: 4, swa: 'pan' },
  { id: 'a_deepsea', name: 'Deep Sea', hex: '#0a2a5e', c2: '#0f7f9c', c3: '#06123a', pp: [0.08, 0.9, 0], finish: 'pearl', crate: true, rarity: 2, anim: 'colour', pat: 5, swa: 'pan' },
  { id: 'a_heartbeat', name: 'Heartbeat', hex: '#9e0f1e', c2: '#ff2a3a', c3: '#ff2a3a', finish: 'candy', crate: true, rarity: 3, anim: 'colour', pat: 3, swa: 'beat' },
  { id: 'a_rosegold', name: 'Rose Gold Flux', hex: '#d9a441', c2: '#d98a8a', c3: '#fff1e0', pp: [0.35], finish: 'chrome', crate: true, rarity: 3, anim: 'colour', pat: 4, swa: 'pan' },
  { id: 'a_titanium', name: 'Titanium Heat', hex: '#c79a3a', c2: '#6b3fa0', c3: '#2f6fd0', pp: [0.05, 1.2, 1], finish: 'candy', crate: true, rarity: 3, anim: 'colour', pat: 5, swa: 'pan' },
  { id: 'a_neon', name: 'Neon Cycle', hex: '#ff2fb0', c2: '#20e6ff', c3: '#9dff2a', pp: [1], finish: 'gloss', crate: true, rarity: 3, anim: 'colour', pat: 6, swa: 'hue' },
  { id: 'a_chameleon', name: 'Chameleon', hex: '#1f9e6e', c2: '#6b2fc9', c3: '#d8a21c', finish: 'pearl', crate: true, rarity: 4, anim: 'colour', pat: 2, swa: 'spin' },
  { id: 'a_spectrum', name: 'Spectrum Drift', hex: '#e0457b', c2: '#45b8e0', c3: '#e0d045', finish: 'pearl', crate: true, rarity: 4, anim: 'colour', pat: 1, swa: 'spin' },
  { id: 'a_oilslick', name: 'Oil Slick', hex: '#101015', c2: '#4b1f6e', c3: '#0f5f5a', finish: 'candy', crate: true, rarity: 4, anim: 'colour', pat: 7, swa: 'spin' },
  { id: 'a_flare', name: 'Midnight Flare', hex: '#0d0a1a', c2: '#8a3dff', c3: '#3dd8ff', finish: 'gloss', crate: true, rarity: 4, anim: 'colour', pat: 8, swa: 'beat' },
  { id: 'a_camo', name: 'Pixel Camo', hex: '#56604a', c2: '#a2a58a', c3: '#2b3326', finish: 'matte', crate: true, rarity: 2, anim: 'design', pat: 26, swa: 'pan' },
  { id: 'a_checker', name: 'Checker Wave', hex: '#121317', c2: '#ecebe6', c3: '#ffcf2a', finish: 'gloss', crate: true, rarity: 2, anim: 'design', pat: 30, swa: 'pan' },
  { id: 'a_chase', name: 'Chase Stripes', hex: '#14161c', c2: '#f4f4f0', c3: '#ff3030', finish: 'gloss', crate: true, rarity: 3, anim: 'design', pat: 25, swa: 'pany' },
  { id: 'a_circuit', name: 'Circuit', hex: '#06140f', c2: '#b8862e', c3: '#27e0ff', finish: 'gloss', crate: true, rarity: 3, anim: 'design', pat: 24, swa: 'twinkle' },
  { id: 'a_inferno', name: 'Inferno', hex: '#0b0b0d', c2: '#ff4a12', c3: '#ffd23a', finish: 'gloss', crate: true, rarity: 4, anim: 'design', pat: 27, swa: 'flicker' },
  { id: 'a_caustic', name: 'Caustics', hex: '#0a4f7a', c2: '#18a8c0', c3: '#c8fbff', finish: 'pearl', crate: true, rarity: 4, anim: 'design', pat: 28, swa: 'pan' },
  { id: 'a_coderain', name: 'Code Rain', hex: '#050807', c2: '#2bff6a', c3: '#d8ffe0', finish: 'gloss', crate: true, rarity: 4, anim: 'design', pat: 29, swa: 'pany' },
  { id: 'a_magma', name: 'Magma Flow', hex: '#1a1210', c2: '#ff4a0a', c3: '#ffd24a', finish: 'matte', crate: true, rarity: 5, anim: 'design', pat: 20, swa: 'flicker' },
  { id: 'a_aurora', name: 'Aurora', hex: '#06101f', c2: '#2bff9a', c3: '#a24bff', finish: 'gloss', crate: true, rarity: 5, anim: 'design', pat: 21, swa: 'pan' },
  { id: 'a_nebula', name: 'Nebula', hex: '#070512', c2: '#b23aff', c3: '#1fb8ff', finish: 'gloss', crate: true, rarity: 5, anim: 'design', pat: 22, swa: 'twinkle' },
  { id: 'a_holo', name: 'Holo Foil', hex: '#c8ccd4', c2: '#ff9ad5', c3: '#9ad5ff', finish: 'chrome', crate: true, rarity: 5, anim: 'design', pat: 23, swa: 'spin' },
];

// How each finish sets up the paint material.
export const FINISHES = {
  gloss: { metalness: 0.55, roughness: 0.36, clearcoat: 1, clearcoatRoughness: 0.06 },
  matte: { metalness: 0.2, roughness: 0.82, clearcoat: 0, clearcoatRoughness: 0.5 },
  // iridescence: a thin-film shimmer that shifts colour with the viewing angle.
  pearl: { metalness: 0.8, roughness: 0.28, clearcoat: 1, clearcoatRoughness: 0.03, iridescence: 0.45 },
  candy: { metalness: 0.9, roughness: 0.18, clearcoat: 1, clearcoatRoughness: 0.02, iridescence: 0.12 },
  chrome: { metalness: 1, roughness: 0.05, clearcoat: 0.4, clearcoatRoughness: 0.02 },
};

// ---------------------------------------------------------------- car levels
// Car levels (2026-12-11, from the Roblox version): a car goes up in level, 1 to 15, by the
// distance driven in it (its state's `metres` in the save), and the higher it is, the more
// upgrades can be bought for it. An upgrade a car has is never taken away: a car in a save from
// before has at least the distance its upgrades need (save.js).
export const CAR_LEVELS = 15;
const HALF_MILE = 804.672;
// The level a car must be at for each stage of each upgrade.
export const UNLOCKS = {
  engine: [1, 5, 10],
  turbo: [3, 7, 15],
  tires: [1, 7],
  handling: [3, 10],
  brakes: [1, 5],
  weight: [5, 10],
  nitro: [3, 7, 15],
};
// How far a car must be driven, all told, to be at a level, in metres: 2 miles for level 3, 8 for
// level 5, 18 for 7, 40 for 10, 98 for 15.
export function metresFor(level) { return HALF_MILE * (level - 1) ** 2; }
// The level of a car that has been driven so far.
export function carLevel(metres) {
  const m = Number(metres) > 0 ? Number(metres) : 0;
  return Math.min(CAR_LEVELS, Math.floor(Math.sqrt(m / HALF_MILE) + 1e-6) + 1);
}
// The level upgrade `trackId` needs for its stage `stage` (1 is the first one bought).
export function unlockLevel(trackId, stage) { const u = UNLOCKS[trackId]; return (u && u[stage - 1]) || 1; }
// The level a car needs for every upgrade it already has ({ engine: 2, ... }).
export function levelForUpgrades(up) {
  let level = 1;
  for (const id of Object.keys(UNLOCKS)) {
    const have = Math.min(Math.floor(Number(up && up[id]) || 0), UNLOCKS[id].length);
    if (have > 0) level = Math.max(level, UNLOCKS[id][have - 1]);
  }
  return level;
}
// What a level opens: { track, stage } each, in the order of UPGRADES.
export function openedAt(level) {
  const out = [];
  for (const t of UPGRADES) UNLOCKS[t.id].forEach((need, i) => { if (need === level) out.push({ track: t, stage: i + 1 }); });
  return out;
}
// The next level past this one that opens something, or null.
export function nextOpening(level) {
  for (let l = level + 1; l <= CAR_LEVELS; l++) if (openedAt(l).length) return l;
  return null;
}

export function upgradePrice(car, track, nextLevel) {
  const base = Math.max(car.price, BASE_UPGRADE_PRICE);
  return Math.round(base * track.cost[nextLevel - 1] / 50) * 50;
}

// Effective stats for a car with a set of upgrade levels ({engine: 2, ...}).
export function carStats(car, up = {}) {
  let power = car.power, mass = car.mass, grip = car.grip, brake = car.brake, drag = car.drag;
  let steerResponse = 1, cornerGrip = 1.06;
  let nitro = 0;                // 0 none; otherwise the size of the shot
  for (const t of UPGRADES) {
    const lv = Math.min(up[t.id] || 0, t.levels.length - 1);
    if (t.power) power *= t.power[lv];
    if (t.mass) mass *= t.mass[lv];
    if (t.grip) grip *= t.grip[lv];
    if (t.steerResponse) steerResponse *= t.steerResponse[lv];
    if (t.cornerGrip) cornerGrip *= t.cornerGrip[lv];
    if (t.brake) brake *= t.brake[lv];
    if (t.drag) drag *= t.drag[lv];
    if (t.nitro) nitro = t.nitro[lv];
  }
  // Top speed where drive power equals aero drag: P = 0.5 * rho * CdA * v^3.
  const topSpeed = Math.cbrt((power * 1000 * 0.86) / (0.5 * 1.2 * drag));
  // 0-60 mph estimate, traction limited at the low end. (The cap was 1.25 g
  // until the Exotic cars, 2026-12-05: every AWD car with more grip read 2.5 s,
  // though vehicle.js launches them harder.)
  const tractionG = Math.min(grip * (car.drive === 'AWD' ? 1 : 0.72), 1.45);
  const zeroSixty = Math.max(26.8 / (tractionG * 9.81), (mass * 26.8 * 26.8) / (2 * power * 1000 * 0.80)) + 0.35;
  return { power, mass, grip, cornerGrip: grip * cornerGrip, steerResponse, brake, drag, topSpeed, zeroSixty, drive: car.drive, nitro };
}

// 0..1 bars for the garage, scaled against the best fully upgraded car.
export function statBars(car, up = {}) {
  const s = carStats(car, up);
  const clamp = (v) => Math.max(0.04, Math.min(1, v));
  return {
    speed: clamp((s.topSpeed - 40) / (118 - 40)),
    accel: clamp((9.5 - s.zeroSixty) / (9.5 - 2.2)),
    handling: clamp((s.cornerGrip * Math.sqrt(s.steerResponse) - 0.8) / (1.9 - 0.8)),
    braking: clamp((s.brake - 0.9) / (1.8 - 0.9)),
  };
}

// Streak multiplier ladder. A streak reaches a rung once it has made `need`
// scoring moves, and pays out cash * mult when it ends. Each rung costs more
// moves than the one before, and the step grows faster than the multiplier:
// x45 to x50 takes about as many moves as x20 to x40. A streak of a move a
// second reaches x20 in about a minute and x50 in about thirteen.
// `color` is the tier's colour in the HUD (multiplier, name, timer bar,
// tier-up flash); from x25 `grad` adds a shimmering gradient on the figures.
export const TIERS = [
  { mult: 1, name: '', color: '#ffffff', need: 0 },
  { mult: 2, name: 'Warmed Up', color: '#b8f24a', need: 3 },
  { mult: 3, name: 'Slick', color: '#ffd23f', need: 7 },
  { mult: 5, name: 'Wild', color: '#ff9f1c', need: 12 },
  { mult: 7, name: 'Reckless', color: '#ff5a3c', need: 19 },
  { mult: 10, name: 'Unreal', color: '#ff3d9a', need: 29 },
  { mult: 15, name: 'Insane', color: '#b05cff', need: 43 },
  { mult: 20, name: 'Untouchable', color: '#5ce1ff', need: 64 },
  { mult: 25, name: 'Ghost', color: '#a9bcff', grad: ['#a9bcff', '#5ce1ff'], need: 95 },
  { mult: 30, name: 'Supersonic', color: '#6fe6ff', grad: ['#5ce1ff', '#c58bff'], need: 140 },
  { mult: 35, name: 'Lawless', color: '#ff6fd8', grad: ['#ff5ad1', '#ffb347'], need: 210 },
  { mult: 40, name: 'Mythic', color: '#ffc94d', grad: ['#ffe066', '#ff5a3c'], need: 320 },
  { mult: 45, name: 'Godlike', color: '#fff3c4', grad: ['#ffffff', '#ffd23f', '#ff9f1c'], need: 490 },
  { mult: 50, name: 'Immortal', color: '#ff8af0', grad: ['#ff4d6d', '#ffb347', '#ffe066', '#7cf29a', '#5ce1ff', '#b98bff'], need: 780 },
];

// Base cash per scoring event, before the streak multiplier.
export const EVENTS = {
  overtake: { label: 'Overtake', cash: 1 },
  nearMiss: { label: 'Near Miss', cash: 3 },
  inches: { label: 'Inches', cash: 8 },
  cleanSwitch: { label: 'Clean Switch', cash: 2 },
  weaving: { label: 'Weaving', cash: 4 },
  fast: { label: 'Flat Out', cash: 2 },       // held above FAST_SPEED
  warp: { label: 'Warp Speed', cash: 5 },     // held above WARP_SPEED
  drift: { label: 'Drift', cash: 2 },         // per second of slide
  wallRide: { label: 'Wall Ride', cash: 3 },
  spin: { label: '360', cash: 20 },
  underTruck: { label: 'Slammed', cash: 25 },
};

export const FAST_SPEED = 53.6;   // m/s, 120 mph
export const WARP_SPEED = 76.0;   // m/s, 170 mph

export const START_CASH = 2500;

// ---------------------------------------------------------------- progression

export const RARITIES = [
  { name: 'Common', color: '#b9c0c8' },
  { name: 'Uncommon', color: '#5fd38a' },
  { name: 'Rare', color: '#4aa3ff' },
  { name: 'Epic', color: '#b46bff' },
  { name: 'Legendary', color: '#ffb02e' },
  // Added 2026-12-05 above Legendary. `grad` is its shimmer where the UI has
  // room for one (the crate reveal); everywhere else it reads as `color`.
  { name: 'Exotic', color: '#ff3fb4', grad: ['#ff3fb4', '#b46bff', '#4ee6ff'] },
];

// Every car's rarity, by car id. A car missing from this table (one added
// later) takes its rarity from its price through RARITY_PRICE, so new cars
// need no entry here. The starter car (price 0) is owned from the start and
// never comes out of a crate.
export const CAR_RARITY = {
  kestrel: 0, marlow: 0, wraith: 1, brawler: 1, vanta: 2, talon: 2, solace: 3, apex: 4,
  arashi: 4, corvid: 4, halcyon: 5, skald: 5, zenith: 5, tempest: 5,
};
// Price bands for cars without a CAR_RARITY entry: below 25,000 Common, below
// 70,000 Uncommon, below 180,000 Rare, below 450,000 Epic, below 1,000,000
// Legendary, Exotic above.
export const RARITY_PRICE = [25000, 70000, 180000, 450000, 1000000];
export function carRarity(car) {
  if (!car) return 0;
  const r = CAR_RARITY[car.id];
  if (Number.isInteger(r) && r >= 0 && r < RARITIES.length) return r;
  let i = 0;
  while (i < RARITY_PRICE.length && (car.price || 0) >= RARITY_PRICE[i]) i++;
  return i;
}

// Crates: pay cash (or spend a free roll) for one random prize. Two lines,
// kept apart: `kind: 'car'` crates give cars, `kind: 'paint'` crates give
// paints, finishes and the 2x cash boost. `odds` is the chance of each rarity
// in percent, Common first, and adds up to 100; within a rarity every prize is
// equally likely. A pricier crate in a line is never worse at any rarity.
// Exotic (the sixth rarity, 2026-12-05) comes from the two top car crates and,
// since the animated paints, the two top paint crates (Showroom 1%, Prism 8%).
// The car crates keep the ids of the old mixed crates: saves hold free rolls
// under them. `short` is the name on the crate card, under its tab.
export const CRATES = [
  { id: 'street', kind: 'car', name: 'Street Car Crate', short: 'Street', price: 10000, odds: [62, 28, 8, 1.8, 0.2, 0] },
  { id: 'pro', kind: 'car', name: 'Performance Car Crate', short: 'Performance', price: 40000, odds: [20, 40, 28, 10, 2, 0] },
  { id: 'elite', kind: 'car', name: 'Elite Car Crate', short: 'Elite', price: 140000, odds: [0, 15, 40, 33, 11, 1] },
  { id: 'exotic', kind: 'car', name: 'Exotic Car Crate', short: 'Exotic', price: 400000, odds: [0, 0, 20, 42, 30, 8] },
  { id: 'spray', kind: 'paint', name: 'Spray Paint Crate', short: 'Spray', price: 5000, odds: [50, 32, 13, 4.5, 0.5, 0] },
  { id: 'custom', kind: 'paint', name: 'Custom Paint Crate', short: 'Custom', price: 15000, odds: [20, 35, 30, 12, 3, 0] },
  { id: 'show', kind: 'paint', name: 'Showroom Paint Crate', short: 'Showroom', price: 40000, odds: [0, 20, 40, 28, 11, 1] },
  // Added 2026-12-05 with the animated paints: the only crate that leans on them.
  { id: 'prism', kind: 'paint', name: 'Prism Paint Crate', short: 'Prism', price: 120000, odds: [0, 0, 30, 38, 24, 8] },
];
// Free rolls saved before the crates were split, by old crate id: the old
// mixed crates become the car crate of the same tier. Unknown ids become a
// Street Car Crate (see save.js).
export const LEGACY_CRATES = { street: 'street', pro: 'pro', elite: 'elite' };

// Winning a car you already own pays cash by the car's rarity instead.
export const DUPLICATE_CASH = [4000, 10000, 25000, 60000, 150000, 400000];
// Winning a paint you already own pays this share of the crate's price.
export const PAINT_DUPLICATE_SHARE = 0.3;
export const BOOST_SECONDS = 600;       // one "2x cash" prize: ten minutes of driving

// XP needed to go from `level` to the next.
export function xpForLevel(level) { return Math.round(600 * Math.pow(level, 1.3) / 50) * 50; }
// What a new level pays: cash every level, a free car crate every fifth
// (5, 10, 15...; from level 50 every 25th is an Exotic Car Crate) and a free
// paint crate two levels before it (3, 8, 13...).
export function levelReward(level) {
  const reward = { cash: 1500 * level };
  if (level % 5 === 0) reward.roll = level >= 50 && level % 25 === 0 ? 'exotic' : level >= 30 ? 'elite' : level >= 15 ? 'pro' : 'street';
  else if (level % 5 === 3) reward.roll = level >= 30 ? 'show' : level >= 15 ? 'custom' : 'spray';
  return reward;
}

// Seven-day login track. Missing a day starts it over.
export const LOGIN_REWARDS = [
  { cash: 5000 }, { boost: 1 }, { cash: 12000 }, { roll: 'custom' }, { cash: 25000 }, { cash: 40000 }, { roll: 'pro' },
];

// Challenges. `metric` is a counter the game feeds; `mode` says whether the
// counter adds up over the period or keeps its best single value.
export const DAILY_CHALLENGES = [
  { id: 'd_dist10', metric: 'distance', mode: 'add', target: 10000, title: 'Drive 10 km', reward: { cash: 8000 } },
  { id: 'd_dist25', metric: 'distance', mode: 'add', target: 25000, title: 'Drive 25 km', reward: { cash: 15000 } },
  { id: 'd_near15', metric: 'nearMiss', mode: 'add', target: 15, title: 'Make 15 near misses', reward: { cash: 10000 } },
  { id: 'd_inches5', metric: 'inches', mode: 'add', target: 5, title: 'Pass 5 cars within inches', reward: { cash: 12000 } },
  { id: 'd_overtake60', metric: 'overtake', mode: 'add', target: 60, title: 'Overtake 60 cars', reward: { cash: 8000 } },
  { id: 'd_clean30', metric: 'cleanSwitch', mode: 'add', target: 30, title: 'Make 30 clean lane switches', reward: { cash: 8000 } },
  { id: 'd_mult7', metric: 'bestMult', mode: 'max', target: 7, title: 'Reach x7 in one streak', reward: { cash: 10000 } },
  { id: 'd_mult10', metric: 'bestMult', mode: 'max', target: 10, title: 'Reach x10 in one streak', reward: { cash: 18000 } },
  { id: 'd_mult20', metric: 'bestMult', mode: 'max', target: 20, title: 'Reach x20 in one streak', reward: { cash: 30000 } },
  { id: 'd_streak500', metric: 'streakCash', mode: 'max', target: 500, title: 'Bank $500 from one streak', reward: { cash: 12000 } },
  { id: 'd_earn2000', metric: 'earned', mode: 'add', target: 2000, title: 'Earn $2,000 from streaks', reward: { cash: 10000 } },
  { id: 'd_drift20', metric: 'drift', mode: 'add', target: 20, title: 'Drift for 20 seconds', reward: { cash: 10000 } },
  { id: 'd_top150', metric: 'topSpeed', mode: 'max', target: 67.06, title: 'Hit 150 mph', reward: { cash: 8000 } },
  { id: 'd_trap4', metric: 'trapStars', mode: 'add', target: 4, title: 'Earn 4 stars at speed traps', reward: { cash: 10000 } },
  { id: 'd_zone3', metric: 'zoneStars', mode: 'add', target: 3, title: 'Earn 3 stars in speed zones', reward: { cash: 12000 } },
  { id: 'd_boards5', metric: 'boards', mode: 'add', target: 5, title: 'Smash 5 bonus boards', reward: { cash: 9000 } },
  { id: 'd_truck1', metric: 'underTruck', mode: 'add', target: 1, title: 'Drive under a semi trailer', reward: { cash: 15000 }, lowCar: true },
];
export const WEEKLY_CHALLENGES = [
  { id: 'w_dist150', metric: 'distance', mode: 'add', target: 150000, title: 'Drive 150 km', reward: { roll: 'pro' } },
  { id: 'w_near200', metric: 'nearMiss', mode: 'add', target: 200, title: 'Make 200 near misses', reward: { roll: 'show' } },
  { id: 'w_mult15', metric: 'bestMult', mode: 'max', target: 15, title: 'Reach x15 in one streak', reward: { cash: 60000 } },
  { id: 'w_mult30', metric: 'bestMult', mode: 'max', target: 30, title: 'Reach x30 in one streak', reward: { roll: 'elite' } },
  { id: 'w_mult40', metric: 'bestMult', mode: 'max', target: 40, title: 'Reach x40 in one streak', reward: { roll: 'elite' } },
  { id: 'w_earn25k', metric: 'earned', mode: 'add', target: 25000, title: 'Earn $25,000 from streaks', reward: { cash: 50000 } },
  { id: 'w_top200', metric: 'topSpeed', mode: 'max', target: 89.41, title: 'Hit 200 mph', reward: { cash: 40000 } },
  { id: 'w_stars30', metric: 'stars', mode: 'add', target: 30, title: 'Earn 30 stars at speed traps and zones', reward: { roll: 'show' } },
  { id: 'w_race5', metric: 'raceWin', mode: 'add', target: 5, title: 'Win 5 races', reward: { roll: 'pro' } },
];
// Cars low enough to fit under a trailer; `lowCar` challenges need one owned.
export const LOW_CARS = ['vanta', 'solace', 'apex', 'talon'];

// Races against three rivals on the open highway.
export const RACES = [
  { id: 'sprint', name: 'Sprint', length: 2000, blurb: '2 km flat out through traffic.', prize: 1 },
  { id: 'run', name: 'Long Run', length: 5000, blurb: '5 km. Traffic thickens as you go.', prize: 2.2 },
  // rivals: how many opponents (default 3). traffic: false clears the road.
  // venue: where it is run (default the highway). laps: for circuits, instead of length.
  { id: 'oval', name: 'Oval', length: 0, laps: 5, venue: 'oval', blurb: 'Five laps of a banked mile oval. Brake for the turns.', prize: 2.8, traffic: false },
  { id: 'drag', name: 'Drag', length: 402, blurb: 'Quarter mile, one rival, empty road. All launch and shifts.', prize: 0.16, rivals: 1, traffic: false },
];
// Base purses for the starter car, before the event and placement multipliers.
// Raised on 2026-12-01 (owner: races paid too little). Hardcore rose least: a starter-car
// win must still fall short of a car crate (tests). xpPurse: the old purses, which set race XP.
export const RACE_DIFFICULTIES = [
  { id: 'easy', name: 'Easy', purse: 150, xpPurse: 100, reaction: 0.85, horizon: 75, forecast: 0, launch: 0.65, throttleRamp: 1.5, shiftRpm: 0.68, cornerGrip: 0.65, cornerBrake: 0.35 },
  { id: 'hard', name: 'Hard', purse: 500, xpPurse: 350, reaction: 0.26, horizon: 205, forecast: 1.15, launch: 0.24, throttleRamp: 0.55, shiftRpm: 0.91, cornerGrip: 0.84, cornerBrake: 0.48 },
  { id: 'hardcore', name: 'Hardcore', purse: 875, xpPurse: 700, reaction: 0.14, horizon: 300, forecast: 1.8, launch: 0.07, throttleRamp: 0.15, shiftRpm: 0.975, cornerGrip: 0.95, cornerBrake: 0.60, seek: true, look: 0.35,
    ghost: true, catchup: 1.0, catchupTop: 0.2, lead: 60, ghostBehind: 40, nitroFill: 12 },
];

export function racePrize(race, difficulty, place, car) {
  const share = [1, 0.25, 0.1, 0][place - 1] || 0;
  if (race.id === 'drag' && place !== 1) return 0;
  // A diminishing bonus gives mid-priced cars a meaningful step up. Drag has
  // a lower ceiling because its quarter mile can be replayed in seconds.
  const value = Math.min(Math.max(car?.price || 0, 0), 600000);
  const multiplier = 1 + (race.id === 'drag' ? 1.5 : 3) * Math.sqrt(value / 600000);
  return Math.round(difficulty.purse * race.prize * share * multiplier / 10) * 10;
}

// ---------------------------------------------------------------- crash damage
// Crash damage (damage.js) and repairs, added 2026-11-21. Every zone runs 0 (as new) to 1
// (destroyed). An impact's damage comes from the car's own change of speed (delta-v, m/s):
// ((dv - dv0) / dvFull) ^ pow, so a tap does nothing, about 10 m/s is a moderate hit and
// about 25 m/s wrecks the zone it lands on (dvFull 18 in the first cut: a typical rear-ending
// at overtaking speed, 20-30 m/s closing, near enough wrecked the car at once). See _vault-work/highway-swerve-heat/crash-RESEARCH.md.
export const DAMAGE = {
  dv0: 1.5, dvFull: 24, pow: 1.25,
  swipe: 0.4,          // a side swipe does this share of an end-on hit of the same delta-v
  grind: 0.006,        // per second of grinding along a barrier, on that side, at full scrape
  // the engine's ladder (GTA's smoke stages): light smoke, thick dark smoke, fire; a fire
  // eats the engine (burn a second) until the car is a wreck
  smoke: 0.45, thick: 0.7, fire: 0.88, burn: 0.012,
  wreck: 0.9,          // overall damage past which the car limps
  // effects on driving, each at full damage of its system
  power: 0.6,          // engine: share of power lost
  top: 0.35,           // engine: share of top speed lost (a governor)
  frontTop: 0.1,       // crushed nose: share of top speed lost
  frontDrag: 0.5,      // crushed nose: extra drag
  grip: 0.32,          // a wheel's suspension: share of that wheel's grip lost (averaged over the four)
  pull: 0.16,          // rad/s the car turns toward a fully damaged front wheel's side at speed (half for a rear one)
  limpPower: 0.14, limpTop: 0.32,     // a wreck: share of power and top speed left
  // the HUD's bands: light (yellow), moderate (orange), severe (red), destroyed (flashing red)
  bands: [0.05, 0.25, 0.5, 0.85],
  // cars with the engine behind the driver: it takes rear impacts, and smokes from the back
  rearEngine: ['bramble', 'solace', 'apex', 'scorpia', 'wisp', 'havoc', 'arashi', 'halcyon', 'skald', 'zenith', 'tempest'],
};

// A running repair costs the base fee plus a damage-scaled amount. Minor scrapes
// below the minimum and automatic safehouse repairs are free.
export const REPAIR = { base: 100, floor: 300, share: 0.002, min: 0.02, round: 10 };

// After the player crashes into a car (an end-on hit, every mode; owner, 2026-11-22): a few
// seconds as a ghost, blinking, passing through every other car, so one crash
// does not chain into the next.
export const GHOST = { seconds: 2.5, minHit: 4, flashHz: 6, duty: 0.6 };
