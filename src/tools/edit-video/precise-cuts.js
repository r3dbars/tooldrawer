// Finds hesitations and pauses that are safe to remove in one tap. Everything
// here is conservative: when a guard is unsure, the sound stays in the video
// and the word stays editable by hand. English only.
//
// pcm is mono 16 kHz. Tracks and probabilities hold one value per 10 ms frame.
// The models are passed in, so this file never loads one.
const RATE = 16000;
const FRAME = 160;

const HESITATION = /^(?:uh+|um+|ah+|erm|uhm)[\p{P}]*$/iu;
const EXCLAMATION = /^ah/i;
const DIGIT = /\d/;
const SENTENCE_BREAK = /[.,!?…]$/;
const JOINING_WORD = /^(and|but|so|or|then)$/i;

const SHORTEST_GAP = 0.54;
const QUIET_GAP = 0.62;
const LONG_GAP = 0.71;
const SHORTEST_CUT = 0.4;

const ms = (t) => Math.round(t * 1000) / 1000;
const frame = (t) => Math.round(t * 100);
const pauseCut = (start, end) => ({ start, end, pause: true, text: "" });

// The quietest millisecond near a cut, leaning slightly outward (side is -1 at
// the start of a cut and 1 at the end).
function quiet(pcm, time, side) {
  if (time < 0.01) return time;
  const center = Math.round(time * 1000);
  const last = Math.min(Math.floor(pcm.length / 16) - 3, center + 44);
  let best = time, cost = Infinity;
  for (let i = Math.max(4, center - 43); i < last; i++) {
    let sum = 0;
    for (let j = i * 16 - 48; j < i * 16 + 48; j++) sum += (pcm[j] * 32768) ** 2;
    const score = 10 * Math.log10(sum / 96 + 1) + ((i - center - side * 13) / 12) ** 2;
    if (score < cost) {
      cost = score;
      best = i / 1000;
    }
  }
  return best;
}

// Fits a hesitation's edges to the sound (p is the chance of a hesitation).
function refine(pcm, words, i, p) {
  const { start, end } = words[i];
  let a = frame(start), b = frame(end);
  while (a > 0 && p[a - 1] > 0.38 && start - a / 100 < 0.1) a--;
  while (b < p.length && p[b] > 0.38 && b / 100 - end < 0.42) b++;
  // Word timing sometimes attaches the first syllable of the next word to a
  // short hesitation. Stop at a decisive ending in the sound instead.
  if (end - start < 0.6) {
    let peak = 0, stop = 0;
    for (let j = Math.max(0, frame(start) - 10); j <= frame(end); j++) {
      if (p[j] > 0.45) {
        peak++;
      } else {
        if (peak >= 9 && (j - peak) / 100 < start + 0.12 && j / 100 > start + 0.065) stop = j;
        peak = 0;
      }
    }
    if (stop && end - stop / 100 > 0.15 && !p.subarray(stop + 2, frame(end)).some((v) => v >= 0.4)) b = stop;
  }
  // A very short word can be timed just after a sustained hesitation. Move it
  // only into an unclaimed gap, never across the previous word.
  if (end - start <= 0.15 && !p.subarray(frame(start), frame(end)).some((v) => v >= 0.4)) {
    let stop = frame(start);
    while (stop > 0 && frame(start) - stop < 8 && p[stop - 1] < 0.7) stop--;
    let onset = stop;
    while (onset > 0 && p[onset - 1] >= 0.7) onset--;
    if (stop - onset >= 12 && frame(start) - onset <= 50 && onset / 100 >= (words[i - 1]?.end ?? 0) + 0.04) {
      a = onset;
      b = stop;
    }
  }
  // "Ah!" is often a reaction, not a hesitation. Its spelling alone is not
  // enough: some of the sound has to agree. A faint "uh" or "um" still counts.
  if (EXCLAMATION.test(words[i].text) && !p.subarray(a, b).some((v) => v > 0.38)) return null;
  const from = ms(Math.max(0, (words[i - 1]?.end ?? 0) - 0.012, quiet(pcm, a / 100, -1)));
  const to = ms(Math.min(pcm.length / RATE, (words[i + 1]?.start ?? Infinity) + 0.01, quiet(pcm, b / 100, 1)));
  return to - from > 0.06 ? { start: from, end: to, index: i } : null;
}

// Energy of each whole 10 ms frame in [from, to), clipped to the recording.
function energies(pcm, from, to) {
  const levels = [];
  const last = Math.min(Math.floor(pcm.length / FRAME), to);
  for (let i = Math.max(0, from); i < last; i++) {
    let power = 0;
    for (let j = i * FRAME; j < (i + 1) * FRAME; j++) power += pcm[j] * pcm[j];
    levels.push(power);
  }
  return levels;
}

