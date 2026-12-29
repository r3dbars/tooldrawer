// The files Reframe Video downloads, and the page's side of its analysis: the workers
// it starts, what it does when one fails, its progress and its load reports. The video,
// the workers and the models are stand-ins here.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { gunzipSync, gzipSync } from "node:zlib";
import { build } from "esbuild";
import { checkManifest } from "../scripts/add-model.mjs";
import { LARGEST_CONSTANT, constants, packGraph } from "../scripts/pack-lr-asd.mjs";
import { VIDEO_ASSETS, VIDEO_CACHE, fetchVideoAsset, videoOrigins } from "../src/tools/edit-video/assets.js";
import { REFRAME_ASSETS, REFRAME_CACHE, REFRAME_TOTAL_BYTES, fetchReframeAsset } from "../src/tools/reframe-video/assets.js";
import { allowWebGpu, boxReader, createWork, helpersFor, putScores, watchQuiet } from "../src/tools/reframe-video/analyze.js";
import { speechSpans } from "../src/tools/reframe-video/asd.js";
import { validEvent } from "../src/worker/event-schema.js";
import { LR_ASD_BYTES, LR_ASD_CACHE, LR_ASD_URL, loadLrAsd, rebuildGraph } from "../src/tools/reframe-video/lr-asd.js";
import graphs from "../src/tools/reframe-video/lr-asd-graph.json" with { type: "json" };
import origins from "../src/tools/reframe-video/origins.json" with { type: "json" };

const BLOCK = 4 * 1024 * 1024;
const BUILT = {
  front: { bytes: 2553816, sha256: "8347292be6675bda516044b4142e31ab2b6da331b8cf5a767889096ddfcd14e2" },
  back: { bytes: 832884, sha256: "5ab90cec3efe3fdf07fd955efb7ff1859e9c1835ad2a6a43f9960d21c4273cf3" },
};
// The published weights never go in Git. Point REFRAME_WEIGHTS at a copy to
// check the real rebuild; without one, those tests say they were skipped.
const WEIGHTS = process.env.REFRAME_WEIGHTS || "/tmp/reframe-work/proto-asd/dl/hf-talkset/finetuning_TalkSet.model";
const noWeights = !existsSync(WEIGHTS) && "needs published TalkSet weights; set REFRAME_WEIGHTS to the finetuning file";
const published = () => new Uint8Array(readFileSync(WEIGHTS));

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const digest = (bytes, form) => createHash("sha256").update(bytes).digest(form);
const asset = path => REFRAME_ASSETS.find(a => a.path === path);
const failure = (code, status) => error => {
  assert.equal(error.code, code);
  if (status) assert.equal(error.status, status);
  assert.match(error.message, /download/);
  assert.doesNotMatch(error.message, /https?:|\.onnx|\.json|\.model|lr-asd/);
  return true;
};

// Stand-in bytes for a pinned file: point its entry at them for one test.
function pin(t, key, name, bytes) {
  const { files } = origins[key], real = files[name], parts = [];
  for (let at = 0; at < bytes.length; at += BLOCK) parts.push(digest(bytes.subarray(at, at + BLOCK), "base64"));
  files[name] = { bytes: bytes.length, parts, sha256: digest(bytes, "hex") };
  t.after(() => { files[name] = real; });
}

function fixture(t, reply) {
  const stores = new Map(), requests = [];
  const store = name => {
    if (!stores.has(name)) stores.set(name, new Map());
    const saved = stores.get(name);
    return {
      match: async url => saved.get(url)?.clone(),
      delete: async url => saved.delete(url),
      put: async (url, response) => { saved.set(url, new Response(await response.arrayBuffer())); },
    };
  };
  const before = Object.getOwnPropertyDescriptor(globalThis, "caches");
  Object.defineProperty(globalThis, "caches", { configurable: true, value: {
    open: async name => store(name),
    match: async (url, { cacheName }) => stores.get(cacheName)?.get(url)?.clone(),
  } });
  t.after(() => before ? Object.defineProperty(globalThis, "caches", before) : delete globalThis.caches);
  t.mock.method(globalThis, "fetch", async (url, options) => {
    requests.push({ url, range: options.headers?.Range });
    assert.equal(options.credentials, "omit");
    assert.equal(options.referrerPolicy, "no-referrer");
    options.signal.throwIfAborted();
    return reply(requests.length, options, url);
  });
  return { stores, requests };
}

// Runs the work on a mock clock. Resolves to its outcome and the time it took.
async function clock(t, work) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  let outcome, waited = 0;
  work().then(value => { outcome = { value }; }, error => { outcome = { error }; });
  for (; waited <= 120000; waited += 100) {
    // Hashing finishes outside the mock clock, so give it real time.
    for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve));
    if (outcome) break;
    t.mock.timers.tick(100);
  }
  t.mock.timers.reset();
  assert.ok(outcome, "still waiting");
  return { ...outcome, waited };
}

const pieces = (bytes, size, end) => new ReadableStream({
  start(stream) {
    for (let at = 0; at < bytes.length; at += size) stream.enqueue(bytes.slice(at, at + size));
    end ? end(stream) : stream.close();
  },
});
const small = Uint8Array.from({ length: 3000 }, (_, i) => i * 7);
const large = new Uint8Array(2 * BLOCK + 1234).map((_, i) => i * 31 >> 3);
const DFINE = ["dfine-nano-coco-ONNX", "onnx/model.onnx"];
const SILERO = ["silero-vad-onnx", "silero_vad.onnx"];

test("every model file has an exact public pin", () => {
  const text = read("src/tools/reframe-video/origins.json");
  assert.deepEqual(checkManifest(JSON.parse(text), { text }), []);
  assert.doesNotMatch(text, /storage\.googleapis\.com/);
  for (const { revision, files } of Object.values(origins)) {
    assert.match(revision, /^[a-f0-9]{40}$/);
    for (const { bytes, parts, sha256 } of Object.values(files)) {
      assert.match(sha256, /^[a-f0-9]{64}$/);
      assert.equal(parts.length, Math.ceil(bytes / BLOCK));
      for (const part of parts) assert.match(part, /^[A-Za-z0-9+/]{43}=$/);
      // One block covers a small file, so its two hashes must agree.
      if (parts.length === 1) assert.equal(Buffer.from(parts[0], "base64").toString("hex"), sha256);
    }
  }
});

test("the asset list covers every pinned file once", () => {
  assert.deepEqual(REFRAME_ASSETS.map(a => a.path),
    ["leanscene-features.onnx", "leanscene-head.onnx", "yunet.onnx", "dfine-nano.onnx", "silero.onnx", "lr-asd.model"]);
  for (const { url } of REFRAME_ASSETS) assert.match(url, /^https:\/\/huggingface\.co\/[\w.-]+\/[\w.-]+\/resolve\/[a-f0-9]{40}\/[\w./-]+$/);
  assert.equal(new Set(REFRAME_ASSETS.map(a => a.url)).size, REFRAME_ASSETS.length);
  assert.equal(REFRAME_ASSETS.length, Object.values(origins).flatMap(o => Object.keys(o.files)).length);
  assert.equal(REFRAME_TOTAL_BYTES, 22883090);
  assert.equal(REFRAME_CACHE, "td-reframe-video-v1");
  assert.equal(LR_ASD_CACHE, REFRAME_CACHE);
  assert.deepEqual(asset("lr-asd.model"), { path: "lr-asd.model", url: LR_ASD_URL, bytes: LR_ASD_BYTES });
  // Sharing Edit Video's saved copy depends on the same address.
  assert.equal(asset("silero.onnx").url, VIDEO_ASSETS.find(a => a.path === "silero.onnx").url);
});

test("the speaker graphs are tiny and hold no weights", () => {
  assert.ok(read("src/tools/reframe-video/lr-asd-graph.json").length < 12 * 1024);
  assert.deepEqual(Object.keys(graphs), ["front", "back"]);
  for (const [name, { bytes, sha256, runs, graph }] of Object.entries(graphs)) {
    assert.deepEqual({ bytes, sha256 }, BUILT[name]);
    const text = gunzipSync(Buffer.from(graph, "base64")), blank = Buffer.alloc(bytes), filled = new Set();
    let from = 0, at = 0;
    for (const [before, offset, size] of runs) {
      assert.ok(before >= 0 && size > 0 && offset >= 0 && offset + size <= LR_ASD_BYTES);
      text.copy(blank, at, from, from += before);
      filled.add(at += before);
      at += size;
    }
    text.copy(blank, at, from);
    assert.equal(at + text.length - from, bytes);
    // What is left in Git after the weights are taken out.
    const kept = constants(blank).filter(c => !filled.has(c.start));
    assert.ok(kept.length);
    for (const { start, end } of kept) assert.ok(end - start <= LARGEST_CONSTANT);
  }
});

