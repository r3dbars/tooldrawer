// Edit Video's analysis: word times, model file delivery, progress, failures and
// the worker's lifetime. The models are stand-ins; nothing is downloaded.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { analyzeSpeech, assetFetch, CHECKS, grid, NANO_FILES, threadCount, timedWords, transcript } from "../src/tools/edit-video/precise.js";
import { describeFailure } from "../src/tools/edit-video/failure.js";
import { ERROR_CODES, ERROR_STAGES } from "../src/telemetry/vocab.js";

const RATE = 16000;
const signal = () => new AbortController().signal;
const chunk = (text, start, end) => ({ text, timestamp: [start, end] });
const said = (...chunks) => ({ text: chunks.map((c) => c.text).join(" "), chunks });
const untimed = { plain: true, code: "inference_failed", message: /time every word/ };

test("words keep the times the model heard, moved to their place in the video", () => {
  assert.deepEqual(timedWords(said(chunk("Do", 0.1, 0.3), chunk(" not ", 0.31, 0.5), chunk("go.", 0.5, 1.2)), 35, 36), [
    { text: "Do", start: 35.1, end: 35.3 }, { text: "not", start: 35.31, end: 35.5 }, { text: "go.", start: 35.5, end: 36 },
  ]);
  assert.deepEqual(timedWords({ text: "", chunks: [] }, 0, 1), []);
});

test("a word without a usable time fails the job instead of vanishing", () => {
  for (const [name, times] of Object.entries({
    "zero length": [0.3, 0.3], reversed: [0.5, 0.3], "not a number": [NaN, 0.5], missing: [undefined, undefined],
    "no end": [0.3, null], infinite: [0.3, Infinity], "past the end": [2, 2.4], "out of order": [0, 0.05],
  })) {
    assert.throws(() => timedWords(said(chunk("Do", 0.1, 0.3), chunk("not", ...times), chunk("go", 0.6, 1)), 0, 1), untimed, name);
  }
  assert.throws(() => timedWords({ text: "Do", chunks: [{ text: "Do" }] }, 0, 1), untimed);
});

test("a word the model wrote but left out of the timing fails the job", () => {
  const kept = [chunk("Do", 0.1, 0.3), chunk("go", 0.6, 1)];
  assert.throws(() => timedWords({ text: "Do not go", chunks: kept }, 0, 1), untimed);
  assert.throws(() => timedWords({ text: "Do go", chunks: kept, unaligned_words: [{ text: "not", index: 1 }] }, 0, 1), untimed);
  assert.throws(() => timedWords({ text: "Do go", chunks: kept, alignment_error: "x" }, 0, 1), untimed);
  assert.throws(() => timedWords({ text: "Do go" }, 0, 1), untimed);
  assert.throws(() => timedWords({ text: "Do go", chunks: [] }, 0, 1), untimed);
  // Punctuation and spacing may differ.
  assert.equal(timedWords({ text: "Do — go!", chunks: kept }, 0, 1).length, 2);
});

test("long recordings are read in parts, and silent parts are skipped", async () => {
  const parts = [new Float32Array(RATE).fill(0.1), new Float32Array(RATE), new Float32Array(RATE).fill(0.1)];
  const heard = [], posts = [];
  const pipe = Object.assign(async (part, options) => (heard.push(options), said(chunk("Hi", 0.2, 0.4))),
    { processor: { feature_extractor: { split_audio: () => parts } } });
  const words = await transcript(pipe, new Float32Array(3 * RATE), (m) => posts.push(m), signal());
  assert.deepEqual(words.map((w) => w.start), [0.2, 2.2]);
  assert.deepEqual(heard[0], { language: "en", transcript_mode: "verbatim", return_timestamps: "word" });
  assert.equal(heard.length, 2);
  assert.deepEqual(posts.map((m) => [m.type, +m.fraction.toFixed(2)]), [["progress", 0.08], ["words", 0.28], ["words", 0.48], ["words", 0.68]]);
});

test("the transcriber only ever receives pinned files, without a copy", async () => {
  const asked = [], bytes = new Uint8Array([1, 2, 3]);
  const get = assetFetch("/assets/", async (path) => (asked.push(path), bytes));
  const found = await get("/assets/nano//onnx/encoder_model_q4.onnx_data?v=1");
  assert.equal(found.status, 200);
  assert.deepEqual(asked, [], "looking for a file does not download it");
  assert.equal(await found.arrayBuffer(), bytes.buffer);
  assert.deepEqual(asked, ["nano/onnx/encoder_model_q4.onnx_data"]);
  for (const url of ["/assets/nano/added_tokens.json", "/assets/silero.onnx", "https://example.com/nano/config.json"])
    assert.equal((await get(url)).status, 404, url);
  const part = new Uint8Array([9, 8, 7, 6]).subarray(1, 3);
  const view = await assetFetch("/assets/", async () => part)("/assets/nano/config.json");
  assert.deepEqual([...new Uint8Array(await view.arrayBuffer())], [8, 7]);
});