const loudest = (levels) => levels.slice().sort((x, y) => x - y)[Math.floor(0.9 * levels.length)];
const middle = (tracks, i) => tracks.map((track) => track[i]).sort((x, y) => x - y)[1];

// True when the detectors hear almost no speech between two words and the gap
// is far quieter than the talking around it.
function lowSpeech(pcm, from, to, tracks) {
  const start = frame(from) + 7, end = frame(to) - 7;
  let sustained = 0, sum = 0;
  for (let i = start; i < end; i++) {
    const score = middle(tracks, i);
    sum += score;
    sustained = score > 0.5 ? sustained + 1 : 0;
    if (sustained >= 4) return false;
  }
  const inside = loudest(energies(pcm, start, end)) || 0;
  const around = loudest(energies(pcm, start - 115, end + 115)) || 0;
  return sum < 0.25 * (end - start) && inside < 0.063 * around;
}

// A word about 7 dB below the talking around it fades into the room, so its
// end is timed too early and a natural beat after it looks longer than it is.
function besideQuietWord(pcm, prev, next) {
  const around = loudest(energies(pcm, frame(prev.end) - 115, frame(next.start) + 115)) || 0;
  return [prev, next].some((word) => (loudest(energies(pcm, frame(word.start), frame(word.end))) || 0) < 0.2 * around);
}

// A gap of 0.71 seconds or more: the longest stretch without speech.
function longPause(from, to, [silero, marble, fire]) {
  const a = frame(from) + 8, b = frame(to) - 8;
  let left = 0, right = 0, start = a, pair = 0, single = 0;
  for (let i = a; i < b; i++) {
    pair += silero[i] + fire[i];
    single += marble[i];
    if ((silero[i] + fire[i] + marble[i]) / 3 >= 0.63) start = i + 1;
    if (i + 1 - start > right - left) {
      left = start;
      right = i + 1;
    }
  }
  if (pair > 1.16 * (b - a) || single > 0.78 * (b - a)) return null;
  const s = ms(Math.max(from + 0.13, from + 0.11 + (left - a) / 100));
  const e = ms(Math.min(to - 0.13, from + 0.05 + (right - a) / 100));
  if (ms(e - s) < 0.45) return null;
  // A quiet word can disappear in the average over a long, noisy gap. Keep the
  // gap if two detectors hear speech together for about 80 ms.
  let votes = 0;
  for (let i = frame(s); i < frame(e); i++) {
    const agreeing = Number(silero[i] >= 0.75) + Number(fire[i] >= 0.75) + Number(marble[i] >= 0.75);
    votes = agreeing >= 2 ? votes + 1 : 0;
    if (votes >= 8) return null;
  }
  return pauseCut(s, e);
}

// True when a cut starts within 100 ms of 200 ms or more of clear speech that
// the transcript left out, and one detector still hears speech in every frame
// of the cut. A false start can fade out this way, too quietly for the others.
function trailsSpeech(from, cut, tracks) {
  const start = frame(cut.start), end = frame(cut.end);
  if (!tracks.some((track) => track.subarray(start, end).every((v) => v >= 0.5))) return false;
  let run = 0, stop = -Infinity;
  for (let i = frame(from); i < start; i++) {
    run = (tracks[0][i] + tracks[1][i] + tracks[2][i]) / 3 >= 0.63 ? run + 1 : 0;
    if (run >= 20) stop = i + 1;
  }
  return start - stop <= 10;
}

function pauseBetween(pcm, prev, next, tracks) {
  const from = prev.end, to = next.start, gap = ms(to - from);
  if (gap >= LONG_GAP) {
    const cut = longPause(from, to, tracks);
    // Leave a little more room at the next hesitation, which may be cut too.
    if (cut && gap <= 1.1 && HESITATION.test(next.text)
      && cut.start === ms(from + 0.13) && cut.end === ms(to - 0.13)
      && lowSpeech(pcm, from, to, tracks)) {
      cut.start = ms(from + 0.1);
      cut.end = ms(to - 0.16);
    }
    return cut;
  }
  // A shorter gap has to follow a natural break. Numbers keep their rhythm.
  if (DIGIT.test(prev.text + next.text) || HESITATION.test(prev.text)) return null;
  if (!SENTENCE_BREAK.test(prev.text) && !JOINING_WORD.test(prev.text)) return null;
  if (!lowSpeech(pcm, from, to, tracks)) return null;
  // Split what stays of the break between both words.
  const margin = Math.max(0.07, Math.min(0.1, (gap - SHORTEST_CUT) / 2));
  return pauseCut(ms(from + margin), ms(to - margin));
}

