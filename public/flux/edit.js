// Loaded only by the classic worker for a single-reference FLUX.2 klein edit.
// worker.postMessage({ action: "generate", prompt, size, reference: file });
// Pass one browser-decodable File or Blob, or omit it for text-to-image.
// size controls the output only. The reference keeps its own
// grid, downscaled to 1 MP and center-cropped to multiples of 16 if needed.
// Listen for {status}, {transfer}, {error} or {blob, size, stored, ready}.
// Keep the returned PNG Blob for saving. Terminate the worker to cancel.
self.fluxEdit = (() => {
  // Bound encoded bytes before decoding, then check the oriented bitmap
  // before allocating a canvas. Allow large phone photos (including 48 MP).
  const maxBytes = 64 * 1024 ** 2;
  const maxPixels = 1024 ** 2;

  function geometry(width, height) {
    if (![width, height].every((n) => Number.isSafeInteger(n) && n > 0))
      throw Error("Could not read the picture dimensions. Try a PNG or JPEG.");
    if (width * height > 64_000_000)
      throw Error("Resize the picture to 64 megapixels or less.");
    if (Math.min(width, height) < 16)
      throw Error("Choose a larger picture with at least 16 pixels on each side.");
    // Match mflux reference_dims independently of the output canvas.
    const scale = Math.min(1, 1024 / Math.sqrt(width * height), 16384 / Math.max(width, height));
    const w = Math.round(width * scale), h = Math.round(height * scale);
    width = w - w % 16;
    height = h - h % 16;
    if (width < 16 || height < 16)
      throw Error("Crop the long side of the picture so the shorter side stays at least 16 pixels.");
    // Rounding can push the grid over 4096 tokens. Keep the short side
    // intact and fit as many whole tiles as possible on the long side.
    if (width * height > maxPixels) {
      if (width >= height) width = 16 * Math.floor(maxPixels / (16 * height));
      else height = 16 * Math.floor(maxPixels / (16 * width));
    }
    return {
      width, height, scaledWidth: w, scaledHeight: h,
      left: Math.floor((w - width) / 2), top: Math.floor((h - height) / 2),
    };
  }

  async function prepare(blob) {
    if (!(blob instanceof Blob) || !blob.size) throw Error("Choose an image to edit.");
    if (blob.size > maxBytes) throw Error("Choose a picture no larger than 64 MiB.");
    let image;
    try {
      image = await createImageBitmap(blob, { imageOrientation: "from-image" });
    } catch {
      throw Error("Could not open the picture. Try a PNG or JPEG.");
    }
    try {
      const { width, height, scaledWidth, scaledHeight, left, top } =
        geometry(image.width, image.height);
      let data;
      try {
        const ctx = new OffscreenCanvas(width, height).getContext("2d", { colorSpace: "srgb" });
        ctx.fillStyle = "white";
        ctx.fillRect(0, 0, width, height);
        ctx.imageSmoothingQuality = "high";
        ctx.drawImage(image, -left, -top, scaledWidth, scaledHeight);
        data = ctx.getImageData(0, 0, width, height).data;
        if (ctx.isContextLost?.() || data.length !== width * height * 4)
          throw Error("Incomplete picture");
      } catch {
        throw Error("Could not read the picture. Try a smaller PNG or JPEG.");
      }
      const rgb = new Float32Array(width * height * 3);
      for (let i = 0, j = 0; i < data.length; i += 4)
        for (let c = 0; c < 3; c++) rgb[j++] = 2 * (data[i + c] / 255) - 1;
      return { width, height, rgb };
    } finally {
      image.close();
    }
  }

  // Text, output, reference. Each spatial grid starts at its own origin.
  function positions(text, gridWidth, gridHeight, { width, height }) {
    const ids = new Float32Array(4 * (text + gridWidth * gridHeight + width * height / 256));
    for (let i = 0; i < text; i++) ids[4 * i + 3] = i;
    let p = text * 4;
    function grid(w, h, time) {
      for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++, p += 4) {
          ids[p] = time;
          ids[p + 1] = y;
          ids[p + 2] = x;
        }
    }
    grid(gridWidth, gridHeight, 0);
    grid(width / 16, height / 16, 10);
    return ids;
  }

  // NHWC quant_conv produces [32 means, 32 log variances] at each pixel.
  // Pack only the means, ordered (channel, dy, dx), before batch normalization.
  function pack(moments, width, height, mean, variance) {
    const latent = new Float32Array(width * height * 32);
    const std = Float64Array.from(variance, (v) => Math.sqrt(v + 1e-4));
    let i = 0;
    for (let y = 0; y < height; y += 2)
      for (let x = 0; x < width; x += 2)
        for (let j = 0; j < 128; j++) {
          const pixel = (y + ((j >> 1) & 1)) * width + x + (j & 1);
          latent[i++] = (moments[pixel * 64 + (j >> 2)] - mean[j]) / std[j];
        }
    if (!latent.every(Number.isFinite)) throw Error("Could not encode the picture.");
    return latent;
  }

  async function encode(reference, {
    load, put, mm, norm, add, att, flush, read, op, bf, W, meta,
  }) {
    await load(["encoder.", "quant_conv.", "bn."]);
    let { width, height } = reference;
    const conv = (x, name, stride = 1) => mm(x, name, width * height, width, stride);
    const group = (x, name, activate = true) =>
      norm(x, meta[name + ".weight"][0][0], name, null, 0, false, 32, activate);
    let x = conv(put(reference.rgb), "encoder.conv_in");
    await flush(x);
    async function block(p) {
      let y = conv(group(x, p + ".norm1"), p + ".conv1");
      await flush(x, y);
      y = conv(group(y, p + ".norm2"), p + ".conv2");
      const shortcut = p + ".conv_shortcut";
      x = add(meta[shortcut + ".weight"] ? conv(x, shortcut) : x, y);
      await flush(x);
    }
    for (let i = 0; i < 4; i++) {
      const p = "encoder.down_blocks." + i + ".";
      await block(p + "resnets.0");
      await block(p + "resnets.1");
      if (i < 3) {
        width /= 2;
        height /= 2;
        x = conv(x, p + "downsamplers.0.conv", 2);
        await flush(x);
      }
    }
    await block("encoder.mid_block.resnets.0");
    const p = "encoder.mid_block.attentions.0.";
    const y = group(x, p + "group_norm", false);
    const project = (k) => conv(y, p + "to_" + k);
    const attended = att(project("q"), project("k"), project("v"), width * height, 1, 512);
    x = add(x, conv(attended, p + "to_out.0"));
    await flush(x);
    await block("encoder.mid_block.resnets.1");
    x = conv(group(x, "encoder.conv_norm_out"), "encoder.conv_out");
    const moments = await read(conv(x, "quant_conv"));
    const stats = (name) => read(op(128, [W(name)], bf("a", "i")));
    const mean = await stats("bn.running_mean");
    const variance = await stats("bn.running_var");
    const tokens = put(pack(moments, width, height, mean, variance));
    await flush(tokens);
    return tokens;
  }

  // Split only queries. Reuse the same score/probability buffers across passes.
  function attention(q, k, v, n, heads, dim, { buf, cut, cat, att }) {
    const rowBytes = heads * n * 4;
    const rows = Math.min(n, Math.floor(128 * 1024 ** 2 / rowBytes));
    const work = [buf(rows * rowBytes), buf(rows * rowBytes)];
    const chunks = [];
    for (let i = 0; i < n; i += rows) {
      const length = Math.min(rows, n - i);
      const queries = rows === n ? q : cut(q, i * heads * dim, length * heads * dim);
      chunks.push(att(queries, k, v, n, heads, dim, false, work));
    }
    return chunks.length === 1 ? chunks[0] : cat(...chunks);
  }

  return { geometry, prepare, positions, pack, encode, attention };
})();
