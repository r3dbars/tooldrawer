// The voice, transcribe and cutout benchmarks run the panels' own code
// (scripts/bench/tasks/legacy.mjs): these tests fail when a panel and the bench stop sharing a
// module, a call site or a setting. metric-bar.mjs SHARED cites this file for those three tools.
// Generators are checked for seeds and fictional data.
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { speechText, splitSentences, voiceParts } from "../src/tools/voice-sentences.js";
import { KOKORO_VOICES } from "../src/tools/kokoro-voices.js";
import { engineScript } from "../src/tools/engine-runtime.js";
import { voicePassage, speakable, numberWords, yearWords, ordinalWords } from "../scripts/bench/references-legacy.mjs";
import { benchScores } from "../scripts/bench/scores.mjs";
import { SHIPPED } from "../scripts/bench/tool-metrics.mjs";

const read = (f) => readFileSync(new URL("../" + f, import.meta.url), "utf8");
const has = (file, ...needles) => { const s = read(file); for (const n of needles) assert.ok(s.includes(n), `${file} should contain: ${n}`); };
const bench = "scripts/bench/tasks/legacy.mjs", run = "scripts/bench/run.mjs";

test("Text to Speech: the bench runs the engine worker engine.js starts, on the panel's sentences and voice", () => {
  // engine-runtime.js: one worker program, with verified and compact Kokoro delivery.
  has("src/tools/engine.js", 'import("./engine-runtime.js")', "worker = runtime.makeWorker(compact);", "worker.postMessage({ kind, gpu, input, td: 1, ");
  has("src/tools/engine-runtime.js", "new Blob([codeReport(), engineScript(compact)]", "${decodeKokoroCompact.toString()}", "${cachedKokoroQ8.toString()}",
    '"npm/kokoro-js@1.2.1/dist/kokoro.web.js"', 'dtype: gpu ? "fp32" : "q8"', "await guarded(gpu, model.generate(input.text, { voice: input.voice }))",
    "return pack(result.audio, result.sampling_rate, input.gain);");
  const script = engineScript(null);
  assert.ok(script.includes("decodeKokoroCompact") || script.includes("TDK1"), "the program carries the compact decoder");
  has(run, 'import { engineScript } from "../../src/tools/engine-runtime.js";', "engine: engineScript(null)");
  has(bench, "engine.postMessage({ kind, gpu: false, input }", 'engineRun("voice")', "for (const sentence of voiceParts(text)) parts.push(unpack(await run({ text: speechText(sentence), voice, gain })));",
    "const { gain } = KOKORO_VOICES.find((v) => v.id === voice);");
  // voice-sentences.js: the panel splits the script the same way, and plays each sentence with
  // the selected voice; the bench's voices are the panel's first and a featured second one.
  has("src/tools/voice.js", 'from "./voice-sentences.js"', 'createEngine("voice"', "voiceParts(raw)", "text = speechText(sentences[i])", "text: speechText(texts[i])", "{ text, voice: voice.id, gain: voice.gain }", "speechText(texts[i]), voice, gain }", "const { id: voice, gain } = curVoice",
    'const featured = ["af_heart", "af_nova", "bm_george"]', "let curVoice = voices[0]");
  has(bench, 'import { speechText, voiceParts } from "/voice-sentences.js"', "export const DEFAULT_VOICE = KOKORO_VOICES[0].id;", 'SECOND_VOICE = "bm_george"');
  assert.equal(KOKORO_VOICES[0].id, "af_heart");
  assert.ok(KOKORO_VOICES.some((v) => v.id === "bm_george"));
  // The hard passage reaches the engine in the pieces the panel makes: abbreviations such as
  // "Ave." and "Rd." end a piece today, which the hard tier measures.
  const hard = voicePassage(612, "hard");
  assert.ok(splitSentences(hard).length >= 3);
  assert.deepEqual(splitSentences(hard).join(" "), hard);
  assert.deepEqual(voiceParts(hard).map(speechText), splitSentences(hard));
  assert.deepEqual(voiceParts("Tea is €1. Coffee costs €2.50.").map(speechText), ["Tea is 1 euro.", "Coffee costs 2 euros and 50 cents."]);
});

