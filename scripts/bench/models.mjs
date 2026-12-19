import { kittenRuntime } from "/kitten.js";
import { installDelivery } from "/delivery.js";
import files from "/model-files.json" with { type: "json" };
import { detectTiled, canvasMaker } from "/face-tiles.js";
import { lumaDiff, applyDetail, UPSCALE_DETAIL } from "/photo-detail.js";
import { contactColumns, duplicate } from "/contact-match.js";
import { passagesOf, rankPassages, searchPhrase } from "/passage-search.js";
import { keepVoice } from "/voice-mix.js";
import { parseCSV } from "./quality.mjs";
import { SCREENSHOTS } from "./references.mjs";

const cdn = "https://cdn.jsdelivr.net/npm/";
const wasm = { dtype: "q8", device: "wasm" };

const { kitten, kittenAssets } = kittenRuntime();
export { kittenAssets };

async function ocr(fast, blocks) {
  const { default: tesseract } = await import(cdn + "tesseract.js@6.0.1/dist/tesseract.esm.min.js");
  const hash = files.tesseract.files["eng.traineddata.gz"].sha256;
  const langPath = fast
    ? "https://raw.githubusercontent.com/tesseract-ocr/tessdata_fast/87416418657359cb625c412a48b6e1d6d41c29bd"
    : "https://models.tooldrawer.app/v1/" + hash;
  const worker = await new Promise((resolve, reject) => {
    tesseract.createWorker("eng", 1, {
      langPath, cacheMethod: "none", gzip: !fast, errorHandler: reject,
    }).then(resolve, reject);
  });
  await worker.setParameters({ preserve_interword_spaces: "1" });
  if (!blocks) return async input => (await worker.recognize(input)).data.text;
  // Spreadsheet reads word boxes, as the app does for tables.
  return async input => {
    const { data } = await worker.recognize(input, {}, { text: true, blocks: true });
    return { text: data.text, lines: (data.blocks || []).flatMap(b => b.paragraphs.flatMap(p => p.lines)) };
  };
}

// Caption, Clip, Bleep and Edit Audio: Whisper word times with the app's own corrections
// (alignTokenTimes, trimPauses), injected by run.mjs as window.appSpeech. One window only:
// the fixtures stay under the app's 24-second window step.
async function whisperWords(pipeline) {
  const asr = await pipeline("automatic-speech-recognition", "Xenova/whisper-tiny.en",
    { ...wasm, revision: files["whisper-tiny.en"].revision });
  window.appSpeech.alignTokenTimes(asr.model);
  return async input => {
    if (input.length > 24 * 16000) throw Error("Caption fixture longer than one window");
    const { chunks } = await asr(input, { return_timestamps: "word" });
    const words = [];
    for (const { text, timestamp: [s, e] } of chunks) {
      if (s == null || !text.trim()) continue;
      const end = Math.min(input.length / 16000, Math.max(s + 0.04, e ?? s + 0.4));
      if (end > s) words.push({ start: s, end, text: text.trim() });
    }
    return window.appSpeech.trimPauses(words, input, 16000);
  };
}

// Blur Faces: the app's MediaPipe detector, file and threshold, with its mask padding.
async function faces() {
  const root = cdn + "@mediapipe/tasks-vision@0.10.21/";
  const { FilesetResolver, FaceDetector } = await import(root + "vision_bundle.mjs");
  const fileset = await FilesetResolver.forVisionTasks(root + "wasm");
  const bytes = new Uint8Array(await (await fetch("https://storage.googleapis.com/mediapipe-models/face_detector/" +
    "blaze_face_short_range/float16/1/blaze_face_short_range.tflite")).arrayBuffer());
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)).toHex();
  if (hash !== "b4578f35940bf5a1a655214a1cce5cab13eba73c1297cd78e1a04c2380b0152f") throw Error("Face model hash mismatch");
  const model = await FaceDetector.createFromOptions(fileset, { baseOptions: { modelAssetBuffer: bytes }, minDetectionConfidence: 0.45 });
  // Same padding as images() in src/tools/workflow-images.js (tests/tool-quality.test.mjs checks it).
  // The app's own tiled detection (src/tools/face-tiles.js), then the same padding.
  return async input => detectTiled(i => model.detect(i), input, { makeCanvas: canvasMaker }).map(b =>
    [b.originX - b.width * 0.15, b.originY - b.height * 0.2, b.width * 1.3, b.height * 1.4]);
}

