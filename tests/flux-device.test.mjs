import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

const read = name => readFileSync(new URL("../public/flux/" + name, import.meta.url), "utf8");
const script = new vm.Script(read("device.js"));
const total = Object.values(JSON.parse(read("manifest.json")).files)
  .reduce((sum, file) => sum + file.bytes, 0);
const hidden = "private browser detail";
const denied = () => { throw Error(hidden); };

// Exercise the classic worker protocol offline. The fake queue executes the
// recorded dispatch and copy on submit. It doesn't compile WGSL or use a GPU.
function worker({ answer = 42, memory, quota = total * 2, usage = 0 } = {}) {
  const events = [], scopes = [], buffers = [], requests = [];
  const handle = {
    write(bytes) { this.bytes = bytes.slice(); return bytes.length; },
    flush() { events.push("flush"); },
    read(bytes) { bytes.set(this.bytes); return bytes.length; },
    close() { events.push("close"); },
  };
  const file = { createSyncAccessHandle: () => handle };
  const root = {
    getFileHandle(name, options) {
      assert.equal(options.create, true);
      assert.match(name, /^td-flux-probe-/);
      this.name = name;
      events.push("create");
      return file;
    },
    removeEntry(name) { assert.equal(name, this.name); events.push("remove"); },
  };
  const storage = {
    getDirectory: () => root,
    estimate() { events.push("estimate"); return { quota, usage }; },
  };
  const commands = [];
  const pass = {
    setPipeline(pipeline) { assert.equal(pipeline.compute.entryPoint, "main"); },
    setBindGroup(index, group) {
      assert.equal(index, 0);
      this.output = group.entries[0].resource.buffer;
    },
    dispatchWorkgroups(n) {
      assert.equal(n, 1);
      commands.push(() => { events.push("dispatch"); this.output.values[0] = answer; });
    },
    end() {},
  };
  const encoder = {
    beginComputePass: () => pass,
    copyBufferToBuffer(src, offset, dst, start, count) {
      assert.deepEqual([offset, start, count], [0, 0, 4]);
      commands.push(() => dst.values.set(src.values));
    },
    finish: () => commands,
  };
  const device = {
    lost: new Promise(() => {}),
    pushErrorScope(filter) { scopes.push(filter); },
    popErrorScope() { return this[scopes.pop()] ?? null; },
    createBuffer({ size, usage }) {
      buffers.push({ size, usage });
      return {
        values: new Float32Array(size / 4),
        mapAsync(mode) { assert.equal(mode, 1); events.push("map"); },
        getMappedRange() { return this.values.buffer; },
        unmap() { events.push("unmap"); },
      };
    },
    createShaderModule: options => options,
    createComputePipeline: () => ({}),
    createComputePipelineAsync: options => ({ ...options, getBindGroupLayout: () => ({}) }),
    createBindGroup: options => options,
    createCommandEncoder: () => encoder,
    queue: { writeBuffer() {}, onSubmittedWorkDone() {}, submit([batch]) { for (const run of batch) run(); } },
    destroy() { events.push("destroy"); },
  };
  const adapter = {
    limits: {
      maxComputeWorkgroupSizeX: 128, maxComputeWorkgroupSizeY: 16,
      maxComputeInvocationsPerWorkgroup: 256, maxComputeWorkgroupStorageSize: 10752,
      maxComputeWorkgroupsPerDimension: 65535, maxStorageBuffersPerShaderStage: 8,
      maxBufferSize: 4294967292, maxStorageBufferBindingSize: 4294967292 },
    info: { get vendor() { return denied(); }, get description() { return denied(); } },
    requestDevice({ requiredLimits }) { requests.push({ ...requiredLimits }); return device; },
  };
  device.limits = { ...adapter.limits };
  const gpu = { requestAdapter() { events.push("adapter"); return adapter; } };
  const context = vm.createContext({
    navigator: { gpu, storage, locks: { request: denied }, deviceMemory: memory },
    GPUBufferUsage: { STORAGE: 128, COPY_SRC: 4, COPY_DST: 8, MAP_READ: 1 },
    GPUMapMode: { READ: 1 },
    OffscreenCanvas: class {
      getContext(kind) {
        assert.equal(kind, "2d");
        return { createImageData: () => ({}), putImageData() {} };
      }
      convertToBlob({ type }) { return { type, size: 80 }; }
    },
    crypto, Float32Array, AbortController, setTimeout, clearTimeout,
    fetch() { events.push("network"); return denied(); },
    console: { log() { events.push("log"); }, warn() { events.push("log"); } },
    postMessage() { events.push("message"); },
  });
  script.runInContext(context);
  async function probe(options) {
    const result = await context.probeFluxDevice({ handheld: false, total, ...options });
    assert.doesNotMatch(JSON.stringify(result), /private browser detail|4294967292|15975635268/);
    assert.ok(!events.some(event => ["network", "log", "message"].includes(event)));
    assert.equal(result.ok, result.code === "ok");
    return result;
  }
  return { probe, events, buffers, requests, storage, handle, file, gpu, adapter, device, context };
}

