import { enhanceTiles, upscaleTiles } from "./upscale-tiles.js";
import { installDelivery } from "./delivery.js";
import { decodeKokoroCompact } from "./kokoro-compact.js";

// Tools whose weights come through verified delivery once model-files.json
// lists them: the pinned mirror, a compact file when one is listed, and the
// original Hugging Face file as the last fallback. Others fetch the pinned file.
const DELIVERED = { erase: "migan", upscale: "realesr-general-x4v3" };

// The worker program for a compact tool. models is the loaded manifest, or null.
export function compactScript(type, models) {
  const key = DELIVERED[type], entry = key && models?.[key];
  // Upscale passes its two tile functions to the worker.
  const tiles = type === "upscale" ? `, ${enhanceTiles.toString()}, ${upscaleTiles.toString()}` : "";
  if (!entry) return tiles ? `(${compactWorker.toString()})(null, undefined${tiles});` : "(" + compactWorker.toString() + ")()";
  const lock = JSON.stringify({ [key]: entry }), names = JSON.stringify(Object.keys(entry.files));
  // What a cached or directly fetched copy must match: its size, the SHA-256 of
  // the original or of the decoded compact file, and the original's integrity.
  // decoded is the compact file's decoded SHA-256, to tell which file served the model.
  const pins = {};
  for (const [name, file] of Object.entries(entry.files)) {
    const raw = String.fromCharCode(...file.sha256.match(/../g).map((h) => parseInt(h, 16)));
    pins[name] = { bytes: file.bytes, sha256: [file.sha256, file.compact?.decoded].filter(Boolean), integrity: "sha256-" + btoa(raw),
      ...(file.compact?.decoded && { decoded: file.compact.decoded }) };
  }
  // Delivery hashes every block, so it needs a secure context.
  return `const delivered = self.crypto?.subtle ? ${names} : null;
    if (delivered) (${installDelivery.toString()})(${lock}, self, self.tdDelivery = {}, undefined, ${decodeKokoroCompact.toString()});
    (${compactWorker.toString()})(delivered, ${JSON.stringify(pins)}${tiles});`;
}

