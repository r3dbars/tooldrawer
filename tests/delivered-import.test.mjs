// Runtime modules pinned in model-files.json by npm version (RNNoise for Clean
// Audio) come from models.tooldrawer.app through installDelivery, with the
// pinned jsDelivr URL as the fallback. Every copy is checked before it runs.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { hashStream } from "../scripts/add-model.mjs";
import { deliveredImport } from "../src/tools/verified-import.js";

const MIRROR = "https://models.tooldrawer.app/v1/";
const JSDELIVR = "https://cdn.jsdelivr.net/npm/";

// Node cannot import blob: modules, so the loader falls back to importing the
// URL that served the checked bytes. Each such URL becomes a module naming it.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith(MIRROR) || specifier.startsWith(JSDELIVR))
      return { shortCircuit: true, url: "mock:host?" + encodeURIComponent(specifier) };
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.startsWith("mock:host?")) {
      const from = decodeURIComponent(url.slice(10));
      return { shortCircuit: true, format: "module", source: `export const from = ${JSON.stringify(from)};` };
    }
    return nextLoad(url, context);
  },
});

// A two-block module, so blocks are checked while the body streams.
const source = new TextEncoder().encode("export const answer = 42;//" + "x".repeat(4 * 1024 * 1024));
let runs = 0;
async function fixture() {
  const version = "1.0." + ++runs; // a fresh URL, so each test loads once
  const file = await hashStream([source]);
  const model = { npm: "@example/denoise-wasm@" + version, files: { "dist/denoise.js": { ...file, gzip: 1000 } } };
  const object = MIRROR + file.sha256 + ".bin";
  return { model, file, object, gz: object + ".gz", origin: JSDELIVR + model.npm + "/dist/denoise.js" };
}

// Answer each URL from a table: bytes (status 200), a status, or a thrown error.
function serve(t, table) {
  const real = globalThis.fetch, createObjectURL = URL.createObjectURL, seen = [], ran = [];
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    seen.push({ url, init });
    const answer = table[url] ?? 404;
    if (answer instanceof Error) throw answer;
    if (typeof answer === "number") return new Response("missing", { status: answer });
    return new Response(answer.slice(), { headers: { "content-length": String(answer.length) } });
  };
  // Record the checked bytes handed to the blob that would run them.
  URL.createObjectURL = blob => {
    ran.push(blob);
    return createObjectURL(blob);
  };
  t.after(() => {
    globalThis.fetch = real;
    URL.createObjectURL = createObjectURL;
  });
  return { seen, ran, urls: () => seen.map(s => s.url) };
}

const bytesOf = async blob => new Uint8Array(await blob.arrayBuffer());
const corrupt = () => {
  const bad = source.slice();
  bad[bad.length - 1] ^= 1; // only the second block differs
  return bad;
};

test("loads the gzip copy from the mirror and runs exactly the checked bytes", async (t) => {
  const { model, file, gz } = await fixture();
  const net = serve(t, { [gz]: source });
  const stats = {};
  const module = await deliveredImport(model, stats);
  assert.deepEqual(net.urls(), [MIRROR + createHash("sha256").update(source).digest("hex") + ".bin.gz"]);
  assert.equal(net.seen[0].init.credentials, "omit");
  assert.equal(module.from, gz);
  assert.equal(net.ran.length, 1);
  assert.deepEqual(await bytesOf(net.ran[0]), source);
  assert.equal(stats.mirror_fallback, undefined);
  assert.ok(stats.transfer_kb > 0);
  assert.equal(file.parts.length, 2);
});

test("a load from saved files refuses a damaged copy instead of downloading, and the next load downloads", async (t) => {
  const { model, gz } = await fixture();
  const net = serve(t, { [gz]: source });
  const real = Object.getOwnPropertyDescriptor(globalThis, "caches"), place = Object.getOwnPropertyDescriptor(globalThis, "location");
  let saved = corrupt();
  Object.defineProperty(globalThis, "location", { configurable: true, value: { origin: "https://example.test" } });
  Object.defineProperty(globalThis, "caches", { configurable: true, value: { open: async () => ({
    match: async () => new Response(saved), put: async (_, response) => { saved = new Uint8Array(await response.arrayBuffer()); } }) } });
  t.after(() => {
    for (const [name, was] of [["caches", real], ["location", place]]) was ? Object.defineProperty(globalThis, name, was) : delete globalThis[name];
  });
  await assert.rejects(deliveredImport(model, {}, undefined, true, undefined, true), { code: "cancelled" });
  assert.deepEqual(net.urls(), []);
  await deliveredImport(model, {}, undefined, true);
  assert.deepEqual(net.urls(), [gz]);
  assert.deepEqual(saved, source);
});

test("a second call reuses the loaded module without another download", async (t) => {
  const { model, gz } = await fixture();
  const net = serve(t, { [gz]: source });
  const first = await deliveredImport(model, {});
  assert.equal(await deliveredImport(model, {}), first);
  assert.equal(net.seen.length, 1);
});