test("extra threads need an isolated page, and phones stay at two", () => {
  const mac = { userAgent: "Macintosh", platform: "MacIntel", maxTouchPoints: 0, hardwareConcurrency: 10 };
  assert.equal(threadCount(false, mac), 1);
  assert.equal(threadCount(true, mac), 4);
  assert.equal(threadCount(true, { ...mac, hardwareConcurrency: undefined }), 1);
  assert.equal(threadCount(true, { ...mac, maxTouchPoints: 5 }), 2);
  assert.equal(threadCount(true, { ...mac, userAgent: "iPhone" }), 2);
});

// Stand-in libraries. Every model hears speech from 0 to 1 s and 2.5 to 4 s.
function stage({ chunks, asset, laugh = false, two = false } = {}) {
  const log = { disposed: 0, released: 0, tensors: 0, asked: [], sessions: [], env: { backends: { onnx: { wasm: {} } } } };
  const hold = obj => {
    if (!obj || typeof obj !== "object") return obj;
    log.tensors++;
    obj.dispose = () => {
      if (obj.dropped) return;
      obj.dropped = true;
      log.tensors--;
    };
    return obj;
  };
  const pack = out => {
    for (const value of Object.values(out)) if (value && typeof value === "object" && value.data) hold(value);
    return out;
  };
  const run = { state: 0 };
  const speech = (t) => (t < 1 || t >= 2.5 ? 0.95 : 0.02);
  const models = {
    silero: () => pack({ output: { data: [speech((run.state++) * 512 / RATE)] }, stateN: { data: new Float32Array(256) } }),
    nemo80_vad_conv: () => pack({ features: { data: new Float32Array(8) }, features_lens: { data: [1] } }),
    firered_conv: () => pack({ features: { data: new Float32Array(8) }, features_lens: { data: [1] } }),
    marble: () => pack({ logits: { data: Float32Array.from({ length: 1002 }, (_, i) => (i % 2 ? (speech((i >> 1) / 50) > 0.5 ? 4 : -4) : 0)) } }),
    fire: () => pack({ probabilities: { data: Float32Array.from({ length: 1000 }, (_, i) => speech(i / 100)) } }),
    clarity: () => pack({ probs: { data: new Float32Array(600 * 5) } }),
    sounds: () => pack({ logits: { data: new Float32Array(30).fill(laugh ? 0.5 : 0) } }),
    speakers: () => pack({ logits: { data: new Float32Array(589 * 7).fill(two ? Math.log(0.3) : -9) } }),
  };
  const pipe = Object.assign(async () => said(...(chunks ?? [chunk("Hello.", 0.1, 1), chunk("Goodbye.", 2.5, 3.9)])), {
    processor: { feature_extractor: { split_audio: (pcm) => [pcm] } },
    dispose: async () => { log.disposed++; },
  });
  const runtime = {
    transformers: async () => ({ env: log.env, pipeline: async (task, model, options) => {
      log.pipeline = [task, model, options];
      for (const file of ["config.json", "onnx/encoder_model_q4.onnx_data"])
        await (await log.env.fetch(log.env.localModelPath + "nano/" + file)).arrayBuffer();
      return pipe;
    } }),
    ort: async () => ({ env: { wasm: {} }, Tensor: class {
      constructor(type, data, dims) { hold(this); Object.assign(this, { type, data, dims }); }
    },
      InferenceSession: { create: async (bytes, options) => {
        const name = new TextDecoder().decode(bytes).replace(".onnx", "");
        log.sessions.push([name, options.executionProviders]);
        return { run: async () => models[name](), release: async () => { log.released++; } };
      } } }),
  };
  const fetchAsset = asset ?? (async (path, s, progress, note) => {
    log.asked.push(path);
    note?.({ stage: "cache_miss" });
    for (const f of [0, 0.5, 1]) progress(f);
    return new TextEncoder().encode(path);
  });
  return { log, options: { base: "https://example.com/runtime/", fetchAsset, runtime } };
}
function tone() {
  const pcm = new Float32Array(4 * RATE);
  for (let i = 0; i < pcm.length; i++) pcm[i] = (i < RATE || i >= 2.5 * RATE ? 0.3 : 0.0001) * (i % 2 ? 1 : -1);
  return pcm;
}

