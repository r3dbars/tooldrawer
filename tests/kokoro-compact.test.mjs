import { DOWNLOAD_SIZE } from "../src/tools/drawers.js";
import test from "node:test";
import { deflateRawSync } from "node:zlib";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { installDelivery } from "../src/tools/delivery.js";
import { withBuildFiles } from "./build-output.mjs";
import { decodeKokoroCompact } from "../src/tools/kokoro-compact.js";
import { cachedKokoroQ8 } from "../src/tools/kokoro-patch.js";
import lock from "../src/tools/model-files.json" with { type: "json" };

import { sha256, stride, parts as earlyParts } from "../src/tools/kokoro-js/early-pins.js";

const STRIDE = 4194304;
const R2 = "https://models.tooldrawer.app/v1/";
const HF = "https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/";
const kokoro = lock["Kokoro-82M-v1.0-ONNX"].files;
const fp = kokoro["onnx/model.onnx"], q8 = kokoro["onnx/model_quantized.onnx"];
const sha = data => createHash("sha256").update(data).digest();
const hex = data => sha(data).toString("hex");
const partsOf = data => {
  const parts = [];
  for (let i = 0; i < data.length; i += STRIDE) parts.push(sha(data.subarray(i, i + STRIDE)).toString("base64"));
  return parts;
};

// Local copies of the compact objects: KOKORO_COMPACT_DIR holding either the
// research names or <sha256>.bin, or `npm run models -- --cache` output.
function localCompact(file, researchName) {
  const dirs = [process.env.KOKORO_COMPACT_DIR, "dist/qa-models"].filter(Boolean);
  for (const dir of dirs) {
    for (const name of [researchName, file.compact.sha256 + ".bin"]) {
      const path = dir + "/" + name;
      if (existsSync(path)) return new Uint8Array(readFileSync(path));
    }
  }
}
const SKIP = "compact Kokoro files not found. Set KOKORO_COMPACT_DIR to a folder with v5.tdk and " +
  "q8small_v2.tdk (or <sha256>.bin), or run `npm run models -- --cache` after they are published";
// Real-file checks skip with a reason by default. REQUIRE_COMPACT=1 turns a
// missing input into a failure, so a run meant to cover them cannot pass empty.
const REQUIRE = process.env.REQUIRE_COMPACT === "1";
const skipUnless = (present, reason) =>
  present || REQUIRE ? false : "SKIPPED, not tested: " + reason + " (REQUIRE_COMPACT=1 fails instead)";
const need = (present, reason) => assert.ok(present, "REQUIRE_COMPACT=1 but " + reason);

test("skipUnless names the missing compact files and stays off when they are here", () => {
  assert.equal(skipUnless(new Uint8Array(1), SKIP), false);
  const why = skipUnless(undefined, SKIP);
  if (REQUIRE) assert.equal(why, false);
  else {
    assert.match(why, /^SKIPPED, not tested: compact Kokoro files not found/);
    assert.match(why, /REQUIRE_COMPACT=1 fails instead/);
  }
});

test("manifest pins both compact Kokoro objects and their decoded hashes", () => {
  for (const file of [fp, q8]) {
    const { compact } = file;
    assert.ok(compact, "compact entry");
    assert.deepEqual(Object.keys(compact).sort(), ["bytes", "decoded", "parts", "sha256"]);
    assert.match(compact.sha256, /^[a-f0-9]{64}$/);
    assert.match(compact.decoded, /^[a-f0-9]{64}$/);
    assert.notEqual(compact.decoded, file.sha256, "decoded weights are lossy, so never the original hash");
    assert.notEqual(compact.sha256, file.sha256);
    assert.equal(compact.parts.length, Math.ceil(compact.bytes / STRIDE));
    for (const part of compact.parts) assert.match(part, /^[A-Za-z0-9+/]{43}=$/);
    assert.ok(compact.bytes < file.bytes / 2);
    assert.equal(compact.gzip, undefined, "compact objects have no gzip variant");
  }
  assert.equal(fp.compact.decoded, "3c19021bc79254c645b4da1f56a2df8857377d46605fe822d7904e89499ce299");
  assert.equal(q8.compact.decoded, "e938defc8ff756e4ceb59893b65e771a30c788c152620a817807398eeee1dc2e");
  // Only the two loader files have compact Kokoro entries.
  const compacted = Object.entries(kokoro)
    .filter(([, file]) => file.compact).map(([name]) => name);
  assert.deepEqual(compacted, ["onnx/model.onnx", "onnx/model_quantized.onnx"]);
});

