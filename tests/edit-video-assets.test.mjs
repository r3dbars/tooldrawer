import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { crc32, deflateRawSync } from "node:zlib";
import { checkManifest } from "../scripts/add-model.mjs";
import { VIDEO_ASSETS, VIDEO_CACHE, fetchVideoAsset, unzip } from "../src/tools/edit-video/assets.js";
import { CLARITY_BYTES, CLARITY_CACHE, CLARITY_URL } from "../src/tools/edit-video/clarity.js";
import origins from "../src/tools/edit-video/origins.json" with { type: "json" };
import { CHECKS, NANO_FILES } from "../src/tools/edit-video/precise.js";
import { clock } from "./helpers.mjs";
import { OUR_COPIES } from "../src/tools/origin-assets.js";

// These tests cover the publisher's copy. tests/our-copies.test.mjs covers ours.
OUR_COPIES.clear();

const BLOCK = 4 * 1024 * 1024;
const WHEEL = "onnx_asr-0.13.0-py3-none-any.whl";
const asset = path => VIDEO_ASSETS.find(a => a.path === path);
const digest = (bytes, form) => createHash("sha256").update(bytes).digest(form);

// Stand-in bytes for a pinned file: point its entry at them for one test.
function pin(t, key, name, bytes) {
  const { files } = origins[key], real = files[name], parts = [];
  for (let at = 0; at < bytes.length; at += BLOCK) parts.push(digest(bytes.subarray(at, at + BLOCK), "base64"));
  files[name] = { bytes: bytes.length, parts, sha256: digest(bytes, "hex") };
  t.after(() => { files[name] = real; });
}

function fixture(t, reply) {
  const saved = new Map(), opened = new Set(), requests = [];
  const store = {
    match: async url => saved.get(url)?.clone(),
    delete: async url => saved.delete(url),
    put: async (url, response) => { saved.set(url, new Response(await response.arrayBuffer())); },
  };
  const before = Object.getOwnPropertyDescriptor(globalThis, "caches");
  Object.defineProperty(globalThis, "caches", { configurable: true, value: { open: async name => { opened.add(name); return store; } } });
  t.after(() => before ? Object.defineProperty(globalThis, "caches", before) : delete globalThis.caches);
  t.mock.method(globalThis, "fetch", async (url, options) => {
    requests.push({ url, range: options.headers?.Range });
    assert.equal(options.credentials, "omit");
    assert.equal(options.referrerPolicy, "no-referrer");
    options.signal.throwIfAborted();
    return reply(requests.length, options, url);
  });
  return { saved, opened, requests, store };
}

const pieces = (bytes, size, end) => new ReadableStream({
  start(stream) {
    for (let at = 0; at < bytes.length; at += size) stream.enqueue(bytes.slice(at, at + size));
    end ? end(stream) : stream.close();
  },
});
const failure = (code, status) => error => {
  assert.equal(error.code, code);
  if (status) assert.equal(error.status, status);
  assert.match(error.message, /download/);
  assert.doesNotMatch(error.message, /https?:|\.onnx|\.json|\.whl/);
  return true;
};
const small = Uint8Array.from({ length: 3000 }, (_, i) => i * 7);
const large = new Uint8Array(2 * BLOCK + 1234).map((_, i) => i * 31 >> 3);

function zip(entries) {
  const locals = [], central = [];
  let offset = 0;
  for (const [name, data, method] of entries) {
    const body = method ? deflateRawSync(data) : Buffer.from(data), title = Buffer.from(name);
    const local = Buffer.alloc(30), record = Buffer.alloc(46), extra = Buffer.alloc(9);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(title.length, 26);
    local.writeUInt16LE(extra.length, 28); // Only here, as real zips do.
    record.writeUInt32LE(0x02014b50, 0);
    record.writeUInt16LE(method, 10);
    record.writeUInt32LE(crc32(data), 16);
    record.writeUInt32LE(body.length, 20);
    record.writeUInt32LE(data.length, 24);
    record.writeUInt16LE(title.length, 28);
    record.writeUInt32LE(offset, 42);
    locals.push(local, title, extra, body);
    central.push(record, title);
    offset += 30 + title.length + extra.length + body.length;
  }
  const directory = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, directory, end]));
}

