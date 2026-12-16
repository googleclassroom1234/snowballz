// Who made what. Shown on the Credits screen (menu.js). The upload leaves out
// the CREDITS.md files beside the assets, so this is where the attribution
// that CC-BY and CC-BY-SA licences ask for reaches the player. Car models are
// read from assets/cars/manifest.json, which carries each model's source,
// author and licence; the rest is listed here. Keep it in step with the
// CREDITS.md files.
const STATIC = [
  ['City', [
    ['Parked cars beside the viaduct (the traffic models, simplified)', '"Generic passenger car pack" by Comrade1280, sketchfab.com/3d-models/generic-passenger-car-pack-20f9af9b8a404d5cb022ac6fe87f21f5; separated, resized and simplified', 'CC BY 4.0'],
  ]],
  ['Daily rewards', [
    ['Car crate pictures on the road trip (the game\'s Kestrel 1.6, Vanta RS, Solace V12 and Tempest VR in black)', 'rendered from the car models listed under Vehicles, by their authors: lubomircenovsky (CC BY-SA 3.0), tyrant monkey (CC0), Eric Chadwick and Darmstadt Graphics Group (CC BY 4.0), weeadamp (CC BY 4.0)', 'as the models'],
  ]],
  ['Road and city surfaces', [
    ['Photo-scanned asphalt, concrete, brick, stone, metal and ground', 'Sergej Majboroda, Rob Tuytel, Dimitrios Savva, Charlotte Baglioni, Jenelle van Heerden, Dario Barresi, Poly Haven (polyhaven.com)', 'CC0'],
  ]],
  ['Radio', [
    ['"Cold Night"', 'Kim Lightyear, opengameart.org/content/cold-night; trimmed, faded and levelled', 'CC BY 3.0'],
    ['"Mist City"', 'Section7 at OpenGameArt, opengameart.org/content/mist-city; trimmed, faded and levelled', 'CC BY 4.0'],
    ['"Rock_Theme"', 'Alexandr Zhelanov (soundcloud.com/alexandr-zhelanov), opengameart.org/content/rocktheme; faded and levelled', 'CC BY 4.0'],
    ['Nine further tracks', 'their authors at OpenGameArt.org', 'CC0'],
  ]],
  ['Sound', [
    ['Engines, tyres, wind, impacts, rain and thunder', 'field and dyno recordings released to the public domain by their recordists', 'CC0'],
    ['Interface sounds', 'Kenney (kenney.nl)', 'CC0'],
  ]],
  ['Type', [
    ['Barlow Condensed', 'The Barlow Project Authors', 'SIL OFL 1.1'],
    ['Overpass and Overpass Mono', 'The Overpass Project Authors', 'SIL OFL 1.1'],
    ['Anybody', 'The Anybody Project Authors', 'SIL OFL 1.1'],
  ]],
  ['Code', [
    ['three.js', 'three.js authors (threejs.org)', 'MIT'],
    ['meshoptimizer decoder', 'Arseny Kapoulkine', 'MIT'],
  ]],
];

let _cars = null;

// [[section, [[what, who, licence], ...]], ...]: cars first, then the rest.
export async function credits() {
  if (!_cars) {
    _cars = [];
    try {
      const res = await fetch(new URL('../assets/cars/manifest.json', import.meta.url));
      const seen = new Set();
      for (const c of (await res.json()).cars) {
        if (!c.author || !c.source || c.source === 'made in Blender' || seen.has(c.source)) continue;
        seen.add(c.source);
        _cars.push([c.role === 'traffic' ? 'Traffic model' : 'Car model', c.source, c.license || '']);
      }
    } catch (e) { /* the list below still shows */ }
    _cars.push(['Other vehicles, the oval and the city kit', 'modelled for Highway Swerve', 'CC0']);
  }
  return [['Vehicles', _cars], ...STATIC];
}
