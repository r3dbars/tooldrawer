// Shared by the benchmark and the serialized inference worker. Only public,
// digest-verified files are cached. No script text crosses the network.
export function kittenRuntime(persist = false) {
  const cdn = "https://cdn.jsdelivr.net/npm/";
  async function verified(url, digest) {
    let cache;
    if (persist) {
      try { cache = await caches.open("tooldrawer-compact-v1"); } catch {}
      const hit = await cache?.match(url).catch(() => null);
      if (hit) {
        const data = await hit.arrayBuffer();
        if (await valid(data)) return data;
        await cache.delete(url).catch(() => {});
      }
    }
    const response = await fetch(url, { credentials: "omit" });
    if (!response.ok) throw Error("Failed to load " + new URL(url).pathname);
    const data = await response.arrayBuffer();
    async function valid(bytes) {
      const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
      return Array.from(hash, byte => byte.toString(16).padStart(2, "0")).join("") === digest;
    }
    if (!await valid(data)) throw Error("Digest mismatch for " + new URL(url).pathname);
    await cache?.put(url, new Response(data)).catch(() => {});
    return data;
  }

  function kittenAssets(nano08) {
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
    const infer = async (text, voice) => {
      const start = voiceOffset(voice);
      const ipa = (await phonemize(text, "en-us")).join(" ");
      const tokens = (ipa.match(/[\p{L}\p{N}_]+|[^\s]/gu) || []).join(" ");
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
    return async (text, voice = "2-f", current = () => true) => {
      const chunks = [];
      for (const line of text.match(/.{1,145}(?:\s+|$)|.{1,145}/gu) || []) {
        if (!current()) return;
        if (line.trim()) chunks.push(await infer(line.trim(), voice));
      }
      const pcm = new Float32Array(chunks.reduce((n, c) => n + c.length, 0));
      let offset = 0;
      for (const chunk of chunks) { pcm.set(chunk, offset); offset += chunk.length; }
      return pcm;
    };
  }
  return { kitten, kittenAssets };
}
