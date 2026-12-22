import { stat } from "node:fs/promises";
import ort from "onnxruntime-node";
import { step as stageStep } from "../core/stage.mjs";
import sharp from "sharp";
import { fetchAsset } from "../core/assets.mjs";
import { inputError } from "../core/errors.mjs";
import { IMAGE_TYPES, imageError } from "../core/image-error.mjs";
import { assertOutputPathAllowed, ensureReadableFile, resolveOutputPath, sha256, writeOutputFile } from "../core/io.mjs";
import { PREPARE_TARGETS } from "../core/prepare.mjs";
import { enhanceTiles, upscaleTiles } from "../shared/upscale-tiles.js";

const MAX_PIXELS = 600000;

async function readImage(path) {
  if ((await stat(path)).size > 12e6) throw inputError("Choose an image up to 12 MB.");
  const image = sharp(path, { limitInputPixels: MAX_PIXELS, failOn: "error" });
  // Read the size without the pixel limit so the error can name it. This decodes nothing.
  const meta = await sharp(path, { limitInputPixels: false }).metadata().catch((err) => { throw imageError(err, path); });
  // sharp reports AVIF as heif too. HEIC itself fails in the decode below.
  if (!["jpeg", "png", "webp", "tiff", "heif", "gif"].includes(meta.format)) {
    throw inputError(`Image Upscaler cannot read ${meta.format.toUpperCase()} files.`, IMAGE_TYPES, { path });
  }
  if (meta.pages > 1) {
    throw inputError(`This file holds ${meta.pages} images or animation frames.`, "Choose a single still image.", { path });
  }
  const { width, height } = meta.autoOrient;
  if (Math.max(width, height) > 1024 || width * height > MAX_PIXELS) {
    throw inputError(`This image is ${width} × ${height} px. Choose a single still image up to 1,024 pixels per side and 600,000 pixels total.`);
  }
  const { data, info } = await image.autoOrient().toColourspace("srgb").ensureAlpha().raw()
    .toBuffer({ resolveWithObject: true }).catch((err) => { throw imageError(err, path); });
  // Canvas discards hidden color. Keep it out of neighboring detail here too.
  for (let k = 0; k < data.length; k += 4) if (!data[k + 3]) data.fill(0, k, k + 3);
  return { rgb: data, width: info.width, height: info.height };
}

// Enlarge 3x with output pixel 3x+1 centered on input pixel x, like the
// model's tiles and the browser canvas. sharp's resize lands half an output
// pixel down and right, which blurs the blend and offsets color from detail.
// Copy the edge outward first so the border does not fade into the background.
export async function enlargeBase({ rgb, width, height }) {
  const pad = 2, wide = width + 2 * pad, w = width * 3, h = height * 3;
  const padded = await sharp(rgb, { raw: { width, height, channels: 4 } })
    .extend({ top: pad, bottom: pad, left: pad, right: pad, extendWith: "copy" }).raw().toBuffer();
  const big = await sharp(padded, { raw: { width: wide, height: height + 2 * pad, channels: 4 } })
    .affine([[3, 0], [0, 3]], { interpolator: "bicubic", odx: 1, ody: 1 }).raw().toBuffer();
  const base = Buffer.alloc(w * h * 4), stride = wide * 3 * 4;
  for (let y = 0; y < h; y++) big.copy(base, y * w * 4, (y + 3 * pad) * stride + 3 * pad * 4, (y + 3 * pad) * stride + (3 * pad + w) * 4);
  return base;
}

// The compact 4x model, and the small 2016 model if it cannot load. The
// website tries them in the same order (src/tools/compact-worker.js).
export const UPSCALE_MODELS = Object.freeze({
  enhance: PREPARE_TARGETS.upscale,
  fallback: ["super-resolution-10", "super-resolution-10.onnx"],
});

async function session(bytes) {
  return stageStep("model_session", () => ort.InferenceSession.create(bytes, { executionProviders: ["cpu"], logSeverityLevel: 3 }));
}

