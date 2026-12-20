// How Bleep and Edit Audio mark words and change the recording, shared with the quality
// benchmark (scripts/bench) so it scores the audio the panel saves. Pure, no imports.
const rate = 16000;

export const normalizeWord = (s) => s.toLowerCase().replace(/[^\p{L}\d]/gu, "");

// Sample ranges [start, end) the marked words cover, merged where they touch. Bleep and Mute
// pad each word by 80 ms; Edit Audio cuts the word's own span.
export function editRanges(words, mode, length) {
  const ranges = [];
  // A cut fades 64 samples on each side. Join cuts closer than both fades,
  // so no sample between them is faded twice.
  const join = mode === "cut" ? 128 : 0;
  for (const word of words) {
    const pad = mode === "cut" ? 0 : 1280;
    const start = Math.max(0, Math.floor(word.start * rate) - pad);
    const end = Math.min(length, Math.ceil(word.end * rate) + pad);
    if (end <= start) continue;
    if (ranges.length && ranges.at(-1)[1] + join >= start) ranges.at(-1)[1] = Math.max(end, ranges.at(-1)[1]);
    else ranges.push([start, end]);
  }
  return ranges;
}

export function editPCM(pcm, words, mode) {
  const copy = pcm.slice();
  const ranges = editRanges(words, mode, copy.length);
  let from = 0,
    to = 0;
  for (const [a, b] of ranges) {
    if (mode === "cut") {
      for (let j = 0; j < 64; j++) {
        if (a - 1 - j >= from) copy[a - 1 - j] *= j / 64;
        if (b + j < copy.length) copy[b + j] *= j / 64;
      }
      copy.copyWithin(to, from, a);
      to += a - from;
      from = b;
    } else
      for (let i = a; i < b; i++)
        copy[i] =
          mode === "mute"
            ? 0
            : 0.18 * Math.sin(((i - a) * Math.PI) / 8) * Math.min(1, (i - a) / 80, (b - i - 1) / 80);
  }
  copy.copyWithin(to, from);
  return copy.subarray(0, to + copy.length - from);
}

// Mark all: every run of words that matches the phrase. Null when the phrase has no first word.
export function phraseMatches(words, query) {
  const q = query.trim().split(/\s+/).map(normalizeWord);
  if (!q[0]) return null;
  const hits = [];
  let matches = 0;
  words.forEach((_, i) => {
    if (q.every((t, j) => words[i + j] && normalizeWord(words[i + j].text) === t)) {
      matches++;
      q.forEach((_, j) => hits.push(words[i + j]));
    }
  });
  return { words: hits, matches };
}

// Suggest fillers (Edit Audio) or Mark numbers (Bleep).
export function suggestedWords(words, cut) {
  const pattern = cut ? /^(uh+|um+|erm+|ah+)\b/i : /\d|\b(one|two|three|four|five|six|seven|eight|nine|zero)\b/i;
  return words.filter((w) => pattern.test(w.text));
}

// Suggest the second copy of adjacent phrases, never cut without a preview.
// Bound the phrase length so a long transcript stays quick to open.
export function repeatedWords(words) {
  const tokens = words.map(w => normalizeWord(w.text));
  const repeats = [];
  for (let i = 0; i < words.length - 3; i++) {
    for (let n = 2; n <= 12 && i + n * 2 <= words.length; n++) {
      let j = 0;
      while (j < n && tokens[i + j] && tokens[i + j] === tokens[i + n + j]) j++;
      if (j !== n) continue;
      repeats.push(...words.slice(i + n, i + n * 2));
      i += n - 1;
      break;
    }
  }
  return repeats;
}
// Translate recognizer times to the shorter preview without moving the word buttons.
export function wordTimeline(words, cuts) {
  let removed = 0, last = 0;
  const timeline = [];
  words.forEach((word, index) => {
    if (cuts?.has(word)) {
      const start = Math.max(last, Math.floor(word.start * rate));
      last = Math.max(start, Math.ceil(word.end * rate));
      removed += last - start;
    } else {
      timeline.push({ index, start: word.start - removed / rate, end: word.end - removed / rate });
    }
  });
  return timeline;
}
