// Only public, pinned model assets. Use the same keys as the model libraries
// so the web and embedded loaders can share a copy within a storage partition.
//
// `note` (optional) receives bounded {type:"td"} notes in the shape engine.js
// forwards: a cache_hit or cache_miss mark and storage errors this function
// swallows. No imports, so a worker can pass `m => self.postMessage(m)`.
// Unless cancelled before the cache decision, one model_load note has stage
// "cache_hit" or "cache_miss" and `fields.cache` true or false, so a caller
// learns it with `n => n.kind === "model_load" && "cache" in n.fields && (hit = n.fields.cache)`.
// A miss is also noted when the Cache API is unavailable. The return value is
// always the model bytes. A caller can supply a parts layout for a large
// file if its storage inventory and removal paths support that layout.
export async function cachedModel(key, integrity, size, signal, load, bucket = "tooldrawer-compact-v1", note, parts) {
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
  } catch (error) {
    signal?.throwIfAborted();
    failed("model_cache", error, "cache_unavailable"); // Sandboxed cards may deny even the getter.
  }
  signal?.throwIfAborted();
  async function download() {
    signal?.throwIfAborted();
    // A wrapped loader may not observe cancellation. Don't let it keep
    // another tab waiting for our lock or write its late result.
    const pending = load();
    let stop;
    try {
      const bytes = !signal ? await pending : await Promise.race([pending, new Promise((_, reject) => {
        stop = () => reject(signal.reason);
        if (signal.aborted) stop();
        else signal.addEventListener("abort", stop, { once: true });
      })]);
      signal?.throwIfAborted();
      if (bytes.length !== size) throw Error("Model download incomplete");
      return bytes;
    } finally {
      signal?.removeEventListener("abort", stop);
    }
  }
  if (!cache) {
    tell(false);
    return download();
  }

  let entered = false, reportedDamage = false;
  function damaged(message, code) {
    if (!reportedDamage && !signal?.aborted) failed("model_verify", { message }, code);
    reportedDamage = true;
  }
  async function read() {
    try {
      const hit = await cache.match(key);
      // Decoded compact weights saved by the worker loader are lossy, so they
      // never match the original hash. Leave them for that loader.
      if (!hit || hit.headers.has("x-tooldrawer-decoded")) return;
      const split = parts?.split(hit);
      const bytes = split ? await parts.read(cache, hit, size, signal) : new Uint8Array(await hit.arrayBuffer());
      if (hit.ok && bytes.length === size) {
        const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
        if ("sha256-" + btoa(String.fromCharCode(...hash)) === integrity) return bytes;
        damaged("Cached model failed its checksum", "hash_mismatch");
      } else damaged("Cached model has an unexpected size", "size_mismatch");
      // A slow read can finish after another tab has repaired this key. Only
      // delete damage confirmed by a fresh read under the download lock.
      if (!entered || signal?.aborted) return;
      await cache.delete(key);
      await parts?.remove(cache);
    } catch (error) {
      signal?.throwIfAborted();
      failed("model_cache", error, "cache_unavailable"); // A broken entry must not prevent a fresh load.
    }
  }

  // The loader verifies downloaded bytes via native fetch integrity or a
  // streaming reader with its own digest. Never store a partial response.
  async function fill() {
    const bytes = await download();
    const save = () => cache.put(key, new Response(bytes, { headers: { "Content-Length": String(size) } }));
    try {
      if (parts) await parts.save(cache, bytes, signal, save);
      else await save();
    } catch (error) {
      signal?.throwIfAborted();
      failed("model_cache", error, "cache_unavailable"); // A full disk must not block inference.
    }
    return bytes;
  }

  // Report hit or miss only once it is known whether this call downloads.
  const saved = () => read().then(bytes => {
    signal?.throwIfAborted();
    if (bytes) tell(true);
    return bytes;
  });
  const fresh = async () => {
    tell(false);
    const bytes = await fill();
    signal?.throwIfAborted();
    return bytes;
  };
  const hit = await saved();
  if (hit) return hit;
  // A bucket evicted during the wait can leave us holding a detached
  // cache. Reopen by name to see a refill and to save into the live bucket.
  async function recheck() {
    signal?.throwIfAborted();
    try { cache = await globalThis.caches.open(bucket); }
    catch (error) {
      signal?.throwIfAborted();
      failed("model_cache", error, "cache_unavailable");
    }
    signal?.throwIfAborted();
    return (await saved()) || fresh();
  }
  // Two cards opening concurrently should download once. A denied lock
  // falls back to an ordinary load, never retry an error from the loader.
  try {
    const locks = globalThis.navigator?.locks;
    if (locks && AbortSignal.any) {
      // A frozen tab must not hold up every other card indefinitely.
      const limit = AbortSignal.timeout(30000);
      const wait = signal ? AbortSignal.any([signal, limit]) : limit;
      return await locks.request("tooldrawer:" + integrity, { signal: wait }, async () => {
        entered = true;
        return recheck();
      });
    }
    if (!reportedDamage) return fresh();
  } catch (error) {
    if (entered) throw error;
  }
  // Without a lock a damaged snapshot may already have been replaced.
  return recheck();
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
    const inspect = async (url, sha, wanted = () => sha) => {
      const damaged = async () => {
        const hit = await cache.match(url);
        if (!hit) return false;
        const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", await hit.arrayBuffer()));
        return Array.from(hash, b => b.toString(16).padStart(2, "0")).join("") !== wanted(hit);
      };
      if (!await damaged()) return;
      // The library shares this bucket with cachedModel. Give an active
      // writer priority and recheck in case a replacement already landed.
      const remove = async () => {
        if (await damaged()) dropped = await cache.delete(url) || dropped;
      };
      let entered = false;
      try {
        const locks = globalThis.navigator?.locks;
        if (locks) {
          const integrity = "sha256-" + btoa(String.fromCharCode(...sha.match(/../g).map(x => parseInt(x, 16))));
          return await locks.request("tooldrawer:" + integrity, { ifAvailable: true }, lock => {
            entered = true;
            if (lock) return remove();
          });
        }
      } catch (error) {
        if (entered) throw error;
      }
      // Cache Storage can still work when access to Web Locks is denied.
      await remove();
    };
    // An unreadable entry is not proof of damage. Leave it and check the rest.
    const check = (...args) => inspect(...args).catch(() => {});
    for (const path in files) {
      const file = files[path];
      await check("https://huggingface.co/" + (repo || "onnx-community/" + name) + "/resolve/main/" + path,
        file.sha256, hit => hit.headers.has("x-tooldrawer-decoded") ? file.compact?.decoded : file.sha256);
    }
    if (!name.startsWith("Kokoro")) for (const host of ["cdn", "fastly"]) for (const type in runtime) {
      await check("https://" + host + ".jsdelivr.net/npm/onnxruntime-web@1.31.0-dev.20260914-8d85527a0/dist/ort-wasm-simd-threaded." + type,
        runtime[type]);
    }
  } catch { /* Without storage there is no saved copy to repair. */ }
  return dropped;
}
