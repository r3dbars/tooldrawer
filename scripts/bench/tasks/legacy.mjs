// The first five tools on the benchmark page through the app's own code: Text to Speech and
// Transcribe through the engine worker program (src/tools/engine-runtime.js engineScript, with
// its verified and compact model delivery), Background Remover through the cutout worker
// (inference.js pipelineScript), Extract Text through the panel's Tesseract set-up
// (ocr-setup.js), and Translate Subtitles through the translation worker (workflow-models.js)
// and the panel's cue parser (subtitle-cues.js). run.mjs injects the worker programs as
// window.appWorkers. tests/tool-quality-legacy.test.mjs pins what the panels and this file share.
import { splitSentences } from "/voice-sentences.js";
import { KOKORO_VOICES } from "/kokoro-voices.js";
import { TESSERACT_URL, ocrLanguage, OCR_PARAMETERS, ocrBlocks, pageText, joinPages } from "/ocr-setup.js";
import { parseCues, exportCues } from "/subtitle-cues.js";
import files from "/model-files.json" with { type: "json" };
import { voicePassage, ocrDocument, subtitlePairs, srtOf } from "../references-legacy.mjs";
import { appWorker } from "../models.mjs";

export const ADAPTERS = new Set(["kokoro", "moonshine", "ormbg", "best-int", "opus-mt"]);
// The tasks these adapters measure. Other callers (the audio tasks' fixtures and grader) keep
// the page loaders in models.mjs.
export const TASKS = new Set(["voice", "transcribe", "transcribe-hard", "ocr", "cutout", "cutout-hard", "translate-subtitles"]);
// The voice the panel starts with, and a second featured voice for the hard tier.
export const DEFAULT_VOICE = KOKORO_VOICES[0].id;
export const SECOND_VOICE = "bm_george";

// ---- The app's engine worker (Kokoro and Moonshine) -----------------------------------------
// engine.js starts this program as a module worker and sends {kind, gpu, input, td}. The bench
// runs the CPU path (gpu: false), as on any device without a usable WebGPU adapter.
let engine;
function engineRun(kind) {
  engine ??= new Worker(URL.createObjectURL(new Blob([window.appWorkers.engine], { type: "text/javascript" })), { type: "module" });
  return (input) => new Promise((resolve, reject) => {
    engine.onmessage = ({ data }) => {
      if (data?.error) reject(Error(data.error));
      else if (data && "result" in data) resolve(data.result);
    };
    engine.onerror = (e) => reject(Error(e.message || "Engine worker failed"));
    engine.postMessage({ kind, gpu: false, input }, kind === "transcribe" ? [input.buffer] : []);
  });
}
// The worker packs each sentence as 16-bit PCM (voice-pcm.js); the panel plays exactly that.
const unpack = ({ audio }) => Float32Array.from(new Int16Array(audio.buffer, audio.byteOffset, audio.byteLength / 2), (v) => v / 0x7fff);

// Text to Speech: the panel's sentence split (voice.js splitSentences), one engine request per
// sentence with the chosen voice, the sentences' audio back to back.
export function speak() {
  const run = engineRun("voice");
  return async (input) => {
    const [text, voice] = Array.isArray(input) ? input : [input, DEFAULT_VOICE];
    const parts = [];
    for (const sentence of splitSentences(text)) parts.push(unpack(await run({ text: sentence, voice })));
    const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
    parts.reduce((at, p) => (out.set(p, at), at + p.length), 0);
    return out;
  };
}

// Transcribe: the panel's cuts near pauses (transcribe-chunks.js speechCuts, injected as
// window.appSpeech), each chunk through the engine, each chunk's text trimmed, empty ones dropped.
export function transcribe() {
  const run = engineRun("transcribe");
  return async (pcm) => {
    const cuts = window.appSpeech.speechCuts(pcm, 16000), texts = [];
    for (let k = 0; k + 1 < cuts.length; k++) {
      const text = (await run(pcm.slice(cuts[k], cuts[k + 1]))).text.trim();
      if (text) texts.push(text);
    }
    return texts.join(" ");
  };
}

