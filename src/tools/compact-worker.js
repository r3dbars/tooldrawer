import { realUpscale, tilePlan, webUpscaler } from "./real-upscale.js";
import { cachedModel } from "./cached-model.js";
import { downloadPinned } from "./pinned-download.js";
import { upscaleTiles } from "./upscale-tiles.js";

// The Upscaler model. The package pins the same file in
// packages/tooldrawer/src/core/origin-models.json; a test compares the two.
// `backup` is a second public copy of those bytes (same SHA-256), pinned at a
// commit, not a moving branch. Chat panels try it when the Hugging Face host
// stalls, errors or fails the check. The CLI still uses the origin pin alone.
export const UPSCALE_MODEL = {
  url: "https://huggingface.co/onnxmodelzoo/super-resolution-10/resolve/395472c4b6b92f788357237983d83fd913cfe7e3/super-resolution-10.onnx",
  backup: "https://media.githubusercontent.com/media/onnx/models/4c46cd00fbdb7cd30b6c1c17ab54f2e1f4f7b177/validated/vision/super_resolution/sub_pixel_cnn_2016/model/super-resolution-10.onnx",
  bytes: 240078,
  integrity: "sha256-hfNv+IzFBKJK9eBgIUi8VqiqCaWOyowNonVvPoGGA14=",
};

// The pinned file fixes its photo at 224 square, though its convolutions take
// any size. This copy takes width by height instead. The size sits in eight
// places, at offsets that hold for exactly the file whose hash is pinned above.
export function resizeUpscaler(graph, width, height) {
  const sized = graph.slice(), view = new DataView(sized.buffer);
  const big = [width * 3, height * 3];
  // The declared input and output sizes: two-byte protobuf numbers.
  for (const [at, size] of [[239757, height], [239762, width], [240067, big[1]], [240072, big[0]]]) {
    sized[at] = (size & 127) | 128;
    sized[at + 1] = size >> 7;
  }
  // The two Reshape targets: the low half of 64-bit integers.
  for (const [at, size] of [[682, height], [690, width], [817, big[1]], [825, big[0]]]) view.setUint32(at, size, true);
  return sized;
}

// The worker program for upscale. `threads` applies on an isolated page only.
export function compactScript(threads = 1) {
  if (typeof __SITE_BUILD__ !== "undefined") {
    return `(${compactWorker.toString()})(${JSON.stringify(webUpscaler)}, ${cachedModel.toString()}, (...job) => (${realUpscale.toString()})(...job, ${tilePlan.toString()}), ${threads}, undefined, ${downloadPinned.toString()});`;
  }
  return `(${compactWorker.toString()})(${JSON.stringify(UPSCALE_MODEL)}, ${cachedModel.toString()}, ${upscaleTiles.toString()}, ${threads}, ${resizeUpscaler.toString()});`;
}

