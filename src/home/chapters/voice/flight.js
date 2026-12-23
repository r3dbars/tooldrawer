// Shoots the giant words out of the megaphone. The film decides which word should be standing there. How fast it gets there is decided here,
// because a word that comes out slowly was never shouted. If another word is still standing there, the new one shoves it out.
import { back, easeIn, easeOut, mix } from '../../engine/ease.js';
import { NOTHING, WHOLE, makeWipe } from './wipe.js';

const TIME = .24;                          // how long a word is in the air, in seconds
const SMALL = .15, PUNCH = .9, SWELL = .06; // how big it is born, how far it grows past its size before it settles (see back() in ease.js), and how much it still grows on the way out
const FAR = 1.2;                           // it flies a little further than out of sight, because the last bit of the way is slow

// A shout pushes the megaphone back hard, and it takes about a third of a second to come forward again.
const recoil = t => t / .06 * Math.exp(1 - t / .06);

export const makeFlight = shouts => {
  // `come` is how far a word has come out, `gone` how far it has left again, both 0 to 1.
  const wipe = makeWipe(), words = shouts.map(type => ({ type, come: 0, gone: 0 })), away = w => w.come <= 0 || w.gone >= 1;
  const me = { standing: -1, since: 9 }; // the word that should be there, and how long ago the last one was shot, in seconds

  me.clear = () => { me.standing = -1; for (const w of words) w.come = w.gone = 0; };
  // `now`: it is simply there, without flying.
  me.step = (wanted, { now, dt }) => {
    me.since += dt;
    if (wanted !== me.standing) { me.standing = wanted; const w = words[wanted]; w.come = w.gone = 0; me.since = now ? 9 : 0; }
    words.forEach((w, i) => { const here = i === wanted; if (away(w) && !here) return; const by = now ? 1 : dt / TIME; w.come = Math.min(1, w.come + by); if (!here) w.gone = Math.min(1, w.gone + by); });
  };
  me.kick = () => recoil(me.since);
  me.out = i => away(words[i]) ? 0 : words[i].come;

  // `air` is the way out, see poster.js. `sizeOf` lets a word breathe with the voice.
  me.draw = (air, sizeOf) => {
    wipe.set(air.cell, air.down); let front = -Infinity; // how far the word before this one reaches, counted from the megaphone
    for (const w of words) if (away(w)) wipe.cut(w.type.el, NOTHING);
    for (const w of words.filter(w => !away(w)).sort((a, b) => a.come + a.gone - b.come - b.gone)) {
      const { type, come, gone } = w, { space } = type, from = air.down ? space.top : space.x, off = easeOut(gone);
      const size = mix(SMALL, 1, back(come, PUNCH)) * (1 + SWELL * off) * sizeOf(words.indexOf(w)); let way = (easeOut(come) - 1) * air.deep + off * (space.end - from) * FAR;
      if (gone > 0) way = Math.max(way, front + air.gap - from); front = from + way + (air.down ? type.h : type.w) * size; way = Math.round(way);
      type.move(`translate(${air.down ? 0 : way}px,${air.down ? way : 0}px) scale(${size.toFixed(4)})`);
      // An edge of dither runs ahead of a new word. On a tall screen a word that leaves sinks behind one, because there is print under it. A wide window has its own edge.
      const born = come < .42 ? air.start + come / .42 * air.length : WHOLE, sunk = air.down && gone > 0 ? space.end : WHOLE; wipe.cut(type.el, Math.min(born, sunk));
    }
  };
  return me;
};