// ---- Background Remover: the cutout worker the panel runs (local-vision.js cutout) -----------
function canvas(w, h, fill = "#ffffff") {
  const el = document.createElement("canvas");
  el.width = w;
  el.height = h;
  const g = el.getContext("2d", { willReadFrequently: true });
  if (fill) { g.fillStyle = fill; g.fillRect(0, 0, w, h); }
  return g;
}
const toPng = (c) => new Promise((resolve) => c.toBlob(resolve, "image/png"));
export function cutout() {
  const run = appWorker("cutout");
  return async (input) => {
    // The panel hands the worker the photo as a PNG Blob, and shows the PNG it returns.
    const png = await run(typeof input === "string" ? await (await fetch(input)).blob() : await toPng(input));
    const bitmap = await createImageBitmap(png, { premultiplyAlpha: "none", colorSpaceConversion: "none" });
    const g = canvas(bitmap.width, bitmap.height, null);
    g.drawImage(bitmap, 0, 0);
    return g.getImageData(0, 0, bitmap.width, bitmap.height).data.filter((_, i) => i % 4 === 3);
  };
}

// ---- Extract Text: the panel's Tesseract set-up and page text --------------------------------
export async function extract() {
  const { default: tesseract } = await import(TESSERACT_URL);
  const worker = await new Promise((resolve, reject) => {
    // The panel also keeps the language file in IndexedDB (cacheMethod "write"); a fresh bench
    // page would only write it, so it reads without a cache.
    tesseract.createWorker("eng", 1, { langPath: ocrLanguage(files.tesseract.files["eng.traineddata.gz"]), cacheMethod: "none",
      errorHandler: reject }).then(resolve, reject);
  });
  await worker.setParameters(OCR_PARAMETERS);
  return async (page) => {
    // The panel draws the file on an opaque canvas and recognizes it as PNG.
    const { data } = await worker.recognize(await toPng(page), {}, { text: true, blocks: ocrBlocks("extract") });
    return joinPages([{ text: pageText(data) }]);
  };
}

// ---- Translate Subtitles: the panel's cue parser, the translation worker, the panel's export ---
export function translate() {
  const run = appWorker("translate-subtitles");
  return async (srt) => {
    const cues = parseCues(srt);
    const english = await run(cues.map((cue) => cue.text));
    cues.forEach((cue, i) => (cue.text = english[i]));
    // What the person saves: the English SRT, read back cue by cue.
    return parseCues(exportCues(cues, false)).map((cue) => cue.text);
  };
}

export function load(id) {
  if (id === "kokoro") return speak();
  if (id === "moonshine") return transcribe();
  if (id === "ormbg") return cutout();
  if (id === "best-int") return extract();
  if (id === "opus-mt") return translate();
  throw Error("Unknown adapter " + id);
}

// ---- Fixtures --------------------------------------------------------------------------------
// Text to Speech: the three fixed sentences (pooled as roundtrip_wer since December 2026), then
// seeded passages. `spoken` cases are graded on the words a listener hears (speakable()).
export function voiceCases(prompts) {
  const fixed = prompts.map((input, i) => ({ name: "sentence-" + i, input, reference: input }));
  const everyday = voicePassage(611, "everyday"), hard = voicePassage(612, "hard");
  return [...fixed,
    { name: "everyday", seed: 611, spoken: true, input: [everyday, DEFAULT_VOICE], reference: everyday },
    { name: "hard", seed: 612, spoken: true, input: [hard, DEFAULT_VOICE], reference: hard },
    { name: "hard-second-voice", seed: 612, spoken: true, input: [hard, SECOND_VOICE], reference: hard }];
}

