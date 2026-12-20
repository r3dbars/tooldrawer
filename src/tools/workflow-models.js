import { modelTimer, setBackend } from "../ui/metrics.js";
import { FALLBACK_REASONS } from "../telemetry/vocab.js";
import { markReported } from "./workflow-kit.js";
import { modelLabels } from "../telemetry/vocab.js";

// Model labels for telemetry (MODEL_IDS values). Unlisted types load as "other".
export const WORKFLOW_MODEL_IDS = { handwriting: "ocr", cutout: "segment", "translate-subtitles": "translate", "speaker-turns": "diarize" };
// Every workflow model runs Q8 weights on Transformers (workflowModels, and
// inference() for the cutout), each pinned at a commit.
const TRANSFORMERS = "@huggingface/transformers@4.3.2";
export const WORKFLOW_LABELS = {
  handwriting: modelLabels("trocr-small-handwritten", "q8", TRANSFORMERS),
  cutout: modelLabels("ormbg-ONNX", "q8", TRANSFORMERS),
  "translate-subtitles": modelLabels("Xenova/opus-mt-es-en", "q8", TRANSFORMERS),
  "speaker-turns": modelLabels("onnx-community/pyannote-segmentation-3.0", "q8", TRANSFORMERS),
};

// Page side. Time one infer() job of a worker model from the status messages
// it already sends: "Loading…" statuses are the download, the first other
// status means the session is ready, the result is the first inference. The
// job's own status updates still reach the drawer unchanged. A failure is
// reported here once with its model stage, then rethrown as it was.
export async function timeModel(ctx, type, work) {
  let timer, status, fetching = false, ready = false, fraction = 0;
  const tool = ctx?.tool?.id;
  const safe = (f) => { try { f(); } catch {} };
  const loaded = () => safe(() => {
    if (ready) return;
    ready = true;
    if (fetching) timer.mark("fetch_done", { tool });
    timer.mark("session_created", { tool });
    // infer() leaves a download host switch's reason on the job.
    const why = FALLBACK_REASONS.includes(ctx?.loadFallback) ? { mirror_fallback: true, fallback_reason: ctx.loadFallback } : {};
    timer.done({ tool, ...why });
  });
  safe(() => {
    setBackend("wasm", undefined, tool);
    timer = modelTimer(WORKFLOW_MODEL_IDS[type] ?? "other",
      { backend: "wasm", ...WORKFLOW_LABELS[type] });
    timer.mark("start", { tool });
    status = ctx.status;
    if (typeof status !== "function") return;
    ctx.status = function (message, f) {
      safe(() => {
        if (ready) return;
        if (/^Loading/.test(message)) {
          if (typeof f === "number") fraction = f;
          if (!fetching) timer.mark("fetch_start", { tool });
          fetching = true;
        } else loaded();
      });
      return status.call(this, message, f);
    };
  });
  // infer() leaves the timing of this job to this timer.
  const timedBefore = ctx?.modelTimed;
  safe(() => (ctx.modelTimed = true));
  try {
    const result = await work(ctx);
    loaded();
    safe(() => timer.mark("first_infer", { tool }));
    return result;
  } catch (e) {
    safe(() => {
      if (ctx.signal?.aborted) return timer.mark("cancelled", { tool });
      // A worker error may name its stage. Otherwise: before the first
      // non-loading status the worker was still fetching weights, unless the
      // last file had finished and the session was starting.
      const named = /^model_(fetch|session|infer)$/.test(e?.stage) && e.stage;
      timer.fail(e, named || (ready ? "model_infer" : fetching && fraction >= 0.99 ? "model_session" : "model_fetch"), { tool });
      markReported(e);
    });
    throw e;
  } finally {
    if (status && ctx.status !== status) safe(() => (ctx.status = status));
    safe(() => delete ctx.loadFallback);
    safe(() => (ctx.modelTimed = timedBefore));
  }
}

