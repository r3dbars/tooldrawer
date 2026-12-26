import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const read = name => readFileSync(new URL("../public/flux/" + name, import.meta.url), "utf8");

// Run the real prompt encoder against a warm, shape-only device. Each queue
// completion is controlled separately from the clock, including failures.
function worker() {
  const messages = [];
  let now = 0, submits = 0, waits = 0;
  const noop = () => {};
  const gates = Array.from({ length: 5 }, () => ({
    started: Promise.withResolvers(), done: Promise.withResolvers(),
  }));
  const d = {
    queue: {
      writeBuffer: noop,
      submit() { submits++; },
      onSubmittedWorkDone() {
        const gate = gates[waits++];
        gate.started.resolve();
        return gate.done.promise;
      },
    },
    createBuffer: ({ size }) => ({ size, destroy: noop }),
    createCommandEncoder: () => ({
      finish: noop, copyBufferToBuffer: noop,
      beginComputePass: () => ({
        setPipeline: noop, setBindGroup: noop, dispatchWorkgroups: noop, end: noop,
      }),
    }),
    createShaderModule: noop, createBindGroup: noop,
    createComputePipeline: () => ({ getBindGroupLayout: noop }),
  };
  const meta = JSON.parse(read("shapes.json"));
  const session = {
    d, meta, weights: new Map(Object.keys(meta).map(name => [name, {}])),
    model: { merges: [], vocab: Object.fromEntries(Array.from("userĊfoxaitn", (c, i) => [c, i])) },
    special: { "<think>": 20, "</think>": 21 },
  };
  const ctx = vm.createContext({
    self: {}, TextEncoder, session, performance: { now: () => now },
    postMessage: message => messages.push(structuredClone(message)),
  });
  vm.runInContext(read("kernels.js") + "\n" + read("engine.js") + "\nresident = session; retain = true;", ctx);
  const job = ctx.generate("fox", null, null, ctx.imageGrid({ size: 512 }));
  return {
    job, session, messages, gates,
    clock(ms) { now = ms; },
    counts: () => [submits, waits],
  };
}

test("only completed GPU batches signal activity, at most once per second", async () => {
  const w = worker();
  const signal = { activity: true };
  for (const [i, ms] of [5000, 5999, 6000, 26000].entries()) {
    await w.gates[i].started.promise;
    w.clock(ms);
    assert.equal(w.messages.length, [0, 1, 1, 2][i]);
    w.gates[i].done.resolve();
  }
  await w.gates[4].started.promise;
  assert.deepEqual(w.messages, [signal, signal, signal]);
  w.clock(30000);
  w.gates[4].done.reject(Error("queue failed"));
  await assert.rejects(w.job, /queue failed/);
  assert.deepEqual(w.counts(), [5, 5]);
  assert.equal(w.messages.length, 3);
});

test("a session error during a batch suppresses activity even when the queue resolves", async () => {
  const w = worker();
  await w.gates[0].started.promise;
  w.clock(5000);
  w.session.error = Error("device lost");
  w.gates[0].done.resolve();
  await assert.rejects(w.job, /device lost/);
  assert.deepEqual(w.messages, []);
});
