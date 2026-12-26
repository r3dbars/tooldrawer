// Self-contained for the classic FLUX worker. One instance per generation attempt.
export function createPreview({ enabled, job, gridWidth: w, gridHeight: h, projection,
  signal, post = (data, transfer) => self.postMessage(data, transfer),
  now = () => performance.now() }) {
  const off = { sample() {}, close() {} };
  if (enabled !== true || signal?.aborted || !Number.isSafeInteger(job) || job < 0 ||
      !Number.isInteger(w) || !Number.isInteger(h) || w < 1 || h < 1 || w > 64 || h > 64 ||
      !(projection instanceof Float32Array) || projection.length !== 99 ||
      !projection.every(Number.isFinite) || !projection.subarray(0, 96).some(Boolean)) return off;

  let previous, expectedSigma, last = -Infinity, index = 0, closed = false;
  function close() {
    closed = true;
    previous = undefined;
    signal?.removeEventListener("abort", close);
  }
  signal?.addEventListener("abort", close, { once: true });

  // ar is the engine's finite-checked read(z), after the Euler update.
  function sample(step, ar, sigma, next) {
    if (closed) return;
    if (step !== ++index || step >= 4 || !(ar instanceof Float32Array) ||
        ar.length !== w * h * 128 || !Number.isFinite(sigma) || !Number.isFinite(next) ||
        (step > 1 && sigma !== expectedSigma) || !(sigma > next && next > 0 && sigma <= 1)) return close();
    const before = previous;
    previous = ar;
    expectedSigma = next;
    if (!before) return;
    if (before.buffer === ar.buffer) return close();
    try {
      const start = now();
      if (start - last < 250) return;
      // z_next = z_before + (next - sigma) * v. Extrapolate to sigma zero.
      const scale = next / (sigma - next);
      const rgba = new Uint8ClampedArray(w * h * 16);
      for (let t = 0; t < w * h; t++) {
        if (t % 128 === 0 && (closed || now() - start > 12)) return close();
        for (let p = 0; p < 4; p++) {
          let r = projection[96], g = projection[97], b = projection[98];
          for (let c = 0; c < 32; c++) {
            const j = t * 128 + c * 4 + p;
            const value = ar[j] + scale * (ar[j] - before[j]);
            r += value * projection[c * 3];
            g += value * projection[c * 3 + 1];
            b += value * projection[c * 3 + 2];
          }
          if (!Number.isFinite(r + g + b)) return close();
          const pixel = (Math.floor(t / w) * 2 + (p >> 1)) * w * 2 + (t % w) * 2 + (p & 1);
          rgba[4 * pixel] = (1 + r) * 127.5;
          rgba[4 * pixel + 1] = (1 + g) * 127.5;
          rgba[4 * pixel + 2] = (1 + b) * 127.5;
          rgba[4 * pixel + 3] = 255;
        }
      }
      if (closed || now() - start > 12) return close();
      post({ type: "flux-preview", job, step, width: w * 2, height: h * 2, rgba }, [rgba.buffer]);
      last = start;
    } catch {
      close(); // Optional feedback must never fail a render.
    } finally {
      if (step === 3) close();
    }
  }
  return { sample, close };
}

// Consume even stale previews before the panel's terminal message handler.
export function previewReceiver(job, paint, signal) {
  let last = 1;
  return (data) => {
    if (data?.type !== "flux-preview") return false;
    const { width, height, step, rgba } = data;
    if (!signal.aborted && data.job === job && (step === 2 || step === 3) && step > last &&
        Number.isInteger(width) && Number.isInteger(height) && width > 0 && height > 0 &&
        width <= 128 && height <= 128 && rgba instanceof Uint8ClampedArray &&
        rgba.length === width * height * 4) {
      last = step;
      paint({ width, height, rgba, step });
    }
    return true;
  };
}