async function denoiser(legacy) {
  let create;
  if (legacy) {
    const root = cdn + "@jitsi/rnnoise-wasm@0.2.1/dist/";
    const module = await (await import(root + "rnnoise.js")).default({ locateFile: path => root + path });
    create = () => {
      const state = module._rnnoise_create(0), ptr = module._malloc(480 * 4);
      const samples = module.HEAPF32.subarray(ptr / 4, ptr / 4 + 480);
      return {
        processFrame(frame) {
          samples.set(frame);
          module._rnnoise_process_frame(state, ptr, ptr);
          frame.set(samples);
        },
        destroy() { module._rnnoise_destroy(state); module._free(ptr); },
      };
    };
  } else {
    const { Rnnoise } = await import(cdn + "@shiguredo/rnnoise-wasm@2025.1.5/dist/rnnoise.js");
    const model = await Rnnoise.load();
    if (model.frameSize !== 480) throw Error("Unexpected frame size");
    create = () => model.createDenoiseState();
  }
  return input => {
    const state = create(), frame = new Float32Array(480), output = new Float32Array(input.length);
    const voice = new Float32Array(Math.ceil(input.length / 480));
    try {
      // Jitsi delays one frame, the pinned Shiguredo release delays two.
      const delay = legacy ? 480 : 960;
      for (let i = 0; i < input.length + delay; i += 480) {
        for (let j = 0; j < 480; j++) frame[j] = (input[i + j] ?? 0) * 32768;
        const heard = state.processFrame(frame);
        if (i >= delay) {
          for (let j = 0; j < 480 && i - delay + j < input.length; j++) output[i - delay + j] = frame[j] / 32768;
          if ((i - delay) / 480 < voice.length) voice[(i - delay) / 480] = heard || 0;
        }
      }
      // The shipped Shiguredo path keeps some of the original under a voice, as the app does.
      return legacy ? output : keepVoice(output, input, voice, 480);
    } finally { state.destroy(); }
  };
}

// The app's own worker programs (compactScript in src/tools/compact-worker.js, and
// workflow-models.js), injected by run.mjs as window.appWorkers. One worker per model; jobs run
// one at a time.
const workers = {};
function appWorker(type) {
  const worker = workers[type] ??= new Worker(URL.createObjectURL(new Blob([window.appWorkers[type]], { type: "text/javascript" })));
  return input => new Promise((resolve, reject) => {
    worker.onmessage = ({ data }) => {
      if (data?.error) reject(Error(data.error));
      else if (data && "result" in data) resolve(data.result);
    };
    worker.onerror = e => reject(Error(e.message || "Worker failed"));
    worker.postMessage({ type, input });
  });
}
const rgbaOf = c => c.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, c.width, c.height).data;
async function alphaOfPng(blob) {
  const bitmap = await createImageBitmap(blob, { premultiplyAlpha: "none" });
  const g = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d");
  g.drawImage(bitmap, 0, 0);
  bitmap.close();
  return g.getImageData(0, 0, g.canvas.width, g.canvas.height).data.filter((_, i) => i % 4 === 3);
}

// Image Upscaler: the app's tiled ESPCN run, then its luminance merge at the default Detail over
// the browser's smooth 3x enlargement, as the panel shows it.
function upscaler() {
  const run = appWorker("upscale");
  return async small => {
    const { width, height } = small;
    const luma = await run({ width, height, rgb: rgbaOf(small) });
    const base = smooth3x(small);
    return applyDetail(base, lumaDiff(base, luma), UPSCALE_DETAIL / 100, new Uint8ClampedArray(base.length));
  };
}
// The panel's starting point: the photo drawn at 3x with high-quality smoothing.
export function smooth3x(small) {
  const big = document.createElement("canvas");
  big.width = small.width * 3;
  big.height = small.height * 3;
  const g = big.getContext("2d", { willReadFrequently: true });
  g.imageSmoothingQuality = "high";
  g.drawImage(small, 0, 0, big.width, big.height);
  return g.getImageData(0, 0, big.width, big.height).data;
}

// Clean Contacts: every pair the app's rule would suggest, as if the person kept each pair
// separate. No model and no download.
function contactPairs() {
  return async text => {
    const [headers, ...rows] = parseCSV(text);
    const { name, email } = contactColumns(headers), skipped = new Map(), pairs = [];
    for (let pair; (pair = duplicate(rows, name, email, skipped));) {
      const [i, j] = pair;
      if (!skipped.has(rows[i])) skipped.set(rows[i], new Set());
      skipped.get(rows[i]).add(rows[j]);
      pairs.push(pair);
    }
    return pairs;
  };
}

