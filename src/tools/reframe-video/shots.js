// Finds where one shot ends and the next begins, with LeanScene: a small picture
// network run on every frame, then a second one that reads them in order.
const SIDE = 100, PX = SIDE * SIDE, PICTURE = 832, HIST = 64, SPLIT = 128, BLOCKS = 300;
export const FEATURES = PICTURE + HIST; // 896 values a frame
const CUT = Math.fround(0.7), FADE = Math.fround(0.8), JOIN = 8, SAME = 0.96;
const WINDOW = 4096, CONTEXT = 64, BATCH = 8;

// Which of 4 steps a colour value falls in, rounded exactly as in training.
const step = Uint8Array.from({ length: 256 }, (_, v) => Math.trunc(Math.fround(Math.fround(v / 255) * Math.fround(4 - 0.001))));

// Reads picture `index` out of pictures lying side by side. Writes planar B, G, R
// over 255 into `planar` at `at`, and returns its 64-bin colour histogram and its
// 10x10 average colours.
export function readPicture(rgba, columns, index, planar, at = 0) {
  const hist = new Float32Array(HIST), sums = new Float64Array(BLOCKS);
  for (let y = 0, i = at; y < SIDE; y++) {
    const row = (y / 10 | 0) * 30;
    for (let x = 0, p = (y * columns + index) * SIDE * 4; x < SIDE; x++, i++, p += 4) {
      const r = rgba[p], g = rgba[p + 1], b = rgba[p + 2], block = row + (x / 10 | 0) * 3;
      planar[i] = b / 255;
      planar[i + PX] = g / 255;
      planar[i + 2 * PX] = r / 255;
      hist[step[b] * 16 + step[g] * 4 + step[r]]++;
      sums[block] += r;
      sums[block + 1] += g;
      sums[block + 2] += b;
    }
  }
  for (let i = 0; i < HIST; i++) hist[i] /= PX;
  return { hist, blocks: Uint8Array.from(sums, v => Math.round(v / 100)) };
}

// The histogram goes in the middle of the picture values, not at the end.
export function joinFeatures(picture, hist, out, at = 0) {
  out.set(picture.subarray(0, SPLIT), at);
  out.set(hist, at + SPLIT);
  out.set(picture.subarray(SPLIT, PICTURE), at + SPLIT + HIST);
}

// 1 means the same picture, whatever its brightness.
export function likeness(a, b) {
  let ma = 0, mb = 0;
  for (let i = 0; i < a.length; i++) { ma += a[i] / a.length; mb += b[i] / a.length; }
  let ab = 0, aa = 0, bb = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i] - ma, y = b[i] - mb;
    ab += x * y;
    aa += x * x;
    bb += y * y;
  }
  return ab / Math.sqrt(aa * bb || 1);
}

// probs holds [same, cut, fade] for each frame. A cut names the first frame of the
// new shot. A fade names its first and last mixed frame.
export function findTransitions(probs, blocks) {
  const n = probs.length / 3, label = new Uint8Array(n), found = [];
  for (let i = 0; i < n; i++) label[i] = probs[3 * i + 1] >= CUT ? 1 : probs[3 * i + 2] >= FADE ? 2 : 0;
  for (let i = 0, last = -1; i < n; i++) {
    if (label[i] !== 2) continue;
    if (last >= 0 && i - last <= JOIN + 1) label.fill(2, last, i);
    last = i;
  }
  for (let i = 0; i < n;) {
    if (!label[i]) { i++; continue; }
    const start = i;
    let fade = false, best = i;
    for (; i < n && label[i]; i++) {
      if (label[i] === 2) fade = true;
      if (probs[3 * i + 1] > probs[3 * best + 1]) best = i;
    }
    if (fade) found.push({ kind: "fade", start, end: i - 1 });
    // A camera flash: the picture from before comes straight back. Fades can look
    // that alike too, so they are never dropped for it.
    else if (best && !(blocks && [1, 2, 3, 4, 6].some(k => i - 1 + k < n && likeness(blocks[start - 1] ?? blocks[0], blocks[i - 1 + k]) >= SAME)))
      found.push({ kind: "cut", start: best, end: best });
  }
  return found;
}