test("a missing mirror object falls back to the original copy, then the pinned jsDelivr URL", async (t) => {
  const { model, object, gz, origin } = await fixture();
  const net = serve(t, { [gz]: 404, [object]: 404, [origin]: source });
  const stats = {};
  const module = await deliveredImport(model, stats);
  assert.deepEqual(net.urls(), [gz, object, origin]);
  assert.equal(module.from, origin);
  assert.deepEqual(await bytesOf(net.ran[0]), source);
  assert.equal(stats.mirror_fallback, true);
  assert.equal(stats.fallback_reason, "mirror_http_4xx");
});

test("a gzip copy that fails uses the original mirror copy before jsDelivr", async (t) => {
  const { model, object, gz, origin } = await fixture();
  const net = serve(t, { [gz]: 503, [object]: source, [origin]: source });
  const stats = {};
  const module = await deliveredImport(model, stats);
  assert.deepEqual(net.urls(), [gz, object]);
  assert.equal(module.from, object);
  assert.equal(stats.fallback_reason, "mirror_http_5xx");
});

test("mirror bytes with the wrong hash never run: the jsDelivr copy does", async (t) => {
  const { model, gz, origin } = await fixture();
  const net = serve(t, { [gz]: corrupt(), [origin]: source });
  const stats = {};
  const module = await deliveredImport(model, stats);
  assert.deepEqual(net.urls(), [gz, origin]);
  assert.match(net.seen[1].init.integrity, /^sha256-/);
  assert.equal(module.from, origin);
  assert.equal(net.ran.length, 1);
  assert.deepEqual(await bytesOf(net.ran[0]), source);
  assert.equal(stats.mirror_fallback, true);
  assert.equal(stats.fallback_reason, "hash_mismatch");
});

test("a short mirror copy falls back to jsDelivr", async (t) => {
  const { model, gz, origin } = await fixture();
  const net = serve(t, { [gz]: source.slice(0, source.length - 10), [origin]: source });
  const stats = {};
  assert.equal((await deliveredImport(model, stats)).from, origin);
  assert.equal(stats.fallback_reason, "truncated");
  assert.deepEqual(await bytesOf(net.ran[0]), source);
});

test("bad bytes from every host run nothing, and the next call tries again", async (t) => {
  const { model, gz, object, origin } = await fixture();
  const net = serve(t, { [gz]: corrupt(), [object]: corrupt(), [origin]: corrupt() });
  await assert.rejects(deliveredImport(model, {}), e => e.code === "hash_mismatch");
  assert.equal(net.ran.length, 0);
  const again = serve(t, { [gz]: source });
  assert.equal((await deliveredImport(model, {})).from, gz);
  assert.equal(again.ran.length, 1);
});

test("jsDelivr bytes are checked too when the mirror is down", async (t) => {
  const { model, gz, object, origin } = await fixture();
  const net = serve(t, { [gz]: new TypeError("Failed to fetch"), [object]: 404, [origin]: corrupt() });
  await assert.rejects(deliveredImport(model, {}), e => e.code === "hash_mismatch");
  assert.equal(net.ran.length, 0);
});

test("Clean Audio's RNNoise is pinned in the manifest at the version the CLI bundles", () => {
  const read = p => readFileSync(new URL("../" + p, import.meta.url), "utf8");
  const manifest = JSON.parse(read("src/tools/model-files.json"));
  const { npm, files } = manifest.rnnoise;
  assert.equal(npm, "@shiguredo/rnnoise-wasm@2025.1.5");
  // The SHA-256 sound.js pinned before the mirror existed.
  assert.equal(files["dist/rnnoise.js"].sha256, "e6958293a0118bf9860cb2753332f7562531cc987c914552c426cd7d7180a63e");
  const cli = JSON.parse(read("packages/tooldrawer/package.json"));
  assert.equal("@shiguredo/rnnoise-wasm@" + cli.dependencies["@shiguredo/rnnoise-wasm"], npm);
  const sound = read("src/tools/sound.js");
  assert.match(sound, /deliveredImport\(models\.rnnoise, /);
  assert.doesNotMatch(sound, /cdn\.jsdelivr\.net/);
  // The focused chat build carries the entry whenever it carries Clean Audio.
  assert.match(read("scripts/build-html.mjs"), /dirSet\.has\("clean-audio"\)\) dirModels\.rnnoise = modelFilesRaw\.rnnoise/);
  // Where the CLI's dependencies are installed, its bundled copy is the same file.
  const bundled = new URL("../packages/tooldrawer/node_modules/@shiguredo/rnnoise-wasm/dist/rnnoise.js", import.meta.url);
  if (existsSync(bundled))
    assert.equal(createHash("sha256").update(readFileSync(bundled)).digest("hex"), files["dist/rnnoise.js"].sha256);
});
