// Turn a recognizer's text for one stretch of audio into subtitle cues. The
// recognizer returns words without times, so each cue is timed from the audio:
// punctuation is matched to the pauses, and the words in between are spread
// over the sound by length. Shared with packages/tooldrawer
// (scripts/sync-cli-shared.mjs); measured in docs/parity.md.
import { endsPhrase, phrases } from "./formats.js";
import { continuesSentence } from "./voice-boundary.js";

// Two lines of 42 characters, on screen for at most seconds enough to read them.
export const MAX_LINE = 42, MAX_CUE_CHARS = 84, MAX_CUE_SECONDS = 7;
const LINGER = 0.25, SHORTEST = 1;
// Words said after a silence this long start a cue of their own, even without a
// full stop. In one cue they would be on screen before they are said.
const LONG_PAUSE = 1;
const FRAME = 100; // per second
const MIN_SOUND = 4; // 40 ms of sound can stand alone

// Compare times at subtitle precision. Subtracting fractional seconds can
// otherwise put a full second just below the threshold for a new cue.
const roundTime = seconds => Math.round(seconds * 1000) / 1000;

// Splitting right after one of these leaves it hanging at the end of a cue.
const HANGING = /^(?:an?|and|as|at|but|by|for|from|her|his|if|in|is|its|my|of|on|or|our|so|that|the|their|this|to|was|were|will|with|your)$/i;

// Map each frame of sound back to its position in the original recording.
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
  const floor = sorted[Math.floor(frames * 0.1)];
  let peak = sorted[Math.floor(frames * 0.99)];
  // A brief reply can occupy less than 1% of a long recording. Look for
  // enough louder frames to hold it without trusting a single peak.
  if (peak - floor < 12) peak = Math.max(peak, sorted.at(-MIN_SOUND) ?? peak);
  // When the levels are still too close, exclude only clear silence.
  const quiet = peak - floor < 12 ? peak - 40
    : Math.max(peak - 40, Math.min(peak - 12, floor + 0.35 * (peak - floor)));
  // Zero samples measure -120 dB with the offset in the level calculation.
  const threshold = quiet > -120 ? 10 ** (quiet / 20) : 0;
  const time = sample => Math.round(sample * 1000 / rate) / 1000;
  const spans = [];
  for (let f = 0; f < frames; ) {
    if (level[f] <= quiet) { f++; continue; }
    let start = f++ * hop;
    while (f < frames && level[f] > quiet) f++;
    let end = Math.min(pcm.length, f * hop);
    // Count partial frames at both edges or a full second of silence
    // between them can look like 990 ms.
    while (start < end && Math.abs(pcm[start]) < threshold) start++;
    while (end > start && Math.abs(pcm[end - 1]) < threshold) end--;

    // Keep a brief consonant close to its vowel. Two clicks with silence
    // between them still don't make a sustained sound.
    const sustained = time(end - start) >= MIN_SOUND / FRAME;
    const last = spans.at(-1);
    const gap = last ? time(start - last.end) : Infinity;
    if (gap < 0.08 || (gap < 0.12 && (!sustained || !last.sustained))) {
      last.end = end;
      last.sustained ||= sustained;
    } else spans.push({ start, end, sustained });
  }
  // Skip isolated bursts, including clicks left by noise removal. If the
  // entire clip is brief, keep what we heard.
  const speech = spans.filter(span => span.sustained);
  const sound = [], pauses = [];
  // A sound confined to the final sample still needs one subtitle tick.
  const latestStart = Math.max(0, time(pcm.length) - 0.001);
  for (const { start, end } of speech.length ? speech : spans) {
    if (sound.length) pauses.push({ at: sound.length, duration: roundTime(time(start) - sound.at(-1).end) });
    for (let i = Math.floor(start / hop) * hop; i < end; i += hop) {
      const at = Math.min(time(Math.max(start, i)), latestStart);
      sound.push({ start: at, end: time(Math.min(end, i + hop)) });
    }
  }
  return { sound, pauses };
}

// Give every word a start and an end.
function timeWords(words, { sound, pauses }) {
  // Digits are read out, so they take longer than a letter.
  const spoken = [0];
  for (const { text } of words) spoken.push(spoken.at(-1) + 1 + text.replace(/\d/g, "0000").length);
  const pace = sound.length / spoken.at(-1);
  // Match word boundaries to pauses, in order. A match scores for punctuation
  // and a long pause, and costs for a pace far from this recording's own.
  const nodes = [{ word: 0, at: 0, score: 0 }];
  for (const pause of pauses) {
    // A long pause is stronger evidence for a full stop than a hesitation
    // inside a word. An unpunctuated break still gets the pause alone.
    const weight = Math.min(1, 2 * pause.duration);
    for (let k = 1; k < words.length; k++) {
      const stop = words[k - 1].stop;
      nodes.push({ word: k, at: pause.at, gain: stop + (1 + stop) * weight - 0.4 });
    }
  }
  nodes.push({ word: words.length, at: sound.length, gain: 0 });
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
  const breaks = pauses.filter(p => p.duration >= LONG_PAUSE);
  for (let node = nodes.at(-1); node.from; node = node.from) {
    const { from } = node, share = (node.at - from.at) / (spoken[node.word] - spoken[from.word]);
    for (let k = from.word; k < node.word; k++) {
      let a = from.at + (spoken[k] - spoken[from.word]) * share, b = from.at + (spoken[k + 1] - spoken[from.word]) * share;
      // Nobody stops this long inside a word. Keep the side that holds more of it.
      for (const { at } of breaks) if (a < at && at < b) at - a < b - at ? a = at : b = at;
      // Start on the first frame after a pause and end just past the last
      // frame before it, allowing for roundoff in the word shares.
      words[k].start = sound[Math.floor(a + 1e-6)].start;
      words[k].end = sound[Math.ceil(b - 1e-6) - 1].end;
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
  const groups = [], seconds = pcm.length / rate;
  let from = 0;
  for (let k = 0; k < words.length; k++) {
    const next = words[k + 1];
    if (next && words[k].stop !== 2 && roundTime(next.start - words[k].end) < LONG_PAUSE) continue;
    for (const part of split(words.slice(from, k + 1))) {
      // A short answer can stay on screen during the silence after it.
      // Join it only if it would flash before the next cue or the file ends.
      const last = groups.at(-1);
      const brief = last && (roundTime(part[0].start - last[0].start) < SHORTEST
        || (part.at(-1) === words.at(-1) && roundTime(seconds - part[0].start) < SHORTEST));
      if (brief && roundTime(part[0].start - last.at(-1).end) < LONG_PAUSE && fits([...last, ...part])) last.push(...part);
      else groups.push(part);
    }
    from = k + 1;
  }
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

// The recognizer supplies start and end times for every word. A line-length
// cut can leave just the last word flashing on screen. Keep it with the
// preceding phrase if both fit on two lines and there was no pause.
export function timedSubtitleCues(words) {
  const cues = [];
  for (const cue of phrases(words)) {
    const last = cues.at(-1);
    if (last && cue.end - cue.start < SHORTEST && !/\s/.test(cue.text) &&
        cue.start - last.end <= LINGER && !endsPhrase(last.text) && fits([last, cue])) {
      last.text += " " + cue.text;
      last.end = cue.end;
    } else cues.push(cue);
  }
  return cues;
}
