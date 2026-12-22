import { realUpscale, webUpscaler } from "./real-upscale.js";
import { cachedModel } from "./cached-model.js";
import { upscaleTiles } from "./upscale-tiles.js";

// The Upscaler model. The package pins the same file in
// packages/tooldrawer/src/core/origin-models.json; a test compares the two.
export const UPSCALE_MODEL = {
  url: "https://huggingface.co/onnxmodelzoo/super-resolution-10/resolve/395472c4b6b92f788357237983d83fd913cfe7e3/super-resolution-10.onnx",
  bytes: 240078,
  integrity: "sha256-hfNv+IzFBKJK9eBgIUi8VqiqCaWOyowNonVvPoGGA14=",
};

// The worker program for upscale.
export function compactScript() {
  if (typeof __SITE_BUILD__ !== "undefined") {
    return `(${compactWorker.toString()})(${JSON.stringify(webUpscaler)}, ${cachedModel.toString()}, ${realUpscale.toString()});`;
  }
  return `(${compactWorker.toString()})(${JSON.stringify(UPSCALE_MODEL)}, ${cachedModel.toString()}, ${upscaleTiles.toString()});`;
}

// Serialized into a fresh worker by infer(). No file or document data goes in a URL.
// The worker keeps its session for later jobs of its tool, and a prepare
// message loads only weights already in Cache Storage.
// loadCached is cachedModel and enlargeTiles is upscaleTiles, passed in because
// a serialized function cannot import them.
export function compactWorker(model, loadCached, enlargeTiles) {
  let loaded;
  self.onmessage = async ({ data }) => {
    if (!data) return;
    const { type, input, prepare } = data;
    const tell = (status, fraction, singlePassUnits) => self.postMessage({ status, fraction, singlePassUnits });
    // Where a failure happened, for telemetry. ERROR_STAGES values only.
    let stage = "model_fetch";
    try {
      if (type !== "upscale") throw Error("Unsupported model request.");
      // Whether the model came from Cache Storage, for load telemetry.
      let fetched = false;
      async function read(response, total, runtime = false) {
        if (!response.ok) throw Error("Download failed. Try again.");
        if (!response.body) return new Uint8Array(await response.arrayBuffer());
        const reader = response.body.getReader();
        const bytes = new Uint8Array(total);
        let received = 0, last = -Infinity;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          bytes.set(value, received);
          received += value.byteLength;
          const now = performance.now();
          if (now - last >= 90 || received === total) {
            last = now;
            self.postMessage({ status: "Loading model…", transfer: { received, total, runtime } });
          }
        }
        if (received !== total) throw Error("Incomplete download. Try again.");
        return bytes;
      }
      async function download() {
        if (prepare) throw Object.assign(Error("Not cached"), { code: "cancelled" });
        fetched = true;
        for (let again = false; ; again = true) {
          // Website progress needs a streaming response. Verify it before caching.
          const options = model.runtimeBytes ? { cache: "no-store" } : { integrity: model.integrity };
          const response = await fetch(model.url, { credentials: "omit", ...options }).catch(e => e);
          if (response.ok && model.runtimeBytes) {
            const bytes = await read(response, model.bytes);
            const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
            if ("sha256-" + btoa(String.fromCharCode(...hash)) !== model.integrity)
              throw Object.assign(Error("Model download failed verification."), { code: "hash_mismatch" });
            return bytes;
          }
          if (response.ok) return new Uint8Array(await response.arrayBuffer());
          // This file has one host. Try it once more after a brief failure.
          if (again || response.status < 500)
            throw response.status ? Object.assign(Error("Model download failed with HTTP " + response.status), { status: response.status }) : response;
          await new Promise(resolve => setTimeout(resolve, 500));
        }
      }
      async function load() {
        const file = "onnxruntime-web@1.23.2/dist/";
        let base = "https://cdn.jsdelivr.net/npm/" + file, ort;
        try {
          ort = await import(base + "ort.wasm.min.mjs");
        } catch {
          // Take the module and its WASM from the same backup host.
          base = "https://fastly.jsdelivr.net/npm/" + file;
          ort = await import(base + "ort.wasm.min.mjs");
        }
        ort.env.wasm.wasmPaths = base;
        ort.env.wasm.numThreads = 1;
        // A saved copy that fails its size or SHA-256 check is deleted and downloaded again.
        const graph = await loadCached(model.url, model.integrity, model.bytes, undefined, download, "tooldrawer-compact-v1",
          ({ kind, stage, err }) => { if (kind === "error") self.postMessage({ recovered: { stage, name: err.name, code: err.code } }); });
        if (model.runtimeBytes && !prepare) {
          const wasm = await fetch(base + "ort-wasm-simd-threaded.wasm");
          ort.env.wasm.wasmBinary = await read(wasm, model.runtimeBytes, true);
          tell("Preparing model…");
        }
        stage = "model_session";
        const session = await ort.InferenceSession.create(graph, { executionProviders: ["wasm"] });
        stage = "model_fetch";
        return { ort, session };
      }
      let ready = loaded && (await loaded.catch(() => null));
      if (!ready) {
        if (!prepare) tell("Loading the local model…");
        ready = await (loaded = load()).catch((e) => {
          loaded = null;
          throw e;
        });
        if (!prepare) self.postMessage({ loaded: true, cache: !fetched });
        else self.postMessage({ prepare: true, loaded: true });
      }
      if (prepare || data.preload) return;
      stage = "model_infer";
      const { ort, session } = ready;
      const result = await enlargeTiles(input, ort, session, (tile, total) =>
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
