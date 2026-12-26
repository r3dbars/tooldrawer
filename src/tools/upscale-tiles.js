// Serialized into the browser worker and also run directly by the local CLI.
// `session` takes the model's own 224 square, or is a function that answers with
// a session for a given tile width and height, so no tile is larger than the photo needs.
export async function upscaleTiles({ width, height, rgb }, ort, session, progress) {
  // The four convolutions look 5 px around each pixel. Replicate the outer edge
  // and discard exactly that halo on every tile: a wider one changes nothing.
  const halo = 5, largest = 224 - 2 * halo, cut = typeof session === "function";
  const fit = size => cut ? Math.ceil(size / Math.ceil(size / largest)) : largest;
  const stepX = fit(width), stepY = fit(height), wide = stepX + 2 * halo, high = stepY + 2 * halo;
  const model = cut ? await session(wide, high) : session;
  const tile = new Float32Array(wide * high);
  const result = new Uint8ClampedArray(width * height * 9);
  const total = Math.ceil(width / stepX) * Math.ceil(height / stepY);
  let done = 0;
  for (let y = 0; y < height; y += stepY) {
    for (let x = 0; x < width; x += stepX) {
      progress(++done, total);
      for (let j = 0; j < high; j++) {
        const row = Math.min(height - 1, Math.max(0, y + j - halo)) * width;
        for (let i = 0; i < wide; i++) {
          const k = 4 * (row + Math.min(width - 1, Math.max(0, x + i - halo)));
          tile[j * wide + i] = (0.299 * rgb[k] + 0.587 * rgb[k + 1] + 0.114 * rgb[k + 2]) / 255;
        }
      }
      const input = new ort.Tensor("float32", tile, [1, 1, high, wide]);
      let output;
      try {
        ({ output } = await model.run({ input }));
        const pixels = output.data, across = 3 * Math.min(stepX, width - x);
        for (let j = 0; j < 3 * Math.min(stepY, height - y); j++) {
          const start = (j + halo * 3) * wide * 3 + halo * 3;
          const offset = (3 * y + j) * width * 3 + x * 3;
          for (let i = 0; i < across; i++) result[offset + i] = pixels[start + i] * 255;
        }
      } finally {
        input.dispose?.();
        output?.dispose?.();
      }
    }
  }
  return result;
}
