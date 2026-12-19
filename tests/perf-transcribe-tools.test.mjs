import test from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { registerHooks } from "node:module";
import { compactScript, compactWorker } from "../src/tools/compact-worker.js";
import { pastedCaptions } from "../src/tools/pasted-captions.js";
import { youtubeId, validVideoId, videoUrl } from "../src/youtube.js";
import { checkQuote } from "../src/tools/quote.js";
import { quoteReview } from "../src/tools/quote-review.js";
import { captionView } from "../src/tools/youtube.js";

// ---------------------------------------------------------------------------
// 1. compactWorker serialization & end-to-end protocol/parity tests
// ---------------------------------------------------------------------------
test("compactWorker serializes via toString() with zero external references", () => {
  const src = compactWorker.toString();
  assert.match(src, /^function compactWorker\s*\(/, "must remain a FunctionDeclaration for compact-chat");
  assert.ok(src.includes("tooldrawer-compact-v1"), "must keep cache marker literal for compact-chat");

  const rebuilt = new Function("return " + src)();
  assert.equal(typeof rebuilt, "function");

  // Execute in an isolated VM context that has ONLY `self` (no module scope).
  const sandbox = { self: {} };
  runInNewContext("(" + src + ")()", sandbox);
  assert.equal(typeof sandbox.self.onmessage, "function");
});

const ORT_URL = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.23.2/dist/ort.wasm.min.mjs";
const TOK_URL = "https://cdn.jsdelivr.net/npm/@huggingface/tokenizers@0.2.0/dist/tokenizers.mjs";

const workerMock = {
  lastFeeds: [],
  externalDataSeen: null,
};

globalThis.__TD_TEST_WORKER_MOCK__ = {
  ort: {
    env: { wasm: { wasmPaths: "", numThreads: 1 } },
    Tensor: class Tensor {
      constructor(type, data, dims) {
        this.type = type;
        this.data = data;
        this.dims = dims;
      }
    },
    InferenceSession: {
      async create(modelBytes, opts) {
        const tag = new TextDecoder().decode(modelBytes);
        workerMock.externalDataSeen = opts?.externalData ?? null;
        return {
          inputNames: tag === "embed" ? ["input_ids", "attention_mask", "token_type_ids"] : ["input_ids", "attention_mask"],
          async run(feeds) {
            workerMock.lastFeeds.push(feeds);
            if (tag === "upscale") {
              // Echo input center luminance scaled to 3x tile (672x672)
              const tile = feeds.input.data;
              const out = new Float32Array(672 * 672);
              for (let j = 0; j < 224; j++) {
                for (let i = 0; i < 224; i++) {
                  const v = tile[j * 224 + i];
                  for (let dj = 0; dj < 3; dj++) {
                    for (let di = 0; di < 3; di++) {
                      out[(j * 3 + dj) * 672 + (i * 3 + di)] = v;
                    }
                  }
                }
              }
              return { output: { data: out } };
            }
            if (tag === "enhance") {
              // Compact 4x model stand-in: each input pixel fills its 4x4 block.
              const [, , h, w] = feeds.input.dims, d = feeds.input.data;
              const out = new Float32Array(3 * 16 * h * w);
              for (let c = 0; c < 3; c++)
                for (let y = 0; y < 4 * h; y++)
                  for (let x = 0; x < 4 * w; x++) out[c * 16 * h * w + y * 4 * w + x] = d[c * h * w + (y >> 2) * w + (x >> 2)];
              return { output: { data: out } };
            }
            if (tag === "trace") {
              const d = feeds.image.data;
              const n = feeds.image.dims[2] * feeds.image.dims[3];
              const edges = new Float32Array(n);
              for (let i = 0; i < n; i++) edges[i] = d[i] + d[n + i] + d[2 * n + i];
              return { edges: { data: edges } };
            }
            if (tag === "erase") {
              const d = feeds.image.data;
              const m = feeds.mask.data;
              const n = feeds.image.dims[2] * feeds.image.dims[3];
              const res = new Uint8Array(3 * n);
              for (let i = 0; i < 3 * n; i++) res[i] = m[i % n] ? d[i] : 255 - d[i];
              return { result: { data: res } };
            }
            if (tag === "ner") {
              const ids = feeds.input_ids.data;
              const seqLen = ids.length;
              const numLabels = 8;
              const logits = new Float32Array(seqLen * numLabels);
              for (let j = 0; j < seqLen; j++) {
                const tok = Number(ids[j]);
                let lbl = 0;
                if (tok === 50) lbl = 1; // B-company_name ("North")
                else if (tok === 51) lbl = 2; // I-company_name ("wind")
                else if (tok === 60) lbl = 3; // B-first_name ("Alice")
                else if (tok === 70) lbl = 1; // B-company_name ("Corp")
                logits[j * numLabels + lbl] = 5.0;
              }
              return { logits: { data: logits, dims: [1, seqLen, numLabels] } };
            }
            const ids = feeds.input_ids.data;
            const seqLen = ids.length;
            const dim = 384;
            const data = new Float32Array(seqLen * dim);
            for (let r = 0; r < seqLen; r++) {
              const tok = Number(ids[r]);
              for (let d = 0; d < dim; d++) {
                data[r * dim + d] = ((tok + d) % 13) * 0.1 - 0.5;
              }
            }
            return { last_hidden_state: { data, dims: [1, seqLen, dim] } };
          },
        };
      },
    },
  },
  Tokenizer: class MockTokenizer {
    constructor() {
      this.vocab = new Map([
        [10, " hello"],
        [11, " world"],
        [50, " North"],
        [51, "wind"],
        [60, " Alice"],
        [69, " Acme"],
        [70, " Corp"],
      ]);
    }
    encode(line) {
      if (!line) return { ids: [101, 102] };
      const words = line.split(/\s+/);
      const ids = [101];
      for (const w of words) {
        if (w === "North") ids.push(50);
        else if (w === "wind") ids.push(51);
        else if (w === "Alice") ids.push(60);
        else if (w === "Acme") ids.push(69);
        else if (w === "Corp") ids.push(70);
        else ids.push(w.length % 2 === 0 ? 10 : 11);
      }
      ids.push(102);
      return { ids };
    }
    decode(ids) {
      return ids.map((id) => this.vocab.get(id) || " x").join("");
    }
  },
};

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === ORT_URL) return { url: "td-test-mock://ort", shortCircuit: true };
    if (specifier === TOK_URL) return { url: "td-test-mock://tok", shortCircuit: true };
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === "td-test-mock://ort") {
      return {
        format: "module",
        shortCircuit: true,
        source:
          "export const env = globalThis.__TD_TEST_WORKER_MOCK__.ort.env; export const Tensor = globalThis.__TD_TEST_WORKER_MOCK__.ort.Tensor; export const InferenceSession = globalThis.__TD_TEST_WORKER_MOCK__.ort.InferenceSession;",
      };
    }
    if (url === "td-test-mock://tok") {
      return {
        format: "module",
        shortCircuit: true,
        source: "export const Tokenizer = globalThis.__TD_TEST_WORKER_MOCK__.Tokenizer;",
      };
    }
    return nextLoad(url, context);
  },
});

