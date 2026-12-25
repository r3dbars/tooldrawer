// Turns timed words into rows people can edit as ordinary text, then puts the
// edited text back on the original clock. Pure: nothing here touches the page.

// The recognizer sometimes stretches the last word into a silent tail.
// Only shorten it when the 16 kHz audio has a clear word followed by
// sustained near-silence. Keep supplied timing files out of this path.
export function finishCaption(words, pcm) {
  const last = words.at(-1), rate = 16000;
  if (!last || last.end - last.start < 0.9) return words;
  const start = Math.floor(last.start * rate), end = Math.ceil(last.end * rate);
  if (start < 0 || end > pcm.length) return words;
  let at = end;
  while (at > start && Math.abs(pcm[at - 1]) < 0.0018) at--;
  if (end - at < rate * 0.6 || at - start < rate * 0.18 || at / rate < (words.at(-2)?.end ?? 0)) return words;
  if (!pcm.subarray(start, at).some(sample => Math.abs(sample) >= 0.04)) return words;
  // cueAt keeps the line visible for another 160 ms.
  return [...words.slice(0, -1), { ...last, end: at / rate + 0.04 }];
}

const MAX_ROW = 12, IDEAL_ROW = 8;
const PAUSE = 0.8, LONG_PAUSE = 2;
// An added word needs about this long on screen before it borrows from a neighbour.
const READABLE = 0.12;
// Above this many comparisons, spread the changed part evenly instead of aligning it.
const MAX_CELLS = 100000;

