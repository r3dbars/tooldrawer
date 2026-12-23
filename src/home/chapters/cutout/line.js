// The headline as a clothes line. It sinks where something hangs on it, and is straight again when that comes off.
// The letters that move are a copy. The sentence itself stays in the page in one piece, unseen, so it can still be searched, copied and read aloud.
const ROUND = .22;                                        // how gently the line bends at its lowest point, as a share of its length on that side

const textsIn = el => {
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), found = [];
  while (walk.nextNode()) found.push(walk.currentNode);
  return found;
};

// The left edge of every letter in a piece of text.
const placesIn = text => [...text.data].flatMap((letter, i) => {
  if (!letter.trim()) return [];
  const r = document.createRange();
  r.setStart(text, i);
  r.setEnd(text, i + 1);
  return r.getBoundingClientRect().left;
});

// Lays the copy exactly over the sentence, with every letter in a box of its own.
const copyOf = h2 => {
  const places = textsIn(h2).flatMap(placesIn), copy = document.createElement('span'), letters = [];
  copy.className = 'copy';
  copy.setAttribute('aria-hidden', 'true');
  copy.append(...[...h2.childNodes].map(n => n.cloneNode(true)));
  for (const text of textsIn(copy)) text.replaceWith(...[...text.data].map(letter => {
    if (!letter.trim()) return letter;
    const box = document.createElement('span');
    box.className = 'letter';
    box.dataset.letter = letter;
    letters.push(box);
    return box;
  }));
  h2.append(copy);
  h2.classList.add('copied');
  // Boxes lose the kerning between letters. This puts it back, in em so that it holds at every size.
  const size = parseFloat(getComputedStyle(h2).fontSize), lefts = letters.map(l => l.getBoundingClientRect().left);
  letters.forEach((l, i) => { l.style.left = ((places[i] - lefts[i]) / size).toFixed(4) + 'em'; });
  return letters;
};

export const makeLine = h2 => {
  const letters = copyOf(h2), low = letters.filter(l => l.closest('.line')), d = letters.at(-2);
  const depth = u => Math.sqrt(1 + ROUND * ROUND) - Math.sqrt(u * u + ROUND * ROUND), steep = u => -u / Math.sqrt(u * u + ROUND * ROUND);
  let was = '';

  // Every pull is { x, down }: something at x pulls the line `down` px. On a phone the sentence has two lines, and only the second one bends.
  const bend = (f, tall, pulls) => {
    pulls = pulls.filter(p => Math.abs(p.down) > .05);
    const now = tall + pulls.map(p => ` ${p.x.toFixed(1)} ${p.down.toFixed(1)}`).join();
    if (now === was) return;
    was = now;
    // The line is tied up a letter beyond its two ends. Every place is read before anything moves, so the browser has to lay out the page only once.
    const on = tall ? low : letters, at = on.map(l => f.box(l).cx), em = f.box(d).h, left = at[0] - em / 2, right = at.at(-1) + em / 2;
    for (const l of letters) {
      const i = on.indexOf(l);
      let y = 0, turn = 0;
      if (i >= 0) for (const { x, down } of pulls) {
        const far = at[i] < x ? x - left : right - x, u = (at[i] - x) / far;
        y += down * depth(u) / depth(0);
        turn += down * steep(u) / depth(0) / far;
      }
      l.style.transform = y || turn ? `translateY(${y.toFixed(2)}px) rotate(${turn.toFixed(4)}rad)` : '';
    }
  };

  // The upper end of the d, the last letter that sticks up: its middle, its top, and half its width. Measured in the font, as shares of the letter's box.
  const tip = f => { const b = f.box(d); return { x: b.x + b.w * .884, y: b.y + b.h * .131, half: b.w * .12 }; };

  return { bend, tip };
};