test("every file the analysis asks for has an exact public pin", () => {
  const wanted = [...NANO_FILES.map(f => "nano/" + f), ...CHECKS.map(f => f + ".onnx")];
  assert.deepEqual(VIDEO_ASSETS.map(a => a.path).sort(), wanted.sort());
  const text = readFileSync(new URL("../src/tools/edit-video/origins.json", import.meta.url), "utf8");
  assert.deepEqual(checkManifest(JSON.parse(text), { text }), []);
  for (const { url, bytes } of VIDEO_ASSETS) {
    assert.match(url, /^https:\/\/(huggingface\.co\/[\w.-]+\/[\w.-]+\/resolve\/[a-f0-9]{40}|files\.pythonhosted\.org\/packages\/[a-f0-9]{2}\/[a-f0-9]{2}\/[a-f0-9]{60})\//);
    assert.ok(bytes > 0);
  }
  assert.deepEqual(asset("clarity.onnx"), { path: "clarity.onnx", url: CLARITY_URL, bytes: CLARITY_BYTES });
  const sizes = new Map(VIDEO_ASSETS.map(a => [a.url, a.bytes]));
  assert.equal(sizes.size, VIDEO_ASSETS.length - 1);
  assert.equal([...sizes.values()].reduce((a, b) => a + b), 578931695);
  // PyPI publishes this digest for the package.
  assert.equal(origins["onnx-asr"].files[WHEEL].sha256, "086b6b8caf6986e23d80a992dec4066e4427df315345a0bb0f342002861141cd");
  assert.equal(VIDEO_CACHE, "td-edit-video-v1");
  assert.equal(CLARITY_CACHE, VIDEO_CACHE);
});

test("a checked file is saved once and opens without a connection", async t => {
  pin(t, "silero-vad-onnx", "silero_vad.onnx", small);
  const { saved, opened, requests } = fixture(t, () => new Response(pieces(small, 700)));
  for (let visit = 0; visit < 2; visit++) {
    const steps = [];
    const bytes = await fetchVideoAsset("silero.onnx", undefined, (...args) => steps.push(args));
    assert.deepEqual(bytes, small);
    assert.equal(bytes.byteLength, bytes.buffer.byteLength);
    assert.ok(steps.every(args => args.length === 1));
    const shown = steps.flat();
    assert.equal(shown[0], 0);
    assert.equal(shown.at(-1), 1);
    assert.equal(shown.filter(f => f === 1).length, 1);
    assert.deepEqual(shown, [...shown].sort((a, b) => a - b));
    if (!visit) assert.ok(shown.length > 3);
    bytes.fill(0); // The caller owns its copy.
  }
  assert.equal(requests.length, 1);
  assert.deepEqual([...saved.keys()], [asset("silero.onnx").url]);
  assert.deepEqual([...opened], ["td-edit-video-v1"]);
});

// Use the real encoder's cache layout with a tiny stand-in for its pinned bytes.
function encoderCache(t) {
  const path = "nano/onnx/encoder_model_q4.onnx_data";
  pin(t, "cohere-transcribe-2.0-nano-ONNX", path.slice(5), small);
  const { saved, requests, store } = fixture(t, () => new Response(small));
  const { url } = asset(path);
  const notes = [], writes = [];
  store.put = async (key, response) => {
    const bytes = await response.arrayBuffer();
    writes.push(key);
    if (bytes.byteLength > small.length / 2) throw new DOMException("Entry too large", "UnknownError");
    saved.set(key, new Response(bytes, { headers: response.headers }));
  };
  const load = signal => fetchVideoAsset(path, signal, undefined, n => notes.push(n));
  return { load, saved, requests, store, url, notes, writes };
}

test("an encoder rejected as one cache entry is reused and checked on the next visit", async t => {
  const { load, saved, requests, url, notes, writes } = encoderCache(t);
  const first = await load();
  assert.deepEqual(first, small);
  first.fill(0);
  assert.deepEqual(await load(), small);
  assert.equal(requests.length, 1);
  assert.ok(saved.size > 1);
  assert.equal(writes.at(-1), url);
  assert.deepEqual(notes.map(n => n.stage), ["cache_miss", "cache_hit"]);
  const tail = [...saved.keys()].find(key => key !== url);
  const damaged = new Uint8Array(await saved.get(tail).clone().arrayBuffer());
  damaged[0] ^= 1;
  saved.set(tail, new Response(damaged, { headers: saved.get(tail).headers }));
  assert.deepEqual(await load(), small);
  assert.ok(notes.some(n => n.err?.code === "hash_mismatch"));
  assert.equal(requests.length, 2);
  saved.delete(tail);
  assert.deepEqual(await load(), small);
  assert.equal(requests.length, 3);
  assert.deepEqual(await load(), small);
  assert.equal(requests.length, 3);
});

test("a full cache never retries a whole file or leaves an incomplete encoder", async t => {
  const { load, saved, requests, store, notes, writes } = encoderCache(t);
  const put = store.put;
  const full = () => { throw new DOMException("Full", "QuotaExceededError"); };
  store.put = async (...args) => writes.length === 2 ? full() : put(...args);
  assert.deepEqual(await load(), small);
  assert.equal(writes.length, 2); // whole file rejected, one part stored before the quota ran out
  assert.equal(saved.size, 0);
  store.put = t.mock.fn(full);
  assert.deepEqual(await load(), small);
  assert.equal(store.put.mock.callCount(), 1);
  assert.equal(saved.size, 0);
  assert.equal(requests.length, 2);
  assert.deepEqual(notes.filter(n => n.err).map(n => n.err.code), ["quota_exceeded", "quota_exceeded"]);
});

test("cancelling a split save leaves nothing ready and cancelling a read preserves the copy", async t => {
  const { load, saved, store, url, requests } = encoderCache(t);
  const put = store.put, match = store.match;
  const writer = new AbortController(), reader = new AbortController();
  store.put = async (...args) => { await put(...args); writer.abort(); };
  await assert.rejects(load(writer.signal), { name: "AbortError" });
  assert.equal(saved.size, 0);
  store.put = put;
  assert.deepEqual(await load(), small);
  store.match = async key => { if (key !== url) reader.abort(); return match(key); };
  await assert.rejects(load(reader.signal), { name: "AbortError" });
  store.match = match;
  assert.deepEqual(await load(), small);
  assert.equal(requests.length, 2);
});

test("a browser accepting the whole encoder keeps the original single entry", async t => {
  const { load, saved, requests, store, url } = encoderCache(t);
  store.put = async (key, response) => saved.set(key, response);
  assert.deepEqual(await load(), small);
  assert.deepEqual(await load(), small);
  assert.deepEqual([...saved.keys()], [url]);
  assert.equal(requests.length, 1);
});

test("an interrupted split write cannot strand parts after a whole file succeeds", async t => {
  const { load, saved, requests, store, url } = encoderCache(t);
  await load();
  saved.delete(url); // Only the later parts made it to storage before the worker closed.
  const other = "https://example.com/other";
  saved.set(other, new Response("keep"));
  store.put = async (key, response) => saved.set(key, response);
  assert.deepEqual(await load(), small);
  assert.deepEqual([...saved.keys()], [other, url]);
  assert.equal(requests.length, 2);
});

test("a damaged saved copy is replaced", async t => {
  pin(t, "ced-tiny", "model.onnx", small);
  const { saved, requests } = fixture(t, () => new Response(small));
  const { url } = asset("sounds.onnx");
  for (const damaged of [small.map(b => b ^ 1), small.subarray(5)]) {
    saved.set(url, new Response(damaged));
    assert.deepEqual(await fetchVideoAsset("sounds.onnx"), small);
    assert.deepEqual(new Uint8Array(await saved.get(url).clone().arrayBuffer()), small);
  }
  assert.equal(requests.length, 2);
});

test("damaged downloads are tried once more and never saved", async t => {
  pin(t, "firered-vad-onnx", "model.onnx", small);
  const bad = small.map(b => b ^ 1);
  let good = 2;
  const { saved, requests } = fixture(t, n => new Response(n === good ? small : bad));
  assert.deepEqual(await fetchVideoAsset("fire.onnx"), small);
  assert.equal(requests.length, 2);
  saved.clear();
  good = 0;
  await assert.rejects(fetchVideoAsset("fire.onnx"), failure("hash_mismatch"));
  assert.equal(requests.length, 4);
  assert.equal(saved.size, 0);
});

test("short, long and refused downloads fail with a fixed reason", async t => {
  pin(t, "marblenet-vad-onnx", "model.onnx", small);
  let reply;
  const { saved, requests } = fixture(t, () => reply());
  const tries = async (next, expected, count) => {
    reply = next;
    const before = requests.length, { error } = await clock(t, () => fetchVideoAsset("marble.onnx"));
    expected(error);
    assert.equal(requests.length - before, count);
  };
  await tries(() => new Response(small.subarray(1)), failure("truncated"), 5);
  await tries(() => new Response(new Uint8Array([...small, 1])), failure("size_mismatch"), 2);
  await tries(() => new Response("", { status: 503 }), failure("fetch_failed", 503), 5);
  await tries(() => new Response("", { status: 404 }), failure("fetch_failed", 404), 1);
  assert.equal(saved.size, 0);
  await assert.rejects(fetchVideoAsset("other.onnx"), failure("bad_format"));
});

test("a dropped large download continues after its last checked block", async t => {
  pin(t, "pyannote-segmentation-3.0", "onnx/model.onnx", large);
  const drop = stream => stream.error(new TypeError("network error"));
  const { requests } = fixture(t, (n, { headers }) => {
    const from = Number(headers?.Range.match(/\d+/)[0] ?? 0);
    // One checked block a time, plus some of the next.
    const rest = large.subarray(from), body = n < 3 ? rest.subarray(0, BLOCK + 500) : rest;
    let sent = 0;
    return new Response(new ReadableStream({ pull(stream) {
      if (sent < body.length) return stream.enqueue(body.slice(sent, sent += 1024 * 1024));
      n < 3 ? drop(stream) : stream.close();
    } }), { status: from ? 206 : 200 });
  });
  const shown = [];
  assert.deepEqual(await fetchVideoAsset("speakers.onnx", undefined, f => shown.push(f)), large);
  assert.deepEqual(requests.map(r => r.range), [undefined, `bytes=${BLOCK}-`, `bytes=${2 * BLOCK}-`]);
  assert.deepEqual(shown, [...shown].sort((a, b) => a - b));
});

test("a host that ignores Range starts the file again", async t => {
  pin(t, "pyannote-segmentation-3.0", "onnx/model.onnx", large);
  const bad = large.slice();
  bad[BLOCK + 9] ^= 1;
  const { requests } = fixture(t, n => new Response(pieces(n === 1 ? bad : large, 1024 * 1024)));
  assert.deepEqual(await fetchVideoAsset("speakers.onnx"), large);
  assert.deepEqual(requests.map(r => r.range), [undefined, `bytes=${BLOCK}-`]);
});

test("cancelling stops the download at once and saves nothing", async t => {
  pin(t, "silero-vad-onnx", "silero_vad.onnx", small);
  const reason = new DOMException("Stopped", "AbortError");
  const early = AbortSignal.abort(reason), late = new AbortController();
  let stopped;
  const { saved, requests } = fixture(t, (_, { signal }) => new Response(new ReadableStream({
    start(stream) {
      stream.enqueue(small.slice(0, 1000));
      signal.addEventListener("abort", () => { stopped = true; stream.error(signal.reason); });
    },
  })));
  await assert.rejects(fetchVideoAsset("silero.onnx", early), e => e === reason);
  assert.equal(requests.length, 0);
  await assert.rejects(fetchVideoAsset("silero.onnx", late.signal, f => { if (f > 0.3) late.abort(reason); }), e => e === reason);
  assert.equal(requests.length, 1);
  assert.equal(stopped, true);
  assert.equal(saved.size, 0);
});

test("a silent connection times out", async t => {
  pin(t, "silero-vad-onnx", "silero_vad.onnx", small);
  const { requests } = fixture(t, (_, { signal }) => new Promise((_, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason));
  }));
  const { error, waited } = await clock(t, () => fetchVideoAsset("silero.onnx"));
  failure("timeout")(error);
  assert.equal(requests.length, 5);
  assert.ok(waited >= 77500 && waited < 80000, "waited " + waited);
});

