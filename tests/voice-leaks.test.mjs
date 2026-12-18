import test from "node:test";
import assert from "node:assert/strict";
import { SpeechQueue } from "../src/tools/voice-stream.mjs";
import { createVoiceRuntime, floats } from "../src/tools/kokoro-js/runtime.js";
import { kittenRuntime } from "../src/tools/kitten.js";
import { recordedSpeech } from "../src/tools/voice-samples.js";

const part = start => ({ start, end: start + 1, bytes: new Uint8Array(48000) });

function context() {
  const ctx = {
    state: "running", currentTime: 0, destination: {}, nodes: [],
    createBuffer: (channels, length, sampleRate) => ({ length, duration: length / sampleRate, copyToChannel() {} }),
    createBufferSource() {
      const node = {
        onended: null, stopped: false, disconnects: 0,
        connect() {}, disconnect() { node.disconnects++; },
        start(when) {
          if (ctx.failStart && ctx.nodes.length > 1) throw new Error("start failed");
          node.when = when;
        },
        stop() { node.stopped = true; },
      };
      ctx.nodes.push(node);
      return node;
    },
  };
  return ctx;
}

test("a start with nothing left to play drains instead of claiming playback", async () => {
  let drains = 0;
  const q = new SpeechQueue(() => drains++);
  q.ctx = context();
  q.offset = 2;
  q.start([part(0), part(1)], 1);
  assert.equal(q.playing, false);
  assert.equal(q.time, 2);
  assert.ok(Number.isFinite(q.time));
  assert.equal(drains, 0, "the caller finishes its own start first");
  await Promise.resolve();
  assert.equal(drains, 1);

  // A fresh queue with no phrases at all reports its offset, not NaN.
  const empty = new SpeechQueue(() => drains++);
  empty.ctx = context();
  empty.start([], 1);
  assert.equal(empty.time, 0);
  await Promise.resolve();
  assert.equal(drains, 2);
});

test("a start that fails part way stops the sources it already scheduled", () => {
  let drains = 0;
  const q = new SpeechQueue(() => drains++);
  q.ctx = context();
  q.ctx.failStart = true;
  q.offset = 0;
  assert.throws(() => q.start([part(0), part(1)], 1), /start failed/);
  assert.equal(q.playing, false);
  assert.equal(q.sources.size, 0);
  const [first] = q.ctx.nodes;
  assert.equal(first.stopped, true);
  assert.equal(first.onended, null);
  assert.equal(drains, 0);
});

test("voice styles read only their own bytes from a shared or unaligned buffer", () => {
  const values = Float32Array.from([1, 2, 3, 4]);
  const shared = new Uint8Array(32);
  shared.set(new Uint8Array(values.buffer), 8);
  assert.deepEqual([...floats(shared.subarray(8, 24))], [1, 2, 3, 4]);
  const odd = new Uint8Array(32);
  odd.set(new Uint8Array(values.buffer), 3);
  assert.deepEqual([...floats(odd.subarray(3, 19))], [1, 2, 3, 4]);
});

test("requests during a Kokoro load share one download, and a failed load can retry", async () => {
  // Every asset comes from the retry map. The weights are not a model, so the
  // load fails at decode without touching the network.
  const reads = new Map();
  const assets = {
    has: () => true,
    get(name) {
      reads.set(name, (reads.get(name) || 0) + 1);
      return name === "dictionary" ? {} : new Uint8Array(8);
    },
    set() {},
  };
  const run = createVoiceRuntime(async () => new Float32Array(0), () => {}, undefined, assets);
  const results = await Promise.allSettled([run({ prepare: true }), run({ prepare: true }), run({ prepare: true })]);
  assert.ok(results.every(r => r.status === "rejected"));
  assert.equal(reads.get("onnx/model_quantized.onnx"), 1);
  await assert.rejects(run({ prepare: true }));
  assert.equal(reads.get("onnx/model_quantized.onnx"), 2);
});

test("a refused Kitten cache open is retried on the next load", async t => {
  let opens = 0;
  const previous = globalThis.caches;
  globalThis.caches = { open: async () => { opens++; throw new Error("storage blocked"); } };
  t.after(() => {
    if (previous === undefined) delete globalThis.caches;
    else globalThis.caches = previous;
  });
  const fetchFn = async () => ({ ok: false, status: 503 });
  const source = kittenRuntime.toString().replace(/\bimport\(/g, "__import(");
  const runtime = new Function("__import", "fetch", `return (${source})`)(async () => ({}), fetchFn);
  const { kitten } = runtime(true);
  await assert.rejects(kitten(false));
  const first = opens;
  assert.ok(first >= 1);
  await assert.rejects(kitten(false));
  assert.ok(opens > first, "the second load opens the cache again");
});

test("a recording that is not kept releases the copies made for the cache", async t => {
  const cancelled = [];
  const previous = globalThis.caches;
  globalThis.caches = { open: async () => ({ match: async () => undefined, put: async () => assert.fail("nothing is stored") }) };
  t.after(() => {
    if (previous === undefined) delete globalThis.caches;
    else globalThis.caches = previous;
  });
  t.mock.method(globalThis, "fetch", async url => {
    const response = url.includes("timing.json") ? Response.json({ "af_heart-radio": [1, 2, 3] }) : new Response("stub");
    const clone = response.clone.bind(response);
    response.clone = () => {
      const copy = clone();
      const cancel = copy.body.cancel.bind(copy.body);
      copy.body.cancel = reason => { cancelled.push(url); return cancel(reason); };
      return copy;
    };
    return response;
  });
  // The timing lists three sentences for a two-sentence script: no recording.
  assert.equal(await recordedSpeech("af_heart", "radio", 2, new AbortController()), undefined);
  assert.equal(cancelled.length, 2);
});
