// Classic dedicated worker. Load before engine.js or with importScripts.
// Pass handheld() from src/tools/device.js, and total/stored from the pinned
// file inventory. This never opens a model file or requests model bytes.
function fluxBufferLimit({ size = 512, width, height }) {
  if (width === undefined && height === undefined) width = height = size;
  if (!Number.isInteger(width) || !Number.isInteger(height)) return null;
  const short = Math.min(width, height), long = Math.max(width, height);
  if (!(short === 512 && long === 512) &&
      !(long === 1024 && [576, 768, 1024].includes(short))) return null;

  // Tiled attention leaves the decoder as the largest text-to-image binding.
  // The engine also checks the combined projection once it knows the reference size.
  return Math.max(768 * 1024 ** 2, width * height * 256 * 4);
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

// Only classify software renderers locally. Never request extra adapter info,
// retain names, or infer hardware capacity from a brand or operating system.
function fluxSoftwareGpu(adapter) {
  const info = adapter.info;
  if (adapter.isFallbackAdapter || info?.isFallbackAdapter) return true;
  const software = /swiftshader|llvmpipe|lavapipe|softpipe|\bwarp\b|basic render|software/i;
  for (const field of ["architecture", "description"]) {
    try {
      if (software.test(info?.[field])) return true;
    } catch {
      // Some browsers withhold optional details.
    }
  }
  return false;
}

function fluxKernelLimits(limits) {
  // engine.js dispatches up to 32768 groups of 128 threads. kernels.js
  // uses 16 × 16 attention tiles, two vec4 arrays and two scalar arrays.
  const minimum = {
    maxBufferSize: fluxBufferLimit({}),
    maxStorageBufferBindingSize: fluxBufferLimit({}),
    maxComputeWorkgroupSizeX: 128,
    maxComputeWorkgroupSizeY: 16,
    maxComputeInvocationsPerWorkgroup: 256,
    maxComputeWorkgroupStorageSize: 2 * 272 * 16 + 2 * 256 * 4,
    maxComputeWorkgroupsPerDimension: 32768,
    maxStorageBuffersPerShaderStage: 4,
  };
  return Object.entries(minimum).every(([key, value]) =>
    Number.isSafeInteger(limits?.[key]) && limits[key] >= value);
}

// Exercise the same 2D export path as draw(), without reading, hashing or
// retaining encoded pixels. Some workers expose the API but deny the context.
async function fluxPngTest() {
  const canvas = new OffscreenCanvas(1, 1);
  const ctx = canvas.getContext("2d");
  if (!ctx) return false;
  ctx.putImageData(ctx.createImageData(1, 1), 0, 0);
  const png = await canvas.convertToBlob({ type: "image/png" });
  return png.type === "image/png" && png.size > 0;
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
    var<workgroup> tile: array<f32, 256>;
    @compute @workgroup_size(16, 16)
    fn main(@builtin(local_invocation_index) i: u32) {
      tile[i] = f32(i);
      workgroupBarrier();
      if (i == 0u) { result[0] = tile[6] * tile[7]; }
    }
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
    return { ok: false, code: "unavailable", message: "This browser couldn't run the check. Update your browser and try again." };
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
  let memory;
  try {
    memory = navigator.deviceMemory;
  } catch {
    // Treat a withheld hint like an absent one.
  }
  if (Number.isFinite(memory) && memory > 0 && memory < 8)
    return fail("low_memory", "This browser reports limited memory. Try a computer with more memory.");

  if (typeof navigator.locks?.request !== "function" ||
      typeof globalThis.crypto?.subtle?.digest !== "function" ||
      typeof globalThis.crypto?.randomUUID !== "function" ||
      typeof globalThis.crypto?.getRandomValues !== "function" ||
      typeof globalThis.OffscreenCanvas?.prototype?.getContext !== "function" ||
      typeof globalThis.OffscreenCanvas?.prototype?.convertToBlob !== "function")
    return fail("unavailable", "Update your desktop browser to save the model and export PNG images.");

  const storageError = fail("opfs", "Allow this site to save files in the browser, then try again.");
  let storage;
  try {
    storage = navigator.storage;
    if (!storage?.getDirectory) return storageError;
  } catch {
    return storageError;
  }

  const disk = fail("quota", "Free more disk space for this browser, then try again.");
  let maskedSpace = false;
  if (stored < total) {
    try {
      const { quota, usage } = await storage.estimate();
      if (!Number.isSafeInteger(quota) || quota < 0 ||
          !Number.isSafeInteger(usage) || usage < 0) throw Error();
      // Estimates can drift during a long download. Leave 10% in whole
      // MiB for other writes, without charging again for saved bytes.
      const missing = total - stored;
      const reserve = Math.floor(missing / (10 * 1024 ** 2)) * 1024 ** 2;
      // Chrome can report usage + exactly 10 GiB regardless of free space.
      // Keep the write probe and real quota errors authoritative.
      maskedSpace = quota - usage === 10 * 1024 ** 3;
      if (!maskedSpace && quota - usage - missing < reserve)
        return fail("quota", "Free enough disk space for the remaining download plus 10%, then try again.");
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

  if (!await fluxPngTest().catch(() => false) || signal.aborted)
    return fail("unavailable", "This browser couldn't save a test PNG. Try another desktop browser.");

  let device;
  const work = new AbortController();
  const release = () => {
    work.abort();
    device.destroy?.();
  };
  const unavailable = fail("webgpu", "Enable hardware acceleration and restart your browser. This tool needs hardware WebGPU.");
  const failed = fail("gpu_test", "The graphics test failed. Close other apps and try again.");
  try {
    const usage = globalThis.GPUBufferUsage;
    if (!usage?.STORAGE || !usage.COPY_SRC || !usage.COPY_DST || !usage.MAP_READ ||
        !globalThis.GPUMapMode?.READ) return unavailable;
    const adapter = await navigator.gpu?.requestAdapter({ powerPreference: "high-performance" });
    if (signal.aborted || !adapter || fluxSoftwareGpu(adapter))
      return unavailable;
    if (!fluxKernelLimits(adapter.limits))
      return fail("gpu_limit", "Try another GPU. On Windows, choose High performance for your browser in Graphics settings, then restart it.");
    const max = Math.min(adapter.limits.maxBufferSize, adapter.limits.maxStorageBufferBindingSize);
    if (max < limit)
      return fail("gpu_size", "This GPU doesn't support that image size. Choose 512 × 512.");
    try {
      device = await adapter.requestDevice({
        requiredLimits: { maxBufferSize: limit, maxStorageBufferBindingSize: limit },
      });
    } catch {
      return fail("webgpu", "The browser couldn't start the GPU. Close other graphics apps and try again.");
    }
    if (signal.aborted) {
      release();
      return failed;
    }
    signal.addEventListener("abort", release);
    if (typeof device.destroy !== "function" || typeof device.lost?.then !== "function" ||
        typeof device.createComputePipeline !== "function" ||
        typeof device.queue?.onSubmittedWorkDone !== "function" ||
        typeof device.queue?.writeBuffer !== "function") return unavailable;
    const lost = device.lost.then(() => {
      work.abort();
      return fail("gpu_test", "The browser lost access to the GPU. Close other graphics apps and try again.");
    });
    // Check the device grant as well as the adapter ceiling. Neither is a
    // measure of available unified memory or dedicated video memory.
    if (!fluxKernelLimits(device.limits))
      return fail("gpu_limit", "This browser limits the GPU features needed to generate images. Try another browser or choose a high-performance GPU in Windows settings.");
    if (Math.min(device.limits.maxBufferSize, device.limits.maxStorageBufferBindingSize) < limit)
      return fail("gpu_size", "The browser can't run this image size. Choose 512 × 512.");
    device.pushErrorScope("out-of-memory");
    device.pushErrorScope("validation");
    const checked = async () => {
      const correct = await fluxDispatchTest(device, work.signal).catch(() => false);
      if (work.signal.aborted) return failed;
      const invalid = await device.popErrorScope();
      const exhausted = await device.popErrorScope();
      if (exhausted)
        return fail("gpu_memory", "The GPU ran out of memory. Close other apps and try again.");
      if (invalid || !correct) return failed;
      return {
        ok: true, code: "ok", limit,
        message: (maskedSpace ? "Free space is unknown. Check disk space before downloading. " : "") +
          "Browser checks passed. On a 24 GB or 32 GB computer, close other apps and start at 512 × 512. " +
          "Generation may still run out of memory. Macs with unified memory share it with the GPU. On Windows, check dedicated GPU memory separately.",
      };
    };
    return await Promise.race([lost, checked()]);
  } catch {
    return device ? failed : unavailable;
  } finally {
    signal.removeEventListener("abort", release);
    if (device && !signal.aborted) release();
  }
}
