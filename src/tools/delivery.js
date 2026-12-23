// Serialized into dedicated workers. Keep the libraries' original Cache Storage
// keys, so switching hosts never invalidates previously downloaded models.
// Optional stats accumulate download_ms (network wait), verify_ms, transfer_kb
// and mirror_fallback across downloads. A host switch also sets
// stats.fallback_reason to why the first one happened (a FALLBACK_REASONS
// value). A file with a compact entry also sets stats.compact to "used" or the
// reason it fell back to the original file. A download that fails after its
// stream was handed over sets stats.dropped to why. Set stats.backup to that
// reason before a later load to ask the pinned source first for the original
// file (host-choice.js).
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
  for (const [model, { files: entries, revision, repo, base, npm }] of Object.entries(lock)) {
    if (base) continue; // Tesseract manages its own language files.
    // A runtime pinned to an npm version comes from jsDelivr at that version.
    // Model files come from their Hugging Face revision.
    const root = npm ? "https://cdn.jsdelivr.net/npm/" + npm + "/"
      : "https://huggingface.co/" + (repo || "onnx-community/" + model) + "/resolve/";
    for (const [name, file] of Object.entries(entries)) {
      const source = root + (npm ? "" : revision + "/") + name;
      const key = npm ? source : root + "main/" + name;
      const object = "https://models.tooldrawer.app/v1/" + file.sha256 + ".bin";
      const compact = file.compact && {
        ...file.compact, name, object: "https://models.tooldrawer.app/v1/" + file.compact.sha256 + ".bin",
      };
      const entry = { ...file, name, source, object, compact };
      files.set(key, entry);
      // Loaders that pin the revision request, and cache, the source URL.
      files.set(source, entry);
    }
  }

  // HTTP decoding precedes these checks. Validate the original 4 MiB checksums as bytes
  // arrive, bounding memory and preserving progress on large, slow downloads.
  function checkedBody(response, file, compressed, dropped) {
    const stride = 4 * 1024 * 1024;
    if (file.parts.length !== Math.ceil(file.bytes / stride)) throw fault("Incomplete model download", "truncated");
    const reader = response.body.getReader();
    // Count the body before verification batches it into 4 MiB blocks.
    // With HTTP compression fetch exposes expanded bytes only.
    let received = 0, last = -Infinity;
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
        if (result.value && file.bytes >= 1e6 && startTransfer.onBytes) {
          received += result.value.byteLength;
          const now = performance.now();
          if (received <= file.bytes && (received === file.bytes || now - last >= 90)) {
            last = now;
            startTransfer.onBytes(file.name, received, file.bytes, compressed);
          }
        }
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
        const block = await readBlock().catch(error => { dropped(error); fail(error); });
        if (block.length) stream.enqueue(block);
        if (!remaining) stream.close();
      },
      cancel(reason) { return reader.cancel(reason); },
    }, { highWaterMark: 0 });
  }

  // A cancelled request rejects with the caller's reason, never a fallback.
  const stopped = signal => signal?.aborted ? signal.reason ?? fault("Model download cancelled", "cancelled") : null;
  const abortable = (promise, signal) => !signal ? promise : new Promise((resolve, reject) => {
    const stop = () => reject(stopped(signal));
    if (signal.aborted) return stop();
    signal.addEventListener("abort", stop, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });

  // Every request for a manifest URL gets verified bytes or fails. None
  // reaches the network unverified, whatever its method, headers or signal.
  scope.fetch = async (input, options) => {
    const url = typeof input === "string" ? input : input?.url ?? input?.href;
    const file = files.get(url);
    if (!file) return send(input, options);
    const method = String(options?.method ?? input?.method ?? "GET").toUpperCase();
    const range = new Headers(options?.headers ?? input?.headers).get("range");
    // Size probes. Credentials or other headers cannot change pinned bytes.
    if (method === "HEAD" || (method === "GET" && range === "bytes=0-0")) {
      return new Response(null, { headers: { "content-length": String(file.bytes) } });
    }
    if (method !== "GET" || range) throw fault("Unsupported model download request", "not_supported");
    const signal = options?.signal ?? input?.signal ?? undefined;
    if (stopped(signal)) throw stopped(signal);
    if (scope.onlyCachedModels) throw fault("Skipped uncached model download", "cancelled");
    // Without Web Crypto no block can be checked. Refuse rather than load unverified bytes.
    if (typeof crypto === "undefined" || !crypto.subtle) {
      throw fault("Model download cannot be verified without Web Crypto", "not_supported");
    }

    // Consume an early transfer once. If its cache probe is still pending,
    // the normal request wins and prevents it from starting another GET.
    const early = file.early;
    delete file.early;
    if (early?.body) {
      try {
        return respond(file, await abortable(early.body, signal));
      } catch (error) {
        if (signal?.aborted) early.body.then(body => body.cancel?.()).catch(() => {});
        throw error;
      }
    }

    // Each worker owns one file entry per URL. Callers share verified bytes,
    // never a stream: respond gives each one its own body. A caller's signal
    // ends only its own wait for a shared download.
    if (file.parts.length === 1) {
      const data = await abortable(file.pending ??= download(file).finally(() => { delete file.pending; }), signal);
      if (data instanceof Uint8Array) return respond(file, data);
    }
    return respond(file, await download(file, signal));
  };

  function respond(file, data) {
    const headers = { "content-length": String(file.bytes) };
    if (decodedBodies.has(data)) headers["x-tooldrawer-decoded"] = file.compact.decoded;
    // Response copies small verified bytes for each caller. Large rebuilt or
    // decoded bytes go out without a copy, in a stream of their own.
    return new Response(data instanceof Uint8Array && file.parts.length > 1 ? single(data) : data, { headers });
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
      early.body?.then(body => body.cancel?.()).catch(() => {});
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

  async function download(file, signal) {
    const rebuilt = await fromCache?.(file.sha256, scope, signal, stats);
    if (rebuilt) return rebuilt;
    if (stopped(signal)) throw stopped(signal);
    // In restricted cards let the browser reuse the immutable mirror URL
    // within its own partition. Never use the HTTP cache for retries.
    const backup = stats?.backup;
    const reuse = !file.tried && !backup && !await (storage ??= canStore());
    file.tried = true;
    if (file.compact) {
      const decoded = await expand(file, reuse, signal);
      if (decoded) {
        decodedBodies.add(decoded);
        return decoded;
      }
      if (stopped(signal)) throw stopped(signal);
    }
    // Only switch hosts before handing the response to the model loader.
    // A failed or truncated stream must never be saved as a successful model.
    const targets = [file.object];
    if (file.gzip) targets.unshift(file.object + ".gz");
    if (backup) {
      // Earlier loads lost our copy halfway. Ask the pinned source first.
      targets.unshift(file.source);
      stats.mirror_fallback = true;
      stats.fallback_reason ??= backup;
    } else targets.push(file.source);
    return transfer(file, targets, reuse, signal);
  }

  // Download, verify and decode a compact file in memory. Any failure returns
  // nothing and records why, and the caller downloads the original file.
  async function expand(file, reuse, signal) {
    const compact = file.compact;
    if (typeof decode !== "function") {
      if (stats) stats.compact = decode || "off";
      return;
    }
    let stage = "download";
    try {
      // No retry here: the original file is the compact file's fallback.
      const body = await transfer(compact, [compact.object], reuse, signal, false);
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

  // The failure worth reporting when every host fails: bad bytes outrank
  // a network or HTTP error. Ties keep the latest.
  function severity(error) {
    return ({ hash_mismatch: 3, size_mismatch: 2, truncated: 1 })[error?.code] || 0;
  }

  // Each host gets 12 s for its headers. Four attempts (gzip, original,
  // source and one retry) stay inside the engine's 60 s stall limit.
  async function transfer(file, targets, reuse, signal, retryLast = true) {
    let worst, failure;
    for (let i = 0; i < targets.length; i++) {
      const target = targets[i], last = i === targets.length - 1;
      for (let attempt = 0; ; attempt++) {
        let retry = false;
        try {
          return await attemptTarget(file, target, reuse && i === 0 && !attempt, signal, () => { retry = true; });
        } catch (error) {
          if (stopped(signal)) throw stopped(signal);
          failure = error;
          if (!worst || severity(error) >= severity(worst)) worst = error;
          // The last host may have failed briefly. Try it once more, then give up.
          if (!last || !retryLast || !retry || attempt) break;
          await new Promise(resolve => setTimeout(resolve, 500));
          if (stopped(signal)) throw stopped(signal);
        }
      }
      if (last) throw worst;
      if (stats) {
        stats.mirror_fallback = true;
        stats.fallback_reason ??= hostFailure(failure);
      }
    }
  }

  async function attemptTarget(file, target, cached, signal, retryable) {
    const controller = new AbortController();
    let timedOut = false;
    const timeout = setTimeout(() => { timedOut = true; controller.abort(); }, inactivityMs);
    // The caller's signal also ends the body once it is handed over.
    const cancel = () => controller.abort(signal.reason);
    signal?.addEventListener("abort", cancel, { once: true });
    const start = performance.now();
    try {
      // Firefox can queue a retry behind a cancelled worker's HTTP cache write.
      // The model loader still stores verified weights in Cache Storage.
      let response;
      try {
        response = await Promise.resolve(send(target, {
          credentials: "omit",
          cache: cached ? "force-cache" : "no-store",
          signal: controller.signal,
        }))
          .finally(() => add("download_ms", performance.now() - start));
      } catch (error) {
        if (stopped(signal)) throw error;
        retryable();
        throw timedOut ? fault("Model download timed out", "timeout") : error;
      }
      if (response.status !== 200 || !response.body) {
        if (response.status >= 500) retryable();
        throw fault("Model download failed with HTTP " + response.status, "fetch_failed", response.status);
      }
      clearTimeout(timeout);
      // Kokoro's voice loader can cache even a bad response. Verify small
      // files before returning them so a bad mirror can use the backup.
      return await checkedBody(response, file, target === file.object + ".gz", error => {
        if (stats && !stopped(signal)) stats.dropped = hostFailure(error);
      });
    } catch (error) {
      controller.abort();
      signal?.removeEventListener("abort", cancel);
      throw error;
    } finally {
      clearTimeout(timeout);
    }
  }
}
