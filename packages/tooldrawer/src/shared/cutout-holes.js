// Background Remover's second opinion. OR-MBG sometimes cuts a hole straight
// through a subject, such as a pet's dark eye. These functions find the clear
// regions the subject fully encloses that are small enough to be a mistake,
// and fill one only where a second model (IS-Net) says it is subject. Most
// photos have no such hole, so they never load the second model.
// Shared with the CLI (scripts/sync-cli-shared.mjs) and serialized into the
// cutout worker with toString(): keep each function self-contained.

// Clear regions (alpha < 128, 4-connected) of a 1024 x 1024 mask that touch no
// image edge and cover 0.05% to 2% of the subject (and at least 16 pixels).
// Smaller holes are too small to see; larger ones are real gaps. Returns each
// hole as a list of pixel indices.
export function cutoutHoles(mask, width, height) {
  const n = width * height, seen = new Uint8Array(n), queue = new Int32Array(n), holes = [];
  let subject = 0;
  for (let i = 0; i < n; i++) if (mask[i] >= 128) subject++;
  const least = Math.max(16, subject * 0.0005), most = subject * 0.02;
  for (let tail = 0, s = 0; s < n; s++) {
    if (mask[s] >= 128 || seen[s]) continue;
    const start = tail;
    let edge = false;
    seen[s] = 1;
    queue[tail++] = s;
    for (let head = start; head < tail; head++) {
      const i = queue[head], x = i % width, y = (i - x) / width;
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) edge = true;
      if (x > 0 && mask[i - 1] < 128 && !seen[i - 1]) { seen[i - 1] = 1; queue[tail++] = i - 1; }
      if (x < width - 1 && mask[i + 1] < 128 && !seen[i + 1]) { seen[i + 1] = 1; queue[tail++] = i + 1; }
      if (y > 0 && mask[i - width] < 128 && !seen[i - width]) { seen[i - width] = 1; queue[tail++] = i - width; }
      if (y < height - 1 && mask[i + width] < 128 && !seen[i + width]) { seen[i + width] = 1; queue[tail++] = i + width; }
    }
    const size = tail - start;
    if (!edge && size >= least && size <= most) holes.push(queue.subarray(start, tail));
  }
  return holes;
}

// IS-Net's input from the planar RGB the first model saw (values 0 to 1):
// scaled by its brightest value, then centred on zero.
export function secondInput(pixels) {
  let top = 0;
  for (let i = 0; i < pixels.length; i++) if (pixels[i] > top) top = pixels[i];
  const scale = 1 / Math.max(top, 1e-6), out = new Float32Array(pixels.length);
  for (let i = 0; i < pixels.length; i++) out[i] = pixels[i] * scale - 0.5;
  return out;
}

// IS-Net's first output, stretched to 0 to 255 over its own range.
export function secondMask(data, n) {
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < n; i++) { if (data[i] < lo) lo = data[i]; if (data[i] > hi) hi = data[i]; }
  const scale = hi > lo ? 255 / (hi - lo) : 0, out = new Uint8Array(n);
  for (let i = 0; i < n; i++) out[i] = Math.round((data[i] - lo) * scale);
  return out;
}

// Fill each hole where the second mask's mean alpha is at least half, taking
// the larger alpha of the two per pixel. The fill also reaches up to 3 pixels
// into the hole's soft rim (alpha under 255), so no half-clear ring is left
// around a filled eye.
// A hole can also be the lowest spot of a larger half-clear patch, such as a
// dog's dark nose. Filling only that spot leaves a hard blotch, so the fill
// goes on through the soft subject around it (alpha under 224) wherever the
// second model is more solid and sees subject. It stops 3 pixels short of the
// background and of any gap that stayed clear, so those keep their soft edges.
// Clear specks too small to count as holes fill along with the patch.
// Changes mask in place and returns how many holes were filled. A hole the
// second model also sees as clear stays.
export function fillHoles(mask, second, holes, width) {
  const n = mask.length, height = n / width, reached = new Uint8Array(n), soft = [];
  let filled = 0;
  for (const hole of holes) {
    let sum = 0;
    for (let k = 0; k < hole.length; k++) sum += second[hole[k]];
    if (sum < 128 * hole.length) continue;
    let ring = Array.from(hole);
    for (const i of ring) reached[i] = 1;
    for (let step = 0; ring.length; step++) {
      const next = [];
      for (const i of ring) {
        soft.push(i);
        if (second[i] > mask[i]) mask[i] = second[i];
        if (step === 3) continue;
        const x = i % width;
        for (const j of [x > 0 ? i - 1 : -1, x < width - 1 ? i + 1 : -1, i - width, i + width]) {
          if (j >= 0 && j < n && !reached[j] && mask[j] < 255) { reached[j] = 1; next.push(j); }
        }
      }
      ring = next;
    }
    filled++;
  }
  if (!filled) return 0;
  // Clear regions left open: any that reach the image edge or are too big for a speck.
  const open = new Uint8Array(n), queue = new Int32Array(n);
  let subject = 0;
  for (let i = 0; i < n; i++) if (mask[i] >= 128) subject++;
  const speck = Math.max(16, subject * 0.0005);
  for (let tail = 0, s = 0; s < n; s++) {
    if (mask[s] >= 128 || reached[s] || open[s]) continue;
    const start = tail;
    let edge = false;
    open[s] = 1;
    queue[tail++] = s;
    for (let head = start; head < tail; head++) {
      const i = queue[head], x = i % width;
      if (x === 0 || x === width - 1 || i < width || i >= n - width) edge = true;
      for (const j of [x > 0 ? i - 1 : -1, x < width - 1 ? i + 1 : -1, i - width, i + width]) {
        if (j >= 0 && j < n && mask[j] < 128 && !reached[j] && !open[j]) { open[j] = 1; queue[tail++] = j; }
      }
    }
    // 2 marks a speck, so the scan does not visit it again.
    if (!edge && tail - start < speck) for (let k = start; k < tail; k++) open[queue[k]] = 2;
  }
  const nearOpen = (x, y) => {
    for (let v = Math.max(0, y - 3); v <= Math.min(height - 1, y + 3); v++)
      for (let u = Math.max(0, x - 3); u <= Math.min(width - 1, x + 3); u++)
        if (open[v * width + u] === 1) return true;
    return false;
  };
  // The list grows while it is read.
  for (const i of soft) {
    const x = i % width;
    for (const j of [x > 0 ? i - 1 : -1, x < width - 1 ? i + 1 : -1, i - width, i + width]) {
      if (j < 0 || j >= n || reached[j] || mask[j] > 223 || second[j] < 128 || second[j] <= mask[j]) continue;
      const u = j % width;
      if (nearOpen(u, (j - u) / width)) continue;
      reached[j] = 1;
      mask[j] = second[j];
      soft.push(j);
    }
  }
  return filled;
}