test("a large download survives a short outage and gives up on a long one", async t => {
  pin(t, "pyannote-segmentation-3.0", "onnx/model.onnx", large);
  let now = 0, back = 3000;
  const { saved, requests } = fixture(t, (n, { headers }) => {
    if (n > 1 && now < back) throw new TypeError("Failed to fetch");
    const from = Number(headers?.Range.match(/\d+/)[0] ?? 0), rest = large.subarray(from);
    if (n > 1) return new Response(rest, { status: 206 });
    // The connection drops partway into the second block.
    let sent = 0;
    return new Response(new ReadableStream({ pull(stream) {
      if (sent < BLOCK + 500) stream.enqueue(rest.slice(sent, sent = Math.min(sent + 1024 * 1024, BLOCK + 500)));
      else stream.error(new TypeError("network error"));
    } }));
  });
  const shown = [];
  const load = () => fetchVideoAsset("speakers.onnx", undefined, f => shown.push(f));
  const { value } = await clock(t, load, time => { now = time; });
  assert.deepEqual(value, large);
  // Tries at 0.5 s and 2.5 s fail. The one at 7.5 s keeps the first block.
  assert.deepEqual(requests.map(r => r.range), [undefined, ...Array(3).fill(`bytes=${BLOCK}-`)]);
  assert.deepEqual(shown, [...shown].sort((a, b) => a - b));

  saved.clear();
  requests.length = now = 0;
  back = Infinity;
  const { error, waited } = await clock(t, load, time => { now = time; });
  assert.equal(error.message, "Failed to fetch");
  assert.equal(requests.length, 5);
  assert.ok(waited >= 17500 && waited < 20000, "waited " + waited);
  assert.equal(saved.size, 0);
});

