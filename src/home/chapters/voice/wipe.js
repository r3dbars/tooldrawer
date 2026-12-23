// An edge of dither across the screen. What lies before it is there, what lies behind it is not.
// S.dissolve() thins out a whole element at once. This gives it a direction, so a word can come out of something.
// The pattern never moves, only the edge does, one pixel of the pattern at a time.
const REPEAT = 8, WIDE = 40, TALL = 16; // in pixels of the pattern: how often it repeats, and how deep the edge is when it runs to the right and when it runs down
export const WHOLE = Infinity, NOTHING = -Infinity;

// The stage's own pattern: the order in which the pixels of one repeat get their turn, from 0 to 1.
const pairs = (x, y) => { const v = Math.floor(x) / 2 + Math.floor(y) ** 2 * .75; return v - Math.floor(v); };
const turn = (x, y) => pairs(x / 4, y / 4) / 16 + pairs(x / 2, y / 2) / 4 + pairs(x, y);

// The edge ends somewhere between two repeats of the pattern, so there is one little picture for each of the 8 places.
const picture = (place, down, depth, dot) => {
  const c = document.createElement('canvas'), pen = c.getContext('2d', { willReadFrequently: true }), long = depth + REPEAT; // kept off the graphics chip, or reading 8 of them back takes 40 ms
  c.width = (down ? REPEAT : long) * dot; c.height = (down ? long : REPEAT) * dot;
  for (let along = 0; along < long; along++) for (let across = 0; across < REPEAT; across++) {
    const x = down ? across : along, y = down ? along : across; if (turn(x, y) < (depth + place - along) / depth) pen.fillRect(x * dot, y * dot, dot, dot);
  }
  const image = new Image(); image.src = c.toDataURL(); return { css: `url(${image.src})`, image }; // the image is kept so that it is decoded before it is needed
};

export const makeWipe = () => {
  let pictures = [], made = '', cell = 3, down = false, depth = WIDE;
  return {
    // `size` is one pixel of the pattern in CSS px. The edge looks to the right, or `down`.
    set(size, downwards) {
      const key = `${size} ${downwards} ${devicePixelRatio}`; if (key === made) return; made = key; cell = size; down = downwards; depth = down ? TALL : WIDE;
      const dot = Math.max(1, Math.round(cell * devicePixelRatio)); pictures = Array.from({ length: REPEAT }, (_, i) => picture(i, down, depth, dot));
    },
    // Nothing can be seen from `at` on, in px from the left or the top of the element. Before that the dither gets denser, until everything is there.
    cut(el, at) {
      const tip = Math.floor(at / cell), state = `${tip} ${made}`; if (el.__cut === state) return; el.__cut = state;
      el.style.visibility = at === NOTHING ? 'hidden' : 'visible'; let css = '';
      if (Number.isFinite(at)) {
        const place = ((tip % REPEAT) + REPEAT) % REPEAT, from = (tip - place - depth) * cell, long = (depth + REPEAT) * cell + 'px', short = REPEAT * cell + 'px';
        const layer = (image, at, along, across, repeat) => `${image} ${down ? `0 ${at}px` : `${at}px 0`}/${down ? `${across} ${along}` : `${along} ${across}`} ${repeat}`;
        css = layer(pictures[place].css, from, long, short, down ? 'repeat-x' : 'repeat-y'); if (from > 0) css += ',' + layer('linear-gradient(#000 0 0)', 0, from + 'px', '100%', 'no-repeat');
      }
      el.style.webkitMask = css; el.style.mask = css;
    },
  };
};