test("all supported sizes request the tiled engine limit but allocate only two floats", async () => {
  for (const [width, height, limit] of [
    [512, 512, 805306368], [576, 1024, 805306368], [1024, 576, 805306368],
    [768, 1024, 805306368], [1024, 768, 805306368], [1024, 1024, 1073741824],
  ]) {
    const w = worker();
    for (const field of ["maxBufferSize", "maxStorageBufferBindingSize"]) {
      const short = worker();
      short.adapter.limits[field] = limit - 1;
      assert.equal((await short.probe({ width, height })).code, limit === 805306368 ? "gpu_limit" : "gpu_size");
      assert.equal(short.requests.length, 0);
      w.adapter.limits[field] = limit;
    }
    const result = await w.probe({ width, height, size: 512 });
    assert.equal(result.limit, limit);
    assert.deepEqual(Object.keys(result).sort(), ["code", "limit", "message", "ok"]);
    assert.deepEqual(w.requests, [{ maxBufferSize: limit, maxStorageBufferBindingSize: limit }]);
    assert.deepEqual(w.buffers, [{ size: 4, usage: 132 }, { size: 4, usage: 9 }]);
    assert.deepEqual(w.events, ["estimate", "create", "flush", "close", "remove",
      "adapter", "dispatch", "map", "unmap", "destroy"]);
  }
  assert.equal((await worker().probe({ size: 1024 })).limit, 1073741824);
  assert.equal((await worker().probe()).limit, 805306368);
});

test("bad geometry, bad cache counts and handheld clients stop before probing", async () => {
  const w = worker();
  for (const options of [{ width: 512 }, { size: "1024" }, { width: 512, height: 1024 },
    { width: 576.1, height: 1024 }, { size: 256 }])
    assert.equal((await w.probe(options)).code, "size");
  for (const options of [{ total: 0 }, { stored: -1 }, { stored: NaN }, { stored: total + 1 }])
    assert.equal((await w.probe(options)).code, "inventory");
  assert.equal((await w.probe({ handheld: true })).code, "desktop");
  assert.deepEqual(w.events, []);
});

test("only an explicit low memory signal blocks, no claims about available RAM", async () => {
  const w = worker({ memory: 4 });
  assert.equal((await w.probe()).code, "low_memory");
  assert.deepEqual(w.events, []);
  for (const memory of [undefined, 8, 16]) {
    const result = await worker({ memory }).probe();
    assert.equal(result.ok, true);
    assert.match(result.message, /may still run out/);
  }
});