test("the packer refuses to keep a weight that is not in the published file", () => {
  // ModelProto { graph { initializer { data_type: FLOAT, raw_data } } }
  const field = (id, body) => Buffer.concat([Buffer.from([id << 3 | 2, body.length]), body]);
  const model = data => field(7, field(5, Buffer.concat([Buffer.from([2 << 3, 1]), field(9, data)])));
  const weight = Buffer.from(small.subarray(1, 81));
  assert.throws(() => packGraph(model(weight), Buffer.alloc(500)), /missing from the weight file/);
  const { runs } = packGraph(model(weight), Buffer.concat([Buffer.alloc(9, 255), weight]));
  assert.deepEqual(runs.map(run => run.slice(1)), [[9, 80]]);
});

test("a rebuild refuses weights of the wrong size, damaged weights and a damaged graph", async () => {
  for (const spec of Object.values(graphs)) {
    await assert.rejects(rebuildGraph(new Uint8Array(LR_ASD_BYTES - 1), spec), failure("size_mismatch"));
    await assert.rejects(rebuildGraph(new Uint8Array(LR_ASD_BYTES), spec), failure("hash_mismatch"));
    const graph = gzipSync(gunzipSync(Buffer.from(spec.graph, "base64")).subarray(1)).toString("base64");
    await assert.rejects(rebuildGraph(new Uint8Array(LR_ASD_BYTES), { ...spec, graph }), failure("size_mismatch"));
  }
  const reason = Error("stop");
  await assert.rejects(rebuildGraph(new Uint8Array(LR_ASD_BYTES), graphs.back, AbortSignal.abort(reason)), error => error === reason);
  await assert.rejects(loadLrAsd(undefined, undefined, undefined, new Uint8Array(5)), failure("size_mismatch"));
  await assert.rejects(loadLrAsd(undefined, undefined, undefined, new Uint8Array(LR_ASD_BYTES)), failure("hash_mismatch"));
});

test("the published weights rebuild both graphs byte for byte", { skip: noWeights }, async t => {
  const { requests } = fixture(t, () => assert.fail("no request expected"));
  const weights = published(), steps = [];
  const built = await loadLrAsd(undefined, f => steps.push(f), undefined, weights);
  assert.deepEqual(Object.keys(built), ["front", "back"]);
  for (const name in BUILT) assert.deepEqual({ bytes: built[name].length, sha256: digest(built[name], "hex") }, BUILT[name]);
  assert.equal(steps[0], 0);
  assert.equal(steps.at(-1), 1);
  assert.deepEqual(steps, [...new Set(steps)].sort((a, b) => a - b));
  assert.equal(requests.length, 0);
  // One changed bit inside a weight.
  weights[graphs.front.runs[5][1]] ^= 1;
  await assert.rejects(rebuildGraph(weights, graphs.front), failure("hash_mismatch"));
});

test("the speaker weights download once and serve both graphs", { skip: noWeights }, async t => {
  const weights = published();
  const { stores, requests } = fixture(t, () => new Response(pieces(weights, 1 << 20)));
  const notes = [];
  const { front, back } = await fetchReframeAsset("lr-asd", undefined, undefined, n => notes.push(n.stage));
  assert.equal(digest(front, "hex"), BUILT.front.sha256);
  assert.equal(digest(back, "hex"), BUILT.back.sha256);
  assert.deepEqual(await fetchReframeAsset("lr-asd-front.onnx", undefined, undefined, n => notes.push(n.stage)), front);
  assert.deepEqual(await fetchReframeAsset("lr-asd-back.onnx"), back);
  assert.deepEqual(await fetchReframeAsset("lr-asd.model"), weights);
  assert.deepEqual(notes, ["cache_miss", "cache_hit"]);
  assert.deepEqual(requests, [{ url: LR_ASD_URL, range: undefined }]);
  assert.deepEqual([...stores.keys()], [REFRAME_CACHE]);
  assert.deepEqual([...stores.get(REFRAME_CACHE).keys()], [LR_ASD_URL]);
});

test("an unknown name is refused without a request", async t => {
  const { requests } = fixture(t, () => assert.fail("no request expected"));
  for (const path of ["other.onnx", "", "toString", "../silero.onnx", "https://example.com/a.onnx"]) {
    await assert.rejects(fetchReframeAsset(path), failure("bad_format"));
  }
  assert.equal(requests.length, 0);
});

test("a checked file is saved once, and a damaged copy is replaced", async t => {
  pin(t, ...DFINE, small);
  const { stores, requests } = fixture(t, () => new Response(pieces(small, 700)));
  const { url } = asset("dfine-nano.onnx");
  for (let visit = 0; visit < 2; visit++) {
    const steps = [];
    const bytes = await fetchReframeAsset("dfine-nano.onnx", undefined, f => steps.push(f));
    assert.deepEqual(bytes, small);
    assert.equal(steps[0], 0);
    assert.equal(steps.at(-1), 1);
    assert.deepEqual(steps, [...new Set(steps)].sort((a, b) => a - b));
    bytes.fill(0); // The caller owns its copy.
  }
  assert.equal(requests.length, 1);
  stores.get(REFRAME_CACHE).set(url, new Response(new Uint8Array(small.length)));
  assert.deepEqual(await fetchReframeAsset("dfine-nano.onnx"), small);
  assert.equal(requests.length, 2);
});

test("Edit Video's saved speech detector is reused only when it is intact", async t => {
  pin(t, ...SILERO, small);
  const { stores, requests } = fixture(t, () => new Response(small));
  const { url } = asset("silero.onnx");
  stores.set("td-edit-video-v1", new Map([[url, new Response(small)]]));
  assert.deepEqual(await fetchReframeAsset("silero.onnx"), small);
  assert.equal(requests.length, 0);
  assert.ok(stores.get(REFRAME_CACHE).has(url));
  stores.get(REFRAME_CACHE).clear();
  stores.set("td-edit-video-v1", new Map([[url, new Response(new Uint8Array(small.length))]]));
  assert.deepEqual(await fetchReframeAsset("silero.onnx"), small);
  assert.equal(requests.length, 1);
  assert.ok(stores.get("td-edit-video-v1").has(url)); // Not ours to delete.
});

test("either video tool can restore its damaged detector from the other tool offline", async t => {
  pin(t, ...SILERO, small);
  const [key, name] = SILERO, { files } = videoOrigins[key], real = files[name];
  files[name] = origins[key].files[name];
  t.after(() => { files[name] = real; });
  const { stores, requests } = fixture(t, () => new Response(null, { status: 404 }));
  const { url } = asset("silero.onnx");
  for (const [owner, target, load] of [[REFRAME_CACHE, VIDEO_CACHE, fetchVideoAsset], [VIDEO_CACHE, REFRAME_CACHE, fetchReframeAsset]]) {
    const source = new Response(small);
    stores.set(owner, new Map([[url, source]]));
    stores.set(target, new Map([[url, new Response(small.with(0, 1))]]));
    assert.deepEqual(await load("silero.onnx"), small);
    assert.equal(stores.get(owner).get(url), source);
    assert.equal(source.bodyUsed, false);
    stores.delete(owner);
    assert.deepEqual(await load("silero.onnx"), small);
  }
  assert.deepEqual(requests, []);
});

test("a lost connection continues after the last checked block", async t => {
  pin(t, ...DFINE, large);
  const { requests } = fixture(t, n => n === 1
    ? new Response(pieces(large.subarray(0, BLOCK + 500), 1 << 20, s => s.close()))
    : new Response(pieces(large.subarray(BLOCK), 1 << 20), { status: 206 }));
  const { value, error } = await clock(t, () => fetchReframeAsset("dfine-nano.onnx"));
  assert.ifError(error);
  assert.ok(Buffer.from(large).equals(value));
  assert.deepEqual(requests.map(r => r.range), [undefined, `bytes=${BLOCK}-`]);
});

