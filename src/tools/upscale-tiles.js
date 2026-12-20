// Serialized into the browser worker and also run directly by the local CLI.
export async function upscaleTiles({ width, height, rgb }, ort, session, progress) {
  // The graph fixes the input at 224 square. Replicate the outer edge
  // and discard a halo wider than the CNN receptive radius on every tile.
  const halo = 8, step = 224 - 2 * halo;
  const tile = new Float32Array(224 * 224);
  const result = new Uint8ClampedArray(width * height * 9);
  const total = Math.ceil(width / step) * Math.ceil(height / step);
  let done = 0;
  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < width; x += step) {
      progress(++done, total);
      for (let j = 0; j < 224; j++) {
        const row = Math.min(height - 1, Math.max(0, y + j - halo)) * width;
        for (let i = 0; i < 224; i++) {
          const k = 4 * (row + Math.min(width - 1, Math.max(0, x + i - halo)));
          tile[j * 224 + i] = (0.299 * rgb[k] + 0.587 * rgb[k + 1] + 0.114 * rgb[k + 2]) / 255;
        }
      }
      const { output } = await session.run({ input: new ort.Tensor("float32", tile, [1, 1, 224, 224]) });
      for (let j = 0; j < 3 * Math.min(step, height - y); j++) {
        const start = (j + halo * 3) * 672 + halo * 3;
        const offset = (3 * y + j) * width * 3 + x * 3;
        for (let i = 0; i < 3 * Math.min(step, width - x); i++)
          result[offset + i] = output.data[start + i] * 255;
      }
    }
  }
  return result;
}
