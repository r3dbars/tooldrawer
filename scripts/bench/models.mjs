import { kittenRuntime } from "/kitten.js";
import { installDelivery } from "/delivery.js";
import files from "/model-files.json" with { type: "json" };
import { lumaDiff, applyDetail, UPSCALE_DETAIL } from "/photo-detail.js";
import { keepVoice } from "/voice-mix.js";

const cdn = "https://cdn.jsdelivr.net/npm/";
const wasm = { dtype: "q8", device: "wasm" };

const { kitten, kittenAssets } = kittenRuntime();
export { kittenAssets };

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

// The app's own worker programs, injected by run.mjs as window.appWorkers. One worker per model;
// jobs run one at a time.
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

let delivered = false;
export async function load(id, task) {
  const legacy = await import("./tasks/legacy.mjs");
  if (legacy.ADAPTERS.has(id) && legacy.TASKS.has(task)) return legacy.load(id);
  if (id === "kitten08" || id === "kitten") {
    // Candidates: the Kitten engine in its default voice (a case's Kokoro voice does not apply).
    const say = await kitten(id === "kitten08");
    return (input) => say(Array.isArray(input) ? input[0] : input);
  }
  if (id === "rnnoise" || id === "jitsi") return denoiser(id === "jitsi");
  if (id === "espcn") return upscaler();
  if (id === "cohere-words") {
    const { analyze } = await import("/edit-video/analyze.js");
    return pcm => analyze(pcm, () => {}, new AbortController().signal, { wordsOnly: true });
  }
  if (id === "cohere-nano") return (await import("./tasks/edit-video.mjs")).editVideoAdapter();
  if (id === "framing-planner") return (await import("./tasks/reframe-video.mjs")).reframeVideoAdapter();
  if (id === "tinyclip-40m-32") return (await import("./tasks/media-tools.mjs")).findMomentsAdapter();
  if (id === "nemotron-3-diarization") return (await import("./tasks/media-tools.mjs")).identifySpeakersAdapter();
  if (id === "scnet") return (await import("./tasks/media-tools.mjs")).removeMusicAdapter();
  // Once per page: a fixture or grader may load a second model after the first.
  delivered ||= (installDelivery(files, self), true);
  // Edit Video's narrator and grader (tasks/edit-video.mjs) keep the page loaders they were
  // measured with. Text to Speech and Transcribe themselves run the app's engine above.
  if (id === "kokoro") {
    const { KokoroTTS } = await import(cdn + "kokoro-js@1.2.1/dist/kokoro.web.js");
    const tts = await KokoroTTS.from_pretrained("onnx-community/Kokoro-82M-v1.0-ONNX", wasm);
    return async (text, voice = "af_heart") => (await tts.generate(text, { voice })).audio;
  }
  const { pipeline, env } = await import(cdn + "@huggingface/transformers@4.3.2");
  env.allowLocalModels = false;
  env.backends.onnx.wasm.numThreads = 1;
  if (id === "moonshine") {
    const asr = await pipeline("automatic-speech-recognition", "onnx-community/moonshine-tiny-ONNX", wasm);
    return async input => (await asr(input, { max_new_tokens: Math.max(1, Math.floor(input.length / 16000) * 6) })).text;
  }
  if (id === "whisper") {
    // Candidate: Whisper Tiny on the same cuts (browser.mjs).
    const asr = await pipeline("automatic-speech-recognition", "Xenova/whisper-tiny.en", { ...wasm, revision: "79fb389fc764e7c395bd330e9531d9d32ada7049" });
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