const CLOSE = `["'’”)\\]»]*$`;
const TERMINAL = new RegExp("[.!?…]" + CLOSE);
const TRAILS_OFF = new RegExp("(?:…|\\.{3})" + CLOSE);
const CLAUSE = new RegExp("[,;:–—]" + CLOSE);
const ABBREVIATION = /^["'“‘(]*(?:(?:mr|mrs|ms|dr|prof|sr|jr|st|vs|e\.g|i\.e)|[a-hj-z]|(?:\p{L}\.)+\p{L})\.$/iu;
const JOINER = /^(?:and|but|or|so|because|that|which|who|when|where|while|if|then|than|although|until)$/i;
const LEANS_FORWARD = /^(?:a|an|the|of|to|in|on|at|for|with|from|by|my|your|his|her|its|our|their|and|or|but|is|are|was|were|i)$/i;

function endsSentence(words, i) {
  const { text } = words[i], next = words[i + 1]?.text;
  if (!TERMINAL.test(text) || ABBREVIATION.test(text)) return false;
  return !(next && TRAILS_OFF.test(text) && /^\p{Ll}/u.test(next));
}

// Rows of up to 12 words, in order. Holds the same word objects it was given.
export function captionRows(words) {
  const rows = [];
  for (let first = 0, i = 1; i <= words.length; i++) {
    if (i < words.length && !endsSentence(words, i - 1)) {
      const pause = words[i].start - words[i - 1].end;
      if (pause < PAUSE) continue;
      // A lone "So" or a last word after a breath still belongs to its sentence.
      const alone = i - first < 2 || i + 1 === words.length || endsSentence(words, i) ||
        words[i + 1].start - words[i].end >= PAUSE;
      if (alone && pause < LONG_PAUSE) continue;
    }
    wrap(words.slice(first, i), rows);
    first = i;
  }
  return rows;
}

// Choose every break in a long sentence together, so none strands a word.
function wrap(words, rows) {
  const n = words.length;
  if (n <= MAX_ROW) return void rows.push(words);
  const cost = new Float64Array(n + 1).fill(Infinity), from = new Uint32Array(n + 1);
  cost[0] = 0;
  for (let end = 1; end <= n; end++) {
    let cut = 0;
    if (end < n) {
      const { text } = words[end - 1];
      cut = CLAUSE.test(text) ? 0 : words[end].start - words[end - 1].end >= 0.3 ? 1 : JOINER.test(words[end].text) ? 1.5 : 4;
      if (LEANS_FORWARD.test(text)) cut += 4;
    }
    for (let start = Math.max(0, end - MAX_ROW); start < end; start++) {
      const size = end - start;
      const total = cost[start] + cut + (size - IDEAL_ROW) ** 2 * 0.15 + (size < 3 ? 20 : 0);
      if (total < cost[end]) {
        cost[end] = total;
        from[end] = start;
      }
    }
  }
  const breaks = [];
  for (let end = n; end; end = from[end]) breaks.push(end);
  let start = 0;
  for (const end of breaks.reverse()) {
    rows.push(words.slice(start, end));
    start = end;
  }
}

const split = text => text.replace(/[\u200B\u2060]/g, "").split(/\s+/).filter(Boolean);
const CLOSING = /^[.,!?;:…'"’”)\]»–—-]+$/;

function tokens(text, original) {
  // "word ," is a stray space, not a new spoken word.
  const glue = !original.some(word => CLOSING.test(word.text)), out = [];
  let opening = "";
  for (const piece of split(text)) {
    // Keep overflow as separate timed text instead of dropping punctuation.
    if (opening && opening.length + piece.length > 128) {
      out.push(opening.trimEnd());
      opening = "";
    }
    if (glue && CLOSING.test(piece)) {
      const last = out.at(-1), space = /^[–—-]/.test(piece) ? " " : "";
      if (last === undefined && piece.length <= 128) {
        opening += piece + " ";
        continue;
      }
      if (last !== undefined && last.length + space.length + piece.length <= 128) {
        out[out.length - 1] = last + space + piece;
        continue;
      }
    }
    const word = opening + piece;
    opening = "";
    // Keep each word inside the 128-character limit that saved timing files use.
    if (word.length <= 128) out.push(word);
    else out.push(...word.match(/.{1,64}/gsu));
  }
  if (opening) out.push(opening.trim());
  return out;
}

// Case and punctuation do not change which spoken word this is.
const keyOf = text => text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, "") || text;

function likeness(a, b) {
  if (a === b) return 1;
  const short = Math.min(a.length, b.length);
  let head = 0, tail = 0;
  while (head < short && a[head] === b[head]) head++;
  while (tail < short - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  return (head + tail) / Math.max(a.length, b.length);
}

// How many of the parts ending at `end` spell `whole` when joined, or 0.
function spelled(whole, parts, end) {
  let left = whole.length, count = 0;
  while (left > 0 && count < end && count < 128) {
    const part = parts[end - 1 - count];
    if (part.length > left || !whole.startsWith(part, left - part.length)) return 0;
    left -= part.length;
    count++;
  }
  return left ? 0 : count;
}

// Steps of [old words used, new words used, whether they clearly match].
function align(old, now) {
  const m = old.length, n = now.length, wide = n + 1;
  if (!m || !n || m * n > MAX_CELLS) return [[m, n, false]];
  const cost = new Float64Array((m + 1) * wide).fill(Infinity);
  const back = new Uint8Array(cost.length), across = new Uint8Array(cost.length), sure = new Uint8Array(cost.length);
  cost[0] = 0;
  for (let i = 0; i <= m; i++) for (let j = 0; j <= n; j++) {
    const at = i * wide + j;
    const take = (di, dj, price, match) => {
      const total = cost[at - di * wide - dj] + price;
      if (total >= cost[at] - 1e-9) return;
      cost[at] = total;
      back[at] = di;
      across[at] = dj;
      sure[at] = match;
    };
    if (i && j) {
      const like = likeness(old[i - 1], now[j - 1]);
      take(1, 1, like === 1 ? 0 : 1 - 0.6 * like, like >= 0.5);
      if (like < 1) {
        const parts = spelled(old[i - 1], now, j), whole = spelled(now[j - 1], old, i);
        if (parts > 1) take(1, parts, 0.1, true);
        if (whole > 1) take(whole, 1, 0.1, true);
      }
    }
    if (i) take(1, 0, 0.6, false);
    if (j) take(0, 1, 0.6, false);
  }
  const steps = [];
  for (let i = m, j = n; i || j;) {
    const at = i * wide + j;
    steps.push([back[at], across[at], !!sure[at]]);
    i -= back[at];
    j -= across[at];
  }
  return steps.reverse();
}

// Puts edited text back on the clock of the row it came from. Words that stay,
// or change one for one, keep their exact times. Added words use the silence
// beside them first, then share a neighbour's time. Blank text returns [].
// Pass the row as it was before editing began, not the result of the last key.
export function retimeWords(original, text) {
  if (split(original.map(word => word.text).join(" ")).join(" ") === split(text).join(" ")) {
    return original.map(word => ({ ...word }));
  }
  const now = tokens(text, original);
  if (!now.length) return [];
  const old = original.map(word => keyOf(word.text)), keys = now.map(keyOf);
  let head = 0, tail = 0;
  const short = Math.min(old.length, keys.length);
  while (head < short && old[head] === keys[head]) head++;
  while (tail < short - head && old[old.length - 1 - tail] === keys[keys.length - 1 - tail]) tail++;

  // Old words a..b become new words c..d. `keep` marks one word on its own clock.
  const parts = [];
  let a = 0, c = 0, b = 0, d = 0;
  const add = keep => {
    if (d > c) parts.push({ a, b, c, d, keep });
    a = b;
    c = d;
  };
  const loose = () => {
    if (b - a !== d - c) return add(false);
    for (const end = b; a < end;) { b = a + 1; d = c + 1; add(true); }
  };
  const same = count => { while (count--) { b++; d++; add(true); } };
  same(head);
  for (const [used, made, match] of align(old.slice(head, old.length - tail), keys.slice(head, keys.length - tail))) {
    if (match) loose();
    b += used;
    d += made;
    if (match) add(used === 1 && made === 1);
  }
  loose();
  same(tail);

  const changed = part => !part.keep || now[part.c] !== original[part.a].text;
  const need = part => READABLE * (part.d - part.c);
  // The silence after a part is its to use, unless words were added there.
  const span = (part, after) => {
    const next = original[part.b]?.start ?? Infinity;
    if (part.a === part.b) {
      const start = part.a ? Math.min(original[part.a - 1].end, next) : original[0].start;
      return [start, part.a && next < Infinity ? next : start];
    }
    const { start } = original[part.a], end = Math.min(original[part.b - 1].end, next);
    return [start, end - start < need(part) && next < Infinity && after?.b !== part.b ? next : end];
  };
  const room = (part, after) => { const [start, end] = span(part, after); return end - start; };
  const fits = (part, after) => room(part, after) >= need(part);
  const join = (x, y) => ({ a: x.a, b: y.b, c: x.c, d: y.d, keep: false });

  const done = [];
  for (let i = 0; i < parts.length; i++) {
    let part = parts[i];
    while (!part.keep && part.d - part.c > part.b - part.a && !fits(part, parts[i + 1])) {
      const before = done.at(-1), after = parts[i + 1], later = parts[i + 2];
      if (!before && !after) break;
      const left = before && join(before, part), right = after && join(part, after);
      // Prefer the earlier word, whose own start then stays put, unless only
      // the later one was edited or has the time to spare.
      const leftFits = left && fits(left, after), rightFits = right && fits(right, later);
      const useLeft = !right || left && (leftFits !== rightFits ? leftFits
        : leftFits ? changed(before) || !changed(after) : room(left, after) >= room(right, later));
      if (useLeft) { done.pop(); part = left; }
      else { i++; part = right; }
    }
    done.push(part);
  }

  const out = [];
  for (const [i, part] of done.entries()) {
    if (part.keep) {
      out.push({ ...original[part.a], text: now[part.c] });
      continue;
    }
    const [start, end] = span(part, done[i + 1]);
    let total = 0, spent = 0;
    // Longer words take longer to say. The extra 2 keeps "a" visible.
    for (let k = part.c; k < part.d; k++) total += keys[k].length + 2;
    let at = start;
    for (let k = part.c; k < part.d; k++) {
      spent += keys[k].length + 2;
      const until = k + 1 === part.d ? end : start + (end - start) * (spent / total);
      out.push({ text: now[k], start: at, end: until });
      at = until;
    }
  }
  return out;
}
