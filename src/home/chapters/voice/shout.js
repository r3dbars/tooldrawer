// A giant word, fitted to the space it comes out into. A short word gets enormous and a long one stays smaller.
// It is measured by its ink, because the small gaps a font leaves around its letters are 20px wide at this size.
import { clamp } from '../../engine/ease.js';

const TRACK = -.055, LINE = .81; // letter spacing and line height, in em. The same as in style.css.
const MIDDLE = .2937;            // how far a baseline lies below the line its word is centred on. Also in style.css.
const APART = .014;              // no two letters come closer than this, or an r and a t melt into one
const pen = document.createElement('canvas').getContext('2d');

export const makeShout = el => {
  const type = el.firstElementChild, parts = [...type.children].map(part => [...part.children].map(i => ({ i, letter: i.textContent, grow: +i.style.getPropertyValue('--g') })));

  // Where the ink ends to the right, at the top and at the bottom, in em. Counted from the left, where every line starts with its ink and not with the gap before it,
  // and from the line the word is centred on. In a `cone` every letter is bigger than the last. In a `stack` the last word has a line of its own.
  const layOut = (weight, cone, stack) => {
    const ink = { stack, right: 0, top: Infinity, bottom: -Infinity, gaps: [] }; let x = 0, edge; pen.font = `${weight} 200px Inter`;
    parts.forEach((part, n) => {
      const line = stack ? (n - (parts.length - 1) / 2) * LINE : 0; if (stack) x = 0;
      for (const { i, letter, grow } of part) {
        const g = cone ? grow : 1, m = pen.measureText(letter), em = v => v / 200 * g, early = em(m.actualBoundingBoxLeft), base = line + MIDDLE * g; // `early`: how far its ink sticks out to the left
        const gap = x ? Math.max(0, edge + APART * g - x + early) : early; x += gap; edge = x + em(m.actualBoundingBoxRight); ink.gaps.push([i, gap / g]);
        ink.right = Math.max(ink.right, edge); ink.top = Math.min(ink.top, base - em(m.actualBoundingBoxAscent)); ink.bottom = Math.max(ink.bottom, base + em(m.actualBoundingBoxDescent));
        x += em(m.width) + TRACK * g;
      }
    });
    return ink;
  };

  const me = {
    el, space: null, weight: 0, x: 0, y: 0, w: 0, h: 0, // where its ink is, in px of the chapter
    // Fills the space between x and right, top and bottom. If the space has a `middle` the word is a cone around that line, and only leaves the line when there is
    // no room for it above or below. Without one it hangs from the top, on two lines if that lets it be bigger. It will grow out of `mouth`.
    fit(space, weight) {
      if (me.space === space && me.weight === weight) return; me.space = space; me.weight = weight;
      const { x, right, top, bottom, middle, mouth } = space, cone = middle !== undefined, sizeOf = i => Math.min((right - x) / i.right, (bottom - top) / (i.bottom - i.top));
      const one = layOut(weight, cone, false), two = !cone && parts.length > 1 ? layOut(weight, false, true) : one, ink = sizeOf(two) > sizeOf(one) ? two : one;
      const size = sizeOf(ink), highest = top - ink.top * size, line = cone ? clamp(middle, highest, bottom - ink.bottom * size) : highest;
      Object.assign(me, { x, y: line + ink.top * size, w: ink.right * size, h: (ink.bottom - ink.top) * size });
      type.classList.toggle('stack', ink.stack); for (const [i, gap] of ink.gaps) i.style.marginLeft = gap ? gap.toFixed(4) + 'em' : '';
      Object.assign(type.style, { fontWeight: weight, fontSize: size.toFixed(2) + 'px', left: x.toFixed(2) + 'px', top: line.toFixed(2) + 'px', transformOrigin: `${(mouth.x - x).toFixed(2)}px ${(mouth.y - line).toFixed(2)}px` });
    },
    move(css) { if (me.css !== css) { me.css = css; type.style.transform = css; } },
  };
  return me;
};