// Serialized into a fresh worker by infer(). No file or document data goes in a URL.
// A worker serves one model. It keeps the session for later jobs of its tool,
// and a prepare message loads only weights already in Cache Storage.
// delivered lists the files that installDelivery serves for this worker.
// pins maps a file to { bytes, sha256: [accepted hex digests], integrity, decoded? },
// where decoded is the SHA-256 of a compact version once decoded.
// The `loaded` note's `compact` says whether the model graph came from the
// decoded compact file (true) or the original (false), for telemetry.
// Upscale passes its two tile functions: the compact 4x model (enhanceTiles)
// and the small 2016 model it falls back to (upscaleTiles).
export function compactWorker(delivered, pins, enhanceTiles, upscaleTiles) {
  // Upscale also keeps its runtime and the small fallback session.
  let loaded, runtime, fallback;
  const noted = new Set();
  const recovered = (stage, error, code) => {
    try {
      if (error?.name === "QuotaExceededError") code = "quota_exceeded";
      if (noted.has(stage + code)) return;
      noted.add(stage + code);
      self.postMessage({ recovered: { stage, code, name: typeof error?.name === "string" ? error.name.slice(0, 40) : "Error" } });
    } catch {}
  };
  self.onmessage = async ({ data }) => {
    if (!data) return;
    const { type, input, prepare } = data;
    const tell = (status, fraction) => self.postMessage({ status, fraction });
    // Where a failure happened, for telemetry. ERROR_STAGES values only.
    let stage = "model_fetch";
    try {
      const cdn = "https://cdn.jsdelivr.net/npm/";
      const specs = {
        cluster: [
          "TaylorAI/bge-micro-v2",
          "3edf6d7de0faa426b09780416fe61009f26ae589",
          "onnx/model_quantized.onnx",
        ],
        upscale: [
          "vlad-grig/realesr-general-x4v3-onnx",
          "0e95d93e454cf6b5de9bdf5a1c9e7ec340d38231",
          "onnx/model.onnx",
        ],
        // Upscale's fallback when the compact model cannot load, and its
        // quick model for large images on the CPU.
        quick: [
          "onnxmodelzoo/super-resolution-10",
          "395472c4b6b92f788357237983d83fd913cfe7e3",
          "super-resolution-10.onnx",
        ],
        trace: ["Shaboomi/teed-onnx", "21b62020eba372c54ef1d9c07f9a3eb8adc364ab", "teed.onnx"],
        erase: [
          "andraniksargsyan/migan",
          "406830d0fa60666da0071c342ad2fbc8f30c5c64",
          "migan_pipeline_v2.onnx",
        ],
        compare: [
          "Xenova/all-MiniLM-L6-v2",
          "751bff37182d3f1213fa05d7196b954e230abad9",
          "onnx/model_quantized.onnx",
        ],
        "fit-thread": [
          "onnx-community/granite-embedding-30m-english-ONNX",
          "a141ffafe5810d8ee499de14086b5259527ed6ff",
          "onnx/model_quantized.onnx",
        ],
        "client-check": [
          "bakshinghampalace/ettin-32m-nemotron-pii-onnx",
          "c7ceb44141bd9a31a5f4c447fda52dbe700e48cb",
          "onnx/model_fp16.onnx",
        ],
      };
      const spec = specs[type === "private-copy" ? "client-check" : type];
      if (!spec) throw Error("Unsupported model request.");
      const [repo, revision, path] = spec;
      // Whether every model file came from Cache Storage, for load telemetry.
      let fetched = false, compact;
      // Which file a delivered graph with a compact version holds, saved with
      // its cache entry. A lossless compact file decodes to the original's bytes.
      const variant = "x-tooldrawer-variant";
      // at: the [repo, revision] to fetch from; upscale's fallback has its own.
      async function asset(file, at = spec) {
        const url = "https://huggingface.co/" + at[0] + "/resolve/" + at[1] + "/" + file;
        const pin = at === spec ? pins?.[file] : undefined;
        let cache;
        try {
          cache = await caches.open("tooldrawer-compact-v1");
        } catch (e) {
          recovered("model_cache", e, "cache_unavailable");
        }
        try {
          const hit = cache && await cache.match(url);
          if (hit && !pin) return hit;
          if (hit) {
            // A pinned file must match its manifest entry. Drop a damaged copy.
            const bytes = new Uint8Array(await hit.arrayBuffer());
            let ok = hit.ok && bytes.length === pin.bytes, digest;
            if (ok && self.crypto?.subtle) {
              const hash = new Uint8Array(await self.crypto.subtle.digest("SHA-256", bytes));
              digest = Array.from(hash, (b) => b.toString(16).padStart(2, "0")).join("");
              ok = pin.sha256.includes(digest);
            }
            if (ok) {
              // Which file the model graph is: the note saved with the entry says,
              // else (an entry from an older build) its digest.
              const said = hit.headers.get(variant);
              if (pin.decoded && file === path && (said || digest)) compact = said ? said === "compact" : digest === pin.decoded;
              return new Response(bytes);
            }
            recovered("model_verify", null, hit.ok && bytes.length === pin.bytes ? "hash_mismatch" : "size_mismatch");
            await cache.delete(url);
          }
        } catch (e) {
          recovered("model_cache", e, "cache_unavailable");
        }
        if (prepare) throw Object.assign(Error("Not cached"), { code: "cancelled" });
        fetched = true;
        // Delivery intercepts the library-style main URL and returns verified
        // bytes. The cache keeps the pinned URL, so earlier downloads still count.
        const served = at === spec && delivered?.includes(file);
        const source = served ? "https://huggingface.co/" + repo + "/resolve/main/" + file : url;
        // Without delivery, the browser checks a pinned file's integrity itself.
        const response = await fetch(source, pin && !served ? { credentials: "omit", integrity: pin.integrity } : { credentials: "omit" });
        if (!response.ok) throw Object.assign(Error("Download unavailable. Check your connection and try again."), { status: response.status });
        const bytes = await response.arrayBuffer();
        if (pin && bytes.byteLength !== pin.bytes) throw Error("Download incomplete. Check your connection and try again.");
        // Delivery marks decoded compact bytes with their decoded digest.
        const headers = pin?.decoded && file === path
          ? { [variant]: (compact = response.headers.get("x-tooldrawer-decoded") === pin.decoded) ? "compact" : "original" } : undefined;
        if (cache)
          try {
            await cache.put(url, new Response(bytes, headers && { headers }));
          } catch (e) {
            recovered("model_cache", e, "cache_unavailable");
          }
        return new Response(bytes);
      }
      const base = cdn + "onnxruntime-web@1.23.2/dist/";
      if (type === "upscale") {
        // The page decides whether this device may use the GPU (inference.js
        // upscaleBackend). The WebGPU build of the runtime also runs WASM.
        const gpu = !!(prepare ? data.gpu : input?.gpu), quick = !!input?.quick;
        const library = base + (gpu ? "ort.webgpu.min.mjs" : "ort.wasm.min.mjs");
        runtime ??= (async () => {
          const ort = await import(library);
          ort.env.wasm.wasmPaths = base;
          // Threads need a cross-origin isolated page. The site sends no such
          // headers today, so production runs one thread.
          ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) >> 1)) : 1;
          return ort;
        })();
        runtime.catch(() => (runtime = null));
        const session = async (file, pin, providers) => (await runtime).InferenceSession.create(
          new Uint8Array(await (await asset(file, pin)).arrayBuffer()), { executionProviders: providers });
        // The small 2016 model: the fallback, and the quick model for large
        // images on the CPU.
        const small = () => (fallback ??= session(specs.quick[2], specs.quick, ["wasm"]).catch((e) => {
          fallback = null;
          throw e;
        }));
        // The compact model on the GPU, then on the CPU. If neither starts,
        // the small model takes its place and the reason goes back to the page.
        // The GPU runs the fp16 file: ten times faster there than fp32, and the
        // same result to within 2 levels (docs/model-benchmarks.md).
        const main = () => (loaded ??= (async () => {
          let gpuFailed = false;
          if (gpu)
            try {
              return { session: await session(path.replace(".onnx", "_fp16.onnx"), spec, ["webgpu"]), backend: "webgpu" };
            } catch {
              gpuFailed = true;
            }
          try {
            return { session: await session(path, spec, ["wasm"]), backend: "wasm", gpuFailed };
          } catch (e) {
            if (prepare) throw e;
            return { session: await small(), backend: "wasm", gpuFailed, small: true, fallback: true };
          }
        })().catch((e) => {
          loaded = null;
          throw e;
        }));
        if (prepare) {
          await main();
          self.postMessage({ prepare: true, loaded: true });
          return;
        }
        // A warm worker reports nothing about loading.
        const cold = quick ? !fallback : !loaded;
        if (cold) tell("Loading the local model…");
        // Wait for a preparation in progress. If it found no cached weights, load normally.
        let model = quick ? { session: await small(), backend: "wasm", small: true }
          : (loaded && (await loaded.catch(() => null))) || (await main());
        const net = self.tdDelivery;
        if (cold) self.postMessage({ loaded: true, cache: !fetched,
          ...(net?.mirror_fallback && { fallback_reason: net.fallback_reason || "other" }) });
        stage = "model_infer";
        const ort = await runtime;
        const run = (m) => (m.small ? upscaleTiles : enhanceTiles)(input, ort, m.session, (tile, total) =>
          tell("Enlarging · " + tile + " of " + total, (tile - 1) / total));
        let pixels, gpuFailed = model.gpuFailed;
        try {
          pixels = await run(model);
        } catch (e) {
          // A GPU that fails mid-run (lost device, out of memory): once more on the CPU.
          if (model.backend !== "webgpu") throw e;
          gpuFailed = true;
          model = { session: await session(path, spec, ["wasm"]), backend: "wasm", gpuFailed };
          loaded = Promise.resolve(model);
          pixels = await run(model);
        }
        const result = { pixels, model: model.small ? "quick" : "enhance", backend: model.backend,
          ...(gpuFailed && { gpuFailed }), ...(model.fallback && !quick && { fallback: true }) };
        self.postMessage({ result }, [pixels.buffer]);
        return;
      }
      async function load() {
        const ort = await import(base + "ort.wasm.min.mjs");
        ort.env.wasm.wasmPaths = base;
        ort.env.wasm.numThreads = 1;
        const bytes = async (f) => new Uint8Array(await (await asset(f)).arrayBuffer());
        const opts = { executionProviders: ["wasm"] };
        if (type === "fit-thread")
          opts.externalData = [{ path: "model_quantized.onnx_data", data: await bytes(path + "_data") }];
        const graph = await bytes(path);
        stage = "model_session";
        const session = await ort.InferenceSession.create(graph, opts);
        stage = "model_fetch";
        if (["trace", "erase"].includes(type)) return { ort, session };
        const { Tokenizer } = await import(cdn + "@huggingface/tokenizers@0.2.0/dist/tokenizers.mjs");
        const ner = type === "private-copy" || type === "client-check";
        const tokenizer = new Tokenizer(
          await (await asset("tokenizer.json")).json(),
          ner ? {} : await (await asset("tokenizer_config.json")).json(),
        );
        const labels = ner ? (await (await asset("config.json")).json()).id2label : null;
        return { ort, session, tokenizer, labels };
      }
      // Wait for a preparation in progress. If it found no cached weights, load normally.
      let model = loaded && (await loaded.catch(() => null));
      if (!model) {
        if (!prepare) tell("Loading the local model…");
        model = await (loaded = load()).catch((e) => {
          loaded = null;
          throw e;
        });
        // A delivery host switch says why (a fixed FALLBACK_REASONS label).
        const net = self.tdDelivery;
        if (!prepare) self.postMessage({ loaded: true, cache: !fetched,
          ...(net?.mirror_fallback && { fallback_reason: net.fallback_reason || "other" }),
          ...(typeof compact === "boolean" && { compact }) });
        else self.postMessage({ prepare: true, loaded: true, ...(typeof compact === "boolean" && { compact }) });
      }
      if (prepare) return;
      stage = "model_infer";
      const { ort, session, tokenizer, labels } = model;
      if (input?.rgb) {
        const { rgb, width, height, mask } = input;
        const n = width * height;
        if (!(width > 0 && height > 0) || !rgb || rgb.length < n * 4) throw Error("Invalid image input.");
        const data = mask ? new Uint8Array(3 * n) : new Float32Array(3 * n);
        for (let i = 0; i < n; i++)
          for (let c = 0; c < 3; c++)
            data[c * n + i] = mask ? rgb[i * 4 + c] : rgb[i * 4 + 2 - c] - [104.007, 116.669, 122.679][c];
        const feeds = { image: new ort.Tensor(mask ? "uint8" : "float32", data, [1, 3, height, width]) };
        if (mask) feeds.mask = new ort.Tensor("uint8", mask, [1, 1, height, width]);
        tell(mask ? "Filling your brush marks…" : "Finding outlines…");
        const out = await session.run(feeds);
        const result = (out?.edges || out?.result)?.data;
        if (!result?.buffer) throw Error("The model returned no image output.");
        self.postMessage({ result }, [result.buffer]);
        return;
      }
      const privateCopy = type === "private-copy";
      const ner = privateCopy || type === "client-check";
      // Ettin labels subwords. Recover the rest of each word from the
      // original token stream, including across overlapping inference windows.
      function companyName(ids, start, end) {
        // Bound context to the window overlap even for a single very long line.
        let before = start > 1 ? tokenizer.decode(ids.slice(Math.max(1, start - 32), start)) : "";
        let name = tokenizer.decode(ids.slice(start, end));
        if (/^[\p{L}\p{M}\p{N}]/u.test(name)) {
          const fragment = before.match(/[\p{L}\p{M}\p{N}'’-]+$/u)?.[0] ?? "";
          name = fragment + name;
          before = before.slice(0, before.length - fragment.length);
        }
        if (end < ids.length - 1 && /[\p{L}\p{M}\p{N}]$/u.test(name)) {
          const after = tokenizer.decode(ids.slice(end, Math.min(ids.length - 1, end + 32)));
          name += after.match(/^[\p{L}\p{M}\p{N}'’-]+/u)?.[0] ?? "";
        }
        name = name.trim();
        // An isolated legal suffix can be the only labeled token.
        if (/^(?:corporation|corp|inc|llc|ltd|limited|gmbh|plc)\.?$/i.test(name)) {
          const prefix = before.match(/(?:^|\s)(\p{Lu}[\p{L}\p{M}\p{N}'’-]*,?)\s*$/u);
          if (prefix) name = prefix[1] + " " + name;
        }
        return name;
      }

      const result = [];
      for (const [i, line] of input.entries()) {
        tell(ner ? "Checking names…" : "Reading passages…", i / input.length);
        const { ids } = tokenizer.encode(line);
        const matches = new Set();
        const vector = new Float32Array(384);
        // Bound attention memory. Retain both special tokens and overlap long lines.
        for (let pos = 1; pos < ids.length - 1; pos += 176) {
          const part = [ids[0], ...ids.slice(pos, Math.min(ids.length - 1, pos + 208)), ids.at(-1)];
          const feeds = {};
          for (const name of session.inputNames) {
            const ints =
              name === "input_ids"
                ? BigInt64Array.from(part, BigInt)
                : new BigInt64Array(part.length).fill(name === "attention_mask" ? 1n : 0n);
            feeds[name] = new ort.Tensor("int64", ints, [1, part.length]);
          }
          const out = await session.run(feeds);
          if (ner) {
            const { data, dims } = out.logits;
            let start = -1;
            for (let j = 1; j < part.length; j++) {
              const scores = data.subarray(j * dims[2], (j + 1) * dims[2]);
              const tag = j === part.length - 1 ? "O" : labels[scores.indexOf(Math.max(...scores))];
              const sensitive = tag?.endsWith("-company_name") ||
                (privateCopy && /-(?:first_name|last_name|user_name|street_address|customer_id|employee_id)$/.test(tag));
              if (start !== -1 && !sensitive) {
                const offset = pos - 1;
                matches.add(privateCopy
                  ? tokenizer.decode(part.slice(start, j)).trim()
                  : companyName(ids, offset + start, offset + j));
                start = -1;
              }
              if (start === -1 && sensitive) start = j;
            }
          } else {
            const v = out.sentence_embedding || out.last_hidden_state;
            const rows = v.data.length / vector.length;
            for (let j = 0; j < v.data.length; j++) vector[j % vector.length] += v.data[j] / rows;
          }
          if (pos + 208 >= ids.length - 1) break;
        }
        const norm = Math.hypot(...vector) || 1;
        result.push(ner ? [...matches].filter(Boolean) : vector.map((v) => v / norm));
      }
      self.postMessage({ result });
    } catch (e) {
      if (!prepare || e?.code !== "cancelled") self.postMessage({
        ...(prepare && { prepare: true }), errorName: typeof e?.name === "string" ? e.name : undefined,
        error: e?.message || (typeof e === "string" ? e : "") || "The model could not start on this device.",
        errorStage: stage, errorStatus: Number.isInteger(e?.status) ? e.status : undefined,
      });
    }
  };
}