async function invokeSerializedWorker(type, input) {
  const prevSelf = globalThis.self;
  const prevFetch = globalThis.fetch;
  const prevCaches = globalThis.caches;
  workerMock.lastFeeds = [];
  workerMock.externalDataSeen = null;
  let finalMsg = null;
  let finalTransfer = null;

  globalThis.caches = undefined;
  globalThis.fetch = async (url) => {
    if (url.endsWith("super-resolution-10.onnx")) return new Response("upscale");
    if (url.endsWith("realesr-general-x4v3-onnx/resolve/0e95d93e454cf6b5de9bdf5a1c9e7ec340d38231/onnx/model.onnx"))
      return workerMock.failCompact ? new Response(null, { status: 404 }) : new Response("enhance");
    if (url.endsWith("teed.onnx")) return new Response("trace");
    if (url.endsWith("migan_pipeline_v2.onnx")) return new Response("erase");
    if (url.endsWith("model_fp16.onnx")) return new Response("ner");
    if (url.endsWith("model_quantized.onnx")) return new Response("embed");
    if (url.endsWith("model_quantized.onnx_data")) return new Response("ext");
    if (url.endsWith("config.json")) {
      return new Response(
        JSON.stringify({
          id2label: {
            0: "O",
            1: "B-company_name",
            2: "I-company_name",
            3: "B-first_name",
            4: "O",
            5: "O",
            6: "O",
            7: "O",
          },
        }),
      );
    }
    return new Response("{}");
  };
  globalThis.self = {
    postMessage(msg, transfer) {
      if (msg.error) throw new Error(msg.error);
      if (!msg.status) {
        finalMsg = msg;
        finalTransfer = transfer || [];
      }
    },
  };
  try {
    new Function(compactScript(type, null))();
    await globalThis.self.onmessage({ data: { type, input } });
    return { result: finalMsg.result, transfer: finalTransfer };
  } finally {
    globalThis.self = prevSelf;
    globalThis.fetch = prevFetch;
    globalThis.caches = prevCaches;
  }
}

