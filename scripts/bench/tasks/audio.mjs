// Browser side of the audio tool tasks (references and scorers in audio-refs.mjs). Fixtures are
// synthesized at run time and cached for the rest of one bench:models run under
// dist/bench-<port>/fixture-cache (scripts/bench/fixture-cache.mjs). Each tool's own post-processing
// comes from the shared modules its panel imports.
import { noisy } from "../metrics.mjs";
import { trimSilence, resample, decode } from "../tool-fixtures.mjs";
import { load } from "../models.mjs";
import { SPEECH_SETS, speechGaps, QUOTE_QUERIES, BLEEP_PLAN, EDIT_PLAN, plantedIndices, quoteScores, bleepScores,
  editScores, joinSteps, removedHeard, spokenErrors, BOOKS, bookArticle, QUEUES, queueSections, queueChapters,
  chapterScores, joinGaps, SOUND_KINDS, SOUND_SCENES, soundScene, synthSound, soundScores } from "./audio-refs.mjs";
import { phrases } from "/formats.js";
import { quoteKey, indexTranscript, clipBounds, findPassages, passageBounds } from "/quote-search.js";
import { editPCM, editRanges, phraseMatches, suggestedWords, repeatedWords } from "/word-edit.js";
import { bookChapters, queueText, SENTENCE_PAUSE_S } from "/book-chapters.js";
import { YAMNET, labelFrames } from "/sound-labels.js";
import { verifiedImport } from "/verified-import.js";

export const AUDIO_TASKS = new Set(["clip", "clip-proof", "bleep", "edit-audio", "find-sound", "audiobook", "listening-queue"]);
const RATE = 16000;

// A fixture built once per run: Float32 samples and a JSON reference in one file.
async function cached(key, build) {
  const url = "/fixture-cache/" + key + ".bin";
  const res = await fetch(url);
  if (res.ok) {
    const buf = await res.arrayBuffer(), n = new Uint32Array(buf, 0, 1)[0];
    const reference = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, n)));
    return { reference, pcm: new Float32Array(buf.slice(4 + n + ((4 - (n % 4)) % 4))) };
  }
  const { pcm, reference } = await build();
  const json = new TextEncoder().encode(JSON.stringify(reference)), pad = (4 - (json.length % 4)) % 4;
  const body = new Uint8Array(4 + json.length + pad + pcm.byteLength);
  new DataView(body.buffer).setUint32(0, json.length, true);
  body.set(json, 4);
  body.set(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength), 4 + json.length + pad);
  await fetch(url, { method: "POST", body });
  return { pcm, reference };
}

// Words synthesized one at a time by Kokoro and placed after seeded gaps, as for Caption.
function wordSpeech(name) {
  const set = SPEECH_SETS[name];
  return cached("speech-" + name + "-" + set.seed, async () => {
    const speak = await load("kokoro"), rate = 24000, gaps = speechGaps(set.seed, set.sentences), pieces = [], reference = [];
    let t = 0;
    for (const [k, sentence] of set.sentences.entries()) {
      for (const [i, word] of sentence.split(" ").entries()) {
        t += gaps[k][i];
        const at = Math.round(t * rate), pcm = trimSilence(await speak(word, set.voices[k % set.voices.length]), rate);
        pieces.push([at, pcm]);
        reference.push({ text: word, start: at / rate, end: (at + pcm.length) / rate });
        t = (at + pcm.length) / rate;
      }
    }
    const mix = new Float32Array(Math.ceil((t + 0.6) * rate));
    for (const [at, pcm] of pieces) mix.set(pcm, at);
    return { pcm: await resample(mix, rate, RATE), reference };
  });
}

async function speechCases(name, extra) {
  const { pcm, reference } = await wordSpeech(name), seed = SPEECH_SETS[name].seed;
  return [["clean", pcm], ["10dB", noisy(pcm, 10)]].map(([tier, input]) => ({ name: tier, seed, input, reference: { words: reference, ...extra(tier) } }));
}

