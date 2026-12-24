// Trusted metrics only. Never import a scorer or thresholds from a receipt.
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
const sharp = createRequire(new URL("../../../../packages/tooldrawer/package.json", import.meta.url))("sharp");
const [mode, ...paths] = process.argv.slice(2);
assert(["png-rmse", "ruled-page", "png-rgba-exact"].includes(mode), "Unknown scorer");
assert(paths.length >= 4, "Need truth, input, model-off and at least one output");
const allowSwap = mode === "png-rmse" || mode === "png-rgba-exact";
const images = [];
let width, height;
for (const [index, path] of paths.entries()) {
  const raw = readFileSync(path);
  const image = sharp(raw, { limitInputPixels: 16_777_216, failOn: "warning" });
  const info = await image.metadata();
  assert(info.format === "png" && info.depth === "uchar" && !info.isPalette && (info.pages ?? 1) === 1, "Require single 8-bit PNG");
  width ??= info.width;
  height ??= info.height;
  const sameSize = info.width === width && info.height === height;
  const isControl = index === 1 || index === 2;
  const swapped = allowSwap && isControl && width !== height && info.width === height && info.height === width;
  assert(sameSize || swapped, "Dimension mismatch");
  const data = await image.toColourspace("srgb").ensureAlpha().raw().toBuffer();
  assert.equal(data.length, info.width * info.height * 4);
  images.push({ raw, data, width: info.width, height: info.height, swapped });
}
const [truth, input, off, ...outputs] = images;
assert(outputs.length);
const hash = data => createHash("sha256").update(data).digest("hex");

// Track blue rules across the middle of a synthetic workbook. Compare their
// count and spacing to the independently drawn page, even if margins move.
function lines(data) {
  const tracks = [];
  for (let x = Math.round(width * .14); x <= width * .86; x += 2) {
    const blue = y => {
      const i = (y * width + x) * 4;
      return data[i+2] - data[i] > 32 && data[i+2] > 105 && data[i] < 140;
    };
    for (let y = Math.round(height * .18); y < height * .92; y++) {
      if (!blue(y)) continue;
      const start = y;
      while (y < height && blue(y+1)) y++;
      if (y - start > 8) continue;
      const mid = (start + y) / 2;
      let best, distance = 7;
      for (const track of tracks) {
        const delta = Math.abs(track.ys.at(-1) - mid);
        if (track.x < x && x - track.x <= 18 && delta < distance) { best = track; distance = delta; }
      }
      if (!best) tracks.push(best = { ys: [] });
      best.x = x;
      best.ys.push(mid);
    }
  }
  return tracks.filter(t => t.ys.length > width * .21).map(({ ys }) => {
    const y = ys.reduce((a,b) => a+b) / ys.length;
    return { y, rms: Math.sqrt(ys.reduce((s,v) => s + (v-y)**2, 0) / ys.length) };
  }).sort((a,b) => a.y-b.y);
}
const rules = mode === "ruled-page" && lines(truth.data);
if (rules) assert(rules.length >= 5 && rules.every(r => r.rms < 1), "Need straight ruled truth");
function score(img) {
  if (img.swapped) return { rmse: null, maxDiff: null, meanDiff: null, bow: null, count: null, swapped: true, pass: false };
  const { data } = img;
  let sum = 0, alpha = 0, maxDiff = 0, absSum = 0;
  const min = [255,255,255], max = [0,0,0];
  for (let i = 0; i < data.length; i++) {
    const delta = data[i] - truth.data[i];
    const abs = Math.abs(delta);
    sum += delta ** 2;
    absSum += abs;
    if (abs > maxDiff) maxDiff = abs;
    if (i % 4 === 3) alpha = Math.max(alpha, abs);
    else if (data[i - i%4 + 3] > 16) {
      const channel = i % 4;
      min[channel] = Math.min(min[channel], data[i]);
      max[channel] = Math.max(max[channel], data[i]);
    }
  }
  const rmse = Math.sqrt(sum / data.length);
  const meanDiff = absSum / data.length;
  const hasContrast = max.some((value, i) => value - min[i] >= 16);
  const found = rules && lines(data);
  const bow = found?.length ? found.reduce((s,r) => s+r.rms, 0) / found.length : null;
  const aligned = rules && found.length === rules.length && found.every((r,i) => Math.abs(r.y-rules[i].y) < height * .09);
  const pass = hasContrast && alpha <= 1 && (
    mode === "png-rgba-exact" ? maxDiff <= 1 && meanDiff <= .25
      : rules ? aligned && bow < height * .008 && rmse < 70
      : rmse <= 12
  );
  return { rmse, maxDiff, meanDiff, bow, count: found?.length, swapped: false, pass };
}
const controls = [input, off].map(score);
assert(controls.every(c => !c.pass), "Input or model-off also passes");
const scores = outputs.map(img => {
  const { raw, data } = img;
  assert(!raw.equals(truth.raw), "Copied reference PNG bytes");
  assert(!raw.equals(input.raw), "Copied input PNG bytes");
  assert(!raw.equals(off.raw), "Copied baseline PNG bytes");
  // A swapped rectangle can contain the original scanlines under a new header.
  assert(!data.equals(input.data) && !data.equals(off.data), "Copied control pixels");
  const result = score(img);
  assert(result.pass && controls.every(c => c.swapped || result.rmse + 2 < c.rmse), "Missed independent reference or control margin " + JSON.stringify(result));
  let max = 0, total = 0, fromTruth = 0;
  for (let i = 0; i < data.length; i++) {
    const diff = Math.abs(data[i] - outputs[0].data[i]);
    max = Math.max(max, diff);
    total += diff;
    fromTruth += Math.abs(data[i] - truth.data[i]);
  }
  if (mode !== "png-rgba-exact") {
    assert(fromTruth / data.length > 1, "Copied or near-identical reference: use exact mode");
  }
  assert(max <= 1 && total / data.length <= .25, "Cross-encoder pixel mismatch");
  return { ...result, max, mean: total / data.length, digest: hash(data) };
});
console.log(JSON.stringify({ mode, width, height, controls, scores, input: hash(input.data), truth: hash(truth.data) }));
