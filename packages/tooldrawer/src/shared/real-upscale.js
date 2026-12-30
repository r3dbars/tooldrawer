// Real-ESRGAN general v3, 4× RGB. The website, chat panels and CLI share the
// pin and the tiling below (scripts/sync-cli-shared.mjs copies these files).
export { webUpscaler } from "./upscale-pin.js";
export const UPSCALE_SCALE = 4;

// Cut one side of a photo into tiles of equal length. The network sees 34 px
// around each pixel, so neighbors share that much on both sides and each keeps
// only its own middle. Outer tiles end at the photo's edge, as one pass over the
// whole photo would. Equal lengths mean the runtime
// prepares for one tile size.
export function tilePlan(size, largest, halo = 34) {
  if (size <= largest) return { length: size, tiles: [{ start: 0, from: 0, to: size }] };
  const count = Math.ceil((size - 2 * halo) / (largest - 2 * halo));
  const length = Math.ceil((size + 2 * halo * (count - 1)) / count), tiles = [];
  for (let i = 0, from = 0; i < count; i++) {
    const start = Math.min(i * (length - 2 * halo), size - length), to = i === count - 1 ? size : start + length - halo;
    tiles.push({ start, from, to });
    from = to;
  }
  return { length, tiles };
}

// Runs in the CPU worker (compact-worker.js), which passes tilePlan in as `plan`.
// Larger tiles compute less of the shared 34 px twice, but report progress less often.
export async function realUpscale({ width, height, rgb }, ort, session, progress, plan) {
  const across = plan(width, 388), down = plan(height, 388), w = across.length, h = down.length, n = w * h;
  const out = new Uint8ClampedArray(width * height * 48), total = across.tiles.length * down.tiles.length;
  let done = 0;
  for (const y of down.tiles) {
    for (const x of across.tiles) {
      progress(++done, total);
      const input = new Float32Array(n * 3);
      for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
        const src = ((y.start + j) * width + x.start + i) * 4;
        for (let c = 0; c < 3; c++) input[c * n + j * w + i] = rgb[src + c] / 255;
      }
      const tensor = new ort.Tensor("float32", input, [1, 3, h, w]);
      let outputs;
      try {
        outputs = await session.run({ [session.inputNames[0]]: tensor });
        const data = outputs[session.outputNames[0]].data;
        if (data.length !== 48 * n) throw Error("Unexpected image dimensions.");
        for (let j = 4 * y.from; j < 4 * y.to; j++) {
          let dst = (j * 4 * width + 4 * x.from) * 3, src = (j - 4 * y.start) * 4 * w + 4 * (x.from - x.start);
          for (const end = src + 4 * (x.to - x.from); src < end; src++)
            for (let c = 0; c < 3; c++) out[dst++] = data[src + c * 16 * n] * 255;
        }
      } finally {
        tensor.dispose?.();
        outputs?.[session.outputNames[0]]?.dispose?.();
      }
    }
  }
  return out;
}

// The model brightens plain tinted paper a little, except near lettering, which
// leaves patches round the words. Put back the photo's own soft, wide color: it
// keeps the detail the model drew and drops the drift under it. Changes `out`,
// the enlarged RGB. Self-contained: both photo workers get it with toString().
export function keepColor({ width, height, rgb }, out) {
  const n = width * height, w4 = width * 4, line = new Float32Array(Math.max(width, height)), radius = 3;
  const drift = [], soft = new Float32Array(n);
  for (let i = 0; i < n; i++) soft[i] = rgb[4 * i + 3] / 255;
  // One pass of a moving average along each line, twice for a rounder shape.
  function blur(map) {
    const pass = (count, length, step, next) => {
      for (let k = 0; k < count; k++) {
        const from = k * next;
        let sum = 0, held = 0;
        for (let i = 0; i < length; i++) line[i] = map[from + i * step];
        for (let i = 0; i < Math.min(radius, length); i++) { sum += line[i]; held++; }
        for (let i = 0; i < length; i++) {
          if (i + radius < length) { sum += line[i + radius]; held++; }
          if (i > radius) { sum -= line[i - radius - 1]; held--; }
          map[from + i * step] = sum / held;
        }
      }
    };
    for (let k = 0; k < 2; k++) { pass(height, width, 1, width); pass(width, height, width, 1); }
  }
  for (let c = 0; c < 3; c++) {
    const map = new Float32Array(n);
    for (let y = 0, i = 0; y < height; y++) for (let x = 0; x < width; x++, i++) {
      let sum = 0;
      for (let v = 0, at = (4 * y * w4 + 4 * x) * 3 + c; v < 4; v++, at += 3 * w4) sum += out[at] + out[at + 3] + out[at + 6] + out[at + 9];
      map[i] = (rgb[4 * i + c] - sum / 16) * soft[i];
    }
    blur(map);
    drift.push(map);
  }
  // Clear pixels hold no color, so they do not count.
  blur(soft);
  for (const map of drift) for (let i = 0; i < n; i++) map[i] = soft[i] > 0.01 ? map[i] / soft[i] : 0;
  // Lay each soft map over the enlargement, blending between its nearest four pixels.
  const row = new Float64Array(width + 1);
  for (let c = 0; c < 3; c++) for (let y = 0; y < 4 * height; y++) {
    const map = drift[c], v = Math.min(height - 1, Math.max(0, (y + 0.5) / 4 - 0.5)), top = Math.floor(v), fy = v - top;
    const above = top * width, below = top + 1 < height ? above + width : above;
    for (let x = 0; x < width; x++) row[x] = map[above + x] * (1 - fy) + map[below + x] * fy;
    row[width] = row[width - 1];
    // Out pixels sit at -3/8, -1/8, 1/8 and 3/8 of a pixel from the middle of their source pixel.
    for (let x = 0, k = y * w4 * 3 + c; x < width; x++, k += 12) {
      const here = row[x], left = (x ? row[x - 1] : here) - here, right = row[x + 1] - here;
      out[k] += here + left * 0.375;
      out[k + 3] += here + left * 0.125;
      out[k + 6] += here + right * 0.125;
      out[k + 9] += here + right * 0.375;
    }
  }
  return out;
}
