// A connection that keeps dying after the headers. Delivery may not change
// hosts once a stream is handed over, so a later load asks the pinned source
// first. These run the real worker programs with a stand-in library and
// synthetic files, and count every address they ask for.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import vm from "node:vm";
import { installDelivery } from "../src/tools/delivery.js";
import { createEngine } from "../src/tools/engine.js";
import { hostChoice } from "../src/tools/host-choice.js";
import { infer } from "../src/tools/inference.js";
import { onDiagnostic } from "../src/ui/metrics.js";

const STRIDE = 4 * 1024 * 1024;
const sha = data => createHash("sha256").update(data).digest();
const data = Buffer.alloc(2 * STRIDE + 37, 42);
data.fill(7, STRIDE);
const hash = sha(data).toString("hex");
const object = `https://models.tooldrawer.app/v1/${hash}.bin`;
const entry = extra => ({
  bytes: data.length, sha256: hash,
  parts: [0, STRIDE, 2 * STRIDE].map(at => sha(data.subarray(at, at + STRIDE)).toString("base64")), ...extra,
});
const source = (repo, file) => `https://huggingface.co/onnx-community/${repo}/resolve/pinned/${file}`;

// One good block, then the connection dies.
const dying = () => {
  let sent = false;
  return new Response(new ReadableStream({
    pull(stream) {
      if (sent) return stream.error(new TypeError("network error"));
      sent = true;
      stream.enqueue(data.subarray(0, STRIDE + 5));
    },
  }));
};
const fromOurs = url => url.startsWith("https://models.tooldrawer.app/");

function delivery(stats, fetch, extra) {
  const calls = [], scope = { caches: { open: async () => ({}) }, fetch: (url, options) => { calls.push(url); return fetch(url, options); } };
  installDelivery({ test: { revision: "pinned", files: { weights: entry(extra) } } }, scope, stats);
  return { calls, load: options => scope.fetch("https://huggingface.co/onnx-community/test/resolve/main/weights", options) };
}

test("two dropped loads ask the source next, and a third starts over", () => {
  const host = hostChoice();
  assert.equal(host.backup, undefined);
  host.failed("mirror_network");
  host.failed(undefined);
  assert.equal(host.backup, undefined, "one drop, and a failure of another kind");
  host.failed("truncated");
  assert.equal(host.backup, "truncated");
  host.failed("mirror_network");
  assert.equal(host.backup, undefined, "the source died too");
  host.failed("mirror_network");
  host.loaded();
  host.failed("mirror_network");
  assert.equal(host.backup, undefined, "a load that worked clears the count");
  for (const label of ["see https://example.com", 5, null]) host.failed(label);
  assert.equal(host.backup, undefined, "only fixed labels count");
});

test("a stream that dies says why, and never changes hosts itself", async () => {
  const stats = {}, { calls, load } = delivery(stats, dying);
  await assert.rejects((await load()).arrayBuffer(), TypeError);
  assert.deepEqual(calls, [object]);
  assert.equal(stats.dropped, "mirror_network");
  assert.equal(stats.mirror_fallback, undefined);
});

test("a cancelled stream is not a dropped one", async () => {
  const stats = {}, controller = new AbortController();
  const { load } = delivery(stats, (_, { signal }) => new Response(new ReadableStream({
    start(stream) { signal.addEventListener("abort", () => stream.error(signal.reason)); },
  })));
  const body = (await load({ signal: controller.signal })).arrayBuffer();
  controller.abort();
  await assert.rejects(body, { name: "AbortError" });
  assert.equal(stats.dropped, undefined);
});

test("with a backup reason the pinned source is asked first, still checked, with our copies behind it", async () => {
  const pinned = source("test", "weights");
  const good = { backup: "truncated" }, first = delivery(good, () => new Response(data), { gzip: 9 });
  assert.deepEqual(Buffer.from(await (await first.load()).arrayBuffer()), data);
  assert.deepEqual(first.calls, [pinned]);
  assert.equal(good.fallback_reason, "truncated");
  assert.equal(good.mirror_fallback, true);

  const bad = Buffer.from(data);
  bad[STRIDE + 1] ^= 1;
  const altered = delivery({ backup: "truncated" }, () => new Response(bad));
  await assert.rejects((await altered.load()).arrayBuffer(), { code: "hash_mismatch" });
  assert.deepEqual(altered.calls, [pinned]);

  const down = delivery({ backup: "truncated" }, url => url === pinned ? new Response("busy", { status: 503 }) : new Response(data), { gzip: 9 });
  assert.deepEqual(Buffer.from(await (await down.load()).arrayBuffer()), data);
  assert.deepEqual(down.calls, [pinned, object + ".gz"]);
});