test("serialized compactWorker preserves pixel math and Transferables for upscale, trace and erase", async () => {
  // Upscale: verify exact RGB->Y luma and 3x tiled output + Transferable
  const upW = 5, upH = 4;
  const upRgb = new Uint8ClampedArray(upW * upH * 4);
  for (let p = 0; p < upW * upH; p++) {
    upRgb[p * 4] = (p * 13) & 255;
    upRgb[p * 4 + 1] = (p * 29) & 255;
    upRgb[p * 4 + 2] = (p * 47) & 255;
    upRgb[p * 4 + 3] = 255;
  }
  // The quick model (large images on the CPU) keeps the luma path.
  const up0 = await invokeSerializedWorker("upscale", { width: upW, height: upH, rgb: upRgb, quick: true });
  assert.deepEqual([up0.result.model, up0.result.backend], ["quick", "wasm"]);
  const up = { result: up0.result.pixels, transfer: up0.transfer };
  assert.ok(up.result instanceof Uint8ClampedArray);
  assert.equal(up.result.length, upW * upH * 9);
  assert.deepEqual(up.transfer, [up.result.buffer]);
  // The compact model returns RGB at 3x: a flat 4x4 block averages to itself.
  const big = await invokeSerializedWorker("upscale", { width: upW, height: upH, rgb: upRgb });
  assert.deepEqual([big.result.model, big.result.backend], ["enhance", "wasm"]);
  assert.equal(big.result.pixels.length, upW * upH * 27);
  assert.deepEqual(big.transfer, [big.result.pixels.buffer]);
  for (let c = 0; c < 3; c++)
    assert.equal(big.result.pixels[((1 * 3 + 2) * upW * 3 + 2 * 3 + 1) * 3 + c], upRgb[(1 * upW + 2) * 4 + c]);
  // A compact model that cannot download falls back to the small model and says so.
  workerMock.failCompact = true;
  try {
    const fell = await invokeSerializedWorker("upscale", { width: upW, height: upH, rgb: upRgb });
    assert.deepEqual([fell.result.model, fell.result.backend, fell.result.fallback], ["quick", "wasm", true]);
    assert.equal(fell.result.pixels.length, upW * upH * 9);
  } finally {
    workerMock.failCompact = false;
  }
  // Verify pixel (2, 1) matches expected luma across its 3x3 block
  const pIdx = 1 * upW + 2;
  const expectedLuma = new Uint8ClampedArray([
    Math.fround((0.299 * upRgb[pIdx * 4] + 0.587 * upRgb[pIdx * 4 + 1] + 0.114 * upRgb[pIdx * 4 + 2]) / 255) * 255,
  ])[0];
  assert.equal(up.result[(1 * 3 + 1) * (upW * 3) + (2 * 3 + 1)], expectedLuma);

  // Trace: verify NCHW BGR float32 mean subtraction and Transferable
  const trRgb = new Uint8ClampedArray([10, 20, 30, 255, 100, 150, 200, 255, 5, 15, 25, 255, 250, 240, 230, 255]);
  const tr = await invokeSerializedWorker("trace", { width: 2, height: 2, rgb: trRgb });
  assert.ok(tr.result instanceof Float32Array);
  assert.equal(tr.result.length, 4);
  assert.deepEqual(tr.transfer, [tr.result.buffer]);
  const bgrTensor = workerMock.lastFeeds[0].image.data;
  assert.equal(bgrTensor[0], Math.fround(30 - 104.007)); // B pixel 0
  assert.equal(bgrTensor[4], Math.fround(20 - 116.669)); // G pixel 0
  assert.equal(bgrTensor[8], Math.fround(10 - 122.679)); // R pixel 0

  // Erase: verify NCHW RGB uint8 packing and Transferable
  const erMask = new Uint8Array([255, 0, 255, 0]);
  const er = await invokeSerializedWorker("erase", { width: 2, height: 2, rgb: trRgb, mask: erMask });
  assert.ok(er.result instanceof Uint8Array);
  assert.equal(er.result.length, 12);
  assert.deepEqual(er.transfer, [er.result.buffer]);
  assert.equal(er.result[0], 10); // kept R pixel 0
  assert.equal(er.result[1], 255 - 100); // erased R pixel 1
});

