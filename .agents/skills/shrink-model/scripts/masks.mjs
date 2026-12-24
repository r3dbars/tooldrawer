// Compare reopened alpha channels against an independent grayscale mask.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

const sharp = createRequire(new URL("../../../../packages/tooldrawer/package.json", import.meta.url))("sharp");

export async function load(path, truth) {
  const bytes = await readFile(path);
  const image = sharp(bytes, { limitInputPixels: 16_000_000 });
  const { format, width, height, channels, depth } = await image.metadata();
  assert(format === "png" && depth === "uchar", "Use 8-bit PNGs");
  assert(channels === 4 || (truth && channels === 1), "Use grayscale truth and RGBA exports");
  const data = await (channels === 1 ? image.greyscale() : image.extractChannel("alpha")).raw().toBuffer();
  assert.equal(data.length, width * height);
  return { width, height, data, sha256: createHash("sha256").update(bytes).digest("hex") };
}

export async function compareMasks(reference, baseline, candidate) {
  const truth = await load(reference, true);
  const base = await load(baseline, false);
  const trial = await load(candidate, false);
  return scoreMasks(truth, base, trial);
}

export function scoreMasks(truth, base, trial) {
  const { width, height, data } = truth;
  for (const image of [base, trial]) assert.deepEqual([image.width, image.height], [width, height]);
  const edge = Buffer.alloc(data.length);
  let edgePixels = 0;
  for (let i = 0; i < data.length; i++) {
    const different = j => (data[i] >= 128) !== (data[j] >= 128);
    if (i % width && different(i - 1)) edge[i] = edge[i - 1] = 1;
    if (i >= width && different(i - width)) edge[i] = edge[i - width] = 1;
  }
  for (const value of edge) edgePixels += value;
  assert(edgePixels, "Truth must have foreground and background");
  function score(alpha) {
    let intersection = 0, missed = 0, extra = 0, total = 0, boundary = 0;
    for (let i = 0; i < data.length; i++) {
      const error = Math.abs(alpha[i] - data[i]);
      total += error;
      boundary += edge[i] * error;
      if (data[i] >= 128) {
        if (alpha[i] >= 128) intersection++;
        else missed++;
      } else if (alpha[i] >= 128) extra++;
    }
    return { iou: intersection / (intersection + missed + extra), missed, extra,
      alphaMAE: total / (255 * data.length), edgeMAE: boundary / (255 * edgePixels) };
  }
  const a = score(base.data), b = score(trial.data);
  let newlyMissing = 0, newlyExtra = 0;
  for (let i = 0; i < data.length; i++) {
    if (data[i] >= 128 && base.data[i] >= 128 && trial.data[i] < 128) newlyMissing++;
    if (data[i] < 128 && base.data[i] < 128 && trial.data[i] >= 128) newlyExtra++;
  }
  return { width, height, edgePixels, truth: truth.sha256,
    baseline: { sha256: base.sha256, ...a }, candidate: { sha256: trial.sha256, ...b },
    paired: { newlyMissing, newlyExtra, edgeChange: b.edgeMAE - a.edgeMAE, iouChange: b.iou - a.iou } };
}

if (process.argv[1] === import.meta.filename) {
  assert.equal(process.argv.length, 5, "Supply truth.png baseline.png candidate.png");
  console.log(JSON.stringify(await compareMasks(...process.argv.slice(2)), null, 2));
}