test("a full run finds the pause on the processor, moves forward and frees its models", async () => {
  const { log, options } = stage(), posts = [];
  const { pieces, held } = await analyzeSpeech(tone(), (m) => posts.push(m), signal(), options);
  assert.equal(held, 0);
  assert.deepEqual(pieces.map((p) => p.text), ["Hello.", "", "Goodbye."]);
  assert.ok(pieces[1].pause && pieces[1].start >= 1 && pieces[1].end <= 2.5);
  assert.deepEqual(log.pipeline, ["automatic-speech-recognition", "nano", { device: "wasm", dtype: "q4" }]);
  assert.ok(log.sessions.length && log.sessions.every(([, on]) => on.join() === "wasm"));
  assert.equal(log.env.allowRemoteModels, false);
  assert.equal(log.env.useBrowserCache, false);
  assert.equal(log.env.backends.onnx.wasm.wasmPaths.wasm, "https://example.com/runtime/ort-wasm-simd-threaded.wasm");
  assert.equal(log.disposed, 1);
  assert.equal(log.released, log.sessions.length);
  assert.equal(log.tensors, 0, "every checker tensor is let go");
  assert.deepEqual(CHECKS.filter((name) => !log.asked.includes(name + ".onnx")), []);
  const labels = [...new Set(posts.map((m) => m.label).filter(Boolean))];
  assert.deepEqual(labels, ["Preparing model…", "Downloading model…", "Reading the words",
    "Checking pauses for speech", "Checking for laughter and overlapping voices"]);
  posts.forEach((m, i) => assert.ok(!i || m.fraction >= posts[i - 1].fraction, "never goes back"));
  assert.ok(posts.some((m) => m.transfer?.received > 0 && m.transfer.received <= m.transfer.total));
});

test("the worker tells each model's load in fixed names, and never repeats the browser's words", async () => {
  const told = [], { log, options } = stage({ asset: async (path, s, progress, note) => {
    note({ type: "td", kind: "model_load", stage: path.startsWith("nano/") ? "cache_miss" : "cache_hit", fields: {} });
    if (path === "fire.onnx") note({ type: "td", kind: "error", stage: "model_cache", fields: {},
      err: { name: "QuotaExceededError", code: "quota_exceeded", msg: "No room for https://example.com/secret" } });
    progress(1);
    return new TextEncoder().encode(path);
  } });
  await analyzeSpeech(tone(), () => {}, signal(), { ...options, note: (load) => told.push(load) });
  assert.deepEqual(told.filter((n) => n.model === "speech").map((n) => n.stage),
    ["fetch_start", "cache_miss", "fetch_done", "session_created", "ready"]);
  assert.deepEqual(told.filter((n) => n.warning), [{ model: "fire", warning: "model_cache", name: "QuotaExceededError", code: "quota_exceeded" }]);
  for (const [name] of log.sessions) {
    const [begin, ready, ...more] = told.filter((n) => n.model === name && !n.warning);
    assert.deepEqual([begin.stage, ready.stage, ready.cache, more.length], ["start", "ready", true, 0], name);
    assert.ok(ready.ms >= 0);
  }
  assert.doesNotMatch(JSON.stringify(told), /secret|https|\.onnx/);

  const saved = [], again = stage({ asset: async (path) => new TextEncoder().encode(path) });
  await analyzeSpeech(tone(), () => {}, signal(), { ...again.options, note: (load) => saved.push(load) });
  assert.ok(saved.some((n) => n.model === "speech" && n.stage === "cache_hit"));
});

test("laughter keeps a pause and overlapping voices hold it back", async () => {
  const laughing = await analyzeSpeech(tone(), () => {}, signal(), stage({ laugh: true }).options);
  assert.deepEqual([laughing.pieces.length, laughing.held], [2, 0]);
  const together = await analyzeSpeech(tone(), () => {}, signal(), stage({ two: true }).options);
  assert.deepEqual([together.pieces.length, together.held], [2, 1]);
});

test("a video with no words finishes empty, and saved models show no download", async () => {
  const { log, options } = stage({ chunks: [], asset: async (path, s, progress) => (progress(1), new TextEncoder().encode(path)) }), posts = [];
  assert.deepEqual(await analyzeSpeech(tone(), (m) => posts.push(m), signal(), options), { pieces: [], held: 0 });
  assert.equal(log.disposed, 1);
  assert.deepEqual(log.sessions, []);
  assert.ok(posts.every((m) => !m.transfer));
});

