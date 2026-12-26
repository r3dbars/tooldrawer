// Classic dedicated worker. Load before engine.js or with importScripts.
// Pass handheld() from src/tools/device.js, and total/stored from the pinned
// file inventory. This never opens a model file or requests model bytes.
function fluxBufferLimit({ size = 512, width, height }) {
  if (width === undefined && height === undefined) width = height = size;
  if (!Number.isInteger(width) || !Number.isInteger(height)) return null;
  const short = Math.min(width, height), long = Math.max(width, height);
  if (!(short === 512 && long === 512) &&
      !(long === 1024 && [576, 768, 1024].includes(short))) return null;

  // Match the engine's 768 MiB floor and dense FP32 attention binding.
  // This is a per-buffer limit, never an estimate of available GPU memory.
  const tokens = 512 + (width / 16) * (height / 16);
  return Math.max(768 * 1024 ** 2, 4 * 24 * tokens ** 2);
}

async function fluxStorageTest(storage, signal) {
  if (signal.aborted) return false;
  const root = await storage.getDirectory();
  if (signal.aborted) return false;
  const name = "td-flux-probe-" + crypto.randomUUID();
  const file = await root.getFileHandle(name, { create: true });
  try {
    if (signal.aborted) return false;
    const handle = await file.createSyncAccessHandle();
    try {
      if (signal.aborted) return false;
      const bytes = Uint8Array.of(17, 42, 63, 85);
      const copy = new Uint8Array(bytes.length);
      if (handle.write(bytes, { at: 0 }) !== bytes.length) return false;
      handle.flush();
      return handle.read(copy, { at: 0 }) === bytes.length &&
        bytes.every((value, i) => copy[i] === value);
    } finally {
      handle.close();
    }
  } finally {
    await root.removeEntry(name);
  }
}

async function fluxDispatchTest(device, signal) {
  // One FP32 value, no large allocations. mapAsync waits for the copy.
  const output = device.createBuffer({
    size: 4, usage: globalThis.GPUBufferUsage.STORAGE | globalThis.GPUBufferUsage.COPY_SRC,
  });
  const readback = device.createBuffer({
    size: 4, usage: globalThis.GPUBufferUsage.COPY_DST | globalThis.GPUBufferUsage.MAP_READ,
  });
  const module = device.createShaderModule({ code: `
    @group(0) @binding(0) var<storage, read_write> result: array<f32>;
    @compute @workgroup_size(1) fn main() { result[0] = 6.0 * 7.0; }
  ` });
  const pipeline = await device.createComputePipelineAsync({
    layout: "auto", compute: { module, entryPoint: "main" },
  });
  if (signal.aborted) return false;
  const encoder = device.createCommandEncoder();
  const pass = encoder.beginComputePass();
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [{ binding: 0, resource: { buffer: output } }],
  }));
  pass.dispatchWorkgroups(1);
  pass.end();
  encoder.copyBufferToBuffer(output, 0, readback, 0, 4);
  device.queue.submit([encoder.finish()]);
  await readback.mapAsync(globalThis.GPUMapMode.READ);
  try {
    return new Float32Array(readback.getMappedRange())[0] === 42;
  } finally {
    readback.unmap();
  }
}

// A pass means the chosen size can be attempted. Reacquire the adapter for
// generation. This probe owns and destroys its own device and all its buffers.
globalThis.probeFluxDevice = async function (options = {}) {
  const controller = new AbortController();
  let timer;
  const timeout = new Promise(resolve => {
    timer = setTimeout(() => {
      controller.abort();
      resolve({ ok: false, code: "timeout", message: "The browser check took too long. Try again." });
    }, 15000);
  });
  try {
    return await Promise.race([fluxCheckDevice(options, controller.signal), timeout]);
  } catch {
    return { ok: false, code: "unavailable", message: "This browser couldn't run the check." };
  } finally {
    clearTimeout(timer);
  }
};

async function fluxCheckDevice(options, signal) {
  const { total, stored = 0, handheld } = options;
  const limit = fluxBufferLimit(options);
  const fail = (code, message) => ({ ok: false, code, message });
  if (!limit) return fail("size", "Choose a supported image size.");
  if (!Number.isSafeInteger(total) || total <= 0 ||
      !Number.isSafeInteger(stored) || stored < 0 || stored > total)
    return fail("inventory", "Check the saved model again.");
  if (handheld !== false)
    return fail("desktop", "Use a desktop or laptop for this preview.");

  // deviceMemory is coarse and may be capped or absent. Only use the
  // existing low-memory policy. An 8 GB bucket does not imply 8 GB of RAM.
  const memory = navigator.deviceMemory;
  if (Number.isFinite(memory) && memory > 0 && memory < 8)
    return fail("low_memory", "This browser reports limited memory. Try a computer with more memory.");

  const storageError = fail("opfs", "Allow this site to save files in the browser, then try again.");
  let storage;
  try {
    storage = navigator.storage;
    if (!storage?.getDirectory) return storageError;
  } catch {
    return storageError;
  }

  const disk = fail("quota", "Free more disk space for this browser, then try again.");
  if (stored < total) {
    try {
      const { quota, usage } = await storage.estimate();
      if (!Number.isSafeInteger(quota) || quota < 0 ||
          !Number.isSafeInteger(usage) || usage < 0) throw Error();
      if (quota - usage < total - stored) return disk;
    } catch {
      return fail("quota_unknown", "This browser couldn't check space for the download. Try another browser.");
    }
  }

  try {
    if (!(await fluxStorageTest(storage, signal)) || signal.aborted)
      return storageError;
  } catch (error) {
    return error?.name === "QuotaExceededError" ? disk : storageError;
  }

  let device;
  const release = () => device.destroy();
  const unavailable = fail("webgpu", "Use a browser with hardware WebGPU enabled.");
  const failed = fail("gpu_test", "The graphics test failed. Close other apps and try again.");
  try {
    const adapter = await navigator.gpu?.requestAdapter({ powerPreference: "high-performance" });
    if (signal.aborted || !adapter || adapter.info?.isFallbackAdapter || adapter.isFallbackAdapter)
      return unavailable;
    const max = Math.min(adapter.limits.maxBufferSize, adapter.limits.maxStorageBufferBindingSize);
    if (!Number.isFinite(max) || max < fluxBufferLimit({}))
      return fail("gpu_limit", "This preview needs a GPU that supports 768 MiB storage buffers.");
    if (max < limit)
      return fail("gpu_size", "This GPU doesn't support that image size. Choose 512 × 512.");
    device = await adapter.requestDevice({
      requiredLimits: { maxBufferSize: limit, maxStorageBufferBindingSize: limit },
    });
    if (signal.aborted) {
      release();
      return failed;
    }
    signal.addEventListener("abort", release);
    device.pushErrorScope("out-of-memory");
    device.pushErrorScope("validation");
    const checked = async () => {
      const correct = await fluxDispatchTest(device, signal).catch(() => false);
      const invalid = await device.popErrorScope();
      const exhausted = await device.popErrorScope();
      if (exhausted)
        return fail("gpu_memory", "The GPU ran out of memory. Close other apps and try again.");
      if (invalid || !correct) return failed;
      return {
        ok: true, code: "ok", limit,
        message: "Browser checks passed. Generating an image may still run out of GPU memory.",
      };
    };
    return await Promise.race([device.lost.then(() => failed), checked()]);
  } catch {
    return device ? failed : unavailable;
  } finally {
    signal.removeEventListener("abort", release);
    if (device && !signal.aborted) release();
  }
}