test("quota uses missing bytes only and never assumes unknown space for a download", async () => {
  const options = { stored: total - 31 };
  assert.equal((await worker({ quota: 40, usage: 9 }).probe(options)).ok, true);
  const short = worker({ quota: 39, usage: 9 });
  assert.equal((await short.probe(options)).code, "quota");
  assert.deepEqual(short.events, ["estimate"]);
  for (const estimate of [denied, () => ({}), () => ({ quota: Infinity, usage: 0 }),
    () => ({ quota: total, usage: -1 })]) {
    const w = worker();
    w.storage.estimate = estimate;
    assert.equal((await w.probe()).code, "quota_unknown");
    assert.equal((await w.probe({ stored: total })).ok, true);
  }
});

test("OPFS requires working synchronous writes, flush and readback, cleans up on failure", async () => {
  const blocked = worker();
  blocked.storage.getDirectory = denied;
  assert.equal((await blocked.probe()).code, "opfs");
  const unsupported = worker();
  delete unsupported.file.createSyncAccessHandle;
  assert.equal((await unsupported.probe()).code, "opfs");
  assert.deepEqual(unsupported.events, ["estimate", "create", "remove"]);
  for (const [patch, code] of [
    [{ write: () => 3 }, "opfs"],
    [{ flush: denied }, "opfs"],
    [{ read: () => 4 }, "opfs"],
    [{ write() { throw new DOMException(hidden, "QuotaExceededError"); } }, "quota"],
  ]) {
    const w = worker();
    Object.assign(w.handle, patch);
    const result = await w.probe();
    assert.equal(result.code, code);
    assert.deepEqual(w.events.slice(-2), ["close", "remove"]);
  }
});

test("rejects missing or fallback adapters and checks both GPU limits at their boundaries", async () => {
  for (const get of [() => null, denied, () => ({ isFallbackAdapter: true }),
    () => ({ info: { isFallbackAdapter: true } })]) {
    const w = worker();
    w.gpu.requestAdapter = get;
    assert.equal((await w.probe()).code, "webgpu");
    assert.equal(w.requests.length, 0);
  }
  for (const field of ["maxBufferSize", "maxStorageBufferBindingSize"]) {
    for (const [max, code] of [[805306367, "gpu_limit"], [1073741823, "gpu_size"], [1073741824, "ok"]]) {
      const w = worker();
      w.adapter.limits[field] = max;
      assert.equal((await w.probe({ size: 1024 })).code, code);
      assert.equal(w.requests.length, code === "ok" ? 1 : 0);
    }
  }
});

test("wrong GPU output, validation, lost devices and memory errors fail closed and release the device", async () => {
  for (const [patch, answer, code] of [
    [{}, 41, "gpu_test"], [{ validation: Error(hidden) }, 42, "gpu_test"],
    [{ createComputePipelineAsync: denied }, 42, "gpu_test"],
    [{ lost: Promise.resolve({ message: hidden }) }, 42, "gpu_test"],
    [{ "out-of-memory": Error(hidden) }, 42, "gpu_memory"],
  ]) {
    const w = worker({ answer });
    Object.assign(w.device, patch);
    const result = await w.probe();
    assert.equal(result.code, code);
    assert.ok(w.events.includes("destroy"));
  }
});

test("a stalled browser call times out and late resources are released", async () => {
  for (const stage of ["estimate", "open", "device", "pipeline"]) {
    const w = worker();
    // Fire the deadline on the next turn once the simulated call has stalled.
    w.context.setTimeout = callback => setImmediate(callback);
    w.context.clearTimeout = clearImmediate;
    const { promise, resolve } = Promise.withResolvers();
    const pending = () => promise;
    if (stage === "estimate") w.storage.estimate = pending;
    if (stage === "open") w.file.createSyncAccessHandle = pending;
    if (stage === "device") w.adapter.requestDevice = pending;
    if (stage === "pipeline") w.device.createComputePipelineAsync = pending;
    assert.equal((await w.probe()).code, "timeout");
    if (stage === "pipeline") assert.ok(w.events.includes("destroy"));
    resolve({ quota: total, usage: 0, ...w.handle, ...w.device });
    await new Promise(done => setImmediate(done));
    if (stage === "estimate") assert.deepEqual(w.events, []);
    if (stage === "open") assert.deepEqual(w.events, ["estimate", "create", "close", "remove"]);
    if (stage === "device") assert.equal(w.events.at(-1), "destroy");
    assert.ok(!w.events.includes("dispatch"));
  }
});