test("a failed download of any model stops before the reading starts", async () => {
  for (const broken of ["fire.onnx", "nano/onnx/encoder_model_q4.onnx_data"]) {
    const posts = [];
    const { options } = stage({ asset: async (path) => {
      if (path === broken) throw Object.assign(new Error("Model download failed with HTTP 503"), { code: "fetch_failed", status: 503 });
      return new TextEncoder().encode(path);
    } });
    const error = await analyzeSpeech(tone(), (m) => posts.push(m), signal(), options).catch((e) => e);
    assert.deepEqual([error.stage, error.code, error.status], ["model_fetch", "fetch_failed", 503], broken);
    assert.equal(describeFailure(error).model, broken === "fire.onnx" ? "fire" : "speech");
    assert.ok(!posts.some((m) => m.type === "words"));
  }
});

test("failures become plain words with fixed report fields", () => {
  const cases = [
    [Object.assign(new Error("Corrupt model download: checksum mismatch"), { stage: "model_fetch", code: "hash_mismatch" }), "model_fetch", "hash_mismatch", /download.*connection/i],
    [Object.assign(new Error("Can't create a session"), { stage: "model_session" }), "model_session", "session_failed", /Reload/],
    [Object.assign(new Error("std::bad_alloc"), { stage: "model_session" }), "model_session", "out_of_memory", /memory/],
    [Object.assign(new RangeError("Array buffer allocation failed"), { stage: "model_fetch" }), "model_fetch", "out_of_memory", /memory/],
    [Object.assign(new Error("full"), { stage: "model_fetch", code: "quota_exceeded" }), "model_fetch", "quota_exceeded", /space/],
    [new Error("Secret words https://example.com"), "model_infer", "inference_failed", /Try again/],
    ["odd", "model_infer", "inference_failed", /Try again/],
  ];
  for (const [error, stageName, code, message] of cases) {
    const told = describeFailure(error);
    assert.deepEqual([told.stage, told.code], [stageName, code]);
    assert.match(told.message, message);
    assert.doesNotMatch(told.message, /Secret|https/);
    assert.ok(ERROR_STAGES.includes(told.stage) && ERROR_CODES.includes(told.code));
  }
  assert.equal(describeFailure(Object.assign(new Error("[wasm] violates Content Security Policy"), { stage: "model_session" })).name, "CompileError");
  assert.match(describeFailure(Object.assign(new Error("Could not time every word."), { plain: true })).message, /every word/);
});

test("scores spread evenly over 10 ms frames", () => {
  assert.deepEqual([...grid([0, 1], 320, 4)], [0, 0.5, 1, 1]);
});

// The page's half. A stand-in worker records what the page does with it.
async function page(script) {
  const { analyze } = await import("../src/tools/edit-video/analyze.js");
  const workers = [], blobs = [];
  const before = { Worker: globalThis.Worker, location: globalThis.location, createObjectURL: URL.createObjectURL };
  globalThis.location = { origin: "https://example.com" };
  URL.createObjectURL = (blob) => (blobs.push(blob), before.createObjectURL.call(URL, blob));
  globalThis.Worker = class {
    constructor(url, options) { Object.assign(this, { url, options, ended: 0 }); workers.push(this); }
    postMessage(message, transfer) { this.sent = { message, transfer }; queueMicrotask(() => script(this)); }
    terminate() { this.ended++; }
  };
  return { analyze, workers, blobs, restore: () => { URL.createObjectURL = before.createObjectURL; Object.assign(globalThis, { Worker: before.Worker, location: before.location }); } };
}

