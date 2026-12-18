// Serialized into dedicated workers. Keep the libraries' original Cache Storage
// keys, so switching hosts never invalidates previously downloaded models.
// Optional stats accumulate download_ms (network wait), verify_ms, transfer_kb
// and mirror_fallback across downloads. A host switch also sets
// stats.fallback_reason to why the first one happened (a FALLBACK_REASONS
// value). A file with a compact entry also sets stats.compact to "used" or the
// reason it fell back to the original file.
// decode is the compact decoder, or a string naming why compact files are off.
export function installDelivery(lock, scope, stats, fromCache, decode) {
  let storage;
  const send = scope.fetch.bind(scope);
  const add = (key, value) => { if (stats) stats[key] = (stats[key] || 0) + value; };
  const inactivityMs = 12000;
  // This function is serialized into workers, so it cannot import telemetry.
  // Each failure carries a fixed reason in `code` (an ERROR_CODES value). When
  // only the message crosses the worker boundary, classifyError still reads the
  // reason from its wording. Keep "download" in each message: engine.js shows
  // its connection advice for those. Messages never include URLs or file names.
  const fault = (message, code, status) => Object.assign(new Error(message), status ? { code, status } : { code });
  const files = new Map();
  // Responses holding decoded compact bytes. Their header follows the bytes
  // into Cache Storage, so later readers can tell them from the original file.
  const decodedBodies = new WeakSet();
  for (const [model, { files: entries, revision, repo, base }] of Object.entries(lock)) {
    if (base) continue; // Tesseract manages its own language files.
    const root = "https://huggingface.co/" + (repo || "onnx-community/" + model) + "/resolve/";
    for (const [name, file] of Object.entries(entries)) {
      const source = root + revision + "/" + name;
      const key = root + "main/" + name;
      const object = "https://models.tooldrawer.app/v1/" + file.sha256 + ".bin";
      const compact = file.compact && {
        ...file.compact, object: "https://models.tooldrawer.app/v1/" + file.compact.sha256 + ".bin",
      };
      const entry = { ...file, name, source, object, compact };
      files.set(key, entry);
      // Loaders that pin the revision request, and cache, the source URL.
      files.set(source, entry);
    }
  }

  // HTTP decoding precedes these checks. Validate the original 4 MiB checksums as bytes
  // arrive, bounding memory and preserving progress on large, slow downloads.
  function checkedBody(response, file, compressed) {
    const stride = 4 * 1024 * 1024;
    if (file.parts.length !== Math.ceil(file.bytes / stride)) throw fault("Incomplete model download", "truncated");
    const reader = response.body.getReader();
    let chunk, remaining = file.bytes, index = 0;

    // Only time pending network reads, including EOF. Hashing and downstream
    // backpressure can take arbitrarily long without stalling the download.
    async function readChunk() {
      let timeout;
      const start = performance.now();
      try {
        const result = await Promise.race([
          reader.read(),
          new Promise((_, reject) => {
            timeout = setTimeout(() => reject(fault("Model download timed out", "timeout")), inactivityMs);
          }),
        ]);
        // A fetch body counts decoded bytes. Use the known wire size on
        // compressed responses, prorated until all verified bytes arrive.
        if (result.value) add("transfer_kb", result.value.length / 1024 * (compressed ? file.gzip / file.bytes : 1));
        return result;
      } finally {
        add("download_ms", performance.now() - start);
        clearTimeout(timeout);
      }
    }

    async function readBlock() {
      const block = new Uint8Array(Math.min(stride, remaining));
      let used = 0;
      while (used < block.length) {
        if (!chunk) {
          const { done, value } = await readChunk();
          if (done) throw fault("Incomplete model download", "truncated");
          if (value.length > remaining) throw fault("Unexpected model download size: size mismatch", "size_mismatch");
          chunk = value;
        }
        // Most network chunks fit completely. Only split views at block boundaries.
        const count = Math.min(block.length - used, chunk.length);
        if (count === chunk.length) {
          block.set(chunk, used);
          chunk = null;
        } else {
          block.set(chunk.subarray(0, count), used);
          chunk = chunk.subarray(count);
        }
        used += count;
        remaining -= count;
      }
      if (block.length) {
        const start = performance.now();
        const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", block));
        add("verify_ms", performance.now() - start);
        if (btoa(String.fromCharCode(...hash)) !== file.parts[index++]) {
          throw fault("Corrupt model download: checksum mismatch", "hash_mismatch");
        }
      }
      if (!remaining) {
        // A matching prefix is insufficient. Require EOF even for shared voice files.
        for (;;) {
          const { done, value } = await readChunk();
          if (done) break;
          if (value.length) throw fault("Unexpected model download size: size mismatch", "size_mismatch");
        }
      }
      return block;
    }

    function fail(error) {
      reader.cancel(error).catch(() => {});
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
      cancel(reason) { return reader.cancel(reason); },
    }, { highWaterMark: 0 });
  }

  scope.fetch = async (input, options) => {
    const url = typeof input === "string" ? input : input?.url ?? input?.href;
    const file = files.get(url);
    if (!file || (options?.method ?? input?.method ?? "GET") !== "GET" || options?.signal) return send(input, options);
    const headers = new Headers(options?.headers ?? input?.headers);
    if (headers.get("range") === "bytes=0-0" && !headers.has("authorization")) {
      return new Response(null, { headers: { "content-length": String(file.bytes) } });
    }
    if (!headers.keys().next().done) return send(input, options);
    if (scope.onlyCachedModels) throw fault("Skipped uncached model download", "cancelled");

    // Consume an early transfer once. If its cache probe is still pending,
    // the normal request wins and prevents it from starting another GET.
    const early = file.early;
    delete file.early;
    if (early?.body) return respond(file, await early.body);

    // Each worker owns one file entry per URL. Share verified bytes, never a stream.
    const data = file.parts.length === 1 && !input?.signal
      ? await (file.pending ??= download(file).finally(() => { delete file.pending; }))
      : await download(file);
    return respond(file, data);
  };

  function respond(file, data) {
    const headers = { "content-length": String(file.bytes) };
    if (decodedBodies.has(data)) headers["x-tooldrawer-decoded"] = file.compact.decoded;
    return new Response(data, { headers });
  }

  // Only the dedicated worker uses this, during an explicit model load.
  // Never fetch ahead on a warm-up, cache hit, or inaccessible storage.
  // The runtime may set startTransfer.progress to the loader's callback.
  return startTransfer;
  function startTransfer(url) {
    const file = files.get(url);
    if (!file || file.parts.length < 2 || scope.onlyCachedModels || file.early) return;
    const early = file.early = {};
    (async () => {
      const cache = await scope.caches.open("transformers-cache");
      // Check keys without opening a second copy of a cached 92–326 MB response.
      if ((await cache.keys(url)).length || file.early !== early) return;
      early.body = download(file);
      await early.body;
    })().catch(() => { /* The consuming fetch handles transfer errors. */ });
    return () => {
      if (file.early !== early) return;
      delete file.early;
      early.body?.then(stream => stream.cancel()).catch(() => {});
    };
  }

  async function canStore() {
    try { return !!await scope.caches.open("transformers-cache"); }
    catch { return false; }
  }

  function single(bytes) {
    return new ReadableStream({
      start(stream) { stream.enqueue(bytes); stream.close(); },
    });
  }

  async function download(file) {
    const rebuilt = await fromCache?.(file.sha256, scope, undefined, stats);
    if (rebuilt) return single(rebuilt);
    // In restricted cards let the browser reuse the immutable mirror URL
    // within its own partition. Never use the HTTP cache for retries.
    const reuse = !file.tried && !await (storage ??= canStore());
    file.tried = true;
    if (file.compact) {
      const decoded = await expand(file, reuse);
      if (decoded) {
        const body = single(decoded);
        decodedBodies.add(body);
        return body;
      }
    }
    // Only switch hosts before handing the response to the model loader.
    // A failed or truncated stream must never be saved as a successful model.
    const targets = [file.object, file.source];
    if (file.gzip) targets.unshift(file.object + ".gz");
    return transfer(file, targets, reuse);
  }

  // Download, verify and decode a compact file in memory. Any failure returns
  // nothing and records why, and the caller downloads the original file.
  async function expand(file, reuse) {
    const compact = file.compact;
    if (typeof decode !== "function") {
      if (stats) stats.compact = decode || "off";
      return;
    }
    let stage = "download";
    try {
      const body = await transfer(compact, [compact.object], reuse);
      let data = new Uint8Array(compact.bytes), used = 0;
      if (body instanceof Uint8Array) data.set(body);
      else {
        const reader = body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          data.set(value, used);
          used += value.length;
          // Report download progress on the decoded scale. The loader's own
          // count of the decoded response continues from here.
          startTransfer.progress?.({
            status: "progress", file: file.name, loaded: Math.floor(used / compact.bytes * file.bytes * 0.95),
          });
        }
      }
      stage = "decode";
      let start = performance.now();
      const decoded = await decode(data);
      data = null;
      add("decode_ms", performance.now() - start);
      stage = "size";
      if (decoded.length !== file.bytes) throw new Error("Unexpected decoded model size");
      stage = "hash";
      start = performance.now();
      const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", decoded));
      add("verify_ms", performance.now() - start);
      if (Array.from(hash, b => b.toString(16).padStart(2, "0")).join("") !== compact.decoded) {
        throw new Error("Corrupt decoded model");
      }
      if (stats) stats.compact = "used";
      return decoded;
    } catch (error) {
      if (stats) {
        stats.compact = error?.name === "RangeError" || /memory|allocat/i.test(error?.message)
          ? "memory" : stage === "download" && /Corrupt/.test(error?.message) ? "hash" : stage;
      }
    }
  }

  // Why a host failed, as a FALLBACK_REASONS label (src/telemetry/fallback.js
  // mirrorReason gives the same answers). Reads only status, code and name.
  function hostFailure(error) {
    const status = Number.isInteger(error?.status) ? error.status : 0, code = error?.code;
    if (status >= 500) return "mirror_http_5xx";
    if (status >= 400) return "mirror_http_4xx";
    if (code === "hash_mismatch" || code === "size_mismatch" || code === "truncated") return code;
    if (code === "timeout" || error?.name === "AbortError" || error?.name === "TimeoutError") return "mirror_timeout";
    if (error?.name === "TypeError" || error?.name === "NetworkError") return "mirror_network";
    return "other";
  }

  async function transfer(file, targets, reuse) {
    for (const target of targets) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), inactivityMs);
      const start = performance.now();
      try {
        // Firefox can queue a retry behind a cancelled worker's HTTP cache write.
        // The model loader still stores verified weights in Cache Storage.
        const response = await Promise.resolve(send(target, {
          credentials: "omit",
          cache: reuse && target === targets[0] ? "force-cache" : "no-store",
          signal: controller.signal,
        }))
          .finally(() => add("download_ms", performance.now() - start));
        if (response.status !== 200 || !response.body) {
          throw fault("Model download failed with HTTP " + response.status, "fetch_failed", response.status);
        }
        clearTimeout(timeout);
        // Kokoro's voice loader can cache even a bad response. Verify small
        // files before returning them so a bad mirror can use the backup.
        return await checkedBody(response, file, target === file.object + ".gz");
      } catch (error) {
        controller.abort();
        if (target === targets[targets.length - 1]) throw error;
        if (stats) {
          stats.mirror_fallback = true;
          stats.fallback_reason ??= hostFailure(error);
        }
      } finally {
        clearTimeout(timeout);
      }
    }
  }
}
