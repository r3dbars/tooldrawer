import { upscaleTiles } from "./upscale-tiles.js";

// The worker program for upscale.
export function compactScript(type) {
  if (type === "upscale") return `(${compactWorker.toString()})(null, undefined, ${upscaleTiles.toString()});`;
  return "(" + compactWorker.toString() + ")()";
}

// Serialized into a fresh worker by infer(). No file or document data goes in a URL.
// A worker serves one model. It keeps the session for later jobs of its tool,
// and a prepare message loads only weights already in Cache Storage.
// enlargeTiles is upscaleTiles, passed in for the upscale worker only.
export function compactWorker(delivered, pins, enlargeTiles) {
  let loaded;
  self.onmessage = async ({ data }) => {
    if (!data) return;
    const { type, input, prepare } = data;
    const tell = (status, fraction) => self.postMessage({ status, fraction });
    // Where a failure happened, for telemetry. ERROR_STAGES values only.
    let stage = "model_fetch";
    try {
      const cdn = "https://cdn.jsdelivr.net/npm/";
      const spec = type === "upscale"
        ? [
            "onnxmodelzoo/super-resolution-10",
            "395472c4b6b92f788357237983d83fd913cfe7e3",
            "super-resolution-10.onnx",
          ]
        : null;
      if (!spec) throw Error("Unsupported model request.");
      const [repo, revision, path] = spec;
      // Whether every model file came from Cache Storage, for load telemetry.
      let fetched = false;
      const recovered = (st, e, fallback) => {
        const code = e?.name === "QuotaExceededError" ? "quota_exceeded" : fallback;
        self.postMessage({ recovered: { stage: st, name: e?.name || "Error", code } });
      };
      async function asset(file) {
        const url = "https://huggingface.co/" + repo + "/resolve/" + revision + "/" + file;
        let cache;
        try {
          cache = await caches.open("tooldrawer-compact-v1");
          const hit = await cache.match(url);
          if (hit) return hit;
        } catch (e) {
          recovered("model_cache", e, "cache_unavailable");
        }
        if (prepare) throw Object.assign(Error("Not cached"), { code: "cancelled" });
        fetched = true;
        const response = await fetch(url, { credentials: "omit" });
        if (!response.ok) throw Object.assign(Error("Download unavailable. Check your connection and try again."), { status: response.status });
        const bytes = await response.arrayBuffer();
        if (cache)
          try {
            await cache.put(url, new Response(bytes));
          } catch (e) {
            recovered("model_cache", e, "cache_unavailable");
          }
        return new Response(bytes);
      }
      async function load() {
        const base = cdn + "onnxruntime-web@1.23.2/dist/";
        const ort = await import(base + "ort.wasm.min.mjs");
        ort.env.wasm.wasmPaths = base;
        ort.env.wasm.numThreads = 1;
        const graph = new Uint8Array(await (await asset(path)).arrayBuffer());
        stage = "model_session";
        const session = await ort.InferenceSession.create(graph, { executionProviders: ["wasm"] });
        stage = "model_fetch";
        return { ort, session };
      }
      let model = loaded && (await loaded.catch(() => null));
      if (!model) {
        if (!prepare) tell("Loading the local model…");
        model = await (loaded = load()).catch((e) => {
          loaded = null;
          throw e;
        });
        if (!prepare) self.postMessage({ loaded: true, cache: !fetched });
        else self.postMessage({ prepare: true, loaded: true });
      }
      if (prepare) return;
      stage = "model_infer";
      const { ort, session } = model;
      const result = await enlargeTiles(input, ort, session, (tile, total) =>
        tell("Enlarging · " + tile + " of " + total, (tile - 1) / total));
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
