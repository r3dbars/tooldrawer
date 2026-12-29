// Shipped speech and cutout workers injected by run.mjs.
import { speechText, voiceParts } from "/voice-sentences.js";
import { KOKORO_VOICES } from "/kokoro-voices.js";
import { voicePassage } from "../references-legacy.mjs";
import { appWorker } from "../models.mjs";

export const ADAPTERS = new Set(["kokoro", "moonshine", "ormbg"]);
// The tasks these adapters measure. Other callers (Edit Video's narrator and grader) keep the
// page loaders in models.mjs.
export const TASKS = new Set(["voice", "transcribe", "transcribe-hard", "cutout", "cutout-hard"]);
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

// Use the panel's sentence boundaries and spoken text. The grader keeps the original script.
export function speak() {
  const run = engineRun("voice");
  return async (input) => {
    const [text, voice] = Array.isArray(input) ? input : [input, DEFAULT_VOICE];
    const parts = [];
    const { gain } = KOKORO_VOICES.find((v) => v.id === voice); // The level the panel sends with the voice.
    for (const sentence of voiceParts(text)) parts.push(unpack(await run({ text: speechText(sentence), voice, gain })));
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

export function load(id) {
  if (id === "kokoro") return speak();
  if (id === "moonshine") return transcribe();
  if (id === "ormbg") return cutout();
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
