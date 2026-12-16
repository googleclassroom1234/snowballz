// The owner's test tools (after the Roblox version's Settings.luau TOOLS): a section at the end of
// Settings with cash, every car, every paint, a car level, a car maxed out, the next daily reward and
// a fresh start. They are there only when the game is served from this machine (localhost or
// 127.0.0.1), whoever is signed in, and never on the site: there the cheats would reach the online
// leaderboards. On those hosts the account sync is off already (main.js LOCAL_DEV), so everything
// here stays in this browser.
import { CARS, PAINTS, UPGRADES, CAR_LEVELS, carLevel, metresFor } from './data.js';
import { KEY as SAVE_KEY } from './save.js';
import { dayKey } from './progress.js';

export const OWNER_HOSTS = ['localhost', '127.0.0.1'];
export function ownerHost(hostname) { return OWNER_HOSTS.includes(String(hostname || '').toLowerCase()); }

// While this is set, main.js does not unlock everything on a local host, so that the owner can play
// as a new player after Start over. "Local unlock back on" clears it.
export const FRESH_KEY = 'hs.dev.fresh';
// The browser's own game records Start over wipes: the save, the time trials' bests and the Heat Run
// stats (heat.js STATS_KEY, trialdata.js STORE_KEY). Nothing on a server is touched.
const WIPE = [SAVE_KEY, 'hs.tt.v1', 'hs.heat.stats.v1'];

export const TOOLS = [
  ['cash', '+ $250,000'],
  ['cars', 'Every car'],
  ['paints', 'Every paint'],
  ['level', '+ 1 level for this car'],
  ['max', 'Max this car'],
  ['day', 'Next daily reward'],
  ['reset', 'Start over'],
];

function storage() { try { return globalThis.localStorage || null; } catch { return null; } }
export function isFresh(store = storage()) { try { return !!(store && store.getItem(FRESH_KEY)); } catch { return false; } }

// The tools to show: none off a local host; the extra switch back after Start over.
export function toolsFor(hostname, store = storage()) {
  if (!ownerHost(hostname)) return null;
  return isFresh(store) ? TOOLS.concat([['unlock', 'Local unlock back on']]) : TOOLS.slice();
}

// Runs a tool on the save. Returns { ok, text, reload }: reload asks the page to load again
// (Start over, and the switch back), with nothing more written by this page meanwhile.
export function runTool(id, { save, progress = null, hostname, store = storage() }) {
  if (!ownerHost(hostname) || !save) return { ok: false, text: 'Only on a local host' };
  const d = save.data;
  const car = d.cars[d.carId];
  switch (id) {
    case 'cash': save.addCash(250000); return { ok: true, text: '+ $250,000' };
    case 'cars':
      for (const c of CARS) if (!d.cars[c.id]) save.grantCar(c.id);
      return { ok: true, text: 'Every car is in the garage' };
    case 'paints':
      for (const p of PAINTS) d.paints[p.id] = true;
      save.write();
      return { ok: true, text: 'Every paint is yours' };
    case 'level': {
      if (!car) return { ok: false, text: 'No car' };
      const lv = carLevel(car.metres);
      if (lv >= CAR_LEVELS) return { ok: false, text: `Level ${CAR_LEVELS} is the top` };
      car.metres = metresFor(lv + 1);
      save.write();
      return { ok: true, text: `Level ${lv + 1}` };
    }
    case 'max': {
      if (!car) return { ok: false, text: 'No car' };
      car.metres = Math.max(car.metres || 0, metresFor(CAR_LEVELS));
      car.up = car.up || {};
      for (const t of UPGRADES) car.up[t.id] = t.levels.length - 1;
      save.write();
      return { ok: true, text: 'This car is maxed out' };
    }
    case 'day': {
      // as if the last reward had been claimed yesterday: the next day of the track is due now
      const now = progress && progress.now ? progress.now() : new Date();
      d.login = { ...(d.login || {}), last: dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)), claimed: true };
      save.write();
      return { ok: true, text: 'The next daily reward is ready' };
    }
    case 'reset': {
      // This browser's game records only, the settings kept (as the Roblox version's). The page
      // must not write the old save back before it loads again.
      const settings = { ...d.settings };
      save.write = () => {};
      if (store) {
        for (const k of WIPE) { try { store.removeItem(k); } catch { /* storage blocked */ } }
        try {
          store.setItem(FRESH_KEY, '1');
          store.setItem(SAVE_KEY, JSON.stringify({ v: 1, settings }));     // (a fresh save, with them)
        } catch { /* storage blocked */ }
      }
      return { ok: true, text: 'Starting over', reload: true };
    }
    case 'unlock':
      if (store) { try { store.removeItem(FRESH_KEY); } catch { /* storage blocked */ } }
      return { ok: true, text: 'Local unlock is back on', reload: true };
  }
  return { ok: false, text: 'No such tool' };
}
