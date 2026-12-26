import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import { expectedTensors, uploadTensor } from "../scripts/flux-compact-loader.mjs";

const read = name => readFileSync(new URL("../public/flux/" + name, import.meta.url), "utf8");
const worker = new vm.Script(["kernels.js", "edit.js", "engine.js"].map(read).join("\n"));
const shapes = JSON.parse(read("shapes.json"));
const original = JSON.parse(read("manifest.json"));
const MiB = 1024 ** 2;
const reference = { width: 1024, height: 1024 };
const sizes = [[512, 512], [576, 1024], [1024, 576], [768, 1024], [1024, 768], [1024, 1024]];
const limits = bytes => ({ maxBufferSize: bytes, maxStorageBufferBindingSize: bytes });
class GPUOutOfMemoryError extends Error {}

// Run the shared worker's allocation, lifetime and limit checks. Substitute
// direct-loader byte lengths for BF16 matrices, leaving shape and activation
// widths unchanged. Encoder and quant_conv stay BF16. Package delivery,
// shader execution and physical GPU memory are outside this simulation.
function simulate(bits, { capacity = Infinity, adapterLimits = limits(1024 * MiB), dropOnOOM = false } = {}) {
  const expected = expectedTensors(shapes, original, bits);
  const meta = structuredClone(shapes);
  const names = new Map();
  for (const [name, row] of Object.entries(meta)) {
    row[4] = Math.ceil((expected.get(name)?.bytes ?? row[4]) / 4) * 4;
    names.set(row[2] + ":" + row[3], name);
  }
  const sessions = [], messages = [], requests = [];
  let reads = 0, cached = true;
  const adapter = {
    limits: adapterLimits,
    requestDevice({ requiredLimits }) {
      for (const [key, bytes] of Object.entries(requiredLimits)) assert.ok(bytes <= adapterLimits[key]);
      const s = { requiredLimits, live: 0, peak: 0, binding: 0, weights: 0, uploads: 0, stages: {} };
      sessions.push(s);
      let stage = "text", liveWeights = 0;
      const loaded = new Set();
      const device = {
        lost: new Promise(() => {}),
        destroy() { s.destroyed = true; },
        createBuffer({ size }) {
          assert.ok(size > 0 && !(size % 4) && size <= requiredLimits.maxBufferSize);
          s.live += size;
          s.peak = Math.max(s.live, s.peak);
          return {
            size,
            destroy() {
              assert.ok(!this.destroyed);
              this.destroyed = true;
              s.live -= size;
              if (this.weight) liveWeights -= size;
            },
            mapAsync() {}, unmap() {}, getMappedRange: () => new ArrayBuffer(size),
          };
        },
        queue: {
          writeBuffer(buffer, offset, { tensor }) {
            if (!tensor) return;
            assert.equal(offset, 0);
            stage = tensor.startsWith("model.") ? "text" :
              /^(encoder|quant_conv)\./.test(tensor) ? "encoder" :
              /^(decoder|post_quant_conv)\./.test(tensor) ? "decoder" :
              tensor.startsWith("bn.") ? stage : "transformer";
            buffer.weight = true;
            liveWeights += buffer.size;
            s.uploads++;
            if (!loaded.has(tensor)) s.weights += buffer.size;
            loaded.add(tensor);
          },
          submit() {
            // Buffers live through submission. The largest activation set
            // plus all unique weights also gives a fully warm upper estimate.
            const p = s.stages[stage] ??= { peak: 0, transient: 0, retained: 0 };
            p.peak = Math.max(p.peak, s.live);
            p.transient = Math.max(p.transient, s.live - liveWeights);
            p.retained = Math.max(p.retained, s.live - liveWeights + s.weights);
            if (s.live > capacity) {
              if (dropOnOOM) cached = false;
              device.onuncapturederror({ error: new GPUOutOfMemoryError() });
            }
          },
          onSubmittedWorkDone() {},
        },
        createBindGroup({ entries }) {
          for (const { resource: { buffer } } of entries) {
            assert.ok(!buffer.destroyed && buffer.size <= requiredLimits.maxStorageBufferBindingSize);
            s.binding = Math.max(s.binding, buffer.size);
          }
        },
        createShaderModule() {},
        createComputePipeline: () => ({ getBindGroupLayout() {} }),
        createCommandEncoder: () => ({
          finish() {}, copyBufferToBuffer() {},
          beginComputePass: () => ({ setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, end() {} }),
        }),
      };
      return device;
    },
  };
  // One synthetic cached byte per file exercises prepare() without model data.
  const part = createHash("sha256").update(Buffer.of(0)).digest("base64");
  const files = Object.fromEntries([...new Set(Object.values(meta).map(row => row[2])), "tokenizer/tokenizer.json"]
    .map(name => [name, { bytes: 1, sha256: name, parts: [part] }]));
  const dir = {
    getDirectoryHandle: () => dir,
    getFileHandle: file => ({
      getFile: () => ({
        size: cached ? 1 : 0,
        slice(start, end) {
          const tensor = names.get(file + ":" + start);
          assert.ok(tensor && (expected.has(tensor) || /^(encoder|quant_conv)\./.test(tensor)));
          return { arrayBuffer: () => ({ tensor, byteLength: end - start }) };
        },
        text: () => JSON.stringify({
          model: { merges: [], vocab: Object.fromEntries(Array.from("userĊfoxaitn", (c, i) => [c, i])) },
          added_tokens: ["<think>", "</think>"].map((content, id) => ({ content, id })),
        }),
      }),
      createSyncAccessHandle() {
        reads++;
        return { getSize: () => cached ? 1 : 0, read: () => 1, flush() {}, close() {} };
      },
    }),
  };
  const self = { location: { origin: "" }, importScripts() {} };
  const ctx = vm.createContext(vm.constants.DONT_CONTEXTIFY);
  Object.assign(ctx, {
    self, TextEncoder, crypto, btoa, performance, GPUOutOfMemoryError,
    probeFluxDevice: () => ({ ok: true }),
    postMessage: message => messages.push(message),
    setTimeout() { return 1; }, clearTimeout() {},
    navigator: {
      locks: { request: (_, _options, task) => task({}) },
      gpu: { requestAdapter: () => adapter },
      storage: { getDirectory: () => dir, estimate: () => ({ quota: 1e12, usage: 0 }) },
    },
    fetch(path) {
      if (path === "/flux/manifest.json") return { json: () => ({ files, revision: original.revision }) };
      if (path === "/flux/shapes.json") return { json: () => meta };
      requests.push(path);
      throw Error("Unexpected download");
    },
    OffscreenCanvas: class {
      getContext() { return this; }
      createImageData(w, h) { return { data: new Uint8ClampedArray(w * h * 4) }; }
      putImageData() {}
      convertToBlob() { return { synthetic: true }; }
    },
  });
  worker.runInContext(ctx);
  self.fluxEdit.prepare = ({ width, height }) => {
    const grid = self.fluxEdit.geometry(width, height);
    return { ...grid, rgb: { byteLength: grid.width * grid.height * 12 } };
  };
  return {
    sessions, messages, requests, reads: () => reads,
    async job(options) {
      await self.onmessage({ data: { action: "generate", prompt: "fox", ...options } });
      return messages.at(-1);
    },
  };
}

