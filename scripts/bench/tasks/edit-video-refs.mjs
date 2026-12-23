// Known answers and scores for the Edit Video task. Pure and DOM free, so the benchmark page and
// tests/edit-video-quality.test.mjs load the same file. The truth comes from where the fixture
// placed each sound, never from a model or from the tool's own rules. All times are in seconds.
import { errors } from "../metrics.mjs";
import { rng, alignTokens, wordKey } from "../quality.mjs";
import { numberWords } from "../references-legacy.mjs";

const mean = (v) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : null);
const sum = (v) => v.reduce((a, b) => a + b, 0);

// A hesitation counts as gone when this share of its sound is gone.
export const GONE = 0.8;
// A long pause counts as shortened when at most this much of it is left, and as squeezed when the
// words either side end up closer than the shortest beat.
export const SHORT_PAUSE = 0.6;
export const SHORTEST_BEAT = 0.1;
// What an edge that was never read counts in the mean edge error, and the most one edge can add.
// Leaving misses out would make the mean worse when one more word is found.
const MISS_MS = 1000;

// ---- The recording ---------------------------------------------------------------------------
// The sounds a script needs, in order: { text, voice, kind, quiet, drop, together }.
export function soundsOf(script) {
  const one = (item, together) => ({
    kind: item.um ? "um" : "speech", text: item.um ?? item.say, voice: item.voice ?? 0, quiet: item.quiet ?? 0,
    ...(item.drop && { drop: true }), ...(together && { together: true }),
  });
  return script.flatMap((item) => (item.together ? item.together.map((x) => one(x, true)) : item.say || item.um ? [one(item)] : []));
}

// Places every sound. `lengths` holds each sound's length, in soundsOf order. Neighbours are a
// short seeded beat apart unless the script names a gap or a pause. Sounds in `together` overlap:
// the second starts a little into the first. Returns { events, pauses, length }.
export function placeSounds({ script, seed }, lengths) {
  const r = rng(seed), sounds = soundsOf(script), events = [], pauses = [];
  let at = 0.4, next = 0, silent = true;
  const put = (start) => {
    const event = { ...sounds[next], start, end: start + lengths[next] };
    next++;
    events.push(event);
    return event.end;
  };
  for (const item of script) {
    if (item.pause || item.gap) {
      const length = item.pause ?? item.gap;
      if (item.pause) pauses.push({ start: at, end: at + length });
      at += length;
      silent = true;
      continue;
    }
    if (!silent) at += 0.14 + 0.12 * r();
    silent = false;
    if (item.together) {
      const from = at;
      at = Math.max(...item.together.map((_, i) => put(from + 0.35 * i)));
    } else at = put(at);
  }
  return { events, pauses, length: at + 0.5 };
}

// ---- The edit --------------------------------------------------------------------------------
// What an edit removed, from the stretches it kept.
export function cutsOf(kept, length) {
  const cuts = [];
  let at = 0;
  for (const [from, to] of kept) {
    if (from > at) cuts.push([at, from]);
    at = Math.max(at, to);
  }
  if (at < length) cuts.push([at, length]);
  return cuts;
}
const removed = ({ start, end }, cuts) => sum(cuts.map(([a, b]) => Math.max(0, Math.min(end, b) - Math.max(start, a))));

// The kept samples, joined.
export function joinKept(pcm, kept, rate) {
  const parts = kept.map(([a, b]) => pcm.subarray(Math.round(a * rate), Math.round(b * rate)));
  const out = new Float32Array(sum(parts.map((p) => p.length)));
  parts.reduce((at, p) => (out.set(p, at), at + p.length), 0);
  return out;
}

// The edit a careful person would make: exactly the hesitations, and long pauses down to 0.3 s.
export function idealKept({ events, pauses, length }) {
  const cuts = [
    ...events.filter(isFiller).map(({ start, end }) => [start, end]),
    ...pauses.map(({ start, end }) => [start + 0.15, end - 0.15]),
  ].sort((a, b) => a[0] - b[0]);
  return cutsOf(cuts, length);
}

