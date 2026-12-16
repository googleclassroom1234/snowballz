// The nearest driver ahead and the nearest behind, on two small green road signs (the Roblox version's,
// Hud.luau: "small green highway signs for the nearest driver ahead (top) and behind (bottom)"). Ahead:
// top centre, the streak below it; behind: bottom centre. On the highway: the other players and the AI
// drivers, and behind also the police (blue) and a hunter (purple), whom the camera cannot see. In a
// race: the rivals. Not in the car park or a time trial. main.js nearest() says who; css/near.css.
//
//   new Near(root, { units: () => 'kmh' | 'mph' })
//   show(ahead, behind)     each { name, gap (m), kind: '' | 'police' | 'hunt' } or null; cheap each frame
export const NEAR = {
  range: 3000,                 // m: nobody further than this is shown
  every: 0.2,                  // s between two looks (main.js)
};

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

// As the Roblox version says a distance: metres to 1 km, then km; or feet to a tenth of a mile, then miles.
export function distanceText(m, metric) {
  if (metric) return m < 1000 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(1)} km`;
  const mi = m / 1609.344;
  return mi < 0.1 ? `${Math.round(m * 3.28084 / 10) * 10} ft` : `${mi.toFixed(1)} mi`;
}

// The nearest ahead and behind of a list of { name, z, kind, back } (back: counted behind only).
export function nearestOf(list, z, range = NEAR.range) {
  let ahead = null, behind = null;
  for (const c of list) {
    const gap = c.z - z;
    if (gap >= 0) { if (!c.back && gap < range && (!ahead || gap < ahead.gap)) ahead = { name: c.name, gap, kind: c.kind || '' }; }
    else if (-gap < range && (!behind || -gap < behind.gap)) behind = { name: c.name, gap: -gap, kind: c.kind || '' };
  }
  return [ahead, behind];
}

export class Near {
  constructor(root, { units }) {
    this.root = root; this.units = units;
    this.signs = ['ahead', 'behind'].map((side) => {
      const el = document.createElement('div');
      el.className = `hs-near hs-near--${side}`;
      el.setAttribute('aria-hidden', 'true');
      root.appendChild(el);
      return { side, el, key: '' };
    });
  }

  show(ahead, behind) {
    const metric = this.units() === 'kmh';
    [ahead, behind].forEach((o, i) => {
      const s = this.signs[i], d = o ? distanceText(o.gap, metric) : '';
      const key = o ? `${o.name}|${d}|${o.kind}` : '';
      if (key === s.key) return;
      s.key = key;
      if (o) s.el.innerHTML = `<i>${i ? '▼' : '▲'}</i><b>${esc(o.name)}</b><span>${d}</span>`;
      s.el.className = `hs-near hs-near--${s.side}${o ? ' hs-near--on' : ''}${o && o.kind ? ' hs-near--' + o.kind : ''}`;
      this.root.classList.toggle(`hs-hud--${s.side}`, !!o);
    });
  }
}
