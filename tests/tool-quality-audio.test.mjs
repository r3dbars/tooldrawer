// Offline checks for the audio tool tasks: the panels and the benchmark share the same modules,
// the seeded references hold, and the scorers measure what they claim. The benchmark itself
// (npm run bench:models) needs Chrome and network.
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { SPEECH_SETS, speechGaps, QUOTE_QUERIES, BLEEP_PLAN, EDIT_PLAN, plantedIndices, phraseSpan, quoteScores,
  bleepScores, editScores, joinSteps, removedHeard, numberWords, spokenText, spokenErrors, BOOKS, bookArticle, QUEUES,
  queueSections, queueChapters, chapterScores, joinGaps, SOUND_KINDS, SOUND_SCENES, soundScene, synthSound, soundScores,
  AUDIO_QUALITY, AUDIO_SCORECARD, AUDIO_DEADLINES, MISS_MS } from "../scripts/bench/tasks/audio-refs.mjs";
import { indexTranscript, quoteKey, clipBounds, findPassages, passageBounds } from "../src/tools/quote-search.js";
import { editPCM, editRanges, phraseMatches, suggestedWords, repeatedWords } from "../src/tools/word-edit.js";
import { bookChapters, queueText, CHAPTER_CHARS, SENTENCE_PAUSE_S } from "../src/tools/book-chapters.js";
import { YAMNET, labelFrames } from "../src/tools/sound-labels.js";
import { phrases } from "../src/tools/formats.js";
import { TOOL_METRICS, PENDING, SHIPPED, toolOf } from "../scripts/bench/tool-metrics.mjs";
import { benchScores } from "../scripts/bench/scores.mjs";
import { formatScorecard } from "../scripts/bench/scorecard.mjs";
import { validateScore } from "../scripts/loop/contracts.mjs";
import { speechWindows, chunkWords } from "../src/tools/inference.js";
import { code, body, declares, assertCalls, assertShared } from "./shared-code.mjs";
import { assertImported } from "./shared-code.mjs";

const read = (f) => readFileSync(f, "utf8");
const TOOLS = ["clip", "clip-proof", "bleep", "edit-audio", "find-sound", "audiobook", "listening-queue"];

// Reference words with made-up but plausible times: 0.3 s words after the set's seeded gaps,
// each sentence ending in a period as the recognizer writes it.
function timedWords(name) {
  const set = SPEECH_SETS[name], gaps = speechGaps(set.seed, set.sentences), words = [];
  let t = 0;
  set.sentences.forEach((s, k) => s.split(" ").forEach((text, i, all) => {
    t += gaps[k][i];
    words.push({ text: text + (i === all.length - 1 ? "." : ""), start: t, end: t + 0.3 });
    t += 0.3;
  }));
  return { words, duration: t + 0.6 };
}

test("the audio panels and the benchmark share the same modules", () => {
  const uses = {
    "src/tools/workflow-audio.js": ["./word-edit.js", "./quote-search.js", "./sound-labels.js"],
    "src/tools/sound.js": ["./quote-search.js", "./book-chapters.js"],
    "src/tools/workflow-text.js": ["./book-chapters.js"],
  };
  for (const [file, mods] of Object.entries(uses)) for (const mod of mods) assert.ok(read(file).includes('from "' + mod + '"'), file + " imports " + mod);
  const bench = read("scripts/bench/tasks/audio.mjs"), run = read("scripts/bench/run.mjs");
  for (const mod of ["quote-search", "word-edit", "book-chapters", "sound-labels", "formats"]) {
    assert.ok(bench.includes('from "/' + mod + '.js"'), "bench imports " + mod);
    if (mod !== "formats") assert.ok(run.includes('"' + mod + '.js"'), "run.mjs serves " + mod);
  }
  // book-chapters.js imports these, so the page must serve them too.
  for (const dep of ["voice-sentences.js", "voice-boundary.js"]) assert.ok(run.includes('"' + dep + '"'), "run.mjs serves " + dep);
  // The audio task imports verified-import.js on both virtual fixture origins.
  // Its parent-relative imports resolve outside the flat /tools module mapping.
  for (const [, dep] of read("src/tools/verified-import.js").matchAll(/from "\.\.\/([^"]+)"/g)) {
    for (const loader of ["scripts/bench/run.mjs", "scripts/parity/inputs.mjs"]) {
      assert.ok(read(loader).includes(`path === "${dep}"`) && read(loader).includes(`path: "src/${dep}"`),
        loader + " serves " + dep);
    }
  }
  // The panels no longer keep their own copies of the shared logic.
  assert.ok(!/function indexTranscript|area\.value\.length > 30000|> 2400/.test(read("src/tools/sound.js")));
  assert.ok(!/export function editPCM|yamnet\.tflite|maxResults: 4/.test(read("src/tools/workflow-audio.js")));
  assert.ok(!read("src/tools/workflow-text.js").includes('"Chapter " + (i + 1)'));
  // Pinned model and settings the bench reads from the same place.
  assert.equal(YAMNET.maxResults, 4);
  assert.match(YAMNET.sha256, /^[0-9a-f]{64}$/);
  assert.equal(CHAPTER_CHARS, 2400);
  assert.equal(SENTENCE_PAUSE_S, 0.18);
});