for (const bits of [4, 8]) {
  test(`Q${bits} peak live buffers and bindings at six output sizes, text and maximum reference`, async t => {
    for (const [width, height] of sizes) for (const edit of [false, true]) {
      const rows = 512 + width * height / 256 + (edit ? 4096 : 0);
      const binding = Math.max(bits === 4 ? 218787840 : 413265920, rows * 9 * 3072 * 4, width * height * 1024);
      const required = Math.max(768 * MiB, binding);
      const sim = simulate(bits, { adapterLimits: limits(required) });
      const result = await sim.job({ width, height, reference: edit ? reference : undefined });
      assert.ok(result.blob?.synthetic, result.error);
      const [s] = sim.sessions;
      assert.deepEqual({ ...s.requiredLimits }, limits(required));
      assert.equal(s.binding, binding);
      assert.ok(s.destroyed && !s.live);
      assert.equal(s.weights, (bits === 4 ? 4031129160 : 7525869128) + (edit ? 68851712 : 0));
      assert.equal(s.uploads, edit ? 719 : 609); // bn.* is loaded twice in staged edits.
      const phases = Object.values(s.stages);
      assert.equal(s.peak, Math.max(...phases.map(p => p.peak)));
      const warm = s.weights + Math.max(...phases.map(p => p.transient));
      const retained = Math.max(...phases.map(p => p.retained));
      assert.ok(s.peak <= retained && retained <= warm);
      assert.ok(s.peak < (bits === 4 ? 5 : 6.3) * 1e9);
      assert.ok(s.stages.decoder.transient <= width * height * 4608);
      if (edit) assert.ok(s.stages.encoder.transient <= 3087 * MiB);
      t.diagnostic(`${width}×${height} ${edit ? "edit" : "text"} bytes: staged ${s.peak}, retained ${retained}, warm ${warm}, binding ${binding}, required ${required}`);
    }
  });
}

