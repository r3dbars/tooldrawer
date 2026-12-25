// Only public, pinned model assets. Use the same keys as the model libraries
// so the web and embedded loaders can share a copy within a storage partition.
//
// `note` (optional) receives bounded {type:"td"} notes in the shape engine.js
// forwards: a cache_hit or cache_miss mark and storage errors this function
// swallows. No imports, so a worker can pass `m => self.postMessage(m)`.
// Cache hit or miss: exactly one model_load note per call has stage
// "cache_hit" or "cache_miss" and `fields.cache` true or false, so a caller
// learns it with `n => n.kind === "model_load" && "cache" in n.fields && (hit = n.fields.cache)`.
// A miss is also noted when the Cache API is unavailable. The return value is
// always the model bytes.
export async function cachedModel(key, integrity, size, signal, load, bucket = "tooldrawer-compact-v1", note) {
  signal?.throwIfAborted();
  const tell = hit => { try { note?.({ type: "td", kind: "model_load", stage: hit ? "cache_hit" : "cache_miss", fields: { cache: hit } }); } catch {} };
  const failed = (stage, error, code) => {
    try {
      note?.({ type: "td", kind: "error", stage, fields: {}, err: {
        name: typeof error?.name === "string" ? error.name.slice(0, 40) : "Error",
        code: error?.name === "QuotaExceededError" ? "quota_exceeded" : code,
        msg: String(error?.message ?? "").slice(0, 200) } });
    } catch {}
  };
  let cache;
  try {
    if (globalThis.crypto?.subtle) cache = await globalThis.caches?.open(bucket);
  } catch (error) { failed("model_cache", error, "cache_unavailable"); /* Sandboxed cards may deny even the getter. */ }
  async function download() {
    signal?.throwIfAborted();
    const bytes = await load();
    signal?.throwIfAborted();
    if (bytes.length !== size) throw Error("Model download incomplete");
    return bytes;
  }
  if (!cache) {
    tell(false);
    return download();
  }

  async function read() {
    try {
      const hit = await cache.match(key);
      // Decoded compact weights saved by the worker loader are lossy, so they
      // never match the original hash. Leave them for that loader.
      if (!hit || hit.headers.has("x-tooldrawer-decoded")) return;
      const bytes = new Uint8Array(await hit.arrayBuffer());
      if (hit.ok && bytes.length === size) {
        const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
        if ("sha256-" + btoa(String.fromCharCode(...hash)) === integrity) return bytes;
        failed("model_verify", { message: "Cached model failed its checksum" }, "hash_mismatch");
      } else failed("model_verify", { message: "Cached model has an unexpected size" }, "size_mismatch");
      await cache.delete(key);
    } catch (error) { failed("model_cache", error, "cache_unavailable"); /* A broken entry must not prevent a fresh load. */ }
  }

  // The loader verifies downloaded bytes via native fetch integrity or a
  // streaming reader with its own digest. Never store a partial response.
  async function fill() {
    const bytes = await download();
    try {
      await cache.put(key, new Response(bytes, { headers: { "Content-Length": String(size) } }));
    } catch (error) { failed("model_cache", error, "cache_unavailable"); /* A full disk must not block inference. */ }
    return bytes;
  }

  // Report hit or miss only once it is known whether this call downloads.
  const saved = () => read().then(bytes => {
    signal?.throwIfAborted();
    if (bytes) tell(true);
    return bytes;
  });
  const fresh = () => {
    tell(false);
    return fill();
  };
  const hit = await saved();
  if (hit) return hit;
  // Two cards opening concurrently should download once. A denied lock
  // falls back to an ordinary load, never retry an error from the loader.
  let entered = false;
  try {
    const locks = globalThis.navigator?.locks;
    if (!locks || !AbortSignal.any) return fresh();
    // A frozen tab must not hold up every other card indefinitely.
    const limit = AbortSignal.timeout(30000);
    const wait = signal ? AbortSignal.any([signal, limit]) : limit;
    return await locks.request("tooldrawer:" + integrity, { signal: wait }, async () => {
      entered = true;
      return (await saved()) || fresh();
    });
  } catch (error) {
    if (entered) throw error;
  }
  // The lock timed out or was denied. The holder may have saved a copy meanwhile.
  signal?.throwIfAborted();
  return (await saved()) || fresh();
}

// The model libraries read their own Cache Storage copies without checking
// them, so one damaged file would stop a tool on every visit. After a saved
// model failed to start, delete each file that no longer matches its pin, so
// the next load downloads it. Transformers.js 4.3.2 also saves the ONNX Runtime
// files it runs on the processor. They are not in the manifest, so their hashes
// are here. Kokoro runs on an older library with its own runtime, so its failures
// say nothing about these. A runtime of another version is left alone. Resolves true when it
// deleted something. Serialized into the workers: no imports or outside variables.
export async function dropDamaged(models, name) {
  const { repo, files } = models[name];
  const runtime = {
    mjs: "c57ca56328877353a575e51bbca6f18450027d6c9bf2307a2cb2c41363b4de9f",
    wasm: "06ba057753da3847e4c24f02d91ab133455b0817c69a44993a9a53a2146df9e3",
  };
  let dropped = false;
  try {
    const cache = await caches.open("transformers-cache");
    const check = async (url, wanted) => {
      const hit = await cache.match(url);
      if (!hit) return;
      const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", await hit.arrayBuffer()));
      if (Array.from(hash, b => b.toString(16).padStart(2, "0")).join("") !== wanted(hit)) dropped = await cache.delete(url) || dropped;
    };
    for (const path in files) {
      const file = files[path];
      await check("https://huggingface.co/" + (repo || "onnx-community/" + name) + "/resolve/main/" + path,
        hit => hit.headers.has("x-tooldrawer-decoded") ? file.compact?.decoded : file.sha256);
    }
    if (!name.startsWith("Kokoro")) for (const host of ["cdn", "fastly"]) for (const type in runtime) {
      await check("https://" + host + ".jsdelivr.net/npm/onnxruntime-web@1.31.0-dev.20260914-8d85527a0/dist/ort-wasm-simd-threaded." + type,
        () => runtime[type]);
    }
  } catch { /* Without storage there is no saved copy to repair. */ }
  return dropped;
}