test("visible Kokoro sizes match what the compact downloads transfer", () => {
  const mb = file => Math.round(file.compact.bytes / 1e6);
  const voice = readFileSync(new URL("../src/tools/voice.js", import.meta.url), "utf8");
  assert.match(voice, new RegExp(`<option value="fast">Graphics chip, ${mb(fp)} MB</option>`));
  assert.match(voice, new RegExp(`<option value="small">Processor, ${mb(q8)} MB</option>`));
  // The registry and the catalog read this constant (tests/tool-facts.test.mjs).
  assert.equal(DOWNLOAD_SIZE.voice, `${mb(fp)}–${mb(q8)} MB`);
});

for (const [label, file, researchName] of [["FP32", fp, "v5.tdk"], ["Q8", q8, "q8small_v2.tdk"]]) {
  const data = localCompact(file, researchName);
  test(label + " compact file matches the manifest and decodes to the pinned graph", { skip: skipUnless(data, SKIP) }, async () => {
    need(data, SKIP);
    assert.equal(data.length, file.compact.bytes);
    assert.equal(hex(data), file.compact.sha256);
    assert.deepEqual(partsOf(data), file.compact.parts);
    // Run the serialized source, as model workers do.
    const decode = new Function("return " + decodeKokoroCompact.toString())();
    const decoded = await decode(data);
    assert.equal(decoded.length, file.bytes);
    assert.equal(hex(decoded), file.compact.decoded);
  });
}

test("Q8 delivery downloads the compact object, decodes, verifies and tags it", { skip: skipUnless(localCompact(q8, "q8small_v2.tdk"), SKIP) }, async () => {
  const data = localCompact(q8, "q8small_v2.tdk");
  need(data, SKIP);
  const calls = [], stats = {}, progress = [];
  const scope = {
    fetch: async (url, opts) => {
      calls.push(url);
      assert.equal(opts.credentials, "omit");
      return new Response(data);
    },
    caches: { open: async () => ({}) },
  };
  // Serialize both functions together, exactly like makeWorker.
  const install = new Function(`return (${installDelivery.toString()})`)();
  const start = install(lock, scope, stats, undefined, new Function("return " + decodeKokoroCompact.toString())());
  start.progress = p => progress.push(p);
  const response = await scope.fetch(HF + "onnx/model_quantized.onnx");
  const bytes = new Uint8Array(await response.arrayBuffer());
  assert.deepEqual(calls, [R2 + q8.compact.sha256 + ".bin"]);
  assert.equal(hex(bytes), q8.compact.decoded);
  assert.equal(response.headers.get("content-length"), String(q8.bytes));
  assert.equal(response.headers.get("x-tooldrawer-decoded"), q8.compact.decoded);
  assert.equal(stats.compact, "used");
  assert.ok(stats.decode_ms > 0 && stats.verify_ms > 0);
  assert.equal(Math.round(stats.transfer_kb), Math.round(q8.compact.bytes / 1024));
  assert.ok(progress.length >= 1 && progress.every(p => p.file === "onnx/model_quantized.onnx" && p.loaded <= q8.bytes));
});

// A synthetic model whose "compact" form is its bytes XOR 1. Big enough for
// several 4 MiB parts, so a corrupt part is caught mid-stream.
const original = Buffer.alloc(2 * STRIDE + 99, 5);
const packed = Buffer.from(original.map(b => b ^ 1));
const decoded = Buffer.alloc(original.length, 7);
const url = "https://huggingface.co/onnx-community/test/resolve/main/weights";
function fixture({ decode = async () => new Uint8Array(decoded), serve, compact = {} } = {}) {
  const stats = {}, calls = [];
  const weights = {
    bytes: original.length, parts: partsOf(original), sha256: hex(original),
    compact: { bytes: packed.length, parts: partsOf(packed), sha256: hex(packed), decoded: hex(decoded), ...compact },
  };
  const scope = {
    caches: { open: async () => ({}) },
    fetch: async target => {
      calls.push(target);
      const custom = serve?.(target);
      if (custom) return custom;
      return new Response(target.includes(weights.compact.sha256) ? packed : original);
    },
  };
  installDelivery({ test: { revision: "pinned", files: { weights } } }, scope, stats, undefined, decode);
  return { scope, stats, calls, weights };
}

test("decoded compact bytes are verified and marked for the cache", async () => {
  const { scope, stats, calls, weights } = fixture();
  const response = await scope.fetch(url);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), decoded);
  assert.equal(response.headers.get("x-tooldrawer-decoded"), weights.compact.decoded);
  assert.deepEqual(calls, [R2 + weights.compact.sha256 + ".bin"]);
  assert.equal(stats.compact, "used");
});