function grain(g, seed, amount) {
  const { width, height } = g.canvas, img = g.getImageData(0, 0, width, height);
  let s = seed;
  for (let i = 0; i < img.data.length; i += 4) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    const d = ((s >>> 24) - 128) * amount / 128;
    for (let k = 0; k < 3; k++) img.data[i + k] = Math.max(0, Math.min(255, img.data[i + k] + d));
  }
  g.putImageData(img, 0, 0);
}
// Lines wrapped to a width, as drawn: the reference is exactly the drawn lines.
function wrap(g, text, width) {
  const out = [];
  let line = "";
  for (const word of text.split(" ")) {
    const next = line ? line + " " + word : word;
    if (line && g.measureText(next).width > width) { out.push(line); line = word; } else line = next;
  }
  if (line) out.push(line);
  return out;
}
// Extract Text: a seeded notice. Tiers: plain 20 px type; small 11 px type turned 2 degrees,
// softened and grainy; two columns of 13 px prose with light grain.
function documentCase(name, seed, { size, skew = 0, grainAmount = 0, blur = 0, columns = false }) {
  const doc = ocrDocument(seed, { columns }), lineH = Math.round(size * 1.6), font = size + "px Arial, sans-serif";
  const W = columns ? 1100 : Math.round(size * 34), probe = canvas(1, 1);
  probe.font = font;
  const colW = (W - 3 * 40) / 2;
  const left = columns ? doc.left.flatMap((p) => wrap(probe, p, colW)) : [];
  const right = columns ? doc.right.flatMap((p) => wrap(probe, p, colW)) : [];
  const body = columns ? Math.max(left.length, right.length) : doc.lines.length;
  const H = Math.round(lineH * (doc.head.length + body + 1) + 80);
  const g = canvas(W, H);
  g.save();
  g.translate(W / 2, H / 2);
  g.rotate((skew * Math.PI) / 180);
  g.translate(-W / 2, -H / 2);
  g.fillStyle = "#1b1f24";
  g.font = font;
  let y = 40 + size;
  for (const line of doc.head) { g.fillText(line, 40, y); y += lineH; }
  y += lineH;
  if (columns) {
    left.forEach((line, i) => g.fillText(line, 40, y + i * lineH));
    right.forEach((line, i) => g.fillText(line, 80 + colW, y + i * lineH));
  } else for (const line of doc.lines) { g.fillText(line, 40, y); y += lineH; }
  g.restore();
  if (blur) { const copy = canvas(W, H); copy.drawImage(g.canvas, 0, 0); g.filter = "blur(" + blur + "px)"; g.drawImage(copy.canvas, 0, 0); g.filter = "none"; }
  if (grainAmount) grain(g, seed, grainAmount);
  const reference = [...doc.head, ...(columns ? [...left, ...right] : doc.lines)].join("\n");
  return { name, seed, input: g.canvas, reference };
}
export function ocrCases(fixed) {
  return [...fixed,
    documentCase("notice", 711, { size: 20 }),
    documentCase("small-skewed", 712, { size: 11, skew: 2, grainAmount: 40, blur: 0.5 }),
    documentCase("two-column", 713, { size: 13, grainAmount: 20, columns: true })];
}

// Translate Subtitles: the committed everyday and hard cues (scores since December 2026), then
// seeded held-out cues drawn from the templates in references-legacy.mjs. Each case is an SRT file.
export async function subtitleCases() {
  const { tiers } = await (await fetch("/references/translate-es-en.json")).json();
  const fixed = Object.entries(tiers).map(([name, pairs]) => ({ name, pairs }));
  const seeded = [{ name: "seeded", seed: 811, pairs: subtitlePairs(811, "everyday", 10) },
    { name: "seeded-hard", seed: 812, pairs: subtitlePairs(812, "hard", 10) }];
  return [...fixed, ...seeded].map(({ name, seed, pairs }) => ({
    name, ...(seed && { seed }), input: srtOf(pairs.map(([es]) => es)), reference: pairs.map(([, en]) => en),
  }));
}
