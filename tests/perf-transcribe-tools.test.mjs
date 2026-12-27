import test from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { registerHooks } from "node:module";
import { createHash } from "node:crypto";
import { compactScript, compactWorker } from "../src/tools/compact-worker.js";
import { webUpscaler } from "../src/tools/real-upscale.js";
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
      async create() {
        return {
          inputNames: ["input"],
          outputNames: ["output"],
          async run(feeds) {
            const { data: tile, dims: [, , high, wide] } = feeds.input;
            const n = high * wide, out = new Float32Array(48 * n);
            for (let c = 0; c < 3; c++) for (let y = 0; y < 4 * high; y++) for (let x = 0; x < 4 * wide; x++)
              out[16 * c * n + y * 4 * wide + x] = tile[c * n + (y >> 2) * wide + (x >> 2)];
            return { output: { data: out } };
          },
          async release() {},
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
  const bytes = new Uint8Array(webUpscaler.bytes);
  globalThis.fetch = async (url) => {
    const payload = String(url).includes("ort-wasm") ? new Uint8Array(webUpscaler.runtimeBytes) : bytes;
    return new Response(payload, { status: 200 });
  };

  try {
    // The real program, pinned to the stand-in model above.
    (0, eval)(compactScript().replace(webUpscaler.integrity, "sha256-" + createHash("sha256").update(bytes).digest("base64"))
      .replace(`"bytes":${webUpscaler.bytes}`, `"bytes":${bytes.length}`));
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
  const up = await invokeSerializedWorker("upscale", { width: upW, height: upH, rgb: upRgb });
  assert.ok(up.result instanceof Uint8ClampedArray);
  assert.equal(up.result.length, upW * upH * 48);
  assert.deepEqual(up.transfer, [up.result.buffer]);
  const pIdx = 1 * upW + 2;
  const dst = ((1 * 4 + 2) * (upW * 4) + (2 * 4 + 2)) * 3;
  assert.equal(up.result[dst], upRgb[pIdx * 4]);
  assert.equal(up.result[dst + 1], upRgb[pIdx * 4 + 1]);
  assert.equal(up.result[dst + 2], upRgb[pIdx * 4 + 2]);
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
