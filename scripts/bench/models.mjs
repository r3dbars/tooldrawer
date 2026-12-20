import { kittenRuntime } from "/kitten.js";
import { installDelivery } from "/delivery.js";
import files from "/model-files.json" with { type: "json" };
import { detectTiled, canvasMaker } from "/face-tiles.js";
import { lumaDiff, applyDetail, blendColors, UPSCALE_DETAIL, ENHANCE_DETAIL } from "/photo-detail.js";
import { contactColumns, duplicate } from "/contact-match.js";
import { passagesOf, rankPassages, searchPhrase } from "/passage-search.js";
import { keepVoice } from "/voice-mix.js";
import { OCR, ocrMirror, ocrOutput } from "/ocr-settings.js";
import { parseCSV } from "./quality.mjs";
import { SCREENSHOTS } from "./references.mjs";
import { TEXT_TASKS, TEXT_ADAPTERS, textAdapter } from "./text-bench.mjs";
import { loadImage } from "./image-tasks.mjs";

const cdn = "https://cdn.jsdelivr.net/npm/";
const wasm = { dtype: "q8", device: "wasm" };

const { kitten, kittenAssets } = kittenRuntime();
export { kittenAssets };

// The OCR panels' Tesseract (ocr-settings.js): runtime, language file, engine and parameters.
export async function ocr(fast, blocks) {
  const { default: tesseract } = await import(cdn + OCR.runtime);
  const hash = files.tesseract.files["eng.traineddata.gz"].sha256;
  const langPath = fast
    ? "https://raw.githubusercontent.com/tesseract-ocr/tessdata_fast/87416418657359cb625c412a48b6e1d6d41c29bd"
    : ocrMirror(hash);
  const worker = await new Promise((resolve, reject) => {
    tesseract.createWorker(OCR.lang, OCR.oem, {
      langPath, cacheMethod: "none", gzip: !fast, errorHandler: reject,
    }).then(resolve, reject);
  });
  await worker.setParameters(OCR.params);
  if (!blocks) return async input => (await worker.recognize(input, {}, ocrOutput(false))).data.text;
  // Spreadsheet reads word boxes, as the app does for tables.
  return async input => {
    const { data } = await worker.recognize(input, {}, ocrOutput(true));
    return { text: data.text, lines: (data.blocks || []).flatMap(b => b.paragraphs.flatMap(p => p.lines)) };
  };
}