test("serialized compactWorker preserves embeddings, externalData and NER recovery", async () => {
  const longLine = Array.from({ length: 240 }, (_, i) => (i % 2 === 0 ? "hi" : "hey")).join(" ");
  const emb = await invokeSerializedWorker("fit-thread", ["hello world", longLine, ""]);
  assert.ok(Array.isArray(workerMock.externalDataSeen));
  assert.equal(workerMock.externalDataSeen[0].path, "model_quantized.onnx_data");
  assert.equal(emb.result.length, 3);
  assert.ok(emb.result[0] instanceof Float32Array);
  assert.equal(emb.result[0].length, 384);
  const norm0 = Math.hypot(...emb.result[0]);
  assert.ok(Math.abs(norm0 - 1) < 1e-5, `expected unit vector, got norm ${norm0}`);
  // Empty line yields zero vector
  assert.equal(Math.hypot(...emb.result[2]), 0);

  // NER: client-check keeps company names & recovers legal-suffix prefix ("Acme Corp")
  const cc = await invokeSerializedWorker("client-check", ["hello North wind Alice Acme Corp"]);
  assert.deepEqual(cc.result, [["Northwind", "Acme Corp"]]);

  // NER: private-copy includes PII first_name ("Alice") too
  const pc = await invokeSerializedWorker("private-copy", ["hello North wind and Alice"]);
  assert.deepEqual(pc.result, [["Northwind", "Alice"]]);
});

// ---------------------------------------------------------------------------
// 2. pastedCaptions stress & edge-case parity
// ---------------------------------------------------------------------------
test("pastedCaptions handles large transcripts, Unicode whitespace, CRLF/CR and limits accurately", () => {
  assert.deepEqual(
    pastedCaptions("WEBVTT\r\n\r\n\u00a01\u00a0\r\n00:00:01.5 --> 00:00:02.0\r\nHello\r\n\u00a02\r\n00:00:03,05 --> 00:00:04,00\r\nWorld"),
    [
      { ms: 1500, text: "Hello" },
      { ms: 3050, text: "World" },
    ],
  );
  assert.deepEqual(pastedCaptions("0:00\u00a0Non-breaking\n0:60 Invalid seconds"), [
    { ms: 0, text: "Non-breaking 0:60 Invalid seconds" },
  ]);
  assert.deepEqual(pastedCaptions("0:00 x\n".repeat(15000)).length, 15000);
  assert.deepEqual(pastedCaptions("0:00 x\n".repeat(15001)), []);
  assert.deepEqual(pastedCaptions("a\n".repeat(14999)).length, 14999);
  assert.deepEqual(pastedCaptions("a\n".repeat(15000)), []);
});

