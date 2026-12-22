import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { gunzipSync, gzipSync } from "node:zlib";
import { checkManifest } from "../scripts/add-model.mjs";
import { LARGEST_CONSTANT, constants, packGraph } from "../scripts/pack-lr-asd.mjs";
import { VIDEO_ASSETS } from "../src/tools/edit-video/assets.js";
import { REFRAME_ASSETS, REFRAME_CACHE, REFRAME_TOTAL_BYTES, fetchReframeAsset } from "../src/tools/reframe-video/assets.js";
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
const noWeights = !existsSync(WEIGHTS) && "the published weight file is not on this computer";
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
  t.mock.timers.enable({ apis: ["setTimeout"] });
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
