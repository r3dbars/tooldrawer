// Shared by the benchmark and the serialized inference worker. Only public,
// digest-verified files are cached. No script text crosses the network.
// `report` optionally receives bounded load records for the page to forward
// (src/tools/kokoro-js/forward.js). This function is serialized into a
// worker, so everything it uses must be defined inside it.
export function kittenRuntime(persist = false, report) {
  const cdn = "https://cdn.jsdelivr.net/npm/";
  let cachePromise;
  // Telemetry: fixed labels, timings and sizes only. The page scrubs the
  // message before anything leaves the device.
  const now = () => performance.now();
  const where = new WeakMap();
  const coded = (err, code, status) => {
    try {
      if (code && err.code === undefined) err.code = code;
      if (status >= 100 && status <= 599 && err.status === undefined) err.status = status;
    } catch {}
    return err;
  };
  const tag = (err, stage) => {
    if (err && typeof err === "object" && !where.has(err)) where.set(err, stage);
    return err;
  };
  const note = (kind, stage, ms, fields, err) => {
    if (typeof report !== "function") return;
    try {
      const record = { type: "td", kind, model_id: "kitten", stage, fields: { backend: "wasm", ...fields } };
      if (ms !== undefined) record.ms = Math.max(0, Math.round(ms));
      if (err) {
        record.err = { name: String(err.name || "Error").slice(0, 40), msg: String(err.message ?? err).slice(0, 300) };
        if (typeof err.code === "string") record.err.code = err.code;
        if (Number.isInteger(err.status)) record.err.status = err.status;
      }
      report(record);
    } catch {}
  };
  // Storage only saves a download, so its failures never stop the voice. Name each cause once.
  const noted = new Set();
  const storageNote = (error, code = "cache_unavailable", stage = "model_cache") => {
    if (error?.name === "QuotaExceededError") code = "quota_exceeded";
    if (noted.has(code)) return;
    noted.add(code);
    note("error", stage, undefined, { fallback: true }, { name: error?.name, code, message: "" });
  };
  const valid = async (bytes, digest) =>
    [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map(b => b.toString(16).padStart(2, "0")).join("") === digest;
  // `marks` records the weights' timeline. The voice archive passes none.
  async function verified(url, digest, marks, count) {
    let cache;
    const began = now();
    marks?.("fetch_start");
    if (persist) {
      // Keep this cache name written out: scripts/compact-chat.mjs leaves worker code whole where it finds it.
      // A refused open is not remembered. The next load may try again.
      try { cache = await (cachePromise ??= caches.open("tooldrawer-compact-v1")); }
      catch (error) { cachePromise = null; storageNote(error); }
      try {
        // A second tab may have replaced the response while we hashed it.
        // Recheck once on damage. Only a verified download replaces the key.
        for (let attempt = 0; attempt < 2; attempt++) {
          const hit = await cache?.match(url);
          if (!hit) break;
          const data = await hit.arrayBuffer();
          if (await valid(data, digest)) {
            marks?.("cache_hit", now() - began);
            marks?.("fetch_done", now() - began, { bytes_mb: data.byteLength / 1e6, cache: true });
            return data;
          }
          storageNote(null, "hash_mismatch", "model_verify");
        }
      } catch (error) { storageNote(error); }
      if (cache) marks?.("cache_miss", now() - began);
    }
    const path = new URL(url).pathname;
    const pullOnce = async () => {
      const stop = new AbortController();
      let timer;
      const soon = work => Promise.race([work, new Promise((_, reject) => {
        timer = setTimeout(() => {
          const err = tag(coded(Error("Model download timed out"), "timeout"), "model_fetch");
          stop.abort(err);
          reject(err);
        }, 20000);
      })]).finally(() => clearTimeout(timer));
      try {
        let response;
        try {
          response = await soon(fetch(url, { credentials: "omit", cache: "no-store", signal: stop.signal }));
        } catch (error) {
          throw tag(error, "model_fetch");
        }
        if (!response.ok) throw tag(coded(Error("Failed to load " + path), undefined, response.status), "model_fetch");
        const total = Number(response.headers?.get("content-length"));
        if (!response.body) {
          const data = await soon(response.arrayBuffer().catch(error => { throw tag(error, "model_fetch"); }));
          if (total > 0 && !response.headers.get("content-encoding") && data.byteLength !== total) {
            throw tag(coded(Error("Incomplete model download"), "truncated"), "model_fetch");
          }
          return data;
        }
        const reader = response.body.getReader();
        const chunks = [];
        let received = 0, last = -Infinity;
        for (;;) {
          const { done, value } = await soon(reader.read().catch(error => { throw tag(error, "model_fetch"); }));
          if (done) break;
          if (!value?.byteLength) continue;
          chunks.push(value);
          received += value.byteLength;
          if (count && total > 0 && !response.headers.get("content-encoding") && (now() - last >= 90 || received === total)) {
            last = now();
            count(path, received, total, false);
          }
        }
        if (total > 0 && !response.headers.get("content-encoding") && received !== total) {
          throw tag(coded(Error("Incomplete model download"), "truncated"), "model_fetch");
        }
        const out = new Uint8Array(received);
        for (let off = 0, i = 0; i < chunks.length; off += chunks[i++].byteLength) out.set(chunks[i], off);
        return out.buffer;
      } catch (error) {
        stop.abort();
        throw error;
      }
    };
    let data;
    for (let attempt = 0; ; attempt++) {
      try {
        data = await pullOnce();
        break;
      } catch (error) {
        const retryable = error?.code === "timeout" || error?.code === "truncated" || (error?.status >= 500) || (error?.status === undefined && error?.code !== "hash_mismatch");
        if (attempt > 0 || !retryable) throw error;
        await new Promise(resolve => setTimeout(resolve, 500));
      }
    }
    marks?.("fetch_done", now() - began, { bytes_mb: data.byteLength / 1e6, cache: false });
    const checked = now();
    if (!await valid(data, digest)) throw tag(coded(Error("Digest mismatch for " + path), "hash_mismatch"), "model_verify");
    marks?.("verify_done", now() - checked);
    await cache?.put(url, new Response(data)).catch(storageNote);
    return data;
  }

  function kittenAssets(nano08) {
    const [ver, tag, d1, d2] = nano08
      ? ["KittenML/kitten-tts-nano-0.8-int8/resolve/84781d74e29ee25217551556398b42f80593a813/", "8",
        "f7b0afcbee92870b32b8e0276d855b954dc25470c9f051b376ac7eee537c76fc",
        "8aa7cee235abb0739cb51e6559685f65a4dacd95568833d05699b1633f519b3f"]
      : ["KittenML/kitten-tts-nano-0.2/resolve/9c81564aa56c6fb79f83780e87099357b88d6617/", "2",
        "42fa8809db319cd7c4c83b3c501e2313bf90edf610235291cad605e4adcb242d",
        "77258f1fa40dc0801ce69acda1e9d7461c4bcec5af28e73c1880f0fb4e91882e"];
    // The full repo and commit stay in one literal: scripts/model-labels.mjs
    // reads the pin from it for the load's `model_rev`.
    const root = "https://huggingface.co/" + ver;
    return [[root + "kitten_tts_nano_v0_" + tag + ".onnx", d1], [root + "voices.npz", d2]];
  }

  // Token order and 24 kHz lead trim from KittenML/KittenTTS 0.1, kittentts/onnx_model.py (Apache-2.0).
  async function kitten(nano08 = false, count) {
    const began = now();
    let open = true;
    // Stage totals ride on every later record, as in the page's modelTimer.
    // `nano` names the weight file, so the page can label the load
    // (kokoro-js/forward.js).
    const totals = { nano: nano08 ? "0.8" : "0.2" }, keys = { fetch_done: "fetch_ms", verify_done: "verify_ms", session_created: "session_ms" };
    const marks = (stage, ms, fields) => {
      if (!open) return;
      if (keys[stage]) totals[keys[stage]] = Math.round(ms);
      if (fields && typeof fields.cache === "boolean") totals.cache = fields.cache;
      note("model_load", stage, ms, { ...fields, ...totals });
    };
    marks("start", 0);
    try {
      return await build(nano08, began, marks, count);
    } catch (error) {
      if (open) {
        open = false;
        const stage = where.get(error) || "model_fetch";
        note("model_load", "failed", now() - began, { ...totals, load_ms: now() - began }, error);
        note("error", stage, undefined, {}, error);
      }
      throw error;
    } finally {
      open = false;
    }
  }

  async function build(nano08, began, marks, count) {
    const script = error => { throw tag(coded(error, "module_load_failed"), "script"); };
    const [ort, { phonemize }, weights, voices] = await Promise.all([
      import(cdn + "onnxruntime-web@1.22.0/dist/ort.wasm.min.mjs").catch(script),
      import(cdn + "phonemizer@1.2.1/dist/phonemizer.js").catch(script),
      ...kittenAssets(nano08).map(([url, digest], i) => verified(url, digest, i ? undefined : marks, count)),
    ]);
    ort.env.wasm.numThreads = 1;
    const { Tensor } = ort;
    const created = now();
    let session;
    try {
      session = await ort.InferenceSession.create(weights, { executionProviders: ["wasm"] });
    } catch (error) {
      throw tag(error, "model_session");
    }
    marks("session_created", now() - created);
    marks("ready", now() - began, { load_ms: now() - began });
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
        throw coded(Error("Unexpected voice archive"), "bad_format");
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
      const ids = new Tensor("int64", raw.subarray(0, ++n), [1, n]);
      const style = f32(new Float32Array(u ? voices.slice(off, off + 1024) : voices, u ? 0 : off, 256), [1, 256]);
      let out;
      try {
        out = await session.run({ input_ids: ids, style, speed: voice === "4-m" ? speed4m : speedDef });
        const audio = out[outName].data;
        if (nano08) return audio.slice(0, -5000);
        // Nano 0.2 speaks almost to the end of its output, so the reference code's
        // 10,000-sample end trim cut off the last word. Only the final 5 ms are not
        // speech: a click, the same in every take. Drop it and fade out the 10 ms before.
        const pcm = audio.slice(5000, -120);
        for (let i = 0; i < Math.min(240, pcm.length); i++) pcm[pcm.length - 1 - i] *= i / 240;
        return pcm;
      } finally {
        ids.dispose?.();
        style.dispose?.();
        out?.[outName]?.dispose?.();
      }
    };
    let inferred = false;
    return async (text, voice = "2-f", current = () => true) => {
      const chunks = [];
      let total = 0;
      const started = now();
      for (const line of text.match(lineRe) || []) {
        if (!current()) return;
        const t = line.trim();
        if (t) {
          let c;
          try {
            c = await infer(t, voice);
          } catch (error) {
            note("error", "model_infer", undefined, {}, error);
            throw error;
          }
          chunks.push(c);
          total += c.length;
        }
      }
      if (!inferred && chunks.length) {
        inferred = true;
        note("model_load", "first_infer", now() - started, { first_infer_ms: now() - started, nano: nano08 ? "0.8" : "0.2" });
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