const failures = {
  "a corrupted part": [{ serve: target => target.includes(hex(packed)) &&
    new Response(Buffer.concat([packed.subarray(0, STRIDE), Buffer.alloc(STRIDE), packed.subarray(2 * STRIDE)])) }, "hash"],
  // The original file is the fallback, so a busy compact host is not retried.
  "a busy compact host": [{ serve: target => target.includes(hex(packed)) && new Response("busy", { status: 503 }) }, "download"],
  "a missing object": [{ serve: target => target.includes(hex(packed)) && new Response("missing", { status: 404 }) }, "download"],
  "a truncated object": [{ serve: target => target.includes(hex(packed)) && new Response(packed.subarray(1)) }, "download"],
  "a decoder error": [{ decode: async () => { throw new Error("Unexpected compact model format"); } }, "decode"],
  "running out of memory": [{ decode: async () => { throw new RangeError("Array buffer allocation failed"); } }, "memory"],
  "a decoded size mismatch": [{ decode: async () => new Uint8Array(decoded.length - 1) }, "size"],
  "a decoded hash mismatch": [{ decode: async () => new Uint8Array(decoded.length) }, "hash"],
  "the real decoder on bad bytes": [{ decode: decodeKokoroCompact }, "decode"],
  "a page that keeps original files": [{ decode: "guard" }, "guard"],
};
for (const [name, [options, reason]] of Object.entries(failures)) {
  test("falls back to the original file after " + name, async () => {
    const { scope, stats, calls, weights } = fixture(options);
    const response = await scope.fetch(url);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), original);
    assert.equal(response.headers.get("x-tooldrawer-decoded"), null, "original bytes are never tagged");
    assert.equal(stats.compact, reason);
    const compactUrl = R2 + weights.compact.sha256 + ".bin";
    assert.deepEqual(calls, reason === "guard" ? [R2 + weights.sha256 + ".bin"] : [compactUrl, R2 + weights.sha256 + ".bin"]);
  });
}

test("files without a compact entry never touch the compact path", async () => {
  const stats = {}, calls = [];
  const data = Buffer.from("voice");
  const scope = { caches: { open: async () => ({}) }, fetch: async target => { calls.push(target); return new Response(data); } };
  const weights = { bytes: data.length, parts: partsOf(data), sha256: hex(data) };
  installDelivery({ test: { revision: "pinned", files: { weights } } }, scope, stats, undefined, () => assert.fail("decoded"));
  assert.equal(await (await scope.fetch(url)).text(), "voice");
  assert.equal(stats.compact, undefined);
  assert.deepEqual(calls, [R2 + hex(data) + ".bin"]);
});

test("the Q8 rebuild skips a decoded FP32 entry without any request", async () => {
  // The loader stores new Response(bytes, { headers: response.headers }).
  const { scope: delivery } = fixture();
  const served = await delivery.fetch(url);
  const stored = new Response(await served.arrayBuffer(), { headers: served.headers });
  const calls = [];
  const scope = {
    crypto,
    caches: { open: async name => ({ match: async key => { calls.push([name, key]); return stored; } }) },
    fetch: async target => { calls.push(target); throw new Error("unexpected request"); },
  };
  assert.equal(await cachedKokoroQ8(q8.sha256, scope), undefined);
  assert.deepEqual(calls, [["transformers-cache", HF + "onnx/model.onnx"]]);
});

