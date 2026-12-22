import { cachedModel } from "./cached-model.js";
import { upscaleTiles } from "./upscale-tiles.js";

// The Upscaler model. The package pins the same file in
// packages/tooldrawer/src/core/origin-models.json; a test compares the two.
export const UPSCALE_MODEL = {
  url: "https://huggingface.co/onnxmodelzoo/super-resolution-10/resolve/395472c4b6b92f788357237983d83fd913cfe7e3/super-resolution-10.onnx",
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
  return `(${compactWorker.toString()})(${JSON.stringify(UPSCALE_MODEL)}, ${cachedModel.toString()}, ${upscaleTiles.toString()}, ${threads}, ${resizeUpscaler.toString()});`;
}

// Serialized into a fresh worker by infer(). No file or document data goes in a URL.
// The worker keeps its session for later jobs of its tool, and a prepare
// message loads only weights already in Cache Storage, unless it says fetch.
// loadCached is cachedModel, enlargeTiles is upscaleTiles and resize is
// resizeUpscaler, passed in because a serialized function cannot import them.
export function compactWorker(model, loadCached, enlargeTiles, threads = 1, resize) {
  // Whether the model came over the network, for load telemetry, and whether a
  // load that may download is still running.
  let loaded, fetched = false, fetching = false;
  self.onmessage = async ({ data }) => {
    if (!data) return;
    const { type, input, prepare } = data, cachedOnly = prepare && !data.fetch;
    const tell = (status, fraction) => self.postMessage({ status, fraction });
    // Where a failure happened, for telemetry. ERROR_STAGES values only.
    let stage = "model_fetch";
    try {
      if (type !== "upscale") throw Error("Unsupported model request.");
      async function download() {
        if (cachedOnly) throw Object.assign(Error("Not cached"), { code: "cancelled" });
        fetched = true;
        for (let again = false; ; again = true) {
          // With integrity, the browser checks the whole file before fetch settles.
          const response = await fetch(model.url, { credentials: "omit", integrity: model.integrity }).catch(e => e);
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
        // Four threads enlarge a photo 3.5 times faster, to the same pixels.
        ort.env.wasm.numThreads = self.crossOriginIsolated ? threads : 1;
        // A saved copy that fails its size or SHA-256 check is deleted and downloaded again.
        const graph = await loadCached(model.url, model.integrity, model.bytes, undefined, download, "tooldrawer-compact-v1",
          ({ kind, stage, err }) => { if (kind === "error") self.postMessage({ recovered: { stage, name: err.name, code: err.code } }); });
        stage = "model_session";
        const create = (bytes) => ort.InferenceSession.create(bytes, { executionProviders: ["wasm"] });
        const session = await create(graph);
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
      const joined = !prepare && fetching;
      if (joined) tell("Loading the local model…");
      let ready = loaded && (await loaded.catch(() => null));
      if (!ready) {
        if (!prepare) tell("Loading the local model…");
        else if (!cachedOnly) self.postMessage({ prepare: true, fetching: true });
        fetched = false;
        fetching = !cachedOnly;
        ready = await (loaded = load()).catch((e) => {
          loaded = null;
          throw e;
        }).finally(() => { fetching = false; });
        self.postMessage({ prepare, loaded: true, cache: !fetched });
      } else if (joined) self.postMessage({ loaded: true, cache: !fetched });
      if (prepare) return;
      stage = "model_infer";
      const { ort, session } = ready;
      const result = await enlargeTiles(input, ort, resize ? sessionFor : session, (tile, total) =>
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
