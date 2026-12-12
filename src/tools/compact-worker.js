// Serialized into a fresh worker by infer(). No file or document data goes in a URL.
export function compactWorker() {
  self.onmessage = async ({ data: { type, input } }) => {
    const tell = (status, fraction) => self.postMessage({ status, fraction });
    try {
      const cdn = "https://cdn.jsdelivr.net/npm/";
      const [repo, revision, path] = {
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
      }[type];
      async function asset(file) {
        const url = "https://huggingface.co/" + repo + "/resolve/" + revision + "/" + file;
        let cache;
        try {
          cache = await caches.open("tooldrawer-compact-v1");
          const hit = await cache.match(url);
          if (hit) return hit;
        } catch {}
        const response = await fetch(url, { credentials: "omit" });
        if (!response.ok) throw Error("Download unavailable. Check your connection and try again.");
        const bytes = await response.arrayBuffer();
        if (cache)
          try {
            await cache.put(url, new Response(bytes));
          } catch {}
        return new Response(bytes);
      }
      tell("Loading the local model…");
      const base = cdn + "onnxruntime-web@1.23.2/dist/";
      const ort = await import(base + "ort.wasm.min.mjs");
      ort.env.wasm.wasmPaths = base;
      ort.env.wasm.numThreads = 1;
      const bytes = async (f) => new Uint8Array(await (await asset(f)).arrayBuffer());
      const opts = { executionProviders: ["wasm"] };
      if (type === "fit-thread")
        opts.externalData = [{ path: "model_quantized.onnx_data", data: await bytes(path + "_data") }];
      const session = await ort.InferenceSession.create(await bytes(path), opts);
      if (input.rgb) {
        const { rgb, width, height, mask } = input;
        const n = width * height;
        const data = mask ? new Uint8Array(3 * n) : new Float32Array(3 * n);
        for (let i = 0; i < n; i++)
          for (let c = 0; c < 3; c++)
            data[c * n + i] = mask ? rgb[i * 4 + c] : rgb[i * 4 + 2 - c] - [104.007, 116.669, 122.679][c];
        const feeds = { image: new ort.Tensor(mask ? "uint8" : "float32", data, [1, 3, height, width]) };
        if (mask) feeds.mask = new ort.Tensor("uint8", mask, [1, 1, height, width]);
        tell(mask ? "Filling your brush marks…" : "Finding outlines…");
        const out = await session.run(feeds);
        const result = (out.edges || out.result).data;
        self.postMessage({ result }, [result.buffer]);
        return;
      }
      const { Tokenizer } = await import(cdn + "@huggingface/tokenizers@0.2.0/dist/tokenizers.mjs");
      const ner = type === "client-check";
      const tokenizer = new Tokenizer(
        await (await asset("tokenizer.json")).json(),
        ner ? {} : await (await asset("tokenizer_config.json")).json(),
      );
      const labels = ner ? (await (await asset("config.json")).json()).id2label : null;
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
              if (start !== -1 && !tag?.endsWith("-company_name")) {
                matches.add(tokenizer.decode(part.slice(start, j)).trim());
                start = -1;
              }
              if (start === -1 && tag?.endsWith("-company_name")) start = j;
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
      self.postMessage({ error: e.message || "The model could not start on this device." });
    }
  };
}