// The compact model's RGB at 3x, or null when its file or session is unavailable.
async function enhanced(source, [key, file], { offline, onProgress, signal }) {
  let model;
  try {
    model = await session((await fetchAsset(key, file, { offline, onProgress, signal })).bytes);
  } catch (error) {
    if (signal?.aborted) throw error;
    return null;
  }
  try {
    return await stageStep("model_infer", () => enhanceTiles(source, ort, model, (tile, total) => {
      signal?.throwIfAborted();
      onProgress?.({ stage: "inference", message: "Enlarging image", progress: (tile - 1) / total });
    }));
  } finally {
    await model.release();
  }
}

// models replaces UPSCALE_MODELS in tests only.
export async function upscale({
  inputPath, outputPath, width, detail, offline = false, overwrite = false, signal, onProgress, models = UPSCALE_MODELS,
} = {}) {
  signal?.throwIfAborted();
  if (detail !== undefined && (!Number.isInteger(detail) || detail < 0 || detail > 100)) throw inputError("Detail must be an integer from 0 to 100.");
  const input = await ensureReadableFile(inputPath);
  const path = await assertOutputPathAllowed(resolveOutputPath(input, outputPath, "png", "-upscaled"), { overwrite, inputPaths: [input] });
  const source = await readImage(input);
  const w = source.width * 3, h = source.height * 3;
  if (width === undefined) width = w;
  if (!Number.isInteger(width) || width < 1 || width > w) throw inputError(`Width must be an integer from 1 to ${w}.`);
  const height = Math.max(1, Math.round(width * h / w));
  const rgb = await enhanced(source, models.enhance, { offline, onProgress, signal });
  signal?.throwIfAborted();
  const base = await enlargeBase(source);
  const rgba = new Uint8ClampedArray(base.buffer, base.byteOffset, base.byteLength);
  let model = models.enhance[0];
  if (rgb) {
    // Match the panel: Detail moves from the plain enlargement to the model's
    // colors. The plain enlargement keeps alpha.
    detail ??= 100;
    const strength = detail / 100;
    for (let i = 0, k = 0; k < rgba.length; i += 3, k += 4) {
      rgba[k] += (rgb[i] - rgba[k]) * strength;
      rgba[k + 1] += (rgb[i + 1] - rgba[k + 1]) * strength;
      rgba[k + 2] += (rgb[i + 2] - rgba[k + 2]) * strength;
    }
  } else {
    model = models.fallback[0];
    detail ??= 50;
    const [key, file] = models.fallback;
    const asset = await fetchAsset(key, file, { offline, onProgress, signal });
    signal?.throwIfAborted();
    const fallback = await session(asset.bytes);
    let luma;
    try {
      luma = await stageStep("model_infer", () => upscaleTiles(source, ort, fallback, (tile, total) => {
        signal?.throwIfAborted();
        onProgress?.({ stage: "inference", message: "Enlarging image", progress: (tile - 1) / total });
      }));
    } finally {
      await fallback.release();
    }
    // Match the panel's Detail slider. Preserve interpolated color and alpha.
    const strength = detail / 100;
    for (let i = 0, k = 0; i < luma.length; i++, k += 4) {
      const y = 0.299 * rgba[k] + 0.587 * rgba[k + 1] + 0.114 * rgba[k + 2];
      const delta = (luma[i] - y) * rgba[k + 3] / 255 * strength;
      rgba[k] += delta;
      rgba[k + 1] += delta;
      rgba[k + 2] += delta;
    }
  }
  signal?.throwIfAborted();
  const image = sharp(base, { raw: { width: w, height: h, channels: 4 } });
  if (width !== w) image.resize(width, height, { fit: "fill" });
  const png = await image.png().toBuffer();
  signal?.throwIfAborted();
  await writeOutputFile(path, png, { overwrite, inputPaths: [input] });
  return { tool: "upscale", inputPath: input, path, width, height, detail, model, bytes: png.length, sha256: sha256(png) };
}