// Somebody else talks during a `together` hesitation, so removing it would cut into their words.
const isFiller = (e) => e.kind === "um" && !e.together;
const isSpeech = (e) => e.kind === "speech";

// "um", "uh" and "erm" are the same sound to a person reading the transcript.
const sameFiller = (text) => String(text).replace(/\b(?:u+h+|u+m+|e+r+m+|uhm)\b/gi, "um");
const tokens = (text) => spokenText(sameFiller(text)).split(" ").map(wordKey).filter(Boolean);

// The pieces that hold a phrase, by its words: [first, last], or null when too few were read.
export function findPhrase(pieces, events, phrase) {
  const ref = events.flatMap((e) => tokens(e.text).map((key) => ({ key, e })));
  const heard = pieces.flatMap((p, i) => (p.pause ? [] : tokens(p.text).map((key) => ({ key, i }))));
  const hits = alignTokens(ref.map((t) => t.key), heard.map((t) => t.key)).filter(([a]) => ref[a].e === phrase).map(([, b]) => heard[b].i);
  const wanted = ref.filter((t) => t.e === phrase).length;
  return hits.length >= wanted / 2 ? [hits[0], hits.at(-1)] : null;
}

// truth: from placeSounds. edits: the stretches kept after each action, on its own:
// { fillers, pauses, both, phrase }. phrase is null when its words could not be found.
export function editScores(truth, edits) {
  const { events, pauses, length } = truth;
  const cuts = Object.fromEntries(Object.entries(edits).map(([k, kept]) => [k, kept && cutsOf(kept, length)]));
  const ums = events.filter(isFiller), speech = events.filter(isSpeech), drop = events.find((e) => e.drop);
  const touches = ([a, b], spans) => spans.some((s) => Math.min(b, s.end) - Math.max(a, s.start) >= 0.05);
  const speechCut = (list, spans = speech) => 1000 * sum(spans.map((s) => removed(s, list)));

  const left = ums.map((u) => u.end - u.start - removed(u, cuts.fillers));
  const gone = ums.filter((u, i) => left[i] <= (1 - GONE) * (u.end - u.start)).length;
  const beats = pauses.map((p) => p.end - p.start - removed(p, cuts.pauses));
  const wrong = [...cuts.fillers.filter((c) => !touches(c, ums)), ...cuts.pauses.filter((c) => !touches(c, pauses))];
  return {
    fillers: ums.length, fillerRecall: ums.length ? gone / ums.length : null,
    fillerLeftMs: ums.length ? 1000 * mean(left) : null,
    pauses: pauses.length, pauseRecall: pauses.length ? beats.filter((b) => b <= SHORT_PAUSE).length / pauses.length : null,
    squeezed: beats.filter((b) => b < SHORTEST_BEAT).length,
    falseCuts: wrong.length, speechCutMs: speechCut(cuts.both),
    // Where they were, for reading a result by eye. Never a score.
    falseSpans: wrong,
    ...(drop && {
      phraseRemoved: cuts.phrase ? removed(drop, cuts.phrase) / (drop.end - drop.start) : 0,
      phraseSpillMs: cuts.phrase ? speechCut(cuts.phrase, speech.filter((s) => s !== drop)) : 0,
    }),
  };
}

