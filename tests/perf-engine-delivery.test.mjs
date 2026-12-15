import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import vm from "node:vm";
import { installDelivery } from "../src/tools/delivery.js";
import { makeWorker } from "../src/tools/engine-runtime.js";
import { infer, joinWindow } from "../src/tools/inference.js";
import { createEngine, onlySmallVoiceCached, preferSmallVoice, recordVoiceSpeed, deferVoiceDownload } from "../src/tools/engine.js";
import { canCompile, diagnostics, recordBlock } from "../src/tools/capabilities.js";

const STRIDE = 4 * 1024 * 1024;
const sha = data => createHash("sha256").update(data).digest();
const TEST_URL = "https://huggingface.co/onnx-community/test/resolve/main/weights";

function makeLock(data) {
  const parts = [];
  for (let i = 0; i < data.length; i += STRIDE) {
    parts.push(sha(data.subarray(i, Math.min(i + STRIDE, data.length))).toString("base64"));
  }
  return {
    test: {
      revision: "pinned",
      files: {
        weights: { bytes: data.length, parts, sha256: sha(data).toString("hex") },
      },
    },
  };
}

test("installDelivery and joinWindow are 100% self-contained when serialized via .toString()", async () => {
  const standaloneInstall = new Function("return " + installDelivery.toString())();
  assert.equal(typeof standaloneInstall, "function");

  const data = Buffer.alloc(STRIDE + 19, 0x5a);
  data[0] = 1;
  data[STRIDE] = 2;
  const stats = {};
  const scope = {
    fetch: () => new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(0)); // empty chunk
        controller.enqueue(data.subarray(0, STRIDE)); // exact block fast path
        controller.enqueue(new Uint8Array(0)); // empty chunk
        controller.enqueue(data.subarray(STRIDE)); // exact final block fast path
        controller.close();
      },
    })),
  };
  standaloneInstall(makeLock(data), scope, stats);

  const res = await scope.fetch(TEST_URL);
  assert.deepEqual(Buffer.from(await res.arrayBuffer()), data);
  assert.equal(stats.transfer_kb, data.length / 1024);
  assert.ok(stats.download_ms >= 0 && stats.verify_ms > 0);
  assert.equal(stats.mirror_fallback, undefined);

  const standaloneJoin = new Function("return " + joinWindow.toString())();
  const words = [{ start: 23.0, end: 23.4, text: "Hello" }, { start: 23.5, end: 23.9, text: "World" }];
  standaloneJoin(words, [{ start: 23.52, end: 23.92, text: "world" }, { start: 24.1, end: 24.5, text: "next" }], 24);
  assert.deepEqual(words.map(w => w.text), ["Hello", "world", "next"]);
});

test("delivery rejects single-bit corruption across block boundaries and oversized multi-block chunks", async () => {
  const data = Buffer.alloc(2 * STRIDE + 17, 0x33);
  for (let i = 0; i < data.length; i += 4096) data[i] = i & 255;

  // Oversized single chunk spanning all 3 blocks (zero-copy subarray fast path)
  {
    const scope = { fetch: () => new Response(data) };
    installDelivery(makeLock(data), scope);
    assert.deepEqual(Buffer.from(await (await scope.fetch(TEST_URL)).arrayBuffer()), data);
  }

  // Flip 1 bit in block 0, block 1, and block 2
  for (const pos of [0, STRIDE - 1, STRIDE, 2 * STRIDE - 1, 2 * STRIDE, data.length - 1]) {
    const bad = Buffer.from(data);
    bad[pos] ^= 1;
    const scope = { fetch: () => new Response(bad) };
    installDelivery(makeLock(data), scope);
    await assert.rejects((await scope.fetch(TEST_URL)).arrayBuffer(), /Corrupt model download/);
  }
});

