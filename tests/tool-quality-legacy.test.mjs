// The first five tools' benchmarks run the panels' own code (scripts/bench/tasks/legacy.mjs):
// these tests fail when a panel and the bench stop sharing a module, a call site or a setting.
// metric-bar.mjs SHARED cites this file for voice, transcribe, cutout, extract and
// translate-subtitles. Generators are checked for seeds and fictional data.
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { splitSentences } from "../src/tools/voice-sentences.js";
import { KOKORO_VOICES } from "../src/tools/kokoro-voices.js";
import { engineScript } from "../src/tools/engine-runtime.js";
import { ocrBlocks, joinPages, pageText, OCR_PARAMETERS, ocrLanguage, TESSERACT_URL } from "../src/tools/ocr-setup.js";
import { parseCues, exportCues } from "../src/tools/subtitle-cues.js";
import * as audio from "../src/tools/workflow-audio.js";
import { voicePassage, ocrDocument, subtitlePairs, srtOf, speakable, numberWords, yearWords, ordinalWords } from "../scripts/bench/references-legacy.mjs";
import { benchScores } from "../scripts/bench/scores.mjs";
import { SHIPPED } from "../scripts/bench/tool-metrics.mjs";

const read = (f) => readFileSync(new URL("../" + f, import.meta.url), "utf8");
const has = (file, ...needles) => { const s = read(file); for (const n of needles) assert.ok(s.includes(n), `${file} should contain: ${n}`); };
const bench = "scripts/bench/tasks/legacy.mjs", run = "scripts/bench/run.mjs";

test("Text to Speech: the bench runs the engine worker engine.js starts, on the panel's sentences and voice", () => {
  // engine-runtime.js: one worker program, with verified and compact Kokoro delivery.
  has("src/tools/engine.js", 'import("./engine-runtime.js")', "worker = runtime.makeWorker(compact);", "worker.postMessage({ kind, gpu, input, td: 1 }");
  has("src/tools/engine-runtime.js", "new Blob([engineScript(compact)]", "${decodeKokoroCompact.toString()}", "${cachedKokoroQ8.toString()}",
    '"npm/kokoro-js@1.2.1/dist/kokoro.web.js"', 'dtype: gpu ? "fp32" : "q8"', "await guarded(gpu, model.generate(input.text, { voice: input.voice }))",
    "return pack(result.audio, result.sampling_rate);");
  const script = engineScript(null);
  assert.ok(script.includes("decodeKokoroCompact") || script.includes("TDK1"), "the program carries the compact decoder");
  has(run, 'import { engineScript } from "../../src/tools/engine-runtime.js";', "engine: engineScript(null)");
  has(bench, "engine.postMessage({ kind, gpu: false, input }", 'engineRun("voice")', "for (const sentence of splitSentences(text)) parts.push(unpack(await run({ text: sentence, voice })));");
  // voice-sentences.js: the panel splits the script the same way, and plays each sentence with
  // the selected voice; the bench's voices are the panel's first and a featured second one.
  has("src/tools/voice.js", 'from "./voice-sentences.js"', 'createEngine("voice"', "splitSentences(raw)", "{ text: sentences[i], voice: voice.id }",
    'const featured = ["af_heart", "af_nova", "bm_george"]', "let curVoice = voices[0]");
  has(bench, 'import { splitSentences } from "/voice-sentences.js"', "export const DEFAULT_VOICE = KOKORO_VOICES[0].id;", 'SECOND_VOICE = "bm_george"');
  assert.equal(KOKORO_VOICES[0].id, "af_heart");
  assert.ok(KOKORO_VOICES.some((v) => v.id === "bm_george"));
  assert.ok(read(run).includes('"voice-sentences.js"') && read(run).includes('"voice-boundary.js"') && read(run).includes('"kokoro-voices.js"'));
  // The hard passage reaches the engine in the pieces the panel makes: abbreviations such as
  // "Ave." and "Rd." end a piece today, which the hard tier measures.
  const hard = voicePassage(612, "hard");
  assert.ok(splitSentences(hard).length >= 3);
  assert.deepEqual(splitSentences(hard).join(" "), hard);
});