// ---- The words -------------------------------------------------------------------------------
// Written text as the words a narrator says: digits to words, a few abbreviations spelled out,
// markup dropped. Applied to both sides of a word error rate.
const ABBREVIATIONS = { dr: "doctor", mr: "mister", approx: "approximately", etc: "et cetera", ok: "okay" };
function spokenText(text) {
  return String(text)
    .toLowerCase()
    .replace(/(\d),(\d{3})\b/g, "$1$2")
    .replace(/(\d+)\.(\d+)/g, (_, a, b) => numberWords(Number(a)) + " point " + [...b].map((d) => numberWords(Number(d))).join(" "))
    .replace(/\d+/g, (d) => " " + numberWords(Number(d)) + " ")
    .replace(/%/g, " percent")
    .replace(/[a-z]+/g, (w) => ABBREVIATIONS[w] ?? w)
    .replace(/[^a-z' ]+/g, " ")
    .replace(/'/g, "")
    .replace(/\s+/g, " ")
    .trim();
}
// Word error rate of what was heard against what was written, both as spoken words.
const spokenErrors = (written, heard) => errors(spokenText(written), spokenText(heard) || "");

// Two people talking at once have no single right order, so those recordings get no word score.
const inOrder = ({ events }) => !events.some((e) => e.together);

// The transcript against the script, hesitations included, and how far the first and last word of
// each phrase sit from the phrase's own sound. A phrase whose edge word was not read counts MISS_MS.
export function wordScores(truth, pieces) {
  if (!inOrder(truth)) return { wer: null, edgeMs: null };
  const words = pieces.filter((p) => !p.pause);
  const ref = truth.events.flatMap((e) => tokens(e.text).map((key, i, all) => ({ key, first: !i && e.start, last: i === all.length - 1 && e.end })));
  const heard = words.flatMap((w) => tokens(w.text).map((key) => ({ key, w })));
  const at = new Map(alignTokens(ref.map((t) => t.key), heard.map((t) => t.key)));
  const offs = ref.flatMap((t, i) => {
    const w = heard[at.get(i)]?.w, off = (a, b) => (w ? Math.min(MISS_MS, 1000 * Math.abs(a - b)) : MISS_MS);
    return [...(t.first === false ? [] : [off(w?.start, t.first)]), ...(t.last === false ? [] : [off(w?.end, t.last)])];
  });
  return {
    wer: spokenErrors(sameFiller(truth.events.map((e) => e.text).join(" ")), sameFiller(words.map((w) => w.text).join(" "))).rate,
    edgeMs: mean(offs),
  };
}

// What a separate recognizer heard in the finished edit against the words that should be left.
export const keptText = ({ events }) => events.filter(isSpeech).map((e) => e.text).join(" ");
export const keptErrors = (truth, heard) => (inOrder(truth) ? spokenErrors(keptText(truth), heard).rate : null);

// ---- Score records (scripts/bench/scores.mjs) ------------------------------------------------
const FIELDS = [
  ["filler_recall", "fillerRecall", "ratio", "higher"], ["filler_left_ms", "fillerLeftMs", "ms", "lower"],
  ["pause_recall", "pauseRecall", "ratio", "higher"], ["squeezed_pauses", "squeezed", "count", "lower"],
  ["false_cuts", "falseCuts", "count", "lower"], ["speech_cut_ms", "speechCutMs", "ms", "lower"],
  ["phrase_removed", "phraseRemoved", "ratio", "higher"], ["phrase_spill_ms", "phraseSpillMs", "ms", "lower"],
  ["transcript_wer", "wer", "ratio", "lower"], ["phrase_edge_ms", "edgeMs", "ms", "lower"],
  ["kept_wer", "keptWer", "ratio", "lower"], ["kept_wer_ideal", "idealWer", "ratio", "none"],
];
// A case without hesitations or pauses has nothing to find, so it makes no recall record.
export const editVideoQuality = (scores) => FIELDS.flatMap(([metric, field, unit, better]) =>
  scores.filter((s) => s[field] != null).map((s) => ({ metric: metric + "." + s.name, value: s[field], unit, better, seed: s.seed })));

const pct = (v) => (v == null ? "—" : Math.round(100 * v) + "%");
export const EDIT_VIDEO_SCORECARD = { "edit-video": ["Hesitations and pauses found",
  (s) => pct(s.fillerRecall) + " and " + pct(s.pauseRecall) + " (" + s.falseCuts + " false cuts, " + Math.round(s.speechCutMs) + " ms of speech cut)"] };
