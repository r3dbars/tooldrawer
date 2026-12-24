// Downloads a pinned whole-file model in a browser worker (e.g. website 4x
// Upscaler CPU & GPU): gzip mirror copy, original mirror copy, then pinned
// Hugging Face source (or direct source when unmirrored). Handles stripped
// Content-Encoding on .bin.gz via DecompressionStream and checks the whole
// SHA-256 before returning bytes.
//
// Serialized: no imports or outside variables. onBytes(received, unpacking)
// counts decoded bytes, and starts at 0 again on the next host. onSwitch gets
// why the first host failed, a FALLBACK_REASONS label.
export async function downloadPinned({ url, bytes: size, integrity, object, mirror, gzip }, onBytes, onSwitch) {
  const fault = (message, code, status) => Object.assign(Error(message), { code, status });
  const isDecompress = e => {
    for (const x of [e, e?.cause]) {
      if (!x) continue;
      if (["decompress_failed", "Z_DATA_ERROR", "Z_BUF_ERROR", "Z_NEED_DICT"].includes(x.code)) return true;
      if (/decompress|gzip|inflate|zlib|incorrect header check|invalid block type|invalid distance|unexpected end of file/i.test(String(x.message ?? ""))) return true;
    }
    return false;
  };
  // Bad bytes outrank a network or HTTP error when every host fails.
  const damage = e => isDecompress(e) ? 2 : ({ hash_mismatch: 4, size_mismatch: 3, decompress_failed: 2, truncated: 1 })[e?.code] || 0;
  const hasGzipHeader = h => String(h?.get?.("content-encoding") || "").split(",").some(p => /^(?:x-)?gzip$/i.test(p.trim()));
  const reasonOf = e => e.status >= 500 ? "mirror_http_5xx" : e.status >= 400 ? "mirror_http_4xx"
    : isDecompress(e) ? "decompress_failed" : damage(e) ? e.code
    : e.code === "timeout" || e.name === "AbortError" || e.name === "TimeoutError" ? "mirror_timeout"
    : e.name === "TypeError" || e.name === "NetworkError" ? "mirror_network" : "other";

  async function from(host, requestedGzip) {
    const stop = new AbortController();
    // Headers, and each read after them, must arrive within 12 seconds.
    const soon = wait => {
      let timer;
      return Promise.race([wait, new Promise((_, reject) => {
        timer = setTimeout(() => reject(fault("Model download timed out", "timeout")), 12000);
      })]).finally(() => clearTimeout(timer));
    };
    try {
      const response = await soon(fetch(host, { credentials: "omit", cache: "no-store", signal: stop.signal }));
      if (response.status !== 200 || !response.body)
        throw fault("Model download failed with HTTP " + response.status, undefined, response.status);
      const gzipHeader = hasGzipHeader(response.headers);
      let reader = response.body.getReader();
      let unpacking = gzipHeader;
      let pending = null;
      if (requestedGzip && !gzipHeader) {
        // Peek initial bytes to distinguish stripped-header .gz (0x1f 0x8b) from raw bytes.
        let first = null;
        for (;;) {
          const { done, value } = await soon(reader.read());
          if (done) break;
          if (!value?.length) continue;
          if (!first) first = value;
          else {
            const merged = new Uint8Array(first.length + value.length);
            merged.set(first, 0);
            merged.set(value, first.length);
            first = merged;
          }
          if (first.length >= 2 || first[0] !== 0x1f) break;
        }
        if (first) {
          if (first.length >= 2 && first[0] === 0x1f && first[1] === 0x8b && typeof DecompressionStream === "function") {
            unpacking = true;
            const rawReader = reader;
            let sent = false;
            const wire = new ReadableStream({
              async pull(ctrl) {
                if (!sent) { sent = true; ctrl.enqueue(first); return; }
                const res = await soon(rawReader.read());
                if (res.done) ctrl.close();
                else if (res.value?.length) ctrl.enqueue(res.value);
              },
              cancel(r) { return rawReader.cancel(r); },
            }, { highWaterMark: 0 });
            reader = wire.pipeThrough(new DecompressionStream("gzip")).getReader();
          } else {
            pending = first;
          }
        }
      }
      const bytes = new Uint8Array(size);
      let received = 0, last = -Infinity;
      for (;;) {
        let done = false, value;
        if (pending) {
          value = pending;
          pending = null;
        } else {
          try {
            ({ done, value } = await soon(reader.read()));
          } catch (err) {
            if (unpacking && isDecompress(err)) throw fault("Corrupt compressed model download", "decompress_failed");
            throw err;
          }
        }
        if (done) break;
        if (!value?.length) continue;
        if (received + value.length > size) throw fault("Unexpected model download size", "size_mismatch");
        bytes.set(value, received);
        received += value.length;
        const now = performance.now();
        if (now - last < 90 && received !== size) continue;
        last = now;
        onBytes(received, unpacking);
      }
      if (received !== size) throw fault("Incomplete model download", "truncated");
      const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
      if ("sha256-" + btoa(String.fromCharCode(...hash)) !== integrity)
        throw fault("Model download failed verification.", "hash_mismatch");
      return bytes;
    } catch (error) {
      stop.abort();
      throw error;
    }
  }

  const hosts = [];
  if (object && mirror !== false) {
    if (gzip !== false) hosts.push({ url: object + ".gz", gz: true });
    hosts.push({ url: object, gz: false });
  }
  hosts.push({ url, gz: false });
  const total = hosts.length;
  let worst, switched = false;
  for (let i = 0; i <= total; i++) {
    const retryLast = i === total;
    if (retryLast) {
      // The last host may have failed briefly. Bad bytes or a 404 will not change.
      if (!worst || damage(worst.last) || worst.last.status < 500) break;
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    const target = hosts[retryLast ? total - 1 : i];
    try {
      return await from(target.url, target.gz);
    } catch (e) {
      if (!switched && total > 1 && i === 0) {
        switched = true;
        onSwitch(reasonOf(e));
      }
      worst = { error: worst && damage(e) < damage(worst.error) ? worst.error : e, last: e };
      onBytes(0, false);
    }
  }
  throw worst.error;
}
