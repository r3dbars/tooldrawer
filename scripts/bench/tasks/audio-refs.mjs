// Seeded references, synthetic sounds and scorers for the audio tool tasks: Clip, Prove a Quote,
// Bleep, Edit Audio, Find a Sound, Audiobook and Listening Queue. Pure and DOM free, so the
// benchmark page and Node tests load the same file. Every name and place is fictional. Audio is
// synthesized at run time (Kokoro or the generators below); none is stored in Git.
import { rng, alignTokens, wordKey } from "../quality.mjs";
import { errors } from "../metrics.mjs";

const mean = (v) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : null);
const ratio = (a, b) => (b ? a / b : null);

// ---------------------------------------------------------------------------------------------
// Speech built one word at a time (as the Caption fixture is), so every word's span is exact.
// One voice per sentence. A set longer than 24 seconds is heard in overlapping windows and joined,
// as the app joins them (scripts/bench/models.mjs whisperWords).
export const SPEECH_SETS = {
  quotes: {
    seed: 101,
    voices: ["af_heart", "am_michael", "bf_emma", "af_sky"],
    sentences: [
      "The band played until the lights went down",
      "Nobody expected the rain to stop at midnight",
      "Captain Orla Vintry signed the old harbor map",
      "Our first show sold out in nine minutes",
    ],
  },
  private: {
    seed: 103,
    voices: ["af_heart", "am_michael", "bf_emma", "af_sky"],
    sentences: [
      "Please call Nadia Brennick before the meeting",
      "Her door code is four seven two nine",
      "Send the spare keys to Marco Ellis on Friday",
      "The van is parked by the blue gate",
    ],
  },
  edits: {
    seed: 107,
    voices: ["am_michael", "af_heart", "bf_emma"],
    sentences: [
      "We moved the launch the launch to Tuesday",
      "Um the budget still looks fine",
      "Tell the team about the big new office",
    ],
  },
};

// Gaps in seconds before each word: short inside a sentence, long between sentences.
export function speechGaps(seed, sentences) {
  const r = rng(seed);
  return sentences.map((s) => s.split(" ").map((_, i) => (i ? 0.06 + r() * 0.18 : 0.45 + r() * 0.35)));
}

// What the person searches for in Clip and Prove a Quote. The 10 dB tier adds a quote with a
// name the recognizer is likely to mishear and one with a spoken number.
export const QUOTE_QUERIES = {
  clean: ["played until the lights went down", "the rain to stop at midnight", "signed the old harbor map", "our first show sold out"],
  "10dB": ["Orla Vintry signed the old harbor map", "sold out in nine minutes", "the lights went down", "nobody expected the rain"],
};

// Bleep: the names the person types into Find a word, then Mark numbers. The planted words are
// every word of each name and each spoken digit.
export const BLEEP_PLAN = { phrases: ["Nadia Brennick", "Marco Ellis"], numbers: true, planted: ["Nadia", "Brennick", "four", "seven", "two", "nine", "Marco", "Ellis"] };

// Edit Audio: Mark repeats, Suggest fillers and the phrase the person types. Planted removals
// are by sentence and word position: the second "the launch", the filler and "big".
export const EDIT_PLAN = { phrases: ["big"], repeats: true, fillers: true, planted: [[0, 4], [0, 5], [1, 0], [2, 5]] };

// Word indices into a set's flat reference list for the planted words. Positions are
// [sentence, word]; names are matched by text.
export function plantedIndices(set, planted) {
  const flat = set.sentences.flatMap((s, k) => s.split(" ").map((text, i) => ({ text, k, i })));
  return flat.flatMap((w, n) => (planted.some((p) => (Array.isArray(p) ? p[0] === w.k && p[1] === w.i : p === w.text)) ? [n] : []));
}

// The true span of a phrase in the reference words, by text. Null when absent.
export function phraseSpan(reference, phrase) {
  const keys = reference.map((w) => wordKey(w.text)), q = phrase.split(/\s+/).map(wordKey).filter(Boolean);
  for (let i = 0; i + q.length <= keys.length; i++)
    if (q.every((k, j) => keys[i + j] === k)) return { start: reference[i].start, end: reference[i + q.length - 1].end, first: i, last: i + q.length - 1 };
  return null;
}

// The error in ms a missed item counts as in an average of time errors (clip edges, sound
// onsets, chapter joins, cut joins). An average over found items only would rise when one more
// item is found, so a better tool could look worse; counting each miss as this worst value means
// finding an item can only lower the average. Each found item's error is capped at the same value.
export const MISS_MS = 1000;
const capped = (ms) => Math.min(MISS_MS, ms);