test("reserve 10% in whole MiB on missing bytes only, including on resume", async () => {
  for (const missing of [total, 100 * 1024 ** 2]) {
    const stored = total - missing;
    const reserve = Math.floor(missing / (10 * 1024 ** 2)) * 1024 ** 2;
    for (const extra of [0, reserve - 1, reserve]) {
      const w = worker({ quota: total + extra, usage: stored });
      const result = await w.probe({ stored });
      assert.equal(result.code, extra === reserve ? "ok" : "quota");
      if (!result.ok) assert.deepEqual(w.events, ["estimate"]);
    }
  }
  const full = worker({ quota: 0 });
  assert.equal((await full.probe({ stored: total })).ok, true);
  assert.ok(!full.events.includes("estimate"));
});

test("software rendering is rejected even without a fallback flag", async () => {
  for (const description of ["Microsoft Basic Render Driver", "WARP", "SwiftShader", "llvmpipe", "lavapipe"]) {
    const w = worker();
    w.adapter.info = { description };
    const result = await w.probe();
    assert.equal(result.code, "webgpu");
    assert.ok(!result.message.includes(description));
    assert.deepEqual(w.requests, []);
  }
});

test("constrained adapters fail on kernel limits without identifying the OS or guessing RAM", async () => {
  for (const field of ["maxComputeWorkgroupSizeX", "maxComputeWorkgroupSizeY",
    "maxComputeInvocationsPerWorkgroup", "maxComputeWorkgroupStorageSize",
    "maxComputeWorkgroupsPerDimension", "maxStorageBuffersPerShaderStage",
    "maxBufferSize", "maxStorageBufferBindingSize"]) {
    for (const value of [undefined, 1, "4294967292"]) {
      const w = worker();
      w.adapter.limits[field] = value;
      const result = await w.probe();
      assert.equal(result.code, "gpu_limit");
      assert.match(result.message, /Windows/);
      assert.deepEqual(w.requests, []);
    }
  }
  const w = worker();
  for (const field of ["userAgent", "platform", "userAgentData", "hardwareConcurrency"])
    Object.defineProperty(w.context.navigator, field, { get: denied });
  w.adapter.features = new Set(); // FP32 needs no optional shader extensions.
  assert.equal((await w.probe()).ok, true);
});

test("missing worker and device APIs give fixed recovery advice before dispatch", async () => {
  for (const change of [
    w => delete w.context.navigator.locks,
    w => delete w.context.crypto,
    w => delete w.context.OffscreenCanvas.prototype.convertToBlob,
    w => delete w.context.GPUMapMode,
    w => delete w.device.createComputePipeline,
    w => delete w.device.queue.writeBuffer,
    w => delete w.device.queue.onSubmittedWorkDone,
    w => delete w.device.lost,
  ]) {
    const w = worker();
    change(w);
    const result = await w.probe();
    assert.equal(result.ok, false);
    assert.match(result.message, /update|try|enable/i);
    assert.ok(!w.events.includes("dispatch"));
    assert.equal(w.events.filter(e => e === "destroy").length, w.requests.length);
  }
});

test("losing the device while compiling stops late dispatch and allows a fresh retry", async () => {
  const w = worker();
  const loss = Promise.withResolvers(), pipeline = Promise.withResolvers();
  w.device.lost = loss.promise;
  const compile = w.device.createComputePipelineAsync;
  w.device.createComputePipelineAsync = options => {
    loss.resolve({ message: hidden });
    return pipeline.promise.then(() => compile(options));
  };
  const result = await w.probe();
  assert.equal(result.code, "gpu_test");
  assert.match(result.message, /lost/i);
  pipeline.resolve();
  await new Promise(done => setImmediate(done));
  assert.ok(!w.events.includes("dispatch"));
  assert.equal(w.events.filter(e => e === "destroy").length, 1);
  w.device.lost = new Promise(() => {});
  w.device.createComputePipelineAsync = compile;
  assert.equal((await w.probe()).ok, true);
});

