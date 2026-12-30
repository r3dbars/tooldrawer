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

for (const outcome of ["opened", "unavailable", "denied"]) {
  test("cancel while opening storage skips cache work and reporting when " + outcome, async t => {
    const { store, requests } = fixture(t);
    const match = t.mock.method(store, "match");
    const opening = Promise.withResolvers();
    globalThis.caches.open = () => opening.promise;
    const stop = new AbortController(), notes = [];
    const pending = modelBytes(key, hash, bytes.length, stop.signal, note => notes.push(note));
    stop.abort();
    if (outcome === "denied") opening.reject(new DOMException("Denied", "SecurityError"));
    else opening.resolve(outcome === "opened" ? store : undefined);
    await assert.rejects(pending, { name: "AbortError" });
    assert.deepEqual(notes, []);
    assert.equal(match.mock.callCount(), 0);
    assert.deepEqual(requests, []);
  });
}

test("denied storage without cancellation reports the fallback and downloads once", async t => {
  const { requests } = fixture(t);
  globalThis.caches.open = async () => { throw new DOMException("Denied", "SecurityError"); };
  const notes = [];
  assert.deepEqual(await modelBytes(key, hash, bytes.length, undefined, note => notes.push(note)), bytes);
  assert.deepEqual(notes.map(n => n.stage), ["model_cache", "cache_miss"]);
  assert.equal(notes[0].err.code, "cache_unavailable");
  assert.deepEqual(requests, [key]);
});

test("cancel while reopening denied storage sends no cache error", async t => {
  const { store, requests } = fixture(t);
  replace(t, navigator, "locks", { value: { request: (_, opts, run) => run() } });
  const stop = new AbortController(), notes = [];
  let opens = 0;
  globalThis.caches.open = async () => {
    if (++opens === 1) return store;
    stop.abort();
    throw new DOMException("Denied", "SecurityError");
  };
  await assert.rejects(modelBytes(key, hash, bytes.length, stop.signal, n => notes.push(n)), { name: "AbortError" });
  assert.deepEqual(notes, []);
  assert.deepEqual(requests, []);
});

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

test("a late checksum from another tab cannot discard a completed repair", async t => {
  const { requests, saved, store } = fixture(t);
  const original = store.match;
  const damaged = new Response(bytes.with(1, 99));
  saved.set(key, damaged);
  const reading = Promise.withResolvers(), resume = Promise.withResolvers();
  store.match = async url => {
    const snapshot = await original(url);
    store.match = original;
    const read = snapshot.arrayBuffer.bind(snapshot);
    snapshot.arrayBuffer = async () => {
      const data = await read();
      reading.resolve();
      await resume.promise;
      return data;
    };
    return snapshot;
  };
  const notes = [];
  const stale = modelBytes(key, hash, bytes.length, undefined, note => notes.push(note));
  await reading.promise;
  assert.deepEqual(await get(), bytes);
  const repaired = saved.get(key);
  resume.resolve();
  assert.deepEqual(await stale, bytes);
  assert.equal(saved.get(key), repaired);
  assert.deepEqual(requests, [key]);
  assert.deepEqual(loads(notes), [true]);
});

test("a reader without the lock cannot delete a concurrent repair on a failed retry", async t => {
  const { saved, store } = fixture(t);
  const repaired = new Response(bytes);
  const damaged = new Response(bytes.slice(1));
  fetch.mock.mockImplementation(() => { throw new DOMException("Blocked", "NetworkError"); });
  let manager;
  replace(t, navigator, "locks", { get: () => manager });
  for (const locks of [undefined, { request: async () => { throw new DOMException("Timed out", "TimeoutError"); } }]) {
    manager = locks;
    saved.clear();
    store.match = async () => {
      // The other tab saves while this reader still has a truncated snapshot.
      saved.set(key, repaired);
      return damaged.clone();
    };
    await assert.rejects(get(), { name: "NetworkError" });
    assert.equal(saved.get(key), repaired);
  }
});