// Serialized into a fresh worker by infer(). No file or document data goes in a URL.
// The worker keeps its session for later jobs of its tool. A prepare message,
// or a cached one, loads only weights already in Cache Storage.
// loadCached is cachedModel, enlargeTiles is upscaleTiles and resize is
// resizeUpscaler, passed in because a serialized function cannot import them.
// downloadCopy is downloadPinned, for the website's model.
export function compactWorker(model, loadCached, enlargeTiles, threads = 1, resize, downloadCopy) {
  // Whether the model came over the network and why it left our server, for
  // load telemetry.
  let loaded, fetched = false, switched;
  self.onmessage = async ({ data }) => {
    if (!data) return;
    const { type, input, prepare, preload, cached } = data, savedOnly = prepare || cached;
    const tell = (status, fraction, singlePassUnits) => self.postMessage({ status, fraction, singlePassUnits });
    // Where a failure happened, for telemetry. ERROR_STAGES values only.
    let stage = "model_fetch";
    try {
      if (type !== "upscale") throw Error("Unsupported model request.");
      const transfer = (received, total, more) => self.postMessage({ status: "Loading model…", transfer: { received, total, ...more } });
      async function readRuntime(response, total, progress) {
        if (!response.ok) throw Error("Download failed. Try again.");
        if (!response.body) return new Uint8Array(await response.arrayBuffer());
        const reader = response.body.getReader();
        const bytes = new Uint8Array(total);
        let received = 0, last = -Infinity;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          progress();
          bytes.set(value, received);
          received += value.byteLength;
          const now = performance.now();
          if (now - last >= 90 || received === total) {
            last = now;
            transfer(received, total, { runtime: true, unpacking: true });
          }
        }
        if (received !== total) throw Error("Incomplete download. Try again.");
        return bytes;
      }
      // Count only time without progress. Abort stalled fetches before trying another copy.
      // A module import cannot be aborted, so use only the winning promise's result.
      function limited(work, ms = 12000) {
        const stop = new AbortController();
        let timer, closed = false;
        return new Promise((resolve, reject) => {
          const progress = (done) => {
            clearTimeout(timer);
            if (!closed && !done) timer = setTimeout(() => {
              const error = Object.assign(Error("Model download timed out"), { code: "timeout" });
              reject(error);
              stop.abort(error);
            }, ms);
          };
          progress();
          work(progress, stop.signal).then(resolve, reject);
        }).finally(() => { closed = true; clearTimeout(timer); });
      }
      async function download() {
        if (savedOnly) throw Object.assign(Error("Not cached"), { code: "cancelled" });
        fetched = true;
        if (downloadCopy)
          return downloadCopy(model, (received, unpacking) => transfer(received, model.bytes, { unpacking }), reason => { switched = reason; });
        const fault = (message, code, status) => Object.assign(Error(message), { code, status });
        const damage = e => ({ hash_mismatch: 4, size_mismatch: 3, truncated: 1 })[e?.code] || 0;
        const reasonOf = e => e.status >= 500 ? "mirror_http_5xx" : e.status >= 400 ? "mirror_http_4xx"
          : damage(e) ? e.code
          : e.code === "timeout" || e.name === "AbortError" || e.name === "TimeoutError" ? "mirror_timeout"
          : e.name === "TypeError" || e.name === "NetworkError" ? "mirror_network" : "other";
        async function from(host, again) {
          // With `integrity` the answer comes only once all 240 KB are here, so wait longer.
          const response = await limited((_, signal) => fetch(host, {
            credentials: "omit", cache: again ? "no-store" : "default", integrity: model.integrity, signal,
          }), 30000).catch(e => e);
          if (response.ok) {
            const bytes = new Uint8Array(await response.arrayBuffer());
            if (bytes.length !== model.bytes) {
              throw fault("Model download size mismatch", bytes.length < model.bytes ? "truncated" : "size_mismatch");
            }
            if (globalThis.crypto?.subtle) {
              const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
              if ("sha256-" + btoa(String.fromCharCode(...hash)) !== model.integrity) {
                throw fault("Model download failed verification.", "hash_mismatch");
              }
            }
            return bytes;
          }
          if (/integrity/i.test(String(response?.message ?? "") + " " + String(response?.cause?.message ?? ""))) {
            throw fault("Model download failed verification.", "hash_mismatch");
          }
          throw response.status ? fault("Model download failed with HTTP " + response.status, undefined, response.status) : response;
        }
        const hosts = [model.url, model.backup].filter(Boolean);
        const total = hosts.length;
        let worst;
        for (let i = 0; i <= total; i++) {
          const retryLast = i === total;
          if (retryLast) {
            // The last host may have failed briefly. Bad bytes or a 404 will not change.
            if (!worst || damage(worst.last) || worst.last.status < 500) break;
            await new Promise(resolve => setTimeout(resolve, 500));
          }
          try {
            return await from(hosts[retryLast ? total - 1 : i], retryLast);
          } catch (e) {
            if (!switched && total > 1 && i === 0) switched = reasonOf(e);
            worst = { error: worst && damage(e) < damage(worst.error) ? worst.error : e, last: e };
          }
        }
        throw worst.error;
      }
      async function load() {
        const file = "onnxruntime-web@1.23.2/dist/";
        const backup = "https://fastly.jsdelivr.net/npm/" + file;
        let base, ort, local;
        async function runtime(from) {
          ort = await limited(async () => await import(from + "ort.wasm.min.mjs"));
          base = from;
          ort.env.wasm.wasmPaths = base;
          // Four threads enlarge a photo 3.5 times faster, to the same pixels.
          ort.env.wasm.numThreads = self.crossOriginIsolated ? threads : 1;
        }
        // Take the module and its WASM from the same backup host.
        await runtime("https://cdn.jsdelivr.net/npm/" + file).catch(() => runtime(backup));
        // A saved copy that fails its size or SHA-256 check is deleted and downloaded again.
        const graph = await loadCached(model.url, model.integrity, model.bytes, undefined, download, "tooldrawer-compact-v1",
          ({ kind, stage, err }) => { if (kind === "error") self.postMessage({ recovered: { stage, name: err.name, code: err.code } }); });
        async function withBackup(start) {
          try { return await start(); } catch (e) {
            if (e.code !== "timeout") throw e;
            stage = "model_fetch";
            if (base === backup) throw e;
            await runtime(backup);
            return start();
          }
        }
        if (model.runtimeBytes && !savedOnly) {
          const bytes = await withBackup(() => limited(async (progress, signal) => {
            const response = await fetch(base + "ort-wasm-simd-threaded.wasm", { signal });
            return readRuntime(response, model.runtimeBytes, progress);
          }));
          // Not wasmBinary: with threads, this runtime version then looks for its
          // file beside a blob: module and stops with "Invalid URL".
          local = URL.createObjectURL(new Blob([bytes], { type: "application/wasm" }));
          ort.env.wasm.wasmPaths = { mjs: base + "ort-wasm-simd-threaded.mjs", wasm: local };
          tell("Preparing model…");
        }
        stage = "model_session";
        const create = (bytes) => ort.InferenceSession.create(bytes, { executionProviders: ["wasm"] });
        // In a chat the runtime reads its own module and WASM. Only observe fetch
        // during startup in this worker, and stop timing as soon as the bytes arrive.
        const ask = self.fetch;
        const start = () => limited(async (progress, signal) => {
          // The library retries an aborted stream with synchronous XHR, which
          // blocks the whole worker. Leave its fetch alone and discard a late session.
          self.fetch = async (...request) => {
            const response = await ask(...request);
            progress();
            return !response.body ? response : new Response(response.body.pipeThrough(new TransformStream({
              transform(bytes, out) { progress(); out.enqueue(bytes); },
              flush() { progress(true); },
            })), response);
          };
          const session = await create(graph);
          if (signal.aborted) await session.release();
          return session;
        }).finally(() => { self.fetch = ask; });
        const session = model.runtimeBytes && local
          ? await create(graph).finally(() => URL.revokeObjectURL(local))
          : await withBackup(start);
        stage = "model_fetch";
        return { ort, session, graph, create, size: "" };
      }
      // A session for tiles of one size, a few milliseconds to make. The last
      // one stays for the next photo of the same size.
      async function sessionFor(width, height) {
        const size = width + "x" + height;
        if (ready.size !== size) {
          stage = "model_session";
          const session = await ready.create(resize(ready.graph, width, height));
          await ready.session.release();
          Object.assign(ready, { session, size });
          stage = "model_infer";
        }
        return ready.session;
      }
      let ready = loaded && (await loaded.catch(() => null));
      if (!ready) {
        if (!prepare) tell("Loading the local model…");
        fetched = false;
        switched = undefined;
        ready = await (loaded = load()).catch((e) => {
          loaded = null;
          throw e;
        });
        self.postMessage({ prepare, loaded: true, cache: !fetched, ...(switched && { fallback_reason: switched }) });
        // A preload waits for this answer, even from a worker that is ready.
      } else if (preload) self.postMessage({ loaded: true, cache: !fetched });
      if (prepare || preload) return;
      stage = "model_infer";
      const { ort, session } = ready;
      const result = await enlargeTiles(input, ort, resize ? sessionFor : session, (tile, total) =>
        !model.runtimeBytes ? tell("Enlarging · " + tile + " of " + total, (tile - 1) / total)
          : total > 1 ? tell("Enlarging photo", (tile - 1) / total)
          : tell("Enlarging photo", undefined, input.width * input.height / (256 * 256)));
      self.postMessage({ result }, [result.buffer]);
    } catch (e) {
      const error = e?.message || "Could not finish this job. Try again.";
      const errorCode = typeof e?.code === "string" ? e.code : undefined;
      if (prepare) {
        if (errorCode !== "cancelled")
          self.postMessage({ prepare: true, error, errorName: e?.name, errorStage: stage, errorStatus: e?.status, errorCode });
      } else {
        self.postMessage({ error, errorName: e?.name, errorStage: stage, errorStatus: e?.status, errorCode });
      }
    }
  };
}