test("delivery header fast paths preserve exact Headers semantics for probes, duplicates, auth and empty headers", async () => {
  const data = Buffer.from("voice");
  const passthroughs = [];
  const scope = {
    fetch: (input, opts) => {
      const url = typeof input === "string" ? input : input?.url;
      if (url === TEST_URL) {
        passthroughs.push({ input, opts });
        return Promise.resolve("passthrough");
      }
      return Promise.resolve(new Response(data));
    },
  };
  installDelivery(makeLock(data), scope);

  // Range probe with plain object, Headers instance, and tuple array
  for (const headers of [{ Range: "bytes=0-0" }, { range: " bytes=0-0 " }, new Headers({ Range: "bytes=0-0" }), [["Range", "bytes=0-0"]]]) {
    const res = await scope.fetch(TEST_URL, { headers });
    assert.equal(res.headers.get("content-length"), "5");
  }
  assert.equal(passthroughs.length, 0);

  // Duplicate range header or authorization must pass through
  assert.equal(await scope.fetch(TEST_URL, { headers: { range: "bytes=0-0", Range: "bytes=1-2" } }), "passthrough");
  assert.equal(await scope.fetch(TEST_URL, { headers: { Range: "bytes=0-0", Authorization: "Bearer tok" } }), "passthrough");
  assert.equal(await scope.fetch(TEST_URL, { headers: new Headers({ Range: "bytes=0-0", Authorization: "Bearer tok" }) }), "passthrough");
  assert.equal(passthroughs.length, 3);

  // Empty plain object, empty Headers, and undefined headers download verified bytes
  for (const headers of [undefined, {}, new Headers()]) {
    const res = await scope.fetch(TEST_URL, headers === undefined ? undefined : { headers });
    assert.equal(await res.text(), "voice");
  }
});

test("makeWorker caches immutable Blobs and emits valid standalone scripts", async () => {
  const blobs = [];
  const restore = { url: URL.createObjectURL, revoke: URL.revokeObjectURL, worker: globalThis.Worker };
  URL.createObjectURL = value => { blobs.push(value); return "blob:test"; };
  URL.revokeObjectURL = () => {};
  globalThis.Worker = class { constructor(url) { this.url = url; } };
  try {
    makeWorker(null);
    makeWorker(null);
    const compact = function customCompact() { return 1; };
    makeWorker(compact);
    makeWorker(compact);
  } finally {
    URL.createObjectURL = restore.url;
    URL.revokeObjectURL = restore.revoke;
    globalThis.Worker = restore.worker;
  }
  assert.equal(blobs.length, 4);
  assert.equal(blobs[0], blobs[1], "default worker Blob is reused");
  assert.equal(blobs[2], blobs[3], "compact worker Blob is reused");
  assert.notEqual(blobs[0], blobs[2]);
  const src0 = await blobs[0].text();
  const src2 = await blobs[2].text();
  assert.doesNotThrow(() => new vm.Script(src0));
  assert.doesNotThrow(() => new vm.Script(src2));
});

test("infer caches worker Blobs and transfers only caller-unretained buffers", async () => {
  const blobs = [];
  const transfers = [];
  const restore = { url: URL.createObjectURL, revoke: URL.revokeObjectURL, worker: globalThis.Worker };
  URL.createObjectURL = value => { blobs.push(value); return "blob:test"; };
  URL.revokeObjectURL = () => {};
  globalThis.Worker = class {
    postMessage(data, transfer) {
      transfers.push({ type: data.type, transfer });
      structuredClone(data, transfer ? { transfer } : undefined);
      queueMicrotask(() => this.onmessage?.({ data: { result: "ok" } }));
    }
    terminate() {}
  };
  const ctx = { signal: new AbortController().signal, status() {} };
  try {
    await infer(ctx, "cluster", ["a"]);
    await infer(ctx, "cluster", ["b"]);
    assert.equal(blobs[0], blobs[1], "compact worker script Blob is cached");

    await infer(ctx, "handwriting", "blob:1");
    await infer(ctx, "handwriting", "blob:2");
    assert.equal(blobs[2], blobs[3], "workflow worker script Blob is cached");

    const traceRgb = new Uint8ClampedArray(64);
    await infer(ctx, "trace", { width: 4, height: 4, rgb: traceRgb });
    assert.equal(traceRgb.byteLength, 0, "trace transfers rgb buffer");

    const upscaleRgb = new Uint8ClampedArray(64);
    await infer(ctx, "upscale", { width: 4, height: 4, rgb: upscaleRgb });
    assert.equal(upscaleRgb.byteLength, 0, "upscale transfers rgb buffer");

    const eraseRgb = new Uint8ClampedArray(64);
    eraseRgb[0] = 42;
    const eraseMask = new Uint8Array(16);
    await infer(ctx, "erase", { width: 4, height: 4, rgb: eraseRgb, mask: eraseMask });
    assert.equal(eraseRgb.byteLength, 64, "erase MUST retain rgb buffer for compositing");
    assert.equal(eraseRgb[0], 42);
    assert.equal(eraseMask.byteLength, 0, "erase transfers mask buffer");

    const turnsPcm = new Float32Array(32);
    turnsPcm[0] = 0.5;
    await infer(ctx, "speaker-turns", turnsPcm);
    assert.equal(turnsPcm.byteLength, 128, "speaker-turns MUST retain pcm for audio playback");

    // Verify speech and cutout scripts parse cleanly as standalone JS
    await infer(ctx, "speech", new Float32Array(16));
    await infer(ctx, "cutout", "blob:img");
    const speechSrc = await blobs.at(-2).text();
    const cutoutSrc = await blobs.at(-1).text();
    assert.doesNotThrow(() => new vm.Script(speechSrc));
    assert.doesNotThrow(() => new vm.Script(cutoutSrc));
  } finally {
    URL.createObjectURL = restore.url;
    URL.revokeObjectURL = restore.revoke;
    globalThis.Worker = restore.worker;
  }
});