test("cancelling during an outage does not wait for the next try", async t => {
  pin(t, "silero-vad-onnx", "silero_vad.onnx", small);
  const { requests } = fixture(t, () => { throw new TypeError("Failed to fetch"); });
  const controller = new AbortController(), reason = new DOMException("Stopped", "AbortError");
  // At 3 s it is partway through the 5 s wait.
  const { error, waited } = await clock(t, () => fetchVideoAsset("silero.onnx", controller.signal),
    time => { if (time === 3000) controller.abort(reason); });
  assert.equal(error, reason);
  assert.equal(requests.length, 3);
  assert.ok(waited <= 3200, "waited " + waited);
});

test("both sound preprocessors come out of one saved package", async t => {
  const folder = "onnx_asr/preprocessors/data/", a = small.subarray(0, 900), b = small.subarray(900);
  const wheel = zip([["onnx_asr/__init__.py", new Uint8Array(3), 0], [folder + "firered_conv.onnx", a, 8], [folder + "nemo80_vad_conv.onnx", b, 0]]);
  pin(t, "onnx-asr", WHEEL, wheel);
  const { saved, requests } = fixture(t, () => new Response(wheel));
  assert.deepEqual(await fetchVideoAsset("firered_conv.onnx"), a.slice());
  assert.deepEqual(await fetchVideoAsset("nemo80_vad_conv.onnx"), b.slice());
  assert.equal(requests.length, 1);
  assert.deepEqual([...saved.keys()], [asset("firered_conv.onnx").url]);
  await assert.rejects(unzip(wheel, "missing"), failure("bad_format"));
  await assert.rejects(unzip(small, "missing"), failure("bad_format"));
});

test("the hesitation model goes to its own loader", async t => {
  const { requests } = fixture(t, () => new Response("", { status: 404 }));
  await assert.rejects(fetchVideoAsset("clarity.onnx"), failure("fetch_failed", 404));
  assert.deepEqual(requests.map(r => r.url), [CLARITY_URL]);
});