// Shots that cover the whole video with no gaps. `times` are the frames' own. A
// fade is split at the frame nearest its middle, and cleanTo and cleanFrom mark
// where the mixed pictures start and end.
export function toShots(transitions, times, duration) {
  const shots = [{ id: 0, start: 0, end: duration }];
  for (const { kind, start, end } of transitions) {
    const last = shots.at(-1), from = times[start], to = times[end + 1];
    if (kind === "fade" && start === 0) {
      if (to !== undefined) last.cleanFrom = to;
      continue;
    }
    if (kind === "fade" && to === undefined) {
      last.cleanTo = from;
      continue;
    }
    let at = from;
    if (kind === "fade") for (let i = start; i <= end + 1; i++) if (Math.abs(times[i] - (from + to) / 2) < Math.abs(at - (from + to) / 2)) at = times[i];
    if (!(at > last.start && at < duration)) continue;
    last.end = at;
    if (kind === "fade") last.cleanTo = from;
    shots.push({ id: shots.length, start: at, end: duration, ...(kind === "fade" && { cleanFrom: to }) });
  }
  return shots;
}

export async function createShotDetector(ort, featuresBytes, headBytes, sessionOpts) {
  const picture = await ort.InferenceSession.create(featuresBytes, sessionOpts);
  let head;
  try { head = await ort.InferenceSession.create(headBytes, sessionOpts); } catch (error) { await picture.release(); throw error; }
  // The second network runs as soon as a window is full, so a long video never
  // holds more than one window of features.
  const room = WINDOW + 2 * CONTEXT, times = [], blocks = [], probs = [];
  let features = new Float32Array(0), base = 0, next = 0, planar = new Float32Array(BATCH * 3 * PX);

  const grow = frames => {
    if (frames * FEATURES <= features.length) return;
    const more = new Float32Array(Math.min(room, Math.max(frames, 2 * features.length / FEATURES, 256)) * FEATURES);
    more.set(features);
    features = more;
  };
  async function readWindow(end) {
    const x = features.slice(0, (Math.min(times.length, end + CONTEXT) - base) * FEATURES);
    const { y } = await head.run({ x: new ort.Tensor("float32", x, [1, x.length / FEATURES, FEATURES]) });
    for (let i = (next - base) * 3; i < (end - base) * 3; i++) probs.push(y.data[i]);
    const keep = Math.max(0, end - CONTEXT);
    features.copyWithin(0, (keep - base) * FEATURES, (times.length - base) * FEATURES);
    base = keep;
    next = end;
  }

  return {
    get count() { return times.length; },
    // rgba: pictures of 100x100 side by side in one image, one for each time.
    async push(rgba, at) {
      const columns = rgba.length / (PX * 4);
      for (let from = 0; from < at.length; from += BATCH) {
        const n = Math.min(BATCH, at.length - from), read = [];
        for (let k = 0; k < n; k++) read.push(readPicture(rgba, columns, from + k, planar, k * 3 * PX));
        const { y } = await picture.run({ x: new ort.Tensor("float32", planar.slice(0, n * 3 * PX), [n, 3, SIDE, SIDE]) });
        for (let k = 0; k < n; k++) {
          const i = times.length - base;
          grow(i + 1);
          joinFeatures(y.data.subarray(k * PICTURE, (k + 1) * PICTURE), read[k].hist, features, i * FEATURES);
          times.push(at[from + k]);
          blocks.push(read[k].blocks);
          if (times.length === next + WINDOW + CONTEXT) await readWindow(next + WINDOW);
        }
      }
    },
    async finish(duration) {
      while (next < times.length) await readWindow(Math.min(times.length, next + WINDOW));
      return toShots(findTransitions(probs, blocks), times, duration);
    },
    async release() {
      features = planar = new Float32Array(0);
      await Promise.all([picture.release(), head.release()]);
    },
  };
}
