// Finds the words, hesitations and pauses in English speech. Runs inside the
// Edit Video worker, on the processor only. Nothing here touches the network:
// `fetchAsset` supplies every model file and `runtime` holds this site's own
// copies of the two libraries.
//
// pcm is mono 16 kHz. All times are in seconds.
import { detectCuts } from "./precise-cuts.js";
import { handheld } from "../device.js";
import { libraryName } from "../video-libraries.js";

const RATE = 16000;
const LOADING = "Preparing model…", DOWNLOADING = "Downloading model…";

// Everything the transcriber may ask for. It probes for optional files too, and
// anything missing from this list is answered with a 404 instead of a request.
export const NANO_FILES = [
  "config.json", "generation_config.json", "preprocessor_config.json", "processor_config.json",
  "tokenizer.json", "tokenizer_config.json", "special_tokens_map.json", "chat_template.jinja",
  "alignment_tokenizer/tokenizer.json", "alignment_tokenizer/tokenizer_config.json",
  "onnx/encoder_model_q4.onnx", "onnx/encoder_model_q4.onnx_data",
  "onnx/decoder_model_merged_q4.onnx", "onnx/decoder_model_merged_q4.onnx_data",
];
export const CHECKS = ["clarity", "silero", "nemo80_vad_conv", "marble", "firered_conv", "fire", "sounds", "speakers"];

// Rough download sizes in MB, only so the loading bar moves at an even pace. The
// pinned sizes and hashes live with the downloads in assets.js.
const WEIGHT = {
  "nano/onnx/encoder_model_q4.onnx_data": 423, "nano/onnx/decoder_model_merged_q4.onnx_data": 119.6,
  "clarity.onnx": 13.6, "sounds.onnx": 6.7, "speakers.onnx": 6, "fire.onnx": 2.4, "silero.onnx": 2.2,
};
const TOTAL = Object.values(WEIGHT).reduce((a, b) => a + b);

// Say which step failed, and with which model, so the page can word it and report it.
const at = (stage, work, model) => work.catch((error) => {
  const tagged = error && typeof error === "object" ? error : new Error(String(error));
  try {
    tagged.stage ??= stage;
    if (model) tagged.model ??= model;
  } catch {}
  throw tagged;
});
const plain = (message, code) => Object.assign(new Error(message), { plain: true, code });

// Phones and tablets stay at 2 until more is tested on a physical one.
export function threadCount(isolated = globalThis.crossOriginIsolated, n = navigator) {
  if (!isolated) return 1;
  return Math.min(handheld(n) ? 2 : 4, n.hardwareConcurrency || 1);
}

function windowOf(pcm, start, size) {
  if (start >= 0 && start + size <= pcm.length) return pcm.subarray(start, start + size);
  const out = new Float32Array(size);
  out.set(pcm.subarray(Math.max(0, start), Math.max(0, start + size)), Math.max(0, -start));
  return out;
}

// Both libraries use the same plain CPU build, so it downloads once. Each extra
// thread starts from the script again. From a blob it needs no second request
// and takes on the page's isolation. A thread that cannot start never reports
// back, and the job would wait forever.
async function wasmSettings(base) {
  const numThreads = threadCount();
  let mjs = base + libraryName("ort-wasm-simd-threaded.mjs");
  let blob;
  if (numThreads > 1) {
    const response = await fetch(mjs);
    if (!response.ok) throw Object.assign(new Error("Runtime download failed"), { status: response.status });
    blob = URL.createObjectURL(new Blob([await response.text()], { type: "text/javascript" }));
    mjs = blob;
  }
  return {
    numThreads,
    wasmPaths: { mjs, wasm: base + libraryName("ort-wasm-simd-threaded.wasm") },
    close() { if (blob) { URL.revokeObjectURL(blob); blob = ""; } },
  };
}

