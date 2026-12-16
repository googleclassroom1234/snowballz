// Paint chips: the round swatch the crates and the Customise screen show for a
// paint. A still paint is its colour with a sheen by finish (meta.css .hsm-fin--*);
// an animated one (data.js `pat`) moves as it does on the car (ui.css .hsx), with
// its colours in --sw, --sw2 and --sw3. No DOM: returns markup.
import { PAINTS } from './data.js';

const byId = new Map(PAINTS.map((p) => [p.id, p]));

export const ANIM_NAMES = { colour: 'Animated colour', design: 'Animated design' };

// The paint for an id, or null.
export function paintById(id) { return byId.get(id) || null; }

// class and style attributes for a chip of paint `p` (a PAINTS entry or an id).
export function chipAttrs(p, extra = '') {
  if (typeof p === 'string') p = byId.get(p);
  if (!p) return `class="hsm-sw ${extra}"`;
  if (p.pat) {
    return `class="hsm-sw hsx hsx--${p.swa || 'pan'} hsx--${p.id} ${extra}" style="--sw:${p.hex};--sw2:${p.c2 || p.hex};--sw3:${p.c3 || p.c2 || p.hex}"`;
  }
  return `class="hsm-sw hsm-fin--${p.finish || 'gloss'} ${extra}" style="--sw:${p.hex}"`;
}

// What kind of paint it is, in words: 'Pearl paint', 'Animated design'.
export function paintKind(p) {
  if (typeof p === 'string') p = byId.get(p);
  if (!p) return 'Paint';
  if (p.anim) return ANIM_NAMES[p.anim] || 'Animated paint';
  return (p.finish || 'gloss').replace(/^./, (x) => x.toUpperCase()) + ' paint';
}