// The best 400 ms inside a gap of 0.6 to 1.05 seconds the rule above left
// alone. It stays 100 ms clear of both words and never splits one.
function quietInterior(pcm, prev, next, tracks) {
  const a = frame(prev.end), b = frame(next.start);
  if (b - a < 60 || b - a > 105 || DIGIT.test(prev.text + next.text)) return null;
  const origin = Math.max(0, a - 110);
  const levels = energies(pcm, origin, b + 110);
  const loud = loudest(levels);
  let best = null, cost = Infinity;
  for (let left = a + 10; left + 40 <= b - 10; left++) {
    let sum = 0, peak = 0, run = 0, hot = 0;
    for (let i = left - 2; i < left + 42; i++) {
      const score = middle(tracks, i);
      sum += score;
      run = score > 0.6 ? run + 1 : 0;
      peak = Math.max(peak, run);
      if (score > 0.55) hot++;
    }
    const power = loudest(levels.slice(left - origin - 2, left - origin + 42));
    if (peak >= 4 || hot > 5 || sum >= 0.29 * 44 || !(power < 0.1 * loud)) continue;
    const score = sum / 44 + power / loud + 0.008 * Math.abs(left + 20 - (a + b) / 2);
    if (score < cost) {
      cost = score;
      best = pauseCut(left / 100, (left + 40) / 100);
    }
  }
  return best;
}

// words: [{ text, start, end }] in order, in seconds.
// acoustic(candidates) resolves to hesitation probabilities per frame.
// voice() resolves to three speech tracks: [silero, marble, fire].
// laughter(start, end) and overlap(start, end) resolve to true to keep a span.
// Returns the words with hesitations marked `filler` and pauses added as
// `pause` pieces, plus how many cuts were held back.
export async function detectCuts(pcm, words, { acoustic, voice, laughter, overlap, progress }) {
  const candidates = [], gaps = [], events = [], blocked = [];
  words.forEach((word, i) => {
    const next = words[i + 1];
    // A pause needs a word on both sides. The start and end of the video may be
    // an intro, music or a shot somebody wants, so nothing here ever cuts them.
    // "Uh huh" is a reply, and a long sound may be more than a hesitation.
    if (HESITATION.test(word.text) && !/^huh/i.test(next?.text ?? "") && word.end - word.start <= 0.95) candidates.push(i);
    const gap = next ? ms(next.start - word.end) : 0;
    if (gap >= QUIET_GAP || gap >= SHORTEST_GAP && !besideQuietWord(pcm, word, next)) gaps.push([word, next]);
  });
  if (candidates.length) {
    const prob = await acoustic(candidates.map((i) => words[i]));
    for (const i of candidates) {
      const cut = refine(pcm, words, i, prob);
      if (cut) events.push(cut);
    }
  }
  if (gaps.length) {
    const tracks = await voice();
    for (const [prev, next] of gaps) {
      const cut = pauseBetween(pcm, prev, next, tracks) ?? quietInterior(pcm, prev, next, tracks);
      if (!cut || await laughter(prev.end, next.start)) continue;
      // A second voice here also protects a neighbouring edit, even if this pause stays.
      if (trailsSpeech(prev.end, cut, tracks)) {
        if (await overlap(cut.start, cut.end)) blocked.push(cut);
      } else events.push(cut);
    }
  }
  events.sort((a, b) => a.start - b.start);
  for (const [i, cut] of events.entries()) {
    progress(i / events.length);
    if (await overlap(cut.start, cut.end)) blocked.push(cut);
  }
  const pieces = words.slice();
  let held = 0, last = 0;
  for (const cut of events) {
    if (cut.pause) {
      cut.start = Math.max(cut.start, ms(last + 0.06));
      if (ms(cut.end - cut.start) < SHORTEST_CUT) continue;
    }
    const { start, end, index } = cut;
    const crosses = words.some((w, i) => i !== index && Math.min(w.end, end) - Math.max(w.start, start) >= 0.05);
    if (start < last || crosses || blocked.some((w) => w.start - end < 0.12 && start - w.end < 0.12)) {
      held++;
      continue;
    }
    if (cut.pause) pieces.push(cut);
    else pieces[index] = { ...words[index], start, end, filler: true };
    last = end;
  }
  return { pieces: pieces.sort((a, b) => a.start - b.start), held };
}