for (const key of ["maxBufferSize", "maxStorageBufferBindingSize"]) {
  test(`an insufficient ${key} rejects before model reads, then a smaller edit works`, async () => {
    const adapterLimits = limits(1024 * MiB);
    for (const bits of [4, 8]) {
      const sim = simulate(bits, { adapterLimits });
      for (const [width, height, limit] of [
        [512, 512, 768], [576, 1024, 768], [1024, 576, 768],
        [768, 1024, 810], [1024, 768, 810], [1024, 1024, 1024],
      ]) {
        adapterLimits[key] = limit * MiB - 4;
        const result = await sim.job({ width, height, reference });
        assert.match(result.error, limit === 768 ? /768 MiB/ : /512 × 512/);
        assert.equal(sim.reads(), 0);
        assert.equal(sim.sessions.length, 0);
        assert.ok(!sim.messages.some(m => m.blob || m.transfer));
      }
      // At the 768 MiB floor, reducing only the reference is enough.
      adapterLimits[key] = 768 * MiB;
      const retry = await sim.job({ width: 768, height: 1024, reference: { width: 512, height: 512 } });
      assert.ok(retry.blob?.synthetic, retry.error);
      assert.equal(sim.sessions[0].live, 0);
      assert.deepEqual(sim.requests, []);
    }
  });
}

test("a resident decoder OOM retries once in stages and frees both sessions", async () => {
  const sim = simulate(4, { capacity: 8 * 1024 * MiB });
  const result = await sim.job({ size: 1024, retain: true });
  assert.ok(result.blob?.synthetic, result.error);
  assert.equal(result.resident, false);
  assert.equal(sim.sessions.length, 2);
  const [cold, retry] = sim.sessions;
  assert.equal(cold.peak, 8862967368);
  assert.equal(retry.peak, 4931079240);
  assert.ok(sim.sessions.every(s => !s.live && s.destroyed));
  assert.equal(sim.messages.filter(m => m.blob).length, 1);
  assert.deepEqual(sim.requests, []);
});

test("a reference encoder OOM releases its buffers and a smaller reference can retry", async () => {
  const sim = simulate(4, { capacity: 3 * 1024 * MiB });
  const result = await sim.job({ size: 512, reference, retain: true });
  assert.ok(result.error);
  assert.equal(sim.sessions.length, 1);
  const [failed] = sim.sessions;
  assert.ok(failed.stages.encoder.peak > 3 * 1024 * MiB && !failed.stages.transformer);
  assert.ok(!failed.live && failed.destroyed);
  assert.ok(!sim.messages.some(m => m.blob));
  const retry = await sim.job({ size: 512, reference: { width: 512, height: 512 }, retain: true });
  assert.ok(retry.blob?.synthetic, retry.error);
  assert.equal(retry.resident, false);
  assert.ok(sim.sessions[1].destroyed && !sim.sessions[1].live);
  assert.deepEqual(sim.requests, []);
});