// The chat build interns strings into a document-wide pool, except inside
// functions it sees serialized by name. A pooled string in the decoder would
// make every worker's compact decode fail (and silently fall back).
const generated = new URL("../src/worker/html.generated.js", import.meta.url);
test("built chat and speech-frame bundles keep the decoder source self-contained", { skip: skipUnless(existsSync(generated), "no built bundle; run npm run build:ui first") }, async () => {
  need(existsSync(generated), "no built bundle; run npm run build:ui first");
  const gen = withBuildFiles(await import(generated));
  for (const [name, code] of [["UI_HTML", gen.UI_HTML], ["voice engine", gen.CHUNKS[gen.ENGINE_PATH]]]) {
    assert.match(code, /(["'])Unexpected compact model record\1/, name + " pooled the decoder's strings");
    assert.match(code, /(["'])x-tooldrawer-decoded\1/, name);
  }
});

test("reports name a reused cached original Kokoro file", async () => {
  const { eventSchema } = await import("../src/worker/event-schema.js");
  assert.ok(eventSchema.options.compact.includes("cached"));
  const runtime = readFileSync(new URL("../src/tools/engine-runtime.js", import.meta.url), "utf8");
  assert.match(runtime, /stats\.compact = "cached"/);
});

test("the compact outcome is part of default diagnostics", async () => {
  const { BASIC_FIELD_SET } = await import("../src/telemetry/basic.js");
  assert.ok(BASIC_FIELD_SET.has("compact"));
});

test("the model ready report carries the compact outcome", () => {
  const engine = readFileSync(new URL("../src/tools/engine.js", import.meta.url), "utf8");
  assert.match(engine, /extra\.compact = servedBy = event\.compact/);
  const metrics = readFileSync(new URL("../src/ui/metrics.js", import.meta.url), "utf8");
  assert.match(metrics, /const LOAD_KEYS = \[[^\]]*"compact"/);
});

test("one list of compact outcomes serves the page and the collector", async () => {
  const { COMPACT_OUTCOMES } = await import("../src/telemetry/vocab.js");
  const { eventSchema } = await import("../src/worker/event-schema.js");
  assert.equal(eventSchema.options.compact, COMPACT_OUTCOMES);
  // Every reason delivery and the runtime can set is on the list.
  const delivery = readFileSync(new URL("../src/tools/delivery.js", import.meta.url), "utf8");
  for (const value of ["used", "off", "memory", "hash", "download", "decode", "size"]) {
    assert.ok(COMPACT_OUTCOMES.includes(value), value);
    if (!["download", "decode", "size"].includes(value)) assert.match(delivery, new RegExp(`"${value}"`));
  }
  assert.match(delivery, /let stage = "download"/);
  assert.match(delivery, /stage = "decode"/);
  assert.match(delivery, /stage = "size"/);
});

test("a cached Kokoro load reports cached even in a worker started for a quick voice", () => {
  const runtime = readFileSync(new URL("../src/tools/engine-runtime.js", import.meta.url), "utf8");
  // createRuntime's `compact` is the Kitten runtime, not the Kokoro decoder.
  assert.match(runtime, /model = await compact\(true, note\)\.kitten/);
  const rule = runtime.match(/if \(hit && voice[^)]*\) stats\.compact = "cached"/)?.[0];
  assert.ok(rule, "cached rule present");
  assert.doesNotMatch(rule, /compact &&|!compact/);
});

test("Voice reports the compact outcome on its load and on warm runs", () => {
  const voice = readFileSync(new URL("../src/tools/voice.js", import.meta.url), "utf8");
  assert.match(voice, /loadEvent\("ready", 100, event\.compact\)/);
  assert.match(voice, /stats\.compact \?\? engine\.compact/);
  assert.match(voice, /compact:COMPACT_OUTCOMES\.includes\(compact\) \? compact : undefined/);
});

test("deferred Q8 matches the regular decoder for packed and wider tables", async () => {
  // One block with four interleaved states, nonuniform channel steps and a
  // partial last row. Exercise both limits of the 8/12/12-bit lookup.
  const decode = new Function("return " + decodeKokoroCompact.toString())();
  for (const [freq, base] of [
    [[4095, 1, 4095, 1], -128],
    [[2048, 2048, 2048, 2048], 124],
    [[4096, 2048, 2048, 0], -1],
    [[2048, 2048, 2048, 2048], 125],
  ]) {
    const n = 19, side = Buffer.alloc(16);
    side.set([2, 5, 254, 1]);
    freq.forEach((f, i) => side.writeUInt16LE(f, 4 + 2 * i));
    const record = [3, 0, n, 3, 2, base, 4, 0, 4, 12, 1, 0, 2, 1];
    const json = Buffer.from(JSON.stringify({onnx:n, side:side.length, skel:0, t:[record]}));
    const size = Buffer.alloc(4);
    size.writeUInt32LE(json.length);
    const header = deflateRawSync(Buffer.concat([size, json, side]));
    const wire = Buffer.alloc(8 + header.length + 64 + (header.length % 2)).subarray(header.length % 2);
    wire.write("TDK1");
    wire.writeUInt32LE(header.length, 4);
    wire.set(header, 8);
    const words = new Uint16Array(wire.buffer, wire.byteOffset + 8 + header.length);
    words.fill(0xace1);
    words.set([1, 0, 1, 4095, 1, 4096, 1, 8191]);
    const expected = await decode(wire);
    let unpack;
    const actual = await decode(wire, (_, __, fn) => { unpack = fn; });
    assert.ok(actual.every(value => value === 0));
    unpack();
    assert.deepEqual(actual, expected);
    assert.ok(actual.some(value => value !== 0));
  }
});

test("early checkpoints match the current compact model", () => {
  assert.equal(sha256, q8.compact.sha256);
  assert.equal(earlyParts.length, Math.ceil(q8.compact.bytes / stride));
  assert.ok(stride < STRIDE);
});

test("workerless Q8 waits only for verified weights and rejects late failures before reuse",
  {skip: skipUnless(localCompact(q8, "q8small_v2.tdk"), SKIP)}, async t => {
    const { progressiveGraph } = await import("../src/tools/kokoro-js/progressive.js");
    const bytes = localCompact(q8, "q8small_v2.tdk");
    let sent, cancelled, verified, mode, progress, resume, fetched;
    // Pause just after the header. An eager reader must be able to open
    // the graph before the rest arrives and resume without another gate.
    const boundary = 2 * stride;
    const pause = () => new Promise(resolve => { resume = resolve; });
    t.mock.method(globalThis, "fetch", async (url, options) => {
      assert.equal(url, R2 + q8.compact.sha256 + ".bin");
      assert.equal(options.credentials, "omit");
      assert.equal(options.referrerPolicy, "no-referrer");
      sent = 0;
      cancelled = verified = false;
      return new Response(new ReadableStream({
        async pull(controller) {
          if (sent === boundary) await pause();
          // Split some checkpoints across reads and straddle others.
          const part = bytes.slice(sent, sent + (sent < STRIDE ? stride : stride - 53));
          if (mode === "tail" && sent + part.length === bytes.length) part[part.length - 1] ^= 1;
          if (mode === "corrupt" && sent === STRIDE) part[3] ^= 1;
          if (mode === "truncated" && sent === STRIDE) return controller.close();
          sent += part.length;
          controller.enqueue(part);
          if (sent === bytes.length) {
            if (mode === "extra") controller.enqueue(Uint8Array.of(0));
            controller.close();
          }
        },
        cancel() { cancelled = true; },
      }, {highWaterMark:0}));
    });
    for (mode of ["corrupt", "abort", "truncated", "extra", "tail", "decoded", "success"]) {
      const drained = new Promise(resolve => { fetched = resolve; });
      const ctl = new AbortController();
      const file = mode === "decoded" ? {...q8, compact:{...q8.compact, decoded:q8.sha256}} : q8;
      const trial = await progressiveGraph(file, ctl.signal, e => { progress = e.mb; }, {mark(stage){ if (stage === "fetch_done") fetched(); }}, out => {
        assert.equal(hex(out), q8.compact.decoded);
        verified = true;
      });
      assert.equal(sent, boundary);
      assert.equal(verified, false);
      const gates = trial.graph.weightGates.filter(Boolean);
      await gates.shift()();
      assert.ok(sent < bytes.length);
      if (mode === "abort") ctl.abort();
      resume();
      if (mode === "success") {
        await drained;
        assert.equal(sent, bytes.length);
        assert.equal(verified, false);
      }
      const finish = async () => { for (const gate of gates) await gate(); };
      if (mode === "success") {
        await finish();
        assert.equal(verified, true);
        assert.equal(trial.graph.weightGates, undefined);
        assert.ok(progress > 90);
      } else {
        const code = {truncated:"truncated", extra:"size_mismatch"}[mode] || "hash_mismatch";
        await assert.rejects(finish, mode === "abort" ? {name:"AbortError"} : {code});
        await trial.cancel();
        assert.equal(verified, false);
        if (mode === "corrupt" || mode === "abort") assert.equal(cancelled, true);
      }
    }
  });


test("aborting the last compact checksum does not wait for a trailing read",
  {skip: skipUnless(localCompact(q8, "q8small_v2.tdk"), SKIP), timeout: 20000}, async t => {
    const { progressiveGraph } = await import("../src/tools/kokoro-js/progressive.js");
    const bytes = localCompact(q8, "q8small_v2.tdk");
    const ctl = new AbortController();
    const digest = crypto.subtle.digest.bind(crypto.subtle);
    t.mock.method(crypto.subtle, "digest", async (alg, slice) => {
      const hash = await digest(alg, slice);
      if (slice.byteLength === bytes.length % stride) ctl.abort();
      return hash;
    });
    let reads = 0;
    t.mock.method(globalThis, "fetch", async () => new Response(new ReadableStream({
      pull(controller) {
        assert.equal(++reads, 1, "read after the final checksum was cancelled");
        controller.enqueue(bytes);
      }
    }, {highWaterMark:0})));
    const trial = await progressiveGraph(q8, ctl.signal, () => {}, { mark() {} }, () => assert.fail("published aborted model"));
    await assert.rejects(async () => {
      for (const gate of trial.graph.weightGates) if (gate) await gate();
    }, {name:"AbortError"});
    assert.equal(reads, 1);
  });
