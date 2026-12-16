// An open lobby that can be joined now (docs/lobbies-plan.md, 2026-12-14; first the race being called,
// the Roblox version's Calls.luau): a small blue services sign says which event, whose lobby and how
// many are in it, on the road and in the garage. K, or a click on the sign, joins it. main.js says when
// it shows and what it says (callView), and does what a press asks (pressCall); css/calls.css.
//
//   new Calls(parent, before, { onPress })    onPress(): the sign was clicked (K comes through main.js)
//   show(view)                        view: what callView returns, or null; cheap each frame
import { eventName } from './lobby.js';

export const CALLS = {
  every: 4,                    // s between two looks at the server's health check from the garage
};

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

// The lobby to offer of the public ones (the server's list: [{ code, name, ev, players, seats, race }]):
// the first with a seat and no race going on, or null.
export function pickAd(ads) { return (Array.isArray(ads) ? ads : []).find((a) => a && !a.race && a.players < a.seats) || null; }

// Where the sign may show, and what it says. ad: a public lobby (pickAd); where: 'road' | 'garage' |
// 'busy'; hot: hot cash carried (on the road); on: Race invites. Returns { where, title, about, button } or null.
export function callView(ad, { where = 'busy', hot = 0, on = true } = {}) {
  if (!ad || where === 'busy' || !on || (where === 'road' && hot >= 1)) return null;
  if (ad.race || ad.players >= ad.seats) return null;
  return { where, title: `${eventName(ad.ev)} lobby`, about: `${ad.name} · ${ad.players} of ${ad.seats}`, button: 'Join', code: ad.code };
}

export class Calls {
  // (put before `before` in the page: over the HUD and the garage, under the progression screens and menus)
  constructor(parent, before, { onPress }) {
    const el = this.el = document.createElement('button');
    el.type = 'button';
    el.className = 'hs-calls hs-sign';
    el.tabIndex = -1;                                            // (K is the key: a focused button would take Space, the handbrake)
    el.addEventListener('pointerdown', (e) => e.preventDefault());       // and a click leaves the focus where it was
    el.addEventListener('click', (e) => { e.preventDefault(); onPress(); });
    parent.insertBefore(el, before || null);
    this.key = '';
  }

  get shown() { return !!this.key; }

  show(v) {
    const key = v ? `${v.where}|${v.title}|${v.about}|${v.button}` : '';
    if (key === this.key) return;
    const was = this.key;
    this.key = key;
    const el = this.el;
    if (!v) { el.classList.remove('hs-calls--on'); return; }
    el.innerHTML = `<span class="hs-calls__txt"><b>${esc(v.title)}</b><span>${esc(v.about)}</span></span>`
      + `<span class="hs-calls__go">${esc(v.button)}<kbd class="hs-key">K</kbd></span>`;
    el.setAttribute('aria-label', `${v.title}, ${v.about}. ${v.button}: K`);
    el.className = `hs-calls hs-sign hs-calls--on hs-calls--${v.where}${was ? '' : ' hs-calls--new'}`;
  }
}