test("damaged bytes, a refused request and a stalled host fail and save nothing", async t => {
  pin(t, ...DFINE, small);
  let reply;
  const { stores, requests } = fixture(t, (n, options) => reply(options));
  const run = async next => {
    reply = next;
    requests.length = 0;
    return { ...await clock(t, () => fetchReframeAsset("dfine-nano.onnx")), tries: requests.length };
  };
  const damaged = await run(() => new Response(new Uint8Array(small.length)));
  failure("hash_mismatch")(damaged.error);
  assert.equal(damaged.tries, 2);
  const refused = await run(() => new Response("no", { status: 404 }));
  failure("fetch_failed", 404)(refused.error);
  assert.equal(refused.tries, 1);
  const stalled = await run(({ signal }) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason))));
  failure("timeout")(stalled.error);
  assert.equal(stalled.tries, 5);
  assert.ok(stalled.waited >= 5 * 12000 + 17500 && stalled.waited < 80000, String(stalled.waited));
  assert.equal(stores.get(REFRAME_CACHE).size, 0);
});

// Sets globals for one test.
function globals(t, values) {
  for (const [key, value] of Object.entries(values)) {
    const before = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    t.after(() => before ? Object.defineProperty(globalThis, key, before) : delete globalThis[key]);
  }
}

test("a busy host gets four more tries, and a refusal none", async t => {
  pin(t, ...DFINE, small);
  // Record each attempt. After the last response, Web Crypto finishes on a
  // real worker thread while our mock clock can advance by several seconds.
  let reply, attempts;
  const { stores, requests } = fixture(t, n => {
    attempts.push(Date.now());
    return reply(n);
  });
  const run = async next => {
    reply = next;
    attempts = [];
    requests.length = 0;
    return { ...await clock(t, () => fetchReframeAsset("dfine-nano.onnx")), attempts };
  };
  for (const status of [408, 425, 429]) {
    const busy = await run(n => n < 3 ? new Response("later", { status }) : new Response(small));
    assert.deepEqual(busy.value, small);
    assert.deepEqual(busy.attempts, [0, 500, 2500]);
    stores.get(REFRAME_CACHE).clear();
  }
  const never = await run(() => new Response("later", { status: 429 }));
  failure("fetch_failed", 429)(never.error);
  assert.deepEqual(never.attempts, [0, 500, 2500, 7500, 17500]);
  for (const status of [401, 403, 404, 410]) {
    const refused = await run(() => new Response("no", { status }));
    failure("fetch_failed", status)(refused.error);
    assert.deepEqual(refused.attempts, [0], String(status));
  }
});

test("a download that lost the network waits a minute for it, once for each stretch that arrives", async t => {
  pin(t, ...DFINE, small);
  const nav = { onLine: true };
  globals(t, { navigator: nav });
  let up = false, first = true, resumedAt;
  const { requests } = fixture(t, () => {
    if (up) {
      resumedAt = Date.now();
      return new Response(small);
    }
    nav.onLine = false;
    if (!first) throw new TypeError("network");
    first = false;
    return new Response(pieces(small.subarray(0, 2000), 1000, stream => stream.close()));
  });
  const steps = [], back = await clock(t, () => {
    setTimeout(() => { up = nav.onLine = true; }, 50000);
    return fetchReframeAsset("dfine-nano.onnx", undefined, f => steps.push(f));
  });
  assert.deepEqual(back.value, small);
  assert.ok(resumedAt >= 50000 && resumedAt < 53000, String(resumedAt));
  assert.deepEqual(steps, [...new Set(steps)].sort((a, b) => a - b), "the bar never goes back");
  assert.equal(requests.length, 6);

  // Never back: the first error, after the tries and the minute.
  fixture(t, () => { throw new TypeError("network"); });
  const start = await clock(t, () => fetchReframeAsset("dfine-nano.onnx"));
  assert.equal(start.error?.name, "TypeError");
  assert.ok(start.waited < 20000, "offline from the start, so it says so without the minute");
  up = false;
  first = nav.onLine = true;
  fixture(t, () => {
    nav.onLine = false;
    if (!first) throw new TypeError("network");
    first = false;
    return new Response(pieces(small.subarray(0, 2000), 1000, stream => stream.close()));
  });
  const gone = await clock(t, () => fetchReframeAsset("dfine-nano.onnx"));
  assert.equal(gone.error?.name, "TypeError");
  assert.ok(gone.waited >= 77000 && gone.waited < 80000, String(gone.waited));
});

test("a cancel ends every wait of a download at once", async t => {
  pin(t, ...DFINE, small);
  const nav = { onLine: true };
  globals(t, { navigator: nav });
  for (const down of [() => new Response("later", { status: 429 }), n => {
    nav.onLine = false;
    if (n > 1) throw new TypeError("network");
    return new Response(pieces(small.subarray(0, 2000), 1000, stream => stream.close()));
  }]) for (const at of [300, 30000]) {
    nav.onLine = true;
    fixture(t, down);
    const controller = new AbortController(), reason = Error("stop");
    const { error, waited } = await clock(t, () => {
      setTimeout(() => controller.abort(reason), at);
      return fetchReframeAsset("dfine-nano.onnx", controller.signal);
    });
    if (error === reason) assert.ok(waited <= at + 200, String(waited));
    else failure("fetch_failed", 429)(error); // It had given up before.
  }
});

test("full, closed or broken storage never stops a download", async t => {
  pin(t, ...DFINE, small);
  pin(t, ...SILERO, small);
  const { requests } = fixture(t, () => new Response(small)), deny = name => async () => { throw new DOMException("no", name); };
  const store = { match: async () => undefined, delete: async () => false, put: async () => {} };
  const run = async (path, value) => {
    const notes = [];
    requests.length = 0;
    Object.defineProperty(globalThis, "caches", { configurable: true, ...value });
    assert.deepEqual(await fetchReframeAsset(path, undefined, undefined, n => notes.push(n.kind === "error" ? n.err.code : n.stage)), small);
    assert.equal(requests.length, 1);
    return notes;
  };
  for (const path of ["dfine-nano.onnx", "silero.onnx"]) {
    // A full disk, or the few megabytes a private window gets.
    const full = { ...store, put: deny("QuotaExceededError") };
    assert.deepEqual(await run(path, { value: { open: async () => full, match: async () => undefined } }), ["cache_miss", "quota_exceeded"]);
    // Private windows may refuse storage, or even the word for it.
    assert.deepEqual(await run(path, { value: { open: deny("SecurityError"), match: deny("SecurityError") } }), ["cache_unavailable", "cache_miss"]);
    assert.deepEqual(await run(path, { get() { throw new DOMException("no", "SecurityError"); } }), ["cache_unavailable", "cache_miss"]);
    assert.deepEqual(await run(path, { value: undefined }), ["cache_miss"]);
    // A damaged profile can open its storage and then fail to read it.
    const broken = { ...store, match: deny("UnknownError"), put: deny("UnknownError") };
    assert.ok((await run(path, { value: { open: async () => broken, match: deny("UnknownError") } })).includes("cache_unavailable"));
  }
});

test("a cancel stops the download with its own reason", async t => {
  pin(t, ...DFINE, small);
  // As in a browser, an abort also breaks the body that is still arriving.
  const { requests } = fixture(t, (n, { signal }) => new Response(pieces(small, 700, stream =>
    signal.addEventListener("abort", () => stream.error(signal.reason)))));
  const controller = new AbortController(), reason = Error("stop");
  await assert.rejects(fetchReframeAsset("dfine-nano.onnx", controller.signal, f => { if (f > 0.5) controller.abort(reason); }), error => error === reason);
  assert.equal(requests.length, 1);
});

test("the notice names every pinned source and carries both licences", () => {
  const text = read("public/licenses/reframe-video.txt");
  for (const [key, { repo = "onnx-community/" + key, revision }] of Object.entries(origins)) {
    assert.ok(text.includes(`https://huggingface.co/${repo}/tree/${revision}`), key);
  }
  for (const line of ["Lucas Jackson", "Shiqi Yu", "Liao Junhua", "Silero Team", "Microsoft Corporation"]) assert.match(text, new RegExp(`Copyright \\(c\\) .*${line}`));
  assert.match(text, /Permission is hereby granted, free of charge/);
  assert.match(text, /TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION[\s\S]*END OF TERMS AND CONDITIONS/);
  // Both libraries are named by version, so an upgrade must update the notice.
  const { dependencies = {}, devDependencies = {} } = JSON.parse(read("package.json")), all = { ...devDependencies, ...dependencies };
  assert.ok(text.includes("ONNX Runtime Web " + all["onnxruntime-web"]));
  assert.ok(text.includes(`Mediabunny ${all.mediabunny} (MPL-2.0)`));
});

