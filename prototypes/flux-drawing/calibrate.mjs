// Lab only. Fit normalized packed channels to 8x8 mean VAE RGB in [-1,1].
// Supply paired final read(z) and read(decode(z)) from an authorized synthetic run.
export function calibrate(z, rgb, w, h) {
  if (![w, h].every(n => Number.isInteger(n) && n > 0 && n <= 64) ||
      !(z instanceof Float32Array) || z.length !== w * h * 128 ||
      !(rgb instanceof Float32Array) || rgb.length !== w * h * 768)
    throw Error("Invalid calibration pair");
  const a = Array.from({ length: 33 }, () => new Float64Array(36));
  const row = new Float64Array(36);
  row[32] = 1;
  for (let y = 0; y < h * 2; y++) {
    for (let x = 0; x < w * 2; x++) {
      const base = ((y >> 1) * w + (x >> 1)) * 128 + (y % 2) * 2 + x % 2;
      for (let c = 0; c < 32; c++) row[c] = z[base + c * 4];
      row.fill(0, 33);
      for (let dy = 0; dy < 8; dy++) {
        let i = ((y * 8 + dy) * w * 16 + x * 8) * 3;
        for (let dx = 0; dx < 8; dx++)
          for (let c = 33; c < 36; c++) row[c] += rgb[i++] / 64;
      }
      for (let i = 0; i < 33; i++)
        for (let j = 0; j < 36; j++) a[i][j] += row[i] * row[j];
    }
  }
  // Ridge regularization makes the normal matrix positive definite even for flat patches.
  for (let i = 0; i < 32; i++) a[i][i] += w * h * 0.004;
  for (let i = 0; i < 33; i++) {
    const pivot = a[i][i];
    for (let j = i; j < 36; j++) a[i][j] /= pivot;
    for (let k = 0; k < 33; k++) {
      if (k === i) continue;
      const factor = a[k][i];
      for (let j = i; j < 36; j++) a[k][j] -= factor * a[i][j];
    }
  }
  const projection = Float32Array.from(a.flatMap(r => [...r.subarray(33)]));
  if (!projection.every(Number.isFinite)) throw Error("Invalid calibration values");
  return projection;
}