// Clip and Prove a Quote. For each query: the saved span, or null when the panel found nothing.
// found: the span overlaps the true quote. intact: it holds the whole quote. padded: it holds the
// context the panel means to keep (pad before and after, within the recording). Edge error is
// the distance in ms of each end from that ideal span, MISS_MS for both ends of a missed quote.
export function quoteScores(reference, queries, spans, { pad, duration, tolerance = 0.01 }) {
  let found = 0, intact = 0, padded = 0;
  const edges = [];
  queries.forEach((q, i) => {
    const truth = phraseSpan(reference, q), span = spans[i];
    if (!truth) throw Error("Quote not in reference: " + q);
    if (!span || !(span.start < truth.end && span.end > truth.start)) return edges.push(MISS_MS, MISS_MS);
    found++;
    const ideal = [Math.max(0, truth.start - pad[0]), Math.min(duration, truth.end + pad[1])];
    if (span.start <= truth.start + tolerance && span.end >= truth.end - tolerance) intact++;
    if (span.start <= ideal[0] + tolerance && span.end >= ideal[1] - tolerance) padded++;
    edges.push(capped(Math.abs(span.start - ideal[0]) * 1000), capped(Math.abs(span.end - ideal[1]) * 1000));
  });
  const n = queries.length;
  return { queries: n, found, foundRate: found / n, intact, intactRate: intact / n, padded, paddedRate: padded / n, edgeMeanMs: mean(edges) };
}

// Samples of [start, end) seconds at a rate.
const span = (w, rate, length) => [Math.max(0, Math.round(w.start * rate)), Math.min(length, Math.round(w.end * rate))];

// Bleep. replaced[i] is 1 where the saved audio differs from the original. A planted word counts
// as hidden when at least `share` of its samples are replaced; a miss is the failure that matters.
// Collateral is the share of the planted words' neighbours that was replaced.
export function bleepScores(reference, planted, replaced, rate, share = 0.95) {
  const targets = new Set(planted), neighbours = new Set();
  for (const i of planted) for (const j of [i - 1, i + 1]) if (j >= 0 && j < reference.length && !targets.has(j)) neighbours.add(j);
  const cover = (i) => {
    const [a, b] = span(reference[i], rate, replaced.length);
    let n = 0;
    for (let k = a; k < b; k++) n += replaced[k];
    return [n, b - a];
  };
  let hidden = 0, hit = 0, total = 0, nHit = 0, nTotal = 0;
  for (const i of targets) {
    const [n, len] = cover(i);
    hit += n;
    total += len;
    if (len && n / len >= share) hidden++;
  }
  for (const i of neighbours) {
    const [n, len] = cover(i);
    nHit += n;
    nTotal += len;
  }
  return { planted: targets.size, hidden, recall: hidden / targets.size, coverage: ratio(hit, total), neighbours: neighbours.size, collateral: ratio(nHit, nTotal) };
}

// Edit Audio. ranges are the removed sample ranges, as the panel's editRanges returns them.
// removedCoverage: share of the planted words' samples removed. keptCut: share of every other
// word's samples removed. Join error: for each planted cut (a run of planted words), the
// silence left between the kept words either side, on the true spans in the shorter recording,
// against the silence a cut of exactly those words' spans leaves. Cutting into a kept word and leaving
// part of the planted word both count; a planted cut the panel missed counts MISS_MS. Join gaps
// (the silence itself, for reading results) have no better direction.
export function editScores(reference, planted, ranges, rate, length) {
  const targets = new Set(planted);
  const inCut = (a, b) => ranges.reduce((t, [x, y]) => t + Math.max(0, Math.min(b, y) - Math.max(a, x)), 0);
  let removed = 0, total = 0, cut = 0, kept = 0;
  reference.forEach((w, i) => {
    const [a, b] = span(w, rate, length), n = inCut(a, b);
    if (targets.has(i)) { removed += n; total += b - a; } else { cut += n; kept += b - a; }
  });
  // Position in the edited recording of an original sample position.
  const out = (p) => p - ranges.reduce((t, [x, y]) => t + Math.max(0, Math.min(p, y) - x), 0);
  const gaps = [];
  for (const [a, b] of ranges) {
    const before = reference.filter((w, i) => !targets.has(i) && w.end * rate <= b).at(-1);
    const after = reference.find((w, i) => !targets.has(i) && w.start * rate >= a);
    if (before && after) gaps.push(((out(Math.round(after.start * rate)) - out(Math.round(before.end * rate))) / rate) * 1000);
  }
  const errors = [];
  const sorted = [...targets].sort((x, y) => x - y);
  for (let k = 0; k < sorted.length;) {
    let last = k;
    while (last + 1 < sorted.length && sorted[last + 1] === sorted[last] + 1) last++;
    const run = sorted.slice(k, last + 1).map((i) => span(reference[i], rate, length));
    const [a] = run[0], [, b] = run.at(-1);
    const before = reference[sorted[k] - 1], after = reference[sorted[last] + 1];
    k = last + 1;
    if (!before || !after) continue;
    const from = Math.round(before.end * rate), to = Math.round(after.start * rate);
    if (!ranges.some(([x, y]) => x < b && y > a)) { errors.push(MISS_MS); continue; }
    // An exact cut removes each planted word's own span; any pause between them stays.
    const words = run.reduce((t, [x, y]) => t + y - x, 0);
    const exact = ((to - from - words) / rate) * 1000, got = ((out(to) - out(from)) / rate) * 1000;
    errors.push(capped(Math.abs(got - exact)));
  }
  return { removedCoverage: ratio(removed, total), keptCut: ratio(cut, kept), joins: ranges.length,
    joinGapMs: mean(gaps), joinGapMaxMs: gaps.length ? Math.max(...gaps) : null, joinErrorMs: mean(errors) };
}

