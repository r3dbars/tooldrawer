import { kittenRuntime } from "/kitten.js";
import { installDelivery } from "/delivery.js";
import files from "/model-files.json" with { type: "json" };

const cdn = "https://cdn.jsdelivr.net/npm/";
const wasm = { dtype: "q8", device: "wasm" };

const { kitten, kittenAssets } = kittenRuntime();
export { kittenAssets };

async function ocr(fast) {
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
  return async input => (await worker.recognize(input)).data.text;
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
    try {
      // Jitsi delays one frame, the pinned Shiguredo release delays two.
      const delay = legacy ? 480 : 960;
      for (let i = 0; i < input.length + delay; i += 480) {
        for (let j = 0; j < 480; j++) frame[j] = (input[i + j] ?? 0) * 32768;
        state.processFrame(frame);
        if (i >= delay) for (let j = 0; j < 480 && i - delay + j < input.length; j++) output[i - delay + j] = frame[j] / 32768;
      }
      return output;
    } finally { state.destroy(); }
  };
}

export async function load(id) {
  if (id === "kitten08") return kitten(true);
  if (id === "kitten") return kitten();
  if (id === "best-int" || id === "fast") return ocr(id === "fast");
  if (id === "rnnoise" || id === "jitsi") return denoiser(id === "jitsi");
  installDelivery(files, self);
  if (id === "kokoro") {
    const { KokoroTTS } = await import(cdn + "kokoro-js@1.2.1/dist/kokoro.web.js");
    const tts = await KokoroTTS.from_pretrained("onnx-community/Kokoro-82M-v1.0-ONNX", wasm);
    return async (text, voice = "af_heart") => (await tts.generate(text, { voice })).audio;
  }
  const { pipeline, env } = await import(cdn + "@huggingface/transformers@4.3.2");
  env.allowLocalModels = false;
  env.backends.onnx.wasm.numThreads = 1;
  if (id === "moonshine" || id === "whisper") {
    const asr = await pipeline("automatic-speech-recognition",
      id === "moonshine" ? "onnx-community/moonshine-tiny-ONNX" : "Xenova/whisper-tiny.en", wasm);
    return async input => (await asr(input)).text;
  }
  const cutout = await pipeline("background-removal", id === "modnet" ? "Xenova/modnet" : "onnx-community/ormbg-ONNX",
    id === "modnet" ? { ...wasm, revision: "fa2fa546052fba4c08921230a26cc69a333fca12" } : wasm);
  return async input => {
    const [image] = await cutout([input]);
    if (image.channels !== 4) throw Error("Expected RGBA");
    return image.data.filter((_, i) => i % 4 === 3);
  };
}
