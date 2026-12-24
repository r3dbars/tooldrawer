// The website Upscaler's model: our gzip copy, our original copy, then the pinned source.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { cachedModel } from "../src/tools/cached-model.js";
import { compactWorker } from "../src/tools/compact-worker.js";
import { downloadPinned } from "../src/tools/pinned-download.js";
import { webUpscaler } from "../src/tools/real-upscale.js";

const GOOD = Uint8Array.from({ length: 5000 }, (_, i) => i * 7), WRONG = GOOD.with(4999, 1);
const FILE = { url: "https://source.test/model.onnx", object: "https://ours.test/model.bin", bytes: GOOD.length,
  integrity: "sha256-" + createHash("sha256").update(GOOD).digest("base64") };
const [GZIP, OURS, SOURCE] = [FILE.object + ".gz", FILE.object, FILE.url];
const lost = () => { throw new TypeError("Failed to fetch"); };
const http = status => () => new Response("", { status });
const body = bytes => () => new Response(bytes);
// Starts well and then sends nothing more, or never answers at all.
const halfway = () => new Response(new ReadableStream({ start: c => c.enqueue(GOOD.slice(0, 3000)) }));
const silent = () => new Promise(() => {});

// Runs the source text, as the workers do.
function network(answers) {
  const asked = [];
  const fetch = async (url, options) => {
    asked.push(url);
    assert.deepEqual([options.credentials, options.cache], ["omit", "no-store"]);
    const answer = answers[url];
    return (Array.isArray(answer) ? answer.shift() : answer)();
  };
  return { asked, fetch, copy: new Function("fetch", "return " + downloadPinned.toString())(fetch) };
}
async function run(answers) {
  const { asked, copy } = network(answers), counts = [], reasons = [];
  const result = await copy(FILE, (received, unpacking) => counts.push([received, unpacking]), reason => reasons.push(reason)).catch(e => e);
  return { asked, counts, reasons, result };
}

test("our gzip copy is enough, and its decoded bytes are counted honestly", async () => {
  const { asked, counts, reasons, result } = await run({ [GZIP]: () => new Response(GOOD, { headers: { "content-encoding": "gzip" } }) });
  assert.deepEqual(result, GOOD);
  assert.deepEqual([asked, counts, reasons], [[GZIP], [[5000, true]], []]);

  // If server serves raw bytes on .bin.gz without Content-Encoding, unpacking must be false.
  const raw = await run({ [GZIP]: body(GOOD) });
  assert.deepEqual(raw.result, GOOD);
  assert.deepEqual(raw.counts, [[5000, false]]);
});

test("any failure moves to the next host and names the first reason once", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const tick = setInterval(() => t.mock.timers.tick(12000), 5);
  t.after(() => clearInterval(tick));
  const cases = {
    mirror_http_4xx: http(404), mirror_http_5xx: http(503), mirror_network: lost, mirror_timeout: silent,
    hash_mismatch: body(WRONG), truncated: body(GOOD.slice(1)), size_mismatch: body(new Uint8Array(5001)),
  };
  for (const [reason, answer] of Object.entries(cases)) {
    const one = await run({ [GZIP]: answer, [OURS]: body(GOOD) });
    assert.deepEqual([one.result, one.asked, one.reasons], [GOOD, [GZIP, OURS], [reason]], reason);
    assert.deepEqual(one.counts.slice(-2), [[0, false], [5000, false]], reason + ": the count starts again");
    const both = await run({ [GZIP]: answer, [OURS]: lost, [SOURCE]: body(GOOD) });
    assert.deepEqual([both.result, both.asked, both.reasons], [GOOD, [GZIP, OURS, SOURCE], [reason]], reason + ", then the source");
  }
  const stalled = await run({ [GZIP]: halfway, [OURS]: body(GOOD) });
  assert.deepEqual([stalled.result, stalled.reasons], [GOOD, ["mirror_timeout"]]);
});

test("with every host down it stops, after one more try at a source that may recover", async () => {
  const down = await run({ [GZIP]: http(503), [OURS]: http(503), [SOURCE]: lost });
  assert.deepEqual([down.asked, down.result.name], [[GZIP, OURS, SOURCE, SOURCE], "TypeError"]);
  const back = await run({ [GZIP]: lost, [OURS]: lost, [SOURCE]: [http(503), body(GOOD)] });
  assert.deepEqual([back.result, back.asked.length], [GOOD, 4]);
  const gone = await run({ [GZIP]: http(404), [OURS]: http(404), [SOURCE]: http(404) });
  assert.deepEqual([gone.asked.length, gone.result.status, gone.result.message], [3, 404, "Model download failed with HTTP 404"]);
  // Wrong bytes matter more than a lost connection, and no unchecked byte gets out.
  const wrong = await run({ [GZIP]: body(WRONG), [OURS]: lost, [SOURCE]: http(404) });
  assert.deepEqual([wrong.asked.length, wrong.result.code], [3, "hash_mismatch"]);
});

test("the CPU worker saves the file under its old key and says why it switched", async () => {
  const { asked, fetch, copy } = network({ [GZIP]: body(WRONG), [OURS]: http(404), [SOURCE]: body(GOOD) }), saved = new Map(), posted = [];
  const caches = { open: async bucket => ({
    match: async key => saved.get(bucket + " " + key)?.clone(), put: async (key, response) => { saved.set(bucket + " " + key, response); }, delete: async () => true,
  }) };
  // The runtime is one byte here, and always arrives.
  const get = async (url, options) => /\.wasm$/.test(url) ? new Response("x") : fetch(url, options);
  const start = () => {
    const self = { postMessage: m => posted.push(m) }, ort = { env: { wasm: {} }, InferenceSession: { create: async () => ({}) } };
    const source = compactWorker.toString().replace(/await import\(/g, "await __import(");
    const load = new Function("caches", "globalThis", "return " + cachedModel.toString())(caches, { crypto, caches });
    new Function("self", "__import", "fetch", "return (" + source + ")")(self, async () => ort, get)({ ...FILE, runtimeBytes: 1 }, load, null, 1, undefined, copy);
    return self;
  };
  await start().onmessage({ data: { type: "upscale", preload: true } });
  assert.deepEqual(asked, [GZIP, OURS, SOURCE]);
  assert.deepEqual(posted.at(-1), { prepare: undefined, loaded: true, cache: false, fallback_reason: "hash_mismatch" });
  assert.deepEqual([...saved.keys()], ["tooldrawer-compact-v1 " + SOURCE]);
  // The next visit finds it there and downloads nothing.
  await start().onmessage({ data: { type: "upscale", preload: true, cached: true } });
  assert.deepEqual([asked.length, posted.at(-1)], [3, { prepare: undefined, loaded: true, cache: true }]);
});

test("the addresses come from the pin, and the saved copy keeps its key", () => {
  const pin = JSON.parse(readFileSync(new URL("../src/tools/upscale-model.json", import.meta.url)))["realesr-general-x4v3-onnx"];
  const file = pin.files["realesr-general-x4v3.onnx"];
  assert.equal(webUpscaler.object, "https://models.tooldrawer.app/v1/" + file.sha256 + ".bin");
  assert.ok(file.gzip, "the gzip copy is asked for first");
  assert.equal(webUpscaler.url, "https://huggingface.co/" + pin.repo + "/resolve/" + pin.revision + "/realesr-general-x4v3.onnx");
  assert.equal(webUpscaler.integrity, "sha256-" + Buffer.from(file.sha256, "hex").toString("base64"));
});
