// Highway Swerve: entry point. Owns the renderer, the two scenes (garage and
// road), the game loop, and the wiring between physics, traffic, scoring,
// sound and the interface.
import * as THREE from 'three';
import { CARS, PAINTS, RACES, UPGRADES, GHOST, MPS_TO_MPH, MPS_TO_KMH, CAR_LEVELS, metresFor } from './data.js';
import { SLOTS, partKey, encodeFit, decodeFit } from './parts.js';
import { Save, KEY as SAVE_KEY } from './save.js';
import { pullSave, attach as attachCloud } from './cloud.js';
import { Input } from './input.js';
import { Vehicle } from './vehicle.js';
import { Traffic, TRAFFIC_TYPES } from './traffic.js';
import { Crash, CRASH } from './crash.js';        // hard crashes: the car rolls and flips (wreck.js)
import { Scoring } from './scoring.js';
import { CarLibrary, TrafficRenderer, fitWarmers } from './cars.js';
import { loadRims } from './fit.js';
import { CameraRig, CAMERA_LABELS } from './camera.js';
import { Effects } from './effects.js';
import { World } from './world.js';
import { Sky } from './sky.js';
import { GameAudio } from './audio.js';
import { Hud } from './hud.js';
import { Garage } from './garage.js';
import { Customise } from './customise.js';
import { Menu, createLoading } from './menu.js';
import { Progress } from './progress.js';
import { MeetRace, RaceMeet, BEST } from './netrace.js';    // races (race.js), and the ones from a lobby
import { Meta } from './meta.js';
import { Post } from './post.js';
import { Reflections, CAR_LAYER, PROBE_LIFT } from './reflect.js';
import { Radio } from './radio.js';
import { PhotoMode } from './photo.js';
import { Minimap } from './minimap.js';
import { ZONE_NAMES } from './zones/index.js';
import { Entry } from './entry.js';
import { HeatMode } from './heatmode.js';
import { DamageHud } from './damagehud.js';      // crash damage panel (damage.js, 2026-11-21)
import { DAMAGE } from './data.js';
import { buildRoom, ROOM } from './workshop.js';
import { TimeTrial } from './trial.js';        // time trials on the mountain pass (pass.js, 2026-12-06)
import { routeLayout } from './coursekit.js';
import { trialTrack, trialRoute, DEFAULT_ROUTE } from './tracks.js';
import { loadStore, writeStore } from './trialdata.js';
import { Leaderboards, signInUrl } from './lbapi.js';   // online leaderboards (2026-12-06)
import { Cockpit } from './cockpit.js';          // cockpit view: cabin light, live mirrors, instruments, hands
import { LoopSites } from './sites.js';
import { CarPark } from './carpark.js';      // the car park the highway's drives begin in
import { LotLine, lotHint } from './lotline.js';
import { toolsFor, runTool, isFresh } from './ownertools.js';
import { Near, NEAR, nearestOf } from './near.js';       // the nearest driver ahead and behind
import { Calls, CALLS, callView, pickAd } from './calls.js';     // an open lobby to join: the blue sign
import { lobbyFromUrl, inviteLink, trialOf, isEvent } from './lobby.js';     // lobbies (docs/lobbies-plan.md)
import { driveSeed, hash32 } from './route.js';
import { OnlineSession, onlineError, checkServer } from './online.js';    // the shared highway: the game server's session
import { Chat } from './chat.js';
import { goalList } from './goals.js';        // the challenges on the driving screen
import { CrateStage, CRATE_ACCENT } from './cratestage.js';      // where crates are opened, in 3D

const STEP = 1 / 120;                 // physics step
const DAY_LENGTH = 16 * 60;           // seconds for a full day in 'cycle'
// The highway's weather is the same for everybody, by the clock: in two of every three stretches of six
// minutes there is a shower, and these are how hard it rains at a time (seconds).
const sharedRain = (t) => {
  const slot = Math.floor(t / 360), r = (k) => hash32(slot, k) / 4294967296, at = t - slot * 360, from = 150 + 100 * r(2);
  return r(1) < 0.67 && at > from && at < from + 70 + 50 * r(3) ? 0.55 + 0.45 * r(4) : 0;
};
const TIMES = { day: 13, sunset: 18.7, night: 23.5 };
const TRAP_FIRST = 1800, TRAP_GAP = 2600;   // speed traps along the highway (metres)
const ZONE_FIRST = 3100, ZONE_GAP = 2600, ZONE_LEN = 800;   // speed zones: the average speed over 800 m, between the traps
const ZONE_STARS = [70, 100, 130], ZONE_CASH = [0, 400, 1000, 2000];
const BOARD_GAP = 1100, BOARD_LAT = 9.55;    // bonus boards: one every 1.1 km on a shoulder, this far off the centreline
const QUALITY_ORDER = ['low', 'medium', 'high'];
// Customise's overview camera height is taken from this (customiseCamera).
const SHOWROOM = { eye: 1.6 };
// The garage screen's camera (frameGarage), after the Roblox version's Showroom.luau: degrees
// round from the car's nose (+ toward its left, the side the room's back wall is seen past), up,
// metres away, the lens (vertical degrees, at 16:9; a narrower window widens it), and the slow
// sway to and fro (degrees, radians a second). Kept inside the room's walls.
const GARAGE_CAM = { yaw: 33, pitch: 8, dist: 6.2, fov: 44, sway: 8, slow: 0.16, aperture: 0.00018 };
const GARAGE_LOOK = { blur: 0, fringe: 0, vignette: 0.24, bloom: 0.28, threshold: 3.0, exposure: 1, golden: 0, night: 0, sunAmt: 0, sharp: 0.35,
  dof: { focus: 11.8, aperture: 0.00038, maxblur: 0.0055 } };
// Scoring move -> challenge counter.
const METRIC = { overtake: 'overtake', nearMiss: 'nearMiss', inches: 'inches', cleanSwitch: 'cleanSwitch', weaving: 'cleanSwitch', drift: 'drift', underTruck: 'underTruck' };
// Local testing (owner, 2026-11-21): served from this machine, every car is owned and fully
// upgraded, and the account sync is off so the unlocked save never reaches a Kerro account.
// Nothing changes on any other host.
const LOCAL_DEV = typeof location !== 'undefined' && /^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])$/.test(location.hostname);
// One Legendary car stays as bought, so the owner can see a stock car and buy upgrades on it
// (owner, 2026-12-05). Its upgrades are cleared once; later purchases are kept. Cash is topped up.
const LOCAL_STOCK_CAR = 'corvid', LOCAL_CASH = 999999999;
function unlockAll(save) {
  const up = {};
  for (const t of UPGRADES) up[t.id] = t.levels.length - 1;
  let stockReset = false;
  try { stockReset = localStorage.getItem('hs.dev.stockReset') === LOCAL_STOCK_CAR; } catch { /* storage blocked */ }
  for (const c of CARS) {
    const st = save.data.cars[c.id] || (save.data.cars[c.id] = { paint: c.paint, up: {} });
    st.metres = Math.max(st.metres || 0, metresFor(CAR_LEVELS));      // every car at the top level, so every upgrade can be bought
    if (c.id === LOCAL_STOCK_CAR) { if (!stockReset) st.up = {}; continue; }
    st.up = { ...up };
  }
  try { localStorage.setItem('hs.dev.stockReset', LOCAL_STOCK_CAR); } catch { /* storage blocked */ }
  save.data.cash = LOCAL_CASH;
  // Every paint too, the crate-only finishes included (owner, 2026-12-05).
  for (const p of PAINTS) save.data.paints[p.id] = true;
  for (const s of SLOTS) for (const p of s.items) save.data.parts[partKey(s.id, p.id)] = true;
  save.write();
}

const money = (n) => '$' + Math.round(n).toLocaleString('en-US');
const _cuPos = new THREE.Vector3(), _cuLook = new THREE.Vector3(), _cuLook2 = new THREE.Vector3(), _cuSide = new THREE.Vector3();
const _gLook = new THREE.Vector3();
const REDUCED_MOTION = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };
// A paint's finish, from its color: saves made before finishes existed hold only the hex.
const finishFor = (hex) => { const p = PAINTS.find((x) => x.hex === hex); return (p && p.finish) || 'gloss'; };

const $ = (id) => document.getElementById(id);

function outdoorEnv() {
  const scene = new THREE.Scene();
  scene.add(new THREE.Mesh(new THREE.SphereGeometry(50, 32, 16), new THREE.ShaderMaterial({
    side: THREE.BackSide, toneMapped: false,
    vertexShader: 'varying vec3 vP; void main(){ vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 ); }',
    fragmentShader: `varying vec3 vP;
      void main(){
        vec3 d = normalize( vP );
        vec3 sky = mix( vec3( 0.80, 0.88, 1.0 ) * 1.2, vec3( 0.20, 0.42, 0.85 ), pow( clamp( d.y, 0.0, 1.0 ), 0.45 ) );
        vec3 gnd = mix( vec3( 0.2, 0.2, 0.21 ), vec3( 0.085, 0.085, 0.09 ), clamp( - d.y * 3.0, 0.0, 1.0 ) );
        vec3 c = d.y > 0.0 ? sky : gnd;
        float s = max( dot( d, normalize( vec3( 0.35, 0.7, 0.5 ) ) ), 0.0 );
        c += vec3( 1.0, 0.95, 0.85 ) * ( pow( s, 600.0 ) * 40.0 + pow( s, 24.0 ) * 0.3 );
        gl_FragColor = vec4( c, 1.0 );
      }`,
  })));
  return scene;
}
const canvas = $('view');

// The site's player keeps its loading screen up until the game says it is
// running (the same messages js/game-ready.js sends for vault games).
function tellPlayer(state) {
  if (window.parent === window) return;
  try { window.top.postMessage({ gv: state }, location.origin); } catch (e) { /* cross-origin embed */ }
}
tellPlayer('starting');

function fail(message) {
  const el = $('fail');
  el.textContent = message;
  el.style.display = 'grid';
  tellPlayer('ready');           // show the message instead of an endless loader
}

