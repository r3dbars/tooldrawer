// Serialized into dedicated workers. Keep the libraries' original Cache Storage
// keys, so switching hosts never invalidates previously downloaded models.
// Optional stats accumulate download_ms (network wait), verify_ms, transfer_kb
// and mirror_fallback across downloads.
export function installDelivery(lock, scope, stats) {
  const send = scope.fetch.bind(scope);
  const add = (k, v) => { if (stats) stats[k] = (stats[k] || 0) + v; };
  const err = m => new Error(m);
  const now = () => performance.now();
  const clear = id => clearTimeout(id);
  const noop = () => {};
  const inactivityMs = 12000;
  const hf = "https://huggingface.co/";
  let files;
  function getFile(url) {
    if (typeof url !== "string" || !url.startsWith(hf)) return;
    if (!files) {
      files = new Map();
      for (const model in lock) {
        const entry = lock[model];
        if (entry.base) continue; // Tesseract manages its own language files.
        const root = hf + (entry.repo || "onnx-community/" + model) + "/resolve/";
        for (const name in entry.files) {
          files.set(root + "main/" + name, { file: entry.files[name], src: root + entry.revision + "/" + name });
        }
      }
    }
    return files.get(url);
  }

  // R2 stores one object per file. Validate the old 4 MiB checksums as bytes
  // arrive, bounding memory and preserving progress on large, slow downloads.
  function checkedBody(response, file) {
    const stride = 4 * 1024 * 1024;
    const sizeErr = "Unexpected model download size";
    const incErr = "Incomplete model download";
    if (file.parts.length !== Math.ceil(file.bytes / stride)) throw err(incErr);
    const reader = response.body.getReader();
    let chunk, remaining = file.bytes, index = 0, timer, timedOut, fresh, hadChunk, queued;

    // Only time pending network reads, including EOF. Hashing and downstream
    // backpressure can take arbitrarily long without stalling the download.
    const cancelRead = e => reader.cancel(e).catch(noop);
    const onTimeout = () => {
      timer = fresh = 0;
      cancelRead(timedOut = err("Model download timed out"));
    };
    const clearFresh = () => hadChunk ? (hadChunk = 0, queueMicrotask(clearFresh)) : fresh = queued = 0;
    const clearTimer = () => { clear(timer); timer = fresh = hadChunk = 0; };
    const pull = () => {
      if (!fresh) {
        clear(timer);
        timer = setTimeout(onTimeout, inactivityMs);
        fresh = hadChunk = 1;
        if (!queued) { queued = 1; queueMicrotask(clearFresh); }
      }
      return reader.read();
    };

    const check = res => { if (timedOut) throw timedOut; hadChunk = 1; return res; };
    const doneRead = (t0, got) => {
      clearTimer();
      add("download_ms", now() - t0);
      if (got) add("transfer_kb", got / 1024);
    };

    async function readBlock() {
      const need = Math.min(stride, remaining);
      let block, used = 0;
      if (need) {
        const t0 = now();
        let got = 0;
        try {
          while (used < need) {
            if (!chunk) {
              const { done, value } = check(await pull());
              if (done) throw err(incErr);
              got += value.length;
              if (value.length > remaining) throw err(sizeErr);
              if (!value.length) continue;
              chunk = value;
            }
            // Reuse a chunk directly when it already covers the full block.
            const count = Math.min(need - used, chunk.length);
            const part = count === chunk.length ? chunk : chunk.subarray(0, count);
            chunk = part === chunk ? null : chunk.subarray(count);
            if (!used && count === need) block = part;
            else (block ??= new Uint8Array(need)).set(part, used);
            used += count;
            remaining -= count;
          }
        } finally {
          doneRead(t0, got);
        }
        const v0 = now();
        const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", block));
        add("verify_ms", now() - v0);
        const raw = atob(file.parts[index++]);
        if (raw.length !== 32 || hash.some((b, i) => b !== raw.charCodeAt(i))) throw err("Corrupt model download");
      }
      if (!remaining) {
        // A matching prefix is insufficient. Require EOF even for shared voice files.
        const e0 = now();
        let got = 0;
        try {
          for (;;) {
            const { done, value } = check(await pull());
            if (done) break;
            got += value.length;
            if (value.length) throw err(sizeErr);
          }
        } finally {
          doneRead(e0, got);
        }
      }
      return block || new Uint8Array(0);
    }

    function fail(error) {
      clearTimer();
      if (error !== timedOut) cancelRead(error);
      throw error;
    }

    // A single verified block is already the complete file. Response copies it
    // for each caller, so no intermediate stream or arrayBuffer copy is needed.
    if (file.parts.length === 1) return readBlock().catch(fail);

    // Pull at most one verified block, even if one network chunk spans several.
    return new ReadableStream({
      async pull(stream) {
        const block = await readBlock().catch(fail);
        if (block.length) stream.enqueue(block);
        if (!remaining) stream.close();
      },
      cancel(reason) { clearTimer(); return reader.cancel(reason); },
    }, { highWaterMark: 0 });
  }

  scope.fetch = (input, options) => {
    const rec = getFile(typeof input === "string" ? input : input?.url ?? input?.href);
    if (!rec || (options?.method ?? input?.method ?? "GET") !== "GET" || options?.signal) return send(input, options);
    return (async () => {
      const file = rec.file;
      const raw = options?.headers ?? input?.headers;
      const len = { headers: { "content-length": String(file.bytes) } };
      const resp = body => new Response(body, len);
      if (raw != null) {
        const h = raw instanceof Headers ? raw : new Headers(raw);
        if (h.get("range") === "bytes=0-0" && !h.has("authorization")) return resp(null);
        if (!h.keys().next().done) return send(input, options);
      }
      if (scope.onlyCachedModels) throw err("Skipped uncached model download");
      // Consume an early transfer once. If its cache probe is still pending,
      // the normal request wins and prevents it from starting another GET.
      const early = rec.early;
      rec.early = null;
      if (early?.body) return resp(await early.body);
      // Each worker owns one file entry per URL. Share verified bytes, never a stream.
      const data = file.parts.length === 1 && !input?.signal
        ? await (rec.pending ??= download(rec).finally(() => { rec.pending = null; }))
        : await download(rec);
      return resp(data);
    })();
  };

  // Only the dedicated worker uses this, during an explicit model load.
  // Never fetch ahead on a warm-up, cache hit, or inaccessible storage.
  return function startTransfer(url) {
    const rec = getFile(url);
    if (!rec || rec.file.parts.length < 2 || scope.onlyCachedModels || rec.early) return;
    const early = rec.early = {};
    (async () => {
      const cache = await scope.caches.open("transformers-cache");
      // Check keys without opening a second copy of a cached 92–326 MB response.
      if ((await cache.keys(url)).length || rec.early !== early) return;
      early.body = download(rec);
      await early.body;
    })().catch(noop);
    return () => {
      if (rec.early !== early) return;
      rec.early = null;
      early.body?.then(stream => stream.cancel()).catch(noop);
    };
  };

  async function download(rec) {
    const file = rec.file;
    // Only switch hosts before handing the response to the model loader.
    // A failed or truncated stream must never be saved as a successful model.
    for (const target of ["https://models.tooldrawer.app/v1/" + file.sha256 + ".bin", rec.src]) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), inactivityMs);
      const start = now();
      try {
        let response;
        try { response = await send(target, { credentials: "omit", signal: controller.signal }); }
        finally { add("download_ms", now() - start); }
        if (response.status !== 200 || !response.body) throw err("Model download failed with HTTP " + response.status);
        clear(timeout);
        // Kokoro's voice loader can cache even a bad response. Verify small
        // files before returning them so a bad mirror can use the backup.
        return await checkedBody(response, file);
      } catch (error) {
        controller.abort();
        if (target === rec.src) throw error;
        if (stats) stats.mirror_fallback = true;
      } finally {
        clear(timeout);
      }
    }
  }
}