// ---- Which computers get the graphics card and a second worker ----

const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";
const WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";
const LINUX = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";
const PHONE = "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36";
const TABLET = "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/143.0.0.0 Mobile/15E148 Safari/604.1";
const SAFARI = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Safari/605.1.15";
const FIREFOX = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:146.0) Gecko/20100101 Firefox/146.0";

test("only Chrome in its own tab on a Mac or Windows computer gets the graphics card", () => {
  const tab = {}, frame = { top: {} };
  tab.self = tab.top = tab;
  frame.self = frame;
  const ask = (userAgent, { gpu, scope = tab, pause = () => true, ...nav } = {}) =>
    allowWebGpu({ gpu, scope, pause, nav: { userAgent, gpu: {}, maxTouchPoints: 0, deviceMemory: 16, ...nav } });
  for (const agent of [MAC, WINDOWS, WINDOWS + " Edg/143.0.0.0"]) assert.equal(ask(agent), true, agent);
  assert.equal(ask(WINDOWS, { maxTouchPoints: 10 }), true, "a laptop with a touch screen");
  assert.equal(ask(MAC, { deviceMemory: undefined }), true);
  // `true` stands for our own command. It opens a chat panel and nothing else.
  for (const gpu of [undefined, true]) {
    for (const agent of [LINUX, PHONE, TABLET, IPHONE, SAFARI, FIREFOX, ""]) assert.equal(ask(agent, { gpu }), false, agent);
    assert.equal(ask(MAC, { gpu, maxTouchPoints: 5 }), false, "an iPad that says it is a Mac");
    assert.equal(ask(SAFARI, { gpu, maxTouchPoints: 5 }), false, "an iPad");
    assert.equal(ask(MAC, { gpu, deviceMemory: 4 }), false);
    assert.equal(ask(MAC, { gpu, connection: { saveData: true } }), false);
    for (const effectiveType of ["slow-2g", "2g", "3g"]) assert.equal(ask(MAC, { gpu, connection: { effectiveType } }), false);
    assert.equal(ask(MAC, { gpu, pause: () => false }), false);
    assert.equal(ask(MAC, { gpu, pause() { throw Error("blocked"); } }), false);
    assert.equal(allowWebGpu({ gpu, scope: tab, pause: () => true, nav: { userAgent: MAC } }), false, "no navigator.gpu");
    assert.equal(ask(MAC, { gpu, scope: frame }), gpu === true);
    assert.equal(ask(MAC + " Electron/39.0.0", { gpu }), gpu === true);
  }
  assert.equal(ask(MAC, { gpu: false }), false);
  assert.equal(allowWebGpu({ nav: undefined }), false);
  // A Windows tablet reads like a laptop with a touch screen, but its main pointer is a finger.
  const pointer = kind => ({ ...tab, matchMedia: query => ({ matches: query === `(pointer: ${kind})` }) });
  for (const [kind, allowed] of [["coarse", false], ["fine", true]]) {
    const scope = pointer(kind);
    scope.self = scope.top = scope;
    for (const gpu of [undefined, true]) assert.equal(ask(WINDOWS, { gpu, scope, maxTouchPoints: 10 }), allowed, kind);
  }
});

test("a second worker needs a computer with processor threads for both", () => {
  const nav = (hardwareConcurrency, userAgent = MAC, more) => ({ hardwareConcurrency, userAgent, platform: "", maxTouchPoints: 0, ...more });
  // An isolated page runs each worker on 4 threads, any other page on one.
  assert.deepEqual([4, 7, 8, 16].map(n => helpersFor(true, nav(n))), [0, 0, 1, 1]);
  assert.deepEqual([undefined, 2, 3, 4, 8].map(n => helpersFor(false, nav(n))), [0, 0, 0, 1, 1]);
  for (const agent of [PHONE, TABLET, IPHONE]) assert.equal(helpersFor(false, nav(8, agent)), 0, agent);
  assert.equal(helpersFor(false, nav(8, SAFARI, { maxTouchPoints: 5 })), 0, "an iPad that says it is a Mac");
  assert.equal(helpersFor(true, nav(10, SAFARI, { maxTouchPoints: 5, platform: "MacIntel" })), 0, "the same, isolated and with threads to spare");
  assert.equal(helpersFor(false, nav(8, WINDOWS, { maxTouchPoints: 10 })), 1, "a laptop with a touch screen");
  assert.equal(helpersFor(false, nav(8, MAC, { deviceMemory: 4 })), 0);
});

// ---- Small parts ----

test("only quiet time while the page is awake ends a job", () => {
  let now = 0, tick, ends = 0, stopped = 0;
  const watch = watchQuiet(60, () => ends++, { tick: 5, now: () => now, every: work => { tick = work; return 1; }, stop: () => stopped++ });
  const pass = (seconds, times = 1) => { while (times--) { now += seconds; tick(); } };
  pass(5, 11);
  watch.alive();
  pass(5, 11);
  assert.equal(ends, 0, "a sign of life starts the count again");
  watch.alive();
  pass(3600, 5);
  assert.equal(ends, 0, "a sleeping computer is not a hang");
  pass(5, 2);
  assert.deepEqual([ends, stopped], [1, 1]);
  watch.end();
});

test("scores land on their own pictures and leave gaps alone", () => {
  const frame = (n, faceBox = {}) => ({ t: n / 25, faceBox }), frames = [frame(10), frame(11), frame(12, null), frame(20), frame(21)];
  putScores(frames, 11, Float32Array.of(0.25, 0.5, NaN));
  putScores(frames, 20, Float32Array.of(NaN, 0.75));
  putScores(frames, 40, Float32Array.of(1));
  putScores(undefined, 0, Float32Array.of(1));
  assert.deepEqual(frames.map(f => f.asdScore), [undefined, 0.25, undefined, undefined, 0.75]);
  const boxAt = boxReader({ first: 25, boxes: Float32Array.of(1, 2, 3, 4, NaN, NaN, NaN, NaN) });
  assert.deepEqual([24, 25, 26, 27].map(f => boxAt(f / 25)), [null, { x: 1, y: 2, w: 3, h: 4 }, null, null]);
});

test("the bar never stops or goes back while the amount of work changes, and ends full", () => {
  for (const extra of [() => 0, at => at * 0.6, at => 1 - at, at => at < 0.5 ? 1 : 0.1]) {
    let now = 0, before = 0.03;
    const work = createWork({ from: before, clock: () => now });
    for (let i = 1; i <= 100; i++) {
      now += 0.5;
      const at = i / 100, { fraction } = work.update(at * (1 + extra(1)), 1 + extra(at));
      assert.ok(fraction > before || fraction === 1, `${i}: ${fraction} after ${before}`);
      before = fraction;
    }
    assert.equal(before, 1);
  }
});

// ---- A whole analysis, with stand-ins for the video, the workers and the models ----

const FPS = 25, pass1 = { width: 1920, height: 1080 };
const { outputFiles: [{ text: bundle }], metafile } = await build({
  entryPoints: ["src/tools/reframe-video/analyze.js"], absWorkingDir: fileURLToPath(new URL("..", import.meta.url)),
  bundle: true, write: false, metafile: true, format: "esm", platform: "browser", logLevel: "error",
  plugins: [{ name: "stand-in", setup(b) {
    b.onResolve({ filter: /^\.\/media\.js$/ }, ({ path }) => ({ path, namespace: "stand-in" }));
    b.onLoad({ filter: /.*/, namespace: "stand-in" }, () => ({ contents: ["openVideo", "readAudioPcm", "readFaceCrops", "readPass1"]
      .map(name => `export const ${name} = (...given) => globalThis.reframeStudio.${name}(...given);`).join("") }));
  } }],
});
const { analyzeVideo } = await import("data:text/javascript;base64," + Buffer.from(bundle).toString("base64"));
const soon = () => new Promise(resolve => setImmediate(resolve));

