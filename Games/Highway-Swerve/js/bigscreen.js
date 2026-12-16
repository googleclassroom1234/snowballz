// The car park's big screen (2026-12-11; the Roblox version's, LotView.luau and BoardView.luau): a
// screen on the wall straight out from the garage. It shows, in turn, who is in the car park (ten
// names) and four of this week's leaderboards, PAGE seconds each, with the player's own place. While
// there are open public lobbies (the server's `ads`, docs/lobbies-plan.md), the first page lists them
// instead of who is here: the host, the event and how full it is, and how to join (K).
//
// No three.js here: screenPage and screenContent decide what it says (tested), drawScreen paints that
// into a 2D canvas. lotview.js owns the canvas, its texture and the mesh, and redraws only when what
// it says has changed (screenKey), so the screen costs nothing on the frames between.
import { formatValue } from './boards.js';
import { RACES } from './data.js';
import { trialRoute } from './tracks.js';

export const SCREEN = { names: 10, ads: 5, page: 9, w: 1536, h: 448 };
// Roblox's four boards (streak@week, haul@week, speed@week, distance@week), by the browser boards' ids
// (lbapi.js BOARDS): the same four, one for one. Roblox's "Miles driven" is the browser's Distance
// board, titled by the player's units.
export const SCREEN_BOARDS = [
  { id: 'streak', title: 'Best streak' },
  { id: 'heat-bank', title: 'Heat Run haul' },
  { id: 'top-speed', title: 'Top speed' },
  { id: 'distance', title: 'Miles driven', metric: 'Distance driven' },
];

// Which page is up t seconds in: 0 who is here (or the open lobbies), then each board.
export function screenPage(t) {
  return Math.floor(Math.max(0, t) / SCREEN.page) % (SCREEN_BOARDS.length + 1);
}

// A lobby's event by name: a race ('sprint') or a time trial ('tt:' and its route's id).
export function adEvent(ev) {
  const s = String(ev || '');
  if (s.startsWith('tt:')) { const r = trialRoute(s.slice(3)); return r ? r.name : 'Time trial'; }
  return (RACES.find((r) => r.id === s) || { name: 'Race' }).name;
}

// What the screen says. page: screenPage. ads: the open public lobbies ({ code, name, ev, players,
// seats }), or none. people: names in the car park, the player's own first. answer: the board
// (Leaderboards.board) for a board page, null while it loads, or { error } when it could not be had.
// Returns { title, right, line, rows: [{ rank, name, ev, score, me }], board, ads }.
export function screenContent({ page = 0, ads = null, people = [], answer = null, units = 'mph' } = {}) {
  const N = SCREEN.names;
  const b = page > 0 ? SCREEN_BOARDS[page - 1] : null;
  if (b) {
    const rows = answer && !answer.error ? (answer.rows || []).slice(0, N).map((r, i) => ({
      rank: r.rank || i + 1, name: String(r.name || ''), score: formatValue(b.id, r.value, units), me: !!r.me,
    })) : [];
    const me = answer && !answer.error ? answer.me : null;
    const line = !answer ? 'Loading'
      : answer.error ? 'The boards are offline'
      : me && me.rank ? `You are #${me.rank} with ${formatValue(b.id, me.value, units)}`
      : rows.length ? 'Drive to get on it'
      : 'No one yet. Be the first!';
    return { title: units === 'kmh' && b.metric ? b.metric : b.title, right: 'THIS WEEK', line, rows, board: b.id, ads: false };
  }
  if (ads && ads.length) {
    const rows = ads.slice(0, SCREEN.ads).map((a) => ({
      rank: 0, name: String(a.name || 'Someone'), ev: adEvent(a.ev), score: `${Math.max(0, a.players | 0)}/${Math.max(0, a.seats | 0)}`, me: false,
    }));
    return { title: 'Open lobbies', right: String(ads.length), line: 'Press K to join', rows, board: null, ads: true };
  }
  const rows = [];
  for (let i = 0; i < Math.min(N, people.length); i++) {
    const more = i === N - 1 && people.length > N;
    rows.push({ rank: 0, name: more ? `and ${people.length - N + 1} more` : String(people[i] || ''), score: '', me: false });
  }
  return { title: 'Car meet', right: '', line: 'Take the ramp to the highway. Races are in the menu', rows, board: null, ads: false };
}

