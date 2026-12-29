// Self-contained Phonon 31M (Apache 2.0) browser WASM runtime.
// Serialized into model workers via toString(), so keep it dependency-free.
export function phononRuntime(persist = false, report, decode) {
  const cdn = "https://cdn.jsdelivr.net/", fastly = "https://fastly.jsdelivr.net/", mirror = "https://models.tooldrawer.app/v1/";
  let cacheP;
  const noop = () => {}, now = () => performance.now(), where = new WeakMap();
  const coded = (e, c, s) => { try { if (c && e.code === undefined) e.code = c; if (s >= 100 && s <= 599 && e.status === undefined) e.status = s; } catch {} return e; };
  const tag = (e, st) => { if (e && typeof e === "object" && !where.has(e)) where.set(e, st); return e; };
  const note = (kind, stage, ms, fields, err) => {
    if (typeof report !== "function") return;
    try {
      const r = { type: "td", kind, model_id: "phonon", stage, fields: { backend: "wasm", ...fields } };
      if (ms !== undefined) r.ms = Math.max(0, Math.round(ms));
      if (err) {
        r.err = { name: String(err.name || "Error").slice(0, 40), msg: String(err.message ?? err).slice(0, 300) };
        if (typeof err.code === "string") r.err.code = err.code;
        if (Number.isInteger(err.status)) r.err.status = err.status;
      }
      report(r);
    } catch {}
  };
  // Storage only saves a download, so its failures never stop the voice. Name each cause once.
  const noted = new Set();
  const storageNote = (e, code = "cache_unavailable", st = "model_cache") => {
    if (e?.name === "QuotaExceededError") code = "quota_exceeded";
    if (noted.has(code)) return;
    noted.add(code);
    note("error", st, undefined, { fallback: true }, { name: e?.name, code, message: "" });
  };
  const sha = async b => [...new Uint8Array(await crypto.subtle.digest("SHA-256", b))].map(x => x.toString(16).padStart(2, "0")).join("");
  function phononAssets() {
    const root = "https://huggingface.co/gradium/phonon-31m-en/resolve/92741c5b07d085ff840e26fea8ce43110b87852f/";
    const voicesRoot = "https://huggingface.co/gradium/" + "phonon-voices/resolve/48cc4f312168a83651a71485b58640f09ad4bc36/";
    return {
      weights: {
        url: root + "model.q8.gguf", bytes: 64512352,
        sha256: "a7d9aad2cd6dc66473f24a08bc6d2939030ef4d751ef82349361fbef3272dbae",
        compact: {
          url: mirror + "84b14b2c257b9284cab71009aa540f67bae0f096460ca2fb5ddd8680291ed75d.bin", bytes: 29061086,
          sha256: "84b14b2c257b9284cab71009aa540f67bae0f096460ca2fb5ddd8680291ed75d",
          decoded: "f23a07903a8c0baec6bec8b0659e29038ed0b3133e804a0a222e6dde8ccf3249",
        },
      },
      tokenizer: { url: root + "tokenizer.json", bytes: 277967, sha256: "691a00068fa7b989f2f3e5ae5daa2d1a5bb319f2d5360deafcfb19a8bb6e7936" },
      config: { url: root + "config.json", bytes: 4634, sha256: "b5d0f88353638370d94035b7d73d7d6577c0554d78f8d7ecfd40490aae39ae85" },
      voicesRoot,
    };
  }
  async function store() {
    if (!persist) return null;
    // Keep this cache name written out: scripts/compact-chat.mjs leaves worker code whole where it finds it.
    try { return await (cacheP ??= caches.open("tooldrawer-compact-v1")); }
    catch (e) { cacheP = null; storageNote(e); return null; }
  }
  async function pullOnce(url, expected, onBytes) {
    const stop = new AbortController();
    let timer;
    const soon = work => Promise.race([work, new Promise((_, reject) => {
      timer = setTimeout(() => {
        const err = tag(coded(new Error("Model download timed out"), "timeout"), "model_fetch");
        stop.abort(err);
        reject(err);
      }, 20000);
    })]).finally(() => clearTimeout(timer));
    let res;
    try { res = await soon(fetch(url, { credentials: "omit", cache: "no-store", signal: stop.signal })); }
    catch (e) { stop.abort(); throw tag(e, "model_fetch"); }
    if (!res.ok) { stop.abort(); throw tag(coded(new Error("Model download failed"), undefined, res.status), "model_fetch"); }
    if (!res.body || !onBytes) {
      try {
        const out = new Uint8Array(await soon(res.arrayBuffer().catch(e => { throw tag(e, "model_fetch"); })));
        if (expected && out.byteLength !== expected) throw tag(coded(new Error("Unexpected model download size"), "size_mismatch"), "model_verify");
        onBytes?.(out.byteLength, expected || out.byteLength);
        return out;
      } catch (e) { stop.abort(); throw e; }
    }
    const reader = res.body.getReader(), out = expected ? new Uint8Array(expected) : null, chunks = out ? null : [];
    const total = expected || Number(res.headers.get("content-length")) || 0;
    let loaded = 0, last = -Infinity;
    try {
      for (;;) {
        const { done, value } = await soon(reader.read());
        if (done) break;
        if (out) {
          if (loaded + value.byteLength > expected) throw tag(coded(new Error("Unexpected model download size"), "size_mismatch"), "model_verify");
          out.set(value, loaded);
        } else chunks.push(value);
        loaded += value.byteLength;
        const t = now();
        if (t - last >= 120) { last = t; onBytes(loaded, total || loaded); }
      }
    } catch (e) { reader.cancel(e).catch(noop); stop.abort(); throw where.has(e) ? e : tag(e, "model_fetch"); }
    if (expected && loaded !== expected) throw tag(coded(new Error("Incomplete model download"), "truncated"), "model_verify");
    onBytes(loaded, total || loaded);
    if (out) return out;
    const merged = new Uint8Array(loaded);
    for (let pos = 0, i = 0; i < chunks.length; pos += chunks[i++].byteLength) merged.set(chunks[i], pos);
    return merged;
  }
  async function pull(url, expected, onBytes) {
    for (let attempt = 0; ; attempt++) {
      try {
        return await pullOnce(url, expected, onBytes);
      } catch (e) {
        const retryable = e?.code === "timeout" || e?.code === "truncated" || (e?.status >= 500) || (e?.status === undefined && e?.code !== "hash_mismatch" && e?.code !== "size_mismatch");
        if (attempt > 0 || !retryable) throw e;
        await new Promise(resolve => setTimeout(resolve, 500));
      }
    }
  }
  // Only a damaged response needs a second read. Another tab may have
  // repaired it during verification. Never delete a key based on a snapshot.
  async function saved(cache, { url, sha256, bytes, compact }) {
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        const hit = await cache?.match(url);
        if (!hit) break;
        const data = new Uint8Array(await hit.arrayBuffer());
        if (!bytes || data.byteLength === bytes) {
          const got = await sha(data);
          if (got === sha256) return { bytes: data, compact: "off" };
          if (typeof decode === "function" && got === compact?.decoded) return { bytes: data, compact: "cached" };
        }
        storageNote(null, "hash_mismatch", "model_verify");
      }
    } catch (e) { storageNote(e); }
  }
  async function verified(url, digest, expected) {
    const cache = await store();
    const hit = await saved(cache, { url, sha256: digest, bytes: expected });
    if (hit) return hit.bytes;
    const data = await pull(url, expected);
    if (await sha(data) !== digest) throw tag(coded(new Error("Corrupt model download: checksum mismatch"), "hash_mismatch"), "model_verify");
    await cache?.put(url, new Response(data)).catch(storageNote);
    return data;
  }
  async function loadWeights(spec, marks, progress) {
    const cache = await store(), began = now();
    marks("fetch_start");
    if (cache) {
      const hit = await saved(cache, spec);
      if (hit) {
        marks("cache_hit", now() - began);
        marks("fetch_done", now() - began, { bytes_mb: hit.bytes.byteLength / 1e6, cache: true });
        return hit;
      }
      marks("cache_miss", now() - began);
    }
    const onBytes = (loaded, total) => progress?.({ phase: "download", mb: loaded / 1e6, totalMb: total / 1e6, gpu: false });
    let outcome;
    if (spec.compact && typeof decode === "function") {
      try {
        const tdk = await pull(spec.compact.url, spec.compact.bytes, onBytes);
        const vs = now();
        if (await sha(tdk) !== spec.compact.sha256) outcome = "hash";
        else {
          const ds = now();
          let dec;
          try { dec = await decode(tdk); }
          catch (e) { outcome = e instanceof RangeError || /memory|allocation/i.test(String(e?.message)) ? "memory" : "decode"; }
          if (dec) {
            marks("decode_done", now() - ds);
            if (dec.byteLength !== spec.bytes) outcome = "size";
            else if (await sha(dec) !== spec.compact.decoded) outcome = "hash";
            else {
              marks("verify_done", now() - vs);
              marks("fetch_done", now() - began, { bytes_mb: tdk.byteLength / 1e6, cache: false, compact: "used" });
              await cache?.put(spec.url, new Response(dec, { headers: { "x-tooldrawer-decoded": spec.compact.decoded } })).catch(storageNote);
              return { bytes: dec, compact: "used" };
            }
          }
        }
      } catch (e) { outcome = e?.code === "hash_mismatch" ? "hash" : e?.code === "size_mismatch" ? "size" : "download"; }
    }
    const data = await pull(spec.url, spec.bytes, onBytes);
    marks("fetch_done", now() - began, { bytes_mb: data.byteLength / 1e6, cache: false, ...(outcome && { compact: outcome }) });
    const vs = now();
    if (await sha(data) !== spec.sha256) throw tag(coded(new Error("Corrupt model download: checksum mismatch"), "hash_mismatch"), "model_verify");
    marks("verify_done", now() - vs);
    await cache?.put(spec.url, new Response(data)).catch(storageNote);
    return { bytes: data, compact: outcome || "off" };
  }
  async function importWasm() {
    let relaxed = false;
    try {
      const p = new Uint8Array(80);
      p.set([0,97,115,109,1,0,0,0,1,5,1,96,0,1,123,3,2,1,0,10,61,1,59,0,253,12]);
      p[42] = p[60] = 253; p[43] = p[61] = 12; p[76] = 253; p[77] = 133; p[78] = 2; p[79] = 11;
      relaxed = WebAssembly.validate(p);
    } catch {}
    const pkg = "npm/phonon-tts@0.10.0/wasm/", bin = relaxed ? "phonon_tts_bg.wasm" : "phonon_tts_simd_bg.wasm";
    const loadFrom = async h => { const m = await import(h + pkg + "phonon_tts.js"); await m.default({ module_or_path: h + pkg + bin }); return m; };
    try { return await loadFrom(cdn); }
    catch (err) { try { return await loadFrom(fastly); } catch { throw tag(coded(err, "module_load_failed"), "script"); } }
  }
  async function phonon(progress) {
    const began = now(), totals = {}, keys = { fetch_done: "fetch_ms", verify_done: "verify_ms", decode_done: "decode_ms", session_created: "session_ms" };
    let open = true;
    const marks = (st, ms, f) => {
      if (!open) return;
      if (keys[st]) totals[keys[st]] = Math.round(ms);
      if (typeof f?.cache === "boolean") totals.cache = f.cache;
      if (typeof f?.compact === "string") totals.compact = f.compact;
      note("model_load", st, ms, { ...f, ...totals });
    };
    marks("start", 0);
    try {
      const a = phononAssets();
      const [wasm, wRes, tok, cfg] = await Promise.all([
        importWasm(), loadWeights(a.weights, marks, progress),
        verified(a.tokenizer.url, a.tokenizer.sha256, a.tokenizer.bytes),
        verified(a.config.url, a.config.sha256, a.config.bytes),
      ]);
      const created = now();
      let model;
      try { model = await wasm.Model.load(wRes.bytes, tok, cfg, "q8", "en", "default", null, "cpu"); }
      catch (e) { throw tag(e, "model_session"); }
      marks("session_created", now() - created);
      marks("ready", now() - began, { load_ms: now() - began, compact: wRes.compact });
      open = false;
      const voices = new Map();
      let inferred = false;
      const speak = async (text, voice, current = () => true) => {
        if (!voice?.file || !voice.sha256) throw new Error("Unknown voice");
        const key = voice.id || voice.file;
        let idx = voices.get(key);
        if (idx === undefined) {
          idx = model.add_voice(await verified(a.voicesRoot + voice.file, voice.sha256));
          await model.flush();
          voices.set(key, idx);
        }
        if (!current()) return;
        const started = now(), frames = [];
        let total = 0;
        try {
          model.start_generation(idx, text, 0.8, BigInt((Math.random() * 0x100000000) >>> 0));
          while (model.next_chunk() !== undefined) {
            if (!current()) { model.stop_generation(); return; }
            for (;;) {
              if (!current()) { model.stop_generation(); return; }
              const f = await model.generation_step();
              if (f === undefined) break;
              frames.push(f);
              total += f.length;
            }
          }
        } catch (e) { note("error", "model_infer", undefined, {}, e); throw e; }
        if (!inferred && frames.length) { inferred = true; note("model_load", "first_infer", now() - started, { first_infer_ms: now() - started }); }
        if (frames.length === 1) return frames[0];
        const pcm = new Float32Array(total);
        for (let off = 0, i = 0; i < frames.length; off += frames[i++].length) pcm.set(frames[i], off);
        return pcm;
      };
      speak.sampleRate = model.sample_rate() || 24000;
      speak.compact = wRes.compact;
      return speak;
    } catch (e) {
      if (open) {
        open = false;
        note("model_load", "failed", now() - began, { ...totals, load_ms: now() - began }, e);
        note("error", where.get(e) || "model_fetch", undefined, {}, e);
      }
      throw e;
    } finally { open = false; }
  }
  return { phonon, phononAssets };
}