// ---------------------------------------------------------------------------
// 3. youtubeId security & edge-case parity
// ---------------------------------------------------------------------------
test("youtubeId preserves strict origin, path and duplicate-parameter validation", () => {
  const id = "abcDE123_-4";
  assert.equal(validVideoId(id), true);
  assert.equal(validVideoId("short"), false);
  for (const good of [
    videoUrl(id),
    videoUrl(id) + "&list=PL123&t=45s#frag",
    "https://youtu.be/" + id + "/",
    "https://youtu.be/" + id + "//",
    "https://m.youtube.com/shorts/" + id + "/",
    "https://music.youtube.com/watch?v=" + id,
    "  HTTPS://YOUTU.BE/" + id + "  ",
    "https://%79outu.be/" + id,
    "https://www.youtube.com/watch?list=1&v=" + id,
  ]) {
    assert.equal(youtubeId(good), id, "expected valid: " + good);
  }
  for (const bad of [
    "https://youtu.be/" + id + "///",
    "https://www.youtube.com/shorts/" + id + "//",
    "https://www.youtube.com/watch?v=" + id + "&v",
    "https://www.youtube.com/watch?v=" + id + "&%76=other",
    "https://www.youtube.com/watch?v=" + id + "&v=" + id,
    "https://evil.youtube.com/watch?v=" + id,
    "https://user:pass@youtu.be/" + id,
    "https://youtu.be:8443/" + id,
    "http://youtu.be/" + id,
    "just plain text",
    "",
  ]) {
    assert.equal(youtubeId(bad), null, "expected null: " + bad);
  }
});

// ---------------------------------------------------------------------------
// 4. checkQuote cold/warm cache & offset parity
// ---------------------------------------------------------------------------
test("checkQuote handles repeated warm lookups, source switches and boundary whitespace", () => {
  const docA = "Alpha   beta\r\n\t“It’s   ready.”  Gamma   delta.";
  const m1 = checkQuote(docA, `beta "It's ready."`);
  assert.deepEqual(m1, { start: 8, end: 30, exact: false });
  assert.equal(docA.slice(m1.start, m1.end), "beta\r\n\t“It’s   ready.”");
  // Query earlier offset after scanning further into docA
  const m2 = checkQuote(docA, "Alpha beta");
  assert.deepEqual(m2, { start: 0, end: 12, exact: false });
  assert.equal(docA.slice(m2.start, m2.end), "Alpha   beta");
  // Query later offset after earlier offset
  const m3 = checkQuote(docA, "Gamma delta.");
  assert.deepEqual(m3, { start: 32, end: 46, exact: false });
  assert.equal(docA.slice(m3.start, m3.end), "Gamma   delta.");
  // Switch to a fresh document without multi-whitespace runs
  const docB = "Single\nline “quote” here.";
  assert.deepEqual(checkQuote(docB, 'Single line "quote"'), { start: 0, end: 19, exact: false });
  assert.equal(checkQuote(docB, "not there"), null);
});