test("without Web Locks a stale reader can still reuse a replacement offline", async t => {
  const { store, saved } = fixture(t);
  replace(t, navigator, "locks", { value: undefined });
  saved.set(key, new Response(bytes.slice(1)));
  const match = store.match;
  store.match = async url => {
    const old = await match(url);
    saved.set(key, new Response(bytes));
    store.match = match;
    return old;
  };
  fetch.mock.mockImplementation(() => { throw Error("No connection"); });
  assert.deepEqual(await get(), bytes);
  assert.equal(fetch.mock.callCount(), 0);
});

test("cancelling during a cache write leaves the verified copy for the next tab", async t => {
  const { requests, store } = fixture(t);
  const stop = new AbortController();
  const put = store.put;
  store.put = async (...args) => {
    await put(...args);
    stop.abort();
  };
  await assert.rejects(get(stop.signal), { name: "AbortError" });
  assert.deepEqual(await get(), bytes);
  assert.deepEqual(requests, [key]);
});

test("cancelling a stalled loader frees the lock without waiting for its late response", async t => {
  const { saved } = fixture(t);
  const stop = new AbortController(), started = Promise.withResolvers(), late = Promise.withResolvers();
  let held = false;
  replace(t, navigator, "locks", { value: { async request(_name, _options, work) {
    held = true;
    try { return await work(); } finally { held = false; }
  } } });
  fetch.mock.mockImplementationOnce(() => { started.resolve(); return late.promise; });
  const cancelled = assert.rejects(get(stop.signal), { name: "AbortError" });
  await started.promise;
  stop.abort();
  let completed;
  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(held, false);
    assert.deepEqual(await get(), bytes);
    completed = saved.get(key);
  } finally {
    late.resolve(new Response(bytes));
    await cancelled;
  }
  assert.equal(saved.get(key), completed);
});

test("a library cleanup skips a busy key and rechecks damage before deletion", async t => {
  const { store, saved } = fixture(t);
  const url = "https://huggingface.co/onnx-community/m/resolve/main/m.onnx";
  const models = { m: { files: { "m.onnx": { sha256: hash } } } };
  const good = new Response(bytes);
  const bad = new Response(bytes.with(0, 99));
  saved.set(url, bad);
  const attempts = [];
  let busy = true;
  replace(t, navigator, "locks", { value: { request(name, options, run) {
    attempts.push([name, options.ifAvailable]);
    return run(busy ? null : {});
  } } });
  assert.equal(await dropDamaged(models, "m"), false);
  assert.equal(saved.get(url), bad);
  busy = false;
  const match = store.match;
  store.match = async key => {
    const previous = await match(key);
    saved.set(url, good);
    return previous;
  };
  assert.equal(await dropDamaged(models, "m"), false);
  assert.equal(saved.get(url), good);
  const lock = "tooldrawer:sha256-" + Buffer.from(hash, "hex").toString("base64");
  assert.deepEqual(attempts, [[lock, true], [lock, true]]);
});

test("a denied lock still lets the library recheck and remove confirmed damage", async t => {
  const { saved } = fixture(t);
  const models = { m: { files: { "m.onnx": { sha256: hash } } } };
  const url = "https://huggingface.co/onnx-community/m/resolve/main/m.onnx";
  const denied = () => { throw new DOMException("Denied", "SecurityError"); };
  let locks;
  replace(t, navigator, "locks", { get: () => locks ?? denied() });
  for (locks of [undefined, { request: async () => denied() }]) {
    saved.set(url, new Response(bytes.with(1, 99)));
    assert.equal(await dropDamaged(models, "m"), true);
    assert.equal(saved.has(url), false);
  }
});

test("an unreadable cache entry does not prevent repair of later files", async t => {
  const { store, saved } = fixture(t);
  const root = "https://huggingface.co/onnx-community/m/resolve/main/";
  const files = { "a.json": { sha256: hash }, "b.onnx": { sha256: hash } };
  saved.set(root + "a.json", new Response(bytes));
  saved.set(root + "b.onnx", new Response(bytes.with(0, 99)));
  const match = store.match;
  store.match = async url => {
    if (url === root + "a.json") throw new TypeError("Read failed");
    return match(url);
  };
  assert.equal(await dropDamaged({ m: { files } }, "m"), true);
  assert.deepEqual([...saved.keys()], [root + "a.json"]);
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