// Each panel step and the bench call the shared functions with the same inputs, write no
// threshold inline and keep no local copy of a shared name. A panel that pads a clip inline,
// searches with a plain substring, matches fillers with its own pattern, keeps its own context
// or pause, or reads speech in its own windows fails here.
const AUDIO_SHARED = ["quoteKey", "indexTranscript", "clipBounds", "findPassages", "passageBounds", "editPCM", "editRanges",
  "phraseMatches", "suggestedWords", "repeatedWords", "bookChapters", "queueText", "CHAPTER_CHARS", "BOOK_CHARS",
  "SENTENCE_PAUSE_S", "YAMNET", "labelFrames", "phrases", "speechWindows", "chunkWords", "joinWindow", "trimPauses"];
test("each audio panel step calls the shared code the benchmark scores", () => {
  const sound = code("src/tools/sound.js"), studio = code("src/tools/workflow-audio.js"), text = code("src/tools/workflow-text.js");
  const bench = code("scripts/bench/tasks/audio.mjs"), models = code("scripts/bench/models.mjs");
  for (const [src, where] of [[sound, "sound.js"], [studio, "workflow-audio.js"], [text, "workflow-text.js"], [bench, "tasks/audio.mjs"], [models, "models.mjs"]])
    for (const name of AUDIO_SHARED) assert.ok(!declares(src, name), `${where} defines its own ${name}; import the shared one`);
  for (const [src, where] of [[sound, "sound.js"], [studio, "workflow-audio.js"], [text, "workflow-text.js"], [bench, "tasks/audio.mjs"], [models, "models.mjs"]])
    assertImported(src, AUDIO_SHARED, where);

  // Clip: the whole-word search and the padded span of the chosen hit.
  const clip = body(sound, "clip");
  assertCalls(body(clip, "choose"), "clipBounds", "a, b, duration", "Clip choose()");
  assert.match(body(clip, "choose"), /start\.value = span\.start;\s*end\.value = span\.end;/, "Clip saves the shared span");
  assertCalls(body(clip, "render"), "quoteKey", "search.value", "Clip render()");
  assertCalls(body(clip, "render"), "indexTranscript", "words", "Clip render()");
  assertShared(body(clip, "choose"), [], "Clip choose()");
  const score = body(bench, "audioScore");
  assertCalls(score, "indexTranscript", "out", "bench Clip");
  assertCalls(score, "clipBounds", "hit.start, hit.end, duration", "bench Clip");

  // Prove a Quote and Find a Sound: passages from phrases(), findPassages, passageBounds.
  const filter = body(body(studio, "clips"), "filter");
  assertCalls(filter, "findPassages", "events, words, q.value, sound", "clips filter()");
  assertCalls(filter, "passageBounds", "e, pcm.length / rate, sound", "clips filter()");
  assertShared(filter, [], "clips filter()");
  assertCalls(body(studio, "audioWorkflow"), "phrases", "words", "audioWorkflow()");
  assert.match(body(studio, "audioWorkflow"), /clips\(ctx, pcm, passages, false, words\)/, "Prove a Quote searches the phrases");
  assertCalls(score, "phrases", "out", "bench Prove a Quote");
  assertCalls(score, "findPassages", "passages, out, q, false", "bench Prove a Quote");
  assertCalls(score, "passageBounds", "hit, duration, false", "bench Prove a Quote");
  assertCalls(score, "findPassages", "out, [], SOUND_KINDS[kind].query, true", "bench Find a Sound");
  assertCalls(score, "passageBounds", "e, duration, true", "bench Find a Sound");

  // Bleep and Edit Audio: the marking helpers and editPCM on the marked words.
  const modify = body(studio, "modify");
  assertCalls(modify, "editPCM", /^pcm, words\.filter\(\(w\) => marked\.has\(w\)\), cut \? "cut" : mode\.value$/, "modify()");
  assertCalls(modify, "phraseMatches", "words, find.value", "modify()");
  assertCalls(modify, "suggestedWords", "words, cut", "modify()");
  assertCalls(modify, "repeatedWords", "words", "modify()");
  assert.ok(!/\.test\(w\.text\)|\/\^\(uh|\\bum/.test(modify), "modify() matches words with its own pattern");
  assertShared(modify, [], "modify()");
  assertCalls(score, "editPCM", /^input, out\.filter\(\(w\) => marked\.has\(w\)\), "bleep"$/, "bench Bleep");
  assertCalls(score, "editPCM", "input, chosen, \"cut\"", "bench Edit Audio");
  assertCalls(score, "suggestedWords", "out, false", "bench Bleep");
  assertCalls(score, "suggestedWords", "out, true", "bench Edit Audio");
  assertCalls(score, "repeatedWords", "out", "bench Edit Audio");
  assertShared(score, [], "bench audioScore()");

  // Find a Sound: the pinned runtime and model, the label count and one-second frames.
  const sounds = body(studio, "sounds");
  assertCalls(sounds, "verifiedImport", 'cdn + "audio_bundle.mjs", YAMNET.bundleSha256', "sounds()");
  assertCalls(sounds, "modelBytes", "YAMNET.url, YAMNET.sha256, YAMNET.bytes, ctx.signal", "sounds()");
  assert.match(sounds, /maxResults: YAMNET\.maxResults/);
  assertCalls(sounds, "labelFrames");
  const labels = body(bench, "soundLabels");
  assertCalls(labels, "verifiedImport", 'YAMNET.bundle + "audio_bundle.mjs", YAMNET.bundleSha256', "bench soundLabels()");
  assert.match(labels, /!== YAMNET\.sha256/);
  assert.match(labels, /maxResults: YAMNET\.maxResults/);
  assertCalls(labels, "labelFrames");

  // Audiobook and Listening Queue: chapters, the sentence pause, and the queue's chapter text.
  const narrate = body(sound, "narrate");
  assertCalls(narrate, "bookChapters", "area.value", "narrate()");
  assert.equal((narrate.match(/Math\.round\(rate \* SENTENCE_PAUSE_S\)/g) ?? []).length, 2, "narrate() pauses SENTENCE_PAUSE_S after each sentence");
  assert.ok(!/rate \* (?:\d*\.\d+)/.test(narrate), "narrate() writes a pause inline");
  assertCalls(text, "queueText", "chosen.map((p) => p.area.value)", "Listening Queue");
  const narrator = body(bench, "narrator");
  assertCalls(narrator, "bookChapters", 'task === "listening-queue" ? queueText(input) : input', "bench narrator()");
  assert.match(narrator, /Math\.round\(24000 \* SENTENCE_PAUSE_S\)/);

  // Whisper: the bench reads speech in the app's windows and places words as the worker does.
  const whisper = body(models, "whisperWords");
  assertCalls(whisper, "window.appSpeech.speechWindows", "input.length, rate", "bench whisperWords()");
  assertCalls(whisper, "window.appSpeech.chunkWords", "chunks, first, input.length", "bench whisperWords()");
  assertCalls(whisper, "window.appSpeech.joinWindow");
  assert.ok(!/\b(?:24|26|32000)\b/.test(whisper), "bench whisperWords() writes window numbers inline");
  const infer = code("src/tools/inference.js");
  assert.match(infer, /windows = speechWindows\(length, rate\)/, "infer() splits speech with speechWindows");
  assert.match(infer, /result: chunkWords\(chunks, first, length\)/, "the speech worker places words with chunkWords");
});

test("the shared audio rules keep the values the gates were measured with", () => {
  assert.deepEqual(clipBounds(1, 2, 10), { start: "0.88", end: "2.16" });
  assert.deepEqual(clipBounds(0.05, 9.95, 10), { start: "0.00", end: "10.00" });
  assert.deepEqual(passageBounds({ start: 5, end: 6 }, 20, false), { start: "3.000", end: "8.000" });
  assert.deepEqual(passageBounds({ start: 5, end: 6 }, 20, true), { start: "5.000", end: "6.000" });
  assert.deepEqual(editRanges([{ start: 1, end: 1.5 }], "bleep", 160000), [[14720, 25280]]);
  assert.deepEqual(editRanges([{ start: 1, end: 1.5 }], "cut", 160000), [[16000, 24000]]);
  assert.deepEqual(suggestedWords([{ text: "Um," }, { text: "umbrella" }, { text: "uhh" }, { text: "Erm" }], true).map((w) => w.text), ["Um,", "uhh", "Erm"]);
  assert.deepEqual(suggestedWords([{ text: "4021" }, { text: "seven" }, { text: "heaven" }], false).map((w) => w.text), ["4021", "seven"]);
  assert.deepEqual(findPassages([{ start: 0, end: 1, text: "Siren · Music" }], [], "siren", true).length, 1);
  assert.equal(SENTENCE_PAUSE_S, 0.18);
  assert.equal(CHAPTER_CHARS, 2400);
  assert.equal(YAMNET.maxResults, 4);
  assert.match(YAMNET.bundleSha256, /^[0-9a-f]{64}$/);
  assert.deepEqual(speechWindows(16000 * 50).map((w) => [w.at, w.first, w.end]),
    [[0, 0, 416000], [384000, 352000, 800000], [768000, 736000, 1184000]]);
  assert.deepEqual(chunkWords([{ text: " hi", timestamp: [1, 1.01] }, { text: " ", timestamp: [2, 3] }, { text: "x", timestamp: [null, 1] }], 32000, 64000),
    [{ start: 3, end: 3.04, text: "hi" }]);
});

test("one-second sound frames pad the last frame and join the labels", async () => {
  const seen = [];
  const events = await labelFrames(new Float32Array(16000 * 2.5), 16000, (frame, rate) => {
    seen.push([frame.length, rate]);
    return seen.length === 2 ? [] : [{ categoryName: "Music" }, { categoryName: "Speech" }];
  });
  assert.deepEqual(seen, [[16000, 16000], [16000, 16000], [16000, 16000]]);
  assert.deepEqual(events, [{ start: 0, end: 1, text: "Music · Speech" }, { start: 1, end: 2, text: "" }, { start: 2, end: 2.5, text: "Music · Speech" }]);
  assert.deepEqual(findPassages(events, [], "music", true).map((e) => e.start), [0, 2]);
  assert.deepEqual(passageBounds(events[2], 2.5, true), { start: "2.000", end: "2.500" });
});

test("speech sets are fictional and seeded", () => {
  // How long the synthesized recordings run is measured on the page (the quotes recording runs
  // past 24 s, so Whisper reads it in two windows); the made-up timing here says nothing about it.
  for (const set of Object.values(SPEECH_SETS)) assert.deepEqual(speechGaps(set.seed, set.sentences), speechGaps(set.seed, set.sentences));
  assert.deepEqual(plantedIndices(SPEECH_SETS.private, BLEEP_PLAN.planted), [2, 3, 11, 12, 13, 14, 20, 21]);
  assert.deepEqual(plantedIndices(SPEECH_SETS.edits, EDIT_PLAN.planted).map((i) => SPEECH_SETS.edits.sentences.join(" ").split(" ")[i]),
    ["the", "launch", "Um", "big"]);
  const { words } = timedWords("quotes");
  for (const q of Object.values(QUOTE_QUERIES).flat()) assert.ok(phraseSpan(words, q), q);
});

test("a perfect transcript keeps every quote whole with the panels' own padding", () => {
  const { words, duration } = timedWords("quotes");
  for (const queries of Object.values(QUOTE_QUERIES)) {
    const find = indexTranscript(words);
    const clip = queries.map((q) => {
      const [hit] = find(quoteKey(q).trim());
      const b = clipBounds(hit.start, hit.end, duration);
      return { start: Number(b.start), end: Number(b.end) };
    });
    const c = quoteScores(words, queries, clip, { pad: [0.12, 0.16], duration });
    assert.equal(c.intactRate, 1);
    assert.equal(c.paddedRate, 1);
    assert.ok(c.edgeMeanMs < 10, String(c.edgeMeanMs));
    const passages = phrases(words);
    const proof = queries.map((q) => {
      const b = passageBounds(findPassages(passages, words, q, false)[0], duration, false);
      return { start: Number(b.start), end: Number(b.end) };
    });
    const p = quoteScores(words, queries, proof, { pad: [2, 2], duration });
    assert.equal(p.intactRate, 1);
    assert.equal(p.foundRate, 1);
  }
  // Prove a Quote saves the whole passage around a short quote, so its edges move past the ideal.
  const passages = phrases(words), [hit] = findPassages(passages, words, "nobody expected the rain", false);
  assert.equal(hit.text, "Nobody expected the rain to stop at");
});

test("quote scores count misses, cut quotes and lost context", () => {
  const words = [{ text: "a", start: 1, end: 1.5 }, { text: "b", start: 1.6, end: 2 }, { text: "c", start: 5, end: 5.5 }];
  const s = quoteScores(words, ["a b", "c", "b"], [{ start: 0.9, end: 2.1 }, null, { start: 1.7, end: 2.2 }], { pad: [0.1, 0.1], duration: 6 });
  assert.equal(s.found, 2);
  assert.equal(s.intact, 1, "the third clip starts inside its word");
  assert.equal(s.padded, 1);
  // The missed quote counts MISS_MS at both ends.
  assert.ok(Math.abs(s.edgeMeanMs - (0 + 0 + MISS_MS + MISS_MS + 200 + 100) / 6) < 1e-9);
  // Finding the missed quote, even with rough edges, lowers the average: a better clip never reads worse.
  const better = quoteScores(words, ["a b", "c", "b"], [{ start: 0.9, end: 2.1 }, { start: 4.6, end: 5.9 }, { start: 1.7, end: 2.2 }], { pad: [0.1, 0.1], duration: 6 });
  assert.equal(better.found, 3);
  assert.ok(better.edgeMeanMs < s.edgeMeanMs);
  assert.equal(quoteScores(words, ["c"], [{ start: 0, end: 1 }], { pad: [0, 0], duration: 6 }).found, 0, "a clip elsewhere is a miss");
  assert.throws(() => quoteScores(words, ["zzz"], [null], { pad: [0, 0], duration: 6 }));
});

test("a perfect transcript hides every planted word with the panel's marks", () => {
  const { words } = timedWords("private"), rate = 16000, length = Math.ceil(20 * rate);
  const pcm = Float32Array.from({ length }, (_, i) => Math.sin(i / 7) * 0.3);
  const marked = new Set(BLEEP_PLAN.phrases.flatMap((p) => phraseMatches(words, p).words));
  suggestedWords(words, false).forEach((w) => marked.add(w));
  assert.equal(marked.size, BLEEP_PLAN.planted.length);
  const edited = editPCM(pcm, words.filter((w) => marked.has(w)), "bleep");
  const replaced = Uint8Array.from(pcm, (v, i) => (edited[i] !== v ? 1 : 0));
  const s = bleepScores(words, plantedIndices(SPEECH_SETS.private, BLEEP_PLAN.planted), replaced, rate);
  assert.equal(s.recall, 1);
  assert.ok(s.coverage > 0.999);
  // The 80 ms safety padding reaches into neighbours closer than that.
  assert.ok(s.collateral > 0 && s.collateral < 0.35, String(s.collateral));
  // A recognizer that misspells a name leaves it audible: a miss.
  const misheard = words.map((w) => (w.text === "Brennick" ? { ...w, text: "Brenneck" } : w));
  const missed = new Set(BLEEP_PLAN.phrases.flatMap((p) => phraseMatches(misheard, p).words));
  const audible = editPCM(pcm, misheard.filter((w) => missed.has(w)), "bleep");
  const r = bleepScores(words, plantedIndices(SPEECH_SETS.private, BLEEP_PLAN.planted), Uint8Array.from(pcm, (v, i) => (audible[i] !== v ? 1 : 0)), rate);
  assert.equal(r.hidden, 2);
});

test("a perfect transcript removes the planted words and keeps the rest", () => {
  const { words } = timedWords("edits"), rate = 16000, length = Math.ceil(16 * rate);
  const pcm = Float32Array.from({ length }, (_, i) => Math.sin(i / 5) * 0.3);
  const marked = new Set(repeatedWords(words));
  suggestedWords(words, true).forEach((w) => marked.add(w));
  phraseMatches(words, "big").words.forEach((w) => marked.add(w));
  const chosen = words.filter((w) => marked.has(w)), ranges = editRanges(chosen, "cut", length);
  const edited = editPCM(pcm, chosen, "cut");
  assert.equal(edited.length, length - ranges.reduce((t, [a, b]) => t + b - a, 0));
  const planted = plantedIndices(SPEECH_SETS.edits, EDIT_PLAN.planted);
  const s = editScores(words, planted, ranges, rate, length);
  assert.ok(s.removedCoverage > 0.999);
  assert.equal(s.keptCut, 0);
  // The second "the launch" (two words with a pause between them), "Um" and "big".
  assert.equal(s.joins, 4);
  assert.ok(s.joinGapMs > 0);
  // Cuts on the true word spans leave exactly the silence an exact cut leaves.
  assert.ok(s.joinErrorMs < 1, String(s.joinErrorMs));
  // Cutting 120 ms into the kept words on each side shortens the join: an error, not a gain.
  const over = editScores(words, planted, ranges.map(([a, b]) => [a - 1920, b + 1920]), rate, length);
  assert.ok(over.joinErrorMs > 200 && over.joinGapMs < s.joinGapMs, String(over.joinErrorMs));
  // Missing a planted cut counts MISS_MS for it.
  const missed = editScores(words, planted, ranges.slice(1), rate, length);
  assert.ok(missed.joinErrorMs > s.joinErrorMs);
  // The 64-sample fades keep each join smooth.
  let gone = 0;
  const joins = ranges.map(([a, b]) => { const at = a - gone; gone += b - a; return at; });
  assert.ok(joinSteps(edited, joins) < 0.05, String(joinSteps(edited, joins)));
  assert.ok(joinSteps(Float32Array.from([0, 0, 0.8, 0.8]), [2]) > 0.79);
  const kept = words.filter((_, i) => !planted.includes(i)).map((w) => w.text).join(" ");
  assert.equal(removedHeard(["the", "launch", "Um", "big"], kept, kept), 0);
  assert.equal(removedHeard(["the", "launch", "Um", "big"], kept, kept + " big"), 0.25);
});

test("spoken text turns written numbers and abbreviations into words", () => {
  assert.equal(numberWords(1200), "one thousand two hundred");
  assert.equal(numberWords(14), "fourteen");
  assert.equal(numberWords(250), "two hundred fifty");
  assert.equal(spokenText("Dr. Marlow walked approx. 3.5 km with 1,200 others; etc. ## Chapter 2"),
    "doctor marlow walked approximately three point five km with one thousand two hundred others et cetera chapter two");
  assert.equal(spokenErrors("About 1,200 people came.", "about one thousand two hundred people came").rate, 0);
  assert.equal(spokenErrors("Only 14 lamps.", "Only fourteen lamps").rate, 0);
});

test("books and queues are seeded and the app's chapters score as expected offline", () => {
  for (const { seed, name, ...opts } of BOOKS) assert.deepEqual(bookArticle(seed, opts), bookArticle(seed, opts), name);
  const [plain, hard] = BOOKS.map(({ seed, name, ...opts }) => bookArticle(seed, opts));
  const p = chapterScores(plain.chapters, bookChapters(plain.text));
  assert.equal(p.chapterMatch, 1);
  assert.equal(p.utteranceMatch, 1);
  // The hard article: a Markdown heading and a heading after an unpunctuated list are missed,
  // the long chapter is split, and two abbreviations end sentences early. Room to improve.
  assert.ok(hard.text.length > 3000 && hard.text.includes("## Chapter 2"));
  const h = chapterScores(hard.chapters, bookChapters(hard.text));
  // The scores are the bench's to report; here only that no words are lost or added in the text.
  assert.ok(h.boundaryF1 >= 0 && h.boundaryF1 <= 1 && h.utteranceMatch >= 0 && h.utteranceMatch <= 1, JSON.stringify(h));
  assert.equal(h.dropped + h.extra, 0, "no words lost or added in the text");
  // Listening Queue: sections in order, each announced.
  const [easy, short] = QUEUES.map(({ seed, name, ...opts }) => queueSections(seed, opts));
  assert.equal(chapterScores(queueChapters(easy), bookChapters(queueText(easy))).chapterMatch, 1);
  assert.equal(short.length, 9);
  // The short queue has what makes it hard: a section without end punctuation, one starting
  // with a number and one starting with the word "chapter".
  assert.ok(short.some((t) => !/[.!?]$/.test(t.trim())) && short.some((t) => /^\d/.test(t)) && short.some((t) => /^chapter\b/i.test(t)));
});

test("chapter scores catch missed, extra and moved chapter starts", () => {
  // Nothing narrated finds no chapter, even against a one-chapter reference.
  const one = chapterScores([["Alpha beta."]], []);
  assert.deepEqual([one.boundaryF1, one.chapterMatch, one.utteranceMatch], [0, 0, 0]);
  assert.equal(chapterScores([["Alpha beta."]], [["Alpha beta."]]).boundaryF1, 1);
  const ref = [["Chapter 1.", "Alpha beta."], ["Chapter 2.", "Gamma delta."]];
  assert.deepEqual(chapterScores(ref, ref), { chapters: 2, outChapters: 2, chapterMatch: 1, boundaryPrecision: 1, boundaryRecall: 1,
    boundaryF1: 1, utterances: 4, utteranceMatch: 1, dropped: 0, extra: 0 });
  const merged = chapterScores(ref, [["Chapter 1.", "Alpha beta.", "Chapter 2.", "Gamma delta."]]);
  assert.equal(merged.boundaryRecall, 0);
  assert.equal(merged.chapterMatch, 0);
  const lost = chapterScores(ref, [["Chapter 1.", "Alpha."], ["Chapter 2.", "Gamma delta.", "Gamma delta."]]);
  assert.equal(lost.dropped, 1);
  assert.equal(lost.extra, 2);
  assert.equal(lost.boundaryF1, 1);
});

test("join gaps measure the quiet between chapters", () => {
  const tone = (n) => Float32Array.from({ length: n }, (_, i) => 0.5 * Math.sin(i / 3));
  const a = new Float32Array(2400 + 960), b = new Float32Array(480 + 2400);
  a.set(tone(2400));
  b.set(tone(2400), 480);
  const g = joinGaps([a, b], 24000);
  assert.equal(g.joins, 1);
  assert.equal(g.joinGapMs, 60);
  // A book that merged two of three chapters lacks a join: it counts MISS_MS, not nothing.
  const merged = joinGaps([a, b], 24000, 2);
  assert.equal(merged.joins, 1);
  assert.equal(merged.joinGapMs, (60 + MISS_MS) / 2);
});

test("synthetic sounds are seeded and placed on known times", () => {
  for (const kind of Object.keys(SOUND_KINDS)) {
    const a = synthSound(kind, 1.5, 16000, 9), b = synthSound(kind, 1.5, 16000, 9);
    assert.deepEqual(a, b, kind);
    assert.equal(a.length, 24000);
    assert.ok(Math.abs(Math.max(...a.map(Math.abs)) - 0.5) < 1e-6, kind);
  }
  for (const scene of SOUND_SCENES) {
    const { events, seconds } = soundScene(scene.seed, scene);
    assert.deepEqual(events.map((e) => e.kind), scene.kinds);
    assert.ok(events.every((e, i) => e.end > e.start && e.end < seconds && (!i || e.start > events[i - 1].end)));
  }
});

test("sound scores count frames, events and onset error", () => {
  const frames = [0, 1, 2, 3, 4].map((s) => ({ start: s, end: s + 1 }));
  const events = [{ kind: "siren", start: 1.2, end: 2.9 }, { kind: "clock", start: 3.85, end: 4.5 }];
  const s = soundScores(events, frames, { siren: [1, 2, 4], clock: [] });
  assert.equal(s.detected, 1);
  assert.equal(s.eventRecall, 0.5);
  // siren: frames 1 and 2 right, 4 a false alarm; clock: frame 4 missed, frame 3 (0.15 s) left out.
  assert.equal(s.falseFrames, 1);
  assert.ok(Math.abs(s.precision - 2 / 3) < 1e-9 && Math.abs(s.recall - 2 / 3) < 1e-9);
  // The siren's onset is 200 ms off; the clock was never found, so it counts MISS_MS.
  assert.ok(Math.abs(s.onsetMeanMs - (200 + MISS_MS) / 2) < 1e-9);
  assert.ok(soundScores(events, frames, { siren: [1, 2, 4], clock: [4] }).onsetMeanMs < s.onsetMeanMs, "finding the clock lowers it");
});

test("audio tools have their own tasks, score records and scorecard lines", () => {
  const run = read("scripts/bench/run.mjs");
  for (const id of TOOLS) {
    const entry = TOOL_METRICS[id];
    assert.ok(!PENDING.includes(id), id + " is still pending");
    assert.ok(entry && !entry.same, id + " has its own task");
    for (const task of entry.tasks) {
      assert.equal(toolOf(task), id);
      assert.ok(AUDIO_QUALITY[task] && AUDIO_SCORECARD[task] && AUDIO_DEADLINES[task], task);
      assert.match(run, new RegExp('^  "?' + task + '"?: \\["' + SHIPPED[task] + '"\\]', "m"));
    }
  }
  const rows = [
    { task: "clip", id: "whisper-words", scores: [{ name: "10dB", seed: 101, queries: 4, found: 3, foundRate: 0.75, intact: 2, intactRate: 0.5, padded: 1, paddedRate: 0.25, edgeMeanMs: 140 }] },
    { task: "bleep", id: "whisper-words", scores: [{ name: "clean", seed: 103, planted: 8, hidden: 8, recall: 1, coverage: 1, neighbours: 7, collateral: 0.2 }] },
    { task: "find-sound", id: "yamnet", scores: [{ name: "clear", seed: 301, events: 6, detected: 5, eventRecall: 5 / 6, precision: 0.9, recall: 0.8, f1: 0.85, falseFrames: 1, onsetMeanMs: 400 }] },
    { task: "listening-queue", id: "kokoro", scores: [{ name: "short", seed: 213, chapterMatch: 0.2, boundaryF1: 0.6, utteranceMatch: 0.5, dropped: 0, extra: 0, wer: 0.1, joinGapMs: 500, joinGapMaxMs: 700 }] },
  ];
  const records = rows.flatMap((row) => benchScores(row, { git: { commit: "abcdef0", dirty: false } }));
  records.forEach(validateScore);
  const by = Object.fromEntries(records.map((r) => [r.check + " " + r.metric, r]));
  assert.equal(by["bench.clip quote_intact.10db"].value, 0.5);
  assert.equal(by["bench.clip quote_intact.10db"].seed, 101);
  assert.equal(by["bench.bleep bleep_recall.clean"].tool, "bleep");
  assert.equal(by["bench.find-sound onset_ms.clear"].unit, "ms");
  assert.equal(by["bench.listening-queue join_gap_ms.short"].better, "lower");
  const table = formatScorecard({ results: rows.map((r) => ({ ...r, coldBytes: 1, firstMs: 2, medianMs: 3, deltaMiB: 4 })) });
  assert.match(table, /Quotes kept whole 10dB 2\/4 \(found 3, edge 140 ms\)/);
  assert.match(table, /Planted words hidden clean 8\/8/);
  assert.match(table, /Sounds found clear 5\/6/);
});