// Largest jump between neighbouring samples at the joins of a cut recording, in full scale.
export function joinSteps(pcm, positions) {
  let max = 0;
  for (const p of positions) if (p > 0 && p < pcm.length) max = Math.max(max, Math.abs(pcm[p] - pcm[p - 1]));
  return max;
}

// Words still heard after a cut: for each planted word, copies heard beyond the copies kept.
export function removedHeard(plantedWords, keptText, heardText) {
  const count = (text) => {
    const m = new Map();
    for (const k of spokenText(text).split(" ").filter(Boolean)) m.set(k, (m.get(k) || 0) + 1);
    return m;
  };
  const kept = count(keptText), heard = count(heardText), targets = count(plantedWords.join(" "));
  let extra = 0, n = 0;
  for (const [k, c] of targets) {
    n += c;
    extra += Math.min(c, Math.max(0, (heard.get(k) || 0) - (kept.get(k) || 0)));
  }
  return n ? extra / n : 0;
}

// ---------------------------------------------------------------------------------------------
// Written text to the words a narrator says, for round-trip word error rates: digits to words,
// a few abbreviations spelled out, markup dropped. Applied to both sides.
const ONES = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve",
  "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
export function numberWords(n) {
  if (n < 20) return ONES[n];
  if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? " " + ONES[n % 10] : "");
  if (n < 1000) return ONES[Math.floor(n / 100)] + " hundred" + (n % 100 ? " " + numberWords(n % 100) : "");
  if (n < 1e6) return numberWords(Math.floor(n / 1000)) + " thousand" + (n % 1000 ? " " + numberWords(n % 1000) : "");
  return String(n);
}
const ABBREVIATIONS = { dr: "doctor", mr: "mister", approx: "approximately", etc: "et cetera", ok: "okay" };
export function spokenText(text) {
  return String(text)
    .toLowerCase()
    .replace(/(\d),(\d{3})\b/g, "$1$2")
    .replace(/(\d+)\.(\d+)/g, (_, a, b) => numberWords(Number(a)) + " point " + [...b].map((d) => ONES[d]).join(" "))
    .replace(/\d+/g, (d) => " " + numberWords(Number(d)) + " ")
    .replace(/%/g, " percent")
    .replace(/[a-z]+/g, (w) => ABBREVIATIONS[w] ?? w)
    .replace(/[^a-z' ]+/g, " ")
    .replace(/'/g, "")
    .replace(/\s+/g, " ")
    .trim();
}
// Word error rate of what was heard against what was written, both as spoken words.
export const spokenErrors = (written, heard) => errors(spokenText(written), spokenText(heard) || "");

// ---------------------------------------------------------------------------------------------
// Audiobook: seeded articles with known chapters. Each chapter is a list of utterances: the
// sentences a narrator should read as one, the heading first.
const TITLES = ["The Salt Road", "Lamps at Low Tide", "A Ledger of Gulls", "The Quiet Pier", "North of the Dunes",
  "Winter Nets", "The Cooper's Yard", "Fog on the Ridge"];
const PLAIN = [
  "The ferry left the harbor before the sun came up.",
  "Mira counted the crates twice and wrote the total in pencil.",
  "A thin wind carried the smell of tar across the yard.",
  "Nobody on the pier could remember a calmer morning.",
  "The cook rang the bell and the crew came in from the nets.",
  "Old Tobin kept a list of every boat that passed the point.",
  "By noon the fog had lifted from the lower fields.",
  "Jonah painted the shutters a pale and patient green.",
  "The market opened late because the road had flooded.",
  "Every lamp along the wall was cleaned before dark.",
  "She folded the map along its worn creases and put it away.",
  "Rain drummed on the tin roof of the boat shed all night.",
  "The children raced the gulls along the edge of the water.",
  "A letter from the mainland arrived three days late.",
  "Lena mended the torn sail with a curved steel needle.",
  "The lighthouse beam swept slowly over the sleeping town.",
  "Two foxes watched the road from the top of the dunes.",
  "The baker saved the last loaf for the night watchman.",
  "Snow settled on the coils of rope stacked by the door.",
  "He wound the brass clock and set it on the shelf.",
  "The tide pulled back and left the rocks shining.",
  "Somebody had carved a small boat into the bench.",
  "The keeper wrote the weather in a narrow blue book.",
  "Each evening the bell rope swung in the draft.",
];
// Hard sentences: numbers, abbreviations that are not sentence ends, and the lists below.
const NUMBERS = [
  "The trail climbs 3.5 kilometers to the old lighthouse.",
  "About 1,200 people came to the spring market.",
  "Only 14 of the 60 lamps still worked after the storm.",
  "The boat carried 250 crates and 7 passengers.",
];
const ABBREVIATED = [
  "Dr. Ines Marlow met Mr. Tobin at the end of the dock.",
  "They walked approx. 40 minutes to reach the ridge.",
  "The archive keeps maps, logs, etc. in one cold room.",
];
const LISTS = [["Pack these things for the trip:", "two spare lamps", "a coil of rope", "dry matches"]];

// One article, headings "Chapter 2: Title." on their own line. The hard article has one problem
// per chapter: numbers and abbreviations in the first, a Markdown heading ("## Chapter 2: Title")
// and a closing list without end punctuation in the second, a plain heading right after that
// list in the third, and a last chapter longer than the panel's chapter size.
export function bookArticle(seed, { chapters, sentences, hard = false, long = 0 }) {
  const r = rng(seed), pool = [...PLAIN], titles = [...TITLES];
  const take = (list) => list.splice(Math.floor(r() * list.length), 1)[0];
  const lines = [], ref = [];
  for (let c = 0; c < chapters; c++) {
    const title = take(titles), markdown = hard && c === 1;
    const heading = "Chapter " + (c + 1) + ": " + title;
    lines.push((markdown ? "## " : "") + heading + (markdown ? "" : "."));
    const utterances = [heading + (markdown ? "" : ".")];
    const body = [];
    const count = c === long - 1 ? 0 : sentences;
    for (let k = 0; k < count; k++) body.push(pool.length ? take(pool) : PLAIN[k % PLAIN.length]);
    if (hard && c === 0) body.splice(1, 0, ...NUMBERS.slice(0, 2), ...ABBREVIATED);
    if (hard && c === 1) body.splice(1, 0, ...NUMBERS.slice(2));
    if (c === long - 1) {
      // A chapter longer than one narrated chapter: plain sentences until it passes 2,600 characters.
      for (let k = 0, n = 0; n < 2600; k++) {
        const s = PLAIN[(k * 7 + seed) % PLAIN.length];
        body.push(s);
        n += s.length + 1;
      }
    }
    const paragraph = [];
    for (const s of body) paragraph.push(s);
    lines.push(paragraph.join(" "));
    utterances.push(...body);
    if (hard && c === 1) {
      const [lead, ...items] = LISTS[0];
      lines.push(lead, ...items.map((i) => "- " + i));
      utterances.push(lead, ...items);
    }
    lines.push("");
    ref.push(utterances);
  }
  return { text: lines.join("\n").trim() + "\n", chapters: ref };
}

export const BOOKS = [
  { name: "plain", seed: 201, chapters: 3, sentences: 2 },
  { name: "hard", seed: 203, chapters: 4, sentences: 2, hard: true, long: 4 },
];

// Listening Queue: sections from separate files, queued in order. The hard tier has many short
// sections, some without end punctuation or starting with a number or the word "chapter".
const SHORT = ["Thanks.", "buy oat milk", "Chapter notes are in the blue folder.", "2. Call the vet", "Yes",
  "The bus is late again.", "Ok, see you at noon.", "remember the lamp oil", "Done."];
export function queueSections(seed, { sections, sentences, short = false }) {
  if (short) return SHORT.slice(0, sections);
  const r = rng(seed), pool = [...PLAIN];
  return Array.from({ length: sections }, () =>
    Array.from({ length: sentences }, () => pool.splice(Math.floor(r() * pool.length), 1)[0]).join(" "));
}
export const QUEUES = [
  { name: "plain", seed: 211, sections: 3, sentences: 2 },
  { name: "short", seed: 213, sections: 9, short: true },
];
// The chapters a queue should become: each section announced by its number, in order.
export const queueChapters = (sections) => sections.map((text, i) => ["Chapter " + (i + 1) + ".", ...text.split(/(?<=[a-z][.!?])\s+/i)]);

// Chapter scores. ref and out are lists of chapters, each a list of utterances. Words are aligned
// by text; each word belongs to a chapter on both sides.
//   chapterMatch: share of chapters (the larger count) that map one to one with all their words
//   boundary F1: chapter starts, at word positions
//   utteranceMatch: share of reference utterances spoken as exactly one sentence
//   dropped, extra: words in the reference never spoken, and words spoken that are not in it
export function chapterScores(ref, out) {
  const flat = (chapters) => chapters.flatMap((ch, c) => ch.flatMap((u, k) =>
    u.split(/\s+/).map(wordKey).filter(Boolean).map((key) => ({ key, c, k }))));
  const a = flat(ref), b = flat(out), pairs = alignTokens(a.map((t) => t.key), b.map((t) => t.key));
  const toRef = new Map(pairs.map(([i, j]) => [j, i]));
  const starts = (tokens) => new Set(tokens.flatMap((t, i) => (i && t.c !== tokens[i - 1].c ? [i] : [])));
  const refStarts = starts(a), outStarts = new Set();
  for (const j of starts(b)) {
    // An out chapter start sits at the first aligned word from there on.
    for (let k = j; k < b.length; k++) if (toRef.has(k)) { if (toRef.get(k)) outStarts.add(toRef.get(k)); break; }
  }
  const hits = [...outStarts].filter((i) => refStarts.has(i)).length;
  // Nothing spoken is no chapter found, even when the reference has a single chapter.
  const none = !pairs.length;
  const precision = none ? 0 : outStarts.size ? hits / outStarts.size : refStarts.size ? 0 : 1;
  const recall = none ? 0 : refStarts.size ? hits / refStarts.size : 1;
  const f1 = precision + recall ? (2 * precision * recall) / (precision + recall) : 0;
  // One to one: every aligned word of ref chapter c lands in out chapter m and back.
  const fwd = new Map(), back = new Map();
  for (const [i, j] of pairs) {
    (fwd.get(a[i].c) ?? fwd.set(a[i].c, new Set()).get(a[i].c)).add(b[j].c);
    (back.get(b[j].c) ?? back.set(b[j].c, new Set()).get(b[j].c)).add(a[i].c);
  }
  let matched = 0;
  ref.forEach((_, c) => {
    const to = fwd.get(c);
    if (to?.size === 1 && back.get([...to][0])?.size === 1 && a.filter((t) => t.c === c).length === pairs.filter(([i]) => a[i].c === c).length) matched++;
  });
  const key = (u) => u.split(/\s+/).map(wordKey).filter(Boolean).join(" ");
  const spoken = new Map();
  for (const u of out.flat()) spoken.set(key(u), (spoken.get(key(u)) || 0) + 1);
  let whole = 0;
  for (const u of ref.flat()) if (spoken.get(key(u)) > 0) { whole++; spoken.set(key(u), spoken.get(key(u)) - 1); }
  return {
    chapters: ref.length, outChapters: out.length, chapterMatch: matched / Math.max(ref.length, out.length),
    boundaryPrecision: precision, boundaryRecall: recall, boundaryF1: f1,
    utterances: ref.flat().length, utteranceMatch: whole / ref.flat().length,
    dropped: a.length - pairs.length, extra: b.length - pairs.length,
  };
}

// Silence at each join between consecutive chapters of the saved book, in ms: the trailing
// quiet of one chapter plus the leading quiet of the next. Quiet is 10 ms frames more than
// 40 dB under the book's loudest frame. expected is the joins the reference has: each one the
// book lacks counts MISS_MS, so a book that merges chapters cannot look better for it.
export function joinGaps(chapters, rate, expected = 0) {
  const hop = Math.round(rate / 100);
  const levels = chapters.map((pcm) => Array.from({ length: Math.floor(pcm.length / hop) }, (_, f) => {
    let s = 0;
    for (let i = f * hop; i < (f + 1) * hop; i++) s += pcm[i] * pcm[i];
    return 10 * Math.log10(s / hop + 1e-12);
  }));
  const loud = Math.max(...levels.flat()) - 40;
  const lead = (l) => { const i = l.findIndex((v) => v >= loud); return i < 0 ? l.length : i; };
  const trail = (l) => { const i = l.findLastIndex((v) => v >= loud); return l.length - 1 - i; };
  const gaps = [];
  for (let c = 0; c + 1 < chapters.length; c++) gaps.push((trail(levels[c]) + lead(levels[c + 1])) * 10);
  const joins = gaps.length;
  while (gaps.length < expected) gaps.push(MISS_MS);
  return { joins, joinGapMs: mean(gaps), joinGapMaxMs: gaps.length ? Math.max(...gaps) : null };
}

// ---------------------------------------------------------------------------------------------
// Find a Sound: synthetic sounds at known times over speech. Each kind has the word a person
// would search for and a generator. Sounds are mono Float32 at the given rate, peak about 0.5.
export const SOUND_KINDS = {
  siren: { query: "siren" },
  ring: { query: "telephone" },
  music: { query: "music" },
  applause: { query: "applause" },
  rain: { query: "rain" },
  clock: { query: "tick" },
};

// Two-pole band-pass (RBJ), in place on a copy.
function bandpass(x, rate, freq, q) {
  const w = (2 * Math.PI * freq) / rate, alpha = Math.sin(w) / (2 * q), a0 = 1 + alpha;
  const b0 = alpha / a0, b2 = -alpha / a0, a1 = (-2 * Math.cos(w)) / a0, a2 = (1 - alpha) / a0;
  const y = new Float32Array(x.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const v = b0 * x[i] + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = x[i]; y2 = y1; y1 = v; y[i] = v;
  }
  return y;
}
const peakTo = (x, peak) => {
  let m = 0;
  for (const v of x) m = Math.max(m, Math.abs(v));
  if (m) for (let i = 0; i < x.length; i++) x[i] *= peak / m;
  return x;
};

export function synthSound(kind, seconds, rate, seed) {
  const n = Math.round(seconds * rate), x = new Float32Array(n), r = rng(seed);
  const t = (i) => i / rate;
  // Each generator was checked on its own against the app's YAMNet file: every one-second frame
  // carries the search word in its top four labels. A siren that sweeps once every 1.6 s, door
  // knocks and laughter-like syllables did not, so they are not used.
  if (kind === "siren") {
    // A yelp: pitch rising 700 to 1500 Hz three times a second, clipped toward a square wave.
    let phase = 0;
    for (let i = 0; i < n; i++) {
      const f = 700 + 800 * ((t(i) * 3.2) % 1);
      phase += (2 * Math.PI * f) / rate;
      x[i] = Math.tanh(3 * Math.sin(phase));
    }
  } else if (kind === "ring") {
    // A telephone bell: 400 and 450 Hz with a 20 Hz trill, rung 0.4 s on, 0.2 s off, twice, then 0.4 s quiet.
    for (let i = 0; i < n; i++) {
      const c = t(i) % 1.4, on = c < 0.4 || (c >= 0.6 && c < 1.0);
      const trill = 0.6 + 0.4 * Math.sign(Math.sin(2 * Math.PI * 20 * t(i)));
      x[i] = on ? trill * (Math.sin(2 * Math.PI * 400 * t(i)) + Math.sin(2 * Math.PI * 450 * t(i))) : 0;
    }
  } else if (kind === "music") {
    // Piano-like chords and a bass line at 110 beats a minute, notes decaying.
    const chords = [[261.6, 329.6, 392.0], [220.0, 261.6, 329.6], [174.6, 220.0, 261.6], [196.0, 246.9, 293.7]];
    const beat = 60 / 110;
    for (let i = 0; i < n; i++) {
      const b = Math.floor(t(i) / beat), since = t(i) - b * beat, chord = chords[Math.floor(b / 2) % 4];
      const env = Math.exp(-since * 3);
      let v = 0;
      for (const f of chord) for (let h = 1; h <= 4; h++) v += (env / h) * Math.sin(2 * Math.PI * f * h * t(i));
      v += 1.2 * Math.exp(-since * 2) * Math.sin(2 * Math.PI * (chord[0] / 2) * t(i));
      x[i] = v;
    }
  } else if (kind === "applause") {
    // A crowd clapping: about 1,000 short noise bursts a second, each band-passed near 1.3 kHz.
    for (let c = 0; c < seconds * 1000; c++) {
      const at = Math.floor(r() * n), amp = 0.2 + r() * 0.8, tau = 0.002 * (0.5 + r()) * rate, centre = 1300 * (0.7 + 0.6 * r());
      const burst = new Float32Array(Math.round(tau * 5));
      for (let i = 0; i < burst.length; i++) burst[i] = (r() * 2 - 1) * Math.exp(-i / tau);
      const clap = bandpass(burst, rate, centre, 1);
      for (let i = 0; i < clap.length && at + i < n; i++) x[at + i] += amp * clap[i];
    }
  } else if (kind === "rain") {
    // Rain: a hiss of noise with about 400 drops a second, band-passed around 2 kHz.
    const raw = Float32Array.from({ length: n }, () => (r() * 2 - 1) * 0.3);
    for (let c = 0; c < seconds * 400; c++) {
      const at = Math.floor(r() * n), amp = r() * r();
      for (let i = 0; i < 0.004 * rate && at + i < n; i++) raw[at + i] += amp * (r() * 2 - 1) * Math.exp(-i / (0.0012 * rate));
    }
    x.set(bandpass(raw, rate, 2000, 0.7));
  } else if (kind === "clock") {
    // A clock: a 2 ms click every half second, ringing at 1.8 and 3 kHz.
    const raw = new Float32Array(n);
    for (let k = 0; k * 0.5 < seconds; k++) {
      const at = Math.round((k * 0.5 + 0.02) * rate);
      for (let i = 0; i < 0.002 * rate && at + i < n; i++) raw[at + i] = r() * 2 - 1;
    }
    const a = bandpass(raw, rate, 3000, 4), b = bandpass(raw, rate, 1800, 6);
    for (let i = 0; i < n; i++) x[i] = a[i] + b[i];
  } else throw Error("Unknown sound " + kind);
  // Short fades so an event has no click at its edges.
  const fade = Math.round(0.01 * rate);
  for (let i = 0; i < fade && i < n; i++) { x[i] *= i / fade; x[n - 1 - i] *= i / fade; }
  return peakTo(x, 0.5);
}

// Where sounds go in a recording: kinds in order, each at a seeded time between speech, or over
// it in the hard tier. Times in seconds.
export const SOUND_SCENES = [
  { name: "clear", seed: 301, kinds: ["siren", "ring", "music", "applause", "rain", "clock"], length: [2.2, 3.2], db: 0, overlap: false },
  { name: "under-speech", seed: 303, kinds: ["siren", "ring", "music", "applause", "rain", "clock"], length: [0.6, 1.2], db: -10, overlap: true },
];
export function soundScene(seed, { kinds, length: [min, max], overlap }) {
  const r = rng(seed), events = [];
  let t = 0.7;
  for (const kind of kinds) {
    const len = min + r() * (max - min);
    const start = t + (overlap ? 0.3 : 1.2) + r() * 0.9;
    events.push({ kind, start, end: start + len });
    t = start + len + (overlap ? 0.4 : 0.9);
  }
  // Speech fills the space: between sounds in the clear tier, under every sound in the hard one.
  return { events, seconds: Math.ceil(t + 1.5) };
}

// Find a Sound scores. events: true sounds; frames: the panel's labelled seconds; hits: per
// kind, the indices of frames the person's search found. A frame is a true hit when a sound of
// that kind covers at least 0.3 s of it; frames it touches for less are left out of both
// precision and recall. Onset error: first found frame's start against the sound's start, and
// MISS_MS for a sound the search never found.
export function soundScores(events, frames, hits) {
  const overlap = (f, e) => Math.max(0, Math.min(f.end, e.end) - Math.max(f.start, e.start));
  let tp = 0, fp = 0, fn = 0, detected = 0;
  const onsets = [];
  for (const kind of new Set(events.map((e) => e.kind))) {
    const mine = events.filter((e) => e.kind === kind), found = new Set(hits[kind] || []);
    frames.forEach((f, i) => {
      const cover = Math.max(0, ...mine.map((e) => overlap(f, e)));
      if (cover >= 0.3) found.has(i) ? tp++ : fn++;
      else if (cover === 0 && found.has(i)) fp++;
    });
    for (const e of mine) {
      const first = frames.findIndex((f, i) => found.has(i) && overlap(f, e) > 0);
      if (first < 0) { onsets.push(MISS_MS); continue; }
      detected++;
      onsets.push(capped(Math.abs(frames[first].start - e.start) * 1000));
    }
  }
  const precision = tp + fp ? tp / (tp + fp) : 0, recall = tp + fn ? tp / (tp + fn) : 0;
  return { events: events.length, detected, eventRecall: detected / events.length, precision, recall,
    f1: precision + recall ? (2 * precision * recall) / (precision + recall) : 0, falseFrames: fp, onsetMeanMs: mean(onsets) };
}

// ---------------------------------------------------------------------------------------------
// Score records (scripts/bench/scores.mjs) and scorecard lines for these tasks.
const key = (name) => String(name).toLowerCase().replace(/[^a-z0-9_.:-]+/g, "-");
const each = (s, metric, field, unit, better) =>
  s.map((x) => ({ metric: metric + "." + key(x.name), value: x[field] ?? null, unit, better, seed: x.seed }));
const quote = (s) => [...each(s, "quote_found", "foundRate", "ratio", "higher"), ...each(s, "quote_intact", "intactRate", "ratio", "higher"),
  ...each(s, "clip_padded", "paddedRate", "ratio", "higher"), ...each(s, "clip_edge_ms", "edgeMeanMs", "ms", "lower")];
const book = (s) => [...each(s, "chapter_match", "chapterMatch", "ratio", "higher"), ...each(s, "boundary_f1", "boundaryF1", "ratio", "higher"),
  ...each(s, "utterance_match", "utteranceMatch", "ratio", "higher"), ...each(s, "dropped_words", "dropped", "count", "lower"),
  ...each(s, "extra_words", "extra", "count", "lower"), ...each(s, "roundtrip_wer", "wer", "ratio", "lower")];
export const AUDIO_QUALITY = {
  clip: quote,
  "clip-proof": quote,
  bleep: (s) => [...each(s, "bleep_recall", "recall", "ratio", "higher"), ...each(s, "bleep_coverage", "coverage", "ratio", "higher"),
    ...each(s, "bleep_collateral", "collateral", "ratio", "lower")],
  "edit-audio": (s) => [...each(s, "removed_coverage", "removedCoverage", "ratio", "higher"), ...each(s, "kept_cut", "keptCut", "ratio", "lower"),
    ...each(s, "kept_wer", "keptWer", "ratio", "lower"), ...each(s, "removed_heard", "removedHeard", "ratio", "lower"),
    ...each(s, "join_error_ms", "joinErrorMs", "ms", "lower"), ...each(s, "join_gap_ms", "joinGapMs", "ms", "none"),
    ...each(s, "join_step", "joinStep", "ratio", "lower")],
  "find-sound": (s) => [...each(s, "event_recall", "eventRecall", "ratio", "higher"), ...each(s, "frame_f1", "f1", "ratio", "higher"),
    ...each(s, "frame_precision", "precision", "ratio", "higher"), ...each(s, "frame_recall", "recall", "ratio", "higher"),
    ...each(s, "onset_ms", "onsetMeanMs", "ms", "lower"), ...each(s, "false_frames", "falseFrames", "count", "lower")],
  audiobook: book,
  "listening-queue": (s) => [...book(s), ...each(s, "join_gap_ms", "joinGapMs", "ms", "lower"), ...each(s, "join_gap_max_ms", "joinGapMaxMs", "ms", "lower")],
};
const pct = (v) => (v == null ? "—" : (100 * v).toFixed(1) + "%");
const quoteLine = ["Quotes kept whole", (s) => s.intact + "/" + s.queries + " (found " + s.found + ", edge " +
  (s.edgeMeanMs == null ? "—" : Math.round(s.edgeMeanMs) + " ms") + ")"];
const bookLine = ["Chapters", (s) => pct(s.chapterMatch) + " (boundary F1 " + s.boundaryF1.toFixed(2) + ", WER " + pct(s.wer) + ")"];
export const AUDIO_SCORECARD = {
  clip: quoteLine,
  "clip-proof": quoteLine,
  bleep: ["Planted words hidden", (s) => s.hidden + "/" + s.planted + " (collateral " + pct(s.collateral) + ")"],
  "edit-audio": ["Removed", (s) => pct(s.removedCoverage) + " (kept cut " + pct(s.keptCut) + ", WER " + pct(s.keptWer) + ")"],
  "find-sound": ["Sounds found", (s) => s.detected + "/" + s.events + " (frame F1 " + s.f1.toFixed(2) + ")"],
  audiobook: bookLine,
  "listening-queue": bookLine,
};
// Narration and the fixtures' word-by-word synthesis take longer than the default deadline.
export const AUDIO_DEADLINES = { audiobook: 900000, "listening-queue": 600000, clip: 360000, "clip-proof": 360000, bleep: 360000, "edit-audio": 420000, "find-sound": 300000 };