test("a failed staged fallback stops after one retry and leaves the next job usable", async () => {
  const sim = simulate(4, { capacity: 4 * 1024 * MiB });
  const result = await sim.job({ size: 1024, retain: true });
  assert.ok(result.error);
  assert.equal(sim.sessions.length, 2);
  assert.ok(sim.sessions.every(s => s.destroyed && !s.live));
  assert.ok(!sim.messages.some(m => m.blob));
  const retry = await sim.job({ size: 512 });
  assert.ok(retry.blob?.synthetic, retry.error);
  assert.equal(sim.sessions[2].live, 0);
  assert.deepEqual(sim.requests, []);
});

test("an OOM fallback cannot carry download consent into a missing cache", async () => {
  const sim = simulate(4, { capacity: 8 * 1024 * MiB, dropOnOOM: true });
  const result = await sim.job({ size: 1024, retain: true, allowDownload: true });
  assert.equal(result.code, "needs_download");
  assert.equal(sim.sessions.length, 1);
  assert.ok(sim.sessions[0].destroyed && !sim.sessions[0].live);
  assert.ok(!sim.messages.some(m => m.blob || m.transfer));
  assert.deepEqual(sim.requests, []);
});

// Exercise the actual direct loader independently of the size-only graph.
test("oversize packed uploads allocate nothing and failed writes release packed and raw buffers", async t => {
  const old = Object.getOwnPropertyDescriptor(globalThis, "GPUBufferUsage");
  Object.defineProperty(globalThis, "GPUBufferUsage", { configurable: true, value: { STORAGE: 128, COPY_DST: 8 } });
  t.after(() => old ? Object.defineProperty(globalThis, "GPUBufferUsage", old) : delete globalThis.GPUBufferUsage);
  for (const bits of [4, 8]) {
    const expected = expectedTensors(shapes, original, bits);
    const buffers = [];
    const device = {
      limits: limits(1024 * MiB),
      createBuffer({ size }) {
        const b = { size, destroy() { this.destroyed = true; } };
        buffers.push(b);
        return b;
      },
      queue: { writeBuffer() { throw new GPUOutOfMemoryError(); } },
    };
    const name = "model.embed_tokens.weight";
    const spec = expected.get(name);
    for (const key of Object.keys(device.limits)) {
      device.limits = { ...limits(1024 * MiB), [key]: spec.bytes - 4 };
      await assert.rejects(uploadTensor(device, { tensors: { [name]: spec }, expected }, name), /Invalid packed tensor/);
      assert.equal(buffers.length, 0);
    }
    device.limits = limits(1024 * MiB);
    for (const raw of [false, true]) {
      const tensor = raw ? expected.get("bn.running_mean") :
        { ...spec, rows: 1, width: 64, bytes: 4 + 8 * bits };
      const data = Buffer.alloc(tensor.bytes, 17);
      const part = { bytes: data.length, sha256: createHash("sha256").update(data).digest("hex") };
      const files = {
        blobs: { [tensor.file]: new Blob([data]) },
        tensors: { [tensor.name]: { ...tensor, offset: 0, parts: [part] } },
        expected: new Map([[tensor.name, tensor]]),
      };
      await assert.rejects(uploadTensor(device, files, tensor.name), GPUOutOfMemoryError);
      assert.ok(buffers.at(-1).destroyed);
      const written = [];
      const retry = { ...device, queue: { writeBuffer: (b, at, bytes) => written.push([b, at, bytes.byteLength]) } };
      const b = await uploadTensor(retry, files, tensor.name);
      assert.deepEqual(written, [[b, 0, data.length]]);
      assert.ok(!b.destroyed);
      b.destroy();
    }
  }
});
