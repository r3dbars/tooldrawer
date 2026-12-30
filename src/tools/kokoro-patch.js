// This function also runs from its serialized source in a model worker.
// Only a Q8 miss can use the FP32 entry in this very same storage partition.
// Never request the base, change the model choice, or trust the cache contents.
export async function cachedKokoroQ8(target, scope, signal, stats) {
  if (target !== "fbae9257e1e05ffc727e951ef9b9c98418e6d79f1c9b6b13bd59f5c9028a1478" ||
      !scope.crypto?.subtle || scope.onlyCachedModels) return;
  signal?.throwIfAborted();
  let reader, timeout, downloadStart, stalled = false;
  const controller = new AbortController();
  const stopTimer = () => {
    clearTimeout(timeout);
    // Fetch or its body may settle after cancellation. Count the wait just once.
    if (downloadStart === undefined) return;
    if (stats) stats.download_ms = (stats.download_ms || 0) + (performance.now() - downloadStart);
    downloadStart = undefined;
  };
  const cancel = () => {
    stopTimer();
    controller.abort();
    reader?.cancel().catch(() => {});
  };
  // Time only the patch download and each pending read of the cached base.
  // The rebuild itself may take long on a slow phone and is never cut short.
  const limit = () => {
    clearTimeout(timeout);
    timeout = setTimeout(() => {
      stalled = true;
      cancel();
    }, 12000);
  };
  async function digest(data) {
    const bytes = new Uint8Array(await scope.crypto.subtle.digest("SHA-256", data));
    return Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
  }
  try {
    const cache = await scope.caches?.open("transformers-cache");
    const base = await cache?.match("https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/onnx/model.onnx");
    // Decoded compact weights differ from the original FP32 file the patch
    // expects. Skip them here instead of reading 326 MB to fail the digest.
    if (!base?.ok || !base.body || base.headers.has("x-tooldrawer-decoded")) return;
    reader = base.body.getReader();
    signal?.throwIfAborted();
    signal?.addEventListener("abort", cancel, {once:true});
    limit();
    downloadStart = performance.now();
    const response = await scope.fetch("https://tooldrawer.app/voice/32c7d09e86ad.bin", {
      credentials: "omit", referrerPolicy: "no-referrer", signal: controller.signal,
      integrity: "sha256-MsfQnoatEavY0nZ/J5t+g8VDkQMf2WVDWrXb0kSpqUI=",
    });
    controller.signal.throwIfAborted();
    if (!response.ok) return;
    const bytes = await response.arrayBuffer();
    controller.signal.throwIfAborted();
    stopTimer();
    const patch = new Uint8Array(bytes);
    if (stats) stats.transfer_kb = (stats.transfer_kb || 0) + 56487 / 1024;
    // Check before interpreting any offsets, including in clients ignoring SRI.
    if (patch.length !== 1464753 || await digest(patch) !==
        "32c7d09e86ad11abd8d2767f279b7e83c54391031fd965435ab5dbd244a9a942") return;
    const result = await rebuild(patch);
    const verifying = performance.now();
    if (await digest(result) !== target) return;
    if (stats) stats.verify_ms = (stats.verify_ms || 0) + performance.now() - verifying;
    controller.signal.throwIfAborted();
    return result;
  } catch {
    // Storage, conversion and verification failures all use normal delivery.
    signal?.throwIfAborted();
    if (stalled && stats) stats.compact = "patch_stalled";
  } finally {
    signal?.removeEventListener("abort", cancel);
    cancel();
  }

  // The pinned recipe stores the graph bytes around the tensors. Operations
  // are ordered by FP32 source offset so we need just one tensor of scratch.
  async function rebuild(patch) {
    const headerEnd = 4 + new DataView(patch.buffer).getUint32(0, true);
    const [baseSize, size, ops] = JSON.parse(new TextDecoder().decode(patch.subarray(4, headerEnd)));
    const dst = new Uint8Array(size);
    const view = new DataView(dst.buffer);
    const holes = [];
    for (const [, out, n, layout, rows, cols, scale] of ops) {
      holes.push([out, n]);
      if (typeof scale === "number") holes.push([scale, 4 * (layout === "T" ? rows : cols)]);
    }
    let pos = 0, k = headerEnd;
    for (const [start, n] of holes.sort((a, b) => a[0] - b[0])) {
      dst.set(patch.subarray(k, k + start - pos), pos);
      k += start - pos;
      pos = start + n;
    }
    dst.set(patch.subarray(k), pos);

    const scratch = new Uint8Array(Math.max(...ops.map(a => a[2] * (a.length === 3 ? 1 : 4))));
    let block = new Uint8Array(0), offset = 0, read = 0, previous = -1;
    async function take(count, copy) {
      for (let written = 0; written < count;) {
        if (offset === block.length) {
          const { value, done } = await next();
          if (done) throw Error("Incomplete cached model");
          block = value;
          offset = 0;
        }
        const len = Math.min(count - written, block.length - offset);
        if (copy) scratch.set(block.subarray(offset, offset + len), written);
        offset += len;
        written += len;
        read += len;
      }
    }
    async function next() {
      limit();
      try {
        return await reader.read();
      } finally {
        clearTimeout(timeout);
      }
    }
    function roundEven(x) {
      const a = Math.floor(x), delta = x - a;
      return a + Number(delta > .5 || (delta === .5 && (a & 1)));
    }

    let since = performance.now();
    for (const [start, out, n, layout, rows, cols, scale, zero, signed] of ops) {
      if (scope.document && performance.now() - since > 20) {
        await new Promise(resolve => setTimeout(resolve, 0));
        since = performance.now();
      }
      controller.signal.throwIfAborted();
      if (start !== previous) {
        await take(start - read, false);
        await take(layout ? n * 4 : n, true);
        previous = start;
      }
      if (!layout) {
        dst.set(scratch.subarray(0, n), out);
        continue;
      }
      const x = new Float32Array(scratch.buffer, 0, n);
      const lo = signed ? -128 : 0, hi = lo + 255;
      const transpose = layout !== "I", group = rows * cols;
      if (typeof scale === "number") {
        // These channels use symmetric quantization at max(abs(x)) / 64.
        const steps = new Float32Array(transpose ? rows : cols);
        for (let i = 0; i < n; i++) {
          const j = transpose ? Math.floor(i / cols) : i % cols;
          steps[j] = Math.max(steps[j], Math.abs(x[i]));
        }
        for (let j = 0; j < steps.length; j++) {
          steps[j] /= 64;
          view.setFloat32(scale + j * 4, steps[j], true);
        }
        for (let i = 0, p = 0; i < rows; i++) for (let j = 0; j < cols; j++, p++) {
          const value = roundEven(Math.fround(x[p] / steps[transpose ? i : j]));
          dst[out + (transpose ? j * rows + i : p)] = Math.min(hi, Math.max(lo, value));
        }
      } else {
        // Per-tensor and recurrent weights carry explicit scales and zero points.
        for (let base = 0, g = 0; base < n; base += group, g++) {
          const s = scale[g] ?? scale[0], z = zero[g] ?? zero[0];
          for (let p = 0; p < group; p++) {
            const value = roundEven(Math.fround(x[base + p] / s)) + z;
            dst[out + base + (transpose ? (p % cols) * rows + Math.floor(p / cols) : p)] =
              Math.min(hi, Math.max(lo, value));
          }
        }
      }
    }
    await take(baseSize - read, false);
    if (offset !== block.length || !(await next()).done) throw Error("Oversized cached model");
    return dst;
  }
}
