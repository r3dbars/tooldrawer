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
// keeps the detail the model drew and drops the drift under it. Then match strong
// edges to the photo too. Changes `out`, the enlarged RGB. Self-contained: both
// photo workers get it with toString().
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
      map[i] = missing(i, x, y, c);
    }
    blur(map);
    drift.push(map);
  }
  // Clear pixels hold no color, so they do not count.
  blur(soft);
  for (const map of drift) for (let i = 0; i < n; i++) map[i] = soft[i] > 0.01 ? map[i] / soft[i] : 0;
  // The model also draws edges too hard: black ink where the photo's is gray, with
  // pale halos beside it. Shrunk back down, the picture should be the photo again,
  // so add what is missing, three times, near strong edges only. Elsewhere the
  // difference is mostly the grain and JPEG marks the model cleaned off.
  const wide = 4 * width, tall = 4 * height, room = 8, low = new Float32Array(n), high = new Float32Array(n);
  const row = new Float64Array(width + 1), add = new Float32Array(wide), share = new Float32Array(wide), ink = new Float32Array(n);
  const rows = [0, 1, 2].map(() => new Float32Array(wide)), near = new Float32Array(wide);
  for (let c = 0; c < 3; c++) {
    for (let y = 0; y < tall; y++) {
      spread(drift[c], y, add);
      for (let x = 0, k = y * w4 * 3 + c; x < wide; x++, k += 3) out[k] += add[x];
    }
    // The darkest and brightest color among the photo's pixels up to two away.
    low.fill(255);
    high.fill(0);
    for (let y = 0, i = 0; y < height; y++) for (let x = 0; x < width; x++, i++) {
      if (!rgb[4 * i + 3]) continue;
      const value = rgb[4 * i + c], right = Math.min(width - 1, x + 2), bottom = Math.min(height - 1, y + 2);
      for (let v = Math.max(0, y - 2); v <= bottom; v++) for (let u = Math.max(0, x - 2), k = v * width + u; u <= right; u++, k++) {
        if (value < low[k]) low[k] = value;
        if (value > high[k]) high[k] = value;
      }
    }
    for (let k = 0; k < 3; k++) matchEdges(drift[c], c);
  }
  return out;

  // The photo's color less the average of the 16 pixels drawn for it.
  function missing(i, x, y, c) {
    let sum = 0;
    for (let v = 0, at = (4 * y * w4 + 4 * x) * 3 + c; v < 4; v++, at += 3 * w4) sum += out[at] + out[at + 3] + out[at + 6] + out[at + 9];
    return (rgb[4 * i + c] - sum / 16) * rgb[4 * i + 3] / 255;
  }
  // Row y of a map laid over the enlargement, blending between its nearest four pixels.
  function spread(map, y, to) {
    const v = Math.min(height - 1, Math.max(0, (y + 0.5) / 4 - 0.5)), top = Math.floor(v), fy = v - top;
    const above = top * width, below = top + 1 < height ? above + width : above;
    for (let x = 0; x < width; x++) row[x] = map[above + x] * (1 - fy) + map[below + x] * fy;
    row[width] = row[width - 1];
    // Out pixels sit at -3/8, -1/8, 1/8 and 3/8 of a pixel from the middle of their source pixel.
    for (let x = 0, k = 0; x < width; x++, k += 4) {
      const here = row[x], left = (x ? row[x - 1] : here) - here, right = row[x + 1] - here;
      to[k] = here + left * 0.375;
      to[k + 1] = here + left * 0.125;
      to[k + 2] = here + right * 0.125;
      to[k + 3] = here + right * 0.375;
    }
  }
  // How dark each pixel of row y is: 0 like the brightest photo color near it, 1 like the darkest.
  function darkness(y, c) {
    const to = rows[y % 3], from = (y >> 2) * width;
    for (let x = 0, k = y * w4 * 3 + c; x < wide; x += 4, k += 12) {
      const i = from + (x >> 2), scale = low[i] <= high[i] ? 1 / Math.max(1, high[i] - low[i]) : 0;
      for (let j = 0; j < 4; j++) to[x + j] = Math.min(1, Math.max(0, (high[i] - out[k + 3 * j]) * scale));
    }
  }
  // The average darkness of each pixel and its eight neighbors. Rows are read one
  // ahead, so a row can change once this has used it.
  function around(y, c) {
    if (!y) darkness(0, c);
    if (y + 1 < tall) darkness(y + 1, c);
    const here = rows[y % 3], above = y ? rows[(y + 2) % 3] : here, below = y + 1 < tall ? rows[(y + 1) % 3] : here;
    let before = above[0] + here[0] + below[0], now = before;
    for (let x = 0; x < wide; x++) {
      const next = x + 1 < wide ? above[x + 1] + here[x + 1] + below[x + 1] : now;
      near[x] = (before + now + next) / 9;
      before = now;
      now = next;
    }
  }
  function matchEdges(map, c) {
    for (let y = 0, i = 0; y < height; y++) for (let x = 0; x < width; x++, i++) {
      // No correction up to 64 levels of contrast, all of it from 128.
      const edge = Math.min(1, Math.max(0, (high[i] - low[i]) / 64 - 1));
      map[i] = edge && edge * missing(i, x, y, c);
    }
    ink.fill(0);
    for (let y = 0; y < tall; y++) {
      around(y, c);
      for (let x = 0, i = (y >> 2) * width; x < wide; x += 4, i++) ink[i] += (near[x] + near[x + 1] + near[x + 2] + near[x + 3]) / 16;
    }
    for (let y = 0; y < tall; y++) {
      around(y, c);
      spread(map, y, add);
      spread(ink, y, share);
      for (let x = 0, k = y * w4 * 3 + c, from = (y >> 2) * width; x < wide; x++, k += 3) {
        const i = from + (x >> 2), top = high[i], was = out[k];
        // Nothing solid nearby, so no colors to keep to.
        if (low[i] > top) { out[k] = was + add[x]; continue; }
        let value = was + add[x];
        // Darken the strokes already drawn, not the paper beside them, which would leave a
        // gray smudge. What is brighter than the photo is a halo and takes the whole change.
        if (add[x] < 0) value = Math.min(was + add[x] * Math.min(3, near[x] / Math.max(0.3, share[x])), Math.max(value, Math.min(was, top)));
        out[k] = Math.min(top + room, Math.max(low[i] - room, value));
      }
    }
  }
}