// One made-up video: `faces(t)` on screen, two people in every range of `both`, and
// someone speaking where `talks(t)` says so. `rule(worker, type, data)` may answer in a
// worker's place: { failure }, "crash", "hang" or a result.
function studio(t, { length = 40, faces = () => 2, both = [[0, 20], [20, 40]], talks = () => true, sound = true, rule = () => {}, media = {}, spawn = () => {} } = {}) {
  const job = { workers: [], asked: [], windows: [], told: [], disposed: 0, listened: 0, notes: [] }, first = s => Math.max(0, Math.ceil(s * FPS - 0.01));
  let asked = 0;
  const vad = Array.from({ length: length * FPS }, (_, f) => talks(f / FPS) ? 0.9 : 0.01), graphs = { front: small, back: small };
  const pass1Result = () => {
    const frames = () => both.flatMap(([a, b]) => Array.from({ length: first(b) - first(a) }, (_, i) => ({ t: (first(a) + i) / FPS, faceBox: { x: 1, y: 1, w: 9, h: 9 } })));
    const boxes = ([a, b]) => ({ first: first(a), boxes: new Float32Array(4 * (first(b) - first(a))).fill(9) });
    return {
      analysis: { ...pass1, duration: length, hasAudio: sound, hasSound: sound, speakerChecked: sound && !both.length, shots: both.map(([start, end], id) => ({ id, start, end })),
        tracks: ["a", "b"].map(id => ({ id, frames: frames() })), audio: { hop: 1 / FPS, vad: [], rms: [] } },
      multiFaceRanges: both.map(([start, end], shotId) => ({ shotId, start, end, tracks: [{ trackId: "a" }, { trackId: "b" }] })),
      trackBoxesByShot: Object.fromEntries(both.map((range, shotId) => [shotId, { a: boxes(range), b: boxes(range) }])),
    };
  };
  const answers = {
    init: worker => {
      for (const fraction of [0.3, 1]) worker.say({ message: { type: "progress", fraction, transfer: { received: fraction * 100, total: 100 } } });
      worker.say({ load: { model: "dfine", stage: "ready" } });
      return { backend: "wasm" };
    },
    sceneBatch: () => null,
    detectFrame: (_, { t: at }) => ({ faces: faces(at) }),
    finishPass1: pass1Result,
    listen: () => { job.listened++; return { audio: { hop: 1 / FPS, vad, rms: [] }, graphs }; },
    speakers: () => null,
    initAsd: (worker, { audio, ranges }) => {
      if (!audio) worker.say({ message: { type: "progress", fraction: 0.5 } });
      return { audio: audio ?? { hop: 1 / FPS, vad, rms: [] }, spoken: ranges.flatMap(range => speechSpans(vad, range.start, range.end).map(span => ({ ...range, ...span }))) };
    },
    score: (worker, { trackCrops }) => {
      worker.say({ beat: true });
      return trackCrops.map(({ trackId, present }) => ({ trackId, scores: new Float32Array(present.length).fill(trackId === "a" ? 0.75 : 0.25) }));
    },
  };
  class Worker {
    constructor() {
      spawn(asked++);
      this.n = job.workers.push(this) - 1;
      this.turn = Promise.resolve();
    }
    say(data) { if (!this.ended) this.onmessage({ data }); }
    postMessage(message, transfer) {
      assert.ok(!this.ended, "nothing is sent to a worker that has ended");
      const { id, type, ...data } = structuredClone(message, { transfer });
      data.port?.close();
      job.asked.push({ worker: this.n, type, data, transfer });
      this.turn = this.turn.then(async () => {
        await soon();
        if (this.ended) return;
        const ruled = rule(this, type, data);
        if (ruled === "hang") return new Promise(() => {});
        if (ruled === "crash") return this.onerror({ preventDefault() {} });
        this.say({ id, ...(ruled?.failure ? ruled : { result: ruled ?? answers[type](this, data) }) });
      });
    }
    terminate() { this.ended = true; }
  }
  const reframeStudio = {
    openVideo: async () => ({ ...pass1, video: {}, audio: sound ? {} : null, sound: sound ? {} : null, fps: 30, length, format: { width: 1080, height: 1920 }, input: { dispose() { job.disposed++; } } }),
    async readAudioPcm(audio, seconds, signal, tell = () => {}) { await soon(); signal.throwIfAborted(); tell(1); return { pcm: new Int16Array(16), sampleRate: 16000 }; },
    async readPass1(video, { signal, onSceneBatch, onDetectFrame, onProgress }) {
      for (let at = 0; at < length; at++) {
        signal.throwIfAborted();
        await onSceneBatch(new Uint8ClampedArray(40), Array.from({ length: 25 }, (_, i) => at + i / 25), 25);
        for (let k = 0; k < 5; k++) await onDetectFrame(new Uint8ClampedArray(40), 640, 360, at + k / 5);
        onProgress((at + 1) / length);
      }
    },
    // The same frames and windows as media.js, with one byte for each face.
    async readFaceCrops(video, ranges, { signal, onWindow, onProgress }) {
      const total = ranges.reduce((sum, { start, end }) => sum + first(end) - first(start), 0);
      let done = 0;
      for (const { shotId, start, end, tracks } of ranges) for (let startFrame = first(start); startFrame < first(end);) {
        const frames = Math.min(first(end) - startFrame, 500);
        for (const { boxAt } of tracks) assert.ok(boxAt(startFrame / FPS));
        job.windows.push([shotId, startFrame, frames]);
        await onWindow({ shotId, startFrame, frames, trackCrops: tracks.map(({ trackId }) => ({ trackId, crops: new Uint8Array(frames), present: new Uint8Array(frames).fill(1) })) });
        signal.throwIfAborted();
        onProgress((done += frames) / total);
        startFrame += frames;
      }
    },
    ...media,
  };
  globals(t, { Worker, reframeStudio, navigator: { userAgent: MAC, hardwareConcurrency: 1, onLine: true } });
  const report = name => (...given) => { job.notes.push([name, ...given]); };
  job.loads = Object.fromEntries(["note", "seen", "retry", "skipped", "fail", "close"].map(name => [name, report(name)]));
  job.noted = name => job.notes.filter(([n]) => n === name);
  job.run = async (options, signal) => {
    let result, error;
    try {
      result = await analyzeVideo({}, (...told) => job.told.push(told), signal, { workerUrl: "https://example.com/reframe-worker.js", loads: job.loads, helpers: 0, ...options });
    } catch (caught) { error = caught; }
    assert.ok(job.workers.every(worker => worker.ended), "no worker is left running");
    assert.equal(job.disposed, 1);
    assert.equal(job.noted("close").length, 1);
    return { result, error };
  };
  job.types = worker => [...new Set(job.asked.filter(a => a.worker === worker).map(a => a.type))];
  return job;
}
const scored = ({ tracks }) => tracks.map(({ frames }) => frames.filter(f => f.asdScore !== undefined).length);
// The bar starts at 0, never goes back, has no jump after loading and ends at 1 once.
function evenBar(told, step = 0.12) {
  const bar = told.map(([, fraction]) => fraction);
  assert.equal(bar[0], 0);
  assert.equal(bar.at(-1), 1);
  bar.forEach((fraction, i) => {
    assert.ok(!i || fraction >= bar[i - 1], `${fraction} after ${bar[i - 1]}`);
    assert.ok(!i || fraction - bar[i - 1] <= step, `a jump from ${bar[i - 1]} to ${fraction}`);
  });
  for (const [label, , transfer] of told) if (transfer) assert.equal(label, "Downloading model…");
}
const labels = told => [...new Set(told.map(([label]) => label))];

test("the analysis brings no interface, style or report code along", () => {
  const files = Object.keys(metafile.inputs);
  assert.ok(files.includes("src/tools/reframe-video/analyze.js"));
  for (const file of files) assert.doesNotMatch(file, /src\/ui\/|telemetry|\.css$|loads\.js|controls\.js/, file);
});

test("one worker does the whole job, and hands over what it is given", async t => {
  const job = studio(t), { result, error } = await job.run();
  assert.ifError(error);
  assert.equal(job.workers.length, 1);
  assert.deepEqual(job.types(0), ["init", "sceneBatch", "detectFrame", "finishPass1", "initAsd", "score"]);
  const [init] = job.asked;
  assert.deepEqual([init.data.gpu, init.data.port, init.data.role], [false, undefined, undefined]);
  assert.deepEqual(init.data.video, { ...pass1, duration: 40, fps: 30, hasAudio: true, hasSound: true, out: { w: 1080, h: 1920 } });
  assert.equal(result.speakerChecked, true);
  assert.deepEqual(scored(result), [1000, 1000]);
  assert.deepEqual(result.tracks.map(track => track.frames[700].asdScore), [0.75, 0.25]);
  assert.equal(result.audio.vad.length, 1000);
  // Pictures, sound and faces move to the worker. A copy would double the memory.
  const moved = { sceneBatch: d => [d.rgba], detectFrame: d => [d.rgba], initAsd: d => [d.pcm], score: d => d.trackCrops.flatMap(c => [c.crops, c.present]) };
  for (const { type, data, transfer } of job.asked) {
    assert.equal(transfer.length, moved[type]?.(data).length ?? 0, type);
    for (const buffer of transfer) assert.equal(buffer.byteLength, 0, type + " still has its bytes on the page");
    for (const { byteLength } of moved[type]?.(data) ?? []) assert.ok(byteLength > 0, type);
  }
  evenBar(job.told);
  assert.deepEqual(labels(job.told), ["Preparing model…", "Downloading model…", "Finding scenes and people…", "Checking who is speaking…"]);
  assert.deepEqual([job.noted("seen").length, job.noted("fail").length, job.noted("retry").length], [1, 0, 0]);
});