// The same content gives the same key: the screen is drawn again only when this changes.
export const screenKey = (c) => JSON.stringify(c);

const FONT = (px, w = 600) => `italic ${w} ${px}px "HS Barlow Condensed", "Arial Narrow", sans-serif`;
const AMBER = '#ffb52e', MINT = '#4ff0a8', GOLD = ['#ffd21f', '#cfd8e2', '#d08a4f'];

// Paint content (screenContent) into g, a 2D context SCREEN.w x SCREEN.h: a dark panel with a fine
// pixel grid, the title and its right-hand figure in amber, a line under them, then two columns of
// five names (and scores); the open lobbies in one column of five: host, event, players of seats.
export function drawScreen(g, c) {
  const W = SCREEN.w, H = SCREEN.h;
  g.fillStyle = '#05070a'; g.fillRect(0, 0, W, H);
  const grad = g.createLinearGradient(0, 0, 0, H);
  grad.addColorStop(0, 'rgba(40,70,110,0.22)'); grad.addColorStop(1, 'rgba(10,16,24,0)');
  g.fillStyle = grad; g.fillRect(0, 0, W, H);
  g.textBaseline = 'alphabetic';
  g.textAlign = 'left'; g.fillStyle = AMBER; g.font = FONT(84);
  g.fillText(c.title.toUpperCase(), 44, 96, W * 0.66);
  if (c.right) { g.textAlign = 'right'; g.font = FONT(c.board ? 54 : 96); g.fillText(c.right, W - 44, c.board ? 88 : 98); }
  if (c.ads) {
    // one wide column: the host's name, the event, how full it is
    const x0 = 44, x1 = W - 44;
    c.rows.forEach((r, i) => {
      const y = 226 + i * 50;
      g.textAlign = 'left'; g.font = FONT(38, 500); g.fillStyle = '#ffffff'; g.fillText(r.name, x0, y, 560);
      g.fillStyle = AMBER; g.font = FONT(38); g.fillText(r.ev, x0 + 620, y, 560);
      g.textAlign = 'right'; g.fillStyle = MINT; g.fillText(r.score, x1, y, 160);
    });
  }
  g.textAlign = 'left'; g.font = FONT(40, 500); g.fillStyle = 'rgba(255,214,140,0.92)';
  g.fillText(c.line, 46, 150, W - 92);
  g.fillStyle = 'rgba(255,181,46,0.35)'; g.fillRect(44, 172, W - 88, 3);
  const colW = (W - 88 - 40) / 2;
  if (!c.ads) c.rows.forEach((r, i) => {
    const col = Math.floor(i / 5), row = i % 5, x = 44 + col * (colW + 40), y = 226 + row * 50;
    if (r.me) { g.fillStyle = 'rgba(79,240,168,0.16)'; g.fillRect(x - 10, y - 38, colW + 20, 48); }
    let nx = x;
    if (r.rank) {
      g.textAlign = 'left'; g.font = FONT(38); g.fillStyle = GOLD[r.rank - 1] || 'rgba(255,255,255,0.6)';
      g.fillText(String(r.rank), x, y, 64); nx = x + 72;
    }
    g.font = FONT(38, 500); g.fillStyle = r.me ? MINT : '#ffffff';
    g.fillText(r.name, nx, y, colW - (nx - x) - (r.score ? 200 : 0));
    if (r.score) { g.textAlign = 'right'; g.font = FONT(38); g.fillStyle = r.me ? MINT : AMBER; g.fillText(r.score, x + colW, y, 196); }
  });
  // the screen's pixels: a faint grid over it all
  g.fillStyle = 'rgba(0,0,0,0.28)';
  for (let y = 0; y < H; y += 4) g.fillRect(0, y, W, 1);
}
