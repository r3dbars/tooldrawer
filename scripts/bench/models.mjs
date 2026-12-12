import { installDelivery } from "/delivery.js";
import files from "/model-files.json" with { type: "json" };

const cdn = "https://cdn.jsdelivr.net/npm/";
const wasm = { dtype: "q8", device: "wasm" };

async function verified(url, digest) {
  const response = await fetch(url);
  if (!response.ok) throw Error("Failed to load " + new URL(url).pathname);
  const data = await response.arrayBuffer();
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  if (hash.toHex() !== digest) throw Error("Digest mismatch for " + new URL(url).pathname);
  return data;
}

// Token order and 24 kHz trim from KittenML/KittenTTS 0.1, kittentts/onnx_model.py (Apache-2.0).
async function kitten() {
  const root = "https://huggingface.co/KittenML/kitten-tts-nano-0.2/resolve/9c81564aa56c6fb79f83780e87099357b88d6617/";
  const [ort, { phonemize }, weights, voices] = await Promise.all([
    import(cdn + "onnxruntime-web@1.22.0/dist/ort.wasm.min.mjs"),
    import(cdn + "phonemizer@1.2.1/dist/phonemizer.js"),
    verified(root + "kitten_tts_nano_v0_2.onnx", "42fa8809db319cd7c4c83b3c501e2313bf90edf610235291cad605e4adcb242d"),
    verified(root + "voices.npz", "77258f1fa40dc0801ce69acda1e9d7461c4bcec5af28e73c1880f0fb4e91882e"),
  ]);
  ort.env.wasm.numThreads = 1;
  const session = await ort.InferenceSession.create(weights, { executionProviders: ["wasm"] });
  // This pinned NPZ stores uncompressed little-endian [1,256] f32 entries with 128-byte NPY headers.
  const zip = new DataView(voices);
  const name = new TextDecoder("latin1").decode(voices).indexOf("expr-voice-2-f.npy");
  if (name < 30 || zip.getUint32(name - 30, true) !== 0x04034b50 || zip.getUint16(name - 22, true)) {
    throw Error("Unexpected voice archive");
  }
  const start = name + zip.getUint16(name - 4, true) + zip.getUint16(name - 2, true) + 128;
  const style = new ort.Tensor("float32", new Float32Array(voices.slice(start, start + 1024)), [1, 256]);
  const symbols = '$;:,.!?¡¿—…"«»"" ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz' +
    "ɑɐɒæɓʙβɔɕçɗɖðʤəɘɚɛɜɝɞɟʄɡɠɢʛɦɧħɥʜɨɪʝɭɬɫɮʟɱɯɰŋɳɲɴøɵɸθœɶʘɹɺɾɻʀʁɽʂʃʈʧʉʊʋⱱʌɣɤʍχʎʏʑʐʒʔʡʕʢǀǁǂǃˈˌːˑʼʴʰʱʲʷˠˤ˞↓↑→↗↘'̩'ᵻ";
  return async text => {
    const ipa = (await phonemize(text, "en-us")).join(" ");
    const tokens = ipa.match(/[\p{L}\p{N}_]+|[^\s]/gu).join(" ");
    const ids = [0, ...[...tokens].map(c => symbols.lastIndexOf(c)).filter(i => i >= 0), 0];
    const result = await session.run({
      input_ids: new ort.Tensor("int64", BigInt64Array.from(ids, BigInt), [1, ids.length]),
      style, speed: new ort.Tensor("float32", [1], [1]),
    });
    return result[session.outputNames[0]].data.slice(5000, -10000);
  };
}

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
      // Flush the one-frame algorithmic delay, as in sound.js.
      for (let i = 0; i < input.length + 480; i += 480) {
        for (let j = 0; j < 480; j++) frame[j] = (input[i + j] ?? 0) * 32768;
        state.processFrame(frame);
        if (i) for (let j = 0; j < 480 && i - 480 + j < input.length; j++) output[i - 480 + j] = frame[j] / 32768;
      }
      return output;
    } finally { state.destroy(); }
  };
}

export async function load(id) {
  if (id === "kitten") return kitten();
  if (id === "best-int" || id === "fast") return ocr(id === "fast");
  if (id === "rnnoise" || id === "jitsi") return denoiser(id === "jitsi");
  installDelivery(files, self);
  if (id === "kokoro") {
    const { KokoroTTS } = await import(cdn + "kokoro-js@1.2.1/dist/kokoro.web.js");
    const tts = await KokoroTTS.from_pretrained("onnx-community/Kokoro-82M-v1.0-ONNX", wasm);
    return async text => (await tts.generate(text, { voice: "af_heart" })).audio;
  }
  const { pipeline, env } = await import(cdn + "@huggingface/transformers@4.3.1");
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
