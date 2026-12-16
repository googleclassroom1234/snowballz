// The car park's line on the screen (css/lot.css): what to do there. show({ title, text, keys: [[key,
// what it does]] }) or null; cheap enough to call each frame.
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

export class LotLine {
  constructor(root) {
    const el = this.el = document.createElement('div');
    el.className = 'hsl';
    el.setAttribute('role', 'status');
    root.appendChild(el);
    this.key = '';
  }
  show(l) {
    const key = l ? [l.title, l.text, l.keys ? 1 : 0].join('|') : '';
    if (key === this.key) return;
    this.key = key;
    // (it fades out with its words still on it)
    if (l) this.el.innerHTML = (l.title ? `<b>${esc(l.title)}</b>` : '') + `<span>${esc(l.text)}</span>`
      + (l.keys ? `<small>${l.keys.map(([k, w]) => `<kbd>${esc(k)}</kbd> ${esc(w)}`).join('')}</small>` : '');
    this.el.classList.toggle('hsl--on', !!l);
  }
}

// First visits (after the Roblox version's CarPark.enter): how far the player has driven, all told
// (the save's stats.distance, in metres), decides what a drive that starts in the car park says. Under
// 1.5 km, the way out, for as long as the car is in the car park; under 40 km, where it is, for its
// first 6 s; after that the plain reminder, for its first 8 s. From the garage's door the ramp to the
// highway is ahead and to the left (the floor arrows). Races start from the menu (docs/lobbies-plan.md).
export const FIRST_KM = 1500, KNOWN_KM = 40000;
const DRIVE_KEYS = [['W A S D', 'drive'], ['Space', 'handbrake'], ['G', 'garage']];
export function lotHint(metres, t) {
  const m = Number(metres) > 0 ? Number(metres) : 0;
  if (m < FIRST_KM) return { text: 'Follow the arrows to the highway', keys: DRIVE_KEYS, hint: 'first' };
  if (m < KNOWN_KM) return t < 6 ? { text: 'The highway is ahead on the left. Take the ramp to join it', hint: 'known' } : null;
  return t < 8 ? { text: 'Take the ramp to the highway', keys: DRIVE_KEYS } : null;
}
