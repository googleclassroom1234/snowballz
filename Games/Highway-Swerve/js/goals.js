// The challenges on the driving screen (after the Roblox version's Goals.luau): which three show, in
// what order, and how each is worded. No DOM: hud.js goals() draws the list, main.js feeds it from
// progress.js challenges() twice a second while something has moved.
//
// Today's challenges that are not done come first, then the week's, then the ones already done, so
// the list is never empty while there is anything to show.
import { MPS_TO_MPH, MPS_TO_KMH } from './data.js';

export const GOAL_ROWS = 3;

// A challenge in a word or two, for a narrow line.
export const GOAL_SHORT = {
  distance: 'Drive', nearMiss: 'Near misses', inches: 'Inches', overtake: 'Overtakes', cleanSwitch: 'Lane switches',
  bestMult: 'Best streak', streakCash: 'Streak cash', earned: 'Earned', drift: 'Drift', trapStars: 'Trap stars',
  zoneStars: 'Zone stars', stars: 'Stars', boards: 'Boards', topSpeed: 'Top speed', underTruck: 'Under a semi', raceWin: 'Races won',
};

const num = (n) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const money = (n) => '$' + num(Math.floor(n));

// How far along, in the challenge's own units: "4.2 / 10 km", "x7 / x10", "$3,100 / $8,000".
export function goalCount(metric, value, target, units = 'mph') {
  switch (metric) {
    case 'distance': return `${(Math.floor(value / 100) / 10).toFixed(1)} / ${num(target / 1000)} km`;
    case 'topSpeed': {
      const k = units === 'kmh' ? MPS_TO_KMH : MPS_TO_MPH;
      return `${num(Math.floor(value * k))} / ${num(target * k)} ${units === 'kmh' ? 'km/h' : 'mph'}`;
    }
    case 'bestMult': return `x${Math.floor(value)} / x${target}`;
    case 'streakCash': case 'earned': return `${money(value)} / ${money(target)}`;
    case 'drift': return `${value < 10 ? (Math.floor(value * 10) / 10).toFixed(1) : num(Math.floor(value))} / ${num(target)} s`;
    default: return `${num(Math.floor(value))} / ${num(target)}`;
  }
}

// ch: Progress.challenges(). Returns at most `rows` lines: { id, title, short, count, fraction, done,
// reward, period ('day' | 'week') }; a done one's count is what it paid.
export function goalList(ch, { units = 'mph', rows = GOAL_ROWS } = {}) {
  if (!ch) return [];
  const line = (c, period) => ({
    id: c.id, title: c.title, short: GOAL_SHORT[c.metric] || c.title, period, done: !!c.done,
    fraction: c.done ? 1 : Math.max(0, Math.min(1, c.fraction || 0)),
    count: c.done ? (c.rewardText || 'Done') : goalCount(c.metric, c.value || 0, c.target, units),
    reward: c.rewardText || '',
  });
  const all = (ch.daily || []).map((c) => line(c, 'day')).concat((ch.weekly || []).map((c) => line(c, 'week')));
  return all.filter((x) => !x.done).concat(all.filter((x) => x.done)).slice(0, rows);
}
