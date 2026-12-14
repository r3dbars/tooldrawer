import { installDelivery } from "/delivery.js";
import files from "/model-files.json" with { type: "json" };

const cdn = "https://cdn.jsdelivr.net/npm/";
const wasm = { dtype: "q8", device: "wasm" };

async function verified(url, digest) {
  const response = await fetch(url);
  if (!response.ok) throw Error("Failed to load " + new URL(url).pathname);
  const data = await response.arrayBuffer();
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  if (Array.from(hash, byte => byte.toString(16).padStart(2, "0")).join("") !== digest) throw Error("Digest mismatch for " + new URL(url).pathname);
  return data;
}

export function kittenAssets(nano08) {
  const root = nano08 ? "https://huggingface.co/KittenML/kitten-tts-nano-0.8-int8/resolve/84781d74e29ee25217551556398b42f80593a813/" : "https://huggingface.co/KittenML/kitten-tts-nano-0.2/resolve/9c81564aa56c6fb79f83780e87099357b88d6617/";
  return nano08 ? [
    [root + "kitten_tts_nano_v0_8.onnx", "f7b0afcbee92870b32b8e0276d855b954dc25470c9f051b376ac7eee537c76fc"],
    [root + "voices.npz", "8aa7cee235abb0739cb51e6559685f65a4dacd95568833d05699b1633f519b3f"],
  ] : [
    [root + "kitten_tts_nano_v0_2.onnx", "42fa8809db319cd7c4c83b3c501e2313bf90edf610235291cad605e4adcb242d"],
    [root + "voices.npz", "77258f1fa40dc0801ce69acda1e9d7461c4bcec5af28e73c1880f0fb4e91882e"],
  ];
}

// Token order and 24 kHz trim from KittenML/KittenTTS 0.1, kittentts/onnx_model.py (Apache-2.0).
async function kitten(nano08 = false) {
  const [ort, { phonemize }, weights, voices] = await Promise.all([
    import(cdn + "onnxruntime-web@1.22.0/dist/ort.wasm.min.mjs"),
    import(cdn + "phonemizer@1.2.1/dist/phonemizer.js"),
    ...kittenAssets(nano08).map(([url, digest]) => verified(url, digest)),
  ]);
  ort.env.wasm.numThreads = 1;
  const session = await ort.InferenceSession.create(weights, { executionProviders: ["wasm"] });
  // This pinned NPZ stores uncompressed little-endian [1,256] f32 entries with 128-byte NPY headers.
  const zip = new DataView(voices);
  const names = new TextDecoder("latin1").decode(voices);
  function voiceOffset(voice) {
    const name = names.indexOf("expr-voice-" + voice + ".npy");
    if (name < 30 || zip.getUint32(name - 30, true) !== 0x04034b50 || zip.getUint16(name - 22, true)) {
      throw Error("Unexpected voice archive");
    }
    return name + zip.getUint16(name - 4, true) + zip.getUint16(name - 2, true) + 128;
  }
  // KittenTTS 0.8.1 uses one of 400 style rows by text length, an extra
  // end token, Bella's speed prior and a shorter trailing trim.
  const styleAt = offset => new ort.Tensor("float32", new Float32Array(voices.slice(offset, offset + 1024)), [1, 256]);
  const symbols = '$;:,.!?¡¿—…"«»"" ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz' +
    "ɑɐɒæɓʙβɔɕçɗɖðʤəɘɚɛɜɝɞɟʄɡɠɢʛɦɧħɥʜɨɪʝɭɬɫɮʟɱɯɰŋɳɲɴøɵɸθœɶʘɹɺɾɻʀʁɽʂʃʈʧʉʊʋⱱʌɣɤʍχʎʏʑʐʒʔʡʕʢǀǁǂǃˈˌːˑʼʴʰʱʲʷˠˤ˞↓↑→↗↘'̩'ᵻ";
  return async (text, voice = "2-f") => {
    const start = voiceOffset(voice);
    const ipa = (await phonemize(text, "en-us")).join(" ");
    const tokens = ipa.match(/[\p{L}\p{N}_]+|[^\s]/gu).join(" ");
    const ids = [0, ...[...tokens].map(c => symbols.lastIndexOf(c)).filter(i => i >= 0), 0];
    if (nano08) ids.splice(-1, 0, 10);
    const style = styleAt(start + (nano08 ? Math.min(text.length, 399) * 1024 : 0));
    const result = await session.run({
      input_ids: new ort.Tensor("int64", BigInt64Array.from(ids, BigInt), [1, ids.length]),
      style, speed: new ort.Tensor("float32", [nano08 ? (voice === "4-m" ? 0.9 : 0.8) : 1], [1]),
    });
    const audio = result[session.outputNames[0]].data;
    return nano08 ? audio.slice(0, -5000) : audio.slice(5000, -10000);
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
