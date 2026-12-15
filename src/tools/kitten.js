// Shared by the benchmark and the serialized inference worker. Only public,
// digest-verified files are cached. No script text crosses the network.
export function kittenRuntime(persist = false) {
  const cdn = "https://cdn.jsdelivr.net/npm/";
  let cachePromise;
  const noop = () => {};
  const valid = async (bytes, digest) =>
    [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map(b => b.toString(16).padStart(2, "0")).join("") === digest;
  async function verified(url, digest) {
    let cache;
    if (persist) {
      try { cache = await (cachePromise ??= caches.open("tooldrawer-compact-v1")); } catch {}
      const hit = await cache?.match(url).catch(noop);
      if (hit) {
        const data = await hit.arrayBuffer();
        if (await valid(data, digest)) return data;
        await cache.delete(url).catch(noop);
      }
    }
    const path = new URL(url).pathname;
    const response = await fetch(url, { credentials: "omit" });
    if (!response.ok) throw Error("Failed to load " + path);
    const data = await response.arrayBuffer();
    if (!await valid(data, digest)) throw Error("Digest mismatch for " + path);
    await cache?.put(url, new Response(data)).catch(noop);
    return data;
  }

  function kittenAssets(nano08) {
    const [ver, tag, d1, d2] = nano08
      ? ["0.8-int8/resolve/84781d74e29ee25217551556398b42f80593a813/", "8",
        "f7b0afcbee92870b32b8e0276d855b954dc25470c9f051b376ac7eee537c76fc",
        "8aa7cee235abb0739cb51e6559685f65a4dacd95568833d05699b1633f519b3f"]
      : ["0.2/resolve/9c81564aa56c6fb79f83780e87099357b88d6617/", "2",
        "42fa8809db319cd7c4c83b3c501e2313bf90edf610235291cad605e4adcb242d",
        "77258f1fa40dc0801ce69acda1e9d7461c4bcec5af28e73c1880f0fb4e91882e"];
    const root = "https://huggingface.co/KittenML/kitten-tts-nano-" + ver;
    return [[root + "kitten_tts_nano_v0_" + tag + ".onnx", d1], [root + "voices.npz", d2]];
  }

  // Token order and 24 kHz trim from KittenML/KittenTTS 0.1, kittentts/onnx_model.py (Apache-2.0).
  async function kitten(nano08 = false) {
    const [ort, { phonemize }, weights, voices] = await Promise.all([
      import(cdn + "onnxruntime-web@1.22.0/dist/ort.wasm.min.mjs"),
      import(cdn + "phonemizer@1.2.1/dist/phonemizer.js"),
      ...kittenAssets(nano08).map(([url, digest]) => verified(url, digest)),
    ]);
    ort.env.wasm.numThreads = 1;
    const { Tensor } = ort;
    const session = await ort.InferenceSession.create(weights, { executionProviders: ["wasm"] });
    // This pinned NPZ stores uncompressed little-endian [1,256] f32 entries with 128-byte NPY headers.
    // Its local headers are ZIP64, so their 32-bit sizes cannot be used to walk
    // from one entry to the next. Find each entry by name instead.
    const zip = new DataView(voices);
    const names = new TextDecoder("latin1").decode(voices);
    const offsets = new Map();
    function voiceOffset(voice) {
      let offset = offsets.get(voice);
      if (offset !== undefined) return offset;
      const name = names.indexOf("expr-voice-" + voice + ".npy");
      if (name < 30 || zip.getUint32(name - 30, true) !== 0x04034b50 || zip.getUint16(name - 22, true)) {
        throw Error("Unexpected voice archive");
      }
      offset = name + zip.getUint16(name - 4, true) + zip.getUint16(name - 2, true) + 128;
      offsets.set(voice, offset);
      return offset;
    }
    // KittenTTS 0.8.1 uses one of 400 style rows by text length, an extra
    // end token, Bella's speed prior and a shorter trailing trim.
    const f32 = (d, s) => new Tensor("float32", d, s);
    const speedDef = f32([nano08 ? 0.8 : 1], [1]);
    const speed4m = nano08 ? f32([0.9], [1]) : speedDef;
    const symbols = '$;:,.!?¡¿—…"«»"" ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz' +
      "ɑɐɒæɓʙβɔɕçɗɖðʤəɘɚɛɜɝɞɟʄɡɠɢʛɦɧħɥʜɨɪʝɭɬɫɮʟɱɯɰŋɳɲɴøɵɸθœɶʘɹɺɾɻʀʁɽʂʃʈʧʉʊʋⱱʌɣɤʍχʎʏʑʐʒʔʡʕʢǀǁǂǃˈˌːˑʼʴʰʱʲʷˠˤ˞↓↑→↗↘'̩'ᵻ";
    const symMap = new Map([...symbols].map((c, i) => [c.charCodeAt(0), BigInt(i)]));
    const tokenRe = /[\p{L}\p{N}_]+|[^\s]/gu, lineRe = /.{1,145}(?:\s+|$)|.{1,145}/gu;
    const outName = session.outputNames[0];
    const infer = async (text, voice) => {
      const start = voiceOffset(voice);
      const tokens = ((await phonemize(text, "en-us")).join(" ").match(tokenRe) || []).join(" ");
      const raw = new BigInt64Array(tokens.length + 3);
      let n = 1;
      for (let i = 0; i < tokens.length; i++) {
        const id = symMap.get(tokens.charCodeAt(i));
        if (id >= 0n) raw[n++] = id;
      }
      if (nano08) raw[n++] = 10n;
      const off = start + (nano08 ? Math.min(text.length, 399) * 1024 : 0), u = off & 3;
      const audio = (await session.run({
        input_ids: new Tensor("int64", raw.subarray(0, ++n), [1, n]),
        style: f32(new Float32Array(u ? voices.slice(off, off + 1024) : voices, u ? 0 : off, 256), [1, 256]),
        speed: voice === "4-m" ? speed4m : speedDef,
      }))[outName].data;
      return nano08 ? audio.slice(0, -5000) : audio.slice(5000, -10000);
    };
    return async (text, voice = "2-f", current = () => true) => {
      const chunks = [];
      let total = 0;
      for (const line of text.match(lineRe) || []) {
        if (!current()) return;
        const t = line.trim();
        if (t) { const c = await infer(t, voice); chunks.push(c); total += c.length; }
      }
      if (chunks.length === 1) return chunks[0];
      const pcm = new Float32Array(total);
      let offset = 0;
      for (const chunk of chunks) { pcm.set(chunk, offset); offset += chunk.length; }
      return pcm;
    };
  }
  return { kitten, kittenAssets };
}