test("a helper listens during the first pass and shares the scoring", async t => {
  let listened = false, early = false;
  const job = studio(t, { rule(worker, type) {
    if (type === "listen") listened = true;
    if (type === "detectFrame" && listened) early = true;
  } }), { result, error } = await job.run({ helpers: 1 });
  assert.ifError(error);
  assert.equal(job.workers.length, 2);
  const [main, helper] = job.asked;
  assert.deepEqual([main.type, main.data.role, main.transfer.length], ["init", undefined, 1]);
  assert.deepEqual([helper.type, helper.data.role, helper.transfer.length], ["init", "helper", 1]);
  assert.ok(main.data.port && helper.data.port);
  assert.deepEqual(job.types(1), ["init", "listen", "speakers", "score"]);
  assert.ok(early, "the sound is heard while pictures are still being looked at");
  assert.equal(job.listened, 1);
  const { data } = job.asked.find(a => a.type === "initAsd");
  assert.ok(data.audio && data.graphs && data.pcm.length, "the main worker does not listen again");
  const shares = [0, 1].map(n => job.asked.filter(a => a.type === "score" && a.worker === n).length);
  assert.deepEqual(shares, [2, 2]);
  assert.equal(result.speakerChecked, true);
  assert.deepEqual(scored(result), [1000, 1000]);
  evenBar(job.told);
});

test("with the graphics card, only the helper scores", async t => {
  const job = studio(t);
  withCard(t);
  const { result } = await job.run({ helpers: 1 });
  assert.deepEqual(job.asked.slice(0, 2).map(a => a.data.gpu), [true, true]);
  assert.deepEqual([...new Set(job.asked.filter(a => a.type === "score").map(a => a.worker))], [1]);
  assert.equal(result.speakerChecked, true);
});

test("silence is never decoded, and a video without speech is checked at once", async t => {
  const half = studio(t, { talks: at => at < 10 }), { result } = await half.run({ helpers: 1 });
  assert.deepEqual(half.windows, [[0, 0, 263]], "ten seconds and half a second more, of forty");
  assert.equal(result.speakerChecked, true);
  assert.deepEqual(scored(result), [263, 263]);
  evenBar(half.told, 0.15); // One window is the whole check here.
  // A helper knows about the silence before the first pass is over, so the bar does too.
  // One worker hears it afterwards, and is then done sooner than the bar expected.
  for (const [helpers, step] of [[1, 0.12], [0, 0.6]]) {
    const quiet = studio(t, { talks: () => false }), silent = await quiet.run({ helpers });
    assert.deepEqual([quiet.windows, silent.result.speakerChecked, scored(silent.result)], [[], true, [0, 0]]);
    evenBar(quiet.told, step);
  }
});

test("without two faces or without sound there is no second pass, and the bar still ends evenly", async t => {
  for (const [video, checked] of [[{ faces: () => 1, both: [] }, true], [{ sound: false }, false]]) for (const helpers of [0, 1]) {
    const job = studio(t, video), { result, error } = await job.run({ helpers });
    assert.ifError(error);
    assert.equal(result.speakerChecked, checked);
    assert.deepEqual([job.listened, job.windows.length], [0, 0]);
    assert.ok(!job.asked.some(a => ["initAsd", "speakers", "score"].includes(a.type)));
    evenBar(job.told);
    assert.ok(!labels(job.told).includes("Checking who is speaking…"));
  }
});

test("a helper that does not start or dies leads to one more try, in one worker", async t => {
  const infer = { name: "Error", message: "Could not finish checking the video. Try again.", stage: "model_infer", code: "inference_failed", detail: "raw" };
  for (const trouble of [
    { spawn(n) { if (n === 1) throw new DOMException("no", "SecurityError"); } },
    { rule: (worker, type) => worker.n === 1 && type === "init" ? "crash" : undefined },
    { rule: (worker, type) => worker.n === 1 && type === "listen" ? "crash" : undefined },
    { rule: (worker, type) => worker.n === 0 && type === "finishPass1" ? { failure: infer } : undefined },
  ]) {
    const job = studio(t, trouble), { result, error } = await job.run({ helpers: 1 });
    assert.ifError(error);
    const last = job.workers.at(-1).n;
    assert.deepEqual(job.types(last), ["init", "sceneBatch", "detectFrame", "finishPass1", "initAsd", "score"]);
    assert.equal(job.asked.find(a => a.worker === last).data.gpu, false);
    assert.deepEqual(scored(result), [1000, 1000]);
    assert.equal(job.noted("retry").length, 1);
    assert.equal(job.noted("fail").length, 0);
    evenBar(job.told, 1);
  }
});

test("one plain worker that fails ends the job with words for the person", async t => {
  const crash = studio(t, { rule: (_, type) => type === "finishPass1" ? "crash" : undefined }), { error } = await crash.run();
  assert.deepEqual([error.stage, error.code], ["worker", "worker_crashed"]);
  assert.match(error.message, /stopped early/);
  assert.deepEqual([crash.workers.length, crash.noted("fail").length, crash.noted("retry").length], [1, 1, 0]);
  // A lost connection is just as lost in another worker.
  const lost = studio(t, { rule: (_, type) => type === "init" ? { failure: { message: "Could not download the video models.", stage: "model_fetch", code: "fetch_failed" } } : undefined });
  assert.equal((await lost.run({ helpers: 1 })).error.stage, "model_fetch");
  assert.equal(lost.workers.length, 2);
  // A video that cannot be read says so itself, and is not a model's fault.
  const broken = Object.assign(Error("The picture in this video could not be read. Try an MP4 copy."), { plain: true, code: "decode_failed" });
  const file = studio(t, { media: { readPass1: async () => { throw broken; } } });
  assert.equal((await file.run({ helpers: 1 })).error, broken);
  assert.deepEqual([file.workers.length, file.noted("fail").length], [2, 0]);
});

// Runs a job on a clock that jumps ahead whenever nothing else is going on.
async function hurried(t, run) {
  let now = 0, outcome;
  t.mock.timers.enable({ apis: ["setInterval"] });
  t.mock.method(performance, "now", () => now);
  run().then(value => { outcome = value; });
  for (let i = 0; i < 20000 && !outcome; i++) {
    for (let k = 0; k < 12; k++) await soon();
    now += 5000;
    t.mock.timers.tick(5000);
  }
  t.mock.timers.reset();
  performance.now.mock.restore();
  assert.ok(outcome, "still waiting");
  return { ...outcome, seconds: now / 1000 };
}

test("a job that hangs ends by itself, and says whether the models or the file hung", async t => {
  const models = studio(t, { rule: (_, type) => type === "finishPass1" ? "hang" : undefined }), stuck = await hurried(t, () => models.run());
  assert.deepEqual([stuck.error.code, stuck.error.stage, stuck.error.plain], ["stalled", "worker", undefined]);
  assert.match(stuck.error.message, /stopped moving/);
  assert.equal(models.noted("fail").length, 1);
  const file = studio(t, { media: { readPass1: () => new Promise(() => {}) } }), hung = await hurried(t, () => file.run({ helpers: 1 }));
  assert.deepEqual([hung.error.code, hung.error.stage, hung.error.plain], ["stalled", undefined, true]);
  assert.deepEqual([file.workers.length, file.noted("fail").length], [2, 0], "another worker would hang on it too");
});

