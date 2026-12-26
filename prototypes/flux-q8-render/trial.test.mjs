import test from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { decodePart, packedWGSL } from "../flux-quant/packed.mjs";
import { packQ8, packedBody, runPair, uploadQ8, verify } from "./trial.mjs";
import { buildWorker } from "./worker.mjs";

function bf16(values) {
  const bytes = new Uint8Array(128 + 3).subarray(3);
  const view = new DataView(bytes.buffer, 3);
  const float = new Float32Array(1);
  for (const [i, x] of values.entries()) {
    float[0] = x;
    view.setUint16(i * 2, new Uint32Array(float.buffer)[0] >>> 16, true);
  }
  return bytes;
}

test("flux-g32-v1 scale pairs, ties to even, zeros and invalid groups", () => {
  const input = bf16([127, -127, .5, 1.5, -2.5, ...Array(27).fill(0), 63.5, -.75]);
  const saved = input.slice();
  const bytes = packQ8(input);
  assert.deepEqual(input, saved);
  assert.equal(bytes.length, 68);
  assert.deepEqual([...bytes.slice(0, 9)], [0, 60, 0, 56, 255, 1, 128, 130, 126]);
  assert.deepEqual([...decodePart(bytes, 8).slice(32, 34)], [63.5, -1]);
  assert.deepEqual(decodePart(packQ8(bf16([])), 8), new Float32Array(64));
  for (const x of [Infinity, NaN, 1e-20, 1e20])
    assert.throws(() => packQ8(bf16([x])), /scale/);
  assert.throws(() => packQ8(input.slice(1)), /Incomplete/);
});

test("nonzero offset, bounded slices and exact destination offsets", async () => {
  const size = 1048576 + 128;
  const file = new Blob([new Uint8Array(17 + 1048576), bf16([127])]);
  const writes = [];
  const buffer = { size: size / 128 * 68 };
  const queue = { writeBuffer(b, pos, bytes) {
    assert.equal(b, buffer);
    writes.push([pos, bytes.length, bytes[4]]);
  }};
  await uploadQ8(file, 17, size, buffer, queue, packQ8);
  assert.deepEqual(writes, [[0, 557056, 128], [557056, 68, 255]]);
  await assert.rejects(uploadQ8(file.slice(0, -1), 17, size, buffer, queue, packQ8), /Short/);
});

test("snapshot size and every part including short tail must match", async () => {
  const file = new Blob([new Uint8Array(4194304), "A"]);
  const pins = { x: { bytes: file.size, parts: [0, 65] } };
  const first = bytes => new Uint8Array(bytes)[0];
  await verify({ x: file }, pins, first);
  await assert.rejects(verify({ x: file.slice(1) }, pins, first), /snapshot/);
  pins.x.parts[1]++;
  await assert.rejects(verify({ x: file }, pins, first), /block/);
});

test("fixed settings, BF16 repeat and fail closed on bad output", async () => {
  const job = { seed: 0, prompt: "three blue pears" };
  const reports = [];
  const render = ({ mode, ...args }) => {
    assert.deepEqual(args, { ...job, width: 512, height: 512 });
    return { width: 512, height: 512, blob: new Blob(["mock"], { type: "image/png" }) };
  };
  await runPair(job, render, r => reports.push(r.mode));
  assert.deepEqual(reports, ["bf16", "repeat", "q8"]);
  await assert.rejects(runPair(job, () => ({})), /result/);
  await assert.rejects(runPair({ ...job, seed: -1 }, render), /trial/);
});

test("classic worker contains no transfer path and rejects missing files before adapter access", async () => {
  const code = buildWorker();
  assert.doesNotMatch(code, /fetch\(|importScripts|navigator\.storage|navigator\.locks|getRandomValues/);
  const self = { close() {} }, messages = [];
  runInNewContext(code, { self, Blob, postMessage: m => messages.push(m) });
  await self.onmessage({ data: { files: {} } });
  assert.equal(messages.at(-1).mode, "setup");
  assert.equal(self.onmessage, null);
});

test("rewrite actual tiled, full and partial mm bodies plus embedding only", () => {
  const self = {};
  runInNewContext(buildWorker(), { self });
  const reader = packedWGSL(8);
  for (const m of [64, 32, 1]) {
    let shader;
    const { mm } = self.fluxKernels({
      meta: { "test.weight": [[64, 128]] }, weights: new Map(),
      W() {}, buf() {}, dispatch(_, body) { shader = packedBody(body, reader); },
    });
    mm({}, "test", m);
    assert.ok(shader.startsWith(reader));
    assert.doesNotMatch(shader.slice(reader.length), /\bb\[|\bbf\(/);
    assert.match(shader, m === 64 ? /readFour\(bi\+1u\)/ : /readPacked\(ix\)/);
  }
  assert.match(packedBody("bf(b[(j)/2u],j)", reader), /readPacked\(j\)/);
  assert.throws(() => packedBody("b[unknown]", reader), /Unknown/);
});

// Exercise the actual load/dispatch schedule with sizes only. No shader execution.
test("three cold sessions cover the same matrices and keep decoder reads BF16", async () => {
  const noop = () => {};
  const self = { close: noop }, reports = [], counts = [];
  const file = {
    slice(start, end) { return { arrayBuffer: () => ({ byteLength: end - start }) }; },
    text() {
      const vocab = Object.fromEntries([..."usercatinĊ"].map(c => [c, 1]));
      return JSON.stringify({ model: { vocab, merges: [] }, added_tokens:
        ["<think>", "</think>"].map(content => ({ content, id: 2 })) });
    },
  };
  const adapter = { requestDevice() {
    const count = { packed: 0, destroyed: false };
    counts.push(count);
    return {
      lost: new Promise(noop), destroy() { count.destroyed = true; },
      queue: { writeBuffer: noop, submit: noop, onSubmittedWorkDone: noop },
      createBuffer({ size }) {
        return { size, destroy: noop, mapAsync: noop, unmap: noop,
          getMappedRange: () => new ArrayBuffer(size) };
      },
      createCommandEncoder() {
        return { finish: noop, copyBufferToBuffer: noop, beginComputePass: () => ({
          setPipeline: noop, setBindGroup: noop, dispatchWorkgroups: noop, end: noop,
        }) };
      },
      createShaderModule({ code }) { if (code.includes("fn readPacked")) count.packed++; },
      createComputePipeline: () => ({ getBindGroupLayout: noop }), createBindGroup: noop,
    };
  }};
  class Canvas {
    getContext() { return { createImageData: (w, h) => ({ data: new Uint8Array(w*h*4) }), putImageData: noop }; }
    convertToBlob() { return new Blob(["mock"], { type: "image/png" }); }
  }
  const context = { self, clearTimeout, performance, TextEncoder, OffscreenCanvas: Canvas,
    navigator: { gpu: { requestAdapter: () => adapter } },
    postMessage: m => { if (m.blob || m.error) reports.push(m); },
  };
  runInNewContext(buildWorker(), context);
  context.verify = noop;
  context.uploadQ8 = noop;
  await self.onmessage({ data: { files: new Proxy({}, { get: () => file }), prompt: "cat", seed: 17 } });
  assert.deepEqual(reports.map(r => r.matrices), [299, 299, 299]);
  assert.deepEqual(reports.map(r => r.sourceBytes), Array(3).fill(13978959872));
  assert.deepEqual(reports.map(r => r.packedBytes), [0, 0, 13978959872 / 128 * 68]);
  assert.deepEqual(counts.map(c => c.packed > 0), [false, false, true]);
  assert.ok(counts.every(c => c.destroyed));
});
