// Serialized into dedicated workers. Keep the libraries' original Cache Storage
// keys, so switching hosts never invalidates previously downloaded models.
// Optional stats accumulate download_ms (network wait), verify_ms, transfer_kb
// and mirror_fallback across downloads. A host switch also sets
// stats.fallback_reason to why the first one happened (a FALLBACK_REASONS
// value). A file with a compact entry also sets stats.compact to "used" or the
// reason it fell back to the original file. A download that fails after every
// host is exhausted mid-stream sets stats.dropped to why. Set stats.backup to
// that reason before a later load to ask the pinned source first (host-choice.js).
// decode is the compact decoder, or a string naming why compact files are off.
export function installDelivery(lock, scope, stats, fromCache, decode) {
  let storage;
  const send = scope.fetch.bind(scope);
  const add = (key, value) => { if (stats) stats[key] = (stats[key] || 0) + value; };
  const inactivityMs = 12000;
  const stride = 4 * 1024 * 1024;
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
  for (const [model, { files: entries, revision, repo, npm, base, mirror }] of Object.entries(lock)) {
    // A runtime pinned to an npm version comes from jsDelivr at that version.
    // Model files come from their fixed base or Hugging Face revision.
    const root = npm ? "https://cdn.jsdelivr.net/npm/" + npm + "/"
      : base || "https://huggingface.co/" + (repo || "onnx-community/" + model) + "/resolve/";
    const mirrored = mirror !== false;
    for (const [name, file] of Object.entries(entries)) {
      const source = root + (npm || base ? "" : revision + "/") + name;
      const key = npm || base ? source : root + "main/" + name;
      const object = "https://models.tooldrawer.app/v1/" + file.sha256 + ".bin";
      const compact = mirrored && file.compact ? {
        ...file.compact, name, object: "https://models.tooldrawer.app/v1/" + file.compact.sha256 + ".bin", mirrored: true,
      } : undefined;
      const entry = { ...file, name, source, object, compact, mirrored };
      files.set(key, entry);
      // Loaders that pin the revision request, and cache, the source URL.
      files.set(source, entry);
    }
  }

  const hasGzipHeader = headers => {
    const v = headers?.get?.("content-encoding");
    if (!v) return false;
    return String(v).split(",").some(p => {
      const t = p.trim().toLowerCase();
      return t === "gzip" || t === "x-gzip";
    });
  };
  const isGzipMagic = bytes => Boolean(bytes && bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b);
  const isDecompressErr = error => {
    for (const e of [error, error?.cause]) {
      if (!e) continue;
      const c = typeof e.code === "string" ? e.code : "";
      if (c === "decompress_failed" || c === "Z_DATA_ERROR" || c === "Z_BUF_ERROR" || c === "Z_NEED_DICT") return true;
      if (/decompress|gzip|inflate|zlib|incorrect header check|invalid block type|invalid distance|invalid stored block|unexpected end of file|corrupt.*gzip/i.test(String(e.message ?? ""))) return true;
    }
    return false;
  };
  const noteTransfer = (bytes, measured, compressed, encoding) => {
    const kb = bytes / 1024;
    add("transfer_kb", kb);
    const t = startTransfer.transfer;
    if (measured) t.measured_kb += kb;
    else t.estimated_kb += kb;
    if (compressed) t.compressed = true;
    if (encoding) t.encoding = encoding;
  };

  // A cancelled request rejects with the caller's reason, never a fallback.
  const stopped = signal => signal?.aborted ? signal.reason ?? fault("Model download cancelled", "cancelled") : null;
  const abortable = (promise, signal) => !signal ? promise : new Promise((resolve, reject) => {
    const stop = () => reject(stopped(signal));
    if (signal.aborted) return stop();
    signal.addEventListener("abort", stop, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });

  // Why a host failed, as a FALLBACK_REASONS label (src/telemetry/fallback.js
  // mirrorReason gives the same answers). Reads only status, code and name.
  function hostFailure(error) {
    const status = Number.isInteger(error?.status) ? error.status : 0, code = error?.code;
    if (status >= 500) return "mirror_http_5xx";
    if (status >= 400) return "mirror_http_4xx";
    if (code === "hash_mismatch" || code === "size_mismatch" || code === "truncated" || code === "decompress_failed") return code;
    if (isDecompressErr(error)) return "decompress_failed";
    if (code === "timeout" || error?.name === "AbortError" || error?.name === "TimeoutError") return "mirror_timeout";
    if (error?.name === "TypeError" || error?.name === "NetworkError") return "mirror_network";
    return "other";
  }

  // The failure worth reporting when every host fails: bad bytes outrank
  // a network or HTTP error. Ties keep the latest.
  function severity(error) {
    if (isDecompressErr(error)) return 2;
    return ({ hash_mismatch: 4, size_mismatch: 3, decompress_failed: 2, truncated: 1 })[error?.code] || 0;
  }

  // Open one verified block reader for `response` starting at `startIndex` (byte
  // offset `startIndex * stride`). Handles HTTP Content-Encoding: gzip, stripped
  // raw .gz bytes (via DecompressionStream), raw identity streams without
  // overclaiming gzip, and bounded prefix skipping when a host ignores Range.
  function checkedBody(response, file, requestedGzip, startIndex, skipBytes, controller, signal, cancelListener) {
    if (file.parts.length !== Math.ceil(file.bytes / stride)) throw fault("Incomplete model download", "truncated");
    const gzipHeader = hasGzipHeader(response.headers);
    const clRaw = response.headers?.get?.("content-length");
    const contentLength = clRaw !== null && clRaw !== undefined && /^\d+$/.test(String(clRaw).trim()) ? Number(clRaw) : null;
    const rawReader = response.body.getReader();

    let reader = rawReader;
    let unpacking = gzipHeader;
    let ratio = 1;
    let measured = true;
    let rawCounted = false;
    let encoding = gzipHeader ? "gzip" : "identity";
    let inspected = !requestedGzip || gzipHeader;
    let toSkip = skipBytes;

    if (gzipHeader) {
      if (contentLength !== null && contentLength > 0 && contentLength < file.bytes) {
        ratio = contentLength / file.bytes;
        measured = true;
      } else if (file.gzip && file.bytes) {
        ratio = file.gzip / file.bytes;
        measured = false;
      }
    }

    let received = startIndex * stride, last = -Infinity;
    let chunk = null, remaining = file.bytes - startIndex * stride, index = startIndex;
    let closed = false;

    const cleanup = reason => {
      if (closed) return;
      closed = true;
      signal?.removeEventListener("abort", cancelListener);
      const p1 = reader.cancel(reason).catch(() => {});
      const p2 = reader !== rawReader ? rawReader.cancel(reason).catch(() => {}) : Promise.resolve();
      controller.abort();
      return Promise.all([p1, p2]);
    };

    async function timedRead(r, isGzipStream) {
      let timeout;
      const start = performance.now();
      try {
        // The raw gzip pump already times its network reads. Inflating a
        // partial header can take several of them before producing output.
        if (r !== rawReader) return await r.read();
        const idle = new Promise((_, reject) => {
          timeout = setTimeout(() => reject(fault("Model download timed out", "timeout")), inactivityMs);
        });
        // Only actual bytes reset the idle deadline.
        for (;;) {
          const result = await Promise.race([r.read(), idle]);
          if (result.done || result.value?.length) return result;
        }
      } catch (error) {
        if (stopped(signal)) throw stopped(signal);
        if (isGzipStream && isDecompressErr(error)) {
          throw fault("Corrupt compressed model download", "decompress_failed");
        }
        throw error;
      } finally {
        if (r === rawReader) add("download_ms", performance.now() - start);
        clearTimeout(timeout);
      }
    }

    async function ensureInspected() {
      if (inspected) return;
      inspected = true;
      // Requested .bin.gz without Content-Encoding: gzip. Peek the first chunk
      // to distinguish stripped-header raw .gz bytes (0x1f 0x8b) from a server
      // that served uncompressed raw bytes. Never assume gzip from metadata.
      let first = null;
      for (;;) {
        const res = await timedRead(rawReader, false);
        if (res.done) break;
        if (!first) first = res.value;
        else {
          const merged = new Uint8Array(first.length + res.value.length);
          merged.set(first, 0);
          merged.set(res.value, first.length);
          first = merged;
        }
        if (first.length >= 2 || first[0] !== 0x1f) break;
      }
      if (!first) return; // Empty stream -> readBlock sees done and throws truncated.
      if (isGzipMagic(first) && typeof DecompressionStream === "function") {
        // Measure exact raw compressed wire bytes as they feed DecompressionStream.
        rawCounted = true;
        unpacking = true;
        encoding = "gzip-raw";
        noteTransfer(first.length, true, true, encoding);
        let emittedFirst = false;
        const wireStream = new ReadableStream({
          async pull(stream) {
            if (!emittedFirst) {
              emittedFirst = true;
              stream.enqueue(first);
              return;
            }
            const res = await timedRead(rawReader, false);
            if (res.done) { stream.close(); return; }
            noteTransfer(res.value.length, true, true, encoding);
            stream.enqueue(res.value);
          },
          cancel(reason) { return rawReader.cancel(reason); },
        }, { highWaterMark: 0 });
        reader = wireStream.pipeThrough(new DecompressionStream("gzip")).getReader();
      } else {
        // Server served raw bytes without Content-Encoding: gzip. Count 1:1.
        unpacking = false;
        ratio = 1;
        measured = true;
        encoding = "identity";
        noteTransfer(first.length, true, false, encoding);
        if (toSkip > 0) {
          if (first.length <= toSkip) {
            toSkip -= first.length;
          } else {
            chunk = first.subarray(toSkip);
            toSkip = 0;
            reportBytes(chunk.length);
          }
        } else {
          if (first.length > remaining) throw fault("Unexpected model download size: size mismatch", "size_mismatch");
          chunk = first;
          reportBytes(first.length);
        }
      }
    }

    function reportBytes(len, complete = false) {
      received += len;
      if (file.bytes >= 1e6 && startTransfer.onBytes) {
        const now = performance.now();
        if (complete || (received < file.bytes && now - last >= 90)) {
          last = now;
          startTransfer.onBytes(file.name, received, file.bytes, unpacking);
        }
      }
    }

    async function readChunk() {
      await ensureInspected();
      if (chunk) {
        const value = chunk;
        chunk = null;
        return { done: false, value };
      }
      for (;;) {
        const result = await timedRead(reader, unpacking);
        if (result.done) return result;
        const value = result.value;
        if (!value?.length) continue;
        if (!rawCounted) noteTransfer(value.length * ratio, measured, unpacking, encoding);
        if (toSkip > 0) {
          if (value.length <= toSkip) {
            toSkip -= value.length;
            continue;
          }
          const slice = value.subarray(toSkip);
          toSkip = 0;
          reportBytes(slice.length);
          return { done: false, value: slice };
        }
        reportBytes(value.length);
        return { done: false, value };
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
        signal?.removeEventListener("abort", cancelListener);
        // The meter switches to "Preparing model" at 100%. Wait for the
        // last verified block and EOF, since either can still force a retry.
        reportBytes(0, true);
      }
      return block;
    }

    return {
      readBlock,
      cancel: cleanup,
      get remaining() { return remaining; },
      get index() { return index; },
    };
  }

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
        if (signal?.aborted) {
          early.abort?.abort(signal.reason);
          early.body.then(body => body.cancel?.()).catch(() => {});
        }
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
  startTransfer.transfer = { measured_kb: 0, estimated_kb: 0, compressed: false, encoding: "identity" };
  return startTransfer;
  function startTransfer(url) {
    const file = files.get(url);
    if (!file || file.parts.length < 2 || scope.onlyCachedModels || file.early) return;
    const early = file.early = { abort: new AbortController() };
    (async () => {
      const cache = await scope.caches.open("transformers-cache");
      // Check keys without opening a second copy of a cached 92–326 MB response.
      if ((await cache.keys(url)).length || file.early !== early) return;
      early.body = download(file, early.abort.signal);
      await early.body;
    })().catch(() => { /* The consuming fetch handles transfer errors. */ });
    return () => {
      if (file.early !== early) return;
      delete file.early;
      early.abort.abort();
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
    if (stopped(signal)) throw stopped(signal);
    file.tried = true;
    if (file.compact) {
      const decoded = await expand(file, reuse, signal);
      if (decoded) {
        decodedBodies.add(decoded);
        return decoded;
      }
      if (stopped(signal)) throw stopped(signal);
    }
    const targets = [];
    if (file.mirrored !== false) {
      if (file.gzip) targets.push(file.object + ".gz");
      targets.push(file.object);
    }
    if (backup && targets.length) {
      // Earlier loads lost our copy halfway. Ask the pinned source first.
      targets.unshift(file.source);
      stats.mirror_fallback = true;
      stats.fallback_reason ??= backup;
    } else if (file.source) {
      targets.push(file.source);
    }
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

  // Open one target starting at block `startIndex` (byte offset `startIndex * stride`).
  async function openTarget(file, target, cached, signal, retryable, startIndex = 0) {
    const offset = startIndex * stride;
    const controller = new AbortController();
    let timedOut = false;
    const timeout = setTimeout(() => { timedOut = true; controller.abort(); }, inactivityMs);
    // The caller's signal also ends the body once it is handed over.
    const cancel = () => controller.abort(signal.reason);
    signal?.addEventListener("abort", cancel, { once: true });
    const start = performance.now();
    try {
      let response;
      try {
        const init = {
          credentials: "omit",
          cache: cached ? "force-cache" : "no-store",
          signal: controller.signal,
        };
        if (offset > 0) init.headers = { Range: "bytes=" + offset + "-" };
        response = await Promise.resolve(send(target, init))
          .finally(() => add("download_ms", performance.now() - start));
      } catch (error) {
        if (stopped(signal)) throw error;
        retryable();
        throw timedOut ? fault("Model download timed out", "timeout") : error;
      }
      const okStatus = offset > 0 ? (response.status === 206 || response.status === 200) : response.status === 200;
      if (!okStatus || !response.body) {
        if (response.status >= 500) retryable();
        throw fault("Model download failed with HTTP " + response.status, "fetch_failed", response.status);
      }
      let skipBytes = 0;
      if (offset > 0) {
        if (response.status === 206) {
          const cr = response.headers?.get?.("content-range") || "";
          const m = /^bytes (\d+)-(\d+)\/(\d+|\*)$/.exec(cr);
          if (!m || Number(m[1]) !== offset || (m[3] !== "*" && Number(m[3]) !== file.bytes)) {
            throw fault("Unexpected partial model download size: size mismatch", "size_mismatch");
          }
        } else {
          // Server ignored Range and sent HTTP 200 from byte 0: skip prefix in bounded chunks.
          skipBytes = offset;
        }
      }
      clearTimeout(timeout);
      const requestedGzip = target === file.object + ".gz";
      return checkedBody(response, file, requestedGzip, startIndex, skipBytes, controller, signal, cancel);
    } catch (error) {
      controller.abort();
      signal?.removeEventListener("abort", cancel);
      throw error;
    } finally {
      clearTimeout(timeout);
    }
  }

  // Open a target list starting at `fromIdx` (and block `startIndex`), retrying
  // the last host once after 500 ms on retryable errors.
  async function connectAt(file, targets, fromIdx, reuse, signal, retryLast, startIndex, initialFailure) {
    let worst = initialFailure, failure = initialFailure;
    for (let i = fromIdx; i < targets.length; i++) {
      const target = targets[i], last = i === targets.length - 1;
      // R2 / HTTP servers cannot Range-resume a gzip object mid-stream.
      if (startIndex > 0 && target === file.object + ".gz") continue;
      for (let attempt = 0; ; attempt++) {
        let retry = false;
        try {
          const br = await openTarget(file, target, reuse && i === 0 && !attempt && startIndex === 0, signal, () => { retry = true; }, startIndex);
          // For single-block files, or when recovering mid-stream / on fallback,
          // verify the target block before adopting this host.
          if (file.parts.length === 1 || startIndex > 0 || i > fromIdx || initialFailure) {
            try {
              const block = await br.readBlock();
              return { idx: i, br, firstBlock: block };
            } catch (error) {
              await br.cancel(error);
              throw error;
            }
          }
          return { idx: i, br, firstBlock: null };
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
    throw worst ?? fault("Model download failed", "fetch_failed");
  }

  // Each host gets 12 s for its headers. Four attempts (gzip, original,
  // source and one retry) stay inside the engine's 60 s stall limit.
  async function transfer(file, targets, reuse, caller, retryLast = true) {
    const initial = await connectAt(file, targets, 0, reuse, caller, retryLast, 0, null);
    if (file.parts.length === 1) return initial.firstBlock;

    // Cancelling the response can finish a pending read as EOF, or arrive
    // while connectAt is still opening a replacement. Stop both paths.
    const body = new AbortController();
    const abort = () => body.abort(caller.reason);
    if (caller?.aborted) abort();
    else caller?.addEventListener("abort", abort, { once: true });
    const detach = () => caller?.removeEventListener("abort", abort);
    const signal = body.signal;
    let active = initial.br;
    let activeIdx = initial.idx;
    let pendingBlock = initial.firstBlock;
    let nextIndex = 0;

    async function nextBlock() {
      if (pendingBlock) {
        const block = pendingBlock;
        pendingBlock = null;
        return block;
      }
      try {
        return await active.readBlock();
      } catch (error) {
        await active.cancel(error);
        if (signal.aborted) throw signal.reason;
        const hasFallback = targets.slice(activeIdx + 1).some(t => nextIndex === 0 || t !== file.object + ".gz");
        if (!hasFallback) throw error;
        if (stats) {
          stats.mirror_fallback = true;
          stats.fallback_reason ??= hostFailure(error);
        }
        const recovered = await connectAt(file, targets, activeIdx + 1, false, signal, retryLast, nextIndex, error);
        active = recovered.br;
        activeIdx = recovered.idx;
        return recovered.firstBlock;
      }
    }

    return new ReadableStream({
      async pull(stream) {
        try {
          const block = await nextBlock();
          if (signal.aborted) throw signal.reason;
          nextIndex++;
          if (block.length) stream.enqueue(block);
          if (!active.remaining) {
            detach();
            stream.close();
          }
        } catch (error) {
          detach();
          if (stats && !signal.aborted) stats.dropped = hostFailure(error);
          throw error;
        }
      },
      cancel(reason) {
        detach();
        body.abort();
        return active.cancel(reason);
      },
    }, { highWaterMark: 0 });
  }
}
