import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { installDelivery } from "../src/tools/delivery.js";
import { decodeKokoroCompact } from "../src/tools/kokoro-compact.js";
import { keepOriginalKokoro } from "../src/tools/kokoro-original-guard.js";
import { cachedKokoroQ8 } from "../src/tools/kokoro-patch.js";
import lock from "../src/tools/model-files.json" with { type: "json" };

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
  // Only the two loader files have compact entries.
  const compacted = Object.values(lock).flatMap(m => Object.entries(m.files || {}))
    .filter(([, file]) => file.compact).map(([name]) => name);
  assert.deepEqual(compacted, ["onnx/model.onnx", "onnx/model_quantized.onnx"]);
});

test("visible Kokoro sizes match what the compact downloads transfer", () => {
  const mb = file => Math.round(file.compact.bytes / 1e6);
  const voice = readFileSync(new URL("../src/tools/voice.js", import.meta.url), "utf8");
  assert.match(voice, new RegExp(`<option value="fast">WebGPU · ${mb(fp)} MB</option>`));
  assert.match(voice, new RegExp(`<option value="small">CPU · ${mb(q8)} MB</option>`));
  for (const path of ["../src/tools/registry.js", "../src/worker/catalog.js"]) {
    const source = readFileSync(new URL(path, import.meta.url), "utf8");
    assert.ok(source.includes(`size: "${mb(fp)}–${mb(q8)} MB"`), path);
    assert.ok(!source.includes("326 MB"), path);
  }
});

for (const [label, file, researchName] of [["FP32", fp, "v5.tdk"], ["Q8", q8, "q8small_v2.tdk"]]) {
  const data = localCompact(file, researchName);
  test(label + " compact file matches the manifest and decodes to the pinned graph", { skip: !data && SKIP }, async () => {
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

test("Q8 delivery downloads the compact object, decodes, verifies and tags it", { skip: !localCompact(q8, "q8small_v2.tdk") && SKIP }, async () => {
  const data = localCompact(q8, "q8small_v2.tdk");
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

const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148";
const IPAD_DESKTOP = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15";
const ANDROID = "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36";
function page({ ua = IPHONE, touch = 5, framed = true, hostname = "tooldrawer.app", search = "", ancestors = [] } = {}) {
  const self = {};
  return {
    navigator: { userAgent: ua, maxTouchPoints: touch },
    self, top: framed ? {} : self,
    location: { hostname, search, ancestorOrigins: ancestors },
  };
}

test("only Claude panels on iOS WebKit keep the original Kokoro files", () => {
  const claudePanel = { hostname: "0123456789abcdef0123456789abcdef.claudemcpcontent.com" };
  assert.equal(keepOriginalKokoro(page(claudePanel)), true);
  assert.equal(keepOriginalKokoro(page({ ancestors: ["https://abc.claudemcpcontent.com", "https://claude.ai"] })), true);
  assert.equal(keepOriginalKokoro(page({ search: "?kokoro=original" })), true, "the panel tells its speech frame");
  assert.equal(keepOriginalKokoro(page({ ua: IPHONE + " Claude/1.250101.0" })), true);
  assert.equal(keepOriginalKokoro(page({ ua: IPAD_DESKTOP, ...claudePanel })), true);

  assert.equal(keepOriginalKokoro(page({ ...claudePanel, framed: false })), false, "a top-level page");
  assert.equal(keepOriginalKokoro(page({ ua: IPAD_DESKTOP, touch: 0, ...claudePanel })), false, "a Mac");
  assert.equal(keepOriginalKokoro(page({ ua: ANDROID, ...claudePanel })), false);
  assert.equal(keepOriginalKokoro(page({ ancestors: ["https://web-sandbox.oaiusercontent.com"] })), false, "ChatGPT");
  assert.equal(keepOriginalKokoro(page({ ancestors: ["null"] })), false, "no Claude signal");
  assert.equal(keepOriginalKokoro(page({ search: "?kokoro=originals" })), false);
  assert.equal(keepOriginalKokoro(page({ hostname: "evilclaude.ai" })), false);
  assert.equal(keepOriginalKokoro({}), false);
  const denied = { [Symbol.iterator]() { throw Error("denied"); } };
  assert.equal(keepOriginalKokoro(page({ ...claudePanel, ancestors: denied })), true);
  assert.equal(keepOriginalKokoro(page({ ancestors: denied })), false);
});

// The chat build interns strings into a document-wide pool, except inside
// functions it sees serialized by name. A pooled string in the decoder would
// make every worker's compact decode fail (and silently fall back).
const generated = new URL("../src/worker/html.generated.js", import.meta.url);
test("built chat and speech-frame bundles keep the decoder source self-contained", { skip: !existsSync(generated) && "run npm run build:ui first" }, async () => {
  const gen = await import(generated);
  for (const [name, code] of [["UI_HTML", gen.UI_HTML], ["voice engine", gen.CHUNKS[gen.ENGINE_PATH]]]) {
    assert.ok(code.includes('"Unexpected compact model record"'), name + " pooled the decoder's strings");
    assert.ok(code.includes('"x-tooldrawer-decoded"'), name);
  }
});