// Find a Screenshot: OCR each screenshot as the app does, then the app's passage search for each
// remembered phrase and, through the app's BGE Micro worker, each related-wording question.
// Returns the screenshots each query found, best first.
async function screenshotSearch() {
  const read = await ocr(false), embed = appWorker("cluster");
  return async images => {
    const pages = [];
    for (const [index, image] of images.entries()) pages.push({ name: "shot-" + index, index, text: (await read(image)).trim() });
    const { passages, lower } = passagesOf(pages);
    const vectors = await embed(passages.map(p => p.text)), hits = [];
    for (const [query, shot] of SCREENSHOTS.entries()) {
      for (const [mode, phrase] of [["words", shot.words], ["related", shot.related]]) {
        const q = searchPhrase(phrase);
        const ranked = mode === "words" ? rankPassages(passages, lower, q)
          : rankPassages(passages, lower, q, { vectors, target: (await embed([q]))[0] });
        hits.push({ query, mode, pages: ranked.map(p => p.index) });
      }
    }
    return hits;
  };
}

export async function load(id, task) {
  if (id === "kitten08") return kitten(true);
  if (id === "kitten") return kitten();
  if (id === "best-int" || id === "fast") return ocr(id === "fast", task === "spreadsheet");
  if (id === "blazeface") return faces();
  if (id === "rnnoise" || id === "jitsi") return denoiser(id === "jitsi");
  if (id === "espcn") return upscaler();
  // Trace My Toy: the app's TEED worker; the edge map is scored at the panel's default Detail.
  if (id === "teed") { const run = appWorker("trace"); return c => run({ width: c.width, height: c.height, rgb: rgbaOf(c) }); }
  // Who Said What: the app's Pyannote worker, with its window alignment.
  if (id === "pyannote") return appWorker("speaker-turns");
  if (id === "rules") return contactPairs();
  if (id === "bge-micro") return screenshotSearch();
  // Background Remover: the app's cutout worker (OR-MBG, then IS-Net on holes inside the
  // subject), scored on the alpha of the PNG the panel saves.
  if (id === "ormbg") { const run = appWorker("cutout"); return async input => alphaOfPng(await run(input)); }
  installDelivery(files, self);
  if (id === "kokoro") {
    const { KokoroTTS } = await import(cdn + "kokoro-js@1.2.1/dist/kokoro.web.js");
    const tts = await KokoroTTS.from_pretrained("onnx-community/Kokoro-82M-v1.0-ONNX", wasm);
    return async (text, voice = "af_heart") => (await tts.generate(text, { voice })).audio;
  }
  const { pipeline, env } = await import(cdn + "@huggingface/transformers@4.3.2");
  env.allowLocalModels = false;
  env.backends.onnx.wasm.numThreads = 1;
  if (id === "whisper-words") return whisperWords(pipeline);
  if (id === "opus-mt") {
    // Translate Subtitles: the pinned Marian Spanish to English model, one cue at a time.
    const run = await pipeline("translation", "Xenova/opus-mt-es-en", { ...wasm, revision: "eadfd7c658a9d8929ac3b8e996b68a68e2c7d480" });
    return async cues => {
      const out = [];
      for (const text of cues) out.push((await run(text, { max_new_tokens: 160 }))[0].translation_text);
      return out;
    };
  }
  if (id === "moonshine" || id === "whisper") {
    const asr = await pipeline("automatic-speech-recognition",
      id === "moonshine" ? "onnx-community/moonshine-tiny-ONNX" : "Xenova/whisper-tiny.en", wasm);
    if (id === "whisper") return async input => (await asr(input)).text;
    // The app's Moonshine runtime stops after six tokens per whole second of audio
    // (src/tools/moonshine-js/transcriber.js), which ends repetition loops early.
    return async input => (await asr(input, { max_new_tokens: Math.max(1, Math.floor(input.length / 16000) * 6) })).text;
  }
  const cutout = await pipeline("background-removal", "Xenova/modnet", { ...wasm, revision: "fa2fa546052fba4c08921230a26cc69a333fca12" });
  return async input => {
    const [image] = await cutout([input]);
    if (image.channels !== 4) throw Error("Expected RGBA");
    return image.data.filter((_, i) => i % 4 === 3);
  };
}