// Answers the transcriber's file requests from pinned assets. The bytes are
// only fetched when it reads them, since it also asks just to see what exists,
// and they are handed over without a copy: the largest file is over 400 MB.
export function assetFetch(root, load) {
  return async (url) => {
    const path = String(url).split(/[?#]/)[0].replace(/([^:])\/{2,}/g, "$1/");
    const name = path.startsWith(root) ? path.slice(root.length) : "";
    if (!name.startsWith("nano/") || !NANO_FILES.includes(name.slice(5))) return { ok: false, status: 404, headers: new Headers() };
    return {
      ok: true, status: 200, headers: new Headers(),
      async arrayBuffer() {
        const bytes = await load(name);
        return bytes.byteLength === bytes.buffer.byteLength ? bytes.buffer : bytes.slice().buffer;
      },
    };
  };
}

// What this file calls the model that a pinned file belongs to.
const modelOf = (path) => (path.startsWith("nano/") ? "speech" : path.replace(".onnx", ""));

// Starts the transcriber and reads the small checking models alongside it, so
// a dropped connection shows up now and not minutes into the work.
async function prepare({ base, fetchAsset, runtime, wasm, note, wordsOnly }, post, signal) {
  const began = performance.now(), missed = new Set();
  let fetched = began;
  const total = wordsOnly ? WEIGHT["nano/onnx/encoder_model_q4.onnx_data"] + WEIGHT["nano/onnx/decoder_model_merged_q4.onnx_data"] : TOTAL;
  const received = new Map();
  let shown = -1, downloading = false;
  function report() {
    let sum = 0;
    for (const [path, share] of received) sum += share * (WEIGHT[path] ?? 0);
    const share = Math.min(1, sum / total);
    if (share < 1 && share - shown < 0.005) return;
    if (share <= shown) return;
    shown = share;
    post({ type: "progress", fraction: 0.01 + 0.06 * share, label: downloading && share < 1 ? DOWNLOADING : LOADING,
      ...(downloading && { transfer: { received: Math.round(sum * 1e6), total: Math.round(total * 1e6) } }) });
  }
  // assets.js says whether each file was saved, and when browser storage failed.
  // Pass on the fixed fields only: the browser's own message stays here.
  function noted(model, { kind, stage, err } = {}) {
    if (kind === "error") return note({ model, warning: stage, name: err?.name, code: err?.code });
    if (stage !== "cache_miss") return;
    if (!downloading) {
      // Say so now. The first bytes can take a while.
      downloading = true;
      shown = -1;
      report();
    }
    if (missed.has(model)) return;
    missed.add(model);
    if (model === "speech") note({ model, stage });
  }
  const load = (path, model = modelOf(path)) => at("model_fetch", (async () => {
    signal.throwIfAborted();
    const bytes = await fetchAsset(path, signal, (share) => {
      received.set(path, share);
      report();
    }, (told) => noted(model, told));
    signal.throwIfAborted();
    received.set(path, 1);
    report();
    if (model === "speech") fetched = performance.now();
    return bytes;
  })(), model);

  note({ model: "speech", stage: "fetch_start" });
  const lib = await at("model_fetch", runtime.transformers(base), "speech");
  const { env } = lib, root = "/edit-video-assets/";
  env.allowRemoteModels = false;
  env.allowLocalModels = true;
  env.localModelPath = root;
  env.useBrowserCache = false; // assets.js keeps the files.
  env.useWasmCache = false;
  env.fetch = assetFetch(root, load);
  Object.assign(env.backends.onnx.wasm, wasm);
  const files = new Map();
  const [pipe] = await Promise.all([
    at("model_session", lib.pipeline("automatic-speech-recognition", "nano", { device: "wasm", dtype: "q4" }), "speech").then((pipe) => {
      const tell = (stage, ms) => note({ model: "speech", stage, ms });
      if (!missed.has("speech")) tell("cache_hit");
      tell("fetch_done", fetched - began);
      tell("session_created", performance.now() - fetched);
      tell("ready");
      return pipe;
    }),
    ...(wordsOnly ? [] : CHECKS).map(async (name) => files.set(name, await load(name + ".onnx"))),
  ]);
  return { pipe, files, missed };
}

const untimed = () => plain("Could not time every word in this video. Try a shorter clip.", "inference_failed");
const letters = (text) => text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

// One stretch of speech as words with their own times, offset to the video.
// Any word the model wrote but could not place fails the whole job. Leaving out
// a "not" would change what the transcript says, and a guessed time would cut
// into somebody's speech.
export function timedWords(result, offset, limit) {
  const { text, chunks, alignment_error, unaligned_words } = result ?? {};
  if (!Array.isArray(chunks) || alignment_error || unaligned_words?.length) throw untimed();
  const words = [];
  for (const chunk of chunks) {
    const said = String(chunk.text ?? "").trim();
    if (!said) continue;
    const [a, b] = chunk.timestamp ?? [];
    const start = offset + Math.max(0, a), end = Math.min(limit, offset + b);
    if (!Number.isFinite(a) || !Number.isFinite(b) || !(end > start) || start < (words.at(-1)?.start ?? 0)) throw untimed();
    words.push({ text: said, start, end });
  }
  // The library skips a word it has no sounds for, without saying so.
  if (letters(text ?? "") !== letters(words.map((word) => word.text).join(""))) throw untimed();
  return words;
}

export async function transcript(pipe, pcm, post, signal) {
  const words = [];
  let from = 0;
  post({ type: "progress", fraction: 0.08, label: "Reading the words" });
  for (const part of pipe.processor.feature_extractor.split_audio(pcm)) {
    signal.throwIfAborted();
    const offset = from / RATE;
    from += part.length;
    const timed = part.length >= 1600 && part.some((x) => Math.abs(x) >= 0.004)
      ? timedWords(await pipe(part, { language: "en", transcript_mode: "verbatim", return_timestamps: "word" }), offset, from / RATE)
      : [];
    words.push(...timed);
    post({ type: "words", words: timed, fraction: 0.08 + 0.6 * from / pcm.length });
  }
  return words;
}

async function checkers({ base, runtime, wasm, note }, { files, missed }, signal) {
  const ort = await at("model_fetch", runtime.ort(base));
  Object.assign(ort.env.wasm, wasm);
  const sessions = new Map();
  async function run(name, feed) {
    signal.throwIfAborted();
    if (!sessions.has(name)) {
      const began = performance.now();
      note({ model: name, stage: "start" });
      sessions.set(name, await at("model_session", ort.InferenceSession.create(files.get(name), {
        executionProviders: ["wasm"], logSeverityLevel: 3,
      }), name));
      files.delete(name);
      note({ model: name, stage: "ready", ms: performance.now() - began, cache: !missed.has(name) });
    }
    return at("model_infer", sessions.get(name).run(feed), name);
  }
  const float = (data, dims = [1, data.length]) => new ort.Tensor("float32", data, dims);
  const int = (n, dims = [1]) => new ort.Tensor("int64", BigInt64Array.of(BigInt(n)), dims);
  return { run, float, int, close: () => Promise.all([...sessions.values()].map((s) => s.release())) };
}

// How likely each 10 ms frame is a hesitation, averaged over five shifted
// six-second windows. Only windows whose middle five seconds can reach a
// candidate run.
export async function acoustic(pcm, candidates, { float, run }, progress) {
  const prob = new Float32Array(Math.ceil(pcm.length / 160));
  const windows = new Set();
  for (const { start, end } of candidates) {
    for (let t = Math.max(-4, Math.floor(start - 0.6) - 4); t <= Math.floor(end + 0.6) && t * RATE < pcm.length; t++) windows.add(t);
  }
  let done = 0;
  for (const t of windows) {
    const audio = float(windowOf(pcm, t * RATE - 8000, 96000));
    let probs;
    try {
      ({ probs } = await run("clarity", { audio }));
      for (let j = 0; j < 500; j++) {
        const i = t * 100 + j, k = (j + 50) * 5;
        if (i >= 0 && i < prob.length) prob[i] += (probs.data[k + 2] + probs.data[k + 3]) / 5;
      }
    } finally {
      audio.dispose?.();
      probs?.dispose?.();
    }
    progress(++done / windows.size);
  }
  return prob;
}

// Scores spaced `step` samples apart, read off every 10 ms.
export function grid(scores, step, size) {
  const out = new Float32Array(size);
  for (let i = 0; i < size; i++) {
    const x = Math.min(scores.length - 1, i * 160 / step), a = Math.floor(x);
    out[i] = scores[a] + (x - a) * ((scores[a + 1] ?? scores[a]) - scores[a]);
  }
  return out;
}

// Three independent opinions on where there is speech.
export async function voice(pcm, { float, int, run }, progress) {
  const size = Math.ceil(pcm.length / 160);
  let state = float(new Float32Array(256), [2, 1, 128]);
  const silero = [], sr = int(RATE, []);
  try {
    for (let i = 0; i < pcm.length; i += 512) {
      const input = float(windowOf(pcm, i - 64, 576));
      let output, stateN;
      try {
        ({ output, stateN } = await run("silero", { state, sr, input }));
        silero.push(output.data[0]);
      } finally {
        input.dispose?.();
        output?.dispose?.();
        state.dispose?.();
      }
      state = stateN;
      if (i % 262144 === 0) progress(0.5 * i / pcm.length);
    }
  } finally {
    sr.dispose?.();
    state?.dispose?.();
  }
  const tracks = [grid(silero, 512, size)];
  // Neighboring 10 s windows overlap, and the scores near each seam are dropped.
  for (const [name, prep, step, context, pad] of [
    ["marble", "nemo80_vad_conv", 320, 80, 0],
    ["fire", "firered_conv", 160, 170, 240],
  ]) {
    const frames = 160000 / step, scores = [];
    for (let from = 0; from < pcm.length; from += (frames - 2 * context) * step) {
      const block = pcm.subarray(from, from + 160000 + pad);
      const waveforms = float(block), waveforms_lens = int(block.length);
      let features, features_lens, logits, probabilities;
      try {
        ({ features, features_lens } = await run(prep, { waveforms, waveforms_lens }));
        ({ logits, probabilities } = await run(name, { features, lengths: features_lens }));
        const last = from + block.length >= pcm.length;
        const count = last ? Math.floor((block.length - pad + (pad ? 0 : 160)) / step) : frames - context;
        for (let i = from ? context : 0; i < count; i++) {
          scores.push(probabilities ? probabilities.data[i] : 1 / (1 + Math.exp(logits.data[2 * i] - logits.data[2 * i + 1])));
        }
        if (last) break;
      } finally {
        waveforms.dispose?.();
        waveforms_lens.dispose?.();
        features?.dispose?.();
        features_lens?.dispose?.();
        logits?.dispose?.();
        probabilities?.dispose?.();
      }
    }
    tracks.push(grid(scores, step, size));
    progress(tracks.length === 2 ? 0.75 : 1);
  }
  return tracks;
}

// Reasons to leave a cut alone: somebody laughs, or two people talk at once.
export function guards(pcm, { float, run }) {
  const laughs = new Map(), windows = new Map();
  async function laughter(start, end) {
    for (let tick = Math.floor(4 * start); tick <= Math.floor(4 * end); tick++) {
      if (!laughs.has(tick)) {
        const waveform = float(windowOf(pcm, tick * 4000 - RATE, 32000));
        let logits;
        try {
          ({ logits } = await run("sounds", { waveform }));
          laughs.set(tick, [16, 18, 19, 20, 21].some((k) => logits.data[k] > 0.09));
        } finally {
          waveform.dispose?.();
          logits?.dispose?.();
        }
      }
      if (laughs.get(tick)) return true;
    }
    return false;
  }
  async function overlap(start, end) {
    for (let x = start; x < end; x += 2) {
      let votes = 0;
      for (const shift of [3, 5, 7]) {
        const from = Math.max(0, Math.min(Math.floor(pcm.length / RATE) - 10, Math.floor(x) - shift));
        if (!windows.has(from)) {
          const input_values = float(windowOf(pcm, from * RATE, 160000), [1, 1, 160000]);
          let logits;
          try {
            ({ logits } = await run("speakers", { input_values }));
            windows.set(from, Float32Array.from(logits.data));
            if (windows.size > 16) windows.delete(windows.keys().next().value);
          } finally {
            input_values.dispose?.();
            logits?.dispose?.();
          }
        }
        const p = windows.get(from);
        for (let i = 0; i < p.length; i += 7) {
          const t = from + (495 + i / 7 * 270) / RATE;
          if (t >= x - 0.04 && t < Math.min(end, x + 2) + 0.04 &&
              Math.exp(p[i + 4]) + Math.exp(p[i + 5]) + Math.exp(p[i + 6]) >= 0.55) {
            votes++;
            break;
          }
        }
        if (votes >= 2) return true;
      }
    }
    return false;
  }
  return { laughter, overlap };
}

// These addresses are only known at run time, so the bundler leaves them alone.
const libraries = {
  transformers: (base) => import(base + libraryName("transformers.min.js")),
  ort: (base) => import(base + libraryName("ort.wasm.min.mjs")),
};

// base: the folder that holds the libraries, ending in "/".
// fetchAsset(path, signal, progress, note): resolves to a pinned file's bytes.
// progress gets a fraction. See fetchVideoAsset in assets.js.
// note receives each model's load as it happens, in fixed names. See loads.js.
export async function analyzeSpeech(pcm, post, signal, { base, fetchAsset, runtime = libraries, wordsOnly = false, note = () => {} }) {
  const progress = (fraction, label) => post({ type: "progress", fraction, label });
  progress(0.01, LOADING);
  const wasm = await at("model_fetch", wasmSettings(base), "speech");
  try {
    const source = { base, fetchAsset, runtime, note, wordsOnly, wasm };
    const { pipe, ...checks } = await prepare(source, post, signal);
    let words;
    try {
      words = await at("model_infer", transcript(pipe, pcm, post, signal), "speech");
    } finally {
      await pipe.dispose();
    }
    if (wordsOnly) return { words };
    if (!words.length) return { pieces: [], held: 0 };
    const models = await checkers(source, checks, signal);
    try {
      return await at("model_infer", detectCuts(pcm, words, {
        ...guards(pcm, models),
        acoustic: (candidates) => acoustic(pcm, candidates, models, (f) => progress(0.68 + 0.12 * f, "Checking hesitations")),
        voice: () => voice(pcm, models, (f) => progress(0.8 + 0.08 * f, "Checking pauses for speech")),
        progress: (f) => progress(0.88 + 0.06 * f, "Checking for laughter and overlapping voices"),
      }));
    } finally {
      await models.close();
    }
  } finally {
    wasm.close?.();
  }
}
