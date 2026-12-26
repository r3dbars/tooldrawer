import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { profileWorker } from "./profile.mjs";

const source = readFileSync(new URL("../../public/flux/engine.js", import.meta.url), "utf8");
const enable = code => profileWorker(code, { enabled: true });

test("explicit opt-in, parseable worker, fail closed on drift or double injection", () => {
  assert.equal(profileWorker(source), source);
  assert.equal(profileWorker(source, { enabled: "true" }), source);
  new vm.Script(enable(source));
  assert.throws(() => enable(enable(source)), /Already/);
  assert.throws(() => enable(source.replace("return draw(z);", "")), /structure/);
  assert.throws(() => enable(source + "// return draw(z);"), /structure/);
});

// Keep the worker's actual stage ordering, validation, PNG conversion and result path.
function fixture(code, invalid = false, cold = false) {
  const generate = code.slice(code.indexOf("async function generate("))
    .replace(/function encode\(s\) \{[\s\S]*?return \[ids, valid\];\s*\}/,
      "function encode() { tick(1); return [[], 0]; }")
    .replace(/const cache = new Map\(\),[\s\S]*?async function draw\(z\)/, `
      const temps = [], put = () => "latent", op = put, clear = () => {};
      let positions, referenceTokens;
      async function textEncoder() { tick(2); return "embedding"; }
      async function load() { tick(3); }
      async function flux() { tick(4); }
      async function flush(b) { tick(b === "rgb" ? 7 : 1); }
      async function decode() { tick(5); return "rgb"; }
      async function read(b) {
        tick(b === "rgb" ? 8 : 6);
        return b === "rgb" ? [invalid ? NaN : 0, 0, 0] : [0];
      }
      async function draw(z)`);
  let now = 0;
  const logs = [], messages = [];
  const run = vm.runInNewContext(`(${generate})`, {
    invalid, retain: true, resident: cold ? null : {}, openSession: async () => { now += 100; return {}; }, status() {}, crypto,
    performance: { now: () => now }, tick: n => { now += n; },
    console: { debug: (...args) => logs.push(args) },
    postMessage: message => messages.push(JSON.stringify(message)),
    OffscreenCanvas: class {
      getContext() { return this; }
      createImageData() { return { data: [] }; }
      putImageData() {}
      convertToBlob() { now += 9; return "private-output"; }
    },
  });
  return { logs, messages, run: () => run("private-input", null, null, { width: 1, height: 1, N: 1 }) };
}

test("timings only, independent warm runs, unchanged result messages", async () => {
  const plain = fixture(source), measured = fixture(enable(source));
  for (let i = 0; i < 2; i++) {
    await plain.run();
    await measured.run();
  }
  assert.deepEqual(measured.messages, plain.messages);
  assert.equal(measured.logs.length, 2);
  for (const args of measured.logs) {
    assert.equal(args.length, 1);
    assert.match(args[0], /^flux-profile-v1 /);
    assert.deepEqual(JSON.parse(args[0].slice("flux-profile-v1 ".length)), {
      reused: true, textMs: 4, transformerMs: 47, stepsMs: [5,5,5,5],
      checksMs: [6,6,6,6], decoderMs: 12, readbackMs: 8, totalMs: 80,
    });
  }
});

test("invalid pixels produce no success profile", async () => {
  const job = fixture(enable(source), true);
  await assert.rejects(job.run(), /non-finite RGB/);
  assert.deepEqual(job.logs, []);
  assert.deepEqual(job.messages, []);
});

test("cold session setup excluded from generation timing", async () => {
  const job = fixture(enable(source), false, true);
  await job.run();
  const record = JSON.parse(job.logs[0][0].slice("flux-profile-v1 ".length));
  assert.equal(record.reused, false);
  assert.equal(record.totalMs, 80);
});