test("Transcribe: the bench runs the panel's cuts and the same engine worker for Moonshine", () => {
  has("src/tools/transcribe.js", 'from "./transcribe-chunks.js"', 'createEngine("transcribe"', "const cuts = speechCuts(pcm, TARGET_SR);",
    "texts[i] = res.text.trim()");
  assert.match(read("src/tools/transcribe.js"), /const TARGET_SR = 16000;/);
  has("src/tools/engine-runtime.js", 'lib.pipeline("automatic-speech-recognition", org + "moonshine-tiny-ONNX", options)',
    "const output = await model(input);", 'return { text: output.text || "" };');
  has(run, 'import { speechCuts } from "../../src/tools/transcribe-chunks.js";', "speechCuts: speechCuts.toString()");
  has(bench, 'engineRun("transcribe")', "window.appSpeech.speechCuts(pcm, 16000)", ".text.trim();");
  // The shipped adapters of these tasks go to tasks/legacy.mjs; the page loaders that stay in
  // models.mjs serve only the audio tasks' fixtures and grader.
  has("scripts/bench/models.mjs", "if (legacy.ADAPTERS.has(id) && legacy.TASKS.has(task)) return legacy.load(id);");
  has(bench, 'export const TASKS = new Set(["voice", "transcribe", "transcribe-hard", "ocr", "cutout", "cutout-hard", "translate-subtitles"]);');
  for (const task of ["voice", "transcribe", "transcribe-hard", "ocr", "cutout", "cutout-hard", "translate-subtitles"])
    assert.ok(read(bench).includes('"' + SHIPPED[task] + '"'), task + ": its shipped adapter is one of tasks/legacy.mjs ADAPTERS");
});

test("Background Remover: the bench runs the cutout worker the panel runs, and reads the PNG it returns", () => {
  has("src/tools/local-vision.js", 'import { infer, executionBlocked } from "./inference.js"', "const input = await png(original, true);",
    'const blob = await infer(ctx, "cutout", input);');
  has("src/tools/inference.js", 'const key = type === "cutout" ? "ormbg-ONNX" : "whisper-tiny.en";',
    'scripts.set(key, new Blob([pipelineScript(type, models)]', "let a = px[i] < 5 ? 0 : px[i] > 250 ? 255 : px[i];");
  has(run, "cutout: pipelineScript(\"cutout\", modelFiles)");
  has(bench, 'const run = appWorker("cutout");', "const png = await run(typeof input === \"string\" ? await (await fetch(input)).blob() : await toPng(input));");
  assert.ok(!read("scripts/bench/models.mjs").includes("onnx-community/ormbg-ONNX"), "no second copy of the pipeline");
});

test("Extract Text: the panel and the bench share the Tesseract set-up and the page text", () => {
  has("src/tools/local-vision.js", 'from "./ocr-setup.js"', "await timed(import(cdn + OCR.runtime))", "const primary = ocrMirror(file.sha256);",
    "cachePath: ocrCachePath(file.sha256)", "setParameters(OCR.params)", "const blocks = ocrBlocks(ctx.tool.id, ctx.mode);", "text: ocrText(data)");
  assert.ok(!/tesseract\.esm|preserve_interword_spaces|"tooldrawer-ocr-"/.test(read("src/tools/local-vision.js")), "no second copy of the set-up");
  // The model_load label names the release the shared URL loads.
  assert.ok(TESSERACT_URL.includes(read("src/tools/local-vision.js").match(/modelLabels\("tesseract", "q8", "(tesseract\.js@[\d.]+)"\)/)[1]));
  has("src/tools/documents.js", 'import { joinPages } from "./ocr-setup.js"', 'editor(joinPages(pages), "Extracted text")');
  has(bench, 'from "/ocr-setup.js"', "import(TESSERACT_URL)", 'ocrLanguage(files.tesseract.files["eng.traineddata.gz"])', "setParameters(OCR_PARAMETERS)",
    'blocks: ocrBlocks("extract")', "joinPages([{ text: pageText(data) }])");
  has("scripts/bench/models.mjs", 'from "/ocr-settings.js"', "await import(cdn + OCR.runtime)", "setParameters(OCR.params)");
  assert.ok(read(run).includes('"ocr-setup.js"'));
  assert.deepEqual(OCR_PARAMETERS, { preserve_interword_spaces: "1" });
  assert.equal(ocrLanguage({ sha256: "ab" }), "https://models.tooldrawer.app/v1/ab");
  assert.deepEqual(["extract", "redact", "searchable-pdf", "spreadsheet"].map((t) => ocrBlocks(t)), [false, true, true, true]);
  assert.equal(ocrBlocks("spreadsheet", "receipts"), false);
  assert.equal(joinPages([{ text: pageText({ text: "  One\n" }) }, { text: "Two" }]), "One\n\nTwo");
});

test("Translate Subtitles: the panel's cue parser and export around the translation worker", () => {
  has("src/tools/workflow-audio.js", 'import { parseCues, exportCues } from "./subtitle-cues.js";', "const cues = parseCues(await file.text());",
    '"translate-subtitles",\n      cues.map((cue) => cue.text),', "new Blob([exportCues(cues, vtt)]");
  assert.equal(audio.parseCues, parseCues);
  has("src/tools/inference.js", '"translate-subtitles": "opus-mt-es-en"', 'if (["handwriting","translate-subtitles","speaker-turns"].includes(type))');
  has("src/tools/workflow-models.js", '["translation", "Xenova/opus-mt-es-en"]', "result.push((await run(text, { max_new_tokens: 160 }))[0].translation_text);");
  has(run, '"translate-subtitles": workflowScript("translate-subtitles", modelFiles)', '"subtitle-cues.js"');
  has(bench, 'import { parseCues, exportCues } from "/subtitle-cues.js"', "const cues = parseCues(srt);", 'appWorker("translate-subtitles")',
    "parseCues(exportCues(cues, false))");
  assert.ok(!read("scripts/bench/models.mjs").includes("opus-mt-es-en"), "no second copy of the translation pipeline");
  // A seeded SRT reads back as its cues, two-line cues joined as the panel joins them.
  const pairs = subtitlePairs(812, "hard", 10), cues = parseCues(srtOf(pairs.map(([es]) => es)));
  assert.deepEqual(cues.map((c) => c.text), pairs.map(([es]) => es.replace(/\n/g, " ")));
  assert.deepEqual(parseCues(exportCues(cues, false)).map((c) => c.text), cues.map((c) => c.text));
});

