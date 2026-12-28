// Import a pinned CDN module only if its bytes match a pinned SHA-256.
// The checked bytes run from a blob URL, so a changed CDN file never executes.
// Use it only for a single self-contained file: a blob module cannot resolve
// relative imports, and import.meta.url becomes the blob URL.
//
// A host whose CSP refuses blob: scripts gets the same pinned URL imported
// directly, right after its bytes passed the check (normally then from the
// HTTP cache). That keeps the tool working in chat panels while still refusing
// a file the CDN changed.
import { compactBucket, noiseKey } from "./model-storage.js";
import { installDelivery } from "./delivery.js";
import { mirrorReason } from "../telemetry/fallback.js";

const loaded = new Map();

// limit: give up on a silent connection after this many ms, so a later call
// can ask again instead of joining a request that never ends.
export function verifiedImport(url, sha256, limit) {
  let module = loaded.get(url);
  if (!module) {
    module = load(url, sha256, limit);
    loaded.set(url, module);
    module.catch(() => loaded.delete(url));
  }
  return module;
}

async function load(url, sha256, limit) {
  const digest = sha256.match(/../g).map(x => parseInt(x, 16));
  const integrity = "sha256-" + btoa(String.fromCharCode(...digest));
  const response = await fetch(url, { integrity, credentials: "omit", referrerPolicy: "no-referrer",
    ...(limit && AbortSignal.timeout && { signal: AbortSignal.timeout(limit) }) });
  if (!response.ok) throw Object.assign(Error("Runtime download failed"), { status: response.status });
  const bytes = await response.arrayBuffer();
  // Fetch integrity already refuses changed bytes. Check again where Web Crypto
  // exists, in case a fetch implementation ignores the option.
  await checkDigest(bytes, sha256);
  return run(bytes, [url]);
}

async function checkDigest(bytes, sha256) {
  if (!globalThis.crypto?.subtle) return;
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  if (Array.from(hash, b => b.toString(16).padStart(2, "0")).join("") !== sha256) {
    throw Object.assign(Error("Runtime failed its checksum"), { code: "hash_mismatch" });
  }
}

// Run checked bytes from a blob URL. A host that refuses blob: modules imports
// the URL the bytes came from, then the pinned source.
async function run(bytes, urls) {
  const blob = URL.createObjectURL(new Blob([bytes], { type: "text/javascript" }));
  try {
    return await import(blob);
  } catch (error) {
    let last = error;
    for (const url of new Set(urls)) {
      try { return await import(url); } catch (e) { last = e; }
    }
    throw last;
  } finally {
    URL.revokeObjectURL(blob);
  }
}

// A runtime module pinned in model-files.json by npm version (one file). Its
// bytes come through the same delivery as model files: the gzip copy on
// models.tooldrawer.app, the original copy, then the pinned jsDelivr URL, each
// checked block by block. stats collects the delivery's transfer and
// fallback fields for the caller's load timer.
export function forgetImport(model) {
  loaded.delete("https://cdn.jsdelivr.net/npm/" + model.npm + "/" + Object.keys(model.files)[0]);
}

export function deliveredImport(model, stats, onBytes, persist = false, signal, savedOnly) {
  const [[name, file]] = Object.entries(model.files);
  const url = "https://cdn.jsdelivr.net/npm/" + model.npm + "/" + name;
  let module = loaded.get(url);
  if (!module) {
    module = deliver(url, model, file, stats, onBytes, persist, signal, savedOnly);
    loaded.set(url, module);
    module.catch(() => loaded.delete(url));
  }
  return module;
}

async function deliver(url, model, file, stats, onBytes, persist, signal, savedOnly) {
  // The website keeps a removable copy of the bundled RNNoise weights.
  // Check cached code against the pin before importing it, just like a fresh copy.
  let cache, key;
  if (persist && globalThis.crypto?.subtle) {
    try {
      key = noiseKey(file.sha256);
      cache = await caches.open(compactBucket);
      const hit = await cache.match(key);
      if (hit) {
        const bytes = await hit.arrayBuffer();
        await checkDigest(bytes, file.sha256);
        return run(bytes, [url]);
      }
    } catch { /* Storage unavailable or corrupt. Fetch the pinned copy. */ }
  }
  if (savedOnly) throw Object.assign(new Error("Skipped uncached model download"), { code: "cancelled" });
  // The host that answered last served the verified bytes: hosts are tried
  // one at a time. With no Cache Storage here, the first attempt may use the
  // HTTP cache, so a later direct import of that URL is normally a cache hit.
  let served = url;
  const scope = {
    fetch: (target, init) => {
      signal?.throwIfAborted();
      const combined = signal && AbortSignal.any ? AbortSignal.any([signal, init.signal]) : signal || init.signal;
      return globalThis.fetch(target, persist ? { ...init, signal: combined, cache: "no-store" } : init).then(response => {
        if (response.ok) served = String(target);
        return response;
      });
    },
  };
  installDelivery({ runtime: model }, scope, stats).onBytes = onBytes;
  let bytes;
  try {
    bytes = await (await scope.fetch(url, { signal })).arrayBuffer();
    signal?.throwIfAborted();
    await checkDigest(bytes, file.sha256);
  } catch (error) {
    // Delivery switches hosts only before it hands over a stream. A mirror
    // copy that fails a later block check left nothing behind, so take the
    // pinned source with its own integrity check.
    if (served === url || signal?.aborted) throw error;
    if (stats) {
      stats.mirror_fallback = true;
      stats.fallback_reason ??= mirrorReason(error?.code, error?.status);
    }
    return load(url, file.sha256);
  }
  if (cache) {
    try { await cache.put(key, new Response(bytes)); } catch { /* Storage is optional. */ }
  }
  return run(bytes, [served, url]);
}