// ---------------------------------------------------------------------------
// 5. quoteReview & captionView DOM parity
// ---------------------------------------------------------------------------
function installMinimalDom() {
  class Node {
    constructor(tag) {
      this.tagName = tag;
      this.children = [];
      this.childNodes = [];
      this.attributes = new Map();
      this.className = "";
      this._text = "";
      this.hidden = false;
      this.value = "";
      this.scrollTop = 0;
      this.tabIndex = 0;
    }
    get textContent() {
      return this.childNodes.length
        ? this.childNodes.map((c) => (typeof c === "string" ? c : c.textContent)).join("")
        : this._text;
    }
    set textContent(v) {
      this._text = String(v ?? "");
      this.childNodes = [];
      this.children = [];
    }
    get childElementCount() { return this.children.length; }
    setAttribute(k, v) { this.attributes.set(k, String(v)); }
    getAttribute(k) { return this.attributes.get(k); }
    appendChild(n) {
      if (n?.tagName === "#fragment") {
        for (const c of n.childNodes) {
          this.childNodes.push(c);
          if (typeof c !== "string") this.children.push(c);
        }
        n.childNodes = [];
        n.children = [];
        return n;
      }
      this.childNodes.push(n);
      if (typeof n !== "string") this.children.push(n);
      return n;
    }
    append(...nodes) { for (const n of nodes) if (n != null) this.appendChild(n); }
    replaceChildren(...nodes) {
      this.childNodes = [];
      this.children = [];
      if (nodes.length) this.append(...nodes);
    }
    querySelector(sel) {
      for (const c of this.children) {
        if (c.tagName === sel) return c;
        const found = c.querySelector(sel);
        if (found) return found;
      }
      return null;
    }
    focus() {}
    remove() {}
  }
  const prevDoc = globalThis.document;
  globalThis.document = {
    createElement: (tag) => new Node(tag),
    createDocumentFragment: () => new Node("#fragment"),
  };
  return () => { globalThis.document = prevDoc; };
}

test("quoteReview preserves Unicode grapheme boundaries in long context previews", () => {
  const restore = installMinimalDom();
  try {
    const prefix = "Start " + "👨‍👩‍👧‍👦🇺🇸1️⃣".repeat(25) + " before ";
    const suffix = " after " + "e\u0301🚀👋🏻".repeat(25) + " end";
    const target = "“target   phrase”";
    const full = prefix + target + suffix;

    const details = quoteReview(() => full);
    const quote = details.children[2];
    const output = details.children[3];
    const context = details.children[4];

    quote.value = '"target phrase"';
    quote.oninput();
    assert.equal(output.textContent, "Formatting differs");
    assert.equal(context.hidden, false);

    // Verify exact parity with Intl.Segmenter on full slices
    const seg = new Intl.Segmenter();
    const { index, segment } = seg.segment(prefix).containing(prefix.length - 48 - 1);
    const expectedBefore = "…" + prefix.slice(index + segment.length);
    const expectedAfter = suffix.slice(0, seg.segment(suffix).containing(48).index) + "…";
    assert.equal(context.textContent, expectedBefore + target + expectedAfter);

    // Clearing quote hides context cleanly
    quote.value = "   ";
    quote.oninput();
    assert.equal(output.textContent, "");
    assert.equal(context.hidden, true);
  } finally {
    restore();
  }
});

test("captionView narrows and resets search and pages with Show more", () => {
  const restore = installMinimalDom();
  try {
    const cues = Array.from({ length: 130 }, (_, i) => ({
      ms: i * 1000,
      time: `00:${String(i % 60).padStart(2, "0")}`,
      text: i % 2 === 0 ? `Alpha item ${i}` : `Beta item ${i}`,
    }));
    const view = captionView("abcDE123_-4", { title: "Demo", cues, pasted: true }, () => document.createElement("a"));
    const search = view.children[1];
    const count = view.children[2];
    const list = view.children[3];
    const more = view.children[4];

    assert.equal(count.textContent, "130 captions");
    assert.equal(list.childElementCount, 50);
    assert.equal(more.hidden, false);

    // Incremental prefix narrowing
    search.value = "al";
    search.oninput();
    assert.equal(count.textContent, "65 captions");
    assert.equal(list.childElementCount, 50);

    search.value = "alpha item 10";
    search.oninput();
    assert.equal(count.textContent, "6 captions"); // 10, 100, 102, 104, 106, 108
    assert.equal(list.childElementCount, 6);
    assert.equal(more.hidden, true);

    // Backspace / broaden search
    search.value = "beta";
    search.oninput();
    assert.equal(count.textContent, "65 captions");
    assert.equal(list.childElementCount, 50);
    assert.equal(more.hidden, false);

    more.onclick();
    assert.equal(list.childElementCount, 65);
    assert.equal(more.hidden, true);

    // Clear search
    search.value = "";
    search.oninput();
    assert.equal(count.textContent, "130 captions");
    assert.equal(list.childElementCount, 50);
  } finally {
    restore();
  }
});

