// Only public, pinned model assets. Use the same keys as the model libraries
// so the web and embedded loaders can share a copy within a storage partition.
export async function cachedModel(key, integrity, size, signal, load, bucket = "tooldrawer-compact-v1") {
  signal?.throwIfAborted();
  let cache;
  try {
    if (globalThis.crypto?.subtle) cache = await globalThis.caches?.open(bucket);
  } catch { /* Sandboxed cards may deny even the getter. */ }
  async function download() {
    signal?.throwIfAborted();
    const bytes = await load();
    signal?.throwIfAborted();
    if (bytes.length !== size) throw Error("Model download incomplete");
    return bytes;
  }
  if (!cache) return download();

  async function read() {
    try {
      const hit = await cache.match(key);
      if (!hit) return;
      const bytes = new Uint8Array(await hit.arrayBuffer());
      if (hit.ok && bytes.length === size) {
        const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
        if ("sha256-" + btoa(String.fromCharCode(...hash)) === integrity) return bytes;
      }
      await cache.delete(key);
    } catch { /* A broken entry must not prevent a fresh load. */ }
  }

  // The loader verifies downloaded bytes via native fetch integrity or a
  // streaming reader with its own digest. Never store a partial response.
  async function fill() {
    const bytes = await download();
    try {
      await cache.put(key, new Response(bytes, { headers: { "Content-Length": String(size) } }));
    } catch { /* A full disk must not block inference. */ }
    return bytes;
  }

  const hit = await read();
  signal?.throwIfAborted();
  if (hit) return hit;
  // Two cards opening concurrently should download once. A denied lock
  // falls back to an ordinary load, never retry an error from the loader.
  let entered = false;
  try {
    const locks = globalThis.navigator?.locks;
    if (!locks || !AbortSignal.any) return fill();
    // A frozen tab must not hold up every other card indefinitely.
    const limit = AbortSignal.timeout(30000);
    const wait = signal ? AbortSignal.any([signal, limit]) : limit;
    return await locks.request("tooldrawer:" + integrity, { signal: wait }, async () => {
      entered = true;
      const saved = await read();
      signal?.throwIfAborted();
      return saved || fill();
    });
  } catch (error) {
    if (entered) throw error;
  }
  return fill();
}

export function modelBytes(url, sha, size, signal) {
  const integrity = "sha256-" + btoa(String.fromCharCode(...sha.match(/../g).map(x => parseInt(x, 16))));
  return cachedModel(url, integrity, size, signal, async () => {
    const response = await fetch(url, {
      integrity, credentials: "omit", referrerPolicy: "no-referrer", signal,
    });
    if (!response.ok) throw Error("Model download failed");
    return new Uint8Array(await response.arrayBuffer());
  });
}