test("a speaker check that breaks off keeps the scenes and every score before it", async t => {
  for (const how of ["hang", "crash", { failure: { message: "Try again.", stage: "model_infer", code: "inference_failed" } }]) {
    let scores = 0;
    const job = studio(t, { rule: (_, type) => type === "score" && ++scores > 2 ? how : undefined }), { result, error } = await hurried(t, () => job.run());
    assert.ifError(error);
    assert.equal(result.speakerChecked, false);
    assert.equal(result.speakerCheckedTo, 20);
    assert.deepEqual(scored(result), [500, 500]);
    assert.equal(result.shots.length, 2);
    assert.equal(result.audio.vad.length, 1000);
    assert.deepEqual([job.noted("skipped").length, job.noted("fail").length], [1, 0]);
    evenBar(job.told, 1);
  }
  // The sound itself cannot be read: the scenes are still worth having.
  const deaf = studio(t, { media: { readAudioPcm: async () => { throw Object.assign(Error("The sound in this video could not be read. Try an MP4 copy."), { plain: true, code: "decode_failed" }); } } });
  for (const helpers of [0, 1]) {
    deaf.disposed = deaf.notes.length = 0;
    const { result, error } = await deaf.run({ helpers });
    assert.ifError(error);
    assert.deepEqual([result.speakerChecked, result.speakerCheckedTo, result.shots.length], [false, undefined, 2]);
  }
});

test("a helper that breaks during the check is replaced by a fresh worker for what is left", async t => {
  for (const how of ["crash", "hang"]) {
    let scores = 0;
    const job = studio(t, { rule: (worker, type) => worker.n < 2 && type === "score" && ++scores > 2 ? how : undefined });
    const { result, error } = await hurried(t, () => job.run({ helpers: 1 }));
    assert.ifError(error);
    assert.equal(job.workers.length, 3);
    assert.deepEqual(job.types(2), ["init", "listen", "speakers", "score"]);
    assert.equal(job.asked.find(a => a.worker === 2).data.gpu, false);
    assert.deepEqual(job.windows, [[0, 0, 500], [1, 500, 500], [1, 500, 500]], "the finished window is not cut out again");
    assert.equal(result.speakerChecked, true);
    assert.equal(result.speakerCheckedTo, undefined);
    assert.deepEqual(scored(result), [1000, 1000]);
    assert.deepEqual([job.noted("retry").length, job.noted("skipped").length], [0, 1]);
  }
  // It failed before anyone knew where the speech is. And the stand-in fails too.
  const early = studio(t, { talks: at => at < 10, rule: (worker, type) => worker.n < 2 && type === "speakers" ? "crash" : undefined });
  const rescued = await early.run({ helpers: 1 });
  assert.deepEqual([early.windows, rescued.result.speakerChecked], [[[0, 0, 263]], true]);
  const never = studio(t, { rule: (_, type) => type === "speakers" ? "crash" : undefined }), kept = await never.run({ helpers: 1 });
  assert.deepEqual([never.workers.length, kept.result.speakerChecked, scored(kept.result).join()], [3, false, "0,0"]);
});

// The page can use the graphics card here. Node cannot pause WebAssembly, so a real page would say no.
function withCard(t, nav) {
  globals(t, { navigator: { userAgent: MAC, gpu: {}, maxTouchPoints: 0, ...nav }, self: globalThis, top: globalThis });
  const jspi = ["Suspending", "promising"].map(name => [name, Object.getOwnPropertyDescriptor(WebAssembly, name)]), { validate } = WebAssembly;
  Object.assign(WebAssembly, { Suspending: class {}, promising() {}, validate: () => true });
  t.after(() => {
    for (const [name, old] of jspi) old ? Object.defineProperty(WebAssembly, name, old) : delete WebAssembly[name];
    WebAssembly.validate = validate;
  });
}
const canvasLost = () => Object.assign(Error("The graphics on this device stopped partway. Close other tabs and try again."), { plain: true, code: "canvas_lost" });
const cardLost = { model: "lr-asd", warning: "gpu", name: "Error", code: "webgpu_device_lost" };
// Throws in media.js the first `times` times it is asked to read, partway through.
const crashing = (job, name, times) => {
  const { [name]: real } = globalThis.reframeStudio;
  let left = times;
  globalThis.reframeStudio[name] = async (video, given, options = given) => {
    if (left-- <= 0) return real(video, given, options);
    let calls = 0;
    const cut = fn => async (...args) => { if (++calls > 1) throw canvasLost(); return fn(...args); };
    return real(video, given === options ? { ...options, onSceneBatch: cut(options.onSceneBatch) } : given, { ...options, onWindow: cut(options.onWindow ?? (() => {})) });
  };
  return job;
};

test("lost graphics start the whole analysis again on the processor, once", async t => {
  const same = (await studio(t).run()).result;
  for (const [name, setup] of Object.entries({
    "canvases go black in the first pass": job => crashing(job, "readPass1", 1),
    "canvases go black while faces are cut out": job => crashing(job, "readFaceCrops", 1),
    "one plain worker loses its canvases too": job => Object.assign(crashing(job, "readPass1", 1), { alone: true }),
  })) {
    const job = setup(studio(t));
    if (!job.alone) withCard(t);
    const { result, error } = await job.run({ helpers: job.alone ? 0 : 1 });
    assert.ifError(error);
    const first = job.alone ? 1 : 2;
    assert.deepEqual([job.workers.length, job.asked.filter(a => a.type === "init").map(a => a.data.gpu)], [first + 1, [...Array(first).fill(!job.alone), false]], name);
    assert.deepEqual(job.types(first), ["init", "sceneBatch", "detectFrame", "finishPass1", "initAsd", "score"], name + ": from the very start");
    assert.equal(job.asked.filter(a => a.worker === first && a.type === "sceneBatch").length, 40, "every picture again");
    assert.deepEqual(result, same, "nothing is left of the first try");
    assert.deepEqual([job.noted("retry").map(([, error]) => error.code), job.noted("skipped").length, job.noted("fail").length], [["canvas_lost"], 0, 0]);
    evenBar(job.told, 1);
  }
});

test("a graphics card that goes away means the canvases may have gone too", async t => {
  withCard(t);
  // The worker carries on by itself, so nothing here fails.
  for (const stage of ["detectFrame", "score"]) {
    let told = 0;
    const job = studio(t, { rule(worker, type) { if (type === stage && worker.n < 2 && !told++) worker.say({ load: cardLost }); } });
    globals(t, { navigator: { userAgent: MAC, gpu: {}, maxTouchPoints: 0 } });
    const { result, error } = await job.run({ helpers: 1 });
    assert.ifError(error);
    assert.deepEqual([job.workers.length, job.asked.findLast(a => a.type === "init").data.gpu], [3, false], stage);
    assert.deepEqual([result.speakerChecked, result.doubtful, scored(result)], [true, undefined, [1000, 1000]]);
    assert.deepEqual([job.noted("note").filter(([, load]) => load.warning).length, job.noted("retry").map(([, e]) => [e.stage, e.code, e.model])], [1, [["worker", "webgpu_device_lost", "lr-asd"]]]);
  }
  // Before any picture was read there is nothing to doubt. Nor is a card that only
  // answered wrongly a sign of a crash.
  for (const [stage, load] of [["init", cardLost], ["detectFrame", { ...cardLost, code: "webgpu_validation" }]]) {
    const job = studio(t, { rule(worker, type) { if (type === stage) worker.say({ load }); } });
    globals(t, { navigator: { userAgent: MAC, gpu: {}, maxTouchPoints: 0 } });
    const { result } = await job.run({ helpers: 1 });
    assert.deepEqual([job.workers.length, result.speakerChecked, job.noted("retry").length], [2, true, 0], stage);
  }
});

test("graphics lost a second time never give an analysis that anyone keeps", async t => {
  // In the first pass there is nothing to show for it.
  const early = crashing(studio(t), "readPass1", 2), { result, error } = await early.run();
  assert.equal(result, undefined);
  assert.deepEqual([error.code, error.plain, early.workers.length], ["canvas_lost", true, 2]);
  assert.match(error.message, /graphics on this device stopped/);
  // Later there is, but it says that it cannot be trusted.
  for (const helpers of [0, 1]) {
    const late = crashing(studio(t), "readFaceCrops", 2), made = await late.run({ helpers });
    assert.ifError(made.error);
    assert.deepEqual([made.result.doubtful, made.result.speakerChecked, late.workers.length], [true, false, helpers + 2]);
    assert.deepEqual([late.noted("retry").length, late.noted("skipped").map(([, e]) => e.code), late.noted("fail").length], [1, ["canvas_lost"], 0]);
  }
});