// Runs in a disposable worker. Only public runtime and pinned model URLs leave the device.
// This function is serialized with toString(): it may not use anything above.
export function workflowModels() {
  // TrOCR resizes the whole crop to a square. A large blank margin can
  // compress the writing into a small fraction of the encoder input.
  function trimLine(image) {
    const { data, width, height, channels } = image;
    let left = width, top = height, right = -1, bottom = -1;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * channels;
        if (data[i] >= 245 && data[i + 1] >= 245 && data[i + 2] >= 245) continue;
        left = Math.min(left, x);
        right = Math.max(right, x);
        top = Math.min(top, y);
        bottom = y;
      }
    }
    if (right < left) return image;
    const margin = Math.round((bottom - top + 1) / 2);
    if (left <= margin && top <= margin && right + margin >= width - 1 && bottom + margin >= height - 1)
      return image;
    return image.crop([
      Math.max(0, left - margin), Math.max(0, top - margin),
      Math.min(width - 1, right + margin), Math.min(height - 1, bottom + margin),
    ]);
  }

  const PINNED = {
    "Xenova/trocr-small-handwritten": "02bea33ca09a70e2e2d91140a7e6e1a729606a5b",
    "Xenova/opus-mt-es-en": "eadfd7c658a9d8929ac3b8e996b68a68e2c7d480",
    "onnx-community/pyannote-segmentation-3.0": "733a93b6473d019a773298e08cefa686894b1854",
  };
  // Keep a loaded pipeline for later jobs. A prepare message reads cached
  // files only: any model download it would start fails instead. Only a job's
  // own load lifts the block, so a failed preparation's leftover requests
  // stay offline.
  let loaded, cachedOnly;
  const send = self.fetch.bind(self);
  self.fetch = async (url, options) => {
    const hub = "https://huggingface.co/";
    let href = String(url?.url ?? url);
    // Transformers 4.3 checks which tokenizer and model files exist at "main",
    // whatever revision it then loads. Ask about the pinned revision instead,
    // and answer from the cache, so a cached model still loads offline.
    const main = href.startsWith(hub) && /^(.+?)\/resolve\/main\/(.+)$/.exec(href.slice(hub.length));
    if (main && PINNED[main[1]]) {
      href = hub + main[1] + "/resolve/" + PINNED[main[1]] + "/" + main[2];
      try {
        const hit = await (await caches.open("transformers-cache")).match(href);
        if (hit) return hit;
      } catch { /* Cache Storage can be unavailable in embedded tools. */ }
      url = href;
    }
    if (cachedOnly && href.startsWith(hub)) throw Object.assign(Error("Not cached"), { code: "cancelled" });
    return send(url, options);
  };
  // The library keeps finished downloads under their pinned URLs. Preparing
  // skips the load unless both weight files are there, so a cold open never
  // starts a pipeline that could race a job's download.
  async function stored(model, revision) {
    try {
      const cache = await caches.open("transformers-cache");
      const root = "https://huggingface.co/" + model + "/resolve/" + revision + "/onnx/";
      for (const name of ["encoder_model_quantized.onnx", "decoder_model_merged_quantized.onnx"])
        if (!(await cache.keys(root + name)).length) return false;
      return true;
    } catch {
      return false;
    }
  }
  self.onmessage = async ({ data: { type, input, prepare } }) => {
    // Where a failure happened, for the page's error report.
    let stage = "model_fetch";
    try {
      // The same Transformers release as the speech and photo engines.
      const cdn = "https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2";
      const { env, pipeline, RawImage, AutoProcessor, AutoModelForAudioFrameClassification } = await import(cdn);
      env.allowLocalModels = false;
      const wasm = env.backends.onnx.wasm, paths = wasm.wasmPaths;
      wasm.numThreads = 1;
      // CPU only: the library's own ONNX Runtime release, in the smaller,
      // faster-starting build without WebGPU support.
      for (const k in paths) paths[k] = paths[k].replace(".asyncify.", ".");
      const tell = (status, fraction) => self.postMessage({ status, fraction });
      const opts = {
        device: "wasm",
        dtype: "q8",
        progress_callback: (p) => {
          if (p.status === "progress") tell("Loading local model…", p.progress / 100);
        },
      };
      let result = [];
      if (type === "handwriting" || type === "translate-subtitles") {
        // Decode the photo while the model loads.
        const line = type === "handwriting" && !prepare ? RawImage.read(input).then(trimLine) : null;
        line?.catch(() => {});
        let run = loaded && (await loaded.catch(() => null));
        if (!run) {
          const [task, model] = type === "handwriting"
            ? ["image-to-text", "Xenova/trocr-small-handwritten"]
            : ["translation", "Xenova/opus-mt-es-en"];
          const revision = PINNED[model];
          if (prepare && !(await stored(model, revision))) return;
          if (prepare) stage = "model_session";
          cachedOnly = prepare;
          run = await (loaded = pipeline(task, model, { ...opts, revision })).catch((e) => {
            loaded = null;
            throw e;
          });
          // A delivery host switch says why (a fixed FALLBACK_REASONS label).
          const net = self.tdDelivery;
          if (!prepare && net?.mirror_fallback) self.postMessage({ loaded: true, fallback_reason: net.fallback_reason || "other" });
        }
        if (prepare) return void (run && stage === "model_session" && self.postMessage({ prepare: true, loaded: true }));
        stage = "model_infer";
        if (type === "handwriting") {
          tell("Reading line…");
          result = (await run(await line, { max_new_tokens: 96 }))[0].generated_text;
        } else {
          for (const text of input) {
            tell("Translating cue " + (result.length + 1) + " of " + input.length, result.length / input.length);
            result.push((await run(text, { max_new_tokens: 160 }))[0].translation_text);
          }
        }
      } else {
        const id = "onnx-community/pyannote-segmentation-3.0";
        const config = { ...opts, revision: PINNED[id] };
        const model = await AutoModelForAudioFrameClassification.from_pretrained(id, config);
        const process = await AutoProcessor.from_pretrained(id, config);
        stage = "model_infer";
        // Local speaker indices are permutation invariant. Align adjacent windows
        // by votes in the shared two seconds, leaving uncertain turns editable.
        for (let i = 0; i < input.length; i += 128000) {
          tell("Separating voices…", i / input.length);
          const pcm = input.subarray(i, i + 160000);
          const frame = new Float32Array(160000);
          frame.set(pcm);
          const { logits } = await model(await process(frame));
          const [turns] = process.post_process_speaker_diarization(logits, frame.length);
          const offset = i / 16000;
          const local = turns.map((t) => ({ ...t, start: t.start + offset, end: t.end + offset }));
          let vote = 0;
          for (const a of local)
            for (const b of result) {
              const overlap = Math.min(a.end, b.end) - Math.max(a.start, b.start);
              if (overlap > 0) vote += overlap * (a.id === b.id ? 1 : -1);
            }
          for (const t of local) {
            if (t.end <= offset + (i ? 2 : 0)) continue;
            if (vote < 0 && t.id < 2) t.id = 1 - t.id;
            result.push(t);
          }
          if (pcm.length >= input.length - i) break;
        }
      }
      self.postMessage({ result });
    } catch (e) {
      if (!prepare || e?.code !== "cancelled")
        self.postMessage({ ...(prepare && { prepare: true }), error: e.message || "Could not load this model.", errorName: e?.name, stage });
    }
  };
}