// ---------------------------------------------------------------------------
// 5. Regressions: results must match the pre-optimization code exactly
// ---------------------------------------------------------------------------
test("compactWorker mean pooling keeps the original float32 rounding", async () => {
  // A line longer than one 208-token window runs several windows with different row counts.
  const line = Array.from({ length: 300 }, (_, i) => (i % 3 ? "hi" : "hey")).join(" ");
  const inputs = ["hello world", line];
  const { result } = await invokeSerializedWorker("cluster", inputs);

  // Original algorithm: add each value divided by the row count straight into a
  // Float32Array, then divide by Math.hypot of the whole vector.
  const tokenizer = new globalThis.__TD_TEST_WORKER_MOCK__.Tokenizer();
  inputs.forEach((text, k) => {
    const { ids } = tokenizer.encode(text);
    const vector = new Float32Array(384);
    for (let pos = 1; pos < ids.length - 1; pos += 176) {
      const part = [ids[0], ...ids.slice(pos, Math.min(ids.length - 1, pos + 208)), ids.at(-1)];
      const rows = part.length;
      for (let j = 0; j < rows * 384; j++) {
        const value = Math.fround(((part[Math.floor(j / 384)] + (j % 384)) % 13) * 0.1 - 0.5);
        vector[j % 384] += value / rows;
      }
      if (pos + 208 >= ids.length - 1) break;
    }
    const norm = Math.hypot(...vector) || 1;
    assert.deepEqual(Array.from(result[k]), Array.from(vector.map((v) => v / norm)), `line ${k}`);
  });
});

test("pastedCaptions keeps a stamped line with U+2028 or U+2029 in its words as text", () => {
  for (const sep of ["\u2028", "\u2029"]) {
    assert.deepEqual(pastedCaptions("0:01 first\n0:05 second" + sep + "half"), [
      { ms: 1000, text: "first 0:05 second" + sep + "half" },
    ]);
  }
  // A separator right after the stamp is still whitespace.
  assert.deepEqual(pastedCaptions("0:05\u2028words"), [{ ms: 5000, text: "words" }]);
});

test("youtubeId accepts every link the URL parser maps to YouTube", () => {
  const id = "abcDE123_-4";
  for (const link of [
    "https:youtu.be/" + id,
    "https:/youtu.be/" + id,
    "https://\uff59\uff4f\uff55\uff54\uff55.\uff42\uff45/" + id,
    "https://you\u00adtu.be/" + id,
    "https://www.\uff59\uff4f\uff55\uff54\uff55\uff42\uff45.com/watch?v=" + id,
  ]) assert.equal(youtubeId(link), id, JSON.stringify(link));
  for (const text of ["https:youtu.be/" + id.slice(1), "hello there, no link here", "https://example.com/" + id])
    assert.equal(youtubeId(text), null, JSON.stringify(text));
});

test("quoteReview previews do not split a Prepend character from the next letter", () => {
  const restore = installMinimalDom();
  try {
    const prefix = "a".repeat(30) + "\u0600 " + "b".repeat(47);
    const suffix = "c".repeat(47) + "\u06001" + "d".repeat(20);
    const target = "target phrase";
    const details = quoteReview(() => prefix + target + suffix);
    const quote = details.children[2];
    const context = details.children[4];
    quote.value = target;
    quote.oninput();

    const seg = new Intl.Segmenter();
    const { index, segment } = seg.segment(prefix).containing(prefix.length - 48 - 1);
    const expectedBefore = "…" + prefix.slice(index + segment.length);
    const expectedAfter = suffix.slice(0, seg.segment(suffix).containing(48).index) + "…";
    assert.equal(expectedBefore, "…" + "b".repeat(47));
    assert.equal(expectedAfter, "c".repeat(47) + "…");
    assert.equal(context.textContent, expectedBefore + target + expectedAfter);
  } finally {
    restore();
  }
});