// Caption, Clip, Bleep and Edit Audio: Whisper word times with the app's own corrections
// (alignTokenTimes, joinWindow, trimPauses), injected by run.mjs as window.appSpeech. Longer
// input is split as infer() splits it (src/tools/inference.js): the app's speechWindows, each
// window's words placed by the worker's chunkWords, joined in order. Input up to 24 seconds is
// one window holding the whole recording.
async function whisperWords(pipeline) {
  const asr = await pipeline("automatic-speech-recognition", "Xenova/whisper-tiny.en",
    { ...wasm, revision: files["whisper-tiny.en"].revision });
  window.appSpeech.alignTokenTimes(asr.model);
  const rate = 16000;
  return async input => {
    const words = [];
    for (const { at, first, end } of window.appSpeech.speechWindows(input.length, rate)) {
      const { chunks } = await asr(input.slice(first, end), { return_timestamps: "word" });
      window.appSpeech.joinWindow(words, window.appSpeech.chunkWords(chunks, first, input.length), at / rate);
    }
    return window.appSpeech.trimPauses(words, input, rate);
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
export function appWorker(type) {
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

// Image Upscaler, as the panel shows it at its default Detail over the browser's smooth 3x
// enlargement: the app's worker with the compact 4x model ("realesrgan", its colors), or the
// small ESPCN model it falls back to and uses for large images on the CPU ("espcn", luminance).
function upscaler(quick) {
  const run = appWorker("upscale");
  return async small => {
    const { width, height } = small;
    const { pixels, model } = await run({ width, height, rgb: rgbaOf(small), quick });
    if (model !== (quick ? "quick" : "enhance")) throw Error("The upscale worker used another model");
    const base = smooth3x(small), out = new Uint8ClampedArray(base.length);
    return quick ? applyDetail(base, lumaDiff(base, pixels), UPSCALE_DETAIL / 100, out)
      : blendColors(base, pixels, ENHANCE_DETAIL / 100, out);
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
// Returns the screenshots each query found, best first. A guard set passes its own screens.
async function screenshotSearch() {
  const read = await ocr(false), embed = appWorker("cluster");
  return async (images, screens = SCREENSHOTS) => {
    const pages = [];
    for (const [index, image] of images.entries()) pages.push({ name: "shot-" + index, index, text: (await read(image)).trim() });
    const { passages, lower } = passagesOf(pages);
    const vectors = await embed(passages.map(p => p.text)), hits = [];
    for (const [query, shot] of screens.entries()) {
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

let delivered = false;
export async function load(id, task) {
  // Compare, Client Check, Private Copy, Fit Thread, Note Sorter, Feedback Themes, Find the Source.
  if (TEXT_TASKS.includes(task)) {
    if (TEXT_ADAPTERS[task] !== id) throw Error("No adapter " + id + " for " + task + ": text tasks run the shipped model only");
    return textAdapter(task, appWorker);
  }
  if (id === "depth-anything-v2-small") return (await import("./tasks/depth-adapter.mjs")).depthAdapter();
  const image = await loadImage(id, appWorker);
  if (image) return image;
  // Document, OCR and data tools (scripts/bench/tasks/docs.mjs).
  const docs = await import("./tasks/docs.mjs");
  if (docs.ADAPTERS.has(id)) return docs.load(id, task);
  // Text to Speech, Transcribe, Background Remover, Extract Text and Translate Subtitles through
  // the app's own workers and panel code (scripts/bench/tasks/legacy.mjs).
  const legacy = await import("./tasks/legacy.mjs");
  if (legacy.ADAPTERS.has(id) && legacy.TASKS.has(task)) return legacy.load(id);
  if (id === "kitten08" || id === "kitten") {
    // Candidates: the Kitten engine in its default voice (a case's Kokoro voice does not apply).
    const say = await kitten(id === "kitten08");
    return (input) => say(Array.isArray(input) ? input[0] : input);
  }
  if (id === "best-int" || id === "fast") return ocr(id === "fast", task === "spreadsheet");
  if (id === "blazeface") return faces();
  if (id === "rnnoise" || id === "jitsi") return denoiser(id === "jitsi");
  if (id === "realesrgan" || id === "espcn") return upscaler(id === "espcn");
  // Trace My Toy: the app's TEED worker; the edge map is scored at the panel's default Detail.
  if (id === "teed") { const run = appWorker("trace"); return c => run({ width: c.width, height: c.height, rgb: rgbaOf(c) }); }
  if (id === "htdemucs-fp16") return (await import("./tasks/split-song.mjs")).songAdapter(window.appWorkers["split-song"]);
  // Who Said What: the app's Pyannote worker, with its window alignment.
  if (id === "pyannote") return appWorker("speaker-turns");
  if (id === "rules") return contactPairs();
  if (id === "bge-micro") return screenshotSearch();
  // Audio tool tasks: narration and sound labels (scripts/bench/tasks/audio.mjs).
  if (id === "yamnet" || task === "audiobook" || task === "listening-queue") return (await import("./tasks/audio.mjs")).audioAdapter(id, task);
  // Once per page: a fixture or grader may load a second model after the first.
  delivered ||= (installDelivery(files, self), true);
  // The audio tasks' fixtures, narrator and grader (tasks/audio.mjs) keep the page loaders they
  // were measured with. Text to Speech and Transcribe themselves run the app's engine above.
  if (id === "kokoro") {
    const { KokoroTTS } = await import(cdn + "kokoro-js@1.2.1/dist/kokoro.web.js");
    const tts = await KokoroTTS.from_pretrained("onnx-community/Kokoro-82M-v1.0-ONNX", wasm);
    return async (text, voice = "af_heart") => (await tts.generate(text, { voice })).audio;
  }
  const { pipeline, env } = await import(cdn + "@huggingface/transformers@4.3.2");
  env.allowLocalModels = false;
  env.backends.onnx.wasm.numThreads = 1;
  if (id === "whisper-words") return whisperWords(pipeline);
  if (id === "moonshine") {
    const asr = await pipeline("automatic-speech-recognition", "onnx-community/moonshine-tiny-ONNX", wasm);
    return async input => (await asr(input, { max_new_tokens: Math.max(1, Math.floor(input.length / 16000) * 6) })).text;
  }
  if (id === "whisper") {
    // Candidate: Whisper Tiny on the same cuts (browser.mjs).
    const asr = await pipeline("automatic-speech-recognition", "Xenova/whisper-tiny.en", wasm);
    return async input => (await asr(input)).text;
  }
  if (id !== "modnet") throw Error("Unknown adapter " + id);
  // Candidate: MODNet through the library's background-removal pipeline.
  const cutout = await pipeline("background-removal", "Xenova/modnet", { ...wasm, revision: "fa2fa546052fba4c08921230a26cc69a333fca12" });
  return async input => {
    const [image] = await cutout([input]);
    if (image.channels !== 4) throw Error("Expected RGBA");
    return image.data.filter((_, i) => i % 4 === 3);
  };
}
