// Serialized into a fresh worker by infer(). No file or document data goes in a URL.
export function compactWorker() {
  self.onmessage = async ({ data: { type, input } }) => {
    const tell = (status, fraction) => self.postMessage({ status, fraction });
    try {
      const cdn = "https://cdn.jsdelivr.net/npm/";
      const [repo, revision, path] = {
        cluster: [
          "TaylorAI/bge-micro-v2",
          "3edf6d7de0faa426b09780416fe61009f26ae589",
          "onnx/model_quantized.onnx",
        ],
        upscale: [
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
      }[type === "private-copy" ? "client-check" : type];
      const urlBase = "https://huggingface.co/" + repo + "/resolve/" + revision + "/";
      let cachePromise;
      const getCache = () =>
        (cachePromise ??=
          typeof caches !== "undefined"
            ? caches.open("tooldrawer-compact-v1").catch(() => null)
            : Promise.resolve(null));
      async function asset(file) {
        const url = urlBase + file;
        const cache = await getCache();
        if (cache) {
          try {
            const hit = await cache.match(url);
            if (hit) return hit;
          } catch {}
        }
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
      const bytes = async (f) => new Uint8Array(await (await asset(f)).arrayBuffer());
      const isText = type !== "upscale" && !input.rgb;
      const privateCopy = type === "private-copy";
      const ner = privateCopy || type === "client-check";

      // Overlap runtime imports, model weights, external data and tokenizer downloads.
      const ortPromise = import(base + "ort.wasm.min.mjs");
      const modelPromise = bytes(path);
      const extPromise = type === "fit-thread" ? bytes(path + "_data") : null;
      const tokModPromise = isText ? import(cdn + "@huggingface/tokenizers@0.2.0/dist/tokenizers.mjs") : null;
      const tokJsonPromise = isText ? asset("tokenizer.json").then((r) => r.json()) : null;
      const tokCfgPromise = isText && !ner ? asset("tokenizer_config.json").then((r) => r.json()) : null;
      const cfgJsonPromise = isText && ner ? asset("config.json").then((r) => r.json()) : null;

      const [ort, modelBytes, extBytes] = await Promise.all([ortPromise, modelPromise, extPromise]);
      ort.env.wasm.wasmPaths = base;
      ort.env.wasm.numThreads = 1;
      const opts = { executionProviders: ["wasm"] };
      if (extBytes) opts.externalData = [{ path: "model_quantized.onnx_data", data: extBytes }];
      const session = await ort.InferenceSession.create(modelBytes, opts);
      if (type === "upscale") {
        // The graph fixes the input at 224 square. Replicate the outer edge
        // and discard a halo wider than the CNN receptive radius on every tile.
        const { width, height, rgb } = input;
        const halo = 8, step = 224 - 2 * halo;
        const n = width * height;
        const cR = 0.299 / 255, cG = 0.587 / 255, cB = 0.114 / 255;
        const tile = new Float32Array(224 * 224);
        const inputFeeds = { input: new ort.Tensor("float32", tile, [1, 1, 224, 224]) };
        const result = new Uint8ClampedArray(n * 9);
        const total = Math.ceil(width / step) * Math.ceil(height / step);
        const outStride = width * 3;
        const rowBytes = width * 4;
        const halo3 = halo * 3;
        const maxX4 = (width - 1) * 4;
        const maxY = height - 1;
        let done = 0;
        for (let y = 0; y < height; y += step) {
          const outH = 3 * Math.min(step, height - y);
          const yOutBase = 3 * y * outStride;
          for (let x = 0; x < width; x += step) {
            tell("Enlarging · " + (done + 1) + " of " + total, done++ / total);
            const leftPad = x < halo ? Math.min(224, halo - x) : 0;
            const srcXStart = x > halo ? x - halo : 0;
            const srcXEnd = Math.min(width, x + 224 - halo);
            const copyLen = srcXEnd > srcXStart ? srcXEnd - srcXStart : 0;
            const rightStart = leftPad + copyLen;
            const srcX4 = srcXStart * 4;
            let prevSrcY = -1;
            for (let j = 0, dstRow = 0; j < 224; j++, dstRow += 224) {
              const rawY = y + j - halo;
              const srcY = rawY < 0 ? 0 : rawY > maxY ? maxY : rawY;
              if (srcY === prevSrcY) {
                for (let i = 0; i < 224; i++) tile[dstRow + i] = tile[dstRow - 224 + i];
                continue;
              }
              prevSrcY = srcY;
              const rowBase = srcY * rowBytes;
              if (leftPad) {
                const v = cR * rgb[rowBase] + cG * rgb[rowBase + 1] + cB * rgb[rowBase + 2];
                for (let i = 0; i < leftPad; i++) tile[dstRow + i] = v;
              }
              for (let i = 0, k = rowBase + srcX4, d = dstRow + leftPad; i < copyLen; i++, k += 4, d++) {
                tile[d] = cR * rgb[k] + cG * rgb[k + 1] + cB * rgb[k + 2];
              }
              if (rightStart < 224) {
                const rk = rowBase + maxX4;
                const v = cR * rgb[rk] + cG * rgb[rk + 1] + cB * rgb[rk + 2];
                for (let i = rightStart; i < 224; i++) tile[dstRow + i] = v;
              }
            }
            const { output } = await session.run(inputFeeds);
            const outData = output.data;
            const outW = 3 * Math.min(step, width - x);
            let start = halo3 * 672 + halo3;
            let offset = yOutBase + x * 3;
            for (let j = 0; j < outH; j++, start += 672, offset += outStride) {
              let s = start, o = offset;
              const sEnd = start + outW - 3;
              for (; s < sEnd; s += 4, o += 4) {
                result[o] = outData[s] * 255;
                result[o + 1] = outData[s + 1] * 255;
                result[o + 2] = outData[s + 2] * 255;
                result[o + 3] = outData[s + 3] * 255;
              }
              const sLim = start + outW;
              for (; s < sLim; s++, o++) result[o] = outData[s] * 255;
            }
            output.dispose?.();
          }
        }
        self.postMessage({ result }, [result.buffer]);
        return;
      }
      if (input.rgb) {
        const { rgb, width, height, mask } = input;
        const n = width * height;
        const n2 = n + n;
        let feeds;
        if (mask) {
          const data = new Uint8Array(3 * n);
          for (let i = 0, k = 0; i < n; i++, k += 4) {
            data[i] = rgb[k];
            data[n + i] = rgb[k + 1];
            data[n2 + i] = rgb[k + 2];
          }
          feeds = {
            image: new ort.Tensor("uint8", data, [1, 3, height, width]),
            mask: new ort.Tensor("uint8", mask, [1, 1, height, width]),
          };
        } else {
          const data = new Float32Array(3 * n);
          let i = 0, k = 0;
          const lim = n - 3;
          for (; i < lim; i += 4, k += 16) {
            data[i] = rgb[k + 2] - 104.007;
            data[i + 1] = rgb[k + 6] - 104.007;
            data[i + 2] = rgb[k + 10] - 104.007;
            data[i + 3] = rgb[k + 14] - 104.007;
            data[n + i] = rgb[k + 1] - 116.669;
            data[n + i + 1] = rgb[k + 5] - 116.669;
            data[n + i + 2] = rgb[k + 9] - 116.669;
            data[n + i + 3] = rgb[k + 13] - 116.669;
            data[n2 + i] = rgb[k] - 122.679;
            data[n2 + i + 1] = rgb[k + 4] - 122.679;
            data[n2 + i + 2] = rgb[k + 8] - 122.679;
            data[n2 + i + 3] = rgb[k + 12] - 122.679;
          }
          for (; i < n; i++, k += 4) {
            data[i] = rgb[k + 2] - 104.007;
            data[n + i] = rgb[k + 1] - 116.669;
            data[n2 + i] = rgb[k] - 122.679;
          }
          feeds = { image: new ort.Tensor("float32", data, [1, 3, height, width]) };
        }
        tell(mask ? "Filling your brush marks…" : "Finding outlines…");
        const out = await session.run(feeds);
        const result = (out.edges || out.result).data;
        const transfer = result.byteLength === result.buffer.byteLength ? [result.buffer] : [];
        self.postMessage({ result }, transfer);
        return;
      }
      const [{ Tokenizer }, tokJson, tokCfg, cfgJson] = await Promise.all([
        tokModPromise,
        tokJsonPromise,
        tokCfgPromise,
        cfgJsonPromise,
      ]);
      const tokenizer = new Tokenizer(tokJson, ner ? {} : tokCfg);
      let sensitiveLabel = null;
      if (ner) {
        const labels = cfgJson.id2label;
        const keys = Object.keys(labels);
        let maxId = 0;
        for (let k = 0; k < keys.length; k++) {
          const id = Number(keys[k]);
          if (id > maxId) maxId = id;
        }
        sensitiveLabel = new Uint8Array(maxId + 1);
        const piiRe = /-(?:first_name|last_name|user_name|street_address|customer_id|employee_id)$/;
        for (let k = 0; k < keys.length; k++) {
          const tag = labels[keys[k]];
          if (tag && (tag.endsWith("-company_name") || (privateCopy && piiRe.test(tag)))) {
            sensitiveLabel[Number(keys[k])] = 1;
          }
        }
      }
      const reLeadWord = /^[\p{L}\p{M}\p{N}]/u;
      const rePrevFrag = /[\p{L}\p{M}\p{N}'’-]+$/u;
      const reTrailWord = /[\p{L}\p{M}\p{N}]$/u;
      const reNextFrag = /^[\p{L}\p{M}\p{N}'’-]+/u;
      const reSuffix = /^(?:corporation|corp|inc|llc|ltd|limited|gmbh|plc)\.?$/i;
      const rePrefix = /(?:^|\s)(\p{Lu}[\p{L}\p{M}\p{N}'’-]*,?)\s*$/u;
      // Ettin labels subwords. Recover the rest of each word from the
      // original token stream, including across overlapping inference windows.
      function companyName(ids, start, end) {
        // Bound context to the window overlap even for a single very long line.
        let before = start > 1 ? tokenizer.decode(ids.slice(Math.max(1, start - 32), start)) : "";
        let name = tokenizer.decode(ids.slice(start, end));
        if (reLeadWord.test(name)) {
          const fragment = before.match(rePrevFrag)?.[0] ?? "";
          if (fragment) {
            name = fragment + name;
            before = before.slice(0, before.length - fragment.length);
          }
        }
        if (end < ids.length - 1 && reTrailWord.test(name)) {
          const after = tokenizer.decode(ids.slice(end, Math.min(ids.length - 1, end + 32)));
          const fragment = after.match(reNextFrag)?.[0] ?? "";
          if (fragment) name += fragment;
        }
        name = name.trim();
        // An isolated legal suffix can be the only labeled token.
        if (reSuffix.test(name)) {
          const prefix = before.match(rePrefix);
          if (prefix) name = prefix[1] + " " + name;
        }
        return name;
      }

      const maxWindow = 208;
      const idsBuf = new BigInt64Array(maxWindow + 2);
      const onesBuf = new BigInt64Array(maxWindow + 2).fill(1n);
      const zerosBuf = new BigInt64Array(maxWindow + 2);
      const inputNames = session.inputNames;
      const inputLen = input.length;

      if (ner) {
        const result = new Array(inputLen);
        for (let i = 0; i < inputLen; i++) {
          tell("Checking names…", i / inputLen);
          const { ids } = tokenizer.encode(input[i]);
          const matches = new Set();
          const lastIdx = ids.length - 1;
          const firstId = BigInt(ids[0]);
          const lastId = BigInt(ids[lastIdx]);
          // Bound attention memory. Retain both special tokens and overlap long lines.
          for (let pos = 1; pos < lastIdx; pos += 176) {
            const endPos = pos + maxWindow < lastIdx ? pos + maxWindow : lastIdx;
            const sliceLen = endPos - pos;
            const partLen = sliceLen + 2;
            idsBuf[0] = firstId;
            for (let k = 0; k < sliceLen; k++) idsBuf[k + 1] = BigInt(ids[pos + k]);
            idsBuf[sliceLen + 1] = lastId;
            const feeds = {};
            const dims = [1, partLen];
            for (let nIdx = 0; nIdx < inputNames.length; nIdx++) {
              const name = inputNames[nIdx];
              const ints =
                name === "input_ids"
                  ? idsBuf.subarray(0, partLen)
                  : name === "attention_mask"
                    ? onesBuf.subarray(0, partLen)
                    : zerosBuf.subarray(0, partLen);
              feeds[name] = new ort.Tensor("int64", ints, dims);
            }
            const out = await session.run(feeds);
            const { data, dims: outDims } = out.logits;
            const numLabels = outDims[2];
            const lastTok = partLen - 1;
            const offset = pos - 1;
            let start = -1;
            for (let j = 1; j < partLen; j++) {
              let sensitive = false;
              if (j !== lastTok) {
                const rowBase = j * numLabels;
                let bestIdx = 0;
                let bestVal = data[rowBase];
                for (let l = 1; l < numLabels; l++) {
                  const val = data[rowBase + l];
                  if (val > bestVal) {
                    bestVal = val;
                    bestIdx = l;
                  }
                }
                sensitive = sensitiveLabel[bestIdx] === 1;
              }
              if (start !== -1 && !sensitive) {
                matches.add(
                  privateCopy
                    ? tokenizer.decode(ids.slice(offset + start, offset + j)).trim()
                    : companyName(ids, offset + start, offset + j),
                );
                start = -1;
              }
              if (start === -1 && sensitive) start = j;
            }
            if (endPos >= lastIdx) break;
          }
          const lineMatches = [];
          for (const m of matches) if (m) lineMatches.push(m);
          result[i] = lineMatches;
        }
        self.postMessage({ result });
        return;
      }

      const dim = 384;
      const allVectors = new Float32Array(inputLen * dim);
      const winSum = new Float64Array(dim);
      const result = new Array(inputLen);
      for (let i = 0; i < inputLen; i++) {
        tell("Reading passages…", i / inputLen);
        const { ids } = tokenizer.encode(input[i]);
        const vector = allVectors.subarray(i * dim, (i + 1) * dim);
        const lastIdx = ids.length - 1;
        const firstId = BigInt(ids[0]);
        const lastId = BigInt(ids[lastIdx]);
        // Bound attention memory. Retain both special tokens and overlap long lines.
        for (let pos = 1; pos < lastIdx; pos += 176) {
          const endPos = pos + maxWindow < lastIdx ? pos + maxWindow : lastIdx;
          const sliceLen = endPos - pos;
          const partLen = sliceLen + 2;
          idsBuf[0] = firstId;
          for (let k = 0; k < sliceLen; k++) idsBuf[k + 1] = BigInt(ids[pos + k]);
          idsBuf[sliceLen + 1] = lastId;
          const feeds = {};
          const dims = [1, partLen];
          for (let nIdx = 0; nIdx < inputNames.length; nIdx++) {
            const name = inputNames[nIdx];
            const ints =
              name === "input_ids"
                ? idsBuf.subarray(0, partLen)
                : name === "attention_mask"
                  ? onesBuf.subarray(0, partLen)
                  : zerosBuf.subarray(0, partLen);
            feeds[name] = new ort.Tensor("int64", ints, dims);
          }
          const out = await session.run(feeds);
          const vData = (out.sentence_embedding || out.last_hidden_state).data;
          const vLen = vData.length;
          if (vLen === dim) {
            for (let d = 0; d < dim; d++) vector[d] += vData[d];
          } else {
            winSum.fill(0);
            let base = 0;
            const step4 = dim * 4;
            for (; base + step4 <= vLen; base += step4) {
              const b1 = base + dim, b2 = b1 + dim, b3 = b2 + dim;
              for (let d = 0; d < dim; d += 4) {
                winSum[d] += vData[base + d] + vData[b1 + d] + vData[b2 + d] + vData[b3 + d];
                winSum[d + 1] += vData[base + d + 1] + vData[b1 + d + 1] + vData[b2 + d + 1] + vData[b3 + d + 1];
                winSum[d + 2] += vData[base + d + 2] + vData[b1 + d + 2] + vData[b2 + d + 2] + vData[b3 + d + 2];
                winSum[d + 3] += vData[base + d + 3] + vData[b1 + d + 3] + vData[b2 + d + 3] + vData[b3 + d + 3];
              }
            }
            for (; base < vLen; base += dim) {
              for (let d = 0; d < dim; d++) winSum[d] += vData[base + d];
            }
            const invRows = dim / vLen;
            for (let d = 0; d < dim; d++) vector[d] += winSum[d] * invRows;
          }
          if (endPos >= lastIdx) break;
        }
        let sumSq = 0;
        for (let d = 0; d < dim; d++) {
          const x = vector[d];
          sumSq += x * x;
        }
        const norm = sumSq > 0 && Number.isFinite(sumSq) ? Math.sqrt(sumSq) : Math.hypot(...vector) || 1;
        const invNorm = 1 / norm;
        for (let d = 0; d < dim; d++) vector[d] *= invNorm;
        result[i] = vector;
      }
      self.postMessage({ result }, inputLen ? [allVectors.buffer] : []);
    } catch (e) {
      self.postMessage({ error: e.message || "The model could not start on this device." });
    }
  };
}
