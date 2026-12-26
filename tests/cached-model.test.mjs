import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { cachedModel, dropDamaged } from "../src/tools/cached-model.js";
const modelBytes = (url, sha, size, signal, note) => cachedModel(url, "sha256-" + Buffer.from(sha, "hex").toString("base64"), size, signal, async () => {
  const response = await fetch(url, { integrity: "sha256-" + Buffer.from(sha, "hex").toString("base64"), credentials: "omit", referrerPolicy: "no-referrer", signal });
  if (!response.ok) throw Object.assign(Error("Model download failed"), { status: response.status });
  return new Uint8Array(await response.arrayBuffer());
}, undefined, note);

const key = "https://models.tooldrawer.app/v1/example";
const bytes = Uint8Array.of(4, 5, 6);
const hash = createHash("sha256").update(bytes).digest("hex");
const get = signal => modelBytes(key, hash, bytes.length, signal);

function replace(t, target, name, value) {
  const descriptor = Object.getOwnPropertyDescriptor(target, name);
  Object.defineProperty(target, name, { configurable: true, ...value });
  t.after(() => descriptor ? Object.defineProperty(target, name, descriptor) : delete target[name]);
}

function fixture(t) {
  const saved = new Map();
  const store = {
    match: async url => saved.get(url)?.clone(),
    delete: async url => saved.delete(url),
    put: async (url, response) => saved.set(url, response),
  };
  replace(t, globalThis, "caches", { value: { open: async () => store } });
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    requests.push(url);
    assert.equal(options.credentials, "omit");
    assert.equal(options.referrerPolicy, "no-referrer");
    assert.equal(options.integrity, "sha256-" + Buffer.from(hash, "hex").toString("base64"));
    return new Response(bytes);
  });
  return { requests, store, saved };
}

test("verified public bytes survive a new loader, corrupt or cleared entries refetch", async t => {
  const { requests, saved } = fixture(t);
  assert.deepEqual(await get(), bytes);
  assert.deepEqual(await get(), bytes);
  assert.deepEqual(requests, [key]);
  assert.deepEqual([...saved.keys()], [key]);
  saved.set(key, new Response(Uint8Array.of(9, 9, 9)));
  assert.deepEqual(await get(), bytes);
  saved.set(key, new Response(bytes.slice(0, 1)));
  assert.deepEqual(await get(), bytes);
  saved.clear();
  assert.deepEqual(await get(), bytes);
  assert.equal(requests.length, 4);
});

test("cards serialize concurrent misses without retrying a failed load", async t => {
  const { requests, saved } = fixture(t);
  let pending = Promise.resolve();
  replace(t, navigator, "locks", { value: {
    request: (_name, _options, fn) => (pending = pending.then(fn)),
  } });
  await Promise.all([get(), get(), get()]);
  assert.deepEqual(requests, [key]);
  saved.clear();
  fetch.mock.mockImplementation(async () => { requests.push(key); throw Error("integrity"); });
  await assert.rejects(get(), /integrity/);
  assert.equal(requests.length, 2);
  assert.equal(saved.size, 0);
});

test("denied locks, full disk, blocked Cache Storage and absent Web Crypto are nonfatal", async t => {
  const { store, saved } = fixture(t);
  const deny = () => { throw Error("denied"); };
  replace(t, navigator, "locks", { get: deny });
  store.put = deny;
  assert.deepEqual(await get(), bytes);
  replace(t, globalThis, "caches", { get: deny });
  assert.deepEqual(await get(), bytes);
  replace(t, globalThis, "crypto", { value: {} });
  assert.deepEqual(await get(), bytes);
  assert.equal(saved.size, 0);
});

test("truncation and cancellation cannot write partial assets or retry after abort", async t => {
  const { saved } = fixture(t);
  fetch.mock.mockImplementation(async () => new Response(bytes.slice(1)));
  await assert.rejects(get(), /incomplete/);
  const source = new AbortController();
  fetch.mock.mockImplementation(async () => { source.abort(); return new Response(bytes); });
  await assert.rejects(get(source.signal), { name: "AbortError" });
  assert.equal(fetch.mock.callCount(), 2);
  assert.equal(saved.size, 0);
});

const loads = notes => notes.filter(n => n.kind === "model_load").map(n => n.fields.cache);

test("decoded compact entries are left alone, not reported as corrupt", async t => {
  const { requests, saved } = fixture(t);
  const notes = [];
  saved.set(key, new Response(Uint8Array.of(7, 7, 7), { headers: { "x-tooldrawer-decoded": "abc" } }));
  assert.deepEqual(await modelBytes(key, hash, bytes.length, undefined, n => notes.push(n)), bytes);
  assert.deepEqual(requests, [key]);
  assert.deepEqual(notes.filter(n => n.kind === "error"), []);
  assert.deepEqual(loads(notes), [false]);
});

