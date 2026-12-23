// Turn a recognizer's text for one stretch of audio into subtitle cues. The
// recognizer returns words without times, so each cue is timed from the audio:
// punctuation is matched to the pauses, and the words in between are spread
// over the sound by length. Shared with packages/tooldrawer
// (scripts/sync-cli-shared.mjs); measured in docs/parity.md.
import { continuesSentence } from "./voice-boundary.js";

// Two lines of 42 characters, on screen for at most seconds enough to read them.
export const MAX_LINE = 42, MAX_CUE_CHARS = 84, MAX_CUE_SECONDS = 7;
const LINGER = 0.25, SHORTEST = 1;
// Words said after a silence this long start a cue of their own, even without a
// full stop. In one cue they would be on screen before they are said.
const LONG_PAUSE = 1;
const FRAME = 100; // per second
// Splitting right after one of these leaves it hanging at the end of a cue.
const HANGING = /^(?:an?|and|as|at|but|by|for|from|her|his|if|in|is|its|my|of|on|or|our|so|that|the|their|this|to|was|were|will|with|your)$/i;

// Sound and pauses, in seconds. `sound[f]` counts the frames that hold sound
// before frame f, so a position in the sound maps back to a time.
function listen(pcm, rate) {
  const hop = Math.round(rate / FRAME), frames = Math.max(1, Math.ceil(pcm.length / hop));
  const level = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    let sum = 0;
    const end = Math.min(pcm.length, (f + 1) * hop);
    for (let i = f * hop; i < end; i++) sum += pcm[i] * pcm[i];
    level[f] = 10 * Math.log10(sum / hop + 1e-12);
  }
  const sorted = level.slice().sort();
  const floor = sorted[Math.floor(frames * 0.1)], peak = sorted[Math.floor(frames * 0.99)];
  // Steady noise near the level of the voice hides the pauses. Count it all as sound.
  const quiet = peak - floor < 12 ? -Infinity
    : Math.max(peak - 40, Math.min(peak - 12, floor + 0.35 * (peak - floor)));
  const sound = new Float64Array(frames + 1), pauses = [];
  let run = 0;
  const close = f => {
    // Gaps inside words are shorter than this.
    if (run < 12) for (let i = f - run; i < f; i++) sound[i + 1] = sound[i] + 1;
    else {
      for (let i = f - run; i < f; i++) sound[i + 1] = sound[i];
      pauses.push({ from: (f - run) / FRAME, to: f / FRAME, at: sound[f] });
    }
    run = 0;
  };
  for (let f = 0; f < frames; f++) {
    if (level[f] <= quiet) { run++; continue; }
    if (run) close(f);
    sound[f + 1] = sound[f] + 1;
  }
  if (run) close(frames);
  const total = sound[frames];
  return { total, pauses: pauses.filter(p => p.at > 0 && p.at < total),
    // The first time the sound reaches `at`, or the last time before it goes on.
    time(at, after) {
      at += after ? 1e-6 : -1e-6;
      let lo = 0, hi = frames;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (after ? sound[mid + 1] > at : sound[mid] >= at) hi = mid;
        else lo = mid + 1;
      }
      return lo / FRAME;
    } };
}

// Give every word a start and an end.
function timeWords(words, heard) {
  // Digits are read out, so they take longer than a letter.
  const spoken = [0];
  for (const { text } of words) spoken.push(spoken.at(-1) + 1 + text.replace(/\d/g, "0000").length);
  const pace = heard.total / spoken.at(-1);
  // Match word boundaries to pauses, in order. A match scores for punctuation
  // and a long pause, and costs for a pace far from this recording's own.
  const nodes = [{ word: 0, at: 0, score: 0 }];
  for (const pause of heard.pauses) for (let k = 1; k < words.length; k++) {
    nodes.push({ word: k, at: pause.at, pause, gain: [0, 1, 2][words[k - 1].stop] + Math.min(1, 2 * (pause.to - pause.from)) - 0.4 });
  }
  nodes.push({ word: words.length, at: heard.total, gain: 0 });
  for (const node of nodes.slice(1)) {
    node.score = -Infinity;
    for (const from of nodes) {
      if (from === node) break;
      if (from.word >= node.word || from.at >= node.at) continue;
      const want = (spoken[node.word] - spoken[from.word]) * pace / FRAME, got = (node.at - from.at) / FRAME;
      const score = from.score + node.gain - (got - want) ** 2 / (0.1 + 0.12 * want);
      if (score > node.score) Object.assign(node, { score, from });
    }
  }
  const breaks = heard.pauses.filter(p => p.to - p.from >= LONG_PAUSE);
  for (let node = nodes.at(-1); node.from; node = node.from) {
    const { from } = node, share = (node.at - from.at) / (spoken[node.word] - spoken[from.word]);
    for (let k = from.word; k < node.word; k++) {
      let a = from.at + (spoken[k] - spoken[from.word]) * share, b = from.at + (spoken[k + 1] - spoken[from.word]) * share;
      // Nobody stops this long inside a word. Keep the side that holds more of it.
      for (const { at } of breaks) if (a < at && at < b) at - a < b - at ? a = at : b = at;
      words[k].start = heard.time(a, true);
      words[k].end = heard.time(b, false);
    }
  }
}