class Game {
  constructor() {
    this.save = new Save();
    // (after the owner tools' Start over, a local host plays as a new player until they switch it back)
    if (LOCAL_DEV) { if (!isFresh()) unlockAll(this.save); } else attachCloud(this.save);
    this.progress = new Progress(this.save);
    this.state = 'loading';          // loading | garage | drive
    this.paused = false;
    this.acc = 0;
    this.last = performance.now();
    this.frameMs = 16;
    this.tuneClock = 0;
    this.timeOfDay = 17.2;
    this.runDistance = 0;
    this.runTop = 0;
    this.runTime = 0;                // seconds driven this run (for the online boards' checks)
    this.lastHitAt = -10;
    this.clock = 0;
    this.muted = false;
    this.mode = 'free';              // free | highway: what a drive on the highway is (highway: Heat Run, heatmode.js)

    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.0;
    // Shaders built ahead of time are built for where the scene is drawn: the post-processing's own
    // picture, whose colours and tone mapping are not the screen's. (Until 2026-12-11 they were built
    // for the screen, so all but the 'low' tier built them again on the road, at their first sight.)
    // Without post-processing ('low') that is the screen, so the screen is bound for the compile:
    // a target left bound by an earlier pass made the low tier build every road shader for it, then
    // again for the screen, twice the shaders to compile while loading (2026-12-16).
    const compile = renderer.compile;
    renderer.compile = (...args) => {
      const to = this.post && this.post.enabled ? this.post.sceneTarget : null, was = renderer.getRenderTarget();
      if (to !== was) renderer.setRenderTarget(to);
      try { return compile.apply(renderer, args); } finally { if (to !== was) renderer.setRenderTarget(was); }
    };
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;      // the plain PCF filter measured no faster (2026-11-16)
    this.renderer = renderer;
    this.maxRatio = Math.min(window.devicePixelRatio || 1, 1.5);
    this.ratio = this.maxRatio;
    this.post = new Post(renderer);
    this.reflections = new Reflections(renderer);
    this.cockpit = new Cockpit(renderer);

    const pmrem = new THREE.PMREMGenerator(renderer);
    // What paint and chrome mirror where there is no live reflection map (the
    // 'low' tier): an open sky over dark asphalt with a sun, not a white room,
    // which turned every dark car to chrome.
    this.envMap = pmrem.fromScene(outdoorEnv(), 0.03).texture;
    pmrem.dispose();

    this.camera = new THREE.PerspectiveCamera(62, 16 / 9, 0.3, 4000);
    this.camera.layers.enable(CAR_LAYER);
    this.post.camera = this.camera;
    this.rig = new CameraRig(this.camera);

    this.audio = new GameAudio();
    this.audio.setMaster(this.save.settings.master);
    this.radio = new Radio({ volume: this.save.settings.music });
    this.radio.onChange((now) => {          // N (or the setting itself): the Radio station setting follows
      const id = now.station ? now.station.id : 'off';
      if (this.save.settings.radio !== id) this.save.setSetting('radio', id);
    });
    this.radio.onChange((now) => {
      if (this.state !== 'drive') return;
      this.hud.toast(now.station ? `${now.station.name}${now.track ? ': ' + now.track.title + ', ' + now.track.artist : ''}` : 'Radio off');
    });

    this.hud = new Hud($('hud'), { settings: this.save.settings });
    this.hud.setMode('hidden');
    this.minimap = new Minimap($('hud'));
    this.near = new Near($('hud'), { units: () => this.save.settings.units });
    this.calls = new Calls(document.body, $('meta'), { onPress: () => this.pressCall() });
    this.callLook = 0; this.gads = null;
    this.menu = new Menu($('menu'), {
      save: this.save, audio: this.audio,
      onResume: () => this.resume(),
      onGarage: () => this.toGarage(),
      onRestart: () => {
        if (this.mode === 'highway' && this.net) this.net.toLot();
        if (this.meet.on) { this.resume(); this.meet.quit(); return; }        // a lobby's race or trial: out of it, back to the lobby
        const race = this.race.active ? this.race.def : null;
        const trial = this.trial.route ? this.trial.route.id : null;
        this.resume();
        this.endRun();
        if (this.lastHeatStats) this.hud.toast('Run recorded');
        this.pendingRace = race;
        if (trial && this.venue.trial) this.pendingTrial = trial;
        this.startRun();
      },
      onPhoto: () => this.enterPhoto(),
      onSettingsChanged: () => this.applySettings(),
      // the Players screen of the shared highway
      onReport: (id, reason) => { if (this.net) this.net.report(id, reason); },
      onKick: (id) => { if (this.net) this.net.kick(id); },
      onMute: (name) => { const M = this.chat.muted; if (M.has(name)) M.delete(name); else M.add(name); return M.has(name); },
      // the owner's test tools at the end of Settings: only when served from this machine (ownertools.js)
      tools: toolsFor(location.hostname),
      onTool: (id) => this.ownerTool(id),
    });
    this.photo = new PhotoMode({
      canvas,
      onExit: () => this.exitPhoto(),
      onTime: (hours) => { this.timeOfDay = hours; this.sky.setTime(hours); },
      // Rain on or off at once, for the picture; the weather setting takes over again afterwards.
      onRain: () => { const W = this.weather; if (!W || this.venue.track) return false; const on = W.rain < 0.5; W.rain = on ? 0.9 : 0; W.wet = on ? 1 : 0; return on; },
    });
    this.garage = new Garage($('garage'), {
      save: this.save, progress: this.progress, audio: this.audio,
      onPreview: (carId, paintHex) => this.preview(carId, paintHex),
      // DRIVE opens the Play screen (owner, 2026-12-14): the highway, a race or trial alone, or a lobby.
      onDrive: () => this.meta.openModes(),
      onSettings: () => this.menu.openSettings(),
      onCrates: (carId) => this.meta.openCrates('car', carId),     // a car not owned yet: its plate opens the car crates
      onCustomise: (tab) => this.openCustomise(tab),
      onOpen: (name) => this.meta.openScreen(name),      // the menu's Play, Race, Crates, Challenges, Daily and Leaderboards
    });
    // Customise (paint and upgrades, 2026-12-05): over the showroom, the garage's panels put away.
    this.custom = new Customise($('custom'), {
      save: this.save, audio: this.audio,
      onPreview: (carId, paintHex, finish) => this.preview(carId, paintHex, finish),
      onFit: (carId, fit, word) => this.previewFit(carId, fit, word),
      onTry: (slot) => { const f = this.shown && this.shown.fitted; if (slot === 'siren' && f && f.dress) f.dress.trySiren(); },
      onClose: () => { if (this.state === 'garage') { this.garage.open(); this.meta.setGarage(true); this.meta.refresh(); } },
    });
    this.lb = new Leaderboards();      // the online boards (lbapi.js): read by anyone, posted to when signed in
    this.meta = new Meta($('meta'), {
      save: this.save, progress: this.progress, audio: this.audio, boards: this.lb,
      onPreview: (carId, paintHex, finish) => {
        if (carId) { this.preview(carId, paintHex, finish); return; }
        const st = this.save.carState(this.save.carId);
        this.preview(this.save.carId, st.paint, st.finish);
      },
      // The Crates screen's 3D stage (cratestage.js): meta.js says what happens, main.js has the renderer.
      onStage: (ev, d) => this.stageEvent(ev, d),
      // The Daily screen's road trip (trip.js): the player's own car, side on.
      onCarShot: () => this.carShot(),
      // A progression screen takes the middle of the window: the garage panels step aside.
      onOverlay: (open) => {
        if (this.state !== 'garage') return;
        if (open) this.garage.close(); else { this.garage.open(); this.meta.refresh(); }
      },
      // The mode menu (CHOOSE YOUR MODE): Heat Run on the highway everybody shares, or a free drive
      // alone. Races go through onRace.
      onMode: (id, opts) => {
        if (id === 'trial') { this.startTrial((opts && opts.route) || DEFAULT_ROUTE); return; }
        if (id === 'highway') { this.startHighway(); return; }
        this.mode = 'free'; this.modeOpts = opts || {}; this.drive();
      },
      onRace: (raceId, difficulty) => {
        if (this.raceStarting || this.pendingRace) return;
        const def = RACES.find((r) => r.id === raceId);
        if (!def) return;
        this.mode = 'free';
        this.raceStarting = true;
        this.pendingRace = { id: raceId, difficulty };
        this.useVenue(def.venue || 'road').then(() => { this.raceStarting = false; this.drive(); }, (err) => {
          this.raceStarting = false;
          console.error(err); this.pendingRace = null; this.setVenue('road'); this.hud.toast('That race could not load');
        });
      },
      onRacePlayers: (raceId) => this.hostLobby({ open: true, ev: raceId }),      // a lobby for that race
      lobby: {      // the lobby screen's (docs/lobbies-plan.md): what it shows, and what its buttons do
        view: () => this.lobbyView(),
        host: (o) => this.hostLobby(o),
        join: (code) => this.joinLobby(code),
        leave: () => this.leaveLobby(),
        setEvent: (ev) => { if (this.party && this.party.host) this.party.setEvent(ev); },
        setOpen: (open) => { if (this.party && this.party.host) this.party.setOpen(open); },
        start: () => { if (this.party && this.party.host) this.party.start(); },
        boot: (id) => { if (this.party && this.party.host) this.party.boot(id); },
        list: () => checkServer({ fresh: true }).then((h) => (h.ok && Array.isArray(h.lobbies) ? h.lobbies : [])),
      },
      onProgress: () => this.garage.refresh(),      // the level and the menu's counts, in the garage's top bar and menu
    });

    this.input = new Input({ onAction: (a) => this.action(a) });
    this.library = new CarLibrary();

    addEventListener('resize', () => this.resize());
    // F3: a small readout of frame rate and what the game is drawing, for reporting a slow machine.
    addEventListener('keydown', (e) => { if (e.code === 'F3') { e.preventDefault(); this.toggleStats(); } });
    // K on the garage joins the lobby on the sign (on the road it is input.js's 'join')
    addEventListener('keydown', (e) => {
      if (e.code !== 'KeyK' || e.repeat || e.metaKey || e.ctrlKey || e.altKey || this.state !== 'garage' || !this.calls.shown) return;
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement && document.activeElement.tagName)) return;
      e.preventDefault(); this.pressCall();
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) { if (this.state === 'drive' && !this.paused) this.pause(); this.audio.suspend(); this.radio.setPlaying(false); }
      else this.audio.resume();
    });
    // The first key or click unlocks audio.
    const unlock = () => this.audio.resume();
    addEventListener('pointerdown', unlock); addEventListener('keydown', unlock);
  }

  async start() {
    // (the instrument cluster's engine start plays the starter once the browser allows sound;
    // a key it takes for itself still unlocks the sound)
    const loading = createLoading($('menu'), { onEngine: (delay, crank) => this.audio.startUp(delay, crank), onGesture: () => this.audio.resume() });
    loading.progress(0.02, 'Warming up');
    // The site's own loader (the Kerro player) steps aside as soon as this game's loading
    // screen is on screen, so the player watches this one fill (2026-11-19, owner). Two
    // frames, so it is painted first. Only this game says 'ready' this early.
    requestAnimationFrame(() => requestAnimationFrame(() => tellPlayer('ready')));
    const defaults = {};
    for (const t of TRAFFIC_TYPES) defaults[t.model] = { length: t.length, width: t.width, height: t.height };
    // Only the traffic and the car the player last drove load up front; the
    // other cars load when the garage first shows them.
    const mine = CARS.find((c) => c.id === this.save.carId) || CARS[0];
    loading.car(mine.name);
    const wanted = [mine.model, ...TRAFFIC_TYPES.map((t) => t.model)];
    // Sound loads alongside the models; the game still starts if it fails. Only what the
    // first run needs comes up front (driving, impacts, interface, this car's engine):
    // weather and thunder follow in the background, another engine when its car is driven.
    const sound = this.audio.load ? this.audio.load({ defer: true, engine: mine.engine }).catch((e) => console.warn('[audio] load failed', e)) : Promise.resolve();
    await this.library.load(wanted, defaults, (f) => loading.progress(0.04 + f * 0.31, 'Loading cars'));
    loading.progress(0.36, 'Loading sound');
    await sound;
    await this.radio.load();
    // The station: this browser's last choice ('hs.radio', which radio.js keeps) wins, so a save from
    // before the Radio station setting keeps its station; else the setting's (a first-time player's
    // is the first station, Neon FM). Nothing plays until a run starts.
    let tuned = null;
    try { tuned = localStorage.getItem('hs.radio'); } catch (e) { /* storage blocked */ }
    this.radio.setPlaying(false);
    if (tuned !== null && tuned !== this.save.settings.radio && (tuned === 'off' || this.radio.stations.some((st) => st.id === tuned))) this.save.setSetting('radio', tuned);
    this.tuneRadio();

    loading.progress(0.46, 'Building the road');
    await new Promise((r) => setTimeout(r, 0));
    this.buildRoad();
    this.buildGarage();
    this.applySettings();
    this.resize();
    loading.progress(0.55, 'Warming up the road');
    loading.skippable();          // the road is built: from here SKIP (after 12 s) and the 40 s cap may cut the warm-up short
    await new Promise((r) => setTimeout(r, 0));
    // The shader compile was one blocking step at 92%, where the bar sat for most of the
    // load on a slow GPU: now it compiles in the background and the warm-up frames run one
    // per frame, each moving the bar (0.55 to 0.99).
    const warm = (f) => loading.progress(0.55 + f * 0.44, 'Warming up the road');
    warm.glide = (f, ms) => loading.glide(0.55 + f * 0.44, ms);
    warm.cut = () => loading.cut; warm.whenCut = loading.whenCut;
    await this.warmRoad(warm);
    loading.progress(1, 'Ready');
    loading.done();

    this.toGarage(true);
    this.renderer.setAnimationLoop((t) => this.frame(t));
    // Two frames, so the garage is on screen before the player fades its loader.
    requestAnimationFrame(() => requestAnimationFrame(() => tellPlayer('ready')));
  }

  // ------------------------------------------------------------ scenes

  buildRoad() {
    const scene = new THREE.Scene();
    this.scene = scene;
    this.bestQuality = this.guessQuality();
    const initialQuality = this.save.settings.quality === 'auto' ? this.bestQuality : this.save.settings.quality;
    this.world = new World({ scene, quality: initialQuality, seed: 1 });
    this.roadWorld = this.world;
    // The start of each free drive: a garage, its lot and an on-ramp (entry.js), on a road of
    // its own seed and start setting (route.js). The first drive is planned now, so the
    // road warmed up behind the loading screen is the one it starts on.
    this.entry = new Entry(this.world, scene);
    this.entry.room = () => buildRoom({ withDoor: false });      // its garage is the garage screen's room (workshop.js)
    this.prepared = null; this.entryOn = false; this.merged = true;
    this.carPark = new CarPark();
    this.carPark.onHome = () => this.toGarage();
    // The car park's big screen (bigscreen.js, drawn by lotview.js): the open public lobbies (the
    // session's `ads`; entry.park.setAds puts a list there straight away), who is in the car park, and
    // this week's boards.
    this.entry.screenFeed = { ads: () => (this.net && this.net.ads) || null, people: () => this.lotPeople(), board: (id) => this.lotBoard(id), units: () => this.save.settings.units };
    this.lotLine = new LotLine($('hud'));
    this.sky = new Sky({ scene });
    this.sky.setTime(this.timeOfDay);
    this.vehicle = new Vehicle(this.world);
    this.traffic = new Traffic(this.world, 7);
    this.traffic.applyManifest(this.library.byId);
    this.trafficView = new TrafficRenderer(scene, this.library, this.traffic.types);
    this.effects = new Effects(scene);
    this.scoring = new Scoring({
      onEvent: (e) => {
        this.hud.event(e);
        this.audio.play('event', {});
        this.vehicle.addNitro(0.035);              // risky driving refills the bottle
        // Every move pays at once, into the player's own cash, never hot cash (owner, 2026-12-12):
        // the cash readout counts up as the streak runs, and a crash ends the streak but takes
        // nothing it paid. The 2x boost doubles it; XP and challenges count the doubled cash too.
        const paid = e.cash * this.progress.cashFactor;
        if (paid > 0) {
          this.save.addCash(paid);
          this.scoring.paid += paid;
          this.gainXp(paid);
          this.challenge('earned', paid);
          if (this.heatMode && this.heatMode.active) this.heatMode.heat.stats.bankedPaid += paid;     // (the drive's banked figure and board)
        }
        if (this.heatMode) this.heatMode.onMove(e.cash);     // the heat rises move by move
        const metric = METRIC[e.id];
        if (metric) this.challenge(metric, 1);
        if (e.id === 'inches') this.challenge('nearMiss', 1);
      },
      onTier: (t) => {
        this.hud.tierUp(t);
        this.audio.play('tier', { level: t.level });
        this.challenge('bestMult', t.mult, 'max');
        if (this.heatMode) this.heatMode.onTier(t.mult);      // heat modes: a tier pays hot cash at once
      },
      onOver: (o) => {
        // The streak's cash is already the player's, move by move (onEvent): its end only says what
        // it paid, in red after a crash ("Streak over"). Nothing flies to the cash readout: it has it.
        const paid = this.scoring.paid;
        this.hud.streakOver({ earned: paid, best: o.best, crashed: o.crashed, tag: o.crashed ? 'Streak over' : null });
        this.audio.play(o.crashed ? 'lost' : 'bank', { amount: paid });
        if (paid > 0) this.challenge('streakCash', paid, 'max');
      },
    });
    this.race = new MeetRace(this.world);
    this.trial = new TimeTrial({ save: this.save, root: $('hud'), audio: this.audio });
    if (this.trial.hud) this.trial.hud.on.signin = () => window.open(signInUrl(), '_blank', 'noopener');
    this.rivalCars = [];
    this.heatMode = new HeatMode(this, $('hud'));
    if (this.renderer.compileAsync) this.heatMode.view.warm = (group) => this.renderer.compileAsync(group, this.camera, this.venues.road.scene);
    // hard crashes throw the player's car and the traffic (crash.js); only on the highway, or on a track
    this.crash = new Crash({
      vehicle: this.vehicle, traffic: this.traffic, can: () => this.merged,
      felt: (hit, b, k) => this.wreckFelt(hit, b, k), slide: (b) => this.wreckSlide(b),
      carFelt: (c, hit, k) => this.wreckHeard(c, hit.wheel ? 0.4 * k : k), pile: (c, k) => this.wreckHeard(c, k),
    });
    this.net = null;                 // the shared highway: the server session, from DRIVE until the garage (joinHighway); in a lobby's race, the lobby's
    this.party = null;               // the lobby the player is in (docs/lobbies-plan.md): its own session, from joining until Leave
    this.chat = new Chat($('hud'), {
      send: (text) => { if (this.net) this.net.chat(text); },
      typing: (on) => { this.input.typing = on; this.input.down.clear(); if (!on) canvas.focus(); },
    });
    this.meet = new RaceMeet(this, $('hud'));        // races from the car park (netrace.js)
    this.damageHud = new DamageHud($('hud'));        // crash damage: the car's zones, top right (damagehud.js)
    this.minimap.overlay = (...a) => this.heatMode.drawMap(...a);
    // Venues: the highway, and (built the first time it is raced on) the oval.
    // The active one's scene, world, sky and effects are swapped into this.*.
    this.venues = { road: { id: 'road', scene, world: this.world, sky: this.sky, effects: this.effects, track: false } };
    this.prepareDrive(this.highwayRoad());
    this.venue = this.venues.road;
    this.pose = this.vehicle;      // where to draw the player: the vehicle itself on the highway
    this.rivalPoses = [];
    this.camRoad = this.world;
    this.gates = this.buildGates(scene);
    this.focus = new THREE.Vector3();
    this.velocity = new THREE.Vector3();
  }

  // Start and finish arches for races: two posts and a chequered beam.
  buildGates(scene) {
    const c = document.createElement('canvas'); c.width = 256; c.height = 32;
    const g = c.getContext('2d');
    for (let x = 0; x < 16; x++) for (let y = 0; y < 2; y++) { g.fillStyle = (x + y) % 2 ? '#f4f4f4' : '#0c0c0c'; g.fillRect(x * 16, y * 16, 16, 16); }
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
    const width = this.world.wallOffset * 2 + 1.2;
    const post = new THREE.MeshStandardMaterial({ color: 0x2a2d33, roughness: 0.6, metalness: 0.5 });
    const beam = new THREE.MeshBasicMaterial({ map: tex, toneMapped: false });
    const make = () => {
      const gate = new THREE.Group();
      for (const x of [-width / 2, width / 2]) { const m = new THREE.Mesh(new THREE.BoxGeometry(0.5, 7.2, 0.5), post); m.position.set(x, 3.6, 0); gate.add(m); }
      const top = new THREE.Mesh(new THREE.BoxGeometry(width, 1.3, 0.3), beam); top.position.set(0, 7.0, 0); gate.add(top);
      gate.visible = false; scene.add(gate);
      return gate;
    };
    return { start: make(), finish: make() };
  }

  placeGate(gate, z) {
    const w = this.world;
    gate.position.set(w.centerX(z), w.height(z), z);
    gate.rotation.y = w.heading(z);
    gate.visible = true;
  }

  // Feed a challenge counter and announce anything it completes.
  challenge(metric, value, mode) {
    const done = this.progress.track(metric, value, mode);
    this.goalsStale = true;          // (drawn at the next half second: showGoals)
    for (const c of done) {
      if (this.hud.challengeDone) this.hud.challengeDone({ title: c.title, reward: c.rewardText });
      else this.hud.toast('Challenge done: ' + c.title);
      this.audio.play('challenge', {});
    }
  }

  // The crate stage (cratestage.js), for meta.js's Crates screen. ev: 'open', 'close', 'say', 'load',
  // 'stir', 'light', 'burst', 'rest'. Built when the screen opens, freed when it shuts; the showroom's car
  // stands on its table meanwhile.
  stageEvent(ev, d = {}) {
    if (ev === 'open') {
      if (!this.crateStage) {
        this.crateStage = new CrateStage(this.renderer);
        this.crateStage.onCar = () => { if (this.shown) { this.shown.group.position.y = this.garageTableTop || 0; this.turntable.add(this.shown.group); } };
      }
      const st = this.crateStage;
      st.loads = 0;
      st.open(this.showEnv || this.studioEnv);
      if (this.shown) st.setCar(this.shown.group);
      return;
    }
    const st = this.crateStage;
    if (!st || !st.on) return;
    const accent = (id) => CRATE_ACCENT[id] || '#ffffff';
    if (ev === 'close') st.close();
    else if (ev === 'say') { st.say(d.top, d.under); st.tint(accent(d.crate)); }
    else if (ev === 'load') st.load(d.kind, accent(d.crate), d.top, d.under);
    else if (ev === 'stir') st.stir(d.color, d.shaking);
    else if (ev === 'light') st.light(d.id);
    else if (ev === 'burst') st.burst(d.color, d.rarity, d.top, d.under);
    else if (ev === 'rest') st.rest(d.top, d.under);
    else if (ev === 'has') {         // may a browsed car be shown: its model is in, or a few more may be fetched a visit
      const def = CARS.find((c) => c.id === d.carId);
      if (!def) return false;
      if (this.library.has(def.model)) return true;
      if (st.loads < 4) { st.loads++; return true; }
      return false;
    }
  }

  // The player's car side on, for the Daily screen's road trip (trip.js): the showroom's car in its paint,
  // drawn once into a small render target and read back, kept until the car or its paint changes. Until
  // the showroom has that car built, its card picture (a three-quarter view, turned to face the road).
  carShot() {
    const id = this.save.carId, st = this.save.carState(id) || {}, car = this.showcase && this.showcase[id];
    const card = { src: 'assets/cars/cards/' + encodeURIComponent(id) + '.webp', flip: true };
    if (!car || !this.renderer) return card;
    const key = `${id}|${st.paint}|${st.finish}|${JSON.stringify(st.fit || null)}`;
    if (this.carShotKey === key) return this.carShotPic;
    const r = this.renderer, W = 720, H = 300;           // drawn at twice the size kept, for smooth edges
    const g = car.group.clone(true);
    g.position.set(0, 0, 0); g.rotation.set(0, -Math.PI / 2, 0); g.scale.setScalar(1);
    const scene = new THREE.Scene();
    const sun = new THREE.DirectionalLight('#ffd7b0', 2.4); sun.position.set(-2, 5, 6);
    scene.add(g, sun, new THREE.HemisphereLight('#ffe6d2', '#3b2a44', 1.1));
    g.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(g), c = box.getCenter(new THREE.Vector3()), s = box.getSize(new THREE.Vector3());
    const halfW = s.x / 2 * 1.04, halfH = Math.max(s.y / 2 * 1.06, halfW * H / W);
    const cam = new THREE.OrthographicCamera(-halfW, halfW, halfH, -halfH, 0.1, 50);
    cam.position.set(c.x, c.y, c.z + 20); cam.lookAt(c);
    const rt = new THREE.WebGLRenderTarget(W, H, { colorSpace: THREE.SRGBColorSpace });
    const was = { target: r.getRenderTarget(), color: r.getClearColor(new THREE.Color()), alpha: r.getClearAlpha() };
    const px = new Uint8Array(W * H * 4);
    try {
      r.setRenderTarget(rt); r.setClearColor(0x000000, 0); r.clear(); r.render(scene, cam);
      r.readRenderTargetPixels(rt, 0, 0, W, H, px);
    } finally {
      r.setRenderTarget(was.target); r.setClearColor(was.color, was.alpha);
      rt.dispose();
    }
    // the rows come up from the bottom; only the car's own height is kept
    const big = document.createElement('canvas'); big.width = W; big.height = H;
    const img = big.getContext('2d').createImageData(W, H);
    for (let y = 0; y < H; y++) img.data.set(px.subarray((H - 1 - y) * W * 4, (H - y) * W * 4), y * W * 4);
    big.getContext('2d').putImageData(img, 0, 0);
    const keepH = Math.min(H, Math.ceil(H * (s.y / 2 * 1.06) / halfH) + 2), top = Math.floor((H - keepH) / 2);
    const out = document.createElement('canvas'); out.width = W / 2; out.height = Math.ceil(keepH / 2);
    out.getContext('2d').drawImage(big, 0, top, W, keepH, 0, 0, out.width, out.height);
    this.carShotKey = key;
    this.carShotPic = { src: out.toDataURL('image/webp', 0.9), flip: false };
    return this.carShotPic;
  }

  // Who is in the car park: the player first, then the others there (online.js: the lot flag).
  lotPeople() {
    const net = this.net, out = [(net && net.you && net.you.name) || 'You'];
    if (net) for (const p of net.players.values()) if (p.lot && p.name) out.push(p.name);
    return out;
  }
  // This week's board for the big screen (lbapi.js), as last read: null until the first answer comes,
  // { error } if it could not be had. Read again after 45 s, or 15 s after a failure.
  lotBoard(id) {
    const c = this.lotBoards || (this.lotBoards = new Map()), now = performance.now();
    let e = c.get(id);
    if (!e || (!e.asking && now - e.at > 45000)) {
      if (!e) c.set(id, e = { at: now, data: null, asking: false });
      e.asking = true; e.at = now;
      this.lb.board(id, 'week').then((d) => { e.data = d; }, () => { e.data = e.data && !e.data.error ? e.data : { error: true }; e.at -= 30000; })
        .finally(() => { e.asking = false; });
    }
    return e.data;
  }

  // The challenges on the driving screen (goals.js), from progress.js as they stand now.
  showGoals() {
    this.goalsStale = false;
    this.hud.goals(goalList(this.progress.challenges(), { units: this.save.settings.units }));
  }

  // Miles for the car being driven (data.js "car levels").
  carMiles(metres) {
    for (const up of this.progress.drove(this.carDef.id, metres)) {
      this.hud.carLevel(up);
      this.audio.play('levelup', {});
    }
  }

  gainXp(n) {
    const ups = this.progress.addXp(n);
    for (const up of ups) {
      if (this.hud.levelUp) this.hud.levelUp({ level: up.level }); else this.hud.toast('Level ' + up.level);
      this.audio.play('levelup', {});
    }
  }

  // A photo-studio environment for the showroom: a dark room with long
  // softboxes, so paint picks up clean bands of light instead of clutter.
  buildStudioEnv() {
    const room = new THREE.Scene();
    room.add(new THREE.Mesh(new THREE.BoxGeometry(40, 20, 40), new THREE.MeshBasicMaterial({ color: 0x0a0b0e, side: THREE.BackSide })));
    const panel = (w, h, x, y, z, rx, ry, level, tint = 0xffffff) => {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(tint).multiplyScalar(level), side: THREE.DoubleSide }));
      m.position.set(x, y, z); m.rotation.set(rx, ry, 0); room.add(m);
    };
    for (const x of [-3.4, 0, 3.4]) panel(0.9, 13, x, 7.5, 0, Math.PI / 2, 0, 9);      // three strips overhead
    panel(11, 2.2, -11, 3.2, 0, 0, Math.PI / 2, 4, 0xbfd6ff);                          // cool wall of light, left
    panel(11, 2.2, 11, 3.2, 0, 0, -Math.PI / 2, 3, 0xffe2c0);                          // warm, right
    panel(14, 1.2, 0, 1.4, -13, 0, 0, 2.5);                                            // low strip behind
    panel(30, 30, 0, -0.01, 0, -Math.PI / 2, 0, 0.05);                                 // dark floor
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const tex = pmrem.fromScene(room, 0.02).texture;
    pmrem.dispose();
    return tex;
  }

  // The garage screen's scene: the car on the turntable in the garage (workshop.js), the room the
  // Roblox version shows behind its garage screen (2026-12-11; until then a photographed rooftop,
  // and before that a studio). The room is lit by its own strip lights, baked into it; the car by
  // the room itself (an environment map made from it once) and one lamp in the honeycomb over it,
  // which casts its shadow on the floor.
  buildGarage() {
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x07080a);
    this.studioEnv = this.buildStudioEnv();
    const room = buildRoom();
    room.group.position.z = -ROOM.car;            // the car (the turntable) stands at the origin
    scene.add(room.group);
    this.workshop = room;
    // the room as light: seen from a metre over the car, blurred into the levels the paint reads
    {
      const env = new THREE.Scene(), copy = room.group.clone();
      copy.position.set(0, -1, -ROOM.car);
      env.add(copy);
      const pmrem = new THREE.PMREMGenerator(this.renderer);
      this.showEnv = pmrem.fromScene(env, 0.02, 0.1, 60).texture;
      pmrem.dispose();
    }
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(11, 15), new THREE.ShadowMaterial({ opacity: 0.55 }));
    ground.rotation.x = -Math.PI / 2; ground.position.set(0, 0.004, -2.5); ground.receiveShadow = true;
    scene.add(ground);
    const key = new THREE.SpotLight(0xf2f5ff, 60, 0, 0.75, 0.8, 2);
    key.position.set(0.4, ROOM.height - 0.45, 0.6); key.target.position.set(0, 0, 0);
    key.castShadow = true; key.shadow.mapSize.set(1024, 1024); key.shadow.bias = -0.0004; key.shadow.normalBias = 0.02; key.shadow.radius = 6;
    key.shadow.camera.near = 1.5; key.shadow.camera.far = 9;
    const fill = new THREE.HemisphereLight(0xdfe6f0, 0x2a2a2c, 0.35);
    scene.add(key, key.target, fill);
    this.garageScene = scene;
    this.garageTableTop = 0;
    this.turntable = new THREE.Group();
    scene.add(this.turntable);
    this.garageCamera = new THREE.PerspectiveCamera(GARAGE_CAM.fov, 16 / 9, 0.1, 80);
    this.showcase = {};            // PlayerCar per car id
    this.shown = null;
    // spin: the turntable (Customise turns the car); orbit: the garage screen's camera round it
    this.spin = 0; this.spinVel = 0; this.orbit = 0; this.dragging = false;
    canvas.addEventListener('pointerdown', (e) => { if (this.state === 'garage') { this.dragging = true; this.dragX = e.clientX; } });
    addEventListener('pointerup', () => { this.dragging = false; });
    addEventListener('pointercancel', () => { this.dragging = false; });
    addEventListener('pointermove', (e) => {
      this.pointerX = (e.clientX / Math.max(1, window.innerWidth)) * 2 - 1;
      this.pointerY = (e.clientY / Math.max(1, window.innerHeight)) * 2 - 1;
      if (!this.dragging) return;
      const dx = e.clientX - this.dragX; this.dragX = e.clientX;
      // Customise turns the car on its turntable; the garage screen walks the camera round it
      if (this.custom && this.custom.isOpen) { this.spin += dx * 0.008; this.spinVel = dx * 0.4; }
      else this.orbit -= dx * 0.006;
    });
  }

  // Customise (js/customise.js) for the car being driven: the garage's panels and
  // the dock step aside; closing it brings them back (its onClose, above).
  openCustomise(tab) {
    if (this.state !== 'garage' || this.custom.isOpen || !this.save.owns(this.save.carId)) return;
    this.meta.close();
    this.garage.close();
    this.meta.setGarage(false);
    const st = this.save.carState(this.save.carId);
    this.preview(this.save.carId, st.paint, st.finish);
    this.cuCam = null;
    this.custom.open(this.save.carId, tab);
  }

  // Customise's camera. Overview: the garage's view, the car set left of the panel
  // (above it on a tall screen). An upgrade's view: close on its part, placed in the
  // car's own frame so the turntable carries the camera round with it and a drag
  // walks round the car. Eased toward where it should be; nothing shakes.
  customiseCamera(dt, cam, z) {
    const car = this.shown, d = (car && car.dims) || {};
    const L = d.length || 4.5, W = d.width || 1.9, H = d.height || 1.3, wb = d.wheelbase || L * 0.6, r = d.wheelRadius || 0.33;
    const bike = !!(car && car.bike);
    const tall = cam.aspect < 1;
    const tanV = Math.tan(THREE.MathUtils.degToRad(cam.fov / 2)), tanH = tanV * cam.aspect;
    const view = this.custom.view;
    const pos = _cuPos, look = _cuLook;
    if (view === 'overview') {
      // the garage screen's own view (frameGarage set it, inside the room's walls), from a little
      // further back for the tray, then framed as below
      look.set(0, 0.6, 0);
      pos.subVectors(cam.position, look).multiplyScalar(tall ? 1 : 1.1).add(look);
    } else {
      const side = 1;
      if (view === 'wheel') { look.set(bike ? 0 : W * 0.42 * side, r * 1.05, wb * 0.5); pos.set(2.3 * side, 0.55, 1.25); }
      else if (view === 'hood') { look.set(0, H * (bike ? 0.7 : 0.75), L * (bike ? 0.12 : 0.22)); pos.set(2.6, H * 0.5 + 1.4, L * 0.3 + 4.3); }
      else if (view === 'deck') { look.set(0, H * 0.75, -L * 0.2); pos.set(2.6, H * 0.5 + 1.5, -L * 0.3 - 4.4); }
      else if (view === 'side') { look.set(0, H * 0.45, 0); pos.set((L * 0.6) / Math.min(tanH * 0.64, tanV * 1.6) + W * 0.5, H * 0.25, 0.15); }
      else if (view === 'plate') { look.set(0, bike ? H * 0.55 : H * 0.42, -L * 0.5); pos.set(1.0, 0.42, -2.7); }
      // Customise's parts (customise.js LOOKS): the front three-quarter; the nose from low down; the
      // rear three-quarter from high (a spoiler); the top of the windscreen (a banner); the tail from low
      // down (a rear bumper: the nose's view turned round)
      else if (view === 'quarter') { look.set(0, H * 0.45, L * 0.04); pos.set(L * 0.72, H * 0.4 + 0.75, L * 0.95); }
      else if (view === 'nose') { look.set(0, H * 0.3, L * 0.36); pos.set(2.0, 0.08, 5.3); }
      else if (view === 'bumper') { look.set(0, H * 0.3, -L * 0.36); pos.set(2.0, 0.12, -5.3); }
      else if (view === 'wing') { look.set(0, H * 0.78, -L * 0.4); pos.set(2.1, 1.75, -3.3); }
      else if (view === 'brow') { look.set(0, H * (bike ? 0.8 : 0.86), L * (bike ? 0.15 : 0.1)); pos.set(1.0, 0.75, 3.6); }
      else { look.set(0, H * 0.5, -L * 0.45); pos.set(1.6, H * 0.35 + 0.55, -L * 0.1 - 4.6); }
      if (view !== 'side') {
        // back a little, for the tray below; the garage's lens keeps the room's width on a narrower
        // window (frameGarage), and where it can widen no further (64 degrees) the camera goes further out
        const k = (tall ? 1.15 : 1.4) * Math.max(1, Math.tan(GARAGE_CAM.fov * Math.PI / 360) * (16 / 9) / tanH);
        pos.multiplyScalar(k);
      }
      pos.add(look);
      const q = this.turntable.quaternion, y0 = this.turntable.position.y + (this.garageTableTop || 0);
      pos.applyQuaternion(q); look.applyQuaternion(q);
      pos.y += y0; look.y += y0;
      pos.y = Math.max(pos.y, 0.25);
    }
    // the car framed in the room Customise leaves: above the tray and left of what is picked, or
    // above both on a tall screen
    _cuSide.subVectors(look, pos);
    const far = _cuSide.length();
    if (tall) { const sh = far * tanV * 0.2; look.y -= sh; pos.y -= sh * 0.2; }      // (the picked item and the tray take the bottom third and more)
    else {
      const sh = far * tanV * 0.28; look.y -= sh; pos.y -= sh * 0.2;      // (the tray takes the bottom third)
      // (the side: as wide as css/ui.css .hs-cu--open's second column, max(280px, 46 units), of the width)
      const side = Math.max(280 / Math.max(1, window.innerWidth), 0.46 * Math.min(1 / cam.aspect, 0.5625));
      _cuSide.cross(THREE.Object3D.DEFAULT_UP).normalize().multiplyScalar(far * tanH * side);
      look.add(_cuSide); pos.add(_cuSide);
    }
    if (!this.cuCam) this.cuCam = { pos: cam.position.clone(), look: _cuLook2.set(0, 0.56, 0).clone() };
    const e = 1 - Math.exp(-dt * 3.2);
    this.cuCam.pos.lerp(pos, e);
    this.cuCam.look.lerp(look, e);
    cam.position.copy(this.cuCam.pos);
    cam.lookAt(this.cuCam.look);
    GARAGE_LOOK.dof.focus = this.cuCam.pos.distanceTo(this.cuCam.look);
  }

  preview(carId, paintHex, finish) {
    const def = CARS.find((c) => c.id === carId);
    if (!def) return;
    // Not loaded yet: fetch it, then show it if the player is still on it.
    const want = this.previewWant = `${carId}|${paintHex}|${finish || ''}`;
    if (!this.library.has(def.model)) {
      this.library.ensure(def.model).then(() => { if (this.previewWant === want) this.preview(carId, paintHex, finish); });
      return;
    }
    if (!this.showcase[carId]) {
      const car = this.library.createPlayer(def.model, paintHex);
      car.setPlate(def.name.split(' ')[0]);
      car.setEnvMap(this.showEnv || this.studioEnv);
      car.setEnvIntensity(1.0);
      // parked in the garage: lamps on low (DRIVE turns them up: the drive's own car)
      car.headMat.emissiveIntensity = 0.25; car.tailMat.emissiveIntensity = 0.4;
      this.showcase[carId] = car;
    }
    const car = this.showcase[carId];
    car.setPaint(paintHex, finish || finishFor(paintHex));
    this.dressShown(carId);
    if (this.shown !== car) {
      if (this.shown) this.shown.group.removeFromParent();
      car.group.position.y = this.garageTableTop;
      this.shown = car;
      if (this.crateStage && this.crateStage.on) this.crateStage.setCar(car.group);      // (on the crate stage's table while it is up)
      else this.turntable.add(car.group);
    }
  }

  // Customise tries parts on the showroom car (fit null: back to what the car has).
  previewFit(carId, fit, word) {
    this.fitTry = fit ? { carId, fit, word } : null;
    this.dressShown(carId);
  }
  // The showroom car in its fit (parts.js), or in the one being tried on.
  dressShown(carId) {
    const car = this.showcase[carId], t = this.fitTry;
    if (!car) return;
    if (t && t.carId === carId) car.setFit(t.fit, t.word);
    else car.setFit(this.save.carFit(carId), this.save.word);
  }

  // ------------------------------------------------------------ states

  toGarage(first) {
    if (this.state === 'drive') this.endRun();
    if (this.party && this.meet.on && this.meet.id && this.party.live) this.party.quitRace();      // (out of a lobby's race before its end)
    this.meet.reset(); this.lotBay = null;
    this.leaveHighway();
    if (this.lastHeatStats) { this.heatMode.hud.summary(this.lastHeatStats, () => {}); this.lastHeatStats = null; }
    if (this.venues) this.setVenue('road');
    this.state = 'garage';
    this.paused = false;
    this.menu.close();
    this.hud.setMode('hidden');
    this.input.setMenuMode(true);
    this.audio.horn(false);
    this.audio.door(0);
    this.radio.setPlaying(false);
    this.garage.open();
    if (first) {
      const st = this.save.carState(this.save.carId);
      this.preview(this.save.carId, st.paint, st.finish);
    }
    this.meta.setGarage(true);
    if (this.reloadPending) { this.updateReady(); return; }          // (an update waited for the end of the run)
    if (this.party) this.meta.openLobby();             // (back from a lobby's race: its screen again)
    else if (first) { const code = lobbyFromUrl(); if (code) { history.replaceState(null, '', location.pathname); this.joinLobby(code); } }      // an invite link
    // The next free drive's road is built while the garage is on screen (frameGarage).
    if (this.roadWorld && !this.roadReady()) this.prepareDrive(this.highwayRoad());
    this.askRoad();
    // Levels gained on the road are celebrated here, over the car.
    const ups = this.progress.takeLevelUps();
    if (ups.length) this.meta.celebrate(ups);
    // and the car levels that opened upgrades (a level that opens none had its note on the road)
    for (const up of this.progress.takeCarUps()) if (up.opened.length) this.meta.celebrate([{ level: up.to, car: up.name, opened: up.opened }]);
  }

  // Put the chosen car on the road. The same car as last time is kept as it is:
  // building it again would throw away its compiled shaders and stall the first
  // frame. A different car replaces it, and the old one is freed a moment later,
  // once the new one has been drawn and holds the shared shaders itself.
  mountPlayer(def, st) {
    const old = this.player;
    if (!old || this.playerModel !== def.model) {
      if (old) { old.group.removeFromParent(); setTimeout(() => old.dispose(), 2500); }
      this.player = this.library.createPlayer(def.model, st.paint);
      this.player.setPlate(def.name.split(' ')[0]);
      this.playerModel = def.model;
      this.player.group.traverse((o) => { if (o.isMesh) o.layers.set(CAR_LAYER); });   // kept out of its own reflections
    }
    this.player.setPaint(st.paint, st.finish || finishFor(st.paint));
    this.runFit = this.save.carFit(def.id);       // (its horn and siren: drive audio, toggleSiren)
    this.player.setFit(this.runFit, this.save.word);
    this.sirenOn = false;
    this.cockpit.attach(this.player, def.id);
    if (this.player.group.parent !== this.scene) this.scene.add(this.player.group);
  }

  // Draw the road once behind the loading screen, with the saved car on it, so
  // every shader it needs is compiled before the player presses Drive. Without
  // this the first frame on the road stalls for as long as the compiling takes.
  // onProgress(0..1): how far the warm-up has got.
  async warmRoad(onProgress = () => {}) {
    const state = this.state, paused = this.paused;
    const frame = () => new Promise((r) => requestAnimationFrame(() => r()));
    try {
      const def = CARS.find((c) => c.id === this.save.carId) || CARS[0];
      if (!this.library.has(def.model)) return;
      const st = this.save.carState(def.id);
      this.mountPlayer(def, st);
      this.applyEnv();
      this.carDef = def; this.carUp = st.up;
      this.vehicle.configure(def, st.up, this.library.dims(def.model));
      this.vehicle.reset(0, 2, 0);
      this.traffic.populate(0);
      if (this.prepared) this.entry.group.visible = true;      // its merge in view from here: its materials compile too
      // the shaders of parts and of other players' finishes: small meshes, seen only in these frames
      if (!this.fitWarm) this.fitWarm = fitWarmers(this.player);
      this.scene.add(this.fitWarm); this.fitWarm.visible = true;
      this.fitWarm.position.set(this.vehicle.x, this.vehicle.y + 0.5, this.vehicle.z);
      loadRims();          // in the background: the wheels parts.js sells
      this.state = 'drive'; this.paused = true;
      // Compile the scene's shaders in one go (in the background where the browser can,
      // KHR_parallel_shader_compile). Building some 200 programs still holds the main
      // thread for a moment (0.6 s here, longer on a weak machine), so the bar glides on
      // the compositor meanwhile (Loading.glide) and does not sit still. Compiling group by
      // group moved the bar in steps but tripled the load (each group walks the scene for
      // its lights).
      if (this.renderer.compileAsync) {
        if (onProgress.glide) onProgress.glide(0.7, 2200);
        await frame(); await frame();             // the glide is running before the main thread is held
        // Hidden pieces compile too: zone-only meshes (bridge, port, trench, tunnel...) and
        // night-only ones sit in the scene hidden until they are needed, and each used to
        // build its shaders the moment it first showed, a 40-60 ms freeze on the road
        // (measured 2026-11-20). They are shown only for the compile, behind the loading screen.
        const shown = [];
        this.scene.traverse((o) => { if (o !== this.scene && !o.visible) { o.visible = true; shown.push(o); } });
        // (the loading screen's SKIP, or its 40 s, stops waiting: the compile goes on in the background)
        try { await Promise.race([this.renderer.compileAsync(this.scene, this.camera), onProgress.whenCut || new Promise(() => {})]); } catch (e) { /* the frames below compile what is left */ }
        finally { for (const o of shown) o.visible = false; }
        onProgress(0.7); await frame();
      }
      // Then the frames that draw it, one per frame so the bar moves: three (the reflection
      // probe fills on the first), once from the driver's seat (the cockpit view draws the
      // paint and glass on both sides, PlayerCar.setInside, shaders of their own that stalled
      // the first switch), and from inside the garage the first drive starts in.
      const mode = this.rig.mode;
      const steps = [
        () => this.frameDrive(0.016), () => this.frameDrive(0.016), () => this.frameDrive(0.016),
        () => { this.rig.setMode('cockpit'); this.frameDrive(0.016); this.rig.setMode(mode); },
      ];
      if (this.prepared) steps.push(() => { this.entry.start(this.vehicle); this.rig.reset(); this.frameDrive(0.016); this.entry.off(this.vehicle); });
      const from = this.renderer.compileAsync ? 0.7 : 0;
      for (let i = 0; i < steps.length; i++) {
        if (onProgress.cut && onProgress.cut()) break;
        steps[i]();
        onProgress(from + (1 - from) * (i + 1) / steps.length);
        await frame();
      }
    } catch (e) { console.warn('[warm] road not drawn ahead of time', e); }
    finally { this.state = state; this.paused = paused; if (this.fitWarm) this.fitWarm.visible = false; }
  }

  drive() {
    if (!this.pendingRace && !this.pendingTrial) this.setVenue('road');
    const def = CARS.find((c) => c.id === this.save.carId);
    // The chosen car (and, for a race, its rivals' cars) may still be on the way.
    const need = [def.model];
    if (this.pendingRace) { const at = CARS.indexOf(def); for (const i of [at - 1, at + 1]) if (CARS[i]) need.push(CARS[i].model); }
    if (need.some((m) => !this.library.has(m))) {
      if (!this.waiting) { this.waiting = true; Promise.all(need.map((m) => this.library.ensure(m))).then(() => { this.waiting = false; this.drive(); }); }
      return;
    }
    const st = this.save.carState(def.id);
    this.mountPlayer(def, st);
    this.applyEnv();
    this.reflections.reset();
    this.carDef = def;
    this.carUp = st.up;
    this.vehicle.configure(def, st.up, this.library.dims(def.model));
    this.meta.close();
    this.meta.setGarage(false);
    this.garage.close();
    // Out of the garage screen: the drive starts in the same room, and the camera swings round from
    // where the garage screen's was (startRun).
    this.driveOut = this.state === 'garage' && !this.custom.isOpen ? this.garageEye : null;
    this.state = 'drive';
    if (this.custom.isOpen) this.custom.close();      // (its onClose leaves the garage shut once driving)
    this.hud.setMode('drive');
    this.showGoals();
    this.input.setMenuMode(false);
    this.audio.resume();
    this.audio.play('ignition', {});
    this.tuneRadio();
    this.radio.setPlaying(true);
    this.startRun();
    if (this.state === 'drive') canvas.focus();
  }

  startRun() {
    this.endRace();
    // A free drive starts in the garage on a road of its own; a race (and the oval) on the
    // fixed road, on the grid at z = 0.
    this.entryOn = !this.pendingRace && !this.venue.track;
    if (this.entryOn) {
      if (this.mode === 'highway' ? !this.roadReady() : !this.prepared || this.prepared.used || this.prepared.loop) this.prepareDrive(this.mode === 'highway' ? this.highwayRoad() : null);
      this.prepared.used = true;
      if (!this.prepared.loop) this.entry.commit();
      this.entry.start(this.vehicle, this.lotBay ?? null);      // (lotBay: back from a race, in a bay of the car park)
      this.lotBay = null;
      this.carPark.leave(); this.lotLine.show(null);
      this.audio.door(0);            // (a door of the last run's still going up: this one's starts after the wait)
      this.merged = false;
      this.traffic.merge = { nose: this.prepared.layout.nose, end: this.prepared.layout.taperEnd };
    } else {
      if (!this.venue.track) this.fixedRoad();
      this.entry.off(this.vehicle);
      this.vehicle.reset(0, 2, 0);
      this.merged = true;
      this.traffic.merge = null;
    }
    this.traffic.populate(this.vehicle.z);
    if (this.rewind) this.rewind.buf.length = 0;          // a rewind never goes back into the last run (on another road now)
    this.scoring.reset();
    this.vehicle.damage.reset();      // a new run starts with the car repaired, free (crash damage, damage.js)
    this.ghostT = 0; this.ghostLook(false);
    this.crash.stop();
    this.player.repair();
    this.rig.reset();
    if (!this.entryOn) this.rig.intro(this.pendingRace ? 2.6 : 2.2, this.pendingRace ? 2.6 : 0);
    else if (this.driveOut && this.entry.phase === 'wait') this.rig.swing(this.driveOut);      // round from the garage screen's view, as the door goes up
    this.driveOut = null;
    this.runDistance = 0; this.runTop = 0; this.runTime = 0; this.acc = 0;
    this.boardsHit = new Set();       // every bonus board stands again on a new run
    this.paidOnce = { trap: new Set(), zone: new Set() };      // and every speed camera and zone pays again (each once a drive)
    this.distPending = 0; this.xpPending = 0; this.slowClock = 0;
    this.focus.set(this.vehicle.x, this.vehicle.y, this.vehicle.z);
    this.world.update(0, this.focus, this.sky.night);
    if (this.pendingTrial && this.venue.trial) {
      const id = this.pendingTrial;
      this.pendingTrial = null;
      if (!this.beginTrial(id)) { this.toGarage(); return; }
    }
    if (this.pendingRace) {
      const pending = this.pendingRace;
      this.pendingRace = null;
      const { id, difficulty, net } = typeof pending === 'string' ? { id: pending } : pending;
      if (!this.startRace(id, difficulty, net)) { this.toGarage(); return; }
    }
    // Heat Run is a free drive with the heat on.
    if (this.mode !== 'free' && !this.race.active && !this.venue.track) this.heatMode.start(this.mode, { ...this.modeOpts, session: this.net });
    else this.heatMode.stop();
  }

  // DRIVE: out onto the highway everybody shares. The drive starts at once, on the road the server
  // told of (askRoad), and the others join it when the connection is made; without one it is the same
  // drive alone, with the AI drivers.
  startHighway() {
    if (this.state !== 'garage' || this.raceStarting) return;
    this.mode = 'highway'; this.modeOpts = {};
    this.joinHighway();
    this.drive();
  }

  // again: how many times it has been tried since DRIVE.
  joinHighway(again = 0) {
    this.leaveHighway();
    const def = CARS.find((c) => c.id === this.save.carId) || CARS[0];
    const st = this.save.carState(def.id);
    const net = this.net = new OnlineSession({ world: this.roadWorld, dims: (model) => this.library.dims(model) });
    net.connect({ car: def.id, paint: st.paint, fit: encodeFit(this.save.carFit(def.id)), word: this.save.word }).then((w) => {
      if (this.net !== net) { net.close(); return; }          // back in the garage meanwhile
      this.highwaySeed = w.seed;
      this.menu.voted = new Set();           // nobody has been voted on yet
      this.chat.show(this.save.settings.chat);
      if (!this.heatMode.active) return;     // (the car is still loading: heatMode.start takes it up)
      if (this.prepared && this.prepared.seed === w.seed) this.heatMode.attach(net);
      else if (!this.merged) { this.endRun(); this.lastHeatStats = null; this.startRun(); }      // it is another road after all: start again on it
      else { this.leaveHighway(); }
    }, (e) => {
      if (this.net !== net) return;
      this.leaveHighway();
      if (e && e.code === 'reload') { this.updateReady(); return; }
      const text = onlineError(e && e.code);
      if (text) this.hud.toast(text);
      else this.joinLater(again + 1);
    });
  }

  // Try the connection again in a while, if the drive is still going on alone by then.
  joinLater(again) {
    if (again > 4) return;
    clearTimeout(this.joinTimer);
    this.joinTimer = setTimeout(() => { if (this.state === 'drive' && this.mode === 'highway' && !this.net && !this.meet.on) this.joinHighway(again); }, again * 6000);
  }

  leaveHighway() {
    clearTimeout(this.joinTimer);
    const net = this.net;
    if (!net) return;
    this.net = null;
    if (net === this.party) { net.world = this.roadWorld; for (const p of net.players.values()) p.vehicle.road = this.roadWorld; this.chat.show(false); return; }      // (a lobby's race over: the lobby stays)
    if (this.heatMode.net === net) this.heatMode.detach();
    net.close();
    this.chat.show(false);
  }

  // The connection ended by itself (heatmode.js netClosed).
  netGone(why) {
    if (this.net && this.net === this.party) { this.partyGone(why); return; }
    if (why === 'reload') this.updateReady();
    this.leaveHighway();
    if (why === 'lost') this.joinLater(1);
  }

  // News from the highway that is not the heat's: what people say (and, in the races piece, the races).
  netEvent(e) {
    if (e.type === 'chat' || e.type === 'quick') this.chat.line({ name: e.name, text: e.text, mine: e.mine });
    else if (e.type === 'chatNo') this.chat.line({ text: e.why });
    else if (e.type === 'plateNo') this.hud.toast(e.why === 'refused' ? 'Your plates’ words are not allowed online: others see your car’s name' : 'Your plates’ words could not be checked: others see your car’s name');
    else if (this.net === this.party && (e.type === 'race' || e.type === 'lobby' || e.type === 'join' || e.type === 'leave')) this.partyEvent(e);
    else this.meet.event(e);
  }

  // ------------------------------------------------------------ lobbies (docs/lobbies-plan.md)

  // Host a lobby ({ open, ev }), or join one by its code: a session of its own, and the lobby screen once in.
  hostLobby(o = {}) { this.enterLobby({ host: { open: !!o.open, ev: isEvent(o.ev) ? o.ev : undefined } }); }
  joinLobby(code) { if (code) this.enterLobby({ code }); }
  enterLobby(lobby) {
    if (this.state === 'drive') this.toGarage();       // (from the sign on the road)
    if (this.state !== 'garage') return;
    this.leaveLobby(true);
    const def = CARS.find((c) => c.id === this.save.carId) || CARS[0];
    const st = this.save.carState(def.id);
    const party = this.party = new OnlineSession({ world: this.roadWorld, dims: (model) => this.library.dims(model) });
    this.meta.lobbyChanged();
    party.connect({ car: def.id, paint: st.paint, fit: encodeFit(this.save.carFit(def.id)), word: this.save.word, lobby }).then(() => {
      if (this.party !== party) { party.close(); return; }
      this.audio.play('ui', { kind: 'select' });
      if (this.state === 'garage') this.meta.openLobby();
      this.preloadEvent();
    }, (e) => {
      if (this.party !== party) return;
      if (e && e.code === 'reload') { this.party = null; this.updateReady(); return; }
      this.party = null;
      this.meta.lobbyChanged();
      this.hud.toast(onlineError(e && e.code) || 'Could not reach the lobby server: try again soon');
    });
  }
  // Out of the lobby (the lobby screen's Leave). quiet: no screen changes (another lobby is next).
  leaveLobby(quiet = false) {
    const party = this.party;
    if (!party) return;
    this.party = null;
    if (this.net === party) this.net = null;
    party.close();
    if (!quiet) { this.meta.close(); this.meta.lobbyChanged(); }
  }
  // The lobby's connection went (or the host put this player out).
  partyGone(why) {
    if (why === 'reload') this.updateReady();
    const racing = this.meet.on;
    this.leaveLobby(true);
    if (this.state === 'drive' && racing) this.toGarage();
    else this.meta.close();
    this.meta.lobbyChanged();
    this.hud.toast(why === 'kicked' ? 'The host removed you from the lobby' : why === 'reload' ? 'Highway Swerve has been updated: reload the page' : 'The lobby closed');
  }
  // What the lobby screen shows (meta.js), or null.
  lobbyView() {
    const P = this.party;
    if (!P) return null;
    if (!P.live || !P.lobby || !P.you) return { state: 'connecting' };
    const L = P.lobby, me = P.you.id;
    const players = [{ id: me, name: P.you.name, me: true, host: L.host === me, guest: !!P.you.guest },
      ...[...P.players.values()].map((p) => ({ id: p.id, name: p.name, me: false, host: L.host === p.id, guest: p.guest }))].sort((a, b) => a.id - b.id);
    return { state: 'live', code: L.code, link: inviteLink(L.code), host: L.host === me, open: L.open, ev: L.ev, racing: !!L.race, seats: L.seats, players };
  }
  // News from the lobby: who is in it, what it runs, and the start.
  partyEvent(e) {
    if (e.type === 'race') { this.meet.begin(e); return; }
    if (e.type === 'lobby') this.preloadEvent();
    this.meta.lobbyChanged();
  }
  // Each frame in the garage: the lobby's news (in a race, frameDrive reads it as this.net's).
  partyFrame() {
    const P = this.party;
    if (!P || this.net === P) return;
    for (const e of P.events.splice(0)) {
      if (e.type === 'closed') { this.partyGone(e.why); return; }
      if (e.type === 'chat' || e.type === 'quick' || e.type === 'chatNo') continue;
      this.partyEvent(e);
      if (this.party !== P) return;
    }
  }
  // The venue of the event the lobby runs is built while everybody waits, so the start is quick.
  preloadEvent() {
    const L = this.party && this.party.lobby;
    if (!L || !this.loadVenue) return;
    const t = trialOf(L.ev), d = !t && RACES.find((r) => r.id === L.ev);
    const venue = t ? trialRoute(t).track : d && d.venue;
    if (venue) this.loadVenue(venue).catch(() => {});
  }
  // From the lobby screen to a race's line (netrace.js begin): pending is startRace's.
  lobbyRace(raceId, pending) {
    const def = RACES.find((r) => r.id === raceId);
    if (!def) return;
    if (pending.net) this.net = this.party;
    this.mode = 'free';
    this.raceStarting = true;
    this.pendingRace = pending;
    this.useVenue(def.venue || 'road').then(() => {
      this.raceStarting = false;
      if (pending.net && this.net) this.net.world = this.world;
      this.drive();
    }, (err) => {
      this.raceStarting = false;
      console.error(err); this.pendingRace = null; this.setVenue('road'); this.hud.toast('That race could not load'); this.toLobby();
    });
  }
  // From the lobby screen to a time trial's line; e: the server's word (null: alone).
  lobbyTrial(routeId, e) {
    const route = trialRoute(routeId);
    if (!route) return;
    if (e) this.net = this.party;
    this.mode = 'free';
    this.raceStarting = true;
    this.pendingTrial = routeId;
    this.useVenue(route.track).then(() => {
      this.raceStarting = false;
      if (e && this.net) { this.net.world = this.world; for (const p of this.net.players.values()) p.vehicle.road = this.world; }
      this.drive();
    }, (err) => {
      this.raceStarting = false;
      console.error(err); this.pendingTrial = null; this.setVenue('road'); this.hud.toast('The time trial could not load'); this.toLobby();
    });
  }
  // Back to the lobby screen after a race (still in the lobby), or to the garage if it has gone.
  toLobby() { this.toGarage(); }

  // A lobby's time trial: the others, as see-through cars in one warm colour that nothing hits (the
  // best run's ghost is the blue one). One shared material: no shader rebuilds as they come and go.
  lobbyGhosts(sdt, track, lit, wet) {
    const L = this.lobbyCars || (this.lobbyCars = { cars: new Map(), mat: null, scene: null });
    const net = this.meet.trialNet && this.trial.active && track ? this.net : null;
    for (const [id, e] of L.cars) {
      if (net && net.players.has(id) && L.scene === this.scene) continue;
      L.scene.remove(e.car.group); e.car.dispose(); L.cars.delete(id);
    }
    if (!net) return;
    L.scene = this.scene;
    for (const p of net.players.values()) {
      let e = L.cars.get(p.id);
      if (!e) {
        const model = p.body.model;
        if (!this.library.has(model)) { this.library.ensure(model).catch(() => {}); continue; }
        const car = this.library.createPlayer(model, p.paint);
        car.noLamp = true; car.lamp.visible = false;
        L.mat = L.mat || new THREE.MeshStandardMaterial({ color: 0xffc27a, emissive: 0xd0702a, emissiveIntensity: 0.5, roughness: 0.35, metalness: 0.1, transparent: true, opacity: 0.3, depthWrite: false });
        car.group.traverse((o) => {
          if (o.isMesh) { o.material = L.mat; o.castShadow = false; o.receiveShadow = false; o.onBeforeRender = () => {}; }
          else if (o.isPoints || o.isLine) o.visible = false;
        });
        if (car.shadowBody) car.shadowBody.visible = false;
        this.scene.add(car.group);
        L.cars.set(p.id, e = { car, pose: Object.create(p.vehicle) });
      }
      e.car.group.visible = p.seen;
      if (!p.seen) continue;
      this.placePose(e.pose, p.vehicle);
      e.car.update(sdt, e.pose, this.world.grade(p.vehicle.z), lit, wet);
    }
  }

  // A newer game is live (the server runs a newer protocol: online.js 'reload', checkServer's newer). The
  // page loads again by itself: at once off the road, else once the player is back in the garage, so
  // no run is cut short. Not twice in a minute (a server and a game shipped out of step must not loop).
  updateReady() {
    if (this.reloading) return;
    let last = 0;
    try { last = +sessionStorage.getItem('hs.reloadAt') || 0; } catch (e) { /* storage blocked */ }
    if (Date.now() - last < 60000) return;
    if (this.state === 'drive') {
      if (!this.reloadPending) { this.reloadPending = true; this.hud.toast('Highway Swerve has been updated: it reloads when you are back in the garage'); }
      return;
    }
    this.reloading = true;
    try { sessionStorage.setItem('hs.reloadAt', String(Date.now())); } catch (e) { /* storage blocked */ }
    try { this.save.write(); } catch (e) { /* (written as it goes anyway) */ }
    location.reload();
  }

  // ------------------------------------------------------------ an open lobby to join (calls.js)

  // Where the blue sign may show: 'road' (driving on the highway everybody shares), 'garage' (the garage
  // itself), or 'busy'.
  callWhere() {
    if (this.party) return 'busy';
    if (this.state === 'garage') return this.garage.isOpen && !this.meta.isOpen && !this.custom.isOpen && !this.menu.isOpen ? 'garage' : 'busy';
    if (this.state !== 'drive' || this.paused || this.mode !== 'highway' || !this.net || !this.net.live || !this.net.you) return 'busy';
    if (this.meet.on || this.race.active || this.trial.active || this.photo.active || this.venue.track) return 'busy';
    return 'road';
  }
  // The lobby on offer, and what the sign says of it: { where, ad, view } (view null: no sign).
  callState() {
    const where = this.callWhere();
    const ad = pickAd(where === 'road' ? this.net.ads : where === 'garage' ? this.gads : null);
    const hot = this.heatMode.active ? this.heatMode.heat.hot : 0;
    return { where, ad, view: callView(ad, { where, hot, on: this.save.settings.calls !== false }) };
  }
  // Each frame: the sign; from the garage, a look at the server every few seconds for open lobbies.
  callFrame(dt) {
    const st = this.callState();
    if (st.where === 'garage' && this.save.settings.calls !== false && (this.callLook -= dt) <= 0) {
      this.callLook = CALLS.every;
      checkServer({ fresh: true }).then((h) => { if (h.newer) this.updateReady(); this.gads = h.ok && Array.isArray(h.lobbies) ? h.lobbies : null; });
    } else if (st.where !== 'garage') { this.callLook = 0; this.gads = null; }
    this.calls.show(st.view);
  }
  // K, or a click on the sign: into that lobby (from the road, by way of the garage).
  pressCall() {
    const { view } = this.callState();
    if (!view) return;
    this.audio.play('ui', { kind: 'select' });
    this.joinLobby(view.code);
  }

  // Say something to the others (Enter, or T).
  openChat() {
    if (!this.net || !this.net.live) return;
    if (!this.save.settings.chat) { this.hud.toast('Chat is off in Settings'); return; }
    if (this.net.guest) { this.hud.toast('Sign in to Kerro to chat'); return; }
    this.chat.open();
  }

  // Is the road of the highway everybody shares built (prepareDrive)?
  roadReady() { const P = this.prepared; return !!(P && P.loop && P.seed === this.highwayRoad().seed); }

  // While the garage is open: which road everybody is on, so that it is built before it is driven.
  askRoad() {
    checkServer().then((h) => {
      if (!h.ok || !h.seed || h.seed === this.highwaySeed || this.state === 'drive' || this.net) return;
      this.highwaySeed = h.seed;
      if (this.prepared && this.prepared.loop && !this.roadReady()) this.prepareDrive(this.highwayRoad());
    });
  }

  // The server moves the car along the road to the others (out of a safehouse). Not off the
  // carriageway (the garage, its ramp, a safehouse exit), where the move is refused.
  travelTo(z) {
    const v = this.vehicle, w = this.world;
    if (this.state !== 'drive' || !this.merged || this.heatMode.netOff(v)) return false;
    this.scoring.end(false);
    let lane = Math.round(v.lat / w.laneWidth + (w.laneCount - 1) / 2);
    lane = Math.max(0, Math.min(w.laneCount - 1, lane));
    for (let i = 0; i < w.laneCount && w.laneClosed(lane, z); i++) lane = (lane + 1) % w.laneCount;
    v.reset(z, lane, Math.max(v.speed, 30));
    this.traffic.populate(z);
    if (this.heatMode.road) this.heatMode.road.yield(z);
    this.heatMode.police.clear();
    this.heatMode.prevZ = z;
    this.rig.reset();
    this.reflections.reset();
    return true;
  }

  // The server refused a move; the car goes back to where it last agreed.
  snapBack(z, lat) {
    const v = this.vehicle;
    if (this.state !== 'drive') return;
    if (!this.merged || Math.abs(lat) > this.world.wallOffset) { this.resetCar(); return; }
    v.reset(z, 2, Math.min(v.speed, 30));
    v.x = this.world.centerX(z) + lat; v.lat = lat;
    this.heatMode.prevZ = z;
    this.rig.reset();
  }

  // The next free drive: a new seed and the next start setting of the cycle, the road
  // reseeded in place (its chunks rebuilt into the same buffers) and the garage, lot and ramp
  // built at its start. The road's chunks round the garage are then built a few a frame
  // while the garage screen is up (prewarm). fixed: the highway everybody shares (highwayRoad).
  prepareDrive(fixed = null) {
    const plan = this.entry.planDrive(Math.random, fixed);
    this.roadWorld.reseed(plan.seed, plan.world);
    this.sites = plan.loop ? new LoopSites(this.roadWorld, plan.seed, plan.world.entry) : null;      // its safehouses (sites.js)
    this.entry.build(plan);
    this.entry.off(this.vehicle);
    this.prepared = plan;
    this.prewarmZ = plan.layout.spawn.z;
  }

  // The highway everybody shares: a loop from the city round to it again (route.js loopPlan).
  highwayRoad() { return { seed: this.highwaySeed || (this.highwaySeed = driveSeed()), start: 'city', loop: true }; }

  // The fixed road of the races (seed 1, the city first, no garage).
  fixedRoad() {
    const w = this.roadWorld;
    if (w.seed !== 1 || w._entry || (w.rooms && w.rooms.length) || w._startKind !== 'city') w.reseed(1);      // (rooms: a Heat Run's safehouse exits)
    this.prepared = null; this.sites = null;
  }

  endRun() {
    this.sirenOn = false;
    this.endRace();
    this.crash.stop();
    this.scoring.end(false);
    // the heat modes: what is still hot is lost, and the run's stats are recorded
    const heatLevel = this.heatMode && this.heatMode.active ? this.heatMode.level : null;
    this.lastHeatStats = this.heatMode ? this.heatMode.end() : null;
    this.save.recordRun({ distance: this.runDistance, bestMult: this.scoring.runBestMult, earned: this.scoring.runEarned, bestStreak: this.scoring.runBestStreak, topSpeed: this.runTop });
    this.progress.flush();
    this.postRun(heatLevel);
  }

  // The online boards (lbapi.js): a drive on the highway or the oval posts its length, distance,
  // top speed, best streak and banked cash. Time trials post their own (postTrial). Once a run.
  postRun(heatLevel) {
    const secs = this.runTime;
    this.runTime = 0;
    if (!this.lb || !this.venue || this.venue.trial || !this.carDef || secs < 10) return;
    // (the boards know the highway's mode as 'heat', its name before Bounty was made part of it)
    const hs = this.lastHeatStats, mode = this.mode === 'highway' ? 'heat' : 'free';
    this.lb.runEnded({
      mode, difficulty: mode === 'free' ? null : (hs && hs.difficulty) || heatLevel || 'normal', car: this.carDef.id,
      seconds: secs, distance: this.runDistance, top: this.runTop, streak: this.scoring.runBestStreak,
      banked: mode === 'free' ? 0 : (hs && hs.bankedPaid) || 0,
    });
  }

  // A time-trial finish: post the best of the route and tier, and show the world rank on the results.
  postTrial() {
    const T = this.trial, hud = T.hud, route = T.route && T.route.id, tier = T.tier;
    if (!this.lb || !route) return;
    if (!this.lb.signedIn) { if (hud) hud.world({ state: 'signedout' }); return; }
    if (hud) hud.world({ state: 'posting' });
    this.lb.trialFinished(route, tier, this.carDef && this.carDef.id).then((r) => {
      if (!hud || !T.active || !T.route || T.route.id !== route) return;
      const res = r.result;
      if (r.signedOut) hud.world({ state: 'signedout' });
      else if (res && res.ok) hud.world({ state: 'rank', rank: res.rank, of: res.of, improved: !!res.improved, tier });
      else if (res && res.reason) hud.world({ state: res.reason === 'too soon' || /too many/.test(res.reason) ? 'later' : 'refused' });
      else if (r.error) hud.world({ state: 'offline' });
      else hud.world(null);
    });
  }

  // Which environment map the cars reflect: the live one where the quality
  // allows, the static studio otherwise.
  applyEnv() {
    const map = this.reflections.texture || this.envMap;
    if (this.player) this.player.setEnvMap(map);
    for (const car of this.rivalCars || []) car.setEnvMap(map);
    if (this.trafficView) this.trafficView.setEnvMap(map);
    if (this.entry) this.entry.setEnvMap(this.reflections.texture || null);
    if (this.heatMode) this.heatMode.view.setEnvMap(map);
  }

  // ------------------------------------------------------------ venues

  async useVenue(id) {
    await this.loadVenue(id);
    this.setVenue(id);
  }

  // Build a venue, if it has not been yet, without going to it.
  async loadVenue(id) {
    if (!this.venues[id]) {
      // Built once: a second request while it loads waits for the same one.
      this.venueLoads = this.venueLoads || {};
      if (!this.venueLoads[id]) {
        const tt = trialTrack(id);        // a time-trial venue (tracks.js), else the oval
        const load = tt ? tt.world() : import('./oval.js').then((m) => m.OvalWorld);
        this.venueLoads[id] = load.then((VenueWorld) => {
          const scene = new THREE.Scene();
          const world = new VenueWorld({ scene, quality: this.quality || 'high' });
          const sky = new Sky({ scene, glow: world.skyGlow || null });
          sky.setShadows(!!this.save.settings.shadows);
          this.venues[id] = { id, scene, world, sky, effects: new Effects(scene), track: true, trial: !!tt, weather: !!(tt && tt.weather), hour: tt && tt.hour != null ? tt.hour : null };
        });
      }
      await this.venueLoads[id];
    }
  }

  // Behind a black screen: fade out, do something (it may take a moment), fade in.
  curtain(fn) {
    const el = this.fade || (this.fade = document.body.appendChild(Object.assign(document.createElement('div'), { className: 'hs-fade' })));
    const turn = this.fadeTurn = (this.fadeTurn || 0) + 1;
    const wait = (ms) => new Promise((done) => setTimeout(done, ms));
    el.classList.add('hs-fade--on');
    return wait(260).then(fn).catch((e) => { console.error(e); }).then(() => wait(120)).then(() => { if (this.fadeTurn === turn) el.classList.remove('hs-fade--on'); });
  }

  setVenue(id) {
    const venue = this.venues[id];
    if (!venue || venue === this.venue) return;
    if (this.player) this.venue.scene.remove(this.player.group);
    this.venue = venue;
    this.scene = venue.scene; this.world = venue.world; this.sky = venue.sky; this.effects = venue.effects;
    this.sky.setTime(this.skyHour());
    this.vehicle.road = venue.world;
    this.race.road = venue.world;
    if (this.player) this.scene.add(this.player.group);
    this.reflections.reset();
    if (venue.track) {
      // A circuit is driven in track space; these hold where that is in the world.
      this.pose = Object.create(this.vehicle);
      const pose = this.pose;
      this.camRoad = { heading: () => pose.trackHeading || 0, grade: () => pose.trackGrade || 0, wallOffset: venue.world.wallOffset };
    } else { this.pose = this.vehicle; this.camRoad = venue.world; }
  }

  // The hour the sky shows: the setting's, or a venue's own (the street circuit is always at night).
  skyHour() { return this.venue && this.venue.hour != null ? this.venue.hour : this.timeOfDay; }

  // Track space to world space for one vehicle on a circuit.
  placePose(pose, v) {
    const o = this.world.toWorld(v.z, v.lat, this.poseOut || (this.poseOut = {}));
    const c = Math.cos(o.heading), sn = Math.sin(o.heading);
    pose.x = o.x; pose.y = o.y; pose.z = o.z;
    pose.yaw = o.heading + v.yaw;
    pose.vx = v.vx * c + v.vz * sn;
    pose.vz = -v.vx * sn + v.vz * c;
    pose.bank = o.bank || 0;
    pose.trackHeading = o.heading;
    pose.trackGrade = o.grade || 0;          // (the pass climbs; the oval is flat)
    return pose;
  }

  // ------------------------------------------------------------ time trials (tracks.js venues)

  // From the mode picker: load the route's venue (built once), then drive; startRun puts the car on the line.
  startTrial(routeId) {
    if (this.raceStarting || this.pendingRace || this.pendingTrial) return;
    const route = trialRoute(routeId);
    if (!route) return;
    this.mode = 'free';
    this.raceStarting = true;
    this.pendingTrial = routeId;
    this.useVenue(route.track).then(() => { this.raceStarting = false; this.drive(); }, (err) => {
      this.raceStarting = false;
      console.error(err); this.pendingTrial = null; this.setVenue('road'); this.hud.toast('The time trial could not load');
    });
  }

  // On the route's venue: its direction, the car on its line, the clock armed.
  beginTrial(routeId) {
    const route = trialRoute(routeId);
    if (!route || route.track !== this.venue.id) return false;
    const w = this.world, layout = routeLayout(w.course, route);
    w.setRoute(route, layout);
    this.vehicle.reset(layout.start, (w.laneCount - 1) / 2, 0);
    this.traffic.clear(); this.traffic.spawnOff = true;
    this.trial.start({ route, layout, car: this.carDef, tier: this.carDef ? this.carDef.tier : 'Street', world: w, back: this.meet.on ? 'Lobby' : 'Garage', lobby: this.meet.trialNet });
    this.menu.ghost = this.trial.ghostSwitch;          // the pause menu's Ghost row (menu.js)
    this.minimap.trial = this.trial;                   // the map's route view on the pass (minimap.js)
    return true;
  }

  trialEvents() {
    const T = this.trial;
    for (const e of T.events) {
      if (e.type === 'count') this.audio.play('countdown', { go: false });
      else if (e.type === 'go') this.audio.play('countdown', { go: true });
      else if (e.type === 'checkpoint') this.audio.play('event', {});
      else if (e.type === 'finish') {
        if (e.prize > 0) { this.save.addCash(e.prize); if (this.hud.payout) this.hud.payout({ amount: e.prize }); }
        if (e.xp > 0) this.gainXp(e.xp);
        this.save.write();
        this.postTrial();
        this.audio.play(e.medal ? 'bank' : 'event', { amount: e.prize || 0 });
        this.meet.crossed(e.time);                 // (a lobby's trial: the server places it)
        // the results screen takes the keys (and the gamepad, as keys) while the car is braked to a stop
        if (!T.lobby) this.input.setMenuMode(true);
      } else if (e.type === 'retry') {
        T.events.length = 0; this.endRun(); this.pendingTrial = T.route.id; this.startRun();
        this.input.setMenuMode(false); canvas.focus();
        return;
      } else if (e.type === 'end') {
        T.events.length = 0;
        this.toGarage();      // (from a lobby: back to its screen)
        return;
      }
    }
    T.events.length = 0;
  }

  // The pass is one road with ends: a car that reaches either stops against it.
  passEnds(v) {
    const E = this.world.ends;
    if (!E) return;
    if (v.z < E.min + 2) { v.z = E.min + 2; if (v.vz < 0) v.vz = 0; this.crash.forgive(); }
    else if (v.z > E.max - 2) { v.z = E.max - 2; if (v.vz > 0) v.vz = 0; this.crash.forgive(); }      // (a stop, not a crash)
  }

  // ------------------------------------------------------------ races

  // net: a race with other players (netrace.js): the server's word of it.
  startRace(raceId, difficulty = 'easy', net = null) {
    const event = RACES.find(r => r.id === raceId);
    if (!event) return false;
    let def = { ...event, difficulty };
    const v = this.vehicle;
    if (net && !(this.net && this.net.live)) net = null;
    // among players everybody's car goes like the best one there, with every upgrade
    if (net) v.configure(CARS.find((c) => c.id === net.pace) || this.carDef, BEST, this.library.dims(this.carDef.model));
    if (this.venue.track) {
      def = { ...def, length: def.laps * this.world.lapLength, lapLength: this.world.lapLength };
      v.reset(this.world.startS, 1, 0);
    }
    // A clear launch: nothing parked on the grid or just ahead of it.
    const cars = this.traffic.cars;
    if (def.traffic === false) { this.traffic.clear(); this.traffic.spawnOff = true; }
    // Far enough back that nothing reaches the grid during the countdown (36 m/s for 2.7 s, and a margin).
    else for (let i = cars.length - 1; i >= 0; i--) if (cars[i].z > v.z - 150 && cars[i].z < v.z + 260) cars.splice(i, 1);
    const rivals = net ? this.race.startNet(def, v, this.carDef, this.net, net) : this.race.start(def, v, this.carDef, this.carUp, (model) => this.library.dims(model));
    if (net) this.meet.started(def, net);
    for (const r of rivals) {
      const car = this.library.createPlayer(r.car.model, r.paint);
      car.setPlate(net ? r.name.toUpperCase() : r.car.name ? r.car.name.split(' ')[0] : 'RIVAL');
      const word = net && r.remote ? r.remote.word || '' : '';          // (a player's own words, once the server passed them)
      if (r.fit || word) car.setFit(decodeFit(r.fit || '').fit, word);
      car.noLamp = true;                       // one real headlight is enough for the scene
      car.lamp.visible = false;                // a light at zero brightness still costs: take it out of the scene's lights
      car.setEnvMap(this.reflections.texture || this.envMap);
      this.scene.add(car.group);
      this.rivalCars.push(car);
    }
    this.rivalPoses = rivals.map((r) => (this.venue.track ? Object.create(r.vehicle) : r.vehicle));
    if (!this.venue.track) {
      this.placeGate(this.gates.start, this.race.startZ + 6);
      this.placeGate(this.gates.finish, this.race.finishZ);
    }
    this.save.data.stats.races++;
    return true;
  }

  endRace() {
    if (this.race) this.race.cancel();
    if (this.trial && this.trial.active) this.trial.cancel();
    if (this.traffic && this.traffic.spawnOff) { this.traffic.spawnOff = false; this.traffic.populate(this.vehicle.z); }
    for (const car of this.rivalCars || []) { this.scene.remove(car.group); car.dispose(); }
    this.rivalCars = []; this.rivalPoses = [];
    if (this.gates) { this.gates.start.visible = false; this.gates.finish.visible = false; }
  }

  raceEvents() {
    const race = this.race;
    for (const e of race.events) {
      if (e.type === 'count') this.audio.play('countdown', { go: false });
      else if (e.type === 'go') this.audio.play('countdown', { go: true });
      else if (e.type === 'crossed') this.meet.crossed(e.time);
      else if (e.type === 'finish') {
        if (e.prize > 0) { this.save.addCash(e.prize); if (this.hud.payout) this.hud.payout({ amount: e.prize }); }
        if (e.won) { this.save.data.stats.raceWins++; this.challenge('raceWin', 1); }
        if (e.xp > 0) this.gainXp(e.xp);
        this.save.write();
        this.audio.play(e.won ? 'bank' : 'event', { amount: e.prize });
      } else if (e.type === 'end') {
        if (this.meet.on) { race.events.length = 0; this.meet.back(); return; }        // from a lobby: back to it
        // The oval exists only for its race: back to the garage when it is over.
        if (this.venue.track) { race.events.length = 0; this.toGarage(); return; }
        this.endRace();
      }
    }
    race.events.length = 0;
  }

  pause() {
    if (this.state !== 'drive' || this.paused) return;
    this.paused = true;
    this.input.setMenuMode(true);
    this.audio.horn(false);       // driving sounds fade by themselves once update() stops
    this.audio.door(0);           // the garage door stops with the run (resume() takes it up again)
    this.radio.setPlaying(false);
    this.menu.pauseNote = this.heatMode.quitNote();
    const net = this.net && this.net.live ? this.net : null;
    this.menu.guest = !!(net && net.guest);
    this.menu.players = net ? [...net.players.values()].map((p) => ({ id: p.id, name: p.name, guest: p.guest, muted: this.chat.muted.has(p.name) })) : null;      // the pause menu's Players list
    this.menu.openPause();
  }

  resume() {
    if (!this.paused) return;
    this.paused = false;
    this.menu.close();
    this.input.setMenuMode(false);
    this.audio.resume();
    if (this.state === 'drive' && this.entryOn && this.entry.phase === 'door') this.audio.door(this.entry.doorTime, this.entry.t / this.entry.doorTime);
    this.radio.setPlaying(true);
    this.last = performance.now();
    canvas.focus();
  }

  // Weather: dry spells and showers on the highway; the oval stays dry. Rain
  // comes and goes over some seconds; the road wets fast and dries slowly.
  // Returns { rain 0..1, wet 0..1 }.
  weatherStep(dt, track) {
    const W = this.weather || (this.weather = { rain: 0, wet: 0, target: 0, clock: 50 + Math.random() * 70, told: false });
    const mode = this.save.settings.weather;
    if (track || mode === 'clear') W.target = 0;
    else if (mode === 'rain') W.target = 0.9;
    else if (this.mode === 'highway') W.target = sharedRain(Date.now() / 1000);          // the same weather for everybody
    else {
      W.clock -= dt;
      if (W.clock <= 0) {
        if (W.target > 0) { W.target = 0; W.clock = 150 + Math.random() * 180; }
        else { W.target = 0.55 + Math.random() * 0.45; W.clock = 70 + Math.random() * 80; }
      }
    }
    if (track) { W.rain = 0; W.wet = 0; return W; }
    W.rain += Math.max(-dt / 14, Math.min(dt / 9, W.target - W.rain));
    W.wet = Math.max(0, Math.min(1, W.wet + (W.rain > 0.05 ? (dt / 16) * (0.4 + W.rain) : -dt / 80)));
    if (W.rain > 0.3 && !W.told) { W.told = true; this.hud.toast('Rain: the road is slippery'); }
    if (W.rain < 0.02) W.told = false;
    // Lightning in heavy rain: a double flash, the thunder following after the distance.
    if (W.rain > 0.6) {
      W.bolt = (W.bolt === undefined ? 10 + Math.random() * 20 : W.bolt) - dt;
      if (W.bolt <= 0) { W.bolt = 16 + Math.random() * 36; W.flash = 1; if (this.audio.thunder) this.audio.thunder(0.5 + Math.random() * 3); }
    }
    W.flash = Math.max(0, (W.flash || 0) - dt * 2.6);
    return W;
  }

  // Photo mode: freeze the run (as a pause does, without the menu), hide the
  // HUD, and hand the camera to the player. From the road (F) or the pause menu.
  enterPhoto() {
    if (this.state !== 'drive' || this.photo.active) return;
    if (!this.paused) { this.paused = true; this.input.setMenuMode(true); this.audio.horn(false); this.audio.door(0); }
    $('hud').style.visibility = 'hidden';
    this.photoRigMode = this.rig.mode;
    this.rig.setMode('chase');                // the car whole and in view, whatever camera was on
    this.photo.open(this.timeOfDay);
  }

  exitPhoto() {
    if (!this.photo.active) return;
    this.photo.close();
    $('hud').style.visibility = '';
    this.rig.setMode(this.photoRigMode || 'chase');
    // A fixed time of day goes back to what the setting says; a running clock keeps the hour chosen.
    const s = this.save.settings;
    if (s.timeOfDay !== 'cycle') { this.timeOfDay = TIMES[s.timeOfDay] ?? 13; this.sky.setTime(this.skyHour()); }
    this.resume();
  }

  // Save the frame just drawn. Must run straight after the render, before the browser clears the canvas.
  savePhoto() {
    canvas.toBlob((blob) => {
      if (!blob) { this.photo.note('Could not save'); return; }
      const d = new Date(), p = (n) => String(n).padStart(2, '0');
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `highway-swerve-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.png`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      this.photo.note('Saved');
    }, 'image/png');
  }

  // Speed traps: a roadside speed camera every 2.6 km of highway (never in a
  // tunnel). Passing one records the speed: one to three stars, cash and XP,
  // and the best speed for that camera is kept in the save. Free roam only.
  trapZ(k) {
    let z = TRAP_FIRST + k * TRAP_GAP;
    for (let i = 0; i < 8 && this.world.zoneAt(z).tunnel; i++) z += 300;     // out of the tunnel
    return z;
  }

  nextTrap(z) {
    const k = Math.max(0, Math.ceil((z - TRAP_FIRST) / TRAP_GAP));
    for (let i = k - 1; i <= k + 1; i++) { const tz = i >= 0 ? this.trapZ(i) : -1; if (tz >= z) return { k: i, z: tz }; }
    return { k: k + 1, z: this.trapZ(k + 1) };
  }

  speedTraps(dt) {
    const v = this.vehicle;
    const off = this.venue.track || this.race.active;
    if (!this.trapPost) this.trapPost = this.buildTrapPost();
    const post = this.trapPost;
    if (off) { post.group.visible = false; this.trapNext = null; return; }
    if (post.group.parent !== this.scene) this.scene.add(post.group);
    const prev = this.trapPrevZ ?? v.z;
    this.trapPrevZ = v.z;
    const next = this.trapNext && this.trapNext.z > prev ? this.trapNext : this.nextTrap(prev);
    this.trapNext = next;
    // the post stands at the next trap ahead
    const w = this.world, tz = next.z, h = w.heading(tz);
    // on the median, just past the barrier by the fast lane (+X is the driver's left): the
    // outer edge is often an elevated deck's drop, with nothing to stand on
    const side = w.wallOffset + 0.9;
    post.group.position.set(w.centerX(tz) + Math.cos(h) * side, w.height(tz), tz - Math.sin(h) * side);
    post.group.rotation.y = h;
    post.group.visible = tz - v.z < 900;
    post.flash.visible = post.flashT > 0;
    post.flashT = Math.max(0, post.flashT - dt);
    // Each camera pays once a drive (the Roblox version's Roadside: a drive is from the garage or the car park,
    // startRun, to its end): taken back behind one (a rewind, the server letting you out of a safehouse
    // behind the others), passing it again pays nothing. The posts stand by z, so a lap of the loop
    // brings other cameras, not the same ones.
    const paid = this.paidOnce || (this.paidOnce = { trap: new Set(), zone: new Set() });
    if (prev < tz && v.z >= tz && v.z - prev < 30 && v.alongSpeed() > 4 && !this.inLot && paid.trap.has(next.k)) this.trapNext = null;
    else if (prev < tz && v.z >= tz && v.z - prev < 30 && v.alongSpeed() > 4 && !this.inLot) {      // driven past, not placed past
      paid.trap.add(next.k);
      const mph = v.alongSpeed() * MPS_TO_MPH;
      const stars = mph >= 140 ? 3 : mph >= 110 ? 2 : mph >= 80 ? 1 : 0;
      const traps = this.save.data.traps || (this.save.data.traps = {});
      const best = traps[next.k] || 0;
      const record = mph > best;
      if (record) { traps[next.k] = Math.round(mph); this.save.write(); }
      const cash = [0, 300, 800, 1500][stars] * this.progress.cashFactor;
      if (cash > 0 && !this.heatMode.onCash(cash / this.progress.cashFactor, 'trap')) this.save.addCash(cash);
      this.heatMode.onTrap(stars);
      if (stars > 0) { this.gainXp(stars * 25); this.challenge('trapStars', stars); this.challenge('stars', stars); }
      const shown = this.save.settings.units === 'kmh' ? `${Math.round(mph * 1.609)} km/h` : `${Math.round(mph)} mph`;
      this.hud.event({ id: 'trap' + next.k, label: `Speed trap ${shown} ${'★'.repeat(stars)}${'☆'.repeat(3 - stars)}`, cash });
      if (record && best > 0) this.hud.toast('New best at this camera');
      post.flashT = 0.12;
      this.audio.play('event', {});
      this.trapNext = null;
    }
  }

  // The camera itself: a galvanised pole on a base plate, an arm with a brace out
  // over the fast lane, and at its end a yellow camera housing with a sun hood, a
  // dark lens, a flash unit beside it and a radar panel under it. A white sign
  // with a camera symbol faces oncoming cars at eye height. The flash fires as a
  // car passes. Built once, moved to the next trap. +Z is the direction of travel;
  // -X is over the road.
  buildTrapPost() {
    const group = new THREE.Group();
    const galv = new THREE.MeshStandardMaterial({ color: 0xa3a9ae, roughness: 0.55, metalness: 0.25 });
    const dark = new THREE.MeshStandardMaterial({ color: 0x1c1f23, roughness: 0.45, metalness: 0.2 });
    const yellow = new THREE.MeshStandardMaterial({ color: 0xf0b915, roughness: 0.42, metalness: 0.05 });
    const glass = new THREE.MeshStandardMaterial({ color: 0x05070a, roughness: 0.06, metalness: 0.4 });
    const diffuser = new THREE.MeshStandardMaterial({ color: 0xe8ecf0, roughness: 0.3, emissive: 0x2a2c30 });
    const add = (geo, mat, x, y, z, rx = 0, ry = 0, rz = 0) => {
      const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.rotation.set(rx, ry, rz);
      m.castShadow = true; group.add(m); return m;
    };
    // pole: base plate, collar, tapered shaft, cap
    add(new THREE.BoxGeometry(0.5, 0.05, 0.5), galv, 0, 0.025, 0);
    add(new THREE.CylinderGeometry(0.17, 0.19, 0.35, 16), galv, 0, 0.22, 0);
    add(new THREE.CylinderGeometry(0.1, 0.14, 6, 16), galv, 0, 3, 0);
    add(new THREE.SphereGeometry(0.1, 12, 6, 0, Math.PI * 2, 0, Math.PI / 2), galv, 0, 6, 0);
    // arm and its diagonal brace
    add(new THREE.CylinderGeometry(0.075, 0.075, 3.4, 12), galv, -1.6, 5.8, 0, 0, 0, Math.PI / 2);
    add(new THREE.CylinderGeometry(0.045, 0.045, 1.5, 10), galv, -0.62, 5.375, 0, 0, 0, Math.atan2(1.24, 0.85));       // pole at 4.95 m to arm 1.24 m out
    // camera housing hanging under the arm's end, looking back down the road (-Z)
    const cx = -3.1, cy = 5.38;
    add(new THREE.BoxGeometry(0.08, 0.3, 0.08), galv, cx, 5.65, 0.1);
    add(new THREE.BoxGeometry(0.5, 0.42, 0.95), yellow, cx, cy, 0.05);
    add(new THREE.BoxGeometry(0.58, 0.04, 1.2), yellow, cx, cy + 0.24, -0.06);             // sun hood roof
    add(new THREE.BoxGeometry(0.03, 0.2, 0.32), yellow, cx - 0.275, cy + 0.13, -0.5);      // hood sides
    add(new THREE.BoxGeometry(0.03, 0.2, 0.32), yellow, cx + 0.275, cy + 0.13, -0.5);
    add(new THREE.BoxGeometry(0.4, 0.3, 0.02), dark, cx, cy, -0.43);                       // front bezel
    add(new THREE.CylinderGeometry(0.11, 0.12, 0.06, 20), glass, cx - 0.05, cy, -0.45, Math.PI / 2);
    // flash unit beside the camera, radar panel under it
    add(new THREE.BoxGeometry(0.22, 0.3, 0.32), yellow, cx + 0.4, cy, -0.1);
    add(new THREE.BoxGeometry(0.18, 0.24, 0.02), diffuser, cx + 0.4, cy, -0.27);
    add(new THREE.BoxGeometry(0.34, 0.26, 0.08), dark, cx, cy - 0.38, -0.3, -0.25);
    // sign facing oncoming cars: a camera symbol on white, black border
    const c = document.createElement('canvas'); c.width = 128; c.height = 160;
    const g = c.getContext('2d');
    g.fillStyle = '#f4f4f0'; g.fillRect(0, 0, 128, 160);
    g.strokeStyle = '#111'; g.lineWidth = 8; g.strokeRect(6, 6, 116, 148);
    g.fillStyle = '#111';
    g.fillRect(26, 58, 62, 40); g.fillRect(88, 66, 16, 24); g.fillRect(34, 50, 18, 10);
    g.fillStyle = '#f4f4f0'; g.beginPath(); g.arc(56, 78, 12, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#111'; g.font = 'bold 22px sans-serif'; g.textAlign = 'center'; g.fillText('SPEED', 64, 128); g.fillText('CAMERA', 64, 148);
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
    const signMat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.5 });
    add(new THREE.BoxGeometry(0.7, 0.88, 0.03), galv, -0.14, 2.6, -0.17);
    const face = add(new THREE.PlaneGeometry(0.66, 0.84), signMat, -0.14, 2.6, -0.19, 0, Math.PI);
    face.castShadow = false;
    add(new THREE.BoxGeometry(0.06, 0.06, 0.12), galv, -0.07, 2.9, -0.1);
    add(new THREE.BoxGeometry(0.06, 0.06, 0.12), galv, -0.07, 2.3, -0.1);
    const flash = new THREE.Mesh(new THREE.PlaneGeometry(0.18, 0.24), new THREE.MeshBasicMaterial({ color: new THREE.Color(9, 9, 10), toneMapped: false }));
    flash.position.set(cx + 0.4, cy, -0.285); flash.rotation.y = Math.PI; flash.visible = false;
    group.add(flash);
    group.visible = false;
    return { group, flash, flashT: 0 };
  }

  // Speed zones: a marked 800 m stretch, halfway between speed traps, scored by
  // the average speed along the road from its start sign to its end sign. 70,
  // 100 and 130 mph give one to three stars. Free roam on the highway only.
  zoneAt(k) {
    let z = ZONE_FIRST + k * ZONE_GAP;
    for (let i = 0; i < 8 && (this.world.zoneAt(z).tunnel || this.world.zoneAt(z + ZONE_LEN).tunnel); i++) z += 300;    // signs outside tunnels
    return { k, start: z, end: z + ZONE_LEN };
  }

  nextZone(z) {
    const k = Math.max(0, Math.ceil((z - ZONE_FIRST - ZONE_LEN) / ZONE_GAP));
    for (let i = Math.max(0, k - 1); i <= k + 1; i++) { const zn = this.zoneAt(i); if (zn.end > z) return zn; }
    return this.zoneAt(k + 1);
  }

  speedZones(dt) {
    const v = this.vehicle;
    const off = this.venue.track || this.race.active;
    if (!this.zonePosts) this.zonePosts = [this.buildZonePost('start'), this.buildZonePost('end')];
    const [a, b] = this.zonePosts;
    if (off) { a.visible = b.visible = false; this.zoneNext = null; this.zoneRun = null; this.hud.zone(null); return; }
    for (const p of this.zonePosts) if (p.parent !== this.scene) this.scene.add(p);
    const prev = this.zonePrevZ ?? v.z;
    this.zonePrevZ = v.z;
    let zn = this.zoneNext;
    if (!zn || zn.end <= prev || v.z < zn.start - 3000) zn = this.zoneNext = this.nextZone(prev);
    const w = this.world, side = w.wallOffset + 0.9;
    const place = (post, z) => {
      const h = w.heading(z);
      post.position.set(w.centerX(z) + Math.cos(h) * side, w.height(z), z - Math.sin(h) * side);
      post.rotation.y = h;
      post.visible = z - v.z < 900 && z > v.z - 60;
    };
    place(a, zn.start); place(b, zn.end);
    const run = this.zoneRun;
    if (!run) {
      const paid = this.paidOnce || (this.paidOnce = { trap: new Set(), zone: new Set() });      // once a drive, as the cameras (speedTraps)
      if (prev < zn.start && v.z >= zn.start && v.z - prev < 30 && v.alongSpeed() > 4 && !paid.zone.has(zn.k)) this.zoneRun = { k: zn.k, start: zn.start, end: zn.end, t: 0 };
    } else if (v.z < run.start || v.z - prev > 30) {
      this.zoneRun = null;          // reset or rewound behind the start, or moved ahead without driving
    } else {
      run.t += dt;
      const units = this.save.settings.units === 'kmh';
      const mps = (Math.min(v.z, run.end) - run.start) / Math.max(run.t, 0.05);
      if (v.z < run.end) {
        this.hud.zone({ avg: mps * MPS_TO_MPH * (units ? 1.609 : 1), unit: units ? 'km/h' : 'mph', frac: (v.z - run.start) / (run.end - run.start) });
      } else {
        const mph = ((run.end - run.start) / run.t) * MPS_TO_MPH;
        const stars = mph >= ZONE_STARS[2] ? 3 : mph >= ZONE_STARS[1] ? 2 : mph >= ZONE_STARS[0] ? 1 : 0;
        this.paidOnce.zone.add(run.k);
        const zones = this.save.data.zones || (this.save.data.zones = {});
        const best = zones[run.k] || 0;
        const record = mph > best;
        if (record) { zones[run.k] = Math.round(mph); this.save.write(); }
        const cash = ZONE_CASH[stars] * this.progress.cashFactor;
        if (cash > 0 && !this.heatMode.onCash(cash / this.progress.cashFactor, 'zone')) this.save.addCash(cash);
        if (stars > 0) { this.gainXp(stars * 25); this.challenge('zoneStars', stars); this.challenge('stars', stars); }
        const shown = units ? `${Math.round(mph * 1.609)} km/h` : `${Math.round(mph)} mph`;
        this.hud.event({ id: 'zone' + run.k, label: `Speed zone ${shown} ${'★'.repeat(stars)}${'☆'.repeat(3 - stars)}`, cash });
        if (record && best > 0) this.hud.toast('New best in this zone');
        this.audio.play('event', {});
        this.zoneRun = null;
        this.zoneNext = null;
      }
    }
    if (!this.zoneRun) this.hud.zone(null);
  }

  // A zone sign on the median: a blue panel facing oncoming cars on a
  // galvanised pole, SPEED ZONE with chevrons at the start, END at the end.
  buildZonePost(kind) {
    const group = new THREE.Group();
    const galv = new THREE.MeshStandardMaterial({ color: 0xa3a9ae, roughness: 0.55, metalness: 0.25 });
    const c = document.createElement('canvas'); c.width = 256; c.height = 160;
    const g = c.getContext('2d');
    g.fillStyle = '#0d4fa8'; g.fillRect(0, 0, 256, 160);
    g.strokeStyle = '#f2f4f6'; g.lineWidth = 7; g.strokeRect(9, 9, 238, 142);
    g.fillStyle = '#f2f4f6'; g.textAlign = 'center';
    if (kind === 'start') {
      g.font = 'bold 44px sans-serif'; g.fillText('SPEED', 128, 66); g.fillText('ZONE', 128, 112);
      g.font = 'bold 26px sans-serif'; g.fillText('\u203a\u203a\u203a', 128, 140);
    } else {
      g.font = 'bold 34px sans-serif'; g.fillText('SPEED ZONE', 128, 64);
      g.font = 'bold 56px sans-serif'; g.fillText('END', 128, 124);
    }
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
    const add = (geo, mat, x, y, z, ry = 0) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.rotation.y = ry; m.castShadow = true; group.add(m); return m; };
    add(new THREE.BoxGeometry(0.4, 0.05, 0.4), galv, 0, 0.025, 0);
    add(new THREE.CylinderGeometry(0.09, 0.11, 4.9, 14), galv, 0, 2.45, 0);
    add(new THREE.BoxGeometry(2.25, 1.44, 0.04), galv, -0.85, 4.0, -0.15);
    const face = add(new THREE.PlaneGeometry(2.2, 1.4), new THREE.MeshStandardMaterial({ map: tex, roughness: 0.45, emissive: 0xffffff, emissiveMap: tex, emissiveIntensity: 0.06 }), -0.85, 4.0, -0.175, Math.PI);
    face.castShadow = false;
    group.visible = false;
    return group;
  }

  // Bonus boards: a bright panel on the hard shoulder every 1.1 km, alternating
  // sides, waiting to be driven through for cash and XP. The car has to run
  // its wheels onto the shoulder, by the barrier, at speed. Boards stand
  // outside tunnels and roadworks. Free roam on the highway only. Broken
  // boards stay broken for the run (`this.boardsHit`).
  boardAt(k) {
    let z = BOARD_GAP * (k + 1) + 450;
    for (let i = 0; i < 6 && (this.world.zoneAt(z).tunnel || this.world.laneClosed(0, z) || this.world.laneClosed(4, z)); i++) z += 120;
    return { k, z, lat: k % 2 ? BOARD_LAT : -BOARD_LAT };
  }

  bonusBoards(dt) {
    const v = this.vehicle, w = this.world;
    const off = this.venue.track || this.race.active;
    if (!this.boards) this.boards = [0, 1, 2].map(() => this.buildBoard());
    if (!this.boardsHit) this.boardsHit = new Set();
    if (off) { for (const b of this.boards) b.group.visible = false; this.boardsNear = null; return; }
    const prev = this.boardPrevZ ?? v.z;
    this.boardPrevZ = v.z;
    const first = Math.max(0, Math.floor((v.z - 450) / BOARD_GAP) - 1);
    const near = [];
    for (let i = 0; i < 3; i++) {
      const bd = this.boardAt(first + i), post = this.boards[i];
      const show = !this.boardsHit.has(bd.k) && bd.z > v.z - 40 && bd.z - v.z < 700;
      post.group.visible = show;
      if (!show) continue;
      if (post.group.parent !== this.scene) this.scene.add(post.group);
      const h = w.heading(bd.z), cx = w.centerX(bd.z);
      post.group.position.set(cx + Math.cos(h) * bd.lat, w.height(bd.z), bd.z - Math.sin(h) * bd.lat);
      post.group.rotation.y = h;
      near.push(bd);
      // driven through: the car crossed the board's line with its body overlapping the panel
      if (prev < bd.z && v.z >= bd.z && v.z - prev < 30 && Math.abs(v.lat - bd.lat) < 0.75 + 0.95 && v.alongSpeed() > 4) {
        this.boardsHit.add(bd.k);
        post.group.visible = false;
        const cash = 250 * this.progress.cashFactor;
        if (!this.heatMode.onCash(250, 'board')) this.save.addCash(cash);
        this.gainXp(50);
        this.challenge('boards', 1);
        const n = ++this.save.data.stats.boards;
        this.hud.event({ id: 'board', label: 'Bonus board', cash });
        if (n === 1) this.hud.toast('Bonus boards: smash them for cash and XP');
        this.effects.shatter(post.group.position.x, post.group.position.y + 0.8, bd.z, v.vx || 0, v.vz || v.speed, post.cols);
        this.audio.play('event', {});
        this.rig.shake(0.18);
      }
    }
    this.boardsNear = near;
  }

  // A board: a panel 1.6 m wide on two legs, its top 2.6 m up so it shows over the car, the game's arrow on a
  // green-to-teal face with a white rim, facing oncoming cars.
  buildBoard() {
    if (!this.boardTex) {
      const c = document.createElement('canvas'); c.width = 256; c.height = 192;
      const g = c.getContext('2d');
      const grad = g.createLinearGradient(0, 0, 256, 192); grad.addColorStop(0, '#0fb35e'); grad.addColorStop(1, '#0b8f8f');
      g.fillStyle = grad; g.fillRect(0, 0, 256, 192);
      g.strokeStyle = '#f4f7f5'; g.lineWidth = 10; g.strokeRect(10, 10, 236, 172);
      g.fillStyle = '#f4f7f5';
      g.beginPath(); g.moveTo(128, 28); g.lineTo(176, 82); g.lineTo(145, 82); g.lineTo(145, 132); g.lineTo(111, 132); g.lineTo(111, 82); g.lineTo(80, 82); g.closePath(); g.fill();
      g.font = 'bold 28px sans-serif'; g.textAlign = 'center'; g.fillText('BONUS', 128, 166);
      this.boardTex = new THREE.CanvasTexture(c); this.boardTex.colorSpace = THREE.SRGBColorSpace; this.boardTex.anisotropy = 4;
    }
    const group = new THREE.Group();
    const face = new THREE.MeshStandardMaterial({ map: this.boardTex, roughness: 0.4, emissive: 0xffffff, emissiveMap: this.boardTex, emissiveIntensity: 0.2 });
    const back = new THREE.MeshStandardMaterial({ color: 0x2b3036, roughness: 0.7 });
    const leg = new THREE.MeshStandardMaterial({ color: 0x9aa0a6, roughness: 0.5, metalness: 0.3 });
    const panel = new THREE.Mesh(new THREE.BoxGeometry(1.6, 1.25, 0.05), [back, back, back, back, back, face]);
    panel.position.y = 2.0; panel.castShadow = true;    // the face is the box's -Z side (material 5), toward oncoming cars
    group.add(panel);
    for (const x of [-0.6, 0.6]) {
      const l = new THREE.Mesh(new THREE.BoxGeometry(0.06, 1.4, 0.06), leg); l.position.set(x, 0.7, 0.02); l.castShadow = true; group.add(l);
      const f = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.03, 0.5), leg); f.position.set(x, 0.015, 0.02); group.add(f);
    }
    group.visible = false;
    return { group, cols: [new THREE.Color(0x0fb35e), new THREE.Color(0x0b8f8f), new THREE.Color(0xf4f7f5), new THREE.Color(0x2b3036)] };
  }

  // Tyres on a rumble strip (the grooved band outside each edge line, 9.41 to
  // 9.95 m off the centreline; drawn in world.js): a buzz, a fine judder of the
  // camera and the gamepad's motors. Each side's wheels count half.
  rumbleStrip(track, v) {
    let k = 0;
    if (!track && !this.paused && this.state === 'drive' && v.speed > 1.5 && !this.crash.thrown) {
      const half = (v.width || 1.85) / 2 - 0.2, E = this.entryOn && this.entry.layout;
      const merge = E && v.z > E.nose - 1 && v.z < E.taperEnd + 1;          // the merge's lane is laid over the right-hand strip
      for (const lat of [v.lat - half, v.lat + half]) { const a = Math.abs(lat); if (a + 0.12 > 9.41 && a - 0.12 < 9.95 && !(merge && lat < 0)) k += 0.5; }     // a tyre is about 0.24 m wide
    }
    this.audio.setRumble(k);
    this.rig.strip = k;
    if (k > 0) { this.padBuzz = (this.padBuzz || 0) - 1; if (this.padBuzz <= 0) { this.input.vibrate(0.15 * k, 0.55 * k, 120); this.padBuzz = 5; } }
    else this.padBuzz = 0;
  }

  // Rewind: the last six seconds of the car and the traffic, kept ten times a
  // second, so a crash or a bad line can be taken back three seconds. Free
  // roam on the highway only (never in a race). Rewinding drops the running
  // streak unpaid: otherwise the same near misses could be scored again.
  recordRewind(dt) {
    const R = this.rewind || (this.rewind = { buf: [], clock: 0, cool: 0 });
    R.cool = Math.max(0, R.cool - dt);
    if (this.venue.track || this.race.active) { R.buf.length = 0; return; }
    if (this.crash.thrown) return;          // never back into the middle of a crash
    R.clock += dt;
    if (R.clock < 0.1) return;
    R.clock = 0;
    const v = this.vehicle, car = {};
    for (const k of Object.keys(v)) { const x = v[k]; if (typeof x === 'number' || typeof x === 'boolean') car[k] = x; }
    R.buf.push({ car, traffic: this.traffic.cars.map((c) => ({ ...c })), nextId: this.traffic.nextId });
    if (R.buf.length > 60) R.buf.shift();
  }

  // The siren's light bar and sound, on or off (L). Only on a car with one (Customise, EXTRAS).
  toggleSiren() {
    if (!this.runFit || !this.runFit.siren) { this.hud.toast('No siren on this car: buy one in Customise, Extras'); return; }
    this.sirenOn = !this.sirenOn;
    this.hud.toast(this.sirenOn ? 'Siren on' : 'Siren off');
  }

  rewindRun() {
    const R = this.rewind;
    if (this.heatMode.active) { this.hud.toast('No rewind with the heat on'); return; }
    if (this.venue.track || this.race.active) { this.hud.toast('No rewind in a race'); return; }
    if (!R || R.buf.length < 5 || R.cool > 0) return;
    const at = Math.max(0, R.buf.length - 30);         // three seconds back, or as far as there is
    const snap = R.buf[at];
    R.buf.length = at;
    R.cool = 1;
    Object.assign(this.vehicle, snap.car);
    this.vehicle.events.length = 0;
    const t = this.traffic;
    t.clear();
    for (const s of snap.traffic) t.cars.push(Object.assign(t.pool.pop() || {}, s));
    t.nextId = Math.max(t.nextId, snap.nextId);
    this.crash.clear();                     // everything back on its wheels
    this.scoring.reset();
    this.rig.reset();
    this.reflections.reset();
    this.audio.play('ui', { kind: 'back' });
    const inZone = !!this.zoneRun;
    this.zoneRun = null; this.hud.zone(null);
    this.hud.toast(inZone ? 'Rewound 3 s: streak and speed zone dropped' : 'Rewound 3 s: streak dropped');
  }

  action(a) {
    if (this.state !== 'drive') return;
    if (a === 'pause') { this.pause(); return; }
    if (this.paused) return;
    if (a === 'photo') { this.enterPhoto(); return; }
    if (a === 'camera') { const m = this.rig.next(); this.hud.toast('Camera: ' + CAMERA_LABELS[m]); }
    else if (a === 'siren') this.toggleSiren();
    // (a pad's rewind button is the siren where there is no rewind, as in the Roblox version)
    else if (a === 'rewind') { if (this.heatMode.active && this.runFit && this.runFit.siren) this.toggleSiren(); else this.rewindRun(); }
    else if (a === 'repair') this.repairCar();
    else if (a === 'reset') this.resetCar();
    else if (a === 'shiftUp') this.vehicle.shiftUp();
    else if (a === 'shiftDown') this.vehicle.shiftDown();
    else if (a === 'garage') { if (!this.heatMode.confirmQuit()) this.toGarage(); }
    else if (a === 'travel') this.travel();
    else if (a === 'radio') this.radio.next();
    else if (a === 'skip') this.radio.skip();
    else if (a === 'chat') this.openChat();
    else if (a === 'join') this.pressCall();
    else if (a.startsWith('quick')) { if (this.net) this.net.quick(+a.slice(5) - 1); }
    else if (a === 'mute') { this.muted = !this.muted; this.audio.setMuted(this.muted); this.radio.setVolume(this.muted ? 0 : this.save.settings.music); this.hud.toast(this.muted ? 'Sound off' : 'Sound on'); }
  }

  // Fast travel: jump to the start of the next stretch of road (city, tunnel,
  // bridge, port, trench, and the open-country zones of js/zones/). Not during a race, and not on the oval.
  travel() {
    if (this.venue.track || this.race.active) { this.hud.toast('Finish the race first'); return; }
    if (this.net) { this.openChat(); return; }
    if (this.heatMode.active) { this.hud.toast('No fast travel with the heat on'); return; }
    const v = this.vehicle, w = this.world;
    const here = w.zoneAt(v.z).id;
    let z = v.z;
    for (let i = 0; i < 400 && w.zoneAt(z).id === here; i++) z += 25;
    z += 140;                                   // clear of the join between the two
    const next = w.zoneAt(z).id;
    this.scoring.end(false);
    let lane = 2;
    for (let i = 0; i < w.laneCount && w.laneClosed(lane, z); i++) lane = (lane + 1) % w.laneCount;
    v.reset(z, lane, Math.min(v.speed, 45));
    if (this.entryOn && !this.merged) { this.merged = true; this.traffic.merge = null; this.entry.phase = 'done'; }
    this.traffic.populate(z);
    this.rig.reset();
    this.reflections.reset();
    this.hud.toast('Travelled to the ' + (ZONE_NAMES[next] || next).toLowerCase());
  }

  // Back on the road, pointing the right way, in the nearest open lane.
  resetCar() {
    const v = this.vehicle, w = this.world;
    this.crash.stop();
    this.scoring.end(false);
    // in the lot or on the on-ramp: back on it, pointing the road's way (entry.js)
    const rp = this.entryOn ? this.entry.resetPose(v) : null;
    if (rp) {
      v.reset(rp.z, 2, 0);
      v.x = w.centerX(rp.z) + rp.lat; v.lat = rp.lat; v.y = v.entry.surface(rp.z, rp.lat);
    } else {
      let lane = Math.round(v.lat / w.laneWidth + (w.laneCount - 1) / 2);
      lane = Math.max(0, Math.min(w.laneCount - 1, lane));
      for (let i = 0; i < w.laneCount && w.laneClosed(lane, v.z); i++) lane = (lane + 1) % w.laneCount;
      v.reset(v.z, lane, 0);
    }
    if (this.heatMode.net) this.heatMode.net.allowMove();      // (Bounty Online: the server takes this move as the run's own)
    this.hud.toast('Car reset');
    this.rig.reset();
  }

  repairCar() {
    const damage = this.vehicle.damage;
    if (damage.overall === 0) { this.hud.toast('Car in good condition'); return; }
    const cost = damage.cost(this.carDef);
    const price = '$' + cost.toLocaleString('en-US');
    if (this.save.cash < cost) { this.hud.toast('Repair needs ' + price); return; }
    if (cost) this.save.addCash(-cost);
    damage.reset();
    this.hud.toast(cost ? 'Car repaired for ' + price : 'Car repaired for free');
  }

  // The owner's test tools (ownertools.js), from Settings on a local host. Start over and the switch
  // back load the page again.
  ownerTool(id) {
    const r = runTool(id, { save: this.save, progress: this.progress, hostname: location.hostname });
    if (r.reload) setTimeout(() => location.reload(), 250);
    return r;
  }

  // The Radio station setting (settings.radio) and the radio's own station are kept in step: the
  // setting tunes the radio here (start, a change in Settings, the start of a drive), and N changes
  // the setting (the radio's onChange in the constructor).
  tuneRadio() {
    const want = this.save.settings.radio, cur = this.radio.current.station;
    if ((cur ? cur.id : 'off') === want) return;
    if (want !== 'off' && !this.radio.stations.some((st) => st.id === want)) return;     // (no such station, or stations.json failed)
    this.radio.setStation(want === 'off' ? null : want);
  }

  applySettings() {
    if (!this.traffic) return;      // still loading: start() applies the settings once the world exists
    const s = this.save.settings;
    this.hud.setSettings(s);
    this.rig.setStyle(s.camStyle);
    this.audio.setMaster(s.master);
    this.radio.setVolume(this.muted ? 0 : s.music);
    this.tuneRadio();
    this.traffic.setDensity(s.traffic);
    this.vehicle.manual = s.gearbox === 'manual';
    if (this.chat && this.chat.on !== !!(s.chat && this.net && this.net.live)) this.chat.show(!this.chat.on);
    this.renderer.shadowMap.enabled = !!s.shadows;
    for (const id in this.venues) this.venues[id].sky.setShadows(!!s.shadows);
    this.trafficView.setShadows(!!s.shadows);
    this.autoQuality = s.quality === 'auto';
    if (!this.bestQuality) this.bestQuality = this.guessQuality();       // what this GPU is judged good for: the automatic setting climbs back to it
    const initial = !this.quality;
    this.setQuality(this.autoQuality ? (this.quality || this.bestQuality) : s.quality);
    if (initial || !this.autoQuality) {
      this.ratio = this.preferredRatio(this.quality);
      this.resize();
    }
    if (s.timeOfDay !== 'cycle') this.timeOfDay = TIMES[s.timeOfDay] ?? 13;
    this.sky.setTime(this.skyHour());
  }

  setQuality(q) {
    if (this.quality === q) return;
    this.quality = q;
    for (const { world } of Object.values(this.venues)) if (world.quality !== q) world.setQuality(q);
    this.trafficView.setQuality(q);
    this.library.setQuality(q);
    this.post.setQuality(q);
    this.reflections.setQuality(q);
    this.cockpit.setQuality(q);
    this.applyEnv();
  }

  preferredRatio(q) {
    if (q === 'high') return this.maxRatio;
    // Keep lane paint and bodywork sharp on a laptop. Limit the total pixels on
    // large monitors, where a fixed device-pixel ratio can cost several times as much.
    // Low: 600,000 pixels, about the 0.75 scale it had before the 24 November release on a 1366 x 768 laptop
    // (950,000 drew a 1280 x 720 window at full size, 1.8 times the pixels, and lagged, 2026-12-16).
    const budget = q === 'low' ? 600000 : 1550000;
    return Math.min(this.maxRatio, 1,
      Math.sqrt(budget / Math.max(1, window.innerWidth * window.innerHeight)));
  }

  resize() {
    const w = window.innerWidth, h = window.innerHeight;
    if (!w || !h) return;
    if (this.quality && !this.autoQuality) this.ratio = this.preferredRatio(this.quality);
    this.renderer.setPixelRatio(this.ratio);
    this.renderer.setSize(w, h, false);
    this.post.setSize(w, h, this.ratio);
    this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
    if (this.garageCamera) { this.garageCamera.aspect = w / h; this.garageCamera.updateProjectionMatrix(); }
  }

  // Keep the frame rate up: trade resolution first, then scene detail.
  // A first guess at what this machine can run, from the graphics chip's
  // name, so a school laptop does not open on settings meant for a gaming PC.
  // tune() corrects it either way once frames are being measured.
  guessQuality() {
    let name = '';
    try {
      const gl = this.renderer.getContext();
      const info = gl.getExtension('WEBGL_debug_renderer_info');
      name = String(info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
    } catch (e) { /* hidden by the browser: fall through to the middle setting */ }
    const cores = navigator.hardwareConcurrency || 4;
    if (/swiftshader|llvmpipe|software|basic render/i.test(name)) return 'low';
    if (/apple m\d|rtx|gtx|radeon (rx|pro)|geforce|arc\b|quadro/i.test(name) && cores >= 6) return 'high';
    if (/mali|adreno|powervr|videocore|intel.*(hd|uhd) graphics (4|5|6)\d\d\b/i.test(name) || cores <= 4) return 'low';
    return 'medium';
  }

  // Automatic quality. Frame time is judged against the display's own rhythm
  // up to a 60 fps target, read off the shortest frames seen. Too slow:
  // resolution comes down first, then the tier. Smooth again: resolution climbs
  // back, then the tier, up to what this GPU was first judged good for. Every
  // step down makes the next climb wait longer, so a machine that cannot hold
  // a setting stops being asked to.
  tune(dt) {
    if (!this.autoQuality || this.state !== 'drive' || this.paused) return;
    this.tuneClock += dt;
    this.holdClock = Math.max(0, (this.holdClock || 0) - dt);
    const stepDown = () => {
      const i = QUALITY_ORDER.indexOf(this.quality);
      if (i <= 0) return false;
      this.setQuality(QUALITY_ORDER[i - 1]);
      const cap = this.preferredRatio(this.quality);
      if (this.ratio > cap) { this.ratio = cap; this.resize(); }
      return true;
    };
    const backOff = () => { this.holdTime = Math.min(300, (this.holdTime || 12) * 1.7); this.holdClock = this.holdTime; };
    // Badly behind (under 25 frames a second): do not wait, step straight down.
    if (this.frameMs > 40 && this.tuneClock > 0.6) {
      if (stepDown()) { this.tuneClock = 0; this.frameMs = 20; backOff(); return; }
    }
    if (this.tuneClock < 1.5) return;
    this.tuneClock = 0;
    const ms = this.frameMs, beat = Math.max(1000 / 60, this.refreshMs || 16.7);
    if (ms > Math.max(21, beat * 1.3)) {
      const floor = Math.min(0.6, this.preferredRatio(this.quality) * 0.75);
      if (this.ratio > floor + 0.01) { this.ratio = Math.max(floor, this.ratio - 0.12); this.resize(); backOff(); }
      else if (ms > Math.max(24, beat * 1.45) && stepDown()) backOff();
    } else if (ms < beat * 1.1 + 0.6 && this.holdClock === 0) {
      const target = this.preferredRatio(this.quality);
      if (this.ratio < target) { this.ratio = Math.min(target, this.ratio + 0.06); this.resize(); }
      else {
        const i = QUALITY_ORDER.indexOf(this.quality), top = QUALITY_ORDER.indexOf(this.bestQuality || this.quality);
        if (i < top) { this.setQuality(QUALITY_ORDER[i + 1]); this.holdClock = 6; }      // let it settle before judging again
      }
    }
  }

  // ------------------------------------------------------------ loop

  frame(now) {
    const dt = Math.min(0.05, Math.max(0.001, (now - this.last) / 1000));
    this.last = now;
    this.frameMs += (dt * 1000 - this.frameMs) * 0.05;
    // The display's own frame time: the shortest run of eight frames seen (single
    // frames jitter by a millisecond or two), allowed to drift up slowly.
    const raw = now - (this.lastRaw || now); this.lastRaw = now;
    if (raw > 3 && raw < 40) {
      this.rawSum = (this.rawSum || 0) + raw; this.rawN = (this.rawN || 0) + 1;
      if (this.rawN === 8) { const m = this.rawSum / 8; this.refreshMs = Math.min((this.refreshMs || m) * 1.003, m); this.rawSum = 0; this.rawN = 0; }
    } else { this.rawSum = 0; this.rawN = 0; }
    this.clock += dt;
    this.input.poll(dt);
    if (this.state === 'garage') this.frameGarage(dt);
    else if (this.state === 'drive') this.frameDrive(dt);
    this.partyFrame();
    this.callFrame(dt);
    if (this.stats) this.statsFrame(raw);
  }

  // The F3 readout: frames a second, the slowest recent frames, the quality tier,
  // the size the scene is drawn at, and the graphics chip the browser reports.
  toggleStats() {
    if (this.stats) { this.stats.el.remove(); this.stats = null; return; }
    const el = document.createElement('div');
    el.className = 'hs-fps';   // styled in css/ui.css
    document.body.appendChild(el);
    let gpu = 'unknown';
    try {
      const gl = this.renderer.getContext(), info = gl.getExtension('WEBGL_debug_renderer_info');
      if (info) gpu = String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)).replace(/^ANGLE \(|\)$/g, '').slice(0, 60);
    } catch (e) { /* hidden by the browser */ }
    this.stats = { el, gpu, frames: [], clock: 0 };
  }

  statsFrame(raw) {
    const st = this.stats;
    if (raw > 0 && raw < 1000) st.frames.push(raw);
    st.clock += raw;
    if (st.clock < 500 || st.frames.length < 5) return;
    const f = st.frames.slice().sort((a, b) => a - b), n = f.length;
    const mean = f.reduce((a, b) => a + b, 0) / n, slow = f[Math.min(n - 1, Math.floor(n * 0.95))];
    const c = this.renderer.domElement;
    st.el.textContent = `${Math.round(1000 / mean)} fps   ${mean.toFixed(1)} ms   slow frames ${slow.toFixed(1)} ms\n`
      + `quality ${this.quality}${this.autoQuality ? ' (auto)' : ''}   drawn at ${c.width} x ${c.height} (x${this.ratio.toFixed(2)})\n`
      + `${st.gpu}`;
    if (st.frames.length > 240) st.frames.splice(0, st.frames.length - 240);
    st.clock = 0;
  }

  frameGarage(dt) {
    // the next free drive's road, a chunk a frame round the garage it starts in
    if (this.prewarmZ != null && this.roadWorld && this.venue === this.venues.road && !this.roadWorld.prewarm(this.prewarmZ, 1)) this.prewarmZ = null;
    // the Crates screen's stage, in place of the showroom while it is up
    if (this.crateStage && this.crateStage.ready) {
      const cam = this.crateStage.frame(dt, this.garageCamera.aspect);
      if (cam) { this.post.render(this.crateStage.scene, cam, dt, this.crateStage.look); return; }
    }
    const custom = this.custom && this.custom.isOpen;
    // The turntable: in Customise it turns (idly in its overview, not while it shows a part close
    // up); on the garage screen the car stands nose to the door, as it will drive out.
    if (custom) {
      const idle = this.custom.view === 'overview' ? 0.12 : 0;
      if (!this.dragging) { this.spinVel += (idle - this.spinVel) * Math.min(1, dt * 1.5); this.spin += this.spinVel * dt; }
    } else {
      const home = Math.round(this.spin / (Math.PI * 2)) * Math.PI * 2;
      this.spin += (home - this.spin) * Math.min(1, dt * 3); this.spinVel = 0;
    }
    this.turntable.rotation.y = this.spin;
    const cam = this.garageCamera;
    // The view drifts a little with the pointer, so the room has depth.
    this.lookX = (this.lookX || 0) + ((this.pointerX || 0) * 0.9 - (this.lookX || 0)) * Math.min(1, dt * 2.5);
    this.lookY = (this.lookY || 0) + ((this.pointerY || 0) * 0.35 - (this.lookY || 0)) * Math.min(1, dt * 2.5);
    // In the garage (workshop.js): from the front corner of the room, past the car to the back wall
    // and its sign, swaying slowly to and fro (not with reduced motion); a drag walks round the car.
    // A short car is framed from a little nearer, a long one from further (eased, so a change glides).
    const len = (this.shown && this.shown.dims && this.shown.dims.length) || 4.6;
    const fit = Math.max(0.72, Math.min(1.1, len / 4.6));
    this.showFit = (this.showFit || fit) + (fit - (this.showFit || fit)) * Math.min(1, dt * 3);
    this.garageClock = (this.garageClock || 0) + dt;
    const C = GARAGE_CAM, D2R = Math.PI / 180;
    const sway = REDUCED_MOTION.matches ? 0 : C.sway * Math.sin(this.garageClock * C.slow);
    const yaw = (C.yaw + sway) * D2R + this.orbit + this.lookX * 0.05, pitch = C.pitch * D2R - this.lookY * 0.04;
    const z = C.dist * this.showFit;
    _gLook.set(0, 0.6, 0);
    cam.position.set(Math.sin(yaw) * Math.cos(pitch) * z, 0.6 + Math.sin(pitch) * z, Math.cos(yaw) * Math.cos(pitch) * z);
    this.keepInGarage(cam.position);
    cam.lookAt(_gLook);
    // the same width of room on any window: a narrower one gets a wider lens
    const fov = Math.min(64, 2 * Math.atan(Math.tan(C.fov * D2R / 2) * (16 / 9) / Math.max(0.5, cam.aspect)) / D2R);
    if (Math.abs(cam.fov - fov) > 0.01) { cam.fov = fov; cam.updateProjectionMatrix(); }
    GARAGE_LOOK.dof.focus = cam.position.distanceTo(_gLook); GARAGE_LOOK.dof.aperture = C.aperture; GARAGE_LOOK.vignette = 0.2; GARAGE_LOOK.threshold = 3.2; GARAGE_LOOK.bloom = 0.34;
    if (custom) {
      this.customiseCamera(dt, cam, z);
      this.keepInGarage(cam.position);
      if (this.cuCam) cam.lookAt(this.cuCam.look);
    }
    // where the camera is now, for DRIVE: the drive's camera swings round from here (CameraRig.swing)
    this.garageEye = { pos: cam.position.clone(), look: _gLook.clone(), fov: cam.fov };
    this.post.render(this.garageScene, cam, dt, GARAGE_LOOK);
  }

  // A point in the garage screen's scene kept inside the room's walls (workshop.js keepIn: the
  // room stands with the car at the origin).
  keepInGarage(p) {
    p.z += ROOM.car; this.workshop.keepIn(p); p.z -= ROOM.car;
    return p;
  }

  frameDrive(dt) {
    // Automatic quality first, before anything is drawn: a resolution step resizes the
    // canvas, and resizing it clears it. Taken after the frame was drawn (as until
    // 2026-11-19), that left the cleared canvas on screen for the frame, a black flash
    // with the HUD over it at every step, one every 1.5 s while the frame time moved:
    // most often driving out of the garage, where it climbs from the room's to the lot's.
    this.tune(dt);
    const v = this.vehicle, w = this.world, input = this.input, s = this.save.settings;
    // the start of a free drive: the garage door, then the lot and the ramp until the car merges
    const ent = this.entryOn && !this.venue.track ? this.entry.update(this.paused ? 0 : dt, v) : null;
    if (ent && ent.merged) { this.merged = true; this.traffic.merge = null; }
    this.lotFrame(this.paused ? 0 : dt);
    if (this.state !== 'drive') return;          // back into the garage
    if (ent && ent.doorStart) this.audio.door(this.entry.doorTime);           // the roller door goes up (audio.js door)
    if (!this.paused) this.heatMode.tickFreeze(dt);
    if (!this.paused && !this.heatMode.frozen) {
      this.acc += dt;
      let steps = 0;
      while (this.acc >= STEP && steps < 8) {
        this.crash.before();
        if (this.crash.thrown) this.crash.step(STEP);        // out of the driver's hands (crash.js)
        else if (this.race.holding || this.trial.holding || (ent && ent.lock)) {
          // On the line: the car stays put, the engine still answers the throttle.
          v.vx = 0; v.vz = 0; v.throttle = input.throttle;
          v.rpm += (0.12 + 0.78 * input.throttle - v.rpm) * Math.min(1, 7 * STEP);
        } else v.step(STEP, input);
        this.traffic.update(STEP, v);
        const hit = this.ghostT > 0 || this.crash.above ? null : this.traffic.collide(v);      // a ghost after a crash passes through (GHOST); thrown high, over
        if (hit) this.onHit(hit);
        this.race.ghost = this.ghostT > 0 || this.crash.above;
        const rivalHit = this.race.update(STEP, v, this.traffic);      // crashes with rivals (race.js separate)
        if (rivalHit) this.onHit(rivalHit);
        this.heatMode.step(STEP);
        if (this.trial.active) { this.passEnds(v); this.trial.update(STEP, v); }
        if (this.merged) this.crashStep(STEP, hit);
        this.acc -= STEP; steps++;
      }
      if (steps === 8) this.acc = 0;
      this.recordRewind(dt);
      this.speedTraps(dt);
      this.speedZones(dt);
      this.bonusBoards(dt);
      this.afterPhysics(dt);
      if (this.state !== 'drive') return;
      this.heatMode.frame(dt);
    }
    if (!this.paused) this.meet.frame(dt);
    if (this.net && !this.heatMode.net && this.net.live) {        // (in a race: heatmode.js reads the news on the highway)
      for (const e of this.net.events.splice(0)) { if (e.type === 'closed') { this.netGone(e.why); break; } this.netEvent(e); }
    }

    // Time of day.
    if (s.timeOfDay === 'cycle' && !this.paused) {
      // on the highway it is the same hour for everybody
      this.timeOfDay = this.mode === 'highway' ? (Date.now() / 1000 * 24 / DAY_LENGTH) % 24 : (this.timeOfDay + (dt * 24) / DAY_LENGTH) % 24;
      this.sky.setTime(this.skyHour());
    }
    const night = this.sky.night;
    const zone = w.zoneAt(v.z);
    const track = this.venue.track;
    const pose = track ? this.placePose(this.pose, v) : v;
    this.focus.set(pose.x, pose.y, pose.z);
    const sdt = this.paused || this.heatMode.frozen ? 0 : dt;      // a bust's freeze-frame holds the picture too
    // Weather: the sky clouds over, the road wets and loses grip.
    const wx = this.weatherStep(sdt, track && !this.venue.weather);     // the oval stays dry; the trial venues have weather
    if (this.sky.setWeather) this.sky.setWeather(wx.rain);
    // Lightning: bright, a short gap, bright again, then a fading glow. Not seen inside a tunnel.
    const bolt = wx.flash > 0 && !zone.tunnel ? wx.flash * (wx.flash > 0.72 || (wx.flash > 0.3 && wx.flash < 0.55) ? 1 : 0.2) : 0;
    if (this.sky.setFlash) this.sky.setFlash(bolt);
    w.wet = wx.wet; w.rain = zone.tunnel ? 0 : wx.rain;      // the world's shaders may use both (wet road, rain falling on it)
    v.surface = (1 - 0.2 * wx.wet) * this.heatMode.grip;        // spike strips (heat modes) take grip away
    w.tailK = this.crash.thrown ? 0 : 1;
    w.update(sdt, this.focus, night);
    this.sky.update(sdt, this.focus);
    // Under the tunnel roof the sky's fill light fades out over about half a second.
    const roofed = !!zone.tunnel || !!(ent && ent.inside);          // in a tunnel, or in the garage
    this.coverK = (this.coverK || 0) + ((roofed && (!track || this.venue.trial) ? 1 : 0) - (this.coverK || 0)) * Math.min(1, (sdt || (ent && ent.inside ? 1 : 0)) * 2.5);
    this.sky.setCovered(this.coverK);

    const grade = v.entry ? v.entry.grade(v.z, v.lat) : w.grade(v.z);
    // road grime: a car on the road carries some (the showroom's display cars stay clean)
    this.player.dirt = this.venue && this.venue.track ? 0.35 : 0.6;
    this.player.update(sdt, pose, grade, Math.max(night, zone.tunnel ? 0.8 : 0), wx.wet);   // wet paint beads and darkens (it stays wet through a tunnel)
    // crash damage drawn: dents, lamps, parts off (cars.js syncDamage), the engine's smoke and fire
    this.player.syncDamage(v, this.effects, pose);
    this.effects.engineSmoke(sdt, pose, v, v.damage.engine, v.damage.stage, v.damage.rearEngine, this.player.bike, v.length);
    if (!track) this.effects.wrecks(sdt, this.traffic.cars, w, v.z);
    if (ent && ent.inside && this.player.lamp) this.player.lamp.intensity *= this.entry.door < 0.6 ? 0.03 : 0.15;
    if (this.ghostT > 0) {
      this.ghostT -= sdt;
      if (this.ghostT > 0) this.ghostLook(true, this.ghostT);
      else this.ghostLook(false);
    }   // dipped in the garage: full beam on its door a few metres off was a white-out
    // A live reflection already carries the scene's brightness; the static
    // studio map has to be dimmed by hand as it gets dark.
    const live = this.reflections.enabled;
    const env = live ? 1 : 0.25 + (1 - night) * 0.75;
    // Small probe texels spread a bright street lamp across more of the glass.
    const gloss = this.quality === 'low' ? 1 - 0.38 * Math.max(night, this.coverK) : 1;
    this.player.setEnvIntensity(live ? gloss : zone.tunnel ? 0.45 : env);
    this.trafficView.paintMat.envMapIntensity = live ? 0.9 : env * 0.8;
    this.trafficView.update(sdt, w.withOncoming ? w.withOncoming(this.traffic.cars) : this.traffic.cars, w, Math.max(night, zone.tunnel ? 0.7 : 0), v.z, this.camera, this.quality === 'high' ? 480 : this.quality === 'medium' ? 380 : 280);

    const lit = Math.max(night, zone.tunnel ? 0.8 : 0);
    for (let i = 0; i < this.rivalCars.length; i++) {
      const rv = this.race.rivals[i];
      if (!rv) break;
      const rp = track ? this.placePose(this.rivalPoses[i], rv.vehicle) : rv.vehicle;
      this.rivalCars[i].update(sdt, rp, w.grade(rv.vehicle.z), lit, wx.wet);
      this.rivalCars[i].syncDamage(rv.vehicle, this.effects, rp);          // rivals crash by the same rules
      this.effects.engineSmoke(sdt, rp, rv.vehicle, rv.vehicle.damage.engine, rv.vehicle.damage.stage, rv.vehicle.damage.rearEngine, this.rivalCars[i].bike, rv.vehicle.length);
      this.rivalCars[i].setEnvIntensity(env);
      const rh = this.rivalCars[i].ghostHidden || (this.rivalCars[i].ghostHidden = []);
      this.ghostLook(rv.ghostT > 0, this.race.time, this.rivalCars[i], rh);
      rv.vehicle.surface = v.surface;
      if (sdt > 0) this.effects.spray(sdt * 0.5, rp, wx.wet);
    }
    // ---- time trial ghost (trial agent) ----
    // The best run of this route and car tier, replayed as a see-through car (trial.js ghostAt).
    // One shared material: no shader rebuilds while it fades in and out near the player's car.
    {
      const G = this.ttGhost || (this.ttGhost = { car: null, model: null, scene: null, mat: null, v: { z: 0, lat: 0, yaw: 0, vx: 0, vz: 0, vf: 0, steerAngle: 0, braking: 0, accelLat: 0, accelLong: 0, steer: 0, surface: 1 }, pose: null });
      const g = this.trial.active && track ? this.trial.ghostAt(undefined, v) : null;
      if (G.car && (!this.trial.active || (g && g.model !== G.model) || G.scene !== this.scene)) {
        G.scene.remove(G.car.group); G.car.dispose(); G.car = null;
      }
      if (g && !G.car && g.model) {
        if (this.library.has(g.model)) {
          const car = this.library.createPlayer(g.model, '#9fe8ff');
          car.noLamp = true; car.lamp.visible = false;
          G.mat = G.mat || new THREE.MeshStandardMaterial({ color: 0x9fe8ff, emissive: 0x2a9fd0, emissiveIntensity: 0.55, roughness: 0.35, metalness: 0.1, transparent: true, opacity: 0.32, depthWrite: false });
          car.group.traverse((o) => {
            if (o.isMesh) { o.material = G.mat; o.castShadow = false; o.receiveShadow = false; o.onBeforeRender = () => {}; }
            else if (o.isPoints || o.isLine) o.visible = false;
          });
          if (car.shadowBody) car.shadowBody.visible = false;
          this.scene.add(car.group);
          Object.assign(G, { car, model: g.model, scene: this.scene });
          G.pose = Object.create(G.v);
        } else if (!G.loading) { G.loading = true; this.library.ensure(g.model).then(() => { G.loading = false; }, () => { G.loading = false; }); }
      }
      if (G.car) {
        G.car.group.visible = !!g && g.alpha > 0.02;
        if (G.car.group.visible) {
          const gv = G.v, c = Math.cos(g.yaw), sn = Math.sin(g.yaw);
          gv.z = g.z; gv.lat = g.lat; gv.yaw = g.yaw; gv.vf = g.speed; gv.vx = g.speed * sn; gv.vz = g.speed * c;
          this.placePose(G.pose, gv);
          G.car.update(sdt, G.pose, w.grade(gv.z), lit, wx.wet);
          G.mat.opacity = 0.32 * g.alpha;
        }
      }
    }
    this.lobbyGhosts(sdt, track, lit, wx.wet);
    this.heatMode.render(this.paused ? 0 : dt, lit, wx.wet, env);
    if (this.heatMode.active) {          // the police cars' crash damage (their models: heatview.js)
      for (const u of this.heatMode.police.units) {
        const e = this.heatMode.view.cars.get(u.id), c = u.vehicle;
        if (!e || !e.car.syncDamage || Math.abs(c.z - v.z) > 300) continue;
        e.car.syncDamage(c, this.effects, c);
        this.effects.engineSmoke(sdt, c, c, c.damage.engine, c.damage.stage, false, false, c.length);
      }
    }
    // Spray behind the traffic near the player on a wet road.
    if (wx.wet > 0.15 && sdt > 0 && !track) {
      for (const c of this.traffic.cars) {
        const dz = c.z - v.z;
        if (dz < -30 || dz > 150 || c.v < 9 || c.body || Math.random() > sdt * 12 * wx.wet) continue;
        const h = w.heading(c.z);
        this.effects.sprayAt(w.centerX(c.z) + c.lat + (Math.random() - 0.5) * 1.5, w.height(c.z), c.z - 2.2, Math.sin(h) * c.v, Math.cos(h) * c.v, wx.wet, c);
      }
    }

    const offRoad = !!ent && v.lat < -w.wallOffset + 0.5 && v.entry && v.entry.active(v.z);      // in the garage, the lot or on the ramp
    const camOpts = this.camOpts || (this.camOpts = { clamp: null });
    const thrown = this.crash.thrown;
    Object.assign(camOpts, { thrown, lookBack: input.lookBack, tunnel: zone.tunnel, nitro: v.nitroActive, track, night, traffic: track ? null : this.traffic && this.traffic.cars, lookYaw: input.lookYaw, lookPitch: input.lookPitch, looking: input.looking, entry: offRoad, grade });
    camOpts.clamp = ent ? (this.camClamp || (this.camClamp = (p) => { const ex = this.heatMode.exitAt(this.vehicle.z); return ex ? ex.clampCamera(p, this.vehicle) : this.entry.clampCamera(p, this.vehicle); })) : null;     // a safehouse exit's garage keeps the camera too
    const mode = this.rig.update(sdt || 0.0001, thrown ? this.crashPose(pose, sdt) : pose, this.player, this.camRoad, camOpts);
    // the camera sits in the driver's head: in the cockpit view the driver gives way to the first-person arms (cockpit.js)
    if (this.player.driver) this.player.driver.visible = mode !== 'cockpit' || this.photo.active;
    this.player.setInside(mode === 'cockpit' && !this.photo.active);
    // photo mode: the barriers' pull-in on the highway; off it, held inside the garage, the lot and the ramp
    if (this.photo.active) this.photo.apply(this.camera, pose, dt, track || offRoad ? null : w, offRoad ? this.photoHold || (this.photoHold = {
      reach: (x, y, z, dx, dy, dz) => this.entry.photoReach(this.vehicle, x, y, z, dx, dy, dz), floor: (x, z) => this.entry.photoFloor(x, z) }) : null);
    this.effects.update(sdt, 1 - night * 0.8, night < 0.5 && this.sky.sun ? this.sky.sun.color : null);
    this.camera.updateMatrixWorld();
    this.cockpit.update(sdt, mode === 'cockpit' && !this.photo.active, this.camera, this.scene, v, this.sky.sun, night, s.units === 'kmh');
    // Streak lines stand in for the lens blur where post-processing is off.
    this.effects.speedLines(sdt, this.camera, v.speed, !this.post.enabled && s.camStyle !== 'standard' && mode !== 'heli' && mode !== 'cinematic');
    this.effects.setPixelScale(this.renderer.domElement.height, this.camera.fov);
    this.effects.rainfall(sdt, this.camera, roofed ? 0 : wx.rain, this.player.lamp);
    this.audio.setWeather(wx.rain, wx.wet, !!zone.tunnel);
    this.rumbleStrip(track, v);

    this.focus.set(pose.x, pose.y + PROBE_LIFT, pose.z);     // the reflection probe's height above the car's road point
    this.reflections.update(this.scene, this.focus);

    // Lens: the faster the car, the more the edges streak and fringe.
    const lens = s.camStyle !== 'standard' && mode !== 'heli' && mode !== 'cinematic';
    const look = this.look || (this.look = {});
    // Motion blur follows the camera's real movement over the scene (post.js);
    // only nitrous adds a radial push on top, and the colours split only then or in a crash.
    look.blur = lens && v.nitroActive ? 0.5 : 0;
    look.mb = (lens || mode === 'cinematic') && !this.photo.active && sdt > 0 ? 1 : 0;      // the cinematic camera too: a rolling shot
    look.keepNear = mode === 'cockpit' || mode === 'hood' ? 2.4 : 0;
    if (this.post.enabled) this.blurBoxes(look, mode, pose, v, track);
    this.lensKick = Math.max(0, (this.lensKick || 0) - dt * 3.2);          // a crash splits the colours for a moment
    look.fringe = (lens && v.nitroActive ? 0.1 : 0) + this.lensKick;
    look.vignette = s.vignette ? 0.1 + Math.min(1, v.speed / 95) * 0.08 : 0.03;
    // By day only the sun and chrome glints should glow; at night, every lamp.
    // Exposure adapts like an eye: opens up in tunnels and after dark, eases
    // back in daylight, a little slower going dark than going bright.
    const wantExposure = roofed ? 1.22 : 1 + night * 0.16;
    this.exposure = this.exposure || 1;
    this.exposure += (wantExposure - this.exposure) * Math.min(1, dt * (wantExposure > this.exposure ? 0.9 : 1.8));
    look.exposure = this.exposure;
    // Lightning: two quick flashes. The sky lights the scene (Sky.setFlash); the lens only catches a little of it.
    look.exposure *= 1 + 0.12 * bolt;
    // Eye adaptation on top of that: the frame's own brightness against what an
    // ordinary view measures at this hour (0.14 by day, 0.05 at night).
    look.auto = 1; look.ref = (0.124 - 0.074 * night) * (1 - 0.25 * wx.rain);      // (day 0.14 until 2026-11-18: the day picture sat a little bright and flat beside the reference frames)
    look.rain = wx.rain;
    // Drops gather on the lens of a camera out in the rain: not inside the car, not under a roof.
    look.drops = roofed || mode === 'cockpit' ? 0 : wx.rain;
    look.screen = !zone.tunnel && mode === 'cockpit' && !this.photo.active ? wx.rain : 0; look.speed = v.speed;   // and on the windscreen, wiped
    look.bloom = 0.26 + night * 0.3;
    look.threshold = 2.4 - night * 0.8;
    // The cinematic camera shoots with a wide aperture: the car sharp, the rest soft.
    if (mode === 'cinematic') {
      // (aperture 0.00028 and maxblur 0.005 until 2026-11-19: beside the reference frames the
      //  background barely softened; now it reads as a long lens at a wide aperture)
      const dof = this.dofLook || (this.dofLook = { focus: 8, aperture: 0.0007, maxblur: 0.009 });
      dof.focus = this.camera.position.distanceTo(this.focus);
      look.dof = dof;
    } else look.dof = null;
    // Where the sun is on screen, for the lens flare, and how low it is, for the grade.
    const sun = this.sky.sunDirection;
    look.night = night;
    // ground haze by day (post.js): thinner in rain, which brings its own murk, none at the oval
    const gh = this.groundHaze || (this.groundHaze = { y: 0, k: 0 });
    gh.y = v.y; gh.k = (1 - night) * (1 - 0.6 * (this.weather ? this.weather.rain || 0 : 0));
    this.post.ground = track ? null : gh;
    // a zone's own air (js/zones/: def.haze); a trial venue's (world.airK: the canyon's clear desert air)
    this.post.airK = !this.world ? 1 : track ? (this.world.airK ?? 1) : this.world.hazeK === undefined ? 1 : this.world.hazeK;
    look.golden = Math.max(0, Math.min(1, (0.4 - sun.y) / 0.32)) * (1 - night);
    this.sunPoint = this.sunPoint || new THREE.Vector3();
    const sp = this.sunPoint.copy(sun).multiplyScalar(2000).add(this.camera.position).project(this.camera);
    const facing = sp.z < 1 && Math.abs(sp.x) < 1.25 && Math.abs(sp.y) < 1.25;
    look.sunAmt = facing && sun.y > -0.03 ? (1 - night) * (0.55 + 0.45 * look.golden) : 0;
    look.sunX = sp.x * 0.5 + 0.5; look.sunY = sp.y * 0.5 + 0.5;
    look.sunR = 1; look.sunG = 0.92 - 0.25 * look.golden; look.sunB = 0.78 - 0.4 * look.golden;
    // Shafts of light when the sun is low and not behind cloud; a faint trace at midday.
    look.rays = this.post.quality === 'high' ? (0.25 + 0.75 * look.golden) * (1 - wx.rain) : 0;
    // Lens streaks through strong lights after dark (not in photo mode's still frame: they are part of the camera too, so kept).
    look.streak = this.post.quality === 'high' ? 0.5 * Math.min(1, night * 1.4) : 0;
    // Heat haze over the far road: a high sun on a dry, clear day, not in a tunnel.
    const hot = Math.min(1, Math.max(0, (sun.y - 0.35) / 0.35));
    look.mirage = this.post.quality === 'high' && !zone.tunnel ? hot * (1 - night) * (1 - wx.rain) * (1 - Math.min(1, (this.world.wet || 0) * 4)) : 0;
    look.filter = null;
    if (this.photo.active) this.photo.look(look);
    this.post.render(this.scene, this.camera, dt, look);
    if (this.photo.active && this.photo.takeSave()) this.savePhoto();

    this.minimap.frame(dt, track ? null : w, v, this.traffic.cars, this.race.active ? this.race.rivals.map((r) => r.vehicle) : null, this.trapNext ? this.trapNext.z : null, this.zoneNext, this.boardsNear, ent ? this.entry.layout : null);
    if (this.hud.hint) this.hud.hint(this.paused ? null : ent ? ent.hint : this.meet.hint);
    this.nearT = (this.nearT || 0) - dt;
    if (this.nearT <= 0 || this.paused || this.photo.active) { this.nearT = NEAR.every; const [a, b] = this.paused || this.photo.active ? [null, null] : this.nearest(); this.near.show(a, b); }
    const units = s.units === 'kmh' ? MPS_TO_KMH : MPS_TO_MPH;
    const fixCost = v.damage.cost(this.carDef);
    this.damageHud.show(!this.photo.active);
    this.damageHud.frame(v.damage.view(), { cost: fixCost, free: fixCost === 0, canPay: this.save.cash >= fixCost, bike: !!this.player.bike, rearEngine: v.damage.rearEngine, bands: DAMAGE.bands });
    if (this.trial.active) this.trial.frame(dt, { camera: this.camera, world: w, pose, units: s.units, vehicle: v });
    this.hud.frame({
      speed: v.speed, rpm: Math.min(1, v.rpm), gear: v.reversing ? 'R' : v.gear,
      cash: this.save.cash, distance: this.runDistance, units: s.units,
      streak: this.scoring.view(), cam: mode,
      nitro: v.nitroSize > 0 ? v.nitro : null, nitroActive: v.nitroActive,
      level: this.progress.level, xp: this.progress.xpFraction, boostLeft: this.progress.boostLeft,
      race: this.race.view(v),
      heli: mode === 'heli' ? {
        alt: Math.round(this.rig.heli.alt), hdg: Math.round(this.rig.heli.hdg), zoom: this.rig.heli.zoom,
        tgtSpeed: Math.round(v.speed * units), lat: 41.2 + v.z / 111000, lon: -72.6 - v.x / 84000, clock: this.clockText(),
      } : null,
    });
  }

  // Who is nearest ahead and behind (near.js): in a race its rivals; on the highway the other players
  // and the AI drivers, and behind also the police. Nobody in the car park or a time trial.
  nearest() {
    const v = this.vehicle, list = [];
    if (this.trial.active || this.venue.trial) return [null, null];
    if (this.race.active) {
      for (const r of this.race.rivals) if (!r.done && !r.gone) list.push({ name: r.name, z: r.vehicle.z });
    } else if (this.heatMode.active && this.merged) {
      if (this.net) for (const p of this.net.onRoad()) list.push({ name: p.name, z: p.vehicle.z });
      for (const d of this.heatMode.bounty.drivers) list.push({ name: d.name, z: d.vehicle.z, kind: d.role === 'hunt' ? 'hunt' : '' });
      for (const u of this.heatMode.police.units) list.push({ name: 'Police', z: u.vehicle.z, kind: 'police', back: true });
    }
    return list.length ? nearestOf(list, v.z) : [null, null];
  }

  // The cars that travel with the camera, as boxes on screen, for the motion
  // blur: the player's own car is left sharp, and one moving at nearly the
  // player's speed keeps only the blur of the difference. Up to six.
  blurBoxes(look, mode, pose, v, track) {
    const boxes = look.boxes || (look.boxes = new Float32Array(24)), keep = look.boxK || (look.boxK = new Float32Array(6)), base = look.boxY || (look.boxY = new Float32Array(6));
    const vp = this._vp || (this._vp = new THREE.Matrix4()), p = this._bp || (this._bp = new THREE.Vector4());
    vp.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse.copy(this.camera.matrixWorld).invert());
    let n = 0;
    const add = (x, y, z, yaw, L, W, H, k) => {
      if (n >= 6) return;
      const s = Math.sin(yaw), c = Math.cos(yaw);
      let x0 = 9, x1 = -9, y0 = 9, y1 = -9;
      for (let i = 0; i < 8; i++) {
        const lx = (i & 1 ? 0.5 : -0.5) * W, ly = i & 2 ? H : 0, lz = (i & 4 ? 0.5 : -0.5) * L;
        p.set(x + lx * c + lz * s, y + ly, z - lx * s + lz * c, 1).applyMatrix4(vp);
        if (p.w < 0.4) return;                     // partly behind the lens: no box
        const u = p.x / p.w * 0.5 + 0.5, w = p.y / p.w * 0.5 + 0.5;
        if (u < x0) x0 = u; if (u > x1) x1 = u; if (w < y0) y0 = w; if (w > y1) y1 = w;
      }
      if (x1 < -0.2 || x0 > 1.2 || y1 < -0.2 || y0 > 1.2) return;
      boxes[n * 4] = (x0 + x1) / 2; boxes[n * 4 + 1] = (y0 + y1) / 2; boxes[n * 4 + 2] = Math.max(0.004, (x1 - x0) / 2); boxes[n * 4 + 3] = Math.max(0.004, (y1 - y0) / 2);
      base[n] = y; keep[n++] = k;
    };
    const d = this.player.dims || {};
    // the player's car first (the shader keeps the road's smear off box 0); the manifest's
    // width is the body's, and the mirrors stand out a further 0.2 m a side
    if (mode === 'cockpit' || mode === 'hood') { boxes[0] = -9; boxes[1] = -9; boxes[2] = 0.001; boxes[3] = 0.001; keep[0] = 1; n = 1; }
    else { const t = v.tumble, big = (d.length || 4.5) + 0.3; add(pose.x, pose.y + (t ? t.up - 0.8 : 0), pose.z, pose.yaw, big, t ? big : (d.width || 1.9) + 0.6, t ? 3.2 : (d.height || 1.3) + 0.15, 0); if (n === 0) { boxes[0] = -9; boxes[1] = -9; boxes[2] = 0.001; boxes[3] = 0.001; keep[0] = 1; n = 1; } }
    const sp = Math.max(8, v.speed);
    for (let i = 0; i < this.rivalCars.length && this.race.active; i++) {
      const rv = this.race.rivals[i]; if (!rv) break;
      const rp = track ? this.rivalPoses[i] : rv.vehicle, rd = this.rivalCars[i].dims || {};
      add(rp.x, rp.y, rp.z, rp.yaw, (rd.length || 4.5) + 0.3, (rd.width || 1.9) + 0.6, (rd.height || 1.3) + 0.15, Math.min(1, Math.abs(1 - rv.vehicle.speed / sp)));
    }
    if (this.heatMode.active) {
      for (const u of this.heatMode.police.units) {
        const e = this.heatMode.view.cars.get(u.id), c = u.vehicle;
        if (!e || n >= 6 || Math.abs(c.z - v.z) > 70) continue;
        const d = e.car.dims || {};
        add(c.x, c.y, c.z, c.yaw, (d.length || 4.6) + 0.3, (d.width || 1.9) + 0.6, (d.height || 1.4) + 0.3, Math.min(1, Math.abs(1 - c.speed / sp)));
      }
    }
    if (!track && n < 6) {
      const w = this.world, near = this._near || (this._near = []);
      near.length = 0;
      for (const c of this.traffic.cars) { const dz = c.z - v.z; if (dz > -12 && dz < 70) near.push(c); }
      near.sort((a, b) => Math.abs(a.z - v.z) - Math.abs(b.z - v.z));
      for (const c of near) {
        if (n >= 6) break;
        add(w.centerX(c.z) + c.lat, w.height(c.z), c.z, w.heading(c.z) + (c.yaw || 0), c.length + 0.3, c.width + 0.25, c.height + 0.15, Math.min(1, Math.abs(1 - c.v / sp)));
      }
    }
    look.boxCount = n;
  }

  clockText() {
    const t = this.timeOfDay, h = Math.floor(t), m = Math.floor((t - h) * 60), sec = Math.floor((((t - h) * 60) - m) * 60);
    const p = (n) => String(n).padStart(2, '0');
    return `${p(h)}:${p(m)}:${p(sec)}`;
  }

  // Is the car in the car park: out of the garage, not yet on the highway everybody shares? Nothing
  // is earned or lost there.
  get inLot() { return !this.merged && this.entryOn && !!this.entry.layout.park; }

  // A frame of the car park (carpark.js): the way back into the garage, and the line on screen.
  lotFrame(dt) {
    const P = this.carPark, E = this.entry, v = this.vehicle;
    if (!this.inLot) { if (P.layout) { P.leave(); this.lotLine.show(null); } return; }
    if (P.layout !== E.layout) P.enter(E.layout, { out: E.phase === 'drive' });
    if (!dt) return;
    if (v.z < E.layout.lotEnd) CarPark.settle(v, dt);
    if (E.phase === 'drive') P.update(dt, v, v.yaw - this.world.heading(v.z));
    if (!this.inLot || this.state !== 'drive') return;
    // (a first visit's way out, or where it is, or the plain reminder: lotline.js lotHint)
    this.lotLine.show(E.phase === 'drive' ? lotHint(this.save.data.stats.distance, E.t) : null);
  }

  // Once per rendered frame, after the physics steps.
  afterPhysics(dt) {
    const v = this.vehicle, w = this.world, a = this.audio;
    const along = v.alongSpeed();
    const counting = this.merged;           // scoring, distance and challenges start on the highway
    if (along > 0 && counting) this.runDistance += along * dt;
    const inLot = this.inLot;
    if (v.speed > this.runTop && !inLot) this.runTop = v.speed;
    if (!inLot) this.runTime += dt;

    for (const e of v.events) {
      if (e.type === 'shift') a.play('shift', { up: e.up });
      else if (e.type === 'wall') this.onWall(e);
      else if (e.type === 'bump') a.play('bump', { intensity: Math.min(1, e.intensity / 18) });      // in the car park: no harm done
      else if (e.type === 'nitro') { a.play('nitro', {}); this.rig.shake(0.12); }
    }
    v.events.length = 0;
    if (this.race.events.length) this.raceEvents();
    if (this.trial.events.length) this.trialEvents();
    if (this.state !== 'drive') return;          // the race ended and sent us to the garage

    // Progression counters. Distance and XP are batched: no need to touch
    // the challenge tables sixty times a second.
    if (!inLot) this.progress.tickBoost(dt);
    if (along > 0 && counting) { this.distPending += along * dt; this.xpPending += along * dt; }
    this.slowClock += dt;
    if (this.slowClock >= 0.5) {
      this.slowClock = 0;
      if (this.distPending > 0) { this.challenge('distance', this.distPending); this.carMiles(this.distPending); this.distPending = 0; }
      if (counting) this.challenge('topSpeed', v.speed, 'max');
      if (this.goalsStale) this.showGoals();
      if (this.xpPending >= 250) { this.gainXp(Math.floor(this.xpPending / 25)); this.xpPending = 0; }
      this.flushClock = (this.flushClock || 0) + 0.5;
      if (this.flushClock >= 6) { this.flushClock = 0; this.progress.flush(); }
    }

    // Cones and barrels.
    this.velocity.set(v.vx, 0, v.vz);
    this.focus.set(v.x, v.y + 0.4, v.z);
    const props = w.collideProps(this.focus, Math.max(v.width, 1.6) * 0.62, this.velocity);
    if (props > 0) { a.play('prop', {}); this.rig.shake(0.08); }

    this.traffic.trackPasses(v, (kind, car) => {
      if (!this.merged || this.crash.thrown) return;
      this.scoring.add(kind);
      if ((kind === 'nearMiss' || kind === 'inches') && this.hud.nearMiss) this.hud.nearMiss({ side: car.lat > v.lat ? 1 : -1, kind });
    }, (car, gap, closing) => {
      const side = car.lat > v.lat ? -1 : 1;     // +X is the driver's left; audio pans right as +1
      a.play('pass', { side, closeness: Math.max(0, Math.min(1, 1 - gap / 6)), speed: closing });
    });
    if (counting && !this.crash.thrown) this.scoring.update(dt, v, w, this.traffic.nearby(v.z, 70));

    const pose = this.venue.track ? this.placePose(this.pose, v) : v;
    // Lifting off near the redline: flames, not on bikes' single pipe or small engines.
    this.popWait = Math.max(0, (this.popWait || 0) - dt);
    if (this.lastThrottle > 0.8 && v.throttle < 0.1 && v.rpm > 0.86 && this.carDef.power >= 300 && this.popWait === 0 && !this.crash.thrown) { this.effects.backfire(pose); this.popWait = 2.5; }
    this.lastThrottle = v.throttle;
    this.effects.tireSmoke(dt, pose, v.slide);
    this.effects.spray(dt, pose, this.weather && !(this.crash.thrown && this.crash.body.wheels < 2) ? this.weather.wet : 0);      // (none from wheels in the air)
    this.effects.skid(pose, v.slide > 0.2 ? v.slide : 0);
    if (v.nitroActive) this.effects.nitroFlame(pose);
    if (v.wallSide !== 0 && !this.venue.track) {
      // a wall of the entry's (the lot, the ramp): the sparks fly where it stands
      if (v.entry && v.entry.active(v.z) && v.wallLat !== undefined && v.lat < -w.wallOffset + 1) {
        const ew = this.entryWall || (this.entryWall = { heading: (z) => this.world.heading(z), centerX: (z) => this.world.centerX(z), wallOffset: 0 });
        ew.wallOffset = v.wallLat * v.wallSide;
        this.effects.scrape(v, ew, v.wallSide, v.scrape);
      } else this.effects.scrape(v, w, v.wallSide, v.scrape);
    }

    const zone = w.zoneAt(v.z);
    a.update(dt, {
      rpm: Math.min(1, v.rpm), throttle: v.throttle, speed: v.speed, slip: v.slide, scrape: v.scrape,
      tunnel: !!zone.tunnel, engine: this.carDef.engine, boost: v.boost, nitro: v.nitroActive,
    });
    // the horn bought in Customise (parts.js), and the siren while it is on (L): both heard by the
    // players near by (online.js). Neither moves traffic (the Roblox version's D-087): only the honk below does.
    const fit = this.runFit || {};
    a.horn(this.input.horn, fit.horn);
    a.wail('mine', this.sirenOn && !this.paused ? fit.siren : null);
    if (this.player.fitted && this.player.fitted.dress) this.player.fitted.dress.wailing = !!this.sirenOn;
    // A honk moves the car ahead in the player's lane over (free roam on the highway only).
    if (this.input.horn && !this.hornWas && !this.venue.track && !this.race.active) this.traffic.honk(v);
    this.hornWas = this.input.horn;
  }

  onWall(e) {
    const v = this.vehicle;
    const hard = e.intensity > 6;
    this.audio.play(hard ? 'crash' : 'bump', { intensity: Math.min(1, e.intensity / 18) });
    this.rig.shake(Math.min(0.9, e.intensity * 0.05));
    if (e.intensity > 3) {
      // (the dent and any parts lost come from the crash damage now: vehicle.js crash(), cars.js syncDamage)
      const at = this.venue.track ? this.pose : v;
      this.effects.impact(at.x, at.y, at.z, at.vx, at.vz, e.intensity, this.player.paint.color);
    }
    if (hard) { this.scoring.crash(); this.heatMode.onCrash(e.intensity); }
  }

  // The player's car after a crash (GHOST): it blinks (shown for `GHOST.duty` of each flash) while
  // it passes through the other cars. Only its meshes blink: hiding the car's group would take its
  // headlamp (a SpotLight) out of the scene, which changes the light count every lit shader is
  // built for and recompiled about 40 programs at once (a stall of 0.5 to 1.5 s, 2026-11-22).
  // Blinking, not see-through, for the same reason: a transparent paint rebuilds its shaders.
  // A Hardcore rival passing through traffic (race.js ghostT) blinks the same way.
  ghostLook(on, t, car = this.player, hidden = this.ghostHidden || (this.ghostHidden = [])) {
    const show = !car || !on || (t * GHOST.flashHz) % 1 < GHOST.duty;
    if (show) { for (const o of hidden) o.visible = true; hidden.length = 0; return; }       // only what the blink hid
    if (hidden.length) return;
    car.group.traverse((o) => { if ((o.isMesh || o.isPoints || o.isLine) && o.visible) { o.visible = false; hidden.push(o); } });
  }

  // ---- hard crashes (crash.js): the car out of the driver's hands

  // After each physics step on the road: a crash begins, or ends.
  crashStep(dt, hit) {
    const now = this.crash.after(dt, hit);
    if (!now) return;
    if (now === 'thrown') {
      this.scoring.crash();                    // (the blow has ended the streak already, as a rule)
      this.ghostT = 0; this.ghostLook(false);  // it meets what is in its way
      this.crashLift = 0;
      this.radio.duck(0.65, 1.2);
      return;
    }
    if (now === 'over') this.wreckOver();
    this.ghostT = GHOST.seconds;               // a ghost for a moment, so one crash does not chain into the next
  }

  // It came to rest off its wheels, or took too long: back on the road where it is, in its lane,
  // with what it has left of its speed.
  wreckOver() {
    const v = this.vehicle, w = this.world, nitro = v.nitro;
    const speed = Math.max(0, Math.min(CRASH.most, v.alongSpeed()));
    let lane = Math.round(v.lat / w.laneWidth + (w.laneCount - 1) / 2);
    lane = Math.max(0, Math.min(w.laneCount - 1, lane));
    for (let i = 0; i < w.laneCount && w.laneClosed(lane, v.z); i++) lane = (lane + 1) % w.laneCount;
    v.reset(v.z, lane, speed);
    v.nitro = nitro;
    if (this.heatMode.net) this.heatMode.net.allowMove();
    this.rig.reset();
  }

  // Where a point of the thrown car is (px, py, pz: in its own frame), and the road under it.
  wreckPoint(b, px, py, pz) {
    const v = this.vehicle, track = this.venue.track, at = track ? this.placePose(this.pose, v) : v;
    const h = track ? at.trackHeading || 0 : this.world.heading(v.z), s = Math.sin(h), c = Math.cos(h), r = b.r;
    const x = r[0] * px + r[1] * py + r[2] * pz, z = r[6] * px + r[7] * py + r[8] * pz;
    const o = this.wreckAt || (this.wreckAt = {});
    o.x = at.x + c * x + s * z; o.z = at.z - s * x + c * z;
    o.y = at.y + Math.max(0, b.y + r[3] * px + r[4] * py + r[5] * pz - 0.3);
    o.vx = at.vx; o.vz = at.vz;
    return o;
  }

  // A part of it strikes the road or a wall: the noise, the sparks and the dust, by how hard (k 0..1).
  wreckFelt(hit, b, k) {
    if (this.clock - (this.wreckNoise || -9) > 0.12) {
      this.wreckNoise = this.clock;
      this.audio.play(hit.speed > 5 && !hit.wheel ? 'crash' : 'bump', { intensity: 0.2 + 0.8 * k });
    }
    if (hit.wheel && k < 0.25) return;         // a landing on the wheels throws nothing up
    const p = this.wreckPoint(b, hit.px, hit.py, hit.pz);
    this.effects.impact(p.x, p.y, p.z, p.vx, p.vz, 3 + 18 * k, this.player.paint.color);
  }

  // It slides along on its roof or its side: sparks from under it.
  wreckSlide(b) {
    const d = this.vehicle, p = this.wreckPoint(b, (Math.random() - 0.5) * d.width, 0, (Math.random() - 0.5) * d.length);
    this.effects.swipe(p.x, this.vehicle.y - 0.3, p.z, p.vx, p.vz);
  }

  // A thrown car of the traffic lands, or takes another with it: heard and seen if it is near.
  wreckHeard(c, k) {
    const w = this.world, off = Math.abs(c.z - this.vehicle.z);
    if (off > 110 || this.venue.track) return;
    const near = 1 - off / 110;
    if (k * near > 0.06 && this.clock - (this.wreckNoise || -9) > 0.12) {
      this.wreckNoise = this.clock;
      this.audio.play(k > 0.3 ? 'crash' : 'bump', { intensity: k * near });
    }
    if (k > 0.12) this.effects.impact(w.centerX(c.z) + c.lat, w.height(c.z), c.z, Math.sin(w.heading(c.z)) * c.v, Math.cos(w.heading(c.z)) * c.v, 3 + 12 * k, null);
  }

  // What the camera follows meanwhile: where the car goes, not which way it happens to point.
  crashPose(pose, dt) {
    const p = this.crashSeen || (this.crashSeen = { vf: 0, yawRate: 0, accelLong: 0, accelLat: 0 }), t = this.vehicle.tumble;
    this.crashLift = (this.crashLift || 0) + (Math.max(0, t.up) * 0.6 - (this.crashLift || 0)) * Math.min(1, 5 * dt);
    p.x = pose.x; p.y = pose.y + this.crashLift; p.z = pose.z; p.lat = pose.lat;
    p.vx = pose.vx; p.vz = pose.vz; p.speed = pose.speed;
    p.yaw = (this.venue.track ? pose.trackHeading || 0 : this.world.heading(this.vehicle.z)) + this.crash.view;
    return p;
  }

  onHit(hit) {
    const v = this.vehicle;
    // A police car (police.js collide, which moves the cars but knows nothing of damage):
    // both take crash damage from their delta-v, by traffic.js's rules (Vehicle.crashContact).
    if (hit.unit && hit.fault === 'police') this.crash.forgive();      // a police car that runs into you costs you nothing: it throws nobody
    if (hit.unit && hit.car && hit.car.crashContact) {
      const c = hit.car, mp = v.stats.mass, mc = c.stats.mass;
      const dlat = c.lat - v.lat, dir = hit.dz >= 0 ? 1 : -1;
      if (hit.kind === 'end' && hit.intensity > 0.5) {
        const dvP = hit.intensity * 1.12 * mc / (mp + mc), dvC = hit.intensity * 1.12 * mp / (mp + mc);
        v.crashContact('end', hit.dz, dlat, c.halfLength(), c.halfWidth(), -dir * dvP, 0);
        c.crashContact('end', -hit.dz, -dlat, v.halfLength(), v.halfWidth(), dir * dvC, 0);
      } else if (hit.kind === 'side') {
        const closing = Math.max(0, hit.intensity - Math.abs(v.alongSpeed() - c.alongSpeed()) * 0.06) / 1.6;
        const sd = dlat >= 0 ? 1 : -1;
        if (closing > 0.5) {
          v.crashContact('side', hit.dz, dlat, c.halfLength(), c.halfWidth(), 0, -sd * closing * 1.3 * mc / (mp + mc));
          c.crashContact('side', -hit.dz, -dlat, v.halfLength(), v.halfWidth(), 0, sd * closing * 1.3 * mp / (mp + mc));
        }
      }
    }
    // where the two cars met, in the world (the oval drives in track space: its pose)
    const at = this.venue.track ? this.pose : v;
    const hx = this.venue.track ? at.x : (v.x + this.world.centerX(hit.car.z) + hit.car.lat) / 2, hz = this.venue.track ? at.z : (v.z + hit.car.z) / 2;
    // Thrown already (crash.js): it bounces off whatever it meets. One crash costs once.
    if (this.crash.thrown) {
      if (this.clock - this.lastHitAt < 0.3) return;
      this.lastHitAt = this.clock;
      this.audio.play(hit.intensity > 5 ? 'crash' : 'bump', { intensity: Math.min(1, hit.intensity / 22) });
      this.effects.impact(hx, at.y, hz, at.vx, at.vz, hit.intensity, this.player.paint.color);
      return;
    }
    // Flank against flank is a swipe, not a crash: the cars are shoved apart, paint
    // is traded, and the streak goes on. Only an end-on hit (the player's nose or
    // tail into a car's tail or nose) ends it.
    if (hit.kind === 'side') {
      if (this.clock - (this.lastSwipeAt || -9) < 0.25) return;
      this.lastSwipeAt = this.clock;
      const k = Math.min(1, hit.intensity / 14);
      this.audio.play('bump', { intensity: 0.35 + 0.5 * k });
      this.rig.shake(0.12 + k * 0.25);
      this.effects.swipe(hx, at.y, hz, at.vx, at.vz);      // (the scuff itself: the crash damage, cars.js syncDamage)
      return;
    }
    // The feedback fires once per collision, not every step it lasts.
    this.scoring.crash();
    this.heatMode.onCrash(hit.intensity);          // hot cash dropped (heat modes; once per collision)
    if (hit.intensity >= GHOST.minHit && !(this.ghostT > 0)) this.ghostT = GHOST.seconds;     // a ghost for a moment: no chain of crashes
    if (this.clock - this.lastHitAt < 0.3 && hit.intensity < 6) return;
    this.lastHitAt = this.clock;
    const k = Math.min(1, hit.intensity / 22);
    if (hit.intensity > 8) this.radio.duck(0.6, 0.5);
    this.lensKick = Math.max(this.lensKick || 0, 0.25 + k * 0.6);     // brief and slight: a long, strong split reads as a cheap filter
    this.audio.play(hit.intensity > 5 ? 'crash' : 'bump', { intensity: k });
    this.rig.shake(0.25 + k * 0.7);
    // (the dents and the parts lost: the crash damage, vehicle.js crash() and cars.js syncDamage)
    this.effects.impact(hx, at.y, hz, at.vx, at.vz, hit.intensity, this.player.paint.color);
  }
}

// Probe on a throwaway canvas: a context made on the real one would lock in
// its attributes before the renderer asks for its own.
const probe = document.createElement('canvas');
if (!probe.getContext('webgl2') && !probe.getContext('webgl')) {
  fail('Highway Swerve needs WebGL, and this browser has it turned off. Try another browser or turn on hardware acceleration.');
} else {
  // The account's save first (cloud.js; a few seconds at most), then the game reads it.
  (LOCAL_DEV ? Promise.resolve() : pullSave(SAVE_KEY)).then(() => {
    const game = new Game();
    window.highwaySwerve = game;
    return game.start();
  }).catch((err) => {
    console.error(err);
    fail('Highway Swerve could not start: ' + (err && err.message ? err.message : err));
  });
}