// Find a Sound: synthetic sounds at known times, between or under the shipped voice samples.
const SPEECH_CLIPS = ["af_heart-draft", "am_michael-story", "bf_emma-draft", "am_adam-story", "af_sky-story", "bm_george-draft"];
async function soundCases() {
  const parts = [];
  for (const clip of SPEECH_CLIPS) parts.push(trimSilence(await decode("/examples/speech/v1/" + clip + ".mp3", RATE), RATE), new Float32Array(RATE * 0.4));
  const bed = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  parts.reduce((at, p) => (bed.set(p, at), at + p.length), 0);
  const rms = (x) => Math.sqrt(x.reduce((s, v) => s + v * v, 0) / x.length);
  const level = rms(bed);
  return SOUND_SCENES.map((scene) => {
    const { events, seconds } = soundScene(scene.seed, scene), mix = new Float32Array(seconds * RATE);
    for (let i = 0; i < mix.length; i++) mix[i] = bed[i % bed.length];
    if (!scene.overlap)
      for (const e of events) mix.fill(0, Math.max(0, Math.floor((e.start - 0.4) * RATE)), Math.min(mix.length, Math.ceil((e.end + 0.4) * RATE)));
    events.forEach((e, k) => {
      const sound = synthSound(e.kind, e.end - e.start, RATE, scene.seed + k), gain = (level / rms(sound)) * 10 ** (scene.db / 20);
      const at = Math.round(e.start * RATE);
      for (let i = 0; i < sound.length && at + i < mix.length; i++) mix[at + i] += gain * sound[i];
    });
    return { name: scene.name, seed: scene.seed, input: mix, reference: { events } };
  });
}

export async function audioFixtures(task) {
  if (task === "clip" || task === "clip-proof") return speechCases("quotes", (tier) => ({ queries: QUOTE_QUERIES[tier] }));
  if (task === "bleep") return speechCases("private", () => ({ planted: plantedIndices(SPEECH_SETS.private, BLEEP_PLAN.planted) }));
  if (task === "edit-audio") return speechCases("edits", () => ({ planted: plantedIndices(SPEECH_SETS.edits, EDIT_PLAN.planted) }));
  if (task === "find-sound") return soundCases();
  if (task === "audiobook")
    return BOOKS.map(({ name, seed, ...opts }) => {
      const { text, chapters } = bookArticle(seed, opts);
      return { name, seed, input: text, reference: { chapters } };
    });
  if (task === "listening-queue")
    return QUEUES.map(({ name, seed, ...opts }) => {
      const sections = queueSections(seed, opts);
      return { name, seed, input: sections, reference: { chapters: queueChapters(sections) } };
    });
  return null;
}

// Audiobook and Listening Queue: the panel's chapters, each sentence narrated with the default
// narrator and followed by the panel's pause, as one chapter of the saved book.
async function narrator(task) {
  const speak = await load("kokoro");
  const pause = new Float32Array(Math.round(24000 * SENTENCE_PAUSE_S));
  return async (input) => {
    const chapters = bookChapters(task === "listening-queue" ? queueText(input) : input), out = [];
    for (const sentences of chapters) {
      const parts = [];
      for (const s of sentences) parts.push(await speak(s, "af_heart"), pause);
      const pcm = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
      parts.reduce((at, p) => (pcm.set(p, at), at + p.length), 0);
      out.push({ sentences, pcm });
    }
    return out;
  };
}

// Find a Sound: the app's pinned classifier runtime and model, its label count and its one-second frames.
async function soundLabels() {
  const { AudioClassifier, FilesetResolver } = await verifiedImport(YAMNET.bundle + "audio_bundle.mjs", YAMNET.bundleSha256);
  const fileset = await FilesetResolver.forAudioTasks(YAMNET.bundle + "wasm");
  const bytes = new Uint8Array(await (await fetch(YAMNET.url)).arrayBuffer());
  if (new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)).toHex() !== YAMNET.sha256) throw Error("Sound model hash mismatch");
  const model = await AudioClassifier.createFromOptions(fileset, { baseOptions: { modelAssetBuffer: bytes }, maxResults: YAMNET.maxResults });
  return (pcm) => labelFrames(pcm, RATE, (frame, r) => model.classify(frame, r)[0].classifications[0].categories);
}

export async function audioAdapter(id, task) {
  if (id === "yamnet") return soundLabels();
  if (id === "kokoro") return narrator(task);
  throw Error("Unknown audio adapter " + id);
}

// Round trip: Moonshine, as the voice task grades, on 16 kHz audio cut near pauses as the app does.
let grader;
async function hear(pcm, rate) {
  grader ??= load("moonshine");
  const asr = await grader, input = rate === RATE ? pcm : await resample(pcm, rate, RATE);
  const cuts = window.appSpeech.speechCuts(input, RATE), texts = [];
  for (let k = 0; k + 1 < cuts.length; k++) texts.push(await asr(input.slice(cuts[k], cuts[k + 1])));
  return texts.join(" ");
}

// The saved clip in seconds, from the panel's start and end fields.
const saved = ({ start, end }) => ({ start: Math.floor(Number(start) * RATE) / RATE, end: Math.ceil(Number(end) * RATE) / RATE });