const textOf = words => words.map(w => w.text).join(" ");
const fits = words => {
  const text = textOf(words);
  return text.length <= MAX_CUE_CHARS && captionLines(text).split("\n").every(line => line.length <= MAX_LINE)
    && words.at(-1).end - words[0].start <= MAX_CUE_SECONDS;
};

// Split a sentence that needs more than one cue into even parts, at a comma or
// a pause when one is near.
function split(words) {
  if (words.length < 2 || fits(words)) return [words];
  const length = textOf(words).length;
  const parts = Math.max(2, Math.ceil(length / MAX_CUE_CHARS), Math.ceil((words.at(-1).end - words[0].start) / MAX_CUE_SECONDS));
  let best = Infinity, cut = 1, chars = 0;
  for (let k = 1; k < words.length; k++) {
    chars += words[k - 1].text.length + 1;
    const share = chars / length * parts, whole = Math.max(1, Math.min(parts - 1, Math.round(share)));
    const cost = Math.abs(share - whole) - (words[k - 1].stop ? 0.3 : 0)
      - Math.min(0.3, words[k].start - words[k - 1].end) + (HANGING.test(words[k - 1].text) ? 0.2 : 0);
    if (cost < best) { best = cost; cut = k; }
  }
  return [...split(words.slice(0, cut)), ...split(words.slice(cut))];
}

// [{ start, end, text }] in seconds from the start of `pcm`.
export function subtitleCues(text, pcm, rate) {
  const words = [];
  for (const m of text.matchAll(/\S+/g)) {
    const mark = /([.!?]+|[,;:\u2013\u2014-]+)["'”’)\]]*$/.exec(m[0]);
    const dot = mark && m.index + mark.index;
    const stop = !mark ? 0 : /[.!?]/.test(mark[1]) && !(mark[1] === "." && continuesSentence(text, dot)) ? 2 : mark[1] === "." ? 0 : 1;
    words.push({ text: m[0], stop });
  }
  if (!words.length || !pcm.length) return [];
  timeWords(words, listen(pcm, rate));
  const groups = [];
  let from = 0;
  for (let k = 0; k < words.length; k++) {
    const next = words[k + 1];
    if (next && words[k].stop !== 2 && next.start - words[k].end < LONG_PAUSE) continue;
    for (const part of split(words.slice(from, k + 1))) {
      // Do not flash a one-word answer on its own.
      const last = groups.at(-1);
      const brief = last && [last, part].some(g => g.at(-1).end - g[0].start < SHORTEST);
      if (brief && part[0].start - last.at(-1).end < SHORTEST && fits([...last, ...part])) last.push(...part);
      else groups.push(part);
    }
    from = k + 1;
  }
  const seconds = pcm.length / rate;
  return groups.map((group, i) => {
    const start = group[0].start, next = groups[i + 1]?.[0].start ?? seconds;
    const end = Math.min(Math.max(group.at(-1).end + LINGER, start + SHORTEST), start + MAX_CUE_SECONDS, next);
    return { start, end, text: textOf(group) };
  });
}

// A long cue on two lines of about equal length, for a caption file.
export function captionLines(text) {
  if (text.length <= MAX_LINE) return text;
  let cut = -1;
  for (let i = text.indexOf(" "); i > 0; i = text.indexOf(" ", i + 1)) {
    if (Math.abs(i - text.length / 2) < Math.abs(cut - text.length / 2)) cut = i;
  }
  return cut < 0 ? text : text.slice(0, cut) + "\n" + text.slice(cut + 1);
}
