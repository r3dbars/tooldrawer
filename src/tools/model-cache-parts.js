// A temporary browser cache can reject one large entry despite having room
// for its bytes. Only the cache representation changes. Keep the original
// URL as the first part and publish it last, so an interrupted save cannot
// advertise a complete file. Derive every key from the pinned URL.
export function modelCacheParts(url, bytes) {
  const count = Math.ceil(bytes / (128 * 1024 * 1024));
  if (count < 2) return;
  const urls = Array.from({ length: count }, (_, i) => i ? url + "?td-part=" + i : url);
  const offset = (i, size) => Math.floor(i * size / count);
  const sizes = urls.map((_, i) => offset(i + 1, bytes) - offset(i, bytes));
  const header = "x-tooldrawer-parts";
  const split = hit => hit?.headers.has(header);
  const remove = cache => Promise.all(urls.slice(1).map(key => cache.delete(key)));

  async function save(cache, data, signal, whole) {
    try {
      await whole();
    } catch (error) {
      // Never retry a quota or permission failure.
      if (error?.name !== "UnknownError") throw error;
      return saveParts(cache, data, signal);
    }
    // A worker killed during a previous save may have left just the tail.
    await remove(cache);
  }

  async function saveParts(cache, data, signal) {
    try {
      for (let i = count - 1; i >= 0; i--) {
        signal?.throwIfAborted();
        const part = data.subarray(offset(i, data.length), offset(i + 1, data.length));
        const headers = { "Content-Length": String(part.length) };
        if (!i) headers[header] = String(count);
        await cache.put(urls[i], new Response(part, { headers }));
      }
    } catch (error) {
      // A second writer without Web Locks may already have finished.
      if (!split(await cache.match(url))) await remove(cache);
      throw error;
    }
  }

  // Return a size mismatch for any missing or malformed part. cachedModel
  // still checks the assembled file against the original SHA-256.
  async function read(cache, first, size, signal) {
    if (first.headers.get(header) !== String(count)) return new Uint8Array();
    const data = new Uint8Array(size);
    for (let i = 0; i < count; i++) {
      signal?.throwIfAborted();
      const hit = i ? await cache.match(urls[i]) : first;
      if (hit?.status !== 200) return new Uint8Array();
      const part = new Uint8Array(await hit.arrayBuffer());
      if (part.length !== offset(i + 1, size) - offset(i, size)) return new Uint8Array();
      data.set(part, offset(i, size));
    }
    return data;
  }

  return { urls, sizes, split, remove, save, read };
}