export async function audioScore(task, reference, out, input) {
  const duration = input.length / RATE;
  if (task === "clip") {
    // Clip: search the transcript and take the first hit, as the panel selects it.
    const find = indexTranscript(out);
    const spans = reference.queries.map((q) => {
      const [hit] = find(quoteKey(q).trim());
      return hit ? saved(clipBounds(hit.start, hit.end, duration)) : null;
    });
    return { ...quoteScores(reference.words, reference.queries, spans, { pad: [0.12, 0.16], duration }), words: out.length, heard: out.map((w) => w.text).join(" ") };
  }
  if (task === "clip-proof") {
    // Prove a Quote: search the passages, tap the first match, keep two seconds either side.
    const passages = phrases(out);
    const spans = reference.queries.map((q) => {
      const [hit] = findPassages(passages, out, q, false);
      return hit ? saved(passageBounds(hit, duration, false)) : null;
    });
    return { ...quoteScores(reference.words, reference.queries, spans, { pad: [2, 2], duration }), words: out.length, heard: out.map((w) => w.text).join(" ") };
  }
  if (task === "bleep") {
    // Bleep: Mark all for each name, then Mark numbers, with the default Bleep replacement.
    const marked = new Set(BLEEP_PLAN.phrases.flatMap((p) => phraseMatches(out, p)?.words ?? []));
    if (BLEEP_PLAN.numbers) suggestedWords(out, false).forEach((w) => marked.add(w));
    const edited = editPCM(input, out.filter((w) => marked.has(w)), "bleep");
    const replaced = Uint8Array.from(input, (v, i) => (edited[i] !== v ? 1 : 0));
    return { ...bleepScores(reference.words, reference.planted, replaced, RATE), marked: marked.size, heard: out.map((w) => w.text).join(" ") };
  }
  if (task === "edit-audio") {
    // Edit Audio: Mark repeats, Suggest fillers and Mark all for the phrase, then cut.
    const marked = new Set(repeatedWords(out));
    if (EDIT_PLAN.fillers) suggestedWords(out, true).forEach((w) => marked.add(w));
    EDIT_PLAN.phrases.forEach((p) => phraseMatches(out, p)?.words.forEach((w) => marked.add(w)));
    const chosen = out.filter((w) => marked.has(w)), ranges = editRanges(chosen, "cut", input.length);
    const edited = editPCM(input, chosen, "cut");
    const removed = ranges.reduce((t, [a, b]) => t + b - a, 0);
    if (edited.length !== input.length - removed) throw Error("Cut length mismatch");
    let gone = 0;
    const joins = ranges.map(([a, b]) => { const at = a - gone; gone += b - a; return at; });
    const planted = new Set(reference.planted), kept = reference.words.filter((_, i) => !planted.has(i)).map((w) => w.text).join(" ");
    const heard = await hear(edited, RATE);
    return {
      ...editScores(reference.words, reference.planted, ranges, RATE, input.length), marked: marked.size,
      joinStep: joinSteps(edited, joins), keptWer: spokenErrors(kept, heard).rate,
      removedHeard: removedHeard(reference.planted.map((i) => reference.words[i].text), kept, heard), text: heard,
    };
  }
  if (task === "find-sound") {
    // Find a Sound: search the labels for each sound's word; each match is a labelled second.
    const frames = out.map((e) => saved(passageBounds(e, duration, true))), hits = {};
    for (const kind of new Set(reference.events.map((e) => e.kind)))
      hits[kind] = findPassages(out, [], SOUND_KINDS[kind].query, true).map((m) => out.indexOf(m));
    const labels = Object.fromEntries(reference.events.map((e) => [e.kind,
      out.filter((f) => f.end > e.start && f.start < e.end).map((f) => f.text)]));
    return { ...soundScores(reference.events, frames, hits), labels };
  }
  if (task === "audiobook" || task === "listening-queue") {
    let edits = 0, count = 0;
    const heard = [];
    for (const { sentences, pcm } of out) {
      const text = await hear(pcm, 24000), e = spokenErrors(sentences.join(" "), text);
      edits += e.edits;
      count += e.count;
      heard.push(text);
    }
    const scores = chapterScores(reference.chapters, out.map((c) => c.sentences));
    return { ...scores, wer: count ? edits / count : null, ...(task === "listening-queue" && joinGaps(out.map((c) => c.pcm), 24000, reference.chapters.length - 1)),
      chapterSentences: out.map((c) => c.sentences.length), heard };
  }
  return null;
}
