// Straight RGBA bytes and a coverage byte per pixel. A replacement may come
// from any source. Only the original selection determines where it can land.
function checkFrame(frame, width, height) {
  const data = frame?.data;
  if (frame?.width !== width || frame?.height !== height ||
      !(data instanceof Uint8Array || data instanceof Uint8ClampedArray) ||
      data.length !== width * height * 4) throw Error("Expected matching RGBA images.");
}

// For each gap, interpolate between unmarked samples. Prefer the axis
// whose ends agree most closely, so a horizontal shelf can cross a mark.
// A single sample can extend to the frame edge if there is no better pair.
function interpolate({ width, height, data }, mask) {
  const fill = new Uint8Array(data);
  const cost = new Uint16Array(mask.length).fill(65535);
  const donor = i => !mask[i] && data[i * 4 + 3] !== 0;
  function scan(start, stride, count) {
    let left = -1;
    for (let right = 0; right <= count; right++) {
      if (right < count && !donor(start + right * stride)) continue;
      if (right > left + 1 && (left >= 0 || right < count)) {
        const a = 4 * (start + (left < 0 ? right : left) * stride);
        const b = 4 * (start + (right === count ? left : right) * stride);
        const contrast = Math.abs(data[a] - data[b]) +
          Math.abs(data[a + 1] - data[b + 1]) + Math.abs(data[a + 2] - data[b + 2]);
        for (let k = left + 1; k < right; k++) {
          const i = start + k * stride;
          // A pair costs at most 3 * 255. Rank one-sided samples by distance.
          const score = a === b ? 3 * 255 + (left < 0 ? right - k : k - left) : contrast;
          if (!mask[i] || score >= cost[i]) continue;
          cost[i] = score;
          for (let c = 0; c < 3; c++)
            fill[4 * i + c] = Math.round(((right - k) * data[a + c] + (k - left) * data[b + c]) / (right - left));
        }
      }
      left = right;
    }
  }
  for (let y = 0; y < height; y++) scan(y * width, 1, width);
  for (let x = 0; x < width; x++) scan(x, width, height);
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i] || !data[4 * i + 3]) continue;
    if (cost[i] === 65535) throw Error("Leave visible background in the row or column of each mark.");
    fill[4 * i + 3] = 255;
  }
  return fill;
}

export function erase(photo, mask, replacement) {
  const { width, height, data } = photo;
  if (![width, height].every(n => Number.isInteger(n) && n > 0 && n <= 2048))
    throw Error("Use an image up to 2048 pixels per side.");
  checkFrame(photo, width, height);
  if (!(mask instanceof Uint8Array || mask instanceof Uint8ClampedArray) || mask.length !== width * height)
    throw Error("Expected one coverage byte per pixel.");
  if (!mask.some((m, i) => m && data[4 * i + 3])) throw Error("Select a visible area.");
  if (replacement !== undefined) checkFrame(replacement, width, height);
  const fill = replacement === undefined ? interpolate(photo, mask) : replacement.data;
  const result = new Uint8Array(data);
  let selected = 0, changed = 0;
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    selected++;
    const p = 4 * i;
    if (!data[p + 3]) continue;
    // Alpha lock. Replacement opacity controls color strength only.
    const weight = mask[i] * fill[p + 3] / (255 * 255);
    for (let c = p; c < p + 3; c++)
      result[c] = Math.round(data[c] + weight * (fill[c] - data[c]));
    if (data[p] !== result[p] || data[p + 1] !== result[p + 1] || data[p + 2] !== result[p + 2]) changed++;
  }
  return { width, height, data: result, selected, changed,
    method: replacement === undefined ? "cpu-interpolation" : "composite", inference: false };
}
