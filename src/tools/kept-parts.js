// Keeps the checked 4 MiB blocks of a large model file while it downloads, so
// a new try after a lost connection or a Cancel goes on from there. They sit in
// the tool's own bucket, so its bin and Clear cache remove them too, under the
// file's address plus a mark. The file's own address stays empty until the
// whole file is checked, so nothing reads as saved before that.
//
// Nothing here may fail a download. Without room or storage, no block is kept.
const MARK = "?td-block=";
const digest = async bytes => btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))));

// Room for the blocks and for the whole file that follows them.
async function roomy(bytes) {
  const { quota, usage } = await globalThis.navigator?.storage?.estimate?.() ?? {};
  return quota - usage > bytes * 2;
}

export async function keepBlocks({ bucket, url }, pin, block) {
  let cache;
  try { cache = await globalThis.caches?.open(bucket); } catch { /* Blocked storage. */ }
  if (!cache) return;
  const key = i => url + MARK + i;
  let next = 0, ready = 0, source, room, saving, stopped = false;

  async function save() {
    try {
      room ??= await roomy(pin.bytes);
      if (!room) stopped = true;
      // One block at a time, read from the download's own memory.
      while (!stopped && next < ready) {
        const bytes = source.subarray(next * block, Math.min((next + 1) * block, pin.bytes));
        await cache.put(key(next), new Response(bytes, { headers: { "Content-Length": String(bytes.length) } }));
        // Another tab finished this file, or the person cleared it.
        if (next && !await cache.match(key(0))) {
          await cache.delete(key(next));
          break;
        }
        next++;
      }
      if (next < ready) stopped = true;
    } catch {
      stopped = true;
      await clear();
    }
  }
  async function clear() {
    try {
      await Promise.all(pin.parts.map((_, i) => cache.delete(key(i))));
    } catch { /* tidyBlocks() tries again on a later visit. */ }
  }

  return {
    // Fills `bytes` from the start with blocks that still match their pinned
    // hash, up to the first that is missing or damaged. Returns the byte count.
    async restore(bytes, signal) {
      try {
        for (; next < pin.parts.length; next++) {
          const hit = await cache.match(key(next));
          signal?.throwIfAborted();
          if (!hit) break;
          const saved = new Uint8Array(await hit.arrayBuffer());
          const from = next * block;
          if (saved.length !== Math.min(block, pin.bytes - from) || await digest(saved) !== pin.parts[next]) {
            await cache.delete(key(next));
            break;
          }
          bytes.set(saved, from);
        }
      } catch { signal?.throwIfAborted(); }
      return Math.min(next * block, pin.bytes);
    },
    // The first `checked` bytes passed their check. Never waits for the disk.
    add(bytes, checked) {
      source = bytes;
      ready = Math.ceil(checked / block);
      if (!stopped && next < ready) saving ??= save().finally(() => { saving = undefined; });
    },
    // The file is complete, or these blocks did not lead to one.
    async drop() {
      stopped = true;
      await saving;
      await clear();
    },
  };
}

// Deletes the blocks of every file whose address `unwanted` picks.
export async function dropBlocks(cache, unwanted) {
  const urls = (await cache.keys()).map(request => request.url), saved = new Set(urls);
  for (const url of urls) {
    const [file, mark] = url.split(MARK);
    if (mark !== undefined && unwanted(file, saved)) await cache.delete(url);
  }
}

// Blocks of a file this version no longer uses, or that is now saved whole.
const tidied = new Set();
export async function tidyBlocks(bucket, current) {
  if (tidied.has(bucket)) return;
  tidied.add(bucket);
  try {
    if (!await globalThis.caches?.has(bucket)) return;
    await dropBlocks(await caches.open(bucket), (file, saved) => !current.includes(file) || saved.has(file));
  } catch { /* Blocked storage holds nothing to tidy. */ }
}