test("engine memoizes WebGPU adapter probes per navigator.gpu and preserves cache & storage semantics", async t => {
  const oldNav = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const oldStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const oldCaches = Object.getOwnPropertyDescriptor(globalThis, "caches");
  t.after(() => {
    if (oldNav) Object.defineProperty(globalThis, "navigator", oldNav); else delete globalThis.navigator;
    if (oldStorage) Object.defineProperty(globalThis, "localStorage", oldStorage); else delete globalThis.localStorage;
    if (oldCaches) Object.defineProperty(globalThis, "caches", oldCaches); else delete globalThis.caches;
  });

  let probes = 0;
  const gpu = { requestAdapter: async () => { probes++; return { info: { isFallbackAdapter: false } }; } };
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { gpu, userAgent: "Mozilla/5.0", platform: "MacIntel", maxTouchPoints: 0, deviceMemory: 16 },
  });
  const e1 = createEngine("voice");
  const e2 = createEngine("voice");
  assert.equal(await e1.canAccelerate(), true);
  assert.equal(await e2.canAccelerate(), true);
  assert.equal(probes, 1, "shared navigator.gpu only probes adapter once");

  // New navigator.gpu probes freshly
  let probes2 = 0;
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { gpu: { requestAdapter: async () => { probes2++; return null; } }, userAgent: "Mozilla/5.0" },
  });
  assert.equal(await createEngine("voice").canAccelerate(), false);
  assert.equal(probes2, 1);

  assert.equal(deferVoiceDownload({ effectiveType: "4g", saveData: false }), false);
  assert.equal(deferVoiceDownload({ effectiveType: "3g", saveData: false }), true);
  assert.equal(deferVoiceDownload({ effectiveType: "4g", saveData: true }), true);

  let raw = null;
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: () => raw, setItem: (_, v) => { raw = v; } },
  });
  assert.equal(preferSmallVoice(null), false);
  recordVoiceSpeed("small", 200, 2);
  recordVoiceSpeed("fast", 500, 2);
  assert.equal(preferSmallVoice(null), true);
  raw = JSON.stringify({ small: 200, fast: 200 });
  assert.equal(preferSmallVoice(null), false);

  const root = "https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/onnx/";
  const entries = [{ url: root + "model_quantized.onnx" }];
  Object.defineProperty(globalThis, "caches", {
    configurable: true,
    value: { open: async () => ({ keys: async () => entries }) },
  });
  assert.equal(await onlySmallVoiceCached(), true);
  entries.push({ url: root + "model.onnx" });
  assert.equal(await onlySmallVoiceCached(), false);
});

test("capabilities diagnostics format stays unchanged", () => {
  globalThis.self ??= globalThis;
  globalThis.top ??= globalThis;
  assert.equal(typeof canCompile(), "boolean");
  const text = diagnostics(false, true);
  const lines = text.split("\n");
  assert.equal(lines.length, 6);
  assert.equal(lines[0], "ToolDrawer 0.4.1");
  assert.match(lines[1], /^View: (MCP|browser|embedded)$/);
  assert.match(lines[2], /^WebAssembly: (available|blocked)$/);
  assert.match(lines[3], /^Cache API: (present|unavailable)$/);
  assert.equal(lines[4], "Send to chat: supported");
  recordBlock("voice", "wasm-blocked");
  assert.equal(diagnostics(true, false).split("\n")[5], "Last issue: voice / wasm-blocked");
});
