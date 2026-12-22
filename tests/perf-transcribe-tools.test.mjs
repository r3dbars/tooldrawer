import test from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { registerHooks } from "node:module";
import { createHash } from "node:crypto";
import { compactScript, compactWorker, UPSCALE_MODEL } from "../src/tools/compact-worker.js";
import { checkQuote } from "../src/tools/quote.js";

test("compactWorker serializes via toString() with zero external references", () => {
  const src = compactWorker.toString();
  assert.match(src, /^function compactWorker\s*\(/, "must remain a FunctionDeclaration for compact-chat");
  assert.ok(src.includes("tooldrawer-compact-v1"), "must keep cache marker literal for compact-chat");

  const rebuilt = new Function("return " + src)();
  assert.equal(typeof rebuilt, "function");

  const sandbox = { self: {} };
  runInNewContext("(" + src + ")()", sandbox);
  assert.equal(typeof sandbox.self.onmessage, "function");
});

const ORT_URL = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.23.2/dist/ort.wasm.min.mjs";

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
      async create(bytes) {
        const tag = new TextDecoder().decode(bytes);
        return {
          async run(feeds) {
            if (tag === "enhance") {
              // Compact 4x model stand-in: each input pixel fills its 4x4 block.
              const [, , h, w] = feeds.input.dims, d = feeds.input.data;
              const out = new Float32Array(3 * 16 * h * w);
              for (let c = 0; c < 3; c++)
                for (let y = 0; y < 4 * h; y++)
                  for (let x = 0; x < 4 * w; x++) out[c * 16 * h * w + y * 4 * w + x] = d[c * h * w + (y >> 2) * w + (x >> 2)];
              return { output: { data: out } };
            }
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
          },
        };
      },
    },
  },
};

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === ORT_URL) return { shortCircuit: true, url: "td-mock:ort" };
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === "td-mock:ort") {
      return {
        shortCircuit: true,
        format: "module",
        source: "export default globalThis.__TD_TEST_WORKER_MOCK__.ort; export const { env, Tensor, InferenceSession } = globalThis.__TD_TEST_WORKER_MOCK__.ort;",
      };
    }
    return nextLoad(url, context);
  },
});

async function invokeSerializedWorker(type, input) {
  const prevSelf = globalThis.self;
  const prevCaches = globalThis.caches;
  const prevFetch = globalThis.fetch;
  const cacheMap = new Map();
  let finalMsg = null;
  let finalTransfer = null;

  globalThis.self = {
    postMessage(msg, transfer) {
      if ("result" in msg || "error" in msg) {
        finalMsg = msg;
        finalTransfer = transfer ?? [];
      }
    },
  };
  globalThis.caches = {
    async open() {
      return {
        async match(k) { return cacheMap.get(k); },
        async put(k, v) { cacheMap.set(k, v); },
      };
    },
  };
  const small = new TextEncoder().encode("upscale");
  globalThis.fetch = async (url) => {
    if (url.endsWith("super-resolution-10.onnx")) return new Response(small);
    assert.ok(url.endsWith("realesr-general-x4v3-onnx/resolve/0e95d93e454cf6b5de9bdf5a1c9e7ec340d38231/onnx/model.onnx"), url);
    return globalThis.__TD_TEST_WORKER_MOCK__.failCompact ? new Response(null, { status: 404 }) : new Response("enhance");
  };

  try {
    // The real program, its small model pinned to the stand-in above.
    const digest = createHash("sha256").update(small);
    const hex = digest.copy().digest("hex"), pinned = Buffer.from(UPSCALE_MODEL.integrity.slice(7), "base64").toString("hex");
    (0, eval)(compactScript(type).replaceAll(UPSCALE_MODEL.integrity, "sha256-" + digest.digest("base64")).replaceAll(pinned, hex)
      .replaceAll(`"bytes":${UPSCALE_MODEL.bytes}`, `"bytes":${small.length}`));
    await globalThis.self.onmessage({ data: { type, input } });
    if (finalMsg?.error) throw new Error(finalMsg.error);
    return { result: finalMsg?.result, transfer: finalTransfer };
  } finally {
    globalThis.self = prevSelf;
    globalThis.caches = prevCaches;
    globalThis.fetch = prevFetch;
  }
}

test("serialized compactWorker preserves pixel math and Transferables for upscale", async () => {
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
  globalThis.__TD_TEST_WORKER_MOCK__.failCompact = true;
  try {
    const fell = await invokeSerializedWorker("upscale", { width: upW, height: upH, rgb: upRgb });
    assert.deepEqual([fell.result.model, fell.result.backend, fell.result.fallback], ["quick", "wasm", true]);
    assert.equal(fell.result.pixels.length, upW * upH * 9);
  } finally {
    globalThis.__TD_TEST_WORKER_MOCK__.failCompact = false;
  }
  // Verify pixel (2, 1) matches expected luma across its 3x3 block
  const pIdx = 1 * upW + 2;
  const expectedLuma = new Uint8ClampedArray([
    Math.fround((0.299 * upRgb[pIdx * 4] + 0.587 * upRgb[pIdx * 4 + 1] + 0.114 * upRgb[pIdx * 4 + 2]) / 255) * 255,
  ])[0];
  assert.equal(up.result[(1 * 3 + 1) * (upW * 3) + (2 * 3 + 1)], expectedLuma);
});

test("checkQuote handles repeated warm lookups, source switches and boundary whitespace", () => {
  const docA = "Alpha   beta\r\n\t“It’s   ready.”  Gamma   delta.";
  const m1 = checkQuote(docA, `beta "It's ready."`);
  assert.deepEqual(m1, { start: 8, end: 30, exact: false });
  assert.equal(docA.slice(m1.start, m1.end), "beta\r\n\t“It’s   ready.”");
  const m2 = checkQuote(docA, "Alpha beta");
  assert.deepEqual(m2, { start: 0, end: 12, exact: false });
  assert.equal(docA.slice(m2.start, m2.end), "Alpha   beta");
  const m3 = checkQuote(docA, "Gamma delta.");
  assert.deepEqual(m3, { start: 32, end: 46, exact: false });
  assert.equal(docA.slice(m3.start, m3.end), "Gamma   delta.");
  const docB = "Single\nline “quote” here.";
  assert.deepEqual(checkQuote(docB, 'Single line "quote"'), { start: 0, end: 19, exact: false });
  assert.equal(checkQuote(docB, "not there"), null);
});