// Runs each worker's real program in its own context.
function workers(t, files, fetch, library) {
  const calls = [], blobs = new Map(), old = { create: URL.createObjectURL, revoke: URL.revokeObjectURL };
  let count = 0;
  URL.createObjectURL = blob => { blobs.set("blob:" + ++count, blob); return "blob:" + count; };
  URL.revokeObjectURL = () => {};
  class Worker {
    #seen = [];
    constructor(url) {
      const post = message => queueMicrotask(() => {
        if (this.stopped) return;
        for (const f of this.#seen) f({ data: message });
        this.onmessage?.({ data: message });
      });
      const self = this.self = {
        postMessage: post, caches: { open: async () => ({ match: async () => undefined, keys: async () => [], put: async () => {} }) },
        fetch: (address, options) => { calls.push(String(address)); return fetch(String(address), options); },
      };
      this.booted = blobs.get(url).text().then(text => vm.runInNewContext(
        text.replace(/const files = .*;\n/, () => `const files = ${JSON.stringify(files)};\n`).replace(/\bimport\(/g, "importLibrary("),
        { self, caches: self.caches, importLibrary: async () => library(self), performance, navigator: { hardwareConcurrency: 4 }, crypto, Response, Headers,
          ReadableStream, AbortController, DOMException, Uint8Array, TypeError, Error, btoa, setTimeout, clearTimeout, console }));
    }
    addEventListener(_, f) { this.#seen.push(f); }
    postMessage(message) { this.booted.then(() => this.self.onmessage({ data: message })); }
    terminate() { this.stopped = true; }
  }
  const previous = Object.getOwnPropertyDescriptor(globalThis, "Worker");
  Object.defineProperty(globalThis, "Worker", { value: Worker, configurable: true });
  t.after(() => {
    URL.createObjectURL = old.create;
    URL.revokeObjectURL = old.revoke;
    previous ? Object.defineProperty(globalThis, "Worker", previous) : delete globalThis.Worker;
  });
  return calls;
}
const ready = t => {
  const seen = [];
  t.after(onDiagnostic(e => { if (e.event === "model_load" && e.action === "ready") seen.push(e.fields); }));
  return seen;
};

test("Remove Background finishes on the second Retry when our host keeps dying", async t => {
  const repo = "ormbg-ONNX", file = "onnx/model_quantized.onnx", loads = ready(t);
  let bytes;
  const calls = workers(t, { [repo]: { revision: "pinned", files: { [file]: entry({ gzip: 9 }) } } },
    url => fromOurs(url) ? dying() : new Response(data),
    self => ({
      env: { backends: { onnx: { wasm: { wasmPaths: {} } } } },
      // The worker runs the pipeline's processor and model itself to keep the 1024 px mask.
      RawImage: {
        read: async () => ({ channels: 3, clone: () => ({ putAlpha: () => ({ width: 1, height: 1, data: [0, 0, 0, 255], channels: 4, toBlob: async () => "cutout" }) }) }),
        fromTensor: () => ({ resize: async () => ({}) }),
      },
      pipeline: async (_, model) => {
        bytes = Buffer.from(await (await self.fetch(`https://huggingface.co/${model}/resolve/main/${file}`)).arrayBuffer());
        const item = { data: new Float32Array(1), mul_() { return this; }, to: () => ({ dims: [1, 1, 1], data: new Uint8Array(1) }) };
        return {
          processor: async () => ({ pixel_values: {} }),
          model: Object.assign(async () => ({ alphas: [item] }), { sessions: { model: { inputNames: ["pixel_values"], outputNames: ["alphas"] } } }),
        };
      },
    }));
  const attempt = () => infer({ signal: new AbortController().signal, status() {}, tool: { id: "cutout" } }, "cutout", "photo");
  await assert.rejects(attempt());
  await assert.rejects(attempt());
  assert.equal(await attempt(), "cutout");
  assert.deepEqual(bytes, data);
  assert.deepEqual(calls, [object + ".gz", object + ".gz", source(repo, file)]);
  assert.equal(loads.at(-1).fallback_reason, "mirror_network");
});

test("Voice finishes on the first Retry, after the engine's own second try", async t => {
  const repo = "Kokoro-82M-v1.0-ONNX", file = "onnx/model_quantized.onnx", loads = ready(t);
  const small = "0".repeat(64), files = { [repo]: { revision: "pinned", files: {
    [file]: entry({ gzip: 9, compact: { bytes: data.length, parts: entry().parts, sha256: small, decoded: small } }),
    "voices/af_heart.bin": { bytes: 1, sha256: "", parts: [""] },
  } } };
  let bytes;
  const calls = workers(t, files, url => fromOurs(url) ? dying() : new Response(data), self => ({
    env: {}, KokoroTTS: { from_pretrained: async model => {
      bytes = Buffer.from(await (await self.fetch(`https://huggingface.co/${model}/resolve/main/${file}`)).arrayBuffer());
      return { generate: async () => ({ audio: new Float32Array(2400).fill(0.1), sampling_rate: 24000 }) };
    } },
  }));
  const engine = createEngine("voice"), script = { text: "Hello.", voice: "af_heart" };
  await assert.rejects(engine.run(script));
  assert.ok((await engine.run(script)).audio.length);
  assert.deepEqual(bytes, data);
  const compact = `https://models.tooldrawer.app/v1/${small}.bin`;
  assert.deepEqual(calls, [compact, object + ".gz", compact, object + ".gz", compact, source(repo, file)]);
  assert.equal(loads.at(-1).fallback_reason, "mirror_network");
  engine.clear();
});