test("the page starts one worker, passes progress on and ends it", async () => {
  const p = await page((w) => {
    w.onmessage({ data: { message: { type: "progress", fraction: 0.1, label: "x" } } });
    w.onmessage({ data: { result: { pieces: [], held: 0 } } });
  });
  try {
    const posts = [], pcm = new Float32Array(8);
    assert.deepEqual(await p.analyze(pcm, (m) => posts.push(m), signal()), { pieces: [], held: 0 });
    assert.deepEqual(posts, [{ type: "progress", fraction: 0.1, label: "x" }]);
    const [w] = p.workers;
    assert.equal(w.ended, 1);
    assert.equal(w.options.type, "module");
    assert.equal(w.sent.transfer, undefined, "the caller keeps its sound");
    const starter = await p.blobs[0].text();
    assert.match(starter, /import\("https:\/\/example\.com\/edit-video-runtime\/worker\.js"\)/);
    assert.doesNotMatch(starter, /^\s*import\s*["{*]/m, "a static import is refused by worker-src blob:");
  } finally { p.restore(); }
});

test("a failed worker import returns a safe startup error for the pending request", async () => {
  const { videoWorker } = await import("../src/tools/video-worker.js");
  const p = await page(() => {});
  try {
    videoWorker("data:text/javascript,throw Error('private-canary')");
    const starter = await p.blobs[0].text();
    const reply = Promise.withResolvers();
    const listen = (type, handle) => handle({ data: { id: 7 } });
    // Execute the browser starter with an offline module that fails on import.
    new Function("addEventListener", "self", starter)(listen, { postMessage: reply.resolve });
    const { id, type, failure } = await reply.promise;
    assert.equal(id, 7);
    assert.equal(type, "error");
    assert.equal(failure.importFailed, true);
    assert.equal(failure.code, "worker_failed");
    assert.equal(failure.stage, "worker");
    assert.doesNotMatch(JSON.stringify(failure), /private-canary|data:text/);
  } finally { p.restore(); }
});

test("cancelling ends the worker at once and drops late messages", async () => {
  const c = new AbortController(), posts = [];
  const p = await page((w) => { c.abort(); w.onmessage({ data: { message: { type: "progress" } } }); });
  try {
    await assert.rejects(p.analyze(new Float32Array(8), (m) => posts.push(m), c.signal), { name: "AbortError" });
    assert.equal(p.workers[0].ended, 1);
    assert.deepEqual(posts, []);
    await assert.rejects(p.analyze(new Float32Array(8), () => {}, c.signal), { name: "AbortError" });
    assert.equal(p.workers.length, 1, "an already cancelled job starts nothing");
  } finally { p.restore(); }
});

test("a worker's failure keeps its words and report fields, and a crash is told apart", async () => {
  let script;
  const p = await page((w) => script(w));
  try {
    script = (w) => w.onmessage({ data: { failure: { name: "Error", message: "Try again.", stage: "model_fetch", code: "http_404", status: 404, detail: "raw" } } });
    const failure = await p.analyze(new Float32Array(8), () => {}, signal()).catch((e) => e);
    assert.deepEqual([failure.message, failure.stage, failure.code, failure.status, failure.cause], ["Try again.", "model_fetch", "http_404", 404, "raw"]);
    script = (w) => w.onerror({ preventDefault() {} });
    await assert.rejects(p.analyze(new Float32Array(8), () => {}, signal()), { stage: "worker", code: "worker_failed", message: /load/ });
    script = (w) => { w.onmessage({ data: { message: {} } }); w.onerror({ preventDefault() {} }); };
    await assert.rejects(p.analyze(new Float32Array(8), () => {}, signal()), { stage: "worker", code: "worker_crashed" });
    script = (w) => w.onmessage({ data: { message: {} } });
    await assert.rejects(p.analyze(new Float32Array(8), () => { throw new Error("page"); }, signal()), /page/);
    assert.ok(p.workers.every((w) => w.ended === 1));
  } finally { p.restore(); }
});

test("every file the worker asks for is one assets.js can supply", async () => {
  const { VIDEO_ASSETS } = await import("../src/tools/edit-video/assets.js");
  const known = [...VIDEO_ASSETS.map((a) => a.path), "clarity.onnx"];
  for (const path of [...NANO_FILES.map((f) => "nano/" + f), ...CHECKS.map((n) => n + ".onnx")]) assert.ok(known.includes(path), path);
});

test("the inference code never names a network address or a GPU", () => {
  for (const file of ["precise.js", "worker.js", "analyze.js"]) {
    const source = readFileSync(new URL("../src/tools/edit-video/" + file, import.meta.url), "utf8");
    assert.doesNotMatch(source, /https?:\/\/|webgpu/i, file);
  }
});

test("Add Captions only loads the timed speech model and leaves the cleanup models cold", async () => {
  const { log, options } = stage();
  const { words } = await analyzeSpeech(tone(), () => {}, signal(), { ...options, wordsOnly: true });
  assert.deepEqual(words.map(w => w.text), ["Hello.", "Goodbye."]);
  assert.equal(log.disposed, 1);
  assert.equal(log.sessions.length, 0);
  assert.ok(log.asked.length && log.asked.every(path => path.startsWith("nano/")));
});
