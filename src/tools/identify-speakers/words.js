// Which stretch of sound belongs to which detected turn, and the words heard in each.
// The recognizer returns text without times. Giving it one turn at a time puts every
// word with the right speaker. No DOM.
// No default exports.
import { speechCuts, speechSpan } from "../speech-cuts.js";
import { SAMPLE_RATE } from "./core.js";

// A long turn is cut at its pauses, so each subtitle stays near its words.
const PIECE_SEC = 12;
// A shorter sound over somebody else, such as "mm-hm", leaves their sentence whole.
const ASIDE_SEC = 1;
// The first and last letters can lie just outside a detected turn.
const EDGE_SEC = 0.2;
// The recognizer cannot read less, and it holds no word.
const LEAST_SEC = 0.1;

// The quietest moment between two times, where one person takes over from another.
function quietest(pcm, from, to) {
  const half = Math.round(0.04 * SAMPLE_RATE);
  let best = Infinity;
  let cut = (from + to) / 2;
  for (let at = from; at <= to; at += 0.02) {
    const mid = Math.round(at * SAMPLE_RATE);
    let energy = 0;
    for (let i = Math.max(0, mid - half); i < Math.min(pcm.length, mid + half); i += 4) energy += pcm[i] * pcm[i];
    if (energy < best) {
      best = energy;
      cut = at;
    }
  }
  return cut;
}

/**
 * Share the recording out between the detected turns, so no moment is heard twice.
 * Returns [{ turn, from, to, start, end }] in order: the turn's place in `turns`, the
 * stretch to listen to, and the times its words are shown with, all in seconds.
 */
export function shareSound(turns, pcm) {
  const byStart = (a, b) => a.from - b.from || a.to - b.to;
  const all = turns.map(({ start, end, speakerId }, turn) => ({ turn, start, end, speakerId, from: start, to: end }))
    .filter((t) => t.end > t.start).sort(byStart);
  // The longest turn so far that could still cover this one.
  const covered = (t) => {
    for (const other of all) {
      if (other.start >= t.end) break;
      if (other.end - other.start <= t.end - t.start) continue;
      if (Math.min(other.end, t.end) - Math.max(other.start, t.start) > (t.end - t.start) / 2) return true;
    }
    return false;
  };
  const live = all.filter((t) => t.end - t.start >= ASIDE_SEC || !covered(t));
  // One person takes over from another while both talk. Change over at the quietest moment.
  for (let i = 0; i < live.length; i++) {
    for (let j = i + 1; j < live.length && live[j].from < live[i].to; j++) {
      if (live[j].from > live[i].from && live[j].to > live[i].to) live[i].to = live[j].from = quietest(pcm, live[j].from, live[i].to);
    }
  }
  live.sort(byStart);

  // What still overlaps is one turn inside another. The inner one has that stretch.
  const edges = [...new Set(live.flatMap((t) => [t.from, t.to]))].sort((a, b) => a - b);
  const spans = [];
  let next = 0;
  let talking = [];
  for (let e = 0; e + 1 < edges.length; e++) {
    const from = edges[e];
    const to = edges[e + 1];
    while (live[next]?.from <= from) talking.push(live[next++]);
    talking = talking.filter((t) => t.to > from);
    if (!talking.length) continue;
    const owner = talking.reduce((a, b) => (b.from > a.from || (b.from === a.from && b.to < a.to) ? b : a));
    const last = spans.at(-1);
    if (last?.owner === owner && last.to === from) last.to = to;
    else spans.push({ owner, from, to });
  }
  const whole = pcm.length / SAMPLE_RATE;
  return spans.map(({ owner, from, to }, i) => ({
    turn: owner.turn,
    from: Math.max(0, from - Math.min(EDGE_SEC, (from - (spans[i - 1]?.to ?? 0)) / 2)),
    to: Math.min(whole, to + Math.min(EDGE_SEC, ((spans[i + 1]?.from ?? whole) - to) / 2)),
    start: from === owner.from ? owner.start : from,
    end: to === owner.to ? owner.end : to,
  })).filter((s) => s.to - s.from >= LEAST_SEC);
}

/**
 * Listen to every turn. `hear` takes 16 kHz samples and resolves to { text }. `heard` keeps
 * what is done, so a second try carries on from there. Returns lines of { turn, start, end, text }.
 * A turn without words gets an empty line, and no words at all returns [].
 */
export async function hearTurns(pcm, turns, hear, { heard = new Map(), signal, progress } = {}) {
  const spans = shareSound(turns, pcm);
  const total = spans.reduce((sum, s) => sum + s.to - s.from, 0);
  const lines = [];
  let done = 0;
  const listen = async (from, to) => (await hear(pcm.slice(from, to))).text.trim();
  for (const span of spans) {
    const first = Math.round(span.from * SAMPLE_RATE);
    const last = Math.round(span.to * SAMPLE_RATE);
    const cuts = speechCuts(pcm.subarray(first, last), SAMPLE_RATE, PIECE_SEC);
    for (let i = 0; i + 1 < cuts.length; i++) {
      signal?.throwIfAborted();
      const from = first + cuts[i];
      const to = first + cuts[i + 1];
      const key = from + "-" + to;
      let text = heard.get(key);
      if (text === undefined) {
        text = await listen(from, to);
        const part = !text && speechSpan(pcm.subarray(from, to), SAMPLE_RATE);
        if (part && part[1] - part[0] >= LEAST_SEC * SAMPLE_RATE) text = await listen(from + part[0], from + part[1]);
        signal?.throwIfAborted();
        heard.set(key, text);
      }
      if (text) {
        lines.push({
          turn: span.turn,
          start: i ? from / SAMPLE_RATE : span.start,
          end: i + 2 < cuts.length ? to / SAMPLE_RATE : span.end,
          text,
        });
      }
      done += (to - from) / SAMPLE_RATE;
      progress?.(done / total);
    }
  }
  if (!lines.length) return [];
  const spoken = new Set(lines.map((l) => l.turn));
  turns.forEach(({ start, end }, turn) => {
    if (end > start && !spoken.has(turn)) lines.push({ turn, start, end, text: "" });
  });
  return lines.sort((a, b) => a.start - b.start || a.end - b.end);
}
