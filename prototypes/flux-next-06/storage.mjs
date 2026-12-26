// Only accept finished local renders. Drop ancillary metadata (including text,
// EXIF and private chunks), trailing data and any File name before persistence.
export const limit = 16 * 1024 * 1024;
export const count = 8;

export async function imageOnly(blob) {
  if (!(blob instanceof Blob) || blob.type !== "image/png" || blob.size > limit)
    throw new TypeError("Invalid PNG");
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const view = new DataView(bytes.buffer);
  const invalid = () => { throw new TypeError("Invalid PNG"); };
  if (![137,80,78,71,13,10,26,10].every((b, i) => bytes[i] === b)) invalid();
  const parts = [bytes.subarray(0, 8)];
  let data = false;
  for (let pos = 8; pos + 12 <= bytes.length;) {
    const length = view.getUint32(pos);
    const end = pos + 12 + length;
    if (end > bytes.length) invalid();
    const type = String.fromCharCode(...bytes.subarray(pos + 4, pos + 8));
    if (pos === 8) {
      if (type !== "IHDR" || length !== 13) invalid();
      const width = view.getUint32(16), height = view.getUint32(20);
      if (!width || !height || width * height > 4096 * 4096) invalid();
    } else if (type === "IHDR") invalid();
    if (["IHDR", "PLTE", "IDAT", "IEND", "tRNS", "sRGB", "gAMA", "cHRM"].includes(type))
      parts.push(bytes.subarray(pos, end));
    if (type === "IDAT") data = true;
    if (type === "IEND") {
      if (!data || length) invalid();
      const png = new Blob(parts, { type: "image/png" });
      const bitmap = await createImageBitmap(png);
      bitmap.close();
      return png;
    }
    pos = end;
  }
  invalid();
}

export function prepend(rows, png) {
  let remaining = limit;
  const next = [{ id: crypto.randomUUID(), png }, ...rows].slice(0, count);
  const overflow = next.findIndex(row => (remaining -= row.png.size) < 0);
  return overflow < 0 ? next : next.slice(0, overflow);
}

// Read, prune and replace in one transaction, even across tabs. An aborted
// write must leave the previous list intact. Never resolve on request success.
export function historyStore(change, signal) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const open = indexedDB.open("tooldrawer-flux-history", 1);
    let expired = false;
    function unavailable() {
      expired = true;
      clearTimeout(timer);
      reject(new Error("Storage unavailable"));
    }
    const timer = setTimeout(unavailable, 5000);
    open.onblocked = open.onerror = unavailable;
    open.onupgradeneeded = () => {
      if (expired || signal?.aborted) open.transaction.abort();
      else open.result.createObjectStore("images");
    };
    open.onsuccess = () => {
      clearTimeout(timer);
      const db = open.result;
      try {
        if (expired) return;
        signal?.throwIfAborted();
        const tx = db.transaction("images", change ? "readwrite" : "readonly");
        let rows, failure;
        const abort = () => {
          try { tx.abort(); } catch { /* commit already started */ }
        };
        signal?.addEventListener("abort", abort, { once: true });
        const timeout = setTimeout(abort, 10000);
        function finish() {
          signal?.removeEventListener("abort", abort);
          clearTimeout(timeout);
        }
        tx.onabort = () => {
          finish();
          reject(failure || tx.error || new Error("Storage unavailable"));
        };
        tx.oncomplete = () => {
          finish();
          resolve(rows);
        };
        const store = tx.objectStore("images");
        const read = store.get("recent");
        read.onsuccess = () => {
          rows = read.result ?? [];
          if (!change) return;
          try {
            rows = change(rows);
            if (rows.length) store.put(rows, "recent");
            else store.delete("recent");
          } catch (error) {
            failure = error;
            tx.abort();
          }
        };
      } catch (error) {
        reject(error);
      } finally {
        db.close();
      }
    };
  });
}
