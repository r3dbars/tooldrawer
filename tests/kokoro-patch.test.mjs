import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { brotliDecompressSync } from "node:zlib";
import { cachedKokoroQ8 } from "../src/tools/kokoro-patch.js";
import lock from "../src/tools/model-files.json" with { type: "json" };

const files = lock["Kokoro-82M-v1.0-ONNX"].files;
const fp = files["onnx/model.onnx"], q8 = files["onnx/model_quantized.onnx"];
const wire = readFileSync(new URL("../public/voice/32c7d09e86ad.br", import.meta.url));
const patch = brotliDecompressSync(wire);

test("Kokoro patch is pinned and sent only for an accessible base and explicit Q8 load", async () => {
  assert.equal(wire.length, 56487);
  const calls = [];
  const scope = {crypto, fetch: url => calls.push(url)};
  const run = () => cachedKokoroQ8(q8.sha256, scope);
  assert.equal(await run(), undefined);
  scope.caches = {open: async () => ({match: async () => undefined})};
  assert.equal(await run(), undefined);
  Object.defineProperty(scope, "caches", {get() { calls.push("denied"); throw Error("opaque"); }});
  await cachedKokoroQ8(fp.sha256, scope);
  scope.onlyCachedModels = true;
  await run();
  assert.deepEqual(calls, []);
  scope.onlyCachedModels = false;
  assert.equal(await run(), undefined);
  assert.deepEqual(calls, ["denied"]);
});

function fixture(base, response) {
  const calls = [];
  const scope = {
    crypto,
    caches: {open: async name => ({match: async url => {
      calls.push([name,url]);
      return new Response(base);
    }})},
    fetch: async (url, opts) => {
      calls.push([url, opts.credentials, opts.referrerPolicy, opts.integrity]);
      return response(opts.signal);
    },
  };
  return {run: signal => cachedKokoroQ8(q8.sha256,scope,signal), calls};
}

test("even without native integrity enforcement, corrupt patch bytes cannot drive conversion", async () => {
  const bad = Buffer.from(patch);
  bad[bad.length-1] ^= 1;
  let cancelled = false, read = false;
  const base = new ReadableStream({pull(){read=true;},cancel(){cancelled=true;}},{highWaterMark:0});
  const {run,calls} = fixture(base, () => new Response(bad));
  assert.equal(await run(), undefined);
  assert.equal(read, false);
  assert.equal(cancelled, true);
  assert.deepEqual(calls, [
    ["transformers-cache","https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/onnx/model.onnx"],
    ["https://tooldrawer.app/voice/32c7d09e86ad.bin","omit","no-referrer",
      "sha256-"+createHash("sha256").update(patch).digest("base64")],
  ]);
});

test("a bad base of the right length never produces usable weights", async () => {
  const chunk = new Uint8Array(1024*1024);
  let remaining = fp.bytes;
  const body = new ReadableStream({pull(controller) {
    const part = chunk.subarray(0, remaining);
    controller.enqueue(part);
    remaining -= part.length;
    if (!remaining) controller.close();
  }});
  const {run} = fixture(body, () => new Response(patch));
  assert.equal(await run(), undefined);
  assert.equal(remaining, 0);
});

test("cancelling the conversion aborts the patch request without a fallback download", async () => {
  const controller = new AbortController();
  let aborted = false;
  const {run} = fixture(new Uint8Array(1), signal => {
    controller.abort();
    aborted = signal.aborted;
    signal.throwIfAborted();
  });
  await assert.rejects(run(controller.signal), {name:"AbortError"});
  assert.equal(aborted, true);
});