test("a refused device request returns only retry advice and leaves no persistent failure", async () => {
  const w = worker();
  const request = w.adapter.requestDevice;
  w.adapter.requestDevice = denied;
  const result = await w.probe();
  assert.deepEqual(Object.keys(result).sort(), ["code", "message", "ok"]);
  assert.equal(result.code, "webgpu");
  assert.match(result.message, /try again/);
  assert.ok(!w.events.includes("dispatch"));
  w.adapter.requestDevice = request;
  assert.equal((await w.probe()).ok, true);
});

test("only the exact 10 GiB free-space mask is advisory, including on resume", async () => {
  for (const usage of [0, 123456789]) {
    for (const delta of [-1, 0, 1]) {
      const w = worker({ quota: usage + 10 * 1024 ** 3 + delta, usage });
      const result = await w.probe({ stored: usage });
      if (delta) {
        assert.equal(result.code, "quota");
        assert.deepEqual(w.events, ["estimate"]);
      } else {
        assert.equal(result.code, "ok");
        assert.match(result.message, /space.*unknown/i);
        assert.ok(w.events.includes("flush") && w.events.includes("dispatch"));
      }
    }
  }
  const w = worker({ quota: 10 * 1024 ** 3 });
  w.handle.flush = () => { throw new DOMException(hidden, "QuotaExceededError"); };
  assert.equal((await w.probe()).code, "quota");
  assert.deepEqual(w.events.slice(-2), ["close", "remove"]);
  assert.equal(w.requests.length, 0);
});

test("a worker that cannot export a PNG stops before requesting GPU access", async () => {
  for (const patch of [
    { getContext: () => null },
    { convertToBlob: denied },
    { convertToBlob: async () => ({ type: "image/png", size: 0 }) },
    { convertToBlob: async () => ({ type: "image/jpeg", size: 80 }) },
  ]) {
    const w = worker();
    Object.assign(w.context.OffscreenCanvas.prototype, patch);
    const result = await w.probe();
    assert.equal(result.code, "unavailable");
    assert.match(result.message, /PNG/);
    assert.equal(w.events.at(-1), "remove");
    assert.deepEqual(w.requests, []);
  }
});

test("a capable adapter cannot mask a restricted device grant", async () => {
  for (const [field, value, code] of [
    ["maxStorageBufferBindingSize", 128 * 1024 ** 2, "gpu_limit"],
    ["maxBufferSize", 768 * 1024 ** 2, "gpu_size"],
    ["maxComputeInvocationsPerWorkgroup", 128, "gpu_limit"],
  ]) {
    const w = worker();
    w.device.limits[field] = value;
    const result = await w.probe({ size: 1024 });
    assert.equal(result.code, code);
    assert.deepEqual(w.buffers, []);
    assert.equal(w.events.at(-1), "destroy");
  }
});

test("24/32 GB desktop guidance is the same with absent or capped memory hints", async () => {
  const results = [];
  for (const memory of [undefined, 8, "withheld"]) {
    const w = worker({ memory });
    if (memory === "withheld") Object.defineProperty(w.context.navigator, "deviceMemory", { get: denied });
    for (const field of ["userAgent", "platform", "userAgentData", "hardwareConcurrency"])
      Object.defineProperty(w.context.navigator, field, { get: denied });
    const result = await w.probe();
    assert.equal(result.ok, true);
    assert.match(result.message, /24 GB or 32 GB.*512 × 512.*may still run out.*dedicated GPU memory/);
    results.push({ ...result });
  }
  for (const result of results) assert.deepEqual(result, results[0]);
});