test("Transcribe: the bench runs the panel's cuts and the same engine worker for Moonshine", () => {
  has("src/tools/transcribe.js", 'from "./transcribe-chunks.js"', 'createEngine("transcribe"', "const all = await cutsInSteps(whole, TARGET_SR, breathe);",
    "texts[i] = res.text.trim()");
  assert.match(read("src/tools/transcribe.js"), /const TARGET_SR = 16000;/);
  // tests/transcribe-chunks.test.mjs holds cutsInSteps to the cuts of speechCuts.
  has("src/tools/transcribe-chunks.js", "speechCuts(pcm.subarray(at, at + window), rate)[1]");
  has("src/tools/engine-runtime.js", 'lib.pipeline("automatic-speech-recognition", org + "moonshine-tiny-ONNX", options)',
    "const output = await model(input);", 'return { text: output.text || "" };');
  has(run, 'import { speechCuts } from "../../src/tools/transcribe-chunks.js";', "speechCuts: speechCuts.toString()");
  has(bench, 'engineRun("transcribe")', "window.appSpeech.speechCuts(pcm, 16000)", ".text.trim();");
  // The shipped adapters of these tasks go to tasks/legacy.mjs; the page loaders that stay in
  // models.mjs serve only Edit Video's narrator and grader.
  has("scripts/bench/models.mjs", "if (legacy.ADAPTERS.has(id) && legacy.TASKS.has(task)) return legacy.load(id);");
  has(bench, 'export const TASKS = new Set(["voice", "transcribe", "transcribe-hard", "cutout", "cutout-hard"]);');
  for (const task of ["voice", "transcribe", "transcribe-hard", "cutout", "cutout-hard"])
    assert.ok(read(bench).includes('"' + SHIPPED[task] + '"'), task + ": its shipped adapter is one of tasks/legacy.mjs ADAPTERS");
});

// Chat panels, phones and computers without a usable GPU run this worker. The
// website's GPU worker has its own tests (tests/cutout-gpu.test.mjs).
test("Background Remover: the bench runs the panel's CPU cutout worker, and reads the PNG it returns", () => {
  has("src/tools/local-vision.js", 'import { cutoutOnGpu, infer } from "./inference.js"', "input = await pngAndRelease(original);",
    'blob = await infer(ctx, "cutout", input);');
  has("src/tools/inference.js", 'type === "cutout" ? pipelineScript(type, models, steps)', "let a = px[i] < 5 ? 0 : px[i] > 250 ? 255 : px[i];");
  has(run, "cutout: pipelineScript(\"cutout\", modelFiles, steps)");
  has(bench, 'const run = appWorker("cutout");', "const png = await run(typeof input === \"string\" ? await (await fetch(input)).blob() : await toPng(input));");
  assert.ok(!read("scripts/bench/models.mjs").includes("onnx-community/ormbg-ONNX"), "no second copy of the pipeline");
});

test("seeded references: the same seed draws the same text, names are invented and addresses are examples", () => {
  assert.equal(voicePassage(612, "hard"), voicePassage(612, "hard"));
  assert.notEqual(voicePassage(612, "hard"), voicePassage(613, "hard"));
  const hard = voicePassage(612, "hard");
  assert.ok(hard.length > 300 && /\d/.test(hard) && /\b(Dr|Mr|Ms|Prof|Mt)\./.test(hard), hard);
  assert.ok(!/\d/.test(voicePassage(611, "everyday")));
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

test("voice scores keep their old keys and add one key per seeded case", () => {
  const git = { commit: "abcdef0", dirty: false };
  const wer = (edits, count) => ({ edits, count, rate: edits / count });
  const voice = benchScores({ task: "voice", id: "kokoro", firstMs: 1, medianMs: 1, coldBytes: 1, scores: [
    { name: "sentence-0", wer: wer(0, 8) }, { name: "sentence-1", wer: wer(1, 8) },
    { name: "everyday", seed: 611, wer: wer(1, 20) }, { name: "hard", seed: 612, wer: wer(9, 90) }] }, { git });
  const v = Object.fromEntries(voice.map((r) => [r.metric, r]));
  assert.equal(v.roundtrip_wer.value, 1 / 16);
  assert.equal(v["roundtrip_wer.hard"].value, 0.1);
  assert.equal(v["roundtrip_wer.hard"].seed, 612);
});
