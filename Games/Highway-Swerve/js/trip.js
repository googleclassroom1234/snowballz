// The daily reward as a road trip (2026-12-11; the Roblox version's Trip.luau, Prizes.luau and
// Rewards.luau): seven highway signs along a road at sunset, one for each day of the login track, each
// with a picture of its prize (assets/ui/prizes, tools/blender/prizes.py), and the player's own car on the
// road under the last one claimed, which drives on to the next sign as the day is claimed.
//
// Only the picture: the rules and the save are progress.js's login() and claimLogin(), unchanged. meta.js
// draws the Daily screen with tripHtml and moves the car; css/meta.css (.hsm-trip) has the look. No DOM
// here, so it can be tested.
import { CRATES } from './data.js';

export const TRIP = { last: 1.4, drive: 1100 };     // how wide the last day's sign is, of the others; ms the car drives

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const num = (n) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

// A reward's picture: cash in four sizes, 2x cash, or its crate.
export function prizeArt(reward) {
  const id = reward.roll ? 'crate-' + reward.roll
    : reward.boost ? 'boost'
    : (reward.cash || 0) < 8000 ? 'cash-1' : reward.cash < 20000 ? 'cash-2' : reward.cash < 35000 ? 'cash-3' : 'cash-4';
  return `assets/ui/prizes/${id}.webp`;
}

// A reward in a word and a few more under it: ['CUSTOM', 'Paint crate'], ['2X CASH', '10 minutes'], ['$5,000', ''].
export function prizeBrief(reward) {
  if (reward.roll) {
    const c = CRATES.find((x) => x.id === reward.roll) || { short: 'Crate', kind: 'car' };
    return [c.short.toUpperCase(), c.kind === 'car' ? 'Car crate' : 'Paint crate'];
  }
  if (reward.boost) return ['2X CASH', '10 minutes'];
  return ['$' + num(reward.cash || 0), ''];
}

// How far across the road a day's sign stands, in the middle of it, as a share of the width; 0 is
// before the first sign (where the car waits on day one).
export function tripAcross(day, days = 7, last = TRIP.last) {
  if (day <= 0) return 0.015;
  if (day < days) return (day - 0.5) / (days - 1 + last);
  return 1 - last / 2 / (days - 1 + last);
}
// A sign's width as a share.
export const tripShare = (day, days = 7, last = TRIP.last) => (day === days ? last : 1) / (days - 1 + last);

// The days the car has reached: the ones claimed (today's too, once it is).
export const tripReached = (login) => (login.canClaim ? login.day - 1 : login.day);

// The sky, hills and town behind the road: drawn once, the same each time (a fixed sequence of numbers).
function backdrop() {
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  let town = '';
  for (let x = 0; x < 1000;) {
    const w = 14 + rnd() * 26, h = 18 + rnd() * (x > 380 && x < 640 ? 70 : 38);
    town += `<rect x="${x.toFixed(1)}" y="${(120 - h).toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}"/>`;
    for (let wy = 120 - h + 5; wy < 116; wy += 7) for (let wx = x + 3; wx < x + w - 4; wx += 6) if (rnd() < 0.22) town += `<rect class="w" x="${wx.toFixed(1)}" y="${wy.toFixed(1)}" width="2.2" height="2.6"/>`;
    x += w + 1 + rnd() * 6;
  }
  return `<svg class="hsm-trip__land" viewBox="0 0 1000 120" preserveAspectRatio="none" aria-hidden="true">
    <path class="h1" d="M0 70 C120 40 210 58 300 46 S470 22 560 44 S760 60 860 38 S960 44 1000 52 V120 H0Z"/>
    <path class="h2" d="M0 92 C90 78 170 86 260 74 S420 70 520 84 S700 70 800 80 S940 74 1000 82 V120 H0Z"/>
    <g class="t">${town}</g></svg>`;
}
let BACK = '';

// The road trip. login: progress.login(). car: the picture of the player's car ({ src, flip }), or null.
// at: the days reached to draw the car at (meta.js passes the day before while it drives on).
export function tripHtml(login, { car = null, at = tripReached(login), reduced = false } = {}) {
  if (!BACK) BACK = backdrop();
  const days = login.rewards.length, got = tripReached(login);
  const signs = login.rewards.map((r, i) => {
    const day = i + 1, done = day <= got, today = login.canClaim && day === login.day, big = day === days;
    const [words, more] = prizeBrief(r.reward);
    const state = done ? 'done' : today ? 'today' : 'later';
    return `<li class="hsm-sign hsm-sign--${state}${big ? ' hsm-sign--big' : ''}" style="--x:${tripAcross(day, days).toFixed(4)};--w:${tripShare(day, days).toFixed(4)}" aria-label="Day ${day}: ${esc(r.text)}${done ? ', collected' : today ? ', today' : ''}">
      <i class="hsm-sign__post" aria-hidden="true"></i><i class="hsm-sign__post hsm-sign__post--r" aria-hidden="true"></i>
      <div class="hsm-sign__board">
        <span class="hsm-sign__tab">${today ? 'Today' : 'Day ' + day}</span>
        <div class="hsm-sign__face">
          <img class="hsm-sign__art" src="${prizeArt(r.reward)}" alt="" decoding="async" draggable="false">
          <b class="hsm-sign__words">${esc(words)}</b>${more ? `<small class="hsm-sign__more">${esc(more)}</small>` : ''}
          ${done ? '<i class="hsm-sign__tick" aria-hidden="true"><svg viewBox="0 0 20 20"><path d="m4.5 10.5 3.6 3.6 7.4-8" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg></i>' : ''}
        </div>
      </div>
    </li>`;
  }).join('');
  const carEl = car && car.src
    ? `<img class="hsm-trip__car${car.flip ? ' hsm-trip__car--flip' : ''}" src="${car.src}" alt="" draggable="false">`
    : '<i class="hsm-trip__car hsm-trip__car--none"></i>';
  return `<div class="hsm-trip${reduced ? ' hsm-trip--still' : ''}" role="img" aria-label="Seven day road trip: day ${Math.max(1, login.day)} of ${days}">
    <div class="hsm-trip__sky" aria-hidden="true"><i class="hsm-trip__sun"></i>${BACK}</div>
    <div class="hsm-trip__road" aria-hidden="true"><i class="hsm-trip__rail"></i><i class="hsm-trip__dash"></i></div>
    <ol class="hsm-trip__signs">${signs}</ol>
    <div class="hsm-trip__lane" style="--x:${tripAcross(at, days).toFixed(4)}">${carEl}</div>
  </div>`;
}
