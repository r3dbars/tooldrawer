// Where the point of the pencil is and how the pencil leans there. The scroll and the clock write the page letter by letter, the recording writes it word by
// word, and both come through here.
import { clamp, easeInOut, easeOut, hump, mix, smooth, span } from '../../engine/ease.js';

// The way is measured in letters, and a letter is half as wide as the type is high. Swinging back to the start of a row takes as long as writing this many,
// or fewer where a line only wraps, and so does lying down after the last word.
const SWING = 9, WRAP = 5, LIE = 22;
// While somebody talks, the shortest time to swing back and to write a word, in seconds.
const HOP = .24, WORD = .1;
// Here it waits for somebody to scroll: in the middle of a word, so that there is type on its left, sound on its right, and one word that is half of each.
const WAIT = { line: 1, word: 3 };

export const makeRoute = (page, hand) => {
  // The answer, always the same object. x and y are the point in px, `lean` is the angle and `size` is px for one unit of the pencil. `row` and `cut` say how
  // far the page is written. `away` is 1 when it has left the page and lies at home.
  const at = {}, put = (row, cut, x, y, lean, size, away) => Object.assign(at, { row, cut, x, y, lean, size, away });
  const write = (i, x) => { const r = page.rows[i]; return put(i, x, x, r.base, hand.wrist(r, x, r.base), hand.size, 0); };
  // To the start of row `i`, like the carriage of a typewriter: down first, then across with the point lifted.
  const swing = (i, k) => {
    const { rows, em } = page, a = rows[i - 1], b = rows[i], over = easeInOut(k), x = mix(a.end, b.x, over), y = mix(a.base, b.base, easeOut(k * 1.6)) - em * .85 * hump(k);
    return put(i, 0, x, y, mix(hand.wrist(a, x, y), hand.wrist(b, x, y), over), hand.size, 0);
  };
  // From the last word to its home. First it backs off downwards and round the lines above, so that it stays clear of what it has written, and it is small before it lies down.
  const lie = t => {
    const { rows, em } = page, { home, size } = hand, r = rows.at(-1), k = smooth(t) ** .7, u = 1 - k, bend = (from, by, to) => u * u * from + 2 * u * k * (from + by) + k * k * to;
    return put(rows.length - 1, r.end, bend(r.end, home.round, home.x), bend(r.base, em * 2.4, home.y), mix(hand.wrist(r, r.end, r.base), home.lean, k * k), size * (home.size / size) ** k, k);
  };

  // While somebody talks, the point is at the start of a word when the word begins, and a word is whole when the next one begins. In between it glides: `v` is how fast it is at each
  // of these moments, in px a second, so it slows down and speeds up with the voice but never jerks. It rests only at the ends of a row.
  const listen = rows => {
    rows.forEach(r => { r.way = [...r.words.map(w => ({ t: w.from, x: w.x })), { t: r.words.at(-1).to, x: r.end }]; });
    rows.forEach(({ way }, i) => {
      // A row that follows without a breath leaves no time to swing back, so the words on both sides give some of theirs, and most of it comes from the new row.
      const n = way.length - 1, next = rows[i + 1]?.way[0], less = next ? Math.max(0, HOP - (next.t - way[n].t)) : 0; way[n].t -= less * .3; if (next) next.t += less * .7;
      for (let j = n - 1; j > 0; j--) way[j].t = Math.min(way[j].t, way[j + 1].t - WORD);
      for (let j = 1; j < n; j++) way[j].t = Math.max(way[j].t, way[j - 1].t + WORD);
      const pace = j => (way[j + 1].x - way[j].x) / (way[j + 1].t - way[j].t); way.forEach((p, j) => { p.v = j && j < n ? 2 / (1 / pace(j - 1) + 1 / pace(j)) : 0; });
    });
  };

  // `wait` is how far it writes by itself, `done` is where the last word ends, and at `all` it lies at home. In letters.
  const route = { wait: 0, done: 0, all: 0 };
  // Call this when the rows are measured. For each row: the letters before it, and how many the way to its start is worth.
  route.measure = () => {
    const { rows, em } = page, letter = em / 2; let n = 0;
    rows.forEach((r, i) => { r.before = n; r.swing = !i ? 0 : r.line === rows[i - 1].line ? WRAP : SWING; n += r.swing + (r.end - r.x) / letter; });
    listen(rows); route.done = n; route.all = n + LIE;
    const is = w => w.i === WAIT.word, row = rows.find(r => r.line === WAIT.line && r.words.some(is)), word = row.words.find(is); route.wait = row.before + row.swing + (mix(word.x, word.right, .5) - row.x) / letter;
  };
  // Where it is when it has come `n` letters far.
  route.at = n => {
    const { rows, em } = page; if (n >= route.done) return lie((n - route.done) / LIE);
    const i = rows.findLastIndex(r => n >= r.before), r = rows[i], k = n - r.before; return k < r.swing ? swing(i, k / r.swing) : write(i, Math.min(r.end, r.x + (k - r.swing) * em / 2));
  };
  // Where it is when the recording has come to second `t`. Between the rows there is just time to swing back.
  route.saying = t => {
    const { rows } = page, i = rows.findLastIndex((r, i) => !i || t >= rows[i - 1].way.at(-1).t), { way } = rows[i]; if (i && t < way[0].t) return swing(i, span(t, rows[i - 1].way.at(-1).t, way[0].t));
    const j = clamp(way.findLastIndex(p => t >= p.t), 0, way.length - 2), a = way[j], b = way[j + 1], long = b.t - a.t, k = span(t, a.t, b.t), u = 1 - k;
    return write(i, u * u * ((1 + 2 * k) * a.x + k * long * a.v) + k * k * ((1 + 2 * u) * b.x - u * long * b.v));
  };
  return route;
};