test("phones and tablets tell their workers to stay small, a stand-in included", async t => {
  const init = job => job.asked.filter(a => a.type === "init").map(a => [a.worker, a.data.small, a.data.gpu]);
  const ipad = { userAgent: SAFARI, maxTouchPoints: 5, hardwareConcurrency: 8, onLine: true };
  for (const [nav, small] of [[ipad, true], [{ userAgent: MAC, maxTouchPoints: 0, hardwareConcurrency: 8, onLine: true }, false]]) {
    let scores = 0;
    const job = studio(t, { rule: (worker, type) => worker.n < 2 && type === "score" && ++scores > 1 ? "crash" : undefined });
    globals(t, { navigator: nav });
    // A second worker on a tablet is not planned. It shows here that none is left out.
    const { result } = await job.run({ helpers: 1 });
    assert.equal(result.speakerChecked, true);
    assert.deepEqual(init(job), [[0, small, false], [1, small, false], [2, small, false]]);
  }
});

test("nothing of a finished, failed or cancelled job is left running or listening", async t => {
  const ends = { done: {}, failed: { rule: (_, type) => type === "finishPass1" ? "crash" : undefined }, cancelled: { rule: (_, type) => type === "score" ? "hang" : undefined } };
  for (const [how, video] of Object.entries(ends)) {
    const stop = new AbortController(), job = studio(t, video), heard = [];
    const add = stop.signal.addEventListener.bind(stop.signal), remove = stop.signal.removeEventListener.bind(stop.signal);
    stop.signal.addEventListener = (name, fn, ...rest) => { heard.push(fn); add(name, fn, ...rest); };
    stop.signal.removeEventListener = (name, fn, ...rest) => { heard.splice(heard.indexOf(fn), 1); remove(name, fn, ...rest); };
    const running = job.run({ helpers: 1 }, stop.signal);
    if (how === "cancelled") { while (!job.asked.some(a => a.type === "score")) await soon(); stop.abort(Error("stop")); }
    await running;
    for (const worker of job.workers) assert.deepEqual([worker.ended, worker.onmessage, worker.onerror, worker.onmessageerror], [true, null, null, null], how);
    if (how !== "cancelled") assert.deepEqual(heard, [], how + ": the caller's signal holds on to nothing");
  }
});

test("a cancel ends everything with its own reason, whatever is going on", async t => {
  for (const stage of ["init", "detectFrame", "listen", "initAsd", "score"]) for (const helpers of [0, 1]) {
    const controller = new AbortController(), reason = Error("stop");
    const job = studio(t, { rule(_, type) { if (type === stage) { controller.abort(reason); return "hang"; } } });
    const { error, result } = await job.run({ helpers }, controller.signal);
    if (stage === "listen" && !helpers) { assert.ok(result); continue; } // Alone, a worker listens in initAsd.
    assert.equal(error, reason, stage);
    assert.deepEqual([job.noted("fail").length, job.noted("retry").length, job.noted("skipped").length], [0, 0, 0]);
    const heard = job.told.length;
    await soon();
    assert.equal(job.told.length, heard, "no progress after a cancel");
  }
});

// ---- Load reports ----

test("reports say where a model ran, once for each step, and carry nothing of the person's", async t => {
  const posts = [], window = new EventTarget(), real = performance.now.bind(performance), none = { getItem: () => null, setItem() {}, removeItem() {} };
  let ahead = 0;
  globals(t, {
    self: { crossOriginIsolated: false }, window, innerWidth: 420, sessionStorage: none, localStorage: { ...none, getItem: key => key === "td-metrics-v1" ? "on" : null },
    location: { search: "", origin: "https://tooldrawer.app", protocol: "https:" }, navigator: { userAgent: MAC, hardwareConcurrency: 8, maxTouchPoints: 0, onLine: true },
    performance: { now: () => real() + ahead },
    fetch: async (url, { body }) => { const sent = JSON.parse(body); posts.push(...(Array.isArray(sent) ? sent : sent.events)); return new Response(null, { status: 202 }); },
  });
  const metrics = await import("../src/ui/metrics.js"), { watchLoads } = await import("../src/tools/reframe-video/loads.js");
  metrics.startMetrics("app", false);
  metrics.opened("reframe-video", "route");
  const job = work => {
    ahead += 5000;
    const loads = watchLoads();
    work(loads);
    loads.close();
    window.dispatchEvent(new Event("pagehide"));
    const sent = posts.splice(0);
    for (const event of sent) assert.equal(validEvent(structuredClone(event)), true, JSON.stringify(event));
    assert.doesNotMatch(JSON.stringify(sent), /holiday|Alex|https:\/\/example/, "nothing private is sent");
    return { loads: sent.filter(e => e.event === "model_load"), errors: sent.filter(e => e.event === "error") };
  };
  const whole = (loads, model, backend) => {
    for (const stage of ["cache_miss", "session_created", "ready"]) loads.note({ model, stage, backend, ms: 5, cache: false, file: "holiday.mp4" });
  };
  const line = e => [e.model_id, e.action, e.backend];

  // Two workers may both tell about a model. The second time says nothing new.
  const twice = job(loads => {
    whole(loads, "dfine", "webgpu");
    whole(loads, "dfine", "webgpu");
    loads.note({ model: "lr-asd", stage: "cache_miss" });
    loads.note({ model: "lr-asd", stage: "cache_hit", cache: true });
    loads.note({ model: "lr-asd", stage: "ready", cache: true, backend: "webgpu" });
    loads.note({ model: "holiday.mp4", stage: "ready" });
    loads.note({ model: "yunet", stage: "ready", backend: "https://example.com" });
    loads.seen();
    loads.seen();
  });
  assert.deepEqual(twice.loads.map(line), [
    ["dfine", "start", "wasm"], ["dfine", "cache_miss", "webgpu"], ["dfine", "session_created", "webgpu"], ["dfine", "ready", "webgpu"],
    ["lr-asd", "start", "wasm"], ["lr-asd", "cache_miss", "wasm"], ["lr-asd", "ready", "webgpu"],
    ["yunet", "start", "wasm"], ["yunet", "ready", "wasm"], ["dfine", "first_infer", "webgpu"]]);
  assert.equal(twice.loads.find(e => e.model_id === "lr-asd" && e.action === "ready").cache, false);
  assert.deepEqual(twice.errors, []);

  // The card gives a wrong answer at the start, or gets lost later.
  const wrong = job(loads => {
    loads.note({ model: "dfine", warning: "gpu", name: "Error", code: "webgpu_validation", message: "holiday.mp4" });
    loads.note({ model: "dfine", warning: "gpu", name: "Error", code: "webgpu_validation" });
    whole(loads, "dfine", "wasm");
  });
  assert.deepEqual(wrong.loads.map(e => [e.action, e.backend, e.fallback_reason]).slice(0, 3), [["start", "wasm", undefined], ["fallback", "wasm", "gpu_init_failed"], ["cache_miss", "wasm", undefined]]);
  assert.deepEqual(wrong.errors.map(e => [e.action, e.err_code, e.backend, e.fallback, e.model_id]), [["model_session", "webgpu_validation", "webgpu", true, "dfine"]]);
  const late = job(loads => {
    whole(loads, "dfine", "webgpu");
    loads.note({ model: "dfine", warning: "gpu", name: "Error", code: "https://example.com" });
  });
  assert.deepEqual(late.errors.map(e => [e.action, e.err_code, e.backend, e.fallback]), [["model_infer", "webgpu_unavailable", "webgpu", true]]);

  // A second try is a new load, and the first is not the end of the run.
  const again = job(loads => {
    loads.note({ model: "dfine", stage: "cache_miss" });
    loads.note({ model: "yunet", stage: "cache_miss" });
    loads.retry(Object.assign(Error("holiday.mp4"), { stage: "worker", code: "worker_crashed" }));
    whole(loads, "dfine", "wasm");
  });
  assert.deepEqual(again.loads.filter(e => e.model_id === "dfine").map(e => e.action), ["start", "cache_miss", ...again.loads.some(e => e.action === "failed" && e.model_id === "dfine") ? ["failed"] : ["cancelled"], "start", "cache_miss", "session_created", "ready"]);
  assert.ok(again.loads.concat(again.errors).filter(e => e.err_code).every(e => e.err_code === "worker_crashed" && e.fallback === true));

  // A browser's own error is reported by name, and is left as it was.
  const foreign = new DOMException("Alex could not decode holiday.mp4", "InvalidStateError");
  const skipped = job(loads => { whole(loads, "dfine", "wasm"); loads.skipped(foreign); });
  assert.equal(skipped.errors.length, 1);
  assert.equal(skipped.errors[0].fallback, true);
  assert.equal(foreign.code, DOMException.INVALID_STATE_ERR);
});