test("seeded references: the same seed draws the same text, names are invented and addresses are examples", () => {
  assert.equal(voicePassage(612, "hard"), voicePassage(612, "hard"));
  assert.notEqual(voicePassage(612, "hard"), voicePassage(613, "hard"));
  const hard = voicePassage(612, "hard");
  assert.ok(hard.length > 300 && /\d/.test(hard) && /\b(Dr|Mr|Ms|Prof|Mt)\./.test(hard), hard);
  assert.ok(!/\d/.test(voicePassage(611, "everyday")));
  for (let seed = 700; seed < 760; seed++) {
    const doc = ocrDocument(seed, { columns: seed % 2 === 0 }), text = JSON.stringify(doc);
    for (const email of text.match(/[\w.]+@[\w.]+/g) ?? []) assert.match(email, /@example\.com$/);
    assert.deepEqual(ocrDocument(seed, { columns: seed % 2 === 0 }), doc);
  }
  for (const tier of ["everyday", "hard"]) {
    const pairs = subtitlePairs(811, tier, 10);
    assert.equal(new Set(pairs.map(([es]) => es)).size, 10);
    for (const [es, en] of pairs) assert.ok(es.trim() && en.trim() && !/[{}]/.test(es + en) && es.length < 500, es);
  }
  assert.ok(!subtitlePairs(811, "everyday", 10).some(([es]) => /\ba el\b|\bde el\b/.test(es)));
});

test("speakable reads digits, money, times and abbreviations as a listener hears them", () => {
  assert.equal(numberWords(573), "five hundred seventy three");
  assert.equal(yearWords(2026), "twenty twenty six");
  assert.equal(yearWords(2005), "two thousand five");
  assert.equal(ordinalWords(23), "twenty third");
  assert.equal(speakable("Dr. Quill paid $42.50 at 4:30 PM on March 14th, 2026."),
    "doctor quill paid forty two dollars fifty cents at four thirty pm on march fourteenth twenty twenty six");
  // Written and spoken forms of one sentence score alike.
  assert.equal(speakable("Meet at 9:05 a.m. on Rd. 12; 25% off and 4:00"),
    speakable("meet at nine oh five AM on road twelve, twenty-five percent off, four o'clock"));
});

test("voice, extract and translation scores keep their old keys and add one key per seeded case", () => {
  const git = { commit: "abcdef0", dirty: false };
  const wer = (edits, count) => ({ edits, count, rate: edits / count });
  const voice = benchScores({ task: "voice", id: "kokoro", firstMs: 1, medianMs: 1, coldBytes: 1, scores: [
    { name: "sentence-0", wer: wer(0, 8) }, { name: "sentence-1", wer: wer(1, 8) },
    { name: "everyday", seed: 611, wer: wer(1, 20) }, { name: "hard", seed: 612, wer: wer(9, 90) }] }, { git });
  const v = Object.fromEntries(voice.map((r) => [r.metric, r]));
  assert.equal(v.roundtrip_wer.value, 1 / 16);
  assert.equal(v["roundtrip_wer.hard"].value, 0.1);
  assert.equal(v["roundtrip_wer.hard"].seed, 612);
  const ocr = Object.fromEntries(benchScores({ task: "ocr", id: "best-int", firstMs: 1, medianMs: 1, coldBytes: 1, scores: [
    { name: "invoice-1", edits: 1, count: 100 }, { name: "invoice-0.5", edits: 3, count: 100 },
    { name: "two-column", seed: 713, edits: 30, count: 300, rate: 0.1 }] }, { git }).map((r) => [r.metric, r.value]));
  assert.equal(ocr.cer, 0.02);
  assert.equal(ocr["cer.two-column"], 0.1);
  const tr = Object.fromEntries(benchScores({ task: "translate-subtitles", id: "opus-mt", firstMs: 1, medianMs: 1, coldBytes: 1, scores: [
    { name: "everyday", chrf: 80, cues: 12, empty: 0 }, { name: "seeded", seed: 811, chrf: 70, cues: 10, empty: 1 }] }, { git })
    .map((r) => [r.metric, r.value]));
  assert.equal(tr.empty_cues, 0);
  assert.equal(tr["empty_cues.seeded"], 1);
  assert.equal(tr["chrf.seeded"], 70);
});