test("cache hit telemetry waits for the lock, so a card served by another's download reports a hit", async t => {
  const { requests } = fixture(t);
  let pending = Promise.resolve();
  replace(t, navigator, "locks", { value: {
    request: (_name, _options, fn) => (pending = pending.then(fn)),
  } });
  const notes = [[], [], []];
  await Promise.all(notes.map(list => modelBytes(key, hash, bytes.length, undefined, n => list.push(n))));
  assert.deepEqual(requests, [key]);
  assert.deepEqual(notes.map(loads), [[false], [true], [true]]);
});

test("after a lock timeout the cache is read again before downloading", async t => {
  const { requests, saved } = fixture(t);
  // Another card holds the lock past the limit, then saves its copy.
  replace(t, navigator, "locks", { value: {
    request: async () => {
      saved.set(key, new Response(bytes));
      throw new DOMException("Timed out", "TimeoutError");
    },
  } });
  const notes = [];
  assert.deepEqual(await modelBytes(key, hash, bytes.length, undefined, n => notes.push(n)), bytes);
  assert.deepEqual(requests, []);
  assert.deepEqual(loads(notes), [true]);
  // With nothing saved, the timed out card downloads and reports one miss.
  saved.clear();
  navigator.locks.request = async () => { throw new DOMException("Timed out", "TimeoutError"); };
  notes.length = 0;
  assert.deepEqual(await modelBytes(key, hash, bytes.length, undefined, n => notes.push(n)), bytes);
  assert.deepEqual(requests, [key]);
  assert.deepEqual(loads(notes), [false]);
});

test("only a library's damaged files are dropped, and a decoded compact copy counts as good", async t => {
  const { saved } = fixture(t);
  const sha = b => createHash("sha256").update(b).digest("hex"), root = "https://huggingface.co/onnx-community/m/resolve/main/";
  const decoded = Uint8Array.of(7, 7, 7), files = { "a.onnx": { sha256: hash }, "b.onnx": { sha256: hash, compact: { decoded: sha(decoded) } }, "c.json": { sha256: hash } };
  const copy = () => new Response(decoded, { headers: { "x-tooldrawer-decoded": sha(decoded) } });
  saved.set(root + "a.onnx", new Response(bytes)).set(root + "b.onnx", copy());
  // Self-contained: the workers run its source.
  const drop = (0, eval)("(" + dropDamaged.toString() + ")");
  assert.equal(await drop({ m: { files } }, "m"), false);
  assert.equal(saved.size, 2);
  saved.set(root + "a.onnx", new Response(Uint8Array.of(9, 9, 9)));
  assert.equal(await drop({ m: { files } }, "m"), true);
  assert.deepEqual([...saved.keys()], [root + "b.onnx"]);
  // The library saves its runtime here too. A damaged one stopped Speech to Text for good.
  const runtime = host => `https://${host}.jsdelivr.net/npm/onnxruntime-web@1.31.0-dev.20260914-8d85527a0/dist/ort-wasm-simd-threaded.`;
  const later = runtime("cdn").replace("1.31.0", "1.32.0") + "wasm";
  for (const url of [runtime("cdn") + "wasm", runtime("fastly") + "mjs", later]) saved.set(url, new Response(Uint8Array.of(9)));
  // Kokoro runs on another runtime, so its failure is never blamed on this one.
  assert.equal(await drop({ "Kokoro-82M-v1.0-ONNX": { files } }, "Kokoro-82M-v1.0-ONNX"), false);
  assert.equal(saved.size, 4);
  assert.equal(await drop({ m: { files } }, "m"), true);
  assert.deepEqual([...saved.keys()], [root + "b.onnx", later]);
  assert.equal(await drop({ m: { files } }, "m"), false);
  globalThis.caches.open = async () => { throw new DOMException("Denied", "SecurityError"); };
  assert.equal(await drop({ m: { files } }, "m"), false);
});

test("the runtime it checks is the one the photo tools name", () => {
  for (const file of ["cutout-gpu", "upscale-gpu"]) {
    const name = /const RUNTIME = "([^"]+)"/.exec(readFileSync(new URL(`../src/tools/${file}.js`, import.meta.url), "utf8"))[1];
    assert.ok(dropDamaged.toString().includes("/npm/" + name + "/dist/"), file);
  }
});
